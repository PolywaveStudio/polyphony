/* 本机产物：仅由受限接口读取；HTML 永远在无同源权限的沙箱中运行。 */
(()=>{
 const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const decode=s=>s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,'&');
 const url=(p,action='raw')=>action==='html'?'/api/artifacts/at/'+(p.startsWith('/')?'abs':'ws')+'/'+p.replace(/^\/+/,'').split('/').map(encodeURIComponent).join('/'):'/api/artifacts/'+action+'?path='+encodeURIComponent(p);
 const ext=p=>(p.match(/\.([a-z0-9]{1,5})$/i)?.[1]||'file').toUpperCase();
 const local=p=>/^(?:\/|项目\/)/.test(p)&&!p.startsWith('//')&&!/[\r\n\0]/.test(p);
 const kind=p=>/\.(png|jpe?g|webp|gif|svg)$/i.test(p)?'image':/\.html?$/i.test(p)?'html':/\.pdf$/i.test(p)?'pdf':'text';
 const filePath=p=>local(p)&&/\.(?:md|txt|json|csv|ya?ml|html?|pdf|png|jpe?g|webp|gif|svg|docx?|xlsx?|pptx?)$/i.test(p);
 const marker=/\uE200visualize\uE202(\{[^\n]*?\})\uE201/g;
 function resolveReference(p,cwd=''){
  if(p.startsWith('项目/')&&cwd.includes('/项目/'))return cwd.slice(0,cwd.indexOf('/项目/'))+'/'+p;
  if(local(p))return p;
  if(!cwd?.startsWith('/')||/[\r\n\0]/.test(p)||/^[a-z][a-z\d+.-]*:/i.test(p)||p.startsWith('//')||p.split('/').includes('..'))return '';
  const project=cwd.match(/^(.*\/项目\/)([^/]+)/);
  if(project&&p.startsWith(project[2]+'/'))return project[1]+p;
  return cwd.replace(/\/$/,'')+'/'+p.replace(/^\.\//,'');
 }
 function normalize(text,cwd='',project=''){
  let s=String(text||'').replace(marker,(all,json)=>{try{const p=JSON.parse(json).path;return local(p)?`[交互预览](<${p}>)`:'（预览路径不可用）'}catch{return '（预览记录无法读取）'}});
  let dirs=[...new Set([...s.matchAll(/`([^`\n]+\/)`/g)].map(m=>resolveReference(m[1],cwd)).filter(local))];
  // "同目录有 `a.png`": with no explicit directory, the unique parent of file paths in this reply qualifies bare names.
  if(!dirs.length)dirs=[...new Set([...s.matchAll(/`([^`\n]+\/[^`\n\/]+)`/g)].map(m=>resolveReference(m[1],cwd)).filter(p=>filePath(p)).map(p=>p.slice(0,p.lastIndexOf('/')+1)))];
  // Only an explicit, unique directory in this same reply can qualify a bare filename.
  if(dirs.length===1&&!dirs[0].split('/').includes('..'))s=s.replace(/`([^`\n]+)`/g,(all,name)=>!name.includes('/')&&filePath(dirs[0]+name)?`[${name}](<${dirs[0]+name}>)`:all);
  if(cwd)s=s.replace(/(!?\[[^\]]*\])\((?:<([^>]+)>|([^\s)]+))\)/g,(all,label,a,b)=>{const resolved=resolveReference(a||b,cwd);return resolved&&filePath(resolved)?`${label}(<${resolved}>)`:all});
  // 项目对话可能在共享工作区运行。同名入口没有目录时不要推测其位于工作区根目录。
  const shared=project&&cwd&&!('/'+cwd+'/').includes('/项目/'+project+'/');
  if(cwd)s=s.replace(/`([^`\n]+)`/g,(all,p)=>{if(shared&&/^(HANDOFF[.]md|index[.]html?)$/i.test(p))return all;const resolved=resolveReference(p,cwd);return resolved&&filePath(resolved)?`[${p}](<${resolved}>)`:all});
  return s;
 }

 // 自动卡片只请求内嵌预览支持的文件。显式链接仍由正文和原有打开操作处理。
 function extract(text,cwd='',project=''){
  const out=[],seen=new Set(),shared=project&&cwd&&!('/'+cwd+'/').includes('/项目/'+project+'/');
  const add=(p,label)=>{
   p=resolveReference(p,cwd);
   if(!local(p)||seen.has(p)||(/^\/(?:private\/)?tmp\//.test(p)&&!(cwd&&p.startsWith(cwd+'/')))||!/\.(?:html?|png|jpe?g|webp|gif|svg|pdf|css|m?js|md|txt|jsonl?|csv|ya?ml)$/i.test(p))return;
   const name=p.split('/').pop();
   // 共享目录中，未指定目录的文件名不等于工作区根目录下的文件。
   if(shared&&p===cwd.replace(/\/$/,'')+'/'+name&&!String(text).includes('/'+name)&&!['TASKS.md','AGENTS.md','CLAUDE.md'].includes(name))return;
   seen.add(p);out.push({path:p,name,label:label||name,kind:kind(p)});
  };
  const s=normalize(text,cwd,project).replace(/```[\s\S]*?```/g,'');
  for(const m of s.matchAll(/!?\[([^\]]*)\]\((?:<([^>]+)>|([^\s)]+))\)/g))add(m[2]||m[3],m[1]);
  for(const m of s.matchAll(/`([^`\n]+)`/g))if(filePath(m[1]))add(m[1]);
  for(const m of String(text||'').matchAll(/```[^\n]*\n([^\n]+)\n```/g))if(filePath(m[1].trim()))add(m[1].trim());return out;
 }
 // 行内代码和链接必须一次匹配完：对已生成的 <a> 再做替换，会匹配到属性里的内容并拆开引号，注入事件属性。
 function links(t){return t.replace(/`([^`\n]+)`|(!?)\[([^\]]+)\]\((?:&lt;([\s\S]*?)&gt;|([^\s)]+))\)/g,(all,raw,img,label,a,b)=>{const p=decode(raw||a||b||'');if(raw)return filePath(p)?`<a href="${esc(url(p,'meta'))}" data-artifact-open="${esc(p)}"><code>${raw}</code></a>`:all;if(local(p))return `<a href="${esc(url(p,'meta'))}" data-artifact-open="${esc(p)}">${label}</a>`;if(/^https?:\/\//.test(p))return `<a href="${esc(p)}" target="_blank" rel="noopener noreferrer">${label}</a>`;return all})}
 // BUG-087：卡片统一规范。图片与网页用同一 16:10 预览区；其他文件是紧凑一行，左侧标扩展名；⋯ 固定在右下角。
 function cards(items,{compact=false}={}){return `<div class="artifact-grid${compact?' compact':''}">${items.map(a=>{const media=a.kind==='image'||a.kind==='html';return `<article class="artifact-card ${media?'is-media':'is-file'}"><button type="button" data-artifact-open="${esc(a.path)}" title="${esc(a.path)}" class="artifact-open">${a.kind==='image'?`<span class="artifact-media"><img loading="lazy" src="${esc(url(a.path))}" alt="${esc(a.label)}"></span>`:a.kind==='html'?`<span class="artifact-media artifact-window"><iframe loading="lazy" sandbox="allow-scripts" tabindex="-1" src="${esc(url(a.path,'html'))}" title="${esc(a.label)}缩略预览"></iframe></span>`:`<span class="artifact-ext" aria-hidden="true">${esc(ext(a.path))}</span>`}<span class="artifact-caption"><b>${esc(a.label)}</b><small>${esc(a.name)} · ${a.kind==='html'?'交互预览':a.kind==='image'?'查看图片':'查看文件'}</small></span></button><button type="button" class="artifact-more" data-artifact-menu="${esc(a.path)}" aria-label="文件操作" aria-haspopup="menu">⋯</button></article>`}).join('')}</div>`}
 function recent(messages,cwd='',limit=8,project=''){const all=[],seen=new Set();for(const m of [...(messages||[])].reverse()){if(m.role!=='assistant')continue;for(const a of extract(m.text,cwd,project)){if(!seen.has(a.path)){all.push(a);seen.add(a.path)}}if(all.length>=limit)break}return all.slice(0,limit)}
 function indexed(messages,files){
  const out=[],seen=new Set();
  for(const m of [...(messages||[])].reverse()){if(m.role!=='assistant')continue;
   for(const hit of String(m.text||'').matchAll(/`([^`\n]+)`/g)){const ref=hit[1].replace(/^\.\//,'');if(!ref.includes('/')||local(ref)||ref.split('/').includes('..')||!filePath('/'+ref))continue;
    const matches=files.filter(f=>f.path?.endsWith('/'+ref));if(matches.length!==1||seen.has(matches[0].path))continue;const p=matches[0].path;seen.add(p);out.push({path:p,name:p.split('/').pop(),label:p.split('/').pop(),kind:kind(p)});
   }
  }return out.slice(0,16);
 }
 let menu,menuOrigin;
 function closeMenu(){menu?.remove();menu=null}
 function showMenu(p,origin,x,y){
  closeMenu();menuOrigin=origin;menu=document.createElement('div');menu.className='artifact-menu';menu.setAttribute('role','menu');
  menu.innerHTML=`<button role="menuitem" data-file-action="preview">在本页预览</button><a role="menuitem" href="${esc(url(p,kind(p)==='html'?'html':'raw'))}" target="_blank" rel="noopener">在浏览器新标签打开</a><button role="menuitem" data-file-action="finder">在访达中显示</button><button role="menuitem" data-file-action="copy">复制文件路径</button><span role="status"></span>`;
  document.body.append(menu);menu.style.left=Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))+'px';menu.querySelector('[role=menuitem]').focus();
  menu.addEventListener('click',async e=>{const item=e.target.closest('[role=menuitem]');if(!item)return;const action=item.dataset.fileAction;
   if(!action){closeMenu();return}if(action==='preview'){closeMenu();return open(p)}
   const host=menu;item.disabled=true;
   try{if(action==='copy')await navigator.clipboard.writeText(p);else{const r=await fetch('/api/open?how=finder&path='+encodeURIComponent(p),{method:'POST',headers:{'X-Workbench':'1'}});const data=await r.json();if(!r.ok||data.error)throw Error(data.error||'无法定位文件')}
    closeMenu();menuOrigin?.focus();
   }catch(e){host.querySelector('[role=status]').textContent=e.message||'操作未完成';item.disabled=false}
  });
  menu.addEventListener('keydown',e=>{if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;e.preventDefault();const items=[...menu.querySelectorAll('[role=menuitem]')],i=items.indexOf(document.activeElement);items[e.key==='Home'?0:e.key==='End'?items.length-1:(i+(e.key==='ArrowDown'?1:-1)+items.length)%items.length].focus()});
 }
 document.addEventListener('contextmenu',e=>{const a=e.target.closest('[data-artifact-open]');if(!a)return;e.preventDefault();showMenu(a.dataset.artifactOpen,a,e.clientX,e.clientY)});
 document.addEventListener('pointerdown',e=>{if(menu&&!menu.contains(e.target))closeMenu()});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&menu){e.preventDefault();e.stopPropagation();closeMenu();menuOrigin?.focus()}},true);
 document.addEventListener('click',e=>{const b=e.target.closest('[data-artifact-menu]');if(!b)return;const box=b.getBoundingClientRect();showMenu(b.dataset.artifactMenu,b,box.left,box.bottom)});

 const menuStyle=document.createElement('style');menuStyle.textContent='.artifact-card{position:relative}.artifact-more{position:absolute;right:6px;bottom:6px;border:1px solid var(--border);border-radius:6px;background:var(--panel,#fff);color:inherit;cursor:pointer;padding:2px 8px}.artifact-caption{padding-right:44px!important}.artifact-menu{position:fixed;z-index:10000;width:230px;max-width:calc(100vw - 16px);padding:6px;background:var(--panel,#fff);color:var(--ink,#222);border:1px solid var(--border,#ddd);border-radius:10px;box-shadow:0 8px 30px #0002}.artifact-menu [role=menuitem]{display:block;box-sizing:border-box;width:100%;padding:9px 12px;border:0;background:none;color:inherit;text-decoration:none;text-align:left;font:inherit;cursor:pointer;border-radius:6px}.artifact-menu [role=menuitem]:is(:hover,:focus-visible){background:var(--hover,#eee);outline:none}.artifact-menu [role=status]{display:block;font-size:12px;padding:0 8px;overflow-wrap:anywhere}';document.head.append(menuStyle);
 let dialog,serial=0;
 async function open(p){if(!dialog){dialog=document.createElement('dialog');dialog.className='artifact-dialog';document.body.append(dialog);dialog.addEventListener('click',e=>{if(e.target===dialog||e.target.closest('[data-artifact-close]'))dialog.close()});dialog.addEventListener('close',()=>{serial++;dialog.replaceChildren()})}const turn=++serial;dialog.innerHTML='<header><b>产物预览</b><button type="button" data-artifact-close aria-label="关闭预览">×</button></header><div class="artifact-content">正在读取…</div>';if(!dialog.open)dialog.showModal();
  const body=dialog.querySelector('.artifact-content');try{const response=await fetch(url(p,'meta'));const m=await response.json();if(!response.ok||m.error)throw Error(m.error||'文件无法读取');if(turn!==serial)return;dialog.querySelector('header b').textContent=m.name;
   if(m.kind==='image')body.innerHTML=`<img src="${esc(url(p))}" alt="${esc(m.name)}">`;
   else if(m.kind==='html')body.innerHTML=`<iframe sandbox="allow-scripts" src="${esc(url(p,'html'))}" title="${esc(m.name)}"></iframe>`;
   else if(m.kind==='pdf')body.innerHTML=`<p>此文件可在浏览器中查看。</p><a href="${esc(url(p))}" target="_blank" rel="noopener">打开 PDF</a>`;
   else{if(m.size>400000)throw Error('文件较大，请在本机打开');const r=await fetch(url(p));if(!r.ok)throw Error('读取文件失败');const text=await r.text();if(turn!==serial)return;const pre=document.createElement('pre');pre.textContent=text;body.replaceChildren(pre)}
  }catch(e){if(turn===serial)body.textContent='无法预览：'+e.message}
 }
 document.addEventListener('click',e=>{const a=e.target.closest('[data-artifact-open]');if(!a)return;e.preventDefault();e.stopImmediatePropagation();open(a.dataset.artifactOpen)},true);
 // A missing image must not render as a broken thumbnail.
 document.addEventListener('error',e=>{const img=e.target;if(!(img instanceof HTMLImageElement)||!img.closest('.artifact-open'))return;const ph=document.createElement('span');ph.className='artifact-missing';ph.textContent='未找到图片文件';img.replaceWith(ph)},true);
 const style=document.createElement('style');style.textContent=`.artifact-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px;margin:16px 0;max-width:820px}.artifact-grid.compact{display:flex;flex-direction:column;gap:10px;margin:0}.artifact-card{position:relative;min-width:0;border:1px solid var(--rule2,#dfe3df);border-radius:10px;overflow:hidden;background:var(--raise,#fff);transition:border-color .15s,box-shadow .15s}.artifact-card:hover{border-color:var(--rule,#c9cfc9);box-shadow:0 1px 3px #0000000f}.artifact-open{display:block;width:100%;padding:0;border:0;background:none;text-align:left;color:inherit;font:inherit;cursor:pointer}.artifact-open:focus-visible{outline:2px solid var(--focus,#00854e);outline-offset:-2px;border-radius:10px}.artifact-media{position:relative;display:block;aspect-ratio:16/10;overflow:hidden;background:var(--sel,#f1f2ef);border-bottom:1px solid var(--rule2,#e4e7e4)}.artifact-media img{display:block;width:100%;height:100%;object-fit:contain}.artifact-window{background:#fff;pointer-events:none}.artifact-window iframe{position:absolute;left:0;top:0;width:400%;height:400%;border:0;transform:scale(.25);transform-origin:0 0}.artifact-media .artifact-missing{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--faint,#8a948d)}.artifact-caption{display:flex;flex-direction:column;gap:2px;min-width:0;padding:10px 44px 10px 12px}.artifact-caption b{font-size:13.5px;line-height:1.4;font-weight:500;color:var(--ink,inherit);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}.artifact-caption small{font-size:12px;line-height:1.4;color:var(--muted,#68716b);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.is-file .artifact-open{display:flex;align-items:center;gap:10px;padding-left:12px}.is-file .artifact-caption{flex:1;padding-left:0}.artifact-ext{flex:0 0 auto;display:flex;align-items:center;justify-content:center;width:34px;height:40px;border-radius:6px;background:var(--sel,#f1f2ef);color:var(--muted,#68716b);font:600 10px/1 var(--mono,ui-monospace,monospace);letter-spacing:.02em}.artifact-more{position:absolute;right:6px;bottom:7px;width:30px;height:28px;padding:0;border:0;border-radius:7px;background:none;color:var(--muted,#68716b);font:16px/28px system-ui;cursor:pointer}.artifact-more:hover,.artifact-more:focus-visible{background:var(--hover,#0000000d);color:var(--ink,inherit)}.artifact-file-icon{display:block;padding:12px 12px 0;color:#748078}.artifact-dialog{width:min(1120px,94vw);height:min(820px,92vh);max-width:94vw;max-height:92vh;padding:0;border:1px solid #d5dbd5;border-radius:16px;color:inherit;background:#fff;box-shadow:0 24px 90px #0003}.artifact-dialog::backdrop{background:#18231d66}.artifact-dialog[open]{display:flex;flex-direction:column}.artifact-dialog header{display:flex;align-items:center;justify-content:space-between;padding:12px 18px;border-bottom:1px solid #ddd;gap:20px}.artifact-dialog header b{overflow-wrap:anywhere;font-weight:500}.artifact-dialog header button{font:24px system-ui;border:0;background:none;cursor:pointer;padding:4px 10px}.artifact-content{flex:1;min-height:0;overflow:auto;padding:16px}.artifact-content:has(iframe){padding:0;overflow:hidden}.artifact-content iframe{width:100%;height:100%;border:0;display:block}.artifact-content>img{width:100%;height:100%;object-fit:contain}.artifact-content pre{white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.6 monospace}.artifact-related{margin-top:20px}.artifact-related summary{cursor:pointer;font-size:13px;color:#748078}@media(max-width:600px){.artifact-grid{grid-template-columns:1fr}.artifact-dialog{width:96vw;height:90vh}}`;document.head.append(style);
 window.WorkbenchArtifacts={url,normalize,extract,links,cards,recent,indexed,open};
})();
