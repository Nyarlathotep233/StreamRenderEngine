'use strict';
const {write}=require('./util.cjs');
const valid=x=>Number.isFinite(x)&&x>=0;
const even=x=>2*Math.round(x/2);
function fit(r,view){
 if(!r.autoResolution||!view||![view.width,view.height].every(n=>Number.isInteger(n)&&n>0&&n<=65536))return null;
 // The dashboard uses object-fit:cover. Preserve the configured framing and GPU budget.
 const scale=Math.min(1,Math.max(640/r.width,360/r.height,view.width/r.width,view.height/r.height));
 return {width:even(r.width*scale),height:even(r.height*scale)}
}
function feedback(s,stats,now){
 if(!Number.isSafeInteger(stats.frames)||stats.frames<=0||!valid(stats.received)||!valid(stats.lost))return;
 const prev=s.sample;
 if(prev&&now-prev.at<1500)return;
 const next=s.sample={at:now,frames:stats.frames,received:stats.received,lost:stats.lost};
 if(!prev||prev.frames>stats.frames||prev.received>stats.received||prev.lost>stats.lost)return;
 // A frozen decoder can still receive packets and report loss. Never treat a
 // repeated stats snapshot as a healthy interval or as fresh congestion.
 if(prev.received===stats.received&&prev.lost===stats.lost)return;
 const lost=Math.max(0,stats.lost-prev.lost),loss=lost/(lost+stats.received-prev.received);
 const delay=valid(stats.rtt)?stats.rtt:null;
 next.bad=loss>=.025||delay>=280||stats.jitterMs>=80;
 next.good=stats.frames>prev.frames&&loss<.005&&delay!==null&&delay<160&&!(stats.jitterMs>=40);
 if(valid(stats.availableKbps)&&stats.availableKbps>0)next.available=stats.availableKbps
}
// Fraction of target FPS below which sustained GPU saturation warrants a smaller frame.
const priorities={
 smooth:  {moving:.96,idle:.83,recover:.97,step:.14,floor:.64,peak:1.25,boost:.48},
 // A static 1440p scene can run at 15–20 FPS on the laptop GPU even with no
 // interaction. Leave enough hysteresis for the cost of the next size step.
 balanced:{moving:.86,idle:.42,recover:.53,step:.11,floor:.75,peak:1.60,boost:.58},
 detail:  {moving:.62,idle:.36,recover:.53,step:.06,floor:.88,peak:2,boost:.68}
};
const adaptiveMode=r=>({smooth:1,balanced:2,detail:3})[r.streamPriority]||2;
// UE controls primary resolution every frame. The supervisor only changes one
// cost level at a time, using independent UE and OS samples, never WebRTC FPS.
function adapt(r,state,now,{info,resource},mode,ready){
 const a=info.adaptive,g=resource.gpu;
 const p=resource.memory?.processes?.[info.pid]?.local;
 const budget=p?.adapter&&valid(p.usage)&&p.usage>0&&valid(p.budget)&&p.budget>0?p.usage/p.budget:null;
 const free=valid(g.free)&&g.free<=g.total&&g.total>0&&g.free+g.used<=g.total+1?g.free:null;
 const tight=budget>=.92||free!==null&&free<Math.max(r.minFree,g.total*.12);
 const clear=(budget!==null||free!==null)&&(budget===null||budget<.84)&&
  (free===null||free>=Math.max(r.minFree+256,g.total*.16));
 const time=valid(a.gpuMs)&&a.gpuMs>0&&valid(a.budgetMs)&&a.budgetMs>=16&&a.budgetMs<=91;
 const gpuBound=time&&a.gpuMs>Math.max(a.gameMs,a.renderMs)&&g.load>=90;
 const hot=gpuBound&&a.scale<=a.floor+3&&a.gpuMs>a.budgetMs*1.05;
 const cool=time&&clear&&!info.cameraMoving&&a.scale>=a.floor+6&&a.gpuMs<a.budgetMs*.96;
 const direction=tight||hot?'down':cool?'up':'hold';
 if(state.direction!==direction)state.hot=0;
 state.direction=direction;
 state.hot=(state.hot||0)+1;
 // Wait for the renderer to acknowledge a change before considering another.
 if(a.mode!==adaptiveMode(r)||a.tier!==state.tier){state.hot=0;return}
 if(!ready||now-(state.tierAt??-Infinity)<6000)return;
 if(direction==='down'&&state.hot>=(tight?2:3)){
  if(state.tier>0)state.tier--;
  else if(tight||a.gpuMs>a.budgetMs*1.25)state.scale=Math.max(mode.floor,state.scale-mode.step);
  else return;
 }else if(direction==='up'&&state.hot>=5){
  if(state.scale<1)state.scale=Math.min(1,state.scale+.08);
  else if(state.tier<2)state.tier++;
  else return;
 }else return;
 state.tierAt=now;state.hot=0
}
function resize(r,state,owner,now,telemetry,mode){
 const {info,resource,heartbeat}=telemetry;
 const gpu=resource?.gpu;
 state.scale??=1;
 state.tier??=2;
 if(!owner){state.hot=0;state.idleSince=null;state.scale=1;state.owner=null;return}
 if(owner.id!==state.owner||Math.abs(owner.view.width/state.viewWidth-1)>.15){
  state.hot=0;state.idleSince=null;state.scale=1
 }
 state.viewWidth=owner.view.width;
 state.owner=owner.id;
 const moving=info?.cameraMoving===true;
 if(moving)state.idleSince=null;
 else state.idleSince??=now;
 const ready=state.changed==null||now-state.changed>=6000;
 const fresh=gpu?.matched&&gpu.name&&gpu.name===info?.adapter&&valid(gpu.load)&&gpu.load<=100&&
  valid(resource.at)&&now>=resource.at&&now-resource.at<=4000&&valid(heartbeat)&&now>=heartbeat&&now-heartbeat<=4500&&
  valid(info.fps)&&info.fps>0&&info.target===r.fps;
 if(!fresh)state.hot=0;
 else if(resource.at!==state.sampleAt&&heartbeat!==state.heartbeat){
  const ratio=info.fps/r.fps;
  if(now-state.sampleAt>6500)state.hot=0;
  state.sampleAt=resource.at;state.heartbeat=heartbeat;
  const a=info.adaptive;
  if(info.adaptiveProtocol===1&&a?.enabled===true&&a.aa===4&&valid(a.scale)&&a.scale>0&&a.scale<=100){
   adapt(r,state,now,telemetry,mode,ready)
  }else{
   if(state.direction){state.hot=0;state.direction=null}
   const stressed=gpu.load>=94&&ratio<(moving?mode.moving:mode.idle);
   state.hot=stressed?(state.hot||0)+1:0;
   if(ready&&state.hot>=2){
    state.scale=Math.max(mode.floor,state.scale-mode.step);
    state.hot=0;state.idleSince=moving?null:now
   }else if(ready&&!moving&&now-state.idleSince>=6000&&
      (ratio>=mode.recover||gpu.load<78)&&!stressed){
     state.scale=Math.min(1,state.scale+.08)
   }
  }
 }
 state.scale=Math.max(mode.floor,state.scale);
 const scale=Math.max(state.scale,640/owner.view.width,360/owner.view.height);
 const width=even(owner.view.width*scale),height=even(owner.view.height*scale);
 if(ready&&(Math.abs(width/state.width-1)>.04||state.reduced&&scale===1)){
  state.width=width;state.height=height;state.changed=now
  state.reduced=scale<1
 }
}
// Only a sole gateway viewer may trade transport pixels for bits per pixel.
// Never infer capacity from the received bitrate of a nearly static scene.
const heights=[480,540,720,900,1080,Infinity];
function transportView(r,state,owner,viewers,count,now){
 if(!r.autoResolution||!r.autoBitrate||!owner?.remote||!owner.adaptiveVideo||viewers.length!==1){
  state.transport=null;return owner
 }
 const budget=r.gatewayKbps*r.gatewayUtilization/100/Math.max(1,count);
 const tier=kbps=>[1500,3000,5000,10000,20000].filter(n=>kbps>=n).length;
 const ceiling=tier(budget);
 if(state.transport?.id!==owner.id||state.transport.ceiling!==ceiling)
  state.transport={id:owner.id,ceiling,level:ceiling,bad:0,good:0};
 const t=state.transport,s=owner.sample;
 if(s&&s.at<=now&&now-s.at<12000&&s.at>(t.at??-1)){
  if(s.at-t.at>12000)t.bad=t.good=0;
  t.at=s.at;
  const capacity=valid(s.available)&&s.available>0?tier(.85*s.available):ceiling;
  const down=s.bad||capacity<t.level;
  t.bad=down?t.bad+1:0;
  t.good=!down&&s.good&&capacity>t.level?t.good+1:0;
  if(t.bad>=2){
   // Keep a floor for transient loss. The encoder still reacts immediately.
   t.level=Math.max(Math.min(1,ceiling),t.level-1);t.bad=0
  }else if(t.good>=3){
   t.level=Math.min(ceiling,t.level+1);t.good=0
  }
 }
 const {width,height}=owner.view;
 const scale=Math.min(1,Math.max(640/width,360/height,heights[t.level]/height));
 return scale===1?owner:{...owner,view:{width:even(width*scale),height:even(height*scale)}}
}
function target(r,previous,viewers,count,now,telemetry={}){
 const state=previous||{width:r.width,height:r.height};
 const mode=priorities[r.streamPriority]||priorities.balanced;
 const visible=viewers.filter(s=>s.view&&!s.hidden&&s.player&&now-s.touch<16000);
 const owner=transportView(r,state,visible.find(s=>s.id===state.owner)||visible[0],viewers,count,now);
 if(r.autoResolution)resize(r,state,owner,now,telemetry,mode);
 const remote=viewers.some(s=>s.remote),local=viewers.some(s=>!s.remote);
 if(!r.autoBitrate||!viewers.length){
  state.high=Math.floor(r.bitrate*1.4);state.low=Math.floor(r.bitrate*.4);
  state.moveLow=state.low;state.moveHigh=state.high;
  state.remote=false;state.active=false;state.stable=0;return state
 }
 // Count each network across all instances. Mixed viewers share one UE encoder range.
 const lanCount=telemetry.lanCount??viewers.filter(s=>!s.remote).length;
 const budget=Math.floor(Math.min(remote?r.gatewayKbps*r.gatewayUtilization/100/Math.max(1,count):Infinity,
  local?r.lanKbps*r.lanUtilization/100/Math.max(1,lanCount):Infinity));
 const pixels=Math.max(2400,Math.round(state.width*state.height*r.fps*.22/1000));
 const cap=Math.max(100,Math.min(budget,remote?pixels:Infinity,Math.floor(r.bitrate*1.4)));
 if(!state.active||remote!==state.remote){
  state.high=remote?Math.min(1800,cap):cap;
  state.active=true;state.remote=remote;state.stable=0;state.last=now;state.congested=false
 }
 state.high=Math.min(state.high,cap);
 const samples=viewers.map(s=>s.sample).filter(v=>v&&now-v.at<12000);
 const available=Math.min(budget,...samples.map(v=>v.available?Math.floor(.85*v.available):budget));
 const healthy=samples.length===viewers.length&&samples.every(v=>v.good);
 const bad=samples.some(v=>v.bad)||available<state.high*.9;
 if(now-state.last>=4000&&samples.some(v=>v.at>state.last)){
  if(bad){
   state.high=Math.max(Math.min(350,cap),Math.min(Math.floor(state.high*.7),available));
   state.stable=0;state.congested=true
  }else if(healthy){
   if(++state.stable>=2){
    state.high=Math.max(state.high,Math.min(cap,available,Math.round(state.high*1.3)+150));
    state.stable=0;state.congested=false
   }
  }else state.stable=0;
  state.last=now
 }
 const limited=state.congested||bad;
 state.low=Math.max(100,Math.min(remote||limited?750:Math.floor(r.bitrate*.4),Math.floor(state.high*.35)));
 // The renderer switches between these approved ranges on camera motion. Congestion
 // always wins; a new public viewer needs a healthy interval before the peak rises.
 const boost=!limited&&(!remote||healthy);
 state.moveHigh=boost?Math.max(state.high,Math.min(available,140000,Math.floor(state.high*mode.peak))):state.high;
 state.moveLow=boost?Math.max(state.low,Math.floor(state.moveHigh*(remote?mode.boost*.8:mode.boost))):state.low;
 return state
}
function updateOutputs(r,slots,sessions,log,now=Date.now(),resource=null){
 if(!r.autoResolution&&!r.autoBitrate)return;
 const active=[...sessions.values()].filter(s=>s.player||s.expiresConnection>now||now-s.started<30000);
 const count=active.filter(s=>s.remote).length;
 for(const slot of slots.values()){
  if(!slot.proc||slot.phase!=='ready'||slot.info?.outputProtocol!==1)continue;
  const viewers=active.filter(s=>s.slot===slot);
  const out=slot.output=target(r,slot.output,viewers,count,now,{
   lanCount:active.length-count,info:slot.info,heartbeat:slot.lastSeen,resource
  });
  const fields=[slot.proc.pid,out.width,out.height,out.low*1000,out.high*1000];
  const adaptive=r.autoResolution&&slot.info.adaptiveProtocol===1;
  if(adaptive||r.autoBitrate&&slot.info.motionProtocol===1)fields.push(out.moveLow*1000,out.moveHigh*1000);
  if(adaptive)fields.push(adaptiveMode(r),out.tier);
  const record=fields.join(' ');
  if(out.written===record)continue;
  try{write(slot.health+'.output',record);out.written=record;out.failed=false}
  catch{if(!out.failed)log('renderer','warn','无法写入自动输出参数，将保留当前画面并重试。');out.failed=true}
 }
}
module.exports={fit,feedback,target,updateOutputs,adaptiveMode};
