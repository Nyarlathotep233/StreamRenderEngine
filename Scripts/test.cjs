'use strict';
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const tests = [
  'access-tunnel.cjs', 'auto-output.cjs', 'dashboard-bitrate.cjs',
  'gateway-share.cjs', 'render-capacity.cjs', 'render-memory.cjs',
  'render-sleep.cjs', 'p0-protection.cjs', 'console-errors.mjs', 'console-tray.mjs'
];
const root = path.resolve(__dirname, '..');
const result = spawnSync(process.execPath, [
  '--experimental-strip-types', '--test', ...tests.map(name => `Tests/${name}`)
], {
  cwd: root,
  stdio: 'inherit',
  env: {...process.env, NODE_PATH: path.join(root, 'Platform/node_modules')}
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
