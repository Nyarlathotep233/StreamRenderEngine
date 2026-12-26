'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const token = (n=32)=>crypto.randomBytes(n).toString('base64url');
const hash = text=>crypto.createHash('sha256').update(text).digest('hex');
const equal = (a,b)=>typeof a==='string' && typeof b==='string' && a.length<16384 && b.length<16384 && crypto.timingSafeEqual(Buffer.from(hash(a)),Buffer.from(hash(b)));
const file = (name,def)=>{try{return JSON.parse(fs.readFileSync(name,'utf8').replace(/^\uFEFF/,''))}catch(e){if(e.code==='ENOENT'&&def!==undefined)return def;throw e}};
const delay = ms=>new Promise(r=>setTimeout(r,ms));
function write(name,data){
 fs.mkdirSync(path.dirname(name),{recursive:true});
 const pending=name+'.tmp-'+token(5),fd=fs.openSync(pending,'wx',0o600);
 try{fs.writeFileSync(fd,typeof data==='string'||Buffer.isBuffer(data)?data:JSON.stringify(data,null,2)+'\n');fs.fsyncSync(fd)}
 finally{fs.closeSync(fd)}
 try{fs.renameSync(pending,name)}catch(e){fs.rmSync(pending,{force:true});throw e}
}
function under(dir,filename){
 const rel=path.relative(dir,filename);
 return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
}
function secret(filepath,make=token){
 if(!fs.existsSync(filepath))write(filepath,make());
 return fs.readFileSync(filepath,'utf8').trim();
}
function redact(text){
 return String(text).replace(/(authorization|password|passcode|secret|access.?token|api.?key|credential|cookie|tk|privateKey|pairing)[\s"':=]+[^}\n,;&]+/gi,'$1=[已隐藏]')
 .replace(/(?:eyJ[\w\-]+\.[\w\-]+\.[\w\-]+|[A-Za-z0-9_-]{42,})/g,'[已隐藏]').replace(/([A-Za-z]:[\\/]Users[\\/])[^\\/]+/gi,'$1***').replace(/-----BEGIN [\s\S]*?-----END [^-]+-----/g,'[密钥已隐藏]').replace(/[\0\r\n]/g,' ').slice(0,780)
}
function assert(ok,detail){if(!ok)throw new Error(detail)}
function logger(folder){
 const events=[];
 let current=folder;
 function log(component,level,detail){
  const row={time:new Date().toISOString(),component,level,detail:redact(detail)};
  events.push(row);if(events.length>700)events.shift();
  try{
   fs.mkdirSync(current,{recursive:true});
   const dest=path.join(current,'stream-render-'+row.time.slice(0,10)+'.jsonl');
   if(!fs.existsSync(dest)||fs.statSync(dest).size<16*1024*1024)fs.appendFileSync(dest,JSON.stringify(row)+'\n')
  }catch{}
  if(process.env.STREAM_LAB==='1')console.log(row.time,component,level,row.detail);
 }
 log.move=(dir,days)=>{
  current=dir;fs.mkdirSync(dir,{recursive:true});const cutoff=Date.now()-days*86400000;
  for(const item of fs.readdirSync(dir)){if(/^stream-render-\d{4}-\d\d-\d\d\.jsonl$/.test(item)&&Date.parse(item.slice(14,24))<cutoff)fs.rmSync(path.join(dir,item))}
 };
 log.all=()=>{
  let rows=[];
  try{for(const f of fs.readdirSync(current).filter(x=>/^stream-render-\d{4}-\d\d-\d\d\.jsonl$/.test(x)).sort().slice(-4)){
    const contents=fs.readFileSync(path.join(current,f),'utf8').split('\n').slice(-1001);
    for(const line of contents){try{if(line)rows.push(JSON.parse(line))}catch{}}
  }}catch{}
  return (rows.length?rows:events).slice(-1000)
 };
 return log
}
function checkPort(port,host='127.0.0.1'){
 return new Promise((resolve,reject)=>{
  const server=net.createServer();
  server.on('error',e=>reject(new Error(e.code==='EADDRINUSE'?'端口 '+port+' 已被占用，请修改端口或关闭占用程序。':'无法监听 '+host+':'+port+'，请检查网卡、端口保留和服务权限。'+e.code)));
  server.listen({port,host,exclusive:true},()=>server.close(resolve))
 })
}
function request(url,{method='GET',headers={},body=null,timeout=5500,ca,max=1048576,...others}={}){
 return new Promise((resolve,reject)=>{
  const req=(String(url).startsWith('https:')?https:http).request(url,{method,headers,ca,...others},res=>{
   let n=0;const buffers=[];
   res.on('data',chunk=>{n+=chunk.length;if(n>max)req.destroy(new Error('响应超过限制'));else buffers.push(chunk)});
   res.on('error',reject);
   res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(buffers)}))
  });
  req.on('error',reject);req.setTimeout(timeout,()=>req.destroy(new Error('连接超时')));req.end(body)
 })
}
async function bodyJson(req,max=65536){
 const chunks=[];let count=0;
 for await(const chunk of req){count+=chunk.length;assert(count<=max,'请求体过大');chunks.push(chunk)}
 return chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):{}
}
function respond(res,status,obj,extra={}){
 if(res.headersSent||res.destroyed)return;
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff','Cache-Control':'no-store',...extra});
 res.end(JSON.stringify(obj))
}
function bucket(limit,windowMs,maxKeys=4096){
 const counts=new Map();
 return key=>{
  const now=Date.now();let r=counts.get(key);
  if(!r||r.until<=now){r={until:now+windowMs,n:0};if(counts.size>=maxKeys)counts.delete(counts.keys().next().value);counts.set(key,r)}
  return ++r.n<=limit
 }
}
module.exports={token,hash,equal,file,write,secret,under,delay,redact,assert,logger,checkPort,request,bodyJson,respond,bucket};
