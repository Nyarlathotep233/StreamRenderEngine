'use strict';
const path=require('node:path'),fs=require('node:fs'),cp=require('node:child_process'),crypto=require('node:crypto');
const root=path.resolve(process.argv[2]||'');
if(!process.argv[2]||!fs.existsSync(path.join(root,'Services/ManageServer.exe')))throw Error('Provide a staged Windows product folder');
async function hash(file){
 const h=crypto.createHash('sha256');
 for await(const part of fs.createReadStream(file))h.update(part);
 return h.digest('hex')
}
async function run(){
 const list=[];
 const allowed=new Set(['Services','Dashboard','Renderer','Config','渲染服务管理器.exe']);
 for(const name of fs.readdirSync(root,{recursive:true}).sort()){
  const filename=name.replaceAll('\\','/'),p=path.join(root,name),item=fs.lstatSync(p);
  if(item.isSymbolicLink()||!allowed.has(filename.split('/')[0]))throw Error('Unexpected path '+filename);
  if(item.isDirectory()||filename==='Config/release.sha256')continue;
  if(!item.isFile()||/(^|\/)(secrets|state|saved|backups|logs|node_modules|\.env|\.git)(\/|$)|\.(pdb|key|pem|log|pfx|sqlite|bak|tmp|dmp|db)$/i.test(filename))throw Error('Unexpected data '+filename);
  list.push(await hash(p)+'  '+filename)
 }
 fs.writeFileSync(path.join(root,'Config/release.sha256'),list.join('\n')+'\n','utf8');
 cp.execFileSync(path.join(root,'Services/ManageServer.exe'),['check'],{windowsHide:true,stdio:'inherit'})
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
