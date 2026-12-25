// Season 2 快速探针：选曲 UI → Neon Pulse → Hold/FEVER 自动打谱 15s，检查报错与状态（不跑完整局）
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:3930';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'screenshots/beat-duel-s2';
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const a = await ctxA.newPage();
const b = await ctxB.newPage();
const errors = [];
for (const [name, page] of [['A', a], ['B', b]]) {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}\n${e.stack || ''}`));
}
const log = (...x) => console.log(...x);

async function installAuto(page, delaySec = 0) {
  await page.evaluate((delaySec) => {
    const st = { startAt: null, notes: null, idx: 0, holds: [], stop: false };
    const keyFor = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
    const loop = () => {
      if (st.stop) return;
      const dbg = window.__beatDuel;
      if (dbg) {
        const sa = dbg.startAt();
        if (st.startAt !== sa) { st.startAt = sa; st.notes = null; st.idx = 0; st.holds = []; }
        const phase = dbg.phase();
        const t = dbg.songTime();
        const chart = dbg.chart();
        if (chart && phase === 'playing' && t > 0) {
          if (!st.notes) st.notes = chart.notes.slice().sort((x, y) => x.t - y.t || x.lane - y.lane);
          const notes = st.notes;
          while (st.idx < notes.length && notes[st.idx].t + delaySec <= t + 0.004) {
            const n = notes[st.idx++];
            if (n.t + 0.25 < t) continue;
            const key = keyFor[n.lane];
            window.dispatchEvent(new KeyboardEvent('keydown', { code: key, bubbles: true }));
            if (n.hold) {
              st.holds.push({ id: n.id, endT: n.t + n.dur, key });
            } else {
              setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: key, bubbles: true })), 42);
            }
          }
          for (let k = 0; k < st.holds.length; k += 1) {
            const h = st.holds[k];
            if (t >= h.endT + 0.02) {
              window.dispatchEvent(new KeyboardEvent('keyup', { code: h.key, bubbles: true }));
              st.holds.splice(k, 1);
              k -= 1;
            }
          }
          const own = dbg.own();
          if (own && own.feverReady) {
            window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
            setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true })), 40);
          }
        }
      }
      setTimeout(loop, 4);
    };
    loop();
  }, delaySec);
}

await a.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await a.waitForTimeout(400);
await a.fill('#player-name', '阿桃');
await a.click('[data-action="create-room"]');
await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden);
const code = (await a.textContent('#room-code')).trim();
await b.goto(`${BASE}/?room=${code}`, { waitUntil: 'domcontentloaded' });
await b.waitForTimeout(300);
await b.fill('#player-name', '汽水');
await b.click('[data-action="join-room"]');
await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden);
await a.waitForFunction(() => { const s = document.querySelector('#seat-1'); return s && !s.classList.contains('is-empty'); });
await a.click('[data-action="select-game"][data-game-id="beat-duel"]');
await a.waitForTimeout(250);
await a.click('#ready-btn');
await b.click('#ready-btn');
await a.waitForTimeout(200);
await a.click('#start-btn');
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() !== 'boot', null, { timeout: 8000 });
// 选曲阶段
await a.waitForFunction(() => window.__beatDuel.phase() === 'pick', null, { timeout: 6000 });
// 关键：选曲界面在 App 预卷（startAt）之后才真正可见/可输入；roomManager 会丢弃 startAt 之前的输入
await a.waitForFunction(() => document.querySelector('#prelude').hidden && window.__beatDuel.serverElapsed() > 0.15, null, { timeout: 8000 });
await a.waitForTimeout(150);
await a.screenshot({ path: `${OUT}/00-pick-nosel.png` });
// 双方按 2 选 Neon Pulse（选曲窗口 5s）
await a.keyboard.press('Digit2');
await b.keyboard.press('Digit2');
await a.waitForTimeout(350);
log('pick snapshot A:', JSON.stringify(await a.evaluate(() => ({
  phase: window.__beatDuel.phase(), songs: window.__beatDuel.songs().map((s) => s.id + ':' + s.holdCount), overlay: window.__beatDuel.overlay(),
  pickCards: document.querySelectorAll('.bd-song').length, pickHidden: document.querySelector('.bd-pick').hidden,
  picked: window.__beatDuel.picked(), selected: window.__beatDuel.selectedSong(), elapsed: +window.__beatDuel.serverElapsed().toFixed(2),
  musicStartIn: undefined,
})))); 
await a.screenshot({ path: `${OUT}/01-pick.png` });
await b.screenshot({ path: `${OUT}/01-pick-b.png` });
// READY + 开歌
await a.waitForFunction(() => window.__beatDuel.songId() === 'neon-pulse', null, { timeout: 6000 });
await a.waitForFunction(() => window.__beatDuel.phase() === 'ready', null, { timeout: 4000 }).catch(() => {});
await a.screenshot({ path: `${OUT}/03-ready.png` });
await a.waitForFunction(() => window.__beatDuel.phase() === 'playing' && window.__beatDuel.songTime() > 0.6, null, { timeout: 8000 });
log('playing:', JSON.stringify(await a.evaluate(() => ({
  phase: window.__beatDuel.phase(), songId: window.__beatDuel.songId(), mode: window.__beatDuel.audioMode(), scheduled: window.__beatDuel.audioScheduled(),
  t: +window.__beatDuel.songTime().toFixed(2), srvElapsed: +window.__beatDuel.serverElapsed().toFixed(2), notes: window.__beatDuel.chart()?.notes?.length,
  holds: window.__beatDuel.chart()?.notes?.filter((n) => n.hold).length, overlay: window.__beatDuel.overlay(),
  pickHidden: document.querySelector('.bd-pick').hidden, readyHidden: document.querySelector('.bd-ready').hidden,
  own: window.__beatDuel.own(),
}))));
await installAuto(a, 0);
await installAuto(b, 0.055);
await a.waitForFunction(() => window.__beatDuel.songTime() > 12, null, { timeout: 20000 });
await a.waitForTimeout(1200);
await a.screenshot({ path: `${OUT}/04-playing-hold.png` });
await b.screenshot({ path: `${OUT}/04-playing-hold-b.png` });
log('A @13s:', JSON.stringify(await a.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own(), holdInfo: window.__beatDuel.holdInfo(), opp: window.__beatDuel.opp(), feverLayer: window.__beatDuel.feverLayer(), overlay: window.__beatDuel.overlay() }))));
log('B @13s:', JSON.stringify(await b.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own(), feverLayer: window.__beatDuel.feverLayer() }))));
// 到副歌
await a.waitForFunction(() => window.__beatDuel.songTime() > 31, null, { timeout: 30000 });
await a.waitForTimeout(900);
await a.screenshot({ path: `${OUT}/05-chorus-fever.png` });
await b.screenshot({ path: `${OUT}/05-chorus-fever-b.png` });
log('A @31s:', JSON.stringify(await a.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own(), opp: window.__beatDuel.opp(), feverLayer: window.__beatDuel.feverLayer() }))));
log('A resultSoFar:', JSON.stringify(await a.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), oppSnapshot: window.__beatDuel.opp() }))));
log('errors:', errors.length ? '\n' + errors.slice(0, 12).join('\n---\n') : '(none)');
await browser.close();
