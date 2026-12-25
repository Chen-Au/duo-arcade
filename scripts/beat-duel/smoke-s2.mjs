// 心跳节拍 Season 2 完整 E2E（双标签，自己的服务器；默认 http://localhost:3930，可用 BASE 覆盖）
// 场景 A：双方选《Neon Pulse》→ READY → 全曲：A 全 PERFECT + 14 Hold 全部完成 + FEVER；
//         B 延迟 55ms（GREAT）+ 第一个长按住提前松开（BREAK 1 次，其余 13 个完成）+ FEVER。
//         校验：曲名/难度/长按成功/中断/FEVER 触发/准确率/分数/结算层/事件分数与 debug own 一致。
// 场景 B：回到大厅再来一局，A 选第一首、B 选 Neon Pulse（不一致）→ 必须回落到默认《Heartbeat Overdrive》，
//         谱面 179 notes、无 Hold；开歌后即可命中。
// 用法：node scripts/beat-duel/smoke-s2.mjs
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
  page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}\n${e.stack || ''}`));
}
const log = (...x) => console.log(...x);
const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond });
  log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail != null ? ` — ${detail}` : ''}`);
}

/** 自动打谱（S2）：支持 Hold（按住到尾端）、提前松开指定 Hold（BREAK）、FEVER（满槽按 Space）。 */
async function installAuto(page, { delaySec = 0, breakFirstLongHold = false } = {}) {
  await page.evaluate(
    ({ delaySec, breakFirstLongHold }) => {
      const st = { startAt: null, notes: null, idx: 0, holds: [], breakId: null, stop: false };
      const keyFor = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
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
          const phase = dbg.phase();
          const t = dbg.songTime();
          const chart = dbg.chart();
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
              const key = keyFor[n.lane];
              window.dispatchEvent(new KeyboardEvent('keydown', { code: key, bubbles: true }));
              if (n.hold) {
                if (n.id === st.breakId) {
                  // 提前松开：约 0.15s 后抬键（hold 时长 0.59s，提前 ~0.44s → BREAK）
                  setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: key, bubbles: true })), 150);
                } else {
                  st.holds.push({ id: n.id, endT: n.t + n.dur, key });
                }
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
      window.__autoS2 = st;
    },
    { delaySec, breakFirstLongHold },
  );
}

async function toLobbyAndReady() {
  await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 8000 });
  await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 8000 }).catch(() => {});
  // 确认机台仍是 beat-duel（回到大厅后保留选择），必要时重选
  const selected = await a.evaluate(() => {
    const el = document.querySelector('[data-action="select-game"][data-game-id="beat-duel"]');
    return !!(el && el.classList.contains('is-selected'));
  });
  if (!selected) {
    await a.click('[data-action="select-game"][data-game-id="beat-duel"]');
    await a.waitForTimeout(250);
  }
  await a.click('[data-action="ready"]');
  await b.click('[data-action="ready"]');
  await a.waitForTimeout(250);
  await a.click('[data-action="start"]');
  await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() === 'pick', null, { timeout: 8000 });
  await a.waitForFunction(() => document.querySelector('#prelude').hidden && window.__beatDuel.serverElapsed() > 0.16, null, { timeout: 8000 });
  await b.waitForFunction(() => document.querySelector('#prelude').hidden && window.__beatDuel.serverElapsed() > 0.16, null, { timeout: 8000 });
}

// ===========================================================================
// 场景 A：双方选 Neon Pulse，完整一局（Hold + BREAK + FEVER）
// ===========================================================================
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

const t0 = Date.now();
await a.click('[data-action="ready"]');
await b.click('[data-action="ready"]');
await a.waitForTimeout(200);
await a.click('[data-action="start"]');
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() === 'pick', null, { timeout: 8000 });
await a.waitForFunction(() => document.querySelector('#prelude').hidden && window.__beatDuel.serverElapsed() > 0.16, null, { timeout: 8000 });
await b.waitForFunction(() => document.querySelector('#prelude').hidden && window.__beatDuel.serverElapsed() > 0.16, null, { timeout: 8000 });
await a.waitForTimeout(120);
const pick0 = await a.evaluate(() => ({
  phase: window.__beatDuel.phase(),
  pickShown: !document.querySelector('.bd-pick').hidden,
  cards: document.querySelectorAll('.bd-song').length,
  songs: window.__beatDuel.songs().map((s) => `${s.id}:${s.holdCount}`),
  overlay: window.__beatDuel.overlay(),
}));
check('选曲界面出现（2 张卡片，旧曲无 Hold / 新曲 14 Hold）', pick0.phase === 'pick' && pick0.pickShown && pick0.cards === 2, JSON.stringify(pick0));
await a.screenshot({ path: `${OUT}/10-pick.png` });
await b.screenshot({ path: `${OUT}/10-pick-b.png` });

// 双方按 2 选 Neon Pulse
await a.keyboard.press('Digit2');
await b.keyboard.press('Digit2');
await a.waitForFunction(() => { const p = window.__beatDuel.picked(); return p[0] === 'neon-pulse' && p[1] === 'neon-pulse'; }, null, { timeout: 3000 });
await a.waitForTimeout(150);
await a.screenshot({ path: `${OUT}/11-pick-neon.png` });
await b.screenshot({ path: `${OUT}/11-pick-neon-b.png` });
check('双方选曲被服务端接受（picked=[neon-pulse, neon-pulse]）', true);

// READY 3-2-1
await a.waitForFunction(() => window.__beatDuel.songId() === 'neon-pulse' && window.__beatDuel.phase() === 'ready', null, { timeout: 6000 });
await a.waitForFunction(() => window.__beatDuel.songTime() > -1.4, null, { timeout: 4000 });
await a.screenshot({ path: `${OUT}/12-ready.png` });
const ready = await a.evaluate(() => ({
  t: +window.__beatDuel.songTime().toFixed(2),
  songId: window.__beatDuel.songId(),
  readyShown: !document.querySelector('.bd-ready').hidden,
  pickHidden: document.querySelector('.bd-pick').hidden,
  readyText: document.querySelector('.bd-ready__song').textContent,
}));
check('选曲结算 → READY（歌曲=Neon Pulse，READY 浮层显示）', ready.songId === 'neon-pulse' && ready.readyShown && ready.pickHidden, JSON.stringify(ready));

// 开歌
await a.waitForFunction(() => window.__beatDuel.phase() === 'playing' && window.__beatDuel.songTime() > 0.5, null, { timeout: 8000 });
await b.waitForFunction(() => window.__beatDuel.phase() === 'playing' && window.__beatDuel.songTime() > 0.5, null, { timeout: 8000 });
const play0 = await a.evaluate(() => ({
  songId: window.__beatDuel.songId(),
  mode: window.__beatDuel.audioMode(),
  scheduled: window.__beatDuel.audioScheduled(),
  t: +window.__beatDuel.songTime().toFixed(2),
  srvElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
  notes: window.__beatDuel.chart().notes.length,
  holds: window.__beatDuel.chart().notes.filter((n) => n.hold).length,
  readyHidden: document.querySelector('.bd-ready').hidden,
  musicStartAt: window.__beatDuel.musicStartAt(),
}));
check(
  '新曲开歌：音频模式、音乐起点=startAt+7s（5s 选曲 + 2s READY）、247 notes / 14 Hold',
  play0.songId === 'neon-pulse' && play0.mode === 'audio' && play0.scheduled && play0.notes === 247 && play0.holds === 14 && play0.readyHidden && play0.srvElapsed - play0.t > 6.2 && play0.srvElapsed - play0.t < 7.5,
  JSON.stringify(play0),
);

await installAuto(a, { delaySec: 0.004, breakFirstLongHold: false });
await installAuto(b, { delaySec: 0.055, breakFirstLongHold: true });

// 第二段 Hold（约 11.45–12.04s，lane3）：A 正在按住；B 第一个长按已在 8s 处提前松开（BREAK）
await a.waitForFunction(() => window.__beatDuel.songTime() > 11.52, null, { timeout: 15000 });
const holdMid = await a.evaluate(() => ({
  t: +window.__beatDuel.songTime().toFixed(2),
  holdInfo: window.__beatDuel.holdInfo(),
  own: window.__beatDuel.own(),
  opp: window.__beatDuel.opp(),
}));
log('hold mid A:', JSON.stringify(holdMid));
const holdB = await b.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own(), holdInfo: window.__beatDuel.holdInfo() }));
log('hold mid B:', JSON.stringify(holdB));
await a.screenshot({ path: `${OUT}/13-hold.png` });
await b.screenshot({ path: `${OUT}/13-hold-b.png` });
check(
  'Hold 进行中：A 有激活长条（按住中），且已有 Hold 完成；B 第一个长按已提前松开（holdBreaks=1）',
  holdB.own.holdBreaks === 1 && holdMid.holdInfo.some(Boolean) && holdMid.own.holdCompletions >= 1,
  `A holdInfo=${JSON.stringify(holdMid.holdInfo)} B holdBreaks=${holdB.own.holdBreaks}`,
);

// FEVER：A 约 8s 满槽触发；B 为 GREAT（+3/颗）且断按扣 8，约 12s 触发 —— 等两边都进入过载再断言
await a.waitForFunction(() => window.__beatDuel.songTime() > 10.4, null, { timeout: 10000 });
await b.waitForFunction(() => { const o = window.__beatDuel.own(); return o.feverCount >= 1 && o.fever; }, null, { timeout: 8000 });
await a.waitForFunction(() => { const o = window.__beatDuel.own(); return o.fever; }, null, { timeout: 3000 });
const feverA = await a.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own(), feverLayer: window.__beatDuel.feverLayer(), opp: window.__beatDuel.opp(), panel: document.querySelector('.bd-fever.is-active')?.textContent.replace(/\s+/g, ' ') }));
const feverB = await b.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own(), feverLayer: window.__beatDuel.feverLayer() }));
log('fever A:', JSON.stringify(feverA));
log('fever B:', JSON.stringify({ t: feverB.t, own: feverB.own, feverLayer: feverB.feverLayer }));
await a.screenshot({ path: `${OUT}/14-fever.png` });
await b.screenshot({ path: `${OUT}/14-fever-b.png` });
check('FEVER 触发：A/B 均进入过载（×1.5、feverLayer 开启、槽清空）', feverA.own.fever && feverA.feverLayer && feverB.own.fever && feverB.feverLayer && feverA.own.feverCount >= 1 && feverB.own.feverCount >= 1 && feverA.own.gauge === 0 && feverB.own.gauge === 0, `A ${feverA.own.feverCount} 次 @t=${feverA.t}s / B ${feverB.own.feverCount} 次 @t=${feverB.t}s`);

// 中段：等连击/长按继续累计
await a.waitForFunction(() => window.__beatDuel.songTime() > 31, null, { timeout: 30000 });
await a.waitForTimeout(300);
const midA = await a.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own(), opp: window.__beatDuel.opp() }));
const midB = await b.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own() }));
log('mid A:', JSON.stringify(midA));
log('mid B:', JSON.stringify(midB));
check('中段：A 无 MISS/Hold 中断，B 有 1 次 Hold 中断且继续命中', midA.own.counts.MISS === 0 && midA.own.holdBreaks === 0 && midA.own.holdCompletions >= 3 && midB.own.holdBreaks === 1 && midB.own.holdCompletions >= 3 && midB.own.score > 0, `A perfect=${midA.own.counts.PERFECT} holds=${midA.own.holdCompletions}; B great=${midB.own.counts.GREAT} breaks=${midB.own.holdBreaks}`);

// 最终副歌（约 56.5s）
await a.waitForFunction(() => window.__beatDuel.songTime() > 56.5, null, { timeout: 32000 });
await a.waitForTimeout(700);
await a.screenshot({ path: `${OUT}/15-final-chorus.png` });
await b.screenshot({ path: `${OUT}/15-final-chorus-b.png` });
const finalA = await a.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own() }));
log('final A:', JSON.stringify(finalA));

// 曲终高光 + 结算层
await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() === 'over', null, { timeout: 25000 });
await a.waitForTimeout(420);
await a.screenshot({ path: `${OUT}/16-over-highlight.png` });
const overA = await a.evaluate(() => ({ own: window.__beatDuel.own(), phase: window.__beatDuel.phase(), overSongTime: +window.__beatDuel.songTime().toFixed(2), resultHidden: document.querySelector('#result-layer').hidden }));
const overB = await b.evaluate(() => ({ own: window.__beatDuel.own(), phase: window.__beatDuel.phase() }));
log('over A:', JSON.stringify(overA));
log('over B:', JSON.stringify(overB));
check(
  '曲终：A 全 PERFECT / 14 Hold 完成 / 0 中断；B 1 次中断 / 13 Hold 完成；均触发 FEVER',
  overA.phase === 'over' && overA.own.counts.MISS === 0 && overA.own.holdCompletions === 14 && overA.own.holdBreaks === 0 && overA.own.feverCount >= 1 && overB.own.holdBreaks === 1 && overB.own.holdCompletions === 13 && overB.own.feverCount >= 1,
  `A ${JSON.stringify({ p: overA.own.counts.PERFECT, g: overA.own.counts.GREAT, holds: overA.own.holdCompletions, breaks: overA.own.holdBreaks, fever: overA.own.feverCount, score: overA.own.score })} / B ${JSON.stringify({ g: overB.own.counts.GREAT, holds: overB.own.holdCompletions, breaks: overB.own.holdBreaks, fever: overB.own.feverCount, score: overB.own.score })}`,
);
check('曲终：A 全 PERFECT（247）且无 GREAT/GOOD/MISS；B 无 MISS（判定未丢）', overA.own.counts.PERFECT === 247 && overA.own.counts.GREAT === 0 && overA.own.counts.GOOD === 0 && overB.own.counts.MISS === 0 && overB.own.counts.PERFECT + overB.own.counts.GREAT + overB.own.counts.GOOD === 247, `A ${JSON.stringify(overA.own.counts)} / B ${JSON.stringify(overB.own.counts)}`);
check('曲终：A 分数 > B 分数（含 FEVER/Hold 加成）', overA.own.score > overB.own.score, `${overA.own.score} vs ${overB.own.score}`);

await a.waitForFunction(() => !document.querySelector('#result-layer').hidden, null, { timeout: 8000 }).catch(() => {});
const ended = await a.locator('#result-layer').evaluate((el) => !el.hidden).catch(() => false);
const wall = ((Date.now() - t0) / 1000).toFixed(1);
log('result layer shown:', ended, '| wall since start:', wall + 's');
await a.waitForTimeout(700);
await a.screenshot({ path: `${OUT}/17-result.png` });
await b.screenshot({ path: `${OUT}/17-result-b.png` });
let statsText = '';
let titleText = '';
let subText = '';
if (ended) {
  titleText = (await a.textContent('#result-title')).trim();
  subText = (await a.textContent('#result-sub')).trim();
  statsText = (await a.textContent('#result-stats')).replace(/\s+/g, ' ').trim();
  log('result title:', titleText, '| sub:', subText);
  log('result stats:', statsText);
  const scoreRow = statsText.match(/分数\s*·\s*阿桃\s*([\d,]+)\s*\/\s*汽水\s*([\d,]+)/);
  const parts = scoreRow ? scoreRow.slice(1).map((s) => Number(s.replace(/,/g, ''))) : null;
  check('结算层：A 获胜（阿桃）', /阿桃/.test(titleText) && /胜|WIN/i.test(titleText), titleText);
  check('结算层：显示曲目 Neon Pulse / 难度 进阶', /Neon Pulse/.test(statsText) && /进阶/.test(statsText), '');
  check('结算层：新增行 FEVER 触发 / 长按成功 / 长按中断', /FEVER 触发/.test(statsText) && /长按成功/.test(statsText) && /长按中断/.test(statsText), '');
  check('结算层：分数与 debug own 一致（A/B 各自）', !!parts && parts[0] === overA.own.score && parts[1] === overB.own.score, `行=${JSON.stringify(parts)} debug=${overA.own.score}/${overB.own.score}`);
  check('结算层：准确率 A 100.0% / B 70.0%（GREAT 权重 0.7）', /100\.0%/.test(statsText) && /70\.0%/.test(statsText), '');
  check('结算层：长按成功 14 / 13、长按中断 0 / 1', /长按成功\s*·\s*阿桃\s*14\s*\/\s*汽水\s*13/.test(statsText) && /长按中断\s*·\s*阿桃\s*0\s*\/\s*汽水\s*1/.test(statsText), '');
  const beforeOver = Date.now();
  check('整局时长 < 100s（lead e2e 115s 等待余量充足）', Number(wall) < 100, wall + 's');
  // 回大厅
  await a.click('#result-lobby');
  await toLobbyAndReady();
  log('lobby→second game ready at', ((Date.now() - beforeOver) / 1000).toFixed(1) + 's after result');
}

// ===========================================================================
// 场景 B：选曲不一致 → 回落默认旧曲《Heartbeat Overdrive》
// ===========================================================================
if (ended) {
  await a.keyboard.press('Digit1'); // A 选第一首
  await b.keyboard.press('Digit2'); // B 选 Neon Pulse → 不一致
  await a.waitForFunction(() => { const p = window.__beatDuel.picked(); return p[0] === 'heartbeat' && p[1] === 'neon-pulse'; }, null, { timeout: 3000 });
  await a.waitForFunction(() => window.__beatDuel.songId() === 'heartbeat' || window.__beatDuel.phase() === 'ready', null, { timeout: 6000 });
  await a.waitForTimeout(200);
  const mismatch = await a.evaluate(() => ({
    phase: window.__beatDuel.phase(),
    songId: window.__beatDuel.songId(),
    picked: window.__beatDuel.picked(),
    notes: window.__beatDuel.chart() ? window.__beatDuel.chart().notes.length : null,
    holds: window.__beatDuel.chart() ? window.__beatDuel.chart().notes.filter((n) => n.hold).length : null,
    sub: document.querySelector('[data-song-sub]').textContent,
  }));
  log('mismatch:', JSON.stringify(mismatch));
  check('选曲不一致 → 默认旧曲（songId=heartbeat，179 notes，0 Hold）', mismatch.songId === 'heartbeat' && mismatch.notes === 179 && mismatch.holds === 0 && mismatch.picked[0] === 'heartbeat' && mismatch.picked[1] === 'neon-pulse', JSON.stringify(mismatch));
  await a.screenshot({ path: `${OUT}/20-mismatch-ready.png` });
  await a.waitForFunction(() => window.__beatDuel.phase() === 'playing' && window.__beatDuel.songTime() > 0.5, null, { timeout: 8000 });
  const playOld = await a.evaluate(() => ({ songId: window.__beatDuel.songId(), mode: window.__beatDuel.audioMode(), scheduled: window.__beatDuel.audioScheduled(), notes: window.__beatDuel.chart().notes.length, holds: window.__beatDuel.chart().notes.filter((n) => n.hold).length }));
  log('mismatch playing:', JSON.stringify(playOld));
  check('回落旧曲正常开歌（音频模式、旧谱 179 notes、0 Hold）', playOld.songId === 'heartbeat' && playOld.mode === 'audio' && playOld.scheduled && playOld.notes === 179 && playOld.holds === 0, JSON.stringify(playOld));
  // 旧曲前两颗音符命中（默认自动打谱）
  await installAuto(a, { delaySec: 0.004 });
  await a.waitForFunction(() => window.__beatDuel.songTime() > 5.2, null, { timeout: 12000 });
  const oldMid = await a.evaluate(() => ({ t: +window.__beatDuel.songTime().toFixed(2), own: window.__beatDuel.own() }));
  log('old song mid:', JSON.stringify(oldMid));
  check('回落旧曲仍可正常打谱（自动命中，得分>0，无 Hold/FEVER 数据异常）', oldMid.own.counts.PERFECT + oldMid.own.counts.GREAT + oldMid.own.counts.GOOD >= 3 && oldMid.own.score > 0 && oldMid.own.holdCompletions === 0, JSON.stringify(oldMid.own.counts));
  await a.screenshot({ path: `${OUT}/21-mismatch-playing.png` });
}

log('\n========== SUMMARY ==========');
const failed = results.filter((r) => !r.ok);
log(`checks: ${results.length - failed.length}/${results.length} passed`);
if (failed.length) log('FAILED:', failed.map((f) => f.name).join(' | '));
log('console/page errors:', errors.length ? '\n' + errors.slice(0, 12).join('\n---\n') : '(none)');
fs.writeFileSync(`${OUT}/smoke-s2-summary.json`, JSON.stringify({ when: new Date().toISOString(), base: BASE, code, wall, statsText, titleText, subText, results, errors }, null, 2));
await browser.close();
process.exit(failed.length || errors.length ? 1 : 0);
