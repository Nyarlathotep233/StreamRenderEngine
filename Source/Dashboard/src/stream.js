import {Config,PixelStreaming} from 'pixel-streaming-client';
import {Continuity} from './continuity.js';
import {enhance,videoPreference,saveVideoPreference,videoModes} from './enhance.js';

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const request=async (route,payload,ms=8000)=>{
 const result=await fetch(new URL(route,document.baseURI),{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(ms),
  ...(payload===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})});
 let body;
 try{body=await result.json()}catch{body={}}
 if(!result.ok){const ex=new Error(body.error||'服务暂时无法响应');ex.status=result.status;ex.code=body.code;throw ex}
 return {status:result.status,body}
};
const stateKey='render-access.'+location.pathname;
export class Link extends EventTarget{
 constructor(parent){
  super();this.proof=new Continuity();this.parent=parent;this.seq=0;this.metrics={};this.active=true;this.ps=null;this.live=false;this.generation=0;this.tries=0;
  try{this.session=JSON.parse(sessionStorage.getItem(stateKey))||{}}catch{this.session={}}
  this.client=Math.random().toString(36).slice(2,10);
  this.videoMode=videoPreference();
  this.timer=setInterval(()=>this.sample().catch(()=>{}),1200);
  this.beatTimer=setInterval(()=>this.beat(),5300);
  this.events=new AbortController();
  const opts={signal:this.events.signal};
  window.addEventListener('online',()=>{if(!this.live&&!this.needsCode&&!this.paused)this.connect()},opts);
  window.addEventListener('pageshow',e=>{if(e.persisted&&!this.paused)this.connect()},opts);
  document.addEventListener('visibilitychange',()=>{this.proof.note('visibility',{hidden:document.hidden});if(!document.hidden){this.lastFrame=performance.now();this.beat()}},opts);
 }
 event(type,detail){this.dispatchEvent(new CustomEvent(type,{detail}))}
 state(phase,message){this.proof.stage(phase==='live'?'aligning':phase);this.phase=phase;this.event('state',{phase,message,tries:this.tries})}
 saveSession(obj){this.proof.session(obj.sid);this.session=obj;try{sessionStorage.setItem(stateKey,JSON.stringify(obj))}catch{}}
 command(op,fields={},id=this.client+'-'+(++this.seq)){
  if(!this.dc||!this.ps)return false;
  this.ps.emitUIInteraction({v:1,op,id,...fields});
  return id
 }
 touch(){this.active=true}
 viewport(){
  const box=this.parent.getBoundingClientRect?.();
  if(!box)return;
  const ratio=window.devicePixelRatio||1;
  return {width:Math.round(box.width*ratio),height:Math.round(box.height*ratio),hidden:document.hidden,
   adaptiveVideo:this.info?.adaptiveVideo===true&&this.videoMode!=='original'}
 }
 videoStatus(){
  return this.videoMode==='original'?'按原有策略传输':this.videoMode==='scale'?'浏览器普通放大':
   this.enhancer?.status()||'普通放大'
 }
 setVideoMode(mode){
  if(!this.info?.adaptiveVideo||!Object.hasOwn(videoModes,mode))return;
  this.videoMode=mode;saveVideoPreference(mode);
  this.enhancer?.enable(mode==='auto');
  this.event('metrics',{...this.metrics,videoMode:mode,enhancement:this.videoStatus()});
  this.beat()
 }
 async connect(code){
  this.clear();
  this.paused=false;this.needsCode=false;const generation=++this.generation;
  this.state(this.tries?'reconnecting':'connecting',this.tries?'重新建立会话':'正在连接渲染服务');
  try{
   const {body:info}=await request('api/status');
   if(generation!==this.generation)return;
   this.info=info;this.proof.server(info);this.event('service',info);
   if(String(info.protocol)!=='1'){this.state('incompatible','看板与场景协议不匹配，请核对项目版本');return}
   if(info.codeRequired&&!code&&!this.session.resume){this.needsCode=true;this.state('access','请输入内网访问码');return}
   let grant;
   for(;;){
    if(generation!==this.generation)return;
    const res=await request('api/session',{...this.session,viewport:this.viewport(),...(code?{code}:{})});
    if(generation!==this.generation)return;
    grant=res.body;this.saveSession({sid:grant.sid,resume:grant.resume});code=null;
    if(res.status===200)break;
    this.state('loading',grant.message||'正在加载三维场景');await sleep(1400)
   }
   this.state('signalling','正在协商实时视频');
   const address=new URL(grant.ws,document.baseURI);address.protocol=location.protocol==='https:'?'wss:':'ws:';
   const cfg=new Config({useUrlParams:false,initialSettings:{
    // Negotiate kbps per gateway viewer. LAN viewers keep the renderer defaults.
    ...(grant.scope==='gateway'?{WebRTCMinBitrate:grant.rate?.min??750,WebRTCMaxBitrate:grant.rate?.max??3600}:{}),
    ss:address.href,StreamerId:grant.streamer,AutoConnect:true,AutoPlayVideo:true,StartVideoMuted:true,WaitForStreamer:true,
    MaxReconnectAttempts:0,TimeoutIfIdle:false,MouseInput:false,KeyboardInput:false,TouchInput:false,GamepadInput:false,
    MatchViewportRes:false,HoveringMouse:true,StreamerAutoJoinInterval:1200
   },webSocketProtocols:['pixel-streaming','ps-auth.'+grant.ticket]});
   const ps=this.ps=new PixelStreaming(cfg,{videoElementParent:this.parent});
   const active=fn=>(...args)=>{if(this.generation===generation&&this.ps===ps)return fn(...args)};
   ps.addResponseEventListener('twin',active(str=>{
    try{const e=JSON.parse(str);if(e.v===1){this.lastResponse=performance.now();this.event('message',e)}}catch{}
   }));
   ps.addEventListener('dataChannelOpen',active(()=>{this.dc=true;this.command('sync');this.showWhenStable()}));
   ps.addEventListener('webRtcConnected',active(()=>this.state('decoding','已连接，等待清晰画面')));
   for(const name of ['webRtcDisconnected','webRtcFailed','streamDisconnect','dataChannelClosed'])ps.addEventListener(name,active(()=>this.retry('连接已断开，正在恢复会话')));
   ps.addEventListener('playStreamRejected',active(()=>this.state('play','浏览器暂停了自动播放，点击继续')));
   this.startTimeout=setTimeout(active(()=>this.retry(this.dc?'已连接但没有视频，请核对解码与 GPU 编码状态':'媒体连接超时，请核对 UDP 与网络隔离策略')),32000);
   this.showWhenStable()
  }catch(e){
   if(this.generation!==generation)return;
   if(e.status===410&&e.code==='ended')return this.endSession(e.message);
   if(e.status===401){
    this.saveSession({});
    if(e.code==='access'){this.needsCode=true;this.state('access',e.message)}
    else this.state('auth','访问授权已过期，请刷新页面重新验证');
   }else this.retry(e.status?e.message:'暂时无法连接服务器，请检查网络')
  }
 }
 endSession(message){
  this.generation++;this.clear();this.paused=true;this.saveSession({});
  this.state('ended',message)
 }
 dispose(){
  this.generation++;clearInterval(this.timer);clearInterval(this.beatTimer);
  this.events.abort();this.clear()
 }
 clear(){
  this.enhancer?.dispose();this.enhancer=null;
  clearTimeout(this.waitTimer);clearTimeout(this.startTimeout);clearTimeout(this.decodeTimer);
  this.proof.detach();const old=this.ps;this.ps=null;this.dc=false;this.live=false;this.prev=null;this.metrics={};this.frames=0;this.readyTime=0;
  if(old)try{old.disconnect()}catch{}
  this.parent.replaceChildren()
 }
 isScene(v){
  try{
   const c=this.tester||(this.tester=document.createElement('canvas'));
   c.width=32;c.height=18;
   const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(v,0,0,32,18);
   const pixels=ctx.getImageData(0,0,32,18).data;
   let min=1024,max=0;
   for(let i=0;i<pixels.length;i+=4){
    const channel=pixels[i]+pixels[i+1]*2+pixels[i+2];
    min=Math.min(min,channel);max=Math.max(max,channel)
   }
   return max>64&&max-min>25;
  }catch{return true}
 }
 showWhenStable(){
  clearTimeout(this.decodeTimer);
  const v=this.parent.querySelector('video');
  if(!this.ps||this.live)return;
  if(v)this.proof.observe(v,video=>this.isScene(video));
  if(v&&this.dc&&!v.paused&&v.videoWidth&&v.readyState>=2&&(v.getVideoPlaybackQuality?.().totalVideoFrames??10)>=4){
   if(!this.readyTime)this.readyTime=performance.now();
   if(performance.now()-this.readyTime>450&&this.isScene(v)){
    this.live=true;this.tries=0;this.lastFrame=performance.now();clearTimeout(this.startTimeout);
     if(this.info?.adaptiveVideo){
      try{this.enhancer=enhance(this.parent,v);this.enhancer.enable(this.videoMode==='auto')}catch{this.enhancer?.dispose();this.enhancer=null}
     }
     this.state('live','已连接');this.command('sync');this.sample().then(()=>this.beat()).catch(()=>{});
    return
   }
  }
  this.decodeTimer=setTimeout(()=>this.showWhenStable(),140)
 }
 retry(hint){
  this.generation++;this.clear();
  this.tries++;
  this.state('reconnecting',hint);
  this.waitTimer=setTimeout(()=>this.connect(),Math.min(12500,900*1.5**Math.min(8,this.tries)))
 }
 async sample(){
  const ps=this.ps,pc=ps?.webRtcController?.peerConnectionController?.peerConnection;
  if(!pc||!this.live)return;
  const report=await pc.getStats();
  if(this.ps!==ps)return;
  const all=Array.from(report.values());
  const video=all.find(x=>x.type==='inbound-rtp'&&x.kind==='video');
  if(!video)return;
  const pair=report.get(all.find(x=>x.type==='transport')?.selectedCandidatePairId)||all.find(x=>x.type==='candidate-pair'&&x.nominated&&x.state==='succeeded');
  if(this.prev&&this.prev.timestamp>=video.timestamp)return;
  const kbps=this.prev?(video.bytesReceived-this.prev.bytesReceived)*8/Math.max(1,video.timestamp-this.prev.timestamp):null;
  this.prev=video;
  if(video.framesDecoded!==this.frames){this.frames=video.framesDecoded;this.lastFrame=performance.now()}
  if(!document.hidden&&performance.now()-this.lastFrame>11000){this.retry('视频画面未更新，正在重新连接');return}
  this.metrics={width:video.frameWidth,height:video.frameHeight,fps:video.framesPerSecond,kbps,frames:video.framesDecoded,freeze:video.freezeCount,
   codec:report.get(video.codecId)?.mimeType?.split('/').pop(),lost:video.packetsLost,
   local:report.get(pair?.localCandidateId)?.candidateType,remote:report.get(pair?.remoteCandidateId)?.candidateType,
   protocol:report.get(pair?.localCandidateId)?.protocol,relayProtocol:report.get(pair?.localCandidateId)?.relayProtocol,
   bytes:video.bytesReceived,drop:video.framesDropped,received:video.packetsReceived,
   availableKbps:pair?.availableIncomingBitrate>0?Math.round(pair.availableIncomingBitrate/1000):null,
   freezeMs:Number.isFinite(video.totalFreezesDuration)?Math.round(video.totalFreezesDuration*1000):null,
   jitterMs:Number.isFinite(video.jitter)?Math.round(video.jitter*10000)/10:null,
   decodeMs:Number.isFinite(video.totalDecodeTime)?Math.round(video.totalDecodeTime*1000):null,
   keyFrames:video.keyFramesDecoded,nack:video.nackCount,pli:video.pliCount,
   rtt:pair?.currentRoundTripTime!=null?Math.round(pair.currentRoundTripTime*1000):null};
  if(this.proof.last==='live')this.proof.sample(this.metrics);
  this.event('metrics',this.info?.adaptiveVideo?{...this.metrics,videoMode:this.videoMode,enhancement:this.videoStatus()}:this.metrics)
 }
 async beat(){
  if(!this.session?.sid||!this.ps||this.beating)return;
  this.beating=true;const generation=this.generation;
  try{
   const {body}=await request('api/heartbeat',{...this.session,active:this.active,stats:this.metrics,viewport:this.viewport()});
   if(this.generation!==generation)return;
   this.active=false;this.missed=0;
   if(!body.ready&&this.live)this.retry('渲染正在恢复，已保留会话')
  }catch(e){
   if(this.generation!==generation)return;
   if(e.status===410&&e.code==='ended')return this.endSession(e.message);
   if(e.status===401)this.saveSession({});
   this.missed=(this.missed||0)+1;
   if(e.status===401||this.missed>=3){this.missed=0;this.retry('正在续接渲染服务')}
  }finally{this.beating=false}
 }
 business(op,id){return request('api/interaction',{...this.session,op,id}).then(res=>res.body)}
}
