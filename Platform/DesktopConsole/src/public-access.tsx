import React,{useEffect,useState} from 'react';
import {Copy,Eye,EyeOff,Plus,QrCode,RefreshCw} from 'lucide-react';
import {QRCodeSVG} from 'qrcode.react';
import {api,Button,Hint,Panel,Select,useConsole,useCopy} from './ui';
import type {PublicAccess,PublicChange} from './shared';

const durations={'60':'1 小时','1440':'1 天','10080':'7 天','43200':'30 天',custom:'自定义'};
function remaining(ms:number){
 const minutes=Math.ceil(ms/60000);
 if(minutes<60)return minutes+' 分钟';
 return Math.floor(minutes/60)+' 小时 '+minutes%60+' 分钟'
}
export function PublicAccessPanel({origin,blocked}:{origin:string;blocked:boolean}){
 const {busy,say,confirm,work}=useConsole(),copy=useCopy();
 const [data,setData]=useState<PublicAccess>(),[show,reveal]=useState(false),[qr,setQR]=useState('');
 const [input,setInput]=useState(''),[duration,setDuration]=useState('1440'),[custom,setCustom]=useState('120');
 const [now,setNow]=useState(Date.now);
 const minutes=Number(duration==='custom'?custom:duration);
 const locked=blocked||!!busy;
 const entry=origin+'_twin/login#code=';
 useEffect(()=>{
  if(!data)return;
  const timer=setInterval(()=>setNow(Date.now()),10000);
  const hide=()=>{reveal(false);setQR('')};
  window.addEventListener('blur',hide);
  return()=>{clearInterval(timer);window.removeEventListener('blur',hide)}
 },[data]);
 async function request(change:PublicChange){
  const next=await api.publicAccess({...change,origin});
  setData(next);setNow(Date.now());setInput('');reveal(false);setQR('');
  if(change.op!=='list')say('公网访问设置已更新。')
 }
 const run=(change:PublicChange)=>work('读取或更新公网访问',()=>request(change));
 function rotate(random:boolean){
  confirm({title:'更换长期访问码？',danger:true,accept:'确认更换',body:'旧长期链接立即失效。长期登录及升级前无法区分来源的会话将退出，临时链接仍可用。',action:()=>request({op:'rotate',random,code:random?undefined:input})})
 }
 function bind(id?:string){
  if(input.includes('#')&&!input.startsWith(entry))return say('请粘贴当前网关的自动登录链接。',true);
  const code=input.startsWith(entry)?input.slice(entry.length):input;
  return run({op:id?'bindShare':'bind',code,id})
 }
 function share(id:string,code:string){
  return <div className="actions wrap">
   <Button disabled={locked} icon={Copy} onClick={()=>copy(entry+code,'已复制自动登录链接')}>复制链接</Button>
   <Button disabled={locked} icon={QrCode} aria-pressed={qr===id} onClick={()=>setQR(qr===id?'':id)}>{qr===id?'收起二维码':'二维码'}</Button>
   {qr===id&&<div className="shareQR"><QRCodeSVG value={entry+code} size={196} marginSize={4} level="M" title="自动登录二维码"/></div>}
  </div>
 }
 const live=data?.links.filter(x=>x.expiresAt>now)||[];
 return <Panel title="公网访问管理" cls="publicAccess" sub="仅限本机管理。持有链接或二维码即可重复登录，请妥善保管。" action={
  <Button disabled={locked} icon={RefreshCw} onClick={()=>run({op:'list'})}>{data?'刷新列表':'读取访问设置'}</Button>}>
  {!data?<Hint>通过已配对的网关读取。访问码和链接不会写入配置导出或诊断报告。</Hint>:<>
   <div className="shareLine"><div><b>长期访问码</b>
    {data.code?<div className="actions"><code>{show?data.code:'••••••••••••'}</code>
     <Button icon={show?EyeOff:Eye} onClick={()=>reveal(!show)}>{show?'隐藏':'查看'}</Button>
     <Button icon={Copy} onClick={()=>copy(data.code,'已复制访问码')}>复制码</Button></div>:<p>旧码仍有效。粘贴原码或原链接后验证，即可查看和复制。</p>}
   </div>{data.code&&share('reader',data.code)}</div>
   <div className="field"><b>修改访问码或关联旧链接</b>
    <input type="password" aria-label="访问码或旧链接" autoComplete="new-password" value={input} maxLength={512} onChange={e=>setInput(e.target.value.trim())} placeholder="粘贴旧链接，或填写新访问码"/>
    <p>新码使用 12–96 位字母、数字、下划线或短横线。43 位保留给临时链接。</p>
   </div>
   <div className="actions wrap">
    {!data.code&&<Button disabled={locked||!input} onClick={()=>bind()}>验证原码</Button>}
    <Button disabled={locked||!/^[\w-]{12,96}$/.test(input)||input.length===43} onClick={()=>rotate(false)}>更换长期码</Button>
    <Button disabled={locked} onClick={()=>rotate(true)}>随机生成并更换</Button>
   </div>
   <div className="shareLine"><b>临时分享 · {live.length}</b><div className="actions wrap">
    <Select name="有效期" value={duration} options={durations} change={setDuration}/>
    {duration==='custom'&&<><input aria-label="有效分钟数" type="text" inputMode="numeric" value={custom} onChange={e=>setCustom(e.target.value)}/>分钟</>}
    <Button icon={Plus} tone="primary" disabled={locked||!Number.isInteger(minutes)||minutes<1||minutes>43200||!/^\d+$/.test(duration==='custom'?custom:duration)} onClick={()=>run({op:'create',minutes})}>创建链接</Button>
   </div></div>
   {duration==='custom'&&<p>请输入 1–43,200 分钟，最长 30 天。</p>}
   {!live.length&&<p>暂无有效的临时链接。</p>}
   {live.slice().reverse().map(x=><div className="shareLine" key={x.id}>
    <div><b>分享 {x.id.slice(-6)} · 剩余 {remaining(x.expiresAt-now)}</b><p>{new Date(x.expiresAt).toLocaleString('zh-CN',{hour12:false})} 到期</p></div>
    {x.code?share(x.id,x.code):<Button disabled={locked||!input} onClick={()=>bind(x.id)}>验证旧链接</Button>}
    <Button disabled={locked} tone="linkDanger" onClick={()=>confirm({title:'撤销这条临时链接？',body:`分享 ${x.id.slice(-6)} 将停止登录，关联的新会话将退出。其他链接不受影响。`,accept:'撤销链接',danger:true,action:()=>request({op:'revoke',id:x.id})})}>撤销</Button>
   </div>)}
  </>}
 </Panel>
}
