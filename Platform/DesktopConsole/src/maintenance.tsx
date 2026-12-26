import React,{useEffect,useMemo,useState} from 'react';
import {AlertTriangle,ArrowUpCircle,ArrowUpRight,BookOpen,CheckCircle2,CircleStop,Clock,Copy,Download,FileCheck2,FileClock,FolderOpen,HardDrive,History,Info,LogOut,PackageCheck,Play,Power,RefreshCw,RotateCw,Search,ShieldCheck,Trash2,Wrench,X} from 'lucide-react';
import type {Action,DesktopRoute,Entry} from './shared';
import {api,Button,Dot,Empty,Hint,ListRow,Panel,RouteLink,Select,Tool,now,useConsole,useCopy} from './ui';
import {Chain} from './overview';
import {describePortError} from './errors';

const names:Record<string,string>={service:'后台服务',web:'网页入口',signal:'信令',renderer:'渲染实例',media:'媒体传输',session:'用户会话',admin:'管理接口',config:'配置',tunnel:'公网网关',host:'宿主',maintenance:'安装维护'};
const levels:Record<string,string>={warn:'警告',error:'错误',info:'信息'};
function guidance(text:string):[string,DesktopRoute,string]{
 if(/拒绝监听/.test(text))return ['在 PowerShell 运行 netsh interface ipv4 show excludedportrange protocol=tcp，核对端口是否落在排除范围内。','network','basic'];
 if(/网关|配对|隧道/.test(text))return ['核对证书域名、邀请时效与 Linux 端状态。内网可继续运行。','network','gateway'];
 if(/证书|监听|网卡|端口/.test(text))return ['检查监听网卡与占用进程，更新证书或改用可用端口。','network',/媒体|推流|管理|播放器/.test(text)?'advanced':'basic'];
 if(/解码|UDP|WebRTC|VLAN/.test(text))return ['检查访客 Wi-Fi、网段隔离和 UDP 双向策略，必要时指定现场中继。','network','ports'];
 if(/目录|程序|路径|文件|项目/.test(text))return ['检查程序、网页入口和服务账户文件权限。','project',''];
 return ['检查 GPU、驱动、显存余量与硬件编码支持，必要时降低输出规格后重试。','render','engine']
}
export function Logs(){
 const {server,work,say}=useConsole(),s=server!,copy=useCopy();
 const [rows,setRows]=useState<Entry[]>([]),[comp,setComp]=useState('all'),[level,setLevel]=useState('all'),[time,setTime]=useState('all'),[search,setSearch]=useState('');
 const [error,setError]=useState('');
 async function read(){
  try{const values=await api.getLogs();setRows(values.reverse());setError('')}catch(e){setError((e as Error).message)}
 }
 useEffect(()=>{void read();const timer=setInterval(()=>void read(),5200);return()=>clearInterval(timer)},[]);
 const filtered=useMemo(()=>rows.filter(v=>(comp==='all'||v.component===comp)&&(level==='all'||level===v.level)&&
   (time==='all'||Date.parse(v.time)>Date.now()-Number(time)*60000)&&v.detail.toLowerCase().includes(search.trim().toLowerCase())),[rows,search,time,level,comp]);
 const issues=[...s.faults.map(describePortError),...(['retry','invalid'].includes(s.edge.phase)?[s.edge.hint]:[])];
 const outline=[s.project.name+' · 服务 '+s.version,'在线 '+s.online+' / '+s.capacity,...issues,...rows.filter(x=>x.level!=='info').slice(0,7).map(x=>now(x.time)+' '+(names[x.component]||x.component)+' '+x.detail)].join('\n');
 return <>
  <Panel cls="logChecks" title="连接与解码" action={<div className="actions">
    <Button icon={Copy} tone="quiet" onClick={()=>copy(outline,'已复制故障摘要')}>复制摘要</Button>
    <Button icon={Download} tone="primary" data-op="diagnostics" onClick={()=>work('导出诊断',async()=>{const v=await api.collectDiagnostics();if(v)say('诊断已保存到 '+v)})}>导出诊断包</Button></div>}>
   <Chain s={s}/>
   {issues.map((msg,i)=>{
    const [advice,r,t]=guidance(msg);
    return <Hint key={i} level="warning" action={<RouteLink to={r} sub={t}>修复设置</RouteLink>}><b>{msg}</b><p>{advice}</p></Hint>
   })}
   {!issues.length&&!s.online&&<p>浏览器接入后才会产生协商与解码数据。页面可打开但没有视频时，请检查媒体端口与网段隔离。</p>}
  </Panel>
  <Panel cls="logTable" title="事件日志" sub={'符合条件 '+filtered.length+' 条 · 加载最近 1,000 条'} action={<div className="actions">
    <Button tone="quiet" icon={FolderOpen} onClick={()=>work('打开目录',()=>api.folder('logs'))}>日志目录</Button>
    <Tool label="刷新日志" icon={RefreshCw} onClick={()=>read()}/>
   </div>}>
   <div className="filters">
    <Select name="日志时间" value={time} options={{all:'全部时间',15:'15 分钟内',60:'1 小时内',1440:'最近 24 小时'}} change={setTime}/>
    <Select name="日志组件" value={comp} options={{all:'全部组件',...names}} change={setComp}/>
    <Select name="日志级别" value={level} options={{all:'全部级别',...levels}} change={setLevel}/>
    <span className="search"><Search/><input type="search" aria-label="搜索日志" placeholder="搜索事件内容" value={search} onChange={e=>setSearch(e.target.value)}/></span>
   </div>
   {!!error&&<Hint level="warning">{error}</Hint>}
   {!filtered.length?<Empty icon={FileClock} title="没有匹配的记录" body="请尝试扩大时间范围或清除筛选。"/>:
   <div className="tableWrap"><table><thead><tr>{['时间','组件','级别','事件'].map(t=><th key={t}>{t}</th>)}</tr></thead>
    <tbody>{filtered.map((v,i)=>{const date=new Date(v.time);return <tr key={v.time+i}><td className="mono time">{String(date.getMonth()+1).padStart(2,'0')}-{String(date.getDate()).padStart(2,'0')} {now(v.time)}</td>
     <td>{names[v.component]||v.component}</td><td><span className={'level '+v.level}>{levels[v.level]||v.level}</span></td><td>{v.detail}</td></tr>})}</tbody></table></div>}
  </Panel>
 </>
}
const actions:Record<Action,[string,string,typeof Play]>={
 automatic:['开机启动后台','Windows 将在登录前启动管理后台。是否自动渲染由渲染设置和暂停状态决定。',Power],
 manual:['改为手动启动后台','仅改变下次开机的行为，不会停止当前后台或渲染。',Power],
 install:['安装常驻服务','将校验并复制程序到系统程序目录，创建独立服务账户、开机自动启动和恢复策略。便携宿主会退出。首次安装采用随包项目，已有便携设置可先导出再导入。',ShieldCheck],
 upgrade:['离线升级','请选择解压后的 Windows 运行目录。将校验新版本、停止现有服务并保留数据区。启动失败时尝试恢复原程序。',ArrowUpCircle],
 rollback:['回退程序版本','将切换至上一次的程序文件，保留当前数据区。若需回退运行参数，请在设置页另行恢复。',History],
 start:['启动 Windows 服务','重新启动常驻后台，按生效配置决定是否启动渲染。',Play],
 stop:['停止 Windows 服务','将关闭看板入口、所有会话、渲染及管理进程，保留设置和开机自动启动策略。',CircleStop],
 restart:['重启 Windows 服务','将重建所有组件并中断正在使用的会话。',RotateCw],
 repair:['检查并修复','校验已安装文件，恢复目录授权和服务注册，保留原启动方式。将重启服务。',Wrench],
 uninstall:['卸载后台服务','将停止并移除 Windows 服务和开始菜单入口。程序版本、项目、日志及敏感配置仍保留在本机，请按部署手册处理。',Trash2],
 check:['校验程序文件','核对当前打开目录下的运行文件与 SHA-256 清单。',FileCheck2]
};
export function System(){
 const {snapshot,server:s,busy,work,confirm,say,refresh}=useConsole(),info=snapshot.install;
 function run(op:Action){
  const [title,body]=actions[op];
  const task=async()=>{
   let source='';
   if(op==='upgrade'){source=await api.choose('upgrade');if(!source)return}
   const ans=await api.runMaintenance(op,source);await refresh(true);say(ans)
  };
  if(op==='check'){void work(title,task);return}
  confirm({title,body:<><p>{body}</p><Hint level={s?.connections?'warning':''}>此操作需要管理员授权。{s?.connections?'有 '+s.connections+' 个连接可能中断。':''}不会自动登录 Windows 或修改防火墙。</Hint></>,accept:title,action:task,danger:['stop','uninstall','rollback'].includes(op)})
 }
 function control(op:Action,tone=''){
  const [label,,Icon]=actions[op];
  return <Button key={op} data-maintenance={op} tone={tone} icon={Icon} disabled={!!busy} onClick={()=>run(op)}>{label}</Button>
 }
 function folder(key:'root'|'home'|'manual'){void work('打开本地位置',()=>api.folder(key))}
 const installed=info.installed,ok=installed&&info.status==='Running';
 return <>
  <Panel title="后台托管" sub={installed?'由 Windows 服务控制管理器启动，后台生命周期与管理面板分离。':'便携宿主在当前登录会话内运行。正式部署请安装常驻服务。'} action={<Dot tone={ok?'success':installed?'warning':'blue'}>{ok?'服务运行中':installed?'服务已登记':'便携运行'}</Dot>}>
   <dl>
    <ListRow label="服务名称" value="StreamRenderEngine" mono/>
    <ListRow label="启动方式" value={installed?(info.automatic?'Windows 开机启动':'手动启动')+' · 独立服务账户':'当前用户 · 关闭面板后继续运行'}/>
    <ListRow label="打开的版本" value={info.version}/>
    <ListRow label="当前程序目录" mono value={info.current||info.localRoot} open={()=>folder('root')}/>
    <ListRow label="当前数据区" mono value={installed?info.home:info.portableHome} open={()=>folder('home')}/>
   </dl>
   <div className="actions wrap">
    {installed?<>{control(ok?'restart':'start','primary')}{ok&&control('stop')}{control(info.automatic?'manual':'automatic')}{control('repair')}</>:control('install','primary')}
    {!installed&&s&&<Button data-op="quit-host" icon={Power} onClick={()=>confirm({title:'退出便携后台？',body:'看板、信令、渲染和所有会话将关闭。管理器仍保留，您可以随时再次启动。',accept:'退出便携后台',danger:true,action:async()=>{await api.shutdownPortable();say('便携后台已关闭。')}})}>退出便携后台</Button>}
    <Button icon={BookOpen} tone="quiet" onClick={()=>folder('manual')}>部署指引</Button>
   </div>
   <Hint>无人值守需安装常驻服务并启用后台自动渲染。请在目标服务器上验证未登录开机出流、RDP 断开连续性和硬件编码。</Hint>
  </Panel>
  <Panel title="版本与文件" sub="请先核对交付包来源及外部哈希。升级时可选用本地离线目录。">
   <div className="actions wrap">
    {control('check')}{installed&&control('upgrade')}{installed&&info.hasPrevious&&control('rollback')}
    {installed&&control('uninstall','linkDanger')}
   </div>
   <p className="note">程序回退与配置恢复分别管理。卸载前请保管需要的配置和受保护数据，并撤销不再使用的网关配对。</p>
  </Panel>
 </>
}
