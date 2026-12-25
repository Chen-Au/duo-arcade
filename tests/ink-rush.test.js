// 墨潮对决 INK RUSH — 服务端规则单元测试（node:test，直接 import 插件，不依赖真实计时器）
import test from 'node:test';
import assert from 'node:assert/strict';
import plugin, {
  INK_RUSH_RULES as R,
  INK_RUSH_MAPS as MAPS,
  INK_RUSH_WEAPONS as WEAPONS,
  INK_RUSH_CORE as CORE_RULES,
  INK_RUSH_CHAIN as CHAIN_RULES,
} from '../server/games/ink-rush.js';

const DT = 1000 / plugin.tickRate; // 33.333ms，与服务器 game loop 一致
const PAINTABLE = R.paintableCells;
const EARLY_CELLS = R.earlyWinCells;
const TOTAL_CELLS = R.grid.w * R.grid.h;

function makeGame() {
  return plugin.create({
    players: [
      { slot: 0, name: '珊瑚' },
      { slot: 1, name: '电青' },
    ],
    startAt: 1_800_000_000_000,
    now: () => 1_800_000_000_000,
    rng: () => 0.5,
  });
}

function tickN(g, n, collect) {
  let res = null;
  for (let i = 0; i < n; i += 1) {
    g.tick(DT);
    const evs = g.events();
    if (collect) collect.push(...evs);
    if (!res) res = g.result();
  }
  return res;
}

function tickUntilEvent(g, type, maxTicks = 600, collect = []) {
  for (let i = 0; i < maxTicks; i += 1) {
    g.tick(DT);
    const evs = g.events();
    collect.push(...evs);
    const found = evs.find((e) => e.type === type);
    if (found) return { event: found, ticks: i + 1 };
    const r = g.result();
    if (r) return { event: null, result: r, ticks: i + 1 };
  }
  return { event: null, ticks: maxTicks };
}

function decodeGrid(snap) {
  const buf = Buffer.from(snap.grid, 'base64');
  const cells = new Uint8Array(snap.gw * snap.gh);
  for (let i = 0; i < cells.length; i += 1) {
    cells[i] = (buf[i >> 2] >> ((i & 3) * 2)) & 3;
  }
  return cells;
}

function tally(cells) {
  const out = { empty: 0, p1: 0, p2: 0, obstacle: 0 };
  for (const v of cells) {
    if (v === 0) out.empty += 1;
    else if (v === 1) out.p1 += 1;
    else if (v === 2) out.p2 += 1;
    else if (v === 3) out.obstacle += 1;
  }
  return out;
}

function cellAt(cells, x, y) {
  const i = Math.floor(x / R.grid.cell);
  const j = Math.floor(y / R.grid.cell);
  return cells[j * R.grid.w + i];
}

function pct(count) {
  return Math.floor((count / PAINTABLE) * 1000 + 1e-9) / 10;
}

function hitObstacle(x, y, pad = 0) {
  return R.obstacles.some(
    (o) => x > o.x - pad && x < o.x + o.w + pad && y > o.y - pad && y < o.y + o.h + pad,
  );
}

// 点到掩体矩形的最短距离（用于校验玩家圆形碰撞体没有嵌进掩体）
function distToObstacles(x, y) {
  let best = Infinity;
  for (const o of R.obstacles) {
    const dx = Math.max(o.x - x, 0, x - (o.x + o.w));
    const dy = Math.max(o.y - y, 0, y - (o.y + o.h));
    best = Math.min(best, Math.hypot(dx, dy));
  }
  return best;
}

// 一个确定性的“绕场喷墨”bot：用于验证 65% 提前胜确实可达
function orbitBot(g, slot, tick) {
  const t = tick / 30;
  const snap = g.snapshot();
  const me = snap.players[slot];
  // 先按 P1 的轨迹算目标，P2 取 180° 中心对称点（保证两侧完全公平）
  const ang = t * 0.9;
  let tx = 800 + Math.cos(ang) * 560;
  let ty = 500 + Math.sin(ang * 1.7) * 360;
  let aim = Math.atan2(500 - me.y, 800 - me.x) + Math.sin(t * 3.1) * 0.6;
  if (slot === 1) {
    tx = 1600 - tx;
    ty = 1000 - ty;
    aim += Math.PI;
  }
  const dx = tx - me.x;
  const dy = ty - me.y;
  const len = Math.hypot(dx, dy) || 1;
  g.input(slot, { type: 'move', x: dx / len, y: dy / len });
  g.input(slot, { type: 'aim', a: aim });
  g.input(slot, { type: 'shoot', on: true });
  if (tick % 90 === 10) g.input(slot, { type: 'dash' });
}

// ---------------------------------------------------------------------------

test('契约：插件元信息、实例接口与初始快照', () => {
  assert.equal(plugin.id, 'ink-rush');
  assert.equal(plugin.title, '墨潮对决');
  assert.equal(plugin.tickRate, 30);
  assert.equal(typeof plugin.create, 'function');

  const g = makeGame();
  for (const fn of ['input', 'tick', 'snapshot', 'events', 'result']) {
    assert.equal(typeof g[fn], 'function', `缺少 ${fn}()`);
  }
  assert.equal(g.result(), null, '开局 result() 必须为 null');
  assert.deepEqual(g.events(), [], '开局没有事件');

  const s = g.snapshot();
  assert.equal(s.time, 0);
  assert.equal(s.left, 60000);
  assert.equal(s.phase, 'play');
  assert.equal(s.gw, 64);
  assert.equal(s.gh, 40);
  assert.equal(s.paintable, PAINTABLE);
  assert.equal(s.bullets.length, 0);
  assert.equal(s.players.length, 2);
  assert.equal(s.players[0].a, 0);
  assert.equal(s.players[0].x, R.spawn[0].x);
  assert.equal(s.players[0].y, R.spawn[0].y);
  assert.equal(s.players[1].x, R.spawn[1].x);
  assert.equal(s.players[1].y, R.spawn[1].y);
  assert.ok(Math.abs(s.players[1].a - Math.PI) < 0.001, 'P2 初始朝左');
  assert.equal(s.bspeed, R.fire.bulletSpeed);

  // 网格：base64 + 2bit/格 压缩，64×40=2560 格 → 640 字节 → 856 字符
  assert.equal(s.grid.length, 856);
  assert.equal(Buffer.from(s.grid, 'base64').length, 640);
  const cells = decodeGrid(s);
  assert.equal(cells.length, TOTAL_CELLS);
  assert.equal(cells.length, 2560);
  const t = tally(cells);
  assert.equal(t.obstacle, 96, '两块对称掩体共 96 格');
  assert.equal(t.empty + t.p1 + t.p2, PAINTABLE);
  assert.equal(PAINTABLE, 2464);
  assert.equal(t.p1, t.p2, '双方出生墨量对称');
  assert.ok(t.p1 > 5, '出生点各有一小滩墨');
  assert.deepEqual(s.counts, [t.p1, t.p2]);
  assert.deepEqual(s.coverage, [pct(t.p1), pct(t.p2)]);
  assert.equal(cellAt(cells, 800, 275), 3, '上方掩体');
  assert.equal(cellAt(cells, 800, 725), 3, '下方掩体');
  assert.equal(cellAt(cells, 800, 500), 0, '中线空着');
  assert.equal(cellAt(cells, 260, 500), 1, 'P1 出生墨');
  assert.equal(cellAt(cells, 1340, 500), 2, 'P2 出生墨');

  // 必须是可 JSON 序列化对象，且开局快照很小
  const round = JSON.parse(JSON.stringify(s));
  assert.deepEqual(round, s);
  assert.ok(JSON.stringify(s).length < 2500, `快照过大: ${JSON.stringify(s).length}`);
});

test('移动：速度、八方向归一化、边界钳制、掩体碰撞', () => {
  // 直线 1 秒
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: 1, y: 0 });
    tickN(g, 30);
    const p = g.snapshot().players[0];
    assert.ok(Math.abs(p.x - (260 + R.moveSpeed)) < 0.6, `x=${p.x}`);
    assert.ok(Math.abs(p.y - 500) < 0.01);
  }
  // 斜向不加速：输入 (1,1) 归一化到 45°，1 秒总位移 ≈ 310
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: 1, y: 1 });
    tickN(g, 30);
    const p = g.snapshot().players[0];
    const dx = p.x - 260;
    const dy = p.y - 500;
    assert.ok(Math.abs(Math.hypot(dx, dy) - R.moveSpeed) < 0.8, `dist=${Math.hypot(dx, dy)}`);
    assert.ok(Math.abs(Math.abs(dx) - Math.abs(dy)) < 0.5, '45° 方向');
  }
  // 边界钳制：玩家半径 26
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: -1, y: 0 });
    g.input(1, { type: 'move', x: 1, y: 0 });
    tickN(g, 90);
    let s = g.snapshot();
    assert.equal(s.players[0].x, 26, '左墙');
    assert.equal(s.players[1].x, 1574, '右墙');
    g.input(0, { type: 'move', x: 0, y: -1 });
    g.input(1, { type: 'move', x: 0, y: 1 });
    tickN(g, 100);
    s = g.snapshot();
    assert.equal(s.players[0].y, 26, '上墙');
    assert.equal(s.players[1].y, 974, '下墙');
  }
  // 掩体碰撞：从 (800,500) 向上走，会被上方掩体（y 200..350）挡在 y=376
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: 1, y: 0 });
    tickN(g, 52); // x ≈ 797.3
    g.input(0, { type: 'move', x: 0, y: -1 });
    tickN(g, 60);
    const p = g.snapshot().players[0];
    assert.ok(p.x > 760 && p.x < 840, `x=${p.x}`);
    assert.ok(Math.abs(p.y - (350 + R.playerRadius)) < 0.6, `应被挡在 y≈376，实际 ${p.y}`);
  }
  // 玩家互推：两人相向而行，不会重叠
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: 1, y: 0 });
    g.input(1, { type: 'move', x: -1, y: 0 });
    tickN(g, 120);
    const [a, b] = g.snapshot().players;
    assert.ok(b.x - a.x >= R.playerRadius * 2 - 0.3, `间距 ${b.x - a.x}`);
    assert.ok(Math.abs(a.y - 500) < 0.01 && Math.abs(b.y - 500) < 0.01);
  }
});

test('输入校验：坏数据与越界值不崩溃、不瞬移、不产生效果', () => {
  const g = makeGame();
  const bad = [
    null,
    undefined,
    'move',
    42,
    [],
    {},
    { type: 'teleport', x: 800, y: 500 },
    { type: 'move', x: NaN, y: 0 },
    { type: 'move', x: Infinity, y: 0 },
    { type: 'move', x: '1', y: 0 },
    { type: 'move', y: 1 },
    { type: 'aim', a: NaN },
    { type: 'aim', a: Infinity },
    { type: 'aim', a: '0' },
    { type: 'shoot', on: 'true' },
    { type: 'shoot', on: 1 },
    { type: 'shoot' },
    { type: 'shoot', on: null },
  ];
  for (const payload of bad) {
    assert.doesNotThrow(() => g.input(0, payload));
  }
  assert.doesNotThrow(() => g.input(2, { type: 'move', x: 1, y: 0 }));
  assert.doesNotThrow(() => g.input(-1, { type: 'move', x: 1, y: 0 }));
  assert.doesNotThrow(() => g.input('0', { type: 'move', x: 1, y: 0 }));
  tickN(g, 30);
  let s = g.snapshot();
  assert.equal(s.players[0].x, 260, '非法输入不应移动');
  assert.equal(s.players[0].y, 500);
  assert.equal(s.players[0].a, R.spawn[0].a);
  assert.equal(s.bullets.length, 0, '非法 shoot 不应开火');
  const evs = [];
  tickN(g, 10, evs);
  assert.equal(evs.length, 0);

  // 超大移动向量：被钳制到 [-1,1] 并归一化（不能瞬移 / 不能超速）
  g.input(0, { type: 'move', x: 9999, y: 9999 });
  tickN(g, 30);
  s = g.snapshot();
  const moved = Math.hypot(s.players[0].x - 260, s.players[0].y - 500);
  assert.ok(moved <= R.moveSpeed + 1 && moved > R.moveSpeed * 0.95, `moved=${moved}`);

  // 坏 dt：不推进时间也不抛错
  const tBefore = s.time;
  assert.doesNotThrow(() => g.tick(NaN));
  assert.doesNotThrow(() => g.tick(0));
  assert.doesNotThrow(() => g.tick(-16));
  assert.doesNotThrow(() => g.tick(Infinity));
  assert.equal(g.snapshot().time, tBefore);
});

test('涂地：移动拖墨、覆盖率与网格严格一致、静止不涂、可覆盖对手墨迹', () => {
  const g = makeGame();
  const s0 = g.snapshot();
  const c0 = decodeGrid(s0);
  const t0 = tally(c0);
  const base0 = s0.counts[0];
  const base1 = s0.counts[1];

  // 静止 1 秒不产生新墨
  tickN(g, 30);
  let s = g.snapshot();
  assert.deepEqual(s.counts, s0.counts, '站着不动不涂地');

  // P1 向右走 1 秒 → 拖出墨迹
  g.input(0, { type: 'move', x: 1, y: 0 });
  tickN(g, 30);
  s = g.snapshot();
  const cells = decodeGrid(s);
  const t = tally(cells);
  assert.ok(s.counts[0] - base0 > 15, `移动 1 秒至少涂 15 格，实际 ${s.counts[0] - base0}`);
  assert.equal(s.counts[1], base1, 'P1 在 y=500 走不会碰到 P2 的墨');
  assert.equal(t.p1, s.counts[0], '网格统计与 counts 一致');
  assert.equal(t.p2, s.counts[1]);
  assert.equal(t.obstacle, 96);
  assert.equal(t.empty + t.p1 + t.p2 + t.obstacle, TOTAL_CELLS);
  assert.equal(s.coverage[0], pct(s.counts[0]), '覆盖率口径：占可涂格百分比，向下取 1 位');
  assert.equal(s.coverage[1], pct(s.counts[1]));
  assert.ok(s.coverage[0] + s.coverage[1] <= 100);
  assert.equal(cellAt(cells, 400, 500), 1, 'P1 走过的地方变成 P1 色');
  assert.equal(cellAt(cells, 300, 488), 1);
  assert.equal(cellAt(cells, 1340, 500), 2, 'P2 出生墨未被覆盖');
  // P1 轨迹之外的区域仍是空的（墨迹不是整屏）
  assert.equal(cellAt(cells, 800, 900), 0);

  // 继续走到 P2 出生点：覆盖 P2 的墨
  g.input(0, { type: 'move', x: 1, y: 0 });
  tickN(g, 80); // x ≈ 260 + 310*3.67 ≈ 1396
  s = g.snapshot();
  assert.ok(s.players[0].x > 1340, `x=${s.players[0].x}`);
  assert.ok(s.counts[1] < base1, '踩过对手的墨会把对手的墨盖掉');
  assert.ok(s.counts[0] > base0 + 40);
  const t2 = tally(decodeGrid(s));
  assert.equal(t2.p1, s.counts[0]);
  assert.equal(t2.p2, s.counts[1]);
  assert.equal(t2.p1 + t2.p2, s.counts[0] + s.counts[1], '总占格守恒');
});

test('射击：射速上限、子弹飞行、命中溅墨、击退与减速、墙面溅墨', () => {
  // 射速与子弹快照
  {
    const g = makeGame();
    const evs = [];
    g.input(0, { type: 'aim', a: 0 });
    g.input(0, { type: 'shoot', on: true });
    g.tick(DT);
    let s = g.snapshot();
    let e = g.events();
    evs.push(...e);
    assert.equal(s.bullets.length, 1, '开火后立即有 1 颗子弹');
    assert.equal(e.filter((x) => x.type === 'shoot').length, 1);
    const b = s.bullets[0];
    assert.equal(b.o, 0);
    assert.ok(Math.abs(b.a) < 0.001);
    assert.ok(b.x > 296 && b.x < 330, `子弹从枪口前方出生: ${b.x}`);

    tickN(g, 16, evs); // 合计 17 tick ≈ 0.567s
    const shots = evs.filter((x) => x.type === 'shoot' && x.by === 0);
    assert.ok(shots.length >= 4 && shots.length <= 5, `0.567s 内射速应约 4-5 发，实际 ${shots.length}`);
    s = g.snapshot();
    assert.ok(s.bullets.length <= 8, '单方在场子弹数受限');

    // 关火后不再产生新的 shoot 事件
    g.input(0, { type: 'shoot', on: false });
    const before = evs.filter((x) => x.type === 'shoot').length;
    const evs2 = [];
    tickN(g, 20, evs2);
    assert.equal(evs2.filter((x) => x.type === 'shoot').length, 0);
    assert.equal(evs.filter((x) => x.type === 'shoot').length, before);
  }

  // 命中：P1 沿中线打中 P2（只发一颗，避免后续子弹干扰击退/减速断言）
  {
    const g = makeGame();
    const s0 = g.snapshot();
    const evs = [];
    g.input(0, { type: 'aim', a: 0 });
    g.input(0, { type: 'shoot', on: true });
    g.tick(DT);
    g.input(0, { type: 'shoot', on: false });
    evs.push(...g.events());
    const r = tickUntilEvent(g, 'hit', 80, evs);
    assert.ok(r.event, '1.5 秒内应命中 P2');
    assert.equal(r.event.by, 0);
    assert.equal(r.event.target, 1);
    assert.equal(evs.filter((e) => e.type === 'hit').length, 1, '只命中一次');
    // 命中后立刻减速标记 + 溅墨
    tickN(g, 1);
    let s = g.snapshot();
    assert.equal(s.players[1].slow, 1, '被击中应短暂减速');
    assert.ok(s.counts[1] < s0.counts[1], '命中溅墨覆盖了 P2 出生墨');
    assert.ok(s.counts[0] > s0.counts[0], '命中处溅开 P1 的墨');
    // 击退：P2 没按任何方向，仍被推离原位
    const hitX = r.event.x;
    tickN(g, 20);
    s = g.snapshot();
    assert.ok(s.players[1].x > hitX + 20, `P2 应被向右击退: ${hitX} → ${s.players[1].x}`);
    // 减速结束（550ms 后）
    tickN(g, 20);
    s = g.snapshot();
    assert.equal(s.players[1].slow, 0, '减速会结束');

    // 减速对比：同一时刻被击中的 P2，按住左移 8 tick 应比“不按”的对照组更靠左
    const runSlow = (move) => {
      const gg = makeGame();
      gg.input(0, { type: 'aim', a: 0 });
      gg.input(0, { type: 'shoot', on: true });
      gg.tick(DT);
      gg.input(0, { type: 'shoot', on: false });
      gg.events();
      tickUntilEvent(gg, 'hit', 80);
      gg.input(1, { type: 'move', x: move ? -1 : 0, y: 0 });
      tickN(gg, 8);
      return gg.snapshot().players[1].x;
    };
    const knockedOnly = runSlow(false);
    const knockedAndMoving = runSlow(true);
    assert.ok(
      knockedAndMoving < knockedOnly - 10,
      `减速中移动应明显更慢：${knockedAndMoving} vs ${knockedOnly}`,
    );
  }

  // 墙面溅墨
  {
    const g = makeGame();
    const s0 = g.snapshot();
    g.input(0, { type: 'aim', a: Math.PI });
    g.input(0, { type: 'shoot', on: true });
    const evs = [];
    const r = tickUntilEvent(g, 'splat', 30, evs);
    assert.ok(r.event, '应撞墙溅墨');
    assert.equal(r.event.wall, true);
    assert.equal(r.event.by, 0);
    assert.ok(r.event.x >= 0 && r.event.x <= 6, `贴左墙: ${r.event.x}`);
    g.input(0, { type: 'shoot', on: false });
    tickN(g, 30);
    const s = g.snapshot();
    assert.equal(s.bullets.length, 0, '子弹均已结束');
    assert.equal(evs.filter((e) => e.type === 'hit').length, 0);
    assert.ok(s.counts[0] > s0.counts[0], '撞墙也会涂地');
    assert.ok(s.counts[0] - s0.counts[0] > 10, `墙边应溅开一片: +${s.counts[0] - s0.counts[0]}`);
    const cells = decodeGrid(s);
    assert.equal(cellAt(cells, 30, 500), 1, '左墙 P1 色');
  }

  // 掩体挡子弹
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: 1, y: 0 });
    tickN(g, 52);
    g.input(0, { type: 'move', x: 0, y: 0 });
    const xBefore = g.snapshot().players[0].x;
    assert.ok(xBefore > 760 && xBefore < 840);
    const before = g.snapshot();
    g.input(0, { type: 'aim', a: -Math.PI / 2 });
    g.input(0, { type: 'shoot', on: true });
    const evs = [];
    const r = tickUntilEvent(g, 'splat', 40, evs);
    assert.ok(r.event, '应打到掩体');
    assert.equal(r.event.blocked, true);
    assert.equal(r.event.by, 0);
    assert.ok(r.event.y >= 200 && r.event.y <= 360, `命中点在掩体下沿附近: ${r.event.y}`);
    g.input(0, { type: 'shoot', on: false });
    tickN(g, 12, evs);
    const s = g.snapshot();
    assert.equal(evs.filter((e) => e.type === 'hit').length, 0, '掩体后的 P2 不应被命中');
    assert.equal(s.players[1].x, 1340, 'P2 未受击退');
    assert.equal(s.bullets.length, 0);
    const cells = decodeGrid(s);
    assert.equal(cellAt(cells, 800, 275), 3, '掩体格子永远是 3');
    assert.equal(cellAt(cells, 800, 225), 3, '掩体内部不可涂');
    assert.equal(cells[14 * 64 + 31], 1, '掩体下沿外侧应溅到墨');
    assert.ok(s.counts[0] > before.counts[0] + 15);
  }
});

test('冲刺：短距加速、冷却、拖墨、无输入时沿朝向冲、撞墙钳制', () => {
  // 先把 P2 挪到上方，避免挡路
  const parkP2 = (g) => {
    g.input(1, { type: 'move', x: 0, y: -1 });
    tickN(g, 24);
    g.input(1, { type: 'move', x: 0, y: 0 });
    assert.ok(g.snapshot().players[1].y < 300);
  };

  // 位移 + 冷却 + 拖墨
  {
    const g = makeGame();
    parkP2(g);
    const s0 = g.snapshot();
    const evs = [];
    g.input(0, { type: 'move', x: 1, y: 0 });
    g.input(0, { type: 'dash' });
    tickN(g, 5, evs);
    const s1 = g.snapshot();
    const dx = s1.players[0].x - s0.players[0].x;
    assert.ok(Math.abs(dx - R.dash.speed * (R.dash.ms / 1000)) < 1.2, `冲刺位移 ${dx}`);
    const dashEvts = evs.filter((e) => e.type === 'dash');
    assert.equal(dashEvts.length, 1);
    assert.equal(dashEvts[0].by, 0);
    assert.ok(s1.players[0].dashCd > 2000, `冷却应刚开始: ${s1.players[0].dashCd}`);
    assert.ok(s1.counts[0] > s0.counts[0] + 8, '冲刺留下墨迹');
    assert.equal(s1.players[0].dash, 0, '150ms 后冲刺结束');

    // 冷却中再次冲刺无效
    g.input(0, { type: 'dash' });
    const evs2 = [];
    tickN(g, 10, evs2);
    assert.equal(evs2.filter((e) => e.type === 'dash').length, 0, '冷却中冲刺被忽略');
    const xAfterWalk = g.snapshot().players[0].x;
    assert.ok(Math.abs(xAfterWalk - (s1.players[0].x + 310 * (10 * DT / 1000))) < 1.5);

    // 走到 2.5 秒后再冲：冷却已好
    tickN(g, 59); // 累计 tick 74 → 约 2.47s
    g.input(0, { type: 'dash' });
    const evs3 = [];
    tickN(g, 5, evs3);
    assert.equal(evs3.filter((e) => e.type === 'dash').length, 1, '冷却结束后可再次冲刺');
    const after = g.snapshot().players[0].x;
    const before = xAfterWalk + 310 * (59 * DT / 1000);
    assert.ok(Math.abs(after - before - 187.5) < 3, `第二次冲刺位移 ${after - before}`);
  }

  // 无移动输入时沿朝向冲刺（P2 朝左）
  {
    const g = makeGame();
    g.input(1, { type: 'aim', a: Math.PI });
    g.input(1, { type: 'dash' });
    tickN(g, 5);
    const p = g.snapshot().players[1];
    assert.ok(Math.abs(p.x - (1340 - 187.5)) < 1.2, `P2 朝左冲刺 x=${p.x}`);
    assert.ok(Math.abs(p.y - 500) < 0.01);
  }

  // 连续冲两次撞左墙 → 钳制在 26
  {
    const g = makeGame();
    g.input(0, { type: 'aim', a: Math.PI });
    g.input(0, { type: 'dash' });
    tickN(g, 74); // 第一次冲完 + 等冷却
    const mid = g.snapshot().players[0].x;
    assert.ok(Math.abs(mid - 72.5) < 1.2, `第一次冲完 x=${mid}`);
    g.input(0, { type: 'dash' });
    tickN(g, 6);
    assert.equal(g.snapshot().players[0].x, 26, '第二冲被墙挡住');
  }
});

test('墨爆：范围涂地、击退、清弹、冷却 9 秒、超距不击退', () => {
  // 超距：只有涂地，不击退
  {
    const g = makeGame();
    const s0 = g.snapshot();
    const evs = [];
    g.input(0, { type: 'burst' });
    tickN(g, 2, evs);
    const s = g.snapshot();
    const bursts = evs.filter((e) => e.type === 'burst');
    assert.equal(bursts.length, 1);
    assert.equal(bursts[0].by, 0);
    assert.equal(bursts[0].r, R.burst.radius);
    assert.ok(s.players[1].x === 1340 && s.players[1].y === 500, '超距不击退');
    assert.ok(s.counts[0] - s0.counts[0] > 70, `半径 170 的墨爆应涂一大片: +${s.counts[0] - s0.counts[0]}`);
    const cells = decodeGrid(s);
    assert.equal(cellAt(cells, 400, 500), 1, '墨爆范围内（x≈412.5）变 P1 色');
    assert.equal(cellAt(cells, 450, 500), 0, '半径 170 外（x≈462.5）仍是空地');
    assert.ok(s.players[0].burstCd > 8000, '冷却约 9 秒');
    // 冷却中无效
    g.input(0, { type: 'burst' });
    const evs2 = [];
    tickN(g, 3, evs2);
    assert.equal(evs2.filter((e) => e.type === 'burst').length, 0);
    // 9 秒后可以再用
    tickN(g, 280);
    g.input(0, { type: 'burst' });
    const evs3 = [];
    tickN(g, 1, evs3);
    assert.equal(evs3.filter((e) => e.type === 'burst').length, 1, '9 秒后可再次墨爆');
  }

  // 近身：涂地 + 击退 + 减速 + 清掉范围内敌方子弹
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: 1, y: 0 });
    g.input(1, { type: 'move', x: -1, y: 0 });
    tickN(g, 45); // 1.5s：P1≈725，P2≈875
    g.input(0, { type: 'move', x: 0, y: 0 });
    g.input(1, { type: 'move', x: 0, y: 0 });
    let s = g.snapshot();
    assert.ok(Math.abs(s.players[0].x - 725) < 1, `P1 x=${s.players[0].x}`);
    assert.ok(Math.abs(s.players[1].x - 875) < 1, `P2 x=${s.players[1].x}`);
    const before = s;

    // P2 朝左开一枪（子弹在 P1 与 P2 之间飞行）
    g.input(1, { type: 'aim', a: Math.PI });
    g.input(1, { type: 'shoot', on: true });
    tickN(g, 1);
    s = g.snapshot();
    assert.equal(s.bullets.length, 1);
    const bulletX = s.bullets[0].x;
    assert.ok(bulletX > 725 && bulletX < 875, `子弹在两人之间: ${bulletX}`);
    g.input(1, { type: 'shoot', on: false });

    // P1 墨爆：清弹 + 击退 P2 + 涂地
    const evs = [];
    g.input(0, { type: 'burst' });
    tickN(g, 1, evs);
    s = g.snapshot();
    assert.equal(evs.filter((e) => e.type === 'burst').length, 1);
    assert.equal(evs.filter((e) => e.type === 'hit').length, 0, '范围内的敌方子弹被清掉，没有命中');
    assert.equal(s.bullets.length, 0, '敌方子弹被清空');
    assert.ok(s.counts[0] - before.counts[0] > 60, `墨爆涂地 +${s.counts[0] - before.counts[0]}`);
    assert.equal(cellAt(decodeGrid(s), 887.5, 487.5), 1, 'P2 脚边被墨爆染成 P1 色');
    assert.equal(s.players[1].slow, 1, '墨爆范围内 P2 减速');

    tickN(g, 2);
    s = g.snapshot();
    assert.ok(s.players[1].x > 875 + 10, `P2 被向右击退: ${s.players[1].x}`);
    assert.ok(Math.abs(s.players[0].x - 725) < 1, 'P1 自己不被击退');
    tickN(g, 18);
    s = g.snapshot();
    assert.ok(s.players[1].x > 875 + 55, `击退总距离约 70: ${s.players[1].x - 875}`);
    assert.equal(s.players[1].slow, 0, '减速结束');
  }
});

test('65% 提前胜：P1 / P2 均可触发，且事件与统计一致', () => {
  for (const slot of [0, 1]) {
    const g = makeGame();
    const evs = [];
    let res = null;
    let ticks = 0;
    for (let tick = 0; tick < 30 * 60; tick += 1) {
      orbitBot(g, slot, tick);
      g.tick(DT);
      evs.push(...g.events());
      ticks = tick + 1;
      const r = g.result();
      if (r) {
        res = r;
        break;
      }
    }
    assert.ok(res, `slot ${slot} 的绕场 bot 应在 60 秒内触发 65% 提前胜`);
    assert.equal(res.winner, slot, `winner 应为 P${slot + 1}`);
    assert.equal(res.reason, 'early');
    assert.ok(res.stats.durationMs < 60_000, `应早于 60 秒结束: ${res.stats.durationMs}`);
    assert.ok(res.stats.durationMs > 20_000, `不应过早就结束: ${res.stats.durationMs}`);
    assert.ok(res.stats.coverage[slot] >= 65, `覆盖率应 ≥ 65%: ${res.stats.coverage}`);
    assert.ok(res.stats.counts[slot] >= EARLY_CELLS);
    assert.ok(res.stats.counts[slot] * 100 >= 65 * PAINTABLE);
    assert.ok(res.stats.coverage[slot] < res.stats.coverage[1 - slot] + 100);
    assert.equal(res.stats.overtime, false);

    const finishEvts = evs.filter((e) => e.type === 'finish');
    assert.equal(finishEvts.length, 1);
    assert.equal(finishEvts[finishEvts.length - 1].winner, slot);
    assert.equal(finishEvts[finishEvts.length - 1].reason, 'early');

    // 统计与事件对得上
    assert.equal(evs.filter((e) => e.type === 'shoot' && e.by === slot).length, res.stats.shots[slot]);
    assert.equal(evs.filter((e) => e.type === 'dash' && e.by === slot).length, res.stats.dashes[slot]);
    assert.equal(evs.filter((e) => e.type === 'burst' && e.by === slot).length, res.stats.bursts[slot]);
    assert.equal(evs.filter((e) => e.type === 'hit' && e.by === slot).length, res.stats.hits[slot]);
    assert.ok(res.stats.shots[slot] > 100);
    assert.ok(res.stats.dashes[slot] >= 5);

    // 结束后：tick / input 不再改变结果
    const snapBefore = g.snapshot();
    const timeBefore = snapBefore.time;
    g.input(slot, { type: 'move', x: 1, y: 0 });
    g.input(slot, { type: 'shoot', on: true });
    g.tick(DT);
    g.tick(DT);
    assert.deepEqual(g.events(), []);
    assert.equal(g.snapshot().time, timeBefore);
    assert.deepEqual(g.result(), res);
    assert.equal(g.snapshot().phase, 'end');
    assert.equal(ticks, Math.round(res.stats.durationMs / DT));
  }
});

test('60 秒结算：墨多者胜 + 最后 10 秒事件 + 快照计时', () => {
  for (const winner of [0, 1]) {
    const g = makeGame();
    const evs = [];
    // 只有赢家稍微挪一下涂一条墨，另一方完全不涂 → 60 秒时赢家领先
    g.input(winner, { type: 'move', x: winner === 0 ? 1 : -1, y: 0 });
    tickN(g, 10, evs);
    g.input(winner, { type: 'move', x: 0, y: 0 });

    let res = null;
    let at49 = null;
    let at55 = null;
    let at60 = null;
    let ticks = 10;
    while (ticks < 30 * 61) {
      g.tick(DT);
      ticks += 1;
      evs.push(...g.events());
      if (ticks === 30 * 49) at49 = g.snapshot();
      if (ticks === 30 * 55) at55 = g.snapshot();
      if (ticks === 30 * 60) at60 = g.snapshot();
      const r = g.result();
      if (r) {
        res = r;
        break;
      }
    }
    assert.ok(res, '60 秒应结束');
    assert.equal(res.winner, winner);
    assert.equal(res.reason, 'time');
    assert.equal(res.stats.overtime, false);
    assert.equal(res.stats.durationMs, 60000);
    assert.ok(res.stats.coverage[winner] > res.stats.coverage[1 - winner]);
    assert.ok(res.stats.coverage[winner] < 10, '本局整体墨量很低，不应触发 65%');

    // 计时与阶段
    assert.equal(at49.phase, 'play');
    assert.ok(Math.abs(at49.left - 11000) < 40, `49s 时 left=${at49.left}`);
    assert.equal(at49.time, Math.round(49 * 30 * DT));
    assert.ok(Math.abs(at55.left - 5000) < 40, `55s 时 left=${at55.left}`);
    assert.equal(at55.phase, 'play');

    // 最后 10 秒事件：final10 恰好一次，tick 9..1 各一次
    const final10 = evs.filter((e) => e.type === 'final10');
    assert.equal(final10.length, 1);
    assert.equal(final10[0].left, 10);
    const tickEvts = evs.filter((e) => e.type === 'tick');
    assert.deepEqual(tickEvts.map((e) => e.left), [9, 8, 7, 6, 5, 4, 3, 2, 1]);
    assert.equal(evs.filter((e) => e.type === 'overtime').length, 0, '非平局不进加时');
    assert.equal(at60.phase, 'end');
    assert.equal(at60.left, 0, '终场 left=0');

    // 结算数据：统一 summary + rows，并保留规则明细字段
    assert.equal(
      res.stats.summary,
      `${res.stats.coverage[0].toFixed(1)}% : ${res.stats.coverage[1].toFixed(1)}%`,
    );
    assert.ok(Array.isArray(res.stats.rows) && res.stats.rows.length >= 4);
    for (const row of res.stats.rows) {
      assert.equal(typeof row.label, 'string');
      assert.ok('p1' in row && 'p2' in row, 'rows 每项含 p1/p2');
    }
    const covRow = res.stats.rows.find((r) => r.label === '涂地占比');
    assert.equal(covRow.p1, `${res.stats.coverage[0].toFixed(1)}%`);
    assert.equal(covRow.p2, `${res.stats.coverage[1].toFixed(1)}%`);

    // 快照 left 到 0 附近；phase=end；结束后再 tick 无变化
    assert.equal(g.snapshot().phase, 'end');
    assert.ok(g.snapshot().left <= 40);
    const frozen = g.snapshot();
    tickN(g, 30);
    assert.deepEqual(g.snapshot(), frozen, '结束后快照冻结');
    assert.deepEqual(g.result(), res);
  }

  // final10 的位置精确性：第 1500 tick（50.0s）才出现
  {
    const g = makeGame();
    let final10AtTick = null;
    for (let i = 1; i <= 30 * 50; i += 1) {
      g.tick(DT);
      if (g.events().some((e) => e.type === 'final10')) {
        final10AtTick = i;
        break;
      }
    }
    assert.equal(final10AtTick, 1500, '最后 10 秒提示应在 50.0 秒触发');
  }
});

test('平局规则：60 秒平局进 10 秒加时；加时仍平即平局；加时内可决胜', () => {
  // 双方挂机 → 60 秒平局 → 加时 → 70 秒平局
  {
    const g = makeGame();
    const evs = [];
    tickN(g, 30 * 60, evs);
    assert.equal(g.result(), null, '60 秒平局不能立刻出结果');
    let s = g.snapshot();
    assert.equal(s.phase, 'ot');
    assert.ok(s.left <= 10000 && s.left >= 9950, `加时初始 left=${s.left}`);
    assert.equal(s.coverage[0], s.coverage[1], '挂机双方墨量相同');
    assert.equal(evs.filter((e) => e.type === 'overtime').length, 1, '进入加时事件');
    assert.equal(evs.filter((e) => e.type === 'final10').length, 1, '常规最后 10 秒提示只发一次');

    // 加时走 5 秒：tick(1950) 时剩余 5000ms → 9..5
    evs.length = 0;
    tickN(g, 30 * 5, evs);
    s = g.snapshot();
    assert.equal(g.result(), null);
    assert.equal(s.phase, 'ot');
    assert.ok(s.left < 5100 && s.left > 4900, `加时中段 left=${s.left}`);
    assert.deepEqual(evs.filter((e) => e.type === 'tick').map((e) => e.left), [9, 8, 7, 6, 5]);

    evs.length = 0;
    const r = tickN(g, 30 * 6, evs);
    assert.ok(r, '加时结束应有结果');
    assert.equal(r.winner, null, '加时仍平 → 平局');
    assert.equal(r.reason, 'draw');
    assert.equal(r.stats.overtime, true);
    assert.ok(Math.abs(r.stats.durationMs - 70000) < 50, `加时终局时长 ${r.stats.durationMs}`);
    assert.deepEqual(r.stats.coverage[0], r.stats.coverage[1]);
    const final = evs.filter((e) => e.type === 'finish');
    assert.equal(final.length, 1);
    assert.equal(final[0].winner, null);
    // 加时内剩余 tick 事件 4..1，总计 9 声
    const ticksAll = evs.filter((e) => e.type === 'tick').map((e) => e.left);
    assert.deepEqual(ticksAll, [4, 3, 2, 1]);
    assert.equal(g.snapshot().phase, 'end');
  }

  // 双方挂机 → 加时里 P1 挪了一步 → 加时结束 P1 胜
  {
    const g = makeGame();
    tickN(g, 30 * 60);
    assert.equal(g.result(), null);
    const before = g.snapshot();
    g.input(0, { type: 'move', x: 1, y: 0 });
    tickN(g, 30);
    g.input(0, { type: 'move', x: 0, y: 0 });
    let afterSnap = g.snapshot();
    assert.equal(afterSnap.phase, 'ot');
    assert.ok(afterSnap.counts[0] > afterSnap.counts[1]);
    assert.ok(afterSnap.counts[0] < 300, '远未到 65%');
    const evs = [];
    const r = tickN(g, 30 * 9 + 10, evs);
    assert.ok(r, '加时 10 秒结束');
    assert.equal(r.winner, 0);
    assert.equal(r.reason, 'overtime');
    assert.equal(r.stats.overtime, true);
    assert.ok(Math.abs(r.stats.durationMs - 70000) < 50);
    assert.ok(before.counts[0] === before.counts[1]);
  }
});

test('长时间乱斗：快照体积/字段/边界/守恒/网格压缩始终合法', () => {
  const g = makeGame();
  let seed = 123456789;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const knownEvents = new Set(['shoot', 'splat', 'hit', 'dash', 'burst', 'final10', 'tick', 'overtime', 'finish']);
  let maxSnapLen = 0;
  let maxEventsPerTick = 0;
  let eventsTotal = 0;
  let sawBullets = 0;
  let sawOvertime = false;
  let res = null;

  for (let tick = 0; tick < 30 * 75; tick += 1) {
    // 每 6 tick 随机改一次输入（贴近真实 5Hz 输入）
    if (tick % 6 === 0) {
      for (const slot of [0, 1]) {
        const ang = rnd() * Math.PI * 2;
        const mag = rnd() < 0.15 ? 0 : 0.35 + rnd() * 0.65;
        g.input(slot, { type: 'move', x: Math.cos(ang) * mag, y: Math.sin(ang) * mag });
        g.input(slot, { type: 'aim', a: rnd() * Math.PI * 2 - Math.PI });
        g.input(slot, { type: 'shoot', on: rnd() < 0.8 });
        if (rnd() < 0.08) g.input(slot, { type: 'dash' });
        if (rnd() < 0.03) g.input(slot, { type: 'burst' });
      }
    }
    g.tick(DT);
    const evs = g.events();
    eventsTotal += evs.length;
    maxEventsPerTick = Math.max(maxEventsPerTick, evs.length);
    for (const e of evs) assert.ok(knownEvents.has(e.type), `未知事件 ${e.type}`);

    const snap = g.snapshot();
    const json = JSON.stringify(snap);
    maxSnapLen = Math.max(maxSnapLen, json.length);
    assert.ok(json.length < 3000, `快照过大: ${json.length} @tick ${tick}`);
    assert.deepEqual(JSON.parse(json), snap, '快照必须可 JSON 往返');

    // 基础字段
    assert.equal(snap.gw, 64);
    assert.equal(snap.gh, 40);
    assert.equal(snap.players.length, 2);
    assert.equal(snap.bullets.length <= 16, true, `子弹数 ${snap.bullets.length}`);
    if (snap.bullets.length) sawBullets += 1;
    assert.ok(Number.isFinite(snap.time) && Number.isFinite(snap.left));
    assert.ok(snap.left >= 0);
    assert.ok(['play', 'ot', 'end'].includes(snap.phase));
    if (snap.phase === 'ot') sawOvertime = true;

    // 玩家：不出界、不进掩体、不重叠
    for (const p of snap.players) {
      assert.ok(p.x >= R.playerRadius - 0.11 && p.x <= R.arena.w - R.playerRadius + 0.11, `P x=${p.x}`);
      assert.ok(p.y >= R.playerRadius - 0.11 && p.y <= R.arena.h - R.playerRadius + 0.11, `P y=${p.y}`);
      assert.ok(distToObstacles(p.x, p.y) >= R.playerRadius - 0.12, `玩家嵌入掩体 (${p.x},${p.y})`);
      assert.ok(p.a >= -Math.PI - 1e-6 && p.a <= Math.PI + 1e-6, `瞄准角范围 ${p.a}`);
      assert.ok(p.dashCd >= 0 && p.burstCd >= 0);
      assert.ok([0, 1].includes(p.slow) && [0, 1].includes(p.dash));
    }
    const [pa, pb] = snap.players;
    assert.ok(Math.hypot(pa.x - pb.x, pa.y - pb.y) >= R.playerRadius * 2 - 0.3, '玩家不重叠');

    // 子弹：场内、不在掩体里
    for (const b of snap.bullets) {
      assert.ok(b.x >= 0 && b.x <= R.arena.w && b.y >= 0 && b.y <= R.arena.h, `子弹出界 (${b.x},${b.y})`);
      assert.equal(hitObstacle(b.x, b.y, 0), false, `子弹在掩体内 (${b.x},${b.y})`);
      assert.ok([0, 1].includes(b.o));
      assert.ok(Number.isFinite(b.a));
    }

    // 网格 / 覆盖 / 守恒
    const cells = decodeGrid(snap);
    const t = tally(cells);
    assert.equal(t.obstacle, 96, '掩体格数不变');
    assert.equal(t.p1, snap.counts[0], 'counts[0] 与网格一致');
    assert.equal(t.p2, snap.counts[1], 'counts[1] 与网格一致');
    assert.equal(snap.coverage[0], pct(snap.counts[0]));
    assert.equal(snap.coverage[1], pct(snap.counts[1]));
    assert.ok(snap.coverage[0] < 65 && snap.coverage[1] < 65, '未结束时不应达到 65%');
    assert.ok(snap.counts[0] + snap.counts[1] <= PAINTABLE);
    assert.equal(t.empty + t.obstacle + snap.counts[0] + snap.counts[1], TOTAL_CELLS);

    const r = g.result();
    if (r) {
      res = r;
      if (r.reason === 'early') {
        assert.ok(r.winner === 0 || r.winner === 1);
        assert.ok(r.stats.coverage[r.winner] >= 65, '提前胜必须 ≥ 65%');
      } else if (r.reason === 'time' || r.reason === 'overtime') {
        assert.ok(r.winner === 0 || r.winner === 1);
        assert.ok(r.stats.coverage[r.winner] > r.stats.coverage[1 - r.winner]);
      } else if (r.reason === 'draw') {
        assert.equal(r.winner, null);
        assert.equal(r.stats.coverage[0], r.stats.coverage[1]);
      } else {
        assert.fail(`未知 reason: ${r.reason}`);
      }
      break;
    }
  }
  assert.ok(sawBullets > 0, '应观察到子弹');
  assert.ok(eventsTotal > 50, `事件流应活跃: ${eventsTotal}`);
  assert.ok(maxEventsPerTick <= 40, `单 tick 事件过多: ${maxEventsPerTick}`);
  // 75 秒内必然结束（60 + 10 秒加时）
  assert.ok(res, '最迟 70 秒应结束');
  assert.ok(['early', 'time', 'overtime', 'draw'].includes(res.reason));
  assert.ok(maxSnapLen < 2500, `最大快照 JSON ${maxSnapLen} 字节，应受控`);
  void sawOvertime;
  assert.ok(Number.isFinite(maxSnapLen));
});

// ============================================================================
// Season 2「深水夜街」新增测试：武器 / 新地图 / 墨核 / 连涂 / 结算扩展
// （上面 11 个旧测试保持不变并全部继续通过；经典场 rng=0.5 的旧行为不变）
// ============================================================================

function makeGameRng(rng) {
  return plugin.create({
    players: [
      { slot: 0, name: '珊瑚' },
      { slot: 1, name: '电青' },
    ],
    startAt: 1_800_000_000_000,
    now: () => 1_800_000_000_000,
    rng,
  });
}

test('S2 地图：三张随机地图（经典/墨泉回廊/传送带码头）、掩体对称与 65% 阈值', () => {
  assert.equal(MAPS.length, 3);
  assert.deepEqual(
    MAPS.map((m) => m.id),
    ['classic', 'spring', 'docks'],
  );
  const expected = [
    { paintable: 2464, obstacles: 96, vents: false },
    { paintable: 2416, obstacles: 144, vents: true },
    { paintable: 2368, obstacles: 192, vents: false },
  ];
  for (const [roll, idx] of [
    [0, 0],
    [0.2, 0],
    [0.5, 0],
    [0.51, 1],
    [0.6, 1],
    [0.76, 1],
    [0.77, 2],
    [0.9, 2],
    [0.999, 2],
  ]) {
    const g = makeGameRng(() => roll);
    const s = g.snapshot();
    assert.equal(s.map, idx, `roll=${roll} 应选地图 ${idx}`);
    const cells = decodeGrid(s);
    let obstacles = 0;
    for (let j = 0; j < R.grid.h; j += 1) {
      for (let i = 0; i < R.grid.w; i += 1) {
        if (cells[j * R.grid.w + i] === 3) {
          obstacles += 1;
          assert.equal(cells[(R.grid.h - 1 - j) * R.grid.w + (R.grid.w - 1 - i)], 3, `掩体 (${i},${j}) 应 180° 对称`);
        }
      }
    }
    assert.equal(obstacles, expected[idx].obstacles, `地图 ${idx} 掩体格数`);
    assert.equal(s.paintable, expected[idx].paintable, `地图 ${idx} 可涂格`);
    assert.equal(s.counts[0], s.counts[1], '出生墨对称');
    assert.equal(s.vents !== undefined, expected[idx].vents, '只有墨泉回廊带 vents 字段');
    if (expected[idx].vents) assert.deepEqual(s.vents, [-1, -1]);
    assert.equal(s.players[0].x, 260);
    assert.equal(s.players[1].x, 1340);
    // 65% 提前胜按各自可涂格计算
    const earlyCells = Math.ceil((R.earlyWinPct / 100) * s.paintable);
    assert.equal(earlyCells, expected[idx].paintable === 2464 ? 1602 : expected[idx].paintable === 2416 ? 1571 : 1540);
    assert.ok(JSON.stringify(s).length < 2500);
  }
  // rng 缺失 / 坏值 / 抛错 → 安全回退经典场
  for (const rng of [undefined, () => NaN, () => Infinity, () => { throw new Error('boom'); }, () => 'x']) {
    const g = plugin.create({ players: [{ slot: 0 }, { slot: 1 }], startAt: 0, now: () => 0, rng });
    assert.equal(g.snapshot().map, 0);
    assert.equal(g.snapshot().paintable, 2464);
  }
});

test('S2 武器选择：输入校验、每局一次、配对独立、快照字段', () => {
  const g = makeGameRng(() => 0.55);
  const bads = [
    { type: 'weapon' },
    { type: 'weapon', w: 0 },
    { type: 'weapon', w: 4 },
    { type: 'weapon', w: '1' },
    { type: 'weapon', w: null },
    { type: 'weapon', w: 1.5 },
    { type: 'weapon', w: NaN },
    { type: 'weapon', w: -1 },
  ];
  for (const b of bads) assert.doesNotThrow(() => g.input(0, b));
  assert.doesNotThrow(() => g.input(2, { type: 'weapon', w: 1 }));
  assert.doesNotThrow(() => g.input('0', { type: 'weapon', w: 1 }));
  const evs = [];
  tickN(g, 2, evs);
  assert.equal(g.snapshot().players[0].w, 0, '非法 weapon 输入无效');
  assert.equal(g.snapshot().players[0].ws, 0);
  assert.equal(evs.filter((e) => e.type === 'weapon').length, 0);

  g.input(0, { type: 'weapon', w: 2 });
  tickN(g, 1, evs);
  let s = g.snapshot();
  assert.equal(s.players[0].w, 2);
  assert.equal(s.players[0].ws, 1);
  assert.equal(s.players[0].wa, WEAPONS[2].ammo);
  assert.equal(s.players[1].w, 0, '对手不受影响');
  const wEvents = evs.filter((e) => e.type === 'weapon');
  assert.equal(wEvents.length, 1);
  assert.equal(wEvents[0].by, 0);
  assert.equal(wEvents[0].w, 2);

  // 已部署后再选：忽略
  g.input(0, { type: 'weapon', w: 1 });
  g.input(0, { type: 'weapon', w: 3 });
  tickN(g, 3, evs);
  s = g.snapshot();
  assert.equal(s.players[0].w, 2, '每局只能部署一次');
  assert.equal(evs.filter((e) => e.type === 'weapon').length, 1);

  // 对手独立选择
  g.input(1, { type: 'weapon', w: 3 });
  tickN(g, 1, evs);
  s = g.snapshot();
  assert.equal(s.players[1].w, 3);
  assert.equal(s.players[1].wa, WEAPONS[3].ammoMs);
  assert.equal(s.players[0].w, 2, '双方武器互不影响');
});

test('S2 狙击墨弹：高速远射 + 沿途墨线 + 大墨斑/击退/减速，6 发用尽自动回归速射', () => {
  const g = makeGame();
  const evs = [];
  g.input(0, { type: 'aim', a: 0 });
  g.input(0, { type: 'weapon', w: 1 });
  g.input(0, { type: 'shoot', on: true });
  let s = g.snapshot();
  assert.equal(s.players[0].w, 1);
  assert.equal(s.players[0].wa, 6);

  // 选武器后有 160ms 起手：约第 5 tick 开第一枪
  let shotTick = 0;
  for (let i = 1; i <= 12; i += 1) {
    tickN(g, 1, evs);
    if (evs.some((e) => e.type === 'shoot')) {
      shotTick = i;
      break;
    }
  }
  assert.ok(shotTick >= 4 && shotTick <= 6, `起手后约第 5 tick 开火，实际 ${shotTick}`);
  const firstShoot = evs.find((e) => e.type === 'shoot');
  assert.equal(firstShoot.w, 1);
  assert.equal(evs.filter((e) => e.type === 'shoot').length, 1, '狙击一次扳机只发一颗');
  s = g.snapshot();
  assert.equal(s.bullets.length, 1);
  assert.equal(s.bullets[0].k, 1, '狙击弹 k=1');
  assert.equal(s.players[0].wa, 5);
  const bx0 = s.bullets[0].x;
  tickN(g, 1);
  s = g.snapshot();
  const bx1 = s.bullets[0].x;
  assert.ok(Math.abs(bx1 - bx0 - (WEAPONS[1].bulletSpeed * DT) / 1000) < 0.6, `狙击弹速 1900：位移 ${bx1 - bx0}`);

  // 沿途拖墨：子弹仍在飞行（< 520），中线已被涂出墨线，尚未命中 P2
  tickN(g, 1);
  s = g.snapshot();
  assert.ok(s.counts[0] > 10, '飞行途中已拖出墨线');
  assert.equal(cellAt(decodeGrid(s), 450, 500), 1, '飞行路径上的格子变 P1');
  assert.equal(s.players[1].slow, 0, '此时尚未命中 P2');

  // 命中 P2：150 墨斑 + 击退 560 + 0.8s 减速
  const beforeHit = s.counts[0];
  const r = tickUntilEvent(g, 'hit', 40, evs);
  assert.ok(r.event, '狙击弹应命中 P2');
  assert.equal(r.event.by, 0);
  assert.equal(r.event.target, 1);
  assert.equal(r.event.w, 1);
  assert.ok(r.ticks <= 22, `约 0.55s 内命中，实际 ${r.ticks} ticks`);
  s = g.snapshot();
  assert.equal(s.players[1].slow, 1, '命中减速（0.8s）');
  assert.ok(s.counts[0] - beforeHit >= 60, `150 墨斑应涂出大片新墨: +${s.counts[0] - beforeHit}`);
  assert.equal(s.counts[1], 0, 'P2 出生墨被大墨斑完全覆盖');
  const hitX = r.event.x;
  tickN(g, 15, evs);
  s = g.snapshot();
  assert.ok(s.players[1].x > hitX + 30, `狙击击退：P2 ${hitX} → ${s.players[1].x}`);

  // 继续按住开火：6 发用完 → weapon-end → 回归速射
  let weaponEnd = null;
  for (let i = 0; i < 160 && !weaponEnd; i += 1) {
    tickN(g, 1, evs);
    weaponEnd = evs.find((e) => e.type === 'weapon-end');
  }
  assert.ok(weaponEnd, '6 发打完应有 weapon-end');
  assert.equal(weaponEnd.by, 0);
  assert.equal(weaponEnd.w, 1);
  assert.equal(evs.filter((e) => e.type === 'shoot' && e.w === 1).length, 6, '全场恰好 6 发狙击');
  // 第 6 发打完的瞬间还在飞：再走 25 tick 让它命中（之后会自动切回速射枪）
  tickN(g, 25, evs);
  assert.equal(evs.filter((e) => e.type === 'hit' && e.w === 1).length, 6, '站桩 P2 被 6 发全中');
  s = g.snapshot();
  assert.equal(s.players[0].w, 0, '用尽回到速射枪');
  assert.equal(s.players[0].ws, 2, '本局特殊武器已用完');
  assert.equal(s.players[0].wa, 0);

  // 回归速射：继续按住开火会出现普通子弹 k=0
  const afterEnd = [];
  let blasterBullet = false;
  for (let i = 0; i < 40 && !blasterBullet; i += 1) {
    tickN(g, 1, afterEnd);
    const snap = g.snapshot();
    blasterBullet = snap.bullets.length > 0 && snap.bullets.every((b) => b.k === 0);
  }
  assert.ok(blasterBullet, '用尽后应回退到速射枪继续开火（k=0）');
  assert.ok(
    [...evs, ...afterEnd].some((e) => e.type === 'shoot' && e.w === undefined),
    '出现普通 shoot 事件（无 w 字段）',
  );

  // 用完不能再选
  g.input(0, { type: 'weapon', w: 3 });
  const evs2 = [];
  tickN(g, 2, evs2);
  assert.equal(evs2.filter((e) => e.type === 'weapon').length, 0, '每局只能部署一次特殊武器');
  assert.equal(g.snapshot().players[0].w, 0);
});

test('S2 散弹墨枪：5 粒扇形齐射、近距多发命中击退、8 发用尽回归速射', () => {
  // 扇形 / 短射程 / 用尽
  {
    const g = makeGame();
    const evs = [];
    g.input(0, { type: 'aim', a: 0 });
    g.input(0, { type: 'weapon', w: 2 });
    g.input(0, { type: 'shoot', on: true });
    let fired = false;
    for (let i = 1; i <= 12 && !fired; i += 1) {
      tickN(g, 1, evs);
      fired = evs.some((e) => e.type === 'shoot');
    }
    assert.ok(fired, '散弹枪应开火');
    let s = g.snapshot();
    assert.equal(s.bullets.length, 5, '一次扳机 5 粒');
    assert.ok(s.bullets.every((b) => b.k === 2 && b.o === 0));
    const angles = s.bullets.map((b) => b.a).sort((a, b) => a - b);
    assert.ok(Math.abs(angles[2]) < 0.002, '中心粒朝正前');
    assert.ok(
      Math.abs(angles[4] - angles[0] - 4 * WEAPONS[2].spread) < 0.02,
      `扇形总张角 ≈ 0.68，实际 ${(angles[4] - angles[0]).toFixed(3)}`,
    );
    assert.equal(evs.filter((e) => e.type === 'shoot').length, 1, '一次扳机只算 1 次开火');
    assert.equal(s.players[0].wa, 7, '每扳机耗 1 发（共 8 发）');

    // 弹丸寿命 0.42s（约 13 tick）→ 空中耗尽也落墨
    tickN(g, 15, evs);
    s = g.snapshot();
    assert.equal(s.bullets.length, 0, '弹丸短射程，约 0.42s 后全部耗尽');
    const expired = evs.filter((e) => e.type === 'splat' && e.expired && e.by === 0);
    assert.ok(expired.length >= 5, `空中耗尽会落墨：${expired.length} 次`);
    assert.ok(Math.max(...expired.map((e) => e.r)) <= 60, '散弹单粒墨斑比速射枪小');

    // 打满 8 发 → weapon-end
    const evsAll = [];
    let endEv = null;
    for (let i = 0; i < 160 && !endEv; i += 1) {
      tickN(g, 1, evsAll);
      endEv = evsAll.find((e) => e.type === 'weapon-end');
    }
    assert.ok(endEv, '8 发打完应 weapon-end');
    assert.equal(endEv.by, 0);
    assert.equal(endEv.w, 2);
    assert.equal([...evs, ...evsAll].filter((e) => e.type === 'shoot' && e.w === 2).length, 8, '全场 8 次扳机');
    s = g.snapshot();
    assert.equal(s.players[0].w, 0);
    assert.equal(s.players[0].ws, 2);
    assert.equal(s.players[0].wa, 0);
  }

  // 近距：至少 3 粒命中 → 击退 + 减速 + 覆盖面 ink
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: 1, y: 0 });
    g.input(1, { type: 'move', x: -1, y: 0 });
    tickN(g, 45);
    g.input(0, { type: 'move', x: 0, y: 0 });
    g.input(1, { type: 'move', x: 0, y: 0 });
    let s = g.snapshot();
    assert.ok(Math.abs(s.players[0].x - 725) < 1.5, `P1 x=${s.players[0].x}`);
    assert.ok(Math.abs(s.players[1].x - 875) < 1.5, `P2 x=${s.players[1].x}`);
    const p1InkBefore = s.counts[0];
    const p2InkBefore = s.counts[1];
    g.input(0, { type: 'aim', a: 0 });
    g.input(0, { type: 'weapon', w: 2 });
    g.input(0, { type: 'shoot', on: true });
    const evs = [];
    for (let i = 1; i <= 14; i += 1) tickN(g, 1, evs);
    const hits = evs.filter((e) => e.type === 'hit' && e.by === 0 && e.target === 1 && e.w === 2);
    assert.ok(hits.length >= 3, `近距一枪至少 3 粒命中，实际 ${hits.length}`);
    assert.equal(evs.filter((e) => e.type === 'shoot').length, 1, '只开了一枪');
    s = g.snapshot();
    assert.equal(s.players[0].wa, 7, '只耗了 1 发');
    assert.ok(s.players[1].x > 875 + 10, `散弹击退：P2 x=${s.players[1].x}`);
    assert.ok(s.counts[0] > p1InkBefore + 15, '命中墨斑涂出新格');
    assert.ok(s.counts[1] < p2InkBefore, 'P2 脚边墨被散弹墨斑覆盖');
  }
});

test('S2 滚刷：按住持续刷地/不发射子弹/近身击退/8 秒用尽回归速射', () => {
  // 刷地与不射弹
  {
    const g = makeGame();
    g.input(0, { type: 'aim', a: 0 });
    g.input(0, { type: 'weapon', w: 3 });
    let s = g.snapshot();
    assert.equal(s.players[0].w, 3);
    assert.equal(s.players[0].wa, WEAPONS[3].ammoMs);
    tickN(g, 10);
    s = g.snapshot();
    assert.deepEqual(s.counts, [10, 10], '不按住开火时滚刷不涂地');
    assert.equal(s.players[0].f, 0);

    const evs = [];
    g.input(0, { type: 'shoot', on: true });
    tickN(g, 1, evs);
    s = g.snapshot();
    assert.equal(s.players[0].f, 1, '刷地中 f=1');
    assert.ok(s.players[0].wa < 8000 && s.players[0].wa >= 7960, `刷一下耗 1 tick：${s.players[0].wa}`);
    assert.equal(s.bullets.length, 0, '滚刷不产生子弹');
    assert.ok(s.counts[0] > 10, '刷头前方被涂成 P1');
    assert.equal(cellAt(decodeGrid(s), 330, 500), 1, '刷头前方（约 x=312 起）变 P1');
    tickN(g, 30, evs);
    s = g.snapshot();
    assert.equal(evs.filter((e) => e.type === 'shoot').length, 0, '滚刷不触发 shoot 事件');
    assert.ok(evs.filter((e) => e.type === 'brush').length >= 6, `约每 130ms 一次 brush 事件：${evs.filter((e) => e.type === 'brush').length}`);
    assert.equal(s.bullets.length, 0);
    assert.equal(s.players[0].f, 1);
  }

  // 近身击退 + 减速 + brush-hit（约 520ms 一次）
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: 1, y: 0 });
    g.input(1, { type: 'move', x: -1, y: 0 });
    tickN(g, 45);
    g.input(0, { type: 'move', x: 0, y: 0 });
    g.input(1, { type: 'move', x: 0, y: 0 });
    g.input(0, { type: 'aim', a: 0 });
    g.input(0, { type: 'weapon', w: 3 });
    g.input(0, { type: 'shoot', on: true });
    const evs = [];
    tickN(g, 3, evs);
    let s = g.snapshot();
    const bh = evs.filter((e) => e.type === 'brush-hit');
    assert.equal(bh.length, 1, '刷头贴近敌人 → brush-hit');
    assert.equal(bh[0].by, 0);
    assert.equal(bh[0].target, 1);
    assert.equal(s.players[1].slow, 1, '被刷到短暂减速');
    const x0 = s.players[1].x;
    tickN(g, 12, evs);
    s = g.snapshot();
    assert.ok(s.players[1].x > x0 + 8, `刷击退把 P2 推开：${x0} → ${s.players[1].x}`);
    // P1 边刷边追（滚刷是近战，得贴上去）：约 520ms 冷却后再刷到
    g.input(0, { type: 'move', x: 1, y: 0 });
    tickN(g, 20, evs);
    g.input(0, { type: 'move', x: 0, y: 0 });
    assert.ok(evs.filter((e) => e.type === 'brush-hit').length >= 2, '约 520ms 后可再次刷到');
    s = g.snapshot();
    assert.ok(s.players[1].x > 875 + 20, `P2 被连续推远：${s.players[1].x}`);
    assert.equal(s.bullets.length, 0);
  }

  // 8 秒用尽 → 自动切回速射枪，不可再选
  {
    const g = makeGame();
    g.input(0, { type: 'aim', a: 0 });
    g.input(0, { type: 'weapon', w: 3 });
    g.input(0, { type: 'shoot', on: true });
    const evs = [];
    let endTick = null;
    let endEv = null;
    for (let i = 1; i <= 260; i += 1) {
      tickN(g, 1, evs);
      const e = evs.find((x) => x.type === 'weapon-end');
      if (e) {
        endEv = e;
        endTick = i;
        break;
      }
    }
    assert.ok(endEv, '8 秒用尽应有 weapon-end');
    assert.equal(endEv.w, 3);
    assert.ok(endTick >= 239 && endTick <= 242, `约 240 tick（8s）用尽，实际 ${endTick}`);
    const brushCount = evs.filter((e) => e.type === 'brush').length;
    assert.ok(brushCount >= 55 && brushCount <= 65, `约 60 次 brush 事件，实际 ${brushCount}`);
    let s = g.snapshot();
    assert.equal(s.players[0].w, 0);
    assert.equal(s.players[0].ws, 2);
    assert.equal(s.players[0].wa, 0);
    assert.equal(evs.filter((e) => e.type === 'shoot').length, 0, '用尽前没射过子弹');

    // 用尽后继续按住 → 自动切回速射枪
    const evs2 = [];
    let blaster = false;
    for (let i = 0; i < 30 && !blaster; i += 1) {
      tickN(g, 1, evs2);
      blaster = evs2.some((e) => e.type === 'shoot' && e.w === undefined);
    }
    assert.ok(blaster, '滚刷用尽后自动回退速射枪');
    // 不能再用其它特殊武器
    g.input(0, { type: 'weapon', w: 1 });
    const evs3 = [];
    tickN(g, 2, evs3);
    assert.equal(evs3.filter((e) => e.type === 'weapon').length, 0);
  }
});

test('S2 连涂：涂地累积 / 2.6 秒断涂清零 / 被击中清零 / 加速冷却回复', () => {
  // 累积与超时
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: 1, y: 0 });
    tickN(g, 30);
    g.input(0, { type: 'move', x: 0, y: 0 });
    let s = g.snapshot();
    assert.ok(s.players[0].ch >= 2, `走 1 秒连涂应 ≥2：${s.players[0].ch}`);
    assert.ok(s.players[0].ch <= CHAIN_RULES.max);
    tickN(g, 70); // 2.33s：还没到 2.6s
    s = g.snapshot();
    assert.ok(s.players[0].ch >= 1, '2.33s 未满 2.6s 仍保留连涂');
    tickN(g, 12); // 累计约 2.73s → 断涂
    s = g.snapshot();
    assert.equal(s.players[0].ch, 0, '2.6 秒没有新涂 → 连涂清零');
  }

  // 被击中清零
  {
    const g = makeGame();
    g.input(0, { type: 'move', x: 1, y: 0 });
    tickN(g, 30);
    g.input(0, { type: 'move', x: 0, y: 0 });
    assert.ok(g.snapshot().players[0].ch >= 2);
    g.input(1, { type: 'aim', a: Math.PI });
    g.input(1, { type: 'shoot', on: true });
    tickN(g, 1);
    g.input(1, { type: 'shoot', on: false });
    let hitTick = -1;
    for (let i = 1; i <= 40; i += 1) {
      tickN(g, 1);
      if (g.snapshot().players[0].slow === 1) {
        hitTick = i;
        break;
      }
    }
    assert.ok(hitTick > 0, '应被 P2 命中');
    assert.equal(g.snapshot().players[0].ch, 0, '被击中 → 连涂清零');
    tickN(g, 5);
    assert.ok(g.snapshot().players[0].x < 560, `被击退：P1 x=${g.snapshot().players[0].x}`);
    assert.equal(g.snapshot().players[0].ch, 0, '断涂后不自行恢复');
  }

  // 冷却加速：带连涂的冲刺冷却明显短于纯冲刺
  {
    const A = makeGame();
    A.input(0, { type: 'move', x: 1, y: 0 });
    tickN(A, 51);
    A.input(0, { type: 'move', x: 0, y: 0 });
    const chBefore = A.snapshot().players[0].ch;
    assert.ok(chBefore >= 2, `冲刺前连涂 ${chBefore}`);
    A.input(0, { type: 'aim', a: Math.PI });
    A.input(0, { type: 'dash' });
    tickN(A, 24);
    const a = A.snapshot();
    const B = makeGame();
    B.input(0, { type: 'aim', a: 0 });
    B.input(0, { type: 'dash' });
    tickN(B, 24);
    const b = B.snapshot();
    assert.ok(a.players[0].ch > b.players[0].ch, `有连涂 ch=${a.players[0].ch} 应高于纯冲刺 ch=${b.players[0].ch}`);
    assert.ok(a.players[0].dashCd < b.players[0].dashCd - 60, `连涂加速冲刺冷却：${a.players[0].dashCd} vs ${b.players[0].dashCd}`);
    assert.ok(a.players[0].dashCd > 0 && b.players[0].dashCd > 0);
  }
});

test('S2 墨核：6 秒出现 / 站核占领与脉冲涂地 / 争夺冻结 / 推回翻转 / 控核统计', () => {
  const g = makeGame();
  const evs = [];
  // 1.8s：P1 走到核区中心旁（x≈818）
  g.input(0, { type: 'move', x: 1, y: 0 });
  tickN(g, 54, evs);
  g.input(0, { type: 'move', x: 0, y: 0 });
  let s = g.snapshot();
  assert.equal(s.core, null, '6 秒前没有墨核');
  assert.ok(s.players[0].x > 800 && s.players[0].x < 826);

  tickN(g, 125, evs); // 到 5.97s
  s = g.snapshot();
  assert.equal(s.core, null, '5.97s 仍未出现');
  tickN(g, 1, evs); // 6.00s：墨核出现，P1 在核区开始推进
  s = g.snapshot();
  assert.ok(s.core, '6 秒时墨核出现');
  assert.equal(s.core.x, 800);
  assert.equal(s.core.y, 500);
  assert.equal(s.core.r, CORE_RULES.radius);
  assert.equal(s.core.ow, -1);
  assert.ok(s.core.cl >= 1 && s.core.cl < 10, `刚出现时进度很小：${s.core.cl}`);
  assert.equal(s.core.ct, 0, '未占领不算控核');

  // 约 2.63s 后占领（站核 p1 已在此）→ 立即脉冲一次
  tickN(g, 82, evs); // 到约 8.73s
  s = g.snapshot();
  assert.equal(s.core.ow, 0, 'P1 单站核区约 2.63s 后占领');
  assert.equal(s.core.cl, 100);
  assert.equal(s.core.ct, 1, '归属者在核区 → 控核中');
  assert.ok(s.core.ps >= 1, '占领瞬间立即脉冲一次');
  assert.equal(cellAt(decodeGrid(s), 800, 600), 1, '脉冲把核区外圈（半径 155）涂成 P1');
  assert.equal(cellAt(decodeGrid(s), 600, 600), 0, '脉冲半径之外仍是空地');
  assert.ok(s.counts[0] > 120, `墨核脉冲涂出一大片：${s.counts[0]}`);

  // 继续站核 2 秒：脉冲继续（ps 至少再 +2）
  const ps0 = s.core.ps;
  tickN(g, 60, evs);
  s = g.snapshot();
  assert.equal(s.core.ow, 0);
  assert.equal(s.core.ct, 1);
  assert.ok(s.core.ps >= ps0 + 2, `每 0.9s 脉冲一次：${ps0} → ${s.core.ps}`);

  // P2 走到核区：双方都在 → 争夺冻结（进度/脉冲都不动）
  g.input(1, { type: 'move', x: -1, y: 0 });
  tickN(g, 53, evs);
  g.input(1, { type: 'move', x: 0, y: 0 });
  s = g.snapshot();
  assert.ok(Math.abs(s.players[1].x - 831.2) < 1.5, `P2 x=${s.players[1].x}`);
  assert.ok(Math.abs(s.players[0].x - 779.2) < 1.5, `P1 被挤开 x=${s.players[0].x}`);
  assert.equal(s.core.ow, 0);
  const psContest = s.core.ps;
  tickN(g, 30, evs);
  s = g.snapshot();
  assert.equal(s.core.ow, 0);
  assert.equal(s.core.cl, 100, '争夺中进度冻结');
  assert.equal(s.core.ps, psContest, '争夺中停止脉冲');
  assert.equal(s.core.ct, 0);

  // P1 离开（向下 0.9s → y≈779）：P2 单独在核区把进度往回推；归属仍 P1 直到进度过 0（此时不脉冲）
  g.input(0, { type: 'move', x: 0, y: 1 });
  tickN(g, 27, evs);
  g.input(0, { type: 'move', x: 0, y: 0 });
  s = g.snapshot();
  // 下方掩体挡在 y=624（700..900, 650..800），P1 已被推离核区（距核心 125.7 > 102.5，不再是控核）
  assert.ok(s.players[0].y > 600 && s.players[0].y < 640, `P1 y=${s.players[0].y}`);
  assert.equal(s.core.ow, 0);
  assert.equal(s.core.ct, 0, '归属者离开核区 → 不控核、不脉冲');
  assert.ok(s.core.cl < 100 && s.core.cl > 60, `P2 单独推进进度：${s.core.cl}`);
  assert.equal(s.core.ps, psContest, '被对手推回时不脉冲');

  // P2 继续单独站核：先推回中立（ow=-1），再到 -100 翻转为 P2
  let sawNeutral = false;
  let flipTicks = null;
  for (let i = 0; i < 220; i += 1) {
    tickN(g, 1, evs);
    s = g.snapshot();
    if (s.core.ow === -1) sawNeutral = true;
    if (s.core.ow === 1) {
      flipTicks = i + 1;
      break;
    }
    assert.equal(g.result(), null);
  }
  assert.ok(sawNeutral, '进度经过 0 时先变为中立');
  assert.ok(flipTicks !== null, 'P2 应能推回并翻转墨核');
  assert.equal(s.core.ow, 1);
  assert.equal(s.core.cl, -100);
  assert.equal(s.core.ct, 1, '翻转后 P2 控核');
  assert.ok(s.core.ps >= psContest + 1, 'P2 占领后立刻脉冲');

  // P2 控核 1.2 秒：核区变成电青色 P2
  tickN(g, 35, evs);
  s = g.snapshot();
  assert.ok(s.core.ps >= psContest + 2);
  assert.equal(cellAt(decodeGrid(s), 800, 600), 2, 'P2 控核后核区被电青墨覆盖');
  assert.equal(cellAt(decodeGrid(s), 830, 470), 2, '核区另一侧也归 P2');
  assert.ok(s.counts[1] > s.counts[0], `P2 占据核区后墨量反超：${s.counts}`);
  assert.equal(g.result(), null, '此时尚未到 65% 或 60 秒');

  // 站到终场：结算带墨核统计（P2 一直在核区，累计控核时长更长）
  const evs2 = [];
  const res = tickN(g, 1300, evs2);
  assert.ok(res, '最终应结算');
  assert.equal(res.reason, 'time');
  assert.equal(res.winner, 1);
  assert.equal(res.stats.map, 0);
  assert.equal(res.stats.mapName, '霓虹主场');
  assert.equal(res.stats.coreCaptures[0], 1);
  assert.equal(res.stats.coreCaptures[1], 1);
  assert.ok(res.stats.coreHeldMs[0] > 2000 && res.stats.coreHeldMs[0] < 7000, `P1 控核时长 ${res.stats.coreHeldMs[0]}`);
  assert.ok(res.stats.coreHeldMs[1] > 30000, `P2 控核时长 ${res.stats.coreHeldMs[1]}`);
  assert.ok(res.stats.corePulses[1] > res.stats.corePulses[0]);
  const labels = res.stats.rows.map((r) => r.label);
  assert.deepEqual(labels.slice(0, 6), ['涂地占比', '累计涂墨', '命中对手', '喷墨弹', '冲刺', '墨爆']);
  assert.deepEqual(labels.slice(6), ['最高连涂', '墨核控制', '特殊武器']);
  const row = (label) => res.stats.rows.find((r) => r.label === label);
  assert.equal(row('墨核控制').p1, `${(res.stats.coreHeldMs[0] / 1000).toFixed(1)}s`);
  assert.equal(row('墨核控制').p2, `${(res.stats.coreHeldMs[1] / 1000).toFixed(1)}s`);
  assert.equal(row('特殊武器').p1, '0 次');
});

test('S2 墨泉回廊：认领墨泉 → 按归属者喷发涂地；离开仍保留归属；对手到泉可抢走', () => {
  const g = makeGameRng(() => 0.6);
  const evs = [];
  let s = g.snapshot();
  assert.equal(s.map, 1);
  assert.equal(s.paintable, 2416);
  assert.deepEqual(s.vents, [-1, -1]);
  const ventEvents = (list) => list.filter((e) => e.type.startsWith('vent'));

  // P1：右 1.6s（x=756）→ 上 0.8s（y≈252）→ 距上泉 (800,250) 约 44；停住到 4.77s
  g.input(0, { type: 'move', x: 1, y: 0 });
  tickN(g, 48, evs);
  g.input(0, { type: 'move', x: 0, y: -1 });
  tickN(g, 24, evs);
  g.input(0, { type: 'move', x: 0, y: 0 });
  tickN(g, 71, evs); // 到 4.77s：已过 3.6s 喷发
  s = g.snapshot();
  assert.ok(Math.abs(s.players[0].x - 756) < 1.2 && Math.abs(s.players[0].y - 252) < 1.2, `P1 (${s.players[0].x}, ${s.players[0].y})`);
  assert.deepEqual(s.vents, [0, -1], 'P1 认领上泉；下泉仍中立');
  assert.deepEqual(
    ventEvents(evs).map((e) => `${e.type}:${e.i}:${e.by}`),
    ['vent:0:0', 'vent-erupt:0:0'],
    '第一轮：认领 + 喷发各一次',
  );
  assert.equal(cellAt(decodeGrid(s), 787, 312), 1, '上泉喷发把 (787,312) 喷成 P1（只有墨泉能涂到）');
  assert.equal(cellAt(decodeGrid(s), 800, 790), 0, '未认领的下泉不喷发');

  // P1 离开上泉：下 13 tick → 左 28 tick → 停在 (≈467, 386)：距上泉 359、下泉 493、墨核 352，都不在范围内
  // P2 出发：tick 150..197 左移 1.6s（x=844）→ tick 198..221 上移 0.8s（y≈252），距上泉 44
  g.input(0, { type: 'move', x: 0, y: 1 });
  tickN(g, 6, evs); // ticks 144..149
  g.input(1, { type: 'move', x: -1, y: 0 });
  tickN(g, 7, evs); // ticks 150..156：P1 下移共 13 tick
  g.input(0, { type: 'move', x: -1, y: 0 });
  tickN(g, 28, evs); // ticks 157..184：P1 左移 28 tick
  g.input(0, { type: 'move', x: 0, y: 0 });
  tickN(g, 13, evs); // ticks 185..197：P2 左移共 48 tick → x=844
  g.input(1, { type: 'move', x: 0, y: -1 });
  tickN(g, 24, evs); // ticks 198..221：P2 上移 24 tick → y≈252（t≈7.37s）
  g.input(1, { type: 'move', x: 0, y: 0 });
  s = g.snapshot();
  assert.ok(s.time > 7300 && s.time < 7500, `P2 到位时间 ${s.time}`);
  assert.ok(Math.abs(s.players[0].x - 466.7) < 2 && Math.abs(s.players[0].y - 386.3) < 2, `P1 (${s.players[0].x}, ${s.players[0].y})`);
  assert.ok(Math.abs(s.players[1].x - 844) < 1.2 && Math.abs(s.players[1].y - 252) < 1.2, `P2 (${s.players[1].x}, ${s.players[1].y})`);
  assert.deepEqual(s.vents, [0, -1], '第二轮喷发前仍归 P1');
  assert.equal(cellAt(decodeGrid(s), 787, 312), 1);
  assert.equal(s.core.ow, -1, '墨核已出现但无人占领');
  const p2CountsBefore = s.counts[1];

  // 第二轮 8.6s 喷发：P2 在上泉旁、P1 远离 → 上泉归 P2 并按电青喷发
  tickN(g, 70, evs); // 到约 9.7s（4 次脉冲 8.6/8.85/9.1/9.35 全走完）
  s = g.snapshot();
  assert.ok(s.time > 9600, `时间 ${s.time}`);
  assert.deepEqual(s.vents, [1, -1], 'P2 抢走上泉');
  assert.deepEqual(
    ventEvents(evs).map((e) => `${e.type}:${e.i}:${e.by}`),
    ['vent:0:0', 'vent-erupt:0:0', 'vent:0:1', 'vent-erupt:0:1'],
    '第二轮：归属翻转 + 按 P2 喷发',
  );
  assert.equal(cellAt(decodeGrid(s), 787, 312), 2, '上泉喷发改为电青 P2');
  assert.equal(cellAt(decodeGrid(s), 800, 790), 0, '下泉仍不喷发');
  assert.ok(s.counts[1] > p2CountsBefore + 10, `P2 喷发扩大占墨：${p2CountsBefore} → ${s.counts[1]}`);
  assert.equal(s.core.ow, -1, '双方都没站核');

  // 双方都离开上泉（P2 下 13 tick → 左 32 tick 到 P1 附近 ≈(516, 386)，同样远离双泉与核区）：
  // 第三轮（13.6s）仍保留归属 P2 并按 P2 喷发，不再发 vent 翻转事件
  g.input(1, { type: 'move', x: 0, y: 1 });
  tickN(g, 13, evs); // ticks 292..304
  g.input(1, { type: 'move', x: -1, y: 0 });
  tickN(g, 32, evs); // ticks 305..336
  g.input(1, { type: 'move', x: 0, y: 0 });
  tickN(g, 95, evs); // 到约 14.4s，跨过第三轮喷发（13.6s）
  s = g.snapshot();
  assert.ok(s.time > 14300, `时间 ${s.time}`);
  assert.ok(Math.abs(s.players[0].x - 466.7) < 4 && Math.abs(s.players[0].y - 386.3) < 2, `P1 (${s.players[0].x}, ${s.players[0].y})`);
  assert.ok(s.players[1].y > 375 && s.players[1].y < 400 && s.players[1].x > 490 && s.players[1].x < 560, `P2 (${s.players[1].x}, ${s.players[1].y})`);
  assert.deepEqual(s.vents, [1, -1], '无人近泉：归属保留');
  const vEv = ventEvents(evs);
  assert.equal(vEv.filter((e) => e.type === 'vent').length, 2, '没有新的认领翻转');
  assert.deepEqual(vEv.slice(-1).map((e) => `${e.type}:${e.i}:${e.by}`), ['vent-erupt:0:1'], '第三轮继续按 P2 喷发');
  assert.equal(cellAt(decodeGrid(s), 787, 312), 2);
  assert.equal(cellAt(decodeGrid(s), 800, 790), 0, '下泉始终无人认领');
  assert.equal(g.result(), null);
});

test('S2 传送带码头：上带 +x / 下带 -x 推动、冲刺免疫传送带、障碍与可涂格', () => {
  // 上带与下带
  {
    const g = makeGameRng(() => 0.9);
    const evs = [];
    let s = g.snapshot();
    assert.equal(s.map, 2);
    assert.equal(s.paintable, 2368);
    assert.equal(s.vents, undefined, '传送带码头没有 vents 字段');
    assert.equal(decodeGrid(s).filter((v) => v === 3).length, 192);

    // 移到上带中间：右 1.4s（x=694）→ 上 5 tick（y≈448.3，同时被上带蹭到 x≈711）
    g.input(0, { type: 'move', x: 1, y: 0 });
    tickN(g, 42, evs);
    g.input(0, { type: 'move', x: 0, y: -1 });
    tickN(g, 5, evs);
    g.input(0, { type: 'move', x: 0, y: 0 });
    s = g.snapshot();
    const a = { ...s.players[0] };
    assert.ok(Math.abs(a.y - 448.3) < 0.2, `上带 y=${a.y}`);
    assert.ok(a.x > 700 && a.x < 725, `上带起点 x=${a.x}`);

    // 无输入 1 秒：被上带向右推 170
    tickN(g, 30, evs);
    s = g.snapshot();
    const b = { ...s.players[0] };
    assert.ok(Math.abs(b.x - a.x - 170) < 2, `上带 1s 应 +170：${a.x} → ${b.x}`);
    assert.ok(Math.abs(b.y - 448.3) < 0.2, '传送带只推 x 不改 y');

    // 走到下带（下 10 tick → y≈551.7），被下带向左推 170
    g.input(0, { type: 'move', x: 0, y: 1 });
    tickN(g, 10, evs);
    g.input(0, { type: 'move', x: 0, y: 0 });
    s = g.snapshot();
    const c = { ...s.players[0] };
    assert.ok(Math.abs(c.y - 551.7) < 0.2, `下带 y=${c.y}`);
    assert.ok(c.x > 850 && c.x < 900, `下带起点 x=${c.x}`);
    tickN(g, 30, evs);
    s = g.snapshot();
    const d = { ...s.players[0] };
    assert.ok(Math.abs(c.x - d.x - 170) < 2, `下带 1s 应 -170：${c.x} → ${d.x}`);
    assert.ok(Math.abs(d.y - 551.7) < 0.2);
    assert.equal(g.result(), null);
  }

  // 冲刺期间不受传送带影响：5 tick 位移恰为 187.5（若被传送带叠加会多 ~28）
  {
    const g = makeGameRng(() => 0.9);
    g.input(0, { type: 'move', x: 1, y: 0 });
    tickN(g, 43);
    g.input(0, { type: 'move', x: 0, y: -1 });
    tickN(g, 5);
    g.input(0, { type: 'move', x: 0, y: 0 });
    let s = g.snapshot();
    const x0 = s.players[0].x;
    const y0 = s.players[0].y;
    assert.ok(Math.abs(y0 - 448.3) < 0.2, `应在带上 y=${y0}`);
    g.input(0, { type: 'aim', a: 0 });
    g.input(0, { type: 'dash' });
    tickN(g, 5);
    s = g.snapshot();
    const dx = s.players[0].x - x0;
    assert.ok(Math.abs(dx - 187.5) < 1.2, `冲刺 5 tick 位移应 187.5，实际 ${dx}`);
    assert.ok(dx < 195, '冲刺期间传送带不叠加');
    assert.ok(s.players[0].x < 925, '未撞到右侧掩体');
  }
});

test('S2 结算与快照：新统计行/字段、连涂峰值、特殊武器计数、包体受控', () => {
  const g = makeGame(); // 经典场
  const evs = [];
  // P1：右走 1s 建连涂 → 停下 → 散弹枪朝右；P2：滚刷朝左
  g.input(0, { type: 'move', x: 1, y: 0 });
  tickN(g, 30, evs);
  g.input(0, { type: 'move', x: 0, y: 0 });
  g.input(0, { type: 'aim', a: 0 });
  g.input(0, { type: 'weapon', w: 2 });
  g.input(0, { type: 'shoot', on: true });
  g.input(1, { type: 'aim', a: Math.PI });
  g.input(1, { type: 'weapon', w: 3 });
  g.input(1, { type: 'shoot', on: true });
  let maxCh = [0, 0];
  let maxSnap = 0;
  let res = null;
  for (let i = 0; i < 1900 && !res; i += 1) {
    tickN(g, 1, evs);
    const s = g.snapshot();
    maxCh[0] = Math.max(maxCh[0], s.players[0].ch);
    maxCh[1] = Math.max(maxCh[1], s.players[1].ch);
    maxSnap = Math.max(maxSnap, JSON.stringify(s).length);
    res = g.result();
  }
  assert.ok(res, '60 秒应结算');
  assert.equal(res.reason, 'time');
  assert.equal(res.stats.durationMs, 60000);
  assert.equal(res.stats.map, 0);
  assert.equal(res.stats.mapName, '霓虹主场');
  assert.equal(res.stats.weaponUses[0], 1);
  assert.equal(res.stats.weaponUses[1], 1);
  assert.equal(res.stats.rows.length, 9);
  assert.deepEqual(
    res.stats.rows.map((r) => r.label),
    ['涂地占比', '累计涂墨', '命中对手', '喷墨弹', '冲刺', '墨爆', '最高连涂', '墨核控制', '特殊武器'],
  );
  const row = (label) => res.stats.rows.find((r) => r.label === label);
  assert.equal(row('最高连涂').p1, maxCh[0]);
  assert.equal(row('最高连涂').p2, maxCh[1]);
  assert.equal(res.stats.chainMax[0], maxCh[0]);
  assert.equal(res.stats.chainMax[1], maxCh[1]);
  assert.ok(maxCh[0] >= 2 && maxCh[1] >= 2, `双方都应有连涂：${maxCh}`);
  assert.equal(row('特殊武器').p1, '1 次');
  assert.equal(row('特殊武器').p2, '1 次');
  assert.equal(row('墨核控制').p1, '0.0s', '没人站核 → 无控核');
  assert.equal(row('墨核控制').p2, '0.0s');
  assert.equal(res.stats.coreCaptures[0], 0);
  assert.equal(res.stats.coreHeldMs[0], 0);
  assert.ok(maxSnap < 2500, `快照 JSON 最大 ${maxSnap} 字节应 < 2500`);
  // 旧字段仍在
  for (const k of ['coverage', 'counts', 'painted', 'shots', 'hits', 'dashes', 'bursts']) {
    assert.ok(Array.isArray(res.stats[k]) && res.stats[k].length === 2, `保留旧字段 ${k}`);
  }
  assert.equal(res.stats.paintable, R.paintableCells);
  assert.ok(Array.isArray(res.stats.chainMax) && res.stats.chainMax.length === 2);
});

test('S2 墨泉回廊 65% 提前胜：按 2416 可涂格 / 1571 格判定', () => {
  const g = makeGameRng(() => 0.6);
  const evs = [];
  let res = null;
  for (let tick = 0; tick < 30 * 60; tick += 1) {
    orbitBot(g, 0, tick);
    g.tick(DT);
    evs.push(...g.events());
    const r = g.result();
    if (r) {
      res = r;
      break;
    }
  }
  assert.ok(res, '绕场 bot 应在 60 秒内触发 65% 提前胜');
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'early');
  assert.equal(res.stats.map, 1);
  assert.equal(res.stats.paintable, 2416);
  const need = Math.ceil((R.earlyWinPct / 100) * 2416);
  assert.equal(need, 1571);
  assert.ok(res.stats.counts[0] >= need, `counts[0]=${res.stats.counts[0]} 应 ≥ ${need}`);
  assert.ok(res.stats.coverage[0] >= 65);
  assert.ok(res.stats.durationMs < 60000 && res.stats.durationMs > 20000, `提前胜时长 ${res.stats.durationMs}`);
  assert.equal(res.stats.counts[0] * 100 >= R.earlyWinPct * 2416, true);
  assert.equal(evs.filter((e) => e.type === 'finish').length, 1);
});
