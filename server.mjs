import {PORT} from './config.mjs';
import {createArtifactPreview,PREVIEW_CSP} from './artifact-preview.mjs';
import {recentConversationSettings,cachedClaudeModels} from './conversation-model.mjs';
import {createJobJournal} from './job-journal.mjs';
import {createReleaseHealth} from './release-health.mjs';
import {currentChromeConfig,currentChromeCodexArgs} from './chrome/current-chrome-config.mjs';
import {prepareCurrentChromeLaunch} from './chrome/tun-launch.mjs';
import { prepareRestrictedLaunch } from "./restricted-launch.mjs";
import {claudeSessionNameArgs} from './native-session-title.mjs';
import {createPermissionSettings,claudePermissionMode} from './permission-mode.mjs';
import { browserAction, closeJobPage } from "./browser.mjs";
// 本机服务：只监听 127.0.0.1，数据不出电脑。启动：node server.mjs
import http from 'node:http';
import {live} from './live.mjs';
import {createHandoffs} from './handoff.mjs';
import {availableFiles} from './handoff-files.mjs';
import {quotaStop,currentQuotaStop} from './quota-stop.mjs';
import { taskResume, projectResume, briefPrompt, readTaskContext } from './resume.mjs';
import { readBatchQueue } from './batch-queue.mjs';
import { readRelayStatus } from './relay-status.mjs';
import { readHistory } from './history.mjs';
import { createThreads } from './threads.mjs';
import {foldThreadConversations} from './thread-conversations.mjs';
import { createPresence } from './presence.mjs';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { openDb, buildIndex, readTasks, projectNames, claudeEditPoint, WORKSPACE } from './indexer.mjs';


const HOST = '127.0.0.1';
const DIR = import.meta.dirname;
const PAGE = path.join(DIR, 'index.html');
const artifacts=createArtifactPreview({workspace:WORKSPACE,visualizations:path.join(os.homedir(),'.codex','visualizations')});
const releaseHealth=createReleaseHealth({dir:DIR});
// 你在工作台里做的标记（归属任务、置顶）。和索引分开存放：删掉 data/ 重建索引也不会丢
const USER_FILE = process.env.WORKBENCH_USER_FILE || path.join(DIR, 'user-state.json');
const permissionSettings=createPermissionSettings(process.env.WORKBENCH_DATA_DIR||path.join(DIR,'data'));

let indexing = null, lastLog = '', db = openDb();

function reindex() {
  if (indexing) return indexing;
  indexing = buildIndex(m => { lastLog = m; }).then(() => true)
    .catch(e => { lastLog = '索引出错：' + e.message; return false; })
    .finally(() => { indexing = null; db.close(); db = openDb(); });
  return indexing;
}

// ---------- 用户标记 ----------
function loadUser() {
  try { const u = JSON.parse(fs.readFileSync(USER_FILE, 'utf8')); return { projectAssignments:u.projectAssignments||{}, projectNames: u.projectNames || {}, assign: u.assign || {}, pin: u.pin || {}, dismiss: u.dismiss || {}, archive: u.archive || {}, titles: u.titles || {}, parent: u.parent || {} }; }
  catch { return { projectAssignments:{}, projectNames: {}, assign: {}, pin: {}, dismiss: {}, archive: {}, titles: {}, parent: {} }; }
}
let user = loadUser();
function saveUser() {
  const tmp = USER_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(user, null, 2));
  fs.renameSync(tmp, USER_FILE);
}

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};


// ---------- 额度 ----------
// Codex：对话记录里官方返回的 rate_limits；Claude：状态栏脚本存下的 rate_limits（见 claude-statusline.mjs）
import os from 'node:os';
function tail(file, bytes = 400_000) {
  const fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size;
  const len = Math.min(bytes, size), buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, size - len); fs.closeSync(fd);
  return buf.toString('utf8');
}
function codexUsage() {
  const root = path.join(os.homedir(), '.codex', 'sessions');
  const files = [];
  const walk = d => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.jsonl')) files.push(p); } };
  // 只看最近两个月的目录，够用且快
  const now = new Date();
  for (let k = 0; k < 2; k++) { const d = new Date(now.getFullYear(), now.getMonth() - k, 1);
    walk(path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'))); }
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  let best = null;
  for (const f of files.slice(0, 12)) {
    for (const line of tail(f).split('\n').reverse()) {
      if (!line.includes('"rate_limits":{')) continue;
      try {
        const o = JSON.parse(line), rl = o.payload?.rate_limits;
        if (!rl?.primary) continue;
        const at = Date.parse(o.timestamp);
        if (!best || at > best.at) best = { at, rl };
        break;
      } catch {}
    }
  }
  if (!best) return null;
  const w = x => x && { used: x.used_percent, resets_at: x.resets_at * 1000, window: x.window_minutes };
  return { at: best.at, plan: best.rl.plan_type || '', five: w(best.rl.primary), week: w(best.rl.secondary), reached: best.rl.rate_limit_reached_type || null };
}
// CodexBar（开源菜单栏工具）：菜单栏应用每次刷新后把读数写进共享缓存（需 shareUsageWithCLI: true）。
// 工作台只读这个缓存文件，里面只有用量数字，没有凭据。
const CODEXBAR_APP = fs.existsSync('/Applications/CodexBar.app');
const BAR_CACHE = path.join(os.homedir(), 'Library', 'Application Support', 'CodexBar', 'CLIUsageCache', 'usage.json');
// 共享缓存在 CodexBar 刷新过程中会短暂变空，所以把最后一次成功的读数另存一份
const BAR_LAST = process.env.WORKBENCH_USAGE_FILE || path.join(DIR, '用量', 'codexbar-last.json');
function codexBarUsage(provider) {
  let last = {};
  try { last = JSON.parse(fs.readFileSync(BAR_LAST, 'utf8')); } catch {}
  try {
    const j = JSON.parse(fs.readFileSync(BAR_CACHE, 'utf8'));
    const e = (j.entries || []).find(x => x.provider === provider);
    if (e?.usage) {
      const w = x => x && x.usedPercent != null && { used: Number(x.usedPercent), resets_at: Date.parse(x.resetsAt) || 0 };
      const cur = { at: Date.parse(e.usage.updatedAt) || fs.statSync(BAR_CACHE).mtimeMs, plan: '', five: w(e.usage.primary), week: w(e.usage.secondary), via: 'CodexBar' };
      if (!last[provider] || cur.at > last[provider].at) {
        last[provider] = cur;
        fs.mkdirSync(path.dirname(BAR_LAST), { recursive: true });
        fs.writeFileSync(BAR_LAST + '.tmp', JSON.stringify(last)); fs.renameSync(BAR_LAST + '.tmp', BAR_LAST);
      }
    }
  } catch {}
  return last[provider] || null;
}
// 主动读取：用 CodexBar 命令行的 CLI 来源（在后台运行 Claude Code 自带的 /usage，用 Claude Code 自己的登录，
// 不读钥匙串、不碰浏览器 Cookie，也不会改动 CodexBar 的共享缓存）。每 3 分钟一次，不重叠。
const BAR_CLI = '/Applications/CodexBar.app/Contents/Helpers/CodexBarCLI';
let cliPoll = { at: 0, busy: false, data: null, error: null };
async function pollClaudeCli() {
  if (process.env.WORKBENCH_NO_CLAUDE === '1' || !fs.existsSync(BAR_CLI) || cliPoll.busy || Date.now() - cliPoll.at < 180_000) return;
  cliPoll.busy = true; cliPoll.at = Date.now();
  const env = { ...process.env, PATH: `${os.homedir()}/.local/bin:/usr/local/bin:/opt/homebrew/bin:${process.env.PATH || ''}` };
  let launch;
  try { launch = await prepareRestrictedLaunch(BAR_CLI, ['usage', '--provider', 'claude', '--source', 'cli', '--format', 'json'], { env, callbackPort: PORT }); }
  catch (e) { cliPoll.error=e.message; cliPoll.busy=false; return; }
  execFile(launch.command, launch.args, { env:launch.env, timeout:90_000 }, (err, out) => {
    cliPoll.busy = false;
    try {
      let j = JSON.parse(out); if (Array.isArray(j)) j = j.find(x => x.provider === 'claude') || j[0];
      if (j.error) { cliPoll.error = j.error.message; return; }
      const w = x => x && x.usedPercent != null && { used: Number(x.usedPercent), resets_at: Date.parse(x.resetsAt) || 0 };
      cliPoll.data = { at: Date.parse(j.usage.updatedAt) || Date.now(), plan: j.usage.loginMethod || '', five: w(j.usage.primary), week: w(j.usage.secondary), via: 'CodexBar CLI' };
      cliPoll.error = null;
    } catch { cliPoll.error = err ? err.message : '返回内容无法识别'; }
  });
}
setTimeout(pollClaudeCli, 2000); setInterval(pollClaudeCli, 60_000);

function claudeUsage() {
  let line = null;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, '用量', 'claude.json'), 'utf8'));
    const w = x => x && { used: x.used_percentage, resets_at: x.resets_at * 1000 };
    line = { at: j.captured_at, plan: '', five: w(j.rate_limits.five_hour), week: w(j.rate_limits.seven_day), via: '状态栏' };
  } catch {}
  const cands = [line, codexBarUsage('claude'), cliPoll.data].filter(Boolean).sort((a, b) => b.at - a.at);
  if (cands.length) return cands[0];
  return CODEXBAR_APP ? { error: '还没有读数：打开菜单栏里的 CodexBar，确认已授权读取 Claude 登录信息。' } : null;
}

// ---------- 状态推测 ----------
// 排序与近期状态使用消息时间；打开客户端或文件mtime变化不代表新回复。
const MIN = 60_000, DAY = 86_400_000;
let messageTimeDb=null, messageTimes=new Map(), lastRoles=new Map();
function lastMessageTime(id){
  if(messageTimeDb!==db){
    messageTimes=new Map();lastRoles=new Map();const lastSeq=new Map();
    for(const m of db.prepare('SELECT conv_id,seq,role,ts FROM m').iterate()){
      const at=Date.parse(m.ts);if(Number.isFinite(at))messageTimes.set(m.conv_id,Math.max(messageTimes.get(m.conv_id)||0,at));
      if(!(lastSeq.get(m.conv_id)>m.seq)){lastSeq.set(m.conv_id,m.seq);lastRoles.set(m.conv_id,m.role)}
    }
    messageTimeDb=db;
  }
  return messageTimes.get(id)||0;
}
function statusOf(c, now = Date.now()) {
  if([...jobs.values()].some(j=>!j.done&&j.conversationId===c.id))return 'running';
  if(c.src==='codex'&&c.archived)return 'idle';
  const mt=Date.parse(c.updated)||0, age=now-mt, messageAge=now-lastMessageTime(c.id);
  // 工作台自己发出的一轮已有结局（含“已停止”“出错”）且之后没有新消息，就不再算进行中
  const ended=(Date.parse(turnOutcomes[c.id]?.at)||0)>=Math.max(lastMessageTime(c.id),1);
  if(!ended&&messageAge<3*MIN&&!['assistant','quota'].includes(c.last_role))return 'running';
  // BUG-096：last_role 跳过了工具进度；外部客户端（VS Code、Codex 桌面版）正在调工具时，真正的最后一条是 progress。
  // 工具可能跑几分钟，放宽到 10 分钟；最后一条是正式回复即视为本轮结束。
  // 正在等你回答（AskUserQuestion 等）不算进行中；工具长时间运行时以记录文件的修改时间为准
  if(!ended&&!c.ask&&lastRoles.get(c.id)==='progress'&&now-Math.max(lastMessageTime(c.id),Number(c.src_mtime)||0)<10*MIN)return 'running';
  const asks=c.ask||(c.last_role==='assistant'&&/[?？][^。.!！\n]{0,40}\s*$/.test((c.tail||'').trim()));
  const dismissed=user.dismiss[c.id]&&mt<=user.dismiss[c.id]+1000;
  if(asks&&!dismissed&&age<14*DAY)return 'waiting';
  if(age<3*DAY)return 'recent';
  return 'idle';
}
function decorate(c) {
  const mentions = (() => { try { return JSON.parse(c.tasks || '{}'); } catch { return {}; } })();
  const assigned = user.assign[c.id] || '';
  const tags = Object.entries(mentions).sort((a, b) => b[1] - a[1]).map(x => x[0]).filter(t => t !== assigned).slice(0, 3);
  const out = { ...c, status: statusOf(c), assigned, pinned: !!user.pin[c.id], localArchived: !!user.archive[c.id], tags, project: Object.hasOwn(user.projectAssignments,c.id)?user.projectAssignments[c.id]:projectOf(assigned, mentions, c.projects, c.title) };
  out.nativeArchived = c.src==='codex' && !!c.archived;
  out.isArchived = out.localArchived || out.nativeArchived;
  out.title = user.titles[c.id] || c.title;
  out.localTitle = user.titles[c.id] || '';
  delete out.tail; delete out.tasks; delete out.path; delete out.projects;
  return out;
}

const CONV_COLS = 'id,src,title,cwd,created,updated,msgs,tasks,missing,archived,last_role,tail,ask,src_mtime,path,projects';
// 对话的主项目：手动归属的任务 → 提到最多的任务 → 提到最多的项目路径（≥2 次）→ 未归类
let TASK_PROJECT = {}, TASK_PROJECT_AT = 0;
function taskProject(id) {
  if (Date.now() - TASK_PROJECT_AT > 30_000) { TASK_PROJECT = Object.fromEntries(readTasks().map(t => [t.id, t.project])); TASK_PROJECT_AT = Date.now(); }
  return TASK_PROJECT[id] || '';
}
// 标题里直接写了项目名或常用叫法
// 可选：data/title-alias.json，格式 [["项目名", "正则"], ...]，如 [["作品集", "portfolio|作品集"]]
const TITLE_ALIAS = (() => { try { return JSON.parse(fs.readFileSync(path.join(process.env.WORKBENCH_DATA_DIR || path.join(DIR, 'data'), 'title-alias.json'), 'utf8')).map(([p, re]) => [p, new RegExp(re, 'i')]); } catch { return []; } })();
const RELAY_DIR = path.resolve(DIR, process.env.WORKBENCH_RELAY_DIR || 'relay'); // 自主接力的监督记录，没有时界面不显示
function projectOf(assigned, mentions, projJson, title = '') {
  if (assigned && taskProject(assigned)) return taskProject(assigned);
  const byTask = {};
  for (const [t, n] of Object.entries(mentions)) { const p = taskProject(t); if (p) byTask[p] = (byTask[p] || 0) + n; }
  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1])[0];
  const bt = top(byTask); if (bt) return bt[0];
  let pc = {}; try { pc = JSON.parse(projJson || '{}'); } catch {}
  const bp = top(pc); if (bp && bp[1] >= 2) return bp[0];
  const ta = TITLE_ALIAS.find(([, re]) => re.test(title)); return ta ? ta[0] : '';
}
function allConvs() {
  return db.prepare(`SELECT ${CONV_COLS} FROM convs WHERE msgs>0 ORDER BY updated DESC`).all().map(decorate);
}
function relatedTo(task, convs = allConvs()) {
  return convs.filter(c => c.assigned === task || c.tags.includes(task));
}

function convList(view, task, src, project, fold = false) {
  let rows = (fold ? foldThreadConversations(allConvs(), threads) : allConvs()).filter(c=>view==='archived'?c.isArchived:!c.isArchived);
  if (project !== undefined) rows = rows.filter(c => c.project === project);
  if (src) rows = rows.filter(c => c.src === src);
  if (task) rows = relatedTo(task, rows);
  if (view === 'now') rows = rows.filter(c => c.status !== 'idle');
  if (view === 'unassigned') rows = rows.filter(c => !c.project);
  if (view === 'pinned') rows = rows.filter(c => c.pinned);
  if (view === 'claude' || view === 'codex') rows = rows.filter(c => c.src === view);
  const rank = { running: 0, waiting: 1, recent: 2, idle: 3 };
  if (view === 'now') rows.sort((a, b) => (b.pinned - a.pinned) || rank[a.status] - rank[b.status] || (b.updated > a.updated ? 1 : -1));
  else rows.sort((a, b) => (b.pinned - a.pinned) || (b.updated > a.updated ? 1 : -1));
  return rows;
}

// 成果：项目里的交接、评审、计划、报告类文档
const OUTPUT_RE = /(^|\/)(HANDOFF|REVIEW|PLAN|DECISIONS|STRUCTURE|RELEASES|CHECKPOINT|DELIVERY)[^/]*\.md$|(报告|评估|分析|方案|复盘)[^/]*\.md$/i;
function outputs(project, since = 0, limit = 30) {
  const rows = db.prepare(`SELECT * FROM files WHERE ext='.md' ${project ? 'AND project=?' : ''} AND mtime>? ORDER BY mtime DESC LIMIT 400`).all(...(project ? [project, since] : [since]));
  return rows.filter(r => OUTPUT_RE.test(r.path)).slice(0, limit);
}
function projectSummary(convs, tasks) {
  return projectNames().map(name => {
    const pc = convs.filter(c => c.project === name), pt = tasks.filter(t => t.project === name);
    const f = db.prepare('SELECT count(*) n, max(mtime) last FROM files WHERE project=?').get(name);
    const lastConv = pc.reduce((m, c) => Math.max(m, Date.parse(c.updated) || 0), 0);
    return { name, convs: pc.length, waiting: pc.filter(c => c.status === 'waiting').length, running: pc.filter(c => c.status === 'running').length,
      doing: pt.filter(t => t.status === 'doing' || t.status === 'blocked').length, tasks: pt.length, files: f.n, last: Math.max(f.last || 0, lastConv) };
  }).sort((a, b) => b.last - a.last);
}
// 可选：data/graph-labels.json，按自己的标题习惯缩短关系图里的名字；格式见 README
const graphLabels = () => readJson(path.join(process.env.WORKBENCH_DATA_DIR || path.join(DIR, 'data'), 'graph-labels.json'), null);
function projectDetail(name) {
  const tasks = readTasks().filter(t => t.project === name);
  const convs = convList(undefined, undefined, undefined, name, true);
  return { name, tasks, convs, graphLabels: graphLabels(), outputs: outputs(name, 0, 20),
    files: db.prepare('SELECT * FROM files WHERE project=? ORDER BY mtime DESC LIMIT 60').all(name) };
}

// T052 ①：“接着做”卡片。只读现有记录，不调用模型。
function resumeOf(q) {
  const convs = allConvs(), tasks = readTasks();
  const lastReply = id => db.prepare("SELECT ts, text FROM m WHERE conv_id=? AND role='assistant' ORDER BY CAST(seq AS INTEGER) DESC LIMIT 1").get(id) || null;
  const ctx = { workspace: WORKSPACE, tasks, convsFor: id => relatedTo(id, convs), lastReply };
  if (q.task) { const t = tasks.find(x => x.id === q.task); if (!t) return { error: '找不到这个任务' }; const r = taskResume(t, ctx); return { ...r, prompt: briefPrompt(r) }; }
  if (q.project) { const r = projectResume(q.project, { ...ctx, projectConvs: convs.filter(c => c.project === q.project) }); r.tasks = r.tasks.map(t => ({ ...t, prompt: briefPrompt(t) })); return r; }
  return { error: '缺少 project 或 task' };
}

function chatModels() {
  const claude = [['sonnet', 'Sonnet'], ['opus', 'Opus'], ['haiku', 'Haiku'], ...cachedClaudeModels(path.join(os.homedir(), '.claude/cache/model-catalog'))];
  let codex = [];
  try {
    const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
    const { models } = JSON.parse(fs.readFileSync(file, 'utf8'));
    codex = models.filter(m => m.visibility === 'list' && typeof m.slug === 'string')
      .map(m => [m.slug, m.display_name || m.slug]);
  } catch { /* An unavailable cache leaves the current Codex model in effect. */ }
  return { claude, codex };
}
// BUG-084：推理强度。Claude 取 CLI --effort 的取值；Codex 取各模型在本机缓存里声明的档位。
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
function chatEfforts() {
  const codex = {};
  try {
    const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
    for (const m of JSON.parse(fs.readFileSync(file, 'utf8')).models || []) {
      if (m.visibility !== 'list' || typeof m.slug !== 'string') continue;
      const levels = (m.supported_reasoning_levels || []).map(l => l?.effort).filter(e => typeof e === 'string' && /^[a-z]{1,16}$/.test(e));
      if (levels.length) codex[m.slug] = { levels, default: m.default_reasoning_level || '' };
    }
  } catch { /* No cache: offer no Codex effort override. */ }
  return { claude: CLAUDE_EFFORTS, codex };
}
function effortAllowed(src, model, effort, recentModel = '') {
  if (effort === '') return true;
  if (src === 'claude') return CLAUDE_EFFORTS.includes(effort);
  const all = chatEfforts().codex, levels = all[model || recentModel]?.levels || [...new Set(Object.values(all).flatMap(m => m.levels))];
  return levels.includes(effort);
}

// T089 BUG-027：主线 / 支线。只存在用户标记里（不改 TASKS.md），只有两层：支线的主线必须自己不是支线。
const withParent = tasks => tasks.map(t => ({ ...t, parent: user.parent[t.id] || '' }));
function setTaskParent(id, parent) {
  const tasks = readTasks(), has = x => tasks.some(t => t.id === x);
  if (!has(id)) throw Error('找不到任务 ' + id);
  if (!parent) { delete user.parent[id]; saveUser(); return { ok: true, id, parent: '' }; }
  if (!has(parent)) throw Error('找不到任务 ' + parent);
  if (parent === id) throw Error('不能把任务设为自己的支线');
  if (user.parent[parent]) throw Error(`${parent} 本身是支线，请选它的主线 ${user.parent[parent]}`);
  if (Object.values(user.parent).includes(id)) throw Error(`${id} 下面已有支线，主线不能再归到别的主线`);
  user.parent[id] = parent; saveUser(); return { ok: true, id, parent };
}
function nav(fold = false) {
  const convs = (fold ? foldThreadConversations(allConvs(), threads) : allConvs()).filter(c=>!c.isArchived);
  const count = f => convs.filter(f).length;
  const tasks = readTasks().map(t => {
    const rel = relatedTo(t.id, convs);
    return { id: t.id, name: t.name, status: t.status, project: t.project, parent: user.parent[t.id] || '', context: readTaskContext(WORKSPACE, t), n: rel.length, waiting: rel.filter(c => c.status === 'waiting').length };
  });
  const s = db.prepare('SELECT count(*) n FROM files').get().n;
  return {
    now: { running: count(c => c.status === 'running'), waiting: count(c => c.status === 'waiting'), recent: count(c => c.status === 'recent') },
    convs: { all: convs.length, claude: count(c => c.src === 'claude'), codex: count(c => c.src === 'codex'),
      unassigned: count(c => !c.project), pinned: count(c => c.pinned) },
    projectList: projectSummary(convs, tasks).map(p=>({...p,displayName:user.projectNames[p.name]||p.name})),
    chatModels: chatModels(),
    chatEfforts: chatEfforts(),
    ...permissionSettings.get(),
    tasks,
    projects: db.prepare('SELECT project, count(*) n, max(mtime) last FROM files GROUP BY project ORDER BY last DESC').all(),
    files: s,
    drops: listDrops(1000).length,
    trash: (() => { const t = trashState(); return { items: t.items.length, candidates: t.candidates.filter(c => c.ok).length }; })(),
    indexedAt: db.prepare("SELECT v FROM meta WHERE k='indexed_at'").get()?.v,
    indexing: !!indexing, log: lastLog,
  };
}

// ---------- 搜索 ----------
function terms(q) { return q.trim().split(/\s+/).filter(Boolean).slice(0, 5); }
// 三个字及以上走全文索引，更短的词（如“面试”）走逐条匹配
function where(col, ts, params) {
  const long = ts.filter(t => [...t].length >= 3), short = ts.filter(t => [...t].length < 3);
  const parts = [];
  if (long.length) { parts.push(`${col.split('.')[0]} MATCH ?`); params.push(long.map(t => `"${t.replace(/"/g, '""')}"`).join(' ')); }
  for (const t of short) { parts.push(`${col} LIKE ?`); params.push(`%${t}%`); }
  return parts.join(' AND ');
}
function snippet(text, ts, r = 70) {
  const lower = text.toLowerCase();
  let i = -1;
  for (const t of ts) { i = lower.indexOf(t.toLowerCase()); if (i >= 0) break; }
  if (i < 0) return text.slice(0, r * 2);
  const s = Math.max(0, i - r);
  return (s > 0 ? '…' : '') + text.slice(s, i + r * 1.5).replace(/\s+/g, ' ') + '…';
}
function search(q, src) {
  const ts = terms(q); if (!ts.length) return { convs: [], files: [] };
  const out = { convs: [], files: [] };
  const p = []; let w = where('m.text', ts, p);
  if (src) { w += ' AND convs.src=?'; p.push(src); }
  const hits = db.prepare(`SELECT convs.id, count(*) AS hits, min(CAST(m.seq AS INTEGER)) AS seq
    FROM m JOIN convs ON convs.id=m.conv_id WHERE ${w} GROUP BY convs.id ORDER BY convs.updated DESC LIMIT 60`).all(...p);
  const byId = Object.fromEntries(allConvs().map(c => [c.id, c]));
  const one = db.prepare('SELECT text FROM m WHERE conv_id=? AND seq=?');
  out.convs = hits.filter(h => byId[h.id]).map(h => ({ ...byId[h.id], hits: h.hits, snippet: snippet(one.get(h.id, h.seq)?.text || '', ts) }));
  for (const c of Object.values(byId))
    if ((!src || c.src === src) && ts.every(t => c.title.toLowerCase().includes(t.toLowerCase())) && !out.convs.find(x => x.id === c.id))
      out.convs.unshift({ ...c, hits: 0, snippet: '标题匹配' });
  if (!src) {
    const fp = []; const fw = where('f.body', ts, fp);
    out.files = db.prepare(`SELECT files.*, f.body FROM f JOIN files ON files.path=f.path WHERE ${fw} ORDER BY files.mtime DESC LIMIT 60`).all(...fp)
      .map(r => { const s = snippet(r.body.slice(r.path.length), ts); delete r.body; return { ...r, snippet: s }; });
  }
  return out;
}

function conv(id) {
  const c = db.prepare(`SELECT ${CONV_COLS} FROM convs WHERE id=?`).get(id);
  if (!c) return null;
  const out = decorate(c);
  const recent = recentConversationSettings(c.path, c.src);
  out.recentModel = recent.model; out.recentEffort = recent.effort;
  out.messages = db.prepare('SELECT role, ts, text FROM m WHERE conv_id=? ORDER BY CAST(seq AS INTEGER)').all(id);
  const raw = id.split(':')[1];
  out.resume = c.src === 'claude' ? `claude --resume ${raw}` : `codex resume ${raw}`;
  out.liveIn = c.src === 'claude' && claudeLive(raw) ? 'VS Code' : '';
  if (turnOutcomes[id] && turnOutcomes[id].status !== 'completed') out.lastTurn = turnOutcomes[id];
  if(out.lastTurn&&!out.lastTurn.quotaStop){const stop=quotaStop(c.src,out.lastTurn.message,out.lastTurn.at);if(stop)out.lastTurn={...out.lastTurn,quotaStop:stop};}
  out.quotaStop=currentQuotaStop(c.src,out.messages,out.lastTurn?.quotaStop);
  return out;
}
// 由脚本（claude -p）创建、从未在 VS Code 打开过的会话：VS Code 列表不显示，“在 VS Code 中继续”会落空
const backgroundOnly = async c => c?.src === 'claude' && !!c.path && await scriptOnly(c.path);
const convExists = id => !!db.prepare('SELECT 1 FROM convs WHERE id=?').get(id || '');

function fileList(project, task) {
  let w = '1=1'; const p = [];
  if (project) { w += ' AND project=?'; p.push(project); }
  if (task) { w += ' AND path LIKE ?'; p.push(`%${task}%`); }
  return db.prepare(`SELECT * FROM files WHERE ${w} ORDER BY mtime DESC LIMIT 200`).all(...p);
}

// ---------- 打开 ----------
function safe(rel) {
  const abs = path.resolve(WORKSPACE, rel || '');
  if (!abs.startsWith(WORKSPACE + path.sep) || !fs.existsSync(abs)) throw new Error('只能打开工作区里存在的文件');
  const real = fs.realpathSync(abs), root = fs.realpathSync(WORKSPACE);
  if (!real.startsWith(root + path.sep)) throw new Error('只能打开工作区里的文件，不能通过符号链接访问外部路径');
  return abs;
}
const MIME = { '.heic': 'image/heic', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.pdf': 'application/pdf' };
function openPath(rel, how) {
  const abs = safe(rel);
  const args = how === 'finder' ? ['-R', abs] : how === 'vscode' ? ['-a', 'Visual Studio Code', abs] : [abs];
  execFile('open', args);
}
// 回到对应 Agent 继续：Codex 用客户端的 codex:// 链接；Claude Code 先让 VS Code 打开对话所在的文件夹，再用扩展的链接打开该会话
const UUIDISH = /^[0-9a-f-]{20,64}$/i;
function continueConv(id) {
  const c = db.prepare('SELECT src, cwd FROM convs WHERE id=?').get(id);
  if (!c) throw new Error('找不到这条对话');
  const raw = id.split(':')[1];
  if (!UUIDISH.test(raw)) throw new Error('对话编号格式不对');
  if (c.src === 'codex') { execFile('open', [`codex://threads/${raw}`]); return 'Codex'; }
  const link = `vscode://anthropic.claude-code/open?session=${raw}`;
  if (c.cwd && fs.existsSync(c.cwd)) {
    execFile('open', ['-a', 'Visual Studio Code', c.cwd], () => setTimeout(() => execFile('open', [link]), 1200));
  } else execFile('open', [link]);
  return 'VS Code';
}



// ---------- 外壳内对话（T038，轮流接手版） ----------
// 同一条对话同一时刻只有一个写入方：Claude 看 ~/.claude/sessions 注册表；Codex 由服务端写入锁拒绝（返回 locked）。
// 审批模式由工作台设置确定；默认使用Agent原生自动审查，仍需要人的请求交给网页。
import { spawn } from 'node:child_process';
import { claudeBin, MISSING } from './agent-bin.mjs';
function claudeLive(sessionId) {
  const dir = path.join(os.homedir(), '.claude', 'sessions');
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (j.sessionId !== sessionId) continue;
      try { process.kill(j.pid, 0); return { pid: j.pid, entrypoint: j.entrypoint || j.kind || '' }; } catch (e) { if (e.code === 'EPERM') return { pid: j.pid }; }
    }
  } catch {}
  return null;
}
const jobs = new Map();
const jobJournal=createJobJournal({file:path.join(process.env.WORKBENCH_DATA_DIR||path.join(DIR,'data'),'job-journal.json')});
const children = new Set();
// 本轮结束后必须有一次“从本轮之后开始”的完整索引，再报告完成（REVIEW 第 1 条）
async function reindexFresh() { if (indexing) await indexing; return await reindex(); }
// 索引是否成功一并报告（复核第 2 条）：失败时前端保留直接显示的回复，不重新载入旧记录
async function finishJob(job, result) {
  if(result.status==='failed'){
    const at=new Date().toISOString();
    const stop=job.events.filter(e=>e.type==='error').map(e=>quotaStop(job.src,e.message,e.at||at)).find(Boolean)||quotaStop(job.src,result.error,at);
    if(stop)result={...result,quotaStop:stop};
  }
  let ok = false; try { ok = await reindexFresh(); } catch {} job.result = { ...result, indexed: ok }; job.done = true; recordTurn(job, result);
}
// T052：记下每条对话最近一轮的结局；没有正常结束（超时、出错）时，打开对话会提示“停在半途，可以发‘继续’”
const TURN_FILE = path.join(process.env.WORKBENCH_DATA_DIR || path.join(DIR, 'data'), 'turn-outcomes.json');
let turnOutcomes = {}; try { turnOutcomes = JSON.parse(fs.readFileSync(TURN_FILE, 'utf8')); } catch {}
for(const r of jobJournal.unknown()){if(!r.conversationId)continue;const prev=turnOutcomes[r.conversationId];if(prev&&Date.parse(prev.at)>Date.parse(r.startedAt))continue;turnOutcomes[r.conversationId]={status:'unknown',at:r.updatedAt,delivery:'unknown',message:'服务曾中断，本轮结果待核对。请先查看原会话，不要直接重发。'};}
function recordTurn(job, result) {
  const id = job.conversationId || (job.src && result?.threadId ? `${job.src}:${result.threadId}` : '');
  if (!id || result?.status === 'locked') return;
  const msg = result.status === 'completed' ? '' : (job.events.slice().reverse().find(e => e.type === 'error')?.message || result.error || '');
  turnOutcomes[id] = { status: result.status, at: new Date().toISOString(), message: String(msg).slice(0, 300), limitMin: TURN_MIN, quotaStop:result.quotaStop, code:result.code, delivery:result.delivery };
  const keys = Object.keys(turnOutcomes); if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete turnOutcomes[k];
  try { fs.writeFileSync(TURN_FILE, JSON.stringify(turnOutcomes)); } catch {}
}
process.on('exit', () => { for (const c of children) try { c.kill('SIGKILL'); } catch {} });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
function newJob(id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)) { const j = { id, events: [], done: false, result: null }; jobs.set(id, j); return j; }
// T052：每轮上限从 5 分钟放宽到默认 60 分钟（Agent 有了完整权限，真实工作常超过 5 分钟）；WORKBENCH_TURN_TIMEOUT_MIN 可调
const TURN_MIN = Number(process.env.WORKBENCH_TURN_TIMEOUT_MIN) || 60;
const CLAUDE_TIMEOUT = TURN_MIN * 60_000;
async function claudeSend(job, { sessionId, text, cwd, model, effort = '', edit = null, file = '', forkFrom = '' }) {
  const bin = claudeBin();
  if (!bin) { job.events.push({ type: 'error', message: MISSING.claude }); job.result = { status: 'failed', delivery: 'not_sent', error: MISSING.claude }; job.done = true; return; }
  if (sessionId) { const live = claudeLive(sessionId); if (live) { job.events.push({ type: 'locked', message: '这条对话正在 VS Code 中打开，关掉那个标签后才能在这里继续' }); job.result = { status: 'locked' }; job.done = true; return; } }
  // T051：权限与 VS Code 里的 Claude 一致——auto 模式（由 Claude 判断低风险操作直接放行），加载用户的 MCP、插件与技能。
  // 需要授权的操作经 claude-approval-mcp.mjs 转到工作台网页审批（本轮一次性口令；60 秒无响应、出错一律拒绝）。
  job.approvalToken = crypto.randomUUID();
  const approvalMcp = JSON.stringify({ mcpServers: { ...currentChromeConfig(), workbench_approval: { command: process.execPath, args: [path.join(DIR, 'claude-approval-mcp.mjs')],
    env: { WB_URL: `http://${HOST}:${PORT}`, WB_JOB: job.id, WB_TOKEN: job.approvalToken } },
    // T114：浏览器工具，动作转给服务托管的专用 Chrome（与审批共用本轮口令）
    workbench_browser: { command: process.execPath, args: [path.join(DIR, 'browser-mcp.mjs')],
    env: { WB_URL: `http://${HOST}:${PORT}`, WB_JOB: job.id, WB_TOKEN: job.approvalToken } } } });
  const args = ['-p', text, '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', claudePermissionMode(job.approvalMode), '--mcp-config', approvalMcp,
    '--append-system-prompt', '面向用户的所有文字（进度说明、提问、总结）一律使用简体中文；代码、命令、文件名保持原样。' + (presence.away() ? '用户现在处于离开状态：不要停下来等用户回答，按最稳妥的判断继续；需要用户决定或授权的事写在最终回复开头的「待你决定」一节。' : ''), '--permission-prompt-tool', 'mcp__workbench_approval__approve',
    // T087 审批探针：auto 模式下多数操作不经审批，验证不了；这条无副作用的命令被规定为“必须审批”，发「运行 echo WB_APPROVAL_PROBE」即可稳定触发网页审批。
    '--settings', JSON.stringify({ permissions: { ask: ['Bash(echo WB_APPROVAL_PROBE:*)', 'Bash(echo WB_APPROVAL_PROBE*)'] } })];
  if (sessionId) args.push('--resume', sessionId);
  // T092 分叉只读来源记录、写入新会话，来源在 VS Code 打开着也不受影响，所以不做占用检查
  else if (forkFrom) args.push('--resume', forkFrom, '--fork-session');
  // T073 改写最后一条：官方的截断续接，丢掉最后一轮再发新内容（只改对话记录，不撤销文件改动）
  if (edit !== null) {
    try { const at = await claudeEditPoint(file, edit); args.push('--resume-session-at', at.resumeAt, '--resume-drops-turn', at.dropTurn); if(at.revisionContext){const i=args.indexOf('--append-system-prompt');args[i+1]+='\n\n'+at.revisionContext;} }
    catch (e) { job.events.push({ type: 'error', message: e.message }); await finishJob(job, { status: 'failed', error: e.message }); return; }
  }
  if (job.stopRequested) { await finishJob(job, { status: 'stopped', threadId: sessionId }); return; }
  args.push(...claudeSessionNameArgs(text,sessionId));
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  const env = { ...process.env, MCP_TOOL_TIMEOUT: '90000' }; delete env.CLAUDE_CODE_ENTRYPOINT;
  let child;
  try {
    const launch = await prepareCurrentChromeLaunch(bin,args,{env,callbackPort:PORT});
    if (job.stopRequested) { await finishJob(job,{status:'stopped',threadId:sessionId}); return; }
    child=spawn(launch.command,launch.args,{cwd:cwd||WORKSPACE,env:launch.env,stdio:['ignore','pipe','pipe']});
  } catch(e) { job.events.push({type:'error',message:e.message}); await finishJob(job,{status:'failed',error:e.message}); return; }
  children.add(child);
  // T073 停止：先 SIGINT 让 Claude 自己收尾落盘，1.5 秒后仍在再 SIGTERM，再 1.5 秒 SIGKILL
  job.stop = () => { if (ended || forced) return; forced = 'stopped'; child.kill('SIGINT');
    killTimer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); killTimer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 1500); } }, 1500); };
  let sid = sessionId, final = '', err = '', ended = false, resultFailed = false, forced = null, killTimer = null;
  // 超时与清理（REVIEW 第 3 条、复核第 1 条）：先终止并等进程真正退出（close），再移出清理集合、再结束 job
  const end = (status, extra = {}) => {
    if (ended) return; ended = true; clearTimeout(timer); clearTimeout(killTimer); children.delete(child); closeWebApprovals(job); closeJobPage(job.id).catch(() => {});
    finishJob(job, { status, threadId: sid, reply: final, ...extra });
  };
  const timer = setTimeout(() => {
    job.events.push({ type: 'error', message: `Claude 超过 ${TURN_MIN} 分钟没有完成，工作台已停止这一轮` }); forced = 'timeout';
    child.kill('SIGTERM'); killTimer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 1500);
  }, CLAUDE_TIMEOUT);
  child.on('error', e => { job.events.push({ type: 'error', message: e.message }); if (!child.pid) end('failed', { error: e.message }); /* 已启动的进程由 close 收尾 */ });
  child.stderr.on('data', d => (err += d));
  readline.createInterface({ input: child.stdout }).on('line', line => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.type === 'system' && m.session_id && !job.events.some(e => e.type === 'started')) { sid = m.session_id; job.events.push({ type: 'started', threadId: sid }); }
    if (m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'text_delta') job.events.push({type:'delta',text:m.event.delta.text});
    if (m.type === 'assistant') {
      const c = m.message?.content || [];
      const t = c.filter(x => x.type === 'text').map(x => x.text).join('\n');
      if(m.isApiErrorMessage===true&&quotaStop('claude',t,m.timestamp||new Date().toISOString())){resultFailed=true;job.events.push({type:'error',message:t,at:m.timestamp});return;}
      if (t) job.events.push({ type: 'progress', text: t });
      for (const x of c) if (x.type === 'tool_use') job.events.push(toolEvent(x.name, x.input || {}));
    }
    if (m.type === 'user') for (const x of m.message?.content || []) if (x.type === 'tool_result' && x.is_error && /permission|denied|拒绝/i.test(JSON.stringify(x.content))) { if (!job.events.some(e => (e.type === 'approval-resolved' && !e.approved) || (e.type === 'approval-declined' && e.message))) job.events.push({ type: 'approval-declined', detail: 'claude/tool_result' }); }
    if (m.type === 'result') { final = m.result || ''; if (m.session_id) sid = m.session_id; if (m.is_error) { resultFailed = true; job.events.push({ type: 'error', message: final || '执行失败' }); } }
  });
  child.on('close', code => end(forced || (code === 0 && final && !resultFailed ? 'completed' : 'failed'), { error: code ? err.slice(-400) : '' }));
}
// T088：工具调用不再逐条显示“调用工具：Bash”，改为带类别和一句话摘要的 tool 事件，页面把连续的工具调用合成一行。
function toolEvent(name, input) {
  const kind = name === 'Bash' ? 'command' : /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name) ? 'edit' : /^(Read|Glob|Grep|LS)$/.test(name) ? 'read' : /^Web/.test(name) ? 'web' : 'other';
  const base = v => String(v || '').split('/').filter(Boolean).pop() || '';
  const text = input.description || (input.command ? String(input.command).split('\n')[0] : '') || base(input.file_path || input.notebook_path || input.path) || input.pattern || input.query || input.url || name;
  return { type: 'tool', kind, name, text: String(text).slice(0, 160) };
}
async function codexSendJob(job, { threadId, text, cwd, images, model, effort = '', edit = null, forkFrom = '', unarchive = false }) {
  try {
    const mod = await import(path.join(DIR, 'codex-bridge.mjs'));
    job.approvalToken ||= crypto.randomUUID();
    const control = { cancelled:()=>job.stopRequested, browser: { url: `http://${HOST}:${PORT}`, job: job.id, token: job.approvalToken } }; job.stop = () => control.stop?.();
    if (job.stopRequested) { await finishJob(job, { status: 'stopped', threadId }); return; }
    const r = await mod.codexSend({ threadId: threadId || null, cwd: cwd || WORKSPACE, text, images, model, effort, unarchive, approvalMode:job.approvalMode, revertExpect: edit, forkFrom: forkFrom || null, control, timeoutMs: CLAUDE_TIMEOUT, onApproval: request => gatedApproval(job, request), onEvent: e => job.events.push(e) });
    closeWebApprovals(job); closeJobPage(job.id).catch(() => {});
    await finishJob(job, r);
  } catch (e) { closeWebApprovals(job); job.events.push({ type: 'error', message: 'Codex 桥接不可用：' + e.message }); await finishJob(job, { status: 'failed' }); }
}
function readBody(req) { return new Promise(res => { let b = ''; req.on('data', d => { b += d; if (b.length > 200_000) req.destroy(); }); req.on('end', () => res(b)); }); }


// ---------- 截图收件箱 ----------
// 截图存到 素材/截图收件箱/（素材不进 git）。来源：工作台里粘贴/拖入/选择；手机经局域网上传（默认关闭，开启 30 分钟，带一次性口令，只能上传）。
import crypto from 'node:crypto';
import { createAttachments } from './attachments.mjs';
import { scriptOnly } from './transcript-tail.mjs';
import { requestWebApproval, resolveWebApproval, closeWebApprovals } from './approvals.mjs';
// T070：离开时审批立即拒绝；在线但 60 秒没人回应也拒绝。两种情况都记进“待你决定”，回来统一处理。
const presence = createPresence(process.env.WORKBENCH_DATA_DIR || path.join(DIR, 'data'));
// T087：onSettle(approved, reason) 拿到结果原因：user / timeout / closed / away，Claude 审批中转据此告诉 Claude 实情。
function gatedApproval(job, request, onSettle) {
  const note = () => presence.add({ kind: 'approval', title: presence.away() ? '离开期间拒绝了一项操作' : '审批无人回应，已拒绝', detail: request.params?.command || request.params?.message || request.method, conversationId: job.conversationId || '' });
  if (!presence.away()) return requestWebApproval(job, request, { onExpire: note, onSettle });
  note(); job.events.push({ type: 'approval-declined', detail: request.method, message: '你处于离开状态，这项需要授权的操作已自动拒绝、没有执行；已记入「需要你处理」顶部的「待你决定」，回来后可以在那里接着处理' });
  onSettle?.(false, 'away');
  return Promise.resolve(false);
}
// 每次关闭前按真实来源重新核对版本；关闭提醒不代表执行审批或完成任务。
function currentDecisions(){return presence.list({tasks:readTasks(),handoffs:handoffs.list().map(r=>({...r,files:r.status==='completed'?availableFiles(WORKSPACE,r.deliverables||[]):[]}))})}
const DROP_DIR = process.env.WORKBENCH_DROP_DIR || path.join(WORKSPACE, '素材', '截图收件箱');
const attachmentStore = createAttachments({ workspace: WORKSPACE, imageDir: DROP_DIR, fileDir: process.env.WORKBENCH_ATTACHMENT_DIR || path.join(DIR, '附件') });
const IMG_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/heic': '.heic', 'image/heif': '.heif' };
const DROP_LIMIT = 25 * 1024 * 1024;
function readBinary(req) {
  return new Promise((res, rej) => { const parts = []; let n = 0;
    req.on('data', d => { n += d.length; if (n > DROP_LIMIT) { rej(new Error('图片超过 25 MB')); req.destroy(); } else parts.push(d); });
    req.on('end', () => res(Buffer.concat(parts))); req.on('error', rej); });
}
function saveDrop(buf, type, from) {
  const ext = IMG_EXT[(type || '').split(';')[0].trim().toLowerCase()];
  if (!ext) throw new Error('只接受图片（PNG、JPG、WebP、GIF、HEIC）');
  if (!buf.length) throw new Error('图片是空的');
  fs.mkdirSync(DROP_DIR, { recursive: true });
  const d = new Date(), pad = n => String(n).padStart(2, '0');
  const name = `截图-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${from}-${crypto.randomBytes(2).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(DROP_DIR, name), buf);
  return path.relative(WORKSPACE, path.join(DROP_DIR, name));
}
function listDrops(limit = 60) {
  let names = []; try { names = fs.readdirSync(DROP_DIR).filter(n => !n.startsWith('.')); } catch {}
  return names.map(n => { const st = fs.statSync(path.join(DROP_DIR, n)); return { name: n, path: path.relative(WORKSPACE, path.join(DROP_DIR, n)), abs: path.join(DROP_DIR, n), size: st.size, mtime: st.mtimeMs }; })
    .sort((a, b) => b.mtime - a.mtime).slice(0, limit);
}
function lanAddress() { for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address; return ''; }
const LAN_PORT = 4778;
const lan = { server: null, token: '', until: 0, timer: null };
const DROP_PAGE = token => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>上传截图</title>
<style>:root{color-scheme:light dark;font-family:-apple-system,"PingFang SC",sans-serif}body{margin:0;padding:24px 16px;background:Canvas;color:CanvasText}
h1{font-size:20px;margin:0 0 6px}p{color:GrayText;margin:0 0 18px;font-size:14px;line-height:1.6}
label{display:block;border:2px dashed GrayText;border-radius:14px;padding:36px 16px;text-align:center;font-size:17px;font-weight:600}
input{display:none}ul{list-style:none;padding:0;margin:18px 0 0;font-size:14px}li{padding:8px 0;border-bottom:1px solid #8884}</style></head><body>
<h1>上传截图到 Polyphony</h1><p>选好后会自动上传到 Mac 的“截图收件箱”。上传完回到对话里说“看最新截图”即可。</p>
<label>选择截图（可多选）<input id="f" type="file" accept="image/*" multiple></label><ul id="l"></ul>
<script>const l=document.getElementById('l');document.getElementById('f').onchange=async e=>{for(const file of e.target.files){const li=document.createElement('li');li.textContent='上传中：'+file.name;l.prepend(li);
try{const r=await fetch('/drop?t=${token}',{method:'POST',headers:{'Content-Type':file.type||'image/jpeg'},body:file}).then(r=>r.json());li.textContent=r.error?('失败：'+r.error):('✓ 已上传 '+file.name)}catch(err){li.textContent='失败：'+err.message}}e.target.value=''}</script></body></html>`;
function lanStop() { if (lan.server) lan.server.close(); clearTimeout(lan.timer); Object.assign(lan, { server: null, token: '', until: 0, timer: null }); }
function lanStart() {
  lanStop();
  lan.token = crypto.randomBytes(12).toString('hex'); lan.until = Date.now() + 30 * 60_000;
  lan.server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const ok = u.pathname === '/drop' && u.searchParams.get('t') === lan.token && Date.now() < lan.until;
    if (!ok) { res.writeHead(404); return res.end(); }
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(DROP_PAGE(lan.token)); }
    if (req.method === 'POST') {
      try { const p = saveDrop(await readBinary(req), req.headers['content-type'], '手机'); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, path: p })); }
      catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: e.message })); }
    }
    res.writeHead(405); res.end();
  });
  lan.server.on('error', () => lanStop());
  lan.server.listen(LAN_PORT, '0.0.0.0');
  lan.timer = setTimeout(lanStop, 30 * 60_000);
}
function lanState() { const ip = lanAddress(); return lan.server ? { on: true, until: lan.until, url: ip ? `http://${ip}:${LAN_PORT}/drop?t=${lan.token}` : '' } : { on: false }; }

// ---------- 回收站 ----------
// 文件先移到安装目录的 回收站/files/<编号>/，可恢复；清空才真正删除。只处理工作区内的文件和文件夹。
const TRASH = path.join(DIR, '回收站');
const TRASH_INDEX = path.join(TRASH, 'index.json');
const CANDIDATES = path.join(TRASH, '候选.json');
const PROTECTED = [/^AGENTS\.md$/, /^CLAUDE\.md$/, /^TASKS\.md$/, /^\.gitignore$/, /(^|\/)\.git(\/|$)/, new RegExp('^' + path.relative(WORKSPACE, DIR).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\/|$)'), /^项目\/[^/]+\/?$/, /^项目\/?$/];
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 2)); fs.renameSync(f + '.tmp', f); };
function sizeOf(p) {
  const st = fs.lstatSync(p);
  if (!st.isDirectory()) return st.size;
  let n = 0; for (const e of fs.readdirSync(p)) n += sizeOf(path.join(p, e)); return n;
}
// 额外的受保护目录（相对工作区）：只认本机配置，不从任务表读取。逗号分隔，也可写 JSON 数组
const protectedRoots = (v => v.startsWith('[') ? JSON.parse(v) : v.split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean))((process.env.WORKBENCH_PROTECTED_ROOTS || '').trim());
function checkTrashable(rel) {
  rel = path.normalize(rel || '').replace(/\/$/, '');
  const abs = safe(rel);
  if (PROTECTED.some(re => re.test(rel)) ||
      protectedRoots.some(root => rel === root || rel.startsWith(root + '/') ||
        abs === path.join(WORKSPACE,root) || abs.startsWith(path.join(WORKSPACE,root) + path.sep))) throw new Error(`“${rel}” 是工作区的核心文件或目录，不能移到回收站`);
  return { rel, abs };
}
function candidates() {
  const list = readJson(CANDIDATES, []);
  return (Array.isArray(list) ? list : []).filter(c => c && c.path).map(c => {
    const rel = path.normalize(String(c.path)).replace(/\/$/, '');
    let ok = true, note = '';
    try { checkTrashable(rel); } catch (e) { ok = false; note = e.message; }
    let st = null; try { st = fs.statSync(path.join(WORKSPACE, rel)); } catch {}
    return { path: rel, reason: String(c.reason || ''), by: String(c.by || ''), ok: ok && !!st, note: st ? note : '文件已不存在',
      dir: !!st?.isDirectory(), size: st && !st.isDirectory() ? st.size : null, mtime: st?.mtimeMs || 0 };
  });
}
function dropCandidate(rel) {
  const list = readJson(CANDIDATES, []);
  if (Array.isArray(list)) writeJson(CANDIDATES, list.filter(c => path.normalize(String(c.path)).replace(/\/$/, '') !== rel));
}
function moveToTrash(relIn, reason = '', by = '你') {
  const { rel, abs } = checkTrashable(relIn);
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const dest = path.join(TRASH, 'files', id, path.basename(abs));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const size = sizeOf(abs), dir = fs.statSync(abs).isDirectory();
  fs.renameSync(abs, dest);
  const items = readJson(TRASH_INDEX, []);
  items.unshift({ id, path: rel, name: path.basename(rel), dir, size, reason, by, at: Date.now() });
  writeJson(TRASH_INDEX, items);
  db.prepare("DELETE FROM files WHERE path=? OR path LIKE ?").run(rel, rel + '/%');
  db.prepare("DELETE FROM f WHERE path=? OR path LIKE ?").run(rel, rel + '/%');
  dropCandidate(rel);
  return id;
}
function trashItem(id) {
  const items = readJson(TRASH_INDEX, []), it = items.find(x => x.id === id);
  if (!it) throw new Error('回收站里没有这一项');
  return { items, it, stored: path.join(TRASH, 'files', id, path.basename(it.path)) };
}
function restore(id) {
  const { items, it, stored } = trashItem(id);
  const back = path.join(WORKSPACE, it.path);
  if (fs.existsSync(back)) throw new Error('原位置已经有同名文件，没有恢复');
  fs.mkdirSync(path.dirname(back), { recursive: true });
  fs.renameSync(stored, back);
  fs.rmSync(path.dirname(stored), { recursive: true, force: true });
  writeJson(TRASH_INDEX, items.filter(x => x.id !== id));
  return it.path;
}
function purge(id) {
  const { items, it, stored } = trashItem(id);
  fs.rmSync(path.dirname(stored), { recursive: true, force: true });
  writeJson(TRASH_INDEX, items.filter(x => x.id !== id));
  return it.path;
}
function emptyTrash() {
  const items = readJson(TRASH_INDEX, []);
  fs.rmSync(path.join(TRASH, 'files'), { recursive: true, force: true });
  writeJson(TRASH_INDEX, []);
  return items.length;
}
function trashState() {
  const items = readJson(TRASH_INDEX, []).map(it => ({ ...it, stored: path.relative(WORKSPACE, path.join(TRASH, 'files', it.id, path.basename(it.path))) }));
  return { items, candidates: candidates(), size: items.reduce((n, x) => n + (x.size || 0), 0) };
}

// 请 Agent 找垃圾文件：只给出指令文字，由工作台预填到新对话里，用户看过再发
function cleanupPrompt(agent, scope) {
  const own = path.relative(WORKSPACE, DIR), skip = ['.git', ...(own && !own.startsWith('..') ? [own + '/'] : []), ...protectedRoots];
  const where = scope ? `「${scope}」` : `整个工作区（${WORKSPACE}）`;
  return `请帮我找出${where}里可以清理的历史垃圾文件。不要删除或移动任何文件，只把候选写进 ${CANDIDATES}，由我在 Polyphony 里逐项确认。

写法：一个 JSON 数组，保留已有条目，在末尾追加 {"path":"相对工作区根目录的路径，文件或整个文件夹","reason":"一句话说明为什么可以清理，写清依据","by":"${agent === 'codex' ? 'Codex' : 'Claude'}"}。
可以列：被新版本明确取代的过程稿和截图、临时文件和导出缓存、内容完全相同的重复副本、已完成任务的中间产物。
不要列：正式稿和已发布内容、TASKS.md、AGENTS.md、CLAUDE.md、HANDOFF.md、进行中任务的文件、${skip.join('、')}，以及拿不准用途的文件。

写完告诉我一共几项、大约多大。`;
}

function dispatchChat({src,id='',text,images=[],project='',model='',effort='',edit=null,forkFrom='',unarchive=false,fullAccess=false,requestId}) {
  if(!['claude','codex'].includes(src))throw Error('请选择Agent');
  if (model !== '' && !chatModels()[src].some(([id]) => id === model)) throw Error('此模型不可用，请重新选择');
  const raw=id?id.split(':')[1]:'';
  if(id&&(id!==src+':'+raw||!UUIDISH.test(raw)))throw Error('对话编号格式不对');
  if(id&&[...jobs.values()].some(j=>!j.done&&j.conversationId===id))throw Error('这条对话已有操作在执行');
  let runCwd=WORKSPACE;
  if(edit!==null&&!id)throw Error('新对话没有可改写的消息');
  let file='';
  if(id){const row=db.prepare('SELECT src,cwd,path FROM convs WHERE id=?').get(id)||[...jobs.values()].find(j=>j.src===src&&j.result?.status==='completed'&&j.result.threadId===raw);if(!row||row.src!==src)throw Error('目标对话不存在');if(row.cwd)runCwd=row.cwd;file=row.path||'';}
  else if(project){if(!projectNames().includes(project))throw Error('项目不存在');runCwd=path.join(WORKSPACE,'项目',project);}
  // T092 分叉：新对话带着来源的完整上下文开始，只用于同 Agent 新建；在来源的工作目录运行（Claude 按目录找会话记录）
  let forkRaw='';
  if(forkFrom){if(id||edit!==null)throw Error('分叉只用于新建对话');forkRaw=forkFrom.split(':')[1]||'';if(forkFrom!==src+':'+forkRaw||!UUIDISH.test(forkRaw))throw Error('来源对话编号格式不对');const row=db.prepare('SELECT src,cwd FROM convs WHERE id=?').get(forkFrom);if(!row||row.src!==src)throw Error('分叉来源不存在或 Agent 不符');if(row.cwd)runCwd=row.cwd;}
  if(!fs.existsSync(runCwd))throw Error('工作目录不存在');
  if(typeof effort!=='string'||!effortAllowed(src,model,effort,file?recentConversationSettings(file,src).model:''))throw Error('此推理强度不可用，请重新选择');
  if(edit!==null&&src==='claude'&&!file)throw Error('找不到这条对话的记录文件，不能改写');
  const job=newJob(requestId);job.approvalMode=fullAccess===true?'full':permissionSettings.get().approvalMode;job.src=src;job.cwd=runCwd;job.conversationId=id;
  try{jobJournal.track(job)}catch(e){jobs.delete(job.id);throw e}
  if(src==='claude')claudeSend(job,{sessionId:raw,text,cwd:runCwd,model,effort,edit,file,forkFrom:forkRaw}).catch(e=>{job.events.push({type:'error',message:e.message});finishJob(job,{status:'failed',error:e.message})});else codexSendJob(job,{threadId:raw,text,images,cwd:runCwd,model,effort,edit,forkFrom:forkRaw,unarchive});
  return job;
}
const handoffs=createHandoffs({file:process.env.WORKBENCH_HANDOFF_FILE||path.join(process.env.WORKBENCH_DATA_DIR||path.join(DIR,'data'),'handoffs.json'),getConv:conv,getJob:id=>jobs.get(id),dispatch:dispatchChat,findNative:key=>db.prepare("SELECT c.id,c.title FROM convs c JOIN m ON m.conv_id=c.id WHERE c.src='claude' AND m.role='user' AND instr(m.text,?)>0 ORDER BY c.updated DESC LIMIT 1").get('任务交接 '+key),
  busy:async id=>{if([...jobs.values()].some(j=>!j.done&&j.conversationId===id))return true;if(!convExists(id))throw Error('来源或目标已不存在');const r=await live(id);return !!r.running;}
});
setInterval(()=>handoffs.tick().catch(e=>console.error('接力检查：',e.message)),3000).unref();
// T094 同一条对话里切换 Claude / Codex：多段原生会话串成一条工作台对话；消息直接读原始记录，刚完成的回复也拿得到
const threads=createThreads({file:process.env.WORKBENCH_THREAD_FILE||path.join(process.env.WORKBENCH_DATA_DIR||path.join(DIR,'data'),'threads.json'),getConv:conv,handoffs,readMessages:async id=>(await live(id)).msgs||[]});

const CHAT_RECEIPT_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const server = http.createServer(async (req, res) => {
  // 其他网站不能把工作台嵌进自己的页面诱导点击；工作台自己的成果预览同源，不受影响。预览接口另设的 CSP 会替换这里的 CSP，X-Frame-Options 仍在。
  res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
  // 只接受本机地址访问，防止其他网页借浏览器读数据
  const host = req.headers.host || '';
  if (host !== `${HOST}:${PORT}` && host !== `localhost:${PORT}`) return send(res, 403, { error: 'forbidden' });
  const u = new URL(req.url, `http://${host}`);
  const q = Object.fromEntries(u.searchParams);
  try {
    if(u.pathname==='/api/health'){if(req.method!=='GET')return send(res,405,{error:'只支持只读查询'});return send(res,200,releaseHealth({jobs:jobs.values(),handoffs:handoffs.list()}));}
    if(u.pathname==='/artifact-client.js')return send(res,200,fs.readFileSync(path.join(DIR,'artifact-client.js'),'utf8'),'text/javascript; charset=utf-8');
    if(u.pathname.startsWith('/api/artifacts/')){
      if(req.method!=='GET')return send(res,405,{error:'预览仅支持只读查询'});
      if(u.pathname==='/api/artifacts/meta')return send(res,200,artifacts.meta(q.path));
      if(u.pathname==='/api/artifacts/html'){const html=artifacts.html(q.path);res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':PREVIEW_CSP,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});return res.end(html)}
      // BUG-087：带路径的预览地址，页面里的相对地址（含脚本拼出的）按真实目录解析；边界检查同 raw。
      const at=u.pathname.match(/^\/api\/artifacts\/at\/(ws|abs)\/(.+)$/);
      if(at){const rest=at[2].split('/').map(decodeURIComponent).join('/'),input=at[1]==='abs'?'/'+rest:rest;const m=artifacts.meta(input);
        if(m.kind==='html'){const html=artifacts.html(input);res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':PREVIEW_CSP,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});return res.end(html)}
        const file=artifacts.raw(input);res.writeHead(200,{'Content-Type':file.mime+'; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; sandbox",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});return fs.createReadStream(file.abs).pipe(res)}
      if(u.pathname==='/api/artifacts/raw'){const file=artifacts.raw(q.path);res.writeHead(200,{'Content-Type':file.mime+'; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; sandbox",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});return fs.createReadStream(file.abs).pipe(res)}
      return send(res,404,{error:'未知的预览入口'});
    }
    if (u.pathname === '/') return send(res, 200, fs.readFileSync(PAGE, 'utf8'), 'text/html; charset=utf-8');
    if (u.pathname === '/api/batch-queue') { if (req.method !== 'GET') return send(res, 405, { error: '计划批次仅支持只读查询' }); return send(res, 200, readBatchQueue({ file: process.env.WORKBENCH_BATCH_QUEUE_FILE || path.join(DIR, 'batch-queue.json'), rootDir: DIR })); }
    if (u.pathname === '/api/relay') return send(res, 200, { ...readRelayStatus({ dir: RELAY_DIR }), dir: path.relative(WORKSPACE, RELAY_DIR) });
    if (u.pathname === '/api/live') {if(!convExists(q.id))throw Error('对话不存在');return send(res,200,await live(q.id,q.since));}
    if (u.pathname === '/api/handoffs' && req.method==='GET') {return send(res,200,handoffs.list(q.id).map(({deliverables,...r})=>({...r,...(q.id===r.source&&r.quotaAt&&r.status==='completed'&&Array.isArray(deliverables)?{files:availableFiles(WORKSPACE,deliverables)}:{})})));}
    if (u.pathname === '/handoff-client.js') return send(res,200,fs.readFileSync(path.join(DIR,'handoff-client.js'),'utf8'),'text/javascript; charset=utf-8');
    if(u.pathname==='/draft-store.js')return send(res,200,fs.readFileSync(path.join(DIR,'draft-store.js'),'utf8'),'text/javascript; charset=utf-8');
    if(u.pathname==='/project-graph.js')return send(res,200,fs.readFileSync(path.join(DIR,'project-graph.js'),'utf8'),'text/javascript; charset=utf-8');
    if (u.pathname === '/thread-client.js') return send(res,200,fs.readFileSync(path.join(DIR,'thread-client.js'),'utf8'),'text/javascript; charset=utf-8');
    if(u.pathname==='/api/current-chrome/status'&&req.method==='GET')return send(res,200,{enabled:!!currentChromeConfig().current_chrome,mode:'existing-chrome',connectionProbe:'not-run-by-status-endpoint',permission:'Chrome user consent required',package:'chrome-devtools-mcp@1.14.0'});
    if(u.pathname==='/api/settings'&&req.method==='GET')return send(res,200,permissionSettings.get());
    if (u.pathname === '/api/nav') return send(res, 200, nav(q.fold === '1'));
    if (u.pathname === '/api/presence' && req.method === 'GET') { const decisions = currentDecisions(); return send(res, 200, { ...presence.get(), decisions, hidden: presence.hidden() }); }
    if (u.pathname === '/api/tasks') return send(res, 200, withParent(readTasks()));
    // T094：fold=1 时工作台对话只留第一段代表整条（第 2 期界面使用；不带参数时列表不变）
    if (u.pathname === '/api/convs') return send(res, 200, convList(q.view, q.task, q.src, q.project, q.fold === '1'));
    if (u.pathname === '/api/thread') { const t = await threads.timeline(q.id || ''); return send(res, 200, t || { error: '这条对话还没有切换过 Agent' }); }
    if (u.pathname === '/api/project') return send(res, 200, projectDetail(q.name || ''));
    if (u.pathname === '/api/resume') return send(res, 200, resumeOf(q));
    if (u.pathname === '/api/outputs') return send(res, 200, outputs(q.project || '', Number(q.since || 0), 30));
    if (u.pathname === '/api/conv') { const c = conv(q.id); if (c && await backgroundOnly(c)) c.bg = true; return send(res, 200, c || { error: '找不到这条对话' }); }
    // T092 接手方按需查原对话：分页、搜索、看前后、读单条全文；单页有字数上限
    if (u.pathname === '/api/history') return send(res, 200, readHistory(db, q.id || '', q));
    if (u.pathname === '/api/search') return send(res, 200, search(q.q || '', q.src));
    if (u.pathname === '/api/files') return send(res, 200, fileList(q.project, q.task));
    if (u.pathname === '/api/trash') return send(res, 200, trashState());
    if (u.pathname === '/api/trash/prompt') return send(res, 200, { prompt: cleanupPrompt(q.agent) });
    if (u.pathname === '/api/drops') return send(res, 200, { items: listDrops(), dir: path.relative(WORKSPACE, DROP_DIR), lan: lanState() });
    if (u.pathname === '/api/chat/job') { const j = jobs.get(q.job); if (!j) {const recovered=jobJournal.recovered(q.job);if(recovered)return send(res,200,{...recovered,events:recovered.events.slice(Number(q.from||0))});throw new Error('找不到这次发送');} const from = Number(q.from || 0); return send(res, 200, { events: j.events.slice(from), next: j.events.length, done: j.done, result: j.result }); }
    if (u.pathname === '/api/usage') return send(res, 200, { claude: claudeUsage(), codex: codexUsage(), now: Date.now() });
    if (u.pathname === '/api/file') {
      const abs = safe(q.path), st = fs.statSync(abs);
      const text = st.size < 400_000 ? fs.readFileSync(abs, 'utf8') : fs.readFileSync(abs, 'utf8').slice(0, 400_000) + '\n\n…（文件较大，只显示前一部分）';
      return send(res, 200, { text });
    }
    if (u.pathname === '/raw') {
      const abs = safe(q.path), type = MIME[path.extname(abs).toLowerCase()];
      if (!type) return send(res, 415, { error: '不支持预览' });
      res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
      return fs.createReadStream(abs).pipe(res);
    }
    // T051：Claude 审批中转。只接受本轮 job 的一次性口令；把请求变成网页审批卡片，等用户决定（60 秒无响应拒绝）。
    // T114：工作台里的 Claude 经 browser-mcp.mjs 调用专用 Chrome；只认本轮未结束 job 的口令
    if (req.method === 'POST' && u.pathname === '/api/internal/browser') {
      const job = jobs.get(q.job);
      if (!job || job.done || !job.approvalToken || q.token !== job.approvalToken) return send(res, 403, { error: '浏览器通道口令不符或本轮已结束' });
      let b = {}; try { b = JSON.parse(await readBody(req) || '{}'); } catch {}
      try { return send(res, 200, await browserAction(job.id, b)); }
      catch (e) { return send(res, 500, { error: e.message }); }
    }
    if (req.method === 'POST' && u.pathname === '/api/internal/claude-approval') {
      const job = jobs.get(q.job);
      if (!job || !job.approvalToken || q.token !== job.approvalToken) {
        if (job && !job.done) job.events.push({ type: 'approval-declined', detail: 'claude/token', message: '审批通道口令不符，这项操作已自动拒绝、没有执行；请重新发送这条消息' });
        return send(res, 403, { error: 'forbidden', reason: job ? 'token' : 'gone' });
      }
      let b = {}; try { b = JSON.parse(await readBody(req) || '{}'); } catch {}
      const name = String(b.tool_name || '工具'), input = b.input && typeof b.input === 'object' ? b.input : {};
      const fileChange = /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name);
      const what = input.command || input.file_path || input.notebook_path || input.url || input.pattern || input.description || JSON.stringify(input).slice(0, 400);
      let reason = '';
      const approved = await gatedApproval(job, { method: fileChange ? 'claude/fileChange' : 'claude/commandExecution', params: { command: `${name}：${what}`, cwd: input.cwd || '', tool: name, input } }, (_, r) => { reason = r; });
      return send(res, 200, { approved: approved === true, reason: approved === true ? 'user' : reason || 'closed' });
    }
    if (req.method === 'POST' && req.headers['x-workbench'] === '1') {
      if (['/api/handoffs/native','/api/chat/new-in-vscode'].includes(u.pathname)) return send(res,403,{error:'原客户端不受工作台代理门禁保护，此入口已停用。请在工作台内继续。'});
      if(u.pathname==='/api/thread/switch'){const payload=JSON.parse(await readBody(req));const prepared=attachmentStore.prepare(payload.text,payload.attachments||[]);const r=await threads.switchTo({...payload,text:prepared.text,images:prepared.images});send(res,200,r);void handoffs.tick().catch(e=>console.error('接力检查：',e.message));return;}
      if(u.pathname==='/api/handoffs'){const r=handoffs.create(JSON.parse(await readBody(req)));send(res,200,r);void handoffs.tick().catch(e=>console.error('接力检查：',e.message));return;}
      if(u.pathname==='/api/handoffs/retry'){const r=handoffs.retry(q.key);await handoffs.tick();return send(res,200,r);}
      if(u.pathname==='/api/handoffs/cancel')return send(res,200,handoffs.cancel(q.key));
      if(u.pathname==='/api/handoffs/native'){const r=handoffs.get(q.key);if(!r||r.status!=='native_confirmation')throw Error('没有待确认的新建Claude交接');const prompt=`任务交接 ${r.key}\n来源：${r.sourceTitle}（${r.source}）\n来源项目：${r.project}\n\n${r.summary}\n请先核对工作目录、权限与文件，保留已确认要求。`;execFile('open',['-a','Visual Studio Code',WORKSPACE],()=>setTimeout(()=>execFile('open',[`vscode://anthropic.claude-code/open?prompt=${encodeURIComponent(prompt)}`]),1200));return send(res,200,{ok:true,status:'native_confirmation'});}
      if(u.pathname==='/api/settings'){const body=JSON.parse(await readBody(req)||'{}');return send(res,200,permissionSettings.set(body.approvalMode));}
      if (u.pathname === '/api/presence') return send(res, 200, presence.set(q.state, { expectedSince: q.since }));
      if (u.pathname === '/api/decisions/close') {currentDecisions();return send(res,200,presence.close(q.id,q.fp));}
      if (u.pathname === '/api/decisions/close-batch') {
        const body=JSON.parse(await readBody(req)||'{}');
        currentDecisions();return send(res,200,presence.closeMany(body.items));
      }
      if (u.pathname === '/api/task-parent') return send(res, 200, setTaskParent(q.id, q.parent || ''));
      if (u.pathname === '/api/reindex') { reindex(); return send(res, 202, { ok: true }); }
      if (u.pathname === '/api/open') { openPath(q.path, q.how); return send(res, 200, { ok: true }); }
      if (u.pathname === '/api/continue') { if (await backgroundOnly(db.prepare('SELECT src, path FROM convs WHERE id=?').get(q.id || ''))) return send(res, 200, { error: '这条对话由后台脚本创建，VS Code 列表里没有；请直接在工作台下方输入框继续' }); return send(res, 200, { ok: true, app: continueConv(q.id) }); }
      if (u.pathname === '/api/dismiss') {
        if (q.on === '1') user.dismiss[q.id] = Date.now(); else delete user.dismiss[q.id];
        saveUser(); return send(res, 200, { ok: true });
      }
      if (u.pathname === '/api/trash/add') return send(res, 200, { ok: true, id: moveToTrash(q.path, q.reason, q.by) });
      if (u.pathname === '/api/trash/add-all') {
        const done = [], failed = [];
        for (const c of candidates().filter(c => c.ok)) { try { moveToTrash(c.path, c.reason, c.by); done.push(c.path); } catch (e) { failed.push(c.path + '：' + e.message); } }
        return send(res, 200, { ok: true, done: done.length, failed });
      }
      if (u.pathname === '/api/trash/keep') { dropCandidate(path.normalize(q.path || '').replace(/\/$/, '')); return send(res, 200, { ok: true }); }
      if (u.pathname === '/api/trash/restore') { const p = restore(q.id); reindex(); return send(res, 200, { ok: true, path: p }); }
      if (u.pathname === '/api/trash/purge') return send(res, 200, { ok: true, path: purge(q.id) });
      if (u.pathname === '/api/trash/empty') return send(res, 200, { ok: true, n: emptyTrash() });
      if (u.pathname === '/api/chat/stop') { const j = jobs.get(q.job); if (!j) throw new Error('找不到这次发送'); if (j.done) return send(res, 200, { ok: true, done: true }); j.stopRequested = true; j.events.push({ type: 'progress', text: '正在停止…' }); j.stop?.(); return send(res, 200, { ok: true }); }
      if (u.pathname === '/api/chat/approval') { resolveWebApproval(jobs.get(q.job), q.approval, q.decision); return send(res, 200, { ok: true }); }
      if (u.pathname === '/api/attachments/upload') { const a = attachmentStore.save(await readBinary(req), q.name); return send(res, 200, { ok: true, ...a }); }
      if (u.pathname === '/api/drops/upload') { const p = saveDrop(await readBinary(req), req.headers['content-type'], '本机'); return send(res, 200, { ok: true, path: p, abs: path.join(WORKSPACE, p) }); }
      if (u.pathname === '/api/drops/lan') { if (q.on === '1') lanStart(); else lanStop(); return send(res, 200, lanState()); }
      if (u.pathname === '/api/chat/receipt') {
        if(!CHAT_RECEIPT_ID.test(q.request||''))return send(res,400,{error:'发送编号无效'});
        const j=jobs.get(q.request);
        const record=j?{done:j.done,result:j.result,conversationId:j.conversationId||((j.result?.threadId||j.events.find(e=>e.type==='started')?.threadId)?j.src+':'+(j.result?.threadId||j.events.find(e=>e.type==='started')?.threadId):'')}:jobJournal.recovered(q.request);
        if(record)return send(res,200,{schema:1,state:'accepted',done:record.done,delivery:record.result?.delivery,status:record.result?.status,conversationId:record.conversationId||''});
        if(jobJournal.closeUnaccepted(q.request))return send(res,200,{schema:1,state:'not_accepted'});
        return send(res,200,{schema:1,state:'unknown'});
      }
      if (u.pathname === '/api/chat/send-with-receipt'||u.pathname === '/api/chat/send') {
        const body = await readBody(req);
        const payload = (req.headers['content-type'] || '').startsWith('application/json') ? JSON.parse(body) : { text: body };
        const protectedSend=u.pathname==='/api/chat/send-with-receipt';
        const requestId=protectedSend?payload.requestId:undefined;
        if(protectedSend&&!CHAT_RECEIPT_ID.test(typeof requestId==='string'?requestId:''))return send(res,400,{error:'发送编号无效'});
        if(requestId&&jobJournal.rejected(requestId))return send(res,409,{receipt:'rejected',error:'上一轮已确认为未接收，请从草稿重新发送。'});
        if(requestId&&(jobs.has(requestId)||jobJournal.has(requestId)))return send(res,200,{ok:true,job:requestId});
        try{
        const { text, images } = attachmentStore.prepare(payload.text, payload.attachments || []);
        const src = q.src, id = q.id || '';
        if (!['claude', 'codex'].includes(src)) throw new Error('请选择 Claude 或 Codex');
        const raw = id ? id.split(':')[1] : '';
        if (id && (id !== src + ':' + raw || !UUIDISH.test(raw))) throw new Error('对话编号格式不对');
        if(handoffs.list().some(r=>['queued','dispatching','running'].includes(r.status)&&[r.source,r.target].includes(id)))throw Error('这条对话正在接力中，请先处理接力记录');
        const edit=typeof payload.edit==='string'?payload.edit:null;
        const unarchive=payload.unarchive===true;
        if(unarchive&&(src!=='codex'||!raw||edit!==null))throw Error('仅能取消归档并在原 Codex 会话发送新消息');
        // T114：对话被原客户端占用时，可分叉成新对话在工作台继续（forkFrom = 原对话编号，id 留空）
        const forkFrom=typeof payload.forkFrom==='string'?payload.forkFrom:'';
        // 完全访问只对这一次发送有效，由用户在界面确认后随消息带来；接力和切换 Agent 不接受这个参数。
        const job=dispatchChat({src,id,text,images,fullAccess:payload.fullAccess===true,project:q.project,model:payload.model,effort:payload.effort??'',edit,unarchive,forkFrom,requestId});
        return send(res, 200, { ok: true, job: job.id });
        }catch(e){
          // Only report a definite rejection if a durable fence rules out a delayed replay.
          if(requestId&&jobJournal.closeUnaccepted(requestId))return send(res,400,{receipt:'rejected',error:e.message});
          throw e;
        }
      }
      if (u.pathname === '/api/chat/new-in-vscode') {
        // Claude 新建对话放在 VS Code 里创建（工作台直接创建的会话不会出现在 VS Code 会话列表），内容预先填进输入框，由用户确认发送
        const text = (await readBody(req)).trim();
        if (!text) throw new Error('消息是空的');
        execFile('open', ['-a', 'Visual Studio Code', WORKSPACE], () =>
          setTimeout(() => execFile('open', [`vscode://anthropic.claude-code/open?prompt=${encodeURIComponent(text)}`]), 1200));
        return send(res, 200, { ok: true });
      }
      if (u.pathname === '/api/assign') {
        if (!db.prepare('SELECT 1 FROM convs WHERE id=?').get(q.id)) throw new Error('找不到这条对话');
        if (q.task && !/^T\d{3}$/.test(q.task)) throw new Error('任务编号格式不对');
        if (q.task) user.assign[q.id] = q.task; else delete user.assign[q.id];
        saveUser(); return send(res, 200, { ok: true });
      }
      if(u.pathname==='/api/project/assign'){
        if(!db.prepare('SELECT 1 FROM convs WHERE id=?').get(q.id))throw Error('找不到这条对话');
        if(typeof q.project!=='string'||(q.project&&!projectNames().includes(q.project)))throw Error('请选择现有项目');
        if(q.auto==='1')delete user.projectAssignments[q.id];else user.projectAssignments[q.id]=q.project;
        saveUser();return send(res,200,{ok:true});
      }
      if (u.pathname === '/api/project/rename') {
        if (!projectNames().includes(q.name)) throw Error('找不到项目');
        const title=typeof q.title==='string'?q.title.trim():'';
        if(title.length>120||/[\r\n]/.test(title))throw Error('名称须为单行，最多120字符');
        if(title)user.projectNames[q.name]=title;else delete user.projectNames[q.name];
        saveUser();return send(res,200,{ok:true});
      }
      if (u.pathname === '/api/rename') {
        if (!db.prepare('SELECT 1 FROM convs WHERE id=?').get(q.id)) throw Error('找不到这条对话');
        if (typeof q.title !== 'string') throw Error('缺少对话名称');
        const title = q.title.trim();
        if (title.length > 120 || /[\r\n]/.test(title)) throw Error('名称须为单行，最多 120 字符');
        if (title) user.titles[q.id] = title;
        else delete user.titles[q.id];
        saveUser();
        return send(res, 200, { ok: true });
      }
      if(u.pathname==='/api/archive'){
        if(!db.prepare('SELECT 1 FROM convs WHERE id=?').get(q.id))throw Error('找不到这条对话');
        if(!['0','1'].includes(q.on))throw Error('归档状态不正确');
        if(q.on==='1')user.archive[q.id]=true;else delete user.archive[q.id];
        saveUser();return send(res,200,{ok:true});
      }
      if (u.pathname === '/api/pin') {
        if (q.on === '1') user.pin[q.id] = true; else delete user.pin[q.id];
        saveUser(); return send(res, 200, { ok: true });
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) { send(res, 500, { error: e.message }); }
});

// 启动不了时说清原因和做法，不抛英文堆栈
server.on('error', async e => {
  let why = `Polyphony 启动失败：${e.message}`;
  if (e.code === 'EADDRINUSE') {
    const same = await fetch(`http://${HOST}:${PORT}/api/health`, { signal: AbortSignal.timeout(1500) }).then(r => r.json()).then(h => h.product === 'Polyphony', () => false);
    const change = `在 polyphony.env 里写一行 PORT=${PORT === 65535 ? PORT - 1 : PORT + 1}（或其他没被占用的端口），再重新启动`;
    why = same ? `已经有一个 Polyphony 在运行，直接打开 http://${HOST}:${PORT} 即可。想再开一个，请${change}。`
      : `端口 ${PORT} 已被其他程序占用，Polyphony 没有启动。请${change}。`;
  }
  console.error(why); process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log(`Polyphony 已启动：http://${HOST}:${PORT}`);
  reindex();
  setInterval(reindex, 3 * 60 * 1000); // 每 3 分钟增量更新（只重读有变化的记录）
});
