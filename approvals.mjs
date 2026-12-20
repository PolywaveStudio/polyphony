import { randomUUID } from 'node:crypto';
// 每个 job 私有的待审批集合；响应只能消费一次，终结立即拒绝所有遗留请求。
// onSettle(approved, reason)：reason 为 user / timeout / closed，供调用方把拒绝原因如实告诉 Agent 和用户。
export function requestWebApproval(job, request, {timeoutMs=60000,onExpire,onSettle}={}) {
  if(job.done || job.approvalsClosed){onSettle?.(false,'closed');return Promise.resolve(false);}
  job.approvals ||= new Map();
  const approvalId=randomUUID(), expiresAt=Date.now()+timeoutMs;
  return new Promise(resolve=>{
    const settle=(approved,reason)=>{
      if(!job.approvals.delete(approvalId)) return false;
      clearTimeout(timer);
      job.events.push({type:'approval-resolved',jobId:job.id,approvalId,approved,reason});
      if(reason==='timeout') onExpire?.();
      onSettle?.(approved,reason);
      resolve(approved);return true;
    };
    const timer=setTimeout(()=>settle(false,'timeout'),timeoutMs);
    const advertised=request.method==='mcpServer/elicitation/request'?request.params?._meta?.persist:[];
    const persist=Array.isArray(advertised)?advertised:typeof advertised==='string'?[advertised]:[];
    job.approvals.set(approvalId,{settle,expiresAt,persist});
    job.events.push({type:'approval-request',jobId:job.id,approvalId,expiresAt,method:request.method,detail:request.params});
  });
}
export function resolveWebApproval(job,id,decision){
  if(!job || job.done || job.approvalsClosed) throw Error('这轮对话已经结束');
  if(!['approve','decline','always','session'].includes(decision)) throw Error('审批选择无效');
  const pending=job.approvals?.get(id);
  if(!pending) throw Error('审批已处理或已过期');
  if(['always','session'].includes(decision)&&!pending.persist.includes(decision)) throw Error('这项审批不支持记住授权，请刷新后重试');
  if(Date.now()>=pending.expiresAt){pending.settle(false,'timeout');throw Error('审批已过期，已自动拒绝')}
  // always：批准并让来源记住（目前只有 Codex 电脑操作的应用授权支持）
  // session：本对话内记住
  return pending.settle(decision==='always'||decision==='session'?decision:decision==='approve','user');
}
export function closeWebApprovals(job){
  job.approvalsClosed=true;
  for(const pending of job.approvals?.values()||[]) pending.settle(false,'closed');
}
