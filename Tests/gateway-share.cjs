'use strict';
// Run with NODE_PATH pointing at Platform/node_modules if the tunnel workspace is not installed.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {once}=require('node:events'),http=require('node:http'),vm=require('node:vm');
const {start}=require('../Source/LinuxGateway/Tunnel/server.cjs');
const origin='https://test.example.org';
const token=()=>crypto.randomBytes(32).toString('base64url');
const hash=code=>crypto.createHash('sha256').update(code).digest('hex');
async function fixture(t,reader='manual'){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'edge-test-'));
 function write(name,value){
  const file=path.join(dir,name);fs.writeFileSync(file,JSON.stringify(value));return file
 }
 const code=token(),salt=token(),device=token(),deviceHash=hash(device);
 const readerHash=crypto.scryptSync(reader,salt,32).toString('hex');
 const settings=write('settings',{publicUrl:origin+'/',endpoint:'wss://test.example.org/_twin/connect',loopbackPort:0,accessMinutes:240});
 const credentials=write('credentials',{readerHash,salt,deviceHash});
 let app=start({settings,credentials});
 t.after(()=>{app.close();fs.rmSync(dir,{recursive:true,force:true})});
 await once(app.server,'listening');
 const share=extra=>write('share.json',{origin,deviceHash,readerHash,hash:hash(code),expiresAt:Date.now()+60000,...extra});
 const request=(url,data,headers={})=>new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port:app.server.address().port,path:url,method:data?'POST':'GET',
   headers:{Host:'test.example.org','X-Forwarded-Proto':'https',Origin:origin,...headers}},res=>{
    let body='';res.setEncoding('utf8');res.on('data',s=>body+=s);
    res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}))
   });
  req.on('error',reject);req.end(data)
 });
 async function manage(){
  const {WebSocket}=require('ws');
  const ws=new WebSocket('ws://127.0.0.1:'+app.server.address().port+'/_twin/connect',{
   headers:{Host:'test.example.org','X-Forwarded-Proto':'https',Authorization:'Bearer '+device}
  });
  const [hello]=await once(ws,'message');assert.equal(JSON.parse(hello).accessVersion,1);
  return async data=>{
   const id=token();
   ws.send(JSON.stringify({k:'access',id,data}));
   const [raw]=await once(ws,'message'),msg=JSON.parse(raw);
   assert.equal(msg.id,id);assert.equal(msg.k,'accessResult');
   return msg.error?null:msg.value
  }
 }
 async function restart(){
  app.close();app=start({settings,credentials});await once(app.server,'listening')
 }
 return {share,code,request,manage,restart,credentials,post:(value,headers)=>request('/_twin/login','code='+value,headers)}
}
test('share entry clears fragment before the form posts; CSP allows only the exact login script',async t=>{
 const {code,request}=await fixture(t);
 const page=await request('/_twin/login');
 const script=page.body.match(/<script>(.*?)<\/script>/s)[1];
 const digest=crypto.createHash('sha256').update(script).digest('base64');
 assert.ok(page.headers['content-security-policy'].includes(`script-src 'sha256-${digest}'`));
 const events=[];
 const input={form:{requestSubmit(){events.push(input.value)}}};
 vm.runInNewContext(script,{location:{hash:'#code='+code,pathname:'/_twin/login'},URLSearchParams,
  history:{replaceState:(_,__,path)=>events.push(path)},document:{body:{dataset:{}},getElementById:()=>input}});
 assert.deepEqual(events,['/_twin/login',code]);
 assert.equal((await request('/api/status?code='+code)).status,401);
});
test('binding a legacy reader retains its login; replacement invalidates only reader cookies',async t=>{
 const reader=token().slice(0,24);
 const {post,manage,restart,request,credentials}=await fixture(t,reader);
 const login=async code=>({Cookie:(await post(code)).headers['set-cookie'][0].split(';')[0]});
 const active=async headers=>(await request('/_twin/login',null,headers)).body.includes('data-authorized="yes"');
 const cookie=await login(reader),access=await manage();
 assert.equal((await access({op:'bind',code:reader})).code,reader);
 assert.equal(fs.readFileSync(credentials,'utf8').includes(reader),false);
 const other=await login((await access({op:'create',minutes:7})).links[0].code);
 await restart();
 const next=await manage();
 assert.equal((await next({op:'list'})).code,reader);
 assert.equal(await active(cookie),true);
 await next({op:'rotate',random:true});
 assert.equal(await active(cookie),false);assert.equal(await active(other),true);
 await restart();
 assert.equal(await active(cookie),false);assert.equal(await active(other),true)
});
test('paired access management isolates reusable shares, revokes their cookies, preserves legacy links and survives restart',async t=>{
 const {share,code,post,request,manage,restart,credentials}=await fixture(t);
 share();
 const access=await manage();
 const list=await access({op:'list'});
 assert.equal(list.code,'');assert.equal(list.links.length,1);
 assert.equal((await access({op:'bindShare',id:list.links[0].id,code})).links[0].code,code);
 assert.equal(await access({op:'create',minutes:43201}),null);
 assert.equal(await access({op:'rotate',code:'short'}),null);
 assert.equal(await access({op:'bind',code:token().slice(0,18)}),null);
 const rotated=await access({op:'rotate',random:true});
 assert.equal(rotated.links[0].code,code);
 assert.equal((await post(rotated.code)).status,303);
 assert.equal((await post('manual')).status,401);
 assert.equal((await post(code)).status,303);
 const first=(await access({op:'create',minutes:60})).links.at(-1);
 const second=(await access({op:'create',minutes:10080})).links.at(-1);
 assert.notEqual(first.code,second.code);
 const cookies=[];
 for(const entry of [first,first,second]){
  const res=await post(entry.code);assert.equal(res.status,303);
  cookies.push({Cookie:res.headers['set-cookie'][0].split(';')[0]})
 }
 assert.equal((await request('/api/public-access','{}',cookies[0])).status,404);
 for(const text of [rotated.code,first.code,second.code,code])assert.ok(!fs.readFileSync(credentials,'utf8').includes(text));
 await restart();
 const next=await manage(),current=await next({op:'list'});
 assert.equal(current.code,rotated.code);assert.equal(current.links.length,3);
 assert.equal(current.links[2].code,second.code);
 assert.equal((await next({op:'revoke',id:first.id})).links.length,2);
 assert.equal((await post(first.code)).status,401);
 assert.equal((await post(second.code)).status,303);
 for(const [i,headers] of cookies.entries()){
  const page=await request('/_twin/login',null,headers);
  assert.equal(page.body.includes('data-authorized="yes"'),i===2)
 }
 const replacement=token().slice(0,19);
 assert.equal((await next({op:'rotate',code:replacement})).code,replacement);
 assert.equal((await post(rotated.code)).status,401);
 assert.equal((await post(replacement)).status,303);
 assert.equal((await post(second.code)).status,303)
});
test('share authentication enforces expiry, scope, origin, rotation and manual fallback',async t=>{
 const {share,code,post,request}=await fixture(t);
 for(const invalid of [{expiresAt:Date.now()-1},{origin:'https://other.example.org'},{readerHash:hash(token())},{deviceHash:hash(token())}]){
  share(invalid);assert.equal((await post(code)).status,401)
 }
 share();
 assert.equal((await post(code,{Origin:'https://other.example.org'})).status,403);
 const granted=await post(code);assert.equal(granted.status,303);assert.equal(granted.headers.location,'/');
 const cookie=granted.headers['set-cookie'][0];
 assert.ok(Number(cookie.match(/Max-Age=(\d+)/)[1])<=60);
 const loggedIn=await request('/_twin/login',null,{Cookie:cookie.split(';')[0]});
 assert.match(loggedIn.body,/data-authorized="yes"/);
 const second=await post(code);
 assert.equal(second.status,303);
 assert.notEqual(second.headers['set-cookie'][0],cookie);
 fs.unlinkSync(share());
 const denied=await post(code);assert.equal(denied.status,401);assert.doesNotMatch(denied.body,/<script>/);
 assert.equal((await post('manual')).status,303);
 assert.equal((await post('manual')).status,303)
});
