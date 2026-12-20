// Indexed Claude titles can include part of the following line. Only a title's
// first nonempty line belongs in the structured handoff header.
export function handoffDisplayTitle(title){
  return (String(title||'').split(/[\r\n\u2028\u2029]+/).map(s=>s.replace(/[\x00-\x1f\x7f]/g,' ').trim()).find(Boolean)||'未命名').slice(0,120).replace(/[\uD800-\uDBFF]$/,'');
}
// Only extract the canonical title from our structured T094 handoff header.
export function nativeSessionTitle(text){
  const lines=String(text||'').split(/\r?\n/);
  if(!/^工作台对话切换 · [\w-]{12,100}$/.test(lines[0]||''))return '';
  const match=/^工作台对话：(.+)（wt:[\w-]{8,64}）$/.exec(lines[1]||'');
  if(!match)return '';
  return match[1].trim().slice(0,120).replace(/[\uD800-\uDBFF]$/,'');
}
export function claudeSessionNameArgs(text,sessionId){
  const name=nativeSessionTitle(text);
  return name&&!sessionId?['--name',name]:[];
}
