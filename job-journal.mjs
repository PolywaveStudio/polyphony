// 最小执行凭据：不保存提示词、审批口令、命令或回复正文；不恢复执行。
import fs from 'node:fs';import path from 'node:path';
export function createJobJournal({file,now=()=>new Date().toISOString()}){
 let records={};
 if(fs.existsSync(file)){records=JSON.parse(fs.readFileSync(file,'utf8'));if(!records||Array.isArray(records)||typeof records!=='object')throw Error('执行记录格式损坏；停止启动，保留文件待核对')}
 const save=()=>{fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.tmp',fd=fs.openSync(tmp,'w',0o600);try{fs.writeFileSync(fd,JSON.stringify(records));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}fs.renameSync(tmp,file)};
 let dirty=false;for(const r of Object.values(records))if(r.state==='running'){r.state='unknown';r.updatedAt=now();dirty=true}if(dirty)save();
 function track(job){
  if(records[job.id])throw Error('重复的执行编号');
  records[job.id]={id:job.id,src:job.src,conversationId:job.conversationId||'',state:'running',startedAt:now(),updatedAt:now()};try{save()}catch(e){delete records[job.id];throw e}
  const push=job.events.push;job.events.push=function(...events){for(const e of events)if(e.type==='started'&&typeof e.threadId==='string'){records[job.id].conversationId=job.src+':'+e.threadId;records[job.id].updatedAt=now();save()}return push.apply(this,events)};
  let done=job.done;Object.defineProperty(job,'done',{enumerable:true,get:()=>done,set:value=>{done=value;if(value){const r=records[job.id],result=job.result||{};r.state='finished';r.updatedAt=now();r.result=Object.fromEntries(['status','delivery','code','threadId'].filter(k=>typeof result[k]==='string').map(k=>[k,result[k]]));save()}}});
 }
 // A user-triggered receipt check that finds no accepted job fences off a late POST.
 function closeUnaccepted(id){
  if(Object.hasOwn(records,id))return records[id].state==='not_accepted';
  records[id]={id,state:'not_accepted',startedAt:now(),updatedAt:now()};
  try{save()}catch(e){delete records[id];throw e}
  return true;
 }
 function has(id){return Object.hasOwn(records,id)}
 function rejected(id){return records[id]?.state==='not_accepted'}
 function recovered(id){if(!Object.hasOwn(records,id))return null;const r=records[id];if(!r||r.state==='not_accepted')return null;const unknown=r.state!=='finished';return {src:r.src,conversationId:r.conversationId,events:[{type:unknown?'error':'progress',message:'服务曾重启，请核对原会话记录；未自动重发。',text:'本轮已有结束记录，请查看原会话。'}],next:1,done:true,result:unknown?{status:'unknown',delivery:'unknown',error:'服务中断，本轮结果待核对。请先查看原会话，确认后再决定是否继续。',threadId:r.conversationId?.split(':')[1]}:{...r.result}}}
 return {track,recovered,has,rejected,closeUnaccepted,unknown:()=>Object.values(records).filter(r=>r.state==='unknown').map(r=>({...r}))};
}
