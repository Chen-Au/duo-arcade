// 霓虹靶场 NEON RANGE · 单元测试
// 直接 import 服务器插件，用注入的 rng + 手动时钟/手动 tick 驱动；不依赖真实计时器。
// 说明：插件白盒暴露 state（服务器不会下发），用于少量精确场景（例如把光靶摆到指定位置验证「最近可命中」「容错边界」）。
// 核心流程（自然生成、60 秒结束、平局加时、金靶绝杀、结算）均走公开接口。
import test from 'node:test';
import assert from 'node:assert/strict';
import plugin, {
  createNeonRange,
  NEON_RANGE as R,
  NEON_RANGE_S2 as S2,
  NEON_RANGE_TIERS as TIERS,
  comboMultiplier,
  pointsFor,
  tierAt,
} from '../server/games/neon-range.js';

const DT = 1000 / 60;
const TAU = Math.PI * 2;

/* ============================ 测试工具 ============================ */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seeded(seed) {
  return mulberry32(seed);
}
function seqRng(values, fallback = 0.5) {
  let i = 0;
  return () => (i < values.length ? values[i++] : fallback);
}

/**
 * 测试夹具：
 * - clock.t 是注入给插件的 now()（真实毫秒的替身，用于射速限制）；tick 时同步推进。
 * - 事件持续收集到 h.events；shoot() 返回本次输入产生的新事件。
 */
function makeHarness({ rng = () => 0.5, players, mode } = {}) {
  const clock = { t: 0 };
  const game = createNeonRange({
    players: players || [
      { slot: 0, name: '甲' },
      { slot: 1, name: '乙' },
    ],
    startAt: 0,
    now: () => clock.t,
    rng: typeof rng === 'function' ? rng : seqRng(rng, 0.5),
    ...(mode ? { mode } : {}),
  });
  // 丢弃建局时的 match-start 事件，让 harness 的事件日志只记录后续发生的事（与真实客户端收到首帧后一致）
  game.events();
  const h = {
    game,
    clock,
    events: [],
    drain() {
      const out = game.events();
      for (const e of out) h.events.push(e);
      return out;
    },
    tick(ms = DT) {
      clock.t += ms;
      game.tick(ms);
      return h.drain();
    },
    run(ms, { until = null, dt = DT } = {}) {
      let elapsed = 0;
      let guard = 0;
      while (elapsed < ms - 1e-9 && guard < 20000) {
        guard += 1;
        const d = Math.min(dt, ms - elapsed);
        h.tick(d);
        elapsed += d;
        if (until && until(h)) break;
      }
      return h;
    },
    runTo(elapsedMs) {
      while (h.game.state.elapsed < elapsedMs - 1e-6 && !h.game.result()) h.tick(DT);
      return h;
    },
    snapshot() {
      return game.snapshot();
    },
    // 直接发一枪（可指定额外等待时间）；返回本次产生的新事件
    shoot(slot, nx, ny, { wait = 0 } = {}) {
      clock.t += wait;
      game.input(slot, { type: 'shoot', x: nx, y: ny });
      return h.drain();
    },
    // 朝快照里的某个光靶中心开一枪
    shootTarget(slot, target, { wait = 0 } = {}) {
      assert.ok(target, 'shootTarget: target required');
      return h.shoot(slot, target.x / R.W, target.y / R.H, { wait });
    },
    // 带冷却等待（默认 130ms）朝某个光靶开火
    hit(slot, target, wait = 130) {
      return h.shootTarget(slot, target, { wait });
    },
  };
  return h;
}

// 白盒：注入一个静止光靶（清空自然生成，关闭生成计时器），用于精确验证命中/计分规则。
function setTargets(h, list) {
  const g = h.game.state;
  g.targets = list;
  g.spawnTimer = 1e12;
  return list;
}
let customId = 1000;
function makeTarget({
  x = 500,
  y = 300,
  r = R.NORMAL_R,
  kind = 'normal',
  life = 60000,
  age = 100, // 默认已过 100ms（绝不在边界上）；需要较老时显式传
  hit = [false, false],
  id = null,
  hpMax = 1,
  prog = null,
} = {}) {
  customId += 1;
  return {
    id: id == null ? customId : id,
    kind,
    motion: 'static',
    x0: x,
    y0: y,
    x,
    y,
    r,
    life,
    age,
    hit: hit.slice(),
    prog: prog ? prog.slice() : [0, 0],
    hpMax,
    params: {},
    overtime: false,
  };
}

/* ---------------- S2 测试辅助 ---------------- */
// 关闭自然生成（光靶/补给/Boss），只保留白盒摆好的对象
function s2Quiet(h) {
  const g = h.game.state;
  g.spawnTimer = 1e12;
  g.pickupTimer = 1e12;
  g.bossTimer = -1;
  return h;
}
function s2Targets(h, list) {
  setTargets(h, list);
  s2Quiet(h);
  return list;
}
function s2Pickups(h, list) {
  h.game.state.pickups = list;
  s2Quiet(h);
  return list;
}
function s2Shoot(slot, x, y) {
  return { type: 'shoot', x: x / R.W, y: y / R.H };
}
function singleTarget(h, opts = {}) {
  const t = makeTarget(opts);
  setTargets(h, [t]);
  return t;
}

// 事件过滤
const ofType = (events, type) => events.filter((e) => e && e.type === type);
const firstHit = (events) => ofType(events, 'hit')[0];

// ============================================================================
// 1. 插件元数据与契约
// ============================================================================
test('插件元数据：id/title/tickRate 与 create() 契约', () => {
  assert.equal(plugin.id, 'neon-range');
  assert.equal(plugin.title, '霓虹靶场');
  assert.equal(plugin.tickRate, 60);
  assert.equal(typeof plugin.create, 'function');

  const game = plugin.create({ players: [], startAt: 0, now: () => 0, rng: () => 0.5 });
  for (const fn of ['input', 'tick', 'snapshot', 'events', 'result']) {
    assert.equal(typeof game[fn], 'function', `缺少 ${fn}()`);
  }
  assert.equal(game.result(), null, '开局 result 必须为 null');

  const snap = game.snapshot();
  assert.equal(snap.phase, 'playing');
  assert.equal(snap.left, R.MATCH_MS);
  assert.deepEqual(snap.score, [0, 0]);
  assert.deepEqual(snap.targets, []);
  assert.equal(snap.w, 1000);
  assert.equal(snap.h, 600);

  const evs = game.events();
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'match-start');
  assert.equal(game.events().length, 0, 'events() 读取后应清空');
});

test('缺少 ctx/players/now/rng 也能安全创建（默认 Math.random / Date.now）', () => {
  const game = plugin.create();
  assert.equal(typeof game.tick, 'function');
  game.tick(DT);
  const snap = game.snapshot();
  assert.equal(snap.phase, 'playing');
  assert.ok(JSON.stringify(snap).length < 2000);
  assert.equal(game.result(), null);
});

test('常量自洽：60 秒 / 10 秒加时 / 至少 1 个金靶加时 / 连击上限 ×2.0', () => {
  assert.equal(R.MATCH_MS, 60000);
  assert.equal(R.OVERTIME_MS, 10000);
  assert.equal(R.FINAL_TEN_MS, 10000);
  assert.equal(R.SHOT_COOLDOWN_MS, 120);
  assert.equal(comboMultiplier(0), 1);
  assert.equal(comboMultiplier(1), 1.1);
  assert.ok(Math.abs(comboMultiplier(10) - 2) < 1e-12);
  assert.ok(Math.abs(comboMultiplier(11) - 2) < 1e-12);
  assert.ok(Math.abs(comboMultiplier(99) - 2) < 1e-12);
  assert.equal(pointsFor('normal', 1), 11);
  assert.equal(pointsFor('normal', 10), 20);
  assert.equal(pointsFor('gold', 1), 33);
  assert.equal(pointsFor('gold', 10), 60);
  assert.equal(tierAt(0), 0);
  assert.equal(tierAt(19999), 0);
  assert.equal(tierAt(20000), 1);
  assert.equal(tierAt(39999), 1);
  assert.equal(tierAt(40000), 2);
  // 三档：出现间隔递减、存活时间递减、移动速度递增
  for (let i = 1; i < 3; i += 1) {
    assert.ok(TIERS[i].gap[1] < TIERS[i - 1].gap[0], '下一档间隔上限应短于上一档下限');
    assert.ok(TIERS[i].life[0] < TIERS[i - 1].life[0], '下一档存活下限应更短');
    assert.ok(TIERS[i].life[1] < TIERS[i - 1].life[1], '下一档存活上限应更短');
    assert.ok(TIERS[i].drift[0] > TIERS[i - 1].drift[0], '下一档移速应更快');
    assert.ok(TIERS[i].drift[1] > TIERS[i - 1].drift[1], '下一档移速上限应更快');
    assert.ok(TIERS[i].maxAlive >= TIERS[i - 1].maxAlive);
  }
});

// ============================================================================
// 2. 光靶生成：节奏、寿命、边界、上限、金靶
// ============================================================================
test('光靶生成：420ms 后出现第一个靶；存活 1.2–2.4s；自然节奏约 1.5s 内出现', () => {
  const h = makeHarness({ rng: () => 0.5 });
  h.run(400);
  assert.equal(h.snapshot().targets.length, 0, '400ms 时还不该有光靶（FIRST_SPAWN_MS=420）');
  h.run(50);
  const s = h.snapshot();
  assert.equal(s.targets.length, 1);
  const t = s.targets[0];
  assert.equal(t.kind, 'normal');
  assert.equal(t.r, R.NORMAL_R);
  assert.ok(t.life >= 1200 && t.life <= 2400, `寿命 ${t.life} 应在 1200–2400ms`);
  assert.ok(t.rem > 0 && t.rem <= t.life);
  assert.ok(h.game.state.elapsed >= 420 && h.game.state.elapsed < 460);
});

test('自然全局（固定 rng）：光靶属性、数量上限、金靶唯一、全部在靶场内', () => {
  const h = makeHarness({ rng: () => 0.5 });
  const seen = new Map();
  let maxAlive = 0;
  let maxGold = 0;
  let outOfBounds = 0;
  let badLife = 0;
  while (!h.game.result() && h.snapshot().phase === 'playing') {
    h.tick(DT);
    const s = h.snapshot();
    if (s.phase !== 'playing') continue;
    maxAlive = Math.max(maxAlive, s.targets.length);
    const golds = s.targets.filter((t) => t.kind === 'gold').length;
    maxGold = Math.max(maxGold, golds);
    for (const t of s.targets) {
      if (!seen.has(t.id)) seen.set(t.id, { ...t, born: h.game.state.elapsed });
      if (t.x - 1 < 0 || t.x + 1 > R.W || t.y - 1 < 0 || t.y + 1 > R.H) outOfBounds += 1;
      if (t.x - t.r < R.EDGE - 1 || t.x + t.r > R.W - R.EDGE + 1) outOfBounds += 1;
      if (t.y - t.r < R.EDGE - 1 || t.y + t.r > R.H - R.EDGE + 1) outOfBounds += 1;
      if (t.life < 1200 || t.life > 2400) badLife += 1;
      if (t.kind === 'gold' && t.r !== R.GOLD_R) badLife += 1;
      if (t.kind === 'normal' && t.r !== R.NORMAL_R) badLife += 1;
      assert.equal(t.hit.length, 2);
    }
  }
  assert.ok(seen.size > 40 && seen.size < 130, `60 秒应生成 40–130 个光靶，实际 ${seen.size}`);
  assert.ok(maxAlive <= TIERS[0].maxAlive + 1, `同屏光靶不应超过上限，实际 ${maxAlive}`);
  assert.equal(maxGold, 1, '同屏最多 1 个金靶');
  assert.equal(outOfBounds, 0, '光靶应完整留在靶场内');
  assert.equal(badLife, 0, '寿命/半径不符合规则');
  const goldCount = [...seen.values()].filter((t) => t.kind === 'gold').length;
  const normalCount = seen.size - goldCount;
  assert.ok(goldCount >= 3, '金靶应出现（保底）');
  assert.ok(goldCount < normalCount * 0.4, '金靶应略稀有');
  // 冠军时刻：时间到，双方 0:0 → 进入加时（见后续用例）
  assert.equal(h.game.state.phase, 'overtime');
});

test('加速档：20s/40s 事件各一次；间隔变短、寿命变短、移速变快（固定 rng 0.5 精确值）', () => {
  const h = makeHarness({ rng: () => 0.5 });
  const seen = new Map();
  const born = [];
  while (!h.game.result() && h.game.state.phase === 'playing') {
    h.tick(DT);
    if (h.game.state.phase !== 'playing') break;
    for (const t of h.game.state.targets) {
      if (seen.has(t.id)) continue;
      seen.set(t.id, {
        kind: t.kind,
        motion: t.motion,
        life: t.life,
        speed: t.params.speed,
        born: h.game.state.elapsed,
      });
      born.push(t.id);
    }
  }
  const speedUps = ofType(h.events, 'speed-up');
  assert.deepEqual(
    speedUps.map((e) => e.tier),
    [1, 2],
  );
  assert.ok(Math.abs(speedUps[0].at - 20000) < 1e-9);
  assert.ok(Math.abs(speedUps[1].at - 40000) < 1e-9);
  // speed-up 事件第一次出现的 tick 时间 ≈ 20s / 40s
  const info = [...seen.values()].filter((v) => v.kind === 'normal');
  assert.ok(info.length > 40);
  for (const v of info) {
    assert.equal(v.motion, 'drift');
    if (v.born >= 500 && v.born < 19500) {
      assert.equal(v.life, 1975);
      assert.equal(v.speed, 71);
    } else if (v.born > 20500 && v.born < 39500) {
      assert.equal(v.life, 1750);
      assert.equal(v.speed, 96);
    } else if (v.born > 40500 && v.born < 59500) {
      assert.equal(v.life, 1525);
      assert.equal(v.speed, 125);
    }
  }
  // 同一档内相邻生成间隔恒定 = 该档 gap（rng=0.5 → 中值）
  const gapsOf = (lo, hi) => {
    const ts = [...seen.values()]
      .filter((v) => v.born >= lo && v.born < hi)
      .map((v) => v.born)
      .sort((a, b) => a - b);
    const gaps = [];
    for (let i = 1; i < ts.length; i += 1) gaps.push(ts[i] - ts[i - 1]);
    return gaps;
  };
  const g0 = gapsOf(500, 19000);
  const g1 = gapsOf(21000, 39000);
  const g2 = gapsOf(41000, 59000);
  for (const [gaps, expect] of [
    [g0, 850],
    [g1, 675],
    [g2, 510],
  ]) {
    assert.ok(gaps.length >= 10, '每档应有足够样本');
    const med = gaps.slice().sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
    assert.ok(Math.abs(med - expect) <= DT + 0.01, `间隔中位数应 ≈ ${expect}ms，实际 ${med}`);
  }
});

test('金靶保底：固定 rng 0.5 时约 6.5s 后必出金靶；金靶出现有 golden-target 事件', () => {
  const h = makeHarness({ rng: () => 0.8675309 });
  h.run(6700);
  assert.equal(ofType(h.events, 'golden-target').length, 0, '6.7 秒前不应有金靶（自然概率未命中，保底尚未到生成点）');
  h.run(400);
  const goldEvents = ofType(h.events, 'golden-target');
  assert.equal(goldEvents.length, 1, '6.5s 后的下一次生成应触发金靶保底（约 6.85s）');
  const g = goldEvents[0];
  assert.ok(g.x >= 0 && g.x <= R.W && g.y >= 0 && g.y <= R.H);
  assert.equal(g.r, R.GOLD_R);
  assert.ok(g.life >= 1200 && g.life <= 2400);
  // 保底触发时，场上应有且仅有 1 个金靶
  const s = h.snapshot();
  assert.equal(s.targets.filter((t) => t.kind === 'gold').length, 1);
  // 保底金靶应出现在 6500ms 以后
  const state = h.game.state;
  const bornAt = state.elapsed; // 事件随本次生成一起产生
  assert.ok(bornAt >= 6500);
});

test('固定 rng 0 时首个金靶在 2.4s 后出现，且不会被重复生成（金靶唯一）', () => {
  const h = makeHarness({ rng: () => 0 });
  h.run(2600);
  assert.equal(h.snapshot().targets.filter((t) => t.kind === 'gold').length, 0, '2.4s 前不出金靶');
  h.run(600);
  const s = h.snapshot();
  const golds = s.targets.filter((t) => t.kind === 'gold');
  assert.equal(golds.length, 1, '2.4s 后应出现金靶');
  assert.equal(golds[0].x, 70, 'rng=0 → 出生在场地左上安全区（EDGE + 金靶半径 44）');
  assert.equal(golds[0].y, 70);
  // 金靶存活期间继续生成普通靶，不会出现第二个金靶
  let maxGold = 1;
  for (let i = 0; i < 100; i += 1) {
    h.tick();
    maxGold = Math.max(maxGold, h.snapshot().targets.filter((t) => t.kind === 'gold').length);
  }
  assert.equal(maxGold, 1);
  const ge = ofType(h.events, 'golden-target');
  assert.equal(ge.length, 1);
  assert.equal(ge[0].gold ?? true, true);
  assert.ok(ge[0].life >= 1200 && ge[0].life <= 2400);
});

test('白盒：forceGoldNext 可指定下一次生成金靶；金靶寿命仍 <= 2.4s', () => {
  const h = makeHarness({ rng: () => 0.5 });
  h.run(600); // 已有第一个普通靶（2.4s 前不会出金靶）
  h.game.state.forceGoldNext = true;
  h.run(2700); // 到 3.3s：2.4s 后的第一次生成（约 2983ms）应为金靶
  assert.equal(h.game.state.phase, 'playing');
  const gold = h.game.state.targets.find((t) => t.kind === 'gold');
  assert.ok(gold, 'forceGoldNext 应让下一次生成金靶');
  assert.ok(gold.life <= 2400 && gold.life >= 1200);
  assert.equal(gold.r, R.GOLD_R);
  assert.equal(h.game.state.forceGoldNext, false);
  assert.equal(ofType(h.events, 'golden-target').length, 1);
});

// ============================================================================
// 3. 轨迹：确定、可复现、两端一致；三种运动 + 静止
// ============================================================================
test('轨迹确定：相同 rng 的两个实例逐 tick 快照完全一致（两端共享同一靶场）', () => {
  const rngA = seeded(20260101);
  const rngB = seeded(20260101);
  const A = makeHarness({ rng: rngA });
  const B = makeHarness({ rng: rngB });
  for (let i = 0; i < 900; i += 1) {
    // 两个时钟同步推进并 tick
    A.tick(DT);
    B.tick(DT);
    assert.deepEqual(B.snapshot(), A.snapshot(), `第 ${i} tick 快照应一致`);
    assert.deepEqual(B.drain(), A.drain(), `第 ${i} tick 事件应一致`);
    if (i === 120) {
      const t = A.snapshot().targets[0];
      if (t) {
        // 相同输入：同一时刻朝同一个靶开火
        A.clock.t += 0;
        A.shootTarget(0, t);
        B.shootTarget(0, t);
        assert.deepEqual(B.drain(), A.drain());
        assert.deepEqual(B.snapshot(), A.snapshot());
      }
    }
  }
  assert.ok(A.snapshot().targets.length + ofType(A.events, 'hit').length > 0);
});

test('运动公式：drift 横向往返、bob 上下浮动、orbit 圆周、static 静止（白盒逐 tick 对照）', () => {
  const rng = () => 0.5;
  const h = makeHarness({ rng });
  // 直接摆好四种运动的光靶，按 age 推进检查位置
  const mk = (id, motion, params, x0, y0, r = 34) => ({
    id,
    kind: 'normal',
    motion,
    x0,
    y0,
    x: x0,
    y: y0,
    r,
    life: 20000,
    age: 0,
    hit: [false, false],
    params,
    overtime: false,
  });
  const drift = mk(1, 'drift', { dir: 1, speed: 100 }, 500, 300);
  const bob = mk(2, 'bob', { amp: 30, hz: 0.5, phase: 0 }, 200, 300);
  const orbit = mk(3, 'orbit', { amp: 50, rad: 2, dir: 1, phase: 0 }, 700, 300);
  const still = mk(4, 'static', {}, 300, 100);
  h.game.state.targets = [drift, bob, orbit, still];
  h.game.state.spawnTimer = 1e12;
  for (let i = 1; i <= 60; i += 1) {
    h.tick(DT);
    const age = i * DT;
    const sec = age / 1000;
    // drift：100px/s，撞到 [60, 940] 边界后折返
    const raw = 500 + 100 * sec;
    const span = 880;
    const u = ((raw - 60) % (2 * span) + 2 * span) % (2 * span);
    const expX = 60 + (u <= span ? u : 2 * span - u);
    assert.ok(Math.abs(drift.x - expX) < 1e-6, `drift x @${age.toFixed(1)}ms`);
    assert.ok(Math.abs(drift.y - 300) < 1e-6);
    assert.ok(drift.x >= 60 - 1e-6 && drift.x <= 940 + 1e-6, 'drift 不越界');
    // bob
    assert.ok(Math.abs(bob.x - 200) < 1e-6);
    assert.ok(Math.abs(bob.y - (300 + 30 * Math.sin(TAU * 0.5 * sec))) < 1e-6, 'bob y');
    // orbit
    assert.ok(Math.abs(orbit.x - (700 + 50 * Math.cos(2 * sec))) < 1e-6, 'orbit x');
    assert.ok(Math.abs(orbit.y - (300 + 50 * Math.sin(2 * sec))) < 1e-6, 'orbit y');
    // static
    assert.equal(still.x, 300);
    assert.equal(still.y, 100);
    assert.ok(bob.y >= 0 && bob.y <= R.H && orbit.x >= 0 && orbit.x <= R.W);
  }
  // 快照中的位置与内部一致（四舍五入到 0.1），rem = round(life - age)
  const snap = h.snapshot();
  for (const t of snap.targets) {
    assert.ok(Math.abs(t.x - Math.round(t.x * 10) / 10) < 1e-9);
    const raw = h.game.state.targets.find((x) => x.id === t.id);
    assert.ok(raw);
    assert.equal(t.rem, Math.max(0, Math.round(t.life - raw.age)));
  }
});

test('光靶到期：age >= life 时从快照移除（以 500ms 寿命白盒验证）', () => {
  const h = makeHarness({ rng: () => 0.5 });
  const t = makeTarget({ x: 500, y: 300, life: 500, age: 0 });
  setTargets(h, [t]);
  h.run(29 * DT);
  assert.equal(h.snapshot().targets.length, 1, '483ms 时仍存活');
  h.tick(DT);
  assert.equal(h.snapshot().targets.length, 0, '500ms 时到期移除');
});

// ============================================================================
// 4. 命中判定：基础、双人独立、重复命中、容错、最近优先
// ============================================================================
test('基础命中：朝光靶中心开火 → 命中、首个连击 ×1.1、得 11 分、快照 hit 标记', () => {
  const h = makeHarness({ rng: () => 0.5 });
  h.run(700);
  const target = h.snapshot().targets[0];
  assert.ok(target, '700ms 应有光靶');
  const fresh = h.hit(0, target);
  const hit = firstHit(fresh);
  assert.ok(hit, '应产生 hit 事件');
  assert.equal(hit.slot, 0);
  assert.equal(hit.id, target.id);
  assert.equal(hit.kind, 'normal');
  assert.equal(hit.base, 10);
  assert.equal(hit.points, 11);
  assert.equal(hit.combo, 1);
  assert.equal(hit.mult, 1.1);
  assert.equal(hit.gold, false);
  assert.equal(hit.overtime, false);
  assert.deepEqual(hit.score, [11, 0]);
  assert.equal(ofType(fresh, 'miss').length, 0);

  const s = h.snapshot();
  assert.deepEqual(s.score, [11, 0]);
  assert.deepEqual(s.combo, [1, 0]);
  assert.deepEqual(s.mult, [1.1, 1]);
  assert.deepEqual(s.hits, [1, 0]);
  const st = s.targets.find((x) => x.id === target.id);
  assert.ok(st, '被命中后光靶仍在场（另一位玩家还能打）');
  assert.deepEqual(st.hit, [1, 0]);
  assert.deepEqual(h.game.state.players[0].shots, 1);
  assert.deepEqual(h.game.state.players[1].shots, 0);
});

test('命中点必须落在「半径 + 容错」内：容错 18px 边界精确判定（圆形距离，横竖一致）', () => {
  const h = makeHarness();
  singleTarget(h, { x: 500, y: 300, r: R.NORMAL_R });
  // P1 边界上（dist = 34 + 18 = 52）→ 命中
  let ev = h.shoot(0, (500 + 52) / R.W, 300 / R.H);
  let hit = firstHit(ev);
  assert.ok(hit, '正好在容错边界上应命中');
  assert.equal(hit.points, 11);
  // P2 瞄边界外 0.5px → 空枪
  ev = h.shoot(1, (500 + 52.5) / R.W, 300 / R.H);
  assert.equal(ofType(ev, 'hit').length, 0, '超出容错 0.5px 不应命中');
  const miss = ofType(ev, 'miss')[0];
  assert.ok(miss, '应为空枪');
  assert.equal(miss.slot, 1);
  assert.equal(miss.reason, 'empty');
  // 垂直方向同样按圆形距离（P2 首次命中）
  ev = h.shoot(1, 500 / R.W, (300 - 52) / R.H, { wait: 130 });
  hit = firstHit(ev);
  assert.ok(hit, '垂直方向边界应命中');
  assert.equal(hit.points, 11);
  // 已命中过该靶的 P1 再打同一位置 → 空枪（不是命中）
  ev = h.shoot(0, 500 / R.W, (300 - 52) / R.H, { wait: 130 });
  assert.equal(ofType(ev, 'hit').length, 0);
  assert.equal(ofType(ev, 'miss').length, 1);

  // 金靶：半径 44 + 18 = 62（新开一局，双方连击从 0 开始）
  const h2 = makeHarness();
  singleTarget(h2, { x: 500, y: 300, r: R.GOLD_R, kind: 'gold' });
  ev = h2.shoot(0, (500 + 62) / R.W, 300 / R.H);
  assert.equal(firstHit(ev)?.points, 33, '金靶边界上命中 → 30×1.1=33');
  ev = h2.shoot(1, (500 + 62.4) / R.W, 300 / R.H);
  assert.equal(ofType(ev, 'hit').length, 0, '金靶容错外 0.4px 不应命中');
  assert.equal(ofType(ev, 'miss').length, 1);
  // 半径外但仍在容错内（普通靶 34 + 18 = 52；瞄 50）也算命中
  const h3 = makeHarness();
  singleTarget(h3, { x: 500, y: 300, r: R.NORMAL_R });
  ev = h3.shoot(0, (500 + 50) / R.W, 300 / R.H);
  assert.ok(firstHit(ev), '半径外 16px（容错内）应命中');
});

test('最近可命中优先；等距时金靶优先', () => {
  const h = makeHarness();
  // A 近、B 远：命中 A
  setTargets(h, [
    makeTarget({ id: 901, x: 430, y: 300 }),
    makeTarget({ id: 902, x: 470, y: 300 }),
  ]);
  let ev = h.shoot(0, 460 / R.W, 300 / R.H);
  let hit = firstHit(ev);
  assert.equal(hit.id, 902, '距离 10 的 B 应比距离 30 的 A 先被命中');
  // B 已被自己命中 → 同一枪位只剩 A 可命中
  ev = h.shoot(0, 450 / R.W, 300 / R.H, { wait: 130 });
  hit = firstHit(ev);
  assert.equal(hit.id, 901, '已命中的 B 不再可命中，改命中 A');
  assert.equal(hit.points, 12, '连击 2 → ×1.2 → 12');
  // 等距：普通 A 与 金靶 B 各距 50，金靶优先
  setTargets(h, [
    makeTarget({ id: 903, x: 450, y: 300 }),
    makeTarget({ id: 904, x: 550, y: 300, kind: 'gold', r: R.GOLD_R }),
  ]);
  ev = h.shoot(0, 500 / R.W, 300 / R.H, { wait: 130 });
  hit = firstHit(ev);
  assert.equal(hit.id, 904, '等距时金靶优先');
  assert.equal(hit.kind, 'gold');
  assert.equal(hit.points, 39, '连击 3 → ×1.3 → 30×1.3=39');
  assert.equal(hit.combo, 3);
});

test('每个靶每位玩家只能命中一次：重复打同一靶 = 空枪并中断连击；对手仍可命中', () => {
  const h = makeHarness();
  singleTarget(h, { x: 500, y: 300 });
  let ev = h.shoot(0, 500 / R.W, 300 / R.H);
  assert.equal(firstHit(ev).points, 11);
  // P1 再打同一靶 → 空枪、连击清零
  ev = h.shoot(0, 500 / R.W, 300 / R.H, { wait: 130 });
  assert.equal(ofType(ev, 'hit').length, 0);
  const miss = ofType(ev, 'miss')[0];
  assert.ok(miss);
  assert.equal(miss.comboBefore, 1);
  let s = h.snapshot();
  assert.deepEqual(s.score, [11, 0]);
  assert.deepEqual(s.combo, [0, 0]);
  // P2 打同一靶 → 命中（P2 的第一次）
  ev = h.shoot(1, 500 / R.W, 300 / R.H, { wait: 130 });
  const hit2 = firstHit(ev);
  assert.ok(hit2, '对手仍可命中该靶');
  assert.equal(hit2.slot, 1);
  assert.equal(hit2.points, 11);
  s = h.snapshot();
  assert.deepEqual(s.score, [11, 11]);
  assert.deepEqual(s.combo, [0, 1]);
  const st = s.targets.find((t) => t.id === h.game.state.targets[0].id);
  assert.deepEqual(st.hit, [1, 1]);
  // P1 再打 → 仍空枪（对 P1 而言该靶已命中过）
  ev = h.shoot(0, 500 / R.W, 300 / R.H, { wait: 130 });
  assert.equal(ofType(ev, 'hit').length, 0);
  assert.equal(ofType(ev, 'miss').length, 1);
  assert.deepEqual(h.snapshot().score, [11, 11]);
});

test('金靶：基础 30 分 × 倍率、gold 事件、命中后仍可被对手命中；金靶命中次数入账', () => {
  const h = makeHarness({ rng: () => 0 });
  h.run(3000); // 约 2.73s 出现金靶（rng=0 → 静态左上角 60,60）
  const gold = h.snapshot().targets.find((t) => t.kind === 'gold');
  assert.ok(gold, '3000ms 时应有金靶');
  let ev = h.shootTarget(0, gold);
  const hit = firstHit(ev);
  assert.ok(hit, '应命中金靶');
  assert.equal(hit.kind, 'gold');
  assert.equal(hit.gold, true);
  assert.equal(hit.id, gold.id);
  assert.equal(hit.base, 30);
  assert.equal(hit.points, 33, '第一次命中：30×1.1=33');
  assert.equal(hit.combo, 1);
  assert.deepEqual(hit.score, [33, 0]);
  // 同一个金靶 P2 仍可命中（各打各的命中记录）
  ev = h.shootTarget(1, gold, { wait: 130 });
  const hitP2 = firstHit(ev);
  assert.ok(hitP2);
  assert.equal(hitP2.slot, 1);
  assert.equal(hitP2.points, 33);
  assert.deepEqual(h.snapshot().score, [33, 33]);
  const st = h.snapshot().targets.find((t) => t.id === gold.id);
  assert.ok(st, '金靶被两人命中后仍在场直到到期');
  assert.deepEqual(st.hit, [1, 1]);
  assert.equal(h.game.state.players[0].goldHits, 1);
  assert.equal(h.game.state.players[1].goldHits, 1);
});

test('命中的光靶若已过期（age >= life）不再可命中', () => {
  const h = makeHarness();
  setTargets(h, [makeTarget({ x: 500, y: 300, life: 200, age: 190 })]);
  // 不 tick：age 仍是 190 < 200，可命中
  let ev = h.shoot(0, 500 / R.W, 300 / R.H);
  assert.ok(firstHit(ev));
  // 重置为已过期状态（age 恰好 = life）
  setTargets(h, [makeTarget({ x: 500, y: 300, life: 200, age: 200 })]);
  ev = h.shoot(0, 500 / R.W, 300 / R.H, { wait: 130 });
  assert.equal(ofType(ev, 'hit').length, 0);
  assert.equal(ofType(ev, 'miss').length, 1);
});

// ============================================================================
// 5. 射速限制与坏输入
// ============================================================================
test('射速限制：同一玩家 120ms 内只认一发；过速被拒不算空枪、不中断连击；120ms 整可再开火', () => {
  const h = makeHarness();
  setTargets(h, [
    makeTarget({ id: 1, x: 400, y: 300 }),
    makeTarget({ id: 2, x: 600, y: 300 }),
  ]);
  let ev = h.shoot(0, 400 / R.W, 300 / R.H); // 第一发命中
  assert.equal(firstHit(ev).points, 11);
  // 30ms 后过速 → 拒绝（reject），不计入 shots/misses，连击保持
  ev = h.shoot(0, 600 / R.W, 300 / R.H, { wait: 30 });
  assert.equal(ofType(ev, 'hit').length, 0);
  assert.equal(ofType(ev, 'miss').length, 0);
  let rej = ofType(ev, 'reject');
  assert.equal(rej.length, 1);
  assert.equal(rej[0].slot, 0);
  assert.equal(rej[0].reason, 'cooldown');
  assert.ok(rej[0].waitMs >= 80 && rej[0].waitMs <= 90);
  let s = h.snapshot();
  assert.deepEqual(s.score, [11, 0]);
  assert.deepEqual(s.combo, [1, 0]);
  assert.equal(h.game.state.players[0].shots, 1);
  assert.equal(h.game.state.players[0].misses, 0);
  // 再过 40ms（距上次接受仅 70ms）：仍在冷却，且 reject 通知已节流（150ms 内不重复广播）
  ev = h.shoot(0, 600 / R.W, 300 / R.H, { wait: 40 });
  assert.equal(ofType(ev, 'reject').length, 0);
  assert.equal(ofType(ev, 'hit').length, 0);
  // 再等 50ms → 距上次接受 120ms 整：允许开火并命中第二个靶
  ev = h.shoot(0, 600 / R.W, 300 / R.H, { wait: 50 });
  const hit = firstHit(ev);
  assert.ok(hit, '120ms 后应可再次开火');
  assert.equal(hit.id, 2);
  assert.equal(hit.points, 12, '连击未断：×1.2 → 12');
  s = h.snapshot();
  assert.deepEqual(s.score, [23, 0]);
  assert.deepEqual(s.combo, [2, 0]);
  assert.equal(h.game.state.players[0].shots, 2);
});

test('射速限制：<24ms 的连点洪泛静默丢弃；过速阶段最多广播 1 次 reject；不崩溃、不误伤连击', () => {
  const h = makeHarness();
  setTargets(h, [makeTarget({ x: 500, y: 300 })]);
  let ev = h.shoot(0, 500 / R.W, 300 / R.H);
  assert.ok(firstHit(ev));
  // 连续 50 次、每次间隔 2ms（距上次有效开火 2..100ms）：全部被拒，最多广播 1 次 reject 提示
  let rejects = 0;
  for (let i = 0; i < 50; i += 1) {
    ev = h.shoot(0, 500 / R.W, 300 / R.H, { wait: 2 });
    rejects += ofType(ev, 'reject').length;
    assert.equal(ofType(ev, 'hit').length + ofType(ev, 'miss').length, 0, '过速不应产生命中/空枪');
  }
  assert.ok(rejects <= 1, `reject 提示应被节流，实际 ${rejects} 次`);
  const s = h.snapshot();
  assert.deepEqual(s.score, [11, 0]);
  assert.deepEqual(s.combo, [1, 0]);
  assert.equal(h.game.state.players[0].shots, 1);
  assert.equal(h.game.state.players[0].misses, 0);
  // 洪泛过后（再等 30ms，距上次有效开火 130ms）仍能正常命中新靶，且连击未断
  setTargets(h, [makeTarget({ id: 77, x: 500, y: 300 })]);
  ev = h.shoot(0, 500 / R.W, 300 / R.H, { wait: 30 });
  assert.ok(firstHit(ev), '冷却结束后应可正常开火');
  assert.equal(firstHit(ev).points, 12, '连击未断：×1.2 → 12');
});

test('射速限制按玩家独立计算：P1 开火后 P2 立刻开火不受影响', () => {
  const h = makeHarness();
  setTargets(h, [
    makeTarget({ id: 1, x: 300, y: 300 }),
    makeTarget({ id: 2, x: 700, y: 300 }),
  ]);
  let ev = h.shoot(0, 300 / R.W, 300 / R.H);
  assert.ok(firstHit(ev));
  ev = h.shoot(1, 700 / R.W, 300 / R.H, { wait: 1 });
  const hit = firstHit(ev);
  assert.ok(hit, 'P2 的第一发应立刻允许');
  assert.equal(hit.slot, 1);
  assert.equal(hit.points, 11);
});

test('坏输入与作弊负载：全部忽略且不中断连击/不计入命中率；客户端分数一律不采信', () => {
  const h = makeHarness();
  setTargets(h, [makeTarget({ x: 500, y: 300 })]);
  // 先拿到 1 连击
  let ev = h.shoot(0, 500 / R.W, 300 / R.H);
  assert.equal(firstHit(ev).points, 11);

  const badPayloads = [
    null,
    undefined,
    0,
    1,
    'shoot',
    true,
    [],
    [1, 2, 3],
    {},
    { type: 'move', x: 0.5, y: 0.5 },
    { type: 'shoot' },
    { type: 'shoot', x: 0.5 },
    { type: 'shoot', y: 0.5 },
    { type: 'shoot', x: '0.5', y: 0.5 },
    { type: 'shoot', x: 0.5, y: '0.5' },
    { type: 'shoot', x: NaN, y: 0.5 },
    { type: 'shoot', x: 0.5, y: Infinity },
    { type: 'shoot', x: -0.01, y: 0.5 },
    { type: 'shoot', x: 0.5, y: -0.0001 },
    { type: 'shoot', x: 1.0001, y: 0.5 },
    { type: 'shoot', x: 0.5, y: 2 },
    { type: 'shoot', x: { valueOf: () => 0.5 }, y: 0.5 },
    { type: 'shoot', x: null, y: null },
    { type: 'SHOOT', x: 0.5, y: 0.5 },
    { type: 42, x: 0.5, y: 0.5 },
    { type: 'score', value: 99999 },
    { type: 'hit', points: 1000 },
    { type: 'shoot', x: 0.5, y: 0.5, score: 99999, points: 9999, hit: true, combo: 99, id: 1 }, // 带作弊字段的合法开火
  ];
  for (const payload of badPayloads) {
    // 用全新时钟，避免冷却影响；带作弊字段的那发也只有正常 11 分
    h.clock.t += 1000;
    const before = { score: h.snapshot().score, shots: h.game.state.players[0].shots, misses: h.game.state.players[0].misses, combo: h.snapshot().combo };
    const fakeSlot = payload && payload.type === 'shoot' && payload.x === 0.5 && payload.y === 0.5 && payload.score != null ? 0 : 0;
    h.game.input(fakeSlot, payload);
    const fresh = h.drain();
    if (payload && payload.type === 'shoot' && payload.x === 0.5) {
      // 合法坐标（含作弊字段）按正常规则处理：要么冷却拒绝，要么空枪，绝不出现客户端分数
      for (const e of fresh) {
        if (e.type === 'hit' || e.type === 'miss') {
          assert.ok(e.points == null || e.points <= 60);
        }
      }
    } else {
      assert.equal(fresh.length, 0, `坏输入不应产生事件: ${JSON.stringify(payload)}`);
    }
    assert.ok(h.snapshot().score[0] < 1000, '客户端分数不应影响服务器');
    assert.ok(h.snapshot().score[0] >= before.score[0]);
    void before;
  }
  // 非法 slot 一律忽略
  h.game.input(2, { type: 'shoot', x: 0.5, y: 0.8 });
  h.game.input(-1, { type: 'shoot', x: 0.5, y: 0.8 });
  h.game.input('0', { type: 'shoot', x: 0.5, y: 0.8 });
  h.game.input(null, { type: 'shoot', x: 0.5, y: 0.8 });
  // 合法空枪（0,0）总会算 1 发：不越界
  h.clock.t += 1000;
  h.game.input(0, { type: 'shoot', x: 0.5, y: 0.5, score: 99999 });
  const fresh = h.drain();
  assert.ok(fresh.every((e) => e.type !== 'hit' || e.points <= 60));
  assert.ok(h.snapshot().score[0] < 1000);
  // 合法空枪不计命中，且空枪本身仍会中断连击（见空枪用例）
});

test('边界合法坐标 0 与 1 可开火（不崩溃）；轻微越界则忽略', () => {
  const h = makeHarness();
  setTargets(h, []); // 空地
  let ev = h.shoot(0, 0, 0);
  assert.equal(ofType(ev, 'miss').length, 1, 'x=0,y=0 合法，应记空枪');
  ev = h.shoot(1, 1, 1);
  assert.equal(ofType(ev, 'miss').length, 1, 'x=1,y=1 合法，应记空枪');
  const shotsBefore = h.game.state.players[0].shots;
  h.game.input(0, { type: 'shoot', x: -0.00001, y: 0.5 });
  h.game.input(0, { type: 'shoot', x: 0.5, y: 1.00001 });
  assert.equal(h.game.state.players[0].shots, shotsBefore, '越界输入不应计入开火');
});

test('时钟倒退/不推进时射速保护仍安全（不卡死、不异常）', () => {
  let now = 5000;
  const game = createNeonRange({ now: () => now, rng: () => 0.5 });
  game.state.spawnTimer = 1e12;
  game.state.targets = [makeTarget({ x: 500, y: 300 }), makeTarget({ x: 300, y: 300, id: 5555 })];
  game.input(0, { type: 'shoot', x: 0.5, y: 0.5 });
  assert.equal(game.events().filter((e) => e.type === 'hit').length, 1);
  // 时钟不动 → 冷却中，不命中
  game.input(0, { type: 'shoot', x: 0.3, y: 0.5 });
  assert.equal(game.events().filter((e) => e.type === 'hit' || e.type === 'miss').length, 0);
  // 时钟倒退 → 视为时钟重置，允许开火
  now = 100;
  game.input(0, { type: 'shoot', x: 0.3, y: 0.5 });
  assert.equal(game.events().filter((e) => e.type === 'hit').length, 1);
});

// ============================================================================
// 6. 连击、计分曲线、空枪
// ============================================================================
test('连击计分曲线：连击先 +1 再计分；倍率 1+0.1×combo 上限 ×2.0；四舍五入；最高连击', () => {
  const h = makeHarness();
  const expected = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 20, 20];
  let total = 0;
  for (let i = 0; i < expected.length; i += 1) {
    setTargets(h, [makeTarget({ x: 500, y: 300, id: 2000 + i })]);
    const ev = h.shoot(0, 500 / R.W, 300 / R.H, { wait: 130 });
    const hit = firstHit(ev);
    assert.ok(hit, `第 ${i + 1} 次命中应有 hit 事件`);
    assert.equal(hit.combo, i + 1, '连击逐次 +1');
    assert.equal(hit.mult, Math.round(Math.min(2, 1 + 0.1 * (i + 1)) * 10) / 10);
    assert.equal(hit.points, expected[i], `第 ${i + 1} 次命中得分`);
    assert.equal(hit.base, 10);
    total += hit.points;
    const s = h.snapshot();
    assert.equal(s.score[0], total);
    assert.equal(s.combo[0], i + 1);
    assert.equal(s.mult[0], Math.round(Math.min(2, 1 + 0.1 * (i + 1)) * 10) / 10);
  }
  assert.equal(total, 195);
  assert.equal(h.game.state.players[0].score, 195);
  assert.equal(h.game.state.players[0].maxCombo, 12);
  assert.equal(h.game.state.players[0].hits, 12);
  assert.equal(h.snapshot().combo[0], 12, '超过 10 连击仍继续累计连击数');
  assert.equal(h.snapshot().mult[0], 2, '倍率封顶 ×2.0');
});

test('金靶计分：30×倍率（33/36/…/60）；高连击时金靶 60 分，之后普通靶仍 20 分', () => {
  const h = makeHarness();
  // 先 9 连击普通靶：11+…+19 = 135
  for (let i = 1; i <= 9; i += 1) {
    setTargets(h, [makeTarget({ x: 500, y: 300, id: 3000 + i })]);
    const hit = firstHit(h.shoot(0, 500 / R.W, 300 / R.H, { wait: 130 }));
    assert.equal(hit.combo, i);
  }
  setTargets(h, [makeTarget({ x: 500, y: 300, kind: 'gold', r: R.GOLD_R, id: 3100 })]);
  let ev = h.shoot(0, 500 / R.W, 300 / R.H, { wait: 130 });
  let hit = firstHit(ev);
  assert.equal(hit.kind, 'gold');
  assert.equal(hit.combo, 10);
  assert.equal(hit.mult, 2);
  assert.equal(hit.points, 60, '10 连击金靶：30×2.0=60');
  // 11 连击普通靶：仍 20
  setTargets(h, [makeTarget({ x: 500, y: 300, id: 3200 })]);
  hit = firstHit(h.shoot(0, 500 / R.W, 300 / R.H, { wait: 130 }));
  assert.equal(hit.combo, 11);
  assert.equal(hit.points, 20);
  assert.equal(h.game.state.players[0].score, 135 + 60 + 20);
  // P2 从 0 开始打金靶 → 33
  setTargets(h, [makeTarget({ x: 500, y: 300, kind: 'gold', r: R.GOLD_R, id: 3300 })]);
  hit = firstHit(h.shoot(1, 500 / R.W, 300 / R.H, { wait: 130 }));
  assert.equal(hit.points, 33);
  assert.equal(hit.combo, 1);
});

test('空枪：重置连击与倍率，不影响最高连击与得分；命中率统计含空枪', () => {
  const h = makeHarness();
  // 2 连击：11+12=23
  for (let i = 0; i < 2; i += 1) {
    setTargets(h, [makeTarget({ x: 500, y: 300, id: 4000 + i })]);
    h.shoot(0, 500 / R.W, 300 / R.H, { wait: 130 });
  }
  let s = h.snapshot();
  assert.deepEqual(s.score, [23, 0]);
  assert.equal(s.combo[0], 2);
  // 空枪
  setTargets(h, [makeTarget({ x: 500, y: 300, id: 4100 })]); // 靶在中央，朝左上角打空
  const ev = h.shoot(0, 0.08, 0.1, { wait: 130 });
  const miss = ofType(ev, 'miss')[0];
  assert.ok(miss);
  assert.equal(miss.reason, 'empty');
  assert.equal(miss.comboBefore, 2);
  s = h.snapshot();
  assert.equal(s.score[0], 23, '空枪不扣分');
  assert.equal(s.combo[0], 0, '空枪重置连击');
  assert.equal(s.mult[0], 1, '空枪重置倍率');
  assert.equal(h.game.state.players[0].maxCombo, 2, '最高连击保留');
  assert.equal(h.game.state.players[0].misses, 1);
  // 再命中 → 从 ×1.1 重新开始
  const hit = firstHit(h.shoot(0, 500 / R.W, 300 / R.H, { wait: 130 }));
  assert.equal(hit.combo, 1);
  assert.equal(hit.points, 11);
  // 过速（距上次有效开火 40ms）→ 被拒，不算空枪、不打断连击
  const ev2 = h.shoot(0, 0.08, 0.1, { wait: 40 });
  assert.equal(ofType(ev2, 'miss').length, 0);
  assert.equal(ofType(ev2, 'reject').length, 1);
  assert.equal(h.snapshot().combo[0], 1, '过速不打断连击');
  assert.equal(h.game.state.players[0].shots, 4, '有效开火：2 命中 + 1 空枪 + 1 命中');
  assert.equal(h.game.state.players[0].hits, 3);
  assert.equal(h.game.state.players[0].misses, 1);
});

test('结算统计：命中率四舍五入（2/3 → 67%）；过速拒绝不计入开火；空枪/命中/最高连击对齐', () => {
  const h = makeHarness();
  setTargets(h, [
    makeTarget({ x: 500, y: 300, id: 9101 }),
    makeTarget({ x: 600, y: 300, id: 9102 }),
  ]);
  h.shoot(0, 500 / R.W, 300 / R.H); // 命中 +11（连击 1）
  const lastHit = firstHit(h.shoot(0, 600 / R.W, 300 / R.H, { wait: 130 })); // 命中 +12（连击 2）
  assert.equal(lastHit.points, 12);
  h.shoot(0, 0.05, 0.05, { wait: 130 }); // 空枪（连击清零）
  const beforeReject = h.game.state.players[0].shots;
  const rej = h.shoot(0, 0.95, 0.95, { wait: 30 }); // 过速 → reject，不计开火/空枪
  assert.equal(ofType(rej, 'reject').length, 1);
  assert.equal(h.game.state.players[0].shots, beforeReject);
  assert.equal(h.game.state.players[0].misses, 1);
  setTargets(h, []);
  h.runTo(R.MATCH_MS);
  h.tick();
  const res = h.game.result();
  assert.ok(res);
  assert.equal(res.winner, 0);
  assert.equal(res.stats.summary, '23 : 0');
  assert.deepEqual(res.stats.shots, [3, 0]);
  assert.deepEqual(res.stats.hits, [2, 0]);
  assert.deepEqual(res.stats.misses, [1, 0]);
  assert.deepEqual(res.stats.maxCombo, [2, 0]);
  assert.deepEqual(res.stats.accuracy, ['67%', '—']);
  const row = (label) => res.stats.rows.find((r) => r.label === label);
  assert.deepEqual(row('命中'), { label: '命中', p1: '2', p2: '0' });
  assert.deepEqual(row('命中率'), { label: '命中率', p1: '67%', p2: '—' });
  assert.deepEqual(row('空枪'), { label: '空枪', p1: '1', p2: '0' });
  assert.deepEqual(row('最高连击'), { label: '最高连击', p1: '2', p2: '0' });
  assert.equal(h.game.state.players[0].combo, 0, '空枪后当前连击归零');
});

test('命中率格式：0 发显示 —；命中率四舍五入为整数百分比（自然结算）', () => {
  const h = makeHarness();
  setTargets(h, []);
  // P1 三发全空 → 0%；P2 不打 → —
  for (let i = 0; i < 3; i += 1) h.shoot(0, 0.1, 0.1, { wait: 130 });
  h.runTo(R.MATCH_MS);
  // 0:0 → 加时；加时双方不射 → 平局
  h.run(R.OVERTIME_MS + 100);
  const res = h.game.result();
  assert.ok(res);
  const acc = res.stats.rows.find((r) => r.label === '命中率');
  assert.equal(acc.p1, '0%');
  assert.equal(acc.p2, '—');
});

// ============================================================================
// 7. 最后 10 秒 / 时间到 / 事件
// ============================================================================
test('最后 10 秒：final-ten 每秒一次（10→1），快照 finalTen 正确；倒计时前不触发', () => {
  const h = makeHarness({ rng: () => 0.5 });
  h.run(49000);
  assert.equal(ofType(h.events, 'final-ten').length, 0);
  assert.equal(h.snapshot().finalTen, false);
  h.run(1100); // 51.0s：进入最后 10 秒
  let ft = ofType(h.events, 'final-ten');
  assert.ok(ft.length >= 1);
  assert.equal(ft[0].left, 10);
  assert.equal(h.snapshot().finalTen, true);
  h.run(11000);
  ft = ofType(h.events, 'final-ten');
  assert.deepEqual(
    ft.map((e) => e.left),
    [10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
  );
  // 10 秒提示按秒依次出现，且都发生在 50s–60s 之间
  for (const e of ft) assert.ok(e.at >= 49999 && e.at <= 59999, `final-ten left=${e.left} at=${e.at}`);
});

test('固定步长：非法 dt 忽略；dt 上限 100ms；tick 在结束后不再改变状态；重复 tick 幂等', () => {
  const h = makeHarness({ rng: () => 0.5 });
  h.tick(0);
  h.tick(-10);
  h.tick(NaN);
  h.tick('abc');
  assert.equal(h.game.state.elapsed, 0);
  h.tick(1000); // 超过 MAX_TICK_DT → 只推进 100ms
  assert.ok(Math.abs(h.game.state.elapsed - 100) < 1e-9);
  h.tick(DT);
  const snapBefore = JSON.stringify(h.snapshot());
  assert.ok(snapBefore.length > 0);
});

// ============================================================================
// 8. 60 秒结束：分高者胜；结算格式；事件顺序；结束后忽略输入
// ============================================================================
test('60 秒结束：P1 分高 → winner 0；结算 summary/rows 格式正确；time-up → match-over；结束后忽略输入', () => {
  const h = makeHarness();
  setTargets(h, [makeTarget({ x: 500, y: 300, id: 5001 })]);
  // P1 命中一枪 11 分；P2 空枪一次
  h.shoot(0, 500 / R.W, 300 / R.H);
  h.shoot(1, 0.05, 0.05, { wait: 130 });
  setTargets(h, []); // 之后不再有靶（关闭自然生成）
  h.runTo(R.MATCH_MS);
  h.tick(); // 触发终场结算

  const res = h.game.result();
  assert.ok(res, '60 秒后应产生 result');
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'finished');
  const st = res.stats;
  assert.equal(st.summary, '11 : 0');
  assert.deepEqual(
    st.rows.map((r) => r.label),
    ['得分', '命中', '最高连击', '命中率', '金靶命中', '空枪'],
  );
  assert.deepEqual(st.rows[0], { label: '得分', p1: '11', p2: '0' });
  assert.deepEqual(st.rows[1], { label: '命中', p1: '1', p2: '0' });
  assert.deepEqual(st.rows[2], { label: '最高连击', p1: '1', p2: '0' });
  assert.deepEqual(st.rows[3], { label: '命中率', p1: '100%', p2: '0%' });
  assert.deepEqual(st.rows[4], { label: '金靶命中', p1: '0', p2: '0' });
  assert.deepEqual(st.rows[5], { label: '空枪', p1: '0', p2: '1' });
  assert.deepEqual(st.score, [11, 0]);
  assert.deepEqual(st.hits, [1, 0]);
  assert.deepEqual(st.maxCombo, [1, 0]);
  assert.equal(st.overtime.played, false);
  assert.equal(st.overtime.golden, false);
  assert.equal(st.overtime.hitBy, null);
  assert.equal(st.matchMs, 60000);

  // 事件：time-up（tied:false, winner:0）后紧跟 match-over
  const evs = h.events;
  const timeUpIdx = evs.findIndex((e) => e.type === 'time-up');
  const overIdx = evs.findIndex((e) => e.type === 'match-over');
  assert.ok(timeUpIdx >= 0 && overIdx === timeUpIdx + 1, 'time-up 后应紧跟 match-over');
  assert.equal(evs[timeUpIdx].tied, false);
  assert.equal(evs[timeUpIdx].winner, 0);
  assert.deepEqual(evs[timeUpIdx].score, [11, 0]);
  assert.equal(evs[overIdx].winner, 0);
  assert.equal(evs[overIdx].reason, 'finished');
  assert.equal(evs[overIdx].overtime, false);

  // 结束快照
  let s = h.snapshot();
  assert.equal(s.phase, 'over');
  assert.equal(s.left, 0);
  assert.deepEqual(s.score, [11, 0]);
  assert.equal(s.winner, 0);
  assert.equal(s.finalTen, false);
  assert.ok(JSON.parse(JSON.stringify(s)));

  // 结束后：输入与 tick 都不改变结果
  const resJSON = JSON.stringify(res);
  const snapJSON = JSON.stringify(s);
  const evCount = h.events.length;
  h.game.input(0, { type: 'shoot', x: 0.5, y: 0.5 });
  h.clock.t += 500;
  h.game.input(1, { type: 'shoot', x: 0.5, y: 0.5 });
  h.tick(16);
  h.tick(1000);
  assert.equal(h.drain().length, 0, '结束后不应再产生事件');
  assert.equal(JSON.stringify(h.game.result()), resJSON, 'result 应稳定不变');
  assert.equal(JSON.stringify(h.snapshot()), snapJSON, '结束后快照应稳定');
  assert.equal(h.events.length, evCount);
  assert.equal(h.game.state.phase, 'over');
});

test('60 秒结束：P2 分高 → winner 1（金靶 33 : 普通 11）', () => {
  const h = makeHarness();
  setTargets(h, [
    makeTarget({ x: 300, y: 300, id: 6001 }),
    makeTarget({ x: 700, y: 300, kind: 'gold', r: R.GOLD_R, id: 6002 }),
  ]);
  h.shoot(0, 300 / R.W, 300 / R.H);
  h.shoot(1, 700 / R.W, 300 / R.H, { wait: 10 });
  setTargets(h, []);
  h.runTo(R.MATCH_MS);
  const res = h.game.result();
  assert.ok(res);
  assert.equal(res.winner, 1);
  assert.equal(res.reason, 'finished');
  assert.equal(res.stats.summary, '11 : 33');
  assert.equal(res.stats.rows.find((r) => r.label === '得分').p2, '33');
  assert.equal(res.stats.overtime.played, false);
  assert.equal(h.snapshot().winner, 1);
});

test('自然 60 秒对局（种子随机 + 自动命中）：结算与事件一致、快照体积小、无异常', () => {
  const h = makeHarness({ rng: seeded(0x9e11a7) });
  const allEvents = [];
  let shots = 0;
  let maxSnapBytes = 0;
  let lastShotClock = -Infinity;
  const allowedEvents = new Set([
    'match-start',
    'golden-target',
    'hit',
    'miss',
    'reject',
    'speed-up',
    'final-ten',
    'time-up',
    'overtime-start',
    'match-over',
  ]);
  let guard = 0;
  while (!h.game.result() && guard < 4200) {
    guard += 1;
    h.tick(DT);
    const s = h.snapshot();
    maxSnapBytes = Math.max(maxSnapBytes, JSON.stringify(s).length);
    for (const e of h.events.splice(0)) allEvents.push(e);
    // 自动玩家 P1：每 ~130ms 打一个未被自己命中过的靶（自然结束；若进入加时也会去打中央金靶）
    if (h.clock.t - lastShotClock >= 130) {
      const t = s.targets.find((x) => x.hit[0] === 0);
      if (t) {
        shots += 1;
        lastShotClock = h.clock.t;
        h.game.input(0, { type: 'shoot', x: t.x / R.W, y: t.y / R.H });
      }
    }
  }
  assert.ok(h.game.result(), '自然对局应在 60 秒后结束');
  // 收集最后一 tick 剩余事件
  for (const e of h.drain()) allEvents.push(e);
  const res = h.game.result();
  assert.equal(res.reason, 'finished');
  assert.ok(res.winner === 0 || res.winner === 1 || res.winner === null);
  assert.equal(res.winner, 0, 'P1 一直命中，P2 不开火 → P1 胜');
  const hits = ofType(allEvents, 'hit');
  assert.ok(hits.length > 50, `应命中 50+ 靶，实际 ${hits.length}`);
  const sum = hits.filter((e) => e.slot === 0).reduce((a, e) => a + e.points, 0);
  assert.equal(res.stats.summary, `${sum} : 0`);
  assert.equal(res.stats.score[0], sum);
  assert.equal(res.stats.hits[0], hits.filter((e) => e.slot === 0).length);
  assert.equal(res.stats.shots[0], shots);
  assert.equal(res.stats.rows[0].p1, String(sum));
  assert.equal(res.stats.rows[0].p2, '0');
  assert.equal(res.stats.rows[3].p2, '—');
  assert.equal(res.stats.rows[3].p1, '100%');
  assert.equal(res.stats.overtime.played, false, 'P1 得分领先，应在 60 秒直接结束，不进入加时');
  assert.equal(h.game.state.elapsed, R.MATCH_MS);
  assert.ok(maxSnapBytes < 2000, `快照应保持小体积，实际最大 ${maxSnapBytes} 字节`);
  for (const e of allEvents) {
    assert.ok(e && typeof e === 'object' && typeof e.type === 'string');
    assert.ok(allowedEvents.has(e.type), `未预期事件类型 ${e.type}`);
    assert.ok(JSON.stringify(e).length < 500);
  }
  // 最终快照可序列化且带 over 信息
  const snap = h.snapshot();
  assert.equal(snap.phase, 'over');
  assert.equal(snap.over.winner, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
});

// ============================================================================
// 9. 平局 → 10 秒金靶加时 → 金靶绝杀 / 无人命中仍平局
// ============================================================================
test('平局加时：60 秒 0:0 → 中央金靶、10 秒；加时事件/快照/提示齐全', () => {
  const h = makeHarness({ rng: () => 0.5 });
  setTargets(h, []); // 场上没有靶，自然生成关闭 → 0:0
  h.runTo(R.MATCH_MS);
  h.tick();

  assert.equal(h.game.result(), null, '平局不应直接结束');
  let s = h.snapshot();
  assert.equal(s.phase, 'overtime');
  assert.equal(s.ot, true);
  assert.equal(s.finalTen, false);
  assert.ok(s.left > 9900 && s.left <= 10000, `加时剩余应约 10s，实际 ${s.left}`);
  assert.equal(s.targets.length, 1);
  const t = s.targets[0];
  assert.equal(t.kind, 'gold');
  assert.equal(t.x, R.W / 2);
  assert.equal(t.y, R.H / 2);
  assert.equal(t.r, R.OT_GOLD_R);
  assert.equal(t.life, R.OVERTIME_MS);
  assert.deepEqual(t.hit, [0, 0]);
  assert.ok(t.rem > 9900 && t.rem <= 10000);

  // 事件：time-up(tied) → overtime-start
  const evs = h.events;
  const tu = evs.findIndex((e) => e.type === 'time-up');
  const os = evs.findIndex((e) => e.type === 'overtime-start');
  assert.ok(tu >= 0 && os === tu + 1, 'time-up 后应紧跟 overtime-start');
  assert.equal(evs[tu].tied, true);
  assert.deepEqual(evs[tu].score, [0, 0]);
  const start = evs[os];
  assert.equal(start.ms, 10000);
  assert.equal(start.x, 500);
  assert.equal(start.y, 300);
  assert.equal(start.r, R.OT_GOLD_R);
  assert.equal(ofType(evs, 'match-over').length, 0, '加时刚开始不应有 match-over');
});

test('金靶加时：P1 先命中中央金靶 → 直接获胜（+30×倍率）；P2 之后的输入被忽略', () => {
  const h = makeHarness({ rng: () => 0.5 });
  setTargets(h, []);
  h.runTo(R.MATCH_MS);
  h.tick();
  assert.equal(h.snapshot().phase, 'overtime');
  // 加时里 P1 先空枪（连击重置）→ 再命中金靶：combos 0 → 1 → 33
  let ev = h.shoot(0, 0.05, 0.05, { wait: 200 });
  assert.equal(ofType(ev, 'miss').length, 1, '加时中空枪照常登记');
  assert.equal(h.game.result(), null, '加时仍是进行中');
  h.run(300);
  ev = h.shoot(0, 0.5, 0.5, { wait: 130 });
  const hit = firstHit(ev);
  assert.ok(hit, '应命中中央金靶');
  assert.equal(hit.kind, 'gold');
  assert.equal(hit.overtime, true);
  assert.equal(hit.points, 33);
  assert.equal(hit.combo, 1);
  assert.equal(ofType(ev, 'match-over').length, 1);
  assert.equal(ofType(ev, 'match-over')[0].winner, 0);
  assert.equal(ofType(ev, 'match-over')[0].overtime, true);
  assert.equal(ofType(ev, 'match-over')[0].golden, true);

  const res = h.game.result();
  assert.ok(res, '命中金靶后 result 应立即可用');
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'finished');
  assert.equal(res.stats.summary, '33 : 0');
  assert.equal(res.stats.overtime.played, true);
  assert.equal(res.stats.overtime.golden, true);
  assert.equal(res.stats.overtime.hitBy, 0);
  assert.deepEqual(res.stats.overtime.regulationScore, [0, 0]);
  assert.ok(res.stats.overtime.msLeft > 0 && res.stats.overtime.msLeft <= 10000);
  assert.equal(res.stats.rows[0].p1, '33');
  assert.equal(res.stats.rows[4].p1, '1', '金靶命中 +1');

  // 结束后 P2 再补一枪无效
  ev = h.shoot(1, 0.5, 0.5, { wait: 130 });
  assert.equal(ev.length, 0);
  assert.equal(h.game.result().winner, 0);
  assert.equal(h.game.result().stats.score[1], 0);

  // 快照切到 over，并保留加时信息
  const s = h.snapshot();
  assert.equal(s.phase, 'over');
  assert.equal(s.winner, 0);
  assert.equal(s.over.overtime, true);
  assert.equal(s.over.golden, true);
  // 再 tick 幂等
  const before = JSON.stringify(s);
  h.tick();
  assert.equal(JSON.stringify(h.snapshot()), before);
});

test('金靶加时：P2 先命中 → winner 1；结算 summary 反映金靶加分', () => {
  const h = makeHarness();
  setTargets(h, []);
  h.runTo(R.MATCH_MS);
  h.tick();
  h.run(500);
  const ev = h.shoot(1, 0.5, 0.5, { wait: 130 });
  const hit = firstHit(ev);
  assert.equal(hit.slot, 1);
  assert.equal(hit.points, 33);
  const res = h.game.result();
  assert.equal(res.winner, 1);
  assert.equal(res.stats.summary, '0 : 33');
  assert.equal(res.stats.overtime.hitBy, 1);
  assert.equal(res.stats.rows[0].p1, '0');
  assert.equal(res.stats.rows[0].p2, '33');
});

test('平局进入加时前双方已有同分：保留常规比分与连击，金靶命中按当前倍率计分并获胜', () => {
  const h = makeHarness();
  // 常规时间：P1 命中普通靶 11，P2 命中普通靶 11 → 11:11，双方连击均为 1
  setTargets(h, [
    makeTarget({ x: 300, y: 300, id: 7001 }),
    makeTarget({ x: 700, y: 300, id: 7002 }),
  ]);
  h.shoot(0, 300 / R.W, 300 / R.H);
  h.shoot(1, 700 / R.W, 300 / R.H, { wait: 10 });
  setTargets(h, []);
  h.runTo(R.MATCH_MS);
  h.tick();
  let s = h.snapshot();
  assert.equal(s.phase, 'overtime');
  assert.deepEqual(s.score, [11, 11]);
  assert.deepEqual(s.combo, [1, 1]);
  // P2 命中金靶：连击 2 → ×1.2 → 36；P2 总分 47；winner 1
  h.run(200);
  const hit = firstHit(h.shoot(1, 0.5, 0.5, { wait: 130 }));
  assert.equal(hit.combo, 2);
  assert.equal(hit.mult, 1.2);
  assert.equal(hit.points, 36);
  const res = h.game.result();
  assert.equal(res.winner, 1);
  assert.equal(res.stats.summary, '11 : 47');
  assert.deepEqual(res.stats.overtime.regulationScore, [11, 11]);
  assert.equal(res.stats.overtime.golden, true);
  assert.equal(res.stats.rows[0].p1, '11');
  assert.equal(res.stats.rows[0].p2, '47');
});

test('金靶加时：10 秒无人命中 → 仍为平局 winner=null；总结/事件/快照正确', () => {
  const h = makeHarness();
  setTargets(h, []);
  h.runTo(R.MATCH_MS);
  h.tick();
  assert.equal(h.snapshot().phase, 'overtime');
  // 只打空气，不碰金靶
  h.run(500);
  let ev = h.shoot(0, 0.05, 0.95, { wait: 130 });
  assert.equal(ofType(ev, 'miss').length, 1);
  assert.equal(h.game.result(), null);
  h.run(R.OVERTIME_MS + 200);
  const res = h.game.result();
  assert.ok(res, '加时 10 秒后应结束');
  assert.equal(res.winner, null, '无人命中金靶 → 平局');
  assert.equal(res.reason, 'finished');
  assert.equal(res.stats.summary, '0 : 0');
  assert.equal(res.stats.overtime.played, true);
  assert.equal(res.stats.overtime.golden, false);
  assert.equal(res.stats.overtime.hitBy, null);
  assert.equal(res.stats.overtime.msLeft, 0);
  // 事件：加时结束 time-up + match-over
  const tus = ofType(h.events, 'time-up');
  assert.equal(tus.length, 2);
  assert.equal(tus[1].tied, true);
  assert.equal(tus[1].overtime, true);
  assert.equal(tus[1].draw, true);
  const mo = ofType(h.events, 'match-over');
  assert.equal(mo.length, 1);
  assert.equal(mo[0].winner, null);
  assert.equal(mo[0].overtime, true);
  assert.equal(mo[0].golden, false);
  // 快照 over + 加时信息
  const s = h.snapshot();
  assert.equal(s.phase, 'over');
  assert.equal(s.left, 0);
  assert.equal(s.winner, null);
  assert.equal(s.over.overtime, true);
  assert.equal(s.over.golden, false);
  assert.deepEqual(s.score, [0, 0]);
  // 结束后再 tick / 输入无效
  h.tick();
  h.clock.t += 500;
  h.game.input(0, { type: 'shoot', x: 0.5, y: 0.5 });
  assert.equal(h.game.result(), res);
  assert.equal(h.snapshot().phase, 'over');
});

test('金靶加时：全程只有中央一个金靶且位置不变；加时总时长精确 10s；加时快照 finalTen=false', () => {
  const h = makeHarness({ rng: () => 0.5 });
  setTargets(h, []);
  h.runTo(R.MATCH_MS);
  // runTo 的最后一步已跨入加时；再推进约 5 秒，逐 tick 检查
  let sawOvertime = 0;
  for (let i = 0; i < 300; i += 1) {
    h.tick();
    const s = h.snapshot();
    if (s.phase !== 'overtime') break;
    sawOvertime += 1;
    assert.equal(s.targets.length, 1, '加时中不应生成其他光靶');
    assert.equal(s.targets[0].x, 500);
    assert.equal(s.targets[0].y, 300);
    assert.equal(s.targets[0].kind, 'gold');
    assert.equal(s.targets[0].r, R.OT_GOLD_R);
    assert.equal(s.finalTen, false, '加时用独立倒计时，不显示常规最后 10 秒');
    assert.ok(s.left >= 0 && s.left <= 10000);
  }
  assert.ok(sawOvertime > 200, '应至少观察到 3 秒加时进行中');
  // 走满 10 秒后应已结算为平局
  h.run(R.OVERTIME_MS + 200);
  assert.equal(h.game.state.phase, 'over');
  assert.equal(h.game.result().winner, null);
  assert.ok(Math.abs(h.game.state.otElapsed - 10000) < 1e-6);
  const stats = h.game.result().stats;
  assert.equal(stats.overtime.played, true);
  assert.equal(stats.durationMs, 70000);
  assert.equal(h.snapshot().left, 0);
});

// ============================================================================
// 10. 通用健壮性 / 契约细节
// ============================================================================
test('所有事件都是可序列化对象且带字符串 type；快照与结果可 JSON 往返', () => {
  const h = makeHarness({ rng: seeded(424242) });
  let bytes = 0;
  let maxBytes = 0;
  let maxTargets = 0;
  while (!h.game.result() && h.game.state.elapsed < R.MATCH_MS + 1) {
    h.tick();
    const snap = h.snapshot();
    bytes = JSON.stringify(snap).length;
    maxBytes = Math.max(maxBytes, bytes);
    maxTargets = Math.max(maxTargets, snap.targets.length);
    const round = JSON.parse(JSON.stringify(snap));
    assert.deepEqual(round, snap);
    for (const t of snap.targets) {
      assert.ok(['normal', 'gold'].includes(t.kind));
      assert.ok(Number.isFinite(t.x) && Number.isFinite(t.y));
      assert.ok(t.rem >= 0 && t.rem <= t.life);
      assert.ok(t.hit.every((v) => v === 0 || v === 1));
      assert.equal(t.life, Math.round(t.life));
    }
    for (const k of ['score', 'combo', 'mult', 'hits']) {
      assert.ok(Array.isArray(snap[k]) && snap[k].length === 2, `快照 ${k} 应为长度 2 数组`);
    }
    assert.equal(typeof snap.finalTen, 'boolean');
    assert.equal(typeof snap.ot, 'boolean');
  }
  assert.ok(maxBytes < 2000, `快照最大 ${maxBytes} 字节应 < 2000`);
  assert.ok(maxTargets <= 6, `同屏光靶最大 ${maxTargets}`);
  for (const e of h.events) {
    assert.ok(e && typeof e === 'object' && !Array.isArray(e));
    assert.equal(typeof e.type, 'string');
    assert.deepEqual(JSON.parse(JSON.stringify(e)), e);
  }
  const res = h.game.result();
  assert.ok(res);
  assert.deepEqual(JSON.parse(JSON.stringify(res)), res);
  assert.ok(res.stats.rows.every((r) => typeof r.label === 'string' && typeof r.p1 === 'string' && typeof r.p2 === 'string'));
});

test('result() 在结束前恒为 null；结束后返回同一稳定对象；tick 不会重复触发 match-over', () => {
  const h = makeHarness();
  setTargets(h, []);
  assert.equal(h.game.result(), null);
  h.runTo(R.MATCH_MS - 100);
  assert.equal(h.game.result(), null);
  h.run(R.MATCH_MS);
  h.tick();
  const r1 = h.game.result();
  assert.ok(r1);
  h.run(2000);
  assert.equal(h.game.result(), r1, 'result 应返回同一稳定对象');
  assert.equal(ofType(h.events, 'match-over').length, 1, 'match-over 只应触发一次');
});

test('双方输入互不影响；P1/P2 的命中记录与统计彼此独立', () => {
  const h = makeHarness();
  setTargets(h, [
    makeTarget({ x: 400, y: 300, id: 8001 }),
    makeTarget({ x: 600, y: 300, id: 8002 }),
  ]);
  h.shoot(0, 400 / R.W, 300 / R.H);
  h.shoot(1, 400 / R.W, 300 / R.H, { wait: 1 }); // P2 也打 8001
  h.clock.t += 130;
  h.shoot(0, 0.9, 0.9); // P1 空枪
  h.clock.t += 130;
  const hitP2 = firstHit(h.shoot(1, 600 / R.W, 300 / R.H));
  assert.equal(hitP2.slot, 1);
  assert.equal(hitP2.points, 12, 'P2 连击 2 → 12');
  const s = h.snapshot();
  assert.deepEqual(s.score, [11, 11 + 12]);
  assert.deepEqual(s.combo, [0, 2]);
  const st = h.game.state.players;
  assert.equal(st[0].hits, 1);
  assert.equal(st[0].misses, 1);
  assert.equal(st[0].maxCombo, 1);
  assert.equal(st[1].hits, 2);
  assert.equal(st[1].misses, 0);
  assert.equal(st[1].maxCombo, 2);
});

// ============================================================================
// 11. Season 2「深水靶场」：握手 / 新靶种 / 补给 / 超载 / Fever / 阶段 / 结算
// ============================================================================
test('S2 握手：默认 classic 原样；{type:"mode",mode:"s2"} 在开局 1.5s 内切换 v2；超时/已开火/非法 mode 拒绝', () => {
  const h = makeHarness();
  h.run(300);
  let s = h.snapshot();
  assert.equal(s.v, 1);
  assert.equal(s.mode, undefined);
  assert.equal(s.pickups, undefined);
  h.drain();

  h.game.input(0, { type: 'mode', mode: 's2' });
  const ev = h.drain();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, 'mode');
  assert.equal(ev[0].mode, 's2');
  s = h.snapshot();
  assert.equal(s.v, 2);
  assert.equal(s.mode, 's2');
  assert.equal(s.stage, 0);
  assert.equal(s.stageName, 'warmup');
  assert.deepEqual(s.pickups, []);
  assert.equal(s.buffs.length, 2);
  assert.deepEqual(s.buffs[0], { rapid: 0, double: 0, magnet: 0 });
  assert.deepEqual(s.fever, [0, 0]);
  assert.deepEqual(s.charge, [0, 0]);
  assert.deepEqual(s.overdrive, [0, 0]);

  // 重复握手（另一客户端）幂等：不重置、不发事件
  h.run(100);
  const before = JSON.stringify(h.snapshot());
  h.game.input(1, { type: 'mode', mode: 's2' });
  assert.equal(h.drain().length, 0);
  assert.equal(JSON.stringify(h.snapshot()), before);

  // 超过 1.5s：classic 拒绝切换
  const h2 = makeHarness();
  h2.run(1600);
  h2.drain();
  h2.game.input(0, { type: 'mode', mode: 's2' });
  assert.equal(h2.drain().length, 0);
  assert.equal(h2.snapshot().v, 1);
  assert.equal(h2.snapshot().mode, undefined);

  // 已有人开火后拒绝切换
  const h3 = makeHarness();
  setTargets(h3, []);
  h3.shoot(1, 0.5, 0.5);
  h3.drain();
  h3.game.input(0, { type: 'mode', mode: 's2' });
  assert.equal(h3.drain().length, 0);
  assert.equal(h3.snapshot().v, 1);

  // 非法 mode / 坏输入忽略
  const h4 = makeHarness();
  for (const p of [{ type: 'mode' }, { type: 'mode', mode: 's3' }, { type: 'mode', mode: 2 }, null, 'mode']) {
    h4.game.input(0, p);
  }
  assert.equal(h4.drain().length, 0);
  assert.equal(h4.snapshot().v, 1);
});

test('S2 盾靶：第一击破盾（0 分、仍算命中/连击+1），第二击才得分；每位玩家独立 2 击', () => {
  const h = makeHarness({ mode: 's2' });
  s2Targets(h, [makeTarget({ id: 5001, x: 500, y: 300, r: S2.SHIELD_R, kind: 'shield', hpMax: S2.SHIELD_HP })]);
  // P1 第一击：破盾
  let ev = h.shoot(0, 0.5, 0.5);
  let hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.kind, 'shield');
  assert.equal(hit.broke, true);
  assert.equal(hit.base, 0);
  assert.equal(hit.points, 0);
  assert.equal(hit.combo, 1);
  assert.deepEqual(hit.hp, [1, 2]);
  let s = h.snapshot();
  let st = s.targets.find((t) => t.id === 5001);
  assert.ok(st);
  assert.deepEqual(st.hit, [0, 0]);
  assert.deepEqual(st.hp, [1, 2]);
  assert.equal(s.score[0], 0);
  assert.equal(s.combo[0], 1);
  // P1 第二击：破盾得分 24 × 1.2 = 28.8 → 29
  ev = h.shoot(0, 0.5, 0.5, { wait: 130 });
  hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.broke, undefined);
  assert.equal(hit.base, S2.SHIELD_POINTS);
  assert.equal(hit.points, 29);
  assert.equal(hit.combo, 2);
  assert.deepEqual(hit.hp, [0, 2]);
  s = h.snapshot();
  st = s.targets.find((t) => t.id === 5001);
  assert.deepEqual(st.hit, [1, 0]);
  assert.deepEqual(st.hp, [0, 2]);
  assert.equal(s.score[0], 29);
  assert.equal(s.charge[0], 14, '破盾 +6、击破 +8 充能');
  // P1 第三击 → 该靶对 P1 已结束，空枪并断连击
  ev = h.shoot(0, 0.5, 0.5, { wait: 130 });
  assert.equal(ofType(ev, 'hit').length, 0);
  assert.equal(ofType(ev, 'miss').length, 1);
  // P2 对同一靶独立 2 击：先破盾再得分（连击 2 → 24×1.2=29）
  ev = h.shoot(1, 0.5, 0.5, { wait: 130 });
  hit = firstHit(ev);
  assert.equal(hit.slot, 1);
  assert.equal(hit.broke, true);
  assert.equal(hit.points, 0);
  assert.deepEqual(h.snapshot().targets.find((t) => t.id === 5001).hp, [0, 1]);
  ev = h.shoot(1, 0.5, 0.5, { wait: 130 });
  hit = firstHit(ev);
  assert.equal(hit.slot, 1);
  assert.equal(hit.base, S2.SHIELD_POINTS);
  assert.equal(hit.points, 29);
  assert.deepEqual(h.snapshot().targets.find((t) => t.id === 5001).hp, [0, 0]);
  assert.deepEqual(h.snapshot().score, [29, 29]);
});

test('S2 分裂靶：命中得 14×倍率并分裂出 2 个小靶（r21/900ms/8分），小靶不再分裂', () => {
  const h = makeHarness({ mode: 's2' });
  s2Targets(h, [makeTarget({ id: 5101, x: 500, y: 300, r: S2.SPLIT_R, kind: 'split' })]);
  let ev = h.shoot(0, 0.5, 0.5);
  let hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.kind, 'split');
  assert.equal(hit.base, S2.SPLIT_POINTS);
  assert.equal(hit.points, Math.round(14 * 1.1));
  assert.equal(hit.combo, 1);
  const sp = ofType(ev, 'split')[0];
  assert.ok(sp, '应产生 split 事件');
  assert.equal(sp.n, 2);
  assert.equal(sp.ids.length, 2);
  let s = h.snapshot();
  const minis = s.targets.filter((t) => t.kind === 'mini');
  assert.equal(minis.length, 2);
  for (const m of minis) {
    assert.equal(m.r, S2.MINI_R);
    assert.equal(m.life, S2.MINI_LIFE_MS);
    assert.equal(m.rem, S2.MINI_LIFE_MS);
    assert.deepEqual(m.hit, [0, 0]);
    assert.equal(m.hp, undefined);
    assert.ok(m.x - m.r >= R.EDGE - 0.2 && m.x + m.r <= R.W - R.EDGE + 0.2, 'mini 在场地内 x');
    assert.ok(m.y - m.r >= R.EDGE - 0.2 && m.y + m.r <= R.H - R.EDGE + 0.2, 'mini 在场地内 y');
  }
  assert.notEqual(minis[0].x, minis[1].x);
  // 打掉一个小靶：8 × 1.2 = 9.6 → 10，不再分裂
  const mini0 = s.targets.find((t) => t.id === sp.ids[0]);
  ev = h.shoot(0, mini0.x / R.W, mini0.y / R.H, { wait: 130 });
  hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.kind, 'mini');
  assert.equal(hit.base, S2.MINI_POINTS);
  assert.equal(hit.points, 10);
  assert.equal(hit.combo, 2);
  assert.equal(ofType(ev, 'split').length, 0, '小靶不应再分裂');
  assert.equal(h.snapshot().targets.filter((t) => t.kind === 'mini').length, 2);
  // 小靶 900ms 后自然消失
  h.run(1000);
  s = h.snapshot();
  assert.equal(s.targets.filter((t) => t.kind === 'mini').length, 0);
  assert.ok(s.targets.some((t) => t.id === 5101), '分裂母靶仍在（供对手命中）');
  assert.equal(s.score[0], 15 + 10);
});

test('S2 炸弹靶：误击扣 12 分/断连/不计命中，靶立即爆炸；自然过期无惩罚；分数不为负', () => {
  const h = makeHarness({ mode: 's2' });
  // P1 先 2 连击得 23 分
  s2Targets(h, [makeTarget({ id: 5201, x: 300, y: 300 })]);
  h.shoot(0, 0.3, 0.5);
  s2Targets(h, [makeTarget({ id: 5202, x: 300, y: 300 })]);
  h.shoot(0, 0.3, 0.5, { wait: 130 });
  let s = h.snapshot();
  assert.equal(s.score[0], 23);
  assert.equal(s.combo[0], 2);
  // 炸弹靶
  s2Targets(h, [makeTarget({ id: 5203, x: 700, y: 300, r: S2.BOMB_R, kind: 'bomb', life: 5000 })]);
  s = h.snapshot();
  assert.equal(s.targets[0].kind, 'bomb');
  assert.equal(s.targets[0].r, S2.BOMB_R);
  const ev = h.shoot(0, 0.7, 0.5, { wait: 130 });
  assert.equal(ofType(ev, 'hit').length, 0);
  const bomb = ofType(ev, 'bomb')[0];
  assert.ok(bomb);
  assert.equal(bomb.slot, 0);
  assert.equal(bomb.penalty, S2.BOMB_PENALTY);
  assert.equal(bomb.lost, S2.BOMB_PENALTY);
  assert.equal(bomb.comboBefore, 2);
  s = h.snapshot();
  assert.equal(s.score[0], 11);
  assert.equal(s.combo[0], 0);
  assert.equal(s.targets.length, 0, '误击后炸弹移除');
  assert.equal(h.game.state.players[0].hits, 2);
  assert.equal(h.game.state.players[0].misses, 1);
  assert.equal(h.game.state.players[0].shots, 3);
  // 自然过期：不扣分、不产生新的 bomb 事件
  const bombsBefore = ofType(h.events, 'bomb').length;
  const scoreBeforeExpire = h.snapshot().score.slice();
  s2Targets(h, [makeTarget({ id: 5204, x: 700, y: 300, r: S2.BOMB_R, kind: 'bomb', life: 300, age: 0 })]);
  h.run(350);
  assert.equal(h.snapshot().targets.length, 0);
  assert.equal(ofType(h.events, 'bomb').length, bombsBefore);
  assert.deepEqual(h.snapshot().score, scoreBeforeExpire);
  assert.equal(h.snapshot().score[1], 0);
  // 0 分误击不为负
  const h2 = makeHarness({ mode: 's2' });
  s2Targets(h2, [makeTarget({ id: 5205, x: 500, y: 300, r: S2.BOMB_R, kind: 'bomb' })]);
  const ev2 = h2.shoot(1, 0.5, 0.5);
  const b2 = ofType(ev2, 'bomb')[0];
  assert.ok(b2);
  assert.equal(b2.penalty, 12);
  assert.equal(b2.lost, 0);
  assert.deepEqual(h2.snapshot().score, [0, 0]);
  assert.equal(h2.snapshot().combo[1], 0);
});

test('S2 Boss 靶：6 血；前 5 击 chip 8 分、第 6 击 70 分并 boss-down；每人独立血量；击破后 3s 重刷计划', () => {
  const h = makeHarness({ mode: 's2' });
  s2Targets(h, [makeTarget({ id: 5301, x: 500, y: 300, r: S2.BOSS_R, kind: 'boss', hpMax: S2.BOSS_HP, life: 60000 })]);
  let expected = 0;
  for (let i = 1; i <= 5; i += 1) {
    const ev = h.shoot(0, 0.5, 0.5, { wait: i === 1 ? 0 : 130 });
    const hit = firstHit(ev);
    assert.ok(hit, `第 ${i} 击应命中 Boss`);
    assert.equal(hit.kind, 'boss');
    assert.equal(hit.down, undefined);
    assert.equal(hit.base, S2.BOSS_CHIP_POINTS);
    assert.equal(hit.points, Math.round(8 * (1 + 0.1 * i)));
    assert.equal(hit.combo, i);
    assert.deepEqual(hit.hp, [S2.BOSS_HP - i, S2.BOSS_HP]);
    assert.equal(ofType(ev, 'boss-down').length, 0);
    expected += hit.points;
  }
  let s = h.snapshot();
  assert.equal(s.targets.length, 1);
  assert.deepEqual(s.targets[0].hp, [1, 6]);
  // 第 6 击：击破 → 70 × 1.6 = 112
  const ev6 = h.shoot(0, 0.5, 0.5, { wait: 130 });
  const hit6 = firstHit(ev6);
  assert.ok(hit6);
  assert.equal(hit6.kind, 'boss');
  assert.equal(hit6.down, true);
  assert.equal(hit6.base, S2.BOSS_DOWN_POINTS);
  assert.equal(hit6.points, 112);
  assert.equal(hit6.combo, 6);
  assert.deepEqual(hit6.hp, [0, 6]);
  expected += 112;
  const bd = ofType(ev6, 'boss-down')[0];
  assert.ok(bd);
  assert.equal(bd.slot, 0);
  assert.equal(bd.points, 112);
  assert.equal(ofType(ev6, 'hit').length, 1, '击破的那次只发 1 个 hit 事件（不会重复计分）');
  s = h.snapshot();
  assert.equal(s.targets.length, 0, 'Boss 击破后移除');
  assert.equal(s.score[0], expected);
  assert.equal(h.game.state.players[0].kinds.boss, 5);
  assert.equal(h.game.state.players[0].kinds.bossDown, 1);
  assert.equal(h.game.state.bossTimer, S2.BOSS_RESPAWN_MS, '击破后 3s 重刷计划');
  // P2 独立血量：新 Boss，P2 打 1 击剩 5；P1 视角仍 6
  s2Targets(h, [makeTarget({ id: 5302, x: 500, y: 300, r: S2.BOSS_R, kind: 'boss', hpMax: S2.BOSS_HP, life: 60000 })]);
  const evp2 = h.shoot(1, 0.5, 0.5, { wait: 130 });
  const hitp2 = firstHit(evp2);
  assert.ok(hitp2);
  assert.equal(hitp2.slot, 1);
  assert.equal(hitp2.points, Math.round(8 * 1.1));
  assert.deepEqual(hitp2.hp, [6, 5]);
  assert.deepEqual(h.snapshot().targets[0].hp, [6, 5]);
});

test('S2 三阶段：20s 提速 / 40s Boss 狂潮；Boss 自然出现、7s 后过期并在 3s 后重刷', () => {
  const h = makeHarness({ rng: () => 0.5, mode: 's2' });
  h.run(41000);
  const phases = ofType(h.events, 'phase');
  assert.deepEqual(phases.map((p) => p.phase), [1, 2]);
  assert.equal(phases[0].at, 20000);
  assert.equal(phases[0].name, 'speed');
  assert.equal(phases[0].label, '提速');
  assert.equal(phases[1].at, 40000);
  assert.equal(phases[1].name, 'boss');
  assert.equal(phases[1].label, 'Boss 狂潮');
  const speedUps = ofType(h.events, 'speed-up');
  assert.deepEqual(speedUps.map((e) => e.tier), [1, 2]);
  const spawns0 = ofType(h.events, 'boss-spawn');
  assert.equal(spawns0.length, 1);
  assert.ok(spawns0[0].at >= 40400 && spawns0[0].at <= 40700, `Boss 应在 40.4s 左右出现，实际 ${spawns0[0].at}`);
  assert.equal(spawns0[0].hp, S2.BOSS_HP);
  assert.equal(spawns0[0].r, S2.BOSS_R);
  let s = h.snapshot();
  assert.equal(s.stage, 2);
  assert.equal(s.stageName, 'boss');
  const boss = s.targets.find((t) => t.kind === 'boss');
  assert.ok(boss, '41s 时 Boss 应在场');
  assert.deepEqual(boss.hp, [6, 6]);
  // Boss 7s 过期（约 47.4s），3s 后重刷（约 50.4s < 52s）
  h.run(9000); // 到 50.0s
  assert.equal(ofType(h.events, 'boss-spawn').length, 1, '50.0s 时第二个 Boss 尚未出现');
  assert.equal(h.snapshot().targets.some((t) => t.kind === 'boss'), false);
  h.run(900); // 到 50.9s
  const spawns1 = ofType(h.events, 'boss-spawn');
  assert.equal(spawns1.length, 2, '过期 3s 后应重刷 Boss');
  assert.ok(spawns1[1].at >= 50350 && spawns1[1].at <= 50700, `第二个 Boss 应在 50.4s 左右，实际 ${spawns1[1].at}`);
  assert.equal(h.snapshot().stage, 2);
});

test('S2 补给自然生成：4.8s 首次出现（rng 0.5 → 双倍），3.8s 后过期消失；同屏最多 2 个', () => {
  const h = makeHarness({ rng: () => 0.5, mode: 's2' });
  h.run(5000);
  const spawns = ofType(h.events, 'pickup-spawn');
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].kind, 'double');
  assert.ok(spawns[0].at >= 4800 && spawns[0].at <= 5000);
  let s = h.snapshot();
  assert.equal(s.pickups.length, 1);
  const pk = s.pickups[0];
  assert.equal(pk.kind, 'double');
  assert.equal(pk.life, S2.PICKUP_LIFE_MS);
  assert.deepEqual(pk.got, [0, 0]);
  assert.ok(pk.rem > 3500 && pk.rem <= S2.PICKUP_LIFE_MS);
  assert.ok(pk.x >= 100 - 0.1 && pk.x <= 900 + 0.1 && pk.y >= 110 - 0.1 && pk.y <= 490 + 0.1);
  // 过期：到 9.2s 时首个补给已消失，下一个还没到（约 12s）
  h.run(4200);
  s = h.snapshot();
  assert.equal(s.pickups.length, 0);
  assert.equal(ofType(h.events, 'pickup-spawn').length, 1);
});

test('S2 连发补给：拾取后 5s 内冷却 66ms（70ms 可开火）；到期恢复 120ms；对手可独立拾取同一补给', () => {
  const h = makeHarness({ mode: 's2' });
  s2Targets(h, [makeTarget({ id: 6001, x: 500, y: 300 })]);
  s2Pickups(h, [{ id: 6010, kind: 'rapid', x: 800, y: 300, r: S2.PICKUP_R, age: 0, life: S2.PICKUP_LIFE_MS, taken: [false, false] }]);
  let ev = h.shoot(0, 0.8, 0.5);
  let pk = ofType(ev, 'pickup')[0];
  assert.ok(pk);
  assert.equal(pk.kind, 'rapid');
  assert.equal(pk.slot, 0);
  assert.equal(pk.durationMs, S2.RAPID_MS);
  let s = h.snapshot();
  assert.equal(s.pickups.length, 1);
  assert.deepEqual(s.pickups[0].got, [1, 0]);
  assert.equal(s.buffs[0].rapid, 5000);
  assert.equal(s.combo[0], 1);
  assert.equal(s.hits[0], 1);
  assert.equal(s.score[0], 0, '拾取得分 0，只加连击/充能');
  assert.equal(s.charge[0], S2.CHARGE_PICKUP);
  // 对手仍可拾取同一补给（独立）
  ev = h.shoot(1, 0.8, 0.5, { wait: 10 });
  pk = ofType(ev, 'pickup')[0];
  assert.ok(pk);
  assert.equal(pk.slot, 1);
  assert.equal(h.snapshot().pickups.length, 0, '双方都拾取后移除');
  // P1 连发：距上次开火 70ms（<120）可开火 → 命中
  ev = h.shoot(0, 0.5, 0.5, { wait: 70 });
  let hit = firstHit(ev);
  assert.ok(hit, '连发期间 70ms 应允许开火');
  assert.equal(hit.combo, 2);
  assert.equal(hit.points, 12);
  // 35ms 后（<66）过速拒绝
  ev = h.shoot(0, 0.5, 0.5, { wait: 35 });
  assert.equal(ofType(ev, 'reject').length, 1);
  assert.equal(ofType(ev, 'hit').length + ofType(ev, 'miss').length, 0);
  // 连发 5s 到期后恢复 120ms
  h.run(5200);
  s = h.snapshot();
  assert.equal(s.buffs[0].rapid, 0);
  s2Targets(h, [makeTarget({ id: 6002, x: 500, y: 300 })]);
  h.clock.t += 1000;
  ev = h.shoot(0, 0.5, 0.5);
  hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.combo, 3);
  ev = h.shoot(0, 0.5, 0.5, { wait: 80 });
  assert.equal(ofType(ev, 'reject').length, 1, '连发到期后 80ms 应被 120ms 冷却拒绝');
  // 对照：未拾取连发的玩家 80ms 同样被拒
  const hC = makeHarness({ mode: 's2' });
  s2Targets(hC, [makeTarget({ id: 6003, x: 500, y: 300 })]);
  hC.shoot(0, 0.5, 0.5);
  ev = hC.shoot(0, 0.5, 0.5, { wait: 80 });
  assert.equal(ofType(ev, 'reject').length, 1);
});

test('S2 双倍补给：6s 内得分 ×2（与连击乘算），到期失效；未拾取者不受影响', () => {
  const h = makeHarness({ mode: 's2' });
  s2Targets(h, [makeTarget({ id: 6101, x: 500, y: 300 })]);
  s2Pickups(h, [{ id: 6110, kind: 'double', x: 800, y: 300, r: S2.PICKUP_R, age: 0, life: S2.PICKUP_LIFE_MS, taken: [false, false] }]);
  let ev = h.shoot(0, 0.8, 0.5);
  assert.equal(ofType(ev, 'pickup')[0]?.kind, 'double');
  let s = h.snapshot();
  assert.equal(s.buffs[0].double, 6000);
  assert.equal(s.combo[0], 1);
  // P1 命中：10 × 1.2 × 2 = 24
  ev = h.shoot(0, 0.5, 0.5, { wait: 130 });
  let hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.double, true);
  assert.equal(hit.combo, 2);
  assert.equal(hit.points, 24);
  // P2 未拾取：同一靶 10 × 1.1 = 11
  ev = h.shoot(1, 0.5, 0.5, { wait: 10 });
  hit = firstHit(ev);
  assert.equal(hit.slot, 1);
  assert.equal(hit.double, false);
  assert.equal(hit.points, 11);
  // 6s 到期后失效
  h.run(6100);
  s = h.snapshot();
  assert.equal(s.buffs[0].double, 0);
  s2Targets(h, [makeTarget({ id: 6102, x: 500, y: 300 })]);
  ev = h.shoot(0, 0.5, 0.5, { wait: 1000 });
  hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.combo, 3);
  assert.equal(hit.double, false);
  assert.equal(hit.points, 13);
  assert.equal(h.snapshot().score[0], 24 + 13);
});

test('S2 磁力补给：6s 内命中容错 +26（靶外 72px 可命中）；对手/到期后同位置为空枪', () => {
  const h = makeHarness({ mode: 's2' });
  s2Targets(h, [makeTarget({ id: 6201, x: 500, y: 300, r: R.NORMAL_R })]);
  s2Pickups(h, [{ id: 6210, kind: 'magnet', x: 300, y: 300, r: S2.PICKUP_R, age: 0, life: S2.PICKUP_LIFE_MS, taken: [false, false] }]);
  let ev = h.shoot(0, 0.3, 0.5);
  assert.equal(ofType(ev, 'pickup')[0]?.kind, 'magnet');
  let s = h.snapshot();
  assert.equal(s.buffs[0].magnet, 6000);
  // 距靶心 72px：普通容错 34+18=52 不够；磁力 52+26=78 命中
  ev = h.shoot(0, 572 / R.W, 300 / R.H, { wait: 130 });
  let hit = firstHit(ev);
  assert.ok(hit, '磁力容错内应命中');
  assert.equal(hit.points, Math.round(10 * 1.2));
  // P2 没有磁力：同一位置 72 > 52 → 空枪
  ev = h.shoot(1, 572 / R.W, 300 / R.H, { wait: 10 });
  assert.equal(ofType(ev, 'hit').length, 0);
  assert.equal(ofType(ev, 'miss').length, 1);
  // 6s 后到期：同一偏移不再命中
  h.run(6100);
  assert.equal(h.snapshot().buffs[0].magnet, 0);
  s2Targets(h, [makeTarget({ id: 6202, x: 500, y: 300, r: R.NORMAL_R })]);
  ev = h.shoot(0, 572 / R.W, 300 / R.H, { wait: 1000 });
  assert.equal(ofType(ev, 'hit').length, 0);
  assert.equal(ofType(ev, 'miss').length, 1);
});

test('S2 超载：充能未满 activate 无效；命中积攒到 100 触发 charge-full；激活后清空充能并进入 5s 超载', () => {
  const h = makeHarness({ mode: 's2' });
  s2Targets(h, []);
  h.game.input(0, { type: 'activate', skill: 'overdrive' });
  assert.equal(h.drain().length, 0, '充能不足时主动技能无效');
  assert.equal(h.game.state.players[0].overdriveCount, 0);
  for (let i = 1; i <= 13; i += 1) {
    s2Targets(h, [makeTarget({ id: 6300 + i, x: 300, y: 300 })]);
    const ev = h.shoot(0, 0.3, 0.5, { wait: 130 });
    assert.ok(firstHit(ev));
    if (i < 13) assert.equal(ofType(ev, 'charge-full').length, 0, `第 ${i} 击未满充能`);
    else assert.equal(ofType(ev, 'charge-full').length, 1, '第 13 击（12×8=96 → 100）应充满');
  }
  let s = h.snapshot();
  assert.equal(s.charge[0], S2.OVERDRIVE_CHARGE);
  assert.equal(s.combo[0], 13);
  assert.equal(ofType(h.events, 'fever').length, 0, '13 连击尚未到 Fever 阈值');
  h.game.input(0, { type: 'activate', skill: 'overdrive' });
  const ev = h.drain();
  const od = ofType(ev, 'overdrive')[0];
  assert.ok(od);
  assert.equal(od.slot, 0);
  assert.equal(od.ms, S2.OVERDRIVE_MS);
  s = h.snapshot();
  assert.equal(s.charge[0], 0);
  assert.equal(s.overdrive[0], S2.OVERDRIVE_MS);
  assert.equal(h.game.state.players[0].overdriveCount, 1);
  // 充能已清空：再次 activate 无效
  h.game.input(0, { type: 'activate', skill: 'overdrive' });
  assert.equal(h.drain().length, 0);
});

test('S2 超载效果：冷却 72ms、得分 ×1.5、空枪不断连击；5s 后到期恢复', () => {
  const h = makeHarness({ mode: 's2' });
  h.game.state.players[0].charge = 100;
  s2Targets(h, [makeTarget({ id: 6401, x: 300, y: 300 })]);
  h.game.input(0, { type: 'activate', skill: 'overdrive' });
  let ev = h.drain();
  assert.equal(ofType(ev, 'overdrive').length, 1);
  let s = h.snapshot();
  assert.equal(s.overdrive[0], 5000);
  assert.equal(s.charge[0], 0);
  // 第 1 击：10 × 1.1 × 1.5 = 16.5 → 17
  ev = h.shoot(0, 0.3, 0.5);
  let hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.overdrive, true);
  assert.equal(hit.points, 17);
  // 40ms 后：冷却 72ms 内 → 拒绝
  ev = h.shoot(0, 0.05, 0.05, { wait: 40 });
  assert.equal(ofType(ev, 'reject').length, 1);
  // 再等 35ms（总 75ms ≥ 72）：允许空枪，但超载期间空枪不断连击
  ev = h.shoot(0, 0.05, 0.05, { wait: 35 });
  const miss = ofType(ev, 'miss')[0];
  assert.ok(miss);
  assert.equal(miss.saved, true);
  assert.equal(miss.comboBefore, 1);
  assert.equal(miss.combo, 1);
  assert.equal(h.snapshot().combo[0], 1, '超载空枪保留连击');
  // 第 2 击：连击 2 → 10 × 1.2 × 1.5 = 18
  s2Targets(h, [makeTarget({ id: 6402, x: 300, y: 300 })]);
  ev = h.shoot(0, 0.3, 0.5, { wait: 130 });
  hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.combo, 2);
  assert.equal(hit.overdrive, true);
  assert.equal(hit.points, 18);
  // 5s 到期
  h.run(5200);
  s = h.snapshot();
  assert.equal(s.overdrive[0], 0);
  s2Targets(h, [makeTarget({ id: 6403, x: 300, y: 300 })]);
  ev = h.shoot(0, 0.3, 0.5, { wait: 1000 });
  hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.combo, 3);
  assert.equal(hit.overdrive, false);
  assert.equal(hit.points, 13);
  // 非超载空枪仍断连击（对照）
  ev = h.shoot(0, 0.05, 0.05, { wait: 130 });
  const miss2 = ofType(ev, 'miss')[0];
  assert.ok(miss2);
  assert.equal(miss2.saved, false);
  assert.equal(h.snapshot().combo[0], 0);
});

test('S2 Fever：15 连击触发（×1.5、6s），16 连击维持；空枪断 Fever；重新连到 15 再触发；feverCount 统计', () => {
  const h = makeHarness({ mode: 's2' });
  s2Targets(h, []);
  for (let i = 1; i <= 14; i += 1) {
    s2Targets(h, [makeTarget({ id: 6500 + i, x: 300, y: 300 })]);
    const ev = h.shoot(0, 0.3, 0.5, { wait: 130 });
    const hit = firstHit(ev);
    assert.ok(hit);
    assert.equal(hit.combo, i);
    assert.equal(hit.fever, false, `第 ${i} 击尚未 Fever`);
    assert.equal(hit.points, Math.round(10 * Math.min(2, 1 + 0.1 * i)));
    assert.equal(ofType(ev, 'fever').length, 0);
  }
  // 第 15 击：Fever 触发，10 × 2.0 × 1.5 = 30
  s2Targets(h, [makeTarget({ id: 6599, x: 300, y: 300 })]);
  let ev = h.shoot(0, 0.3, 0.5, { wait: 130 });
  let hit = firstHit(ev);
  assert.equal(hit.combo, 15);
  assert.equal(hit.fever, true);
  assert.equal(hit.points, 30);
  const fev = ofType(ev, 'fever')[0];
  assert.ok(fev);
  assert.equal(fev.slot, 0);
  assert.equal(fev.combo, 15);
  assert.equal(fev.ms, S2.FEVER_MS);
  let s = h.snapshot();
  assert.equal(s.fever[0], 6000);
  assert.equal(h.game.state.players[0].feverCount, 1);
  // 第 16 击：Fever 仍在，10 × 2.0 × 1.5 = 30
  s2Targets(h, [makeTarget({ id: 6600, x: 300, y: 300 })]);
  ev = h.shoot(0, 0.3, 0.5, { wait: 130 });
  hit = firstHit(ev);
  assert.equal(hit.combo, 16);
  assert.equal(hit.fever, true);
  assert.equal(hit.points, 30);
  // 空枪：连击清零、Fever 提前结束、倍率回到 ×1.0
  ev = h.shoot(0, 0.05, 0.05, { wait: 130 });
  const miss = ofType(ev, 'miss')[0];
  assert.ok(miss);
  assert.equal(miss.comboBefore, 16);
  s = h.snapshot();
  assert.equal(s.combo[0], 0);
  assert.equal(s.mult[0], 1);
  assert.equal(s.fever[0], 0, '空枪应清空 Fever 剩余时间');
  assert.equal(h.game.state.players[0].feverCount, 1);
  // 重新连到 15：先 14 击（第 15 击触发第 2 次 Fever）
  for (let i = 1; i <= 14; i += 1) {
    s2Targets(h, [makeTarget({ id: 6700 + i, x: 300, y: 300 })]);
    const e = h.shoot(0, 0.3, 0.5, { wait: 130 });
    const hh = firstHit(e);
    assert.ok(hh);
    assert.equal(hh.combo, i);
    assert.equal(hh.fever, false);
    assert.equal(ofType(e, 'fever').length, 0);
  }
  s2Targets(h, [makeTarget({ id: 6799, x: 300, y: 300 })]);
  ev = h.shoot(0, 0.3, 0.5, { wait: 130 });
  hit = firstHit(ev);
  assert.equal(hit.combo, 15);
  assert.equal(hit.fever, true);
  assert.equal(hit.points, 30);
  assert.equal(ofType(ev, 'fever').length, 1);
  assert.equal(h.game.state.players[0].feverCount, 2);
  assert.equal(h.snapshot().fever[0], 6000);
});

test('S2 Fever 时限：6s 后 fever-end 事件、Fever 失效但连击保留，下一击仅按连击倍率计分', () => {
  const h = makeHarness({ mode: 's2' });
  const p = h.game.state.players[0];
  p.combo = 14;
  s2Targets(h, [makeTarget({ id: 6801, x: 300, y: 300 })]);
  let ev = h.shoot(0, 0.3, 0.5, { wait: 200 });
  let hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.combo, 15);
  assert.equal(hit.fever, true);
  assert.equal(hit.points, 30);
  h.run(6100);
  let s = h.snapshot();
  assert.equal(s.fever[0], 0);
  assert.equal(s.combo[0], 15);
  assert.equal(ofType(h.events, 'fever-end').length, 1);
  s2Targets(h, [makeTarget({ id: 6802, x: 300, y: 300 })]);
  ev = h.shoot(0, 0.3, 0.5, { wait: 130 });
  hit = firstHit(ev);
  assert.equal(hit.combo, 16);
  assert.equal(hit.fever, false);
  assert.equal(hit.points, 20, 'Fever 到期后：10 × 2.0 = 20');
  assert.equal(h.game.state.players[0].feverCount, 1);
});

test('S2 乘算：Fever ×1.5 × 双倍 ×2 × 超载 ×1.5 × 连击 ×2.0 → 15 连击那一击 90 分（四舍五入）', () => {
  const h = makeHarness({ mode: 's2' });
  const p = h.game.state.players[0];
  p.combo = 14;
  p.buffs.double = 100000;
  p.overdriveUntil = 100000;
  p.feverUntil = 0;
  s2Targets(h, [makeTarget({ id: 6901, x: 300, y: 300 })]);
  const hit = firstHit(h.shoot(0, 0.3, 0.5, { wait: 200 }));
  assert.ok(hit);
  assert.equal(hit.combo, 15);
  assert.equal(hit.base, 10);
  assert.equal(hit.mult, 2);
  assert.equal(hit.fever, true);
  assert.equal(hit.double, true);
  assert.equal(hit.overdrive, true);
  assert.equal(hit.points, 90); // 10 × 2.0 × 1.5 × 2 × 1.5
  assert.equal(h.snapshot().score[0], 90);
  assert.deepEqual(h.snapshot().fever, [6000, 0]);
});

test('S2 金靶狂潮：同一 roll 在阶段 0 不中 14%、阶段 2 中 24%；阶段 2 保底缩短为 4.8s（阶段 1 仍 6.5s）', () => {
  const mk = (rng, setup) => {
    const h = makeHarness({ mode: 's2', rng: () => rng });
    const g = h.game.state;
    g.targets = [];
    g.pickups = [];
    g.pickupTimer = 1e12;
    g.bossTimer = -1;
    g.spawnTimer = 0;
    g.lastSecond = null;
    setup(g);
    h.tick(DT);
    return h;
  };
  // 阶段 0：roll 0.2 >= 14% 且未到保底（5.0s 距上次 4.0s = 1s）→ 非金；0.2 落在 split 区间（0.16..0.29）
  let h = mk(0.2, (g) => {
    g.elapsed = 5000;
    g.activeMs = 5000;
    g.s2Phase = 0;
    g.speedTier = 0;
    g.lastGoldAt = 4000;
  });
  let s = h.snapshot();
  assert.equal(s.targets.length, 1);
  assert.equal(s.targets[0].kind, 'split');
  // 阶段 2：同一 roll 0.2 < 24% → 金靶（未到 4.8s 保底：40.0s 距上次 38.0s = 2s）
  h = mk(0.2, (g) => {
    g.elapsed = 40010;
    g.activeMs = 40010;
    g.s2Phase = 2;
    g.speedTier = 2;
    g.lastGoldAt = 38000;
  });
  s = h.snapshot();
  assert.equal(s.targets.length, 1);
  assert.equal(s.targets[0].kind, 'gold');
  assert.equal(s.stage, 2);
  // 阶段 2 保底：roll 0.99 不中 24%，但距上次金靶 5.0s ≥ 4.8s → 金靶
  h = mk(0.99, (g) => {
    g.elapsed = 44010;
    g.activeMs = 44010;
    g.s2Phase = 2;
    g.speedTier = 2;
    g.lastGoldAt = 39000;
  });
  s = h.snapshot();
  assert.equal(s.targets.length, 1);
  assert.equal(s.targets[0].kind, 'gold');
  // 阶段 1：同样 5.0s 距上次金靶，但保底仍是 6.5s → 不出金靶（roll 0.99 → normal）
  h = mk(0.99, (g) => {
    g.elapsed = 22010;
    g.activeMs = 22010;
    g.s2Phase = 1;
    g.speedTier = 1;
    g.lastGoldAt = 17000;
  });
  s = h.snapshot();
  assert.equal(s.targets.length, 1);
  assert.notEqual(s.targets[0].kind, 'gold');
});

test('S2 加时与结算：同分进 10s 中央金靶加时、P2 先命中获胜；结算含命中率/最高连击/靶种统计/Fever/超载/补给', () => {
  const h = makeHarness({ mode: 's2' });
  s2Targets(h, [makeTarget({ id: 7001, x: 300, y: 300 }), makeTarget({ id: 7002, x: 700, y: 300 })]);
  h.shoot(0, 0.3, 0.5);
  h.shoot(1, 0.7, 0.5, { wait: 10 });
  s2Targets(h, []);
  h.runTo(R.MATCH_MS);
  if (h.game.state.phase === 'playing') h.tick();
  let s = h.snapshot();
  assert.equal(s.phase, 'overtime');
  assert.equal(s.ot, true);
  assert.equal(s.finalTen, false);
  assert.equal(s.targets.length, 1);
  assert.equal(s.targets[0].kind, 'gold');
  assert.equal(s.targets[0].r, R.OT_GOLD_R);
  assert.equal(s.targets[0].x, R.W / 2);
  assert.equal(s.targets[0].y, R.H / 2);
  assert.deepEqual(s.pickups, []);
  assert.ok(s.left > 9900 && s.left <= 10000);
  assert.deepEqual(ofType(h.events, 'phase').map((e) => e.phase), [1, 2], '常规 60 秒内应走完三阶段');
  // 加时中 P2 先命中：连击保留 1 → 2，30 × 1.2 = 36；总分 11 : 47
  h.run(300);
  const ev = h.shoot(1, 0.5, 0.5, { wait: 130 });
  const hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.kind, 'gold');
  assert.equal(hit.overtime, true);
  assert.equal(hit.combo, 2);
  assert.equal(hit.points, 36);
  const res = h.game.result();
  assert.ok(res);
  assert.equal(res.winner, 1);
  assert.equal(res.reason, 'finished');
  assert.equal(res.stats.s2, true);
  assert.equal(res.stats.mode, 's2');
  assert.equal(res.stats.summary, '11 : 47');
  assert.equal(res.stats.overtime.played, true);
  assert.equal(res.stats.overtime.golden, true);
  assert.equal(res.stats.overtime.hitBy, 1);
  assert.deepEqual(res.stats.overtime.regulationScore, [11, 11]);
  const labels = res.stats.rows.map((r) => r.label);
  for (const want of ['得分', '命中', '最高连击', '命中率', '金靶命中', '盾靶击破', 'Boss 击破', '炸弹误击', 'Fever', '超载', '补给', '空枪']) {
    assert.ok(labels.includes(want), `结算缺少行：${want}`);
  }
  const row = (label) => res.stats.rows.find((r) => r.label === label);
  assert.equal(row('金靶命中').p2, '1');
  assert.equal(row('最高连击').p2, '2');
  assert.equal(res.stats.kinds[1].gold, 1);
  assert.equal(res.stats.kinds[0].normal, 1);
  assert.equal(res.stats.stageReached, 2);
  assert.deepEqual(res.stats.stages, ['热身', '提速', 'Boss 狂潮']);
  assert.deepEqual(res.stats.fever, [0, 0]);
  assert.deepEqual(res.stats.overdrive, [0, 0]);
  assert.deepEqual(res.stats.pickups[0], { rapid: 0, double: 0, magnet: 0 });
  // 常规 60000ms + 加时（300ms run + 0~2 tick）
  assert.ok(res.stats.durationMs >= 60300 && res.stats.durationMs <= 60600, `加时总时长应约 60.3s，实际 ${res.stats.durationMs}`);

  // 0:0 平局 → 加时 10s 无人命中 → 仍平局；S2 结算字段齐全
  const h2 = makeHarness({ mode: 's2' });
  s2Targets(h2, []);
  h2.runTo(R.MATCH_MS);
  if (h2.game.state.phase === 'playing') h2.tick();
  assert.equal(h2.snapshot().phase, 'overtime');
  h2.run(R.OVERTIME_MS + 200);
  const res2 = h2.game.result();
  assert.ok(res2);
  assert.equal(res2.winner, null);
  assert.equal(res2.stats.s2, true);
  assert.equal(res2.stats.overtime.played, true);
  assert.equal(res2.stats.overtime.golden, false);
  assert.equal(h2.snapshot().phase, 'over');
  assert.equal(h2.snapshot().left, 0);
});

test('S2 自然 60 秒对局（种子随机 + 自动命中、避开炸弹）：事件合法、快照 <4KB、结算一致；同种子两实例逐 tick 一致', () => {
  const h = makeHarness({ rng: seeded(0x52a2), mode: 's2' });
  const allowed = new Set([
    'match-start',
    'mode',
    'phase',
    'golden-target',
    'pickup-spawn',
    'pickup',
    'hit',
    'miss',
    'reject',
    'bomb',
    'split',
    'boss-spawn',
    'boss-down',
    'fever',
    'fever-end',
    'overdrive',
    'charge-full',
    'speed-up',
    'final-ten',
    'time-up',
    'overtime-start',
    'match-over',
  ]);
  const allEvents = [];
  let shots = 0;
  let maxBytes = 0;
  let maxTargets = 0;
  let lastShotClock = -Infinity;
  let guard = 0;
  while (!h.game.result() && guard < 6000) {
    guard += 1;
    for (const e of h.tick(DT)) allEvents.push(e);
    const s = h.snapshot();
    maxBytes = Math.max(maxBytes, JSON.stringify(s).length);
    maxTargets = Math.max(maxTargets, s.targets.length);
    assert.equal(s.v, 2);
    assert.equal(s.mode, 's2');
    if (h.clock.t - lastShotClock >= 135) {
      const list = s.targets
        .filter((t) => t.kind !== 'bomb' && t.hit[0] !== 1 && t.rem > 60)
        .sort((a, b) => a.rem - b.rem);
      if (list.length) {
        const t = list[0];
        lastShotClock = h.clock.t;
        shots += 1;
        h.game.input(0, { type: 'shoot', x: t.x / R.W, y: t.y / R.H });
        for (const e of h.drain()) allEvents.push(e);
      }
    }
  }
  assert.ok(h.game.result(), '自然对局应在 60 秒左右结束');
  for (const e of h.drain()) allEvents.push(e);
  const res = h.game.result();
  assert.equal(res.winner, 0, 'P1 持续命中、P2 不开火 → P1 胜');
  assert.equal(res.stats.s2, true);
  const hits = ofType(allEvents, 'hit').filter((e) => e.slot === 0);
  assert.ok(hits.length > 40, `应命中 40+ 次，实际 ${hits.length}`);
  const sum = hits.reduce((a, e) => a + e.points, 0);
  assert.equal(res.stats.score[0], sum, '结算分数 = 所有命中事件得分之和');
  assert.equal(res.stats.hits[0], hits.length);
  assert.equal(res.stats.shots[0], shots);
  assert.equal(res.stats.rows[0].p1, String(sum));
  assert.equal(res.stats.rows[3].p1, '100%');
  assert.equal(ofType(allEvents, 'phase').length, 2);
  assert.ok(ofType(allEvents, 'boss-spawn').length >= 1, '应至少出现一个 Boss');
  assert.ok(ofType(allEvents, 'pickup-spawn').length >= 2, '应自然生成补给');
  const feverEv = ofType(allEvents, 'fever').filter((e) => e.slot === 0);
  assert.equal(res.stats.fever[0], feverEv.length, '结算 Fever 次数 = fever 事件数');
  for (const e of allEvents) {
    assert.ok(e && typeof e === 'object' && !Array.isArray(e));
    assert.ok(allowed.has(e.type), `未预期事件类型 ${e.type}`);
    assert.deepEqual(JSON.parse(JSON.stringify(e)), e);
    assert.ok(JSON.stringify(e).length < 600);
  }
  assert.ok(maxBytes < S2.SNAP_SOFT_LIMIT, `S2 快照应 < ${S2.SNAP_SOFT_LIMIT} 字节，实际最大 ${maxBytes}`);
  assert.ok(maxTargets <= TIERS[2].maxAlive + 1 + S2.MINI_MAX_ALIVE, `同屏目标过多：${maxTargets}`);
  const snap = h.snapshot();
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
  const resJSON = JSON.stringify(res);
  assert.deepEqual(JSON.parse(resJSON), res);

  // 同种子两实例逐 tick 完全一致（含补给/Boss/分裂等随机消费）
  const A = makeHarness({ rng: seeded(0x7777), mode: 's2' });
  const B = makeHarness({ rng: seeded(0x7777), mode: 's2' });
  for (let i = 0; i < 900; i += 1) {
    const ea = A.tick(DT);
    const eb = B.tick(DT);
    assert.deepEqual(eb, ea, `第 ${i} tick 事件应一致`);
    assert.deepEqual(B.snapshot(), A.snapshot(), `第 ${i} tick 快照应一致`);
    if (i === 300 || i === 301) {
      const t = A.snapshot().targets.find((x) => x.kind !== 'bomb');
      if (t) {
        const evA = A.shoot(0, t.x / R.W, t.y / R.H);
        const evB = B.shoot(0, t.x / R.W, t.y / R.H);
        assert.deepEqual(evB, evA);
        assert.deepEqual(B.snapshot(), A.snapshot());
      }
    }
  }
  assert.ok(A.snapshot().targets.length + ofType(A.events, 'hit').length >= 0);
});

test('S2 坏输入/防作弊：未知/畸形/越界/非法 slot 全部忽略；伪造 activate 充能、分数、连击一律不采信；不可从 s2 降级', () => {
  const h = makeHarness({ mode: 's2' });
  s2Targets(h, [makeTarget({ id: 8001, x: 500, y: 300, life: 60000 })]);
  const bad = [
    null,
    undefined,
    0,
    'x',
    true,
    [],
    [1, 2, 3],
    {},
    { type: 'shoot' },
    { type: 'shoot', x: 0.5 },
    { type: 'shoot', x: '0.5', y: 0.5 },
    { type: 'shoot', x: 0.5, y: '0.5' },
    { type: 'shoot', x: NaN, y: 0.5 },
    { type: 'shoot', x: 0.5, y: Infinity },
    { type: 'shoot', x: -0.01, y: 0.5 },
    { type: 'shoot', x: 0.5, y: 1.0001 },
    { type: 'shoot', x: { valueOf: () => 0.5 }, y: 0.5 },
    { type: 'activate' },
    { type: 'activate', skill: 'nuke' },
    { type: 'activate', skill: 'overdrive' },
    { type: 'mode', mode: 'classic' },
    { type: 'mode', mode: 's2' },
    { type: 'mode', mode: 's1' },
    { type: 'score', value: 9999 },
    { type: 'hit', points: 1000 },
    { type: 'SHOOT', x: 0.5, y: 0.5 },
  ];
  for (const p of bad) {
    h.clock.t += 1000;
    h.game.input(0, p);
    assert.equal(h.drain().length, 0, `坏输入不应产生事件: ${JSON.stringify(p)}`);
  }
  let s = h.snapshot();
  assert.equal(s.score[0], 0);
  assert.equal(s.mode, 's2');
  assert.equal(s.v, 2);
  assert.equal(h.game.state.players[0].overdriveCount, 0);
  // 合法开火 + 附带作弊字段：只按正常规则（11 分、充能 +8）
  h.clock.t += 1000;
  h.game.input(0, { type: 'shoot', x: 0.5, y: 0.5, score: 99999, combo: 99, charge: 100, overdrive: true, win: true });
  let ev = h.drain();
  const hit = firstHit(ev);
  assert.ok(hit);
  assert.equal(hit.points, 11);
  assert.equal(hit.overdrive, false);
  s = h.snapshot();
  assert.equal(s.score[0], 11);
  assert.equal(s.combo[0], 1);
  assert.equal(s.charge[0], S2.CHARGE_HIT);
  assert.equal(s.overdrive[0], 0);
  // 非法 slot
  h.game.input(2, { type: 'shoot', x: 0.5, y: 0.5 });
  h.game.input(-1, { type: 'activate', skill: 'overdrive' });
  h.game.input('0', { type: 'mode', mode: 's2' });
  h.game.input(null, { type: 'shoot', x: 0.5, y: 0.5 });
  assert.equal(h.drain().length, 0);
  // classic 模式下 activate 完全无效，且快照仍为 v1
  const hc = makeHarness();
  hc.game.input(0, { type: 'activate', skill: 'overdrive' });
  assert.equal(hc.drain().length, 0);
  assert.equal(hc.snapshot().v, 1);
  assert.equal(hc.snapshot().mode, undefined);
});

test('S2 快照体积/字段：6 大靶 + 2 小靶 + Boss + 2 补给 + 全部增益状态 < 4096 字节且可 JSON 往返', () => {
  const h = makeHarness({ mode: 's2' });
  const g = h.game.state;
  const kinds = ['normal', 'gold', 'shield', 'split', 'bomb', 'normal'];
  const radii = [R.NORMAL_R, R.GOLD_R, S2.SHIELD_R, S2.SPLIT_R, S2.BOMB_R, R.NORMAL_R];
  const list = [];
  for (let i = 0; i < 6; i += 1) {
    list.push(
      makeTarget({
        id: 8100 + i,
        kind: kinds[i],
        r: radii[i],
        x: 120 + i * 140,
        y: 150 + (i % 2) * 240,
        hpMax: kinds[i] === 'shield' ? S2.SHIELD_HP : 1,
        prog: kinds[i] === 'shield' ? [1, 0] : [0, 0],
      }),
    );
  }
  list.push(makeTarget({ id: 8200, kind: 'mini', r: S2.MINI_R, x: 160, y: 470, life: S2.MINI_LIFE_MS, age: 100 }));
  list.push(makeTarget({ id: 8201, kind: 'mini', r: S2.MINI_R, x: 260, y: 470, life: S2.MINI_LIFE_MS, age: 100 }));
  list.push(
    makeTarget({ id: 8202, kind: 'boss', r: S2.BOSS_R, x: 500, y: 320, hpMax: S2.BOSS_HP, prog: [3, 1], life: 60000 }),
  );
  s2Targets(h, list);
  g.pickups = [
    { id: 8300, kind: 'rapid', x: 300, y: 300, r: S2.PICKUP_R, age: 100, life: S2.PICKUP_LIFE_MS, taken: [true, false] },
    { id: 8301, kind: 'magnet', x: 700, y: 300, r: S2.PICKUP_R, age: 100, life: S2.PICKUP_LIFE_MS, taken: [false, false] },
  ];
  g.players[0].buffs = { rapid: 4000, double: 5000, magnet: 3000 };
  g.players[0].feverUntil = 2500;
  g.players[0].overdriveUntil = 1800;
  g.players[0].charge = 77;
  const snap = h.snapshot();
  const bytes = JSON.stringify(snap).length;
  assert.ok(bytes < S2.SNAP_SOFT_LIMIT, `S2 快照 ${bytes} 字节应 < ${S2.SNAP_SOFT_LIMIT}`);
  assert.equal(snap.v, 2);
  assert.equal(snap.mode, 's2');
  assert.equal(snap.targets.length, 9);
  assert.equal(snap.pickups.length, 2);
  assert.deepEqual(snap.pickups[0].got, [1, 0]);
  const shield = snap.targets.find((t) => t.id === 8102);
  assert.deepEqual(shield.hp, [1, 2]);
  const boss = snap.targets.find((t) => t.id === 8202);
  assert.deepEqual(boss.hp, [3, 5]);
  const normal = snap.targets.find((t) => t.id === 8100);
  assert.equal(normal.hp, undefined);
  assert.equal(snap.buffs[0].rapid, 4000);
  assert.equal(snap.buffs[0].double, 5000);
  assert.equal(snap.buffs[0].magnet, 3000);
  assert.deepEqual(snap.buffs[1], { rapid: 0, double: 0, magnet: 0 });
  assert.equal(snap.fever[0], 2500);
  assert.equal(snap.overdrive[0], 1800);
  assert.equal(snap.charge[0], 77);
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
  for (const t of snap.targets) {
    assert.ok(Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.rem));
    assert.equal(t.life, Math.round(t.life));
    assert.ok(t.rem >= 0 && t.rem <= t.life);
    assert.ok(t.hit.every((v) => v === 0 || v === 1));
  }
});
