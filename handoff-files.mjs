import fs from 'node:fs';
import path from 'node:path';

const extensions=new Set(['.md','.txt','.pdf','.docx','.pptx','.xlsx','.csv','.png','.jpg','.jpeg','.webp','.gif','.svg','.mp4','.mov','.fig','.ai','.psd','.html','.json']);
const valid=p=>typeof p==='string'&&p.length<=500&&p.startsWith('项目/')&&p.split('/').every(part=>part&&!part.startsWith('.'))&&!/[\\\p{Cc}]/u.test(p)&&extensions.has(path.extname(p).toLowerCase());

export function declaredFiles(reply){
  const out=new Set();let fence='';
  for(const line of String(reply||'').slice(0,64000).split(/\r?\n/)){
    const token=line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if(token){if(!fence)fence=token;else if(token[0]===fence[0]&&token.length>=fence.length)fence='';continue;}
    if(fence)continue;
    const value=line.match(/^\s*(?:[-*]\s+)?交付物[：:]\s*`([^`]+)`\s*$/)?.[1];
    if(valid(value))out.add(value);
    if(out.size===5)break;
  }
  return [...out];
}

export function availableFiles(root, candidates){
  if(!Array.isArray(candidates))return [];
  return candidates.slice(0,5).filter(valid).flatMap(p=>{
    try {
      const base=fs.realpathSync(root), expected=path.join(base,p), real=fs.realpathSync(expected);
      if(real!==expected||!fs.statSync(real).isFile())return [];
      return [{path:p,name:path.basename(p)}];
    } catch {return [];}
  });
}