'use strict';
// Intercept all requests. This exercise covers the bundled player's access
// gate and its recovery UI without a live renderer or any external network.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const assets=path.resolve(__dirname,'../Build/Dashboard');
const url='http://127.0.0.1:18991/';
const files=new Set(['index.html','assets/app.css','assets/app.js','assets/mark.svg']);

(async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const page=await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors=[];
  let requests=0;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
   const req=route.request();
   if(req.url().startsWith(url)){
    const name=req.url().slice(url.length)||'index.html';
    if(files.has(name))return route.fulfill({path:path.join(assets,name)});
    if(name==='api/status')return route.fulfill({json:{name:'Stream Demo',scope:'local',shared:true,protocol:1,codeRequired:true}});
    if(name==='api/session'&&req.method()==='POST'){
     requests++;
     return route.fulfill({status:401,json:{code:'access',error:'请检查访问码'}});
    }
   }
   errors.push('unexpected request');
   return route.abort();
  });
  await page.goto(url);
  assert.equal(page.url(),url);
  assert.equal(await page.title(),'Stream Render Engine');
  await page.getByRole('heading',{name:'请输入内网访问码'}).waitFor();
  assert.equal(await page.locator('#title').innerText(),'Stream Demo');
  await page.getByLabel('访问码').fill('example-only');
  await page.getByRole('button',{name:'进入'}).click();
  await page.getByRole('heading',{name:'请检查访问码'}).waitFor();
  assert.equal(await page.locator('input').inputValue(),'');
  assert.equal(requests,1);
  assert.deepEqual(errors,[]);
  const snapshot=await page.locator('body').ariaSnapshot();
  assert(snapshot.includes('共享视角'));
  const dest=path.resolve(__dirname,'../Build/Checks');
  fs.mkdirSync(dest,{recursive:true});
  fs.writeFileSync(path.join(dest,'player.txt'),snapshot);
  await page.screenshot({path:path.join(dest,'player.png')});
  console.log('PASS',page.url(),await page.title(),'assets, access form and error recovery');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
