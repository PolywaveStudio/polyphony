import fs from 'node:fs';
import path from 'node:path';
export const DEFAULT_APPROVAL_MODE='auto';
export const APPROVAL_MODES=['ask','auto','full'];
// 能长期保存的只有这两种。完全访问（full）只跟着一次发送走，不存盘，也不跨重启。
export const SAVED_MODES=['ask','auto'];
export function checkApprovalMode(mode=DEFAULT_APPROVAL_MODE){if(!APPROVAL_MODES.includes(mode))throw Error('请选择请求批准、帮我批准或完全访问权限');return mode}
export function createPermissionSettings(dataDir){
 const file=path.join(dataDir,'workbench-settings.json');let mode=DEFAULT_APPROVAL_MODE,fullRetired=false;
 const get=()=>({approvalMode:mode,...(fullRetired?{fullRetired}:{})});
 const save=()=>{fs.mkdirSync(dataDir,{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify(get(),null,2)+'\n',{mode:0o600});fs.renameSync(file+'.tmp',file)};
 try{
  const saved=JSON.parse(fs.readFileSync(file,'utf8'));
  // 旧版会把完全访问存成长期设置：改回默认并立即写盘，界面说明一次，直到用户重新选择。
  if(saved.approvalMode==='full'){fullRetired=true;save()}
  else if(SAVED_MODES.includes(saved.approvalMode)){mode=saved.approvalMode;fullRetired=saved.fullRetired===true}
 }catch{}
 return {get,set(next){if(!SAVED_MODES.includes(next))throw Error(next==='full'?'完全访问权限只能用于一条对话的下一次发送，不能保存为长期设置':'请选择请求批准或帮我批准');const before=[mode,fullRetired];mode=next;fullRetired=false;try{save()}catch(e){[mode,fullRetired]=before;throw e}return get()}};
}
// 使用Agent原生审查方，不在网页收到审批后自动代点批准。
export function codexPermissionParams(mode=DEFAULT_APPROVAL_MODE,hasApprovalChannel=true){
 checkApprovalMode(mode);
 if(!hasApprovalChannel)return {thread:{approvalPolicy:'never',approvalsReviewer:'user',sandbox:'workspace-write'},turn:{approvalPolicy:'never',approvalsReviewer:'user',sandboxPolicy:{type:'workspaceWrite',networkAccess:false}}};
 const full=mode==='full',reviewer=mode==='auto'?'auto_review':'user',policy=full?'never':'on-request';
 return {thread:{approvalPolicy:policy,approvalsReviewer:reviewer,sandbox:full?'danger-full-access':'workspace-write'},turn:{approvalPolicy:policy,approvalsReviewer:reviewer,sandboxPolicy:full?{type:'dangerFullAccess'}:{type:'workspaceWrite',networkAccess:false}}};
}
export function claudePermissionMode(mode=DEFAULT_APPROVAL_MODE){checkApprovalMode(mode);return {ask:'manual',auto:'auto',full:'bypassPermissions'}[mode]}
