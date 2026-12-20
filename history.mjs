#!/usr/bin/env node
// T092：接手方按需查原对话（借鉴 Happy 的 read_agent_history）。交接消息只带引用，接手方要细节时分页读或按关键词搜，
// 不一次塞满上下文。只读 当前工作区索引；命令行与 /api/history 共用同一份逻辑。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import {INDEX_DB as HISTORY_DB} from './config.mjs';
export {HISTORY_DB};
const MAX_LIMIT = 50, CLIP = 1500, BUDGET = 24000;

const int = v => (v === undefined || v === null || v === '' ? null : Number.isInteger(Number(v)) ? Number(v) : NaN);

// 返回一页消息与翻页游标。默认最新 20 条；before=序号 往前翻；around=序号 看某条前后；q=关键词 搜全对话；full=序号 读单条全文
export function readHistory(db, id, opts = {}) {
  const conv = db.prepare('SELECT id, src, title, msgs, path FROM convs WHERE id=?').get(id);
  if (!conv) return { error: '找不到这条对话' };
  const before = int(opts.before), around = int(opts.around), full = int(opts.full);
  let limit = int(opts.limit) ?? 20;
  if ([before, around, full, limit].some(Number.isNaN) || limit < 1) return { error: '序号与条数须为整数' };
  limit = Math.min(limit, MAX_LIMIT);
  const q = typeof opts.q === 'string' ? opts.q.trim().slice(0, 200) : '';
  const seqOf = 'CAST(seq AS INTEGER)';
  const head = { id: conv.id, title: conv.title, total: conv.msgs, raw: conv.path || '' };
  if (full !== null) {
    const row = db.prepare(`SELECT ${seqOf} seq, role, ts, text FROM m WHERE conv_id=? AND ${seqOf}=?`).get(id, full);
    return row ? { ...head, mode: 'full', messages: [{ ...row }] } : { error: `没有序号 ${full} 的消息` };
  }
  let rows, mode;
  if (q) {
    mode = 'search';
    rows = db.prepare(`SELECT ${seqOf} seq, role, ts, text FROM m WHERE conv_id=? AND instr(lower(text), lower(?)) > 0 ${before !== null ? `AND ${seqOf} < ?` : ''} ORDER BY ${seqOf} DESC LIMIT ?`)
      .all(...[id, q, ...(before !== null ? [before] : []), limit + 1]);
  } else if (around !== null) {
    mode = 'around';
    const half = Math.floor(limit / 2);
    rows = db.prepare(`SELECT ${seqOf} seq, role, ts, text FROM m WHERE conv_id=? AND ${seqOf} BETWEEN ? AND ? ORDER BY ${seqOf} DESC`).all(id, around - half, around + (limit - half - 1));
  } else {
    mode = 'page';
    rows = db.prepare(`SELECT ${seqOf} seq, role, ts, text FROM m WHERE conv_id=? ${before !== null ? `AND ${seqOf} < ?` : ''} ORDER BY ${seqOf} DESC LIMIT ?`)
      .all(...[id, ...(before !== null ? [before] : []), limit + 1]);
  }
  const more = mode !== 'around' && rows.length > limit;
  if (more) rows = rows.slice(0, limit);
  // 单条截断 + 整页字数上限，超出的从最旧一侧丢弃并相应给出游标，保证接手方一次读得完
  let used = 0; const kept = [];
  for (const r of rows) {
    const text = String(r.text || ''), clipped = text.length > CLIP;
    const item = { seq: r.seq, role: r.role, ts: r.ts, text: clipped ? text.slice(0, CLIP) : text, ...(clipped ? { clipped: text.length } : {}) };
    if (kept.length && used + item.text.length > BUDGET) break;
    used += item.text.length; kept.push(item);
  }
  const trimmed = kept.length < rows.length;
  const oldest = kept.at(-1)?.seq;
  return { ...head, mode, ...(q ? { q } : {}), messages: kept.reverse(), next: (more || trimmed) && oldest !== undefined ? { before: oldest } : null };
}

function render(r) {
  if (r.error) return `错误：${r.error}`;
  const lines = [`对话：${r.title}（${r.id}，共 ${r.total} 条）${r.q ? ` · 搜索「${r.q}」` : ''}`];
  if (!r.messages.length) lines.push(r.q ? '没有匹配的消息。' : '没有消息。');
  for (const m of r.messages) lines.push('', `#${m.seq} ${m.role} ${m.ts || ''}`, m.text + (m.clipped ? `\n…（已截断，全文 ${m.clipped} 字：--full ${m.seq}）` : ''));
  if (r.next) lines.push('', `更早：--before ${r.next.before}${r.q ? ` --q ${JSON.stringify(r.q)}` : ''}`);
  if (r.mode === 'search' && r.messages.length) lines.push(`看某条前后：--around <序号>`);
  return lines.join('\n');
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const [id, ...rest] = process.argv.slice(2);
  if (!id || id === '-h' || id === '--help') {
    console.log('用法：node history.mjs <对话ID> [--q 关键词] [--before 序号] [--around 序号] [--full 序号] [--limit 条数] [--json]');
    process.exit(id ? 0 : 1);
  }
  const opts = {}; let json = false;
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i];
    if (k === '--json') { json = true; continue; }
    if (!/^--(q|before|around|full|limit)$/.test(k) || rest[i + 1] === undefined) { console.error(`无法识别的参数：${k}`); process.exit(1); }
    opts[k.slice(2)] = rest[++i];
  }
  process.removeAllListeners('warning'); // node:sqlite 的实验警告会混进接手方读到的输出
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(HISTORY_DB, { readOnly: true });
  const r = readHistory(db, id, opts);
  console.log(json ? JSON.stringify(r, null, 2) : render(r));
  process.exit(r.error ? 1 : 0);
}
