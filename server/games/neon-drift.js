// 霓虹漂移 NEON DRIFT · 服务器权威插件（Season 2「深水夜街」）
// 双人俯视角霓虹环线赛车：P1 粉 / P2 青，同一条赛道同时起跑，3 圈定胜负，最长 100 秒。
//
// Season 2 新增（旧行为/旧测试保持兼容）：
// - 三条赛道：旧港环线（默认，原赛道）/ 高架雨夜 / 星港隧道，开局 4 秒选道选车（GD 发 select 输入才进入选道；
//   旧客户端/旧测试不发 select → 立刻按原版起跑，不走选道、不消耗 rng）。
// - 三种车型（疾风 / 夜刃 / 雷暴）：极速 / 加速 / 漂移攒氮 / 氮气加成不同；默认槽 0 = 疾风（全 1.0 倍率，旧物理不变）。
// - 漂移连击与 3 档氮气：干净漂移结束 +1 连击，连击 0-1/2-3/4+ → Ⅰ/Ⅱ/Ⅲ 档；撞墙/撞车/撞路障断连掉回 Ⅰ 档；
//   擦墙不撞（距护栏 < 34px）漂移攒氮 +28%。
// - 机关：油渍（打滑 0.9s、攒氮减半）、跳台（0.65s 腾空免撞墙掉速 + 0.7s 提速）、移动路障（横向往返，撞上掉速断连）。
// - 更强结算：rows 固定 8 行（完成圈数/最快圈速/漂移次数/最大连击/漂移分数/氮气使用/最高速度/评价）+ 更多 stats 字段。
//
// 旧设计约定（不改）：
// - 世界坐标 3000 × 2000，赛道闭合 Catmull-Rom 环线，起点/终点在底部直道；两车从起跑线后方 150 并排发车。
// - 车辆物理全部在服务器：60Hz 固定步长，内部再切 ≤8ms 子步；漂移/氮气/加速带/撞墙/撞车/圈数/进度。
// - 100 秒仍未有人冲线：先比完成圈数，再比进度 u；完全相同平局（winner: null）。不读 wall clock。
//
// 输入：
//   { type:'input', throttle:0|1, brake:0|1, steer:-1..1, drift:boolean }（旧；control 别名保留）
//   { type:'select', track?, car?, lock? }  选道/选车/锁定（仅开局窗口内有效；进入后赛车原地等待、时钟暂停）
// 选道：双方各自选赛道 + 车型；都锁定或 4 秒到点开赛；赛道相同用该赛道，不同则 rng 二选一，都没选则随机。
// 发完 select 后任何驾驶输入会立刻结束选道，防卡死。

export const NEON_DRIFT = Object.freeze({
  tickRate: 60,
  raceMs: 100_000,
  laps: 3,
  worldW: 3000,
  worldH: 2000,
  roadHalf: 124,
  carRadius: 22,
  collisionRadius: 23,
  gatesPerLap: 8,
  maxSpeed: 330,
  boostMult: 1.42,
  padRadius: 46,
  padBoostMs: 1050,
  padCooldownMs: 1400,
  nitroMinCharge: 0.18,
  nitroBaseMs: 380,
  nitroChargeMs: 900,
  inputTimeoutMs: 1200,
  startBack: 150,
  startLateral: 46,
  selectMs: 4000,
  selectWindowMs: 900,
});

const C = NEON_DRIFT;

/* ============================ 三条赛道 ============================ */
export const TRACK_DEFS = Object.freeze([
  Object.freeze({
    id: 'harbor',
    no: 1,
    name: '旧港环线',
    en: 'HARBOR LOOP',
    desc: '霓虹夜城经典环线：宽直道 + 高速大弯，最适合熟悉手感',
    stars: 2,
    half: 124,
    startTarget: [1420, 1790],
    theme: { road: '#131022', road2: '#0a0918', glow: '#ff8a3d', accent: '#40e6d0', sky: '#080a18', fog: '#1c1a3a' },
    // 顺时针：底部直道向东 → 右侧大弯 → 顶部 S 弯 → 左侧回旋 → 回到直道
    control: [
      [760, 1775], [1120, 1795], [1500, 1795], [1900, 1770],
      [2240, 1680], [2500, 1510], [2630, 1260], [2560, 1020],
      [2330, 890], [2060, 900], [1790, 820], [1480, 610],
      [1150, 430], [800, 430], [520, 610], [380, 860],
      [345, 1110], [350, 1330], [400, 1510], [520, 1685],
    ],
    pads: [[0.06, -38], [0.36, 36], [0.56, -30], [0.76, 34]],
    hazards: [],
  }),
  Object.freeze({
    id: 'rain',
    no: 2,
    name: '高架雨夜',
    en: 'RAIN OVERPASS',
    desc: '更长的高速弯与雨夜高架：油渍、跳台和移动路障轮番上阵',
    stars: 3,
    half: 132,
    startTarget: [1300, 1805],
    theme: { road: '#141226', road2: '#0a0a1a', glow: '#5cc8ff', accent: '#ff5c8a', sky: '#070b1c', fog: '#15223c' },
    control: [
      [640, 1735], [920, 1800], [1250, 1810], [1620, 1800],
      [1980, 1760], [2280, 1640], [2500, 1430], [2570, 1160],
      [2480, 900], [2250, 760], [1960, 760], [1700, 680],
      [1440, 480], [1120, 360], [800, 400], [540, 580],
      [360, 840], [300, 1120], [330, 1400], [450, 1600],
    ],
    pads: [[0.08, -30], [0.30, 34], [0.52, -22], [0.74, 26]],
    hazards: [
      { type: 'oil', frac: 0.20, lat: -46, r: 52 },
      { type: 'ramp', frac: 0.38, lat: 0, r: 48 },
      { type: 'oil', frac: 0.64, lat: 40, r: 48 },
      { type: 'barrier', frac: 0.82, lat: 0, amp: 52, osc: 1.5, phase: 0.6, r: 28 },
    ],
  }),
  Object.freeze({
    id: 'tunnel',
    no: 3,
    name: '星港隧道',
    en: 'STARPORT TUNNEL',
    desc: '更窄的连续弯道与星港隧道：路障、跳台与油渍交错，高手向',
    stars: 4,
    half: 102,
    startTarget: [1260, 1805],
    theme: { road: '#0e1a24', road2: '#071016', glow: '#ffd24a', accent: '#b07cff', sky: '#05101a', fog: '#12283a' },
    control: [
      [780, 1730], [1060, 1800], [1380, 1810], [1680, 1760],
      [1940, 1640], [2130, 1450], [2200, 1220], [2170, 980],
      [2030, 780], [1810, 680], [1580, 700], [1380, 620],
      [1180, 460], [920, 420], [680, 500], [480, 660],
      [360, 860], [340, 1100], [390, 1360], [520, 1580],
    ],
    pads: [[0.06, 24], [0.28, -28], [0.66, 26], [0.95, -18]],
    hazards: [
      { type: 'ramp', frac: 0.17, lat: 0, r: 44 },
      { type: 'oil', frac: 0.35, lat: 34, r: 44 },
      { type: 'barrier', frac: 0.55, lat: 0, amp: 42, osc: 1.9, phase: 0, r: 26 },
      { type: 'ramp', frac: 0.72, lat: -12, r: 42 },
      { type: 'barrier', frac: 0.86, lat: 0, amp: 36, osc: 1.6, phase: 2.1, r: 26 },
    ],
  }),
]);

export const TRACK_CONTROL = Object.freeze(TRACK_DEFS[0].control.map((p) => Object.freeze(p)));
export const START_TARGET = Object.freeze([...TRACK_DEFS[0].startTarget]);
const N_PHYS = 440;
const N_RENDER = 180;

/* ============================ 三种车型 ============================ */
export const CAR_TYPES = Object.freeze([
  Object.freeze({
    id: 'vortex',
    name: '疾风',
    en: 'VORTEX',
    desc: '均衡：没有短板的全能车',
    color: '#ff8a3d',
    stars: 2,
    top: 1,
    accel: 1,
    charge: 1,
    turn: 1,
    nitro: 1,
  }),
  Object.freeze({
    id: 'nightblade',
    name: '夜刃',
    en: 'NIGHTBLADE',
    desc: '漂移攒氮 +25%、漂移转向 +8%，极速略低',
    color: '#b07cff',
    stars: 3,
    top: 0.97,
    accel: 0.98,
    charge: 1.25,
    turn: 1.08,
    nitro: 1.08,
  }),
  Object.freeze({
    id: 'thunder',
    name: '雷暴',
    en: 'THUNDER',
    desc: '加速 +14%、氮气 +16%，极速略低',
    color: '#ffd24a',
    stars: 3,
    top: 0.99,
    accel: 1.14,
    charge: 0.95,
    turn: 1,
    nitro: 1.16,
  }),
]);

// ---- 手感参数（与旧版一致，车型倍率在运行时乘上去） ----
const ENGINE_ACCEL = 700;
const BOOST_EXTRA_ACCEL = 620;
const BRAKE_DECEL = 1300;
const COAST_DRAG = 0.72;
const ROLL_DRAG = 0.1;
const OVERSPEED_DECEL = 430;
const TURN_RATE = 1.82;
const TURN_SPEED_REF = 110;
const TURN_HIGH_DAMP = 0.44;
const STEER_RESPONSE = 16;
const GRIP = 8.2;
const DRIFT_GRIP = 2.8;
const DRIFT_TURN_MULT = 1.85;
const DRIFT_TOP_MULT = 1.03;
const DRIFT_MIN_SPEED = 130;
const DRIFT_MIN_STEER = 0.2;
const DRIFT_CHARGE_RATE = 0.8;
const MAX_SLIP_RATIO = 0.9;
const WALL_RESTITUTION = 0.22;
const WALL_SLOW_MIN = 0.15;
const WALL_SLOW_MAX = 0.32;
const CAR_RESTITUTION = 0.35;
const WALL_EVENT_COOLDOWN_MS = 160;
const WALL_COUNT_COOLDOWN_MS = 420;
const CAR_EVENT_COOLDOWN_MS = 220;
const MAX_TICK_DT = 100;
const MAX_SUBSTEP_MS = 8;
const TIME_EPS = 1e-6;
const GATE_EPS = 1e-4;

// ---- Season 2 机关 / 连击 ----
const OIL_MS = 900;
const OIL_COOLDOWN_MS = 1500;
const OIL_GRIP_MULT = 0.24;
const OIL_CHARGE_MULT = 0.5;
const OIL_TOP_MULT = 0.95;
const RAMP_AIR_MS = 650;
const RAMP_BOOST_MS = 700;
const RAMP_COOLDOWN_MS = 1600;
const BARRIER_COOLDOWN_MS = 520;
const WALL_RIDE_GAP = 34;
const WALL_RIDE_CHARGE_MULT = 1.28;
const COMBO_BREAK_COOLDOWN_MS = 260;

const SPEED_TO_KMH = 0.7;
const TAU = Math.PI * 2;

/** 手感参数（导出给测试 / 自动驾驶调试 / 数值校验用，运行时以本文件常量为准）。 */
export const NEON_DRIFT_HANDLING = Object.freeze({
  engineAccel: ENGINE_ACCEL,
  boostExtraAccel: BOOST_EXTRA_ACCEL,
  brakeDecel: BRAKE_DECEL,
  turnRate: TURN_RATE,
  turnSpeedRef: TURN_SPEED_REF,
  turnHighDamp: TURN_HIGH_DAMP,
  steerResponse: STEER_RESPONSE,
  grip: GRIP,
  driftGrip: DRIFT_GRIP,
  driftTurnMult: DRIFT_TURN_MULT,
  driftTopMult: DRIFT_TOP_MULT,
  driftMinSpeed: DRIFT_MIN_SPEED,
  driftMinSteer: DRIFT_MIN_STEER,
  driftChargeRate: DRIFT_CHARGE_RATE,
  maxSlipRatio: MAX_SLIP_RATIO,
  wallRestitution: WALL_RESTITUTION,
  carRestitution: CAR_RESTITUTION,
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const r4 = (v) => Math.round(v * 10000) / 10000;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function wrapAngle(a) {
  let x = a % TAU;
  if (x > Math.PI) x -= TAU;
  if (x <= -Math.PI) x += TAU;
  return x;
}
// 最短角差（-π..π）
function angleDiff(a, b) {
  let d = (a - b) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}
const ROMAN = ['—', 'Ⅰ', 'Ⅱ', 'Ⅲ'];

/* ============================ 赛道几何 ============================ */
function crPoint(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    0.5 *
      (2 * p1[0] +
        (-p0[0] + p2[0]) * t +
        (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
        (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 *
      (2 * p1[1] +
        (-p0[1] + p2[1]) * t +
        (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
        (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

function catmullClosed(ctrl, perSeg = 48) {
  const n = ctrl.length;
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const p0 = ctrl[(i - 1 + n) % n];
    const p1 = ctrl[i];
    const p2 = ctrl[(i + 1) % n];
    const p3 = ctrl[(i + 2) % n];
    for (let k = 0; k < perSeg; k += 1) out.push(crPoint(p0, p1, p2, p3, k / perSeg));
  }
  return out;
}

function resampleClosed(poly, count) {
  const n = poly.length;
  const segLen = new Array(n);
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segLen[i] = d;
    total += d;
  }
  const step = total / count;
  const pts = new Array(count);
  let seg = 0;
  let acc = 0;
  for (let k = 0; k < count; k += 1) {
    const target = k * step;
    while (seg < n - 1 && acc + segLen[seg] < target) {
      acc += segLen[seg];
      seg += 1;
    }
    const a = poly[seg];
    const b = poly[(seg + 1) % n];
    const t = segLen[seg] > 1e-9 ? (target - acc) / segLen[seg] : 0;
    pts[k] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  return { pts, len: total };
}

function buildSamples(def, count) {
  const dense = catmullClosed(def.control, 48);
  const rs = resampleClosed(dense, count);
  const target = def.startTarget;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < count; i += 1) {
    const dx = rs.pts[i][0] - target[0];
    const dy = rs.pts[i][1] - target[1];
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  // 把起点旋转到索引 0：之后 s=0 就是起跑线
  const pts = rs.pts.slice(best).concat(rs.pts.slice(0, best));
  return { pts, len: rs.len };
}

const TRACK_CACHE = new Map();
let TRACK_SNAP_JSON = [];

/** 构建赛道几何（物理采样 + 渲染采样 + 加速带 + 机关 + 发车点）；支持 trackId 0/1/2 或 id 字符串。 */
export function buildTrack(trackId = 0) {
  let idx = 0;
  if (typeof trackId === 'string') {
    const f = TRACK_DEFS.findIndex((d) => d.id === trackId);
    idx = f >= 0 ? f : 0;
  } else if (isNum(trackId)) {
    idx = clamp(Math.floor(trackId), 0, TRACK_DEFS.length - 1);
  }
  if (TRACK_CACHE.has(idx)) return TRACK_CACHE.get(idx);
  const def = TRACK_DEFS[idx];
  const phys = buildSamples(def, N_PHYS);
  const render = buildSamples(def, N_RENDER);
  const L = phys.len;
  const step = L / N_PHYS;

  function sampleAt(s) {
    let x = ((s % L) + L) % L;
    const f = x / step;
    const i0 = Math.floor(f) % N_PHYS;
    const i1 = (i0 + 1) % N_PHYS;
    const t = f - Math.floor(f);
    const p0 = phys.pts[i0];
    const p1 = phys.pts[i1];
    const x0 = p0[0] + (p1[0] - p0[0]) * t;
    const y0 = p0[1] + (p1[1] - p0[1]) * t;
    // 用相邻采样点取平滑切线
    const a = phys.pts[(i0 - 1 + N_PHYS) % N_PHYS];
    const b = phys.pts[(i1 + 1) % N_PHYS];
    const tx0 = b[0] - a[0];
    const ty0 = b[1] - a[1];
    const tl = Math.hypot(tx0, ty0) || 1;
    const tx = tx0 / tl;
    const ty = ty0 / tl;
    return { x: x0, y: y0, tx, ty, nx: -ty, ny: tx, angle: Math.atan2(ty, tx) };
  }

  function offsetPoint(s, lateral) {
    const c = sampleAt(s);
    return { x: c.x + c.nx * lateral, y: c.y + c.ny * lateral, angle: c.angle, c };
  }

  const pads = def.pads.map(([frac, lateral], index) => {
    const o = offsetPoint(frac * L, lateral);
    return { index, x: o.x, y: o.y, angle: o.angle, s: frac * L, lateral };
  });

  const hazards = def.hazards.map((h, index) => {
    const o = offsetPoint(h.frac * L, h.lat);
    return {
      index,
      type: h.type,
      s: h.frac * L,
      lat: h.lat,
      amp: h.amp || 0,
      osc: h.osc || 0,
      phase: h.phase || 0,
      r: h.r,
      x: o.x,
      y: o.y,
      angle: o.angle,
      nx: o.c.nx,
      ny: o.c.ny,
    };
  });

  const startS = L - C.startBack;
  const grids = [0, 1].map((slot) => {
    const lateral = slot === 0 ? -C.startLateral : C.startLateral;
    const o = offsetPoint(startS, lateral);
    return { x: o.x, y: o.y, angle: o.angle, s: startS, lateral };
  });

  // 最近中心线投影（物理采样，等距）
  function project(x, y) {
    let bestD = Infinity;
    let bi = 0;
    let bt = 0;
    for (let i = 0; i < N_PHYS; i += 1) {
      const a = phys.pts[i];
      const b = phys.pts[(i + 1) % N_PHYS];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      let t = l2 > 1e-9 ? ((x - a[0]) * dx + (y - a[1]) * dy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = a[0] + dx * t;
      const qy = a[1] + dy * t;
      const ex = x - qx;
      const ey = y - qy;
      const d = ex * ex + ey * ey;
      if (d < bestD) {
        bestD = d;
        bi = i;
        bt = t;
      }
    }
    const a = phys.pts[bi];
    const b = phys.pts[(bi + 1) % N_PHYS];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dl = Math.hypot(dx, dy) || 1;
    const tx = dx / dl;
    const ty = dy / dl;
    const nx = -ty;
    const ny = tx;
    const qx = a[0] + dx * bt;
    const qy = a[1] + dy * bt;
    return {
      s: (bi + bt) * step,
      x: qx,
      y: qy,
      tx,
      ty,
      nx,
      ny,
      dist: Math.sqrt(bestD),
      lat: (x - qx) * nx + (y - qy) * ny,
    };
  }

  // 移动路障在 elapsedMs 时刻的位置
  function hazardPos(h, elapsedMs) {
    if (h.type !== 'barrier') return { x: h.x, y: h.y };
    const lateral = h.lat + h.amp * Math.sin(h.phase + (elapsedMs / 1000) * h.osc);
    const o = offsetPoint(h.s, lateral);
    return { x: o.x, y: o.y, lateral };
  }

  const t = {
    index: idx,
    id: def.id,
    no: def.no,
    name: def.name,
    en: def.en,
    desc: def.desc,
    stars: def.stars,
    half: def.half,
    theme: def.theme,
    w: C.worldW,
    h: C.worldH,
    phys,
    render,
    len: L,
    step,
    pads,
    hazards,
    startS,
    grids,
    sampleAt,
    offsetPoint,
    project,
    hazardPos,
  };
  TRACK_CACHE.set(idx, t);
  return t;
}

function buildTrackSnapshot(t) {
  const flat = new Array(t.render.pts.length * 2);
  for (let i = 0; i < t.render.pts.length; i += 1) {
    flat[i * 2] = Math.round(t.render.pts[i][0]);
    flat[i * 2 + 1] = Math.round(t.render.pts[i][1]);
  }
  return {
    i: t.index,
    id: t.id,
    n: t.name,
    e: t.en,
    half: t.half,
    stars: t.stars,
    w: C.worldW,
    h: C.worldH,
    len: Math.round(t.len),
    pts: flat,
    pads: t.pads.map((p) => [Math.round(p.x), Math.round(p.y), r3(p.angle)]),
    start: [Math.round(t.grids[0].x), Math.round(t.grids[0].y), r3(t.grids[0].angle)],
    hazards: t.hazards.map((h) =>
      h.type === 'barrier'
        ? { t: 'barrier', s: r1(h.s), lat: h.lat, amp: h.amp, o: h.osc, ph: h.phase, r: h.r }
        : { t: h.type, x: Math.round(h.x), y: Math.round(h.y), r: h.r, a: r3(h.angle) },
    ),
    theme: { ...t.theme },
  };
}

TRACK_SNAP_JSON = TRACK_DEFS.map((_, i) => JSON.stringify(buildTrackSnapshot(buildTrack(i))));
const TRACK_META_SNAP = TRACK_DEFS.map((d, i) => ({
  i,
  id: d.id,
  n: d.name,
  e: d.en,
  d: d.desc,
  s: d.stars,
  h: d.half,
  c: d.theme.glow,
  c2: d.theme.accent,
}));
const CAR_META_SNAP = CAR_TYPES.map((c, i) => ({
  i,
  id: c.id,
  n: c.name,
  e: c.en,
  d: c.desc,
  c: c.color,
  s: c.stars,
}));
const TRACK_SNAP_READY = TRACK_SNAP_JSON.map((s) => JSON.parse(s));

/* ============================ 车辆 & 比赛 ============================ */
function makeCar(slot, typeIdx, trk) {
  const grid = trk.grids[slot];
  const startProj = trk.project(grid.x, grid.y);
  const s = startProj.s;
  const type = clamp(Math.floor(isNum(typeIdx) ? typeIdx : 0), 0, CAR_TYPES.length - 1);
  return {
    slot,
    type,
    x: grid.x,
    y: grid.y,
    a: grid.angle,
    vx: 0,
    vy: 0,
    steer: 0,
    in: { throttle: 0, brake: 0, steer: 0, drift: false },
    lastInputAt: 0,
    drifting: false,
    driftHeldPrev: false,
    charge: 0,
    driftEarned: 0,
    boostMs: 0,
    boostKind: '',
    // 连击 / 氮气档 / 机关
    combo: 0,
    maxCombo: 0,
    gear: 1,
    maxGear: 1,
    driftScore: 0,
    nitroGearMax: 0,
    wallRideMs: 0,
    wallGap: 1e9,
    oilMs: 0,
    airMs: 0,
    // 赛程
    s,
    prevS: s,
    u: -C.startBack, // 相对起跑线的连续里程（两车都从 -startBack 起算，保证完全公平）
    laps: 0,
    nextGateIdx: 0,
    lapStartMs: 0,
    lapTimes: [],
    bestLapMs: 0,
    finished: false,
    finishMs: 0,
    finishOrder: 0,
    // 统计
    driftCount: 0,
    nitroCount: 0,
    padCount: 0,
    wallCount: 0,
    carHitCount: 0,
    oilCount: 0,
    rampCount: 0,
    barrierHitCount: 0,
    maxSpeed: 0,
    padAt: trk.pads.map(() => -1e9),
    lastWallEventAt: -1e9,
    lastWallCountAt: -1e9,
    lastOilAt: -1e9,
    lastRampAt: -1e9,
    lastBarrierAt: -1e9,
  };
}

/**
 * 创建一局霓虹漂移。返回契约接口 input/tick/snapshot/events/result，
 * 并暴露 state / cars / track（白盒测试 / 调试；服务器不会下发）。
 */
export function createNeonDrift(ctx = {}) {
  const rng = typeof ctx.rng === 'function' ? ctx.rng : Math.random;
  const pick = (n) => Math.min(n - 1, Math.floor(rng() * n));

  let track = buildTrack(0);
  let trackSnap = TRACK_SNAP_READY[0];
  const cars = [makeCar(0, 0, track), makeCar(1, 0, track)];

  const g = {
    phase: 'racing', // racing | finished
    elapsedMs: 0,
    goSent: false,
    winner: null,
    timedOut: false,
    finishMs: 0,
    ranks: [0, 1],
    events: [],
    resultData: null,
    finalWarned: false,
    lastTickSec: 10,
    lastCarEventAt: -1e9,
    finishCount: 0,
    // Season 2
    trackId: 0,
    driveTouched: false,
    grid: {
      active: false,
      left: 0,
      picks: [null, null],
      carPicks: [null, null],
      locked: [false, false],
    },
  };

  function emit(type, data = {}) {
    g.events.push({ ...data, type });
  }

  function rawRank() {
    const order = [0, 1].sort((i, j) => {
      const a = cars[i];
      const b = cars[j];
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished && b.finished && Math.abs(a.u - b.u) > 1e-9) return b.u - a.u;
      if (Math.abs(a.u - b.u) > 1e-9) return b.u - a.u;
      return i - j;
    });
    order.forEach((slot, idx) => {
      g.ranks[slot] = idx;
    });
  }

  function carTypeIdxFor(slot) {
    const v = g.grid.carPicks[slot];
    return v == null ? 0 : clamp(Math.floor(v), 0, CAR_TYPES.length - 1);
  }

  // 重建两车（选道期换赛道/换车型 / 开赛时）；保持 cars 数组引用不变
  function rebuildCars() {
    cars[0] = makeCar(0, carTypeIdxFor(0), track);
    cars[1] = makeCar(1, carTypeIdxFor(1), track);
  }

  function applyTrack(idx, rebuild = true) {
    g.trackId = idx;
    track = buildTrack(idx);
    trackSnap = TRACK_SNAP_READY[idx];
    if (rebuild) rebuildCars();
  }

  /* ---------- 选道 / 选车 ---------- */
  function normTrackPick(v) {
    if (typeof v === 'string') {
      const i = TRACK_DEFS.findIndex((d) => d.id === v);
      return i >= 0 ? i : null;
    }
    if (isNum(v)) {
      const i = Math.floor(v);
      if (i >= 0 && i < TRACK_DEFS.length) return i;
    }
    return null;
  }
  function normCarPick(v) {
    if (typeof v === 'string') {
      const i = CAR_TYPES.findIndex((c) => c.id === v);
      return i >= 0 ? i : null;
    }
    if (isNum(v)) {
      const i = Math.floor(v);
      if (i >= 0 && i < CAR_TYPES.length) return i;
    }
    return null;
  }

  function openGrid(slot, payload) {
    g.grid.active = true;
    g.grid.left = C.selectMs;
    g.grid.picks = [null, null];
    g.grid.carPicks = [null, null];
    g.grid.locked = [false, false];
    g.elapsedMs = 0;
    g.finishCount = 0;
    g.finalWarned = false;
    g.lastTickSec = 10;
    g.lastCarEventAt = -1e9;
    applyTrack(0, true);
    g.ranks = [0, 1];
    emit('grid-open', { left: C.selectMs, tracks: TRACK_DEFS.length, cars: CAR_TYPES.length });
    applySelect(slot, payload);
  }

  function applySelect(slot, payload) {
    let changed = false;
    let trackChanged = false;
    const tp = normTrackPick(payload.track);
    if (tp !== null && g.grid.picks[slot] !== tp) {
      g.grid.picks[slot] = tp;
      g.grid.locked[slot] = false;
      changed = true;
      trackChanged = true;
    }
    const cp = normCarPick(payload.car);
    if (cp !== null && g.grid.carPicks[slot] !== cp) {
      g.grid.carPicks[slot] = cp;
      g.grid.locked[slot] = false;
      changed = true;
    }
    if (payload.lock === true || payload.lock === 1) {
      if (!g.grid.locked[slot]) {
        g.grid.locked[slot] = true;
        changed = true;
      }
    }
    // 预览赛道：刚选的人优先；两人一致则用共同选择；否则用先选/当前已预览
    let preview = g.trackId;
    const p0 = g.grid.picks[0];
    const p1 = g.grid.picks[1];
    if (p0 != null && p0 === p1) preview = p0;
    else if (trackChanged) preview = tp;
    else if (p0 != null) preview = p0;
    else if (p1 != null) preview = p1;
    if (preview !== g.trackId) applyTrack(preview, true);
    else if (changed) rebuildCars();
    if (changed) {
      emit('grid-pick', {
        slot,
        track: g.grid.picks[slot] == null ? -1 : g.grid.picks[slot],
        car: g.grid.carPicks[slot] == null ? -1 : g.grid.carPicks[slot],
        locked: g.grid.locked[slot] ? 1 : 0,
      });
    }
    if (g.grid.locked[0] && g.grid.locked[1]) closeGrid('locked');
  }

  function closeGrid(reason) {
    if (!g.grid.active) return;
    const p0 = g.grid.picks[0];
    const p1 = g.grid.picks[1];
    let idx = 0;
    let by = 'random';
    if (p0 != null && p1 != null && p0 === p1) {
      idx = p0;
      by = 'both';
    } else if (p0 != null && p1 != null) {
      idx = rng() < 0.5 ? p0 : p1;
      by = 'random';
    } else if (p0 != null) {
      idx = p0;
      by = 'p0';
    } else if (p1 != null) {
      idx = p1;
      by = 'p1';
    } else {
      idx = pick(TRACK_DEFS.length);
      by = 'random';
    }
    applyTrack(idx, true);
    g.grid.active = false;
    g.grid.left = 0;
    g.elapsedMs = 0;
    g.finishCount = 0;
    g.goSent = true; // 不再补发 go（旧客户端不走选道，仍由首 tick 发 go）
    g.finalWarned = false;
    g.lastTickSec = 10;
    g.lastCarEventAt = -1e9;
    rawRank();
    emit('grid-close', {
      track: idx,
      by,
      reason,
      picks: [p0 == null ? -1 : p0, p1 == null ? -1 : p1],
      cars: [carTypeIdxFor(0), carTypeIdxFor(1)],
      name: track.name,
    });
  }

  /* ---------- 输入 ---------- */
  function unitValue(v) {
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (isNum(v)) return clamp(v, 0, 1);
    return null;
  }

  function input(slot, payload) {
    if (slot !== 0 && slot !== 1) return;
    if (g.phase === 'finished') return;
    try {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
      const type = payload.type;
      if (type === 'select' || type === 'grid') {
        if (g.grid.active) {
          applySelect(slot, payload);
        } else {
          // 只在开局窗口内、且双方都还没开始驾驶时才进入选道（旧客户端/旧测试永远不发 select）
          if (g.driveTouched || g.elapsedMs > C.selectWindowMs) return;
          // 没有任何合法字段的 select（坏数据）直接忽略，不打开选道
          const hasField =
            normTrackPick(payload.track) !== null ||
            normCarPick(payload.car) !== null ||
            payload.lock === true ||
            payload.lock === 1;
          if (!hasField) return;
          openGrid(slot, payload);
        }
        return;
      }
      if (type !== 'input' && type !== 'control') return;
      const car = cars[slot];
      let touched = false;
      const th = unitValue(payload.throttle);
      if (th !== null) {
        car.in.throttle = th;
        touched = true;
      }
      const br = unitValue(payload.brake);
      if (br !== null) {
        car.in.brake = br;
        touched = true;
      }
      if (isNum(payload.steer)) {
        car.in.steer = clamp(payload.steer, -1, 1);
        touched = true;
      }
      if (typeof payload.drift === 'boolean') {
        car.in.drift = payload.drift;
        touched = true;
      } else if (isNum(payload.drift)) {
        car.in.drift = payload.drift > 0.5;
        touched = true;
      }
      if (!touched) return;
      // 只有“真的在开”的输入才算驾驶（油门/刹车/转向/漂移）；新客户端在首帧前可能发过一帧全 0 的中性输入，
      // 旧客户端也可能这样，不能让它把选道资格顶掉。
      const meaningful =
        car.in.throttle > 0.2 || car.in.brake > 0.2 || Math.abs(car.in.steer) > 0.05 || car.in.drift === true;
      if (g.grid.active) {
        // 选道期间来真实驾驶输入：立刻结束选道（按当前选择开赛），不丢帧；中性输入直接忽略
        if (meaningful) closeGrid('drive-input');
        return;
      }
      if (meaningful) g.driveTouched = true;
      car.lastInputAt = g.elapsedMs;
    } catch {
      /* 坏对象（比如带抛错 getter）直接忽略，绝不影响服务器 */
    }
  }

  /* ---------- 提速 / 氮气 ---------- */
  function startBoost(car, ms, kind) {
    if (!(ms > 0)) return;
    car.boostMs = Math.max(car.boostMs, ms);
    if (kind) car.boostKind = kind;
  }

  function activateNitro(car) {
    const CT = CAR_TYPES[car.type] || CAR_TYPES[0];
    const power = clamp(car.charge, 0, 1);
    const gear = clamp(car.gear, 1, 3);
    car.charge = 0;
    const ms = (C.nitroBaseMs + C.nitroChargeMs * power) * CT.nitro * (1 + 0.16 * (gear - 1));
    startBoost(car, ms, 'nitro');
    car.nitroCount += 1;
    if (gear > car.nitroGearMax) car.nitroGearMax = gear;
    emit('nitro', {
      by: car.slot,
      power: r2(power),
      ms: Math.round(ms),
      gear,
      x: r1(car.x),
      y: r1(car.y),
    });
  }

  /* ---------- 连击 / 断连 ---------- */
  function breakCombo(car, reason) {
    if (car.combo <= 0 && car.gear <= 1) return;
    const prevCombo = car.combo;
    const prevGear = car.gear;
    car.combo = 0;
    car.gear = 1;
    car.wallRideMs = 0;
    emit('combo-break', {
      by: car.slot,
      reason,
      combo: prevCombo,
      gear: prevGear,
      x: r1(car.x),
      y: r1(car.y),
    });
  }

  /* ---------- 车辆物理（一个子步） ---------- */
  function stepCar(car, sdt) {
    const now = g.elapsedMs;
    const CT = CAR_TYPES[car.type] || CAR_TYPES[0];
    const stale = now - car.lastInputAt > C.inputTimeoutMs;
    const throttle = stale ? 0 : car.in.throttle;
    const brake = stale ? 0 : car.in.brake;
    const steerTarget = stale ? 0 : car.in.steer;
    const driftHeld = stale ? false : car.in.drift;
    const oily = car.oilMs > 0;
    if (oily) car.oilMs = Math.max(0, car.oilMs - sdt * 1000);
    const airborne = car.airMs > 0;
    if (airborne) car.airMs = Math.max(0, car.airMs - sdt * 1000);

    // 转向平滑
    const steerDelta = steerTarget - car.steer;
    const maxSteerDelta = STEER_RESPONSE * sdt;
    car.steer += clamp(steerDelta, -maxSteerDelta, maxSteerDelta);

    const hx = Math.cos(car.a);
    const hy = Math.sin(car.a);
    const rx = -hy;
    const ry = hx;
    let forward = car.vx * hx + car.vy * hy;
    let lateral = car.vx * rx + car.vy * ry;
    let speed = Math.hypot(forward, lateral);
    if (forward < 0) {
      forward = 0;
    }

    // 漂移判定（需要按住漂移、有一定速度并打方向）
    const driftActive =
      driftHeld && speed > DRIFT_MIN_SPEED && Math.abs(car.steer) > DRIFT_MIN_STEER && forward > 80;
    if (driftActive && !car.drifting) {
      car.drifting = true;
      emit('drift', { by: car.slot, on: true, x: r1(car.x), y: r1(car.y) });
    } else if (!driftActive && car.drifting) {
      car.drifting = false;
      emit('drift', { by: car.slot, on: false, x: r1(car.x), y: r1(car.y) });
    }

    // 松开漂移键：结算连击 / 漂移分，并把积攒的氮气按档位喷出去
    if (car.driftHeldPrev && !driftHeld) {
      if (car.driftEarned >= 0.08) {
        car.driftCount += 1;
        car.combo += 1;
        if (car.combo > car.maxCombo) car.maxCombo = car.combo;
        const prevGear = car.gear;
        car.gear = 1 + Math.min(2, Math.floor(car.combo / 2));
        if (car.gear > car.maxGear) car.maxGear = car.gear;
        const rideBonus = car.wallRideMs > 200 ? 18 : 0;
        const gainScore = Math.round(30 + car.driftEarned * 140 + (car.combo - 1) * 8 + rideBonus);
        car.driftScore += gainScore;
        emit('combo', {
          by: car.slot,
          combo: car.combo,
          gear: car.gear,
          score: gainScore,
          x: r1(car.x),
          y: r1(car.y),
        });
        if (car.gear !== prevGear) emit('gear', { by: car.slot, gear: car.gear, combo: car.combo });
      }
      car.driftEarned = 0;
      car.wallRideMs = 0;
      if (car.charge >= C.nitroMinCharge) activateNitro(car);
      else car.charge = Math.min(car.charge, C.nitroMinCharge - 0.0001);
    }
    car.driftHeldPrev = driftHeld;

    // 动力 / 刹车 / 阻力
    const boosting = car.boostMs > 0;
    const topSpeed =
      C.maxSpeed * CT.top * (boosting ? C.boostMult : 1) * (car.drifting ? DRIFT_TOP_MULT : 1) * (oily ? OIL_TOP_MULT : 1);
    if (throttle > 0) {
      const ratio = clamp(forward / topSpeed, 0, 1.2);
      const accel = ENGINE_ACCEL * CT.accel * (1 - Math.min(1, ratio)) + (boosting ? BOOST_EXTRA_ACCEL : 0);
      forward += accel * throttle * sdt;
    }
    if (brake > 0) {
      forward = Math.max(0, forward - BRAKE_DECEL * brake * sdt);
    }
    if (throttle <= 0 && brake <= 0) {
      forward -= forward * COAST_DRAG * sdt;
    }
    forward -= forward * ROLL_DRAG * sdt;
    if (forward > topSpeed) {
      forward = Math.max(topSpeed, forward - OVERSPEED_DECEL * sdt);
    }
    forward = Math.max(0, forward);

    // 横向抓地：普通状态很快回正，漂移状态保留侧滑；油渍上抓地大减
    const grip = (car.drifting ? DRIFT_GRIP : GRIP) * (oily ? OIL_GRIP_MULT : 1);
    lateral *= Math.exp(-grip * sdt);
    if (forward > 0) {
      const maxLat = forward * MAX_SLIP_RATIO;
      lateral = clamp(lateral, -maxLat, maxLat);
    } else {
      lateral *= 0.5;
    }
    // 合速度不超过当前极速（漂移的侧滑会占用一部分速度，不会白送速度）
    {
      const total = Math.hypot(forward, lateral);
      if (total > topSpeed) {
        const k = topSpeed / total;
        forward *= k;
        lateral *= k;
      }
    }

    // 转向：低速转不动，高速转向变钝；漂移时转得更快（车型有漂移转向倍率）
    // 低速时也允许踩油门打方向（被墙顶住 / 起步时能转出来，避免卡死）
    const speedNow = Math.max(Math.hypot(forward, lateral), throttle * 70);
    const steerFactor =
      Math.min(1, speedNow / TURN_SPEED_REF) * (1 - TURN_HIGH_DAMP * clamp(forward / C.maxSpeed, 0, 1.15));
    const yaw = car.steer * TURN_RATE * steerFactor * (car.drifting ? DRIFT_TURN_MULT * CT.turn : 1) * (oily ? 0.88 : 1);

    // 先按旧朝向合成世界速度，再转车头（速度矢量不跟着车头瞬间旋转 → 有惯性/侧滑）
    car.vx = forward * hx + lateral * rx;
    car.vy = forward * hy + lateral * ry;
    car.a = wrapAngle(car.a + yaw * sdt);

    // 积分位置
    car.x += car.vx * sdt;
    car.y += car.vy * sdt;

    const sp = Math.hypot(car.vx, car.vy);
    if (sp > car.maxSpeed) car.maxSpeed = sp;

    // 漂移积攒氮气；油渍上减半；擦墙不撞（离护栏近）额外 +28%
    if (car.drifting) {
      let gain = DRIFT_CHARGE_RATE * CT.charge * clamp(forward / C.maxSpeed, 0, 1.2) * Math.abs(car.steer) * sdt;
      if (oily) gain *= OIL_CHARGE_MULT;
      if (car.wallGap < WALL_RIDE_GAP) {
        gain *= WALL_RIDE_CHARGE_MULT;
        car.wallRideMs += sdt * 1000;
      }
      if (gain > 0) {
        const before = car.charge;
        car.charge = Math.min(1, car.charge + gain);
        car.driftEarned += car.charge - before;
      }
    }

    // 提速计时
    if (car.boostMs > 0) car.boostMs = Math.max(0, car.boostMs - sdt * 1000);
    void airborne;
  }

  /* ---------- 车车碰撞 ---------- */
  function collideCars() {
    const a = cars[0];
    const b = cars[1];
    if (a.airMs > 0 || b.airMs > 0) return; // 腾空越过对手
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let d = Math.hypot(dx, dy);
    const minD = C.collisionRadius * 2;
    if (d >= minD) return;
    if (d < 1e-4) {
      // 完全重叠：沿 a 的右方向分开
      dx = -Math.sin(a.a);
      dy = Math.cos(a.a);
      d = 1;
    }
    const nx = dx / d;
    const ny = dy / d;
    const overlap = minD - d;
    a.x -= nx * overlap * 0.5;
    a.y -= ny * overlap * 0.5;
    b.x += nx * overlap * 0.5;
    b.y += ny * overlap * 0.5;
    const rvx = b.vx - a.vx;
    const rvy = b.vy - a.vy;
    const vn = rvx * nx + rvy * ny; // < 0 = 互相靠近
    const power = Math.abs(vn);
    if (vn < 0) {
      const j = (-(1 + CAR_RESTITUTION) * vn) / 2;
      a.vx -= j * nx;
      a.vy -= j * ny;
      b.vx += j * nx;
      b.vy += j * ny;
    }
    if (power > 45) {
      const slow = 1 - clamp(power / 1400, 0.02, 0.12);
      a.vx *= slow;
      a.vy *= slow;
      b.vx *= slow;
      b.vy *= slow;
      if (g.elapsedMs - g.lastCarEventAt > CAR_EVENT_COOLDOWN_MS) {
        g.lastCarEventAt = g.elapsedMs;
        a.carHitCount += 1;
        b.carHitCount += 1;
        emit('car-hit', {
          x: r1((a.x + b.x) / 2),
          y: r1((a.y + b.y) / 2),
          power: Math.round(power),
          a: 0,
          b: 1,
        });
      }
      breakCombo(a, 'car');
      breakCombo(b, 'car');
    }
  }

  /* ---------- 护栏碰撞 ---------- */
  function collideWall(car) {
    let proj = track.project(car.x, car.y);
    const limit = track.half - C.carRadius;
    car.wallGap = limit - Math.abs(proj.lat);
    if (Math.abs(proj.lat) > limit) {
      const side = proj.lat >= 0 ? 1 : -1;
      const nx = proj.nx * side; // 指向护栏外侧
      const ny = proj.ny * side;
      const over = Math.abs(proj.lat) - limit;
      car.x -= nx * over;
      car.y -= ny * over;
      if (car.airMs > 0) {
        // 腾空：只做位置约束，不掉速、不打断连击
        return track.project(car.x, car.y);
      }
      const vOut = car.vx * nx + car.vy * ny;
      if (vOut > 0) {
        const tx = proj.tx;
        const ty = proj.ty;
        let vt = car.vx * tx + car.vy * ty;
        const impact = clamp(vOut / 380, WALL_SLOW_MIN, WALL_SLOW_MAX);
        vt *= 1 - impact;
        const vn = -vOut * WALL_RESTITUTION;
        car.vx = tx * vt + nx * vn;
        car.vy = ty * vt + ny * vn;
        car.boostMs = Math.max(0, car.boostMs - 260 * clamp(vOut / 380, 0.2, 1));
        if (vOut > 60 && g.elapsedMs - car.lastWallEventAt > WALL_EVENT_COOLDOWN_MS) {
          car.lastWallEventAt = g.elapsedMs;
          emit('wall-hit', {
            by: car.slot,
            x: r1(car.x + nx * C.carRadius),
            y: r1(car.y + ny * C.carRadius),
            power: Math.round(vOut),
          });
        }
        if (vOut > 85 && g.elapsedMs - car.lastWallCountAt > WALL_COUNT_COOLDOWN_MS) {
          car.lastWallCountAt = g.elapsedMs;
          car.wallCount += 1;
          breakCombo(car, 'wall');
        }
        proj = track.project(car.x, car.y);
      }
    }
    return proj;
  }

  /* ---------- 加速带 ---------- */
  function checkPads(car) {
    const pads = track.pads;
    for (let k = 0; k < pads.length; k += 1) {
      const pad = pads[k];
      if (g.elapsedMs - car.padAt[k] < C.padCooldownMs) continue;
      const dx = car.x - pad.x;
      const dy = car.y - pad.y;
      if (dx * dx + dy * dy > C.padRadius * C.padRadius) continue;
      car.padAt[k] = g.elapsedMs;
      car.padCount += 1;
      startBoost(car, C.padBoostMs, 'pad');
      emit('pad', {
        by: car.slot,
        index: k,
        x: r1(pad.x),
        y: r1(pad.y),
        ms: C.padBoostMs,
      });
    }
  }

  /* ---------- 机关：油渍 / 跳台 / 移动路障 ---------- */
  function checkHazards(car) {
    const hazards = track.hazards;
    if (!hazards.length) return;
    for (let k = 0; k < hazards.length; k += 1) {
      const h = hazards[k];
      if (h.type === 'oil') {
        if (g.elapsedMs - car.lastOilAt < OIL_COOLDOWN_MS) continue;
        const dx = car.x - h.x;
        const dy = car.y - h.y;
        const rr = h.r + C.carRadius * 0.5;
        if (dx * dx + dy * dy > rr * rr) continue;
        car.lastOilAt = g.elapsedMs;
        car.oilMs = Math.max(car.oilMs, OIL_MS);
        car.oilCount += 1;
        emit('oil', { by: car.slot, x: Math.round(h.x), y: Math.round(h.y) });
      } else if (h.type === 'ramp') {
        if (g.elapsedMs - car.lastRampAt < RAMP_COOLDOWN_MS) continue;
        const dx = car.x - h.x;
        const dy = car.y - h.y;
        const rr = h.r + C.carRadius * 0.5;
        if (dx * dx + dy * dy > rr * rr) continue;
        car.lastRampAt = g.elapsedMs;
        car.airMs = Math.max(car.airMs, RAMP_AIR_MS);
        car.rampCount += 1;
        startBoost(car, RAMP_BOOST_MS, 'ramp');
        emit('ramp', { by: car.slot, x: Math.round(h.x), y: Math.round(h.y), ms: RAMP_BOOST_MS, airMs: RAMP_AIR_MS });
      } else if (h.type === 'barrier') {
        if (g.elapsedMs - car.lastBarrierAt < BARRIER_COOLDOWN_MS) continue;
        const bp = track.hazardPos(h, g.elapsedMs);
        let dx = car.x - bp.x;
        let dy = car.y - bp.y;
        let d = Math.hypot(dx, dy);
        const minD = h.r + C.collisionRadius;
        if (d >= minD) continue;
        if (d < 1e-4) {
          dx = -Math.sin(car.a);
          dy = Math.cos(car.a);
          d = 1;
        }
        const nx = dx / d;
        const ny = dy / d;
        car.x = bp.x + nx * minD;
        car.y = bp.y + ny * minD;
        const vn = car.vx * nx + car.vy * ny;
        if (vn < 0) {
          const tx = -ny;
          const ty = nx;
          let vt = car.vx * tx + car.vy * ty;
          vt *= 0.72;
          const vn2 = -vn * 0.28;
          car.vx = tx * vt + nx * vn2;
          car.vy = ty * vt + ny * vn2;
        }
        car.boostMs = Math.max(0, car.boostMs - 280);
        car.lastBarrierAt = g.elapsedMs;
        car.barrierHitCount += 1;
        emit('barrier-hit', {
          by: car.slot,
          x: Math.round(car.x),
          y: Math.round(car.y),
          power: Math.round(Math.abs(vn)),
        });
        breakCombo(car, 'barrier');
      }
    }
  }

  /* ---------- 圈数 / 进度 / 完赛 ---------- */
  function updateProgress(car, proj) {
    const L = track.len;
    const s = proj.s;
    let ds = s - car.prevS;
    if (ds > L / 2) ds -= L;
    else if (ds < -L / 2) ds += L;
    car.prevS = s;
    car.s = s;
    car.u += ds;

    // 检查点按顺序推进；u 只增不减才会过点（倒车/掉头不会涨圈）
    while (car.nextGateIdx <= C.gatesPerLap * C.laps && car.u >= (car.nextGateIdx * L) / C.gatesPerLap - GATE_EPS) {
      const idx = car.nextGateIdx;
      car.nextGateIdx += 1;
      if (idx > 0 && idx % C.gatesPerLap === 0) {
        const lapNo = idx / C.gatesPerLap;
        const lapMs = g.elapsedMs - car.lapStartMs;
        car.lapStartMs = g.elapsedMs;
        car.lapTimes.push(lapMs);
        if (lapMs > 0 && (car.bestLapMs === 0 || lapMs < car.bestLapMs)) car.bestLapMs = lapMs;
        car.laps = lapNo;
        emit('lap', {
          by: car.slot,
          lap: lapNo,
          lapMs: Math.round(lapMs),
          bestLapMs: Math.round(car.bestLapMs),
        });
        if (lapNo >= C.laps && !car.finished) {
          car.finished = true;
          car.finishMs = g.elapsedMs;
          car.finishOrder = g.finishCount;
          g.finishCount += 1;
        }
      }
    }
    // 已经冲线但不在检查点循环里（理论上不会发生）：兜底
    if (!car.finished && car.u >= C.laps * L - GATE_EPS) {
      car.finished = true;
      car.finishMs = g.elapsedMs;
      car.laps = C.laps;
      car.finishOrder = g.finishCount;
      g.finishCount += 1;
    }
  }

  /* ---------- 结算 ---------- */
  function fmtLap(ms) {
    if (!(ms > 0)) return '--';
    return `${(ms / 1000).toFixed(2)}s`;
  }
  function fmtKmh(pxPerSec) {
    return `${Math.round(pxPerSec * SPEED_TO_KMH)} km/h`;
  }
  function gradeFor(car) {
    const raceLen = C.laps * track.len;
    const prog = clamp(car.u / raceLen, 0, 1);
    const value =
      prog * 60 +
      (car.finished ? 10 : 0) +
      car.driftScore / 60 +
      car.maxCombo * 2 +
      car.nitroCount * 0.8 -
      car.wallCount * 2.5 -
      car.carHitCount * 1.5 -
      car.barrierHitCount * 2;
    const clamped = clamp(Math.round(value), 0, 100);
    const grade = clamped >= 88 ? 'S' : clamped >= 72 ? 'A' : clamped >= 55 ? 'B' : 'C';
    return { grade, value: clamped };
  }
  function nitroText(car) {
    if (car.nitroCount <= 0) return '0 次';
    return `${car.nitroCount} 次 · ${ROMAN[Math.max(1, Math.min(3, car.nitroGearMax))]}档`;
  }

  function finishRace(winner, timedOut) {
    if (g.phase === 'finished') return;
    g.phase = 'finished';
    g.winner = winner === 0 || winner === 1 ? winner : null;
    g.timedOut = Boolean(timedOut);
    g.finishMs = g.elapsedMs;
    g.ranks = g.winner === 0 ? [0, 1] : g.winner === 1 ? [1, 0] : [0, 0];

    const [a, b] = cars;
    const raceLen = C.laps * track.len;
    const progA = clamp(a.u / raceLen, 0, 1);
    const progB = clamp(b.u / raceLen, 0, 1);
    const summary = `${a.laps} : ${b.laps}`;
    const gA = gradeFor(a);
    const gB = gradeFor(b);
    let mvp = g.winner;
    if (mvp === null) mvp = gA.value === gB.value ? null : gA.value > gB.value ? 0 : 1;
    const rows = [
      { label: '完成圈数', p1: String(a.laps), p2: String(b.laps) },
      { label: '最快圈速', p1: fmtLap(a.bestLapMs), p2: fmtLap(b.bestLapMs) },
      { label: '漂移次数', p1: String(a.driftCount), p2: String(b.driftCount) },
      { label: '最大连击', p1: String(a.maxCombo), p2: String(b.maxCombo) },
      { label: '漂移分数', p1: String(Math.round(a.driftScore)), p2: String(Math.round(b.driftScore)) },
      { label: '氮气使用', p1: nitroText(a), p2: nitroText(b) },
      { label: '最高速度', p1: fmtKmh(a.maxSpeed), p2: fmtKmh(b.maxSpeed) },
      { label: '评价', p1: `${gA.grade} · ${gA.value}`, p2: `${gB.grade} · ${gB.value}` },
    ];
    g.resultData = {
      winner: g.winner,
      reason: 'finished',
      stats: {
        summary,
        rows,
        // 结构化字段（游戏自用 / 调试 / 客户端高光）
        trackId: track.id,
        trackName: track.name,
        carIds: [CAR_TYPES[a.type].id, CAR_TYPES[b.type].id],
        laps: [a.laps, b.laps],
        progress: [r4(progA), r4(progB)],
        bestLaps: [Math.round(a.bestLapMs), Math.round(b.bestLapMs)],
        lapTimes: [a.lapTimes.map((v) => Math.round(v)), b.lapTimes.map((v) => Math.round(v))],
        drifts: [a.driftCount, b.driftCount],
        nitros: [a.nitroCount, b.nitroCount],
        pads: [a.padCount, b.padCount],
        walls: [a.wallCount, b.wallCount],
        carHits: [a.carHitCount, b.carHitCount],
        maxSpeeds: [Math.round(a.maxSpeed), Math.round(b.maxSpeed)],
        combos: [a.maxCombo, b.maxCombo],
        driftScores: [Math.round(a.driftScore), Math.round(b.driftScore)],
        gears: [a.maxGear, b.maxGear],
        nitroGears: [a.nitroGearMax, b.nitroGearMax],
        grades: [gA.grade, gB.grade],
        gradeValues: [gA.value, gB.value],
        oils: [a.oilCount, b.oilCount],
        ramps: [a.rampCount, b.rampCount],
        barrierHits: [a.barrierHitCount, b.barrierHitCount],
        mvp,
        durationMs: Math.round(g.elapsedMs),
        raceMs: C.raceMs,
        timedOut: g.timedOut,
        finishMs: [a.finished ? Math.round(a.finishMs) : null, b.finished ? Math.round(b.finishMs) : null],
      },
    };
    emit('finish', { winner: g.winner, timedOut: g.timedOut, reason: 'finished' });
  }

  function resolveFinish() {
    const finished = cars.filter((c) => c.finished);
    if (finished.length === 0) return;
    let winner = null;
    if (finished.length === 1) {
      winner = finished[0].slot;
    } else {
      // 同一子步内双双冲线：越过终点线更多者胜；完全同时则平局
      const diff = cars[0].u - cars[1].u;
      if (Math.abs(diff) > 1e-6) winner = diff > 0 ? 0 : 1;
    }
    finishRace(winner, false);
  }

  /* ---------- 每个子步 ---------- */
  function substep(sdt) {
    g.elapsedMs += sdt * 1000;
    stepCar(cars[0], sdt);
    stepCar(cars[1], sdt);
    collideCars();
    const projA = collideWall(cars[0]);
    const projB = collideWall(cars[1]);
    checkPads(cars[0]);
    checkPads(cars[1]);
    checkHazards(cars[0]);
    checkHazards(cars[1]);
    updateProgress(cars[0], projA);
    updateProgress(cars[1], projB);
    if (cars[0].finished || cars[1].finished) {
      resolveFinish();
      return false; // 停止本 tick 剩余子步
    }
    return true;
  }

  /* ---------- tick ---------- */
  function tick(dtMs) {
    if (g.phase === 'finished') return;
    if (typeof dtMs !== 'number' || !Number.isFinite(dtMs) || dtMs <= 0) return;
    let dt = dtMs;
    if (dt > MAX_TICK_DT) dt = MAX_TICK_DT;

    if (!g.goSent) {
      g.goSent = true;
      emit('go', { at: 0 });
    }

    // 选道阶段：赛车原地等待、比赛时钟暂停，只走 4 秒选道倒计时
    if (g.grid.active) {
      g.grid.left -= dt;
      if (g.grid.left <= 0) closeGrid('timeout');
      return;
    }

    const steps = Math.max(1, Math.ceil(dt / MAX_SUBSTEP_MS));
    const sdt = dt / steps / 1000;
    let running = true;
    for (let i = 0; i < steps && running; i += 1) {
      running = substep(sdt);
    }
    if (g.phase === 'finished') {
      return;
    }

    // 100 秒到点：按完成圈数 → 赛道进度判定
    if (g.elapsedMs >= C.raceMs - TIME_EPS) {
      let winner = null;
      const [a, b] = cars;
      if (a.laps !== b.laps) winner = a.laps > b.laps ? 0 : 1;
      else if (Math.abs(a.u - b.u) > 1e-6) winner = a.u > b.u ? 0 : 1;
      finishRace(winner, true);
      return;
    }

    // 最后 10 秒提示
    const left = C.raceMs - g.elapsedMs;
    if (!g.finalWarned && left <= 10_000 + TIME_EPS) {
      g.finalWarned = true;
      g.lastTickSec = 10;
      emit('final10', { left: 10 });
    }
    if (g.finalWarned) {
      const sec = Math.ceil(Math.max(0, left) / 1000);
      if (sec < g.lastTickSec) {
        g.lastTickSec = sec;
        if (sec >= 1 && sec <= 9) emit('tick', { left: sec });
      }
    }

    rawRank();
  }

  /* ---------- 快照 ---------- */
  function snapshot() {
    const L = track.len;
    const raceLen = C.laps * L;
    const grid = {
      open: g.grid.active ? 1 : 0,
      left: Math.max(0, Math.round(g.grid.left)),
      track: g.trackId,
      picks: [g.grid.picks[0] == null ? -1 : g.grid.picks[0], g.grid.picks[1] == null ? -1 : g.grid.picks[1]],
      carPicks: [g.grid.carPicks[0] == null ? -1 : g.grid.carPicks[0], g.grid.carPicks[1] == null ? -1 : g.grid.carPicks[1]],
      locked: [g.grid.locked[0] ? 1 : 0, g.grid.locked[1] ? 1 : 0],
    };
    return {
      v: 1,
      phase: g.phase,
      elapsed: Math.round(g.elapsedMs),
      left: Math.max(0, Math.round(C.raceMs - g.elapsedMs)),
      raceMs: C.raceMs,
      laps: C.laps,
      players: cars.map((car) => ({
        x: r1(car.x),
        y: r1(car.y),
        a: r3(car.a),
        speed: r1(Math.hypot(car.vx, car.vy)),
        lap: car.laps,
        prog: r4(clamp(car.u / raceLen, 0, 1)),
        rank: g.ranks[car.slot],
        charge: r2(car.charge),
        boost: Math.round(car.boostMs),
        drifting: car.drifting ? 1 : 0,
        finished: car.finished ? 1 : 0,
        lapTime: Math.round(car.finished ? (car.lapTimes.length ? car.lapTimes[car.lapTimes.length - 1] : 0) : Math.max(0, g.elapsedMs - car.lapStartMs)),
        bestLap: Math.round(car.bestLapMs),
        combo: car.combo,
        gear: car.gear,
        driftScore: Math.round(car.driftScore),
        car: car.type,
        air: Math.round(car.airMs),
        oil: Math.round(car.oilMs),
      })),
      track: JSON.parse(JSON.stringify(trackSnap)),
      grid,
      tracks: TRACK_META_SNAP.map((t) => ({ ...t })),
      carTypes: CAR_META_SNAP.map((c) => ({ ...c })),
    };
  }

  function events() {
    if (!g.events.length) return [];
    const out = g.events;
    g.events = [];
    return out;
  }

  function result() {
    return g.resultData;
  }

  rawRank();

  return {
    // 契约接口
    input,
    tick,
    snapshot,
    events,
    result,
    // 白盒 / 调试（track 用 getter：选道换赛道后仍能读到当前赛道）
    state: g,
    cars,
    get track() {
      return track;
    },
    rules: C,
  };
}

export default {
  id: 'neon-drift',
  title: '霓虹漂移',
  tickRate: C.tickRate,
  create(ctx) {
    return createNeonDrift(ctx);
  },
};
