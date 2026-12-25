// 星港守卫 STARPORT GUARD — 权威服务端插件（双人合作 · 塔防策略 · 短线区）
// ---------------------------------------------------------------------------
// 一局结构：
//   航线会议(vote) → 备战(prep) → 敌袭(wave) → [每 2 波：团队强化三选一(reward) → 备战] → … → 第 10 波 / 核心归零
//   · 共享星港地图（两张，military 航线来自 public/art/games/starport-guard/maps.json）、共享核心血量与星币。
//   · 两位指挥官都能建塔 / 升级 / 出售 / 放技能；各自有独立的「部署许可」充能（建新塔消耗 1 格），
//     技能冷却也各自独立；两位在 8 秒内先后行动会触发「双核共鸣」，共鸣满 100 自动进入 12 秒星港超频。
//   · 三种塔（棱镜激光 / 引力井 / 重炮台）各 3 级，克制关系由 hitMultiplier 统一计算：
//       激光克护盾（1.8×）· 重炮克群怪（1.35×）· 引力井克快速（减速 ×1.4、伤害 ×1.5）；
//       失速（被减速）的敌人承受所有伤害 ×1.2（可被「引力增幅」强化）；护盾未破时重炮 0.5×、引力井 0.6×。
//   · 敌人：巡航机 / 护盾舰 / 疾风艇 / 蜂群 / 重甲舰 / 旗舰（第 5、9 波）/ 深渊母舰（第 10 波，双阶段召唤 + 狂暴）。
//   · 10 波固定表（WAVE_DEFS）+ 预告；波间准备可「双人就绪提前开波」拿提前奖励；每 2 波三选一：
//       两人选同一张 → 该强化「默契同选」增强版生效一次；选不同 → 两张都以基础版生效。
//   · 技能（每人独立冷却）：轨道轰炸（指定坐标范围伤害，Q）/ 群体冻结（W）/ 紧急维修（E）。
//   · 支持难度：标准巡航 / 深空试炼（需两人都选深空；更硬更快但星币更多）。
//
// 计时：只使用 tick(dtMs) 累计的 elapsedMs 与各阶段剩余毫秒，不读 wall clock、不依赖 setTimeout。
// 随机：只用 ctx.rng（可注入），洗牌用 Fisher–Yates；同样种子 + 同样输入 = 同样结果。
// 输入：全部校验类型 / 范围 / 阶段 / 冷却 / 资源，任何坏数据都安全忽略且不消耗资源。快照 JSON 可序列化且控制体积。
// 测试加速：环境变量 DUO_STARPORT_SPEED（1–8，默认 1）只放大每 tick 的仿真时间，供浏览器 E2E 缩短整局时长；
//   生产不设置即为正常速度。单测不设置它，保持纯固定步长。
//
// 结算（App 合作结算层直接读取）：
//   { winner: null, reason: 'victory' | 'defeat',
//     stats: { coop: true, failed, title, summary, notes, ...结构化字段 } }
// ---------------------------------------------------------------------------
import fs from 'node:fs';

export const GAME_ID = 'starport-guard';
export const TICK_RATE = 30;

/* ============================== 全局数值 ============================== */

export const WAVES = 10;
export const CORE_MAX = 20;
export const START_COINS = 150;
export const MAX_TOWER_LEVEL = 3;
export const SELL_RATIO = 0.6;

export const VOTE_MS = 12_000;
export const PREP_FIRST_MS = 18_000;
export const PREP_MS = 8_000;
export const REWARD_MS = 12_000;
export const REWARD_REVEAL_MS = 1_600;

export const DEPLOY_MAX = 2;
export const DEPLOY_RECHARGE_MS = 5_000;
export const ACTION_THROTTLE_MS = 60;
export const PING_THROTTLE_MS = 700;

export const RESONANCE_MAX = 100;
export const RESONANCE_WINDOW_MS = 8_000;
export const OVERDRIVE_MS = 12_000;
export const RESONANCE_GAIN = Object.freeze({ build: 6, upgrade: 8, sell: 2, skill: 4 });

export const ORBITAL_CD_MS = 32_000;
export const FREEZE_CD_MS = 38_000;
export const REPAIR_CD_MS = 45_000;
export const ORBITAL_RADIUS = 125;
export const ORBITAL_DMG = 240;
export const FREEZE_MS = 3_000;
export const FREEZE_BOSS_MS = 1_600;
export const REPAIR_AMOUNT = 3;

export const SLOW_TICK_MS = 500;
export const SHELL_SPEED = 420; // 炮弹飞行速度（地图单位/秒）
export const SLOW_VULN_BASE = 0.2;
export const SLOW_CAP = 0.7;
const EPS = 1e-6;

export const DIFFICULTY = Object.freeze({
  normal: Object.freeze({
    id: 'normal',
    name: '标准巡航',
    en: 'STANDARD',
    desc: '标准敌军强度，推荐首次游玩。',
    hpMul: 1,
    speedMul: 1,
    coinMul: 1,
  }),
  hard: Object.freeze({
    id: 'hard',
    name: '深空试炼',
    en: 'DEEP TRIAL',
    desc: '敌舰更硬更快、星币更多；需要两位指挥官都选它才会生效。',
    hpMul: 1.6,
    speedMul: 1.1,
    coinMul: 1.25,
  }),
});

export const SKILL_DEFS = Object.freeze({
  orbital: Object.freeze({ key: 'orbital', name: '轨道轰炸', cdMs: ORBITAL_CD_MS, keyHint: 'Q', desc: '指定星图坐标，轨道光柱范围轰炸（对护盾 1.6×）。' }),
  freeze: Object.freeze({ key: 'freeze', name: '群体冻结', cdMs: FREEZE_CD_MS, keyHint: 'W', desc: '冻结全场敌舰 3 秒；Boss 只冻 1.6 秒。' }),
  repair: Object.freeze({ key: 'repair', name: '紧急维修', cdMs: REPAIR_CD_MS, keyHint: 'E', desc: '修复核心 3 点耐久（不超过上限）。' }),
});

/* ============================== 塔 / 敌人 / 强化 ============================== */

export const TOWERS = Object.freeze({
  laser: Object.freeze({
    key: 'laser',
    name: '棱镜激光',
    role: '单体 · 破盾',
    desc: '高射速单体光束，对护盾 1.8 倍伤害。',
    cost: 60,
    upgradeCosts: Object.freeze([55, 85]),
    levels: Object.freeze([
      Object.freeze({ range: 170, damage: 13, interval: 0.34 }),
      Object.freeze({ range: 186, damage: 21, interval: 0.34 }),
      Object.freeze({ range: 204, damage: 34, interval: 0.34 }),
    ]),
  }),
  slow: Object.freeze({
    key: 'slow',
    name: '引力井',
    role: '减速 · 克快速',
    desc: '持续拖慢并伤害范围内所有敌舰；快速敌减速更强、伤害 1.5 倍；失速敌人更脆弱。',
    cost: 50,
    upgradeCosts: Object.freeze([45, 70]),
    levels: Object.freeze([
      Object.freeze({ range: 140, slow: 0.30, dps: 5 }),
      Object.freeze({ range: 156, slow: 0.38, dps: 9 }),
      Object.freeze({ range: 172, slow: 0.46, dps: 14 }),
    ]),
  }),
  cannon: Object.freeze({
    key: 'cannon',
    name: '重炮台',
    role: '范围 · 克群怪',
    desc: '范围炮弹清理整簇蜂群（对群怪 1.35 倍）；对护盾伤害减半。',
    cost: 80,
    upgradeCosts: Object.freeze([65, 100]),
    levels: Object.freeze([
      Object.freeze({ range: 170, damage: 48, interval: 1.5, splash: 52 }),
      Object.freeze({ range: 186, damage: 78, interval: 1.32, splash: 60 }),
      Object.freeze({ range: 204, damage: 122, interval: 1.15, splash: 70 }),
    ]),
  }),
});

export const TOWER_KEYS = Object.freeze(Object.keys(TOWERS));

export const ENEMIES = Object.freeze({
  drone: Object.freeze({ key: 'drone', name: '巡航机', tier: '普通', hp: 72, shield: 0, speed: 56, radius: 12, leak: 1, coin: 4 }),
  aegis: Object.freeze({ key: 'aegis', name: '护盾舰', tier: '护盾', hp: 66, shield: 72, speed: 46, radius: 14, leak: 2, coin: 5 }),
  dart: Object.freeze({ key: 'dart', name: '疾风艇', tier: '快速', hp: 44, shield: 0, speed: 100, radius: 10, leak: 1, coin: 3 }),
  swarm: Object.freeze({ key: 'swarm', name: '蜂群', tier: '群怪', hp: 28, shield: 0, speed: 74, radius: 8, leak: 1, coin: 1 }),
  juggernaut: Object.freeze({ key: 'juggernaut', name: '重甲舰', tier: '重甲', hp: 360, shield: 0, speed: 36, radius: 19, leak: 2, coin: 12 }),
  add: Object.freeze({ key: 'add', name: '护卫机', tier: '召唤', hp: 44, shield: 0, speed: 72, radius: 9, leak: 1, coin: 1 }),
  boss: Object.freeze({
    key: 'boss', name: '旗舰·先驱', tier: 'Boss', hp: 1250, shield: 520, speed: 29, radius: 30, leak: 5, coin: 50,
    boss: true, adds: Object.freeze([3, 4]), thresholds: Object.freeze([0.66, 0.33]), enrage: false,
  }),
  leviathan: Object.freeze({
    key: 'leviathan', name: '深渊母舰', tier: 'Boss', hp: 3200, shield: 1100, speed: 26, radius: 40, leak: 8, coin: 90,
    boss: true, adds: Object.freeze([4, 5]), thresholds: Object.freeze([0.66, 0.33]), enrage: true,
  }),
});

export const UPGRADES = Object.freeze([
  Object.freeze({ id: 'dmg', name: '聚能弹芯', tag: '火力', desc: '所有炮塔伤害提升。', base: Object.freeze({ dmg: 0.12 }), enh: Object.freeze({ dmg: 0.2 }) }),
  Object.freeze({ id: 'rate', name: '超频线圈', tag: '火力', desc: '所有炮塔射速提升。', base: Object.freeze({ rate: 0.12 }), enh: Object.freeze({ rate: 0.2 }) }),
  Object.freeze({ id: 'range', name: '瞄准阵列', tag: '范围', desc: '所有炮塔射程提升。', base: Object.freeze({ range: 0.1 }), enh: Object.freeze({ range: 0.18 }) }),
  Object.freeze({ id: 'econ', name: '星币熔炉', tag: '经济', desc: '击杀敌舰获得更多星币。', base: Object.freeze({ econ: 0.25 }), enh: Object.freeze({ econ: 0.4 }) }),
  Object.freeze({ id: 'core', name: '核心装甲', tag: '核心', desc: '提高核心上限并立即修复。', base: Object.freeze({ coreMax: 3 }), enh: Object.freeze({ coreMax: 5 }) }),
  Object.freeze({ id: 'skill', name: '指挥链路', tag: '技能', desc: '指挥官技能冷却缩短。', base: Object.freeze({ skillCdr: 0.15 }), enh: Object.freeze({ skillCdr: 0.25 }) }),
  Object.freeze({ id: 'gravity', name: '引力增幅', tag: '控制', desc: '引力井减速更强，失速敌人更脆弱。', base: Object.freeze({ slow: 0.1, vuln: 0.05 }), enh: Object.freeze({ slow: 0.18, vuln: 0.08 }) }),
  Object.freeze({ id: 'deploy', name: '无人机库', tag: '部署', desc: '部署许可上限 +1，充能更快。', base: Object.freeze({ deployMax: 1, deployRate: 0.2 }), enh: Object.freeze({ deployMax: 1, deployRate: 0.35 }) }),
]);

export const UPGRADES_BY_ID = Object.freeze(Object.fromEntries(UPGRADES.map((u) => [u.id, u])));

const pct = (v) => `${Math.round(v * 100)}%`;

/** 把强化效果转成两句人话（供快照 / 卡面 / 测试用）。 */
export function upgradeEffectLines(def) {
  const line = (eff) => {
    const parts = [];
    if (eff.dmg) parts.push(`伤害 +${pct(eff.dmg)}`);
    if (eff.rate) parts.push(`射速 +${pct(eff.rate)}`);
    if (eff.range) parts.push(`射程 +${pct(eff.range)}`);
    if (eff.econ) parts.push(`击杀星币 +${pct(eff.econ)}`);
    if (eff.skillCdr) parts.push(`技能冷却 -${pct(eff.skillCdr)}`);
    if (eff.slow) parts.push(`减速强度 +${pct(eff.slow)}`);
    if (eff.vuln) parts.push(`失速易伤 +${pct(eff.vuln)}`);
    if (eff.coreMax) parts.push(`核心上限 +${eff.coreMax} · 立即修复 ${eff.coreMax}`);
    if (eff.deployMax) parts.push(`许可上限 +${eff.deployMax}`);
    if (eff.deployRate) parts.push(`许可充能 +${pct(eff.deployRate)}`);
    return parts.join(' · ');
  };
  return { base: line(def.base), enh: line(def.enh) };
}

/* ============================== 波次表 ============================== */

const g = (enemy, count, lane, gapMs, delayMs) => Object.freeze({ enemy, count, lane, gapMs, delayMs });

/**
 * 把一张强化的数值效果叠加到队伍增益对象上（纯函数，coreMax 由游戏状态另行处理）。
 * 测试直接验证 8 张卡的基础/增强效果；游戏内 applyUpgrade 调用同一实现。
 */
export function applyUpgradeToBuffs(buffs, id, enhanced = false) {
  const def = UPGRADES_BY_ID[id];
  if (!def || !isPlainObject(buffs)) return false;
  const eff = enhanced ? def.enh : def.base;
  if (eff.dmg) buffs.dmg += eff.dmg;
  if (eff.rate) buffs.rate += eff.rate;
  if (eff.range) buffs.range += eff.range;
  if (eff.econ) buffs.econ += eff.econ;
  if (eff.skillCdr) buffs.skillCdr = Math.min(0.5, (Number(buffs.skillCdr) || 0) + eff.skillCdr);
  if (eff.slow) buffs.slow += eff.slow;
  if (eff.vuln) buffs.vuln += eff.vuln;
  if (eff.deployMax) buffs.deployMax += eff.deployMax;
  if (eff.deployRate) buffs.deployRate = Math.min(0.6, (Number(buffs.deployRate) || 0) + eff.deployRate);
  return true;
}

/** 「核心装甲」类强化带来的核心上限增量（纯函数）。 */
export function upgradeCoreDelta(id, enhanced = false) {
  const def = UPGRADES_BY_ID[id];
  if (!def) return 0;
  const eff = enhanced ? def.enh : def.base;
  return eff.coreMax || 0;
}

/** 10 波固定表。lane：'A' 第一航道，'B' 第二航道，'alt' 两航道交替，'both' 同 alt。 */
export const WAVE_DEFS = Object.freeze([
  Object.freeze({ no: 1, name: '试探航线', tip: '少量巡航机沿两条航道试探。', hpMul: 1.0, groups: Object.freeze([g('drone', 8, 'alt', 900, 0)]) }),
  Object.freeze({ no: 2, name: '护航编队', tip: '护盾舰压阵，棱镜激光专克护盾。', hpMul: 1.05, groups: Object.freeze([g('drone', 8, 'alt', 850, 0), g('aegis', 4, 'B', 1200, 1500)]) }),
  Object.freeze({ no: 3, name: '疾风突袭', tip: '疾风艇成群冲刺，用引力井拖住它们。', hpMul: 1.15, groups: Object.freeze([g('dart', 12, 'alt', 420, 0), g('drone', 4, 'A', 1100, 2500)]) }),
  Object.freeze({ no: 4, name: '蜂群来袭', tip: '蜂群铺满航道，重炮台一发一片。', hpMul: 1.28, groups: Object.freeze([g('swarm', 10, 'A', 360, 0), g('swarm', 10, 'B', 360, 2500), g('aegis', 4, 'alt', 1400, 4500)]) }),
  Object.freeze({ no: 5, name: '旗舰·先驱', tip: '第一艘旗舰带着护盾来了！', hpMul: 1.48, groups: Object.freeze([g('drone', 8, 'alt', 1000, 0), g('boss', 1, 'A', 0, 1500), g('aegis', 2, 'B', 1500, 6000)]) }),
  Object.freeze({ no: 6, name: '重甲航线', tip: '重甲舰皮糙肉厚，先破盾再集火。', hpMul: 1.8, groups: Object.freeze([g('juggernaut', 5, 'B', 1900, 1000), g('swarm', 10, 'alt', 500, 2000), g('drone', 6, 'A', 850, 5000)]) }),
  Object.freeze({ no: 7, name: '双盾走廊', tip: '护盾舰与疾风艇混编，注意航道分配。', hpMul: 2.1, groups: Object.freeze([g('aegis', 10, 'alt', 850, 0), g('dart', 12, 'alt', 420, 5000), g('drone', 8, 'A', 800, 9000)]) }),
  Object.freeze({ no: 8, name: '蜂群与疾风', tip: '混合冲击：炮塔要分工，减速别停。', hpMul: 2.6, groups: Object.freeze([g('swarm', 10, 'A', 360, 0), g('swarm', 10, 'B', 360, 1200), g('swarm', 10, 'alt', 360, 2800), g('juggernaut', 4, 'B', 1800, 3500), g('dart', 8, 'alt', 450, 7000)]) }),
  Object.freeze({ no: 9, name: '先锋军团', tip: '旗舰再度来袭，重甲舰随行。', hpMul: 2.55, groups: Object.freeze([g('aegis', 8, 'alt', 900, 0), g('boss', 1, 'A', 0, 2000), g('juggernaut', 4, 'B', 2000, 6000), g('dart', 10, 'alt', 400, 9000)]) }),
  Object.freeze({ no: 10, name: '终局·深渊母舰', tip: '深渊母舰亲征。守住这一波，黎明补给舰就到了！', hpMul: 2.65, groups: Object.freeze([g('dart', 8, 'alt', 420, 0), g('leviathan', 1, 'B', 0, 2500), g('aegis', 8, 'alt', 900, 5000), g('swarm', 10, 'A', 340, 8000), g('swarm', 10, 'B', 340, 9500), g('juggernaut', 3, 'A', 1600, 12000)]) }),
]);

/* ============================== 地图读取与寻路工具 ============================== */

const MAPS_FILE = new URL('../../public/art/games/starport-guard/maps.json', import.meta.url);
let mapsCache = null;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clampNum = (v, lo, hi, fallback) => (Number.isFinite(Number(v)) ? clamp(Number(v), lo, hi) : fallback);
const r1 = (v) => Math.round(v * 10) / 10;
const r3 = (v) => Math.round(v * 1000) / 1000;
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function prepLane(lane, mapIndex, lanesCount) {
  if (!isPlainObject(lane) || !Array.isArray(lane.points) || lane.points.length < 2) {
    throw new Error(`starport-guard 地图 ${mapIndex + 1} 的第 ${lanesCount} 条航道缺少折线`);
  }
  const points = lane.points.map((pt, i) => {
    if (!Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(Number(pt[0])) || !Number.isFinite(Number(pt[1]))) {
      throw new Error(`starport-guard 地图 ${mapIndex + 1} 航道点 ${i} 不合法`);
    }
    return { x: Number(pt[0]), y: Number(pt[1]) };
  });
  const segLens = [];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const len = dist(points[i - 1], points[i]);
    if (!(len > 0)) throw new Error(`starport-guard 地图 ${mapIndex + 1} 航道存在零长度线段`);
    segLens.push(len);
    total += len;
  }
  return Object.freeze({
    id: String(lane.id || `lane-${lanesCount}`),
    name: String(lane.name || `航道 ${lanesCount}`),
    color: String(lane.color || '#ffffff'),
    points: Object.freeze(points),
    segLens: Object.freeze(segLens),
    total,
  });
}

function prepMap(src, index) {
  if (!isPlainObject(src)) throw new Error(`starport-guard 地图 ${index + 1} 不是对象`);
  const width = clampNum(src.width, 200, 4000, 1000);
  const height = clampNum(src.height, 200, 4000, 800);
  if (!isPlainObject(src.core) || !isPlainObject(src.spawn)) throw new Error(`starport-guard 地图 ${index + 1} 缺少核心或折跃门`);
  const core = Object.freeze({ x: Number(src.core.x), y: Number(src.core.y), r: clampNum(src.core.r, 10, 120, 40), name: String(src.core.name || '核心') });
  const spawn = Object.freeze({ x: Number(src.spawn.x), y: Number(src.spawn.y), name: String(src.spawn.name || '折跃门') });
  if (![core.x, core.y, spawn.x, spawn.y].every(Number.isFinite)) throw new Error(`starport-guard 地图 ${index + 1} 核心/折跃门坐标不合法`);
  if (!Array.isArray(src.lanes) || src.lanes.length < 2) throw new Error(`starport-guard 地图 ${index + 1} 至少需要两条分叉航道`);
  const lanes = src.lanes.map((lane, i) => prepLane(lane, index, i + 1));
  for (const [i, lane] of lanes.entries()) {
    const first = lane.points[0];
    const last = lane.points[lane.points.length - 1];
    if (dist(first, spawn) > 90) throw new Error(`starport-guard 地图 ${index + 1} 第 ${i + 1} 条航道没有从折跃门出发`);
    if (dist(last, core) > core.r + 16) throw new Error(`starport-guard 地图 ${index + 1} 第 ${i + 1} 条航道没有通到核心`);
  }
  if (!Array.isArray(src.nodes) || src.nodes.length < 8) throw new Error(`starport-guard 地图 ${index + 1} 建造节点不足`);
  const nodes = src.nodes.map((n, i) => {
    if (!isPlainObject(n) || !Number.isFinite(Number(n.x)) || !Number.isFinite(Number(n.y))) throw new Error(`starport-guard 地图 ${index + 1} 节点 ${i} 坐标不合法`);
    return Object.freeze({ id: i, x: Number(n.x), y: Number(n.y), name: String(n.name || `节点 ${i + 1}`) });
  });
  const palette = isPlainObject(src.palette) ? Object.freeze({ ...src.palette }) : Object.freeze({});
  return Object.freeze({
    id: String(src.id || `map-${index + 1}`),
    name: String(src.name || `星港 ${index + 1}`),
    en: String(src.en || ''),
    tagline: String(src.tagline || ''),
    desc: String(src.desc || ''),
    accent: String(src.accent || '#5ce1e6'),
    accent2: String(src.accent2 || '#ffcf66'),
    palette,
    width,
    height,
    core,
    spawn,
    lanes: Object.freeze(lanes),
    nodes: Object.freeze(nodes),
  });
}

/** 读取并校验两张星港地图（首次调用后缓存；客户端读取同一份 JSON 做渲染）。 */
export function loadMaps() {
  if (mapsCache) return mapsCache;
  const raw = JSON.parse(fs.readFileSync(MAPS_FILE, 'utf8'));
  if (!isPlainObject(raw) || !Array.isArray(raw.maps) || raw.maps.length !== 2) {
    throw new Error('starport-guard 地图数据不合法：需要 2 张星港地图');
  }
  const maps = raw.maps.map(prepMap);
  if (maps[0].id === maps[1].id) throw new Error('starport-guard 地图 id 重复');
  const byId = Object.fromEntries(maps.map((m) => [m.id, m]));
  mapsCache = Object.freeze({ maps: Object.freeze(maps), byId: Object.freeze(byId) });
  return mapsCache;
}

/** 沿折线航道取 prog（0..1）处的坐标与朝向。 */
export function lanePoint(lane, prog) {
  const t = clamp(Number.isFinite(prog) ? prog : 0, 0, 1);
  let remain = t * lane.total;
  const pts = lane.points;
  const lens = lane.segLens;
  for (let i = 0; i < lens.length; i += 1) {
    const len = lens[i];
    if (remain <= len || i === lens.length - 1) {
      const k = len > 0 ? clamp(remain / len, 0, 1) : 0;
      const a = pts[i];
      const b = pts[i + 1];
      return {
        x: a.x + (b.x - a.x) * k,
        y: a.y + (b.y - a.y) * k,
        angle: Math.atan2(b.y - a.y, b.x - a.x),
      };
    }
    remain -= len;
  }
  const last = pts[pts.length - 1];
  return { x: last.x, y: last.y, angle: 0 };
}

/**
 * 克制 / 失速易伤乘数（纯函数，单测直接验证）。
 * source: 'laser' | 'cannon' | 'slow' | 'orbital'
 * enemy: { type, shp?, slow? }
 * extraVuln: 「引力增幅」带来的额外失速易伤（0.05 / 0.08 / 叠加）
 */
export function hitMultiplier(source, enemy, extraVuln = 0) {
  const e = isPlainObject(enemy) ? enemy : {};
  const type = String(e.type || 'drone');
  const shieldUp = Number(e.shp) > EPS;
  let m = 1;
  if (source === 'laser') m *= shieldUp ? 1.8 : 1;
  else if (source === 'cannon') m *= shieldUp ? 0.5 : 1;
  else if (source === 'slow') m *= shieldUp ? 0.6 : 1;
  else if (source === 'orbital') m *= shieldUp ? 1.6 : 1;
  if (type === 'swarm' || type === 'add') {
    if (source === 'cannon') m *= 1.35;
  }
  if (type === 'dart' && source === 'slow') m *= 1.5;
  const slow = Number(e.slow) || 0;
  if (slow > 0.01) {
    const v = Number.isFinite(Number(extraVuln)) ? clamp(Number(extraVuln), 0, 0.5) : 0;
    m *= 1 + SLOW_VULN_BASE + v;
  }
  return m;
}

/**
 * 索敌优先级（纯函数）：first = 最接近核心（prog 最大）；strong = 总血量最高；weak = 总血量最低。
 * 只考虑射程内的存活敌人，同分时更接近核心者优先。
 */
export function selectTarget(enemies, nodePos, mode, range) {
  let best = null;
  let bestKey = -Infinity;
  const r2 = range * range;
  for (const enemy of Array.isArray(enemies) ? enemies : []) {
    if (!enemy || enemy.dead) continue;
    const dx = enemy.x - nodePos.x;
    const dy = enemy.y - nodePos.y;
    if (dx * dx + dy * dy > r2) continue;
    const total = (Number(enemy.hp) || 0) + (Number(enemy.shp) || 0);
    const prog = Number(enemy.prog) || 0;
    let key;
    if (mode === 'strong') key = total * 10000 + prog;
    else if (mode === 'weak') key = -total * 10000 + prog;
    else key = prog;
    if (key > bestKey) {
      bestKey = key;
      best = enemy;
    }
  }
  return best;
}

/** 减速强度（含快速敌 ×1.4 与「引力增幅」加成，封顶 0.7）。 */
export function slowStrength(enemyType, towerSlow, slowBonus = 0) {
  const base = (Number(towerSlow) || 0) + (Number.isFinite(Number(slowBonus)) ? Math.max(0, Number(slowBonus)) : 0);
  const mult = enemyType === 'dart' ? 1.4 : 1;
  return Math.min(SLOW_CAP, Math.max(0, base * mult));
}

function readSpeedFactor() {
  const raw = Number(process.env.DUO_STARPORT_SPEED);
  if (!Number.isFinite(raw) || raw <= 1) return 1;
  return Math.min(8, raw);
}

function previewFor(waveNo) {
  const def = WAVE_DEFS[clamp(waveNo, 1, WAVES) - 1];
  const agg = new Map();
  for (const grp of def.groups) {
    let row = agg.get(grp.enemy);
    if (!row) {
      row = { enemy: grp.enemy, count: 0, lanes: new Set() };
      agg.set(grp.enemy, row);
    }
    row.count += grp.count;
    row.lanes.add(grp.lane);
  }
  return {
    wave: def.no,
    name: def.name,
    tip: def.tip,
    boss: def.groups.some((grp) => Boolean(ENEMIES[grp.enemy].boss)),
    hpMul: def.hpMul,
    groups: Array.from(agg.values(), (row) => ({ enemy: row.enemy, count: row.count, lane: Array.from(row.lanes).join('/') })),
  };
}

/* ============================== 插件 ============================== */

export default {
  id: GAME_ID,
  title: '星港守卫',
  tickRate: TICK_RATE,

  create(rawCtx) {
    const c = isPlainObject(rawCtx) ? rawCtx : {};
    const rawRng = typeof c.rng === 'function' ? c.rng : Math.random;
    const SPEED = readSpeedFactor();
    const mapPack = loadMaps();
    const ALL_MAPS = mapPack.maps;
    const MAP_BY_ID = mapPack.byId;
    const listed = Array.isArray(c.players) ? c.players : [];
    const playerNames = [0, 1].map((slot) => {
      const p = listed.find((x) => x && Number(x.slot) === slot);
      const n = p && typeof p.name === 'string' ? p.name.trim().slice(0, 12) : '';
      return n || (slot === 0 ? '玩家一' : '玩家二');
    });

    // rng 约束在 [0,1)：坏值 / 异常都退化为 0.5，绝不让洗牌或选图越界。
    function rnd() {
      let v;
      try {
        v = Number(rawRng());
      } catch {
        return 0.5;
      }
      if (!Number.isFinite(v)) return 0.5;
      if (v <= 0) return 0;
      if (v >= 1) return 0.999999;
      return v;
    }
    function shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i -= 1) {
        const j = Math.min(i, Math.floor(rnd() * (i + 1)));
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
      }
      return arr;
    }
    const pickIndex = (len) => Math.min(Math.max(0, len - 1), Math.floor(rnd() * len));

    /* ---------------- 权威状态 ---------------- */
    let phase = 'vote'; // vote | prep | wave | reward | over
    let elapsedMs = 0; // 仿真累计毫秒（速度倍率已算入）
    let phaseMs = VOTE_MS; // vote / prep 剩余
    let wave = 1;
    let mapId = null;
    let diff = 'normal';
    let map = null;
    let votes = [null, null];
    let ready = [false, false];

    let coins = START_COINS;
    let coreMax = CORE_MAX;
    let core = CORE_MAX;
    let reward = null;

    let groups = [];
    let waveElapsed = 0;
    let waveLeaked = 0;
    let enemies = [];
    let nextEnemyId = 1;
    let nextFxId = 1;
    let beams = [];
    let shells = [];
    const towers = new Map(); // node index → tower

    const buffs = { dmg: 0, rate: 0, range: 0, econ: 0, skillCdr: 0, slow: 0, vuln: 0, deployMax: 0, deployRate: 0 };
    let resonance = 0;
    let overT = 0;
    const lastCmdAt = [-Infinity, -Infinity];
    const lastOpAt = [-Infinity, -Infinity];
    const lastPingAt = [-Infinity, -Infinity];

    let deploy = [
      { charges: DEPLOY_MAX, ms: 0 },
      { charges: DEPLOY_MAX, ms: 0 },
    ];
    const skills = [0, 1].map(() => ({
      orbital: { cd: 0, max: ORBITAL_CD_MS },
      freeze: { cd: 0, max: FREEZE_CD_MS },
      repair: { cd: 0, max: REPAIR_CD_MS },
    }));

    const stats = {
      kills: 0,
      leaks: 0,
      wavesCleared: 0,
      coinsEarned: 0,
      coinsSpent: 0,
      earlyCoins: 0,
      perfectWaves: 0,
      overdrives: 0,
      skillUses: 0,
    };
    const playerStats = [0, 1].map(() => ({
      damage: 0,
      kills: 0,
      built: 0,
      upgrades: 0,
      sells: 0,
      coinsSpent: 0,
      skills: { orbital: 0, freeze: 0, repair: 0 },
      rewardPicks: 0,
    }));
    const upgradeLog = []; // { round, choices:[idA,idB], matched, applied:[{id,enhanced}] }
    const queue = [];
    let overResult = null;

    /* ---------------- 小工具 ---------------- */
    const deployMaxNow = () => DEPLOY_MAX + buffs.deployMax;
    const deployRechargeMs = () => Math.max(1500, DEPLOY_RECHARGE_MS * (1 - buffs.deployRate));
    const skillCdMult = () => Math.max(0.35, 1 - buffs.skillCdr);
    const dmgMult = () => (1 + buffs.dmg) * (overT > 0 ? 1.15 : 1);
    const rateMult = () => (1 + buffs.rate) * (overT > 0 ? 1.25 : 1);
    const rangeMult = () => 1 + buffs.range;
    const liveEnemies = () => enemies.filter((e) => !e.dead);
    const nodeOf = (i) => (map ? map.nodes[i] : null);
    function isNodeIndex(v) {
      return typeof v === 'number' && Number.isInteger(v) && v >= 0 && Boolean(map) && v < map.nodes.length && map.nodes[v].id === v;
    }
    function towerStats(tower) {
      // 返回当前等级的数值（只读）
      return TOWERS[tower.type].levels[tower.level - 1];
    }
    function deployNextMs(slot) {
      if (deploy[slot].charges >= deployMaxNow()) return 0;
      return Math.max(0, Math.round(deployRechargeMs() - deploy[slot].ms));
    }
    function optionInfo(id, enhanced = false) {
      const def = UPGRADES_BY_ID[id];
      if (!def) return null;
      const lines = upgradeEffectLines(def);
      const out = { id, name: def.name, tag: def.tag, desc: def.desc, base: lines.base, enh: lines.enh };
      if (enhanced) out.enhanced = true;
      return out;
    }

    /* ---------------- 计时器：部署许可 / 技能 / 超频 ---------------- */
    function updateDeploy(dt) {
      const max = deployMaxNow();
      const need = deployRechargeMs();
      for (let slot = 0; slot < 2; slot += 1) {
        const d = deploy[slot];
        if (d.charges >= max) {
          d.charges = max;
          d.ms = 0;
          continue;
        }
        d.ms += dt;
        let guard = 0;
        while (d.ms >= need - EPS && d.charges < max && guard < 20) {
          d.charges += 1;
          d.ms -= need;
          guard += 1;
        }
        if (d.charges >= max) {
          d.charges = max;
          d.ms = 0;
        }
      }
    }

    function updateCooldowns(dt) {
      const cdSpeed = overT > 0 ? 1.25 : 1;
      for (let slot = 0; slot < 2; slot += 1) {
        for (const key of ['orbital', 'freeze', 'repair']) {
          const sk = skills[slot][key];
          if (sk.cd > 0) sk.cd = Math.max(0, sk.cd - dt * cdSpeed);
        }
      }
      if (overT > 0) {
        overT -= dt;
        if (overT <= EPS) {
          overT = 0;
          queue.push({ type: 'overdrive-end' });
          if (resonance >= RESONANCE_MAX && !overResult) activateOverdrive();
        }
      }
    }

    function activateOverdrive() {
      if (overT > 0 || overResult) return;
      resonance = 0;
      overT = OVERDRIVE_MS;
      stats.overdrives += 1;
      queue.push({ type: 'overdrive', durationMs: OVERDRIVE_MS, overdrives: stats.overdrives });
    }

    // 双核共鸣：基础值 + 搭档 8 秒内也行动过 → +50%；满了自动触发超频。
    function registerAction(slot, kind) {
      const base = RESONANCE_GAIN[kind] || 0;
      const partnerRecent = elapsedMs - lastCmdAt[1 - slot] <= RESONANCE_WINDOW_MS + EPS;
      const gain = base + (partnerRecent ? Math.round(base * 0.5) : 0);
      lastCmdAt[slot] = elapsedMs;
      if (base > 0) {
        resonance = Math.min(RESONANCE_MAX, resonance + gain);
        if (overT <= 0 && resonance >= RESONANCE_MAX) activateOverdrive();
      }
      return gain;
    }

    /* ---------------- 敌人与战斗 ---------------- */
    function createEnemy(type, laneIdx, prog, extra = {}) {
      const def = ENEMIES[type];
      if (!def || !map) return null;
      if (liveEnemies().length >= 150) return null; // 理论上不会达到；防极端数据
      const waveDef = WAVE_DEFS[clamp(wave, 1, WAVES) - 1];
      const diffDef = DIFFICULTY[diff] || DIFFICULTY.normal;
      const hpMul = (waveDef ? waveDef.hpMul : 1) * (Number.isFinite(Number(extra.hpMul)) ? Number(extra.hpMul) : 1) * diffDef.hpMul;
      const hp = Math.max(1, def.hp * hpMul);
      const shp = Math.max(0, (def.shield || 0) * hpMul);
      const lane = laneIdx % map.lanes.length;
      const start = lanePoint(map.lanes[lane], clamp(prog, 0, 1));
      const enemy = {
        id: nextEnemyId++,
        type,
        lane,
        prog: clamp(prog, 0, 1),
        x: start.x,
        y: start.y,
        ang: start.angle,
        hp,
        maxHp: hp,
        shp,
        maxShp: shp,
        slow: 0,
        frozenMs: 0,
        radius: def.radius,
        speedMul: diffDef.speedMul,
        phase: 0,
        enraged: false,
        dead: false,
        killed: false,
        leaked: false,
        shieldBroken: false,
        coinMul: Number.isFinite(Number(extra.coinMul)) ? Number(extra.coinMul) : 1,
      };
      enemies.push(enemy);
      return enemy;
    }

    function spawnEscort(boss, index) {
      const prog = Math.max(0, boss.prog - 0.014 * (index + 1));
      return createEnemy('add', boss.lane, prog, { hpMul: 1 });
    }

    function checkBossPhase(enemy) {
      const def = ENEMIES[enemy.type];
      if (!def || !def.boss) return;
      const frac = enemy.hp / enemy.maxHp;
      let guard = 0;
      while (enemy.phase < def.thresholds.length && frac <= def.thresholds[enemy.phase] + EPS && guard < 4) {
        guard += 1;
        const idx = enemy.phase;
        enemy.phase += 1;
        const count = def.adds[idx] || 0;
        for (let i = 0; i < count; i += 1) spawnEscort(enemy, i);
        queue.push({ type: 'boss-phase', id: enemy.id, boss: enemy.type, phase: enemy.phase, count });
        if (def.enrage && enemy.phase >= def.thresholds.length) {
          enemy.enraged = true;
          queue.push({ type: 'boss-enrage', id: enemy.id, boss: enemy.type });
        }
      }
    }

    function killEnemy(enemy, ownerSlot) {
      if (enemy.killed) return;
      enemy.dead = true;
      enemy.killed = true;
      const def = ENEMIES[enemy.type];
      const diffDef = DIFFICULTY[diff] || DIFFICULTY.normal;
      const waveStep = 1 + 0.03 * Math.max(0, wave - 1);
      const gain = Math.max(1, Math.round(def.coin * waveStep * diffDef.coinMul * (1 + buffs.econ) * (enemy.coinMul || 1)));
      coins += gain;
      stats.kills += 1;
      stats.coinsEarned += gain;
      const ownerValid = ownerSlot === 0 || ownerSlot === 1;
      if (ownerValid) playerStats[ownerSlot].kills += 1;
      queue.push({
        type: 'kill',
        id: enemy.id,
        enemy: enemy.type,
        x: r1(enemy.x),
        y: r1(enemy.y),
        coin: gain,
        by: ownerValid ? ownerSlot : null,
        boss: Boolean(def.boss),
      });
    }

    // 核心伤害函数：先按 source / 眩晕 / 护盾 / 类型算乘数，再扣护盾与血量。
    function applyDamage(enemy, amount, source, ownerSlot) {
      if (!enemy || enemy.dead) return 0;
      const raw = Number(amount);
      if (!Number.isFinite(raw) || raw <= 0) return 0;
      const mult = hitMultiplier(source, { type: enemy.type, shp: enemy.shp, slow: enemy.slow }, buffs.vuln);
      let remain = raw * mult;
      let dealt = 0;
      if (enemy.shp > 0) {
        const absorbed = Math.min(enemy.shp, remain);
        enemy.shp -= absorbed;
        remain -= absorbed;
        dealt += absorbed;
        if (enemy.shp <= EPS) {
          enemy.shp = 0;
          if (!enemy.shieldBroken) {
            enemy.shieldBroken = true;
            queue.push({ type: 'shield-break', id: enemy.id, x: r1(enemy.x), y: r1(enemy.y) });
          }
        }
      }
      if (remain > 0) {
        const hurt = Math.min(enemy.hp, remain);
        enemy.hp -= hurt;
        remain -= hurt;
        dealt += hurt;
      }
      if (dealt <= 0) return 0;
      if (ownerSlot === 0 || ownerSlot === 1) playerStats[ownerSlot].damage += dealt;
      if (enemy.hp <= EPS) {
        enemy.hp = 0;
        // Boss 即使在一次爆发中被击毁，也要先把跨过的阶段（召唤 / 狂暴）结算完，再发击杀奖励。
        if (ENEMIES[enemy.type].boss) checkBossPhase(enemy);
        killEnemy(enemy, ownerSlot);
      } else if (ENEMIES[enemy.type].boss) {
        checkBossPhase(enemy);
      }
      return dealt;
    }

    function refreshSlowAuras() {
      for (const enemy of enemies) {
        if (!enemy.dead) enemy.slow = 0;
      }
      for (const [node, tower] of towers) {
        if (tower.type !== 'slow') continue;
        const st = towerStats(tower);
        const range = st.range * rangeMult();
        const n = nodeOf(node);
        for (const enemy of enemies) {
          if (enemy.dead) continue;
          const dx = enemy.x - n.x;
          const dy = enemy.y - n.y;
          if (dx * dx + dy * dy > range * range) continue;
          const pct = slowStrength(enemy.type, st.slow, buffs.slow);
          if (pct > enemy.slow) enemy.slow = pct;
        }
      }
    }

    function updateSlowDamage(dt) {
      for (const [node, tower] of towers) {
        if (tower.type !== 'slow') continue;
        tower.auraCd = (tower.auraCd || 0) - dt;
        if (tower.auraCd > 0) continue;
        const st = towerStats(tower);
        const range = st.range * rangeMult();
        const n = nodeOf(node);
        const tick = SLOW_TICK_MS / (overT > 0 ? 1.25 : 1);
        let guard = 0;
        while (tower.auraCd <= 0 && guard < 6) {
          guard += 1;
          const amount = st.dps * (SLOW_TICK_MS / 1000) * dmgMult();
          for (const enemy of enemies) {
            if (enemy.dead) continue;
            const dx = enemy.x - n.x;
            const dy = enemy.y - n.y;
            if (dx * dx + dy * dy > range * range) continue;
            applyDamage(enemy, amount, 'slow', tower.owner);
          }
          tower.auraCd += tick;
        }
        if (tower.auraCd < 0) tower.auraCd = 0;
      }
    }

    function moveEnemies(dt) {
      for (const enemy of enemies) {
        if (enemy.dead) continue;
        if (enemy.frozenMs > 0) {
          enemy.frozenMs = Math.max(0, enemy.frozenMs - dt);
          continue;
        }
        const def = ENEMIES[enemy.type];
        const speed = def.speed * enemy.speedMul * (1 - enemy.slow) * (enemy.enraged ? 1.35 : 1);
        enemy.prog += (speed * (dt / 1000)) / map.lanes[enemy.lane].total;
        if (enemy.prog >= 1) {
          enemy.prog = 1;
          enemy.dead = true;
          enemy.leaked = true;
          stats.leaks += 1;
          waveLeaked += 1;
          const leak = def.leak;
          core = Math.max(0, core - leak);
          queue.push({ type: 'leak', id: enemy.id, enemy: enemy.type, amount: leak, core, x: r1(map.core.x), y: r1(map.core.y) });
          continue;
        }
        const pos = lanePoint(map.lanes[enemy.lane], enemy.prog);
        enemy.x = pos.x;
        enemy.y = pos.y;
        enemy.ang = pos.angle;
      }
    }

    function laneIndexFor(group, spawnIdx) {
      const count = map.lanes.length;
      if (group.lane === 'A' || group.lane === '0') return 0;
      if (group.lane === 'B' || group.lane === '1') return Math.min(1, count - 1);
      return spawnIdx % count;
    }

    function spawnDue() {
      let guard = 0;
      while (guard < 200) {
        let best = null;
        for (const grp of groups) {
          if (grp.spawned >= grp.count) continue;
          if (waveElapsed + EPS < grp.nextAt) continue;
          if (!best || grp.nextAt < best.nextAt) best = grp;
        }
        if (!best) break;
        guard += 1;
        const idx = laneIndexFor(best, best.spawned);
        createEnemy(best.enemy, idx, 0);
        best.spawned += 1;
        best.nextAt += best.gapMs;
      }
    }

    function pickTarget(nodeIndex, mode, range) {
      return selectTarget(enemies, nodeOf(nodeIndex), mode, range);
    }

    function fireTowers(dt) {
      const rangeK = rangeMult();
      const dmgK = dmgMult();
      const rateK = rateMult();
      for (const [node, tower] of towers) {
        if (tower.type === 'slow') continue;
        tower.cd -= dt;
        if (tower.cd > 0) continue;
        const def = TOWERS[tower.type];
        const st = towerStats(tower);
        const interval = (st.interval / rateK) * 1000; // ms
        const range = st.range * rangeK;
        let guard = 0;
        while (tower.cd <= 0 && guard < 12) {
          const target = pickTarget(node, tower.mode, range);
          if (!target) break;
          guard += 1;
          if (tower.type === 'laser') {
            applyDamage(target, st.damage * dmgK, 'laser', tower.owner);
            beams.push({
              id: nextFxId++,
              node,
              tg: target.id,
              tx: r1(target.x),
              ty: r1(target.y),
              life: 140,
              max: 140,
            });
            if (beams.length > 80) beams.splice(0, beams.length - 80);
          } else if (tower.type === 'cannon') {
            const from = nodeOf(node);
            const d = Math.hypot(target.x - from.x, target.y - from.y);
            const flySec = clamp(d / SHELL_SPEED, 0.1, 0.85);
            shells.push({
              id: nextFxId++,
              node,
              owner: tower.owner,
              x: from.x,
              y: from.y,
              x0: from.x,
              y0: from.y,
              tx: target.x,
              ty: target.y,
              t: 0,
              total: flySec,
              radius: st.splash,
              dmg: st.damage * dmgK,
            });
            if (shells.length > 40) shells.splice(0, shells.length - 40);
          }
          tower.cd += interval;
        }
        if (tower.cd < 0) tower.cd = 0;
      }
    }

    function updateShells(dt) {
      if (!shells.length) return;
      for (const sh of shells) {
        sh.t += dt;
        const k = clamp(sh.t / (sh.total * 1000), 0, 1);
        sh.x = sh.x0 + (sh.tx - sh.x0) * k;
        sh.y = sh.y0 + (sh.ty - sh.y0) * k;
      }
      const done = [];
      const flying = [];
      for (const sh of shells) {
        if (sh.t >= sh.total * 1000 - EPS) done.push(sh);
        else flying.push(sh);
      }
      shells = flying;
      for (const sh of done) {
        let hits = 0;
        for (const enemy of enemies) {
          if (enemy.dead) continue;
          if (Math.hypot(enemy.x - sh.tx, enemy.y - sh.ty) <= sh.radius + enemy.radius * 0.4) {
            applyDamage(enemy, sh.dmg, 'cannon', sh.owner);
            hits += 1;
          }
        }
        queue.push({
          type: 'explode',
          x: r1(sh.tx),
          y: r1(sh.ty),
          radius: sh.radius,
          hits,
          by: sh.owner === 0 || sh.owner === 1 ? sh.owner : null,
          node: sh.node,
        });
      }
    }

    function decayBeams(dt) {
      if (!beams.length) return;
      for (const b of beams) b.life -= dt;
      beams = beams.filter((b) => b.life > 0);
    }

    function cleanupDead() {
      if (enemies.some((e) => e.dead)) enemies = enemies.filter((e) => !e.dead);
    }

    function waveIsCleared() {
      if (!groups.length) return false;
      for (const grp of groups) {
        if (grp.spawned < grp.count) return false;
      }
      return enemies.length === 0;
    }

    function simulateWave(dt) {
      waveElapsed += dt;
      spawnDue();
      refreshSlowAuras();
      updateSlowDamage(dt);
      moveEnemies(dt);
      if (core <= 0) {
        cleanupDead();
        finish(false);
        return;
      }
      fireTowers(dt);
      updateShells(dt);
      decayBeams(dt);
      cleanupDead();
      if (core <= 0) {
        finish(false);
        return;
      }
      if (waveIsCleared()) onWaveCleared();
    }

    function onWaveCleared() {
      const cleared = wave;
      const base = 20 + 4 * cleared;
      const perfect = waveLeaked === 0;
      const bonus = base + (perfect ? 6 : 0);
      coins += bonus;
      stats.coinsEarned += bonus;
      if (perfect) stats.perfectWaves += 1;
      stats.wavesCleared = cleared;
      beams = [];
      shells = [];
      groups = [];
      queue.push({ type: 'wave-clear', wave: cleared, bonus, base, perfect, coins });
      if (cleared >= WAVES) {
        finish(true);
        return;
      }
      wave = cleared + 1;
      if (cleared % 2 === 0) {
        startReward(cleared / 2);
      } else {
        phase = 'prep';
        phaseMs = PREP_MS;
        ready = [false, false];
        queue.push({ type: 'prep-start', wave, prepMs: PREP_MS });
      }
    }

    /* ---------------- 团队强化（三选一） ---------------- */
    function startReward(round) {
      phase = 'reward';
      phaseMs = 0;
      const pool = UPGRADES.map((u) => u.id);
      const options = shuffle(pool).slice(0, 3);
      reward = { round, options, picks: [null, null], resolved: null, remainingMs: REWARD_MS, revealMs: 0 };
      queue.push({ type: 'reward-open', round, options: options.slice() });
    }

    function applyUpgrade(id, enhanced) {
      const def = UPGRADES_BY_ID[id];
      if (!def) return false;
      applyUpgradeToBuffs(buffs, id, enhanced);
      const inc = upgradeCoreDelta(id, enhanced);
      if (inc > 0) {
        coreMax += inc;
        core = Math.min(coreMax, core + inc);
      }
      return true;
    }

    function resolveReward() {
      if (!reward || reward.resolved) return;
      for (let slot = 0; slot < 2; slot += 1) {
        if (reward.picks[slot] == null) {
          const idx = pickIndex(reward.options.length);
          reward.picks[slot] = reward.options[idx];
          queue.push({ type: 'reward-pick', slot, choice: idx, id: reward.picks[slot], auto: true });
        }
      }
      const choices = [reward.picks[0], reward.picks[1]];
      const matched = choices[0] === choices[1];
      const applied = matched
        ? [{ id: choices[0], enhanced: true }]
        : [{ id: choices[0], enhanced: false }, { id: choices[1], enhanced: false }];
      for (const item of applied) applyUpgrade(item.id, item.enhanced);
      reward.resolved = { matched, choices, applied };
      reward.revealMs = REWARD_REVEAL_MS;
      reward.remainingMs = 0;
      upgradeLog.push({ round: reward.round, choices: choices.slice(), matched, applied: applied.map((a) => ({ ...a })) });
      queue.push({
        type: 'reward-resolved',
        round: reward.round,
        matched,
        choices: choices.slice(),
        applied: applied.map((a) => ({ ...a })),
      });
    }

    function endReward() {
      reward = null;
      phase = 'prep';
      phaseMs = PREP_MS;
      ready = [false, false];
      queue.push({ type: 'prep-start', wave, prepMs: PREP_MS });
    }

    /* ---------------- 航线会议（选图 / 难度） ---------------- */
    function resolveVote() {
      if (phase !== 'vote') return;
      const mapVotes = [votes[0] ? votes[0].map : null, votes[1] ? votes[1].map : null];
      let chosen = null;
      if (mapVotes[0] && mapVotes[1]) chosen = mapVotes[0] === mapVotes[1] ? mapVotes[0] : (rnd() < 0.5 ? mapVotes[0] : mapVotes[1]);
      else chosen = mapVotes[0] || mapVotes[1] || null;
      if (!chosen || !MAP_BY_ID[chosen]) chosen = ALL_MAPS[pickIndex(ALL_MAPS.length)].id;
      const bothHard = Boolean(votes[0] && votes[1] && votes[0].diff === 'hard' && votes[1].diff === 'hard');
      diff = bothHard ? 'hard' : 'normal';
      mapId = chosen;
      map = MAP_BY_ID[chosen];
      phase = 'prep';
      phaseMs = PREP_FIRST_MS;
      ready = [false, false];
      phaseMs = Math.max(0, phaseMs);
      queue.push({
        type: 'mission-start',
        mapId,
        diff,
        wave: 1,
        prepMs: PREP_FIRST_MS,
        votes: votes.map((v) => (v ? { map: v.map, diff: v.diff } : null)),
      });
    }

    /* ---------------- 波次开始 ---------------- */
    function startWave(opts) {
      if (!map) return;
      const early = Boolean(opts && opts.early);
      const earlyBonus = early ? clamp(Math.floor(Number(opts.earlyBonus) || 0), 0, 8) : 0;
      if (earlyBonus > 0) {
        coins += earlyBonus;
        stats.coinsEarned += earlyBonus;
        stats.earlyCoins += earlyBonus;
      }
      const def = WAVE_DEFS[clamp(wave, 1, WAVES) - 1];
      phase = 'wave';
      phaseMs = 0;
      waveElapsed = 0;
      waveLeaked = 0;
      beams = [];
      shells = [];
      groups = def.groups.map((grp) => ({
        enemy: grp.enemy,
        count: grp.count,
        lane: grp.lane,
        gapMs: Math.max(120, grp.gapMs),
        spawned: 0,
        nextAt: Math.max(0, grp.delayMs),
      }));
      ready = [false, false];
      queue.push({
        type: 'wave-start',
        wave,
        name: def.name,
        boss: def.groups.some((grp) => Boolean(ENEMIES[grp.enemy].boss)),
        earlyBonus,
      });
    }

    /* ---------------- 结束与结算 ---------------- */
    function finish(won) {
      if (overResult) return;
      phase = 'over';
      phaseMs = 0;
      overT = 0;
      beams = [];
      shells = [];
      groups = [];
      const safeDiff = DIFFICULTY[diff] || DIFFICULTY.normal;
      const players = [0, 1].map((slot) => ({
        slot,
        name: playerNames[slot],
        damage: Math.round(playerStats[slot].damage),
        kills: playerStats[slot].kills,
        built: playerStats[slot].built,
        upgrades: playerStats[slot].upgrades,
        sells: playerStats[slot].sells,
        skills: { ...playerStats[slot].skills },
        coinsSpent: playerStats[slot].coinsSpent,
      }));
      let mvpSlot = -1;
      if (players[0].damage !== players[1].damage) {
        mvpSlot = players[0].damage > players[1].damage ? 0 : 1;
      } else {
        const activity = (p) => p.built * 2 + p.upgrades * 2 + p.kills + p.skills.orbital + p.skills.freeze + p.skills.repair + p.sells;
        if (activity(players[0]) !== activity(players[1])) mvpSlot = activity(players[0]) > activity(players[1]) ? 0 : 1;
      }
      const totalDamage = players[0].damage + players[1].damage;
      const coreNow = Math.max(0, Math.round(core));
      const mapName = map ? map.name : '星港';
      const cleared = stats.wavesCleared;
      const title = won ? '星港守住了' : '星港失守';
      const summary = won
        ? `${mapName} · ${WAVES} 波全数击退 · 核心 ${coreNow}/${coreMax}`
        : `${mapName} · 止步第 ${wave} 波 · 核心 ${coreNow}/${coreMax}`;
      const mvpText = mvpSlot >= 0
        ? `MVP ${playerNames[mvpSlot]} · 伤害占 ${totalDamage > 0 ? Math.round((players[mvpSlot].damage / totalDamage) * 100) : 0}%`
        : '两位指挥官并肩到底';
      const notes = [
        `${safeDiff.name} · ${mapName}`,
        `击退 ${cleared}/${WAVES} 波`,
        `击毁 ${stats.kills} 艘 · 漏过 ${stats.leaks} 艘`,
        `核心 ${coreNow}/${coreMax} · 星币结余 ${coins}`,
        mvpText,
        `双核超频 ${stats.overdrives} 次 · 技能 ${stats.skillUses} 次`,
      ];
      overResult = {
        winner: null,
        reason: won ? 'victory' : 'defeat',
        stats: {
          coop: true,
          failed: !won,
          title,
          summary,
          notes,
          victory: won,
          wavesCleared: cleared,
          reachedWave: wave,
          mapId,
          mapName,
          difficulty: safeDiff.id,
          difficultyName: safeDiff.name,
          core: coreNow,
          coreMax,
          coins,
          kills: stats.kills,
          leaks: stats.leaks,
          overdrives: stats.overdrives,
          skillUses: stats.skillUses,
          elapsedMs: Math.round(elapsedMs),
          earlyCoins: stats.earlyCoins,
          perfectWaves: stats.perfectWaves,
          mvpSlot,
          players,
          upgrades: upgradeLog.map((u) => ({
            round: u.round,
            choices: u.choices.slice(),
            matched: u.matched,
            applied: u.applied.map((a) => ({ ...a })),
          })),
        },
      };
      queue.push({
        type: won ? 'victory' : 'defeat',
        wave,
        wavesCleared: cleared,
        core: coreNow,
        elapsedMs: Math.round(elapsedMs),
      });
    }

    /* ---------------- 输入处理 ---------------- */
    function handleVote(slot, payload) {
      const mapOpt = payload.map;
      const diffOpt = payload.diff;
      if (typeof mapOpt !== 'string' || !MAP_BY_ID[mapOpt]) return;
      if (diffOpt !== 'normal' && diffOpt !== 'hard') return;
      const prev = votes[slot];
      if (prev && prev.map === mapOpt && prev.diff === diffOpt) return;
      votes[slot] = { map: mapOpt, diff: diffOpt };
      queue.push({ type: 'vote', slot, map: mapOpt, diff: diffOpt });
      if (votes[0] && votes[1]) resolveVote();
    }

    function handleReady(slot) {
      if (phase !== 'prep' || ready[slot] || !map) return;
      ready[slot] = true;
      queue.push({ type: 'ready', slot });
      if (ready[0] && ready[1]) {
        const earlyBonus = Math.min(8, Math.floor(Math.max(0, phaseMs) / 2000));
        startWave({ early: true, earlyBonus });
      }
    }

    function handleBuild(slot, payload) {
      if (phase !== 'prep' && phase !== 'wave') return;
      if (!map) return;
      if (elapsedMs - lastOpAt[slot] < ACTION_THROTTLE_MS - EPS) return;
      const node = payload.node;
      const type = payload.tower;
      if (!isNodeIndex(node) || typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(TOWERS, type)) return;
      const def = TOWERS[type];
      if (towers.has(node)) return;
      if (coins < def.cost) return;
      if (deploy[slot].charges < 1) return;
      lastOpAt[slot] = elapsedMs;
      coins -= def.cost;
      stats.coinsSpent += def.cost;
      playerStats[slot].coinsSpent += def.cost;
      playerStats[slot].built += 1;
      deploy[slot].charges -= 1;
      if (deploy[slot].charges >= deployMaxNow()) deploy[slot].ms = 0;
      towers.set(node, { type, level: 1, owner: slot, mode: 'first', cd: 0, auraCd: 0, invested: def.cost });
      registerAction(slot, 'build');
      queue.push({ type: 'build', node, tower: type, level: 1, by: slot, cost: def.cost, coins });
    }

    function handleUpgrade(slot, payload) {
      if (phase !== 'prep' && phase !== 'wave') return;
      if (!map) return;
      if (elapsedMs - lastOpAt[slot] < ACTION_THROTTLE_MS - EPS) return;
      const node = payload.node;
      if (!isNodeIndex(node)) return;
      const tower = towers.get(node);
      if (!tower) return;
      const def = TOWERS[tower.type];
      if (tower.level >= MAX_TOWER_LEVEL) return;
      const cost = def.upgradeCosts[tower.level - 1];
      if (!Number.isFinite(cost) || coins < cost) return;
      lastOpAt[slot] = elapsedMs;
      coins -= cost;
      stats.coinsSpent += cost;
      playerStats[slot].coinsSpent += cost;
      playerStats[slot].upgrades += 1;
      tower.level += 1;
      tower.invested += cost;
      // 新等级射速更快时，不让正在冷却的塔“吃亏”。
      if (tower.type !== 'slow') {
        const st = towerStats(tower);
        const maxCd = (st.interval / rateMult()) * 1000;
        if (tower.cd > maxCd) tower.cd = maxCd;
      }
      registerAction(slot, 'upgrade');
      queue.push({ type: 'upgrade', node, tower: tower.type, level: tower.level, by: slot, cost, coins });
    }

    function handleSell(slot, payload) {
      if (phase !== 'prep' && phase !== 'wave') return;
      if (!map) return;
      if (elapsedMs - lastOpAt[slot] < ACTION_THROTTLE_MS - EPS) return;
      const node = payload.node;
      if (!isNodeIndex(node)) return;
      const tower = towers.get(node);
      if (!tower) return;
      lastOpAt[slot] = elapsedMs;
      const refund = Math.floor(tower.invested * SELL_RATIO);
      towers.delete(node);
      coins += refund;
      playerStats[slot].sells += 1;
      registerAction(slot, 'sell');
      queue.push({ type: 'sell', node, tower: tower.type, refund, by: slot, coins });
    }

    function handleTactic(slot, payload) {
      if (phase !== 'prep' && phase !== 'wave') return;
      if (!map) return;
      if (elapsedMs - lastOpAt[slot] < 30 - EPS) return;
      const node = payload.node;
      const mode = payload.mode;
      if (!isNodeIndex(node)) return;
      if (mode !== 'first' && mode !== 'strong' && mode !== 'weak') return;
      const tower = towers.get(node);
      if (!tower || tower.type === 'slow') return;
      if (tower.mode === mode) return;
      lastOpAt[slot] = elapsedMs;
      tower.mode = mode;
      queue.push({ type: 'tactic', node, mode, by: slot });
    }

    function handleSkill(slot, payload) {
      if (phase !== 'prep' && phase !== 'wave') return;
      if (!map) return;
      const skill = payload.skill;
      if (skill !== 'orbital' && skill !== 'freeze' && skill !== 'repair') return;
      const st = skills[slot][skill];
      if (st.cd > 0) return;
      const def = SKILL_DEFS[skill];
      const setCd = () => {
        st.max = Math.round(def.cdMs * skillCdMult());
        st.cd = st.max;
      };
      if (skill === 'orbital') {
        const x = payload.x;
        const y = payload.y;
        if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return;
        if (x < 0 || y < 0 || x > map.width || y > map.height) return;
        const radius = ORBITAL_RADIUS;
        const amount = ORBITAL_DMG * dmgMult();
        let hits = 0;
        let kills = 0;
        for (const enemy of enemies.slice()) {
          if (enemy.dead) continue;
          if (Math.hypot(enemy.x - x, enemy.y - y) > radius + enemy.radius * 0.4) continue;
          const wasDead = enemy.dead;
          applyDamage(enemy, amount, 'orbital', slot);
          hits += 1;
          if (!wasDead && enemy.dead) kills += 1;
        }
        setCd();
        playerStats[slot].skills.orbital += 1;
        stats.skillUses += 1;
        registerAction(slot, 'skill');
        queue.push({ type: 'orbital', x: r1(x), y: r1(y), radius, by: slot, hits, kills });
        return;
      }
      if (skill === 'freeze') {
        const alive = liveEnemies();
        if (!alive.length) return;
        for (const enemy of alive) {
          const ms = ENEMIES[enemy.type].boss ? FREEZE_BOSS_MS : FREEZE_MS;
          if (ms > enemy.frozenMs) enemy.frozenMs = ms;
        }
        setCd();
        playerStats[slot].skills.freeze += 1;
        stats.skillUses += 1;
        registerAction(slot, 'skill');
        queue.push({ type: 'freeze', by: slot, ms: FREEZE_MS, bossMs: FREEZE_BOSS_MS, count: alive.length });
        return;
      }
      // repair
      if (core >= coreMax) return;
      const heal = Math.min(REPAIR_AMOUNT, coreMax - core);
      if (heal <= 0) return;
      core += heal;
      setCd();
      playerStats[slot].skills.repair += 1;
      stats.skillUses += 1;
      registerAction(slot, 'skill');
      queue.push({ type: 'repair', by: slot, heal, core });
    }

    function handleRewardPick(slot, payload) {
      if (phase !== 'reward' || !reward || reward.resolved) return;
      const choice = payload.choice;
      if (typeof choice !== 'number' || !Number.isInteger(choice) || choice < 0 || choice >= reward.options.length) return;
      if (reward.picks[slot] != null) return;
      reward.picks[slot] = reward.options[choice];
      playerStats[slot].rewardPicks += 1;
      queue.push({ type: 'reward-pick', slot, choice, id: reward.picks[slot] });
      if (reward.picks[0] != null && reward.picks[1] != null) resolveReward();
    }

    function handlePing(slot, payload) {
      if (!map) return;
      if (elapsedMs - lastPingAt[slot] < PING_THROTTLE_MS - EPS) return;
      const node = payload.node;
      if (!isNodeIndex(node)) return;
      lastPingAt[slot] = elapsedMs;
      queue.push({ type: 'ping', by: slot, node });
    }

    function input(slot, payload) {
      if (slot !== 0 && slot !== 1) return;
      if (overResult) return;
      if (!isPlainObject(payload)) return;
      const type = payload.type;
      if (typeof type !== 'string') return;
      switch (type) {
        case 'vote':
          if (phase === 'vote') handleVote(slot, payload);
          break;
        case 'ready':
          handleReady(slot);
          break;
        case 'build':
          handleBuild(slot, payload);
          break;
        case 'upgrade':
          handleUpgrade(slot, payload);
          break;
        case 'sell':
          handleSell(slot, payload);
          break;
        case 'tactic':
          handleTactic(slot, payload);
          break;
        case 'skill':
          handleSkill(slot, payload);
          break;
        case 'reward':
          handleRewardPick(slot, payload);
          break;
        case 'ping':
          handlePing(slot, payload);
          break;
        default:
          break;
      }
    }

    /* ---------------- tick ---------------- */
    function tick(dtMs) {
      if (overResult) return;
      const raw = Number(dtMs);
      if (!Number.isFinite(raw) || raw <= 0) return;
      const dt = Math.min(raw, 2000) * SPEED;
      elapsedMs += dt;
      updateDeploy(dt);
      updateCooldowns(dt);
      if (phase === 'vote') {
        phaseMs -= dt;
        if (phaseMs <= 0) {
          phaseMs = 0;
          resolveVote();
        }
        return;
      }
      if (phase === 'prep') {
        phaseMs -= dt;
        if (phaseMs <= 0) {
          phaseMs = 0;
          startWave({ early: false, earlyBonus: 0 });
        }
        return;
      }
      if (phase === 'reward') {
        if (reward && !reward.resolved) {
          reward.remainingMs -= dt;
          if (reward.remainingMs <= 0) {
            reward.remainingMs = 0;
            resolveReward();
          }
        } else if (reward && reward.resolved) {
          reward.revealMs -= dt;
          if (reward.revealMs <= 0) endReward();
        }
        return;
      }
      if (phase === 'wave') simulateWave(dt);
    }

    /* ---------------- 快照 ---------------- */
    function voteSnapshot() {
      return {
        remainingMs: Math.max(0, Math.round(phaseMs)),
        maps: ALL_MAPS.map((m) => ({ id: m.id, name: m.name, en: m.en, tagline: m.tagline, desc: m.desc, accent: m.accent, accent2: m.accent2 })),
        diffs: ['normal', 'hard'].map((id) => ({ id, name: DIFFICULTY[id].name, en: DIFFICULTY[id].en, desc: DIFFICULTY[id].desc })),
        votes: [votes[0] ? { map: votes[0].map, diff: votes[0].diff } : null, votes[1] ? { map: votes[1].map, diff: votes[1].diff } : null],
      };
    }

    function rewardSnapshot() {
      if (!reward) return null;
      const resolved = reward.resolved
        ? {
          matched: reward.resolved.matched,
          choices: reward.resolved.choices.slice(),
          cards: reward.resolved.applied.map((a) => optionInfo(a.id, a.enhanced)).filter(Boolean),
        }
        : null;
      return {
        round: reward.round,
        remainingMs: reward.resolved ? 0 : Math.max(0, Math.round(reward.remainingMs)),
        revealMs: Math.max(0, Math.round(reward.revealMs)),
        options: reward.options.map((id) => optionInfo(id)).filter(Boolean),
        picks: [reward.picks[0], reward.picks[1]],
        resolved,
      };
    }

    function publicSnapshot() {
      return {
        phase,
        elapsedMs: Math.round(elapsedMs),
        wave,
        totalWaves: WAVES,
        mapId,
        diff,
        core: Math.round(core * 10) / 10,
        coreMax,
        coins,
        phaseMs: Math.max(0, Math.round(phaseMs)),
        ready: [ready[0], ready[1]],
        vote: phase === 'vote' ? voteSnapshot() : null,
        reward: reward ? rewardSnapshot() : null,
        wavePreview: previewFor(wave),
        waveElapsed: Math.round(waveElapsed),
        waveLeaked,
        enemies: enemies.map((e) => ({
          id: e.id,
          t: e.type,
          x: r1(e.x),
          y: r1(e.y),
          hp: r1(e.hp),
          shp: r1(e.shp),
          mhp: r1(e.maxHp),
          mshp: r1(e.maxShp),
          lane: e.lane,
          prog: Math.round(e.prog * 1000) / 1000,
          sl: Math.round(e.slow * 100) / 100,
          fz: e.frozenMs > 0 ? 1 : 0,
          ph: e.phase,
          en: e.enraged ? 1 : 0,
        })),
        towers: Array.from(towers, ([node, t]) => ({
          node,
          type: t.type,
          level: t.level,
          by: t.owner,
          mode: t.mode,
          invested: t.invested,
        })).sort((a, b) => a.node - b.node),
        beams: beams.map((b) => ({ id: b.id, n: b.node, tg: b.tg, tx: r1(b.tx), ty: r1(b.ty), life: Math.max(0, Math.round(b.life)) })),
        shells: shells.map((s) => ({
          id: s.id,
          n: s.node,
          by: s.owner,
          x: r1(s.x),
          y: r1(s.y),
          tx: r1(s.tx),
          ty: r1(s.ty),
          rad: s.radius,
          life: Math.max(0, Math.round(s.total * 1000 - s.t)),
        })),
        skills: [0, 1].map((slot) => ({
          orbital: { cd: Math.max(0, Math.round(skills[slot].orbital.cd)), max: Math.round(skills[slot].orbital.max) },
          freeze: { cd: Math.max(0, Math.round(skills[slot].freeze.cd)), max: Math.round(skills[slot].freeze.max) },
          repair: { cd: Math.max(0, Math.round(skills[slot].repair.cd)), max: Math.round(skills[slot].repair.max) },
        })),
        deploy: [0, 1].map((slot) => ({ c: deploy[slot].charges, ms: deployNextMs(slot) })),
        deployMax: deployMaxNow(),
        deployMs: Math.round(deployRechargeMs()),
        resonance: Math.round(resonance),
        overdrive: overT > 0 ? { left: Math.max(0, Math.round(overT)), total: OVERDRIVE_MS } : null,
        buffs: {
          dmg: r3(buffs.dmg),
          rate: r3(buffs.rate),
          range: r3(buffs.range),
          econ: r3(buffs.econ),
          skillCdr: r3(buffs.skillCdr),
          slow: r3(buffs.slow),
          vuln: r3(buffs.vuln),
          deployMax: buffs.deployMax,
          deployRate: r3(buffs.deployRate),
        },
        upgradeLog: upgradeLog.map((u) => ({
          round: u.round,
          choices: u.choices.slice(),
          matched: u.matched,
          applied: u.applied.map((a) => ({ ...a })),
        })),
        kills: stats.kills,
        leaks: stats.leaks,
        wavesCleared: stats.wavesCleared,
      };
    }

    /* ---------------- 实例 ---------------- */
    return {
      input,
      tick,
      snapshot: publicSnapshot,
      events() {
        if (!queue.length) return [];
        return queue.splice(0, queue.length);
      },
      result() {
        return overResult;
      },
    };
  },
};
