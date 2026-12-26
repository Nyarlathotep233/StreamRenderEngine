'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {hashPassword}=require('../../ControlPlane/src/passwords.ts');
const {file,write,secret,token,equal,redact,logger,bodyJson,respond,delay,assert,checkPort}=require('./util.cjs');
const {links,ports}=require('./addresses.cjs');
const {stage}=require('./edge.cjs');
const config=require('./config.cjs');
const {queryGpu}=require('./render.cjs');
const {history}=require('./history.cjs');
const VERSION='1.0.0';
const liveRender=['capacityMode','gatewayKbps','lanKbps','streamPriority','gatewayUtilization','lanUtilization'];
const liveFields=new Set(['project.name','project.version','project.icon','service.retentionDays','service.backups','service.autoStart','service.autoRecover','service.sleepMinutes','service.failureLimit','service.stableSeconds','service.healthySeconds','service.overloadSeconds','gateway.relayOnly',...liveRender.map(k=>'render.'+k)]);
function parseArgs(args){
 const pick=k=>args[args.indexOf(k)+1];
 if(!args.includes('--root')||!args.includes('--home'))throw new Error('请通过服务宿主启动。');
 return {owner:args.includes('--render-owner'),windowsSession:args.includes('--windows-session')?Number(pick('--windows-session')):null,root:path.resolve(pick('--root')),home:path.resolve(pick('--home')),scope:args.includes('--service')?'service':'portable'}
}
async function supervisor({root,home,scope,windowsSession,owner}){
 const guard=require('./monitor.cjs').monitor(root,home);
 const timeline=history(home,scope,windowsSession);
 for(const dir of ['secrets','state','config','logs','data'])fs.mkdirSync(path.join(home,dir),{recursive:true});
 const recovery=require('./recovery.cjs').recovery(home);
 const log=logger(path.join(home,'logs'));
 const service=scope==='service';
 const tokenPath=path.join(home,service?'console':'secrets','control.key'),auth=secret(tokenPath);
 const registry=path.join(home,service?'console':'state','controller.json'),shutdownFile=path.join(home,'state','host.stop');
 const readers=path.join(home,'secrets','access.json');
 const staged=path.join(home,'config','deferred.json');
 let candidate=null,draining=null,generation=0,stopping=null;
 const store=config.load(root,home,!service);
 let cfg,previousError='',app=null,admin=null,op='',lastError='',closing=false,gpu=null,polling=false,retryAt=0,attempts=0,expected=true;
 const started=Date.now();
 try{cfg=store.read(file(store.config))}catch(e){
  previousError='配置无法读取，已载入上次可用配置。请检查设置后重新应用。';
  try{cfg=store.read(file(store.previous))}catch{
   cfg=store.read(store.initial);
   cfg.network.listen='127.0.0.1';cfg.network.host='auto';cfg.network.publicUrl='';cfg.network.trustedProxy='';
   cfg.gateway={...config.defaults.gateway};
   previousError='缺少可用的配置备份，已限制到本机。请核对项目与访问策略后重新应用。'
  }
  log('config','warn',previousError)
 }
 if(store.recovered)log('config','warn','检测到配置与凭据写入中断，已一起恢复。');
 if(previousError||store.recovered||fs.existsSync(store.pending))recovery.trip(previousError||'检测到未完成的配置应用，请核对后恢复');
 expected=!!owner&&cfg.service.autoStart&&!recovery.reason();
 if(fs.existsSync(store.pending)){
  log('config','warn','上次应用未完成，已保留原配置。');fs.rmSync(store.pending,{force:true})
 }
 async function updateGPU(){
  if(polling)return;
  polling=true;
  try{
   const target=candidate?.target||cfg;
   const slots=(candidate||app)?.sessions.renderer.info()||[],at=Date.now();
   const [device,memory]=await Promise.all([queryGpu(slots[0]?.metrics?.adapter||''),
    require('./monitor.cjs').systemSample(root,slots.filter(v=>v.pid).map(v=>v.pid),target.project.executable)]);
   if(target!==(candidate?.target||cfg))return;
   gpu=device;guard.update({at,gpu,memory},target,slots)
  }finally{polling=false}
 }
 const gpuTimer=setInterval(updateGPU,2000);await updateGPU();
 const adminPort=()=>admin?.address()?.port;
 function state(){
  const slots=(candidate||app)?.sessions.renderer.info()||[],sessions=app?.sessions.list()||[];
  const x=app?.state()||{page:false,signal:false,renderer:false,decoding:0};
  const net=links(cfg);
  const connected=sessions.filter(s=>s.attached);
  const online=connected.filter(s=>s.decoding);
  let phase=op?'applying':lastError?'fault':!app?'initializing':!app.sessions.renderer.active()?'stopped':app.sessions.renderer.sleeping()?'sleeping':online.length?'streaming':x.renderer?'ready':slots.some(s=>s.phase==='fault')?'fault':'waiting';
  const faults=[];
  const protection={...guard.assess(cfg,slots,cfg.render.policy==='shared'?1:cfg.render.instances),...recovery.status(),
   sleepAt:app?.sessions.renderer.sleepAt(),owner:!!owner,autoStart:cfg.service.autoStart,autoRecover:cfg.service.autoRecover,
   waiting:sessions.filter(v=>!v.attached&&slots.some(t=>t.index===v.slot&&t.phase!=='ready')).length};
  const reason=!owner?'本机已有其他渲染宿主或无法取得独占锁':recovery.reason();
  if(reason){protection.level='已进入保护模式';protection.reason=reason;protection.additional=0;faults.push(reason)}
  if(!expected)protection.additional=0;
  const hardware=slots[0]?.metrics;
  if(hardware?.adapter&&/Microsoft Basic|Software Adapter|\bWARP\b/i.test(hardware.adapter))faults.push('UE 使用了软件图形适配器，请检查驱动和设备分配，在项目设置中指定可用的硬件适配器。');
  if(service&&Number.isInteger(hardware?.windowsSession)&&hardware.windowsSession!==0)faults.push('渲染实例未报告系统会话 0，请核对服务托管与渲染程序。');
  if(previousError)faults.push(previousError);
  if(lastError)faults.push(lastError);
  for(const s of slots)if(s.phase==='fault')faults.push(s.detail);
  if(x.renderer&&connected.some(s=>!s.decoding&&Date.now()-s.started>20000))faults.push('信令已接入，浏览器还未报告视频增长。请检查 UDP 媒体范围、访客网络、VLAN 隔离及硬件解码。');
  if(cfg.network.scheme==='https'){
   try{const {expires}=config.certificate(root,cfg.network);if(Date.parse(expires)-Date.now()<14*86400000)faults.push('站点证书将在 14 天内到期，请及时续期。')}
   catch(e){faults.push('站点证书需修复。'+redact(e.message))}
  }
  const edge=app?.tunnel.status()||{phase:cfg.gateway.endpoint?'waiting':'unused',hint:'等待核心服务就绪。'};
  return {version:VERSION,scope,started,phase,protection,expected,op,startedAt:started,pid:process.pid,adminPort:adminPort(),root,home,component:x,slots,sessions,gpu,edge,
   links:net,ports:ports({...cfg,ports:{...cfg.ports,admin:adminPort()}},edge),project:cfg.project,render:cfg.render,capacity:cfg.render.policy==='shared'?cfg.render.capacity:cfg.render.instances,
   faults,retryAt,online:online.length,connections:connected.length,watching:online[0]||null,availableBackups:fs.existsSync(store.previous)}
 }
 function summary(){
  const s=state();
  return {version:s.version,scope,at:new Date().toISOString(),phase:s.phase,elapsedSec:Math.round((Date.now()-started)/1000),checks:s.component,
   protection:s.protection,gpu:s.gpu,instances:s.slots.map(({phase,registered,metrics})=>({phase,registered,fps:metrics?.fps,adapter:metrics?.adapter,rhi:metrics?.rhi,windowsSession:metrics?.windowsSession,encoderCodec:metrics?.encoderCodec})),
   connected:s.connections,decoding:s.online,samples:s.sessions.map(({frames,decoding,fps,bitrate,width,height,path,remote})=>({frames,decoding,fps,bitrate,width,height,path,remote})),
   ports:s.ports.map(([proto,_,p,direction,purpose])=>[proto,p,direction,purpose]),gateway:s.edge.phase,
   timeline:timeline.read(cfg.service.retentionDays),errors:s.faults.map(redact),logs:log.all().slice(-400).map(r=>({...r,detail:redact(r.detail)}))}
 }
 function protectedConfig(){
  let pending=null;
  try{
   const saved=file(staged,null);
   if(saved)pending={...saved,config:store.read(saved.config)}
  }catch{previousError='待生效设置损坏，请重新保存'}
  return {cfg,pending,defaults:store.initial,paths:config.paths(root,home,cfg),hasLocalCode:!!file(readers,{}).reader,hasRelay:!!file(readers,{}).turn}
 }
 function changes(next){
  const diff=[];
  for(const k of Object.keys(next)){
   if(typeof next[k]==='object')for(const f in next[k])if(JSON.stringify(next[k][f])!==JSON.stringify(cfg[k]?.[f]))diff.push(k+'.'+f)
  }
  return diff
 }
 async function validate(data){
  const next=store.read(data.config);
  const report=await config.preflight(next,root,home,app?cfg:null).catch(async e=>{
   if(!app&&next.ports.admin===adminPort()&&e.message.startsWith('管理 ')){
    const placeholder={network:{port:0},ports:{admin:adminPort(),player:0,streamer:0}};
    return config.preflight(next,root,home,placeholder)
   }
   throw e
  });
  const secret=file(readers,{});
  if(data.lanCode){
   assert(typeof data.lanCode==='string'&&data.lanCode.length>=8&&data.lanCode.length<=96,'请填写 8 到 96 位内网访问码。');
   secret.reader=hashPassword(data.lanCode)
  }
  if(data.turnKey){
   assert(typeof data.turnKey==='string'&&data.turnKey.length>=32&&data.turnKey.length<=192,'TURN 共用密钥至少为 32 个字符。');
   secret.turn=data.turnKey
  }
  if(next.network.access==='code')assert(secret.reader,'请先设置内网访问码。');
  if(next.network.turn.length)assert(secret.turn,'请另行填写指定 TURN 服务器的共享密钥。');
  const diff=changes(next);
  if(data.lanCode||data.turnKey)diff.push('access');
  return {next,diff,issues:report.issues,ports:report.ports,secret,impact:diff.some(x=>!liveFields.has(x))?'restart':'live'}
 }
 // Emergency commands never queue behind preflight, readiness or other maintenance.
 function pause(){
  generation++;expected=false;
  if(stopping)return stopping;
  const targets=[...new Set([app,candidate,draining].filter(Boolean))];
  stopping=Promise.all(targets.map(x=>x.sessions.stopRender())).finally(()=>{stopping=null});
  recovery.pause();
  log('service','warn','已请求停止所有渲染并保持暂停。');
  return stopping
 }
 async function activate(next,start,waitReady=false,stagedAccess=null,asleep=false){
  const f=config.checkFiles(next,root,home);f.stagedAccess=stagedAccess;
  f.cudaEncoderExe=store.cudaEncoderExe;
  log.move(f.logs,next.service.retentionDays);
  const inst=stage({cfg:next,paths:f,log,guard,recovery});
  candidate=inst;inst.target=next;
  const epoch=generation;
  function check(){
   assert(!closing&&epoch===generation,'操作已被停止请求中断。');
   if(start)assert(expected&&!recovery.reason(),recovery.reason()||'已暂停渲染。')
  }
  try{
   check();await inst.start(start&&!asleep);check();
   if(start&&asleep)inst.sessions.renderer.start(true);
   if(waitReady&&start&&!asleep){
    const end=Date.now()+next.session.readySeconds*1000;
    while(!inst.state().renderer&&Date.now()<end&&!closing){
     check();const failed=inst.sessions.renderer.info().find(x=>x.phase==='fault');
     if(failed)throw Error(failed.detail);
     await delay(400)
    }
    assert(inst.state().renderer,'UE 未能在就绪时限内注册，已回退配置。')
   }
   check();assert(inst.state().page&&inst.state().signal,'新入口未就绪。');
   return inst
  }catch(e){await inst.close().catch(err=>log('service','error',err.message));throw e}
  finally{candidate=null}
 }
 async function launch(){
  if(app||closing)return;
  try{
   app=await activate(cfg,expected);
   lastError='';attempts=0;retryAt=0;
   log('service','info','控制服务已就绪，版本 '+VERSION+'。')
  }catch(e){
   const wait=Math.min(cfg.service.maxBackoff,cfg.service.retrySeconds*2**Math.min(6,attempts++));
   lastError=redact(e.code==='EADDRINUSE'?'端口 '+e.port+' 已被占用，请在网络设置修改。':e.message);
   if(attempts>=cfg.service.failureLimit){
    expected=false;retryAt=0;recovery.trip('后台初始化连续失败：'+lastError);
    log('service','error',recovery.reason())
   }else{retryAt=Date.now()+wait*1000;log('service','error',lastError+' '+wait+' 秒后重试。')}
  }
 }
 let mutex=false;
 async function exclusive(label,work){
  assert(!mutex&&!closing,'已有操作在进行，请稍候。');
  mutex=true;op=label;
  try{return await work()}finally{op='';mutex=false}
 }
 function publish(){
  write(registry,{version:VERSION,root,scope,pid:process.pid,hostPid:process.ppid,port:adminPort(),started})
 }
 async function apply(data){
  const epoch=generation;
  const change=await validate(data),{next,impact}=change;
  assert(epoch===generation,'配置应用已被紧急停止中断。');
  if(!change.diff.length&&app&&!previousError){
   if(fs.existsSync(staged))fs.renameSync(staged,staged+'.previous');
   return {ok:true,noChange:true}
  }
  if(impact==='restart'&&app?.sessions.list().length&&!data.confirm)throw Error('当前有用户连接，应用会中断会话，请先确认。');
  const prior=cfg,backup=structuredClone(cfg),formerAdmin=admin;
  let replacement=null;
  try{
   if(next.ports.admin!==adminPort())replacement=await makeAdmin(next.ports.admin);
   assert(epoch===generation,'配置应用已被紧急停止中断。');
   write(store.pending,next);
   if(impact==='live'&&app){
    for(const area of ['project','service','gateway'])Object.assign(cfg[area],next[area]);
    for(const key of liveRender)cfg.render[key]=next.render[key];
    log.move(config.paths(root,home,cfg).logs,next.service.retentionDays)
   }else{
    const asleep=app?.sessions.renderer.sleeping();
    draining=app;app=null;
    try{await draining?.close()}finally{draining=null}
    assert(epoch===generation,'配置应用已被紧急停止中断。');
    app=await activate(next,expected,true,change.secret,asleep);
    cfg=next
   }
   if(replacement){admin=replacement;publish()}
   store.persist(cfg,backup,change.diff.includes('access')?change.secret:null);
   previousError='';lastError='';retryAt=0;attempts=0;
   if(fs.existsSync(staged))try{fs.renameSync(staged,staged+'.previous')}catch(e){log('config','error','待生效文件未能归档：'+e.message);recovery.pause();expected=false}
   if(replacement)formerAdmin.close();
   log('config','info','设置已生效。'+change.diff.join('、'));
   return {ok:true,impact}
  }catch(e){
   if(replacement){
    admin=formerAdmin;replacement.close();
    try{publish()}catch{log('admin','error','请检查服务数据目录权限。')}
   }
   if(cfg!==prior&&app){await app.close().catch(()=>{});app=null}
   cfg=prior;
   for(const key of liveRender)cfg.render[key]=backup.render[key];
   for(const area of ['project','service','gateway'])Object.assign(cfg[area],backup[area]);
   try{fs.rmSync(store.pending,{force:true})}catch{}
   expected=false;recovery.pause();
   if(app)await app.sessions.stopRender();
   if(!app)await launch();
   log('config','error','应用失败，回退上一版。'+e.message);
   throw new Error('新配置未能生效，已回退。'+e.message)
  }
 }
 async function command(name,data={}){
  if(name==='status')return {...state(),commits:timeline.commits()};
  if(name==='settings')return protectedConfig();
  if(name==='public-access'){
   assert(app&&!op&&cfg.gateway.publicUrl&&data.origin===cfg.gateway.publicUrl,'网关状态已变化，请刷新后重试。');
   return app.tunnel.access(data)
  }
  if(name==='logs')return log.all();
  if(name==='diagnostics')return summary();
  if(name==='export'){
   const sanitized=structuredClone(cfg);
   sanitized.network.keyFile='';sanitized.gateway.caFile='';
   return sanitized
  }
  if(name==='migrate')return store.read(data.config);
  if(name==='check'){
   const {next,issues,ports,diff,impact}=await validate(data);
   const {local,share}=links(next);
   return {issues,ports,diff,impact,addresses:{local,share}}
  }
  if(name==='emergency'||name==='stop'){
   if(name==='stop'&&app?.sessions.list().length&&!data.confirm)throw Error('当前有活跃会话，请确认后继续。');
   await pause();return {ok:true}
  }
  if(name==='resume')return exclusive('解除暂停',async()=>{
   assert(data.confirm&&owner&&!stopping&&!app?.sessions.renderer.info().some(s=>s.pid),'请确认恢复，且等待实例完全退出。');
   recovery.resume('管理员确认解除保护');attempts=0;
   log('service','info','管理员确认解除保护，等待手动启动或下次自动启动。');
   return {ok:true}
  });
  if(name==='assess')return guard.assess({...cfg,render:data.render},app?.sessions.renderer.info()||[]);
  if(name==='save')return exclusive('保存待生效设置',async()=>{
   assert(!data.lanCode&&!data.turnKey,'访问凭据不能写入待生效文件，请使用停止后应用。');
   const next=store.read(data.config);
   write(staged,{config:next,onBoot:data.onBoot===true,base:crypto.createHash('sha256').update(JSON.stringify(cfg)).digest('hex')});
   return {ok:true}
  });
  if(name==='safe'||name==='management'||name==='rollback'||(name==='apply'&&data.stopFirst)){
   assert(data.confirm,'请确认停止所有渲染。');
   await pause();
   return exclusive('停渲染后应用设置',async()=>{
    const next=structuredClone(cfg);
    if(name==='safe')Object.assign(next.render,{policy:'shared',instances:1});
    next.service.autoStart=false;
    return apply(name==='apply'?data:{config:name==='rollback'?file(store.previous):next,confirm:true})
   })
  }
  if(name==='apply')return exclusive('验证并应用设置',()=>apply(data));
  if(name==='start'||name==='restart')return exclusive(name==='start'?'启动渲染':'重启渲染',async()=>{
   if(name!=='start'&&app?.sessions.list().length&&!data.confirm)throw Error('当前有活跃会话，请确认后继续。');
   assert(owner,'未取得本机渲染锁，请先停止其他渲染宿主。');
   assert(!recovery.reason(),recovery.reason());
   assert(!stopping,'实例正在退出。');
   expected=true;attempts=0;
   if(!app&&expected)await launch();
   assert(app,lastError||'后台尚未就绪');
   if(app){
    if(name!=='start')await app.sessions.stopRender();
    if(expected)app.sessions.renderer.start()
   }
   log('service','info',op);return {ok:!!app}
  });
  if(name==='end'){app?.sessions.end(data.id);return {ok:true}}
  if(['pair','unpair','reconnect'].includes(name))return exclusive('核对网关连接',async()=>{
   assert(app,'请先修复本机服务。');
   if(name==='pair'){
    let ca=data.caFile||'';
    if(data.caPem){
     const text=data.caPem;
     assert(typeof text==='string'&&text.length<=24000&&!text.includes('PRIVATE'),'信任文件只允许公开证书。');
     const info=new crypto.X509Certificate(text);
     assert(Date.parse(info.validTo)>Date.now()&&Date.parse(info.validFrom)<=Date.now(),'信任链证书已过期或尚未生效。');
     ca=path.join('secrets','ca-'+crypto.createHash('sha256').update(text).digest('hex').slice(0,20)+'.cer');
     write(path.join(home,ca),text)
    }
    const pair=await app.tunnel.pair(data.invite,ca);
    store.persist({...cfg,gateway:pair},cfg);Object.assign(cfg.gateway,pair)
   }
   if(name==='unpair'){
    const empty={...config.defaults.gateway};
    store.persist({...cfg,gateway:empty},cfg);
    app.tunnel.unpair();Object.assign(cfg.gateway,empty)
   }
   if(name!=='unpair')app.tunnel.start(cfg.gateway);
   return {ok:true}
  });
  if(name==='quit'&&scope==='portable'){setTimeout(()=>shutdown(0,true),180);return {ok:true}}
  throw Error('无法识别此操作。')
 }
 async function handle(req,res){
  if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.origin||!equal(req.headers.authorization,'Bearer '+auth)||req.method!=='POST')return respond(res,403,{error:'仅允许本机管理器访问。'});
  try{
   const result=await command(req.url.slice(1),await bodyJson(req,98304));
   respond(res,200,result)
  }catch(e){respond(res,400,{error:redact(e.message)})}
 }
 function makeAdmin(port){
  return new Promise((resolve,reject)=>{
   const listener=http.createServer({requestTimeout:12000,headersTimeout:9000},(req,res)=>handle(req,res).catch(()=>respond(res,500,{error:'本机服务异常。'})));
   listener.on('error',reject);listener.listen(port,'127.0.0.1',()=>resolve(listener))
  })
 }
 try{admin=await makeAdmin(cfg.ports.admin)}
 catch(e){
  if(!['EADDRINUSE','EACCES'].includes(e.code))throw e;
  previousError='管理端口 '+cfg.ports.admin+' 不可用，已临时使用系统分配的本机端口。请在设置中更换。';
  admin=await makeAdmin(0);log('admin','warn',previousError)
 }
 publish();
 async function shutdown(code=0,tellHost=false){
  if(closing)return;
  closing=true;clearInterval(loop);clearInterval(gpuTimer);
  if(tellHost)write(shutdownFile,String(process.ppid));
  admin.close();admin.closeAllConnections();
  generation++;
  if(candidate)await candidate.sessions.stopRender().catch(e=>log('service','error',e.message));
  await app?.close().catch(e=>log('service','error',e.message));
  if(file(registry,{}).pid===process.pid)fs.rmSync(registry,{force:true});
  log('service','info','已关闭所属进程。');process.exit(code)
 }
 process.on('SIGTERM',()=>shutdown());process.on('SIGINT',()=>shutdown());
 let pingAt=0,captureWarning=false;
 function record(){
  try{
   const resource=guard.freshSample();
   timeline.update({resource,role:closing?'shutdown':op?'applying':lastError?'fault':app?.sessions.renderer.active()?'running':app?'stopped':'waiting',
    slots:app?.sessions.renderer.info()||[],sessions:app?.sessions.list()||[],edge:app?.tunnel.status()?.phase||'unused',gpu:resource?.gpu})
  }catch{
   if(!captureWarning){log('service','warn','暂时无法采集运行时序，渲染不受影响。');captureWarning=true}
  }
 }
 record();
 const loop=setInterval(async()=>{
  if(Date.now()>=pingAt){
   try{
    write(path.join(home,'state','host.alive'),String(process.pid));
    const s=state();
    write(path.join(home,'state','health-summary.json'),{at:Date.now(),phase:s.phase,gpu,protection:s.protection,instances:s.slots.length})
   }catch{}
   pingAt=Date.now()+10000
  }
  if(closing)return;
  if(fs.existsSync(shutdownFile)&&fs.readFileSync(shutdownFile,'utf8').trim()===String(process.ppid))return shutdown();
  if(recovery.reason()&&expected){
   expected=false;
   if(app)await app.sessions.stopRender().catch(e=>log('service','error',e.message))
  }
  record();
  if(!app&&!mutex&&retryAt&&Date.now()>=retryAt)await exclusive('等待服务就绪',launch)
 },1500);
 await exclusive('正在初始化',async()=>{
  if(fs.existsSync(staged)){
   try{
    const pending=file(staged);
    if(pending.onBoot){
     // Old pairs were hashed before new defaults existed. Keep checking every original field.
     const base=structuredClone(cfg);
     const saved=file(store.config);
     if(pending.config.service?.sleepMinutes===undefined&&saved.service?.sleepMinutes===undefined)
      delete base.service.sleepMinutes;
     if(pending.config.render?.capacityMode===undefined&&saved.render?.capacityMode===undefined)
      delete base.render.capacityMode;
      for(const key of ['autoResolution','autoBitrate','gatewayKbps','lanKbps','streamPriority','gatewayUtilization','lanUtilization'])
      if(pending.config.render?.[key]===undefined&&saved.render?.[key]===undefined)delete base.render[key];
     assert(pending.base===crypto.createHash('sha256').update(JSON.stringify(base)).digest('hex'),'基础设置已变更，需重新确认待生效设置。');
     expected=!!owner&&pending.config.service.autoStart&&!recovery.reason();
     await apply({config:pending.config,confirm:true});return
    }
   }catch(e){
    expected=false;recovery.pause();previousError='待生效配置未应用：'+redact(e.message);
    log('config','error',previousError)
   }
  }
  await launch()
 });
 return {command,shutdown}
}
if(require.main===module)supervisor(parseArgs(process.argv.slice(2))).catch(e=>{console.error(redact(e.message));process.exitCode=1;setTimeout(()=>process.exit(1),60)});
module.exports={parseArgs,supervisor,VERSION};
