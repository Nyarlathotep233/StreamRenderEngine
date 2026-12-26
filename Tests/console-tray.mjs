// node --experimental-strip-types --test Tests/console-tray.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trayView} from '../Platform/DesktopConsole/src/tray-state.ts';

const install={installed:false};
const protection={level:'正常',reason:'',first:'',paused:false,owner:true,trip:'',autoStart:false,autoRecover:true,waiting:0,safe:1,additional:0};
function snapshot(changes={},guard={}){
 return {install,server:{phase:'stopped',expected:false,op:'',online:0,connections:0,slots:[],faults:[],
  project:{name:'测试'},component:{page:true,signal:true,renderer:false},render:{capacity:4,policy:'shared',instances:1},
  edge:{phase:'unused'},protection:{...protection,...guard},...changes}}
}
test('sleep keeps the host online and supports a persistent stop, not a second start',()=>{
 const state={phase:'sleeping',expected:true};
 const view=trayView(snapshot(state));
 assert.match(view.render,/休眠/);assert.match(view.notice,/自动唤醒/);
 assert.deepEqual(view.actions,['stop','quitPortable']);
 assert.equal(trayView(snapshot(state,{paused:true})).badge,'paused');
 assert.equal(trayView(snapshot(state,{trip:'GPU'})).badge,'fault')
});
test('portable online is distinct from a stopped renderer, a paused renderer, and host exit',()=>{
 const idle=trayView(snapshot());assert.equal(idle.badge,'idle');assert.match(idle.host,/已连接/);
 assert.deepEqual(idle.actions,['start','quitPortable']);
 const paused=trayView(snapshot({}, {paused:true}));assert.equal(paused.badge,'paused');
 assert.deepEqual(paused.actions,['resume','quitPortable']);assert.match(paused.notice,/重启/);
 const exited=trayView({install:{...install,phase:'stopped'}});
 assert.equal(exited.badge,'offline');assert.match(exited.host,/已退出/);assert.deepEqual(exited.actions,[])
});
test('initialization, disconnect, and unresponsive running service never claim render success or stop',()=>{
 assert.equal(trayView().badge,'busy');
 assert.equal(trayView({install:{...install,phase:'initializing'}}).badge,'busy');
 const unknown=trayView({install:{...install,phase:'offline',adminError:'超时'}});
 assert.match(unknown.render,/未知/);assert.equal(unknown.notice,'超时');assert.equal(unknown.summary,'');
 const unreachable=trayView({install:{installed:true,status:'Running',adminError:'无响应'}});
 assert.equal(unreachable.badge,'fault');assert.match(unreachable.host,/运行中/);assert.match(unreachable.render,/未连接/);
 assert.equal(trayView(undefined,'状态查询失败').badge,'fault');
 assert.match(trayView({install:{installed:true,status:'Stopped'}}).host,/已停止/)
});
test('waiting for capacity, loading, ready, streaming and draining are separate',()=>{
 const slot={index:1,phase:'waiting',detail:'等待显存',pid:null};
 const state={expected:true,phase:'waiting',slots:[slot]};
 const waiting=trayView(snapshot(state,{waiting:1}));assert.match(waiting.notice,/显存/);assert.match(waiting.summary,/实例 0 .*等待 1/);
 slot.pid=42;assert.equal(trayView(snapshot(state)).badge,'busy');
 slot.phase='ready';slot.registered=true;state.phase='ready';assert.equal(trayView(snapshot(state)).badge,'ready');
 const streaming=trayView(snapshot({...state,phase:'streaming',online:2,connections:3}));
 assert.match(streaming.summary,/实例 1 .*观看 2/);assert.equal(streaming.badge,'live');
 assert.deepEqual(streaming.actions,['stop','quitPortable']);
 slot.phase='stopping';assert.match(trayView(snapshot(state)).render,/停止/)
});
test('faults, recovery, ownership and admission warnings remain visible',()=>{
 const trip=trayView(snapshot({},{trip:'连续启动失败'}));assert.equal(trip.badge,'fault');assert.match(trip.notice,/启动失败/);
 assert.ok(!trip.actions.includes('start'));
 const late=trayView(snapshot({},{trip:'系统提交余量不足',lastExit:{pid:123,elapsedMs:14300}}));
 assert.match(late.notice,/系统提交/);assert.ok(late.details.some(v=>v.includes('PID 123 已退出，耗时 14.3 秒')));
 const locked=trayView(snapshot({},{owner:false,reason:'其他宿主'}));assert.match(locked.render,/渲染锁/);
 const waiting=trayView(snapshot({phase:'fault',expected:true,slots:[{index:2,phase:'fault',retry:123,detail:'异常退出'}]}));
 assert.match(waiting.render,/重试/);assert.match(waiting.notice,/异常退出/);
 assert.equal(trayView(snapshot({phase:'fault',faults:['操作失败']})).badge,'fault');
 assert.equal(trayView(snapshot({phase:'ready'},{level:'严重过载'})).badge,'fault');
 assert.equal(trayView(snapshot({},{first:'显存不足'})).badge,'warning');
 assert.equal(trayView(snapshot({phase:'ready'},{level:'资源紧张',reason:'等待稳定'})).badge,'warning')
});
test('stop stays accessible while applying; installed service never receives portable quit',()=>{
 const src=snapshot({phase:'applying',op:'正在应用设置'});src.install={installed:true,status:'Running'};
 const view=trayView(src);assert.match(view.render,/应用/);assert.deepEqual(view.actions,['stop','stopService'])
});
