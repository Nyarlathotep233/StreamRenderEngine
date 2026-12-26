'use strict';
// A TURN allocation is scoped to an authorized subscription, not the lifetime of UE.
// Only local UE host candidates and peers allocated by the same TURN service are eligible.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const cp=require('node:child_process'),readline=require('node:readline'),crypto=require('node:crypto');
const {cards}=require('./addresses.cjs');
const {token}=require('./util.cjs');

function credentials(urls,key,lifetime){
 const username=Math.floor(Date.now()/1000+lifetime)+':'+token(12);
 const credential=crypto.createHmac('sha1',key).update(username).digest('base64');
 return {urls,username,credential}
}
function endpoint(value){
 const m=/^(turns?):([a-zA-Z0-9.-]+)(?::([0-9]+))?(?:\?transport=(udp|tcp))?$/.exec(value);
 if(!m)return null;
 const encrypted=m[1]==='turns';
 return {Host:m[2],Port:+m[3]||(encrypted?5349:3478),Transport:encrypted?'tls':m[4]||'udp'}
}
function turnPath({paths,urls,key,lifetime,ca,low=1024,high=65535,only,log}){
 const addresses=cards().filter(c=>!c.linkLocal);
 const eligible=new Set(addresses.filter(c=>c.private).map(c=>c.address));
 if(!eligible.size)for(const a of addresses)eligible.add(a.address);
 const rows=[],peers=new Map();
 const metrics={port:0,active:false,received:0,sent:0,drop:0};
 let child,engine,closed=false,id=0,allocation,logged=false;
 const noteError=text=>{if(!closed&&!logged){log('media','warn','TURN '+text+'，请检查网关端口、凭据有效期及 UDP/TCP 出站策略。');logged=true}};
 function close(){
  closed=true;peers.clear();rows.length=0;
  if(!child)return;
  try{child.stdin.end()}catch{}
  const timer=setTimeout(()=>{if(child.exitCode===null)child.kill()},1800);timer.unref()
 }
 function write(value){
  if(!closed&&child?.stdin.writable)child.stdin.write(JSON.stringify(value)+'\n')
 }
 function publish(row,ip,port,slot){
  const fields=row.line.trim().split(/\s+/);
  const ufrag=fields.indexOf('ufrag'),extra=ufrag!==-1?['ufrag',fields[ufrag+1]]:[];
  const line=['candidate:'+(1834501100+slot),fields[1],'udp',16776959-slot*256,ip,port,'typ','relay','raddr','0.0.0.0','rport','0','generation','0',...extra].join(' ');
  row.send({...row.msg,candidate:{...row.msg.candidate,candidate:line}})
 }
 function activate(row){
  if(!allocation||!row||closed||row.address!==allocation.address||row.port<low||row.port>high||row.port===allocation.port)return;
  write({Address:row.address,Port:row.port,ID:row.id})
 }
 function launch(row){
  engine=row;
  try{
   const servers=urls.map(endpoint).filter(Boolean);
   const cred=credentials(urls,key,lifetime);
   const trust=ca&&servers.some(s=>s.Transport==='tls')?fs.readFileSync(path.resolve(paths.home,ca),'utf8'):'';
   const binary=path.join(paths.root,'Services','MediaRelay.exe');
   child=cp.spawn(binary,[],{stdio:['pipe','pipe','ignore'],windowsHide:true,cwd:path.dirname(binary),shell:false});
   child.on('error',()=>noteError('组件未能启动'));
   child.on('exit',code=>{if(code&&code!==0)noteError(({11:'本机候选无效',20:'分配失败',22:'权限申请失败',24:'连接关闭'})[code]||'连接异常')});
   child.stdin.on('error',()=>{});
   child.stdout.on('error',()=>noteError('本机通道关闭'));
   readline.createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
    if(closed||line.length>1024)return;
    try{
     const status=JSON.parse(line);
     if(status.kind==='allocation'&&!allocation&&net.isIPv4(status.address)&&status.port>=low&&status.port<=high){
      allocation=status;metrics.port=status.port;
      log('media','info','已为当前会话分配独立 TURN 中继，传输 '+status.via.toUpperCase()+'。');
      publish(engine,status.address,status.port,0);
      for(const candidate of rows)activate(candidate)
     }else if(status.kind==='peer'&&peers.has(status.id)&&status.address===engine.address&&status.port>=1024&&status.port<=65535){
      publish(peers.get(status.id),status.address,status.port,status.id+1)
     }else if(status.kind==='traffic'){
      metrics.received=status.down||0;metrics.sent=status.up||0;metrics.active=!!(status.down&&status.up)
     }
    }catch{noteError('连接未就绪')}
   });
   write({Servers:servers,Engine:engine.address,Port:engine.port,Username:cred.username,Credential:cred.credential,Trust:trust,Low:low,High:high})
  }catch{noteError('本机组件配置无效')}
 }
 function candidate(side,msg,send){
  const line=msg.candidate?.candidate;
  if(!line)return !only;
  const f=line.trim().split(/\s+/);
  const address=f[4],port=+f[5],type=f[7];
  if(f.length<8||f[6]!=='typ'||!net.isIPv4(address)||!Number.isInteger(port)||port<1024||port>65535||f[2].toLowerCase()!=='udp')
   return !only&&type!=='relay';
  if(side==='streamer'&&type==='host'&&eligible.has(address)&&!engine&&port>=1024){
   launch({msg,send,line,address,port})
  }
  if(side==='player'&&type==='relay'){
   if(rows.length<12&&!rows.some(r=>r.address===address&&r.port===port)){
    const item={id:id++,msg,send,line,address,port};
    peers.set(item.id,item);rows.push(item);activate(item)
   }
   return false
  }
  return !only&&type!=='relay'
 }
 function forward(side,msg,send){
  if(closed)return;
  if(msg.sdp&&/^a=candidate:/m.test(msg.sdp)){
   let index=-1,mid='0';const retained=[];
   for(const l of msg.sdp.split(/\r?\n/)){
    if(l.startsWith('m='))index++;
    if(l.startsWith('a=mid:'))mid=l.slice(6).trim();
    if(l.startsWith('a=candidate:')){
     if(!candidate(side,{type:'iceCandidate',playerId:msg.playerId,candidate:{candidate:l.slice(2),sdpMid:mid,sdpMLineIndex:Math.max(0,index)}},send))continue
    }
    if(l!=='a=end-of-candidates')retained.push(l)
   }
   msg.sdp=retained.join('\r\n')
  }
  if(msg.type==='iceCandidate'&&!candidate(side,msg,send))return;
  send(msg)
 }
 return {forward,close,metrics}
}
module.exports={turnPath,credentials,endpoint};
