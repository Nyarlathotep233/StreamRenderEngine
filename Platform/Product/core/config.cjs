'use strict';
// Configuration accepted here is the sole source for the service and for the console.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),tls=require('node:tls'),crypto=require('node:crypto'),dns=require('node:dns').promises;
const {write,file,checkPort,assert,token,under}=require('./util.cjs');
const {cards,links,shareHost}=require('./addresses.cjs');
const {checkMedia}=require('./media.cjs');
const defaults=require('./defaults.json');
function merge(shape,source={}){
 const result={};
 for(const [k,v] of Object.entries(shape)){
  if(Array.isArray(v))result[k]=Array.isArray(source[k])?source[k].slice(0,64):v.slice();
  else if(v&&typeof v==='object')result[k]=merge(v,source[k]||{});
  else {const value=source[k]??v;assert(typeof value===typeof v,'字段类型错误 '+k);result[k]=typeof value==='string'?value.trim():value}
 }
 return result
}
function migrate(input,initial){
 if(input.schemaVersion===2){
  const out=merge(initial,input);
  // An upgrade must not silently opt an existing dedicated deployment into measured scale-out.
  if(input.render?.capacityMode===undefined)out.render.capacityMode='conservative';
  return out
 }
 assert(input.schemaVersion===1,'无法解析配置版本，请使用版本 1 或 2 的导出文件。');
 const out=structuredClone(initial);
 out.render.capacityMode='conservative';
 const pts=input.ports||{},s=input.session||{};
 // v1 was hosted by Caddy. Require fresh TLS/relay secrets on import; never copy an issuer's key.
 if(pts.control)out.ports.admin=pts.control;
 for(const k of ['streamer','player','mediaMin','mediaMax'])if(pts[k])out.ports[k]=pts[k];
 if(pts.http)out.network.port=pts.http;
 if(input.capacity?.maxUeInstances)out.render.capacity=Math.min(32,input.capacity.maxUeInstances);
 if(input.retention?.logDays)out.service.retentionDays=input.retention.logDays;
 if(s.ttlMinutes)out.session.minutes=s.ttlMinutes;
 if(s.idleTimeoutSeconds)out.session.idleSeconds=s.idleTimeoutSeconds;
 if(s.readyTimeoutSeconds)out.session.readySeconds=s.readyTimeoutSeconds;
 if(s.playerDisconnectGraceSeconds)out.session.graceSeconds=s.playerDisconnectGraceSeconds;
 if(input.turn?.stunUrls)out.network.stun=input.turn.stunUrls;
 return merge(initial,out)
}
function host(value){return typeof value==='string'&&value.length<254&&(net.isIPv4(value)||(!/^[0-9.]+$/.test(value)&&value.split('.').every(x=>/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(x))))}
function url(value,protocols){
 let u;try{u=new URL(value)}catch{throw new Error('网址格式错误，请包含协议和地址。')}
 assert(protocols.includes(u.protocol)&&host(u.hostname)&&!u.username&&!u.password&&!u.search&&!u.hash,'网址只允许指定协议、主机、端口和路径，不能包含凭据。');
 return u
}
function prefix(value){
 const s='/'+value.replace(/^\/+|\/+$/g,'');
 assert(s==='/'||/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(s),'路径前缀只能包含英文、数字、短横线、下划线和斜线。');
 return s==='/'?s:s+'/'
}
function range(value,min,max,label){assert(Number.isInteger(value)&&value>=min&&value<=max,label+' 应为 '+min+' 至 '+max+' 的整数。')}
function fileAccess(filename,label,folder=false){
 try{const stat=fs.statSync(filename);if(folder?!stat.isDirectory():!stat.isFile())throw new Error();fs.accessSync(filename,fs.constants.R_OK)}
 catch{throw new Error(label+'不存在或当前服务账户无权读取，请重新浏览选择并核对授权。')}
}
function writable(dir){
 try{
  fs.mkdirSync(dir,{recursive:true});const test=path.join(dir,'.check-'+token(6));fs.writeFileSync(test,'',{flag:'wx'});fs.unlinkSync(test)
 }catch{throw new Error('当前服务账户无法写入 '+dir+'，请检查文件夹权限。')}
}
function validIce(entry,kind){
 if(typeof entry!=='string'||entry.length>320)return false;
 const parts=/^(turns?|stun):([a-zA-Z0-9.-]+)(?::([0-9]+))?(?:\?transport=(udp|tcp))?$/.exec(entry);
 return !!parts&&host(parts[2])&&(kind==='turn'?parts[1].startsWith('turn'):parts[1]==='stun')&&(!parts[3]||(+parts[3]>=1&&+parts[3]<=65535))
}
function paths(root,home,c){
 const p=c.project,folder=path.resolve(root,p.dashboard);
 const exe=path.resolve(root,p.executable),working=p.workDir?path.resolve(root,p.workDir):path.dirname(exe);
 return {root,home,folder,exe,working,entry:path.resolve(folder,p.entry),logs:path.resolve(home,c.service.logDir),data:path.resolve(home,c.service.dataDir),secrets:path.join(home,'secrets'),state:path.join(home,'state')}
}
function shape(c){
 const p=c.project,n=c.network,s=c.service,t=c.session,g=c.gateway,r=c.render;
 assert(c.schemaVersion===2,'不支持的配置版本');
 assert(p.name&&p.name.length<=80&&p.protocol&&p.protocol.length<40&&p.version,'请补充项目名称、版本和交互协议版本。');
 for(const item of [p.executable,p.dashboard,p.workDir,p.entry,s.logDir,s.dataDir,n.certificate,n.keyFile,g.caFile]){
  assert(!/^(?:\\\\|\/\/)|[\0\r\n"<>|*?]/.test(item),'请使用有效的本地文件路径。')
 }
 assert(p.executable&&/\.exe$/i.test(p.executable),'请浏览选择已打包的 UE 可执行文件。');
 assert(p.dashboard&&p.entry&&/^[\p{L}\p{N}_. -]+\.html?$/iu.test(p.entry),'请设置看板目录和该目录下的入口 HTML 文件。');
 assert(/^(?:assets\/)?[\p{L}\p{N}_. -]+\.(?:png|webp|ico|svg)$/iu.test(p.icon),'图标应为看板目录下或 assets 下的本地图片。');
 assert(!p.map||/^\/Game\/[\p{L}\p{N}_/-]+$/u.test(p.map),'地图请填写 /Game/ 开头的关卡名。');
 for(const arg of p.args)assert(typeof arg==='string'&&/^-(?:NoSound|AudioMixer|NoSplash|NoVSync|DX11|DX12|NoSteam|NoScreenMessages|NoLoadingScreen|UseFixedTimeStep|NoTextureStreaming|Windowed|NoAnalytics|NoHMD|NoVR|NoWatchdog|NoRHIThread|NoAsyncLoadingThread|NoLogTimes|NoVerifyGC|NoVulkan|d3d11|d3d12|graphicsadapter=(?:[0-9]|[12][0-9]|3[01])|culture=[a-z-]{2,12}|TwinQuality=(?:High|Balanced|Light))$/i.test(arg),'启动参数不在允许列表内，请检查引擎参数。');
 if(p.api)url(p.api,['https:','http:']);
 assert(p.args.filter(a=>/^-graphicsadapter=/i.test(a)).length<=1,'只能指定一个图形适配器。');
 assert(net.isIPv4(n.listen),'请在监听地址中选择 IPv4 网卡。');
 assert(n.host==='auto'||(host(n.host)&&shareHost(n.host)),'分享地址不能使用回环或通配地址。');
 n.prefix=prefix(n.prefix);
 assert(['http','https'].includes(n.scheme),'不支持的协议');
 assert(['lan','code'].includes(n.access),'请选择局域网访问或访问码。');
 if(n.publicUrl){
  const u=url(n.publicUrl,['http:','https:']);
  assert(shareHost(u.hostname),'对外链接不能使用本机或通配地址。');
  assert(prefix(u.pathname)===n.prefix,'上级代理路径需与监听路径前缀一致。');
  n.publicUrl=u.origin+n.prefix
 }
 if(n.trustedProxy)assert(net.isIPv4(n.trustedProxy),'可信代理应为单一 IPv4 地址。');
 for(const value of n.stun)assert(validIce(value,'stun'),'STUN 地址无效。');
 for(const value of n.turn)assert(validIce(value,'turn'),'TURN 地址无效。');
 assert(!n.relayOnly||n.turn.length,'强制内网中继需要配置现场 TURN。');
 range(n.ttl,300,172800,'中继凭据时效');
 if(g.endpoint||g.publicUrl){
  const u=url(g.endpoint,['wss:']),w=url(g.publicUrl,['https:']);
  assert(w.pathname==='/'&&u.pathname==='/_twin/connect','网关入口不符合配对协议，请重新导入配对文件。');
  g.publicUrl=w.origin+'/';g.endpoint=u.href
 }
 const ports=[n.port,c.ports.admin,c.ports.player,c.ports.streamer];
 for(const port of ports)range(port,1,65535,'TCP 端口');
 assert(new Set(ports).size===ports.length,'网页、管理、播放器与推流 TCP 端口不能重复。');
 range(c.ports.mediaMin,1024,65535,'UDP 起始端口');range(c.ports.mediaMax,c.ports.mediaMin+3,65535,'UDP 结束端口');
 range(r.width,640,7680,'宽度');range(r.height,360,4320,'高度');assert(!(r.width%2||r.height%2),'编码分辨率的宽和高应为偶数。');
 assert(['smooth','balanced','detail'].includes(r.streamPriority),'请选择帧率优先、均衡或画质优先。');
 range(r.lanKbps,1000,1000000,'内网总带宽');
 range(r.gatewayKbps,1000,1000000,'公网总出口带宽');
 assert(!(r.autoResolution||r.autoBitrate)||p.health,'自动输出需要支持 TwinHealth 输出协议的场景，请启用场景心跳。');
 for(const [network,kbps,percent] of [['公网',r.gatewayKbps,r.gatewayUtilization],['内网',r.lanKbps,r.lanUtilization]]){
  assert([75,85,95].includes(percent),network+'带宽利用率请选择 75%、85% 或 95%。');
  assert(!r.autoBitrate||kbps*percent/100>=r.capacity*100,network+'视频预算不足以为每路保留 100 kbps，请降低并发人数或调整带宽设置。')
 }
 range(r.fps,15,60,'帧率');range(r.bitrate,1500,100000,'码率');range(r.capacity,1,32,'并发人数');range(r.instances,1,12,'渲染实例');range(r.minFree,0,131072,'显存预留');
 assert(['H264','AV1','VP9','VP8'].includes(r.codec),'不支持的编码。');
 assert(['shared','dedicated'].includes(r.policy),'请选择共享或独立相机。');
 assert(['conservative','balanced','performance'].includes(r.capacityMode),'请选择有效的扩容策略。');
 assert(r.policy!=='dedicated'||r.instances<=r.capacity,'独立渲染实例数不能超过并发人数。');
 range(t.minutes,1,1440,'会话时长');range(t.idleSeconds,0,86400,'空闲时限');range(t.graceSeconds,5,300,'断线保留');range(t.readySeconds,20,1800,'就绪时限');range(t.heartbeatSeconds,15,600,'心跳时限');
 range(s.sleepMinutes,0,Math.floor(Number.MAX_SAFE_INTEGER/60000),'无人休眠时间');
 range(s.failureLimit,1,10,'连续失败上限');range(s.stableSeconds,10,600,'资源稳定期');
 range(s.healthySeconds,60,86400,'健康重置时间');range(s.overloadSeconds,5,120,'过载持续时间');
 range(s.retentionDays,1,365,'日志保留天数');range(s.backups,1,50,'配置备份份数');range(s.retrySeconds,1,180,'恢复间隔');range(s.maxBackoff,s.retrySeconds,1800,'最长恢复等待');range(s.hangSeconds,20,900,'渲染无响应时限');
 return c
}
function certificate(root,n){
 const cert=fs.readFileSync(path.resolve(root,n.certificate)),key=fs.readFileSync(path.resolve(root,n.keyFile));
 const info=new crypto.X509Certificate(cert);tls.createSecureContext({key,cert,minVersion:'TLSv1.2'});
 assert(Date.parse(info.validTo)>Date.now()&&Date.parse(info.validFrom)<Date.now(),'HTTPS 证书已过期或未生效。');
 const name=n.host==='auto'?new URL(links({network:n,gateway:{}}).local).hostname:n.host;
 assert(net.isIP(name)?info.checkIP(name):info.checkHost(name),'证书未覆盖访问地址 '+name+'。');
 return {cert,key,minVersion:'TLSv1.2',expires:info.validTo}
}
function checkFiles(c,root,home){
 const f=paths(root,home,c);
 fileAccess(f.exe,'渲染程序');fileAccess(f.working,'工作目录',true);fileAccess(f.folder,'看板目录',true);fileAccess(f.entry,'看板入口');
 const actual=fs.realpathSync(f.folder);
 for(const directory of [root,home,f.exe,f.data,f.logs,f.secrets])assert(!under(actual,directory),'看板目录不能包含程序、日志或私有数据。');
 assert(under(actual,fs.realpathSync(f.entry)),'看板入口不能是指向外部的链接。');
 for(const d of [f.data,f.logs,f.state,f.secrets])writable(d);
 for(const dir of [f.data,f.logs,f.state,f.secrets]){
  const real=fs.realpathSync(dir);
  assert(!under(actual,real)&&!under(real,actual),'看板目录必须独立于日志、数据及凭据目录。')
 }
 if(c.network.scheme==='https'){
  fileAccess(path.resolve(root,c.network.certificate),'证书');fileAccess(path.resolve(root,c.network.keyFile),'证书私钥');
  assert(!under(actual,fs.realpathSync(path.resolve(root,c.network.keyFile))),'请将私钥移出看板目录。');
  certificate(root,c.network)
 }
 // Gateway trust is checked by the connector. A missing optional CA must not prevent local startup.
 return f
}
async function preflight(c,root,home,active=null){
 const f=checkFiles(shape(c),root,home),issues=[...links(c).cautions];
 if(c.gateway.caFile&&c.gateway.endpoint){
  try{fileAccess(path.resolve(home,c.gateway.caFile),'网关证书信任文件')}
  catch(e){issues.push(e.message+' 本地服务不受影响。')}
 }
 if(!active||c.ports.mediaMin!==active.ports.mediaMin||c.ports.mediaMax!==active.ports.mediaMax||c.network.listen!==active.network.listen)
  issues.push(...await checkMedia(c));
 const skip=active?[active.network.port,active.ports.admin,active.ports.player,active.ports.streamer]:[];
 const checks=[['看板',c.network.port,c.network.listen],['管理',c.ports.admin],['播放器',c.ports.player],['推流',c.ports.streamer]];
 for(const [label,port,ip] of checks)if(!skip.includes(port)){try{await checkPort(port,ip)}catch(e){throw new Error(label+' '+e.message)}}
 if(c.network.listen!=='0.0.0.0'&&c.network.listen!=='127.0.0.1')assert(cards().some(i=>i.address===c.network.listen),'指定的网卡当前不在线，请选择其他监听地址。');
 if(c.network.host!=='auto'&&!net.isIP(c.network.host)){
  try{await Promise.race([dns.lookup(c.network.host,{family:4}),new Promise((_,rej)=>{setTimeout(rej,2500).unref()})])}catch{issues.push('未能解析发布主机名，请先确认现场 DNS。')}
 }
 return {paths:f,issues,ports:checks.map(([name,number,address])=>({name,number,address:address||'127.0.0.1'}))}
}
function load(root,home,portable=false){
 const dir=path.join(home,'config'),config=path.join(dir,'deployment.json'),previous=path.join(dir,'last-good.json'),pending=path.join(dir,'candidate.json');
 const manifest=file(path.join(root,'Config','project.json'));
 const initial=merge(defaults,{project:manifest.project,...manifest.settings});
 function read(source){return shape(migrate(source,initial))}
 // A transaction involving access credentials must survive power loss between the two renames.
 // No credential bytes are written under config, history or the diagnostic directory.
 const journal=path.join(home,'secrets','apply-in-progress.json'),access=path.join(home,'secrets','access.json');
 function recover(){
  if(!fs.existsSync(journal))return false;
  const rollback=file(journal);
  const safe=read(rollback.config);
  assert(rollback.access&&typeof rollback.access==='object','访问控制恢复文件无效，请还原受保护的服务数据目录。');
  write(access,rollback.access);write(config,safe);fs.rmSync(journal);
  return true
 }
 const recovered=recover();
 if(!fs.existsSync(config)&&!fs.existsSync(previous)){
  const first=read(initial);
  if(portable&&manifest.settings?.service?.autoStart===undefined)first.service.autoStart=false;
  write(config,first)
 }
 function persist(next,prior,accessData){
  const hist=path.join(dir,'history');
  fs.mkdirSync(hist,{recursive:true});
  const old=prior?read(prior):read(file(config));
  write(path.join(hist,Date.now()+'.json'),old);
  write(previous,old);
  if(accessData)write(journal,{config:old,access:file(access,{})});
  try{
   if(accessData)write(access,accessData);
   write(config,next);
   if(accessData)fs.rmSync(journal)
  }catch(e){recover();throw e}
  // Housekeeping must never turn a successful commit into a rollback.
  try{
   fs.rmSync(pending,{force:true});
   for(const n of fs.readdirSync(hist).filter(x=>/^\d+\.json$/.test(x)).sort().reverse().slice(next.service.backups))fs.rmSync(path.join(hist,n))
  }catch{}
 }
 // Package-only opt-in: existing deployments keep their saved project arguments.
 const cudaEncoderExe=manifest.nvencD3D12UsesCUDA===true?path.resolve(root,manifest.project.executable):null;
 return {read,initial,config,pending,previous,persist,recovered,cudaEncoderExe}
}
module.exports={defaults,paths,merge,shape,checkFiles,certificate,validIce,preflight,load,migrate,prefix,host};
