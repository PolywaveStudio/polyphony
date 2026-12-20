// All entry points read the same non-executable configuration.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseEnv} from 'node:util';
import {createHash} from 'node:crypto';
const root = import.meta.dirname;
const file = path.join(root, 'polyphony.env');
const env = process.env;
const options = parseEnv(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
for (const key of ['PORT','POLYPHONY_WORKSPACE','POLYPHONY_INIT','POLYPHONY_PROXY',
  'CLAUDE_BIN','CODEX_BIN','WORKBENCH_DATA_DIR','WORKBENCH_CURRENT_CHROME','WORKBENCH_NO_CLAUDE','WORKBENCH_PROTECTED_ROOTS','WORKBENCH_RELAY_DIR']) {
  if (options[key] !== undefined) env[key] ??= options[key].replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, () => os.homedir());
}
if (env.POLYPHONY_PROXY) {
  for (const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY']) {
    env[key] = env[key.toLowerCase()] = env.POLYPHONY_PROXY;
  }
  env.NO_PROXY = env.no_proxy = 'localhost,127.0.0.1,::1';
  env.NODE_USE_ENV_PROXY = '1';
}
export const PORT = Number(env.PORT || 4777);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw Error('PORT 必须是 1 到 65535 之间的整数');
export const WORKSPACE = path.resolve(root, env.POLYPHONY_WORKSPACE || path.join(os.homedir(), 'my-workspace'));
env.POLYPHONY_WORKSPACE = WORKSPACE;
export const DATA_DIR = path.resolve(root, env.WORKBENCH_DATA_DIR || 'data');
env.WORKBENCH_DATA_DIR = DATA_DIR;
// Resolve the nearest existing parent even before first-run initialization.
function canonical(dir) {
  if (fs.existsSync(dir)) return fs.realpathSync(dir);
  const parent = path.dirname(dir);
  if (parent === dir) throw Error('工作区路径不可用');
  return path.join(canonical(parent), path.basename(dir));
}
const key = createHash('sha256').update(canonical(WORKSPACE)).digest('hex').slice(0,24);
export const INDEX_DB = path.join(DATA_DIR, 'index-' + key + '.db');
if (process.argv[2] === '--service' && process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  console.log(JSON.stringify({port:PORT, proxy:env.POLYPHONY_PROXY || ''}));
}
