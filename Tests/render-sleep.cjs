'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {engine}=require('../Platform/Product/core/render.cjs');
const {recovery}=require('../Platform/Product/core/recovery.cjs');

function setup(t){
 t.mock.timers.enable({apis:['Date','setInterval'],now:Date.now()});
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sleep-'));
 const cfg=structuredClone(require('../Platform/Product/core/defaults.json'));
 cfg.project.health=false;cfg.render.policy='shared';
 const state={starts:0,busy:false,blocked:'',ready:true,cfg,recovery:recovery(dir)};
 const r=engine({cfg,paths:{exe:process.execPath,data:dir,state:dir},registered:()=>state.ready,
  log(){},onLost(){},hasSessions:()=>state.busy,recovery:state.recovery,
  guard:{assess:()=>({first:state.blocked}),exited(){}},
  spawn(){
   const p=Object.assign(new EventEmitter(),{pid:++state.starts,exitCode:null});
   p.kill=()=>{p.emit('exit',0);p.emit('close')};
   return p
  }});
 t.after(async()=>{await r.close();fs.rmSync(dir,{recursive:true,force:true})});
 const tick=(n=1)=>{while(n-->0)t.mock.timers.tick(900)};
 r.start();tick(2);
 return Object.assign(state,{r,tick})
}
test('ten idle minutes release UE without stopping access or scheduling retries',t=>{
 const s=setup(t),{r,tick}=s;
 assert.equal(r.sleepAt()-Date.now(),600000);
 tick(666);assert.equal(r.info().length,1);
 tick();assert.ok(r.sleeping()&&r.active());assert.deepEqual(r.info(),[]);
 tick(100);assert.equal(s.starts,1);assert.equal(s.recovery.status().running,false);
 assert.equal(s.recovery.status().count,0);
 s.blocked='resource cooldown';assert.equal(r.allocate(),null);assert.equal(s.starts,1);
 s.blocked='';const first=r.allocate();assert.ok(first);
 assert.equal(r.allocate(),first);assert.equal(s.starts,2);assert.equal(r.sleepAt(),null)
});
test('pending, connected and reconnecting sessions suppress sleep; zero disables it live',t=>{
 const s=setup(t),{r,tick}=s;
 tick(666);s.busy=true;r.allocate();tick(700);assert.equal(r.sleepAt(),null);
 s.busy=false;tick();assert.equal(r.sleepAt()-Date.now(),600000);
 s.cfg.service.sleepMinutes=0;tick(700);assert.equal(r.sleepAt(),null);assert.ok(!r.sleeping());
 s.cfg.service.sleepMinutes=1;tick(69);assert.ok(r.sleeping())
});
test('stopping, pause and circuit breaker take priority over a visit',async t=>{
 const s=setup(t),{r,tick}=s;
 for(const action of ['pause','trip']){
  tick(668);assert.ok(r.sleeping());s.recovery[action]('test');
  assert.equal(r.allocate(),null);tick();assert.ok(!r.active());
  await r.stop();s.recovery.resume('test');r.start(true)
 }
 await r.stop();assert.equal(r.allocate(),null);assert.equal(s.starts,1)
});
test('dedicated release never reuses a previous user scene',t=>{
 const s=setup(t),{r,tick}=s;
 s.cfg.render.policy='dedicated';tick(668);const slot=r.allocate();
 slot.session='a';r.release(slot.id,'a');assert.ok(r.sleeping());
 assert.notEqual(r.allocate().id,slot.id)
});
