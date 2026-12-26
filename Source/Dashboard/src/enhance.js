import {createScaler} from './fsr.js';

const key='twin.gateway.video';
export const videoModes={auto:'自动增强',scale:'普通放大',original:'原有策略'};
export function videoPreference(){
 try{
  const saved=localStorage.getItem(key);
  if(Object.hasOwn(videoModes,saved))return saved
 }catch{}
 return 'auto'
}
export function saveVideoPreference(mode){
 try{localStorage.setItem(key,mode)}catch{}
}

// Keep the real video playing for decoding, statistics and pointer mapping.
// The overlay is optional: never let a graphics error break the RTC session.
export function enhance(parent,video){
 const canvas=document.createElement('canvas');
 canvas.className='videoDetail';canvas.hidden=true;
 canvas.setAttribute('aria-hidden','true');
 let gl,draw,callback,watchdog,failed=false,active=false;
 let slow=0,total=0,backlog=0,missed=0,lastPresented=0;
 let box=parent.getBoundingClientRect();
 const observer=new ResizeObserver(()=>{box=parent.getBoundingClientRect()});
 observer.observe(parent);
 const hide=()=>{canvas.hidden=true;clearTimeout(watchdog)};
 function stop(){
  active=false;hide();
  if(callback!=null)video.cancelVideoFrameCallback(callback);
  callback=null
 }
 function fallback(){
  failed=true;stop();canvas.remove();
  if(gl&&!gl.isContextLost())gl.getExtension('WEBGL_lose_context')?.loseContext();
  gl=draw=null
 }
 canvas.addEventListener('webglcontextlost',fallback);
 document.addEventListener('visibilitychange',hide);
 function frame(now,meta){
  callback=null;
  if(!active)return;
  try{
   const w=video.videoWidth,h=video.videoHeight;
   const required=Math.max(box.width/w,box.height/h)*(window.devicePixelRatio||1);
   // Bound client memory and fragment work even on high-DPI and 4K displays.
   const scale=Math.min(required,2,Math.sqrt(3840*1080/(w*h)),4096/w,4096/h);
   if(document.hidden||video.readyState<2||!w||!h||!(scale>1.05)){
    hide();slow=total=backlog=missed=lastPresented=0
   }else{
    if(!draw){
     gl=canvas.getContext('webgl2',{alpha:false,depth:false,stencil:false,antialias:false,failIfMajorPerformanceCaveat:true});
     if(!gl)return fallback();
     draw=createScaler(gl);
     parent.appendChild(canvas)
    }
    const start=performance.now();
    const ok=draw(video,Math.round(w*scale),Math.round(h*scale));
    if(ok){
     canvas.hidden=false;
     clearTimeout(watchdog);watchdog=setTimeout(hide,750)
    }
    backlog=ok?0:backlog+1;
    if(!ok||performance.now()-start>12)slow++;
    if(lastPresented)missed+=Math.max(0,meta.presentedFrames-lastPresented-1);
    lastPresented=meta.presentedFrames;
    if(backlog>=5||(++total>=45&&(slow>=12||missed>=15)))return fallback();
    if(total>=45)total=slow=missed=0
   }
   callback=video.requestVideoFrameCallback(frame)
  }catch{fallback()}
 }
 return {
  enable(on){
   if(!on){stop();lastPresented=0;return}
   if(active||failed)return;
   if(!video.requestVideoFrameCallback||!video.cancelVideoFrameCallback)return fallback();
   active=true;callback=video.requestVideoFrameCallback(frame)
  },
  status(){
   if(failed)return '性能或兼容性限制 · 普通放大';
   return canvas.hidden?'按需启用 · 原视频':`FSR 1.0 · ${canvas.width} × ${canvas.height}`
  },
  dispose(){
   observer.disconnect();document.removeEventListener('visibilitychange',hide);
   canvas.removeEventListener('webglcontextlost',fallback);fallback()
  }
 }
}
