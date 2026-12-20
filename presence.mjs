import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
// T070：在线 / 离开状态与“待你决定”清单（借鉴 Happy 的 Presence 与 Inbox）。
// 离开时不让 Agent 等人：审批立即拒绝，并把被拒的操作记进清单，回来集中处理。两个文件都整体原子写入。
export function createPresence(dataDir) {
  const STATE = path.join(dataDir, 'presence.json'), LIST = path.join(dataDir, 'decisions.json'), HIDE = path.join(dataDir, 'decisions-hidden.json');
  const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const write = (f, v) => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 2)); fs.renameSync(f + '.tmp', f); };
  let state = read(STATE, { state: 'online', since: Date.now() });
  let items = read(LIST, []);
  // T089 BUG-034：受阻任务、接力交付物是派生项，原来没有办法关掉。关掉时记下当时的“指纹”，来源内容变了才重新出现。
  let hidden = read(HIDE, {}), latestDerived = new Map();
  const fpTask = t => [t.status, t.next, t.handoff].join('|'), fpRelay = r => [r.key, r.finishedAt || r.createdAt || ''].join('|');
  return {
    get: () => ({ ...state }),
    away: () => state.state === 'away',
    // 仅显式选择改变状态。旧窗口不可用缓存状态覆盖其他窗口的新选择；同一选择重发不反转。
    set(next, { expectedSince } = {}) {
      if (!['online', 'away'].includes(next)) throw Error('状态只能是在线或离开');
      if (next === state.state) return { ...state };
      if (expectedSince !== undefined && String(expectedSince) !== String(state.since))
        throw Error('状态已在其他窗口更新，请同步后再选择');
      state = { state: next, since: Math.max(Date.now(), Number(state.since || 0) + 1), source: 'manual' };
      write(STATE, state);
      return { ...state };
    },
    // 同一对话、同一操作只记一次，避免 Agent 反复重试刷屏
    add({ kind, title, detail = '', conversationId = '' }) {
      const dup = items.find(x => x.status === 'open' && x.kind === kind && x.conversationId === conversationId && x.detail === detail);
      if (dup) { dup.count = (dup.count || 1) + 1; dup.at = Date.now(); write(LIST, items); return dup; }
      const it = { id: randomUUID(), at: Date.now(), kind, title, detail: String(detail).slice(0, 600), conversationId, status: 'open' };
      items = [it, ...items].slice(0, 200); write(LIST, items); return it;
    },
    // 来源类仅在查询时派生，不写 decisions.json；来源变化后自动消失。
    list({ handoffs = [], tasks = [] } = {}) {
      const approvals = items.filter(x => x.status === 'open');
      const relays = handoffs.filter(r => {
        if (r.status !== 'completed' || !r.files?.length) return false;
        const ids = [...new Set([r.taskId, r.task, ...(r.summary || '').match(/\bT\d{3,}\b/g) || []].filter(Boolean))];
        const linked = tasks.filter(t => ids.includes(t.id));
        return !linked.length || linked.some(t => t.status !== 'done');
      }).map(r => ({ id: 'handoff:' + r.key, kind: 'handoff', title: '接力交付物待验收',
        detail: `${r.targetTitle || '接手方'} · ${r.files.length} 份交付物`,
        conversationId: r.source, sourceTitle: r.sourceTitle, handoffKey: r.key, targetConversationId: r.target,
        at: Date.parse(r.finishedAt || r.createdAt) || 0, status: 'open', fp: fpRelay(r) }));
      const blocked = tasks.filter(t => t.status === 'blocked').map(t => ({
        id: 'task:' + t.id, kind: 'blocked', title: '受阻任务', taskId: t.id,
        detail: `${t.id} ${t.name}${t.next ? ' · ' + t.next : ''}`, status: 'open', fp: fpTask(t),
      }));
      // 指纹变了（任务有新进展 / 新交付）就撤销隐藏；来源已不存在的隐藏记录也清掉
      const derived = [...relays, ...blocked], live = new Map(derived.map(x => [x.id, x.fp]));
      latestDerived = live;
      let changed = false;
      for (const id of Object.keys(hidden)) if (live.get(id) !== hidden[id]) { delete hidden[id]; changed = true; }
      if (changed) write(HIDE, hidden);
      return [...approvals, ...derived.filter(x => hidden[x.id] !== x.fp)];
    },
    hidden: () => Object.keys(hidden),
    closeMany(entries) {
      if (!Array.isArray(entries) || !entries.length || entries.length > 200) throw Error('请选择1至200项提醒');
      if (entries.some(x => !x || typeof x.id !== 'string' || typeof (x.fp ?? '') !== 'string')) throw Error('提醒格式不正确，请刷新后重试');
      const closed = [], failed = [];
      for (const x of entries) { try { this.close(x.id, x.fp); closed.push(x.id); } catch (err) { failed.push({ id: x.id, error: err.message }); } }
      return { closed, failed };
    },
    close(id, fp) {
      if (/^(task|handoff):/.test(id)) {
        if (!fp) throw Error('缺少版本信息，请刷新后再试');
        if (hidden[id] === fp) return { id, status: 'done' };
        if (latestDerived.get(id) !== fp) throw Error('这项提醒已有更新，请刷新后核对');
        hidden[id] = fp; write(HIDE, hidden); return { id, status: 'done' };
      }
      const it = items.find(x => x.id === id);
      if (!it) throw Error('找不到这项提醒，请刷新后核对');
      if (it.status === 'done') return it;
      it.status = 'done'; it.doneAt = Date.now(); write(LIST, items); return it;
    },
  };
}
