import React,{createContext,useContext,useEffect,useRef} from 'react';
import {AlertTriangle,Check,ChevronRight,ChevronDown,LoaderCircle,X,Info,FolderOpen} from 'lucide-react';
import type {LucideIcon} from 'lucide-react';
import type {BackendState,DesktopRoute,DesktopSettings,Snapshot} from './shared';
export type Task<T=unknown>=()=>Promise<T>;
export type Confirmation={title:string;body:React.ReactNode;accept:string;danger?:boolean;action:Task};
type Context={
 snapshot:Snapshot;server?:BackendState;settings?:DesktopSettings;busy:string;
 go:(r:DesktopRoute,tab?:string)=>void;tab:string;
 work:<T>(label:string,fn:Task<T>,success?:string)=>Promise<T|undefined>;
 confirm:(c:Confirmation)=>void;
 say:(msg:string,err?:boolean)=>void;
 refresh:(config?:boolean)=>Promise<void>;dirty:(yes:boolean)=>void;editing:boolean;
};
export const ConsoleContext=createContext<Context>(null!);
export const useConsole=()=>useContext(ConsoleContext);
export const api=window.pixelStreamingDesktop;
export const now=(ts?:number|string)=>{const t=ts?new Date(ts):new Date();return t.toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'})};
export const elapsed=(time?:number)=>{if(!time)return '—';let n=Math.max(0,Math.trunc((Date.now()-time)/1000));return n<60?n+' 秒':n<3600?Math.trunc(n/60)+' 分钟':n<86400?Math.trunc(n/3600)+' 小时 '+Math.trunc(n%3600/60)+' 分':Math.trunc(n/86400)+' 天 '+Math.trunc(n%86400/3600)+' 小时'};
export const number=(n?:number|null,d=0)=>Number.isFinite(n)?(n as number).toLocaleString('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
export const mb=(n?:number|null)=>n==null?'—':number(n/1000,2);
export const statusLabel={initializing:'正在初始化',waiting:'加载渲染',applying:'正在应用',streaming:'正在出流',ready:'渲染就绪',sleeping:'已休眠',stopped:'渲染已停止',offline:'未连接',fault:'需要处理'};
export const gateLabel:Record<string,string>={unused:'未配置',online:'隧道在线',connecting:'连接中',retry:'等待重试',waiting:'等待服务',invalid:'需重新配对'};
export const phaseStyle=(p?:string)=>p==='streaming'||p==='ready'||p==='online'?'success':p==='fault'||p==='retry'||p==='invalid'?'warning':p==='stopped'||p==='unused'||p==='offline'?'muted':'blue';
export function Button({icon:Icon,tone='',wide=false,spin=false,children,className='',...attrs}:React.ButtonHTMLAttributes<HTMLButtonElement>&{icon?:LucideIcon;tone?:string;wide?:boolean;spin?:boolean}){
 return <button type="button" className={['btn',tone,wide?'stretch':'',className].join(' ')} {...attrs}>{spin?<LoaderCircle className="spin"/>:Icon?<Icon/>:null}{children}</button>
}
export function Tool({icon,label,...attrs}:{icon:LucideIcon;label:string}&React.ButtonHTMLAttributes<HTMLButtonElement>){
 return <Button icon={icon} title={label} aria-label={label} tone="tool" {...attrs}/>
}
export function Dot({tone='',children}:{tone?:string;children:React.ReactNode}){return <span className={'status '+tone}><i/>{children}</span>}
export function Panel({title,sub,action,children,cls=''}:{title?:React.ReactNode;sub?:React.ReactNode;action?:React.ReactNode;children:React.ReactNode;cls?:string}){
 return <section className={'card '+cls}>
  {(title||action)&&<div className="cardTitle"><div><h3>{title}</h3>{sub&&<p>{sub}</p>}</div>{action}</div>}
  {children}
 </section>
}
export function Hint({children,level='',action}:{children:React.ReactNode;level?:string;action?:React.ReactNode}){
 const Icon=level==='warning'?AlertTriangle:level==='success'?Check:Info;
 return <div className={'hint '+level}><Icon/><div>{children}</div>{action}</div>
}
export function PageControl({value,options,change}:{value:string;options:Record<string,string>;change:(v:string)=>void}){
 return <div className="pageTabs">{Object.entries(options).map(([k,label])=><button key={k} type="button" data-subpage={k} aria-pressed={value===k} onClick={()=>change(k)}>{label}</button>)}</div>
}
export function Empty({icon:Icon,title,body,children}:{icon:LucideIcon;title:string;body:string;children?:React.ReactNode}){
 return <div className="empty"><span><Icon/></span><h3>{title}</h3><p>{body}</p>{children}</div>
}
export function Dialog({prompt,close}:{prompt:Confirmation;close:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 const {work}=useConsole();
 useEffect(()=>{const node=ref.current!;node.showModal();return()=>node.close()},[]);
 return <dialog ref={ref} className="dialog" aria-labelledby="dialog-title" onCancel={close}>
  <div className="row"><h2 id="dialog-title">{prompt.title}</h2><Tool icon={X} label="关闭" onClick={close}/></div>
  <div className="dialogBody">{prompt.body}</div>
  <div className="actions"><Button onClick={close}>取消</Button><Button data-op="confirm" tone={prompt.danger?'danger':'primary'} onClick={()=>{close();void work(prompt.accept,prompt.action)}}>{prompt.accept}</Button></div>
 </dialog>
}
export function ListRow({label,value,mono,open}:{label:string;value:React.ReactNode;mono?:boolean;open?:()=>void}){
 return <div className="infoRow"><dt>{label}</dt><dd className={mono?'mono':''} title={typeof value==='string'?value:undefined}>{value}</dd>{open&&<Tool label={'打开'+label} icon={FolderOpen} onClick={open}/>}</div>
}
export function Select({name,value,options,change,disabled}:{name:string;value:string;options:Record<string,string>;change:(v:string)=>void;disabled?:boolean}){
 return <span className="select"><select aria-label={name} disabled={disabled} value={value} onChange={e=>change(e.target.value)}>{Object.entries(options).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select><ChevronDown/></span>
}
export function RouteLink({to,sub,children}:{to:DesktopRoute;sub?:string;children:React.ReactNode}){
 const {go}=useConsole();return <button className="inlineLink" onClick={()=>go(to,sub)}>{children}<ChevronRight/></button>
}
export function useCopy(){
 const {say}=useConsole();
 return (text:string,label='已复制')=>api.copy(text).then(()=>say(label)).catch(e=>say(e.message,true))
}
