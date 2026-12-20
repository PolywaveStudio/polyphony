// T114：工作台里的 Claude 用的浏览器工具（最小 MCP 服务，stdio，无第三方依赖）。
// Claude 在 sandbox-exec 里起不了 Chrome，所以这里只把动作转给工作台服务（只认本轮 job 的一次性口令），由服务托管的专用 Chrome 执行。
import readline from 'node:readline';
const URL_BASE = process.env.WB_URL, JOB = process.env.WB_JOB, TOKEN = process.env.WB_TOKEN;
const out = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
const obj = (properties, required = []) => ({ type: 'object', properties, required });
const TOOLS = [
  { name: 'open', description: '在工作台专用 Chrome 里打开网址（独立资料目录，不是用户日常的 Chrome；需要登录的网站可能未登录）。返回最终网址和标题。', inputSchema: obj({ url: { type: 'string' } }, ['url']) },
  { name: 'snapshot', description: '读取当前页面的文字内容和可操作元素清单（每个元素后面给出可直接用于 click/type 的 CSS 选择器）。', inputSchema: obj({}) },
  { name: 'click', description: '用真实鼠标事件点击 CSS 选择器对应的元素。', inputSchema: obj({ selector: { type: 'string' } }, ['selector']) },
  { name: 'type', description: '在输入框里输入文字；submit 为 true 时再按回车。', inputSchema: obj({ selector: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } }, ['selector', 'text']) },
  { name: 'evaluate', description: '在页面里执行一段 JavaScript 表达式并返回结果（可 await）。', inputSchema: obj({ expression: { type: 'string' } }, ['expression']) },
  { name: 'screenshot', description: '截取当前页面可见区域。', inputSchema: obj({}) },
  { name: 'close', description: '关闭本轮对话的标签页。', inputSchema: obj({}) },
];
async function call(action, args) {
  if (!URL_BASE || !JOB || !TOKEN) throw Error('工作台浏览器通道没有配置');
  const r = await fetch(`${URL_BASE}/api/internal/browser?job=${encodeURIComponent(JOB)}&token=${encodeURIComponent(TOKEN)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...args, action }), signal: AbortSignal.timeout(90_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(j.error || `工作台返回 ${r.status}`);
  return j;
}
readline.createInterface({ input: process.stdin }).on('line', async line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id == null) return;
  if (m.method === 'initialize') return out({ id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'workbench-browser', version: '1.0' } } });
  if (m.method === 'tools/list') return out({ id: m.id, result: { tools: TOOLS } });
  if (m.method === 'tools/call') {
    try {
      const j = await call(m.params?.name, m.params?.arguments || {});
      const content = j.image ? [{ type: 'image', data: j.image, mimeType: 'image/png' }] : [{ type: 'text', text: j.text ?? '' }];
      return out({ id: m.id, result: { content } });
    } catch (e) { return out({ id: m.id, result: { content: [{ type: 'text', text: '浏览器操作失败：' + e.message }], isError: true } }); }
  }
  if (m.method === 'ping') return out({ id: m.id, result: {} });
  out({ id: m.id, error: { code: -32601, message: 'Method not found' } });
});
