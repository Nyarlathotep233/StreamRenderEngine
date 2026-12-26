"""Construct the Debian 12 x86-64 systemd package from pinned dependencies."""
import argparse,hashlib,json,os,shutil,subprocess as sp,tarfile,sys,urllib.request
from pathlib import Path
P=Path(__file__).resolve().parent
DEPS={
'node-v22.14.0-linux-x64.tar.xz':('69b09dba5c8dcb05c4e4273a4340db1005abeafe3927efda2bc5b249e80437ec','https://nodejs.org/dist/v22.14.0/'),
'caddy_2.11.2_linux_amd64.tar.gz':('94391dfefe1f278ac8f387ab86162f0e88d87ff97df367f360e51e3cda3df56f','https://github.com/caddyserver/caddy/releases/download/v2.11.2/'),
'coturn_4.6.1-1_amd64.deb':('eb5fdee15fe00a2d4778b41496ae19d61a2899ba4783f2e30336f0c0f65c9570','https://deb.debian.org/debian/pool/main/c/coturn/')}
def sha(p):return hashlib.file_digest(p.open('rb'),'sha256').hexdigest()
def copy(p,dest):
 dest.parent.mkdir(exist_ok=True,parents=True)
 if p.suffix in ['.json','.md','.cjs','.js','.template','.py','.sh'] or p.name in ('gatewayctl','VERSION'):
  dest.write_bytes(p.read_bytes().replace(b'\r\n',b'\n'))
 else:shutil.copyfile(p,dest)
def pins():
 expected={}
 for line in (P/'runtime.sha256').read_text('ascii').splitlines():
  if not line:continue
  checksum,rel=line.split('  ',1)
  if len(checksum)!=64 or not rel.startswith(('Runtime/','Tunnel/vendor/ws/')) or '..' in rel or '\\' in rel or ':' in rel or rel in expected:raise ValueError('Invalid runtime manifest')
  expected[rel]=checksum
 if not {'Runtime/caddy','Runtime/node','Runtime/coturn.deb','Tunnel/vendor/ws/package.json'}<=expected.keys():raise ValueError('Incomplete runtime manifest')
 return expected
def build(d,cache,offline,bundle=None):
 d=d.resolve();cache=cache.resolve()
 if d.exists() and next(d.iterdir(),None) is not None:raise RuntimeError('指定一个新的输出目录。')
 d.mkdir(parents=True,exist_ok=True);cache.mkdir(parents=True,exist_ok=True)
 expected=pins()
 if bundle:
  # Reuse only dependencies pinned by the source release. The current scripts/config always come from source.
  for rel,checksum in expected.items():
   f=bundle/rel
   if not f.is_file() or sha(f)!=checksum:raise RuntimeError('Changed runtime dependency: '+rel)
   dest=d/rel
   dest.parent.mkdir(exist_ok=True,parents=True)
   shutil.copyfile(f,dest)
  for name in ('caddy','node'):(d/'Runtime'/name).chmod(0o755)
 else:
  for dep,(checksum,base) in DEPS.items():
   target=cache/dep
   if not target.exists() and (cache/'Runtime'/dep).exists():target=cache/'Runtime'/dep
   if not target.exists():
    if offline:raise RuntimeError('missing '+dep)
    urllib.request.urlretrieve(base+dep,target)
   if sha(target)!=checksum:raise RuntimeError('SHA-256 '+dep)
   if dep.endswith('.deb'):copy(target,d/'Runtime/coturn.deb');continue
   package='node' if dep.startswith('node') else 'caddy'
   with tarfile.open(target) as tf:
    for entry in tf.getmembers():
     name=Path(entry.name).name
     if entry.isfile() and name in (package,'LICENSE','LICENSE.txt') and 'node_modules' not in entry.name and len(Path(entry.name).parts)<4:
      dest=d/'Runtime'/(package if name==package else 'LICENSE-'+package+'.txt')
      dest.parent.mkdir(exist_ok=True,parents=True)
      with dest.open('wb') as f:shutil.copyfileobj(tf.extractfile(entry),f)
    (d/'Runtime'/package).chmod(0o755)
 for name in ['VERSION','gatewayctl','Scripts/edge.py','Caddy/Caddyfile.template','TURN/turnserver.conf.template','Config/example.json','Tunnel/server.cjs','Tunnel/routes.cjs','Tunnel/package.json','部署说明.md']:
  if (P/name).exists():copy(P/name,d/name)
 if not (d/'Scripts/edge.py').exists():raise RuntimeError('missing installer')
 for name in ['LICENSE','LICENSES/AGPL-3.0-only.txt']:
  copy(P.parents[1]/name,d/name)
 if not bundle:
  runner=shutil.which('npm.cmd' if os.name=='nt' else 'npm')
  if not offline or not (P/'Tunnel/node_modules/ws').is_dir():
   sp.run([runner,'ci','--no-audit','--no-fund','--ignore-scripts','--offline' if offline else '--prefer-offline'],cwd=P/'Tunnel',check=True)
  ws=P/'Tunnel/node_modules/ws'
  if json.loads((ws/'package.json').read_text())['version']!='8.21.0':raise RuntimeError('ws version')
  for f in ws.rglob('*'):
   if f.is_file() and f.suffix in ('.js','.json','.mjs','') and f.name not in ('.npmrc',):copy(f,d/'Tunnel/vendor/ws'/f.relative_to(ws))
 for rel,checksum in expected.items():
  if sha(d/rel)!=checksum:raise RuntimeError('Review dependency pin for '+rel)
 server=d/'Tunnel/server.cjs'
 server.write_bytes(server.read_bytes().replace(b"require('ws')",b"require('./vendor/ws')"))
 (d/'gatewayctl').chmod(0o755)
 (d/'FILES.sha256').write_bytes(''.join(f'{sha(f)}  {f.relative_to(d).as_posix()}\n' for f in sorted(d.rglob('*')) if f.is_file()).encode())
 print('Built',d)
if __name__=='__main__':
 a=argparse.ArgumentParser()
 a.add_argument('--out',type=Path,required=True);a.add_argument('--cache',type=Path,default=P.parent/'build-cache');a.add_argument('--offline',action='store_true')
 a.add_argument('--runtime-from',type=Path,help='Read pinned runtime and ws files from a pristine gateway build. No network or npm required.')
 opts=a.parse_args();build(opts.out,opts.cache,opts.offline,opts.runtime_from)
