// 合并发生在项目／Agent／状态筛选之前，否则接手段被隐藏时会丢失整条工作台对话。
export function foldThreadConversations(rows,threads){
 const byId=new Map(rows.map(c=>[c.id,c])),groups=new Map(),owners=new Map();
 for(const c of rows){const t=threads.byConv(c.id);if(t)groups.set(t.id,t)}
 for(const t of groups.values())for(const s of t.segments)if(s.conv)owners.set(s.conv,t.id);
 const emitted=new Set(),out=[];
 for(const c of rows){
  const owner=owners.get(c.id);if(!owner){out.push(c);continue}if(emitted.has(owner))continue;emitted.add(owner);
  const t=groups.get(owner),root=byId.get(t.segments[0]?.conv)||c;
  const live=t.segments.filter(s=>!['blocked','failed','cancelled'].includes(s.status)),ids=[...new Set(live.map(s=>s.conv).filter(Boolean))];
  const members=ids.map(id=>byId.get(id)).filter(Boolean),a=t.segments[t.active],current=byId.get(a?.conv);
  const latest=[...members].sort((a,b)=>String(b.updated||'').localeCompare(String(a.updated||'')))[0]||root;
  const running=['queued','dispatching','running','native_confirmation','unknown'].includes(a?.status)||members.some(c=>c.status==='running');
  const status=running?'running':current?.status||latest.status;
  const nativeArchived=!!current?.nativeArchived;
  out.push({...root,src:a?.agent||root.src,updated:latest.updated,status,nativeArchived,isArchived:!!root.localArchived||nativeArchived,
   tags:[...new Set(members.flatMap(c=>c.tags||[]))],msgs:members.reduce((sum,c)=>sum+(Number(c.msgs)||0),0),
   thread:{threadId:t.id,first:true,agents:[...new Set(live.map(s=>s.agent))],activeConv:a?.conv||'',activeAgent:a?.agent||root.src}});
 }
 return out;
}
