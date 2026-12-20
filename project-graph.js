// T162：项目概览 ·「对话关系」分组卡片。
// 对话按“提到同一个任务编号”连成若干组，每组一张卡片：左边对话，右边任务与代表文件。
// 稀疏的组画连线；连线交叉多的组改用网格（列为对话、按时间排），每张卡片可手动切换。
// 点任意对话或任务进入聚焦：其余卡片折叠，点过的那一行保持在原位。
(() => {
  const AUTO = 5, R = 44;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const p2 = n => String(n).padStart(2, '0');
  const md = t => { const d = new Date(t); return isNaN(d) ? '' : `${p2(d.getMonth()+1)}/${p2(d.getDate())}` };
  const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
  const FILE_PREF = /^(HANDOFF|REPORT|CHECKPOINT|REVIEW|PLAN|NOTE|BRAND-GUIDE|README)[^/]*\.md$/i;

  // ---------- 数据 ----------
  function model(P, TASKS) {
    const taskRows = id => TASKS.filter(t => t.id === id);
    const chats = [], loose = [];
    for (const c of P.convs || []) {
      const ids = [...new Set([c.assigned, ...(c.tags || [])].filter(x => /^T\d{3}/.test(x || '')))];
      const t = Date.parse(c.updated || c.created || '') || 0;
      const item = {id: c.id, ag: c.src === 'codex' ? 'X' : 'C', t, date: md(t), title: c.localTitle || c.title || '（无标题）', tasks: ids};
      (ids.length ? chats : loose).push(item);
    }
    const T = {};
    const projectTasks = new Map((P.tasks || []).map(t => [t.id,t]));
    chats.forEach((c, i) => c.tasks.forEach(id => (T[id] ??= {id, chats: []}).chats.push(i)));
    for (const id in T) {
      const rows = taskRows(id), r = rows[0] || {};
      Object.assign(T[id], {name: r.name || '任务板里没有这个编号', dup: rows.length > 1, missing: !rows.length,
        output: projectTasks.get(id)?.output || r.output, other: r.project && r.project !== P.name ? r.project : '', ags: [...new Set(T[id].chats.map(i => chats[i].ag))]});
    }
    // 连通分量
    const parent = chats.map((_, i) => i), find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
    for (const id in T) T[id].chats.slice(1).forEach(i => { parent[find(i)] = find(T[id].chats[0]) });
    const comp = {};
    chats.forEach((_, i) => (comp[find(i)] ??= []).push(i));
    const crossings = (C, Ts) => { const pt = new Map(Ts.map((t, i) => [t, i])), e = []; C.forEach((c, i) => chats[c].tasks.forEach(t => pt.has(t) && e.push([i, pt.get(t)]))); let n = 0; for (let a = 0; a < e.length; a++) for (let b = a + 1; b < e.length; b++) if ((e[a][0] - e[b][0]) * (e[a][1] - e[b][1]) < 0) n++; return n };
    const arrange = (cs, ts) => {
      let C = cs.slice(), Ts = ts.slice(), best = [C.slice(), Ts.slice()], bx = crossings(C, Ts);
      for (let k = 0; k < 16 && bx; k++) {
        const pc = new Map(C.map((c, i) => [c, i]));
        Ts = Ts.map((t, i) => [t, avg(T[t].chats.filter(c => pc.has(c)).map(c => pc.get(c))), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(x => x[0]);
        const pt = new Map(Ts.map((t, i) => [t, i]));
        C = C.map((c, i) => [c, avg(chats[c].tasks.filter(t => pt.has(t)).map(t => pt.get(t))), i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(x => x[0]);
        const x = crossings(C, Ts); if (x < bx) { bx = x; best = [C.slice(), Ts.slice()] }
      }
      const [C2, T2] = best; let more = bx > 0;
      while (more) { more = false; for (const a of [C2, T2]) for (let i = 0; i < a.length - 1; i++) { [a[i], a[i+1]] = [a[i+1], a[i]]; const x = crossings(C2, T2); if (x < bx) { bx = x; more = true } else [a[i], a[i+1]] = [a[i+1], a[i]] } }
      return [C2, T2, bx];
    };
    const build = (cs, ts) => {
      cs.sort((a, b) => chats[b].t - chats[a].t);
      const [C, Ts, x] = arrange(cs, ts);
      const times = cs.map(c => chats[c].t);
      const hub = Ts.slice().sort((a, b) => T[b].chats.length - T[a].chats.length || a.localeCompare(b))[0];
      return {C, T: Ts, x, hub, first: Math.min(...times), last: Math.max(...times), nx: cs.filter(c => chats[c].ag === 'X').length,
        relay: Ts.filter(t => T[t].ags.length > 1), size: cs.length + Ts.length, rows: Math.max(cs.length, Ts.length)};
    };
    const groups = Object.values(comp).map(cs => build(cs, [...new Set(cs.flatMap(c => chats[c].tasks))])).sort((a, b) => b.last - a.last);
    groups.forEach((g, n) => { g.n = n; g.mode = g.x > AUTO ? 'grid' : 'link' });
    const newest = chats.reduce((m, c, i) => c.t > (chats[m]?.t ?? -1) ? i : m, -1);
    return {chats, T, groups, loose, newest, build};
  }

  function summary(P, TASKS) {
    const m = model(P, TASKS);
    return {groups: m.groups.length, relay: m.groups.reduce((a, g) => a + g.relay.length, 0), linked: m.groups.some(g => g.C.length > 1),
      chats: m.chats.length, ids: Object.keys(m.T).length, dup: Object.values(m.T).filter(t => t.dup).length};
  }

  // ---------- 状态（同一时刻只有一个视图） ----------
  let S = null;
  // 概览与关系图共用同一个容器，切回概览后容器还在、图已不在，所以认图本身
  const alive = (st = S) => !!st?.box.isConnected && !!st.box.querySelector(':scope > .pg');

  function render(box, P, ctx) {
    const M = model(P, ctx.tasks || []);
    S = {box, M, ctx, pin: null, hov: null, sortBy: 'recent', files: {}, labels: labelRules(P.graphLabels)};
    const {groups, chats, T, loose} = M;
    // 统计在项目标题下（summary），分组目录优先放中栏（ctx.list）；中栏不可见时退回卡片上方的目录条
    box.innerHTML = `<div class="pg">
      <div class="pg-index">关系分组 <span>${groups.length} 组</span></div>
      <div class="pg-strip" aria-label="分组目录"></div>
      <div class="pg-bar">
        <div class="pg-ctl">
          <div class="pg-seg" data-pg="sort"><button data-v="recent" aria-pressed="true">最近活动</button><button data-v="size" aria-pressed="false">规模</button><button data-v="start" aria-pressed="false">开始时间</button></div>
          <div class="pg-seg" data-pg="ag"><button data-v="" aria-pressed="true">全部</button><button data-v="X" aria-pressed="false"><i class="pg-b X">X</i>Codex</button><button data-v="C" aria-pressed="false"><i class="pg-b C">C</i>Claude</button></div>
        </div>
        <div class="pg-focus" role="status"><span class="pg-fx"></span><button class="pg-open"></button><button class="pg-exit">退出聚焦</button></div>
      </div>
      <div class="pg-cards"></div>
      ${loose.length ? `<p class="pg-note">另有 ${loose.length} 条对话没有提到任务编号，未参与分组。</p>` : ''}
      <p class="pg-note">「接力」表示两种 AI 都参与过。任务旁每道竖条代表一条对话。优先显示任务板指定的交付文件，其次显示交接文档或报告。</p>
    </div>`;
    paint();
    loadFiles();
    const sc = ctx.scroller, st = S;
    const onScroll = () => { if (S !== st || !alive(st)) return sc.removeEventListener('scroll', onScroll); if (!st.raf) st.raf = requestAnimationFrame(() => { st.raf = 0; if (S === st) syncDir() }) };
    sc.addEventListener('scroll', onScroll, {passive: true});
    const ro = new ResizeObserver(() => { if (S !== st || !alive(st)) return ro.disconnect(); fitGrids(); dirMode() });
    ro.observe(box);
    const root = box.querySelector('.pg');
    root.addEventListener('pointerover', onOver);
    root.addEventListener('pointerleave', () => { if (S?.hov) { S.hov = null; apply() } });
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKey);
  }

  // 仅精简展示文字。原始标题保留在 title 属性，编号、路由和关联均沿用模型。
  // 可选 data/graph-labels.json：{"title":[],"chat":[],"grid":[]}，每条是 ["正则", "替换为"]，按自己的标题习惯缩短。
  const own = (stage, text) => (S?.labels?.[stage] || []).reduce((t, [re, to]) => t.replace(re, to), text);
  function labelRules(raw) {
    const out = {};
    for (const stage of ['title', 'chat', 'grid']) out[stage] = (Array.isArray(raw?.[stage]) ? raw[stage] : []).flatMap(r => {
      try { return [[new RegExp(r[0], 'i'), String(r[1] ?? '')]] } catch { return [] }
    });
    return out;
  }
  function concise(raw) {
    const full = String(raw || '').trim();
    const title = full.split(/\r?\n/)[0].replace(/^#+\s*/, '');
    return own('title', title).replace(/^【(.+?)】$/, '$1')
      .replace(/^T\d{3,}(?:-[a-z]+)?\s*[：:·—-]?\s*/i, '').trim() || full;
  }
  function chatLabel(c) {
    const title = concise(c.title);
    if (/^任务交接\s*·/.test(title)) return '任务交接 · ' + (c.tasks[0] || title.split('·').pop().trim().slice(0, 6));
    return own('chat', title).trim() || title;
  }
  const name = g => concise(S.M.T[g.hub].name);
  const gridLabel = c => own('grid', chatLabel(c))
    .replace(/^任务交接 · T(\d+)/, '交接$1').replace(/[：:，,。].*$/, '')
    .replace(/\s+/g, '').slice(0, 7) || chatLabel(c).slice(0, 6);
  const range = g => md(g.first) === md(g.last) ? md(g.last) : `${md(g.first)} – ${md(g.last)}`;
  const taskSub = t => t.dup ? '<em class="pg-red">编号重复，待核</em>' : t.missing ? '<em class="pg-red">任务板里没有</em>' : `<span data-pg-file="${esc(t.id)}">${esc(S.files[t.id] ?? '…')}</span>${t.other ? ` · 跨项目 ${esc(t.other)}` : ''}`;

  function cardHTML(g) {
    const {chats, T, newest} = S.M, {C, T: Ts} = g;
    const multi = C.length > 1 && Ts.length > 1;
    let body;
    if (g.mode === 'grid') {
      const cols = C.slice().sort((a, b) => chats[a].t - chats[b].t), ci = new Map(cols.map((c, i) => [c, i]));
      const rows = Ts.slice().sort((a, b) => Math.min(...T[a].chats.map(c => ci.get(c))) - Math.min(...T[b].chats.map(c => ci.get(c))) || a.localeCompare(b));
      const nd = cols.map((c, i) => i && chats[c].date !== chats[cols[i-1]].date ? ' nd' : '');
      body = `<div class="pg-scroll"><div class="pg-gd${cols.length > 9 ? ' dense' : ''}" style="--pg-cols:${cols.length};grid-template-columns:var(--pg-name) repeat(${cols.length},minmax(var(--pg-column),var(--pg-colmax,1fr)))"><div class="pg-gh"><strong>任务</strong><span>对话按时间排列 →</span></div>` +
        cols.map((c, i) => `<div class="pg-ch${nd[i]}" data-c="${c}" data-ag="${chats[c].ag}" tabindex="0" title="${esc(chats[c].title)} · ${chats[c].date}"><i class="pg-b ${chats[c].ag}">${chats[c].ag}</i><span class="pg-vt">${esc(gridLabel(chats[c]))}</span><small>${c === newest ? '<b class="pg-new">最新</b>' : chats[c].date}</small></div>`).join('') +
        rows.map(t => taskLi(T[t], 'div') + cols.map((c, i) => `<div class="pg-cell${nd[i]}">${chats[c].tasks.includes(t) ? `<i class="pg-dot ${chats[c].ag}${S.current === c ? ' hit' : ''}" data-c="${c}" data-t="${esc(t)}" data-ag="${chats[c].ag}"></i>` : ''}</div>`).join('')).join('') +
        `</div></div><p class="pg-note">圆点表示对话提到该任务，竖线分隔日期。</p>`;
    } else {
      const H = g.rows * R, oc = (H - C.length * R) / 2, ot = (H - Ts.length * R) / 2;
      const paths = C.flatMap((c, pc) => chats[c].tasks.filter(t => Ts.includes(t)).map(t => { const y1 = oc + pc * R + R / 2, y2 = ot + Ts.indexOf(t) * R + R / 2, a = chats[c].ag; return `<path data-c="${c}" data-t="${esc(t)}" data-ag="${a}" class="${a}${S.current === c ? ' hit' : ''}" d="M0 ${y1}C55 ${y1} 45 ${y2} 100 ${y2}"/>` })).join('');
      body = `<div class="pg-labels"><span>对话</span><span>任务与文件</span></div><div class="pg-bp" style="height:${H}px"><ul style="padding-top:${oc}px">${C.map(c => `<li title="${esc(chats[c].title)}" data-c="${c}" data-ag="${chats[c].ag}" tabindex="0"><i class="pg-b ${chats[c].ag}">${chats[c].ag}</i><div><span class="pg-nm">${esc(chatLabel(chats[c]))}</span><span class="pg-sm">${chats[c].date}${c === newest ? '<b class="pg-new">最新</b>' : ''}</span></div></li>`).join('')}</ul>` +
        `<svg viewBox="0 0 100 ${H}" preserveAspectRatio="none" height="${H}" aria-hidden="true">${paths}</svg><ul style="padding-top:${ot}px">${Ts.map(t => taskLi(T[t], 'li')).join('')}</ul></div>`;
    }
    return `<article class="pg-card${g.rows >= 8 ? ' wide' : ''}${g.nx ? '' : ' noX'}${g.nx === C.length ? ' noC' : ''}" data-g="${g.n}">
      <div class="pg-hd"><small>${esc(g.hub)}</small><h3 title="${esc(T[g.hub].name)}">${esc(name(g))}</h3>${multi ? `<div class="pg-seg mini"><button data-mode="link" aria-pressed="${g.mode === 'link'}">连线</button><button data-mode="grid" aria-pressed="${g.mode === 'grid'}">网格</button></div>` : ''}</div>
      <div class="pg-sub"><span class="pg-range">${range(g)}</span><span>${C.length} 对话 · ${Ts.length} 任务</span><span class="pg-mix">Codex ${g.nx} · Claude ${C.length - g.nx}</span>${g.relay.length ? `<span class="pg-relay">接力 ${g.relay.length}</span>` : ''}</div>
      ${body}</article>`;
  }
  function taskLi(t, tag) {
    const ags = S.M.chats.length && t.chats.map(c => S.M.chats[c].ag);
    return `<${tag} class="pg-t${t.dup || t.missing ? ' dup' : ''}${ags.includes('X') ? ' hasX' : ''}${ags.includes('C') ? ' hasC' : ''}" title="${esc(t.id)} · ${esc(t.name)}" data-t="${esc(t.id)}" tabindex="0"><span class="pg-id">${esc(t.id)}</span><div><span class="pg-nm">${esc(concise(t.name))}</span><span class="pg-sm">${taskSub(t)}</span></div>${tag === 'li' ? `<span class="pg-deg" title="${t.chats.length} 条对话">${ags.map(a => `<i class="${a}"></i>`).join('')}</span>` : ''}</${tag}>`;
  }

  const sorters = {recent: (a, b) => b.last - a.last || b.size - a.size, size: (a, b) => b.size - a.size || b.last - a.last, start: (a, b) => a.first - b.first || a.n - b.n};
  function paint() {
    const G = S.M.groups.slice().sort(sorters[S.sortBy]), box = S.box;
    box.querySelector('.pg-cards').innerHTML = G.map(cardHTML).join('');
    box.querySelector('.pg-strip').innerHTML = G.map(g => `<button data-g="${g.n}" title="${esc(name(g))} · ${g.C.length} 对话 · ${g.T.length} 任务"><b>${esc(g.hub)}</b><span>${esc(name(g))}</span></button>`).join('');
    renderDir(G);
    apply();
    fitGrids();
  }

  // 网格放得下时不设横向滚动，列头吸在工具栏下面；放不下时网格在卡片内滚动，列头吸在网格顶部
  function fitGrids() {
    S?.box.querySelectorAll('.pg-scroll').forEach(sc => { sc.classList.remove('xs'); const gd = sc.firstElementChild; if (gd && gd.scrollWidth > sc.clientWidth + 1) sc.classList.add('xs') });
  }

  // 中栏「关系分组」目录：与卡片同序，随滚动标出当前组
  function renderDir(G) {
    const L = S.ctx.list; if (!L?.isConnected) return dirMode();
    G = G || S.M.groups.slice().sort(sorters[S.sortBy]);
    L.querySelector('.pg-dir')?.remove();
    const html = `<div class="pg-dir" role="navigation" aria-label="关系分组"><h3>关系分组<span>${G.length} 组</span></h3>${G.map(g => `<button class="pg-de" data-g="${g.n}" title="${esc(S.M.T[g.hub].name)}"><b>${esc(name(g))}</b><small><span class="pg-id">${esc(g.hub)}</span>${g.C.length} 对话 · ${g.T.length} 任务${g.relay.length ? ` · 接力 ${g.relay.length}` : ''}</small></button>`).join('')}</div>`;
    const cr = L.querySelector(':scope > .pl-top, :scope > .crumb'); // 项目页的面包屑包在 .pl-top 里（P3d）
    cr ? cr.insertAdjacentHTML('afterend', html) : L.insertAdjacentHTML('afterbegin', html);
    const st = S;
    L.querySelector('.pg-dir').onclick = e => { const b = e.target.closest('.pg-de'); if (b && S === st && alive()) jumpGroup(b.dataset.g) };
    dirMode(); syncDir();
  }
  function dirMode() {
    const L = S?.ctx.list, root = S?.box.querySelector('.pg');
    root?.classList.toggle('pg-has-dir', !!(L?.isConnected && L.querySelector('.pg-dir')?.offsetWidth > 0));
  }
  function syncDir() {
    const dir = S?.ctx.list?.querySelector('.pg-dir'); if (!dir || !alive()) return;
    let cur;
    if (S.pin) cur = groupOf(S.pin)?.n;
    else {
      const top = S.box.querySelector('.pg-bar').getBoundingClientRect().bottom + 24;
      cur = [...S.box.querySelectorAll('.pg-card')].find(c => c.getBoundingClientRect().bottom > top)?.dataset.g;
    }
    dir.querySelectorAll('.pg-de').forEach(b => { const on = cur != null && b.dataset.g === String(cur); if (on && !b.classList.contains('on')) b.scrollIntoView({block: 'nearest'}); b.classList.toggle('on', on) });
  }
  function jumpGroup(n) {
    if (S.pin) setPin(null);
    const el = S.box.querySelector(`.pg-card[data-g="${n}"]`); if (!el) return;
    el.scrollIntoView({block: 'start'}); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 900);
  }
  // 中栏重画后（路由刷新列表）把目录补回去
  function attachDir(list, project) {
    if (!alive() || S.ctx.project !== project || S.ctx.list !== list) return;
    renderDir();
  }

  // 代表文件优先与概览一致。未指定时沿用交接 / 报告等候选。
  async function loadFiles(st = S, only) {
    const ids = (only || Object.keys(st.M.T)).filter(id => !st.M.T[id].dup && !st.M.T[id].missing);
    await Promise.all(ids.map(async id => {
      try {
        const fs = await st.ctx.api(`/api/files?task=${encodeURIComponent(id)}`);
        const own = fs.filter(f => f.path.includes(`/${id}-`) || f.path.includes(`/${id}/`));
        const pool = own.length ? own : fs;
        const refs = st.ctx.outputPaths?.(st.M.T[id]) || [];
        const primary = refs.map(p => fs.find(f => f.path === p)).find(Boolean);
        const f = primary || pool.find(f => FILE_PREF.test(f.name)) || pool.find(f => /\.(md|html)$/i.test(f.name)) || pool[0];
        st.files[id] = f ? f.name : '暂无文件';
      } catch { st.files[id] = '' }
      if (!st.box.isConnected) return;
      st.box.querySelectorAll(`[data-pg-file="${CSS.escape(id)}"]`).forEach(e => { e.textContent = st.files[id] });
    }));
  }

  // ---------- 高亮与聚焦 ----------
  const keyOf = el => el.dataset.c != null && el.dataset.t == null ? [+el.dataset.c, null] : [null, el.dataset.t];
  const same = (a, b) => !!a && !!b && a[0] === b[0] && a[1] === b[1];
  const groupOf = k => S.M.groups.find(g => k[0] != null ? g.C.includes(k[0]) : g.T.includes(k[1]));
  function apply() {
    const {box, M} = S, k = S.pin || S.hov, root = box.querySelector('.pg');
    let hc, ht;
    if (k) { if (k[0] != null) { hc = new Set([k[0]]); ht = new Set(M.chats[k[0]].tasks) } else { ht = new Set([k[1]]); hc = new Set(M.T[k[1]].chats) } }
    root.classList.toggle('hl', !!k); root.classList.toggle('pin', !!S.pin);
    mark(box, k, hc, ht, S.pin);
    const pg = S.pin && groupOf(S.pin);
    box.querySelectorAll('.pg-card').forEach(el => { const on = !!pg && +el.dataset.g === pg.n; el.classList.toggle('fold', !!pg && !on); el.classList.toggle('on', on) });
    box.querySelectorAll('.pg-strip button').forEach(b => b.classList.toggle('out', !!pg && +b.dataset.g !== pg.n));
    syncDir();
    if (S.pin) {
      const [c, t] = S.pin;
      const hint = box.querySelector('.pg-fx');
      hint.textContent = c != null ? `对话 · ${M.chats[c].tasks.length} 个任务　${chatLabel(M.chats[c])}` : `${t} · ${M.T[t].chats.length} 条对话　${concise(M.T[t].name)}`;
      hint.title = c != null ? `${M.chats[c].title} · ${M.chats[c].ag === 'X' ? 'Codex' : 'Claude'} · ${M.chats[c].date}` : M.T[t].name;
      box.querySelector('.pg-open').textContent = c != null ? '打开对话' : '打开任务';
    }
  }
  function mark(box, k, hc, ht, pin) {
    box.querySelectorAll('.pg-cards :is(li,path,.pg-t,.pg-ch,.pg-dot)').forEach(e => {
      if (!k) { e.classList.remove('hit', 'me'); return }
      const c = e.dataset.c, t = e.dataset.t; let h;
      if (c != null && t != null) h = k[0] != null ? +c === k[0] : t === k[1];
      else h = c != null ? hc.has(+c) : ht.has(t);
      e.classList.toggle('hit', h);
      e.classList.toggle('me', !!pin && (c != null && t == null ? +c === pin[0] : t != null && c == null && t === pin[1]));
    });
  }
  // 改聚焦时让锚点元素停在屏幕原处
  function setPin(k, anchor) {
    // 吸顶的网格列头不随内容移动，改用整张网格做位移补偿的参照
    if (anchor?.matches?.('.pg-ch,.pg-gh')) anchor = anchor.closest('.pg-scroll') || anchor;
    const b = anchor?.getBoundingClientRect().top;
    S.pin = k; S.hov = null; apply();
    if (anchor?.isConnected) S.ctx.scroller.scrollBy({top: anchor.getBoundingClientRect().top - b, behavior: 'instant'});
  }
  const pinAnchor = () => S.box.querySelector('.pg-cards .me') || S.box.querySelector('.pg-card.on');
  function onOver(e) {
    if (S.pin || e.pointerType === 'touch') return;
    const el = e.target.closest('.pg-cards :is(li,.pg-t,.pg-ch)'), k = el ? keyOf(el) : null;
    if (!same(k, S.hov) && (k || S.hov)) { S.hov = k; apply() }
  }
  function onClick(e) {
    const box = S.box;
    const seg = e.target.closest('.pg-seg[data-pg] button');
    if (seg) {
      seg.parentNode.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === seg));
      if (seg.parentNode.dataset.pg === 'sort') { S.sortBy = seg.dataset.v; paint() }
      else { const r = box.querySelector('.pg'); if (seg.dataset.v) r.dataset.ag = seg.dataset.v; else delete r.dataset.ag }
      return;
    }
    if (e.target.closest('.pg-exit')) return setPin(null, pinAnchor());
    if (e.target.closest('.pg-open')) { const [c, t] = S.pin; return c != null ? S.ctx.openConv(S.M.chats[c].id) : S.ctx.openTask(t) }
    const sb = e.target.closest('.pg-strip button');
    if (sb) return jumpGroup(sb.dataset.g);
    const fold = e.target.closest('.pg-card.fold');
    if (fold) return setPin(null, fold);
    const mb = e.target.closest('.pg-seg.mini button');
    if (mb) { const card = mb.closest('.pg-card'), g = S.M.groups[+card.dataset.g]; g.mode = mb.dataset.mode; card.outerHTML = cardHTML(g); apply(); fitGrids(); return }
    const el = e.target.closest('.pg-cards :is(li,.pg-t,.pg-ch)');
    if (el) { const k = keyOf(el); setPin(same(k, S.pin) ? null : k, el) }
  }
  function onKey(e) {
    const el = e.target.closest('.pg-cards :is(li,.pg-t,.pg-ch)');
    if (el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); const k = keyOf(el); setPin(same(k, S.pin) ? null : k, el) }
  }
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !S?.pin || !alive()) return;
    if (e.target.closest?.('textarea,input,select,dialog[open]')) return;
    e.stopPropagation(); setPin(null, pinAnchor());
  }, true);

  // 对话页右侧面板：只画这条对话所在的那一组，并标出它自己。点别的对话或任务直接打开。
  function renderLocal(box, P, convId, ctx) {
    const M = model(P, ctx.tasks || []), ci = M.chats.findIndex(c => c.id === convId);
    if (ci < 0) { box.innerHTML = '<p class="pg-note">这条对话没有提到任务编号，不参与分组。</p>'; return }
    const whole = M.groups.find(g => g.C.includes(ci)), ts = M.chats[ci].tasks.filter(t => M.T[t]);
    const g = M.build([...new Set([ci, ...ts.flatMap(t => M.T[t].chats)])], ts);
    g.n = -1; g.mode = g.x > AUTO ? 'grid' : 'link';
    if (g.C.length === 1) { box.innerHTML = '<p class="pg-note">还没有其他对话碰过这些任务。</p>'; return }
    const st = {box, M, ctx, files: {}, labels: labelRules(P.graphLabels), current: ci};
    const draw = () => {
      const prev = S; S = st;
      try { box.innerHTML = `<div class="pg pg-local"><div class="pg-cards">${cardHTML(g)}</div><button class="pg-more">在项目中查看整组关系<span>${whole.C.length} 对话 · ${whole.T.length} 任务</span></button></div>` }
      finally { S = prev }
      box.querySelectorAll(`.pg-cards :is(li,.pg-ch)[data-c="${ci}"]`).forEach(e => e.classList.add('me'));
      box.querySelectorAll('.pg-sm [data-pg-file]').forEach(e => { if (st.files[e.dataset.pgFile] != null) e.textContent = st.files[e.dataset.pgFile] });
      const me = box.querySelector(`.pg-ch[data-c="${ci}"]`), sc = me?.closest('.pg-scroll');
      if (sc) sc.scrollLeft = me.offsetLeft - sc.clientWidth + me.offsetWidth + 8;
    };
    draw(); loadFiles(st, g.T);
    box.onclick = e => {
      const mb = e.target.closest('.pg-seg.mini button');
      if (mb) { g.mode = mb.dataset.mode; return draw() }
      if (e.target.closest('.pg-more')) return ctx.openProject(convId);
      const el = e.target.closest('.pg-cards :is(li,.pg-t,.pg-ch)'); if (!el) return;
      const [c, t] = keyOf(el);
      if (c != null) { if (c !== ci) ctx.openConv(M.chats[c].id) } else ctx.openTask(t);
    };
  }
  function focusConv(id) {
    if (!alive()) return;
    const ci = S.M.chats.findIndex(c => c.id === id); if (ci < 0) return;
    setPin([ci, null], null);
    S.box.querySelector(`.pg-cards :is(li,.pg-ch)[data-c="${ci}"]`)?.scrollIntoView({block: 'center'});
  }

  // 离开再返回时保留聚焦、排序、来源筛选和每组的连线 / 网格。按编号记录，数据刷新后组序变了也对得上。
  function snapshot() {
    if (!alive()) return null;
    const [c, t] = S.pin || [];
    return {conv: c != null ? S.M.chats[c].id : null, task: t ?? null, sortBy: S.sortBy, ag: S.box.querySelector('.pg').dataset.ag || '', modes: S.M.groups.map(g => [g.hub, g.mode])};
  }
  function restore(v) {
    if (!v || !alive()) return;
    const modes = new Map(v.modes), root = S.box.querySelector('.pg');
    S.M.groups.forEach(g => { if (modes.has(g.hub)) g.mode = modes.get(g.hub) });
    S.sortBy = v.sortBy;
    if (v.ag) root.dataset.ag = v.ag;
    for (const [k, val] of [['sort', v.sortBy], ['ag', v.ag]]) root.querySelectorAll(`.pg-seg[data-pg="${k}"] button`).forEach(b => b.setAttribute('aria-pressed', b.dataset.v === val));
    const ci = v.conv ? S.M.chats.findIndex(c => c.id === v.conv) : -1;
    S.pin = ci >= 0 ? [ci, null] : v.task && S.M.T[v.task] ? [null, v.task] : null;
    if (S.pin && !groupOf(S.pin)) S.pin = null;
    paint();
  }

  window.ProjectGraph = {render, summary, renderLocal, focusConv, attachDir, snapshot, restore};
})();
