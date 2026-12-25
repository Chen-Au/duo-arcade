// 闪电拔枪 QUICK DRAW · Season 2「深水对决」真实流程 E2E
// 运行：node public/art/games/quick-draw/e2e-season2.mjs [qd|qd-focus|qd-mobile|all]
// 自起服务器（随机端口）+ 系统 Edge + 真实 App 页面；对手为 socket.io Bot（会发 mode:'s2' 握手）。
// 说明：页面内自动驾驶通过真实 keydown(Space/F) 或按钮 click 走渲染器输入路径；手机场景用真实触摸。
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { io } from 'socket.io-client';
import { startServer } from '../../../../server/app.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const SHOT_DIR = path.join(ROOT, 'screenshots', 'quick-draw', 'season2');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MODE = (process.argv[2] || 'qd').toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[e2e2]', ...a);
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

/* 对手 Bot：socket.io-client。plan[round] / plan['r:replay']：
 *   { fire, taps=1, gap=70, false }  —— go 后第 fire ms 起，连按 taps 次（间隔 gap）；false = armed 抢先开火 */
async function createBot(url, code, name, plan, opts = {}) {
  const socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false });
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  const join = await emitAck(socket, 'room:join', { code, name });
  if (!join || !join.ok) throw new Error(`bot join failed: ${JSON.stringify(join)}`);
  const bot = { socket, slot: join.slot, plan, events: [], fired: [], timers: new Set(), current: null, over: null, modeSent: false };
  const clearTimers = () => {
    for (const t of bot.timers) clearTimeout(t);
    bot.timers.clear();
  };
  const send = (payload) => socket.emit('game:input', payload);
  const shoot = (why) => {
    bot.fired.push({ round: bot.current, why, at: Date.now() });
    send({ type: 'shoot' });
  };
  function maybeMode() {
    if (opts.s2 && !bot.modeSent) {
      bot.modeSent = true;
      send({ type: 'mode', mode: 's2' });
    }
  }
  const planFor = (round, replay) => plan[`${round}:${replay}`] || plan[round] || {};
  socket.on('game:state', () => maybeMode());
  socket.on('game:event', (evt) => {
    if (!evt || typeof evt !== 'object') return;
    bot.events.push(evt);
    if (evt.type === 'round-intro') {
      clearTimers();
      maybeMode();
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
        const taps = Math.max(1, Math.min(4, p.taps || 1));
        const gap = p.gap == null ? 70 : p.gap;
        for (let i = 0; i < taps; i += 1) {
          const t = setTimeout(() => shoot(taps > 1 ? `fire${i + 1}` : 'fire'), p.fire + i * gap);
          bot.timers.add(t);
        }
      }
      if (p.focus != null) {
        const t = setTimeout(() => send({ type: 'focus' }), p.focus);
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

/* 页面内自动驾驶：真实 keydown(Space/F) / 按钮 click。plan 同 bot，另支持：
 *   focus: 'key'|'click'（ready 阶段开稳手）；early: ms（armed 阶段提前按一下，抢跑/被稳手挡） */
async function installPilot(page, plan) {
  await page.evaluate((pl) => {
    window.__pilotLog = [];
    const press = () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true }));
    };
    const pressF = () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', key: 'f', bubbles: true, cancelable: true }));
    };
    let armedTimer = null;
    let readyTimer = null;
    let lastKey = '';
    const handle = () => {
      const root = document.querySelector('.qd');
      if (!root) return;
      const phase = root.dataset.phase;
      const round = Number(root.querySelector('[data-round]')?.textContent || 0);
      const replay = Number(root.dataset.replay || 0);
      const key = `${phase}:${round}:${replay}`;
      if (key === lastKey) return;
      lastKey = key;
      const p = pl[`${round}:${replay}`] || pl[round] || {};
      clearTimeout(armedTimer);
      clearTimeout(readyTimer);
      if (phase === 'ready' && p.focus) {
        readyTimer = setTimeout(() => {
          if (p.focus === 'click') {
            const btn = document.querySelector('.qd__focus-btn');
            window.__pilotLog.push({ round, replay, kind: 'focus-click', btn: !!btn && !btn.hidden });
            if (btn) btn.click();
          } else {
            window.__pilotLog.push({ round, replay, kind: 'focus-key' });
            pressF();
          }
        }, p.focusAt == null ? 140 : p.focusAt);
      } else if (phase === 'armed' && p.early != null) {
        armedTimer = setTimeout(() => {
          window.__pilotLog.push({ round, replay, kind: 'early', at: performance.now() });
          press();
        }, p.early);
      } else if (phase === 'go') {
        const taps = Math.max(1, Math.min(4, p.taps || 1));
        const gap = p.gap == null ? 70 : p.gap;
        if (p.fire != null) {
          for (let i = 0; i < taps; i += 1) {
            setTimeout(() => {
              window.__pilotLog.push({ round, replay, kind: `fire${i + 1}`, at: performance.now() });
              press();
            }, p.fire + i * gap);
          }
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

/* 截图 / 结算采集；额外记录 HUD 文案（规则名、提示、mode） */
function startCapture(page, { prefix = '', maxMs = 110000, settle = true } = {}) {
  const st = { captures: [], hud: [], final: null, promise: null, feints: [] };
  st.promise = (async () => {
    const seen = new Set();
    const seenFeints = new Set();
    const start = Date.now();
    const shot = async (name) => {
      const file = path.join(SHOT_DIR, `${prefix}${name}.png`);
      try {
        await page.screenshot({ path: file, timeout: 7000 });
        return path.basename(file);
      } catch (_) {
        return null;
      }
    };
    while (Date.now() - start < maxMs) {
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
                  mode: r.dataset.mode || '',
                  tag: r.querySelector('[data-tag]')?.textContent || '',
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
        if (feint && !seenFeints.has(`${feint}:${round}`) && st.feints.length < 6) {
          seenFeints.add(`${feint}:${round}`);
          await sleep(50);
          const fb = await shot(`${pad2(st.captures.length)}-r${round}-feint-${feint}`);
          if (fb) st.captures.push({ file: fb, phase: `feint:${feint}`, round });
          st.feints.push(feint);
        }
        const key = `${phase}:${round}`;
        if (!seen.has(key) && ['intro', 'ready', 'armed', 'go', 'result', 'over'].includes(phase)) {
          seen.add(key);
          const waits = { intro: 560, ready: 260, armed: 520, go: 140, result: 400, over: 360 };
          const hud = { phase, round, ...info.qd };
          await sleep(waits[phase] || 300);
          const fb = await shot(`${pad2(st.captures.length)}-r${round}-${phase}`);
          if (fb) st.captures.push({ file: fb, phase, round });
          st.hud.push(hud);
        }
      }
      if (info.settlement && settle) {
        await sleep(750);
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
        break;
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

async function runWithBot(baseUrl, browser, { name, viewport, prefix, botPlan, pilotPlan, driver, maxMs = 110000, mobile = false }) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const bag = { consoleErrors: [], consoleWarns: [], pageErrors: [] };
  const result = summarize(bag, { scenario: name });
  let bot = null;
  const context = await browser.newContext(
    mobile
      ? { viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' }
      : { viewport, deviceScaleFactor: 1, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' },
  );
  try {
    const { page, code } = await openP1(context, baseUrl, '阿电', bag);
    log(name, 'room', code);
    bot = await createBot(baseUrl, code, '小霓', botPlan, { s2: true });
    await page.waitForFunction(() => document.querySelector('#seat-1')?.textContent?.includes('小霓'), null, { timeout: 5000 });
    await page.click('[data-action="select-game"][data-game-id="quick-draw"]');
    await sleep(420);
    const br = await emitAck(bot.socket, 'room:ready', { ready: true });
    if (!br || !br.ok) throw new Error('bot ready failed ' + JSON.stringify(br));
    await page.waitForSelector('#ready-btn:not([disabled])', { timeout: 4000 });
    await page.click('#ready-btn');
    await page.waitForSelector('#start-btn:not([disabled])', { timeout: 5000 });
    result.pageRef = page;
    if (pilotPlan) await installPilot(page, pilotPlan);
    const cap = startCapture(page, { prefix, maxMs });
    const startedAt = Date.now();
    await page.click('#start-btn');
    if (driver) await driver(page);
    await cap.promise;
    result.matchMs = Date.now() - startedAt;
    result.captures = cap.captures;
    result.hud = cap.hud;
    result.final = cap.final;
    result.pilotLog = await page.evaluate(() => window.__pilotLog || []);
    result.botEvents = bot.events.map((e) => ({
      type: e.type,
      round: e.round,
      replay: e.replay,
      slot: e.slot,
      outcome: e.outcome,
      winner: e.winner,
      reactionMs: e.reactionMs,
      scores: e.scores,
      rule: e.rule && e.rule.key,
      bountyEarned: e.bountyEarned,
      focusAfter: e.focusAfter,
    }));
    result.botOver = bot.over || null;
  } catch (err) {
    result.errors.push(String(err && err.stack ? err.stack : err));
    console.error('[e2e2] failed:', err);
    try {
      const pages = context.pages();
      if (pages[0]) await pages[0].screenshot({ path: path.join(SHOT_DIR, `${prefix}99-failure.png`) });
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

/* ------------------------------------------------------------------ */
/* 场景 1：桌面 · 打满 7 回合 5:4（含双枪/静音/赏金/逆风/决胜局）        */
/* ------------------------------------------------------------------ */
async function scenarioQd(baseUrl, browser) {
  const pilotPlan = {
    1: { fire: 300 },
    2: { fire: 250 }, // 双枪只按一下 → 未完成
    3: { fire: 280 },
    4: { fire: 480 },
    5: { fire: 260 },
    6: { fire: 240 }, // 双枪只按一下 → 未完成
    7: { fire: 280 },
  };
  const botPlan = {
    1: { fire: 650 },
    2: { fire: 230, taps: 2, gap: 60 }, // 完成 290 → P2 胜
    3: { fire: 600 },
    4: { fire: 250 }, // P2 赏金局胜（+2）
    5: { fire: 500 },
    6: { fire: 220, taps: 2, gap: 60 }, // 完成 280 → P2 胜
    7: { fire: 600 },
  };
  const r = await runWithBot(baseUrl, browser, {
    name: 'qd',
    viewport: { width: 1440, height: 900 },
    prefix: 's2-',
    botPlan,
    pilotPlan,
    maxMs: 120000,
  });
  const rr = r.botEvents.filter((e) => e.type === 'round-result');
  const outcomes = rr.map((e) => `r${e.round}:${e.rule}:${e.outcome}:w${e.winner}`);
  const expect = [
    'r1:standard:shot:w0',
    'r2:double:shot:w1',
    'r3:silent:shot:w0',
    'r4:bounty:shot:w1',
    'r5:crosswind:shot:w0',
    'r6:double:shot:w1',
    'r7:bountyFinal:shot:w0',
  ];
  const outcomeOk = JSON.stringify(outcomes) === JSON.stringify(expect);
  const finalOk =
    r.final &&
    r.final.winner === '0' &&
    r.final.cls.includes('is-win') &&
    String(r.final.sub).includes('5 : 4') &&
    String(r.final.stats).includes('赏金目标') &&
    String(r.final.stats).includes('稳手挡枪') &&
    String(r.final.stats).includes('回合得分 · 阿电 5 / 小霓 4');
  const hudTags = r.hud.map((h) => h.tag).join(' | ');
  const hudOk =
    hudTags.includes('赏金局 · 2 分') &&
    hudTags.includes('双枪局 · 1 分') &&
    hudTags.includes('静音局 · 1 分') &&
    hudTags.includes('逆风局 · 1 分') &&
    hudTags.includes('赏金决胜局 · 2 分') &&
    r.hud.some((h) => h.mode === 's2');
  const kinds = r.captures.map((c) => c.phase);
  const kindsOk = ['intro', 'ready', 'armed', 'go', 'result', 'over', 'settlement'].every((k) => kinds.includes(k));
  const clean = r.consoleErrors.length === 0 && r.pageErrors.length === 0;
  r.checks = { outcomeOk, finalOk, hudOk, kindsOk, clean, outcomes, hudTags: hudTags.slice(0, 300) };
  r.ok = outcomeOk && finalOk && hudOk && kindsOk && clean;
  if (!r.ok) r.errors.push('qd assertions failed');
  log('qd outcomes:', outcomes.join(' '));
  log('qd final:', JSON.stringify(r.final));
  return r;
}

/* ------------------------------------------------------------------ */
/* 场景 2：桌面 · 专注→稳手（F 键 / 按钮 click）+ 挡下抢跑 + 双枪 + 铁壁 + 闪电快手 */
/* ------------------------------------------------------------------ */
async function scenarioQdFocus(baseUrl, browser) {
  const pilotPlan = {
    1: { fire: 300 }, // P1 胜；双方 focus 1→2
    2: { fire: 200, taps: 2, gap: 70, focus: 'click', early: 260, focusAt: 120 }, // 按钮开稳手 → 提前按被挡 → GO 后双枪完成 270ms
    3: { fire: 280 },
    4: { fire: 300 }, // 赏金局 +2 → 5 分终局
  };
  const botPlan = {}; // 对手全程不按
  const r = await runWithBot(baseUrl, browser, {
    name: 'qd-focus',
    viewport: { width: 1440, height: 900 },
    prefix: 's2f-',
    botPlan,
    pilotPlan,
    maxMs: 90000,
  });
  const rr = r.botEvents.filter((e) => e.type === 'round-result');
  const outcomes = rr.map((e) => `r${e.round}:${e.rule}:${e.outcome}:w${e.winner}`);
  const expect = ['r1:standard:shot:w0', 'r2:double:shot:w0', 'r3:silent:shot:w0', 'r4:bounty:shot:w0'];
  const outcomeOk = JSON.stringify(outcomes) === JSON.stringify(expect);
  const r1 = rr[0];
  const r2 = rr[1];
  const r2FocusOk =
    r2 &&
    r2.outcome === 'shot' &&
    r2.winner === 0 &&
    Array.isArray(r2.reactionMs) &&
    r2.reactionMs[0] > 200 &&
    r2.reactionMs[0] < 500 &&
    Array.isArray(r2.bountyEarned) &&
    r2.bountyEarned[0].includes('iron') &&
    r2.bountyEarned[0].includes('ice') &&
    r2.focusAfter[0] === 0;
  const r1FocusOk = r1 && r1.focusAfter && r1.focusAfter[0] === 2 && r1.focusAfter[1] === 2;
  const earlyOk = r.botEvents.some((e) => e.type === 'steady' && e.slot === 0);
  const focusOk = (r.pilotLog || []).some((x) => x.kind === 'focus-click' && x.btn === true);
  const finalOk =
    r.final &&
    r.final.winner === '0' &&
    String(r.final.sub).includes('5 : 0') &&
    String(r.final.stats).includes('稳手挡枪 · 阿电 1 / 小霓 0') &&
    String(r.final.stats).includes('赏金目标 · 阿电 3/4 / 小霓 1/4');
  const clean = r.consoleErrors.length === 0 && r.pageErrors.length === 0;
  r.checks = { outcomeOk, r1FocusOk, r2FocusOk, earlyOk, focusOk, finalOk, clean, outcomes, pilotLog: r.pilotLog };
  r.ok = outcomeOk && r1FocusOk && r2FocusOk && earlyOk && focusOk && finalOk && clean;
  if (!r.ok) r.errors.push('qd-focus assertions failed');
  log('qd-focus outcomes:', outcomes.join(' '), 'earlyOk', earlyOk, 'focusOk', focusOk);
  log('qd-focus final:', JSON.stringify(r.final));
  return r;
}

/* ------------------------------------------------------------------ */
/* 场景 3：手机 390×844 触摸 · 触摸开火 + 点「稳手」按钮 + 触摸挡枪 + 双击双枪 */
/* ------------------------------------------------------------------ */
async function scenarioQdMobile(baseUrl, browser) {
  const result = summarize(
    { consoleErrors: [], consoleWarns: [], pageErrors: [] },
    { scenario: 'qd-mobile' },
  );
  let bot = null;
  const bag = { consoleErrors: [], consoleWarns: [], pageErrors: [] };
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
    log('qd-mobile room', code);
    bot = await createBot(baseUrl, code, '小霓', {}, { s2: true });
    await page.waitForFunction(() => document.querySelector('#seat-1')?.textContent?.includes('小霓'), null, { timeout: 5000 });
    await page.click('[data-action="select-game"][data-game-id="quick-draw"]');
    await sleep(420);
    const br = await emitAck(bot.socket, 'room:ready', { ready: true });
    if (!br || !br.ok) throw new Error('bot ready failed ' + JSON.stringify(br));
    await page.waitForSelector('#ready-btn:not([disabled])', { timeout: 4000 });
    await page.click('#ready-btn');
    await page.waitForSelector('#start-btn:not([disabled])', { timeout: 5000 });
    const cap = startCapture(page, { prefix: 's2m-', maxMs: 100000 });
    await page.click('#start-btn');
    const tapStage = async () => {
      const box = await page.locator('.qd').boundingBox();
      if (!box) throw new Error('no .qd box');
      await page.touchscreen.tap(box.x + box.width * 0.5, box.y + box.height * 0.52);
    };
    const waitPhase = (phase, round, timeout = 25000) =>
      page.waitForFunction(
        ({ p, r }) => {
          const el = document.querySelector('.qd');
          return el && el.dataset.phase === p && (!r || el.querySelector('[data-round]')?.textContent === String(r));
        },
        { p: phase, r: round || 0 },
        { timeout, polling: 'raf' },
      );
    // R1：GO 时触摸开火 → 1:0，双方专注 2
    await waitPhase('go', 1);
    await tapStage();
    // R2（双枪）：ready 点稳手按钮；armed 触摸提前按（被挡）；GO 后触摸两下完成双枪
    await waitPhase('ready', 2);
    await page.waitForSelector('.qd .qd__focus-btn:not([hidden])', { timeout: 3000 });
    await page.screenshot({ path: path.join(SHOT_DIR, 's2m-focus-btn-ready.png') });
    await page.locator('.qd__focus-btn').tap();
    await waitPhase('armed', 2);
    await sleep(260);
    await tapStage(); // 被稳手挡下
    await waitPhase('go', 2);
    await tapStage();
    await sleep(70);
    await tapStage(); // 完成双枪
    // R3：GO 触摸开火
    await waitPhase('go', 3);
    await tapStage();
    // R4 赏金局：GO 触摸开火 → +2 到 5 分终局
    await waitPhase('go', 4);
    await tapStage();
    await cap.promise;
    result.local = { page };
    result.captures = cap.captures;
    result.hud = cap.hud;
    result.final = cap.final;
    result.botEvents = bot.events.map((e) => ({
      type: e.type,
      round: e.round,
      replay: e.replay,
      slot: e.slot,
      outcome: e.outcome,
      winner: e.winner,
      rule: e.rule && e.rule.key,
      bountyEarned: e.bountyEarned,
      focusAfter: e.focusAfter,
    }));
    const rr = result.botEvents.filter((e) => e.type === 'round-result');
    const outcomes = rr.map((e) => `r${e.round}:${e.rule}:${e.outcome}:w${e.winner}`);
    const expect = ['r1:standard:shot:w0', 'r2:double:shot:w0', 'r3:silent:shot:w0', 'r4:bounty:shot:w0'];
    const outcomeOk = JSON.stringify(outcomes) === JSON.stringify(expect);
    const r2 = rr[1];
    const r2Ok =
      r2 && r2.outcome === 'shot' && r2.winner === 0 && Array.isArray(r2.bountyEarned) && r2.bountyEarned[0].includes('iron');
    const steadyEvent = result.botEvents.some((e) => e.type === 'steady' && e.slot === 0);
    const finalOk =
      result.final &&
      result.final.winner === '0' &&
      String(result.final.sub).includes('5 : 0') &&
      String(result.final.stats).includes('稳手挡枪 · 阿电 1 / 小霓 0');
    const kinds = cap.captures.map((c) => c.phase);
    const kindsOk = ['intro', 'ready', 'armed', 'go', 'result', 'over', 'settlement'].every((k) => kinds.includes(k));
    const clean = bag.consoleErrors.length === 0 && bag.pageErrors.length === 0;
    result.checks = { outcomeOk, r2Ok, steadyEvent, finalOk, kindsOk, clean, outcomes };
    result.ok = outcomeOk && r2Ok && steadyEvent && finalOk && kindsOk && clean;
    if (!result.ok) result.errors.push('qd-mobile assertions failed');
    log('qd-mobile outcomes:', outcomes.join(' '), 'steady', steadyEvent, 'final:', result.final?.sub);
  } catch (err) {
    result.errors.push(String(err && err.stack ? err.stack : err));
    console.error('[e2e2] qd-mobile failed:', err);
    try {
      const pages = context.pages();
      if (pages[0]) await pages[0].screenshot({ path: path.join(SHOT_DIR, 's2m-99-failure.png') });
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
  delete result.local;
  return result;
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const prefixes = {
    qd: ['s2-'],
    'qd-focus': ['s2f-'],
    'qd-mobile': ['s2m-'],
    all: ['s2-', 's2f-', 's2m-', 'e2-'],
  }[MODE] || [];
  for (const f of fs.readdirSync(SHOT_DIR)) {
    if (f.endsWith('.png') && prefixes.some((p) => f.startsWith(p))) {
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
  const runs = MODE === 'all' ? ['qd', 'qd-focus', 'qd-mobile'] : [MODE];
  const results = [];
  try {
    for (const name of runs) {
      let r;
      if (name === 'qd') r = await scenarioQd(baseUrl, browser);
      else if (name === 'qd-focus') r = await scenarioQdFocus(baseUrl, browser);
      else if (name === 'qd-mobile') r = await scenarioQdMobile(baseUrl, browser);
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
      matchMs: r.matchMs,
      outcomeCount: r.botEvents ? r.botEvents.filter((e) => e.type === 'round-result').length : 0,
      captureCount: r.captures?.length,
      pilotLog: r.pilotLog,
    })),
  };
  try {
    fs.writeFileSync(path.join(SHOT_DIR, `last-run-${MODE}.json`), JSON.stringify(report, null, 2));
  } catch (_) {}
  console.log('[e2e2] REPORT ' + JSON.stringify(report, null, 2));
  process.exit(allOk ? 0 : 2);
}

main();
