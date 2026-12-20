// Only call with provider errors, never with ordinary dialogue or usage meters.
export function quotaStop(src, text, at) {
  const message=String(text||'').trim();
  if(!['claude','codex'].includes(src)||!Number.isFinite(Date.parse(at))) return null;
  const explicit=src==='claude'
    ? /^(?:Claude usage limit reached\b|You(?:['’]ve| have) hit your (?:usage |session |weekly )?limit\b|(?:Claude )?usage limit (?:reached|exceeded)\b)/i
    : /^(?:You(?:['’]ve| have) hit your (?:ChatGPT |Codex )?usage limit\b|(?:Codex )?usage limit (?:reached|exceeded)\b)/i;
  if(!explicit.test(message)) return null;
  const relative=message.match(/\bresets? in (?:about )?(\d{1,3}) (minutes?|hours?|days?)\b/i);
  const iso=message.match(/\b(?:resets?(?: at)?|try again at)\s+(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d))\b/i);
  const unit=relative?.[2][0].toLowerCase();
  const resetAt=iso?Date.parse(iso[1]):relative?Date.parse(at)+Number(relative[1])*({m:60000,h:3600000,d:86400000}[unit]):NaN;
  return {at,resetAt:Number.isFinite(resetAt)?resetAt:null,approximate:!iso&&!!relative};
}

export function currentQuotaStop(src, messages, recorded) {
  const last=messages.at(-1);
  if(last?.role==='quota')return quotaStop(src,last.text,last.ts);
  // An actual later user message or reply makes the prior stop historical.
  if(recorded&&(!last||Date.parse(last.ts)<=Date.parse(recorded.at))) return recorded;
  return null;
}