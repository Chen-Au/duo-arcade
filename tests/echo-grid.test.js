// 回声灯阵 ECHO GRID — 服务端规则单测
// 用固定步长 tick(dt) + 可复现 rng 驱动状态机，不依赖真实计时器，也不读 wall clock。
// 目标砖不直接暴露给测试：用「P1 的颜色线索 + P2 的图案线索」在公开灯阵上唯一确定目标，
// 这本身就是在验证「两条私密线索合起来才是一块完整的砖」。
import test from 'node:test';
import assert from 'node:assert/strict';

import plugin, {
  GRID_SIZE,
  TILE_COUNT,
  ROUNDS,
  TOTAL_MS,
  ERROR_PENALTY_MS,
  MOVE_COOLDOWN_MS,
  COLORS,
  PATTERNS,
  DEEP_GRID_SIZE,
  DEEP_TILE_COUNT,
  DEEP_COLORS,
  DEEP_PATTERNS,
  DEEP_ECHOES,
  DEEP_MODES,
  DEEP_SKILLS,
  DEEP_SWAP_ROUND,
  DEEP_ENERGY_START,
  DEEP_ENERGY_MAX,
  DEEP_SYNC_MS,
  DEEP_FREEZE_MS,
} from '../server/games/echo-grid.js';

const DT = 1000 / plugin.tickRate;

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

function fmtTime(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function makeHarness({ seed = 42, rng, now } = {}) {
  let fakeNow = 1_800_000_000_000;
  const clock = typeof now === 'function' ? now : () => fakeNow;
  const game = plugin.create({
    players: [
      { slot: 0, name: 'P1' },
      { slot: 1, name: 'P2' },
    ],
    startAt: 1_800_000_000_000,
    now: clock,
    rng: rng || seededRng(seed),
  });
  const allEvents = [];
  let ticks = 0;
  function drain() {
    const evs = game.events();
    allEvents.push(...evs);
    return evs;
  }
  const initialEvents = drain();

  function step(ms = DT) {
    fakeNow += ms;
    ticks += 1;
    game.tick(ms);
    return { snap: game.snapshot(), events: drain(), result: game.result() };
  }
  function advance(ms) {
    const n = Math.max(0, Math.ceil(ms / DT - 1e-9));
    let last = null;
    for (let i = 0; i < n; i += 1) last = step();
    return last;
  }
  function until(pred, maxMs = 200000, label = 'condition') {
    let guard = Math.ceil(maxMs / DT) + 10;
    while (guard > 0) {
      if (pred(game.snapshot(), game.result())) {
        return { snap: game.snapshot(), result: game.result(), ticks };
      }
      if (game.result()) return { snap: game.snapshot(), result: game.result(), ticks };
      step();
      guard -= 1;
    }
    throw new Error(`until() timed out waiting for ${label}`);
  }
  function input(slot, payload) {
    game.input(slot, payload);
    return { snap: game.snapshot(), events: drain(), result: game.result() };
  }
  const move = (slot, dir) => input(slot, { type: 'move', dir });
  const confirm = (slot) => input(slot, { type: 'confirm' });
  const snap = () => game.snapshot();
  const priv = (slot) => game.snapshotFor(slot);
  const result = () => game.result();

  // 只靠两条私密线索 + 公开灯阵定位目标。顺带断言两条线索确实各是各自那一半。
  function targetIndex() {
    const a = priv(0);
    const b = priv(1);
    assert.ok(a && a.clue, 'slot 0 must get a private clue');
    assert.ok(b && b.clue, 'slot 1 must get a private clue');
    assert.equal(a.clue.kind, 'color');
    assert.equal(b.clue.kind, 'pattern');
    const tiles = snap().tiles;
    const idx = tiles.findIndex(
      (code) => Math.floor(code / PATTERNS.length) === a.clue.value && code % PATTERNS.length === b.clue.value,
    );
    assert.ok(idx >= 0, 'color clue + pattern clue must identify exactly one tile');
    return idx;
  }

  // 逐格移动到指定砖；每次移动前先把冷却走完，保证这一步一定被服务器接受。
  function moveTo(slot, tileIndex) {
    assert.ok(Number.isInteger(tileIndex) && tileIndex >= 0 && tileIndex < TILE_COUNT, `bad tile ${tileIndex}`);
    const tr = Math.floor(tileIndex / GRID_SIZE);
    const tc = tileIndex % GRID_SIZE;
    let guard = 40;
    while (guard > 0) {
      const [r, c] = snap().pos[slot];
      if (r === tr && c === tc) return;
      let dir;
      if (r !== tr) dir = r < tr ? 'down' : 'up';
      else dir = c < tc ? 'right' : 'left';
      advance(MOVE_COOLDOWN_MS + 10); // 确保冷却已过（也会推进计时）
      const before = snap().pos[slot].join(',');
      move(slot, dir);
      const after = snap().pos[slot].join(',');
      assert.notEqual(before, after, `slot ${slot} move ${dir} should be accepted; locked=${snap().locked[slot]}`);
      guard -= 1;
    }
    throw new Error(`moveTo(${slot}, ${tileIndex}) got stuck`);
  }

  // 把一个回合打对：两人都走到目标砖、依次确认。返回本回合目标与第二次确认后的事件。
  function clearRound() {
    const target = targetIndex();
    moveTo(0, target);
    moveTo(1, target);
    const before = allEvents.length;
    confirm(0);
    const res = confirm(1);
    return { target, res, events: allEvents.slice(before) };
  }

  // 把一个回合打错：两人都走到同一块「不是目标」的砖上再确认。
  function failRound() {
    const target = targetIndex();
    const wrong = (target + 7) % TILE_COUNT;
    assert.notEqual(wrong, target);
    moveTo(0, wrong);
    moveTo(1, wrong);
    const before = allEvents.length;
    confirm(0);
    const res = confirm(1);
    return { target, wrong, res, events: allEvents.slice(before) };
  }

  return {
    game,
    get ticks() {
      return ticks;
    },
    get now() {
      return fakeNow;
    },
    initialEvents,
    allEvents,
    step,
    advance,
    until,
    input,
    move,
    confirm,
    snap,
    priv,
    result,
    targetIndex,
    moveTo,
    clearRound,
    failRound,
  };
}

// ---------------------------------------------------------------------------
test('插件形状：id / title / tickRate / 服务端 API 与初始快照', () => {
  assert.equal(plugin.id, 'echo-grid');
  assert.equal(plugin.title, '回声灯阵');
  assert.equal(plugin.tickRate, 30);
  assert.equal(GRID_SIZE, 5);
  assert.equal(TILE_COUNT, 25);
  assert.equal(ROUNDS, 5);
  assert.equal(TOTAL_MS, 180000);
  assert.equal(ERROR_PENALTY_MS, 5000);
  assert.equal(MOVE_COOLDOWN_MS, 120);

  const h = makeHarness();
  for (const fn of ['input', 'tick', 'snapshot', 'snapshotFor', 'events', 'result']) {
    assert.equal(typeof h.game[fn], 'function', `missing ${fn}`);
  }
  const s = h.snap();
  assert.equal(s.phase, 'playing');
  assert.equal(s.round, 1);
  assert.equal(s.totalRounds, 5);
  assert.equal(s.remainingMs, 180000);
  assert.equal(s.elapsedMs, 0);
  assert.equal(s.errors, 0);
  assert.deepEqual(s.lit, []);
  assert.deepEqual(s.locked, [false, false]);
  assert.deepEqual(s.pos, [
    [4, 0],
    [0, 4],
  ]);
  assert.equal(s.tiles.length, 25);
  assert.equal(h.result(), null);
  assert.ok(h.initialEvents.some((e) => e.type === 'round-start' && e.round === 1));
  // 可 JSON 序列化、体积可控
  const json = JSON.stringify(s);
  assert.equal(typeof json, 'string');
  assert.ok(json.length < 2048, `snapshot too big: ${json.length}`);
  assert.deepEqual(h.game.events(), [], 'events() drains the queue');
});

test('灯阵：25 块砖是 5 色 × 5 图案的唯一组合，随机排列且三份快照一致', () => {
  for (const seed of [1, 7, 42, 2024]) {
    const h = makeHarness({ seed });
    const tiles = h.snap().tiles;
    assert.equal(tiles.length, 25);
    assert.deepEqual(tiles.slice().sort((a, b) => a - b), Array.from({ length: 25 }, (_, i) => i));
    // 每块砖解码出的颜色、图案都在 0..4，且 25 种组合各出现一次
    const combos = new Set(tiles.map((code) => `${Math.floor(code / 5)}-${code % 5}`));
    assert.equal(combos.size, 25);
    for (let color = 0; color < 5; color += 1) {
      assert.equal(tiles.filter((code) => Math.floor(code / 5) === color).length, 5, `color ${color} count`);
    }
    for (let pattern = 0; pattern < 5; pattern += 1) {
      assert.equal(tiles.filter((code) => code % 5 === pattern).length, 5, `pattern ${pattern} count`);
    }
    // 公共快照与两份私有快照的公开部分完全一致
    const pub = h.snap();
    for (const slot of [0, 1]) {
      const p = h.priv(slot);
      assert.deepEqual(p.tiles, pub.tiles);
      assert.deepEqual(p.pos, pub.pos);
      assert.deepEqual(p.lit, pub.lit);
      assert.deepEqual(p.locked, pub.locked);
      assert.equal(p.round, pub.round);
      assert.equal(p.remainingMs, pub.remainingMs);
    }
  }
  // 颜色 / 图案名称与常量长度
  assert.equal(COLORS.length, 5);
  assert.equal(PATTERNS.length, 5);
  for (const c of COLORS) assert.equal(typeof c.name, 'string');
  for (const p of PATTERNS) assert.equal(typeof p.name, 'string');
});

test('线索私密：snapshotFor(0)/(1) 不同，公共 snapshot() 不含 clue / target / 答案', () => {
  const h = makeHarness({ seed: 99 });
  const pub = h.snap();
  const p0 = h.priv(0);
  const p1 = h.priv(1);

  // 1) 公共快照没有任何线索 / 目标字段（也没藏在其它的键里）
  for (const key of ['clue', 'target', 'answer', 'answerTile', 'you', 'color', 'pattern']) {
    assert.ok(!(key in pub), `public snapshot leaked "${key}"`);
  }
  const pubJson = JSON.stringify(pub);
  assert.ok(!/"clue"|"target"|"answer"/.test(pubJson), 'public snapshot JSON must not contain clue/target/answer');
  assert.ok(!pubJson.includes('青绿') && !pubJson.includes('圆环'), 'public snapshot must not carry clue labels');
  assert.ok(!('you' in pub));

  // 2) 两份私有快照各自只多一条自己的线索，内容不同
  assert.equal(p0.you, 0);
  assert.equal(p1.you, 1);
  assert.equal(p0.clue.kind, 'color');
  assert.equal(p1.clue.kind, 'pattern');
  assert.ok(p0.clue.value >= 0 && p0.clue.value < 5);
  assert.ok(p1.clue.value >= 0 && p1.clue.value < 5);
  assert.equal(p0.clue.label, COLORS[p0.clue.value].name);
  assert.equal(p1.clue.label, PATTERNS[p1.clue.value].name);
  assert.notEqual(p0.clue.kind, p1.clue.kind);
  assert.notDeepEqual(p0, p1);
  assert.notEqual(JSON.stringify(p0), JSON.stringify(p1));
  // 各自的私有快照里没有对方的线索种类
  assert.ok(!JSON.stringify(p0).includes('"kind":"pattern"'));
  assert.ok(!JSON.stringify(p1).includes('"kind":"color"'));

  // 3) 单独一条线索不能定位（各剩 5 块候选），两条合起来才唯一确定目标砖
  const tiles = pub.tiles;
  const byColor = tiles.filter((code) => Math.floor(code / 5) === p0.clue.value);
  const byPattern = tiles.filter((code) => code % 5 === p1.clue.value);
  assert.equal(byColor.length, 5);
  assert.equal(byPattern.length, 5);
  const both = tiles.filter(
    (code) => Math.floor(code / 5) === p0.clue.value && code % 5 === p1.clue.value,
  );
  assert.equal(both.length, 1);
  assert.equal(tiles.findIndex((code) => code === both[0]), h.targetIndex());

  // 4) 非法 slot 的 snapshotFor 只返回公共部分，不泄露任何线索
  for (const bad of [-1, 2, 99, 0.5, '0', '1', null, undefined, NaN]) {
    const s = h.game.snapshotFor(bad);
    assert.ok(!('clue' in s), `snapshotFor(${String(bad)}) must not carry a clue`);
    assert.ok(!('you' in s));
    assert.deepEqual(s, pub);
  }
  // 5) 私有快照同样不包含 target 字段
  for (const p of [p0, p1]) {
    assert.ok(!('target' in p));
    assert.ok(!('answer' in p));
  }

  // 6) 每个回合的两条线索都不同、且与公开灯阵自洽
  const seen = new Set();
  for (let round = 1; round <= ROUNDS; round += 1) {
    const a = h.priv(0);
    const b = h.priv(1);
    const idx = h.targetIndex();
    assert.equal(a.round, round);
    assert.equal(b.round, round);
    assert.equal(h.snap().lit.includes(idx), false, 'current target must not be lit before clearing');
    seen.add(idx);
    if (round < ROUNDS) {
      h.clearRound();
      const next = h.priv(0);
      assert.equal(next.round, round + 1);
      assert.equal(next.clue.kind, 'color');
      assert.equal(h.priv(1).clue.kind, 'pattern');
    }
  }
  assert.equal(seen.size, ROUNDS, '5 rounds must light 5 distinct tiles');
});

test('公共事件不泄露线索/目标：只含回合、锁定、判定、结束信息', () => {
  const h = makeHarness({ seed: 314 });
  h.clearRound();
  h.failRound();
  h.clearRound();
  h.clearRound();
  h.clearRound();
  h.clearRound();
  assert.ok(h.result(), 'game should finish after 5 correct rounds');
  const allowed = new Set(['round-start', 'lock', 'round-clear', 'round-fail', 'cleared', 'timeout']);
  const allowedKeys = {
    'round-start': new Set(['type', 'round']),
    lock: new Set(['type', 'slot', 'round']),
    'round-clear': new Set(['type', 'round', 'tile', 'cleared', 'nextRound']),
    'round-fail': new Set(['type', 'round', 'penaltyMs', 'remainingMs', 'errors']),
    cleared: new Set(['type', 'round', 'cleared', 'errors', 'elapsedMs', 'remainingMs']),
    timeout: new Set(['type', 'round', 'cleared', 'errors', 'elapsedMs', 'remainingMs']),
  };
  let roundFails = 0;
  let roundClears = 0;
  for (const ev of h.allEvents) {
    assert.ok(typeof ev.type === 'string' && ev.type.length > 0);
    assert.ok(allowed.has(ev.type), `unexpected event type ${ev.type}`);
    for (const key of Object.keys(ev)) {
      assert.ok(allowedKeys[ev.type].has(key), `event ${ev.type} leaked field ${key}`);
    }
    const json = JSON.stringify(ev);
    assert.ok(!/"clue"|"target"|"answer"|"color"|"pattern"|"kind"/.test(json), `event leaks secret: ${json}`);
    for (const c of COLORS) assert.ok(!json.includes(c.name), `event leaks color label ${c.name}`);
    for (const p of PATTERNS) assert.ok(!json.includes(p.name), `event leaks pattern label ${p.name}`);
    if (ev.type === 'round-fail') roundFails += 1;
    if (ev.type === 'round-clear') roundClears += 1;
    if (ev.type === 'round-clear') {
      assert.ok(Number.isInteger(ev.tile) && ev.tile >= 0 && ev.tile < TILE_COUNT);
      assert.equal(typeof ev.cleared, 'number');
    }
  }
  assert.equal(roundFails, 1);
  assert.equal(roundClears, 5);
  // 公共快照同样永远不带 clue / target
  const final = h.snap();
  assert.ok(!('clue' in final) && !('target' in final));
  assert.ok(!/"clue"|"target"/.test(JSON.stringify(final)));
});

test('移动：逐格、边界原地不动、不消耗冷却、两位玩家互不干扰、可以走到同一格', () => {
  const h = makeHarness({ seed: 5 });

  // P1 在左下角 (4,0)：向下 / 向左都出界，原地不动，且不应白扣冷却
  h.move(0, 'down');
  assert.deepEqual(h.snap().pos[0], [4, 0]);
  h.move(0, 'left');
  assert.deepEqual(h.snap().pos[0], [4, 0]);
  h.move(0, 'up'); // 刚撞过墙，仍应立即生效
  assert.deepEqual(h.snap().pos[0], [3, 0]);

  // P2 在右上角 (0,4)：向上 / 向右出界
  h.move(1, 'up');
  h.move(1, 'right');
  assert.deepEqual(h.snap().pos[1], [0, 4]);
  h.move(1, 'down');
  assert.deepEqual(h.snap().pos[1], [1, 4]);

  // 走到顶再撞墙：先把 P1 走到 (0,0)
  h.advance(MOVE_COOLDOWN_MS + 10);
  h.move(0, 'up'); // (2,0)
  h.advance(MOVE_COOLDOWN_MS + 10);
  h.move(0, 'up'); // (1,0)
  h.advance(MOVE_COOLDOWN_MS + 10);
  h.move(0, 'up'); // (0,0)
  assert.deepEqual(h.snap().pos[0], [0, 0]);
  h.advance(MOVE_COOLDOWN_MS + 10);
  h.move(0, 'up');
  h.move(0, 'left');
  assert.deepEqual(h.snap().pos[0], [0, 0]);

  // 两人各自独立的冷却：同一时刻 P1 撞墙后的有效移动不会影响 P2 的冷却
  h.advance(MOVE_COOLDOWN_MS + 10);
  h.move(0, 'right'); // (0,1)
  h.move(1, 'left'); // P2 上次移动早已过冷却
  assert.deepEqual(h.snap().pos[0], [0, 1]);
  assert.deepEqual(h.snap().pos[1], [1, 3]);

  // 两位玩家可以走到同一格（目标是公开灯阵里的任意一格）
  const meet = 12; // 中央
  h.moveTo(0, meet);
  h.moveTo(1, meet);
  assert.deepEqual(h.snap().pos, [
    [2, 2],
    [2, 2],
  ]);
  assert.ok(h.snap().locked.every((v) => v === false));
});

test('移动冷却：120ms 内连发被忽略，冷却以累计 tick 时间计算，坏方向不消耗冷却', () => {
  const h = makeHarness({ seed: 6 });
  h.move(0, 'up'); // t=0 的第一步：立即生效
  assert.deepEqual(h.snap().pos[0], [3, 0]);

  // 同一时刻连按：冷却中，忽略
  h.move(0, 'up');
  h.move(0, 'up');
  assert.deepEqual(h.snap().pos[0], [3, 0]);

  // 累计 100ms：还没到 120ms
  h.step(100);
  h.move(0, 'up');
  assert.deepEqual(h.snap().pos[0], [3, 0]);

  // 再走 10ms（累计 110ms）：仍然不够
  h.step(10);
  h.move(0, 'up');
  assert.deepEqual(h.snap().pos[0], [3, 0]);

  // 再走 10ms：累计恰好 120ms → 这一步生效
  h.step(10);
  h.move(0, 'up');
  assert.deepEqual(h.snap().pos[0], [2, 0]);

  // 冷却中撞墙、发坏方向，都不应重置冷却时间
  h.advance(MOVE_COOLDOWN_MS + 10);
  h.move(0, 'left'); // 撞墙（忽略）
  h.move(0, 'north'); // 非法方向
  h.move(0, 'up'); // 好方向：冷却没被坏输入消耗，立即生效
  assert.deepEqual(h.snap().pos[0], [1, 0]);

  // 另一名玩家的冷却窗口独立：P1 刚移动完，P2 立刻可以走
  h.move(1, 'down');
  assert.deepEqual(h.snap().pos[1], [1, 4]);
  h.move(1, 'down');
  assert.deepEqual(h.snap().pos[1], [1, 4], 'P2 is still in its own cooldown');
  h.advance(MOVE_COOLDOWN_MS + 10);
  h.move(1, 'down');
  assert.deepEqual(h.snap().pos[1], [2, 4]);
});

test('锁定：单人确认只锁定自己，锁定后不能移动/重复确认，搭档仍可移动', () => {
  const h = makeHarness({ seed: 11 });
  const target = h.targetIndex();

  // P1 站在自己初始位置直接确认（大概率不是目标砖）
  const r = h.confirm(0);
  assert.deepEqual(r.snap.locked, [true, false]);
  assert.equal(r.snap.round, 1);
  assert.deepEqual(r.snap.lit, []);
  assert.equal(r.snap.errors, 0);
  assert.equal(r.snap.remainingMs, TOTAL_MS);
  assert.equal(h.result(), null);
  assert.equal(r.events.filter((e) => e.type === 'lock').length, 1);
  assert.equal(r.events.filter((e) => e.type === 'round-fail').length, 0, 'single lock never judges');

  // 锁定后不能移动（冷却已过也不动）
  h.advance(MOVE_COOLDOWN_MS + 100);
  h.move(0, 'up');
  h.move(0, 'right');
  assert.deepEqual(h.snap().pos[0], [4, 0]);
  // 重复确认是空操作，不会再发 lock、不会触发判定
  const before = h.allEvents.length;
  h.confirm(0);
  assert.equal(h.allEvents.length, before);
  assert.deepEqual(h.snap().locked, [true, false]);

  // 搭档仍能自由移动与确认；一人锁定不影响另一人
  h.move(1, 'left');
  assert.deepEqual(h.snap().pos[1], [0, 3]);
  h.advance(MOVE_COOLDOWN_MS + 10);
  h.move(1, 'left');
  assert.deepEqual(h.snap().pos[1], [0, 2]);
  assert.deepEqual(h.snap().locked, [true, false]);

  // 没锁定的 P2 把 P1 的位置当目标？不：只有当两人都锁定时才判定
  const res = h.confirm(1);
  assert.deepEqual(res.snap.locked, [false, false], 'wrong double-lock unlocks both');
  assert.equal(res.snap.round, 1);
  assert.equal(res.snap.errors, 1);
  // 位置没有因解锁而回到起点
  assert.deepEqual(res.snap.pos, [
    [4, 0],
    [0, 2],
  ]);
  assert.equal(target >= 0, true);
});

test('判定：两人都在目标砖上才点亮；一人对一人错、两人都错、两人同错都扣 5 秒', () => {
  // (a) 一人对一人错 → 不点亮，扣 5 秒
  {
    const h = makeHarness({ seed: 21 });
    const target = h.targetIndex();
    const wrong = (target + 3) % TILE_COUNT;
    h.moveTo(0, target);
    h.moveTo(1, wrong);
    const before = h.snap().remainingMs;
    h.confirm(0);
    assert.equal(h.snap().locked[0], true);
    const before2 = h.allEvents.length;
    const r = h.confirm(1);
    const evs = h.allEvents.slice(before2);
    assert.equal(r.snap.errors, 1);
    assert.equal(r.snap.round, 1);
    assert.deepEqual(r.snap.lit, []);
    assert.deepEqual(r.snap.locked, [false, false]);
    assert.ok(r.snap.remainingMs <= before - ERROR_PENALTY_MS + 1, 'penalty of 5s applied');
    assert.ok(r.snap.remainingMs >= before - ERROR_PENALTY_MS - 1);
    assert.deepEqual(
      evs.map((e) => e.type),
      ['lock', 'round-fail'],
    );
    const fail = evs.find((e) => e.type === 'round-fail');
    assert.equal(fail.penaltyMs, ERROR_PENALTY_MS);
    assert.equal(fail.errors, 1);
    assert.equal(fail.remainingMs, r.snap.remainingMs);
    // 解锁后可以重新移动、重新确认（选一个不会撞墙的方向）
    const posBefore = h.snap().pos.map((p) => p.slice());
    h.advance(MOVE_COOLDOWN_MS + 10);
    h.move(0, posBefore[0][0] < GRID_SIZE - 1 ? 'down' : 'up');
    h.move(1, posBefore[1][0] < GRID_SIZE - 1 ? 'down' : 'up');
    assert.notDeepEqual(h.snap().pos[0], posBefore[0]);
    assert.notDeepEqual(h.snap().pos[1], posBefore[1]);
    // 再对一次：把两人都走到目标砖
    h.moveTo(0, target);
    h.moveTo(1, target);
    h.confirm(0);
    const res = h.confirm(1);
    assert.equal(res.snap.round, 2);
    assert.deepEqual(res.snap.lit, [target]);
    assert.equal(res.snap.errors, 1, 'errors accumulate but do not reset');
  }

  // (b) 两人都错（不同砖）→ 扣 5 秒
  {
    const h = makeHarness({ seed: 22 });
    const target = h.targetIndex();
    const wrongA = (target + 1) % TILE_COUNT;
    h.moveTo(0, wrongA);
    // P2 留在一个不等于目标的格子（初始位置若正好是目标就挪开）
    let p2tile = h.snap().pos[1][0] * GRID_SIZE + h.snap().pos[1][1];
    if (p2tile === target) {
      h.moveTo(1, (target + 2) % TILE_COUNT);
      p2tile = (target + 2) % TILE_COUNT;
    }
    h.confirm(0);
    const r = h.confirm(1);
    assert.equal(r.snap.errors, 1);
    assert.equal(r.snap.round, 1);
    assert.deepEqual(r.snap.lit, []);
    assert.notEqual(p2tile, target);
  }

  // (c) 两人同时站错同一块砖 → 扣 5 秒
  {
    const h = makeHarness({ seed: 23 });
    const target = h.targetIndex();
    const wrong = (target + 4) % TILE_COUNT;
    h.moveTo(0, wrong);
    h.moveTo(1, wrong);
    h.confirm(0);
    const r = h.confirm(1);
    assert.equal(r.snap.errors, 1);
    assert.equal(r.snap.round, 1);
    assert.deepEqual(r.snap.pos, [
      [Math.floor(wrong / GRID_SIZE), wrong % GRID_SIZE],
      [Math.floor(wrong / GRID_SIZE), wrong % GRID_SIZE],
    ]);
    assert.deepEqual(r.snap.lit, []);
  }

  // (d) 两人都对：先确认一个不会亮；两人都确认才亮并进入下一回合
  {
    const h = makeHarness({ seed: 24 });
    const target = h.targetIndex();
    h.moveTo(0, target);
    h.moveTo(1, target);
    const a = h.confirm(0);
    assert.equal(a.snap.round, 1);
    assert.deepEqual(a.snap.lit, []);
    assert.deepEqual(a.snap.locked, [true, false]);
    assert.equal(h.result(), null);
    h.advance(300); // 等一会儿，确认也不会自动判定
    assert.equal(h.snap().round, 1);
    assert.deepEqual(h.snap().lit, []);
    const before = h.allEvents.length;
    const b = h.confirm(1);
    const evs = h.allEvents.slice(before);
    assert.equal(b.snap.round, 2);
    assert.deepEqual(b.snap.lit, [target]);
    assert.deepEqual(b.snap.locked, [false, false]);
    assert.equal(b.snap.errors, 0);
    assert.equal(h.result(), null, 'round 1 of 5 is not the end');
    assert.deepEqual(
      evs.map((e) => e.type),
      ['lock', 'round-clear', 'round-start'],
    );
    const clear = evs.find((e) => e.type === 'round-clear');
    assert.equal(clear.round, 1);
    assert.equal(clear.tile, target);
    assert.equal(clear.cleared, 1);
    assert.equal(clear.nextRound, 2);
    const start = evs.find((e) => e.type === 'round-start');
    assert.equal(start.round, 2);
    // 新回合目标来自尚未点亮的砖；新线索仍是 P1 颜色 / P2 图案
    const nextTarget = h.targetIndex();
    assert.notEqual(nextTarget, target);
    assert.equal(h.snap().lit.includes(nextTarget), false);
    assert.equal(h.priv(0).clue.kind, 'color');
    assert.equal(h.priv(1).clue.kind, 'pattern');
    // 两人的位置原地保留（都还在刚点亮的那块砖上）
    assert.deepEqual(h.snap().pos, [
      [Math.floor(target / GRID_SIZE), target % GRID_SIZE],
      [Math.floor(target / GRID_SIZE), target % GRID_SIZE],
    ]);
  }
});

test('错误 +5 秒：每次错误扣 5000ms、上限 0、错误次数累计；剩余不足 5 秒时直接超时失败', () => {
  const h = makeHarness({ seed: 31 });
  const startRemaining = h.snap().remainingMs;
  h.failRound();
  assert.equal(h.snap().errors, 1);
  assert.equal(h.snap().round, 1);
  assert.equal(h.snap().phase, 'playing');
  h.failRound();
  h.failRound();
  assert.equal(h.snap().errors, 3);
  assert.equal(h.snap().phase, 'playing');
  const elapsed = h.snap().elapsedMs;
  // 剩余 = 180s - 已用时间 - 3 × 5s（±1ms 取整误差）
  assert.ok(Math.abs(h.snap().remainingMs - (TOTAL_MS - elapsed - 3 * ERROR_PENALTY_MS)) <= 2);
  assert.ok(h.snap().remainingMs <= startRemaining - 3 * ERROR_PENALTY_MS + 2);

  // 推进到剩余 5 秒以内（含恰好 5 秒的边界）
  h.until((s) => s.remainingMs <= 5000, 200000, 'remaining <= 5s');
  assert.equal(h.snap().phase, 'playing');
  const remBefore = h.snap().remainingMs;
  assert.ok(remBefore > 0 && remBefore <= 5000, `remBefore=${remBefore}`);
  const errorsBefore = h.snap().errors;
  const target = h.targetIndex();
  const wrong = (target + 2) % TILE_COUNT;
  h.moveTo(0, wrong);
  h.moveTo(1, wrong);
  h.confirm(0);
  const before = h.allEvents.length;
  const r = h.confirm(1);
  const evs = h.allEvents.slice(before);
  assert.ok(r.result, 'a 5s penalty that drains the clock must fail immediately');
  assert.equal(r.result.reason, 'timeout');
  assert.equal(r.result.winner, null);
  assert.equal(r.result.stats.failed, true);
  assert.equal(r.result.stats.coop, true);
  assert.equal(r.result.stats.title, '灯阵熄灭');
  assert.equal(r.result.stats.errors, errorsBefore + 1);
  assert.deepEqual(
    evs.map((e) => e.type),
    ['lock', 'round-fail', 'timeout'],
  );
  const failEvt = evs.find((e) => e.type === 'round-fail');
  assert.equal(failEvt.remainingMs, 0);
  const timeoutEvt = evs.find((e) => e.type === 'timeout');
  assert.equal(timeoutEvt.remainingMs, 0);
  assert.equal(timeoutEvt.cleared, 0);
  assert.equal(r.snap.phase, 'over');
  assert.equal(r.snap.remainingMs, 0, 'remaining time never goes negative');
  assert.equal(r.snap.errors, errorsBefore + 1);
  // 失败后时间不会被扣成负数，再 tick 也不会改变结果
  const frozen = JSON.stringify(r.result);
  h.advance(1000);
  assert.equal(JSON.stringify(h.result()), frozen);
  h.move(0, 'up');
  h.confirm(0);
  assert.equal(JSON.stringify(h.result()), frozen);
});

test('超时失败：180 秒耗尽 → failed/灯阵熄灭；用时、剩余、失误、点亮数进入 notes', () => {
  // 纯挂机：0 次点亮、0 次失误
  {
    const h = makeHarness({ seed: 41 });
    let res = null;
    // 180s = 5400 ticks；在到点前不应结束
    h.advance(TOTAL_MS - DT);
    assert.equal(h.snap().phase, 'playing');
    assert.equal(h.result(), null);
    assert.ok(h.snap().remainingMs > 0 && h.snap().remainingMs <= DT + 1);
    const r = h.step();
    res = r.result;
    assert.ok(res, 'timeout must fire when the clock reaches 0');
    assert.equal(r.snap.phase, 'over');
    assert.equal(r.snap.remainingMs, 0);
    assert.equal(res.winner, null);
    assert.equal(res.reason, 'timeout');
    assert.equal(res.stats.coop, true);
    assert.equal(res.stats.failed, true);
    assert.equal(res.stats.title, '灯阵熄灭');
    assert.equal(res.stats.summary, '点亮 0 / 5 回合');
    assert.deepEqual(res.stats.notes, ['用时 3:00', '剩余 0:00', '失误 0 次', '点亮 0 / 5']);
    assert.equal(res.stats.elapsedMs, 180000);
    assert.equal(res.stats.remainingMs, 0);
    assert.equal(res.stats.errors, 0);
    assert.equal(res.stats.cleared, 0);
    assert.equal(res.stats.rounds, 5);
    assert.ok(r.events.some((e) => e.type === 'timeout'));
    assert.ok(!('clue' in r.snap));
    // 结束之后输入 / tick 无效
    const frozen = JSON.stringify(res);
    h.advance(5000);
    h.move(0, 'up');
    h.confirm(0);
    h.confirm(1);
    assert.equal(JSON.stringify(h.result()), frozen);
    assert.equal(h.snap().phase, 'over');
  }

  // 有进度 + 有失误：用时按实际累计时间、整局用时 180 - 5×失误；剩余 0:00
  {
    const h = makeHarness({ seed: 42 });
    h.clearRound(); // 1 / 5
    h.failRound(); // errors 1, penalty 5s
    h.clearRound(); // 2 / 5
    const target = h.targetIndex();
    h.moveTo(0, target);
    h.moveTo(1, target);
    h.confirm(0); // 一名玩家保持锁定等待计时耗尽
    const res = h.until((s, r) => r != null, 200000, 'timeout with progress').result;
    const snap = h.snap();
    assert.equal(res.reason, 'timeout');
    assert.equal(res.winner, null);
    assert.equal(res.stats.failed, true);
    assert.equal(res.stats.title, '灯阵熄灭');
    assert.equal(res.stats.cleared, 2);
    assert.equal(res.stats.errors, 1);
    // 计时到了 0：已用时间 = 180s - 5s 失误 = 175s
    assert.equal(snap.remainingMs, 0);
    assert.equal(snap.elapsedMs, 175000);
    assert.equal(snap.phase, 'over');
    assert.equal(snap.lit.length, 2);
    assert.equal(res.stats.elapsedMs, 175000);
    assert.equal(res.stats.remainingMs, 0);
    assert.equal(res.stats.summary, '点亮 2 / 5 回合');
    assert.deepEqual(res.stats.notes, ['用时 2:55', '剩余 0:00', '失误 1 次', '点亮 2 / 5']);
    const timeoutEvt = h.allEvents.filter((e) => e.type === 'timeout').pop();
    assert.equal(timeoutEvt.cleared, 2);
    assert.equal(timeoutEvt.errors, 1);
    assert.equal(timeoutEvt.round, 3, 'timed out while working on round 3');
  }
});

test('5 回合通关：逐回合点亮，最终 result 为 cleared/灯阵全亮（含 App 合作结算格式）', () => {
  const h = makeHarness({ seed: 51 });
  const targets = [];

  // 第 1 回合先故意错一次，检验失误会进入最终统计
  h.failRound();
  assert.equal(h.snap().errors, 1);
  assert.deepEqual(h.snap().lit, []);

  let lastEvents = null;
  for (let round = 1; round <= ROUNDS; round += 1) {
    assert.equal(h.snap().round, round);
    assert.equal(h.snap().lit.length, round - 1);
    assert.equal(h.result(), null, `must not be over before round ${round}`);
    const { target, res, events } = h.clearRound();
    lastEvents = events;
    targets.push(target);
    assert.equal(res.snap.lit.length, round);
    assert.equal(res.snap.lit[round - 1], target);
    assert.equal(res.snap.errors, 1);
    const clearEvt = events.find((e) => e.type === 'round-clear');
    assert.ok(clearEvt, 'round-clear event');
    assert.equal(clearEvt.tile, target);
    assert.equal(clearEvt.cleared, round);
    if (round < ROUNDS) {
      assert.equal(res.snap.round, round + 1);
      assert.equal(res.snap.phase, 'playing');
      assert.equal(res.snap.locked[0], false);
      assert.equal(res.snap.locked[1], false);
      assert.equal(clearEvt.nextRound, round + 1);
      assert.ok(events.some((e) => e.type === 'round-start' && e.round === round + 1));
      assert.equal(res.result, null);
    } else {
      assert.equal(clearEvt.nextRound, null);
      assert.ok(events.some((e) => e.type === 'cleared'), 'cleared event fires with the 5th clear');
      assert.ok(res.result, 'result is available immediately after the 5th correct double-lock');
    }
  }

  // 5 个目标互不相同，且全部已点亮
  assert.equal(new Set(targets).size, ROUNDS);
  const finalSnap = h.snap();
  assert.deepEqual(finalSnap.lit, targets);
  assert.equal(finalSnap.phase, 'over');
  assert.equal(finalSnap.round, 5);
  assert.equal(finalSnap.errors, 1);
  assert.equal(finalSnap.remainingMs, Math.max(0, TOTAL_MS - finalSnap.elapsedMs - ERROR_PENALTY_MS));
  assert.ok(finalSnap.remainingMs > 0, 'cleared with time to spare');

  const over = h.result();
  assert.equal(over.winner, null);
  assert.equal(over.reason, 'cleared');
  assert.equal(over.stats.coop, true);
  assert.equal(over.stats.title, '灯阵全亮');
  assert.equal(over.stats.failed, undefined, 'cleared run must not set failed');
  assert.equal(Object.prototype.hasOwnProperty.call(over.stats, 'failed'), false);
  assert.equal(over.stats.cleared, 5);
  assert.equal(over.stats.rounds, 5);
  assert.equal(over.stats.errors, 1);
  const expectedElapsed = Math.round(finalSnap.elapsedMs);
  const expectedRemaining = Math.max(0, Math.round(TOTAL_MS - finalSnap.elapsedMs - ERROR_PENALTY_MS));
  assert.equal(over.stats.elapsedMs, expectedElapsed);
  assert.equal(over.stats.remainingMs, expectedRemaining);
  const used = `用时 ${fmtTime(expectedElapsed)}`;
  const remain = `剩余 ${fmtTime(TOTAL_MS - finalSnap.elapsedMs - ERROR_PENALTY_MS)}`;
  assert.equal(over.stats.summary, '5 / 5 回合全亮');
  assert.deepEqual(over.stats.notes, [used, remain, '失误 1 次', '点亮 5 / 5']);
  assert.ok(over.stats.notes.every((n) => typeof n === 'string' && n.length > 0));

  // 结束事件落在最后一次判定里，且在 cleared 之前已发 round-clear
  const finalTypes = lastEvents.map((e) => e.type);
  assert.deepEqual(finalTypes, ['lock', 'lock', 'round-clear', 'cleared']);

  // 结束后一切输入与 tick 都被忽略，结果与快照保持不变
  const frozen = JSON.stringify(over);
  const frozenSnap = JSON.stringify(h.snap());
  h.input(0, { type: 'confirm' });
  h.input(1, { type: 'confirm' });
  h.input(0, { type: 'move', dir: 'up' });
  h.step();
  assert.equal(JSON.stringify(h.result()), frozen);
  assert.equal(JSON.stringify(h.snap()), frozenSnap);
});

test('同一回合两把都错之后立即重新锁定，可以连续扣时间；时间扣到 0 立即失败', () => {
  const h = makeHarness({ seed: 61 });
  const target = h.targetIndex();
  const wrong = (target + 1) % TILE_COUNT;
  h.moveTo(0, wrong);
  h.moveTo(1, wrong);
  // 连续两次都锁在同一块错砖上（失误不需要移动，立即重锁）
  h.confirm(0);
  let r = h.confirm(1);
  assert.equal(r.snap.errors, 1);
  assert.equal(r.snap.remainingMs, TOTAL_MS - r.snap.elapsedMs - 5000);
  // 冷却 / 时间未走也无妨：解锁后直接再次确认
  const beforeRem = r.snap.remainingMs;
  h.confirm(0);
  r = h.confirm(1);
  assert.equal(r.snap.errors, 2);
  assert.ok(r.snap.remainingMs <= beforeRem - 5000 + 1);
  assert.equal(r.snap.phase, 'playing');
  // 位置保持在错砖上，没有被重置
  assert.deepEqual(r.snap.pos[0], [Math.floor(wrong / GRID_SIZE), wrong % GRID_SIZE]);
  assert.deepEqual(r.snap.pos[1], [Math.floor(wrong / GRID_SIZE), wrong % GRID_SIZE]);
  // 之后把两人挪到目标砖就能正常点亮
  h.moveTo(0, target);
  h.moveTo(1, target);
  h.confirm(0);
  r = h.confirm(1);
  assert.equal(r.snap.round, 2);
  assert.deepEqual(r.snap.lit, [target]);
  assert.equal(r.snap.errors, 2);
});

test('坏输入：坏 slot / 非法 payload / 未知类型全部安全忽略，不改变状态也不抛错', () => {
  const h = makeHarness({ seed: 71 });
  const base = JSON.stringify(h.snap());

  const badPayloads = [
    null,
    undefined,
    'move',
    'confirm',
    123,
    true,
    [],
    ['move', 'up'],
    {},
    { type: 'move' },
    { type: 'confirm2' },
    { type: 'CONFIRM' },
    { type: 'Move', dir: 'up' },
    { type: 'move ', dir: 'up' },
    { type: 'move', dir: '' },
    { type: 'move', dir: 'north' },
    { type: 'move', dir: 'UP' },
    { type: 'move', dir: 'up ' },
    { type: 'move', dir: null },
    { type: 'move', dir: 1 },
    { type: 'move', dir: ['up'] },
    { type: 'move', dir: { x: 0, y: -1 } },
    { type: 'teleport', x: 0, y: 0 },
    { action: 'confirm' },
    new String('confirm'),
    { type: new String('confirm') },
    { type: 'move', dir: new String('up') },
  ];
  for (const payload of badPayloads) {
    for (const slot of [0, 1]) {
      assert.doesNotThrow(() => h.game.input(slot, payload));
    }
  }
  for (const slot of [-1, 2, 3, 0.5, '0', '1', null, undefined, NaN, Infinity, {}, []]) {
    assert.doesNotThrow(() => h.game.input(slot, { type: 'confirm' }));
    assert.doesNotThrow(() => h.game.input(slot, { type: 'move', dir: 'up' }));
    assert.doesNotThrow(() => h.game.input(slot, { type: 'move', dir: 'down' }));
  }
  // 以上全部应被忽略：位置、锁定、回合、错误数一切如初
  assert.equal(JSON.stringify(h.snap()), base);
  assert.equal(h.snap().errors, 0);
  assert.equal(h.snap().round, 1);
  assert.deepEqual(h.snap().locked, [false, false]);
  assert.equal(h.allEvents.filter((e) => e.type === 'lock' || e.type === 'round-fail').length, 0);

  // 合法 payload 的多余字段被忽略：slot 以服务端传入为准，不能靠 payload 冒充
  h.input(0, { type: 'move', dir: 'up', slot: 1, x: 99, y: -99, pos: [0, 0], locked: true, target: 0 });
  assert.deepEqual(h.snap().pos[0], [3, 0]);
  assert.deepEqual(h.snap().pos[1], [0, 4]);
  h.advance(MOVE_COOLDOWN_MS + 10);
  h.input(1, { type: 'confirm', slot: 0, locked: false, score: 5, answer: 0 });
  assert.deepEqual(h.snap().locked, [false, true]);
  assert.deepEqual(h.snap().pos[1], [0, 4]);
  assert.equal(h.snap().errors, 0);

  // tick 的坏 dt：NaN / 负数 / 非数字 / 0 都不应推进计时
  const elapsedBefore = h.snap().elapsedMs;
  const remainingBefore = h.snap().remainingMs;
  for (const badDt of [NaN, -1, -1000, 'x', null, undefined, Infinity, -Infinity, {}, []]) {
    assert.doesNotThrow(() => h.game.tick(badDt));
  }
  assert.equal(h.snap().elapsedMs, elapsedBefore);
  assert.equal(h.snap().remainingMs, remainingBefore);
  h.game.tick(0);
  assert.equal(h.snap().elapsedMs, elapsedBefore);
  h.step(100);
  assert.equal(h.snap().elapsedMs, elapsedBefore + 100);
  // 结束之后，坏输入同样无害
  h.game.input(null, { type: 'confirm' });
});

test('计时只认累计 tick：wall clock 怎么跳都不影响倒计时；固定步长累计正确', () => {
  let fake = 1_800_000_000_000;
  let jumps = 0;
  const h = makeHarness({
    seed: 81,
    now: () => {
      fake += jumps;
      jumps = 0;
      return fake;
    },
  });
  // 让 now() 随便乱跳，但不 tick：计时不变
  jumps = 999_999;
  h.snap();
  h.input(0, { type: 'move', dir: 'up' });
  assert.equal(h.snap().elapsedMs, 0);
  assert.equal(h.snap().remainingMs, TOTAL_MS);
  // 只按 tick 累计
  h.step(100);
  assert.equal(h.snap().elapsedMs, 100);
  assert.equal(h.snap().remainingMs, TOTAL_MS - 100);
  jumps = 12_345_678;
  h.step(50);
  assert.equal(h.snap().elapsedMs, 150);
  assert.equal(h.snap().remainingMs, TOTAL_MS - 150);
  // 固定 1/30 秒步长走 3 秒：累计 3000ms（取整误差 ≤1ms）
  const h2 = makeHarness({ seed: 82 });
  for (let i = 0; i < 90; i += 1) h2.step();
  assert.ok(Math.abs(h2.snap().elapsedMs - 3000) <= 1);
  assert.ok(Math.abs(h2.snap().remainingMs - 177000) <= 1);
});

test('结束条件细节：时间耗尽精确发生在 180s；剩余时间下限 0；完成后不再推进', () => {
  const h = makeHarness({ seed: 91 });
  let firstOver = null;
  for (let i = 0; i < 6000 && !firstOver; i += 1) {
    const r = h.step();
    if (r.result) firstOver = { tick: h.ticks, result: r.result, snap: r.snap };
  }
  assert.ok(firstOver, 'timeout must occur');
  assert.equal(firstOver.tick, Math.round(TOTAL_MS / DT), 'timeout at 5400 ticks (180s)');
  assert.equal(firstOver.result.reason, 'timeout');
  assert.ok(firstOver.snap.remainingMs === 0);
  // 后续 tick 不再改变 elapsed / remaining / result
  const frozen = JSON.stringify(h.result());
  const frozenSnap = JSON.stringify(h.snap());
  for (let i = 0; i < 30; i += 1) h.step();
  assert.equal(JSON.stringify(h.result()), frozen);
  assert.equal(JSON.stringify(h.snap()), frozenSnap);
  assert.equal(h.snap().remainingMs, 0);
  assert.ok(h.snap().elapsedMs >= TOTAL_MS);
});

test('rng 极端值 / 坏 rng 不崩：灯阵仍合法、目标可定位、能正常通关', () => {
  for (const rng of [() => 0, () => 0.999999, () => 0.5, () => NaN, () => -3, () => 42, () => Infinity]) {
    const h = makeHarness({ rng });
    const tiles = h.snap().tiles;
    assert.deepEqual(tiles.slice().sort((a, b) => a - b), Array.from({ length: 25 }, (_, i) => i));
    const target = h.targetIndex();
    assert.ok(Number.isInteger(target) && target >= 0 && target < 25);
    h.clearRound();
    assert.equal(h.snap().round, 2);
    assert.deepEqual(h.snap().lit, [target]);
  }
  // 会抛异常的 rng 也被兜底
  const h = makeHarness({
    rng: () => {
      throw new Error('rng exploded');
    },
  });
  assert.equal(h.snap().tiles.length, 25);
  assert.ok(Number.isInteger(h.targetIndex()));
});

test('可复现：同 seed 的灯阵与目标序列一致；不同 seed 的排列不同', () => {
  function run(seed) {
    const h = makeHarness({ seed });
    const boards = [];
    const clues = [];
    const targets = [];
    for (let i = 0; i < ROUNDS; i += 1) {
      boards.push(h.snap().tiles.slice());
      clues.push([h.priv(0).clue.value, h.priv(1).clue.value]);
      targets.push(h.targetIndex());
      h.clearRound();
    }
    return { boards, clues, targets, result: h.result() };
  }
  const a = run(1234);
  const b = run(1234);
  assert.deepEqual(a, b);
  const c = run(4321);
  assert.notDeepEqual(a.boards[0], c.boards[0]);
  assert.equal(a.result.reason, 'cleared');
  assert.equal(c.result.reason, 'cleared');
});

test('快照防御性拷贝：外部改动返回值不会污染内部状态', () => {
  const h = makeHarness({ seed: 101 });
  const s = h.snap();
  const original = JSON.stringify(s);
  s.tiles[0] = 999;
  s.pos[0][0] = 9;
  s.pos[1] = [9, 9];
  s.lit.push(3);
  s.locked[0] = true;
  const p = h.priv(0);
  p.clue.value = 99;
  p.tiles[0] = 888;
  assert.equal(JSON.stringify(h.snap()), original);
  const evs = h.game.events();
  evs.push({ type: 'fake' });
  assert.deepEqual(h.game.events(), []);
});

test('结果格式符合 App 合作结算约定：winner 恒为 null；cleared / timeout 两套 title 与 notes', () => {
  // 通关
  {
    const h = makeHarness({ seed: 111 });
    for (let i = 0; i < ROUNDS; i += 1) h.clearRound();
    const r = h.result();
    assert.deepEqual(Object.keys(r).sort(), ['reason', 'stats', 'winner']);
    assert.strictEqual(r.winner, null);
    assert.equal(r.reason, 'cleared');
    assert.equal(r.stats.coop, true);
    assert.equal(r.stats.title, '灯阵全亮');
    assert.equal(typeof r.stats.summary, 'string');
    assert.ok(Array.isArray(r.stats.notes));
    assert.equal(r.stats.notes.length, 4);
    assert.match(r.stats.notes[0], /^用时 \d+:\d{2}$/);
    assert.match(r.stats.notes[1], /^剩余 \d+:\d{2}$/);
    assert.match(r.stats.notes[2], /^失误 \d+ 次$/);
    assert.equal(r.stats.notes[3], '点亮 5 / 5');
    assert.equal(r.stats.failed, undefined);
    // App 的结算层用 JSON 往返后仍可读
    const roundTrip = JSON.parse(JSON.stringify(r));
    assert.equal(roundTrip.stats.coop, true);
    assert.equal(roundTrip.stats.title, '灯阵全亮');
  }
  // 失败
  {
    const h = makeHarness({ seed: 112 });
    h.failRound();
    const r = h.until((s, res) => res != null, 200000, 'timeout').result;
    assert.strictEqual(r.winner, null);
    assert.equal(r.reason, 'timeout');
    assert.equal(r.stats.coop, true);
    assert.equal(r.stats.failed, true);
    assert.equal(r.stats.title, '灯阵熄灭');
    assert.equal(typeof r.stats.summary, 'string');
    assert.deepEqual(r.stats.notes, ['用时 2:55', '剩余 0:00', '失误 1 次', '点亮 0 / 5']);
    const roundTrip = JSON.parse(JSON.stringify(r));
    assert.equal(roundTrip.stats.failed, true);
    assert.equal(roundTrip.stats.title, '灯阵熄灭');
  }
});

/* =========================================================================
 * Season 2「深水回响」：deep 模式握手 / 6×6 + 第三维回响线索 / 特殊砖 /
 * 角色互换 / 团队技能与能量 / 7–8 回合 / 隐私 / 结算
 * ========================================================================= */
function makeDeep({ length = 'standard', seed = 2025, rng, sendMode = true } = {}) {
  let now = 1_800_000_000_000;
  const random = rng || seededRng(seed);
  const game = plugin.create({
    players: [
      { slot: 0, name: 'P1' },
      { slot: 1, name: 'P2' },
    ],
    startAt: now,
    now: () => now,
    rng: random,
  });
  const allEvents = [];
  let ticks = 0;
  const initialEvents = game.events();
  allEvents.push(...initialEvents);
  function drain() {
    const events = game.events();
    allEvents.push(...events);
    return events;
  }
  function input(slot, payload) {
    game.input(slot, payload);
    return drain();
  }
  if (sendMode) {
    const evs = input(0, { type: 'mode', mode: 'deep', length });
    assert.deepEqual(evs.map((e) => e.type), ['mode', 'round-start']);
  }
  function step(ms = DT) {
    now += ms;
    ticks += 1;
    game.tick(ms);
    return { snap: game.snapshot(), events: drain(), result: game.result(), now, ticks };
  }
  function advance(ms) {
    const n = Math.max(0, Math.ceil(ms / DT - 1e-9));
    let last = null;
    for (let i = 0; i < n; i += 1) last = step();
    return last;
  }
  const snap = () => game.snapshot();
  const priv = (slot) => game.snapshotFor(slot);
  const result = () => game.result();
  const DIRS = {
    up: [-1, 0],
    down: [1, 0],
    left: [0, -1],
    right: [0, 1],
  };

  // 只靠两条私密线索 + 公开 echoHint 在公开灯阵上定位目标（角色互换后自动适配）。
  function targetIndex() {
    const a = priv(0);
    const b = priv(1);
    const s = snap();
    assert.ok(a && a.clue && b && b.clue, 'both slots need private clues');
    let color = -1;
    let pattern = -1;
    for (const p of [a, b]) {
      if (p.clue.kind === 'color') color = p.clue.value;
      else if (p.clue.kind === 'pattern') pattern = p.clue.value;
    }
    assert.ok(color >= 0 && pattern >= 0, 'need one color clue + one pattern clue');
    assert.ok(s.echoHint && (s.echoHint.value === 0 || s.echoHint.value === 1));
    const code = color * 6 + pattern * 2 + s.echoHint.value;
    const idx = s.tiles.indexOf(code);
    assert.ok(idx >= 0, 'color + pattern + echo must identify exactly one tile');
    return idx;
  }

  // BFS：避开封印砖、按跃迁落点建模；返回方向序列。
  function pathTo(slot, dest) {
    const s = snap();
    const g = s.grid || 6;
    const seals = s.special ? s.special.seals : [];
    const warps = s.special ? s.special.warps : [];
    const start = s.pos[slot][0] * g + s.pos[slot][1];
    const prev = new Map([[start, null]]);
    const queueTiles = [start];
    while (queueTiles.length) {
      const cur = queueTiles.shift();
      if (cur === dest) break;
      const r = Math.floor(cur / g);
      const c = cur % g;
      for (const [dir, [dr, dc]] of Object.entries(DIRS)) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= g || nc < 0 || nc >= g) continue;
        let nt = nr * g + nc;
        if (seals.includes(nt)) continue;
        if (warps.includes(nt)) nt = warps[0] === nt ? warps[1] : warps[0];
        if (prev.has(nt)) continue;
        prev.set(nt, { from: cur, dir });
        queueTiles.push(nt);
      }
    }
    if (!prev.has(dest)) return null;
    const path = [];
    let cur = dest;
    while (prev.get(cur)) {
      const p = prev.get(cur);
      path.unshift(p.dir);
      cur = p.from;
    }
    return path;
  }

  function moveTo(slot, tileIndex) {
    const g = snap().grid || 6;
    assert.ok(Number.isInteger(tileIndex) && tileIndex >= 0 && tileIndex < g * g, `bad tile ${tileIndex}`);
    let guard = 40;
    while (guard > 0) {
      const p = snap().pos[slot];
      if (p[0] * g + p[1] === tileIndex) return;
      const path = pathTo(slot, tileIndex);
      assert.ok(path && path.length, `no path for slot ${slot} to ${tileIndex} (at ${p})`);
      advance(MOVE_COOLDOWN_MS + 10);
      const before = snap().pos[slot].join(',');
      input(slot, { type: 'move', dir: path[0] });
      const after = snap().pos[slot].join(',');
      assert.notEqual(before, after, `slot ${slot} move ${path[0]} rejected (at ${before}, goal ${tileIndex})`);
      guard -= 1;
    }
    throw new Error('moveTo got stuck');
  }

  function moveOntoWarp(slot, warpIdx) {
    const s = snap();
    const g = s.grid;
    const { warps, seals } = s.special;
    const partner = warps[0] === warpIdx ? warps[1] : warps[0];
    const wr = Math.floor(warpIdx / g);
    const wc = warpIdx % g;
    let approach = -1;
    let dirIn = null;
    for (const [dir, [dr, dc]] of Object.entries(DIRS)) {
      const nr = wr + dr;
      const nc = wc + dc;
      if (nr < 0 || nr >= g || nc < 0 || nc >= g) continue;
      const idx = nr * g + nc;
      if (seals.includes(idx) || warps.includes(idx)) continue;
      if (pathTo(slot, idx)) {
        approach = idx;
        dirIn = dir === 'up' ? 'down' : dir === 'down' ? 'up' : dir === 'left' ? 'right' : 'left';
        break;
      }
    }
    assert.ok(approach >= 0, 'warp needs an accessible neighbour');
    moveTo(slot, approach);
    advance(MOVE_COOLDOWN_MS + 10);
    const evs = input(slot, { type: 'move', dir: dirIn });
    const np = snap().pos[slot];
    assert.equal(np[0] * g + np[1], partner, 'warp should teleport to its partner');
    return { evs, partner, from: warpIdx };
  }

  function clearRound({ sync = true, wild = false } = {}) {
    const target = targetIndex();
    moveTo(0, target);
    if (wild) moveTo(1, snap().special.wild);
    else moveTo(1, target);
    const before = allEvents.length;
    input(0, { type: 'confirm' });
    if (!sync) advance(DEEP_SYNC_MS + 400);
    input(1, { type: 'confirm' });
    return { target, events: allEvents.slice(before) };
  }

  function wrongRound() {
    const target = targetIndex();
    const s = snap();
    const specialAll = [s.special.wild, ...s.special.warps, ...s.special.seals];
    let wrong = -1;
    for (let i = 0; i < 36; i += 1) {
      if (i === target || specialAll.includes(i)) continue;
      if (!pathTo(0, i) || !pathTo(1, i)) continue;
      wrong = i;
      break;
    }
    assert.ok(wrong >= 0, 'need a regular wrong tile reachable by both');
    moveTo(0, wrong);
    moveTo(1, wrong);
    const before = allEvents.length;
    input(0, { type: 'confirm' });
    input(1, { type: 'confirm' });
    return { target, wrong, events: allEvents.slice(before) };
  }

  return {
    game,
    get ticks() {
      return ticks;
    },
    allEvents,
    initialEvents,
    step,
    advance,
    input,
    snap,
    priv,
    result,
    targetIndex,
    pathTo,
    moveTo,
    moveOntoWarp,
    clearRound,
    wrongRound,
    skill: (slot, skill) => input(slot, { type: 'skill', skill }),
    mode: (slot, mode, length) => input(slot, { type: 'mode', mode, length }),
  };
}

test('S2 deep 握手与灯阵：6×6 唯一三元组、7/8 回合、公开 echoHint、特殊砖、briefing 与经典显式选择', () => {
  const h = makeDeep({ sendMode: false, seed: 21 });
  assert.equal(h.snap().mode, 'classic');
  assert.equal(h.snap().briefing, true);
  assert.equal(h.snap().totalRounds, 5);
  assert.equal(h.snap().tiles.length, 25);
  h.advance(900);
  assert.ok(h.snap().elapsedMs > 0);
  const bads = [null, undefined, 'deep', 1, [], {}, { mode: 'x' }, { mode: 'DEEP' }, { mode: 'deep ' }, { mode: 'classic ' }];
  for (const bad of bads) {
    for (const slot of [0, 1]) assert.equal(h.input(slot, ban(bad)).length, 0);
  }
  function ban(v) {
    return v;
  }
  // 合法切 deep（standard）
  const evs = h.input(0, { type: 'mode', mode: 'deep', length: 'standard' });
  assert.deepEqual(evs.map((e) => e.type), ['mode', 'round-start']);
  assert.equal(evs[0].mode, 'deep');
  assert.equal(evs[0].length, 'standard');
  assert.equal(evs[0].grid, 6);
  assert.equal(evs[0].totalRounds, 7);
  assert.equal(evs[0].totalMs, 200000);
  assert.equal(evs[0].energy, 1);
  assert.equal(evs[0].energyMax, 5);
  assert.deepEqual(evs[0].skills.map((x) => x.key), ['swap', 'freeze']);
  const s = h.snap();
  assert.equal(s.mode, 'deep');
  assert.equal(s.briefing, false);
  assert.equal(s.grid, 6);
  assert.equal(s.length, 'standard');
  assert.equal(s.totalRounds, 7);
  assert.equal(s.remainingMs, 200000);
  assert.equal(s.elapsedMs, 0);
  assert.equal(s.errors, 0);
  assert.equal(s.energy, 1);
  assert.equal(s.energyMax, 5);
  assert.equal(s.roleSwapped, false);
  assert.equal(s.swapRound, 5);
  assert.deepEqual(s.roles, ['color', 'pattern']);
  assert.deepEqual(s.pos, [
    [5, 0],
    [0, 5],
  ]);
  assert.deepEqual(s.locked, [false, false]);
  assert.equal(s.tiles.length, 36);
  assert.deepEqual(
    s.tiles.slice().sort((a, b) => a - b),
    Array.from({ length: 36 }, (_, i) => i),
  );
  // 6 色 × 3 图案 × 2 回响 唯一三元组
  const triples = new Set();
  const perColor = new Array(6).fill(0);
  const perPattern = new Array(3).fill(0);
  const perEcho = new Array(2).fill(0);
  for (const code of s.tiles) {
    const color = Math.floor(code / 6);
    const rem = code % 6;
    const pattern = Math.floor(rem / 2);
    const echo = rem % 2;
    triples.add(`${color}-${pattern}-${echo}`);
    perColor[color] += 1;
    perPattern[pattern] += 1;
    perEcho[echo] += 1;
  }
  assert.equal(triples.size, 36);
  assert.deepEqual(perColor, [6, 6, 6, 6, 6, 6]);
  assert.deepEqual(perPattern, [12, 12, 12]);
  assert.deepEqual(perEcho, [18, 18]);
  // 特殊砖：wild×1 / warps×2 / seals×2；互不重叠、不在起点
  const sp = s.special;
  assert.ok(sp.wild >= 0);
  assert.equal(sp.warps.length, 2);
  assert.equal(sp.seals.length, 2);
  const allSpecial = [sp.wild, ...sp.warps, ...sp.seals];
  assert.equal(new Set(allSpecial).size, 5);
  for (const idx of allSpecial) {
    const rr = Math.floor(idx / 6);
    const cc = idx % 6;
    assert.ok(!(rr === 5 && cc === 0) && !(rr === 0 && cc === 5), 'special must not sit on a start tile');
  }
  assert.ok(s.echoHint.value === 0 || s.echoHint.value === 1);
  assert.equal(s.echoHint.label, DEEP_ECHOES[s.echoHint.value].name);
  // 目标 = 颜色 + 图案 + 回响 唯一三元组，且不是特殊砖
  const target = h.targetIndex();
  const tCode = s.tiles[target];
  assert.ok(!allSpecial.includes(target));
  assert.equal(Math.floor(tCode / 6), h.priv(0).clue.value);
  assert.equal(Math.floor((tCode % 6) / 2), h.priv(1).clue.value);
  assert.equal(tCode % 2, s.echoHint.value);
  // 公共快照隐私：不含 clue/target/answer/you/color/pattern，也不含颜色/图案名称；echoHint 只公开回响
  for (const key of ['clue', 'target', 'answer', 'answerTile', 'you', 'color', 'pattern']) {
    assert.ok(!(key in s), `public snapshot leaks ${key}`);
  }
  const pubJson = JSON.stringify(s);
  assert.ok(!/"clue"|"target"|"answer"/.test(pubJson));
  for (const col of DEEP_COLORS) assert.ok(!pubJson.includes(col.name), `public leaks color label ${col.name}`);
  for (const pat of DEEP_PATTERNS) assert.ok(!pubJson.includes(pat.name), `public leaks pattern label ${pat.name}`);
  assert.equal(s.tiles.filter((code) => code % 2 === s.echoHint.value).length, 18, 'echoHint alone leaves 18 candidates');
  // 私密线索各只给一半：颜色+回响 3 候选；图案+回响 6 候选
  assert.equal(h.priv(0).clue.kind, 'color');
  assert.equal(h.priv(1).clue.kind, 'pattern');
  assert.equal(h.priv(0).clue.label, DEEP_COLORS[h.priv(0).clue.value].name);
  assert.equal(h.priv(1).clue.label, DEEP_PATTERNS[h.priv(1).clue.value].name);
  assert.equal(
    s.tiles.filter((code) => Math.floor(code / 6) === h.priv(0).clue.value && code % 2 === s.echoHint.value).length,
    3,
  );
  assert.equal(
    s.tiles.filter((code) => Math.floor((code % 6) / 2) === h.priv(1).clue.value && code % 2 === s.echoHint.value).length,
    6,
  );
  assert.equal(h.priv(0).you, 0);
  assert.equal(h.priv(1).you, 1);
  // 重复 mode 输入无效
  assert.equal(h.input(1, { type: 'mode', mode: 'deep', length: 'long' }).length, 0);
  assert.equal(h.snap().totalRounds, 7);

  // 长局：8 回合 / 240 秒
  const l = makeDeep({ length: 'long', seed: 22 });
  assert.equal(l.snap().totalRounds, 8);
  assert.equal(l.snap().remainingMs, 240000);
  assert.equal(l.snap().length, 'long');
  assert.equal(l.snap().modeName, '深水长局');
  assert.equal(l.snap().tiles.length, 36);

  // 显式选经典：5×5 / 5 回合 / 满 180s；briefing 结束
  const k = makeDeep({ sendMode: false, seed: 23 });
  k.advance(1200);
  const cev = k.input(0, { type: 'mode', mode: 'classic' });
  assert.deepEqual(cev.map((e) => e.type), ['mode']);
  assert.equal(cev[0].mode, 'classic');
  assert.equal(cev[0].totalRounds, 5);
  assert.equal(cev[0].totalMs, 180000);
  assert.equal(k.snap().mode, 'classic');
  assert.equal(k.snap().briefing, false);
  assert.equal(k.snap().totalRounds, 5);
  assert.equal(k.snap().remainingMs, 180000);
  assert.equal(k.snap().elapsedMs, 0);
  assert.equal(k.snap().tiles.length, 25);

  // 行动过后锁定经典：mode 输入无效，briefing 自动结束
  const a = makeDeep({ sendMode: false, seed: 24 });
  assert.equal(a.snap().briefing, true);
  a.advance(130);
  a.input(0, { type: 'move', dir: 'up' });
  assert.equal(a.snap().briefing, false);
  assert.equal(a.input(0, { type: 'mode', mode: 'deep', length: 'standard' }).length, 0);
  assert.equal(a.snap().mode, 'classic');

  // deep 里行动后同样不可再切模式
  const q = makeDeep({ seed: 25 });
  q.advance(MOVE_COOLDOWN_MS + 10);
  q.input(0, { type: 'move', dir: 'up' });
  assert.equal(q.input(0, { type: 'mode', mode: 'deep', length: 'long' }).length, 0);
  assert.equal(q.snap().mode, 'deep');
});

test('S2 deep 线索与角色互换：颜色+图案+回响唯一解；第 5 回合起 P1 看图案 / P2 看颜色；清 7 回合通关', () => {
  for (const seed of [31, 32]) {
    const h = makeDeep({ seed });
    assert.equal(h.priv(0).clue.kind, 'color');
    assert.equal(h.priv(1).clue.kind, 'pattern');
    assert.equal(h.snap().roleSwapped, false);
    const seenTargets = new Set();
    for (let r = 1; r <= 4; r += 1) {
      const t = h.targetIndex();
      assert.ok(!seenTargets.has(t), 'targets must be unlit tiles');
      seenTargets.add(t);
      const beforeEvents = h.allEvents.length;
      h.moveTo(0, t);
      h.moveTo(1, t);
      h.input(0, { type: 'confirm' });
      h.input(1, { type: 'confirm' });
      const evs = h.allEvents.slice(beforeEvents);
      const clear = evs.find((e) => e.type === 'round-clear');
      assert.ok(clear, `round ${r} should clear`);
      assert.equal(clear.sync, true);
      assert.equal(clear.wild, false);
      // 清掉第 4 回合后回合号变 5 → 角色互换；前 3 回合后仍未换
      assert.equal(h.snap().roleSwapped, r >= 4, 'role swap starts when round 5 begins');
      assert.ok(!('clue' in h.snap()) && !('target' in h.snap()));
    }
    assert.equal(h.snap().round, 5);
    assert.equal(h.snap().roleSwapped, true);
    assert.deepEqual(h.snap().roles, ['pattern', 'color']);
    assert.equal(h.priv(0).clue.kind, 'pattern');
    assert.equal(h.priv(1).clue.kind, 'color');
    const swaps = h.allEvents.filter((e) => e.type === 'role-swap');
    assert.equal(swaps.length, 1);
    assert.equal(swaps[0].round, 5);
    assert.equal(swaps[0].swapRound, 5);
    assert.deepEqual(swaps[0].roles, ['pattern', 'color']);
    // 互换后仍能靠两条线索 + echoHint 唯一推出目标
    const t5 = h.targetIndex();
    assert.ok(!seenTargets.has(t5));
    const c5 = h.snap().tiles[t5];
    assert.equal(Math.floor((c5 % 6) / 2), h.priv(0).clue.value);
    assert.equal(Math.floor(c5 / 6), h.priv(1).clue.value);
    assert.equal(c5 % 2, h.snap().echoHint.value);
    for (let r = 5; r <= 7; r += 1) {
      const t = h.targetIndex();
      h.moveTo(0, t);
      h.moveTo(1, t);
      h.input(0, { type: 'confirm' });
      h.input(1, { type: 'confirm' });
    }
    const res = h.result();
    assert.ok(res && res.reason === 'cleared');
    assert.equal(res.stats.cleared, 7);
    assert.equal(res.stats.mode, 'deep');
    assert.equal(h.allEvents.filter((e) => e.type === 'round-clear').length, 7);
  }
});

test('S2 deep 判定：目标+目标；星辉万能位；两人都站星辉 / 一人站错 = 失败扣 5 秒；同步共鸣能量', () => {
  // 正常命中（同步共鸣）+ 星辉万能位 + 失败
  {
    const h = makeDeep({ seed: 41 });
    const t = h.targetIndex();
    h.moveTo(0, t);
    h.moveTo(1, t);
    h.input(0, { type: 'confirm' });
    const before = h.allEvents.length;
    h.input(1, { type: 'confirm' });
    const clear = h.allEvents.slice(before).find((e) => e.type === 'round-clear');
    assert.ok(clear);
    assert.equal(clear.tile, t);
    assert.equal(clear.cleared, 1);
    assert.equal(clear.nextRound, 2);
    assert.equal(clear.sync, true);
    assert.equal(clear.wild, false);
    assert.equal(clear.energy, 3);
    assert.equal(h.snap().round, 2);
    assert.equal(h.snap().energy, 3);
    assert.deepEqual(h.snap().lit, [t]);
    assert.deepEqual(h.snap().locked, [false, false]);
    const s = h.snap();
    const wild = s.special.wild;
    const allSpecial = [wild, ...s.special.warps, ...s.special.seals];
    const nt = h.targetIndex();
    assert.notEqual(nt, t);
    assert.ok(!allSpecial.includes(nt), 'target never a special tile');
    // 星辉万能位：P1 站目标、P2 站星辉 → 命中（+2 → 封顶 5）
    h.moveTo(0, nt);
    h.moveTo(1, wild);
    h.input(0, { type: 'confirm' });
    const b2 = h.allEvents.length;
    h.input(1, { type: 'confirm' });
    const ev2 = h.allEvents.slice(b2).find((e) => e.type === 'round-clear');
    assert.ok(ev2);
    assert.equal(ev2.wild, true);
    assert.equal(ev2.sync, true);
    assert.equal(ev2.energy, 5, '3 + 2 capped at 5');
    assert.equal(h.snap().lit.length, 2);
    // 两人都站星辉 → 失败
    const nt2 = h.targetIndex();
    h.moveTo(0, wild);
    h.moveTo(1, wild);
    h.input(0, { type: 'confirm' });
    const before3 = h.snap();
    const b3 = h.allEvents.length;
    h.input(1, { type: 'confirm' });
    const ev3 = h.allEvents.slice(b3);
    assert.ok(ev3.some((e) => e.type === 'round-fail'));
    assert.equal(h.snap().errors, 1);
    assert.equal(h.snap().round, 3);
    assert.equal(h.snap().lit.length, 2);
    assert.ok(h.snap().remainingMs <= before3.remainingMs - 5000);
    assert.equal(h.snap().energy, 5, 'fail does not change energy');
    // 一人站目标、一人站错 → 失败
    h.moveTo(0, nt2);
    const s3 = h.snap();
    let other = -1;
    for (let i = 0; i < 36; i += 1) {
      if (i === nt2 || i === wild || s3.special.warps.includes(i) || s3.special.seals.includes(i)) continue;
      other = i;
      break;
    }
    assert.ok(other >= 0);
    h.moveTo(1, other);
    h.input(0, { type: 'confirm' });
    const b4 = h.allEvents.length;
    h.input(1, { type: 'confirm' });
    assert.ok(h.allEvents.slice(b4).some((e) => e.type === 'round-fail'));
    assert.equal(h.snap().errors, 2);
    assert.equal(h.snap().round, 3);
    assert.equal(h.snap().lit.length, 2);
  }
  // 非同步（锁定间隔 > 1s）：只 +1 能量
  {
    const h = makeDeep({ seed: 42 });
    const t = h.targetIndex();
    h.moveTo(0, t);
    h.moveTo(1, t);
    h.input(0, { type: 'confirm' });
    h.advance(DEEP_SYNC_MS + 400);
    const b = h.allEvents.length;
    h.input(1, { type: 'confirm' });
    const clear = h.allEvents.slice(b).find((e) => e.type === 'round-clear');
    assert.ok(clear);
    assert.equal(clear.sync, false);
    assert.equal(clear.energy, 2);
    assert.equal(h.snap().energy, 2);
  }
});

test('S2 deep 特殊砖与操作：跃迁成对传送、封印不可进、边界/冷却/锁定/坏输入', () => {
  // 跃迁
  {
    const h = makeDeep({ seed: 51 });
    const [w0, w1] = h.snap().special.warps;
    const r1 = h.moveOntoWarp(0, w0);
    assert.ok(r1.evs.some((e) => e.type === 'warp' && e.slot === 0 && e.from === w0 && e.to === w1));
    const p = h.snap().pos[0];
    assert.equal(p[0] * 6 + p[1], w1);
    // 冷却：立刻再按方向被拒（位置不变）
    const before = h.snap().pos[0].join(',');
    h.input(0, { type: 'move', dir: 'left' });
    h.input(0, { type: 'move', dir: 'right' });
    assert.equal(h.snap().pos[0].join(','), before);
    // 另一位从另一端踩 w1 → 落到 w0
    const r2 = h.moveOntoWarp(1, w1);
    assert.ok(r2.evs.some((e) => e.type === 'warp' && e.slot === 1 && e.from === w1 && e.to === w0));
    assert.equal(h.snap().pos[1][0] * 6 + h.snap().pos[1][1], w0);
  }
  // 封印
  {
    const h = makeDeep({ seed: 52 });
    let tested = false;
    for (const seal of h.snap().special.seals) {
      const sr = Math.floor(seal / 6);
      const sc = seal % 6;
      let approach = -1;
      let dirInto = null;
      for (const [dir, [dr, dc]] of Object.entries({ up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] })) {
        const nr = sr + dr;
        const nc = sc + dc;
        if (nr < 0 || nr >= 6 || nc < 0 || nc >= 6) continue;
        const idx = nr * 6 + nc;
        if (h.snap().special.warps.includes(idx) || h.snap().special.seals.includes(idx)) continue;
        if (h.pathTo(0, idx)) {
          approach = idx;
          dirInto = dir === 'up' ? 'down' : dir === 'down' ? 'up' : dir === 'left' ? 'right' : 'left';
          break;
        }
      }
      if (approach < 0) continue;
      tested = true;
      h.moveTo(0, approach);
      h.advance(MOVE_COOLDOWN_MS + 10);
      const posBefore = h.snap().pos[0].join(',');
      const evBefore = h.allEvents.filter((e) => e.type === 'warp').length;
      h.input(0, { type: 'move', dir: dirInto });
      assert.equal(h.snap().pos[0].join(','), posBefore, 'seal must block entry');
      assert.equal(h.allEvents.filter((e) => e.type === 'warp').length, evBefore);
      break;
    }
    assert.equal(tested, true, 'at least one seal should have an accessible neighbour');
  }
  // 边界（起点向下/向左必出界）不消耗冷却 + 坏输入
  {
    const g = makeDeep({ seed: 53 });
    assert.equal(g.snap().pos[0].join(','), '5,0');
    g.input(0, { type: 'move', dir: 'down' });
    g.input(0, { type: 'move', dir: 'left' });
    assert.equal(g.snap().pos[0].join(','), '5,0');
    const base = JSON.stringify(g.snap());
    const bads = [
      null,
      undefined,
      'move',
      3,
      [],
      {},
      { type: 'move' },
      { type: 'move', dir: 'UP' },
      { type: 'move', dir: 'north' },
      { type: 'move', dir: 1 },
      { type: 'skill' },
      { type: 'skill', skill: 'teleport' },
      { type: 'skill', skill: 'SWAP' },
      { type: 'skill', skill: 'flash' },
      { type: 'confirm2' },
      { type: 'teleport', x: 0, y: 0 },
    ];
    for (const bad of bads) {
      for (const slot of [0, 1]) assert.doesNotThrow(() => g.game.input(slot, bad));
    }
    for (const slot of [-1, 2, 3, '0', null, undefined, NaN, {}, []]) {
      assert.doesNotThrow(() => g.game.input(slot, { type: 'move', dir: 'up' }));
      assert.doesNotThrow(() => g.game.input(slot, { type: 'confirm' }));
      assert.doesNotThrow(() => g.game.input(slot, { type: 'skill', skill: 'swap' }));
    }
    assert.equal(JSON.stringify(g.snap()), base);
    // 合法 payload 的额外字段被忽略（slot 以服务端参数为准）
    g.advance(MOVE_COOLDOWN_MS + 10);
    g.input(0, { type: 'move', dir: 'up', slot: 1, x: 99, target: 0, locked: true });
    const posAfter = g.snap().pos[0].join(',');
    assert.notEqual(posAfter, '5,0');
  }
  // 锁定后不能移动 / 重复确认；搭档仍可移动
  {
    const lh = makeDeep({ seed: 54 });
    const t = lh.targetIndex();
    lh.moveTo(0, t);
    lh.input(0, { type: 'confirm' });
    assert.deepEqual(lh.snap().locked, [true, false]);
    const posL = lh.snap().pos[0].join(',');
    const evBefore = lh.allEvents.length;
    lh.input(0, { type: 'move', dir: 'up' });
    lh.input(0, { type: 'move', dir: 'down' });
    lh.input(0, { type: 'confirm' });
    assert.equal(lh.snap().pos[0].join(','), posL);
    assert.equal(lh.allEvents.length, evBefore, 'locked player emits nothing extra');
    lh.moveTo(1, t);
    lh.input(1, { type: 'confirm' });
    assert.ok(lh.snap().lit.includes(t));
  }
});

test('S2 deep 技能与能量：定格暂停倒计时、换位重置冷却；叠加/同格/锁定/能量不足被拒；能量上限 5', () => {
  // 定格
  {
    const h = makeDeep({ seed: 61 });
    assert.equal(h.snap().energy, 1);
    const ev = h.skill(0, 'freeze');
    assert.equal(ev.length, 1);
    assert.equal(ev[0].type, 'skill');
    assert.equal(ev[0].skill, 'freeze');
    assert.equal(ev[0].by, 0);
    assert.equal(ev[0].energy, 0);
    assert.equal(ev[0].freezeMs, 5000);
    assert.equal(h.snap().energy, 0);
    assert.equal(h.snap().freezeRemainingMs, 5000);
    assert.equal(h.skill(1, 'freeze').length, 0, 'already frozen / no energy');
    h.advance(2000);
    assert.equal(h.snap().remainingMs, 200000, 'timer paused while frozen');
    assert.equal(h.snap().elapsedMs, 0);
    assert.ok(h.snap().freezeRemainingMs <= 3000 && h.snap().freezeRemainingMs >= 2900);
    // 定格期间仍可移动
    h.moveTo(0, h.targetIndex());
    assert.equal(h.snap().remainingMs, 200000, 'still paused during moves');
    h.advance(3100);
    assert.equal(h.snap().freezeRemainingMs, 0);
    assert.ok(h.snap().elapsedMs > 0);
    const e1 = h.snap().elapsedMs;
    h.advance(1000);
    assert.ok(h.snap().elapsedMs >= e1 + 999);
    assert.ok(h.snap().remainingMs < 200000);
    assert.equal(h.skill(1, 'swap').length, 0, 'no energy left');
  }
  // 换位 / 同格 / 锁定 / 冷却重置
  {
    const h = makeDeep({ seed: 62 });
    const t = h.targetIndex();
    h.moveTo(0, t);
    h.moveTo(1, t);
    h.input(0, { type: 'confirm' });
    h.input(1, { type: 'confirm' });
    assert.equal(h.snap().energy, 3);
    const s = h.snap();
    const specialAll = [s.special.wild, ...s.special.warps, ...s.special.seals];
    const safe = [];
    for (let i = 0; i < 36 && safe.length < 2; i += 1) {
      if (specialAll.includes(i)) continue;
      if (!h.pathTo(0, i) || !h.pathTo(1, i)) continue;
      safe.push(i);
    }
    assert.equal(safe.length, 2, 'need two mutually reachable safe tiles');
    h.moveTo(0, safe[0]);
    h.moveTo(1, safe[1]);
    assert.notDeepEqual(h.snap().pos[0], h.snap().pos[1]);
    const p0 = h.snap().pos[0].slice();
    const p1 = h.snap().pos[1].slice();
    const ev = h.skill(1, 'swap');
    assert.equal(ev.length, 1);
    assert.equal(ev[0].skill, 'swap');
    assert.equal(ev[0].by, 1);
    assert.equal(ev[0].energy, 2);
    assert.deepEqual(h.snap().pos[0], p1);
    assert.deepEqual(h.snap().pos[1], p0);
    assert.equal(h.snap().energy, 2);
    // 换位后冷却重置：不 advance 也能立刻走一格
    let moved = false;
    for (const dir of ['up', 'down', 'left', 'right']) {
      const b4 = h.snap().pos[0].join(',');
      h.input(0, { type: 'move', dir });
      if (h.snap().pos[0].join(',') !== b4) {
        moved = true;
        break;
      }
    }
    assert.equal(moved, true, 'swap resets cooldown');
    // 同格换位被拒
    const s2 = h.snap();
    let common = -1;
    for (let i = 0; i < 36; i += 1) {
      if ([s2.special.wild, ...s2.special.warps, ...s2.special.seals].includes(i)) continue;
      if (!h.pathTo(0, i) || !h.pathTo(1, i)) continue;
      common = i;
      break;
    }
    assert.ok(common >= 0, 'need a mutually reachable common tile');
    h.moveTo(0, common);
    h.moveTo(1, common);
    assert.deepEqual(h.snap().pos[0], h.snap().pos[1]);
    const eBefore = h.snap().energy;
    assert.equal(h.skill(0, 'swap').length, 0, 'same tile: swap rejected');
    assert.equal(h.snap().energy, eBefore);
    // 锁定时不能换位
    h.input(0, { type: 'confirm' });
    assert.equal(h.snap().locked[0], true);
    const e2 = h.snap().energy;
    assert.equal(h.skill(1, 'swap').length, 0, 'locked player: swap rejected');
    assert.equal(h.snap().energy, e2);
  }
  // 能量上限 5
  {
    const h = makeDeep({ seed: 63 });
    for (let r = 0; r < 4; r += 1) {
      const t = h.targetIndex();
      h.moveTo(0, t);
      h.moveTo(1, t);
      h.input(0, { type: 'confirm' });
      h.input(1, { type: 'confirm' });
    }
    assert.equal(h.snap().energy, 5, 'energy capped at 5');
  }
});

test('S2 deep 赛制与结算：标准 7 回合 / 长局 8 回合通关；超时与剩不足 5 秒失误；stats/notes；可复现', () => {
  // 标准 7 回合
  {
    const h = makeDeep({ seed: 71, length: 'standard' });
    const targets = [];
    for (let r = 1; r <= 7; r += 1) {
      const t = h.targetIndex();
      targets.push(t);
      const s = h.snap();
      assert.equal(s.round, r);
      assert.ok(![s.special.wild, ...s.special.warps, ...s.special.seals].includes(t), 'target never special');
      h.moveTo(0, t);
      h.moveTo(1, t);
      h.input(0, { type: 'confirm' });
      const before = h.allEvents.length;
      h.input(1, { type: 'confirm' });
      const clear = h.allEvents.slice(before).find((e) => e.type === 'round-clear');
      assert.ok(clear, `round ${r} should clear`);
      assert.equal(clear.round, r);
      assert.equal(clear.tile, t);
      assert.equal(clear.cleared, r);
      assert.equal(clear.sync, true);
      assert.equal(clear.wild, false);
      if (r < 7) assert.equal(clear.nextRound, r + 1);
      else assert.equal(clear.nextRound, null);
    }
    assert.equal(new Set(targets).size, 7, 'seven distinct targets');
    const res = h.result();
    assert.ok(res);
    assert.strictEqual(res.winner, null);
    assert.equal(res.reason, 'cleared');
    const st = res.stats;
    assert.equal(st.coop, true);
    assert.equal(st.failed, undefined);
    assert.equal(st.title, '灯阵全亮');
    assert.equal(st.summary, '7 / 7 回合全亮');
    assert.equal(st.mode, 'deep');
    assert.equal(st.modeKey, 'standard');
    assert.equal(st.modeName, '标准回声');
    assert.equal(st.grid, 6);
    assert.equal(st.rounds, 7);
    assert.equal(st.cleared, 7);
    assert.equal(st.errors, 0);
    assert.equal(st.energyLeft, 5, 'energy capped at 5');
    assert.equal(st.syncBonuses, 7);
    assert.equal(st.wildUses, 0);
    assert.equal(st.swapUses, 0);
    assert.equal(st.freezeUses, 0);
    assert.ok(Array.isArray(st.notes));
    assert.ok(st.notes.some((n) => n.startsWith('模式 标准回声')));
    assert.ok(st.notes.some((n) => /回响能量/.test(n)));
    assert.ok(st.notes.some((n) => /星辉万能位/.test(n)));
    assert.ok(st.notes.some((n) => /技能 换位×0 · 定格×0 · 同步共鸣×7/.test(n)));
    assert.ok(st.elapsedMs < 200000);
    assert.ok(st.remainingMs > 0);
    const clears = h.allEvents.filter((e) => e.type === 'round-clear');
    assert.equal(clears.length, 7);
    const swaps = h.allEvents.filter((e) => e.type === 'role-swap');
    assert.equal(swaps.length, 1);
    assert.equal(swaps[0].round, 5);
    assert.deepEqual(swaps[0].roles, ['pattern', 'color']);
    assert.equal(h.allEvents.filter((e) => e.type === 'cleared').length, 1);
    // 公共事件/快照无私密线索与目标
    for (const e of h.allEvents) {
      const js = JSON.stringify(e);
      assert.ok(!/"clue"|"target"|"answer"/.test(js), 'event leaks secret keys: ' + js);
      for (const col of DEEP_COLORS) assert.ok(!js.includes(col.name), `event leaks color label ${col.name}`);
      for (const pat of DEEP_PATTERNS) assert.ok(!js.includes(pat.name), `event leaks pattern label ${pat.name}`);
    }
    const pj = JSON.stringify(h.snap());
    assert.ok(!/"clue"|"target"|"answer"/.test(pj));
    // 结束后输入无效
    const before = JSON.stringify(h.result());
    h.input(0, { type: 'confirm' });
    h.input(1, { type: 'skill', skill: 'freeze' });
    assert.equal(JSON.stringify(h.result()), before);
  }
  // 长局 8 回合
  {
    const h = makeDeep({ seed: 72, length: 'long' });
    for (let r = 1; r <= 8; r += 1) {
      const t = h.targetIndex();
      h.moveTo(0, t);
      h.moveTo(1, t);
      h.input(0, { type: 'confirm' });
      h.input(1, { type: 'confirm' });
    }
    const res = h.result();
    assert.ok(res);
    assert.equal(res.reason, 'cleared');
    assert.equal(res.stats.summary, '8 / 8 回合全亮');
    assert.equal(res.stats.rounds, 8);
    assert.equal(res.stats.modeKey, 'long');
    assert.equal(res.stats.cleared, 8);
    assert.equal(h.snap().phase, 'over');
    assert.equal(h.allEvents.filter((e) => e.type === 'role-swap').length, 1);
  }
  // 超时失败（200 秒耗尽）
  {
    const h = makeDeep({ seed: 73 });
    h.advance(200000 + 100);
    const res = h.result();
    assert.ok(res);
    assert.strictEqual(res.winner, null);
    assert.equal(res.reason, 'timeout');
    assert.equal(res.stats.failed, true);
    assert.equal(res.stats.title, '灯阵熄灭');
    assert.equal(res.stats.summary, '点亮 0 / 7 回合');
    assert.equal(res.stats.mode, 'deep');
    assert.equal(res.stats.errors, 0);
    assert.equal(h.allEvents.filter((e) => e.type === 'timeout').length, 1);
    assert.equal(h.snap().phase, 'over');
    const before = JSON.stringify(h.result());
    h.advance(500);
    h.input(0, { type: 'confirm' });
    assert.equal(JSON.stringify(h.result()), before);
  }
  // 剩余不足 5 秒时失误 → 立即超时失败
  {
    const h = makeDeep({ seed: 74 });
    h.advance(194000);
    assert.ok(h.snap().remainingMs <= 6000 && h.snap().remainingMs > 1000);
    const r = h.wrongRound();
    assert.ok(r.events.some((e) => e.type === 'round-fail'));
    const res = h.result();
    assert.ok(res, 'should finish timeout immediately');
    assert.equal(res.reason, 'timeout');
    assert.equal(res.stats.failed, true);
    assert.equal(res.stats.errors, 1);
    assert.equal(res.stats.summary, '点亮 0 / 7 回合');
    assert.equal(h.snap().remainingMs, 0);
  }
  // 可复现 & 快照体积/隐私
  {
    const a = makeDeep({ seed: 91 });
    const b = makeDeep({ seed: 91 });
    const c2 = makeDeep({ seed: 92 });
    assert.deepEqual(a.snap(), b.snap());
    assert.equal(a.targetIndex(), b.targetIndex());
    assert.notDeepEqual(a.snap().tiles, c2.snap().tiles);
    const j = JSON.stringify(a.snap());
    assert.ok(j.length < 4096, 'deep snapshot too big: ' + j.length);
    for (const k of ['clue', 'target', 'answer', 'you']) assert.ok(!(k in a.snap()));
    // 私有快照 = 公共快照 + you + clue
    const p = a.priv(0);
    const { you, clue, ...rest } = p;
    assert.equal(you, 0);
    assert.ok(clue && clue.kind === 'color');
    assert.deepEqual(rest, a.snap());
  }
});

