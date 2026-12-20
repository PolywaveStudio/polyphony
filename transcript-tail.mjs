// T165：会话记录只在末尾追加，大的有几百 MB。这里记住读到哪里，下次只读新增的整行；
// 以前每次轮询都从头读，读的时候其他请求全部排队，切页就会偶尔卡住。
import fs from 'node:fs';

const CHECK = 256; // 续读前核对已读末尾的这些字节；对不上说明文件被重写过，从头再读

async function* chunks(file, start, end) {
  if (end <= start) return;
  for await (const b of fs.createReadStream(file, { start, end: end - 1, highWaterMark: 256 * 1024 })) yield b;
}
async function bytes(file, start, end) {
  const out = []; for await (const b of chunks(file, start, end)) out.push(b); return Buffer.concat(out);
}

// fresh() 建空状态；line(state, buf) 处理一个完整行；done(state) 为真时提前停止。
// 返回 { state, rest }：rest 是末尾还没换行的半行，不计入状态。
export function tailReader({ fresh, line, done = () => false, keep = 12 }) {
  const cache = new Map(), running = new Map();
  async function read(file) {
    const st = await fs.promises.stat(file);
    let c = cache.get(file);
    if (c && done(c.state) && c.ino === st.ino) return { state: c.state, rest: null };
    if (c && (c.ino !== st.ino || st.size < c.offset || !(await bytes(file, c.offset - c.check.length, c.offset)).equals(c.check))) c = null;
    if (!c) c = { ino: st.ino, offset: 0, check: Buffer.alloc(0), state: fresh() };
    cache.delete(file); // 中途出错时不留半截状态
    let held = [], pos = c.offset;
    scan: for await (const chunk of chunks(file, c.offset, st.size)) {
      let from = 0, nl;
      while ((nl = chunk.indexOf(10, from)) >= 0) {
        const part = chunk.subarray(from, nl), row = held.length ? Buffer.concat([...held, part]) : part;
        held = []; from = nl + 1; pos += row.length + 1;
        line(c.state, row);
        if (done(c.state)) break scan;
      }
      if (from < chunk.length) held.push(chunk.subarray(from));
    }
    c.check = await bytes(file, Math.max(0, pos - CHECK), pos); c.offset = pos;
    cache.set(file, c);
    while (cache.size > keep) cache.delete(cache.keys().next().value);
    return { state: c.state, rest: held.length ? Buffer.concat(held) : null };
  }
  // 同一份文件排队读，避免两个请求同时推进同一个状态；use 在轮到自己时同步取用结果
  return (file, use) => {
    const job = (running.get(file) || Promise.resolve()).catch(() => {}).then(() => read(file)).then(use);
    running.set(file, job);
    const clear = () => { if (running.get(file) === job) running.delete(file); };
    job.then(clear, clear);
    return job;
  };
}

// 由脚本（claude -p）创建、从未在 VS Code 打开过：VS Code 列表不显示
const entry = tailReader({
  keep: 200, fresh: () => ({ cli: false, code: false }),
  line: (s, b) => { if (!s.cli && b.includes('"entrypoint":"sdk-cli"')) s.cli = true; if (!s.code && b.includes('"entrypoint":"claude-vscode"')) s.code = true; },
  done: s => s.code,
});
export const scriptOnly = file => entry(file, ({ state }) => state.cli && !state.code).catch(() => false);
