import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {declaredFiles} from './handoff-files.mjs';
import {handoffDisplayTitle} from './native-session-title.mjs';

const HISTORY=path.join(import.meta.dirname,'history.mjs');

// Persist intent before dispatch. An interrupted dispatch must never be silently repeated.
export function createHandoffs({file, getConv, busy, dispatch, getJob, findNative=()=>null}) {
  let records=[];
  if(fs.existsSync(file)) { const parsed=JSON.parse(fs.readFileSync(file,'utf8')); if(!Array.isArray(parsed))throw Error('交接记录格式损坏');records=parsed; }
  const save=()=>{fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(records,null,2),{mode:0o600});fs.renameSync(tmp,file);};
  for(const r of records)if(['dispatching','running'].includes(r.status)){r.status='unknown';r.error='服务曾中断，请核对目标对话是否收到交接；为避免重复，不自动重发。';}
  const active=r=>['queued','dispatching','running','native_confirmation'].includes(r.status);
  function validate(p){
    if(!/^[\w-]{12,100}$/.test(p.key||''))throw Error('缺少有效的交接请求编号');
    if(!['claude','codex'].includes(p.agent))throw Error('请选择目标Agent');
    if(typeof p.summary!=='string'||!p.summary.trim()||Buffer.byteLength(p.summary)>24000)throw Error('交接内容为空或超过24KB');
    const source=getConv(p.source);if(!source)throw Error('来源对话不存在');
    const target=p.target?getConv(p.target):null;
    if(p.target&&(!target||target.src!==p.agent))throw Error('目标对话不存在或Agent不符');
    if(p.target===p.source)throw Error('不能交接给当前对话自己');
    if(p.fork&&(p.target||source.src!==p.agent))throw Error('只有交给同一 Agent 的新对话才能带完整上下文');
    // T094：切换到之前用过、但被占用的 Agent 时另开会话，从它的旧会话分叉
    if(p.forkFrom){const from=getConv(p.forkFrom);if(p.target||p.fork||!from||from.src!==p.agent)throw Error('分叉来源不存在或 Agent 不符');}
    if(p.thread!==undefined&&!(p.thread&&/^wt:[\w-]{8,64}$/.test(p.thread.id||'')&&typeof p.thread.title==='string'))throw Error('工作台对话信息无效');
    if(p.model!==undefined&&(typeof p.model!=='string'||!p.model||p.model.length>128))throw Error('模型无效');
    return {source,target};
  }
  function create(p){
    const quotaAt=typeof p.quotaAt==='string'&&p.quotaAt.length<=40&&Number.isFinite(Date.parse(p.quotaAt))?p.quotaAt:'';
    const fork=p.fork===true;const intent=[p.source,p.target||'',p.agent,p.summary];if(quotaAt)intent.push(quotaAt);if(fork)intent.push('fork');for(const k of ['thread','model','forkFrom'])if(p[k])intent.push(k,k==='thread'?p.thread.id:p[k]);
    if(p.images?.length)intent.push('images',p.images);
    const fingerprint=crypto.createHash('sha256').update(JSON.stringify(intent)).digest('hex');
    const old=records.find(r=>r.key===p.key);if(old){if(old.fingerprint!==fingerprint)throw Error('同一请求编号不能修改交接内容');return old;}
    const {source,target}=validate(p);
    if(records.some(r=>active(r)&&[r.source,r.target].some(id=>id&&[p.source,p.target].includes(id))))throw Error('相关对话已有未完成的接力，请先处理或取消');
    const r={key:p.key,fingerprint,source:p.source,sourceTitle:source.title,target:p.target||'',targetTitle:target?.title||`新建 ${p.agent==='codex'?'Codex':'Claude'} 对话`,agent:p.agent,project:source.project||'',summary:p.summary.trim(),createdAt:new Date().toISOString(),status:'queued'}; // T051：新建 Claude 目标也直接派发；旧记录里的 native_confirmation 仍按原逻辑识别
    if(quotaAt)r.quotaAt=quotaAt;
    if(fork)r.fork=true;
    if(p.thread)r.thread={id:p.thread.id,title:p.thread.title.slice(0,200)};
    if(p.model)r.model=p.model;
    if(p.images?.length)r.images=[...p.images];
    if(p.forkFrom)r.forkFrom=p.forkFrom;
    if(records.length>=5000)throw Error('交接记录已达上限，请先存档');records.push(r);save();return r;
  }
  async function tick(){
    for(const r of records){
      if(r.status==='native_confirmation'){const found=findNative(r.key);if(found){r.target=found.id;r.targetTitle=found.title;r.status='native_received';r.finishedAt=new Date().toISOString();save();}continue;}
      if(r.status==='running'){
        const j=getJob(r.job);if(!j){r.status='unknown';r.error='找不到执行记录，请先核对目标对话，避免重复发送。';save();continue;}
        if(r.quotaAt&&!r.startedAt&&j.events?.some(e=>e.type==='started')){r.startedAt=new Date().toISOString();save();}
        if(j.done){const result=j.result||{};r.status=result.status==='completed'?'completed':result.status==='locked'?'blocked':'failed';r.retryable=r.status==='blocked'&&!j.events?.some(e=>e.type==='started');r.error=result.error||j.events?.find(e=>['error','locked'].includes(e.type))?.message||'';if(result.threadId)r.target=r.agent+':'+result.threadId;if(r.status==='completed'){r.hasReply=!!result.reply?.trim();r.deliverables=declaredFiles(result.reply);}r.finishedAt=new Date().toISOString();save();}
      }
      if(r.status!=='queued')continue;
      try{
        const occupied = await busy(r.source) || (r.target && await busy(r.target));
        // A cancellation may have completed while checking either conversation.
        if (r.status !== 'queued') continue;
        if(occupied){r.waitReason='来源或目标仍在执行，或客户端占用目标会话';continue;}
        r.status='dispatching';delete r.waitReason;save();
        // T092：分叉的新对话已带完整上下文；其余接手方只拿引用，按需分页或搜索来源对话，不一次读完整记录
        const context=r.fork?'这是从来源对话分叉出的新对话，你已带着来源的完整上下文，直接按上面的交接继续，不要重复来源里已完成的工作。':`需要来源对话的更早细节时按需查，不要一次读完整记录：\`node "${HISTORY}" ${r.source}\` 看最近 20 条，加 \`--q 关键词\` 搜索，\`--before 序号\` 往前翻，\`--around 序号\` 看某条前后，\`--full 序号\` 读单条全文。`;
        const agentName=id=>id.startsWith('codex:')?'Codex':'Claude';
        // T094：工作台对话里的切换。增量与用户这次的消息已在 summary 里
        const prompt=r.thread?`工作台对话切换 · ${r.key}\n工作台对话：${handoffDisplayTitle(r.thread.title)}（${r.thread.id}）\n上一段由 ${agentName(r.source)} 负责：${r.source}\n来源项目：${r.project||'未归属'}\n\n${r.summary}\n\n你在这条工作台对话里接着做。后续使用中文沟通，保留此会话已有要求。先核对当前工作目录、相关文件与最新进度，不要重复上面已完成的工作；若已有要求冲突或权限不足，先说明，不要覆盖。\n如果有可验收的本机文件，在最终回复里逐行单列「交付物：\`项目/项目名/文件名.ext\`」，用真实工作区相对路径替换示例。`
          :`任务交接 · ${r.key}\n来源：${r.sourceTitle}\n来源对话：${r.source}\n来源项目：${r.project||'未归属'}\n\n${r.summary}\n\n后续使用中文沟通。请保留此对话已有要求。先核对来源项目、当前工作目录、相关文件与最新进度；若已有要求冲突或权限不足，先说明，不要覆盖。${context}\n如果有可验收的本机文件，在最终回复里逐行单列「交付物：\`项目/项目名/文件名.ext\`」，用真实工作区相对路径替换示例。只列本轮明确交付的文件，另行说明未完成项。`;
        const job=dispatch({src:r.agent,id:r.target,text:prompt,images:r.images||[],project:r.project,handoffKey:r.key,...(r.fork?{forkFrom:r.source}:r.forkFrom?{forkFrom:r.forkFrom}:{}),...(r.model?{model:r.model}:{})});r.job=job.id;r.status='running';save();
      }catch(e){if (r.status === 'cancelled') continue; r.status=r.status==='dispatching'?'failed':'blocked';r.retryable=r.status==='blocked';r.error=e.message;save();}
    }
  }
  let ticking=false;
  return {create,list:(id)=>records.filter(r=>!id||r.source===id||r.target===id).map(r=>({...r})),get:key=>records.find(r=>r.key===key),
    retry(key){const r=records.find(r=>r.key===key);if(!r||r.status!=='blocked'||!r.retryable)throw Error('无法安全重试，请先核对目标历史');r.status='queued';r.retryable=false;delete r.job;delete r.error;save();return r;},
    cancel(key){const r=records.find(r=>r.key===key);if(!r)throw Error('找不到交接');if(!['queued','native_confirmation'].includes(r.status))throw Error('已发出的交接不能撤回，请查看目标对话');r.status='cancelled';save();return r;},
    async tick(){if(ticking)return;ticking=true;try{await tick();}finally{ticking=false;}}
  };
}
