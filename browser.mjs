// T114：工作台专用 Chrome，由服务进程托管（服务不在 sandbox-exec 里；Claude/Codex 在里面起不了 Chrome）。
// 独立资料目录 data/chrome-profile，不碰日常 Chrome；经 --remote-debugging-pipe 控制，不开端口；设了 POLYPHONY_PROXY 时走该代理。
// 每轮对话（job）一个标签页；10 分钟没人用就关掉整个浏览器。
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';

const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE=path.join(import.meta.dirname,'data/chrome-profile');
const PROXY=process.env.POLYPHONY_PROXY||'';
const IDLE_MS=10*60_000;

function launchChrome(){
  fs.mkdirSync(PROFILE,{recursive:true,mode:0o700});
  const args=['--headless=new','--remote-debugging-pipe',`--user-data-dir=${PROFILE}`,...(PROXY?[`--proxy-server=${PROXY}`]:[]),
    // 不让这个 Chrome 去自更新 /Applications 里的 Chrome（macOS 会弹「已阻止 node 修改 App」）
    '--disable-background-networking','--disable-component-update',
    '--no-first-run','--no-default-browser-check','--window-size=1280,900','about:blank'];
  // fd 3 写给 Chrome，fd 4 读 Chrome 回复；消息以 \0 分隔
  const proc=spawn(CHROME,args,{stdio:['ignore','ignore','ignore','pipe','pipe']});
  const out=proc.stdio[3],inp=proc.stdio[4];
  let buf='',next=1,dead=false;const pending=new Map(),listeners=new Set();
  inp.on('data',chunk=>{
    buf+=chunk.toString('utf8');let i;
    while((i=buf.indexOf('\0'))>=0){
      const m=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);
      if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}
      else for(const f of listeners)f(m);
    }
  });
  proc.once('exit',()=>{dead=true;for(const p of pending.values())p.reject(Error('Chrome 已退出'));pending.clear()});
  proc.once('error',()=>{dead=true});
  function send(method,params={},sessionId){
    if(dead)return Promise.reject(Error('Chrome 已退出'));
    const id=next++;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('Chrome 无响应：'+method))},30_000);
      pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}});
      out.write(JSON.stringify({id,method,params,...(sessionId&&{sessionId})})+'\0');
    });
  }
  function waitFor(method,sessionId,ms=30_000){
    return new Promise(r=>{
      const f=m=>{if(m.method===method&&m.sessionId===sessionId){listeners.delete(f);clearTimeout(t);r(true)}};
      const t=setTimeout(()=>{listeners.delete(f);r(false)},ms);listeners.add(f);
    });
  }
  return {send,waitFor,proc,get dead(){return dead},close:async()=>{try{await send('Browser.close')}catch{}proc.kill()}};
}

async function openPage(b){
  const {targetId}=await b.send('Target.createTarget',{url:'about:blank'});
  const {sessionId}=await b.send('Target.attachToTarget',{targetId,flatten:true});
  const s=(m,p)=>b.send(m,p,sessionId);
  await s('Page.enable');
  const evaluate=async expr=>{
    const r=await s('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  };
  const center=async sel=>{
    const box=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    if(!box)throw Error('页面上找不到元素：'+sel);
    return box;
  };
  return {
    targetId,
    async goto(url){const loaded=b.waitFor('Page.loadEventFired',sessionId);const r=await s('Page.navigate',{url});if(r.errorText)throw Error('打开失败：'+r.errorText);await loaded;return this.info()},
    info:()=>evaluate('({url:location.href,title:document.title})'),
    // 给模型看的页面文字：正文加可点元素清单（带可直接用的选择器）
    snapshot:()=>evaluate(`(()=>{
      const sel=e=>{if(e.id)return '#'+CSS.escape(e.id);const p=[];for(;e&&e.nodeType===1&&e!==document.body;e=e.parentElement){let i=1,s=e;while((s=s.previousElementSibling))if(s.tagName===e.tagName)i++;p.unshift(e.tagName.toLowerCase()+':nth-of-type('+i+')')}return 'body > '+p.join(' > ')};
      const items=[...document.querySelectorAll('a[href],button,input,textarea,select,[role=button],[onclick]')].filter(e=>e.getClientRects().length).slice(0,150)
        .map(e=>'- '+e.tagName.toLowerCase()+(e.type?'['+e.type+']':'')+' "'+(e.innerText||e.value||e.placeholder||e.getAttribute('aria-label')||e.title||'').trim().slice(0,80)+'" → '+sel(e));
      return 'URL: '+location.href+'\\n标题: '+document.title+'\\n\\n'+document.body.innerText.slice(0,12000)+'\\n\\n可操作元素:\\n'+items.join('\\n');
    })()`),
    async click(sel){const {x,y}=await center(sel);for(const type of ['mousePressed','mouseReleased'])await s('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});await new Promise(r=>setTimeout(r,500));return this.info()},
    async type(sel,text,submit){
      await center(sel);await evaluate(`document.querySelector(${JSON.stringify(sel)}).focus()`);
      await s('Input.insertText',{text});
      if(submit)for(const type of ['keyDown','keyUp'])await s('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
      await new Promise(r=>setTimeout(r,submit?1000:100));return this.info();
    },
    evaluate,
    async screenshot(){return (await s('Page.captureScreenshot',{format:'png'})).data},
    close:()=>b.send('Target.closeTarget',{targetId}).catch(()=>{}),
  };
}

let browser=null,idle=null;
const pages=new Map();
async function ensure(){
  if(!browser||browser.dead){browser=launchChrome();pages.clear();await browser.send('Browser.getVersion')}
  clearTimeout(idle);idle=setTimeout(()=>{closeBrowser()},IDLE_MS);idle.unref?.();
  return browser;
}
export async function closeBrowser(){const b=browser;browser=null;pages.clear();if(b)await b.close()}
export async function closeJobPage(job){const p=pages.get(job);pages.delete(job);if(p)await p.close()}

// 服务端唯一入口：按 job 取标签页并执行一个动作
export async function browserAction(job,{action,url,selector,text,submit,expression}={}){
  const b=await ensure();
  let p=pages.get(job);
  if(!p){p=await openPage(b);pages.set(job,p)}
  switch(action){
    case 'open':
      if(!/^(https?|file):/i.test(String(url||'')))throw Error('只支持 http(s) 或 file 地址');
      return {text:JSON.stringify(await p.goto(url))};
    case 'snapshot':return {text:await p.snapshot()};
    case 'click':return {text:JSON.stringify(await p.click(String(selector)))};
    case 'type':return {text:JSON.stringify(await p.type(String(selector),String(text??''),!!submit))};
    case 'evaluate':return {text:JSON.stringify(await p.evaluate(String(expression)))?.slice(0,20000)??'undefined'};
    case 'screenshot':return {image:await p.screenshot()};
    case 'close':await closeJobPage(job);return {text:'已关闭标签页'};
    default:throw Error('未知动作：'+action);
  }
}
