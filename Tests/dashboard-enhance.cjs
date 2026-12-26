'use strict';
// Installed Chrome, synthetic video, no production or network access.
const {chromium}=require('playwright-core'),{buildSync}=require('../Platform/node_modules/esbuild');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const js=buildSync({entryPoints:[path.resolve(__dirname,'../Source/Dashboard/src/enhance.js')],
 bundle:true,write:false,format:'iife',globalName:'detail',legalComments:'eof'}).outputFiles[0].text;
assert(js.includes('Advanced Micro Devices'));
(async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const p=await browser.newPage({viewport:{width:2560,height:1440}});
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  const url='http://localhost/';
  await p.route(url,r=>r.fulfill({contentType:'text/html',body:`<title>Video detail test</title>
   <style>body{margin:0}div{position:relative;width:100vw;height:100vh}video,.videoDetail{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}</style>
   <div aria-label="test stream"><video autoplay muted playsinline></video></div>`}));
  await p.goto(url);assert.equal(p.url(),url);assert.equal(await p.title(),'Video detail test');
  await p.addScriptTag({content:js});
  const image=process.argv[3]?'data:image/png;base64,'+fs.readFileSync(process.argv[3]).toString('base64'):null;
  await p.evaluate(async image=>{
   const src=document.createElement('canvas');src.width=1600;src.height=900;
   const c=src.getContext('2d',{alpha:false});
   if(image){
    const im=new Image();im.src=image;await im.decode();c.drawImage(im,0,0,1600,900)
   }else{
    c.fillStyle='white';c.fillRect(0,0,1600,900);
    c.fillStyle='black';for(let i=100;i<1500;i+=8)c.fillRect(i,20,3,680)
   }
   c.fillStyle='#ff0000';c.fillRect(0,0,40,40);c.fillStyle='#0000ff';c.fillRect(0,860,40,40);
   const v=document.querySelector('video');v.srcObject=src.captureStream(30);
   setInterval(()=>c.fillRect(1599,899,1,1),34);
   await v.play();
   window.test=detail.enhance(v.parentNode,v);
   detail.saveVideoPreference('scale');if(detail.videoPreference()!=='scale')throw Error('preference');
  },image);
  async function capture(name){
   if(!process.argv[2])return;
   const base=path.join(process.argv[2],name);
   await p.screenshot({path:base+'.png'});
   fs.writeFileSync(base+'.txt',await p.locator('body').ariaSnapshot())
  }
  await capture('native');
  await p.evaluate(()=>test.enable(true));
  await p.waitForFunction(()=>test.status().includes('FSR')||test.status().includes('限制'),null,{timeout:9000});
  const state=()=>p.evaluate(()=>test.status());assert.match(await state(),/FSR.*2560 × 1440/);
  await p.waitForFunction(()=>document.querySelector('video').webkitDecodedFrameCount>60,null,{timeout:9000});
  assert.match(await state(),/FSR/);await capture('enhanced');
  await p.setViewportSize({width:1280,height:720});
  await p.waitForFunction(()=>document.querySelector('.videoDetail').hidden);
  await p.setViewportSize({width:1920,height:1080});
  await p.waitForFunction(()=>test.status().includes('1920'));
  await p.evaluate(()=>test.enable(false));
  assert.equal(await p.locator('.videoDetail:visible').count(),0);
  await p.evaluate(()=>test.enable(true));
  await p.waitForFunction(()=>test.status().includes('FSR'));
  await p.evaluate(()=>document.querySelector('.videoDetail').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
  await p.waitForFunction(()=>test.status().includes('限制'));
  assert.equal(await p.locator('.videoDetail').count(),0);
  assert(await p.locator('video').isVisible());
  await p.evaluate(()=>{
   test.dispose();
   const v=document.querySelector('video');
   HTMLCanvasElement.prototype.getContext=()=>null;
   window.noGPU=detail.enhance(v.parentNode,v);noGPU.enable(true)
  });
  await p.waitForFunction(()=>noGPU.status().includes('限制'));
  await p.evaluate(()=>noGPU.dispose());
  assert.deepEqual(errors,[]);console.log('PASS WebGL2 video, resize, preference, disable, lost context, unsupported GPU')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
