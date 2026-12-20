// 阅读、重命名和客户端活动不能冒充 AI 回复。无回复时使用会话创建时间。
const valid=t=>typeof t==='string'&&Number.isFinite(Date.parse(t));
export function replyTime(messages, created='') {
  let latest=0;
  for(const m of messages)if(m.role==='assistant'&&valid(m.ts))latest=Math.max(latest,Date.parse(m.ts));
  return latest?new Date(latest).toISOString():valid(created)?new Date(created).toISOString():'';
}

export function migrateReplyTimes(db) {
  if(db.prepare("SELECT v FROM meta WHERE k='conversation_time_policy'").get()?.v==='reply-v1')return 0;
  const latest=new Map();
  for(const m of db.prepare("SELECT conv_id,ts FROM m WHERE role='assistant'").all()){
    if(!valid(m.ts))continue;
    latest.set(m.conv_id,Math.max(latest.get(m.conv_id)||0,Date.parse(m.ts)));
  }
  const rows=db.prepare('SELECT id,created FROM convs').all(), update=db.prepare('UPDATE convs SET updated=? WHERE id=?');
  db.exec('BEGIN');
  try{
    for(const row of rows)update.run(latest.get(row.id)?new Date(latest.get(row.id)).toISOString():replyTime([],row.created),row.id);
    db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run('conversation_time_policy','reply-v1');
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
  return rows.length;
}
