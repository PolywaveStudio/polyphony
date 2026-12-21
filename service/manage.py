#!/usr/bin/env python3
"""单一用户服务管理入口。所有停止动作都先检查健康接口与进程归属。"""
import argparse,functools,json,os,plistlib,re,socket,subprocess,time,urllib.request
from pathlib import Path
LABEL='local.polyphony.server';LEGACY='local.polyphony'
NODE_MAJOR=24
SYSTEM_BIN=['/usr/local/bin','/opt/homebrew/bin','/opt/local/bin']
@functools.lru_cache(None)
def find_node():
 """launchd 不读终端配置，PATH 里没有 nvm 等工具装的 Node。先看当前 PATH，再看各工具的固定位置，跳过版本太旧的。"""
 home=Path.home();env=os.environ
 newest=lambda base,sub:[str(d/sub) for d in sorted(Path(base).glob('v*'),key=lambda d:[int(n) for n in re.findall(r'\d+',d.name)],reverse=True)]
 dirs=[d for d in env.get('PATH','').split(':') if d]+SYSTEM_BIN+[str(home/d) for d in ['.local/bin','.npm-global/bin','.volta/bin']]
 dirs+=newest(Path(env.get('NVM_DIR') or home/'.nvm')/'versions/node','bin')
 for base in [env.get('FNM_DIR'),home/'.local/share/fnm',home/'Library/Application Support/fnm',home/'.fnm']:
  if base:dirs+=newest(Path(base)/'node-versions','installation/bin')
 dirs+=[str(home/d) for d in ['.asdf/shims','.local/share/mise/shims','.nodenv/shims']]
 old=[]
 for d in dict.fromkeys(dirs):
  node=Path(d)/'node'
  # fnm 给每个终端建的临时目录关掉就没了，换成真实位置
  if 'fnm_multishells' in d:node=node.resolve()
  if not os.access(node,os.X_OK):continue
  try:v=subprocess.run([str(node),'-p','process.versions.node'],capture_output=True,text=True,timeout=10).stdout.strip()
  except (OSError,subprocess.TimeoutExpired):continue
  if re.match(r'\d+\.',v) and int(v.split('.')[0])>=NODE_MAJOR:return str(node)
  if v:old.append(f'{node}（{v}）')
 raise RuntimeError(f'找不到 Node.js {NODE_MAJOR} 或更新的版本'+('，只找到：'+'、'.join(old) if old else '')+'。装好后在能运行 node 的终端里重新执行 service/install.sh')
def config(root):
 root=Path(root).resolve();home=Path.home()
 path='/usr/local/bin:/opt/homebrew/bin:'+str(home/'.local/bin')+':'+str(home/'.npm-global/bin')+':/usr/bin:/bin:/usr/sbin:/sbin:/Applications/ChatGPT.app/Contents/Resources/codex-cli/codex-path'
 node=str(Path(find_node()).parent)
 if node not in path.split(':'):path=node+':'+path
 return {'Label':LABEL,'ProgramArguments':['/bin/zsh',str(root/'service/run.sh')],'WorkingDirectory':str(root),'RunAtLoad':True,'KeepAlive':True,'ThrottleInterval':5,'EnvironmentVariables':{'PATH':path,'LANG':'C.UTF-8','LC_ALL':'C.UTF-8'},'StandardErrorPath':str(root/'data/service.log'),'StandardOutPath':str(root/'data/service-launch.log')}
def allow_stop(health,children):
 if health.get('schema')!=1 or not health.get('canRestart') or health.get('activeJobs') or health.get('pendingHandoffs') or children:raise RuntimeError('有任务、接力或未确认的子进程，未停止服务；请空闲后重试')
def service_options(root):
 raw=subprocess.check_output([find_node(),str(Path(root)/'config.mjs'),'--service'],text=True)
 return json.loads(raw)

def load_health(port):
 opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
 with opener.open(f'http://127.0.0.1:{port}/api/health',timeout=4) as r:return json.load(r)
class Manager:
 def __init__(self,root,agents=None,run=None,health=None,sleep=time.sleep):
  self.root=Path(root).resolve();self.agents=Path(agents or Path.home()/'Library/LaunchAgents');self.plist=self.agents/(LABEL+'.plist');self.domain='gui/'+str(os.getuid());self.run=run or (lambda args:subprocess.run(args,capture_output=True,text=True));self.options=service_options(self.root);self.port=self.options['port'];self.health=health or (lambda:load_health(self.port));self.sleep=sleep
 def ctl(self,*args,check=False):
  r=self.run(['/bin/launchctl',*args])
  if check and r.returncode:raise RuntimeError('launchctl '+args[0]+'失败：'+r.stderr.strip()[:300])
  return r
 def registered(self,label=LABEL):return self.ctl('print',self.domain+'/'+label).returncode==0
 def owned(self,label=LABEL):
  r=self.ctl('print',self.domain+'/'+label)
  if r.returncode:return False
  if str(self.root/'service/run.sh') not in r.stdout:raise RuntimeError('服务标签属于其他目录，未操作')
  return True
 def listener(self):
  r=self.run(['/usr/sbin/lsof','-tnP',f'-iTCP:{self.port}','-sTCP:LISTEN']);ids=r.stdout.split()
  if len(ids)>1:raise RuntimeError('多个监听进程，未操作')
  return int(ids[0]) if ids else None
 def children(self,pid):
  r=self.run(['/bin/ps','-axo','pid=,ppid='])
  if r.returncode:raise RuntimeError('无法核对进程，未停止服务')
  return [int(x.split()[0]) for x in r.stdout.splitlines() if len(x.split())==2 and int(x.split()[1])==pid]
 def live(self):
  pid=self.listener();h=self.health()
  if h.get('schema')!=1 or h.get('pid')!=pid:raise RuntimeError('健康接口与监听进程不一致，未操作')
  r=self.run(['/usr/sbin/lsof','-a','-p',str(pid),'-d','cwd','-Fn'])
  if '\nn'+str(self.root)+'\n' not in r.stdout:raise RuntimeError('监听进程不属于本项目，未操作')
  return h
 def idle(self):
  pid=self.listener()
  if not pid:
   if self.registered():raise RuntimeError('服务已注册但尚未可核对，未操作；请稍后检查日志')
   return None
  if not(self.owned() or self.owned(LEGACY)):raise RuntimeError(f'{self.port}由未托管进程占用，未抢占')
  h=self.live()
  allow_stop(h,self.children(pid));return pid
 def proxy(self):
  p=self.options['proxy']
  if not p:return
  from urllib.parse import urlparse
  u=urlparse(p)
  with socket.create_connection((u.hostname,u.port),3) as s:
   s.settimeout(4);s.sendall(b'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n')
   if b' 200 ' not in s.recv(256):raise RuntimeError('代理不可用，未执行发布或重启')
 def wait(self):
  for _ in range(100):
   try:
    h=self.health()
    if h.get('schema')==1 and h.get('pid')==self.listener() and self.owned():return h
   except (OSError,ValueError):pass
   self.sleep(.2)
  raise RuntimeError('服务未通过健康检查；保留配置，未重复停止进程，请查看data/service.log')
 def backup(self,file):
  if file.exists():
   dst=self.root/'data/service-config-backups';dst.mkdir(parents=True,exist_ok=True);os.chmod(dst,0o700);target=dst/(file.name+'.'+str(time.time_ns()));target.write_bytes(file.read_bytes());os.chmod(target,0o600)
 def install(self):
  desired=plistlib.dumps(config(self.root),sort_keys=False)
  if self.plist.exists():
   old=plistlib.loads(self.plist.read_bytes())
   if old.get('ProgramArguments')!=config(self.root)['ProgramArguments']:raise RuntimeError('现有安装属于其他目录，未覆盖')
  legacy=self.agents/(LEGACY+'.plist')
  if legacy.exists() and plistlib.loads(legacy.read_bytes()).get('ProgramArguments')!=config(self.root)['ProgramArguments']:raise RuntimeError('旧安装属于其他目录，未覆盖')
  self.owned();self.owned(LEGACY)
  if self.plist.exists() and self.plist.read_bytes()==desired and self.registered() and not self.registered(LEGACY):return {'action':'install','changed':False,**self.status()}
  self.idle();self.proxy();self.backup(self.plist);self.backup(legacy)
  self.agents.mkdir(parents=True,exist_ok=True);tmp=self.plist.with_suffix('.plist.tmp');tmp.write_bytes(desired);os.chmod(tmp,0o600)
  # plistlib已成功解析生成配置；在停止前再次检查，失败不进行bootstrap。
  plistlib.loads(tmp.read_bytes());self.idle()
  for label in [LEGACY,LABEL]:
   if self.registered(label):self.ctl('bootout',self.domain+'/'+label,check=True)
  # bootout返回时旧job可能仍在退出；等注册与监听释放后再bootstrap，避免I/O时序错误。
  for _ in range(80):
   if not self.registered() and not self.registered(LEGACY) and not self.listener():break
   self.sleep(.1)
  else:raise RuntimeError('旧托管者尚未释放，未注册第二份服务；配置临时文件已保留')
  tmp.replace(self.plist)
  if legacy.exists():legacy.rename(legacy.with_suffix('.plist.disabled.'+str(time.time_ns())))
  self.ctl('bootstrap',self.domain,str(self.plist),check=True)
  return {'action':'install','changed':True,**self.wait()}
 def check_config(self):
  if self.plist.exists():
   v=plistlib.loads(self.plist.read_bytes())
   if v.get('Label')!=LABEL or v.get('ProgramArguments')!=config(self.root)['ProgramArguments']:raise RuntimeError('安装配置不属于本项目，未操作')
 def start(self):
  self.check_config()
  if self.listener():
   if not self.owned():raise RuntimeError('已有非本服务监听，未另起一份')
   return {'action':'start','changed':False,**self.live()}
  if not self.plist.exists():return self.install()
  self.owned()
  if not self.registered():self.ctl('bootstrap',self.domain,str(self.plist),check=True)
  else:self.ctl('kickstart',self.domain+'/'+LABEL,check=True)
  return {'action':'start','changed':True,**self.wait()}
 def restart(self):
  self.owned();self.idle();self.proxy();self.idle();self.ctl('kickstart','-k',self.domain+'/'+LABEL,check=True);return {'action':'restart','changed':True,**self.wait()}
 def uninstall(self):
  if self.registered(LEGACY) or (self.agents/(LEGACY+'.plist')).exists():raise RuntimeError('存在旧服务，请先运行install完成统一迁移，再卸载；未停止任何进程')
  self.check_config();self.owned();self.idle();self.backup(self.plist)
  if self.registered():self.ctl('bootout',self.domain+'/'+LABEL,check=True)
  if self.plist.exists():self.plist.rename(self.plist.with_suffix('.plist.disabled.'+str(time.time_ns())))
  return {'action':'uninstall','changed':True,'loginStart':False}
 def status(self):
  return {'label':LABEL,'registered':self.registered(),'persistentConfig':self.plist.exists(),'legacyRegistered':self.registered(LEGACY),'legacyConfig':(self.agents/(LEGACY+'.plist')).exists()}
if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('action',choices=['plan','status','install','start','restart','uninstall','node']);parser.add_argument('--open',action='store_true');args=parser.parse_args()
 try:
  if args.action=='node':print(find_node());raise SystemExit(0)
  manager=Manager(Path(__file__).resolve().parent.parent)
  result={'label':LABEL,'config':config(manager.root)} if args.action=='plan' else getattr(manager,args.action)();print(json.dumps(result,ensure_ascii=False,indent=2))
  if args.open:subprocess.run(['/usr/bin/open',f'http://127.0.0.1:{manager.port}'],check=True)
 except Exception as e:print(json.dumps({'ok':False,'error':str(e)},ensure_ascii=False));raise SystemExit(1)
