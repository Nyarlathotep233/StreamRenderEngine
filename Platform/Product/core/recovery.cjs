'use strict';
const fs=require('node:fs'),path=require('node:path');
const {file,write,redact}=require('./util.cjs');

function recovery(home,clock=Date.now){
 const state=path.join(home,'state'),name=path.join(state,'recovery.json'),hold=path.join(state,'pause.flag');
 let r={count:0,last:'',time:0,trip:'',running:false,resume:''};
 try{
  const saved=file(name,r);
  if(!Number.isInteger(saved.count)||saved.count<0||typeof saved.trip!=='string'||typeof saved.running!=='boolean')throw Error();
  Object.assign(r,saved)
 }catch{r.trip='恢复记录无法读取，请核实后手动解除保护'}
 const paused=()=>fs.existsSync(hold);
 function save(){write(name,r)}
 function trip(reason){
  if(r.trip)return; // Later cleanup failures must not replace the initiating fault.
  r.trip=redact(reason);r.time=clock();r.last=r.trip;delete r.lastExit;save()
 }
 if(r.running&&!paused()&&!r.trip)trip('上次渲染未正常结束，请检查系统及 GPU 日志');
 function pause(){write(hold,'paused')}
 function resume(reason){
  r.resume=reason;r.trip='';r.running=false;r.count=0;save();
  fs.rmSync(hold,{force:true})
 }
 function failure(reason,cfg,fatal=false){
  r.count++;r.last=redact(reason);r.time=clock();
  if(fatal||!cfg.autoRecover||r.count>=cfg.failureLimit)
   trip((fatal?'严重故障':!cfg.autoRecover?'自动恢复已暂停':'连续失败达到上限')+'：'+reason);
  else save();
  return !r.trip
 }
 return {
  pause,resume,trip,failure,paused,
  exitedLate(pid,elapsedMs){r.lastExit={pid,elapsedMs,at:clock()};save()},
  reason:()=>r.trip||(paused()?'已暂停渲染，重启后仍保持暂停':''),
  status:()=>({...r,paused:paused()}),
  running(value){if(value!==r.running){r.running=value;save()}},
  healthy(){if(!r.trip&&r.count){r.count=0;r.resume='连续健康运行后重置失败计数';save()}}
 }
}
// Only consider reports belonging to this exact process and launch.
function fatalReport(slot,pid){
 const dir=path.join(slot.profile,'Saved','Crashes');
 try{
  for(const entry of fs.readdirSync(dir)){
   const f=path.join(dir,entry,'CrashContext.runtime-xml');
   try{
    const st=fs.statSync(f);
    if(st.mtimeMs<slot.created||st.size>4*1024*1024)continue;
    const xml=fs.readFileSync(f,'utf8');
    if(!xml.includes('<ProcessId>'+pid+'</ProcessId>'))continue;
    if(/<CrashType>GPUCrash|<GPUCrash.D3DDeviceRemovedReason>-(?:\d+)|DXGI_ERROR_DEVICE_(HUNG|REMOVED|RESET)/i.test(xml))return 'GPU 崩溃或设备移除';
    if(/<MemoryStats.bIsOOM>1|out of (?:video )?memory|E_OUTOFMEMORY/i.test(xml))return '内存或显存耗尽'
   }catch{/* incomplete report */}
  }
 }catch{/* projects may not produce UE crash reports */}
 return ''
}
module.exports={recovery,fatalReport};
