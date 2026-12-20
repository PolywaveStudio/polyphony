// T051：工作台里的 Claude 需要授权时的审批中转（最小 MCP 服务，stdio，无第三方依赖）。
// Claude 以 --permission-prompt-tool mcp__workbench_approval__approve 调用这里；本服务把请求交给工作台（只认本轮 job 的一次性口令），
// 工作台在网页上显示审批卡片，用户批准或拒绝；60 秒无响应、工作台不可达或出错一律拒绝。
import readline from 'node:readline';
const URL_BASE = process.env.WB_URL, JOB = process.env.WB_JOB, TOKEN = process.env.WB_TOKEN;
const out = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
const TOOL = {
  name: 'approve',
  description: '把 Claude 需要授权的操作交给 Polyphony 工作台网页，由用户批准或拒绝',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
};
// T087：每种拒绝原因给 Claude 一句实情和对用户的下一步，Claude 据此如实转告，不笼统说“被拒绝”。
export const DENY = {
  user: '用户在 Polyphony 工作台的审批卡片上点了「拒绝」，这次操作没有执行。不要换别的方式绕过；如果这一步确实必要，向用户说明原因，等用户决定（批准按钮叫「批准这一次」）。',
  timeout: '审批卡片 60 秒内没有人处理，已自动拒绝，这次操作没有执行。请告诉用户：这一步因审批超时没有执行，回复「重试」即可重新申请，届时在审批卡片上点「批准这一次」。',
  closed: '本轮对话已经结束，审批已关闭，这次操作没有执行。',
  away: '用户现在处于「离开」状态，需要授权的操作一律自动拒绝，这次操作没有执行，已记入用户的「待你决定」清单。继续完成不需要授权的部分，并在最终回复开头的「待你决定」一节写明这一步（用户切回「在线」后回复「重试」，再点「批准这一次」）。',
  token: 'Polyphony 工作台审批通道的口令已失效（通常是工作台中途重启过），这次操作没有执行。请告诉用户：审批通道断开了，需要在工作台重新发送这条消息。',
  gone: 'Polyphony 工作台已经找不到这轮对话（通常是工作台中途重启过），审批无法进行，这次操作没有执行。请告诉用户：需要在工作台重新发送这条消息。',
  offline: '连不上 Polyphony 工作台（可能已关闭或正在重启），审批无法送达，这次操作没有执行。请告诉用户：先确认工作台已打开，再回复「重试」。',
  error: 'Polyphony 工作台处理审批时出错，这次操作没有执行。请告诉用户：可以回复「重试」；如果反复出现，需要检查工作台。',
  config: 'Polyphony 工作台审批通道没有配置，这次操作没有执行。请告诉用户：这是工作台的问题，需要检查工作台的设置。',
};
async function decide({ tool_name, input = {} }) {
  const deny = reason => ({ behavior: 'deny', message: DENY[reason] || DENY.closed });
  if (!URL_BASE || !JOB || !TOKEN) return deny('config');
  let r;
  try {
    r = await fetch(`${URL_BASE}/api/internal/claude-approval?job=${encodeURIComponent(JOB)}&token=${encodeURIComponent(TOKEN)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool_name, input }), signal: AbortSignal.timeout(80_000),
    });
  } catch { return deny('offline'); }
  let j = {}; try { j = await r.json(); } catch {}
  if (j.approved === true) return { behavior: 'allow', updatedInput: input };
  return deny(j.reason || (r.status === 403 ? 'token' : r.ok ? 'closed' : 'error'));
}
if (!process.env.WB_MCP_NO_STDIN) readline.createInterface({ input: process.stdin }).on('line', async line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id == null) return; // 通知类消息无需回应
  if (m.method === 'initialize') return out({ id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'workbench-approval', version: '1.0' } } });
  if (m.method === 'tools/list') return out({ id: m.id, result: { tools: [TOOL] } });
  if (m.method === 'tools/call' && m.params?.name === 'approve') {
    const d = await decide(m.params.arguments || {});
    return out({ id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(d) }] } });
  }
  if (m.method === 'ping') return out({ id: m.id, result: {} });
  out({ id: m.id, error: { code: -32601, message: 'Method not found' } });
});
