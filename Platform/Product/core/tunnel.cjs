'use strict';
const path=require('node:path'),fs=require('node:fs'),{WebSocket}=require('ws');
const {write,file,token,assert,redact}=require('./util.cjs');
const {permitted,wsToken}=require('./routes.cjs');
const {validIce,host}=require('./config.cjs');
function invitation(data){
 let end,entry;
 try{end=new URL(data.endpoint);entry=new URL(data.publicUrl)}catch{throw new Error('请导入由网关生成的配对文件。')}
 assert(data.v===1&&end.protocol==='wss:'&&end.pathname==='/_twin/connect'&&entry.protocol==='https:'&&entry.pathname==='/'&&[end,entry].every(u=>host(u.hostname)&&!u.username&&!u.password&&!u.search&&!u.hash),'配对地址无效，仅允许受信任的 WSS 和 HTTPS。');
 assert(typeof data.invitation==='string'&&/^[\w-]{43}$/.test(data.invitation),'配对信息不完整。');
 assert(data.expiresAt>Date.now(),'一次性邀请已过期，请在网关重新生成。');
 return {endpoint:end.href,publicUrl:entry.origin+'/',device:token(),invitation:data.invitation,turn:[],ttl:3600}
}
function open(auth,ca){
 const headers={Authorization:'Bearer '+auth.device};
 if(auth.invitation)headers['X-Pair-Invitation']=auth.invitation;
 return new WebSocket(auth.endpoint,{headers,ca,rejectUnauthorized:true,followRedirects:false,handshakeTimeout:9000,maxPayload:1100000,perMessageDeflate:false,minVersion:'TLSv1.2'})
}
function readHello(auth,msg){
 assert(msg.k==='hello'&&msg.v===1&&msg.origin===new URL(auth.publicUrl).origin,'网关入口不匹配，请重新配对。');
 assert(Array.isArray(msg.turn)&&msg.turn.length>0&&msg.turn.length<9&&msg.turn.every(x=>validIce(x,'turn')),'网关中继参数有误。');
 assert(typeof msg.turnSecret==='string'&&msg.turnSecret.length>=32&&msg.turnSecret.length<=192,'中继密钥长度无效。');
 assert(Number.isSafeInteger(msg.ttl)&&msg.ttl>=300&&msg.ttl<=172800,'中继有效期无效。');
 assert(Number.isInteger(msg.relayMin)&&Number.isInteger(msg.relayMax)&&msg.relayMin>=1024&&msg.relayMax<=65535&&msg.relayMin<msg.relayMax,'请升级网关并核对中继端口范围。');
 return {device:auth.device,endpoint:auth.endpoint,publicUrl:auth.publicUrl,turn:msg.turn,turnSecret:msg.turnSecret,ttl:msg.ttl,relayMin:msg.relayMin,relayMax:msg.relayMax}
}
const reason=e=>{
 const str=String(e?.message||e);
 if(/40[13]|auth|revok/i.test(str))return '配对已失效或被撤销，请在网关生成新邀请。';
 if(/certificate|cert_|tls|self[- ]signed/i.test(str))return '无法校验证书，请核对域名、信任链、有效期和系统时间。';
 if(/getaddrinfo|ENOTFOUND/i.test(str))return '无法解析网关域名，请核对 DNS。';
 return '网关暂不可达，正在重试。'+redact(e?.code||'')
};
function createTunnel({home,log,state,request,playerPort}){
 const filename=path.join(home,'secrets','gateway.json');
 const active=new Map();
 let accessVersion=0,pendingAccess;
 function finishAccess(msg){
  if(!pendingAccess||msg&&msg.id!==pendingAccess.id)return;
  const job=pendingAccess;pendingAccess=null;clearTimeout(job.timer);
  if(!msg)return job.reject(Error('网关未确认，请重新读取列表后核实。'));
  if(msg.error||!Array.isArray(msg.value?.links))return job.reject(Error('网关拒绝操作，请检查原码、有效期或链接数量（最多 64 条）。'));
  job.resolve(msg.value)
 }
 function access(data){
  assert(socket?.readyState===1&&status.phase==='online','网关未连接。');
  assert(accessVersion===1,'请先升级 Linux 网关，现有配对可继续使用。');
  assert(!pendingAccess&&socket.bufferedAmount<2e6,'网关正忙，请稍后重试。');
  assert(['list','bind','bindShare','rotate','create','revoke'].includes(data?.op),'无效的访问管理操作。');
  const id=token(16);
  return new Promise((resolve,reject)=>{
   pendingAccess={id,resolve,reject,timer:setTimeout(()=>finishAccess(),8000)};
   socket.send(JSON.stringify({k:'access',id,data}),err=>{if(err&&pendingAccess?.id===id)finishAccess()})
  })
 }
 let socket=null,auth=null,reported=null,timer,watch,retries=0,desired=false,ca;
 let status={phase:'unused',hint:'未配对，本地服务独立运行。',retryAt:0};
 function update(phase,hint,extra={}){
  if(phase!==status.phase||hint!==status.hint)log('tunnel',phase==='retry'?'warn':'info',hint);
  status={phase,hint,retryAt:0,...extra}
 }
 function off(){
  accessVersion=0;finishAccess();
  desired=false;clearTimeout(timer);clearInterval(watch);
  const old=socket;socket=null;
  if(old)old.terminate();
  for(const x of active.values())x.terminate();
  active.clear()
 }
 function retry(error){
  if(!desired)return;
  const wait=Math.min(60000,1200*2**Math.min(6,retries++))+Math.random()*450;
  update('retry',reason(error),{retryAt:Date.now()+Math.ceil(wait)});
  clearTimeout(timer);timer=setTimeout(connect,wait)
 }
 function openPlayer(msg,send){
  if(!permitted('WS',msg.route)||!wsToken(msg.protocols)||active.has(msg.id)||active.size>=80)return send({k:'end',id:msg.id});
  const client=new WebSocket('ws://127.0.0.1:'+playerPort()+'/',msg.protocols.split(',').map(s=>s.trim()),{origin:new URL(auth.publicUrl).origin,handshakeTimeout:5000,perMessageDeflate:false,maxPayload:524288});
  active.set(msg.id,client);
  client.pending=[];
  client.on('open',()=>{for(const p of client.pending)client.send(p.buffer,{binary:p.binary});client.pending=[]});
  client.on('message',(b,binary)=>{if(!send({k:'ws',id:msg.id,binary,data:b.toString('base64')}))client.terminate()});
  client.on('close',()=>{if(active.get(msg.id)===client){active.delete(msg.id);send({k:'end',id:msg.id})}});
  client.on('error',()=>client.terminate())
 }
 async function forward(msg,send){
  if(typeof msg.id!=='string'||!/^[wh]\d{1,15}$/.test(msg.id))throw new Error('id');
  if(msg.k==='req'){
   if(!['GET','HEAD','POST'].includes(msg.method)||!permitted(msg.method,msg.route)||typeof msg.body!=='string'||msg.body.length>16384)throw new Error('route');
   const origin=new URL(auth.publicUrl).origin;
   try{
    const res=await request({route:msg.route,method:msg.method,origin,remote:true,ip:String(msg.ip||'gateway').slice(0,75),data:msg.body?JSON.parse(msg.body):{}});
    const data=Buffer.isBuffer(res.data)?res.data:Buffer.from(JSON.stringify(res.data));
    if(data.length>8*1024*1024)throw new Error('asset size');
    send({k:'res',id:msg.id,status:res.status,type:res.type||'application/json; charset=utf-8',data:data.toString('base64')})
   }catch{send({k:'res',id:msg.id,status:400,data:''})}
  }else if(msg.k==='open')openPlayer(msg,send);
  else if(msg.k==='end')active.get(msg.id)?.terminate();
  else if(msg.k==='ws'){
   const c=active.get(msg.id);if(!c)return;
   if(typeof msg.data!=='string'||msg.data.length>720000)return c.terminate();
   const buffer=Buffer.from(msg.data,'base64'),binary=!!msg.binary;
   if(c.readyState===1&&c.bufferedAmount<2000000)c.send(buffer,{binary});
   else if(c.readyState===0&&c.pending.length<8)c.pending.push({buffer,binary});
   else c.terminate()
  }else throw new Error('protocol')
 }
 function connect(){
  if(!desired||!auth)return;
  if(!retries)update('connecting','正在验证网关与配对凭据。');
  let ws;try{ws=open(auth,ca)}catch(e){return retry(e)}
  socket=ws;
  let last=Date.now(),hello=false,failure;
  const send=msg=>{
   if(socket!==ws||ws.readyState!==1||ws.bufferedAmount>12*1024*1024)return false;
   ws.send(JSON.stringify(msg));return true
  };
  watch=setInterval(()=>{
   if(Date.now()-last>(hello?26000:12000))return ws.terminate();
   if(hello){ws.ping();send({k:'state',...state()})}
  },5000);
  ws.on('ping',()=>{last=Date.now()});ws.on('pong',()=>{last=Date.now()});
  ws.on('message',data=>{
   if(socket!==ws)return;
   last=Date.now();
   try{
    const msg=JSON.parse(data.toString());
    if(!hello){
     const next=readHello(auth,msg);
     accessVersion=msg.accessVersion;
     if(JSON.stringify(auth)!==JSON.stringify(next))write(filename,next);
     auth=next;reported=next;hello=true;retries=0;
     update('online','隧道已连接，公网媒体需以外部浏览器解码为准。',{since:Date.now()});
     send({k:'state',...state()});
    }else if(msg.k==='accessResult')finishAccess(msg);
    else forward(msg,send).catch(()=>ws.terminate())
   }catch(e){failure=e;ws.terminate()}
  });
  ws.on('error',e=>{failure=e});
  ws.on('close',()=>{
   if(socket!==ws)return;
   clearInterval(watch);socket=null;accessVersion=0;finishAccess();
   for(const c of active.values())c.terminate();
   active.clear();retry(failure)
  })
 }
 function start(cfg){
  off();reported=null;auth=null;retries=0;
  if(!cfg.endpoint){update('unused','未配对，本地服务独立运行。');return}
  try{
   const v=file(filename,null);
   if(!v||v.endpoint!==cfg.endpoint||v.publicUrl!==cfg.publicUrl){update('invalid','网关地址与本机凭据不匹配，请重新配对。');return}
   auth=v;if(v.turnSecret)reported=v;
   ca=cfg.caFile?fs.readFileSync(path.resolve(home,cfg.caFile)):undefined;
   desired=true;connect()
  }catch(e){update('invalid','网关凭据或证书不可用，内网不受影响。')}
 }
 async function pair(data,caFile=''){
  const next=invitation(data);
  const trust=caFile?fs.readFileSync(path.resolve(home,caFile)):undefined;
  const enrolled=await new Promise((resolve,reject)=>{
   const ws=open(next,trust);
   const timeout=setTimeout(()=>{ws.terminate();reject(new Error('网关认证超时，请检查证书和端口。'))},12500);
   ws.once('error',e=>{clearTimeout(timeout);reject(new Error(reason(e)))});
   ws.once('close',()=>{clearTimeout(timeout);reject(new Error('网关断开，请核对一次性邀请。'))});
   ws.once('message',raw=>{
    try{resolve(readHello(next,JSON.parse(raw.toString())))}catch(e){reject(e)}
    clearTimeout(timeout);ws.close()
   })
  });
  off();write(filename,enrolled);
  return {endpoint:enrolled.endpoint,publicUrl:enrolled.publicUrl,caFile,relayOnly:false}
 }
 function unpair(){
  off();auth=null;reported=null;fs.rmSync(filename,{force:true});update('unused','已解除本机配对。请在网关执行 revoke 使旧身份彻底失效。')
 }
 return {start,off,pair,unpair,access,status:()=>({...status,clients:active.size,turn:reported?.turn||[],relayMin:reported?.relayMin,relayMax:reported?.relayMax}),relay:()=>reported}
}
module.exports={createTunnel,invitation,readHello};
