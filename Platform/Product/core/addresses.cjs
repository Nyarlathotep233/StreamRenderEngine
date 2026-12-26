'use strict';
const os=require('node:os'),net=require('node:net');
function lan(ip){
 if(ip?.startsWith('::ffff:'))ip=ip.slice(7);
 return /^127\.|^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^169\.254\.|^100\.(6[4-9]|[789]\d|1[01]\d|12[0-7])\.|^::1$|^f[cd][0-9a-f]{2}:|^fe80:/i.test(ip||'')
}
function cards(){
 return Object.entries(os.networkInterfaces()).flatMap(([name,entries])=>(entries||[]).filter(i=>i.family==='IPv4'&&!i.internal).map(i=>{
  const virt=/hyper-v|vmware|vbox|virtual|wsl|tap|tun|vpn|zerotier|tailscale|clash|docker|loopback|代理|虚拟/i.test(name);
  return {name,address:i.address,private:lan(i.address),virtual:virt,linkLocal:i.address.startsWith('169.254.')}
 })).sort((a,b)=>Number(b.private)-Number(a.private)||Number(a.linkLocal)-Number(b.linkLocal)||Number(a.virtual)-Number(b.virtual))
}
// Browsers canonicalize numeric host spellings. Never offer a loopback or wildcard as a LAN link.
function shareHost(value){
 if(typeof value!=='string'||!value)return false;
 try{
  const parsed=new URL('http://'+value).hostname.toLowerCase();
  return parsed===value.toLowerCase()&&!/^127\.|^0\.|(?:^|\.)localhost\.?$/i.test(parsed)
 }catch{return false}
}
function links(cfg,list=cards()){
 const n=cfg.network,port=n.port===(n.scheme==='https'?443:80)?'':':'+n.port;
 const choice=n.listen==='0.0.0.0'?list.find(i=>i.private&&!i.linkLocal&&!i.virtual)||list.find(i=>i.private&&!i.linkLocal):list.find(i=>i.address===n.listen);
 const explicit=n.host!=='auto'&&n.host;
 let announced=explicit||choice?.address;
 const localOnly=n.listen.startsWith('127.');
 const missing=!localOnly&&n.listen!=='0.0.0.0'&&!choice;
 if(localOnly||missing||!shareHost(announced))announced='';
 const base=h=>n.scheme+'://'+h+port+n.prefix;
 const local=base(n.scheme==='https'&&announced?announced:(n.listen==='0.0.0.0'?'127.0.0.1':n.listen));
 const share=n.publicUrl|| (announced?base(announced):'');
 const cautions=[];
 if(missing)cautions.push('原监听网卡暂不可用。等待网络恢复，或在网络设置中重新选择网卡。');
 else if(!share&&localOnly)cautions.push('已设置为仅本机访问。如需分享，请在网络设置中选择内网网卡并应用。');
 else if(!share)cautions.push('未发现可自动分享的内网地址。请检查网卡连接，或在网络设置中指定访问地址。');
 if(list.length>1&&!explicit&&n.listen==='0.0.0.0')cautions.push('发现多张网卡，请确认所选地址可从用户所在网段访问。');
 if(choice?.virtual)cautions.push('当前为虚拟网卡，请在网络设置中核对访问地址。');
 if(choice?.linkLocal)cautions.push('当前地址仅适用于相连网段。请确认接收方能访问该地址。');
 if(explicit&&net.isIPv4(explicit)&&!list.some(x=>x.address===explicit))cautions.push('发布地址与当前网卡不一致，请确认是否使用了上级代理。');
 return {local,share,interfaces:list,cautions,external:cfg.gateway.publicUrl||''};
}
function ports(c,paired){
 const n=c.network,p=c.ports,rows=[
 ['TCP',n.listen,n.port,'用户进入',n.scheme.toUpperCase()+' 页面、用户接口、信令'],
 ['TCP','127.0.0.1',p.admin,'仅本机','受保护的管理接口'],
 ['TCP','127.0.0.1',p.player,'仅本机','播放器票据与订阅'],
 ['TCP','127.0.0.1',p.streamer,'仅本机','UE 推流注册'],
 ['UDP','WebRTC',p.mediaMin+'–'+p.mediaMax,'双向','媒体与数据通道']];
 for(const url of [...n.stun,...n.turn,...(paired?.turn||[])])rows.push([/transport=tcp|turns:/.test(url)?'TCP':'UDP',url.split('?')[0].split(':')[1],url.split('?')[0].split(':')[2]||(/turns:/.test(url)?5349:3478),'主动连接','ICE 服务']);
 if(paired?.relayMin&&paired?.relayMax)rows.push(['UDP',new URL(c.gateway.publicUrl).hostname,paired.relayMin+'–'+paired.relayMax,'网关入站','公网 TURN 转发范围']);
 if(c.gateway.endpoint){const g=new URL(c.gateway.endpoint);rows.push(['TCP',g.hostname,g.port||443,'主动连接','加密反向隧道 WSS'])}
 return rows
}
module.exports={lan,cards,links,ports,shareHost};
