'use strict';
const {ControlPlaneStore}=require('../../ControlPlane/src/database.ts');
const {TicketService}=require('../../ControlPlane/src/tickets.ts');
const {verifyPassword}=require('../../ControlPlane/src/passwords.ts');
const {PlayerAuth}=require('../../SignallingWebServer/src/PlayerAuth.ts');
const {SignallingServer}=require('../../Signalling/src/SignallingServer.ts');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {token,equal,write,file,bucket}=require('./util.cjs');
const {engine}=require('./render.cjs');
const {wsToken}=require('./routes.cjs');
const {sessionMedia}=require('./media.cjs');
const {turnPath,credentials}=require('./relay.cjs');
const {fit,feedback,updateOutputs}=require('./output.cjs');

function iceOptions(cfg,secret,remote,kind,localSecret){
 const iceServers=[];
 const n=cfg.network;
 if(n.stun.length)iceServers.push({urls:n.stun});
 if(kind==='player'){
  if(remote&&secret?.turn?.length)iceServers.push(credentials(secret.turn,secret.turnSecret,secret.ttl));
  if(!remote&&n.turn.length)iceServers.push(credentials(n.turn,localSecret,n.ttl))
 }
 const force=kind==='player'&&(remote?cfg.gateway.relayOnly:n.relayOnly);
 return {iceServers,...(force?{iceTransportPolicy:'relay'}:{})}
}

function createSessions({cfg,paths,log,guard,recovery,gateway}){
 const DB=new ControlPlaneStore({dbPath:path.join(paths.data,'sessions.sqlite')});
 DB.migrate();DB.markStaleSessionsFailed();
 DB.pruneCompleteSessions(new Date(Date.now()-cfg.service.retentionDays*86400000).toISOString());
 const values={name:cfg.project.name,ueExecutable:paths.exe,defaultResolution:{width:cfg.render.width,height:cfg.render.height},
 extraArgs:cfg.project.args,interactionSchemaVersion:cfg.project.protocol,capabilities:['video','interaction','response']};
 const record=DB.listProjects()[0];
 const project=record?DB.updateProject(record.id,values):DB.createProject(values);
 const privateFile=path.join(paths.secrets,'tickets.key'),publicFile=path.join(paths.secrets,'tickets.pub');
 if(!fs.existsSync(privateFile)){
  const keys=crypto.generateKeyPairSync('ed25519');
  write(privateFile,keys.privateKey.export({type:'pkcs8',format:'pem'}))
 }
 write(publicFile,crypto.createPublicKey(fs.readFileSync(privateFile)).export({type:'spki',format:'pem'}));
 const tickets=new TicketService(privateFile,'render-control','render-signal');
 const auth=new PlayerAuth(publicFile,'render-control','render-signal');
 const routes=new Map();
 const ended=new Map(),sessions=new Map(),accessRate=bucket(10,60000),sessionRate=bucket(75,60000);
 const update=()=>updateOutputs(cfg.render,renderer.slots,sessions,log,Date.now(),guard.freshSample());
 let signal,ready=false,closing=false;
 const localSecret=paths.stagedAccess||file(path.join(paths.secrets,'access.json'),{});
 const decoding=s=>!!s.player&&s.lastDecode>0&&Date.now()-s.lastDecode<22000;
 const renderer=engine({cfg,paths,log,hasSessions:()=>sessions.size>0,decoding:slot=>Array.from(sessions.values()).some(s=>s.slot===slot&&decoding(s)),
  registered:id=>!!signal?.streamerRegistry.find(id)?.streaming,guard,recovery,onLost:(id,reclaimed)=>{
  for(const s of sessions.values())if(s.slot.id===id){
   if(reclaimed){end(s,'资源保护回收');continue}
   s.renderLost=true;s.lastDecode=null;
   if(s.player)try{s.player.protocol.disconnect(1012,'renderer recovery')}catch{}
  }
 }});
 function lifecycle(info,attached){
  const ident=auth.getLifecycleIdentity(info);
  const s=ident&&sessions.get(ident.sessionId);
  if(closing||!s||s.slot.id!==ident.streamerId)return;
  if(!attached&&s.connection!==ident.connectionId)return;
  if(s.player){routes.get(s.player)?.close();routes.delete(s.player)}
  if(attached){
   const g=s.remote?gateway():null;
   const opts=g?.turn?.length?{urls:g.turn,key:g.turnSecret,lifetime:g.ttl,low:g.relayMin,high:g.relayMax,ca:cfg.gateway.caFile,only:cfg.gateway.relayOnly}:
    !s.remote&&cfg.network.turn.length?{urls:cfg.network.turn,key:localSecret.turn,lifetime:cfg.network.ttl,only:cfg.network.relayOnly}:null;
   const pathTurn=opts?turnPath({...opts,paths,log}):null;
   routes.set(info.player,sessionMedia(cfg,s,log,pathTurn))
  }
  const now=Date.now();
  if(attached&&s.player&&s.player!==info.player){try{s.player.protocol.disconnect(1000,'replaced')}catch{}}
  s.player=attached?info.player:null;
  s.sample=null;
  s.connection=ident.connectionId;s.touch=now;
  s.renderLost=false;
  s.expiresConnection=attached?0:now+cfg.session.graceSeconds*1000;
  if(!closing)update();
  if(!attached)s.lastDecode=null;
  const occurred=Math.max(now,(s.lastEvent||0)+1);s.lastEvent=occurred;
  DB.applyPlayerLifecycleEvent({eventId:crypto.randomUUID(),type:attached?'player.attached':'player.detached',sessionId:s.id,
   streamerId:s.record.streamer_id,connectionId:s.connection,occurredAt:new Date(occurred).toISOString(),
   disconnectDeadlineAt:new Date(now+cfg.session.graceSeconds*1000).toISOString()});
  log('session','info',(attached?'用户已接入 ':'用户已离开 ')+s.id.slice(0,8)+(s.remote?' · 网关':' · 内网'))
 }
 function makeSignal(){
  const options=auth.wsOptions();
  const verify=options.verifyClient;
  return new SignallingServer({
   streamerPort:cfg.ports.streamer,streamerHost:'127.0.0.1',playerPort:cfg.ports.player,playerHost:'127.0.0.1',peerOptions:{iceServers:[]},
   maxSubscribers:cfg.render.policy==='shared'?cfg.render.capacity:1,playerKeepaliveTimeout:35000,
   peerOptionsProvider:({kind,request})=>{
    const remote=!!cfg.gateway.publicUrl&&request.headers.origin===new URL(cfg.gateway.publicUrl).origin;
    const relay=gateway();
    return iceOptions(cfg,relay,remote,kind,localSecret.turn)
   },
   streamerWsOptions:{maxPayload:1048576,perMessageDeflate:false,verifyClient:info=>{
    const origin=info.req.headers.origin;
    if(!origin||origin==='http://127.0.0.1:'+cfg.ports.streamer||origin==='http://127.0.0.1')return true;
    log('signal','warn','本机推流来源与预期不符 '+String(origin).split('?')[0].slice(0,90));
    return false
   }},
   forwardMedia:(player,side,msg,send)=>routes.get(player)?.send(side,msg,send),
   authorizeStreamerId:({requestedId,collided})=>{
    if(!collided&&renderer.slots.has(requestedId))return requestedId;
    log('signal','warn',collided?'检测到重复的 UE 注册。':'UE 提交了不同的实例标识。');
    return null
   },
   playerWsOptions:{...options,perMessageDeflate:false,maxPayload:524288,
    verifyClient:(info,done)=>{
     if(!wsToken(info.req.headers['sec-websocket-protocol']))return done(false,401,'Ticket required');
     verify(info,done)
    }},
   authorizePlayerSubscription:request=>{
    if(!auth.authorizeSubscription(request))return false;
    const ident=auth.getLifecycleIdentity(request);
    const s=ident&&sessions.get(ident.sessionId);
    return !!s&&s.slot.id===request.streamerId&&Date.now()<s.expires
   },
   onPlayerSubscribed:info=>lifecycle(info,true),onPlayerUnsubscribed:info=>lifecycle(info,false)
  })
 }
 function end(s,why){
  if(!s||!sessions.delete(s.id))return;
  if(['空闲超时','达到会话时长','管理员结束'].includes(why)){
   if(ended.size>=1000)ended.delete(ended.keys().next().value);
   ended.set(s.id,{until:Date.now()+1800000,resume:s.resume,origin:s.origin,remote:s.remote,reason:why})
  }
  if(s.player){routes.get(s.player)?.close();routes.delete(s.player);try{s.player.protocol.disconnect(1000,'session ended')}catch{}}
  DB.updateSession(s.id,{status:'closed',closed_at:new Date().toISOString()});
  if(!closing)renderer.release(s.slot.id,s.id);
  if(!closing)update();
  log('session','info','结束 '+s.id.slice(0,8)+' · '+why)
 }
 const sweep=setInterval(()=>{
  const now=Date.now();
  for(const [id,r] of ended)if(r.until<now)ended.delete(id);
  for(const s of sessions.values()){
   if(now>s.expires)end(s,'达到会话时长');
   else if(s.expiresConnection&&s.expiresConnection<now)end(s,'断线保留到期');
   else if(now-s.touch>cfg.session.heartbeatSeconds*1000)end(s,'用户心跳超时');
   else if(cfg.session.idleSeconds>0&&now-s.lastAction>cfg.session.idleSeconds*1000)end(s,'空闲超时')
  }
  if(!closing)update();
 },2200);sweep.unref();
 function inspect(data,origin,remote){
  const s=sessions.get(data?.sid);
  return s&&s.remote===remote&&s.origin===origin&&equal(data?.resume,s.resume)&&s.expires>Date.now()?s:null
 }
 function checkEnded({data,origin,remote}){
  const old=ended.get(data?.sid);
  if(old&&old.origin===origin&&old.remote===remote&&equal(old.resume,data?.resume)&&old.until>Date.now())
   return {status:410,data:{code:'ended',error:old.reason+'，本次观看已结束。'}}
 }
 function openSession({origin,remote,data,ip}){
  const stopped=checkEnded({origin,remote,data});if(stopped)return stopped;
  if(!sessionRate(ip))return {status:429,data:{error:'打开过于频繁，请稍后重试。'}};
  let s=inspect(data,origin,remote);
  if(!s&&!remote&&cfg.network.access==='code'){
   if(!accessRate(ip))return {status:429,data:{error:'请求过多，请 1 分钟后再试。'}};
   if(typeof data?.code!=='string'||!data.code||data.code.length>128||!localSecret.reader||!verifyPassword(data.code,localSecret.reader))return {status:401,data:{code:'access',error:'请输入有效的内网访问码。'}}
  }
  if(!renderer.active())return {status:503,data:{code:'stopped',error:'渲染服务已停止，请联系管理员。'}};
  if(!s){
   if(sessions.size>=cfg.render.capacity)return {status:429,data:{code:'capacity',error:'观看人数已满，正在等待空位。'}};
   const slot=renderer.allocate();
   if(!slot)return {status:429,data:{code:'capacity',error:renderer.denial()||'暂无可用渲染实例，请稍后再试。'}};
   const user=DB.getOrCreateExternalUser('viewer',remote?'gateway':'intranet');
   const record=DB.createSession({userId:user.id,project,publicBaseUrl:origin,publicSignallingUrl:origin.replace(/^http/,'ws')+(remote?'/':cfg.network.prefix)+'ws/player',
    forceTurn:remote?cfg.gateway.relayOnly:cfg.network.relayOnly,ttlMs:cfg.session.minutes*60000});
   if(cfg.render.policy==='dedicated')slot.session=record.id;
   s={id:record.id,record,slot,origin,remote,ip,resume:token(),expires:Date.parse(record.expires_at),started:Date.now(),lastAction:Date.now(),touch:Date.now(),player:null,expiresConnection:0};
   sessions.set(s.id,s)
  }
  s.touch=Date.now();s.ip=ip;
  s.view=fit(cfg.render,data.viewport);s.hidden=data.viewport?.hidden===true;
  s.adaptiveVideo=remote&&data.viewport?.adaptiveVideo===true;
  const common={sid:s.id,resume:s.resume,expires:s.expires,protocol:cfg.project.protocol};
  if(s.slot.phase!=='ready'||!signal?.streamerRegistry.find(s.slot.id)?.streaming){
   return {status:202,data:{...common,code:'loading',message:'场景正在加载，请稍候。'}}
  }
  if(!s.player)DB.updateSession(s.id,{status:'ready',pid:s.slot.proc?.pid,ready_at:new Date().toISOString()});
  const grant=tickets.sign('ws-ticket',25000,{sid:s.id,sub:s.record.user_id,tenant:'viewer',origin,parentOrigin:origin,
   streamerId:s.slot.id,capabilities:values.capabilities,schemaVersion:cfg.project.protocol});
  s.expiresConnection=Date.now()+Math.max(cfg.session.graceSeconds,30)*1000;
  update();
  const out=s.slot.output;
  const rate=remote&&cfg.render.autoBitrate&&out?.remote?{min:out.low,max:out.high}:undefined;
  return {status:200,data:{...common,rate,ticket:grant.token,streamer:s.slot.id,ws:'ws/player',heartbeat:Math.min(10,Math.floor(cfg.session.heartbeatSeconds/3)),scope:remote?'gateway':'local',shared:cfg.render.policy==='shared'}}
 }
 function heartbeat(req){
  const s=inspect(req.data,req.origin,req.remote);
  if(!s)return checkEnded(req)||{status:401,data:{code:'expired',error:'会话已过期，请重新连接。'}};
  const now=Date.now();
  if(req.route==='/api/release'){end(s,'用户主动退出');return {status:200,data:{ok:true}}}
  const stats=req.data.stats||{};
  s.touch=now;if(req.data.active===true)s.lastAction=now;
  s.view=fit(cfg.render,req.data.viewport);s.hidden=req.data.viewport?.hidden===true;
  s.adaptiveVideo=s.remote&&req.data.viewport?.adaptiveVideo===true;
  if(cfg.render.autoBitrate&&s.player)feedback(s,stats,now);
  DB.markHeartbeat(s.id);
  if(Number.isSafeInteger(stats.frames)&&stats.frames>0&&s.player){
   const finite=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<1e9?Math.round(x*10)/10:null;
   const kind=x=>['host','srflx','prflx','relay'].includes(x)?x:'';
   if(s.frames!==stats.frames)s.lastDecode=now;
   Object.assign(s,{frames:stats.frames,fps:finite(stats.fps),bitrate:finite(stats.kbps),width:finite(stats.width),height:finite(stats.height),path:[kind(stats.local),kind(stats.remote)].filter(Boolean).join(' / ')})
  }
  return {status:200,data:{ok:true,expires:s.expires,ready:s.slot.phase==='ready',attached:!!s.player}}
 }
 function list(){
  return Array.from(sessions.values(),s=>({id:s.id,remote:s.remote,started:s.started,attached:!!s.player,
   decoding:decoding(s),slot:s.slot.index,frames:s.frames||0,fps:s.fps??null,bitrate:s.bitrate??null,width:s.width??null,height:s.height??null,path:s.path||'',media:routes.get(s.player)?.bindings()||[],expires:s.expires}))
 }
 function checkWebSocket(protocols,origin,remote){
  try{
   const claims=tickets.verify(wsToken(protocols),'ws-ticket');
   const s=sessions.get(claims.sid);
   return !!s&&s.remote===remote&&equal(origin,s.origin)&&equal(origin,claims.origin)&&s.slot.id===claims.streamerId&&Date.now()<s.expires
  }catch{return false}
 }
 return {renderer,list,openSession,heartbeat,checkWebSocket,ready:()=>ready,inspect,
   start:async()=>{signal=makeSignal();await signal.waitUntilListening();ready=true},
   end:id=>end(sessions.get(id),'管理员结束'),
   async stopRender(){
    closing=true;
    const stopping=renderer.stop();
    try{for(const s of sessions.values())end(s,'服务维护')}
    finally{try{await stopping}finally{closing=false}}
   },
   async close(){closing=true;ready=false;clearInterval(sweep);for(const s of sessions.values())end(s,'服务关闭');try{await renderer.close()}finally{try{await signal?.close()}finally{DB.close()}}}
 }
}
module.exports={createSessions,iceOptions};
