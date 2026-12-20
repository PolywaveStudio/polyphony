import fs from 'node:fs';import path from 'node:path';
const types={'.html':'text/html','.htm':'text/html','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.pdf':'application/pdf','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.md':'text/plain','.txt':'text/plain','.json':'text/plain','.jsonl':'text/plain','.csv':'text/plain','.yaml':'text/plain','.yml':'text/plain'};

const BASE_STYLE=`:root{--font-size-base:14px;--background:#fff;--foreground:#202521;--muted-foreground:#68716b;--border:#ddd;--accent:#eef2ef;--primary:#263a2e;--primary-foreground:#fff}body{font:14px/1.6 system-ui;margin:16px;color:var(--foreground)}button,select,input{font:inherit}button,.btn{padding:7px 12px;border:1px solid var(--border);border-radius:7px;background:transparent;color:inherit;cursor:pointer}button[aria-pressed=true]{background:var(--primary);color:var(--primary-foreground)}.viz-controls,.viz-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.viz-badge{font-size:12px;background:var(--accent);padding:2px 7px;border-radius:5px}.text-small{font-size:12px}.text-muted{color:var(--muted-foreground)}h1,h2,h3,p{margin:0}hr{border:0;border-top:1px solid var(--border)}code,pre{white-space:pre-wrap;overflow-wrap:anywhere}img{max-width:100%}`;
export function createArtifactPreview({workspace,visualizations}){
 const roots=[workspace,visualizations].filter(Boolean).map(p=>{try{return fs.realpathSync(p)}catch{return null}}).filter(Boolean);
 function resolve(input){if(typeof input!=='string'||!input||input.includes('\0'))throw Error('无效的预览路径');const abs=fs.realpathSync(path.resolve(workspace,input));if(!roots.some(root=>abs.startsWith(root+path.sep)))throw Error('只允许工作区与生成可视化目录内的文件');if(!fs.statSync(abs).isFile())throw Error('只能预览文件');return abs}
 function meta(input){const abs=resolve(input),ext=path.extname(abs).toLowerCase(),mime=types[ext];if(!mime)throw Error('此文件暂不支持内嵌预览，请从工作区打开');return {path:input,name:path.basename(abs),ext,mime,kind:mime.startsWith('image/')?'image':mime==='text/html'?'html':mime==='application/pdf'?'pdf':'text',size:fs.statSync(abs).size}}
 function raw(input){const abs=resolve(input),m=meta(input);if(m.size>25*1024*1024)throw Error('文件超过25MB，请在本机打开');return {abs,...m}}
 function html(input){const file=raw(input);if(file.kind!=='html')throw Error('不是HTML文件');if(file.size>3*1024*1024)throw Error('HTML过大，请在本机打开');let text=fs.readFileSync(file.abs,'utf8');
  // 只重写静态相对资源。每一次资源请求仍经过同一真实路径边界检查。
  text=text.replace(/\b(src|href)\s*=\s*(["'])([^"']+)\2/gi,(all,attr,q,value)=>{if(/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value))return all;let abs;try{abs=resolve(path.resolve(path.dirname(file.abs),decodeURIComponent(value.split(/[?#]/)[0])))}catch{return all}return `${attr}=${q}/api/artifacts/raw?path=${encodeURIComponent(abs)}${q}`});
  if(!/<html[\s>]/i.test(text))text=`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${BASE_STYLE}</style></head><body>${text}</body></html>`;
  return text;
 }
 return {resolve,meta,raw,html};
}
export const PREVIEW_CSP="sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
