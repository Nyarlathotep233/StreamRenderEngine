#!/usr/bin/env python3
"""Install and operate a single Linux HTTPS + reverse WebSocket + coturn gateway."""
import argparse, fcntl, base64, contextlib, datetime as dt, hashlib, hmac, ipaddress, json, os, pathlib, pwd, re, secrets, shutil, socket, ssl, subprocess as sp, sys, tempfile, time, urllib.request
from pathlib import Path as P
SRC=P(__file__).resolve().parent.parent
APP=P('/opt/render-edge')
CURRENT=APP/'current'
ETC=P('/etc/render-edge')
CONF=ETC/'config.json'
VAR=P('/var/lib/render-edge')
CREDS=VAR/'credentials.json'
VAULT=P('/var/lib/render-edge-admin')
CTL=P('/usr/local/sbin/gatewayctl')
UNITS=['render-link','render-turn','render-web']
USERS={'render-link':'render-link','render-turn':'render-turn','render-web':'render-web'}
SYSTEMD=P('/etc/systemd/system')
def die(msg):raise RuntimeError(msg)
def check(ok,msg):
 if not ok:die(msg)
def invoke(*cmd,quiet=False,ignore=False,**kwargs):
 p=sp.run([str(v) for v in cmd],check=False,text=True,**({'capture_output':True} if quiet else {}),**kwargs)
 if p.returncode and not ignore:die('执行失败 '+str(cmd[0])+'，请检查依赖、配置与组件日志。')
 return p
def run(*cmd):return invoke(*cmd,quiet=True).stdout.strip()
def read(p):return json.loads(P(p).read_text(encoding='utf-8-sig'))
def chown(p,user):shutil.chown(p,user=user,group=user)
def mkdir(p,user='root',mode=0o750):
 p.mkdir(exist_ok=True,parents=True);chown(p,user);p.chmod(mode)
def store(p,s,user='root',mode=0o600):
 if isinstance(s,(dict,list)):s=json.dumps(s,indent=2,ensure_ascii=False)+'\n'
 t=p.with_name('.'+p.name+'.'+secrets.token_hex(6))
 with t.open('xb') as f:
  os.fchmod(f.fileno(),mode);f.write(s if isinstance(s,bytes) else s.encode());f.flush();os.fsync(f.fileno())
 chown(t,user);os.replace(t,p)
def url(host,port,proto='https'):
 return proto+'://'+host+('' if port==443 else ':'+str(port))
def valid(cfg):
 base=read(SRC/'Config/example.json')
 check(all(k in cfg for k in base),'配置缺少字段，请从 example.json 开始。')
 c={k:cfg[k] for k in base}
 host=c['domain'].lower().strip()
 check(len(host)<=253 and all(re.fullmatch('[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',p) for p in host.split('.')),'域名必须为 ASCII 或转换后的 IDN。')
 c['domain']=host
 for k in ('bindIP','externalIP'):ipaddress.IPv4Address(c[k])
 check(c['externalIP']!='0.0.0.0' and not host.endswith('.example.com'),'请填写实际域名和对外 IPv4 地址。')
 for k in ('httpsPort','tunnelPort','loopbackPort','turnPort','relayMin','relayMax','turnTLSPort'):
  check(type(c[k]) is int and (1<=c[k]<=65535 or k=='turnTLSPort' and c[k]==0),'端口无效 '+k)
 ports=[c['httpsPort'],c['loopbackPort'],c['turnPort']]
 if c['tunnelPort']!=c['httpsPort']:ports.append(c['tunnelPort'])
 if c['turnTLSPort']:ports.append(c['turnTLSPort'])
 check(len(ports)==len(set(ports)),'TCP 端口存在冲突。')
 check(c['relayMax']-c['relayMin']>=7 and c['relayMin']>=1024 and not c['relayMin']<=c['turnPort']<=c['relayMax'],'UDP 中继范围无效或冲突。')
 check(5<=c['accessMinutes']<=1440 and 300<=c['credentialSeconds']<=172800,'访问授权或 TURN 时效无效。')
 check(c['tls'] in ('certificate','acme'),'tls 应为 certificate 或 acme。')
 if c['tls']=='acme':
  check(c['httpsPort']==443,'非标准 HTTPS 端口请提供证书。')
  check(not c['turnTLSPort'],'TURN TLS 需指定可续期证书文件。')
  check(not c['email'] or re.fullmatch(r'[A-Za-z0-9.+_-]+@[A-Za-z0-9.-]+',c['email']),'ACME 联系邮箱有误。')
 else:
  cert=P(c['certificate']);priv=P(c['privateKey'])
  check(cert.is_absolute() and priv.is_absolute() and cert.is_file() and priv.is_file(),'请输入证书及私钥的绝对路径。')
  check(not priv.stat().st_mode&0o077,'私钥组和其他用户权限必须关闭，请检查权限 600。')
  ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);ctx.load_cert_chain(cert,priv)
  check(invoke('openssl','x509','-in',cert,'-noout','-checkend','0',quiet=True,ignore=True).returncode==0,'证书已过期。')
  kind='-checkip' if host.replace('.','').isdigit() else '-checkhost'
  verify=run('openssl','x509','-in',cert,'-noout',kind,host)
  check('does match certificate' in verify,'证书未覆盖域名。')
  if c['caFile']:check(P(c['caFile']).is_file(),'未找到信任根文件。')
 c['publicUrl']=url(host,c['httpsPort'])+'/'
 c['endpoint']=url(host,c['tunnelPort'],'wss')+'/_twin/connect'
 c['turnUrls']=['turn:%s:%d?transport=%s'%(host,c['turnPort'],transport) for transport in ['udp','tcp']]
 if c['turnTLSPort']:c['turnUrls'].append('turns:%s:%d?transport=tcp'%(host,c['turnTLSPort']))
 return c
def ports(c):
 return [['TCP',c['httpsPort'],'浏览器 → 网关','HTTPS 看板与 WSS 用户信令'],['TCP',c['tunnelPort'],'渲染主机 → 网关','WSS 主动连接'],['TCP',c['loopbackPort'],'仅回环','入口到转发进程'],['UDP + TCP',c['turnPort'],'浏览器和渲染主机 → 网关','STUN 与限时 TURN'],['UDP',str(c['relayMin'])+'–'+str(c['relayMax']),'双向','中继媒体']]+([['TCP',c['turnTLSPort'],'两端 → 网关','TLS TURN']] if c['turnTLSPort'] else [])
def mapped(c):
 bind=c['bindIP'];ext=c['externalIP']
 if bind=='0.0.0.0':
  ips=run('ip','-o','-4','addr','show','scope','global')
  m=re.findall(r'inet ([0-9.]+)/',ips)
  check(ext in m or len(m)==1,'多网卡 NAT 环境需指定 bindIP。')
  bind=ext if ext in m else m[0]
 return bind,ext if ext==bind else ext+'/'+bind
def render(c,sec):
 cert=c['tls']=='certificate'
 tls='tls /etc/render-edge/web/fullchain.pem /etc/render-edge/web/privkey.pem' if cert else ''
 pages='/ /index.html /favicon.ico /assets/* /api/status /api/session /api/heartbeat /api/release /api/interaction /ws/player /_twin/login /_twin/logout'
 routes={c['httpsPort']:pages}
 routes[c['tunnelPort']]=routes.get(c['tunnelPort'],'')+' /_twin/connect'
 sites=[]
 for port,allowed in routes.items():
  sites.append(url(c['domain'],port)+''' {
  '''+tls+'''
  header {
    -Server
    X-Content-Type-Options nosniff
    Referrer-Policy same-origin
    Strict-Transport-Security "max-age=15552000"
  }
  @allowed path '''+allowed.strip()+'''
  handle @allowed {
    request_body {
      max_size 32KB
    }
    reverse_proxy 127.0.0.1:'''+str(c['loopbackPort'])+''' {
      header_up X-Real-IP {remote_host}
      header_up X-Forwarded-Proto https
      header_up -X-Forwarded-Host
      stream_close_delay 10s
    }
  }
  respond 404
}''')
 caddy=(SRC/'Caddy/Caddyfile.template').read_text().replace('@domain@',c['domain']).replace('@contact@',('email '+c['email']) if not cert and c['email'] else '').replace('@sites@','\n'.join(sites))
 bind,mapping=mapped(c)
 turn=(SRC/'TURN/turnserver.conf.template').read_text()
 denied=['0.0.0.0-0.255.255.255','10.0.0.0-10.255.255.255','100.64.0.0-100.127.255.255','127.0.0.0-127.255.255.255','169.254.0.0-169.254.255.255','172.16.0.0-172.31.255.255','192.168.0.0-192.168.255.255','224.0.0.0-255.255.255.255','::1','fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff','fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff']
 denied+=['198.18.0.0-198.19.255.255','192.0.2.0-192.0.2.255','198.51.100.0-198.51.100.255','203.0.113.0-203.0.113.255']
 settings=dict(bind=c['bindIP'],relay=bind,mapping=mapping,turn=c['turnPort'],low=c['relayMin'],high=c['relayMax'],domain=c['domain'],shared=sec['turnSecret'],denied='\n'.join('denied-peer-ip='+x for x in denied),tls='no-tls' if not c['turnTLSPort'] else 'tls-listening-port='+str(c['turnTLSPort'])+'\ncert=/etc/render-edge/turn/fullchain.pem\npkey=/etc/render-edge/turn/privkey.pem\nno-tlsv1\nno-tlsv1_1')
 for k,v in settings.items():turn=turn.replace('@'+k+'@',str(v))
 return caddy,turn
def token():return secrets.token_urlsafe(32)
def reader(sec):
 code=secrets.token_urlsafe(18)
 sec.pop('readerVault',None)
 sec['salt']=token();sec['readerHash']=hashlib.scrypt(code.encode(),salt=sec['salt'].encode(),n=16384,r=8,p=1,dklen=32).hex()
 store(VAULT/'access-code.txt',code+'\n')
def pair(c,sec):
 code=token()
 sec['invitationHash']=hashlib.sha256(code.encode()).hexdigest();sec['deviceHash']='';sec['invitationExpiry']=int(time.time()*1000)+1800000
 store(VAULT/'pairing.json',dict(v=1,invitation=code,expiresAt=sec['invitationExpiry'],endpoint=c['endpoint'],publicUrl=c['publicUrl']))
def write_config(c,sec):
 web,turn=render(c,sec)
 if c['tls']=='certificate':
  for folder,owner in [('web','render-web')]+([('turn','render-turn')] if c['turnTLSPort'] else []):
   store(ETC/folder/'fullchain.pem',P(c['certificate']).read_bytes(),owner)
   store(ETC/folder/'privkey.pem',P(c['privateKey']).read_bytes(),owner)
 store(CONF,c,'root',0o644);store(CREDS,sec,'render-link')
 store(ETC/'web/Caddyfile',web,'render-web');store(ETC/'turn/turnserver.conf',turn,'render-turn')
 store(ETC/'ports.json',ports(c),'root',0o644)
def health(c):
 with urllib.request.build_opener(urllib.request.ProxyHandler({})).open('http://127.0.0.1:'+str(c['loopbackPort'])+'/_twin/health',timeout=3) as r:return json.load(r)


def service(action,*names,ignore=False):
 invoke('systemctl',action,*(names or UNITS),ignore=ignore)
def symlink(src,dst):
 temp=dst.with_name(dst.name+'.new-'+secrets.token_hex(4))
 temp.symlink_to(src);os.replace(temp,dst)
def copy_bundle(src,dest):
 # Copy only publisher-listed runtime files, even if a local operator left other files beside the installer.
 manifest=src/'FILES.sha256'
 check(manifest.is_file() and not manifest.is_symlink() and manifest.stat().st_size<65536,'缺少有效的文件清单。')
 plain={'gatewayctl','VERSION','部署说明.md','Caddy/Caddyfile.template','TURN/turnserver.conf.template','Config/example.json',
  'LICENSE','LICENSES/AGPL-3.0-only.txt',
  'Runtime/caddy','Runtime/node','Runtime/coturn.deb','Runtime/LICENSE-caddy.txt','Runtime/LICENSE-node.txt',
  'Scripts/edge.py','Tunnel/server.cjs','Tunnel/routes.cjs','Tunnel/package.json'}
 entries={}
 for line in manifest.read_text('utf8').splitlines():
  digest,sep,name=line.partition('  ')
  check(re.fullmatch('[0-9a-f]{64}',digest) and sep and name not in entries,'文件清单格式或重复项错误。')
  check(name in plain or re.fullmatch(r'Tunnel/vendor/ws/(?:lib/[\w-]+\.js|LICENSE|package\.json|index\.js|wrapper\.mjs|browser\.js)',name),'遇到未授权的文件路径。')
  f=src/name
  check(f.is_file() and not f.is_symlink() and f.resolve()==f,'缺少发布文件或含外部链接 '+name)
  entries[name]=digest
 check(plain.issubset(entries) and 'Tunnel/vendor/ws/index.js' in entries,'清单缺少必需组件。')
 dest.mkdir(mode=0o700)
 for name,digest in entries.items():
  target=dest/name
  target.parent.mkdir(exist_ok=True,parents=True)
  with (src/name).open('rb') as inp,target.open('xb') as out:shutil.copyfileobj(inp,out)
  with target.open('rb') as fh:check(hashlib.file_digest(fh,'sha256').hexdigest()==digest,'文件校验失败 '+name)
  target.chmod(0o755 if name in ('gatewayctl','Runtime/caddy','Runtime/node') else 0o644)
 for parent in dest.rglob('*'):
  if parent.is_dir():parent.chmod(0o755)
 (dest/'FILES.sha256').write_text(''.join(v+'  '+k+'\n' for k,v in entries.items()),'utf8')
 (dest/'FILES.sha256').chmod(0o644)
 dest.chmod(0o755)
def stage():
 version=(SRC/'VERSION').read_text().strip()
 check(re.fullmatch(r'[\d.-]{3,32}',version),'版本格式不正确。')
 check((SRC/'Runtime/node').is_file() and (SRC/'Runtime/caddy').is_file() and (SRC/'Runtime/coturn.deb').is_file(),'请使用构建后的部署包。')
 mkdir(APP,mode=0o755);mkdir(APP/'releases',mode=0o755)
 dest=APP/'releases'/(version+'-'+str(int(time.time()))+'-'+secrets.token_hex(2))
 copy_bundle(SRC,dest)
 invoke('dpkg-deb','-x',dest/'Runtime/coturn.deb',dest/'Runtime/turn')
 return dest
def deps(d):
 exe=d/'Runtime/turn/usr/bin/turnserver'
 check(exe.exists(),'缺少 TURN 核心文件。')
 if 'not found' in run('ldd',exe):
  check(os.getenv('EDGE_OFFLINE')!='1','离线安装缺少 coturn 系统动态库，请先导入对应 Debian 依赖。')
  invoke('apt-get','update','-o','Acquire::Languages=none')
  invoke('apt-get','install','-y','--no-install-recommends','libpq5','libmariadb3','libhiredis0.14','libevent-core-2.1-7','libevent-extra-2.1-7','libevent-openssl-2.1-7','libevent-pthreads-2.1-7','libsqlite3-0','libssl3',env={**os.environ,'DEBIAN_FRONTEND':'noninteractive'})
 check('not found' not in run('ldd',exe),'TURN 动态库不完整。')
 invoke(d/'Runtime/node','--check',d/'Tunnel/server.cjs')
 invoke(d/'Runtime/caddy','version',quiet=True)
def units():
 commands={'render-link':'Runtime/node /opt/render-edge/current/Tunnel/server.cjs','render-web':'Runtime/caddy run --config /etc/render-edge/web/Caddyfile --adapter caddyfile','render-turn':'Runtime/turn/usr/bin/turnserver -c /etc/render-edge/turn/turnserver.conf'}
 for name in UNITS:
  user=USERS[name];folder='render-edge' if name=='render-link' else name
  text='''[Unit]
Description=Render Edge '''+name+'''
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
User='''+user+'''
Group='''+user+'''
WorkingDirectory=/opt/render-edge/current
StateDirectory='''+folder+'''
RuntimeDirectory='''+folder+'''
Environment=HOME=/var/lib/'''+folder+'''
Environment=XDG_CONFIG_HOME=/var/lib/'''+folder+'''/config
Environment=XDG_DATA_HOME=/var/lib/'''+folder+'''/data
Environment=NODE_ENV=production
ExecStart=/opt/render-edge/current/'''+commands[name]+'''
Restart=on-failure
RestartSec=4
TimeoutStopSec=15
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
RestrictSUIDSGID=true
LimitNOFILE=65536
'''+('AmbientCapabilities=CAP_NET_BIND_SERVICE\nCapabilityBoundingSet=CAP_NET_BIND_SERVICE\n' if name!='render-link' else 'CapabilityBoundingSet=\n')+'''
[Install]
WantedBy=multi-user.target
'''
  store(SYSTEMD/(name+'.service'),text,mode=0o644)
 invoke('systemctl','daemon-reload')
def validate_runtime(c):
 web=ETC/'web/Caddyfile'
 result=invoke('runuser','-u','render-web','--','env','HOME=/var/lib/render-web',CURRENT/'Runtime/caddy','validate','--config',web,'--adapter','caddyfile',quiet=True,ignore=True)
 if result.returncode:die('Caddy 配置未通过校验。'+result.stderr[-420:])
 check((ETC/'turn/turnserver.conf').stat().st_mode&0o077==0,'检查 TURN 密钥文件权限。')
 check(CREDS.stat().st_mode&0o077==0,'检查隧道身份文件权限。')
 check(c['endpoint'].endswith('/_twin/connect'),'隧道入口不符合配对协议。')
def wait(c,seconds=75):
 limit=time.time()+seconds
 while time.time()<limit:
  try:
   states=run('systemctl','is-active',*UNITS).splitlines()
   if len(states)==3 and all(s=='active' for s in states) and health(c).get('protocol')==1:
    buf=run('ss','-H','-lntu')
    if all(re.search(':'+str(p)+r'\s',buf) for p in (c['httpsPort'],c['turnPort'],c['tunnelPort'])):return
  except Exception:pass
  time.sleep(2)
 die('组件未能按时就绪，运行 gatewayctl logs 查看原因。')
def check_ports(c):
 for p in {c['httpsPort'],c['tunnelPort'],c['turnPort'],c['loopbackPort'],c['turnTLSPort']}-{0}:
  with socket.socket() as s:
   s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
   try:s.bind(('127.0.0.1' if p==c['loopbackPort'] else '0.0.0.0',p));s.listen(1)
   except OSError:die('TCP 端口不可用 '+str(p))
 with socket.socket(type=socket.SOCK_DGRAM) as s:
  try:s.bind((c['bindIP'],c['turnPort']))
  except OSError:die('UDP 端口或监听地址不可用。')
def init(c):
 check(not CURRENT.exists() and not CTL.exists() and not CURRENT.is_symlink() and not CTL.is_symlink(),'已安装，请使用 configure、upgrade 或 rollback。')
 check(not any((SYSTEMD/(name+'.service')).exists() for name in UNITS),'同名 systemd 单元已存在，未覆盖。请先核对已安装服务。')
 check(os.uname().machine=='x86_64' and 'VERSION_ID="12"' in P('/etc/os-release').read_text() and P('/etc/debian_version').exists(),'内置二进制适配 Debian 12 x86_64。')
 check_ports(c);dest=stage();deps(dest)
 for user in USERS.values():
  try:
   record=pwd.getpwnam(user);check(record.pw_shell.endswith('nologin'),'同名系统用户冲突。')
  except KeyError:invoke('useradd','--system','--user-group','--no-create-home','--shell','/usr/sbin/nologin',user)
 mkdir(ETC,mode=0o755);mkdir(VAULT,mode=0o700);mkdir(VAR,'render-link',0o700);mkdir(ETC/'web','render-web',0o700);mkdir(ETC/'turn','render-turn',0o700);mkdir(P('/var/lib/render-web'),'render-web',0o700)
 sec=read(CREDS) if CREDS.exists() else {}
 if not sec:
  sec={'turnSecret':token()};reader(sec);pair(c,sec)
 elif not sec.get('deviceHash') or (CONF.exists() and read(CONF)['publicUrl']!=c['publicUrl']):
  pair(c,sec)
 write_config(c,sec)
 symlink(dest,CURRENT);symlink(CURRENT/'gatewayctl',CTL)
 try:
  units();validate_runtime(c);service('enable');service('start');wait(c)
 except (Exception,KeyboardInterrupt):
  service('stop',ignore=True);service('disable',ignore=True)
  for n in UNITS:(SYSTEMD/(n+'.service')).unlink(missing_ok=True)
  CTL.unlink(missing_ok=True);CURRENT.unlink(missing_ok=True)
  invoke('systemctl','daemon-reload',ignore=True)
  print('首次启动未完成，已撤回本次服务登记。配置与日志保留，修复环境后可重新安装。',file=sys.stderr)
  raise
 print('安装完成，开机自启已启用。入口',c['publicUrl'])
 if sec.get('deviceHash'):print('已保留原配对。重新配对请执行 gatewayctl pair --confirm。')
 else:print('仅 root 可读。新配对邀请',VAULT/'pairing.json')
 print('仅 root 可读。访问码',VAULT/'access-code.txt')
def reconfigure(c,newPair=True):
 old=read(CONF);secret=read(CREDS)
 saved=[(p,p.read_bytes(),p.owner(),p.stat().st_mode&0o777) for p in [CONF,CREDS,ETC/'ports.json',*(ETC/'turn').glob('*'),*(ETC/'web').glob('*'),*(VAULT).glob('*.json')] if p.is_file()]
 service('stop')
 try:
  check_ports(c)
  if newPair:
   secret['turnSecret']=token()
   pair(c,secret)
  write_config(c,secret);validate_runtime(c);service('start');wait(c)
 except (Exception,KeyboardInterrupt):
  service('stop',ignore=True)
  if not any(p==VAULT/'pairing.json' for p,*_ in saved):(VAULT/'pairing.json').unlink(missing_ok=True)
  for p,b,user,mode in saved:store(p,b,user,mode)
  service('start');wait(old)
  die('应用失败，已恢复上一版配置和配对。请检查端口、证书与组件日志。')
 print('配置已生效。'+('请重新获取配对文件。' if newPair else '原配对仍有效。'))
def switch(rollback):
 c=read(CONF)
 old=CURRENT.resolve()
 if rollback:
  check((APP/'previous').exists(),'没有可回退版本。');new=(APP/'previous').resolve()
 else:
  new=stage();deps(new)
 saved=[(p,p.read_bytes(),p.owner(),p.stat().st_mode&0o777) for p in (ETC/'web/Caddyfile',ETC/'turn/turnserver.conf')]
 service('stop')
 try:
  symlink(new,CURRENT)
  invoke(CURRENT/'gatewayctl','_units')
  validate_runtime(c);service('start');wait(c)
 except Exception:
  service('stop',ignore=True);symlink(old,CURRENT)
  for p,b,user,mode in saved:store(p,b,user,mode)
  units()
  service('start');wait(c);die('版本验证失败，原版本已恢复。')
 symlink(old,APP/'previous')
 print('当前版本',new.name,'，可回退到',old.name)
def show(c):
 for n in UNITS:
  print(n,invoke('systemctl','is-active',n,quiet=True,ignore=True).stdout.strip())
 print('公网入口',c['publicUrl'],'隧道',c['endpoint'])
 try:
  actual=socket.gethostbyname(c['domain']);print('本机 DNS',actual,'匹配' if actual==c['externalIP'] else '与对外 IP 不同，请核对代理或解析。')
 except OSError:print('域名无法解析，请检查 DNS。')
 try:
  ctx=ssl.create_default_context(cafile=c['caFile'] or None)
  with socket.create_connection(('127.0.0.1',c['httpsPort']),timeout=5) as raw:
   with ctx.wrap_socket(raw,server_hostname=c['domain']) as conn:
    print('TLS 核验成功，有效期至',conn.getpeercert()['notAfter'])
 except Exception as err:print('TLS 未就绪，检查证书、域名、系统时间或 ACME。',type(err).__name__)
 try:
  s=health(c);print('配对','已绑定' if s['paired'] else '等待配对','，隧道','在线' if s['connected'] else '离线','，信令会话',s['clients'])
  if s['connected']:print('渲染主机状态',json.dumps(s['service'],ensure_ascii=False))
 except Exception:print('转发进程未就绪，请查 render-link。')
 print('TURN 本机监听','可见' if ':'+str(c['turnPort'])+' ' in run('ss','-H','-lntu') else '未发现')
 print('实际外网可用性、视频解码和中继路径需在独立网络浏览器检查。')
def main():
 pa=argparse.ArgumentParser(description='实时渲染公网入口管理')
 pa.add_argument('action',choices=['install','check','status','logs','ports','start','stop','restart','enable','disable','pair','revoke','rotate','access','share','unshare','configure','renew','upgrade','rollback','uninstall','_units'])
 pa.add_argument('--hours',type=int,default=168,help='分享链接有效小时数（1–720），默认 7 天')
 pa.add_argument('--config',type=P)
 pa.add_argument('--confirm',action='store_true')
 pa.add_argument('--component',choices=UNITS);pa.add_argument('--lines',type=int,default=80)
 args=pa.parse_args();cmd=args.action
 if cmd in ('check','ports') and args.config:
  c=valid(read(args.config));print('配置结构已通过。实际端口与证书仍需在目标主机验证。');print(json.dumps(ports(c),ensure_ascii=False,indent=2));return
 check(os.geteuid()==0,'请使用 sudo 和受保护的配置文件。')
 if cmd not in ('status','logs','check','ports','_units'):
  lock=P('/run/render-edge-admin.lock').open('a')
  try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  except BlockingIOError:die('已有维护操作正在执行，完成后请重试。')
 if cmd=='install':
  check(args.config,'需要 --config 路径。');init(valid(read(args.config)));return
 check(CONF.exists() and CURRENT.exists(),'尚未安装，先执行 install。')
 c=read(CONF)
 if cmd=='share':
  check(1<=args.hours<=720,'分享链接有效期为 1–720 小时。')
  sec=read(CREDS)
  check(sec.get('deviceHash'),'请先配对渲染主机。')
  check(args.confirm or not (VAR/'share.json').exists(),'将替换已有分享链接，请添加 --confirm。')
  code=token()
  origin=c['publicUrl'].rstrip('/')
  expires=int(time.time()*1000)+args.hours*3600000
  store(VAR/'share.json',dict(hash=hashlib.sha256(code.encode()).hexdigest(),expiresAt=expires,
        origin=origin,readerHash=sec['readerHash'],deviceHash=sec['deviceHash']),'render-link')
  store(VAULT/'share-url.txt',origin+'/_twin/login#code='+code+'\n')
  print('分享链接已保存至',VAULT/'share-url.txt','，有效期至',dt.datetime.fromtimestamp(expires/1000).astimezone().isoformat())
 elif cmd=='unshare':
  (VAR/'share.json').unlink(missing_ok=True)
  (VAULT/'share-url.txt').unlink(missing_ok=True)
  print('分享链接已停用，已登录会话仍可使用至其到期。')
 elif cmd=='_units':
  units()
  web,turn=render(c,read(CREDS))
  store(ETC/'web/Caddyfile',web,'render-web')
  store(ETC/'turn/turnserver.conf',turn,'render-turn')
 elif cmd=='check':valid(c);validate_runtime(c);print('配置、证书文件、目录权限与入口结构通过检查。')
 elif cmd=='status':show(c)
 elif cmd=='ports':print(json.dumps(ports(c),ensure_ascii=False,indent=2))
 elif cmd=='logs':
  args2=['journalctl','--no-pager','-n',str(max(1,min(2000,args.lines)))]
  for n in ([args.component] if args.component else UNITS):args2.extend(['-u',n])
  p=invoke(*args2,quiet=True,ignore=True)
  for line in p.stdout.splitlines():
   if not re.search(r'(?i)secret|password|credential|authorization|cookie|token|private.key|invitation',line):print(line)
 elif cmd in ('start','stop','restart','enable','disable'):
  service(cmd)
  if cmd in ('start','restart'):wait(c)
  print('已执行',cmd)
 elif cmd in ('pair','rotate','access','revoke'):
  sec=read(CREDS)
  if cmd!='access' and sec.get('deviceHash'):check(args.confirm,'将撤销当前配对，请核对后添加 --confirm。')
  if cmd in ('rotate','access'):reader(sec);print('用户访问码已更新',VAULT/'access-code.txt')
  if cmd in ('rotate','revoke','pair'):
   sec['turnSecret']=token()
   if cmd=='revoke':
    sec.update(deviceHash='',invitationHash='',invitationExpiry=0)
    (VAULT/'pairing.json').unlink(missing_ok=True)
    print('配对与未使用邀请已撤销。')
   else:
    pair(c,sec);print('新邀请有效 30 分钟',VAULT/'pairing.json')
   write_config(c,sec);service('restart','render-turn')
  else:store(CREDS,sec,'render-link')
  service('restart','render-link');wait(c)
 elif cmd=='configure':
  check(args.config and args.confirm,'请指定 --config 和 --confirm，应用后两端需重新配对。');reconfigure(valid(read(args.config)))
 elif cmd=='renew':reconfigure(valid(c),False)
 elif cmd in ('upgrade','rollback'):switch(cmd=='rollback')
 elif cmd=='uninstall':
  check(args.confirm,'卸载将停服，请核对后添加 --confirm。')
  service('stop');service('disable')
  for n in UNITS:(SYSTEMD/(n+'.service')).unlink(missing_ok=True)
  CTL.unlink(missing_ok=True)
  for p in [CURRENT,APP/'previous']:p.unlink(missing_ok=True)
  invoke('systemctl','daemon-reload');print('服务已卸载。保留版本目录和配置，含受保护的配对信息，请按留存政策处理。')
if __name__=='__main__':
 try:main()
 except (Exception,KeyboardInterrupt) as exc:print('操作失败。'+str(exc),file=sys.stderr);sys.exit(1)
