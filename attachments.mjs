// 附件只接受服务器上传目录内的实体文件；文本标记随原始会话持久化，不依赖 user-state。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
export const ATTACHMENT_MARKER = '〔工作台附件〕';
export function createAttachments({workspace, imageDir, fileDir}) {
  const imageTypes = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.heic':'image/heic','.heif':'image/heif'};
  function describe(rel) {
    if(typeof rel !== 'string') throw Error('附件路径无效');
    const abs=fs.realpathSync(path.resolve(workspace,rel));
    const allowed=[imageDir,fileDir].some(root=>{
      try {return abs.startsWith(fs.realpathSync(root)+path.sep)} catch {return false}
    });
    if(!allowed || !fs.statSync(abs).isFile()) throw Error('只能发送已上传的附件');
    const st=fs.statSync(abs);
    if(st.size>25*1024*1024) throw Error('附件超过 25 MB');
    return {path:path.relative(workspace,abs),abs,name:path.basename(abs),size:st.size,type:imageTypes[path.extname(abs).toLowerCase()]||'application/octet-stream'};
  }
  function save(buf,name) {
    if(!buf.length) throw Error('附件是空的');
    if(buf.length>25*1024*1024) throw Error('附件超过 25 MB');
    const safeName=path.basename(String(name||'附件')).replace(/[\x00-\x1f\x7f/\\]/g,'_').slice(-160)||'附件';
    fs.mkdirSync(fileDir,{recursive:true});
    const abs=path.join(fileDir,`${Date.now()}-${crypto.randomBytes(6).toString('hex')}-${safeName}`);
    fs.writeFileSync(abs,buf,{flag:'wx'});
    return describe(path.relative(workspace,abs));
  }
  function prepare(text,refs=[]) {
    if(typeof text!=='string' || !Array.isArray(refs) || refs.length>10) throw Error('消息或附件格式无效（最多 10 个附件）');
    const attachments=refs.map(a=>{const item=describe(a?.path); if(typeof a.name==='string') item.name=path.basename(a.name).replace(/[\x00-\x1f\x7f]/g,'_').slice(-160)||item.name; return item;});
    const message=[text.trim(),...attachments.map(a=>ATTACHMENT_MARKER+JSON.stringify(a))].filter(Boolean).join('\n');
    if(!message) throw Error('消息是空的');
    return {text:message,images:attachments.filter(a=>a.type.startsWith('image/')).map(a=>a.abs),attachments};
  }
  return {save,describe,prepare};
}
