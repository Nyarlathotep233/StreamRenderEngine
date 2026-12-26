import type {Entry} from './shared';

export function diagnosticZip(data:{logs:Entry[];[key:string]:unknown}):Buffer{
 const {logs,timeline,...report}=data;
 return archive({'运行时序.json':JSON.stringify(timeline??{},null,2),'状态.json':JSON.stringify(report,null,2),'诊断日志.txt':logs.map(v=>[v.time,v.level,v.component,v.detail].join('\t')).join('\r\n'),
  '说明.txt':'状态及日志不包含访问码。运行时序以 UTC 记录本次后台进程的渲染心跳、显存、浏览器回报帧数、会话短标识和可获取的 Windows 会话事件。系统启动时间由运行时长估算。可与浏览器导出的连接记录对照。分享前请检查自定义业务信息。'});
}
import {crc32,deflateRawSync} from 'node:zlib';
// Small UTF-8 ZIP for the in-memory, filtered diagnostics only. No traversal of the data directory.
export function archive(files:Record<string,string>):Buffer{
 const chunks:Buffer[]=[],directory:Buffer[]=[];
 let offset=0;
 const d=new Date();
 const time=(d.getHours()<<11)+(d.getMinutes()<<5)+(d.getSeconds()>>1);
 const date=((d.getFullYear()-1980)<<9)+((d.getMonth()+1)<<5)+d.getDate();
 for(const [name,text] of Object.entries(files)){
  const key=Buffer.from(name),data=Buffer.from('\ufeff'+text),packed=deflateRawSync(data);
  const local=Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);
  local.writeUInt16LE(0x800,6);local.writeUInt16LE(8,8);
  local.writeUInt16LE(time,10);local.writeUInt16LE(date,12);local.writeUInt32LE(crc32(data),14);
  local.writeUInt32LE(packed.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(key.length,26);
  const index=Buffer.alloc(46);
  index.writeUInt32LE(0x02014b50);index.writeUInt16LE(20,4);local.copy(index,6,4,30);index.writeUInt32LE(offset,42);
  chunks.push(local,key,packed);directory.push(index,key);
  offset+=local.length+key.length+packed.length;
 }
 const list=Buffer.concat(directory),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(directory.length/2,8);end.writeUInt16LE(directory.length/2,10);
 end.writeUInt32LE(list.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...chunks,list,end]);
}
