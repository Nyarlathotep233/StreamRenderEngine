'use strict';
const fs=require('node:fs'),path=require('node:path');
const platform=path.resolve(__dirname,'../../Platform');
const esbuild=require(path.join(platform,'node_modules/esbuild'));
const dest=path.resolve(process.argv[2] || path.join(platform,'../Build/Dashboard'));
fs.mkdirSync(path.join(dest,'assets'),{recursive:true});
// A browser receives the JS directly, without the Windows package's license directory.
const notices=[
 'Stream Render Engine player · Copyright (c) 2026 Nyarlathotep233 and Stream Render Engine contributors',
 'AGPL-3.0-only · Source: https://github.com/Nyarlathotep233/StreamRenderEngine',
 ...['../LICENSES/AGPL-3.0-only.txt','LICENSE.md','node_modules/sdp/LICENSE','node_modules/ws/LICENSE',
     'node_modules/@protobuf-ts/runtime/LICENSE','../LICENSES/protobuf-ts-BSD.txt']
  .map(file=>fs.readFileSync(path.join(platform,file),'utf8'))
].join('\n\n');
esbuild.buildSync({
 entryPoints:[path.join(__dirname,'src/main.js')],
 outfile:path.join(dest,'assets/app.js'),
 bundle:true,platform:'browser',minify:true,legalComments:'eof',charset:'utf8',
 footer:{js:'/*!\n'+notices+'\n*/'},
 target:['chrome110','edge110'],nodePaths:[path.join(platform,'node_modules')],
 alias:{
  'pixel-streaming-client':path.join(platform,'Frontend/library/src/pixelstreamingfrontend.ts'),
  '@epicgames-ps/lib-pixelstreamingcommon-ue5.7':path.join(platform,'Common/src/pixelstreamingcommon.ts')
 }
});
for(const file of ['index.html','assets/mark.svg']){
 fs.copyFileSync(path.join(__dirname,file),path.join(dest,file));
}
console.log('Player built:',dest);
