'use strict';
const path=require('node:path'),fs=require('node:fs'),cp=require('node:child_process');
const es=require('esbuild');
if(process.versions.node!=='22.14.0')throw new Error('Require Node 22.14.0');
if(!process.argv[2])throw new Error('Provide output folder');
const root=path.resolve(process.argv[2]),services=path.join(root,'Services'),repo=path.dirname(__dirname),license=path.join(services,'Licenses');
fs.mkdirSync(license,{recursive:true});
const relay=path.join(__dirname,'Relay');
const go=(...args)=>cp.execFileSync('go.exe',args,{windowsHide:true,cwd:relay,encoding:'utf8',env:{...process.env,CGO_ENABLED:'0',GOWORK:'off',GOOS:'windows',GOARCH:'amd64'}}).trim();
go('mod','verify');
go('build','-p','5','-mod=readonly','-buildvcs=false','-trimpath','-ldflags','-s -w','-o',path.join(services,'MediaRelay.exe'),'.');
const info=go('list','-deps','-f','{{if .Module}}{{if not .Module.Main}}{{.Module.Path}}|{{.Module.Version}}|{{.Module.Dir}}{{end}}{{end}}','.');
const licenses=['MediaRelay · '+go('version'),fs.readFileSync(path.join(go('env','GOROOT'),'LICENSE'),'utf8')];
for(const row of [...new Set(info.split(/\r?\n/).filter(Boolean))].sort()){
 const [id,v,dir]=row.split('|');
 const file=fs.readdirSync(dir).find(s=>/^LICENSE(\.txt|\.md)?$/i.test(s));
 if(!file)throw Error('Missing relay license '+id);
 licenses.push('\n'+id+' '+v+'\n',fs.readFileSync(path.join(dir,file),'utf8'))
}
fs.writeFileSync(path.join(license,'MediaRelay.txt'),licenses.join('\n'));
const alias={
 '@epicgames-ps/lib-pixelstreamingcommon-ue5.7':path.join(repo,'Common/src/pixelstreamingcommon.ts'),
 '@epicgames-ps/lib-pixelstreamingsignalling-ue5.7':path.join(repo,'Signalling/src/pixelstreamingsignalling.ts')
};
const report=es.buildSync({entryPoints:[path.join(__dirname,'core/supervisor.cjs')],outfile:path.join(services,'supervisor.cjs'),platform:'node',format:'cjs',target:'node22',bundle:true,metafile:true,alias,
 banner:{js:"process.env.WS_NO_BUFFER_UTIL='1';process.env.WS_NO_UTF_8_VALIDATE='1';"},external:['bufferutil','utf-8-validate'],logLevel:'warning',legalComments:'eof'});
const manifest=[];
const packages=new Set();
for(const name of Object.keys(report.metafile.inputs)){
 let dir=path.dirname(path.resolve(name));
 while(dir!==path.dirname(dir)&&!fs.existsSync(path.join(dir,'package.json')))dir=path.dirname(dir);
 if(dir===repo||packages.has(dir)||!fs.existsSync(path.join(dir,'package.json')))continue;
 packages.add(dir);
 const {name:pkg,version,license:terms}=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
 if(!pkg)continue;
 manifest.push({name:pkg,version,license:typeof terms==='string'?terms:'see notices'});
 const notice=fs.readdirSync(dir).find(x=>/^licen[cs]e(?:\.md|\.txt)?$/i.test(x));
 const output=path.join(license,pkg.replace(/[^a-z0-9.-]/gi,'_')+'-'+version+'.txt');
 if(notice&&fs.statSync(path.join(dir,notice)).isFile())fs.copyFileSync(path.join(dir,notice),output);
 else if(pkg==='cookie-signature'){
  const notes=fs.readFileSync(path.join(dir,'Readme.md'),'utf8').split(/## License\s*/i).at(-1);
  if(!notes||!notes.includes('Copyright')||!notes.includes('Permission is hereby granted'))throw Error('Missing notice '+pkg);
  fs.writeFileSync(output,notes.replaceAll('&lt;','<').replaceAll('&gt;','>'),'utf8');
 }else if(!pkg.startsWith('@epicgames-ps/'))throw Error('Missing notice '+pkg);
}
fs.writeFileSync(path.join(license,'components.json'),JSON.stringify(manifest.sort((a,b)=>a.name.localeCompare(b.name)),null,2));
fs.copyFileSync(path.join(repo,'LICENSE.md'),path.join(license,'Epic-PixelStreaming.txt'));
fs.copyFileSync(process.execPath,path.join(services,'node.exe'));
fs.copyFileSync(path.join(path.dirname(process.execPath),'LICENSE'),path.join(license,'Node.txt'));
const fx=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319');
cp.execFileSync(path.join(fx,'csc.exe'),['/nologo','/target:winexe','/platform:x64','/optimize+','/utf8output','/codepage:65001','/r:System.ServiceProcess.dll','/r:System.Web.Extensions.dll','/out:'+path.join(services,'RenderHost.exe'),path.join(__dirname,'Host/RenderHost.cs')],{stdio:'inherit',windowsHide:true});
cp.execFileSync(path.join(fx,'csc.exe'),['/nologo','/target:exe','/platform:x64','/optimize+','/utf8output','/codepage:65001','/r:System.Web.Extensions.dll','/out:'+path.join(services,'RenderRescue.exe'),path.join(__dirname,'Host/RenderRescue.cs')],{stdio:'inherit',windowsHide:true});
console.log('Runtime',root,'packages',manifest.length);
