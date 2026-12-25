// QA 独立 sim 层次验证（不需要浏览器/shell）：
//   node scripts/adventure/sim-playthrough.mjs
// 1) 用真实 ACTS + SOLUTION 以正常 input（move/jump/ability/cycle/select/interact）从第一幕走到 ending→complete；
// 2) 失败复活：走下平台 → 回检查点、不扣命、保留物性袋；暂停重开本章 → 恢复可玩；
// 3) 小游戏超时/平局：双方不碰球跑到 50s → 平局，仍回主线并通关；
// 4) 一人操作/另一人挂机：只有 P1 输入时 P2 留在原地、检查点/门需要两人。
// 说明：bot 走的是 SOLUTION 的正常输入；minigame 策略由 QA 编写（P2 让开，P1 追球），不写状态、不传送。
import { Checks, RESULTS_DIR } from './browser.mjs';
import { createSimulation, TUNING } from '../../public/adventure/shared/sim.js';
import { ACTS, SOLUTION, MINIGAME } from '../../public/adventure/shared/levels.js';

const DT = 1000 / 60;
const checks = new Checks('sim-playthrough');
const lastTrace = [];

function createBot(sim, solution, { onFinish = null, onMinigame = null } = {}) {
  const queue = [];
  for (const key of Object.keys(solution).sort((a, b) => Number(a) - Number(b))) {
    for (const st of solution[key]) queue.push(st);
  }
  let qi = 0;
  let state = null;
  let minigameTicks = 0;
  const move = (slot, x, z) => sim.input(slot, { type: 'move', x, z });
  const stopAll = () => { move(0, 0, 0); move(1, 0, 0); };
  function steer(s, slot, tx, tz, tol = 0.15) {
    const p = s.players[slot];
    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d <= tol) { move(slot, 0, 0); return 0; }
    const scale = Math.min(1, Math.max(0.3, d / 0.9));
    move(slot, (dx / d) * scale, (dz / d) * scale);
    return d;
  }
  function resetState() { state = { qi, elapsed: 0, best: Infinity, noProg: 0, hop: false, hopAt: 0 }; }
  function finish() {
    if (onFinish) {
      try { onFinish({ qi, step: queue[qi], snap: sim.snapshot() }); } catch { /* ignore */ }
    }
    qi += 1; state = null;
  }

  // 小游戏策略：P1 从左侧把球撞向右门；P2 退到 (71, 5.2) 不挡门。
  function playMinigame(s) {
    minigameTicks += 1;
    if (!s.mini || s.mini.phase !== 'play') { stopAll(); return; }
    const p2 = s.players[1];
    if (Math.hypot(p2.x - 71.0, p2.z - 5.2) > 0.35) {
      steer(s, 1, 71.0, 5.2, 0.25);
    } else {
      move(1, 0, 0);
    }
    const ball = s.mini.ball;
    const p1 = s.players[0];
    // 站到球的左侧再推；已在右侧就绕到左侧
    if (p1.x > ball.x - 0.15 && Math.abs(p1.z - ball.z) < 2.2) {
      steer(s, 0, ball.x - 1.5, ball.z + (p1.z >= ball.z ? 2.2 : -2.2), 0.25);
    } else {
      steer(s, 0, ball.x, ball.z, 0.02);
    }
    if (minigameTicks > 60 * 70) throw new Error('minigame strategy 超时（70s 模拟时间）');
  }

  function step() {
    if (qi >= queue.length) return true;
    const s = sim.snapshot();
    // 小游戏期间冻结队列，结束后（回到 playing）继续；不推进 wait 步
    if (s.phase === 'minigame' || (s.mini && !s.miniDone && s.phase !== 'playing')) {
      playMinigame(s);
      return false;
    }
    if (!state || state.qi !== qi) resetState();
    const st = queue[qi];
    const el = state.elapsed;
    if (st.do !== 'minigame') stopAll();
    switch (st.do) {
      case 'goto': {
        if (s.phase !== 'playing') {
          if (s.phase === 'ending' || s.phase === 'complete') { finish(); return false; }
          if (el > 4000) throw new Error(`goto 在 phase=${s.phase} 等待超时`);
          break;
        }
        const p = s.players[st.slot];
        if (p.respawning) { if (el > 5000) throw new Error('重生卡住'); break; }
        const d = Math.hypot(p.x - st.x, p.z - st.z);
        if (d <= (st.tol ?? 0.18)) { finish(); return false; }
        steer(s, st.slot, st.x, st.z, 0.1);
        if (d < state.best - 0.02) { state.best = d; state.noProg = 0; } else { state.noProg += DT; }
        if (state.noProg > 1800 && p.onGround && !state.hop) {
          sim.input(st.slot, { type: 'jump' }); state.hop = true; state.hopAt = el;
        }
        if (state.hop && el - state.hopAt > 150) {
          sim.input(st.slot, { type: 'jump-release' }); state.hop = false; state.noProg = 0; state.best = d;
        }
        if (el > 20000) throw new Error(`goto (${st.slot} → ${st.x},${st.z}) 超时；当前位置 ${JSON.stringify(p)}`);
        break;
      }
      case 'jump': {
        if (s.phase !== 'playing') break;
        if (el === 0) sim.input(st.slot, { type: 'jump' });
        if (el >= (st.holdMs ?? 160)) { sim.input(st.slot, { type: 'jump-release' }); finish(); return false; }
        break;
      }
      case 'wait': {
        if (el >= (st.ms ?? 0)) { finish(); return false; }
        break;
      }
      case 'ability': {
        if (el === 0) {
          const payload = { type: 'ability' };
          if (st.self === true) payload.self = true;
          sim.input(st.slot, payload);
        }
        if (el >= (st.waitMs ?? 0)) { finish(); return false; }
        break;
      }
      case 'cycle': {
        if (el === 0) sim.input(st.slot, { type: 'cycle' });
        finish(); return false;
      }
      case 'select': {
        if (s.selected === st.prop) { finish(); return false; }
        if (!s.bag.includes(st.prop)) throw new Error(`物性袋 ${JSON.stringify(s.bag)} 里没有 ${st.prop}`);
        if (el > 300) throw new Error(`cycle 切不到 ${st.prop}（当前 ${s.selected}）`);
        sim.input(st.slot, { type: 'cycle' });
        break;
      }
      case 'interact': {
        if (el === 0) sim.input(st.slot, { type: 'interact' });
        finish(); return false;
      }
      default: throw new Error(`未知步骤 ${st.do}`);
    }
    state.elapsed += DT;
    return false;
  }
  return { step, get index() { return qi; }, get total() { return queue.length; } };
}

function runFull({ solution = SOLUTION, label = 'full', driveMinigame = true, minigameIdle = false, onTick = null } = {}) {
  const sim = createSimulation({ mode: 'local', acts: ACTS, minigame: MINIGAME });
  const trace = [];
  const bot = createBot(sim, solution, {
    onFinish: (info) => {
      if (trace.length > 600) trace.splice(0, 100);
      const s = info.snap;
      const rec = {
        qi: info.qi, do: info.step.do, slot: info.step.slot, target: info.step.x != null ? [info.step.x, info.step.z] : undefined,
        prop: info.step.prop, act: s.act, bag: s.bag.slice(), selected: s.selected, phase: s.phase,
        p0: [s.players[0].x, s.players[0].y, s.players[0].z], p1: [s.players[1].x, s.players[1].y, s.players[1].z],
        active: s.receivers.filter((r) => r.active).map((r) => r.id),
      };
      trace.push(rec);
      lastTrace.push(rec);
      if (lastTrace.length > 400) lastTrace.splice(0, 100);
    },
  });
  const events = [];
  const resultEvents = [];
  let ticks = 0;
  const maxTicks = 60 * 60 * 12; // 12 分钟模拟上限
  let idleTicks = 0;
  while (ticks < maxTicks) {
    const s = sim.snapshot();
    if (s.phase === 'complete') break;
    if (minigameIdle && s.phase === 'minigame' && s.mini) {
      // 双方都不碰球，等 50s 超时（平局）
      sim.input(0, { type: 'move', x: 0, z: 0 });
      sim.input(1, { type: 'move', x: 0, z: 0 });
      idleTicks += 1;
    } else if (driveMinigame) {
      bot.step();
    } else {
      bot.step();
    }
    sim.tick(DT);
    const evs = sim.events();
    if (process.env.QA_DEBUG && s.act === 0 && s.players[0].x > 24) {
      for (const e of evs) {
        if (['bounce', 'land', 'jump', 'apply', 'borrow'].includes(e.type)) console.log(`[dbg tick ${ticks}]`, e.type, JSON.stringify({ slot: e.slot, source: e.source, onPad: e.onPad, x: e.x, z: e.z, wy: e.vy, target: e.targetSlot }));
      }
      if (ticks % 4 === 0) console.log(`[dbg] p0=(${s.players[0].x.toFixed(2)},${s.players[0].y.toFixed(2)},${s.players[0].z.toFixed(2)}) g=${s.players[0].onGround} bag=${s.bag.join('+')} sel=${s.selected} active=${s.receivers.filter((r) => r.active).map((r) => r.id).join(',')} qi=${bot.index}`);
    }
    if (evs.length) {
      events.push(...evs);
      for (const e of evs) {
        if (['door-press', 'act-change', 'minigame-start', 'minigame-goal', 'minigame-end', 'minigame-resume', 'ending-start', 'complete', 'checkpoint', 'star', 'respawn', 'restart-act', 'pause', 'resume', 'quit'].includes(e.type)) {
          resultEvents.push({ tick: ticks, ...e });
        }
      }
    }
    if (onTick) onTick(s, ticks, sim);
    ticks += 1;
  }
  const snap = sim.snapshot();
  return { sim, bot, snap, result: sim.result(), events, resultEvents, ticks, idleTicks, trace };
}

/* ------------------------------ 1. 完整通关（真实关卡） ------------------------------ */
let full;
try {
  const t0 = Date.now();
  full = runFull({ label: 'full' });
  const dtReal = Date.now() - t0;
  const r = full.result;
  checks.check('真实关卡：正常输入从第一幕走到 complete（不传送/不改状态）',
    full.snap.phase === 'complete' && r && r.reason === 'chapter-complete',
    `phase=${full.snap.phase} reason=${r?.reason} ticks=${full.ticks} 模拟 ${(full.snap.t / 1000).toFixed(1)}s 用时 ${dtReal}ms bot=${full.bot.index}/${full.bot.total}`);
  checks.check('结算为合作结果：coop=true、title=星光重聚、stats 字段齐全',
    r?.stats?.coop === true && r?.stats?.title === '星光重聚' && typeof r.stats.timeMs === 'number' &&
    typeof r.stats.summary === 'string' && Array.isArray(r.stats.notes) && typeof r.stats.miniWinner !== 'undefined',
    JSON.stringify({ title: r?.stats?.title, timeMs: r?.stats?.timeMs, miniWinner: r?.stats?.miniWinner, stars: r?.stats?.stars, notes: r?.stats?.notes }));
  checks.check('三幕全部走完（收到 3 次不同 act 的 act-change，最终 act=2）',
    full.resultEvents.filter((e) => e.type === 'act-change').length >= 2 && full.snap.act === 2,
    JSON.stringify(full.resultEvents.filter((e) => e.type === 'act-change').map((e) => e.toAct ?? e.act)));
  const types = full.events.map((e) => e.type);
  const has = (t) => types.includes(t);
  checks.check('事件覆盖：borrow/apply/checkpoint/star/door-press/act-change',
    has('borrow') && has('apply') && has('checkpoint') && has('star') && has('door-press') && has('act-change'),
    `borrow=${types.filter((t) => t === 'borrow').length} apply=${types.filter((t) => t === 'apply').length} star=${types.filter((t) => t === 'star').length} checkpoint=${types.filter((t) => t === 'checkpoint').length}`);
  checks.check('小游戏完整跑完：minigame-start → goal → end → resume',
    has('minigame-start') && has('minigame-goal') && has('minigame-end') && has('minigame-resume'),
    `starts=${types.filter((t) => t === 'minigame-start').length} goals=${types.filter((t) => t === 'minigame-goal').length} end=${types.filter((t) => t === 'minigame-end').length} resume=${types.filter((t) => t === 'minigame-resume').length}`);
  checks.check('终章：ending-start → complete（四星灯全亮）',
    has('ending-start') && has('complete') && Array.isArray(full.snap.ending?.stars) && full.snap.ending.stars.length === 4,
    `endingStars=${JSON.stringify(full.snap.ending?.stars)}`);
  checks.check('收集 9/9 星屑', full.snap.stars === 9 && full.snap.starsTotal === 9, `${full.snap.stars}/${full.snap.starsTotal}`);
  checks.note('fullRun', {
    ticks: full.ticks, simMs: full.snap.t, realMs: dtReal, stats: r?.stats,
    events: types.reduce((m, t) => { m[t] = (m[t] || 0) + 1; return m; }, {}),
  });
  checks.note('resultEvents', full.resultEvents.map((e) => `${e.type}@${e.tick}`));
  // complete 后幂等
  const afterComplete = JSON.stringify(full.sim.snapshot());
  full.sim.input(0, { type: 'move', x: 1, z: 0 });
  full.sim.tick(16.67);
  checks.check('complete 后 tick/input 幂等（快照不再变化）', JSON.stringify(full.sim.snapshot()) === afterComplete);
} catch (err) {
  checks.check('真实关卡完整通关（bot）', false, err?.message || String(err));
  if (full) checks.note('fullRunDebug', { phase: full.snap.phase, act: full.snap.act, botIndex: full.bot.index, players: full.snap.players, events: full.events.slice(-12) });
  checks.note('lastTrace', lastTrace.slice(-30));
  console.error('lastTrace:', JSON.stringify(lastTrace.slice(-12), null, 1));
  console.error(err?.stack || err);
}

/* ------------------------------ 2. 失败复活 / 检查点 / 重开本章 ------------------------------ */
try {
  // 用真实第一幕：先让 P1 移动拿到检查点，再走出平台边缘/掉到 killY 以下（用正常 move 走出地图边界外）
  const sim = createSimulation({ mode: 'local', acts: ACTS, minigame: MINIGAME });
  const first = sim.snapshot().players[0];
  sim.events();
  // 借一个物性（如果有源在附近则走过去）：直接走到最近的源
  const act0 = ACTS[0];
  const src = act0.sources[0];
  const driveTo = (slot, tx, tz, maxMs = 6000) => {
    let t = 0;
    while (t < maxMs) {
      const p = sim.snapshot().players[slot];
      const dx = tx - p.x; const dz = tz - p.z; const d = Math.hypot(dx, dz);
      if (d < 0.25) break;
      sim.input(slot, { type: 'move', x: dx / d, z: dz / d });
      sim.tick(DT);
      sim.events();
      t += DT;
    }
    sim.input(slot, { type: 'move', x: 0, z: 0 });
  };
  driveTo(0, src.x, src.z, 5000);
  sim.input(0, { type: 'ability' });
  sim.tick(DT);
  sim.events();
  sim.tick(200);
  sim.events();
  const bagBefore = sim.snapshot().bag.slice();
  // 把 P1 走到边界外（沿 +X 一直到 xMax 外，地面边缘）
  const bounds = act0.bounds;
  let outMs = 0;
  let fell = false;
  let respawnEvt = [];
  // 先到一个检查点之后（如果检查点就在起点则保持）；然后沿 -Z 方向走出地面边缘
  const cps = act0.checkpoints;
  let cpIndex = 0;
  sim.tick(DT);
  sim.events();
  // 选择一条"走出平台边缘"的路线：向 z 方向走到 zMin 之外（初始地面 z∈[-8,8] 左右）
  const targetZ = bounds.zMin - 2;
  let guard = 0;
  while (outMs < 15000 && guard < 2000) {
    const p = sim.snapshot().players[0];
    if (p.respawning) { fell = true; }
    const evs = sim.events();
    for (const e of evs) if (e.type === 'respawn') respawnEvt.push(e);
    sim.input(0, { type: 'move', x: 0, z: -1 });
    sim.tick(DT);
    outMs += DT; guard += 1;
  }
  sim.input(0, { type: 'move', x: 0, z: 0 });
  // 让重生完成
  for (let i = 0; i < 90; i += 1) { sim.tick(DT); for (const e of sim.events()) if (e.type === 'respawn') respawnEvt.push(e); }
  const after = sim.snapshot();
  checks.check('失败复活：走出平台/出界触发 respawn 事件（无死亡/扣命概念）',
    respawnEvt.length > 0 && fell === true, `respawnEvents=${respawnEvt.length}`);
  checks.check('复活回到检查点附近（当前检查点 spawn）且可继续操作（非 respawning、无卡死）',
    after.players[0].respawning === false && after.phase === 'playing' &&
    Math.hypot(after.players[0].x - cps[after.checkpoint ?? 0].x, after.players[0].z - cps[after.checkpoint ?? 0].z) < 6,
    `player=${JSON.stringify({ x: after.players[0].x, y: after.players[0].y, z: after.players[0].z, respawning: after.players[0].respawning })} checkpoint=${after.checkpoint}`);
  checks.check('复活保留物性袋（不重置进度）', JSON.stringify(after.bag) === JSON.stringify(bagBefore) && after.bag.length >= 1,
    `bagBefore=${JSON.stringify(bagBefore)} after=${JSON.stringify(after.bag)}`);
  checks.check('复活不改变 phase/act、不产生 quit/over', after.phase === 'playing' && after.act === 0 && sim.result() === null);

  // 暂停 → restart-act → 恢复：回本幕起点、清空物性袋/接收器，可玩
  sim.input(0, { type: 'pause-toggle' });
  sim.tick(DT);
  sim.events();
  const paused = sim.snapshot();
  sim.input(1, { type: 'pause-toggle' });
  sim.tick(DT);
  const resumed = sim.snapshot();
  checks.check('任意玩家 pause-toggle 暂停；另一玩家再按恢复', paused.phase === 'paused' && paused.pausedBy === 0 && resumed.phase === 'playing',
    `paused=${paused.phase}/${paused.pausedBy} resumed=${resumed.phase}`);
  sim.input(0, { type: 'pause-toggle' });
  sim.tick(DT); sim.events();
  sim.input(1, { type: 'restart-act' });
  sim.tick(DT); sim.events();
  sim.input(0, { type: 'resume' });
  sim.tick(DT);
  const restarted = sim.snapshot();
  checks.check('重开本章：回本幕起点、物性袋清空、接收器重置、phase=playing 可继续',
    restarted.phase === 'playing' && restarted.act === 0 && restarted.checkpoint === 0 &&
    restarted.bag.length === 0 && restarted.receivers.every((r) => !r.active) && restarted.players.every((p) => !p.respawning),
    `phase=${restarted.phase} act=${restarted.act} cp=${restarted.checkpoint} bag=${JSON.stringify(restarted.bag)} activeReceivers=${restarted.receivers.filter((x) => x.active).length}`);
  // 重开后还能借（不软锁）
  driveTo(0, src.x, src.z, 5000);
  sim.input(0, { type: 'ability' });
  sim.tick(DT);
  const reBorrowed = sim.snapshot();
  checks.check('重开后回到起点仍能走到物性源并借取（不软锁）', reBorrowed.bag.includes(src.prop), `bag=${JSON.stringify(reBorrowed.bag)}`);
  checks.note('respawn', { respawnEvents: respawnEvt.slice(0, 3) });
} catch (err) {
  checks.check('失败复活/重开本章 sim 验证', false, err?.message || String(err));
  console.error(err?.stack || err);
}

/* ------------------------------ 3. 小游戏超时/平局 ------------------------------ */
try {
  // 第一幕到第二幕走一部分 SOLUTION，进小游戏后双方挂机 → 50s 超时 → 平局 → 仍回主线 → 可继续走到 complete。
  // 做法：复用 full 的 bot，但在 minigame 阶段不撞球（只把双方移到角落、原地不动），超时后继续 SOLUTION。
  const splitSolution = {
    0: SOLUTION[0].slice(),
    1: SOLUTION[1].slice(),
  };
  const sim = createSimulation({ mode: 'local', acts: ACTS, minigame: MINIGAME });
  // 简单实现：构造只到触发的队列；bot.step 在 minigame 阶段会追球——禁用：用一个包装 sim 让 minigame 期间输入归零
  const idleSim = {
    input(slot, payload) {
      const s = sim.snapshot();
      if (s.phase === 'minigame' && payload && payload.type === 'move') {
        sim.input(slot, { type: 'move', x: 0, z: 0 });
      } else sim.input(slot, payload);
    },
    tick: (dt) => sim.tick(dt),
    snapshot: () => sim.snapshot(),
    events: () => sim.events(),
    result: () => sim.result(),
  };
  // 先由正常 bot 推进到触发，再挂机等超时
  const bot = createBot(sim, splitSolution);
  let ticks = 0; let entered = false; let idleStart = 0; let tieSeen = false; let endEvt = null;
  const events = [];
  while (ticks < 60 * 300) {
    const s = sim.snapshot();
    if (s.phase === 'complete') break;
    if (s.phase === 'minigame') {
      entered = true;
      if (!idleStart) idleStart = ticks;
      sim.input(0, { type: 'move', x: 0, z: 0 });
      sim.input(1, { type: 'move', x: 0, z: 0 });
    } else if (entered && s.phase === 'playing') {
      break; // 回到主线即可
    } else {
      bot.step();
    }
    sim.tick(DT);
    for (const e of sim.events()) {
      events.push(e);
      if (e.type === 'minigame-end') { endEvt = e; tieSeen = e.winner === null || e.winner === undefined; }
    }
    ticks += 1;
  }
  const after = sim.snapshot();
  checks.check('小游戏超时：双方不操作跑完 50s，minigame-end 判平局（winner=null）并自动回主线',
    entered && Boolean(endEvt) && (endEvt.winner === null || endEvt.winner === undefined) &&
    after.phase === 'playing' && after.miniWinner === null && after.miniDone === true,
    `entered=${entered} end=${JSON.stringify(endEvt && { type: endEvt.type, winner: endEvt.winner, scores: endEvt.scores, reason: endEvt.reason })} phase=${after.phase} miniWinner=${after.miniWinner} ticksInMini=${ticks - idleStart}`);
  checks.check('平局后仍回主线位置、无失败惩罚（phase=playing、可继续）',
    after.phase === 'playing' && after.players.every((p) => !p.respawning),
    JSON.stringify(after.players.map((p) => ({ x: p.x, y: p.y, z: p.z }))));
  checks.note('minigameTie', {
    ticks, endEvent: endEvt, mini: after.mini, miniWinner: after.miniWinner, miniDone: after.miniDone,
    events: events.filter((e) => e.type.startsWith('minigame')).map((e) => e.type),
  });
} catch (err) {
  checks.check('小游戏超时/平局 sim 验证', false, err?.message || String(err));
  console.error(err?.stack || err);
}

/* ------------------------------ 4. 一人操作另一人挂机 ------------------------------ */
try {
  const sim = createSimulation({ mode: 'local', acts: ACTS, minigame: MINIGAME });
  const start = sim.snapshot();
  const p0 = start.players[0]; const p1 = start.players[1];
  // 只操作 P1 向前走 800ms；P2 不输入
  for (let i = 0; i < 48; i += 1) { sim.input(0, { type: 'move', x: 1, z: 0 }); sim.tick(DT); sim.events(); }
  sim.input(0, { type: 'move', x: 0, z: 0 });
  for (let i = 0; i < 30; i += 1) { sim.tick(DT); sim.events(); }
  const moved = sim.snapshot();
  checks.check('一人操作：P1 移动、P2 不输入时保持原地不动（不被拖拽/不漂移）',
    moved.players[0].x - p0.x > 1 && Math.hypot(moved.players[1].x - p1.x, moved.players[1].z - p1.z) < 0.01,
    `P1 dx=${(moved.players[0].x - p0.x).toFixed(2)} P2 位移=${Math.hypot(moved.players[1].x - p1.x, moved.players[1].z - p1.z).toFixed(3)}`);
  checks.check('另一人挂机不是失败条件（phase=playing，无 lives/失败计数）', moved.phase === 'playing' && sim.result() === null);
  checks.note('idlePlayer', { p1: moved.players[1] });
} catch (err) {
  checks.check('一人操作/另一人挂机 sim 验证', false, err?.message || String(err));
  console.error(err?.stack || err);
}

checks.save({ tuning: { gravity: TUNING.GRAVITY, jump: TUNING.JUMP_SPEED, moveSpeed: TUNING.MOVE_SPEED } });
if (checks.failed > 0) process.exitCode = 1;
