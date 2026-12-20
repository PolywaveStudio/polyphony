/* 正式对话接力：T045交互，T046持久交接与真实桥接。 */
(()=>{
const style=document.createElement('style');style.textContent=`
.relay-dialog{color:var(--ink);background:var(--raise);border:1px solid var(--line2);border-radius:18px;width:min(560px,calc(100vw - 24px));padding:0;box-shadow:0 24px 100px #0003;max-height:calc(100dvh - 32px)}
.relay-dialog::backdrop{background:#0005;backdrop-filter:blur(3px)}
.relay-dialog header,.relay-dialog footer{padding:20px 24px;display:flex;align-items:center;justify-content:space-between;gap:12px}.relay-dialog header{border-bottom:1px solid var(--line)}.relay-dialog h2{font-size:19px;margin:0}.relay-dialog p{color:var(--sub);line-height:1.7;margin:8px 0}.relay-body{padding:20px 24px;overflow:auto}.relay-dialog label{display:block;font-size:13px;font-weight:600;margin-bottom:9px}.relay-options{display:grid;grid-template-columns:1fr 1fr;gap:10px}.relay-option{text-align:left;border:1px solid var(--line2);border-radius:10px;padding:13px;background:var(--bg);color:var(--ink);cursor:pointer}.relay-option[aria-pressed=true]{border:2px solid var(--codex);padding:12px;background:var(--hover)}.relay-option small{display:block;margin-top:5px;color:var(--sub)}.relay-dialog textarea{box-sizing:border-box;width:100%;min-height:132px;resize:vertical;background:var(--bg);color:var(--ink);border:1px solid var(--line2);border-radius:10px;padding:12px;font:14px/1.6 var(--sans)}.relay-dialog details{font-size:13px;color:var(--sub);margin-top:14px}.relay-dialog footer{border-top:1px solid var(--line);background:var(--panel)}.relay-primary{background:var(--ink)!important;color:var(--bg)!important;border-color:var(--ink)!important}.relay-section{margin-top:22px}.relay-note{font-size:12px!important}.relay-banner{max-width:760px;margin:18px auto;padding:15px 18px;border:1px solid var(--line2);border-radius:12px;background:var(--panel);font-size:14px;line-height:1.6}.relay-banner b{display:block}.relay-banner p{margin:5px 0;color:var(--sub)}.relay-banner button{margin:9px 7px 0 0}.relay-stamp{margin:28px 0;display:flex;align-items:center;gap:12px;color:var(--sub);font-size:12px}.relay-stamp:before,.relay-stamp:after{content:'';height:1px;background:var(--line2);flex:1}.relay-demo{font-size:11px;border:1px solid var(--line2);border-radius:4px;padding:2px 5px;color:var(--sub)}
@media(max-width:600px){.relay-dialog header,.relay-dialog footer,.relay-body{padding:16px}.relay-dialog footer{flex-wrap:wrap}.relay-dialog footer .relay-primary{margin-left:auto}.relay-banner{margin:12px}.relay-dialog{max-height:calc(100dvh - 20px)}}`;
style.textContent+=`
/* BUG-058：只有排队/运行状态有活动指示，不使用虚假的完成进度。 */
.relay-activity{display:inline-block;width:12px;height:12px;margin-right:7px;vertical-align:-1px;border:1.5px solid var(--rule2);border-top-color:var(--accent);border-radius:50%;animation:relay-active 1s cubic-bezier(.2,.6,.4,1) infinite}
@keyframes relay-active{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.relay-activity{animation:none;border-color:var(--accent)}}`;
document.head.append(style);
const dialog=document.createElement('dialog');dialog.className='relay-dialog';dialog.setAttribute('aria-labelledby','relay-title');document.body.append(dialog);
let source='Claude',target='Codex',snapshot='',convId='',rows=[],selected=null,step=1,query='',busy=false,fail=false;
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const current=()=>typeof CURCONV!=='undefined'&&CURCONV&&(document.body.dataset.mode==='conv'||inDock())?(window.WorkbenchThreads?.nativeCurrent(CURCONV)??(CURCONV._thread||CURCONV._threadError?null:CURCONV)):null;
const normalizeRows=rows=>Array.isArray(rows)?rows.flatMap(c=>c.thread?(c.thread.activeConv?[{...c,id:c.thread.activeConv,src:c.thread.activeAgent||c.src}]:[]):[c]):[];
const title=c=>String(c?.title||'未命名对话').replace(/^#\s*/,'');
let origin=null,previous=null,active=null,attachedTask='',quotaAt='';
const tasks=()=>typeof TASKS==='undefined'?[]:TASKS;
function linkedTask(c) {
 const ids=[...new Set((c.tags||[]).filter(id=>/^T\d+$/.test(id)))];
 const id=c.assigned||(ids.length===1?ids[0]:'');
 return id?(tasks().find(t=>t.id===id)||{id}):null;
}
function taskChoices() {
 const ids=new Set([origin?.assigned,...(origin?.tags||[])]);
 return tasks().filter(t=>t.context&&(ids.has(t.id)||(origin?.project&&t.project===origin.project)));
}
async function addTaskBrief(id, field) {
 if(!id||!field||field.dataset.loadingBrief)return;
 field.dataset.loadingBrief='1';
 try {
  const response=await fetch('/api/resume?task='+encodeURIComponent(id));
  const brief=await response.json();
  if(!response.ok||!brief.context||!brief.prompt)throw Error('暂时读不到任务简报，可重试或手动补充。');
  if(!dialog.open||!field.isConnected)return;
  const value=brief.prompt+'\n\n'+field.value;
  if(new TextEncoder().encode(value).length>24000)throw Error('交接内容超过 24 KB，请精简后再添加。');
  attachedTask=id;
  field.value=value;
  field.dispatchEvent(new Event('input',{bubbles:true}));
  dialog.querySelector('#relay-task')?.closest('.relay-task-row')?.remove();
 } finally { delete field.dataset.loadingBrief; }
}
const extra=document.createElement('style');extra.textContent=`.relay-dialog{width:min(620px,calc(100vw - 24px));overflow:hidden}.relay-dialog[open]{display:flex;flex-direction:column}.relay-body{min-height:0;flex:1}.relay-dialog header,.relay-dialog footer{flex-shrink:0}.relay-options{margin-bottom:16px}.relay-search{box-sizing:border-box;width:100%;padding:11px 12px;border:1px solid var(--line2);border-radius:9px;background:var(--bg);color:var(--ink);font:14px var(--sans)}.relay-list{display:flex;flex-direction:column;gap:5px;max-height:260px;overflow:auto;margin-top:10px}.relay-row{background:transparent;border:1px solid transparent;border-radius:8px;color:var(--ink);padding:11px;text-align:left;cursor:pointer;display:flex;gap:10px;align-items:start}.relay-row:hover{background:var(--hover)}.relay-row[aria-pressed=true]{background:var(--hover);border-color:var(--codex)}.relay-row:disabled{opacity:.55;cursor:default}.relay-row strong{font-size:14px;display:block;font-weight:500;line-height:1.5;overflow-wrap:anywhere}.relay-row small{color:var(--sub);font-size:12px;display:block;margin-top:4px}.relay-row .relay-mark{color:var(--codex);width:16px;flex-shrink:0}.relay-transfer{padding:12px 14px;background:var(--panel);border-radius:10px;border:1px solid var(--line);font-size:13px;line-height:1.7;overflow-wrap:anywhere}.relay-transfer span{color:var(--sub);display:block;font-size:12px}.relay-transfer b{font-weight:500}.relay-dialog .relay-step{font-size:11px;color:var(--faint);margin-bottom:6px}.relay-preview{margin-top:12px;padding:11px 13px;background:var(--panel);border-radius:8px;font-size:12px;line-height:1.7;color:var(--sub)}.relay-checks{border-top:1px solid var(--line);padding-top:12px;margin-top:16px}.relay-checks label{font-weight:400}.relay-banner{box-sizing:border-box;width:min(760px,calc(100% - 32px))}.relay-dialog footer button:disabled{opacity:.4;cursor:default}.relay-invalid{color:var(--err);font-size:12px}.relay-origin{font-size:12px;color:var(--sub);padding:10px 0}`;document.head.append(extra);
const other=()=>target==='Claude'?'Codex':'Claude';
// T092：同一 Agent 的新对话可直接分叉来源，带完整上下文开始（借鉴 Happy 的兼容切换）；跨 Agent 或已有对话只带交接消息
// 服务端未重启前没有分叉能力：先探测同批上线的 /api/history，有才显示选项，避免勾了却没分叉
let fork=true,forkReady=false;const canFork=()=>forkReady&&!!selected?.new&&target===source;
const destName=()=>selected?.new?`新建 ${target} 对话`:title(selected);
function head(name){return `<header><div><div class="relay-step">${step===1?'1 选择接手对话':'2 确认交接内容'}</div><h2 id="relay-title">${name}</h2></div><button class="btn" data-r="close" aria-label="关闭">✕</button></header>`;}
// T066：交接默认不贴对话内容，只给来源记录位置，接手方按需读取。T092：查阅方式（分页、搜索）由服务端写在交接末尾
const sourceRef=c=>{const u=String(c.id).split(':').pop();return `来源对话：${c.id}（接手方可按需分页或按关键词查阅）\n本机原始记录：${c.src==='codex'?`~/.codex/{sessions/*/*/*,archived_sessions}/rollout-*${u}.jsonl*`:`~/.claude/projects/*/${u}.jsonl`}`};
const excerptMessages=c=>(c.messages||[]).filter(m=>['user','assistant'].includes(m.role)&&typeof m.text==='string'&&m.text.trim()).slice(-4);
const excerpt=c=>'最近对话摘录：\n'+excerptMessages(c).map(m=>`${m.role==='user'?'用户':'Agent'}：${m.text.slice(0,1600)}`).join('\n\n');
async function open(interruptedAt=''){const c=current();if(!c||dialog.open)return;if(pendingRelays[c.id]){renderSubmission();toast('这条对话的接力正在提交或等待核对，请不要重复发送');return;}origin=c;quotaAt=interruptedAt;attachedTask='';fork=true;if(!forkReady)fetch('/api/history?limit=1&id='+encodeURIComponent(c.id)).then(r=>{forkReady=r.ok;if(forkReady&&dialog.open&&step===2&&!dialog.querySelector('#relay-summary[readonly]'))show();}).catch(()=>{});convId=c.id;source=c.src==='codex'?'Codex':'Claude';target=source==='Claude'?'Codex':'Claude';selected=null;query='';step=1;busy=false;fail=false;const task=linkedTask(c);snapshot=`任务：${task?`${task.id}${task.name?' '+task.name:''}（详见 TASKS.md）`:`继续完成「${title(c)}」。`}\n下一步：${quotaAt?'先核对来源对话末尾与已有成果，接着做额度中断前尚未完成的工作。':'（写这次要它做什么）'}\n\n${sourceRef(c)}`;requestKey=crypto.randomUUID();show();dialog.showModal();try{const r=await fetch('/api/convs?fold=1');if(!r.ok)throw Error();rows=normalizeRows(await r.json());if(dialog.open&&step===1)list();}catch{rows=[];if(dialog.open&&step===1){list();dialog.querySelector('#relay-results').insertAdjacentHTML('afterbegin','<p class="relay-invalid">暂时读不到已有对话。可重试，或选择新建对话。</p><button class="btn" data-r="reload">重新读取</button>');}}}
function show(readOnly=false){if(step===1){dialog.innerHTML=head('把任务交给哪条对话？')+`<div class="relay-body"><p class="relay-note">可以接到另一个 Agent，也可以接到同一 Agent 的其他对话。</p><div class="relay-options">${['Claude','Codex'].map(a=>`<button class="relay-option" data-target="${a}" aria-pressed="${target===a}"><strong>${a}</strong><small>${a===source?'当前 Agent · 可选择其他对话':'跨 Agent 接力'}</small></button>`).join('')}</div><label for="relay-search">接手对话</label><input id="relay-search" class="relay-search" type="search" placeholder="搜索对话名称或项目" value="${escape(query)}"><div id="relay-results"></div><p class="relay-note">当前对话不能作为自己的接手目标。接力内容会作为新消息追加，接手对话已有历史保留。</p></div><footer><button class="btn" data-r="close">取消</button><button class="btn relay-primary" data-r="next" ${selected?'':'disabled'}>下一步：检查交接内容 →</button></footer>`;list();return;}
 const choices=readOnly||attachedTask?[]:taskChoices(), taskId=linkedTask(origin)?.id;
 dialog.innerHTML=head(readOnly?'查看交接内容':'确认这次接力')+`<div class="relay-body"><div class="relay-transfer"><span>从 ${escape(source)} 的对话</span><b>${escape(title(origin))}</b><span style="margin-top:9px">↓ 交给 ${escape(target)} ${selected?.new?'· 新建对话':''}${(readOnly?selected?.fork:canFork()&&fork)?' · 带完整上下文':''}</span><b>${escape(destName())}</b></div><div class="relay-section"><label for="relay-summary">交接消息${readOnly?'':' · 可编辑'}</label><textarea id="relay-summary" ${readOnly?'readonly':''}>${escape(snapshot)}</textarea>${readOnly?'':`<p class="relay-note">默认只带任务、下一步和来源记录位置。</p>${canFork()?`<div class="relay-checks"><label><input type="checkbox" id="relay-fork" ${fork?'checked':''}> 带上这条对话的完整上下文（分叉）</label><p class="relay-note">新对话从来源对话分叉，像在原对话里接着做；来源对话不受影响。不勾选则只带上面的交接消息。</p></div>`:''}${choices.length?`<div class="relay-task-row"><label for="relay-task">附上任务简报（可选）</label><select id="relay-task" class="btn"><option value="">选择任务</option>${choices.map(t=>`<option value="${escape(t.id)}" ${t.id===taskId?'selected':''}>${escape(t.id+' '+t.name)}</option>`).join('')}</select> <button type="button" class="btn" data-r="add-brief">添加</button></div>`:''}${!snapshot.includes('最近对话摘录：')&&excerptMessages(origin).length?'<button type="button" class="linkbtn" data-r="add-excerpt">附上最近 4 段对话</button>':''}`}</div>${readOnly?'':`<div class="relay-preview"><b>接手后会发生什么</b><br>${canFork()&&fork?'新对话复制来源的完整上下文，再收到交接消息；':'交接消息追加到目标对话，其已有上下文保留；'}本任务记录接力关系。确认会启动目标 Agent 继续处理，成功后可打开接手对话；来源保留交接入口。</div>${origin?.project&&selected?.project&&origin.project!==selected.project?'<p class="relay-invalid">目标属于其他项目。接手前需要核对工作目录与文件访问权限，来源项目归属不变。</p>':''}<details><summary>上下文与权限</summary><p>${canFork()&&fork?'新对话带上来源历史，不继承待批准操作。':'只发送上方消息，不会把两条历史直接混合，也不会继承待批准操作；接手方需要细节时按需查阅来源对话。'}目标需核对自己的工作目录与权限；目标正在运行时应等其空闲。</p></details><p class="relay-note">确认后会调用目标 Agent，消耗其订阅额度。原输入草稿不会发送或清除。新建对话由工作台直接创建并发出交接。</p>`}</div><footer>${readOnly?'<button class="btn" data-r="close">关闭</button>':'<button class="btn" data-r="prev">← 更换对话</button><button class="btn relay-primary" data-r="confirm">确认接力 →</button>'}</footer>`;}
function list(){const holder=dialog.querySelector('#relay-results');if(!holder)return;const q=query.trim().toLowerCase();const candidates=rows.filter(c=>(!origin?._thread||c.thread?.threadId!==origin._thread.id)&&c.src===target.toLowerCase()&&(!q||(title(c)+' '+(c.project||'')).toLowerCase().includes(q))).sort((a,b)=>(b.project===origin?.project)-(a.project===origin?.project)||String(b.updated||'').localeCompare(String(a.updated||'')));holder.innerHTML=`<div class="relay-list"><button class="relay-row" data-new-target aria-pressed="${!!selected?.new}"><span class="relay-mark">＋</span><span><strong>新建 ${target} 对话</strong><small>在 ${escape(origin?.project||'来源项目')} 中接着做</small></span></button>${candidates.map(c=>`<button class="relay-row" data-session="${escape(c.id)}" aria-pressed="${selected?.id===c.id}" ${c.id===convId?'disabled':''}><span class="relay-mark">${selected?.id===c.id?'●':'○'}</span><span><strong>${escape(title(c))}</strong><small>${escape(c.project||'未归属项目')} · ${c.id===convId?'当前对话':c.status==='running'?'正在执行 · 需等待':c.status==='waiting'?'有待处理事项':'已有对话'}</small></span></button>`).join('')}${!candidates.length?'<p class="relay-note">没有匹配的已有对话。可清空搜索或新建对话。</p>':''}</div>`;const next=dialog.querySelector('[data-r=next]');if(next)next.disabled=!selected;}
let requestKey='',submitting=false,record=null,lastId='',refreshing=false;
// BUG-036：在HTTP返回前显示并保留请求编号；网络结果未知时只核对，不自动重发。
const PENDING_KEY='workbench.handoff.pending.v1';let pendingRelays={};
try{const saved=JSON.parse(localStorage.getItem(PENDING_KEY)||'{}');if(saved&&typeof saved==='object'&&!Array.isArray(saved))for(const [id,r] of Object.entries(saved))if(r&&typeof r.key==='string')pendingRelays[id]={...r,state:'unknown'}}catch{}
function savePending(){try{localStorage.setItem(PENDING_KEY,JSON.stringify(pendingRelays))}catch{}}
function clearPending(id,key){if(pendingRelays[id]?.key===key){delete pendingRelays[id];savePending()}renderSubmission()}
function renderSubmission(){
 const c=current(),p=c&&pendingRelays[c.id];let el=chatRoot().querySelector('.relay-submission');
 if(!p){el?.remove();return}
 if(!el){el=document.createElement('aside');el.className='relay-banner relay-submission';el.setAttribute('role','status');(document.querySelector('.col>[data-bottom-dock]')?.appendChild(el))||(document.querySelector('.col>.composer')||document.querySelector('.col>.lockline')||document.querySelector('.col>.convmeta'))?.before(el)}
 const html=`<b>${p.state==='submitting'?'正在提交接力…':'接力结果待核对'}</b><p>${p.state==='submitting'?'正在保存交接并启动接手方，请勿重复提交。':'未确认服务端是否收到交接，已保留请求编号，不会自动重发。'}</p><button class="btn" data-r="check-submission">核对接力状态</button>`;
 if(el.innerHTML!==html)el.innerHTML=html;
}

const post=async(url,body)=>{const r=await fetch(url,{method:'POST',headers:{'X-Workbench':'1','Content-Type':'application/json'},body:JSON.stringify(body||{})});const v=await r.json();if(!r.ok||v.error)throw Error(v.error||'请求未完成');return v;};
const labels={queued:'等待安全交接',dispatching:'正在交接',running:'接手 Agent 正在处理',completed:'接力已完成',blocked:'接力被客户端占用阻止',failed:'接力未完成',unknown:'需要核对目标对话',cancelled:'接力已取消',native_confirmation:'待 VS Code 确认发送',native_received:'客户端已收到交接'};
const DISMISS_KEY='workbench.handoff.dismissed.v1';
let dismissed={};try{const saved=JSON.parse(localStorage.getItem(DISMISS_KEY)||'{}');if(saved&&typeof saved==='object'&&!Array.isArray(saved))dismissed=saved;}catch{}
const dismissId=r=>JSON.stringify([current()?.id,r.key]);
const noticeVersion=r=>JSON.stringify([r.status,r.error||'',r.waitReason||'',r.job||'',r.target||'',r.finishedAt||'']);
function saveDismissed(){try{const entries=Object.entries(dismissed);localStorage.setItem(DISMISS_KEY,JSON.stringify(Object.fromEntries(entries.slice(-200))));}catch{}}
let receiptId='',receipts=[];
const quotaStatus=r=>({queued:'排队中 · 尚未开始',dispatching:'正在交给接手方',running:r.startedAt?'接手方已开始处理':'正在启动接手方',completed:r.hasReply?'接手方已回复':'本轮已结束，未记录到文字回复',failed:'接手未完成',blocked:'未开始 · 对话被占用',cancelled:'已取消',unknown:'接手状态待核对'})[r.status]||labels[r.status]||r.status;
function deliverablesHtml(r){
 if(r?.status!=='completed'||!Array.isArray(r.files))return '';
 if(!r.files.length)return '<p class="note">本轮没有可打开的本机交付物。</p>';
 return `<div class="relay-files"><b>本轮交付物 · 待验收</b><ul>${r.files.map(f=>`<li><button class="btn" type="button" data-act="open" data-how="${/\.(?:html|svg)$/i.test(f.path)?'finder':'default'}" data-path="${escape(f.path)}" title="${escape(f.path)}">${escape(f.name)}</button></li>`).join('')}</ul></div>`;
}
const activity=r=>['queued','dispatching','running'].includes(r?.status)?'<span class="relay-activity" aria-hidden="true"></span>':'';
function quotaCard(){
 const c=current();if(!c)return;
 const list=receiptId===c.id?receipts:[];
 const stop=c.quotaStop, out=list.filter(r=>r.source===c.id&&r.quotaAt).at(-1);
 const r=stop?list.filter(r=>r.source===c.id&&r.quotaAt===stop.at).at(-1):out;
 const at=stop?.at||r?.quotaAt;
 let box=chatRoot().querySelector('.quota-relay');
 if(!at){box?.remove();return;}
 const anchor=[...chatRoot().querySelectorAll('[data-quota-message]')].reverse().find(el=>el.dataset.quotaMessage===at)||[...chatRoot().querySelectorAll('[data-local-quota]')].at(-1);
 const fallback=chatRoot().querySelector('.col>.convmeta');if(!anchor&&!fallback)return;
 if(!box){box=document.createElement('aside');box.className='quota-relay relay-banner';box.setAttribute('aria-label','额度中断接力');}
 if(anchor){if(anchor.nextElementSibling!==box)anchor.after(box);}else if(fallback.previousElementSibling!==box)fallback.before(box);
 const agent=c.src==='claude'?'Claude':'Codex';
 const reset=stop?.resetAt?new Date(stop.resetAt):null;
 const when=reset?(+reset>Date.now()?`预计 ${reset.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})} 恢复${stop.approximate?'（约）':''}`:'原提示的恢复时间已过，当前额度以客户端为准'):'客户端未提供可确认的恢复时间';
 const target=r?.target&&['running','completed','failed','unknown'].includes(r.status)?`#/c/${encodeURIComponent(r.target)}${r.status==='completed'&&r.hasReply?'?relay='+encodeURIComponent(r.key):''}`:'';
 const markup=`<b>${escape(agent)} 因额度中断</b>${stop?`<p>${escape(when)}</p>`:''}${r?`<p><strong>${escape(r.agent==='claude'?'Claude':'Codex')} · ${escape(r.targetTitle)}</strong> — ${activity(r)}${escape(quotaStatus(r))}</p>${r.error?`<p>${escape(r.error)}</p>`:''}${target?`<a class="btn" href="${escape(target)}">${r.status==='completed'&&r.hasReply?'查看接手回复':'核对接手对话'} →</a>`:''}${['queued','native_confirmation'].includes(r.status)?`<button class="btn" type="button" data-r="cancel" data-quota-key="${escape(r.key)}">取消接力</button>`:''}`:''}${stop&&!c.missing&&(!r||['failed','blocked','cancelled'].includes(r.status))?`<button class="btn" type="button" data-quota-open="${escape(at)}">交给另一个 Agent →</button>`:''}`;
 const content=markup+deliverablesHtml(r);
 if(box._markup!==content){box._markup=content;box.innerHTML=content;}
}
function banner(r){
 const c=current();if(!c||![r.source,r.target].includes(c.id))return;
 if(r.quotaAt&&r.source===c.id){document.querySelector('.relay-banner:not(.quota-relay):not(.relay-submission)')?.remove();document.querySelector('.relay-restore')?.remove();return;}
 if(dismissed[dismissId(r)]===noticeVersion(r)){
  document.querySelector('.relay-banner:not(.quota-relay):not(.relay-submission)')?.remove();
  if(!document.querySelector('.relay-restore')){const el=document.createElement('button');el.className='relay-restore';el.type='button';el.dataset.r='restore';el.textContent='接力提示已关闭，重新查看';const meta=document.querySelector('.col>.convmeta');if(meta){el.classList.add('inline');meta.append(el);}else (document.querySelector('.col>.composer')||document.querySelector('.col>.lockline'))?.before(el);}return;
 }
 document.querySelector('.relay-restore')?.remove();
 let box=document.querySelector('.relay-banner:not(.quota-relay):not(.relay-submission)');if(!box){box=document.createElement('section');box.className='relay-banner';box.setAttribute('aria-live','polite');(document.querySelector('.col>[data-bottom-dock]')?.appendChild(box))||(document.querySelector('.col>.composer')||document.querySelector('.col>.lockline')||document.querySelector('.col>.convmeta'))?.before(box);}
 const markup=`<button class="btn relay-close" type="button" data-r="hide" aria-label="关闭接力提示" title="关闭提示，不会取消接力">×</button><b>${activity(r)}${escape(labels[r.status]||r.status)}</b><p>${escape(r.targetTitle)} · ${r.agent==='codex'?'Codex':'Claude'}</p>${r.error||r.waitReason?`<p>${escape(r.error||r.waitReason)}</p>`:''}<button class="btn" data-r="view" data-key="${escape(r.key)}">查看交接内容</button>${r.target&&['running','completed','native_received','failed','unknown'].includes(r.status)?`<button class="btn" data-r="goto" data-key="${escape(r.key)}">打开接手对话 →</button>`:''}${r.source!==c.id?`<button class="btn" data-r="return" data-key="${escape(r.key)}">返回来源对话</button><button class="btn" data-r="back" data-key="${escape(r.key)}">交回来源对话</button>`:''}${['queued','native_confirmation'].includes(r.status)?`<button class="btn" data-r="cancel" data-key="${escape(r.key)}">取消接力</button>`:''}${r.retryable?`<button class="btn" data-r="retry" data-key="${escape(r.key)}">关闭占用客户端后重试</button>`:''}${r.status==='native_confirmation'?`<button class="btn" data-r="native" data-key="${escape(r.key)}">在 VS Code 新建并预填</button><p class="relay-note">需你在客户端确认发送。发出后等待索引识别新对话（通常不超过3分钟），会自动关联；不要再次发送同一交接。</p>`:''}`;
 if(box.innerHTML!==markup)box.innerHTML=markup;
}
async function refresh(){if(refreshing||document.hidden)return;const c=current();if(!c)return;refreshing=true;try{const r=await fetch('/api/handoffs?id='+encodeURIComponent(c.id)).then(r=>r.json()).then(rows=>Array.isArray(rows)?rows.filter(r=>!r.thread):rows);if(!Array.isArray(r)||current()?.id!==c.id)return;receiptId=c.id;receipts=r;const pending=pendingRelays[c.id],found=pending&&r.find(x=>x.key===pending.key);if(found)clearPending(c.id,found.key);const latest=found||r.at(-1);record=latest||null;if(latest)banner(latest);renderSubmission();quotaCard();}catch{}finally{refreshing=false;}}
function showConfirmation(){step=2;show();}
function errorMessage(message){let el=dialog.querySelector('.relay-invalid[data-error]');if(!el){el=document.createElement('p');el.className='relay-invalid';el.dataset.error='';el.setAttribute('role','alert');dialog.querySelector('.relay-body')?.append(el);}el.textContent=message;}
document.addEventListener('change',e=>{if(e.target.id==='relay-fork'){fork=e.target.checked;requestKey=crypto.randomUUID();show();}});
document.addEventListener('input',e=>{if(e.target.id==='relay-search'){query=e.target.value;list();}if(e.target.id==='relay-summary'){snapshot=e.target.value;requestKey=crypto.randomUUID();}});
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;
 if(b.hasAttribute('data-relay-open')){open();return;}
 if(b.hasAttribute('data-quota-open')){open(b.dataset.quotaOpen);return;}
 if(b.dataset.target){target=b.dataset.target;selected=null;query='';requestKey=crypto.randomUUID();show();return;}
 if(b.hasAttribute('data-new-target')){selected={new:true,project:origin?.project};requestKey=crypto.randomUUID();list();return;}
 if(b.dataset.session){selected=rows.find(c=>c.id===b.dataset.session);requestKey=crypto.randomUUID();list();return;}
 const a=b.dataset.r;if(!a)return;if(a==='check-submission'){await refresh();if(pendingRelays[current()?.id])toast('尚未查到这次接力，已保留请求编号，请稍后再次核对');return;}if(a==='close'){dialog.close();return;}
 if(a==='reload'){try{rows=normalizeRows(await(await fetch('/api/convs?fold=1')).json());list();}catch{errorMessage('读取失败，请稍后重试');}return;}
 if(a==='add-excerpt'){const f=dialog.querySelector('#relay-summary');if(!f||f.readOnly||!origin)return;const value=f.value.trimEnd()+'\n\n'+excerpt(origin);if(new TextEncoder().encode(value).length>24000){errorMessage('交接内容超过 24 KB，请精简后再添加。');return;}f.value=value;f.dispatchEvent(new Event('input',{bubbles:true}));b.remove();return;}
 if(a==='add-brief'){
  const id=dialog.querySelector('#relay-task')?.value;
  if(!id){errorMessage('请选择任务');return;}
  b.disabled=true;
  try{await addTaskBrief(id,dialog.querySelector('#relay-summary'));}catch(err){errorMessage(err.message);}finally{b.disabled=false;}
  return;
 }
 if(a==='next'&&selected){showConfirmation();return;}if(a==='prev'){step=1;show();return;}
 if(a==='confirm'){
  if(submitting)return;const field=dialog.querySelector('#relay-summary');if(field.dataset.loadingBrief){errorMessage('正在读取任务简报，请稍等。');return;}snapshot=field.value;if(!snapshot.trim()){errorMessage('请填写交接消息');return;}
  submitting=true;const sourceId=origin.id,key=requestKey;
  pendingRelays[sourceId]={key,state:'submitting'};savePending();renderSubmission();
  dialog.querySelectorAll('button,input,textarea,select').forEach(el=>el.disabled=true);b.textContent='正在提交接力…';
  const status=document.createElement('p');status.className='relay-note';status.setAttribute('role','status');status.textContent='正在保存交接并启动接手方，请勿重复提交。';dialog.querySelector('.relay-body').append(status);
  try{record=await post('/api/handoffs',{key,source:sourceId,target:selected.new?'':selected.id,agent:target.toLowerCase(),summary:snapshot,...(quotaAt?{quotaAt}:{}),...(canFork()&&fork?{fork:true}:{})});clearPending(sourceId,key);dialog.close();if(current()?.id===record.source){if(receiptId!==record.source){receiptId=record.source;receipts=[];}receipts=[...receipts.filter(r=>r.key!==record.key),record];banner(record);quotaCard();}await refresh();}
  catch(err){if(/相关对话已有未完成的接力|来源对话不存在|目标对话不存在或Agent不符|不能交接给当前对话自己|请选择目标Agent|缺少有效的交接请求编号|交接内容为空或超过|交接记录已达上限|只有交给同一 Agent 的新对话才能带完整上下文/.test(err.message)){clearPending(sourceId,key);dialog.querySelectorAll('button,input,textarea,select').forEach(el=>el.disabled=false);b.textContent='确认接力 →';status.remove();errorMessage(err.message);return;}if(pendingRelays[sourceId]?.key===key){pendingRelays[sourceId].state='unknown';savePending()}dialog.close();renderSubmission();toast('接力结果尚未确认，请核对状态；不会自动重发');}
  finally{submitting=false;}return;
 }
 if(!record)return;
 if(a==='hide'){dismissed[dismissId(record)]=noticeVersion(record);saveDismissed();banner(record);document.querySelector('.relay-restore')?.focus();return;}
 if(a==='restore'){delete dismissed[dismissId(record)];saveDismissed();banner(record);document.querySelector('.relay-close')?.focus();return;}
 if(a==='goto'){if(record.target)location.hash='#/c/'+encodeURIComponent(record.target);return;}
 if(a==='return'){location.hash='#/c/'+encodeURIComponent(record.source);return;}
 if(a==='back'){const id=record.source;await open();target=id.split(':')[0]==='codex'?'Codex':'Claude';selected=rows.find(c=>c.id===id);if(selected)showConfirmation();return;}
 if(a==='view'){step=2;origin={id:record.source,title:record.sourceTitle,project:record.project};source=record.source.startsWith('codex:')?'Codex':'Claude';target=record.agent==='codex'?'Codex':'Claude';selected={id:record.target,title:record.targetTitle,fork:!!record.fork};snapshot=record.summary;show(true);dialog.showModal();return;}
 if(a==='retry'){try{record=await post('/api/handoffs/retry?key='+encodeURIComponent(record.key));banner(record);}catch(err){toast(err.message);}return;}
 if(a==='cancel'){try{const updated=await post('/api/handoffs/cancel?key='+encodeURIComponent(b.dataset.quotaKey||record.key));receipts=receipts.map(r=>r.key===updated.key?updated:r);if(record.key===updated.key){record=updated;banner(record);}quotaCard();}catch(err){toast(err.message);}return;}
 if(a==='native'){try{await post('/api/handoffs/native?key='+encodeURIComponent(record.key));toast('已请求在 VS Code 预填；请核对后确认发送');}catch(err){toast(err.message);}}
});
const css=document.createElement('style');css.textContent='.relay-banner{position:relative;padding-right:48px}.relay-banner .relay-close{position:absolute;top:10px;right:10px;width:28px;height:28px;margin:0;padding:0;display:grid;place-items:center;font-size:18px}.relay-restore{align-self:flex-start;margin:6px 0 12px;color:var(--muted);font-size:12px;background:transparent;border:0;padding:4px 0;text-align:left}.relay-restore:hover{color:var(--ink);text-decoration:underline}.relay-restore.inline{margin:0 0 0 6px;padding:0;font:inherit;color:var(--faint);text-decoration:underline;text-underline-offset:2px;cursor:pointer}.relay-restore.inline::before{content:"· ";text-decoration:none;display:inline-block;margin-right:4px}'+':root{--line:var(--rule);--line2:var(--rule2);--bg:var(--paper);--sub:var(--muted);--err:var(--danger)}.relay-who{display:inline-flex;align-items:center;gap:6px;padding:0 8px;height:26px;border:1px solid var(--rule2);border-radius:7px;color:var(--muted);font-size:12px}';document.head.append(css);
function decorate(){const c=current();if(!c)return;renderSubmission();const bar=document.querySelector('.reader .head.bar');if(bar&&!bar.querySelector('[data-relay-open]'))bar.querySelector('.more-menu')?.insertAdjacentHTML('beforebegin','<button class="btn" data-relay-open>接力 ⇄</button>');const who=document.querySelector('.col form[data-chat] .ctools .who');if(who&&!who.closest('button')){const b=document.createElement('button');b.type='button';b.className='relay-who';b.dataset.relayOpen='';b.innerHTML=who.innerHTML+' ⇄';who.replaceWith(b);}quotaCard();if(lastId!==c.id){lastId=c.id;refresh();}}
document.addEventListener('workbench:quota',quotaCard);
const fileStyle=document.createElement('style');fileStyle.textContent='.relay-files{margin-top:12px;padding-top:10px;border-top:1px solid var(--line)}.relay-files ul{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 0;padding:0;list-style:none}.relay-files li{min-width:0;max-width:100%}.relay-files li button{max-width:100%;margin:0;white-space:normal;text-align:left;overflow-wrap:anywhere}';document.head.append(fileStyle);
const pageChanges=new MutationObserver(decorate);for(const id of ['reader','panel'])pageChanges.observe(document.getElementById(id),{childList:true,subtree:true});setInterval(refresh,3000);decorate();
})();
