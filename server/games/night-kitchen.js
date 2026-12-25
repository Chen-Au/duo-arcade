// 深夜食堂 NIGHT KITCHEN — 权威服务端插件（双人合作 · 料理时间管理 · 三个晚市）
//
// 玩法概览：
//   · 共享订单队列（默认最多 4 张，爆单可临时到 6 张）。每张订单是「顾客 + 菜谱 + 耐心 + 小费」。
//   · 菜谱是多步流程：切配 → 下锅/起锅（火候窗口）→ 装盘 / 调味 / 合勺 → 出餐。
//   · 拿手分工：P1（slot 0）拿手 切配 / 装盘；P2（slot 1）拿手 下锅·起锅 / 出餐。
//       跨界做切配/装盘/出餐 ×2 耗时；跨界碰锅（下锅或起锅）丢「完美火候」。
//       调味（season）与合勺（duo）任何人都能做；合勺必须两人在窗口内先、后各按一次。
//   · 连击：连续出餐 +1，小费档位 0–2 连 ×1.0、3–5 连 ×1.25、6–9 连 ×1.5、10+ 连 ×2.0。
//       完美出餐 = 完美火候 + 全程没有跨界（烧焦/上错/超时/口碑归零都会断连击并扣口碑）。
//   · 后厨事件（每晚按随机时间表触发）：爆单 rush / 催单 urge / 停电 blackout 7s / 神秘食客 critic。
//   · 每晚达到目标营业额 → 进入收工升级（两位玩家各选 1 张升级卡，都生效）→ 下一晚；
//       三晚全通按口碑与总营业额评 1–3 星；未达目标或口碑归零则提前打烊（失败也有合作结算）。
//   · 计时完全使用 tick(dtMs) 累计；随机只来自 ctx.rng；核心逻辑不读 wall clock、不用定时器。
//   · 输入只信 payload 的 orderId / action / opt / id，全部校验；坏数据安全忽略。
//
// 合作结算格式（App 结算层直接读取）：
//   { winner: null, reason: 'cleared' | 'goal' | 'reputation',
//     stats: { coop: true, failed?: true, title, summary, notes: string[], ... } }

export const ID = 'night-kitchen';
export const TITLE = '深夜食堂';

export const TICK_RATE = 20;
export const CROSS_SLOW = 2; // 跨界做切配/装盘/出餐的耗时倍数
export const MAX_REP = 5;
export const MAX_ACTIVE = 4; // 正常订单队列上限
export const RUSH_CAP = 6; // 爆单/神秘食客时允许的临时上限
export const SERVE_CAP = 2; // 出餐口同时可进行的出餐数
export const BASE_COOK_CAP = 2; // 默认炉眼数
export const LAST_CALL_MS = 9000; // 打烊前停止接单
export const INTERMISSION_MS = 14000; // 收工升级最长时间
export const INTERMISSION_READY_MS = 1600; // 两人都选完后的开市倒计时
export const FIRST_ORDER_AT_MS = 300; // 每晚第一张订单
export const SECOND_ORDER_GAP_MS = 1500; // 第二张订单紧随其后
export const BLACKOUT_MS = 7000; // 停电时长
export const HOT_WOK_PERFECT_BONUS_MS = 300; // 旺火每级延长的完美窗口
export const THREE_STAR_RATIO = 1.25; // 总营业额 ≥ 目标总和 ×1.25 → 第三颗星
export const DUO_WINDOW_MS = 3000; // 合勺窗口
export const EVENT_JITTER_MS = 1200;
export const EPS = 1e-6;

export const STAR_TITLES = Object.freeze(['', '一星主厨', '两星主厨', '三星主厨']);

// 拿手角色：0 = P1 砧板师傅，1 = P2 掌勺师傅，-1 = 两人都能做（调味/合勺）
// 特殊规则：炉火只认掌勺（cook 只能由 slot 1 下锅/起锅）；切配/装盘/出餐可跨界帮忙（×2 耗时）。
export const PRIMARY = Object.freeze({ chop: 0, plate: 0, cook: 1, serve: 1, season: -1, duo: -1 });
export const ROLES = Object.freeze([
  { name: '砧板师傅', en: 'PREP CHEF', fast: ['chop', 'plate'] },
  { name: '掌勺师傅', en: 'WOK CHEF', fast: ['cook', 'serve'] },
]);

export const SEASON_OPTIONS = Object.freeze(['原味', '加辣', '免葱']);
export const EVENT_LABELS = Object.freeze({
  rush: '爆单！',
  urge: '催单！',
  blackout: '停电了！',
  critic: '神秘食客驾到！',
  'blackout-end': '来电了！',
});

// 三位晚市。目标营业额、时长、菜谱池、事件时间表、出单节奏、耐心系数都在这里。
export const NIGHTS = Object.freeze([
  Object.freeze({
    night: 1,
    name: '暖场宵夜',
    en: 'EARLY NIGHT',
    blurb: '街坊刚下班，先热热锅。',
    ms: 90_000,
    goal: 450,
    baseRecipes: Object.freeze(['gyoza', 'miso', 'omurice']),
    eventCount: 2,
    fracs: Object.freeze([0.3, 0.64]),
    allowedEvents: Object.freeze(['rush', 'urge', 'critic']),
    spawnMin: 4300,
    spawnMax: 5500,
    patienceMul: 1.0,
  }),
  Object.freeze({
    night: 2,
    name: '深夜高峰',
    en: 'MIDNIGHT RUSH',
    blurb: '夜越深，饿的人越多。',
    ms: 100_000,
    goal: 820,
    baseRecipes: Object.freeze(['gyoza', 'miso', 'omurice', 'ramen', 'fried-rice']),
    eventCount: 3,
    fracs: Object.freeze([0.24, 0.5, 0.74]),
    allowedEvents: Object.freeze(['rush', 'urge', 'blackout', 'critic']),
    spawnMin: 3700,
    spawnMax: 4700,
    patienceMul: 0.94,
  }),
  Object.freeze({
    night: 3,
    name: '霓虹打烊前',
    en: 'LAST CALL',
    blurb: '打烊前的最后一波客人。',
    ms: 115_000,
    goal: 1250,
    baseRecipes: Object.freeze(['gyoza', 'miso', 'omurice', 'ramen', 'fried-rice', 'oden']),
    eventCount: 3,
    fracs: Object.freeze([0.2, 0.46, 0.71]),
    allowedEvents: Object.freeze(['rush', 'urge', 'blackout', 'critic']),
    spawnMin: 3100,
    spawnMax: 4000,
    patienceMul: 0.88,
  }),
]);

// 菜谱：每道菜 3–4 步，不同时长、不同火候窗口；部分有调味 / 合勺。
//   chop/plate/serve: dur 毫秒；cook: cookMs（完美窗口起点）/perfectMs（窗口长度）/burnMs（烧焦时刻）；
//   season: opts（口味列表）；duo: windowMs（两人合勺窗口）。
export const RECIPES = Object.freeze({
  gyoza: Object.freeze({
    id: 'gyoza',
    name: '煎饺',
    icon: '🥟',
    price: 24,
    tip: 8,
    patienceMs: 30_000,
    blurb: '脆底要趁热，火候窗口偏窄。',
    steps: Object.freeze([
      Object.freeze({ a: 'chop', dur: 1400 }),
      Object.freeze({ a: 'cook', cookMs: 2000, perfectMs: 600, burnMs: 3800 }),
      Object.freeze({ a: 'plate', dur: 800 }),
      Object.freeze({ a: 'serve', dur: 550 }),
    ]),
  }),
  miso: Object.freeze({
    id: 'miso',
    name: '味噌汤',
    icon: '🍜',
    price: 16,
    tip: 6,
    patienceMs: 27_000,
    blurb: '快汤，不用装盘。',
    steps: Object.freeze([
      Object.freeze({ a: 'chop', dur: 900 }),
      Object.freeze({ a: 'cook', cookMs: 1600, perfectMs: 700, burnMs: 3400 }),
      Object.freeze({ a: 'serve', dur: 550 }),
    ]),
  }),
  omurice: Object.freeze({
    id: 'omurice',
    name: '蛋包饭',
    icon: '🍳',
    price: 30,
    tip: 10,
    patienceMs: 33_000,
    blurb: '先炒后包，装盘要稳。',
    steps: Object.freeze([
      Object.freeze({ a: 'chop', dur: 1400 }),
      Object.freeze({ a: 'cook', cookMs: 2500, perfectMs: 800, burnMs: 4500 }),
      Object.freeze({ a: 'plate', dur: 1100 }),
      Object.freeze({ a: 'serve', dur: 600 }),
    ]),
  }),
  ramen: Object.freeze({
    id: 'ramen',
    name: '深夜拉面',
    icon: '🍥',
    price: 36,
    tip: 12,
    patienceMs: 35_000,
    blurb: '煮面最久，但很值钱。',
    steps: Object.freeze([
      Object.freeze({ a: 'chop', dur: 1200 }),
      Object.freeze({ a: 'cook', cookMs: 2900, perfectMs: 800, burnMs: 5000 }),
      Object.freeze({ a: 'plate', dur: 1000 }),
      Object.freeze({ a: 'serve', dur: 600 }),
    ]),
  }),
  'fried-rice': Object.freeze({
    id: 'fried-rice',
    name: '镬气炒饭',
    icon: '🍚',
    price: 32,
    tip: 10,
    patienceMs: 32_000,
    blurb: '要调味：看清客人要的口味，上错会掉口碑。',
    steps: Object.freeze([
      Object.freeze({ a: 'chop', dur: 1300 }),
      Object.freeze({ a: 'cook', cookMs: 2200, perfectMs: 550, burnMs: 3900 }),
      Object.freeze({ a: 'season', opts: SEASON_OPTIONS }),
      Object.freeze({ a: 'serve', dur: 550 }),
    ]),
  }),
  oden: Object.freeze({
    id: 'oden',
    name: '关东煮',
    icon: '🍢',
    price: 42,
    tip: 14,
    patienceMs: 36_000,
    blurb: '慢煮入味，不用切配。',
    steps: Object.freeze([
      Object.freeze({ a: 'cook', cookMs: 2600, perfectMs: 900, burnMs: 4600 }),
      Object.freeze({ a: 'plate', dur: 900 }),
      Object.freeze({ a: 'serve', dur: 600 }),
    ]),
  }),
  special: Object.freeze({
    id: 'special',
    name: '星夜关东煮',
    icon: '✨',
    price: 58,
    tip: 22,
    patienceMs: 38_000,
    blurb: '今日限定：必须两人「合勺」才能出餐。',
    steps: Object.freeze([
      Object.freeze({ a: 'chop', dur: 1000 }),
      Object.freeze({ a: 'cook', cookMs: 2800, perfectMs: 800, burnMs: 4800 }),
      Object.freeze({ a: 'duo', windowMs: DUO_WINDOW_MS }),
      Object.freeze({ a: 'serve', dur: 600 }),
    ]),
    special: true,
  }),
});

export const UPGRADES = Object.freeze({
  fastHands: Object.freeze({ name: '快刀', icon: '🔪', desc: '切配、装盘时间 −15%（每级）', maxLevel: 2 }),
  hotWok: Object.freeze({
    name: '旺火',
    icon: '🔥',
    desc: '完美火候窗口 +0.3 秒，出餐时间 −15%（每级）',
    maxLevel: 2,
  }),
  extraBurner: Object.freeze({ name: '加一口灶', icon: '🍳', desc: '炉灶同时可多放 1 口锅', maxLevel: 1 }),
  luckyCat: Object.freeze({ name: '招财猫', icon: '🐱', desc: '小费 +25%（每级）', maxLevel: 2 }),
  tea: Object.freeze({ name: '醒神茶', icon: '🍵', desc: '顾客耐心 +15%（每级）', maxLevel: 2 }),
  bigPortion: Object.freeze({ name: '大份招牌', icon: '🍱', desc: '每道菜售价 +15%（每级）', maxLevel: 2 }),
  special: Object.freeze({
    name: '今日限定',
    icon: '✨',
    desc: '之后每晚追加限定菜「星夜关东煮」；必须两人合勺',
    maxLevel: 1,
  }),
});
export const UPGRADE_IDS = Object.freeze(Object.keys(UPGRADES));

export const CUSTOMERS = Object.freeze([
  Object.freeze({ n: '夜班护士', i: '🩺' }),
  Object.freeze({ n: '出租车司机', i: '🚕' }),
  Object.freeze({ n: '加班程序员', i: '💻' }),
  Object.freeze({ n: '霓虹猫', i: '🐱' }),
  Object.freeze({ n: '团子店员', i: '🍡' }),
  Object.freeze({ n: '失眠诗人', i: '📜' }),
  Object.freeze({ n: '代驾小哥', i: '🛵' }),
  Object.freeze({ n: '网吧老板', i: '🕹️' }),
  Object.freeze({ n: '晚归学生', i: '🎒' }),
  Object.freeze({ n: '电台主播', i: '🎙️' }),
  Object.freeze({ n: '猫店长', i: '🐈' }),
  Object.freeze({ n: '修表匠', i: '⌚' }),
]);
export const CRITIC = Object.freeze({ n: '神秘食客', i: '🕵️' });

export const TOTAL_GOAL = NIGHTS.reduce((sum, n) => sum + n.goal, 0);

/* ============================== 小工具 ============================== */

function isPlainObject(v) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampInt(v, lo, hi) {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

function fmtYuan(n) {
  return `¥${Math.round(n)}`;
}

function makeRng(rawRng) {
  const fn = typeof rawRng === 'function' ? rawRng : Math.random;
  return function rnd() {
    let v;
    try {
      v = Number(fn());
    } catch {
      return 0.5;
    }
    if (!Number.isFinite(v)) return 0.5;
    if (v <= 0) return 0;
    if (v >= 1) return 0.999999;
    return v;
  };
}

function pickIndex(rnd, n) {
  if (!Number.isInteger(n) || n <= 0) return 0;
  return Math.min(n - 1, Math.max(0, Math.floor(rnd() * n)));
}

// 连击小费倍率（以「出餐前」的连击数为准）
export function comboMult(combo) {
  if (!Number.isFinite(combo) || combo < 3) return 1;
  if (combo < 6) return 1.25;
  if (combo < 10) return 1.5;
  return 2;
}

export function recipesForNight(night, specialUnlocked) {
  const def = NIGHTS[clampInt(night, 1, NIGHTS.length) - 1];
  const list = def.baseRecipes.slice();
  if (specialUnlocked && night >= 2) list.push('special');
  return list;
}

// 事件时间表：带抖动、不连续重复、停电/神秘食客每晚各最多一次。
// 纯函数（可单测）；返回 [{ at, kind }]，按时间升序。
export function buildEventSchedule(nightNumber, rng = Math.random) {
  const def = NIGHTS[clampInt(nightNumber, 1, NIGHTS.length) - 1];
  const rnd = makeRng(rng);
  const count = def.eventCount;
  const out = [];
  const usedSpecial = new Set();
  let last = null;
  for (let i = 0; i < count; i += 1) {
    let cand = def.allowedEvents.filter(
      (k) => k !== last && !((k === 'blackout' || k === 'critic') && usedSpecial.has(k)),
    );
    if (!cand.length) cand = def.allowedEvents.filter((k) => k !== last);
    if (!cand.length) cand = def.allowedEvents.slice();
    const kind = cand[pickIndex(rnd, cand.length)];
    if (kind === 'blackout' || kind === 'critic') usedSpecial.add(kind);
    last = kind;
    const frac = def.fracs[Math.min(i, def.fracs.length - 1)];
    const jitter = (rnd() * 2 - 1) * EVENT_JITTER_MS;
    let at = def.ms * frac + jitter;
    at = clamp(at, 4000, def.ms - LAST_CALL_MS - 2500);
    out.push({ at: Math.round(at), kind });
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

function sanitizeSchedule(list, def) {
  if (!Array.isArray(list)) return null;  const valid = new Set(['rush', 'urge', 'blackout', 'critic']);
  const out = [];
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    const kind = item.kind;
    if (typeof kind !== 'string' || !valid.has(kind)) continue;
    const at = Number(item.at);
    if (!Number.isFinite(at)) continue;
    out.push({ kind, at: clampInt(at, 1000, def.ms - LAST_CALL_MS - 500) });
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

/* ============================== 工厂（插件 create 与单测共用） ============================== */

export function createKitchen(ctx, options = {}) {
  const c = isPlainObject(ctx) ? ctx : {};
  const opts = isPlainObject(options) ? options : {};
  const rnd = makeRng(c.rng);
  const overrideSchedules = isPlainObject(opts.schedules) ? opts.schedules : null;
  // 仅供单测/模拟使用的可选钩子（插件默认入口不会传入，平台不会下发）：
  //   recipeId     —— 所有新订单固定为某道菜（用于精确测试火候/调味/合勺等分支）
  //   startUpgrades —— 开局把某些厨具升到指定等级（用于精确测试升级数值）
  const forcedRecipe = typeof opts.recipeId === 'string' && RECIPES[opts.recipeId] ? opts.recipeId : null;

  /* ------------------------------ 权威状态 ------------------------------ */
  let phase = 'playing'; // 'playing' | 'intermission' | 'over'
  let night = 1;
  let nightMs = NIGHTS[0].ms;
  let nightGoal = NIGHTS[0].goal;
  let nightElapsedMs = 0;
  let nightRevenue = 0;
  let nightServed = 0;
  let nightPerfect = 0;

  let totalRevenue = 0;
  let totalTips = 0;
  let reputation = MAX_REP;
  let combo = 0;
  let maxCombo = 0;
  let served = 0;
  let perfectServed = 0;
  let expired = 0;
  let burnt = 0;
  let wrong = 0;
  let playedMs = 0;

  let orders = [];
  let nextOrderId = 1;
  let lastSpawnRecipeId = null;
  let scheduledSpawns = 0;
  let nextSpawnAt = FIRST_ORDER_AT_MS;
  let eventSchedule = [];
  let nextEventIdx = 0;
  let blackoutMs = 0;

  const upgrades = {};
  for (const id of UPGRADE_IDS) upgrades[id] = 0;
  if (isPlainObject(opts.startUpgrades)) {
    for (const id of UPGRADE_IDS) {
      const lv = Number(opts.startUpgrades[id]);
      if (Number.isFinite(lv)) upgrades[id] = clampInt(lv, 0, UPGRADES[id].maxLevel);
    }
  }

  let inter = null; // { offers: string[], picks: [string|null, string|null], remainingMs: number }
  let overResult = null;
  const queue = [];

  function emit(evt) {
    if (evt && typeof evt === 'object') queue.push(evt);
  }

  function mistakes() {
    return burnt + wrong + expired;
  }

  function cookCapacity() {
    return BASE_COOK_CAP + upgrades.extraBurner;
  }

  function teaMul() {
    return 1 + 0.15 * upgrades.tea;
  }

  function luckyMul() {
    return 1 + 0.25 * upgrades.luckyCat;
  }

  function bigPortionMul() {
    return 1 + 0.15 * upgrades.bigPortion;
  }

  function recipePool() {
    return recipesForNight(night, upgrades.special > 0);
  }

  function cloneSteps(recipe) {
    return recipe.steps.map((s) => {
      const step = { a: s.a };
      if (s.dur != null) step.dur = s.dur;
      if (s.cookMs != null) {
        step.cookMs = s.cookMs;
        step.perfectMs = s.perfectMs;
        step.burnMs = s.burnMs;
      }
      if (s.opts) step.opts = Array.from(s.opts);
      if (s.windowMs != null) step.windowMs = s.windowMs;
      return step;
    });
  }

  function pickRecipeFrom(ids, avoidId) {
    if (forcedRecipe) return forcedRecipe;
    let cand = ids.filter((id) => RECIPES[id]);
    if (!cand.length) cand = ['miso'];
    if (avoidId && cand.length > 1) {
      const rest = cand.filter((id) => id !== avoidId);
      if (rest.length) cand = rest;
    }
    return cand[pickIndex(rnd, cand.length)];
  }

  function makeTicket(recipeId, mods = {}) {
    const recipe = RECIPES[recipeId];
    if (!recipe) return null;
    const steps = cloneSteps(recipe);
    const addDuo = mods.addDuo === true;
    if (addDuo && !steps.some((s) => s.a === 'duo')) {
      // 合勺插在最后一步（出餐）之前
      const at = Math.max(0, steps.length - 1);
      steps.splice(at, 0, { a: 'duo', windowMs: DUO_WINDOW_MS });
    }
    for (const step of steps) {
      if (step.a === 'season') step.req = pickIndex(rnd, step.opts.length);
    }
    const def = NIGHTS[night - 1];
    const vip = mods.vip === 'critic' ? 'critic' : null;
    const patienceMul = Number.isFinite(mods.patienceMul) ? mods.patienceMul : 1;
    const priceMul = Number.isFinite(mods.priceMul) ? mods.priceMul : 1;
    const tipMul = Number.isFinite(mods.tipMul) ? mods.tipMul : 1;
    const patienceMs = Math.max(
      4000,
      Math.round(recipe.patienceMs * def.patienceMul * teaMul() * patienceMul),
    );
    const price = Math.max(1, Math.round(recipe.price * bigPortionMul() * priceMul));
    const tipBase = Math.max(1, Math.round(recipe.tip * tipMul));
    const custBase = vip ? CRITIC : CUSTOMERS[pickIndex(rnd, CUSTOMERS.length)];
    return {
      id: nextOrderId++,
      recipeId: recipe.id,
      name: recipe.name,
      icon: recipe.icon,
      price,
      tipBase,
      vip,
      urged: false,
      cust: { n: custBase.n, i: custBase.i },
      patienceMs,
      patience: patienceMs,
      steps,
      cur: 0,
      doing: false,
      elapsed: 0,
      dur: 0,
      actor: -1,
      perfectCook: false,
      earlyCook: false,
      crossHelp: false,
      wrongCount: 0,
      duoBy: -1,
      duoMs: 0,
    };
  }

  function ticketBrief(t) {
    return {
      id: t.id,
      recipeId: t.recipeId,
      name: t.name,
      icon: t.icon,
      price: t.price,
      vip: t.vip,
      cust: { n: t.cust.n, i: t.cust.i },
      patienceMs: t.patienceMs,
    };
  }

  function removeTicket(t) {
    const idx = orders.indexOf(t);
    if (idx >= 0) orders.splice(idx, 1);
  }

  function spawnInterval() {
    const def = NIGHTS[night - 1];
    return Math.round(def.spawnMin + rnd() * (def.spawnMax - def.spawnMin));
  }

  // 正常排单：队列满时保持 due，有空位就补。
  function spawnScheduled() {
    if (orders.length >= MAX_ACTIVE) return false;
    const ticket = makeTicket(pickRecipeFrom(recipePool(), lastSpawnRecipeId));
    if (!ticket) return false;
    orders.push(ticket);
    lastSpawnRecipeId = ticket.recipeId;
    scheduledSpawns += 1;
    if (scheduledSpawns === 1) nextSpawnAt = nightElapsedMs + SECOND_ORDER_GAP_MS;
    else nextSpawnAt = nightElapsedMs + spawnInterval();
    emit({ type: 'order-new', ...ticketBrief(ticket) });
    return true;
  }

  /* ------------------------------ 事件 ------------------------------ */

  function triggerEvent(kind) {
    if (phase !== 'playing' || overResult) return;
    if (kind === 'rush') {
      const added = [];
      for (let i = 0; i < 2; i += 1) {
        if (orders.length >= RUSH_CAP) break;
        const ticket = makeTicket(pickRecipeFrom(recipePool(), null));
        if (!ticket) break;
        orders.push(ticket);
        added.push(ticket.id);
        emit({ type: 'order-new', ...ticketBrief(ticket), rush: true });
      }
      emit({ type: 'event', kind: 'rush', label: EVENT_LABELS.rush, added });
      return;
    }
    if (kind === 'urge') {
      const target = orders.length ? orders[pickIndex(rnd, orders.length)] : null;
      if (target) {
        target.urged = true;
        target.patience = Math.max(3500, Math.round(target.patience * 0.62));
        target.tipBase = Math.max(1, Math.round(target.tipBase * 1.3));
      }
      emit({ type: 'event', kind: 'urge', label: EVENT_LABELS.urge, orderId: target ? target.id : null });
      return;
    }
    if (kind === 'blackout') {
      blackoutMs = BLACKOUT_MS;
      emit({ type: 'event', kind: 'blackout', label: EVENT_LABELS.blackout, durationMs: BLACKOUT_MS });
      return;
    }
    if (kind === 'critic') {
      let ticket = null;
      if (orders.length < RUSH_CAP) {
        ticket = makeTicket(pickRecipeFrom(recipePool(), null), {
          vip: 'critic',
          patienceMul: 1.5,
          priceMul: 1.3,
          tipMul: 2.5,
          addDuo: true,
        });
        if (ticket) {
          orders.push(ticket);
          emit({ type: 'order-new', ...ticketBrief(ticket), vip: 'critic' });
        }
      }
      emit({ type: 'event', kind: 'critic', label: EVENT_LABELS.critic, orderId: ticket ? ticket.id : null });
    }
  }

  /* ------------------------------ 晚市流程 ------------------------------ */

  function scheduleFor(n, def) {
    if (overrideSchedules) {
      const override = sanitizeSchedule(overrideSchedules[n], def);
      if (override) return override;
    }
    return buildEventSchedule(n, rnd);
  }

  function startNight(n) {
    const num = clampInt(n, 1, NIGHTS.length);
    const def = NIGHTS[num - 1];
    night = num;
    phase = 'playing';
    nightMs = def.ms;
    nightGoal = def.goal;
    nightElapsedMs = 0;
    nightRevenue = 0;
    nightServed = 0;
    nightPerfect = 0;
    orders = [];
    inter = null;
    blackoutMs = 0;
    lastSpawnRecipeId = null;
    scheduledSpawns = 0;
    nextSpawnAt = FIRST_ORDER_AT_MS;
    eventSchedule = scheduleFor(num, def);
    nextEventIdx = 0;
    emit({
      type: 'night-start',
      night: num,
      name: def.name,
      en: def.en,
      blurb: def.blurb,
      ms: def.ms,
      goal: def.goal,
      recipes: recipePool(),
    });
  }

  function makeOffers() {
    const def = NIGHTS[night - 1];
    const open = UPGRADE_IDS.filter((id) => upgrades[id] < UPGRADES[id].maxLevel);
    const offers = [];
    // 今日限定只要还没买、且之后还有晚市，就保证出现在升级卡里
    if (night < NIGHTS.length && open.includes('special')) offers.push('special');
    const rest = open.filter((id) => !offers.includes(id));
    // Fisher–Yates 洗牌只依赖 rnd()
    for (let i = rest.length - 1; i > 0; i -= 1) {
      const j = pickIndex(rnd, i + 1);
      const tmp = rest[i];
      rest[i] = rest[j];
      rest[j] = tmp;
    }
    for (const id of rest) {
      if (offers.length >= 3) break;
      offers.push(id);
    }
    // 最后再按当前洗牌顺序展示（限定菜不一定总在第一位）
    for (let i = offers.length - 1; i > 0; i -= 1) {
      const j = pickIndex(rnd, i + 1);
      const tmp = offers[i];
      offers[i] = offers[j];
      offers[j] = tmp;
    }
    return offers;
  }

  function allOffersMaxed() {
    if (!inter) return false;
    return !inter.offers.some((id) => upgrades[id] < UPGRADES[id].maxLevel);
  }

  function picksComplete() {
    if (!inter) return false;
    return allOffersMaxed() || (inter.picks[0] != null && inter.picks[1] != null);
  }

  function enterIntermission() {
    phase = 'intermission';
    orders = [];
    eventSchedule = [];
    nextEventIdx = 0;
    blackoutMs = 0;
    const offers = makeOffers();
    inter = { offers, picks: [null, null], remainingMs: INTERMISSION_MS };
    if (!offers.some((id) => upgrades[id] < UPGRADES[id].maxLevel)) {
      inter.remainingMs = Math.min(inter.remainingMs, 1500);
    }
    emit({
      type: 'night-clear',
      night,
      nightName: NIGHTS[night - 1].name,
      nightRevenue,
      goal: nightGoal,
      totalRevenue,
      served,
      perfectServed,
      reputation,
      next: night < NIGHTS.length,
      nextNight: night < NIGHTS.length ? night + 1 : null,
      offers: offers.slice(),
    });
  }

  function endNight() {
    if (phase !== 'playing' || overResult) return;
    if (nightElapsedMs > nightMs) nightElapsedMs = nightMs;
    if (nightRevenue < nightGoal) {
      finish(false, 'goal');
      return;
    }
    if (night >= NIGHTS.length) {
      finish(true, 'cleared');
      return;
    }
    enterIntermission();
  }

  function resolvePick(slot) {
    const chosen = inter.picks[slot];
    if (chosen && upgrades[chosen] < UPGRADES[chosen].maxLevel) {
      return { id: chosen, fallback: false, auto: false };
    }
    const alt = inter.offers.find((id) => upgrades[id] < UPGRADES[id].maxLevel);
    if (!alt) return null;
    return { id: alt, fallback: chosen != null, auto: chosen == null };
  }

  function applyPicksAndStart() {
    if (!inter) return;
    const current = inter;
    for (const slot of [0, 1]) {
      const resolved = resolvePick(slot);
      if (!resolved) continue;
      upgrades[resolved.id] += 1;
      emit({
        type: 'upgrade',
        slot,
        id: resolved.id,
        name: UPGRADES[resolved.id].name,
        level: upgrades[resolved.id],
        fallback: resolved.fallback,
        auto: resolved.auto,
      });
    }
    inter = null;
    // 供客户端/测试参考：上一轮选了什么（清理后不为快照泄露）
    void current;
    startNight(night + 1);
  }

  function tickIntermission(dt) {
    if (!inter) {
      startNight(night + 1);
      return;
    }
    inter.remainingMs = Math.max(0, inter.remainingMs - dt);
    if (inter.remainingMs <= EPS) applyPicksAndStart();
  }

  /* ------------------------------ 结算 ------------------------------ */

  function finish(success, reason) {
    if (overResult) return;
    phase = 'over';
    orders = [];
    inter = null;
    eventSchedule = [];
    nextEventIdx = 0;
    blackoutMs = 0;
    const totalGoal = TOTAL_GOAL;
    const failReason = success ? null : reason === 'reputation' ? 'reputation' : 'goal';
    let stars = 0;
    if (success) {
      stars = 1;
      if (reputation >= 4) stars += 1;
      if (totalRevenue >= Math.round(totalGoal * THREE_STAR_RATIO)) stars += 1;
    }
    const starText = `${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}`;
    const mistakeText = `烧焦 ${burnt} · 上错 ${wrong} · 超时 ${expired}`;
    let title;
    let summary;
    let notes;
    if (success) {
      title = `${STAR_TITLES[stars]} · 三晚全通`;
      summary = `三晚营业额 ${fmtYuan(totalRevenue)} · 口碑 ${reputation}/${MAX_REP}`;
      notes = [
        `总营业额 ${fmtYuan(totalRevenue)}`,
        `出餐 ${served} 单`,
        `完美出餐 ${perfectServed} 单`,
        `小费 ${fmtYuan(totalTips)}`,
        `最高连击 ×${maxCombo}`,
        `失误 ${mistakes()} 次（${mistakeText}）`,
        `星级 ${starText}`,
      ];
    } else {
      title = `第 ${night} 晚 · 提前打烊`;
      summary =
        failReason === 'goal'
          ? `本晚营业额 ${fmtYuan(nightRevenue)} / 目标 ${fmtYuan(nightGoal)}`
          : '口碑耗尽，客人走光了';
      notes = [
        `已过 ${night - 1} 晚`,
        `总营业额 ${fmtYuan(totalRevenue)}`,
        `出餐 ${served} 单`,
        `完美出餐 ${perfectServed} 单`,
        `最高连击 ×${maxCombo}`,
        `失误 ${mistakes()} 次（${mistakeText}）`,
        `星级 ${starText}`,
      ];
    }
    const stats = {
      coop: true,
      title,
      summary,
      notes,
      stars,
      cleared: success,
      failReason,
      night,
      nightRevenue,
      nightGoal,
      totalRevenue,
      totalGoal,
      reputation,
      maxReputation: MAX_REP,
      served,
      perfectServed,
      tips: totalTips,
      maxCombo,
      combo,
      expired,
      burnt,
      wrong,
      mistakes: mistakes(),
      elapsedMs: Math.round(playedMs),
    };
    if (!success) stats.failed = true;
    overResult = {
      winner: null,
      reason: success ? 'cleared' : failReason,
      stats,
    };
    emit({ type: 'end', success, reason: overResult.reason, title, summary });
  }

  /* ------------------------------ 步骤推进 ------------------------------ */

  function burstStep(t, actor, action) {
    t.cur += 1;
    t.doing = false;
    t.elapsed = 0;
    t.dur = 0;
    t.actor = -1;
    emit({ type: 'act', slot: actor, orderId: t.id, action, phase: 'done' });
  }

  function burnTicket(t) {
    removeTicket(t);
    burnt += 1;
    reputation = Math.max(0, reputation - 1);
    combo = 0;
    emit({ type: 'burnt', orderId: t.id, name: t.name, icon: t.icon, vip: t.vip, reputation });
    if (reputation <= 0) finish(false, 'reputation');
  }

  function expireTicket(t) {
    removeTicket(t);
    expired += 1;
    reputation = Math.max(0, reputation - 1);
    combo = 0;
    emit({ type: 'expire', orderId: t.id, name: t.name, icon: t.icon, vip: t.vip, reputation });
    if (reputation <= 0) finish(false, 'reputation');
  }

  function completeServe(t, slot) {
    if (!orders.includes(t)) return;
    removeTicket(t);
    const comboBefore = combo;
    const mult = comboMult(comboBefore);
    const perfect = t.perfectCook && !t.crossHelp;
    const fast = t.patience / t.patienceMs >= 0.5 - EPS;
    const early = t.earlyCook;
    const tipFactor = mult * (perfect ? 1.5 : 1) * (fast ? 1.2 : 1) * (early ? 0.75 : 1) * luckyMul();
    const tip = Math.max(0, Math.round(t.tipBase * tipFactor));
    const coins = t.price + tip;
    served += 1;
    nightServed += 1;
    if (perfect) {
      perfectServed += 1;
      nightPerfect += 1;
    }
    combo = comboBefore + 1;
    if (combo > maxCombo) maxCombo = combo;
    totalTips += tip;
    nightRevenue += coins;
    totalRevenue += coins;
    if (t.vip === 'critic') reputation = Math.min(MAX_REP, reputation + 1);
    emit({
      type: 'serve',
      slot,
      orderId: t.id,
      name: t.name,
      icon: t.icon,
      vip: t.vip,
      price: t.price,
      tip,
      coins,
      comboBefore,
      combo: comboBefore + 1,
      comboMult: mult,
      perfect,
      fast,
      early,
      crossHelp: t.crossHelp,
      patiencePct: Math.round(clamp(t.patience / t.patienceMs, 0, 1) * 100),
      reputation,
      nightRevenue,
      totalRevenue,
    });
  }

  // 返回 false 表示整局已结束（停止继续处理）
  function progressOrders(dt) {
    for (const t of orders.slice()) {
      if (overResult) return;
      if (!orders.includes(t)) continue;
      const step = t.steps[t.cur];
      if (!step) continue;

      // 合勺窗口倒计时（停电时整个 progressOrders 不会被调用，因此会冻结）
      if (step.a === 'duo' && t.duoBy !== -1) {
        t.duoMs -= dt;
        if (t.duoMs <= EPS) {
          t.duoMs = 0;
          t.duoBy = -1;
          emit({ type: 'duo', orderId: t.id, phase: 'timeout' });
        }
      }

      if (!t.doing) continue;

      if (step.a === 'chop' || step.a === 'plate' || step.a === 'serve') {
        t.elapsed += dt;
        if (t.elapsed + EPS >= t.dur) {
          const actor = t.actor;
          if (step.a === 'serve') {
            completeServe(t, actor);
            if (overResult) return;
          } else {
            burstStep(t, actor, step.a);
          }
        }
      } else if (step.a === 'cook') {
        t.elapsed += dt;
        if (t.elapsed > step.burnMs + EPS) {
          burnTicket(t);
          if (overResult) return;
        }
      }
    }
  }

  function decayPatience(dt) {
    for (const t of orders.slice()) {
      if (overResult) return;
      if (!orders.includes(t)) continue;
      const step = t.steps[t.cur];
      // 正在出餐（端上桌的最后一步）时顾客耐心冻结，避免「端到一半跑单」
      if (t.doing && step && step.a === 'serve') continue;
      t.patience -= dt;
      if (t.patience <= EPS) {
        t.patience = 0;
        expireTicket(t);
        if (overResult) return;
      }
    }
  }

  /* ------------------------------ 输入处理 ------------------------------ */

  function effectiveDuration(action, step, slot) {
    if (action === 'chop' || action === 'plate') {
      let d = step.dur * (1 - 0.15 * upgrades.fastHands);
      if (slot !== 0) d *= CROSS_SLOW;
      return Math.max(120, Math.round(d));
    }
    if (action === 'serve') {
      let d = step.dur * (1 - 0.15 * upgrades.hotWok);
      if (slot !== 1) d *= CROSS_SLOW;
      return Math.max(120, Math.round(d));
    }
    return 0;
  }

  function stationCounts() {
    let chop = 0;
    let plate = 0;
    let cook = 0;
    let serve = 0;
    for (const o of orders) {
      if (!o.doing) continue;
      const step = o.steps[o.cur];
      if (!step) continue;
      if (step.a === 'chop') chop += 1;
      else if (step.a === 'plate') plate += 1;
      else if (step.a === 'cook') cook += 1;
      else if (step.a === 'serve') serve += 1;
    }
    return { chop, plate, cook, serve };
  }

  // 每位厨师只有一双手：切配/装盘/出餐进行中时，不能再开始或接手任何计时操作
  // （调味是瞬时撒料，可以不空手；合勺、下锅、起锅都需要手空）。
  // 看火时锅在灶上自己烧，不算占手；这样两人必须轮流腾出手来配合。
  const ENGAGED_ACTIONS = new Set(['chop', 'plate', 'serve']);
  function handsBusy(slot) {
    for (const o of orders) {
      if (!o.doing || o.actor !== slot) continue;
      const step = o.steps[o.cur];
      if (step && ENGAGED_ACTIONS.has(step.a)) return true;
    }
    return false;
  }

  function handleStartStep(slot, t, step) {
    const action = step.a;
    if (action === 'cook' && slot !== 1) return; // 炉火只认掌勺：砧板师傅碰不了锅
    if (handsBusy(slot)) return; // 手上还有活
    const counts = stationCounts();
    if (action === 'chop' && counts.chop >= 1) return;
    if (action === 'plate' && counts.plate >= 1) return;
    if (action === 'cook' && counts.cook >= cookCapacity()) return;
    if (action === 'serve' && counts.serve >= SERVE_CAP) return;
    const dur = action === 'chop' || action === 'plate' || action === 'serve'
      ? effectiveDuration(action, step, slot)
      : 0;
    t.doing = true;
    t.elapsed = 0;
    t.dur = dur;
    t.actor = slot;
    const primary = PRIMARY[action];
    if (primary !== -1 && slot !== primary) t.crossHelp = true;
    emit({ type: 'act', slot, orderId: t.id, action, phase: 'start' });
  }

  function handleTakeCook(slot, t, step) {
    if (slot !== 1) return; // 只有掌勺能起锅
    if (handsBusy(slot)) return; // 起锅也要手空
    // 极限情况下（两个 tick 之间已经超过烧焦时刻）按烧焦处理
    if (t.elapsed > step.burnMs + EPS) {
      t.actor = -1;
      t.doing = false;
      t.elapsed = 0;
      t.dur = 0;
      burnTicket(t);
      return;
    }
    const perfectWindow = step.perfectMs + HOT_WOK_PERFECT_BONUS_MS * upgrades.hotWok;
    let quality;
    if (t.elapsed + EPS < step.cookMs) {
      quality = 'early';
      t.earlyCook = true;
    } else if (t.elapsed <= step.cookMs + perfectWindow + EPS) {
      if (slot === 1) {
        quality = 'perfect';
        t.perfectCook = true;
      } else {
        quality = 'ok';
      }
    } else {
      quality = 'ok';
    }
    t.cur += 1;
    t.doing = false;
    t.elapsed = 0;
    t.dur = 0;
    t.actor = -1;
    emit({ type: 'act', slot, orderId: t.id, action: 'cook', phase: 'take', quality });
  }

  function handleSeason(slot, t, step, payload) {
    const opt = payload.opt;
    if (!Number.isInteger(opt) || opt < 0 || opt >= step.opts.length) return; // 坏数据：忽略
    if (opt !== step.req) {
      wrong += 1;
      reputation = Math.max(0, reputation - 1);
      combo = 0;
      t.wrongCount += 1;
      t.patience = Math.max(3000, Math.round(t.patience * 0.8));
      emit({
        type: 'wrong',
        slot,
        orderId: t.id,
        chosen: step.opts[opt],
        required: step.opts[step.req],
        reputation,
      });
      if (reputation <= 0) finish(false, 'reputation');
      return;
    }
    t.cur += 1;
    t.doing = false;
    t.elapsed = 0;
    t.dur = 0;
    t.actor = -1;
    emit({ type: 'act', slot, orderId: t.id, action: 'season', phase: 'done', option: step.opts[opt] });
  }

  function handleDuo(slot, t, step) {
    if (handsBusy(slot)) return; // 合勺要两人都腾出手
    if (t.duoBy === -1) {
      t.duoBy = slot;
      t.duoMs = step.windowMs;
      emit({ type: 'duo', orderId: t.id, phase: 'open', by: slot, windowMs: step.windowMs });
      return;
    }
    if (t.duoBy === slot) return; // 同一个人不能自己接自己的勺
    const first = t.duoBy;
    t.duoBy = -1;
    t.duoMs = 0;
    t.cur += 1;
    t.doing = false;
    t.elapsed = 0;
    t.dur = 0;
    t.actor = -1;
    emit({ type: 'duo', orderId: t.id, phase: 'done', by: first, slot, actors: [first, slot] });
  }

  function handleAct(slot, payload) {
    if (phase !== 'playing' || overResult) return;
    const oid = payload.orderId;
    if (!Number.isInteger(oid)) return;
    const t = orders.find((o) => o.id === oid);
    if (!t) return;
    const action = payload.action;
    if (typeof action !== 'string') return;
    const step = t.steps[t.cur];
    if (!step || step.a !== action) return; // 上错步骤/乱点：忽略，不推进也不扣分

    if (action === 'season') {
      handleSeason(slot, t, step, payload);
      return;
    }
    if (action === 'duo') {
      handleDuo(slot, t, step);
      return;
    }
    if (action === 'cook') {
      if (slot !== 1) return; // 炉火只认掌勺
      if (!t.doing) handleStartStep(slot, t, step);
      else handleTakeCook(slot, t, step);
      return;
    }
    if (action === 'chop' || action === 'plate' || action === 'serve') {
      if (t.doing) return; // 已在进行中，重复点击无效
      handleStartStep(slot, t, step);
    }
  }

  function handleUpgrade(slot, payload) {
    if (phase !== 'intermission' || !inter || overResult) return;
    const id = payload.id;
    if (typeof id !== 'string' || !inter.offers.includes(id)) return;
    if (inter.picks[slot] != null) return; // 选过不能改
    if (allOffersMaxed()) return;
    inter.picks[slot] = id;
    emit({ type: 'pick', slot, id, name: UPGRADES[id].name });
    if (picksComplete()) {
      inter.remainingMs = Math.min(inter.remainingMs, INTERMISSION_READY_MS);
      emit({ type: 'picks-ready', picks: inter.picks.slice() });
    }
  }

  function input(slot, payload) {
    if (slot !== 0 && slot !== 1) return;
    if (!isPlainObject(payload)) return;
    if (overResult) return;
    const type = payload.type;
    if (type === 'act') handleAct(slot, payload);
    else if (type === 'upgrade') handleUpgrade(slot, payload);
    // 其它类型一律忽略
  }

  /* ------------------------------ 计时推进 ------------------------------ */

  function tick(dtMs) {
    if (overResult) return;
    if (typeof dtMs !== 'number' || !Number.isFinite(dtMs) || dtMs <= 0) return;
    const dt = dtMs;
    if (phase === 'intermission') {
      tickIntermission(dt);
      return;
    }
    if (phase !== 'playing') return;

    playedMs += dt;
    nightElapsedMs += dt;

    // 1) 上一 tick 之前的停电倒计时
    if (blackoutMs > 0) {
      blackoutMs = Math.max(0, blackoutMs - dt);
      if (blackoutMs <= 0) emit({ type: 'event', kind: 'blackout-end', label: EVENT_LABELS['blackout-end'] });
    }

    // 2) 触发到点事件（可能开启新的停电）
    while (nextEventIdx < eventSchedule.length && nightElapsedMs + EPS >= eventSchedule[nextEventIdx].at) {
      const item = eventSchedule[nextEventIdx];
      nextEventIdx += 1;
      triggerEvent(item.kind);
      if (overResult) return;
    }

    // 3) 停电时冻结所有步骤进度与合勺窗口；顾客耐心照掉
    if (blackoutMs <= 0) {
      progressOrders(dt);
      if (overResult) return;
    }

    // 4) 顾客耐心与超时
    decayPatience(dt);
    if (overResult) return;

    // 5) 正常排单（打烊前 LAST_CALL_MS 停单）
    if (nightElapsedMs >= nextSpawnAt && nightElapsedMs < nightMs - LAST_CALL_MS) {
      spawnScheduled();
    }

    // 6) 晚市结束判定
    if (nightElapsedMs + EPS >= nightMs) endNight();
  }

  /* ------------------------------ 快照 ------------------------------ */

  function stepSnapshot(st) {
    if (st.a === 'chop' || st.a === 'plate' || st.a === 'serve') return { a: st.a, dur: st.dur };
    if (st.a === 'cook') {
      return {
        a: 'cook',
        cookMs: st.cookMs,
        perfectMs: st.perfectMs + HOT_WOK_PERFECT_BONUS_MS * upgrades.hotWok,
        burnMs: st.burnMs,
      };
    }
    if (st.a === 'season') return { a: 'season', opts: st.opts.slice(), req: st.req };
    if (st.a === 'duo') return { a: 'duo', windowMs: st.windowMs };
    return { a: st.a };
  }

  function ticketSnapshot(t) {
    const step = t.steps[t.cur] || null;
    const out = {
      id: t.id,
      r: t.recipeId,
      name: t.name,
      icon: t.icon,
      price: t.price,
      tip: t.tipBase,
      vip: t.vip,
      urged: t.urged,
      cust: { n: t.cust.n, i: t.cust.i },
      patMs: t.patienceMs,
      pat: Math.max(0, Math.round(t.patience)),
      cur: t.cur,
      doing: t.doing,
      actor: t.actor,
      perfect: t.perfectCook,
      early: t.earlyCook,
      cross: t.crossHelp,
      wrong: t.wrongCount,
      steps: t.steps.map(stepSnapshot),
    };
    if (t.doing) {
      out.dur = t.dur;
      out.elapsed = Math.round(t.elapsed);
    }
    if (step && step.a === 'duo') {
      out.duoBy = t.duoBy;
      out.duoMs = Math.max(0, Math.round(t.duoMs));
    }
    if (step && step.a === 'cook' && t.doing) {
      out.cookElapsed = Math.round(t.elapsed);
      out.perfectMs = step.perfectMs + HOT_WOK_PERFECT_BONUS_MS * upgrades.hotWok;
    }
    return out;
  }

  function intermissionSnapshot() {
    if (!inter) return null;
    return {
      remainingMs: Math.max(0, Math.round(inter.remainingMs)),
      offers: inter.offers.map((id) => ({
        id,
        name: UPGRADES[id].name,
        icon: UPGRADES[id].icon,
        desc: UPGRADES[id].desc,
        level: upgrades[id],
        maxLevel: UPGRADES[id].maxLevel,
        atMax: upgrades[id] >= UPGRADES[id].maxLevel,
      })),
      picks: inter.picks.slice(),
      picked: [inter.picks[0] != null, inter.picks[1] != null],
      auto: allOffersMaxed(),
      ready: picksComplete(),
    };
  }

  function snapshot() {
    const counts = stationCounts();
    const playing = phase === 'playing';
    const over = phase === 'over';
    const iSnap = intermissionSnapshot();
    return {
      phase,
      over,
      night,
      totalNights: NIGHTS.length,
      nightName: NIGHTS[night - 1].name,
      nightEn: NIGHTS[night - 1].en,
      nightMs: Math.round(nightMs),
      nightElapsedMs: Math.round(clamp(nightElapsedMs, 0, nightMs)),
      remainingMs: playing ? Math.max(0, Math.round(nightMs - nightElapsedMs)) : 0,
      nightGoal,
      nightRevenue,
      totalRevenue,
      totalGoal: TOTAL_GOAL,
      reputation,
      maxReputation: MAX_REP,
      combo,
      maxCombo,
      comboMult: comboMult(combo),
      served,
      perfectServed,
      expired,
      burnt,
      wrong,
      mistakes: mistakes(),
      tipsTotal: totalTips,
      nightServed,
      nightPerfect,
      orders: orders.map(ticketSnapshot),
      upgrades: { ...upgrades },
      chopBusy: counts.chop > 0,
      plateBusy: counts.plate > 0,
      cookUsed: counts.cook,
      cookCap: cookCapacity(),
      serveUsed: counts.serve,
      serveCap: SERVE_CAP,
      blackoutMs: Math.max(0, Math.round(blackoutMs)),
      handsBusy: [handsBusy(0), handsBusy(1)],
      lastCall: playing && nightElapsedMs >= nightMs - LAST_CALL_MS,
      intermission: iSnap,
      lastCallMs: LAST_CALL_MS,
    };
  }

  /* ------------------------------ 初始化 ------------------------------ */
  startNight(1);

  return {
    input,
    tick,
    snapshot,
    events() {
      if (!queue.length) return [];
      return queue.splice(0, queue.length);
    },
    result() {
      return overResult;
    },
  };
}

/* ============================== 插件导出 ============================== */

export default {
  id: ID,
  title: TITLE,
  tickRate: TICK_RATE,
  create(ctx) {
    return createKitchen(ctx);
  },
};
