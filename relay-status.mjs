// 只读投影监督记录；不派单、不修改监督状态、不返回会话ID或原始额度对象。
import fs from 'node:fs';
import path from 'node:path';
const PHASES={starting:'启动准备',active:'阶段间等待',running:'执行阶段',waiting_legacy_boundary:'等待上一执行者交接',trickle_wait_claude:'涓流等待额度刷新',blocked_claude_model:'Claude 模型不符，已阻塞',blocked_no_delta:'等待阻塞条件变化，未派发模型',final_wait_deadline:'最终收尾，等待截止',finished:'监督已结束',stopped:'监督已停止',failed:'监督发生错误'};
const RESULTS={completed:'本轮执行结束',failed:'本轮执行失败',error:'本轮发生错误',closed:'本轮连接关闭',locked:'会话被占用',quota_checkpoint:'额度保护收尾',interrupted:'本轮已中断',timeout:'本轮超时',model_mismatch:'执行模型不符'};
function readJson(file){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>262144)throw Error('记录不可读');return{value:JSON.parse(fs.readFileSync(file,'utf8')),mtime:st.mtimeMs}}
const probeDefault=pid=>{if(!Number.isSafeInteger(pid)||pid<=0)return'unknown';try{process.kill(pid,0);return'alive'}catch(e){return e.code==='ESRCH'?'stopped':'unknown'}};
// 交接检查点按合同六项核对；只报告状态与缺项，不改写文件，也不把“完整”当作验收通过。
const CHECKPOINT_FIELDS=['状态','新增','证据','产物','风险','下一步'];
const CHECKPOINT_STATUS={blocked:'已阻塞',partial:'部分完成',done:'已完成'};
export function readCheckpoint(file){
 try{const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>65536)return null}catch{return null}
 const found={};for(const line of fs.readFileSync(file,'utf8').split('\n')){const m=line.match(/^(状态|新增|证据|产物|风险|下一步)[：:]\s*(.*)$/);if(m&&!Object.hasOwn(found,m[1]))found[m[1]]=m[2].trim()}
 const missing=CHECKPOINT_FIELDS.filter(k=>!found[k]);const code=(found['状态']||'').match(/^[a-z_]+/)?.[0];
 const next=found['下一步']||'';const vagueNext=!!next&&(next.length<12||/继续优化|继续完善|持续改进/.test(next));
 return{status:Object.hasOwn(CHECKPOINT_STATUS,code)?code:'unknown',statusLabel:CHECKPOINT_STATUS[code]||'状态未标明',complete:!missing.length&&!vagueNext,missing,vagueNext};
}
export function readRelayStatus({dir,now=Date.now(),probePid=probeDefault}={}){
 const base={available:false,message:'尚无接力运行记录',phase:'unknown',phaseLabel:'未确认',owner:'未确认',round:0,recordedAt:null,deadline:null,stale:false,process:'unknown',lastResult:null,documents:[],checkpoint:readCheckpoint(path.join(dir,'CHECKPOINT.md'))};
 for(const name of ['CHECKPOINT.md','DELIVERY.md'])try{const st=fs.lstatSync(path.join(dir,name));if(st.isFile()&&!st.isSymbolicLink())base.documents.push({name,mtime:st.mtimeMs})}catch{}
 let stored;try{stored=readJson(path.join(dir,'state.json'))}catch(e){if(e.code!=='ENOENT')base.message='接力记录暂不可读';return base}
 const state=stored.value;if(!state||typeof state!=='object'||Array.isArray(state)){base.message='接力记录格式异常';return base}
 let policy={};try{policy=readJson(path.join(dir,'policy.json')).value||{}}catch{}
 const batchMs=Number.isFinite(policy.batchMs)&&policy.batchMs>=60000&&policy.batchMs<=3600000?policy.batchMs:900000;
 const phase=typeof state.phase==='string'&&Object.hasOwn(PHASES,state.phase)?state.phase:'unknown';
 const recordedAt=stored.mtime,clockInvalid=recordedAt>now+60000,stale=clockInvalid||now-recordedAt>Math.max(600000,batchMs*2+60000);
 const rawDeadline=Date.parse(policy.deadline||state.deadline||'');const deadline=Number.isFinite(rawDeadline)?rawDeadline:null;
 const terminal=['finished','stopped','failed','blocked_claude_model'].includes(phase),expired=!!deadline&&now>=deadline;
 let processState='unknown';try{const probed=probePid(state.pid);if(['alive','stopped','unknown'].includes(probed))processState=probed}catch{}
 let message='监督记录不代表交付验收通过';
 if(!terminal&&processState==='stopped')message='监督进程已退出，记录可能尚未更新';
 else if(!terminal&&expired)message='已到接力截止时间，执行结束状态待确认';
 else if(stale&&!terminal)message=clockInvalid?'记录时间异常，当前状态未确认':'记录较旧，当前执行状态未确认';
 else if(processState==='unknown'&&!terminal)message='进程存活情况未核验；以下为监督记录';
 return{...base,available:true,message,phase,phaseLabel:PHASES[phase]||'未知记录状态',owner:state.owner==='codex'?'Codex':state.owner==='claude'?'Claude Code':'未确认',round:Number.isSafeInteger(state.round)&&state.round>=0?state.round:0,recordedAt,deadline,stale,expired,process:processState,lastResult:typeof state.lastResult==='string'&&Object.hasOwn(RESULTS,state.lastResult)?RESULTS[state.lastResult]:null};
}
