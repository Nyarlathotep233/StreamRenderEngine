'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),vm=require('node:vm');
const {buildSync}=require('../Platform/node_modules/esbuild');
const source=buildSync({
 entryPoints:[path.resolve(__dirname,'../Source/Dashboard/src/stream.js')],
 bundle:true,write:false,format:'cjs',external:['pixel-streaming-client']
}).outputFiles[0].text;

for(const scope of ['gateway','local','auto'])test(`dashboard negotiates ${scope} bitrate on each connection`,async()=>{
 const offers=[];
 const client={
  Config:class {constructor({initialSettings}){offers.push(initialSettings)}},
  PixelStreaming:class {addResponseEventListener(){} addEventListener(){} disconnect(){}}
 };
 const env={module:{},require:()=>client,EventTarget,CustomEvent,URL,AbortSignal,AbortController,performance,
  location:new URL('https://example.org/'),window:new EventTarget(),setInterval:()=>0,
  document:Object.assign(new EventTarget(),{baseURI:'https://example.org/'}),setTimeout:()=>0,clearTimeout(){},
   fetch:async url=>Response.json(url.pathname==='/api/status'?{protocol:1,adaptiveVideo:scope==='auto'}:{scope:scope==='auto'?'gateway':scope,rate:scope==='auto'?{min:500,max:1800}:undefined,ws:'ws/player'})};
 vm.runInNewContext(source,env);
 const {Link}=env.module.exports;
 const link=new Link({replaceChildren(){},querySelector(){return null}});
 env.window.devicePixelRatio=1.5;
 link.parent.getBoundingClientRect=()=>({width:1280,height:720});
 assert.equal(link.viewport().width,1920);assert.equal(link.viewport().height,1080);
  await link.connect();
  assert.equal(link.viewport().adaptiveVideo,scope==='auto');
  link.setVideoMode('original');
  assert.equal(link.viewport().adaptiveVideo,false);
  link.setVideoMode('scale');
  assert.equal(link.viewport().adaptiveVideo,scope==='auto');
  assert.equal(link.videoMode,scope==='auto'?'scale':'auto');
  link.setVideoMode('invalid');
  assert.equal(link.videoMode,scope==='auto'?'scale':'auto');
  await link.connect();
 assert.equal(offers.length,2);
 for(const cfg of offers){
  assert.equal(cfg.WebRTCMinBitrate,scope==='auto'?500:scope==='gateway'?750:undefined);
  assert.equal(cfg.WebRTCMaxBitrate,scope==='auto'?1800:scope==='gateway'?3600:undefined);
 }
});
