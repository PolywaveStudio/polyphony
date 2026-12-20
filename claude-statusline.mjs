#!/usr/bin/env node
// Claude Code 状态栏脚本：Claude Code 每次刷新状态栏时把一段 JSON 传进来。
// 这里只取出官方给的额度读数（5 小时、7 天），存到 用量/claude.json 给工作台显示；不读取任何账号凭据。
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.join(import.meta.dirname, '用量', 'claude.json');
let raw = '';
process.stdin.on('data', d => (raw += d));
process.stdin.on('end', () => {
  let j = {};
  try { j = JSON.parse(raw); } catch {}
  const rl = j.rate_limits;
  if (rl && (rl.five_hour || rl.seven_day)) {
    try {
      fs.mkdirSync(path.dirname(OUT), { recursive: true });
      const data = { captured_at: Date.now(), model: j.model?.display_name || '', rate_limits: rl };
      fs.writeFileSync(OUT + '.tmp', JSON.stringify(data, null, 2));
      fs.renameSync(OUT + '.tmp', OUT);
    } catch {}
  }
  // 终端里显示的状态栏文字
  const pct = w => (w && w.used_percentage != null ? Math.round(w.used_percentage) + '%' : '—');
  const parts = [j.model?.display_name, rl ? `5 小时 ${pct(rl.five_hour)}  本周 ${pct(rl.seven_day)}` : ''].filter(Boolean);
  process.stdout.write(parts.join('  ·  '));
});
