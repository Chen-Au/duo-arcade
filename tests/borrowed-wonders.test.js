// 《万物皆可借》BORROWED WONDERS — 共享模拟测试（node:test）
// 运行：node --test tests/borrowed-wonders.test.js
// 说明：核心机制测试使用本文件内自带的 3 幕 fixture（与 brief §3 schema 一致），
//       不依赖 level-dev 的 levels.js 是否就绪；当 public/adventure/shared/levels.js
//       与 SOLUTION 就绪后，另有真实关卡的通关测试自动启用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSimulation, TUNING, SIM_VERSION } from '../public/adventure/shared/sim.js';
import { PROP_KEYS, PROPS, EFFECTS, EFFECT_DURATION_MS, propName } from '../public/adventure/shared/properties.js';

const DT = 1000 / 60;
const ft = (n) => Math.round(n * 1000) / 1000; // float 容差工具

/* ========================================================================== *
 * 1. 便携 fixture：三幕、全机制、可被 bot 用正常 input 通关
 * ========================================================================== */
function buildFixture() {
  const shop = {
    id: 'fx-shop',
    no: 1,
    title: '打烊后的借物铺',
    en: 'AFTER HOURS',
    theme: 'shop',
    bounds: { xMin: -2, xMax: 35, zMin: -6, zMax: 6, killY: -6 },
    spawns: [
      { x: 1.5, y: 0.05, z: -0.6 },
      { x: 1.5, y: 0.05, z: 0.6 },
    ],
    checkpoints: [
      { id: 'fx-shop-0', x: 1.5, y: 0, z: 0, r: 2.2, spawn0: { x: 1.5, y: 0.05, z: -0.6 }, spawn1: { x: 1.5, y: 0.05, z: 0.6 } },
      { id: 'fx-shop-1', x: 19.5, y: 0, z: 0, r: 2.4, spawn0: { x: 19.5, y: 0.05, z: -0.55 }, spawn1: { x: 19.5, y: 0.05, z: 0.55 } },
    ],
    platforms: [
      { id: 'floorA', x: 5, y: -0.5, z: 0, w: 14, h: 1, d: 12, style: 'wood', kind: 'floor' },
      { id: 'floorB', x: 25, y: -0.5, z: 0, w: 18, h: 1, d: 12, style: 'wood', kind: 'floor' },
      { id: 'shelf', x: 24, y: 2.0, z: 4.5, w: 4, h: 0.4, d: 2, style: 'shelf' },
    ],
    sources: [
      { id: 'balloon', prop: 'float', x: 4.5, y: 1.5, z: 0, r: 2.4, visual: 'balloon', label: '气球' },
      { id: 'spring', prop: 'bounce', x: 23, y: 1.5, z: 0, r: 2.4, visual: 'spring', label: '弹簧玩具' },
    ],
    receivers: [
      {
        id: 'cloud-bridge', accepts: 'float', kind: 'rise', x: 14, y: -1.7, z: 0, w: 4, h: 1, d: 6,
        move: { x: 0, y: 1.2, z: 0 }, durationMs: 900, solid: true, visual: 'cloudBridge', label: '云桥',
      },
      {
        id: 'spring-pad', accepts: 'bounce', kind: 'bouncePad', x: 26, y: 0.25, z: -3.2, w: 2.4, h: 0.5, d: 2.4,
        move: { x: 0, y: 0, z: 0 }, durationMs: 0, solid: true, visual: 'springPad', label: '弹跳板',
      },
    ],
    doors: [{ id: 'door-shop', x: 32, y: 1.0, z: 0, r: 2.2, toAct: 1, label: '去浮空夜市' }],
    collectibles: [
      { id: 'fx-shop-star-1', x: 8, y: 0.8, z: 4, r: 1.0 },
      { id: 'fx-shop-star-2', x: 20, y: 0.8, z: -4, r: 1.0 },
      { id: 'fx-shop-star-3', x: 30, y: 0.8, z: 4, r: 1.0 },
    ],
    anchors: [],
    hints: [],
    minigame: null,
  };

  const market = {
    id: 'fx-market',
    no: 2,
    title: '浮空夜市',
    en: 'FLOATING MARKET',
    theme: 'market',
    bounds: { xMin: -2, xMax: 48, zMin: -9, zMax: 9, killY: -8 },
    spawns: [
      { x: 1.5, y: 0.05, z: -0.6 },
      { x: 1.5, y: 0.05, z: 0.6 },
    ],
    checkpoints: [
      { id: 'fx-market-0', x: 1.5, y: 0, z: 0, r: 2.2, spawn0: { x: 1.5, y: 0.05, z: -0.6 }, spawn1: { x: 1.5, y: 0.05, z: 0.6 } },
      { id: 'fx-market-1', x: 8, y: 0, z: 0, r: 2.4, spawn0: { x: 8, y: 0.05, z: -0.55 }, spawn1: { x: 8, y: 0.05, z: 0.55 } },
      { id: 'fx-market-2', x: 44, y: 0, z: 0, r: 2.6, spawn0: { x: 44, y: 0.05, z: -0.7 }, spawn1: { x: 44, y: 0.05, z: 0.7 } },
    ],
    platforms: [{ id: 'floor', x: 23, y: -0.5, z: 0, w: 50, h: 1, d: 18, style: 'cushion', kind: 'floor' }],
    sources: [
      { id: 'pudding', prop: 'bounce', x: 5, y: 1.5, z: 0, r: 2.4, visual: 'pudding', label: '弹弹布丁' },
      { id: 'popsicle', prop: 'slick', x: 9, y: 1.5, z: 2, r: 2.4, visual: 'popsicle', label: '冰棒' },
    ],
    receivers: [],
    doors: [{ id: 'door-market', x: 46.5, y: 1.0, z: 0, r: 2.2, toAct: 2, label: '去星光钟楼' }],
    collectibles: [
      { id: 'fx-market-star-1', x: 8, y: 0.8, z: -5, r: 1.0 },
      { id: 'fx-market-star-2', x: 15, y: 0.8, z: 5, r: 1.0 },
      { id: 'fx-market-star-3', x: 44, y: 0.8, z: 4, r: 1.0 },
    ],
    anchors: [],
    hints: [],
    minigame: {
      act: 1,
      trigger: { x: 26, y: 0, z: 0, r: 3.0 },
      arena: { xMin: 10, xMax: 42, zMin: -6, zMax: 6 },
      goals: { left: { x: 12, z: 0, r: 2.0 }, right: { x: 40, z: 0, r: 2.0 } },
      spawns: [{ x: 16, y: 0.05, z: 0 }, { x: 36, y: 0.05, z: 0 }],
      postSpawns: [{ x: 44, y: 0.05, z: -0.7 }, { x: 44, y: 0.05, z: 0.7 }],
      postCheckpoint: 2,
      ballStart: { x: 26, z: 0 },
      winScore: 2,
      durationMs: 50000,
      introMs: 3000,
      goalPauseMs: 1000,
      endHoldMs: 3000,
      label: '星光弹弹球',
    },
  };

  const starLamp = (id, accepts, x, label) => ({
    id, accepts, kind: 'star', x, y: 1.0, z: 0, w: 0.9, h: 0.9, d: 0.9,
    move: { x: 0, y: 0, z: 0 }, durationMs: 0, solid: false, visual: 'starLamp', label, finale: true,
  });
  const tower = {
    id: 'fx-tower',
    no: 3,
    title: '星光钟楼',
    en: 'STAR CLOCKTOWER',
    theme: 'tower',
    bounds: { xMin: -2, xMax: 36, zMin: -8, zMax: 8, killY: -8 },
    spawns: [
      { x: 1.5, y: 0.05, z: -0.6 },
      { x: 1.5, y: 0.05, z: 0.6 },
    ],
    checkpoints: [
      { id: 'fx-tower-0', x: 1.5, y: 0, z: 0, r: 2.2, spawn0: { x: 1.5, y: 0.05, z: -0.6 }, spawn1: { x: 1.5, y: 0.05, z: 0.6 } },
      { id: 'fx-tower-1', x: 8, y: 0, z: 0, r: 2.4, spawn0: { x: 8, y: 0.05, z: -0.55 }, spawn1: { x: 8, y: 0.05, z: 0.55 } },
    ],
    platforms: [{ id: 'floor', x: 17, y: -0.5, z: 0, w: 38, h: 1, d: 16, style: 'metal', kind: 'floor' }],
    sources: [
      { id: 'src-float', prop: 'float', x: 4.5, y: 1.5, z: -2, r: 2.4, visual: 'cloud', label: '浮力星' },
      { id: 'src-bounce', prop: 'bounce', x: 4.5, y: 1.5, z: 2, r: 2.4, visual: 'ball', label: '弹力星' },
      { id: 'src-slick', prop: 'slick', x: 10, y: 1.5, z: -2, r: 2.4, visual: 'ice', label: '滑力星' },
      { id: 'src-magnet', prop: 'magnet', x: 10, y: 1.5, z: 2, r: 2.4, visual: 'magnet', label: '磁力星' },
    ],
    receivers: [
      starLamp('lamp-float', 'float', 20, '浮力星灯'),
      starLamp('lamp-bounce', 'bounce', 22.5, '弹力星灯'),
      starLamp('lamp-slick', 'slick', 25, '滑力星灯'),
      starLamp('lamp-magnet', 'magnet', 27.5, '磁力星灯'),
    ],
    doors: [],
    collectibles: [
      { id: 'fx-tower-star-1', x: 8, y: 0.8, z: 5, r: 1.0 },
      { id: 'fx-tower-star-2', x: 16, y: 0.8, z: -4, r: 1.0 },
      { id: 'fx-tower-star-3', x: 30, y: 0.8, z: 5, r: 1.0 },
    ],
    anchors: [{ id: 'anchor-1', x: 30, y: 1, z: -5, r: 8 }],
    hints: [],
    minigame: null,
  };

  return { acts: [shop, market, tower], minigame: market.minigame };
}

/** 完整通关脚本：只使用正常 input（move/jump/ability/cycle/interact），没有后门 */
function fixtureSolution() {
  return {
    0: [
      // 星屑 1 → 借浮力 → P2 赋予云桥 → 过桥 → 星屑 2 → 借弹力 → P2 强制给自己弹力 → 推门
      { do: 'goto', slot: 0, x: 8, z: 4 },
      { do: 'goto', slot: 0, x: 4.5, z: 0 },
      { do: 'ability', slot: 0 },
      { do: 'goto', slot: 1, x: 10.8, z: 1.2 },
      { do: 'ability', slot: 1 },
      { do: 'wait', ms: 1100 },
      { do: 'goto', slot: 0, x: 18, z: 0 },
      { do: 'goto', slot: 0, x: 20, z: -4 },
      { do: 'goto', slot: 0, x: 23, z: 0 },
      { do: 'ability', slot: 0 },
      { do: 'goto', slot: 1, x: 23, z: 1.0 },
      { do: 'ability', slot: 1, self: true },
      { do: 'wait', ms: 120 },
      // P2 按住跳跃：落地自动再弹（bounce 效果 + bounce 事件）
      { do: 'jump', slot: 1, holdMs: 1500 },
      { do: 'wait', ms: 1300 },
      { do: 'goto', slot: 0, x: 30, z: 4 },
      { do: 'goto', slot: 0, x: 31.8, z: -0.5 },
      { do: 'interact', slot: 0 },
      { do: 'goto', slot: 1, x: 31.8, z: 0.5 },
      { do: 'interact', slot: 1 },
      { do: 'wait', ms: 700 },
    ],
    1: [
      // 星屑 → 借弹力+滑力 → P2 切到弹力 → 双方进触发区 → 小游戏（P1 连进两球）→ 星屑 → 推门
      { do: 'goto', slot: 0, x: 8, z: -5 },
      { do: 'goto', slot: 0, x: 5, z: 0 },
      { do: 'ability', slot: 0 },
      { do: 'goto', slot: 0, x: 9, z: 2 },
      { do: 'ability', slot: 0 },
      { do: 'select', slot: 1, prop: 'bounce' },
      { do: 'goto', slot: 0, x: 15, z: 5 },
      { do: 'goto', slot: 0, x: 25, z: 0 },
      { do: 'goto', slot: 1, x: 27, z: 0 },
      { do: 'minigame' },
      { do: 'goto', slot: 0, x: 44, z: 4 },
      { do: 'goto', slot: 0, x: 46.3, z: -0.5 },
      { do: 'interact', slot: 0 },
      { do: 'goto', slot: 1, x: 46.3, z: 0.5 },
      { do: 'interact', slot: 1 },
      { do: 'wait', ms: 700 },
    ],
    2: [
      // 星屑 1/2/3 → 借齐四性 → P2 依次点亮四星灯 → 终章
      { do: 'goto', slot: 0, x: 8, z: 5 },
      { do: 'goto', slot: 0, x: 16, z: -4 },
      { do: 'goto', slot: 0, x: 30, z: 5 },
      { do: 'goto', slot: 0, x: 4.5, z: -2 },
      { do: 'ability', slot: 0 },
      { do: 'goto', slot: 0, x: 4.5, z: 2 },
      { do: 'ability', slot: 0 },
      { do: 'goto', slot: 0, x: 10, z: -2 },
      { do: 'ability', slot: 0 },
      { do: 'goto', slot: 0, x: 10, z: 2 },
      { do: 'ability', slot: 0 },
      { do: 'goto', slot: 1, x: 20, z: 0 },
      { do: 'select', slot: 1, prop: 'float' },
      { do: 'ability', slot: 1 },
      { do: 'goto', slot: 1, x: 22.5, z: 0 },
      { do: 'select', slot: 1, prop: 'bounce' },
      { do: 'ability', slot: 1 },
      { do: 'goto', slot: 1, x: 25, z: 0 },
      { do: 'select', slot: 1, prop: 'slick' },
      { do: 'ability', slot: 1 },
      { do: 'goto', slot: 1, x: 27.5, z: 0 },
      { do: 'select', slot: 1, prop: 'magnet' },
      { do: 'ability', slot: 1 },
    ],
  };
}

/* ========================================================================== *
 * 2. 自动玩家：只发正常 input；goto / jump / ability / cycle / select / interact / wait / minigame
 * ========================================================================== */
function createBot(sim, solution, { dt = DT, minigame = null } = {}) {
  const queue = [];
  for (const key of Object.keys(solution).sort((a, b) => Number(a) - Number(b))) {
    for (const st of solution[key]) queue.push(st);
  }
  let qi = 0;
  let state = { qi: -1, elapsed: 0, best: Infinity, noProg: 0, hop: false, hopAt: 0 };
  let finished = false;

  // 小游戏策略：P2 躲到球场远侧角落，P1 追球把球撞进右门（P1 得分）。
  // 场地从 MINIGAME 读取（与 fixture / 真实关卡都兼容）；默认值仅作兜底。
  const arena = (() => {
    const a = minigame?.arena;
    if (a && ['xMin', 'xMax', 'zMin', 'zMax'].every((k) => typeof a[k] === 'number')) {
      return { xMin: a.xMin, xMax: a.xMax, zMin: a.zMin, zMax: a.zMax };
    }
    if (a && typeof a.cx === 'number' && typeof a.cz === 'number' && typeof a.r === 'number') {
      return { xMin: a.cx - a.r, xMax: a.cx + a.r, zMin: a.cz - a.r, zMax: a.cz + a.r };
    }
    return { xMin: -10, xMax: 10, zMin: -6, zMax: 6 };
  })();
  const retreat = { x: (arena.xMin + arena.xMax) / 2, z: arena.zMax - 1.0 };

  const move = (slot, x, z) => sim.input(slot, { type: 'move', x, z });
  const stopAll = () => {
    move(0, 0, 0);
    move(1, 0, 0);
  };

  function driveMini(s) {
    if (!s.mini || s.mini.phase !== 'play') {
      stopAll();
      return;
    }
    const p2 = s.players[1];
    const d2 = Math.hypot(p2.x - retreat.x, p2.z - retreat.z);
    if (d2 > 0.45) {
      const k = Math.min(1, Math.max(0.35, d2 / 0.9));
      move(1, ((retreat.x - p2.x) / d2) * k, ((retreat.z - p2.z) / d2) * k);
    } else {
      move(1, 0, 0);
    }
    const p1 = s.players[0];
    const bx = s.mini.ball.x;
    const bz = s.mini.ball.z;
    const dx = bx - p1.x;
    const dz = bz - p1.z;
    const d = Math.hypot(dx, dz) || 1;
    move(0, dx / d, dz / d);
  }

  function fail(msg) {
    const s = sim.snapshot();
    throw new Error(
      `bot 失败 @ step#${qi} ${JSON.stringify(queue[qi] ?? null)}: ${msg}\n` +
        `  act=${s.act} phase=${s.phase} t=${s.t}\n` +
        `  players=${JSON.stringify(s.players.map((p) => ({ slot: p.slot, x: p.x, y: p.y, z: p.z, g: p.onGround, resp: p.respawning, eff: p.effect?.prop ?? null, lock: p.controlLockMs })))}\n` +
        `  bag=${JSON.stringify(s.bag)} selected=${s.selected} receivers=${JSON.stringify(s.receivers.map((r) => ({ id: r.id, a: r.active, x: r.x, y: r.y, z: r.z, moving: r.moving })))}\n` +
        `  mini=${JSON.stringify(s.mini)} prompts=${JSON.stringify(s.prompts)}`,
    );
  }

  function steer(s, slot, tx, tz, tol = 0.15) {
    const p = s.players[slot];
    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d <= tol) {
      move(slot, 0, 0);
      return 0;
    }
    const scale = Math.min(1, Math.max(0.3, d / 0.9));
    move(slot, (dx / d) * scale, (dz / d) * scale);
    return d;
  }

  function finish() {
    qi += 1;
    state = { qi: -1, elapsed: 0, best: Infinity, noProg: 0, hop: false, hopAt: 0 };
  }

  /** 推进一步；返回 true 表示整个脚本已执行完 */
  function step() {
    if (qi >= queue.length) return true;
    const s = sim.snapshot();
    const st = queue[qi];
    if (state.qi !== qi) state = { qi, elapsed: 0, best: Infinity, noProg: 0, hop: false, hopAt: 0 };
    const el = state.elapsed;

    // 每一步默认停止，之后按需覆盖
    if (st.do !== 'minigame') stopAll();

    // 小游戏自动接管：真实关卡的 SOLUTION 没有单独的 minigame 步；
    // 任何步骤执行到一半发现进了小游戏 → 先按策略打完，再继续原步骤（不消耗该步骤的 elapsed）。
    if (s.phase === 'minigame' && st.do !== 'minigame') {
      driveMini(s);
      return false;
    }

    switch (st.do) {
      case 'goto': {
        if (s.phase !== 'playing') {
          // 走到触发区时可能被自动拉进小游戏；交给下一步 minigame 处理
          if (s.phase === 'minigame' || s.phase === 'ending' || s.phase === 'complete') {
            finish();
            return false;
          }
          if (el > 3000) fail(`phase=${s.phase} 时 goto 无法进行`);
          break;
        }
        const p = s.players[st.slot];
        if (!p) fail('bad slot');
        if (p.respawning) {
          if (el > 5000) fail('重生卡住');
          break;
        }
        const d = Math.hypot(p.x - st.x, p.z - st.z);
        if (d <= (st.tol ?? 0.18)) {
          finish();
          return false;
        }
        steer(s, st.slot, st.x, st.z, 0.1);
        if (d < state.best - 0.02) {
          state.best = d;
          state.noProg = 0;
        } else {
          state.noProg += dt;
        }
        // 卡住时小跳一下（只对平地小台阶有效）
        if (state.noProg > 1800 && p.onGround && !state.hop) {
          sim.input(st.slot, { type: 'jump' });
          state.hop = true;
          state.hopAt = el;
        }
        if (state.hop && el - state.hopAt > 150) {
          sim.input(st.slot, { type: 'jump-release' });
          state.hop = false;
          state.noProg = 0;
          state.best = d;
        }
        if (el > 20000) fail('goto 超时');
        break;
      }
      case 'jump': {
        if (s.phase !== 'playing') break;
        if (el === 0) sim.input(st.slot, { type: 'jump' });
        if (el >= (st.holdMs ?? 160)) {
          sim.input(st.slot, { type: 'jump-release' });
          finish();
          return false;
        }
        break;
      }
      case 'wait': {
        if (el >= (st.ms ?? 0)) {
          finish();
          return false;
        }
        break;
      }
      case 'ability': {
        if (el === 0) {
          const payload = { type: 'ability' };
          if (st.self === true) payload.self = true;
          sim.input(st.slot, payload);
          if (st.waitMs) {
            state.abilityWait = st.waitMs;
          }
        }
        if (el >= (st.waitMs ?? 0)) {
          finish();
          return false;
        }
        break;
      }
      case 'cycle': {
        if (el === 0) sim.input(st.slot, { type: 'cycle' });
        finish();
        return false;
      }
      case 'select': {
        if (s.selected === st.prop) {
          finish();
          return false;
        }
        if (!s.bag.includes(st.prop)) fail(`物性袋 ${JSON.stringify(s.bag)} 里没有 ${st.prop}`);
        if (el > 300) fail(`cycle 切不到 ${st.prop}（当前 ${s.selected}）`);
        sim.input(st.slot, { type: 'cycle' });
        break;
      }
      case 'interact': {
        if (el === 0) sim.input(st.slot, { type: 'interact' });
        finish();
        return false;
      }
      case 'minigame': {
        if (s.phase !== 'minigame') {
          if (s.miniDone) {
            finish();
            return false;
          }
          if (el > 2500) fail('小游戏没有开始（双方未进入 trigger？）');
          break;
        }
        if (!s.mini) fail('minigame 阶段缺少 mini 数据');
        driveMini(s);
        if (el > 32000) fail('小游戏卡住');
        break;
      }
      default:
        fail(`未知步骤 ${st.do}`);
    }
    state.elapsed += dt;
    return false;
  }

  return {
    step,
    get index() {
      return qi;
    },
    get total() {
      return queue.length;
    },
    get finished() {
      return finished;
    },
  };
}

/** 用 bot + 正常 input 从第一幕打到 complete；返回 sim/events/ticks */
function runPlaythrough({ acts, minigame, solution, maxTicks = 16000, endingMs, minigameDef } = {}) {
  const fx = buildFixture();
  const realActs = acts ?? fx.acts;
  const realMini = minigame === undefined ? fx.minigame : minigame;
  const sim = createSimulation({
    mode: 'local',
    acts: realActs,
    minigame: realMini,
    endingMs,
    players: [
      { slot: 0, name: '小取' },
      { slot: 1, name: '小予' },
    ],
  });
  const bot = createBot(sim, solution ?? fixtureSolution(), { minigame: minigameDef ?? realMini ?? realActs[1]?.minigame ?? null });
  const events = [];
  let ticks = 0;
  let doneAt = null;
  while (ticks < maxTicks) {
    const s = sim.snapshot();
    if (s.phase === 'complete') break;
    const done = bot.step();
    if (done && s.phase === 'playing' && !s.mini) {
      if (doneAt == null) doneAt = ticks;
      if (ticks - doneAt > 90) {
        throw new Error(`bot 脚本结束但游戏未进入 ending/complete（act=${s.act}, phase=${s.phase}, t=${s.t}）`);
      }
    }
    sim.tick(DT);
    events.push(...sim.events());
    ticks += 1;
  }
  return { sim, events, ticks };
}

/* ========================================================================== *
 * 3. 测试
 * ========================================================================== */
test('fixture 自检：三幕结构 / 坐标 / 小游戏字段齐备', () => {
  const fx = buildFixture();
  assert.equal(fx.acts.length, 3);
  assert.equal(fx.acts[0].doors[0].toAct, 1);
  assert.equal(fx.acts[1].doors[0].toAct, 2);
  assert.equal(fx.acts[2].doors.length, 0);
  assert.equal(fx.acts[2].receivers.filter((r) => r.finale && r.kind === 'star').length, 4);
  assert.equal(fx.acts.reduce((n, a) => n + a.collectibles.length, 0), 9);
  const mg = fx.minigame;
  assert.ok(mg.trigger && mg.arena && mg.goals.left && mg.goals.right && mg.spawns.length === 2 && mg.postSpawns.length === 2);
  for (const key of PROP_KEYS) assert.ok(PROPS[key]?.name);
});

test('完整通关（fixture）：正常 input 从第一幕走到 ending/complete，收集 9 星屑，P1 赢小游戏', () => {
  const { sim, events, ticks } = runPlaythrough();
  const snap = sim.snapshot();
  assert.equal(snap.phase, 'complete');
  assert.equal(snap.act, 2);
  assert.equal(snap.stars, 9);
  assert.equal(snap.miniWinner, 0);
  assert.equal(snap.mini, null);
  assert.ok(snap.ending && snap.ending.elapsedMs === snap.ending.durationMs);
  assert.equal(snap.ending.stars.length, 4);
  assert.ok(snap.ending.stars.every((s) => s.active));

  const result = sim.result();
  assert.ok(result);
  assert.equal(result.winner, null);
  assert.equal(result.reason, 'chapter-complete');
  assert.equal(result.stats.coop, true);
  assert.equal(result.stats.title, '星光重聚');
  assert.equal(result.stats.quit, false);
  assert.equal(result.stats.stars, 9);
  assert.equal(result.stats.starsTotal, 9);
  assert.equal(result.stats.miniWinner, 0);
  assert.ok(result.stats.timeMs > 0);
  assert.ok(result.stats.notes.some((n) => n.includes('星屑 9/9')));
  assert.ok(result.stats.notes.some((n) => n.includes('弹弹王')));
  assert.ok(result.stats.notes.some((n) => n.includes('借过的物性 4/4')));

  // 事件覆盖
  const types = new Set(events.map((e) => e.type));
  for (const need of [
    'borrow', 'already-borrowed', 'apply', 'jump', 'land', 'bounce', 'star', 'checkpoint',
    'door-press', 'act-change', 'minigame-start', 'minigame-goal', 'minigame-end', 'minigame-resume',
    'ending-start', 'complete', 'respawn',
  ]) {
    if (need === 'respawn') continue; // 正常通关不掉落，respawn 在专门测试覆盖
    assert.ok(types.has(need), `事件缺少 ${need}；已有：${[...types].join(',')}`);
  }
  assert.ok(!events.some((e) => e.type === 'fizzle'), '正常通关不应有 fizzle');
  assert.equal(events.filter((e) => e.type === 'borrow').length, 4);
  assert.equal(events.filter((e) => e.type === 'star').length, 9);
  assert.equal(events.filter((e) => e.type === 'minigame-goal').length, 2);
  assert.equal(events.filter((e) => e.type === 'act-change').length, 2);
  assert.equal(events.filter((e) => e.type === 'minigame-end')[0].winner, 0);
  assert.equal(events.filter((e) => e.type === 'ending-start').length, 1);

  // 结果幂等 + tick 在 complete 后幂等
  assert.equal(sim.result(), result);
  assert.deepEqual(sim.result(), result);
  const before = JSON.stringify(snap);
  for (let i = 0; i < 30; i += 1) sim.tick(DT);
  assert.deepEqual(JSON.parse(JSON.stringify(sim.snapshot())), JSON.parse(before));
  assert.equal(sim.events().length, 0);
  assert.ok(ticks > 1000 && ticks < 16000);
  assert.ok(Buffer.byteLength(JSON.stringify(snap), 'utf8') <= 12000, '完整通关后 snapshot 应 ≤ 12KB');
  if (process.env.BW_VERBOSE) {
    console.log(`[fixture] ticks=${ticks} events=${events.length} timeMs=${result.stats.timeMs} snapshot=${Buffer.byteLength(JSON.stringify(snap), 'utf8')}B`);
  }
});

/* ========================================================================== *
 * 4. 测试辅助
 * ========================================================================== */
function soloAct(over = {}) {
  return {
    id: 'solo',
    no: 1,
    title: '测试场',
    theme: 'test',
    bounds: { xMin: -20, xMax: 60, zMin: -20, zMax: 20, killY: -10 },
    spawns: [
      { x: 0, y: 0.05, z: -0.6 },
      { x: 0, y: 0.05, z: 0.6 },
    ],
    checkpoints: [
      { id: 'cp0', x: 0, y: 0, z: 0, r: 2.2, spawn0: { x: 0, y: 0.05, z: -0.6 }, spawn1: { x: 0, y: 0.05, z: 0.6 } },
    ],
    platforms: [{ id: 'floor', x: 20, y: -0.5, z: 0, w: 80, h: 1, d: 40, style: 'floor' }],
    sources: [],
    receivers: [],
    doors: [],
    collectibles: [],
    anchors: [],
    ...over,
  };
}

function soloSim(actOver = {}, opts = {}) {
  const act = soloAct(actOver);
  return createSimulation({ mode: 'local', acts: [act], ...opts });
}

function makeSim(over = {}) {
  const fx = buildFixture();
  return createSimulation({ mode: 'local', acts: fx.acts, minigame: fx.minigame, ...over });
}

const getP = (sim, slot = 0) => sim.snapshot().players[slot];
const getS = (sim) => sim.snapshot();
const typesOf = (events) => events.map((e) => e.type);
const byType = (events, type) => events.filter((e) => e.type === type);
const move = (sim, slot, x, z) => sim.input(slot, { type: 'move', x, z });
const jump = (sim, slot) => sim.input(slot, { type: 'jump' });
const release = (sim, slot) => sim.input(slot, { type: 'jump-release' });
const ability = (sim, slot, self = false) => sim.input(slot, { type: 'ability', ...(self ? { self: true } : {}) });

function runMs(sim, ms) {
  const n = Math.max(0, Math.round(ms / DT));
  for (let i = 0; i < n; i += 1) sim.tick(DT);
}

/** 持续发送同一个 move 输入 ms 毫秒（模拟客户端每帧发送；否则 250ms 过期） */
function drive(sim, slot, x, z, ms) {
  const n = Math.round(ms / DT);
  for (let i = 0; i < n; i += 1) {
    move(sim, slot, x, z);
    sim.tick(DT);
  }
}

function settle(sim) {
  runMs(sim, 350);
}

/** 用 move 输入走到 (x,z)；返回是否到达 */
function walkTo(sim, slot, x, z, { tol = 0.18, maxTicks = 1800 } = {}) {
  for (let i = 0; i < maxTicks; i += 1) {
    const s = sim.snapshot();
    if (s.phase !== 'playing') return false;
    const p = s.players[slot];
    const dx = x - p.x;
    const dz = z - p.z;
    const d = Math.hypot(dx, dz);
    if (d <= tol) {
      move(sim, slot, 0, 0);
      return true;
    }
    const k = Math.min(1, Math.max(0.3, d / 0.9));
    move(sim, slot, (dx / d) * k, (dz / d) * k);
    sim.tick(DT);
  }
  return false;
}

function source(id, prop, x = 0.6, y = 1.2, z = 0) {
  return { id, prop, x, y, z, r: 2.4, label: propName(prop) };
}

/** 让 P1 借到指定物性（源在出生点附近时）；返回事件 */
function p1Borrow(sim, prop, sourcePos = null) {
  if (sourcePos) walkTo(sim, 0, sourcePos.x, sourcePos.z);
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  return sim.events();
}

/* ========================================================================== *
 * 5. 契约 / 坏输入 / 确定性 / 暂停不推进
 * ========================================================================== */
test('契约：API、snapshot 字段、JSON 安全、独立副本、≤12KB；默认名字', () => {
  const sim = makeSim({ mode: 'lan' });
  assert.equal(typeof sim.input, 'function');
  assert.equal(typeof sim.tick, 'function');
  assert.equal(typeof sim.snapshot, 'function');
  assert.equal(typeof sim.events, 'function');
  assert.equal(typeof sim.result, 'function');
  assert.equal(sim.getPhase(), 'playing');
  assert.equal(sim.result(), null);
  assert.deepEqual(sim.events(), []);

  const s = sim.snapshot();
  assert.equal(s.v, SIM_VERSION);
  assert.equal(s.mode, 'lan');
  assert.equal(s.phase, 'playing');
  assert.equal(s.pausedBy, null);
  assert.equal(s.act, 0);
  assert.equal(s.actNo, 1);
  assert.equal(s.actName, '打烊后的借物铺');
  assert.equal(s.theme, 'shop');
  assert.equal(s.actCount, 3);
  assert.equal(s.players.length, 2);
  assert.deepEqual(s.players.map((p) => p.slot), [0, 1]);
  assert.deepEqual(s.players.map((p) => p.name), ['小取', '小予']);
  for (const p of s.players) {
    for (const k of ['x', 'y', 'z', 'yaw', 'vx', 'vy', 'vz']) assert.equal(typeof p[k], 'number', `player.${k}`);
    assert.equal(typeof p.onGround, 'boolean');
    assert.equal(p.effect, null);
    assert.equal(p.respawning, false);
  }
  assert.deepEqual(s.bag, []);
  assert.equal(s.selected, null);
  assert.equal(s.receivers.length, 2);
  assert.equal(s.stars, 0);
  assert.equal(s.starsTotal, 9);
  assert.deepEqual(s.collected, []);
  assert.ok(s.prompts && '0' in s.prompts && '1' in s.prompts);
  assert.equal(s.door.id, 'door-shop');
  assert.deepEqual(s.door.inside, [false, false]);
  assert.deepEqual(s.door.pressed, [false, false]);
  assert.equal(s.mini, null);
  assert.equal(s.ending, null);
  assert.equal(s.miniWinner, null);
  assert.equal(s.checkpoint, 0);
  assert.equal(s.checkpointId, 'fx-shop-0');

  // JSON 可序列化 & 往返相等
  const json = JSON.stringify(s);
  assert.deepEqual(JSON.parse(json), s);
  assert.ok(Buffer.byteLength(json, 'utf8') <= 12000, `初始 snapshot ${json.length}B 应 ≤ 12KB`);

  // 独立副本：改 snapshot 不影响内部
  s.players[0].x = 999;
  s.bag.push('float');
  s.collected.push('hack');
  s.prompts[0] = { kind: 'hack' };
  s.receivers[0].x = 999;
  const s2 = sim.snapshot();
  assert.notEqual(s2.players[0].x, 999);
  assert.deepEqual(s2.bag, []);
  assert.deepEqual(s2.collected, []);
  assert.equal(s2.prompts[0], null);
  assert.notEqual(s2.receivers[0].x, 999);

  // 自定义名字
  const sim2 = soloSim({}, { players: [{ slot: 0, name: '阿取' }, { slot: 1, name: '阿予' }] });
  assert.deepEqual(sim2.snapshot().players.map((p) => p.name), ['阿取', '阿予']);
  // 缺名字回退默认
  const sim3 = soloSim({}, { players: [{ slot: 1, name: '   ' }] });
  assert.deepEqual(sim3.snapshot().players.map((p) => p.name), ['小取', '小予']);
});

test('坏输入 / 未知类型 / 非法 slot / NaN / Infinity 全部安全且不改变状态', () => {
  const sim = soloSim();
  settle(sim);
  sim.events();
  const before = JSON.stringify(sim.snapshot());

  const nonsense = [
    [null, { type: 'move', x: 1, z: 0 }],
    [undefined, { type: 'jump' }],
    [-1, { type: 'pause-toggle' }],
    [2, { type: 'pause-toggle' }],
    ['0', { type: 'pause-toggle' }],
    [NaN, { type: 'pause-toggle' }],
    [0, null],
    [0, undefined],
    [0, 42],
    [0, 'move'],
    [0, []],
    [0, { type: 'move', x: NaN, z: 1 }],
    [0, { type: 'move', x: 1, z: Infinity }],
    [0, { type: 'move', x: -Infinity, z: 0 }],
    [0, { type: 'move', x: '1', z: 0 }],
    [0, { type: 'move', x: 1 }],
    [0, { type: 'move' }],
    [0, { type: 'nope' }],
    [0, { type: 42 }],
    [1, { type: 'nope', x: 1 }],
    [0, { type: 'move', x: 1, z: 0, extra: 'ignored' }],
    [1, { type: 'cycle' }], // 空袋 cycle：忽略
    [1, { type: 'move', x: NaN, z: NaN }],
    [0, { type: 'move', x: 0, z: 0, self: true }],
  ];
  for (const [slot, payload] of nonsense) {
    assert.doesNotThrow(() => sim.input(slot, payload), `input(${String(slot)}, ${JSON.stringify(payload)}) 不应抛错`);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(sim.snapshot())), JSON.parse(before));
  assert.deepEqual(sim.events(), [], '坏输入不应产生事件');

  // 合法但当前无效的动作：interact（不在门内）、resume/restart-act/quit（非暂停）、P1 cycle
  sim.input(0, { type: 'interact' });
  sim.input(1, { type: 'interact' });
  sim.input(0, { type: 'resume' });
  sim.input(0, { type: 'restart-act' });
  sim.input(0, { type: 'quit' });
  sim.input(0, { type: 'cycle' });
  assert.deepEqual(JSON.parse(JSON.stringify(sim.snapshot())), JSON.parse(before));
  assert.deepEqual(sim.events(), []);

  // 空袋按能力：P2 fizzle empty-bag，状态不变；P1 无源无效果：fizzle nothing
  ability(sim, 1);
  ability(sim, 0);
  const ev = sim.events();
  assert.deepEqual(typesOf(ev), ['fizzle', 'fizzle']);
  assert.equal(ev[0].slot, 1);
  assert.equal(ev[0].reason, 'empty-bag');
  assert.equal(ev[1].slot, 0);
  assert.equal(ev[1].reason, 'nothing');
  assert.deepEqual(JSON.parse(JSON.stringify(sim.snapshot())), JSON.parse(before));

  // 字符串 dt / 非法 dt 安全
  assert.doesNotThrow(() => {
    sim.tick(NaN);
    sim.tick(0);
    sim.tick(-16);
    sim.tick(Infinity);
    sim.tick(-Infinity);
    sim.tick(undefined);
    sim.tick(null);
  });
  assert.equal(sim.snapshot().t, JSON.parse(before).t);
});

test('move 长度归一化、过期 250ms 自动停、tick dt clamp 到 50ms、0/NaN 不推进', () => {
  const sim = soloSim();
  settle(sim);
  const t0 = sim.snapshot().t;

  // move 长度 >1 → 归一化，速度上限 5.4（持续发送保持移动）
  drive(sim, 0, 100, 0, 500);
  let s = sim.snapshot();
  assert.ok(s.players[0].x > 2.1 && s.players[0].x < 2.6, `x=${s.players[0].x}`);
  assert.ok(Math.abs(s.players[0].vx - TUNING.MOVE_SPEED) < 0.08);
  assert.equal(s.players[0].z, -0.6, '纯 +X 不应漂移 z');

  // 显式 move 0 → 摩擦停下
  move(sim, 0, 0, 0);
  runMs(sim, 500);
  s = sim.snapshot();
  assert.equal(s.players[0].vx, 0);
  assert.ok(s.players[0].x > 2.6 && s.players[0].x < 3.1, `停止距离 x=${s.players[0].x}`);

  // 只发一次 move，250ms 后视为 0
  const sim2 = soloSim();
  settle(sim2);
  move(sim2, 0, 1, 0);
  runMs(sim2, 1200);
  const p = sim2.snapshot().players[0];
  assert.equal(p.vx, 0);
  assert.ok(p.x > 1.3 && p.x < 2.1, `过期输入不应继续走到远处：x=${p.x}`);

  // tick clamp：一次 tick(1000) 只推进 50ms
  const sim3 = soloSim();
  settle(sim3);
  const base = sim3.snapshot().t;
  sim3.tick(1000);
  assert.equal(sim3.snapshot().t, base + 50);
  sim3.tick(1000);
  assert.equal(sim3.snapshot().t, base + 100);
  assert.equal(sim3.snapshot().phase, 'playing');

  // tick(0)/NaN 不推进
  const b = JSON.stringify(sim3.snapshot());
  sim3.tick(0);
  sim3.tick(NaN);
  sim3.tick(Infinity);
  assert.equal(JSON.stringify(sim3.snapshot()), b);
  // 未推进时间
  assert.equal(sim3.snapshot().t, base + 100);
  assert.ok(t0 >= 0);
});

test('确定性：同一输入序列 → 逐 tick 完全一致的 snapshot', () => {
  const script = (sim) => {
    settle(sim);
    move(sim, 0, 1, 0.2);
    for (let i = 0; i < 40; i += 1) {
      if (i === 10) jump(sim, 0);
      if (i === 16) release(sim, 0);
      sim.tick(DT);
    }
    move(sim, 1, -0.5, 0.8);
    for (let i = 0; i < 30; i += 1) sim.tick(DT);
  };
  const a = soloSim({ sources: [source('s1', 'float', 0.6, 1.2, 0)] });
  const b = soloSim({ sources: [source('s1', 'float', 0.6, 1.2, 0)] });
  script(a);
  script(b);
  assert.deepEqual(a.snapshot(), b.snapshot());
  assert.deepEqual(a.events(), b.events());
});

/* ========================================================================== *
 * 6. 移动 / 跳跃 / 碰撞
 * ========================================================================== */
test('移动：加速到 5.4 m/s、松手摩擦停下；slick 更滑更慢（加速×0.35、摩擦×0.18）', () => {
  // 普通
  const normal = soloSim();
  settle(normal);
  drive(normal, 0, 1, 0, 200);
  const nAcc = normal.snapshot().players[0];
  assert.ok(nAcc.vx > 5.2, `200ms 应接近满速：${nAcc.vx}`);
  drive(normal, 0, 1, 0, 300); // 0.5s 时满速
  const x0 = normal.snapshot().players[0].x;
  move(normal, 0, 0, 0);
  runMs(normal, 300);
  const nStop = normal.snapshot().players[0];
  const nDist = nStop.x - x0;
  assert.equal(nStop.vx, 0);
  assert.ok(nDist > 0.35 && nDist < 0.65, `普通摩擦停止距离 ${nDist}`);

  // slick
  const slickSim = soloSim({ sources: [source('s-slick', 'slick', 0.6, 1.2, 0)] });
  settle(slickSim);
  p1Borrow(slickSim, 'slick');
  ability(slickSim, 1); // 给 P1
  runMs(slickSim, 40);
  assert.equal(getP(slickSim, 0).effect.prop, 'slick');
  drive(slickSim, 0, 1, 0, 200);
  const sAcc = slickSim.snapshot().players[0];
  assert.ok(sAcc.vx > 1.5 && sAcc.vx < 3.6, `slick 200ms 速度应约 2.6：${sAcc.vx}`);
  drive(slickSim, 0, 1, 0, 400); // 到满速
  const sx0 = slickSim.snapshot().players[0].x;
  move(slickSim, 0, 0, 0);
  runMs(slickSim, 1500);
  const sStop = slickSim.snapshot().players[0];
  const sDist = sStop.x - sx0;
  assert.equal(sStop.vx, 0);
  assert.ok(sDist > 2.0 && sDist < 3.2, `slick 停止距离应约 2.7m：${sDist}`);
  // 停下后仍停在原地
  runMs(slickSim, 200);
  assert.equal(slickSim.snapshot().players[0].x, sStop.x);
});

test('跳跃：满跳高度≈1.47m、短按变低、jump 事件、松开后正常落地', () => {
  const measure = (holdMs) => {
    const sim = soloSim();
    settle(sim);
    sim.events();
    const y0 = getP(sim, 0).y;
    jump(sim, 0);
    let maxY = y0;
    let released = false;
    let t = 0;
    let landed = false;
    for (let i = 0; i < 300; i += 1) {
      sim.tick(DT);
      t += DT;
      if (!released && t >= holdMs) {
        release(sim, 0);
        released = true;
      }
      const p = getP(sim, 0);
      maxY = Math.max(maxY, p.y);
      if (p.onGround && i > 5) {
        landed = true;
        break;
      }
    }
    return { apex: maxY - y0, landed, events: sim.events(), y0 };
  };
  const full = measure(600);
  assert.ok(full.landed, '应落地');
  assert.ok(full.apex > 1.35 && full.apex < 1.56, `满跳高度 ${full.apex}`);
  const j = byType(full.events, 'jump');
  assert.equal(j.length, 1);
  assert.equal(j[0].vy, TUNING.JUMP_V);
  assert.equal(j[0].slot, 0);
  assert.ok(byType(full.events, 'land').length >= 1);
  assert.equal(byType(full.events, 'bounce').length, 0);

  const short = measure(90);
  assert.ok(short.landed, '短按也应落地');
  assert.ok(short.apex > 0.35 && short.apex < 1.05, `短按高度 ${short.apex} 应明显低于满跳 ${full.apex}`);
  assert.ok(short.apex < full.apex - 0.3);

  // 未按跳不跳
  const sim = soloSim();
  settle(sim);
  sim.events();
  runMs(sim, 200);
  assert.equal(byType(sim.events(), 'jump').length, 0);
  assert.ok(getP(sim, 0).onGround);
});

test('碰撞：墙体阻挡（不穿透）、跳上平台、天花板顶头', () => {
  // 墙
  const wallSim = soloSim({ platforms: [{ id: 'floor', x: 20, y: -0.5, z: 0, w: 80, h: 1, d: 40 }, { id: 'wall', x: 4, y: 2, z: 0, w: 1, h: 4, d: 6 }] });
  settle(wallSim);
  drive(wallSim, 0, 1, 0, 1500);
  let p = getP(wallSim, 0);
  assert.ok(Math.abs(p.x - (4 - 0.5 - TUNING.PLAYER_RADIUS)) < 0.02, `应停在墙前 x=${p.x}`);
  assert.equal(p.vx, 0);
  assert.equal(p.onGround, true);
  assert.ok(p.x < 3.5, '不应穿墙');

  // 跳上平台（top=0.8）
  const platSim = soloSim({ platforms: [{ id: 'floor', x: 20, y: -0.5, z: 0, w: 80, h: 1, d: 40 }, { id: 'ledge', x: 3, y: 0.55, z: 0, w: 2, h: 0.5, d: 4 }] });
  settle(platSim);
  jump(platSim, 0);
  for (let i = 0; i < 100; i += 1) {
    move(platSim, 0, 1, 0);
    platSim.tick(DT);
    if (getP(platSim, 0).onGround && i > 5) break;
  }
  move(platSim, 0, 0, 0);
  release(platSim, 0);
  runMs(platSim, 150);
  p = getP(platSim, 0);
  assert.equal(p.onGround, true);
  assert.ok(Math.abs(p.y - 0.8) < 0.01, `应站在平台顶 y=${p.y}`);
  assert.ok(p.x > 2.0 && p.x < 4.2, `应落在平台上 x=${p.x}`);

  // 天花板：bottom=1.8 → 最高脚底 = 0.65
  const ceilSim = soloSim({ platforms: [{ id: 'floor', x: 20, y: -0.5, z: 0, w: 80, h: 1, d: 40 }, { id: 'ceiling', x: 0, y: 2.05, z: 0, w: 8, h: 0.5, d: 8 }] });
  settle(ceilSim);
  jump(ceilSim, 0);
  let maxY = 0;
  for (let i = 0; i < 80; i += 1) {
    ceilSim.tick(DT);
    maxY = Math.max(maxY, getP(ceilSim, 0).y);
  }
  release(ceilSim, 0);
  assert.ok(maxY > 0.6 && maxY <= 0.67, `顶头时脚底最高应≈0.65：${maxY}`);
  runMs(ceilSim, 800);
  assert.equal(getP(ceilSim, 0).onGround, true);
  assert.equal(getP(ceilSim, 0).y, 0);
});

test('土狼时间：走出边缘 100ms 内还能跳；超过后不能跳；跳跃缓冲：落地前按下会立刻起跳', () => {
  // 走出边缘
  const edgeSim = () => {
    const sim = soloSim({ platforms: [{ id: 'floor', x: -9, y: -0.5, z: 0, w: 22, h: 1, d: 40 }] });
    settle(sim);
    sim.events();
    return sim;
  };
  {
    const sim = edgeSim();
    for (let i = 0; i < 120; i += 1) {
      move(sim, 0, 1, 0);
      sim.tick(DT);
      const p = getP(sim, 0);
      if (!p.onGround && p.y < -0.002) break;
    }
    jump(sim, 0);
    sim.tick(DT);
    const ev = sim.events();
    assert.equal(byType(ev, 'jump').length, 1, '土狼时间内应能起跳');
    assert.ok(getP(sim, 0).vy > 0);
  }
  {
    const sim = edgeSim();
    for (let i = 0; i < 120; i += 1) {
      move(sim, 0, 1, 0);
      sim.tick(DT);
      const p = getP(sim, 0);
      if (!p.onGround && p.y < -0.002) break;
    }
    move(sim, 0, 0, 0); // 原地落下（边缘之外）
    runMs(sim, 250); // 超过 100ms 土狼
    sim.events();
    jump(sim, 0);
    runMs(sim, 120); // 按住超过缓冲 120ms
    release(sim, 0);
    runMs(sim, 1200); // 继续落到 killY 以下并重生
    const ev = sim.events();
    assert.equal(byType(ev, 'jump').length, 0, '土狼过期后不应起跳');
    assert.ok(byType(ev, 'respawn').length >= 1, '应掉出界并重生');
  }
  // 跳跃缓冲：从 2.5m 高落下，落地前 ~60ms 按跳 → 落地后自动起跳
  {
    const sim = soloSim({ spawns: [{ x: 0, y: 2.5, z: -0.6 }, { x: 0, y: 2.5, z: 0.6 }] });
    sim.events();
    for (let i = 0; i < 120; i += 1) {
      sim.tick(DT);
      const p = getP(sim, 0);
      if (!p.onGround && p.y < 0.6) break;
    }
    jump(sim, 0); // 按住不放
    let jumped = false;
    for (let i = 0; i < 80; i += 1) {
      sim.tick(DT);
      if (byType(sim.events(), 'jump').length) {
        jumped = true;
        break;
      }
    }
    runMs(sim, 100); // 仍按住跳跃（满跳上升）
    release(sim, 0);
    assert.ok(jumped, '缓冲期内落地应自动起跳');
    assert.ok(getP(sim, 0).y > 0.3, '起跳后应离地');
  }
});

/* ========================================================================== *
 * 7. 物性效果：float / bounce / magnet
 * ========================================================================== */
test('float：重力×0.42、起跳×1.1、按住跳滑翔限速 1.4 m/s', () => {
  const sim = soloSim({ sources: [source('s-float', 'float', 0.6, 1.2, 0)] });
  settle(sim);
  p1Borrow(sim, 'float');
  assert.deepEqual(getS(sim).bag, ['float']);
  assert.equal(getS(sim).selected, 'float');
  ability(sim, 1); // P2 给队友 P1
  sim.tick(DT);
  const s0 = getS(sim);
  assert.equal(s0.players[0].effect.prop, 'float');
  assert.ok(s0.players[0].effect.remainingMs > EFFECT_DURATION_MS - 40, `剩余 ${s0.players[0].effect.remainingMs}`);
  assert.equal(s0.players[1].effect, null);
  sim.events();

  // 按住跳：最高点应 > 3m（普通跳 1.47m）
  const y0 = getP(sim, 0).y;
  jump(sim, 0);
  let maxY = y0;
  let apexVy = null;
  let glideMinVy = 0;
  let jumpedEv = null;
  for (let i = 0; i < 160; i += 1) {
    sim.tick(DT);
    const p = getP(sim, 0);
    maxY = Math.max(maxY, p.y);
    if (p.vy < 0) {
      glideMinVy = Math.min(glideMinVy, p.vy);
      if (apexVy === null) apexVy = p.vy;
    }
    if (p.onGround && i > 10) break;
  }
  jumpedEv = byType(sim.events(), 'jump')[0];
  assert.equal(jumpedEv.vy, ft(TUNING.JUMP_V * 1.1), 'float 起跳 ×1.1');
  assert.ok(maxY - y0 > 3.0, `float 满跳高度应 >3m：${maxY - y0}`);
  // 按住跳跃下落时被限制在 -1.4
  assert.ok(glideMinVy >= -1.45, `滑翔下落速度应 ≈ -1.4：${glideMinVy}`);
  release(sim, 0);

  // 松开后自由落下
  const yBefore = getP(sim, 0).y;
  runMs(sim, 200);
  const pAfter = getP(sim, 0);
  // 松开后不再被 1.4m/s 限制（float 仍把重力降到 0.42×，所以 200ms 后 vy≈-3.4）
  assert.ok(pAfter.vy < -3, `松开后应超过滑翔限速：vy=${pAfter.vy}`);
  assert.ok(pAfter.y < yBefore - 0.4, `松开后应下降：yBefore=${yBefore} yAfter=${pAfter.y} vy=${pAfter.vy}`);
  runMs(sim, 1000);
  assert.equal(getP(sim, 0).onGround, true);
});

test('bounce：起跳×1.6、按住跳落地自动连弹（起跳×0.8）、松开不弹', () => {
  const sim = soloSim({ sources: [source('s-bounce', 'bounce', 0.6, 1.2, 0)] });
  settle(sim);
  p1Borrow(sim, 'bounce');
  ability(sim, 1); // 给 P1
  runMs(sim, 20);
  assert.equal(getP(sim, 0).effect.prop, 'bounce');
  sim.events();

  const y0 = getP(sim, 0).y;
  jump(sim, 0); // 全程按住
  let maxY = y0;
  for (let i = 0; i < 180; i += 1) {
    sim.tick(DT);
    maxY = Math.max(maxY, getP(sim, 0).y);
  }
  release(sim, 0);
  const ev = sim.events();
  const jumps = byType(ev, 'jump');
  const bounces = byType(ev, 'bounce');
  assert.equal(jumps.length, 1);
  assert.equal(jumps[0].vy, Math.round(TUNING.JUMP_V * 1.6 * 100) / 100);
  assert.ok(bounces.length >= 1, '按住跳跃落地应自动再弹');
  assert.equal(bounces[0].source, 'effect');
  assert.equal(bounces[0].vy, Math.round(TUNING.JUMP_V * 1.6 * 0.8 * 100) / 100);
  assert.ok(maxY - y0 > 3.3, `bounce 满跳应 >3.3m：${maxY - y0}`);
  runMs(sim, 1500);
  assert.equal(getP(sim, 0).onGround, true, '松开后最终落地');

  // 短按松开：不自动弹
  const sim2 = soloSim({ sources: [source('s-bounce', 'bounce', 0.6, 1.2, 0)] });
  settle(sim2);
  p1Borrow(sim2, 'bounce');
  ability(sim2, 1);
  runMs(sim2, 20);
  sim2.events();
  jump(sim2, 0);
  runMs(sim2, 100);
  release(sim2, 0);
  runMs(sim2, 1200);
  const ev2 = sim2.events();
  assert.equal(byType(ev2, 'jump').length, 1);
  assert.equal(byType(ev2, 'bounce').length, 0, '松开跳跃后落地不应自动弹');
  assert.equal(getP(sim2, 0).onGround, true);
});

test('magnet：9m 内锚点把玩家拉过去（≤8m/s）、无锚点无效、靠得足够近会停住', () => {
  // 有锚点（8m 内）
  const sim = soloSim({
    anchors: [{ id: 'a1', x: 8, y: 1, z: 0, r: 8 }],
    sources: [source('s-mag', 'magnet', 0.6, 1.2, 0)],
  });
  settle(sim);
  p1Borrow(sim, 'magnet');
  ability(sim, 1); // 给 P1
  runMs(sim, 20);
  assert.equal(getP(sim, 0).effect.prop, 'magnet');
  let maxSpeed = 0;
  for (let i = 0; i < 180; i += 1) {
    sim.tick(DT);
    const p = getP(sim, 0);
    maxSpeed = Math.max(maxSpeed, Math.hypot(p.vx, p.vz));
  }
  let p = getP(sim, 0);
  assert.ok(p.x > 5.5, `应被拉向锚点 x=${p.x}`);
  assert.ok(Math.abs(p.x - 8) < 2.2, `应停在锚点附近 x=${p.x}`);
  assert.ok(maxSpeed <= 8.05, `最大拉速应 ≈8：${maxSpeed}`);
  assert.ok(maxSpeed > 6.5, `应达到接近 8 的拉速：${maxSpeed}`);
  runMs(sim, 120);
  p = getP(sim, 0);
  assert.ok(Math.abs(p.x - 8) < 2.2, '停住后不会漂远');
  assert.ok(Math.hypot(p.vx, p.vz) < 1.2, `靠得足够近后应停住：speed=${Math.hypot(p.vx, p.vz)}`);

  // 9m 外不拉：锚点放 12m 外 → 无牵引；走到 9m 内才开始被拉
  const range = soloSim({
    anchors: [{ id: 'a1', x: 12, y: 1, z: 0, r: 8 }],
    sources: [source('s-mag', 'magnet', 0.6, 1.2, 0)],
  });
  settle(range);
  p1Borrow(range, 'magnet'); // 站在 (0,-0.6)，离锚点 12m
  ability(range, 1); // 给 P1
  runMs(range, 20);
  assert.equal(getP(range, 0).effect.prop, 'magnet');
  const farX = getP(range, 0).x;
  runMs(range, 60);
  assert.ok(Math.abs(getP(range, 0).x - farX) < 0.02, '9m 外不应被拉');
  // 走到 x≈4（距离 8m 内）→ 开始被拉向 +X
  walkTo(range, 0, 4, 0);
  const nearX = getP(range, 0).x;
  runMs(range, 2000);
  assert.ok(getP(range, 0).x > nearX + 1.0, `进入 9m 后应被拉：${nearX} → ${getP(range, 0).x}`);

  // 无锚点：不产生水平移动
  const sim2 = soloSim({ sources: [source('s-mag', 'magnet', 0.6, 1.2, 0)] });
  settle(sim2);
  p1Borrow(sim2, 'magnet');
  ability(sim2, 1);
  runMs(sim2, 20);
  const x0 = getP(sim2, 0).x;
  runMs(sim2, 120);
  const p2 = getP(sim2, 0);
  assert.ok(Math.abs(p2.x - x0) < 0.01, `无锚点不应移动：${p2.x - x0}`);
  assert.equal(p2.vx, 0);
});

test('玩家效果：12s 到期（effect-end）、再次赋予刷新时长、被收回/重生/换幕清除', () => {
  // 到期 + 刷新
  const sim = soloSim({ sources: [source('s-float', 'float', 0.6, 1.2, 0)] });
  settle(sim);
  p1Borrow(sim, 'float');
  ability(sim, 1); // 给 P1
  runMs(sim, 20);
  assert.ok(Math.abs(getP(sim, 0).effect.remainingMs - (EFFECT_DURATION_MS - 16.67)) < 2, `剩余 ${getP(sim, 0).effect.remainingMs}`);
  // 5s 后刷新
  runMs(sim, 4980);
  assert.ok(getP(sim, 0).effect.remainingMs < 7100);
  ability(sim, 1);
  sim.tick(DT);
  assert.ok(getP(sim, 0).effect.remainingMs > 11900, '再次赋予应刷新为 12s');
  sim.events();
  runMs(sim, 12000);
  const ev = sim.events();
  assert.equal(getP(sim, 0).effect, null);
  assert.ok(byType(ev, 'effect-end').some((e) => e.slot === 0 && e.prop === 'float'));
  // 到期后不再有 effect-end
  sim.events();
  runMs(sim, 500);
  assert.equal(byType(sim.events(), 'effect-end').length, 0);

  // P1 收回（自己）
  const sim2 = soloSim({ sources: [source('s-float', 'float', 0.6, 1.2, 0)] });
  settle(sim2);
  p1Borrow(sim2, 'float');
  ability(sim2, 1);
  runMs(sim2, 20);
  assert.ok(getP(sim2, 0).effect);
  walkTo(sim2, 0, 4, 0); // 离开源（约 2.6m 外），否则会优先再次借源
  sim2.events();
  ability(sim2, 0); // 附近没有源、队友不在 2.6m → 收回自己
  runMs(sim2, 10);
  let ev2 = sim2.events();
  assert.deepEqual(typesOf(byType(ev2, 'clear')), ['clear'], `ev2=${JSON.stringify(ev2)}`);
  const clr = byType(ev2, 'clear')[0];
  assert.equal(clr.slot, 0);
  assert.equal(clr.targetSlot, 0);
  assert.equal(clr.prop, 'float');
  assert.equal(clr.who, 'self');
  assert.equal(getP(sim2, 0).effect, null);
  assert.deepEqual(getS(sim2).bag, ['float'], '收回不改变物性袋');
});

/* ========================================================================== *
 * 8. 借用 / 赋予 / 收回 / 提示 / fizzle / cycle
 * ========================================================================== */
function selectProp(sim, slot, prop) {
  for (let i = 0; i < 6; i += 1) {
    if (getS(sim).selected === prop) return true;
    sim.input(slot, { type: 'cycle' });
    sim.tick(DT);
  }
  return getS(sim).selected === prop;
}

test('P1 借取：最近源优先、已拥有 not 重复添加但切换 selected、空手 fizzle、借取范围 2.6、提示文案', () => {
  const sim = soloSim({
    sources: [
      { id: 'balloon', prop: 'float', x: 0.7, y: 1.2, z: 0, r: 2.4, label: '气球' },
      { id: 'spring', prop: 'bounce', x: -0.5, y: 1.2, z: 0.3, r: 2.4, label: '弹簧' },
    ],
  });
  settle(sim);
  let s = getS(sim);
  // P1 提示：气球最近
  assert.deepEqual(
    { kind: s.prompts[0].kind, prop: s.prompts[0].prop, targetId: s.prompts[0].targetId, owned: s.prompts[0].owned, text: s.prompts[0].text },
    { kind: 'borrow', prop: 'float', targetId: 'balloon', owned: false, text: '借取 浮力 · 气球' },
  );
  assert.equal(s.prompts[1], null, 'P2 空袋无提示');

  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['borrow']);
  assert.deepEqual(
    { slot: ev[0].slot, prop: ev[0].prop, sourceId: ev[0].sourceId, label: ev[0].label, selected: ev[0].selected, count: ev[0].count },
    { slot: 0, prop: 'float', sourceId: 'balloon', label: '气球', selected: 'float', count: 1 },
  );
  s = getS(sim);
  assert.deepEqual(s.bag, ['float']);
  assert.equal(s.selected, 'float');
  assert.equal(s.prompts[0].owned, true);
  assert.equal(s.prompts[0].text, '已借过 浮力 · 气球');
  // P2 提示：队友在 3.4m 内（无接收器）→ 赋予 浮力 · 小取
  assert.deepEqual(
    { kind: s.prompts[1].kind, prop: s.prompts[1].prop, target: s.prompts[1].target, targetSlot: s.prompts[1].targetSlot, who: s.prompts[1].who, text: s.prompts[1].text },
    { kind: 'apply', prop: 'float', target: 'player', targetSlot: 0, who: 'teammate', text: '赋予 浮力 · 小取' },
  );

  // 再借同一个源：already-borrowed，不重复添加
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['already-borrowed']);
  assert.equal(ev[0].prop, 'float');
  assert.equal(ev[0].sourceId, 'balloon');
  assert.equal(ev[0].selected, 'float');
  assert.deepEqual(getS(sim).bag, ['float']);

  // 走到弹簧旁：最近源变为弹簧 → 借到 bounce，selected = 最新借到的
  walkTo(sim, 0, -0.5, 0.3);
  s = getS(sim);
  assert.equal(s.prompts[0].prop, 'bounce');
  assert.equal(s.prompts[0].text, '借取 弹力 · 弹簧');
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['borrow']);
  assert.equal(ev[0].prop, 'bounce');
  assert.equal(ev[0].selected, 'bounce');
  assert.equal(ev[0].count, 2);
  assert.deepEqual(getS(sim).bag, ['float', 'bounce']);
  assert.equal(getS(sim).selected, 'bounce');

  // 回气球：已拥有 → already-borrowed，但 selected 切回 float
  walkTo(sim, 0, 0.7, 0);
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['already-borrowed']);
  assert.equal(ev[0].prop, 'float');
  assert.equal(getS(sim).selected, 'float');
  assert.deepEqual(getS(sim).bag, ['float', 'bounce']);

  // 离所有源 >2.6 且队友远、无效果 → fizzle nothing
  walkTo(sim, 0, 6, 0);
  s = getS(sim);
  assert.equal(s.prompts[0], null);
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['fizzle']);
  assert.equal(ev[0].slot, 0);
  assert.equal(ev[0].reason, 'nothing');
  assert.deepEqual(getS(sim).bag, ['float', 'bounce']);
});

test('P1 借取范围：2.6m 外借不到，走进 2.6m 内才可借', () => {
  const sim = soloSim({ sources: [{ id: 'far', prop: 'magnet', x: 3.2, y: 1.2, z: 0, r: 2.4, label: '磁石' }] });
  settle(sim);
  // 出生在 (0,-0.6)：身体中心 (0,0.575,-0.6) → 到 (3.2,1.2,0) 距离 ≈3.3 > 2.6
  assert.equal(getS(sim).prompts[0], null);
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  assert.deepEqual(typesOf(sim.events()), ['fizzle']);
  assert.deepEqual(getS(sim).bag, []);
  // 走到 (0.9,0)：距离 ≈ sqrt(2.3²+0.625²)=2.38 ≤ 2.6
  walkTo(sim, 0, 0.9, 0);
  assert.equal(getS(sim).prompts[0].prop, 'magnet');
  ability(sim, 0);
  sim.tick(DT);
  assert.deepEqual(getS(sim).bag, ['magnet']);
});

test('P1 收回：队友效果优先（2.6m 内）、否则自己；不改物性袋；无源无效果 fizzle', () => {
  const sim = soloSim({ sources: [{ id: 'balloon', prop: 'float', x: 0.7, y: 1.2, z: 0, r: 2.4, label: '气球' }] });
  settle(sim);
  ability(sim, 0); // 借 float
  sim.tick(DT);
  ability(sim, 1); // P2 给队友 P1 float
  runMs(sim, 20);
  assert.equal(getP(sim, 0).effect.prop, 'float');
  assert.equal(getP(sim, 1).effect, null);

  // P1 离开源 → 附近只有 P2（无效果）→ 收回自己
  walkTo(sim, 0, 4, 0);
  let s = getS(sim);
  assert.equal(s.prompts[0].kind, 'clear');
  assert.equal(s.prompts[0].who, 'self');
  assert.equal(s.prompts[0].targetSlot, 0);
  assert.equal(s.prompts[0].text, '收回 浮力 · 自己');
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['clear']);
  assert.deepEqual({ slot: ev[0].slot, targetSlot: ev[0].targetSlot, prop: ev[0].prop, who: ev[0].who }, { slot: 0, targetSlot: 0, prop: 'float', who: 'self' });
  assert.equal(getP(sim, 0).effect, null);

  // P2 走到 P1 3.4m 内（3.4,0.6），给 P1 float；再给 P2 自己 float（self:true）→ 两人都有
  walkTo(sim, 1, 3.4, 0.6);
  ability(sim, 1);
  runMs(sim, 20);
  assert.equal(getP(sim, 0).effect.prop, 'float');
  ability(sim, 1, true);
  sim.tick(DT);
  assert.equal(getP(sim, 1).effect.prop, 'float');

  // P1 在 (4,0)，P2 在 (3.4,0.6)
  s = getS(sim);
  assert.equal(s.prompts[0].kind, 'clear');
  assert.equal(s.prompts[0].who, 'teammate');
  assert.equal(s.prompts[0].targetSlot, 1);
  assert.equal(s.prompts[0].text, '收回 浮力 · 小予');
  // P1 按能力：优先清队友 P2，而不是自己
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['clear']);
  assert.equal(ev[0].targetSlot, 1);
  assert.equal(ev[0].who, 'teammate');
  assert.equal(getP(sim, 1).effect, null);
  assert.equal(getP(sim, 0).effect.prop, 'float', 'P1 自己的效果还在');
  // 再按：清自己
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['clear']);
  assert.equal(ev[0].who, 'self');
  assert.equal(ev[0].targetSlot, 0);
  assert.equal(getP(sim, 0).effect, null);
  // 再按：fizzle nothing
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  assert.deepEqual(typesOf(sim.events()), ['fizzle']);
  assert.deepEqual(getS(sim).bag, ['float'], '收回全程不改变物性袋');
});

test('P2 赋予：接收器 > 队友 > 自己；self 强制；错误物性/已激活/空袋 fizzle；cycle', () => {
  const sim = soloSim({
    sources: [
      { id: 'balloon', prop: 'float', x: 0.7, y: 1.2, z: 0, r: 2.4, label: '气球' },
      { id: 'spring', prop: 'bounce', x: -0.5, y: 1.2, z: 0.3, r: 2.4, label: '弹簧' },
    ],
    receivers: [
      { id: 'cloud', accepts: 'float', kind: 'rise', x: 2.6, y: 0.25, z: 1.9, w: 1.5, h: 0.5, d: 1.5, move: { x: 0, y: 0, z: 0 }, durationMs: 0, solid: true, label: '云桥' },
      { id: 'pad', accepts: 'bounce', kind: 'rise', x: 2.6, y: 0.25, z: -1.6, w: 1.5, h: 0.5, d: 1.5, move: { x: 0, y: 0, z: 0 }, durationMs: 0, solid: true, label: '弹跳板' },
    ],
  });
  settle(sim);
  ability(sim, 0); // 借 float
  sim.tick(DT);
  let s = getS(sim);
  // 接收器匹配优先于队友
  assert.equal(s.prompts[1].kind, 'apply');
  assert.equal(s.prompts[1].target, 'receiver');
  assert.equal(s.prompts[1].targetId, 'cloud');
  assert.equal(s.prompts[1].text, '赋予 浮力 · 云桥');
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['apply']);
  assert.equal(ev[0].target, 'receiver');
  assert.equal(ev[0].targetId, 'cloud');
  assert.equal(ev[0].prop, 'float');
  s = getS(sim);
  assert.equal(s.receivers.find((r) => r.id === 'cloud').active, true);
  assert.equal(s.receivers.find((r) => r.id === 'pad').active, false);
  assert.equal(s.players[0].effect, null, '不应给队友');
  assert.equal(s.players[1].effect, null, '不应给自己');
  assert.equal(s.bag.length, 1, '赋予不消耗物性');

  // 最近接收器已激活 → 阻断 fizzle already-active（不落到队友/自己）
  assert.equal(s.prompts[1].blocked, true);
  assert.equal(s.prompts[1].reason, 'already-active');
  assert.equal(s.prompts[1].targetId, 'cloud');
  assert.equal(s.prompts[1].text, '云桥 已经激活了');
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['fizzle']);
  assert.deepEqual({ slot: ev[0].slot, reason: ev[0].reason, targetId: ev[0].targetId }, { slot: 1, reason: 'already-active', targetId: 'cloud' });
  assert.equal(getP(sim, 0).effect, null);
  assert.equal(getP(sim, 1).effect, null);

  // self:true 强制给自己，无视接收器
  sim.events();
  ability(sim, 1, true);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['apply']);
  assert.deepEqual({ slot: ev[0].slot, prop: ev[0].prop, target: ev[0].target, targetSlot: ev[0].targetSlot, who: ev[0].who, forced: ev[0].forced }, { slot: 1, prop: 'float', target: 'player', targetSlot: 1, who: 'self', forced: true });
  assert.equal(getP(sim, 1).effect.prop, 'float');
  assert.equal(getS(sim).receivers.find((r) => r.id === 'pad').active, false);

  // P1 去借弹力（bag: float, bounce; selected: bounce）
  walkTo(sim, 0, -0.5, 0.3);
  sim.events();
  ability(sim, 0);
  sim.tick(DT);
  assert.deepEqual(typesOf(sim.events()), ['borrow']);
  s = getS(sim);
  assert.deepEqual(s.bag, ['float', 'bounce']);
  assert.equal(s.selected, 'bounce');
  // P2 在出生点：pad(弹力) 匹配，cloud(浮力) 不匹配 → 赋予 pad
  assert.equal(s.prompts[1].targetId, 'pad');
  assert.equal(s.prompts[1].text, '赋予 弹力 · 弹跳板');
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  ev = sim.events();
  assert.equal(ev[0].type, 'apply');
  assert.equal(ev[0].targetId, 'pad');
  assert.equal(getS(sim).receivers.find((r) => r.id === 'pad').active, true);

  // 两个接收器都激活/不匹配 → 最近 blocker（cloud, 1.93m，已激活）阻断；不落到队友
  s = getS(sim);
  assert.equal(s.prompts[1].blocked, true);
  assert.equal(s.prompts[1].reason, 'already-active');
  assert.equal(s.prompts[1].targetId, 'cloud');
  assert.equal(s.prompts[1].text, '云桥 已经激活了');
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['fizzle']);
  assert.deepEqual({ reason: ev[0].reason, targetId: ev[0].targetId, needed: ev[0].needed, selected: ev[0].selected }, { reason: 'already-active', targetId: 'cloud', needed: 'float', selected: 'bounce' });
  assert.equal(getP(sim, 0).effect, null);

  // 离开接收器范围：P2 走到 (-3.5, 0.3)（离 P1 3m → 队友），提示与赋予对象变为队友 P1
  walkTo(sim, 1, -3.5, 0.3);
  s = getS(sim);
  assert.equal(s.prompts[1].target, 'player');
  assert.equal(s.prompts[1].who, 'teammate');
  assert.equal(s.prompts[1].targetSlot, 0);
  assert.equal(s.prompts[1].text, '赋予 弹力 · 小取');
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['apply']);
  assert.deepEqual({ target: ev[0].target, targetSlot: ev[0].targetSlot, who: ev[0].who, prop: ev[0].prop }, { target: 'player', targetSlot: 0, who: 'teammate', prop: 'bounce' });
  assert.equal(getP(sim, 0).effect.prop, 'bounce');
  // 再次赋予队友：刷新/替换
  runMs(sim, 200);
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  ev = sim.events();
  assert.equal(ev[0].who, 'teammate');
  assert.ok(getP(sim, 0).effect.remainingMs > 11900, '再次赋予刷新时长');

  // P1 走远 >3.4 → P2 赋予自己
  walkTo(sim, 0, 5, 0);
  s = getS(sim);
  assert.equal(s.prompts[1].target, 'player');
  assert.equal(s.prompts[1].who, 'self');
  assert.equal(s.prompts[1].targetSlot, 1);
  assert.equal(s.prompts[1].text, '赋予 弹力 · 自己');
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  ev = sim.events();
  assert.equal(ev[0].who, 'self');
  assert.equal(ev[0].forced, false);
  assert.equal(getP(sim, 1).effect.prop, 'bounce');
  assert.deepEqual(getS(sim).bag, ['float', 'bounce']);

  // cycle：P2 循环选择；事件；P1 cycle 被忽略
  sim.events();
  sim.input(1, { type: 'cycle' });
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['cycle']);
  assert.equal(ev[0].slot, 1);
  assert.equal(ev[0].selected, 'float');
  assert.equal(getS(sim).selected, 'float');
  assert.equal(getS(sim).prompts[1].prop, 'float');
  sim.events();
  sim.input(0, { type: 'cycle' });
  sim.tick(DT);
  assert.deepEqual(sim.events(), [], 'P1 的 cycle 应被忽略');
  assert.equal(getS(sim).selected, 'float');
  sim.input(1, { type: 'cycle' });
  sim.tick(DT);
  assert.equal(getS(sim).selected, 'bounce');
});

test('P2 错误物性阻断优先于队友（不落到队友）；self:true 仍强制自己；空袋 fizzle + 无提示', () => {
  // 错误物性
  const sim = soloSim({
    sources: [
      { id: 'balloon', prop: 'float', x: 0.7, y: 1.2, z: 0, r: 2.4, label: '气球' },
      { id: 'spring', prop: 'bounce', x: -0.5, y: 1.2, z: 0.3, r: 2.4, label: '弹簧' },
    ],
    receivers: [{ id: 'cloud', accepts: 'float', kind: 'rise', x: 2.6, y: 0.25, z: 1.9, w: 1.5, h: 0.5, d: 1.5, move: { x: 0, y: 0, z: 0 }, durationMs: 0, solid: true, label: '云桥' }],
  });
  settle(sim);
  walkTo(sim, 0, -0.5, 0.3); // 靠近弹簧，借 bounce
  ability(sim, 0);
  sim.tick(DT);
  let s = getS(sim);
  assert.deepEqual(s.bag, ['bounce']);
  assert.equal(s.selected, 'bounce');
  // P2 在 (0,0.6)：cloud 在 3.2m 内但不接受 bounce；P1 在 0.58m 内
  assert.equal(s.prompts[1].blocked, true);
  assert.equal(s.prompts[1].reason, 'wrong-prop');
  assert.equal(s.prompts[1].needed, 'float');
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['fizzle']);
  assert.equal(ev[0].reason, 'wrong-prop');
  assert.equal(getP(sim, 0).effect, null, '阻断时不应落到队友');
  assert.equal(getP(sim, 1).effect, null);

  // self:true：强制给自己，即便接收器不匹配
  sim.events();
  ability(sim, 1, true);
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['apply']);
  assert.equal(ev[0].targetSlot, 1);
  assert.equal(ev[0].forced, true);
  assert.equal(getP(sim, 1).effect.prop, 'bounce');
  assert.equal(getS(sim).receivers[0].active, false);

  // 空袋
  const empty = soloSim({
    sources: [{ id: 'balloon', prop: 'float', x: 0.7, y: 1.2, z: 0, r: 2.4, label: '气球' }],
    receivers: [{ id: 'cloud', accepts: 'float', kind: 'rise', x: 2.6, y: 0.25, z: 1.9, w: 1.5, h: 0.5, d: 1.5, move: { x: 0, y: 0, z: 0 }, durationMs: 0, solid: true, label: '云桥' }],
  });
  settle(empty);
  assert.equal(getS(empty).prompts[1], null);
  empty.events();
  ability(empty, 1);
  empty.tick(DT);
  let evE = empty.events();
  assert.deepEqual(typesOf(evE), ['fizzle']);
  assert.equal(evE[0].reason, 'empty-bag');
  empty.events();
  ability(empty, 1, true);
  empty.tick(DT);
  evE = empty.events();
  assert.deepEqual(typesOf(evE), ['fizzle']);
  assert.equal(evE[0].reason, 'empty-bag');
  assert.equal(evE[0].forced, true);
  assert.equal(getS(empty).prompts[1], null);
  assert.equal(getS(empty).receivers[0].active, false);
});

/* ========================================================================== *
 * 9. 接收器：rise 移动+载人、slide、magnet 位移、bouncePad、永久有效
 * ========================================================================== */
test('接收器 rise：smoothstep 移动 900ms、solid 带动站在上面的人、永久有效', () => {
  const sim = soloSim({
    spawns: [{ x: 0, y: 0.05, z: -0.6 }, { x: 0, y: 0.05, z: 0.6 }],
    checkpoints: [{ id: 'cp0', x: 0, y: 0, z: 0, r: 2.2, spawn0: { x: 0, y: 0.05, z: -0.6 }, spawn1: { x: 0, y: 0.05, z: 0.6 } }],
    platforms: [
      { id: 'floorA', x: -9.5, y: -0.5, z: 0, w: 21, h: 1, d: 40 },
      { id: 'floorB', x: 31.5, y: -0.5, z: 0, w: 57, h: 1, d: 40 },
    ],
    sources: [{ id: 'balloon', prop: 'float', x: 0.3, y: 1.2, z: 0, r: 2.4, label: '气球' }],
    receivers: [{ id: 'lift', accepts: 'float', kind: 'rise', x: 2, y: -0.5, z: 0, w: 2, h: 1, d: 6, move: { x: 0, y: 1.5, z: 0 }, durationMs: 600, solid: true, label: '云桥' }],
  });
  settle(sim);
  // P1 借 float，走到 lift 上（初始 top=0，与 floorA 齐平）
  ability(sim, 0);
  runMs(sim, 20);
  assert.deepEqual(getS(sim).bag, ['float']);
  assert.ok(walkTo(sim, 0, 1.6, 0, { tol: 0.12 }), 'P1 应能走上初始齐平的接收器');
  // P2 走到 (0.5,1.0)：离 lift 初始 AABB 约 0.76m
  assert.ok(walkTo(sim, 1, 0.5, 1.0));
  let s = getS(sim);
  assert.equal(s.prompts[1].targetId, 'lift');
  assert.equal(s.prompts[1].text, '赋予 浮力 · 云桥');
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['apply']);
  assert.equal(ev[0].targetId, 'lift');
  s = getS(sim);
  let lift = s.receivers.find((r) => r.id === 'lift');
  assert.equal(lift.active, true);
  assert.equal(lift.moving, true);
  assert.ok(lift.y > -0.5 && lift.y < 1.0);
  // 中途：P1 被带着上升，仍在接收器顶面
  runMs(sim, 280);
  s = getS(sim);
  lift = s.receivers.find((r) => r.id === 'lift');
  assert.ok(lift.y > -0.35 && lift.y < 0.9, `中途 y=${lift.y}`);
  assert.ok(Math.abs(getP(sim, 0).y - (lift.y + 0.5)) < 0.03, `P1 应站在顶面：p.y=${getP(sim, 0).y} top=${lift.y + 0.5}`);
  assert.equal(getP(sim, 0).onGround, true);
  assert.ok(Math.abs(getP(sim, 0).x - 1.6) < 0.15, `P1 x 应基本不动：${getP(sim, 0).x}`);
  // P2 没站在上面，不受影响
  assert.ok(Math.abs(getP(sim, 1).y) < 0.02);
  // 600ms 后到位
  runMs(sim, 700);
  s = getS(sim);
  lift = s.receivers.find((r) => r.id === 'lift');
  assert.equal(lift.moving, false);
  assert.equal(lift.active, true);
  assert.ok(Math.abs(lift.y - 1.0) < 0.001, `最终 y=${lift.y}`);
  assert.ok(Math.abs(getP(sim, 0).y - 1.5) < 0.02, `P1 应被抬到 y=1.5：${getP(sim, 0).y}`);
  assert.equal(getP(sim, 0).onGround, true);
  ev = sim.events();
  assert.ok(byType(ev, 'receiver-done').some((e) => e.id === 'lift'));

  // 永久有效：13s 后仍激活且不回弹
  runMs(sim, 13000);
  lift = getS(sim).receivers.find((r) => r.id === 'lift');
  assert.equal(lift.active, true);
  assert.equal(lift.y, 1.0);
  assert.ok(Math.abs(getP(sim, 0).y - 1.5) < 0.02);
});

test('接收器 slide：沿轨道水平移动（500ms）并保留碰撞；receiver-done 事件', () => {
  const sim = soloSim({
    sources: [{ id: 'ice', prop: 'slick', x: 0.3, y: 1.2, z: 0, r: 2.4, label: '冰棒' }],
    receivers: [{ id: 'ice-bridge', accepts: 'slick', kind: 'slide', x: 4, y: 0.25, z: 3.2, w: 2, h: 0.5, d: 2, move: { x: 3, y: 0, z: 0 }, durationMs: 500, solid: true, label: '冰桥' }],
  });
  settle(sim);
  ability(sim, 0); // 借 slick
  runMs(sim, 20);
  assert.ok(walkTo(sim, 1, 0.8, 2.0)); // 接近冰桥初始 AABB
  let s = getS(sim);
  // 初始 AABB x 3..5, z 2.2..4.2；body (0.8,0.575,2.0) → 最近点 (3,0.5,2.2) → 距离≈2.21 ≤3.2
  assert.equal(s.prompts[1].targetId, 'ice-bridge');
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['apply']);
  let ice = getS(sim).receivers.find((r) => r.id === 'ice-bridge');
  assert.equal(ice.moving, true);
  assert.ok(ice.x > 4 && ice.x < 7);
  runMs(sim, 250);
  const mid = getS(sim).receivers.find((r) => r.id === 'ice-bridge');
  assert.ok(mid.x > ice.x && mid.x < 7, `中途 x=${mid.x}`);
  runMs(sim, 500);
  ice = getS(sim).receivers.find((r) => r.id === 'ice-bridge');
  assert.equal(ice.moving, false);
  assert.ok(Math.abs(ice.x - 7) < 0.001, `最终 x=${ice.x}`);
  ev = sim.events();
  assert.ok(byType(ev, 'receiver-done').some((e) => e.id === 'ice-bridge'));
  // 永久有效
  runMs(sim, 13000);
  ice = getS(sim).receivers.find((r) => r.id === 'ice-bridge');
  assert.equal(ice.active, true);
  assert.equal(ice.x, 7);
});

test('bouncePad：激活后踩上去即被弹高（13.6 m/s，无需按住跳）；未激活不弹', () => {
  const build = () => soloSim({
    sources: [{ id: 'pudding', prop: 'bounce', x: 0.3, y: 1.2, z: 0, r: 2.4, label: '弹弹布丁' }],
    receivers: [{ id: 'pad', accepts: 'bounce', kind: 'bouncePad', x: 2.5, y: 0.25, z: 0, w: 2.4, h: 0.5, d: 2.4, move: { x: 0, y: 0, z: 0 }, durationMs: 0, solid: true, label: '弹跳板' }],
  });
  // 未激活：跳上去不会被弹（只是普通平台）
  {
    const sim = build();
    settle(sim);
    // P1 跳到弹跳板上：从 (0.2,0) 起跳，短按 150ms，同时向 +X
    walkTo(sim, 0, 0.2, 0, { tol: 0.1 });
    jump(sim, 0);
    let bounced = false;
    let onPad = false;
    for (let i = 0; i < 80; i += 1) {
      move(sim, 0, 1, 0);
      if (i === 9) release(sim, 0);
      sim.tick(DT);
      const p = getP(sim, 0);
      if (byType(sim.events(), 'bounce').length) bounced = true;
      if (p.onGround && p.y > 0.45) {
        onPad = true;
        break;
      }
    }
    assert.equal(bounced, false, '未激活的弹跳板不应弹人');
    assert.ok(onPad, '应能站在未激活的弹跳板上（实心平台）');
    assert.ok(Math.abs(getP(sim, 0).y - 0.5) < 0.02);
  }
  // 激活后
  {
    const sim = build();
    settle(sim);
    ability(sim, 0); // 借 bounce
    sim.tick(DT);
    // P2 在出生点：pad 在 3.2m 内 → 赋予 pad（优先于给队友）
    assert.equal(getS(sim).prompts[1].targetId, 'pad');
    sim.events();
    ability(sim, 1);
    sim.tick(DT);
    assert.deepEqual(typesOf(sim.events()), ['apply']);
    assert.equal(getS(sim).receivers[0].active, true);
    // P1 走到 (0.2,0) 起跳 + 向 +X，短按 150ms
    walkTo(sim, 0, 0.2, 0, { tol: 0.1 });
    jump(sim, 0);
    let bounceEv = null;
    let maxY = 0;
    for (let i = 0; i < 90; i += 1) {
      move(sim, 0, 1, 0);
      if (i === 9) release(sim, 0);
      sim.tick(DT);
      const ev = sim.events();
      const b = byType(ev, 'bounce');
      if (b.length) bounceEv = b[0];
      maxY = Math.max(maxY, getP(sim, 0).y);
      if (bounceEv) break;
    }
    assert.ok(bounceEv, '踩到激活弹跳板应弹起');
    assert.equal(bounceEv.slot, 0);
    assert.equal(bounceEv.source, 'pad');
    assert.equal(bounceEv.vy, TUNING.BOUNCE_PAD_V);
    // 弹起后继续上升（P2 不按住跳也会被弹）
    for (let i = 0; i < 25; i += 1) {
      move(sim, 0, 0, 0);
      sim.tick(DT);
      maxY = Math.max(maxY, getP(sim, 0).y);
    }
    assert.ok(maxY > 1.8, `弹跳板应把人弹高：${maxY}`);
    assert.equal(getP(sim, 0).onGround, false);
  }
});

/* ========================================================================== *
 * 10. 星门 / 换幕
 * ========================================================================== */
function twoActWorld() {
  const a = soloAct({
    id: 'act-a',
    no: 1,
    title: '甲幕',
    theme: 'shop',
    checkpoints: [
      { id: 'a-cp0', x: 0, y: 0, z: 0, r: 2.2, spawn0: { x: 0, y: 0.05, z: -0.6 }, spawn1: { x: 0, y: 0.05, z: 0.6 } },
      { id: 'a-cp1', x: 2, y: 0, z: 0, r: 2.0, spawn0: { x: 2, y: 0.05, z: -0.55 }, spawn1: { x: 2, y: 0.05, z: 0.55 } },
    ],
    sources: [{ id: 'a-float', prop: 'float', x: 0.5, y: 1.2, z: 0, r: 2.4, label: '气球' }],
    receivers: [{ id: 'a-cloud', accepts: 'float', kind: 'rise', x: 3.4, y: 0.25, z: 2.6, w: 1.5, h: 0.5, d: 1.5, move: { x: 0, y: 0, z: 0 }, durationMs: 0, solid: true, label: '云桥' }],
    collectibles: [{ id: 'a-star', x: 1.2, y: 0.8, z: 4.5, r: 1.0 }],
    doors: [{ id: 'a-door', x: 5, y: 1.0, z: 0, r: 2.2, toAct: 1, label: '去乙幕' }],
  });
  const b = soloAct({
    id: 'act-b',
    no: 2,
    title: '乙幕',
    theme: 'tower',
    spawns: [{ x: 8, y: 0.05, z: -0.6 }, { x: 8, y: 0.05, z: 0.6 }],
    checkpoints: [{ id: 'b-cp0', x: 8, y: 0, z: 0, r: 2.2, spawn0: { x: 8, y: 0.05, z: -0.6 }, spawn1: { x: 8, y: 0.05, z: 0.6 } }],
    sources: [{ id: 'b-bounce', prop: 'bounce', x: 8.5, y: 1.2, z: 0, r: 2.4, label: '弹簧' }],
    doors: [],
  });
  return [a, b];
}

function twoActSim() {
  return createSimulation({ mode: 'local', acts: twoActWorld() });
}

test('星门：单方按下不换幕；离开范围清除；双方按下 → 换幕（传送到新幕、清效果、保留袋/星屑、检查点归零、0.5s 不可控）', () => {
  const sim = twoActSim();
  settle(sim);
  // P1 借浮力；P2 给 P1 浮力（P2 先离开接收器？— 出生点近 a-cloud，先让 P2 给 P1 不行：
  // 普通赋予会优先给接收器 a-cloud。所以先让 P2 强制给自己，再走开后给 P1。
  ability(sim, 0);
  sim.tick(DT);
  assert.deepEqual(getS(sim).bag, ['float']);
  // P2 走到 (0,-2.5)：离开接收器范围、仍在 P1 3.4m 内 → 给队友 P1
  assert.ok(walkTo(sim, 1, 0, -2.6));
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['apply']);
  assert.equal(ev[0].target, 'player');
  assert.equal(ev[0].targetSlot, 0);
  assert.equal(ev[0].who, 'teammate');
  assert.equal(getP(sim, 0).effect.prop, 'float');
  // 接收器 a-cloud 仍未激活
  assert.equal(getS(sim).receivers[0].active, false);

  // 收集星屑 a-star（P1 走到 (1.2,4.5)）
  assert.ok(walkTo(sim, 0, 1.2, 4.5));
  assert.equal(getS(sim).stars, 1);
  // 触发检查点 cp1（(2,0) r=2.0）
  assert.ok(walkTo(sim, 0, 2, 0.5));
  assert.equal(getS(sim).checkpoint, 1);

  // P1 到门内 (4.6,-0.5)
  assert.ok(walkTo(sim, 0, 4.6, -0.5));
  let s = getS(sim);
  assert.equal(s.prompts[0].kind, 'door');
  assert.equal(s.prompts[0].targetId, 'a-door');
  assert.equal(s.prompts[0].pressed, false);
  assert.equal(s.prompts[0].text, '一起推门 · 去乙幕');
  // P1 interact
  sim.events();
  sim.input(0, { type: 'interact' });
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['door-press']);
  assert.deepEqual({ doorId: ev[0].doorId, slot: ev[0].slot, pressed: ev[0].pressed, both: ev[0].both }, { doorId: 'a-door', slot: 0, pressed: true, both: false });
  s = getS(sim);
  assert.equal(s.act, 0);
  assert.deepEqual(s.door.inside, [true, false]);
  assert.deepEqual(s.door.pressed, [true, false]);
  assert.equal(s.prompts[0].pressed, true);
  assert.equal(s.prompts[0].text, '等待队友一起推门…');
  // 重复按 interact 忽略
  sim.events();
  sim.input(0, { type: 'interact' });
  sim.tick(DT);
  assert.deepEqual(sim.events(), []);

  // P2 走到门内 (4.6,0.5)
  assert.ok(walkTo(sim, 1, 4.6, 0.5));
  s = getS(sim);
  assert.equal(s.prompts[1].kind, 'door');
  assert.equal(s.prompts[1].pressed, false);
  assert.equal(s.prompts[1].text, '一起推门 · 去乙幕');
  sim.events();
  sim.input(1, { type: 'interact' });
  // 换幕在同一输入内完成
  s = getS(sim);
  assert.equal(s.act, 1);
  assert.equal(s.actId, 'act-b');
  assert.equal(s.actName, '乙幕');
  assert.equal(s.theme, 'tower');
  assert.equal(s.phase, 'playing');
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['door-press', 'act-change']);
  assert.equal(ev[0].both, true);
  assert.deepEqual({ by: ev[1].by, from: ev[1].from, to: ev[1].to, doorId: ev[1].doorId, actName: ev[1].actName }, { by: 1, from: 0, to: 1, doorId: 'a-door', actName: '乙幕' });

  // 新幕状态：传送到 spawns、效果清空、袋/选中/星屑保留、检查点归零、门重置、0.5s 不可控
  s = getS(sim);
  assert.deepEqual(s.players.map((p) => [p.x, p.z]), [[8, -0.6], [8, 0.6]]);
  assert.equal(s.players[0].effect, null);
  assert.equal(s.players[1].effect, null);
  assert.deepEqual(s.bag, ['float']);
  assert.equal(s.selected, 'float');
  assert.equal(s.stars, 1);
  assert.deepEqual(s.collected, ['a-star']);
  assert.equal(s.checkpoint, 0);
  assert.equal(s.checkpointId, 'b-cp0');
  assert.equal(s.door, null);
  assert.equal(s.receivers.length, 0);
  assert.equal(s.prompts[0], null, '0.5s 锁定期间无提示');
  assert.equal(s.prompts[1], null);
  assert.equal(s.players[0].controlLockMs, 500);

  // 锁定期间：移动/能力忽略（新幕源 b-bounce 就在旁边）
  sim.events();
  move(sim, 0, 1, 0);
  runMs(sim, 150);
  assert.ok(Math.abs(getP(sim, 0).x - 8) < 0.01, '锁定期不应移动');
  ability(sim, 0);
  sim.tick(DT);
  const lockEv = sim.events();
  assert.equal(byType(lockEv, 'borrow').length + byType(lockEv, 'already-borrowed').length + byType(lockEv, 'fizzle').length, 0, '锁定期能力应被忽略且不产生与能力相关的事件');
  assert.deepEqual(getS(sim).bag, ['float']);
  move(sim, 0, 0, 0);
  // 0.5s 后可操作
  runMs(sim, 450);
  s = getS(sim);
  assert.equal(s.players[0].controlLockMs, 0);
  assert.ok(s.prompts[0] && s.prompts[0].kind === 'borrow');
  assert.equal(s.prompts[0].prop, 'bounce');
  ability(sim, 0);
  sim.tick(DT);
  assert.deepEqual(getS(sim).bag, ['float', 'bounce']);
  assert.equal(getS(sim).selected, 'bounce');

  // 换幕后旧幕检查点/星屑/门/接收器都重来：不回溯已收集星屑
  assert.equal(getS(sim).stars, 1);
});

test('星门：离开范围清掉自己的按下状态；只按一方不换幕；P2 先按 P1 后按也能换幕', () => {
  const sim = twoActSim();
  settle(sim);
  assert.ok(walkTo(sim, 0, 4.6, -0.5));
  assert.ok(walkTo(sim, 1, 4.6, 0.5));
  sim.events();
  sim.input(0, { type: 'interact' });
  sim.tick(DT);
  assert.deepEqual(typesOf(sim.events()), ['door-press']);
  // P1 走出门（走向 x=1.5，距门 3.5m > 2.2）
  assert.ok(walkTo(sim, 0, 1.5, -0.5));
  let s = getS(sim);
  assert.deepEqual(s.door.inside, [false, true]);
  assert.deepEqual(s.door.pressed, [false, false]);
  let ev = sim.events();
  assert.equal(byType(ev, 'door-press').length, 1);
  assert.equal(byType(ev, 'door-press')[0].slot, 0);
  assert.equal(byType(ev, 'door-press')[0].pressed, false);
  // P2 独自按：不换幕
  sim.input(1, { type: 'interact' });
  sim.tick(DT);
  s = getS(sim);
  assert.equal(s.act, 0);
  assert.deepEqual(s.door.pressed, [false, true]);
  assert.equal(byType(sim.events(), 'door-press')[0].both, false);
  // P1 回门内并按 → 换幕（P2 的按下保持有效）
  assert.ok(walkTo(sim, 0, 4.6, -0.5));
  s = getS(sim);
  assert.deepEqual(s.door.pressed, [false, true]);
  sim.input(0, { type: 'interact' });
  assert.equal(getS(sim).act, 1);
  assert.equal(getS(sim).phase, 'playing');
});

/* ========================================================================== *
 * 11. 掉落重生 / 检查点 / 状态保留
 * ========================================================================== */
function pitWorld() {
  return soloSim({
    bounds: { xMin: -20, xMax: 20, zMin: -20, zMax: 20, killY: -8 },
    spawns: [{ x: 0, y: 0.05, z: -0.6 }, { x: 0, y: 0.05, z: 0.6 }],
    checkpoints: [
      { id: 'cp0', x: 0, y: 0, z: 0, r: 2.2, spawn0: { x: 0, y: 0.05, z: -0.6 }, spawn1: { x: 0, y: 0.05, z: 0.6 } },
      { id: 'cp1', x: 10, y: 0, z: 0, r: 2.0, spawn0: { x: 10, y: 0.05, z: -0.55 }, spawn1: { x: 10, y: 0.05, z: 0.55 } },
      { id: 'cp2', x: 15, y: 0, z: 8, r: 2.0 }, // 没有 spawn0/spawn1 → 用 ±0.55 推导
    ],
    platforms: [{ id: 'floor', x: 0, y: -0.5, z: 0, w: 40, h: 1, d: 40 }],
    sources: [{ id: 'balloon', prop: 'float', x: 0.5, y: 1.2, z: 0, r: 2.4, label: '气球' }],
    collectibles: [{ id: 'star-a', x: 10, y: 0.8, z: 2.5, r: 1.0 }],
  });
}

/** 一直往 +X 走，直到出现 respawn 事件；返回 {event, events} */
function walkOffUntilRespawn(sim, slot, maxTicks = 600) {
  for (let i = 0; i < maxTicks; i += 1) {
    move(sim, slot, 1, 0);
    sim.tick(DT);
    const ev = sim.events();
    const r = byType(ev, 'respawn');
    if (r.length) return { event: r[0], events: ev };
  }
  return null;
}

test('掉落重生：回当前检查点 spawn、清效果、保留物性袋与星屑、只影响掉落者、400ms 不可控', () => {
  const sim = pitWorld();
  settle(sim);
  // P1 借浮力；P2 给 P1 浮力（无接收器，队友 1.2m）
  ability(sim, 0);
  sim.tick(DT);
  ability(sim, 1);
  runMs(sim, 20);
  assert.equal(getP(sim, 0).effect.prop, 'float');

  // P1 收集星屑 star-a 并触发 cp1（(10,0) r=2.0）
  assert.ok(walkTo(sim, 0, 10, 2.5));
  assert.equal(getS(sim).stars, 1);
  assert.ok(walkTo(sim, 0, 10, 0));
  let s = getS(sim);
  assert.equal(s.checkpoint, 1);
  assert.equal(s.checkpointId, 'cp1');
  assert.equal(s.players[0].effect.prop, 'float', '走平地期间 float 仍在');

  // 走向右侧掉落（x>20 后掉出场地；killY -8 / 超出 bounds 3m）
  sim.events();
  const res = walkOffUntilRespawn(sim, 0);
  assert.ok(res, '应触发 respawn');
  assert.equal(res.event.type, 'respawn');
  assert.equal(res.event.slot, 0);
  assert.equal(res.event.checkpoint, 1);
  assert.equal(res.event.reason, 'fall');
  assert.equal(res.event.cleared, 'float');
  // 立即状态：传送到 cp1 spawn0，清效果、不可控
  s = getS(sim);
  assert.ok(Math.abs(s.players[0].x - 10) < 0.01, `应回到 cp1 spawn0：x=${s.players[0].x}`);
  assert.ok(Math.abs(s.players[0].z - -0.55) < 0.01, `spawn0 z=-0.55：${s.players[0].z}`);
  assert.equal(s.players[0].effect, null);
  assert.equal(s.players[0].respawning, true);
  assert.ok(s.players[0].respawnMs > 350 && s.players[0].respawnMs <= 400);
  assert.deepEqual(s.bag, ['float'], '物性袋保留');
  assert.equal(s.stars, 1, '星屑保留');
  assert.deepEqual(s.collected, ['star-a']);
  assert.equal(s.checkpoint, 1);
  // 只影响掉落者：P2 仍在出生点
  assert.ok(Math.abs(s.players[1].x - 0) < 0.05 && Math.abs(s.players[1].z - 0.6) < 0.05);

  // 重生期间不可控（发送 move +X 不动）
  drive(sim, 0, 1, 0, 100);
  s = getS(sim);
  assert.ok(Math.abs(s.players[0].x - 10) < 0.02, `重生期间不应移动：${s.players[0].x}`);
  // 400ms 后恢复可控
  runMs(sim, 400);
  assert.equal(getP(sim, 0).respawning, false);
  drive(sim, 0, 1, 0, 300);
  assert.ok(getP(sim, 0).x > 10.4, '重生结束应能移动');
});

test('检查点：进入更靠后的检查点才推进；无自定义 spawn 时按 z±0.55 重生；P2 用 spawn1', () => {
  const sim = pitWorld();
  settle(sim);
  // 直接去 cp2 (15,8)，跳过 cp1：应直接到 2
  assert.ok(walkTo(sim, 0, 15, 8));
  let s = getS(sim);
  assert.equal(s.checkpoint, 2);
  assert.equal(s.checkpointId, 'cp2');
  // 回 cp1 不会让检查点倒退
  sim.events();
  assert.ok(walkTo(sim, 0, 10, 0));
  assert.equal(getS(sim).checkpoint, 2);
  assert.equal(byType(sim.events(), 'checkpoint').length, 0, '回旧检查点不应触发事件');
  // 重新走回 cp2 附近 → 再走右侧掉落，应回到 cp2 fallback (15, 8-0.55)
  // 从 (10,0) 走到 (15,8) 会再次进入 cp2，但索引 2 已不是“更靠后”→ 无事件
  assert.ok(walkTo(sim, 0, 15, 8));
  // 从 (15,8) 走到右侧边缘掉落：先走到 (24,8)（超出 x 20 → 掉出）
  for (let i = 0; i < 600; i += 1) {
    move(sim, 0, 1, 0);
    sim.tick(DT);
    if (byType(sim.events(), 'respawn').length) break;
  }
  s = getS(sim);
  assert.equal(s.checkpoint, 2);
  assert.ok(Math.abs(s.players[0].x - 15) < 0.02, `应回到 cp2 x=15：${s.players[0].x}`);
  assert.ok(Math.abs(s.players[0].z - (8 - 0.55)) < 0.02, `无 spawn0 时 z=cp.z-0.55：${s.players[0].z}`);
  // 等重生结束；P2 去 cp1 然后掉落 → 用 spawn1 (10, +0.55) 重生
  runMs(sim, 450);
  assert.ok(walkTo(sim, 1, 10, 0));
  assert.equal(getS(sim).checkpoint, 2, 'P2 回旧检查点不倒退');
  // 要让 P2 重生在 cp1，需要先把队伍检查点设到 1：重新开一局更直接
  const sim2 = pitWorld();
  settle(sim2);
  assert.ok(walkTo(sim2, 1, 10, 0)); // P2 触发 cp1
  assert.equal(getS(sim2).checkpoint, 1);
  const res = walkOffUntilRespawn(sim2, 1);
  assert.ok(res);
  assert.equal(res.event.slot, 1);
  assert.equal(res.event.checkpoint, 1);
  const s2 = getS(sim2);
  assert.ok(Math.abs(s2.players[1].x - 10) < 0.01);
  assert.ok(Math.abs(s2.players[1].z - 0.55) < 0.01, `P2 用 spawn1 z=+0.55：${s2.players[1].z}`);
  // P1 没掉，不受影响
  assert.ok(Math.abs(s2.players[0].x - 0) < 0.05);
  void s;
});

/* ========================================================================== *
 * 12. 自动通关已在上方（fixture）；真实关卡测试见文件末尾
 * ========================================================================== */

/* ========================================================================== *
 * 13. 真实关卡（level-dev 的 shared/levels.js + SOLUTION）与 server 插件
 * ========================================================================== */
let REAL_LEVELS = null;
try {
  const m = await import('../public/adventure/shared/levels.js');
  REAL_LEVELS = {
    acts: m.ACTS ?? null,
    minigame: m.MINIGAME ?? null,
    solution: m.SOLUTION ?? null,
    totalStars: m.TOTAL_STARS ?? null,
  };
} catch {
  REAL_LEVELS = null;
}

test('真实关卡 ACTS + SOLUTION：正常 input 三幕通关（含小游戏、终章、9/9 星屑）', (t) => {
  if (!REAL_LEVELS || !Array.isArray(REAL_LEVELS.acts) || REAL_LEVELS.acts.length !== 3) {
    t.skip('shared/levels.js 未就绪');
    return;
  }
  if (!REAL_LEVELS.solution) {
    t.skip('levels.js 未导出 SOLUTION');
    return;
  }
  const { sim, events, ticks } = runPlaythrough({
    acts: REAL_LEVELS.acts,
    minigame: REAL_LEVELS.minigame,
    solution: REAL_LEVELS.solution,
    minigameDef: REAL_LEVELS.minigame,
    maxTicks: 40000,
  });
  const snap = sim.snapshot();
  const totalStars = REAL_LEVELS.acts.reduce((n, a) => n + a.collectibles.length, 0);
  assert.equal(snap.phase, 'complete');
  assert.equal(snap.act, 2);
  assert.equal(snap.stars, totalStars, `星屑 ${snap.stars}/${totalStars}；已收集 ${JSON.stringify(snap.collected)}`);
  assert.equal(snap.starsTotal, totalStars);
  assert.equal(snap.miniWinner, 0, '小游戏应由 P1 以 2 球获胜');
  const result = sim.result();
  assert.ok(result);
  assert.equal(result.reason, 'chapter-complete');
  assert.equal(result.stats.stars, totalStars);
  assert.equal(result.stats.miniWinner, 0);
  assert.equal(result.stats.quit, false);
  assert.ok(result.stats.notes.some((n) => n.includes(`星屑 ${totalStars}/${totalStars}`)));
  assert.ok(result.stats.notes.some((n) => n.includes('借过的物性 4/4')));
  const types = new Set(events.map((e) => e.type));
  for (const need of ['borrow', 'apply', 'star', 'checkpoint', 'door-press', 'act-change', 'minigame-start', 'minigame-goal', 'minigame-end', 'minigame-resume', 'ending-start', 'complete']) {
    assert.ok(types.has(need), `真实通关事件缺少 ${need}`);
  }
  assert.ok(events.filter((e) => e.type === 'star').length === totalStars);
  assert.ok(events.filter((e) => e.type === 'minigame-goal').length >= 2);
  assert.ok(ticks > 1000 && ticks < 40000);
  const snapJson = JSON.stringify(snap);
  assert.ok(Buffer.byteLength(snapJson, 'utf8') <= 12000, `真实关卡通关 snapshot ${snapJson.length}B 应 ≤12KB`);
  if (process.env.BW_VERBOSE) {
    const goals = events.filter((e) => e.type === 'minigame-goal');
    console.log(
      `[real] ticks=${ticks} events=${events.length} timeMs=${result.stats.timeMs} stars=${result.stats.stars}/${totalStars} miniWinner=${result.stats.miniWinner} goals=${goals.map((g) => g.scores.join(':')).join(',')} snapshot=${Buffer.byteLength(snapJson, 'utf8')}B`,
    );
  }
});

test('服务端插件：id/title/tickRate/create 契约；真实关卡就绪时驱动一帧并验证 snapshot/events/result', async (t) => {
  const mod = await import('../server/games/borrowed-wonders.js');
  const def = mod.default;
  assert.equal(def.id, 'borrowed-wonders');
  assert.equal(def.title, '万物皆可借');
  assert.equal(def.tickRate, 60);
  assert.equal(typeof def.create, 'function');
  if (!fs.existsSync(new URL('../public/adventure/shared/levels.js', import.meta.url))) {
    t.skip('shared/levels.js 未就绪，无法实例化插件');
    return;
  }
  const inst = def.create({
    players: [
      { slot: 0, name: '小取' },
      { slot: 1, name: '小予' },
    ],
    startAt: 0,
    now: () => 0,
    rng: () => 0.5,
  });
  assert.equal(typeof inst.input, 'function');
  assert.equal(typeof inst.tick, 'function');
  assert.equal(typeof inst.snapshot, 'function');
  assert.equal(typeof inst.events, 'function');
  assert.equal(typeof inst.result, 'function');

  // 坏输入不应抛错
  for (const [slot, payload] of [[0, null], [9, { type: 'move', x: 1, z: 0 }], [0, { type: 'move', x: NaN, z: 1 }], [0, { type: 'what' }], [1, { type: 'ability' }]]) {
    assert.doesNotThrow(() => inst.input(slot, payload));
  }
  // 正常输入 + 固定步长 tick 若干帧
  for (let i = 0; i < 120; i += 1) {
    inst.input(0, { type: 'move', x: 1, z: 0 });
    inst.tick(1000 / 60);
  }
  const s = inst.snapshot();
  assert.equal(s.v, SIM_VERSION);
  assert.equal(s.mode, 'lan');
  assert.equal(s.phase, 'playing');
  assert.equal(s.players[0].slot, 0);
  assert.ok(s.players[0].x > 2.5, `P1 应向 +X 移动：x=${s.players[0].x}`);
  assert.equal(inst.result(), null);
  const ev = inst.events();
  assert.ok(Array.isArray(ev));
  assert.ok(ev.every((e) => typeof e.type === 'string'));
  assert.deepEqual(inst.events(), [], 'events() 应清空');
  assert.ok(Buffer.byteLength(JSON.stringify(s), 'utf8') <= 12000);
  // complete 之前 result 一直为 null
  inst.input(0, { type: 'pause-toggle' });
  assert.equal(inst.snapshot().phase, 'paused');
  inst.input(0, { type: 'quit' });
  const r = inst.result();
  assert.equal(r.reason, 'quit');
  assert.equal(r.stats.quit, true);
  // quit 后 tick 幂等
  const before = JSON.stringify(inst.snapshot());
  inst.tick(1000 / 60);
  assert.equal(JSON.stringify(inst.snapshot()), before);
});

/* ========================================================================== *
 * 14. 暂停 / 重开本章 / 退出
 * ========================================================================== */
test('暂停：任意玩家可暂停；tick 不推进玩法/计时；其它输入忽略；resume / pause-toggle 恢复；同 tick 两人按只切一次', () => {
  const sim = twoActSim();
  settle(sim);
  ability(sim, 0);
  runMs(sim, 20);
  drive(sim, 0, 1, 0, 100); // 移动中暂停
  sim.events();

  sim.input(1, { type: 'pause-toggle' });
  let s = getS(sim);
  assert.equal(s.phase, 'paused');
  assert.equal(s.pausedBy, 1);
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['pause']);
  assert.deepEqual({ by: ev[0].by, from: ev[0].from }, { by: 1, from: 'playing' });
  assert.equal(s.prompts[0], null);
  assert.equal(s.prompts[1], null);

  // 冻结：t、位置、速度、效果、接收器、门全部不推进
  const frozen = JSON.stringify(s);
  runMs(sim, 1200);
  assert.equal(JSON.stringify(getS(sim)), frozen, '暂停期间 tick 不应改变 snapshot');

  // 其它输入全部忽略（不产生事件、不改变状态）
  sim.input(0, { type: 'move', x: 1, z: 0 });
  sim.input(0, { type: 'jump' });
  sim.input(0, { type: 'ability' });
  sim.input(1, { type: 'ability' });
  sim.input(0, { type: 'interact' });
  sim.input(0, { type: 'cycle' });
  sim.input(1, { type: 'jump-release' });
  runMs(sim, 120);
  assert.equal(JSON.stringify(getS(sim)), frozen, '暂停期间其它输入应被忽略');
  assert.deepEqual(sim.events(), []);

  // resume
  sim.input(0, { type: 'resume' });
  s = getS(sim);
  assert.equal(s.phase, 'playing');
  assert.equal(s.pausedBy, null);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['resume']);
  assert.equal(ev[0].by, 0);
  assert.equal(ev[0].to, 'playing');

  // 恢复后继续可玩（时间继续、可移动）
  runMs(sim, 100);
  const x0 = getP(sim, 0).x;
  drive(sim, 0, 1, 0, 300);
  assert.ok(getP(sim, 0).x > x0 + 0.5, '恢复后应可移动');

  // 再次暂停：同 tick 两人按 pause-toggle 只切一次（P1 暂停、P2 同 tick 被忽略）
  sim.events();
  sim.input(0, { type: 'pause-toggle' });
  sim.input(1, { type: 'pause-toggle' });
  s = getS(sim);
  assert.equal(s.phase, 'paused');
  assert.equal(s.pausedBy, 0);
  assert.deepEqual(typesOf(sim.events()), ['pause']);
  runMs(sim, 40);
  // 另一玩家用 pause-toggle 恢复
  sim.input(1, { type: 'pause-toggle' });
  s = getS(sim);
  assert.equal(s.phase, 'playing');
  assert.equal(s.pausedBy, null);
  assert.deepEqual(typesOf(sim.events()), ['resume']);
  assert.equal(sim.result(), null);
});

test('重开本章：回当前幕起点、清空物性袋/效果、接收器/星屑/检查点重置、仍在当前幕；上一幕星屑保留；不结束对局', () => {
  const sim = twoActSim();
  settle(sim);
  ability(sim, 0); // P1 借 float
  runMs(sim, 20);
  ability(sim, 1); // P2 在出生点 → 接收器 a-cloud（2.93m）优先于队友
  runMs(sim, 20);
  assert.equal(getS(sim).receivers[0].active, true);
  ability(sim, 1, true); // 再强制给自己 float
  sim.tick(DT);
  assert.equal(getP(sim, 1).effect.prop, 'float');
  assert.ok(walkTo(sim, 0, 1.2, 4.5));
  assert.equal(getS(sim).stars, 1);
  assert.ok(walkTo(sim, 0, 2, 0.8));
  let s = getS(sim);
  assert.equal(s.checkpoint, 1);
  assert.deepEqual(s.bag, ['float']);
  assert.equal(s.stars, 1);

  sim.input(1, { type: 'pause-toggle' });
  assert.equal(getS(sim).phase, 'paused');
  assert.equal(getS(sim).pausedBy, 1);
  sim.events();
  sim.input(0, { type: 'restart-act' });

  s = getS(sim);
  assert.equal(s.phase, 'playing');
  assert.equal(s.pausedBy, null);
  assert.equal(s.act, 0, '重开的是当前幕');
  assert.deepEqual(s.bag, []);
  assert.equal(s.selected, null);
  assert.equal(s.stars, 0);
  assert.deepEqual(s.collected, []);
  assert.equal(s.checkpoint, 0);
  assert.equal(s.checkpointId, 'a-cp0');
  assert.equal(s.receivers[0].active, false);
  assert.equal(s.receivers[0].x, 3.4);
  assert.equal(s.receivers[0].z, 2.6);
  assert.equal(s.players[0].effect, null);
  assert.equal(s.players[1].effect, null);
  assert.ok(Math.abs(s.players[0].x - 0) < 0.01);
  assert.ok(Math.abs(s.players[1].x - 0) < 0.01);
  assert.ok(Math.abs(s.players[0].z - -0.6) < 0.01);
  assert.ok(Math.abs(s.players[1].z - 0.6) < 0.01);
  assert.equal(s.prompts[0].kind, 'borrow');
  assert.equal(s.prompts[0].prop, 'float');
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['restart-act']);
  assert.deepEqual({ by: ev[0].by, act: ev[0].act, actId: ev[0].actId }, { by: 0, act: 0, actId: 'act-a' });
  assert.equal(sim.result(), null, '重开本章不应结束对局');

  // 重开后可再次借取、收集、过门
  runMs(sim, 100);
  assert.ok(walkTo(sim, 0, 1.2, 4.5));
  assert.equal(getS(sim).stars, 1);
  assert.ok(walkTo(sim, 0, 4.6, -0.5));
  assert.ok(walkTo(sim, 1, 4.6, 0.5));
  sim.input(0, { type: 'interact' });
  sim.tick(DT);
  sim.input(1, { type: 'interact' });
  s = getS(sim);
  assert.equal(s.act, 1);
  assert.equal(s.stars, 1, '换幕后上一幕星屑保留');

  // 在乙幕：借弹力 → 暂停重开 → 仍留乙幕、袋清空、上一幕星屑保留、检查点归零
  runMs(sim, 700);
  ability(sim, 0);
  sim.tick(DT);
  assert.deepEqual(getS(sim).bag, ['bounce']);
  sim.input(1, { type: 'pause-toggle' });
  sim.input(0, { type: 'restart-act' });
  s = getS(sim);
  assert.equal(s.phase, 'playing');
  assert.equal(s.act, 1);
  assert.equal(s.stars, 1, '重开乙幕不应清除甲幕星屑');
  assert.deepEqual(s.collected, ['a-star']);
  assert.deepEqual(s.bag, []);
  assert.equal(s.selected, null);
  assert.equal(s.checkpoint, 0);
  assert.equal(s.checkpointId, 'b-cp0');
  assert.ok(Math.abs(s.players[0].x - 8) < 0.01);
  assert.ok(Math.abs(s.players[1].x - 8) < 0.01);
  assert.equal(sim.result(), null);
});

test('退出：仅暂停时生效；phase→complete、result 为 quit 结果；complete 后 tick/输入/result 幂等', () => {
  const sim = twoActSim();
  settle(sim);
  ability(sim, 0);
  runMs(sim, 20);
  // 非暂停时 quit 忽略
  sim.input(1, { type: 'quit' });
  assert.equal(getS(sim).phase, 'playing');
  assert.equal(sim.result(), null);

  sim.input(0, { type: 'pause-toggle' });
  assert.equal(getS(sim).phase, 'paused');
  sim.events();
  sim.input(1, { type: 'quit' });
  let s = getS(sim);
  assert.equal(s.phase, 'complete');
  assert.equal(s.pausedBy, null);
  const r = sim.result();
  assert.ok(r);
  assert.equal(r.winner, null);
  assert.equal(r.reason, 'quit');
  assert.equal(r.stats.coop, true);
  assert.equal(r.stats.title, '先回借物铺歇一会儿');
  assert.equal(typeof r.stats.summary, 'string');
  assert.ok(r.stats.summary.length > 0);
  assert.deepEqual(r.stats.notes, []);
  assert.equal(r.stats.quit, true);
  assert.equal(sim.result(), r, 'result 幂等（同一对象）');
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['quit']);
  assert.equal(ev[0].by, 1);

  // complete 后 tick 幂等
  const frozen = JSON.stringify(getS(sim));
  runMs(sim, 500);
  assert.equal(JSON.stringify(getS(sim)), frozen);
  // complete 后输入忽略
  sim.input(0, { type: 'pause-toggle' });
  sim.input(0, { type: 'resume' });
  sim.input(0, { type: 'restart-act' });
  sim.input(1, { type: 'quit' });
  sim.input(0, { type: 'move', x: 1, z: 0 });
  sim.input(0, { type: 'jump' });
  runMs(sim, 100);
  assert.equal(JSON.stringify(getS(sim)), frozen);
  assert.deepEqual(sim.events(), []);
  assert.equal(sim.result(), r);
  assert.equal(sim.getPhase(), 'complete');
});

/* ========================================================================== *
 * 15. 双人竞技小游戏「星光弹弹球」
 * ========================================================================== */
function miniWorld(mgOver = {}, actOver = {}) {
  const mg = {
    act: 0,
    trigger: { x: 3, y: 0, z: 0, r: 2.0 },
    arena: { xMin: -6, xMax: 6, zMin: -3, zMax: 3 },
    goals: { left: { x: -4.5, z: 0, r: 1.5 }, right: { x: 4.5, z: 0, r: 1.5 } },
    spawns: [{ x: -2.5, y: 0.05, z: 0 }, { x: 2.5, y: 0.05, z: 0 }],
    postSpawns: [{ x: 7, y: 0.05, z: -0.6 }, { x: 7, y: 0.05, z: 0.6 }],
    postCheckpoint: 1,
    ballStart: { x: 0, z: 0 },
    winScore: 2,
    durationMs: 8000,
    introMs: 300,
    goalPauseMs: 200,
    endHoldMs: 300,
    ...mgOver,
  };
  const act = soloAct({
    id: 'mini-act',
    no: 2,
    title: '夜市',
    theme: 'market',
    checkpoints: [
      { id: 'm-cp0', x: 0, y: 0, z: 0, r: 2.2, spawn0: { x: 0, y: 0.05, z: -0.6 }, spawn1: { x: 0, y: 0.05, z: 0.6 } },
      { id: 'm-cp1', x: 6, y: 0, z: 0, r: 1.6, spawn0: { x: 6, y: 0.05, z: -0.5 }, spawn1: { x: 6, y: 0.05, z: 0.5 } },
    ],
    sources: [
      { id: 's-float', prop: 'float', x: 0.5, y: 1.2, z: 0, r: 2.4, label: '浮力' },
      { id: 's-bounce', prop: 'bounce', x: -0.5, y: 1.2, z: 0.3, r: 2.4, label: '弹力' },
    ],
    minigame: mg,
    ...actOver,
  });
  return createSimulation({ mode: 'local', acts: [act] });
}

/** 两人一起走进 trigger，直到小游戏开始（返回是否开始） */
function enterMini(sim) {
  for (let i = 0; i < 900; i += 1) {
    const s = sim.snapshot();
    if (s.phase === 'minigame') return true;
    for (const [slot, tx, tz] of [[0, 2.8, -0.5], [1, 2.8, 0.5]]) {
      const p = s.players[slot];
      const dx = tx - p.x;
      const dz = tz - p.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.12) {
        const k = Math.min(1, Math.max(0.3, d / 0.9));
        sim.input(slot, { type: 'move', x: (dx / d) * k, z: (dz / d) * k });
      } else {
        sim.input(slot, { type: 'move', x: 0, z: 0 });
      }
    }
    sim.tick(DT);
  }
  return false;
}

/** 小游戏自动策略（miniWorld）：P2 退到 (0,2)，P1 追球射右门；返回期间事件 */
function autoPlayMini(sim, { maxTicks = 2400, retreat = { x: 0, z: 2.0 } } = {}) {
  const events = [];
  for (let i = 0; i < maxTicks; i += 1) {
    const s = sim.snapshot();
    if (s.phase !== 'minigame') break;
    if (s.mini && s.mini.phase === 'play') {
      const p2 = s.players[1];
      const dx2 = retreat.x - p2.x;
      const dz2 = retreat.z - p2.z;
      const d2 = Math.hypot(dx2, dz2);
      if (d2 > 0.35) {
        const k = Math.min(1, Math.max(0.35, d2 / 0.9));
        sim.input(1, { type: 'move', x: (dx2 / d2) * k, z: (dz2 / d2) * k });
      } else {
        sim.input(1, { type: 'move', x: 0, z: 0 });
      }
      const p1 = s.players[0];
      const bx = s.mini.ball.x - p1.x;
      const bz = s.mini.ball.z - p1.z;
      const bd = Math.hypot(bx, bz) || 1;
      sim.input(0, { type: 'move', x: bx / bd, z: bz / bd });
    } else {
      sim.input(0, { type: 'move', x: 0, z: 0 });
      sim.input(1, { type: 'move', x: 0, z: 0 });
    }
    sim.tick(DT);
    events.push(...sim.events());
  }
  events.push(...sim.events());
  return events;
}

/** 小游戏内什么都不做，只等它结束（球/玩家都不动） */
function idleMini(sim, { maxTicks = 1200 } = {}) {
  const events = [];
  for (let i = 0; i < maxTicks; i += 1) {
    if (sim.snapshot().phase !== 'minigame') break;
    sim.input(0, { type: 'move', x: 0, z: 0 });
    sim.input(1, { type: 'move', x: 0, z: 0 });
    sim.tick(DT);
    events.push(...sim.events());
  }
  events.push(...sim.events());
  return events;
}

test('小游戏触发：单人进入不开始，双方进入自动开始；intro 冻结/计时；清效果/禁能力/弹力靴×1.3；P1 2 球获胜后回主线并推进检查点', () => {
  const sim = miniWorld();
  settle(sim);
  ability(sim, 0);
  sim.tick(DT);
  ability(sim, 1); // 给 P1 float（无接收器）
  runMs(sim, 20);
  assert.equal(getP(sim, 0).effect.prop, 'float');
  assert.equal(getS(sim).mini, null);

  // 只有 P1 进入 trigger
  assert.ok(walkTo(sim, 0, 2.8, -0.5));
  runMs(sim, 200);
  assert.equal(getS(sim).phase, 'playing', '只有一人进入不应开始');
  assert.equal(getS(sim).mini, null);

  // P2 进入 → 自动开始（walkTo 在触发瞬间会因 phase 变成 minigame 而返回 false，属正常）
  sim.events();
  walkTo(sim, 1, 2.8, 0.5);
  runMs(sim, 40);
  let s = getS(sim);
  assert.equal(s.phase, 'minigame');
  assert.equal(s.mini.active, true);
  assert.equal(s.mini.phase, 'intro');
  assert.deepEqual(s.mini.scores, [0, 0]);
  assert.equal(s.mini.winner, null);
  assert.equal(s.mini.resultShown, false);
  assert.equal(s.mini.timeLeftMs, 8000, 'intro 不计时');
  assert.ok(s.mini.countdownMs > 200 && s.mini.countdownMs <= 300, `countdownMs=${s.mini.countdownMs}`);
  assert.deepEqual([s.mini.ball.x, s.mini.ball.z, s.mini.ball.vx, s.mini.ball.vz], [0, 0, 0, 0]);
  assert.deepEqual(s.players.map((p) => [p.x, p.z]), [[-2.5, 0], [2.5, 0]]);
  assert.equal(s.players[0].effect, null, '进入小游戏应清空临时效果');
  assert.equal(s.players[1].effect, null);
  assert.deepEqual(s.bag, ['float'], '物性袋保留');
  assert.equal(s.selected, 'float');
  assert.equal(s.prompts[0], null);
  assert.equal(s.prompts[1], null);
  assert.equal(s.miniWinner, null);
  assert.ok(Buffer.byteLength(JSON.stringify(s), 'utf8') <= 12000);
  assert.equal(byType(sim.events(), 'minigame-start').length, 1);

  // intro 期间玩家冻结
  drive(sim, 0, 1, 0, 100);
  assert.ok(Math.abs(getP(sim, 0).x - -2.5) < 0.02, 'intro 期间不应移动');

  // intro 结束 → play；能力被禁用
  runMs(sim, 220);
  s = getS(sim);
  assert.equal(s.mini.phase, 'play');
  sim.events();
  ability(sim, 1);
  ability(sim, 0);
  sim.tick(DT);
  const disEv = sim.events();
  assert.equal(byType(disEv, 'apply').length + byType(disEv, 'borrow').length + byType(disEv, 'fizzle').length, 0, '小游戏内能力应被禁用');
  assert.equal(getP(sim, 0).effect, null);
  assert.equal(getP(sim, 1).effect, null);
  // 弹力靴：起跳 ×1.3
  sim.events();
  jump(sim, 0);
  let jv = null;
  for (let i = 0; i < 5 && jv === null; i += 1) {
    sim.tick(DT);
    const j = byType(sim.events(), 'jump');
    if (j.length) jv = j[0].vy;
  }
  assert.equal(jv, Math.round(TUNING.JUMP_V * TUNING.MINI_JUMP_MULT * 100) / 100, '小游戏起跳应 ×1.3');
  release(sim, 0);
  runMs(sim, 100);

  // 自动对打：P1 连进两球
  sim.events();
  const events = autoPlayMini(sim);
  s = getS(sim);
  assert.equal(s.phase, 'playing');
  assert.equal(s.mini, null);
  assert.equal(s.miniDone, true);
  assert.equal(s.miniWinner, 0);
  assert.equal(s.checkpoint, 1);
  assert.equal(s.checkpointId, 'm-cp1');
  assert.deepEqual(s.players.map((p) => [p.x, p.z]), [[7, -0.6], [7, 0.6]]);
  assert.deepEqual(s.bag, ['float'], '小游戏结束物性袋保留');
  assert.equal(s.players[0].effect, null);
  assert.equal(s.players[1].effect, null);
  const goals = byType(events, 'minigame-goal');
  assert.equal(goals.length, 2);
  assert.equal(goals[0].scorer, 0);
  assert.equal(goals[0].side, 'right');
  assert.deepEqual(goals[0].scores, [1, 0]);
  assert.deepEqual(goals[1].scores, [2, 0]);
  const ends = byType(events, 'minigame-end');
  assert.equal(ends.length, 1);
  assert.deepEqual({ winner: ends[0].winner, reason: ends[0].reason, scores: ends[0].scores }, { winner: 0, reason: 'score', scores: [2, 0] });
  const resumes = byType(events, 'minigame-resume');
  assert.equal(resumes.length, 1);
  assert.equal(resumes[0].checkpoint, 1);
  assert.equal(resumes[0].winner, 0);
  assert.equal(sim.result(), null, '小游戏结束不应产生 result');

  // 再进 trigger 不重开
  assert.ok(walkTo(sim, 0, 3, -0.5));
  assert.ok(walkTo(sim, 1, 3, 0.5));
  runMs(sim, 300);
  assert.equal(getS(sim).phase, 'playing', '小游戏结束后不再自动触发');
  assert.equal(getS(sim).mini, null);
  // 回到主线后能力恢复：P1 回到源附近可借
  assert.ok(walkTo(sim, 0, 0.5, 0));
  assert.equal(getS(sim).prompts[0].kind, 'borrow');
});

test('小游戏计时：intro 不计时，play 计时；不动则时间到、平局结束、回 postSpawns 并推进检查点', () => {
  const sim = miniWorld({ durationMs: 1500, introMs: 200, goalPauseMs: 200, endHoldMs: 200 });
  settle(sim);
  // P1 借浮力、P2 给自己浮力（验证进小游戏清效果）
  ability(sim, 0);
  sim.tick(DT);
  ability(sim, 1, true);
  sim.tick(DT);
  assert.equal(getP(sim, 1).effect.prop, 'float');
  assert.ok(enterMini(sim));
  sim.events();

  // intro 100ms：timeLeft 不变
  runMs(sim, 100);
  let s = getS(sim);
  assert.equal(s.mini.phase, 'intro');
  assert.equal(s.mini.timeLeftMs, 1500, 'intro 阶段不应扣时间');
  assert.ok(s.mini.countdownMs < 200);
  assert.equal(s.players[1].effect, null, '进小游戏清空 P2 的浮力');

  // 进入 play 后 600ms：timeLeft 约 900
  for (let i = 0; i < 30 && getS(sim).mini?.phase === 'intro'; i += 1) sim.tick(DT);
  assert.equal(getS(sim).mini.phase, 'play');
  runMs(sim, 600);
  s = getS(sim);
  assert.equal(s.mini.phase, 'play');
  assert.ok(s.mini.timeLeftMs > 800 && s.mini.timeLeftMs < 950, `timeLeft=${s.mini.timeLeftMs}`);

  // 暂停时小游戏计时/球/倒计时冻结
  sim.input(0, { type: 'pause-toggle' });
  s = getS(sim);
  assert.equal(s.phase, 'paused');
  assert.equal(s.pausedBy, 0);
  const frozen = JSON.stringify(s);
  runMs(sim, 500);
  assert.equal(JSON.stringify(getS(sim)), frozen, '暂停时小游戏不应推进');
  sim.input(0, { type: 'pause-toggle' });
  assert.equal(getS(sim).phase, 'minigame');
  assert.equal(getS(sim).pausedBy, null);

  // 挂机到时间结束
  const events = idleMini(sim);
  s = getS(sim);
  assert.equal(s.phase, 'playing');
  assert.equal(s.mini, null);
  assert.equal(s.miniDone, true);
  assert.equal(s.miniWinner, null, '0:0 平局');
  assert.equal(s.checkpoint, 1);
  assert.deepEqual(s.players.map((p) => [p.x, p.z]), [[7, -0.6], [7, 0.6]]);
  const ends = byType(events, 'minigame-end');
  assert.equal(ends.length, 1);
  assert.deepEqual({ winner: ends[0].winner, reason: ends[0].reason, scores: ends[0].scores }, { winner: null, reason: 'time', scores: [0, 0] });
  assert.equal(byType(events, 'minigame-resume').length, 1);
  assert.equal(byType(events, 'minigame-goal').length, 0);
  assert.equal(sim.result(), null);
});

test('小游戏得分：球进左门 = P2 得分（P2 追球射左门）；时间到领先者胜、回主线', () => {
  const sim = miniWorld({ durationMs: 2600, introMs: 100, goalPauseMs: 150, endHoldMs: 150 });
  settle(sim);
  assert.ok(enterMini(sim));
  sim.events();
  const events = [];
  // 等待 play
  for (let i = 0; i < 30; i += 1) {
    if (getS(sim).mini?.phase === 'play') break;
    sim.tick(DT);
    events.push(...sim.events());
  }
  // 进第一球：P1 退到 (-2.5,2.2)，P2 追球射左门
  let scored = false;
  for (let i = 0; i < 400 && !scored; i += 1) {
    const s = sim.snapshot();
    if (s.phase !== 'minigame') break;
    if (s.mini && s.mini.phase === 'play') {
      const p1 = s.players[0];
      const dx1 = -2.5 - p1.x;
      const dz1 = 2.2 - p1.z;
      const d1 = Math.hypot(dx1, dz1);
      if (d1 > 0.3) {
        const k = Math.min(1, Math.max(0.35, d1 / 0.9));
        sim.input(0, { type: 'move', x: (dx1 / d1) * k, z: (dz1 / d1) * k });
      } else sim.input(0, { type: 'move', x: 0, z: 0 });
      const p2 = s.players[1];
      const bx = s.mini.ball.x - p2.x;
      const bz = s.mini.ball.z - p2.z;
      const bd = Math.hypot(bx, bz) || 1;
      sim.input(1, { type: 'move', x: bx / bd, z: bz / bd });
    } else {
      sim.input(0, { type: 'move', x: 0, z: 0 });
      sim.input(1, { type: 'move', x: 0, z: 0 });
    }
    sim.tick(DT);
    events.push(...sim.events());
    if (byType(events, 'minigame-goal').length) scored = true;
  }
  assert.ok(scored, 'P2 应能射进左门');
  const g = byType(events, 'minigame-goal')[0];
  assert.deepEqual({ scorer: g.scorer, side: g.side, scores: g.scores }, { scorer: 1, side: 'left', scores: [0, 1] });

  // 第二球开始前：P2 退开，让时间耗尽（2.6s 总时长），保持 0:1
  for (let i = 0; i < 600; i += 1) {
    const s = sim.snapshot();
    if (s.phase !== 'minigame') break;
    if (s.mini && s.mini.phase === 'play') {
      for (const [slot, tx, tz] of [[0, -2.5, 2.2], [1, 2.5, 2.2]]) {
        const p = s.players[slot];
        const dx = tx - p.x;
        const dz = tz - p.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.3) {
          const k = Math.min(1, Math.max(0.35, d / 0.9));
          sim.input(slot, { type: 'move', x: (dx / d) * k, z: (dz / d) * k });
        } else sim.input(slot, { type: 'move', x: 0, z: 0 });
      }
    } else {
      sim.input(0, { type: 'move', x: 0, z: 0 });
      sim.input(1, { type: 'move', x: 0, z: 0 });
    }
    sim.tick(DT);
    events.push(...sim.events());
  }
  const s = getS(sim);
  assert.equal(s.phase, 'playing');
  assert.equal(s.mini, null);
  assert.equal(s.miniWinner, 1, 'P2 应 1:0 获胜');
  assert.equal(s.checkpoint, 1);
  const ends = byType(events, 'minigame-end');
  assert.equal(ends.length, 1);
  assert.deepEqual({ winner: ends[0].winner, reason: ends[0].reason, scores: ends[0].scores }, { winner: 1, reason: 'time', scores: [0, 1] });
  assert.equal(byType(events, 'minigame-goal').length, 1, '只应进一球（之后双方都退开）');
});

test('小游戏球场：球被挡在 arena 内（撞墙反弹，不飞出场地）', () => {
  // 球门放在 arena 外（永远进不了），让球在右墙反弹
  const sim = miniWorld({
    goals: { left: { x: -10, z: 0, r: 0.2 }, right: { x: 10, z: 0, r: 0.2 } },
    durationMs: 6000,
    introMs: 100,
    endHoldMs: 100,
  });
  settle(sim);
  assert.ok(enterMini(sim));
  for (let i = 0; i < 20 && getS(sim).mini?.phase === 'intro'; i += 1) sim.tick(DT);
  let sawRebound = false;
  let minX = 0;
  let maxX = 0;
  let minZ = 0;
  let maxZ = 0;
  for (let i = 0; i < 240; i += 1) {
    const s = sim.snapshot();
    if (s.phase !== 'minigame') break;
    if (s.mini && s.mini.phase === 'play') {
      const p1 = s.players[0];
      const bx = s.mini.ball.x - p1.x;
      const bz = s.mini.ball.z - p1.z;
      const bd = Math.hypot(bx, bz) || 1;
      sim.input(0, { type: 'move', x: bx / bd, z: bz / bd });
      const p2 = s.players[1];
      const dx = 0 - p2.x;
      const dz = 2.2 - p2.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.35) sim.input(1, { type: 'move', x: (dx / d) * 0.8, z: (dz / d) * 0.8 });
      else sim.input(1, { type: 'move', x: 0, z: 0 });
    } else {
      sim.input(0, { type: 'move', x: 0, z: 0 });
      sim.input(1, { type: 'move', x: 0, z: 0 });
    }
    sim.tick(DT);
    const t = sim.snapshot();
    if (t.mini) {
      minX = Math.min(minX, t.mini.ball.x);
      maxX = Math.max(maxX, t.mini.ball.x);
      minZ = Math.min(minZ, t.mini.ball.z);
      maxZ = Math.max(maxZ, t.mini.ball.z);
      if (t.mini.ball.vx < -1) sawRebound = true;
    }
  }
  const ballR = 0.85;
  assert.ok(maxX <= 6 - ballR + 0.02, `球不应飞出 +X 边界：${maxX}`);
  assert.ok(minX >= -6 + ballR - 0.02, `球不应飞出 -X 边界：${minX}`);
  assert.ok(maxZ <= 3 - ballR + 0.02, `球不应飞出 +Z 边界：${maxZ}`);
  assert.ok(minZ >= -3 + ballR - 0.02, `球不应飞出 -Z 边界：${minZ}`);
  assert.ok(sawRebound, '球撞右墙后应产生 -X 速度');
  assert.equal(byType(sim.events(), 'minigame-goal').length, 0, '球门在场地外时不应得分');
});

test('小游戏内暂停 + 重开本章：暂停冻结；重开回幕起点、小游戏重置并可再次触发', () => {
  const sim = miniWorld();
  settle(sim);
  ability(sim, 0);
  sim.tick(DT);
  ability(sim, 1);
  sim.tick(DT);
  assert.equal(getP(sim, 0).effect.prop, 'float');
  assert.ok(enterMini(sim));
  for (let i = 0; i < 40 && getS(sim).mini?.phase !== 'play'; i += 1) sim.tick(DT);
  assert.equal(getS(sim).mini.phase, 'play');
  runMs(sim, 200);

  // 暂停
  sim.events();
  sim.input(1, { type: 'pause-toggle' });
  let s = getS(sim);
  assert.equal(s.phase, 'paused');
  assert.equal(s.pausedBy, 1);
  assert.equal(s.mini.phase, 'play');
  let ev = sim.events();
  assert.deepEqual(typesOf(ev), ['pause']);
  assert.equal(ev[0].from, 'minigame');
  const frozen = JSON.stringify(s);
  runMs(sim, 600);
  assert.equal(JSON.stringify(getS(sim)), frozen, '小游戏暂停时应完全冻结');
  // 暂停中 move/ability 忽略
  sim.input(0, { type: 'move', x: 1, z: 0 });
  sim.input(1, { type: 'ability' });
  runMs(sim, 100);
  assert.equal(JSON.stringify(getS(sim)), frozen);
  assert.deepEqual(sim.events(), []);

  // 暂停中重开本章
  sim.input(0, { type: 'restart-act' });
  s = getS(sim);
  assert.equal(s.phase, 'playing');
  assert.equal(s.pausedBy, null);
  assert.equal(s.act, 0);
  assert.equal(s.mini, null);
  assert.equal(s.miniDone, false);
  assert.equal(s.miniWinner, null);
  assert.deepEqual(s.bag, []);
  assert.equal(s.selected, null);
  assert.equal(s.checkpoint, 0);
  assert.equal(s.players[0].effect, null);
  assert.equal(s.players[1].effect, null);
  assert.deepEqual(s.players.map((p) => [p.x, p.z]), [[0, -0.6], [0, 0.6]]);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['restart-act']);

  // 重开后可再次触发小游戏
  runMs(sim, 100);
  assert.ok(enterMini(sim), '重开本章后小游戏应可再次触发');
  assert.equal(getS(sim).phase, 'minigame');
  assert.equal(getS(sim).mini.phase, 'intro');
});

/* ========================================================================== *
 * 16. 终章（四星灯 → ending → complete）
 * ========================================================================== */
function lampWorld({ endingMs = 1000 } = {}) {
  const lamps = [
    ['lamp-float', 'float', 4.0, '浮力星灯'],
    ['lamp-bounce', 'bounce', 5.5, '弹力星灯'],
    ['lamp-slick', 'slick', 7.0, '滑力星灯'],
    ['lamp-magnet', 'magnet', 8.5, '磁力星灯'],
  ].map(([id, accepts, x, label]) => ({
    id, accepts, kind: 'star', x, y: 1.0, z: 0, w: 0.9, h: 0.9, d: 0.9,
    move: { x: 0, y: 0, z: 0 }, durationMs: 0, solid: false, visual: 'starLamp', label, finale: true,
  }));
  const act = soloAct({
    id: 'tower-test',
    no: 3,
    title: '星光钟楼',
    theme: 'tower',
    sources: [
      { id: 's-float', prop: 'float', x: 1.5, y: 1.2, z: -1.5, r: 2.4, label: '浮力星' },
      { id: 's-bounce', prop: 'bounce', x: 1.5, y: 1.2, z: 1.5, r: 2.4, label: '弹力星' },
      { id: 's-slick', prop: 'slick', x: -1.5, y: 1.2, z: -1.5, r: 2.4, label: '滑力星' },
      { id: 's-magnet', prop: 'magnet', x: -1.5, y: 1.2, z: 1.5, r: 2.4, label: '磁力星' },
    ],
    receivers: lamps,
  });
  return createSimulation({ mode: 'local', acts: [act], endingMs });
}

test('终章：四灯未满不触发；四灯全亮 → ending（玩家冻结、不可暂停）→ endingMs 后 complete；result 正确且幂等', () => {
  const sim = lampWorld({ endingMs: 1000 });
  settle(sim);
  // P1 借齐四性
  const borrowAt = (x, z) => {
    assert.ok(walkTo(sim, 0, x, z), `P1 走到 (${x},${z})`);
    sim.events();
    ability(sim, 0);
    sim.tick(DT);
    const ev = sim.events();
    assert.ok(ev.some((e) => e.type === 'borrow' || e.type === 'already-borrowed'), `应在 (${x},${z}) 借到物性`);
  };
  borrowAt(1.5, -1.5); // float
  borrowAt(1.5, 1.5); // bounce
  borrowAt(-1.5, -1.5); // slick
  borrowAt(-1.5, 1.5); // magnet
  let s = getS(sim);
  assert.deepEqual(s.bag, ['float', 'bounce', 'slick', 'magnet']);
  assert.equal(s.selected, 'magnet');
  assert.equal(s.ending, null);

  // P2 依次点灯：float → bounce → slick
  const light = (x, prop) => {
    assert.ok(walkTo(sim, 1, x, 0), `P2 走到星灯 ${prop}`);
    assert.ok(selectProp(sim, 1, prop), `选中 ${prop}`);
    sim.events();
    ability(sim, 1);
    sim.tick(DT);
    return sim.events();
  };
  let ev = light(4.0, 'float');
  assert.equal(byType(ev, 'apply').length, 1);
  assert.equal(byType(ev, 'apply')[0].targetId, 'lamp-float');
  ev = light(5.5, 'bounce');
  assert.equal(byType(ev, 'apply')[0].targetId, 'lamp-bounce');
  ev = light(7.0, 'slick');
  assert.equal(byType(ev, 'apply')[0].targetId, 'lamp-slick');
  s = getS(sim);
  assert.equal(s.phase, 'playing', '只有 3 灯亮不应进入终章');
  assert.equal(s.ending, null);
  assert.equal(s.receivers.filter((r) => r.active).length, 3);
  assert.equal(sim.result(), null);

  // 第四盏灯
  assert.ok(walkTo(sim, 1, 8.5, 0));
  assert.ok(selectProp(sim, 1, 'magnet'));
  sim.events();
  ability(sim, 1);
  sim.tick(DT);
  ev = sim.events();
  assert.ok(byType(ev, 'apply').some((e) => e.targetId === 'lamp-magnet'));
  assert.equal(byType(ev, 'ending-start').length, 1);
  s = getS(sim);
  assert.equal(s.phase, 'ending');
  assert.ok(s.ending);
  assert.equal(s.ending.stars.length, 4);
  assert.ok(s.ending.stars.every((st) => st.active));
  assert.deepEqual(new Set(s.ending.stars.map((st) => st.prop)), new Set(['float', 'bounce', 'slick', 'magnet']));
  assert.equal(s.ending.durationMs, 1000);
  assert.ok(s.ending.elapsedMs >= 0 && s.ending.elapsedMs < 30);
  assert.equal(sim.result(), null, 'ending 期间 result 应为 null（room 不会提前结束）');
  assert.equal(s.prompts[0], null);
  assert.equal(s.prompts[1], null);
  const endEv = byType(ev, 'ending-start')[0];
  assert.equal(endEv.stars.length, 4);
  assert.equal(endEv.durationMs, 1000);
  assert.deepEqual(s.bag, ['float', 'bounce', 'slick', 'magnet']);

  // ending 期间：玩家冻结、输入/暂停忽略
  const frozenPos = s.players.map((p) => [p.x, p.y, p.z]);
  sim.events();
  drive(sim, 0, 1, 0, 300);
  drive(sim, 1, 1, 0, 100);
  sim.input(0, { type: 'jump' });
  sim.input(0, { type: 'pause-toggle' });
  sim.input(1, { type: 'ability' });
  sim.input(0, { type: 'interact' });
  runMs(sim, 200);
  s = getS(sim);
  assert.equal(s.phase, 'ending', 'ending 期间不能暂停');
  assert.deepEqual(s.players.map((p) => [p.x, p.y, p.z]), frozenPos, 'ending 期间玩家冻结');
  const evEnd = sim.events();
  assert.equal(byType(evEnd, 'pause').length, 0);
  assert.equal(byType(evEnd, 'jump').length, 0);

  // 计时：到 1000ms 前仍是 ending，之后 complete
  let guard = 0;
  while (getS(sim).phase === 'ending' && guard < 120) {
    sim.tick(DT);
    guard += 1;
  }
  assert.equal(getS(sim).phase, 'complete');
  assert.equal(sim.getPhase(), 'complete');
  s = getS(sim);
  assert.equal(s.ending.elapsedMs, 1000);
  assert.equal(s.mini, null);
  const result = sim.result();
  assert.ok(result);
  assert.equal(result.winner, null);
  assert.equal(result.reason, 'chapter-complete');
  assert.deepEqual({ coop: result.stats.coop, title: result.stats.title, quit: result.stats.quit }, { coop: true, title: '星光重聚', quit: false });
  assert.equal(typeof result.stats.summary, 'string');
  assert.ok(result.stats.summary.length > 0);
  assert.equal(result.stats.timeMs, Math.round(s.t - 1000), 'timeMs 不应包含 ending 时长');
  assert.equal(result.stats.stars, 0);
  assert.equal(result.stats.starsTotal, 0);
  assert.equal(result.stats.miniWinner, null);
  assert.equal(result.stats.borrowed, 4);
  assert.ok(result.stats.notes.some((n) => n.startsWith('用时 ')));
  assert.ok(result.stats.notes.some((n) => n.includes('星屑 0/0')));
  assert.ok(result.stats.notes.some((n) => n.includes('借过的物性 4/4')));
  assert.ok(result.stats.notes.some((n) => n.includes('弹弹王')));

  // 幂等
  assert.equal(sim.result(), result);
  const frozen = JSON.stringify(s);
  runMs(sim, 300);
  assert.equal(JSON.stringify(getS(sim)), frozen, 'complete 后 tick 幂等');
  sim.input(0, { type: 'pause-toggle' });
  runMs(sim, 60);
  assert.equal(JSON.stringify(getS(sim)), frozen);
  assert.equal(sim.result(), result);
  assert.deepEqual(sim.events().filter((e) => e.type !== 'complete'), []);
});

/* ========================================================================== *
 * 17. 洪泛 / fuzz 安全
 * ========================================================================== */
test('洪泛：单 tick 2000 次 ability / pause-toggle / move 只生效一次或取最后值；事件不失控', () => {
  const sim = soloSim({ sources: [source('balloon', 'float', 0.5, 1.2, 0)] });
  settle(sim);
  sim.events();

  // 2000 次 ability（同 tick）→ 只借一次
  for (let i = 0; i < 2000; i += 1) sim.input(0, { type: 'ability' });
  sim.tick(DT);
  let ev = sim.events();
  assert.equal(byType(ev, 'borrow').length, 1);
  assert.equal(ev.length, 1, `事件不应洪泛：${ev.length}`);
  assert.deepEqual(getS(sim).bag, ['float']);

  // 下一 tick 再来 2000 次 → 只 already-borrowed 一次
  for (let i = 0; i < 2000; i += 1) sim.input(0, { type: 'ability' });
  for (let i = 0; i < 2000; i += 1) sim.input(1, { type: 'ability' });
  sim.tick(DT);
  ev = sim.events();
  assert.equal(byType(ev, 'already-borrowed').length, 1);
  assert.equal(byType(ev, 'apply').length, 1, 'P2 只应赋予一次');
  assert.ok(ev.length <= 6, `事件数应有限：${ev.length}`);
  assert.equal(getS(sim).players[0].effect.prop, 'float');

  // pause-toggle 洪泛：两人同 tick 只切一次
  sim.events();
  for (let i = 0; i < 1000; i += 1) sim.input(0, { type: 'pause-toggle' });
  for (let i = 0; i < 1000; i += 1) sim.input(1, { type: 'pause-toggle' });
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['pause']);
  assert.equal(ev[0].by, 0);
  assert.equal(getS(sim).phase, 'paused');
  assert.equal(getS(sim).pausedBy, 0);
  // 暂停时 500 次 resume：只恢复一次
  sim.events();
  for (let i = 0; i < 500; i += 1) sim.input(0, { type: 'resume' });
  sim.tick(DT);
  ev = sim.events();
  assert.deepEqual(typesOf(ev), ['resume']);
  assert.equal(getS(sim).phase, 'playing');
  // 下一 tick 再发 500 次 quit：非暂停 → 忽略
  for (let i = 0; i < 500; i += 1) sim.input(0, { type: 'quit' });
  sim.tick(DT);
  assert.deepEqual(sim.events(), []);
  assert.equal(getS(sim).phase, 'playing');
  assert.equal(sim.result(), null);

  // move 洪泛：最后一条生效
  for (let i = 0; i < 3000; i += 1) {
    sim.input(0, { type: 'move', x: i % 2 === 0 ? 1 : -1, z: 0 });
  }
  sim.input(0, { type: 'move', x: 0, z: 1 });
  const z0 = getP(sim, 0).z;
  runMs(sim, 400);
  const p = getP(sim, 0);
  assert.ok(p.z > z0 + 0.8, `最后一条 move(+Z) 应生效：z ${z0} → ${p.z}`);
  assert.ok(Math.abs(p.vx) < 0.01, `不应残留 ±X 速度：vx=${p.vx}`);
  assert.ok(Math.hypot(p.vx, p.vz) <= TUNING.MOVE_SPEED + 0.01);
});

function assertFiniteDeep(obj, path = '$') {
  if (typeof obj === 'number') {
    assert.ok(Number.isFinite(obj), `${path} 应为有限数，实际 ${obj}`);
    return;
  }
  if (obj === null || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => assertFiniteDeep(v, `${path}[${i}]`));
    return;
  }
  for (const k of Object.keys(obj)) assertFiniteDeep(obj[k], `${path}.${k}`);
}

test('fuzz：5000 步随机坏输入+不同 dt（含暂停/重开/小游戏/坏值）不抛错、快照始终有限且 ≤12KB', () => {
  const sim = makeSim();
  let seed = 20261225;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const types = ['move', 'jump', 'jump-release', 'ability', 'cycle', 'interact', 'pause-toggle', 'resume', 'restart-act', 'bogus', '', null];
  const dts = [1000 / 60, 50, 33.333, 25, 16.667, 10, 1];
  let eventsTotal = 0;
  for (let i = 0; i < 5000; i += 1) {
    const slot = rnd() < 0.05 ? [2, -1, '0', null, NaN][Math.floor(rnd() * 5)] : Math.floor(rnd() * 2);
    const type = types[Math.floor(rnd() * types.length)];
    const payload = { type };
    if (type === 'move') {
      payload.x = (rnd() * 4 - 2) * (rnd() < 0.08 ? 1e6 : 1);
      payload.z = (rnd() * 4 - 2) * (rnd() < 0.08 ? 1e6 : 1);
      if (rnd() < 0.04) payload.x = NaN;
      if (rnd() < 0.03) payload.z = Infinity;
    }
    if (rnd() < 0.1) payload.self = rnd() < 0.5;
    if (rnd() < 0.02) payload.extra = { huge: 'x'.repeat(500) };
    sim.input(slot, rnd() < 0.03 ? null : payload);
    if (rnd() < 0.9) sim.tick(dts[Math.floor(rnd() * dts.length)]);
    if (i % 50 === 49) {
      const s = sim.snapshot();
      assertFiniteDeep(s);
      assert.ok(Buffer.byteLength(JSON.stringify(s), 'utf8') <= 12000, `snapshot 超 12KB @${i}`);
      assert.ok(['playing', 'paused', 'minigame', 'ending', 'complete'].includes(s.phase));
      for (const p of s.players) {
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
      }
      eventsTotal += sim.events().length;
    }
  }
  const s = sim.snapshot();
  assertFiniteDeep(s);
  eventsTotal += sim.events().length;
  assert.ok(eventsTotal > 0, '随机输入应产生一些事件');
  assert.ok(s.players.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)));
  // 最终快照 JSON 可往返
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  // result 要么 null 要么合法
  const r = sim.result();
  if (s.phase === 'complete') {
    assert.ok(r && (r.reason === 'chapter-complete' || r.reason === 'quit'));
  } else {
    assert.equal(r, null);
  }
});
