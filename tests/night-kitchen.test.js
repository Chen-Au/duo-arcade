// 深夜食堂 NIGHT KITCHEN — 服务端权威规则单测
// 全部用固定 50ms tick（20Hz）+ 可复现 rng 驱动，不依赖真实计时器、不读 wall clock、不写存档。
// - 默认注入「空事件表」隔离随机事件；事件/升级/平衡测试各自注入时间表或使用真实随机。
// - 机器人只用公开输入（act / upgrade）与公开快照，走和真实客户端完全相同的规则路径。
// - 重要：炉火只认掌勺（slot 1）；P1 一个人做不了任何一道菜；P2 一个人做菜又慢又会被双人步骤卡住。
import test from 'node:test';
import assert from 'node:assert/strict';

import plugin, {
  createKitchen,
  NIGHTS,
  RECIPES,
  UPGRADES,
  UPGRADE_IDS,
  CUSTOMERS,
  CRITIC,
  ROLES,
  PRIMARY,
  SEASON_OPTIONS,
  EVENT_LABELS,
  STAR_TITLES,
  TOTAL_GOAL,
  buildEventSchedule,
  comboMult,
  recipesForNight,
  TICK_RATE,
  CROSS_SLOW,
  MAX_REP,
  MAX_ACTIVE,
  RUSH_CAP,
  SERVE_CAP,
  BASE_COOK_CAP,
  LAST_CALL_MS,
  INTERMISSION_MS,
  INTERMISSION_READY_MS,
  BLACKOUT_MS,
  HOT_WOK_PERFECT_BONUS_MS,
  THREE_STAR_RATIO,
  FIRST_ORDER_AT_MS,
  SECOND_ORDER_GAP_MS,
  DUO_WINDOW_MS,
} from '../server/games/night-kitchen.js';

const DT = 1000 / TICK_RATE; // 50ms
const EPS = 1e-6;
const NO_EVENTS = { 1: [], 2: [], 3: [] };
const DEFAULT_PREFS = [
  ['special', 'fastHands', 'luckyCat', 'extraBurner', 'bigPortion', 'hotWok', 'tea'],
  ['hotWok', 'fastHands', 'luckyCat', 'bigPortion', 'tea', 'extraBurner', 'special'],
];

/* ============================== 测试工具 ============================== */

function seededRng(seed = 42) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const orderOf = (snap, id) => snap.orders.find((o) => o.id === id) || null;

function makeHarness({ seed = 42, rng, schedules = NO_EVENTS, recipeId, startUpgrades, realEvents = false } = {}) {
  const opts = {};
  if (realEvents) {
    // 不注入 schedules：使用真实随机事件表
    if (recipeId) opts.recipeId = recipeId;
    if (startUpgrades) opts.startUpgrades = startUpgrades;
  } else {
    opts.schedules = schedules || NO_EVENTS;
    if (recipeId) opts.recipeId = recipeId;
    if (startUpgrades) opts.startUpgrades = startUpgrades;
  }
  const game = createKitchen(
    {
      players: [
        { slot: 0, name: '阿砧' },
        { slot: 1, name: '阿勺' },
      ],
      startAt: 0,
      now: () => 0,
      rng: rng || seededRng(seed),
    },
    opts,
  );
  const allEvents = [];
  let ticks = 0;

  function drain() {
    const evs = game.events();
    allEvents.push(...evs);
    return evs;
  }
  const initialEvents = drain();

  function rawTick(ms = DT) {
    game.tick(ms);
    ticks += 1;
  }
  function step(ms = DT) {
    rawTick(ms);
    return { snap: game.snapshot(), events: drain(), result: game.result() };
  }
  function advance(ms) {
    const n = Math.max(0, Math.ceil(ms / DT - 1e-9));
    let last = null;
    for (let i = 0; i < n; i += 1) {
      rawTick();
    }
    last = { snap: game.snapshot(), events: drain(), result: game.result() };
    return last;
  }
  function until(pred, maxMs = 200000, label = 'condition') {
    let guard = Math.ceil(maxMs / DT) + 20;
    while (guard > 0) {
      const res = game.result();
      const snap = game.snapshot();
      if (pred(snap, res)) return { snap, result: res, events: [] };
      if (res) throw new Error(`game ended before condition: ${label}`);
      rawTick();
      drain();
      guard -= 1;
    }
    throw new Error(`until() timed out waiting for ${label}`);
  }
  function rawInput(slot, payload) {
    game.input(slot, payload);
  }
  function act(slot, id, action, extra = {}) {
    rawInput(slot, { type: 'act', orderId: id, action, ...extra });
    return { snap: game.snapshot(), events: drain() };
  }
  function upgrade(slot, id) {
    rawInput(slot, { type: 'upgrade', id });
    return { snap: game.snapshot(), events: drain() };
  }
  function input(slot, payload) {
    rawInput(slot, payload);
    return { snap: game.snapshot(), events: drain() };
  }

  return {
    game,
    initialEvents,
    allEvents,
    get ticks() {
      return ticks;
    },
    snap: () => game.snapshot(),
    result: () => game.result(),
    drain,
    rawTick,
    step,
    advance,
    until,
    rawInput,
    input,
    act,
    upgrade,
  };
}

// 机器人：只用公开输入/快照；cfg:
//   solo: null | 0 | 1（独行侠模式，只让该 slot 行动）
//   takeMode: 'perfect' | 'early' | 'late'
//   idle: true（完全不动）
//   skipDuo: true（不按合勺）
//   help: true（掌勺空下来时跨界帮忙切配/装盘）
function botPick(snap, slot, cfg = {}) {
  const isSolo = cfg.solo != null;
  const orders = snap.orders;
  const busy = !!snap.handsBusy[slot];

  // 调味：瞬时动作，手上有活也能撒；P1 负责
  if (slot === 0 || isSolo) {
    for (const o of orders) {
      const st = o.steps[o.cur];
      if (st.a === 'season') {
        const opt = cfg.wrongSeason ? (st.req + 1) % st.opts.length : st.req;
        return { oid: o.id, action: 'season', opt };
      }
    }
  }
  if (busy) return null;

  // 合勺（双人）：两人都腾出手时，先手开、后手接；独行侠永远做不了
  if (!isSolo && !cfg.skipDuo) {
    for (const o of orders) {
      const st = o.steps[o.cur];
      if (st.a !== 'duo') continue;
      if (o.duoBy === -1 || o.duoBy !== slot) return { oid: o.id, action: 'duo' };
    }
  }

  const acts = !isSolo
    ? slot === 0
      ? ['chop', 'plate']
      : cfg.help
        ? ['cook', 'serve', 'chop', 'plate']
        : ['cook', 'serve']
    : cfg.solo === 0
      ? ['serve', 'chop', 'plate']
      : ['cook', 'serve', 'chop', 'plate'];
  const takeMode = cfg.takeMode || 'perfect';

  if (acts.includes('cook')) {
    for (const o of orders) {
      if (!(o.doing && o.steps[o.cur].a === 'cook')) continue;
      const st = o.steps[o.cur];
      let target;
      if (takeMode === 'perfect') target = st.cookMs;
      else if (takeMode === 'early') target = 0;
      else target = st.cookMs + st.perfectMs + 90;
      if (takeMode === 'early' || (o.cookElapsed || 0) >= target) return { oid: o.id, action: 'cook' };
    }
  }

  const urgent = (a, b) => a.pat - b.pat || a.id - b.id;
  const free = orders.filter((o) => !o.doing).sort(urgent);
  for (const action of ['cook', 'serve', 'chop', 'plate']) {
    if (!acts.includes(action)) continue;
    if (action === 'cook' && !acts.includes('cook')) continue;
    if (action === 'chop' && snap.chopBusy) continue;
    if (action === 'plate' && snap.plateBusy) continue;
    if (action === 'cook' && snap.cookUsed >= snap.cookCap) continue;
    if (action === 'serve' && snap.serveUsed >= snap.serveCap) continue;
    const cands = free.filter((o) => o.steps[o.cur].a === action);
    if (cands.length) return { oid: cands[0].id, action };
  }
  return null;
}

function defaultPicks(snap, h, cfg) {
  if (!snap.intermission) return;
  const slots = cfg.solo != null ? [cfg.solo] : [0, 1];
  const prefs = cfg.upgradePrefs || DEFAULT_PREFS;
  for (const slot of slots) {
    if (snap.intermission.picks[slot] != null) continue;
    const list = prefs[slot] || [];
    let offer = snap.intermission.offers.find((o) => !o.atMax && list.includes(o.id));
    if (!offer) offer = snap.intermission.offers.find((o) => !o.atMax);
    if (offer) h.rawInput(slot, { type: 'upgrade', id: offer.id });
  }
}

function botActions(snap, h, cfg) {
  if (cfg.idle || cfg.frozen) return;
  const slots = cfg.solo != null ? [cfg.solo] : [0, 1];
  for (const slot of slots) {
    const plan = botPick(snap, slot, cfg);
    if (!plan) continue;
    const payload = { type: 'act', orderId: plan.oid, action: plan.action };
    if (plan.opt != null) payload.opt = plan.opt;
    h.rawInput(slot, payload);
  }
}

// 自动推进；until(res, snap) 为真时返回。默认直到有结算结果。
function autoPlay(h, { cfg = {}, until, onIntermission, maxTicks = 20000 } = {}) {
  const done = until || ((res) => res != null);
  for (let i = 0; i < maxTicks; i += 1) {
    let snap = h.snap();
    if (done(h.result(), snap)) {
      h.drain();
      return { result: h.result(), snap };
    }
    if (snap.phase === 'intermission') {
      if (onIntermission) onIntermission(snap, h);
      else defaultPicks(snap, h, cfg);
    } else if (snap.phase === 'playing') {
      botActions(snap, h, cfg);
    }
    snap = h.snap();
    if (done(h.result(), snap)) {
      h.drain();
      return { result: h.result(), snap };
    }
    h.rawTick(DT);
  }
  throw new Error('autoPlay exceeded maxTicks');
}

// 把首张煎饺单按指定火候做完（gyoza 的通用前半段）
function chopThenCook(h, id, { cookAdvance = null } = {}) {
  h.until((s) => !!orderOf(s, id), 2000, 'ticket exists');
  const o0 = orderOf(h.snap(), id);
  assert.equal(o0.cur, 0);
  const chopStep = o0.steps[0];
  if (chopStep.a === 'chop') {
    let r = h.act(0, id, 'chop');
    assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'chop' && e.phase === 'start'));
    h.advance(chopStep.dur);
    assert.equal(orderOf(h.snap(), id).cur, 1);
  }
  const o1 = orderOf(h.snap(), id);
  const cookStep = o1.steps[1];
  assert.equal(cookStep.a, 'cook');
  let r = h.act(1, id, 'cook');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'start'));
  const target = cookAdvance == null ? cookStep.cookMs : cookAdvance;
  h.until((s) => {
    const o = orderOf(s, id);
    return !o || !o.doing || (o.cookElapsed || 0) >= target;
  }, 8000, 'cook window');
  r = h.act(1, id, 'cook');
  const takeEvt = r.events.find((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'take');
  assert.ok(takeEvt, 'cook take event');
  return takeEvt;
}

// 按固定菜谱把首张单做完：返回 serve 事件
function serveFirstGyoza(h, mode) {
  h.until((s) => s.orders.length >= 1, 2000, 'first order');
  const id = h.snap().orders[0].id;
  assert.equal(h.snap().orders[0].r, 'gyoza');
  let takeEvt = null;
  let r = h.act(0, id, 'chop');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'chop' && e.phase === 'start'));
  h.advance(1400);
  let o = orderOf(h.snap(), id);
  assert.equal(o.cur, 1);
  r = h.act(1, id, 'cook');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'start'));
  if (mode === 'early') {
    r = h.act(1, id, 'cook');
    takeEvt = r.events.find((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'take');
  } else {
    const target = mode === 'perfect' ? o.steps[1].cookMs : o.steps[1].cookMs + o.steps[1].perfectMs + 100;
    h.until((s) => {
      const x = orderOf(s, id);
      return !x || !x.doing || (x.cookElapsed || 0) >= target;
    }, 6000, 'cook window');
    r = h.act(1, id, 'cook');
    takeEvt = r.events.find((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'take');
  }
  assert.ok(takeEvt, 'take event');
  o = orderOf(h.snap(), id);
  assert.equal(o.cur, 2, 'after cook');
  r = h.act(0, id, 'plate');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'plate' && e.phase === 'start'));
  h.advance(o.steps[2].dur);
  o = orderOf(h.snap(), id);
  assert.equal(o.cur, 3, 'after plate');
  r = h.act(1, id, 'serve');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'serve' && e.phase === 'start'));
  h.advance(o.steps[3].dur);
  const serve = h.allEvents.find((e) => e.type === 'serve' && e.orderId === id);
  assert.ok(serve, 'serve event');
  return { id, takeEvt, serve };
}

// 让 P1 把按到达顺序的 N 张单切配好、停在「待下锅」（不点火），返回这些单的 id
function readyTicketsAtCook(h, wantCount) {
  let guard = 800;
  while (guard-- > 0) {
    const s = h.snap();
    const ids = s.orders.filter((o) => o.cur === 1 && o.steps[1].a === 'cook').map((o) => o.id);
    if (ids.length >= wantCount) {
      h.drain();
      return ids;
    }
    if (!s.chopBusy && !s.handsBusy[0]) {
      const cand = s.orders.find((o) => o.cur === 0 && o.steps[0].a === 'chop' && !o.doing);
      if (cand) h.rawInput(0, { type: 'act', orderId: cand.id, action: 'chop' });
    }
    h.rawTick();
  }
  throw new Error('readyTicketsAtCook timeout');
}

/* ============================== 1. 插件形状 / 常量 / 菜谱 ============================== */

test('插件形状、tickRate 与初始快照：20Hz 权威插件，开局即第 1 晚', () => {
  assert.equal(plugin.id, 'night-kitchen');
  assert.equal(plugin.title, '深夜食堂');
  assert.equal(plugin.tickRate, 20);
  assert.equal(TICK_RATE, 20);
  assert.equal(typeof plugin.create, 'function');

  const h = makeHarness();
  for (const fn of ['input', 'tick', 'snapshot', 'events', 'result']) {
    assert.equal(typeof h.game[fn], 'function', `missing API ${fn}`);
  }
  const s = h.snap();
  assert.equal(s.phase, 'playing');
  assert.equal(s.over, false);
  assert.equal(s.night, 1);
  assert.equal(s.totalNights, 3);
  assert.equal(s.nightName, NIGHTS[0].name);
  assert.equal(s.nightEn, NIGHTS[0].en);
  assert.equal(s.nightMs, 90_000);
  assert.equal(s.nightElapsedMs, 0);
  assert.equal(s.remainingMs, 90_000);
  assert.equal(s.nightGoal, 450);
  assert.equal(s.nightRevenue, 0);
  assert.equal(s.totalRevenue, 0);
  assert.equal(s.totalGoal, 2520);
  assert.equal(TOTAL_GOAL, 2520);
  assert.equal(s.reputation, 5);
  assert.equal(s.maxReputation, 5);
  assert.equal(s.combo, 0);
  assert.equal(s.maxCombo, 0);
  assert.equal(s.comboMult, 1);
  assert.equal(s.served, 0);
  assert.equal(s.perfectServed, 0);
  assert.equal(s.expired, 0);
  assert.equal(s.burnt, 0);
  assert.equal(s.wrong, 0);
  assert.equal(s.mistakes, 0);
  assert.equal(s.tipsTotal, 0);
  assert.deepEqual(s.orders, []);
  for (const id of UPGRADE_IDS) assert.equal(s.upgrades[id], 0);
  assert.equal(s.cookCap, 2);
  assert.equal(s.serveCap, 2);
  assert.equal(s.cookUsed, 0);
  assert.equal(s.chopBusy, false);
  assert.equal(s.plateBusy, false);
  assert.deepEqual(s.handsBusy, [false, false]);
  assert.equal(s.blackoutMs, 0);
  assert.equal(s.lastCall, false);
  assert.equal(s.intermission, null);
  assert.equal(h.result(), null);
  assert.deepEqual(h.game.events(), [], 'events() drains the queue');
  assert.ok(h.initialEvents.some((e) => e.type === 'night-start' && e.night === 1));
  const ns = h.initialEvents.find((e) => e.type === 'night-start');
  assert.equal(ns.goal, 450);
  assert.equal(ns.ms, 90_000);
  assert.deepEqual(ns.recipes, ['gyoza', 'miso', 'omurice']);

  // 可 JSON 序列化、体积小；默认入口（plugin.create）也走同一工厂
  const json = JSON.stringify(s);
  assert.ok(json.length < 2048, `empty snapshot too big: ${json.length}`);
  assert.deepEqual(JSON.parse(json), s);
  const viaPlugin = plugin.create({ rng: seededRng(3) });
  assert.equal(viaPlugin.snapshot().night, 1);
  assert.ok(Array.isArray(viaPlugin.events()));
  assert.equal(viaPlugin.result(), null);
  // 缺 ctx 也安全（坏上下文不崩）
  assert.doesNotThrow(() => plugin.create());
  assert.doesNotThrow(() => plugin.create(null));
  assert.doesNotThrow(() => plugin.create('nonsense'));
});

test('常量与菜谱表：3 晚递增、7 道菜 3–4 步、火候窗口各异、限定菜与调味', () => {
  assert.equal(NIGHTS.length, 3);
  assert.deepEqual(NIGHTS.map((n) => n.ms), [90_000, 100_000, 115_000]);
  assert.deepEqual(NIGHTS.map((n) => n.goal), [450, 820, 1250]);
  assert.deepEqual(NIGHTS.map((n) => n.eventCount), [2, 3, 3]);
  assert.ok(NIGHTS[0].goal < NIGHTS[1].goal && NIGHTS[1].goal < NIGHTS[2].goal);
  assert.deepEqual(NIGHTS[0].baseRecipes, ['gyoza', 'miso', 'omurice']);
  assert.deepEqual(NIGHTS[1].baseRecipes, ['gyoza', 'miso', 'omurice', 'ramen', 'fried-rice']);
  assert.deepEqual(NIGHTS[2].baseRecipes, ['gyoza', 'miso', 'omurice', 'ramen', 'fried-rice', 'oden']);
  // 每晚菜谱池只增不减
  for (let n = 1; n < 3; n += 1) {
    for (const r of NIGHTS[n - 1].baseRecipes) assert.ok(NIGHTS[n].baseRecipes.includes(r));
  }
  for (const n of NIGHTS) {
    for (const r of n.baseRecipes) assert.ok(RECIPES[r], `unknown recipe ${r}`);
    assert.ok(n.spawnMin > 0 && n.spawnMax > n.spawnMin);
    assert.equal(n.fracs.length, n.eventCount);
    assert.ok(n.fracs.every((f) => f > 0 && f < 1));
    for (const k of n.allowedEvents) assert.ok(EVENT_LABELS[k]);
  }
  // 第 1 晚没有停电；停电/神秘食客只在第 2/3 晚允许
  assert.ok(!NIGHTS[0].allowedEvents.includes('blackout'));
  assert.ok(NIGHTS[1].allowedEvents.includes('blackout') && NIGHTS[1].allowedEvents.includes('critic'));

  assert.deepEqual(Object.keys(RECIPES).sort(), [
    'fried-rice',
    'gyoza',
    'miso',
    'oden',
    'omurice',
    'ramen',
    'special',
  ]);
  const cookKeys = new Set();
  for (const [key, r] of Object.entries(RECIPES)) {
    assert.equal(r.id, key);
    assert.equal(typeof r.name, 'string');
    assert.ok(r.name.length > 0);
    assert.equal(typeof r.icon, 'string');
    assert.ok(r.price > 0 && r.tip > 0 && r.patienceMs > 0);
    assert.ok(r.steps.length >= 3 && r.steps.length <= 4, `${key} should have 3–4 steps`);
    assert.equal(r.steps[r.steps.length - 1].a, 'serve', `${key} must end with serve`);
    const cooks = r.steps.filter((s) => s.a === 'cook');
    assert.equal(cooks.length, 1, `${key} must have exactly one cook step`);
    const c = cooks[0];
    assert.ok(c.cookMs > 0 && c.perfectMs > 0 && c.burnMs > c.cookMs + c.perfectMs, `${key} cook timings`);
    cookKeys.add(`${c.cookMs}/${c.perfectMs}`);
    if (key !== 'special') {
      assert.equal(r.steps.filter((s) => s.a === 'duo').length, 0, `${key} should not carry duo by default`);
    }
    for (const st of r.steps) {
      if (st.a === 'chop' || st.a === 'plate' || st.a === 'serve') assert.ok(st.dur >= 500);
      if (st.a === 'season') assert.ok(Array.isArray(st.opts) && st.opts.length === 3);
    }
  }
  assert.ok(cookKeys.size >= 6, '菜谱要有不同步数/火候：至少 6 套不同火候');
  assert.ok(RECIPES.special.steps.some((s) => s.a === 'duo'));
  assert.equal(RECIPES.special.special, true);
  assert.ok(RECIPES['fried-rice'].steps.some((s) => s.a === 'season'));
  assert.deepEqual(SEASON_OPTIONS, ['原味', '加辣', '免葱']);
  assert.equal(RECIPES['fried-rice'].steps.find((s) => s.a === 'season').opts, SEASON_OPTIONS);
  // 随机顾客名单
  assert.ok(CUSTOMERS.length >= 8);
  for (const c of CUSTOMERS) assert.ok(c.n && c.i);
  assert.equal(CRITIC.n, '神秘食客');
  // 星评文案
  assert.deepEqual(STAR_TITLES, ['', '一星主厨', '两星主厨', '三星主厨']);
  assert.equal(THREE_STAR_RATIO, 1.25);
  assert.equal(BASE_COOK_CAP, 2);
  assert.equal(SERVE_CAP, 2);
  assert.equal(MAX_ACTIVE, 4);
  assert.equal(RUSH_CAP, 6);
  assert.equal(MAX_REP, 5);
  assert.equal(LAST_CALL_MS, 9000);
  assert.equal(INTERMISSION_MS, 14000);
  assert.equal(INTERMISSION_READY_MS, 1600);
  assert.equal(BLACKOUT_MS, 7000);
  assert.equal(HOT_WOK_PERFECT_BONUS_MS, 300);
  assert.equal(CROSS_SLOW, 2);
  assert.equal(DUO_WINDOW_MS, 3000);
  assert.equal(FIRST_ORDER_AT_MS, 300);
  assert.equal(SECOND_ORDER_GAP_MS, 1500);
  assert.equal(EVENT_LABELS['blackout-end'], '来电了！');
  for (const id of UPGRADE_IDS) {
    assert.ok(UPGRADES[id].name && UPGRADES[id].desc && UPGRADES[id].icon);
    assert.ok(UPGRADES[id].maxLevel >= 1);
  }
  assert.equal(UPGRADES.special.maxLevel, 1);
});

test('拿手分工常量与连击小费倍率边界', () => {
  assert.deepEqual(ROLES.map((r) => r.name), ['砧板师傅', '掌勺师傅']);
  assert.deepEqual(ROLES[0].fast, ['chop', 'plate']);
  assert.deepEqual(ROLES[1].fast, ['cook', 'serve']);
  assert.equal(PRIMARY.chop, 0);
  assert.equal(PRIMARY.plate, 0);
  assert.equal(PRIMARY.cook, 1);
  assert.equal(PRIMARY.serve, 1);
  assert.equal(PRIMARY.season, -1);
  assert.equal(PRIMARY.duo, -1);

  assert.equal(comboMult(0), 1);
  assert.equal(comboMult(1), 1);
  assert.equal(comboMult(2), 1);
  assert.equal(comboMult(3), 1.25);
  assert.equal(comboMult(5), 1.25);
  assert.equal(comboMult(6), 1.5);
  assert.equal(comboMult(9), 1.5);
  assert.equal(comboMult(10), 2);
  assert.equal(comboMult(50), 2);
  assert.equal(comboMult(-3), 1);
  assert.equal(comboMult(NaN), 1);
  assert.equal(comboMult(Infinity), 1, 'non-finite combo falls back to ×1');

  // 菜谱池：限定菜只在第 2 晚起、且已解锁时加入
  assert.deepEqual(recipesForNight(1, false), ['gyoza', 'miso', 'omurice']);
  assert.deepEqual(recipesForNight(1, true), ['gyoza', 'miso', 'omurice']);
  assert.ok(recipesForNight(2, false).includes('ramen'));
  assert.ok(!recipesForNight(2, false).includes('special'));
  assert.ok(recipesForNight(2, true).includes('special'));
  assert.ok(recipesForNight(3, true).includes('special'));
  assert.ok(recipesForNight(3, true).includes('oden'));
  assert.ok(!recipesForNight(3, false).includes('special'));
  // 坏参数安全
  assert.ok(recipesForNight(0, true).length >= 3);
  assert.ok(recipesForNight(99, true).length >= 3);
});

/* ============================== 2. 订单生成 / 耐心 ============================== */

test('订单生成：300ms 第一单、1500ms 第二单，之后在间隔内随机；字段完整且来自当晚菜谱池', () => {
  const h = makeHarness({ seed: 11 });
  h.advance(250);
  assert.equal(h.snap().orders.length, 0);
  h.advance(50); // 300ms
  assert.equal(h.snap().nightElapsedMs, 300);
  let s = h.snap();
  assert.equal(s.orders.length, 1);
  const first = s.orders[0];
  assert.equal(first.id, 1);
  assert.ok(NIGHTS[0].baseRecipes.includes(first.r));
  const recipe = RECIPES[first.r];
  assert.equal(first.name, recipe.name);
  assert.equal(first.icon, recipe.icon);
  assert.equal(first.price, recipe.price);
  assert.equal(first.tip, recipe.tip);
  assert.equal(first.patMs, recipe.patienceMs);
  assert.equal(first.pat, recipe.patienceMs);
  assert.ok(CUSTOMERS.some((c) => c.n === first.cust.n && c.i === first.cust.i));
  assert.equal(first.cur, 0);
  assert.equal(first.doing, false);
  assert.equal(first.steps.length, recipe.steps.length);
  assert.equal(first.steps[first.steps.length - 1].a, 'serve');
  assert.ok(h.allEvents.some((e) => e.type === 'order-new' && e.id === 1));
  // 订单事件不带任何秘密/未来事件
  const newEvt = h.allEvents.find((e) => e.type === 'order-new' && e.id === 1);
  assert.ok(!('steps' in newEvt));

  // 第二张在 1800ms 紧随其后
  h.until((x) => x.orders.length >= 2, 5000, 'second order');
  assert.equal(h.snap().nightElapsedMs, 1800);
  assert.notEqual(h.snap().orders[1].id, first.id);
  assert.ok(NIGHTS[0].baseRecipes.includes(h.snap().orders[1].r));

  // 第三张：距第二张的间隔落在 [spawnMin, spawnMax]（允许 50ms tick 对齐）
  const t2 = h.snap().nightElapsedMs;
  h.until((x) => x.orders.length >= 3, 12000, 'third order');
  const t3 = h.snap().nightElapsedMs;
  const gap = t3 - t2;
  assert.ok(gap >= NIGHTS[0].spawnMin - DT && gap <= NIGHTS[0].spawnMax + DT, `third order gap ${gap}`);
  assert.ok(NIGHTS[0].baseRecipes.includes(h.snap().orders[2].r));
  // 不会连续两张相同菜谱（池 > 1）
  assert.notEqual(h.snap().orders[2].r, h.snap().orders[1].r);
  // 同一时刻订单 id 单调递增、互不重复
  const ids = h.snap().orders.map((o) => o.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, ids.slice().sort((a, b) => a - b));
  // 顾客对象是独立拷贝
  assert.notEqual(h.snap().orders[0].cust, first.cust);
  first.cust.n = '被篡改';
  assert.notEqual(h.snap().orders[0].cust.n, '被篡改');
});

test('队列上限：不操作时最多同时 4 张订单；顾客耐心按 50ms tick 衰减并最终超时', () => {
  const h = makeHarness({ seed: 12, recipeId: 'gyoza' });
  h.until((s) => s.orders.length >= 4, 25000, '4 active orders');
  assert.equal(h.snap().orders.length, MAX_ACTIVE);
  const ids4 = h.snap().orders.map((o) => o.id).join(',');
  // 队列满时即使下一单到点也不会超过 4 张（在没有超时/出餐腾位前）
  h.advance(2000);
  assert.equal(h.snap().orders.length, 4);
  assert.equal(h.snap().orders.map((o) => o.id).join(','), ids4, 'queue full should not add a 5th ticket');

  // 顾客耐心：每 50ms 掉 50ms（第一张在 300ms 到店）
  const before = h.snap();
  const firstBefore = before.orders[0];
  h.advance(1000);
  const after = h.snap();
  const firstAfter = orderOf(after, firstBefore.id);
  assert.ok(firstAfter);
  assert.ok(Math.abs(firstBefore.pat - firstAfter.pat - 1000) <= 1, 'patience decays with tick time');
  assert.ok(Math.abs(firstAfter.pat - (firstAfter.patMs - (after.nightElapsedMs - 300))) <= 1);

  // 一直不管它：第一张在 300 + patienceMs 超时；口碑下降、连击清零、事件带订单信息
  h.until((s) => s.expired >= 1, 40_000, 'first expiry');
  assert.ok(orderOf(h.snap(), firstBefore.id) === null, 'expired ticket removed');
  assert.equal(h.snap().expired, 1);
  assert.equal(h.snap().reputation, 4);
  assert.equal(h.snap().combo, 0);
  const expEvt = h.allEvents.find((e) => e.type === 'expire' && e.orderId === firstBefore.id);
  assert.ok(expEvt);
  assert.equal(expEvt.reputation, 4);
  assert.equal(expEvt.name, firstBefore.name);
  const tExp = h.snap().nightElapsedMs;
  assert.ok(Math.abs(tExp - (300 + RECIPES.gyoza.patienceMs)) <= 1, `expiry at ${tExp}`);
  // 超时后队列空出一个位置；下一单会补进来，但总活单数仍 ≤ 4
  assert.ok(h.snap().orders.length <= MAX_ACTIVE);
  h.advance(4000);
  assert.ok(h.snap().orders.length <= MAX_ACTIVE);
  // 有红心丢失但游戏仍在进行（除非累计到 0）
  assert.equal(h.snap().phase, 'playing');
});

/* ============================== 3. 火候 / 工位 / 双手 / 拿手 ============================== */

test('完美 / 过火 / 夹生 三档判定与首单小费：完美 ×1.5、夹生 ×0.75、过火无加成；首单都吃 1.2 快速加成', () => {
  const expected = {
    perfect: { tip: 14, perfect: true, early: false },
    ok: { tip: 10, perfect: false, early: false },
    early: { tip: 7, perfect: false, early: true },
  };
  for (const mode of ['perfect', 'ok', 'early']) {
    const h = makeHarness({ recipeId: 'gyoza', seed: 3 });
    const { id, takeEvt, serve } = serveFirstGyoza(h, mode);
    const want = expected[mode];
    assert.equal(takeEvt.quality, mode, `${mode}: server cook quality`);
    assert.equal(serve.orderId, id);
    assert.equal(serve.price, 24);
    assert.equal(serve.perfect, want.perfect, `${mode}: perfect flag`);
    assert.equal(serve.early, want.early, `${mode}: early flag`);
    assert.equal(serve.fast, true, `${mode}: first order fast`);
    assert.equal(serve.comboBefore, 0);
    assert.equal(serve.comboMult, 1);
    assert.equal(serve.tip, want.tip, `${mode}: tip = round(8 × 1.5^perfect × 1.2^fast × 0.75^early)`);
    assert.equal(serve.coins, 24 + want.tip);
    const s = h.snap();
    assert.equal(s.served, 1);
    assert.equal(s.perfectServed, want.perfect ? 1 : 0);
    assert.equal(s.combo, 1);
    assert.equal(s.maxCombo, 1);
    assert.equal(s.totalRevenue, 24 + want.tip);
    assert.equal(s.tipsTotal, want.tip);
    assert.equal(s.nightRevenue, 24 + want.tip);
    assert.equal(s.reputation, 5);
    assert.equal(s.orders.some((o) => o.id === id), false, 'served ticket removed');
    assert.equal(s.handsBusy[0], false);
    assert.equal(s.handsBusy[1], false);
    assert.equal(s.chopBusy, false);
    assert.equal(s.plateBusy, false);
  }
});

test('烧焦：超过烧焦时限未起锅 → 丢单、口碑 −1、断连击、事件 burnt，炉眼与双手释放', () => {
  const h = makeHarness({ recipeId: 'gyoza', seed: 5 });
  const first = serveFirstGyoza(h, 'perfect');
  assert.equal(h.snap().combo, 1);
  let s = h.snap();
  const second = s.orders.find((o) => o.id !== first.id);
  assert.ok(second, 'second order should exist');
  h.act(0, second.id, 'chop');
  h.advance(1400);
  assert.equal(orderOf(h.snap(), second.id).cur, 1);
  h.act(1, second.id, 'cook');
  // 不理会，让火一直烧
  h.advance(3850);
  s = h.snap();
  assert.equal(orderOf(s, second.id), null, 'burnt ticket removed');
  assert.equal(s.burnt, 1);
  assert.equal(s.reputation, 4);
  assert.equal(s.combo, 0);
  assert.equal(s.maxCombo, 1);
  assert.equal(s.mistakes, 1);
  assert.equal(s.cookUsed, 0, 'burner freed');
  assert.equal(s.handsBusy[1], false);
  const burntEvt = h.allEvents.find((e) => e.type === 'burnt');
  assert.ok(burntEvt);
  assert.equal(burntEvt.orderId, second.id);
  assert.equal(burntEvt.reputation, 4);
  assert.equal(burntEvt.name, '煎饺');
  // 事件在正好越过烧焦时刻的 tick 触发（chop 1400 + cook 3800 之后）
  // 之后仍可正常出餐：炉眼可用
  h.until((x) => x.orders.length >= 1, 6000, 'next ticket');
  const next = h.snap().orders[0];
  h.act(0, next.id, 'chop');
  h.advance(1400);
  const r = h.act(1, next.id, 'cook');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'start'));
  assert.equal(h.snap().cookUsed, 1);
});

test('炉火只认掌勺：P1 下锅/起锅被忽略；P2 下锅→起锅；工位默认只有 2 个炉眼', () => {
  const h = makeHarness({ recipeId: 'gyoza', seed: 21 });
  const ids = readyTicketsAtCook(h, 3);
  const [a, b, c] = ids;
  // P1 不能碰火
  let r = h.act(0, a, 'cook');
  assert.equal(orderOf(h.snap(), a).doing, false);
  assert.equal(r.events.length, 0, 'P1 cook must be ignored');
  // P2 连续下两口锅
  r = h.act(1, a, 'cook');
  assert.equal(orderOf(h.snap(), a).doing, true);
  assert.equal(orderOf(h.snap(), a).actor, 1);
  r = h.act(1, b, 'cook');
  assert.equal(orderOf(h.snap(), b).doing, true);
  assert.equal(h.snap().cookUsed, 2);
  assert.equal(h.snap().cookCap, 2);
  // 第三口锅被炉眼上限挡住
  r = h.act(1, c, 'cook');
  assert.equal(orderOf(h.snap(), c).doing, false);
  assert.equal(r.events.length, 0, 'third burner is full');
  assert.equal(h.snap().cookUsed, 2);
  // P1 起锅也会被忽略，锅不会被打断
  h.advance(1000);
  r = h.act(0, a, 'cook');
  assert.equal(orderOf(h.snap(), a).doing, true);
  assert.equal(orderOf(h.snap(), a).cur, 1);
  assert.equal(r.events.length, 0);
  // P2 起锅 a（在完美窗口内）→ 空出炉眼 → 起锅 b 后第三口锅可以下
  h.until((s) => {
    const o = orderOf(s, a);
    return !o || !o.doing || (o.cookElapsed || 0) >= 2000;
  }, 4000, 'a perfect window');
  r = h.act(1, a, 'cook');
  const take = r.events.find((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'take');
  assert.equal(take.quality, 'perfect');
  assert.equal(orderOf(h.snap(), a).cur, 2);
  assert.equal(h.snap().cookUsed, 1);
  // 起锅 b（b 比 a 晚 0ms 开始，此时也到窗口）→ 再下 c
  h.until((s) => {
    const o = orderOf(s, b);
    return !o || !o.doing || (o.cookElapsed || 0) >= 2000;
  }, 4000, 'b perfect window');
  r = h.act(1, b, 'cook');
  assert.equal(r.events.find((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'take').quality, 'perfect');
  assert.equal(h.snap().cookUsed, 0);
  r = h.act(1, c, 'cook');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'start'));
  assert.equal(h.snap().cookUsed, 1);
  // 炉眼对应的单都还没有出餐，但都没有烧焦（时间在窗口内）
  assert.equal(h.snap().burnt, 0);
});

test('切配台/装盘台各 1 个工位；P2 跨界切配 ×2 耗时并记 cross，完美出餐因此泡汤', () => {
  const h = makeHarness({ recipeId: 'gyoza', seed: 8 });
  h.until((s) => s.orders.length >= 2, 3000, 'two tickets');
  const [a, b] = h.snap().orders;
  // P1 开始切 a
  let r = h.act(0, a.id, 'chop');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'chop' && e.phase === 'start'));
  assert.equal(orderOf(h.snap(), a.id).dur, 1400);
  // 切配台被占：P1 自己不能再切 b；P2 跨界也不能切 b
  r = h.act(0, b.id, 'chop');
  assert.equal(orderOf(h.snap(), b.id).doing, false);
  assert.equal(r.events.length, 0);
  r = h.act(1, b.id, 'chop');
  assert.equal(orderOf(h.snap(), b.id).doing, false);
  assert.equal(r.events.length, 0, 'prep station is exclusive');
  // P1 双手被占：即使别的工位空着、别的单已经到装盘，也不能开始（这里 b 还没到装盘）
  // 等 a 切好
  h.advance(1400);
  assert.equal(orderOf(h.snap(), a.id).cur, 1);
  assert.equal(h.snap().chopBusy, false);
  assert.deepEqual(h.snap().handsBusy, [false, false]);
  // P2 跨界切 b：慢 2 倍 (2800ms)，cross=true
  r = h.act(1, b.id, 'chop');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'chop' && e.phase === 'start'));
  let ob = orderOf(h.snap(), b.id);
  assert.equal(ob.doing, true);
  assert.equal(ob.actor, 1);
  assert.equal(ob.dur, 2800);
  assert.equal(ob.cross, true);
  assert.deepEqual(h.snap().handsBusy, [false, true]);
  // 重复点击不会重开
  r = h.act(1, b.id, 'chop');
  assert.equal(r.events.length, 0);
  assert.equal(orderOf(h.snap(), b.id).cur, 0);
  // P1 在 P2 切配期间可以做拿手的事：先给 a 下锅（P2 双手被占，起锅要等 P2 手空）
  h.advance(2750);
  assert.equal(orderOf(h.snap(), b.id).doing, true, 'still chopping at 2750ms');
  h.advance(50);
  ob = orderOf(h.snap(), b.id);
  assert.equal(ob.cur, 1);
  assert.equal(ob.doing, false);
  assert.equal(ob.cross, true, 'cross flag sticks to the ticket');
  assert.deepEqual(h.snap().handsBusy, [false, false]);
});

test('双手规则：掌勺正在出餐时不能起锅/下锅；出餐结束、火候还在完美窗口内才起锅 → 依然完美', () => {
  const h = makeHarness({ recipeId: 'gyoza', seed: 13 });
  // 先做一张单到「待出餐」：a 切→煮(完美)→装盘
  h.until((s) => s.orders.length >= 1, 2000);
  const a = h.snap().orders[0].id;
  h.act(0, a, 'chop');
  h.advance(1400);
  h.act(1, a, 'cook');
  h.until((s) => {
    const o = orderOf(s, a);
    return !o || (o.cookElapsed || 0) >= 2000;
  }, 4000);
  h.act(1, a, 'cook');
  h.act(0, a, 'plate');
  h.advance(800);
  assert.equal(orderOf(h.snap(), a).cur, 3, 'ticket a ready to serve');
  // 第二张单 b：切好、下锅但不急着起
  h.until((s) => s.orders.length >= 2, 3000);
  const b = h.snap().orders.find((o) => o.id !== a).id;
  h.act(0, b, 'chop');
  h.advance(1400);
  assert.equal(orderOf(h.snap(), b).cur, 1);
  h.act(1, b, 'cook'); // b 开始煮
  // 等 b 接近完美窗口前 100ms
  h.until((s) => {
    const o = orderOf(s, b);
    return !o || !o.doing || (o.cookElapsed || 0) >= 1900;
  }, 4000);
  // P2 开始出餐 a（0.55s，占双手）
  let r = h.act(1, a, 'serve');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'serve' && e.phase === 'start'));
  assert.equal(h.snap().handsBusy[1], true);
  // 立刻试着起锅 b（此时 b 还在 1900ms 左右，即使过窗口点也被双手挡住）
  h.advance(50);
  const cookBefore = orderOf(h.snap(), b);
  assert.equal(cookBefore.cur, 1);
  r = h.act(1, b, 'cook');
  assert.equal(r.events.length, 0, 'hands busy: cannot take cook');
  assert.equal(orderOf(h.snap(), b).doing, true);
  assert.equal(orderOf(h.snap(), b).cur, 1);
  // 推进到出餐完成（合计 600ms）：a 上桌，b 仍在锅里且已过完美窗口起点但还在窗口内（2000–2600）
  h.advance(550);
  const s = h.snap();
  assert.equal(orderOf(s, a), null, 'a served');
  assert.equal(s.served, 1);
  assert.equal(s.handsBusy[1], false);
  assert.equal(s.combo, 1);
  const bNow = orderOf(s, b);
  assert.ok(bNow.doing);
  assert.ok(bNow.cookElapsed >= 2000 && bNow.cookElapsed <= 2600, `b cookElapsed=${bNow.cookElapsed}`);
  // 手空了立刻起锅 b → 仍完美
  r = h.act(1, b, 'cook');
  const take = r.events.find((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'take');
  assert.equal(take.quality, 'perfect');
  assert.equal(orderOf(h.snap(), b).perfect, true);
});

/* ============================== 4. 调味（上错） ============================== */

test('调味：上错口味扣口碑/断连击/耐心 −20% 但步骤保留；正确口味推进；非法选项安全忽略', () => {
  const h = makeHarness({ recipeId: 'fried-rice', seed: 31 });
  h.until((s) => s.orders.length >= 1, 2000);
  const id1 = h.snap().orders[0].id;
  assert.equal(h.snap().orders[0].r, 'fried-rice');

  // 第一张：正确调味 → 出餐，拿 1 连击
  let take = chopThenCook(h, id1);
  assert.equal(take.quality, 'perfect');
  let o = orderOf(h.snap(), id1);
  assert.equal(o.cur, 2);
  assert.equal(o.steps[2].a, 'season');
  assert.ok(o.steps[2].opts.length === 3);
  const req1 = o.steps[2].req;
  assert.ok(Number.isInteger(req1) && req1 >= 0 && req1 < 3);
  let r = h.act(0, id1, 'season', { opt: req1 });
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'season' && e.phase === 'done'));
  assert.equal(orderOf(h.snap(), id1).cur, 3);
  h.act(1, id1, 'serve');
  h.advance(550);
  let s = h.snap();
  assert.equal(s.served, 1);
  assert.equal(s.combo, 1);
  assert.equal(s.wrong, 0);
  const serve1 = h.allEvents.find((e) => e.type === 'serve' && e.orderId === id1);
  assert.equal(serve1.perfect, true);
  assert.equal(serve1.tip, Math.round(10 * 1.5 * 1.2)); // 18

  // 第二张：切、煮到调味步
  h.until((x) => x.orders.length >= 1, 5000, 'second ticket');
  const id2 = h.snap().orders[0].id;
  assert.notEqual(id2, id1);
  take = chopThenCook(h, id2);
  assert.equal(take.quality, 'perfect');
  o = orderOf(h.snap(), id2);
  assert.equal(o.cur, 2);
  const req2 = o.steps[2].req;
  const wrong = (req2 + 1) % 3;
  const patBefore = o.pat;
  const evBefore = h.allEvents.length;

  // 坏 opt：不是合法选项索引 → 完全忽略（不算上错、不推进、不扣耐心）
  for (const bad of [3, -1, 99, 1.5, '1', null, undefined, {}, [1], NaN]) {
    r = h.act(0, id2, 'season', { opt: bad });
    assert.equal(r.events.length, 0, `bad opt ${String(bad)} must be ignored`);
  }
  s = h.snap();
  assert.equal(orderOf(s, id2).cur, 2);
  assert.equal(s.wrong, 0);
  assert.equal(s.reputation, 5);
  assert.equal(s.combo, 1);

  // 上错：合法但不对的口味 → wrong、口碑 −1、断连击、耐心 ×0.8、步骤保留、事件带 chosen/required
  r = h.act(0, id2, 'season', { opt: wrong });
  const wrongEvt = r.events.find((e) => e.type === 'wrong');
  assert.ok(wrongEvt);
  assert.equal(wrongEvt.slot, 0);
  assert.equal(wrongEvt.orderId, id2);
  assert.equal(wrongEvt.chosen, SEASON_OPTIONS[wrong]);
  assert.equal(wrongEvt.required, SEASON_OPTIONS[req2]);
  assert.equal(wrongEvt.reputation, 4);
  s = h.snap();
  o = orderOf(s, id2);
  assert.ok(o, 'ticket survives wrong seasoning');
  assert.equal(o.cur, 2, 'season step remains');
  assert.equal(s.wrong, 1);
  assert.equal(s.reputation, 4);
  assert.equal(s.combo, 0);
  assert.equal(s.wrong, 1);
  assert.equal(o.wrong, 1);
  assert.equal(o.pat, Math.max(3000, Math.round(patBefore * 0.8)), 'patience ×0.8 (min 3000)');
  assert.equal(h.allEvents.length, evBefore + 1);

  // 再乱点别的步骤（action 与当前步骤不匹配）也不会推进/扣分
  const guardBefore = JSON.stringify({ wrong: s.wrong, rep: s.reputation, order: orderOf(s, id2) });
  r = h.act(0, id2, 'serve');
  r = h.act(1, id2, 'plate');
  r = h.act(1, id2, 'cook');
  s = h.snap();
  assert.equal(JSON.stringify({ wrong: s.wrong, rep: s.reputation, order: orderOf(s, id2) }), guardBefore);

  // 调对后继续：正确口味推进到出餐，断连后重新从 0 起算
  r = h.act(0, id2, 'season', { opt: req2 });
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'season' && e.phase === 'done'));
  assert.equal(orderOf(h.snap(), id2).cur, 3);
  h.act(1, id2, 'serve');
  h.advance(550);
  s = h.snap();
  assert.equal(s.served, 2);
  assert.equal(s.combo, 1);
  const serve2 = h.allEvents.filter((e) => e.type === 'serve').pop();
  assert.equal(serve2.orderId, id2);
  assert.equal(serve2.comboBefore, 0);
  assert.equal(serve2.comboMult, 1);
  assert.equal(serve2.perfect, true);
  assert.equal(serve2.tip, Math.round(10 * 1.5 * 1.2)); // 上错没影响这单的品质，只影响口碑/连击
  assert.equal(s.reputation, 4);
});

/* ============================== 5. 合勺 / 限定菜 ============================== */

test('合勺：必须两人在 3 秒窗口内先后按下；同一人连按无效；超时重置；手上有活不能合勺', () => {
  const h = makeHarness({ recipeId: 'special', seed: 41 });
  h.until((s) => s.orders.length >= 2, 4000, 'two tickets');
  const a = h.snap().orders[0].id;
  assert.equal(h.snap().orders[0].r, 'special');
  // 切配 → 下锅 → 起锅（完美）→ 进入 duo
  let take = chopThenCook(h, a);
  assert.equal(take.quality, 'perfect');
  let o = orderOf(h.snap(), a);
  assert.equal(o.cur, 2);
  assert.equal(o.steps[2].a, 'duo');
  assert.equal(o.duoBy, -1);
  const b = h.snap().orders.find((x) => x.id !== a);
  assert.ok(b, 'second ticket for hands-busy check');

  // P1 正在切配第二张单（手上有活）时按合勺 → 被忽略
  h.act(0, b.id, 'chop');
  assert.equal(h.snap().handsBusy[0], true);
  let r = h.act(0, a, 'duo');
  assert.equal(r.events.length, 0, 'duo requires free hands');
  assert.equal(orderOf(h.snap(), a).duoBy, -1);
  // 等 P1 切完
  h.advance(1000);
  assert.equal(h.snap().handsBusy[0], false);
  assert.equal(orderOf(h.snap(), b.id).cur, 1);

  // P1 开勺
  r = h.act(0, a, 'duo');
  let ev = r.events.find((e) => e.type === 'duo' && e.phase === 'open');
  assert.ok(ev);
  assert.equal(ev.by, 0);
  assert.equal(ev.windowMs, DUO_WINDOW_MS);
  o = orderOf(h.snap(), a);
  assert.equal(o.duoBy, 0);
  assert.ok(o.duoMs > 2800 && o.duoMs <= 3000);
  assert.equal(o.cur, 2);
  // 同一个人再按：无效（不能自己接自己的勺）
  r = h.act(0, a, 'duo');
  assert.equal(r.events.length, 0);
  assert.equal(orderOf(h.snap(), a).cur, 2);
  assert.equal(orderOf(h.snap(), a).duoBy, 0);
  // 别的动作也推不动合勺
  r = h.act(1, a, 'serve');
  assert.equal(r.events.length, 0);
  assert.equal(orderOf(h.snap(), a).cur, 2);

  // 窗口超时：合勺状态重置、步骤保留
  h.until((s) => {
    const x = orderOf(s, a);
    return !x || x.duoBy === -1;
  }, 4000, 'duo timeout');
  o = orderOf(h.snap(), a);
  assert.equal(o.cur, 2);
  assert.equal(o.duoBy, -1);
  assert.equal(o.duoMs, 0);
  assert.ok(h.allEvents.some((e) => e.type === 'duo' && e.phase === 'timeout' && e.orderId === a));

  // 换 P2 开勺（手空）→ P1 接勺 → 完成
  r = h.act(1, a, 'duo');
  ev = r.events.find((e) => e.type === 'duo' && e.phase === 'open');
  assert.ok(ev && ev.by === 1);
  assert.equal(orderOf(h.snap(), a).duoBy, 1);
  // 窗口内 P2 再按无效
  r = h.act(1, a, 'duo');
  assert.equal(r.events.length, 0);
  r = h.act(0, a, 'duo');
  const done = r.events.find((e) => e.type === 'duo' && e.phase === 'done');
  assert.ok(done);
  assert.deepEqual(done.actors, [1, 0]);
  o = orderOf(h.snap(), a);
  assert.equal(o.cur, 3);
  assert.equal(o.steps[3].a, 'serve');
  // 出餐：完美、快速；限定菜价格 58、基础小费 22 → 22 × 1.5 × 1.2 ≈ 40
  h.act(1, a, 'serve');
  h.advance(600);
  const s = h.snap();
  assert.equal(s.served, 1);
  assert.equal(s.perfectServed, 1);
  assert.equal(s.reputation, 5);
  const serve = h.allEvents.find((e) => e.type === 'serve' && e.orderId === a);
  assert.ok(serve);
  assert.equal(serve.price, 58);
  assert.equal(serve.perfect, true);
  assert.equal(serve.fast, true);
  assert.equal(serve.tip, Math.round(22 * 1.5 * 1.2)); // 40
  assert.equal(serve.coins, 98);
});

test('限定菜不会自然出现在第 1 晚；只有升级解锁后才进入第 2/3 晚菜谱池', () => {
  const h1 = makeHarness({ seed: 55 });
  h1.until((s) => s.orders.length >= 4, 25000);
  for (const o of h1.snap().orders) assert.notEqual(o.r, 'special');
  assert.ok(!NIGHTS[0].baseRecipes.includes('special'));
  assert.ok(!recipesForNight(1, true).includes('special'));
  assert.ok(!recipesForNight(2, false).includes('special'));
  assert.ok(recipesForNight(2, true).includes('special'));
  assert.ok(recipesForNight(3, true).includes('special'));
  // 解锁后，第 2 晚的开市菜谱池确实包含限定菜（真实出单再随机构成，不依赖某一张单）
  const h2 = makeHarness({ seed: 56, startUpgrades: { special: 1 }, schedules: { 1: [], 2: [], 3: [] } });
  autoPlay(h2, { cfg: { takeMode: 'perfect' }, until: (res, snap) => snap.phase === 'intermission' || res != null });
  assert.equal(h2.snap().phase, 'intermission');
  const nonSpecial = h2.snap().intermission.offers.filter((o) => o.id !== 'special').map((o) => o.id);
  h2.upgrade(0, nonSpecial[0]);
  h2.upgrade(1, nonSpecial[1]);
  h2.advance(INTERMISSION_READY_MS);
  assert.equal(h2.snap().night, 2);
  const ns2 = h2.allEvents.filter((e) => e.type === 'night-start').pop();
  assert.equal(ns2.night, 2);
  assert.deepEqual(ns2.recipes, [...NIGHTS[1].baseRecipes, 'special']);
  assert.ok(ns2.recipes.includes('special'));
});

/* ============================== 6. 随机后厨事件 ============================== */

test('事件·爆单：立即 +2 张、允许临时上限 6；超过 6 不再加；事件带 added 列表；正常队列仍受 4 限制', () => {
  const h = makeHarness({
    seed: 61,
    recipeId: 'miso',
    schedules: {
      1: [
        { at: 4500, kind: 'rush' },
        { at: 6000, kind: 'rush' },
        { at: 8000, kind: 'rush' },
      ],
      2: [],
      3: [],
    },
  });
  h.advance(4500);
  // 4500ms tick 内爆单已触发：之前的 2 张（300 / 1800） + 爆单 2 张 = 4 张
  assert.equal(h.snap().orders.length, 4);
  let ev = h.allEvents.find((e) => e.type === 'event' && e.kind === 'rush');
  assert.ok(ev);
  assert.equal(ev.label, '爆单！');
  assert.equal(ev.added.length, 2);
  assert.equal(h.snap().orders.length, 4);
  for (const id of ev.added) assert.ok(orderOf(h.snap(), id), 'rush tickets exist');
  // 6000：正常排单被 4 张上限挡住，第二波爆单加到 6
  h.advance(1500);
  assert.equal(h.snap().orders.length, 6, 'rush can push to RUSH_CAP=6');
  const rushEvts = h.allEvents.filter((e) => e.type === 'event' && e.kind === 'rush');
  assert.equal(rushEvts.length, 2);
  assert.equal(rushEvts[1].added.length, 2);
  // 8000：已到 6 张上限，第三次爆单不再加人
  h.advance(2000);
  assert.equal(h.snap().orders.length, 6);
  const rush3 = h.allEvents.filter((e) => e.type === 'event' && e.kind === 'rush')[2];
  assert.ok(rush3, 'third rush still announces event');
  assert.equal(rush3.added.length, 0);
  // 所有新增单都来自当晚池（强制 miso）
  for (const o of h.snap().orders) assert.equal(o.r, 'miso');
  // 队列 6 张时超出正常上限 4，等超时腾位后不会再自动补到 6 以上
  assert.ok(h.snap().orders.length <= RUSH_CAP);
});

test('事件·催单：随机在场订单耐心 ×0.62（保底 3500ms）、基础小费 ×1.3、urged 标记', () => {
  const h = makeHarness({
    seed: 62,
    recipeId: 'gyoza',
    schedules: { 1: [{ at: 3000, kind: 'urge' }], 2: [], 3: [] },
  });
  h.advance(2950);
  const before = h.snap();
  assert.equal(before.orders.length, 2);
  const byId = new Map(before.orders.map((o) => [o.id, o]));
  // 3000ms 触发催单（在耐心衰减前结算）
  h.advance(50);
  const s = h.snap();
  const ev = h.allEvents.find((e) => e.type === 'event' && e.kind === 'urge');
  assert.ok(ev);
  assert.equal(ev.label, '催单！');
  assert.ok(Number.isInteger(ev.orderId));
  const hit = orderOf(s, ev.orderId);
  assert.ok(hit, 'urged ticket still active');
  const prev = byId.get(ev.orderId);
  assert.equal(hit.urged, true);
  assert.equal(hit.tip, Math.round(prev.tip * 1.3), 'tip base ×1.3');
  assert.equal(hit.pat, Math.max(3500, Math.round(prev.pat * 0.62)) - DT, 'patience ×0.62, then one tick decay');
  // 其它订单未受影响（只掉一个 tick）
  for (const o of s.orders) {
    if (o.id === ev.orderId) continue;
    const p = byId.get(o.id);
    assert.equal(o.urged, false);
    assert.equal(o.tip, p.tip);
    assert.equal(o.pat, p.pat - DT);
  }
  // 事件之后出餐：小费按提高后的 tip 基础结算
  // 用机器人（完美、自动选合勺）把当前单都收掉，直到有 serve 事件
  h.until(
    (x, res) => {
      if (!h.allEvents.some((e) => e.type === 'serve' && e.orderId === ev.orderId)) {
        const plan = botPick(x, 0, {});
        if (plan) h.rawInput(0, { type: 'act', orderId: plan.oid, action: plan.action, ...(plan.opt != null ? { opt: plan.opt } : {}) });
        const planB = botPick(x, 1, {});
        if (planB) h.rawInput(1, { type: 'act', orderId: planB.oid, action: planB.action, ...(planB.opt != null ? { opt: planB.opt } : {}) });
        return false;
      }
      return true;
    },
    20000,
    'serve urged ticket',
  );
  const serve = h.allEvents.find((e) => e.type === 'serve' && e.orderId === ev.orderId);
  assert.ok(serve);
  const expectedTip = Math.max(1, Math.round(Math.round(8 * 1.3) * serve.comboMult * (serve.perfect ? 1.5 : 1) * (serve.fast ? 1.2 : 1) * (serve.early ? 0.75 : 1)));
  assert.equal(serve.tip, expectedTip, 'urged tip base flows into final tip');
});

test('事件·停电：7 秒冻结切配/火候/合勺进度但顾客耐心照掉；来电后恢复；烧焦不会在停电中发生', () => {
  const h = makeHarness({
    seed: 63,
    recipeId: 'ramen', // chop 1200 / cook 2900+800 / burn 5000 / plate 1000 / serve 600, patience 35000
    schedules: { 1: [{ at: 6000, kind: 'blackout' }], 2: [], 3: [] },
  });
  h.advance(350);
  const a = h.snap().orders[0].id;
  h.act(0, a, 'chop');
  h.advance(1200);
  assert.equal(orderOf(h.snap(), a).cur, 1);
  h.act(1, a, 'cook'); // 1550ms 下锅
  h.advance(5500 - 1550);
  assert.equal(h.snap().nightElapsedMs, 5500);
  // 第二张单（1800ms 到）由 P1 在 5500ms 开始切配
  const b = h.snap().orders.find((o) => o.id !== a).id;
  let r = h.act(0, b, 'chop');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'chop' && e.phase === 'start'));
  // 6000ms：停电开始，本 tick 所有进度冻结（但耐心还掉）
  h.advance(500);
  let s = h.snap();
  let oa = orderOf(s, a);
  let ob = orderOf(s, b);
  assert.equal(s.blackoutMs, 7000);
  assert.equal(s.nightElapsedMs, 6000);
  assert.equal(oa.cookElapsed, 4400, 'cook frozen at 6000');
  assert.equal(ob.elapsed, 450, 'chop frozen at 6000');
  assert.equal(oa.doing, true);
  assert.equal(ob.doing, true);
  assert.equal(s.burnt, 0);
  const patA = oa.pat;
  const patB = ob.pat;
  const evStart = h.allEvents.find((e) => e.type === 'event' && e.kind === 'blackout');
  assert.ok(evStart && evStart.durationMs === BLACKOUT_MS && evStart.label === '停电了！');
  // 停电中推进 3000ms：进度不动，耐心照掉
  h.advance(3000);
  s = h.snap();
  oa = orderOf(s, a);
  ob = orderOf(s, b);
  assert.equal(s.blackoutMs, 4000);
  assert.equal(oa.cookElapsed, 4400);
  assert.equal(ob.elapsed, 450);
  assert.equal(oa.pat, patA - 3000);
  assert.equal(ob.pat, patB - 3000);
  assert.equal(oa.doing, true);
  assert.equal(ob.doing, true);
  assert.equal(s.burnt, 0, 'no burn during blackout');
  assert.equal(h.allEvents.some((e) => e.type === 'burnt'), false);
  // 新动作在停电中仍然可以下单（只是进度冻结）：P2 不能起锅（手空但进度冻结不影响输入受理？起锅是即时判定，会按当前 elapsed 判定——所以这里不点）
  // 推进到停电结束（13000ms）：本 tick 先减到 0 → 来电，并开始恢复进度（+50ms）
  h.advance(4000);
  s = h.snap();
  oa = orderOf(s, a);
  ob = orderOf(s, b);
  assert.equal(s.blackoutMs, 0);
  assert.equal(s.nightElapsedMs, 13000);
  assert.equal(oa.cookElapsed, 4450, 'progress resumes on the tick blackout reaches 0');
  assert.equal(ob.elapsed, 500);
  const evEnd = h.allEvents.find((e) => e.type === 'event' && e.kind === 'blackout-end');
  assert.ok(evEnd && evEnd.label === '来电了！');
  // 恢复后：继续烧到 5000ms 才烧焦（13000 时 4450 → 约 5.5s 后），切配也会先完成
  h.advance(1000);
  s = h.snap();
  assert.equal(orderOf(s, a), null, 'ramen burns after resume');
  assert.equal(s.burnt, 1);
  assert.equal(s.reputation, 4);
  assert.equal(s.combo, 0);
  const burnt = h.allEvents.find((e) => e.type === 'burnt');
  assert.ok(burnt && burnt.orderId === a && burnt.reputation === 4);
  ob = orderOf(s, b);
  assert.ok(ob && ob.cur === 1 && ob.doing === false, 'chop completed after resume');
  // 时间顺序：blackout → blackout-end → burnt
  const idxStart = h.allEvents.indexOf(evStart);
  const idxEnd = h.allEvents.indexOf(evEnd);
  const idxBurnt = h.allEvents.indexOf(burnt);
  assert.ok(idxStart < idxEnd && idxEnd < idxBurnt);
  assert.equal(h.allEvents.some((e) => e.type === 'event' && e.kind === 'blackout' && e !== evStart), false);
});

test('事件·神秘食客：贵宾单 耐心×1.5 / 小费×2.5 / 售价×1.3 / 追加合勺；服务成功口碑 +1（上限 5），且不重复加合勺', () => {
  const h = makeHarness({
    seed: 64,
    recipeId: 'gyoza',
    schedules: { 1: [{ at: 3000, kind: 'critic' }], 2: [], 3: [] },
  });
  h.advance(350);
  const first = h.snap().orders[0].id; // 煎饺
  // 第一张：切→下锅，不理会，让它烧焦（口碑 5→4、连击清零）
  h.act(0, first, 'chop');
  h.advance(1400);
  h.act(1, first, 'cook');
  h.advance(2000); // 3750ms：第一张还在锅里，神秘食客（3000ms）已到店
  let s = h.snap();
  assert.equal(s.burnt, 0);
  const ev = h.allEvents.find((e) => e.type === 'event' && e.kind === 'critic');
  assert.ok(ev);
  assert.equal(ev.label, '神秘食客驾到！');
  const criticId = ev.orderId;
  assert.ok(Number.isInteger(criticId));
  let c = orderOf(s, criticId);
  assert.ok(c);
  assert.equal(c.vip, 'critic');
  assert.equal(c.cust.n, CRITIC.n);
  assert.equal(c.cust.i, CRITIC.i);
  assert.equal(c.r, 'gyoza');
  assert.equal(c.price, Math.round(24 * 1.3)); // 31
  assert.equal(c.tip, Math.round(8 * 2.5)); // 20
  assert.equal(c.patMs, Math.round(30000 * 1.5)); // 45000
  assert.ok(c.pat > 0 && c.pat < c.patMs, 'critic already waiting');
  assert.equal(c.steps.length, 5, 'chop, cook, plate, duo, serve');
  assert.deepEqual(c.steps.map((x) => x.a), ['chop', 'cook', 'plate', 'duo', 'serve']);
  assert.equal(c.steps[3].windowMs, DUO_WINDOW_MS);
  // 第一张继续烧：让它烧焦，制造口碑缺口，再服务神秘食客
  h.until((x) => x.burnt >= 1, 4000, 'first burns');
  s = h.snap();
  assert.equal(s.reputation, 4);
  assert.equal(s.served, 0);
  // 现在处理神秘食客（其他普通单放一边，别让口碑继续掉就行）
  // 切配（P1）
  let r = h.act(0, criticId, 'chop');
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'chop' && e.phase === 'start'));
  h.advance(1400);
  assert.equal(orderOf(h.snap(), criticId).cur, 1);
  // 下锅 / 起锅（P2 完美）
  h.act(1, criticId, 'cook');
  h.until((x) => {
    const o = orderOf(x, criticId);
    return !o || (o.cookElapsed || 0) >= 2000;
  }, 4000, 'critic cook window');
  r = h.act(1, criticId, 'cook');
  assert.equal(r.events.find((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'take').quality, 'perfect');
  assert.equal(orderOf(h.snap(), criticId).cur, 2);
  // 装盘
  h.act(0, criticId, 'plate');
  h.advance(800);
  assert.equal(orderOf(h.snap(), criticId).cur, 3);
  // 合勺：两人各一次
  h.act(0, criticId, 'duo');
  r = h.act(1, criticId, 'duo');
  assert.ok(r.events.some((e) => e.type === 'duo' && e.phase === 'done'));
  assert.equal(orderOf(h.snap(), criticId).cur, 4);
  const repBefore = h.snap().reputation;
  assert.equal(repBefore, 4);
  // 出餐
  h.act(1, criticId, 'serve');
  h.advance(550);
  s = h.snap();
  assert.equal(orderOf(s, criticId), null);
  assert.equal(s.served, 1);
  assert.equal(s.reputation, Math.min(MAX_REP, repBefore + 1), 'critic heals 1 reputation');
  assert.equal(s.reputation, 5);
  assert.equal(s.perfectServed, 1);
  const serve = h.allEvents.find((e) => e.type === 'serve' && e.orderId === criticId);
  assert.ok(serve);
  assert.equal(serve.vip, 'critic');
  assert.equal(serve.price, 31);
  assert.equal(serve.tip, Math.round(20 * 1.5 * 1.2)); // comboBefore 0, perfect, fast → 36
  assert.equal(serve.coins, 31 + 36);
  assert.equal(s.combo, 1, 'burn reset combo, first serve starts from 0');
  assert.equal(s.maxCombo, 1);

  // 不重复加合勺：限定菜（自带合勺）被神秘食客点到时，步骤里也只多一个 duo
  const h2 = makeHarness({
    seed: 65,
    recipeId: 'special',
    schedules: { 1: [{ at: 3000, kind: 'critic' }], 2: [], 3: [] },
  });
  h2.advance(3000);
  const ev2 = h2.allEvents.find((e) => e.type === 'event' && e.kind === 'critic');
  assert.ok(ev2 && Number.isInteger(ev2.orderId));
  const c2 = orderOf(h2.snap(), ev2.orderId);
  assert.ok(c2);
  assert.equal(c2.steps.filter((x) => x.a === 'duo').length, 1, 'no duplicate duo');
  assert.equal(c2.vip, 'critic');
  assert.equal(c2.patMs, Math.round(38000 * 1.5)); // 57000
  assert.equal(c2.tip, Math.round(22 * 2.5)); // 55
  assert.equal(c2.price, Math.round(58 * 1.3)); // 75
});

test('随机事件时间表（纯函数）：每晚次数/种类/时间范围/无连续重复/停电与神秘食客各≤1；可复现', () => {
  for (const nightNo of [1, 2, 3]) {
    const def = NIGHTS[nightNo - 1];
    for (let seed = 1; seed <= 150; seed += 1) {
      const list = buildEventSchedule(nightNo, seededRng(seed));
      assert.equal(list.length, def.eventCount);
      assert.deepEqual(buildEventSchedule(nightNo, seededRng(seed)), list, 'reproducible for same seed');
      let prev = null;
      let specialCount = 0;
      for (let i = 0; i < list.length; i += 1) {
        const { at, kind } = list[i];
        assert.ok(Number.isInteger(at));
        assert.ok(at >= 4000 && at <= def.ms - LAST_CALL_MS - 2500, `at ${at} out of range`);
        assert.ok(def.allowedEvents.includes(kind), `kind ${kind} not allowed night ${nightNo}`);
        assert.notEqual(kind, prev, 'no adjacent duplicates');
        if (kind === 'blackout' || kind === 'critic') specialCount += 1;
        if (i > 0) assert.ok(list[i - 1].at <= at, 'sorted ascending');
        prev = kind;
      }
      assert.ok(specialCount <= 2);
      assert.ok(list.filter((e) => e.kind === 'blackout').length <= 1);
      assert.ok(list.filter((e) => e.kind === 'critic').length <= 1);
      if (nightNo === 1) assert.equal(list.filter((e) => e.kind === 'blackout').length, 0);
    }
  }
  // 极端/坏 rng 仍返回合法时间表
  for (const rng of [() => 0, () => 0.9999999, () => 0.5, () => NaN, () => -1, () => 99, () => { throw new Error('boom'); }]) {
    for (const n of [1, 2, 3]) {
      const list = buildEventSchedule(n, rng);
      assert.equal(list.length, NIGHTS[n - 1].eventCount);
      for (const ev of list) assert.ok(NIGHTS[n - 1].allowedEvents.includes(ev.kind));
    }
  }
  // 不同 seed 产生不同时间表（至少不是全部相同）
  const sigs = new Set();
  for (let seed = 1; seed <= 30; seed += 1) sigs.add(JSON.stringify(buildEventSchedule(2, seededRng(seed))));
  assert.ok(sigs.size >= 10, 'schedule should vary by seed');
});

/* ============================== 7. 连击 / 小费 全流程 ============================== */

test('连击与小费：连续 12 单完美快速出餐，倍率按 1 → 1.25 → 1.5 → 2.0 跨档，金额逐单可复核', () => {
  const h = makeHarness({ recipeId: 'miso', seed: 71 });
  autoPlay(h, { cfg: { takeMode: 'perfect' }, until: (res, snap) => snap.served >= 12 || res != null });
  const s = h.snap();
  assert.equal(s.served, 12);
  assert.equal(s.perfectServed, 12);
  assert.equal(s.combo, 12);
  assert.equal(s.maxCombo, 12);
  assert.equal(s.comboMult, 2);
  assert.equal(s.mistakes, 0);
  assert.equal(s.reputation, 5);
  assert.equal(s.phase, 'playing');
  const serves = h.allEvents.filter((e) => e.type === 'serve');
  assert.equal(serves.length, 12);
  const expectedMult = [1, 1, 1, 1.25, 1.25, 1.25, 1.5, 1.5, 1.5, 1.5, 2, 2];
  let tips = 0;
  let revenue = 0;
  serves.forEach((ev, i) => {
    assert.equal(ev.orderId, i + 1, 'orders served in order');
    assert.equal(ev.comboBefore, i);
    assert.equal(ev.combo, i + 1);
    assert.equal(ev.comboMult, expectedMult[i], `comboMult for serve #${i + 1}`);
    assert.equal(ev.perfect, true);
    assert.equal(ev.early, false);
    assert.equal(ev.fast, true);
    assert.equal(ev.crossHelp, false);
    // 味噌汤：price 16 / tip 6；完美 ×1.5、快速 ×1.2、连击倍率
    const wantTip = Math.round(6 * expectedMult[i] * 1.5 * 1.2);
    assert.equal(ev.tip, wantTip, `tip for serve #${i + 1}`);
    assert.equal(ev.price, 16);
    assert.equal(ev.coins, 16 + wantTip);
    tips += wantTip;
    revenue += 16 + wantTip;
  });
  assert.equal(s.tipsTotal, tips);
  assert.equal(s.totalRevenue, revenue);
  assert.equal(s.nightRevenue, revenue);
  assert.equal(s.maxCombo, 12);
});

/* ============================== 8. 收工升级 ============================== */

function playToFirstIntermission(h, cfg = { takeMode: 'perfect' }) {
  const out = autoPlay(h, { cfg, until: (res, snap) => snap.phase === 'intermission' || res != null });
  assert.equal(out.result, null, 'should not finish the game before intermission');
  assert.equal(out.snap.phase, 'intermission');
  return out.snap;
}

test('收工升级：达标后进入 14 秒升级，3 张卡必含今日限定；两人各选一张都生效；选过不能改、坏 id 忽略、act 无效', () => {
  const h = makeHarness({ recipeId: 'miso', seed: 81 });
  const inter = playToFirstIntermission(h);
  assert.equal(inter.night, 1);
  assert.equal(inter.totalRevenue, inter.nightRevenue);
  assert.equal(inter.intermission.remainingMs, INTERMISSION_MS);
  assert.equal(inter.intermission.picks[0], null);
  assert.equal(inter.intermission.picks[1], null);
  assert.equal(inter.intermission.ready, false);
  assert.equal(inter.intermission.auto, false);
  const offers = inter.intermission.offers;
  assert.equal(offers.length, 3);
  assert.equal(new Set(offers.map((o) => o.id)).size, 3, 'unique offers');
  assert.ok(offers.some((o) => o.id === 'special'), '今日限定 guaranteed');
  for (const o of offers) {
    assert.ok(UPGRADES[o.id], 'valid upgrade');
    assert.equal(o.level, 0);
    assert.equal(o.maxLevel, UPGRADES[o.id].maxLevel);
    assert.equal(o.atMax, false);
    assert.ok(o.name && o.desc && o.icon);
  }
  const clearEvt = h.allEvents.find((e) => e.type === 'night-clear');
  assert.ok(clearEvt);
  assert.equal(clearEvt.night, 1);
  assert.equal(clearEvt.next, true);
  assert.equal(clearEvt.nextNight, 2);
  assert.equal(clearEvt.goal, 450);
  assert.deepEqual(clearEvt.offers, offers.map((o) => o.id));
  const n1Revenue = inter.totalRevenue;
  const n1Served = inter.served;

  // 选卡前：act 输入无效（升级阶段不接单）
  let r = h.input(0, { type: 'act', orderId: 1, action: 'chop' });
  assert.equal(r.events.length, 0);
  assert.equal(h.snap().orders.length, 0);
  // 坏 id / 不存在的卡
  r = h.upgrade(0, 'not-a-card');
  assert.equal(r.events.length, 0);
  r = h.upgrade(0, null);
  assert.equal(r.events.length, 0);
  r = h.upgrade(0, 123);
  assert.equal(r.events.length, 0);
  assert.deepEqual(h.snap().intermission.picks, [null, null]);

  // P1 选今日限定
  r = h.upgrade(0, 'special');
  let pickEvt = r.events.find((e) => e.type === 'pick');
  assert.ok(pickEvt && pickEvt.slot === 0 && pickEvt.id === 'special' && pickEvt.name === '今日限定');
  let s = h.snap();
  assert.deepEqual(s.intermission.picks, ['special', null]);
  assert.deepEqual(s.intermission.picked, [true, false]);
  assert.equal(s.intermission.ready, false);
  assert.equal(s.intermission.remainingMs, INTERMISSION_MS, 'not both picked → timer unchanged');
  assert.equal(s.upgrades.special, 0, 'upgrades apply when leaving the intermission');
  // 选过不能改
  const other = offers.find((o) => o.id !== 'special');
  r = h.upgrade(0, other.id);
  assert.equal(r.events.length, 0);
  assert.deepEqual(h.snap().intermission.picks, ['special', null]);

  // P2 选另一张
  r = h.upgrade(1, other.id);
  pickEvt = r.events.find((e) => e.type === 'pick');
  assert.ok(pickEvt && pickEvt.slot === 1 && pickEvt.id === other.id);
  const readyEvt = r.events.find((e) => e.type === 'picks-ready');
  assert.ok(readyEvt);
  s = h.snap();
  assert.deepEqual(s.intermission.picks, ['special', other.id]);
  assert.equal(s.intermission.ready, true);
  assert.equal(s.intermission.remainingMs, INTERMISSION_READY_MS);
  assert.equal(s.upgrades.special, 0, 'still not applied until the ready countdown ends');
  assert.equal(h.result(), null);

  // 1600ms 内不会切晚市；到点才应用升级并进入第 2 晚
  h.advance(INTERMISSION_READY_MS - 50);
  s = h.snap();
  assert.equal(s.phase, 'intermission');
  assert.equal(s.intermission.remainingMs, 50);
  assert.equal(s.upgrades.special, 0);
  h.advance(50);
  s = h.snap();
  assert.equal(s.phase, 'playing');
  assert.equal(s.night, 2);
  assert.equal(s.nightGoal, 820);
  assert.equal(s.nightMs, 100_000);
  assert.equal(s.remainingMs, 100_000);
  assert.equal(s.nightRevenue, 0);
  assert.equal(s.totalRevenue, n1Revenue, 'total revenue carried over');
  assert.equal(s.served, n1Served);
  assert.equal(s.reputation, 5);
  assert.equal(s.intermission, null);
  assert.equal(s.upgrades.special, 1);
  assert.equal(s.upgrades[other.id], 1);
  // 升级事件 & 夜晚事件
  const ups = h.allEvents.filter((e) => e.type === 'upgrade');
  assert.equal(ups.length, 2);
  assert.deepEqual(
    ups.map((e) => ({ slot: e.slot, id: e.id, level: e.level, auto: e.auto, fallback: e.fallback })),
    [
      { slot: 0, id: 'special', level: 1, auto: false, fallback: false },
      { slot: 1, id: other.id, level: 1, auto: false, fallback: false },
    ],
  );
  const ns2 = h.allEvents.filter((e) => e.type === 'night-start').pop();
  assert.equal(ns2.night, 2);
  assert.deepEqual(ns2.recipes, [...NIGHTS[1].baseRecipes, 'special']);
  assert.equal(ns2.goal, 820);
});

test('收工升级·超时自动补选：只选一张也会在 14 秒后进入下一晚，另一张自动补；极端情况下卡池为空也安全', () => {
  const h = makeHarness({ recipeId: 'miso', seed: 82 });
  playToFirstIntermission(h);
  const cards = h.snap().intermission.offers;
  const pickId = cards[0].id;
  h.upgrade(0, pickId);
  assert.equal(h.snap().intermission.remainingMs, INTERMISSION_MS, 'one pick does not shorten the timer');
  h.advance(13900);
  let s = h.snap();
  assert.equal(s.phase, 'intermission');
  assert.equal(s.intermission.remainingMs, 100);
  assert.equal(s.upgrades[pickId], 0);
  h.advance(100);
  s = h.snap();
  assert.equal(s.phase, 'playing');
  assert.equal(s.night, 2);
  const ups = h.allEvents.filter((e) => e.type === 'upgrade');
  assert.equal(ups.length, 2, 'both players get an upgrade even if one timed out');
  assert.equal(ups[0].slot, 0);
  assert.equal(ups[0].id, pickId);
  assert.equal(ups[0].auto, false);
  assert.equal(ups[1].slot, 1);
  assert.equal(ups[1].auto, true, 'missing pick auto-selected');
  assert.ok(ups[1].id);
  assert.equal(s.upgrades[ups[1].id] >= 1, true);
  // 选过的那张没有因为超时被改掉
  assert.equal(s.upgrades[pickId] >= 1, true);

  // 第二晚也用同样方式进入第二次升级，继续跑证明多次升级流程稳定
  autoPlay(h, { cfg: { takeMode: 'perfect' }, until: (res, snap) => snap.phase === 'intermission' || res != null });
  s = h.snap();
  assert.equal(s.phase, 'intermission');
  assert.equal(s.night, 2);
  assert.equal(s.intermission.offers.length, 3);
  assert.equal(new Set(s.intermission.offers.map((o) => o.id)).size, 3);
  // 已经满级的卡不会再出现在卡池里
  for (const o of s.intermission.offers) {
    assert.ok(s.upgrades[o.id] < UPGRADES[o.id].maxLevel, `${o.id} should not be maxed when offered`);
    assert.equal(o.atMax, false);
  }
  assert.ok(s.intermission.offers.some((o) => o.id === 'special') || s.upgrades.special >= 1, 'special offered or owned');
});

test('收工升级·同卡叠级与满级顺延：两人同选可升两级；已满级的卡第二次选择顺延到别的可用卡（fallback）', () => {
  // 找一个首轮卡池里同时有快刀（maxLevel 2）的种子：两人都选快刀 → 快刀直接 2 级
  let h = null;
  let fastCard = null;
  for (let seed = 1; seed <= 30 && !h; seed += 1) {
    const cand = makeHarness({ recipeId: 'miso', seed });
    const inter = playToFirstIntermission(cand);
    const card = inter.intermission.offers.find((o) => o.id === 'fastHands');
    if (card) {
      h = cand;
      fastCard = card;
    }
  }
  assert.ok(h, 'some seed should offer 快刀');
  h.upgrade(0, fastCard.id);
  h.upgrade(1, fastCard.id);
  h.advance(INTERMISSION_READY_MS);
  let s = h.snap();
  assert.equal(s.phase, 'playing');
  assert.equal(s.upgrades.fastHands, 2, 'two picks stack to level 2');
  let ups = h.allEvents.filter((e) => e.type === 'upgrade');
  assert.deepEqual(
    ups.map((e) => [e.slot, e.id, e.level, e.fallback, e.auto]),
    [
      [0, 'fastHands', 1, false, false],
      [1, 'fastHands', 2, false, false],
    ],
  );

  // 再找一个首轮卡池里有「加一口灶」（maxLevel 1）的种子：两人都选它 → 第一人升满，第二人顺延到别的卡
  let h2 = null;
  let burnerCard = null;
  for (let seed = 1; seed <= 40 && !h2; seed += 1) {
    const cand = makeHarness({ recipeId: 'miso', seed });
    const inter = playToFirstIntermission(cand);
    const card = inter.intermission.offers.find((o) => o.id === 'extraBurner');
    if (card) {
      h2 = cand;
      burnerCard = card;
    }
  }
  assert.ok(h2, 'some seed should offer 加一口灶');
  h2.upgrade(0, burnerCard.id);
  h2.upgrade(1, burnerCard.id);
  h2.advance(INTERMISSION_READY_MS);
  s = h2.snap();
  assert.equal(s.phase, 'playing');
  assert.equal(s.upgrades.extraBurner, 1, 'maxLevel 1 respected');
  ups = h2.allEvents.filter((e) => e.type === 'upgrade');
  assert.equal(ups.length, 2);
  assert.equal(ups[0].slot, 0);
  assert.equal(ups[0].id, 'extraBurner');
  assert.equal(ups[0].level, 1);
  assert.equal(ups[0].fallback, false);
  assert.equal(ups[1].slot, 1);
  assert.notEqual(ups[1].id, 'extraBurner', 'second pick falls back to another available card');
  assert.equal(ups[1].fallback, true);
  assert.equal(ups[1].auto, false);
  assert.equal(s.upgrades[ups[1].id] >= 1, true);
  assert.equal(s.cookCap, 3);
});

test('升级数值：快刀/旺火/加灶/招财猫/醒神茶/大份招牌 在下一单立即生效（时长、窗口、上限、价格、小费、耐心）', () => {
  const h = makeHarness({
    recipeId: 'gyoza',
    seed: 91,
    startUpgrades: { fastHands: 2, hotWok: 2, extraBurner: 1, luckyCat: 2, tea: 2, bigPortion: 2, special: 1 },
  });
  let s = h.snap();
  assert.equal(s.upgrades.fastHands, 2);
  assert.equal(s.upgrades.hotWok, 2);
  assert.equal(s.cookCap, 3);
  assert.ok(s.totalGoal === 2520);
  h.until((x) => x.orders.length >= 1, 2000);
  s = h.snap();
  const id = s.orders[0].id;
  const o = s.orders[0];
  // 醒神茶 2：耐心 ×1.3
  assert.equal(o.patMs, Math.round(30000 * 1.3));
  assert.equal(o.pat, o.patMs);
  // 大份招牌 2：售价 ×1.3（四舍五入到整数）；基础小费不变
  assert.equal(o.price, Math.round(24 * 1.3));
  assert.equal(o.price, 31);
  assert.equal(o.tip, 8);
  // 旺火 2：完美窗口 600 + 2×300 = 1200ms
  assert.equal(o.steps[1].perfectMs, 600 + 2 * 300);
  // 快刀 2：切配 1400×0.7 = 980
  let r = h.act(0, id, 'chop');
  assert.ok(r.events.some((e) => e.type === 'act' && e.phase === 'start'));
  assert.equal(orderOf(h.snap(), id).dur, 980);
  h.advance(950);
  assert.equal(orderOf(h.snap(), id).doing, true, 'still chopping at 950ms');
  h.advance(50);
  assert.equal(orderOf(h.snap(), id).cur, 1, 'chop done at 1000ms (980 rounded up to tick)');
  // 下锅，在比原版完美窗口更晚（+1000ms）的位置起锅，靠旺火仍算完美
  h.act(1, id, 'cook');
  h.until((x) => {
    const c = orderOf(x, id);
    return !c || (c.cookElapsed || 0) >= 3000;
  }, 4000, 'extended perfect window');
  let take = h.act(1, id, 'cook').events.find((e) => e.type === 'act' && e.action === 'cook' && e.phase === 'take');
  assert.equal(take.quality, 'perfect');
  assert.equal(orderOf(h.snap(), id).perfect, true);
  // 装盘 800×0.7 = 560
  h.act(0, id, 'plate');
  assert.equal(orderOf(h.snap(), id).dur, 560);
  h.advance(560);
  assert.equal(orderOf(h.snap(), id).cur, 3);
  // 出餐 550×0.7 = 385
  h.act(1, id, 'serve');
  assert.equal(orderOf(h.snap(), id).dur, 385);
  h.advance(385);
  s = h.snap();
  assert.equal(s.served, 1);
  const serve = h.allEvents.find((e) => e.type === 'serve');
  assert.ok(serve);
  assert.equal(serve.fast, true);
  assert.equal(serve.tip, Math.round(8 * 1.5 * 1.2 * 1.5), '招财猫 2：小费 ×1.5');
  assert.equal(serve.tip, 22);
  assert.equal(serve.price, 31);
  assert.equal(serve.coins, 53);
  assert.equal(s.totalRevenue, 53);
  // 特殊：限定菜在后续晚市的池子里（此处仅验证常量函数；流程在收工升级测试里覆盖）
  assert.ok(recipesForNight(2, true).includes('special'));
});

/* ============================== 9. 单晚结束 / 失败结算 / 完整通关 ============================== */

test('失败·营业额未达标：熬到 90 秒打烊、口碑还剩 1，以「未达目标」结算（不是口碑归零）', () => {
  // 复现一个故意摆烂但保住口碑的打法：前 4 单放着超时（口碑 5→1），其余全部夹生出餐。
  const h = makeHarness({
    recipeId: 'miso',
    seed: 7,
    schedules: NO_EVENTS,
  });
  // 阶段 1：什么都不做，直到 4 次超时
  autoPlay(h, { cfg: { idle: true }, until: (res, snap) => snap.expired >= 4 || res != null });
  let s = h.snap();
  assert.equal(s.expired, 4);
  assert.equal(s.reputation, 1);
  assert.equal(s.phase, 'playing');
  assert.equal(h.result(), null);
  // 阶段 2：用「夹生」出餐机器人把剩下的单都尽快收掉
  const out = autoPlay(h, { cfg: { takeMode: 'early' }, until: (res) => res != null });
  const res = out.result;
  assert.ok(res);
  assert.equal(res.winner, null);
  assert.equal(res.reason, 'goal');
  assert.equal(res.stats.coop, true);
  assert.equal(res.stats.failed, true);
  assert.equal(res.stats.cleared, false);
  assert.equal(res.stats.title, '第 1 晚 · 提前打烊');
  assert.equal(res.stats.stars, 0);
  assert.equal(res.stats.night, 1);
  assert.equal(res.stats.reputation, 1);
  assert.ok(res.stats.nightRevenue < 450, `revenue ${res.stats.nightRevenue} should be below goal`);
  assert.equal(res.stats.summary, `本晚营业额 ¥${res.stats.nightRevenue} / 目标 ¥450`);
  assert.equal(res.stats.totalRevenue, res.stats.nightRevenue);
  assert.equal(res.stats.notes[0], '已过 0 晚');
  assert.equal(res.stats.notes[1], `总营业额 ¥${res.stats.nightRevenue}`);
  assert.match(res.stats.notes[5], /^失误 4 次（烧焦 0 · 上错 0 · 超时 4）$/);
  assert.equal(res.stats.notes[6], '星级 ☆☆☆');
  assert.equal(res.stats.notes.length, 7);
  assert.ok(res.stats.notes.every((n) => typeof n === 'string' && n.length > 0 && n.length <= 64));
  // 90 秒整打烊：50ms tick × 1800
  assert.equal(h.ticks, 1800);
  assert.equal(s.phase, 'playing');
  s = h.snap();
  assert.equal(s.phase, 'over');
  assert.equal(s.over, true);
  assert.equal(s.remainingMs, 0);
  assert.equal(s.orders.length, 0);
  assert.equal(s.intermission, null);
  assert.equal(s.reputation, 1);
  // 结束后一切输入与 tick 无效
  const frozen = JSON.stringify(res);
  const frozenSnap = JSON.stringify(h.snap());
  h.input(0, { type: 'act', orderId: 1, action: 'chop' });
  h.input(1, { type: 'upgrade', id: 'special' });
  h.input(0, null);
  h.advance(2000);
  assert.equal(JSON.stringify(h.result()), frozen);
  assert.equal(JSON.stringify(h.snap()), frozenSnap);
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(res))), frozen, 'JSON round-trip');
});

test('失败·口碑耗尽：烧焦/超时把 5 颗心扣光立刻提前打烊（第 1 晚中途）', () => {
  const h = makeHarness({ recipeId: 'gyoza', seed: 15, schedules: NO_EVENTS });
  const out = autoPlay(h, { cfg: { idle: true }, until: (res) => res != null, maxTicks: 5000 });
  const res = out.result;
  assert.ok(res);
  assert.equal(res.winner, null);
  assert.equal(res.reason, 'reputation');
  assert.equal(res.stats.coop, true);
  assert.equal(res.stats.failed, true);
  assert.equal(res.stats.cleared, false);
  assert.equal(res.stats.title, '第 1 晚 · 提前打烊');
  assert.equal(res.stats.summary, '口碑耗尽，客人走光了');
  assert.equal(res.stats.reputation, 0);
  assert.equal(res.stats.expired, 5);
  assert.equal(res.stats.served, 0);
  assert.equal(res.stats.totalRevenue, 0);
  assert.equal(res.stats.stars, 0);
  assert.equal(res.stats.notes[0], '已过 0 晚');
  assert.equal(res.stats.notes[5], '失误 5 次（烧焦 0 · 上错 0 · 超时 5）');
  assert.equal(res.stats.notes[6], '星级 ☆☆☆');
  // 最后一单超时发生在第 5 次超时的那一 tick，而不是等到 90 秒
  assert.ok(h.ticks < 1500, `finished early at tick ${h.ticks}`);
  const s = h.snap();
  assert.equal(s.phase, 'over');
  assert.equal(s.reputation, 0);
  assert.equal(s.intermission, null);
  assert.ok(h.allEvents.some((e) => e.type === 'end' && e.success === false && e.reason === 'reputation'));
  // 结束后不能再操作
  h.input(0, { type: 'act', orderId: 1, action: 'chop' });
  h.advance(1000);
  assert.equal(h.result(), res);
});

test('完整通关（真实随机事件 + 真实菜谱池，机器人两人分工）：三晚全通、合作结算格式、三星与备注逐项核对', () => {
  const seed = 20261225;
  const h = makeHarness({ seed, realEvents: true });
  const out = autoPlay(h, { cfg: { takeMode: 'perfect' } });
  const res = out.result;
  assert.ok(res, 'result exists');
  assert.equal(res.winner, null);
  assert.equal(res.reason, 'cleared');
  const st = res.stats;
  assert.equal(st.coop, true);
  assert.equal(st.failed, undefined, 'cleared run must not be marked failed');
  assert.equal(Object.prototype.hasOwnProperty.call(st, 'failed'), false);
  assert.equal(st.cleared, true);
  assert.equal(st.night, 3);
  assert.equal(st.stars, 3, 'robot should earn three stars');
  assert.equal(st.title, '三星主厨 · 三晚全通');
  assert.equal(st.summary, `三晚营业额 ¥${st.totalRevenue} · 口碑 ${st.reputation}/5`);
  assert.equal(st.reputation, 5);
  assert.equal(st.totalGoal, 2520);
  assert.ok(st.totalRevenue >= Math.round(TOTAL_GOAL * THREE_STAR_RATIO), 'three-star revenue threshold');
  assert.equal(st.notes.length, 7);
  assert.equal(st.notes[0], `总营业额 ¥${st.totalRevenue}`);
  assert.equal(st.notes[1], `出餐 ${st.served} 单`);
  assert.equal(st.notes[2], `完美出餐 ${st.perfectServed} 单`);
  assert.equal(st.notes[3], `小费 ¥${st.tips}`);
  assert.equal(st.notes[4], `最高连击 ×${st.maxCombo}`);
  assert.equal(st.notes[5], `失误 ${st.mistakes} 次（烧焦 ${st.burnt} · 上错 ${st.wrong} · 超时 ${st.expired}）`);
  assert.equal(st.notes[6], '星级 ★★★');
  assert.ok(st.notes.every((n) => typeof n === 'string' && n.length > 0 && n.length <= 64));
  assert.equal(st.mistakes, st.burnt + st.wrong + st.expired);
  // 结算数值来自真实出餐事件，而不是写死的
  const serves = h.allEvents.filter((e) => e.type === 'serve');
  const ups = h.allEvents.filter((e) => e.type === 'upgrade');
  const starts = h.allEvents.filter((e) => e.type === 'night-start');
  const clears = h.allEvents.filter((e) => e.type === 'night-clear');
  assert.equal(st.served, serves.length);
  assert.ok(st.served >= 60, `robot should serve a lot, got ${st.served}`);
  assert.equal(st.perfectServed, serves.filter((e) => e.perfect).length);
  assert.equal(st.tips, serves.reduce((a, e) => a + e.tip, 0));
  assert.equal(st.totalRevenue, serves.reduce((a, e) => a + e.coins, 0));
  assert.equal(st.maxCombo, serves.reduce((m, e) => Math.max(m, e.combo), 0));
  assert.equal(st.burnt, h.allEvents.filter((e) => e.type === 'burnt').length);
  assert.equal(st.expired, h.allEvents.filter((e) => e.type === 'expire').length);
  assert.equal(st.wrong, h.allEvents.filter((e) => e.type === 'wrong').length);
  assert.equal(serves.filter((e) => e.perfect).length, st.perfectServed);
  for (const e of serves) {
    assert.ok(e.combo === e.comboBefore + 1);
    assert.equal(e.comboMult, comboMult(e.comboBefore));
    if (e.perfect) assert.equal(e.crossHelp, false);
  }
  assert.equal(starts.length, 3);
  assert.deepEqual(starts.map((e) => e.night), [1, 2, 3]);
  assert.equal(clears.length, 2);
  assert.deepEqual(clears.map((e) => e.night), [1, 2]);
  assert.equal(ups.length, 4, 'two upgrades per intermission × 2');
  assert.deepEqual(ups.map((u) => u.slot).sort(), [0, 0, 1, 1]);
  assert.ok(clears.every((e) => e.next === true && e.nextNight === e.night + 1));
  // 限定菜/真实随机事件至少覆盖到一些
  assert.ok(h.allEvents.some((e) => e.type === 'event' && e.kind !== 'blackout-end'), 'random events fired');
  // 总时长：三晚游戏时间合计 305 秒（两段 1.6s 升级倒计时不计入 playedMs）
  assert.ok(Math.abs(st.elapsedMs - 305000) <= 100, `elapsedMs=${st.elapsedMs}`);
  assert.equal(h.snap().phase, 'over');
  assert.equal(h.snap().orders.length, 0);
  assert.equal(h.snap().intermission, null);
  // App 结算层 keys 兼容 + JSON 往返
  assert.deepEqual(Object.keys(res).sort(), ['reason', 'stats', 'winner']);
  const roundTrip = JSON.parse(JSON.stringify(res));
  assert.deepEqual(roundTrip, res);
  assert.equal(roundTrip.stats.coop, true);
  assert.equal(roundTrip.stats.title, '三星主厨 · 三晚全通');
  // 结束后输入无效
  const frozen = JSON.stringify(res);
  h.input(0, { type: 'upgrade', id: 'special' });
  h.input(1, { type: 'act', orderId: 1, action: 'serve' });
  h.advance(500);
  assert.equal(JSON.stringify(h.result()), frozen);
});

test('独行侠无法通关：只有掌勺（或只有砧板）行动都过不了第一/二晚 —— 两人必须都动起来', () => {
  // 只有 P1：碰不了火，一道菜都出不了
  {
    const h = makeHarness({ seed: 1, realEvents: true });
    const out = autoPlay(h, { cfg: { solo: 0, takeMode: 'perfect' } });
    const res = out.result;
    assert.ok(res);
    assert.equal(res.stats.cleared, false);
    assert.equal(res.stats.failed, true);
    assert.equal(res.stats.served, 0, 'P1 alone can never cook');
    assert.equal(res.stats.reputation, 0);
    assert.equal(res.reason, 'reputation');
    assert.equal(res.stats.title, '第 1 晚 · 提前打烊');
    assert.equal(h.snap().reputation, 0);
  }
  // 只有 P2：能碰火但切配/装盘跨界 ×2，还要被合勺卡住；3 个种子都通不了关
  for (const seed of [1, 2, 3]) {
    const h = makeHarness({ seed, realEvents: true });
    const out = autoPlay(h, { cfg: { solo: 1, takeMode: 'perfect' } });
    const res = out.result;
    assert.ok(res, `solo P2 seed ${seed} should finish`);
    assert.equal(res.stats.cleared, false, `solo P2 seed ${seed} must not clear`);
    assert.equal(res.stats.failed, true);
    assert.ok(res.stats.title.includes('提前打烊'));
    assert.ok(res.stats.stars === 0);
    assert.ok(res.stats.mistakes >= 5 || res.stats.nightRevenue < res.stats.nightGoal);
    // 独行侠拿不到完美出餐（要么跨界、要么合勺）
    assert.equal(res.stats.perfectServed, 0);
  }
});

/* ============================== 10. 输入校验 / 快照防御性 / 可复现性 ============================== */

test('坏输入与边界：非法 slot / 坏 payload / 错误 orderId / 错误 action / 越界字段全部安全忽略且不改状态', () => {
  const h = makeHarness({ recipeId: 'gyoza', seed: 101 });
  h.until((s) => s.orders.length >= 1, 2000);
  const snap0 = JSON.stringify(h.snap());
  const events0 = h.allEvents.length;
  const id = h.snap().orders[0].id;

  // 非法 slot
  for (const badSlot of [-1, 2, 3, 0.5, '0', '1', null, undefined, NaN, Infinity, {}, [], true]) {
    for (const payload of [
      { type: 'act', orderId: id, action: 'chop' },
      { type: 'upgrade', id: 'special' },
      null,
      'x',
    ]) {
      assert.doesNotThrow(() => h.rawInput(badSlot, payload), `slot ${String(badSlot)} payload ${JSON.stringify(payload)}`);
    }
  }
  assert.equal(JSON.stringify(h.snap()), snap0, 'invalid slots must not change state');

  // 非法 payload（类型/字段/错步骤/错单号…）
  const badPayloads = [
    null,
    undefined,
    0,
    1,
    -1,
    NaN,
    true,
    false,
    '',
    'act',
    'upgrade',
    [],
    ['act'],
    { type: 'nope' },
    { type: 'ACT', orderId: id, action: 'chop' },
    { type: ' act', orderId: id, action: 'chop' },
    { type: 'act' },
    { type: 'act', orderId: id },
    { type: 'act', orderId: id, action: '' },
    { type: 'act', orderId: id, action: 'CHOP' },
    { type: 'act', orderId: id, action: ' chop' },
    { type: 'act', orderId: id, action: 1 },
    { type: 'act', orderId: id, action: null },
    { type: 'act', orderId: id, action: { a: 'chop' } },
    { type: 'act', orderId: id, action: ['chop'] },
    { type: 'act', orderId: '1', action: 'chop' },
    { type: 'act', orderId: null, action: 'chop' },
    { type: 'act', orderId: undefined, action: 'chop' },
    { type: 'act', orderId: NaN, action: 'chop' },
    { type: 'act', orderId: Infinity, action: 'chop' },
    { type: 'act', orderId: 1.5, action: 'chop' },
    { type: 'act', orderId: id + 100, action: 'chop' },
    { type: 'act', orderId: -id, action: 'chop' },
    { type: 'act', orderId: id, action: 'plate' }, // 步骤不匹配（当前是 chop）
    { type: 'act', orderId: id, action: 'serve' },
    { type: 'act', orderId: id, action: 'cook' }, // P1 不能碰火
    { type: 'act', orderId: id, action: 'season', opt: 0 }, // 步骤不匹配
    { type: 'act', orderId: id, action: 'duo' }, // 步骤不匹配
    { action: 'chop', orderId: id },
    { type: 'upgrade', id: 'special' }, // 未到升级阶段
    { type: 'upgrade', id: 'fastHands' },
    new String('act'),
    new Number(1),
    new Boolean(true),
    new Date(0),
    /act/,
    (() => { const f = () => {}; f.type = 'act'; return f; })(),
  ];
  for (const payload of badPayloads) {
    for (const slot of [0, 1]) {
      assert.doesNotThrow(() => h.rawInput(slot, payload), `payload ${String(payload)}`);
    }
  }
  assert.equal(JSON.stringify(h.snap()), snap0, 'bad payloads must not change state');
  assert.equal(h.allEvents.length, events0, 'bad payloads must not emit events');

  // 合法 action + 伪造字段：只按服务器规则走当前步骤，不认分数/价格/槽位
  let r = h.act(0, id, 'chop', {
    slot: 1,
    price: 9999,
    coins: 9999,
    tip: 9999,
    totalRevenue: 99999,
    doing: false,
    cur: 99,
    instant: true,
    combo: 100,
  });
  assert.ok(r.events.some((e) => e.type === 'act' && e.action === 'chop' && e.phase === 'start'));
  let s = h.snap();
  let o = orderOf(s, id);
  assert.equal(o.doing, true);
  assert.equal(o.actor, 0);
  assert.equal(o.cur, 0);
  assert.equal(o.price, 24);
  assert.equal(o.tip, 8);
  assert.equal(s.totalRevenue, 0);
  assert.equal(s.combo, 0);
  assert.equal(s.served, 0);
  // 伪造 orderId 指向不了别的；当前 chop 进行中，重复 chop 无效
  r = h.act(0, id, 'chop');
  assert.equal(r.events.length, 0);
  assert.equal(orderOf(h.snap(), id).doing, true);

  // 坏 tick dt 不推进时间、不改状态
  const beforeBadTick = JSON.stringify(h.snap());
  for (const badDt of [NaN, 0, -0, -1, -50, -100000, Infinity, -Infinity, '50', null, undefined, {}, [], true]) {
    assert.doesNotThrow(() => h.game.tick(badDt), `tick(${String(badDt)})`);
  }
  assert.equal(JSON.stringify(h.snap()), beforeBadTick, 'bad dt must not advance the clock');
  // 合法 tick 才推进
  h.advance(50);
  s = h.snap();
  assert.equal(s.nightElapsedMs, beforeBadTick.includes('nightElapsedMs') ? JSON.parse(beforeBadTick).nightElapsedMs + 50 : s.nightElapsedMs);
  assert.ok(orderOf(s, id).elapsed >= 50);

  // 结束后的坏输入也不抛错（用一个快速失败对局）
  const hf = makeHarness({ seed: 16 });
  autoPlay(hf, { cfg: { idle: true }, until: (res) => res != null, maxTicks: 5000 });
  assert.ok(hf.result());
  for (const payload of badPayloads) {
    assert.doesNotThrow(() => hf.rawInput(0, payload));
  }
  assert.doesNotThrow(() => hf.rawInput(-1, { type: 'act', orderId: 1, action: 'chop' }));
});

test('跨阶段输入：升级阶段 act/坏 card 无效；进行中 upgrade 无效；选择锁定后换卡/他人代选无效', () => {
  const h = makeHarness({ recipeId: 'miso', seed: 102 });
  // 进行中：upgrade 无效
  let r = h.upgrade(0, 'special');
  assert.equal(r.events.length, 0);
  assert.equal(h.snap().upgrades.special, 0);
  h.advance(350);
  const id = h.snap().orders[0].id;
  r = h.act(0, id, 'chop');
  assert.ok(r.events.length > 0);
  r = h.input(0, { type: 'act', orderId: id, action: 'chop', slot: 1 });
  assert.equal(r.events.length, 0, 'same-step double start ignored');
  // 推进到第一个升级
  playToFirstIntermission(h, { takeMode: 'perfect' });
  h.advance(100); // 升级阶段的时间在走
  let s = h.snap();
  const offers = s.intermission.offers;
  // 不存在的卡、别人的卡、非字符串
  for (const bad of ['__proto__', 'constructor', 'toString', '', 'special2', 0, 1, {}, [], undefined]) {
    r = h.upgrade(1, bad);
    assert.equal(r.events.length, 0, `upgrade id ${String(bad)} ignored`);
  }
  assert.equal(h.snap().intermission.picks[0], null);
  // P2 选一张后锁定，再换卡无效；P1 可以选同一张（受上限约束在结算时处理）
  r = h.upgrade(1, offers[1].id);
  assert.equal(r.events.filter((e) => e.type === 'pick').length, 1);
  r = h.upgrade(1, offers[2].id);
  assert.equal(r.events.length, 0);
  s = h.snap();
  assert.equal(s.intermission.picks[1], offers[1].id);
  assert.equal(s.intermission.picks[0], null);
  // 只有一个人选：倒计时不变，直到另一人选或超时
  assert.equal(s.intermission.remainingMs < INTERMISSION_MS, true, 'timer already running since entering');
  const remBefore = s.intermission.remainingMs;
  h.advance(100);
  s = h.snap();
  assert.equal(s.phase, 'intermission');
  assert.equal(s.intermission.remainingMs, remBefore - 100);
  r = h.upgrade(0, offers[0].id);
  assert.equal(r.events.filter((e) => e.type === 'picks-ready').length, 1);
  assert.equal(h.snap().intermission.remainingMs, INTERMISSION_READY_MS);
});

test('快照防御性拷贝与体积：外部改动不污染内部状态；6 张订单时快照仍然 < 8KB', () => {
  const h = makeHarness({
    seed: 111,
    schedules: {
      1: [
        { at: 4500, kind: 'rush' },
        { at: 6000, kind: 'rush' },
      ],
      2: [],
      3: [],
    },
  });
  h.advance(6100);
  let s = h.snap();
  assert.equal(s.orders.length, 6);
  const json0 = JSON.stringify(s);
  assert.ok(json0.length < 8192, `6-ticket snapshot too big: ${json0.length} bytes`);
  // 粗暴篡改快照的各层字段
  s.orders[0].price = 9999;
  s.orders[0].pat = 9999;
  s.orders[0].cust.n = '篡改';
  s.orders[0].steps[0].a = 'serve';
  if (s.orders[0].steps[1].opts) s.orders[0].steps[1].opts.push('怪味');
  s.orders.reverse();
  s.orders.push({ fake: true });
  s.upgrades.fastHands = 99;
  s.reputation = 99;
  s.nightGoal = 1;
  s.handsBusy[1] = null;
  s.intermission = { fake: true };
  const s2 = h.snap();
  assert.equal(JSON.stringify(s2), json0, 'snapshot must be a fresh defensive copy');
  // events() 返回的数组被改动也不影响队列
  const evs = h.game.events();
  evs.push({ type: 'fake' });
  assert.deepEqual(h.game.events(), []);
  const s3 = h.snap();
  assert.equal(JSON.stringify(s3), json0);
});

test('计时只认累计 tick：固定步长累计准确，wall clock / now() 再跳也不影响；rng 极值/抛错不崩', () => {
  // now() 乱跳，但 tick 只按传入 dt 累计
  let fake = 1_800_000_000_000;
  let jump = 0;
  const h = makeHarness({ seed: 121, rng: seededRng(121) });
  // makeHarness 的 now 固定 0；用 plugin 默认入口构造一个 now 乱跳的实例
  const game = plugin.create({
    rng: seededRng(122),
    now: () => {
      fake += jump;
      jump = 0;
      return fake;
    },
  });
  game.events();
  jump = 5_000_000;
  game.tick(100);
  assert.equal(game.snapshot().nightElapsedMs, 100);
  assert.equal(game.snapshot().remainingMs, 89_900);
  jump = 999_999_999;
  game.tick(50);
  assert.equal(game.snapshot().nightElapsedMs, 150);
  game.tick(0);
  game.tick(-500);
  assert.equal(game.snapshot().nightElapsedMs, 150);
  // 固定 50ms × 20 = 1000ms
  const h2 = makeHarness({ seed: 123 });
  h2.advance(1000);
  assert.equal(h2.snap().nightElapsedMs, 1000);
  assert.equal(h2.snap().remainingMs, 89_000);
  // 大 dt 也不崩（一次 5 秒：食物可能烧焦/排队，但状态仍合法）
  const h3 = makeHarness({ seed: 124 });
  h3.advance(350);
  assert.doesNotThrow(() => h3.step(5000));
  const s3 = h3.snap();
  assert.ok(Number.isFinite(s3.nightElapsedMs) && s3.nightElapsedMs >= 5350);
  assert.ok(s3.reputation >= 0 && s3.reputation <= MAX_REP);

  // rng 极值/坏 rng：创建、出单、事件时间表仍合法
  const badRngs = [
    () => 0,
    () => 0.999999,
    () => 0.5,
    () => NaN,
    () => -3,
    () => 42,
    () => Infinity,
    () => {},
    () => {
      throw new Error('rng exploded');
    },
  ];
  for (const rng of badRngs) {
    const hb = makeHarness({ rng, realEvents: true });
    hb.advance(400);
    const s = hb.snap();
    assert.equal(s.orders.length, 1, 'first order still arrives');
    const o = s.orders[0];
    assert.ok(RECIPES[o.r], 'valid recipe');
    assert.ok(o.patMs > 0 && o.pat > 0 && o.price > 0 && o.tip > 0);
    assert.ok(CUSTOMERS.some((c) => c.n === o.cust.n), 'valid customer');
    assert.equal(o.steps[o.steps.length - 1].a, 'serve');
    assert.doesNotThrow(() => hb.advance(3000));
    const s2 = hb.snap();
    assert.ok(Number.isFinite(s2.nightElapsedMs) && s2.nightElapsedMs >= 3400);
    assert.ok(s2.orders.length <= MAX_ACTIVE);
    // 机器人能正常做这局（不因坏 rng 卡死）
    const out = autoPlay(hb, { cfg: { takeMode: 'perfect' }, until: (res, snap) => snap.served >= 1 || res != null, maxTicks: 8000 });
    assert.ok(out.snap.served >= 1 || out.result != null);
  }
});

test('可复现：同 seed 的订单序列、事件时间表与完整通关结果一致；不同 seed 产生不同订单', () => {
  function snapshotOfOrders(seed) {
    const h = makeHarness({ seed });
    const seen = [];
    h.until(
      (s) => {
        for (const o of s.orders) {
          if (!seen.some((x) => x.id === o.id)) {
            seen.push({ id: o.id, r: o.r, cust: o.cust.n, c: o.cur, pat: o.pat });
          }
        }
        return seen.length >= 4;
      },
      30_000,
      'four distinct orders',
    );
    return seen;
  }
  const a = snapshotOfOrders(555);
  const b = snapshotOfOrders(555);
  const c = snapshotOfOrders(556);
  assert.deepEqual(a, b, 'same seed → same order sequence');
  assert.notDeepEqual(a, c, 'different seed → different order sequence');
  // 事件时间表一致/不同
  assert.deepEqual(buildEventSchedule(3, seededRng(77)), buildEventSchedule(3, seededRng(77)));
  assert.notDeepEqual(buildEventSchedule(3, seededRng(77)), buildEventSchedule(3, seededRng(78)));

  // 完整通关结果在固定 seed 下可复现（机器人相同策略）
  function runFull(seed) {
    const h = makeHarness({ seed, realEvents: true });
    autoPlay(h, { cfg: { takeMode: 'perfect' } });
    return JSON.stringify(h.result());
  }
  assert.equal(runFull(4242), runFull(4242));
  assert.notEqual(runFull(4242), runFull(4243));
});

test('收工升级·多种子发牌公平性：3 张不重复、均有今日限定、无满级卡、包含的卡都来自升级池', () => {
  let offeredSpecialFirst = 0;
  for (const seed of [2, 4, 6, 8, 10, 12, 14, 16, 18, 20]) {
    const h = makeHarness({ recipeId: 'miso', seed });
    const inter = playToFirstIntermission(h);
    const cards = inter.intermission.offers;
    assert.equal(cards.length, 3);
    assert.equal(new Set(cards.map((x) => x.id)).size, 3);
    assert.equal(cards.filter((x) => x.id === 'special').length, 1);
    for (const card of cards) {
      assert.ok(UPGRADE_IDS.includes(card.id));
      assert.equal(card.level, 0);
      assert.equal(card.atMax, false);
      assert.equal(card.maxLevel, UPGRADES[card.id].maxLevel);
    }
    if (cards[0].id === 'special') offeredSpecialFirst += 1;
  }
  // 限定菜不是永远固定第一位（有洗牌，10 个种子里至少出现一次非首位）
  assert.ok(offeredSpecialFirst < 10, 'offers should be shuffled across seeds');
});
