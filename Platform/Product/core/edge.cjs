'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),https=require('node:https');
const {WebSocket,WebSocketServer}=require('ws');
const {under,respond,bodyJson,bucket}=require('./util.cjs');
const {links,lan}=require('./addresses.cjs');
const {permitted}=require('./routes.cjs');
const {certificate}=require('./config.cjs');
const {createSessions}=require('./sessions.cjs');
const {createTunnel}=require('./tunnel.cjs');
const types={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.ico':'image/x-icon'};
const clean={'Cache-Control':'no-store','Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff','X-Frame-Options':'SAMEORIGIN','Cross-Origin-Resource-Policy':'same-origin',
 'Content-Security-Policy':"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'; script-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' ws: wss:"};
function stage({cfg,paths,log,guard,recovery}){
 const n=cfg.network,t=cfg.ports;
 let sessions,web,closing=false,live=false,cachedUntil=0,origins=[];
 const app=fs.realpathSync(paths.folder);
 const throttle=bucket(240,30000);
 const downstream=new Set();
 function state(){
  const viewers=sessions?.list()||[];
  return {page:live,signal:sessions?.ready()||false,renderer:sessions?.renderer.ready()||false,
   decoding:viewers.filter(u=>u.decoding).length,protocol:cfg.project.protocol}
 }
 const tunnel=createTunnel({home:paths.home,log,state,request:userRoute,playerPort:()=>t.player});
 sessions=createSessions({cfg,paths,log,guard,recovery,gateway:()=>tunnel.relay()});
 const gate=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:524288,handleProtocols:ps=>ps.has('pixel-streaming')?'pixel-streaming':false});
 function validate(req){
  const ip=String(req.socket.remoteAddress||'').replace(/^::ffff:/,'');
  const proxy=!!n.trustedProxy&&ip===n.trustedProxy;
  if(!proxy&&!lan(ip))return null;
  if(proxy&&!n.publicUrl)return null;
  if(Date.now()>=cachedUntil){
   const info=links(cfg);
   const hostnames=n.listen==='0.0.0.0'?['127.0.0.1','localhost',...info.interfaces.filter(i=>i.private).map(i=>i.address)]:[n.listen];
   if(n.host!=='auto')hostnames.push(n.host);
   origins=hostnames.map(h=>new URL(n.scheme+'://'+h+':'+n.port).origin);
   if(n.publicUrl)origins.push(new URL(n.publicUrl).origin);
   cachedUntil=Date.now()+6000
  }
  const origin=proxy?new URL(n.publicUrl).origin:n.scheme+'://'+req.headers.host;
  if(!origins.includes(origin)||req.headers.origin&&req.headers.origin!==origin)return null;
  if((req.method==='POST'||req.headers.upgrade)&&req.headers.origin!==origin)return null;
  if(!req.url.startsWith(n.prefix))return null;
  const route='/'+req.url.slice(n.prefix.length).split('?')[0];
  return {origin,ip,route,method:req.method,remote:false}
 }
 async function userRoute(info){
  const {method,route,data,remote}=info;
  if(!permitted(method,route)||closing)return {status:404,data:{error:'未找到用户入口。'}};
  if(route==='/api/status'){
   const x=state();
   return {status:200,data:{version:cfg.project.version,name:cfg.project.name,protocol:x.protocol,renderer:x.renderer,
    signal:x.signal,running:sessions.renderer.active(),codeRequired:!remote&&n.access==='code',scope:remote?'gateway':'local',shared:cfg.render.policy==='shared',width:cfg.render.width,height:cfg.render.height,
     adaptiveVideo:remote&&cfg.render.autoResolution&&cfg.render.autoBitrate,business:!!cfg.project.api}}
  }
  if(route==='/api/session')return sessions.openSession(info);
  if(route==='/api/heartbeat'||route==='/api/release')return sessions.heartbeat(info);
  if(route==='/api/interaction'){
   if(!sessions.inspect(data,info.origin,remote))return {status:401,data:{}};
   if(!cfg.project.api)return {status:204,data:{}};
   if(!['snapshot','resolve'].includes(data?.op) ||
      (data.op==='snapshot' && data.id!==undefined) ||
      (data.op==='resolve' && (typeof data.id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(data.id))))return {status:400,data:{}};
   try{
    const response=await fetch(cfg.project.api,{method:'POST',redirect:'error',signal:AbortSignal.timeout(4500),headers:{'Content-Type':'application/json'},
     body:JSON.stringify({op:data.op,id:data.id})});
    if(!response.ok||Number(response.headers.get('content-length'))>512000)throw Error();
    let length=0;const chunks=[];
    for await(const b of response.body){length+=b.length;if(length>512000)throw Error();chunks.push(b)}
    return {status:200,data:JSON.parse(Buffer.concat(chunks).toString())}
   }catch{return {status:502,data:{error:'业务数据源暂不可用。'}}}
  }
  const target=route==='/'||route==='/index.html'?paths.entry:route==='/favicon.ico'?path.join(app,cfg.project.icon):path.resolve(app,route.slice(1));
  try{
   const actual=await fs.promises.realpath(target),type=types[path.extname(actual).toLowerCase()];
   if(!type||!under(app,actual)||!fs.statSync(actual).isFile())throw new Error();
   return {status:200,type,data:method==='HEAD'?Buffer.alloc(0):await fs.promises.readFile(actual)}
  }catch{return {status:404,data:{error:'未找到资源。'}}}
 }
 async function httpRequest(req,res){
  if(req.url===n.prefix.slice(0,-1)&&n.prefix!=='/'){res.writeHead(308,{Location:n.prefix});res.end();return}
  const info=validate(req);
  if(!info)return respond(res,403,{error:'访问地址或来源不匹配，请使用面板提供的链接。'});
  if(!throttle(info.ip))return respond(res,429,{error:'操作频繁，请稍候。'});
  info.data=req.method==='POST'?await bodyJson(req,16384):{};
  const result=await userRoute(info);
  if(result.type){res.writeHead(result.status,{...clean,'Content-Type':result.type});res.end(result.data)}
  else respond(res,result.status,result.data,clean)
 }
 function upgrade(req,socket,head){
  socket.on('error',()=>socket.destroy());
  const ctx=validate(req),protocols=req.headers['sec-websocket-protocol'];
  if(!ctx||!permitted('WS',ctx.route)||!sessions.checkWebSocket(protocols,ctx.origin,false)){
   socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');return
  }
  gate.handleUpgrade(req,socket,head,front=>{
   const up=new WebSocket('ws://127.0.0.1:'+t.player+'/',protocols.split(',').map(x=>x.trim()),{origin:ctx.origin,maxPayload:524288,perMessageDeflate:false,handshakeTimeout:4000});
   downstream.add(up);
   const queue=[];
   up.on('open',()=>{for(const [b,binary] of queue)up.send(b,{binary});queue.length=0});
   up.on('message',(b,binary)=>{if(front.readyState===1&&front.bufferedAmount<2000000)front.send(b,{binary});else up.terminate()});
   front.on('message',(b,binary)=>{
    if(up.readyState===1&&up.bufferedAmount<2000000)up.send(b,{binary});
    else if(up.readyState===0&&queue.length<8)queue.push([b,binary]);
    else front.terminate()
   });
   up.on('error',()=>up.terminate());front.on('error',()=>front.terminate());
   up.on('close',()=>{downstream.delete(up);front.close(1012,'session ended')});
   front.on('close',()=>up.terminate())
  })
 }
 async function start(startRender=true){
  await sessions.start();
  const handler=(req,res)=>httpRequest(req,res).catch(()=>respond(res,400,{error:'无效的请求。'}));
  const serverOpts={requestTimeout:15000,headersTimeout:9000,maxHeaderSize:24576};
  web=n.scheme==='https'?https.createServer({...serverOpts,...certificate(paths.root,n)},handler):http.createServer(serverOpts,handler);
  web.on('upgrade',upgrade);
  web.on('clientError',(_,socket)=>socket.destroy());
  await new Promise((resolve,reject)=>{web.once('error',reject);web.listen(n.port,n.listen,resolve)});
  live=true;tunnel.start(cfg.gateway);
  if(startRender)sessions.renderer.start();
  log('web','info','看板入口已就绪，信令与会话仅在本机提供。')
 }
 async function close(){
  closing=true;live=false;tunnel.off();
  for(const ws of gate.clients)ws.terminate();
  for(const c of downstream)c.terminate();
  if(web){web.closeAllConnections();await new Promise(r=>web.close(r))}
  await sessions.close()
 }
 return {state,start,close,sessions,tunnel}
}
module.exports={stage};
