'use strict';
// Only simulated telemetry and EventEmitter children. Never launches a renderer.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events');
const {defaults,migrate,shape}=require('../Platform/Product/core/config.cjs');
const {monitor,fingerprint}=require('../Platform/Product/core/monitor.cjs');
const {engine}=require('../Platform/Product/core/render.cjs');
const {recovery}=require('../Platform/Product/core/recovery.cjs');

function lab(t,{budget,mode='balanced',total=24576}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'render-capacity-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const cfg=structuredClone(defaults);
 Object.assign(cfg.project,{health:true,name:'test',executable:'Test.exe'});
 Object.assign(cfg.render,{capacityMode:mode,instances:4,policy:'dedicated'});
 const gpu={total,used:900,encoder:10,load:38,name:'Lab GPU',driver:'test',matched:true};
 const memory={total:131072,free:115000,commit:16000,limit:196608,processes:{}};
 const slots=[];
 const key=fingerprint(cfg,gpu);
 if(budget!==undefined){
  fs.mkdirSync(path.join(dir,'Config'));
  fs.writeFileSync(path.join(dir,'Config','render-budget.json'),typeof budget==='string'?budget:
   JSON.stringify({fingerprint:key,max:3,vram:4800,ram:5200,commit:9600,...budget}))
 }
 let at=100000;
 const clock=()=>at,guard=monitor(dir,dir,clock);
 function sample(n=1,frames=60){
  while(n--){
   at+=2000;
   for(const s of slots)if(s.metrics){s.heartbeatAt=at;s.metrics.frame+=frames}
   guard.update(structuredClone({at,gpu,memory}),cfg,slots)
  }
 }
 function load(peak=4200){
  const pid=500+slots.length;
  const s={pid,phase:'waiting',started:at,registered:false};
  slots.push(s);
  memory.processes[pid]={ram:4800,commit:8000,vram:peak,local:{adapter:'gpu:0',budget:12000,usage:peak}};
  gpu.used+=peak;memory.free-=4800;memory.commit+=8000;sample();
  return s
 }
 function ready(s,n=16){
  const p=memory.processes[s.pid];
  gpu.used-=p.vram-3800;p.vram=3800;
  Object.assign(s,{phase:'ready',registered:true,decoding:true,ready:at,
   metrics:{pid:s.pid,ready:true,frame:0,fps:30,target:30,adapter:gpu.name,timing:{windowMaxMs:40,slowFrames:0}}});
  sample(n);return s
 }
 sample();
 return {dir,cfg,gpu,memory,slots,guard,sample,load,ready,clock,read:()=>guard.assess(cfg,slots)}
}

test('old deployments retain budget-only admission; mode is not a quality change',t=>{
 const x=lab(t);
 const legacy=structuredClone(x.cfg);delete legacy.render.capacityMode;
 const old=shape(migrate(legacy,defaults));
 assert.equal(old.render.capacityMode,'conservative');
 assert.equal(fingerprint(old,x.gpu),fingerprint(x.cfg,x.gpu));
 x.ready(x.load());
 assert.equal(x.read().additional,1);
 assert.match(x.guard.assess(old,x.slots).reason,/保守/);
 old.render.capacityMode='unchecked';assert.throws(()=>shape(old),/扩容策略/);
 x.cfg.render.width=3840;assert.equal(x.read().additional,0)
});
test('healthy server learns from startup and streaming, then grants only one more seat per stable group',t=>{
 const x=lab(t);
 assert.equal(x.read().safe,1);
 const one=x.load();assert.equal(x.read().additional,0);
 x.ready(one,12);assert.equal(x.read().additional,0);
 x.sample(4);assert.equal(x.read().safe,2);assert.equal(x.read().additional,1);
 const two=x.load();assert.equal(x.read().additional,0);
 x.gpu.load=56;x.ready(two);assert.equal(x.read().additional,1);assert.equal(x.read().safe,3);
 two.metrics.fps=19;x.sample();assert.match(x.read().reason,/帧率/);
 two.metrics.fps=30;x.sample(7);assert.equal(x.read().additional,1);
 two.phase='stopping';assert.equal(x.read().additional,0);
 x.guard.exited(two.pid);assert.ok(x.read().first)
});
test('first instance keeps the larger VRAM reserve without stacking it twice',t=>{
 const x=lab(t,{total:8188,mode:'conservative'});
 Object.assign(x.cfg.render,{policy:'shared',instances:1});
 const data={key:fingerprint(x.cfg,x.gpu),peak:{vram:4322,ram:3727,commit:9816}};
 fs.mkdirSync(path.join(x.dir,'state'),{recursive:true});
 fs.writeFileSync(path.join(x.dir,'state','resource-peak.json'),JSON.stringify(data));
 const guard=monitor(x.dir,x.dir,x.clock);
 function assess(free){
  x.gpu.used=x.gpu.total-free;x.sample();
  guard.update(structuredClone({at:x.clock(),gpu:x.gpu,memory:x.memory}),x.cfg,[]);
  return guard.assess(x.cfg,[])
 }
 // Recorded 8 GiB machine: 4322 + max(1500, 865) = 5822 MiB, not 6687.
 for(const free of [6249,5898,5822]){
  const status=assess(free);assert.equal(status.first,'');assert.equal(status.additional,1)
 }
 assert.ok(assess(5821).first);
 x.cfg.render.minFree=2000;assert.ok(assess(6249).first);
 x.cfg.render.minFree=1500;x.memory.commit=x.memory.limit-16000;assert.ok(assess(6249).first);
 x.memory.commit=16000;x.memory.free=14500;assert.ok(assess(6249).first);
 x.memory.free=115000;x.memory.foreign=true;assert.match(assess(6249).first,/其他宿主/);
 x.memory.foreign=false;guard.exited();assert.match(assess(6249).first,/释放/)
});
function singleHistory(t,{stable=4684,peak=5035,total=8188,profile,mode='balanced'}={}){
 const x=lab(t,{total,budget:profile,mode});
 Object.assign(x.cfg.render,{policy:'shared',instances:1,minFree:500});
 x.gpu.count=1;
 const record=vram=>({vram,ram:4400,commit:8500});
 const data={key:fingerprint(x.cfg,x.gpu),peak:record(peak),stable:stable?record(stable):null};
 fs.mkdirSync(path.join(x.dir,'state'),{recursive:true});
 fs.writeFileSync(path.join(x.dir,'state','resource-peak.json'),JSON.stringify(data));
 const guard=monitor(x.dir,x.dir,x.clock);
 function assess(free,n=1,reported=free){
  while(n--){
   x.gpu.used=total-free;x.gpu.free=reported;x.sample();
   guard.update(structuredClone({at:x.clock(),gpu:x.gpu,memory:x.memory}),x.cfg,[])
  }
  return guard.assess(x.cfg,[])
 }
 return {...x,guard,assess}
}
test('single renderer can reduce its reserve only after three good idle samples',t=>{
 const x=singleHistory(t);
 assert.ok(x.assess(5535,2).first);
 assert.equal(x.assess(5535).first,'');
 assert.ok(x.assess(5534).first);
 assert.ok(x.assess(5535,2).first);
 assert.equal(x.assess(5535).first,'');
 x.memory.foreign=true;assert.match(x.assess(5535).first,/其他宿主/);
 x.memory.foreign=false;assert.ok(x.assess(5535,2).first);
 x.guard.exited(42);assert.ok(x.assess(5535,4).first);
 assert.equal(x.assess(5535).first,'');
 x.sample(3);assert.match(x.guard.assess(x.cfg,[]).first,/过期/);
 assert.ok(x.assess(5535,2).first)
});
test('driver reserved memory does not count towards admission; missing free readings reset the window',t=>{
 const x=singleHistory(t);
 const low=x.assess(5750,3,5520);
 assert.equal(low.free,5520);assert.ok(low.first);
 assert.equal(x.assess(5800,3,5570).first,'');
 assert.ok(x.assess(5590,1,null).first);
 assert.ok(x.assess(5590,2).first);
 assert.equal(x.assess(5590).first,'');
 assert.ok(x.assess(5590,3,7000).first);
 assert.equal(x.assess(6100,3,5869).free,5869)
});
test('low reserve covers the peak even after learning a smaller view and retains proportional margins',t=>{
 const x=singleHistory(t,{stable:3748});
 x.cfg.render.minFree=0;
 assert.ok(x.assess(5534,3).first);
 assert.equal(x.assess(5535,3).first,'');
 x.cfg.render.minFree=650;assert.ok(x.assess(5684,3).first);
 assert.equal(x.assess(5685,3).first,'');
 const y=singleHistory(t,{stable:5000,peak:5000});
 assert.ok(y.assess(5749,3).first);assert.equal(y.assess(5750,3).first,'');
 const z=singleHistory(t,{profile:{vram:5400}});
 assert.ok(z.assess(6209,3).first);assert.equal(z.assess(6210,3).first,'');
 const big=singleHistory(t,{total:24000});
 assert.ok(big.assess(6474,3).first);assert.equal(big.assess(6475,3).first,'')
});
test('single reserve cannot lower the ordinary limits for unverified data, other GPUs or dedicated policies',t=>{
 const x=singleHistory(t);
 x.gpu.count=2;assert.ok(x.assess(5535,3).first);
 x.gpu.count=1;x.cfg.render.policy='dedicated';assert.ok(x.assess(5535,3).first);
 x.cfg.render.policy='shared';x.cfg.render.instances=2;assert.ok(x.assess(5535,3).first);
 x.cfg.render.instances=1;x.cfg.render.minFree=1500;
 assert.ok(x.assess(6183,3).first);assert.equal(x.assess(6184).first,'');
 assert.ok(singleHistory(t,{profile:'invalid'}).assess(5535,3).first);
 assert.match(singleHistory(t,{stable:null}).assess(900,3).first,/显存余量/);
 const invalid=singleHistory(t);invalid.gpu.encoder=null;
 assert.ok(invalid.assess(5535,3).first);
 const cold=singleHistory(t);cold.gpu.driver='other';
 assert.match(cold.assess(900,3).first,/显存余量/)
});
test('impossible per-PID VRAM never trains a peak, triggers a trip or authorizes expansion',t=>{
 const x=lab(t),s=x.ready(x.load()),p=x.memory.processes[s.pid];
 const prior=x.read().peak.vram;
 for(const invalid of [{vram:442717},{vram:3933,local:{...p.local,usage:442717}}]){
  const data=structuredClone(x.memory);
  Object.assign(data.processes[s.pid],invalid);
  const guard=monitor(x.dir,x.dir,x.clock);
  guard.update({at:x.clock(),gpu:x.gpu,memory:data},x.cfg,x.slots);
  const state=guard.assess(x.cfg,x.slots);
  assert.equal(state.peak.vram,prior);assert.equal(state.additional,0);
  assert.equal(state.memory.processes[s.pid].vram,null);assert.equal(state.severe,false);
  assert.equal(state.memory.processes[s.pid].commit,8000)
 }
 p.vram=null;p.local=null;x.sample(8);assert.equal(x.read().additional,0);
 assert.equal(x.read().peak.vram,prior);
 p.vram=3800;p.local={adapter:'gpu:0',budget:12000,usage:3800};
 x.sample(8);assert.equal(x.read().additional,1)
});
test('a missing Windows reading does not create a zero VRAM peak or discard RAM history',t=>{
 const x=lab(t),g=monitor(x.dir,x.dir,x.clock),s={pid:500,phase:'waiting'};
 x.memory.processes[s.pid]={ram:4800,commit:8000,vram:null,local:null};
 g.update({at:x.clock(),gpu:x.gpu,memory:x.memory},x.cfg,[s]);
 const fresh=monitor(x.dir,x.dir,x.clock);
 fresh.update({at:x.clock(),gpu:x.gpu,memory:{...x.memory,processes:{}}},x.cfg,[]);
 assert.deepEqual(fresh.assess(x.cfg,[]).peak,{vram:null,ram:4800,commit:8000})
});
test('only oversized matching history is repaired; valid limits survive idle restart and relearning',t=>{
 const x=lab(t,{total:8188});
 const name=path.join(x.dir,'state','resource-peak.json');
 fs.mkdirSync(path.dirname(name),{recursive:true});
 const key=fingerprint(x.cfg,x.gpu);
 const record={key,peak:{vram:442717,ram:3726.5,commit:38289},stable:{vram:268266,ram:3100,commit:12000}};
 const save=()=>fs.writeFileSync(name,JSON.stringify(record)),read=()=>JSON.parse(fs.readFileSync(name));
 function boot(){
  const g=monitor(x.dir,x.dir,x.clock);
  g.update({at:x.clock(),memory:x.memory,gpu:x.gpu},x.cfg,[]);
  return g
 }
 record.key='other';save();boot();assert.deepEqual(read(),record);
 record.key=key;save();
 const g=boot();
 assert.equal(g.assess(x.cfg,[]).first,'');
 assert.deepEqual(read(),{key,peak:{...record.peak,vram:null},stable:{...record.stable,vram:null}});
 const restarted=boot();
 assert.equal(restarted.assess(x.cfg,[]).peak.commit,38289);
 x.memory.commit=x.memory.limit-25000;x.sample();
 restarted.update({at:x.clock(),memory:x.memory,gpu:x.gpu},x.cfg,[]);
 assert.match(restarted.assess({...x.cfg,render:{...x.cfg.render,capacityMode:'conservative'}},[]).first,/峰值/);
 x.memory.commit=16000;
 const s=x.load(3933);
 restarted.update({at:x.clock(),memory:x.memory,gpu:x.gpu},x.cfg,[s]);
 assert.equal(read().peak.vram,3933);assert.equal(read().peak.commit,38289);
 record.stable.vram=4100;save();boot();assert.deepEqual(read().stable,record.stable)
});
test('a larger percentage margin and verified budget still apply; expansion retains both reserves',t=>{
 const x=lab(t,{mode:'conservative',budget:{vram:14000}});
 x.gpu.used=x.gpu.total-16799;x.sample();assert.ok(x.guard.assess(x.cfg,[]).first);
 x.gpu.used--;x.sample();assert.equal(x.guard.assess(x.cfg,[]).first,'');
 const y=lab(t,{mode:'conservative',budget:{vram:5000}});
 // Account for desktop use before the 3800 MiB renderer starts, not as part of its peak.
 y.gpu.used=y.gpu.total-9000-3800;y.sample();y.ready(y.load());
 // 24 GiB: a second instance still needs 5000 * 1.2 + 15% of the card.
 assert.equal(y.read().free,9000);assert.equal(y.read().additional,0);
 y.gpu.used=y.gpu.total-9700;y.sample(7);assert.equal(y.read().additional,1)
});
test('8 GiB field load, launch peaks and sustained commit growth each deny a second seat',t=>{
 for(const mode of ['balanced','performance']){
  const x=lab(t,{mode,total:8188});x.gpu.load=99;x.ready(x.load());x.gpu.used=6093;x.sample(7);
  assert.match(x.read().reason,/显存/);assert.equal(x.read().severe,false)
 }
 const y=lab(t,{total:16384});y.ready(y.load(10500));
 assert.match(y.read().reason,/余量/);
 const z=lab(t);const s=z.ready(z.load());
 for(let i=0;i<7;i++){z.memory.processes[s.pid].commit+=125;z.memory.commit+=125;z.sample()}
 assert.match(z.read().reason,/增长/)
});
test('frame cap is respected; high GPU load requires demonstrated throughput, never a bypass',t=>{
 const x=lab(t);const s=x.ready(x.load());
 assert.equal(x.read().additional,1);
 x.gpu.load=49;x.sample(7);assert.match(x.read().reason,/GPU/);
 x.cfg.render.capacityMode='performance';assert.equal(x.read().additional,1);
 x.gpu.load=99;x.sample(7);assert.equal(x.read().additional,0);assert.equal(x.read().severe,false);
 s.metrics.fps=60;x.sample(7);assert.equal(x.read().additional,1);
 x.gpu.encoder=47;x.sample(7);assert.match(x.read().reason,/编码/);
 x.gpu.encoder=8;x.sample(7);s.metrics.timing.windowMaxMs=180;x.sample();
 assert.equal(x.read().additional,0)
});
test('all sampled PIDs, fresh scene, streaming and telemetry are required for automatic growth',t=>{
 const x=lab(t);const s=x.ready(x.load());
 for(const patch of [{heartbeatAt:x.clock()-5000},{registered:false},{decoding:false},{pid:501},
  {metrics:{...s.metrics,target:60}},{metrics:{...s.metrics,adapter:'Other'}},{metrics:null}]){
  const view={...s,...patch};assert.equal(x.guard.assess(x.cfg,[view]).additional,0)
 }
 x.gpu.matched=false;x.sample(7);assert.equal(x.read().additional,0);
 x.gpu.matched=true;x.sample(7);assert.equal(x.read().additional,1);
 x.gpu.encoder=null;x.sample();assert.equal(x.read().additional,0);
 x.gpu.encoder=10;x.sample();assert.equal(x.read().additional,0);
 x.sample(6);assert.equal(x.read().additional,1);
 delete x.memory.processes[s.pid].vram;x.sample(7);assert.equal(x.read().additional,0);
 const y=lab(t);const other=y.load();y.guard.exited(other.pid);y.ready(other);
 assert.match(y.read().reason,/启动期/)
});
test('WDDM budget is per PID, never a grant of global free memory or a first-start requirement',t=>{
 const x=lab(t,{budget:{max:3}});
 assert.equal(x.read().additional,1);
 const s=x.ready(x.load()),p=x.memory.processes[s.pid];
 const local=p.local;
 // A small local surplus is not the free space on the entire card.
 local.budget=local.usage+100;x.sample(7);assert.equal(x.read().additional,2);
 for(const bad of [null,{...local,usage:0},{...local,budget:NaN},{...local,budget:local.usage},{...local,usage:local.budget+1}]){
  p.local=bad;x.sample();const r=x.read();
  assert.match(r.reason,/Windows/);assert.equal(r.first,'');assert.equal(r.additional,0);assert.equal(r.severe,false)
 }
 p.local=local;x.sample();assert.match(x.read().reason,/持续稳定/);
 x.sample(6);assert.equal(x.read().additional,2);
 const second=x.ready(x.load());const q=x.memory.processes[second.pid].local;
 q.adapter='gpu:1';x.sample();assert.match(x.read().reason,/图形设备/);
 q.adapter='gpu:0';q.usage=q.budget;x.sample(7);assert.match(x.read().reason,/达到 Windows/);
 assert.equal(x.read().safe,2);assert.equal(x.read().additional,0);
});
test('UE frame progress and skipped slow-frame reports veto growth without terminating the first renderer',t=>{
 const x=lab(t),s=x.ready(x.load());
 assert.equal(x.read().additional,1);assert.equal(x.read().feedback[s.pid].frame,s.metrics.frame);
 // Polling one report twice is not a freeze. A newer report with a frozen frame is.
 assert.equal(x.read().additional,1);x.sample(1,0);
 assert.match(x.read().reason,/帧号/);assert.equal(x.read().first,'');assert.equal(x.read().severe,false);
 x.sample(7);assert.equal(x.read().additional,1);
 s.metrics.timing.slowFrames+=2;x.sample();
 assert.match(x.read().reason,/新增慢帧/);assert.equal(x.read().additional,0);
 x.sample();assert.match(x.read().reason,/持续稳定/);
 x.sample(6);assert.equal(x.read().additional,1);
 const stale=x.guard.assess(x.cfg,[{...s,heartbeatAt:x.clock()-4500}]);
 assert.match(stale.reason,/过期/);assert.equal(stale.feedback[s.pid].frame,undefined);
 for(const bad of [{frame:null},{pid:1},{ready:false},{timing:{windowMaxMs:30}}]){
  assert.equal(x.guard.assess(x.cfg,[{...s,metrics:{...s.metrics,...bad}}]).additional,0)
 }
});
test('an explicit budget is a hard ceiling and floor; malformed or stale files never enable auto-scaling',t=>{
 for(const budget of [{max:1},{fingerprint:'other'},{vram:42000},'{','null']){
  const x=lab(t,{budget,mode:'performance'});x.ready(x.load());assert.equal(x.read().additional,0)
 }
 const x=lab(t,{budget:{max:2}});x.ready(x.load());assert.equal(x.read().additional,1)
});
test('healthy startup size survives restart; an abnormal later peak remains diagnostic, not a permanent veto',t=>{
 const x=lab(t);const s=x.ready(x.load(9000));
 x.memory.processes[s.pid].commit=190000;x.memory.commit=194000;x.sample(7);
 assert.equal(x.read().severe,true);
 const g=monitor(x.dir,x.dir,x.clock);
 const idle={...x.memory,commit:16000,processes:{}};
 const gpu={...x.gpu,used:900};
 g.update({at:x.clock(),memory:idle,gpu},x.cfg,[]);
 const result=g.assess(x.cfg,[]);assert.equal(result.first,'');assert.equal(result.peak.commit,190000);
 x.sample();g.update({at:x.clock(),memory:idle,gpu:{...gpu,used:15500}},x.cfg,[]);
 assert.match(g.assess(x.cfg,[]).first,/峰值/)
});
test('concurrent requests reserve one seat; failed expansion never stops the healthy session',async t=>{
 const x=lab(t),one=x.ready(x.load()),reclaimed=[];
 t.mock.timers.enable({apis:['Date','setInterval'],now:x.clock()});
 x.cfg.session.readySeconds=20;
 let created=0;
 function spawn(){
  const p=new EventEmitter();p.pid=500+created++;p.exitCode=null;
  p.kill=()=>{p.exitCode=0;p.emit('exit',0);p.emit('close')};return p
 }
 const policy=recovery(x.dir);
 const e=engine({cfg:x.cfg,paths:{data:x.dir,state:x.dir,exe:process.execPath},guard:x.guard,recovery:policy,
  registered:()=>true,decoding:()=>true,log(){},onLost(id,retired){if(retired)reclaimed.push(id)},spawn});
 try{
  e.start();const seat=e.allocate();seat.session='first';
  Object.assign(seat,{phase:'ready',readyAt:one.ready,info:one.metrics,lastSeen:one.heartbeatAt});
  const results=await Promise.all(Array.from({length:25},async(_,i)=>{
   const s=e.allocate();if(s)s.session=String(i);return !!s
  }));
  assert.equal(results.filter(Boolean).length,1);assert.equal(created,2);
  const second=[...e.slots.values()][1];second.proc.emit('exit',1);
  x.gpu.load=90;
  for(let i=0;i<2;i++){
   x.sample(12);seat.lastSeen=one.heartbeatAt;t.mock.timers.tick(24000)
  }
  assert.equal(created,2);assert.deepEqual(reclaimed,[second.id]);
  assert.equal(e.slots.size,1);assert.ok(e.slots.has(seat.id));assert.equal(policy.reason(),'')
 }finally{await e.close()}
});
