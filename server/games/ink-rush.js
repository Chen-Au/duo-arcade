// 墨潮对决 INK RUSH · Season 2「深水夜街」 — 服务端权威逻辑
//
// 旧规则（保留）：60 秒涂地战；先到 65% 提前胜；60 秒墨多者胜；平局 10 秒加时；加时仍平为平局。
// Season 2 新系统：
//   1) 武器/特殊墨弹：每人每局可部署一次（键 1/2/3 或手机按钮，输入 {type:'weapon', w}）——
//      1 狙击墨弹（6 发，高速远射 + 沿途拖墨 + 大墨斑）、2 散弹墨枪（8 发，5 粒扇形近距）、
//      3 滚刷（8 秒持续刷地 + 近身击退）；用尽自动回到速射枪，不可再用第二次。
//   2) 三张随机地图（用注入 rng 的首个随机数选择；rng=0.5 恒为经典「霓虹主场」，旧测试/经典局不变）：
//      0 霓虹主场（原布局）/ 1 墨泉回廊（四块掩体 + 两处墨泉：站近可认领，喷发按归属者颜色涂地）/
//      2 传送带码头（四块掩体 + 上下两条反向传送带）。
//   3) 中立目标「墨核」：6 秒时在球场中央激活，站进光环推进归属，占领后每 0.9 秒以归属者颜色脉冲涂地
//      （半径 155），并让归属者冲刺/墨爆冷却回复 +35%；对手可推回中立再夺取。
//   4) 连涂（Ink Chain）：涂出新格累积连涂（每 10 格 +1，上限 12；2.6 秒没有新涂或被打断则清零）；
//      连涂越高，冲刺/墨爆冷却回复越快（每层 +5%）。只影响冷却，不改变移动/涂地几何。
//
// 事件：经典地图上只发旧事件（旧测试的 knownEvents 白名单保持成立）；新事件仅在对应新系统被触发时出现：
//   weapon / weapon-end / brush / brush-hit（新武器）；vent / vent-erupt（仅墨泉地图）。
//   连涂、墨核走快照字段（players[].ch、core、vents、map、players[].w/wa/ws/f），不额外发事件。
//
// 只依赖累计 tick 时间，不读 wall clock，地图之外不消耗随机数（完全确定性）。

const TICK_RATE = 30;
const DURATION_MS = 60_000;
const OVERTIME_MS = 10_000;
const EARLY_WIN_PCT = 65;

const ARENA_W = 1600;
const ARENA_H = 1000;

// 网格：64 × 40，每格 25 × 25 单位；2 bit/格（0 空、1 P1、2 P2、3 掩体）。
const GW = 64;
const GH = 40;
const CELL = 25;
const TOTAL_CELLS = GW * GH;
const GRID_BYTES = Math.ceil(TOTAL_CELLS / 4);

const PLAYER_RADIUS = 26;
const SPAWN = [
  { x: 260, y: 500, a: 0 },
  { x: 1340, y: 500, a: Math.PI },
];
const SPAWN_INK_RADIUS = 46;

// ---------- 旧基础数值（经典速射枪 / 冲刺 / 墨爆；旧测试依赖） ----------
const MOVE_SPEED = 310; // 单位/秒
const SLOW_FACTOR = 0.45;
const SLOW_MS = 550;

const DASH_SPEED = 1250;
const DASH_MS = 150;
const DASH_CD_MS = 2400;
const DASH_TRAIL_RADIUS = 36;

const BURST_CD_MS = 9000;
const BURST_RADIUS = 170;
const BURST_RANGE = 230;
const BURST_IMPULSE = 560;
const BURST_SLOW_MS = 500;

const FIRE_INTERVAL_MS = 140;
const BULLET_SPEED = 900;
const BULLET_RADIUS = 13;
const BULLET_LIFE_S = 1.35;
const BULLET_SPLAT_RADIUS = 100;
const HIT_SPLAT_RADIUS = 112;
const EXPIRED_SPLAT_RADIUS = 60;
const MAX_BULLETS_PER_PLAYER = 8;

const KNOCK_IMPULSE = 420;
const KNOCK_DECAY = 8; // 每秒指数衰减
const TRAIL_RADIUS = 36;
const TRAIL_INTERVAL_S = 0.05;

// ---------- Season 2：地图 ----------
const CLASSIC_OBSTACLES = Object.freeze([
  Object.freeze({ x: 700, y: 200, w: 200, h: 150 }),
  Object.freeze({ x: 700, y: 650, w: 200, h: 150 }),
]);
const SPRING_OBSTACLES = Object.freeze([
  Object.freeze({ x: 525, y: 175, w: 150, h: 150 }),
  Object.freeze({ x: 925, y: 175, w: 150, h: 150 }),
  Object.freeze({ x: 525, y: 675, w: 150, h: 150 }),
  Object.freeze({ x: 925, y: 675, w: 150, h: 150 }),
]);
const DOCKS_OBSTACLES = Object.freeze([
  Object.freeze({ x: 500, y: 250, w: 150, h: 200 }),
  Object.freeze({ x: 950, y: 250, w: 150, h: 200 }),
  Object.freeze({ x: 500, y: 550, w: 150, h: 200 }),
  Object.freeze({ x: 950, y: 550, w: 150, h: 200 }),
]);

const VENT_CYCLE_MS = 5000;
const VENT_ERUPT_AT_MS = 3600; // 每个 5 秒周期开始喷发
const VENT_PULSE_GAP_MS = 250;
const VENT_PULSES = 4;
const VENT_RADIUS = 88;
const VENT_CLAIM_RANGE = 170;

export const INK_RUSH_MAPS = Object.freeze([
  Object.freeze({
    id: 'classic',
    name: '霓虹主场',
    en: 'NEON COURT',
    obstacles: CLASSIC_OBSTACLES,
    vents: Object.freeze([]),
    belts: Object.freeze([]),
  }),
  Object.freeze({
    id: 'spring',
    name: '墨泉回廊',
    en: 'INK SPRING',
    obstacles: SPRING_OBSTACLES,
    vents: Object.freeze([Object.freeze({ x: 800, y: 250 }), Object.freeze({ x: 800, y: 750 })]),
    belts: Object.freeze([]),
  }),
  Object.freeze({
    id: 'docks',
    name: '传送带码头',
    en: 'CONVEYOR DOCKS',
    obstacles: DOCKS_OBSTACLES,
    vents: Object.freeze([]),
    belts: Object.freeze([
      Object.freeze({ x: 300, y: 420, w: 1000, h: 50, dx: 170 }),
      Object.freeze({ x: 300, y: 530, w: 1000, h: 50, dx: -170 }),
    ]),
  }),
]);

// 以 180° 中心对称为设计基线；mapRoll <= 0.5 恒为经典场（旧测试 rng=0.5 保持经典）。
function pickMapIndex(roll) {
  if (!(roll > 0.5)) return 0;
  if (roll <= 0.76) return 1;
  return 2;
}

// ---------- Season 2：武器 ----------
export const INK_RUSH_WEAPONS = Object.freeze([
  Object.freeze({
    id: 'blaster',
    name: '速射枪',
    key: '',
    intervalMs: FIRE_INTERVAL_MS,
    ammo: -1,
  }),
  Object.freeze({
    id: 'sniper',
    name: '狙击墨弹',
    key: '1',
    ammo: 6,
    intervalMs: 650,
    bulletSpeed: 1900,
    bulletLife: 1.0,
    bulletRadius: 12,
    splatRadius: 128,
    hitSplatRadius: 150,
    expireRadius: 96,
    knock: 560,
    slowMs: 800,
    trailEvery: 28,
    trailRadius: 22,
  }),
  Object.freeze({
    id: 'shotgun',
    name: '散弹墨枪',
    key: '2',
    ammo: 8,
    intervalMs: 520,
    pellets: 5,
    spread: 0.17,
    bulletSpeed: 840,
    bulletLife: 0.42,
    bulletRadius: 11,
    splatRadius: 58,
    hitSplatRadius: 64,
    expireRadius: 42,
    knock: 150,
    slowMs: 260,
  }),
  Object.freeze({
    id: 'roller',
    name: '滚刷',
    key: '3',
    ammoMs: 8000,
    brushOffset: 52,
    brushRadius: 70,
    brushHitRadius: 104,
    brushKnock: 400,
    brushSlowMs: 320,
    brushHitCdMs: 520,
    brushEventMs: 110,
  }),
]);

// ---------- Season 2：连涂 / 墨核 ----------
export const INK_RUSH_CHAIN = Object.freeze({
  unit: 10, // 每涂出新格 10 格 +1 连涂
  max: 12,
  timeoutMs: 2600, // 2.6 秒没有新涂 → 清零
  cdPerChain: 0.05, // 每层连涂：冲刺/墨爆冷却回复 +5%
});

export const INK_RUSH_CORE = Object.freeze({
  x: 800,
  y: 500,
  spawnMs: 6000,
  radius: 96,
  claimRate: 38, // 每秒归属进度（0 → 100 约 2.63s）
  decayRate: 16,
  pulseMs: 900,
  pulseRadius: 155,
  ownerCdRegen: 0.35, // 控核方冲刺/墨爆冷却回复 +35%
});

const WEAPON = INK_RUSH_WEAPONS;
const CHAIN = INK_RUSH_CHAIN;
const CORE = INK_RUSH_CORE;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

function normalizeAngle(a) {
  let x = a % (Math.PI * 2);
  if (x > Math.PI) x -= Math.PI * 2;
  if (x <= -Math.PI) x += Math.PI * 2;
  return x;
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function createGrid(obstacles) {
  const grid = new Uint8Array(TOTAL_CELLS);
  for (const o of obstacles) {
    const i0 = Math.max(0, Math.round(o.x / CELL));
    const i1 = Math.min(GW, Math.round((o.x + o.w) / CELL));
    const j0 = Math.max(0, Math.round(o.y / CELL));
    const j1 = Math.min(GH, Math.round((o.y + o.h) / CELL));
    for (let j = j0; j < j1; j += 1) {
      for (let i = i0; i < i1; i += 1) grid[j * GW + i] = 3;
    }
  }
  return grid;
}

const CLASSIC_GRID = createGrid(CLASSIC_OBSTACLES);
const CLASSIC_OBSTACLE_CELLS = (() => {
  let n = 0;
  for (let i = 0; i < TOTAL_CELLS; i += 1) if (CLASSIC_GRID[i] === 3) n += 1;
  return n;
})();
const CLASSIC_PAINTABLE_CELLS = TOTAL_CELLS - CLASSIC_OBSTACLE_CELLS;

function makePlayer(slot) {
  const sp = SPAWN[slot];
  return {
    slot,
    x: sp.x,
    y: sp.y,
    a: sp.a,
    mx: 0,
    my: 0,
    shoot: false,
    fireCdMs: 0,
    dashCdMs: 0,
    burstCdMs: 0,
    dashLeftMs: 0,
    dashDx: 0,
    dashDy: 0,
    slowMs: 0,
    kx: 0,
    ky: 0,
    trailAcc: 0,
    queuedDash: false,
    queuedBurst: false,
    // Season 2
    weapon: 0,
    weaponState: 0, // 0 未部署 / 1 使用中 / 2 已用完
    ammo: 0,
    firing: false,
    brushAcc: 0,
    brushHitCdMs: 0,
    chain: 0,
    chainPts: 0,
    chainTimerMs: 0,
  };
}

export default {
  id: 'ink-rush',
  title: '墨潮对决',
  tickRate: TICK_RATE,

  create(ctx = {}) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const rawRng = typeof c.rng === 'function' ? c.rng : () => 0.5;
    function rnd() {
      try {
        const v = Number(rawRng());
        return Number.isFinite(v) ? clamp(v, 0, 1) : 0.5;
      } catch {
        return 0.5;
      }
    }

    // 地图：只消耗 1 个随机数；rng=0.5 → 经典场
    const mapIdx = pickMapIndex(rnd());
    const map = INK_RUSH_MAPS[mapIdx];
    const obstacles = map.obstacles;
    const grid = createGrid(obstacles);
    const obstacleCells = mapIdx === 0 ? CLASSIC_OBSTACLE_CELLS : (() => {
      let n = 0;
      for (let i = 0; i < TOTAL_CELLS; i += 1) if (grid[i] === 3) n += 1;
      return n;
    })();
    const PAINTABLE_CELLS = TOTAL_CELLS - obstacleCells;

    const counts = [0, 0];
    const painted = [0, 0];
    const stats = {
      shots: [0, 0],
      hits: [0, 0],
      dashes: [0, 0],
      bursts: [0, 0],
      weaponUses: [0, 0],
      brushHits: [0, 0],
      chainMax: [0, 0],
      coreHeldMs: [0, 0],
      corePulses: [0, 0],
      coreCaptures: [0, 0],
    };
    const players = [makePlayer(0), makePlayer(1)];
    let bullets = [];
    let nextBulletId = 1;

    let elapsedMs = 0;
    let overtime = false;
    let overtimeEndMs = 0;
    let ended = false;
    let finalResult = null;
    let phase = 'play';

    let final10Sent = false;
    let lastTickSecond = 10;
    let otLastTickSecond = 10;

    let dirty = true;
    let cachedGridB64 = '';
    let events = [];

    // 墨核
    const core = {
      spawned: false,
      x: CORE.x,
      y: CORE.y,
      r: CORE.radius,
      claim: 0,
      owner: -1,
      pulseT: 0,
      pulses: 0,
      ct: 0,
    };

    // 墨泉（仅 map1）
    const vents = map.vents.map((v, i) => ({
      i,
      x: v.x,
      y: v.y,
      r: VENT_RADIUS,
      owner: -1,
      cycle: -1,
      eruptAt: 0,
      pulseIdx: 0,
    }));

    // ---------- 涂地 / 连涂 ----------
    function addChainPts(slot, cells) {
      if (cells <= 0) return;
      const p = players[slot];
      if (p.chainTimerMs <= 0 && p.chain === 0) p.chainPts = 0;
      p.chainTimerMs = CHAIN.timeoutMs;
      if (p.chain >= CHAIN.max) return;
      p.chainPts += cells;
      while (p.chainPts >= CHAIN.unit && p.chain < CHAIN.max) {
        p.chainPts -= CHAIN.unit;
        p.chain += 1;
        if (p.chain > stats.chainMax[slot]) stats.chainMax[slot] = p.chain;
      }
      if (p.chain >= CHAIN.max) p.chainPts = Math.min(p.chainPts, CHAIN.unit - 1);
    }

    function breakChain(p) {
      p.chain = 0;
      p.chainPts = 0;
      p.chainTimerMs = 0;
    }

    function paintCircle(cx, cy, r, owner, opts = {}) {
      const val = owner + 1;
      const r2 = r * r;
      const i0 = Math.max(0, Math.floor((cx - r) / CELL));
      const i1 = Math.min(GW - 1, Math.floor((cx + r) / CELL));
      const j0 = Math.max(0, Math.floor((cy - r) / CELL));
      const j1 = Math.min(GH - 1, Math.floor((cy + r) / CELL));
      let changed = 0;
      for (let j = j0; j <= j1; j += 1) {
        const py = (j + 0.5) * CELL - cy;
        for (let i = i0; i <= i1; i += 1) {
          const idx = j * GW + i;
          if (grid[idx] === 3) continue;
          const px = (i + 0.5) * CELL - cx;
          if (px * px + py * py > r2) continue;
          if (grid[idx] === val) continue;
          const old = grid[idx];
          if (old === 1) counts[0] -= 1;
          else if (old === 2) counts[1] -= 1;
          grid[idx] = val;
          counts[owner] += 1;
          painted[owner] += 1;
          changed += 1;
          dirty = true;
        }
      }
      if (changed > 0 && opts.chain !== false) addChainPts(owner, changed);
      return changed;
    }

    function pctOf(slot) {
      // 向下取到 1 位小数：只有真正跨过 65.0% 才显示 65.0%
      return Math.floor((counts[slot] / PAINTABLE_CELLS) * 1000 + 1e-9) / 10;
    }

    function encodeGrid() {
      if (!dirty && cachedGridB64) return cachedGridB64;
      const bytes = Buffer.allocUnsafe(GRID_BYTES);
      bytes.fill(0);
      for (let i = 0; i < TOTAL_CELLS; i += 4) {
        bytes[i >> 2] =
          grid[i] | (grid[i + 1] << 2) | (grid[i + 2] << 4) | (grid[i + 3] << 6);
      }
      cachedGridB64 = bytes.toString('base64');
      dirty = false;
      return cachedGridB64;
    }

    // ---------- 碰撞辅助 ----------
    function resolveObstacles(p, r) {
      for (const o of obstacles) {
        const cx = clamp(p.x, o.x, o.x + o.w);
        const cy = clamp(p.y, o.y, o.y + o.h);
        const dx = p.x - cx;
        const dy = p.y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r * r) continue;
        if (d2 > 1e-6) {
          const d = Math.sqrt(d2);
          const push = r - d;
          p.x += (dx / d) * push;
          p.y += (dy / d) * push;
        } else {
          const left = p.x - o.x;
          const right = o.x + o.w - p.x;
          const top = p.y - o.y;
          const bottom = o.y + o.h - p.y;
          const m = Math.min(left, right, top, bottom);
          if (m === left) p.x = o.x - r;
          else if (m === right) p.x = o.x + o.w + r;
          else if (m === top) p.y = o.y - r;
          else p.y = o.y + o.h + r;
        }
      }
    }

    function clampArena(p, r) {
      p.x = clamp(p.x, r, ARENA_W - r);
      p.y = clamp(p.y, r, ARENA_H - r);
    }

    function pointInObstacle(x, y, pad = 0) {
      for (const o of obstacles) {
        if (x >= o.x - pad && x <= o.x + o.w + pad && y >= o.y - pad && y <= o.y + o.h + pad) {
          return o;
        }
      }
      return null;
    }

    // ---------- 输入 ----------
    function input(slot, payload) {
      if (ended) return;
      if (slot !== 0 && slot !== 1) return;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
      const p = players[slot];
      switch (payload.type) {
        case 'move': {
          if (!isFiniteNumber(payload.x) || !isFiniteNumber(payload.y)) return;
          let x = clamp(payload.x, -1, 1);
          let y = clamp(payload.y, -1, 1);
          const len = Math.hypot(x, y);
          if (len > 1) {
            x /= len;
            y /= len;
          }
          p.mx = x;
          p.my = y;
          return;
        }
        case 'aim': {
          if (!isFiniteNumber(payload.a)) return;
          p.a = normalizeAngle(payload.a);
          return;
        }
        case 'shoot': {
          if (typeof payload.on !== 'boolean') return;
          p.shoot = payload.on;
          return;
        }
        case 'dash': {
          p.queuedDash = true;
          return;
        }
        case 'burst': {
          p.queuedBurst = true;
          return;
        }
        case 'weapon': {
          const w = payload.w;
          if (w !== 1 && w !== 2 && w !== 3) return;
          if (p.weaponState !== 0) return;
          const spec = WEAPON[w];
          p.weapon = w;
          p.weaponState = 1;
          p.ammo = w === 3 ? spec.ammoMs : spec.ammo;
          p.fireCdMs = Math.max(p.fireCdMs, 160);
          p.brushAcc = 0;
          stats.weaponUses[slot] += 1;
          events.push({ type: 'weapon', by: slot, w });
          return;
        }
        default:
          return;
      }
    }

    // ---------- 动作 ----------
    function tryStartDash(p) {
      if (p.dashCdMs > 0 || p.dashLeftMs > 0) return;
      let dx = p.mx;
      let dy = p.my;
      let len = Math.hypot(dx, dy);
      if (len < 0.15) {
        dx = Math.cos(p.a);
        dy = Math.sin(p.a);
        len = 1;
      } else {
        dx /= len;
        dy /= len;
      }
      p.dashDx = dx;
      p.dashDy = dy;
      p.dashLeftMs = DASH_MS;
      p.dashCdMs = DASH_CD_MS;
      stats.dashes[p.slot] += 1;
      events.push({
        type: 'dash',
        by: p.slot,
        x: round1(p.x),
        y: round1(p.y),
        dx: round3(dx),
        dy: round3(dy),
      });
    }

    function tryBurst(p) {
      if (p.burstCdMs > 0) return;
      p.burstCdMs = BURST_CD_MS;
      stats.bursts[p.slot] += 1;
      paintCircle(p.x, p.y, BURST_RADIUS, p.slot);

      const foe = players[1 - p.slot];
      const dx = foe.x - p.x;
      const dy = foe.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d <= BURST_RANGE) {
        const nx = d > 1e-3 ? dx / d : Math.cos(p.a);
        const ny = d > 1e-3 ? dy / d : Math.sin(p.a);
        foe.kx += nx * BURST_IMPULSE;
        foe.ky += ny * BURST_IMPULSE;
        foe.slowMs = Math.max(foe.slowMs, BURST_SLOW_MS);
        foe.dashLeftMs = 0;
        breakChain(foe);
      }
      bullets = bullets.filter((b) => {
        if (b.owner === p.slot) return true;
        return Math.hypot(b.x - p.x, b.y - p.y) > BURST_RADIUS + 14;
      });

      events.push({
        type: 'burst',
        by: p.slot,
        x: round1(p.x),
        y: round1(p.y),
        r: BURST_RADIUS,
      });
    }

    function endWeapon(p) {
      if (p.weapon === 0 && p.weaponState !== 1) return;
      const w = p.weapon;
      p.weapon = 0;
      p.weaponState = 2;
      p.ammo = 0;
      p.brushAcc = 0;
      p.fireCdMs = Math.max(p.fireCdMs, 120);
      events.push({ type: 'weapon-end', by: p.slot, w });
    }

    function addBullet(p, angle, spec) {
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      const b = {
        id: nextBulletId,
        owner: p.slot,
        x: clamp(p.x + dx * (PLAYER_RADIUS + 12), 0, ARENA_W),
        y: clamp(p.y + dy * (PLAYER_RADIUS + 12), 0, ARENA_H),
        dx,
        dy,
        life: spec.life,
        speed: spec.speed,
        k: spec.k,
        radius: spec.radius,
        splatR: spec.splatR,
        hitSplatR: spec.hitSplatR,
        expireR: spec.expireR,
        knock: spec.knock,
        slowMs: spec.slowMs,
        trailEvery: spec.trailEvery || 0,
        trailAcc: 0,
        trailRadius: spec.trailRadius || 0,
      };
      nextBulletId += 1;
      bullets.push(b);
      return b;
    }

    const BLASTER_SPEC = {
      life: BULLET_LIFE_S,
      speed: BULLET_SPEED,
      k: 0,
      radius: BULLET_RADIUS,
      splatR: BULLET_SPLAT_RADIUS,
      hitSplatR: HIT_SPLAT_RADIUS,
      expireR: EXPIRED_SPLAT_RADIUS,
      knock: KNOCK_IMPULSE,
      slowMs: SLOW_MS,
    };
    const SNIPER_SPEC = {
      life: WEAPON[1].bulletLife,
      speed: WEAPON[1].bulletSpeed,
      k: 1,
      radius: WEAPON[1].bulletRadius,
      splatR: WEAPON[1].splatRadius,
      hitSplatR: WEAPON[1].hitSplatRadius,
      expireR: WEAPON[1].expireRadius,
      knock: WEAPON[1].knock,
      slowMs: WEAPON[1].slowMs,
      trailEvery: WEAPON[1].trailEvery,
      trailRadius: WEAPON[1].trailRadius,
    };
    const PELLET_SPEC = {
      life: WEAPON[2].bulletLife,
      speed: WEAPON[2].bulletSpeed,
      k: 2,
      radius: WEAPON[2].bulletRadius,
      splatR: WEAPON[2].splatRadius,
      hitSplatR: WEAPON[2].hitSplatRadius,
      expireR: WEAPON[2].expireRadius,
      knock: WEAPON[2].knock,
      slowMs: WEAPON[2].slowMs,
    };

    function fireBullet(p, ownCount) {
      const w = p.weapon;
      p.firing = true;
      if (w === 2) {
        // 散弹墨枪：一次 5 粒
        const spec = WEAPON[2];
        const first = addBullet(p, p.a + (-(spec.pellets - 1) / 2) * spec.spread, PELLET_SPEC);
        for (let i = 1; i < spec.pellets; i += 1) {
          addBullet(p, p.a + (i - (spec.pellets - 1) / 2) * spec.spread, PELLET_SPEC);
        }
        stats.shots[p.slot] += 1;
        p.fireCdMs = spec.intervalMs;
        p.ammo -= 1;
        events.push({
          type: 'shoot',
          by: p.slot,
          id: first.id,
          x: round1(first.x),
          y: round1(first.y),
          a: round3(p.a),
          w: 2,
        });
        if (p.ammo <= 0) endWeapon(p);
        return;
      }
      if (w === 1) {
        const spec = WEAPON[1];
        const b = addBullet(p, p.a, SNIPER_SPEC);
        stats.shots[p.slot] += 1;
        p.fireCdMs = spec.intervalMs;
        p.ammo -= 1;
        events.push({
          type: 'shoot',
          by: p.slot,
          id: b.id,
          x: round1(b.x),
          y: round1(b.y),
          a: round3(p.a),
          w: 1,
        });
        if (p.ammo <= 0) endWeapon(p);
        return;
      }
      // 速射枪（经典基线，与旧版完全一致）
      const b = addBullet(p, p.a, BLASTER_SPEC);
      stats.shots[p.slot] += 1;
      p.fireCdMs = FIRE_INTERVAL_MS;
      events.push({
        type: 'shoot',
        by: p.slot,
        id: b.id,
        x: round1(b.x),
        y: round1(b.y),
        a: round3(p.a),
      });
      void ownCount;
    }

    function doBrush(p, dtMs) {
      const spec = WEAPON[3];
      if (p.ammo <= 0) {
        endWeapon(p);
        return;
      }
      p.firing = true;
      const bx = p.x + Math.cos(p.a) * spec.brushOffset;
      const by = p.y + Math.sin(p.a) * spec.brushOffset;
      paintCircle(bx, by, spec.brushRadius, p.slot);
      p.brushAcc += dtMs;
      if (p.brushAcc >= spec.brushEventMs) {
        p.brushAcc = 0;
        events.push({ type: 'brush', by: p.slot, x: round1(bx), y: round1(by), a: round3(p.a) });
      }
      const foe = players[1 - p.slot];
      if (p.brushHitCdMs <= 0) {
        const dx = foe.x - bx;
        const dy = foe.y - by;
        const d = Math.hypot(dx, dy);
        if (d <= spec.brushHitRadius + PLAYER_RADIUS * 0.5) {
          const nx = d > 1e-3 ? dx / d : Math.cos(p.a);
          const ny = d > 1e-3 ? dy / d : Math.sin(p.a);
          foe.kx += nx * spec.brushKnock;
          foe.ky += ny * spec.brushKnock;
          foe.slowMs = Math.max(foe.slowMs, spec.brushSlowMs);
          foe.dashLeftMs = 0;
          breakChain(foe);
          p.brushHitCdMs = spec.brushHitCdMs;
          stats.brushHits[p.slot] += 1;
          events.push({
            type: 'brush-hit',
            by: p.slot,
            target: foe.slot,
            x: round1(foe.x),
            y: round1(foe.y),
          });
        }
      }
      p.ammo -= dtMs;
      if (p.ammo <= 0) {
        p.ammo = 0;
        endWeapon(p);
      }
    }

    function updatePlayer(p, dt, dtMs) {
      p.firing = false;
      const regen = 1 + p.chain * CHAIN.cdPerChain + (core.owner === p.slot ? CORE.ownerCdRegen : 0);
      p.fireCdMs = Math.max(0, p.fireCdMs - dtMs);
      p.dashCdMs = Math.max(0, p.dashCdMs - dtMs * regen);
      p.burstCdMs = Math.max(0, p.burstCdMs - dtMs * regen);
      p.slowMs = Math.max(0, p.slowMs - dtMs);
      p.brushHitCdMs = Math.max(0, p.brushHitCdMs - dtMs);
      if (p.chainTimerMs > 0) {
        p.chainTimerMs -= dtMs;
        if (p.chainTimerMs <= 0) {
          p.chain = 0;
          p.chainPts = 0;
          p.chainTimerMs = 0;
        }
      }

      if (p.queuedDash) {
        p.queuedDash = false;
        tryStartDash(p);
      }
      if (p.queuedBurst) {
        p.queuedBurst = false;
        tryBurst(p);
      }

      const moveLen = Math.hypot(p.mx, p.my);
      let dashing = false;
      if (p.dashLeftMs > 0) {
        dashing = true;
        const stepMs = Math.min(dtMs, p.dashLeftMs);
        const step = (DASH_SPEED * stepMs) / 1000;
        p.x += p.dashDx * step;
        p.y += p.dashDy * step;
        p.dashLeftMs -= stepMs;
        // 冲刺拖墨
        paintCircle(p.x, p.y, DASH_TRAIL_RADIUS, p.slot);
      } else if (moveLen > 0.02) {
        const speed = MOVE_SPEED * (p.slowMs > 0 ? SLOW_FACTOR : 1);
        p.x += p.mx * speed * dt;
        p.y += p.my * speed * dt;
        // 行走拖墨
        p.trailAcc += dt;
        while (p.trailAcc >= TRAIL_INTERVAL_S) {
          p.trailAcc -= TRAIL_INTERVAL_S;
          paintCircle(p.x, p.y, TRAIL_RADIUS, p.slot);
        }
      } else {
        p.trailAcc = Math.min(p.trailAcc, TRAIL_INTERVAL_S);
      }

      // 传送带：仅「传送带码头」；冲刺中不受传送带影响
      if (!dashing && map.belts.length) {
        for (const belt of map.belts) {
          if (p.x >= belt.x && p.x <= belt.x + belt.w && p.y >= belt.y && p.y <= belt.y + belt.h) {
            p.x += belt.dx * dt;
          }
        }
      }

      // 击退惯性
      if (Math.abs(p.kx) > 0.01 || Math.abs(p.ky) > 0.01) {
        p.x += p.kx * dt;
        p.y += p.ky * dt;
        const decay = Math.exp(-KNOCK_DECAY * dt);
        p.kx *= decay;
        p.ky *= decay;
      } else {
        p.kx = 0;
        p.ky = 0;
      }

      clampArena(p, PLAYER_RADIUS);
      resolveObstacles(p, PLAYER_RADIUS);
      clampArena(p, PLAYER_RADIUS);

      // 开火 / 滚刷
      if (p.shoot) {
        if (p.weapon === 3) {
          doBrush(p, dtMs);
        } else if (p.fireCdMs <= 0) {
          let own = 0;
          for (const b of bullets) if (b.owner === p.slot) own += 1;
          if (p.weapon === 2) {
            if (own + WEAPON[2].pellets <= MAX_BULLETS_PER_PLAYER) fireBullet(p, own);
          } else if (own < MAX_BULLETS_PER_PLAYER) {
            fireBullet(p, own);
          }
        }
      }
    }

    function separatePlayers() {
      const a = players[0];
      const b = players[1];
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let d = Math.hypot(dx, dy);
      const minD = PLAYER_RADIUS * 2;
      if (d >= minD) return;
      if (d < 1e-3) {
        dx = 1;
        dy = 0;
        d = 1;
      }
      const push = (minD - d) / 2;
      const nx = dx / d;
      const ny = dy / d;
      a.x -= nx * push;
      a.y -= ny * push;
      b.x += nx * push;
      b.y += ny * push;
      for (const p of players) {
        clampArena(p, PLAYER_RADIUS);
        resolveObstacles(p, PLAYER_RADIUS);
        clampArena(p, PLAYER_RADIUS);
      }
    }

    function endBulletAt(b, x, y, radius, extra = {}) {
      x = clamp(x, 0, ARENA_W);
      y = clamp(y, 0, ARENA_H);
      paintCircle(x, y, radius, b.owner);
      events.push({
        type: 'splat',
        by: b.owner,
        x: round1(x),
        y: round1(y),
        r: radius,
        ...extra,
      });
    }

    function updateBullets(dt) {
      const alive = [];
      for (const b of bullets) {
        const prevX = b.x;
        const prevY = b.y;
        const step = b.speed * dt;
        b.x += b.dx * step;
        b.y += b.dy * step;
        b.life -= dt;

        // 狙击墨弹：飞行沿途拖出一条连续墨线（每 28 单位落一个半径 22 的小墨点，沿线段插值）
        if (b.trailEvery > 0) {
          b.trailAcc += step;
          let guard = 0;
          while (b.trailAcc >= b.trailEvery && guard < 8) {
            guard += 1;
            const back = b.trailAcc - b.trailEvery;
            const px = b.x - b.dx * back;
            const py = b.y - b.dy * back;
            if (px >= 0 && px <= ARENA_W && py >= 0 && py <= ARENA_H && !pointInObstacle(px, py, 0)) {
              paintCircle(px, py, b.trailRadius, b.owner);
            }
            b.trailAcc -= b.trailEvery;
          }
        }

        // 墙
        if (b.x < 0 || b.x > ARENA_W || b.y < 0 || b.y > ARENA_H) {
          let tx = 1;
          if (b.dx > 1e-6) tx = Math.min(tx, (ARENA_W - prevX) / (b.x - prevX));
          else if (b.dx < -1e-6) tx = Math.min(tx, (0 - prevX) / (b.x - prevX));
          if (b.dy > 1e-6) tx = Math.min(tx, (ARENA_H - prevY) / (b.y - prevY));
          else if (b.dy < -1e-6) tx = Math.min(tx, (0 - prevY) / (b.y - prevY));
          tx = clamp(tx, 0, 1);
          const hx = clamp(prevX + (b.x - prevX) * tx, 2, ARENA_W - 2);
          const hy = clamp(prevY + (b.y - prevY) * tx, 2, ARENA_H - 2);
          endBulletAt(b, hx, hy, b.splatR, { wall: true });
          continue;
        }

        // 掩体
        const ob = pointInObstacle(b.x, b.y, 2);
        if (ob) {
          endBulletAt(b, b.x, b.y, b.splatR, { blocked: true });
          continue;
        }

        // 玩家
        const foe = players[1 - b.owner];
        const ddx = foe.x - b.x;
        const ddy = foe.y - b.y;
        if (ddx * ddx + ddy * ddy <= (PLAYER_RADIUS + b.radius) ** 2) {
          stats.hits[b.owner] += 1;
          foe.kx += b.dx * b.knock;
          foe.ky += b.dy * b.knock;
          foe.slowMs = Math.max(foe.slowMs, b.slowMs);
          foe.dashLeftMs = 0;
          breakChain(foe);
          paintCircle(foe.x, foe.y, b.hitSplatR, b.owner);
          events.push({
            type: 'hit',
            by: b.owner,
            target: foe.slot,
            x: round1(foe.x),
            y: round1(foe.y),
            ...(b.k ? { w: b.k } : {}),
          });
          continue;
        }

        // 寿命耗尽
        if (b.life <= 0) {
          endBulletAt(b, b.x, b.y, b.expireR, { expired: true });
          continue;
        }
        alive.push(b);
      }
      bullets = alive;
    }

    // ---------- 墨核 ----------
    function updateCore(dtMs) {
      if (!core.spawned) {
        if (elapsedMs + 1e-9 >= CORE.spawnMs) {
          core.spawned = true;
          core.claim = 0;
          core.owner = -1;
          core.pulseT = 0;
        } else {
          return;
        }
      }
      const [a, b] = players;
      const inA = Math.hypot(a.x - core.x, a.y - core.y) <= core.r + PLAYER_RADIUS * 0.25;
      const inB = Math.hypot(b.x - core.x, b.y - core.y) <= core.r + PLAYER_RADIUS * 0.25;
      const prevOwner = core.owner;
      const dt = dtMs / 1000;
      if (inA && !inB) core.claim = Math.min(100, core.claim + CORE.claimRate * dt);
      else if (inB && !inA) core.claim = Math.max(-100, core.claim - CORE.claimRate * dt);
      else if (!inA && !inB && core.owner === -1) {
        if (core.claim > 0) core.claim = Math.max(0, core.claim - CORE.decayRate * dt);
        else if (core.claim < 0) core.claim = Math.min(0, core.claim + CORE.decayRate * dt);
      }
      if (core.claim >= 100 - 1e-9) core.owner = 0;
      else if (core.claim <= -100 + 1e-9) core.owner = 1;
      else if (core.owner === 0 && core.claim <= 0) core.owner = -1;
      else if (core.owner === 1 && core.claim >= 0) core.owner = -1;

      if (core.owner !== -1) {
        // 只有「归属者本人在核区且对手不在」才算控核：才能脉冲涂地并累计控核时长；
        // 双方都在 = 争夺中（冻结进度、停脉冲）；归属者离开 = 停脉冲，对手可单独推回。
        const contested = inA && inB;
        const controlling =
          !contested && ((core.owner === 0 && inA) || (core.owner === 1 && inB));
        core.ct = controlling ? 1 : 0;
        if (controlling) {
          if (prevOwner !== core.owner) {
            core.pulseT = 0;
            stats.coreCaptures[core.owner] += 1;
          }
          stats.coreHeldMs[core.owner] += dtMs;
          core.pulseT -= dtMs;
          let guard = 0;
          while (core.pulseT <= 0 && guard < 4) {
            guard += 1;
            paintCircle(core.x, core.y, CORE.pulseRadius, core.owner, { chain: false });
            core.pulses += 1;
            stats.corePulses[core.owner] += 1;
            core.pulseT += CORE.pulseMs;
          }
        }
      } else {
        core.ct = 0;
      }
    }

    // ---------- 墨泉（map1） ----------
    function updateVents(dtMs) {
      if (!vents.length) return;
      for (const v of vents) {
        const cyc = Math.floor(elapsedMs / VENT_CYCLE_MS);
        const tIn = elapsedMs - cyc * VENT_CYCLE_MS;
        if (v.cycle !== cyc) {
          v.cycle = cyc;
          v.pulseIdx = 0;
          v.eruptAt = 0;
        }
        if (tIn >= VENT_ERUPT_AT_MS && v.eruptAt !== cyc + 1) {
          v.eruptAt = cyc + 1;
          // 谁离得最近（在认领范围内）就归谁；无人则保留上次归属；等距时保留当前归属（更公平）
          let best = -1;
          let bestD = Infinity;
          for (const p of players) {
            const d = Math.hypot(p.x - v.x, p.y - v.y);
            if (d > VENT_CLAIM_RANGE) continue;
            if (d < bestD - 1e-6) {
              bestD = d;
              best = p.slot;
            } else if (Math.abs(d - bestD) <= 1e-6 && p.slot === v.owner) {
              best = p.slot;
            }
          }
          if (best !== -1 && best !== v.owner) {
            v.owner = best;
            events.push({ type: 'vent', i: v.i, by: best, x: v.x, y: v.y });
          }
          if (v.owner !== -1) {
            events.push({ type: 'vent-erupt', i: v.i, by: v.owner, x: v.x, y: v.y, r: v.r });
          }
        }
        if (v.owner !== -1) {
          while (v.pulseIdx < VENT_PULSES && tIn >= VENT_ERUPT_AT_MS + v.pulseIdx * VENT_PULSE_GAP_MS) {
            paintCircle(v.x, v.y, v.r, v.owner, { chain: false });
            v.pulseIdx += 1;
          }
        }
      }
      void dtMs;
    }

    // ---------- 计时 / 回合 ----------
    function pushCountdown() {
      if (!overtime) {
        const remain = DURATION_MS - elapsedMs;
        if (remain <= 10_000 && !final10Sent) {
          final10Sent = true;
          lastTickSecond = 10;
          events.push({ type: 'final10', left: 10 });
        }
        if (final10Sent && remain > 0) {
          const w = Math.ceil(remain / 1000);
          if (w < lastTickSecond) {
            lastTickSecond = w;
            if (w >= 1 && w <= 9) events.push({ type: 'tick', left: w });
          }
        }
      } else {
        const remain = overtimeEndMs - elapsedMs;
        const w = Math.max(0, Math.ceil(remain / 1000));
        if (w < otLastTickSecond) {
          otLastTickSecond = w;
          if (w >= 1 && w <= 9) events.push({ type: 'tick', left: w });
        }
      }
    }

    function finish(winner, reason) {
      if (ended) return;
      ended = true;
      phase = 'end';
      const cov0 = pctOf(0);
      const cov1 = pctOf(1);
      const pctStr = (v) => `${v.toFixed(1)}%`;
      finalResult = {
        winner: winner === 0 || winner === 1 ? winner : null,
        reason,
        stats: {
          // App 结算层统一口径：summary 做副标题，rows 做双方对比表（前 6 行保持旧顺序）
          summary: `${pctStr(cov0)} : ${pctStr(cov1)}`,
          rows: [
            { label: '涂地占比', p1: pctStr(cov0), p2: pctStr(cov1) },
            { label: '累计涂墨', p1: `${painted[0]} 格`, p2: `${painted[1]} 格` },
            { label: '命中对手', p1: stats.hits[0], p2: stats.hits[1] },
            { label: '喷墨弹', p1: stats.shots[0], p2: stats.shots[1] },
            { label: '冲刺', p1: stats.dashes[0], p2: stats.dashes[1] },
            { label: '墨爆', p1: stats.bursts[0], p2: stats.bursts[1] },
            { label: '最高连涂', p1: stats.chainMax[0], p2: stats.chainMax[1] },
            { label: '墨核控制', p1: `${(stats.coreHeldMs[0] / 1000).toFixed(1)}s`, p2: `${(stats.coreHeldMs[1] / 1000).toFixed(1)}s` },
            { label: '特殊武器', p1: `${stats.weaponUses[0]} 次`, p2: `${stats.weaponUses[1]} 次` },
          ],
          map: mapIdx,
          mapName: map.name,
          durationMs: Math.round(elapsedMs),
          coverage: [cov0, cov1],
          counts: [counts[0], counts[1]],
          paintable: PAINTABLE_CELLS,
          painted: [painted[0], painted[1]],
          shots: [stats.shots[0], stats.shots[1]],
          hits: [stats.hits[0], stats.hits[1]],
          dashes: [stats.dashes[0], stats.dashes[1]],
          bursts: [stats.bursts[0], stats.bursts[1]],
          chainMax: [stats.chainMax[0], stats.chainMax[1]],
          coreHeldMs: [Math.round(stats.coreHeldMs[0]), Math.round(stats.coreHeldMs[1])],
          corePulses: [stats.corePulses[0], stats.corePulses[1]],
          coreCaptures: [stats.coreCaptures[0], stats.coreCaptures[1]],
          weaponUses: [stats.weaponUses[0], stats.weaponUses[1]],
          brushHits: [stats.brushHits[0], stats.brushHits[1]],
          overtime,
        },
      };
      events.push({ type: 'finish', winner: finalResult.winner, reason });
    }

    function startOvertime() {
      overtime = true;
      phase = 'ot';
      overtimeEndMs = elapsedMs + OVERTIME_MS;
      otLastTickSecond = Math.ceil(OVERTIME_MS / 1000);
      events.push({ type: 'overtime', durationMs: OVERTIME_MS });
    }

    function tick(dtMs) {
      if (ended) return;
      if (!isFiniteNumber(dtMs) || dtMs <= 0) return;
      elapsedMs += dtMs;
      const dt = dtMs / 1000;

      for (const p of players) updatePlayer(p, dt, dtMs);
      separatePlayers();
      updateBullets(dt);
      updateCore(dtMs);
      updateVents(dtMs);

      pushCountdown();

      if (counts[0] * 100 >= EARLY_WIN_PCT * PAINTABLE_CELLS && counts[0] > counts[1]) {
        finish(0, 'early');
        return;
      }
      if (counts[1] * 100 >= EARLY_WIN_PCT * PAINTABLE_CELLS && counts[1] > counts[0]) {
        finish(1, 'early');
        return;
      }

      if (!overtime) {
        if (elapsedMs >= DURATION_MS) {
          if (counts[0] !== counts[1]) {
            finish(counts[0] > counts[1] ? 0 : 1, 'time');
          } else {
            startOvertime();
          }
        }
      } else if (elapsedMs >= overtimeEndMs) {
        if (counts[0] !== counts[1]) finish(counts[0] > counts[1] ? 0 : 1, 'overtime');
        else finish(null, 'draw');
      }
    }

    function snapshot() {
      const leftMs = overtime
        ? Math.max(0, overtimeEndMs - elapsedMs)
        : Math.max(0, DURATION_MS - elapsedMs);
      return {
        time: Math.round(elapsedMs),
        left: Math.round(leftMs),
        phase,
        map: mapIdx,
        gw: GW,
        gh: GH,
        grid: encodeGrid(),
        players: players.map((p) => ({
          x: round1(p.x),
          y: round1(p.y),
          a: round3(p.a),
          dashCd: Math.round(p.dashCdMs),
          burstCd: Math.round(p.burstCdMs),
          slow: p.slowMs > 0 ? 1 : 0,
          dash: p.dashLeftMs > 0 ? 1 : 0,
          w: p.weapon,
          wa: Math.round(p.ammo),
          ws: p.weaponState,
          f: p.firing ? 1 : 0,
          ch: p.chain,
        })),
        bullets: bullets.map((b) => ({
          id: b.id,
          o: b.owner,
          x: round1(b.x),
          y: round1(b.y),
          a: round3(Math.atan2(b.dy, b.dx)),
          k: b.k,
        })),
        core: core.spawned
          ? { x: core.x, y: core.y, r: core.r, cl: Math.round(core.claim), ow: core.owner, ps: core.pulses, ct: core.ct }
          : null,
        ...(vents.length ? { vents: vents.map((v) => v.owner) } : {}),
        coverage: [pctOf(0), pctOf(1)],
        counts: [counts[0], counts[1]],
        paintable: PAINTABLE_CELLS,
        bspeed: BULLET_SPEED,
      };
    }

    function eventsOut() {
      if (!events.length) return [];
      const out = events;
      events = [];
      return out;
    }

    function result() {
      return finalResult;
    }

    // 初始：双方出生点各留一小滩墨
    paintCircle(SPAWN[0].x, SPAWN[0].y, SPAWN_INK_RADIUS, 0, { chain: false });
    paintCircle(SPAWN[1].x, SPAWN[1].y, SPAWN_INK_RADIUS, 1, { chain: false });

    return {
      input,
      tick,
      snapshot,
      events: eventsOut,
      result,
    };
  },
};

// 旧测试/旧客户端依赖的经典场常量（保持与原版一致）
export const INK_RUSH_RULES = {
  durationMs: DURATION_MS,
  overtimeMs: OVERTIME_MS,
  earlyWinPct: EARLY_WIN_PCT,
  arena: { w: ARENA_W, h: ARENA_H },
  grid: { w: GW, h: GH, cell: CELL },
  obstacles: CLASSIC_OBSTACLES,
  playerRadius: PLAYER_RADIUS,
  spawn: SPAWN,
  moveSpeed: MOVE_SPEED,
  dash: { speed: DASH_SPEED, ms: DASH_MS, cdMs: DASH_CD_MS },
  burst: { cdMs: BURST_CD_MS, radius: BURST_RADIUS, range: BURST_RANGE },
  fire: { intervalMs: FIRE_INTERVAL_MS, bulletSpeed: BULLET_SPEED, splatRadius: BULLET_SPLAT_RADIUS },
  earlyWinCells: Math.ceil((EARLY_WIN_PCT / 100) * CLASSIC_PAINTABLE_CELLS),
  paintableCells: CLASSIC_PAINTABLE_CELLS,
  maps: INK_RUSH_MAPS,
  weapons: INK_RUSH_WEAPONS,
  chain: INK_RUSH_CHAIN,
  core: INK_RUSH_CORE,
};
