// IPC keeps the message but drops the Node error's syscall, address and port fields.
export function describePortError(text:string){
 const blocked='，请检查 Windows TCP 端口排除范围和安全策略，或在「网络与网关」改用可用端口。';
 return text.replace(/\blisten (EACCES|EPERM|EADDRINUSE): [^\r\n]*? ([\da-f.:%[\]]+:\d{1,5})\b/i,
  (_,code:string,address:string)=>code.toUpperCase()==='EADDRINUSE'
   ?'端口 '+address+' 已被占用，请检查占用进程或更换端口。'
   :'Windows 拒绝监听 '+address+'（'+code+'）'+blocked);
}

export function explain(e:unknown){
 const raw=String((e as Error)?.message||'操作未能完成，请查看诊断。');
 const port=describePortError(raw);
 // checkPort already includes the component, endpoint and troubleshooting advice.
 if(port!==raw||/无法监听 .+:\d+.*\b(?:EACCES|EPERM)\b/i.test(raw))return clean(port);
 if(/EACCES|EPERM|access denied/i.test(raw))return '当前 Windows 账户无权管理。请使用安装时的管理员账户或以管理员身份打开管理器。';
 if(/AbortError|TimeoutError|timed out|aborted/i.test(raw))return '操作等待超时，请核对后台状态和端口。';
 if(/ECONNREFUSED|fetch failed|ENOENT.*controller/i.test(raw))return '未连接到本机管理服务。请检查后台状态或从安装与维护中重新启动。';
 if(/ENOENT/i.test(raw))return '所选文件不存在，请核对路径及完整性。';
 if(/JSON|Unexpected token|Unexpected end/i.test(raw))return '文件格式有误，请选择正确的 JSON 文件。';
 return clean(raw);
}
function clean(text:string){return text.replace(/[\r\n]+/g,' ').slice(0,285)}
