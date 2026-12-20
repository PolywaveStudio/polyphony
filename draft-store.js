// 本浏览器草稿：按对话/新建项目独立存储；不存附件二进制或上传中的File。
(function(root){
 const PREFIX='workbench.draft.v1:';
 class DraftStore extends Map{
  constructor(storage,onError=()=>{}){super();this.storage=storage;this.onError=onError;try{for(let i=0;i<storage.length;i++){const key=storage.key(i);if(!key?.startsWith(PREFIX))continue;try{const d=JSON.parse(storage.getItem(key));if(d?.schema===1&&typeof d.text==='string'&&Array.isArray(d.attachments))Map.prototype.set.call(this,decodeURIComponent(key.slice(PREFIX.length)),{text:d.text,attachments:d.attachments})}catch{onError()}}}catch{onError()}}
  set(id,d){super.set(id,d);try{const attachments=(d.attachments||[]).map(a=>Object.fromEntries(['path','abs','name','size','type'].filter(k=>typeof a[k]==='string'||typeof a[k]==='number').map(k=>[k,a[k]])));this.storage.setItem(PREFIX+encodeURIComponent(id),JSON.stringify({schema:1,text:d.text,attachments}))}catch{this.onError()}return this}
  delete(id){const result=super.delete(id);try{this.storage.removeItem(PREFIX+encodeURIComponent(id))}catch{this.onError()}return result}
 }
 root.WorkbenchDraftStore=DraftStore;
})(globalThis);
