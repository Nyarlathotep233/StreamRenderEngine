import {dialog,Menu,nativeImage,Tray,type MenuItemConstructorOptions} from 'electron';
import path from 'node:path';
import type {Snapshot} from './shared';
import {trayView,type Badge,type TrayAction} from './tray-state';
import {describePortError} from './errors';

const marks:Record<Badge,[number,string]>={
 idle:[0x2463d8,'00000 00000 11111 00000 00000'],
 busy:[0x087fba,'00000 00000 10101 00000 00000'],
 ready:[0x008b77,'00000 00001 10010 01100 00000'],
 live:[0x008744,'01000 01110 01111 01110 01000'],
 paused:[0xc27400,'11011 11011 11011 11011 11011'],
 warning:[0xde5a13,'00100 00100 00100 00000 00100'],
 fault:[0xcc263b,'10001 01010 00100 01010 10001'],
 offline:[0x596478,'11111 10001 10001 10001 11111']
};
// Preserve the product mark. Native Windows bitmaps use BGRA; draw only the opaque badge.
function statusIcon(badge:Badge){
 const [color,shape]=marks[badge],rows=shape.split(' ');
 const size=64,image=nativeImage.createFromPath(path.join(__dirname,'renderer','icon.png')).resize({width:size,height:size});
 const data=image.toBitmap();
 for(let y=24;y<size;y++)for(let x=24;x<size;x++){
  const r=Math.hypot(x-43.5,y-43.5);
  if(r>20)continue;
  const mark=rows[Math.floor((y-34)/4)]?.[Math.floor((x-34)/4)]==='1';
  data.writeUInt32LE(r>17||mark?0xffffffff:0xff000000+color,4*(y*size+x))
 }
 return nativeImage.createFromBitmap(data,{width:size,height:size}).resize({width:32,height:32,quality:'best'})
}
const commands:Record<TrayAction,[string,string]>={
 start:['启动渲染','将按当前项目和资源保护策略启动渲染。'],
 resume:['解除暂停与保护','请先核实故障原因。解除后不会立即启动渲染，重启后台时按自动渲染设置执行。'],
 stop:['停止渲染并保持暂停','将结束全部渲染和会话，重启后仍保持暂停。管理后台继续运行。'],
 quitPortable:['退出便携后台','将停止渲染、看板、信令和所有会话。管理器与托盘仍保留。'],
 stopService:['停止 Windows 服务','将停止后台服务、渲染、看板和所有会话，不改变服务启动方式。']
};
type Hooks={
 read:()=>Promise<Snapshot>;open:()=>void;quit:()=>void;
 execute:(op:TrayAction,snapshot:Snapshot)=>Promise<void>;explain:(err:unknown)=>string
};
const short=(s:string,n=60)=>s.replace(/[\r\n\t]+/g,' ').slice(0,n)+(s.length>n?'…':'');
const line=(label:string):MenuItemConstructorOptions=>({label:short(label).replaceAll('&','&&'),enabled:false});

export function createTray(hooks:Hooks){
 let view=trayView(),sample:Snapshot|undefined,last=0,sequence=0,disposed=false;
 const tray=new Tray(statusIcon(view.badge));
 let tooltip='';
 const pending=new Set<TrayAction>();
 let polling=false;
 function show(snapshot?:Snapshot,message=''){
  if(disposed)return;
  last=Date.now();sample=snapshot;
  const next=trayView(snapshot,message);
  if(next.badge!==view.badge)tray.setImage(statusIcon(next.badge));
  view=next;
  const tip=['渲染服务管理器 · '+view.host,view.render,view.summary,describePortError(view.notice)].filter(Boolean).join('\n').slice(0,124);
  if(tip!==tooltip){tray.setToolTip(tip);tooltip=tip}
 }
 async function refresh(){
  if(disposed||polling)return;
  polling=true;
  const id=++sequence;
  try{
   const s=await hooks.read();
   if(sequence===id)show(s)
  }catch(e){if(sequence===id)show(undefined,hooks.explain(e))}
  finally{polling=false}
 }
 async function perform(op:TrayAction,source:Snapshot){
  if(pending.has(op))return;
  pending.add(op);
  const [name,detail]=commands[op];
  try{
   const cause=op==='resume'?source.server?.protection?.trip:'';
   const result=await dialog.showMessageBox({type:'warning',title:'渲染服务管理器',message:name+'？',detail:cause?describePortError(cause)+'\n'+detail:detail,
    buttons:[name,'取消'],defaultId:1,cancelId:1,noLink:true});
   if(result.response===0)await hooks.execute(op,source)
  }catch(e){dialog.showErrorBox(name+'失败',hooks.explain(e))}
  finally{pending.delete(op);void refresh()}
 }
 function menu(){
  const {host,render,summary,notice,details,actions}=view,source=sample;
  const rows:MenuItemConstructorOptions[]=[{...line(host+'　·　'+render),icon:statusIcon(view.badge).resize({width:16,height:16}),enabled:true,click:hooks.open}];
  if(summary)rows.push(line(summary));
  if(notice)rows.push(line(describePortError(notice)));
  if(details.length)rows.push({label:'运行详情',submenu:details.map(x=>line(describePortError(x)))});
  rows.push({type:'separator'},{label:'打开渲染服务管理器',click:hooks.open});
  if(source)for(const op of actions){
   const name=commands[op][0];
   rows.push({label:name+'…',enabled:!pending.has(op),click:()=>void perform(op,source)})
  }
  rows.push({type:'separator'},{label:'退出管理器与托盘（不停止后台）',click:hooks.quit});
  tray.popUpContextMenu(Menu.buildFromTemplate(rows))
 }
 tray.on('double-click',hooks.open);
 tray.on('right-click',menu);
 show();
 // Foreground snapshots already come from the dashboard. Keep watching when its window closes.
 const timer=setInterval(()=>{if(Date.now()-last>=1900)void refresh()},2000);
 void refresh();
 return {
  update(snapshot:Snapshot){sequence++;show(snapshot)},
  close(){disposed=true;clearInterval(timer);tray.destroy()}
 }
}
