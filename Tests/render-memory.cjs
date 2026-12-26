'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const config=require('../Platform/Product/core/config.cjs');
const {argsFor,winArgs,engine}=require('../Platform/Product/core/render.cjs');
const manifest=require('../Source/Dashboard/project.json');

function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'twin-memory-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'Config'));
 fs.writeFileSync(path.join(root,'Config/project.json'),JSON.stringify(manifest));
 return root
}
test('CUDA path is package and executable specific without changing saved arguments',t=>{
 const root=fixture(t),store=config.load(root,root,true),c=store.read(store.initial);
 const saved=c.project.args.slice(),flag='-AVCodecs.NvEnc.D3D12UsesCUDA=true';
 c.render.codec='H264';
 const paths={...config.paths(root,root,c),cudaEncoderExe:store.cudaEncoderExe};
 const launch=()=>winArgs(argsFor(c,{id:'test',health:'test'},paths));
 assert.equal(launch().filter(a=>a===flag).length,1);
 assert.deepEqual(c.project.args,saved);
 c.render.codec='AV1';assert.ok(!launch().includes(flag));c.render.codec='H264';
 c.project.args.push('-dx11');assert.ok(!launch().includes(flag));c.project.args.pop();
 paths.exe+='other';assert.ok(!launch().includes(flag));
 paths.exe=store.cudaEncoderExe;paths.cudaEncoderExe=null;assert.ok(!launch().includes(flag))
});

const {monitor}=require('../Platform/Product/core/monitor.cjs');
const {history}=require('../Platform/Product/core/history.cjs');
const {recovery}=require('../Platform/Product/core/recovery.cjs');
const {EventEmitter}=require('node:events');
test('only sustained pressure trips; report the actual bottlenecks and ignore stale readings',t=>{
 const dir=fixture(t),c=config.defaults;
 let now=100000;
 const guard=monitor(dir,dir,()=>now);
 const gpu={total:8192,used:6900,load:99,encoder:9};
 const memory={total:63000,free:6000,commit:90000,limit:100000};
 function sample(n){while(n--){now+=2000;guard.update({at:now,gpu,memory},c,[])}return guard.assess(c)}
 assert.equal(sample(8).severe,false);
 memory.commit++;assert.equal(sample(5).severe,false);
 assert.match(sample(1).overload,/系统提交余量 9999.0 < 10000.0/);
 memory.free=1500;gpu.used=8100;
 assert.match(sample(1).overload,/可用物理内存.*系统提交余量.*可用显存/);
 now+=4100;assert.equal(guard.freshSample(),null);assert.equal(guard.assess(c).severe,false);
 assert.equal(sample(1).severe,false)
});
test('diagnostics and chart preserve PID boundaries and unavailable readings',t=>{
 const dir=fixture(t),h=history(dir,'portable',1);
 const resource={at:Date.now(),memory:{commit:65000,limit:100000,free:7000,processes:{9:{commit:4567}}}};
 h.update({slots:[{pid:9}],sessions:[],resource});
 h.update({slots:[{pid:10}],sessions:[]});
 const [a,b]=h.commits();
 assert.equal(a.system,65000);assert.deepEqual(a.ue,{9:4567});assert.deepEqual(b.ue,{10:null});assert.equal(b.system,null);
 const rows=h.read(1).samples;
 assert.equal(rows[0].availableMiB,7000);assert.equal(rows[0].limitMiB,100000);
 assert.equal(rows[0].engines[0].privateMiB,4567);assert.equal(rows[1].sampledAt,null)
});
test('late exit updates the outcome, never replaces the overload or allows restart',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:100000});
 const dir=fixture(t),policy=recovery(dir),child=Object.assign(new EventEmitter(),{pid:123,exitCode:null,kill(){}});
 const guard={assess:()=>({severe:true,overload:'系统提交余量不足',memory:{free:6000,limit:100000,commit:95000,processes:{123:{commit:33000}}}}),exited(){}};
 const logs=[];
 const e=engine({cfg:config.defaults,paths:{data:dir,state:dir,exe:process.execPath},log:(c,l,m)=>logs.push(m),
  guard,recovery:policy,registered:()=>false,onLost(){},spawn:()=>child});
 e.start();t.mock.timers.tick(900);const initial=policy.status();
 assert.match(initial.trip,/严重过载：系统提交/);assert.ok(logs.some(m=>m.includes('33000 MiB')));
 const wait=assert.rejects(e.stop(),/超过 6 秒/);t.mock.timers.tick(6100);await wait;
 assert.equal(e.info()[0].pid,123);assert.equal(e.allocate(),null);assert.equal(policy.reason(),initial.trip);
 t.mock.timers.tick(8200);child.emit('exit',0);child.emit('close');
 const saved=recovery(dir).status();assert.equal(saved.trip,initial.trip);assert.equal(saved.time,initial.time);
 assert.equal(saved.lastExit.pid,123);assert.equal(saved.lastExit.elapsedMs,14300);assert.equal(saved.running,false);
 assert.equal(e.info().length,0);assert.throws(()=>e.start(),/严重过载/);await e.close()
});
