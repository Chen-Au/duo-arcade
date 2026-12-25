// 心跳节拍 · 再来一局（rematch）E2E：完整打完一局 → 双方点「再来一局」→ 新一局正常起播/计分/无报错
// 用法：node scripts/beat-duel/smoke-rematch.mjs（需先启动服务器；BASE 可覆盖）；约 95s
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://localhost:3888';
const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const ctxA = await browser.newContext({ viewport: { width: 1280, height: 820 } });
const ctxB = await browser.newContext({ viewport: { width: 1280, height: 820 } });
const a = await ctxA.newPage();
const b = await ctxB.newPage();
const errors = [];
for (const [name, page] of [['A', a], ['B', b]]) {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${name}: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`));
}
const log = (...x) => console.log(...x);

async function installAuto(page, delaySec = 0) {
  await page.evaluate((delaySec) => {
    window.__autoNew = (delaySec) => {
      window.__auto = { stop: false, startAt: null, notes: null, idx: 0 };
      const keyFor = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
      const loop = () => {
        if (window.__auto.stop) return;
        const dbg = window.__beatDuel;
        if (dbg) {
          const sa = dbg.startAt();
          if (window.__auto.startAt !== sa) {
            window.__auto.startAt = sa;
            window.__auto.notes = null;
            window.__auto.idx = 0;
          }
          const t = dbg.songTime();
          const chart = dbg.chart();
          if (chart && t > 0 && dbg.phase() !== 'over') {
            if (!window.__auto.notes) window.__auto.notes = chart.notes.slice().sort((x, y) => x.t - y.t || x.lane - y.lane);
            const notes = window.__auto.notes;
            while (window.__auto.idx < notes.length && notes[window.__auto.idx].t + delaySec <= t + 0.004) {
              const n = notes[window.__auto.idx++];
              if (n.t + 0.25 < t) continue;
              const code = keyFor[n.lane];
              window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
              setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true })), 40);
            }
          }
        }
        setTimeout(loop, 4);
      };
      loop();
    };
    window.__autoNew(delaySec);
  }, delaySec);
}

await a.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await a.waitForTimeout(350);
await a.fill('#player-name', '阿桃');
await a.click('[data-action="create-room"]');
await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden);
const code = (await a.textContent('#room-code')).trim();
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
await a.waitForTimeout(200);
await a.click('[data-action="ready"]');
await b.click('[data-action="ready"]');
await a.waitForTimeout(150);
const t0 = Date.now();
await a.click('[data-action="start"]');
await a.waitForFunction(() => !document.querySelector('#screen-game').hidden, null, { timeout: 6000 });
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() !== 'boot', null, { timeout: 6000 });
await installAuto(a, 0);
await installAuto(b, 0.055); // 秒：B 延迟 55ms（GREAT）
// 第一局：先抓 onOver 高光（结果层弹出前），再等结算层
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() === 'over', null, { timeout: 102000 });
await a.waitForTimeout(480);
await a.screenshot({ path: 'screenshots/games/beat-duel-over-highlight-2.png' });
await a.waitForFunction(() => !document.querySelector('#result-layer').hidden, null, { timeout: 8000 });
log('game1 result after', ((Date.now() - t0) / 1000).toFixed(1) + 's:', (await a.textContent('#result-title')).trim(), '|', (await a.textContent('#result-sub')).trim());
const firstStartAt = await a.evaluate(() => window.__beatDuel.startAt());

// 双方点再来一局
await a.waitForTimeout(300);
await a.click('#result-rematch');
await b.waitForTimeout(120);
await b.click('#result-rematch');
// 新一局：等 game:start（结算层隐藏）且新渲染器就绪（startAt 变化）
await a.waitForFunction(() => document.querySelector('#result-layer').hidden && !document.querySelector('#screen-game').hidden, null, { timeout: 12000 });
await a.waitForFunction((prev) => window.__beatDuel && window.__beatDuel.startAt() !== prev && window.__beatDuel.phase() !== 'boot', firstStartAt, { timeout: 8000 });
const second = await a.evaluate((prev) => ({
  newStartAt: window.__beatDuel.startAt() !== prev,
  phase: window.__beatDuel.phase(),
  scheduled: window.__beatDuel.audioScheduled(),
  overlay: window.__beatDuel.overlay(),
  songTime: +window.__beatDuel.songTime().toFixed(2),
  own: window.__beatDuel.own(),
}), firstStartAt);
log('after rematch (pre-start-ish):', JSON.stringify(second));
// 第二局：选曲 5s + READY 2s 后开歌（音乐起点 = 新 startAt + 7s）
await a.waitForFunction(() => window.__beatDuel.songTime() > 4.5, null, { timeout: 17000 });
await a.waitForTimeout(600);
const secondPlay = await a.evaluate(() => ({
  phase: window.__beatDuel.phase(),
  mode: window.__beatDuel.audioMode(),
  scheduled: window.__beatDuel.audioScheduled(),
  songTime: +window.__beatDuel.songTime().toFixed(2),
  serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
  own: window.__beatDuel.own(),
  opp: window.__beatDuel.opp(),
  overlay: window.__beatDuel.overlay(),
}));
const secondB = await b.evaluate(() => ({
  mode: window.__beatDuel.audioMode(),
  songTime: +window.__beatDuel.songTime().toFixed(2),
  own: window.__beatDuel.own(),
}));
log('second game A:', JSON.stringify(secondPlay));
log('second game B:', JSON.stringify(secondB));
const pass =
  second.newStartAt &&
  secondPlay.scheduled &&
  secondPlay.mode === 'audio' &&
  secondPlay.phase === 'playing' &&
  secondPlay.overlay === 'none' &&
  secondPlay.own.score > 0 &&
  secondPlay.opp.score > 0 &&
  secondB.mode === 'audio' &&
  secondB.own.score > 0;
log('PASS(rematch):', pass);
await a.screenshot({ path: 'screenshots/games/beat-duel-rematch-game2.png' });
log('console/page errors:', errors.length ? '\n' + errors.slice(0, 12).join('\n---\n') : '(none)');
await browser.close();
