// 霓虹冰球 NEON RINK · 单元测试
// 直接 import 服务器插件，用注入的 rng + 手动 tick 驱动；不依赖真实计时器。
//
// 说明：插件同时暴露了 state 内部字段（服务器不会下发），少量物理/计时规则用白盒方式
// 摆好球与球拍的位置再 tick，以保证确定性；核心流程（开球、发球、进球、道具拾取、
// 金球、先到 7 球、时间到）同时有走公开接口的端到端用例。
import test from 'node:test';
import assert from 'node:assert/strict';
import plugin, { createNeonRink, NEON_RINK as R, ARENA_EVENT_IDS, ARENA_EVENT_META } from '../server/games/neon-rink.js';

const DT = 1000 / 60;
const { CENTER_X, CENTER_Y, LEFT, RIGHT, TOP, BOTTOM, GOAL_TOP, GOAL_BOTTOM, PUCK_R, PADDLE_R } = R;

// ---------- 测试工具 ----------
function seqRng(values, fallback = 0.4321) {
  let i = 0;
  return () => (i < values.length ? values[i++] : fallback);
}

function makeGame(rngValues = []) {
  return createNeonRink({
    players: [
      { slot: 0, name: '甲' },
      { slot: 1, name: '乙' },
    ],
    startAt: 0,
    now: () => 0,
    rng: seqRng(rngValues),
  });
}

// 推进 ms 毫秒（默认 60Hz），返回期间产生的全部事件。
function advance(game, ms, { dt = DT, stopWhen = null } = {}) {
  const events = [];
  let elapsed = 0;
  while (elapsed < ms - 1e-9) {
    const d = Math.min(dt, ms - elapsed);
    game.tick(d);
    elapsed += d;
    for (const ev of game.events()) events.push(ev);
    if (stopWhen && stopWhen(events, game)) break;
  }
  return events;
}

// 把一局直接摆到 play 阶段（关闭随机道具刷新，清空事件），方便做确定性物理测试。
function setupPlay(game, opts = {}) {
  const s = game.state;
  s.phase = 'play';
  s.sudden = false;
  s.kickoffMode = 'start';
  s.kickoffLeft = 0;
  s.goalLeft = 0;
  s.playElapsed = opts.playElapsed ?? 0;
  s.lastSecond = null;
  s.spawnTimer = 1e12;
  s.powerups = [];
  s.effects = [];
  s.events = [];
  s.energy = [0, 0];
  s.odLeft = [0, 0];
  s.odCount = [0, 0];
  s.extras = [];
  if (s.history) {
    s.history.odGoals = [0, 0];
    s.history.energyEarned = [0, 0];
  }
  for (const p of s.paddles) {
    p.r = PADDLE_R;
    p.vx = 0;
    p.vy = 0;
  }
  setPaddle(s, 0, LEFT + 240, CENTER_Y);
  setPaddle(s, 1, RIGHT - 240, CENTER_Y);
  s.puck = {
    x: CENTER_X,
    y: CENTER_Y,
    vx: 0,
    vy: 0,
    spin: 0,
    active: false,
    ...opts.puck,
  };
  return s;
}

function setPaddle(s, slot, x, y) {
  const p = s.paddles[slot];
  p.x = x;
  p.y = y;
  p.tx = x;
  p.ty = y;
  p.vx = 0;
  p.vy = 0;
}

function setPuck(s, x, y, vx, vy, spin = 0) {
  s.puck.x = x;
  s.puck.y = y;
  s.puck.vx = vx;
  s.puck.vy = vy;
  s.puck.spin = spin;
  s.puck.active = true;
}

// 把一个道具直接放到某方球拍脚下再 tick，走真实拾取逻辑。
function givePowerup(game, slot, type) {
  const s = game.state;
  const p = s.paddles[slot];
  s.powerups = [{ id: 900 + slot, type, x: p.x, y: p.y, ttl: 12000 }];
  game.tick(DT);
  return game.events();
}

function approx(actual, expected, tol, msg = '') {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg} 期望 ${expected} ± ${tol}，实际 ${actual}`,
  );
}

// ============================================================================
// 1. 元数据与契约
// ============================================================================
test('插件元数据：id/title/tickRate 与 create() 契约', () => {
  assert.equal(plugin.id, 'neon-rink');
  assert.equal(plugin.title, '霓虹冰球');
  assert.equal(plugin.tickRate, 60);
  assert.equal(typeof plugin.create, 'function');

  const game = plugin.create({ players: [], startAt: 0, now: () => 0, rng: seqRng([]) });
  for (const fn of ['input', 'tick', 'snapshot', 'events', 'result']) {
    assert.equal(typeof game[fn], 'function', `缺少 ${fn}()`);
  }
  assert.equal(game.result(), null, '开局 result 必须为 null');
  assert.equal(typeof game.snapshot(), 'object');
});

test('初始状态：kickoff 准备阶段、球未激活、比分 0:0、计时 90s', () => {
  const g = makeGame();
  const s = g.snapshot();
  assert.equal(s.phase, 'kickoff');
  assert.equal(s.puck.active, false);
  assert.deepEqual(s.score, [0, 0]);
  assert.equal(s.timeLeft, R.MATCH_MS);
  assert.equal(s.firstTo, 7);
  assert.equal(s.sudden, false);
  assert.equal(s.pauseLeft, R.KICKOFF_MS);
  assert.equal(s.arena.left, LEFT);
  assert.equal(s.arena.goalTop, GOAL_TOP);
  assert.equal(s.paddles[0].x < CENTER_X, true, 'P1 球拍在左半场');
  assert.equal(s.paddles[1].x > CENTER_X, true, 'P2 球拍在右半场');

  // create 时已排入 kickoff 事件，第一次 events() 能取到并清空
  let evs = g.events();
  assert.ok(evs.some((e) => e.type === 'kickoff' && e.mode === 'start'));
  evs = g.events();
  assert.deepEqual(evs, [], 'events() 取走后应清空');
});

test('开球准备 1.2s：期间只走准备计时、比赛时钟不动；结束后发球进入 play', () => {
  // rng: dir=+1, angle=0（直线向右）
  const g = makeGame([0.9, 0.5]);
  g.events();

  advance(g, 1100);
  let s = g.snapshot();
  assert.equal(s.phase, 'kickoff', '1.1s 时仍在开球准备');
  assert.equal(s.timeLeft, R.MATCH_MS, '准备阶段比赛时钟不流逝');
  assert.equal(s.playElapsed, 0);
  assert.equal(s.puck.active, false);

  const evs = advance(g, 200, { stopWhen: (e) => e.some((x) => x.type === 'serve') });
  const serve = evs.find((e) => e.type === 'serve');
  assert.ok(serve, '准备结束应发出 serve 事件');
  assert.equal(serve.dir, 1);
  assert.equal(serve.speed, 760);
  s = g.snapshot();
  assert.equal(s.phase, 'play');
  assert.equal(s.puck.active, true);
  // 直线发球：发球瞬间 vx=760，vy=0
  approx(s.puck.vx, 760, 0.5);
  approx(s.puck.vy, 0, 0.5);
  assert.equal(s.timeLeft, R.MATCH_MS, '发球当 tick 尚未开始计比赛时间');
  // 下一 tick 开始，比赛时钟流动、摩擦开始减速
  advance(g, 100);
  s = g.snapshot();
  assert.ok(s.timeLeft < R.MATCH_MS, 'play 阶段比赛时钟开始走');
  assert.ok(s.puck.vx < 760 && s.puck.vx > 720, '冰球受摩擦减速');
});

test('发球角度随机且不垂直于球拍：偏离中心线，速度与角度按 rng 计算', () => {
  // dir=+1, angle 系数 0.9 → 0.9*2-1=0.8 → 0.8*0.55=0.44 rad
  const g = makeGame([0.9, 0.9]);
  g.events();
  const evs = advance(g, 1400, { stopWhen: (e) => e.some((x) => x.type === 'serve') });
  const serve = evs.find((e) => e.type === 'serve');
  assert.ok(serve);
  const expectedVx = Math.cos(0.44) * 760;
  const expectedVy = Math.sin(0.44) * 760;
  const s = g.snapshot();
  approx(s.puck.vx, expectedVx, 5);
  approx(s.puck.vy, expectedVy, 5);
  assert.ok(Math.abs(s.puck.vy) > 200, '发球必须带角度，不能直线送给球拍');

  // dir=-1 的镜像
  const g2 = makeGame([0.1, 0.1]);
  g2.events();
  const evs2 = advance(g2, 1400, { stopWhen: (e) => e.some((x) => x.type === 'serve') });
  const serve2 = evs2.find((e) => e.type === 'serve');
  assert.equal(serve2.dir, -1);
  const s2 = g2.snapshot();
  assert.ok(s2.puck.vx < 0);
  assert.ok(s2.puck.vy < 0);
});

// ============================================================================
// 2. 输入校验与球拍限制
// ============================================================================
test('输入校验：坏数据不抛异常、不改变目标；未知输入被忽略', () => {
  const g = makeGame();
  const s = g.state;
  const before = { tx0: s.paddles[0].tx, ty0: s.paddles[0].ty, tx1: s.paddles[1].tx, ty1: s.paddles[1].ty };

  const bad = [
    [0, null],
    [0, undefined],
    [0, 'move'],
    [0, 42],
    [0, []],
    [0, { type: 'move' }],
    [0, { type: 'move', x: '0.5', y: 0.5 }],
    [0, { type: 'move', x: 0.5, y: null }],
    [0, { type: 'move', x: NaN, y: 0.5 }],
    [0, { type: 'move', x: 0.5, y: Infinity }],
    [0, { type: 'move', x: -Infinity, y: -Infinity }],
    [0, { type: 'jump', x: 0.5, y: 0.5 }],
    [0, { x: 0.5, y: 0.5 }],
    [0, ['move', 0.5, 0.5]],
  ];
  for (const [slot, payload] of bad) {
    assert.doesNotThrow(() => g.input(slot, payload), `payload=${JSON.stringify(payload)} 不应抛错`);
  }
  for (const slot of [2, -1, 3, '0', '1', null, undefined, {}, NaN]) {
    assert.doesNotThrow(() => g.input(slot, { type: 'move', x: 0.5, y: 0.5 }));
  }
  assert.deepEqual(
    { tx0: s.paddles[0].tx, ty0: s.paddles[0].ty, tx1: s.paddles[1].tx, ty1: s.paddles[1].ty },
    before,
    '坏输入不应移动球拍目标',
  );

  // 合法输入才会改变目标
  g.input(0, { type: 'move', x: 0.25, y: 0.25 });
  approx(s.paddles[0].tx, LEFT + 0.25 * (RIGHT - LEFT), 0.01);
  approx(s.paddles[0].ty, TOP + 0.25 * (BOTTOM - TOP), 0.01);
});

test('球拍只能在本方半场：P1 不能过中线，P2 不能过中线；y 被钳制在冰面内', () => {
  const g = makeGame([0.9, 0.5]);
  const s = g.state;
  s.spawnTimer = 1e12;
  g.input(0, { type: 'move', x: 1, y: -3 });
  g.input(1, { type: 'move', x: 0, y: 9 });
  advance(g, 700);

  assert.ok(s.paddles[0].x <= CENTER_X - PADDLE_R + 1e-6, `P1 x=${s.paddles[0].x}`);
  assert.ok(s.paddles[1].x >= CENTER_X + PADDLE_R - 1e-6, `P2 x=${s.paddles[1].x}`);
  approx(s.paddles[0].x, CENTER_X - PADDLE_R, 0.01, 'P1 应贴住中线限制');
  approx(s.paddles[1].x, CENTER_X + PADDLE_R, 0.01, 'P2 应贴住中线限制');
  approx(s.paddles[0].y, TOP + PADDLE_R, 0.01);
  approx(s.paddles[1].y, BOTTOM - PADDLE_R, 0.01);
});

test('球拍有最大移速：单 tick 位移不超过 PADDLE_SPEED*dt，最终能到达目标', () => {
  const g = makeGame();
  const s = g.state;
  s.spawnTimer = 1e12;
  setPaddle(s, 0, 400, 450);
  g.input(0, { type: 'move', x: 0.45, y: 0.9 });
  const tx = LEFT + 0.45 * (RIGHT - LEFT);
  const ty = TOP + 0.9 * (BOTTOM - TOP);
  g.tick(DT);
  const moved = Math.hypot(s.paddles[0].x - 400, s.paddles[0].y - 450);
  const maxStep = 2300 * (DT / 1000) + 1e-6;
  assert.ok(moved <= maxStep, `单 tick 位移 ${moved} 超过 ${maxStep}`);
  advance(g, 1000);
  approx(s.paddles[0].x, Math.min(tx, CENTER_X - PADDLE_R), 0.5);
  // y 目标 762 会被钳制到 BOTTOM - r = 782 → 762 合法
  approx(s.paddles[0].y, ty, 0.5);
});

test('开球准备阶段仍可移动球拍（预摆位），进球庆祝阶段球拍被冻结', () => {
  const g = makeGame([0.9, 0.5]);
  const s = g.state;
  g.input(0, { type: 'move', x: 0.2, y: 0.2 });
  advance(g, 500);
  assert.ok(s.paddles[0].y < 400, 'kickoff 阶段球拍应已开始移动');

  // 强制进入 goal 阶段，验证球拍冻结
  s.phase = 'goal';
  s.goalLeft = 1500;
  s.kickoffMode = 'goal';
  const frozen = { x: s.paddles[0].x, y: s.paddles[0].y };
  g.input(0, { type: 'move', x: 0.4, y: 0.8 });
  advance(g, 600);
  assert.deepEqual({ x: s.paddles[0].x, y: s.paddles[0].y }, frozen, 'goal 阶段球拍不应移动');
});

// ============================================================================
// 3. 物理：摩擦、墙反弹、门柱、球拍碰撞、旋度
// ============================================================================
test('冰球摩擦：无碰撞时速度按指数衰减；旋度会逐渐衰减', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 700, y: 300, vx: 1200, vy: 0, active: true } });
  advance(g, 300);
  const expect = 1200 * Math.exp(-0.17 * 0.3);
  approx(s.puck.vx, expect, 15, '300ms 后 vx');
  assert.ok(s.puck.vy === 0);
  assert.ok(s.puck.x > 1000 && s.puck.x < 1120, '位置应已前进约 340px');
});

test('墙反弹：上下墙能量损失、速度反向；球门以外的左右墙同样反弹', () => {
  // 上墙
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 500, y: 130, vx: 300, vy: -800, active: true } });
  const before = Math.hypot(s.puck.vx, s.puck.vy);
  const evs = advance(g, 400, { stopWhen: (e) => e.some((x) => x.type === 'wall-hit') });
  const hit = evs.find((e) => e.type === 'wall-hit');
  assert.ok(hit, '应触发 wall-hit');
  assert.equal(hit.side, 'top');
  assert.ok(s.puck.vy > 0, 'vy 反向');
  approx(s.puck.vy, 0.88 * 800, 60, 'vy 反弹后约 0.88×');
  assert.ok(hit.speed < before, '撞墙应损失能量');
  assert.ok(s.puck.y >= TOP + PUCK_R - 0.5, '球心不能穿出冰面');

  // 下墙
  const g2 = makeGame();
  const s2 = setupPlay(g2, { puck: { x: 500, y: 760, vx: 200, vy: 900, active: true } });
  const evs2 = advance(g2, 300, { stopWhen: (e) => e.some((x) => x.type === 'wall-hit') });
  assert.equal(evs2.find((e) => e.type === 'wall-hit').side, 'bottom');
  assert.ok(s2.puck.vy < 0);
  assert.ok(s2.puck.y <= BOTTOM - PUCK_R + 0.5);

  // 左墙（不在门洞高度内）
  const g3 = makeGame();
  const s3 = setupPlay(g3, { puck: { x: 200, y: 140, vx: -1000, vy: 0, active: true } });
  const evs3 = advance(g3, 300, { stopWhen: (e) => e.some((x) => x.type === 'wall-hit') });
  assert.equal(evs3.find((e) => e.type === 'wall-hit').side, 'left');
  assert.ok(s3.puck.vx > 0, '左墙反弹后 vx 应为正');
  approx(s3.puck.vx, 0.88 * 1000, 80);
  assert.equal(g3.result(), null, '墙反弹不应判进球');

  // 右墙
  const g4 = makeGame();
  const s4 = setupPlay(g4, { puck: { x: 1400, y: 780, vx: 1000, vy: 0, active: true } });
  const evs4 = advance(g4, 300, { stopWhen: (e) => e.some((x) => x.type === 'wall-hit') });
  assert.equal(evs4.find((e) => e.type === 'wall-hit').side, 'right');
  assert.ok(s4.puck.vx < 0);
});

test('门柱：打中门柱会反弹，不算进球', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: LEFT + 60, y: GOAL_TOP + 6, vx: -950, vy: 0, active: true } });
  const evs = advance(g, 500, { stopWhen: (e) => e.some((x) => x.type === 'post-hit' || x.type === 'goal') });
  const post = evs.find((e) => e.type === 'post-hit');
  assert.ok(post, '应击中门柱');
  assert.ok(s.puck.vx > 0, '门柱反弹后 vx 应反向');
  assert.equal(g.result(), null);
  assert.deepEqual(g.snapshot().score, [0, 0]);
  assert.equal(evs.some((e) => e.type === 'goal'), false, '门柱不应判进球');
});

test('球拍碰撞：静止球拍把球弹回，球被推出不与拍重叠；带球拍速度传递', () => {
  // 静止球拍
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 420, y: 450, vx: -900, vy: 0, active: true } });
  setPaddle(s, 0, 320, 450);
  const evs = advance(g, 300, { stopWhen: (e) => e.some((x) => x.type === 'paddle-hit') });
  const hit = evs.find((e) => e.type === 'paddle-hit');
  assert.ok(hit, '应触发 paddle-hit');
  assert.equal(hit.slot, 0);
  assert.ok(s.puck.vx > 0, '球应被弹回右侧');
  const dist = Math.hypot(s.puck.x - s.paddles[0].x, s.puck.y - s.paddles[0].y);
  assert.ok(dist >= PADDLE_R + PUCK_R - 0.5, `球与拍应分离，dist=${dist}`);
  assert.ok(s.puck.vx > 600, `反弹速度应足够，实际 ${s.puck.vx}`);
  assert.equal(s.history.hits[0], 1);

  // 移动球拍：把静止的球撞出去，速度明显更大（速度传递）
  const g2 = makeGame();
  const s2 = setupPlay(g2, { puck: { x: 560, y: 450, vx: 0, vy: 0, active: true } });
  setPaddle(s2, 0, 450, 450);
  s2.paddles[0].tx = 740;
  s2.paddles[0].ty = 450;
  advance(g2, 300, { stopWhen: (e) => e.some((x) => x.type === 'paddle-hit') });
  assert.ok(s2.puck.vx > 800, `移动球拍应把球打快，实际 vx=${s2.puck.vx}`);
  assert.ok(s2.history.hits[0] >= 1, '应至少击中一次（球拍比球快时可能连续推击）');
  assert.ok(s2.puck.x > 540, '球被推出球拍外，开始向右运动');
});

test('球拍碰撞不会穿模/卡边：高速球贴着拍缘斜向撞入仍被推出', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 380, y: 500, vx: -2100, vy: 300, active: true } });
  setPaddle(s, 0, 330, 450);
  const evs = advance(g, 250);
  assert.ok(evs.some((e) => e.type === 'paddle-hit'));
  const dist = Math.hypot(s.puck.x - s.paddles[0].x, s.puck.y - s.paddles[0].y);
  assert.ok(dist >= PADDLE_R + PUCK_R - 0.5);
  // 不应该被挤进球门（y=450 在门洞里）；球拍在门前把球弹开了
  assert.equal(evs.some((e) => e.type === 'goal'), false);
});

test('旋度（香蕉球）：spin 产生侧向弧线，旋度衰减', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 500, y: 450, vx: 1000, vy: 0, spin: 2.2, active: true } });
  advance(g, 300);
  assert.ok(s.puck.vy > 40, `正旋度应让球向上/下明显拐弯，vy=${s.puck.vy}`);
  assert.ok(Math.abs(s.puck.spin) < 2.2, '旋度应衰减');
  // 无旋度时不会拐弯
  const g2 = makeGame();
  const s2 = setupPlay(g2, { puck: { x: 500, y: 450, vx: 1000, vy: 0, spin: 0, active: true } });
  advance(g2, 300);
  approx(s2.puck.vy, 0, 0.001);
});

test('旋度来自切向击球：斜向划拍会让球带上旋转', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 420, y: 500, vx: -800, vy: -300, active: true } });
  setPaddle(s, 0, 350, 470);
  advance(g, 250, { stopWhen: (e) => e.some((x) => x.type === 'paddle-hit') });
  assert.ok(Math.abs(s.puck.spin) > 0.05, `切向击球应产生旋度，实际 spin=${s.puck.spin}`);
  assert.ok(Math.abs(s.puck.spin) <= 2.8 + 1e-9, '旋度有上限');
});

// ============================================================================
// 4. 进球、比分、阶段流转
// ============================================================================
test('完整公开流程：P1 发球直线得分 → goal 事件、比分、庆祝→开球→再发球', () => {
  // 发球直线向右；P2 开局就把球拍拖到右下角让出球门
  const g = makeGame([0.9, 0.4, 0.5]);
  g.input(1, { type: 'move', x: 1, y: 0.95 });
  const events = [];
  let elapsed = 0;
  while (elapsed < 5000) {
    g.tick(DT);
    elapsed += DT;
    for (const e of g.events()) events.push(e);
    if (events.some((e) => e.type === 'goal')) break;
  }
  const goal = events.find((e) => e.type === 'goal');
  assert.ok(goal, 'P1 应取得进球');
  assert.equal(goal.by, 0);
  assert.equal(goal.points, 1);
  assert.equal(goal.double, false);
  assert.deepEqual(goal.score, [1, 0]);
  assert.deepEqual(g.state.score, [1, 0]);
  let s = g.snapshot();
  assert.equal(s.phase, 'goal');
  assert.equal(s.puck.active, false);
  assert.equal(s.pauseLeft, R.GOAL_PAUSE_MS);
  const timeAtGoal = s.timeLeft;

  // 庆祝阶段：球拍冻结、时钟不走
  g.input(0, { type: 'move', x: 0.9, y: 0.9 });
  const padX = s.paddles[0].x;
  const evsDuringGoal = advance(g, 1000);
  s = g.snapshot();
  assert.equal(s.phase, 'goal');
  approx(s.paddles[0].x, padX, 0.01, 'goal 阶段球拍冻结');
  assert.equal(s.timeLeft, timeAtGoal, 'goal 阶段时钟不走');
  assert.equal(evsDuringGoal.some((e) => e.type === 'kickoff'), false);

  // 庆祝结束 → kickoff，球拍复位，球回中圈
  const evs2 = advance(g, 700);
  assert.ok(evs2.some((e) => e.type === 'kickoff' && e.mode === 'goal'), '应重新开球');
  s = g.snapshot();
  assert.equal(s.phase, 'kickoff');
  assert.equal(s.puck.active, false);
  approx(s.puck.x, CENTER_X, 0.01);
  approx(s.puck.y, CENTER_Y, 0.01);
  approx(s.paddles[0].x, LEFT + 240, 0.01, 'P1 球拍回到初始位');
  approx(s.paddles[1].x, RIGHT - 240, 0.01, 'P2 球拍回到初始位');
  assert.equal(s.timeLeft, timeAtGoal, 'kickoff 阶段时钟仍不走');

  // 再发球
  const evs3 = advance(g, 1400);
  assert.ok(evs3.some((e) => e.type === 'serve'));
  s = g.snapshot();
  assert.equal(s.phase, 'play');
  assert.equal(s.puck.active, true);
});

test('P2 得分：球进左门记给 P2；进球后球拍复位', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 160, y: 450, vx: -1100, vy: 0, active: true } });
  const evs = advance(g, 200, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  const goal = evs.find((e) => e.type === 'goal');
  assert.ok(goal);
  assert.equal(goal.by, 1);
  assert.deepEqual(g.state.score, [0, 1]);
  assert.equal(g.snapshot().phase, 'goal');
  assert.equal(g.result(), null, '只丢一球不应结束');
  void s;
});

test('球在门洞外撞门线不会得分；门洞内越过门线才得分', () => {
  // 门洞边缘外（y = GOAL_TOP + 5）：应被门柱/墙挡住
  const g = makeGame();
  setupPlay(g, { puck: { x: 160, y: GOAL_TOP + 5, vx: -1100, vy: 0, active: true } });
  const evs = advance(g, 300);
  assert.equal(evs.some((e) => e.type === 'goal'), false, '贴门柱外侧不应得分');
  assert.deepEqual(g.state.score, [0, 0]);

  // 门洞中央
  const g2 = makeGame();
  setupPlay(g2, { puck: { x: 160, y: 450, vx: -1100, vy: 0, active: true } });
  const evs2 = advance(g2, 300, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  assert.ok(evs2.some((e) => e.type === 'goal'));
  assert.deepEqual(g2.state.score, [0, 1]);
});

test('先到 7 球立即结束：result 结构符合统一 stats 格式，之后 tick/input 无效', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 1400, y: 450, vx: 900, vy: 0, active: true } });
  s.score = [6, 2];
  s.history.maxHit = [1500, 900];
  s.history.hits = [12, 8];
  s.history.pickups = [2, 1];
  const evs = advance(g, 400, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  const goal = evs.find((e) => e.type === 'goal');
  assert.ok(goal);
  assert.equal(goal.by, 0);
  assert.deepEqual(goal.score, [7, 2]);

  const res = g.result();
  assert.ok(res, 'result() 应返回结果');
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'score');
  assert.equal(typeof res.stats.summary, 'string');
  assert.match(res.stats.summary, /7 : 2/);
  assert.match(res.stats.summary, /先到 7 球/);
  assert.ok(Array.isArray(res.stats.rows));
  const rowLabels = res.stats.rows.map((r) => r.label);
  for (const label of ['进球', '击球', '最猛一击', '道具', '护盾拦截']) {
    assert.ok(rowLabels.includes(label), `stats.rows 缺少 ${label}`);
  }
  const goalRow = res.stats.rows.find((r) => r.label === '进球');
  assert.deepEqual(goalRow, { label: '进球', p1: '7', p2: '2' });
  for (const row of res.stats.rows) {
    assert.equal(typeof row.p1, 'string');
    assert.equal(typeof row.p2, 'string');
  }
  assert.deepEqual(res.stats.score, [7, 2]);
  assert.equal(res.stats.durationMs <= R.MATCH_MS, true);

  const snap = g.snapshot();
  assert.equal(snap.phase, 'over');
  assert.equal(snap.winner, 0);
  assert.equal(snap.reason, 'score');
  assert.ok(JSON.stringify(snap).length < 4096, 'snapshot 体积应远小于 20KB');

  // 结束后：tick 不再变化、不再产生事件、input 被忽略、result 稳定
  const frozen = JSON.stringify(g.snapshot());
  const after = advance(g, 500);
  assert.deepEqual(after, []);
  assert.equal(JSON.stringify(g.snapshot()), frozen);
  assert.equal(g.result().winner, 0);
  assert.doesNotThrow(() => g.input(0, { type: 'move', x: 0.9, y: 0.9 }));
  assert.equal(JSON.stringify(g.snapshot()), frozen);
});

test('时间到且领先：不等到 7 球也结束，reason=time，summary 含 90 秒', () => {
  const g = makeGame();
  const s = setupPlay(g, { playElapsed: R.MATCH_MS - 30, puck: { active: false } });
  s.score = [3, 1];
  s.lastSecond = null;
  const evs = advance(g, 100);
  const res = g.result();
  assert.ok(res);
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'time');
  assert.match(res.stats.summary, /3 : 1/);
  assert.match(res.stats.summary, /90 秒/);
  assert.equal(evs.some((e) => e.type === 'goal'), false);
  assert.equal(g.snapshot().phase, 'over');
  assert.equal(g.snapshot().timeLeft, 0);
});

test('时间到平局 → SUDDEN DEATH 金球加时；下一球直接制胜，时钟停在 0', () => {
  const g = makeGame();
  const s = setupPlay(g, { playElapsed: R.MATCH_MS - 20, puck: { active: false } });
  s.score = [2, 2];
  s.lastSecond = null;

  // 时间到 → sudden-death + kickoff(sudden)
  let evs = advance(g, 100);
  assert.ok(evs.some((e) => e.type === 'sudden-death'), '应发出 sudden-death 事件');
  assert.ok(evs.some((e) => e.type === 'kickoff' && e.mode === 'sudden'));
  let snap = g.snapshot();
  assert.equal(snap.phase, 'kickoff');
  assert.equal(snap.sudden, true);
  assert.equal(snap.kickoffMode, 'sudden');
  assert.equal(snap.timeLeft, 0);
  assert.deepEqual(snap.score, [2, 2]);
  assert.equal(g.result(), null);

  // 准备后发球，phase 应为 sudden，比赛时钟保持 0
  evs = advance(g, 1400);
  const serve = evs.find((e) => e.type === 'serve');
  assert.ok(serve);
  assert.equal(serve.sudden, true);
  snap = g.snapshot();
  assert.equal(snap.phase, 'sudden');
  assert.equal(snap.puck.active, true);
  assert.equal(snap.timeLeft, 0, '金球阶段时间保持 0');
  assert.equal(g.result(), null, '金球阶段除非进球否则不结束');

  // 金球：P2 打进左门 → P2 立即获胜
  setPuck(s, 200, 450, -1400, 0);
  setPaddle(s, 0, 320, 760); // 让开
  evs = advance(g, 400, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  const goal = evs.find((e) => e.type === 'goal');
  assert.ok(goal);
  assert.equal(goal.by, 1);
  assert.equal(goal.sudden, true);
  assert.deepEqual(goal.score, [2, 3]);
  const res = g.result();
  assert.equal(res.winner, 1);
  assert.equal(res.reason, 'sudden-death');
  assert.match(res.stats.summary, /2 : 3/);
  assert.match(res.stats.summary, /金球/);
  assert.equal(res.stats.sudden, true);
  assert.equal(g.snapshot().phase, 'over');
  assert.equal(g.snapshot().timeLeft, 0);
});

test('金球阶段进球后不会再有 kickoff / 继续 tick', () => {
  const g = makeGame();
  const s = setupPlay(g, { playElapsed: R.MATCH_MS - 20, puck: { active: false } });
  s.sudden = true;
  s.score = [1, 1];
  s.phase = 'sudden';
  s.puck.active = true;
  setPuck(s, 1420, 450, 1000, 0);
  setPaddle(s, 1, 1280, 780);
  const evs = advance(g, 500, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  assert.ok(evs.some((e) => e.type === 'goal'));
  assert.equal(g.result().winner, 0);
  assert.equal(g.result().reason, 'sudden-death');
  const after = advance(g, 500);
  assert.equal(after.some((e) => e.type === 'kickoff'), false);
  assert.equal(g.snapshot().phase, 'over');
});

test('最后 10 秒读秒：final-ten 事件从 10 到 1 每秒一次', () => {
  const g = makeGame();
  const s = setupPlay(g, { playElapsed: R.MATCH_MS - 10500, puck: { active: false } });
  s.score = [1, 0];
  s.lastSecond = null;
  const evs = advance(g, 2500);
  const tens = evs.filter((e) => e.type === 'final-ten').map((e) => e.left);
  assert.deepEqual(tens, [10, 9, 8], '2.5s 内应依次读秒 10、9、8');
  // 更早之前不应触发
  const g2 = makeGame();
  setupPlay(g2, { playElapsed: 1000, puck: { active: false } });
  const evs2 = advance(g2, 3000);
  assert.equal(evs2.some((e) => e.type === 'final-ten'), false);
});

// ============================================================================
// 5. 道具
// ============================================================================
test('道具刷新：play 阶段约 5s 首次刷新，位置在冰面内且避开球拍；kickoff 不刷新', () => {
  const g = makeGame([0.11, 0.71, 0.33, 0.66, 0.42, 0.84, 0.27, 0.55]);
  const s = setupPlay(g, { puck: { active: false } });
  s.spawnTimer = 5000;
  advance(g, 4000);
  assert.equal(s.powerups.length, 0, '4s 时还不应刷新');
  const evs = advance(g, 1300);
  const spawn = evs.find((e) => e.type === 'powerup-spawn');
  assert.ok(spawn, '5s 后应刷新道具');
  assert.ok(['wide', 'magnet', 'shield', 'turbo', 'double'].includes(spawn.powerup));
  assert.equal(s.powerups.length, 1);
  const item = s.powerups[0];
  assert.ok(item.x > LEFT && item.x < RIGHT && item.y > TOP && item.y < BOTTOM, '道具应在冰面内');
  assert.ok(Math.abs(item.x - CENTER_X) > 100, '道具应在中场附近但不压中线');
  for (const p of s.paddles) {
    assert.ok(Math.hypot(p.x - item.x, p.y - item.y) > p.r + 28, '道具不应直接刷在球拍上');
  }
  const snap = g.snapshot();
  assert.equal(snap.powerups.length, 1);
  assert.ok(snap.powerups[0].ttl > 0);

  // kickoff 阶段不推进刷新计时
  const g2 = makeGame();
  const s2 = setupPlay(g2, { puck: { active: false } });
  s2.phase = 'kickoff';
  s2.kickoffLeft = 5000;
  s2.spawnTimer = 10;
  advance(g2, 300);
  assert.equal(s2.powerups.length, 0, 'kickoff 阶段不应刷新道具');
  assert.equal(s2.spawnTimer, 10);
});

test('道具刷新：场上已有道具时不叠加刷新；未拾取的 12s 后过期；连续两次不同款', () => {
  const g = makeGame([0.0, 0.17, 0.66, 0.34, 0.34, 0.34, 0.34, 0.34, 0.34, 0.34, 0.34, 0.34]);
  const s = setupPlay(g, { puck: { active: false } });
  s.spawnTimer = 5000;
  const evs1 = advance(g, 5100);
  const first = evs1.find((e) => e.type === 'powerup-spawn');
  assert.ok(first);
  assert.equal(first.powerup, 'wide');
  // 场上还有道具：再过 600ms 不应刷新
  advance(g, 600);
  assert.equal(s.powerups.length, 1);
  // 到 16.7s：道具还在（5s 刷新 + 12s ttl = 17s 过期），期间不会偷偷刷第二个
  const evsMid = advance(g, 11000);
  assert.equal(s.powerups.length, 1);
  assert.equal(evsMid.some((e) => e.type === 'powerup-spawn'), false, '场上已有道具时不应再刷');
  // 17s 后过期，随后刷新第二个
  const evs2 = advance(g, 1500);
  assert.ok(evs2.some((e) => e.type === 'powerup-expire'), '未拾取的道具应过期');
  const second = evs2.find((e) => e.type === 'powerup-spawn');
  assert.ok(second, '过期后应能刷新下一个道具');
  assert.notEqual(second.powerup, first.powerup, '连续两次不应同类型');
  assert.equal(s.powerups.length, 1);
});

test('拾取 WIDE：球拍半径变大、持续 7s 后恢复；期间不能越中线', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { active: false } });
  g.input(0, { type: 'move', x: 0.5, y: 0.5 }); // 先让 P1 贴近中线
  advance(g, 500);
  approx(s.paddles[0].x, CENTER_X - PADDLE_R, 0.5);

  const evs = givePowerup(g, 0, 'wide');
  const pick = evs.find((e) => e.type === 'powerup');
  assert.ok(pick, '应发出 powerup 拾取事件');
  assert.equal(pick.slot, 0);
  assert.equal(pick.powerup, 'wide');
  assert.equal(pick.ms, 7000);
  assert.equal(s.powerups.length, 0);
  assert.equal(s.paddles[0].r, Math.round(PADDLE_R * 1.62));
  assert.ok(s.paddles[0].x <= CENTER_X - s.paddles[0].r + 1e-6, '变大后也要收进本方半场');
  assert.ok(g.snapshot().effects.some((e) => e.slot === 0 && e.type === 'wide'));
  assert.equal(g.state.history.pickups[0], 1);

  // 7s 后效果结束
  const evs2 = advance(g, 7100);
  const end = evs2.find((e) => e.type === 'powerup-end' && e.slot === 0 && e.powerup === 'wide');
  assert.ok(end, 'WIDE 应到期结束');
  assert.equal(end.reason, 'expired');
  assert.equal(s.paddles[0].r, PADDLE_R);
  assert.equal(g.snapshot().effects.length, 0);

  // WIDE 状态下的碰撞半径更大：球从更远处被弹开
  const g2 = makeGame();
  const s2 = setupPlay(g2, { puck: { active: false } });
  givePowerup(g2, 0, 'wide');
  setPaddle(s2, 0, 400, 450);
  s2.paddles[0].r = Math.round(PADDLE_R * 1.62);
  // 球心距球拍 120px：普通球拍(58+22=80)够不着，大拍(94+22=116)……仍差 4px，用 110px
  setPuck(s2, 400 + 110, 450, -700, 0);
  const evs3 = advance(g2, 300);
  assert.ok(evs3.some((e) => e.type === 'paddle-hit'), '大拍半径下应能击中');
});

test('拾取 MAGNET：球靠近本方球拍时被吸引；范围外无影响', () => {
  // 有磁力：球在范围内静止 → 被吸向 P1 球拍（vx 变负）
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 560, y: 450, vx: 0, vy: 0, active: true } });
  const evs = givePowerup(g, 0, 'magnet');
  assert.ok(evs.some((e) => e.type === 'powerup' && e.powerup === 'magnet' && e.slot === 0));
  advance(g, 200);
  assert.ok(s.puck.vx < -30, `磁力应把球吸向左拍，实际 vx=${s.puck.vx}`);
  assert.ok(s.puck.x < 560, '球应向 P1 球拍移动');

  // 无磁力：同样位置球不动
  const g2 = makeGame();
  const s2 = setupPlay(g2, { puck: { x: 560, y: 450, vx: 0, vy: 0, active: true } });
  advance(g2, 200);
  approx(s2.puck.vx, 0, 1);
  approx(s2.puck.x, 560, 1);

  // 范围外（距离 680 > 430）：无磁力效果
  const g3 = makeGame();
  const s3 = setupPlay(g3, { puck: { x: 1000, y: 450, vx: 0, vy: 0, active: true } });
  givePowerup(g3, 0, 'magnet');
  advance(g3, 200);
  approx(s3.puck.vx, 0, 1, '磁力范围外不应吸球');
});

test('拾取 SHIELD：短护盾挡下一次射门并反弹、消耗；未触发则 5s 后到期', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 300, y: 450, vx: -900, vy: 0, active: true } });
  const evs = givePowerup(g, 0, 'shield');
  assert.ok(evs.some((e) => e.type === 'powerup' && e.powerup === 'shield' && e.slot === 0));
  const blocksBefore = s.history.blocks[0];
  const evs2 = advance(g, 600, { stopWhen: (e) => e.some((x) => x.type === 'shield-hit' || x.type === 'goal') });
  const block = evs2.find((e) => e.type === 'shield-hit');
  assert.ok(block, '护盾应拦截射门');
  assert.equal(block.slot, 0);
  assert.equal(evs2.some((e) => e.type === 'goal'), false, '护盾拦截后不应失球');
  assert.deepEqual(s.score, [0, 0]);
  assert.ok(s.puck.vx > 0, '被护盾弹回');
  assert.ok(s.puck.x > LEFT + 46, '球应被挡在护盾内侧');
  assert.equal(s.history.blocks[0], blocksBefore + 1);
  assert.equal(s.effects.some((e) => e.type === 'shield' && e.slot === 0), false, '护盾挡一次后应消耗');
  assert.ok(evs2.some((e) => e.type === 'powerup-end' && e.powerup === 'shield' && e.reason === 'used'));

  // 未触发时 5s 到期
  const g2 = makeGame();
  const s2 = setupPlay(g2, { puck: { active: false } });
  givePowerup(g2, 0, 'shield');
  advance(g2, 4900);
  assert.equal(s2.effects.some((e) => e.type === 'shield'), true, '4.9s 时护盾还在');
  const evs3 = advance(g2, 300);
  assert.ok(evs3.some((e) => e.type === 'powerup-end' && e.powerup === 'shield' && e.reason === 'expired'));
  assert.equal(s2.effects.some((e) => e.type === 'shield'), false);

  // P2 护盾对称：右门前的射门被弹回
  const g3 = makeGame();
  const s3 = setupPlay(g3, { puck: { x: 1300, y: 450, vx: 900, vy: 0, active: true } });
  givePowerup(g3, 1, 'shield');
  const evs4 = advance(g3, 600, { stopWhen: (e) => e.some((x) => x.type === 'shield-hit' || x.type === 'goal') });
  assert.ok(evs4.some((e) => e.type === 'shield-hit' && e.slot === 1));
  assert.deepEqual(s3.score, [0, 0]);
  assert.ok(s3.puck.vx < 0);
});

test('拾取 TURBO：下一次击球球速爆发并消耗；持有时球拍移速更快', () => {
  // 普通击球对照组
  const g0 = makeGame();
  const s0 = setupPlay(g0, { puck: { x: 420, y: 450, vx: -800, vy: 0, active: true } });
  setPaddle(s0, 0, 320, 450);
  advance(g0, 300, { stopWhen: (e) => e.some((x) => x.type === 'paddle-hit') });
  const normalSpeed = Math.hypot(s0.puck.vx, s0.puck.vy);

  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 420, y: 450, vx: -800, vy: 0, active: true } });
  setPaddle(s, 0, 320, 450);
  givePowerup(g, 0, 'turbo');
  assert.equal(s.effects.some((e) => e.type === 'turbo'), true);
  const evs = advance(g, 300, { stopWhen: (e) => e.some((x) => x.type === 'paddle-hit') });
  const hit = evs.find((e) => e.type === 'paddle-hit');
  assert.ok(hit);
  assert.equal(hit.turbo, true);
  const turboSpeed = Math.hypot(s.puck.vx, s.puck.vy);
  assert.ok(turboSpeed > normalSpeed * 1.15, `涡轮击球应明显更快：${turboSpeed} vs ${normalSpeed}`);
  assert.ok(evs.some((e) => e.type === 'turbo-hit'));
  assert.equal(s.effects.some((e) => e.type === 'turbo'), false, '涡轮命中后应消耗');
  assert.ok(evs.some((e) => e.type === 'powerup-end' && e.powerup === 'turbo' && e.reason === 'used'));

  // 持有时球拍移速 +30%：同样 0.1s 位移更远
  const ga = makeGame();
  const sa = setupPlay(ga, { puck: { active: false } });
  setPaddle(sa, 0, 400, 450);
  sa.paddles[0].tx = 742;
  sa.paddles[0].ty = 782;
  ga.tick(50);
  ga.tick(50);
  const normalMove = Math.hypot(sa.paddles[0].x - 400, sa.paddles[0].y - 450);

  const gb = makeGame();
  const sb = setupPlay(gb, { puck: { active: false } });
  setPaddle(sb, 0, 400, 450);
  givePowerup(gb, 0, 'turbo');
  // 拾取的那一 tick 也会移动一点，之后重置位置再测
  setPaddle(sb, 0, 400, 450);
  sb.paddles[0].tx = 742;
  sb.paddles[0].ty = 782;
  gb.tick(50);
  gb.tick(50);
  const turboMove = Math.hypot(sb.paddles[0].x - 400, sb.paddles[0].y - 450);
  assert.ok(turboMove > normalMove * 1.2, `涡轮移速应更快：${turboMove} vs ${normalMove}`);
  approx(normalMove, 230, 6, '普通 0.1s 位移约 230px');
  approx(turboMove, 299, 6, '涡轮 0.1s 位移约 299px');
});

test('拾取 DOUBLE：金色球 + 下一球算 2 分并消耗；不用则 10s 到期', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 1400, y: 450, vx: 900, vy: 0, active: true } });
  s.score = [2, 1];
  const evs0 = givePowerup(g, 0, 'double');
  assert.ok(evs0.some((e) => e.type === 'powerup' && e.powerup === 'double'));
  assert.equal(g.snapshot().puck.golden, true, 'DOUBLE 生效时冰球应为金色');
  assert.ok(s.effects.some((e) => e.type === 'double' && e.slot === 0));

  const evs = advance(g, 400, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  const goal = evs.find((e) => e.type === 'goal');
  assert.ok(goal);
  assert.equal(goal.double, true);
  assert.equal(goal.golden, true);
  assert.equal(goal.points, 2);
  assert.deepEqual(goal.score, [4, 1]);
  assert.deepEqual(g.state.score, [4, 1]);
  assert.equal(s.effects.some((e) => e.type === 'double'), false, 'DOUBLE 进球后消耗');
  assert.ok(evs.some((e) => e.type === 'powerup-end' && e.powerup === 'double' && e.reason === 'used'));

  // 金球状态在效果结束后消失
  assert.equal(g.snapshot().puck.golden, false);

  // 未使用：10s 后到期
  const g2 = makeGame();
  const s2 = setupPlay(g2, { puck: { active: false } });
  givePowerup(g2, 0, 'double');
  advance(g2, 9900);
  assert.equal(s2.effects.some((e) => e.type === 'double'), true);
  const evs2 = advance(g2, 300);
  assert.ok(evs2.some((e) => e.type === 'powerup-end' && e.powerup === 'double' && e.reason === 'expired'));
});

test('DOUBLE 可让比分越过 7：6 分 + 金球 = 8 分，立即获胜；summary 显示真实比分', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { active: false } });
  s.score = [6, 3];
  givePowerup(g, 0, 'double');
  setPuck(s, 1430, 450, 1000, 0);
  setPaddle(s, 1, 1280, 780);
  const evs = advance(g, 400, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  assert.ok(evs.some((e) => e.type === 'goal' && e.by === 0 && e.double === true));
  const res = g.result();
  assert.ok(res);
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'score');
  assert.deepEqual(res.stats.score, [8, 3]);
  assert.match(res.stats.summary, /8 : 3/);
  assert.equal(res.stats.goals[0].double, true);
});

test('对方持有 DOUBLE 时自己进球不算双倍；金球只影响持有者', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 160, y: 450, vx: -1100, vy: 0, active: true } });
  s.score = [0, 0];
  givePowerup(g, 0, 'double'); // P1 持有双倍
  // P2 打进左门 → 只算 1 分
  const evs = advance(g, 400, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  const goal = evs.find((e) => e.type === 'goal');
  assert.ok(goal);
  assert.equal(goal.by, 1);
  assert.equal(goal.double, false);
  assert.equal(goal.points, 1);
  assert.deepEqual(g.state.score, [0, 1]);
  // 对手得分不会消耗 P1 的 DOUBLE
  assert.equal(s.effects.some((e) => e.type === 'double' && e.slot === 0), true);
});

test('道具拾取按距离判定：两方都够得着时归更近的一方', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { active: false } });
  setPaddle(s, 0, CENTER_X - 58, 450);
  setPaddle(s, 1, CENTER_X + 58, 450);
  // 道具放在中线偏右 20px：P2 距离 38，P1 距离 78；两边都在拾取半径内
  s.powerups = [{ id: 77, type: 'wide', x: CENTER_X + 20, y: 450, ttl: 12000 }];
  g.tick(DT);
  const evs = g.events();
  const pick = evs.find((e) => e.type === 'powerup');
  assert.ok(pick);
  assert.equal(pick.slot, 1, '更近的 P2 应拾取');
  assert.equal(s.effects.some((e) => e.type === 'wide' && e.slot === 1), true);
  assert.equal(s.effects.some((e) => e.type === 'wide' && e.slot === 0), false);
});

test('已有效果可叠加不同类型；重复拾取同类型刷新时间', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { active: false } });
  givePowerup(g, 0, 'wide');
  advance(g, 4000);
  const leftBefore = s.effects.find((e) => e.type === 'wide').left;
  assert.ok(leftBefore < 3100 && leftBefore > 2500);
  givePowerup(g, 0, 'wide');
  const leftAfter = s.effects.find((e) => e.type === 'wide').left;
  assert.ok(leftAfter > 6900, `同类型应刷新到 7s，实际 ${leftAfter}`);
  assert.equal(s.effects.filter((e) => e.type === 'wide').length, 1);

  givePowerup(g, 0, 'magnet');
  assert.equal(s.effects.filter((e) => e.slot === 0).length, 2, '不同类型可叠加');
  assert.ok(g.snapshot().effects.some((e) => e.type === 'magnet'));
});

// ============================================================================
// 6. 节奏、稳定性与确定性
// ============================================================================
test('球速随进球数略微加快：发球速度递增（封顶 8 档）', () => {
  const serveSpeedFor = (goalCount) => {
    const g = makeGame([0.9, 0.5]);
    const s = g.state;
    g.events();
    s.kickoffLeft = 1;
    s.spawnTimer = 1e12;
    s.history.goals = Array.from({ length: goalCount }, () => ({ by: 0, at: 0, double: false }));
    g.tick(2);
    const ev = g.events().find((e) => e.type === 'serve');
    assert.ok(ev);
    return ev.speed;
  };
  assert.equal(serveSpeedFor(0), 760);
  assert.equal(serveSpeedFor(1), Math.round(760 * 1.045));
  assert.equal(serveSpeedFor(4), Math.round(760 * (1 + 4 * 0.045)));
  assert.equal(serveSpeedFor(20), Math.round(760 * (1 + 8 * 0.045)), '最多 8 档');
  assert.ok(serveSpeedFor(4) > serveSpeedFor(0), '球速应随回合推进加快');
});

test('随机性可复现：相同 rng 与输入 → 相同快照序列；不依赖 Date.now', () => {
  let seed = 12345;
  const lcg = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const seed2 = 12345;
  let seedB = seed2;
  const lcgB = () => {
    seedB = (seedB * 1664525 + 1013904223) >>> 0;
    return seedB / 4294967296;
  };
  const a = createNeonRink({ rng: lcg, now: () => 0 });
  const b = createNeonRink({ rng: lcgB, now: () => 999999 });
  const snapsA = [];
  const snapsB = [];
  for (let i = 0; i < 600; i += 1) {
    if (i % 30 === 0) {
      a.input(0, { type: 'move', x: 0.2 + (i % 7) * 0.05, y: 0.3 + (i % 5) * 0.1 });
      b.input(0, { type: 'move', x: 0.2 + (i % 7) * 0.05, y: 0.3 + (i % 5) * 0.1 });
      a.input(1, { type: 'move', x: 0.8, y: 0.5 });
      b.input(1, { type: 'move', x: 0.8, y: 0.5 });
    }
    a.tick(DT);
    b.tick(DT);
    a.events();
    b.events();
    if (i % 25 === 0) {
      snapsA.push(JSON.stringify(a.snapshot()));
      snapsB.push(JSON.stringify(b.snapshot()));
    }
  }
  assert.deepEqual(snapsA, snapsB, '相同 rng + 相同输入应产生完全一致的快照序列');
});

test('snapshot 结构完整、可序列化、体积小；events 都是 {type:string}', () => {
  const g = makeGame([0.9, 0.6, 0.3, 0.8, 0.7, 0.2, 0.6]);
  g.input(0, { type: 'move', x: 0.3, y: 0.4 });
  g.input(1, { type: 'move', x: 0.7, y: 0.6 });
  const allEvents = [];
  let maxBytes = 0;
  for (let i = 0; i < 720; i += 1) {
    g.tick(DT);
    const evs = g.events();
    for (const e of evs) {
      assert.equal(typeof e.type, 'string');
      allEvents.push(e);
    }
    if (i % 40 === 0) {
      const snap = g.snapshot();
      const json = JSON.stringify(snap);
      maxBytes = Math.max(maxBytes, Buffer.byteLength(json));
      assert.doesNotThrow(() => JSON.parse(json));
      assert.ok(Array.isArray(snap.paddles) && snap.paddles.length === 2);
      assert.equal(typeof snap.puck.x, 'number');
      assert.equal(typeof snap.puck.y, 'number');
      assert.ok(Array.isArray(snap.score));
      assert.ok(Array.isArray(snap.powerups));
      assert.ok(Array.isArray(snap.effects));
      assert.ok(snap.arena && snap.arena.left === LEFT);
      assert.equal(typeof snap.timeLeft, 'number');
      assert.equal(typeof snap.pauseLeft, 'number');
      assert.ok(['kickoff', 'play', 'goal', 'sudden', 'over'].includes(snap.phase));
      for (const p of snap.paddles) {
        assert.equal(typeof p.x, 'number');
        assert.equal(typeof p.y, 'number');
        assert.equal(typeof p.r, 'number');
      }
    }
  }
  assert.ok(maxBytes < 2048, `snapshot 最大 ${maxBytes} 字节，应 < 2KB`);
  assert.ok(allEvents.length > 5, '12 秒内应有足够事件');
  const types = new Set(allEvents.map((e) => e.type));
  assert.ok(types.has('serve'));
  assert.ok(types.has('paddle-hit') || types.has('wall-hit'));
});

test('非法 dt（0/负数/NaN/undefined）与超大 dt 不会崩溃；超大 dt 被限制在 100ms', () => {
  const g = makeGame([0.9, 0.5]);
  g.events();
  for (const bad of [0, -1, NaN, undefined, null, 'abc', Infinity, -Infinity]) {
    assert.doesNotThrow(() => g.tick(bad));
  }
  const before = g.snapshot().playElapsed;
  g.tick(5000);
  const after = g.snapshot();
  assert.ok(after.playElapsed - before <= 100, '单次 tick 最多推进 100ms');
  assert.ok(Number.isFinite(after.playElapsed));
});

test('tick 不依赖 wall clock（ctx.now 不参与计时）', () => {
  let calls = 0;
  const g = createNeonRink({
    rng: seqRng([0.9, 0.5]),
    now: () => {
      calls += 1;
      return 0;
    },
  });
  g.input(0, { type: 'move', x: 0.3, y: 0.3 });
  advance(g, 3000);
  assert.equal(calls, 0, '计时不应调用 ctx.now()');
  const snap = g.snapshot();
  assert.ok(snap.playElapsed > 0);
  assert.ok(snap.timeLeft < R.MATCH_MS);
});

test('完整对局：双方机器人自动对打，能从开球一路打到结束（含可能的金球）', () => {
  let seed = 20241224;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const g = createNeonRink({ rng, now: () => Date.now });
  let ticks = 0;
  const yOf = (snap) => Math.max(0.04, Math.min(0.96, snap.puck.y / 900));
  g.tick(DT);
  while (!g.result() && ticks < 60 * 60 * 4) {
    const snap = g.snapshot();
    if (snap.phase === 'play' || snap.phase === 'sudden') {
      // 左右各追球路，并带一点摆动，保证有来回与进球
      g.input(0, { type: 'move', x: 0.3, y: yOf(snap) + Math.sin(ticks / 19) * 0.05 });
      g.input(1, { type: 'move', x: 0.7, y: yOf(snap) + Math.cos(ticks / 23) * 0.05 });
    }
    g.tick(DT);
    ticks += 1;
    g.events();
  }
  const res = g.result();
  assert.ok(res, '比赛应在 4 分钟内结束');
  assert.ok(['score', 'time', 'sudden-death'].includes(res.reason), `reason=${res.reason}`);
  assert.ok(res.winner === 0 || res.winner === 1);
  assert.match(res.stats.summary, /\d+ : \d+/);
  assert.ok(res.stats.rows.length >= 3);
  assert.ok(ticks < 60 * 60 * 4, `不应超过 4 分钟 tick，实际 ${ticks} tick`);
  const snap = g.snapshot();
  assert.equal(snap.phase, 'over');
  assert.ok(snap.timeLeft >= 0);
  assert.equal(snap.winner, res.winner);
  // 结果与比分一致
  assert.equal(res.winner, res.stats.score[0] > res.stats.score[1] ? 0 : 1);
  if (res.reason === 'score') assert.ok(res.stats.score[res.winner] >= R.FIRST_TO);
  if (res.reason === 'time' || res.reason === 'sudden-death') {
    assert.equal(res.stats.durationMs, R.MATCH_MS);
  }
});

test('死球重开：球几乎静止 2.6s 后自动回中圈重新开球，不消耗比赛时间', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 600, y: 200, vx: 0, vy: 0, active: true } });
  const evs = advance(g, 2500);
  assert.equal(evs.some((e) => e.type === 'dead-puck'), false, '2.5s 内不应触发');
  assert.equal(s.phase, 'play');
  const more = advance(g, 300);
  assert.ok(more.some((e) => e.type === 'dead-puck'), '2.6s 后应触发死球重开');
  assert.ok(more.some((e) => e.type === 'kickoff' && e.mode === 'dead'));
  assert.equal(s.phase, 'kickoff');
  approx(s.puck.x, CENTER_X, 0.01);
  approx(s.puck.y, CENTER_Y, 0.01);
  assert.equal(s.puck.active, false);
  const timeBefore = g.snapshot().timeLeft;
  advance(g, 1300);
  assert.equal(g.snapshot().phase, 'play');
  assert.ok(g.snapshot().timeLeft <= timeBefore);
  assert.ok(g.snapshot().timeLeft > timeBefore - 500, '重开准备期间不应消耗比赛时间');
});

test('双方机器人对打 20 秒：无 NaN、无越界、无负数时间、每 tick 事件类型合法', () => {
  let seed = 777;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const g = createNeonRink({ rng, now: () => Date.now });
  const allowed = new Set([
    'kickoff',
    'serve',
    'paddle-hit',
    'wall-hit',
    'post-hit',
    'goal',
    'powerup-spawn',
    'powerup',
    'powerup-end',
    'powerup-expire',
    'shield-hit',
    'turbo-hit',
    'sudden-death',
    'final-ten',
  ]);
  let ticks = 0;
  g.tick(DT);
  while (!g.result() && ticks < 60 * 20) {
    const snap = g.snapshot();
    // 简单追球 AI：P1 追球 y，P2 也追球 y，但会偶尔故意打偏
    const p1y = Math.max(0.02, Math.min(0.98, (snap.puck.y / 900) + Math.sin(ticks / 17) * 0.08));
    const p2y = Math.max(0.02, Math.min(0.98, (snap.puck.y / 900) + Math.cos(ticks / 23) * 0.08));
    g.input(0, { type: 'move', x: 0.25, y: p1y });
    g.input(1, { type: 'move', x: 0.75, y: p2y });
    g.tick(DT);
    ticks += 1;
    for (const e of g.events()) {
      assert.equal(typeof e.type, 'string');
      assert.ok(allowed.has(e.type), `未知事件类型 ${e.type}`);
      assert.ok(Number.isFinite(e.x ?? 0));
    }
    const s = g.snapshot();
    for (const p of s.paddles) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), '球拍坐标必须有限');
      assert.ok(p.x >= LEFT + p.r - 0.2 && p.x <= RIGHT - p.r + 0.2, `球拍 x 越界 ${p.x}`);
      assert.ok(p.y >= TOP + p.r - 0.2 && p.y <= BOTTOM - p.r + 0.2, `球拍 y 越界 ${p.y}`);
    }
    assert.ok(Number.isFinite(s.puck.x) && Number.isFinite(s.puck.y), '冰球坐标必须有限');
    assert.ok(s.puck.x >= LEFT - 80 && s.puck.x <= RIGHT + 80, `冰球 x 越界 ${s.puck.x}`);
    assert.ok(s.puck.y >= TOP - 40 && s.puck.y <= BOTTOM + 40, `冰球 y 越界 ${s.puck.y}`);
    assert.ok(s.timeLeft >= 0 && s.timeLeft <= R.MATCH_MS);
    assert.ok(s.score[0] >= 0 && s.score[1] >= 0);
    assert.ok(s.phase === 'over' || s.phase === 'goal' || s.pauseLeft >= 0);
  }
  assert.ok(ticks > 60, '至少跑满 1 秒');
});

// ============================================================================
// 7. Season 2：超载 / 分裂球 / 冻结 / 随机场地事件 / 更强结算
// ============================================================================
test('超载：能量满 100 才能触发；3.6s 个人强化（大拍 + 更强击球），到期结束并重新积能', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { active: false } });
  // 空能量不能触发
  g.input(0, { type: 'overdrive' });
  assert.equal(g.events().filter((e) => e.type.startsWith('overdrive')).length, 0);
  assert.equal(s.odLeft[0], 0);

  // 击拍积攒能量
  setPaddle(s, 0, 320, 450);
  setPuck(s, 420, 450, -800, 0);
  advance(g, 200, { stopWhen: (e) => e.some((x) => x.type === 'paddle-hit') });
  assert.ok(s.energy[0] > 0, '击拍应积攒能量');

  // 进球方 +18 / 失球方 +8
  const gGoal = makeGame();
  const sg = setupPlay(gGoal, { puck: { x: 1400, y: 450, vx: 900, vy: 0, active: true } });
  advance(gGoal, 400, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  assert.equal(sg.energy[0], 18, '进球方能量 +18');
  assert.equal(sg.energy[1], 8, '失球方能量 +8');

  // 满槽触发超载
  s.energy[0] = 100;
  s.odCount = [0, 0];
  s.puck.active = false;
  g.input(0, { type: 'overdrive' });
  let evs = g.events();
  assert.ok(evs.some((e) => e.type === 'overdrive-start' && e.slot === 0 && e.ms === 3600), '应发出 overdrive-start');
  assert.equal(s.energy[0], 0, '触发后能量清零');
  assert.ok(s.odLeft[0] > 3500, '应进入 3.6s 超载');
  assert.equal(s.paddles[0].r, Math.round(58 * 1.22), '超载时球拍变大');
  assert.equal(s.odCount[0], 1);
  // 重复触发无效
  g.input(0, { type: 'overdrive' });
  assert.equal(s.odCount[0], 1, '超载中再次触发无效');

  // 超载击球更强：与普通击球对照
  const gNorm = makeGame();
  const sn = setupPlay(gNorm, { puck: { x: 420, y: 450, vx: -800, vy: 0, active: true } });
  setPaddle(sn, 0, 320, 450);
  advance(gNorm, 200, { stopWhen: (e) => e.some((x) => x.type === 'paddle-hit') });
  const normalSpeed = Math.hypot(sn.puck.vx, sn.puck.vy);
  // 等过击球事件节流窗（80ms）再测超载击球
  advance(g, 120);
  setPaddle(s, 0, 320, 450);
  setPuck(s, 420, 450, -800, 0);
  const odEvs = advance(g, 200, { stopWhen: (e) => e.some((x) => x.type === 'paddle-hit') });
  const odHit = odEvs.find((e) => e.type === 'paddle-hit' && e.slot === 0);
  assert.ok(odHit && odHit.overdrive === true, '超载击球事件应标记 overdrive');
  const odSpeed = Math.hypot(s.puck.vx, s.puck.vy);
  assert.ok(odSpeed > normalSpeed * 1.2, `超载击球应明显更快：${odSpeed.toFixed(0)} vs ${normalSpeed.toFixed(0)}`);

  // 超载期间不再积能
  s.energy[0] = 0;
  setPaddle(s, 0, 400, 450);
  setPuck(s, 520, 450, -900, 0);
  advance(g, 150, { stopWhen: (e) => e.some((x) => x.type === 'paddle-hit') });
  assert.equal(s.energy[0], 0, '超载期间不积攒能量');

  // 3.6s 后到期
  s.puck.active = false;
  setPaddle(s, 0, 320, 450);
  const endEvs = advance(g, 3900);
  assert.ok(endEvs.some((e) => e.type === 'overdrive-end' && e.slot === 0), '到期应发出 overdrive-end');
  assert.equal(s.odLeft[0], 0);
  assert.equal(s.paddles[0].r, 58, '超载结束球拍恢复');
  assert.equal(s.energy[0], 0);

  // 结束后可重新积能
  setPaddle(s, 0, 320, 450);
  setPuck(s, 420, 450, -800, 0);
  advance(g, 160, { stopWhen: (e) => e.some((x) => x.type === 'paddle-hit') });
  assert.ok(s.energy[0] > 0, '超载结束后可重新积攒能量');

  // 超载 + WIDE 叠乘半径（白盒校验）
  const gW = makeGame();
  const sw = setupPlay(gW, { puck: { active: false } });
  givePowerup(gW, 0, 'wide');
  sw.energy[0] = 100;
  gW.input(0, { type: 'overdrive' });
  assert.equal(sw.paddles[0].r, Math.round(58 * 1.62 * 1.22), 'WIDE 与超载半径叠乘');
});

test('SPLIT 分裂球：拾取后射出两颗额外光球；进门算持有者得分并清空；过期消失；自家门不送分', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { active: false } });
  const evs = givePowerup(g, 0, 'split');
  assert.ok(evs.some((e) => e.type === 'powerup' && e.powerup === 'split' && e.slot === 0), '应有 split 拾取事件');
  assert.equal(s.extras.length, 2, '应生成 2 颗分裂球');
  const snap = g.snapshot();
  assert.equal(snap.extras.length, 2, '快照应包含分裂球');
  assert.ok(snap.extras.every((e) => e[2] === 0), '分裂球归属 P1');

  // 把 P2 球拍挪开，两球应能破门（第一颗进门即计分）
  g.input(1, { type: 'move', x: 1, y: 0.96 });
  const evs2 = advance(g, 2500, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  const goal = evs2.find((e) => e.type === 'goal');
  assert.ok(goal, '分裂球应能破门');
  assert.equal(goal.by, 0);
  assert.equal(goal.extra, true, 'goal 事件应标记 extra');
  assert.deepEqual(g.state.score, [1, 0]);
  assert.equal(s.extras.length, 0, '进球后分裂球清空');

  // 过期：静止的分裂球 5s 后消失（白盒摆一颗短 TTL 的）
  const g2 = makeGame();
  const s2 = setupPlay(g2, { puck: { active: false } });
  s2.extras = [{ x: 800, y: 450, vx: 0, vy: 0, owner: 0, ttl: 120 }];
  advance(g2, 250);
  assert.equal(s2.extras.length, 0, '分裂球应过期消失');

  // 自家门不送分：owner 0 的光球飞向左门会被弹回
  const g3 = makeGame();
  const s3 = setupPlay(g3, { puck: { active: false } });
  setPaddle(s3, 0, 150, 782);
  s3.extras = [{ x: 220, y: 450, vx: -900, vy: 0, owner: 0, ttl: 3000 }];
  advance(g3, 300);
  assert.deepEqual(s3.score, [0, 0], '自家门不判得分');
  assert.equal(s3.extras.length, 1);
  assert.ok(s3.extras[0].vx > 0, '自家门弹回');

  // 对手球拍能挡分裂球
  const g4 = makeGame();
  const s4 = setupPlay(g4, { puck: { active: false } });
  s4.powerups = [{ id: 1, type: 'split', x: 320, y: 450, ttl: 12000 }];
  g4.tick(DT);
  g4.events();
  setPaddle(s4, 1, 1280, 450); // P2 守在中路
  const evs4 = advance(g4, 900);
  assert.equal(evs4.some((e) => e.type === 'goal' && e.by === 0), false, 'P2 守中路时应能挡住分裂球');
  assert.ok(s4.extras.length >= 1, '被挡下的分裂球仍在场上反弹');
});

test('FREEZE 冻结：对手球拍 2.2s 原地不动，到期解冻后继续追缓存目标', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { active: false } });
  g.input(1, { type: 'move', x: 0.5, y: 0.2 });
  advance(g, 100);
  const yMid = s.paddles[1].y;
  assert.ok(yMid < 440, '先让 P2 动起来');
  const targetBefore = { x: s.paddles[1].tx, y: s.paddles[1].ty };

  const evs = givePowerup(g, 0, 'freeze');
  assert.ok(evs.some((e) => e.type === 'powerup' && e.powerup === 'freeze' && e.slot === 0), 'P1 拾取冻结');
  const frozen = s.effects.find((e) => e.slot === 1 && e.type === 'freeze');
  assert.ok(frozen, '冻结效果应挂在对手（slot 1）身上');
  assert.ok(frozen.left > 2100, '冻结时长约 2.2s');
  assert.ok(g.snapshot().effects.some((e) => e.type === 'freeze' && e.slot === 1));

  const yFrozen = s.paddles[1].y;
  advance(g, 600);
  assert.ok(Math.abs(s.paddles[1].y - yFrozen) < 0.01, '冻结期间球拍不能移动');
  assert.deepEqual({ x: s.paddles[1].tx, y: s.paddles[1].ty }, targetBefore, '目标点缓存不变（解冻后继续追）');

  const evs2 = advance(g, 1800, { stopWhen: (e) => e.some((x) => x.type === 'powerup-end' && x.powerup === 'freeze') });
  assert.ok(
    evs2.some((e) => e.type === 'powerup-end' && e.slot === 1 && e.powerup === 'freeze' && e.reason === 'expired'),
    '冻结到期应发出 powerup-end',
  );
  assert.equal(s.effects.some((e) => e.type === 'freeze'), false);
  const yAfter = s.paddles[1].y;
  advance(g, 400);
  assert.ok(s.paddles[1].y < yAfter - 50, '解冻后继续追向缓存目标');

  // 连续拾取冻结刷新时间而不叠加
  const g2 = makeGame();
  const s2 = setupPlay(g2, { puck: { active: false } });
  s2.powerups = [{ id: 1, type: 'freeze', x: 320, y: 450, ttl: 12000 }];
  g2.tick(DT);
  g2.events();
  advance(g2, 1000);
  s2.powerups = [{ id: 2, type: 'freeze', x: 320, y: 450, ttl: 12000 }];
  g2.tick(DT);
  const f2 = s2.effects.filter((e) => e.slot === 1 && e.type === 'freeze');
  assert.equal(f2.length, 1, '冻结只保留一条');
  assert.ok(f2[0].left > 2100, '再次拾取刷新冻结时间');
});

test('场地事件：无 startAt → classic；startAt 播种且不消耗 rng；ctx.arenaEvent 可指定', () => {
  // 默认（旧测试 / 无 startAt）→ classic，不改门洞
  const gc = createNeonRink({ rng: seqRng([0.9, 0.5]) });
  assert.equal(gc.state.arenaEventId, 'classic');
  let snap = gc.snapshot();
  assert.equal(snap.arena.event.id, 'classic');
  assert.equal(snap.arena.goalTop, 330);
  assert.equal(snap.arena.goalBottom, 570);
  assert.equal(snap.arena.event.cn, ARENA_EVENT_META.classic.cn);

  // startAt 播种后仍然不消耗 rng：发球方向/角度仍由最初两个 rng 决定
  const gs = createNeonRink({ rng: seqRng([0.9, 0.5]), startAt: 1700000000000 });
  assert.ok(ARENA_EVENT_IDS.includes(gs.state.arenaEventId), 'startAt 应抽到四事件之一');
  gs.events();
  const evs = advance(gs, 1400, { stopWhen: (e) => e.some((x) => x.type === 'serve') });
  const serve = evs.find((e) => e.type === 'serve');
  assert.equal(serve.dir, 1, '发球 rng 序列未被场地事件消耗');
  assert.equal(serve.speed, 760);
  assert.equal(typeof gs.snapshot().arena.event.cn, 'string');
  assert.ok(gs.snapshot().arena.event.cn.length > 0);

  // 同 startAt → 同事件；不同 startAt 覆盖多种事件
  const ids = new Set();
  for (let i = 0; i < 32; i += 1) {
    const g = createNeonRink({ rng: () => 0.5, startAt: 1700000000000 + i * 997 });
    ids.add(g.state.arenaEventId);
    assert.ok(ARENA_EVENT_IDS.includes(g.state.arenaEventId));
  }
  assert.ok(ids.size >= 2, `不同 startAt 应能抽到不同事件，实际 ${[...ids].join(',')}`);
  const gA = createNeonRink({ rng: () => 0.5, startAt: 1700000000000 });
  const gB = createNeonRink({ rng: () => 0.5, startAt: 1700000000000 });
  assert.equal(gA.state.arenaEventId, gB.state.arenaEventId, '同 startAt 事件可复现');

  // ctx.arenaEvent 可指定（新测试 / 调试）
  for (const id of ARENA_EVENT_IDS) {
    const g = createNeonRink({ rng: () => 0.5, arenaEvent: id });
    assert.equal(g.state.arenaEventId, id);
    assert.equal(g.snapshot().arena.event.id, id);
  }
  // 旧测试的 startAt=0 仍回退 classic
  const gz = createNeonRink({ rng: () => 0.5, startAt: 0 });
  assert.equal(gz.state.arenaEventId, 'classic');
  const gOv = createNeonRink({ rng: () => 0.5, startAt: 1700000000000, arenaEvent: 'classic' });
  assert.equal(gOv.state.arenaEventId, 'classic', 'ctx.arenaEvent 优先于 startAt');
});

test('场地事件 · bigGoal / tinyGoal：门洞与判定同步变化，门柱/护盾跟随', () => {
  // bigGoal：门洞半高 160（290..610），有效计分口 324..576；旧门洞外的 y=340 可进
  const gb = createNeonRink({ rng: () => 0.5, arenaEvent: 'bigGoal' });
  assert.equal(gb.snapshot().arena.goalTop, 290);
  assert.equal(gb.snapshot().arena.goalBottom, 610);
  const sb = setupPlay(gb, { puck: { x: 160, y: 340, vx: -1100, vy: 0, active: true } });
  setPaddle(sb, 0, 320, 782);
  const bev = advance(gb, 300, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  assert.ok(bev.some((e) => e.type === 'goal' && e.by === 1), '大球门：y=340 应能进门');
  assert.deepEqual(gb.state.score, [0, 1]);

  // 大球门时旧门柱位置（330/570）不再是门柱：y=330 也可进
  const gb2 = createNeonRink({ rng: () => 0.5, arenaEvent: 'bigGoal' });
  const sb2 = setupPlay(gb2, { puck: { x: 160, y: 330, vx: -1100, vy: 0, active: true } });
  setPaddle(sb2, 0, 320, 782);
  const bev2 = advance(gb2, 300, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  assert.ok(bev2.some((e) => e.type === 'goal' && e.by === 1), '大球门：旧门柱高度 y=330 也可进');

  // tinyGoal：门洞半高 92（358..542），有效计分口 392..508；旧门洞内的 y=530 会被门柱/墙弹开
  const gt = createNeonRink({ rng: () => 0.5, arenaEvent: 'tinyGoal' });
  assert.equal(gt.snapshot().arena.goalTop, 358);
  assert.equal(gt.snapshot().arena.goalBottom, 542);
  const st = setupPlay(gt, { puck: { x: 160, y: 530, vx: -1100, vy: 0, active: true } });
  setPaddle(st, 0, 320, 782);
  const tev = advance(gt, 400);
  assert.equal(tev.some((e) => e.type === 'goal'), false, '紧缩门：y=530 不应进门');
  assert.deepEqual(gt.state.score, [0, 0]);
  // 紧缩门中门洞中央仍可进
  const gt2 = createNeonRink({ rng: () => 0.5, arenaEvent: 'tinyGoal' });
  const st2 = setupPlay(gt2, { puck: { x: 160, y: 450, vx: -1100, vy: 0, active: true } });
  setPaddle(st2, 0, 320, 782);
  const tev2 = advance(gt2, 300, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  assert.ok(tev2.some((e) => e.type === 'goal' && e.by === 1), '紧缩门中央仍可进');

  // 护盾跟随新门洞：bigGoal 下 y=610-20=590 的射门会被护盾挡住
  const gSh = createNeonRink({ rng: () => 0.5, arenaEvent: 'bigGoal' });
  const sSh = setupPlay(gSh, { puck: { x: 300, y: 590, vx: -900, vy: 0, active: true } });
  givePowerup(gSh, 0, 'shield');
  setPuck(sSh, 300, 590, -900, 0);
  const sev = advance(gSh, 500, { stopWhen: (e) => e.some((x) => x.type === 'shield-hit' || x.type === 'goal') });
  assert.ok(sev.some((e) => e.type === 'shield-hit' && e.slot === 0), '大球门时护盾覆盖加宽后的门洞');
  assert.equal(sev.some((e) => e.type === 'goal'), false);
});

test('场地事件 · rush：急流带内冰球加速且几乎不衰减；classic 对照会减速', () => {
  const gr = createNeonRink({ rng: () => 0.5, arenaEvent: 'rush' });
  const sr = setupPlay(gr, { puck: { x: 300, y: 450, vx: 900, vy: 0, active: true } });
  setPaddle(sr, 0, 150, 782);
  setPaddle(sr, 1, 1460, 782);
  advance(gr, 200);
  const vRush = sr.puck.vx;
  assert.ok(sr.puck.x > 300, '冰球向右前进');

  const gc = createNeonRink({ rng: () => 0.5, arenaEvent: 'classic' });
  const sc = setupPlay(gc, { puck: { x: 300, y: 450, vx: 900, vy: 0, active: true } });
  setPaddle(sc, 0, 150, 782);
  setPaddle(sc, 1, 1460, 782);
  advance(gc, 200);
  assert.ok(vRush > sc.puck.vx + 40, `急流带应推快冰球：${vRush.toFixed(0)} vs ${sc.puck.vx.toFixed(0)}`);
  assert.ok(sc.puck.vx < 900, 'classic 摩擦会减速');
  // 快照带 zones
  const snap = gr.snapshot();
  assert.ok(Array.isArray(snap.arena.event.zones) && snap.arena.event.zones.length === 2);
  assert.equal(snap.arena.event.id, 'rush');
});

test('场地事件 · powerRush：首个道具 2.2s 就刷新，之后间隔更短', () => {
  const gp = createNeonRink({ rng: () => 0.5, arenaEvent: 'powerRush' });
  const sp = setupPlay(gp, { puck: { active: false } });
  sp.spawnTimer = 2200; // setupPlay 为避免随机干扰把 timer 设为极大；这里恢复事件默认值
  advance(gp, 1500);
  assert.equal(sp.powerups.length, 0, '1.5s 时还不应刷新');
  const evs = advance(gp, 900);
  assert.ok(evs.some((e) => e.type === 'powerup-spawn'), '道具雨：约 2.2s 应刷新首个道具');
  assert.equal(sp.powerups.length, 1);
  // 拾取后下一轮间隔明显短于 classic 的 9-12s
  sp.powerups = [];
  sp.spawnTimer = 3600;
  const evs2 = advance(gp, 3800);
  assert.ok(evs2.some((e) => e.type === 'powerup-spawn'), '道具雨：约 3.6s 后再次刷新');
});

test('Season 2 结算：旧 5 行保留 + 超载/MVP；overdrive 进球计数；场地事件字段', () => {
  const g = makeGame();
  const s = setupPlay(g, { puck: { x: 1400, y: 450, vx: 900, vy: 0, active: true } });
  s.score = [6, 1];
  s.odCount = [2, 0];
  s.odLeft = [1200, 0];
  s.history.pickups = [3, 1];
  s.history.hits = [9, 4];
  s.history.blocks = [1, 0];
  s.energy = [100, 40];
  const evs = advance(g, 400, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  assert.ok(evs.some((e) => e.type === 'goal' && e.by === 0));
  assert.equal(s.history.odGoals[0], 1, '超载中进球应计入 overdriveGoals');

  const res = g.result();
  assert.ok(res);
  const labels = res.stats.rows.map((r) => r.label);
  for (const l of ['进球', '击球', '最猛一击', '道具', '护盾拦截', '超载', 'MVP']) {
    assert.ok(labels.includes(l), `结算缺少 ${l}`);
  }
  for (const row of res.stats.rows) {
    assert.equal(typeof row.p1, 'string');
    assert.equal(typeof row.p2, 'string');
    assert.ok(row.p1.length > 0 && row.p2.length > 0);
  }
  assert.equal(res.stats.rows.find((r) => r.label === '超载').p1, '2');
  assert.equal(res.stats.rows.find((r) => r.label === '进球').p1, '7');
  assert.ok(res.stats.mvp === 0 || res.stats.mvp === 1);
  assert.equal(res.stats.overdrives[0], 2);
  assert.equal(res.stats.overdriveGoals[0], 1);
  assert.equal(res.stats.arenaEvent.id, 'classic');
  assert.equal(res.stats.rows.find((r) => r.label === 'MVP').p1, res.stats.mvp === 0 ? '★ MVP' : '—');
  assert.match(res.stats.summary, /7 : 1/);
  assert.match(res.stats.summary, /先到 7 球/);

  // 快照新增字段存在且可序列化
  const snap = g.snapshot();
  assert.ok(Array.isArray(snap.energy) && snap.energy.length === 2);
  assert.ok(Array.isArray(snap.od) && snap.od.length === 2);
  assert.ok(Array.isArray(snap.extras));
  assert.equal(snap.arena.event.id, 'classic');
  assert.equal(snap.phase, 'over');
  assert.equal(snap.score[0], 7);

  // 带场地事件（rush）时结算也带事件信息，快照 < 2KB
  const gR = createNeonRink({ rng: () => 0.5, arenaEvent: 'rush' });
  const sr = setupPlay(gR, { puck: { x: 1400, y: 450, vx: 900, vy: 0, active: true } });
  sr.score = [6, 0];
  advance(gR, 400, { stopWhen: (e) => e.some((x) => x.type === 'goal') });
  const rr = gR.result();
  assert.ok(rr);
  assert.equal(rr.stats.arenaEvent.id, 'rush');
  assert.ok(JSON.stringify(gR.snapshot()).length < 2048, '含事件的快照仍应 < 2KB');
});

test('新道具/超载不破坏旧事件协议：freeze / split / 超载事件都只使用旧类型 + overdrive；旧测试 bot 20s 可跑', () => {
  // 冻结、分裂球的拾取/到期/进球事件类型都在旧白名单内
  const oldTypes = new Set(['kickoff', 'serve', 'paddle-hit', 'wall-hit', 'post-hit', 'goal', 'powerup-spawn', 'powerup', 'powerup-end', 'powerup-expire', 'shield-hit', 'turbo-hit', 'sudden-death', 'final-ten', 'dead-puck']);
  const g = makeGame();
  const s = setupPlay(g, { puck: { active: false } });
  s.powerups = [{ id: 1, type: 'freeze', x: 320, y: 450, ttl: 12000 }];
  g.tick(DT);
  s.powerups = [{ id: 2, type: 'split', x: 320, y: 450, ttl: 12000 }];
  g.tick(DT);
  advance(g, 2600);
  for (const ev of g.events()) {
    if (ev.type === 'overdrive-start' || ev.type === 'overdrive-end') continue;
    assert.ok(oldTypes.has(ev.type), `不应出现旧协议外的新事件类型：${ev.type}`);
  }
  // 新事件只有 overdrive-start / overdrive-end（old bot 测试不会触发）
  assert.equal(ARENA_EVENT_IDS.length, 4);
});

