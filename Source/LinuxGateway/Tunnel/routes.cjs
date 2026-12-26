'use strict';
// Performs the same positive route check at both ends. Never accept a destination URL.
const allow=Object.freeze({
 '/api/status':'GET',
 '/api/session':'POST',
 '/api/heartbeat':'POST',
 '/api/release':'POST',
 '/api/interaction':'POST',
 '/ws/player':'WS'
});
const validPath=url=>typeof url==='string'&&url.length<=512&&url.startsWith('/')&&!/[\0\r\n\\%?#]|\/\/|(?:^|\/)\.\.?([/]|$)/.test(url);
function permitted(method,url){
 if(!validPath(url))return false;
 if(Object.hasOwn(allow,url))return allow[url]===method;
 return (method==='GET'||method==='HEAD')&&(url==='/'||url==='/index.html'||url==='/favicon.ico'||
  /^\/assets\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|mjs|css|png|jpg|jpeg|webp|svg|woff2|ico)$/i.test(url))
}
function wsToken(value){
 if(typeof value!=='string'||value.length>12288)return '';
 const protocols=value.split(',').map(x=>x.trim());
 if(protocols.length!==2||!protocols.includes('pixel-streaming'))return '';
 const proof=protocols.find(x=>/^ps-auth\.[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+$/i.test(x));
 return proof?proof.slice(8):''
}
module.exports={permitted,validPath,wsToken};
