import fs from 'node:fs';

// Report the latest recorded model and reasoning effort, never guess a current/default from a family alias.
export function recentConversationSettings(file, src) {
  const out = { model: '', effort: '' };
  if (!file || file.endsWith('.zst')) return out;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size, start = Math.max(0, size - 2 * 1024 * 1024);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start) lines.shift();
    for (const line of lines.reverse()) {
      let item;
      try { item = JSON.parse(line); } catch { continue; }
      const claude = src === 'claude' && !item.isSidechain && item.type === 'assistant', codex = src !== 'claude' && item.type === 'turn_context';
      if (!claude && !codex) continue;
      const model = claude ? item.message?.model : item.payload?.model;
      const effort = claude ? item.effort : item.payload?.effort;
      if (!out.model && typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(model) && model !== '<synthetic>') out.model = model;
      if (out.model && !out.effort && typeof effort === 'string' && /^[a-z]{1,16}$/.test(effort)) out.effort = effort;
      if (out.model && out.effort) break;
    }
  } catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
  return out;
}
export const recentConversationModel = (file, src) => recentConversationSettings(file, src).model;

// Use Claude Code's own local catalog; never contact a vendor or read credentials here.
export function cachedClaudeModels(directory) {
  try {
    const catalogs = fs.readdirSync(directory).filter(n=>n.endsWith('-cc.json')).map(n=>{
      try { return JSON.parse(fs.readFileSync(directory+'/'+n,'utf8')); } catch { return null; }
    }).filter(c=>c?.catalog?.surface==='cc'&&Array.isArray(c.catalog.config?.models)).sort((a,b)=>(b.fetchedAt||0)-(a.fetchedAt||0));
    return (catalogs[0]?.catalog.config.models||[]).filter(m=>['main','overflow'].includes(m.section)&&/^claude-[a-z0-9-]+$/.test(m.id)&&typeof m.name==='string').map(m=>[m.id,m.name+(/credits|billed|pay/i.test(JSON.stringify(m.badge||{})+JSON.stringify(m.tooltip||{}))?'（按量计费）':'')]);
  } catch { return []; }
}
