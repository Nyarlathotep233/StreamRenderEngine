// Sliding, local sampling window. Nothing is uploaded or persisted. No tokens, URL, image bytes or full session IDs.
const ms=()=>Math.round(performance.now());
export class Continuity {
 constructor(){
  this.events=[];this.samples=[];this.first={};this.connection=0;this.earlyFrames=0;
  this.frameGap=0;this.maxVisibleGap=0;this.dim=0;this.inspected=0;this.frames=0;
  this.note('open');
 }
 note(type,fields={}){
  if(this.events.length>=3000)this.events.splice(0,100);
  this.events.push({ms:ms(),type,...fields})
 }
 server(info){
  this.scope=info.scope;this.shared=info.shared;this.protocol=String(info.protocol);this.business=!!info.business;
  this.first.statusMs??=ms()
 }
 stage(phase){
  if(this.last===phase)return;
  this.last=phase;this.note('connection',{phase});
  if(phase==='live'){this.first.visibleMs??=ms();this.connection++}
 }
 session(sid){
  if(!sid||sid===this.sid)return;
  this.sid=sid;this.note('session',{ref:sid.slice(0,8)})
 }
 snapshot(state){
  const {revision,zone,view,moving,cruise,device,object,camera,dusk}=state;
  this.pose={revision,zone,view,moving,cruise,device,object,camera,dusk}
 }
 observe(video,visible){
  if(this.video===video)return;
  this.detach();this.video=video;
  if(!video?.requestVideoFrameCallback)return;
  let last=0,inspection=0;
  const presented=(at,meta)=>{
   if(this.video!==video)return;
   this.frameCb=video.requestVideoFrameCallback(presented);
   this.first.presentedMs??=ms();
   this.frames++;
   if(document.hidden){last=0;return}
   if(last){
    const gap=Math.round(at-last);this.frameGap=Math.max(this.frameGap,gap);
    if(this.last==='live'){
     this.maxVisibleGap=Math.max(this.maxVisibleGap,gap);
     if(gap>650)this.note('presentation-gap',{durationMs:gap})
    }
   }
   last=at;
   if(this.last==='live'&&at-inspection>=1200){
    inspection=at;this.inspected++;
    if(!visible(video)){this.dim++;this.note('low-contrast',{frame:meta.presentedFrames})}
   }
  };
  this.frameCb=video.requestVideoFrameCallback(presented)
 }
 detach(){
  if(this.frameCb!=null)this.video?.cancelVideoFrameCallback?.(this.frameCb);
  this.video=null;this.frameCb=null
 }
 sample(value){
  const {width,height,codec,frames,fps,kbps,rtt,local,remote,protocol,relayProtocol,lost,freeze,drop,bytes,freezeMs,jitterMs,decodeMs,keyFrames,nack,pli}=value;
  if(this.samples.length>=3600)this.samples.splice(0,120);
  this.samples.push({ms:ms(),ref:this.sid?.slice(0,8),connection:this.connection,width,height,codec,frames,fps,
   kbps:Number.isFinite(kbps)?Math.round(kbps):null,rtt,local,remote,protocol,relayProtocol,lost,freeze,drop,bytes,freezeMs,jitterMs,decodeMs,keyFrames,nack,pli,
   visible:!document.hidden,maxGapMs:this.frameGap,scene:this.pose});
  this.frameGap=0
 }
 download(){
  const report={format:1,pageStartUTC:new Date(performance.timeOrigin).toISOString(),exportUTC:new Date().toISOString(),
   scope:this.scope,shared:this.shared,protocol:this.protocol,data:this.business?'configured':'demo',window:[innerWidth,innerHeight,devicePixelRatio],
   first:this.first,liveTransitions:this.connection,presented:this.frames,maxLiveGapMs:this.maxVisibleGap,
   contrastChecks:this.inspected,lowContrast:this.dim,events:this.events,samples:this.samples};
  const a=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
  a.download='连接采样-'+report.exportUTC.replace(/[:.]/g,'-')+'.json';a.href=url;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),20000)
 }
}
