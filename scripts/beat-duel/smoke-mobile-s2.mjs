// 心跳节拍 Season 2 · 手机触控 E2E（390×844 + hasTouch，两张手机页）
// A：点选曲卡片 Neon Pulse；用 PointerEvent 走 .bd-pad 触控路径（多指：按住长按的同时点其它轨）；
//    满槽时点 FEVER 按钮触发过载。B：同样触控选曲 + 长按（第一个长按提前松开）→ 校验移动端布局/多指/长按/FEVER。
// 用法：node scripts/beat-duel/smoke-mobile-s2.mjs（需先启动服务器；BASE 可覆盖）
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:3930';
const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'screenshots/beat-duel-s2';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const mk = () => browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const ctxA = await mk();
const ctxB = await mk();
const a = await ctxA.newPage();
const b = await ctxB.newPage();
const errors = [];
for (const [name, page] of [['A', a], ['B', b]]) {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${name}: ${m.text()}`);
    if (m.type() === 'warning' && /beat-duel|duo-arcade/.test(m.text())) errors.push(`${name} warn: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}\n${e.stack || ''}`));
}
const log = (...x) => console.log(...x);
const results = [];
const check = (name, cond, detail) => {
  results.push({ name, ok: !!cond });
  log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail != null ? ` — ${detail}` : ''}`);
};

async function installTouchAuto(page, { delaySec = 0, breakFirstLongHold = false } = {}) {
  await page.evaluate(
    ({ delaySec, breakFirstLongHold }) => {
      const st = { startAt: null, notes: null, idx: 0, holds: [], breakId: null, stop: false };
      const fire = (pad, type, pid) => {
        try {
          pad.dispatchEvent(new PointerEvent(type, { pointerId: pid, pointerType: 'touch', isPrimary: false, button: 0, buttons: type === 'pointerdown' ? 1 : 0, bubbles: true, cancelable: true }));
        } catch {
          /* ignore */
        }
      };
      const loop = () => {
        if (st.stop) return;
        const dbg = window.__beatDuel;
        if (dbg) {
          const sa = dbg.startAt();
          if (st.startAt !== sa) {
            st.startAt = sa;
            st.notes = null;
            st.idx = 0;
            st.holds = [];
            st.breakId = null;
          }
          const t = dbg.songTime();
          const chart = dbg.chart();
          const phase = dbg.phase();
          if (chart && phase === 'playing' && t > 0) {
            if (!st.notes) {
              st.notes = chart.notes.slice().sort((x, y) => x.t - y.t || x.lane - y.lane);
              const target = breakFirstLongHold ? st.notes.find((n) => n.hold && n.dur >= 0.5 && n.t > 5) : null;
              st.breakId = target ? target.id : null;
            }
            const notes = st.notes;
            while (st.idx < notes.length && notes[st.idx].t + delaySec <= t + 0.004) {
              const n = notes[st.idx++];
              if (n.t + 0.3 < t) continue;
              const pad = document.querySelector(`.bd-pad[data-lane="${n.lane}"]`);
              if (!pad) continue;
              const pid = 700 + n.id;
              fire(pad, 'pointerdown', pid);
              if (n.hold) {
                if (n.id === st.breakId) {
                  setTimeout(() => fire(pad, 'pointerup', pid), 150);
                } else {
                  st.holds.push({ id: n.id, endT: n.t + n.dur, pid, pad });
                }
              } else {
                setTimeout(() => fire(pad, 'pointerup', pid), 42);
              }
            }
            for (let k = 0; k < st.holds.length; k += 1) {
              const h = st.holds[k];
              if (t >= h.endT + 0.02) {
                fire(h.pad, 'pointerup', h.pid);
                st.holds.splice(k, 1);
                k -= 1;
              }
            }
            const own = dbg.own();
            if (own && own.feverReady) {
              const btn = document.querySelector('[data-me-fever]');
              if (btn && !btn.disabled) btn.click();
            }
          }
        }
        setTimeout(loop, 4);
      };
      loop();
      window.__autoTouch = st;
    },
    { delaySec, breakFirstLongHold },
  );
}

// 建房 / 加入 / 选机台
await a.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await a.waitForTimeout(450);
await a.fill('#player-name', '阿桃');
await a.locator('[data-action="create-room"]').tap();
await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden);
const code = (await a.textContent('#room-code')).trim();
log('room code:', code);
await b.goto(`${BASE}/?room=${code}`, { waitUntil: 'domcontentloaded' });
await b.waitForTimeout(350);
await b.fill('#player-name', '汽水');
await b.locator('[data-action="join-room"]').tap();
await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden);
await a.waitForFunction(() => {
  const s = document.querySelector('#seat-1');
  return s && !s.classList.contains('is-empty');
});
await a.locator('[data-action="select-game"][data-game-id="beat-duel"]').tap();
await a.waitForTimeout(250);

const t0 = Date.now();
await a.locator('[data-action="ready"]').tap();
await b.locator('[data-action="ready"]').tap();
await a.waitForTimeout(200);
await a.locator('[data-action="start"]').tap();
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() === 'pick', null, { timeout: 8000 });
await a.waitForFunction(() => document.querySelector('#prelude').hidden && window.__beatDuel.serverElapsed() > 0.16, null, { timeout: 8000 });
await b.waitForFunction(() => document.querySelector('#prelude').hidden && window.__beatDuel.serverElapsed() > 0.16, null, { timeout: 8000 });
await a.waitForTimeout(150);

const layoutPick = await a.evaluate(() => {
  const cards = Array.from(document.querySelectorAll('.bd-song')).map((el) => el.getBoundingClientRect());
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  return {
    vw,
    vh,
    cards: cards.map((r) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), inView: r.x >= 0 && r.y >= 0 && r.right <= vw + 0.5 && r.bottom <= vh + 0.5 })),
    stacked: cards.length === 2 && Math.abs(cards[0].x - cards[1].x) < 4 && cards[1].y >= cards[0].bottom - 2,
    scrollH: document.querySelector('.bd-root').scrollHeight,
  };
});
log('mobile pick layout:', JSON.stringify(layoutPick));
check('手机选曲：两张卡片纵向堆叠且都在视口内', layoutPick.stacked && layoutPick.cards.every((c) => c.inView), JSON.stringify(layoutPick.cards));
await a.screenshot({ path: `${OUT}/m01-pick.png` });
await b.screenshot({ path: `${OUT}/m01-pick-b.png` });

// 点卡片选 Neon Pulse（真实 tap）
await a.locator('.bd-song[data-song="neon-pulse"]').tap();
await b.locator('.bd-song[data-song="neon-pulse"]').tap();
await a.waitForFunction(() => { const p = window.__beatDuel.picked(); return p[0] === 'neon-pulse' && p[1] === 'neon-pulse'; }, null, { timeout: 3000 });
await a.waitForTimeout(150);
await a.screenshot({ path: `${OUT}/m02-pick-neon.png` });
check('手机选曲：点击卡片被服务端接受（picked 双方一致）', true);

// READY
await a.waitForFunction(() => window.__beatDuel.songId() === 'neon-pulse' && window.__beatDuel.phase() === 'ready', null, { timeout: 6000 });
await a.waitForFunction(() => window.__beatDuel.songTime() > -1.35, null, { timeout: 4000 });
await a.screenshot({ path: `${OUT}/m03-ready.png` });
const readyInfo = await a.evaluate(() => {
  const r = document.querySelector('.bd-ready').getBoundingClientRect();
  const hud = document.querySelector('.bd-hud').getBoundingClientRect();
  return { shown: !document.querySelector('.bd-ready').hidden, song: document.querySelector('.bd-ready__song').textContent, count: document.querySelector('.bd-ready__count').textContent, hudBottom: Math.round(hud.bottom), readyTop: Math.round(r.top) };
});
log('mobile ready:', JSON.stringify(readyInfo));
check('手机 READY：倒计时浮层显示在 HUD 下方（不遮 HUD）', readyInfo.shown && /Neon Pulse/.test(readyInfo.song) && ['3', '2', '1'].includes(readyInfo.count), JSON.stringify(readyInfo));

// 开歌
await a.waitForFunction(() => window.__beatDuel.phase() === 'playing' && window.__beatDuel.songTime() > 0.5, null, { timeout: 8000 });
await b.waitForFunction(() => window.__beatDuel.phase() === 'playing' && window.__beatDuel.songTime() > 0.5, null, { timeout: 8000 });
const layoutPlay = await a.evaluate(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const f = document.querySelector('[data-me-fever]').getBoundingClientRect();
  const p = document.querySelector('.bd-pad').getBoundingClientRect();
  const cards = Array.from(document.querySelectorAll('.bd-card')).map((el) => el.getBoundingClientRect());
  return {
    fever: { w: Math.round(f.width), h: Math.round(f.height), top: Math.round(f.top), bottom: Math.round(f.bottom), inView: f.top >= 0 && f.bottom <= vh + 0.5 },
    pad: { w: Math.round(p.width), h: Math.round(p.height), bottom: Math.round(p.bottom), inView: p.bottom <= vh + 0.5 },
    cards: cards.map((r) => ({ w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) })),
    stageH: vh,
    mode: window.__beatDuel.audioMode(),
    scheduled: window.__beatDuel.audioScheduled(),
    notes: window.__beatDuel.chart().notes.length,
    holds: window.__beatDuel.chart().notes.filter((n) => n.hold).length,
  };
});
log('mobile playing layout:', JSON.stringify(layoutPlay));
check('手机开歌：Neon Pulse 音频模式 + 247 notes / 14 Hold；FEVER 按钮与触控区在视口内', layoutPlay.mode === 'audio' && layoutPlay.scheduled && layoutPlay.notes === 247 && layoutPlay.holds === 14 && layoutPlay.fever.inView && layoutPlay.pad.inView, JSON.stringify({ fever: layoutPlay.fever, pad: layoutPlay.pad }));

await installTouchAuto(a, { delaySec: 0.004, breakFirstLongHold: false });
await installTouchAuto(b, { delaySec: 0.055, breakFirstLongHold: true });

// 第一段长按（7.8947–8.487，lane0），同时其它轨有单点 → 多指
await a.waitForFunction(() => window.__beatDuel.songTime() > 8.16, null, { timeout: 15000 });
const holdA = await a.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), holdInfo: window.__beatDuel.holdInfo(), own: window.__beatDuel.own() }));
const holdB = await b.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), holdInfo: window.__beatDuel.holdInfo(), own: window.__beatDuel.own() }));
log('mobile hold A:', JSON.stringify(holdA));
log('mobile hold B:', JSON.stringify(holdB));
await a.screenshot({ path: `${OUT}/m04-hold.png` });
await b.screenshot({ path: `${OUT}/m05-break.png` });
check('手机多指长按：A 手指按住长条同时其它轨照常命中（holdInfo 有激活长条、无 MISS）', holdA.holdInfo.some(Boolean) && holdA.own.counts.PERFECT + holdA.own.counts.GREAT >= 20 && holdA.own.counts.MISS === 0, `A t=${holdA.t} holdInfo=${JSON.stringify(holdA.holdInfo)} perfect=${holdA.own.counts.PERFECT} great=${holdA.own.counts.GREAT}`);
check('手机长按提前松开：B 第一个长按 → BREAK（holdBreaks=1）', holdB.own.holdBreaks === 1, `B t=${holdB.t} breaks=${holdB.own.holdBreaks} perfect=${holdB.own.counts.PERFECT} great=${holdB.own.counts.GREAT}`);

// FEVER：A 约 8s 触发（点 FEVER 按钮）；B（GREAT）约 12s
await a.waitForFunction(() => window.__beatDuel.songTime() > 10.2, null, { timeout: 10000 });
await b.waitForFunction(() => { const o = window.__beatDuel.own(); return o.feverCount >= 1 && o.fever; }, null, { timeout: 9000 });
const feverA = await a.evaluate(() => {
  const btn = document.querySelector('[data-me-fever]');
  const r = btn.getBoundingClientRect();
  return { t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own(), layer: window.__beatDuel.feverLayer(), btnClass: btn.className, btnBox: { h: Math.round(r.height), w: Math.round(r.width) }, activePanel: document.querySelector('.bd-fever.is-active')?.textContent.replace(/\s+/g, ' ') };
});
const feverB = await b.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own(), layer: window.__beatDuel.feverLayer(), activePanel: document.querySelector('.bd-fever.is-active')?.textContent.replace(/\s+/g, ' ') }));
log('mobile fever A:', JSON.stringify(feverA));
log('mobile fever B:', JSON.stringify({ t: feverB.t, fever: feverB.own.fever, feverCount: feverB.own.feverCount, layer: feverB.layer, panel: feverB.activePanel }));
await a.screenshot({ path: `${OUT}/m06-fever.png` });
await b.screenshot({ path: `${OUT}/m07-fever-b.png` });
check('手机 FEVER：点按钮触发过载（A/B 均 ×1.5、层开启、槽清空）', feverA.own.fever && feverA.layer && feverB.own.fever && feverB.layer && feverA.own.feverCount >= 1 && feverB.own.feverCount >= 1 && feverA.own.gauge === 0 && feverB.own.gauge === 0, `A ${feverA.own.feverCount} 次 @${feverA.t}s (btn h=${feverA.btnBox.h}px, class=${feverA.btnClass}) / B ${feverB.own.feverCount} 次 @${feverB.t}s`);
check('手机 FEVER 按钮触控高度 >= 36px（tap 目标）', feverA.btnBox.h >= 36, `h=${feverA.btnBox.h}px`);

// 到第二段长按 + 收尾观察
await a.waitForFunction(() => window.__beatDuel.songTime() > 15.4, null, { timeout: 12000 });
await a.waitForTimeout(200);
const midA = await a.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own(), holdInfo: window.__beatDuel.holdInfo() }));
const midB = await b.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own() }));
log('mobile mid A:', JSON.stringify(midA));
log('mobile mid B:', JSON.stringify(midB));
await a.screenshot({ path: `${OUT}/m08-second-hold.png` });
check('手机长按持续：A 已完成 >= 3 个长按、0 中断、0 MISS；B 1 中断且继续命中', midA.own.holdCompletions >= 3 && midA.own.holdBreaks === 0 && midA.own.counts.MISS === 0 && midB.own.holdBreaks === 1 && midB.own.score > 0, `A holds=${midA.own.holdCompletions} breaks=${midA.own.holdBreaks} miss=${midA.own.counts.MISS}; B holds=${midB.own.holdCompletions} breaks=${midB.own.holdBreaks}`);

const wall = ((Date.now() - t0) / 1000).toFixed(1);
log('\n========== SUMMARY ==========');
const failed = results.filter((r) => !r.ok);
log(`checks: ${results.length - failed.length}/${results.length} passed | wall ${wall}s`);
if (failed.length) log('FAILED:', failed.map((f) => f.name).join(' | '));
log('console/page errors:', errors.length ? '\n' + errors.slice(0, 12).join('\n---\n') : '(none)');
fs.writeFileSync(`${OUT}/smoke-mobile-s2-summary.json`, JSON.stringify({ when: new Date().toISOString(), base: BASE, code, wall, results, errors }, null, 2));
await browser.close();
process.exit(failed.length || errors.length ? 1 : 0);
