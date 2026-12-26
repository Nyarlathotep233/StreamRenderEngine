'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {file,write,hash}=require('./util.cjs');

// Times are measured from sampling start, not from child-process completion.
function systemSample(root,pids,image){
 return new Promise(resolve=>cp.execFile(path.join(root,'Services','RenderHost.exe'),['--resources',...(image?['image:'+path.basename(image)]:[]),...pids.map(String)],
  {windowsHide:true,timeout:2400,maxBuffer:8192},(err,out)=>{
   if(err)return resolve(null);
   try{resolve(JSON.parse(out))}catch{resolve(null)}
  }))
}
const positive=n=>Number.isFinite(n)&&n>0;
const percent=n=>Number.isFinite(n)&&n>=0&&n<=100;
const validGpu=g=>positive(g?.total)&&Number.isFinite(g.used)&&g.used>=0&&g.used<=g.total;
// NVIDIA's total minus used can include memory reserved by the driver.
const reportedFree=g=>Number.isFinite(g.free)&&g.free>=0&&g.free<=g.total-g.used+1;
const freeVram=g=>reportedFree(g)?Math.min(g.free,g.total-g.used):g.total-g.used;
const overloadShare=.03;
const validRam=m=>positive(m?.total)&&positive(m.limit)&&Number.isFinite(m.free)&&m.free>=0&&m.free<=m.total&&
 Number.isFinite(m.commit)&&m.commit>=0&&m.commit<=m.limit;
const fields=['vram','ram','commit'];
const measured=p=>fields.every(k=>positive(p?.[k]));
// A discarded VRAM peak stays unknown until remeasured. Keep the independent
// RAM and commit peaks across restarts; never relax a supplied project budget.
const validHistory=p=>measured(p)||(p?.vram===null&&positive(p.ram)&&positive(p.commit));
// WDDM budgets belong to existing processes. They are neither additive nor the
// amount of free VRAM for the next renderer. Only use them to veto expansion.
function budgetIssue(active,processes,previous){
 let adapter;
 for(const {pid} of active){
  const local=processes[pid].local,prior=previous?.[pid]?.local;
  if(!positive(local?.budget)||!positive(local.usage)||typeof local.adapter!=='string'||!local.adapter)
   return '无法核实 Windows 进程显存预算，暂停扩容';
  if((adapter&&adapter!==local.adapter)||(prior&&prior.adapter!==local.adapter))
   return 'Windows 显存预算对应的图形设备不一致，暂停扩容';
  if(local.usage>=local.budget)return '渲染实例已达到 Windows 显存预算，暂停扩容';
  adapter=local.adapter
 }
 return ''
}
const empty=()=>({vram:0,ram:0,commit:0});
const modes={
 conservative:{margin:1.20,vram:.15,ram:.15,commit:.20},
 balanced:{margin:1.15,vram:.15,ram:.12,commit:.15,gpu:90},
 performance:{margin:1.10,vram:.12,ram:.12,commit:.15,gpu:100}
};
function fingerprint(c,gpu){
 const {capacity,instances,policy,minFree,capacityMode,gatewayKbps,lanKbps,gatewayUtilization,lanUtilization,streamPriority,...quality}=c.render;
 // Fixed deployments must retain their measured budgets across the upgrade.
 if(!quality.autoResolution)delete quality.autoResolution;
 if(!quality.autoBitrate)delete quality.autoBitrate;
 return hash(JSON.stringify([c.project,quality,gpu?.name,gpu?.total,gpu?.driver]))
}
function currentHeartbeat(slot,at){
 const h=slot.metrics;
 return slot.registered&&positive(slot.heartbeatAt)&&slot.heartbeatAt<=at&&at-slot.heartbeatAt<=4000&&
  h?.pid===slot.pid&&h.ready===true&&positive(h.timing?.windowMaxMs)
}
// TwinHealth publishes faster than the GPU sampler. The cumulative slow-frame
// counter catches stalls in skipped reports; an old spike is not a new stall.
function engineFeedback(active,at,previous){
 const reports={};
 for(const s of active){
  if(s.phase!=='ready')continue;
  const h=s.metrics,prev=previous?.[s.pid];
  if(!currentHeartbeat(s,at)||!Number.isSafeInteger(h.frame)||h.frame<=0||
     !Number.isSafeInteger(h.timing.slowFrames)||h.timing.slowFrames<0){
   reports[s.pid]={issue:'UE 帧反馈缺失或已过期'};continue
  }
  const r=reports[s.pid]={at:s.heartbeatAt,frame:h.frame,slowFrames:h.timing.slowFrames,windowMaxMs:h.timing.windowMaxMs};
  if(!prev?.at)continue;
  if(r.at===prev.at)reports[s.pid]=prev;
  else if(r.at<prev.at||r.frame<=prev.frame||r.slowFrames<prev.slowFrames)r.issue='UE 帧号未推进或计数异常';
  else if(r.slowFrames>prev.slowFrames)r.issue='UE 报告新增慢帧'
 }
 return reports
}
const feedbackIssue=reports=>Object.values(reports).find(r=>r.issue)?.issue;
// UE reports a ~1.5 s FPS mean and the longest frame in that interval, not GPU render time.
function frameRatio(slot,c,g,at){
 const h=slot.metrics;
 if(!currentHeartbeat(slot,at)||!g.matched||typeof h.adapter!=='string'||!h.adapter||
    h.adapter.trim().toLowerCase()!==g.name?.trim().toLowerCase()||h.target!==c.render.fps||!positive(h.fps))return 0;
 return h.timing.windowMaxMs>Math.max(100,3000/h.target)?0:h.fps/h.target
}
// The trip message and the decision must use the same readings and thresholds.
function pressure(g,m){
 const causes=[];
 function check(label,left,floor){
  if(left<floor)causes.push(label+' '+left.toFixed(1)+' < '+floor.toFixed(1)+' MiB')
 }
 if(validRam(m)){
  check('可用物理内存',m.free,Math.max(1024,m.total*.035));
  check('系统提交余量',m.limit-m.commit,Math.max(4096,m.limit*.1))
 }
 if(validGpu(g))check('可用显存',freeVram(g),Math.max(256,g.total*overloadShare));
 return causes.join('；')
}
function monitor(root,home,clock=Date.now){
 let sample=null,window=[],critical=0,cool=0,blocked=false,exitAt=0,baseline=null,peak=null,key='';
 let run=empty(),reference=null,checkpoint=null,group='',historyError=false,idleFree=[];
 const observed=new Set(),history=path.join(home,'state','resource-peak.json');
 const budget=path.join(root,'Config','render-budget.json');
 let profile;
 try{profile=file(budget)}catch(e){if(e.code!=='ENOENT')profile=null}
 function update(data,cfg,slots){
  const {at,gpu:g,memory:m}=data;
  if(sample&&at<=sample.at)return;
  if(!sample||at-sample.at>4000){window=[];critical=0;cool=0;baseline=null;idleFree=[]}
  // Also reject impossible readings from mixed-version hosts. Never clamp
  // them to the card size or substitute the process budget for usage.
  if(validGpu(g)&&m?.processes){
   for(const [pid,p] of Object.entries(m.processes)){
    if(p?.vram>g.total||p?.local?.usage>g.total)m.processes[pid]={...p,vram:null,local:null}
   }
  }
  sample=data;
  const valid=validGpu(g)&&validRam(m)&&percent(g.load)&&percent(g.encoder);
  const active=slots.filter(s=>s.pid),ids=active.map(s=>s.pid).join(',');
  if(!valid||!reportedFree(g)||active.length||m.foreign||at<=exitAt)idleFree=[];
  if(ids!==group){group=ids;window=[]}
  const danger=pressure(g,m);
  const tight=danger||validRam(m)&&(m.free<m.total*.12||m.limit-m.commit<m.limit*.15)||
   validGpu(g)&&freeVram(g)<Math.max(cfg.render.minFree,g.total*.12);
  critical=danger?(critical||at):0;
  if(valid){
   const id=fingerprint(cfg,g);
   if(id!==key){
    key=id;baseline=null;peak={...empty(),vram:null};run=empty();reference=null;checkpoint=null;idleFree=[];
    observed.clear();window=[];historyError=false;
    try{
     const saved=file(history,null);
     if(saved?.key===id){
      let repaired=false;
      for(const entry of [saved.peak,saved.stable]){
       if(positive(entry?.vram)&&entry.vram>g.total){entry.vram=null;repaired=true}
      }
      if(validHistory(saved.peak))peak=saved.peak;
      if(validHistory(saved.stable))reference=saved.stable;
      if(repaired)write(history,saved)
     }
    }catch{historyError=true}
   }
   if(!active.length&&at>exitAt&&!m.foreign){
    if(reportedFree(g))idleFree.push(freeVram(g));
    if(idleFree.length>3)idleFree.shift();
    baseline={used:g.used,free:m.free,commit:m.commit};
    run=empty();observed.clear();
    if(checkpoint){reference=checkpoint;checkpoint=null}
   }
   const complete=!m.foreign&&active.length>0&&active.every(s=>measured(m.processes?.[s.pid]));
   if(active.length&&!m.foreign){
    for(const s of active){
     const p=m.processes?.[s.pid];
     if(s.phase==='waiting'&&measured(p)&&at>exitAt)observed.add(s.pid);
     for(const k of fields)if(positive(p?.[k]))run[k]=Math.max(run[k],Math.ceil(p[k]))
    }
    if(active.length===1&&baseline){
     run.vram=Math.max(run.vram,g.used-baseline.used);
     run.ram=Math.max(run.ram,baseline.free-m.free);
     run.commit=Math.max(run.commit,m.commit-baseline.commit)
    }
   }
   if(complete&&active.every(s=>s.phase==='ready')){
    const feedback=cfg.project.health?engineFeedback(active,at,window.at(-1)?.feedback):{};
    window.push({at,load:g.load,encoder:g.encoder,used:g.used,processes:m.processes,
     feedback,engineIssue:feedbackIssue(feedback),
     budgetIssue:budgetIssue(active,m.processes,window.at(-1)?.processes),
     ratio:Math.min(...active.map(s=>frameRatio(s,cfg,g,at))),streaming:active.every(s=>s.decoding)});
    window=window.filter(x=>at-x.at<=12000)
   }else window=[];
   // Keep the all-time peak for diagnostics. Only a healthy first load seeds the next run.
   const learn=!checkpoint&&active.length===1&&observed.has(active[0].pid)&&!tight&&!blocked&&
    active[0].ready&&at-active[0].ready>=cfg.service.stableSeconds*1000&&window.length>=4&&
    window.every(w=>!w.budgetIssue&&!w.engineIssue&&w.ratio>=.9&&w.streaming)&&!unstable(active,g);
   if(learn||fields.some(k=>run[k]>peak[k])){
    if(learn)checkpoint={...run};
    for(const k of fields)if(run[k]>peak[k])peak[k]=run[k];
    try{write(history,{key,peak,stable:checkpoint||reference})}catch{historyError=true}
   }
  }else window=[];
  const busy=window.length>=4&&window.slice(-4).every(x=>x.encoder>=85);
  if(tight||busy){blocked=true;cool=0}
  else if(blocked&&valid){cool ||=at;if(at-cool>=10000)blocked=false}
  else cool=0;
 }
 function unstable(active,g){
  const used=window.map(w=>w.used);
  if(Math.max(...used)-Math.min(...used)>Math.max(256,g.total*.04))return '显存占用尚未稳定';
  for(const {pid} of active){
   const start=window[0].processes[pid],end=window.at(-1).processes[pid];
   if(['ram','commit'].some(k=>end[k]-start[k]>Math.max(256,start[k]*.04)))return '实例内存或提交量仍在增长'
  }
  return ''
 }
 function freshSample(now=clock()){
  return sample&&now>=sample.at&&now-sample.at<=4000?sample:null
 }
 function assess(c,slots=[],limit=c.render.instances){
  const now=clock(),g=sample?.gpu,m=sample?.memory,active=slots.filter(s=>s.pid);
  const fresh=freshSample(now);
  const feedback=c.project.health?engineFeedback(active,now,window.at(-1)?.feedback):{};
  const severe=!!(fresh&&critical&&now-critical>=c.service.overloadSeconds*1000);
  const id=fingerprint(c,g),mode=modes[c.render.capacityMode],adaptive=!!mode?.gpu;
  const verified=profile?.fingerprint===id&&key===id&&Number.isInteger(profile.max)&&profile.max>=1&&measured(profile);
  function per(k,firstReserve=0){
   const historyPeak=adaptive?Math.max(run[k],reference?.[k]||0):peak?.[k];
   const demand=Math.max(verified?profile[k]:0,key===id?historyPeak:0);
   // Only the first renderer can share its VRAM margin with the minimum reserve.
   return Math.ceil(Math.max(demand*(mode?.margin??modes.conservative.margin),demand+firstReserve))
  }
  const free=validGpu(g)?freeVram(g):null;
  // Only an explicitly low reserve on a measured, single shared renderer can
  // use less headroom. A healthy small viewport alone can understate peak VRAM.
  const lowReserve=c.render.policy==='shared'&&c.render.instances===1&&c.render.minFree<1024;
  const measuredSingle=!active.length&&lowReserve&&c.project.health&&fresh&&key===id&&!historyError&&
   (profile===undefined||verified)&&validGpu(g)&&g.count===1&&g.name&&g.driver&&
   reportedFree(g)&&percent(g.load)&&percent(g.encoder)&&
   measured(reference)&&measured(peak)&&peak.vram>=reference.vram;
  // Retain twice the relative overload threshold, the configured reserve,
  // and the existing margin on estimated demand. Don't stack the margins.
  const vramReserve=free===null?null:measuredSingle?Math.max(500,c.render.minFree,g.total*overloadShare*2):
   Math.max(1024,c.render.minFree,g.total*.1);
  const firstVram=vramReserve===null?null:Math.max(per('vram',vramReserve),
   measuredSingle?Math.ceil(peak.vram+vramReserve):0);
  const first=!fresh?'资源采样过期':!validRam(m)?'系统内存遥测不可用':
   m.foreign?'检测到其他宿主或未释放的同名渲染进程，暂停启动':
   m.free<Math.max(2048,m.total*.08)||m.limit-m.commit<Math.max(4096,m.limit*.1)?'系统可用内存或提交余量不足':
   !active.length&&lowReserve&&((key&&!validGpu(g))||(validGpu(g)&&key!==id))?'等待显存采样和项目预算核对':
   vramReserve!==null&&free<vramReserve?'专用显存余量不足':
   !active.length&&(m.free<per('ram')+Math.max(2048,m.total*.08)||
     m.limit-m.commit<per('commit')+Math.max(4096,m.limit*.1)||
      firstVram!==null&&free<firstVram)?'实测峰值或项目预算超出当前资源余量':
   measuredSingle&&(idleFree.length<3||Math.min(...idleFree)<firstVram)?'等待连续三次可用显存满足启动要求':
   sample.at<=exitAt?'等待上个实例释放资源':'';
  const result=(why,max=Math.max(1,active.length))=>({level:severe?'严重过载':blocked?'资源紧张':why?'禁止新增实例':'正常',
   reason:why,first,severe,overload:severe?pressure(g,m):undefined,feedback,memory:fresh?m:null,free:fresh?free:null,
   safe:max,additional:slots.length===0&&!first?1:why?0:Math.max(0,Math.min(limit,max)-slots.length),peak,key});
  if(first)return result(first,active.length);
  if(!validGpu(g)||!percent(g.load)||!percent(g.encoder))return result('显存、GPU 或编码负载遥测不可用，仅允许单实例');
  if(!Object.hasOwn(modes,c.render.capacityMode))return result('扩容策略无效');
  if(blocked)return result('资源或编码负载持续紧张，等待恢复稳定');
  if(key!==id)return result('项目、画质或设备已变化，需按新配置重新测量');
  if(historyError)return result('资源峰值记录读写失败，暂停扩容');
  if(profile!==undefined&&!verified)return result('项目资源预算无效或与当前环境不匹配');
  if(verified&&active.length>=profile.max)return result('已达项目验证容量');
  if(!verified&&!adaptive)return result('保守模式需要匹配的多实例预算，建议使用共享视角');
  if(!active.length)return result('首个实例尚未运行，等待实测');
  if(slots.some(s=>!s.pid||s.phase!=='ready'||!s.ready||now-s.ready<c.service.stableSeconds*1000))
   return result('已有实例仍在启动、退出或等待资源稳定');
  if(active.some(s=>!measured(m.processes?.[s.pid])))return result('无法核实实例实际占用，暂不允许扩容');
  if(group!==active.map(s=>s.pid).join(',')||window.length<4||window[0].at<=exitAt)return result('正在采集连续的实例资源样本');
  if(window.at(-1).budgetIssue)return result(window.at(-1).budgetIssue);
  if(window.some(w=>w.budgetIssue))return result('等待 Windows 进程显存预算持续稳定');
  const issue=feedbackIssue(feedback);
  if(issue)return result(issue+'，暂停扩容');
  if(window.some(w=>w.engineIssue))return result('等待 UE 帧反馈持续稳定');
  const changing=unstable(active,g);
  if(changing)return result(changing);
  const extra=Math.min(Math.floor((free-Math.max(1536,c.render.minFree,g.total*mode.vram))/per('vram')),
   Math.floor((m.free-Math.max(4096,m.total*mode.ram))/per('ram')),
   Math.floor((m.limit-m.commit-Math.max(4096,m.limit*mode.commit))/per('commit')));
  if(extra<1)return result('显存、物理内存或提交余量不足以安全启动下一实例');
  if(!verified&&(!c.project.health||active.some(s=>!observed.has(s.pid))))
   return result('缺少场景心跳或启动期实测数据，无法确认新增容量');
  if(!verified&&(!window.every(w=>w.streaming)||active.some(s=>!s.decoding)))
   return result('等待现有实例稳定出流后再评估');
  const ratio=Math.min(...window.map(w=>w.ratio),...active.map(s=>frameRatio(s,c,g,now)));
  if(c.project.health&&ratio<.9)return result('场景心跳、实际帧率或帧耗时不稳定，暂停扩容');
  const mean=k=>window.reduce((sum,w)=>sum+w[k],0)/window.length;
  const scale=(active.length+1)/active.length;
  if(mean('encoder')*scale>=85)return result('编码器负载余量不足');
  // Estimate only the next step. Uncapped renderers can demonstrate spare throughput above target.
  const saturated=window.slice(-4).every(w=>w.load>=94);
  const enoughGpu=verified?(!saturated||adaptive&&c.project.health&&ratio>=scale):
   mean('load')*scale/Math.max(1,ratio)<=mode.gpu;
  if(!enoughGpu)
   return result('当前 GPU 负载下无法确认下一实例的目标帧率');
  return result('',active.length+Math.min(extra,verified?profile.max-active.length:1))
 }
  return {update,assess,freshSample,exited(pid){exitAt=clock()+5000;observed.delete(pid);window=[];baseline=null;idleFree=[]}}
}
module.exports={monitor,systemSample,fingerprint};
