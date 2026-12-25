// 心跳节拍 · 双标签页完整一局 E2E（beat-dev 自测）
// 用法：先启动服务器（默认 http://localhost:3888，可用 BASE 覆盖），再 node scripts/beat-duel/smoke-play.mjs
// 行为：A 全 PERFECT 自动打谱；B 以 +55ms 的延迟打（GREAT），且每 9 颗漏 1 颗（MISS）。
// 校验：音乐在 startAt 起播、歌曲时钟与服务端时钟对齐、按键得分、对手比分、曲终结算、结果层。
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:3888';
const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'screenshots/games';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const a = await ctxA.newPage();
const b = await ctxB.newPage();
const errors = [];
for (const [name, page] of [['A', a], ['B', b]]) {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${name}: ${m.text()}`);
    if (m.type() === 'warning' && /beat-duel|duo-arcade/.test(m.text())) errors.push(`${name} warn: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`));
}

const log = (...args) => console.log(...args);

await a.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await a.waitForTimeout(400);
await a.fill('#player-name', '阿桃');
await a.click('[data-action="create-room"]');
await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden);
const code = (await a.textContent('#room-code')).trim();
log('room code:', code);

await b.goto(`${BASE}/?room=${code}`, { waitUntil: 'domcontentloaded' });
await b.waitForTimeout(300);
await b.fill('#player-name', '汽水');
await b.click('[data-action="join-room"]');
await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden);
await a.waitForFunction(() => {
  const s = document.querySelector('#seat-1');
  return s && !s.classList.contains('is-empty');
});
await a.click('[data-action="select-game"][data-game-id="beat-duel"]');
await a.waitForTimeout(250);
await a.click('[data-action="ready"]');
await b.click('[data-action="ready"]');
await a.waitForTimeout(200);

const t0 = Date.now();
await a.click('[data-action="start"]');
await a.waitForFunction(() => !document.querySelector('#screen-game').hidden, null, { timeout: 6000 });
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() !== 'boot', null, { timeout: 6000 });
// Season 2：开局后先 5s 选曲（双方不选 → 默认旧曲）+ 2s READY；预卷结束（startAt）选曲界面才真正可见
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() === 'pick', null, { timeout: 8000 });
await a.waitForFunction(() => document.querySelector('#prelude').hidden && window.__beatDuel.serverElapsed() > 0.2, null, { timeout: 8000 });
const pre = await a.evaluate(() => ({
  phase: window.__beatDuel.phase(),
  pickShown: !document.querySelector('.bd-pick').hidden,
  songs: window.__beatDuel.songs().map((s) => s.id),
  songTime: +window.__beatDuel.songTime().toFixed(2),
  serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
}));
log('pick phase:', JSON.stringify(pre));

// 注入自动打谱器：A 精准（PERFECT），B 延迟 55ms（GREAT）且每 9 颗漏 1 颗
async function installAuto(page, { delaySec, skipEvery }) {
  await page.evaluate(
    ({ delaySec, skipEvery }) => {
      window.__auto = { stop: false, notes: null, idx: 0 };
      const keyFor = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
      const loop = () => {
        if (window.__auto.stop) return;
        const dbg = window.__beatDuel;
        if (dbg) {
          const t = dbg.songTime();
          const chart = dbg.chart();
          const phase = dbg.phase();
          if (chart && t > 0 && phase !== 'over') {
            if (!window.__auto.notes) window.__auto.notes = chart.notes.slice().sort((x, y) => x.t - y.t || x.lane - y.lane);
            const notes = window.__auto.notes;
            while (window.__auto.idx < notes.length && notes[window.__auto.idx].t + delaySec <= t + 0.004) {
              const n = notes[window.__auto.idx++];
              if (skipEvery && n.id % skipEvery === 0) continue;
              const code = keyFor[n.lane];
              window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
              setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true })), 42);
            }
          }
        }
        setTimeout(loop, 4);
      };
      loop();
    },
    { delaySec, skipEvery },
  );
}
await installAuto(a, { delaySec: 0.008, skipEvery: 0 });
await installAuto(b, { delaySec: 0.055, skipEvery: 9 });

// 选曲（5s）+ READY（2s）结束、进入歌曲
await a.waitForFunction(() => window.__beatDuel.songTime() > 0.3, null, { timeout: 14000 });
await a.waitForTimeout(1800); // 倒计时 3/2/1/GO 区间
await a.screenshot({ path: `${OUT}/beat-duel-intro.png` });
await b.screenshot({ path: `${OUT}/beat-duel-intro-b.png` });
log('t≈2.1s:', JSON.stringify(await a.evaluate(() => ({
  songTime: +window.__beatDuel.songTime().toFixed(2),
  serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
  mode: window.__beatDuel.audioMode(),
  overlay: window.__beatDuel.overlay(),
}))));

// 主歌中段
await a.waitForTimeout(9000);
await a.screenshot({ path: `${OUT}/beat-duel-verse.png` });
const mid = await a.evaluate(() => ({
  songTime: +window.__beatDuel.songTime().toFixed(2),
  serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
  own: window.__beatDuel.own(),
  opp: window.__beatDuel.opp(),
}));
log('t≈11s A:', JSON.stringify(mid));
log('t≈11s B:', JSON.stringify(await b.evaluate(() => ({
  songTime: +window.__beatDuel.songTime().toFixed(2),
  serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
  own: window.__beatDuel.own(),
  opp: window.__beatDuel.opp(),
}))));

// 副歌
await a.waitForFunction(() => window.__beatDuel.songTime() > 33, null, { timeout: 30000 });
await a.waitForTimeout(800);
await a.screenshot({ path: `${OUT}/beat-duel-chorus.png` });
await b.screenshot({ path: `${OUT}/beat-duel-chorus-b.png` });
log('chorus:', JSON.stringify(await a.evaluate(() => ({
  songTime: +window.__beatDuel.songTime().toFixed(2),
  serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
  own: window.__beatDuel.own(),
  opp: window.__beatDuel.opp(),
}))));

// 最终副歌
await a.waitForFunction(() => window.__beatDuel.songTime() > 64, null, { timeout: 40000 });
await a.waitForTimeout(700);
await a.screenshot({ path: `${OUT}/beat-duel-final-chorus.png` });
await b.screenshot({ path: `${OUT}/beat-duel-final-chorus-b.png` });
log('final:', JSON.stringify(await a.evaluate(() => ({
  songTime: +window.__beatDuel.songTime().toFixed(2),
  serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
  own: window.__beatDuel.own(),
  opp: window.__beatDuel.opp(),
}))));

// 等曲终（onOver）：先抓 1.4s 内的舞台高光，再等 App 的结算层
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() === 'over', null, { timeout: 40000 });
await a.waitForTimeout(480);
await a.screenshot({ path: `${OUT}/beat-duel-over-highlight.png` });
log('over snapshot:', JSON.stringify(await a.evaluate(() => ({
  phase: window.__beatDuel.phase(),
  songTime: +window.__beatDuel.songTime().toFixed(2),
  resultHidden: document.querySelector('#result-layer').hidden,
}))));
await a.waitForFunction(() => !document.querySelector('#result-layer').hidden, null, { timeout: 6000 }).catch(() => {});
const ended = await a.locator('#result-layer').evaluate((el) => !el.hidden).catch(() => false);
log('ended:', ended, 'wall since start:', ((Date.now() - t0) / 1000).toFixed(1) + 's');
await a.waitForTimeout(900);
await a.screenshot({ path: `${OUT}/beat-duel-result.png` });
await b.screenshot({ path: `${OUT}/beat-duel-result-b.png` });
if (ended) {
  log('title:', (await a.textContent('#result-title')).trim(), '| sub:', (await a.textContent('#result-sub')).trim());
  log('stats:', (await a.textContent('#result-stats')).replace(/\s+/g, ' ').trim());
  log('gameBar:', (await a.textContent('#game-bar-title')).trim());
  const after = await a.evaluate(() => ({
    phase: window.__beatDuel ? window.__beatDuel.phase() : 'gone',
    songTime: window.__beatDuel ? +window.__beatDuel.songTime().toFixed(2) : null,
    silent: window.__beatDuel ? window.__beatDuel.silent() : null,
  }));
  log('after over:', JSON.stringify(after));
  // 结算层 → 回大厅
  await a.click('#result-lobby');
  await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 5000 });
  await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 5000 }).catch(() => {});
  log('back to lobby: A', await a.locator('#screen-lobby').evaluate((el) => !el.hidden), 'B', await b.locator('#screen-lobby').evaluate((el) => !el.hidden));
}
log('console/page errors:', errors.length ? '\n' + errors.slice(0, 14).join('\n---\n') : '(none)');
await browser.close();
