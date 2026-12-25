// 团子小窝 DUMPLING HOME — 服务端规则 / 存档 / 结算单测
// 纯内存 saveStore + 可注入 now/rng，不依赖真实计时器，也不碰正式存档。
import test from 'node:test';
import assert from 'node:assert/strict';

import plugin, {
  ACTIONS,
  AP_PER_DAY,
  CATALOG,
  DAYS_PER_WEEK,
  GAME_ID,
  HARMONY_WINDOW_MS,
  ITEMS,
  LOW_STAT,
  MEMORIES,
  NIGHT_MS,
  STAGES,
  TOTAL_WEEKS,
  WEEK_TITLES,
  stageForGrowth,
  // Season 2 新增导出
  EVENT_CARDS,
  SHOP_UPGRADES,
  SHOP_SUPPLIES,
  SHOP_DECOR,
  SHOP_CATALOG,
  PERSONALITIES,
  TALENT_IDS,
  TALENT_ENDINGS,
  TALENT_ENDING_THRESHOLD,
  TALENT_ENDING_MIN_CARE,
  ENDINGS,
  ENDING_CATALOG,
  KEEPSAKES,
  MINIGAME_ROUNDS,
  MINIGAME_ROUND_MS,
  MINIGAME_ZONE_MS,
  MINIGAME_GOOD_GRACE_MS,
  MINIGAME_PERFECT_SCORE,
  MINIGAME_GOOD_SCORE,
  MINIGAME_AP_COST,
} from '../server/games/dumpling-home.js';
import { createMemorySaveStore } from '../server/saveStore.js';

const DT = 1000 / plugin.tickRate;
const PAIR_KEY = 'pair-dumpling-test';
const NAMES = ['小桃', '小栗'];

/** 每天 6 个动作的固定脚本（两位家长各 3 个，正好用完行动力）。 */
const PLANS = {
  // 每天三对「合拍」，照顾得闪闪发光；会一路长成 软团 → 圆团 → 星团并拿到星光毕业礼。
  good: [
    [0, 'feed', 'riceball'],
    [1, 'feed', 'soup'],
    [0, 'bath', 'bubbles'],
    [1, 'bath', 'shower'],
    [0, 'play', 'yarn'],
    [1, 'play', 'peekaboo'],
  ],
  // 照顾得一样好，但每次动作都错开，不会触发合拍（默契只有每周基础值）。
  noharmony: [
    [0, 'feed', 'riceball'],
    [1, 'bath', 'bubbles'],
    [0, 'play', 'yarn'],
    [1, 'train', 'cards'],
    [0, 'walk', 'park'],
    [1, 'feed', 'soup'],
  ],
  // 只喂饭：饱食/心情/体力满，清洁见底 → 偏科，拿不到星光篇。
  feedonly: [
    [0, 'feed', 'riceball'],
    [1, 'feed', 'riceball'],
    [0, 'feed', 'riceball'],
    [1, 'feed', 'riceball'],
    [0, 'feed', 'riceball'],
    [1, 'feed', 'riceball'],
  ],
  // 只训练：成长飞快（早早星团），但四维见底 → 慢慢长大毕业礼。
  trainonly: [
    [0, 'train', 'cards'],
    [1, 'train', 'cards'],
    [0, 'train', 'cards'],
    [1, 'train', 'cards'],
    [0, 'train', 'cards'],
    [1, 'train', 'cards'],
  ],
};

function createThrowingStore() {
  return {
    get() {
      throw new Error('disk exploded');
    },
    set() {
      throw new Error('disk exploded');
    },
    delete() {
      throw new Error('disk exploded');
    },
    list() {
      throw new Error('disk exploded');
    },
  };
}

/**
 * 测试夹具：包一层插件实例，提供输入 / 推进夜晚 / 重进新实例（同一个内存存档）等便捷方法。
 */
function createHarness(options = {}) {
  const store = options.store || createMemorySaveStore();
  const pairKey = options.pairKey || PAIR_KEY;
  let storeScope;
  if (options.storeMode === 'missing') storeScope = undefined;
  else if (options.storeMode === 'throwing') storeScope = createThrowingStore();
  else if (options.storeMode === 'badset') storeScope = { get: () => null, set: () => ({ ok: false, error: '测试写入失败' }), delete: () => ({ ok: true, removed: false }) };
  else storeScope = store.scope(GAME_ID, pairKey);

  const state = {
    now: options.nowStart ?? 1_900_000_000_000,
    rngValue: options.rngValue ?? 0.99,
    rngCalls: 0,
    game: null,
  };
  const rng = options.rng || (() => {
    state.rngCalls += 1;
    return state.rngValue;
  });

  function instantiate() {
    state.game = plugin.create({
      players: (options.players || NAMES).map((name, slot) => ({ slot, name })),
      startAt: state.now,
      now: () => state.now,
      rng,
      store: storeScope,
      saveKey: pairKey,
    });
    return state.game;
  }
  instantiate();

  const h = {
    store,
    scope: storeScope,
    pairKey,
    get game() {
      return state.game;
    },
    get now() {
      return state.now;
    },
    get rngCalls() {
      return state.rngCalls;
    },
    setRngValue(v) {
      state.rngValue = v;
    },
    jump(ms) {
      state.now += ms;
    },
    reload() {
      instantiate();
      return h;
    },
    snap() {
      return state.game.snapshot();
    },
    result() {
      return state.game.result();
    },
    input(slot, payload) {
      state.game.input(slot, payload);
      return state.game.events();
    },
    tick(ms = DT) {
      state.now += ms;
      state.game.tick(ms);
      return state.game.events();
    },
    drain() {
      return state.game.events();
    },
    /** 按固定步长推进；不在睡觉状态时只推进时钟，不产生游戏事件。 */
    advance(ms) {
      const events = [];
      let elapsed = 0;
      while (elapsed < ms - 1e-9) {
        const step = Math.min(DT, ms - elapsed);
        events.push(...h.tick(step));
        elapsed += step;
      }
      return events;
    },
    advanceNight() {
      const events = [];
      let elapsed = 0;
      while (state.game.snapshot().status === 'sleeping' && elapsed < NIGHT_MS + 3000) {
        events.push(...h.tick(DT));
        elapsed += DT;
      }
      return { events, elapsed };
    },
    newGame(slot = 1, by = 0) {
      return h.input(by, { type: 'save:new', slot });
    },
    load(slot = 1, by = 0) {
      return h.input(by, { type: 'save:load', slot });
    },
    del(slot = 1, by = 0) {
      return h.input(by, { type: 'save:delete', slot });
    },
    act(slot, action, choice) {
      return h.input(slot, { type: 'act', action, choice });
    },
    sleep(slot) {
      return h.input(slot, { type: 'sleep' });
    },
  };
  return h;
}

function ofType(events, type) {
  return (events || []).filter((e) => e && e.type === type);
}

function lastOfType(events, type) {
  const list = ofType(events, type);
  return list.length ? list[list.length - 1] : null;
}

/** 用某个脚本打完一天（6 个动作 + 两人睡觉 + 夜晚动画）。weekSettle 时按参数决定是否 continue。 */
function playDay(h, plan, { continueWeek = true, skipSleep = false } = {}) {
  const events = [];
  for (const [slot, action, choice] of plan) events.push(...h.input(slot, { type: 'act', action, choice }));
  if (skipSleep) return { events, snap: h.snap() };
  events.push(...h.sleep(0));
  events.push(...h.sleep(1));
  const night = h.advanceNight();
  events.push(...night.events);
  events.push(...h.drain());
  let snap = h.snap();
  if (snap.status === 'weekSettle' && continueWeek) {
    events.push(...h.input(0, { type: 'continue' }));
    snap = h.snap();
  }
  return { events, snap };
}

/** 打一整周（7 天）；最后一天是否 continue 由 continueWeek 决定。 */
function playWeek(h, plan, { continueWeek = true, stopAtDay = DAYS_PER_WEEK } = {}) {
  const events = [];
  for (let d = 1; d <= stopAtDay; d += 1) {
    const res = playDay(h, plan, { continueWeek: continueWeek && d === stopAtDay });
    events.push(...res.events);
    if (d < stopAtDay && res.snap.status === 'weekSettle') throw new Error('周结算来得比预期早');
  }
  return { events, snap: h.snap() };
}

function playWeeks(h, plan, weeks) {
  const events = [];
  for (let w = 0; w < weeks; w += 1) {
    const isFinalWeek = w === weeks - 1 && weeks === TOTAL_WEEKS;
    const res = playWeek(h, plan, { continueWeek: !isFinalWeek });
    events.push(...res.events);
  }
  return { events, snap: h.snap() };
}

function assertSnapshotSerializable(snap, label = 'snapshot') {
  let text;
  assert.doesNotThrow(() => {
    text = JSON.stringify(snap);
  }, `${label} 应可 JSON 序列化`);
  assert.ok(text.length < 20 * 1024, `${label} 体积应 < 20KB（实际 ${text.length}）`);
  assert.deepEqual(JSON.parse(text), snap, `${label} JSON 往返应一致`);
  for (const key of ['hunger', 'clean', 'mood', 'energy']) {
    if (snap.pet) {
      const v = snap.pet[key];
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 100, `${label}.pet.${key}=${v} 应在 0..100`);
    }
  }
  if (snap.save) {
    assert.ok(snap.save.status === 'menu' || snap.save.status === 'playing', 'save.status 只能是 menu/playing');
    assert.ok(Array.isArray(snap.save.slots) && snap.save.slots.length === 3, 'save.slots 应为 3 个槽位');
  }
}

/* ========================================================================== */

test('插件元数据、初始菜单与菜单状态隔离', () => {
  const h = createHarness();
  assert.equal(plugin.id, 'dumpling-home');
  assert.equal(plugin.title, '团子小窝');
  assert.equal(GAME_ID, 'dumpling-home');
  assert.ok(plugin.tickRate >= 10 && plugin.tickRate <= 60);
  assert.equal(typeof plugin.create, 'function');

  let snap = h.snap();
  assert.equal(snap.status, 'menu');
  assert.equal(snap.pet, null);
  assert.equal(snap.week, 0);
  assert.equal(snap.save.status, 'menu');
  assert.equal(snap.save.activeSlot, null);
  assert.deepEqual(
    snap.save.slots.map((s) => [s.slot, s.empty]),
    [
      [1, true],
      [2, true],
      [3, true],
    ]
  );
  assert.equal(snap.catalog.actions.length, ACTIONS.length);
  assert.deepEqual(
    snap.catalog.actions.map((a) => a.id),
    ACTIONS.map((a) => a.id)
  );
  assert.deepEqual(
    CATALOG.actions.map((a) => a.id),
    ACTIONS.map((a) => a.id)
  );
  assert.equal(snap.players[0].name, '小桃');
  assert.equal(h.result(), null);
  assert.deepEqual(h.drain(), []);
  assertSnapshotSerializable(snap, 'menu snapshot');

  // 菜单里游戏内输入一律无效
  const ignored = [
    ...h.act(0, 'feed', 'riceball'),
    ...h.act(1, 'play', 'yarn'),
    ...h.sleep(0),
    ...h.sleep(1),
    ...h.input(0, { type: 'continue' }),
    ...h.input(1, { type: 'back-to-menu' }),
    ...h.input(0, { type: 'whatever' }),
  ];
  assert.equal(ofType(ignored, 'act').length, 0);
  assert.equal(ofType(ignored, 'sleep-start').length, 0);
  assert.equal(h.snap().status, 'menu');
  assert.equal(h.snap().pet, null);
  assert.equal(h.snap().save.activeSlot, null);
  assert.equal(h.result(), null);

  // 空槽读档：礼貌拒绝，仍在菜单
  const loadEvents = h.load(2);
  const reject = lastOfType(loadEvents, 'reject');
  assert.ok(reject, '空槽读档应 emit reject');
  assert.equal(h.snap().status, 'menu');

  // 坏输入：不抛异常、不切换状态、不产生动作
  const malformed = [
    null,
    undefined,
    'save:new',
    42,
    [],
    {},
    { type: 123 },
    { type: 'act' },
    { type: 'act', action: 'feed' },
    { type: 'act', action: 'fly', choice: 'x' },
    { type: 'act', action: 'feed', choice: 'nope' },
    { type: 'save:new' },
    { type: 'save:new', slot: 0 },
    { type: 'save:new', slot: 4 },
    { type: 'save:new', slot: 1.5 },
    { type: 'save:new', slot: -1 },
    { type: 'save:new', slot: 'abc' },
    { type: 'save:new', slot: [1] },
    { type: 'save:new', slot: true },
    { type: 'save:new', slot: null },
    { type: 'save:new', slot: { $gt: 0 } },
    { type: 'save:new', slot: '__proto__' },
    JSON.parse('{"type":"save:new","slot":0,"__proto__":{"polluted":true}}'),
    { type: 'save:load', slot: 99 },
    { type: 'save:delete', slot: 0 },
    { type: 'save:delete', slot: 'x' },
  ];
  for (const bad of malformed) {
    assert.doesNotThrow(() => h.input(0, bad), `input 不应因坏数据抛错：${JSON.stringify(bad)}`);
  }
  h.input(1, null);
  h.input(-1, { type: 'save:new', slot: 1 });
  h.input(2, { type: 'save:new', slot: 1 });
  h.input('0', { type: 'save:new', slot: 1 });
  assert.equal(h.snap().status, 'menu');
  assert.equal(h.snap().pet, null);
  assert.equal(h.snap().save.activeSlot, null);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(h.result(), null);

  // tick 在菜单里是空操作，坏 dt 也不抛
  assert.doesNotThrow(() => h.tick(16));
  assert.doesNotThrow(() => h.tick(-100));
  assert.doesNotThrow(() => h.tick(NaN));
  assert.doesNotThrow(() => h.tick(1e9));
  assert.equal(h.snap().status, 'menu');
  assertSnapshotSerializable(h.snap(), 'menu snapshot after bad input');
});

test('新建存档：初始数值、行动力、槽位摘要与自动写入', () => {
  const h = createHarness();
  const events = h.newGame(1, 1); // 由 P2 发起也可以
  const created = lastOfType(events, 'save-created');
  assert.ok(created, '新建应 emit save-created');
  assert.equal(created.slot, 1);

  const snap = h.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.save.status, 'playing');
  assert.equal(snap.save.activeSlot, 1);
  assert.ok(snap.save.savedAt > 0, '新建后应立刻自动存档');
  assert.equal(snap.week, 1);
  assert.equal(snap.day, 1);
  assert.equal(snap.weekLabel, '第 1 周 · 第 1 天');
  assert.equal(snap.stage, 1);
  assert.equal(snap.stageName, '幼团');
  assert.equal(snap.growth, 0);
  assert.deepEqual(snap.pet, { hunger: 68, clean: 72, mood: 74, energy: 70, stage: 1, stageName: '幼团', growth: 0 });
  assert.deepEqual(snap.ap, [AP_PER_DAY, AP_PER_DAY]);
  assert.deepEqual(snap.sleepReady, [false, false]);
  assert.equal(snap.coins, 2);
  assert.equal(snap.bond, 0);
  assert.equal(snap.harmonyToday, 0);
  assert.deepEqual(snap.low, []);
  assert.deepEqual(snap.feed, []);
  assert.equal(snap.last, null);
  assert.deepEqual(snap.memories, []);
  assert.deepEqual(snap.items, []);
  assert.equal(snap.pendingSettle, null);
  assert.equal(snap.final, null);
  assert.equal(snap.canSleep, false);
  assert.equal(h.result(), null);
  assert.equal(h.drain().length, 0);

  const slot1 = snap.save.slots[0];
  assert.equal(slot1.empty, false);
  assert.equal(slot1.title, '第 1 周 · 第 1 天');
  assert.equal(slot1.subtitle, '幼团 · 饱食 68 心情 74');
  assert.equal(slot1.detail, '自动存档');
  assert.ok(slot1.updatedAt > 0);
  assert.equal(snap.save.slots[1].empty, true);
  assert.equal(snap.save.slots[2].empty, true);
  assertSnapshotSerializable(snap, 'new game snapshot');

  // 存档内容：可读、可恢复、不包含临时状态
  const stored = h.scope.get(1);
  assert.ok(stored && stored.data);
  assert.equal(stored.data.v, 1);
  assert.equal(stored.data.calendar.week, 1);
  assert.equal(stored.data.calendar.day, 1);
  assert.equal(stored.data.calendar.finished, false);
  assert.equal(stored.data.pet.hunger, 68);
  assert.equal(stored.data.coins, 2);
  assert.equal(stored.data.pendingSettle, null);
  assert.equal(stored.meta.title, '第 1 周 · 第 1 天');
  assert.equal(stored.meta.subtitle, '幼团 · 饱食 68 心情 74');

  // 进行中：save:* 输入一律忽略（菜单状态隔离），不会覆盖 / 新建 / 删除
  const before = JSON.stringify(h.snap().pet);
  assert.deepEqual(h.newGame(2), []);
  assert.deepEqual(h.load(2), []);
  assert.deepEqual(h.del(1), []);
  assert.equal(h.snap().save.activeSlot, 1);
  assert.equal(h.snap().save.slots[1].empty, true);
  assert.equal(h.snap().save.slots[0].empty, false);
  assert.equal(JSON.stringify(h.snap().pet), before);
  assert.equal(h.scope.get(1).data.calendar.day, 1);

  // 另一个新实例（模拟离开重进）：进入仍是菜单，槽 1 有摘要
  const h2 = createHarness({ store: h.store });
  const menu = h2.snap();
  assert.equal(menu.status, 'menu');
  assert.equal(menu.save.status, 'menu');
  assert.equal(menu.save.activeSlot, null);
  assert.equal(menu.save.slots[0].empty, false);
  assert.equal(menu.save.slots[0].title, '第 1 周 · 第 1 天');
  assert.equal(menu.save.slots[0].subtitle, '幼团 · 饱食 68 心情 74');
  assert.equal(menu.save.slots[1].empty, true);
});

test('互动动作：五种动作 / 选项效果 / 行动力 / 事件 / 自动存档 / 坏输入', () => {
  const h = createHarness();
  h.newGame(1);

  // 行动力没用完就睡觉 → 拒绝
  const earlySleep = h.sleep(0);
  assert.equal(lastOfType(earlySleep, 'reject').code, 'ap-left');
  assert.equal(h.snap().status, 'playing');
  assert.equal(h.snap().sleepReady[0], false);

  const expect = {
    hunger: 68,
    clean: 72,
    mood: 74,
    energy: 70,
  };
  const deltas = [
    { hunger: 20, energy: 4, mood: 2 },
    { clean: 24, mood: 6, energy: -5 },
    { mood: 16, energy: -8, clean: -4 },
    { energy: -8, mood: -1 },
    { mood: 12, energy: -6, clean: -4, hunger: -5 },
    { hunger: 15, energy: 8, mood: 3, clean: -2 },
  ];
  const plan = [
    [0, 'feed', 'riceball', 1],
    [1, 'bath', 'bubbles', 1],
    [0, 'play', 'yarn', 2],
    [1, 'train', 'cards', 3],
    [0, 'walk', 'park', 2],
    [1, 'feed', 'soup', 1],
  ];
  let expectedGrowth = 0;
  const apBefore = [
    [3, 3],
    [2, 3],
    [2, 2],
    [1, 2],
    [1, 1],
    [0, 1],
    [0, 0],
  ];

  plan.forEach(([slot, action, choice, growth], i) => {
    const events = h.act(slot, action, choice);
    const act = lastOfType(events, 'act');
    assert.ok(act, `第 ${i + 1} 个动作应 emit act`);
    assert.equal(act.by, slot);
    assert.equal(act.action, action);
    assert.equal(act.choice, choice);
    assert.equal(act.harmony, false, '本脚本动作全部错开，不应触发合拍');
    assert.equal(act.coinGain, 0);
    assert.equal(act.growth, growth);
    assert.equal(act.at.week, 1);
    assert.equal(act.at.day, 1);
    assert.equal(typeof act.text, 'string');
    assert.ok(act.text.length > 4);
    assert.equal(act.byName, NAMES[slot]);
    expectedGrowth += growth;
    assert.equal(act.growthTotal, expectedGrowth);

    // 数值变化（含 100 上限的实际增量）与手动计算一致
    const actualDelta = {};
    for (const key of Object.keys(deltas[i])) {
      const raw = deltas[i][key];
      const next = Math.max(0, Math.min(100, expect[key] + raw));
      const d = next - expect[key];
      expect[key] = next;
      if (d !== 0) actualDelta[key] = d;
    }
    assert.deepEqual(act.effects, actualDelta, `${action}/${choice} 的实际增量`);
    assert.deepEqual(act.stats, { ...expect });
    const snap = h.snap();
    assert.deepEqual(snap.pet && { hunger: snap.pet.hunger, clean: snap.pet.clean, mood: snap.pet.mood, energy: snap.pet.energy }, { ...expect });
    assert.deepEqual(snap.ap, apBefore[i + 1]);
    assert.equal(snap.growth, expectedGrowth);
    assert.equal(snap.coins, 2);
    assert.equal(snap.bond, 0);
    assert.equal(snap.feed.length, i + 1);
    assert.equal(snap.feed[i].by, slot);
    assert.equal(snap.feed[i].action, action);
    assert.equal(snap.feed[i].choiceLabel, CATALOG.actions.find((a) => a.id === action).choices.find((c) => c.id === choice).label);
    assert.equal(snap.last.id, act.id);
    assert.equal(snap.last.by, slot);
    assert.equal(snap.save.slots[0].subtitle, `幼团 · 饱食 ${expect.hunger} 心情 ${expect.mood}`);

    // 每次动作后立刻写盘
    const stored = h.scope.get(1);
    assert.equal(stored.data.pet.hunger, expect.hunger);
    assert.equal(stored.data.pet.clean, expect.clean);
    assert.equal(stored.data.pet.mood, expect.mood);
    assert.equal(stored.data.pet.energy, expect.energy);
    assert.equal(stored.data.ap[slot], apBefore[i + 1][slot]);
    assert.equal(stored.data.feed.length, i + 1);
    assert.ok(h.snap().save.savedAt > 0);
  });

  let snap = h.snap();
  assert.deepEqual(snap.pet && { hunger: snap.pet.hunger, clean: snap.pet.clean, mood: snap.pet.mood, energy: snap.pet.energy }, { hunger: 98, clean: 86, mood: 100, energy: 55 });
  assert.equal(snap.canSleep, true);
  assert.equal(snap.growth, 10);
  assert.equal(snap.harmonyToday, 0);
  assert.deepEqual(snap.ap, [0, 0]);
  assert.equal(snap.low.includes('energy'), false);
  assertSnapshotSerializable(snap, 'after actions');

  // 行动力用完后继续互动 → 拒绝，数值/动态/存档不变
  const rejected = h.act(0, 'feed', 'riceball');
  const reject = lastOfType(rejected, 'reject');
  assert.equal(reject.code, 'no-ap');
  assert.equal(reject.by, 0);
  assert.equal(ofType(rejected, 'act').length, 0);
  assert.equal(h.snap().feed.length, 6);
  assert.equal(h.snap().pet.hunger, 98);
  assert.equal(h.scope.get(1).data.feed.length, 6);

  // 未知动作 / 选项 / 坏负载：静默忽略且不消耗行动力（换一个玩家来验证）
  const h2 = createHarness();
  h2.newGame(1);
  const badBefore = JSON.stringify(h2.snap().pet);
  const badPayloads = [
    { type: 'act' },
    { type: 'act', action: 'dance', choice: 'x' },
    { type: 'act', action: 'feed', choice: 'none' },
    { type: 'act', action: 'feed' },
    { type: 'act', action: null, choice: null },
    { type: 'act', action: { toString: () => 'feed' }, choice: 'riceball' },
    { type: 'act', action: 'feed', choice: ['riceball'] },
    { type: 'act', action: 'x'.repeat(100000), choice: 'y'.repeat(100000) },
    { type: 'act', action: 'feed ', choice: 'riceball' },
  ];
  for (const payload of badPayloads) {
    const evs = h2.input(1, payload);
    assert.equal(ofType(evs, 'act').length, 0, `坏负载不应生效：${JSON.stringify(payload).slice(0, 60)}`);
  }
  assert.equal(JSON.stringify(h2.snap().pet), badBefore);
  assert.deepEqual(h2.snap().ap, [3, 3]);
  assert.equal(h2.snap().feed.length, 0);
  assert.equal(h2.scope.get(1).data.ap[1], 3);
  // 无效 slot 的 input 被忽略
  const slotBefore = JSON.stringify(h2.snap().pet);
  h2.input(2, { type: 'act', action: 'feed', choice: 'riceball' });
  h2.input(-1, { type: 'act', action: 'feed', choice: 'riceball' });
  h2.input('0', { type: 'act', action: 'feed', choice: 'riceball' });
  assert.equal(JSON.stringify(h2.snap().pet), slotBefore);
  assert.deepEqual(h2.snap().ap, [3, 3]);
});

test('金币与付费选项、散步捡金币（rng 可复现）', () => {
  const h = createHarness();
  h.newGame(1);
  // 初始 2 金币，星星布丁花 2
  let evs = h.act(0, 'feed', 'pudding');
  let act = lastOfType(evs, 'act');
  assert.equal(act.cost, 2);
  assert.equal(h.snap().coins, 0);
  assert.equal(h.snap().growth, 2);
  assert.equal(h.snap().pet.hunger, 78);
  assert.equal(h.snap().pet.mood, 88);
  // 没金币再点付费选项 → 拒绝、不扣行动力
  evs = h.act(1, 'feed', 'pudding');
  let reject = lastOfType(evs, 'reject');
  assert.equal(reject.code, 'no-coins');
  assert.equal(reject.by, 1);
  assert.equal(h.snap().coins, 0);
  assert.deepEqual(h.snap().ap, [2, 3]);
  // 免费选项仍然可用
  evs = h.act(1, 'feed', 'riceball');
  assert.ok(lastOfType(evs, 'act'));
  assert.deepEqual(h.snap().ap, [2, 2]);
  assert.equal(h.snap().coins, 0);

  // 散步捡金币：rng=0 必捡
  const h2 = createHarness({ rngValue: 0.0 });
  h2.newGame(1);
  evs = h2.act(0, 'walk', 'park');
  act = lastOfType(evs, 'act');
  assert.equal(act.coinGain, 1);
  assert.equal(h2.snap().coins, 3);
  assert.equal(h2.snap().feed[0].coinGain, 1);
  assert.equal(h2.scope.get(1).data.weekLog.coinGain, 1);
  assert.equal(h2.rngCalls, 1);
  // rng=0.5：park(0.35) 不捡，sunset(0.2) 不捡；rng=0.1：sunset 捡
  h2.setRngValue(0.5);
  evs = h2.act(1, 'walk', 'park');
  assert.equal(lastOfType(evs, 'act').coinGain, 0);
  h2.setRngValue(0.1);
  evs = h2.act(0, 'walk', 'sunset');
  assert.equal(lastOfType(evs, 'act').coinGain, 1);
  assert.equal(h2.snap().coins, 4);
  // 付费夜市灯会不参与捡金币
  evs = h2.act(1, 'walk', 'festival');
  act = lastOfType(evs, 'act');
  assert.equal(act.coinGain, 0);
  assert.equal(h2.snap().coins, 2);
  assert.equal(act.cost, 2);
  assert.equal(h2.rngCalls, 3, '只有带 findCoin 的选项才消耗 rng');
});

test('合拍规则：同一动作接力、去重、时间窗、每日上限与过夜重置', () => {
  const h = createHarness();
  h.newGame(1);

  // P1 喂饭 → P2 喂饭：合拍 +1 默契、+3 心情、+1 成长
  let evs = h.act(0, 'feed', 'riceball');
  assert.equal(lastOfType(evs, 'act').harmony, false);
  evs = h.act(1, 'feed', 'riceball');
  let act = lastOfType(evs, 'act');
  assert.equal(act.harmony, true);
  assert.equal(act.bond, 1);
  assert.equal(act.harmonyToday, 1);
  assert.equal(act.growth, 2, '基础成长 1 + 合拍 1');
  assert.equal(act.effects.mood, 5, '基础 +2 与合拍 +3');
  assert.equal(h.snap().bond, 1);
  assert.deepEqual(h.snap().ap, [2, 2]);

  // P2 再喂一次：P1 上一条已被配对，不重复合拍
  evs = h.act(1, 'feed', 'riceball');
  act = lastOfType(evs, 'act');
  assert.equal(act.harmony, false);
  assert.equal(h.snap().bond, 1);
  assert.equal(h.snap().harmonyToday, 1);
  // P1 再喂：搭档（P2）最近一次喂饭尚未配对 → 再次合拍
  evs = h.act(0, 'feed', 'riceball');
  act = lastOfType(evs, 'act');
  assert.equal(act.harmony, true);
  assert.equal(h.snap().bond, 2);
  assert.equal(h.snap().harmonyToday, 2);
  // P2 换动作，P1 跟同一动作 → 第 3 次合拍
  evs = h.act(1, 'play', 'yarn');
  assert.equal(lastOfType(evs, 'act').harmony, false);
  evs = h.act(0, 'play', 'yarn');
  act = lastOfType(evs, 'act');
  assert.equal(act.harmony, true);
  assert.equal(h.snap().bond, 3);
  assert.equal(h.snap().harmonyToday, 3);
  assert.deepEqual(h.snap().ap, [0, 0]);
  assert.equal(h.snap().feed.filter((f) => f.harmony).length, 3);

  // 不同动作不触发合拍
  const hDiff = createHarness();
  hDiff.newGame(1);
  hDiff.act(0, 'feed', 'riceball');
  evs = hDiff.act(1, 'bath', 'bubbles');
  assert.equal(lastOfType(evs, 'act').harmony, false);
  assert.equal(hDiff.snap().bond, 0);

  // 超过时间窗不触发合拍
  const hLate = createHarness();
  hLate.newGame(1);
  hLate.act(0, 'feed', 'riceball');
  hLate.jump(HARMONY_WINDOW_MS + 1000);
  evs = hLate.act(1, 'feed', 'riceball');
  assert.equal(lastOfType(evs, 'act').harmony, false);
  assert.equal(hLate.snap().bond, 0);
  // 时间窗内（最后 1 秒）仍可合拍
  const hEdge = createHarness();
  hEdge.newGame(1);
  hEdge.act(0, 'feed', 'riceball');
  hEdge.jump(HARMONY_WINDOW_MS - 1000);
  evs = hEdge.act(1, 'feed', 'riceball');
  assert.equal(lastOfType(evs, 'act').harmony, true);

  // 过夜后今日合拍清零，最后动作也清空；新的一天重新配对
  h.sleep(0);
  evs = h.sleep(1);
  const night = h.advanceNight();
  assert.equal(h.snap().status, 'playing');
  assert.equal(h.snap().harmonyToday, 0);
  assert.equal(h.snap().day, 2);
  evs = h.act(0, 'feed', 'riceball');
  assert.equal(lastOfType(evs, 'act').harmony, false, '新的一天不能和昨天的动作合拍');
});

test('过夜：两人一起睡觉、夜晚动画、第二天重置、普通日不弹结算', () => {
  const h = createHarness();
  h.newGame(1);
  // 用 6 个错开动作把行动力用完：无合拍
  const plan = PLANS.noharmony;
  const events = [];
  for (const [slot, action, choice] of plan) events.push(...h.act(slot, action, choice));
  let snap = h.snap();
  assert.deepEqual(snap.pet && { hunger: snap.pet.hunger, clean: snap.pet.clean, mood: snap.pet.mood, energy: snap.pet.energy }, { hunger: 98, clean: 86, mood: 100, energy: 55 });
  assert.equal(snap.canSleep, true);
  const savedBefore = snap.save.savedAt;
  const beforeDay = snap.day;

  // 只有一人点睡觉：进入等待，不推进
  let evs = h.sleep(1);
  let ready = lastOfType(evs, 'sleep-ready');
  assert.equal(ready.by, 1);
  assert.deepEqual(ready.sleepReady, [false, true]);
  assert.equal(ready.both, false);
  assert.equal(h.snap().status, 'playing');
  assert.deepEqual(h.snap().sleepReady, [false, true]);
  // 重复点：不重复 emit
  assert.deepEqual(h.sleep(1), []);
  // 等待期间另一人还能行动？这里行动力已用完，act 会被 no-ap 拒绝
  assert.equal(lastOfType(h.act(0, 'feed', 'riceball'), 'reject').code, 'no-ap');

  // 第二人点睡觉 → 进入夜晚
  evs = h.sleep(0);
  ready = lastOfType(evs, 'sleep-ready');
  assert.equal(ready.both, true);
  const start = lastOfType(evs, 'sleep-start');
  assert.ok(start, '两人都盖好被子应 emit sleep-start');
  assert.equal(start.kind, 'day');
  assert.equal(start.from.week, 1);
  assert.equal(start.from.day, 1);
  assert.equal(start.to.week, 1);
  assert.equal(start.to.day, 2);
  assert.deepEqual(start.overnight, { hunger: -10, clean: -6, mood: -2, energy: 30 });
  assert.equal(ofType(evs, 'week-clear').length, 0);
  assert.equal(ofType(evs, 'day-start').length, 0, 'day-start 要等夜晚动画结束');

  snap = h.snap();
  assert.equal(snap.status, 'sleeping');
  assert.ok(snap.sleepLeftMs > 0 && snap.sleepLeftMs <= NIGHT_MS);
  assert.equal(snap.day, 2, '日历立即翻页，但画面仍是夜晚');
  assert.deepEqual(snap.ap, [3, 3], '新一天的行动力随存档一起恢复，但夜晚期间不能操作');
  // 夜晚期间：任何动作 / 继续 / 再睡都被安全拒绝或忽略
  let evsSleeping = h.act(0, 'feed', 'riceball');
  assert.equal(lastOfType(evsSleeping, 'reject').code, 'sleeping');
  assert.deepEqual(h.input(0, { type: 'continue' }), []);
  assert.deepEqual(h.sleep(0), []);
  assert.equal(h.snap().feed.length, 6);

  // 夜晚时长由 tick 累计驱动：不到 NIGHT_MS 不结束
  let elapsed = 0;
  while (elapsed + DT < NIGHT_MS - 1) {
    const evsTick = h.tick(DT);
    elapsed += DT;
    assert.equal(h.snap().status, 'sleeping', `夜晚 ${elapsed}ms 时仍应睡觉`);
    assert.equal(ofType(evsTick, 'day-start').length, 0);
  }
  // 过夜后写盘：存档已是第二天 + 过夜后的数值，且存档发生在夜晚结束前
  const storedNight = h.scope.get(1).data;
  assert.equal(storedNight.calendar.day, 2);
  assert.equal(storedNight.pet.hunger, 88);
  assert.equal(storedNight.pet.clean, 80);
  assert.equal(storedNight.pet.mood, 98);
  assert.equal(storedNight.pet.energy, 85);
  assert.deepEqual(storedNight.ap, [3, 3]);
  assert.equal(storedNight.pendingSettle, null);

  const rest = h.advanceNight();
  const dayStart = lastOfType(rest.events, 'day-start');
  assert.ok(dayStart, '夜晚结束应 emit day-start');
  assert.equal(dayStart.week, 1);
  assert.equal(dayStart.day, 2);
  assert.equal(dayStart.from.day, 1);
  assert.deepEqual(dayStart.overnight, { hunger: -10, clean: -6, mood: -2, energy: 30 });
  assert.equal(ofType(rest.events, 'week-clear').length, 0);
  assert.equal(ofType(rest.events, 'graduation').length, 0);
  assert.equal(h.result(), null);

  snap = h.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.week, 1);
  assert.equal(snap.day, 2);
  assert.equal(snap.weekLabel, '第 1 周 · 第 2 天');
  assert.deepEqual(snap.pet && { hunger: snap.pet.hunger, clean: snap.pet.clean, mood: snap.pet.mood, energy: snap.pet.energy }, { hunger: 88, clean: 80, mood: 98, energy: 85 });
  assert.deepEqual(snap.ap, [3, 3], '新的一天恢复 3 点行动力');
  assert.deepEqual(snap.sleepReady, [false, false]);
  assert.equal(snap.sleepLeftMs, 0);
  assert.equal(snap.save.slots[0].title, '第 1 周 · 第 2 天');
  assert.equal(snap.save.slots[0].subtitle, '幼团 · 饱食 88 心情 98');
  assert.equal(snap.save.slots[0].detail, '自动存档');
  assert.ok(snap.save.savedAt >= savedBefore);
  assert.equal(h.scope.get(1).data.calendar.day, 2);
  assert.equal(h.scope.get(1).data.ap[0], 3);
  assert.equal(beforeDay, 1);

  // 新的一天可以继续互动
  evs = h.act(0, 'feed', 'riceball');
  const nextDayAct = lastOfType(evs, 'act');
  assert.ok(nextDayAct);
  assert.equal(nextDayAct.at.day, 2);
  assert.equal(h.snap().ap[0], 2);

  // 普通日睡觉不会产生任何结果（App 不弹结算层）
  assert.equal(h.result(), null);
  assert.equal(ofType(rest.events, 'week-clear').length, 0);
});

test('周结算（第 1 周）：成长、奖励、写盘、待确认、继续下一周', () => {
  const h = createHarness();
  h.newGame(1);
  // 前 6 天：正常过夜，不应弹周结算；第 7 天结算
  const firstSix = playWeek(h, PLANS.good, { stopAtDay: DAYS_PER_WEEK - 1 });
  assert.equal(firstSix.snap.status, 'playing');
  assert.equal(firstSix.snap.week, 1);
  assert.equal(firstSix.snap.day, 7);
  assert.equal(firstSix.snap.stage, 1, '阶段只在周末结算时更新');
  assert.equal(firstSix.snap.growth, 66, '前 6 天 11×6');
  assert.equal(ofType(firstSix.events, 'week-clear').length, 0);
  assert.equal(ofType(firstSix.events, 'day-start').length, 6);
  assert.equal(h.result(), null);

  // 第 7 天
  const day7 = playDay(h, PLANS.good, { continueWeek: false });
  const sleepStart = lastOfType(day7.events, 'sleep-start');
  assert.equal(sleepStart.kind, 'week');
  assert.equal(sleepStart.from.day, 7);
  assert.equal(sleepStart.to.week, 2);
  assert.equal(sleepStart.to.day, 1);
  assert.equal(ofType(day7.events, 'week-clear').length, 1, '周结算应 emit week-clear');
  assert.equal(ofType(day7.events, 'day-start').length, 0);
  assert.equal(ofType(day7.events, 'graduation').length, 0);
  const weekClear = lastOfType(day7.events, 'week-clear');
  assert.equal(weekClear.coop, true);
  assert.equal(weekClear.week, 1);
  assert.equal(weekClear.title, '第 1 周 · 软软的一周');
  assert.equal(weekClear.title, WEEK_TITLES[1]);
  assert.equal(typeof weekClear.summary, 'string');
  assert.ok(weekClear.summary.length > 10);
  assert.deepEqual(weekClear.notes, [
    '团子成长为 软团',
    '饱食 90 · 清洁 90 · 心情 98 · 体力 100',
    '本周平均照顾分 95 · 闪闪发光',
    '本周合拍 21 次 · 默契 +25（累计 25）',
    '零花钱 +8（共 10 枚）',
    '解锁回忆「第一声「咕噜」」',
    '添置新家具「星星小夜灯」',
  ]);
  assert.equal(weekClear.stage, '软团');
  assert.equal(weekClear.stageUp, true);
  assert.equal(weekClear.careAvg, 95);
  assert.equal(weekClear.tier, 3);
  assert.equal(weekClear.coins, 10);
  assert.equal(weekClear.bond, 25);
  assert.equal(weekClear.harmonyWeek, 21);
  assert.equal(weekClear.growth, 90);
  assert.equal(weekClear.favorite, 'play');
  assert.equal(weekClear.memory.title, '第一声「咕噜」');
  assert.equal(weekClear.item.id, 'nightlight');
  assert.equal(h.result(), null, '第 1 周结算不走 result()');

  let snap = h.snap();
  assert.equal(snap.status, 'weekSettle');
  assert.equal(snap.week, 2, '日历已翻到下一周');
  assert.equal(snap.day, 1);
  assert.equal(snap.stage, 2);
  assert.equal(snap.stageName, '软团');
  assert.equal(snap.growth, 90);
  assert.equal(snap.coins, 10);
  assert.equal(snap.bond, 25);
  assert.equal(snap.pet.hunger, 90);
  assert.equal(snap.pet.clean, 90);
  assert.equal(snap.pet.mood, 98);
  assert.equal(snap.pet.energy, 100);
  assert.deepEqual(snap.ap, [3, 3]);
  assert.deepEqual(snap.sleepReady, [false, false]);
  assert.equal(snap.items.length, 1);
  assert.equal(snap.items[0], 'nightlight');
  assert.equal(snap.memories.length, 1);
  assert.equal(snap.memories[0].id, 'mem-week1');
  assert.equal(snap.memories[0].title, '第一声「咕噜」');
  assert.equal(snap.pendingSettle.title, '第 1 周 · 软软的一周');
  assert.equal(snap.pendingSettle.coop, true);
  assert.deepEqual(snap.pendingSettle.notes, weekClear.notes);
  assert.equal(snap.canSleep, false);
  assert.equal(snap.save.status, 'playing', '周结算属于 playing 内部状态');
  assert.equal(snap.save.activeSlot, 1);
  assert.equal(snap.save.slots[0].title, '第 2 周 · 第 1 天');
  assert.equal(snap.save.slots[0].subtitle, '软团 · 饱食 90 心情 98');
  assert.equal(snap.save.slots[0].detail, '周结算 · 等你回来确认');
  assert.ok(snap.save.savedAt > 0);
  assertSnapshotSerializable(snap, 'weekSettle snapshot');

  // 周结算时存档已写盘（待确认状态、奖励、阶段、下一周日期都在）
  const stored = h.scope.get(1).data;
  assert.equal(stored.calendar.week, 2);
  assert.equal(stored.calendar.day, 1);
  assert.equal(stored.calendar.settledWeeks, 1);
  assert.equal(stored.calendar.finished, false);
  assert.equal(stored.pet.stage, 2);
  assert.equal(stored.pet.growth, 90);
  assert.equal(stored.coins, 10);
  assert.equal(stored.bond, 25);
  assert.deepEqual(stored.items, ['nightlight']);
  assert.deepEqual(stored.memories, ['mem-week1']);
  assert.equal(stored.pendingSettle.title, '第 1 周 · 软软的一周');
  assert.equal(stored.weekLog.careDays, 0, '下一周的周日志已重置');
  assert.equal(stored.weekLog.harmony, 0);
  assert.deepEqual(stored.ap, [3, 3]);
  assert.equal(h.scope.get(1).meta.detail, '周结算 · 等你回来确认');

  // 周结算层期间：动作 / 睡觉 / 存档菜单输入都被安全挡住；result 仍为 null
  let evs = h.act(0, 'feed', 'riceball');
  assert.equal(lastOfType(evs, 'reject').code, 'week-settle');
  assert.deepEqual(h.sleep(0), []);
  assert.deepEqual(h.newGame(2), []);
  assert.deepEqual(h.load(2), []);
  assert.deepEqual(h.del(1), []);
  assert.equal(h.snap().status, 'weekSettle');
  assert.deepEqual(h.snap().ap, [3, 3]);
  assert.equal(h.result(), null);
  // 周结算时 tick 不改变任何东西
  for (let i = 0; i < 20; i += 1) assert.deepEqual(h.tick(DT), []);
  assert.equal(h.snap().status, 'weekSettle');

  // 任意一位家长点继续 → 回到 playing
  evs = h.input(1, { type: 'continue' });
  const cont = lastOfType(evs, 'week-continue');
  assert.ok(cont);
  assert.equal(cont.week, 1);
  assert.equal(cont.by, 1);
  snap = h.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.week, 2);
  assert.equal(snap.day, 1);
  assert.equal(snap.pendingSettle, null);
  assert.deepEqual(snap.ap, [3, 3]);
  assert.equal(snap.save.slots[0].detail, '自动存档');
  assert.equal(h.scope.get(1).data.pendingSettle, null);
  assert.equal(h.scope.get(1).meta.detail, '自动存档');
  assert.equal(h.result(), null);
  // 多余的 continue 被忽略
  assert.deepEqual(h.input(0, { type: 'continue' }), []);
  // 新的一周可以继续互动并触发合拍
  evs = h.act(0, 'feed', 'riceball');
  assert.equal(lastOfType(evs, 'act').at.week, 2);
  evs = h.act(1, 'feed', 'riceball');
  assert.equal(lastOfType(evs, 'act').harmony, true);
  assert.equal(h.snap().bond, 26);
});

test('四周养成：阶段 软团→圆团→星团，第 4 周毕业礼与 result() 格式', () => {
  const h = createHarness();
  h.newGame(1);

  // 第 1 周
  let res = playWeek(h, PLANS.good, { continueWeek: false });
  assert.equal(h.snap().status, 'weekSettle');
  assert.equal(h.snap().pendingSettle.title, '第 1 周 · 软软的一周');
  assert.equal(h.snap().stageName, '软团');
  assert.equal(h.snap().growth, 90);
  assert.equal(h.snap().coins, 10);
  assert.equal(h.snap().bond, 25);
  assert.equal(h.result(), null);
  h.input(0, { type: 'continue' });

  // 第 2 周
  res = playWeek(h, PLANS.good, { continueWeek: false });
  let snap = h.snap();
  assert.equal(snap.status, 'weekSettle');
  assert.equal(snap.pendingSettle.title, '第 2 周 · 暖烘烘的一周');
  assert.equal(snap.pendingSettle.notes[0], '团子成长为 圆团');
  assert.equal(snap.stageName, '圆团');
  assert.equal(snap.growth, 180);
  assert.equal(snap.coins, 18);
  assert.equal(snap.bond, 50);
  assert.deepEqual(snap.items, ['nightlight', 'yarnbasket']);
  assert.equal(snap.memories.length, 2);
  assert.equal(h.result(), null);
  h.input(1, { type: 'continue' });

  // 第 3 周
  res = playWeek(h, PLANS.good, { continueWeek: false });
  snap = h.snap();
  assert.equal(snap.status, 'weekSettle');
  assert.equal(snap.pendingSettle.title, '第 3 周 · 亮晶晶的一周');
  assert.equal(snap.pendingSettle.notes[0], '团子成长为 星团');
  assert.equal(snap.stageName, '星团');
  assert.equal(snap.growth, 270);
  assert.equal(snap.coins, 26);
  assert.equal(snap.bond, 75);
  assert.deepEqual(snap.items, ['nightlight', 'yarnbasket', 'plant']);
  assert.equal(snap.memories.length, 3);
  assert.equal(h.result(), null);
  h.input(0, { type: 'continue' });
  assert.equal(h.snap().status, 'playing');

  // 第 4 周：第 7 天睡觉 → 夜晚 → 毕业
  const finalWeek = playWeek(h, PLANS.good, { continueWeek: false });
  const graduation = lastOfType(finalWeek.events, 'graduation');
  assert.ok(graduation, '第 4 周睡觉后应 emit graduation');
  assert.equal(ofType(finalWeek.events, 'week-clear').length, 0, '毕业走 result()，不再弹周结算层');
  snap = h.snap();
  assert.equal(snap.status, 'finished');
  assert.equal(snap.week, 4);
  assert.equal(snap.day, 7);
  assert.equal(snap.finished, true);
  assert.equal(snap.settledWeeks, 4);
  assert.equal(snap.stage, 4);
  assert.equal(snap.stageName, '星团');
  assert.equal(snap.growth, 360);
  assert.equal(snap.coins, 34);
  assert.equal(snap.bond, 100);
  assert.equal(snap.pendingSettle, null);
  assert.equal(snap.items.length, 4);
  assert.equal(snap.memories.length, 4);
  assert.ok(snap.final, 'finished 快照应带 final');
  assert.equal(snap.final.coop, true);
  assert.equal(snap.final.title, '团子毕业礼');
  assert.match(snap.final.summary, /星光毕业礼/);
  assert.deepEqual(snap.final.notes, [
    '团子以 星团 的样子毕业啦',
    '四周平均照顾分 95 · 闪闪发光',
    '默契累计 100（本周合拍 21 次 · 默契 +25）',
    '零花钱 34 枚 · 回忆 4 段',
    '它记得你们的样子：小桃 常给它玩耍，小栗 常陪它玩耍。',
    '结局 · 星光毕业礼',
  ]);
  assert.equal(snap.final.ending, 'star');
  assert.equal(snap.final.endingTitle, '星光毕业礼');
  assert.equal(snap.final.careAvg, 95);
  assert.equal(snap.final.stage, '星团');
  assert.equal(snap.final.memories.length, 4);
  assertSnapshotSerializable(snap, 'finished snapshot');

  // 存档：已毕业、已结算、4 段回忆 / 4 件家具
  const stored = h.scope.get(1).data;
  assert.equal(stored.calendar.finished, true);
  assert.equal(stored.calendar.settledWeeks, 4);
  assert.equal(stored.calendar.week, 4);
  assert.equal(stored.calendar.day, 7);
  assert.equal(stored.pet.stage, 4);
  assert.equal(stored.pet.growth, 360);
  assert.equal(stored.growth, undefined, '成长值存在 pet.growth 下');
  assert.equal(stored.pendingSettle, null);
  assert.equal(stored.items.length, 4);
  assert.deepEqual(stored.memories, ['mem-week1', 'mem-week2', 'mem-week3', 'mem-week4']);
  assert.ok(stored.ending && stored.ending.ending === 'star');
  assert.equal(h.snap().save.slots[0].title, '第 4 周 · 毕业啦');
  assert.equal(h.snap().save.slots[0].subtitle, '星团 · 团子毕业啦');
  assert.equal(h.snap().save.slots[0].detail, '已毕业 · 团子毕业礼');

  // result()：App 结算层约定格式
  const result = h.result();
  assert.ok(result, '毕业应返回 result');
  assert.equal(result.winner, null);
  assert.equal(result.reason, 'week-clear');
  assert.equal(result.stats.coop, true);
  assert.equal(result.stats.title, '团子毕业礼');
  assert.equal(typeof result.stats.summary, 'string');
  assert.ok(Array.isArray(result.stats.notes));
  assert.ok(result.stats.notes.length >= 4);
  for (const note of result.stats.notes) assert.equal(typeof note, 'string');
  assert.equal(result.stats.ending, 'star');
  assert.equal(result.stats.endingTitle, '星光毕业礼');
  assert.equal(result.stats.title, WEEK_TITLES[4]);
  assert.equal(h.scope.get(1).data.ending.overallCare, 95);
  // 多次调用 result 稳定
  assert.deepEqual(h.result(), result);

  // 毕业后：动作 / 睡觉 / continue / save:* 全部安全无效，结果与存档不变
  const frozenPet = JSON.stringify(h.snap().pet);
  let evs = h.act(0, 'feed', 'riceball');
  assert.equal(lastOfType(evs, 'reject').code, 'finished');
  assert.deepEqual(h.sleep(0), []);
  assert.deepEqual(h.input(0, { type: 'continue' }), []);
  assert.deepEqual(h.newGame(2), []);
  assert.deepEqual(h.del(1), []);
  assert.deepEqual(h.load(2), []);
  assert.equal(h.snap().status, 'finished');
  assert.equal(JSON.stringify(h.snap().pet), frozenPet);
  assert.deepEqual(h.result(), result);
  assert.deepEqual(h.scope.get(1).data.memories, ['mem-week1', 'mem-week2', 'mem-week3', 'mem-week4']);
  for (let i = 0; i < 5; i += 1) assert.deepEqual(h.tick(DT), []);
  assert.equal(h.snap().status, 'finished');
});

test('结局差异：偏科 / 无合拍 / 只训练 / 只喂饭 会拿到不同毕业礼', () => {
  // 只用喂饭：清洁见底，平均照顾分 79 → 暖烘烘；拿不到星光篇
  {
    const h = createHarness();
    h.newGame(1);
    playWeeks(h, PLANS.feedonly, TOTAL_WEEKS);
    assert.equal(h.snap().status, 'finished');
    const r = h.result();
    assert.equal(r.stats.coop, true);
    assert.equal(r.stats.title, '团子毕业礼');
    assert.equal(r.stats.ending, 'warm');
    assert.match(r.stats.summary, /暖烘烘毕业礼/);
    assert.equal(h.snap().pet.clean, 0);
    assert.ok(h.snap().low.includes('clean'));
    // 四维见底也不会死：最后仍能正常毕业，并且还能（在毕业前）继续互动
    assert.equal(h.snap().final.endingTitle, '暖烘烘毕业礼');
    assert.ok(r.stats.notes.some((n) => n.includes('四周平均照顾分 79') && n.includes('暖烘烘')));
  }

  // 照顾得很好但没有合拍（默契 12）：拿到暖烘烘，而不是星光
  {
    const h = createHarness();
    h.newGame(1);
    playWeeks(h, PLANS.noharmony, TOTAL_WEEKS);
    assert.equal(h.snap().status, 'finished');
    const r = h.result();
    assert.equal(r.stats.ending, 'warm');
    assert.equal(h.snap().bond, 12);
    assert.equal(h.snap().stageName, '星团');
    assert.ok(r.stats.notes.some((n) => n === '默契累计 12'));
    assert.ok(r.stats.notes.some((n) => n.includes('暖烘烘毕业礼')));
  }

  // 只训练：成长飞快（星团），但四维见底、平均分 29 → 慢慢长大毕业礼
  {
    const h = createHarness();
    h.newGame(1);
    playWeeks(h, PLANS.trainonly, TOTAL_WEEKS);
    assert.equal(h.snap().status, 'finished');
    const r = h.result();
    assert.equal(r.stats.ending, 'gentle');
    assert.match(r.stats.summary, /慢慢长大毕业礼/);
    assert.equal(h.snap().stageName, '星团', '训练也能长成星团，但结局看整体照顾');
    assert.equal(h.snap().bond, 92);
    assert.ok(r.stats.notes.some((n) => n.startsWith('四周平均照顾分 29')));
    assert.ok(r.stats.notes.some((n) => n.includes('慢慢长大毕业礼')));
    // 低数值提醒一直有效：毕业时饥饿与清洁都是 0
    assert.ok(h.snap().low.includes('hunger'));
    assert.ok(h.snap().low.includes('clean'));
  }

  // 三种结局的文案 / 标题不同，但 title 永远是「团子毕业礼」、coop 永远为 true
  const endings = new Map();
  for (const plan of [PLANS.good, PLANS.feedonly, PLANS.trainonly]) {
    const h = createHarness();
    h.newGame(1);
    playWeeks(h, plan, TOTAL_WEEKS);
    const r = h.result();
    endings.set(r.stats.ending, r.stats);
  }
  assert.deepEqual([...endings.keys()].sort(), ['gentle', 'star', 'warm']);
  for (const stats of endings.values()) {
    assert.equal(stats.coop, true);
    assert.equal(stats.title, '团子毕业礼');
    assert.equal(typeof stats.summary, 'string');
    assert.ok(Array.isArray(stats.notes));
    assert.notEqual(stats.summary, '');
  }
  assert.notEqual(endings.get('star').summary, endings.get('warm').summary);
  assert.notEqual(endings.get('warm').summary, endings.get('gentle').summary);
});

test('成长阶段：阈值、只在周末更新、阶段随周报推进', () => {
  assert.deepEqual(
    STAGES.map((s) => [s.id, s.name, s.min]),
    [
      [1, '幼团', 0],
      [2, '软团', 70],
      [3, '圆团', 150],
      [4, '星团', 235],
    ]
  );
  assert.equal(stageForGrowth(0), 1);
  assert.equal(stageForGrowth(69), 1);
  assert.equal(stageForGrowth(70), 2);
  assert.equal(stageForGrowth(149), 2);
  assert.equal(stageForGrowth(150), 3);
  assert.equal(stageForGrowth(234), 3);
  assert.equal(stageForGrowth(235), 4);
  assert.equal(stageForGrowth(99999), 4);
  assert.equal(stageForGrowth(-10), 1);
  assert.equal(stageForGrowth(NaN), 1);
  assert.equal(stageForGrowth(undefined), 1);

  // 跨过阈值的一天：周中不长阶段，周末才长
  const h = createHarness();
  h.newGame(1);
  // 每天：P1 认字卡 ×3（+9 成长），P2 喂饭 ×3（+3 成长）——动作不同，不会合拍
  const plan = [
    [0, 'train', 'cards'],
    [0, 'train', 'cards'],
    [0, 'train', 'cards'],
    [1, 'feed', 'riceball'],
    [1, 'feed', 'riceball'],
    [1, 'feed', 'riceball'],
  ];
  const seen = [];
  for (let d = 0; d < 6; d += 1) {
    playDay(h, plan);
    seen.push({ day: h.snap().day, growth: h.snap().growth, stage: h.snap().stage });
  }
  // 第 7 天开始前成长已 ≥ 70，但阶段仍是幼团
  assert.ok(h.snap().growth >= 70, `第 7 天前成长应已跨过 70（实际 ${h.snap().growth}）`);
  assert.equal(h.snap().stage, 1);
  assert.equal(h.snap().stageName, '幼团');
  assert.ok(seen.every((x) => x.stage === 1), '周中阶段保持幼团');
  assert.equal(h.snap().week, 1);
  assert.equal(h.snap().day, 7);

  const day7 = playDay(h, plan, { continueWeek: false });
  const clear = lastOfType(day7.events, 'week-clear');
  assert.equal(clear.notes[0], '团子成长为 软团');
  assert.equal(clear.stage, '软团');
  assert.equal(clear.stageUp, true);
  assert.equal(h.snap().stage, 2);
  assert.equal(h.snap().stageName, '软团');
  assert.ok(h.snap().growth >= 70);
  // 新阶段阈值 & 下一阶段提示
  assert.equal(h.snap().nextStage.name, '圆团');
  assert.equal(h.snap().nextStage.at, 150);
  // 周末奖励已把成长加成算进去：7 天成长 84 + 本周照顾分（79 分 → tier 2）奖励 10
  assert.equal(clear.careAvg, 79);
  assert.equal(clear.tier, 2);
  assert.equal(clear.growth, h.snap().growth);
  assert.equal(clear.growth, 84 + 10, '7 天成长 84 + 周奖励 10');

  // 高照顾通关的完整阶段轨迹
  const hGood = createHarness();
  hGood.newGame(1);
  const stages = [];
  for (let w = 0; w < 4; w += 1) {
    if (w < 3) {
      playWeek(hGood, PLANS.good, { continueWeek: false });
      stages.push(hGood.snap().stageName);
      hGood.input(0, { type: 'continue' });
    } else {
      playWeek(hGood, PLANS.good, { continueWeek: false });
      stages.push(hGood.snap().stageName);
    }
  }
  assert.deepEqual(stages, ['软团', '圆团', '星团', '星团']);
});

test('读档恢复：换新实例后菜单摘要、完整状态、继续游玩与自动存档', () => {
  const store = createMemorySaveStore();
  const h = createHarness({ store });
  h.newGame(1);
  playWeek(h, PLANS.good); // 第 1 周结算并继续 → 第 2 周第 1 天
  assert.equal(h.snap().status, 'playing');
  assert.equal(h.snap().week, 2);
  assert.equal(h.snap().day, 1);

  // 第 2 周第 1 天做 2 个动作（一组合拍），留下未用完的行动力和金币变化
  h.act(0, 'feed', 'riceball');
  h.act(1, 'feed', 'soup');
  const before = h.snap();
  assert.equal(before.ap[0], 2);
  assert.equal(before.ap[1], 2);
  assert.equal(before.bond, 26);
  assert.equal(before.feed.length, 8, '动态保留最近 8 条（含上一周最后几条）');
  assert.equal(before.feed.at(-2).action, 'feed');
  assert.equal(before.feed.at(-2).by, 0);
  assert.equal(before.feed.at(-1).by, 1);
  assert.equal(before.feed.at(-1).harmony, true);
  assert.equal(before.harmonyToday, 1);

  // 新实例（模拟离开重进）：先菜单，槽 1 摘要正确
  const h2 = createHarness({ store });
  let menu = h2.snap();
  assert.equal(menu.status, 'menu');
  assert.equal(menu.save.status, 'menu');
  assert.equal(menu.save.activeSlot, null);
  assert.equal(menu.save.slots[0].empty, false);
  assert.equal(menu.save.slots[0].title, '第 2 周 · 第 1 天');
  assert.equal(menu.save.slots[0].subtitle, '软团 · 饱食 100 心情 100');
  assert.equal(menu.save.slots[0].detail, '自动存档');
  assert.ok(menu.save.slots[0].updatedAt > 0);
  assert.equal(h2.result(), null);

  // 读档
  const loadEvents = h2.load(1, 1);
  const loaded = lastOfType(loadEvents, 'save-loaded');
  assert.ok(loaded);
  assert.equal(loaded.slot, 1);
  assert.equal(loaded.week, 2);
  assert.equal(loaded.day, 1);
  assert.equal(loaded.stage, '软团');
  assert.equal(loaded.finished, false);
  assert.equal(loaded.pending, false);
  const after = h2.snap();
  assert.equal(after.status, 'playing');
  assert.equal(after.save.status, 'playing');
  assert.equal(after.save.activeSlot, 1);
  assert.equal(after.week, 2);
  assert.equal(after.day, 1);
  assert.equal(after.stage, 2);
  assert.equal(after.stageName, '软团');
  assert.equal(after.growth, before.growth);
  assert.deepEqual(after.pet, before.pet);
  assert.deepEqual(after.ap, before.ap);
  assert.equal(after.coins, before.coins);
  assert.equal(after.bond, before.bond);
  assert.equal(after.harmonyToday, before.harmonyToday);
  assert.deepEqual(after.items, before.items);
  assert.deepEqual(after.memories, before.memories);
  assert.deepEqual(after.feed, before.feed);
  assert.deepEqual(after.last, before.last);
  assert.equal(after.settledWeeks, before.settledWeeks);
  assert.equal(after.pendingSettle, null);
  assert.equal(after.favorite, before.favorite);
  assert.deepEqual(after.parentFavorites, before.parentFavorites);
  assert.deepEqual(after.low, before.low);
  assert.equal(after.save.slots[0].title, '第 2 周 · 第 1 天');
  assert.deepEqual(after.ap, [2, 2]);
  // 存档内容守恒
  const stored = h2.scope.get(1).data;
  assert.equal(stored.calendar.week, 2);
  assert.equal(stored.calendar.day, 1);
  assert.equal(stored.pet.growth, before.growth);
  assert.equal(stored.feed.length, 8);
  assert.equal(stored.feed.at(-1).harmony, true);
  assert.equal(stored.feed.at(-1).action, 'feed');
  assert.deepEqual(stored.memories, ['mem-week1']);
  assert.deepEqual(stored.items, ['nightlight']);

  // 继续游玩：P1 还能行动 2 次；和 P2 的新动作继续触发合拍
  let evs = h2.act(0, 'play', 'yarn');
  assert.ok(lastOfType(evs, 'act'));
  assert.equal(h2.snap().ap[0], 1);
  evs = h2.act(1, 'play', 'yarn');
  assert.equal(lastOfType(evs, 'act').harmony, true);
  assert.equal(h2.snap().bond, 27);
  // 自动存档继续写入同一个槽
  assert.equal(h2.scope.get(1).data.feed.length, 8);
  assert.equal(h2.scope.get(1).data.bond, 27);
  assert.equal(h2.scope.get(1).data.ap[1], 1);
  assert.equal(h2.scope.get(1).data.harmony.today, 2);
  assert.equal(h2.scope.get(1).data.feed.at(-2).action, 'play');
  assert.equal(h2.scope.get(1).data.feed.at(-2).by, 0);
  assert.equal(h2.scope.get(1).data.feed.at(-1).action, 'play');
  assert.equal(h2.scope.get(1).data.feed.at(-1).by, 1);
  assert.equal(h2.scope.get(1).data.feed.at(-1).harmony, true);

  // 新实例可再次读到最新进度
  const h3 = createHarness({ store });
  assert.equal(h3.snap().save.slots[0].empty, false);
  h3.load(1);
  assert.equal(h3.snap().week, 2);
  assert.equal(h3.snap().day, 1);
  assert.equal(h3.snap().bond, 27);
  assert.equal(h3.snap().feed.length, 8);
  assert.equal(h3.snap().feed.at(-1).harmony, true);
  assert.equal(h3.snap().feed.at(-1).choice, 'yarn');
  assert.equal(h3.snap().ap[0], 1);
  assert.equal(h3.snap().harmonyToday, 2);
});

test('周结算待确认时离开重进：恢复周结算层，继续后清掉待确认', () => {
  const store = createMemorySaveStore();
  const h = createHarness({ store });
  h.newGame(1);
  playWeek(h, PLANS.good, { continueWeek: false });
  assert.equal(h.snap().status, 'weekSettle');
  const pendingBefore = h.snap().pendingSettle;
  assert.equal(pendingBefore.title, '第 1 周 · 软软的一周');
  assert.equal(h.snap().save.slots[0].detail, '周结算 · 等你回来确认');
  assert.equal(h.result(), null);

  // 新实例重进：摘要提示“周结算 · 等你回来确认”
  const h2 = createHarness({ store });
  let snap = h2.snap();
  assert.equal(snap.status, 'menu');
  assert.equal(snap.save.slots[0].title, '第 2 周 · 第 1 天');
  assert.equal(snap.save.slots[0].subtitle, '软团 · 饱食 90 心情 98');
  assert.equal(snap.save.slots[0].detail, '周结算 · 等你回来确认');

  // 读档：直接回到周结算层，内容一致
  const events = h2.load(1);
  const loaded = lastOfType(events, 'save-loaded');
  assert.equal(loaded.pending, true);
  assert.equal(loaded.weekSettleTitle, '第 1 周 · 软软的一周');
  snap = h2.snap();
  assert.equal(snap.status, 'weekSettle');
  assert.equal(snap.week, 2);
  assert.equal(snap.day, 1);
  assert.equal(snap.stageName, '软团');
  assert.equal(snap.growth, 90);
  assert.equal(snap.coins, 10);
  assert.equal(snap.bond, 25);
  assert.deepEqual(snap.items, ['nightlight']);
  assert.equal(snap.memories.length, 1);
  assert.deepEqual(snap.pendingSettle.notes, pendingBefore.notes);
  assert.equal(snap.pendingSettle.title, pendingBefore.title);
  assert.equal(snap.pendingSettle.summary, pendingBefore.summary);
  assert.equal(snap.save.slots[0].detail, '周结算 · 等你回来确认');
  assert.equal(h2.result(), null);
  // 周结算层里不能直接互动
  assert.equal(lastOfType(h2.act(0, 'feed', 'riceball'), 'reject').code, 'week-settle');

  // 继续 → 清掉待确认并写盘
  const contEvents = h2.input(0, { type: 'continue' });
  assert.equal(lastOfType(contEvents, 'week-continue').week, 1);
  snap = h2.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.week, 2);
  assert.equal(snap.day, 1);
  assert.equal(snap.pendingSettle, null);
  assert.equal(snap.save.slots[0].detail, '自动存档');
  assert.equal(h2.scope.get(1).data.pendingSettle, null);
  assert.equal(h2.scope.get(1).data.calendar.settledWeeks, 1);
  // 奖励不会重复发放：再进新实例，读档直接是第 2 周可玩状态
  const h3 = createHarness({ store });
  h3.load(1);
  assert.equal(h3.snap().status, 'playing');
  assert.equal(h3.snap().week, 2);
  assert.equal(h3.snap().coins, 10);
  assert.equal(h3.snap().bond, 25);
  assert.equal(h3.snap().stageName, '软团');
  assert.equal(h3.snap().memories.length, 1);
  // 已在游玩时，读档 / 新建 / 删除输入被忽略
  assert.deepEqual(h3.load(1), []);
  assert.deepEqual(h3.newGame(2), []);
  assert.deepEqual(h3.del(1), []);
  assert.equal(h3.snap().save.activeSlot, 1);
  assert.equal(h3.snap().week, 2);
});

test('已毕业存档：重进看毕业纪念册，result() 不应重发，回菜单后可重开', () => {
  const store = createMemorySaveStore();
  const h = createHarness({ store });
  h.newGame(1);
  playWeeks(h, PLANS.good, TOTAL_WEEKS);
  assert.equal(h.snap().status, 'finished');
  assert.ok(h.result(), '现场毕业应返回 result');
  const liveResult = h.result();
  assert.equal(liveResult.stats.ending, 'star');

  // 新实例（模拟离开重进）：菜单槽位显示已毕业
  const h2 = createHarness({ store });
  let snap = h2.snap();
  assert.equal(snap.status, 'menu');
  assert.equal(snap.save.slots[0].empty, false);
  assert.equal(snap.save.slots[0].title, '第 4 周 · 毕业啦');
  assert.equal(snap.save.slots[0].subtitle, '星团 · 团子毕业啦');
  assert.equal(snap.save.slots[0].detail, '已毕业 · 团子毕业礼');

  // 读档到已毕业存档：进入 finished（客户端弹毕业纪念册），但 result() 必须保持 null
  const events = h2.load(1);
  const loaded = lastOfType(events, 'save-loaded');
  assert.equal(loaded.finished, true);
  assert.equal(loaded.pending, false);
  snap = h2.snap();
  assert.equal(snap.status, 'finished');
  assert.equal(snap.save.status, 'playing');
  assert.equal(snap.finished, true);
  assert.equal(snap.week, 4);
  assert.equal(snap.day, 7);
  assert.equal(snap.stageName, '星团');
  assert.equal(snap.coins, 34);
  assert.equal(snap.bond, 100);
  assert.deepEqual(snap.items, ['nightlight', 'yarnbasket', 'plant', 'starmobile']);
  assert.equal(snap.memories.length, 4);
  assert.ok(snap.final);
  assert.equal(snap.final.title, '团子毕业礼');
  assert.equal(snap.final.coop, true);
  assert.deepEqual(snap.final.notes, liveResult.stats.notes);
  assert.match(snap.final.summary, /星光毕业礼/);
  assert.equal(h2.result(), null, '读档看到的毕业存档不应再次触发 App 结算层');
  for (let i = 0; i < 10; i += 1) {
    h2.tick(DT);
    assert.equal(h2.result(), null);
  }
  // 毕业纪念册里不能继续互动；也不能直接 save:new 覆盖
  assert.equal(lastOfType(h2.act(0, 'feed', 'riceball'), 'reject').code, 'finished');
  assert.deepEqual(h2.newGame(2), []);
  assert.equal(h2.snap().status, 'finished');
  assert.equal(h2.scope.get(1).data.calendar.finished, true);

  // 回到存档菜单
  const back = h2.input(1, { type: 'back-to-menu' });
  assert.ok(lastOfType(back, 'to-menu'));
  snap = h2.snap();
  assert.equal(snap.status, 'menu');
  assert.equal(snap.save.status, 'menu');
  assert.equal(snap.save.activeSlot, null);
  assert.equal(snap.pet, null);
  assert.equal(snap.save.slots[0].empty, false);
  assert.equal(snap.save.slots[0].detail, '已毕业 · 团子毕业礼');
  assert.equal(h2.result(), null);
  // 菜单里旧的毕业存档还在：可再读，也可覆盖重开
  h2.load(1);
  assert.equal(h2.snap().status, 'finished');
  assert.equal(h2.result(), null);
  const backAgain = h2.input(0, { type: 'back-to-menu' });
  assert.ok(lastOfType(backAgain, 'to-menu'));
  assert.equal(h2.snap().status, 'menu');
  // 重新开始（覆盖）→ 全新第 1 周第 1 天
  const overwrite = h2.newGame(1);
  assert.equal(lastOfType(overwrite, 'save-created').slot, 1);
  snap = h2.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.week, 1);
  assert.equal(snap.day, 1);
  assert.equal(snap.stageName, '幼团');
  assert.equal(snap.coins, 2);
  assert.equal(snap.bond, 0);
  assert.deepEqual(snap.items, []);
  assert.equal(snap.memories.length, 0);
  assert.equal(snap.finished, false);
  assert.equal(h2.result(), null);
  const stored = h2.scope.get(1).data;
  assert.equal(stored.calendar.finished, false);
  assert.equal(stored.pet.growth, 0);
  assert.deepEqual(stored.memories, []);
  assert.equal(stored.ending, null);
  assert.equal(stored.pendingSettle, null);
  assert.equal(h2.snap().save.slots[0].title, '第 1 周 · 第 1 天');
});

test('3 个存档位：新建 / 继续 / 删除 / 覆盖 / 槽位摘要互不干扰', () => {
  const store = createMemorySaveStore();

  // 槽 1：新开 → 喂饭一次
  const a = createHarness({ store });
  a.newGame(1);
  a.act(0, 'feed', 'riceball');
  // 槽 2：新开 → 三天不喂？只用洗澡和玩耍，留下不同摘要
  const b = createHarness({ store });
  b.newGame(2);
  b.act(0, 'bath', 'bubbles');
  b.act(1, 'bath', 'shower');
  // 槽 3：新开 → 过一天
  const c = createHarness({ store });
  c.newGame(3);
  for (let d = 0; d < 2; d += 1) playDay(c, PLANS.noharmony);

  // 菜单里 3 个槽都在，摘要各自独立
  const menuH = createHarness({ store });
  let snap = menuH.snap();
  assert.equal(snap.status, 'menu');
  assert.deepEqual(snap.save.slots.map((s) => s.empty), [false, false, false]);
  assert.equal(snap.save.slots[0].title, '第 1 周 · 第 1 天');
  assert.equal(snap.save.slots[0].subtitle, '幼团 · 饱食 88 心情 76');
  // 槽 2：泡泡浴 → 冲淋（两连洗澡，触发合拍 +3 心情）
  assert.equal(snap.save.slots[1].title, '第 1 周 · 第 1 天');
  assert.equal(snap.save.slots[1].subtitle, '幼团 · 饱食 68 心情 84');
  assert.equal(snap.save.slots[2].title, '第 1 周 · 第 3 天');

  // 继续槽 1：数据是槽 1 的
  menuH.load(1);
  assert.equal(menuH.snap().save.activeSlot, 1);
  assert.equal(menuH.snap().pet.hunger, 88);
  assert.equal(menuH.snap().feed.length, 1);
  assert.equal(menuH.snap().feed[0].by, 0);
  assert.equal(menuH.snap().day, 1);

  // 删除槽 2（不影响其它槽）
  const delH = createHarness({ store });
  const delEvents = delH.del(2);
  const deleted = lastOfType(delEvents, 'save-deleted');
  assert.ok(deleted);
  assert.equal(deleted.slot, 2);
  assert.equal(deleted.removed, true);
  snap = delH.snap();
  assert.equal(snap.status, 'menu');
  assert.deepEqual(snap.save.slots.map((s) => s.empty), [false, true, false]);
  assert.equal(snap.save.slots[0].title, '第 1 周 · 第 1 天');
  assert.equal(snap.save.slots[2].title, '第 1 周 · 第 3 天');
  // 删除空槽是安全操作
  const delAgain = lastOfType(delH.del(2), 'save-deleted');
  assert.equal(delAgain.removed, false);
  // 删除后的槽读档被拒绝
  const loadDeleted = delH.load(2);
  assert.equal(lastOfType(loadDeleted, 'reject').code, 'load-empty');
  assert.equal(delH.snap().status, 'menu');
  // 槽 2 可重新开始
  delH.newGame(2);
  assert.equal(delH.snap().status, 'playing');
  assert.equal(delH.snap().save.activeSlot, 2);
  assert.equal(delH.snap().feed.length, 0);
  // 槽 1、槽 3 的内容没有被槽 2 的删除/新建影响
  const check = createHarness({ store });
  assert.equal(check.snap().save.slots[0].empty, false);
  assert.equal(check.snap().save.slots[1].empty, false);
  assert.equal(check.snap().save.slots[2].empty, false);
  assert.equal(check.snap().save.slots[1].subtitle, '幼团 · 饱食 68 心情 74');
  check.load(1);
  assert.equal(check.snap().pet.hunger, 88);
  // 切到槽 3
  const check3 = createHarness({ store });
  check3.load(3);
  assert.equal(check3.snap().save.activeSlot, 3);
  assert.equal(check3.snap().day, 3);
  assert.equal(check3.snap().feed.length, 8, '两天的 12 个动作在动态里保留最近 8 条');
  assert.equal(check3.snap().feed.at(-1).at.day, 2);

  // 覆盖槽 1（菜单里对已有存档 save:new）→ 全新开始
  const over = createHarness({ store });
  over.newGame(1);
  assert.equal(over.snap().week, 1);
  assert.equal(over.snap().day, 1);
  assert.equal(over.snap().pet.hunger, 68);
  assert.equal(over.snap().feed.length, 0);
  assert.equal(over.scope.get(1).data.pet.hunger, 68);
  // 槽 3 不受影响
  assert.equal(over.scope.get(3).data.calendar.day, 3);

  // 删光 3 个槽后菜单全空
  const wipe = createHarness({ store });
  wipe.del(1);
  wipe.del(2);
  wipe.del(3);
  snap = wipe.snap();
  assert.deepEqual(snap.save.slots.map((s) => s.empty), [true, true, true]);
  assert.equal(snap.status, 'menu');
  assert.equal(wipe.result(), null);
});

test('损坏 / 越界存档：能修的夹紧恢复，读不出的礼貌拒绝，不崩溃', () => {
  const store = createMemorySaveStore();
  const scope = store.scope(GAME_ID, PAIR_KEY);

  // 槽 1：完全不是存档对象 → 摘要显示异常，读档被拒绝
  scope.set(1, 'garbage', {});
  // 槽 2：核心字段在，但数值全部越界 / 类型错误 → 夹紧后可玩
  scope.set(
    2,
    {
      v: 1,
      calendar: { week: 99, day: -5, finished: false, settledWeeks: 999 },
      pet: { hunger: 999, clean: -20, mood: 'oops', energy: 50, growth: 500 },
      ap: [9, -3],
      coins: -10,
      bond: 'abc',
      tastes: { total: { feed: 1e9, bath: -1 }, byPlayer: [{ feed: 'x' }, null], lastByPlayer: ['feed', 'not-an-action'] },
      care: { sum: 1e9, days: 999 },
      weekLog: { careSum: -5, careDays: 99, harmony: 1e9, playerActions: [-1, 1e9], actionCounts: { feed: 1e9 } },
      harmony: { today: 99, pairedSeqs: ['x', -1, 1], lastByPlayer: [{ action: 'feed', seq: 1e9, at: 'soon' }, { action: 'nope', seq: 1, at: 1 }] },
      memories: ['mem-week1', 'bogus', 42, null, 'mem-week1'],
      items: ['plant', 'fake', 'nightlight', 'plant'],
      feed: [{ id: 'x', by: 5, action: 'feed', choice: 'riceball', text: 'x'.repeat(500), at: { week: 99, day: -2 } }, 'garbage', { action: 'unknown' }],
      seq: 'nope',
      pendingSettle: { coop: true, week: 1, title: '旧周报' },
      ending: null,
    },
    {}
  );
  // 槽 3：缺 pet / calendar → 读不出来
  scope.set(3, { v: 1, calendar: {} }, {});

  const h = createHarness({ store });
  let snap = h.snap();
  assert.equal(snap.status, 'menu');
  assert.equal(snap.save.slots[0].empty, false);
  assert.equal(snap.save.slots[0].detail, '存档异常');
  assert.equal(snap.save.slots[1].empty, false);
  assert.equal(snap.save.slots[1].subtitle, '星团 · 饱食 100 心情 0');
  assert.equal(snap.save.slots[2].empty, false);
  assert.equal(snap.save.slots[2].detail, '存档异常');
  assert.equal(h.result(), null);

  // 槽 1 读档：拒绝，仍在菜单
  let evs = h.load(1);
  assert.equal(lastOfType(evs, 'reject').code, 'load-corrupt');
  assert.equal(h.snap().status, 'menu');
  // 槽 3 读档：拒绝
  evs = h.load(3);
  assert.equal(lastOfType(evs, 'reject').code, 'load-corrupt');
  assert.equal(h.snap().status, 'menu');

  // 槽 2 读档：夹紧后可用，不崩溃
  evs = h.load(2);
  assert.ok(lastOfType(evs, 'save-loaded'));
  snap = h.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.week, 4);
  assert.equal(snap.day, 1);
  assert.equal(snap.stage, 4);
  assert.equal(snap.stageName, '星团');
  assert.equal(snap.growth, 500);
  assert.equal(snap.pet.hunger, 100);
  assert.equal(snap.pet.clean, 0);
  assert.equal(snap.pet.mood, 0);
  assert.equal(snap.pet.energy, 50);
  assert.deepEqual(snap.ap, [3, 0]);
  assert.equal(snap.coins, 0);
  assert.equal(snap.bond, 0);
  assert.equal(snap.pendingSettle, null, '与日历对不上的待确认周结算应被丢弃');
  assert.deepEqual(snap.items, ['nightlight', 'plant']);
  assert.equal(snap.memories.length, 1);
  assert.equal(snap.memories[0].id, 'mem-week1');
  assert.equal(snap.feed.length, 1);
  assert.equal(snap.feed[0].by, 0, '非法 by 值（5）被夹成 0');
  assert.equal(snap.feed[0].id, 1);
  assert.ok(snap.feed[0].text.length <= 160);
  assert.equal(snap.low.includes('clean'), true);
  assert.equal(snap.low.includes('mood'), true);
  assert.equal(snap.save.slots[1].title, '第 4 周 · 第 1 天');
  assertSnapshotSerializable(snap, 'sanitized snapshot');

  // 仍可安全游玩、仍可存档；坏数据里的巨大计数不会让快照爆掉
  evs = h.act(0, 'feed', 'riceball');
  const act = lastOfType(evs, 'act');
  assert.ok(act);
  assert.deepEqual(act.effects, { energy: 4, mood: 2 }, '饥饿已是 100，实际增量只算能加的部分');
  assert.equal(h.snap().pet.hunger, 100);
  assert.equal(h.snap().pet.mood, 2);
  assert.equal(h.snap().ap[0], 2);
  assert.equal(h.scope.get(2).data.calendar.week, 4);
  assert.ok(h.scope.get(2).data.calendar.finished !== true);
  assertSnapshotSerializable(h.snap(), 'sanitized playing snapshot');

  // 之后读档，坏值已被清洗成合法值；损坏的槽 3 仍可删除
  const h2 = createHarness({ store });
  assert.equal(h2.snap().save.slots[1].empty, false);
  assert.equal(h2.snap().save.slots[1].title, '第 4 周 · 第 1 天');
  const del = h2.del(3);
  assert.equal(lastOfType(del, 'save-deleted').slot, 3);
  assert.equal(h2.snap().save.slots[2].empty, true);
  // 删除损坏槽 1 后可以重开
  h2.del(1);
  assert.equal(h2.snap().save.slots[0].empty, true);
  h2.newGame(1);
  assert.equal(h2.snap().status, 'playing');
  assert.equal(h2.snap().pet.hunger, 68);
});

test('ctx.store 缺失 / 抛错 / 写入失败时的优雅降级', () => {
  // 1) ctx.store 完全缺失：能玩，但不落盘、不崩
  {
    const h = createHarness({ storeMode: 'missing' });
    let snap = h.snap();
    assert.equal(snap.status, 'menu');
    assert.deepEqual(snap.save.slots.map((s) => s.empty), [true, true, true]);
    // 读档 / 删除：安全
    assert.equal(lastOfType(h.load(1), 'reject').code, 'no-store');
    h.del(1);
    assert.equal(h.snap().status, 'menu');
    // 新开可玩
    const createdEvs = h.newGame(1);
    assert.equal(ofType(createdEvs, 'notice').some((n) => n.tone === 'warn'), true, '应提示本地存档不可用');
    snap = h.snap();
    assert.equal(snap.status, 'playing');
    assert.equal(snap.save.status, 'playing');
    assert.equal(snap.save.activeSlot, 1);
    assert.equal(snap.save.slots[0].empty, true, '没有存档仓库时槽位仍显示为空');
    assert.equal(h.result(), null);
    // 正常互动 + 过夜 + 周结算，全程不抛
    const events = [];
    for (let d = 0; d < 7; d += 1) {
      const res = playDay(h, PLANS.good, { continueWeek: d === 6 });
      events.push(...res.events);
    }
    snap = h.snap();
    assert.notEqual(snap.status, 'menu');
    assert.equal(ofType(events, 'act').length, 42);
    assert.equal(ofType(events, 'sleep-start').length, 7);
    assert.equal(ofType(events, 'week-clear').length, 1);
    assert.equal(h.result(), null);
    // 不落盘的情况下依旧能玩到毕业
    for (let w = 0; w < 3; w += 1) {
      playWeek(h, PLANS.good, { continueWeek: w < 2 });
    }
    assert.equal(h.snap().status, 'finished');
    const result = h.result();
    assert.equal(result.stats.title, '团子毕业礼');
    assert.equal(result.stats.coop, true);
  }

  // 2) ctx.store 存在但每个方法都抛错：不崩，提示一次，游戏继续
  {
    const h = createHarness({ storeMode: 'throwing' });
    let snap = h.snap();
    assert.equal(snap.status, 'menu');
    assert.deepEqual(snap.save.slots.map((s) => s.empty), [true, true, true]);
    assert.equal(lastOfType(h.load(1), 'reject').code, 'load-failed');
    assert.equal(h.snap().status, 'menu');
    const newEvs = h.newGame(1);
    assert.ok(lastOfType(newEvs, 'notice'), '写入抛错时应提示一次');
    assert.equal(lastOfType(newEvs, 'notice').tone, 'warn');
    snap = h.snap();
    assert.equal(snap.status, 'playing');
    assert.equal(snap.save.status, 'playing');
    assert.ok(snap.save.error, 'save.error 应反映写入失败');
    const evs = h.act(0, 'feed', 'riceball');
    assert.ok(lastOfType(evs, 'act'));
    assert.equal(ofType(evs, 'notice').length, 0, '相同错误不应反复刷 notice');
    // 继续玩不崩
    const evs2 = h.act(1, 'feed', 'riceball');
    assert.ok(lastOfType(evs2, 'act'));
    assert.equal(ofType(evs2, 'notice').length, 0);
    // 读档 / 删除（菜单外）被忽略
    assert.deepEqual(h.load(1), []);
    assert.deepEqual(h.del(1), []);
    // 删除或读档在菜单里也不会崩：用新实例验证（菜单里 store.delete 抛错）
    const hMenu = createHarness({ storeMode: 'throwing' });
    const delEvs = hMenu.del(1);
    assert.ok(lastOfType(delEvs, 'reject'));
    assert.equal(hMenu.snap().status, 'menu');
  }

  // 3) set 返回 { ok:false }：提示并保留 save.error，但游戏与结算不受影响
  {
    const h = createHarness({ storeMode: 'badset' });
    const newEvs = h.newGame(1);
    assert.ok(lastOfType(newEvs, 'notice'));
    assert.equal(lastOfType(newEvs, 'notice').text.includes('自动存档失败'), true);
    assert.equal(h.snap().save.error, '测试写入失败');
    assert.equal(h.snap().save.slots[0].empty, true);
    const evs = h.act(0, 'feed', 'riceball');
    assert.ok(lastOfType(evs, 'act'));
    assert.equal(ofType(evs, 'notice').length, 0, '同样的写入失败不重复提示');
    assert.equal(h.snap().save.error, '测试写入失败');
    // 依旧能过完 4 周并正常毕业
    const h2 = createHarness({ storeMode: 'badset' });
    h2.newGame(1);
    for (let w = 0; w < 4; w += 1) playWeek(h2, PLANS.good, { continueWeek: w < 3 });
    assert.equal(h2.snap().status, 'finished');
    assert.equal(h2.result().stats.title, '团子毕业礼');
    assert.equal(h2.result().stats.coop, true);
  }
});

test('温柔养成：数值低会提醒、动作不被数值拦、下限 0 且可恢复、不死亡', () => {
  // 只训练 7 天（第 1 周照常结算并继续），把饥饿 / 心情压到很低
  const h = createHarness();
  h.newGame(1);
  const trainPlan = PLANS.trainonly;
  const week1 = playWeek(h, trainPlan);
  const clear = lastOfType(week1.events, 'week-clear');
  assert.ok(clear, '数值再低，周结算也照常触发');
  assert.equal(clear.week, 1);
  assert.equal(clear.notes[0], '团子成长为 圆团', '只训练也能长阶段');
  // 第 8 天开始：饥饿已见底（心情被合拍与过夜托着，不一定会低）
  let snap = h.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.week, 2);
  assert.equal(snap.day, 1);
  assert.ok(snap.pet.hunger < LOW_STAT, `饥饿应低于 ${LOW_STAT}（实际 ${snap.pet.hunger}）`);
  assert.ok(snap.low.includes('hunger'));
  assert.ok(snap.pet.hunger >= 0 && snap.pet.mood >= 0 && snap.pet.energy >= 0);
  assert.equal(snap.pet.hunger, 0, '数值下限是 0，不会变成负数');
  // 再训练两天，让清洁也跌破提醒线（第 10 天）
  playDay(h, trainPlan);
  playDay(h, trainPlan);
  snap = h.snap();
  assert.equal(snap.day, 3);
  assert.ok(snap.pet.clean < LOW_STAT, `清洁应低于 ${LOW_STAT}（实际 ${snap.pet.clean}）`);
  assert.ok(snap.low.includes('hunger'));
  assert.ok(snap.low.includes('clean'));
  assert.ok(snap.pet.mood >= 0 && snap.pet.mood <= 100);
  // 没有「死亡 / 失败」这类状态：仍然是 playing，可以继续养
  assert.equal(snap.status, 'playing');
  assert.equal('dead' in snap, false);
  assert.equal('gameOver' in snap, false);

  // 数值见底时，动作依旧能做（不被数值拦），也不会出现异常
  const before = { ...snap.pet };
  let evs = h.act(0, 'feed', 'riceball');
  const feedAct = lastOfType(evs, 'act');
  assert.ok(feedAct, '低数值时仍能喂饭');
  assert.equal(h.snap().pet.hunger, Math.min(100, before.hunger + 20));
  evs = h.act(1, 'bath', 'bubbles');
  assert.ok(lastOfType(evs, 'act'), '低数值时仍能洗澡');
  assert.equal(h.snap().status, 'playing');
  // 补完这一天的动作并睡觉：不会因为数值低而被拦
  h.act(0, 'play', 'yarn');
  h.act(1, 'feed', 'soup');
  h.act(0, 'walk', 'park');
  h.act(1, 'train', 'ball');
  assert.equal(h.snap().canSleep, true);
  h.sleep(0);
  h.sleep(1);
  h.advanceNight();
  assert.equal(h.snap().status, 'playing');
  assert.equal(h.snap().day, 4);

  // 之后认真照顾：数值可以恢复（不会永久损伤）
  const recovery = [
    [0, 'feed', 'riceball'],
    [1, 'feed', 'soup'],
    [0, 'bath', 'bubbles'],
    [1, 'bath', 'milk'],
    [0, 'feed', 'riceball'],
    [1, 'feed', 'riceball'],
  ];
  for (const [slot, action, choice] of recovery) {
    const e = lastOfType(h.act(slot, action, choice), 'act');
    assert.ok(e, `恢复日动作应成功：${action}/${choice}`);
  }
  snap = h.snap();
  assert.ok(snap.pet.hunger > 60, `喂食后饥饿应明显恢复（实际 ${snap.pet.hunger}）`);
  assert.ok(snap.pet.clean > 60, `洗澡后清洁应明显恢复（实际 ${snap.pet.clean}）`);
  assert.ok(snap.pet.mood > 60, `照顾后心情应明显恢复（实际 ${snap.pet.mood}）`);
  assert.ok(snap.pet.energy > 40);
  assert.equal(snap.low.length, 0, '认真照顾一天后，低数值提醒应全部解除');
  assert.equal(snap.status, 'playing');
  assert.equal(h.result(), null);
  // 阶段不会因低数值倒退（训练流第 1 周已到圆团）
  assert.ok(snap.stage >= 2);
  assert.equal(snap.stage, Math.max(2, snap.stage));
  // 数值是整数、无 NaN / Infinity
  for (const key of ['hunger', 'clean', 'mood', 'energy']) {
    assert.ok(Number.isInteger(snap.pet[key]), `${key} 应为整数`);
  }
  assertSnapshotSerializable(snap, 'recovered snapshot');

  // 数值下限：连续只训练 7 天，饥饿停在 0，其余数值始终在 0..100
  const hLow = createHarness();
  hLow.newGame(1);
  for (let d = 0; d < 7; d += 1) {
    playDay(hLow, PLANS.trainonly, { continueWeek: d === 6 });
  }
  const lowSnap = hLow.snap();
  assert.equal(lowSnap.day, 1);
  assert.equal(lowSnap.week, 2);
  assert.equal(lowSnap.pet.hunger, 0);
  for (const key of ['hunger', 'clean', 'mood', 'energy']) {
    assert.ok(Number.isInteger(lowSnap.pet[key]) && lowSnap.pet[key] >= 0 && lowSnap.pet[key] <= 100, `${key} 应在 0..100`);
    assert.ok(Number.isInteger(lowSnap.pet[key]), `${key} 应为整数`);
  }
  assert.ok(lowSnap.low.includes('hunger'));
  assertSnapshotSerializable(lowSnap, 'low stats snapshot');
});

test('快照契约与结算结构：体积、字段、事件可序列化、tick 幂等', () => {
  const h = createHarness();
  h.newGame(1);
  // 菜单与游玩快照必备字段
  let snap = h.snap();
  for (const key of ['game', 'status', 'players', 'catalog', 'save', 'week', 'day', 'pet', 'ap', 'coins', 'bond', 'low', 'feed', 'last', 'memories', 'items', 'pendingSettle', 'final', 'canSleep']) {
    assert.ok(key in snap, `快照缺少字段 ${key}`);
  }
  assert.ok(h.scope.get(1).data, '自动存档应已写入');
  const slotStandard = snap.save.slots[0];
  for (const key of ['slot', 'empty', 'title', 'subtitle', 'detail', 'updatedAt']) {
    assert.ok(key in slotStandard, `槽位摘要缺少字段 ${key}`);
  }
  assert.equal(typeof snap.save.savedAt, 'number');

  // 事件都可 JSON 序列化，带 type
  const evs = h.act(0, 'feed', 'riceball');
  for (const ev of evs) {
    assert.equal(typeof ev.type, 'string');
    assert.doesNotThrow(() => JSON.stringify(ev));
  }
  // 不 drain 也不影响后续；tick 在非夜晚状态幂等
  const beforeTick = JSON.stringify(h.snap());
  for (let i = 0; i < 10; i += 1) h.tick(DT);
  assert.equal(JSON.stringify(h.snap()), beforeTick);
  // 事件读取即清空
  const drained = h.act(1, 'play', 'yarn');
  assert.ok(drained.length >= 1);
  assert.deepEqual(h.drain(), []);

  // 连夜过完 4 周后检查最终结构；同时检查每次 snapshot 体积都可控
  const h2 = createHarness();
  h2.newGame(1);
  let maxBytes = 0;
  const probe = () => {
    const s = JSON.stringify(h2.snap());
    if (s.length > maxBytes) maxBytes = s.length;
  };
  probe();
  for (let w = 0; w < 4; w += 1) {
    for (let d = 0; d < DAYS_PER_WEEK; d += 1) {
      for (const [slot, action, choice] of PLANS.good) {
        h2.act(slot, action, choice);
        probe();
      }
      h2.sleep(0);
      h2.sleep(1);
      const n = h2.advanceNight();
      void n;
      probe();
      if (h2.snap().status === 'weekSettle') {
        h2.input(0, { type: 'continue' });
        probe();
      }
    }
  }
  assert.ok(maxBytes < 20 * 1024, `全程快照最大 ${maxBytes} 字节，应 < 20KB`);
  assert.equal(h2.snap().status, 'finished');
  const result = h2.result();
  assert.equal(result.winner, null);
  assert.equal(result.reason, 'week-clear');
  assert.equal(result.stats.coop, true);
  assert.equal(result.stats.title, '团子毕业礼');
  assert.deepEqual(Object.keys(result).sort(), ['reason', 'stats', 'winner']);
  assert.equal(typeof result.stats.summary, 'string');
  assert.ok(Array.isArray(result.stats.notes));
  assert.equal(result.stats.notes.length, 6);
  assert.doesNotThrow(() => JSON.stringify(result));
  // 参数耦合：CATALOG 中每个动作/选项都对应真实的数值变化定义
  for (const action of ACTIONS) {
    assert.ok(action.choices.length >= 2, `${action.id} 至少 2 个选项`);
    for (const choice of action.choices) {
      assert.equal(typeof choice.text, 'string');
      assert.ok(choice.text.length > 4);
      assert.ok(choice.cost === 0 || choice.cost === 2);
      assert.ok(choice.growth >= 1);
      const keys = Object.keys(choice.effects);
      assert.ok(keys.length >= 1, `${action.id}/${choice.id} 至少改变一项数值`);
      for (const k of keys) {
        assert.ok(['hunger', 'clean', 'mood', 'energy'].includes(k));
        assert.ok(Number.isInteger(choice.effects[k]) && choice.effects[k] !== 0);
      }
    }
  }
  // 动作表包含任务要求的五种互动
  assert.deepEqual(
    ACTIONS.map((a) => a.id),
    ['feed', 'bath', 'play', 'train', 'walk']
  );
  assert.equal(ITEMS.length, 4);
  assert.equal(MEMORIES.length, 4);
});

/* ========================================================================== *
 * Season 2 新增测试：访客事件 / 小窝商店 / 性格天赋 / 多结局 / 团子接接乐 / 旧档兼容
 * ========================================================================== */

/** 用指定行动消耗剩余行动力并过夜；周结算自动继续（不处理当日访客 → 访客当晚告辞）。 */
function endDayWith(h, action = 'play', choice = 'yarn') {
  let guard = 0;
  while (h.snap().status === 'playing' && guard < 16) {
    const snap = h.snap();
    const slot = snap.ap[0] > 0 ? 0 : snap.ap[1] > 0 ? 1 : -1;
    if (slot < 0) break;
    h.act(slot, action, choice);
    guard += 1;
  }
  if (h.snap().status === 'weekSettle') {
    h.input(0, { type: 'continue' });
    return h.snap();
  }
  h.sleep(0);
  h.sleep(1);
  h.advanceNight();
  if (h.snap().status === 'weekSettle') h.input(0, { type: 'continue' });
  return h.snap();
}

test('S2 数据表：14 访客事件、5 性格、5 升级×2 级、3 消耗品、2 装饰、8 结局', () => {
  assert.ok(EVENT_CARDS.length >= 10, `访客事件至少 10 个（实际 ${EVENT_CARDS.length}）`);
  assert.equal(new Set(EVENT_CARDS.map((e) => e.id)).size, EVENT_CARDS.length);
  for (const ev of EVENT_CARDS) {
    assert.ok(ev.guest && ev.title && ev.text && ev.icon, `${ev.id} 应有访客/标题/对白/图标`);
    assert.ok(ev.choices.length >= 2 && ev.choices.length <= 3, `${ev.id} 应有 2–3 个分支`);
    assert.ok(
      ev.choices.some((c) => c.talent || c.keepsake || c.bond || c.cost || c.gain || c.requires),
      `${ev.id} 每个分支都应有后果或条件`,
    );
    for (const c of ev.choices) {
      assert.ok(c.label && c.desc);
      if (c.talent) assert.ok(TALENT_IDS.includes(c.talent));
      if (c.cost) assert.ok(Number.isInteger(c.cost) && c.cost > 0);
      if (c.keepsake) assert.ok(KEEPSAKES.some((k) => k.id === c.keepsake));
      if (c.requires) {
        const key = c.requires.upgrade || c.requires.decor;
        assert.ok(SHOP_UPGRADES.some((u) => u.id === key) || SHOP_DECOR.some((d) => d.id === key));
      }
    }
  }
  // 可重复遇到不同分支：带「升级/装饰解锁」的事件 ≥6 个、带天赋分支的事件 ≥8 个、天赋覆盖 ≥4 种
  assert.ok(EVENT_CARDS.filter((ev) => ev.choices.some((c) => c.requires)).length >= 6);
  assert.ok(EVENT_CARDS.filter((ev) => ev.choices.some((c) => c.talent)).length >= 8);
  assert.ok(new Set(EVENT_CARDS.flatMap((ev) => ev.choices.map((c) => c.talent).filter(Boolean))).size >= 4);
  assert.equal(PERSONALITIES.length, 5);
  assert.equal(new Set(PERSONALITIES.map((p) => p.id)).size, 5);
  assert.deepEqual(PERSONALITIES.map((p) => p.id), TALENT_IDS);
  for (const p of PERSONALITIES) {
    assert.ok(p.name && p.talentName && p.en && p.desc && p.color);
    assert.ok(TALENT_IDS.includes(p.id));
    assert.ok(ACTIONS.some((a) => a.id === p.action));
  }
  assert.equal(SHOP_UPGRADES.length, 5);
  for (const u of SHOP_UPGRADES) {
    assert.equal(u.maxLevel, 2);
    assert.equal(u.costs.length, 2);
    assert.ok(u.costs[1] > u.costs[0] && u.costs[0] > 0);
    assert.equal(u.bonus.length, 2);
    assert.ok(TALENT_IDS.includes(u.talent));
    assert.ok(ACTIONS.some((a) => a.id === u.action));
    for (const b of u.bonus) {
      assert.ok(b.effects && Object.keys(b.effects).length >= 1);
      for (const k of Object.keys(b.effects)) {
        assert.ok(['hunger', 'clean', 'mood', 'energy'].includes(k));
        assert.ok(Number.isInteger(b.effects[k]) && b.effects[k] !== 0);
      }
    }
  }
  assert.equal(SHOP_SUPPLIES.length, 3);
  for (const s of SHOP_SUPPLIES) {
    assert.ok(s.cost > 0 && s.desc && s.label);
    assert.ok(TALENT_IDS.length === 5);
    for (const k of Object.keys(s.effects)) assert.ok(['hunger', 'clean', 'mood', 'energy'].includes(k));
  }
  assert.equal(SHOP_DECOR.length, 2);
  assert.deepEqual(SHOP_DECOR.map((d) => d.id).sort(), ['sofa', 'starlamp']);
  // 商店静态目录与导出表一致
  assert.equal(SHOP_CATALOG.upgrades.length, SHOP_UPGRADES.length);
  assert.equal(SHOP_CATALOG.supplies.length, SHOP_SUPPLIES.length);
  assert.equal(SHOP_CATALOG.decor.length, SHOP_DECOR.length);
  // 结局：旧 3 + 天赋 5 = 8；每个天赋结局都有对应性格/天赋
  assert.equal(ENDING_CATALOG.length, 8);
  assert.equal(Object.keys(ENDINGS).length, 8);
  assert.deepEqual(ENDING_CATALOG.map((e) => e.id).sort(), ['explorer', 'gentle', 'gourmet', 'scholar', 'spa', 'stage', 'star', 'warm']);
  for (const t of TALENT_IDS) {
    assert.ok(TALENT_ENDINGS[t] && ENDINGS[TALENT_ENDINGS[t].ending]);
    assert.ok(ENDING_CATALOG.some((e) => e.kind === 'talent' && e.talent === t));
  }
  assert.equal(KEEPSAKES.length, 6);
  assert.ok(TALENT_ENDING_THRESHOLD >= 3 && TALENT_ENDING_MIN_CARE >= 50);
  // 旧数据表不变
  assert.equal(ITEMS.length, 4);
  assert.equal(MEMORIES.length, 4);
  assert.equal(ACTIONS.length, 5);
});

test('S2 新档快照：访客/性格/天赋/商店/小游戏默认值、事件契约与体积可控', () => {
  const h = createHarness();
  const evs = h.newGame(1);
  const evNew = lastOfType(evs, 'event-new');
  assert.ok(evNew, '新档第 1 天门口应有一位访客');
  assert.equal(evNew.event.id, 'lost-bee');
  let snap = h.snap();
  assert.equal(snap.event.id, 'lost-bee');
  assert.equal(snap.event.guest, '迷路的小蜜蜂');
  assert.equal(snap.event.choices.length, 3);
  assert.equal(snap.event.choices[0].id, 'send');
  assert.equal(snap.event.choices[0].locked, false);
  assert.equal(snap.event.choices[2].id, 'garden');
  assert.equal(snap.event.choices[2].locked, true, '未买窗边小花园时花园选项应锁定');
  assert.equal(snap.event.choices[2].requiresText, '需要「窗边小花园」');
  assert.equal(snap.event.choices[2].talent, 'explorer');
  assert.equal(snap.personality.id, null);
  assert.equal(snap.personality.name, '刚见面');
  assert.deepEqual(snap.talents, { foodie: 0, neat: 0, playful: 0, scholar: 0, explorer: 0 });
  assert.deepEqual(snap.upgrades, { kitchen: 0, bathtub: 0, toybox: 0, bookshelf: 0, garden: 0 });
  assert.deepEqual(snap.supplies, { sweetbun: 0, bubble: 0, storybook: 0 });
  assert.deepEqual(snap.decor, []);
  assert.deepEqual(snap.keepsakes, []);
  assert.deepEqual(snap.eventLog, []);
  assert.equal(snap.shop.upgrades.length, 5);
  assert.equal(snap.shop.supplies.length, 3);
  assert.equal(snap.shop.decor.length, 2);
  assert.equal(snap.endingCatalog.length, 8);
  assert.ok(snap.endingCatalog.every((e) => e.unlocked === false));
  assert.equal(snap.minigame, null);
  assert.equal(snap.minigameInfo.available, true);
  assert.equal(snap.minigameInfo.playedToday, false);
  assert.equal(snap.minigameInfo.talent, 'playful');
  assert.equal(snap.minigameInfo.rounds, MINIGAME_ROUNDS);
  assert.deepEqual(snap.pet, { hunger: 68, clean: 72, mood: 74, energy: 70, stage: 1, stageName: '幼团', growth: 0 });
  assert.ok(JSON.stringify(snap).length < 20 * 1024, `含 Season 2 字段的新档快照应 < 20KB（实际 ${JSON.stringify(snap).length}）`);
  // 菜单态：安全默认
  const menu = createHarness().snap();
  assert.equal(menu.event, null);
  assert.equal(menu.personality, null);
  assert.equal(menu.minigame, null);
  assert.equal(menu.shop.upgrades.length, 5);
  assert.equal(menu.endingCatalog.length, 8);
});

test('S2 访客事件：选择/跳过生效、过期与坏输入忽略、已处理不重复、每日换新访客、同日读档不刷访客', () => {
  const h = createHarness();
  h.newGame(1);
  const before = h.snap();
  assert.equal(before.event.id, 'lost-bee');
  // 坏输入：事件仍在、不产生结果
  for (const bad of [null, undefined, 'event', 42, [], {}, { type: 'event' }, { type: 'event', choice: 'x' }, { type: 'event', choice: 99 }, { type: 'event', choice: -2 }, { type: 'event', choice: 1.5 }]) {
    assert.doesNotThrow(() => h.input(0, bad));
  }
  h.input(0, { type: 'event' });
  assert.equal(h.snap().event.id, 'lost-bee');
  assert.equal(h.snap().eventLog.length, 0);
  // 过期 id：忽略
  assert.deepEqual(h.input(0, { type: 'event', id: 'no-such-event', choice: 0 }), []);
  assert.equal(h.snap().event.id, 'lost-bee');
  // 选「把它送回花丛」：心情 +5、体力 −3、成长 +1
  const evs = h.input(0, { type: 'event', id: 'lost-bee', choice: 0 });
  const res = lastOfType(evs, 'event-result');
  assert.ok(res);
  assert.equal(res.eventId, 'lost-bee');
  assert.equal(res.choice, 0);
  assert.equal(res.choiceId, 'send');
  assert.equal(res.by, 0);
  assert.equal(res.skipped, false);
  assert.deepEqual(res.effects, { mood: 5, energy: -3 });
  assert.equal(res.growth, 1);
  assert.equal(res.bond, 0);
  assert.equal(res.coinDelta, 0);
  assert.equal(res.keepsake, null);
  assert.equal(res.talentGain, 0);
  let snap = h.snap();
  assert.equal(snap.event, null, '处理完事件后清空');
  assert.equal(snap.pet.mood, Math.min(100, before.pet.mood + 5));
  assert.equal(snap.pet.energy, before.pet.energy - 3);
  assert.equal(snap.growth, 1);
  assert.equal(snap.coins, 2);
  assert.equal(snap.eventLog.length, 1);
  assert.equal(snap.eventLog[0].eventId, 'lost-bee');
  assert.equal(snap.eventLog[0].choiceLabel, '把它送回花丛');
  const stored = h.scope.get(1).data;
  assert.equal(stored.eventId, null);
  assert.equal(stored.lastEventId, 'lost-bee');
  assert.equal(stored.eventsSeen, 1);
  assert.equal(stored.eventDay, '1-1');
  // 已处理：重复或换选择都忽略
  assert.deepEqual(h.input(1, { type: 'event', id: 'lost-bee', choice: 1 }), []);
  assert.equal(h.snap().eventLog.length, 1);
  assert.equal(h.snap().pet.clean, before.pet.clean, '重复选择不再生效');
  // 过夜 → 新一天带来新访客（不与上一张重复）
  for (const slot of [0, 1]) for (let i = 0; i < 3; i += 1) h.act(slot, 'feed', 'riceball');
  h.sleep(0);
  h.sleep(1);
  const night = h.advanceNight();
  assert.ok(lastOfType(night.events, 'day-start'));
  const evNew = lastOfType(night.events, 'event-new');
  assert.ok(evNew);
  snap = h.snap();
  assert.equal(snap.day, 2);
  assert.ok(snap.event && snap.event.id !== 'lost-bee', '新一天的访客不应与上一张相同');
  assert.equal(snap.event.id, evNew.event.id);
  // 跳过今天的访客：只记日志，不改任何数值
  const beforeSkip = JSON.stringify({ pet: snap.pet, coins: snap.coins, bond: snap.bond, talents: snap.talents, growth: snap.growth });
  const skipped = h.input(1, { type: 'event', id: snap.event.id, choice: -1 });
  const skipRes = lastOfType(skipped, 'event-result');
  assert.ok(skipRes);
  assert.equal(skipRes.skipped, true);
  assert.equal(skipRes.choiceId, 'skip');
  assert.equal(skipRes.choiceLabel, '先不理会');
  assert.equal(JSON.stringify({ pet: h.snap().pet, coins: h.snap().coins, bond: h.snap().bond, talents: h.snap().talents, growth: h.snap().growth }), beforeSkip, '跳过不应改变数值');
  assert.equal(h.snap().event, null);
  assert.equal(h.snap().eventLog.length, 2);
  // 同一天读档：已处理过访客，不应重复刷一位
  const h2 = createHarness({ store: h.store });
  h2.load(1);
  assert.equal(h2.snap().day, 2);
  assert.equal(h2.snap().event, null, '已处理过访客的当天读档不应重复刷访客');
  assert.equal(h2.snap().eventLog.length, 2);
  // 睡觉期间：不保留访客；新输入被安全拒绝
  for (const slot of [0, 1]) for (let i = 0; i < 3; i += 1) h2.act(slot, 'feed', 'riceball');
  h2.sleep(0);
  h2.sleep(1);
  assert.equal(h2.snap().status, 'sleeping');
  assert.equal(h2.snap().event, null);
  assert.equal(lastOfType(h2.input(0, { type: 'event', choice: 0 }), 'reject').code, 'sleeping');
  assert.equal(lastOfType(h2.input(0, { type: 'shop', op: 'buy', id: 'sweetbun' }), 'reject').code, 'sleeping');
  assert.equal(lastOfType(h2.input(0, { type: 'use', id: 'sweetbun' }), 'reject').code, 'sleeping');
  assert.equal(lastOfType(h2.input(0, { type: 'minigame', op: 'start' }), 'reject').code, 'sleeping');
  // 睡醒后第 3 天：又有新访客
  h2.advanceNight();
  assert.equal(h2.snap().day, 3);
  assert.ok(h2.snap().event);
});

test('S2 访客抉择：性格契合额外天赋、不契合只 +1、金币不足拒绝、锁定选项拒绝、事件不跨天', () => {
  // ---- 契合：每天用「玩耍」把性格固定为玩心艺术家；遇到带玩心天赋的免费分支 → 天赋 +2、心情额外 +2 ----
  {
    const h = createHarness();
    h.newGame(1);
    let target = null;
    for (let d = 0; d < 16 && !target; d += 1) {
      let guard = 0;
      while (guard < 8 && h.snap().status === 'playing' && (h.snap().ap[0] > 0 || h.snap().ap[1] > 0)) {
        const snap = h.snap();
        h.act(snap.ap[0] > 0 ? 0 : 1, 'play', 'yarn');
        guard += 1;
      }
      const snap = h.snap();
      assert.equal(snap.personality.id, 'playful');
      const ev = snap.event;
      if (ev) {
        const idx = ev.choices.findIndex((c) => c.talent === 'playful' && !c.locked && c.cost === 0);
        if (idx >= 0) {
          target = { snap, ev, idx, choice: ev.choices[idx] };
          break;
        }
      }
      if (snap.status === 'playing' && snap.ap[0] === 0 && snap.ap[1] === 0) {
        h.sleep(0);
        h.sleep(1);
        h.advanceNight();
        if (h.snap().status === 'weekSettle') h.input(0, { type: 'continue' });
      }
    }
    assert.ok(target, '16 天内应遇到与玩心艺术家契合的访客分支');
    const { snap: sBefore, ev, idx, choice } = target;
    assert.equal(choice.affinity, true, '事件卡应标注与本局性格契合');
    const def = EVENT_CARDS.find((e) => e.id === ev.id).choices.find((c) => c.id === choice.id);
    const beforeStats = { ...sBefore.pet };
    const beforeGrowth = sBefore.growth;
    const evs = h.input(0, { type: 'event', id: ev.id, choice: idx });
    const res = lastOfType(evs, 'event-result');
    assert.ok(res);
    assert.equal(res.choiceId, choice.id);
    assert.equal(res.affinity, true);
    assert.equal(res.talent, 'playful');
    assert.equal(res.talentGain, 2, '契合时天赋 +2');
    // 数值 = 基础效果 + 契合额外心情 +2（按 0..100 夹紧）
    const expected = {};
    for (const k of ['hunger', 'clean', 'mood', 'energy']) {
      let after = Math.min(100, Math.max(0, beforeStats[k] + (Number(def.effects && def.effects[k]) || 0)));
      if (k === 'mood') after = Math.min(100, Math.max(0, after + 2));
      if (after !== beforeStats[k]) expected[k] = after - beforeStats[k];
    }
    assert.deepEqual(res.effects, expected);
    assert.equal(res.growth, Math.max(0, Number(def.growth) || 0));
    assert.equal(h.snap().talents.playful, 2);
    assert.equal(h.snap().growth, beforeGrowth + (Math.max(0, Number(def.growth) || 0)));
    assert.equal(h.snap().eventLog.at(-1).talent, 'playful');
    assert.equal(h.snap().eventLog.at(-1).affinity, true);
  }
  // ---- 不契合：每天用喂饭收尾 → 小美食家；遇到非美食天赋的免费分支 → 天赋只 +1 ----
  {
    const h = createHarness();
    h.newGame(1);
    let target = null;
    for (let d = 0; d < 16 && !target; d += 1) {
      let guard = 0;
      while (guard < 8 && h.snap().status === 'playing' && (h.snap().ap[0] > 0 || h.snap().ap[1] > 0)) {
        const snap = h.snap();
        h.act(snap.ap[0] > 0 ? 0 : 1, 'feed', 'riceball');
        guard += 1;
      }
      const snap = h.snap();
      assert.equal(snap.personality.id, 'foodie');
      const ev = snap.event;
      if (ev) {
        const idx = ev.choices.findIndex((c) => c.talent && c.talent !== 'foodie' && !c.locked && c.cost === 0);
        if (idx >= 0) {
          target = { snap, ev, idx, choice: ev.choices[idx] };
          break;
        }
      }
      if (snap.status === 'playing' && snap.ap[0] === 0 && snap.ap[1] === 0) {
        h.sleep(0);
        h.sleep(1);
        h.advanceNight();
        if (h.snap().status === 'weekSettle') h.input(0, { type: 'continue' });
      }
    }
    assert.ok(target, '16 天内应遇到非美食天赋的访客分支');
    const { ev, idx, choice } = target;
    const res = lastOfType(h.input(1, { type: 'event', id: ev.id, choice: idx }), 'event-result');
    assert.ok(res);
    assert.equal(res.affinity, false);
    assert.equal(res.talent, choice.talent);
    assert.equal(res.talentGain, 1);
    assert.equal(h.snap().talents[choice.talent], 1);
    assert.equal(h.snap().talents.foodie, 0);
  }
  // ---- 金币不足：花光 2 金币后选带 cost 的分支 → 拒绝、事件仍在、数值不变 ----
  {
    const h = createHarness();
    h.newGame(1);
    h.act(0, 'feed', 'pudding');
    assert.equal(h.snap().coins, 0);
    let target = null;
    for (let d = 0; d < 16 && !target; d += 1) {
      const snap = h.snap();
      if (snap.status === 'weekSettle') {
        h.input(0, { type: 'continue' });
        continue;
      }
      const ev = snap.event;
      if (ev) {
        const idx = ev.choices.findIndex((c) => c.cost > 0 && !c.locked);
        if (idx >= 0) {
          target = { snap, ev, idx };
          break;
        }
      }
      endDayWith(h, 'play', 'yarn');
    }
    assert.ok(target, '16 天内应遇到带金币花费的访客分支');
    const { snap: s0, ev, idx } = target;
    const beforeAll = JSON.stringify({ pet: s0.pet, coins: s0.coins, bond: s0.bond, talents: s0.talents, growth: s0.growth, event: s0.event });
    const evs = h.input(1, { type: 'event', id: ev.id, choice: idx });
    const rej = lastOfType(evs, 'reject');
    assert.equal(rej.code, 'no-coins');
    assert.equal(rej.by, 1);
    assert.equal(ofType(evs, 'event-result').length, 0);
    const nowSnap = h.snap();
    assert.equal(JSON.stringify({ pet: nowSnap.pet, coins: nowSnap.coins, bond: nowSnap.bond, talents: nowSnap.talents, growth: nowSnap.growth, event: nowSnap.event }), beforeAll);
    // 同一事件换成免费分支仍可用
    const freeIdx = ev.choices.findIndex((c) => !c.locked && !c.cost);
    assert.ok(freeIdx >= 0);
    assert.ok(lastOfType(h.input(0, { type: 'event', id: ev.id, choice: freeIdx }), 'event-result'));
    assert.equal(h.snap().event, null);
    assert.equal(h.snap().coins, 0);
  }
  // ---- 锁定选项：第 1 天「迷路的小蜜蜂」的花园分支需要窗边小花园 → 未购买时拒绝且事件仍在 ----
  {
    const h = createHarness();
    h.newGame(1);
    const snap = h.snap();
    assert.equal(snap.event.id, 'lost-bee');
    const lockedIdx = snap.event.choices.findIndex((c) => c.locked);
    assert.ok(lockedIdx >= 0);
    assert.equal(snap.event.choices[lockedIdx].requiresText, '需要「窗边小花园」');
    const before = JSON.stringify({ pet: snap.pet, coins: snap.coins, bond: snap.bond, talents: snap.talents, growth: snap.growth, event: snap.event });
    const evs = h.input(0, { type: 'event', id: 'lost-bee', choice: lockedIdx });
    const rej = lastOfType(evs, 'reject');
    assert.equal(rej.code, 'locked');
    assert.equal(rej.by, 0);
    assert.equal(ofType(evs, 'event-result').length, 0);
    assert.equal(JSON.stringify({ pet: h.snap().pet, coins: h.snap().coins, bond: h.snap().bond, talents: h.snap().talents, growth: h.snap().growth, event: h.snap().event }), before);
    // 选免费的「留在窗台看它歇一会儿」仍可用：心情 +4、清洁 +2
    const okEvs = h.input(1, { type: 'event', id: 'lost-bee', choice: 1 });
    const res = lastOfType(okEvs, 'event-result');
    assert.equal(res.choiceId, 'watch');
    assert.deepEqual(res.effects, { mood: 4, clean: 2 });
    assert.equal(h.snap().event, null);
  }
  // ---- 事件不跨天：第 1 天不处理直接睡觉，第 2 天访客被替换且 eventsSeen 不增加 ----
  {
    const h = createHarness();
    h.newGame(1);
    for (const slot of [0, 1]) for (let i = 0; i < 3; i += 1) h.act(slot, 'feed', 'riceball');
    h.sleep(0);
    h.sleep(1);
    h.advanceNight();
    const snap = h.snap();
    assert.equal(snap.day, 2);
    assert.ok(snap.event && snap.event.id !== 'lost-bee');
    assert.equal(snap.eventsSeen, 0, '没处理的访客不计入已处理');
  }
});

test('S2 小窝商店：升级 Lv1/Lv2 加成、消耗品购买/使用、满级/金币不足/未知商品/坏输入安全', () => {
  const h = createHarness();
  h.newGame(1);
  playWeeks(h, PLANS.good, 2); // 两周后：第 3 周第 1 天，金币 18
  let snap = h.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.week, 3);
  assert.equal(snap.day, 1);
  assert.equal(snap.coins, 18);
  assert.equal(snap.personality.id, 'foodie');
  // 买小厨房 L1（5 金币）→ 美食天赋 +1
  let evs = h.input(0, { type: 'shop', op: 'upgrade', id: 'kitchen' });
  let shopEv = lastOfType(evs, 'shop');
  assert.ok(shopEv);
  assert.equal(shopEv.op, 'upgrade');
  assert.equal(shopEv.kind, 'upgrade');
  assert.equal(shopEv.id, 'kitchen');
  assert.equal(shopEv.level, 1);
  assert.equal(shopEv.cost, 5);
  assert.equal(shopEv.coins, 13);
  assert.equal(shopEv.talent, 'foodie');
  assert.equal(shopEv.talentGain, 1);
  assert.equal(shopEv.by, 0);
  snap = h.snap();
  assert.equal(snap.coins, 13);
  assert.equal(snap.upgrades.kitchen, 1);
  assert.equal(snap.talents.foodie, 1);
  // 买 L2（8 金币）
  evs = h.input(1, { type: 'shop', op: 'upgrade', id: 'kitchen' });
  shopEv = lastOfType(evs, 'shop');
  assert.equal(shopEv.level, 2);
  assert.equal(shopEv.cost, 8);
  assert.equal(shopEv.by, 1);
  snap = h.snap();
  assert.equal(snap.coins, 5);
  assert.equal(snap.upgrades.kitchen, 2);
  assert.equal(snap.talents.foodie, 2);
  assert.equal(h.scope.get(1).data.upgrades.kitchen, 2);
  assert.equal(h.scope.get(1).data.talents.foodie, 2);
  // 满级再升级 → 拒绝
  evs = h.input(0, { type: 'shop', op: 'upgrade', id: 'kitchen' });
  assert.equal(lastOfType(evs, 'reject').code, 'max-level');
  assert.equal(h.snap().coins, 5);
  // 买蜜糖小团（2 金币）→ 剩 3；再升级泡泡浴缸（5 金币）→ 金币不足拒绝
  evs = h.input(0, { type: 'shop', op: 'buy', id: 'sweetbun' });
  shopEv = lastOfType(evs, 'shop');
  assert.equal(shopEv.op, 'buy');
  assert.equal(shopEv.kind, 'supply');
  assert.equal(shopEv.id, 'sweetbun');
  assert.equal(shopEv.cost, 2);
  snap = h.snap();
  assert.equal(snap.coins, 3);
  assert.equal(snap.supplies.sweetbun, 1);
  evs = h.input(0, { type: 'shop', op: 'upgrade', id: 'bathtub' });
  assert.equal(lastOfType(evs, 'reject').code, 'no-coins');
  snap = h.snap();
  assert.equal(snap.upgrades.bathtub, 0);
  assert.equal(snap.coins, 3);
  // 未知 op / 未知 id / 坏负载：全部忽略，不扣钱不改状态
  const guarded = JSON.stringify({ coins: snap.coins, upgrades: snap.upgrades, supplies: snap.supplies, decor: snap.decor, talents: snap.talents });
  const badShops = [
    null, undefined, 'x', 42, [], {},
    { type: 'shop' },
    { type: 'shop', op: 'buy' },
    { type: 'shop', op: 'buy', id: 'nope' },
    { type: 'shop', op: 'upgrade', id: 'nope' },
    { type: 'shop', op: 'upgrade', id: 'kitchen', level: 1, coins: 999, cost: 0 },
    { type: 'shop', op: 'sell', id: 'kitchen' },
    { type: 'shop', op: 'buy', id: '__proto__' },
  ];
  for (const p of badShops) assert.doesNotThrow(() => h.input(0, p));
  snap = h.snap();
  assert.equal(JSON.stringify({ coins: snap.coins, upgrades: snap.upgrades, supplies: snap.supplies, decor: snap.decor, talents: snap.talents }), guarded);
  // 升级后喂饭：基础 {hunger:20,energy:4,mood:2} + L1 {hunger:4,mood:1} + L2 {hunger:4,mood:1}；成长 1+1
  const preAct = h.snap();
  evs = h.act(0, 'feed', 'riceball');
  const act = lastOfType(evs, 'act');
  assert.equal(act.upgrade.id, 'kitchen');
  assert.equal(act.upgrade.label, '暖炉小厨房');
  assert.equal(act.upgrade.level, 2);
  assert.equal(act.upgrade.growth, 1, '小厨房 L2 额外成长 +1');
  assert.equal(act.growth, 2, '基础成长 1 + 小厨房 L2 成长 1');
  assert.equal(h.snap().growth, preAct.growth + 2);
  // 实际数值 = 基础 + 升级加成（按 0..100 夹紧；四维已接近 100 时只记实际增量）
  const expPet = { ...preAct.pet };
  for (const k of ['hunger', 'mood']) expPet[k] = Math.min(100, expPet[k] + 20);
  expPet.energy = Math.min(100, expPet.energy + 4);
  for (const k of ['hunger', 'mood']) expPet[k] = Math.min(100, expPet[k] + 4);
  expPet.mood = Math.min(100, expPet.mood + 1);
  for (const k of ['hunger', 'mood']) expPet[k] = Math.min(100, expPet[k] + 4);
  expPet.mood = Math.min(100, expPet.mood + 1);
  for (const k of ['hunger', 'clean', 'mood', 'energy']) assert.equal(h.snap().pet[k], expPet[k], `喂饭升级后 ${k}`);
  const expectDeltas = {};
  for (const k of ['hunger', 'clean', 'mood', 'energy']) {
    if (h.snap().pet[k] !== preAct.pet[k]) expectDeltas[k] = h.snap().pet[k] - preAct.pet[k];
  }
  assert.deepEqual(act.effects, expectDeltas);
  assert.equal(
    Object.keys(act.upgrade.effects).every((k) => ['hunger', 'mood'].includes(k) && act.upgrade.effects[k] >= 0) ||
      Object.keys(act.upgrade.effects).length === 0,
    true,
  );
  // 使用消耗品：蜜糖小团 饱食 +12、心情 +6、成长 +1；库存 -1
  const beforeUse = h.snap();
  evs = h.input(1, { type: 'use', id: 'sweetbun' });
  const useEv = lastOfType(evs, 'use');
  assert.ok(useEv);
  assert.equal(useEv.id, 'sweetbun');
  assert.equal(useEv.by, 1);
  assert.equal(useEv.growth, 1);
  snap = h.snap();
  assert.equal(snap.supplies.sweetbun, 0);
  assert.equal(snap.pet.hunger, Math.min(100, beforeUse.pet.hunger + 12));
  assert.equal(snap.pet.mood, Math.min(100, beforeUse.pet.mood + 6));
  // 库存为 0 再用 → no-item；未知 use 忽略
  evs = h.input(0, { type: 'use', id: 'sweetbun' });
  assert.equal(lastOfType(evs, 'reject').code, 'no-item');
  for (const bad of [null, {}, { type: 'use' }, { type: 'use', id: 'nope' }, { type: 'use', id: 'sweetbun', count: 99 }]) assert.doesNotThrow(() => h.input(0, bad));
  assert.equal(h.snap().supplies.sweetbun, 0);

  // ---- 在低数值档上验证升级加成确实生效（只训练一周 → 第 2 周第 1 天，清洁/心情未封顶）----
  {
    const hLow = createHarness();
    hLow.newGame(1);
    playWeek(hLow, PLANS.trainonly); // 第 2 周第 1 天：金币 8，清洁 ~30、心情 ~81
    let s = hLow.snap();
    assert.equal(s.week, 2);
    assert.ok(s.coins >= 5, `训练周后应有 ≥5 金币（实际 ${s.coins}）`);
    const beforeBuy = s.coins;
    // 买泡泡浴缸 L1（5 金币）→ 香香天赋 +1；洗澡：基础 {clean:24, mood:6, energy:-5} + 泡泡浴缸 L1 {clean:4, mood:1}
    hLow.input(0, { type: 'shop', op: 'upgrade', id: 'bathtub' });
    s = hLow.snap();
    assert.equal(s.coins, beforeBuy - 5);
    assert.equal(s.upgrades.bathtub, 1);
    assert.equal(s.talents.neat, 1);
    assert.ok(s.pet.clean <= 90 && s.pet.mood <= 92, `应存在未封顶空间（clean=${s.pet.clean} mood=${s.pet.mood}）`);
    const pre = hLow.snap();
    const bathEvs = hLow.act(0, 'bath', 'bubbles');
    const bathAct = lastOfType(bathEvs, 'act');
    assert.equal(bathAct.upgrade.id, 'bathtub');
    assert.equal(bathAct.upgrade.level, 1);
    assert.deepEqual(bathAct.upgrade.effects, { clean: 4, mood: 1 });
    assert.equal(hLow.snap().pet.clean, Math.min(100, pre.pet.clean + 28), '泡泡浴 24 + 浴缸 4');
    assert.equal(hLow.snap().pet.mood, Math.min(100, pre.pet.mood + 7), '泡泡浴 6 + 浴缸 1');
    assert.equal(hLow.snap().pet.energy, Math.max(0, pre.pet.energy - 5));
    assert.equal(bathAct.growth, 1);
  }
});

test('S2 装饰加成：云朵沙发让玩耍额外心情 +2；落地星星灯让过夜净变化 +1；不影响未购买流程', () => {
  // 云朵沙发：用「只训练」的一周把心情压到未封顶，再验证玩耍额外 +2 心情
  {
    const h = createHarness();
    h.newGame(1);
    playWeek(h, PLANS.trainonly); // 第 2 周第 1 天：金币 8、心情约 81（未封顶）
    let snap = h.snap();
    assert.equal(snap.week, 2);
    assert.ok(snap.coins >= 6, `训练周后应有 ≥6 金币（实际 ${snap.coins}）`);
    const coinsBefore = snap.coins;
    const evs = h.input(0, { type: 'shop', op: 'buy', id: 'sofa' });
    const ev = lastOfType(evs, 'shop');
    assert.equal(ev.kind, 'decor');
    assert.equal(ev.label, '云朵沙发');
    snap = h.snap();
    assert.deepEqual(snap.decor, ['sofa']);
    assert.equal(snap.coins, coinsBefore - 6);
    // 重复购买 → owned
    assert.equal(lastOfType(h.input(1, { type: 'shop', op: 'buy', id: 'sofa' }), 'reject').code, 'owned');
    assert.equal(h.snap().coins, coinsBefore - 6);
    // 玩耍：基础 {mood:16, energy:-8, clean:-4} + 沙发 {mood:2}；成长 2
    const pre = h.snap();
    assert.ok(pre.pet.mood <= 82, `沙发加成测试需要未封顶的心情（实际 ${pre.pet.mood}）`);
    const actEvs = h.act(0, 'play', 'yarn');
    const act = lastOfType(actEvs, 'act');
    assert.deepEqual(act.upgrade, { id: 'sofa', label: '云朵沙发', level: 1, effects: { mood: 2 }, growth: 0 });
    assert.equal(h.snap().pet.mood, pre.pet.mood + 18, '玩耍 16 + 沙发 2');
    assert.equal(h.snap().pet.energy, Math.max(0, pre.pet.energy - 8));
    assert.equal(h.snap().pet.clean, Math.max(0, pre.pet.clean - 4));
    assert.equal(act.growth, 2);
    // 其它动作不吃沙发加成
    const beforeFeed = h.snap();
    const feedEvs = h.act(0, 'feed', 'riceball');
    assert.equal(lastOfType(feedEvs, 'act').upgrade, null);
    assert.equal(h.snap().pet.hunger, Math.min(100, beforeFeed.pet.hunger + 20));
  }
  // 落地星星灯：睡前心情 +3，再 −2 过夜 → 净 +1（用拉开时间的训练把心情压到 92 再睡）
  {
    const h = createHarness();
    h.newGame(1);
    playWeek(h, PLANS.good); // 第 2 周第 1 天，金币 10
    h.input(0, { type: 'shop', op: 'buy', id: 'starlamp' });
    assert.deepEqual(h.snap().decor, ['starlamp']);
    assert.equal(h.snap().coins, 4);
    // 六次「认字卡」，每次间隔 > 合拍窗口 → 不合拍、心情每次 −1
    const before = h.snap();
    for (let i = 0; i < 3; i += 1) {
      h.act(0, 'train', 'cards');
      h.jump(HARMONY_WINDOW_MS + 5000);
      h.act(1, 'train', 'cards');
      h.jump(HARMONY_WINDOW_MS + 5000);
    }
    const afterActs = h.snap();
    assert.equal(afterActs.pet.mood, before.pet.mood - 6, '6 次训练不合拍：心情 −6');
    assert.equal(afterActs.bond, before.bond);
    assert.deepEqual(afterActs.ap, [0, 0]);
    h.sleep(0);
    const sleepEvs = h.sleep(1);
    // 夜晚中：已应用 +3 与过夜 −2
    const nightSnap = h.snap();
    assert.equal(nightSnap.status, 'sleeping');
    assert.equal(nightSnap.pet.mood, Math.min(100, afterActs.pet.mood + 3) - 2);
    const rest = h.advanceNight();
    assert.ok(lastOfType(rest.events, 'day-start'));
    assert.equal(h.snap().pet.mood, Math.min(100, afterActs.pet.mood + 3) - 2);
    const sleepStart = lastOfType(sleepEvs, 'sleep-start');
    assert.ok(sleepStart);
    assert.deepEqual(sleepStart.overnight, { hunger: -10, clean: -6, mood: -2, energy: 30 });
  }
});

test('S2 团子接接乐：双人时机判定、漏拍/超时、奖励、每日一次、坏输入与状态隔离', () => {
  // ---- 第一局：第 1 回合 P1 太早按（miss）P2 漏拍超时；第 2–6 回合双方完美 ----
  const h = createHarness();
  h.newGame(1);
  let snap = h.snap();
  assert.equal(snap.minigameInfo.available, true);
  assert.equal(snap.minigameInfo.talent, 'playful'); // 第 1 周第 1 天：玩心天赋
  assert.equal(snap.minigameInfo.apCost, 1);
  // 未开局：tap / 坏 op 忽略
  assert.deepEqual(h.input(0, { type: 'minigame', op: 'tap' }), []);
  assert.deepEqual(h.input(0, { type: 'minigame', op: 'nope' }), []);
  assert.deepEqual(h.input(0, { type: 'minigame' }), []);
  assert.equal(h.snap().minigame, null);
  // 开局：双方各消耗 1 行动力；事件仍挂在门口
  let evs = h.input(0, { type: 'minigame', op: 'start' });
  const startEv = lastOfType(evs, 'minigame-start');
  assert.ok(startEv);
  assert.equal(startEv.round, 1);
  assert.equal(startEv.rounds, MINIGAME_ROUNDS);
  assert.equal(startEv.talent, 'playful');
  assert.deepEqual(startEv.ap, [2, 2]);
  snap = h.snap();
  assert.deepEqual(snap.ap, [2, 2]);
  assert.equal(snap.minigame.active, true);
  assert.equal(snap.minigame.round, 1);
  assert.equal(snap.minigameInfo.available, false);
  assert.equal(snap.event.id, 'lost-bee');
  assert.ok(JSON.stringify(snap).length < 20 * 1024);
  // 进行中：开局/行动/睡觉/商店/事件/使用 全部被安全挡下
  assert.equal(lastOfType(h.input(1, { type: 'minigame', op: 'start' }), 'reject').code, 'minigame-busy');
  assert.equal(lastOfType(h.act(0, 'feed', 'riceball'), 'reject').code, 'minigame');
  assert.equal(lastOfType(h.sleep(0), 'reject').code, 'minigame');
  assert.equal(lastOfType(h.input(0, { type: 'shop', op: 'buy', id: 'sweetbun' }), 'reject').code, 'minigame');
  assert.equal(lastOfType(h.input(0, { type: 'use', id: 'sweetbun' }), 'reject').code, 'minigame');
  assert.equal(lastOfType(h.input(0, { type: 'event', id: 'lost-bee', choice: 0 }), 'reject').code, 'minigame');
  // 第 1 回合：P1 立刻按 → 太早（zoneStart ≥ 420ms）→ miss；P2 不按 → 1.5s 超时漏拍
  evs = h.input(0, { type: 'minigame', op: 'tap' });
  let tapEv = lastOfType(evs, 'minigame-tap');
  assert.ok(tapEv);
  assert.equal(tapEv.slot, 0);
  assert.equal(tapEv.round, 1);
  assert.equal(tapEv.tier, 'miss');
  assert.equal(tapEv.points, 0);
  assert.equal(tapEv.bothTapped, false);
  // 同一回合重复点击 / 带伪造字段的 tap 全部忽略
  assert.deepEqual(h.input(0, { type: 'minigame', op: 'tap' }), []);
  assert.deepEqual(h.input(0, { type: 'minigame', op: 'tap', tier: 'perfect', points: 99 }), []);
  assert.equal(h.snap().minigame.taps[0].tier, 'miss');
  // 推进 1.5 秒：超时结算第 1 回合，P2 记为漏拍
  const advEvs = h.advance(MINIGAME_ROUND_MS + 30);
  const r1Ev = lastOfType(advEvs, 'minigame-round');
  assert.ok(r1Ev);
  assert.equal(r1Ev.round, 1);
  assert.equal(r1Ev.taps[0].tier, 'miss');
  assert.equal(r1Ev.taps[1], null);
  assert.deepEqual(r1Ev.missing, [false, true]);
  assert.equal(r1Ev.score, 0);
  snap = h.snap();
  assert.equal(snap.minigame.round, 2);
  // 第 2–6 回合：双方都在完美窗口内点按 → 每回合 6 分
  let endEv = null;
  for (let round = 2; round <= MINIGAME_ROUNDS; round += 1) {
    const live = h.snap().minigame;
    assert.ok(live && live.round === round, `应进入第 ${round} 回合`);
    const target = live.roundStartAt + live.zoneStart + 20;
    h.jump(target - h.now);
    const e0 = h.input(0, { type: 'minigame', op: 'tap' });
    const t0 = lastOfType(e0, 'minigame-tap');
    assert.equal(t0.tier, 'perfect');
    assert.equal(t0.points, MINIGAME_PERFECT_SCORE);
    assert.equal(t0.elapsed, live.zoneStart + 20);
    assert.equal(t0.bothTapped, false);
    const e1 = h.input(1, { type: 'minigame', op: 'tap' });
    const t1 = lastOfType(e1, 'minigame-tap');
    assert.equal(t1.tier, 'perfect');
    assert.equal(t1.bothTapped, true);
    if (round < MINIGAME_ROUNDS) {
      assert.equal(h.snap().minigame.round, round + 1);
    } else {
      endEv = lastOfType(e1, 'minigame-end');
    }
  }
  assert.ok(endEv, '第 6 回合结束应 emit minigame-end');
  // 30 分：金币 +3、心情 +9、饱食 +3（完美 ≥5 次）、成长 +5、默契 +1、玩心天赋 +2（≥28 分）
  assert.equal(endEv.score, 30);
  assert.equal(endEv.perfects, 10);
  assert.equal(endEv.goods, 0);
  assert.equal(endEv.coinsGain, 3);
  assert.equal(endEv.moodGain, 9);
  assert.equal(endEv.hungerGain, 3);
  assert.equal(endEv.growthGain, 5);
  assert.equal(endEv.bondGain, 1);
  assert.equal(endEv.talent, 'playful');
  assert.equal(endEv.talentGain, 2);
  snap = h.snap();
  assert.equal(snap.minigame, null);
  assert.deepEqual(snap.ap, [2, 2]);
  assert.equal(snap.coins, 5);
  assert.equal(snap.bond, 1);
  assert.equal(snap.talents.playful, 2);
  assert.equal(snap.growth, 5);
  assert.equal(snap.minigameInfo.playedToday, true);
  assert.equal(snap.minigameInfo.available, false);
  assert.equal(snap.event.id, 'lost-bee', '玩完小游戏访客仍在（尚未处理）');
  // 已落盘：金币/天赋/当日已玩
  const stored = h.scope.get(1).data;
  assert.equal(stored.coins, 5);
  assert.equal(stored.talents.playful, 2);
  assert.equal(stored.minigameDay, '1-1');
  assert.equal(stored.minigameRuns, 1);
  // 当天再开 → minigame-done
  assert.equal(lastOfType(h.input(0, { type: 'minigame', op: 'start' }), 'reject').code, 'minigame-done');
  assert.equal(h.snap().ap[0], 2);
  // 用掉剩余行动力并过夜 → 第 2 天可再玩，天赋按日期轮换为美食
  for (const slot of [0, 1]) {
    h.act(slot, 'feed', 'riceball');
    h.act(slot, 'feed', 'riceball');
  }
  h.sleep(0);
  h.sleep(1);
  h.advanceNight();
  snap = h.snap();
  assert.equal(snap.day, 2);
  assert.deepEqual(snap.ap, [3, 3]);
  assert.equal(snap.minigameInfo.talent, 'foodie');
  assert.equal(snap.minigameInfo.playedToday, false);
  assert.equal(snap.minigameInfo.available, true);

  // ---- 第二局（第 2 天）：全程不按 → 每回合超时，0 分也有基础奖励；回合数/事件正确 ----
  evs = h.input(0, { type: 'minigame', op: 'start' });
  assert.ok(lastOfType(evs, 'minigame-start'));
  const beforeEnd = h.snap();
  const adv2 = h.advance(MINIGAME_ROUNDS * (MINIGAME_ROUND_MS + 10) + 60);
  const rounds2 = ofType(adv2, 'minigame-round');
  assert.equal(rounds2.length, MINIGAME_ROUNDS, '6 个回合都应超时结算');
  assert.ok(rounds2.every((r) => r.missing[0] && r.missing[1] && r.score === 0));
  const end2 = lastOfType(adv2, 'minigame-end');
  assert.ok(end2);
  assert.equal(end2.score, 0);
  assert.equal(end2.coinsGain, 0);
  assert.equal(end2.moodGain, 4);
  assert.equal(end2.hungerGain, 0);
  assert.equal(end2.growthGain, 2);
  assert.equal(end2.bondGain, 0);
  assert.equal(end2.talentGain, 0);
  snap = h.snap();
  assert.equal(snap.minigame, null);
  assert.equal(snap.pet.mood, Math.min(100, beforeEnd.pet.mood + 4));
  assert.equal(snap.coins, 5);
  assert.equal(snap.talents.foodie, 0);
  assert.equal(snap.talents.playful, 2);
  assert.equal(snap.minigameInfo.playedToday, true);
  assert.equal(h.scope.get(1).data.minigameRuns, 2);
  // 结束后：普通行动恢复可用
  evs = h.act(0, 'feed', 'riceball');
  assert.ok(lastOfType(evs, 'act'));
});

test('S2 天赋结局：四周内小厨房 Lv2 + 第 4 周接接乐满拍 → 小美食家毕业礼（旧路径仍是星光）', () => {
  const h = createHarness();
  h.newGame(1);
  playWeek(h, PLANS.good); // 第 2 周第 1 天，金币 10
  playWeek(h, PLANS.good); // 第 3 周第 1 天，金币 18
  let snap = h.snap();
  assert.equal(snap.week, 3);
  assert.equal(snap.day, 1);
  assert.equal(snap.coins, 18);
  assert.equal(snap.personality.id, 'foodie');
  // 小厨房 L1 + L2：花 13 金币 → 美食天赋 +2，余 5 金币
  h.input(0, { type: 'shop', op: 'upgrade', id: 'kitchen' });
  h.input(1, { type: 'shop', op: 'upgrade', id: 'kitchen' });
  snap = h.snap();
  assert.equal(snap.upgrades.kitchen, 2);
  assert.equal(snap.talents.foodie, 2);
  assert.equal(snap.coins, 5);
  // 第 3 周收尾 → 第 4 周第 1 天（金币 13）；当天小游戏天赋轮换到「美食」
  playWeek(h, PLANS.good);
  snap = h.snap();
  assert.equal(snap.week, 4);
  assert.equal(snap.day, 1);
  assert.equal(snap.coins, 13);
  assert.equal(snap.minigameInfo.talent, 'foodie');
  // 第 4 周第 1 天：接接乐 6 回合全完美 → 30 分 → 美食天赋 +2（累计 4）
  const startEvs = h.input(0, { type: 'minigame', op: 'start' });
  assert.ok(lastOfType(startEvs, 'minigame-start'));
  for (let round = 1; round <= MINIGAME_ROUNDS; round += 1) {
    const live = h.snap().minigame;
    assert.equal(live.round, round);
    const target = live.roundStartAt + live.zoneStart + 30;
    h.jump(target - h.now);
    h.input(0, { type: 'minigame', op: 'tap' });
    h.input(1, { type: 'minigame', op: 'tap' });
  }
  snap = h.snap();
  assert.equal(snap.minigame, null);
  assert.equal(snap.talents.foodie, 4);
  assert.deepEqual(snap.ap, [2, 2]);
  assert.equal(snap.personality.id, 'foodie');
  // 完成第 4 周第 1 天剩余 6 个动作（升级加成下照顾更足）→ 睡觉进入第 2 天
  for (const [slot, action, choice] of PLANS.good) h.act(slot, action, choice);
  assert.deepEqual(h.snap().ap, [0, 0]);
  h.sleep(0);
  h.sleep(1);
  h.advanceNight();
  assert.equal(h.snap().day, 2);
  assert.equal(h.snap().status, 'playing');
  // 第 2–7 天照常（不处理访客）
  const events = [];
  for (let d = 2; d <= DAYS_PER_WEEK; d += 1) {
    const res = playDay(h, PLANS.good, { continueWeek: false });
    events.push(...res.events);
  }
  const grad = lastOfType(events, 'graduation');
  assert.ok(grad, '第 4 周结束应 emit graduation');
  snap = h.snap();
  assert.equal(snap.status, 'finished');
  assert.equal(snap.week, 4);
  const res = h.result();
  assert.ok(res);
  assert.equal(res.stats.title, '团子毕业礼');
  assert.equal(res.stats.ending, 'gourmet');
  assert.equal(res.stats.endingTitle, '小美食家毕业礼');
  assert.match(res.stats.summary, /小美食家毕业礼：/);
  assert.equal(res.stats.endingKind, 'talent');
  assert.equal(res.stats.talentId, 'foodie');
  assert.equal(res.stats.talentCount, 4);
  assert.equal(res.stats.personality.id, 'foodie');
  assert.equal(res.stats.talents.foodie, 4);
  assert.ok(res.stats.notes.some((n) => n.includes('天赋 · 美食天赋 ×4') && n.includes('性格 小美食家')));
  assert.equal(res.stats.notes.length, 7);
  assert.equal(res.stats.notes[6].startsWith('天赋 · '), true);
  assert.deepEqual(res.stats.notes.slice(0, 6).map((n) => n.includes('结局 · 小美食家毕业礼')), [false, false, false, false, false, true]);
  assert.equal(snap.final.ending, 'gourmet');
  assert.equal(snap.final.endingKind, 'talent');
  assert.deepEqual(snap.endingCatalog.filter((e) => e.unlocked).map((e) => e.id), ['gourmet']);
  // 存档 / 读回：毕业纪念册仍为天赋结局，result() 不重发
  const stored = h.scope.get(1).data;
  assert.equal(stored.ending.ending, 'gourmet');
  assert.equal(stored.ending.talentId, 'foodie');
  assert.equal(stored.ending.personalityId, 'foodie');
  assert.equal(stored.talents.foodie, 4);
  assert.equal(stored.eventId, null);
  const h2 = createHarness({ store: h.store });
  h2.load(1);
  assert.equal(h2.snap().status, 'finished');
  assert.equal(h2.snap().final.ending, 'gourmet');
  assert.equal(h2.snap().final.endingKind, 'talent');
  assert.deepEqual(h2.snap().final.notes, res.stats.notes);
  assert.equal(h2.result(), null);
  // 旧路径对照：不做任何新输入 → 仍是星光毕业礼、6 条 notes
  const hOld = createHarness();
  hOld.newGame(1);
  playWeeks(hOld, PLANS.good, TOTAL_WEEKS);
  const oldRes = hOld.result();
  assert.equal(oldRes.stats.ending, 'star');
  assert.equal(oldRes.stats.endingKind, 'classic');
  assert.equal(oldRes.stats.notes.length, 6);
  assert.equal(oldRes.stats.summary.includes('星光毕业礼'), true);
});

test('S2 旧存档兼容：Season 1 普通档/毕业档缺新字段也能读，自动补默认并继续游玩', () => {
  const NEW_KEYS = ['eventId', 'eventDay', 'lastEventId', 'eventsSeen', 'eventLog', 'talents', 'upgrades', 'supplies', 'decor', 'keepsakes', 'minigameDay', 'minigameRuns'];
  // ---- 普通档：别处玩到第 1 周第 1 天喂饭一次（Season 1 格式），搬到新存档位并删掉所有新字段 ----
  const h = createHarness();
  h.newGame(1);
  h.act(0, 'feed', 'riceball');
  const raw = JSON.parse(JSON.stringify(h.scope.get(1).data));
  for (const k of NEW_KEYS) {
    assert.ok(k in raw, `新档应写入字段 ${k}`);
    delete raw[k];
  }
  assert.equal(raw.v, 1);
  assert.equal(raw.eventId, undefined);
  const store = createMemorySaveStore();
  store.scope(GAME_ID, PAIR_KEY).set(2, raw, { title: '旧档 · 幼团' });
  const h2 = createHarness({ store });
  assert.equal(h2.snap().status, 'menu');
  // 菜单可读旧档
  assert.equal(h2.snap().save.slots[1].empty, false);
  assert.equal(h2.snap().save.slots[1].title, '第 1 周 · 第 1 天');
  assert.equal(h2.snap().save.slots[1].subtitle, '幼团 · 饱食 88 心情 76');
  // 读档：新字段补默认值，旧进度/数值/动态保留
  h2.load(2);
  let snap = h2.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.week, 1);
  assert.equal(snap.day, 1);
  assert.equal(snap.pet.hunger, 88);
  assert.equal(snap.growth, 1);
  assert.deepEqual(snap.ap, [2, 3]);
  assert.equal(snap.feed.length, 1);
  assert.deepEqual(snap.talents, { foodie: 0, neat: 0, playful: 0, scholar: 0, explorer: 0 });
  assert.deepEqual(snap.upgrades, { kitchen: 0, bathtub: 0, toybox: 0, bookshelf: 0, garden: 0 });
  assert.deepEqual(snap.supplies, { sweetbun: 0, bubble: 0, storybook: 0 });
  assert.deepEqual(snap.decor, []);
  assert.deepEqual(snap.keepsakes, []);
  assert.deepEqual(snap.eventLog, []);
  assert.equal(snap.personality.id, 'foodie');
  assert.ok(snap.event && snap.event.id, '旧档读入后当日自动补一位访客');
  assert.equal(snap.minigameInfo.available, true);
  assert.equal(snap.endingCatalog.length, 8);
  // 旧档继续游玩：可处理访客 / 逛商店；新字段随下一次写盘补进存档
  const evs = h2.input(0, { type: 'event', id: snap.event.id, choice: 0 });
  assert.ok(lastOfType(evs, 'event-result'));
  const stored = h2.scope.get(2).data;
  assert.equal(stored.eventId, null);
  assert.equal(stored.eventsSeen, 1);
  assert.equal(stored.lastEventId, snap.event.id);
  assert.deepEqual(stored.talents, { foodie: 0, neat: 0, playful: 0, scholar: 0, explorer: 0 });
  assert.ok(Array.isArray(stored.eventLog) && stored.eventLog.length === 1);
  // 再读一次不崩
  const h3 = createHarness({ store });
  h3.load(2);
  assert.equal(h3.snap().feed.length, 1);
  assert.equal(h3.snap().eventLog.length, 1);
  assert.equal(h3.snap().event, null);

  // ---- 毕业档：Season 1 四周「good」毕业（ending=star），删掉新字段 ----
  const hFull = createHarness();
  hFull.newGame(1);
  playWeeks(hFull, PLANS.good, TOTAL_WEEKS);
  const oldRes = hFull.result();
  assert.equal(oldRes.stats.ending, 'star');
  const doneRaw = JSON.parse(JSON.stringify(hFull.scope.get(1).data));
  for (const k of NEW_KEYS) delete doneRaw[k];
  for (const k of ['personalityId', 'talentId', 'talents', 'keepsakes']) delete doneRaw.ending[k];
  assert.equal(doneRaw.ending.ending, 'star');
  const store2 = createMemorySaveStore();
  store2.scope(GAME_ID, PAIR_KEY).set(3, doneRaw, { title: '第 4 周 · 毕业啦' });
  const h4 = createHarness({ store: store2 });
  h4.load(3);
  snap = h4.snap();
  assert.equal(snap.status, 'finished');
  assert.equal(snap.finished, true);
  assert.equal(snap.final.ending, 'star');
  assert.equal(snap.final.endingKind, 'classic');
  assert.equal(snap.final.talentId, null);
  assert.equal(snap.final.notes.length, 6);
  assert.deepEqual(snap.final.notes, oldRes.stats.notes);
  assert.equal(snap.event, null);
  assert.equal(h4.result(), null, '读旧毕业档不重发 App 结算');
  assert.deepEqual(snap.endingCatalog.filter((e) => e.unlocked).map((e) => e.id), ['star']);
  // 旧毕业档回菜单后可重开新档（新字段齐全）
  h4.input(0, { type: 'back-to-menu' });
  assert.equal(h4.snap().status, 'menu');
  h4.newGame(3);
  snap = h4.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.week, 1);
  assert.ok(snap.event && snap.event.id);
  assert.equal(snap.personality.id, null);
  assert.equal(snap.minigameRuns, 0);
});

test('S2 周结算附加与状态隔离：性格/天赋进入周报与待确认存档；菜单/结算/毕业态忽略新输入', () => {
  const store = createMemorySaveStore();
  const h = createHarness({ store });
  h.newGame(1);
  // 菜单态：新输入一律忽略
  const menuH = createHarness({ store: createMemorySaveStore() });
  for (const p of [{ type: 'event', choice: 0 }, { type: 'shop', op: 'buy', id: 'sweetbun' }, { type: 'use', id: 'sweetbun' }, { type: 'minigame', op: 'start' }]) {
    menuH.input(0, p);
    assert.equal(menuH.snap().status, 'menu');
    assert.equal(menuH.drain().length, 0);
  }
  // 第 1 周结算：周报附加 personality / talents，旧 notes 结构保持 7 条
  const week = playWeek(h, PLANS.good, { continueWeek: false });
  const clear = lastOfType(week.events, 'week-clear');
  assert.ok(clear);
  assert.equal(clear.notes.length, 7);
  assert.equal(clear.personality.id, 'foodie');
  assert.equal(clear.personality.name, '小美食家');
  assert.equal(clear.personality.talent, 0);
  assert.deepEqual(clear.talents, { foodie: 0, neat: 0, playful: 0, scholar: 0, explorer: 0 });
  assert.deepEqual(clear.keepsakes, []);
  let snap = h.snap();
  assert.equal(snap.status, 'weekSettle');
  assert.equal(snap.event, null, '周结算期间不展示访客');
  assert.equal(snap.minigame, null);
  assert.equal(snap.minigameInfo.available, false);
  // 周结算期间：新输入安全拒绝，不改变状态
  assert.equal(lastOfType(h.input(0, { type: 'event', choice: 0 }), 'reject').code, 'week-settle');
  assert.equal(lastOfType(h.input(0, { type: 'shop', op: 'buy', id: 'sweetbun' }), 'reject').code, 'week-settle');
  assert.equal(lastOfType(h.input(0, { type: 'use', id: 'sweetbun' }), 'reject').code, 'week-settle');
  assert.equal(lastOfType(h.input(0, { type: 'minigame', op: 'start' }), 'reject').code, 'week-settle');
  assert.equal(h.snap().status, 'weekSettle');
  // 待确认存档带性格/天赋；重进后仍在周结算层
  const stored = h.scope.get(1).data;
  assert.equal(stored.pendingSettle.personality.id, 'foodie');
  assert.deepEqual(stored.pendingSettle.talents, { foodie: 0, neat: 0, playful: 0, scholar: 0, explorer: 0 });
  assert.equal(stored.eventId, null);
  const h2 = createHarness({ store });
  h2.load(1);
  snap = h2.snap();
  assert.equal(snap.status, 'weekSettle');
  assert.equal(snap.pendingSettle.personality.id, 'foodie');
  assert.deepEqual(snap.pendingSettle.talents, { foodie: 0, neat: 0, playful: 0, scholar: 0, explorer: 0 });
  assert.equal(snap.event, null);
  // 继续下一周：新访客到位、可玩
  h2.input(0, { type: 'continue' });
  snap = h2.snap();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.week, 2);
  assert.equal(snap.day, 1);
  assert.ok(snap.event && snap.event.id);
  assert.equal(snap.minigameInfo.available, true);
  // 毕业态：新输入安全拒绝
  const hEnd = createHarness();
  hEnd.newGame(1);
  playWeeks(hEnd, PLANS.good, TOTAL_WEEKS);
  assert.equal(hEnd.snap().status, 'finished');
  assert.equal(lastOfType(hEnd.input(0, { type: 'event', choice: 0 }), 'reject').code, 'finished');
  assert.equal(lastOfType(hEnd.input(0, { type: 'shop', op: 'buy', id: 'sweetbun' }), 'reject').code, 'finished');
  assert.equal(lastOfType(hEnd.input(0, { type: 'minigame', op: 'start' }), 'reject').code, 'finished');
  assert.deepEqual(hEnd.input(0, { type: 'use', id: 'sweetbun' }).filter((e) => e.type === 'use'), []);
  assert.equal(hEnd.snap().status, 'finished');
});
