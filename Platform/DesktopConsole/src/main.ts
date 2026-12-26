// Copyright Epic Games, Inc. All Rights Reserved.
import {app,BrowserWindow,clipboard,dialog,ipcMain,Menu,shell,protocol} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';

import type {Action,BackendState,Change,DesktopSettings,Entry,FileKind,Installation,LinkName,Snapshot} from './shared';
import {diagnosticZip} from './archive';
import {explain} from './errors';
import {createTray} from './tray';
import type {TrayAction} from './tray-state';

const execFile=promisify(cp.execFile);
const root=path.resolve(path.dirname(process.execPath),'../..');
const services=path.join(root,'Services');
const version='1.0.0';
const base=path.join(process.env.LOCALAPPDATA||app.getPath('appData'),'StreamRenderEngine');
const id=createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0,16);
const portable=path.join(base,'Portable',id);
const page='renderapp://console/index.html';
protocol.registerSchemesAsPrivileged([{scheme:'renderapp',privileges:{standard:true,secure:true}}]);
const exe=path.join(services,'ManageServer.exe');
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const unattended=process.argv.includes('--hidden-window');
let mainWindow:BrowserWindow;
let tray:ReturnType<typeof createTray>|undefined;
let portableExited=false;
let portableTask:Promise<void>|undefined;
let lastInstallation:Installation|undefined;
let lastCheck=0,auto=true,maintaining=false;
let lastError='',lastProgress='';
let lastIcon={name:'',mtime:0,value:''};
const allow=['install','upgrade','rollback','uninstall','check','start','stop','restart','repair','automatic','manual'];
const isObject=(v:unknown)=>!!v&&typeof v==='object'&&!Array.isArray(v);

app.setName('渲染服务管理器');
app.setAppUserModelId('StreamRenderEngine.Console');
fs.mkdirSync(path.join(base,'Console'),{recursive:true});
app.setPath('userData',path.join(base,'Console'));
app.disableHardwareAcceleration();
for(const flag of ['disable-background-networking','disable-component-update','disable-sync','no-first-run','disable-default-apps'])app.commandLine.appendSwitch(flag);
app.commandLine.appendSwitch('lang','zh-CN');
function readJson<T>(p:string):T{
 const f=fs.statSync(p);
 if(!f.isFile()||f.size>524288)throw Error('本地文件不是有效的配置。');
 return JSON.parse(fs.readFileSync(p,'utf8').replace(/^\ufeff/,'')) as T;
}
async function installation(force=false):Promise<Installation>{
 if(!force&&lastInstallation&&Date.now()-lastCheck<6500)return lastInstallation;
 const result=await execFile(exe,['status'],{windowsHide:true,timeout:8500,encoding:'utf8'});
 const value=JSON.parse(result.stdout.replace(/^\ufeff/,'').trim());
 if(typeof value.installed!=='boolean'||!value.home)throw Error('不能确定 Windows 服务状态。');
 lastInstallation={...value,version,localRoot:root,portableHome:portable};
 lastCheck=Date.now();return lastInstallation!;
}
function controller(inst:Installation){
 const dir=inst.installed?inst.home:portable;
 const file=path.join(dir,inst.installed?'console':'state','controller.json');
 const reg=readJson<{port:number;pid:number;root:string;scope:string}>(file);
 const expected=inst.installed?inst.current:root;
 if(!Number.isInteger(reg.port)||reg.port<1||reg.port>65535||!reg.pid||reg.scope!==(inst.installed?'service':'portable')||
   path.resolve(reg.root).toLowerCase()!==path.resolve(expected).toLowerCase())throw Error('本机服务登记与程序目录不一致。');
 try{process.kill(reg.pid,0)}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH')throw Error('管理进程已退出。')}
 const key=fs.readFileSync(path.join(dir,inst.installed?'console':'secrets','control.key'),'utf8').trim();
 return {port:reg.port,pid:reg.pid,key};
}
async function request<T>(cmd:string,data:unknown={},inst?:Installation):Promise<T>{
 const server=inst||await installation();
 const {port,key}=controller(server);
 const ms=['apply','rollback'].includes(cmd)?1900000:['restart','stop','pair','public-access','emergency','management','safe'].includes(cmd)?24000:4800;
 const result=await fetch('http://127.0.0.1:'+port+'/'+cmd,{method:'POST',redirect:'error',cache:'no-store',
  headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},body:JSON.stringify(data),signal:AbortSignal.timeout(ms)});
 const body=await result.json() as T&{error?:string};
 if(!result.ok)throw Error(body.error||'管理请求未完成。');
 return body;
}
async function startHost(inst:Installation){
 if(inst.installed||maintaining)return;
 if(portableTask)return portableTask;
 const run=async()=>{
  fs.mkdirSync(portable,{recursive:true});
  let problem='';
  const child=cp.spawn(path.join(services,'RenderHost.exe'),['--portable',portable],
   {cwd:services,detached:true,windowsHide:true,stdio:'ignore',shell:false});
  child.on('error',e=>{problem=explain(e)});
  child.on('exit',code=>{if(code!==32&&code!==0)problem='宿主未能运行。请检查 .NET Framework 4.8、目录写入权限和程序完整性。'});
  child.unref();
  for(let i=0;i<43;i++){
   await sleep(340);
   if(problem)throw Error(problem);
   try{await request('status',{},inst);return}catch{}
  }
  throw Error('未能连接便携宿主。请检查数据目录中的 logs\\host.log 和安装包完整性。');
 };
 portableTask=run().finally(()=>{portableTask=undefined});return portableTask;
}
function icon(server:BackendState){
 const {dashboard,icon}=server.project;
 if(!/^(?:assets\/)?[\p{L}\p{N}_. -]+\.(png|webp|svg|ico)$/iu.test(icon))return '';
 try{
  const dir=fs.realpathSync(path.resolve(server.root,dashboard));
  const file=fs.realpathSync(path.resolve(dir,icon));
  if(!file.toLowerCase().startsWith(dir.toLowerCase()+path.sep))return '';
  const stat=fs.statSync(file);
  if(stat.size>230000||!stat.isFile())return '';
  if(lastIcon.name===file&&lastIcon.mtime===stat.mtimeMs)return lastIcon.value;
  const ext=path.extname(file).slice(1).toLowerCase();
  const mime=ext==='svg'?'svg+xml':ext==='ico'?'x-icon':ext;
  const value='data:image/'+mime+';base64,'+fs.readFileSync(file).toString('base64');
  lastIcon={name:file,mtime:stat.mtimeMs,value};return value
 }catch{return ''}
}
async function readStatus(passive=false):Promise<Snapshot>{
 const inst={...await installation()};
 if(maintaining){
  try{const v=readJson<{message:string;at:string}>(path.join(inst.home,'console','maintenance.json'));
   if(Date.now()-Date.parse(v.at)<180000)lastProgress=v.message
  }catch{}
  inst.message=lastProgress;
 }
 try{
  const state=await request<BackendState>('status',{},inst);
  auto=false;lastError='';portableExited=false;
  if(!passive)state.icon=icon(state);
  return {server:state,install:inst};
 }catch(e){
  if(!passive&&auto&&!inst.installed&&!maintaining){
   auto=false;
   void startHost(inst).catch(err=>{lastError=explain(err)});
  }
  inst.phase=portableTask?'initializing':!inst.installed&&portableExited&&!fs.existsSync(path.join(portable,'state','controller.json'))?'stopped':'offline';
  inst.adminError=portableTask?'正在启动私有后台':lastError||explain(e);
  return {install:inst}
 }
}
async function launch(){
 const inst=await installation(true);
 if(inst.installed){
  if(inst.status!=='Running')throw Error('后台服务未运行。请从安装与维护中启动 Windows 服务。');
 }else{
  try{await request('status',{},inst)}catch{lastError='';await startHost(inst)}
 }
 await request('start',{},inst);
}
async function choose(kind:FileKind){
 const types:Record<FileKind,string[]>={dir:[],exe:['exe'],image:['svg','webp','png','ico'],html:['html','htm'],cert:['pem','cer','crt'],key:['key','pem'],json:['json'],upgrade:[]};
 const group=Object.hasOwn(types,kind)?types[kind]:null;
 if(!group)throw Error('不支持此文件类型。');
 const answer=await dialog.showOpenDialog(mainWindow,{title:kind==='upgrade'?'选择完整的 Windows 运行目录':group.length?'选择文件':'选择目录',
  properties:group.length?['openFile','dontAddToRecent']:['openDirectory','dontAddToRecent'],
  filters:group.length?[{name:'可用文件',extensions:group}]:[]});
 return answer.canceled?'':answer.filePaths[0];
}
function now(){return new Date().toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','-')}
async function save(type:'zip'|'json',name:string,b:Buffer|string){
 const answer=await dialog.showSaveDialog(mainWindow,{title:'导出'+name,defaultPath:name+'-'+now()+'.'+type,filters:[{name,extensions:[type]}],properties:['showOverwriteConfirmation','dontAddToRecent']});
 if(answer.canceled||!answer.filePath)return '';
 await fs.promises.writeFile(answer.filePath,b);
 return answer.filePath;
}
async function collectDiagnostics(){
 const data=await request<{logs:Entry[];[key:string]:unknown}>('diagnostics');
 return save('zip','渲染服务诊断',diagnosticZip(data));
}
async function stopPortable(inst:Installation){
 if(inst.installed)throw Error('请在安装与维护中管理常驻服务。');
 auto=false;
 await request('quit',{},inst);
 for(let i=0;i<55;i++){
  await sleep(300);
  if(!fs.existsSync(path.join(portable,'state','controller.json'))){portableExited=true;return}
 }
 throw Error('停止便携宿主超时，已取消后续操作。');
}
async function maintenance(op:Action,source?:string){
 if(maintaining||!allow.includes(op))throw Error('已有操作正在进行，或操作无效。');
 const current=await installation(true);
 if(op==='install'&&current.installed)throw Error('服务已经安装。');
 if(!['install','check'].includes(op)&&!current.installed)throw Error('尚未安装本机服务。');
 if(op==='upgrade'&&(!source||!path.isAbsolute(source)||source.includes('"')||source.startsWith('\\\\')))throw Error('请选择新版本的本地程序目录。');
 maintaining=true;lastProgress='正在准备离线维护操作。';
 let restart=false;
 try{
  if(op==='install'){
   let found=false;
   try{await request('status',{},current);found=true}catch{}
   if(found){await stopPortable(current);restart=true}
  }
  const info:Record<number,string>={
   15:'离线目录缺失或文件与清单不符。请从原总包重新解压并核对 SHA-256。',
   18:'另一项服务维护操作仍在进行。',20:'已取消管理员授权，系统未作变更。',
   21:'无法发起授权，请使用本机管理员账户。',
   22:'目录授权失败，请核实安装路径与数据目录权限。',
   23:'服务已安装但尚未就绪。请打开诊断检查 GPU、驱动、端口和账户权限。',
   24:'新版本启动失败，已恢复原版本。',25:'操作未完成。请查看维护日志及 Windows 服务管理器。'
  };
  let rc=0;
  try{
   await execFile(exe,[op,...(op==='upgrade'&&source?[source]:[])],{windowsHide:true,timeout:3900000,encoding:'utf8'})
  }catch(e){rc=Number((e as {code:number}).code)||25}
  const next=await installation(true);
  auto=false;
  if(restart&&!next.installed&&rc){maintaining=false;await startHost(next)}
  if(rc)throw Error(info[rc]||'操作未完成，返回码 '+rc);
  lastError=op==='uninstall'?'后台服务已卸载，程序、项目和配置已保留。':'';
  return op==='check'?'运行目录与文件清单一致。':op==='uninstall'?lastError:'操作完成，已重新读取服务状态。'
 }finally{maintaining=false;lastProgress='';lastCheck=0}
}
function registerIpc(){
 function handle(channel:string,work:(...args:any[])=>unknown){
  ipcMain.handle(channel,async(event,...args)=>{
   if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents||
    event.senderFrame!==mainWindow.webContents.mainFrame||event.senderFrame.url!==page)
    return {ok:false,error:'来源无效。'};
   try{return {ok:true,value:await work(...args)}}catch(e){return {ok:false,error:explain(e)}}
  })
 }
 handle('backend:get-status',async()=>{
  const snapshot=await readStatus();
  tray?.update(snapshot);
  return snapshot
 });
 handle('backend:start',launch);
 handle('backend:protect',(op:string)=>{
  if(!['emergency','safe','management','resume'].includes(op))throw Error('操作无效');
  return request(op,{confirm:true},lastInstallation)
 });
 handle('settings:assess',render=>request('assess',{render}));
 for(const cmd of ['stop','restart'])handle('backend:'+cmd,(force:boolean)=>request(cmd,{confirm:force===true}));
 handle('backend:shutdown',async()=>stopPortable(await installation(true)));
 handle('backend:end',(id:string)=>request('end',{id}));
 handle('backend:logs',()=>request('logs'));
 handle('backend:diagnostics',collectDiagnostics);
 handle('settings:read',()=>request('settings'));
 for(const cmd of ['validate','apply','save'])handle('settings:'+cmd,(v:Change)=>{
  if(!isObject(v)||!isObject(v.config))throw Error('缺少配置。');
  return request(cmd==='validate'?'check':cmd,v)
 });
 handle('settings:rollback',()=>request('rollback',{confirm:true}));
 handle('settings:import',async()=>{
  const name=await choose('json');if(!name)return null;
  return request('migrate',{config:readJson(name)})
 });
 handle('settings:export',async()=>save('json','渲染服务配置',JSON.stringify(await request('export'),null,2)+'\n'));
 handle('files:choose',choose);
 handle('gateway:pair',async(file:string,ca:string)=>{
  if(!file||!path.isAbsolute(file)||!file.toLowerCase().endsWith('.json')||file.startsWith('\\\\'))throw Error('请选择本机的一次性邀请 JSON 文件。');
  const invite=readJson(file);
  if(ca){
   if(!path.isAbsolute(ca)||ca.startsWith('\\\\')||!/\.(pem|crt|cer)$/i.test(ca)||fs.statSync(ca).size>24000)throw Error('请提供本地 PEM 格式信任链。');
   const bundle=fs.readFileSync(ca,'utf8');
   if(bundle.includes('PRIVATE')||!bundle.includes('CERTIFICATE'))throw Error('信任链只允许包含公开证书。');
   return request('pair',{invite,caPem:bundle})
  }
  return request('pair',{invite})
 });
 handle('gateway:unpair',()=>request('unpair'));
 handle('gateway:reconnect',()=>request('reconnect'));
 handle('gateway:access',data=>request('public-access',data));
 handle('service:maintenance',maintenance);
 handle('navigation:show-route',async(route:LinkName)=>{
  if(!['local','share','external'].includes(route))throw Error('链接无效。');
  const state=await request<BackendState>('status'),url=new URL(state.links[route]);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('未生成有效的公开链接。');
  await shell.openExternal(url.href)
 });
 handle('desktop:copy',(text:string)=>{
  if(typeof text!=='string'||text.length>524288)throw Error('内容过长，请选择导出。');
  clipboard.writeText(text);
 });
 handle('desktop:folder',async(kind:string)=>{
  const inst=await installation(),folder=inst.installed?inst.current:root;
  const locations:Record<string,string>={root:folder,home:inst.installed?inst.home:portable,manual:path.join(root,'Config','使用说明.html')};
  if(kind==='logs')locations.logs=(await request<DesktopSettings>('settings')).paths.logs;
  if(!Object.hasOwn(locations,kind))throw Error('目录无效。');
  const target=locations[kind];
  if(kind!=='manual'&&!fs.statSync(target).isDirectory())throw Error('目录无效。');
  const error=await shell.openPath(target);
  if(error)throw Error('无法打开目录或帮助文件。请核对系统权限。');
 });
 handle('desktop:quit',async(stop:boolean)=>{
  if(stop===true)await stopPortable(await installation());
  app.quit()
 });
}
async function createWindow(){
 const first=!mainWindow;
 const win=mainWindow=new BrowserWindow({
  width:1328,height:868,minWidth:780,minHeight:568,show:false,backgroundColor:'#f5f7fb',
  icon:path.join(__dirname,'renderer','icon.png'),autoHideMenuBar:true,title:'渲染服务管理器',
  webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,backgroundThrottling:!unattended,preload:path.join(__dirname,'preload.js'),devTools:unattended&&app.commandLine.hasSwitch('remote-debugging-port'),spellcheck:false}
 });
 Menu.setApplicationMenu(null);
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 win.webContents.on('will-navigate',event=>event.preventDefault());
 if(first)configureSession(win.webContents.session);
 win.on('close',e=>{
  if(maintaining){e.preventDefault();if(!unattended)dialog.showMessageBoxSync(win,{type:'info',title:'渲染服务管理器',message:'安装维护正在进行，请完成后关闭。'})}
 });
 await win.loadURL(page);
 if(!unattended&&!win.isDestroyed())win.show();
}
function configureSession(session:Electron.Session){
 session.on('will-download',e=>e.preventDefault());
 session.setPermissionRequestHandler((_wc,_p,cb)=>cb(false));
 session.setPermissionCheckHandler(()=>false);
 const allowed=new Map([['/index.html','text/html; charset=utf-8'],['/renderer.js','text/javascript; charset=utf-8'],['/renderer.css','text/css; charset=utf-8'],['/icon.png','image/png']]);
 protocol.handle('renderapp',d=>{
  const u=new URL(d.url),type=allowed.get(u.pathname);
  if(d.method!=='GET'||u.host!=='console'||!type)return new Response('',{status:404});
  const bytes=new Uint8Array(fs.readFileSync(path.join(__dirname,'renderer',u.pathname.slice(1))));
  return new Response(bytes,{headers:{'Content-Type':type,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'}});
 });
 session.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith('renderapp://console/')&&!d.url.startsWith('data:')}));
}
function openManager(){
 if(!mainWindow||mainWindow.isDestroyed()){
  void createWindow().catch(e=>dialog.showErrorBox('打开管理器失败',explain(e)));
  return
 }
 if(mainWindow.isMinimized())mainWindow.restore();
 mainWindow.show();mainWindow.focus()
}
async function trayCommand(op:TrayAction,source:Snapshot){
 const inst=source.install;
 // Stop uses the same out-of-band path as the dashboard, even during a configuration change.
 if(op==='stop'){await request('stop',{confirm:true},inst);return}
 const current=await installation(true);
 if(inst.installed!==current.installed||inst.current!==current.current||
    controller(current).pid!==source.server?.pid)throw Error('管理后台已切换，请核对最新状态后重试。');
 if(op==='quitPortable')return stopPortable(current);
 if(op==='stopService'){await maintenance('stop');return}
 if(op==='resume'){
  const now=await request<BackendState>('status',{},current);
  if(now.pid!==source.server.pid||now.protection?.trip!==source.server.protection?.trip)
   throw Error('保护状态已变化，请重新查看原因。');
  await request('resume',{confirm:true},current)
 }else await request('start',{},current)
}
if(!app.requestSingleInstanceLock()){app.quit()}else{
 app.on('second-instance',(_event,args)=>{
  if(!unattended&&!args.includes('--tray')&&!args.includes('--hidden-window'))openManager()
 });
 app.on('window-all-closed',()=>{if(!tray)app.quit()});
 app.on('will-quit',()=>tray?.close());
 app.whenReady().then(async()=>{
  registerIpc();
  if(!unattended){
   try{
    tray=createTray({read:()=>readStatus(true),open:openManager,quit:()=>app.quit(),execute:trayCommand,explain})
   }catch(e){dialog.showErrorBox('系统托盘不可用',explain(e))}
   if(process.argv.includes('--tray')){
    if(!tray)app.quit();
    return
   }
  }
  await createWindow()
 }).catch(e=>{
  if(!unattended)dialog.showErrorBox('渲染服务管理器',explain(e));
  app.exit(1)
 })
}
