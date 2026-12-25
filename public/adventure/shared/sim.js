// 《万物皆可借》BORROWED WONDERS — 共享权威模拟（纯 ESM、无 DOM/Node API、确定、固定步长）
// 浏览器本地同屏与 Node 服务端 LAN 模式复用同一份代码。
//
// 坐标约定（详见 docs/adventure/SIM.md）：
//   - 玩家 (x,y,z) = 脚底中心；碰撞盒 [x±0.34] × [y, y+1.15] × [z±0.34]
//   - 平台/接收器 = 盒子中心 (x,y,z) + w/h/d，顶面 = y + h/2
//   - 检查点/出生点 y = 脚底；源/星屑/门/锚点 y = 世界点中心
//   - +X 为大致前进方向；yaw 约定 forward = (cos(yaw), 0, sin(yaw))
//
// 关卡数据默认从 ./levels.js 动态读取（level-dev 拥有）；也可通过 options.acts / options.minigame
// 注入 fixture（测试用）。levels.js 暂不存在时不会导致 import 失败，只会在 createSimulation 抛错。
import {
  PROPS,
  PROP_KEYS,
  EFFECTS,
  EFFECT_DURATION_MS,
  isProp,
  propName,
} from './properties.js';

export const SIM_VERSION = 1;

/* ========================================================================== *
 * 可调数值（测试与 level-dev 均以此为准；改动请同步 docs/adventure/SIM.md）
 * ========================================================================== */
export const TUNING = Object.freeze({
  // ---- 移动 / 重力（brief §2.2 基础值）----
  GRAVITY: -24, // m/s²
  JUMP_V: 8.4, // 起跳初速 m/s（单跳高度 ≈ 1.47m）
  MOVE_SPEED: 5.4, // m/s
  GROUND_ACCEL: 38, // 地面加速度 m/s²
  FRICTION: 30, // 地面摩擦减速度 m/s²
  AIR_ACCEL: 26, // 空中加速度 m/s²
  AIR_DRAG: 3, // 空中无输入时的减速度 m/s²
  MAX_FALL_SPEED: 34, // 最大下落速度 m/s
  PLAYER_RADIUS: 0.34,
  PLAYER_HEIGHT: 1.15,
  BODY_CENTER: 0.575, // 身体中心 = 脚底 + 0.575（用于距离判定）
  COYOTE_MS: 100, // 土狼时间
  JUMP_BUFFER_MS: 120, // 跳跃缓冲
  JUMP_CUT: 0.45, // 松开跳跃时 vy 截断为 45%
  // ---- 输入 / 交互范围 ----
  MOVE_STALE_MS: 250, // 超过此时长没收到 move 输入视为 0
  BORROW_RANGE: 2.6, // P1 借取源（身体中心到源中心 3D 距离）
  RECEIVER_RANGE: 3.2, // P2 赋予接收器（身体中心到接收器 AABB 最短距离）
  TEAMMATE_RANGE: 3.4, // P2 赋予队友（身体中心之间 3D 距离）
  // ---- 重生 / 检查点 / 收集 / 门 ----
  RESPAWN_MS: 400,
  CONTROL_LOCK_MS: 500, // 换幕后的短暂不可控
  KILL_MARGIN: 3, // x/z 超出 bounds 的余量
  CHECKPOINT_Y: 2.5, // 检查点竖直容差（|脚底 y - cp.y|）
  DOOR_Y: 2.5, // 门竖直容差
  COLLECT_PAD: 0.3, // 星屑额外吸附半径
  // ---- 小游戏 ----
  MINI_JUMP_MULT: 1.3, // 弹力靴：起跳 ×1.3
  BOUNCE_PAD_V: 13.6, // 激活的弹跳板把踩上去的人弹到 13.6 m/s
  BALL_PLAYER_RADIUS: 0.42,
  BALL_FRICTION: 2.2, // m/s²
  BALL_WALL_REST: 0.72,
  BALL_MAX_SPEED: 16,
  BALL_MIN_SPEED_ON_HIT: 3.8,
  BALL_KICK_BASE: 2.2,
  BALL_KICK_GAIN: 1.15,
  BALL_MIN_SEP: 1.2,
  // ---- 终章 ----
  ENDING_MS: 3600,
  // ---- 事件 / 安全 ----
  MAX_EVENTS_BACKLOG: 1024,
  MAX_SUBSTEP_MS: 8,
});

const EPS = 1e-6;

/* ========================================================================== *
 * 小工具
 * ========================================================================== */
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const int = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : d);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const str = (v, d = '') => (typeof v === 'string' && v ? v : d);
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const hypot = (x, z) => Math.sqrt(x * x + z * z);
const approach = (cur, target, maxDelta) => {
  const d = target - cur;
  if (d > maxDelta) return cur + maxDelta;
  if (d < -maxDelta) return cur - maxDelta;
  return target;
};
const easeInOut = (p) => p * p * (3 - 2 * p);

/** 把数组里的字符串 id 去重并保留顺序 / 生成安全 id 集合 */
const uniqueIds = (list) => {
  const seen = new Set();
  const out = [];
  for (const id of list) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
};

/* ========================================================================== *
 * levels.js 动态默认数据（浏览器/Node 通用；不存在时静默降级，测试可注入 fixture）
 * ========================================================================== */
let DEFAULT_LEVELS = null;
try {
  const mod = await import('./levels.js');
  const root = mod?.default && typeof mod.default === 'object' ? { ...mod.default, ...mod } : mod;
  DEFAULT_LEVELS = {
    acts: root?.ACTS ?? (Array.isArray(root) ? root : null),
    minigame: root?.MINIGAME ?? null,
  };
} catch {
  DEFAULT_LEVELS = null;
}

/** 当前进程/browser 是否加载到了真实 levels.js */
export function hasDefaultLevels() {
  return Boolean(DEFAULT_LEVELS && Array.isArray(DEFAULT_LEVELS.acts) && DEFAULT_LEVELS.acts.length);
}

/* ========================================================================== *
 * 关卡数据规范化（容错：坏字段回退默认值，不抛错）
 * ========================================================================== */
function normPoint(src, fallback) {
  const fb = fallback || { x: 0, y: 0, z: 0 };
  if (!isObj(src)) return { x: fb.x, y: fb.y, z: fb.z };
  return { x: num(src.x, fb.x), y: num(src.y, fb.y), z: num(src.z, fb.z) };
}

function normPlatform(src, i) {
  if (!isObj(src)) return null;
  const w = Math.abs(num(src.w, 0));
  const h = Math.abs(num(src.h, 0));
  const d = Math.abs(num(src.d, 0));
  if (!(w > 0 && h > 0 && d > 0)) return null;
  return {
    id: str(src.id, `platform-${i}`),
    x: num(src.x, 0),
    y: num(src.y, 0),
    z: num(src.z, 0),
    w,
    h,
    d,
    style: str(src.style, 'floor'),
    kind: str(src.kind, ''),
  };
}

function normSource(src, i) {
  if (!isObj(src) || !isProp(src.prop)) return null;
  return {
    id: str(src.id, `source-${i}`),
    prop: src.prop,
    x: num(src.x, 0),
    y: num(src.y, 0),
    z: num(src.z, 0),
    r: Math.max(0, num(src.r, 2.4)),
    visual: str(src.visual, 'orb'),
    label: str(src.label, propName(src.prop)),
  };
}

function normReceiver(src, i) {
  if (!isObj(src) || !isProp(src.accepts)) return null;
  const kindRaw = str(src.kind, 'rise');
  const kind = ['rise', 'slide', 'magnet', 'bouncePad', 'star'].includes(kindRaw) ? kindRaw : 'rise';
  const w = Math.abs(num(src.w, kind === 'star' ? 0.9 : 2));
  const h = Math.abs(num(src.h, kind === 'star' ? 0.9 : 0.5));
  const d = Math.abs(num(src.d, kind === 'star' ? 0.9 : 2));
  const move = isObj(src.move) ? src.move : {};
  return {
    id: str(src.id, `receiver-${i}`),
    accepts: src.accepts,
    kind,
    x: num(src.x, 0),
    y: num(src.y, 0),
    z: num(src.z, 0),
    w: w > 0 ? w : 1,
    h: h > 0 ? h : 0.5,
    d: d > 0 ? d : 1,
    move: { x: num(move.x, 0), y: num(move.y, 0), z: num(move.z, 0) },
    durationMs: clamp(num(src.durationMs, 800), 0, 10000),
    solid: src.solid === undefined ? kind !== 'star' : Boolean(src.solid),
    visual: str(src.visual, ''),
    label: str(src.label, propName(src.accepts)),
    finale: src.finale === true,
  };
}

function normDoor(src, i) {
  if (!isObj(src)) return null;
  const toAct = int(src.toAct, -1);
  return {
    id: str(src.id, `door-${i}`),
    x: num(src.x, 0),
    y: num(src.y, 0),
    z: num(src.z, 0),
    r: clamp(num(src.r, 2.8), 0.3, 20),
    toAct,
    label: str(src.label, '前往下一幕'),
  };
}

function normCheckpoint(src, i) {
  if (!isObj(src)) return null;
  const x = num(src.x, 0);
  const y = num(src.y, 0);
  const z = num(src.z, 0);
  const hasSpawn0 = isObj(src.spawn0);
  const hasSpawn1 = isObj(src.spawn1);
  return {
    id: str(src.id, `checkpoint-${i}`),
    x,
    y,
    z,
    r: clamp(num(src.r, 2.2), 0.2, 20),
    spawn0: hasSpawn0 ? normPoint(src.spawn0, { x, y, z: z - 0.55 }) : null,
    spawn1: hasSpawn1 ? normPoint(src.spawn1, { x, y, z: z + 0.55 }) : null,
  };
}

function normCollectible(src, i) {
  if (!isObj(src)) return null;
  return {
    id: str(src.id, `star-${i}`),
    x: num(src.x, 0),
    y: num(src.y, 0),
    z: num(src.z, 0),
    r: clamp(num(src.r, 1.0), 0.2, 10),
  };
}

function normAnchor(src, i) {
  if (!isObj(src)) return null;
  return {
    id: str(src.id, `anchor-${i}`),
    x: num(src.x, 0),
    y: num(src.y, 0),
    z: num(src.z, 0),
    r: Math.max(0, num(src.r, 8)),
  };
}

function normGoal(src) {
  if (!isObj(src)) return null;
  if (typeof src.r === 'number' && Number.isFinite(src.r) && typeof src.x === 'number' && typeof src.z === 'number') {
    return { shape: 'circle', x: num(src.x), z: num(src.z), r: Math.max(0.2, src.r) };
  }
  const xMin = num(src.xMin, NaN);
  const xMax = num(src.xMax, NaN);
  const zMin = num(src.zMin, NaN);
  const zMax = num(src.zMax, NaN);
  if ([xMin, xMax, zMin, zMax].every(Number.isFinite)) {
    return { shape: 'rect', xMin: Math.min(xMin, xMax), xMax: Math.max(xMin, xMax), zMin: Math.min(zMin, zMax), zMax: Math.max(zMin, zMax) };
  }
  if (typeof src.x === 'number' && typeof src.z === 'number') {
    return { shape: 'circle', x: num(src.x), z: num(src.z), r: Math.max(0.2, num(src.r, 1.5)) };
  }
  return null;
}

function normMinigame(src, act, actIndex) {
  if (!isObj(src)) return null;
  const trig = isObj(src.trigger) ? src.trigger : null;
  if (!trig || typeof (trig.x ?? trig.z) !== 'number') {
    // 没有 trigger 无法开始；视为无小游戏
    return null;
  }
  const tx = num(trig.x, 0);
  const tz = num(trig.z, 0);
  const trigger = { x: tx, y: num(trig.y, 1.5), z: tz, r: clamp(num(trig.r, 2.2), 0.2, 20) };
  const arenaRaw = isObj(src.arena) ? src.arena : {};
  let xMin;
  let xMax;
  let zMin;
  let zMax;
  if (['xMin', 'xMax', 'zMin', 'zMax'].some((k) => typeof arenaRaw[k] === 'number')) {
    // 规范写法：矩形范围 {xMin,xMax,zMin,zMax}
    xMin = num(arenaRaw.xMin, tx - 10);
    xMax = num(arenaRaw.xMax, tx + 10);
    zMin = num(arenaRaw.zMin, tz - 6);
    zMax = num(arenaRaw.zMax, tz + 6);
  } else if (typeof arenaRaw.cx === 'number' && typeof arenaRaw.cz === 'number' && typeof arenaRaw.r === 'number') {
    // 兼容写法：圆形范围 {cx,cz,r} → 外接正方形
    xMin = arenaRaw.cx - arenaRaw.r;
    xMax = arenaRaw.cx + arenaRaw.r;
    zMin = arenaRaw.cz - arenaRaw.r;
    zMax = arenaRaw.cz + arenaRaw.r;
  } else {
    xMin = tx - 10;
    xMax = tx + 10;
    zMin = tz - 6;
    zMax = tz + 6;
  }
  if (xMax < xMin) [xMin, xMax] = [xMax, xMin];
  if (zMax < zMin) [zMin, zMax] = [zMax, zMin];
  if (xMax - xMin < 4) xMax = xMin + 4;
  if (zMax - zMin < 4) zMax = zMin + 4;
  const arena = { xMin, xMax, zMin, zMax };
  const midZ = (zMin + zMax) / 2;
  const midX = (xMin + xMax) / 2;
  // 规范写法：goals:{left:{x,z,r}, right:{x,z,r}}；兼容写法：gates:[{slot:0,...},{slot:1,...}]
  // gates slot 0 = 左门（P1 守的门，P2 得分）；slot 1 = 右门（P2 守的门，P1 得分）
  let goalsRaw = isObj(src.goals) ? src.goals : {};
  if (!isObj(goalsRaw.left) && !isObj(goalsRaw.right) && Array.isArray(src.gates)) {
    const gl = src.gates.find((g) => isObj(g) && (g.slot === 0 || g.side === 'left')) || null;
    const gr = src.gates.find((g) => isObj(g) && (g.slot === 1 || g.side === 'right')) || null;
    goalsRaw = { left: gl, right: gr };
  }
  const goals = {
    left: normGoal(goalsRaw.left) || { shape: 'circle', x: xMin + 1.3, z: midZ, r: 1.5 },
    right: normGoal(goalsRaw.right) || { shape: 'circle', x: xMax - 1.3, z: midZ, r: 1.5 },
  };
  const spawnY = num(trigger.y, act.spawns?.[0]?.y ?? 1.5);
  const spawnsRaw = Array.isArray(src.spawns) ? src.spawns : [];
  const spawns = [0, 1].map((slot) => normPoint(spawnsRaw[slot], {
    x: slot === 0 ? xMin + 2.6 : xMax - 2.6,
    y: spawnY,
    z: midZ,
  }));
  const postRaw = Array.isArray(src.postSpawns) ? src.postSpawns : [];
  const postSpawns = [0, 1].map((slot) => normPoint(postRaw[slot], {
    x: slot === 0 ? tx + 2.2 : tx + 2.2,
    y: spawnY,
    z: tz + (slot === 0 ? -0.9 : 0.9),
  }));
  const ballStart = isObj(src.ballStart) ? { x: num(src.ballStart.x, midX), z: num(src.ballStart.z, midZ) } : { x: midX, z: midZ };
  const cpRaw = src.postCheckpoint ?? src.checkpoint;
  return {
    act: clamp(int(src.act, 1), 0, 99),
    trigger,
    arena,
    goals,
    spawns,
    postSpawns,
    postCheckpoint: Number.isInteger(cpRaw) ? cpRaw : null,
    winScore: clamp(int(src.winScore ?? src.scoreToWin, 2), 1, 9),
    durationMs: clamp(num(src.durationMs, 50000), 500, 600000),
    introMs: clamp(num(src.introMs, 3000), 0, 10000),
    goalPauseMs: clamp(num(src.goalPauseMs, 1000), 0, 5000),
    endHoldMs: clamp(num(src.endHoldMs ?? src.resultMs, 3000), 0, 10000),
    ballRadius: clamp(num(src.ballRadius, 0.85), 0.2, 3),
    ballStart,
    label: str(src.label, '星光弹弹球'),
    _actIndex: actIndex,
  };
}

function normAct(src, index) {
  const a = isObj(src) ? src : {};
  let xMin = num(a.bounds?.xMin, -10);
  let xMax = num(a.bounds?.xMax, 40);
  let zMin = num(a.bounds?.zMin, -10);
  let zMax = num(a.bounds?.zMax, 10);
  if (xMax <= xMin) xMax = xMin + 40;
  if (zMax <= zMin) zMax = zMin + 20;
  const bounds = { xMin, xMax, zMin, zMax, killY: num(a.bounds?.killY, -8) };

  const platforms = (Array.isArray(a.platforms) ? a.platforms : []).map(normPlatform).filter(Boolean);
  const sources = (Array.isArray(a.sources) ? a.sources : []).map(normSource).filter(Boolean);
  const receivers = (Array.isArray(a.receivers) ? a.receivers : []).map(normReceiver).filter(Boolean);
  const doors = (Array.isArray(a.doors) ? a.doors : []).map(normDoor).filter((d) => d && d.toAct >= 0);
  const checkpoints = (Array.isArray(a.checkpoints) ? a.checkpoints : []).map(normCheckpoint).filter(Boolean);
  const collectibles = (Array.isArray(a.collectibles) ? a.collectibles : []).map(normCollectible).filter(Boolean);
  const anchors = (Array.isArray(a.anchors) ? a.anchors : []).map(normAnchor).filter(Boolean);

  const fallbackSpawn = (slot) => {
    const cp = checkpoints[0];
    if (cp) return cp[`spawn${slot}`] || { x: cp.x, y: cp.y, z: cp.z + (slot === 0 ? -0.55 : 0.55) };
    return { x: xMin + 2, y: 2, z: slot === 0 ? -0.55 : 0.55 };
  };
  const spawnsRaw = Array.isArray(a.spawns) ? a.spawns : [];
  const spawns = [0, 1].map((slot) => normPoint(spawnsRaw[slot], fallbackSpawn(slot)));

  return {
    id: str(a.id, `act-${index + 1}`),
    no: int(a.no, index + 1),
    title: str(a.title, `第 ${index + 1} 幕`),
    en: str(a.en, ''),
    theme: str(a.theme, 'shop'),
    bounds,
    spawns,
    checkpoints,
    platforms,
    sources,
    receivers,
    doors,
    collectibles,
    anchors,
    minigameRaw: a.minigame ?? null,
    hints: Array.isArray(a.hints) ? a.hints.slice(0, 32) : [],
  };
}

/* ========================================================================== *
 * 结果对象（冻结，幂等）
 * ========================================================================== */
function deepFreeze(o) {
  if (o && typeof o === 'object') {
    for (const k of Object.keys(o)) deepFreeze(o[k]);
    if (!Object.isFrozen(o)) Object.freeze(o);
  }
  return o;
}

const QUIT_RESULT = deepFreeze({
  winner: null,
  reason: 'quit',
  stats: {
    coop: true,
    title: '先回借物铺歇一会儿',
    summary: '今晚先到这里。星光风车还在等你们回来，借物铺的灯也留着。',
    notes: [],
    quit: true,
  },
});

function fmtTime(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/* ========================================================================== *
 * createSimulation
 * ========================================================================== */
export function createSimulation(options = {}) {
  const opts = isObj(options) ? options : {};
  const mode = opts.mode === 'local' ? 'local' : 'lan';

  // ---- 关卡数据 ----
  const rawActs = Array.isArray(opts.acts)
    ? opts.acts
    : Array.isArray(opts.levels?.ACTS)
      ? opts.levels.ACTS
      : Array.isArray(opts.levels)
        ? opts.levels
        : DEFAULT_LEVELS?.acts;
  if (!Array.isArray(rawActs) || rawActs.length === 0) {
    throw new Error('borrowed-wonders: 没有关卡数据（shared/levels.js 未就绪且未传入 options.acts）');
  }
  const acts = rawActs.map(normAct);
  if (!acts.length) throw new Error('borrowed-wonders: 关卡数据无效');

  const rawGlobalMini = opts.minigame ?? opts.levels?.MINIGAME ?? DEFAULT_LEVELS?.minigame ?? null;
  const actMini = acts.map((a, i) => {
    let src = a.minigameRaw;
    if (!isObj(src)) {
      if (isObj(rawGlobalMini) && clamp(int(rawGlobalMini.act, 1), 0, 99) === i) src = rawGlobalMini;
    }
    return normMinigame(src, a, i);
  });
  // 防止数据里 act 指向越界：小游戏只挂在它实际挂载的幕
  for (let i = 0; i < actMini.length; i += 1) {
    if (actMini[i] && actMini[i].act !== i) actMini[i].act = i;
  }

  const starsTotal = acts.reduce((sum, a) => sum + a.collectibles.length, 0);
  const endingMs = clamp(num(opts.endingMs, TUNING.ENDING_MS), 500, 10000);

  // ---- 玩家 ----
  const givenPlayers = Array.isArray(opts.players) ? opts.players : [];
  const defNames = ['小取', '小予'];
  const makePlayer = (slot) => {
    const src = givenPlayers.find((p) => p && p.slot === slot);
    const customName = typeof src?.name === 'string' ? src.name.trim().slice(0, 16) : '';
    return {
      slot,
      name: customName || defNames[slot],
      x: 0, y: 2, z: slot * 1.4,
      vx: 0, vy: 0, vz: 0,
      yaw: 0,
      onGround: false,
      effect: null, // {prop, remainingMs}
      respawning: false,
      respawnMs: 0,
      controlLockMs: 0,
      jumpHeld: false,
      jumpBufferMs: 0,
      coyoteMs: 0,
      moveX: 0, moveZ: 0, moveAt: -1e9,
    };
  };
  const players = [makePlayer(0), makePlayer(1)];

  // ---- 运行时状态 ----
  let phase = 'playing';
  let pausedBy = null;
  let pausedFrom = null;
  let actIdx = 0;
  let teamCheckpoint = 0;
  let receivers = [];
  let doorStates = [];
  let mini = null;
  let miniDone = false;
  let miniWinner = null;
  let bag = [];
  let selected = null;
  let collectedList = [];
  let collectedSet = new Set();
  let borrowedSet = new Set();
  let ending = { started: false, elapsedMs: 0, stars: [] };
  let timeMs = 0;
  let playMs = 0;
  let tickNo = 0;
  let lastPauseToggleTick = -1;
  let resultObj = null;
  let events = [];

  // 每个 tick 每种边沿输入每 slot 只接受一次，避免洪泛
  const edgeTicks = [new Map(), new Map()];

  /* ------------------------------ 基础 getter ------------------------------ */
  const curAct = () => acts[actIdx];
  const getPhase = () => phase;
  const getAct = () => actIdx;

  function stopPlayer(p) {
    p.vx = 0;
    p.vy = 0;
    p.vz = 0;
    p.onGround = false;
    p.jumpHeld = false;
    p.jumpBufferMs = 0;
    p.coyoteMs = 0;
    p.respawning = false;
    p.respawnMs = 0;
    p.moveX = 0;
    p.moveZ = 0;
    p.moveAt = -1e9;
  }

  function setPlayerAt(p, pos) {
    stopPlayer(p);
    p.x = pos.x;
    p.y = pos.y;
    p.z = pos.z;
  }

  function makeReceiverRuntime(def) {
    return {
      def,
      active: false,
      progress: 0,
      x: def.x,
      y: def.y,
      z: def.z,
      moving: false,
    };
  }

  function loadActRuntime(index) {
    const a = acts[index];
    receivers = a.receivers.map(makeReceiverRuntime);
    doorStates = a.doors.map(() => ({ inside: [false, false], pressed: [false, false] }));
    teamCheckpoint = 0;
    mini = null;
    miniDone = false;
  }

  function defaultSpawn(index, slot) {
    const a = acts[index];
    return a.spawns[slot] || a.spawns[0] || { x: 0, y: 2, z: slot * 1.4 };
  }

  function checkpointSpawn(index, slot) {
    const a = acts[index];
    if (!a.checkpoints.length) return defaultSpawn(index, slot);
    const cp = a.checkpoints[clamp(teamCheckpoint, 0, a.checkpoints.length - 1)];
    return cp[`spawn${slot}`] || { x: cp.x, y: cp.y, z: cp.z + (slot === 0 ? -0.55 : 0.55) };
  }

  /* ------------------------------ 事件 ------------------------------ */
  function emit(evt) {
    const out = { ...evt, t: Math.round(timeMs) };
    events.push(out);
    if (events.length > TUNING.MAX_EVENTS_BACKLOG) {
      events.splice(0, events.length - TUNING.MAX_EVENTS_BACKLOG);
    }
  }

  function eventsOut() {
    const out = events;
    events = [];
    return out;
  }

  /* ------------------------------ 距离判定 ------------------------------ */
  const bodyY = (p) => p.y + TUNING.BODY_CENTER;

  function distBodyToPoint(p, pt) {
    const dx = p.x - pt.x;
    const dy = bodyY(p) - pt.y;
    const dz = p.z - pt.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  function distBodyToBox(p, b) {
    const px = clamp(p.x, b.minX, b.maxX);
    const py = clamp(bodyY(p), b.minY, b.maxY);
    const pz = clamp(p.z, b.minZ, b.maxZ);
    const dx = p.x - px;
    const dy = bodyY(p) - py;
    const dz = p.z - pz;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  function receiverBox(r) {
    return {
      minX: r.x - r.def.w / 2,
      maxX: r.x + r.def.w / 2,
      minY: r.y - r.def.h / 2,
      maxY: r.y + r.def.h / 2,
      minZ: r.z - r.def.d / 2,
      maxZ: r.z + r.def.d / 2,
    };
  }

  /* ========================================================================== *
   * 物性能力：目标选择（prompt 与实际执行共用同一套判定）
   * ========================================================================== */
  function pickBorrowSource(p) {
    const a = curAct();
    let best = null;
    let bestD = Infinity;
    for (const src of a.sources) {
      if (distBodyToPoint(p, src) <= TUNING.BORROW_RANGE && distBodyToPoint(p, src) < bestD) {
        bestD = distBodyToPoint(p, src);
        best = src;
      }
    }
    return best;
  }

  /** P1 的上下文动作：借源（优先）→ 收回队友效果 → 收回自己效果 */
  function pickP1Action(p) {
    const src = pickBorrowSource(p);
    if (src) return { kind: 'borrow', source: src, owned: bag.includes(src.prop) };
    const other = players[1 - p.slot];
    if (other.effect && distBodyToPoint(p, other) <= TUNING.BORROW_RANGE) {
      return { kind: 'clear', targetSlot: other.slot, prop: other.effect.prop, who: 'teammate' };
    }
    if (p.effect) return { kind: 'clear', targetSlot: p.slot, prop: p.effect.prop, who: 'self' };
    return null;
  }

  /**
   * P2 的上下文动作：
   *   1) 3.2m 内有接收器：能匹配且未激活 → 赋予最近者；否则若最近接收器已激活/物性不匹配 → 阻断（fizzle）
   *   2) 否则队友 3.4m 内 → 给队友
   *   3) 否则给自己
   */
  function pickP2Action(p, prop) {
    if (!prop || !bag.includes(prop)) return { kind: 'empty' };
    const a = curAct();
    let match = null;
    let matchD = Infinity;
    let blocker = null;
    let blockerD = Infinity;
    for (const r of receivers) {
      const d = distBodyToBox(p, receiverBox(r));
      if (d > TUNING.RECEIVER_RANGE) continue;
      if (!r.active && r.def.accepts === prop) {
        if (d < matchD) {
          matchD = d;
          match = r;
        }
      } else if (d < blockerD) {
        blockerD = d;
        blocker = r;
      }
    }
    if (match) return { kind: 'apply', target: 'receiver', receiver: match };
    if (blocker) {
      return {
        kind: 'blocked',
        receiver: blocker,
        reason: blocker.active ? 'already-active' : 'wrong-prop',
      };
    }
    const other = players[1 - p.slot];
    if (distBodyToPoint(p, other) <= TUNING.TEAMMATE_RANGE) {
      return { kind: 'apply', target: 'player', targetSlot: other.slot, who: 'teammate' };
    }
    return { kind: 'apply', target: 'player', targetSlot: p.slot, who: 'self' };
  }

  /* ========================================================================== *
   * 物性能力：执行
   * ========================================================================== */
  function applyReceiver(r, prop, forced) {
    const def = r.def;
    const wasActive = r.active;
    if (wasActive) return false;
    r.active = true;
    if (def.durationMs <= 0 || (def.move.x === 0 && def.move.y === 0 && def.move.z === 0)) {
      r.progress = 1;
      r.x = def.x + def.move.x;
      r.y = def.y + def.move.y;
      r.z = def.z + def.move.z;
      r.moving = false;
    } else {
      r.progress = 0;
      r.moving = true;
    }
    emit({
      type: 'apply',
      slot: 1,
      prop,
      target: 'receiver',
      targetId: def.id,
      kind: def.kind,
      label: def.label,
      forced: forced === true,
      selected: prop,
    });
    return true;
  }

  function applyPlayerEffect(target, prop, who, forced) {
    const mod = EFFECTS[prop];
    target.effect = { prop, remainingMs: mod ? mod.durationMs : EFFECT_DURATION_MS };
    emit({
      type: 'apply',
      slot: 1,
      prop,
      target: 'player',
      targetSlot: target.slot,
      who,
      forced: forced === true,
      selected: selected,
    });
  }

  function doP1Ability(p) {
    const actn = pickP1Action(p);
    if (!actn) {
      emit({ type: 'fizzle', slot: 0, reason: 'nothing' });
      return;
    }
    if (actn.kind === 'borrow') {
      const src = actn.source;
      const had = bag.includes(src.prop);
      if (!had) {
        if (!isProp(src.prop)) return; // 安全兜底
        bag.push(src.prop);
      }
      selected = src.prop; // 默认选中最新借到的物性（已拥有时也切过去）
      borrowedSet.add(src.prop);
      if (had) {
        emit({ type: 'already-borrowed', slot: 0, prop: src.prop, sourceId: src.id, label: src.label, selected });
      } else {
        emit({ type: 'borrow', slot: 0, prop: src.prop, sourceId: src.id, label: src.label, selected, count: bag.length });
      }
      return;
    }
    if (actn.kind === 'clear') {
      const target = players[actn.targetSlot];
      if (!target || !target.effect) {
        emit({ type: 'fizzle', slot: 0, reason: 'nothing' });
        return;
      }
      const prop = target.effect.prop;
      target.effect = null;
      emit({ type: 'clear', slot: 0, targetSlot: target.slot, prop, who: actn.who });
    }
  }

  function doP2Ability(p, forceSelf) {
    if (!selected || !bag.includes(selected)) {
      emit({ type: 'fizzle', slot: 1, reason: 'empty-bag', forced: forceSelf === true });
      return;
    }
    const prop = selected;
    if (forceSelf) {
      applyPlayerEffect(p, prop, 'self', true);
      return;
    }
    const actn = pickP2Action(p, prop);
    if (!actn || actn.kind === 'empty') {
      emit({ type: 'fizzle', slot: 1, reason: 'empty-bag' });
      return;
    }
    if (actn.kind === 'apply' && actn.target === 'receiver') {
      applyReceiver(actn.receiver, prop, false);
      return;
    }
    if (actn.kind === 'apply' && actn.target === 'player') {
      applyPlayerEffect(players[actn.targetSlot], prop, actn.who, false);
      return;
    }
    if (actn.kind === 'blocked') {
      emit({
        type: 'fizzle',
        slot: 1,
        reason: actn.reason,
        targetId: actn.receiver.def.id,
        needed: actn.receiver.def.accepts,
        selected: prop,
      });
    }
  }

  /* ========================================================================== *
   * 玩家移动 / 碰撞（纯函数式的一组闭包）
   * ========================================================================== */
  function isControllable(p) {
    if (p.respawning || p.controlLockMs > 0) return false;
    if (phase === 'playing') return true;
    if (phase === 'minigame') return Boolean(mini && mini.phase === 'play');
    return false;
  }

  function jumpVelocity(p) {
    let v = TUNING.JUMP_V;
    const eff = p.effect?.prop;
    if (eff === 'float') v *= EFFECTS.float.jumpMult;
    else if (eff === 'bounce') v *= EFFECTS.bounce.jumpMult;
    if (phase === 'minigame') v *= TUNING.MINI_JUMP_MULT;
    return v;
  }

  function buildBoxes() {
    const a = curAct();
    const boxes = [];
    // 注意顺序：接收器排在平台之前。
    // 这样「与地板齐平的弹跳板」（顶面 == 地板顶面）能先接住玩家并触发弹跳，
    // 而不是被地板先落地吃掉；非齐平的实心接收器仍按侧面碰撞正常阻挡。
    for (const r of receivers) {
      if (!r.def.solid) continue;
      const b = receiverBox(r);
      boxes.push({ kind: 'receiver', id: r.def.id, ref: r, ...b });
    }
    for (const pf of a.platforms) {
      boxes.push({
        kind: 'platform',
        id: pf.id,
        ref: pf,
        minX: pf.x - pf.w / 2,
        maxX: pf.x + pf.w / 2,
        minY: pf.y - pf.h / 2,
        maxY: pf.y + pf.h / 2,
        minZ: pf.z - pf.d / 2,
        maxZ: pf.z + pf.d / 2,
      });
    }
    return boxes;
  }

  function overlapXZ(p, b) {
    const R = TUNING.PLAYER_RADIUS;
    return p.x + R > b.minX + EPS && p.x - R < b.maxX - EPS && p.z + R > b.minZ + EPS && p.z - R < b.maxZ - EPS;
  }

  function overlapY(p, b) {
    const H = TUNING.PLAYER_HEIGHT;
    return p.y + H > b.minY + EPS && p.y < b.maxY - EPS;
  }

  function resolveX(p, boxes) {
    const R = TUNING.PLAYER_RADIUS;
    for (const b of boxes) {
      if (!overlapY(p, b)) continue;
      if (p.z + R <= b.minZ + EPS || p.z - R >= b.maxZ - EPS) continue;
      if (p.x + R <= b.minX + EPS || p.x - R >= b.maxX - EPS) continue;
      if (p.vx > 0) p.x = b.minX - R;
      else if (p.vx < 0) p.x = b.maxX + R;
      else p.x = p.x >= (b.minX + b.maxX) / 2 ? b.maxX + R : b.minX - R;
      p.vx = 0;
    }
  }

  function resolveZ(p, boxes) {
    const R = TUNING.PLAYER_RADIUS;
    for (const b of boxes) {
      if (!overlapY(p, b)) continue;
      if (p.x + R <= b.minX + EPS || p.x - R >= b.maxX - EPS) continue;
      if (p.z + R <= b.minZ + EPS || p.z - R >= b.maxZ - EPS) continue;
      if (p.vz > 0) p.z = b.minZ - R;
      else if (p.vz < 0) p.z = b.maxZ + R;
      else p.z = p.z >= (b.minZ + b.maxZ) / 2 ? b.maxZ + R : b.minZ - R;
      p.vz = 0;
    }
  }

  function resolveY(p, boxes, onLand) {
    const R = TUNING.PLAYER_RADIUS;
    const H = TUNING.PLAYER_HEIGHT;
    for (const b of boxes) {
      if (p.x + R <= b.minX + EPS || p.x - R >= b.maxX - EPS) continue;
      if (p.z + R <= b.minZ + EPS || p.z - R >= b.maxZ - EPS) continue;
      if (p.y + H <= b.minY + EPS || p.y >= b.maxY - EPS) continue;
      if (p.vy <= 0) {
        p.y = b.maxY;
        p.vy = 0;
        p.onGround = true;
        onLand(b);
      } else {
        p.y = b.minY - H;
        p.vy = 0;
      }
    }
  }

  function applyMagnet(p, dt) {
    const a = curAct();
    if (!a.anchors.length) return;
    let best = null;
    let bestD = Infinity;
    for (const an of a.anchors) {
      const d = hypot(an.x - p.x, an.z - p.z);
      if (d < bestD) {
        bestD = d;
        best = an;
      }
    }
    if (!best || bestD > EFFECTS.magnet.range) return;
    if (bestD <= EFFECTS.magnet.stopDist) {
      // 靠得足够近：主动阻尼，让玩家停在锚点附近而不是来回震荡
      p.vx = approach(p.vx, 0, 140 * dt);
      p.vz = approach(p.vz, 0, 140 * dt);
      return;
    }
    const nx = (best.x - p.x) / bestD;
    const nz = (best.z - p.z) / bestD;
    const acc = EFFECTS.magnet.accel * dt;
    p.vx = approach(p.vx, nx * EFFECTS.magnet.maxSpeed, acc);
    p.vz = approach(p.vz, nz * EFFECTS.magnet.maxSpeed, acc);
    const sp = hypot(p.vx, p.vz);
    if (sp > EFFECTS.magnet.maxSpeed) {
      const k = EFFECTS.magnet.maxSpeed / sp;
      p.vx *= k;
      p.vz *= k;
    }
  }

  function stepPlayer(p, dtMs, boxes) {
    const dt = dtMs / 1000;
    const controllable = isControllable(p);
    const wasGrounded = p.onGround;
    const eff = p.effect?.prop ?? null;

    // 输入（世界空间方向；过期视为 0）
    let mx = 0;
    let mz = 0;
    if (controllable && timeMs - p.moveAt <= TUNING.MOVE_STALE_MS) {
      mx = p.moveX;
      mz = p.moveZ;
    }
    const moving = mx !== 0 || mz !== 0;
    const slick = eff === 'slick';

    // 水平速度
    if (moving) {
      const targetVx = mx * TUNING.MOVE_SPEED;
      const targetVz = mz * TUNING.MOVE_SPEED;
      const accel = (p.onGround ? TUNING.GROUND_ACCEL * (slick ? EFFECTS.slick.groundAccelMult : 1) : TUNING.AIR_ACCEL) * dt;
      p.vx = approach(p.vx, targetVx, accel);
      p.vz = approach(p.vz, targetVz, accel);
      p.yaw = Math.atan2(mz, mx);
    } else if (p.onGround) {
      const f = TUNING.FRICTION * (slick ? EFFECTS.slick.frictionMult : 1) * dt;
      p.vx = approach(p.vx, 0, f);
      p.vz = approach(p.vz, 0, f);
    } else {
      const f = TUNING.AIR_DRAG * dt;
      p.vx = approach(p.vx, 0, f);
      p.vz = approach(p.vz, 0, f);
    }
    if (controllable && eff === 'magnet') applyMagnet(p, dt);

    // 跳跃（缓冲 + 土狼）
    let jumped = false;
    if (controllable && p.jumpHeld && p.jumpBufferMs > 0 && (p.onGround || p.coyoteMs > 0)) {
      p.vy = jumpVelocity(p);
      p.onGround = false;
      p.jumpBufferMs = 0;
      p.coyoteMs = 0;
      jumped = true;
      emit({ type: 'jump', slot: p.slot, vy: r2(p.vy) });
    }

    // 重力 / 浮力滑翔
    const g = TUNING.GRAVITY * (eff === 'float' ? EFFECTS.float.gravityMult : 1);
    p.vy += g * dt;
    if (eff === 'float' && p.jumpHeld && p.vy < 0) {
      p.vy = Math.max(p.vy, -EFFECTS.float.glideFallSpeed);
    }
    if (p.vy < -TUNING.MAX_FALL_SPEED) p.vy = -TUNING.MAX_FALL_SPEED;

    // 位移 + 轴对齐碰撞
    p.x += p.vx * dt;
    resolveX(p, boxes);
    p.z += p.vz * dt;
    resolveZ(p, boxes);
    const prevVy = p.vy;
    p.onGround = false;
    let landed = null;
    p.y += p.vy * dt;
    resolveY(p, boxes, (b) => {
      landed = b;
    });

    // 落地 / 弹跳
    if (p.onGround && landed) {
      if (!wasGrounded) {
        emit({ type: 'land', slot: p.slot, vy: r2(prevVy), x: r2(p.x), z: r2(p.z), onPad: landed.kind === 'receiver' && landed.ref.def.kind === 'bouncePad' && landed.ref.active });
      }
      const pad = landed.kind === 'receiver' && landed.ref.def.kind === 'bouncePad' && landed.ref.active ? landed.ref : null;
      const effectBounce = eff === 'bounce' && p.jumpHeld && !wasGrounded;
      if (pad || effectBounce) {
        let bv = 0;
        let source = null;
        if (pad) {
          bv = TUNING.BOUNCE_PAD_V;
          source = 'pad';
        }
        if (effectBounce) {
          const ev = jumpVelocity(p) * EFFECTS.bounce.reboundMult;
          if (ev > bv) {
            bv = ev;
            source = 'effect';
          }
        }
        if (bv > 0) {
          p.vy = bv;
          p.onGround = false;
          p.coyoteMs = 0;
          emit({ type: 'bounce', slot: p.slot, vy: r2(bv), source, x: r2(p.x), z: r2(p.z) });
        }
      }
    }

    // 土狼时间：走出地面边缘（非跳跃、非弹起）
    if (wasGrounded && !p.onGround && !jumped && p.vy <= 0.05) {
      p.coyoteMs = TUNING.COYOTE_MS;
    }
  }

  function simulatePlayers(dtMs) {
    const boxes = buildBoxes();
    const steps = Math.max(1, Math.ceil(dtMs / TUNING.MAX_SUBSTEP_MS));
    const subDt = dtMs / steps;
    for (let s = 0; s < steps; s += 1) {
      for (const p of players) stepPlayer(p, subDt, boxes);
    }
  }

  /* ========================================================================== *
   * 接收器移动 / 带动玩家
   * ========================================================================== */
  function updateReceivers(dt) {
    for (const r of receivers) {
      if (!r.active || r.progress >= 1) {
        r.moving = false;
        continue;
      }
      const def = r.def;
      const prevE = easeInOut(r.progress);
      const prevX = def.x + def.move.x * prevE;
      const prevY = def.y + def.move.y * prevE;
      const prevZ = def.z + def.move.z * prevE;
      const prevTop = prevY + def.h / 2;
      r.progress = Math.min(1, r.progress + dt / Math.max(1, def.durationMs));
      const e = easeInOut(r.progress);
      const nx = def.x + def.move.x * e;
      const ny = def.y + def.move.y * e;
      const nz = def.z + def.move.z * e;
      const dx = nx - prevX;
      const dy = ny - prevY;
      const dz = nz - prevZ;
      r.x = nx;
      r.y = ny;
      r.z = nz;
      if (dx !== 0 || dy !== 0 || dz !== 0) {
        carryPlayers(def, prevX, prevY, prevZ, prevTop, dx, dy, dz);
      }
      r.moving = r.progress < 1;
      if (!r.moving) {
        r.progress = 1;
        emit({ type: 'receiver-done', id: def.id, kind: def.kind, accepts: def.accepts, x: r2(r.x), y: r2(r.y), z: r2(r.z) });
      }
    }
  }

  function carryPlayers(def, prevX, prevY, prevZ, prevTop, dx, dy, dz) {
    const R = TUNING.PLAYER_RADIUS;
    const minX = prevX - def.w / 2;
    const maxX = prevX + def.w / 2;
    const minZ = prevZ - def.d / 2;
    const maxZ = prevZ + def.d / 2;
    for (const p of players) {
      if (p.respawning) continue;
      if (Math.abs(p.y - prevTop) > 0.16) continue;
      if (p.x + R <= minX + 0.02 || p.x - R >= maxX - 0.02) continue;
      if (p.z + R <= minZ + 0.02 || p.z - R >= maxZ - 0.02) continue;
      p.x += dx;
      p.y += dy;
      p.z += dz;
      if (dy > 0) {
        p.vy = Math.max(p.vy, 0);
        p.onGround = true;
      }
    }
  }

  /* ========================================================================== *
   * 重生 / 检查点 / 星屑 / 门
   * ========================================================================== */
  function respawnPoint(p) {
    if (phase === 'minigame' && mini) {
      return mini.def.spawns[p.slot] || { x: (mini.def.arena.xMin + mini.def.arena.xMax) / 2, y: 2, z: (mini.def.arena.zMin + mini.def.arena.zMax) / 2 };
    }
    return checkpointSpawn(actIdx, p.slot);
  }

  function startRespawn(p, reason) {
    if (p.respawning) return;
    const target = respawnPoint(p);
    const hadEffect = p.effect ? p.effect.prop : null;
    p.effect = null;
    setPlayerAt(p, target);
    p.respawning = true;
    p.respawnMs = TUNING.RESPAWN_MS;
    emit({
      type: 'respawn',
      slot: p.slot,
      x: r2(p.x),
      y: r2(p.y),
      z: r2(p.z),
      checkpoint: teamCheckpoint,
      mini: phase === 'minigame',
      reason: reason || 'fall',
      cleared: hadEffect,
    });
  }

  function checkKill(p) {
    if (p.respawning || phase === 'ending' || phase === 'complete') return;
    const b = curAct().bounds;
    if (
      p.y < b.killY ||
      p.x < b.xMin - TUNING.KILL_MARGIN ||
      p.x > b.xMax + TUNING.KILL_MARGIN ||
      p.z < b.zMin - TUNING.KILL_MARGIN ||
      p.z > b.zMax + TUNING.KILL_MARGIN
    ) {
      startRespawn(p, 'fall');
    }
  }

  function doorInside(p, door, st) {
    return (
      !p.respawning &&
      hypot(p.x - door.x, p.z - door.z) <= door.r &&
      Math.abs(p.y - door.y) <= TUNING.DOOR_Y
    );
  }

  function nearestDoorInside(p) {
    const a = curAct();
    let best = null;
    let bestD = Infinity;
    for (let i = 0; i < a.doors.length; i += 1) {
      const d = a.doors[i];
      if (!doorInside(p, d, doorStates[i])) continue;
      const dd = hypot(p.x - d.x, p.z - d.z);
      if (dd < bestD) {
        bestD = dd;
        best = { index: i, def: d };
      }
    }
    return best;
  }

  function changeAct(to, bySlot, doorId) {
    const from = actIdx;
    if (!Number.isInteger(to) || to < 0 || to >= acts.length || to === from) return false;
    actIdx = to;
    loadActRuntime(to);
    for (const p of players) {
      p.effect = null;
      setPlayerAt(p, acts[to].spawns[p.slot] || acts[to].spawns[0] || { x: 0, y: 2, z: p.slot * 1.4 });
      p.controlLockMs = TUNING.CONTROL_LOCK_MS;
      p.yaw = 0;
    }
    if (selected && !bag.includes(selected)) selected = bag.length ? bag[bag.length - 1] : null;
    emit({
      type: 'act-change',
      by: bySlot,
      from,
      to,
      doorId: doorId || null,
      actId: acts[to].id,
      actName: acts[to].title,
      no: acts[to].no,
      theme: acts[to].theme,
    });
    return true;
  }

  function postPlaying() {
    const a = curAct();

    // 掉落 / 出界 → 重生（先判定，避免已掉落者触发检查点/星屑）
    for (const p of players) checkKill(p);

    // 检查点：进入更靠后的检查点 → 全队推进
    if (a.checkpoints.length) {
      for (const p of players) {
        if (p.respawning) continue;
        for (let i = a.checkpoints.length - 1; i > teamCheckpoint; i -= 1) {
          const cp = a.checkpoints[i];
          if (hypot(p.x - cp.x, p.z - cp.z) <= cp.r && Math.abs(p.y - cp.y) <= TUNING.CHECKPOINT_Y) {
            teamCheckpoint = i;
            emit({ type: 'checkpoint', slot: p.slot, index: i, id: cp.id, x: r2(cp.x), y: r2(cp.y), z: r2(cp.z) });
            break;
          }
        }
      }
    }

    // 星屑
    for (const p of players) {
      if (p.respawning) continue;
      for (const c of a.collectibles) {
        if (collectedSet.has(c.id)) continue;
        if (distBodyToPoint(p, c) <= c.r + TUNING.COLLECT_PAD) {
          collectedSet.add(c.id);
          collectedList.push(c.id);
          emit({
            type: 'star',
            slot: p.slot,
            id: c.id,
            count: collectedList.length,
            total: starsTotal,
            x: r2(c.x),
            y: r2(c.y),
            z: r2(c.z),
          });
        }
      }
    }

    // 门：离开范围清掉自己的按下状态
    for (let i = 0; i < a.doors.length; i += 1) {
      const d = a.doors[i];
      const st = doorStates[i];
      for (let s = 0; s < 2; s += 1) {
        const p = players[s];
        const inside = doorInside(p, d, st);
        st.inside[s] = inside;
        if (!inside && st.pressed[s]) {
          st.pressed[s] = false;
          emit({ type: 'door-press', doorId: d.id, slot: s, pressed: false, both: false });
        }
      }
    }

    // 小游戏触发：双方都进入 trigger 区域自动开始
    if (!mini && !miniDone && actMini[actIdx]) {
      const def = actMini[actIdx];
      if (actMini[actIdx].act === actIdx) {
        const t = def.trigger;
        const in0 = !players[0].respawning && hypot(players[0].x - t.x, players[0].z - t.z) <= t.r;
        const in1 = !players[1].respawning && hypot(players[1].x - t.x, players[1].z - t.z) <= t.r;
        if (in0 && in1) startMini();
      }
    }

    // 终章：四星灯全部激活
    checkFinale();
  }

  function finaleReceivers() {
    const flagged = receivers.filter((r) => r.def.finale === true);
    if (flagged.length) return flagged;
    return receivers.filter((r) => r.def.kind === 'star');
  }

  function checkFinale() {
    if (phase !== 'playing' || ending.started) return;
    const list = finaleReceivers();
    if (!list.length) return;
    if (!list.every((r) => r.active)) return;
    startEnding(list);
  }

  function startEnding(list) {
    phase = 'ending';
    ending = {
      started: true,
      elapsedMs: 0,
      stars: list.map((r) => ({ id: r.def.id, prop: r.def.accepts, active: r.active })),
    };
    for (const p of players) {
      p.effect = null;
      p.vx = 0;
      p.vy = 0;
      p.vz = 0;
      p.respawning = false;
      p.respawnMs = 0;
      p.jumpHeld = false;
      p.jumpBufferMs = 0;
      p.coyoteMs = 0;
      p.moveX = 0;
      p.moveZ = 0;
    }
    emit({
      type: 'ending-start',
      act: actIdx,
      stars: ending.stars.map((s) => ({ ...s })),
      durationMs: endingMs,
    });
  }

  function completeEnding() {
    ending.elapsedMs = endingMs;
    phase = 'complete';
    resultObj = buildCompleteResult();
    emit({
      type: 'complete',
      reason: 'chapter-complete',
      timeMs: Math.round(playMs),
      stars: collectedList.length,
      miniWinner,
    });
  }

  function buildCompleteResult() {
    const names = [players[0].name, players[1].name];
    let miniLine;
    if (miniWinner === 0) miniLine = `${names[0]} 拿下「弹弹王」`;
    else if (miniWinner === 1) miniLine = `${names[1]} 拿下「弹弹王」`;
    else miniLine = '弹弹球打成平手，一起当「弹弹王」';
    const notes = [
      `用时 ${fmtTime(playMs)}`,
      `星屑 ${collectedList.length}/${starsTotal}`,
      `星光弹弹球：${miniLine}`,
      `借过的物性 ${borrowedSet.size}/${PROP_KEYS.length}`,
    ];
    if (miniWinner === 0 || miniWinner === 1) {
      notes.push(`${names[miniWinner]} 的「弹弹王」贴纸会在终点闪一下`);
    }
    return deepFreeze({
      winner: null,
      reason: 'chapter-complete',
      stats: {
        coop: true,
        title: '星光重聚',
        summary: '四种物性回到星光风车，风车重新转了起来。借物镇的夜晚又亮了，吸吸也成了夜市的第五盏灯。',
        notes,
        timeMs: Math.round(playMs),
        stars: collectedList.length,
        starsTotal,
        miniWinner,
        borrowed: borrowedSet.size,
        quit: false,
      },
    });
  }

  /* ========================================================================== *
   * 小游戏「星光弹弹球」
   * ========================================================================== */
  function resetMiniBall() {
    if (!mini) return;
    mini.ball.x = mini.def.ballStart.x;
    mini.ball.z = mini.def.ballStart.z;
    mini.ball.vx = 0;
    mini.ball.vz = 0;
  }

  function resetMiniPlayers() {
    if (!mini) return;
    for (const p of players) {
      p.effect = null;
      setPlayerAt(p, mini.def.spawns[p.slot] || { x: (mini.def.arena.xMin + mini.def.arena.xMax) / 2, y: 2, z: (mini.def.arena.zMin + mini.def.arena.zMax) / 2 });
    }
  }

  function startMini() {
    const def = actMini[actIdx];
    if (!def || mini) return;
    phase = 'minigame';
    pausedBy = null;
    pausedFrom = null;
    mini = {
      def,
      phase: 'intro',
      scores: [0, 0],
      timeLeftMs: def.durationMs,
      countdownMs: def.introMs,
      goalTimer: 0,
      doneTimer: 0,
      pendingEnd: null,
      endReason: null,
      winner: null,
      resultShown: false,
      scorer: null,
      scoringSide: null,
      ball: { x: def.ballStart.x, z: def.ballStart.z, vx: 0, vz: 0 },
    };
    for (const p of players) {
      p.effect = null;
      setPlayerAt(p, def.spawns[p.slot]);
      p.controlLockMs = 0;
    }
    resetMiniBall();
    emit({
      type: 'minigame-start',
      act: actIdx,
      winScore: def.winScore,
      durationMs: def.durationMs,
      introMs: def.introMs,
    });
  }

  function goalIn(goal, x, z) {
    if (!goal) return false;
    if (goal.shape === 'circle') return hypot(x - goal.x, z - goal.z) <= goal.r;
    return x >= goal.xMin && x <= goal.xMax && z >= goal.zMin && z <= goal.zMax;
  }

  function scoreGoal(side) {
    if (!mini || mini.phase !== 'play') return;
    const scorer = side === 'left' ? 1 : 0; // 球进左门 = P2 得分；进右门 = P1 得分
    mini.scores[scorer] += 1;
    mini.phase = 'goal';
    mini.goalTimer = mini.def.goalPauseMs;
    mini.scorer = scorer;
    mini.scoringSide = side;
    mini.ball.vx = 0;
    mini.ball.vz = 0;
    if (mini.scores[scorer] >= mini.def.winScore) mini.pendingEnd = 'score';
    else if (mini.timeLeftMs <= 0) mini.pendingEnd = 'time';
    else mini.pendingEnd = null;
    emit({
      type: 'minigame-goal',
      scorer,
      side,
      scores: mini.scores.slice(),
      timeLeftMs: Math.max(0, Math.round(mini.timeLeftMs)),
    });
  }

  function endMini(reason) {
    if (!mini) return;
    const [s0, s1] = mini.scores;
    const winner = s0 > s1 ? 0 : s1 > s0 ? 1 : null;
    mini.phase = 'done';
    mini.winner = winner;
    mini.resultShown = true;
    mini.doneTimer = mini.def.endHoldMs;
    mini.endReason = reason;
    mini.pendingEnd = null;
    mini.countdownMs = 0;
    miniWinner = winner;
    emit({
      type: 'minigame-end',
      scores: mini.scores.slice(),
      winner,
      reason,
      timeLeftMs: Math.max(0, Math.round(mini.timeLeftMs)),
    });
  }

  function exitMini() {
    if (!mini) return;
    const def = mini.def;
    const scores = mini.scores.slice();
    const winner = mini.winner;
    const a = acts[actIdx];
    mini = null;
    miniDone = true;
    phase = 'playing';
    pausedBy = null;
    pausedFrom = null;

    // 把检查点推进到球后位置
    if (a.checkpoints.length) {
      let cp = teamCheckpoint;
      if (Number.isInteger(def.postCheckpoint)) {
        cp = clamp(def.postCheckpoint, 0, a.checkpoints.length - 1);
      } else {
        const px = Math.max(def.postSpawns[0].x, def.postSpawns[1].x);
        for (let i = 0; i < a.checkpoints.length; i += 1) {
          if (a.checkpoints[i].x <= px + 0.6) cp = Math.max(cp, i);
        }
      }
      teamCheckpoint = clamp(Math.max(teamCheckpoint, cp), 0, a.checkpoints.length - 1);
    }

    for (const p of players) {
      p.effect = null;
      setPlayerAt(p, def.postSpawns[p.slot] || a.spawns[p.slot] || { x: 0, y: 2, z: p.slot * 1.4 });
      p.controlLockMs = 0;
      p.yaw = 0;
    }
    emit({
      type: 'minigame-resume',
      act: actIdx,
      scores,
      winner,
      checkpoint: teamCheckpoint,
      x: [r2(players[0].x), r2(players[1].x)],
      z: [r2(players[0].z), r2(players[1].z)],
    });
  }

  function updateMiniTimers(dt) {
    if (!mini) return;
    if (mini.phase === 'intro') {
      mini.countdownMs = Math.max(0, mini.countdownMs - dt);
      if (mini.countdownMs <= 0) {
        mini.phase = 'play';
        mini.countdownMs = 0;
        resetMiniBall();
        resetMiniPlayers();
      }
      return;
    }
    if (mini.phase === 'goal') {
      mini.goalTimer -= dt;
      if (mini.goalTimer <= 0) {
        if (mini.pendingEnd) {
          endMini(mini.pendingEnd);
        } else {
          mini.phase = 'play';
          mini.goalTimer = 0;
          mini.scorer = null;
          mini.scoringSide = null;
          resetMiniBall();
          resetMiniPlayers();
        }
      }
      return;
    }
    if (mini.phase === 'done') {
      mini.doneTimer -= dt;
      if (mini.doneTimer <= 0) exitMini();
    }
  }

  function stepBall(dt) {
    if (!mini || mini.phase !== 'play') return;
    const def = mini.def;
    const ball = mini.ball;
    const arena = def.arena;
    const BR = def.ballRadius;
    const dtS = dt / 1000;

    // 摩擦
    const sp = hypot(ball.vx, ball.vz);
    if (sp > 0) {
      const nsp = Math.max(0, sp - TUNING.BALL_FRICTION * dtS);
      const k = nsp / sp;
      ball.vx *= k;
      ball.vz *= k;
    }
    ball.x += ball.vx * dtS;
    ball.z += ball.vz * dtS;

    // 场地边界反弹
    const minX = arena.xMin + BR;
    const maxX = arena.xMax - BR;
    const minZ = arena.zMin + BR;
    const maxZ = arena.zMax - BR;
    if (ball.x < minX) {
      ball.x = minX;
      ball.vx = Math.abs(ball.vx) * TUNING.BALL_WALL_REST;
    } else if (ball.x > maxX) {
      ball.x = maxX;
      ball.vx = -Math.abs(ball.vx) * TUNING.BALL_WALL_REST;
    }
    if (ball.z < minZ) {
      ball.z = minZ;
      ball.vz = Math.abs(ball.vz) * TUNING.BALL_WALL_REST;
    } else if (ball.z > maxZ) {
      ball.z = maxZ;
      ball.vz = -Math.abs(ball.vz) * TUNING.BALL_WALL_REST;
    }

    // 玩家撞球（2D 圆形冲量）
    const reach = BR + TUNING.BALL_PLAYER_RADIUS;
    for (const p of players) {
      if (p.respawning) continue;
      const dx = ball.x - p.x;
      const dz = ball.z - p.z;
      const d = hypot(dx, dz);
      if (d >= reach) continue;
      let nx;
      let nz;
      if (d > 1e-6) {
        nx = dx / d;
        nz = dz / d;
      } else {
        nx = 1;
        nz = 0;
      }
      // 把球推出重叠
      ball.x = p.x + nx * (reach + 0.001);
      ball.z = p.z + nz * (reach + 0.001);
      const pvn = p.vx * nx + p.vz * nz;
      const bvn = ball.vx * nx + ball.vz * nz;
      const rel = bvn - pvn;
      if (rel < 0) {
        const kick = Math.max(TUNING.BALL_MIN_SPEED_ON_HIT, -rel * TUNING.BALL_KICK_GAIN + TUNING.BALL_KICK_BASE);
        ball.vx += nx * kick;
        ball.vz += nz * kick;
      }
      const bvn2 = ball.vx * nx + ball.vz * nz;
      const minSep = pvn + TUNING.BALL_MIN_SEP;
      if (bvn2 < minSep) {
        ball.vx += nx * (minSep - bvn2);
        ball.vz += nz * (minSep - bvn2);
      }
      const s2 = hypot(ball.vx, ball.vz);
      if (s2 > TUNING.BALL_MAX_SPEED) {
        const k = TUNING.BALL_MAX_SPEED / s2;
        ball.vx *= k;
        ball.vz *= k;
      }
    }

    // 玩家碰撞可能把球推出场地边界 → 再夹回场内并反弹
    if (ball.x < minX) {
      ball.x = minX;
      if (ball.vx < 0) ball.vx = -ball.vx * TUNING.BALL_WALL_REST;
    } else if (ball.x > maxX) {
      ball.x = maxX;
      if (ball.vx > 0) ball.vx = -ball.vx * TUNING.BALL_WALL_REST;
    }
    if (ball.z < minZ) {
      ball.z = minZ;
      if (ball.vz < 0) ball.vz = -ball.vz * TUNING.BALL_WALL_REST;
    } else if (ball.z > maxZ) {
      ball.z = maxZ;
      if (ball.vz > 0) ball.vz = -ball.vz * TUNING.BALL_WALL_REST;
    }

    // 进球判定
    if (goalIn(def.goals.left, ball.x, ball.z)) {
      scoreGoal('left');
      return;
    }
    if (goalIn(def.goals.right, ball.x, ball.z)) {
      scoreGoal('right');
    }
  }

  function stepMiniPlay(dt) {
    if (!mini || mini.phase !== 'play') return;
    mini.timeLeftMs = Math.max(0, mini.timeLeftMs - dt);
    stepBall(dt);
    if (mini && mini.phase === 'play' && mini.timeLeftMs <= 0) endMini('time');
  }

  /* ========================================================================== *
   * 上下文提示
   * ========================================================================== */
  function promptP1(p) {
    const actn = pickP1Action(p);
    if (!actn) return null;
    if (actn.kind === 'borrow') {
      const name = propName(actn.source.prop);
      const label = actn.source.label || actn.source.id;
      return {
        kind: 'borrow',
        prop: actn.source.prop,
        targetId: actn.source.id,
        label,
        owned: actn.owned,
        text: actn.owned ? `已借过 ${name} · ${label}` : `借取 ${name} · ${label}`,
      };
    }
    const targetName = actn.who === 'teammate' ? players[actn.targetSlot].name : '自己';
    return {
      kind: 'clear',
      prop: actn.prop,
      targetSlot: actn.targetSlot,
      who: actn.who,
      text: `收回 ${propName(actn.prop)} · ${targetName}`,
    };
  }

  function promptP2(p) {
    if (!selected || !bag.includes(selected)) return null;
    const actn = pickP2Action(p, selected);
    if (!actn || actn.kind === 'empty') return null;
    const name = propName(selected);
    if (actn.kind === 'apply' && actn.target === 'receiver') {
      const r = actn.receiver.def;
      return {
        kind: 'apply',
        prop: selected,
        target: 'receiver',
        targetId: r.id,
        label: r.label,
        text: `赋予 ${name} · ${r.label}`,
      };
    }
    if (actn.kind === 'apply' && actn.target === 'player') {
      const label = actn.who === 'self' ? '自己' : players[actn.targetSlot].name;
      return {
        kind: 'apply',
        prop: selected,
        target: 'player',
        targetSlot: actn.targetSlot,
        who: actn.who,
        text: `赋予 ${name} · ${label}`,
      };
    }
    // blocked
    const r = actn.receiver.def;
    return {
      kind: 'apply',
      prop: selected,
      target: 'receiver',
      targetId: r.id,
      label: r.label,
      blocked: true,
      reason: actn.reason,
      needed: r.accepts,
      text: actn.reason === 'already-active' ? `${r.label} 已经激活了` : `需要 ${propName(r.accepts)} · ${r.label}`,
    };
  }

  function computePrompts() {
    const out = { 0: null, 1: null };
    if (phase !== 'playing') return out;
    for (const p of players) {
      if (!isControllable(p)) continue;
      const door = nearestDoorInside(p);
      if (door) {
        const st = doorStates[door.index];
        out[p.slot] = {
          kind: 'door',
          targetId: door.def.id,
          label: door.def.label,
          pressed: st.pressed[p.slot],
          inside: true,
          text: st.pressed[p.slot] ? '等待队友一起推门…' : `一起推门 · ${door.def.label || '前往下一幕'}`,
        };
        continue;
      }
      out[p.slot] = p.slot === 0 ? promptP1(p) : promptP2(p);
    }
    return out;
  }

  /* ========================================================================== *
   * 输入
   * ========================================================================== */
  function edgeAllowed(slot, key) {
    const map = edgeTicks[slot];
    if (map.get(key) === tickNo) return false;
    map.set(key, tickNo);
    return true;
  }

  function pause(slot) {
    if (phase !== 'playing' && phase !== 'minigame') return;
    pausedFrom = phase;
    pausedBy = slot;
    phase = 'paused';
    emit({ type: 'pause', by: slot, from: pausedFrom });
  }

  function resume(slot) {
    if (phase !== 'paused') return;
    const to = pausedFrom || 'playing';
    phase = to;
    pausedBy = null;
    pausedFrom = null;
    emit({ type: 'resume', by: slot, to });
  }

  function quit(slot) {
    if (phase !== 'paused') return;
    phase = 'complete';
    pausedBy = null;
    pausedFrom = null;
    resultObj = QUIT_RESULT;
    emit({ type: 'quit', by: slot });
  }

  function restartAct(bySlot) {
    const a = curAct();
    // 当前幕星屑恢复为未收集
    if (a.collectibles.length) {
      const ids = new Set(a.collectibles.map((c) => c.id));
      collectedList = collectedList.filter((id) => !ids.has(id));
      collectedSet = new Set(collectedList);
    }
    bag = [];
    selected = null;
    loadActRuntime(actIdx);
    if (actMini[actIdx]) miniWinner = null;
    for (const p of players) {
      p.effect = null;
      p.controlLockMs = 0;
      setPlayerAt(p, a.spawns[p.slot] || a.spawns[0] || { x: 0, y: 2, z: p.slot * 1.4 });
      p.yaw = 0;
    }
    phase = 'playing';
    pausedBy = null;
    pausedFrom = null;
    emit({ type: 'restart-act', by: bySlot, act: actIdx, actId: a.id, actName: a.title });
  }

  function doInteract(p) {
    const door = nearestDoorInside(p);
    if (!door) return;
    const st = doorStates[door.index];
    if (st.pressed[p.slot]) return;
    st.inside[p.slot] = true;
    st.pressed[p.slot] = true;
    const both = st.pressed[0] && st.pressed[1];
    emit({ type: 'door-press', doorId: door.def.id, slot: p.slot, pressed: true, both });
    if (both) changeAct(door.def.toAct, p.slot, door.def.id);
  }

  function input(slot, payload) {
    if (slot !== 0 && slot !== 1) return;
    if (!isObj(payload)) return;
    const type = payload.type;
    if (typeof type !== 'string') return;
    const p = players[slot];

    switch (type) {
      case 'move': {
        if (phase !== 'playing' && phase !== 'minigame') return;
        const x = payload.x;
        const z = payload.z;
        if (typeof x !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(z)) return;
        let mx = x;
        let mz = z;
        const len = hypot(mx, mz);
        if (len > 1) {
          mx /= len;
          mz /= len;
        }
        p.moveX = mx;
        p.moveZ = mz;
        p.moveAt = timeMs;
        return;
      }
      case 'jump': {
        if (!edgeAllowed(slot, 'jump')) return;
        if (!isControllable(p)) return;
        if (p.jumpHeld) return;
        p.jumpHeld = true;
        p.jumpBufferMs = TUNING.JUMP_BUFFER_MS;
        return;
      }
      case 'jump-release': {
        if (!p.jumpHeld) {
          // 即使之前被忽略，也清一下缓冲
          p.jumpHeld = false;
          return;
        }
        p.jumpHeld = false;
        p.jumpBufferMs = 0;
        if (p.vy > 0) p.vy *= TUNING.JUMP_CUT;
        return;
      }
      case 'ability': {
        if (!edgeAllowed(slot, 'ability')) return;
        if (phase !== 'playing' || !isControllable(p)) return;
        if (slot === 0) doP1Ability(p);
        else doP2Ability(p, payload.self === true);
        return;
      }
      case 'cycle': {
        if (!edgeAllowed(slot, 'cycle')) return;
        if (slot !== 1) return;
        if (phase !== 'playing' || !isControllable(p)) return;
        if (!bag.length) return;
        const idx = bag.indexOf(selected);
        selected = bag[(idx + 1) % bag.length];
        emit({ type: 'cycle', slot: 1, selected });
        return;
      }
      case 'interact': {
        if (!edgeAllowed(slot, 'interact')) return;
        if (phase !== 'playing' || !isControllable(p)) return;
        doInteract(p);
        return;
      }
      case 'pause-toggle': {
        if (!edgeAllowed(slot, 'pause')) return;
        if (lastPauseToggleTick === tickNo) return;
        if (phase === 'playing' || phase === 'minigame') {
          pause(slot);
          lastPauseToggleTick = tickNo;
        } else if (phase === 'paused') {
          resume(slot);
          lastPauseToggleTick = tickNo;
        }
        return;
      }
      case 'resume': {
        if (phase === 'paused') resume(slot);
        return;
      }
      case 'restart-act': {
        if (phase !== 'paused') return;
        restartAct(slot);
        return;
      }
      case 'quit': {
        if (phase !== 'paused') return;
        quit(slot);
        return;
      }
      default:
        return;
    }
  }

  /* ========================================================================== *
   * tick
   * ========================================================================== */
  function tick(dtMs) {
    if (phase === 'complete') return;
    const raw = typeof dtMs === 'number' ? dtMs : Number(dtMs);
    if (!Number.isFinite(raw) || raw <= 0) return;
    const dt = Math.min(raw, 50);
    tickNo += 1;
    if (phase === 'paused') return; // 暂停：不推进玩法、不推进计时
    timeMs += dt;

    if (phase === 'ending') {
      ending.elapsedMs = Math.min(endingMs, ending.elapsedMs + dt);
      if (ending.elapsedMs >= endingMs - 1e-9) completeEnding();
      return;
    }

    playMs += dt;

    // 玩家计时器
    for (const p of players) {
      if (p.controlLockMs > 0) p.controlLockMs = Math.max(0, p.controlLockMs - dt);
      if (p.respawning) {
        p.respawnMs -= dt;
        if (p.respawnMs <= 0) {
          p.respawning = false;
          p.respawnMs = 0;
        }
      }
      if (p.effect) {
        p.effect.remainingMs -= dt;
        if (p.effect.remainingMs <= 0) {
          const prop = p.effect.prop;
          p.effect = null;
          emit({ type: 'effect-end', slot: p.slot, prop });
        }
      }
      p.jumpBufferMs = Math.max(0, p.jumpBufferMs - dt);
      p.coyoteMs = Math.max(0, p.coyoteMs - dt);
    }

    if (phase === 'minigame' && mini) {
      updateMiniTimers(dt);
    }
    if (phase === 'playing') {
      updateReceivers(dt);
    }

    // 玩家物理（ending 已在上面返回；播放/小游戏中都运行）
    simulatePlayers(dt);

    if (phase === 'minigame' && mini) {
      stepMiniPlay(dt);
    }
    if (phase === 'playing') {
      postPlaying();
    }
  }

  /* ========================================================================== *
   * snapshot
   * ========================================================================== */
  function doorSnapshot() {
    const a = curAct();
    if (!a.doors.length) return null;
    const d = a.doors[0];
    const st = doorStates[0] || { inside: [false, false], pressed: [false, false] };
    return {
      id: d.id,
      label: d.label,
      toAct: d.toAct,
      inside: [Boolean(st.inside[0]), Boolean(st.inside[1])],
      pressed: [Boolean(st.pressed[0]), Boolean(st.pressed[1])],
    };
  }

  function miniSnapshot() {
    if (!mini) return null;
    return {
      active: true,
      phase: mini.phase,
      scores: [mini.scores[0], mini.scores[1]],
      timeLeftMs: Math.max(0, Math.round(mini.timeLeftMs)),
      countdownMs: Math.max(0, Math.round(mini.countdownMs)),
      ball: { x: r2(mini.ball.x), z: r2(mini.ball.z), vx: r2(mini.ball.vx), vz: r2(mini.ball.vz) },
      winner: mini.winner,
      resultShown: mini.resultShown,
      scorer: mini.scorer,
      scoringSide: mini.scoringSide,
      endReason: mini.endReason,
      winScore: mini.def.winScore,
      durationMs: mini.def.durationMs,
    };
  }

  function endingSnapshot() {
    if (!ending.started) return null;
    return {
      elapsedMs: Math.round(ending.elapsedMs),
      durationMs: endingMs,
      stars: ending.stars.map((s) => ({ id: s.id, prop: s.prop, active: s.active })),
    };
  }

  function snapshot() {
    const a = curAct();
    return {
      v: SIM_VERSION,
      mode,
      t: Math.round(timeMs),
      phase,
      pausedBy,
      act: actIdx,
      actNo: a.no,
      actName: a.title,
      actId: a.id,
      theme: a.theme,
      actCount: acts.length,
      checkpoint: teamCheckpoint,
      checkpointId: a.checkpoints[teamCheckpoint]?.id ?? null,
      players: players.map((p) => ({
        slot: p.slot,
        name: p.name,
        x: r3(p.x),
        y: r3(p.y),
        z: r3(p.z),
        yaw: r3(p.yaw),
        vx: r2(p.vx),
        vy: r2(p.vy),
        vz: r2(p.vz),
        onGround: p.onGround,
        effect: p.effect ? { prop: p.effect.prop, remainingMs: Math.max(0, Math.round(p.effect.remainingMs)) } : null,
        respawning: p.respawning,
        respawnMs: Math.max(0, Math.round(p.respawnMs || 0)),
        controlLockMs: Math.max(0, Math.round(p.controlLockMs || 0)),
      })),
      bag: bag.slice(),
      selected: bag.length ? selected : null,
      receivers: receivers.map((r) => ({
        id: r.def.id,
        kind: r.def.kind,
        accepts: r.def.accepts,
        active: r.active,
        x: r3(r.x),
        y: r3(r.y),
        z: r3(r.z),
        moving: r.moving,
        progress: r3(r.progress),
        solid: r.def.solid,
        label: r.def.label,
      })),
      stars: collectedList.length,
      starsTotal,
      collected: collectedList.slice(),
      prompts: computePrompts(),
      door: doorSnapshot(),
      mini: miniSnapshot(),
      ending: endingSnapshot(),
      miniWinner,
      miniDone,
    };
  }

  /* ------------------------------ 初始化 ------------------------------ */
  loadActRuntime(0);
  for (const p of players) {
    setPlayerAt(p, defaultSpawn(0, p.slot));
    p.yaw = 0;
  }

  return {
    input,
    tick,
    snapshot,
    events: eventsOut,
    result: () => resultObj || null,
    getPhase,
    getAct,
    /** 供 shell/调试读取已规范化的关卡（只读语义；请勿修改） */
    getLevelInfo: () => ({ actCount: acts.length, actId: curAct().id, theme: curAct().theme, actName: curAct().title, hasMinigame: Boolean(actMini[actIdx]) }),
  };
}

export default { createSimulation, TUNING, SIM_VERSION, hasDefaultLevels };
