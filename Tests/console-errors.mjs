import {test} from 'node:test';
import assert from 'node:assert/strict';
import {explain} from '../Platform/DesktopConsole/src/errors.ts';

const denied='listen EACCES: permission denied 0.0.0.0:8920';
test('startup and fault protection report the blocked endpoint, not an account failure',()=>{
 for(const message of [denied,'后台初始化连续失败：'+denied,'listen EPERM: operation not permitted 127.0.0.1:18921']){
  const hint=explain(new Error(message));
  assert.ok(hint.includes(message.split(' ').at(-1)));
  assert.match(hint,/排除|保留/);
  assert.doesNotMatch(hint,/管理员/);
 }
});
test('configuration checks preserve the port role and endpoint',()=>{
 const hint=explain(new Error('看板 无法监听 0.0.0.0:8920，请检查网卡、端口保留和服务权限。EACCES'));
 assert.match(hint,/看板.*0\.0\.0\.0:8920/);
 assert.doesNotMatch(hint,/管理员/);
});
test('address in use is distinct from a denied bind',()=>{
 const hint=explain(new Error('listen EADDRINUSE: address already in use :::8920'));
 assert.match(hint,/8920/);
 assert.match(hint,/占用/);
 assert.doesNotMatch(hint,/排除|保留/);
});
test('file and management permission failures keep their original guidance',()=>{
 for(const message of ['EACCES: permission denied, open controller.json','EPERM: operation not permitted','Access denied']){
  assert.match(explain(new Error(message)),/管理员/);
 }
});
