// T094：同一条对话里切换 Claude / Codex（借鉴 Happy）。一条“工作台对话”由多段原生会话串起来：
// 每段仍是普通的 Claude 会话或 Codex 线程，原客户端照样能打开；同一 Agent 在一条对话里只用一个会话，切回时续用并补发“你离开期间”的增量。
// 派发复用 handoff.mjs（先落盘、同一请求编号不重发、结果不明不自动重发）。记录在 data/threads.json，先写盘再改内存。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const HISTORY = path.join(import.meta.dirname, 'history.mjs');
const NAME = { claude: 'Claude', codex: 'Codex' };
const PENDING = ['queued', 'dispatching', 'running', 'native_confirmation', 'unknown'];
const DEAD = ['failed', 'cancelled', 'blocked'];
const DELTA_MAX = 4000, REPLY_CLIP = 600, USER_CLIP = 1200, TEXT_MAX = 20000;

export function createThreads({ file, getConv, handoffs, readMessages }) {
  let threads = [];
  if (fs.existsSync(file)) { const parsed = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(parsed)) throw Error('工作台对话记录格式损坏'); threads = parsed; }
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(threads, null, 2), { mode: 0o600 }); fs.renameSync(tmp, file); };

  // 段的状态取自对应的接力记录；新建会话的 ID 要等接手方启动后才知道，读到后补进记录
  function status(seg) {
    if (!seg.key) return 'completed';
    const r = handoffs.get(seg.key);
    if (!r) return 'unknown';
    if (!seg.conv && r.target) { seg.conv = r.target; save(); }
    return r.status;
  }
  const alive = seg => !DEAD.includes(status(seg));
  const activeOf = t => t.segments.filter(alive).at(-1);
  // 按会话查找前先补齐待定段的会话 ID，否则刚接手的新会话找不到所属对话
  const byConv = id => { for (const t of threads) for (const s of t.segments) if (s.key && !s.conv) status(s); return threads.find(t => t.segments.some(s => s.conv === id && alive(s))); };
  const byId = id => threads.find(t => t.id === id);

  function view(t) {
    const segments = t.segments.map((s, i) => ({ index: i, agent: s.agent, conv: s.conv, since: s.since, key: s.key, status: status(s), ...(s.forkFrom ? { forkFrom: s.forkFrom } : {}) }));
    const active = activeOf(t);
    return { id: t.id, title: t.title, project: t.project, createdAt: t.createdAt, segments, active: active ? t.segments.indexOf(active) : -1 };
  }

  // 对话列表折叠用：只有第一段的会话代表整条对话，其余段不单独显示（用户决定 1）
  function membership(id) {
    const t = byConv(id); if (!t) return null;
    const first = t.segments[0].conv === id;
    return { threadId: t.id, first, agents: [...new Set(t.segments.filter(alive).map(s => s.agent))] };
  }

  // 服务生成的切换信封只取本次用户输入，避免摘要反复嵌套旧交接。
  function userText(text) {
    if (!/^工作台对话切换 · [\w-]+\n/.test(text)) return text.trim();
    const marker = '\n\n用户这次的消息：\n';
    const start = text.indexOf(marker), end = text.lastIndexOf('\n\n你在这条工作台对话里接着做。');
    return start >= 0 && end > start ? text.slice(start + marker.length, end).trim() : text.trim();
  }

  async function lastExchange(seg) {
    const msgs = (await readMessages(seg.conv)) || [];
    const own = msgs.filter(m => typeof m.text === 'string' && m.text.trim() && (!seg.since || (m.ts || '') >= seg.since));
    return {
      user: userText(own.filter(m => m.role === 'user').at(-1)?.text || ''),
      reply: own.filter(m => m.role === 'assistant').at(-1)?.text.trim() || '',
    };
  }

  // 每段带最后用户消息、最后回复及历史入口；超出总长时保留最近段。
  async function delta(segs) {
    const lines = [];
    const excerpt = (text, max) => {
      const compact = text.replace(/\s+/g, ' ').trim();
      return compact.length > max ? compact.slice(0, max) + '…（已截短，请查历史全文）' : compact;
    };
    for (const s of segs) {
      if (!s.conv) continue;
      const { user, reply } = await lastExchange(s);
      lines.push(`- ${NAME[s.agent]}（${s.conv}）\n  最后一条用户消息：${user ? `「${excerpt(user, USER_CLIP)}」` : '（没有文字消息）'}\n  最后回复：${reply ? `「${excerpt(reply, REPLY_CLIP)}」` : '（没有文字回复）'}\n  需要细节时查：\`node "${HISTORY}" ${s.conv}\`，加 \`--q 关键词\` 搜索`);
    }
    while (lines.length > 1 && lines.join('\n').length > DELTA_MAX) lines.shift();
    return lines.join('\n');
  }

  async function switchTo({ key, conv, agent, text, images = [], model = '', newSession = false }) {
    if (!/^[\w-]{12,100}$/.test(key || '')) throw Error('缺少有效的切换请求编号');
    if (!NAME[agent]) throw Error('请选择要切换到的 Agent');
    if (typeof text !== 'string' || !text.trim() || text.length > TEXT_MAX) throw Error('消息为空或过长');
    const done = threads.find(t => t.segments.some(s => s.key === key));
    if (done) return view(done);
    const c = getConv(conv); if (!c) throw Error('对话不存在');
    let t = byConv(conv), fresh = false;
    if (!t) { t = { id: 'wt:' + crypto.randomUUID(), title: c.title || '', project: c.project || '', createdAt: new Date().toISOString(), segments: [{ agent: c.src, conv, since: '', key: null }] }; fresh = true; }
    const active = activeOf(t);
    if (!active || active.conv !== conv) throw Error('只能从这条对话当前的一段切换');
    if (PENDING.includes(status(active)) || !active.conv) throw Error('上一次切换还没完成，请等接手方开始后再切换');
    if (active.agent === agent) throw Error(`当前已经是 ${NAME[agent]}，直接发送即可`);
    // 同一 Agent 只用一个会话：切回时续用它（用户决定 2）；被占用时可要求另开一个会话，从旧会话分叉以保留它的上下文
    const prev = t.segments.filter(s => s.agent === agent && s.conv && alive(s)).at(-1);
    const after = prev ? t.segments.slice(t.segments.lastIndexOf(prev) + 1) : t.segments;
    const progress = await delta(after.filter(alive));
    const resume = !!prev && !newSession;
    const summary = `${prev ? '你离开期间这条对话的进展' : '这条对话之前的进展'}：\n${progress || '（无）'}\n\n用户这次的消息：\n${text.trim()}`;
    handoffs.create({ key, source: conv, target: resume ? prev.conv : '', agent, summary, images, thread: { id: t.id, title: t.title }, ...(model ? { model } : {}), ...(prev && newSession ? { forkFrom: prev.conv } : {}) });
    const seg = { agent, conv: resume ? prev.conv : '', since: new Date().toISOString(), key, ...(prev && newSession ? { forkFrom: prev.conv } : {}) };
    t.segments.push(seg);
    if (fresh) { if (threads.length >= 2000) throw Error('工作台对话记录已达上限'); threads.push(t); }
    save();
    return view(t);
  }

  // 一条时间线：各段会话的消息按时间合并，每条标明会话和 Agent；切换时发出的交接消息标 handoff，界面可折叠
  async function timeline(id) {
    const t = id.startsWith('wt:') ? byId(id) : byConv(id);
    if (!t) return null;
    // 每个会话从它在本对话里最早一段的起点算起（第一段起点为空，即整段历史都算）
    const v = view(t), from = new Map();
    for (const s of t.segments) if (s.conv && alive(s) && !(from.has(s.conv) && from.get(s.conv) <= s.since)) from.set(s.conv, s.since);
    const keys = new Set(t.segments.map(s => s.key).filter(Boolean));
    const messages = [];
    for (const [cid, since] of from) {
      const agent = cid.split(':')[0];
      let last = '';
      for (const [i, m] of ((await readMessages(cid)) || []).entries()) {
        const ts = m.ts || last; last = ts;
        if (since && ts < since) continue;
        const key = m.role === 'user' && typeof m.text === 'string' ? (m.text.match(/^(?:工作台对话切换|任务交接) · ([\w-]+)/) || [])[1] : '';
        messages.push({ ...m, ts, conv: cid, agent, order: i, ...(key && keys.has(key) ? { handoff: key } : {}) });
      }
    }
    messages.sort((a, b) => (a.ts || '').localeCompare(b.ts || '') || (a.conv === b.conv ? a.order - b.order : 0));
    return { ...v, messages: messages.map(({ order, ...m }) => m) };
  }

  return { switchTo, timeline, membership, get: id => { const t = byId(id); return t ? view(t) : null; }, byConv: id => { const t = byConv(id); return t ? view(t) : null; } };
}
