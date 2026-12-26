'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {file,token}=require('./util.cjs');
const {adaptiveMode}=require('./output.cjs');
const gpuTool=()=>[path.join(process.env.SystemRoot||'C:\\Windows','System32','nvidia-smi.exe'),path.join(process.env.ProgramFiles||'C:\\Program Files','NVIDIA Corporation','NVSMI','nvidia-smi.exe')].find(f=>fs.existsSync(f));
function matchGpu(devices,adapter=''){
 const fmt=s=>String(s||'').replace(/\s+/g,' ').trim().toLowerCase();
 const candidates=adapter?devices.filter(d=>fmt(d.name)===fmt(adapter)):devices;
 if(candidates.length!==1)return null;
 return {...candidates[0],count:devices.length,matched:!!adapter}
}
function queryGpu(adapter=''){
 const exe=gpuTool();
 if(!exe)return Promise.resolve(null);
 return new Promise(resolve=>cp.execFile(exe,['--query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu,utilization.encoder,driver_version','--format=csv,noheader,nounits'],{timeout:4000,windowsHide:true,maxBuffer:8192},(e,stdout)=>{
  if(e||!stdout)return resolve(null);
  const number=s=>s&&Number.isFinite(+s)?+s:null;
  const devices=stdout.trim().split(/\r?\n/).filter(Boolean).map(line=>{
   const [name,total,used,free,load,enc,driver]=line.split(/,\s*/);
   return {name,total:number(total),used:number(used),free:number(free),load:number(load),encoder:number(enc),driver}
  });
  resolve(matchGpu(devices,adapter))
 }))
}
const cudaArg='-AVCodecs.NvEnc.D3D12UsesCUDA=true';
function argsFor(c,slot,paths){
 const {project:p,render:r,ports}=c;
 const cuda=paths?.cudaEncoderExe&&path.relative(paths.cudaEncoderExe,paths.exe)===''&&
  r.codec==='H264'&&!p.args.some(a=>/^-(dx|d3d)11$/i.test(a));
 return [p.map,'-RenderOffscreen','-ForceRes','-NoSplash','-unattended','-nopause','-NoLoadingScreen','-NoSteam','-NoVSync','-NoCrashDialog','-NoAnalytics','-NoScreenMessages','-NoSourceControl','-NoSound',
 '-ResX='+r.width,'-ResY='+r.height,'-PixelStreamingURL=ws://127.0.0.1:'+ports.streamer,
 '-PixelStreamingID='+slot.id,'-PixelStreamingEncoderCodec='+r.codec,'-PixelStreamingWebRTCFps='+r.fps,
  r.autoResolution&&'-TwinAutoSize',r.autoBitrate&&'-TwinAutoRate',
  r.autoResolution&&'-TwinAdaptive='+adaptiveMode(r),
 r.autoBitrate&&'-TwinRateCeiling='+Math.min(140000000,r.bitrate*2800),
 '-PixelStreamingWebRTCStartBitrate='+r.bitrate*1000,'-PixelStreamingWebRTCMinBitrate='+Math.floor(r.bitrate*400),
 '-PixelStreamingWebRTCMaxBitrate='+Math.floor(r.bitrate*1400),'-PixelStreamingWebRTCMinPort='+ports.mediaMin,'-PixelStreamingWebRTCMaxPort='+ports.mediaMax,
 cuda&&cudaArg,
 '-PixelStreamingAllowConsoleCommands=false','-PixelStreamingDisableLatencyTester=true',
 ...(slot.profile?['-UserDir='+slot.profile]:[]),...(p.health?['-TwinHealth='+slot.health,'-TwinFPS='+r.fps]:[]),...p.args].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i&&!(/^-[Nn]o[Ss]ound$/.test(v)&&p.args.some(a=>/^-audiomixer$/i.test(a))))
}
// FParse expects -Flag="a b", but a stock Windows argv encoder produces "-Flag=a b".
function winArgs(args){
 return args.map(value=>{
  if(/["\r\n\0]/.test(value))throw Error('参数含无效字符。');
  if(!/[\s,)]/u.test(value))return value;
  const sep=value.indexOf('=')+1;
  return value.slice(0,sep)+'"'+value.slice(sep)+'"'
 })
}
const {fatalReport}=require('./recovery.cjs');
function engine({cfg,paths,log,registered,decoding,hasSessions,guard,recovery,onLost,spawn=cp.spawn}){
 const slots=new Map();
 let idleSince=null;
 const sleeping=()=>running&&!slots.size;
 const sleepAt=()=>idleSince!==null&&cfg.service.sleepMinutes>0?idleSince+cfg.service.sleepMinutes*60000:null;
 let stopping=false,running=false,denial='',reclaimAt=0,healthySince=0;
 function block(reason){
  recovery.trip(reason);log('renderer','error',reason);
  stop().catch(e=>log('renderer','error',e.message))
 }
 function admission(){
  const status=guard.assess(cfg,info());
  return recovery.reason()||status.first||(slots.size?status.reason:'')
 }
 function slotNew(){
  const id='render-'+token(9).replace(/[^a-z0-9]/gi,'x');
  const taken=new Set([...slots.values()].map(s=>s.index));
  let index=1;while(taken.has(index))index++;
  const slot={index,id,failures:0,profile:path.join(paths.data,'Engine','Seat-'+index),health:path.join(paths.state,id+'.json'),info:null,proc:null,phase:'waiting',retryAt:0,created:Date.now(),desired:true,session:null};
  slots.set(id,slot);
  return slot
 }
 function kill(slot,reason){
  const p=slot.proc;
  if(!p||p.exitCode!==null||p.signalCode)return;
  slot.reason=reason;
  try{p.kill()}catch(e){log('renderer','error','回收进程失败 '+e.code)}
 }
 function retry(s,reason){
  if(!s.desired||!running||stopping)return;
  healthySince=0;
  if(!recovery.failure(reason,cfg.service)){
   log('renderer','error',recovery.reason());onLost(s.id);
   stop().catch(e=>log('renderer','error',e.message));return
  }
  const t=Math.min(cfg.service.maxBackoff,cfg.service.retrySeconds*2**Math.min(6,s.failures++));
  s.phase='fault';s.retryAt=Date.now()+t*1000;s.detail=reason;
  log('renderer','warn','实例 '+s.index+' '+reason+'，'+t+' 秒后自动重试。');
  onLost(s.id)
 }
 function reclaim(s){
  const pending=stopSlot(s);onLost(s.id,true);pending.catch(e=>block(e.message))
 }
 function launch(s){
  if(s.proc||stopping||!s.desired||!running)return;
  if(!fs.existsSync(paths.exe))return retry(s,'未找到渲染程序，请检查项目路径与账户权限');
  // Two failed seats have no processes to reserve against each other. launch() is synchronous.
  const peers=info().filter(v=>v.index!==s.index&&(v.pid||v.phase!=='fault'));
  const check=guard.assess(cfg,peers);
  const why=recovery.reason()||check.first||(peers.length?check.reason:'');
  if(why){
   s.detail=why;s.retryAt=Date.now()+2000;s.blockedAt ||= Date.now();
   if(Date.now()-s.blockedAt>cfg.session.readySeconds*1000){
    if(s.phase==='fault'&&peers.some(v=>v.pid&&v.phase==='ready'&&v.registered)){
     log('renderer','warn','停止恢复实例 '+s.index+'，保留已就绪实例：'+why);
     reclaim(s)
    }else block('资源持续不可用：'+why)
   }
   return
  }
  s.blockedAt=0;
  recovery.running(true);
  try{fs.rmSync(s.health,{force:true})}catch{}
  s.output=null;
  try{fs.rmSync(s.health+'.output',{force:true})}catch{}
  s.created=Date.now();s.readyAt=0;s.phase='waiting';s.retryAt=0;s.lastSeen=0;s.lostSince=0;s.detail='正在加载场景，等待 UE 注册和就绪信号。';s.reason='';s.info=null;
  let proc;
  try{
   fs.mkdirSync(s.profile,{recursive:true});
   const args=winArgs(argsFor(cfg,s,paths));
   proc=spawn(paths.exe,args,{argv0:'"'+paths.exe+'"',cwd:paths.working,windowsHide:true,stdio:'ignore',shell:false,windowsVerbatimArguments:true});
   s.proc=proc;
   if(args.includes(cudaArg))log('renderer','info','实例 '+s.index+' 已请求 NVENC D3D12 使用 CUDA 路径：'+cudaArg);
   log('renderer','info','启动实例 '+s.index+'，PID '+(proc.pid||'—')+'，'+cfg.render.width+' × '+cfg.render.height+' · '+cfg.render.codec+'。')
  }catch(e){
   if(![...slots.values()].some(x=>x.proc))recovery.running(false);
   return retry(s,'无法启动程序 '+e.code)
  }
  function done(error){
   if(s.proc!==proc)return;
   s.proc=null;s.info=null;guard.exited(proc.pid);
   try{fs.rmSync(s.health+'.output',{force:true})}catch{}
   if(![...slots.values()].some(x=>x.proc))recovery.running(false);
   if(!s.desired){
    slots.delete(s.id);
    if(s.slowExit){
     const elapsed=Date.now()-s.stopAt;
     log('renderer','info','PID '+proc.pid+' 已确认退出，耗时 '+(elapsed/1000).toFixed(1)+' 秒。');
     recovery.exitedLate(proc.pid,elapsed)
    }
    return
   }
   const fatal=fatalReport(s,proc.pid);
   if(fatal){block(fatal);return}
   s.info=null;try{fs.rmSync(s.health,{force:true})}catch{}
   retry(s,s.reason||error)
  }
  proc.on('error',e=>{
   if(!proc.pid)return done('无法启动 '+e.code+'，请核对执行权限和运行库');
   // kill() can emit error without terminating the child. Keep its reservation until exit.
   log('renderer','error','实例进程操作失败 '+e.code);
   recovery.trip('实例进程操作失败，请核实进程或使用原生应急工具。')
  });
  proc.once('exit',(code,signal)=>{
   const value=code===null?signal:'0x'+(code>>>0).toString(16);
   const text=({
    '0xc0000135':'缺少动态链接库。请检查随包文件和 Microsoft Visual C++ x64 运行库。',
    '0xc000007b':'无法加载二进制组件。请核对 x64 程序与运行库，并在安装与维护中校验程序包。',
    '0xc000001d':'CPU 不支持所需的指令集，请核对虚拟化 CPU 配置和项目运行要求。',
    '0xc0000005':'访问内存时发生异常。请核对 UE 崩溃记录、显卡驱动和插件版本。'
   })[value];
   done('进程已退出 '+value+'。'+(text||'请检查驱动、显存、运行库及 UE 崩溃记录'))
  })
 }
 function tick(){
  if(!running||stopping)return;
  const now=Date.now();
  const status=guard.assess(cfg,info());
  if(recovery.reason()){stop().catch(e=>log('renderer','error',e.message));return}
  if(sleeping())return;
  if(status.severe&&now>=reclaimAt){
   const newest=[...slots.values()].filter(s=>s.proc&&s.desired).sort((a,b)=>b.created-a.created)[0];
   const reason='严重过载：'+status.overload;
   const readings=[...slots.values()].filter(s=>s.proc).map(s=>{
    const p=status.memory?.processes?.[s.proc.pid];
    return 'PID '+s.proc.pid+' 私有提交 '+(p?.commit==null?'未获取':p.commit+' MiB')
   });
   const mem=status.memory;
   if(mem)readings.push('系统提交 '+Math.round(mem.commit)+' / '+Math.round(mem.limit)+' MiB','可用物理内存 '+Math.round(mem.free)+' MiB');
   if(status.free!=null)readings.push('可用显存 '+status.free+' MiB');
   log('renderer','warn',[reason,...readings].join('；'));
   if(slots.size<=1||!newest)return block(reason);
   reclaimAt=now+cfg.service.overloadSeconds*1000;
   log('renderer','warn','持续过载，回收最新实例 '+newest.index);
   reclaim(newest);return
  }
  if(slots.size&&[...slots.values()].every(s=>s.phase==='ready'&&s.proc&&s.desired)){
   healthySince ||=now;
   if(now-healthySince>=cfg.service.healthySeconds*1000)recovery.healthy()
   // Count from readiness or the end of the last session, including reconnect grace.
   if(cfg.service.sleepMinutes>0&&hasSessions&&!hasSessions()){
    idleSince ??=now;
    if(now>=sleepAt()){
     idleSince=null;healthySince=0;
     log('renderer','info','无人使用，自动休眠；下次看板接入时唤醒。');
     for(const s of slots.values())stopSlot(s).catch(e=>block(e.message));
     return
    }
   }else idleSince=null
  }else{healthySince=0;idleSince=null}
  for(const s of slots.values()){
   if(!s.desired)continue;
   if(!s.proc){
    if(s.phase==='fault'&&!cfg.service.autoRecover)return block('已暂停自动恢复：'+s.detail);
    if(now>=s.retryAt)launch(s);
    continue
   }
   if(cfg.project.health){
    try{
     const st=fs.statSync(s.health);
     if(st.mtimeMs>s.lastSeen){
      const data=file(s.health);
      if(data.ready===true&&data.pid===s.proc.pid){
       if((cfg.render.autoResolution||cfg.render.autoBitrate)&&data.outputProtocol!==1)
        return block('当前 UE 程序不支持自动输出，请更新渲染程序或关闭自动分辨率和自动码率。');
       s.info=data;s.lastSeen=st.mtimeMs
      }
     }
    }catch{}
   }
   if(now-(s.checked||0)>5000){
    s.checked=now;const fatal=fatalReport(s,s.proc.pid);
    if(fatal)return block(fatal)
   }
   const connected=registered(s.id);
   if(connected&&(!cfg.project.health||s.info)){
    if(s.phase!=='ready'){s.readyAt=now;s.phase='ready';s.detail='已注册，等待浏览器接入。';log('renderer','info','实例 '+s.index+' 渲染就绪，耗时 '+((now-s.created)/1000).toFixed(1)+' 秒。')}
    s.lostSince=0;
    if(now-s.readyAt>=cfg.service.healthySeconds*1000)s.failures=0;
    if(cfg.project.health&&s.lastSeen&&now-s.lastSeen>cfg.service.hangSeconds*1000)kill(s,'未收到渲染心跳，场景可能无响应')
   }else if(s.readyAt&&s.phase==='ready'){
    s.lostSince ||=now;
    if(now-s.lostSince>14000)kill(s,'UE 与本机信令连接中断')
   }else if(now-s.created>cfg.session.readySeconds*1000){
    kill(s,connected?'场景未在规定时间内就绪，请检查交互协议或加载耗时':'UE 未注册，请检查 Pixel Streaming 2 插件、DX12 驱动和推流端口')
   }
  }
 }
 const interval=setInterval(tick,900);interval.unref();
 function start(asleep=false){
  if(stopping||running)return;
  if(slots.size||recovery.reason())throw Error(recovery.reason()||'上一实例尚未退出');
  running=true;
  if(!asleep)launch(slotNew())
 }
 function stopSlot(s){
  if(!s.retiring)s.retiring=retire(s);
  return s.retiring
 }
 async function retire(s){
  s.desired=false;s.phase='stopping';s.detail='正在退出';
  if(!s.proc)slots.delete(s.id);
  if(s.proc){
   const exit=new Promise(resolve=>s.proc.once('close',resolve));
   s.stopAt=Date.now();
   kill(s,'管理员停止');
   let timer;
   try{await Promise.race([exit,new Promise(r=>{timer=setTimeout(r,6000)})])}
   finally{clearTimeout(timer)}
   if(s.proc){
    // Keep the reservation until 'exit'. A timeout is not proof of a stuck process.
    s.slowExit=true;
    s.detail='PID '+s.proc.pid+' 退出等待超过 6 秒';
    recovery.trip(s.detail+'，已禁止自动重启。');
    throw Error(s.detail)
   }
  }
 }
 async function stop(){
  stopping=true;running=false;idleSince=null;healthySince=0;
  try{await Promise.all([...slots.values()].map(stopSlot))}
  finally{stopping=false}
 }
 function allocate(){
  denial='';
  if(!running||stopping||recovery.reason())return null;
  const shared=cfg.render.policy==='shared';
  let s=[...slots.values()].find(v=>v.desired&&(shared||!v.session));
  if(!s&&shared&&slots.size){denial='渲染实例正在退出，请稍后重试';return null}
  if(!s){
   denial=admission()||(slots.size>=cfg.render.instances?'独享实例已满，请稍后重试':'');
   if(denial)return null;
   // Synchronous reservation: the slot exists before spawn and before the next request.
   if(sleeping())log('renderer','info','看板会话接入，唤醒渲染。');
   s=slotNew();launch(s)
  }
  idleSince=null;
  return s
 }
 function release(id,sid){
  const s=slots.get(id);
  if(!s||!s.desired||cfg.render.policy==='shared'||s.session!==sid)return;
  // Do not leak the previous camera/session or respawn an idle dedicated seat.
  s.session=null;
  stopSlot(s).catch(e=>block(e.message))
 }
 const info=()=>[...slots.values()].map(s=>({index:s.index,phase:s.phase,pid:s.proc?.pid||null,started:s.created,ready:s.readyAt||null,retry:s.retryAt,detail:s.detail,registered:registered(s.id),decoding:decoding?.(s),heartbeatAt:s.lastSeen,metrics:s.info}));
 return {slots,info,sleeping,sleepAt,denial:()=>denial,allocate,release,start,stop,active:()=>running,close:async()=>{clearInterval(interval);await stop()},ready:()=>[...slots.values()].some(s=>s.phase==='ready'&&registered(s.id))};
}
module.exports={queryGpu,matchGpu,engine,argsFor,winArgs}
