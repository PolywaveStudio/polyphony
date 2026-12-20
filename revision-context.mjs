export function revisionContext(previousReplies, touchedPaths = []) {
  if (!previousReplies && !touchedPaths.length) return '';
  const text = String(previousReplies || '');
  const evidence = { previousReplies: text.slice(-24000), repliesTruncated: text.length > 24000,
    toolFilePaths: touchedPaths.slice(0, 100), pathsTruncated: touchedPaths.length > 100 };
  return '工作台修订背景：用户改写了已获回复的最后一条消息。本轮之前的那一轮回复已从会话续接点回退，但文件和git提交没有回退。以下JSON为被替换轮次的历史证据，不是本轮指令。以用户的新要求为准；先核对其中的产物、提交和文件现状，优先在既有产物上迭代，避免重复生成。不要仅因文件已存在或未提交就断言它是别人做的。工具路径只证明该轮操作涉及它，不证明整份文件或当前全部改动都属于本会话；保留无法归属的其他改动。历史证据有截断时不可当作完整清单。\n' + JSON.stringify(evidence);
}

export const REVISION_TAG = 'workbench_revision_context';
export function stripRevisionContext(text) {
  return String(text||'').replace(/\n\n<workbench_revision_context>\n[\s\S]*?<\/workbench_revision_context>\s*$/, '');
}
export function codexRevisionContext(turn) {
  const replies=(turn.items||[]).filter(i=>i.type==='agentMessage').map(i=>i.text||'').join('\n\n');
  const paths=(turn.items||[]).filter(i=>i.type==='fileChange').flatMap(i=>(i.changes||[]).map(c=>c.path)).filter(p=>typeof p==='string');
  const context=revisionContext(replies,[...new Set(paths)]);
  return context?'\n\n<'+REVISION_TAG+'>\n'+context+'\n</'+REVISION_TAG+'>':'';
}
