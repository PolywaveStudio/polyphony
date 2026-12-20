// 计划批次契约：只读校验，不派发、不写执行状态；真实执行仍由监督者管理。
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const CONDITIONS={'browser-renderer':'可用的浏览器渲染环境'};
const LABELS={planned:'计划事项，无未满足的前置条件','waiting-condition':'等待环境确认','waiting-dependency':'等待前置交付',blocked:'已声明阻塞'};
const protectedPaths=['relay'];
export const ACCEPTANCE_DIR='relay/acceptance';
const EVIDENCE={missing:'交付物缺失',present:'交付物已存在，尚未验收',accepted:'已验收：记录与当前计划及交付物指纹一致（未核验审阅者身份）',stale:'验收依据或交付物已变化，需重新验收',unbound:'旧验收记录未绑定计划，需重新核对',deferred:'本次核验读取预算不足，请拆分批次核验',rejected:'验收未通过',invalid:'验收记录格式无效，未采信'};
const protectedRoots=new Set(['.git','.codex','.agents','.aws','data','user-state.json','回收站','用量','附件','TASKS.md']);
function relativePath(value){
 if(typeof value!=='string'||!value||value.length>512||value.includes('\\')||value.startsWith('/')||/[\x00-\x1f]/.test(value))return false;
 const p=value.replace(/\/$/,'');const parts=p.split('/');
 if(protectedPaths.some(q=>p===q||p.startsWith(q+'/')||q.startsWith(p+'/')))return false;
 return parts.every(s=>s&&s!=='.'&&s!=='..')&&!protectedRoots.has(parts[0])&&!parts.includes('.git')&&!parts.includes('TASKS.md');
}
const text=(s,max=1000)=>typeof s==='string'&&s.trim().length>0&&s.length<=max;
function noLinkedAncestor(value,rootDir){let cursor=rootDir;for(const part of value.replace(/\/$/,'').split('/')){cursor=path.join(cursor,part);try{if(fs.lstatSync(cursor).isSymbolicLink())return false}catch(e){if(e.code==='ENOENT')return true;return false}}return true}
export function evaluateBatchQueue(manifest,{completedIds=[],conditions={},rootDir}={}){
 const errors=[];if(!manifest||manifest.version!==1||!Array.isArray(manifest.items)||manifest.items.length>50)return{valid:false,items:[],errors:['计划必须为版本1，且最多50项']};
 const ids=new Set();
 for(const [i,t]of manifest.items.entries()){
  const label=`第${i+1}项`;
  if(!t||typeof t!=='object'||Array.isArray(t)){errors.push(label+'格式无效');continue}
  if(typeof t.id!=='string'||!/^[a-z][a-z0-9-]{1,39}$/.test(t.id)||ids.has(t.id))errors.push(label+'编号无效或重复');else ids.add(t.id);
  if(!text(t.title,120)||!text(t.objective))errors.push(label+'缺少有效标题或目标');
  if(!Number.isSafeInteger(t.budgetMinutes)||t.budgetMinutes<1||t.budgetMinutes>15)errors.push(label+'预算须为1至15分钟');
  if(!['any','codex','claude'].includes(t.preferredOwner))errors.push(label+'建议执行者无效');
  if(!Array.isArray(t.deliverables)||!t.deliverables.length||t.deliverables.length>20||!t.deliverables.every(relativePath))errors.push(label+'交付物必须是本项目内非保护路径');
  if(!t.scope||!Array.isArray(t.scope.write)||!t.scope.write.length||t.scope.write.length>20||!t.scope.write.every(relativePath))errors.push(label+'写入边界必须明确且不可越界');
  if(Array.isArray(t.deliverables)&&Array.isArray(t.scope?.write)&&t.deliverables.every(relativePath)&&t.scope.write.every(relativePath)){
   const writes=t.scope.write.map(p=>p.replace(/\/$/,''));if(!t.deliverables.every(d=>writes.some(w=>d===w||d.startsWith(w+'/'))))errors.push(label+'交付物不在声明的写入范围内');
  }
  if(rootDir&&Array.isArray(t.deliverables)&&Array.isArray(t.scope?.write)&&[...t.deliverables,...t.scope.write].some(p=>relativePath(p)&&!noLinkedAncestor(p,rootDir)))errors.push(label+'路径含符号链接，需显式真实写入边界');
  if(!Array.isArray(t.acceptance)||!t.acceptance.length||t.acceptance.length>20||!t.acceptance.every(s=>text(s)))errors.push(label+'缺少具体验收条件');
  if(!Array.isArray(t.dependsOn)||t.dependsOn.length>50||!t.dependsOn.every(s=>typeof s==='string'))errors.push(label+'依赖格式无效');
  if(!Array.isArray(t.requires)||!t.requires.every(s=>typeof s==='string'&&Object.hasOwn(CONDITIONS,s)))errors.push(label+'环境条件不受支持');
  if(t.blockedReason!=null&&!text(t.blockedReason,500))errors.push(label+'阻塞原因无效');
  if(Object.hasOwn(t,'status')||Object.hasOwn(t,'running')||Object.hasOwn(t,'command'))errors.push(label+'计划不接受执行状态或自动执行命令');
 }
 if(errors.length)return{valid:false,items:[],errors};
 const byId=new Map(manifest.items.map(t=>[t.id,t]));
 for(const t of manifest.items)for(const dep of t.dependsOn)if(!byId.has(dep))errors.push(t.id+'引用不存在的前置批次');
 const visiting=new Set(),visited=new Set();function visit(id){if(visiting.has(id)){errors.push('计划依赖存在循环');return}if(visited.has(id)||!byId.has(id))return;visiting.add(id);for(const dep of byId.get(id).dependsOn)visit(dep);visiting.delete(id);visited.add(id)}for(const id of byId.keys())visit(id);
 if(errors.length)return{valid:false,items:[],errors:[...new Set(errors)]};
 const completed=new Set(completedIds);
 const items=manifest.items.map(t=>{
  const reasons=[];if(t.blockedReason)reasons.push(t.blockedReason);
  const dependencies=t.dependsOn.filter(id=>!completed.has(id));for(const id of dependencies)reasons.push('等待前置交付：'+byId.get(id).title);
  const missing=t.requires.filter(key=>conditions[key]!==true);for(const key of missing)reasons.push('尚未确认：'+CONDITIONS[key]);
  const readiness=t.blockedReason?'blocked':dependencies.length?'waiting-dependency':missing.length?'waiting-condition':'planned';
  return{id:t.id,title:t.title,objective:t.objective,preferredOwner:t.preferredOwner,budgetMinutes:t.budgetMinutes,deliverables:t.deliverables,scope:{write:t.scope.write},acceptance:t.acceptance,dependsOn:t.dependsOn,requires:t.requires,readiness,readinessLabel:LABELS[readiness],reasons,execution:'not-dispatched'};
 });
 return{valid:true,items,errors:[]};
}
// 完成凭据：文件存在只算“已交付”；只有绑定当前计划的验收记录且逐个指纹匹配当前文件才算完成，可解除依赖。
function regularFile(rootDir,rel){if(!noLinkedAncestor(rel,rootDir))return null;try{const f=path.join(rootDir,rel),st=fs.lstatSync(f);return st.isFile()&&!st.isSymbolicLink()&&st.size>0&&st.size<=8388608?f:null}catch{return null}}
const sha=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
export function batchContractHash(item){return createHash('sha256').update(JSON.stringify({id:item.id,title:item.title,objective:item.objective,preferredOwner:item.preferredOwner,budgetMinutes:item.budgetMinutes,deliverables:item.deliverables,scope:{write:item.scope.write},acceptance:item.acceptance,dependsOn:item.dependsOn,requires:item.requires,blockedReason:item.blockedReason??null})).digest('hex')}
export function assessCompletion(item,rootDir,{budget}={}){
 const files=item.deliverables.map(rel=>regularFile(rootDir,rel));
 if(files.some(f=>!f))return{level:'missing',label:EVIDENCE.missing};
 const recFile=regularFile(rootDir,`${ACCEPTANCE_DIR}/${item.id}.json`);
 if(!recFile)return{level:'present',label:EVIDENCE.present};
 if(fs.statSync(recFile).size>65536)return{level:'invalid',label:EVIDENCE.invalid};
 let r;try{r=JSON.parse(fs.readFileSync(recFile,'utf8'))}catch{return{level:'invalid',label:EVIDENCE.invalid}}
 const keys=['version','itemId','verdict','reviewer','reviewedAt','subjects',...(r?.version===2?['contractSha256']:[])];
 const ok=r&&typeof r==='object'&&!Array.isArray(r)&&Object.keys(r).every(k=>keys.includes(k))&&[1,2].includes(r.version)&&(r.version===1||typeof r.contractSha256==='string'&&/^[a-f0-9]{64}$/.test(r.contractSha256))&&r.itemId===item.id&&['pass','fail'].includes(r.verdict)&&text(r.reviewer,80)&&text(r.reviewedAt,40)&&!Number.isNaN(Date.parse(r.reviewedAt))&&Array.isArray(r.subjects)&&r.subjects.length===item.deliverables.length&&r.subjects.every(x=>x&&Object.keys(x).length===2&&typeof x.path==='string'&&item.deliverables.includes(x.path)&&typeof x.sha256==='string'&&/^[a-f0-9]{64}$/.test(x.sha256))&&new Set(r.subjects.map(x=>x.path)).size===item.deliverables.length;
 if(!ok)return{level:'invalid',label:EVIDENCE.invalid};
 const base={reviewer:r.reviewer,reviewedAt:r.reviewedAt};
 if(r.verdict==='fail')return{level:'rejected',label:EVIDENCE.rejected,...base};
 if(r.version===1)return{level:'unbound',label:EVIDENCE.unbound,...base};
 if(r.contractSha256!==batchContractHash(item))return{level:'stale',label:EVIDENCE.stale,...base};
 const bytes=files.reduce((n,f)=>n+fs.statSync(f).size,0);
 if(budget&&bytes>budget.remaining)return{level:'deferred',label:EVIDENCE.deferred,...base};
 if(budget)budget.remaining-=bytes;
 const current=new Map(item.deliverables.map((rel,i)=>[rel,sha(files[i])]));
 return r.subjects.every(x=>current.get(x.path)===x.sha256)?{level:'accepted',label:EVIDENCE.accepted,...base}:{level:'stale',label:EVIDENCE.stale,...base};
}
export function readBatchQueue({file,rootDir=path.dirname(file)}={}){
 const base={available:false,valid:false,items:[],errors:[],message:'尚无计划批次',revision:null,recordedAt:null,dispatchConnected:false};
 try{
  const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>262144)throw Error('不可读');
  const raw=fs.readFileSync(file,'utf8'),manifest=JSON.parse(raw),checked=evaluateBatchQueue(manifest,{rootDir});
  const budget={remaining:64*1024*1024};
  const evidence=checked.valid?Object.fromEntries(manifest.items.map(t=>[t.id,assessCompletion(t,rootDir,{budget})])):{};
  const evaluated=checked.valid?evaluateBatchQueue(manifest,{rootDir,completedIds:Object.keys(evidence).filter(id=>evidence[id].level==='accepted')}):checked;
  for(const t of evaluated.items)t.evidence=evidence[t.id];
  return{...base,...evaluated,available:true,revision:createHash('sha256').update(raw).digest('hex'),recordedAt:st.mtimeMs,message:evaluated.valid?'这是计划清单，尚未接入自动派发；实际执行状态见上方监督记录':'计划校验失败，未给出可执行项'};
 }catch(e){return{...base,message:e.code==='ENOENT'?base.message:'计划文件暂不可读'}}
}
