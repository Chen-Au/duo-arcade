// 《万物皆可借》完整流程 E2E（本地同屏，测试模式 2D 兜底渲染器）：
//   - 真实本地对局（同一份 shared/sim.js 由浏览器驱动）
//   - 失败复活：P1 跑下借物铺缺口 → 自动回检查点、不扣命
//   - 正常输入 autopilot（SOLUTION 114 步：goto/ability/wait/select/interact；小游戏由 P1 追球、P2 退到角落）
//   - 三幕 + 星光弹弹球 + 四星灯终章 → 结算/星屑/截图 → 回到借物铺
// 说明：?render=2d 只用于测试提速；3D 画面由 renderer-probe + 真实 3D 冒烟（run-e2e-playable/visual）验证。
//   node scripts/adventure/e2e-flow.mjs
import fs from 'node:fs';
import path from 'node:path';
import {
  launchEdge, openContext, openPage, startTestServer, waitFor, shot, Checks, SHOT_DIR,
} from './browser.mjs';

const checks = new Checks('e2e-flow');
const STOP_AFTER = Number(process.env.FLOW_STOP_AFTER || 0) || 0;
const TRACE = process.env.FLOW_TRACE === '1';
let server, browser;
const resultsDir = path.resolve('test-results/adventure');
fs.mkdirSync(resultsDir, { recursive: true });

try {
  server = await startTestServer({ port: 0 });
  const base = server.baseUrl;
  browser = await launchEdge();
  const ctx = await openContext(browser, { width: 1440, height: 900 });
  const { page, diag, pads } = await openPage(ctx, {
    url: `${base}/adventure/?quality=low&test=1&render=2d`,
    gamepads: 2,
    label: 'flow',
  });
  await pads.waitReady();
  const home = await waitFor(page, () => document.body.dataset.screen === 'home', { timeout: 18000 });
  checks.check('标题页加载', home, `screen=${await page.evaluate(() => document.body.dataset.screen)} · ${diag.summary()}`);

  // 进入本地同屏（DOM 点击；纯手柄导航路径由 e2e-pure-gamepad 覆盖）
  await page.evaluate(() => document.querySelector('#btn-local').click());
  await waitFor(page, () => document.body.dataset.screen === 'local', { timeout: 4000 });
  await page.waitForTimeout(400);
  const startEnabled = await page.evaluate(() => document.querySelector('#local-start-btn')?.disabled === false);
  checks.check('本地同屏：双虚拟手柄就绪，开始按钮可用（test 模式）', startEnabled, JSON.stringify(await page.evaluate(() => ({ hint: document.querySelector('#local-start-hint')?.textContent, pads: document.querySelector('#adv-pads-text')?.textContent }))));
  await page.evaluate(() => document.querySelector('#local-start-btn').click());
  await waitFor(page, () => document.body.dataset.screen === 'game', { timeout: 6000 });
  // 注意：预卷开始前的瞬间 #adv-preroll 也是 hidden，必须等模拟时间真正开始走动
  const runStart = await waitFor(page, () => {
    const s = window.__adventureTest?.snapshot?.();
    const pre = document.querySelector('#adv-preroll');
    return Boolean(s && s.phase === 'playing' && s.t > 150 && (!pre || pre.hidden));
  }, { timeout: 15000 });
  checks.check('本地开局：3-2-1 预卷结束，进入 act 0 / playing', runStart, JSON.stringify(await page.evaluate(() => {
    const s = window.__adventureTest?.snapshot?.();
    return s ? { phase: s.phase, act: s.act, t: s.t, p: s.players.map((p) => [p.x, p.z]) } : null;
  })));

  /* ---------- 1. 失败复活（正常输入，按键/方向由测试钩子送入共享模拟） ---------- */
  await page.evaluate(() => {
    const api = window.__adventureTest;
    const st = (window.__fallTest = { maxX: 0, respawned: false, done: false, samples: [] });
    const send = () => api.sendInput(0, { type: 'move', x: 1, z: 0 });
    let stopped = false;
    const mv = setInterval(() => { if (!stopped) send(); }, 35);
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(mv);
      api.sendInput(0, { type: 'move', x: 0, z: 0 });
      setTimeout(() => { clearInterval(mon); st.done = true; }, 140);
    };
    const mon = setInterval(() => {
      const s = api.snapshot();
      const p = s?.players?.[0];
      if (!p) return;
      st.maxX = Math.max(st.maxX, p.x);
      st.samples.push([+p.x.toFixed(2), +p.y.toFixed(2), p.respawning ? 1 : 0]);
      if (st.samples.length > 80) st.samples.shift();
      // 掉进缺口（x≈12..17）后回到检查点 1（x=2.5）
      if (st.maxX > 11 && p.x < 4.5 && !p.respawning && !st.respawned) {
        st.respawned = true;
        stop();
      }
    }, 25);
    setTimeout(stop, 12000);
  });
  await waitFor(page, () => window.__fallTest?.done === true, { timeout: 16000 });
  const fall = await page.evaluate(() => window.__fallTest);
  const afterFall = await page.evaluate(() => {
    const s = window.__adventureTest?.snapshot?.();
    return s ? { phase: s.phase, act: s.act, p0: { x: s.players[0].x, y: s.players[0].y, z: s.players[0].z, respawning: s.players[0].respawning }, bag: s.bag, cp: s.checkpoint } : null;
  });
  checks.check('失败复活：P1 跑下借物铺缺口 → 回检查点、不扣命、控制恢复',
    fall.maxX > 11 && fall.respawned && afterFall && afterFall.phase === 'playing' && afterFall.act === 0 && afterFall.p0.x < 4.5 && !afterFall.p0.respawning,
    JSON.stringify({ maxX: fall.maxX, respawned: fall.respawned, after: afterFall, lastSamples: fall.samples.slice(-6) }));
  await shot(page, 'flow-01-after-respawn');

  /* ---------- 2. 完整通关 autopilot（页面内 rAF；只调用 __adventureTest.sendInput / snapshot） ---------- */
  await page.evaluate(async (opts) => {
    const STOP_AFTER = Number(opts?.stopAfter) || 0;
    const TRACE = Boolean(opts?.trace);
    const api = window.__adventureTest;
    const levels = await import('/adventure/shared/levels.js');
    const queue = [];
    for (const key of Object.keys(levels.SOLUTION).sort((a, b) => Number(a) - Number(b))) {
      for (const st of levels.SOLUTION[key]) queue.push(st);
    }
    const st = (window.__botState = {
      qi: 0, total: queue.length, ticks: 0, done: false, error: null, simT: 0, act: 0,
      startedAt: performance.now(), lastPhase: 'playing', finishedAt: 0, log: [], trace: [],
    });
    const move = (slot, x, z) => api.sendInput(slot, { type: 'move', x, z });
    const stopAll = () => { move(0, 0, 0); move(1, 0, 0); };
    let stepState = null;
    let miniTicks = 0;
    // 计时一律用模拟时间 s.t（rAF/浏览器慢时，一个 rAF 可能跨 3–4 个模拟 tick；
    // 若按固定 16.7ms/rAF 计时，jump hold/wait 会被拉长约 3 倍，浮空跳就会错过落点）
    function reset(t) { stepState = { t0: t, best: Infinity, lastProgT: t, hop: false, hopAt: 0, wasGround: undefined, edgeJumpAt: 0 }; }
    function steer(s, slot, tx, tz, tol = 0.15) {
      const p = s.players[slot];
      if (!p) return 0;
      const dx = tx - p.x; const dz = tz - p.z;
      const d = Math.hypot(dx, dz);
      if (d <= tol) { move(slot, 0, 0); return 0; }
      const scale = Math.min(1, Math.max(0.3, d / 0.9));
      move(slot, (dx / d) * scale, (dz / d) * scale);
      return d;
    }
    function finish() {
      const s = api.snapshot();
      if (s && st.log.length < 240) {
        st.log.push({
          qi: st.qi, do: queue[st.qi]?.do, slot: queue[st.qi]?.slot, act: s.act,
          p: s.players.map((p) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, Math.round(p.z * 10) / 10]),
          bag: s.bag.slice(), sel: s.selected,
          recv: s.receivers.filter((r) => r.active).map((r) => r.id),
        });
      }
      // 若本轮 goto 的自动缘跳还按着跳跃，离开这一步前松开，避免影响后续能力/推门
      if (stepState && stepState.edgeJumpAt) {
        try { api.sendInput(queue[st.qi].slot, { type: 'jump-release' }); } catch { /* ignore */ }
      }
      st.qi += 1;
      stepState = null;
    }
    function playMini(s) {
      miniTicks += 1;
      if (!s.mini || s.mini.phase !== 'play') { stopAll(); return; }
      const p2 = s.players[1];
      if (Math.hypot(p2.x - 71.0, p2.z - 5.2) > 0.35) steer(s, 1, 71.0, 5.2, 0.25);
      else move(1, 0, 0);
      const ball = s.mini.ball;
      const p1 = s.players[0];
      if (p1.x > ball.x - 0.15 && Math.abs(p1.z - ball.z) < 2.2) {
        steer(s, 0, ball.x - 1.5, ball.z + (p1.z >= ball.z ? 2.2 : -2.2), 0.25);
      } else {
        steer(s, 0, ball.x, ball.z, 0.02);
      }
      if (miniTicks > 60 * 70) throw new Error('minigame strategy timeout');
    }
    function step() {
      const s = api.snapshot();
      if (!s) return;
      st.simT = s.t; st.act = s.act; st.lastPhase = s.phase;
      if (TRACE && st.trace.length < 1600 && ((s.act === 0 && st.qi >= 12 && st.qi <= 16) || (s.act === 2 && st.qi >= 84 && st.qi <= 89))) {
        st.trace.push({
          q: st.qi, tick: st.ticks, t: s.t,
          p0: [+s.players[0].x.toFixed(2), +s.players[0].y.toFixed(2), +s.players[0].z.toFixed(2), s.players[0].onGround ? 1 : 0],
          p1: [+s.players[1].x.toFixed(2), +s.players[1].y.toFixed(2), +s.players[1].z.toFixed(2), s.players[1].onGround ? 1 : 0],
          pad: s.receivers.find((r) => r.id === 'shop-bounce-pad')?.active ? 1 : 0,
          eff0: s.players[0].effect?.prop || null,
          eff1: s.players[1].effect?.prop || null,
          rem0: s.players[0].effect?.remainingMs ?? null,
          rem1: s.players[1].effect?.remainingMs ?? null,
        });
      }
      if (s.phase === 'complete') { stopAll(); st.done = true; st.finishedAt = performance.now(); return; }
      // 失败快速暴露：一幕的 SOLUTION 已走完却还没换幕（多半是门/弹跳板/站位时序出错）
      if (st.qi >= 24 && s.act === 0) throw new Error('act 0 did not transition after its 24 steps');
      if (st.qi >= 60 && s.act === 1) throw new Error('act 1 did not transition after its 60 steps');
      if (st.qi >= queue.length) {
        stopAll();
        if (s.phase === 'ending') return;
        return;
      }
      if (s.phase === 'minigame' || (s.mini && !s.miniDone && s.phase !== 'playing')) {
        st.wasMini = true;
        playMini(s);
        return;
      }
      // 小游戏改变了玩家位置（postSpawns）也消耗了模拟时间：回到主线后重置当前步骤计时/最佳距离，
      // 否则 goto 的 20s 超时会把小游戏时间算进去，或拿旧目标距离判断卡住。
      if (st.wasMini) { st.wasMini = false; stepState = null; }
      if (!stepState) reset(s.t);
      const q = queue[st.qi];
      const el = s.t - stepState.t0;
      if (q.do !== 'minigame') stopAll();
      switch (q.do) {
        case 'goto': {
          if (s.phase !== 'playing') {
            if (s.phase === 'ending' || s.phase === 'complete') { finish(); return; }
            if (el > 4000) throw new Error(`goto waiting in phase=${s.phase}`);
            break;
          }
          const p = s.players[q.slot];
          if (p.respawning) { if (el > 5000) throw new Error('respawn stuck'); break; }
          const d = Math.hypot(p.x - q.x, p.z - q.z);
          if (d <= (q.tol ?? 0.18)) { finish(); return; }
          steer(s, q.slot, q.x, q.z, 0.1);
          // 像真人一样在跑出平台边缘的瞬间接一个土狼跳，稳定跨过上层→下层的小缺口（不用于浮空跳/弹跳板）
          if (stepState.wasGround === undefined) stepState.wasGround = p.onGround;
          // 只在“走下边缘/下落”时补跳；弹跳板会把 vy 弹到 +13.6，此时补跳再松开反而会触发 jump-cut 削掉弹跳
          if (!p.onGround && stepState.wasGround && p.vy <= 1.0 && !stepState.edgeJumpAt && !stepState.hop && s.t - stepState.hopAt > 250) {
            api.sendInput(q.slot, { type: 'jump' });
            stepState.edgeJumpAt = s.t;
          }
          stepState.wasGround = p.onGround;
          if (stepState.edgeJumpAt && s.t - stepState.edgeJumpAt >= 120) {
            api.sendInput(q.slot, { type: 'jump-release' });
            stepState.edgeJumpAt = 0;
          }
          if (d < stepState.best - 0.02) { stepState.best = d; stepState.lastProgT = s.t; }
          if (s.t - stepState.lastProgT > 1800 && p.onGround && !stepState.hop) {
            api.sendInput(q.slot, { type: 'jump' }); stepState.hop = true; stepState.hopAt = s.t;
          }
          if (stepState.hop && s.t - stepState.hopAt > 150) {
            api.sendInput(q.slot, { type: 'jump-release' }); stepState.hop = false; stepState.lastProgT = s.t; stepState.best = d;
          }
          if (el > 20000) throw new Error(`goto timeout (${q.slot} → ${q.x},${q.z}) at ${JSON.stringify({ x: p.x, y: p.y, z: p.z })}`);
          break;
        }
        case 'wait': {
          if (el >= (q.ms ?? 0)) { finish(); return; }
          break;
        }
        case 'jump': {
          if (s.phase !== 'playing') break;
          if (el === 0) api.sendInput(q.slot, { type: 'jump' });
          // 浮空跳需要同时按住前进（真人也会边跳边推摇杆）；否则原地直上直下，浮空结束前过不了缺口
          const nxt = queue[st.qi + 1];
          if (nxt && nxt.do === 'goto' && nxt.slot === q.slot) steer(s, q.slot, nxt.x, nxt.z, 0.1);
          if (el >= (q.holdMs ?? 160)) {
            api.sendInput(q.slot, { type: 'jump-release' });
            finish();
            return;
          }
          break;
        }
        case 'ability': {
          if (el === 0) {
            const payload = { type: 'ability' };
            if (q.self === true) payload.self = true;
            api.sendInput(q.slot, payload);
          }
          if (el >= (q.waitMs ?? 0)) { finish(); return; }
          break;
        }
        case 'select': {
          if (s.selected === q.prop) { finish(); return; }
          if (!s.bag.includes(q.prop)) throw new Error(`bag ${JSON.stringify(s.bag)} missing ${q.prop}`);
          if (el > 300) throw new Error(`cannot select ${q.prop} (current ${s.selected})`);
          api.sendInput(q.slot, { type: 'cycle' });
          break;
        }
        case 'interact': {
          if (el === 0) api.sendInput(q.slot, { type: 'interact' });
          finish(); return;
        }
        default:
          throw new Error(`unknown step ${q.do}`);
      }
    }
    function loop() {
      if (st.done) return;
      try {
        step();
      } catch (err) {
        st.error = String((err && err.stack) || err);
        st.errorSnap = (() => {
          const s = api.snapshot();
          return s ? {
            act: s.act, phase: s.phase, bag: s.bag, selected: s.selected,
            players: s.players.map((p) => ({ x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), respawning: p.respawning })),
            door: s.door, prompt0: s.prompts?.[0], prompt1: s.prompts?.[1],
            receivers: s.receivers.map((r) => ({ id: r.id, active: r.active, x: +r.x.toFixed(2), y: +r.y.toFixed(2), z: +r.z.toFixed(2) })),
          } : null;
        })();
        st.done = true;
        stopAll();
        return;
      }
      st.ticks += 1;
      if (STOP_AFTER && st.qi >= STOP_AFTER) {
        st.done = true; st.stopped = true; stopAll(); return;
      }
      if (performance.now() - st.startedAt > 420000) {
        st.error = 'autopilot timeout (420s wall)';
        st.done = true;
        stopAll();
        return;
      }
      if (!st.done) requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  }, { stopAfter: STOP_AFTER, trace: TRACE });

  // 轮询/截图/超时保护
  let lastAct = -1; let miniShot = false; let endingShot = false; let maxAct = 0; let bestStars = 0;
  const seen = { acts: new Set(), mini: false, ending: false };
  const deadline = Date.now() + 440000;
  let botDone = false;
  while (Date.now() < deadline) {
    const info = await page.evaluate(() => {
      const b = window.__botState;
      const s = window.__adventureTest?.snapshot?.();
      return {
        done: b ? b.done : false, error: b?.error || null, qi: b?.qi, total: b?.total, ticks: b?.ticks, simT: b?.simT,
        act: s?.act ?? -1, phase: s?.phase ?? null, stars: s?.stars ?? 0,
        result: document.querySelector('#adv-result')?.hidden === false,
      };
    });
    bestStars = Math.max(bestStars, info.stars || 0);
    if (info.act >= 0) maxAct = Math.max(maxAct, info.act);
    if (info.act !== lastAct && info.phase === 'playing') {
      lastAct = info.act;
      seen.acts.add(info.act);
      await shot(page, `flow-act${info.act + 1}-playing`, { settleMs: 80 });
    }
    if (info.phase === 'minigame' && !miniShot) {
      miniShot = true; seen.mini = true;
      await page.waitForTimeout(450);
      await shot(page, 'flow-minigame', { settleMs: 60 });
    }
    if (info.phase === 'ending' && !endingShot) {
      endingShot = true; seen.ending = true;
      await page.waitForTimeout(350);
      await shot(page, 'flow-ending', { settleMs: 50 });
    }
    if (info.done) { botDone = true; if (info.result || STOP_AFTER) break; }
    await page.waitForTimeout(250);
  }
  const bot = await page.evaluate(() => ({ ...window.__botState, finished: window.__botState?.done, resultOpen: document.querySelector('#adv-result')?.hidden === false }));
  if (STOP_AFTER) {
    fs.writeFileSync(path.join(resultsDir, 'flow-trace.json'), JSON.stringify({ bot, stoppedAt: STOP_AFTER, snap: await page.evaluate(() => window.__adventureTest?.snapshot?.()) }, null, 2));
    console.log('DEBUG STOP', JSON.stringify({ qi: bot.qi, ticks: bot.ticks, stopped: bot.stopped, error: bot.error, traceLen: bot.trace?.length }));
    await browser.close();
    await server.stop();
    process.exit(0);
  }

  // 等结算层出现（game:over → shell 展示）
  let resultOpen = botDone;
  if (botDone) {
    resultOpen = await waitFor(page, () => document.querySelector('#adv-result')?.hidden === false, { timeout: 6000 }).catch(() => false);
  }
  const result = await page.evaluate(() => {
    const sec = document.querySelector('#adv-result');
    const t = (sel) => (document.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim();
    const s = window.__adventureTest?.snapshot?.();
    return {
      resultOpen: sec?.hidden === false,
      text: sec ? sec.innerText.replace(/\s+/g, ' ').trim().slice(0, 1000) : '',
      statsText: t('#result-stats, .result-stats, #result-body'),
      hidden: sec?.hidden,
      phase: s?.phase, act: s?.act, stars: s?.stars, miniWinner: s?.miniWinner,
      buttons: Array.from(sec?.querySelectorAll('[data-action]') || []).map((b) => ({ action: b.dataset.action, text: (b.textContent || '').replace(/\s+/g, ' ').trim(), hidden: b.hidden, disabled: b.disabled })),
    };
  });
  // 终章结束（complete）会抢在最后一步 wait 计时走完前出现，所以允许 qi = total - 1
  const stepsDone = bot.qi >= bot.total || (result.phase === 'complete' && bot.qi >= bot.total - 1);
  checks.check('autopilot 跑完三幕 + 小游戏 + 终章（无异常）', botDone && !bot.error && stepsDone && bot.act === 2 && result.phase === 'complete',
    JSON.stringify({ error: bot.error, snap: bot.errorSnap, qi: bot.qi, total: bot.total, ticks: bot.ticks, simT: bot.simT, act: bot.act, phase: result.phase, seen: { acts: [...seen.acts], mini: seen.mini, ending: seen.ending }, tail: (bot.log || []).slice(-8) }));
  checks.check('三幕与终章演出都实际发生（act 0/1/2 + minigame + ending）', seen.acts.has(0) && seen.acts.has(1) && seen.acts.has(2) && seen.mini && seen.ending,
    JSON.stringify({ acts: [...seen.acts], mini: seen.mini, ending: seen.ending }));
  checks.check('结算层出现，含用时/星屑/星光弹弹球/贴纸等完整结算', resultOpen && result.resultOpen && /(星屑|用时|弹弹|贴纸|万物|借物|通关|星光)/.test(result.text), result.text.slice(0, 500));
  checks.check('通关数据：星屑 9/9、终章完成、attended', bestStars === 9 && result.phase === 'complete', JSON.stringify({ stars: result.stars, bestStars, phase: result.phase, miniWinner: result.miniWinner }));
  await shot(page, 'flow-02-result', { settleMs: 400 });
  fs.writeFileSync(path.join(resultsDir, 'flow-result.json'), JSON.stringify({ bot, result, seen: { acts: [...seen.acts], mini: seen.mini, ending: seen.ending } }, null, 2));

  // 结算 → 回到借物铺
  const homeBtn = await page.evaluate(() => {
    const b = document.querySelector('[data-action="result-home"]');
    if (!b || b.hidden || b.disabled) return false;
    b.click();
    return true;
  });
  const backHome = homeBtn && await waitFor(page, () => document.body.dataset.screen === 'home', { timeout: 9000 });
  checks.check('结算「回到借物铺」→ 本地模式返回标题页', Boolean(backHome), `homeBtn=${homeBtn} screen=${await page.evaluate(() => document.body.dataset.screen)}`);
  await shot(page, 'flow-03-back-home');
  checks.check('全程 0 console error / 0 pageerror / 0 HTTP≥400', diag.total() === 0, JSON.stringify(diag.issues()).slice(0, 800));
  checks.note('autopilot', { qi: bot.qi, total: bot.total, ticks: bot.ticks, simT: bot.simT, error: bot.error });
  checks.note('screenshotsDir', SHOT_DIR);

  await browser.close();
  await server.stop();
  checks.save();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  checks.check('e2e-flow 无异常', false, err?.stack || String(err));
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  checks.save({ error: String(err?.stack || err) });
  process.exitCode = 1;
}
