// 心跳节拍 · 手机竖屏（390x844）双标签页 E2E + onOver 高光截图
// A 页：手机视口 + 触控（用 PointerEvent 点按四个轨道触控区）自动打谱；
// B 页：桌面视口，不按键（全 MISS）。
// 用法：BASE 可覆盖地址（默认 http://localhost:3888）；需先启动服务器。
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
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const desk = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const a = await phone.newPage();
const b = await desk.newPage();
const errors = [];
for (const [name, page] of [['phone', a], ['desk', b]]) {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${name}: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`));
}
const log = (...args) => console.log(...args);

await a.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await a.waitForTimeout(500);
await a.fill('#player-name', '小桃');
await a.tap('[data-action="create-room"]');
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
await a.tap('[data-action="select-game"][data-game-id="beat-duel"]');
await a.waitForTimeout(250);
await a.tap('[data-action="ready"]');
await b.click('[data-action="ready"]');
await a.waitForTimeout(250);
await a.tap('[data-action="start"]');
await a.waitForFunction(() => !document.querySelector('#screen-game').hidden, null, { timeout: 6000 });
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() !== 'boot', null, { timeout: 6000 });

// 手机端自动触控打谱：在音符时刻向对应 .bd-pad 派发 pointerdown/up（走真实触控处理路径）
await a.evaluate(() => {
  const keyFor = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
  window.__auto = { stop: false, notes: null, idx: 0 };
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
        while (window.__auto.idx < notes.length && notes[window.__auto.idx].t + 0.006 <= t + 0.004) {
          const n = notes[window.__auto.idx++];
          const pad = document.querySelector(`.bd-pad[data-lane="${n.lane}"]`);
          if (!pad) continue;
          try {
            pad.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 100 + n.id, pointerType: 'touch', button: 0, bubbles: true, cancelable: true }));
            setTimeout(() => pad.dispatchEvent(new PointerEvent('pointerup', { pointerId: 100 + n.id, pointerType: 'touch', button: 0, bubbles: true })), 40);
          } catch {
            const ev = new KeyboardEvent('keydown', { code: keyFor[n.lane], bubbles: true });
            window.dispatchEvent(ev);
            setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: keyFor[n.lane], bubbles: true })), 40);
          }
        }
      }
    }
    setTimeout(loop, 4);
  };
  loop();
});

await a.waitForFunction(() => window.__beatDuel.songTime() > 2.1, null, { timeout: 16000 });
await a.screenshot({ path: `${OUT}/beat-duel-mobile-intro.png` });
await a.waitForFunction(() => window.__beatDuel.songTime() > 11, null, { timeout: 12000 });
await a.screenshot({ path: `${OUT}/beat-duel-mobile-verse.png` });
log('mobile @11s:', JSON.stringify(await a.evaluate(() => ({
  songTime: +window.__beatDuel.songTime().toFixed(2),
  own: window.__beatDuel.own(),
  layout: (() => {
    const L = window.__beatDuel.layout();
    return { W: L.W, H: L.H, fieldW: +L.fieldW.toFixed(1), judgeY: +L.judgeY.toFixed(1), noteH: +L.noteH.toFixed(1), hudH: L.hudH, narrow: L.narrow };
  })(),
}))));
await a.waitForFunction(() => window.__beatDuel.songTime() > 34, null, { timeout: 30000 });
await a.waitForTimeout(400);
await a.screenshot({ path: `${OUT}/beat-duel-mobile-chorus.png` });
log('mobile @34s:', JSON.stringify(await a.evaluate(() => ({
  songTime: +window.__beatDuel.songTime().toFixed(2),
  own: window.__beatDuel.own(),
  opp: window.__beatDuel.opp(),
}))));
await a.waitForFunction(() => window.__beatDuel.songTime() > 66, null, { timeout: 40000 });
await a.waitForTimeout(400);
await a.screenshot({ path: `${OUT}/beat-duel-mobile-final.png` });

// 等 onOver（曲终）→ 立刻抓舞台高光（App 结算层 1.4s 后才出现）
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() === 'over', null, { timeout: 25000 });
await a.waitForTimeout(450);
await a.screenshot({ path: `${OUT}/beat-duel-over-highlight.png` });
log('over snapshot:', JSON.stringify(await a.evaluate(() => ({
  phase: window.__beatDuel.phase(),
  songTime: +window.__beatDuel.songTime().toFixed(2),
  resultHidden: document.querySelector('#result-layer').hidden,
  own: window.__beatDuel.own(),
  opp: window.__beatDuel.opp(),
}))));
await a.waitForFunction(() => !document.querySelector('#result-layer').hidden, null, { timeout: 6000 }).catch(() => {});
await a.waitForTimeout(900);
await a.screenshot({ path: `${OUT}/beat-duel-mobile-result.png` });
const ended = await a.locator('#result-layer').evaluate((el) => !el.hidden);
if (ended) {
  log('title:', (await a.textContent('#result-title')).trim(), '| sub:', (await a.textContent('#result-sub')).trim());
  log('stats:', (await a.textContent('#result-stats')).replace(/\s+/g, ' ').trim());
}
log('console/page errors:', errors.length ? '\n' + errors.slice(0, 12).join('\n---\n') : '(none)');
await browser.close();
