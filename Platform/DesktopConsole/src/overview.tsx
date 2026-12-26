import React,{useEffect,useState} from 'react';
import {Activity,ArrowUpRight,Box,ChartNoAxesColumn,Check,ChevronRight,CircleStop,Clock,Cloud,Copy,Cpu,ExternalLink,Globe2,Layers,LayoutDashboard,Monitor,MonitorPlay,Network,Play,Radio,RotateCw,Scan,Server,SlidersHorizontal,Unplug,UsersRound,Video,Wifi,Zap} from 'lucide-react';
import {api,Button,Dot,Empty,Hint,Panel,RouteLink,Tool,elapsed,gateLabel,mb,number,phaseStyle,statusLabel,useConsole,useCopy} from './ui';
import {capacityModes,type BackendState,type LinkName} from './shared';
import {describePortError} from './errors';

function EngineArt(){
 const diamond=(z:number)=>'M105 '+z+'l88 -42 88 42-88 42z';
 return <svg className="engineArt" viewBox="0 0 340 186" fill="none" aria-hidden="true">
  <defs>
   <linearGradient id="plate" x1="0" y1=".8" x2="1" y2=".2"><stop stopColor="#faffff"/><stop offset=".96" stopColor="#c4d9ff"/></linearGradient>
   <linearGradient id="glass" x1=".13" y1=".17" x2=".9" y2=".85"><stop stopColor="#7deadd"/><stop offset=".54" stopColor="#6293ff"/><stop offset="1" stopColor="#3861d5"/></linearGradient>
   <linearGradient id="edge" x1="0" y1=".3" x2="1" y2=".7"><stop stopColor="#83b1ff"/><stop offset=".48" stopColor="#5285f8"/><stop offset=".5" stopColor="#3358cd"/><stop offset="1" stopColor="#6f97fd"/></linearGradient>
   <pattern id="surface" width="42" height="20" patternUnits="userSpaceOnUse"><path d="M0 0L42 20M42 0L0 20" stroke="#95afeb" strokeWidth=".64"/></pattern>
  </defs>
  <rect x="10" y="35" width="330" height="151" fill="url(#surface)" opacity=".4"/>
  <g stroke="#5e86ec" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
   <path d="M18 124l41 20 55-26m208-33-19 9-35-17M40 73l53 25 35-16m207 65-39-19-44 21" opacity=".55"/>
   <circle cx="40" cy="73" r="3" fill="white"/><circle cx="296" cy="128" r="3" fill="white"/>
   <circle cx="60" cy="144" r="3" fill="#4ed6c6"/>
  </g>
  <g strokeWidth="1" strokeLinejoin="round">
   <path d={diamond(132)} fill="#5778c2" opacity=".13"/>
   {[119,90,61].map((v,i)=><g key={v}>
     <path d={'M105 '+v+'v10l88 42 88-42v-10z'} fill="url(#edge)" opacity={i===1?.95:.75}/>
     <path d={diamond(v)} fill={i===1?'url(#glass)':'url(#plate)'} stroke="#82a5f1"/>
     <path d={'M122 '+v+'l71-34 71 34-71 34z'} stroke="white" strokeWidth="1.5"/>
     <g stroke="white" strokeWidth={2.3} strokeLinecap="round">
      <path d={'M117 '+(v+10)+'l5 2.4m4 2 10 4.7m129-7 6-3'}/>
     </g>
   </g>)}
   <path d="M155 65l38-19 38 19-38 18z" fill="#4870d6"/>
   <path d="M155 58l38-19 38 19-38 18z" fill="url(#glass)" stroke="white"/>
   <path d="M183 48l25 10-24 9z" fill="white"/>
   <g stroke="#6289e3" opacity=".85"><path d="M72 112v-43m210 53V71m-39-40v-9" strokeDasharray="4 3"/><circle cx="72" cy="67" r="3" fill="white"/><circle cx="243" cy="20" r="3" fill="white"/></g>
  </g>
 </svg>
}
function CommitHistory({samples}:{samples:NonNullable<BackendState['commits']>}){
 if(samples.length<2)return null;
 const start=samples[0].at,end=samples[samples.length-1].at;
 if(end<=start)return null;
 const clock=(t:number)=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
 const pids=[...new Set(samples.flatMap(s=>Object.keys(s.ue).map(Number)))];
 function series(pid?:number){
  const values=samples.map(s=>pid==null?s.system:s.ue[pid]);
  const valid=values.filter((v):v is number=>v!=null);
  if(valid.length<2)return null;
  const low=Math.min(...valid),high=Math.max(...valid),mid=(low+high)/2;
  const point=(v:number,i:number)=>100*(samples[i].at-start)/(end-start)+','+(16-28*(v-mid)/Math.max(1024,high-low));
  const line=values.map((v,i)=>v==null?'':(values[i-1]==null?'M':'L')+point(v,i)).join(' ');
  const title=pid==null?'系统提交':'UE 私有提交 · PID '+pid;
  return <div key={title}>
   <b>{title}</b><span>{number(valid[0]/1024,2)} → {number(valid[valid.length-1]/1024,2)} GiB</span>
   <svg viewBox="0 0 100 32" preserveAspectRatio="none" role="img" aria-label={title+'变化趋势'}>
    <title>最低 {number(low/1024,2)} GiB，最高 {number(high/1024,2)} GiB</title>
    <path d={line} fill="none" stroke={pid==null?'#345deb':'#008d82'} strokeWidth="1.8" vectorEffect="non-scaling-stroke"/>
   </svg>
  </div>
 }
 const curves=[series(),...pids.map(pid=>series(pid))].filter(Boolean);
 return curves.length?<div className="commitHistory">
  <p>提交内存趋势　{clock(start)} – {clock(end)}</p><div>{curves}</div>
 </div>:null
}
function ProtectionPanel({s}:{s:BackendState}){
 const {confirm,say,busy}=useConsole(),p=s.protection;
 if(!p)return null;
 const mem=p.memory,gb=(v:number)=>number(v/1024,1);
 const stats=[
  ['可用显存',p.free==null?'—':gb(p.free)+' GiB'],
  ['物理内存占用',mem?gb(mem.total-mem.free)+' / '+gb(mem.total)+' GiB':'—'],
  ['系统提交量',mem?gb(mem.commit)+' / '+gb(mem.limit)+' GiB':'—'],
  ['运行 / 上限',s.slots.filter(x=>x.pid).length+' / '+(s.render.policy==='shared'?1:s.render.instances)+' 个'],
  ['安全容量 / 可新增',p.safe+' / '+p.additional+' 个'],
  ['等待就绪 / 观看上限',p.waiting+' / '+s.render.capacity+' 人']
 ];
 const action=(op:'safe'|'management'|'resume'|'rollback'|'recover',title:string,body:string)=>
  <Button disabled={!!busy} onClick={()=>confirm({title:title+'？',body,accept:title,danger:op!=='recover',action:async()=>{
   if(op==='rollback')await api.rollback();
   else if(op==='recover'){
    const {cfg}=await api.getSettings();cfg.service.autoRecover=!p.autoRecover;
    await api.apply({config:cfg,confirm:true})
   }else await api.protect(op);
   say(title+'成功')
  }})}>{title}</Button>;
 return <Panel title="资源与保护" cls="safety" action={<Dot tone={p.level==='正常'?'success':'warning'}>{p.level}</Dot>}>
  <div className="resourceGrid">{stats.map(([name,value])=><div key={name}><span>{name}</span><strong>{value}</strong></div>)}</div>
  {s.slots.map(v=>{
   if(!v.pid)return null;
   const proc=mem?.processes?.[v.pid],local=proc?.local,ue=p.feedback?.[v.pid];
   return <div className="recoveryLine" key={v.pid}>
    <b>实例 {v.index} · PID {v.pid}</b>
    <span>UE 私有提交　{proc?.commit==null?'—':gb(proc.commit)+' GiB'}</span>
    <span>Windows 显存用量 / 预算　{local?number(local.usage)+' / '+number(local.budget)+' MiB':'未获取'}</span>
    {s.project.health&&(ue?.frame!=null?<span>UE 帧号 {ue.frame}　近期最长帧 {number(ue.windowMaxMs,1)} ms　累计慢帧 {number(ue.slowFrames)}</span>
     :<span>{ue?.issue||'等待 UE 帧反馈'}</span>)}
   </div>
  })}
  {s.commits&&<CommitHistory samples={s.commits}/>}
  <div className="recoveryLine"><b>自动渲染 · {p.autoStart?'开':'关'}</b><b>故障恢复 · {p.autoRecover?'开':'关'}</b>
   {s.render.capacityMode&&<b>资源保护策略 · {capacityModes[s.render.capacityMode]}</b>}
   {p.reason&&<span>{describePortError(p.reason)}</span>}</div>
  {p.last&&<p>最近异常 · {new Date(p.time).toLocaleString('zh-CN')}　{describePortError(p.last)}（连续失败 {p.count} 次）</p>}
  {p.lastExit&&<p>退出确认 · {new Date(p.lastExit.at).toLocaleString('zh-CN')}　PID {p.lastExit.pid} 已退出，耗时 {number(p.lastExit.elapsedMs/1000,1)} 秒。</p>}
  <div className="actions wrap">
   {action('management','仅运行管理后台','结束当前渲染并关闭后台自动渲染。保留看板入口、信令和管理能力。')}
   {action('recover',p.autoRecover?'暂停自动恢复':'开启自动恢复','只改变异常退出后的重试策略，不会解除暂停或熔断。')}
   {action('safe','恢复安全单实例','结束会话，恢复共享视角、最大 1 个实例并关闭自动渲染。其他配置不变。')}
   {s.availableBackups&&action('rollback','恢复上一次配置','结束当前会话并回退配置。渲染保持暂停，不自动拉起旧实例。')}
  </div>
 </Panel>
}
function RenderActions(){
 const {server,busy,confirm,work,say}=useConsole(),s=server!;
 const running=s.expected&&s.phase!=='stopped';
 function change(stop:boolean){
  const accept=stop?'停止渲染':'重启渲染';
  const action=async()=>{await (stop?api.stopBackend(true):api.restartBackend(true));say(stop?'渲染已停止，重启后仍将保持暂停。':'已发出重启请求，正在等待新实例。')};
  if(stop||s.sessions.length)confirm({title:accept+'？',accept,danger:stop,action,
   body:stop?'将结束全部会话并保持暂停，重启后仍然有效。管理后台不受影响。':s.sessions.length?'将结束 '+s.sessions.length+' 个会话，当前相机位置和演示处置状态会重置。':'将回收本项目的渲染实例，看板入口和管理服务保持运行。'});
  else void work(accept,action);
 }
 return <div className="actions primaryActions">
  {s.protection&&(s.protection.paused||s.protection.trip)?
   <Button tone="primary" disabled={!!busy} onClick={()=>confirm({title:'解除暂停与故障保护？',accept:'确认解除',danger:true,
    body:'请先核实资源与异常原因。解除后不会立即渲染；可手动启动，下次后台启动按自动渲染设置执行。硬件容量限制仍生效。',
    action:async()=>{await api.protect('resume');say('已解除暂停，可手动启动渲染。')}
   })}>解除暂停与保护</Button>:running&&(s.component.renderer||s.phase==='sleeping')?<Button tone="primary" icon={MonitorPlay} data-op="preview" onClick={()=>work('打开本机预览',()=>api.showRoute('local'))}>预览看板</Button>:
   <Button tone="primary" data-op="start" icon={Play} disabled={!!busy||running&&s.phase!=='fault'} spin={running&&s.phase!=='fault'} onClick={()=>work('启动渲染',api.startBackend)}>{running?s.phase==='fault'?'重新启动':'正在准备':'启动渲染'}</Button>}
  <Button icon={RotateCw} data-op="restart" disabled={!running||!!busy} onClick={()=>change(false)}>重启</Button>
  <Button icon={CircleStop} data-op="stop" disabled={!running||!!busy} onClick={()=>change(true)}>停止</Button>
 </div>
}
function AccessLinks({s}:{s:BackendState}){
 const {go,work}=useConsole(),copy=useCopy();
 const rows:[LinkName,string,typeof Globe2,string][]=[
  ['share','局域网分享',Network,'请选择可达的内网网卡'],
  ['local','本机预览',Monitor,'等待网页服务就绪'],
  ['external','公网网关',Globe2,'按需连接，不影响内网使用']
 ];
 return <Panel cls="links" title="看板地址" action={<RouteLink to="network">网络设置</RouteLink>}>
  {rows.map(([key,label,Icon,empty])=>{
   const addr=s.links[key],ok=s.component.page&&(key!=='external'||s.edge.phase==='online');
   return <div key={key} className={'access '+key} data-link={key}>
    <span className="glyph"><Icon/></span><div className="accessText"><div><b>{label}</b>
     {key==='external'&&addr?<Dot tone={phaseStyle(s.edge.phase)}>{gateLabel[s.edge.phase]}</Dot>:key==='share'&&addr?<span className="miniTag">发给用户</span>:null}</div>
     <span title={addr||empty} className={addr?'mono link':'muted'}>{addr||empty}</span></div>
    {addr?<div className="actions">
     {key==='share'?<Button tone="accent" icon={Copy} onClick={()=>copy(addr,'已复制局域网看板地址')}>复制链接</Button>:<Tool icon={Copy} label={'复制'+label+'地址'} onClick={()=>copy(addr,'已复制'+label+'地址')}/>}
     <Tool icon={ExternalLink} label={'打开'+label+'地址'} disabled={!ok} onClick={()=>work('打开看板',()=>api.showRoute(key))}/>
    </div>:<Button tone="quiet" onClick={()=>go('network',key==='external'?'gateway':'basic')}>{key==='external'?'配置网关':'设置地址'}</Button>}
   </div>
  })}
 </Panel>
}
export function Chain({s}:{s:BackendState}){
 const rows:[string,boolean,string,string][]=[
  ['网页入口',s.component.page,'已监听','未监听'],
  ['用户信令',s.component.signal,'正常','未启动'],
  ['渲染实例',s.component.renderer,'已注册',s.phase==='sleeping'?'已休眠':s.expected?'等待就绪':'已停止'],
  ['媒体连接',s.sessions.some(v=>v.attached&&v.path!==''),'已协商',s.connections?'协商中':'暂无会话'],
  ['浏览器解码',s.online>0,s.online+' 路正常',s.connections?'等待首帧':'暂无观众']
 ];
 return <div className="chain">{rows.map(([label,ok,yes,no],i)=><div key={label} className={ok?'ok':i<3&&s.expected&&s.phase!=='sleeping'?'warn':''}>
   <span className="checkIcon">{ok?<Check/>:i>2?<span/>:<Clock/>}</span><b>{label}</b><span>{ok?yes:no}</span>
  </div>)}</div>
}
function Spark({values,tone}:{values:number[];tone:string}){
 const n=values.length;
 if(n<2)return null;
 const pts=values.map((v,i)=>[(24-n+i)*4,30-27*Math.max(0,Math.min(100,v))/100]);
 const line=pts.map(v=>v.join(',')).join(' ');
 return <svg className={'spark '+tone} viewBox="0 0 92 32" aria-hidden="true" fill="none"><polygon points={pts[0][0]+',32 '+line+' 92,32'} fill="currentColor" opacity=".09"/><polyline points={line} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
}
function DashboardMetrics({s}:{s:BackendState}){
 const [samples,setSamples]=useState<number[][]>([]);
 const {go}=useConsole();
 const {used,total,load,encoder}=s.gpu||{},fps=s.slots[0]?.metrics?.fps;
 const mem=used==null||!total?undefined:100*used/total;
 useEffect(()=>{
  setSamples(v=>[...v,[load??0,mem??0,(fps??0)*100/s.render.fps,100*s.online/s.capacity]].slice(-24))
 },[s]);
 const tiles=[
  {label:'GPU 利用率',icon:Cpu,value:number(load),unit:'%',note:encoder!=null?'编码单元 '+number(encoder)+'%':'暂无编码遥测',tone:'indigo'},
  {label:'显存占用',icon:Layers,value:used==null?'—':number(used/1024,2),unit:'GiB',note:total?'总计 '+number(total/1024,2)+' GiB':'未检测到显存数据',tone:'cyan'},
  {label:'实际渲染',icon:Activity,value:number(fps,1),unit:'fps',note:'目标 '+s.render.fps+' fps',tone:'purple'},
  {label:'正在观看',icon:UsersRound,value:s.online,unit:'/ '+s.capacity,note:s.connections?'已接入 '+s.connections+' 人':'等待用户接入',tone:'sea'}
 ];
 return <div className="metrics">
  {tiles.map(({label,icon:Icon,value,unit,note,tone},i)=><button type="button" className={'metric card '+tone} key={label} onClick={()=>go(i===3?'sessions':'render',i<2?'engine':'engine')}>
   <div><Icon/><b>{label}</b><ChevronRight className="arrow"/></div>
   <strong>{value}<small>{unit}</small></strong>
   {value!=='—'&&<Spark tone={tone} values={samples.map(v=>v[i])}/>}
   <p>{note}</p>
  </button>)}
 </div>
}
export function Overview(){
 const {server,go}=useConsole(),s=server!,w=s.watching;
 const warn=s.faults[0]||(['invalid','retry'].includes(s.edge.phase)?s.edge.hint:'');
 const exiting=s.phase==='stopped'&&s.slots.find(v=>v.phase==='stopping'&&v.pid);
 const summary=exiting?'正在等待渲染进程退出（PID '+exiting.pid+'），不会重复启动。':s.protection?.trip||s.protection?.paused?'渲染已暂停，重启后仍保持暂停。请核实保护状态后再恢复。':s.phase==='streaming'?'浏览器已回报连续视频帧，当前有 '+s.online+' 人正在观看。':
  s.phase==='sleeping'?(s.protection?.first||'渲染实例已释放，访问看板时自动唤醒。'):
  s.phase==='ready'&&s.protection?.sleepAt?'暂无会话，约 '+Math.max(1,Math.ceil((s.protection.sleepAt-Date.now())/60000))+' 分钟后自动休眠。':
  s.phase==='ready'?(s.connections?'用户已接入，正在等待解码回报。':'看板可接入，正在等待观众。'):
  s.phase==='stopped'?'启动渲染后，用户即可连接实时场景。':s.phase==='fault'?'请查看保护状态和诊断日志。':
  s.op||s.slots[0]?.detail||'正在启动本机服务。';
 return <>
  <section className="hero card">
   <EngineArt/>
   <div className="projectName">
    {s.icon&&<span className="projectIcon"><img src={s.icon} alt=""/></span>}
    <h2 title={s.project.name}>{s.project.name}</h2>
    <Dot tone={phaseStyle(s.phase)}>{exiting?'正在停止':statusLabel[s.phase]}</Dot>
   </div>
   <p className="heroText">{summary}</p>
    <div className="smallRow"><span>项目 v{s.project.version}</span><i/><span>{s.render.autoResolution?'自动 · ':''}{w?.width||s.render.width} × {w?.height||s.render.height}</span><i/><span>{s.render.codec==='H264'?'H.264':s.render.codec}</span><i/><span>{s.render.policy==='shared'?'共享视角':'独享视角'}</span></div>
   <RenderActions/>
  </section>
  {warn&&<Hint level="warning" action={<RouteLink to="logs">查看诊断</RouteLink>}>{describePortError(warn)}</Hint>}
  <DashboardMetrics s={s}/>
  <ProtectionPanel s={s}/>
  <div className="overviewSplit">
   <AccessLinks s={s}/>
   <Panel cls="checks" title="出流检查" action={<RouteLink to="logs">详情</RouteLink>}><Chain s={s}/></Panel>
  </div>
  {!!s.links.cautions.length&&<Hint action={<RouteLink to="network">核对地址</RouteLink>}>{s.links.cautions[0]}</Hint>}
  <div className="footnote"><span><Cpu/>{s.gpu?s.gpu.name+' · '+s.gpu.driver:s.slots[0]?.metrics?.adapter||'GPU 遥测暂不可用'}</span><span><Clock/>后台已运行 {elapsed(s.started)}</span></div>
  {w&&<div className="streamLine"><span><Video/>当前解码样本</span><b>{number(w.fps,1)} fps</b><b>{mb(w.bitrate)} Mbps</b><span>{w.path||'正在协商'}</span><RouteLink to="sessions">全部会话</RouteLink></div>}
 </>
}
export function Sessions(){
 const {server,confirm,say}=useConsole(),s=server!;
 const [filter,setFilter]=useState('all');
 const viewers=s.sessions.filter(item=>filter==='all'||(filter==='online'?item.decoding:filter==='local'?!item.remote:item.remote));
 return <>
  <div className="totals">
   {[[s.online,'正在观看'],[s.connections,'已接入'],[s.sessions.length-s.connections,'断线保留或等待'],[s.capacity,'可用总席位']].map(([value,label])=><div key={label}><strong>{value}</strong><span>{label}</span></div>)}
  </div>
  <Panel title="当前会话" cls="seats" sub={s.render.policy==='shared'?'共享视角下，同一实例中的用户共享镜头与事件状态。':'每个席位使用独立的 UE 进程、视角与演示状态。'} action={<div className="segment">{[['all','全部'],['online','观看中'],['local','内网'],['remote','公网']].map(([k,v])=><button aria-pressed={filter===k} key={k} onClick={()=>setFilter(k)}>{v}</button>)}</div>}>
   {!viewers.length?<Empty icon={UsersRound} title={s.sessions.length?'没有匹配的会话':'暂无观众'} body="用户连接后将显示解码帧率、实际码率、网络路径及所在实例。"/>:
    <div className="tableWrap"><table><thead><tr>{['会话与来源','状态','实际视频','接收码率','网络路径','已用时','操作'].map(v=><th key={v}>{v}</th>)}</tr></thead>
    <tbody>{viewers.map(v=><tr key={v.id}>
      <td><b className="mono">{v.id.slice(0,8)}</b><small>{v.remote?'公网':'内网'} · 实例 {v.slot}</small></td>
      <td><Dot tone={v.decoding?'success':v.attached?'blue':'muted'}>{v.decoding?'观看中':v.attached?'等首帧':v.frames?'断线保留':'等待接入'}</Dot></td>
      <td>{v.decoding?number(v.fps,1)+' fps':'—'}<small>{v.width?v.width+' × '+v.height:'尚无数据'}</small></td>
      <td>{v.decoding?mb(v.bitrate)+' Mbps':'—'}<small>{number(v.frames)} 帧</small></td>
      <td><span>{v.path?.includes('relay')?'TURN 中继':v.path?'点对点':'协商中'}</span><small>{v.path||'—'}</small></td>
      <td>{elapsed(v.started)}</td>
      <td><Button tone="linkDanger" onClick={()=>confirm({title:'结束此会话？',body:'将中断当前用户 '+v.id.slice(0,8)+' 的画面。未设置访问限制时，对方仍可重新进入。',accept:'结束会话',danger:true,action:async()=>{await api.endSession(v.id);say('会话已结束')}})}>结束</Button></td>
     </tr>)}</tbody></table></div>}
  </Panel>
  <Panel title="渲染实例" action={<RouteLink to="render">渲染配置</RouteLink>}>
   {!s.slots.length?<Hint>{s.phase==='sleeping'?'渲染已休眠，访问看板时自动唤醒。':'渲染已停止，后台服务仍然运行。'}</Hint>:s.slots.map(v=><div className="slot" key={v.index}>
    <span className="glyph"><Box/></span><div className="grow"><b>实例 {v.index}</b><p>{s.sessions.some(t=>t.slot===v.index&&t.decoding)?'正在输出实时视频':v.detail}</p></div>
    <span className="mono">PID {v.pid||'—'}</span><span>{number(v.metrics?.fps,1)} fps</span><Dot tone={phaseStyle(v.phase)}>{v.registered?'已注册':v.phase==='fault'?'待恢复':'待注册'}</Dot>
   </div>)}
  </Panel>
 </>
}
