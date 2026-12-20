// Agent 启动门禁（可选）。设置 POLYPHONY_PROXY=http://127.0.0.1:<端口> 后：代理不可用则不启动，
// 可用时用 sandbox-exec 只放行代理与工作台本机端口。不设置则不经代理，按本机网络直接启动。
import net from 'node:net';

export const approvedProxy = process.env.POLYPHONY_PROXY || '';
const proxyPort = approvedProxy ? Number(new URL(approvedProxy).port) : 0;
const blocked = () => new Error(`工作台代理不可用（${approvedProxy}）；未启动 Agent，不会直连。请恢复代理后手动重试。`);

export function proxyChildEnv(env = process.env) {
  const out = { ...env };
  if (!approvedProxy) return out;
  for (const name of Object.keys(out)) {
    if (/^(?:https?_proxy|all_proxy|no_proxy)$/i.test(name)) delete out[name];
  }
  Object.assign(out, {
    HTTP_PROXY: approvedProxy, http_proxy: approvedProxy,
    HTTPS_PROXY: approvedProxy, https_proxy: approvedProxy,
    ALL_PROXY: approvedProxy, all_proxy: approvedProxy,
    NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1',
    NODE_USE_ENV_PROXY: '1',
  });
  return out;
}

// No provider traffic: this only establishes a TCP connection to the approved loopback.
// A listening socket does not prove route identity or prevent a child ignoring the proxy.
export function checkLocalListener() {
  if (!approvedProxy) return Promise.resolve(true);
  return new Promise(resolve => {
    const s = net.createConnection({ host: new URL(approvedProxy).hostname, port: proxyPort });
    const end = ok => { s.destroy(); resolve(ok); };
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
    s.setTimeout(700, () => end(false));
  });
}

export async function requireProxyEnv({ env, probe = checkLocalListener } = {}) {
  if (!await Promise.resolve().then(probe).catch(() => false)) throw blocked();
  return proxyChildEnv(env);
}
// Seatbelt uses the literal localhost matcher, not a DNS hostname or wildcard.
// writable：给定时只允许写这些目录（替代被嵌套拦下的 Codex 自带沙箱）；不给则不限制文件。
export function confinedCommand(command, args, { proxyPort: pp = proxyPort, callbackPort = 4777, env, writable } = {}) {
  if (!approvedProxy) {
    if (!writable) return { command, args, env: proxyChildEnv(env) };
    const profile = `(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath "/dev") ${writable.map(d => `(subpath ${JSON.stringify(d)})`).join(' ')})`;
    return { command: '/usr/bin/sandbox-exec', args: ['-p', profile, command, ...args], env: proxyChildEnv(env) };
  }
  const proxyPort = pp;
  for (const p of [proxyPort, callbackPort]) {
    if (!Number.isSafeInteger(p) || p < 1 || p > 65535) throw Error('无效的本地端口');
  }
  const profile = `(version 1)
(allow default)
(deny network*)
(allow network-outbound (remote tcp "localhost:${proxyPort}") (remote tcp "localhost:${callbackPort}"))${writable ? `
(deny file-write*)
(allow file-write* (subpath "/dev") ${writable.map(d => `(subpath ${JSON.stringify(d)})`).join(' ')})` : ''}`;
  return { command: '/usr/bin/sandbox-exec', args: ['-p', profile, command, ...args], env: proxyChildEnv(env) };
}
export async function prepareRestrictedLaunch(command, args, {env, probe, callbackPort, writable} = {}) {
  return confinedCommand(command, args, {callbackPort, writable, env: await requireProxyEnv({env, probe})});
}