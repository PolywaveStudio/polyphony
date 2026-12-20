// 对话实时跟随：对话实时跟随。直接只读 Claude / Codex 的原始记录文件，不经过 3 分钟一次的索引。
// 与索引共享消息解析规则。
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import zlib from 'node:zlib'; import readline from 'node:readline';

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude', 'projects');
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
import {parseClaude,readCodexThread} from './indexer.mjs';
import {currentQuotaStop} from './quota-stop.mjs';
// ---------- 找到记录文件 ----------
const located = new Map();
function claudeFile(uuid) {
  try { for (const d of fs.readdirSync(CLAUDE_DIR)) { const f = path.join(CLAUDE_DIR, d, uuid + '.jsonl'); if (fs.existsSync(f)) return [f]; } } catch {}
  return [];
}
function codexFiles(thread) {
  const out = [];
  const walk = d => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.startsWith('rollout-') && e.name.includes(thread) && /\.jsonl(\.zst)?$/.test(e.name)) out.push(p); } };
  walk(path.join(CODEX_HOME, 'sessions')); walk(path.join(CODEX_HOME, 'archived_sessions'));
  return out.sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
}
function filesOf(id) {
  const [src, raw] = id.split(':');
  if (!raw || !/^[0-9a-f-]{36}$/.test(raw) || !['claude', 'codex'].includes(src)) return [];
  let fs0 = located.get(id);
  if (!fs0 || !fs0.every(f => fs.existsSync(f)) || src === 'codex') fs0 = src === 'claude' ? claudeFile(raw) : (located.has(id) && Date.now() - (located.get(id).at || 0) < 30000 ? located.get(id) : Object.assign(codexFiles(raw), { at: Date.now() }));
  located.set(id, fs0);
  return fs0;
}

// ---------- 此刻在做什么：读文件末尾 ----------
function tail(file, bytes = 96 * 1024) {
  if (file.endsWith('.zst')) return [];
  const st = fs.statSync(file), start = Math.max(0, st.size - bytes), fd = fs.openSync(file, 'r');
  try { const buf = Buffer.alloc(st.size - start); fs.readSync(fd, buf, 0, buf.length, start); const lines = buf.toString('utf8').split('\n'); if (start > 0) lines.shift(); return lines.filter(Boolean); }
  finally { fs.closeSync(fd); }
}
const short = (s, n = 80) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
function toolDetail(name, input = {}) {
  const v = input.description || input.command || input.file_path || input.path || input.pattern || input.url || input.query || input.prompt || input.skill || '';
  return short(typeof v === 'string' ? v.replace(os.homedir(), '~') : JSON.stringify(v));
}
function claudeActivity(file) {
  const lines = tail(file);
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    if (o.isSidechain) continue;
    const c = o.message?.content;
    if (o.type === 'assistant' && Array.isArray(c)) {
      const tu = [...c].reverse().find(x => x.type === 'tool_use');
      if (tu) return { kind: 'tool', name: tu.name, detail: toolDetail(tu.name, tu.input), at: o.timestamp };
      if (c.some(x => x.type === 'text')) return { kind: 'writing', at: o.timestamp };
      if (c.some(x => x.type === 'thinking')) return { kind: 'thinking', at: o.timestamp };
    }
    if (o.type === 'user') return { kind: 'thinking', at: o.timestamp };
  }
  return null;
}
function codexActivity(file) {
  const lines = tail(file);
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    const p = o.payload || {};
    if (o.type === 'response_item') {
      if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
        let a = {}; try { a = JSON.parse(p.arguments || '{}'); } catch { a = { command: p.input || p.arguments }; }
        const cmd = Array.isArray(a.command) ? a.command.join(' ') : a.cmd || a.command;
        return { kind: 'tool', name: p.name || 'shell', detail: short(cmd || toolDetail(p.name, a)), at: o.timestamp };
      }
      if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output' || p.type === 'reasoning') return { kind: 'thinking', at: o.timestamp };
      if (p.type === 'message') return { kind: p.role === 'assistant' ? 'writing' : 'thinking', at: o.timestamp };
    }
  }
  return null;
}

// ---------- 对外：live(id, since) ----------
const cache = new Map();
export async function live(id, since = 0) {
  const files = filesOf(id);
  if (!files.length) return { error: '找不到这条对话的原始记录' };
  const stats = files.map(f => fs.statSync(f));
  const mtime = Math.max(...stats.map(s => s.mtimeMs)), sig = files.map((f, i) => f + ':' + stats[i].size + ':' + stats[i].mtimeMs).join('|');
  let c = cache.get(id);
  if (!c || c.sig !== sig) {
    // Codex 多段记录与索引同一套合并规则（去重、按 history_base 截掉已回退的部分，T073）
    const msgs = id.startsWith('claude:') ? (await parseClaude(files[0])).msgs : (await readCodexThread(files)).msgs;
    c = { sig, msgs }; cache.set(id, c);
    if (cache.size > 30) cache.delete(cache.keys().next().value);
  }
  const age = Date.now() - mtime, last = files[files.length - 1];
  const lastMessage=c.msgs.at(-1);
  let activity = null;
  if(age < 3 * 60_000) {try {activity=id.startsWith('claude:')?claudeActivity(last):codexActivity(last);}catch{}}
  const running=age<3*60_000 && (lastMessage?.role==='quota'
    ? !!activity && Date.parse(activity.at)>Date.parse(lastMessage.ts)
    : lastMessage?.role!=='assistant'||activity?.kind==='tool'||activity?.kind==='thinking'&&Date.parse(activity.at)>Date.parse(lastMessage?.ts||0));
  if(!running)activity=null;
  since = Math.max(0, Math.min(Number(since) || 0, c.msgs.length));
  return { id, mtime, age, running, activity, quotaStop:currentQuotaStop(id.split(':')[0],c.msgs), n: c.msgs.length, from: Math.max(0,since-1), msgs: c.msgs.slice(Math.max(0,since-1)) };
}
