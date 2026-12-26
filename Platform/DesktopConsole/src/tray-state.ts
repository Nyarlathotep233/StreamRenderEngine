import type {Snapshot} from './shared';

export type Badge='offline'|'idle'|'busy'|'ready'|'live'|'paused'|'warning'|'fault';
export type TrayAction='start'|'resume'|'stop'|'quitPortable'|'stopService';
export type TrayView={
 badge:Badge;host:string;render:string;summary:string;notice:string;details:string[];actions:TrayAction[]
};
const phases={initializing:'正在初始化',waiting:'正在加载场景',applying:'正在应用设置',streaming:'正在出流',
 ready:'渲染就绪',sleeping:'渲染已休眠',stopped:'渲染已停止',offline:'渲染状态未知',fault:'渲染故障'};
const services:Record<string,string>={Running:'运行中',Stopped:'已停止',StartPending:'启动中',StopPending:'停止中',
 Paused:'已暂停',PausePending:'暂停中',ContinuePending:'恢复中'};
const on=(v:boolean)=>v?'开':'关';

export function trayView(snapshot?:Snapshot,error=''):TrayView{
 const inst=snapshot?.install,s=snapshot?.server;
 const scope=inst?.installed?'Windows 服务':'便携后台';
 const actions:TrayAction[]=[];
 if(!inst||!s){
  const starting=(!inst&&!error)||inst?.phase==='initializing'||inst?.status==='StartPending'||!!inst?.message;
  const exited=inst?.phase==='stopped'||inst?.installed&&inst.status==='Stopped';
  const service=inst?.installed&&services[inst.status];
  const host=!inst?(error?'后台状态未知':'正在连接后台'):scope+' · '+(service||(exited?'已退出':starting?'正在启动':'未连接'));
  const notice=error||inst?.message||(!exited&&inst?.adminError)||'';
  return {host,badge:starting?'busy':error||inst?.status==='Running'?'fault':'offline',
   render:exited?'管理后台已停止':starting?'等待后台就绪':'管理接口未连接 · 渲染未知',summary:'',notice,details:[],actions}
 }
 const p=s.protection,slots=s.slots;
 const count=slots.filter(x=>x.pid).length;
 const failed=slots.find(x=>x.phase==='fault'),waiting=slots.find(x=>x.phase==='waiting');
 const stopping=slots.some(x=>x.phase==='stopping');
 const running=s.expected||!!slots.length||s.component.renderer;
 const blocked=p?.trip||p?.owner===false;
 const severe=p?.level==='严重过载';
 const summary='实例 '+count+' / '+(s.render.policy==='shared'?1:s.render.instances)+'　观看 '+s.online+' / '+s.render.capacity+
  (p?'　等待 '+p.waiting:'');
 const host=scope+' · 已连接';
 let render=phases[s.phase],badge:Badge='idle',notice=inst.message||s.op||'';
 if(s.phase==='streaming')badge='live';
 else if(s.phase==='ready')badge='ready';
 else if(s.phase==='fault'||s.phase==='offline')badge='fault';
 else if(s.phase==='sleeping')notice=p?.first||'访问看板时自动唤醒';
 else if(s.phase!=='stopped')badge='busy';
 if(s.phase==='waiting'&&!slots.length)render='等待用户接入';
 if(stopping){badge='busy';render='正在停止渲染'}
 if(waiting&&!waiting.pid){badge='warning';render='等待启动条件';notice=waiting.detail}
 if(failed){badge='fault';render=failed.retry?'实例故障 · 等待重试':'实例故障';notice=failed.detail}
 if(s.op||inst.message){badge='busy';render=inst.message||s.op;notice=''}
 if(p?.paused){badge='paused';render=count||stopping?'正在停止 · 已暂停自动拉起':'渲染已暂停';notice='重启后仍保持暂停'}
 if(s.phase==='fault'&&!failed){badge='fault';render=phases.fault;notice=s.faults.find(x=>x!==p?.reason)||notice}
 if(blocked||severe){
  badge='fault';render=severe?'严重过载':p?.trip?'已触发故障保护':'未取得渲染锁';
  notice=p?.trip||p?.reason||''
 }
 const issues=s.faults.filter(x=>x!==p?.reason&&x!==p?.trip);
 const caution=issues[0]||p?.first||(['invalid','retry'].includes(s.edge.phase)&&s.edge.hint)||(p?.level==='资源紧张'?p.reason:'');
 if(caution&&!notice)notice=caution;
 if(caution&&['idle','ready','live'].includes(badge))badge='warning';
 const details=[s.project.name+' · '+(s.render.policy==='shared'?'共享视角':'独享视角'),
  '网页入口'+(s.component.page?'正常':'未就绪')+' · 信令'+(s.component.signal?'正常':'未就绪'),
  '已连接 '+s.connections+' 人 · 正在观看 '+s.online+' 人'];
 if(p){
  details.push('自动渲染 '+on(p.autoStart)+' · 自动恢复 '+on(p.autoRecover),
   '安全容量 '+p.safe+' · 可新增 '+p.additional,p.level,p.reason,p.first);
  if(p.sleepAt)details.push('无人使用将于 '+new Date(p.sleepAt).toLocaleTimeString('zh-CN')+' 休眠');
  if(p.last)details.push('最近异常：'+p.last);
  if(p.lastExit)details.push('PID '+p.lastExit.pid+' 已退出，耗时 '+(p.lastExit.elapsedMs/1000).toFixed(1)+' 秒')
 }
 if(s.gpu)details.push('GPU '+(s.gpu.load==null?'未知':s.gpu.load+'%')+' · 可用显存 '+(p?.free==null?'未知':p.free+' MiB'));
 if(s.edge.phase!=='unused')details.push('公网网关：'+(s.edge.phase==='online'?'在线':s.edge.hint||s.edge.phase));
 if(s.op)details.push(s.op);
 for(const slot of slots){
  const state=slot.phase==='ready'?(slot.registered?'渲染就绪':'信令断开'):slot.detail;
  details.push('实例 '+slot.index+(slot.pid?' · PID '+slot.pid:'')+' · '+state)
 }
 details.push(...issues);
 if((p?.paused||p?.trip)&&!count&&p.owner)actions.push('resume');
 else if(!running&&!blocked&&!p?.paused&&!s.op)actions.push('start');
 if(running||s.op)actions.push('stop');
 actions.push(inst.installed?'stopService':'quitPortable');
 return {host,render,badge,summary,notice,details:[...new Set(details.filter(Boolean))],actions}
}
