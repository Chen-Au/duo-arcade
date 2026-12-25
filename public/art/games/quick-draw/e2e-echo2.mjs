// 回声灯阵 ECHO GRID · Season 2「深水回响」真实双浏览器 E2E
// 运行：node public/art/games/quick-draw/e2e-echo2.mjs [standard|long|all]
// P1 = 桌面 1440×900（键盘 WASD/方向键 + Enter + Q/E 技能）
// P2 = 手机 390×844 触摸（屏幕方向键 + 确认按钮；真实触摸）
// 两人各自从自己的私密线索（颜色/图案）+ 公开回响（低鸣/高鸣）+ 公开灯阵定位目标砖；
// 第 5 回合起角色互换后仍按实际线索种类推导；全程真实键盘/触摸输入，无任何直接服务器注入。
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startServer } from '../../../../server/app.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const SHOT_DIR = path.join(ROOT, 'screenshots', 'echo-grid', 'season2');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MODE = (process.argv[2] || 'standard').toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[e2e-echo2]', ...a);

const DIRS = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] };
const KEYS = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
const pad2 = (n) => String(n).padStart(2, '0');

async function getState(page) {
  return page.evaluate(() => (window.__echoGrid ? window.__echoGrid.getState() : null));
}
async function waitUntil(fn, timeout = 8000, label = 'cond', required = true) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeout) {
    try {
      if (await fn()) return true;
    } catch (err) {
      lastErr = err;
    }
    await sleep(40);
  }
  if (required) throw new Error(`waitUntil timeout: ${label}${lastErr ? ` (${lastErr.message})` : ''}`);
  return false;
}
async function shot(page, name) {
  try {
    const file = path.join(SHOT_DIR, name);
    await page.screenshot({ path: file, timeout: 8000 });
    return path.basename(file);
  } catch (_) {
    return null;
  }
}

function pathTo(st, slot, dest) {
  const g = st.grid || 6;
  const seals = st.special?.seals || [];
  const warps = st.special?.warps || [];
  const start = st.pos[slot][0] * g + st.pos[slot][1];
  const prev = new Map([[start, null]]);
  const q = [start];
  while (q.length) {
    const cur = q.shift();
    if (cur === dest) break;
    const r = Math.floor(cur / g);
    const c = cur % g;
    for (const [dir, [dr, dc]] of Object.entries(DIRS)) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nr >= g || nc < 0 || nc >= g) continue;
      let nt = nr * g + nc;
      if (seals.includes(nt)) continue;
      if (warps.includes(nt)) nt = warps[0] === nt ? warps[1] : warps[0];
      if (prev.has(nt)) continue;
      prev.set(nt, { from: cur, dir });
      q.push(nt);
    }
  }
  if (!prev.has(dest)) return null;
  const out = [];
  let cur = dest;
  while (prev.get(cur)) {
    const p = prev.get(cur);
    out.unshift(p.dir);
    cur = p.from;
  }
  return out;
}

function targetFromStates(s1, s2) {
  if (!s1 || !s2 || !s1.clue || !s2.clue || !Array.isArray(s1.tiles) || !s1.echoHint) return -1;
  let color = -1;
  let pattern = -1;
  for (const st of [s1, s2]) {
    if (st.clue.kind === 'color') color = st.clue.value;
    else if (st.clue.kind === 'pattern') pattern = st.clue.value;
  }
  if (color < 0 || pattern < 0) return -1;
  const code = color * 6 + pattern * 2 + s1.echoHint.value;
  return s1.tiles.indexOf(code);
}

async function movePlayerTo(page, slot, target, { mobile = false } = {}) {
  for (let guard = 0; guard < 60; guard += 1) {
    const st = await getState(page);
    const g = st.grid || 6;
    if (st.pos[slot][0] * g + st.pos[slot][1] === target) return;
    if (st.phase !== 'playing' || st.locked[slot] || st.briefing) {
      await sleep(100);
      continue;
    }
    const p = pathTo(st, slot, target);
    if (!p || !p.length) throw new Error(`no path for slot ${slot} from ${st.pos[slot]} to ${target}`);
    const dir = p[0];
    const before = st.pos[slot].join(',');
    if (mobile) await page.locator(`[data-x-dir="${dir}"]`).tap();
    else await page.keyboard.press(KEYS[dir]);
    const moved = await waitUntil(
      async () => {
        const s = await getState(page);
        return s && s.pos[slot].join(',') !== before;
      },
      1500,
      `move ${dir} slot ${slot}`,
      false,
    );
    if (!moved) await sleep(120);
  }
  throw new Error(`movePlayerTo stuck: slot ${slot} target ${target}`);
}

async function joinP2(context, baseUrl, code, name, bag) {
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') bag.consoleErrors.push(`[P2] ${msg.text()}`);
  });
  page.on('pageerror', (err) => bag.pageErrors.push(`[P2] ${String(err && err.stack ? err.stack : err)}`));
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#player-name', { timeout: 8000 });
  await page.fill('#player-name', name);
  await page.fill('#join-code', code);
  await page.click('button[data-action="join-room"]');
  await page.waitForSelector('#screen-lobby:not([hidden])', { timeout: 8000 });
  return page;
}

async function runScenario(baseUrl, browser, { length = 'standard' } = {}) {
  const label = length;
  const expectRounds = length === 'long' ? 8 : 7;
  const expectTotalMs = length === 'long' ? 240000 : 200000;
  const prefix = length === 'long' ? 'egl-' : 'eg-';
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const bag = { consoleErrors: [], pageErrors: [] };
  const result = { scenario: `echo2-${label}`, ok: false, checks: {}, errors: [], captures: [], events: [] };
  const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  let p1 = null;
  let p2 = null;
  try {
    p1 = await ctx1.newPage();
    p1.on('console', (msg) => {
      if (msg.type() === 'error') bag.consoleErrors.push(`[P1] ${msg.text()}`);
    });
    p1.on('pageerror', (err) => bag.pageErrors.push(`[P1] ${String(err && err.stack ? err.stack : err)}`));
    await p1.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await p1.waitForSelector('#player-name', { timeout: 8000 });
    await p1.fill('#player-name', '阿电');
    await p1.click('[data-action="create-room"]');
    await p1.waitForSelector('#screen-lobby:not([hidden])', { timeout: 8000 });
    const code = (await p1.textContent('#room-code')).trim();
    log(label, 'room', code);
    p2 = await joinP2(ctx2, baseUrl, code, '小霓', bag);
    await p1.waitForFunction(() => document.querySelector('#seat-1')?.textContent?.includes('小霓'), null, { timeout: 6000 });
    await p1.click('[data-action="select-game"][data-game-id="echo-grid"]');
    await sleep(450);
    await p2.waitForSelector('#ready-btn:not([disabled])', { timeout: 5000 });
    await p2.click('#ready-btn');
    await p1.waitForSelector('#ready-btn:not([disabled])', { timeout: 5000 });
    await p1.click('#ready-btn');
    await p1.waitForSelector('#start-btn:not([disabled])', { timeout: 6000 });
    await p1.click('#start-btn');

    // 1) 两边都进入经典 + briefing 覆盖层
    await waitUntil(async () => {
      const a = await getState(p1);
      const b = await getState(p2);
      return a && b && a.hasState && b.hasState && a.mode === 'briefing' && b.mode === 'briefing';
    }, 10000, 'briefing on both');
    await p1.waitForSelector('#egx-brief:not([hidden])', { timeout: 4000 });
    await p2.waitForSelector('#egx-brief:not([hidden])', { timeout: 4000 });
    await sleep(350);
    result.captures.push(await shot(p1, `${prefix}00-briefing-desktop.png`));
    result.captures.push(await shot(p2, `${prefix}00-briefing-mobile.png`));
    const briefText = await p1.evaluate(() => document.querySelector('#egx-brief')?.innerText || '');
    result.checks.briefing = briefText.includes('标准回声') && briefText.includes('深水长局') && briefText.includes('经典回声');

    // 2) P1 用真实点击选择难度 → 两边进入 deep
    await p1.locator(`[data-x-mode="${length}"]`).click();
    await waitUntil(async () => {
      const a = await getState(p1);
      const b = await getState(p2);
      return a && b && a.mode === 'deep' && b.mode === 'deep' && a.hasState && b.hasState;
    }, 8000, 'deep on both');
    let s1 = await getState(p1);
    let s2 = await getState(p2);
    result.checks.deepBoot =
      s1.grid === 6 &&
      s1.tiles.length === 36 &&
      s2.tiles.length === 36 &&
      s1.totalRounds === expectRounds &&
      s2.totalRounds === expectRounds &&
      s1.remainingMs <= expectTotalMs &&
      s1.remainingMs > expectTotalMs - 3000 &&
      s1.energy === 1 &&
      s2.energy === 1 &&
      s1.clue.kind === 'color' &&
      s2.clue.kind === 'pattern' &&
      s1.echoHint.label === s2.echoHint.label &&
      s1.special.warps.length === 2 &&
      s1.special.seals.length === 2 &&
      s1.special.wild >= 0;
    await sleep(500);
    result.captures.push(await shot(p1, `${prefix}01-round1-board.png`));
    result.captures.push(await shot(p2, `${prefix}01-round1-mobile.png`));

    // 3) 逐回合真实操作通关
    let roleSwapSeen = false;
    let skillsChecked = false;
    let freezePaused = false;
    let swapChecked = false;
    const energyLog = [];
    const tLoop0 = Date.now();
    for (let r = 1; r <= expectRounds; r += 1) {
      await waitUntil(async () => {
        const a = await getState(p1);
        const b = await getState(p2);
        return a && b && a.phase === 'playing' && b.phase === 'playing' && a.round === r && b.round === r && a.lit.length === r - 1;
      }, 15000, `round ${r} start`);
      s1 = await getState(p1);
      s2 = await getState(p2);
      // 线索角色 & 回响公开性
      const wantP1Kind = r >= 5 ? 'pattern' : 'color';
      const wantP2Kind = r >= 5 ? 'color' : 'pattern';
      result.checks[`clueRoleR${r}`] = s1.clue && s2.clue && s1.clue.kind === wantP1Kind && s2.clue.kind === wantP2Kind;
      result.checks[`echoPublicR${r}`] = s1.echoHint && s2.echoHint && s1.echoHint.value === s2.echoHint.value && s1.echoHint.label === s2.echoHint.label;
      if (r >= 5) result.checks.roleSwappedFlag = s1.roleSwapped === true && s2.roleSwapped === true && Array.isArray(s1.roles) && s1.roles[0] === 'pattern' && s1.roles[1] === 'color';
      const target = targetFromStates(s1, s2);
      if (target < 0) throw new Error(`cannot derive target at round ${r}`);
      result.checks[`targetNotSpecialR${r}`] = ![...s1.special.warps, ...s1.special.seals, s1.special.wild].includes(target);
      energyLog.push({ round: r, energy: s1.energy, wall: Date.now() - tLoop0, elapsed: s1.elapsedMs, remaining: s1.remainingMs, freeze: s1.freezeRemainingMs });

      // 第 2 回合：先走一步 → 真实键盘 Q 换位 → 真实键盘 E 定格；验证能量/位置/倒计时暂停
      if (r === 2 && !skillsChecked) {
        skillsChecked = true;
        const st = await getState(p1);
        const p = pathTo(st, 0, target);
        if (p && p.length) {
          await p1.keyboard.press(KEYS[p[0]]);
          await waitUntil(async () => {
            const a = await getState(p1);
            return a && a.pos[0].join(',') !== st.pos[0].join(',');
          }, 1600, 'p1 first step');
        }
        const before = await getState(p1);
        const before2 = await getState(p2);
        const eBefore = before.energy;
        // 换位（Q）
        await p1.keyboard.press('q');
        const swapped = await waitUntil(async () => {
          const a = await getState(p1);
          const b = await getState(p2);
          // pos[0] 永远是 P1 的位置、pos[1] 永远是 P2 的位置（两页各自读取同一份公共状态）
          return a && b && a.pos[0].join(',') === before2.pos[1].join(',') && b.pos[1].join(',') === before.pos[0].join(',');
        }, 2500, 'swap positions', false);
        if (swapped) {
          const after = await getState(p1);
          swapChecked = after.energy === eBefore - 1;
          result.checks.swap = swapChecked;
          result.debugSwap = { eBefore, beforePos: before.pos, before2Pos: before2.pos, afterPos: after.pos, afterEnergy: after.energy, swapped };
        } else {
          const a = await getState(p1);
          result.debugSwap = { eBefore, beforePos: before.pos, before2Pos: before2.pos, afterPos: a.pos, afterEnergy: a.energy, swapped: false };
        }
        // 定格（E）
        const t0 = await getState(p1);
        await p1.keyboard.press('e');
        const frozen = await waitUntil(async () => {
          const a = await getState(p1);
          return a && a.freezeRemainingMs > 0;
        }, 2500, 'freeze active', false);
        if (frozen) {
          const f0 = await getState(p1);
          await sleep(750);
          const f1 = await getState(p1);
          freezePaused = f1.remainingMs >= f0.remainingMs - 260 && f1.freezeRemainingMs > 0;
          result.checks.freeze = freezePaused && f1.energy === t0.energy - 1;
          result.debugFreeze = { t0Energy: t0.energy, f0Remain: f0.remainingMs, f1Remain: f1.remainingMs, f0Freeze: f0.freezeRemainingMs, f1Freeze: f1.freezeRemainingMs, f1Energy: f1.energy };
          result.captures.push(await shot(p1, `${prefix}02-round2-freeze-skill.png`));
        }
      }

      // 两人都走到目标砖（P1 键盘 / P2 手机触摸方向键）
      await movePlayerTo(p1, 0, target, { mobile: false });
      await movePlayerTo(p2, 1, target, { mobile: true });
      s1 = await getState(p1);
      s2 = await getState(p2);
      result.checks[`bothOnTargetR${r}`] = s1.pos[0].join(',') === s1.pos[1].join(',') && s1.pos[0].join(',') === `${Math.floor(target / 6)},${target % 6}`;
      // 确认：P1 键盘 Enter；P2 手机点确认
      await p1.keyboard.press('Enter');
      await p2.locator('[data-x-confirm]').tap();
      await waitUntil(async () => {
        const a = await getState(p1);
        const b = await getState(p2);
        if (!a || !b) return false;
        if (a.phase === 'over' || b.phase === 'over') return true;
        return a.round === r + 1 && b.round === r + 1 && a.lit.length === r && b.lit.length === r;
      }, 6000, `round ${r} clear`);
      s1 = await getState(p1);
      s2 = await getState(p2);
      result.checks[`clearedR${r}`] = s1.lit.includes(target) && s2.lit.includes(target);
      if (r === 4) {
        await waitUntil(async () => {
          const a = await getState(p1);
          const b = await getState(p2);
          return a && b && a.round === 5 && a.roleSwapped === true && b.roleSwapped === true;
        }, 5000, 'role swap at round 5');
        roleSwapSeen = true;
        await sleep(300);
        result.captures.push(await shot(p1, `${prefix}03-round5-roleswapped.png`));
      }
      if (r === 1) {
        await sleep(250);
        result.captures.push(await shot(p1, `${prefix}02-round2-board.png`));
      }
    }
    result.checks.roleSwapSeen = roleSwapSeen;
    result.checks.skillsChecked = skillsChecked && swapChecked && freezePaused;
    result.energyLog = energyLog;

    // 4) 通关：两边结束层 + 结算
    await waitUntil(async () => {
      const a = await getState(p1);
      const b = await getState(p2);
      return a && b && a.phase === 'over' && b.phase === 'over';
    }, 8000, 'over on both');
    await waitUntil(async () => {
      const a = await getState(p1);
      const b = await getState(p2);
      return a && b && a.over && b.over;
    }, 8000, 'over payload');
    await p1.waitForSelector('#eg-end:not([hidden])', { timeout: 5000 });
    await p2.waitForSelector('#eg-end:not([hidden])', { timeout: 5000 });
    await sleep(500);
    result.captures.push(await shot(p1, `${prefix}04-end-overlay.png`));
    result.captures.push(await shot(p2, `${prefix}04-end-mobile.png`));
    const over1 = (await getState(p1)).over;
    const over2 = (await getState(p2)).over;
    const endText = await p1.evaluate(() => document.querySelector('#eg-end')?.innerText || '');
    result.checks.endOverlay =
      over1.reason === 'cleared' &&
      over1.failed === false &&
      over1.title === '灯阵全亮' &&
      over1.summary === `${expectRounds} / ${expectRounds} 回合全亮` &&
      over2.summary === over1.summary &&
      endText.includes('灯阵全亮') &&
      endText.includes(`${expectRounds} / ${expectRounds} 回合全亮`) &&
      endText.includes('模式') &&
      endText.includes(length === 'long' ? '深水长局' : '标准回声');
    await p1.waitForSelector('#result-layer:not([hidden])', { timeout: 12000 });
    await sleep(700);
    result.captures.push(await shot(p1, `${prefix}05-settlement.png`));
    const settlement = await p1.evaluate(() => {
      const layer = document.querySelector('#result-layer');
      return {
        hidden: layer?.hidden,
        winner: layer?.dataset.winner,
        stats: document.querySelector('#result-stats')?.innerText || '',
        title: document.querySelector('#result-title')?.textContent || '',
      };
    });
    result.settlement = settlement;
    result.checks.settlement =
      settlement.hidden === false &&
      String(settlement.title).includes('灯阵全亮') &&
      String(settlement.stats).includes('回合全亮') &&
      String(settlement.stats).includes(`${expectRounds} / ${expectRounds}`) &&
      String(settlement.stats).includes('回响能量');
    result.checks.clean = bag.consoleErrors.length === 0 && bag.pageErrors.length === 0;
    result.ok = Object.values(result.checks).every(Boolean);
    if (!result.ok) result.errors.push('some checks failed: ' + Object.entries(result.checks).filter(([, v]) => !v).map(([k]) => k).join(','));
  } catch (err) {
    result.errors.push(String(err && err.stack ? err.stack : err));
    console.error('[e2e-echo2] failed:', err);
    try {
      if (p1) result.captures.push(await shot(p1, `${prefix}99-failure-p1.png`));
      if (p2) result.captures.push(await shot(p2, `${prefix}99-failure-p2.png`));
    } catch (_) {}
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
  return result;
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const f of fs.readdirSync(SHOT_DIR)) {
    const prefixes = MODE === 'all' ? ['eg-', 'egl-'] : MODE === 'long' ? ['egl-'] : ['eg-'];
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
  const runs = MODE === 'all' ? ['standard', 'long'] : [MODE];
  const results = [];
  try {
    for (const length of runs) {
      if (length !== 'standard' && length !== 'long') throw new Error('unknown mode ' + length);
      const r = await runScenario(baseUrl, browser, { length });
      results.push(r);
      log(`== echo2-${length}: ${r.ok ? 'PASS' : 'FAIL'} ==`);
    }
  } finally {
    try {
      await browser.close();
    } catch (_) {}
    try {
      await server.close();
    } catch (_) {}
  }
  const report = { mode: MODE, ok: results.every((r) => r.ok), results };
  try {
    fs.writeFileSync(path.join(SHOT_DIR, `last-run-echo2-${MODE}.json`), JSON.stringify(report, null, 2));
  } catch (_) {}
  console.log('[e2e-echo2] REPORT ' + JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 2);
}

main();
