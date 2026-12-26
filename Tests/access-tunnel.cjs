'use strict';
// Local TLS termination only. No administrator rights, production keys, or UE process.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{once}=require('node:events');
const https=require('node:https'),net=require('node:net');
const {createTunnel}=require('../Platform/Product/core/tunnel.cjs');
const {start}=require('../Source/LinuxGateway/Tunnel/server.cjs');
test('paired WSS access RPC is isolated from viewer routes and tunnel status',{timeout:15000},async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'rpc-'));
 t.after(()=>fs.rmSync(home,{force:true,recursive:true}));
 const bin=process.env.OPENSSL||'openssl';
 execFileSync(bin,['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout','local.key','-out','local.crt'],{cwd:home,stdio:'ignore'});
 const tls=https.createServer({key:fs.readFileSync(path.join(home,'local.key')),cert:fs.readFileSync(path.join(home,'local.crt'))});
 tls.listen(0,'127.0.0.1');await once(tls,'listening');
 t.after(()=>tls.close());
 const host='127.0.0.1:'+tls.address().port,endpoint='wss://'+host+'/_twin/connect',publicUrl='https://'+host+'/';
 const save=(name,value)=>{const file=path.join(home,name);fs.writeFileSync(file,JSON.stringify(value));return file};
 const key=()=>crypto.randomBytes(32).toString('base64url'),device=key();
 const settings=save('settings.json',{loopbackPort:0,publicUrl,endpoint,accessMinutes:30,turnUrls:['turn:127.0.0.1:3478'],credentialSeconds:3600,relayMin:54000,relayMax:54100});
 const credentials=save('credentials.json',{deviceHash:crypto.createHash('sha256').update(device).digest('hex'),turnSecret:key(),salt:key(),readerHash:'unused'});
 const gateway=start({settings,credentials});await once(gateway.server,'listening');
 t.after(()=>gateway.close());
 tls.on('upgrade',(req,client,head)=>{
  const relay=net.connect(gateway.server.address().port,'127.0.0.1');
  relay.on('error',()=>client.destroy());client.on('error',()=>relay.destroy());
  client.on('close',()=>relay.destroy());relay.on('close',()=>client.destroy());
  relay.write(`GET ${req.url} HTTP/1.1\r\nX-Forwarded-Proto: https\r\n`);
  for(const [k,v] of Object.entries(req.headers))relay.write(`${k}: ${v}\r\n`);
  relay.write('\r\n');relay.write(head);client.pipe(relay).pipe(client)
 });
 fs.mkdirSync(path.join(home,'secrets'));save('secrets/gateway.json',{device,endpoint,publicUrl});
 const logs=[];
 let connected;
 const online=new Promise(resolve=>{connected=resolve});
 const tunnel=createTunnel({home,state:()=>({page:true}),log:(...args)=>{logs.push(args);if(tunnel.status().phase==='connecting')connected()},request:assert.fail});
 t.after(()=>tunnel.off());
 tunnel.start({endpoint,publicUrl,caFile:'local.crt'});await online;
 const reader=await tunnel.access({op:'rotate',random:true});
 const item=await tunnel.access({op:'create',minutes:7});
 assert.equal(item.code,reader.code);
 assert.equal(item.links.length,1);
 const snapshot=JSON.stringify([logs,gateway.status(),tunnel.status()]);
 for(const value of [device,item.code,item.links[0].code])assert.equal(snapshot.includes(value),false);
 assert.equal((await tunnel.access({op:'revoke',id:item.links[0].id})).links.length,0);
 tunnel.off();assert.throws(()=>tunnel.access({op:'list'}),/网关未连接/)
});
