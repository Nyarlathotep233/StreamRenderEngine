'use strict';
// Short, bounded supervision timeline. No tickets, full session identifiers, paths or user names.
// "ready" is a renderer heartbeat. A decoded frame is always reported by the remote browser.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
function hostEvents(home,cutoff){
 const result=[];
 try{
  const f=path.join(home,'logs','host.log');
  if(fs.statSync(f).size>2100000)return result;
  for(const line of fs.readFileSync(f,'utf8').replace(/^\ufeff/,'').split(/\r?\n/)){
   const m=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,7}Z) (host ready, scope=(?:SCM|portable), session=\d+, pid=\d+|supervisor started pid=\d+|supervisor status=\d+|supervisor heartbeat timeout|host stopped|desktop event=(?:ConsoleConnect|ConsoleDisconnect|RemoteConnect|RemoteDisconnect|SessionLogon|SessionLogoff|SessionLock|SessionUnlock|SessionRemoteControl), session=\d+)$/.exec(line);
   if(!m||!(Date.parse(m[1])>=cutoff))continue;
   result.push({utc:m[1],event:m[2]})
  }
 }catch{}
 return result.slice(-300)
}
const number=n=>Number.isFinite(n)&&n>=0?n:null;
// Optional UE timing extension. Accept only the specified counters and preserve older health reports.
const fields=['windowMaxMs','peakMs','slowFrames','slowMs','slowUtcMs','gcSnapshots','gcMs','peakGcMs','gcUtcMs','actorClusters'];
function timing(m){
 if(!m||!Number.isFinite(m.windowMaxMs)||m.windowMaxMs<0)return undefined;
 return Object.fromEntries(fields.map(k=>[k,number(m[k])]))
}
function history(home,scope,windowsSession){
 const started=Date.now(),samples=[];
 const bootEstimateUTC=new Date(started-1000*os.uptime()).toISOString();
 let next=0,last='';
 function update({slots,sessions,edge,gpu,role,resource}){
  const attached=sessions.filter(a=>a.attached);
  const key=[role,edge,...slots.map(a=>a.index+':'+a.phase+':'+a.pid),...attached.map(a=>a.id+':'+a.decoding)].join('|');
  const now=Date.now();
  if(key===last&&now<next)return;
  last=key;
  next=now+(attached.length?3000:60000);
  const engines=slots.map(a=>({index:a.index,pid:number(a.pid),privateMiB:number(resource?.memory?.processes?.[a.pid]?.commit),phase:a.phase,registered:!!a.registered,startMs:number(a.started),readyMs:number(a.ready),fps:number(a.metrics?.fps),frame:number(a.metrics?.frame),windowsSession:number(a.metrics?.windowsSession),timing:timing(a.metrics?.timing)}));
  const viewers=attached.map(a=>({ref:String(a.id).slice(0,8),slot:a.slot,decoding:!!a.decoding,remote:!!a.remote,frames:number(a.frames),fps:number(a.fps),kbps:number(a.bitrate)}));
  samples.push({utc:new Date(now).toISOString(),role,edge,
   sampledAt:number(resource?.at),commitMiB:number(resource?.memory?.commit),limitMiB:number(resource?.memory?.limit),
   availableMiB:number(resource?.memory?.free),memoryMiB:number(gpu?.used),encoder:number(gpu?.encoder),engines,viewers});
  if(samples.length>2400)samples.splice(0,80)
 }
 return {
  update,
  // Only send the compact recent series to the manager, not the full diagnostic trace.
  commits(){
   const cutoff=Date.now()-600000;
   return samples.slice(-210).filter(s=>Date.parse(s.utc)>=cutoff).map(s=>({
    at:Date.parse(s.utc),system:s.commitMiB,
    ue:Object.fromEntries(s.engines.filter(e=>e.pid).map(e=>[e.pid,e.privateMiB]))
   }))
  },
  read(days){return {format:1,scope,bootEstimateUTC,startedUTC:new Date(started).toISOString(),windowsSession:number(windowsSession),hostPid:process.ppid,supervisorPid:process.pid,events:hostEvents(home,Date.now()-Math.max(1,days)*86400000),samples}}
 }
}
module.exports={history,hostEvents,timing};
