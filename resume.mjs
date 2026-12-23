// T052 ①：恢复项目上下文——“接着做”卡片的数据。只读现有记录拼出来，不调用模型，每一条都标出处。
// 来源：TASKS.md 的任务行；任务 lane 里的 HANDOFF.md（状态／新增／产物／风险／下一步，多轮追加时取最新一轮）；最近一条相关对话的最后答复。
import fs from 'node:fs';
import path from 'node:path';

const FIELDS = ['状态', '新增', '证据', '产物', '风险', '下一步'];
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// HANDOFF.md：按“---”分轮，最新一轮缺的字段往前一轮补；字段可跨多行（直到下一个字段名）。
export function parseHandoff(text) {
  const rounds = String(text || '').split(/\n-{3,}\n/).map(block => {
    const out = {}; let cur = null;
    for (const raw of block.split('\n')) {
      const line = raw.trim(); if (!line) continue;
      const m = line.match(/^(状态|新增|证据|产物|风险|下一步)[：:]\s*(.*)$/);
      if (m) { cur = m[1]; out[cur] = m[2]; continue; }
      if (cur) out[cur] += (out[cur] ? '\n' : '') + line.replace(/^[-*·]\s*/, '');
    }
    return out;
  }).filter(r => Object.keys(r).length);
  const merged = {};
  for (const f of FIELDS) for (let i = rounds.length - 1; i >= 0; i--) if (rounds[i][f]) { merged[f] = rounds[i][f]; break; }
  return {rounds: rounds.length, ...merged};
}

// 从文字里找成果入口：claude.ai 页面、本机预览地址、反引号包着的工作区路径。
export function findLinks(text, workspace) {
  const out = [], seen = new Set(), add = (o) => { const k = o.href || o.path; if (!seen.has(k)) { seen.add(k); out.push(o); } };
  for (const m of String(text || '').matchAll(/https:\/\/claude\.ai\/artifact\/[A-Za-z0-9]+/g)) add({kind: 'artifact', label: '在线页面', href: m[0]});
  for (const m of String(text || '').matchAll(/https?:\/\/127\.0\.0\.1:\d+[^\s）)」"'，。；]*/g)) add({kind: 'preview', label: '本机预览 ' + m[0].replace(/^https?:\/\//, ''), href: m[0]});
  for (const m of String(text || '').matchAll(/`([^`\s][^`]*?)`/g)) {
    let p = m[1].replace(/[（(].*$/, '').trim();
    if (!/^项目\//.test(p)) continue;
    const abs = path.join(workspace, p);
    if (fs.existsSync(abs)) add({kind: 'file', label: p.split('/').filter(Boolean).slice(-2).join('/'), path: p.replace(/\/$/, '')});
  }
  return out;
}

// 任务的 lane 目录：项目/<项目>/lanes/<任务号>-*/（可能有多个成员各一个）
export function laneDirs(workspace, project, taskId) {
  if (!project) return [];
  const base = path.join(workspace, '项目', project, 'lanes');
  try {
    return fs.readdirSync(base, {withFileTypes: true})
      .filter(entry => entry.isDirectory() && entry.name.match(/^(T\d{3}(?:-[A-Z]\d?)?)-/)?.[1] === taskId)
      .map(entry => path.join('项目', project, 'lanes', entry.name));
  } catch { return []; }
}

// 两句话是否基本相同（字符二元组重合度），用于去掉重复的“下一步”
function similar(a, b) {
  const g = t => { t = String(t).replace(/[\s，。；、：:,.;（）()“”"'`]/g, ''); const s = new Set(); for (let i = 0; i < t.length - 1; i++) s.add(t.slice(i, i + 2)); return s; };
  const A = g(a), B = g(b); if (!A.size || !B.size) return false;
  let n = 0; for (const x of A) if (B.has(x)) n++;
  return n / Math.min(A.size, B.size) > 0.6;
}
// “新增”拆成条目：按行或分号切开，最多取 3 条
function items(text, max = 3) {
  const parts = String(text || '').split(/\n|；(?=\S)/).map(x => x.replace(/^[-*·\d.、\s]+/, '').trim()).filter(x => x.length > 4);
  return {list: parts.slice(0, max).map(x => clip(x, 160)), more: Math.max(0, parts.length - max)};
}

function firstParagraph(md) {
  const paras = String(md || '').split(/\n{2,}/).map(p => p.replace(/^#+\s*/gm, '').replace(/\*\*/g, '').trim()).filter(p => p && !/^\|/.test(p) && !/^```/.test(p));
  return clip(paras[0] || '', 260);
}

// 只读取明确登记的目标和验收标准；历史任务没有该文件时照常显示原简报。
export function readTaskContext(workspace, task) {
  if (!/^T\d{3}$/.test(task.id) || !task.project || /[\/\\]/.test(task.project) || ['.', '..'].includes(task.project)) return null;
  const source = path.join('项目', task.project, '任务目标', task.id + '.json');
  try {
    const data = JSON.parse(fs.readFileSync(path.join(workspace, source), 'utf8'));
    const goal = typeof data.goal === 'string' ? data.goal.trim() : '';
    const acceptance = Array.isArray(data.acceptance)
      ? data.acceptance.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
      : [];
    return goal || acceptance.length ? { goal, acceptance, source } : null;
  } catch {
    return null;
  }
}

// 汇总一个任务
export function taskResume(task, {workspace, convsFor, lastReply}) {
  const context = readTaskContext(workspace, task);
  const lanes = laneDirs(workspace, task.project, task.id);
  let handoff = null, handoffPath = '';
  for (const dir of lanes) {
    const f = path.join(workspace, dir, 'HANDOFF.md');
    if (!fs.existsSync(f)) continue;
    const st = fs.statSync(f);
    if (!handoff || st.mtimeMs > handoff.mtime) { handoff = {...parseHandoff(fs.readFileSync(f, 'utf8')), mtime: st.mtimeMs}; handoffPath = path.join(dir, 'HANDOFF.md'); }
  }
  const convs = convsFor(task.id).slice().sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  // 最近一条“有内容”的答复：跳过只有几个字的测试回复，最多往前看 6 条对话
  let latest = convs[0] || null, reply = null;
  for (const c of convs.slice(0, 6)) { const r = lastReply(c.id); if (r?.text && firstParagraph(r.text).length >= 30) { latest = c; reply = r; break; } }
  const conclusions = [];
  if (context && task.handoff && task.handoff !== '—') conclusions.push({text: clip(task.handoff, 420), from: 'TASKS.md 最近交接'});
  if (handoff?.['新增']) { const it = items(handoff['新增']); conclusions.push({text: it.list.join('；'), items: it.list, more: it.more, from: handoffPath, at: handoff.mtime, status: handoff['状态'] ? clip(handoff['状态'], 80) : ''}); }
  if (reply?.text) conclusions.push({text: firstParagraph(reply.text), from: `对话：${latest.title}`, conv: latest.id, at: Date.parse(reply.ts || latest.updated) || 0});
  if (!conclusions.length && task.handoff && task.handoff !== '—') conclusions.push({text: clip(task.handoff, 420), from: 'TASKS.md 最近交接'});
  const next = [];
  if (task.next && task.next !== '—') next.push({text: clip(task.next, 300), from: 'TASKS.md'});
  if (handoff?.['下一步'] && !(next.length && (context || similar(handoff['下一步'], task.next)))) next.push({text: clip(handoff['下一步'], 300), from: handoffPath});
  const links = findLinks([task.output, task.handoff, task.next, handoff?.['产物']].join('\n'), workspace);
  if (handoffPath && !links.some(link => link.path === handoffPath)) {
    links.push({kind: 'file', label: '交接记录 · HANDOFF.md', path: handoffPath});
  }
  for (const dir of lanes) if (!links.some(l => l.path === dir)) links.push({kind: 'file', label: dir.split('/').slice(-1)[0], path: dir});
  return {
    id: task.id, name: task.name, status: task.status, owner: task.owner, project: task.project,
    context,
    conclusions, next, links, risk: handoff?.['风险'] ? clip(handoff['风险'], 300) : '',
    latest: latest ? {id: latest.id, title: latest.title, src: latest.src, updated: latest.updated} : null, convCount: convs.length,
  };
}

// 汇总一个项目：进行中／受阻的任务逐个汇总，按最近活动排序；没有进行中的任务时取最近完成的一个。
export function projectResume(name, {tasks, workspace, convsFor, lastReply, projectConvs}) {
  const mine = tasks.filter(t => t.project === name);
  let active = mine.filter(t => ['doing', 'blocked', 'partial'].includes(t.status));
  if (!active.length) active = mine.filter(t => t.status === 'done').slice(-1);
  const items = active.map(t => taskResume(t, {workspace, convsFor, lastReply}));
  const at = r => Math.max(0, ...r.conclusions.map(c => c.at || 0), r.latest ? Date.parse(r.latest.updated) || 0 : 0);
  items.sort((a, b) => at(b) - at(a));
  const convs = projectConvs.slice().sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  return {project: name, tasks: items, totals: {tasks: mine.length, active: mine.filter(t => ['doing', 'blocked', 'partial'].includes(t.status)).length, convs: convs.length},
    latest: convs[0] ? {id: convs[0].id, title: convs[0].title, src: convs[0].src, updated: convs[0].updated} : null};
}

// “带着这份简报新建对话”的首条消息
export function briefPrompt(r) {
  const lines = [`【${r.project}】接着做 ${r.id} ${r.name}`, ''];
  if (r.context) {
    if (r.context.goal) lines.push('任务目标：' + r.context.goal);
    if (r.context.acceptance.length) lines.push('验收标准：', ...r.context.acceptance.map(item => '- ' + item));
    lines.push('来源：' + r.context.source, '');
  }
  if (r.conclusions.length) { lines.push('目前的结论：'); for (const c of r.conclusions) lines.push(`- ${c.text}（来源：${c.from}）`); lines.push(''); }
  if (r.links.length) { lines.push('成果在这里：'); for (const l of r.links) lines.push(`- ${l.href || l.path}`); lines.push(''); }
  if (r.next.length) { lines.push('下一步：'); for (const n of r.next) lines.push(`- ${n.text}`); lines.push(''); }
  if (r.risk) lines.push(`注意：${r.risk}`, '');
  lines.push('请先核对上述文件与最新进度，确认无误后再继续；如果和你看到的实际情况不一致，先告诉我。');
  return lines.join('\n');
}
