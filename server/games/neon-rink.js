// 霓虹冰球 NEON RINK · 服务器权威插件
// 2 人空气曲棍球：P1 守左门、P2 守右门，先到 7 球或 90 秒结束；平局进入金球加时。
//
// 约定（客户端 public/js/games/neon-rink.js 必须保持一致）：
// - 世界坐标 1600 × 900；可打冰面 x∈[80,1520]、y∈[60,840]；球门在左右两端，门洞 y∈[330,570]。
// - 输入：{ type: 'move', x, y }，x/y 为 0..1 归一化坐标（0=左/上，1=右/下），服务器钳制到本方半场。
// - 比赛时钟（90s）只在 phase==='play' 时流逝；开球准备（kickoff）与进球庆祝（goal）不计时。
// - tick(dtMs) 只依赖入参 dtMs 与 ctx.rng，不依赖 wall clock；测试可完全驱动。

export const NEON_RINK = Object.freeze({
  tickRate: 60,
  W: 1600,
  H: 900,
  LEFT: 80,
  RIGHT: 1520,
  TOP: 60,
  BOTTOM: 840,
  GOAL_TOP: 330,
  GOAL_BOTTOM: 570,
  CENTER_X: 800,
  CENTER_Y: 450,
  MOUTH_INSET: 34,
  PUCK_R: 22,
  PADDLE_R: 58,
  POST_R: 10,
  FIRST_TO: 7,
  MATCH_MS: 90000,
  KICKOFF_MS: 1200,
  GOAL_PAUSE_MS: 1500,
  FINAL_TEN_MS: 10000,
  WIN_REASON_SCORE: 'score',
  WIN_REASON_TIME: 'time',
  WIN_REASON_SUDDEN: 'sudden-death',
});

const RINK = NEON_RINK;
const ARENA = Object.freeze({
  w: RINK.W,
  h: RINK.H,
  left: RINK.LEFT,
  right: RINK.RIGHT,
  top: RINK.TOP,
  bottom: RINK.BOTTOM,
  goalTop: RINK.GOAL_TOP,
  goalBottom: RINK.GOAL_BOTTOM,
  cx: RINK.CENTER_X,
  cy: RINK.CENTER_Y,
  mouthInset: RINK.MOUTH_INSET,
});

// ---- 手感参数 ----
const PADDLE_SPEED = 2300; // px/s
const MAX_PUCK_SPEED = 2200; // px/s
const SERVE_SPEED = 760; // px/s
const SERVE_SPEED_STEP = 0.045; // 每进一球发球速度 +4.5%，最多 8 档
const SERVE_ANGLE = 0.55; // ±31.5°
const PUCK_FRICTION = 0.17; // 1/s 指数衰减
const WALL_E = 0.88; // 墙面能量损失
const POST_E = 0.9;
const PADDLE_E = 0.95;
const PADDLE_TRANSFER = 0.18; // 球拍速度额外传递
const PADDLE_MIN_REBOUND = 220; // 击球后法向最小分离速度
const SPIN_MAX = 2.8;
const SPIN_DECAY = 1.05; // 1/s
const CURVE_ACCEL = 140; // Magnus 侧向加速度系数
const MAX_SUBSTEP_MS = 2.5;
const MAX_TICK_DT = 100; // 防御性上限（真实服务器固定 16.67ms）

// ---- 道具 ----
// 旧 5 种保持在前；Season 2 的 split / freeze 追加在末尾（旧测试按 rng 选到 wide 的序列不被扰动）
const POWERUP_TYPES = ['wide', 'magnet', 'shield', 'turbo', 'double', 'split', 'freeze'];
const POWERUP_MS = Object.freeze({ wide: 7000, magnet: 7000, shield: 5000, turbo: 7000, double: 10000, split: 0, freeze: 2200 });
const POWERUP_TTL_MS = 12000;
const POWERUP_R = 28;
const POWERUP_FIRST_MS = 5000;
const POWERUP_GAP_MIN = 9000;
const POWERUP_GAP_MAX = 12000;
const WIDE_MULT = 1.62; // 球拍半径 58 → 94
const TURBO_PAD_MULT = 1.3;
const TURBO_HIT_MULT = 1.3;
const MAGNET_RANGE = 430;
const MAGNET_ACCEL = 1500;
const SHIELD_OFFSET = 46; // 护盾离门线距离
const SHIELD_E = 0.94;

// ---- Season 2：超载 / 分裂球 / 冻结 / 场地事件 ----
const OVERDRIVE_MAX = 100;
const OVERDRIVE_MS = 3600;
const OVERDRIVE_RADIUS_MULT = 1.22; // 球拍变大（与 WIDE 叠乘）
const OVERDRIVE_PAD_MULT = 1.15; // 拍速
const OVERDRIVE_HIT_MULT = 1.25; // 击球球速爆发
const OVERDRIVE_E = 1.0; // 更强的弹性
const OVERDRIVE_TRANSFER = 0.34;
const OVERDRIVE_MIN_REBOUND = 330;
const FREEZE_MS = 2200; // 冻结对手球拍
const SPLIT_COUNT = 2;
const SPLIT_TTL_MS = 5000;
const SPLIT_SPEED = 900;
const SPLIT_SPREAD = 40; // 两颗分裂球朝对方门洞两侧（准星在门洞里，但对手球拍能挡）
const MAX_EXTRAS = 4;
const RUSH_ACCEL = 420;
const RUSH_FRICTION = 0.02;
const GOAL_HALF = (RINK.GOAL_BOTTOM - RINK.GOAL_TOP) / 2; // 120
export const ARENA_EVENT_IDS = Object.freeze(['rush', 'bigGoal', 'tinyGoal', 'powerRush']);
export const ARENA_EVENT_META = Object.freeze({
  classic: { id: 'classic', cn: '经典场', en: 'CLASSIC', desc: '标准冰场，没有额外变数' },
  rush: {
    id: 'rush',
    cn: '急流带',
    en: 'RUSH',
    desc: '两侧急流带会推着冰球加速',
    zones: [[RINK.LEFT + 160, RINK.LEFT + 360], [RINK.RIGHT - 360, RINK.RIGHT - 160]],
  },
  bigGoal: { id: 'bigGoal', cn: '大球门', en: 'BIG GOAL', desc: '门洞加宽，进球更容易' },
  tinyGoal: { id: 'tinyGoal', cn: '紧缩门', en: 'TIGHT GOAL', desc: '门洞变窄，考验准头' },
  powerRush: { id: 'powerRush', cn: '道具雨', en: 'POWER RUSH', desc: '道具刷新更快，捡到手软' },
});
const GOAL_HALF_BY_EVENT = Object.freeze({ classic: GOAL_HALF, rush: GOAL_HALF, bigGoal: 160, tinyGoal: 92, powerRush: GOAL_HALF });

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

function mix32(x) {
  let h = x >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return (h ^ (h >>> 16)) >>> 0;
}

// 场地事件：用 startAt 做种子（不消耗 ctx.rng，避免扰动旧测试的随机序列）。
// 旧测试 / 离线环境 startAt 缺失或为 0 → classic；测试可用 ctx.arenaEvent 指定。
function resolveArenaEvent(ctx) {
  const ov = ctx && typeof ctx.arenaEvent === 'string' ? ctx.arenaEvent : null;
  if (ov && (ov === 'classic' || ARENA_EVENT_META[ov])) return ov;
  const sa = ctx ? Number(ctx.startAt) : NaN;
  if (Number.isFinite(sa) && sa > 0) {
    const hi = Math.floor(sa / 4294967296);
    const h = mix32((sa >>> 0) ^ mix32(hi + 0x9e3779b9));
    return ARENA_EVENT_IDS[h % ARENA_EVENT_IDS.length];
  }
  return 'classic';
}

function homePos(slot) {
  return slot === 0
    ? { x: RINK.LEFT + 240, y: RINK.CENTER_Y }
    : { x: RINK.RIGHT - 240, y: RINK.CENTER_Y };
}

function inMouth(y, top = RINK.GOAL_TOP, bottom = RINK.GOAL_BOTTOM) {
  return y > top + RINK.MOUTH_INSET && y < bottom - RINK.MOUTH_INSET;
}

function makePaddle(slot) {
  const h = homePos(slot);
  return { slot, x: h.x, y: h.y, tx: h.x, ty: h.y, vx: 0, vy: 0, r: RINK.PADDLE_R };
}

function clampPaddle(slot, x, y, r) {
  const minX = RINK.LEFT + r;
  const maxX = RINK.RIGHT - r;
  const cx = slot === 0 ? clamp(x, minX, RINK.CENTER_X - r) : clamp(x, RINK.CENTER_X + r, maxX);
  const cy = clamp(y, RINK.TOP + r, RINK.BOTTOM - r);
  return { x: cx, y: cy };
}

/**
 * 创建一局霓虹冰球。返回契约要求的 input/tick/snapshot/events/result，
 * 同时暴露内部状态字段（测试白盒驱动、调试用；服务器不会把它们下发）。
 */
export function createNeonRink(ctx = {}) {
  const rng = typeof ctx.rng === 'function' ? ctx.rng : Math.random;
  const pick = (n) => Math.min(n - 1, Math.floor(rng() * n));
  const arenaEventId = resolveArenaEvent(ctx);
  const eventMeta = ARENA_EVENT_META[arenaEventId];
  const goalHalf = GOAL_HALF_BY_EVENT[arenaEventId] || GOAL_HALF;

  const g = {
    phase: 'kickoff', // kickoff | play | goal | sudden | over
    kickoffMode: 'start', // start | goal | sudden
    sudden: false,
    playElapsed: 0,
    kickoffLeft: RINK.KICKOFF_MS,
    goalLeft: 0,
    clock: 0, // 单调累计毫秒（事件节流用）
    score: [0, 0],
    paddles: [makePaddle(0), makePaddle(1)],
    puck: { x: RINK.CENTER_X, y: RINK.CENTER_Y, vx: 0, vy: 0, spin: 0, active: false },
    powerups: [],
    effects: [], // { slot, type, left, dur }
    spawnTimer: arenaEventId === 'powerRush' ? 2200 : POWERUP_FIRST_MS,
    nextPowerupId: 1,
    lastPowerupType: null,
    events: [],
    history: { goals: [], hits: [0, 0], pickups: [0, 0], blocks: [0, 0], maxHit: [0, 0], odGoals: [0, 0], energyEarned: [0, 0] },
    lastSecond: null,
    stillMs: 0, // 死球计时：球几乎静止太久 → 自动重新开球（防止双方都不动）
    lastHitClock: [-1e9, -1e9],
    lastWallClock: -1e9,
    lastPostClock: -1e9,
    resultData: null,
    // ---- Season 2 ----
    arenaEventId,
    arenaEvent: eventMeta,
    rushZones: eventMeta.zones || null,
    goalTop: RINK.CENTER_Y - goalHalf,
    goalBottom: RINK.CENTER_Y + goalHalf,
    energy: [0, 0], // 0..OVERDRIVE_MAX
    odLeft: [0, 0], // 超载剩余毫秒
    odCount: [0, 0],
    extras: [], // 分裂球：{ x, y, vx, vy, owner, ttl }
  };

  // ---------- 小工具 ----------
  // 事件固定带 type 字段；道具类型统一放在 powerup 字段，避免覆盖事件 type。
  function emit(type, data = {}) {
    g.events.push({ ...data, type });
  }

  function hasEffect(slot, type) {
    return g.effects.some((e) => e.slot === slot && e.type === type);
  }

  function shieldX(slot) {
    return slot === 0 ? RINK.LEFT + SHIELD_OFFSET : RINK.RIGHT - SHIELD_OFFSET;
  }

  function totalGoals() {
    return g.history.goals.length;
  }

  function isOverdrive(slot) {
    return g.odLeft[slot] > 0;
  }

  // 能量积攒（超载期间不再积攒）
  function addEnergy(slot, amount) {
    if (slot !== 0 && slot !== 1) return;
    if (g.odLeft[slot] > 0) return;
    const before = g.energy[slot];
    g.energy[slot] = clamp(before + amount, 0, OVERDRIVE_MAX);
    g.history.energyEarned[slot] += g.energy[slot] - before;
  }

  function activateOverdrive(slot) {
    if (slot !== 0 && slot !== 1) return false;
    if (g.phase === 'over') return false;
    if (g.odLeft[slot] > 0) return false;
    if (g.energy[slot] < OVERDRIVE_MAX) return false;
    g.energy[slot] = 0;
    g.odLeft[slot] = OVERDRIVE_MS;
    g.odCount[slot] += 1;
    refreshRadius(slot);
    emit('overdrive-start', { slot, ms: OVERDRIVE_MS, x: Math.round(g.paddles[slot].x), y: Math.round(g.paddles[slot].y) });
    return true;
  }

  function tickOverdrives(dtMs) {
    for (const slot of [0, 1]) {
      if (g.odLeft[slot] <= 0) continue;
      g.odLeft[slot] = Math.max(0, g.odLeft[slot] - dtMs);
      if (g.odLeft[slot] === 0) {
        refreshRadius(slot);
        emit('overdrive-end', { slot, reason: 'expired' });
      }
    }
  }

  // 分裂球：从本方半场向对方球门射出 2 颗额外光球
  function spawnExtras(slot) {
    const dir = slot === 0 ? 1 : -1;
    const baseX = slot === 0 ? RINK.CENTER_X - 70 : RINK.CENTER_X + 70;
    for (let i = 0; i < SPLIT_COUNT; i += 1) {
      if (g.extras.length >= MAX_EXTRAS) break;
      g.extras.push({
        x: baseX + (slot === 0 ? -30 : 30) * i,
        y: RINK.CENTER_Y + (i === 0 ? -40 : 40),
        vx: dir * SPLIT_SPEED,
        vy: i === 0 ? -SPLIT_SPREAD : SPLIT_SPREAD,
        owner: slot,
        ttl: SPLIT_TTL_MS,
      });
    }
  }

  function serveSpeed() {
    const tier = Math.min(8, totalGoals());
    return SERVE_SPEED * (1 + tier * SERVE_SPEED_STEP);
  }

  // ---------- 球拍 ----------
  function resetPaddles() {
    for (const p of g.paddles) {
      const h = homePos(p.slot);
      p.x = h.x;
      p.y = h.y;
      p.tx = h.x;
      p.ty = h.y;
      p.vx = 0;
      p.vy = 0;
    }
  }

  function refreshRadius(slot) {
    const p = g.paddles[slot];
    const wide = hasEffect(slot, 'wide');
    const od = g.odLeft[slot] > 0;
    const want = Math.round(RINK.PADDLE_R * (wide ? WIDE_MULT : 1) * (od ? OVERDRIVE_RADIUS_MULT : 1));
    if (want === p.r) return;
    p.r = want;
    const c = clampPaddle(slot, p.x, p.y, want);
    p.x = c.x;
    p.y = c.y;
    const ct = clampPaddle(slot, p.tx, p.ty, want);
    p.tx = ct.x;
    p.ty = ct.y;
    p.vx = 0;
    p.vy = 0;
  }

  // 球拍向目标点移动（限速），速度用于碰撞传递。
  function movePaddles(dtMs) {
    const sdt = dtMs / 1000;
    if (sdt <= 0) return;
    for (const p of g.paddles) {
      if (hasEffect(p.slot, 'freeze')) {
        // 被冻结：球拍原地不动，解冻后继续追向缓存的目标点
        p.vx = 0;
        p.vy = 0;
        continue;
      }
      const c = clampPaddle(p.slot, p.tx, p.ty, p.r);
      p.tx = c.x;
      p.ty = c.y;
      const dx = c.x - p.x;
      const dy = c.y - p.y;
      const dist = Math.hypot(dx, dy);
      const maxSpeed = PADDLE_SPEED * (hasEffect(p.slot, 'turbo') ? TURBO_PAD_MULT : 1) * (isOverdrive(p.slot) ? OVERDRIVE_PAD_MULT : 1);
      const prevX = p.x;
      const prevY = p.y;
      if (dist > 0.001) {
        const step = Math.min(dist, maxSpeed * sdt);
        p.x += (dx / dist) * step;
        p.y += (dy / dist) * step;
        const b = clampPaddle(p.slot, p.x, p.y, p.r);
        p.x = b.x;
        p.y = b.y;
      }
      p.vx = (p.x - prevX) / sdt;
      p.vy = (p.y - prevY) / sdt;
    }
  }

  // ---------- 道具 ----------
  function applyRadiusChange() {
    refreshRadius(0);
    refreshRadius(1);
  }

  function addEffect(slot, type) {
    const dur = POWERUP_MS[type] || 7000;
    const existing = g.effects.find((e) => e.slot === slot && e.type === type);
    if (existing) {
      existing.left = dur;
      existing.dur = dur;
    } else {
      g.effects.push({ slot, type, left: dur, dur });
    }
    if (type === 'wide') refreshRadius(slot);
  }

  function removeEffect(slot, type, reason) {
    const idx = g.effects.findIndex((e) => e.slot === slot && e.type === type);
    if (idx < 0) return false;
    g.effects.splice(idx, 1);
    emit('powerup-end', { slot, powerup: type, reason });
    if (type === 'wide') refreshRadius(slot);
    return true;
  }

  function findPowerupSpot(type) {
    let x = RINK.CENTER_X;
    let y = RINK.CENTER_Y;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const side = rng() < 0.5 ? -1 : 1;
      x = RINK.CENTER_X + side * (140 + rng() * 190);
      y = RINK.TOP + 150 + rng() * (RINK.BOTTOM - RINK.TOP - 300);
      let clear = Math.abs(x - RINK.CENTER_X) > 120;
      if (clear) {
        for (const p of g.paddles) {
          if (Math.hypot(p.x - x, p.y - y) < p.r + POWERUP_R + 70) {
            clear = false;
            break;
          }
        }
      }
      if (clear) break;
    }
    return { x, y };
  }

  function spawnPowerup() {
    let type = POWERUP_TYPES[pick(POWERUP_TYPES.length)];
    if (type === g.lastPowerupType) {
      // 避免连续两次同款：随机换到其它类型
      const others = POWERUP_TYPES.filter((t) => t !== type);
      type = others[pick(others.length)];
    }
    g.lastPowerupType = type;
    const spot = findPowerupSpot(type);
    const item = { id: g.nextPowerupId, type, x: spot.x, y: spot.y, ttl: POWERUP_TTL_MS };
    g.nextPowerupId += 1;
    g.powerups.push(item);
    emit('powerup-spawn', { id: item.id, powerup: type, x: Math.round(item.x), y: Math.round(item.y) });
  }

  function updatePowerupSpawn(dtMs) {
    if (g.phase !== 'play') return;
    g.spawnTimer -= dtMs;
    if (g.spawnTimer > 0) return;
    if (g.powerups.length > 0) {
      g.spawnTimer = 700;
      return;
    }
    spawnPowerup();
    if (g.arenaEventId === 'powerRush') g.spawnTimer = 3600 + rng() * 2000;
    else g.spawnTimer = POWERUP_GAP_MIN + rng() * (POWERUP_GAP_MAX - POWERUP_GAP_MIN);
  }

  function checkPickups() {
    if (g.phase !== 'play' && g.phase !== 'sudden') return;
    for (let i = g.powerups.length - 1; i >= 0; i -= 1) {
      const item = g.powerups[i];
      let bestSlot = -1;
      let bestDist = Infinity;
      for (const p of g.paddles) {
        const d = Math.hypot(p.x - item.x, p.y - item.y);
        if (d <= p.r + POWERUP_R && d < bestDist) {
          bestDist = d;
          bestSlot = p.slot;
        }
      }
      if (bestSlot < 0) continue;
      g.powerups.splice(i, 1);
      g.history.pickups[bestSlot] += 1;
      addEnergy(bestSlot, 6);
      if (item.type === 'split') {
        // 分裂球：立刻向对方球门射出 2 颗额外光球
        spawnExtras(bestSlot);
      } else if (item.type === 'freeze') {
        // 冻结：给对手挂上 2.2s 冻结（刷新而不是叠加）
        const target = 1 - bestSlot;
        const frozen = g.effects.find((e) => e.slot === target && e.type === 'freeze');
        if (frozen) {
          frozen.left = FREEZE_MS;
          frozen.dur = FREEZE_MS;
        } else {
          g.effects.push({ slot: target, type: 'freeze', left: FREEZE_MS, dur: FREEZE_MS });
        }
      } else {
        addEffect(bestSlot, item.type);
      }
      emit('powerup', {
        slot: bestSlot,
        powerup: item.type,
        x: Math.round(item.x),
        y: Math.round(item.y),
        ms: POWERUP_MS[item.type],
      });
    }
  }

  function tickPowerups(dtMs) {
    for (let i = g.powerups.length - 1; i >= 0; i -= 1) {
      const item = g.powerups[i];
      item.ttl -= dtMs;
      if (item.ttl <= 0) {
        g.powerups.splice(i, 1);
        emit('powerup-expire', { id: item.id, powerup: item.type, x: Math.round(item.x), y: Math.round(item.y) });
      }
    }
    for (let i = g.effects.length - 1; i >= 0; i -= 1) {
      const e = g.effects[i];
      e.left -= dtMs;
      if (e.left <= 0) {
        g.effects.splice(i, 1);
        emit('powerup-end', { slot: e.slot, powerup: e.type, reason: 'expired' });
        if (e.type === 'wide') refreshRadius(e.slot);
      }
    }
  }

  // ---------- 结束 ----------
  function finish(winner, reason) {
    if (g.phase === 'over') return;
    g.phase = 'over';
    const scoreStr = `${g.score[0]} : ${g.score[1]}`;
    const summary = g.sudden
      ? `${scoreStr} · 金球制胜`
      : reason === RINK.WIN_REASON_SCORE
        ? `${scoreStr} · 先到 ${RINK.FIRST_TO} 球`
        : `${scoreStr} · 90 秒`;
    const kmh = (v) => `${Math.round(v * 0.036)} km/h`;
    // MVP：按贡献值（进球×10 + 击球×0.5 + 道具×3 + 超载×4 + 超载进球×3 + 拦截×5）评选，同分给胜者
    const contrib = [0, 1].map(
      (i) =>
        g.score[i] * 10 +
        g.history.hits[i] * 0.5 +
        g.history.pickups[i] * 3 +
        g.odCount[i] * 4 +
        g.history.odGoals[i] * 3 +
        g.history.blocks[i] * 5,
    );
    let mvp = winner === 0 || winner === 1 ? winner : null;
    if (contrib[0] !== contrib[1]) mvp = contrib[0] > contrib[1] ? 0 : 1;
    g.resultData = {
      winner: winner === 0 || winner === 1 ? winner : null,
      reason,
      stats: {
        // 统一结算格式（App 结算层直接渲染）
        summary,
        rows: [
          { label: '进球', p1: String(g.score[0]), p2: String(g.score[1]) },
          { label: '击球', p1: String(g.history.hits[0]), p2: String(g.history.hits[1]) },
          { label: '最猛一击', p1: kmh(g.history.maxHit[0]), p2: kmh(g.history.maxHit[1]) },
          { label: '道具', p1: String(g.history.pickups[0]), p2: String(g.history.pickups[1]) },
          { label: '护盾拦截', p1: String(g.history.blocks[0]), p2: String(g.history.blocks[1]) },
          { label: '超载', p1: String(g.odCount[0]), p2: String(g.odCount[1]) },
          { label: 'MVP', p1: mvp === 0 ? '★ MVP' : '—', p2: mvp === 1 ? '★ MVP' : '—' },
        ],
        // 额外结构化字段（游戏自用 / 调试）
        score: [g.score[0], g.score[1]],
        hits: [g.history.hits[0], g.history.hits[1]],
        powerups: [g.history.pickups[0], g.history.pickups[1]],
        blocks: [g.history.blocks[0], g.history.blocks[1]],
        maxHit: [Math.round(g.history.maxHit[0]), Math.round(g.history.maxHit[1])],
        overdrives: [g.odCount[0], g.odCount[1]],
        overdriveGoals: [g.history.odGoals[0], g.history.odGoals[1]],
        energyEarned: [Math.round(g.history.energyEarned[0]), Math.round(g.history.energyEarned[1])],
        mvp,
        arenaEvent: { id: g.arenaEventId, cn: g.arenaEvent.cn, en: g.arenaEvent.en, desc: g.arenaEvent.desc },
        goals: g.history.goals.slice(),
        durationMs: Math.round(g.playElapsed),
        matchMs: RINK.MATCH_MS,
        firstTo: RINK.FIRST_TO,
        sudden: g.sudden,
        p1: { score: g.score[0], hits: g.history.hits[0], powerups: g.history.pickups[0] },
        p2: { score: g.score[1], hits: g.history.hits[1], powerups: g.history.pickups[1] },
      },
    };
  }

  function resetPuck() {
    const pk = g.puck;
    pk.x = RINK.CENTER_X;
    pk.y = RINK.CENTER_Y;
    pk.vx = 0;
    pk.vy = 0;
    pk.spin = 0;
    pk.active = false;
    g.extras.length = 0;
  }

  function beginKickoff(mode) {
    g.phase = 'kickoff';
    g.kickoffMode = mode;
    g.kickoffLeft = RINK.KICKOFF_MS;
    g.goalLeft = 0;
    g.stillMs = 0;
    resetPaddles();
    resetPuck();
    emit('kickoff', { mode, ms: RINK.KICKOFF_MS });
  }

  function beginSuddenDeath() {
    g.sudden = true;
    g.playElapsed = RINK.MATCH_MS;
    g.lastSecond = 0;
    emit('sudden-death', { score: [g.score[0], g.score[1]] });
    beginKickoff('sudden');
  }

  function resolveTimeUp() {
    g.playElapsed = Math.min(g.playElapsed, RINK.MATCH_MS);
    if (g.score[0] === g.score[1]) {
      beginSuddenDeath();
    } else {
      finish(g.score[0] > g.score[1] ? 0 : 1, RINK.WIN_REASON_TIME);
    }
  }

  function serve() {
    resetPuck();
    const pk = g.puck;
    const dir = rng() < 0.5 ? -1 : 1;
    const angle = (rng() * 2 - 1) * SERVE_ANGLE; // 保证不是直线，球不会直接送到球拍上
    const speed = serveSpeed();
    pk.vx = Math.cos(angle) * speed * dir;
    pk.vy = Math.sin(angle) * speed;
    pk.spin = 0;
    pk.active = true;
    g.kickoffLeft = 0;
    if (g.sudden) {
      g.phase = 'sudden';
      emit('serve', { dir, speed: Math.round(speed), sudden: true });
      return;
    }
    g.phase = 'play';
    // 极端情况：进球后时钟已在 0（压哨球）→ 立刻结算 / 金球
    if (g.playElapsed >= RINK.MATCH_MS) {
      resolveTimeUp();
      return;
    }
    emit('serve', { dir, speed: Math.round(speed) });
  }

  // ---------- 物理 ----------
  function wallHit(side, x, y, speed) {
    if (g.clock - g.lastWallClock < 55) return;
    g.lastWallClock = g.clock;
    emit('wall-hit', { side, x: Math.round(x), y: Math.round(y), speed: Math.round(speed) });
  }

  function collidePosts() {
    const pk = g.puck;
    const posts = [
      [RINK.LEFT, g.goalTop],
      [RINK.LEFT, g.goalBottom],
      [RINK.RIGHT, g.goalTop],
      [RINK.RIGHT, g.goalBottom],
    ];
    const minD = RINK.PUCK_R + RINK.POST_R;
    for (const [px, py] of posts) {
      let dx = pk.x - px;
      let dy = pk.y - py;
      let d = Math.hypot(dx, dy);
      if (d >= minD) continue;
      if (d < 0.001) {
        dx = pk.vx === 0 ? 1 : -Math.sign(pk.vx);
        dy = 0;
        d = 1;
      }
      const nx = dx / d;
      const ny = dy / d;
      pk.x = px + nx * minD;
      pk.y = py + ny * minD;
      const vn = pk.vx * nx + pk.vy * ny;
      if (vn < 0) {
        pk.vx -= (1 + POST_E) * vn * nx;
        pk.vy -= (1 + POST_E) * vn * ny;
        pk.vx *= 0.98;
        pk.vy *= 0.98;
        if (g.clock - g.lastPostClock > 60) {
          g.lastPostClock = g.clock;
          emit('post-hit', { x: Math.round(px), y: Math.round(py), speed: Math.round(Math.hypot(pk.vx, pk.vy)) });
        }
      }
    }
  }

  function collideShields() {
    const pk = g.puck;
    for (const slot of [0, 1]) {
      if (!hasEffect(slot, 'shield')) continue;
      if (pk.y < g.goalTop - 12 || pk.y > g.goalBottom + 12) continue;
      const sx = shieldX(slot);
      if (slot === 0) {
        if (!(pk.vx < 0)) continue;
        if (!(pk.x - RINK.PUCK_R <= sx)) continue;
        if (pk.x < RINK.LEFT - RINK.PUCK_R) continue; // 已经完全越过门线，不再救
        pk.x = sx + RINK.PUCK_R;
        const speed = Math.hypot(pk.vx, pk.vy) * SHIELD_E;
        pk.vx = Math.abs(pk.vx) * SHIELD_E + 160;
        pk.vy = pk.vy * 0.9;
        pk.spin *= 0.4;
        g.history.blocks[slot] += 1;
        addEnergy(slot, 14);
        emit('shield-hit', { slot, x: Math.round(sx), y: Math.round(pk.y), speed: Math.round(speed) });
        removeEffect(slot, 'shield', 'used');
      } else {
        if (!(pk.vx > 0)) continue;
        if (!(pk.x + RINK.PUCK_R >= sx)) continue;
        if (pk.x > RINK.RIGHT + RINK.PUCK_R) continue;
        pk.x = sx - RINK.PUCK_R;
        const speed = Math.hypot(pk.vx, pk.vy) * SHIELD_E;
        pk.vx = -(Math.abs(pk.vx) * SHIELD_E + 160);
        pk.vy = pk.vy * 0.9;
        pk.spin *= 0.4;
        g.history.blocks[slot] += 1;
        addEnergy(slot, 14);
        emit('shield-hit', { slot, x: Math.round(sx), y: Math.round(pk.y), speed: Math.round(speed) });
        removeEffect(slot, 'shield', 'used');
      }
    }
  }

  function collidePaddles() {
    const pk = g.puck;
    for (const p of g.paddles.slice()) {
      let dx = pk.x - p.x;
      let dy = pk.y - p.y;
      const minD = p.r + RINK.PUCK_R;
      let d = Math.hypot(dx, dy);
      if (d >= minD) continue;
      if (d < 0.001) {
        dx = p.slot === 0 ? 1 : -1;
        dy = 0;
        d = 1;
      }
      const nx = dx / d;
      const ny = dy / d;
      // 位置修正：把球推到球拍外
      pk.x = p.x + nx * minD;
      pk.y = p.y + ny * minD;
      const rvx = pk.vx - p.vx;
      const rvy = pk.vy - p.vy;
      const vn = rvx * nx + rvy * ny;
      if (vn >= 0) continue; // 正在分离
      // 超载：更强的弹性 / 传递 / 最小弹出速度
      const od = isOverdrive(p.slot);
      const rest = od ? OVERDRIVE_E : PADDLE_E;
      const transfer = od ? OVERDRIVE_TRANSFER : PADDLE_TRANSFER;
      const minRebound = od ? OVERDRIVE_MIN_REBOUND : PADDLE_MIN_REBOUND;
      // 冲量 + 球拍速度传递
      const j = -(1 + rest) * vn;
      pk.vx += j * nx + p.vx * transfer;
      pk.vy += j * ny + p.vy * transfer;
      // 切向相对速度 → 旋度（香蕉球）
      const tx = -ny;
      const ty = nx;
      const vt = (pk.vx - p.vx) * tx + (pk.vy - p.vy) * ty;
      const spinGain = vt * 0.0015 + (p.vx * tx + p.vy * ty) * 0.0011;
      pk.spin = clamp(pk.spin * 0.55 + spinGain, -SPIN_MAX, SPIN_MAX);
      // 保证球被“打出去”，不粘拍
      let vnAfter = pk.vx * nx + pk.vy * ny;
      if (vnAfter < minRebound) {
        const add = minRebound - vnAfter;
        pk.vx += add * nx;
        pk.vy += add * ny;
      }
      // 涡轮：本次击球球速爆发并消耗
      let turbo = false;
      if (hasEffect(p.slot, 'turbo')) {
        const sp = Math.hypot(pk.vx, pk.vy);
        const target = Math.min(MAX_PUCK_SPEED, Math.max(sp * TURBO_HIT_MULT, sp + 260));
        if (sp > 0.01) {
          pk.vx = (pk.vx / sp) * target;
          pk.vy = (pk.vy / sp) * target;
        }
        turbo = true;
        removeEffect(p.slot, 'turbo', 'used');
      }
      // 超载：击球球速再爆发
      if (od) {
        const sp = Math.hypot(pk.vx, pk.vy);
        const target = Math.min(MAX_PUCK_SPEED, Math.max(sp * OVERDRIVE_HIT_MULT, sp + 280));
        if (sp > 0.01) {
          pk.vx = (pk.vx / sp) * target;
          pk.vy = (pk.vy / sp) * target;
        }
      }
      // 速度上限
      let sp = Math.hypot(pk.vx, pk.vy);
      if (sp > MAX_PUCK_SPEED) {
        pk.vx = (pk.vx / sp) * MAX_PUCK_SPEED;
        pk.vy = (pk.vy / sp) * MAX_PUCK_SPEED;
        sp = MAX_PUCK_SPEED;
      }
      g.history.hits[p.slot] += 1;
      if (sp > g.history.maxHit[p.slot]) g.history.maxHit[p.slot] = sp;
      addEnergy(p.slot, 5);
      if (g.clock - g.lastHitClock[p.slot] > 80) {
        g.lastHitClock[p.slot] = g.clock;
        emit('paddle-hit', {
          slot: p.slot,
          x: Math.round(pk.x),
          y: Math.round(pk.y),
          speed: Math.round(sp),
          turbo,
          overdrive: od,
        });
      }
      if (turbo) emit('turbo-hit', { slot: p.slot, x: Math.round(pk.x), y: Math.round(pk.y) });
    }
  }

  function scoreGoal(by, px, py, isExtra = false) {
    const pk = g.puck;
    const doubled = hasEffect(by, 'double');
    const points = doubled ? 2 : 1;
    g.score[by] += points;
    const isSudden = g.sudden;
    g.history.goals.push({
      by,
      at: Math.round(g.playElapsed),
      double: doubled,
      sudden: isSudden,
      extra: Boolean(isExtra),
      score: [g.score[0], g.score[1]],
    });
    emit('goal', {
      by,
      points,
      double: doubled,
      golden: doubled,
      sudden: isSudden,
      extra: Boolean(isExtra),
      score: [g.score[0], g.score[1]],
      x: Math.round(px),
      y: Math.round(py),
    });
    // 能量：进球方 +18，失球方 +8；超载期间不积攒。超载中进球单独计数。
    addEnergy(by, 18);
    addEnergy(1 - by, 8);
    if (g.odLeft[by] > 0) g.history.odGoals[by] += 1;
    if (doubled) removeEffect(by, 'double', 'used');
    if (isExtra) g.extras.length = 0;
    pk.active = false;
    pk.vx = 0;
    pk.vy = 0;
    pk.spin = 0;
    for (const p of g.paddles) {
      p.vx = 0;
      p.vy = 0;
    }
    if (isSudden) {
      finish(by, RINK.WIN_REASON_SUDDEN);
      return;
    }
    if (g.score[by] >= RINK.FIRST_TO) {
      finish(by, RINK.WIN_REASON_SCORE);
      return;
    }
    g.phase = 'goal';
    g.goalLeft = RINK.GOAL_PAUSE_MS;
    g.kickoffMode = 'goal';
  }

  function collideWalls() {
    const pk = g.puck;
    const r = RINK.PUCK_R;
    // 上下墙
    if (pk.y - r < RINK.TOP) {
      pk.y = RINK.TOP + r;
      if (pk.vy < 0) {
        pk.vy = -pk.vy * WALL_E;
        pk.vx *= 0.985;
        pk.spin *= 0.85;
        wallHit('top', pk.x, RINK.TOP, Math.hypot(pk.vx, pk.vy));
      }
    } else if (pk.y + r > RINK.BOTTOM) {
      pk.y = RINK.BOTTOM - r;
      if (pk.vy > 0) {
        pk.vy = -pk.vy * WALL_E;
        pk.vx *= 0.985;
        pk.spin *= 0.85;
        wallHit('bottom', pk.x, RINK.BOTTOM, Math.hypot(pk.vx, pk.vy));
      }
    }
    // 左门（P1 守）—— P2 得分
    if (pk.x - r < RINK.LEFT) {
      if (inMouth(pk.y, g.goalTop, g.goalBottom)) {
        if (pk.vx < 0 || pk.x + r < RINK.LEFT) {
          scoreGoal(1, pk.x, pk.y);
          return;
        }
        // 球在门洞里但正往外走：允许
      } else {
        pk.x = RINK.LEFT + r;
        if (pk.vx < 0) {
          pk.vx = -pk.vx * WALL_E;
          pk.vy *= 0.985;
          pk.spin *= 0.85;
          wallHit('left', RINK.LEFT, pk.y, Math.hypot(pk.vx, pk.vy));
        }
      }
    }
    // 右门（P2 守）—— P1 得分
    if (pk.x + r > RINK.RIGHT) {
      if (inMouth(pk.y, g.goalTop, g.goalBottom)) {
        if (pk.vx > 0 || pk.x - r > RINK.RIGHT) {
          scoreGoal(0, pk.x, pk.y);
          return;
        }
      } else {
        pk.x = RINK.RIGHT - r;
        if (pk.vx > 0) {
          pk.vx = -pk.vx * WALL_E;
          pk.vy *= 0.985;
          pk.spin *= 0.85;
          wallHit('right', RINK.RIGHT, pk.y, Math.hypot(pk.vx, pk.vy));
        }
      }
    }
  }

  function stepPuck(sdt) {
    const pk = g.puck;
    if (!pk.active) return;
    // 摩擦：急流带内几乎不减速
    const inRush = Boolean(g.rushZones && g.rushZones.some(([a, b]) => pk.x >= a && pk.x <= b));
    const damp = Math.exp(-(inRush ? RUSH_FRICTION : PUCK_FRICTION) * sdt);
    pk.vx *= damp;
    pk.vy *= damp;
    // 旋度衰减 + Magnus 弧线
    pk.spin *= Math.exp(-SPIN_DECAY * sdt);
    let speed = Math.hypot(pk.vx, pk.vy);
    if (speed > 0.01 && Math.abs(pk.spin) > 0.01) {
      const ux = pk.vx / speed;
      const uy = pk.vy / speed;
      pk.vx += -uy * pk.spin * CURVE_ACCEL * sdt;
      pk.vy += ux * pk.spin * CURVE_ACCEL * sdt;
    }
    // 磁力：把球轻轻吸向持有者球拍
    for (const slot of [0, 1]) {
      if (!hasEffect(slot, 'magnet')) continue;
      const p = g.paddles[slot];
      const dx = p.x - pk.x;
      const dy = p.y - pk.y;
      const d = Math.hypot(dx, dy);
      if (d > 1 && d < MAGNET_RANGE) {
        const fall = 1 - d / MAGNET_RANGE;
        const acc = MAGNET_ACCEL * fall * (0.55 + 0.45 * fall);
        pk.vx += (dx / d) * acc * sdt;
        pk.vy += (dy / d) * acc * sdt;
      }
    }
    // 急流带：沿当前运动方向持续加速
    if (inRush) {
      const rs = Math.hypot(pk.vx, pk.vy);
      if (rs > 40) {
        pk.vx += (pk.vx / rs) * RUSH_ACCEL * sdt;
        pk.vy += (pk.vy / rs) * RUSH_ACCEL * sdt;
      }
    }
    // 速度上限
    speed = Math.hypot(pk.vx, pk.vy);
    if (speed > MAX_PUCK_SPEED) {
      pk.vx = (pk.vx / speed) * MAX_PUCK_SPEED;
      pk.vy = (pk.vy / speed) * MAX_PUCK_SPEED;
    }
    // 积分
    pk.x += pk.vx * sdt;
    pk.y += pk.vy * sdt;
    // 碰撞顺序：门柱 → 护盾 → 球拍 → 墙/门
    collidePosts();
    collideShields();
    collidePaddles();
    collideWalls();
  }

  // 分裂球：额外光球（只给持有者得分；碰拍/墙会反弹；5 秒后消失）
  function stepExtras(sdt) {
    const list = g.extras;
    if (!list.length) return;
    const r = RINK.PUCK_R;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const e = list[i];
      e.ttl -= sdt * 1000;
      if (e.ttl <= 0) {
        list.splice(i, 1);
        continue;
      }
      const damp = Math.exp(-0.12 * sdt);
      e.vx *= damp;
      e.vy *= damp;
      let sp = Math.hypot(e.vx, e.vy);
      if (sp > MAX_PUCK_SPEED) {
        e.vx = (e.vx / sp) * MAX_PUCK_SPEED;
        e.vy = (e.vy / sp) * MAX_PUCK_SPEED;
      }
      e.x += e.vx * sdt;
      e.y += e.vy * sdt;
      // 与球拍碰撞（轻轻弹开；不给能量/统计，避免滚雪球）
      for (const p of g.paddles) {
        const dx = e.x - p.x;
        const dy = e.y - p.y;
        const minD = p.r + r;
        let d = Math.hypot(dx, dy);
        if (d >= minD) continue;
        if (d < 0.001) d = 1;
        const nx = dx / d;
        const ny = dy / d;
        e.x = p.x + nx * minD;
        e.y = p.y + ny * minD;
        const vn = e.vx * nx + e.vy * ny;
        if (vn < 0) {
          e.vx -= 1.85 * vn * nx;
          e.vy -= 1.85 * vn * ny;
        }
      }
      // 上下墙
      if (e.y - r < RINK.TOP) {
        e.y = RINK.TOP + r;
        if (e.vy < 0) e.vy = -e.vy * WALL_E;
      } else if (e.y + r > RINK.BOTTOM) {
        e.y = RINK.BOTTOM - r;
        if (e.vy > 0) e.vy = -e.vy * WALL_E;
      }
      // 左右门：只算持有者的进攻方向，自家门弹回
      if (e.x - r < RINK.LEFT) {
        if (inMouth(e.y, g.goalTop, g.goalBottom) && e.owner === 1 && e.vx < 0) {
          scoreGoal(1, e.x, e.y, true);
          return;
        }
        e.x = RINK.LEFT + r;
        if (e.vx < 0) e.vx = -e.vx * WALL_E;
      } else if (e.x + r > RINK.RIGHT) {
        if (inMouth(e.y, g.goalTop, g.goalBottom) && e.owner === 0 && e.vx > 0) {
          scoreGoal(0, e.x, e.y, true);
          return;
        }
        e.x = RINK.RIGHT - r;
        if (e.vx > 0) e.vx = -e.vx * WALL_E;
      }
    }
  }

  // ---------- 生命周期 ----------
  resetPaddles();
  resetPuck();
  g.phase = 'kickoff';
  g.kickoffMode = 'start';
  g.kickoffLeft = RINK.KICKOFF_MS;
  emit('kickoff', { mode: 'start', ms: RINK.KICKOFF_MS });

  function input(slot, payload) {
    if (slot !== 0 && slot !== 1) return;
    if (g.phase === 'over') return;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    if (payload.type === 'overdrive') {
      activateOverdrive(slot);
      return;
    }
    if (payload.type !== 'move') return;
    const nx = payload.x;
    const ny = payload.y;
    if (typeof nx !== 'number' || typeof ny !== 'number') return;
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    const x = RINK.LEFT + clamp(nx, 0, 1) * (RINK.RIGHT - RINK.LEFT);
    const y = RINK.TOP + clamp(ny, 0, 1) * (RINK.BOTTOM - RINK.TOP);
    const p = g.paddles[slot];
    const c = clampPaddle(slot, x, y, p.r);
    p.tx = c.x;
    p.ty = c.y;
  }

  function tick(dtMs) {
    let dt = Number(dtMs);
    if (!Number.isFinite(dt) || dt <= 0) return;
    if (dt > MAX_TICK_DT) dt = MAX_TICK_DT;
    if (g.phase === 'over') return;
    g.clock += dt;

    // 道具/效果/超载计时（庆祝与准备阶段也继续走，暂停时保留剩余时间）
    tickPowerups(dt);
    tickOverdrives(dt);

    if (g.phase === 'goal') {
      g.goalLeft -= dt;
      if (g.goalLeft <= 0) beginKickoff('goal');
      return;
    }
    if (g.phase === 'kickoff') {
      movePaddles(dt);
      g.kickoffLeft -= dt;
      if (g.kickoffLeft <= 0) serve();
      return;
    }

    // play / sudden
    if (g.phase === 'play') {
      g.playElapsed += dt;
      updatePowerupSpawn(dt);
    }
    const steps = Math.max(1, Math.min(80, Math.ceil(dt / MAX_SUBSTEP_MS)));
    const sdt = dt / steps / 1000;
    for (let i = 0; i < steps; i += 1) {
      if (g.phase !== 'play' && g.phase !== 'sudden') break;
      movePaddles(dt / steps);
      stepPuck(sdt);
      if (g.phase !== 'play' && g.phase !== 'sudden') break;
      if (g.extras.length) stepExtras(sdt);
    }
    // 拾取判定（每 tick 一次，球拍一帧移动最多 ~38px，不会穿过道具）
    if (g.phase === 'play' || g.phase === 'sudden') checkPickups();

    // 死球：球几乎停住超过 2.6s → 回中圈重新开球（避免两人都不动时比赛卡死）
    if (g.phase === 'play' || g.phase === 'sudden') {
      const sp = Math.hypot(g.puck.vx, g.puck.vy);
      if (g.puck.active && sp < 30) g.stillMs += dt;
      else g.stillMs = 0;
      if (g.stillMs >= 2600) {
        g.stillMs = 0;
        const mode = g.sudden ? 'sudden' : 'dead';
        emit('dead-puck', { mode });
        beginKickoff(mode);
        return;
      }
    }

    if (g.phase === 'play') {
      if (g.playElapsed >= RINK.MATCH_MS) {
        resolveTimeUp();
        return;
      }
      const sec = Math.ceil((RINK.MATCH_MS - g.playElapsed) / 1000);
      if (sec !== g.lastSecond) {
        g.lastSecond = sec;
        if (sec >= 1 && sec <= 10) emit('final-ten', { left: sec });
      }
    }
  }

  function snapshot() {
    const timeLeft = Math.max(0, RINK.MATCH_MS - g.playElapsed);
    let pauseLeft = 0;
    if (g.phase === 'kickoff') pauseLeft = Math.max(0, g.kickoffLeft);
    else if (g.phase === 'goal') pauseLeft = Math.max(0, g.goalLeft);
    const golden = hasEffect(0, 'double') || hasEffect(1, 'double');
    const snap = {
      v: 1,
      phase: g.phase,
      kickoffMode: g.kickoffMode,
      sudden: g.sudden,
      timeLeft: Math.round(timeLeft),
      playElapsed: Math.round(g.playElapsed),
      pauseLeft: Math.round(pauseLeft),
      score: [g.score[0], g.score[1]],
      firstTo: RINK.FIRST_TO,
      matchMs: RINK.MATCH_MS,
      kickoffMs: RINK.KICKOFF_MS,
      goalPauseMs: RINK.GOAL_PAUSE_MS,
      paddles: g.paddles.map((p) => ({
        x: r1(p.x),
        y: r1(p.y),
        vx: Math.round(p.vx),
        vy: Math.round(p.vy),
        r: p.r,
      })),
      puck: {
        x: r1(g.puck.x),
        y: r1(g.puck.y),
        vx: Math.round(g.puck.vx),
        vy: Math.round(g.puck.vy),
        spin: r2(g.puck.spin),
        active: g.puck.active,
        golden,
      },
      powerups: g.powerups.map((p) => ({
        id: p.id,
        type: p.type,
        x: r1(p.x),
        y: r1(p.y),
        ttl: Math.max(0, Math.round(p.ttl)),
      })),
      effects: g.effects.map((e) => ({ slot: e.slot, type: e.type, left: Math.max(0, Math.round(e.left)), dur: e.dur })),
      energy: [Math.round(g.energy[0]), Math.round(g.energy[1])],
      od: [Math.round(g.odLeft[0]), Math.round(g.odLeft[1])],
      extras: g.extras.map((e) => [r1(e.x), r1(e.y), e.owner]),
      arena: {
        w: RINK.W,
        h: RINK.H,
        left: RINK.LEFT,
        right: RINK.RIGHT,
        top: RINK.TOP,
        bottom: RINK.BOTTOM,
        goalTop: g.goalTop,
        goalBottom: g.goalBottom,
        cx: RINK.CENTER_X,
        cy: RINK.CENTER_Y,
        mouthInset: RINK.MOUTH_INSET,
        event: g.arenaEvent.zones
          ? { id: g.arenaEvent.id, cn: g.arenaEvent.cn, en: g.arenaEvent.en, desc: g.arenaEvent.desc, zones: g.arenaEvent.zones }
          : { id: g.arenaEvent.id, cn: g.arenaEvent.cn, en: g.arenaEvent.en, desc: g.arenaEvent.desc },
      },
    };
    if (g.resultData) {
      snap.winner = g.resultData.winner;
      snap.reason = g.resultData.reason;
    }
    return snap;
  }

  function events() {
    const out = g.events;
    g.events = [];
    return out;
  }

  function result() {
    return g.resultData;
  }

  return {
    // 契约接口
    input,
    tick,
    snapshot,
    events,
    result,
    // 内部状态（白盒测试 / 调试用）
    state: g,
    // 只读常量，方便测试与调试
    rules: RINK,
  };
}

export default {
  id: 'neon-rink',
  title: '霓虹冰球',
  tickRate: 60,
  create(ctx) {
    return createNeonRink(ctx);
  },
};
