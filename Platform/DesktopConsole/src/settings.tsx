import React,{useEffect,useRef,useState} from 'react';
import {PublicAccessPanel} from './public-access';
import {AlertCircle,ArrowRight,Check,CheckCircle,Clipboard,ClipboardCheck,Cloud,Copy,Download,FileCheck,FileInput,FolderOpen,Globe2,History,KeyRound,Link2,Lock,Network,RefreshCw,RotateCcw,Save,Server,ShieldCheck,Unlink,Upload} from 'lucide-react';
import {capacityModes,streamPriorities,type Deployment,type FileKind,type DesktopRoute,type Preflight,type Change,type BackendState} from './shared';
import {api,Button,Dot,Hint,ListRow,PageControl,Panel,RouteLink,Select,Tool,elapsed,gateLabel,number,phaseStyle,useConsole,useCopy} from './ui';
type A=Exclude<keyof Deployment,'schemaVersion'>;
const segments={
 network:{basic:'内网访问',gateway:'公网网关',advanced:'高级网络',ports:'端口清单'},
 render:{engine:'图像与编码',session:'并发与会话',service:'启动与恢复'},
 project:{project:'项目包'}
};
type Route=keyof typeof segments;
type Dict=Record<string,number|boolean|string|string[]>;
const areas:Record<A,string>={project:'项目',network:'网络',render:'渲染',session:'会话',ports:'端口',service:'运维',gateway:'网关'};
type Props={path:string;title:string;unit?:string;hint?:string;description?:string;wide?:boolean;pick?:FileKind;options?:Record<string,string>;placeholder?:string;minimum?:number;maximum?:number};
function get(c:Deployment,path:string){
 const [area,key]=path.split('.');
 return (c[area as A] as unknown as Dict)[key]
}
function set(c:Deployment,path:string,value:unknown){
 const [area,key]=path.split('.');
 return {...c,[area]:{...c[area as A],[key]:value}}
}
function PortTable({s}:{s:BackendState}){
 const copy=useCopy();
 const titles=['协议','地址','端口','方向','用途'];
 return <Panel title="当前生效的端口" sub="根据当前运行配置和已连接网关生成。面板不会自动修改防火墙。" action={<Button icon={Copy} onClick={()=>copy([titles,...s.ports].map(r=>r.join('\t')).join('\r\n'),'已复制端口清单')}>复制清单</Button>}>
  <div className="tableWrap"><table><thead><tr>{titles.map(t=><th key={t}>{t}</th>)}</tr></thead><tbody>
   {s.ports.map(([a,b,c,d,e],i)=><tr key={i}><td>{a}</td><td className="mono">{b}</td><td className="mono">{c}</td><td>{d}</td><td>{e}</td></tr>)}
  </tbody></table></div>
  <Hint>外部浏览器只需访问网页入口和媒体链路。管理、播放器及 UE 推流端口限本机。公网的 HTTPS、WSS 及 TURN 入站范围请在 Linux 端运行 gatewayctl ports 核对。</Hint>
 </Panel>
}
function Gateway({blocked}:{blocked:boolean}){
 const {server,settings,busy,say,work,confirm,refresh}=useConsole(),s=server!;
 const [invite,setInvite]=useState(''),[ca,setCa]=useState('');
 const [pairing,setPairing]=useState(false);
 const edge=s.edge,online=edge.phase==='online',paired=!!settings?.cfg.gateway.endpoint;
 const copy=useCopy();
 const field=(cert:boolean,file:string,update:(f:string)=>void)=><div className="field wide"><b>{cert?'自定义 CA 信任链（可选）':'一次性邀请文件'}</b><div className="inputGroup"><input aria-label={cert?'自定义 CA':'邀请文件'} value={file} placeholder={cert?'受信任的公共证书可留空':'在网关上生成并安全带回本机的 .json 文件'} onChange={e=>update(e.target.value)}/>
 <Tool icon={FolderOpen} label={cert?'浏览 CA 文件':'浏览邀请文件'} onClick={()=>void work('浏览文件',async()=>{const value=await api.choose(cert?'cert':'json');if(value)update(value)})}/></div></div>;
 return <>
  <Panel title="反向隧道" sub="Windows 主动连接网关。未配对时不探测公网，不影响内网启动。" action={<Dot tone={phaseStyle(edge.phase)}>{gateLabel[edge.phase]||'等待检查'}</Dot>}>
   {paired&&<dl>
    <ListRow label="网关端点" value={settings?.cfg.gateway.endpoint} mono/>
    <ListRow label="公网入口" value={s.links.external} mono/>
    <ListRow label="中继地址" value={edge.turn?.join(' · ')||'等待网关下发'} mono/>
    <ListRow label="连接状态" value={online?'已连接 '+elapsed(edge.since)+' · '+edge.clients+' 个公网信令连接':edge.hint}/>
   </dl>}
   {!paired&&<ol className="numbered">
    <li>在公网 Linux 主机安装网关，配置域名、TLS 和中继端口。</li>
    <li>运行 <code>gatewayctl pair</code>，把限时邀请文件安全复制到本机。已有绑定时请按网关提示核对后再确认。</li>
    <li>导入文件完成配对，随后在独立外网验证首帧与双向操作。</li>
   </ol>}
   {paired&&<Hint level={online?'success':'warning'}>{online?'控制通路已建立。请另行从外网确认 HTTPS、视频、地图拾取和中继。':edge.hint}</Hint>}
   <div className="actions wrap">
    {paired&&<><Button icon={RefreshCw} disabled={!!busy||blocked} onClick={()=>confirm({title:'重新测试网关连接？',accept:'重连并检查',body:'将重新建立加密隧道，现有公网用户可能需要重连。内网会话不受影响。',action:async()=>{
     await api.reconnect();
     for(let i=0;i<14;i++){
      await new Promise(r=>setTimeout(r,850));const result=(await api.getStatus()).server?.edge;
      if(result?.phase==='online'){say('网关握手成功，隧道已恢复。');return}
      if(result?.phase==='invalid'||result?.phase==='retry')throw Error(result.hint)
     }throw Error('正在等待网关响应，请检查两端日志。')
    }})}>连接测试</Button>
     <Button icon={Copy} disabled={!online} onClick={()=>copy(s.links.external)}>复制公网链接</Button></>}
    {!pairing&&<Button tone={paired?'':'primary'} icon={Link2} disabled={blocked} onClick={()=>setPairing(true)}>{paired?'重新配对':'导入邀请'}</Button>}
    {paired&&<Button tone="linkDanger" disabled={blocked} icon={Unlink} onClick={()=>confirm({title:'解除本机配对？',danger:true,accept:'解除配对',body:'现有公网会话会中断。请另在 Linux 网关执行 gatewayctl revoke --confirm 使旧凭据失效。',action:async()=>{await api.unpair();setPairing(false);say('本机已解绑，内网仍可工作。')}})}>解除配对</Button>}
   </div>
   {blocked&&<p>请先应用或放弃待保存的设置，再执行网关维护。</p>}
  </Panel>
  {online&&paired&&!pairing?<PublicAccessPanel key={s.links.external+edge.since} origin={s.links.external} blocked={blocked}/>:!pairing&&<Panel title="公网访问管理"><Hint>完成网关配对并连接后即可管理长期访问码和临时链接。</Hint></Panel>}
  {pairing&&<Panel title="导入邀请" sub="仅连接已确认归属的网关。控制接口、项目源码和 UE 推流端口不会通过隧道提供。">
   <div className="fields">{field(false,invite,setInvite)}{field(true,ca,setCa)}</div>
   <div className="actions"><Button disabled={!invite||!!busy||blocked} tone="primary" icon={ShieldCheck} onClick={()=>void work('验证网关身份',async()=>{
    await api.pair(invite,ca);setPairing(false);setInvite('');setCa('');await refresh(true);say('配对成功，正在连接网关。')
   })}>验证并配对</Button><Button onClick={()=>setPairing(false)}>取消</Button></div>
  </Panel>}
 </>
}
export function SettingsEditor({route}:{route:Route}){
 const {server,settings,tab,say,busy,confirm,work,dirty,refresh}=useConsole(),s=server!,cfg=settings!;
 const [page,select]=useState(tab&&tab in segments[route]?tab:Object.keys(segments[route])[0]);
 const [draft,setDraft]=useState<Deployment>(()=>structuredClone(cfg.cfg));
 const [password,updateCode]=useState(''),[turn,updateTurn]=useState(''),[error,setError]=useState('');
 const [mode,setMode]=useState('apply');
 const [estimate,setEstimate]=useState<BackendState['protection']>();
 useEffect(()=>{
  if(page!=='session'||!s.protection||draft.render.policy!=='dedicated')return;
  let active=true;
  api.assess(draft.render).then(v=>{if(active)setEstimate(v)},e=>{if(active){setEstimate(undefined);setError(e.message)}});
  return()=>{active=false}
 },[page,draft.render,s.protection]);
 const [checked,setCheck]=useState<Preflight>();
 const form=useRef<HTMLFormElement>(null);
 const initial=JSON.stringify(cfg.cfg),changed=initial!==JSON.stringify(draft)||!!password||!!turn;
 const count=(Object.keys(areas) as A[]).reduce((n,key)=>n+Object.keys(draft[key]).filter(k=>JSON.stringify(get(cfg.cfg,key+'.'+k))!==JSON.stringify(get(draft,key+'.'+k))).length,0)+(password?1:0)+(turn?1:0);
 const [base,setBase]=useState(initial);
 function reset(v:Deployment=cfg.cfg){setEstimate(undefined);setDraft(structuredClone(v));updateCode('');updateTurn('');setError('');setCheck(undefined);setBase(initial)}
 useEffect(()=>{if(base!==initial)reset()},[initial]);
 useEffect(()=>{dirty(changed);return()=>dirty(false)},[changed]);
 function change(name:string,v:unknown){if(name.startsWith('render.'))setEstimate(undefined);setDraft(d=>set(d,name,v));setError('');setCheck(undefined)}
 function field(p:Props){
  const {path:name,title,unit,hint,wide,pick,options,placeholder,minimum,maximum}=p;
  const actual=get(draft,name),numeric=typeof get(cfg.defaults,name)==='number';
  async function browse(){
   const target=await api.choose(pick!);if(!target)return;
   if(name==='project.entry'){
    setDraft(d=>({...d,project:{...d.project,dashboard:target.slice(0,target.lastIndexOf('\\')),entry:target.split('\\').at(-1)!}}));setCheck(undefined)
   }else if(name==='project.icon'){
    const root=(/^[a-z]:/i.test(draft.project.dashboard)?draft.project.dashboard:s.root+'\\'+draft.project.dashboard).replaceAll('/','\\').replace(/\\$/,'')+'\\';
    if(!target.toLowerCase().startsWith(root.toLowerCase()))throw Error('请选择看板目录或其 assets 目录下的图标。');
    change(name,target.slice(root.length).replaceAll('\\','/'))
   }else change(name,target);
  }
  return <div className={'field'+(wide?' wide':'')} key={name} data-field={name}>
   <b><label htmlFor={'i-'+name}>{title}</label>{unit&&<small>{unit}</small>}</b>
   <div className="inputGroup">
    {options?<Select name={title} value={String(actual)} options={options} change={v=>change(name,numeric?Number(v):v)}/>:
     Array.isArray(actual)?<textarea aria-label={title} id={'i-'+name} rows={2} placeholder={placeholder} value={actual.join('\n')} onChange={e=>change(name,e.target.value.split('\n'))}/>:
     <input aria-label={title} id={'i-'+name} type={numeric?'number':'text'} step={numeric?1:undefined} min={minimum} max={maximum} placeholder={placeholder} value={String(actual)} onChange={e=>change(name,numeric&&e.target.value!==''?Number(e.target.value):e.target.value)}/>}
    {pick&&<Tool label={'浏览'+title} icon={FolderOpen} onClick={()=>work('浏览文件',browse)}/>}
   </div>{hint&&<p>{hint}</p>}
  </div>
 }
 function toggle(path:string,title:string,desc:string){
  const on=get(draft,path)===true;
  return <div className="toggleRow" data-field={path}><div><b>{title}</b><p>{desc}</p></div>
   <button className="toggle" type="button" role="switch" aria-label={title} aria-checked={on} onClick={()=>change(path,!on)}><i/></button>
  </div>
 }
 function secret(relay=false){
  const value=relay?turn:password,used=relay?cfg.hasRelay:cfg.hasLocalCode;
  return <div className="field wide secret"><b>{relay?'TURN 共享密钥':'内网访问码'}</b><input type="password" aria-label={relay?'TURN 共享密钥':'内网访问码'} placeholder={used?'已设置，留空即保留原值':relay?'与现场 coturn 一致，至少 32 个字符':'8 至 96 个字符'} autoComplete="new-password" value={value} onChange={e=>{(relay?updateTurn:updateCode)(e.target.value);setCheck(undefined)}}/></div>
 }
 function project(){
  return <><Panel title="项目标识" sub="面板从随包清单读取项目，切换兼容项目时保留服务与网络设置。">
   <div className="fields">
    {field({path:'project.name',title:'显示名称'})}
    {field({path:'project.icon',title:'项目图标',pick:'image',hint:'相对于看板目录，支持 PNG、SVG、ICO 和 WebP。'})}
    {field({path:'project.version',title:'项目版本'})}
    {field({path:'project.protocol',title:'交互协议版本',hint:'需与看板和 UE 对应。'})}
   </div>
  </Panel>
  <Panel title="UE 渲染程序" sub="相对路径从运行目录解析。安装后请核对服务账户对外部目录的读取和执行权限。">
   <div className="fields">
    {field({path:'project.executable',title:'程序位置',wide:true,pick:'exe',hint:'推荐使用 Binaries/Win64 下的实际进程文件。'})}
    {field({path:'project.workDir',title:'工作目录',pick:'dir',placeholder:'默认使用程序所在目录'})}
    {field({path:'project.map',title:'默认地图',placeholder:'使用工程配置的游戏地图'})}
    {field({path:'project.args',title:'附加参数',placeholder:'每行一个参数',hint:'每行一个受支持参数。多显卡主机可指定 -graphicsadapter=0 等 DXGI 索引。分辨率、编码和推流地址由服务管理。',wide:true})}
   </div>
   {toggle('project.health','检查场景心跳','仅在项目支持 TwinHealth 文件回报时启用。关闭后按 UE 信令注册判断就绪。')}
  </Panel>
  <Panel title="看板与数据">
   <div className="fields">
    {field({path:'project.dashboard',title:'看板目录',pick:'dir'})}
    {field({path:'project.entry',title:'入口文件',pick:'html',hint:'浏览入口时会同步选择所在目录。'})}
    {field({path:'project.api',title:'业务 API',wide:true,placeholder:'留空，使用随项目配置的数据源',hint:'后台只向此地址转发支持的业务请求。地址中不能含凭据。'})}
   </div>
  </Panel></>
 }
 function addresses(r:Preflight){
  if(!r.addresses)return null;
  const modified=r.diff.some(k=>k.startsWith('network.'));
  return <div className="addressPreview" data-preview="addresses">
   <strong>{modified?'应用后的看板地址':'已检查的看板地址'}</strong>
   <dl><dt>本机预览</dt><dd className="mono">{r.addresses.local}</dd>
    <dt>局域网分享</dt><dd className={r.addresses.share?'mono':''}>{r.addresses.share||'当前设置不生成分享链接'}</dd></dl>
  </div>
 }
 function network(){
  const n=draft.network,interfaces:Record<string,string>={'0.0.0.0':'全部网卡 · 仅允许内网访问','127.0.0.1':'仅本机 · 127.0.0.1'};
  for(const v of s.links.interfaces)if(v.private)interfaces[v.address]=v.name+' · '+v.address+(v.virtual?'（虚拟）':'');
  if(!interfaces[n.listen])interfaces[n.listen]='待核对 · '+n.listen;
  if(page==='ports')return <PortTable s={s}/>;
  if(page==='gateway')return <><Gateway blocked={changed}/>
   {draft.gateway.endpoint&&<Panel title="网关连接参数" sub="更换网关、域名或凭据后请重新配对。此处显示有效邀请指定的端点。">
    {toggle('gateway.relayOnly','仅使用公网 TURN 中继','仅影响新建公网会话。完成受限网络测试后请恢复自动协商。')}
    <Hint>网关地址和端口由 Linux 端初始化配置决定。改动后应重新生成配对文件，以免域名、信任链或中继参数不一致。</Hint>
   </Panel>}
  </>;
  if(page==='advanced')return <>
   <Panel title="内部连接与媒体" sub="用户访问、管理及信令各端口不能重复。管理、播放器与推流只监听本机。">
    <div className="fields">
     {field({path:'ports.admin',title:'管理端口',unit:'TCP'})}
     {field({path:'ports.player',title:'用户信令 / 播放器',unit:'TCP'})}
     {field({path:'ports.streamer',title:'UE 推流端口',unit:'TCP'})}
     <div/>
     {field({path:'ports.mediaMin',title:'媒体起始端口',unit:'UDP'})}
     {field({path:'ports.mediaMax',title:'媒体结束端口',unit:'UDP'})}
    </div>
   </Panel>
   <Panel title="现场代理" sub="直接访问可留空。使用上级代理时应转发同一路径和 WebSocket 升级请求。">
    <div className="fields">
     {field({path:'network.publicUrl',title:'代理后的用户网址',placeholder:'含协议、主机、外部端口和路径前缀'})}
     {field({path:'network.trustedProxy',title:'受信任的代理 IP',placeholder:'单个 IPv4 地址'})}
    </div>
   </Panel>
   <Panel title="现场 ICE 服务" sub="内网互通时留空。适用于跨网段直连受限且现场已部署中继的情况。">
    <div className="fields">
     {field({path:'network.stun',title:'STUN 地址',placeholder:'每行一个 stun: 地址'})}
     {field({path:'network.turn',title:'TURN 地址',placeholder:'每行一个 turn: 或 turns: 地址'})}
     {n.turn.length>0&&secret(true)}
     {field({path:'network.ttl',title:'中继凭据有效期',unit:'秒'})}
    </div>
    {toggle('network.relayOnly','仅使用现场 TURN','用于受限网段或验证中继。请先配置现场中继地址与密钥。')}
   </Panel>
  </>;
  return <>
   <Panel title="访问地址" sub="修改监听或端口后请使用新的看板链接。局域网直连无需配置公网服务。">
    <div className="fields">
     {field({path:'network.listen',title:'监听网卡',options:interfaces})}
     {field({path:'network.host',title:'分享主机名或 IP',placeholder:'auto',hint:'填写 auto 自动选择可用内网地址。'})}
     {field({path:'network.scheme',title:'访问协议',options:{http:'HTTP · 内网',https:'HTTPS · 受信任证书'}})}
     {field({path:'network.port',title:'网页与用户信令端口',unit:'TCP'})}
     {field({path:'network.prefix',title:'路径前缀',placeholder:'/',hint:'例如 /campus/，用户接口与 WSS 同步更新。'})}
     {field({path:'network.access',title:'访问控制',options:{lan:'受信内网 · 无需访问码',code:'使用内网访问码'}})}
     {n.access==='code'&&secret()}
    </div>
    {n.scheme==='http'&&n.access==='code'&&<Hint level="warning">HTTP 不保护访问码传输。请仅在隔离环境测试，正式使用访问码时建议配置 HTTPS。</Hint>}
    {checked?addresses(checked):!changed&&!!s.links.cautions.length&&<Hint level="warning">{s.links.cautions.join(' ')}</Hint>}
   </Panel>
   {n.scheme==='https'&&<Panel title="内网 TLS 证书" sub="证书须覆盖实际访问主机名或 IP，由用户设备信任，并允许服务账户读取。">
    <div className="fields">{field({path:'network.certificate',title:'PEM 证书链',pick:'cert',wide:true})}{field({path:'network.keyFile',title:'私钥文件',pick:'key',wide:true,hint:'私钥应存放在看板目录以外，配置导出会移除私钥路径。'})}</div>
   </Panel>}
   <Panel title="本机网卡" action={<Button icon={RefreshCw} tone="quiet" onClick={()=>refresh()}>重新检测</Button>}>
    {s.links.interfaces.filter(c=>c.private).map(c=><div className="nic" key={c.address}><Network/><b>{c.name}</b><span className="mono">{c.address}</span><span>{c.virtual?'虚拟网卡':c.linkLocal?'链路本地':'内网地址'}</span>
     <Button tone="quiet" onClick={()=>{change('network.listen',c.address);change('network.host','auto')}}>使用此网卡</Button></div>)}
    {!s.links.interfaces.some(c=>c.private)&&<p>尚无可用私有网卡，本机预览仍可使用。</p>}
   </Panel>
  </>
 }
 function render(){
   const r=draft.render,m=s.slots[0]?.metrics,a=m?.adaptive;
   const utilization={75:'保守 · 75%',85:'均衡 · 85%',95:'画质优先 · 95%'};
   const budget=(kbps:number,percent=80)=>Math.floor(kbps*percent/100);
  if(page==='engine')return <>
    <Panel title="渲染输出" sub="输出偏好和带宽预算可在线应用。更改自动开关、分辨率或编码参数会重启渲染。">
     {cfg.defaults.render.streamPriority&&<div className="field priority">
      <b>输出偏好</b>
      <div className="presets" role="group" aria-label="输出偏好">{Object.entries(streamPriorities).map(([key,label])=>
       <button key={key} type="button" aria-pressed={key===r.streamPriority} onClick={()=>change('render.streamPriority',key)}>{label}</button>)}</div>
      <p>{!r.autoResolution&&!r.autoBitrate?'开启自动分辨率或自动码率后，偏好作用于已开启的项目。':{
       smooth:'优先保持操作流畅。显卡持续满载且帧率不足时，更早降低分辨率。',
       balanced:'兼顾操作和细节。移动时增加码率，静止后按显卡余量逐步恢复清晰度。',
       detail:'优先保留建筑细节。移动时争取更多码率，允许帧率下降，尽量保持分辨率。'
      }[r.streamPriority]}</p>
     </div>}
      {toggle('render.autoResolution','自动分辨率','跟随首位可见观众的显示区域。新版 UE 在 DX12 下优先调整内部渲染比例和特效，持续过载才缩小视频。关闭后固定输出。')}
    <div className="presets">{[[1280,720],[1920,1080],[2560,1440],[3840,2160]].map(([w,h])=><button key={w} type="button" aria-pressed={r.width===w&&r.height===h} onClick={()=>{change('render.width',w);change('render.height',h)}}>{w} × {h}</button>)}</div>
    <div className="fields">
     {field({path:'render.width',title:r.autoResolution?'最大宽度':'宽度',unit:'px',minimum:640,maximum:7680})}
     {field({path:'render.height',title:r.autoResolution?'最大高度':'高度',unit:'px',minimum:360,maximum:4320})}
     {field({path:'render.fps',title:'目标帧率',unit:'fps',minimum:15,maximum:60})}
     {field({path:'render.codec',title:'视频编码',options:{H264:'H.264 · 推荐',AV1:'AV1',VP8:'VP8',VP9:'VP9'}})}
     {field({path:'render.bitrate',title:'初始码率',unit:'kbps',minimum:1500,maximum:100000,hint:'按 WebRTC 网络反馈自适应。'})}
      {field({path:'render.minFree',title:'最小显存预留',unit:'MiB',minimum:0,maximum:131072,hint:r.minFree<1024?
       '共享单实例有可靠实测记录时，最低保留 500 MiB 和总显存 6% 中的较大值。仍须覆盖历史峰值；条件不足时沿用原保护。':
       '常规启动至少预留 1024 MiB 和总显存 10% 中的较大值。还需满足加载峰值和系统内存要求。'})}
    </div>
    <Hint>视频宽度与高度应为偶数。请选择 GPU、驱动和观看端均支持的编码方式，输出质量请用真实浏览器复核。</Hint>
     {toggle('render.autoBitrate','自动码率','镜头移动时提高编码码率，遇到丢包、延迟或带宽不足时优先降速。关闭后公网沿用 750–3600 kbps。')}
     {r.autoBitrate&&<><div className="fields">
      {cfg.defaults.render.lanKbps&&field({path:'render.lanKbps',title:'内网总带宽',unit:'kbps',minimum:1000,maximum:1000000,hint:`内网视频可分配 ${budget(r.lanKbps,r.lanUtilization)} kbps`})}
      {field({path:'render.gatewayKbps',title:'公网总出口带宽',unit:'kbps',minimum:1000,maximum:1000000,hint:`公网视频可分配 ${budget(r.gatewayKbps,r.gatewayUtilization)} kbps`})}
      {cfg.defaults.render.lanUtilization&&field({path:'render.lanUtilization',title:'内网带宽利用率',options:utilization})}
      {cfg.defaults.render.gatewayUtilization&&field({path:'render.gatewayUtilization',title:'公网带宽利用率',options:utilization})}
     </div><Hint>按实际带宽填写，1 Mbps = 1000 kbps。视频预算按各自的观看人数均分，利用率独立于输出偏好。共享同一实例时取较低上限。</Hint>
     {(r.lanUtilization===95||r.gatewayUtilization===95)&&<Hint level="warning">95% 只留 5% 给协议开销、重传和其他流量。出现卡顿或延迟时，请调回均衡或保守。</Hint>}</>}
     {(r.autoResolution||r.autoBitrate)&&(!r.autoResolution||!r.autoBitrate)&&<Hint>偏好仅作用于已开启的自动项目。</Hint>}
     {(r.autoResolution||r.autoBitrate)&&m?.motionProtocol!==1&&<Hint level="warning">需要新版 UE 程序和场景心跳。未检测到镜头运动反馈时，移动提码率不可用。</Hint>}
   </Panel>
    <Panel title="本机图形设备"><dl>
     {m?.outputWidth&&<ListRow label="当前输出 · 首个实例" value={`${m.outputWidth} × ${m.outputHeight} · ${m.fps} FPS`}/>}
     {a?.enabled&&a.aa===4?<><ListRow label="内部渲染 · TSR" value={`约 ${a.scale}% · 范围 ${a.floor}–${a.ceiling}%`}/>
      <ListRow label="特效档位" value={['低','中','高'][a.tier]??'—'}/>
      <ListRow label="GPU 耗时 / 预算" value={`${a.gpuMs>0?a.gpuMs:'—'} / ${a.budgetMs} ms`}/>
      <ListRow label="游戏 / 渲染线程" value={a.gpuMs>0?`${a.gameMs} / ${a.renderMs} ms`:'—'}/></>:
      m&&s.render?.autoResolution&&<ListRow label="内部渲染" value="未启用动态比例 · 按输出尺寸调节"/>}
     {m?.motionProtocol===1&&<ListRow label="编码范围 · 首个实例" value={`${m.cameraMoving?'移动':'静止'} · ${m.minKbps}–${m.maxKbps} kbps`}/>}
     <ListRow label="GPU 利用率" value={s.gpu?.load!=null?number(s.gpu.load)+' %':'—'}/>
    <ListRow label="渲染设备" value={s.slots[0]?.metrics?.adapter||s.gpu?.name||'等待渲染端报告'}/>
    <ListRow label="图形接口" value={s.slots[0]?.metrics?.rhi||'—'}/>
    <ListRow label="Windows 会话" value={s.slots[0]?.metrics?.windowsSession===0?'0 · 系统会话':(s.slots[0]?.metrics?.windowsSession??-1)>0?String(s.slots[0].metrics?.windowsSession)+' · 用户会话':'—'}/>
    <ListRow label="驱动版本" value={s.gpu?.driver||'—'}/>
     <ListRow label="已用显存" value={s.gpu?.total?number(s.gpu.used)+' / '+number(s.gpu.total)+' MiB':'—'}/>
     <ListRow label="可用显存" value={s.protection?.free!=null?number(s.protection.free)+' MiB':'—'}/>
    <ListRow label="编码单元利用率" value={s.gpu?.encoder!=null?number(s.gpu.encoder)+' %':'—'}/>
   </dl>{s.slots[0]?.metrics?.adapter&&!s.gpu&&<Hint>当前渲染设备没有可唯一匹配的 NVIDIA 遥测。使用同型号多卡时，请在系统中复核各卡占用。</Hint>}</Panel>
  </>;
  if(page==='session')return <>
   <Panel title="并发与实例" sub="共享视角供协同演示使用。独享视角通过额外的 GPU 实例提供互相独立的操作。">
    <div className="fields">
     {field({path:'render.policy',title:'画面分配',options:{shared:'共享视角 · 推荐',dedicated:'每位用户独享视角'}})}
     {field({path:'render.capacity',title:'最大观看人数',unit:'人',minimum:1,maximum:32})}
     {r.policy==='dedicated'&&field({path:'render.instances',title:'最大实例数',unit:'个',hint:'按连接需求逐个启动，不会一次开满。'})}
     {cfg.defaults.render.capacityMode&&field({path:'render.capacityMode',title:'资源保护策略',wide:r.policy==='shared',
      options:{...capacityModes,balanced:'均衡 · 推荐'},hint:{
       conservative:r.policy==='shared'?'为单实例启动预留更多资源。':'没有匹配的项目预算时，只运行一个实例。',
       balanced:r.policy==='shared'?'根据实测峰值和剩余资源评估单实例能否启动。':'根据启动峰值、出流帧率和剩余资源逐个评估。',
       performance:'减少额外预留，适合负载稳定的服务器。仍执行资源保护。'
      }[r.capacityMode]})}
    </div>
    {r.policy==='dedicated'&&<Hint level={estimate&&estimate.safe<r.instances?'warning':''}>
     每人独占一个 UE 实例，不会切换为共享。{estimate?'当前安全容量 '+estimate.safe+' 个，配置上限 '+r.instances+' 个。'+
      (estimate.reason||'新实例就绪并稳定后，才会评估下一次扩容。'):'正在核对资源与安全容量。'}
    </Hint>}
   </Panel>
   <Panel title="会话时限"><div className="fields">
    {field({path:'session.minutes',title:'会话有效期',unit:'分钟'})}
    {field({path:'session.idleSeconds',title:'空闲时限',unit:'秒',hint:'设为 0 即不按无操作时间释放。'})}
    {field({path:'session.graceSeconds',title:'断线保留',unit:'秒'})}
    {field({path:'session.heartbeatSeconds',title:'浏览器心跳时限',unit:'秒'})}
   </div></Panel>
  </>;
  return <>
   <Panel title="后台启动与故障恢复">
    {s.protection&&<Hint>Windows 后台开机启动在「安装与维护」单独设置。停止渲染后，重启仍保持暂停，需在运行概览解除。</Hint>}
    {toggle('service.autoStart','后台启动时自动渲染','无人值守请保持启用，并在安装与维护中安装 Windows 服务。')}
    {s.protection&&toggle('service.autoRecover','异常退出后自动恢复','仅限瞬时故障。关闭后不再重试，GPU 崩溃等严重故障始终熔断。')}
    <div className="fields">
     {s.protection&&<>
      {cfg.defaults.service.sleepMinutes!==undefined&&field({path:'service.sleepMinutes',title:'无人自动休眠',unit:'分钟',wide:true,minimum:0,
       hint:'无会话时关闭渲染，访问看板自动唤醒。填 0 关闭休眠。手动暂停或故障保护时不会唤醒。'})}
      {field({path:'service.failureLimit',title:'连续失败熔断上限',unit:'次',minimum:1,maximum:10})}
      {field({path:'service.healthySeconds',title:'健康后重置计数',unit:'秒'})}
      {field({path:'service.stableSeconds',title:'扩容前稳定期',unit:'秒'})}
      {field({path:'service.overloadSeconds',title:'严重过载持续时间',unit:'秒'})}
     </>}
     {field({path:'session.readySeconds',title:'等待 UE 就绪',unit:'秒'})}
     {field({path:'service.hangSeconds',title:'场景心跳超时',unit:'秒',hint:'需项目提供场景心跳文件。'})}
     {field({path:'service.retrySeconds',title:'首次重试间隔',unit:'秒'})}
     {field({path:'service.maxBackoff',title:'重试最长间隔',unit:'秒'})}
    </div>
   </Panel>
   <Panel title="数据与日志" sub="相对路径从数据区解析。修改目录不会自动移动原数据，历史日志保留在原位置。">
    <div className="fields">
     {field({path:'service.dataDir',title:'数据目录',pick:'dir',wide:true})}{field({path:'service.logDir',title:'日志目录',pick:'dir',wide:true})}
     {field({path:'service.retentionDays',title:'日志与会话保留',unit:'天'})}{field({path:'service.backups',title:'配置历史份数',unit:'份'})}
    </div>
   </Panel>
  </>
 }
 function normalized(){
  const config=structuredClone(draft);
  for(const [name,group]of Object.entries(config)){
   if(typeof group!=='object')continue;
   const row=group as unknown as Dict;
   for(const [key,val] of Object.entries(row)){
    if(typeof get(cfg.defaults,name+'.'+key)==='number'&&val==='')throw Error('有数字项尚未填写，请检查'+areas[name as A]+'设置。');
    if(Array.isArray(val))row[key]=val.map(t=>t.trim()).filter(Boolean)
   }
  }
  return {config,lanCode:config.network.access==='code'?password:'',turnKey:config.network.turn.length?turn:''}
 }
 async function check(save=false){
  setError('');
  await work('检查配置',async()=>{
   try{
    const input=normalized();
    const r=input.config.render,prior=cfg.cfg.render;
    const scaleUp=!!r.capacityMode&&r.policy==='dedicated'&&r.instances>1&&
     (prior.policy!=='dedicated'||r.instances>prior.instances||r.capacityMode!==prior.capacityMode);
    const capacityNote=scaleUp?'独享视角下最多运行 '+r.instances+' 个实例，按'+capacityModes[r.capacityMode]+'策略逐个检查。'+
     (r.capacityMode==='performance'?'高性能模式预留的资源较少。':''):'';
    if(save&&(mode==='save'||mode==='boot')){
     const boot=mode==='boot';
     confirm({title:boot?'下次后台启动时应用？':'仅保存配置？',accept:'确认保存',danger:scaleUp&&boot,body:capacityNote+(boot?'将覆盖待生效配置，下次后台启动时验证并应用。未暂停且已开启自动渲染时会启动 UE。':'保存为待生效配置，不改变当前运行状态。请在设置中载入并应用。'),action:async()=>{
      await api.save({...input,onBoot:boot});reset();await refresh(true);say('已保存待生效配置。')
     }});return
    }
    const report=await api.validate(input);setCheck(report);
    if(!save){say(report.issues.length?'配置可用，请核对下方提示。':'路径、端口和必要依赖检查通过。');return}
    if(!report.diff.length){reset();say('设置与当前配置一致。');return}
    const stopFirst=mode==='stop';
    const restart=report.impact==='restart';
    const groups=[...new Set(report.diff.map(item=>areas[item.split('.')[0] as A]||'访问凭据'))];
    confirm({title:stopFirst?'停止渲染后应用？':'应用设置？',accept:stopFirst?'停止并应用':'立即应用',danger:scaleUp||restart&&s.connections>0,
     body:<><p>将修改{groups.join('、')}中的 {report.diff.length} 项设置。</p>
        {capacityNote&&<p>{capacityNote}</p>}
        {!stopFirst&&!restart&&report.diff.some(x=>['render.gatewayKbps','render.lanKbps','render.streamPriority','render.lanUtilization','render.gatewayUtilization'].includes(x))&&<p>当前连接保持在线。输出偏好和带宽预算在下一轮计算时生效，提速取决于网络状况。</p>}
       {cfg.pending&&<p>现有待生效设置将归档。</p>}
       <p>{stopFirst?'将结束渲染并保持暂停，应用后不启动 UE。':restart?'将重建看板与信令，现有连接会中断。仅在渲染运行时重新启动实例；失败回退时保持暂停。':'可在线生效。名称和版本会立即更新，策略调整对后续启动或新会话生效。'}</p>
       {report.diff.some(k=>k.startsWith('network.'))&&addresses(report)}
       {report.issues.length>0&&<Hint level="warning">{report.issues.join(' ')}</Hint>}</>,
     action:async()=>{
      try{await api.apply({...input,confirm:true,stopFirst});setCheck(undefined);updateCode('');updateTurn('');await refresh(true);say('配置已生效。')}
      catch(e){setError((e as Error).message);throw e}
     }})
   }catch(e){setError((e as Error).message);setCheck(undefined);throw e}
  })
 }
 useEffect(()=>{
  const save=(e:KeyboardEvent)=>{if(e.ctrlKey&&e.key.toLowerCase()==='s'){e.preventDefault();if(changed&&!document.querySelector('dialog'))void check(true)}};
  window.addEventListener('keydown',save);return()=>window.removeEventListener('keydown',save)
 });
 const tools=async()=>{const data=await api.importConfig();if(data){reset(data);say('已载入配置预览。请另行核对证书、访问码与网关配对。')}};
 return <form ref={form} onSubmit={e=>{e.preventDefault();if(changed)void check(true)}} autoComplete="off">
  <div className="formHead">
   {route!=='project'?<PageControl options={segments[route]} value={page} change={v=>{select(v);form.current?.scrollIntoView({block:'start'})}}/>:<span className="muted">生效配置 · 版本 {cfg.cfg.schemaVersion}</span>}
   <div className="actions">
    <Tool label="导入全部配置" icon={Upload} onClick={()=>void work('导入配置',tools)}/>
    <Tool label="导出脱敏配置" icon={Download} onClick={()=>work('导出配置',async()=>{if(await api.exportConfig())say('已导出当前生效的脱敏配置。')})}/>
    <Tool label="恢复上一次配置" icon={History} disabled={!s.availableBackups} onClick={()=>confirm({title:'恢复上一次配置？',body:'将停止渲染、保持暂停并应用上一份配置。单独存储的密钥不会随配置回退。',accept:'验证并恢复',danger:true,action:async()=>{await api.rollback();await refresh(true);say('已恢复上一次配置。')}})}/>
   </div>
  </div>
  {cfg.pending&&<Hint action={<Button onClick={()=>{reset(cfg.pending!.config);setMode('apply')}}>载入待生效配置</Button>}>
   已保存 · {cfg.pending.onBoot?'下次后台启动生效':'等待手动应用'}。下方显示{changed?'编辑草稿':'当前生效配置'}。
  </Hint>}
  <div className="formBody">{route==='project'?project():route==='network'?network():render()}</div>
  <div className="savebar">
   {error&&<Hint level="warning">{error}</Hint>}
   {!error&&checked&&<Hint level={checked.issues.length?'warning':'success'}>{checked.diff.length?(checked.impact==='restart'?'需重启服务，已有会话会中断。':'可以在线应用。'):'当前路径与配置检查通过。'}{checked.issues.join(' ')}</Hint>}
   <div className="row">
    <div className="actions">
     <Button tone="quiet" icon={RotateCcw} onClick={()=>confirm({title:'载入默认设置？',body:'将当前分类中的参数恢复为随包默认值。应用前可以继续检查和修改。',accept:'载入默认值',action:async()=>{
      const changes:Partial<Deployment>=route==='project'?{project:cfg.defaults.project}:route==='network'?{network:cfg.defaults.network,ports:cfg.defaults.ports}:{render:cfg.defaults.render,session:cfg.defaults.session,service:cfg.defaults.service};
      reset({...draft,...structuredClone(changes)})
     }})}>恢复默认</Button>
     {changed?<span className="pending">{count} 项待应用</span>:<span className="saved"><Check/>已同步</span>}
    </div>
    <div className="actions">
     {changed&&<Button tone="quiet" onClick={()=>reset()}>放弃修改</Button>}
     <Button data-op="check" icon={ClipboardCheck} disabled={!!busy} onClick={()=>check()}>检查配置</Button>
     {s.protection&&<Select name="生效方式" value={mode} change={setMode} options={{apply:'保存并应用',save:'仅保存配置',boot:'下次启动生效',stop:'停止渲染后应用'}}/>}
     <Button tone="primary" data-op="apply" icon={Save} disabled={!changed||!!busy} onClick={()=>check(true)}>{mode==='save'||mode==='boot'?'保存配置':'应用设置'}</Button>
    </div>
   </div>
  </div>
 </form>
}
