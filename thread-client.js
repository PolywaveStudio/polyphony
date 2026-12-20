// T094 第 2 期候选。依赖 build-candidate.mjs 中的显式挂载，不修改原生记录。
(() => {
  'use strict';
  const names={claude:'Claude',codex:'Codex'}, pendingStates=['queued','dispatching','running','native_confirmation','unknown'];
  const storage='workbench.thread.pending.v1', attemptStorage='workbench.thread.attempts.v1', known=new Map(), switchBoxes=new Map(), actionBusy=new Set(), agentChoices=new Map(), choiceModels=new Map();
  let timer, generation=0, pending={},attempts={};
  try { pending=JSON.parse(localStorage.getItem(storage)||'{}'); } catch {}
  try { attempts=JSON.parse(localStorage.getItem(attemptStorage)||'{}'); } catch {}
  if(!pending||typeof pending!=='object'||Array.isArray(pending))pending={};
  if(!attempts||typeof attempts!=='object'||Array.isArray(attempts))attempts={};
  for(const id of Object.keys(pending))if(!pending[id]?.key)delete pending[id];
  for(const id of Object.keys(attempts))if(!attempts[id]?.request?.key)delete attempts[id];
  const save=()=>{localStorage.setItem(storage,JSON.stringify(pending));localStorage.setItem(attemptStorage,JSON.stringify(attempts))};
  const active=t=>t?.segments?.[t.active];
  const visible=id=>CURCONV?.id===id&&convOpen(id);
  const sourceOf=(t,index,fallback)=>t.segments.slice(0,index).filter(s=>!['failed','blocked','cancelled'].includes(s.status)).at(-1)?.conv||fallback;
  const get=async url=>{const r=await fetch(url);if(!r.ok)throw Error('读取失败（'+r.status+'）');return r.json()};
  const read=id=>get('/api/thread?id='+encodeURIComponent(id));
  function merge(c,t) {
    const a=active(t);if(!a)return c;
    known.set(c.id,t);
    return {...c,src:a.agent,messages:t.messages||[],_thread:t,status:pendingStates.includes(a.status)?'running':c.status==='running'?'recent':c.status};
  }
  async function prepare(c) {
    // 未切换过的会话也提供 Agent 选择；读取异常时禁止退回旧段发送。
    try { const t=await read(c.id);if(t?.id&&Array.isArray(t.segments)){
      c=merge(c,t);
      const a=active(t);
      const root=t.segments[0]?.conv;
      if(root&&root!==c.id){const first=await get('/api/conv?id='+encodeURIComponent(root));if(first?.id===root)c._threadRoot=root}
      if(a?.conv&&a.conv!==c.id){
        const native=await get('/api/conv?id='+encodeURIComponent(a.conv));
        if(native?.id===a.conv){for(const key of ['missing','liveIn','bg','resume','lastTurn','quotaStop','cwd','path','status','nativeArchived','recentModel','recentEffort'])c[key]=native[key];if(native.updated)c.updated=native.updated}
      }else if(a&&!a.conv&&pendingStates.includes(a.status)){c.missing=false;c.nativeArchived=false;c.recentModel='';c.recentEffort=''}
      c.isArchived=!!(c.localArchived||c.nativeArchived);
      c=merge(c,t);await observe(c,t);return c;
    } } catch {c={...c,_threadError:'暂时无法核对当前对话，已保留草稿。恢复连接后请重新核对。'}}
    return c;
  }
  function picker(c) {
    const choice=agentChoices.get(c.id)||c.src;
    return `<select class="thread-agent" aria-label="接下来由谁回复"><option value="claude" ${choice==='claude'?'selected':''}>Claude</option><option value="codex" ${choice==='codex'?'selected':''}>Codex</option></select>`;
  }
  function messages(c,ts,openTail) {
    const msgs=visibleMessages(c), out=[];let run=[],agent='';
    const flush=()=>{if(!run.length)return;out.push(msgsHtml({...c,src:agent,messages:run,_threadRendering:true},ts,openTail&&agent===c.src));run=[]};
    for(const m of msgs) {
      if(m.agent!==agent){flush();agent=m.agent||c.src;out.push(`<div class="thread-divider">以下由 ${esc(names[agent]||agent)} 接手</div>`)}
      if(m.handoff){flush();out.push(`<details class="thread-handoff"><summary>查看交接内容 · ${esc(names[agent])}</summary><div class="body">${messageHtml(m.text,'user')}</div></details>`)}
      else run.push(m);
    }
    flush();return out.join('');
  }
  function note(f,text) {
    let n=f.querySelector('[data-thread-note]');
    if(!n){n=document.createElement('div');n.dataset.threadNote='';n.className='thread-note';n.setAttribute('role','status');f.append(n)}
    n.textContent=text;return n;
  }
  function sync(c,f) {
    const t=c._thread,a=active(t), busy=liveChats.has(c.id)||pendingStates.includes(a?.status)||c.status==='running',p=pending[c.id];
    const select=f.querySelector('.thread-agent');select.disabled=busy||!!p||!!c._threadError;
    const send=f.querySelector('.send');if(send.dataset.mode!=='stop'){send.dataset.sendLabel='发送给 '+names[select.value];send.dataset.sendTitle=send.dataset.sendLabel;send.setAttribute('aria-label',send.dataset.sendLabel);send.title=send.dataset.sendTitle}
    const switching=select.value!==c.src;
    const msg=c._threadError|| (p?'切换结果待核对，消息与请求编号已保留。':busy?'当前一轮结束后可以切换 Agent。':switching?`发送后将交给 ${names[select.value]} 接着做。`:'');
    const n=note(f,msg);n.hidden=!msg;
    if(p){const b=document.createElement('button');b.type='button';b.className='btn';b.dataset.threadCheck='';b.textContent='核对切换状态';b.disabled=actionBusy.has(c.id);n.append(' ',b)}
    if(c._threadError){const b=document.createElement('button');b.type='button';b.className='btn';b.dataset.threadRefresh='';b.textContent='重新核对对话';n.append(' ',b)}
    if(!liveChats.has(c.id)){const b=f.querySelector('.send');b.disabled=!!p||!!c._threadError||pendingStates.includes(a?.status)}
    recovery(c,f);
  }
  function mount(c) {
    const f=chatForm();if(!f)return;
    const choice=f.querySelector('.thread-agent')?.value;
    if(choice&&choice!==c.src){f.querySelector('.model-select').innerHTML=modelOptions(choice,choiceModels.get(c.id+':'+choice)||'');f.text.placeholder=`继续和 ${names[choice]} 对话；⌘Enter 发送`}
    const savedDraft=attempts[c.id]?.draft;
    if(typeof savedDraft==='string'&&!f.text.value){f.text.value=savedDraft;saveDraft(f);fitInput(f.text)}
    f.dataset.threadView=c.id;sync(c,f);
    if(c._thread){
      let d=reader.querySelector('[data-thread-originals]');
      if(!d){d=document.createElement('details');d.dataset.threadOriginals='';d.innerHTML='<summary>各段原始对话</summary>';reader.querySelector('.more-menu .pop')?.append(d)}
      const ids=[...new Set(c._thread.segments.map(s=>s.conv).filter(Boolean))];
      const list=document.createElement('div');list.innerHTML=ids.map(id=>`<button type="button" class="btn" data-thread-native="${esc(id)}">${esc(names[id.split(':')[0]])} · ${esc(id.split(':')[1].slice(0,8))}</button>`).join('');d?.append(list);
    }
  }
  function target(id){return active(known.get(id))?.conv||id}
  // BUG-086：只有对话页才跳到根对话；搜索、列表里的预览留在原地，不清空搜索。
  function redirect(c,id){if(route.kind==='c'&&c._threadRoot&&c._threadRoot!==id&&sel===id){location.replace(hashOf('c',c._threadRoot));return true}return false}
  function nativeCurrent(c){
    if(c?._threadError)return null;
    if(!c?._thread)return c;
    const a=active(c._thread);if(!a?.conv)return null;
    return {...c,id:a.conv,src:a.agent,messages:c.messages.filter(m=>m.conv===a.conv)};
  }
  function restoreMessage(c,f,p){
    if(typeof p?.text!=='string')return false;
    if(f.text.value.trim()&&f.text.value.trim()!==p.text.trim())return false;
    if(f.attachments?.length)return false;
    f.text.value=p.text;f.attachments=(p.attachments||[]).map(a=>({...a}));renderAttachments(f,false);if(attempts[c.id]){attempts[c.id].draft=p.text;try{save()}catch{}}saveDraft(f);fitInput(f.text);return true;
  }
  async function observe(c,t){
    const last=t.segments.at(-1);if(!last?.key)return;
    const stored=attempts[c.id];
    // 只跟踪最新一轮；旧轮次的迟到读数不覆盖新请求。
    if(stored&&stored.request.key!==last.key)return;
    const source=sourceOf(t,t.segments.length-1,c.id);
    const rows=await get('/api/handoffs?id='+encodeURIComponent(source));
    const r=rows.find?.(r=>r.key===last.key);if(!r)return;
    if(attempts[c.id]&&attempts[c.id].request.key!==last.key)return;
    const value={request:stored?.request||{key:last.key,agent:last.agent,conv:source},state:r.status,error:r.error||r.waitReason||'',target:r.target||last.conv||'',retryable:r.retryable===true,...(typeof stored?.draft==='string'?{draft:stored.draft}:{})};
    if(JSON.stringify(value)!==JSON.stringify(attempts[c.id])){attempts[c.id]=value;try{save()}catch{}}
  }
  function recovery(c,f){
    const entry=attempts[c.id],p=pending[c.id],state=p?'unknown':entry?.state;
    const shown=['unknown','blocked','failed','cancelled','queued','native_confirmation','rejected'].includes(state);
    let card=chatRoot().querySelector('[data-thread-recovery]');if(!shown){card?.remove();return}
    if(!card){card=document.createElement('aside');card.dataset.threadRecovery='';card.className='thread-recovery';card.setAttribute('role','status');f.before(card)}
    const request=p||entry?.request,agent=names[request?.agent]||'接手 Agent',busy=actionBusy.has(c.id),canFork=c._thread?.segments.some(s=>s.conv&&s.agent===request?.agent&&!['failed','blocked','cancelled'].includes(s.status));
    const labels={unknown:['切换结果待核对','还不能确定这条消息是否已送达。先核对记录，不会自动重发。'],blocked:['目标会话被占用','这轮未开始。关闭原客户端中的占用后，可以重试。'+(canFork?'也可以从旧会话另开分叉继续。':'')],failed:['这轮切换未完成','可能已经执行了部分工作。请先查看接手记录，再决定如何继续。'],cancelled:['切换已取消','没有再次派发。原消息仍保留，可以恢复为草稿。'],queued:['正在等待安全切换','这轮尚未开始，可能正在等待来源或目标会话空闲。'],native_confirmation:['正在等待确认','请先核对接手状态，避免重复发送。'],rejected:['切换未开始','已保留原消息，请根据提示处理后再次发送。']};
    const [title,description]=labels[state];
    const button=(action,label)=>`<button type="button" class="btn" data-thread-action="${action}" ${busy?'disabled':''}>${label}</button>`;
    let actions='';
    if(state==='unknown'||state==='native_confirmation')actions+=button('check','核对切换状态');
    if(state==='queued')actions+=button('cancel','取消等待并保留消息');
    if(state==='blocked'&&entry?.retryable){actions+=button('retry','重试原会话');if(canFork&&typeof request.text==='string')actions+=button('fork',`另开 ${agent} 分叉并发送`)}
    if(entry?.target)actions+=`<button type="button" class="btn" data-thread-native="${esc(entry.target)}">查看接手记录</button>`;
    if(typeof request?.text==='string')actions+=button('restore','恢复原消息为草稿');
    const html=`<strong>${esc(title)}</strong><p>${esc(description)}</p>${entry?.error?`<p class="thread-recovery-detail">${esc(entry.error)}</p>`:''}${entry?.checkNote?`<p>${esc(entry.checkNote)}</p>`:''}<div class="thread-recovery-actions">${actions}</div>${typeof request?.text==='string'?`<details><summary>原消息 · ${esc(agent)}</summary><pre>${esc(request.text)}</pre></details>`:''}`;
    if(card.innerHTML!==html){const open=!!card.querySelector('details')?.open;card.innerHTML=html;const d=card.querySelector('details');if(d)d.open=open}
  }
  async function check(c,f) {
    const p=pending[c.id]||attempts[c.id]?.request;if(!p||actionBusy.has(c.id))return;
    actionBusy.add(c.id);sync(c,f);note(f,'正在核对…');
    try {
      const t=await read(c.id),s=t.segments?.find(s=>s.key===p.key);
      if(!s){attempts[c.id]={...(attempts[c.id]||{request:p,state:'unknown'}),checkNote:'尚未找到这次切换。结果仍未知，请保留草稿；不会自动重发。'};save();return}
      attempts[c.id]={...attempts[c.id],request:p,state:s.status||'unknown',target:s.conv||''};
      c=merge(c,t);await observe(c,t);
      delete pending[c.id];save();
      agentChoices.delete(c.id);
      if(!['blocked','failed','cancelled'].includes(s.status)&&f.text.value.trim()===p.text?.trim()) {f.text.value='';f.attachments=[];renderAttachments(f,false);drafts.delete(c.id);delete attempts[c.id].draft;save()}
      if(visible(c.id))await reopenConv(c.id);
    }catch{attempts[c.id]={...(attempts[c.id]||{request:p,state:'unknown'}),checkNote:'仍未连上工作台，保留草稿，不会自动重发。'};try{save()}catch{}}
    finally{actionBusy.delete(c.id);const current=chatForm();if(visible(c.id)&&current)sync(CURCONV,current)}
  }
  async function sendAttempt(c,f,p){
    if(actionBusy.has(c.id))return;
    actionBusy.add(c.id);pending[c.id]=p;attempts[c.id]={request:p,state:'submitting',...(f.text.value.trim()!==p.text&&f.text.value?{draft:f.text.value}:{})};
    try{save()}catch{delete pending[c.id];actionBusy.delete(c.id);note(f,'无法保存切换请求编号，尚未发送。请检查浏览器存储。');return}
    sync(c,f);note(f,`正在交给 ${names[p.agent]}…`);
    try{
      const r=await fetch('/api/thread/switch',{method:'POST',headers:{'X-Workbench':'1','Content-Type':'application/json'},body:JSON.stringify(p)}),t=await r.json();
        if(!r.ok||t.error){if(r.status>=500)throw Error('结果未知');delete pending[c.id];attempts[c.id]={...attempts[c.id],request:p,state:'rejected',error:t.error||'切换未开始，已保留消息。'};save();sync(c,f);note(f,t.error||'切换未开始，已保留消息。');return}
      if(!t.id||!t.segments?.some(s=>s.key===p.key))throw Error('未确认切换记录');
      attempts[c.id]={...attempts[c.id],request:p,state:t.segments.find(s=>s.key===p.key).status};delete pending[c.id];save();
      agentChoices.delete(c.id);
      if(f.text.value.trim()===p.text){f.text.value='';f.attachments=[];renderAttachments(f,false);drafts.delete(c.id)}
      if(visible(c.id)&&f.isConnected)await reopenConv(c.id);
    }catch{attempts[c.id]={...attempts[c.id],request:p,state:'unknown'};try{save()}catch{};if(f.isConnected)sync(c,f)}
    finally{actionBusy.delete(c.id);const current=chatForm();if(visible(c.id)&&current)sync(CURCONV,current)}
  }
  async function submit(f) {
    const c=CURCONV;if(!c||f.dataset.chat!==c.id)return false;
    const choice=f.querySelector('.thread-agent');if(!choice)return false;
    if(c._threadError||pending[c.id]||attempts[c.id]?.state==='unknown'||active(c._thread)?.status==='unknown'||actionBusy.has(c.id)){sync(c,f);return true}
    if(choice.value===c.src){if(attempts[c.id]?.draft!==undefined){delete attempts[c.id].draft;try{save()}catch{}}return false}
    if(f.classList.contains('busy')||liveChats.has(c.id)||c.status==='running'||pendingStates.includes(active(c._thread)?.status)){note(f,'当前一轮尚未结束，请结束后再切换。');return true}
    if(f._override){note(f,'请先取消改写，再切换 Agent。');return true}
    if(f.uploading){note(f,'附件正在上传，请完成后再发送。');return true}
    const text=f.text.value.trim();if(!text&&!f.attachments?.length)return true;
    const key=crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
    const p={key,conv:target(c.id),agent:choice.value,text,attachments:(f.attachments||[]).map(a=>({path:a.path,name:a.name})),model:f.elements.model?.value||''};
    await sendAttempt(c,f,p);
    return true;
  }
  function start(c) {
    generation++;clearTimeout(timer);if(!c._thread)return false;
    const token=generation;
    const tick=async()=>{
      if(token!==generation||CURCONV?.id!==c.id||!convOpen(c.id))return;
      try {
        if(!liveChats.has(c.id)||switchBoxes.has(c.id)){
          const t=await read(c.id);if(token!==generation||CURCONV?.id!==c.id)return;
          if(t.id){const prev=JSON.stringify(c.messages),old=active(c._thread),next=active(t);Object.assign(c,merge(c,t));
            await observe(c,t);
            if(await pollSwitch(c,t,token)) { if(token===generation)timer=setTimeout(tick,1000);return; }
            if(old?.conv!==next?.conv||old?.agent!==next?.agent){await reopenConv(c.id);return}
            const running=pendingStates.includes(next?.status);
            if(prev!==JSON.stringify(c.messages)||LIVE.running!==running)renderLive(c,{running},0);
            LIVE.running=running;mountStatus(c);
          }
        }
      }catch{const f=chatForm();if(f)note(f,'暂时连不上工作台，正在保留当前内容。')}
      if(token===generation)timer=setTimeout(tick,2000);
    };
    LIVE={...LIVE,id:c.id,n:c.messages.length,running:pendingStates.includes(active(c._thread)?.status)};
    timer=setTimeout(tick,1000);return true;
  }
  function pause(){generation++;clearTimeout(timer)}
  addEventListener('pagehide',pause);
  addEventListener('pageshow',e=>{if(e.persisted&&CURCONV&&visible(CURCONV.id))void startLive(CURCONV)});
  function clearSwitchBox(id,box){
    if(!box)return;box._done=true;finishProgress(box);box.querySelector('.streaming')?._sm?.finish();
    switchBoxes.delete(id);if(liveChats.get(id)===box)liveChats.delete(id);
    const f=chatForm();if(f?._liveBox===box)delete f._liveBox;box.remove();
  }
  async function pollSwitch(c,t,token) {
    const a=active(t);let existing=switchBoxes.get(c.id);
    if(existing&&existing._switchKey!==a?.key){clearSwitchBox(c.id,existing);existing=null}
    if(!existing&&(!a?.key||!pendingStates.includes(a.status)))return false;
    const segmentIndex=existing?t.segments.findIndex(s=>s.key===existing._switchKey):t.active;
    const source=sourceOf(t,segmentIndex,c.id);
    const records=await get('/api/handoffs?id='+encodeURIComponent(source)),r=records.find?.(r=>r.key===(existing?._switchKey||a.key));
    if(!r?.job)return false;
    if(existing&&existing._job!==r.job){clearSwitchBox(c.id,existing);existing=null}
    let box=existing;
    if(!box){
      box=document.createElement('div');box._switchKey=r.key;box._job=r.job;box._from=0;box.dataset.localTurn='1';box.dataset.conversation=c.id;
      box.innerHTML=`<section class="msg user"><div class="body">${messageHtml((r.summary||'').split('用户这次的消息：\n').at(-1),'user')}</div></section><section class="msg progress ${a.agent}"><details class="proc live" data-live-process open><summary class="livehead"><span data-live-phase>${esc(names[a.agent])} 正在处理</span></summary><div data-live class="body"></div></details><div data-approvals></div></section>`;
      switchBoxes.set(c.id,box);liveChats.set(c.id,box);
    }
    const f=chatForm();if(!box.isConnected&&f)f.before(box);if(f)f._liveBox=box;
    const job=await get('/api/chat/job?job='+encodeURIComponent(r.job)+'&from='+box._from);
    if(token!==generation||CURCONV?.id!==c.id)return true;
    for(const ev of job.events||[]){
      renderApprovalEvent(box,ev);
      if(ev.type==='delta')streamDelta(box,ev.text);
      else if(ev.type==='progress'||ev.type==='tool')liveProgress(box,ev);
      else if(EVENT_TEXT(ev))box.querySelector('[data-live]').insertAdjacentHTML('beforeend',`<p class="note">${esc(EVENT_TEXT(ev))}</p>`);
    }
    box._from=job.next||box._from;if(f)syncSend(f);
    if(job.done){
      // 等 handoff 状态与原始记录同步后由时间线接管，避免把审批块提前丢掉。
      if(!pendingStates.includes(r.status)){clearSwitchBox(c.id,box);await reopenConv(c.id)}
      else {box._done=true;switchBoxes.set(c.id,box);liveChats.set(c.id,box)}
    }
    return true;
  }
  function mountStatus(c){const f=chatForm();if(f&&f.dataset.chat===c.id)sync(c,f)}
  document.addEventListener('input',e=>{
    const f=e.target.closest?.('form[data-chat]'),id=f?.dataset.chat;
    if(!id||e.target!==f.text||!attempts[id])return;
    attempts[id].draft=f.text.value;try{save()}catch{}
  });
  async function recover(action,c,f){
    const entry=attempts[c.id],p=entry?.request||pending[c.id];if(!p)return;
    if(action==='check')return check(c,f);
    if(action==='restore'){note(f,restoreMessage(c,f,p)?'原消息已恢复到输入框；尚未发送。':'输入框已有新草稿，未覆盖。原消息可在上方详情中查看。');return}
    if(actionBusy.has(c.id))return;
    if(action==='fork'){
      if(entry.state!=='blocked'||!entry.retryable||typeof p.text!=='string')return;
      const key=crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
      return sendAttempt(c,f,{...p,key,conv:target(c.id),newSession:true});
    }
    if(!((action==='retry'&&entry.state==='blocked'&&entry.retryable)||(action==='cancel'&&entry.state==='queued')))return;
    actionBusy.add(c.id);sync(c,f);
    try{
      const url='/api/handoffs/'+(action==='retry'?'retry':'cancel')+'?key='+encodeURIComponent(p.key);
      const res=await fetch(url,{method:'POST',headers:{'X-Workbench':'1','Content-Type':'application/json'},body:'{}'}),r=await res.json();
      if(!res.ok||r.error)throw Error(r.error||'未确认操作结果');
      attempts[c.id]={...entry,state:r.status,error:r.error||'',retryable:r.retryable===true};save();
      if(action==='retry'&&typeof p.text==='string'&&f.text.value.trim()===p.text.trim()){f.text.value='';f.attachments=[];renderAttachments(f,false);drafts.delete(c.id);delete attempts[c.id].draft;save()}
      if(action==='cancel')restoreMessage(c,f,p);
      if(visible(c.id))await reopenConv(c.id);
    }catch{attempts[c.id]={...entry,state:'unknown',checkNote:'操作结果尚未确认，请先核对状态。'};pending[c.id]=p;try{save()}catch{}}
    finally{actionBusy.delete(c.id);const current=chatForm();if(visible(c.id)&&current)sync(CURCONV,current)}
  }
  document.addEventListener('change',e=>{
    if(e.target.matches('form[data-chat] .model-select')){const f=e.target.form,agent=f.querySelector('.thread-agent')?.value;if(agent)choiceModels.set(f.dataset.chat+':'+agent,e.target.value);return}
    if(!e.target.matches('.thread-agent'))return;
    const f=e.target.form,c=CURCONV;if(!c)return;
    agentChoices.set(c.id,e.target.value);
    f.querySelector('.model-select').innerHTML=modelOptions(e.target.value,choiceModels.get(c.id+':'+e.target.value)||'',e.target.value===c.src?c.id:'');sync(c,f);
    f.text.placeholder=`继续和 ${names[e.target.value]} 对话；⌘Enter 发送`;
    const b=f.querySelector('.send');b.setAttribute('aria-label','发送给 '+names[e.target.value]);b.title='发送给 '+names[e.target.value];
  });
  document.addEventListener('click',async e=>{
    if(e.target.closest('[data-thread-refresh]')){if(CURCONV&&visible(CURCONV.id))void reopenConv(CURCONV.id);return}
    if(e.target.closest('[data-thread-check]')){const f=e.target.closest('form');void check(CURCONV,f)}
    const action=e.target.closest('[data-thread-action]');if(action){const f=chatForm();if(f&&CURCONV)void recover(action.dataset.threadAction,CURCONV,f);return}
    const b=e.target.closest('[data-thread-native]');if(!b)return;
    try{const c=await get('/api/conv?id='+encodeURIComponent(b.dataset.threadNative));if(c.error)throw Error(c.error);
      const d=document.createElement('dialog');d.className='thread-original-dialog';d.innerHTML=`<h2>${esc(names[c.src])} 原始对话</h2><div class="msgs">${msgsHtml({...c,_threadRendering:true},[],false)}</div><form method="dialog"><button class="btn">关闭</button></form>`;document.body.append(d);d.addEventListener('close',()=>d.remove());d.showModal();
    }catch(err){toast('读取原始对话失败：'+err.message)}
  },true);
  // 额度中断入口选中另一家，保留草稿，用户仍须明确点击发送。
  document.addEventListener('click',e=>{
    if(!e.target.closest('[data-quota-open]'))return;
    const f=chatForm(),s=f?.querySelector('.thread-agent');if(!s)return;
    e.preventDefault();e.stopImmediatePropagation();s.value=CURCONV.src==='claude'?'codex':'claude';s.dispatchEvent(new Event('change',{bubbles:true}));
    if(!f.text.value.trim()){f.text.value='先核对已有成果，接着完成额度中断前尚未完成的工作。';saveDraft(f)}f.text.focus();
  },true);
  const style=document.createElement('style');style.textContent=`.thread-divider{margin:24px 0 14px;border-top:1px solid var(--rule2);padding-top:14px;font-size:12px;color:var(--muted)}.thread-handoff{margin:12px 0;border:1px solid var(--rule2);border-radius:10px;padding:10px 12px}.thread-handoff summary{font-size:12px;cursor:pointer;color:var(--muted)}.thread-handoff .body{margin-top:12px}.thread-note{font-size:12px;color:var(--muted);padding-top:8px;line-height:1.6}.thread-note[hidden]{display:none}[data-thread-originals]{padding:8px 12px}[data-thread-originals] summary{cursor:pointer;font-size:12px}.thread-recovery{margin:16px 0;padding:16px;border:1px solid var(--rule2);border-radius:12px;background:var(--raise);font-size:13px;line-height:1.65}.thread-recovery p{margin:6px 0;color:var(--muted)}.thread-recovery-actions{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.thread-recovery pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}.thread-recovery details{margin-top:10px}.thread-recovery summary{cursor:pointer;font-size:12px}.thread-recovery-detail{overflow-wrap:anywhere}`;document.head.append(style);
  window.WorkbenchThreads={prepare,picker,messages,mount,target,submit,start,pause,redirect,nativeCurrent};
})();
