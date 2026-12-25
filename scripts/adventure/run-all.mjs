// 串行跑全部 QA 脚本，汇总退出码。
//   node scripts/adventure/run-all.mjs                 （全部）
//   node scripts/adventure/run-all.mjs --only=selftest-gamepad,input-probe
//   node scripts/adventure/run-all.mjs --skip=e2e-lan
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

const DEFAULT_ORDER = [
  ['selftest-gamepad', 'selftest-gamepad.mjs'],
  ['input-probe', 'input-probe.mjs'],
  ['nav-probe', 'nav-probe.mjs'],
  ['protocol-probe', 'protocol-probe.mjs'],
  ['sim-playthrough', 'sim-playthrough.mjs'],
  ['renderer-probe', 'renderer-probe.mjs'],
  ['smoke', 'smoke.mjs'],
  ['e2e-pure-gamepad', 'e2e-pure-gamepad.mjs'],
  ['e2e-lan', 'e2e-lan.mjs'],
  ['e2e-flow', 'e2e-flow.mjs'],
  ['e2e-misc', 'e2e-misc.mjs'],
];

const args = process.argv.slice(2);
const getList = (name) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3).split(',').map((s) => s.trim()).filter(Boolean) : null;
};
const only = getList('only');
const skip = new Set(getList('skip') || []);
const list = DEFAULT_ORDER.filter(([id, file]) => (only ? only.includes(id) : true) && !skip.has(id) && fs.existsSync(path.join(HERE, file)));

const results = [];
for (const [id, file] of list) {
  console.log(`\n==================== QA ${id} ====================`);
  const t0 = Date.now();
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(HERE, file)], { cwd: ROOT, stdio: 'inherit', env: process.env });
    child.on('exit', (c, signal) => resolve(signal ? 1 : (c ?? 1)));
    child.on('error', (err) => { console.error(err); resolve(1); });
  });
  const ms = Date.now() - t0;
  results.push({ id, file, code, ms });
  console.log(`---- ${id}: exit ${code} · ${(ms / 1000).toFixed(1)}s ----`);
}

console.log('\n==================== QA RUN-ALL SUMMARY ====================');
for (const r of results) console.log(`${r.code === 0 ? 'PASS' : 'FAIL'}  ${r.id.padEnd(22)} exit=${r.code}  ${(r.ms / 1000).toFixed(1)}s`);
const failed = results.filter((r) => r.code !== 0);
console.log(`\n${results.length - failed.length}/${results.length} scripts passed`);
if (failed.length) {
  console.log('失败脚本：' + failed.map((r) => r.id).join(', '));
  process.exitCode = 1;
}
