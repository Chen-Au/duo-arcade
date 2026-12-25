// 霓虹双侠 NEON DUO — 服务端权威逻辑（双人合作横版闯关 · 长线区 · Season 2「深水夜街」）
// ---------------------------------------------------------------------------
// 第一幕（旧六关，行为与原版完全一致）：两位侠客跑、跳、踩机关、乘浮轨/升降台、躲尖刺与深渊；
// 星门必须一人踩住压力开关、另一人先过，再换位；两人同时站进出口才过关；每关 2 枚霓虹徽章。
//
// Season 2 新增（加法式，不改变旧六关/旧存档/旧测试）：
//   - 第二幕「霓虹余烬」两张新关卡：第 7 关「霓虹夜市」（追击/巡逻敌人/炮台/路障）与
//     终章第 8 关「天穹之眼」（Boss「天穹巨像」6 血 + 弹幕 + 路障）。
//   - 敌人：巡逻机兵 walker / 霓虹炮台 turret（发射光弹）/ 浮游蜂 drone / Boss「天穹巨像」；
//     应对：踩踏、合体冲刺冲击波、借力跳踩 Boss 弱点。
//   - 双人连携：借力跳（一人按住 boost 搭桥，另一人落到其头顶后起跳获得超级跳）；
//     合体冲刺（两人靠近时按 dash：一起突进 + 冲击波，摧毁敌人/光弹/路障、对 Boss 造成伤害）。
//   - 可破坏路障 barriers（捷径/必经之路）、隐藏徽章 secrets（旧六关高空 1 枚 + 新两关各 1 枚）、
//     计时评价 S/A/B/C 与每关最佳用时 bestMs。
//   - 第二幕入口：菜单态 {type:'act2:enter', slot}；空槽自动建档；与第一幕共用一份存档、互不覆盖。
//
// 设计要点：
// - 固定 60Hz 步长；核心计时只依赖累计 tick（敌人/移动平台/炮台均用 stageTimeMs 计算）。
// - 客户端只发输入：move(dir -1/0/1)、jump(down)、boost(down)、dash、sync；存档菜单发
//   save:new / save:load / save:delete / act2:enter。其余一律忽略。
// - 所有位置、碰撞、机关、敌人、伤害、重生、过关判定、存档推进都在这里。
// - 存档由 roomManager 注入 ctx.store（saveStore.scope）；缺失/写入失败时退化为内存存档。

const TICK_RATE = 60;

/* ------------------------------ 物理 / 规则常量 ------------------------------ */

const PLAYER_W = 30;
const PLAYER_H = 44;
const GRAVITY = 2300; // units/s^2
const MAX_FALL = 1050;
const RUN_SPEED = 330;
const ACCEL_GROUND = 2800;
const DECEL_GROUND = 3200;
const ACCEL_AIR = 1900;
const DECEL_AIR = 820;
const JUMP_VEL = -830;
const JUMP_CUT = -300; // 松开跳跃键时上升速度被截断到这里（可变跳跃高度）
const COYOTE_MS = 90;
const JUMP_BUFFER_MS = 140;
const STEP_UP = 9; // 可自动踏上的小台阶（浮轨/升降台停靠时的微小错位）
const RESPAWN_MS = 460;
const GATE_GRACE_MS = 160;
const GATE_W = 26;
const GATE_H = 280;
const SWITCH_W = 80;
const SWITCH_H = 10;
const SWITCH_NEAR = 100; // 近端开关中心 = 星门 x - 100
const SWITCH_FAR = 95; // 远端开关中心 = 星门 x + GATE_W + 95
const BADGE_RX = 30;
const BADGE_RY = 36;
const EXIT_H = 150;
const STAGE_H = 720;
const GROUND_Y = 640;
const DEATH_Y = STAGE_H + 100;
const STAGE_COUNT = 6;
const BADGES_PER_STAGE = 2;
const TOTAL_BADGES = STAGE_COUNT * BADGES_PER_STAGE;
const SAVE_SLOTS = [1, 2, 3];
const SAVE_VERSION = 2;
const TAU = Math.PI * 2;

// Season 2 · 第二幕 + 双人连携 + 敌人
const ACT2_STAGE_COUNT = 2;
const ALL_STAGE_COUNT = STAGE_COUNT + ACT2_STAGE_COUNT;
const ACT2_BADGES_PER_STAGE = 2;
const ACT2_TOTAL_BADGES = ACT2_STAGE_COUNT * ACT2_BADGES_PER_STAGE;
const SECRETS_PER_STAGE = 1;
const TOTAL_SECRETS = ALL_STAGE_COUNT * SECRETS_PER_STAGE;
const DASH_PARTNER_RANGE = 120; // 合体冲刺：两人中心距离 ≤ 120px
const DASH_COOLDOWN_MS = 2600;
const DASH_MS = 220;
const DASH_SPEED = 640; // 突进速度 → 约 140px
const DASH_WAVE_SPEED = 560;
const DASH_WAVE_MS = 260;
const DASH_WAVE_HALF_W = 44;
const DASH_WAVE_HALF_H = 140;
const BOOST_JUMP_VEL = -1180; // 借力跳：约 302px 高（普通跳 150px）
const BOOST_JUMP_CUT = -430;
const ANCHOR_DECEL = 4200;
const STOMP_BOUNCE = -640;
const BOSS_STOMP_BOUNCE = -760;
// S 级门槛（毫秒）；A ≤ 1.35×par，B ≤ 1.9×par，否则 C。按关卡编号 1..8 索引。
const PAR_MS = [30000, 42000, 48000, 48000, 50000, 62000, 60000, 85000];

/* --------------------------------- 小工具 --------------------------------- */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampInt(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return clamp(Math.round(n), lo, hi);
}

function clampNum(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return clamp(n, lo, hi);
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function fmtTime(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function approach(current, target, delta) {
  if (current < target) return Math.min(target, current + delta);
  if (current > target) return Math.max(target, current - delta);
  return target;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** 计时评价：S / A / B / C。 */
export function rankForTime(stage, timeMs) {
  const par = Number(stage?.par) > 0 ? Number(stage.par) : PAR_MS[(Number(stage?.id) || 1) - 1] || 60000;
  if (timeMs <= par) return 'S';
  if (timeMs <= par * 1.35) return 'A';
  if (timeMs <= par * 1.9) return 'B';
  return 'C';
}

/* ------------------------------- 关卡构建器 ------------------------------- */

// 说明：坐标单位即世界像素；y 向下。关卡高度固定 STAGE_H=720，常见地面 y=640。
// 关卡数据完全由下面的常量表生成，随快照发给客户端；客户端只负责按数据绘制。
function buildStage(spec) {
  const solids = [];
  const hazards = [];
  const switches = [];
  const gates = [];
  const defaultGroundY = spec.groundY ?? GROUND_Y;

  // 地面： [x, w, y?]
  for (const g of spec.grounds || []) {
    const x = g[0];
    const w = g[1];
    const y = g[2] ?? defaultGroundY;
    solids.push({ x, y, w, h: STAGE_H - y + 80, t: 's' });
  }
  // 石块 / 实心台阶：[x, y, w, h]
  for (const b of spec.blocks || []) {
    solids.push({ x: b[0], y: b[1], w: b[2], h: b[3], t: 's' });
  }
  // 悬空平台（默认可从下方穿过、从上方落稳）：[x, y, w, 'o'|'s']
  for (const p of spec.plats || []) {
    const t = p[3] === 's' ? 's' : 'o';
    solids.push({ x: p[0], y: p[1], w: p[2], h: t === 'o' ? 16 : 26, t });
  }
  // 移动平台：ferry 水平浮轨（gap [x, x+gapW]）/ elev 垂直升降台（x 处、宽 w）
  for (const m of spec.moves || []) {
    const h = m.h ?? 22;
    if (m.kind === 'ferry') {
      const dx = (m.gapW - m.w) / 2;
      solids.push({
        x: m.x + dx,
        y: m.y,
        w: m.w,
        h,
        t: 'm',
        kind: 'ferry',
        dx,
        dy: 0,
        per: m.per,
        ph: m.ph ?? -0.25,
      });
    } else if (m.kind === 'elev') {
      const loY = m.loY;
      const hiY = m.hiY;
      solids.push({
        x: m.x,
        y: (loY + hiY) / 2,
        w: m.w,
        h,
        t: 'm',
        kind: 'elev',
        dx: 0,
        dy: (loY - hiY) / 2,
        per: m.per,
        ph: m.ph ?? 0.25,
      });
    }
  }
  // 尖刺：up 朝上（贴地，y=地面顶）；down 朝下（挂在天花板下，y=天花板底）
  for (const s of spec.spikes || []) {
    const dir = s.dir || 'up';
    const w = s.w ?? 80;
    if (dir === 'down') {
      hazards.push({ x: s.x, y: s.y, w, h: 22, d: 'down' });
    } else if (dir === 'left') {
      hazards.push({ x: s.x, y: s.y, w: 22, h: s.h ?? w, d: 'left' });
    } else if (dir === 'right') {
      hazards.push({ x: s.x - 22, y: s.y, w: 22, h: s.h ?? w, d: 'right' });
    } else {
      hazards.push({ x: s.x, y: s.y - 22, w, h: 22, d: 'up' });
    }
  }
  // 星门 + 一近一远两个压力开关
  for (const g of spec.gates || []) {
    const base = g.y ?? defaultGroundY;
    const near = g.x - SWITCH_NEAR;
    const far = g.x + GATE_W + SWITCH_FAR;
    const nearIdx = switches.length;
    switches.push({ x: near - SWITCH_W / 2, y: base, w: SWITCH_W, h: SWITCH_H });
    switches.push({ x: far - SWITCH_W / 2, y: base, w: SWITCH_W, h: SWITCH_H });
    gates.push({
      x: g.x,
      y: base - GATE_H,
      w: GATE_W,
      h: GATE_H,
      base,
      sw: [nearIdx, nearIdx + 1],
    });
  }
  const checkpoints = (spec.cps || []).map((c) => ({ x: c[0], y: c[1] ?? defaultGroundY }));
  const badges = (spec.badges || []).map((b) => ({ x: b[0], y: b[1] }));
  const ex = spec.exit;
  const exit = { x: ex[0], y: ex[1] ?? defaultGroundY, w: ex[2] ?? 100, h: EXIT_H };
  // —— Season 2 关卡元素 ——
  const secrets = (spec.secrets || []).map((b) => ({ x: b[0], y: b[1] }));
  const enemies = (spec.enemies || []).map((e, i) => {
    if (e.type === 'turret') {
      return { i, type: 'turret', x: e.x, y: e.y ?? defaultGroundY, interval: e.interval ?? 2400, phase: e.phase ?? 0, dir: e.dir ?? -1 };
    }
    if (e.type === 'drone') {
      return { i, type: 'drone', cx: e.cx ?? e.x, cy: e.cy ?? e.y, amp: e.amp ?? 90, per: e.per ?? 4200, phase: e.phase ?? 0 };
    }
    return { i, type: 'walker', a: e.a ?? e.x, b: e.b ?? (e.a ?? e.x) + 120, y: e.y ?? defaultGroundY, speed: e.speed ?? 55, phase: e.phase ?? 0 };
  });
  const barriers = (spec.barriers || []).map((b, i) => ({ i, x: b[0], y: b[1], w: b[2], h: b[3] }));
  const boss = spec.boss
    ? { x: spec.boss.x, y: spec.boss.y, hp: clampInt(spec.boss.hp ?? 6, 1, 12, 6), interval: spec.boss.interval ?? 1900, speed: spec.boss.speed ?? 170, aggro: spec.boss.aggro ?? 820 }
    : null;
  const par = spec.par ?? PAR_MS[(spec.id || 1) - 1] ?? 60000;

  return {
    id: spec.id,
    name: spec.name,
    en: spec.en,
    theme: spec.theme,
    w: spec.w,
    h: STAGE_H,
    groundY: defaultGroundY,
    solids,
    hazards,
    switches,
    gates,
    checkpoints,
    badges,
    secrets,
    enemies,
    barriers,
    boss,
    par,
    exit,
    wind: (spec.wind || []).map((w) => ({ ...w })),
    hints: (spec.hints || []).map((h) => ({ ...h })),
  };
}

/* --------------------------------- 六段关卡（第一幕） -------------------------------- */
// 每关 2 枚徽章、1 枚隐藏徽章（Season 2；高空 300px，借力跳可达）、多个检查点、合作星门、尖刺/深渊、浮轨或升降台。
// 数值经过 tests/neon-duo.test.js 里的 bot 实跑校准（bot 会真的按方向/跳跃输入通关）。

const STAGES = [
  // 第 1 关 · 霓虹码头 — 入门：跳跃、尖刺、2 道星门、浮轨、徽章
  buildStage({
    id: 1,
    name: '霓虹码头',
    en: 'NEON DOCKS',
    theme: 'docks',
    w: 5600,
    grounds: [
      [0, 800],
      [940, 1360],
      [2640, 840],
      [3620, 960],
      [4700, 900],
    ],
    plats: [
      [520, 548, 160],
      [2820, 548, 120],
    ],
    moves: [{ kind: 'ferry', x: 2300, gapW: 340, w: 160, y: 640, per: 6200, ph: -0.25 }],
    spikes: [
      { x: 1180, w: 120, y: 640 },
      { x: 3060, w: 110, y: 640 },
      { x: 4200, w: 110, y: 640 },
      { x: 4980, w: 100, y: 640 },
    ],
    gates: [
      { x: 1950, y: 640 },
      { x: 3950, y: 640 },
    ],
    cps: [
      [140, 640],
      [1480, 640],
      [3360, 640],
      [4136, 640],
      [4780, 640],
    ],
    badges: [
      [600, 502],
      [2880, 502],
    ],
    secrets: [[600, 300]],
    exit: [5380, 640, 100],
    hints: [
      { x: 360, y: 350, text: '两位侠客各控一人 · 一起走到码头尽头' },
      { x: 1680, y: 330, text: '星门：一人踩住开关，另一人先过' },
      { x: 3720, y: 330, text: '这次轮到另一人踩开关' },
      { x: 5200, y: 340, text: '两人同时站进出口，才算过关' },
    ],
  }),

  // 第 2 关 · 雨巷电车 — 浮轨、升降台、两层屋檐、2 道星门
  buildStage({
    id: 2,
    name: '雨巷电车',
    en: 'RAINLINE TRAM',
    theme: 'tram',
    w: 6300,
    grounds: [
      [0, 900],
      [1040, 860],
      [2280, 780],
      [3170, 1030, 540],
      [4200, 900],
      [5420, 880],
    ],
    plats: [
      [380, 548, 120],
      [2440, 548, 120],
    ],
    moves: [
      { kind: 'ferry', x: 1900, gapW: 380, w: 160, y: 640, per: 6200, ph: -0.25 },
      { kind: 'elev', x: 3060, w: 110, loY: 640, hiY: 540, per: 5600, ph: 0.25 },
      { kind: 'ferry', x: 5100, gapW: 320, w: 150, y: 640, per: 5800, ph: -0.25 },
    ],
    spikes: [
      { x: 620, w: 120, y: 640 },
      { x: 1280, w: 100, y: 640 },
      { x: 2700, w: 110, y: 640 },
      { x: 3300, w: 110, y: 540 },
      { x: 4000, w: 110, y: 540 },
      { x: 4520, w: 110, y: 640 },
      { x: 5720, w: 110, y: 640 },
    ],
    gates: [
      { x: 1680, y: 640 },
      { x: 3720, y: 540 },
    ],
    cps: [
      [150, 640],
      [1420, 640],
      [2920, 640],
      [3520, 540],
      [4340, 640],
      [5540, 640],
    ],
    badges: [
      [440, 502],
      [2500, 502],
    ],
    secrets: [[440, 300]],
    exit: [6040, 640, 100],
    hints: [
      { x: 320, y: 350, text: '雨巷电车：等车停稳再上车，到站再下' },
      { x: 1350, y: 320, text: '星门：一人踩住开关，另一人先过' },
      { x: 2860, y: 320, text: '升降台会带你上二层屋檐' },
      { x: 3480, y: 260, text: '到站了？这次换个人踩开关' },
      { x: 5340, y: 340, text: '过桥后两人一起站进出口' },
    ],
  }),

  // 第 3 关 · 逆风信号塔 — 石阶攀登、上升气流、高塔浮轨、3 道星门
  buildStage({
    id: 3,
    name: '逆风信号塔',
    en: 'HEADWIND TOWER',
    theme: 'tower',
    w: 5420,
    grounds: [
      [0, 780],
      [1620, 680, 420],
      [2410, 570, 330],
      [3180, 820, 180],
      [4380, 1040, 180],
    ],
    blocks: [
      [860, 560, 160, 28],
      [1100, 480, 160, 28],
      [1340, 420, 220, 28],
    ],
    plats: [
      [560, 548, 120],
      [3500, 100, 120],
    ],
    moves: [
      { kind: 'elev', x: 2300, w: 110, loY: 420, hiY: 330, per: 5600, ph: 0.25 },
      { kind: 'ferry', x: 4000, gapW: 380, w: 160, y: 180, per: 6800, ph: -0.25 },
    ],
    spikes: [
      { x: 360, w: 110, y: 640 },
      { x: 2660, w: 100, y: 330 },
      { x: 5060, w: 90, y: 180 },
    ],
    gates: [
      { x: 2120, y: 420 },
      { x: 3800, y: 180 },
      { x: 4800, y: 180 },
    ],
    cps: [
      [140, 640],
      [1750, 420],
      [2500, 330],
      [3340, 180],
      [4460, 180],
    ],
    badges: [
      [620, 502],
      [3560, 54],
    ],
    secrets: [[620, 300]],
    exit: [5260, 180, 100],
    wind: [
      { x: 2920, y: 0, w: 360, h: 360, ay: -900 },
      { x: 4000, y: 40, w: 380, h: 260, ax: -160 },
    ],
    hints: [
      { x: 300, y: 350, text: '逆风信号塔：借上升气流跃上高台' },
      { x: 1740, y: 240, text: '星门：一人踩住开关，另一人先过' },
      { x: 2760, y: 170, text: '跳进风里 · 长按跳跃' },
      { x: 4520, y: 30, text: '最后一道星门 · 换人踩住' },
      { x: 4980, y: 20, text: '塔顶的灯，要两个人一起点亮' },
    ],
  }),

  // 第 4 关 · 熔光隧道 — 连续浮轨、低矮尖刺梁、升降台、2 道星门
  buildStage({
    id: 4,
    name: '熔光隧道',
    en: 'MOLTEN TUNNEL',
    theme: 'tunnel',
    w: 6300,
    grounds: [
      [0, 860],
      [1240, 820],
      [2440, 860],
      [3410, 790, 500],
      [4200, 900],
      [5400, 900],
    ],
    blocks: [[2760, 520, 200, 40]],
    plats: [
      [580, 548, 120],
      [4780, 548, 120],
    ],
    moves: [
      { kind: 'ferry', x: 860, gapW: 380, w: 160, y: 640, per: 6000, ph: -0.25 },
      { kind: 'ferry', x: 2060, gapW: 380, w: 160, y: 640, per: 5600, ph: 0.25 },
      { kind: 'elev', x: 3300, w: 110, loY: 640, hiY: 500, per: 5600, ph: 0.25 },
      { kind: 'ferry', x: 5100, gapW: 300, w: 140, y: 640, per: 5600, ph: -0.25 },
    ],
    spikes: [
      { x: 380, w: 110, y: 640 },
      { x: 2800, w: 120, y: 560, dir: 'down' },
      { x: 3540, w: 110, y: 500 },
      { x: 4600, w: 110, y: 640 },
      { x: 5720, w: 110, y: 640 },
    ],
    gates: [
      { x: 1700, y: 640 },
      { x: 3920, y: 500 },
    ],
    cps: [
      [150, 640],
      [1380, 640],
      [2580, 640],
      [3740, 500],
      [4340, 640],
      [5520, 640],
    ],
    badges: [
      [640, 502],
      [4840, 502],
    ],
    secrets: [[640, 300]],
    exit: [6000, 640, 100],
    hints: [
      { x: 320, y: 350, text: '熔光隧道：乘浮轨前进，别掉进熔光里' },
      { x: 1330, y: 340, text: '星门：一人踩住开关，另一人先过' },
      { x: 2500, y: 340, text: '低头走过尖刺梁 · 千万别跳' },
      { x: 4440, y: 380, text: '跳下来，继续往右' },
      { x: 5500, y: 350, text: '终点就在前面，两个人一起进' },
    ],
  }),

  // 第 5 关 · 霓虹飞檐 — 屋檐石阶、高低街区、浮轨、升降台、3 道星门
  buildStage({
    id: 5,
    name: '霓虹飞檐',
    en: 'MIDNIGHT EAVES',
    theme: 'eaves',
    w: 6100,
    grounds: [
      [0, 840],
      [1700, 700, 460],
      [2760, 740, 460],
      [3500, 800, 640],
      [4410, 890, 480],
      [5300, 800, 640],
    ],
    blocks: [
      [930, 580, 160, 28],
      [1190, 520, 160, 28],
      [1450, 460, 160, 28],
    ],
    plats: [
      [600, 548, 120],
      [3060, 380, 120],
    ],
    moves: [
      { kind: 'ferry', x: 2400, gapW: 360, w: 150, y: 460, per: 6200, ph: -0.25 },
      { kind: 'elev', x: 4300, w: 110, loY: 640, hiY: 480, per: 6000, ph: 0.25 },
    ],
    spikes: [
      { x: 400, w: 110, y: 640 },
      { x: 3820, w: 110, y: 640 },
      { x: 4660, w: 110, y: 480 },
      { x: 5600, w: 110, y: 640 },
    ],
    gates: [
      { x: 2040, y: 460 },
      { x: 3300, y: 460 },
      { x: 4950, y: 480 },
    ],
    cps: [
      [150, 640],
      [1820, 460],
      [2900, 460],
      [3660, 640],
      [4520, 480],
      [5440, 640],
    ],
    badges: [
      [660, 502],
      [3120, 334],
    ],
    secrets: [[660, 300]],
    exit: [5840, 640, 100],
    hints: [
      { x: 320, y: 350, text: '霓虹飞檐：一层层屋檐，往上跳' },
      { x: 1780, y: 260, text: '星门：一人踩住开关，另一人先过' },
      { x: 2790, y: 260, text: '这次换个人踩住开关' },
      { x: 4100, y: 430, text: '落回街面，乘升降台去更高的屋檐' },
      { x: 4590, y: 290, text: '最后一扇星门 · 别松脚' },
      { x: 5510, y: 390, text: '两个人一起站进出口' },
    ],
  }),

  // 第 6 关 · 天际会师 — 终章：石阶、上升气流、升降台、两段浮轨、4 道星门
  buildStage({
    id: 6,
    name: '天际会师',
    en: 'SKYLINE VOW',
    theme: 'sky',
    w: 6800,
    grounds: [
      [0, 820],
      [1430, 770, 500],
      [2400, 800, 340],
      [3310, 1090, 200],
      [4760, 840, 200],
      [5920, 880, 200],
    ],
    blocks: [
      [920, 580, 160, 28],
      [1180, 500, 160, 28],
    ],
    plats: [
      [560, 548, 120],
      [3580, 120, 120],
    ],
    moves: [
      { kind: 'elev', x: 3200, w: 110, loY: 340, hiY: 200, per: 5600, ph: 0.25 },
      { kind: 'ferry', x: 4400, gapW: 360, w: 150, y: 200, per: 6400, ph: -0.25 },
      { kind: 'ferry', x: 5600, gapW: 320, w: 150, y: 200, per: 6000, ph: -0.25 },
    ],
    spikes: [
      { x: 380, w: 110, y: 640 },
      { x: 2700, w: 90, y: 340 },
      { x: 4140, w: 90, y: 200 },
      { x: 5020, w: 90, y: 200 },
      { x: 6200, w: 90, y: 200 },
    ],
    gates: [
      { x: 1800, y: 500 },
      { x: 2980, y: 340 },
      { x: 3920, y: 200 },
      { x: 5300, y: 200 },
    ],
    cps: [
      [150, 640],
      [1560, 500],
      [2520, 340],
      [3440, 200],
      [4300, 200],
      [4880, 200],
      [6040, 200],
    ],
    badges: [
      [620, 502],
      [3640, 74],
    ],
    secrets: [[620, 300]],
    exit: [6540, 200, 120],
    wind: [{ x: 2140, y: 40, w: 330, h: 540, ay: -1000 }],
    hints: [
      { x: 320, y: 350, text: '最后一段路：两双手，一起走到天际' },
      { x: 1600, y: 280, text: '星门一：一人踩住开关，另一人先过' },
      { x: 2150, y: 230, text: '跳进上升气流，借风跃上云端' },
      { x: 3000, y: 160, text: '云上星门：这次换人踩住开关' },
      { x: 4660, y: 70, text: '最后一扇星门 · 换人踩住' },
      { x: 6370, y: 65, text: '双星门 · 两个人一起站进来' },
    ],
  }),
];

/* --------------------------- 第二幕「霓虹余烬」两关 --------------------------- */

const SEASON2_STAGES = [
  // 第 7 关 · 霓虹夜市 — 追击关：巡逻机兵、炮台光弹、浮游蜂、可破坏路障、借力跳高台（隐藏碎片在 1620,300）
  buildStage({
    id: 7,
    name: '霓虹夜市',
    en: 'NIGHT MARKET RUN',
    theme: 'market',
    w: 5200,
    par: 60000,
    grounds: [
      [0, 900],
      [1000, 1000],
      [2100, 1000],
      [3200, 1100],
      [4400, 800],
    ],
    spikes: [
      { x: 560, w: 90, y: 640 },
      { x: 1780, w: 90, y: 640 },
      { x: 2700, w: 100, y: 640 },
      { x: 3800, w: 90, y: 640 },
      { x: 4880, w: 80, y: 640 },
    ],
    enemies: [
      { type: 'walker', a: 220, b: 330, y: 640 },
      { type: 'walker', a: 1120, b: 1240, y: 640 },
      { type: 'turret', x: 1500, y: 640, interval: 2500 },
      { type: 'walker', a: 2240, b: 2360, y: 640 },
      { type: 'drone', cx: 2900, cy: 480, amp: 30, per: 3600 },
      { type: 'drone', cx: 3320, cy: 470, amp: 30, per: 4200 },
      { type: 'walker', a: 3480, b: 3600, y: 640 },
      { type: 'turret', x: 4080, y: 640, interval: 2400 },
      { type: 'walker', a: 4600, b: 4700, y: 640 },
    ],
    barriers: [[2460, 280, 70, 360]],
    cps: [
      [140, 640],
      [1060, 640],
      [2120, 640],
      [3300, 640],
      [3980, 640],
      [4470, 640],
    ],
    badges: [
      [480, 500],
      [2620, 500],
    ],
    secrets: [[120, 300]],
    exit: [5040, 640, 100],
    hints: [
      { x: 300, y: 350, text: '霓虹夜市：第三只手？不，是搭档的手' },
      { x: 860, y: 330, text: '敌人挡路？踩踏，或两人靠近按「合体冲刺」' },
      { x: 360, y: 300, text: '谁先蹲稳（搭桥）？搭档踩肩按跳，借力跳上高台' },
      { x: 2380, y: 300, text: '路障：靠近搭档一起冲刺，把它撞碎' },
      { x: 4660, y: 340, text: '夜市尽头就在前面，两个人一起进' },
    ],
  }),

  // 第 8 关 · 天穹之眼 — 终章 Boss：天穹巨像 6 血，弹幕 + 合体冲刺 / 借力跳踩踏
  buildStage({
    id: 8,
    name: '天穹之眼',
    en: 'SKYLINE EYE',
    theme: 'eye',
    w: 3600,
    par: 85000,
    grounds: [
      [0, 1000],
      [1100, 900],
      [2100, 1500],
    ],
    spikes: [
      { x: 560, w: 80, y: 640 },
      { x: 1640, w: 90, y: 640 },
    ],
    enemies: [
      { type: 'walker', a: 260, b: 380, y: 640 },
      { type: 'turret', x: 820, y: 640, interval: 2500 },
      { type: 'walker', a: 1260, b: 1380, y: 640 },
      { type: 'drone', cx: 1840, cy: 470, amp: 40, per: 4600 },
    ],
    barriers: [
      [2240, 280, 70, 360],
      [3340, 280, 70, 360],
    ],
    boss: { x: 2820, y: 535, hp: 6, interval: 1900, speed: 170, aggro: 820 },
    cps: [
      [140, 640],
      [1180, 640],
      [2140, 640],
    ],
    badges: [
      [460, 500],
      [3120, 360],
    ],
    secrets: [[2460, 300]],
    exit: [3440, 640, 100],
    hints: [
      { x: 300, y: 350, text: '天穹之眼：天穹巨像守着出口' },
      { x: 1450, y: 330, text: '两人靠近按「合体冲刺」打掉巨像 1 点生命' },
      { x: 2360, y: 300, text: '想打得更狠？一人搭桥，一人借力跳踩它头顶' },
      { x: 3260, y: 300, text: '击败巨像后，撞碎路障到出口会合' },
    ],
  }),
];

const ALL_STAGES = [...STAGES, ...SEASON2_STAGES];

/* ------------------------------ 规则导出（测试用） ----------------------------- */

export const NEON_DUO_RULES = {
  TICK_RATE,
  PLAYER_W,
  PLAYER_H,
  GRAVITY,
  MAX_FALL,
  RUN_SPEED,
  ACCEL_GROUND,
  DECEL_GROUND,
  ACCEL_AIR,
  DECEL_AIR,
  JUMP_VEL,
  JUMP_CUT,
  COYOTE_MS,
  JUMP_BUFFER_MS,
  STEP_UP,
  RESPAWN_MS,
  GATE_GRACE_MS,
  GATE_W,
  GATE_H,
  SWITCH_W,
  SWITCH_H,
  SWITCH_NEAR,
  SWITCH_FAR,
  BADGE_RX,
  BADGE_RY,
  EXIT_H,
  STAGE_H,
  GROUND_Y,
  DEATH_Y,
  STAGE_COUNT,
  BADGES_PER_STAGE,
  TOTAL_BADGES,
  SAVE_SLOTS,
  SAVE_VERSION,
  ACT2_STAGE_COUNT,
  ALL_STAGE_COUNT,
  ACT2_BADGES_PER_STAGE,
  ACT2_TOTAL_BADGES,
  SECRETS_PER_STAGE,
  TOTAL_SECRETS,
  DASH_PARTNER_RANGE,
  DASH_COOLDOWN_MS,
  DASH_MS,
  DASH_SPEED,
  DASH_WAVE_SPEED,
  DASH_WAVE_MS,
  DASH_WAVE_HALF_W,
  DASH_WAVE_HALF_H,
  BOOST_JUMP_VEL,
  STOMP_BOUNCE,
  BOSS_STOMP_BOUNCE,
  PAR_MS,
};
export const NEON_DUO_STAGES = STAGES;
export const NEON_DUO_SEASON2_STAGES = SEASON2_STAGES;
export const NEON_DUO_ALL_STAGES = ALL_STAGES;

/* --------------------------------- 存档辅助 -------------------------------- */

function boolArray(n) {
  return new Array(n).fill(false);
}

function freshSave() {
  return {
    v: SAVE_VERSION,
    stage: 0,
    checkpoint: 0,
    badges: boolArray(TOTAL_BADGES),
    allClear: false,
    stageMs: 0,
    totalMs: 0,
    legacyCheckpoint: 0,
    legacyStageMs: 0,
    legacyTotalMs: 0,
    // Season 2
    secrets: boolArray(TOTAL_SECRETS),
    bestMs: new Array(ALL_STAGE_COUNT).fill(0),
    act2: { active: false, stage: 0, cleared: 0, allClear: false, checkpoint: 0, stageMs: 0, totalMs: 0 },
    act2Badges: boolArray(ACT2_TOTAL_BADGES),
    act2Barriers: [false, false, false, false],
  };
}

function boolList(raw, n) {
  const out = boolArray(n);
  if (Array.isArray(raw)) {
    for (let i = 0; i < n; i += 1) out[i] = raw[i] === true || raw[i] === 1;
  }
  return out;
}

/** 把任意来源的存档数据洗成可信结构；非对象返回 null。旧档（Season 1）缺的新字段补默认。 */
function sanitizeSave(raw) {
  if (!isPlainObject(raw)) return null;
  const stage = clampInt(raw.stage, 0, STAGE_COUNT - 1, 0);
  const badges = boolList(raw.badges, TOTAL_BADGES);
  const allClear = raw.allClear === true;
  const cpMax = STAGES[stage].checkpoints.length - 1;
  const secrets = boolList(raw.secrets, TOTAL_SECRETS);
  const bestMs = new Array(ALL_STAGE_COUNT).fill(0);
  if (Array.isArray(raw.bestMs)) {
    for (let i = 0; i < ALL_STAGE_COUNT; i += 1) bestMs[i] = clampNum(raw.bestMs[i], 0, 24 * 60 * 60 * 1000, 0);
  }
  const a2raw = isPlainObject(raw.act2) ? raw.act2 : {};
  const a2all = a2raw.allClear === true;
  let a2cleared = clampInt(a2raw.cleared, 0, ACT2_STAGE_COUNT, 0);
  let a2stage = clampInt(a2raw.stage, 0, ACT2_STAGE_COUNT - 1, 0);
  if (a2all) {
    a2cleared = ACT2_STAGE_COUNT;
  } else {
    if (a2stage === 0) a2cleared = 0;
    if (a2stage >= 1 && a2cleared < 1) a2cleared = 1;
  }
  const a2active = a2raw.active === true && !a2all ? true : a2raw.active === true;
  const a2cpMax = SEASON2_STAGES[a2stage].checkpoints.length - 1;
  const act2 = {
    active: a2active,
    stage: a2stage,
    cleared: a2cleared,
    allClear: a2all,
    checkpoint: a2active ? clampInt(a2raw.checkpoint, 0, a2cpMax, 0) : 0,
    stageMs: clampNum(a2raw.stageMs, 0, 24 * 60 * 60 * 1000, 0),
    totalMs: clampNum(a2raw.totalMs, 0, 99 * 60 * 60 * 1000, 0),
  };
  return {
    v: SAVE_VERSION,
    stage,
    checkpoint: allClear ? 0 : clampInt(raw.checkpoint, 0, cpMax, 0),
    badges,
    allClear,
    stageMs: clampNum(raw.stageMs, 0, 24 * 60 * 60 * 1000, 0),
    totalMs: clampNum(raw.totalMs, 0, 99 * 60 * 60 * 1000, 0),
    legacyCheckpoint: allClear ? 0 : clampInt(raw.checkpoint, 0, cpMax, 0),
    legacyStageMs: clampNum(raw.stageMs, 0, 24 * 60 * 60 * 1000, 0),
    legacyTotalMs: clampNum(raw.totalMs, 0, 99 * 60 * 60 * 1000, 0),
    secrets,
    bestMs,
    act2,
    act2Badges: boolList(raw.act2Badges, ACT2_TOTAL_BADGES),
    act2Barriers: boolList(raw.act2Barriers, 4),
  };
}

function badgeTotal(badges) {
  let n = 0;
  for (let i = 0; i < badges.length; i += 1) if (badges[i]) n += 1;
  return n;
}

/** 存档槽标题 / 摘要（save-kit 直接展示）。旧档（无隐藏徽章 / 无第二幕进度）文本与原版逐字一致。 */
function describeSave(data) {
  const total = badgeTotal(data.badges);
  const secretTotal = badgeTotal(data.secrets);
  const act2Total = badgeTotal(data.act2Badges);
  const a2 = data.act2;
  // 1) 第二幕进行中（含重温）：槽位直接显示第二幕当前关卡
  if (a2.active) {
    const st = SEASON2_STAGES[clampInt(a2.stage, 0, ACT2_STAGE_COUNT - 1, 0)];
    return {
      title: `第二幕 · 第 ${st.id} 关 · ${st.name}`,
      subtitle: `霓虹徽章 ${total + act2Total}/${TOTAL_BADGES + ACT2_TOTAL_BADGES} · 隐藏徽章 ${secretTotal}/${TOTAL_SECRETS}`,
      detail: `自动存档 · 第二幕 已通过 ${a2.cleared}/2 关 · 检查点 ${a2.checkpoint + 1}/${st.checkpoints.length}`,
    };
  }
  // 2) 两幕都全通：继续旅程会重温第二幕终章 → 槽位显示第二幕全通
  if (data.allClear && a2.allClear) {
    return {
      title: `第二幕全通 · ${SEASON2_STAGES[ACT2_STAGE_COUNT - 1].name}`,
      subtitle: `霓虹徽章 ${total + act2Total}/${TOTAL_BADGES + ACT2_TOTAL_BADGES} · 隐藏徽章 ${secretTotal}/${TOTAL_SECRETS}`,
      detail: '自动存档 · 已通过 8/8 关 · 可重温第二幕',
    };
  }
  const extras = secretTotal > 0 || a2.cleared > 0 || a2.stage > 0 || a2.allClear ? ` · 隐藏徽章 ${secretTotal}/${TOTAL_SECRETS}` : '';
  const act2Note = a2.allClear ? ' · 第二幕已全通' : '';
  // 3) 第一幕全通（第二幕未全通）：保持旧版文案，只追加第二幕入口提示
  if (data.allClear) {
    return {
      title: `全关通过 · ${STAGES[STAGE_COUNT - 1].name}`,
      subtitle: `霓虹徽章 ${total}/${TOTAL_BADGES}${extras} · 已通过 ${STAGE_COUNT}/${STAGE_COUNT} 关`,
      detail: '自动存档 · 可重温终章 · 第二幕「霓虹余烬」待挑战',
    };
  }
  // 4) 第一幕进行中（可能第二幕已全通）：标题/副标题沿用旧格式，detail 追加第二幕状态
  const stage = STAGES[data.stage];
  const cleared = data.stage;
  return {
    title: `第 ${data.stage + 1} 关 · ${stage.name}`,
    subtitle: `霓虹徽章 ${total}/${TOTAL_BADGES}${extras} · 已通过 ${cleared}/${STAGE_COUNT} 关`,
    detail: `自动存档 · 检查点 ${data.checkpoint + 1}/${stage.checkpoints.length}${act2Note}`,
  };
}

/** 没有 ctx.store 时的内存存档（仅本局会话内有效），接口与 saveStore.scope 对齐。 */
function createMemoryScope() {
  const slots = new Map();
  let track = 0;
  return {
    list() {
      return [...slots.values()].map((e) => ({ slot: e.slot, updatedAt: e.updatedAt, meta: e.meta }));
    },
    get(slot) {
      const e = slots.get(Number(slot));
      return e ? { slot: e.slot, updatedAt: e.updatedAt, meta: e.meta, data: JSON.parse(JSON.stringify(e.data)) } : null;
    },
    set(slot, data, meta) {
      const s = Number(slot);
      if (!Number.isInteger(s) || s < 1 || s > 3) return { ok: false, error: '存档位无效' };
      track += 1;
      const updatedAt = Date.now() + track;
      slots.set(s, { slot: s, data: JSON.parse(JSON.stringify(data)), meta: meta || {}, updatedAt });
      return { ok: true, updatedAt };
    },
    delete(slot) {
      const s = Number(slot);
      const had = slots.delete(s);
      return { ok: true, removed: had };
    },
  };
}

/* --------------------------------- 插件本体 -------------------------------- */

export default {
  id: 'neon-duo',
  title: '霓虹双侠',
  tickRate: TICK_RATE,

  create(ctx = {}) {
    const nowFn = typeof ctx.now === 'function' ? ctx.now : () => Date.now();
    const rawStore = ctx.store;
    const memoryScope = createMemoryScope();
    const store = rawStore && typeof rawStore.get === 'function' && typeof rawStore.set === 'function' ? rawStore : memoryScope;

    // ---- 可存档状态 ----
    let activeSlot = null; // 1..3 | null
    let savedAt = 0;
    let degraded = !rawStore || store === memoryScope;
    const memSlots = {}; // slot -> { data, meta, updatedAt }
    let slotViews = [];

    // ---- 局内状态 ----
    let phase = 'menu'; // 'menu' | 'playing' | 'cleared'
    let ended = false;
    let finalResult = null;
    let events = [];
    let run = freshSave();
    let act = 1; // 当前正在玩的幕：1 = 霓虹夜路（旧六关），2 = 霓虹余烬（新两关）
    let stageIndex = 0; // 当前幕内的关卡序号（0..5 / 0..1）
    let globalStageIndex = 0; // 全部 8 关里的序号
    let currentStage = STAGES[0];
    let cpIndex = 0;
    let stageTimeMs = 0;
    let totalTimeMs = 0;
    let stageBadgeFlags = [false, false];
    let stageSecretFlags = [false];
    let stageDeaths = [0, 0];
    let stageRev = 0;
    let sentStageRev = 0;
    let stageAgeTicks = 0;
    let forceStage = true;

    // ---- 动态对象 ----
    let staticSolids = [];
    let movingDefs = [];
    let mvX = [];
    let mvY = [];
    let mvPrevX = [];
    let mvPrevY = [];
    let mvDX = [];
    let mvDY = [];
    let colliders = [];
    let switchOn = [];
    let gateOpen = [];
    let gateGraceMs = [];
    // Season 2 运行态
    let enemyAlive = [];
    let enemyNow = [];
    let turretBucket = [];
    let barrierBroken = [];
    let orbList = [];
    let orbSeq = 0;
    let waveList = [];
    let dashCooldown = 0;
    let bossHp = 0;
    let bossDefeated = true;
    let bossFireMs = 0;
    let bossNow = null;

    const players = [0, 1].map((slot) => ({
      slot,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      face: 1,
      onGround: false,
      ground: -1,
      coyoteMs: 0,
      bufferMs: 0,
      jumpHeld: false,
      inputDir: 0,
      dead: false,
      deadMs: 0,
      respawnMs: 0,
      atExit: false,
      // Season 2 连携
      anchorHeld: false, // 按住「搭桥」
      dashMs: 0, // 合体冲刺剩余（>0 时处于冲刺）
      dashDir: 1,
      onPartner: false, // 站在搭桥搭档头顶
      boosted: false, // 借力跳腾空中（可踩 Boss 弱点）
    }));

    /* --------------------------- 存档读写（带降级） --------------------------- */

    function pushSaveError(message) {
      events.push({ type: 'save-error', message: typeof message === 'string' && message ? message : '本地存档写入失败，本次进度暂存在内存中' });
    }

    function readSlot(slot) {
      if (!degraded) {
        try {
          const entry = store.get(slot);
          if (entry && entry.data != null) {
            return { data: entry.data, meta: isPlainObject(entry.meta) ? entry.meta : null, updatedAt: Number(entry.updatedAt) || 0 };
          }
          return null;
        } catch {
          degraded = true;
        }
      }
      const mem = memSlots[slot];
      return mem ? { data: mem.data, meta: mem.meta || null, updatedAt: mem.updatedAt || 0 } : null;
    }

    function makeSlotView(slot, rec) {
      const data = sanitizeSave(rec.data);
      if (!data) {
        const meta = rec.meta || {};
        return {
          slot,
          empty: false,
          title: typeof meta.title === 'string' && meta.title ? meta.title : '存档',
          subtitle: typeof meta.subtitle === 'string' ? meta.subtitle : '',
          detail: typeof meta.detail === 'string' && meta.detail ? meta.detail : '自动存档',
          updatedAt: rec.updatedAt || 0,
        };
      }
      const desc = describeSave(data);
      return {
        slot,
        empty: false,
        title: desc.title,
        subtitle: desc.subtitle,
        detail: desc.detail,
        updatedAt: rec.updatedAt || 0,
        act2: { cleared: data.act2.cleared, allClear: data.act2.allClear, active: data.act2.active },
        hidden: badgeTotal(data.secrets),
        hiddenMax: TOTAL_SECRETS,
      };
    }

    function refreshSlots() {
      slotViews = SAVE_SLOTS.map((slot) => {
        const rec = readSlot(slot);
        return rec ? makeSlotView(slot, rec) : { slot, empty: true };
      });
    }

    function buildSaveData() {
      return {
        v: SAVE_VERSION,
        stage: run.stage,
        checkpoint: run.legacyCheckpoint,
        badges: run.badges.slice(),
        allClear: run.allClear,
        stageMs: run.legacyStageMs,
        totalMs: run.legacyTotalMs,
        secrets: run.secrets.slice(),
        bestMs: run.bestMs.slice(),
        act2: { ...run.act2 },
        act2Badges: run.act2Badges.slice(),
        act2Barriers: run.act2Barriers.slice(),
      };
    }

    function persist() {
      if (!activeSlot) return 0;
      // 先把当前幕的实时进度同步进 run（旧存档字段 / 第二幕字段各自独立）
      if (phase === 'cleared') {
        if (act === 1) {
          run.legacyCheckpoint = 0;
          run.legacyStageMs = 0;
          run.legacyTotalMs = Math.round(totalTimeMs);
        } else {
          run.act2.checkpoint = 0;
          run.act2.stageMs = 0;
          run.act2.totalMs = Math.round(totalTimeMs);
        }
      } else if (act === 1) {
        run.legacyCheckpoint = cpIndex;
        run.legacyStageMs = Math.round(stageTimeMs);
        run.legacyTotalMs = Math.round(totalTimeMs);
      } else {
        run.act2.checkpoint = cpIndex;
        run.act2.stageMs = Math.round(stageTimeMs);
        run.act2.totalMs = Math.round(totalTimeMs);
      }
      const data = buildSaveData();
      const desc = describeSave(data);
      const meta = { ...desc, stage: data.stage, checkpoint: data.checkpoint, allClear: data.allClear, badges: badgeTotal(data.badges) };
      const t = nowFn();
      memSlots[activeSlot] = { data, meta, updatedAt: t };
      savedAt = t;
      if (rawStore && store !== memoryScope) {
        try {
          const res = store.set(activeSlot, data, meta);
          if (res && res.ok === false) {
            degraded = true;
            pushSaveError(res.error);
          } else {
            if (degraded) {
              // 存储恢复：把内存里最新的进度补写一次已在上面完成，读回以磁盘为准
              degraded = false;
            }
          }
        } catch {
          degraded = true;
          pushSaveError('本地存档写入失败，本次进度暂存在内存中');
        }
      } else {
        degraded = true;
      }
      refreshSlots();
      return savedAt;
    }

    function buildSaveView() {
      return {
        status: phase === 'menu' ? 'menu' : 'playing',
        activeSlot,
        savedAt: savedAt || null,
        slots: slotViews.map((v) => ({ ...v })),
      };
    }

    /* ------------------------------ 关卡 / 物理 ------------------------------ */

    function windAt(cx, cy) {
      const list = currentStage.wind;
      for (let i = 0; i < list.length; i += 1) {
        const w = list[i];
        if (cx >= w.x && cx <= w.x + w.w && cy >= w.y && cy <= w.y + w.h) return w;
      }
      return null;
    }

    function computeMovingPositions(timeMs, snap) {
      for (let k = 0; k < movingDefs.length; k += 1) {
        const m = movingDefs[k];
        const s = Math.sin(TAU * (timeMs / m.per + m.ph));
        const nx = m.x + m.dx * s;
        const ny = m.y + m.dy * s;
        if (snap) {
          mvDX[k] = 0;
          mvDY[k] = 0;
        } else {
          mvDX[k] = nx - mvPrevX[k];
          mvDY[k] = ny - mvPrevY[k];
        }
        mvX[k] = nx;
        mvY[k] = ny;
        mvPrevX[k] = nx;
        mvPrevY[k] = ny;
      }
    }

    /** 敌人位置完全由关卡时钟决定（可复现、便于测试与录像）。 */
    function computeEnemyPositions(timeMs) {
      const t = timeMs / 1000;
      return currentStage.enemies.map((e) => {
        if (e.type === 'walker') {
          const range = Math.max(1, e.b - e.a);
          const raw = (t * e.speed + e.phase) % (2 * range);
          const tt = raw < 0 ? raw + 2 * range : raw;
          return { x: e.a + (tt <= range ? tt : 2 * range - tt), y: e.y };
        }
        if (e.type === 'drone') {
          const k = (TAU * (timeMs / e.per)) + e.phase;
          return { x: e.cx + Math.sin(k) * e.amp, y: e.cy + Math.sin(k * 1.7 + 0.6) * 10 };
        }
        return { x: e.x, y: e.y };
      });
    }

    function rebuildColliders() {
      colliders = [];
      for (let i = 0; i < staticSolids.length; i += 1) colliders.push(staticSolids[i]);
      for (let k = 0; k < movingDefs.length; k += 1) {
        const m = movingDefs[k];
        colliders.push({ x: mvX[k], y: mvY[k], w: m.w, h: m.h, oneWay: false, kind: 'move', index: k });
      }
      const gates = currentStage.gates;
      for (let gi = 0; gi < gates.length; gi += 1) {
        if (gateOpen[gi]) continue;
        const g = gates[gi];
        colliders.push({ x: g.x, y: g.y, w: g.w, h: g.h, oneWay: false, kind: 'gate', index: gi });
      }
      // Season 2：未破坏的路障（实心）
      for (let bi = 0; bi < currentStage.barriers.length; bi += 1) {
        if (barrierBroken[bi]) continue;
        const b = currentStage.barriers[bi];
        colliders.push({ x: b.x, y: b.y, w: b.w, h: b.h, oneWay: false, kind: 'barrier', index: bi });
      }
    }

    function placeAtCheckpoint(p, cp) {
      p.x = cp.x + (p.slot === 0 ? -22 : 22) - PLAYER_W / 2;
      p.y = cp.y - PLAYER_H;
      p.vx = 0;
      p.vy = 0;
      p.face = 1;
      p.onGround = false;
      p.ground = -1;
      p.coyoteMs = 0;
      p.bufferMs = 0;
      p.jumpHeld = false;
      p.dead = false;
      p.deadMs = 0;
      p.respawnMs = 0;
      p.atExit = false;
      p.anchorHeld = false;
      p.dashMs = 0;
      p.dashDir = 1;
      p.onPartner = false;
      p.boosted = false;
    }

    function enterStage(globalIdx, cp, opts = {}) {
      const gIdx = clampInt(globalIdx, 0, ALL_STAGE_COUNT - 1, 0);
      act = gIdx >= STAGE_COUNT ? 2 : 1;
      globalStageIndex = gIdx;
      stageIndex = act === 1 ? gIdx : gIdx - STAGE_COUNT;
      currentStage = ALL_STAGES[gIdx];
      const cps = currentStage.checkpoints;
      cpIndex = clampInt(cp, 0, cps.length - 1, 0);
      stageTimeMs = Math.max(0, Number(opts.stageMs) || 0);
      totalTimeMs = Math.max(0, Number(opts.totalMs) || 0);
      stageBadgeFlags = act === 1
        ? [Boolean(run.badges[stageIndex * BADGES_PER_STAGE]), Boolean(run.badges[stageIndex * BADGES_PER_STAGE + 1])]
        : [Boolean(run.act2Badges[stageIndex * ACT2_BADGES_PER_STAGE]), Boolean(run.act2Badges[stageIndex * ACT2_BADGES_PER_STAGE + 1])];
      stageSecretFlags = [Boolean(run.secrets[gIdx])];
      stageDeaths = [0, 0];

      staticSolids = [];
      movingDefs = [];
      for (const s of currentStage.solids) {
        if (s.t === 'm') {
          movingDefs.push(s);
        } else {
          staticSolids.push({ x: s.x, y: s.y, w: s.w, h: s.h, oneWay: s.t === 'o', kind: 'static', index: 0 });
        }
      }
      mvX = [];
      mvY = [];
      mvPrevX = [];
      mvPrevY = [];
      mvDX = [];
      mvDY = [];
      for (const m of movingDefs) {
        mvX.push(m.x);
        mvY.push(m.y);
        mvPrevX.push(m.x);
        mvPrevY.push(m.y);
        mvDX.push(0);
        mvDY.push(0);
      }
      computeMovingPositions(stageTimeMs, true);

      switchOn = new Array(currentStage.switches.length).fill(false);
      gateOpen = new Array(currentStage.gates.length).fill(false);
      gateGraceMs = new Array(currentStage.gates.length).fill(0);

      // Season 2 关卡状态
      barrierBroken = currentStage.barriers.map((b, i) => act === 2 && Boolean(run.act2Barriers[stageIndex * 2 + i]));
      enemyAlive = currentStage.enemies.map(() => true);
      enemyNow = computeEnemyPositions(stageTimeMs);
      turretBucket = currentStage.enemies.map((e) => (e.type === 'turret' ? Math.floor((stageTimeMs + (e.phase || 0)) / e.interval) : 0));
      orbList = [];
      orbSeq = 0;
      waveList = [];
      dashCooldown = 0;
      bossHp = currentStage.boss ? currentStage.boss.hp : 0;
      bossDefeated = !currentStage.boss;
      bossFireMs = currentStage.boss ? 700 : 0;
      bossNow = currentStage.boss ? { x: currentStage.boss.x, y: currentStage.boss.y } : null;

      rebuildColliders();
      for (const p of players) placeAtCheckpoint(p, cps[cpIndex]);

      stageRev += 1;
      sentStageRev = 0;
      stageAgeTicks = 0;
      forceStage = true;
      ended = false;
      finalResult = null;
    }

    function killPlayer(p, cause, eventX, eventY) {
      if (p.dead) return;
      p.dead = true;
      p.deadMs = 0;
      p.respawnMs = RESPAWN_MS;
      p.vx = 0;
      p.vy = 0;
      p.onGround = false;
      p.ground = -1;
      p.bufferMs = 0;
      p.coyoteMs = 0;
      p.atExit = false;
      p.anchorHeld = false;
      p.dashMs = 0;
      p.onPartner = false;
      p.boosted = false;
      stageDeaths[p.slot] += 1;
      events.push({
        type: 'death',
        by: p.slot,
        cause,
        x: round1(eventX ?? p.x + PLAYER_W / 2),
        y: round1(eventY ?? p.y + PLAYER_H),
      });
    }

    function respawnPlayer(p) {
      placeAtCheckpoint(p, currentStage.checkpoints[cpIndex]);
      events.push({
        type: 'respawn',
        by: p.slot,
        x: round1(p.x + PLAYER_W / 2),
        y: round1(p.y + PLAYER_H),
        cp: cpIndex,
      });
    }

    function blockedAt(x, y) {
      for (let i = 0; i < colliders.length; i += 1) {
        const c = colliders[i];
        if (c.oneWay) continue;
        if (x + PLAYER_W <= c.x + 0.02 || x >= c.x + c.w - 0.02) continue;
        if (y + PLAYER_H <= c.y + 0.02 || y >= c.y + c.h - 0.02) continue;
        return true;
      }
      return false;
    }

    function moveX(p, dt) {
      p.x += p.vx * dt;
      if (p.x < 0) {
        p.x = 0;
        if (p.vx < 0) p.vx = 0;
      }
      const maxX = currentStage.w - PLAYER_W;
      if (p.x > maxX) {
        p.x = maxX;
        if (p.vx > 0) p.vx = 0;
      }
      for (let iter = 0; iter < 4; iter += 1) {
        let hit = null;
        for (let i = 0; i < colliders.length; i += 1) {
          const c = colliders[i];
          if (c.oneWay) continue;
          if (p.x + PLAYER_W <= c.x + 0.03 || p.x >= c.x + c.w - 0.03) continue;
          if (p.y + PLAYER_H <= c.y + 0.05 || p.y >= c.y + c.h - 0.05) continue;
          hit = c;
          break;
        }
        if (!hit) break;
        // 小台阶 / 浮轨停靠错位：抬脚自动踏上
        const rise = p.y + PLAYER_H - hit.y;
        if (rise > 0.05 && rise <= STEP_UP && (p.onGround || p.coyoteMs > 0)) {
          const ny = hit.y - PLAYER_H;
          if (!blockedAt(p.x, ny)) {
            p.y = ny;
            p.vy = 0;
            p.onGround = true;
            p.ground = hit.kind === 'move' ? hit.index + 1 : 0;
            p.coyoteMs = COYOTE_MS;
            continue;
          }
        }
        let dirOut;
        if (p.vx > 0.001) dirOut = -1;
        else if (p.vx < -0.001) dirOut = 1;
        else {
          const overlapLeft = p.x + PLAYER_W - hit.x;
          const overlapRight = hit.x + hit.w - p.x;
          dirOut = overlapLeft < overlapRight ? -1 : 1;
        }
        if (dirOut < 0) {
          p.x = hit.x - PLAYER_W;
          if (p.vx > 0) p.vx = 0;
        } else {
          p.x = hit.x + hit.w;
          if (p.vx < 0) p.vx = 0;
        }
      }
    }

    function moveY(p, dt, wind) {
      const prevBottom = p.y + PLAYER_H;
      const prevTop = p.y;
      const ay = wind && Number.isFinite(wind.ay) ? wind.ay : 0;
      p.vy = clamp(p.vy + (GRAVITY + ay) * dt, -1600, MAX_FALL);
      p.y += p.vy * dt;
      p.onGround = false;
      p.ground = -1;
      let landTop = Infinity;
      let landGround = -1;
      let ceilBottom = -Infinity;
      const cx0 = p.x;
      for (let i = 0; i < colliders.length; i += 1) {
        const c = colliders[i];
        if (cx0 + PLAYER_W <= c.x + 0.5 || cx0 >= c.x + c.w - 0.5) continue;
        const bottom = p.y + PLAYER_H;
        if (c.oneWay) {
          if (p.vy >= 0 && prevBottom <= c.y + 1.5 && bottom >= c.y) {
            if (c.y < landTop) {
              landTop = c.y;
              landGround = 0;
            }
          }
          continue;
        }
        if (p.vy >= 0 && prevBottom <= c.y + 1.5 && bottom >= c.y && p.y < c.y + c.h) {
          if (c.y < landTop) {
            landTop = c.y;
            landGround = c.kind === 'move' ? c.index + 1 : 0;
          }
          continue;
        }
        if (p.vy < 0 && prevTop >= c.y + c.h - 1.5 && p.y < c.y + c.h) {
          if (c.y + c.h > ceilBottom) ceilBottom = c.y + c.h;
        }
      }
      if (landTop < Infinity) {
        p.y = landTop - PLAYER_H;
        p.vy = 0;
        p.onGround = true;
        p.ground = landGround;
      } else if (ceilBottom > -Infinity) {
        p.y = ceilBottom;
        if (p.vy < 0) p.vy = 0;
      }
    }

    function simulatePlayer(p, dt, dtMs) {
      if (p.dead) {
        p.deadMs += dtMs;
        if (p.deadMs >= p.respawnMs) respawnPlayer(p);
        return;
      }
      const other = players[1 - p.slot];
      const otherAnchored = Boolean(other && !other.dead && other.anchorHeld && other.onGround && Math.abs(other.vx) < 12);
      const wasOnGround = p.onGround;
      const prevVy = p.vy;

      // 站在搭桥搭档头顶：每 tick 重新确认（搭档松开搭桥/跳走就掉落）
      if (p.onPartner) {
        const overlap = p.x + PLAYER_W > other.x + 5 && p.x < other.x + PLAYER_W - 5;
        const onTop = Math.abs(p.y + PLAYER_H - other.y) <= 3.5;
        if (!otherAnchored || !overlap || !onTop) {
          p.onPartner = false;
          p.onGround = false;
          p.ground = -1;
        } else {
          p.onGround = true;
          p.vy = 0;
          p.ground = -2;
        }
      }

      // 跳跃缓冲：按住跳跃键时，落地 / 土狼时间内自动起跳；站在搭桥搭档头顶时 → 借力跳（超级跳）
      p.bufferMs = Math.max(0, p.bufferMs - dtMs);
      if (p.bufferMs > 0 && (p.onGround || p.coyoteMs > 0)) {
        const fromPartner = p.onPartner === true || p.ground === -2;
        p.vy = fromPartner ? BOOST_JUMP_VEL : JUMP_VEL;
        if (fromPartner) {
          if (!p.jumpHeld) p.vy = BOOST_JUMP_CUT;
          p.boosted = true;
        } else {
          p.boosted = false;
          if (!p.jumpHeld) p.vy = JUMP_CUT;
        }
        p.onGround = false;
        p.ground = -1;
        p.onPartner = false;
        p.coyoteMs = 0;
        p.bufferMs = 0;
        p.anchorHeld = false;
        events.push({ type: 'jump', by: p.slot, x: round1(p.x + PLAYER_W / 2), y: round1(p.y + PLAYER_H), boost: fromPartner });
        if (fromPartner) {
          events.push({ type: 'boost-jump', by: p.slot, x: round1(p.x + PLAYER_W / 2), y: round1(other.y), from: other.slot });
        }
      }

      // 水平输入 / 冲刺 / 搭桥
      const dir = p.inputDir;
      if (p.dashMs > 0) {
        p.dashMs = Math.max(0, p.dashMs - dtMs);
        p.face = p.dashDir;
        p.vx = p.dashDir * DASH_SPEED;
        p.anchorHeld = false;
        if (p.dashMs <= 0) p.vx = p.dashDir * 100; // 冲刺收势：只留一点惯性
      } else if (p.anchorHeld && p.onGround) {
        // 搭桥：蹲稳不动，让搭档踩上头顶
        p.vx = approach(p.vx, 0, ANCHOR_DECEL * dt);
      } else {
        if (dir !== 0) p.face = dir;
        const target = dir * RUN_SPEED;
        const accel = p.onGround ? (dir !== 0 ? ACCEL_GROUND : DECEL_GROUND) : dir !== 0 ? ACCEL_AIR : DECEL_AIR;
        p.vx = approach(p.vx, target, accel * dt);
      }

      // 风区（仅在腾空时生效）：ax 直接加进水平速度，ay 抵消重力（上升气流）
      let wind = null;
      if (!p.onGround) {
        wind = windAt(p.x + PLAYER_W / 2, p.y + PLAYER_H / 2);
        if (wind && Number.isFinite(wind.ax) && wind.ax !== 0) {
          p.vx = clamp(p.vx + wind.ax * dt, -540, 540);
        }
      }

      moveX(p, dt);
      const bottomBefore = p.y + PLAYER_H;
      moveY(p, dt, wind);

      // 落到搭桥搭档头顶（从上方落下）
      if (!p.onGround && p.vy >= 0 && otherAnchored) {
        const overlap = p.x + PLAYER_W > other.x + 6 && p.x < other.x + PLAYER_W - 6;
        if (overlap && bottomBefore <= other.y + 6 && p.y + PLAYER_H >= other.y) {
          p.y = other.y - PLAYER_H;
          p.vy = 0;
          p.onGround = true;
          p.ground = -2;
          p.onPartner = true;
          p.boosted = false;
          events.push({ type: 'land', by: p.slot, x: round1(p.x + PLAYER_W / 2), y: round1(other.y), v: 0, onPartner: true });
        }
      }

      if (p.onGround) {
        p.coyoteMs = COYOTE_MS;
        p.boosted = false;
        if (!wasOnGround && p.ground !== -2) {
          events.push({ type: 'land', by: p.slot, x: round1(p.x + PLAYER_W / 2), y: round1(p.y + PLAYER_H), v: Math.round(prevVy) });
        }
      } else if (p.coyoteMs > 0) {
        p.coyoteMs = Math.max(0, p.coyoteMs - dtMs);
      }
    }

    function updateSwitches() {
      const next = new Array(currentStage.switches.length).fill(false);
      for (const p of players) {
        if (p.dead || !p.onGround) continue;
        const feet = p.y + PLAYER_H;
        const cx = p.x + PLAYER_W / 2;
        for (let i = 0; i < currentStage.switches.length; i += 1) {
          const s = currentStage.switches[i];
          if (cx >= s.x && cx <= s.x + s.w && Math.abs(feet - s.y) <= 6) next[i] = true;
        }
      }
      for (let i = 0; i < next.length; i += 1) {
        if (next[i] !== switchOn[i]) {
          const s = currentStage.switches[i];
          events.push({
            type: next[i] ? 'switch-on' : 'switch-off',
            index: i,
            x: round1(s.x + s.w / 2),
            y: round1(s.y),
          });
        }
      }
      switchOn = next;
    }

    function updateGates(dtMs) {
      for (let gi = 0; gi < currentStage.gates.length; gi += 1) {
        const g = currentStage.gates[gi];
        const pressed = g.sw.some((idx) => switchOn[idx]);
        if (pressed) gateGraceMs[gi] = GATE_GRACE_MS;
        else gateGraceMs[gi] = Math.max(0, gateGraceMs[gi] - dtMs);
        const open = pressed || gateGraceMs[gi] > 0;
        if (open !== gateOpen[gi]) {
          gateOpen[gi] = open;
          events.push({
            type: open ? 'gate-open' : 'gate-close',
            index: gi,
            x: round1(g.x + g.w / 2),
            y: round1(g.y),
          });
        }
      }
    }

    function updateHazardsAndRespawns() {
      for (const p of players) {
        if (p.dead) continue;
        if (p.y > DEATH_Y) {
          killPlayer(p, 'fall', p.x + PLAYER_W / 2, DEATH_Y + 20);
          continue;
        }
        const hx = p.x + 5;
        const hy = p.y + 5;
        const hw = PLAYER_W - 10;
        const hh = PLAYER_H - 8;
        for (const h of currentStage.hazards) {
          if (hx + hw > h.x + 1 && hx < h.x + h.w - 1 && hy + hh > h.y + 2 && hy < h.y + h.h - 2) {
            killPlayer(p, 'spike', p.x + PLAYER_W / 2, p.y + PLAYER_H);
            break;
          }
        }
      }
    }

    /* --------------------------- 合体冲刺 / 敌人 / Boss --------------------------- */

    function tryDash(slot) {
      if (phase !== 'playing' || ended) return;
      if (dashCooldown > 0) return;
      const a = players[0];
      const b = players[1];
      if (a.dead || b.dead) return;
      const acx = a.x + PLAYER_W / 2;
      const bcx = b.x + PLAYER_W / 2;
      const acy = a.y + PLAYER_H / 2;
      const bcy = b.y + PLAYER_H / 2;
      if (Math.hypot(acx - bcx, acy - bcy) > DASH_PARTNER_RANGE) {
        events.push({ type: 'dash-fail', by: slot, reason: 'far' });
        return;
      }
      const dir = players[slot].face === -1 ? -1 : 1;
      dashCooldown = DASH_COOLDOWN_MS;
      for (const p of players) {
        p.dashMs = DASH_MS;
        p.dashDir = dir;
        p.anchorHeld = false;
        p.onPartner = false;
        p.face = dir;
      }
      const midX = (acx + bcx) / 2;
      const midY = (acy + bcy) / 2;
      waveList.push({
        x: midX + dir * 26,
        y: midY,
        dir,
        ttl: DASH_WAVE_MS,
        hitEnemies: [],
        hitBarriers: [],
        hitOrbs: [],
        hitBoss: false,
      });
      events.push({ type: 'dash', by: slot, dir, x: round1(midX), y: round1(midY), cd: DASH_COOLDOWN_MS });
    }

    function waveHits(w, cx, cy, hw, hh) {
      return Math.abs(cx - w.x) <= DASH_WAVE_HALF_W + hw && Math.abs(cy - w.y) <= DASH_WAVE_HALF_H + hh;
    }

    function enemyCenter(e, ep) {
      if (e.type === 'walker') return { x: ep.x, y: ep.y - 20, hw: 22, hh: 22 };
      if (e.type === 'turret') return { x: ep.x, y: ep.y - 20, hw: 24, hh: 24 };
      return { x: ep.x, y: ep.y, hw: 24, hh: 24 };
    }

    function orbBlocked(o) {
      const x0 = o.x - 6;
      const x1 = o.x + 6;
      const y0 = o.y - 6;
      const y1 = o.y + 6;
      for (let i = 0; i < colliders.length; i += 1) {
        const c = colliders[i];
        if (c.oneWay) continue;
        if (x1 <= c.x || x0 >= c.x + c.w || y1 <= c.y || y0 >= c.y + c.h) continue;
        return true;
      }
      return false;
    }

    function damageBoss(amount, by, x, y, source) {
      if (!currentStage.boss || bossDefeated) return;
      bossHp = Math.max(0, bossHp - amount);
      events.push({
        type: 'boss-hit',
        hp: bossHp,
        maxHp: currentStage.boss.hp,
        by,
        source: source || 'dash',
        x: round1(x ?? bossNow.x),
        y: round1(y ?? bossNow.y),
      });
      if (bossHp <= 0) {
        bossDefeated = true;
        orbList = [];
        events.push({ type: 'boss-defeat', x: round1(bossNow.x), y: round1(bossNow.y), stage: currentStage.id });
      }
    }

    function updateCombat(dtMs) {
      const dtS = dtMs / 1000;
      enemyNow = computeEnemyPositions(stageTimeMs);

      // 1) 合体冲击波推进 + 命中判定
      for (const w of waveList) {
        w.x += w.dir * DASH_WAVE_SPEED * dtS;
        w.ttl -= dtMs;
        for (let i = 0; i < currentStage.enemies.length; i += 1) {
          if (!enemyAlive[i] || w.hitEnemies.includes(i)) continue;
          const e = currentStage.enemies[i];
          const ec = enemyCenter(e, enemyNow[i]);
          if (!waveHits(w, ec.x, ec.y, ec.hw, ec.hh)) continue;
          w.hitEnemies.push(i);
          enemyAlive[i] = false;
          orbList = orbList.filter((o) => !(o.alive && o.src === i));
          events.push({
            type: 'enemy-down',
            by: 'dash',
            kind: e.type,
            index: i,
            x: round1(ec.x),
            y: round1(ec.y),
            remaining: enemyAlive.filter(Boolean).length,
          });
        }
        for (let bi = 0; bi < currentStage.barriers.length; bi += 1) {
          if (barrierBroken[bi] || w.hitBarriers.includes(bi)) continue;
          const b = currentStage.barriers[bi];
          if (!waveHits(w, b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2)) continue;
          w.hitBarriers.push(bi);
          barrierBroken[bi] = true;
          if (act === 2) run.act2Barriers[stageIndex * 2 + bi] = true;
          events.push({ type: 'barrier-break', by: 'dash', index: bi, x: round1(b.x + b.w / 2), y: round1(b.y + b.h / 2), stage: currentStage.id });
          persist();
        }
        if (currentStage.boss && !bossDefeated && !w.hitBoss) {
          if (waveHits(w, bossNow.x, bossNow.y, 54, 54)) {
            w.hitBoss = true;
            damageBoss(1, 'dash', bossNow.x, bossNow.y, 'dash');
          }
        }
        for (const o of orbList) {
          if (!o.alive || w.hitOrbs.includes(o.id)) continue;
          if (!waveHits(w, o.x, o.y, 11, 11)) continue;
          w.hitOrbs.push(o.id);
          o.alive = false;
          events.push({ type: 'orb-burst', x: round1(o.x), y: round1(o.y), by: 'dash' });
        }
      }
      waveList = waveList.filter((w) => w.ttl > 0);

      // 2) 炮台按关卡时钟开火（可复现）
      for (let i = 0; i < currentStage.enemies.length; i += 1) {
        const e = currentStage.enemies[i];
        if (e.type !== 'turret' || !enemyAlive[i]) continue;
        const bucket = Math.floor((stageTimeMs + (e.phase || 0)) / e.interval);
        if (bucket > turretBucket[i]) {
          turretBucket[i] = bucket;
          orbList.push({ id: orbSeq, src: i, kind: 'turret', x: e.x + e.dir * 28, y: e.y - 34, vx: e.dir * 190, vy: 0, ttl: 2800, alive: true });
          orbSeq += 1;
          events.push({ type: 'turret-fire', index: i, x: round1(e.x + e.dir * 28), y: round1(e.y - 34) });
        }
      }

      // 3) Boss 位置 / 弹幕
      if (currentStage.boss) {
        const t = stageTimeMs / 1000;
        bossNow = { x: currentStage.boss.x + Math.sin(t * 1.1) * 10, y: currentStage.boss.y + Math.sin(t * 2.2 + 0.5) * 8 };
        if (!bossDefeated) {
          const aggro = players.some((p) => !p.dead && Math.abs(p.x + PLAYER_W / 2 - bossNow.x) < currentStage.boss.aggro);
          if (aggro) {
            bossFireMs -= dtMs;
            if (bossFireMs <= 0) {
              bossFireMs = currentStage.boss.interval;
              for (const p of players) {
                if (p.dead) continue;
                const tx = p.x + PLAYER_W / 2;
                const ty = p.y + PLAYER_H / 2;
                const dx = tx - bossNow.x;
                const dy = ty - bossNow.y;
                const len = Math.hypot(dx, dy) || 1;
                orbList.push({
                  id: orbSeq,
                  src: -1,
                  kind: 'boss',
                  x: bossNow.x + (dx / len) * 42,
                  y: bossNow.y + (dy / len) * 42,
                  vx: (dx / len) * currentStage.boss.speed,
                  vy: (dy / len) * currentStage.boss.speed,
                  ttl: 5200,
                  alive: true,
                });
                orbSeq += 1;
              }
              events.push({ type: 'boss-fire', x: round1(bossNow.x), y: round1(bossNow.y) });
            }
          }
        }
      }

      // 4) 光弹推进 / 撞墙消失
      for (const o of orbList) {
        if (!o.alive) continue;
        o.x += o.vx * dtS;
        o.y += o.vy * dtS;
        o.ttl -= dtMs;
        if (o.ttl <= 0 || o.x < -40 || o.x > currentStage.w + 40 || o.y < -40 || o.y > STAGE_H + 80) {
          o.alive = false;
          continue;
        }
        if (orbBlocked(o)) {
          o.alive = false;
          events.push({ type: 'orb-burst', x: round1(o.x), y: round1(o.y), by: 'wall' });
        }
      }

      // 5) 玩家 vs 光弹 / Boss / 敌人
      for (const p of players) {
        if (p.dead) continue;
        if (p.dashMs > 0) continue; // 冲刺无敌帧
        const pcx = p.x + PLAYER_W / 2;
        const pcy = p.y + PLAYER_H / 2;
        const pBottom = p.y + PLAYER_H;
        // 光弹
        let hitOrb = null;
        for (const o of orbList) {
          if (!o.alive) continue;
          if (p.x + 4 < o.x + 9 && p.x + PLAYER_W - 4 > o.x - 9 && p.y + 4 < o.y + 9 && pBottom - 2 > o.y - 9) {
            o.alive = false;
            hitOrb = o;
            break;
          }
        }
        if (hitOrb) {
          events.push({ type: 'orb-burst', x: round1(hitOrb.x), y: round1(hitOrb.y), by: p.slot });
          killPlayer(p, 'orb', pcx, pcy);
          continue;
        }
        // Boss
        if (currentStage.boss && !bossDefeated) {
          const bx = bossNow.x;
          const by = bossNow.y;
          const overlap = p.x + PLAYER_W - 8 > bx - 48 && p.x + 8 < bx + 48 && p.y + PLAYER_H - 6 > by - 48 && p.y + 8 < by + 48;
          if (overlap) {
            if (p.boosted && p.vy > 120 && pBottom <= by + 18) {
              p.vy = BOSS_STOMP_BOUNCE;
              p.onGround = false;
              p.ground = -1;
              p.boosted = false;
              damageBoss(1, p.slot, bx, by, 'stomp');
            } else {
              killPlayer(p, 'boss', pcx, pcy);
            }
            continue;
          }
        }
        // 敌人
        for (let i = 0; i < currentStage.enemies.length; i += 1) {
          if (!enemyAlive[i]) continue;
          const e = currentStage.enemies[i];
          const ep = enemyNow[i];
          if (e.type === 'walker') {
            const overlap = p.x + PLAYER_W - 6 > ep.x - 20 && p.x + 6 < ep.x + 20 && p.y + PLAYER_H - 4 > ep.y - 38 && p.y + 8 < ep.y;
            if (!overlap) continue;
            if (p.vy > 80 && pBottom <= ep.y - 12) {
              enemyAlive[i] = false;
              p.vy = STOMP_BOUNCE;
              p.onGround = false;
              p.ground = -1;
              p.boosted = false;
              events.push({ type: 'enemy-down', by: p.slot, kind: 'walker', index: i, x: round1(ep.x), y: round1(ep.y - 20), remaining: enemyAlive.filter(Boolean).length });
            } else {
              killPlayer(p, 'enemy', ep.x, ep.y - 20);
            }
            break;
          }
          if (e.type === 'drone') {
            const dx = pcx - ep.x;
            const dy = pcy - ep.y;
            if (Math.abs(dx) > 28 || Math.abs(dy) > 34) continue;
            if (p.vy > 60 && dy > 0 && pBottom <= ep.y + 26) {
              enemyAlive[i] = false;
              p.vy = STOMP_BOUNCE;
              p.onGround = false;
              p.ground = -1;
              p.boosted = false;
              events.push({ type: 'enemy-down', by: p.slot, kind: 'drone', index: i, x: round1(ep.x), y: round1(ep.y), remaining: enemyAlive.filter(Boolean).length });
            } else {
              killPlayer(p, 'enemy', ep.x, ep.y);
            }
            break;
          }
          if (e.type === 'turret') {
            const overlap = p.x + PLAYER_W - 6 > ep.x - 23 && p.x + 6 < ep.x + 23 && p.y + PLAYER_H - 4 > ep.y - 36 && p.y + 12 < ep.y;
            if (!overlap) continue;
            if (p.vy > 80 && pBottom <= ep.y - 10) {
              enemyAlive[i] = false;
              orbList = orbList.filter((o) => !(o.alive && o.src === i));
              p.vy = STOMP_BOUNCE;
              p.onGround = false;
              p.ground = -1;
              p.boosted = false;
              events.push({ type: 'enemy-down', by: p.slot, kind: 'turret', index: i, x: round1(ep.x), y: round1(ep.y - 20), remaining: enemyAlive.filter(Boolean).length });
            } else {
              killPlayer(p, 'enemy', ep.x, ep.y - 20);
            }
            break;
          }
        }
      }
      orbList = orbList.filter((o) => o.alive);
      if (orbList.length > 60) orbList = orbList.slice(orbList.length - 60);
    }

    function collectBadges() {
      const arr = act === 1 ? run.badges : run.act2Badges;
      const base = act === 1 ? stageIndex * BADGES_PER_STAGE : stageIndex * ACT2_BADGES_PER_STAGE;
      for (let i = 0; i < currentStage.badges.length; i += 1) {
        if (stageBadgeFlags[i]) continue;
        const b = currentStage.badges[i];
        for (const p of players) {
          if (p.dead) continue;
          const cx = p.x + PLAYER_W / 2;
          const cy = p.y + PLAYER_H / 2;
          if (Math.abs(cx - b.x) <= BADGE_RX && Math.abs(cy - b.y) <= BADGE_RY) {
            stageBadgeFlags[i] = true;
            arr[base + i] = true;
            const actTotal = badgeTotal(arr);
            events.push({
              type: 'badge',
              by: p.slot,
              index: i,
              x: round1(b.x),
              y: round1(b.y),
              total: actTotal,
              max: act === 1 ? TOTAL_BADGES : ACT2_TOTAL_BADGES,
              act,
            });
            persist();
            break;
          }
        }
      }
    }

    function collectSecrets() {
      for (let i = 0; i < currentStage.secrets.length; i += 1) {
        if (stageSecretFlags[i]) continue;
        const b = currentStage.secrets[i];
        for (const p of players) {
          if (p.dead) continue;
          const cx = p.x + PLAYER_W / 2;
          const cy = p.y + PLAYER_H / 2;
          if (Math.abs(cx - b.x) <= BADGE_RX && Math.abs(cy - b.y) <= BADGE_RY) {
            stageSecretFlags[i] = true;
            run.secrets[globalStageIndex] = true;
            events.push({
              type: 'secret',
              by: p.slot,
              index: i,
              stage: currentStage.id,
              x: round1(b.x),
              y: round1(b.y),
              total: badgeTotal(run.secrets),
              max: TOTAL_SECRETS,
              act,
            });
            persist();
            break;
          }
        }
      }
    }

    function updateCheckpoints() {
      const cps = currentStage.checkpoints;
      let next = cpIndex;
      for (const p of players) {
        if (p.dead) continue;
        const cx = p.x + PLAYER_W / 2;
        for (let i = cpIndex + 1; i < cps.length; i += 1) {
          if (cx >= cps[i].x) next = Math.max(next, i);
        }
      }
      if (next > cpIndex) {
        cpIndex = next;
        events.push({
          type: 'checkpoint',
          index: cpIndex,
          x: round1(cps[cpIndex].x),
          y: round1(cps[cpIndex].y),
          count: cps.length,
        });
        persist();
      }
    }

    function updateExit() {
      const ex = currentStage.exit;
      for (const p of players) {
        if (p.dead) {
          p.atExit = false;
          continue;
        }
        const cx = p.x + PLAYER_W / 2;
        const cy = p.y + PLAYER_H / 2;
        p.atExit = cx >= ex.x && cx <= ex.x + ex.w && cy >= ex.y - ex.h && cy <= ex.y + 4;
      }
      // 终章：击败 Boss 前出口不结算（两人到出口也只是等候）
      if (currentStage.boss && !bossDefeated) return;
      if (players[0].atExit && players[1].atExit) clearStage();
    }

    function clearStage() {
      if (ended) return;
      const clearedStage = currentStage;
      const clearedIndex = stageIndex;
      const stageBadges = stageBadgeFlags.filter(Boolean).length;
      const secretGot = stageSecretFlags.filter(Boolean).length;
      const hiddenTotal = badgeTotal(run.secrets);
      const timeMs = Math.round(stageTimeMs);
      const finalTotalMs = Math.round(totalTimeMs);
      const prevBest = run.bestMs[globalStageIndex] || 0;
      if (!prevBest || timeMs < prevBest) run.bestMs[globalStageIndex] = timeMs;
      const bestMs = run.bestMs[globalStageIndex];
      const rank = rankForTime(clearedStage, timeMs);
      let finalResultStats;
      let clearEvent;

      if (act === 1) {
        const total = badgeTotal(run.badges);
        const finalStage = clearedIndex === STAGE_COUNT - 1;
        const sideTitle = finalStage ? '双侠会师 · 全关通过' : `第 ${clearedIndex + 1} 关 · ${clearedStage.name} 完成`;
        const summary = finalStage
          ? `第 ${clearedIndex + 1} 关「${clearedStage.name}」完成 · 六关全部点亮，整座夜城为你们亮灯。`
          : `霓虹徽章 ${stageBadges}/${BADGES_PER_STAGE} · 本关用时 ${fmtTime(timeMs)} · 下一站：第 ${clearedIndex + 2} 关「${STAGES[clearedIndex + 1].name}」`;
        // 旧断言要求前三条固定为 徽章 / 用时 / 总徽章（第 6 关为 六关总用时）；Season 2 信息只追加在后面
        const notes = [`徽章 ${stageBadges}/${BADGES_PER_STAGE}`, `用时 ${fmtTime(timeMs)}`];
        if (finalStage) {
          notes.push(`六关总用时 ${fmtTime(finalTotalMs)}`);
          notes.push(`总徽章 ${total}/${TOTAL_BADGES}`);
        } else {
          notes.push(`总徽章 ${total}/${TOTAL_BADGES}`);
        }
        notes.push(`评价 ${rank}`);
        notes.push(`隐藏徽章 ${secretGot}/${SECRETS_PER_STAGE} · 累计 ${hiddenTotal}/${TOTAL_SECRETS}`);
        if (finalStage) notes.push('第二幕「霓虹余烬」已解锁 · 可在存档菜单进入');

        // 推进存档：下一关开头（或全关通过后的终章开头）
        if (finalStage) {
          run.allClear = true;
          run.stage = STAGE_COUNT - 1;
        } else {
          run.stage = clearedIndex + 1;
        }
        finalResultStats = {
          coop: true,
          failed: false,
          title: sideTitle,
          summary,
          notes,
          act: 1,
          stage: clearedIndex + 1,
          stageName: clearedStage.name,
          allClear: finalStage,
          badgeCount: stageBadges,
          badgeMax: BADGES_PER_STAGE,
          totalBadges: total,
          maxBadges: TOTAL_BADGES,
          timeMs,
          totalMs: finalTotalMs,
          deaths: stageDeaths[0] + stageDeaths[1],
          rank,
          bestMs,
          hidden: secretGot,
          hiddenTotal,
        };
        clearEvent = {
          type: 'stage-clear',
          act: 1,
          stage: clearedIndex + 1,
          stageName: clearedStage.name,
          allClear: finalStage,
          title: sideTitle,
          timeMs,
          totalMs: finalTotalMs,
          totalBadges: total,
          rank,
          hidden: secretGot,
        };
      } else {
        const total = badgeTotal(run.act2Badges);
        const finalStage = clearedIndex === ACT2_STAGE_COUNT - 1;
        const sideTitle = finalStage ? `终章 · ${clearedStage.name} 完成` : `第 ${clearedStage.id} 关 · ${clearedStage.name} 完成`;
        const summary = finalStage
          ? `天穹巨像倒下了，第二幕「霓虹余烬」全幕通过 · 本关用时 ${fmtTime(timeMs)} · 评价 ${rank}`
          : `霓虹徽章 ${stageBadges}/2 · 隐藏徽章 ${secretGot}/1 · 本关用时 ${fmtTime(timeMs)} · 评价 ${rank} · 下一站：终章「${SEASON2_STAGES[ACT2_STAGE_COUNT - 1].name}」`;
        const notes = [
          `徽章 ${stageBadges}/2`,
          `用时 ${fmtTime(timeMs)}`,
          `评价 ${rank}`,
          `隐藏徽章 ${secretGot}/1 · 累计 ${hiddenTotal}/${TOTAL_SECRETS}`,
          `最佳 ${fmtTime(bestMs)}`,
        ];
        if (finalStage) {
          notes.push(`第二幕总用时 ${fmtTime(finalTotalMs)}`);
          notes.push(`第二幕全通 · 霓虹徽章 ${total}/${ACT2_TOTAL_BADGES}`);
          notes.push('天穹之眼已闭合 · 可重温第二幕');
        } else {
          notes.push(`总徽章 ${total}/${ACT2_TOTAL_BADGES}`);
        }
        if (finalStage) {
          run.act2.allClear = true;
          run.act2.stage = ACT2_STAGE_COUNT - 1;
          run.act2.cleared = ACT2_STAGE_COUNT;
          run.act2.active = false;
        } else {
          run.act2.stage = clearedIndex + 1;
          run.act2.cleared = Math.max(1, run.act2.cleared);
          run.act2.active = true;
        }
        finalResultStats = {
          coop: true,
          failed: false,
          title: sideTitle,
          summary,
          notes,
          act: 2,
          stage: clearedStage.id,
          stageName: clearedStage.name,
          allClear: finalStage,
          act2AllClear: finalStage,
          badgeCount: stageBadges,
          badgeMax: ACT2_BADGES_PER_STAGE,
          totalBadges: total,
          maxBadges: ACT2_TOTAL_BADGES,
          timeMs,
          totalMs: finalTotalMs,
          deaths: stageDeaths[0] + stageDeaths[1],
          rank,
          bestMs,
          hidden: secretGot,
          hiddenTotal,
        };
        clearEvent = {
          type: 'stage-clear',
          act: 2,
          stage: clearedStage.id,
          stageName: clearedStage.name,
          allClear: finalStage,
          act2AllClear: finalStage,
          title: sideTitle,
          timeMs,
          totalMs: finalTotalMs,
          totalBadges: total,
          rank,
          hidden: secretGot,
        };
      }

      cpIndex = 0;
      phase = 'cleared';
      ended = true;
      persist();

      finalResult = {
        winner: null,
        reason: 'stage-clear',
        stats: finalResultStats,
      };
      events.push(clearEvent);
    }

    /* --------------------------------- 输入 --------------------------------- */

    function validSlot(raw) {
      return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= SAVE_SLOTS.length;
    }

    function startAct2FromSlot(slot) {
      phase = 'playing';
      ended = false;
      finalResult = null;
      activeSlot = slot;
      savedAt = savedAt || nowFn();
      let targetStage;
      let cp;
      let stageMs;
      let totalMs;
      if (run.act2.allClear) {
        // 已全通的档再从菜单进入第二幕 → 从第 7 关重温（保留全通与收集记录）
        run.act2.stage = 0;
        run.act2.cleared = 0;
        run.act2.checkpoint = 0;
        run.act2.stageMs = 0;
        run.act2.totalMs = 0;
        targetStage = 0;
        cp = 0;
        stageMs = 0;
        totalMs = 0;
      } else {
        targetStage = clampInt(run.act2.stage, 0, ACT2_STAGE_COUNT - 1, 0);
        const st = SEASON2_STAGES[targetStage];
        cp = clampInt(run.act2.checkpoint, 0, st.checkpoints.length - 1, 0);
        stageMs = run.act2.stageMs;
        totalMs = run.act2.totalMs;
      }
      run.act2.active = true;
      enterStage(STAGE_COUNT + targetStage, cp, { stageMs, totalMs });
      persist();
      events.push({
        type: 'start',
        mode: 'act2',
        slot,
        act: 2,
        stage: stageIndex,
        stageId: currentStage.id,
        stageName: currentStage.name,
        checkpoint: cpIndex,
        resumed: false,
      });
    }

    function handleAct2Enter(slotRaw) {
      if (phase !== 'menu') return;
      if (slotRaw !== undefined && slotRaw !== null && !validSlot(slotRaw)) return;
      let slot = slotRaw;
      if (!validSlot(slot)) {
        const nonEmpty = slotViews.find((v) => !v.empty);
        slot = validSlot(activeSlot) ? activeSlot : nonEmpty ? nonEmpty.slot : 1;
      }
      const rec = readSlot(slot);
      const data = rec ? sanitizeSave(rec.data) : null;
      if (data) {
        run = data;
        activeSlot = slot;
        savedAt = rec.updatedAt || nowFn();
      } else {
        run = freshSave();
        activeSlot = slot;
        savedAt = nowFn();
      }
      startAct2FromSlot(slot);
    }

    function handleSaveInput(type, slotRaw) {
      if (type !== 'save:new' && type !== 'save:load' && type !== 'save:delete') return;
      if (!validSlot(slotRaw)) return;
      const slot = slotRaw;
      if (phase !== 'menu') return; // 存档菜单只在 status==='menu' 时响应；游玩中忽略
      if (type === 'save:delete') {
        delete memSlots[slot];
        if (rawStore && store !== memoryScope) {
          try {
            const res = store.delete(slot);
            if (res && res.ok === false) pushSaveError(res.error || '删除存档失败');
          } catch {
            pushSaveError('删除存档失败');
          }
        }
        refreshSlots();
        events.push({ type: 'save-deleted', slot });
        return;
      }
      if (type === 'save:new') {
        run = freshSave();
        activeSlot = slot;
        stageTimeMs = 0;
        totalTimeMs = 0;
        cpIndex = 0;
        phase = 'playing';
        ended = false;
        finalResult = null;
        enterStage(0, 0, { stageMs: 0, totalMs: 0 });
        persist();
        events.push({ type: 'start', mode: 'new', slot, act: 1, stage: 0, stageName: STAGES[0].name, checkpoint: 0, resumed: false });
        return;
      }
      // save:load
      const rec = readSlot(slot);
      if (!rec) return;
      const data = sanitizeSave(rec.data);
      if (!data) return;
      run = data;
      activeSlot = slot;
      phase = 'playing';
      ended = false;
      finalResult = null;

      if (run.act2.active) {
        // 第二幕进行中：继续第二幕（第 7 / 8 关与检查点）
        const tStage = clampInt(run.act2.stage, 0, ACT2_STAGE_COUNT - 1, 0);
        const st = SEASON2_STAGES[tStage];
        const cp = clampInt(run.act2.checkpoint, 0, st.checkpoints.length - 1, 0);
        enterStage(STAGE_COUNT + tStage, cp, { stageMs: run.act2.stageMs, totalMs: run.act2.totalMs });
        savedAt = rec.updatedAt || nowFn();
        persist();
        events.push({
          type: 'start',
          mode: 'load',
          slot,
          act: 2,
          stage: stageIndex,
          stageId: currentStage.id,
          stageName: currentStage.name,
          checkpoint: cpIndex,
          resumed: true,
          allClear: run.act2.allClear,
          act2: true,
        });
        return;
      }

      if (run.act2.allClear && run.allClear) {
        // 两幕都通关：继续旅程 → 重温第二幕终章（天穹之眼）
        enterStage(STAGE_COUNT + (ACT2_STAGE_COUNT - 1), 0, { stageMs: 0, totalMs: 0 });
        savedAt = rec.updatedAt || nowFn();
        persist();
        events.push({
          type: 'start',
          mode: 'load',
          slot,
          act: 2,
          stage: stageIndex,
          stageId: currentStage.id,
          stageName: currentStage.name,
          checkpoint: cpIndex,
          resumed: true,
          allClear: true,
          act2: true,
        });
        return;
      }

      // 第一幕（旧行为保持不变）
      stageTimeMs = run.legacyStageMs;
      totalTimeMs = run.legacyTotalMs;
      cpIndex = run.allClear ? 0 : run.legacyCheckpoint;
      enterStage(run.stage, run.allClear ? 0 : run.legacyCheckpoint, { stageMs: run.legacyStageMs, totalMs: run.legacyTotalMs });
      savedAt = rec.updatedAt || nowFn();
      persist();
      events.push({
        type: 'start',
        mode: 'load',
        slot,
        act: 1,
        stage: stageIndex,
        stageName: currentStage.name,
        checkpoint: cpIndex,
        resumed: true,
        allClear: run.allClear,
      });
    }

    function input(slot, payload) {
      if (slot !== 0 && slot !== 1) return;
      if (!isPlainObject(payload)) return;
      const type = payload.type;
      if (typeof type !== 'string') return;
      if (type === 'sync') {
        forceStage = true;
        return;
      }
      if (type === 'save:new' || type === 'save:load' || type === 'save:delete') {
        handleSaveInput(type, payload.slot);
        return;
      }
      if (type === 'act2:enter') {
        handleAct2Enter(payload.slot);
        return;
      }
      if (phase !== 'playing' || ended) return;
      const p = players[slot];
      if (type === 'move') {
        const dir = payload.dir;
        if (dir !== -1 && dir !== 0 && dir !== 1) return;
        p.inputDir = dir;
        if (dir !== 0) p.face = dir;
        return;
      }
      if (type === 'jump') {
        if (typeof payload.down !== 'boolean') return;
        if (payload.down) {
          if (!p.jumpHeld) {
            p.jumpHeld = true;
            p.bufferMs = JUMP_BUFFER_MS;
          }
        } else {
          p.jumpHeld = false;
          if (p.vy < JUMP_CUT) p.vy = JUMP_CUT;
        }
        return;
      }
      if (type === 'boost') {
        if (typeof payload.down !== 'boolean') return;
        p.anchorHeld = payload.down;
        return;
      }
      if (type === 'dash') {
        tryDash(slot);
        return;
      }
      // 未知输入忽略
    }

    /* --------------------------------- tick --------------------------------- */

    function tick(dtMs) {
      if (ended || phase !== 'playing') return;
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;
      const dt = Math.min(0.05, dtMs / 1000);
      stageTimeMs += dtMs;
      totalTimeMs += dtMs;
      stageAgeTicks += 1;
      if (dashCooldown > 0) dashCooldown = Math.max(0, dashCooldown - dtMs);

      // 1) 移动平台推进（记录 delta 用于载人）；敌人位置由关卡时钟决定
      computeMovingPositions(stageTimeMs, false);
      enemyNow = computeEnemyPositions(stageTimeMs);

      // 2) 开关 / 星门（用上一 tick 结束时的站位，落后 1 tick 可忽略）
      updateSwitches();
      updateGates(dtMs);
      rebuildColliders();

      // 3) 载人：站在移动平台上的玩家随平台平移
      for (const p of players) {
        if (p.dead || p.ground <= 0) continue;
        const k = p.ground - 1;
        if (k < 0 || k >= mvDX.length) continue;
        p.x += mvDX[k];
        p.y += mvDY[k];
      }

      // 4) 玩家物理
      for (const p of players) simulatePlayer(p, dt, dtMs);

      // 5) 尖刺 / 深渊 / 重生
      updateHazardsAndRespawns();

      // 5.5) 敌人 / 光弹 / Boss / 冲击波
      updateCombat(dtMs);

      // 6) 徽章 / 隐藏徽章 / 检查点（都会自动存档）
      collectBadges();
      collectSecrets();
      updateCheckpoints();

      // 7) 双人出口
      updateExit();
    }

    function snapshot() {
      const out = {
        phase,
        sr: stageRev,
        t: Math.round(stageTimeMs),
        act,
        act2: { stage: run.act2.stage, cleared: run.act2.cleared, allClear: run.act2.allClear, active: run.act2.active },
        players: players.map((p) => ({
          x: round2(p.x),
          y: round2(p.y),
          vx: round1(p.vx),
          vy: round1(p.vy),
          face: p.face,
          onGround: p.onGround,
          ground: p.ground,
          dead: p.dead,
          exit: p.atExit,
          anchor: p.anchorHeld === true && p.onGround === true && p.dashMs <= 0 && !p.dead,
          onPartner: p.onPartner === true,
          boosted: p.boosted === true,
          dashing: p.dashMs > 0,
        })),
        mv: mvX.map((x, k) => [round1(x), round1(mvY[k])]),
        sw: switchOn.slice(),
        gt: gateOpen.slice(),
        badges: stageBadgeFlags.slice(),
        badgeTotal: act === 1 ? badgeTotal(run.badges) : badgeTotal(run.act2Badges),
        badgeMax: act === 1 ? TOTAL_BADGES : ACT2_TOTAL_BADGES,
        secrets: stageSecretFlags.slice(),
        secretTotal: badgeTotal(run.secrets),
        secretMax: TOTAL_SECRETS,
        dash: { cd: Math.round(dashCooldown), cdMax: DASH_COOLDOWN_MS, ready: dashCooldown <= 0 },
        enemies: currentStage.enemies.map((e, i) => ({
          i,
          type: e.type,
          x: round1(enemyNow[i]?.x ?? 0),
          y: round1(enemyNow[i]?.y ?? 0),
          alive: enemyAlive[i] !== false,
        })),
        orbs: orbList.filter((o) => o.alive).map((o) => ({ id: o.id, kind: o.kind, x: round1(o.x), y: round1(o.y) })),
        barriers: currentStage.barriers.map((b, i) => ({ i, x: b.x, y: b.y, w: b.w, h: b.h, broken: barrierBroken[i] === true })),
        waves: waveList.map((w) => ({ x: round1(w.x), y: round1(w.y), dir: w.dir })),
        boss: currentStage.boss
          ? {
              x: round1(bossNow?.x ?? currentStage.boss.x),
              y: round1(bossNow?.y ?? currentStage.boss.y),
              hp: Math.max(0, bossHp),
              maxHp: currentStage.boss.hp,
              defeated: bossDefeated === true,
              active: !bossDefeated,
            }
          : null,
        checkpoint: cpIndex,
        stageIndex,
        globalStageIndex,
        time: Math.round(stageTimeMs),
        totalMs: Math.round(totalTimeMs),
        save: buildSaveView(),
      };
      // 关卡定义只在切换关卡后的前三帧 / 客户端 sync 后附带，避免每帧重复大对象
      if (forceStage || sentStageRev !== stageRev || stageAgeTicks <= 2) {
        out.stage = currentStage;
        sentStageRev = stageRev;
        forceStage = false;
      }
      return out;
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

    /* -------------------------------- 初始化 -------------------------------- */

    refreshSlots();
    enterStage(0, 0, { stageMs: 0, totalMs: 0 });
    for (const p of players) p.inputDir = 0;

    return {
      input,
      tick,
      snapshot,
      events: eventsOut,
      result,
    };
  },
};
