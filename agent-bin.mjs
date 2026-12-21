// Claude / Codex 可执行文件的位置。每次发送时现找，装好后不用重启工作台。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const runnable = f => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } };
const SYSTEM = ['/opt/homebrew/bin', '/usr/local/bin'];
const CHATGPT = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
const inPath = (name, env) => (env.PATH || '').split(':').filter(path.isAbsolute).map(d => path.join(d, name));
// 明确指定了位置就只认它：写错时直接提示，不悄悄换成别的
const pick = (set, list) => (set ? [set] : list).find(runnable) || '';
export function claudeBin({ env = process.env, home = os.homedir(), system = SYSTEM } = {}) {
  return pick(env.CLAUDE_BIN, [path.join(home, '.local/bin/claude'), ...system.map(d => d + '/claude'), ...inPath('claude', env)]);
}
export function codexBin({ env = process.env, app = CHATGPT } = {}) {
  return pick(env.CODEX_BIN, [app, ...inPath('codex', env)]);
}
// 界面最多显示 160 字
export const MISSING = {
  claude: '没有找到 Claude Code。请先安装命令行版并登录，再重新发送；如果装在别处，在 polyphony.env 里用 CLAUDE_BIN 写明位置，然后重启工作台。',
  codex: '没有找到 Codex。请先安装 ChatGPT 桌面版或命令行版 codex 并登录，再重新发送；如果装在别处，在 polyphony.env 里用 CODEX_BIN 写明位置，然后重启工作台。'
};
