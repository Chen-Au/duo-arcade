// 霓虹靶场 NEON RANGE · 服务器权威插件
//
// 规则（与 public/js/game-meta.js 展示文案一致）：
// - 60 秒一局。两台设备看到同一套光靶（同一时间、相同位置/类型/轨迹/剩余时间），各打各的「命中记录」，互不抢靶。
// - 普通光靶 10 分，金色光靶 30 分；光靶存活 1.2–2.4s，随比赛推进出现更快、飞得更快；金靶略稀有（约 14%，保底约 6.5s 至少一个）。
// - 射击：客户端只发 { type:'shoot', x, y }（x/y 为 0..1 归一化坐标，0=左/上）。服务器按收到输入时的靶场状态，
//   命中「未命中过（对该玩家）、存活、距离 <= 半径 + 容错」的最近光靶；每个靶每位玩家只能命中一次，
//   一个玩家命中后靶还在，另一位玩家仍可命中。
// - 连击：连续命中 combo +1（先 +1 再计分）；倍率 = 1 + min(combo, 10) × 0.1（上限 ×2.0）；
//   得分 = round(基础分 × 倍率)。空枪（未命中任何可命中光靶）中断连击；过速/非法输入被拒绝，不算空枪、不中断连击。
// - 射速：每位玩家每 120ms 最多 1 发；更快的点击被拒绝（< 24ms 的洪泛点击直接静默丢弃，不广播）。
// - 60 秒结束分高者胜；同分进入 10 秒「金靶加时」：场地中央出现一个高价值金靶（+30 × 当前倍率，命中即胜），
//   先命中者直接获胜；10 秒内无人命中则仍为平局（winner = null）。
// - 结算统一为 { winner: 0|1|null, reason: 'finished', stats: { summary, rows: [{label, p1, p2}], ... } }。
//
// 公平/防作弊：
// - 服务器只信 x/y 输入；不接受任何客户端分数、命中、时间与随机数。
// - 计时、靶生成、移动、判定全部用 tick 的累计时间 / 固定步长 / 注入的 rng，不依赖 wall clock（ctx.now 仅用于射速限制与输入到达时刻）。
// - 世界坐标 1000×600（快照内为逻辑坐标，客户端按自己的靶场矩形归一化映射）；x/y 归一化后乘 W/H 判定。
//
// 快照/事件（客户端 public/js/games/neon-range.js 对应）：
// - snapshot: { v, phase:'playing'|'overtime'|'over', elapsed, left, score, combo, mult, hits, targets:[{id,kind,x,y,r,rem,life,hit:[0|1,0|1]}], finalTen, ot, w, h }
// - events: match-start, golden-target, hit, miss, reject, speed-up, final-ten, time-up, overtime-start, match-over

export const NEON_RANGE = Object.freeze({
  tickRate: 60,
  W: 1000,
  H: 600,

  // 场地与光靶
  EDGE: 26, // 光靶中心至少离场边 = EDGE + r，保证光靶完整留在靶场内
  NORMAL_R: 34,
  GOLD_R: 44,
  OT_GOLD_R: 58,
  NORMAL_POINTS: 10,
  GOLD_POINTS: 30,
  HIT_SLACK: 18, // 命中容错（逻辑像素）
  MAX_SPAWN_TRIES: 10,
  SPAWN_CLEARANCE: 46, // 光靶之间尽量留出的净空（逻辑像素）

  // 时间
  MATCH_MS: 60000,
  OVERTIME_MS: 10000,
  FINAL_TEN_MS: 10000,
  FIRST_SPAWN_MS: 420,
  FULL_RETRY_MS: 140,
  MAX_TICK_DT: 100,

  // 连击 / 计分
  COMBO_CAP: 10,
  COMBO_STEP: 0.1,
  COMBO_MAX: 999,

  // 金靶
  GOLD_CHANCE: 0.14,
  GOLD_FIRST_MS: 2400,
  GOLD_PITY_MS: 6500,
  GOLD_LIFE_BONUS_MS: 260,
  GOLD_LIFE_MAX_MS: 2400,

  // 射速
  SHOT_COOLDOWN_MS: 120,
  HARD_DROP_GAP_MS: 24,
  REJECT_NOTICE_GAP_MS: 150,

  // 加速档（20s / 40s 各提一档）
  TIER_AT_MS: Object.freeze([0, 20000, 40000]),
});

// 三档节奏参数（0-20s / 20-40s / 40-60s）。数值单位：ms、逻辑像素/秒、Hz。
export const NEON_RANGE_TIERS = Object.freeze([
  Object.freeze({
    gap: Object.freeze([760, 940]),
    life: Object.freeze([1550, 2400]),
    drift: Object.freeze([46, 96]),
    bobAmp: Object.freeze([18, 42]),
    bobHz: Object.freeze([0.5, 0.85]),
    orbitAmp: Object.freeze([36, 68]),
    orbitRad: Object.freeze([1.5, 2.3]),
    maxAlive: 4,
  }),
  Object.freeze({
    gap: Object.freeze([600, 750]),
    life: Object.freeze([1400, 2100]),
    drift: Object.freeze([66, 126]),
    bobAmp: Object.freeze([24, 52]),
    bobHz: Object.freeze([0.65, 1.05]),
    orbitAmp: Object.freeze([46, 82]),
    orbitRad: Object.freeze([1.8, 2.7]),
    maxAlive: 5,
  }),
  Object.freeze({
    gap: Object.freeze([450, 570]),
    life: Object.freeze([1250, 1800]),
    drift: Object.freeze([88, 162]),
    bobAmp: Object.freeze([32, 64]),
    bobHz: Object.freeze([0.8, 1.25]),
    orbitAmp: Object.freeze([56, 96]),
    orbitRad: Object.freeze([2.1, 3.1]),
    maxAlive: 6,
  }),
]);

// ============================================================================
// Season 2「深水靶场」参数（mode: 's2'，默认 classic 不带这些机制）
// ============================================================================
export const NEON_RANGE_S2 = Object.freeze({
  MODE: 's2',
  // 三阶段：热身 0–20s → 提速 20–40s → Boss/金靶狂潮 40–60s
  PHASE_AT_MS: Object.freeze([0, 20000, 40000]),
  PHASE_NAMES: Object.freeze(['warmup', 'speed', 'boss']),
  PHASE_LABELS: Object.freeze(['热身', '提速', 'Boss 狂潮']),
  // 握手窗口：开局 1.5 秒内且双方尚未开火
  HANDOFF_MAX_MS: 1500,

  // 新靶种
  SHIELD_R: 40,
  SHIELD_HP: 2,
  SHIELD_POINTS: 24, // 第二击（破盾后）基础分
  BOMB_R: 35,
  BOMB_PENALTY: 12, // 误击扣分（分数不低于 0）
  BOMB_LIFE_MS: Object.freeze([900, 1500]),
  SPLIT_R: 36,
  SPLIT_POINTS: 14,
  SPLIT_CHILDREN: 2,
  MINI_R: 21,
  MINI_POINTS: 8,
  MINI_LIFE_MS: 900,
  MINI_MAX_ALIVE: 8,
  BOSS_R: 60,
  BOSS_HP: 6,
  BOSS_CHIP_POINTS: 8,
  BOSS_DOWN_POINTS: 70,
  BOSS_LIFE_MS: 7000,
  BOSS_FIRST_DELAY_MS: 400, // 进入 40s 阶段后 0.4s 出现首个 Boss
  BOSS_RESPAWN_MS: 3000,
  BOSS_LAST_SPAWN_MS: 52000, // 52s 后不再刷新新 Boss

  // 金靶狂潮（阶段 2 提高金靶概率/缩短保底）
  GOLD_CHANCE_PHASE2: 0.24,
  GOLD_PITY_PHASE2_MS: 4800,

  // 普通生成时的类型分布（剩余概率归 normal；金靶另行判定）
  KIND_MIX: Object.freeze([
    Object.freeze({ shield: 0.16, split: 0.13, bomb: 0.09 }),
    Object.freeze({ shield: 0.18, split: 0.16, bomb: 0.12 }),
    Object.freeze({ shield: 0.18, split: 0.18, bomb: 0.13 }),
  ]),

  // 补给（射击拾取，双方各自独立）
  PICKUP_FIRST_MS: 4800,
  PICKUP_GAP_MS: Object.freeze([6200, 8200]),
  PICKUP_R: 30,
  PICKUP_LIFE_MS: 3800,
  PICKUP_MAX_ALIVE: 2,
  PICKUP_RETRY_MS: 900,
  PICKUP_WEIGHTS: Object.freeze({ rapid: 0.34, double: 0.33 }), // 其余为 magnet
  RAPID_MS: 5000,
  DOUBLE_MS: 6000,
  MAGNET_MS: 6000,

  // 射速（服务器按收到输入时刻）
  COOLDOWN_BASE_MS: 120,
  COOLDOWN_RAPID_MS: 66,
  COOLDOWN_OVERDRIVE_MS: 72,
  COOLDOWN_BOTH_MS: 60,
  MAGNET_SLACK: 26, // 磁力：命中容错 +26（18 → 44）

  // Fever（每满 15 连击触发一次，6 秒；断连提前结束）
  FEVER_COMBO: 15,
  FEVER_MS: 6000,
  FEVER_MULT: 1.5,

  // 超载（主动技能：充能满 100 后 activate，5 秒；空枪不断连击）
  OVERDRIVE_CHARGE: 100,
  OVERDRIVE_MS: 5000,
  OVERDRIVE_MULT: 1.5,
  CHARGE_HIT: 8,
  CHARGE_PICKUP: 4,
  CHARGE_SHIELD_BREAK: 6,
  CHARGE_BOSS_HIT: 8,
  CHARGE_BOSS_DOWN: 14,
  DOUBLE_MULT: 2,

  // 快照体积目标（S2 比 classic 多补给/Boss/状态字段）
  SNAP_SOFT_LIMIT: 4096,
});

const R = NEON_RANGE;
const R2 = NEON_RANGE_S2;
const TAU = Math.PI * 2;
const EPS = 1e-6;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const r1 = (v) => Math.round(v * 10) / 10;

export function comboMultiplier(combo) {
  const c = Math.max(0, Math.min(R.COMBO_MAX, Math.floor(Number(combo) || 0)));
  return 1 + Math.min(c, R.COMBO_CAP) * R.COMBO_STEP;
}

export function pointsFor(kind, combo) {
  const base = kind === 'gold' ? R.GOLD_POINTS : R.NORMAL_POINTS;
  return Math.round(base * comboMultiplier(combo));
}

export function tierAt(elapsedMs) {
  if (elapsedMs >= R.TIER_AT_MS[2]) return 2;
  if (elapsedMs >= R.TIER_AT_MS[1]) return 1;
  return 0;
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * 创建一局霓虹靶场。返回契约要求的 input/tick/snapshot/events/result；
 * 另暴露 state（白盒测试/调试用，服务器不会下发）。
 */
export function createNeonRange(ctx = {}) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const rawRng = typeof c.rng === 'function' ? c.rng : Math.random;
  const rawNow = typeof c.now === 'function' ? c.now : () => Date.now();

  // ---- 可复现随机 ----
  function rnd() {
    let v;
    try {
      v = Number(rawRng());
    } catch {
      v = 0.5;
    }
    if (!Number.isFinite(v)) return 0.5;
    if (v <= 0) return 0;
    if (v >= 1) return 0.999999;
    return v;
  }
  const randRange = (lo, hi) => lo + (hi - lo) * rnd();

  // ---- 服务器时钟（仅射速限制 / 输入到达时刻用；带倒退保护）----
  let lastNow = 0;
  try {
    const v = Number(rawNow());
    if (Number.isFinite(v)) lastNow = v;
  } catch {
    lastNow = 0;
  }
  function readNow() {
    let v;
    try {
      v = Number(rawNow());
    } catch {
      v = NaN;
    }
    if (Number.isFinite(v)) lastNow = v;
    return lastNow;
  }

  // ---- 状态 ----
  const g = {
    mode: c.mode === 's2' ? 's2' : 'classic', // classic=Season 1 规则；s2=Season 2（客户端握手切换）
    phase: 'playing', // playing | overtime | over
    elapsed: 0, // 常规时间累计（0..MATCH_MS），tick 推进
    otElapsed: 0, // 加时累计（0..OVERTIME_MS）
    speedTier: 0,
    lastSecond: null, // 最后 10 秒提示去重
    nextId: 1,

    targets: [], // 光靶（当前存活）
    spawnTimer: R.FIRST_SPAWN_MS,
    lastGoldAt: 0, // 上次金靶生成时刻（用于保底）
    forceGoldNext: false, // 内部/测试钩子：下一次允许时强制金靶

    // ---- S2 专用（classic 下完全不参与判定/快照）----
    activeMs: 0, // S2 计时（含加时），用于 buff / Fever / 超载到期
    s2Phase: 0, // 0 热身 / 1 提速 / 2 Boss 狂潮
    pickups: [], // 场上补给 { id, kind, x, y, r, age, life, taken:[bool,bool] }
    pickupTimer: R2.PICKUP_FIRST_MS,
    bossTimer: -1, // >0 时倒计时生成 Boss；-1 无计划
    bossSpawned: 0,
    s2SwitchedAt: null,

    players: [0, 1].map(() => ({
      score: 0,
      combo: 0,
      maxCombo: 0,
      shots: 0, // 有效开火（未过速、坐标合法；含命中与空枪）
      hits: 0,
      misses: 0, // 空枪
      goldHits: 0,
      lastShotAt: -Infinity,
      lastRejectAt: -Infinity,
      // ---- S2 专用 ----
      buffs: { rapid: 0, double: 0, magnet: 0 }, // 到期时刻（activeMs）
      feverUntil: 0,
      feverCount: 0,
      overdriveUntil: 0,
      overdriveCount: 0,
      charge: 0,
      pickupCounts: { rapid: 0, double: 0, magnet: 0 },
      kinds: {
        normal: 0,
        gold: 0,
        shield: 0,
        shieldBreaks: 0,
        bomb: 0,
        split: 0,
        mini: 0,
        boss: 0,
        bossDown: 0,
      },
    })),
    overtimePlayed: false,
    overtimeHitBy: null,
    regulationScore: null, // 60 秒结束时的比分
    overResult: null,
    events: [],
  };

  function emit(type, data = {}) {
    g.events.push({ ...data, type });
  }
  const scores = () => [g.players[0].score, g.players[1].score];

  // ---- 光靶轨迹（确定函数：位置只由 age 与参数决定）----
  function targetPos(t, age) {
    const p = t.params;
    const sec = age / 1000;
    if (t.motion === 'drift') {
      const lo = R.EDGE + t.r;
      const hi = R.W - R.EDGE - t.r;
      const span = Math.max(1, hi - lo);
      const raw = t.x0 + p.dir * p.speed * sec;
      const u = (((raw - lo) % (2 * span)) + 2 * span) % (2 * span);
      return { x: lo + (u <= span ? u : 2 * span - u), y: t.y0 };
    }
    if (t.motion === 'bob') {
      return { x: t.x0, y: t.y0 + p.amp * Math.sin(TAU * p.hz * sec + p.phase) };
    }
    if (t.motion === 'orbit') {
      const ang = p.phase + p.dir * p.rad * sec;
      return { x: t.x0 + p.amp * Math.cos(ang), y: t.y0 + p.amp * Math.sin(ang) };
    }
    return { x: t.x0, y: t.y0 };
  }

  function setTargetPos(t) {
    const pos = targetPos(t, t.age);
    t.x = pos.x;
    t.y = pos.y;
  }

  // ---- 生成光靶 ----
  function pickMotion() {
    const roll = rnd();
    if (roll < 0.24) return 'static';
    if (roll < 0.58) return 'drift';
    if (roll < 0.84) return 'bob';
    return 'orbit';
  }

  function spawnTarget() {
    const tier = NEON_RANGE_TIERS[tierAt(g.elapsed)];

    // 1) 类型：金靶略稀有 + 场上至多 1 个 + 保底
    let kind = 'normal';
    const goldAlive = g.targets.some((t) => t.kind === 'gold');
    if (!goldAlive && g.elapsed + EPS >= R.GOLD_FIRST_MS) {
      const roll = rnd();
      const pity = g.elapsed - g.lastGoldAt >= R.GOLD_PITY_MS - EPS;
      if (g.forceGoldNext || pity || roll < R.GOLD_CHANCE) {
        kind = 'gold';
        g.forceGoldNext = false;
      }
    }
    const gold = kind === 'gold';
    const r = gold ? R.GOLD_R : R.NORMAL_R;

    // 2) 运动类型与参数（轨迹确定；rng 顺序固定）
    const motion = pickMotion();
    const params = {};
    let ampX = 0;
    let ampY = 0;
    if (motion === 'drift') {
      params.dir = rnd() < 0.5 ? -1 : 1;
      params.speed = randRange(tier.drift[0], tier.drift[1]);
    } else if (motion === 'bob') {
      params.amp = randRange(tier.bobAmp[0], tier.bobAmp[1]);
      params.hz = randRange(tier.bobHz[0], tier.bobHz[1]);
      params.phase = rnd() * TAU;
      ampY = params.amp;
    } else if (motion === 'orbit') {
      params.amp = randRange(tier.orbitAmp[0], tier.orbitAmp[1]);
      params.rad = randRange(tier.orbitRad[0], tier.orbitRad[1]);
      params.dir = rnd() < 0.5 ? -1 : 1;
      params.phase = rnd() * TAU;
      ampX = params.amp;
      ampY = params.amp;
    }

    // 3) 存活时间（1.2–2.4s；金靶略久，仍 <= 2.4s）
    const baseLife = randRange(tier.life[0], tier.life[1]);
    const life = Math.round(
      gold ? Math.min(R.GOLD_LIFE_MAX_MS, baseLife + R.GOLD_LIFE_BONUS_MS) : clamp(baseLife, 1200, 2400),
    );

    // 4) 出生点：尽量避开已有光靶（确定性尝试若干次，取净空最大者）
    const pad = R.EDGE + r;
    const xLo = pad + ampX;
    const xHi = R.W - pad - ampX;
    const yLo = pad + ampY;
    const yHi = R.H - pad - ampY;
    let best = null;
    let bestClear = -Infinity;
    for (let i = 0; i < R.MAX_SPAWN_TRIES; i += 1) {
      const cx = randRange(xLo, xHi);
      const cy = randRange(yLo, yHi);
      let minClear = Infinity;
      for (const o of g.targets) {
        const d = Math.hypot(o.x - cx, o.y - cy) - (o.r + r);
        if (d < minClear) minClear = d;
      }
      if (minClear > bestClear) {
        bestClear = minClear;
        best = { x: cx, y: cy };
      }
      if (minClear >= R.SPAWN_CLEARANCE) break;
    }

    const t = {
      id: g.nextId,
      kind,
      motion,
      x0: best.x,
      y0: best.y,
      x: best.x,
      y: best.y,
      r,
      life,
      age: 0,
      hit: [false, false],
      params,
      overtime: false,
    };
    g.nextId += 1;
    g.targets.push(t);
    if (gold) {
      g.lastGoldAt = g.elapsed;
      emit('golden-target', {
        id: t.id,
        x: r1(t.x),
        y: r1(t.y),
        r: t.r,
        life: t.life,
        left: Math.max(0, Math.round(R.MATCH_MS - g.elapsed)),
      });
    }

    // 5) 下一个生成间隔（只按档位与 rng 决定；生成节拍可读、可复现）
    g.spawnTimer = randRange(tier.gap[0], tier.gap[1]);
    return t;
  }

  // ---- 光靶计时 / 移动 ----
  function ageTargets(dt, removeExpired) {
    if (!g.targets.length) return;
    for (const t of g.targets) {
      t.age += dt;
      setTargetPos(t);
    }
    if (removeExpired) {
      g.targets = g.targets.filter((t) => t.age < t.life - EPS);
    }
  }

  // ---- 结算 ----
  function accuracyText(hits, shots) {
    return shots > 0 ? `${Math.round((hits / shots) * 100)}%` : '—';
  }

  function buildStats(info = {}) {
    const P = g.players;
    const pct = [accuracyText(P[0].hits, P[0].shots), accuracyText(P[1].hits, P[1].shots)];
    const rows = [
      { label: '得分', p1: String(P[0].score), p2: String(P[1].score) },
      { label: '命中', p1: String(P[0].hits), p2: String(P[1].hits) },
      { label: '最高连击', p1: String(P[0].maxCombo), p2: String(P[1].maxCombo) },
      { label: '命中率', p1: pct[0], p2: pct[1] },
      { label: '金靶命中', p1: String(P[0].goldHits), p2: String(P[1].goldHits) },
      { label: '空枪', p1: String(P[0].misses), p2: String(P[1].misses) },
    ];
    const over = g.overtimePlayed;
    return {
      // 统一结算格式（App 结算层直接渲染）
      summary: `${P[0].score} : ${P[1].score}`,
      rows,
      // 结构化字段（游戏自用 / 调试）
      score: scores(),
      hits: [P[0].hits, P[1].hits],
      shots: [P[0].shots, P[1].shots],
      misses: [P[0].misses, P[1].misses],
      maxCombo: [P[0].maxCombo, P[1].maxCombo],
      accuracy: pct,
      goldHits: [P[0].goldHits, P[1].goldHits],
      overtime: {
        played: over,
        golden: !!info.golden,
        hitBy: over ? (g.overtimeHitBy == null ? null : g.overtimeHitBy) : null,
        regulationScore: (g.regulationScore || scores()).slice(),
        msLeft: over ? Math.max(0, Math.round(R.OVERTIME_MS - g.otElapsed)) : 0,
      },
      matchMs: R.MATCH_MS,
      overtimeMs: R.OVERTIME_MS,
      durationMs: Math.round(Math.min(R.MATCH_MS, g.elapsed) + (over ? g.otElapsed : 0)),
    };
  }

  function finish(winner, info = {}) {
    if (g.overResult) return;
    const w = winner === 0 || winner === 1 ? winner : null;
    const overtime = !!info.overtime;
    const golden = !!info.golden;
    g.phase = 'over';
    g.overResult = {
      winner: w,
      reason: 'finished',
      stats: g.mode === 's2' ? buildStatsS2({ overtime, golden }) : buildStats({ overtime, golden }),
    };
    emit('match-over', {
      winner: w,
      reason: 'finished',
      overtime,
      golden,
      score: scores(),
    });
  }

  function beginOvertime() {
    g.phase = 'overtime';
    g.otElapsed = 0;
    g.overtimePlayed = true;
    g.overtimeHitBy = null;
    g.regulationScore = scores();
    g.targets = [];
    g.spawnTimer = Infinity; // 加时只有中央金靶
    if (g.mode === 's2') {
      // S2：加时清空补给与 Boss 计划，只留中央金靶（Fever/超载/双倍按剩余时间继续生效）
      g.pickups = [];
      g.pickupTimer = Infinity;
      g.bossTimer = -1;
    }
    // 中央高价值金靶：静止、覆盖整个加时（10 秒）
    const t = {
      id: g.nextId,
      kind: 'gold',
      motion: 'static',
      x0: R.W / 2,
      y0: R.H / 2,
      x: R.W / 2,
      y: R.H / 2,
      r: R.OT_GOLD_R,
      life: R.OVERTIME_MS,
      age: 0,
      hit: [false, false],
      params: {},
      overtime: true,
    };
    g.nextId += 1;
    g.targets.push(t);
    emit('overtime-start', {
      ms: R.OVERTIME_MS,
      x: R.W / 2,
      y: R.H / 2,
      r: R.OT_GOLD_R,
      points: R.GOLD_POINTS,
      score: scores(),
    });
  }

  function resolveTimeUp() {
    const [a, b] = scores();
    if (a === b) {
      emit('time-up', { score: [a, b], tied: true });
      beginOvertime();
      return;
    }
    const winner = a > b ? 0 : 1;
    emit('time-up', { score: [a, b], tied: false, winner });
    finish(winner, { overtime: false, golden: false });
  }

  // ---- 输入：只信归一化坐标 ----
  function findHitTarget(slot, px, py) {
    let best = null;
    let bestD = Infinity;
    for (const t of g.targets) {
      if (t.hit[slot]) continue;
      if (t.age >= t.life - EPS) continue;
      const d = Math.hypot(px - t.x, py - t.y);
      if (d > t.r + R.HIT_SLACK + EPS) continue;
      // 最近优先；距离相同（1e-9 内）金靶优先，其次先出现（id 小）的
      if (d < bestD - 1e-9) {
        best = t;
        bestD = d;
      } else if (Math.abs(d - bestD) <= 1e-9) {
        if (best && t.kind === 'gold' && best.kind !== 'gold') {
          best = t;
          bestD = d;
        }
      }
    }
    return best;
  }

  function recordShot(slot, px, py) {
    const p = g.players[slot];
    p.shots += 1;
    const target = findHitTarget(slot, px, py);

    if (!target) {
      // 空枪：中断连击（过速/非法输入已在前面被拒，不在此列）
      const lost = p.combo;
      p.combo = 0;
      p.misses += 1;
      emit('miss', { slot, x: r1(px), y: r1(py), reason: 'empty', comboBefore: lost });
      return;
    }

    target.hit[slot] = true;
    p.combo = Math.min(R.COMBO_MAX, p.combo + 1);
    p.maxCombo = Math.max(p.maxCombo, p.combo);
    const mult = comboMultiplier(p.combo);
    const gold = target.kind === 'gold';
    const base = gold ? R.GOLD_POINTS : R.NORMAL_POINTS;
    const points = Math.round(base * mult); // 四舍五入取整
    p.score += points;
    p.hits += 1;
    if (gold) p.goldHits += 1;
    const overtime = g.phase === 'overtime';
    emit('hit', {
      slot,
      id: target.id,
      kind: target.kind,
      x: r1(target.x),
      y: r1(target.y),
      r: target.r,
      base,
      points,
      combo: p.combo,
      mult: Math.round(mult * 10) / 10,
      gold,
      overtime,
      score: scores(),
    });

    if (overtime) {
      // 金靶加时：先命中者直接获胜
      g.overtimeHitBy = slot;
      finish(slot, { overtime: true, golden: true });
    }
  }

  // ==========================================================================
  // S2「深水靶场」实现（仅在 mode === 's2' 时参与；classic 路径保持原样）
  // ==========================================================================
  const S2_PRIORITY = { gold: 6, boss: 5, shield: 4, normal: 3, split: 3, mini: 2, bomb: 1 };

  function s2PhaseAt(elapsedMs) {
    if (elapsedMs >= R2.PHASE_AT_MS[2] - EPS) return 2;
    if (elapsedMs >= R2.PHASE_AT_MS[1] - EPS) return 1;
    return 0;
  }

  function canSwitchToS2() {
    if (g.mode !== 'classic') return false;
    if (g.phase !== 'playing' || g.overResult) return false;
    if (g.elapsed > R2.HANDOFF_MAX_MS + EPS) return false;
    if (g.players[0].shots > 0 || g.players[1].shots > 0) return false;
    return true;
  }

  function switchToS2() {
    g.mode = 's2';
    g.s2SwitchedAt = g.elapsed;
    g.activeMs = g.elapsed;
    g.s2Phase = s2PhaseAt(g.elapsed);
    g.targets = [];
    g.pickups = [];
    g.spawnTimer = Math.max(80, R.FIRST_SPAWN_MS - g.elapsed);
    g.pickupTimer = Math.max(200, R2.PICKUP_FIRST_MS - g.elapsed);
    g.bossTimer = -1;
    g.lastGoldAt = 0;
    g.forceGoldNext = false;
    emit('mode', { mode: 's2', at: Math.round(g.elapsed) });
  }

  function s2BuffActive(p, kind) {
    return !!p.buffs && p.buffs[kind] > g.activeMs + EPS;
  }
  const s2OverdriveActive = (p) => p.overdriveUntil > g.activeMs + EPS;
  const s2FeverActive = (p) => p.feverUntil > g.activeMs + EPS && p.combo > 0;

  function s2CooldownMs(p) {
    const rapid = s2BuffActive(p, 'rapid');
    const od = s2OverdriveActive(p);
    if (rapid && od) return R2.COOLDOWN_BOTH_MS;
    if (rapid) return R2.COOLDOWN_RAPID_MS;
    if (od) return R2.COOLDOWN_OVERDRIVE_MS;
    return R.SHOT_COOLDOWN_MS;
  }

  function s2Prog(t, slot) {
    if (t.prog && Number.isFinite(t.prog[slot])) return t.prog[slot];
    if (t.hit && t.hit[slot]) return t.hpMax && t.hpMax > 1 ? t.hpMax : 1;
    return 0;
  }

  function s2HpArr(t) {
    const max = t.hpMax || 1;
    if (max <= 1) return null;
    return [Math.max(0, max - s2Prog(t, 0)), Math.max(0, max - s2Prog(t, 1))];
  }

  function s2BreakCombo(p) {
    const lost = p.combo;
    p.combo = 0;
    p.feverUntil = 0; // 断连提前结束 Fever
    return lost;
  }

  function s2BumpCombo(slot) {
    const p = g.players[slot];
    p.combo = Math.min(R.COMBO_MAX, p.combo + 1);
    p.maxCombo = Math.max(p.maxCombo, p.combo);
    if (p.combo >= R2.FEVER_COMBO && p.combo % R2.FEVER_COMBO === 0) {
      p.feverCount += 1;
      p.feverUntil = g.activeMs + R2.FEVER_MS;
      emit('fever', { slot, combo: p.combo, ms: R2.FEVER_MS, score: scores() });
    }
  }

  function s2AddCharge(slot, amount) {
    const p = g.players[slot];
    const before = p.charge;
    p.charge = Math.min(R2.OVERDRIVE_CHARGE, p.charge + amount);
    if (before < R2.OVERDRIVE_CHARGE && p.charge >= R2.OVERDRIVE_CHARGE) {
      emit('charge-full', { slot, charge: p.charge });
    }
  }

  function s2Score(p, base) {
    if (!(base > 0)) return 0;
    let v = base * comboMultiplier(p.combo);
    if (s2FeverActive(p)) v *= R2.FEVER_MULT;
    if (s2BuffActive(p, 'double')) v *= R2.DOUBLE_MULT;
    if (s2OverdriveActive(p)) v *= R2.OVERDRIVE_MULT;
    return Math.round(v);
  }

  function s2FindTarget(slot, px, py, slack) {
    let best = null;
    let bestD = Infinity;
    let bestPr = -1;
    for (const t of g.targets) {
      if (t.age >= t.life - EPS) continue;
      const hpMax = t.hpMax && t.hpMax > 1 ? t.hpMax : 1;
      if (s2Prog(t, slot) >= hpMax) continue;
      const d = Math.hypot(px - t.x, py - t.y);
      if (d > t.r + slack + EPS) continue;
      const pr = S2_PRIORITY[t.kind] != null ? S2_PRIORITY[t.kind] : 3;
      if (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && pr > bestPr)) {
        best = t;
        bestD = d;
        bestPr = pr;
      }
    }
    return best ? { t: best, d: bestD } : null;
  }

  function s2FindPickup(slot, px, py, slack) {
    let best = null;
    let bestD = Infinity;
    for (const t of g.pickups) {
      if (t.age >= t.life - EPS) continue;
      if (t.taken && t.taken[slot]) continue;
      const d = Math.hypot(px - t.x, py - t.y);
      if (d > t.r + slack + EPS) continue;
      if (d < bestD - 1e-9) {
        best = t;
        bestD = d;
      }
    }
    return best ? { t: best, d: bestD } : null;
  }

  function s2SpawnMinis(parent) {
    const ids = [];
    const alive = g.targets.reduce((n, t) => n + (t.kind === 'mini' ? 1 : 0), 0);
    let room = Math.max(0, R2.MINI_MAX_ALIVE - alive);
    if (room <= 0) return ids;
    const pad = R.EDGE + R2.MINI_R;
    const dx = parent.r + R2.MINI_R + 8;
    const spots = [
      { x: parent.x - dx, y: parent.y - 12 },
      { x: parent.x + dx, y: parent.y + 12 },
    ];
    for (const s of spots) {
      if (room <= 0) break;
      const x = clamp(s.x, pad, R.W - pad);
      const y = clamp(s.y, pad, R.H - pad);
      const m = {
        id: g.nextId,
        kind: 'mini',
        motion: 'static',
        x0: x,
        y0: y,
        x,
        y,
        r: R2.MINI_R,
        life: R2.MINI_LIFE_MS,
        age: 0,
        hit: [false, false],
        prog: [0, 0],
        hpMax: 1,
        params: {},
        overtime: false,
      };
      g.nextId += 1;
      g.targets.push(m);
      ids.push(m.id);
      room -= 1;
    }
    return ids;
  }

  function s2CollectPickup(slot, t) {
    const p = g.players[slot];
    if (!t.taken) t.taken = [false, false];
    t.taken[slot] = true;
    if (t.taken[0] && t.taken[1]) g.pickups = g.pickups.filter((x) => x !== t);

    s2BumpCombo(slot);
    p.hits += 1;
    p.pickupCounts[t.kind] = (p.pickupCounts[t.kind] || 0) + 1;
    const dur = t.kind === 'rapid' ? R2.RAPID_MS : t.kind === 'double' ? R2.DOUBLE_MS : R2.MAGNET_MS;
    p.buffs[t.kind] = Math.max(p.buffs[t.kind] || 0, g.activeMs + dur);
    s2AddCharge(slot, R2.CHARGE_PICKUP);
    emit('pickup', {
      slot,
      id: t.id,
      kind: t.kind,
      x: r1(t.x),
      y: r1(t.y),
      r: t.r,
      durationMs: dur,
      combo: p.combo,
      fever: s2FeverActive(p),
      charge: p.charge,
      score: scores(),
    });
  }

  function s2EmptyShot(slot, px, py) {
    const p = g.players[slot];
    const od = s2OverdriveActive(p);
    const before = p.combo;
    p.misses += 1;
    if (!od) s2BreakCombo(p); // 超载期间空枪不中断连击
    emit('miss', {
      slot,
      x: r1(px),
      y: r1(py),
      reason: 'empty',
      comboBefore: before,
      saved: od,
      combo: p.combo,
      score: scores(),
    });
  }

  function s2HitTarget(slot, t, px, py) {
    const p = g.players[slot];
    const kind = t.kind || 'normal';
    const overtime = g.phase === 'overtime';

    // 炸弹靶：误击惩罚（扣分、断连、清 Fever；不算命中、不加连击；靶立即爆炸移除）
    if (kind === 'bomb') {
      const before = p.combo;
      p.misses += 1;
      s2BreakCombo(p);
      const beforeScore = p.score;
      p.score = Math.max(0, p.score - R2.BOMB_PENALTY);
      p.kinds.bomb += 1;
      g.targets = g.targets.filter((x) => x !== t);
      emit('bomb', {
        slot,
        id: t.id,
        x: r1(t.x),
        y: r1(t.y),
        r: t.r,
        penalty: R2.BOMB_PENALTY,
        lost: beforeScore - p.score,
        comboBefore: before,
        score: scores(),
      });
      return;
    }

    if (!t.prog) t.prog = [0, 0];

    // 连击先 +1（可能触发 Fever），再按当前 combo/增益计分
    s2BumpCombo(slot);
    p.hits += 1;
    const combo = p.combo;

    let base = 0;
    let broke = false;
    let down = false;
    let splitIds = null;
    let chargeGain = R2.CHARGE_HIT;
    let kindForCount = kind;

    if (kind === 'shield') {
      const hpMax = t.hpMax && t.hpMax > 1 ? t.hpMax : R2.SHIELD_HP;
      t.hpMax = hpMax;
      t.prog[slot] = Math.max(s2Prog(t, slot), 0) + 1;
      if (t.prog[slot] >= hpMax) {
        t.hit[slot] = true;
        base = R2.SHIELD_POINTS;
        p.kinds.shield += 1;
      } else {
        broke = true; // 第一击只破盾，不得分
        t.hit[slot] = false;
        base = 0;
        p.kinds.shieldBreaks += 1;
        chargeGain = R2.CHARGE_SHIELD_BREAK;
      }
    } else if (kind === 'split') {
      t.prog[slot] = 1;
      t.hit[slot] = true;
      base = R2.SPLIT_POINTS;
      p.kinds.split += 1;
      splitIds = s2SpawnMinis(t);
    } else if (kind === 'mini') {
      t.prog[slot] = 1;
      t.hit[slot] = true;
      base = R2.MINI_POINTS;
      p.kinds.mini += 1;
    } else if (kind === 'boss') {
      const hpMax = t.hpMax && t.hpMax > 1 ? t.hpMax : R2.BOSS_HP;
      t.hpMax = hpMax;
      t.prog[slot] = Math.max(s2Prog(t, slot), 0) + 1;
      if (t.prog[slot] >= hpMax) {
        t.hit[slot] = true;
        down = true;
        base = R2.BOSS_DOWN_POINTS;
        p.kinds.bossDown += 1;
        chargeGain = R2.CHARGE_BOSS_DOWN;
      } else {
        t.hit[slot] = false;
        base = R2.BOSS_CHIP_POINTS;
        p.kinds.boss += 1;
      }
    } else if (kind === 'gold') {
      t.prog[slot] = 1;
      t.hit[slot] = true;
      base = R.GOLD_POINTS;
      p.goldHits += 1;
      p.kinds.gold += 1;
    } else {
      kindForCount = 'normal';
      t.prog[slot] = 1;
      t.hit[slot] = true;
      base = R.NORMAL_POINTS;
      p.kinds.normal += 1;
    }

    const points = s2Score(p, base);
    p.score += points;
    const fever = s2FeverActive(p);
    const mult = Math.round(comboMultiplier(combo) * 10) / 10;
    const gold = kindForCount === 'gold';
    s2AddCharge(slot, chargeGain);

    const evt = {
      slot,
      id: t.id,
      kind: kindForCount,
      x: r1(t.x),
      y: r1(t.y),
      r: t.r,
      base,
      points,
      combo,
      mult,
      gold,
      overtime,
      fever,
      double: s2BuffActive(p, 'double'),
      overdrive: s2OverdriveActive(p),
      charge: p.charge,
      score: scores(),
    };
    if (kind === 'shield' || kind === 'boss') evt.hp = s2HpArr(t);
    if (broke) evt.broke = true;
    if (down) evt.down = true;
    emit('hit', evt);

    if (splitIds) {
      emit('split', {
        slot,
        id: t.id,
        x: r1(t.x),
        y: r1(t.y),
        ids: splitIds.slice(),
        n: splitIds.length,
      });
    }

    if (down) {
      // Boss 被击破：立即从场上移除，3 秒后（若仍早于 52s）刷新下一个
      g.targets = g.targets.filter((x) => x !== t);
      g.bossTimer = R2.BOSS_RESPAWN_MS;
      emit('boss-down', {
        slot,
        id: t.id,
        x: r1(t.x),
        y: r1(t.y),
        r: t.r,
        points,
        combo,
        score: scores(),
      });
    }

    if (overtime && gold) {
      // 金靶加时：先命中者直接获胜
      g.overtimeHitBy = slot;
      finish(slot, { overtime: true, golden: true });
    }
  }

  function recordShotS2(slot, px, py) {
    const p = g.players[slot];
    p.shots += 1;
    const slack = R.HIT_SLACK + (s2BuffActive(p, 'magnet') ? R2.MAGNET_SLACK : 0);
    const tgt = s2FindTarget(slot, px, py, slack);
    const pk = s2FindPickup(slot, px, py, slack);
    if (pk && (!tgt || pk.d <= tgt.d + 1e-9)) {
      s2CollectPickup(slot, pk.t);
      return;
    }
    if (!tgt) {
      s2EmptyShot(slot, px, py);
      return;
    }
    s2HitTarget(slot, tgt.t, px, py);
  }

  function s2Activate(slot, payload) {
    if (g.overResult || g.phase === 'over') return;
    if (payload.skill !== 'overdrive' && payload.skill !== 'od') return;
    const p = g.players[slot];
    if (p.charge < R2.OVERDRIVE_CHARGE - EPS) return;
    if (s2OverdriveActive(p)) return;
    p.charge = 0;
    p.overdriveUntil = g.activeMs + R2.OVERDRIVE_MS;
    p.overdriveCount += 1;
    emit('overdrive', {
      slot,
      ms: R2.OVERDRIVE_MS,
      combo: p.combo,
      fever: s2FeverActive(p),
      score: scores(),
    });
  }

  // ---- S2 生成 ----
  function spawnTargetS2() {
    const tier = NEON_RANGE_TIERS[tierAt(g.elapsed)];
    const phase = g.s2Phase || 0;

    // 1) 金靶（同 classic：唯一 + 保底；阶段 2 金靶狂潮提高概率/缩短保底）
    let kind = 'normal';
    const goldAlive = g.targets.some((t) => t.kind === 'gold');
    if (!goldAlive && g.elapsed + EPS >= R.GOLD_FIRST_MS) {
      const roll = rnd();
      const chance = phase === 2 ? R2.GOLD_CHANCE_PHASE2 : R.GOLD_CHANCE;
      const pityMs = phase === 2 ? R2.GOLD_PITY_PHASE2_MS : R.GOLD_PITY_MS;
      const pity = g.elapsed - g.lastGoldAt >= pityMs - EPS;
      if (g.forceGoldNext || pity || roll < chance) {
        kind = 'gold';
        g.forceGoldNext = false;
      }
    }
    // 2) 新靶种分布
    if (kind !== 'gold') {
      const roll = rnd();
      const mix = R2.KIND_MIX[phase] || R2.KIND_MIX[0];
      const a = mix.shield;
      const b = a + mix.split;
      const c = b + mix.bomb;
      if (roll < a) kind = 'shield';
      else if (roll < b) kind = 'split';
      else if (roll < c) kind = 'bomb';
      else kind = 'normal';
    }
    const r =
      kind === 'gold'
        ? R.GOLD_R
        : kind === 'shield'
          ? R2.SHIELD_R
          : kind === 'split'
            ? R2.SPLIT_R
            : kind === 'bomb'
              ? R2.BOMB_R
              : R.NORMAL_R;

    // 3) 运动（与 classic 相同轨迹函数；rng 顺序固定）
    const motion = pickMotion();
    const params = {};
    let ampX = 0;
    let ampY = 0;
    if (motion === 'drift') {
      params.dir = rnd() < 0.5 ? -1 : 1;
      params.speed = randRange(tier.drift[0], tier.drift[1]);
    } else if (motion === 'bob') {
      params.amp = randRange(tier.bobAmp[0], tier.bobAmp[1]);
      params.hz = randRange(tier.bobHz[0], tier.bobHz[1]);
      params.phase = rnd() * TAU;
      ampY = params.amp;
    } else if (motion === 'orbit') {
      params.amp = randRange(tier.orbitAmp[0], tier.orbitAmp[1]);
      params.rad = randRange(tier.orbitRad[0], tier.orbitRad[1]);
      params.dir = rnd() < 0.5 ? -1 : 1;
      params.phase = rnd() * TAU;
      ampX = params.amp;
      ampY = params.amp;
    }

    // 4) 寿命：按类型调整（金/盾/炸弹/分裂各自有明确区间）
    const baseLife = randRange(tier.life[0], tier.life[1]);
    let life;
    if (kind === 'gold') life = Math.round(Math.min(R.GOLD_LIFE_MAX_MS, baseLife + R.GOLD_LIFE_BONUS_MS));
    else if (kind === 'shield') life = Math.round(clamp(baseLife * 1.4, 1700, 2900));
    else if (kind === 'bomb') life = Math.round(clamp(baseLife * 0.72, R2.BOMB_LIFE_MS[0], R2.BOMB_LIFE_MS[1]));
    else if (kind === 'split') life = Math.round(clamp(baseLife * 1.05, 1300, 2300));
    else life = Math.round(clamp(baseLife, 1200, 2400));

    // 5) 出生点（避开已有靶；含 Boss/小靶）
    const pad = R.EDGE + r;
    const xLo = pad + ampX;
    const xHi = R.W - pad - ampX;
    const yLo = pad + ampY;
    const yHi = R.H - pad - ampY;
    let best = null;
    let bestClear = -Infinity;
    for (let i = 0; i < R.MAX_SPAWN_TRIES; i += 1) {
      const cx = randRange(xLo, xHi);
      const cy = randRange(yLo, yHi);
      let minClear = Infinity;
      for (const o of g.targets) {
        const d = Math.hypot(o.x - cx, o.y - cy) - (o.r + r);
        if (d < minClear) minClear = d;
      }
      if (minClear > bestClear) {
        bestClear = minClear;
        best = { x: cx, y: cy };
      }
      if (minClear >= R.SPAWN_CLEARANCE) break;
    }

    const t = {
      id: g.nextId,
      kind,
      motion,
      x0: best.x,
      y0: best.y,
      x: best.x,
      y: best.y,
      r,
      life,
      age: 0,
      hit: [false, false],
      prog: [0, 0],
      hpMax: kind === 'shield' ? R2.SHIELD_HP : 1,
      params,
      overtime: false,
    };
    g.nextId += 1;
    g.targets.push(t);
    if (kind === 'gold') {
      g.lastGoldAt = g.elapsed;
      emit('golden-target', {
        id: t.id,
        x: r1(t.x),
        y: r1(t.y),
        r: t.r,
        life: t.life,
        left: Math.max(0, Math.round(R.MATCH_MS - g.elapsed)),
      });
    }

    g.spawnTimer = randRange(tier.gap[0], tier.gap[1]);
    return t;
  }

  function spawnBossS2() {
    const x = randRange(320, 680);
    const y = randRange(240, 360);
    const t = {
      id: g.nextId,
      kind: 'boss',
      motion: 'static',
      x0: x,
      y0: y,
      x,
      y,
      r: R2.BOSS_R,
      life: R2.BOSS_LIFE_MS,
      age: 0,
      hit: [false, false],
      prog: [0, 0],
      hpMax: R2.BOSS_HP,
      params: {},
      overtime: false,
    };
    g.nextId += 1;
    g.targets.push(t);
    g.bossSpawned += 1;
    emit('boss-spawn', {
      id: t.id,
      x: r1(t.x),
      y: r1(t.y),
      r: t.r,
      hp: R2.BOSS_HP,
      life: t.life,
      at: Math.round(g.elapsed),
    });
    return t;
  }

  function spawnPickupS2() {
    const roll = rnd();
    const kind =
      roll < R2.PICKUP_WEIGHTS.rapid ? 'rapid' : roll < R2.PICKUP_WEIGHTS.rapid + R2.PICKUP_WEIGHTS.double ? 'double' : 'magnet';
    const r = R2.PICKUP_R;
    const loX = 100;
    const hiX = R.W - 100;
    const loY = 110;
    const hiY = R.H - 110;
    let best = null;
    let bestClear = -Infinity;
    for (let i = 0; i < 6; i += 1) {
      const cx = randRange(loX, hiX);
      const cy = randRange(loY, hiY);
      let minClear = Infinity;
      for (const o of g.targets) {
        const d = Math.hypot(o.x - cx, o.y - cy) - (o.r + r + 28);
        if (d < minClear) minClear = d;
      }
      if (minClear > bestClear) {
        bestClear = minClear;
        best = { x: cx, y: cy };
      }
      if (minClear >= 70) break;
    }
    const t = {
      id: g.nextId,
      kind,
      x: best.x,
      y: best.y,
      r,
      age: 0,
      life: R2.PICKUP_LIFE_MS,
      taken: [false, false],
    };
    g.nextId += 1;
    g.pickups.push(t);
    emit('pickup-spawn', {
      id: t.id,
      kind,
      x: r1(t.x),
      y: r1(t.y),
      r,
      life: t.life,
      at: Math.round(g.elapsed),
    });
    return t;
  }

  function ageTargetsS2(dt) {
    let bossExpired = false;
    for (const t of g.targets) {
      t.age += dt;
      setTargetPos(t);
      if (t.kind === 'boss' && t.age >= t.life - EPS) bossExpired = true;
    }
    g.targets = g.targets.filter((t) => t.age < t.life - EPS);
    if (bossExpired) g.bossTimer = R2.BOSS_RESPAWN_MS;
    for (const p of g.pickups) p.age += dt;
    g.pickups = g.pickups.filter((p) => p.age < p.life - EPS && !(p.taken[0] && p.taken[1]));
  }

  function s2ExpireTimers() {
    for (const slot of [0, 1]) {
      const p = g.players[slot];
      if (p.feverUntil && p.feverUntil <= g.activeMs + EPS) {
        p.feverUntil = 0;
        if (p.combo > 0) emit('fever-end', { slot, reason: 'time' });
      }
      for (const k of ['rapid', 'double', 'magnet']) {
        if (p.buffs[k] && p.buffs[k] <= g.activeMs + EPS) p.buffs[k] = 0;
      }
      if (p.overdriveUntil && p.overdriveUntil <= g.activeMs + EPS) p.overdriveUntil = 0;
    }
  }

  function s2Tick(dt) {
    if (g.phase === 'playing') {
      g.elapsed = Math.min(R.MATCH_MS, g.elapsed + dt);
      g.activeMs += dt;

      // 阶段推进（跨档逐档补发）
      let bossDelayTick = false;
      const ph = s2PhaseAt(g.elapsed);
      while (g.s2Phase < ph) {
        g.s2Phase += 1;
        emit('phase', {
          phase: g.s2Phase,
          name: R2.PHASE_NAMES[g.s2Phase],
          label: R2.PHASE_LABELS[g.s2Phase],
          at: R2.PHASE_AT_MS[g.s2Phase],
        });
        if (g.s2Phase === 2) {
          g.bossTimer = R2.BOSS_FIRST_DELAY_MS;
          bossDelayTick = true; // 本 tick 不扣减，确保首个 Boss 不早于 40.4s
        }
      }
      // 加速档（与 classic 同一时间点：20s / 40s）
      const tierNow = tierAt(g.elapsed);
      while (g.speedTier < tierNow) {
        g.speedTier += 1;
        emit('speed-up', { tier: g.speedTier, at: R.TIER_AT_MS[g.speedTier] });
      }

      // 光靶/补给计时与移动
      ageTargetsS2(dt);
      s2ExpireTimers();

      if (g.elapsed >= R.MATCH_MS - EPS) {
        g.elapsed = R.MATCH_MS;
        resolveTimeUp();
        return;
      }

      // 补给生成（同屏最多 2 个）
      g.pickupTimer -= dt;
      if (g.pickupTimer <= EPS) {
        if (g.pickups.length >= R2.PICKUP_MAX_ALIVE) {
          g.pickupTimer = R2.PICKUP_RETRY_MS;
        } else {
          spawnPickupS2();
          g.pickupTimer = randRange(R2.PICKUP_GAP_MS[0], R2.PICKUP_GAP_MS[1]);
        }
      }

      // Boss：阶段 2 起，每次击败/过期 3 秒后刷新；52s 后不再刷新
      if (g.s2Phase === 2 && !bossDelayTick) {
        const bossAlive = g.targets.some((t) => t.kind === 'boss');
        if (!bossAlive && g.bossTimer > 0) {
          g.bossTimer -= dt;
          if (g.bossTimer <= EPS) {
            g.bossTimer = -1;
            if (g.elapsed < R2.BOSS_LAST_SPAWN_MS - EPS) spawnBossS2();
          }
        }
      }

      // 普通节拍（Boss/小靶不占 maxAlive 名额）
      g.spawnTimer -= dt;
      if (g.spawnTimer <= EPS) {
        const tier = NEON_RANGE_TIERS[tierAt(g.elapsed)];
        const baseAlive = g.targets.reduce((n, t) => n + (t.kind === 'mini' || t.kind === 'boss' ? 0 : 1), 0);
        if (baseAlive >= tier.maxAlive) {
          g.spawnTimer = R.FULL_RETRY_MS;
        } else {
          spawnTargetS2();
        }
      }

      // 最后 10 秒逐秒提示
      const sec = Math.ceil((R.MATCH_MS - g.elapsed) / 1000);
      if (sec !== g.lastSecond) {
        g.lastSecond = sec;
        if (sec >= 1 && sec <= 10) emit('final-ten', { left: sec, at: Math.round(g.elapsed) });
      }
      return;
    }

    if (g.phase === 'overtime') {
      g.otElapsed = Math.min(R.OVERTIME_MS, g.otElapsed + dt);
      g.activeMs += dt;
      ageTargets(dt, false);
      s2ExpireTimers();
      if (g.otElapsed >= R.OVERTIME_MS - EPS) {
        g.otElapsed = R.OVERTIME_MS;
        emit('time-up', { score: scores(), tied: true, overtime: true, draw: true });
        finish(null, { overtime: true, golden: false });
      }
    }
  }

  // ---- S2 结算 ----
  function buildStatsS2(info = {}) {
    const P = g.players;
    const pct = [accuracyText(P[0].hits, P[0].shots), accuracyText(P[1].hits, P[1].shots)];
    const pickupTotal = (p) => (p.pickupCounts.rapid || 0) + (p.pickupCounts.double || 0) + (p.pickupCounts.magnet || 0);
    const rows = [
      { label: '得分', p1: String(P[0].score), p2: String(P[1].score) },
      { label: '命中', p1: String(P[0].hits), p2: String(P[1].hits) },
      { label: '最高连击', p1: String(P[0].maxCombo), p2: String(P[1].maxCombo) },
      { label: '命中率', p1: pct[0], p2: pct[1] },
      { label: '金靶命中', p1: String(P[0].goldHits), p2: String(P[1].goldHits) },
      { label: '盾靶击破', p1: String(P[0].kinds.shield), p2: String(P[1].kinds.shield) },
      { label: 'Boss 击破', p1: String(P[0].kinds.bossDown), p2: String(P[1].kinds.bossDown) },
      { label: '炸弹误击', p1: String(P[0].kinds.bomb), p2: String(P[1].kinds.bomb) },
      { label: 'Fever', p1: String(P[0].feverCount), p2: String(P[1].feverCount) },
      { label: '超载', p1: String(P[0].overdriveCount), p2: String(P[1].overdriveCount) },
      { label: '补给', p1: String(pickupTotal(P[0])), p2: String(pickupTotal(P[1])) },
      { label: '空枪', p1: String(P[0].misses), p2: String(P[1].misses) },
    ];
    const over = g.overtimePlayed;
    const kindOf = (p) => ({
      normal: p.kinds.normal,
      gold: p.kinds.gold,
      shield: p.kinds.shield,
      shieldBreaks: p.kinds.shieldBreaks,
      split: p.kinds.split,
      mini: p.kinds.mini,
      bomb: p.kinds.bomb,
      boss: p.kinds.boss,
      bossDown: p.kinds.bossDown,
    });
    return {
      summary: `${P[0].score} : ${P[1].score}`,
      rows,
      s2: true,
      mode: 's2',
      score: scores(),
      hits: [P[0].hits, P[1].hits],
      shots: [P[0].shots, P[1].shots],
      misses: [P[0].misses, P[1].misses],
      maxCombo: [P[0].maxCombo, P[1].maxCombo],
      accuracy: pct,
      goldHits: [P[0].goldHits, P[1].goldHits],
      kinds: [kindOf(P[0]), kindOf(P[1])],
      fever: [P[0].feverCount, P[1].feverCount],
      overdrive: [P[0].overdriveCount, P[1].overdriveCount],
      pickups: [
        { rapid: P[0].pickupCounts.rapid, double: P[0].pickupCounts.double, magnet: P[0].pickupCounts.magnet },
        { rapid: P[1].pickupCounts.rapid, double: P[1].pickupCounts.double, magnet: P[1].pickupCounts.magnet },
      ],
      shieldBreaks: [P[0].kinds.shieldBreaks, P[1].kinds.shieldBreaks],
      splits: [P[0].kinds.split, P[1].kinds.split],
      bombs: [P[0].kinds.bomb, P[1].kinds.bomb],
      bossKills: [P[0].kinds.bossDown, P[1].kinds.bossDown],
      stageReached: g.s2Phase,
      stages: R2.PHASE_LABELS.slice(),
      overtime: {
        played: over,
        golden: !!info.golden,
        hitBy: over ? (g.overtimeHitBy == null ? null : g.overtimeHitBy) : null,
        regulationScore: (g.regulationScore || scores()).slice(),
        msLeft: over ? Math.max(0, Math.round(R.OVERTIME_MS - g.otElapsed)) : 0,
      },
      matchMs: R.MATCH_MS,
      overtimeMs: R.OVERTIME_MS,
      durationMs: Math.round(Math.min(R.MATCH_MS, g.elapsed) + (over ? g.otElapsed : 0)),
    };
  }

  // ---- S2 快照（v2；含补给/增益/Fever/超载/阶段/Boss 血量）----
  function snapshotS2() {
    let left = 0;
    if (g.phase === 'playing') left = Math.max(0, R.MATCH_MS - g.elapsed);
    else if (g.phase === 'overtime') left = Math.max(0, R.OVERTIME_MS - g.otElapsed);
    const P = g.players;
    const buffsOf = (p) => ({
      rapid: Math.max(0, Math.round(p.buffs.rapid - g.activeMs)),
      double: Math.max(0, Math.round(p.buffs.double - g.activeMs)),
      magnet: Math.max(0, Math.round(p.buffs.magnet - g.activeMs)),
    });
    const snap = {
      v: 2,
      mode: 's2',
      phase: g.phase,
      elapsed: Math.round(g.elapsed),
      left: Math.round(left),
      score: scores(),
      combo: [P[0].combo, P[1].combo],
      mult: [multiplierAt(P[0].combo), multiplierAt(P[1].combo)],
      hits: [P[0].hits, P[1].hits],
      targets: g.targets.map((t) => {
        const o = {
          id: t.id,
          kind: t.kind,
          x: r1(t.x),
          y: r1(t.y),
          r: t.r,
          rem: Math.max(0, Math.round(t.life - t.age)),
          life: t.life,
          hit: [t.hit[0] ? 1 : 0, t.hit[1] ? 1 : 0],
        };
        if (t.hpMax && t.hpMax > 1) o.hp = s2HpArr(t);
        return o;
      }),
      pickups: g.pickups.map((p) => ({
        id: p.id,
        kind: p.kind,
        x: r1(p.x),
        y: r1(p.y),
        r: p.r,
        rem: Math.max(0, Math.round(p.life - p.age)),
        life: p.life,
        got: [p.taken && p.taken[0] ? 1 : 0, p.taken && p.taken[1] ? 1 : 0],
      })),
      stage: g.s2Phase,
      stageName: R2.PHASE_NAMES[g.s2Phase],
      buffs: [buffsOf(P[0]), buffsOf(P[1])],
      fever: [Math.max(0, Math.round(P[0].feverUntil - g.activeMs)), Math.max(0, Math.round(P[1].feverUntil - g.activeMs))],
      charge: [Math.round(P[0].charge), Math.round(P[1].charge)],
      overdrive: [
        Math.max(0, Math.round(P[0].overdriveUntil - g.activeMs)),
        Math.max(0, Math.round(P[1].overdriveUntil - g.activeMs)),
      ],
      finalTen: g.phase === 'playing' && left <= R.FINAL_TEN_MS + EPS && left > 0,
      ot: g.phase === 'overtime',
      w: R.W,
      h: R.H,
    };
    if (g.overResult) {
      snap.winner = g.overResult.winner;
      snap.over = {
        winner: g.overResult.winner,
        overtime: !!g.overtimePlayed,
        golden: g.overtimePlayed && g.overtimeHitBy != null,
        score: scores(),
      };
    }
    return snap;
  }

  function input(slot, payload) {
    if (slot !== 0 && slot !== 1) return;
    if (g.overResult || g.phase === 'over') return;
    // 只认普通对象；未知/坏输入一律忽略（不中断连击、不计数）
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;

    // ---- S2 握手：{ type:'mode', mode:'s2' }；只允许开局 1.5s 内、双方未开火时切换 ----
    if (payload.type === 'mode') {
      if (g.mode === 'classic' && payload.mode === 's2' && canSwitchToS2()) switchToS2();
      return; // classic 下不发 mode 的同旧测试不受影响
    }
    // ---- S2 主动技能：{ type:'activate', skill:'overdrive' } ----
    if (payload.type === 'activate') {
      if (g.mode === 's2') s2Activate(slot, payload);
      return;
    }
    if (payload.type !== 'shoot') return;
    const nx = payload.x;
    const ny = payload.y;
    if (!isFiniteNumber(nx) || !isFiniteNumber(ny)) return;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return; // 越界直接拒绝，不钳制

    const p = g.players[slot];
    const now = readNow();
    // 射速限制：按服务器收到输入的时刻（同一玩家；S2 会受连发/超载影响）
    const cooldown = g.mode === 's2' ? s2CooldownMs(p) : R.SHOT_COOLDOWN_MS;
    const gap = now - p.lastShotAt;
    if (Number.isFinite(gap) && gap >= 0) {
      if (gap < R.HARD_DROP_GAP_MS) return; // 洪泛/连点：静默丢弃
      if (gap < cooldown - EPS) {
        if (now - p.lastRejectAt >= R.REJECT_NOTICE_GAP_MS - EPS) {
          p.lastRejectAt = now;
          emit('reject', {
            slot,
            reason: 'cooldown',
            waitMs: Math.max(1, Math.ceil(cooldown - gap)),
          });
        }
        return;
      }
    }
    p.lastShotAt = now;
    if (g.mode === 's2') recordShotS2(slot, nx * R.W, ny * R.H);
    else recordShot(slot, nx * R.W, ny * R.H);
  }

  // ---- 固定步长推进 ----
  function tick(dtMs) {
    if (g.overResult) return;
    let dt = Number(dtMs);
    if (!Number.isFinite(dt) || dt <= 0) return;
    if (dt > R.MAX_TICK_DT) dt = R.MAX_TICK_DT;

    // S2：独立 tick 实现（classic 路径完全不经过）
    if (g.mode === 's2') {
      s2Tick(dt);
      return;
    }

    if (g.phase === 'playing') {
      g.elapsed = Math.min(R.MATCH_MS, g.elapsed + dt);
      // 加速档事件（跨档时逐档补发；不依赖真实时间）
      const tierNow = tierAt(g.elapsed);
      while (g.speedTier < tierNow) {
        g.speedTier += 1;
        emit('speed-up', { tier: g.speedTier, at: R.TIER_AT_MS[g.speedTier] });
      }
      // 光靶计时 / 移动；时间到即停，不再生成
      ageTargets(dt, true);
      if (g.elapsed >= R.MATCH_MS - EPS) {
        g.elapsed = R.MATCH_MS;
        resolveTimeUp();
        return;
      }
      // 生成节拍
      g.spawnTimer -= dt;
      if (g.spawnTimer <= EPS) {
        const tier = NEON_RANGE_TIERS[tierAt(g.elapsed)];
        if (g.targets.length >= tier.maxAlive) {
          // 场上光靶已满：稍后重试，不消耗节奏
          g.spawnTimer = R.FULL_RETRY_MS;
        } else {
          spawnTarget();
        }
      }
      // 最后 10 秒逐秒提示
      const sec = Math.ceil((R.MATCH_MS - g.elapsed) / 1000);
      if (sec !== g.lastSecond) {
        g.lastSecond = sec;
        if (sec >= 1 && sec <= 10) emit('final-ten', { left: sec, at: Math.round(g.elapsed) });
      }
      return;
    }

    if (g.phase === 'overtime') {
      g.otElapsed = Math.min(R.OVERTIME_MS, g.otElapsed + dt);
      ageTargets(dt, false);
      if (g.otElapsed >= R.OVERTIME_MS - EPS) {
        g.otElapsed = R.OVERTIME_MS;
        // 10 秒内无人命中：仍为平局
        emit('time-up', { score: scores(), tied: true, overtime: true, draw: true });
        finish(null, { overtime: true, golden: false });
      }
    }
  }

  // ---- 快照（每 tick 广播；体积小：最多 6 个靶 + 少量标量）----
  function multiplierAt(combo) {
    return Math.round(comboMultiplier(combo) * 10) / 10;
  }

  function snapshot() {
    if (g.mode === 's2') return snapshotS2();
    let left = 0;
    if (g.phase === 'playing') left = Math.max(0, R.MATCH_MS - g.elapsed);
    else if (g.phase === 'overtime') left = Math.max(0, R.OVERTIME_MS - g.otElapsed);

    const snap = {
      v: 1,
      phase: g.phase,
      elapsed: Math.round(g.elapsed),
      left: Math.round(left),
      score: scores(),
      combo: [g.players[0].combo, g.players[1].combo],
      mult: [multiplierAt(g.players[0].combo), multiplierAt(g.players[1].combo)],
      hits: [g.players[0].hits, g.players[1].hits],
      targets: g.targets.map((t) => ({
        id: t.id,
        kind: t.kind,
        x: r1(t.x),
        y: r1(t.y),
        r: t.r,
        rem: Math.max(0, Math.round(t.life - t.age)),
        life: t.life,
        hit: [t.hit[0] ? 1 : 0, t.hit[1] ? 1 : 0],
      })),
      finalTen: g.phase === 'playing' && left <= R.FINAL_TEN_MS + EPS && left > 0,
      ot: g.phase === 'overtime',
      w: R.W,
      h: R.H,
    };
    if (g.overResult) {
      snap.winner = g.overResult.winner;
      snap.over = {
        winner: g.overResult.winner,
        overtime: !!g.overtimePlayed,
        golden: g.overtimePlayed && g.overtimeHitBy != null,
        score: scores(),
      };
    }
    return snap;
  }

  function events() {
    if (!g.events.length) return [];
    return g.events.splice(0, g.events.length);
  }

  function result() {
    return g.overResult;
  }

  // ---- 初始化：比赛开始事件（首个 tick 时随快照一起送达客户端）----
  emit('match-start', { ms: R.MATCH_MS, overtimeMs: R.OVERTIME_MS, w: R.W, h: R.H, firstSpawnMs: R.FIRST_SPAWN_MS });

  return {
    // 契约接口
    input,
    tick,
    snapshot,
    events,
    result,
    // 白盒 / 调试（服务器不会下发）
    state: g,
    rules: R,
    tiers: NEON_RANGE_TIERS,
  };
}

export default {
  id: 'neon-range',
  title: '霓虹靶场',
  tickRate: NEON_RANGE.tickRate,
  create(ctx) {
    return createNeonRange(ctx);
  },
};
