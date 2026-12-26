/*! WebGL2 adaptation of AMD FidelityFX FSR 1 (EASU + RCAS).
 * https://github.com/GPUOpen-Effects/FidelityFX-FSR/blob/master/ffx-fsr/ffx_fsr1.h
 * Copyright (c) 2021 Advanced Micro Devices, Inc. All rights reserved.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
const vertex=`#version 300 es
void main(){
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.-1.,0.,1.);
}`;
const common=`#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D src;
out vec4 color;
vec3 rgb(ivec2 p){
 return texelFetch(src,clamp(p,ivec2(0),textureSize(src,0)-1),0).rgb;
}
float luma(vec3 c){return dot(c,vec3(.5,1.,.5));}
`;
// Work in the decoded video's display space. Texel fetches replace textureGather
// (unavailable in WebGL2). Clamp the reconstruction to the nearest 2x2 colors.
const easu=common+`
uniform vec2 outputSize;
vec3 edge(float up,float left,float center,float right,float down){
 vec2 d=vec2(right-left,down-up);
 vec2 span=max(abs(vec2(left,up)-center),abs(vec2(right,down)-center));
 vec2 strength=min(abs(d)/max(span,vec2(.00001)),vec2(1.));
 return vec3(d,dot(strength,strength));
}
vec4 tap(vec3 c,vec2 delta,mat2 axes,float lobe){
 vec2 p=axes*delta;
 float d=min(dot(p,p),1./lobe);
 float a=lobe*d-1.,b=.4*d-1.;
 return vec4(c,1.)*((1.5625*b*b-.5625)*a*a);
}
void main(){
 vec2 pos=gl_FragCoord.xy*vec2(textureSize(src,0))/outputSize-.5;
 ivec2 p=ivec2(floor(pos));
 vec2 f=fract(pos);
 vec3 b=rgb(p+ivec2(0,-1)),c=rgb(p+ivec2(1,-1));
 vec3 e=rgb(p+ivec2(-1,0)),v=rgb(p),g=rgb(p+ivec2(1,0)),h=rgb(p+ivec2(2,0));
 vec3 i=rgb(p+ivec2(-1,1)),j=rgb(p+ivec2(0,1)),k=rgb(p+ivec2(1,1)),l=rgb(p+ivec2(2,1));
 vec3 n=rgb(p+ivec2(0,2)),o=rgb(p+ivec2(1,2));
 vec3 grad=mix(mix(edge(luma(b),luma(e),luma(v),luma(g),luma(j)),
                   edge(luma(c),luma(v),luma(g),luma(h),luma(k)),f.x),
               mix(edge(luma(v),luma(i),luma(j),luma(k),luma(n)),
                   edge(luma(g),luma(j),luma(k),luma(l),luma(o)),f.x),f.y);
 vec2 dir=dot(grad.xy,grad.xy)<1./32768.?vec2(1.,0.):normalize(grad.xy);
 float strength=.25*grad.z*grad.z;
 float stretch=1./max(abs(dir.x),abs(dir.y));
 vec2 scale=mix(vec2(1.),vec2(stretch,.5),strength);
 mat2 axes=mat2(scale*vec2(dir.x,-dir.y),scale*vec2(dir.y,dir.x));
 float lobe=mix(.5,.21,strength);
 vec4 acc=tap(b,vec2(0,-1)-f,axes,lobe)+tap(c,vec2(1,-1)-f,axes,lobe)
  +tap(e,vec2(-1,0)-f,axes,lobe)+tap(v,-f,axes,lobe)
  +tap(g,vec2(1,0)-f,axes,lobe)+tap(h,vec2(2,0)-f,axes,lobe)
  +tap(i,vec2(-1,1)-f,axes,lobe)+tap(j,vec2(0,1)-f,axes,lobe)
  +tap(k,vec2(1,1)-f,axes,lobe)+tap(l,vec2(2,1)-f,axes,lobe)
  +tap(n,vec2(0,2)-f,axes,lobe)+tap(o,vec2(1,2)-f,axes,lobe);
 color=vec4(clamp(acc.rgb/max(.0001,acc.a),min(min(v,g),min(j,k)),max(max(v,g),max(j,k))),1.);
}`;
// RCAS with noise attenuation and reduced gain for already sharpened, compressed video.
const rcas=common+`
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy);
 p.y=textureSize(src,0).y-1-p.y;
 vec3 a=rgb(p+ivec2(0,-1)),b=rgb(p+ivec2(-1,0)),c=rgb(p),
      d=rgb(p+ivec2(1,0)),e=rgb(p+ivec2(0,1));
 vec3 lo=min(min(a,b),min(d,e)),hi=max(max(a,b),max(d,e));
 vec3 limit=min(min(lo,c)/max(hi,vec3(.0001)),(1.-max(hi,c))/max(1.-lo,vec3(.0001)));
 float mn=min(luma(c),min(min(luma(a),luma(b)),min(luma(d),luma(e))));
 float mx=max(luma(c),max(max(luma(a),luma(b)),max(luma(d),luma(e))));
 vec3 sum=a+b+d+e;
 float noise=clamp(abs(luma(.25*sum-c))/max(mx-mn,.0001),0.,1.);
 float w=-.55*(1.-.5*noise)*min(.1875,.25*min(limit.x,min(limit.y,limit.z)));
 color=vec4((c+w*sum)/(1.+4.*w),1.);
}`;

export function createScaler(gl){
 function shader(type,source){
  const s=gl.createShader(type);
  gl.shaderSource(s,source);gl.compileShader(s);
  return s
 }
 function program(fragment){
  const prog=gl.createProgram();
  for(const s of [shader(gl.VERTEX_SHADER,vertex),shader(gl.FRAGMENT_SHADER,fragment)]){
   gl.attachShader(prog,s);gl.deleteShader(s)
  }
  gl.linkProgram(prog);
  if(!gl.getProgramParameter(prog,gl.LINK_STATUS))throw Error('WebGL shader unavailable');
  return prog
 }
 function texture(){
  const t=gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D,t);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  return t
 }
 const up=program(easu),sharp=program(rcas),size=gl.getUniformLocation(up,'outputSize');
 const source=texture(),temp=texture(),target=gl.createFramebuffer();
 let fence,w=0,h=0,sw=0,sh=0;
 // No readbacks or synchronous waits in the frame loop.
 return (video,width,height)=>{
  if(fence){
   const status=gl.clientWaitSync(fence,0,0);
   if(status===gl.TIMEOUT_EXPIRED)return false;
   if(status===gl.WAIT_FAILED)throw Error('WebGL sync failed');
   gl.deleteSync(fence)
  }
  const changed=w!==width||h!==height;
  if(changed){
   gl.canvas.width=w=width;gl.canvas.height=h=height;
   gl.viewport(0,0,w,h);
   gl.bindTexture(gl.TEXTURE_2D,temp);
   gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
   gl.bindFramebuffer(gl.FRAMEBUFFER,target);
   gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,temp,0);
   if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('WebGL target unavailable')
  }
  gl.bindTexture(gl.TEXTURE_2D,source);
  const resized=sw!==video.videoWidth||sh!==video.videoHeight;
  if(resized){
   sw=video.videoWidth;sh=video.videoHeight;
   gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,video)
  }else gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,video);
  gl.bindFramebuffer(gl.FRAMEBUFFER,target);
  gl.useProgram(up);gl.uniform2f(size,w,h);gl.drawArrays(gl.TRIANGLES,0,3);
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  gl.bindTexture(gl.TEXTURE_2D,temp);
  gl.useProgram(sharp);gl.drawArrays(gl.TRIANGLES,0,3);
  if((changed||resized)&&gl.getError()!==gl.NO_ERROR)throw Error('WebGL upload failed');
  fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);gl.flush();
  if(!fence)throw Error('WebGL fence unavailable');
  return true
 }
}
