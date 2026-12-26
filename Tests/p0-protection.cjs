'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events');
const {monitor,fingerprint}=require('../Platform/Product/core/monitor.cjs');
const {recovery,fatalReport}=require('../Platform/Product/core/recovery.cjs');
const {engine}=require('../Platform/Product/core/render.cjs');
const defaults=require('../Platform/Product/core/defaults.json');
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'stream-p0-'));
function rig(total=24576,validated=true){
 const dir=temp(),cfg=structuredClone(defaults);
 Object.assign(cfg.render,{policy:'dedicated',instances:4});
 const gpu={total,used:5300,encoder:15,load:40,name:'test',driver:'lab'};
 const memory={total:65536,free:46000,limit:96000,commit:20000,processes:{123:{ram:5000,commit:9000,vram:4100,local:{adapter:'a',budget:12000,usage:4100}}}};
 const slots=[{phase:'ready',pid:123,ready:1}];
 fs.mkdirSync(path.join(dir,'Config'));
 if(validated)fs.writeFileSync(path.join(dir,'Config','render-budget.json'),JSON.stringify({fingerprint:fingerprint(cfg,gpu),max:3,vram:4700,ram:6000,commit:10000}));
 let t=50000;
 const g=monitor(dir,dir,()=>t);
 function sample(n=1){while(n--){t+=2000;g.update({at:t,gpu,memory},cfg,slots)}}
 sample(7);
 return {g,slots,dir,gpu,memory,cfg,sample,wait:ms=>t+=ms,read:()=>g.assess(cfg,slots)}
}
test('8 GiB and unverified profiles cannot expand',()=>{
 assert.equal(rig(8188).read().additional,0);assert.equal(rig(24576,false).read().additional,0);
 const r=rig();assert.equal(r.read().additional,2);r.cfg.render.width=3840;assert.equal(r.read().additional,0)
});
test('missing, stale, invalid and anonymous telemetry',()=>{
 for(const patch of [{used:null},{total:0},{encoder:null},{load:NaN},{used:-2}]){
  const r=rig();Object.assign(r.gpu,patch);r.sample();assert.equal(r.read().additional,0)
 }
 const r=rig();r.wait(4100);assert.equal(r.read().additional,0);
 r.memory.processes={};r.sample(7);assert.equal(r.read().additional,0)
});
test('loading, draining and post-exit cooldown',()=>{
 const r=rig();
 for(const phase of ['waiting','stopping']){r.slots[0].phase=phase;assert.equal(r.read().additional,0)}
 r.g.exited();assert.ok(r.read().first);r.sample(3);assert.equal(r.read().first,'')
});
test('unknown external renderer prevents even the first local launch',()=>{
 const r=rig();r.memory.foreign=true;r.sample();
 assert.match(r.g.assess(r.cfg,[]).first,/其他宿主/);
 r.memory.foreign=false;r.sample();assert.equal(r.g.assess(r.cfg,[]).first,'')
});
test('GPU utilization alone is not a crash; sustained low commit triggers protection',()=>{
 const r=rig();r.gpu.load=100;r.sample(12);assert.equal(r.read().severe,false);assert.equal(r.read().additional,0);
 r.memory.commit=95000;r.sample();assert.equal(r.read().severe,false);r.sample(6);assert.equal(r.read().severe,true);
 r.memory.commit=24000;r.gpu.load=10;r.sample();assert.equal(r.read().additional,0);r.sample(10);assert.ok(r.read().additional>0)
});
test('bounded recovery, restart, healthy reset, intentional stop and unclean termination',()=>{
 const dir=temp(),s=defaults.service;
 let r=recovery(dir);
 for(let n=1;n<=3;n++){assert.equal(r.failure('启动超时',s),n<3);r=recovery(dir)}
 assert.ok(r.reason());r.resume('admin');r.failure('心跳超时',s);r.healthy();assert.equal(r.status().count,0);
 r.running(true);r.running(false);assert.equal(recovery(dir).reason(),'');
 r.running(true);assert.ok(recovery(dir).reason());
 r.pause();assert.ok(recovery(dir).paused());r.resume('admin');
 assert.equal(r.failure('退出',{...s,autoRecover:false}),false)
});
test('GPU crash report is scoped to the launched process',()=>{
 const profile=temp(),dir=path.join(profile,'Saved','Crashes','UECC');
 fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'CrashContext.runtime-xml'),'<ProcessId>12</ProcessId><CrashType>GPUCrash</CrashType>');
 const s={profile,created:0};assert.equal(fatalReport(s,11),'');assert.match(fatalReport(s,12),/GPU/)
});
test('renderer retries transient exits, trips on third failure, and never restarts after stop',async t=>{
 t.mock.timers.enable({apis:['Date','setInterval'],now:65000});
 const r=rig(),{cfg,dir,g}=r;
 const children=[],policy=recovery(dir);
 const spawn=()=>{
  const p=new EventEmitter();p.pid=123+children.length;p.exitCode=null;
  p.kill=()=>{p.exitCode=0;p.emit('exit',0);p.emit('close')};
  children.push(p);return p
 };
 const e=engine({cfg,paths:{data:dir,state:dir,exe:process.execPath},log(){},registered:()=>false,guard:g,recovery:policy,onLost(){},spawn});
 const advance=()=>{r.sample(15);t.mock.timers.tick(30000)};
 e.start();
 for(let i=0;i<3;i++){
  assert.equal(children.length,i+1);children[i].emit('exit',1);advance()
 }
 assert.equal(children.length,3);assert.match(recovery(dir).reason(),/连续失败/);
 await e.close();assert.equal(e.slots.size,0);
 policy.resume('admin');e.start();children.at(-1).emit('exit',1);await e.stop();advance();
 assert.equal(children.length,4);await e.close()
});
test('an error while stopping is not an exit or a released reservation',async()=>{
 const {cfg,dir,g}=rig(),p=new EventEmitter(),policy=recovery(dir);
 p.pid=123;p.exitCode=null;p.kill=()=>p.emit('error',Object.assign(Error(),{code:'EPERM'}));
 const e=engine({cfg,paths:{data:dir,state:dir,exe:process.execPath},log(){},registered:()=>false,guard:g,recovery:policy,onLost(){},spawn:()=>p});
 e.start();const stopping=e.stop();assert.equal(e.info()[0].pid,123);assert.equal(e.allocate(),null);assert.ok(policy.reason());
 p.emit('exit',0);p.emit('close');await stopping;await e.close();assert.equal(e.slots.size,0)
});
test('parallel allocations reserve one slot; shared viewers never spawn more',async()=>{
 for(const policy of ['dedicated','shared']){
  const {cfg,dir,g}=rig();cfg.render.policy=policy;
  let count=0;
  const spawn=()=>{const p=new EventEmitter();p.pid=123+count++;p.exitCode=null;p.kill=()=>{p.exitCode=0;p.emit('exit',0);p.emit('close')};return p};
  const e=engine({cfg,paths:{data:dir,state:dir,exe:process.execPath},log(){},registered:()=>false,guard:g,recovery:recovery(dir),onLost(){},spawn});
  e.start();const first=e.allocate();first.session='a';
  assert.equal(e.allocate(),policy==='shared'?first:null);
  first.phase='ready';first.readyAt=1;
  const requests=await Promise.all(Array.from({length:20},async(_,i)=>{const slot=e.allocate();if(slot)slot.session='s'+i;return !!slot}));
  assert.equal(requests.filter(Boolean).length,policy==='shared'?20:1);
  assert.equal(count,policy==='shared'?1:2);
  await e.close();assert.equal(e.slots.size,0);assert.equal(recovery(dir).reason(),'')
 }
});
