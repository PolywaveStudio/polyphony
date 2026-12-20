// 只读运行版本与发布门槛；不探测厂商、不启动任务、不执行重启。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const UI=['index.html','handoff-client.js','thread-client.js','draft-store.js','artifact-client.js'];
export function createReleaseHealth({dir,now=()=>new Date().toISOString(),pid=process.pid}){
 const startedAt=now();
 const snapshot=files=>Object.fromEntries(files.sort().map(name=>{try{return [name,hash(fs.readFileSync(path.join(dir,name)))]}catch{return [name,null]}}));
 // 包含服务根模块和已知的目录内运行依赖；前端是每次请求动态读取，单独标识。
 const runtimeFiles=()=>[...fs.readdirSync(dir).filter(n=>n.endsWith('.mjs')), ...['chrome/current-chrome-config.mjs','chrome/tun-launch.mjs'].filter(n=>fs.existsSync(path.join(dir,n)))];
 const initial=snapshot(runtimeFiles()),runtimeId=hash(JSON.stringify(initial));
 return ({jobs=[],handoffs=[]}={})=>{
  const disk=snapshot(runtimeFiles()),diskRuntimeId=hash(JSON.stringify(disk));
  const changedFiles=[...new Set([...Object.keys(initial),...Object.keys(disk)])].filter(n=>initial[n]!==disk[n]).sort();
  const activeJobs=[...jobs].filter(j=>!j.done).length;
  const pendingHandoffs=handoffs.filter(r=>['queued','dispatching','running','native_confirmation'].includes(r.status)).length;
  return {schema:1,product:'Polyphony',phase:'1.0-closeout',pid,startedAt,runtimeId,diskRuntimeId,restartRequired:runtimeId!==diskRuntimeId,changedFiles,uiId:hash(JSON.stringify(snapshot([...UI]))),activeJobs,pendingHandoffs,unresolvedHandoffs:handoffs.filter(r=>r.status==='unknown').length,canRestart:activeJobs===0&&pendingHandoffs===0};
 };
}
