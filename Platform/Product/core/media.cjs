'use strict';
// Per-viewer local UDP bindings for engines whose ICE allocator ignores the requested interval.
// Neither endpoint is supplied by a URL. This component never decrypts media or terminates DTLS.
const dgram=require('node:dgram'),net=require('node:net');
const {cards,lan}=require('./addresses.cjs');
function binding(data,server,client){
 if(!server||!client||data.length<32||data[0]!==0||data[1]!==1||data.readUInt32BE(4)!==0x2112a442||data.readUInt16BE(2)+20!==data.length)return false;
 for(let i=20;i+4<=data.length;){
  const n=data.readUInt16BE(i+2);
  if(i+4+n>data.length)return false;
  if(data.readUInt16BE(i)===6)return n<=514&&data.toString('ascii',i+4,i+n+4)===server+':'+client;
  i+=4+((n+3)&~3)
 }
 return false
}
function bindOne(address,port){
 return new Promise((resolve,reject)=>{
  const sock=dgram.createSocket({type:'udp4',reuseAddr:false});
  const fail=e=>{try{sock.close()}catch{}reject(e)};
  sock.once('error',fail);
  sock.bind({address,port,exclusive:true},()=>{
   sock.off('error',fail);sock.on('error',()=>{});
   try{sock.setRecvBufferSize(1048576);sock.setSendBufferSize(1048576)}catch{}
   resolve(sock)
  })
 })
}
function protect(sock){try{sock?.close()}catch{}}
async function endpoint(ip,lo,hi,gap){
 for(let p=lo;p<=hi&&p-lo<1024;p++){
  if(p===gap)continue;
  try{return await bindOne(ip,p)}catch(e){if(!['EADDRINUSE','EACCES'].includes(e.code))throw e}
 }
 throw Error('没有可用的媒体端口，请扩大 UDP 范围或检查冲突。')
}
async function checkMedia(c){
 const {mediaMin:lo,mediaMax:hi}=c.ports;
 const hints=[];
 const n=c.network;
 const ip=n.listen==='0.0.0.0'?'0.0.0.0':n.listen;
 if(hi-lo+1<c.render.capacity*3)hints.push('UDP 范围偏小，建议每位观看者预留至少 3 个端口。');
 let probe;
 try{probe=await endpoint(ip,lo,hi)}
 catch(e){throw new Error('UDP 媒体端口检查失败。'+(e.code||e.message))}
 finally{protect(probe)}
 return hints
}
function sessionMedia(cfg,s,log,pathTurn=null){
 const {mediaMin:lo,mediaMax:hi}=cfg.ports,n=cfg.network;
 const local=cards().filter(c=>c.private&&!c.linkLocal);
 const server=new Set(local.map(c=>c.address));
 const fromHost=server.has(s.ip)||s.ip==='127.0.0.1';
 const routes=new Map(),states=new Set();
 const tags={};
 let closed=false;
 const allowed=ip=>lan(ip)&&(ip===s.ip||fromHost&&(server.has(ip)||ip==='127.0.0.1')||s.ip===n.trustedProxy);
 const canDirect=ip=>n.listen==='0.0.0.0'||ip===n.listen;
 const selectable=key=>key==='relay'||key==='srflx'&&(n.stun.length||n.turn.length);
 const warn=e=>{if(!closed)log('media','warn','无法分配内网媒体端点。'+(e.code||e.message))};
 async function route(target,port){
  const address=canDirect(target)?target:n.listen;
  const front=await endpoint(address,lo,hi,port);
  let inside;
  try{inside=await bindOne(target,0)}catch(e){protect(front);throw e}
  if(closed){protect(front);protect(inside);return null}
  const allocated=front.address().port;
  const r={port:allocated,address,active:false,received:0,sent:0,drop:0};
  states.add(r);
  let peer,last=0,disposed=false;
  const cleanup=()=>{if(disposed)return;disposed=true;clearInterval(tick);states.delete(r);protect(front);protect(inside)};
  r.close=cleanup;
  last=Date.now();
  const tick=setInterval(()=>{if(Date.now()-last>58000)cleanup()},11000);tick.unref();
  function send(sock,b,bport,ip){
   if(disposed)return;
   if(sock.getSendQueueSize()>1048576){r.drop++;return}
   sock.send(b,bport,ip,err=>{if(err)r.drop++})
  }
  front.on('message',(b,src)=>{
   if(closed||disposed||b.length>8192||b.length<2)return;
   if(src.port!==peer?.port||src.address!==peer.address){
    if(peer&&Date.now()-last<5500||!allowed(src.address)||!binding(b,tags.streamer,tags.player))return;
    peer={address:src.address,port:src.port};r.active=true
   }
   last=Date.now();r.received++;send(inside,b,port,target)
  });
  inside.on('message',(b,src)=>{
   if(!peer||closed||disposed||src.address!==target||src.port!==port||b.length>8192)return;
   r.sent++;send(front,b,peer.port,peer.address)
  });
  log('media','info','内网媒体已按配置绑定 UDP '+allocated+'。');
  return r
 }
 async function candidate(text,side){
  const fields=text.trim().split(/\s+/);
  if(fields.length<8||fields[6]!=='typ')return null;
  const [,comp,proto,,ip,raw,,type]=fields,port=Number(raw);
  if(selectable(type))return text;
  if(type!=='host'||proto.toLowerCase()!=='udp'||!Number.isInteger(port)||port<1024||port>65535)return null;
  // Browser sends authenticated ICE checks to the offered address. Do not also advertise a
  // direct path back to the browser that might sidestep the configured server UDP interval.
  if(side==='player')return null;
  if(!net.isIPv4(ip)||!server.has(ip))return null;
  if(canDirect(ip)&&port>=lo&&port<=hi)return text;
  if(!canDirect(ip)&&n.listen!=='127.0.0.1'&&server.has(n.listen))return null;
  if(port<49152&&!(port>=lo&&port<=hi))return null;
  const key=ip+':'+port;
  if(!routes.has(key)){
   if(routes.size>=12)return null;
   routes.set(key,route(ip,port))
  }
  const changed=await routes.get(key);if(!changed||closed)return null;
  fields[4]=changed.address;fields[5]=String(changed.port);
  return fields.join(' ')
 }
 async function forward(side,msg,send){
  // The UE 5.8 answer override changes the entire instance. Do not accept client-selected limits.
  if(side==='player'&&(msg.type==='offer'||msg.type==='answer')){
   const out=s.slot?.output;
   const auto=cfg.render?.autoBitrate&&out;
   msg={...msg,minBitrateBps:(auto?out.low:s.remote?750:0)*1000,maxBitrateBps:(auto?out.high:s.remote?3600:0)*1000}
  }
  if(closed)return;
  if(pathTurn){
   if(s.remote||n.relayOnly){pathTurn.forward(side,msg,send);return}
   // In an ordinary LAN, continue to enforce the configured UDP interval on direct candidates.
   pathTurn.forward(side,msg,m=>{
    if(closed)return;
    if(m.candidate?.candidate?.includes(' typ relay '))send(m);
    else localForward(side,m,send).catch(warn)
   });
   return
  }
  if(s.remote){send(msg);return}
  return localForward(side,msg,send)
 }
 async function localForward(side,msg,send){
  if(msg.sdp){
   tags[side]=/^a=ice-ufrag:([^\r\n ]{1,256})/m.exec(msg.sdp)?.[1]||'';
   if(/^a=candidate:/m.test(msg.sdp)){
    const list=[];
    for(const line of msg.sdp.split(/\r?\n/)){
     if(!line.startsWith('a=candidate:')){list.push(line);continue}
     const result=await candidate(line.substring(2),side);
     if(result)list.push('a='+result)
    }
    msg.sdp=list.join('\r\n')
   }
  }
  if(msg.type==='iceCandidate'&&msg.candidate?.candidate){
   const result=await candidate(msg.candidate.candidate,side);
   if(!result)return;
   msg.candidate.candidate=result
  }
  if(!closed)send(msg)
 }
 return {send:(...a)=>forward(...a).catch(warn),
  bindings:()=>[...states,...(pathTurn?[pathTurn.metrics]:[])].map(({port,active,received,sent,drop})=>({port,active,received,sent,drop})),
  close:()=>{closed=true;pathTurn?.close();for(const r of states)r.close();routes.clear()}}
}
module.exports={sessionMedia,checkMedia,binding};
