import fs from 'node:fs';
import path from 'node:path';
export const DEFAULT_APPROVAL_MODE='auto';
export const APPROVAL_MODES=['ask','auto','full'];
export function checkApprovalMode(mode=DEFAULT_APPROVAL_MODE){if(!APPROVAL_MODES.includes(mode))throw Error('请选择请求批准、帮我批准或完全访问权限');return mode}
export function createPermissionSettings(dataDir){
 const file=path.join(dataDir,'workbench-settings.json');let mode=DEFAULT_APPROVAL_MODE;
 try{const saved=JSON.parse(fs.readFileSync(file,'utf8'));mode=checkApprovalMode(saved.approvalMode)}catch{}
 return {get:()=>({approvalMode:mode}),set(next){checkApprovalMode(next);fs.mkdirSync(dataDir,{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify({approvalMode:next},null,2)+'\n',{mode:0o600});fs.renameSync(file+'.tmp',file);mode=next;return this.get()}};
}
// 使用Agent原生审查方，不在网页收到审批后自动代点批准。
export function codexPermissionParams(mode=DEFAULT_APPROVAL_MODE,hasApprovalChannel=true){
 checkApprovalMode(mode);
 if(!hasApprovalChannel)return {thread:{approvalPolicy:'never',approvalsReviewer:'user',sandbox:'workspace-write'},turn:{approvalPolicy:'never',approvalsReviewer:'user',sandboxPolicy:{type:'workspaceWrite',networkAccess:false}}};
 const full=mode==='full',reviewer=mode==='auto'?'auto_review':'user',policy=full?'never':'on-request';
 return {thread:{approvalPolicy:policy,approvalsReviewer:reviewer,sandbox:full?'danger-full-access':'workspace-write'},turn:{approvalPolicy:policy,approvalsReviewer:reviewer,sandboxPolicy:full?{type:'dangerFullAccess'}:{type:'workspaceWrite',networkAccess:false}}};
}
export function claudePermissionMode(mode=DEFAULT_APPROVAL_MODE){checkApprovalMode(mode);return {ask:'manual',auto:'auto',full:'bypassPermissions'}[mode]}
