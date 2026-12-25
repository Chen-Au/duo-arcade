// 实机（实时 AudioContext）峰值测量：用 AudioWorklet 在软限幅输出处采样，得到真实播放电平。
// 背景：Chromium 的 DynamicsCompressor 在 OfflineAudioContext 与实时 AudioContext 行为不一致
// （offline 会无故衰减 ~5-7 dB），因此 SFX 响度校准以本脚本的实机测量为准。
// 用法：node scripts/audio/qa/live-levels.mjs [--check]   （QA server 需在 3901 运行；--check 不打印表）
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = path.dirname(fileURLToPath(import.meta.url));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const BASE = process.env.QA_BASE || 'http://127.0.0.1:3901';
const LONG = new Set(['goal', 'ui-victory', 'ui-defeat', 'explode', 'alarm', 'ui-join', 'heartbeat', 'powerup', 'ui-go']);
const MID = new Set(['hit', 'perfect', 'great', 'combo', 'ricochet', 'splash', 'splat', 'dash', 'feint', 'fail', 'spawn', 'ui-error', 'ui-countdown', 'ui-ready', 'ui-copy', 'ui-open', 'ui-close', 'ui-unready', 'tick', 'miss', 'shoot', 'bounce', 'whoosh',
  // Season 2
  'chop', 'sizzle', 'serve', 'coin', 'build', 'upgrade', 'portal']);
const REPS = Number(process.env.REPS || 3);

const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--autoplay-policy=document-user-activation-required', '--mute-audio'] });
const page = await browser.newPage();
page.on('pageerror', (e) => console.error('pageerror', String(e)));
await page.goto(BASE + '/', { waitUntil: 'load' });
await page.waitForFunction(() => window.__audio && window.qa);
await page.click('h1');
await page.waitForFunction(() => window.__audio.ctx && window.__audio.ctx.state === 'running', null, { timeout: 5000 });
await page.waitForTimeout(300);
await page.evaluate(async () => {
  const a = window.__audio; const ctx = a.ctx;
  const code = `
    class Tap extends AudioWorkletProcessor {
      constructor() { super(); this.max = 0;
        this.port.onmessage = (e) => { if (e.data === 'reset') this.max = 0; else if (e.data === 'read') this.port.postMessage(this.max); };
      }
      process(inputs, outputs) {
        const ch = inputs[0];
        if (ch && ch.length) { let m = 0; for (const d of ch) for (let i = 0; i < d.length; i++) { const x = Math.abs(d[i]); if (x > m) m = x; } if (m > this.max) this.max = m; }
        if (outputs[0]) for (const o of outputs[0]) o.fill(0);
        return true;
      }
    }
    registerProcessor('qa-level-tap', Tap);
  `;
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'application/javascript' })));
  const tap = new AudioWorkletNode(ctx, 'qa-level-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
  const z = ctx.createGain(); z.gain.value = 0;
  a._outNode.connect(tap); tap.connect(z); z.connect(ctx.destination);
  window.__lvlTap = tap;
  a.stopMusic();
});
await page.waitForTimeout(900);
const names = await page.evaluate(() => window.__audio.presets);
const rows = [];
for (const name of names) {
  const gap = LONG.has(name) ? 1800 : MID.has(name) ? 1000 : 600;
  const vals = [];
  for (let r = 0; r < REPS; r++) {
    await page.evaluate(() => window.__lvlTap.port.postMessage('reset'));
    await page.waitForTimeout(60);
    await page.evaluate((n) => window.__audio.sfx(n, { gain: 1 }), name);
    await page.waitForTimeout(gap);
    const v = await page.evaluate(() => new Promise((res) => { window.__lvlTap.port.onmessage = (e) => res(e.data); window.__lvlTap.port.postMessage('read'); }));
    vals.push(v);
  }
  vals.sort((a, b) => a - b);
  const median = vals[Math.floor(vals.length / 2)];
  const row = { name, median: +median.toFixed(4), vals: vals.map((v) => +v.toFixed(4)) };
  rows.push(row);
}
const db = (x) => 20 * Math.log10(Math.max(1e-9, x));
console.log('name           live-peak(med)   dBFS    runs');
for (const r of rows) console.log(r.name.padEnd(14), r.median.toFixed(4).padStart(8), db(r.median).toFixed(2).padStart(8), '  ', r.vals.join(', '));
fs.writeFileSync(path.join(OUT_DIR, 'live-levels.json'), JSON.stringify({ at: new Date().toISOString(), reps: REPS, rows }, null, 2));
await browser.close();
