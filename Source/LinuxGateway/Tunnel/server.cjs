'use strict';
/** Only the HTTP routes in routes.cjs and browser signalling traverse a single
 * mutually authenticated WSS link. The gateway never accepts a hostname,
 * path rewrite rule, shell operation or TCP destination from either peer.
 */
const fs=require('node:fs'),http=require('node:http'),path=require('node:path'),crypto=require('node:crypto');
const {WebSocketServer,WebSocket}=require('ws');
const {permitted,validPath,wsToken}=require('./routes.cjs');
const key=()=>crypto.randomBytes(32).toString('base64url');
const digest=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===b.length&&crypto.timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));
const send=(ws,msg)=>{
 if(ws?.readyState!==1||ws.bufferedAmount>12*1024*1024)return false;
 ws.send(JSON.stringify(msg));return true
};
const read=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
function put(f,data){
 const t=f+'.'+key().slice(0,8);
 fs.writeFileSync(t,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});fs.renameSync(t,f)
}
const now=()=>new Date().toISOString();
const audit=(type,reason='')=>console.log(JSON.stringify({at:now(),component:'gateway',type,reason:String(reason).slice(0,100)}));
const secHeaders={'Cache-Control':'no-store','Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; script-src 'self'; font-src 'self'; connect-src 'self' wss:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'"};
function reply(res,status,body,headers={}){
 if(res.destroyed||res.headersSent)return;
 res.writeHead(status,{...secHeaders,'Content-Type':'application/json; charset=utf-8',...headers});
 res.end(Buffer.isBuffer(body)||typeof body==='string'?body:JSON.stringify(body))
}
function loginPage(note=''){
 return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>访问验证 · 远程渲染</title><style>*{box-sizing:border-box}body{margin:0;color:#eef7f9;background:radial-gradient(ellipse at 16% 4%,#244553 0%,#0e222f 52%,#081720 92%);min-height:100dvh;display:grid;place-items:center;font:15px "Microsoft YaHei",system-ui,sans-serif}main{padding:32px;width:min(410px,96vw)}svg{color:#69dec4}h1{font-size:27px;margin:30px 0 10px}p{line-height:1.7;color:#a7bfca}input,button{width:100%;border:1px solid #506473;background:#122d3a;border-radius:8px;font:inherit;padding:14px;margin:6px 0;color:#effafb}button{border:0;font-weight:600;cursor:pointer;background:#67dfc5;color:#09232c}button:hover{background:#a5f1df}label{display:block;margin-top:30px}output{color:#ffc488;display:block;margin:6px 0}</style><main><svg width="46" height="38" viewBox="0 0 48 40" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m2 13 22-10 22 10-22 10zM2 21l22 10 22-10M2 29l22 10 22-10"/></svg><h1>连接远程渲染</h1><p>使用管理员提供的访问码进入看板。<br>请在受信任的设备上操作。</p><form action="/_twin/login" method="post"><label for="code">访问码</label><input id="code" name="code" type="password" autocomplete="current-password" required maxlength="120" autofocus><output role="alert">'+note+'</output><button>验证并进入</button></form></main></html>'
}
// A fragment is never sent to the HTTP server. Clear it before submitting the
// existing same-origin form; failed POSTs render a plain manual login page.
const autoLogin=`(()=>{
 const code=new URLSearchParams(location.hash.slice(1)).get('code');
 if(location.hash)history.replaceState(null,'',location.pathname);
 if(document.body.dataset.authorized==='yes'){location.replace('/');return}
 if(code===null)return;
 if(!/^[A-Za-z0-9_-]{1,120}$/.test(code)){
  document.querySelector('output').textContent='分享链接无效，请手动输入访问码。';return
 }
 const input=document.getElementById('code');
 input.autocomplete='off';
 input.value=code;
 input.form.requestSubmit();
})();`;
const loginHash=crypto.createHash('sha256').update(autoLogin).digest('base64');
function showLogin(res,authorized=false){
 const page=loginPage().replace('<main>',`<body data-authorized="${authorized?'yes':'no'}"><main>`);
 const csp=secHeaders['Content-Security-Policy'].replace("script-src 'self'",`script-src 'sha256-${loginHash}'`);
 reply(res,200,page.replace('</html>',`<script>${autoLogin}</script></body></html>`),
  {'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':csp})
}
function start({settings,credentials,state}){
 const config=read(settings);
 const origin=new URL(config.publicUrl).origin;
 const tunnelOrigin=new URL(config.endpoint).origin.replace('wss:','https:');
 const hosts=new Set([new URL(origin).host,new URL(tunnelOrigin).host]);
 let secrets=read(credentials),link=null,peerStatus={},lastPong=0,connectedAt='',seq=0;
 const clients=new Map(),pending=new Map(),sessions=new Map(),attempts=new Map(),issuers=new Map();
 // Keep only high entropy token hashes. Credential rotation or a different origin invalidates the cache.
 const seatsFile=path.join(path.dirname(credentials),'visitors.json');
 const shareFile=path.join(path.dirname(credentials),'share.json');
 function legacy(){
  try{
   const share=read(shareFile);
   if(share.origin===origin&&share.readerHash===secrets.readerHash&&secrets.deviceHash&&
      share.deviceHash===secrets.deviceHash&&Number.isSafeInteger(share.expiresAt)&&share.expiresAt>Date.now()&&
      /^[a-f0-9]{64}$/.test(share.hash))return {...share,id:'legacy-'+share.hash.slice(0,16)}
  }catch{/* No active link. Manual login stays available. */}
 }
 function links(){
  const list=(secrets.shares||[]).filter(v=>v.origin===origin&&v.deviceHash===secrets.deviceHash&&v.expiresAt>Date.now());
  const old=legacy();
  if(old)list.push(old);
  return list
 }
 const manual=code=>crypto.scryptSync(code,secrets.salt,32).toString('hex');
 // Only the paired device can open saved codes. Never put a code in state, logs or a guest route.
 function access(data,device){
  const {op,minutes,id,code}=data;
  const vault=crypto.hkdfSync('sha256',Buffer.from(device),Buffer.from(origin),'render-access-v1',32);
  const seal=(text,label)=>{
   const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',vault,iv);
   cipher.setAAD(Buffer.from(label));
   return Buffer.concat([iv,cipher.update(text,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64')
  };
  const open=(value,label)=>{
   if(!value)return '';
   try{
    const b=Buffer.from(value,'base64'),d=crypto.createDecipheriv('aes-256-gcm',vault,b.subarray(0,12));
    d.setAAD(Buffer.from(label));d.setAuthTag(b.subarray(-16));
    return Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString('utf8')
   }catch{return ''}
  };
  const save=next=>{put(credentials,next);secrets=next};
  const shares=links().filter(x=>!x.id.startsWith('legacy-'));
  const revokeSessions=source=>{
   for(const [h,issuer] of issuers)if(issuer===source){sessions.delete(h);issuers.delete(h)}
   for(const c of clients.values())if(!sessions.has(c.sid))c.ws.close(1008,'access ended');
   persist()
  };
  if(op==='create'){
   if(!Number.isInteger(minutes)||minutes<1||minutes>43200||shares.length>=64)throw Error();
   const text=key(),ref=key().slice(0,20),expiresAt=Date.now()+minutes*60000;
   shares.push({id:ref,hash:digest(text),sealed:seal(text,ref),expiresAt,origin,deviceHash:secrets.deviceHash});
   save({...secrets,shares})
  }else if(op==='revoke'){
   const item=links().find(x=>x.id===id);
   if(!item)throw Error();
   if(id.startsWith('legacy-'))fs.unlinkSync(shareFile);
   else save({...secrets,shares:shares.filter(x=>x.id!==id)});
   revokeSessions(id)
  }else if(op==='bind'||op==='rotate'){
   const text=op==='rotate'&&data.random===true?key().slice(0,24):code;
   if(typeof text!=='string'||!/^[A-Za-z0-9_-]{12,96}$/.test(text)||text.length===43)throw Error();
   if(op==='bind'){
    if(!eq(manual(text),secrets.readerHash))throw Error();
    save({...secrets,readerVault:seal(text,secrets.readerHash)})
   }else{
    const salt=key(),readerHash=crypto.scryptSync(text,salt,32).toString('hex');
    // Carry over the old CLI share on an explicit reader-code rotation.
    const old=legacy();
    if(old){
     const ref='prior-'+old.hash.slice(0,16),value=open(old.sealed,old.id);
     shares.push({id:ref,hash:old.hash,sealed:value?seal(value,ref):'',expiresAt:old.expiresAt,origin,deviceHash:secrets.deviceHash})
    }
    save({...secrets,salt,readerHash,shares,readerVault:seal(text,readerHash)});
    for(const [h,issuer] of issuers)if(old&&issuer===old.id)issuers.set(h,'prior-'+old.hash.slice(0,16));
    for(const h of sessions.keys())if(!issuers.has(h))sessions.delete(h);
    revokeSessions('reader')
   }
  }else if(op==='bindShare'){
   const item=links().find(x=>x.id===id);
   if(!item||typeof code!=='string'||code.length!==43||!eq(item.hash,digest(code)))throw Error();
   if(id.startsWith('legacy-'))put(shareFile,{...item,sealed:seal(code,id)});
   else{item.sealed=seal(code,id);save({...secrets,shares})}
  }else if(op!=='list')throw Error();
  return {code:open(secrets.readerVault,secrets.readerHash),links:links().map(x=>({
   id:x.id,expiresAt:x.expiresAt,code:open(x.sealed,x.id)
  }))}
 }
 const scope=()=>digest(JSON.stringify([origin,config.accessMinutes,secrets.readerHash,secrets.deviceHash||'']));
 function persist(){
  try{put(seatsFile,{scope:scope(),expires:[...sessions].map(([h,t])=>[h,t,issuers.get(h)])});return true}
  catch{audit('visitor-cache-unavailable');return false}
 }
 if(fs.existsSync(seatsFile)){
  try{
   const record=read(seatsFile);
   const allowed=new Set(['reader',...links().map(x=>x.id)]);
   if(eq(record.scope,scope()))for(const [h,t,issuer] of record.expires.slice(0,4096)){
    if(issuer&&!allowed.has(issuer))continue;
    if(/^[a-f0-9]{64}$/.test(h)&&Number.isSafeInteger(t)&&t>Date.now()&&t<=Date.now()+config.accessMinutes*60000){
     sessions.set(h,t);if(issuer)issuers.set(h,issuer)
    }
   }
  }catch{sessions.clear();audit('visitor-cache-invalid')}
 }
 const connector=new WebSocketServer({noServer:true,maxPayload:12*1024*1024,perMessageDeflate:false});
 const player=new WebSocketServer({noServer:true,maxPayload:512*1024,perMessageDeflate:false,handleProtocols:ps=>ps.has('pixel-streaming')?'pixel-streaming':false});
 const status=()=>({time:now(),connected:!!link&&link.readyState===1,connectedAt,lastPong,paired:!!secrets.deviceHash,clients:clients.size,requests:pending.size,service:peerStatus,protocol:1});
 function sync(){if(state)try{put(state,status())}catch{audit('state-unwritable')}}
 function logoutConnections(){
  for(const c of clients.values())c.ws.close(1012,'link ended');
  clients.clear();
  for(const {res,timer} of pending.values()){clearTimeout(timer);reply(res,503,{error:'渲染主机已离线，正在等待重连。'})}
  pending.clear();peerStatus={};connectedAt='';lastPong=0
 }
 const cookie=req=>(req.headers.cookie||'').match(/(?:^|; *)__Host-render_access=([a-zA-Z0-9_-]{43})(?:;|$)/)?.[1];
 function seat(req){
  const value=cookie(req);
  if(!value)return false;
  const id=digest(value),until=sessions.get(id);
  if(!until||until<=Date.now())return false;
  return id
 }
 function allowed(ip,limit=15){
  if(!attempts.has(ip)&&attempts.size>=4096)attempts.delete(attempts.keys().next().value);
  const t=Date.now();let x=attempts.get(ip);
  if(!x||x.end<t){x={end:t+60000,n:0};attempts.set(ip,x)}
  return ++x.n<=limit
 }
 const html={'Content-Type':'text/html; charset=utf-8'};
 const ip=req=>String(req.headers['x-real-ip']||req.socket.remoteAddress||'').slice(0,80);
 const local=req=>['::1','127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
 const peerOk=req=>local(req)&&hosts.has(req.headers.host)&&req.headers['x-forwarded-proto']==='https';
 async function incoming(req,res){
  const route=String(req.url||'').split('?')[0];
  if(!validPath(route)||!local(req))return reply(res,404,{error:'未提供此入口。'});
  if(req.url==='/_twin/health'&&req.headers.host==='127.0.0.1:'+config.loopbackPort&&!req.headers['x-forwarded-proto'])return reply(res,200,status());
  if(!peerOk(req)||req.headers.host!==new URL(origin).host)return reply(res,421,{error:'入口地址不匹配。'});
  if(req.method==='POST'&&req.headers.origin!==origin)return reply(res,403,{error:'来源不匹配。'});
  if(req.method==='GET'&&route==='/_twin/login')return showLogin(res,!!seat(req));
  if(req.method==='POST'&&route==='/_twin/login'){
   if(!allowed(ip(req))||!allowed('*',160))return reply(res,429,loginPage('尝试次数较多，请稍后再试。'),html);
   let data='';for await(const b of req){data+=b.toString();if(data.length>1024)return reply(res,413,{})}
   const code=new URLSearchParams(data).get('code')||'';
   const share=/^[\w-]{43}$/.test(code)&&links().find(x=>eq(x.hash,digest(code)));
   const expires=share?.expiresAt;
   const valid=expires?expires>Date.now():await new Promise(resolve=>crypto.scrypt(code,secrets.salt,32,(e,v)=>resolve(!e&&eq(v.toString('hex'),secrets.readerHash))));
   if(!valid)return reply(res,401,loginPage('访问码无效或分享链接已过期，请核对后重试。'),html);
   if(sessions.size>=4096)return reply(res,503,{error:'访问人数已达上限。'});
   const until=Math.min(Date.now()+config.accessMinutes*60000,expires||Infinity);
   const id=key();sessions.set(digest(id),until);issuers.set(digest(id),share?.id||'reader');persist();
   return reply(res,303,'',{'Location':'/','Set-Cookie':'__Host-render_access='+id+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+Math.ceil((until-Date.now())/1000)})
  }
  if(req.method==='POST'&&route==='/_twin/logout'){
   const id=seat(req);
   if(id){
    sessions.delete(id);issuers.delete(id);
    if(!persist()){try{fs.unlinkSync(seatsFile)}catch{return reply(res,503,{error:'退出未持久化，请联系网关管理员。'})}}
    for(const c of clients.values())if(c.sid===id)c.ws.close(1008,'access ended')
   }
   return reply(res,303,'',{'Location':'/','Set-Cookie':'__Host-render_access=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'})
  }
  if(!permitted(req.method,route))return reply(res,404,{error:'未提供此入口。'});
  if(!seat(req))return route==='/'||route==='/index.html'?showLogin(res):reply(res,401,{error:'访问授权已过期，请刷新页面重新验证。'});
  if(!link)return route==='/'||route==='/index.html'?reply(res,503,'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="refresh" content="6"><title>等待连接</title><body style="font:18px system-ui;color:#ecf6f8;background:#0b2230;text-align:center;padding:30vh 12vw">渲染主机暂时离线，正在自动重连…</body></html>',html):reply(res,503,{error:'反向隧道未连接。'});
  if(pending.size>=160||!allowed(ip(req)+'-request',360))return reply(res,429,{error:'访问过于频繁。'});
  let data='';if(req.method==='POST')for await(const b of req){data+=b.toString();if(data.length>16384)return reply(res,413,{})}
  const id='h'+(++seq);const timer=setTimeout(()=>{pending.delete(id);reply(res,504,{error:'渲染主机响应超时。'})},12000);
  pending.set(id,{res,timer});
  res.on('close',()=>{clearTimeout(timer);pending.delete(id)});
  if(!send(link,{k:'req',id,method:req.method,route,body:data,ip:ip(req)}))reply(res,503,{error:'转发繁忙，请稍后再试。'})
 }
 function resetLink(ws,reason){
  if(link!==ws)return;
  link=null;logoutConnections();sync();audit('disconnected',reason)
 }
 function fromLink(ws,raw,device){
  if(ws!==link)return;
  let msg;
  try{msg=JSON.parse(raw.toString())}catch{return ws.terminate()}
  if(!msg||typeof msg!=='object')return ws.terminate();
  switch(msg.k){
   case 'access':{
    if(typeof msg.id!=='string'||!/^[\w-]{16,64}$/.test(msg.id))return ws.terminate();
    try{send(ws,{k:'accessResult',id:msg.id,value:access(msg.data,device)})}
    catch{send(ws,{k:'accessResult',id:msg.id,error:true})}
    break
   }
   case 'state':
    peerStatus={page:!!msg.page,signal:!!msg.signal,renderer:!!msg.renderer,decoding:Math.max(0,Math.min(128,Number(msg.decoding)||0)),protocol:String(msg.protocol||'').slice(0,12)};
    sync();break;
   case 'res':{
    const p=pending.get(msg.id);
    if(!p)break;
    pending.delete(msg.id);clearTimeout(p.timer);
    const type=typeof msg.type==='string'&&/^(?:text\/(?:plain|html|css|javascript)|application\/(?:json|javascript)|image\/(?:png|jpeg|webp|svg\+xml|x-icon)|font\/woff2)(?:;\s*charset=utf-8)?$/i.test(msg.type)?msg.type:'application/octet-stream';
    const body=typeof msg.data==='string'?Buffer.from(msg.data,'base64'):Buffer.alloc(0);
    reply(p.res,Number.isInteger(msg.status)&&msg.status>=200&&msg.status<=599?msg.status:502,body,{'Content-Type':type});
    break
   }
   case 'ws':{
    const c=clients.get(msg.id);if(!c||c.ws.readyState!==1)break;
    if(typeof msg.data!=='string'||msg.data.length>750000||c.ws.bufferedAmount>2e6)c.ws.close(1013);
    else c.ws.send(Buffer.from(msg.data,'base64'),{binary:!!msg.binary});break
   }
   case 'end':clients.get(msg.id)?.ws.close(1012,'upstream closed');break;
   default:ws.terminate()
  }
 }
 function attach(ws,req,identity){
  if(link&&link!==ws){const old=link;resetLink(old,'replaced');old.terminate()}
  if(identity.first){
   const next={...secrets,deviceHash:digest(identity.device),invitationHash:'',invitationExpiry:0};
   try{put(credentials,next);secrets=next}catch{ws.close(1011,'storage');return}
   audit('paired')
  }
  link=ws;lastPong=Date.now();connectedAt=now();
  ws.on('pong',()=>{if(link===ws)lastPong=Date.now()});
  ws.on('message',buf=>fromLink(ws,buf,identity.device));
  ws.on('close',()=>resetLink(ws,'peer closed'));
  ws.on('error',()=>ws.terminate());
  send(ws,{k:'hello',v:1,accessVersion:1,origin,turn:config.turnUrls,turnSecret:secrets.turnSecret,ttl:config.credentialSeconds,relayMin:config.relayMin,relayMax:config.relayMax});
  sync();audit('connected')
 }
 function authorize(req){
  const device=String(req.headers.authorization||'').replace(/^Bearer /,'');
  if(!/^[-_A-Za-z0-9]{43}$/.test(device))return null;
  if(secrets.deviceHash&&eq(digest(device),secrets.deviceHash))return {device,first:false};
  const invite=String(req.headers['x-pair-invitation']||'');
  if(!secrets.deviceHash&&secrets.invitationHash&&secrets.invitationExpiry>Date.now()&&eq(digest(invite),secrets.invitationHash))return {device,first:true};
  return null
 }
 function deny(socket,code=403){
  const name=http.STATUS_CODES[code]||'Rejected';
  socket.end('HTTP/1.1 '+code+' '+name+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
 }
 function upgrade(req,socket,head){
  socket.on('error',()=>socket.destroy());
  if(!peerOk(req))return deny(socket);
  if(req.url==='/_twin/connect'&&req.headers.host===new URL(tunnelOrigin).host){
   if(req.headers.origin||!allowed(ip(req)+'-connect',30))return deny(socket);
   const auth=authorize(req);if(!auth)return deny(socket,401);
   return connector.handleUpgrade(req,socket,head,ws=>attach(ws,req,auth))
  }
  if(!permitted('WS',req.url)||req.headers.host!==new URL(origin).host||req.headers.origin!==origin)return deny(socket);
  const sid=seat(req);
  if(!sid||!wsToken(req.headers['sec-websocket-protocol']))return deny(socket,401);
  if(!link||clients.size>=128||!allowed(ip(req)+'-ws',60))return deny(socket,503);
  player.handleUpgrade(req,socket,head,ws=>{
   const id='w'+(++seq);clients.set(id,{ws,sid});
   if(!send(link,{k:'open',id,route:'/ws/player',protocols:req.headers['sec-websocket-protocol']}))ws.close(1013);
   ws.on('error',()=>ws.terminate());
   ws.on('message',(b,binary)=>{if(!send(link,{k:'ws',id,data:b.toString('base64'),binary}))ws.close(1013)});
   ws.on('close',()=>{if(clients.delete(id))send(link,{k:'end',id})})
  })
 }
 const server=http.createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:24576},(req,res)=>incoming(req,res).catch(()=>reply(res,400,{error:'请求格式有误。'})));
 server.on('upgrade',upgrade);
 server.on('clientError',(_,s)=>s.destroy());
 const timer=setInterval(()=>{
  if(link){if(Date.now()-lastPong>24000)link.terminate();else if(link.readyState===1)link.ping()}
  const previous=sessions.size;
  for(const [id,t] of sessions)if(t<=Date.now()){sessions.delete(id);issuers.delete(id)}
  if(previous!==sessions.size)persist();
  for(const c of clients.values())if(!sessions.has(c.sid))c.ws.close(1008,'access expired');
  sync()
 },7000);timer.unref();
 function close(){
  clearInterval(timer);if(link)link.terminate();logoutConnections();
  for(const x of player.clients)x.terminate();
  server.closeAllConnections();server.close()
 }
 server.listen(config.loopbackPort,'127.0.0.1',()=>{sync();audit('ready')});
 return {server,close,status}
}
if(require.main===module){
 const app=start({settings:process.env.EDGE_SETTINGS||'/etc/render-edge/config.json',credentials:process.env.EDGE_SECRET||'/var/lib/render-edge/credentials.json',state:process.env.EDGE_STATE||'/run/render-edge/state.json'});
 process.on('SIGTERM',()=>app.close());process.on('SIGINT',()=>app.close())
}
module.exports={start};
