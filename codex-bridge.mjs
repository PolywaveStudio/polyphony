import {stripRevisionContext,codexRevisionContext} from './revision-context.mjs';
import {currentChromeConfig,currentChromeCodexArgs} from './chrome/current-chrome-config.mjs';
import {prepareCurrentChromeLaunch} from './chrome/tun-launch.mjs';
import { prepareRestrictedLaunch } from "./restricted-launch.mjs";
import {nativeSessionTitle} from './native-session-title.mjs';
import {codexPermissionParams} from './permission-mode.mjs';
// 来源：Codex 实现，Claude 联调后并入。
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function shortThreadName(text) {
  const title=nativeSessionTitle(text);if(title)return title;
  return Array.from(String(text).split('〔工作台附件〕')[0].replace(/\s+/g, ' ').trim() || '附件对话').slice(0, 24).join('');
}

// Codex 可执行文件：CODEX_BIN 指定；否则用 ChatGPT 桌面版随附的，再退回 PATH 里的 codex
const CODEX = process.env.CODEX_BIN || (fs.existsSync('/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex') ? '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex' : 'codex');

// Factory provides process injection for offline tests; codexSend always uses the fixed binary.
// T089 BUG-018：与桌面客户端一样加载电脑操作插件（cua_repl），否则工作台里的 Codex 没有电脑操作能力，只能退回 agent-desktop 命令行。
// 插件需要桌面端随附的 node_repl；找不到时保持原样。WORKBENCH_CODEX_CUA=0 可关闭。
const CUA_NODE = '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl';
function codexArgs(browser) {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const extra = [...browserMcpArgs(browser),...currentChromeCodexArgs()];
  if (process.env.WORKBENCH_CODEX_CUA === '0' || !fs.existsSync(CUA_NODE)) return [...extra, 'app-server'];
  return [...extra, '-c', 'features.code_mode_host=true', 'app-server', '--plugin-mcp-launch-cwd', 'unified-computer-use@openai-bundled', 'cua_repl', home, '--mcp-launch-cwd', 'node_repl', CUA_NODE, home];
}
// T114：浏览器工具。Codex 在 sandbox-exec 里起不了 Chrome，经 browser-mcp.mjs 转给工作台服务托管的专用 Chrome（本轮口令）。
function browserMcpArgs(b) {
  if (!b) return [];
  const q = v => JSON.stringify(String(v));
  return ['-c', `mcp_servers.workbench_browser.command=${q(process.execPath)}`,
    '-c', `mcp_servers.workbench_browser.args=[${q(path.join(import.meta.dirname, 'browser-mcp.mjs'))}]`,
    '-c', `mcp_servers.workbench_browser.env={WB_URL=${q(b.url)},WB_JOB=${q(b.job)},WB_TOKEN=${q(b.token)}}`];
}
// T091：Codex 进程已在 sandbox-exec 里，macOS 不允许它再套自己的沙箱（sandbox_apply 失败后会申请提权绕开）。
// 所以非“完全放行”模式由外层限制写入范围（等同 workspace-write），Codex 内部改为不再自建沙箱。
function codexWritable(cwd) {
  const real = d => { try { return fs.realpathSync(d); } catch { return null; } };
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return [...new Set([cwd, home, os.tmpdir(), '/private/tmp', '/private/var/folders', path.join(os.homedir(), 'Library/Caches')].map(real).filter(Boolean))];
}
function outerSandboxed(permission) {
  if (permission.thread.sandbox === 'danger-full-access') return permission;
  return {thread:{...permission.thread,sandbox:'danger-full-access'},turn:{...permission.turn,sandboxPolicy:{type:'dangerFullAccess'}}};
}
export function createCodexSend({ spawnServer = async (cwd, control, full) => {
  const launch=await prepareCurrentChromeLaunch(CODEX,codexArgs(control?.browser),{callbackPort:Number(process.env.PORT||4777),writable:full?undefined:codexWritable(cwd)});
  if(control?.cancelled?.()) return null;
  return spawn(launch.command,launch.args,{cwd,env:launch.env,stdio:['pipe','pipe','pipe']});
} } = {}) {
  // T073：revertExpect——先用 thread/revert 删掉最后一轮（须与这段文字开头一致）再发，即“改写最后一条”；只改对话记录，不撤销文件改动。
  // control.stop()——用户点“停止”：本轮已开始就 turn/interrupt，尚未开始就直接收尾，结果记为 stopped。
  return async function codexSend({ threadId, cwd, text, images = [], model, effort = '', approvalMode = 'auto', revertExpect = null, forkFrom = null, unarchive = false, control = null, onEvent = () => {}, onApproval, approvalTimeoutMs = 65000, timeoutMs = 300000 }) {
    const permission=outerSandboxed(codexPermissionParams(approvalMode,!!onApproval));
    const fullAccess=approvalMode==='full'&&!!onApproval;
    let currentThread = threadId || null;
    let child, closed, lines, timer, stderr = '', settled = false, nextId = 1;
    let turnId, acceptingTurn = false, turnStarting = false, stopping = false, unarchived = false;
    const pending = new Map(), queued = [], items = new Map();
    const approvalWaits = new Set(), serverRequests = new Set();
    let resolveTerminal;
    const terminal = new Promise(resolve => { resolveTerminal = resolve; });
    const emit = event => {
      try { onEvent(event); }
      catch (error) { finish('failed', `onEvent 回调失败：${error.message}`, false); }
    };
    function finish(status, message, notify = true, code) {
      if (settled) return;
      settled = true;
      if (notify && message) emit(status === 'locked'
        ? { type: 'locked', message } : { type: 'error', message });
      const final = [...items.values()].filter(i => i.phase !== 'commentary');
      const explicitFinal = final.filter(i => i.phase === 'final_answer');
      resolveTerminal({ threadId: currentThread, status, code, error:message, unarchived,
        delivery:acceptingTurn?'sent':turnStarting?'unknown':'not_sent',
        reply: status === 'completed' ? (explicitFinal.length ? explicitFinal : final).map(i => i.text).join('\n').trim() : '' });
      for (const p of pending.values()) p.reject(new Error('Bridge closed'));
      pending.clear();
      for (const cancel of approvalWaits) cancel();
      approvalWaits.clear();
    }
    const fail = error => {
      const message = error instanceof Error ? error.message : String(error);
      finish(/active writer/i.test(message) ? 'locked' : 'failed', message);
    };
    function send(message) {
      if (settled) return;
      child.stdin.write(JSON.stringify(message) + '\n');
    }
    function call(method, params) {
      return new Promise((resolve, reject) => {
        if (settled) { reject(new Error('Bridge closed')); return; }
        const id = nextId++;
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    }
    function decline(message) {
      let result;
      switch (message.method) {
        case 'item/commandExecution/requestApproval':
        case 'item/fileChange/requestApproval': result = { decision: 'decline' }; break;
        case 'execCommandApproval':
        case 'applyPatchApproval': result = { decision: 'denied' }; break;
        case 'item/permissions/requestApproval': result = { permissions: {}, scope: 'turn' }; break;
        case 'mcpServer/elicitation/request': result = { action: 'decline' }; break;
        default:
          send({ id: message.id, error: { code: -32601, message: 'Client does not support server requests' } });
          if (/approval/i.test(message.method)) emit({ type: 'approval-declined', detail: message.method });
          return;
      }
      send({ id: message.id, result });
      emit({ type: 'approval-declined', detail: message.method });
    }
    function serverRequest(message) {
      if (serverRequests.has(message.id)) return;
      serverRequests.add(message.id);
      const p = message.params || {};
      // T089 取证：设置 WORKBENCH_ELICIT_LOG 时，把收到的服务端请求原样追加到该文件，用于确认电脑操作授权的真实格式
      if (process.env.WORKBENCH_ELICIT_LOG) try { fs.appendFileSync(process.env.WORKBENCH_ELICIT_LOG, JSON.stringify({at: new Date().toISOString(), method: message.method, params: p}) + '\n'); } catch {}
      // T051：提权请求（额外的文件或网络权限）也交给网页审批，批准只对本轮有效
      // T089 BUG-018：电脑操作等 MCP 工具的使用授权（无需填写内容的 form 询问）也交给网页审批；需要填表的询问仍拒绝。
      const elicit = message.method === 'mcpServer/elicitation/request';
      const simpleForm = elicit && p.mode === 'form' && p._meta?.codex_approval_kind === 'mcp_tool_call' && p.requestedSchema?.type === 'object' && p.requestedSchema.properties && !Object.keys(p.requestedSchema.properties).length && !(p.requestedSchema.required || []).length;
      const supported = simpleForm || ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'].includes(message.method);
      // 必须精确绑定本轮 thread 和 turn；无法定位轮次的询问也拒绝，避免旧请求误批。
      if (!onApproval || !supported || p.threadId !== currentThread || p.turnId !== turnId || !acceptingTurn) {
        decline(message); return;
      }
      void (async () => {
        let timer, cancel;
        const fallback = new Promise(resolve => {
          cancel = () => resolve(false);
          approvalWaits.add(cancel);
          timer = setTimeout(cancel, approvalTimeoutMs);
        });
        let approved = false, persist = null;
        try { const v = await Promise.race([Promise.resolve().then(() => settled ? false : onApproval({method: message.method, params: p})), fallback]); approved = v === true || v === 'always' || v === 'session'; if ((v === 'always' || v === 'session') && (p._meta?.persist || []).includes(v)) persist = v; }
        catch { /* 审批通道异常默认拒绝 */ }
        finally { clearTimeout(timer); approvalWaits.delete(cancel); }
        if (!settled) {
          // 询问的回复格式与桌面客户端一致：允许 {action:accept, content:{}}，始终允许另带 _meta.persist=always
          send({id: message.id, result: elicit ? (approved ? {action: 'accept', content: {}, _meta: persist ? {persist} : null} : {action: 'decline'})
            : message.method === 'item/permissions/requestApproval'
            ? {permissions: approved ? (p.permissions || {}) : {}, scope: 'turn'}
            : {decision: approved ? 'accept' : 'decline'}});
          if (!approved) emit({type: 'approval-declined', detail: message.method});
        }
      })();
    }
    function itemComplete(item, notify = true) {
      // T088：命令与文件修改也推给页面（之前完全看不到 Codex 做了什么），页面合并成一行显示
      if (notify && item?.type === 'commandExecution') {
        const cmd = String(item.command || '').replace(/^\S*\/(?:ba|z)?sh\s+-l?c\s+/, '').replace(/^(['"])([\s\S]*)\1$/, '$2').split('\n')[0];
        emit({ type: 'tool', kind: 'command', name: 'shell', text: cmd.slice(0, 160) || '命令' });
      }
      if (notify && item?.type === 'fileChange') emit({ type: 'tool', kind: 'edit', name: 'edit', text: (item.changes || []).map(c => String(c.path || '').split('/').pop()).filter(Boolean).join('、').slice(0, 160) || '文件' });
      if (item?.type !== 'agentMessage') return;
      const prev = items.get(item.id);
      items.set(item.id, { ...prev, ...item });
      if (notify && item.phase === 'commentary' && !prev?.streamed && item.text) {
        emit({ type: 'progress', text: item.text });
      }
    }
    function note({ method, params: p = {} }) {
      if (settled || (p.threadId && p.threadId !== currentThread)) return;
      if (p.turnId && p.turnId !== turnId) return;
      if (method === 'turn/completed' && p.turn?.id !== turnId) return;
      if (method === 'item/started' && p.item?.type === 'agentMessage') {
        items.set(p.item.id, { ...p.item });
      } else if (method === 'item/agentMessage/delta') {
        const item = items.get(p.itemId) || { id: p.itemId, text: '' };
        item.text += p.delta;
        item.streamed = true;
        items.set(p.itemId, item);
        // 过程说明也是逐段推送：带上 itemId 和 delta 标记，页面据此拼成同一段，而不是一个片段一行
        emit(item.phase === 'commentary' ? { type: 'progress', text: p.delta, itemId: p.itemId, delta: true } : { type: 'delta', text: p.delta, itemId: p.itemId });
      } else if (method === 'item/completed') {
        itemComplete(p.item);
      } else if (method === 'error') {
        const message = p.error?.message || 'Codex turn error';
        if (/active writer/i.test(message)) finish('locked', message);
        else if (!p.willRetry) finish('failed', message);
      } else if (method === 'turn/completed') {
        for (const item of p.turn.items || []) itemComplete(item, false);
        if (p.turn.status === 'completed') finish('completed');
        else if (stopping && p.turn.status === 'interrupted') finish('stopped');
        else fail(p.turn.error?.message || `Codex turn ${p.turn.status}`);
      }
    }
    try {
      if (typeof text !== 'string' || !text.trim()) throw new Error('text 必须是非空字符串');
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) throw new Error('timeoutMs 无效');
      child = await spawnServer(cwd,control,fullAccess);
      if(!child && control?.cancelled?.()) { finish('stopped'); return await terminal; }
      // Install close/error listeners before starting the protocol.
      closed = new Promise(resolve => child.once('close', resolve));
      child.on('error', fail);
      child.stdin.on('error', fail);
      child.stdout.on('error', fail);
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
      child.on('close', (code, signal) => {
        if (!settled) fail(new Error(`app-server 已退出 (${code ?? signal})${stderr ? ': ' + stderr : ''}`));
      });
      lines = createInterface({ input: child.stdout });
      lines.on('line', line => {
        if (settled) return;
        try {
          const message = JSON.parse(line);
          if (message.id != null && message.method) {
            if (turnStarting && !acceptingTurn) queued.push(message);
            else serverRequest(message);
            return;
          }
          if (message.id != null) {
            const request = pending.get(message.id);
            if (!request) return;
            pending.delete(message.id);
            if (message.error) request.reject(new Error(JSON.stringify(message.error)));
            else request.resolve(message.result);
          } else if (message.method) {
            if (acceptingTurn) note(message);
            else queued.push(message);
          }
        } catch (error) { fail(error); }
      });
      timer = setTimeout(() => finish('timeout', 'Codex 请求超时'), timeoutMs);
      if (control) control.stop = () => {
        if (settled || stopping) return;
        stopping = true;
        if (turnId && acceptingTurn) call('turn/interrupt', { threadId: currentThread, turnId }).catch(() => finish('stopped'));
        else finish('stopped');
      };
      const run = async () => {
        await call('initialize', { clientInfo: { name: 'ai-workbench', title: 'Polyphony', version: '0.1' }, capabilities:{experimentalApi:true} });
        send({ method: 'initialized' });
        // T051：与 Codex 桌面版一致——不再强制只读沙箱和“从不询问”，沙箱与审批策略取本机 ~/.codex/config.toml（未配置时用 Codex 默认）。
        // 没有网页审批通道（onApproval）时仍保持“从不询问”，需要授权的操作由下方 serverRequest 一律拒绝。
        const safety = {cwd,...permission.thread};
        // T092：同 Agent 接力可分叉原对话——新线程带着来源的完整上下文开始，来源线程不被写入
        if (forkFrom && (threadId || revertExpect !== null)) throw new Error('分叉只用于新建对话');
        let editContext='';
        const resume = () => call('thread/resume', { ...safety, threadId, excludeTurns: true });
        let result;
        if (forkFrom) result = await call('thread/fork', { ...safety, threadId: forkFrom, excludeTurns: true, threadSource: 'user' });
        else if (!threadId) result = await call('thread/start', { ...safety, threadSource: 'user' });
        else {
          try { result = await resume(); }
          catch (err) {
            // Only a confirmed archive refusal for this exact thread allows recovery.
            let rpc;
            try { rpc = JSON.parse(err.message); } catch {}
            if (rpc?.code !== -32600 || !String(rpc.message).startsWith(`session ${threadId} is archived.`)) throw err;
            if (!unarchive || revertExpect !== null) {
              finish('failed', 'Codex 会话已归档，消息未发送', true, 'codex_archived');
              return;
            }
            if (settled || stopping) return;
            emit({type:'recovering', text:'正在取消 Codex 归档…'});
            try {
              const restored = await call('thread/unarchive', { threadId });
              if (restored?.thread?.id !== threadId) throw new Error('未确认原会话已取消归档');
              unarchived = true;
            } catch (err) {
              finish('failed', `未能确认取消归档：${err.message}`, true, 'codex_unarchive_failed');
              return;
            }
            emit({type:'unarchived', text:'已取消归档，正在发送…'});
            result = await resume();
          }
        }
        currentThread = result.thread?.id;
        if (!currentThread) throw new Error('app-server 未返回 thread.id');
        if (threadId && currentThread !== threadId) throw new Error('Codex 返回了不同的会话，未发送');
        emit({ type: 'started', threadId: currentThread });
        if (revertExpect !== null) {
          if (!threadId) throw new Error('新对话没有可改写的消息');
          const last = (await call('thread/turns/list', { threadId: currentThread, limit: 1 })).data?.[0];
          const said = (last?.items || []).filter(i => i.type === 'userMessage').flatMap(i => i.content || []).map(c => c.text || '').join('\n');
          const body = v => stripRevisionContext(v).split('〔工作台附件〕')[0].replace(/\s+/g, ' ').trim();
          if (!last || last.status === 'inProgress') throw new Error('最后一轮还在进行，不能改写');
          // 桌面版带附件的消息有一层包装，工作台显示的是清洗后的正文：完整正文相同，或原文完整包含整段正文才算同一条；只比开头会把旧版本当成最新
          const want = body(revertExpect), got = body(said);
          const same = !!want && (got === want || stripRevisionContext(said).replace(/\s+/g, ' ').includes(want));
          if (!said || !same) throw new Error('最后一条消息已经变了，请刷新后再改');
          editContext=codexRevisionContext(last);
          await call('thread/revert', { threadId: currentThread, beforeTurnId: last.id });
          emit({ type: 'progress', text: '已撤回上一条消息，正在发送改写后的内容' });
        }
        if (stopping) { finish('stopped'); return; }
        if (!threadId) {
          let nameTimer;
          try { await Promise.race([call('thread/name/set', {threadId: currentThread, name: shortThreadName(text)}), new Promise((_, reject) => {nameTimer = setTimeout(() => reject(new Error('命名超时')), 2000);})]); }
          catch { emit({type: 'progress', text: '简短标题未保存，对话仍可继续'}); }
          finally { clearTimeout(nameTimer); }
        }
        for (const message of queued.splice(0)) if (message.id != null && message.method) decline(message);
        turnStarting = true;
        const turn = await call('turn/start', { threadId: currentThread, cwd, ...permission.turn,
          ...(model ? { model } : {}), ...(effort ? { effort } : {}), input: [{ type: 'text', text: text+editContext }, ...images.map(path => ({ type: 'localImage', path }))] });
        turnId = turn.turn?.id;
        if (!turnId) throw new Error('app-server 未返回 turn.id');
        acceptingTurn = true; turnStarting = false;
        for (const message of queued.splice(0)) {
          if (message.id != null && message.method) serverRequest(message); else note(message);
        }
        if (!settled && turn.turn.status !== 'inProgress') {
          note({ method: 'turn/completed', params: { threadId: currentThread, turn: turn.turn } });
        }
      };
      // Catch immediately, including shutdown rejection of a still-pending request.
      void run().catch(fail);
      await terminal;
    } catch (error) {
      fail(error);
    } finally {
      clearTimeout(timer);
      lines?.close();
      if (child) {
        child.stdin.end();
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        const force = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 500);
        await closed;
        clearTimeout(force);
      }
    }
    const result = await terminal;
    // 命令、文件、额外权限仍只批单次/本轮；MCP 应用授权仅在用户明确选择且来源支持时传递 session / always。
    // 回调关闭、子进程回收后不再接收这一轮的审批。
    if (onApproval) result.approvalScopeClosed = true;
    return result;
  };
}

export const codexSend = createCodexSend();
