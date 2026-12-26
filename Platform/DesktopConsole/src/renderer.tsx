// Copyright Epic Games, Inc. All Rights Reserved.
import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {CircleAlert,Check,ChevronRight,CircleHelp,Cpu,FileClock,FolderKanban,LayoutDashboard,LoaderCircle,MonitorPlay,Network,RefreshCw,Server,Settings,ShieldCheck,SlidersHorizontal,UsersRound,X} from 'lucide-react';
import type {LucideIcon} from 'lucide-react';
import type {DesktopRoute,DesktopSettings,Installation,Snapshot} from './shared';
import {api,Button,Confirmation,ConsoleContext,Dialog,Dot,Empty,Hint,Tool,Task,now} from './ui';
import {Overview,Sessions} from './overview';
import {SettingsEditor} from './settings';
import {Logs,System} from './maintenance';
import './styles.css';
const menu:[DesktopRoute,string,LucideIcon][]=[
 ['overview','运行概览',LayoutDashboard],['sessions','会话管理',UsersRound],
 ['project','项目设置',FolderKanban],['network','网络与网关',Network],
 ['render','渲染与服务',SlidersHorizontal],['logs','诊断日志',FileClock],['system','安装与维护',Settings]
];
function Desktop(){
 const [route,setRoute]=useState<DesktopRoute>('overview'),[tab,setTab]=useState('');
 const [snapshot,setSnapshot]=useState<Snapshot>(),[settings,setSettings]=useState<DesktopSettings>();
 const [connection,setConnection]=useState(''),[busy,setBusy]=useState(''),[editing,setEditing]=useState(false);
 const [prompt,setPrompt]=useState<Confirmation|null>(null),[last,setLast]=useState('');
 const [toast,setToast]=useState<{error:boolean;message:string}|null>(null);
 const timer=useRef(0),requesting=useRef(false),lock=useRef(false),mounted=useRef(true),scroll=useRef<HTMLDivElement>(null);
 const loaded=useRef(''),previous=useRef<Snapshot|undefined>(undefined),urgent=useRef(false);
 function say(message:string,error=false){
  clearTimeout(timer.current);setToast({error,message});
  timer.current=window.setTimeout(()=>setToast(null),error?7600:3400)
 }
 async function refresh(config=false){
  if(requesting.current){urgent.current||=config;return}
  requesting.current=true;
  try{
   const v=await api.getStatus();
   if(!mounted.current)return;
   setSnapshot(v);setLast(now());previous.current=v;
   const key=v.server?v.server.pid+'@'+v.server.started:'';
   if(!key){loaded.current=''}
   else if(config||key!==loaded.current){
    const result=await api.getSettings();
    if(mounted.current){loaded.current=key;setSettings(result)}
   }
   setConnection('')
  }catch(err){if(mounted.current)setConnection((err as Error).message)}
  finally{requesting.current=false;if(urgent.current&&mounted.current){urgent.current=false;void refresh(true)}}
 }
 async function work<T,>(label:string,task:Task<T>,success?:string){
  if(lock.current){say('请等待当前操作完成。');return}
  lock.current=true;setBusy(label);setToast(null);
  try{
   const value=await task();
   if(success)say(success);
   return value
  }catch(err){say((err as Error).message,true)}
  finally{setBusy('');lock.current=false;void refresh(true)}
 }
 function go(r:DesktopRoute,t=''){
  const navigate=()=>{setRoute(r);setTab(t);setEditing(false);setToast(null);if(scroll.current)scroll.current.scrollTop=0};
  if(route===r&&!t)return;
  if(editing)setPrompt({title:'有尚未应用的设置',body:'离开后将放弃这次修改，当前运行配置保持不变。',accept:'放弃并离开',action:async()=>navigate()});
  else navigate()
 }
 useEffect(()=>{
  mounted.current=true;void refresh();
  const poll=window.setInterval(()=>void refresh(),1550);
  return()=>{mounted.current=false;clearInterval(poll);clearTimeout(timer.current)}
 },[]);
 if(!snapshot)return <main className="splash"><img src="icon.png"/><h2>渲染服务管理器</h2>
  {connection?<><p>{connection}</p><Button icon={RefreshCw} onClick={()=>refresh()}>重新检查</Button></>:<span><LoaderCircle className="spin"/>正在读取本机服务</span>}</main>;
 const {server,install}=snapshot;
 const title=menu.find(([r])=>r===route)![1];
 const config=['project','network','render'].includes(route);
 const initial=install.phase==='initializing';
 const unavailable=!server&&!initial;
 const shared={snapshot,server,settings,busy,go,tab,work,confirm:setPrompt,say,refresh,dirty:setEditing,editing};
 function render(){
  if(route==='system')return <System/>;
  if(!server)return <section className="card solo"><Empty icon={initial?LoaderCircle:Server} title={initial?'正在连接后台':'未连接到本机服务'} body={install.adminError||'请稍候。'}>
    {!initial&&<div className="actions">
     {install.installed?<Button tone="primary" onClick={()=>go('system')}>服务维护</Button>:<Button tone="primary" onClick={()=>work('启动宿主',api.startBackend)}>启动本机服务</Button>}
     <Button onClick={()=>refresh(true)}>重新检查</Button>
    </div>}
   </Empty></section>;
  if(config)return settings?<SettingsEditor key={route+tab} route={route as 'project'|'render'|'network'}/>:<Hint>正在读取配置。</Hint>;
  if(route==='logs')return <Logs/>;
  if(route==='sessions')return <Sessions/>;
  return <Overview/>
 }
 return <ConsoleContext.Provider value={shared}><main className="shell" data-route={route} data-phase={server?.phase||install.phase||'offline'}>
  <aside className="rail">
   <header className="brand"><img src="icon.png" alt=""/><div><strong>渲染服务管理器</strong><span>RENDER MANAGER</span></div></header>
   <nav>{menu.map(([id,label,Icon],i)=><React.Fragment key={id}>
    {[0,2,5].includes(i)&&<div className="groupLabel">{i===0?'运行':i===2?'配置':'维护'}</div>}
    <button data-route={id} aria-label={label} title={label} aria-current={route===id?'page':undefined} onClick={()=>go(id)}>
     <Icon/><span>{label}</span>
     {id==='sessions'&&!!server?.connections&&<b>{server.connections}</b>}
     {id==='logs'&&!!server?.faults.length&&<i/>}
    </button>
   </React.Fragment>)}</nav>
   <footer>
    <div className="railState"><i className={server?'good':initial?'wait':'fail'}/><span>{server?'已连接本机后台':initial?'正在连接':'后台未连接'}</span></div>
    <button title="查看版本与安装状态" onClick={()=>go('system')}><span>版本 {install.version}</span><ChevronRight/></button>
   </footer>
  </aside>
  <div className="workspace">
   <header className="head">
    <h1>{title}</h1>
    <div className="headRight">
     {server?.protection&&<button className="panic" onClick={async()=>{
      setPrompt(null);
      try{await api.protect('emergency');say('全部渲染已停止，重启后仍将保持暂停。')}
      catch(e){say((e as Error).message+' 可运行 Services 下的 RenderRescue 应急工具。',true)}
      finally{void refresh(true)}
     }}>紧急停止全部渲染</button>}
     <button className="scope" onClick={()=>go('system')} title="打开安装与维护">
      {install.installed?<ShieldCheck/>:<MonitorPlay/>}{install.installed?'Windows 服务':'便携运行'}<ChevronRight/>
     </button>
     <i/><span className="last">{connection?'同步中断':last+' 更新'}</span>
     <Tool label="刷新状态" icon={RefreshCw} onClick={()=>work('刷新',()=>refresh(true),'已更新状态')}/>
     <Tool label="使用帮助" icon={CircleHelp} onClick={()=>work('打开帮助',()=>api.folder('manual'))}/>
    </div>
   </header>
   {busy&&<div className="busylane" aria-live="polite"><LoaderCircle className="spin"/><span>{busy}</span><span>{install.message}</span></div>}
   <div className="scroll" ref={scroll}>
    <div className={'content '+route}>
     {connection&&<Hint level="warning">{connection}</Hint>}
     {render()}
    </div>
   </div>
  </div>
  {toast&&<div className={'toast '+(toast.error?'failure':'')} role="status">
    {toast.error?<CircleAlert/>:<Check/>}<span>{toast.message}</span><Tool icon={X} label="关闭提示" onClick={()=>setToast(null)}/>
  </div>}
  {prompt&&<Dialog prompt={prompt} close={()=>setPrompt(null)}/>}
 </main></ConsoleContext.Provider>
}
createRoot(document.getElementById('root')!).render(<Desktop/>);
