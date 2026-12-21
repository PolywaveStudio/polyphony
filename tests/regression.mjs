import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {createHandoffs} from '../handoff.mjs';

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'polyphony-test-'));
after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const ws=tmp+'/scope', outside=ws+'-other', data=tmp+'/cache';
const env={TMPDIR:os.tmpdir(),HOME:tmp,PATH:process.env.PATH,CODEX_HOME:tmp+'/.codex',WORKBENCH_NO_CLAUDE:'1'};
const code=tmp+'/app';
fs.mkdirSync(code);
for (const f of fs.readdirSync(path.join(import.meta.dirname,'..')).filter(f=>f.endsWith('.mjs')))
  fs.copyFileSync(path.join(import.meta.dirname,'..',f),code+'/'+f);
fs.cpSync(path.join(import.meta.dirname,'../service'),code+'/service',{recursive:true});
fs.writeFileSync(code+'/polyphony.env',[
  'PORT=4888','POLYPHONY_WORKSPACE="$HOME/scope"','WORKBENCH_DATA_DIR="$HOME/cache"',
  'CLAUDE_BIN="$HOME/tool a"','CODEX_BIN="$HOME/tool b"','POLYPHONY_INIT=0'
].join('\n'));
const node=(args,extra={})=>execFileSync(process.execPath,args,{env:{...env,...extra},cwd:tmp,encoding:'utf8'});
test('cancel while source/target pending, including failure',async()=>{
  for(const phase of ['source','target','error']){
    let resolve,reject,sent=0;
    const waiting=new Promise((ok,bad)=>{resolve=ok;reject=bad});
    const h=createHandoffs({file:tmp+'/'+phase+'.json',getConv:()=>({src:'codex',title:'demo'}),
      busy:id=>phase==='target'&&id==='source'?false:waiting,dispatch:()=>({id:++sent})});
    const {key}=h.create({key:'demo_request_001',source:'source',target:'target',agent:'codex',summary:'test'});
    const run=h.tick(); await Promise.resolve();
    h.cancel(key);
    if(phase==='error') reject(Error('offline')); else resolve(false);
    await run;await h.tick();assert.equal(sent,0);assert.equal(h.get(key).status,'cancelled');
  }
});
test('configuration from another cwd; no implicit template',()=>{
  const out=node(['--input-type=module','-e',`await import(${JSON.stringify(code+'/indexer.mjs')});const {CLAUDE_BIN,CODEX_BIN,WORKBENCH_DATA_DIR,PORT}=process.env;console.log(JSON.stringify({CLAUDE_BIN,CODEX_BIN,WORKBENCH_DATA_DIR,PORT}))`]);
  const e=JSON.parse(out);
  assert.equal(e.CLAUDE_BIN,tmp+'/tool a');assert.equal(e.CODEX_BIN,tmp+'/tool b');
  assert.equal(e.WORKBENCH_DATA_DIR,data);assert.equal(e.PORT,'4888');
  assert.ok(!fs.existsSync(ws+'/TASKS.md'));
  assert.equal(JSON.parse(node([code+'/config.mjs','--service'],{PORT:'4999'})).port,4999);
});
test('workspace-specific history and offline proxy failure',()=>{
  const getPath=workspace=>node(['--input-type=module','-e',`const cfg=await import(${JSON.stringify(code+'/config.mjs')});console.log(cfg.INDEX_DB)`],{POLYPHONY_WORKSPACE:workspace});
  assert.notEqual(getPath(ws),getPath(outside));
  node(['--input-type=module','-e',`
    await import(${JSON.stringify(code+'/config.mjs')});
    const {prepareRestrictedLaunch}=await import(${JSON.stringify(code+'/restricted-launch.mjs')});
    const assert=await import('node:assert/strict');
    await assert.rejects(prepareRestrictedLaunch('stub',[],{probe:()=>false}),/代理不可用/);
  `],{POLYPHONY_PROXY:'http://127.0.0.1:7890'});
});
test('manager probes configured port without touching launchd',()=>{
  execFileSync('python3',['-c',`
from manage import Manager
from types import SimpleNamespace
seen=[]
def run(args):
 seen.append(args)
 return SimpleNamespace(stdout='')
m=Manager('..',run=run)
m.listener()
assert m.port==4888 and '-iTCP:4888' in seen[0]
`],{cwd:code+'/service',env});
});
test('workspace, both sources, new projects, history and degraded mode',async()=>{
  Object.assign(process.env,env,{POLYPHONY_INIT:'1',POLYPHONY_WORKSPACE:ws,WORKBENCH_DATA_DIR:data});
  const idx=await import(code+'/indexer.mjs');
  assert.equal(idx.readTasks()[0].project,'示例');
  const ts='2026-01-01T00:00:00Z';
  const dir=tmp+'/.claude/projects/fixture';
  fs.mkdirSync(dir,{recursive:true});fs.mkdirSync(outside);
  fs.symlinkSync(outside,ws+'/alias');
  for (const [id,cwd] of [['yes',ws],['no',outside],['alias',ws+'/alias']])
    fs.writeFileSync(dir+'/'+id+'.jsonl',JSON.stringify({type:'user',uuid:id,cwd,timestamp:ts,message:{content:'T100 项目/Alpha/ demo'}})+'\n');
  fs.mkdirSync(env.CODEX_HOME);
  const c=new DatabaseSync(env.CODEX_HOME+'/state_5.sqlite');
  c.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,title TEXT,cwd TEXT,created_at INTEGER,archived INTEGER,source TEXT)');
  for(const [id,cwd] of [['ok',ws],['out',outside]]){
    const f=tmp+'/'+id+'.jsonl';
    fs.writeFileSync(f,JSON.stringify({type:'response_item',timestamp:ts,payload:{type:'message',role:'user',content:[{text:'T100 test'}]}})+'\n');
    c.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?)').run(id,f,'demo',cwd,1700000000,0,'vscode');
  }
  await idx.buildIndex();
  const db=idx.openDb();
  assert.deepEqual(db.prepare('SELECT id FROM convs ORDER BY id').all().map(r=>r.id),['claude:yes','codex:ok']);
  assert.match(node([code+'/history.mjs','claude:yes','--json']),/T100/);
  fs.mkdirSync(ws+'/项目/Alpha');
  fs.appendFileSync(ws+'/TASKS.md','\n| T100 | Test | Claude | doing | 项目/Alpha/ | x | y |\n');
  c.exec('ALTER TABLE threads ADD COLUMN thread_source TEXT; ALTER TABLE threads ADD COLUMN name TEXT');
  await idx.buildIndex();
  assert.equal(idx.readTasks().find(t=>t.id==='T100').project,'Alpha');
  assert.equal(JSON.parse(db.prepare("SELECT projects FROM convs WHERE id='claude:yes'").get().projects).Alpha,1);
  c.exec('DROP TABLE threads');c.close();
  fs.writeFileSync(ws+'/new.md','new');
  await assert.rejects(idx.buildIndex(),/Codex/);
  assert.ok(db.prepare("SELECT 1 FROM files WHERE path='new.md'").get());
  db.close();
});

test('transcript tail: appended, split, rewritten and truncated files match a full read', async()=>{
  const {tailReader,scriptOnly}=await import('../transcript-tail.mjs');
  const file=tmp+'/tail.jsonl'; let lines=0;
  const read=tailReader({fresh:()=>[],line:(s,b)=>{lines++;s.push(b.toString())}});
  const get=()=>read(file,({state,rest})=>[[...state],rest?rest.toString():'']);
  fs.writeFileSync(file,'一\n二\n'); assert.deepEqual(await get(),[['一','二'],'']);
  const three=Buffer.from('三\n四'); // 切在多字节字符中间
  fs.appendFileSync(file,three.subarray(0,2)); assert.equal((await get())[0].length,2);
  fs.appendFileSync(file,three.subarray(2));
  for(const r of await Promise.all([get(),get(),get()]))assert.deepEqual(r,[['一','二','三'],'四']);
  assert.equal(lines,3); // 每行只处理一次，并发也不重复
  fs.writeFileSync(file,'甲\n乙\n丙\n丁\n戊\n'); assert.deepEqual((await get())[0],['甲','乙','丙','丁','戊']);
  fs.writeFileSync(file,'甲\n'); assert.deepEqual((await get())[0],['甲']);
  fs.rmSync(file); await assert.rejects(get());
  fs.writeFileSync(file,'{"entrypoint":"sdk-cli"}\n'); assert.equal(await scriptOnly(file),true);
  fs.appendFileSync(file,'{"entrypoint":"claude-vscode"}\n'); assert.equal(await scriptOnly(file),false);
  assert.equal(await scriptOnly(tmp+'/没有.jsonl'),false);
});

// 对话正文来自模型，可能夹带网页或文件里的内容。渲染后只允许固定的标签和属性，任何写法都不能带出事件属性。
test('message markdown: nested links and file paths cannot inject attributes', async()=>{
  const vm=await import('node:vm'),root=path.join(import.meta.dirname,'..');
  const page=fs.readFileSync(root+'/index.html','utf8'),pick=re=>{const m=page.match(re);assert.ok(m,String(re));return m[0]};
  const el=()=>({append(){}}),ctx=vm.createContext({window:{},document:{addEventListener(){},createElement:el,head:el(),body:el()},CURCONV:null});
  vm.runInContext(fs.readFileSync(root+'/artifact-client.js','utf8')+'\nvar WorkbenchArtifacts=window.WorkbenchArtifacts||globalThis.WorkbenchArtifacts;\n'
    +pick(/^const esc = .*$/m)+'\n'+pick(/^function md\(src\)\{[\s\S]*?^\}/m)+'\n'+pick(/^function inline\(t\)\{[\s\S]*?^\}/m),ctx);
  const md=(text,cwd)=>{ctx.CURCONV=cwd?{cwd,project:'示例'}:null;ctx.src=text;return vm.runInContext('md(src)',ctx)};
  // 按浏览器的规则拆属性：引号里的内容整体算值，引号外的都算属性名
  const attrs=html=>[...html.matchAll(/<[a-z][a-z0-9]*((?:[^>"]|"[^"]*")*)>/g)].flatMap(m=>[...m[1].matchAll(/([^\s"=\/>]+)(?:\s*=\s*("[^"]*"|[^\s>]+))?/g)].map(a=>a[1]));
  const ok=new Set(['href','target','rel','data-artifact-open']),x='onmouseover=window.__x=3//';
  for(const text of [
    `[报告](<https://a.test/[b](https://y/${x})>)`, `[报告](</t/[b](https://y/${x})/a.md>)`,
    `看 \`/t/[b](https://y/${x})/a.md\``, `看 \`/t/[b](<https://y/${x}>)/a.md\``, `\`项目/x/[b](https://y/${x})/a.md\``,
    `| 甲 | 乙 |\n|---|---|\n| \`/t/[b](https://y/${x})/a.md\` | 值 |`, `**[a](https://x/**${x}) b**`, `[a](https://x/\`${x}) \`${x}\``,
    `<img src=x onerror=${x}>`, `[a](javascript:${x})`
  ]) for(const cwd of ['','/w/项目/示例']){
    const html=md(text,cwd);
    assert.deepEqual(attrs(html).filter(a=>!ok.has(a)),[],text+'\n'+html);
    assert.doesNotMatch(html,/href="javascript:/i);
  }
  // 正常写法照旧
  assert.equal(md('[文档](https://a.test/x?a=1&b=2)'),'<p><a href="https://a.test/x?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">文档</a></p>');
  assert.match(md('[报告](/t/报告.md)'),/^<p><a href="\/api\/artifacts\/meta\?path=[^"]+" data-artifact-open="\/t\/报告\.md">报告<\/a><\/p>$/);
  assert.match(md('见 `/t/a.md`'),/data-artifact-open="\/t\/a\.md"><code>\/t\/a\.md<\/code><\/a>/);
  assert.equal(md('[`run`](https://a.test/) 用 `npm test`，**重点**'),'<p><a href="https://a.test/" target="_blank" rel="noopener noreferrer"><code>run</code></a> 用 <code>npm test</code>，<strong>重点</strong></p>');
  assert.equal(md('| 名 | 值 |\n|---|---|\n| a | `b` |'),'<table><tr><th>名</th><th>值</th></tr><tr><td>a</td><td><code>b</code></td></tr></table>');
});

// 自启动没有终端里的 PATH。版本管理工具装的 Node 也要找得到，太旧的要跳过，找不到要说清楚。
test('service finds Node from version managers and skips old ones',()=>{
  const home=tmp+'/nodes',put=(dir,v)=>{fs.mkdirSync(home+'/'+dir,{recursive:true});fs.writeFileSync(home+'/'+dir+'/node','#!/bin/sh\necho '+v+'\n',{mode:0o755})};
  const find=(PATH='/usr/bin:/bin')=>execFileSync('python3',['-c',`
import manage
manage.SYSTEM_BIN=[]
try: print(manage.find_node())
except RuntimeError as e: print('ERR',e)
`],{cwd:code+'/service',env:{HOME:home,PATH},encoding:'utf8'}).trim();
  fs.mkdirSync(home);
  assert.match(find(),/^ERR .*Node\.js 24/);
  put('.nvm/versions/node/v9.0.0/bin','9.0.0');put('.nvm/versions/node/v22.1.0/bin','22.1.0');
  assert.match(find(),/^ERR .*22\.1\.0/);
  put('.local/share/fnm/node-versions/v24.1.0/installation/bin','24.1.0');
  assert.equal(find(),home+'/.local/share/fnm/node-versions/v24.1.0/installation/bin/node');
  put('.nvm/versions/node/v24.2.0/bin','24.2.0');put('.nvm/versions/node/v24.10.0/bin','24.10.0');
  assert.equal(find(),home+'/.nvm/versions/node/v24.10.0/bin/node');
  put('mine','25.0.0'); // 安装时终端里正在用的优先，并写进自启动配置
  assert.equal(find(home+'/mine:/usr/bin:/bin'),home+'/mine/node');
  const plan=execFileSync('python3',['-c',"import manage;manage.SYSTEM_BIN=[];print(manage.config('..')['EnvironmentVariables']['PATH'])"],{cwd:code+'/service',env:{HOME:home,PATH:home+'/mine:/usr/bin:/bin'},encoding:'utf8'});
  assert.ok(plan.startsWith(home+'/mine:/usr/local/bin:'),plan);
  put('old','18.0.0');
  assert.equal(find(home+'/old:/usr/bin:/bin'),home+'/.nvm/versions/node/v24.10.0/bin/node');
});

test('other sites cannot frame the workbench',async()=>{
  const {spawn}=await import('node:child_process'),{default:http}=await import('node:http');
  for(const f of fs.readdirSync(path.join(import.meta.dirname,'..')).filter(f=>/\.(js|html)$/.test(f)))fs.copyFileSync(path.join(import.meta.dirname,'..',f),code+'/'+f);
  fs.cpSync(path.join(import.meta.dirname,'../chrome'),code+'/chrome',{recursive:true});
  const home=tmp+'/frame';fs.mkdirSync(home);
  const child=spawn(process.execPath,['--no-warnings','server.mjs'],{cwd:code,env:{...env,HOME:home,PORT:'4889',POLYPHONY_WORKSPACE:home+'/ws',POLYPHONY_INIT:'1',WORKBENCH_DATA_DIR:home+'/data',WORKBENCH_CURRENT_CHROME:'0'},stdio:'ignore'});
  try{
    const get=p=>new Promise((ok,no)=>http.get('http://127.0.0.1:4889'+p,r=>{r.resume();ok(r)}).on('error',no));
    let r;for(let i=0;i<60&&!r;i++){r=await get('/').catch(()=>null);if(!r)await new Promise(z=>setTimeout(z,150))}
    assert.equal(r?.statusCode,200);
    for(const p of ['/','/api/health','/api/nope','/api/artifacts/raw?path=x']){const h=(await get(p)).headers;assert.equal(h['x-frame-options'],'SAMEORIGIN',p)}
    assert.match(r.headers['content-security-policy'],/frame-ancestors 'self'/);
  }finally{child.kill()}
});

// 新用户还没装好时，要说清缺什么、怎么办；装好后不用重启就能找到。
test('missing Claude or Codex is explained, and found once installed',async()=>{
  const {claudeBin,codexBin,MISSING}=await import(path.join(import.meta.dirname,'../agent-bin.mjs'));
  const home=tmp+'/bins',none={home,system:[],app:home+'/none',env:{PATH:home+'/p'}};
  assert.equal(claudeBin(none),'');assert.equal(codexBin(none),'');
  for(const [src,name] of [['claude','CLAUDE_BIN'],['codex','CODEX_BIN']]){assert.match(MISSING[src],/没有找到/);assert.ok(MISSING[src].includes(name));assert.ok(MISSING[src].length<=160,'界面最多显示 160 字')}
  fs.mkdirSync(home+'/p',{recursive:true});for(const n of ['claude','codex'])fs.writeFileSync(home+'/p/'+n,'',{mode:0o755});
  assert.equal(claudeBin(none),home+'/p/claude');assert.equal(codexBin(none),home+'/p/codex');
  assert.equal(codexBin({...none,env:{PATH:home+'/p',CODEX_BIN:home+'/typo'}}),''); // 指定错了就直说，不悄悄换成别的
  const {createCodexSend}=await import(path.join(import.meta.dirname,'../codex-bridge.mjs'));
  const r=await createCodexSend({bin:()=>''})({cwd:tmp,text:'你好'});
  assert.equal(r.status,'failed');assert.equal(r.delivery,'not_sent');assert.equal(r.error,MISSING.codex);
});
test('occupied port is explained instead of a stack trace',async()=>{
  const {spawn}=await import('node:child_process'),{default:http}=await import('node:http');
  const home=tmp+'/port';fs.mkdirSync(home);
  const start=()=>new Promise(ok=>{let err='';const c=spawn(process.execPath,['--no-warnings','server.mjs'],{cwd:code,env:{...env,HOME:home,PORT:'4891',POLYPHONY_WORKSPACE:home+'/ws',POLYPHONY_INIT:'1',WORKBENCH_DATA_DIR:home+'/data',WORKBENCH_CURRENT_CHROME:'0'},stdio:['ignore','ignore','pipe']});c.stderr.on('data',d=>err+=d);const t=setTimeout(()=>c.kill(),8000);c.on('exit',n=>{clearTimeout(t);ok({n,err})})});
  for(const [body,want] of [['hi',/端口 4891 已被其他程序占用[^]*PORT=/],['{"schema":1,"product":"Polyphony"}',/已经有一个 Polyphony 在运行[^]*http:\/\/127\.0\.0\.1:4891/]]){
    const s=http.createServer((q,r)=>r.end(body));await new Promise(ok=>s.listen(4891,'127.0.0.1',ok));
    const {n,err}=await start();s.close();s.closeAllConnections();
    assert.equal(n,1);assert.match(err,want);assert.doesNotMatch(err,/EADDRINUSE|\n\s+at /);
  }
});
