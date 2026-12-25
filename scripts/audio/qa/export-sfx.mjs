// 离线渲染全部 SFX 并导出 WAV，便于用 Python 做频谱/时长复核或人工试听。
// 用法：node scripts/audio/qa/export-sfx.mjs [outDir]   （需要 QA server 已在 3901 运行）
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.QA_BASE || 'http://127.0.0.1:3901';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'duo-sfx'));
const ONLY = (process.env.SFX_ONLY || '').split(',').filter(Boolean);

const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--autoplay-policy=document-user-activation-required', '--mute-audio'] });
const page = await browser.newPage();
await page.goto(BASE + '/', { waitUntil: 'load' });
await page.waitForFunction(() => window.__audio && window.qa);
await page.click('h1');
await page.waitForFunction(() => window.__audio.ctx && window.__audio.ctx.state === 'running', null, { timeout: 5000 }).catch(() => {});
fs.mkdirSync(OUT, { recursive: true });
const names = await page.evaluate(() => window.__audio.presets);
const list = ONLY.length ? names.filter((n) => ONLY.includes(n)) : names;
const seconds = { goal: 2.8, 'ui-victory': 2.8, 'ui-defeat': 2.6, gunshot: 2.0, explode: 2.0, alarm: 2.0, heartbeat: 1.8,
  // Season 2
  chop: 0.9, sizzle: 1.6, serve: 1.2, coin: 0.9, build: 0.9, upgrade: 1.4, portal: 1.4 };
for (const name of list) {
  const b64 = await page.evaluate(async ([n, sec]) => await window.qa.renderWavB64(n, { seconds: sec, sampleRate: 32000 }), [name, seconds[name] || 1.8]);
  if (!b64) { console.log('skip', name); continue; }
  fs.writeFileSync(path.join(OUT, name + '.wav'), Buffer.from(b64, 'base64'));
}
console.log(`exported ${list.length} sfx wav -> ${OUT}`);
await browser.close();
