import {revisionContext,stripRevisionContext} from './revision-context.mjs';
// 索引器：把 Claude Code / Codex 本机对话、TASKS.md、工作区文件整理进 当前工作区的索引库
// 只读原始数据；对话一旦进入索引就不会因源文件被清理而消失（相当于文字备份）。
import fs from 'node:fs';
import {replyTime,migrateReplyTimes} from './conversation-time.mjs';
import {quotaStop} from './quota-stop.mjs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { tailReader } from './transcript-tail.mjs';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
// 工作区和历史工具共享同一份配置。
import {WORKSPACE, DATA_DIR, INDEX_DB} from './config.mjs';
export {WORKSPACE};
function inWorkspace(cwd) {
  if (!cwd || !path.isAbsolute(cwd)) return false;
  try {
    const rel = path.relative(fs.realpathSync(WORKSPACE), fs.realpathSync(cwd));
    return rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel);
  } catch { return false; }
}
const CLAUDE_DIR = path.join(HOME, '.claude', 'projects');
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
const CODEX_DB = path.join(CODEX_HOME, 'state_5.sqlite');


const SKIP_DIRS = new Set(['.git', 'node_modules', '素材', '.worktrees', '.wrangler', '.playwright-mcp', 'data', 'test-runtime', '回收站', '用量', '.DS_Store', 'dist', 'build', '.agents', '.claude', '.next', '__pycache__']);
const TEXT_EXT = new Set(['.md', '.txt', '.yaml', '.yml', '.json', '.jsonl', '.html', '.csv']);
const LIST_EXT = new Set([...TEXT_EXT, '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ai', '.psd', '.fig', '.pptx', '.docx', '.xlsx', '.mp4', '.mov']);
const TASK_RE = /\bT\d{3}\b/g;

export function openDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(INDEX_DB);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS sources(key TEXT PRIMARY KEY, mtime REAL, size INTEGER);
    CREATE TABLE IF NOT EXISTS convs(
      id TEXT PRIMARY KEY, src TEXT, title TEXT, cwd TEXT, created TEXT, updated TEXT,
      path TEXT, msgs INTEGER, tasks TEXT, missing INTEGER DEFAULT 0, archived INTEGER DEFAULT 0);
    CREATE VIRTUAL TABLE IF NOT EXISTS m USING fts5(
      text, conv_id UNINDEXED, seq UNINDEXED, role UNINDEXED, ts UNINDEXED, tokenize='trigram');
    CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, project TEXT, name TEXT, ext TEXT, mtime REAL, size INTEGER);
    CREATE VIRTUAL TABLE IF NOT EXISTS f USING fts5(body, path UNINDEXED, tokenize='trigram');
    CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
  `);
  const cols = db.prepare('PRAGMA table_info(convs)').all().map(c => c.name);
  for (const [c, t] of [['last_role', 'TEXT'], ['tail', 'TEXT'], ['ask', 'INTEGER DEFAULT 0'], ['src_mtime', 'REAL'], ['projects', 'TEXT']])
    if (!cols.includes(c)) db.exec(`ALTER TABLE convs ADD COLUMN ${c} ${t}`);
  return db;
}

// ---------- 文本清洗 ----------
const STRIP_TAGS = ['system-reminder', 'ide_selection', 'ide_opened_file', 'environment_context', 'user_instructions',
  'turn_aborted', 'local-command-stdout', 'local-command-stderr', 'command-message', 'command-args', 'command-name',
  'local-command-caveat', 'permissions instructions', 'collaboration_mode', 'image', 'skill'];
function clean(t) {
  if (!t) return '';
  t=stripRevisionContext(t);
  for (const tag of STRIP_TAGS) {
    const name = tag.split(' ')[0];
    t = t.replace(new RegExp(`<${name}[^>]*>[\\s\\S]*?</${name}>`, 'g'), '');
  }
  t = t.replace(/<\/?pasted_content[^>]*>/g, '');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}
function cleanCodexUser(t) {
  if (!t) return '';
  const s = t.trimStart();
  if (/^(<environment_context|<user_instructions|<turn_aborted|<permissions|# AGENTS\.md|<INSTRUCTIONS>|<collaboration_mode|<skill)/.test(s)) return '';
  const mk = t.match(/^#*\s*My request(?: for Codex)?:[ \t]*$/m);
  if (mk) {
    const k = mk.index;
    const files = [...t.slice(0, k).matchAll(/^## (.+?):/gm)].map(x => x[1]);
    const req = t.slice(k + mk[0].length).trim();
    return clean((files.length ? `〔附件：${files.join('、')}〕\n` : '') + req);
  }
  return clean(t);
}

async function* readLines(file) {
  let stream = fs.createReadStream(file);
  if (file.endsWith('.zst')) stream = stream.pipe(zlib.createZstdDecompress());
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

// 首次启动：工作区里没有 TASKS.md 时生成模板和 项目/ 目录（POLYPHONY_INIT=0 可关闭）
const TASKS_TEMPLATE = `# 任务板

一行一个任务。任务号写进对话（如「做 T001」），工作台就会把对话归到这张任务卡下。
「产物」列写 \`项目/<名称>/...\` 路径，任务会归到对应项目。

| 编号 | 任务 | 负责 | 状态 | 产物 | 交接 | 下一步 |
|---|---|---|---|---|---|---|
| T001 | 示例：给作品集加一个提问入口 | Claude | doing | \`项目/示例/\` | ${new Date().toLocaleDateString('sv')} 方案已定，原型待做 | 让 Codex 按方案实现 |
`;
// 示例交接：任务卡的「最后结论」等几行从这里读，写法见 README「交接文件」
const HANDOFF_DIR = path.join('项目', '示例', 'lanes', 'T001-Claude-提问入口');
const HANDOFF_TEMPLATE = `# T001 · 给作品集加一个提问入口

状态：doing
新增：
- 入口放在首屏下方，点开后先给三个推荐问题
- 手机上改成底部弹出
产物：\`项目/示例/\`
风险：推荐问题还没有拿真实访客试过
下一步：让 Codex 按方案实现
`;
export function ensureWorkspace() {
  if (process.env.POLYPHONY_INIT === '0') return false;
  fs.mkdirSync(WORKSPACE, {recursive:true});
  const file = path.join(WORKSPACE, 'TASKS.md');
  if (fs.existsSync(file)) return false;
  fs.writeFileSync(file, TASKS_TEMPLATE);
  const lane = path.join(WORKSPACE, HANDOFF_DIR), handoff = path.join(lane, 'HANDOFF.md');
  fs.mkdirSync(lane, { recursive: true });
  if (!fs.existsSync(handoff)) fs.writeFileSync(handoff, HANDOFF_TEMPLATE);
  console.log('已在工作区生成 TASKS.md、示例项目和交接模板：' + WORKSPACE);
  return true;
}
ensureWorkspace();

export function projectNames() {
  try { return fs.readdirSync(path.join(WORKSPACE, '项目'), { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name); }
  catch { return []; }
}
let PROJECTS = projectNames();
function countProjects(texts) {
  const c = Object.create(null);
  for (const t of texts) for (const p of PROJECTS) { const n = t.split('项目/' + p).length - 1; if (n) c[p] = (c[p] || 0) + n; }
  return c;
}
function countTasks(texts) {
  const c = {};
  for (const t of texts) for (const m of t.matchAll(TASK_RE)) c[m[0]] = (c[m[0]] || 0) + 1;
  return c;
}

function writeConv(db, conv, msgs) {
  db.prepare('DELETE FROM m WHERE conv_id=?').run(conv.id);
  const ins = db.prepare('INSERT INTO m(text,conv_id,seq,role,ts) VALUES(?,?,?,?,?)');
  msgs.forEach((x, i) => ins.run(x.text, conv.id, i, x.role, x.ts || ''));
  const tasks = countTasks([conv.title || '', ...msgs.map(x => x.text)]);
  const projects = countProjects(msgs.map(x => x.text));
  const last = [...msgs].reverse().find(x => x.role !== 'progress') || msgs[msgs.length - 1];
  db.prepare(`INSERT INTO convs(id,src,title,cwd,created,updated,path,msgs,tasks,missing,archived,last_role,tail,ask,src_mtime,projects)
    VALUES(?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title,cwd=excluded.cwd,created=excluded.created,updated=excluded.updated,
    path=excluded.path,msgs=excluded.msgs,tasks=excluded.tasks,missing=0,archived=excluded.archived,
    last_role=excluded.last_role,tail=excluded.tail,ask=excluded.ask,src_mtime=excluded.src_mtime,projects=excluded.projects`)
    .run(conv.id, conv.src, conv.title, conv.cwd || '', conv.created || '', replyTime(msgs,conv.created), conv.path, msgs.length,
      JSON.stringify(tasks), conv.archived ? 1 : 0, last?.role || '', (last?.text || '').slice(-400), conv.ask ? 1 : 0, conv.mtime || 0, JSON.stringify(projects));
}

function changed(db, key, st) {
  const row = db.prepare('SELECT mtime,size FROM sources WHERE key=?').get(key);
  return !row || row.mtime !== st.mtimeMs || row.size !== st.size;
}
function markSeen(db, key, st) {
  db.prepare('INSERT OR REPLACE INTO sources VALUES(?,?,?)').run(key, st.mtimeMs, st.size);
}

// ---------- Claude Code ----------
// T073：改写最后一条（--resume-session-at）或在 VS Code 里回退后，旧的一轮仍留在文件里，新提问接回更早的消息。
// 只认这种形状：一条真实提问的上级在更早处，且两者之间夹着另一条真实提问——中间这段就是被丢弃的旧分支。
// 不用“从最后一条沿 parentUuid 往回走”：并行工具调用的结果是旁支，那样会被误删（本机 31 份记录实测 21 份误删）。
const realPrompt = o => {
  if (o.type !== 'user' || o.isMeta || o.isSidechain || o.toolUseResult !== undefined) return false;
  const c = o.message?.content;
  return typeof c === 'string' || (Array.isArray(c) && c.some(x => x?.type === 'text' || x?.type === 'image') && !c.some(x => x?.type === 'tool_result'));
};
async function claudeEntries(file) {
  const rows = [];
  for await (const line of readLines(file)) {
    if (!line.includes('"uuid"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.uuid && !o.isSidechain) rows.push(o);
  }
  return rows;
}
function claudeAbandoned(rows, isPrompt = realPrompt) {
  const at = new Map(rows.map((o, i) => [o.uuid, i])), out = new Set();
  rows.forEach((o, i) => {
    if (!isPrompt(o)) return;
    const j = at.get(o.parentUuid);
    if (j === undefined || j >= i - 1) return;
    const mid = rows.slice(j + 1, i);
    if (mid.some(isPrompt)) for (const m of mid) out.add(m.uuid);
  });
  return out;
}
const promptText = o => { const c = o.message?.content; return typeof c === 'string' ? c : (c || []).filter(x => x?.type === 'text').map(x => x.text).join('\n'); };
// Use the same complete message text as the index when checking a stale edit.
const sameEditMessage = (raw, shown) => !!shown && clean(raw) === shown;
// 改写最后一条提问：返回 --resume-session-at（这条提问之前最后一条助手消息）与 --resume-drops-turn（这条提问本身）
export async function claudeEditPoint(file, expect) {
  const rows = await claudeEntries(file), skip = claudeAbandoned(rows), live = rows.filter(o => !skip.has(o.uuid));
  const k = live.findLastIndex(realPrompt);
  if (k < 0) throw Error('找不到可以改写的消息');
  if (!sameEditMessage(promptText(live[k]), expect)) throw Error('最后一条消息已经变了，请刷新后再改');
  const before = live.slice(0, k).findLast(o => o.type === 'assistant');
  if (!before) throw Error('第一条消息不能改写，请新建对话');
  const replaced = live.slice(k + 1).filter(o=>o.type==='assistant'&&!o.isSidechain);
  const previousReplies = replaced.flatMap(o=>Array.isArray(o.message?.content)?o.message.content.filter(c=>c.type==='text').map(c=>c.text||''):[]).join('\n\n');
  const touchedPaths = [...new Set(replaced.flatMap(o=>(Array.isArray(o.message?.content)?o.message.content:[]).filter(c=>c.type==='tool_use'&&['Write','Edit','MultiEdit','NotebookEdit'].includes(c.name)).map(c=>c.input?.file_path||c.input?.notebook_path).filter(p=>typeof p==='string')))];
  return { resumeAt: before.uuid, dropTurn: live[k].uuid, revisionContext: revisionContext(previousReplies,touchedPaths) };
}
// 每行只留下拼对话要用的几项；整份原文不进内存（T165）
function claudeRecord(buf) {
  if (!buf.includes('"uuid"') && !buf.includes('"type":"user"') && !buf.includes('"type":"assistant"') && !buf.includes('-title"')) return null;
  let o; try { o = JSON.parse(buf.toString('utf8')); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  if (o.type === 'ai-title') return { title: o.aiTitle };
  if (o.type === 'custom-title') return { customTitle: o.customTitle };
  const r = { row: !!o.uuid && !o.isSidechain, uuid: o.uuid, parentUuid: o.parentUuid, prompt: realPrompt(o), type: '' };
  if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain || o.isMeta || o.isCompactSummary) return r.row ? r : null;
  const c = o.message?.content, texts = () => c.filter(x => x.type === 'text').map(x => x.text).join('\n');
  r.type = o.type; r.cwd = o.cwd; r.ts = o.timestamp; r.text = '';
  if (o.type === 'user') { r.text = clean(typeof c === 'string' ? c : Array.isArray(c) ? texts() : ''); r.toolResult = Array.isArray(c) && c.some(x => x?.type === 'tool_result'); }
  else if (Array.isArray(c)) {
    r.tool = c.some(x => x?.type === 'tool_use');
    r.ask = c.some(x => x.type === 'tool_use' && ['AskUserQuestion', 'ExitPlanMode'].includes(x.name));
    r.text = texts().trim();
    r.quota = !!r.text && o.isApiErrorMessage === true && !!quotaStop('claude', r.text, o.timestamp);
  }
  return r;
}
const claudeTail = tailReader({ fresh: () => [], line: (rows, buf) => { const r = claudeRecord(buf); if (r) rows.push(r); } });
export const parseClaude = file => claudeTail(file, ({ state, rest }) => {
  const last = rest && claudeRecord(rest);
  return claudeConversation(last ? [...state, last] : state);
});
function claudeConversation(records) {
  const rows = records.filter(r => r.row), skip = claudeAbandoned(rows, r => r.prompt);
  const msgs = []; let title = '', customTitle = '', cwd = '', created = '', updated = '';
  let pendingAsst = null, ask = false, open = false;
  // 一轮回复里，最后一段文字是给你的答复，前面穿插在工具调用之间的文字算“过程”
  const flush = () => {
    if (pendingAsst) pendingAsst.forEach((part, i, a) =>
      msgs.push({ role: i === a.length - 1 ? 'assistant' : 'progress', text: part.text, ts: part.ts }));
    pendingAsst = null;
  };
  for (const r of records) {
    if ('title' in r) { title = r.title || title; continue; }
    if ('customTitle' in r) { customTitle = r.customTitle || customTitle; continue; }
    if (!r.type || skip.has(r.uuid)) continue;
    if (!cwd && r.cwd) cwd = r.cwd;
    if (r.ts) { if (!created) created = r.ts; updated = r.ts; }
    if (r.type === 'user') ask = false;
    if (r.ask) ask = true;
    // BUG-096：本轮最后一段文字之后若还有工具调用 / 工具结果，这一轮还在进行，那段文字仍是过程说明；
    // 停在向你提问（AskUserQuestion 等）时不算：提问前的说明要照常显示，状态是“等你回复”
    if (r.type === 'assistant') open = !!r.tool && !r.ask; else if (r.toolResult) open = true; else if (r.text) open = false;
    if (!r.text) continue;
    if (r.type === 'user') { flush(); msgs.push({ role: 'user', text: r.text, ts: r.ts }); }
    else if (r.quota) {
      for (const part of pendingAsst || []) msgs.push({ role: 'progress', text: part.text, ts: part.ts });
      pendingAsst = null;
      msgs.push({ role: 'quota', text: r.text, ts: r.ts });
    } else (pendingAsst ||= []).push({ text: r.text, ts: r.ts });
  }
  if (open && pendingAsst) { pendingAsst.forEach(part => msgs.push({ role: 'progress', text: part.text, ts: part.ts })); pendingAsst = null; }
  flush();
  return { title: customTitle || title, cwd, created, updated, msgs, ask };
}

// Do not persist other workspaces' paths in SQLite.
const skippedClaude = new Map();
async function indexClaude(db, log) {
  if (!fs.existsSync(CLAUDE_DIR)) return 0;
  let n = 0;

  for (const proj of fs.readdirSync(CLAUDE_DIR)) {
    const dir = path.join(CLAUDE_DIR, proj);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      const file = path.join(dir, f), st = fs.statSync(file), sourceKey='claude-reply-v2:'+file;
      const signature = st.mtimeMs + ':' + st.size;
      if (skippedClaude.get(file) === signature) continue;
      if (!changed(db, sourceKey, st) && db.prepare('SELECT 1 FROM convs WHERE id=?').get('claude:' + f.slice(0,-6))) continue;
      skippedClaude.delete(file);
      const r = await parseClaude(file);
      if (!r.msgs.length || !inWorkspace(r.cwd)) {
        removeConversation(db, 'claude:' + f.slice(0,-6));
        skippedClaude.set(file,signature);
        continue;
      }
      const firstUser = r.msgs.find(x => x.role === 'user')?.text || '';
      db.exec('BEGIN');
      writeConv(db, { id: 'claude:' + f.replace('.jsonl', ''), src: 'claude', title: r.title || firstUser.slice(0, 40),
        cwd: r.cwd, created: r.created, updated: r.updated, path: file, ask: r.ask, mtime: st.mtimeMs }, r.msgs);
      markSeen(db, sourceKey, st);
      db.exec('COMMIT');
      n++;
    }
  }
  return n;
}

// ---------- Codex ----------
function codexFile(p) {
  if (fs.existsSync(p)) return p;
  if (fs.existsSync(p + '.zst')) return p + '.zst';
  const arch = path.join(CODEX_HOME, 'archived_sessions', path.basename(p));
  if (fs.existsSync(arch)) return arch;
  if (fs.existsSync(arch + '.zst')) return arch + '.zst';
  return null;
}
// cut：下一段声明的历史截止字节（T073）。超过它的内容已被回退或改写，原客户端不再显示
export async function parseCodex(file, cut = null) {
  const msgs = []; let cwd = '', bytes = 0;
  for await (const line of readLines(file)) {
    bytes += Buffer.byteLength(line) + 1;
    if (cut && bytes > cut) break;
    if (!line.includes('"type":"message"') && !line.includes('"session_meta"') && !line.includes('"error"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const p = o.payload || {};
    if (o.type === 'session_meta') { cwd = cwd || p.cwd || ''; continue; }
    if(o.type==='event_msg'&&p.type==='error'&&quotaStop('codex',p.message,o.timestamp)){
      msgs.push({role:'quota',text:p.message,ts:o.timestamp});continue;
    }
    if (o.type !== 'response_item' || p.type !== 'message') continue;
    const raw = (p.content || []).map(x => x.text || '').join('\n');
    if (p.role === 'user') {
      const text = cleanCodexUser(raw);
      if (text) msgs.push({ role: 'user', text, ts: o.timestamp });
    } else if (p.role === 'assistant') {
      const text = clean(raw);
      if (!text) continue;
      const role = p.phase === 'commentary' ? 'progress' : 'assistant';
      msgs.push({ role, text, ts: o.timestamp });
    }
  }
  return { cwd, msgs };
}

// 逐段读取；后面的段可能重放前面的历史，跳过已出现过的消息。
// T073：新段开头的 session_meta.history_base.end_byte_offset 表示它接在上一段的这个位置之后（回退、改写、中断后重发都会这样），上一段超出部分不再属于对话
async function firstLine(file) {
  const raw = fs.createReadStream(file), stream = file.endsWith('.zst') ? raw.pipe(zlib.createZstdDecompress()) : raw;
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try { for await (const line of rl) return line; return ''; } finally { rl.close(); raw.destroy(); stream.destroy(); }
}
// 带 history_base 的段不重放旧历史，不做去重（否则同一句话真的再发一次也会被吞掉）；只有旧格式的段才按已出现过的消息跳过
const historyBase = async f => { try { const hb = JSON.parse(await firstLine(f)).payload?.history_base; return Number.isFinite(hb?.end_byte_offset) ? hb.end_byte_offset : null; } catch { return null; } };
export async function readCodexThread(files) {
  const p = { cwd: '', msgs: [] }, seen = new Set(), bases = await Promise.all(files.map(historyBase));
  for (const [i, f] of files.entries()) {
    const part = await parseCodex(f, bases[i + 1] ?? null);
    p.cwd = p.cwd || part.cwd;
    for (const m of part.msgs) {
      const k = m.role + '\u0000' + m.text + (m.role==='quota'?'\u0000'+m.ts:'');
      if (i > 0 && bases[i] === null && seen.has(k)) continue;
      seen.add(k); p.msgs.push(m);
    }
  }
  return p;
}

// Codex 会把长对话拆成多段记录文件：rollout-<时间>-<线程ID>[_<段ID>].jsonl[.zst]，数据库只记最新一段
function codexSegments() {
  const map = {};
  const walk = d => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { const m = e.name.match(/^rollout-.*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl(?:\.zst)?$/); if (m) (map[m[1]] = map[m[1]] || []).push(p); }
    } };
  walk(path.join(CODEX_HOME, 'sessions'));
  walk(path.join(CODEX_HOME, 'archived_sessions'));
  for (const k in map) map[k].sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
  return map;
}

async function indexCodex(db, log) {
  if (!fs.existsSync(CODEX_DB)) return 0;
  const cdb = new DatabaseSync(CODEX_DB, { readOnly: true });
  let rows;
  try {
    const cols = new Set(cdb.prepare('PRAGMA table_info(threads)').all().map(c => c.name));
    const title = cols.has('name') ? "coalesce(nullif(name,''), title)" : 'title';
    const filter = cols.has('thread_source') ? "AND (thread_source IS NULL OR thread_source IN ('user','voice_chat'))" : '';
    rows = cdb.prepare(`SELECT id, rollout_path, ${title} AS title, cwd, created_at, archived
      FROM threads WHERE source='vscode' ${filter}`).all();
  } finally { cdb.close(); }
  let n = 0;
  const segs = codexSegments();
  for (const r of rows) {
    const id = 'codex:' + r.id;
    if (r.cwd && !inWorkspace(r.cwd)) { removeConversation(db,id); continue; }
    const latest = r.rollout_path && codexFile(r.rollout_path);
    const files = segs[r.id] || (latest ? [latest] : []);
    const iso = s => new Date(s * 1000).toISOString();
    if (!files.length) { db.prepare('UPDATE convs SET missing=1 WHERE id=?').run(id); continue; }
    const sts = files.map(f => fs.statSync(f));
    const st = { mtimeMs: Math.max(...sts.map(x => x.mtimeMs)), size: sts.reduce((a, x) => a + x.size, 0) };
    const file = latest || files[files.length - 1];
    const key = 'codex-v3:' + r.cwd + '#' + r.id + '#' + files.length + '#' + r.title + '#' + r.archived;
    if (!changed(db, key, st)) {
      // A rollout may move back without changing its size/mtime. Its archive flag and path still changed.
      const indexed = db.prepare('SELECT archived,path,missing FROM convs WHERE id=?').get(id);
      if (indexed) {
        if (indexed.archived!==r.archived || indexed.path!==file || indexed.missing) db.prepare('UPDATE convs SET archived=?,path=?,missing=0 WHERE id=?').run(r.archived,file,id);
        continue;
      }
    }

    const p = await readCodexThread(files);
    if (!inWorkspace(r.cwd || p.cwd)) { removeConversation(db,id); continue; }
    db.exec('BEGIN');
    writeConv(db, { id, src: 'codex', title: r.title || p.msgs[0]?.text.slice(0, 40) || '(无标题)', cwd: r.cwd || p.cwd,
      created: iso(r.created_at), path: file, archived: r.archived, mtime: st.mtimeMs }, p.msgs);
    markSeen(db, key, st);
    db.exec('COMMIT');
    n++;
  }
  return n;
}

function removeConversation(db,id) {
  if (!db.prepare('SELECT 1 FROM convs WHERE id=?').get(id)) return;
  db.exec('BEGIN');
  db.prepare('DELETE FROM m WHERE conv_id=?').run(id);
  db.prepare('DELETE FROM convs WHERE id=?').run(id);
  db.exec('COMMIT');
}

// 保留原始记录已清理的工作区内对话，标记来源缺失。
function markMissing(db) {
  for (const c of db.prepare("SELECT id,path FROM convs WHERE src='claude'").all())
    if (!fs.existsSync(c.path)) db.prepare('UPDATE convs SET missing=1 WHERE id=?').run(c.id);
}

// ---------- 工作区文件 ----------
function* walk(dir) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink() || p === DATA_DIR) continue;
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}
function textOf(file, ext) {
  let t = fs.readFileSync(file, 'utf8');
  if (ext === '.html') t = t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
  return t.replace(/[ \t]+/g, ' ').slice(0, 200_000);
}
function indexFiles(db, log) {
  const seen = new Set(); let n = 0;
  db.exec('BEGIN');
  for (const file of walk(WORKSPACE)) {
    const ext = path.extname(file).toLowerCase();
    if (!LIST_EXT.has(ext)) continue;
    const rel = path.relative(WORKSPACE, file);
    seen.add(rel);
    const st = fs.statSync(file);
    const row = db.prepare('SELECT mtime,size FROM files WHERE path=?').get(rel);
    if (row && row.mtime === st.mtimeMs && row.size === st.size) continue;
    const parts = rel.split(path.sep);
    const project = parts[0] === '项目' && parts.length > 2 ? parts[1] : parts.length > 1 ? parts[0] : '根目录';
    db.prepare('INSERT OR REPLACE INTO files VALUES(?,?,?,?,?,?)').run(rel, project, path.basename(file), ext, st.mtimeMs, st.size);
    db.prepare('DELETE FROM f WHERE path=?').run(rel);
    let body = rel;
    if (TEXT_EXT.has(ext) && st.size < 2_000_000) { try { body += '\n' + textOf(file, ext); } catch {} }
    db.prepare('INSERT INTO f(body,path) VALUES(?,?)').run(body, rel);
    n++;
  }
  for (const { path: rel } of db.prepare('SELECT path FROM files').all()) {
    if (!seen.has(rel)) { db.prepare('DELETE FROM files WHERE path=?').run(rel); db.prepare('DELETE FROM f WHERE path=?').run(rel); }
  }
  db.exec('COMMIT');
  log(`文件：更新 ${n} 个`);
  return n;
}

// ---------- TASKS.md ----------
export function readTasks() {
  const PROJECTS = projectNames();
  const file = path.join(WORKSPACE, 'TASKS.md');
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!/^\|\s*T\d{3}(?:-[A-Z]\d?)?\s*\|/.test(line)) continue;
    const c = line.split('|').slice(1, -1).map(s => s.trim());
    const t = { id: c[0], name: c[1], owner: c[2], status: c[3], output: c[4], handoff: c[5], next: c[6] };
    // 任务所属项目：产物路径里第一个存在的 项目/<名称>，否则看任务名里是否含项目名
    const hit = [...(c[4] || '').matchAll(/项目\/([^/`）)\s]+)/g)].map(m => m[1]).find(n => PROJECTS.includes(n));
    t.project = hit || PROJECTS.find(n => (c[1] || '').includes(n)) || '';
    out.push(t);
  }
  return out;
}

// 任务表直接读取，编辑后无需重建全文索引。
export function searchTasks(terms) {
  if (!terms.length) return [];
  const words = terms.map(word => word.toLowerCase());
  const exact = [], partial = [];
  for (const task of readTasks()) {
    const id = task.id.toLowerCase();
    const fields = [id, task.name, task.owner, task.project, task.status].map(value => String(value || '').toLowerCase());
    if (!words.every(word => fields.some(value => value.includes(word)))) continue;
    const { id: taskId, name, project, status } = task;
    (words.includes(id) ? exact : partial).push({ id: taskId, name, project, status });
  }
  return [...exact, ...partial].slice(0, 60);
}

export async function buildIndex(log = () => {}) {
  const db = openDb();
  const errors = [];
  async function update(name, fn) {
    try { return await fn(db, log); }
    catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* no open transaction */ }
      errors.push(name + '：' + e.message);
      return 0;
    }
  }
  try {
    PROJECTS = projectNames();
    for (const row of db.prepare('SELECT id,cwd FROM convs').all()) {
      if (!inWorkspace(row.cwd)) removeConversation(db,row.id);
    }
    const a = await update('Claude', indexClaude);
    const b = await update('Codex', indexCodex);
    const c = await update('文件', indexFiles);
    markMissing(db);
    migrateReplyTimes(db);
    const names = JSON.stringify(PROJECTS.slice().sort());
    const previous = db.prepare("SELECT v FROM meta WHERE k='projects'").get()?.v;
    if (previous !== names) {
      db.exec('BEGIN');
      if (previous !== undefined) {
        // One scan, even when the workspace contains thousands of conversations.
        const counts = new Map();
        for (const {conv_id, text} of db.prepare('SELECT conv_id,text FROM m').iterate()) {
          const totals = counts.get(conv_id) || Object.create(null);
          for (const [name,n] of Object.entries(countProjects([text]))) totals[name] = (totals[name] || 0) + n;
          counts.set(conv_id, totals);
        }
        const save = db.prepare('UPDATE convs SET projects=? WHERE id=?');
        for (const [id, totals] of counts) save.run(JSON.stringify(totals), id);
      }
      db.prepare("INSERT OR REPLACE INTO meta VALUES('projects',?)").run(names);
      db.exec('COMMIT');
    }
    if (errors.length) throw Error('部分索引未更新：' + errors.join('；'));
    db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run('indexed_at', new Date().toISOString());
    const msg = `完成：Claude ${a}、Codex ${b} 条对话有更新，文件 ${c} 个`;
    log(msg);
    return msg;
  } finally { db.close(); }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildIndex(m => console.log(m)).catch(e => { console.error(e); process.exit(1); });
}
