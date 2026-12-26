'use strict';
// Compose clean runtime bits. Reads only the Packaging/Shipping output and this source tree.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),project=path.resolve(root,'Source/Dashboard');
if(process.argv.length!==4)throw Error('node Scripts/stage-windows.cjs <Win64 cook dir> <new WindowsServer output>');
const cooked=path.resolve(process.argv[2]),dst=path.resolve(process.argv[3]);
const meta=JSON.parse(fs.readFileSync(path.join(project,'project.json'),'utf8'));
const platform=path.join(root,'Platform');
const ui=JSON.parse(fs.readFileSync(path.join(platform,'DesktopConsole/package.json'),'utf8'));
const v=fs.readFileSync(path.join(root,'Source/LinuxGateway/VERSION'),'utf8').trim();
assert(meta.project.version&&ui.version===v,'Check component versions before publishing');
const game=meta.project.executable.split('/')[1];
assert(/^[A-Za-z][A-Za-z0-9_]*$/.test(game) && meta.project.executable===`Renderer/${game}/Binaries/Win64/${game}-Win64-Shipping.exe`,'Expected a Win64 Shipping project');
assert(fs.readFileSync(path.join(root,'Source/LinuxGateway/Tunnel/routes.cjs')).equals(fs.readFileSync(path.join(platform,'Product/core/routes.cjs'))),'Gateway routes disagree');
assert(!fs.existsSync(dst),'Output directory must not already exist');
assert(!dst.startsWith(cooked+path.sep),'Output directory must be outside Shipping archive');
assert(fs.existsSync(path.join(cooked,meta.project.executable.replace(/^Renderer\//,''))),'Select the cooked Windows folder');
const renderer=path.join(dst,'Renderer');
fs.mkdirSync(path.join(dst,'Config'),{recursive:true});
const run=(...args)=>cp.execFileSync(process.execPath,args,{cwd:root,windowsHide:true,stdio:'inherit'});
fs.copyFileSync(path.join(project,'project.json'),path.join(dst,'Config/project.json'));
for(const rel of fs.readdirSync(cooked,{recursive:true})){
 const f=path.join(cooked,rel);
 const s=fs.lstatSync(f);
 if(s.isSymbolicLink())throw Error('Link in Shipping tree '+rel);
 if(!s.isFile())continue;
 const n=rel.replaceAll('\\','/');
 // UAT manifests, editor WebServers downloaders, ARM64 and D3D debug layers are not runtime inputs.
 if(/(^|\/)(Samples|Saved|Intermediate|DerivedDataCache|Backup[s]?|\.git|Logs|WebServers)(\/|$)/i.test(n)||
    /(^Manifest_.*\.txt$|\.(pdb|sh|bat|cmd|log|tmp|bak|ps1|dmp|pfx|pem|key|db)$|vc_redist\.arm64\.exe$|d3d12SDKLayers\.dll$)/i.test(n))continue;
 if(!n.startsWith('Engine/')&&!n.startsWith(game+'/')&&n!==game+'.exe'&&n!=='NOTICES.txt')throw Error('Unexpected archive entry '+n);
 const target=path.join(renderer,rel);
 fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(f,target)
}
for(const ext of ['.utoc','.ucas','.pak']){
 const folder=path.join(renderer,game,'Content/Paks');
 if(!fs.readdirSync(folder).some(s=>s.endsWith(ext)))throw Error('Missing game data '+ext)
}
run('Platform/Product/build-runtime.cjs',dst);
run('Platform/Product/build-console.cjs',dst);
run('Source/Dashboard/build.cjs',path.join(dst,'Dashboard'));
const licenses=path.join(dst,'Services/Licenses');
fs.copyFileSync(path.join(root,'LICENSE'),path.join(licenses,'StreamRenderEngine.txt'));
fs.copyFileSync(path.join(root,'THIRD_PARTY.md'),path.join(licenses,'THIRD_PARTY.md'));
fs.mkdirSync(path.join(licenses,'LICENSES'),{recursive:true});
for(const file of ['AGPL-3.0-only.txt','MIT.txt','protobuf-ts-BSD.txt']){
 fs.copyFileSync(path.join(root,'LICENSES',file),path.join(licenses,'LICENSES',file));
}
for(const name of ['sdp','@protobuf-ts/runtime']){
 const dir=path.join(platform,'node_modules',name);
 const lic=fs.readdirSync(dir).find(s=>/^licen[sc]e(\.(txt|md))?$/i.test(s));
 if(!lic)throw Error('Missing notice for '+name);
 fs.copyFileSync(path.join(dir,lic),path.join(licenses,name.replace(/[^\w.-]/g,'_')+'.txt'));
}
run('Platform/Product/release.cjs',dst);
console.log('Ready',dst,ui.version,'project',meta.project.version,'protocol',meta.project.protocol);
