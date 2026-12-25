// 渲染器视觉验收：用 preview.html 注入受控状态/事件，精确定格抓拍假动作、结果演出、结算高光。
// 运行：node public/art/games/quick-draw/preview-shots.mjs
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startServer } from '../../../../server/app.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const SHOT_DIR = path.join(ROOT, 'screenshots', 'quick-draw');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const quiet = { log() {}, warn() {}, error: (...a) => console.error('[server]', ...a) };
const server = await startServer({ port: 0, host: '127.0.0.1', logger: quiet });
const url = `http://127.0.0.1:${server.port}/art/games/quick-draw/preview.html`;
const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN' });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e && e.stack ? e.stack : e)));

const results = [];
async function awaitFrames(n = 2) {
  await page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const step = () => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    n,
  );
}
async function reset() {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready || window.__error, null, { timeout: 8000 });
  const err = await page.evaluate(() => window.__error || '');
  if (err) throw new Error(err);
  await sleep(650);
  await awaitFrames(3);
}
async function snap(name, { canvas = true, pageShot = true } = {}) {
  if (canvas) {
    const dataUrl = await page.evaluate(() => {
      const c = document.querySelector('.qd__canvas');
      return c ? c.toDataURL('image/png') : '';
    });
    if (dataUrl && dataUrl.startsWith('data:image/png;base64,')) {
      fs.writeFileSync(path.join(SHOT_DIR, `${name}-canvas.png`), Buffer.from(dataUrl.split(',')[1], 'base64'));
    }
  }
  if (pageShot) {
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), timeout: 6000 }).catch(() => {});
  }
  results.push(name);
}
async function feedArmed(round = 1, scores = [0, 0], decider = false) {
  await page.evaluate(
    ({ round, scores, decider }) => {
      window.qd.onState({ phase: 'intro', round, replay: 0, scores, decider, phaseT: 0, phaseMs: 2000, winsToWin: 3, maxRounds: 5 });
      window.qd.onEvent({ type: 'round-intro', round, replay: 0, decider, introMs: 2000, scores });
    },
    { round, scores, decider },
  );
  await sleep(60);
  await page.evaluate(
    ({ round, scores, decider }) => {
      window.qd.onState({ phase: 'armed', round, replay: 0, scores, decider, phaseT: 0, winsToWin: 3, maxRounds: 5 });
      window.qd.onEvent({ type: 'round-armed', round, replay: 0, decider });
    },
    { round, scores, decider },
  );
  await sleep(60);
}
async function feedGo(round = 1, scores = [0, 0], decider = false) {
  await page.evaluate(
    ({ round, scores, decider }) => {
      const at = Date.now();
      window.qd.onState({ phase: 'go', round, replay: 0, scores, decider, phaseT: 0, goAt: at, winsToWin: 3, maxRounds: 5 });
      window.qd.onEvent({ type: 'go', round, replay: 0, decider, at });
    },
    { round, scores, decider },
  );
  await sleep(60);
}
function resultEvent(extra) {
  return {
    type: 'round-result',
    round: 1,
    replay: 0,
    outcome: 'shot',
    reason: 'first-shot',
    winner: 0,
    loser: 1,
    reactionMs: [603, 812],
    falseStart: [false, false],
    earlyMs: [null, null],
    beforeGoMs: [null, null],
    deltaMs: null,
    scores: [1, 0],
    decider: false,
    replayed: false,
    final: false,
    matchWinner: null,
    next: 'next-round',
    resultMs: 2500,
    ...extra,
  };
}
async function feedResult(extra) {
  await page.evaluate((evt) => {
    window.qd.onEvent(evt);
  }, resultEvent(extra));
}

try {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const f of fs.readdirSync(SHOT_DIR)) {
    if (f.startsWith('pv-')) fs.unlinkSync(path.join(SHOT_DIR, f));
  }

  // ---- 假动作：受控触发，精确定格（canvas 帧最准） ----
  const feints = [
    ['pv-feint-crow', 'crow', 560, 250],
    ['pv-feint-sign', 'sign', 460, 170],
    ['pv-feint-whistle', 'whistle', 380, 150],
    ['pv-feint-tumbleweed', 'tumbleweed', 680, 300],
  ];
  for (const [name, kind, dur, wait] of feints) {
    await reset();
    await feedArmed(1, [0, 0], false);
    await awaitFrames(2);
    await page.evaluate(
      ({ kind, dur }) => {
        window.qd.onEvent({ type: 'feint', id: `pv-${kind}-1`, kind, at: 300, dur });
      },
      { kind, dur },
    );
    await sleep(wait);
    await awaitFrames(1);
    const feintAttr = await page.evaluate(() => document.querySelector('.qd')?.dataset.feint || '');
    results.push(`${name}: data-feint=${feintAttr}`);
    await snap(name);
  }

  // ---- 决胜局蓄势画面 ----
  await reset();
  await feedArmed(5, [2, 2], true);
  await sleep(800);
  await snap('pv-decider-armed');

  // ---- 正常开火胜（双方都开火，含对手反应） ----
  await reset();
  await feedGo(2, [1, 1], false);
  await sleep(120);
  await feedResult({ round: 2, scores: [2, 1], reactionMs: [603, 812], winner: 0, loser: 1 });
  await sleep(300);
  await snap('pv-shot-result-early');
  await sleep(520);
  await snap('pv-shot-result-late');

  // ---- 对手先手胜（P1 视角） ----
  await reset();
  await feedGo(3, [1, 1], false);
  await sleep(120);
  await feedResult({ round: 3, scores: [1, 2], winner: 1, loser: 0, reactionMs: [760, 438] });
  await sleep(320);
  await snap('pv-rival-result');

  // ---- 抢跑（本地 P1 抢跑） ----
  await reset();
  await feedArmed(2, [1, 0], false);
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true }));
  });
  await sleep(70);
  await feedResult({
    round: 2,
    scores: [1, 1],
    outcome: 'false-start',
    reason: 'false-start',
    winner: 1,
    loser: 0,
    reactionMs: [null, null],
    falseStart: [true, false],
    earlyMs: [920, null],
    beforeGoMs: [1320, null],
    next: 'next-round',
    resultMs: 2400,
  });
  await sleep(330);
  await snap('pv-false-start-result');

  // ---- 双方超时重赛 ----
  await reset();
  await feedGo(1, [0, 0], false);
  await sleep(120);
  await feedResult({
    round: 1,
    scores: [0, 0],
    outcome: 'timeout',
    reason: 'timeout',
    winner: null,
    loser: null,
    reactionMs: [null, null],
    replayed: true,
    next: 'replay',
    resultMs: 2400,
  });
  await sleep(420);
  await snap('pv-timeout-result');

  // ---- 同时开火重赛 ----
  await reset();
  await feedGo(3, [1, 1], false);
  await sleep(100);
  await feedResult({
    round: 3,
    scores: [1, 1],
    outcome: 'simul',
    reason: 'simultaneous',
    winner: null,
    loser: null,
    reactionMs: [220, 252],
    deltaMs: 32,
    replayed: true,
    next: 'replay',
    resultMs: 2300,
  });
  await sleep(320);
  await snap('pv-simul-result');

  // ---- 终局高光 ----
  await reset();
  await feedGo(5, [3, 2], true);
  await page.evaluate(() => {
    const at = Date.now();
    window.qd.onState({ phase: 'over', round: 5, replay: 0, scores: [3, 2], decider: true, phaseT: 0, winsToWin: 3, maxRounds: 5, winner: 0 });
    window.qd.onOver({
      winner: 0,
      reason: 'first-to-3',
      stats: {
        summary: '3 : 2',
        rows: [],
        fastestMs: [475, 463],
        avgMs: [480, 463],
      },
    });
    void at;
  });
  await sleep(950);
  await snap('pv-over');

  console.log('[preview] captured:', results.join(', '));
  console.log('[preview] errors:', JSON.stringify(errors));
} catch (err) {
  console.error('[preview] FAILED', err);
  process.exitCode = 1;
} finally {
  try {
    await context.close();
    await browser.close();
  } catch (_) {}
  try {
    await server.close();
  } catch (_) {}
}
process.exit(errors.length ? 2 : process.exitCode || 0);
