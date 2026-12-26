'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {fit,feedback,target,updateOutputs}=require('../Platform/Product/core/output.cjs');
const {defaults,shape,migrate}=require('../Platform/Product/core/config.cjs');
const {sessionMedia}=require('../Platform/Product/core/media.cjs');
const {argsFor}=require('../Platform/Product/core/render.cjs');
const r={...defaults.render,width:2560,height:1440,autoBitrate:true,autoResolution:true};
test('existing deployments stay fixed; automatic output requires a compatible heartbeat',()=>{
 const old=structuredClone(defaults);
 old.project.name='test';old.project.executable='test.exe';
 for(const name of ['autoBitrate','autoResolution','gatewayKbps','lanKbps','streamPriority','gatewayUtilization','lanUtilization'])delete old.render[name];
 const cfg=shape(migrate(old,defaults));
 assert.equal(cfg.render.autoResolution,false);assert.equal(cfg.render.autoBitrate,false);
 assert.equal(cfg.render.streamPriority,'balanced');assert.equal(cfg.render.lanKbps,60000);
 assert.equal(cfg.render.lanUtilization,85);assert.equal(cfg.render.gatewayUtilization,85);
 assert.throws(()=>shape({...cfg,render:{...cfg.render,streamPriority:'turbo'}}),/优先/);
 assert.throws(()=>shape({...cfg,render:{...cfg.render,lanKbps:0}}),/内网/);
 assert.ok(!argsFor(cfg,{id:'x'}).some(x=>x.startsWith('-TwinAuto')));
 cfg.render={...r};assert.throws(()=>shape(cfg),/TwinHealth/);
 cfg.project.health=true;
 assert.ok(argsFor(shape(cfg),{id:'x'}).includes('-TwinAutoSize'));
 cfg.render.gatewayKbps=0;assert.throws(()=>shape(cfg),/带宽/)
});
test('utilization is validated independently, including minimum video budget at capacity',()=>{
 const cfg=structuredClone(defaults);
 Object.assign(cfg.project,{name:'test',executable:'test.exe',health:true});
 for(const network of ['lan','gateway']){
  const key=network+'Utilization';
  cfg.render={...r,capacity:8,[network+'Kbps']:1000};
  for(const value of [0,80,85.1,100,'85'])assert.throws(()=>shape({...cfg,render:{...cfg.render,[key]:value}}),/利用率/);
  cfg.render[key]=75;assert.throws(()=>shape(cfg),/100 kbps/);
  cfg.render[key]=85;shape(cfg);
  cfg.render[key]=95;shape(cfg)
 }
});
test('live utilization caps public and local shares independently across all priorities',()=>{
 const lan={remote:false},wan={remote:true};
 for(const streamPriority of ['smooth','balanced','detail']){
  for(const lanUtilization of [75,85,95]){
   let shared=null;
   for(const gatewayUtilization of [95,85,75]){
    const cfg={...r,streamPriority,lanUtilization,gatewayUtilization,lanKbps:6000};
    const local=target(cfg,null,[lan],4,10000,{lanCount:2});
    assert.equal(local.moveHigh,30*lanUtilization);
    const remote=target(cfg,null,[wan],4,10000,{lanCount:2});
    assert.equal(remote.high,15*gatewayUtilization);
    shared=target(cfg,shared,[lan,wan],4,10000,{lanCount:2});
    assert.equal(shared.moveHigh,remote.high);
    const slowLan=target({...cfg,lanKbps:1000},null,[lan,wan],1,10000,{lanCount:2});
    assert.equal(slowLan.high,5*lanUtilization)
   }
  }
 }
});
test('camera motion reserves an immediate burst, with separate network counts and a shared instance cap',()=>{
 const lan={remote:false},wan={remote:true};
 const peaks=['smooth','balanced','detail'].map(streamPriority=>{
  const x=target({...r,streamPriority},null,[lan],3,10000,{lanCount:1});
  assert.equal(x.high,25200);
  assert.ok(x.moveHigh>x.high&&x.moveLow>x.low&&x.moveLow<=x.moveHigh);
  return x.moveHigh
 });
 assert.deepEqual(peaks,[31500,40320,50400]);
 const cfg={...r,lanKbps:8000};
 const local=target(cfg,null,[lan],4,10000,{lanCount:2});
 assert.equal(local.moveHigh,3400);
 const mixed=target(cfg,local,[lan,wan],4,12000,{lanCount:2});
 assert.equal(mixed.moveHigh,1275);
 assert.equal(target(cfg,mixed,[lan],4,14000,{lanCount:2}).high,3400);
 const pending=target(r,null,[wan],1,10000);
 assert.equal(pending.moveHigh,1800);
 wan.sample={at:16000,good:true,available:3000};
 assert.equal(target(r,pending,[wan],1,16000).moveHigh,2550);
 wan.sample={at:22000,bad:true};
 const bad=target(r,pending,[wan],1,22000);
 assert.ok(bad.high<1800);assert.equal(bad.moveHigh,bad.high);assert.equal(bad.moveLow,bad.low)
});
test('sustained GPU pressure adapts by mode; idle restores detail gradually with hysteresis',()=>{
 function simulator(streamPriority){
  const cfg={...r,streamPriority};
  let state;
  const s={id:'x',player:true,view:fit(cfg,cfg)};
  return (t,moving=true,load=99,fps=19,age=0,matched=true)=>{
   const now=10000+t;s.touch=now;
   state=target(cfg,state,[s],0,now,{info:{cameraMoving:moving,fps,target:30,adapter:'gpu'},heartbeat:now,
    resource:{at:now-age,gpu:{name:'gpu',matched,load}}});
   return state.width
  }
 }
 const a=simulator('smooth'),b=simulator('balanced'),c=simulator('detail');
 for(const tick of [a,b,c])assert.equal(tick(0),2560);
 const small=a(2200),middle=b(2200),large=c(2200);
 assert.ok(small<middle&&middle<large);assert.equal(large,2560);
 assert.equal(b(4400),middle);assert.equal(b(6600),middle);
 const low=b(8800);assert.ok(low<middle);
 assert.equal(b(11000,false,70,29),low);
 assert.equal(b(15400,false,70,29),low);
 const first=b(17600,false,70,29);
 assert.ok(first>low&&first<2560);
 b(24200,false,75,30);b(30800,false,77,30);assert.equal(b(37400,false,77,30),2560);
 // Replay 4060 telemetry: after the detail → balanced handoff, 99% GPU
 // and 19–20 FPS previously left a static 1440p view stuck at 2252 pixels.
 const replay=simulator('balanced');
 replay(0);replay(2200);replay(5500);assert.equal(replay(8800),1996);
 replay(11000,false,99,19.5);
 const recovery=[17600,24200,30800].map(t=>replay(t,false,99,19.5));
 assert.deepEqual(recovery,[2202,2406,2560]);
 for(const t of [37000,39500,46000])assert.equal(replay(t,false,99,15.6),2560);
 const stable=simulator('smooth');
 for(let i=0;i<5;i++){
  assert.equal(stable(i*2200,true,99,30),2560);
  assert.equal(stable(12000+i*2200,true,99,14,5000),2560)
 }
 for(const t of [24000,26200,28400])assert.equal(stable(t,true,99,15,0,false),2560)
});
function native(){
 const cfg={...r,streamPriority:'detail',minFree:500};
 const viewer={id:'x',player:true,view:fit(cfg,cfg)};
 const gpu={name:'gpu',matched:true,load:99,total:8188,used:5400,free:2558};
 const local={adapter:'a',usage:4800,budget:7000};
 const adaptive={enabled:true,aa:4,mode:3,tier:2,scale:80,floor:80,budgetMs:33.33,gpuMs:46,gameMs:5,renderMs:10};
 const info={pid:42,adapter:'gpu',cameraMoving:true,fps:19,target:30,adaptiveProtocol:1,adaptive};
 let state,now=10000;
 function sample(n=1,age=0,ack=true){
  while(n--){
   now+=2000;viewer.touch=now;
   if(ack&&state)adaptive.tier=state.tier;
   state=target(cfg,state,[viewer],0,now,{info,heartbeat:now-age,resource:{at:now,gpu,memory:{processes:{42:{local}}}}})
  }
  return state
 }
 return {sample,gpu,local,adaptive,info}
}
test('native resolution gets first chance; effects step down before video, then recover in reverse',()=>{
 const x=native();
 x.adaptive.scale=90;assert.equal(x.sample(6).tier,2);
 x.adaptive.scale=80;assert.equal(x.sample(2).tier,2);
 assert.equal(x.sample().tier,1);assert.equal(x.sample(3).tier,0);
 assert.equal(x.sample(2).width,2560);
 assert.ok(x.sample().width<2560);
 x.adaptive.gpuMs=26;x.adaptive.scale=95;
 assert.ok(x.sample(6).width<2560);
 x.info.cameraMoving=false;
 assert.equal(x.sample(5).width,2560);assert.equal(x.sample(4).tier,0);
 assert.equal(x.sample().tier,1);assert.equal(x.sample(5).tier,2)
});
test('native adaptation rejects CPU stalls, stale and mismatched readings and unacknowledged changes',()=>{
 const x=native();
 x.adaptive.gameMs=60;assert.equal(x.sample(6).tier,2);
 x.adaptive.gameMs=4;x.adaptive.renderMs=55;assert.equal(x.sample(6).tier,2);
 x.adaptive.renderMs=6;assert.equal(x.sample(6,6000).tier,2);
 x.gpu.matched=false;assert.equal(x.sample(5).tier,2);
 x.gpu.matched=true;assert.equal(x.sample(3).tier,1);
 assert.equal(x.sample(8,0,false).tier,1);
 x.adaptive.enabled=false; x.info.fps=12;
 assert.ok(x.sample(3).width<2560)
});
test('process budget and low free VRAM independently reduce effects; recovery needs headroom',()=>{
 for(const type of ['process','device']){
  const x=native();
  x.info.cameraMoving=false;Object.assign(x.adaptive,{gpuMs:24,scale:97});
  if(type==='process')x.local.usage=6500;else x.gpu.free=850;
  assert.equal(x.sample().tier,2);assert.equal(x.sample().tier,1);
  x.local.usage=6200;x.gpu.free=1200;
  assert.equal(x.sample(8).tier,1);
  x.local.usage=5000;x.gpu.free=2100;
  assert.equal(x.sample(5).tier,2)
 }
});
test('quality preference travels only with automatic resolution and matching UE protocol',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'adaptive-'));
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 const slot={health:path.join(dir,'render-x.json'),phase:'ready',proc:{pid:42},info:{outputProtocol:1,motionProtocol:1,adaptiveProtocol:1}};
 const read=cfg=>{
  updateOutputs(cfg,[slot],[],assert.fail,10000);
  return fs.readFileSync(slot.health+'.output','utf8').split(' ').map(Number)
 };
 for(const [streamPriority,mode] of [['smooth',1],['balanced',2],['detail',3]]){
  const cfg={...r,streamPriority,autoBitrate:false};
  assert.ok(argsFor({...defaults,render:cfg},{id:'x'}).includes('-TwinAdaptive='+mode));
  assert.deepEqual(read(cfg).slice(7),[mode,2])
 }
 const fixed={...r,autoResolution:false};
 assert.ok(!argsFor({...defaults,render:fixed},{id:'x'}).some(x=>x.startsWith('-TwinAdaptive')));
 assert.equal(read(fixed).length,7);
 delete slot.info.adaptiveProtocol;assert.equal(read(r).length,7);
 assert.equal(read({...r,autoBitrate:false}).length,5)
});
test('compatible UE receives both bounded ranges; disconnected viewers and stale feedback do not keep a boost',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motion-'));
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 const slot={health:path.join(dir,'render-x.json'),phase:'ready',proc:{pid:42},info:{outputProtocol:1,motionProtocol:1}};
 const s={id:'x',slot,player:true,touch:10000,view:fit(r,r)};
 const record=()=>fs.readFileSync(slot.health+'.output','utf8').split(' ').map(Number);
 updateOutputs(r,[slot],[s],assert.fail,10000);
 const [pid,w,h,lo,hi,moveLow,moveHigh]=record();
 assert.deepEqual([pid,w,h],[42,2560,1440]);
 assert.ok(moveHigh>hi&&moveLow>lo&&moveHigh<=51000000);
 s.player=null;updateOutputs(r,[slot],[s],assert.fail,50000);
 assert.deepEqual(record().slice(-2),[7200000,25200000])
});
test('shared output follows one visible viewer with bounded resolution and hysteresis',()=>{
 assert.equal(fit(r,{width:-1,height:720}),null);
 assert.deepEqual(fit(r,{width:8000,height:6000}),{width:2560,height:1440});
 assert.deepEqual(fit(r,{width:200,height:100}),{width:640,height:360});
 const a={id:'a',player:true,touch:10000,view:fit(r,{width:1280,height:720})};
 const b={...a,id:'b',view:fit(r,{width:1920,height:1080})};
 let state=target(r,null,[a,b],0,10000);
 assert.equal(state.width,1280);
 assert.equal(target(r,state,[b,a],0,11000).width,1280);
 a.hidden=true;
 assert.equal(target(r,state,[a,b],0,12000).width,1280);
 assert.equal(target(r,state,[a,b],0,17000).width,1920);
 b.view=fit(r,{width:1930,height:1080});
 assert.equal(target(r,state,[a,b],0,24000).width,1920)
});
test('single opted-in public viewer gets a budget cap, preserving framing and existing output policies',()=>{
 const cfg={...r,gatewayUtilization:95,gatewayKbps:6000};
 const viewer={id:'one',player:true,touch:10000,remote:true,adaptiveVideo:true,view:fit(cfg,cfg)};
 const read=(c=cfg,s=viewer,others=[])=>target(c,null,[s,...others],1,10000);
 const out=read();
 assert.deepEqual([out.width,out.height],[1600,900]);
 assert.deepEqual(viewer.view,{width:2560,height:1440});
 for(const [gatewayKbps,height] of [[1000,480],[2000,540],[4000,720],[12000,1080],[25000,1440]])
  assert.equal(read({...cfg,gatewayKbps}).height,height);
 assert.equal(read(cfg,{...viewer,view:{width:1280,height:720}}).height,720);
 assert.equal(read({...cfg,autoResolution:false}).height,1440);
 assert.equal(read({...cfg,autoBitrate:false}).height,1440);
 assert.equal(read(cfg,{...viewer,remote:false}).height,1440);
 assert.equal(read(cfg,{...viewer,adaptiveVideo:false}).height,1440);
 for(const remote of [true,false])assert.equal(read(cfg,viewer,[{remote}]).height,1440);
 assert.equal(target(cfg,out,[viewer,{remote:false}],1,17000).height,1440);
 const wide={...cfg,width:2560,height:1080};
 assert.equal(read(wide,{...viewer,view:fit(wide,wide)}).width,2134)
});
test('public downshift uses distinct feedback, ignores idle bitrate and restores with hysteresis',()=>{
 const cfg={...r,gatewayUtilization:95,gatewayKbps:6000};
 const viewer={id:'one',player:true,remote:true,adaptiveVideo:true,view:fit(cfg,cfg)};
 let now=0,state;
 function tick(sample,dt=5300){
  now+=dt;viewer.touch=now;
  if(sample)viewer.sample={at:now,...sample};
  state=target(cfg,state,[viewer],1,now);
  assert.ok(state.moveHigh<=5700);
  return state.height
 }
 assert.equal(tick({good:true}),900);assert.equal(tick({bad:true}),900);
 assert.equal(tick(null,1000),900);assert.equal(tick({bad:true}),720);
 assert.equal(tick({good:true,available:4500}),720);
 assert.equal(tick({good:true}),720);assert.equal(tick({good:true}),720);
 assert.equal(tick({good:true}),900);
 assert.equal(tick({available:2400}),900);assert.equal(tick({available:2400}),720);
 assert.equal(tick({bad:true}),720);assert.equal(tick({bad:true},13000),720);
 viewer.adaptiveVideo=false;assert.equal(tick({}),1440)
});
test('stable recovery, congestion, gateway sharing, native feedback and LAN restoration',()=>{
 const big={...r,gatewayKbps:60000},s={remote:true};
 let now=10000,state=target(big,null,[s],1,now);
 assert.equal(state.high,1800);
 let n=0,lost=0;
 function sample(extra={}){
  now+=5300;n++;
  feedback(s,{frames:n*130,lost,received:n*1000,rtt:40,...extra},now);
  state=target(big,state,[s],1,now)
 }
 for(let i=0;i<24;i++)sample();
 assert.ok(state.high>=18000);
 const top=state.high;lost=65;sample();assert.ok(state.high<top);
 const lower=state.high;sample({rtt:500});assert.ok(state.high<lower);
 sample({availableKbps:2000});assert.equal(state.high,1700);
 state=target(r,state,[s],4,now);assert.equal(state.high,1275);
 state=target(r,state,[],0,now);assert.equal(state.high,25200);
 assert.equal(target(r,null,[s],1,now).high,1800)
});
test('loss while decoding stalls lowers the ceiling; duplicate and reset counters do not compound it',()=>{
 const s={remote:true};
 let now=10000,state=target(r,null,[s],1,now);
 const sample=(frames,received,lost)=>{
  now+=5300;
  feedback(s,{frames,received,lost,rtt:50},now);
  state=target(r,state,[s],1,now)
 };
 sample(100,200,0);sample(100,200,40);
 assert.ok(state.high<1800);
 const cap=state.high;
 sample(100,200,40);sample(2,10,0);
 assert.equal(state.high,cap);assert.equal(state.stable,0)
});
test('only write bounded numeric records for ready compatible slots, cap signalled rates on the server',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'output-test-'));
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 const slot={health:path.join(dir,'render-test.json'),phase:'ready',proc:{pid:42},info:{}};
 const s={id:'x',slot,remote:true,player:true,touch:10000,view:fit(r,{width:1280,height:720})};
 const update=()=>updateOutputs(r,[slot],[s],assert.fail,10000);
 update();assert.equal(fs.existsSync(slot.health+'.output'),false);
 slot.info.outputProtocol=1;update();
 assert.equal(fs.readFileSync(slot.health+'.output','utf8'),'42 1280 720 630000 1800000');
 const media=sessionMedia({...defaults,render:r},s,assert.fail);
 const msg=await new Promise(resolve=>media.send('player',{type:'answer',maxBitrateBps:99999999},resolve));
 assert.equal(msg.maxBitrateBps,1800000);
 media.close()
});
