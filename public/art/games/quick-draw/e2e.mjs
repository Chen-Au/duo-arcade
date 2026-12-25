// 闪电拔枪 QUICK DRAW — 真实流程 E2E（App 页面 + 真实服务器 + socket.io 对手 / 双页面）
// 运行：node public/art/games/quick-draw/e2e.mjs [desktop|mobile|dual|feint|all]
// 依赖：playwright-core（系统 Edge）、socket.io-client、server/app.js 的 startServer。
// 这是开发/验收用自测脚本，不属于运行时资源；不会修改任何业务文件。
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { io } from 'socket.io-client';
import { startServer } from '../../../../server/app.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const SHOT_DIR = path.join(ROOT, 'screenshots', 'quick-draw');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MODE = (process.argv[2] || 'desktop').toLowerCase();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[e2e]', ...a);
const pad2 = (n) => String(n).padStart(2, '0');

function emitAck(socket, event, payload, timeout = 4000) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ ok: false, error: 'timeout' });
      }
    }, timeout);
    socket.emit(event, payload, (res) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(res);
    });
  });
}

/* ------------------------------------------------------------------ */
/* 对手 Bot（socket.io-client）：按回合计划在 armed 抢跑 / go 后开火      */
/* plan: { [round]: { fire: ms, false: ms } }                          */
/* ------------------------------------------------------------------ */
async function createBot(url, code, name, plan) {
  const socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false });
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  const join = await emitAck(socket, 'room:join', { code, name });
  if (!join || !join.ok) throw new Error(`bot join failed: ${JSON.stringify(join)}`);
  const bot = { socket, slot: join.slot, plan, events: [], fired: [], timers: new Set(), current: null, over: null };
  const clearTimers = () => {
    for (const t of bot.timers) clearTimeout(t);
    bot.timers.clear();
  };
  const shoot = (why) => {
    bot.fired.push({ round: bot.current, why, at: Date.now() });
    socket.emit('game:input', { type: 'shoot' });
  };
  const planFor = (round, replay) => plan[`${round}:${replay}`] || plan[round] || {};
  socket.on('game:event', (evt) => {
    if (!evt || typeof evt !== 'object') return;
    bot.events.push(evt);
    if (evt.type === 'round-intro') {
      clearTimers();
      bot.current = { round: evt.round, replay: evt.replay };
    } else if (evt.type === 'round-armed') {
      clearTimers();
      bot.current = { round: evt.round, replay: evt.replay };
      const p = planFor(evt.round, evt.replay);
      if (p.false != null) {
        const t = setTimeout(() => shoot('false'), p.false);
        bot.timers.add(t);
      }
    } else if (evt.type === 'go') {
      clearTimers();
      const p = planFor(evt.round, evt.replay);
      if (p.fire != null) {
        const t = setTimeout(() => shoot('fire'), p.fire);
        bot.timers.add(t);
      }
    } else if (evt.type === 'round-result') {
      clearTimers();
    }
  });
  socket.on('game:over', (over) => {
    bot.over = over;
  });
  return bot;
}

/* ------------------------------------------------------------------ */
/* 页面内自动驾驶：按回合计划用合成 keydown(Space) 触发真实输入路径       */
/* ------------------------------------------------------------------ */
async function installPilot(page, plan) {
  await page.evaluate((pl) => {
    window.__pilotLog = [];
    const press = () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true }),
      );
    };
    let armedTimer = null;
    let lastKey = '';
    const handle = () => {
      const root = document.querySelector('.qd');
      if (!root) return;
      const phase = root.dataset.phase;
      const round = Number(root.querySelector('[data-round]')?.textContent || 0);
      const replay = Number(root.dataset.replay || 0);
      const p = pl[`${round}:${replay}`] || pl[round] || {};
      if (phase === 'armed') {
        if (lastKey === `armed:${round}:${replay}`) return;
        lastKey = `armed:${round}:${replay}`;
        clearTimeout(armedTimer);
        armedTimer = null;
        if (p.false != null) {
          armedTimer = setTimeout(() => {
            window.__pilotLog.push({ round, replay, kind: 'false', at: performance.now() });
            press();
          }, p.false);
        }
      } else if (phase === 'go') {
        if (lastKey === `go:${round}:${replay}`) return;
        lastKey = `go:${round}:${replay}`;
        clearTimeout(armedTimer);
        armedTimer = null;
        if (p.fire != null) {
          setTimeout(() => {
            window.__pilotLog.push({ round, replay, kind: 'fire', at: performance.now() });
            press();
          }, p.fire);
        }
      } else {
        lastKey = `${phase}:${round}:${replay}`;
        if (phase === 'intro' || phase === 'result' || phase === 'over') {
          clearTimeout(armedTimer);
          armedTimer = null;
        }
      }
    };
    const attach = () => {
      const root = document.querySelector('.qd');
      if (!root) return false;
      const obs = new MutationObserver(handle);
      obs.observe(root, { attributes: true, attributeFilter: ['data-phase'] });
      return true;
    };
    if (!attach()) {
      const timer = setInterval(() => {
        if (attach()) clearInterval(timer);
      }, 20);
    }
  }, plan);
}

/* ------------------------------------------------------------------ */
/* 截图 + 结算采集循环                                                 */
/* ------------------------------------------------------------------ */
function startCapture(page, { prefix = '', maxMs = 80000, stopOnSettlement = true, stopFeints = null } = {}) {
  const st = { captures: [], final: null, done: false, error: null, promise: null, feints: [] };
  st.promise = (async () => {
    const seen = new Set();
    const seenFeints = new Set();
    const start = Date.now();
    let cdp = null;
    try {
      cdp = await page.context().newCDPSession(page);
    } catch (_) {
      cdp = null;
    }
    const shot = async (name, fast = false) => {
      const file = path.join(SHOT_DIR, `${prefix}${name}.png`);
      try {
        if (fast && cdp) {
          const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(file, Buffer.from(data, 'base64'));
          return path.basename(file);
        }
        await page.screenshot({ path: file, timeout: 6000 });
        return path.basename(file);
      } catch (_) {
        return null;
      }
    };
    while (!st.done && Date.now() - start < maxMs) {
      let info;
      try {
        info = await page.evaluate(() => {
          const r = document.querySelector('.qd');
          const layer = document.querySelector('#result-layer');
          return {
            qd: r
              ? {
                  phase: r.dataset.phase,
                  round: r.querySelector('[data-round]')?.textContent || '',
                  hint: r.querySelector('[data-hint]')?.textContent || '',
                  feint: r.dataset.feint || '',
                }
              : null,
            settlement: layer ? !layer.hidden : false,
          };
        });
      } catch (_) {
        await sleep(50);
        continue;
      }
      if (info.qd) {
        const { phase, round, feint } = info.qd;
        if (feint && !seenFeints.has(`${feint}:${round}`)) {
          seenFeints.add(`${feint}:${round}`);
          // 画面内的假动作持续时间短（~380-680ms），整页截图会慢半拍；额外在页面内直接抓 canvas 帧做视觉验收
          const canvasWait = { crow: 220, tumbleweed: 290, sign: 130, whistle: 110 }[feint] ?? 150;
          try {
            const dataUrl = await page.evaluate(
              (waitMs) =>
                new Promise((resolve) => {
                  setTimeout(() => {
                    try {
                      const c = document.querySelector('.qd__canvas');
                      resolve(c ? c.toDataURL('image/png') : '');
                    } catch (_) {
                      resolve('');
                    }
                  }, waitMs);
                }),
              canvasWait,
            );
            if (dataUrl && dataUrl.startsWith('data:image/png;base64,')) {
              const cf = path.join(SHOT_DIR, `${prefix}feint-canvas-${round}-${feint}.png`);
              fs.writeFileSync(cf, Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64'));
              st.feintCanvases = st.feintCanvases || [];
              st.feintCanvases.push(path.basename(cf));
            }
          } catch (_) {}
          const feintWait = { crow: 0, tumbleweed: 0, sign: 40, whistle: 20 }[feint] ?? 20;
          await sleep(feintWait);
          const fb = await shot(`${pad2(st.captures.length)}-r${round}-feint-${feint}`, true);
          if (fb) {
            st.captures.push({ file: fb, phase: `feint:${feint}`, round });
            st.feints.push(feint);
          }
          if (stopFeints && stopFeints.every((k) => st.feints.includes(k))) {
            st.done = true;
            break;
          }
        }
        const key = `${phase}:${round}`;
        if (!seen.has(key) && ['intro', 'ready', 'armed', 'go', 'result', 'over'].includes(phase)) {
          seen.add(key);
          const waits = { intro: 500, ready: 280, armed: 540, go: 150, result: 420, over: 340 };
          await sleep(waits[phase] || 300);
          const name = `${pad2(st.captures.length)}-r${round}-${phase}`;
          const fb = await shot(name);
          if (fb) st.captures.push({ file: fb, phase, round, hint: info.qd.hint });
        }
      }
      if (info.settlement) {
        await sleep(700);
        const fb = await shot(`${pad2(st.captures.length)}-settlement`);
        if (fb) st.captures.push({ file: fb, phase: 'settlement' });
        st.final = await page.evaluate(() => {
          const layer = document.querySelector('#result-layer');
          return {
            hidden: layer?.hidden,
            winner: layer?.dataset.winner,
            cls: layer?.className,
            kicker: document.querySelector('#result-kicker')?.textContent,
            title: document.querySelector('#result-title')?.textContent,
            sub: document.querySelector('#result-sub')?.textContent,
            stats: document.querySelector('#result-stats')?.innerText,
          };
        });
        if (stopOnSettlement) break;
      }
      await sleep(28);
    }
    return st;
  })();
  return st;
}

function attachErrors(page, bag, label) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') bag.consoleErrors.push(`[${label}] ${msg.text()}`);
    else if (msg.type() === 'warning') bag.consoleWarns.push(`[${label}] ${msg.text()}`);
  });
  page.on('pageerror', (err) => bag.pageErrors.push(`[${label}] ${String(err && err.stack ? err.stack : err)}`));
}

async function openP1(context, baseUrl, name, bag) {
  const page = await context.newPage();
  attachErrors(page, bag, 'P1');
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#player-name', { timeout: 8000 });
  await page.fill('#player-name', name);
  await page.click('[data-action="create-room"]');
  await page.waitForSelector('#screen-lobby:not([hidden])', { timeout: 8000 });
  const code = (await page.textContent('#room-code')).trim();
  return { page, code };
}

async function joinP2Page(context, baseUrl, code, name, bag) {
  const page = await context.newPage();
  attachErrors(page, bag, 'P2');
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#player-name', { timeout: 8000 });
  await page.fill('#player-name', name);
  await page.fill('#join-code', code);
  await page.click('button[data-action="join-room"]');
  await page.waitForSelector('#screen-lobby:not([hidden])', { timeout: 8000 });
  return page;
}

async function lobbySelectAndReady(hostPage, gameId, p2ReadyFn) {
  await hostPage.click(`[data-action="select-game"][data-game-id="${gameId}"]`);
  await sleep(400);
  await p2ReadyFn();
  await hostPage.waitForSelector('#ready-btn:not([disabled])', { timeout: 4000 });
  await hostPage.click('#ready-btn');
  await hostPage.waitForSelector('#start-btn:not([disabled])', { timeout: 5000 });
}

function summarize(bag, extra) {
  return {
    ok: false,
    ...extra,
    errors: [],
    consoleErrors: bag.consoleErrors,
    consoleWarns: bag.consoleWarns,
    pageErrors: bag.pageErrors,
  };
}

/* ================================================================== */
/* 场景 1：桌面端 · 5 回合决胜（P1 视角，Bot 对手）                      */
/*   R1 P1 胜；R2 P1 抢跑（P2 得 1 分）；R3 P2 先手胜；R4 P1 胜；R5 决胜局 P1 胜 */
/* ================================================================== */
async function scenarioDesktop(baseUrl, browser) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const bag = { consoleErrors: [], consoleWarns: [], pageErrors: [] };
  const result = summarize(bag, { scenario: 'desktop' });
  let bot = null;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  try {
    const { page, code } = await openP1(context, baseUrl, '阿电', bag);
    log('desktop room code:', code);
    bot = await createBot(baseUrl, code, '小霓', {
      1: { fire: 1000 },
      2: {},
      3: { fire: 430 },
      4: { fire: 1000 },
      5: { fire: 980 },
    });
    await page.waitForFunction(() => document.querySelector('#seat-1')?.textContent?.includes('小霓'), null, {
      timeout: 5000,
    });
    await lobbySelectAndReady(page, 'quick-draw', async () => {
      const r = await emitAck(bot.socket, 'room:ready', { ready: true });
      if (!r || !r.ok) throw new Error('bot ready failed ' + JSON.stringify(r));
    });
    await installPilot(page, {
      1: { fire: 600 },
      2: { false: 700 },
      3: { fire: 760 },
      4: { fire: 620 },
      5: { fire: 600 },
    });
    const cap = startCapture(page, { prefix: 'd-', maxMs: 100000 });
    const startedAt = Date.now();
    await page.click('#start-btn');
    await cap.promise;
    result.matchMs = Date.now() - startedAt;
    result.captures = cap.captures;
    result.final = cap.final;
    result.pilotLog = await page.evaluate(() => window.__pilotLog || []);
    result.botEvents = bot.events.map((e) => ({ type: e.type, round: e.round, outcome: e.outcome, winner: e.winner, replay: e.replay }));
    result.botOver = bot.over || null;
    log('desktop final:', JSON.stringify(result.final));
    log('desktop bot events outcomes:', result.botEvents.filter((e) => e.type === 'round-result').map((e) => `r${e.round}:${e.outcome}:w${e.winner}`).join(' '));

    // ---- 断言：5 回合、3-2、覆盖各种结果 ----
    const rr = result.botEvents.filter((e) => e.type === 'round-result');
    const outcomes = rr.map((e) => `r${e.round}:${e.outcome}:w${e.winner}`);
    const expect = ['r1:shot:w0', 'r2:false-start:w1', 'r3:shot:w1', 'r4:shot:w0', 'r5:shot:w0'];
    const outcomeOk = JSON.stringify(outcomes) === JSON.stringify(expect);
    const finalOk =
      result.final &&
      result.final.winner === '0' &&
      result.final.cls.includes('is-win') &&
      String(result.final.sub).includes('3 : 2') &&
      String(result.final.stats).includes('抢跑次数 · 阿电 1 / 小霓 0') &&
      String(result.final.stats).includes('回合胜场 · 阿电 3 / 小霓 2');
    const kinds = cap.captures.map((c) => c.phase);
    const needKinds = ['intro', 'ready', 'armed', 'go', 'result', 'over', 'settlement'];
    const kindsOk = needKinds.every((k) => kinds.includes(k));
    result.checks = { outcomeOk, finalOk, kindsOk, outcomes };
    result.ok = outcomeOk && finalOk && kindsOk && bag.consoleErrors.length === 0 && bag.pageErrors.length === 0;
    if (!result.ok) result.errors.push('desktop assertions failed');

    // ---- 再来一局：验证旧渲染器清理 + 新一局能重新起（不要求打完） ----
    if (result.ok) {
      const rematchOk = await (async () => {
        try {
          await page.click('#result-rematch');
          await emitAck(bot.socket, 'room:rematch', {});
          await page.waitForSelector('#prelude:not([hidden])', { timeout: 8000 });
          await page.waitForFunction(() => {
            const r = document.querySelector('.qd');
            return r && r.dataset.phase === 'intro';
          }, null, { timeout: 12000 });
          const info = await page.evaluate(() => {
            const r = document.querySelector('.qd');
            return {
              qds: document.querySelectorAll('.qd').length,
              phase: r?.dataset.phase,
              round: r?.querySelector('[data-round]')?.textContent,
              scores: [r?.querySelector('[data-state]')?.textContent || '', document.querySelector('#result-layer')?.hidden],
            };
          });
          await page.screenshot({ path: path.join(SHOT_DIR, 'd-rematch-intro.png') });
          return info.qds === 1 && info.phase === 'intro';
        } catch (e) {
          result.errors.push('rematch: ' + String(e));
          return false;
        }
      })();
      result.checks.rematchOk = rematchOk;
      result.ok = result.ok && rematchOk;
    }
  } catch (err) {
    result.errors.push(String(err && err.stack ? err.stack : err));
    console.error('[e2e] desktop failed:', err);
  } finally {
    try {
      if (bot?.socket) bot.socket.close();
    } catch (_) {}
    try {
      await context.close();
    } catch (_) {}
  }
  result.consoleErrors = bag.consoleErrors;
  result.pageErrors = bag.pageErrors;
  result.consoleWarns = bag.consoleWarns;
  return result;
}

/* ================================================================== */
/* 场景 2：手机竖屏 · 触摸操作（P1 视角，Bot 对手）                      */
/*   R1 触摸抢跑；R2 触摸开火胜；R3 Bot 先手胜；R4 触摸胜；R5 决胜局触摸胜 */
/* ================================================================== */
async function scenarioMobile(baseUrl, browser) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const bag = { consoleErrors: [], consoleWarns: [], pageErrors: [] };
  const result = summarize(bag, { scenario: 'mobile' });
  let bot = null;
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  try {
    const { page, code } = await openP1(context, baseUrl, '阿电', bag);
    log('mobile room code:', code);
    bot = await createBot(baseUrl, code, '小霓', {
      1: {},
      2: { fire: 1000 },
      3: { fire: 430 },
      4: { fire: 1000 },
      5: { fire: 980 },
    });
    await page.waitForFunction(() => document.querySelector('#seat-1')?.textContent?.includes('小霓'), null, {
      timeout: 5000,
    });
    await lobbySelectAndReady(page, 'quick-draw', async () => {
      const r = await emitAck(bot.socket, 'room:ready', { ready: true });
      if (!r || !r.ok) throw new Error('bot ready failed ' + JSON.stringify(r));
    });
    const cap = startCapture(page, { prefix: 'm-', maxMs: 100000 });
    await page.click('#start-btn');

    const tapStage = async () => {
      const box = await page.locator('.qd').boundingBox();
      if (!box) throw new Error('no .qd box');
      await page.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.52);
    };
    const waitPhase = (phase, round, timeout = 20000) =>
      page.waitForFunction(
        ({ p, r }) => {
          const el = document.querySelector('.qd');
          return el && el.dataset.phase === p && (!r || el.querySelector('[data-round]')?.textContent === String(r));
        },
        { p: phase, r: round || 0 },
        { timeout, polling: 'raf' },
      );

    // R1：触摸抢跑（别动阶段按）
    await waitPhase('armed', 1);
    await sleep(620);
    await tapStage();
    // R2：GO 时触摸开火
    await waitPhase('go', 2);
    await tapStage();
    // R3：不按（Bot 430ms 先手胜）
    await waitPhase('go', 3);
    // R4：GO 时触摸开火
    await waitPhase('go', 4);
    await tapStage();
    // R5：GO 时触摸开火
    await waitPhase('go', 5);
    await tapStage();

    await cap.promise;
    result.captures = cap.captures;
    result.final = cap.final;
    result.botEvents = bot.events
      .filter((e) => e.type === 'round-result')
      .map((e) => ({ round: e.round, outcome: e.outcome, winner: e.winner, reactionMs: e.reactionMs, falseStart: e.falseStart }));
    const outcomes = result.botEvents.map((e) => `r${e.round}:${e.outcome}:w${e.winner}`);
    const expect = ['r1:false-start:w1', 'r2:shot:w0', 'r3:shot:w1', 'r4:shot:w0', 'r5:shot:w0'];
    const outcomeOk = JSON.stringify(outcomes) === JSON.stringify(expect);
    const finalOk =
      result.final &&
      result.final.winner === '0' &&
      result.final.cls.includes('is-win') &&
      String(result.final.sub).includes('3 : 2');
    const kinds = cap.captures.map((c) => c.phase);
    const kindsOk = ['intro', 'ready', 'armed', 'go', 'result', 'over', 'settlement'].every((k) => kinds.includes(k));
    result.checks = { outcomeOk, finalOk, kindsOk, outcomes };
    result.ok = outcomeOk && finalOk && kindsOk && bag.consoleErrors.length === 0 && bag.pageErrors.length === 0;
    if (!result.ok) result.errors.push('mobile assertions failed');
    log('mobile outcomes:', outcomes.join(' '), 'final:', result.final?.sub);
  } catch (err) {
    result.errors.push(String(err && err.stack ? err.stack : err));
    console.error('[e2e] mobile failed:', err);
    try {
      const pages = context.pages();
      if (pages[0]) await pages[0].screenshot({ path: path.join(SHOT_DIR, 'm-99-failure.png') });
    } catch (_) {}
  } finally {
    try {
      if (bot?.socket) bot.socket.close();
    } catch (_) {}
    try {
      await context.close();
    } catch (_) {}
  }
  result.consoleErrors = bag.consoleErrors;
  result.pageErrors = bag.pageErrors;
  result.consoleWarns = bag.consoleWarns;
  return result;
}

/* ================================================================== */
/* 场景 3：双真实页面（P1 + P2 各自浏览器上下文），5 回合 3-2            */
/*   R1 P2 抢跑 → P1；R2 P1 抢跑 → P2；R3 P2 先手胜；R4 P1 胜；R5 决胜局 P1 胜 */
/* ================================================================== */
async function scenarioDual(baseUrl, browser) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const bag = { consoleErrors: [], consoleWarns: [], pageErrors: [] };
  const result = summarize(bag, { scenario: 'dual' });
  const ctx1 = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const ctx2 = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  try {
    const { page: p1, code } = await openP1(ctx1, baseUrl, '阿电', bag);
    log('dual room code:', code);
    const p2 = await joinP2Page(ctx2, baseUrl, code, '小霓', bag);
    await sleep(300);
    // 选机台 + 双方准备
    await p1.click('[data-action="select-game"][data-game-id="quick-draw"]');
    await sleep(450);
    await p1.waitForSelector('#ready-btn:not([disabled])', { timeout: 4000 });
    await p2.waitForSelector('#ready-btn:not([disabled])', { timeout: 4000 });
    await p1.click('#ready-btn');
    await sleep(150);
    await p2.click('#ready-btn');
    await p1.waitForSelector('#start-btn:not([disabled])', { timeout: 5000 });

    await installPilot(p1, {
      1: { fire: 999 },
      2: { false: 640 },
      3: { fire: 760 },
      4: { fire: 470 },
      5: { fire: 480 },
    });
    await installPilot(p2, {
      1: { false: 650 },
      2: { fire: 999 },
      3: { fire: 460 },
      4: { fire: 900 },
      5: { fire: 860 },
    });
    const cap1 = startCapture(p1, { prefix: 'd1-', maxMs: 110000 });
    const cap2 = startCapture(p2, { prefix: 'd2-', maxMs: 110000 });
    const startedAt = Date.now();
    await p1.click('#start-btn');
    await Promise.all([cap1.promise, cap2.promise]);
    result.matchMs = Date.now() - startedAt;
    result.finalP1 = cap1.final;
    result.finalP2 = cap2.final;
    result.capturesP1 = cap1.captures.map((c) => c.file);
    result.capturesP2 = cap2.captures.map((c) => c.file);
    const p1log = await p1.evaluate(() => window.__pilotLog || []);
    const p2log = await p2.evaluate(() => window.__pilotLog || []);
    result.p1log = p1log;
    result.p2log = p2log;
    log('dual final P1:', JSON.stringify(result.finalP1));
    log('dual final P2:', JSON.stringify(result.finalP2));
    const finalOk =
      result.finalP1 &&
      result.finalP2 &&
      result.finalP1.winner === '0' &&
      result.finalP2.winner === '0' &&
      result.finalP1.cls.includes('is-win') &&
      result.finalP2.cls.includes('is-lose') &&
      result.finalP1.kicker === 'YOU WIN' &&
      result.finalP2.kicker === 'YOU LOSE' &&
      String(result.finalP1.sub).includes('3 : 2') &&
      String(result.finalP2.sub).includes('3 : 2') &&
      String(result.finalP1.title).includes('阿电') &&
      String(result.finalP2.title).includes('阿电');
    const p2Kinds = cap2.captures.map((c) => c.phase);
    const kindsOk = ['intro', 'ready', 'armed', 'go', 'result', 'over', 'settlement'].every((k) => p2Kinds.includes(k));
    result.checks = { finalOk, kindsOk };
    result.ok = finalOk && kindsOk && bag.consoleErrors.length === 0 && bag.pageErrors.length === 0;
    if (!result.ok) result.errors.push('dual assertions failed');
  } catch (err) {
    result.errors.push(String(err && err.stack ? err.stack : err));
    console.error('[e2e] dual failed:', err);
  } finally {
    try {
      await ctx1.close();
    } catch (_) {}
    try {
      await ctx2.close();
    } catch (_) {}
  }
  result.consoleErrors = bag.consoleErrors;
  result.pageErrors = bag.pageErrors;
  result.consoleWarns = bag.consoleWarns;
  return result;
}

/* ================================================================== */
/* 场景 4：假动作 / 超时重赛（双方都不按），抓齐 4 种假动作截图           */
/* ================================================================== */
async function scenarioFeint(baseUrl, browser) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const bag = { consoleErrors: [], consoleWarns: [], pageErrors: [] };
  const result = summarize(bag, { scenario: 'feint' });
  let bot = null;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  try {
    const { page, code } = await openP1(context, baseUrl, '阿电', bag);
    // 回合 1 第 1 次：双方都不按 → 超时重赛；之后交替抢跑，第 5 回合正常决胜
    bot = await createBot(baseUrl, code, '小霓', {
      '1:1': { false: 1500 },
      2: {},
      3: { false: 1500 },
      4: {},
      5: { fire: 900 },
    });
    await page.waitForFunction(() => document.querySelector('#seat-1')?.textContent?.includes('小霓'), null, {
      timeout: 5000,
    });
    await lobbySelectAndReady(page, 'quick-draw', async () => {
      const r = await emitAck(bot.socket, 'room:ready', { ready: true });
      if (!r || !r.ok) throw new Error('bot ready failed ' + JSON.stringify(r));
    });
    await installPilot(page, {
      1: {},
      '1:1': {},
      2: { false: 1500 },
      3: {},
      4: { false: 1250 },
      5: { fire: 470 },
    });
    const cap = startCapture(page, { prefix: 'f-', maxMs: 100000 });
    const startedAt = Date.now();
    await page.click('#start-btn');
    await cap.promise;
    result.matchMs = Date.now() - startedAt;
    result.captures = cap.captures;
    result.final = cap.final;
    result.feints = cap.feints;
    result.botEvents = bot.events.map((e) => ({
      type: e.type,
      round: e.round,
      replay: e.replay,
      outcome: e.outcome,
      winner: e.winner,
    }));
    result.pilotLog = await page.evaluate(() => window.__pilotLog || []);
    const rr = result.botEvents.filter((e) => e.type === 'round-result');
    const summary = rr.map((e) => `r${e.round}${e.replay ? `#${e.replay}` : ''}:${e.outcome}:w${e.winner}`);
    result.checks = {
      outcomes: summary,
      feints: cap.feints,
      timeout: rr.some((e) => e.outcome === 'timeout'),
      replay: result.botEvents.some((e) => e.type === 'round-intro' && e.replay > 0),
      opponentFalseStart: rr.some((e) => e.outcome === 'false-start' && e.winner === 0),
      localFalseStart: rr.some((e) => e.outcome === 'false-start' && e.winner === 1),
      finalOk: !!result.final && result.final.winner === '0' && result.final.cls.includes('is-win'),
    };
    const kindSet = [...new Set(cap.feints)];
    result.finalKinds = kindSet;
    result.ok =
      result.checks.timeout &&
      result.checks.replay &&
      result.checks.opponentFalseStart &&
      result.checks.localFalseStart &&
      result.checks.finalOk &&
      bag.consoleErrors.length === 0 &&
      bag.pageErrors.length === 0;
    if (!result.ok) result.errors.push('feint assertions failed');
    log('feint outcomes:', summary.join(' '), 'kinds:', kindSet.join(','));
  } catch (err) {
    result.errors.push(String(err && err.stack ? err.stack : err));
    console.error('[e2e] feint failed:', err);
  } finally {
    try {
      if (bot?.socket) bot.socket.close();
    } catch (_) {}
    try {
      await context.close();
    } catch (_) {}
  }
  result.consoleErrors = bag.consoleErrors;
  result.pageErrors = bag.pageErrors;
  result.consoleWarns = bag.consoleWarns;
  return result;
}

/* ================================================================== */
/* 场景 5：规则弹窗 / 焦点残留：弹窗开着时按空格不算拔枪；关掉后按空格正常开火 */
/* ================================================================== */
async function scenarioModal(baseUrl, browser) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const bag = { consoleErrors: [], consoleWarns: [], pageErrors: [] };
  const result = summarize(bag, { scenario: 'modal' });
  let bot = null;
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  try {
    const { page, code } = await openP1(context, baseUrl, '阿电', bag);
    bot = await createBot(baseUrl, code, '小霓', { 1: {}, 2: { fire: 999 } });
    await page.waitForFunction(() => document.querySelector('#seat-1')?.textContent?.includes('小霓'), null, { timeout: 5000 });
    await lobbySelectAndReady(page, 'quick-draw', async () => {
      const r = await emitAck(bot.socket, 'room:ready', { ready: true });
      if (!r || !r.ok) throw new Error('bot ready failed ' + JSON.stringify(r));
    });
    const startedAt = Date.now();
    await page.click('#start-btn');
    await page.waitForFunction(() => document.querySelector('.qd')?.dataset.phase === 'armed', null, { timeout: 15000 });
    // 打开规则弹窗
    await page.click('[data-action="show-rules"]');
    await page.waitForFunction(() => !document.querySelector('#modal')?.hidden, null, { timeout: 3000 });
    await sleep(150);
    const modalOpenBefore = await page.evaluate(() => !document.querySelector('#modal')?.hidden);
    await page.keyboard.press('Space');
    await sleep(180);
    const duringModal = await page.evaluate(() => {
      const r = document.querySelector('.qd');
      return {
        phase: r?.dataset.phase,
        modalOpen: !document.querySelector('#modal')?.hidden,
        modalOpenClass: document.body.classList.contains('modal-open'),
      };
    });
    // 关掉规则弹窗（focus 会回到「规则」按钮上）
    await page.keyboard.press('Escape');
    await sleep(150);
    const afterClose = await page.evaluate(() => ({
      modalHidden: !!document.querySelector('#modal')?.hidden,
      active: document.activeElement?.getAttribute?.('data-action') || document.activeElement?.tagName || '',
      phase: document.querySelector('.qd')?.dataset.phase,
    }));
    // 此时若还在 armed，按空格应算拔枪（抢跑）而不是再次触发「规则」按钮
    let pressedAt = '';
    if (afterClose.phase === 'armed') {
      await page.keyboard.press('Space');
      pressedAt = 'armed-space';
      await page.waitForFunction(
        () => {
          const r = document.querySelector('.qd');
          return r && (r.dataset.phase === 'result' || r.dataset.phase === 'go');
        },
        null,
        { timeout: 3000 },
      );
    }
    await sleep(300);
    const afterPress = await page.evaluate(() => {
      const r = document.querySelector('.qd');
      return {
        phase: r?.dataset.phase,
        modalOpen: !document.querySelector('#modal')?.hidden,
        last: r?.querySelector('[data-last="0"]')?.textContent || '',
      };
    });
    const rr = bot.events.filter((e) => e.type === 'round-result');
    result.checks = {
      modalOpened: modalOpenBefore,
      noFireWhileModal: duringModal.phase === 'armed',
      modalClosed: afterClose.modalHidden,
      fireAfterClose: pressedAt === 'armed-space' ? rr.some((e) => e.outcome === 'false-start' && e.winner === 1) && !afterPress.modalOpen : afterPress.phase === 'go' || afterPress.phase === 'result',
      events: rr.map((e) => `${e.outcome}:w${e.winner}`),
      duringModal,
      afterClose,
      afterPress,
    };
    result.matchMs = Date.now() - startedAt;
    result.ok = result.checks.modalOpened && result.checks.noFireWhileModal && result.checks.modalClosed && result.checks.fireAfterClose && bag.consoleErrors.length === 0 && bag.pageErrors.length === 0;
    if (!result.ok) result.errors.push('modal assertions failed');
    log('modal checks:', JSON.stringify(result.checks));
    try {
      await page.screenshot({ path: path.join(SHOT_DIR, 'modal-after.png') });
    } catch (_) {}
  } catch (err) {
    result.errors.push(String(err && err.stack ? err.stack : err));
    console.error('[e2e] modal failed:', err);
  } finally {
    try {
      if (bot?.socket) bot.socket.close();
    } catch (_) {}
    try {
      await context.close();
    } catch (_) {}
  }
  result.consoleErrors = bag.consoleErrors;
  result.pageErrors = bag.pageErrors;
  result.consoleWarns = bag.consoleWarns;
  return result;
}

/* ================================================================== */
async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // 清掉本场景旧截图，避免与上一轮同名/旧图混淆
  const clearPrefixes = {
    desktop: ['d-'],
    mobile: ['m-'],
    dual: ['d1-', 'd2-'],
    feint: ['f-'],
    modal: ['modal-'],
    all: ['d-', 'm-', 'd1-', 'd2-', 'f-', 'modal-'],
  }[MODE] || [];
  for (const f of fs.readdirSync(SHOT_DIR)) {
    if (f.endsWith('.png') && clearPrefixes.some((p) => f.startsWith(p))) {
      try {
        fs.unlinkSync(path.join(SHOT_DIR, f));
      } catch (_) {}
    }
  }
  const quiet = { log() {}, warn() {}, error: (...a) => console.error('[server]', ...a) };
  const server = await startServer({ port: 0, host: '127.0.0.1', logger: quiet });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  log('server at', baseUrl, 'mode', MODE);
  const browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-dev-shm-usage'],
  });
  const runs = MODE === 'all' ? ['modal', 'desktop', 'mobile', 'dual', 'feint'] : [MODE];
  const results = [];
  try {
    for (const name of runs) {
      let r;
      if (name === 'desktop') r = await scenarioDesktop(baseUrl, browser);
      else if (name === 'mobile') r = await scenarioMobile(baseUrl, browser);
      else if (name === 'dual') r = await scenarioDual(baseUrl, browser);
      else if (name === 'feint') r = await scenarioFeint(baseUrl, browser);
      else if (name === 'modal') r = await scenarioModal(baseUrl, browser);
      else throw new Error('unknown scenario ' + name);
      results.push(r);
      log(`== ${name}: ${r.ok ? 'PASS' : 'FAIL'} ==`);
    }
  } finally {
    try {
      await browser.close();
    } catch (_) {}
    try {
      await server.close();
    } catch (_) {}
  }
  const allOk = results.every((r) => r.ok);
  const report = {
    mode: MODE,
    ok: allOk,
    results: results.map((r) => ({
      scenario: r.scenario,
      ok: r.ok,
      checks: r.checks,
      errors: r.errors,
      consoleErrors: r.consoleErrors,
      pageErrors: r.pageErrors,
      consoleWarns: r.consoleWarns,
      final: r.final,
      finalP1: r.finalP1,
      finalP2: r.finalP2,
      outcomes: r.checks?.outcomes,
      matchMs: r.matchMs,
      captureCount: r.captures?.length,
      capturesP1: r.capturesP1,
      capturesP2: r.capturesP2,
      feints: r.feints,
      timeouts: r.timeouts,
      replays: r.replays,
    })),
  };
  const outPath = path.join(SHOT_DIR, 'last-run.json');
  try {
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  } catch (_) {}
  console.log('[e2e] REPORT ' + JSON.stringify(report, null, 2));
  process.exit(allOk ? 0 : 2);
}

main();
