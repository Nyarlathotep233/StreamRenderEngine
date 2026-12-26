'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const {createPackageFromFiles,getRawHeader}=require('@electron/asar');
const {FuseVersion,FuseV1Options:F,flipFuses}=require('@electron/fuses');
const {NtExecutable,NtExecutableResource,Resource,Data}=require('resedit');
const esbuild=require('esbuild');
const target=process.argv[2]?path.resolve(process.argv[2]):null;
const repo=path.dirname(__dirname),desk=path.join(repo,'DesktopConsole');
const source=path.join(desk,'src'),build=path.join(desk,'build');
const compiled=path.join(build,'application'),views=path.join(compiled,'renderer');
// Electron 43 downloads its pinned binary on first use, not during npm ci.
const runtime=target?path.dirname(require('electron')):null;
const packageData=JSON.parse(fs.readFileSync(path.join(desk,'package.json'),'utf8'));
const version=packageData.version;
if(process.versions.node!=='22.14.0'||process.platform!=='win32'||process.arch!=='x64')throw Error('Windows x64 and Node.js 22.14.0 required');
const run=(cmd,args)=>cp.execFileSync(cmd,args,{stdio:'inherit',windowsHide:true});
const mkdir=dest=>fs.mkdirSync(dest,{recursive:true});
const copy=(from,to)=>{mkdir(path.dirname(to));fs.copyFileSync(from,to)};
function compile(){
 mkdir(views);
 const powershell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 run(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(desk,'scripts/create-icon.ps1'),'-Destination',build]);
 run(process.execPath,[path.join(repo,'node_modules/typescript/bin/tsc'),'-p',desk,'--noEmit','--pretty','false']);
 const options={bundle:true,charset:'utf8',legalComments:'eof',minify:true,define:{'process.env.NODE_ENV':'"production"'}};
 esbuild.buildSync({...options,entryPoints:[path.join(source,'main.ts'),path.join(source,'preload.ts')],outdir:compiled,format:'cjs',platform:'node',target:'node22',external:['electron']});
 esbuild.buildSync({...options,entryPoints:[path.join(source,'renderer.tsx')],outdir:views,jsx:'automatic',format:'iife',platform:'browser',target:'chrome130'});
 copy(path.join(source,'index.html'),path.join(views,'index.html'));
 copy(path.join(build,'icon.png'),path.join(views,'icon.png'));
 fs.writeFileSync(path.join(compiled,'package.json'),JSON.stringify({name:'stream-render-desktop',productName:'渲染服务管理器',version,main:'main.js'}));
 const permit=new Set(['main.js','preload.js','package.json','renderer/index.html','renderer/renderer.js','renderer/renderer.css','renderer/icon.png']);
 for(const name of fs.readdirSync(compiled,{recursive:true})){
  if(fs.statSync(path.join(compiled,name)).isFile()&&!permit.has(name.replaceAll('\\','/')))throw Error('Unknown desktop build input '+name)
 }
}
function patch(app,bin){
 const exe=NtExecutable.from(fs.readFileSync(path.join(runtime,'electron.exe')),{ignoreCert:true});
 const resources=NtExecutableResource.from(exe);
 const ver=Resource.VersionInfo.fromEntries(resources.entries)[0];
 const lang=ver.getAllLanguagesForStringValues()[0];
 ver.setStringValues(lang,{FileDescription:'渲染服务管理器',ProductName:'渲染服务管理器',CompanyName:'',InternalName:'RenderConsole',OriginalFilename:'RenderConsole.exe',LegalCopyright:'Includes Electron and open-source components. See licenses.'});
 ver.setProductVersion(version+'.0');ver.setFileVersion(version+'.0');
 ver.outputToResourceEntries(resources.entries);
 const ico=Data.IconFile.from(fs.readFileSync(path.join(build,'icon.ico')));
 Resource.IconGroupEntry.replaceIconsForResource(resources.entries,1,lang.lang,ico.icons.map(i=>i.data));
 const digest=crypto.createHash('sha256').update(getRawHeader(app).headerString).digest('hex');
 resources.entries.push({type:'INTEGRITY',id:'ELECTRONASAR',...lang,bin:Buffer.from(JSON.stringify([{file:'resources\\app.asar',alg:'sha256',value:digest}]))});
 resources.outputResource(exe);
 fs.writeFileSync(bin,Buffer.from(exe.generate()))
}
// Stamp only our freshly built Go relay with the version and artwork of this release.
function relayInfo(svc){
 const bin=path.join(svc,'MediaRelay.exe');
 if(!fs.existsSync(bin))return;
 const exe=NtExecutable.from(fs.readFileSync(bin));
 const resources=NtExecutableResource.from(exe);
 const ver=Resource.VersionInfo.createEmpty();
 const lang={lang:2052,codepage:1200};
 ver.lang=lang.lang;
 ver.setStringValues(lang,{FileDescription:'实时媒体中继',ProductName:'渲染服务管理器',InternalName:'MediaRelay',OriginalFilename:'MediaRelay.exe'});
 ver.setProductVersion(version+'.0',lang.lang);ver.setFileVersion(version+'.0',lang.lang);
 ver.outputToResourceEntries(resources.entries);
 const ico=Data.IconFile.from(fs.readFileSync(path.join(build,'icon.ico')));
 Resource.IconGroupEntry.replaceIconsForResource(resources.entries,1,lang.lang,ico.icons.map(i=>i.data));
 resources.outputResource(exe);
 fs.writeFileSync(bin,Buffer.from(exe.generate()))
}
async function pack(root){
 const svc=path.join(root,'Services'),d=path.join(svc,'Desktop');
 relayInfo(svc);
 const asar=path.join(d,'resources/app.asar'),bin=path.join(d,'RenderConsole.exe');
 mkdir(path.dirname(asar));
 for(const name of fs.readdirSync(runtime)){
  if(['electron.exe','resources','locales'].includes(name))continue;
  if(fs.statSync(path.join(runtime,name)).isFile())copy(path.join(runtime,name),path.join(d,name))
 }
 for(const name of ['zh-CN.pak','en-US.pak','zh-TW.pak'])copy(path.join(runtime,'locales',name),path.join(d,'locales',name));
 const files=fs.readdirSync(compiled,{recursive:true}).sort().map(n=>path.join(compiled,n));
 await createPackageFromFiles(compiled,asar,files);patch(asar,bin);
 await flipFuses(bin,{version:FuseVersion.V1,[F.RunAsNode]:false,[F.EnableCookieEncryption]:true,
  [F.EnableNodeOptionsEnvironmentVariable]:false,[F.EnableNodeCliInspectArguments]:false,
  [F.EnableEmbeddedAsarIntegrityValidation]:true,[F.OnlyLoadAppFromAsar]:true,[F.GrantFileProtocolExtraPrivileges]:false});
 const csc=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
 const vc='Renderer/Engine/Extras/Redist/en-us/vc_redist.x64.exe';
 const vcPath=path.join(root,vc);
 const digest=fs.existsSync(vcPath)?crypto.createHash('sha256').update(fs.readFileSync(vcPath)).digest('hex'):'';
 const generated=path.join(build,'BundledRuntime.cs');
 fs.writeFileSync(generated,'internal static class BundledRuntime { public const string Relative="'+vc+'", Digest="'+digest+'"; }');
 const args=['/nologo','/platform:x64','/optimize+','/utf8output','/codepage:65001','/win32icon:'+path.join(build,'icon.ico')];
 run(csc,[...args,'/target:winexe','/r:System.Windows.Forms.dll','/out:'+path.join(root,'渲染服务管理器.exe'),path.join(__dirname,'Host/Launcher.cs'),generated]);
 run(csc,[...args,'/target:exe','/r:System.ServiceProcess.dll','/r:System.Web.Extensions.dll','/out:'+path.join(svc,'ManageServer.exe'),path.join(__dirname,'Host/ManageServer.cs'),path.join(__dirname,'Host/Package.cs')]);
 for(const pkg of ['react','react-dom','scheduler','lucide-react','qrcode.react']){
  const base=path.join(repo,'node_modules',pkg);
  const lic=fs.readdirSync(base).find(f=>/^LICEN[SC]E(?:\.txt|\.md)?$/i.test(f));
  if(!lic)throw Error('Missing license '+pkg);
  copy(path.join(base,lic),path.join(svc,'Licenses',pkg+'.txt'))
 }
 copy(path.join(__dirname,'Help/使用说明.html'),path.join(root,'Config/使用说明.html'));
 console.log('Desktop '+version+' · Electron '+fs.readFileSync(path.join(runtime,'version'),'utf8').trim()+' · integrity enabled')
}
process.exitCode=1;
(async()=>{compile();if(target)await pack(target);process.exitCode=0})().catch(e=>{console.error(e.message);process.exitCode=1});
