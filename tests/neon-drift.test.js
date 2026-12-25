// 霓虹漂移 NEON DRIFT · 单元测试
// 直接 import 服务器插件，用手动 tick 驱动；不依赖真实计时器、不依赖随机数。
// 大多数物理/规则用公开接口 + 白盒 state 摆位；整局比赛由测试内的纯追踪自动驾驶跑完，
// 以真实输入和真实物理覆盖 加速带 / 漂移 / 氮气 / 圈数 / 冲线 / 结算 的完整链路。
import test from 'node:test';
import assert from 'node:assert/strict';
import plugin, {
  createNeonDrift,
  buildTrack,
  NEON_DRIFT as R,
  NEON_DRIFT_HANDLING as H,
  TRACK_CONTROL,
  TRACK_DEFS,
  CAR_TYPES,
} from '../server/games/neon-drift.js';

const DT = 1000 / 60;
const TAU = Math.PI * 2;

// ---------- 测试工具 ----------
function makeGame() {
  return createNeonDrift({
    players: [
      { slot: 0, name: '甲' },
      { slot: 1, name: '乙' },
    ],
    startAt: 0,
    now: () => 0,
    rng: () => 0.5,
  });
}

function send(game, slot, over = {}) {
  game.input(slot, {
    type: 'input',
    throttle: 0,
    brake: 0,
    steer: 0,
    drift: false,
    ...over,
  });
}

// 推进 n 个 tick；p1/p2 为固定控制对象（null = 不发送输入）；收集事件
function advance(game, n, p1 = null, p2 = null, events = null, dt = DT) {
  for (let i = 0; i < n; i += 1) {
    if (p1) send(game, 0, p1);
    if (p2) send(game, 1, p2);
    game.tick(dt);
    if (events) for (const ev of game.events()) events.push(ev);
  }
  return events;
}

const norm = (a) => {
  let x = a % TAU;
  if (x > Math.PI) x -= TAU;
  if (x <= -Math.PI) x += TAU;
  return x;
};
// 让加速带在指定时长内失效（纯物理/计时测试里避免压到加速带干扰读数）
function suppressPads(game) {
  for (const car of game.cars) car.padAt = game.track.pads.map(() => 1e12);
}
const onTrack = (track, car, slack = 1.5) => {
  const p = track.project(car.x, car.y);
  return Math.abs(p.lat) <= R.roadHalf - R.carRadius + slack;
};
const finiteCar = (car) =>
  [car.x, car.y, car.a, car.vx, car.vy, car.s, car.u, car.charge, car.boostMs].every(
    (v) => typeof v === 'number' && Number.isFinite(v)
  );

// 把车摆到赛道某个 s 处。u 显式给出时同步 laps / 检查点索引，保证白盒状态自洽。
function placeCar(game, slot, { s, lateral = 0, speed = 0, u, lapStartMs, heading = null } = {}) {
  const car = game.cars[slot];
  const track = game.track;
  const L = track.len;
  const ss = ((s % L) + L) % L;
  const p = track.offsetPoint(ss, lateral);
  car.x = p.x;
  car.y = p.y;
  car.a = heading === null ? p.angle : heading;
  car.vx = Math.cos(car.a) * speed;
  car.vy = Math.sin(car.a) * speed;
  car.s = ss;
  car.prevS = ss;
  car.steer = 0;
  car.charge = 0;
  car.driftEarned = 0;
  car.boostMs = 0;
  car.drifting = false;
  car.driftHeldPrev = false;
  if (u !== undefined) {
    car.u = u;
    car.laps = u > 0 ? Math.min(R.laps, Math.floor(u / L)) : 0;
    car.nextGateIdx = Math.min(
      R.gatesPerLap * R.laps,
      Math.max(0, Math.floor(u / (L / R.gatesPerLap) + 1e-9) + 1)
    );
  }
  if (lapStartMs !== undefined) car.lapStartMs = lapStartMs;
  return car;
}

// ---------- 纯追踪自动驾驶（只用于测试；白盒读 state，输入走公开 input）----------
function makeRunner() {
  const track = buildTrack();
  const L = track.len;
  const RAD = 2000;
  const radiusMap = new Array(RAD);
  for (let i = 0; i < RAD; i += 1) {
    const s = (i / RAD) * L;
    const a = track.sampleAt(s - 60);
    const b = track.sampleAt(s);
    const c = track.sampleAt(s + 60);
    const ang = Math.abs(norm(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x)));
    const k = ang / 120;
    radiusMap[i] = k > 1e-6 ? 1 / k : 1e9;
  }
  const radiusAtS = (s) => {
    const wrapped = ((s % L) + L) % L;
    return radiusMap[Math.floor((wrapped / L) * RAD) % RAD];
  };
  const minRadiusAhead = (s, dist, count = 8) => {
    let m = 1e9;
    for (let j = 0; j <= count; j += 1) {
      const r = radiusAtS(s + (dist * j) / count);
      if (r < m) m = r;
    }
    return m;
  };
  const maxCornerSpeed = (radius, drift) => {
    if (radius > 1400) return R.maxSpeed;
    const mult = drift ? H.driftTurnMult : 1;
    let lo = 0;
    let hi = R.maxSpeed;
    for (let i = 0; i < 18; i += 1) {
      const v = (lo + hi) / 2;
      const yaw = H.turnRate * (1 - H.turnHighDamp * Math.min(1, v / R.maxSpeed)) * mult;
      if (v / radius <= yaw * 0.92) lo = v;
      else hi = v;
    }
    return lo;
  };
  function makeBot({ useDrift = true, lane = 0 } = {}) {
    return {
      lane,
      driftHold: false,
      control(car) {
        const s = car.s;
        const speed = Math.hypot(car.vx, car.vy);
        const look = 100 + speed * 0.36;
        const tgt = track.sampleAt(s + look);
        const ttx = tgt.x + tgt.nx * this.lane;
        const tty = tgt.y + tgt.ny * this.lane;
        let steer = norm(Math.atan2(tty - car.y, ttx - car.x) - car.a) * 2.5;
        steer = Math.max(-1, Math.min(1, steer));
        const nearR = minRadiusAhead(s + 30, 180 + speed * 0.35, 8);
        let drift = false;
        if (useDrift) {
          if (this.driftHold) {
            if (Math.abs(steer) < 0.2) this.driftHold = false;
            drift = this.driftHold;
          } else if (Math.abs(steer) > 0.42 && speed > H.driftMinSpeed * 1.25 && nearR < 560) {
            this.driftHold = true;
            drift = true;
          }
        }
        const ahead = 120 + speed * 0.55;
        let target = car.boostMs > 0 ? R.maxSpeed * R.boostMult : R.maxSpeed;
        for (let j = 0; j <= 16; j += 1) {
          const radius = radiusAtS(s + (ahead * j) / 16);
          if (radius > 1400) continue;
          const lim = maxCornerSpeed(radius, drift);
          if (lim < target) target = lim;
        }
        return {
          throttle: speed > target * 1.02 ? 0 : 1,
          brake: speed > target * 1.02 ? 1 : 0,
          steer,
          drift,
        };
      },
    };
  }
  function runRace({ useDrift = true, p1 = true, p2 = false, lane0 = -30, lane1 = 30 } = {}) {
    const game = makeGame();
    const bots = [p1 ? makeBot({ useDrift, lane: lane0 }) : null, p2 ? makeBot({ useDrift, lane: lane1 }) : null];
    const events = [];
    let ticks = 0;
    while (ticks < 8000 && !game.result()) {
      if (bots[0]) send(game, 0, bots[0].control(game.cars[0]));
      if (bots[1]) send(game, 1, bots[1].control(game.cars[1]));
      game.tick(DT);
      for (const ev of game.events()) events.push(ev);
      ticks += 1;
    }
    return { game, events, ticks, result: game.result() };
  }
  return { track, runRace, makeBot };
}

/* ============================ 1. 插件契约 / 赛道 ============================ */
test('插件契约：id / title / tickRate / create 接口', () => {
  assert.equal(plugin.id, 'neon-drift');
  assert.equal(plugin.title, '霓虹漂移');
  assert.equal(plugin.tickRate, 60);
  assert.equal(R.tickRate, 60);
  const game = plugin.create({ players: [], rng: () => 0.5 });
  for (const fn of ['input', 'tick', 'snapshot', 'events', 'result']) {
    assert.equal(typeof game[fn], 'function', `缺少 ${fn}`);
  }
  assert.equal(game.result(), null);
  assert.equal(game.snapshot().phase, 'racing');
});

test('赛道：闭合、够长、无自交、弯道半径与加速带/发车位都在路面内', () => {
  const track = buildTrack();
  const L = track.len;
  assert.ok(L > 5600 && L < 7000, `赛道长度 ${Math.round(L)} 应在 5600-7000`);
  assert.ok(TRACK_CONTROL.length >= 12, '至少 12 个控制点');
  assert.ok(track.pads.length >= 3, '至少 3 个加速带');
  assert.ok(track.render.pts.length >= 120, '渲染采样足够密');
  assert.ok(track.phys.pts.length >= 300);

  // 全部在 3000×2000 世界内并留边距
  for (const [x, y] of track.phys.pts) {
    assert.ok(x > 200 && x < R.worldW - 200, `x=${x} 越界`);
    assert.ok(y > 200 && y < R.worldH - 200, `y=${y} 越界`);
  }
  // 非相邻路段间距 > 2×路宽 + 100，保证不会从一条道“穿”到另一条道（无捷径/无自交）
  const pts = track.phys.pts;
  const n = pts.length;
  let minSep = 1e9;
  for (let i = 0; i < n; i += 2) {
    for (let j = i + 60; j < n; j += 2) {
      if (j - i > n - 60) continue;
      const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
      if (d < minSep) minSep = d;
    }
  }
  assert.ok(minSep > R.roadHalf * 2 + 100, `非相邻路段最小间距 ${minSep.toFixed(0)} 过小`);
  // 最小曲率半径 > 半宽 + 80：内圈边线不会折成尖角
  let minR = 1e9;
  for (let i = 0; i < n; i += 2) {
    const a = pts[(i - 3 + n) % n];
    const b = pts[i];
    const c = pts[(i + 3) % n];
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const bcx = c[0] - b[0];
    const bcy = c[1] - b[1];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const area = Math.abs(abx * acy - aby * acx) / 2;
    const A = Math.hypot(abx, aby);
    const B = Math.hypot(bcx, bcy);
    const C = Math.hypot(acx, acy);
    const rad = area < 1e-6 ? 1e9 : (A * B * C) / (4 * area);
    if (rad < minR) minR = rad;
  }
  assert.ok(minR > R.roadHalf + 80, `最小半径 ${minR.toFixed(0)} 过小`);

  // 发车位：同一起点线、并排、都在路面内且互相不重叠
  assert.ok(Math.abs(track.grids[0].s - (L - R.startBack)) < 1e-6);
  assert.ok(Math.abs(track.grids[1].s - track.grids[0].s) < 1e-6);
  const gap = Math.hypot(track.grids[0].x - track.grids[1].x, track.grids[0].y - track.grids[1].y);
  assert.ok(gap > R.collisionRadius * 2 + 20, `发车横向间距 ${gap.toFixed(0)} 过小`);
  for (let slot = 0; slot < 2; slot += 1) {
    const g = track.grids[slot];
    const proj = track.project(g.x, g.y);
    assert.ok(Math.abs(proj.lat) <= R.roadHalf - R.carRadius, '发车位压到护栏');
  }
  // 加速带都在路面内
  for (const pad of track.pads) {
    const proj = track.project(pad.x, pad.y);
    assert.ok(Math.abs(proj.lat) <= R.roadHalf - 30, `加速带 ${pad.index} 太靠边`);
    assert.ok(Math.abs(pad.lateral) <= R.roadHalf - 40);
  }
  // 起点在底部直道（对客户端 HUD 朝向友好）
  const start = track.sampleAt(0);
  assert.ok(start.y > 1650, `起点应在底部直道，实际 y=${start.y.toFixed(0)}`);
  assert.ok(Math.abs(Math.atan2(start.ty, start.tx)) < 0.35, '起跑方向应基本朝右（东）');
});

/* ============================ 2. 初始快照 / 输入校验 ============================ */
test('初始快照：字段齐全、可序列化、体积小巧、两车都在赛道上', () => {
  const game = makeGame();
  const snap = game.snapshot();
  assert.equal(snap.v, 1);
  assert.equal(snap.phase, 'racing');
  assert.equal(snap.laps, 3);
  assert.equal(snap.raceMs, 100000);
  assert.equal(snap.left, 100000);
  assert.equal(snap.elapsed, 0);
  assert.equal(snap.players.length, 2);
  for (const p of snap.players) {
    for (const key of ['x', 'y', 'a', 'speed', 'lap', 'prog', 'rank', 'charge', 'boost', 'drifting', 'finished', 'lapTime', 'bestLap']) {
      assert.ok(key in p, `玩家快照缺少 ${key}`);
      assert.equal(typeof p[key], 'number', `${key} 应为数字`);
      assert.ok(Number.isFinite(p[key]), `${key} 必须有限`);
    }
    assert.equal(p.lap, 0);
    assert.equal(p.prog, 0);
    assert.equal(p.boost, 0);
    assert.equal(p.finished, 0);
    assert.equal(p.lapTime, 0);
  }
  assert.deepEqual(snap.players.map((p) => p.rank), [0, 1]);
  assert.equal(snap.track.w, R.worldW);
  assert.equal(snap.track.h, R.worldH);
  assert.equal(snap.track.half, R.roadHalf);
  assert.ok(Array.isArray(snap.track.pts) && snap.track.pts.length >= 240);
  assert.equal(snap.track.pts.length % 2, 0);
  assert.ok(Array.isArray(snap.track.pads) && snap.track.pads.length === 4);
  assert.ok(Array.isArray(snap.track.start) && snap.track.start.length === 3);
  // JSON 往返后一致
  const round = JSON.parse(JSON.stringify(snap));
  assert.deepEqual(round, snap);
  const bytes = JSON.stringify(snap).length;
  assert.ok(bytes < 5000, `单帧快照 ${bytes}B 过大（目标 < 5KB）`);
  // 每辆车都在赛道上
  const track = buildTrack();
  for (const p of snap.players) {
    const proj = track.project(p.x, p.y);
    assert.ok(Math.abs(proj.lat) <= R.roadHalf - R.carRadius + 1, '发车位置压墙');
  }
  // 快照与内部状态隔离：改快照不影响后续
  snap.players[0].x = 12345;
  snap.track.pts[0] = -1;
  const next = game.snapshot();
  assert.notEqual(next.players[0].x, 12345);
  assert.notEqual(next.track.pts[0], -1);
});

test('坏输入：null / 数组 / NaN / Infinity / 越界 / 抛错 getter / 错误 type / 非法 slot 全都不崩', () => {
  const game = makeGame();
  const evil = { type: 'input' };
  Object.defineProperty(evil, 'steer', {
    enumerable: true,
    get() {
      throw new Error('boom');
    },
  });
  const bads = [
    null,
    undefined,
    0,
    'input',
    true,
    [],
    [1, 2, 3],
    () => {},
    {},
    { type: 'nope', throttle: 1 },
    { type: 'move', x: 1, y: 2 },
    { type: 'input' },
    { type: 'input', steer: NaN },
    { type: 'input', steer: Infinity },
    { type: 'input', steer: -Infinity },
    { type: 'input', steer: '1' },
    { type: 'input', steer: null },
    { type: 'input', steer: {} },
    { type: 'input', throttle: NaN, brake: Infinity, drift: 'yes' },
    { type: 'input', throttle: 'full', brake: null, drift: 7 },
    { type: 'input', throttle: 1e9, brake: -99, steer: 1e9, drift: true },
    evil,
  ];
  assert.doesNotThrow(() => {
    for (const bad of bads) {
      assert.doesNotThrow(() => game.input(0, bad));
      assert.doesNotThrow(() => game.input(1, bad));
    }
    assert.doesNotThrow(() => game.input(2, { type: 'input', throttle: 1 }));
    assert.doesNotThrow(() => game.input(-1, { type: 'input', throttle: 1 }));
    assert.doesNotThrow(() => game.input('0', { type: 'input', throttle: 1 }));
    assert.doesNotThrow(() => game.input(null, { type: 'input', throttle: 1 }));
  });
  for (let i = 0; i < 30; i += 1) game.tick(DT);
  const snap = game.snapshot();
  for (const p of snap.players) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.a) && Number.isFinite(p.speed));
  }
  assert.doesNotThrow(() => JSON.stringify(snap));
  // 坏值不应污染后续合法输入：重新发一个合法前进指令，车应正常加速
  const before = Math.hypot(game.cars[0].vx, game.cars[0].vy);
  for (let i = 0; i < 30; i += 1) {
    send(game, 0, { throttle: 1 });
    game.tick(DT);
  }
  assert.ok(Math.hypot(game.cars[0].vx, game.cars[0].vy) > before + 20, '坏输入后合法输入应仍能加速');
  // 越界值被钳制：throttle 1e9 → 1、brake -99 → 0、steer 1e9 → 1（不可超过物理上限）
  const g2 = makeGame();
  g2.input(0, { type: 'input', throttle: 1e9, brake: -99, steer: 1e9, drift: true });
  assert.equal(g2.cars[0].in.throttle, 1);
  assert.equal(g2.cars[0].in.brake, 0);
  assert.equal(g2.cars[0].in.steer, 1);
  assert.equal(g2.cars[0].in.drift, true);
});

test('tick 参数校验：坏 dt 忽略；超大 dt 被钳到 100ms；结束后 tick 不再推进时间', () => {
  const game = makeGame();
  for (const dt of [NaN, Infinity, -Infinity, 0, -16, '16', null, undefined, {}]) {
    assert.doesNotThrow(() => game.tick(dt));
  }
  assert.equal(game.state.elapsedMs, 0);
  game.tick(10000);
  assert.ok(game.state.elapsedMs <= 100 + 1e-6 && game.state.elapsedMs > 0, 'dt 应被钳到 100ms');
  const t = game.state.elapsedMs;
  game.tick(DT);
  assert.ok(game.state.elapsedMs > t);
});

test('input 类型别名 control 也能驱动车辆；未知 type 被忽略', () => {
  const game = makeGame();
  game.input(0, { type: 'control', throttle: 1, brake: 0, steer: 0, drift: false });
  for (let i = 0; i < 30; i += 1) game.tick(DT);
  assert.ok(Math.hypot(game.cars[0].vx, game.cars[0].vy) > 60, 'control 别名应生效');
  const v0 = Math.hypot(game.cars[1].vx, game.cars[1].vy);
  for (let i = 0; i < 30; i += 1) {
    game.input(1, { type: 'turbo', throttle: 1 });
    game.tick(DT);
  }
  assert.equal(Math.hypot(game.cars[1].vx, game.cars[1].vy), v0, '未知 type 不应驱动车辆');
});

/* ============================ 3. 车辆物理 ============================ */
test('油门 / 滑行 / 刹车：加速平滑、松油滑行减速、刹车能停住且不倒退', () => {
  const track = buildTrack();
  const game = makeGame();
  suppressPads(game);
  const car = game.cars[0];
  // 油门 2s：从静止加速，沿赛道前进，速度不超过极速
  advance(game, 120, { throttle: 1 });
  let speed = Math.hypot(car.vx, car.vy);
  assert.ok(speed > 250, `2s 后速度 ${speed.toFixed(0)} 应 > 250`);
  assert.ok(speed <= R.maxSpeed + 1e-6, `速度 ${speed.toFixed(0)} 不应超过极速`);
  assert.ok(onTrack(track, car), '直线加速不应出界');
  assert.ok(car.s > track.startS || car.u > 200, '应沿赛道前进');
  // 松开油门：滑行减速
  const s1 = speed;
  advance(game, 45, { throttle: 0 });
  speed = Math.hypot(car.vx, car.vy);
  assert.ok(speed < s1 - 5, `滑行应减速：${s1.toFixed(0)} → ${speed.toFixed(0)}`);
  // 刹车：能停住，且不会倒车
  advance(game, 90, { brake: 1 });
  speed = Math.hypot(car.vx, car.vy);
  assert.ok(speed < 8, `刹车后应基本停住，实际 ${speed.toFixed(1)}`);
  const fwd = car.vx * Math.cos(car.a) + car.vy * Math.sin(car.a);
  assert.ok(fwd > -1e-6, '不应倒车');
  advance(game, 60, { brake: 1 });
  assert.ok(Math.hypot(car.vx, car.vy) < 8, '持续刹车保持静止');
});

test('转向：A/← 向左（角度减小）、D/→ 向右（角度增大）；静止时转不动', () => {
  const mk = () => {
    const g = makeGame();
    placeCar(g, 0, { s: 0.005 * buildTrack().len, lateral: 0, speed: 0, u: 0.005 * buildTrack().len });
    return g;
  };
  // 静止时打方向不转
  const still = mk();
  const a0 = still.cars[0].a;
  advance(still, 30, { steer: 1 });
  assert.ok(Math.abs(norm(still.cars[0].a - a0)) < 1e-6, '静止时不应原地转身');
  // 行驶中向右（屏幕下方）转：yaw 使角度增大
  const gr = mk();
  const ar0 = gr.cars[0].a;
  advance(gr, 15, { throttle: 1, steer: 1 });
  const dr = norm(gr.cars[0].a - ar0);
  assert.ok(dr > 0.08, `向右转角度应增大，实际 ${dr.toFixed(3)}`);
  // 行驶中向左转：角度减小
  const gl = mk();
  const al0 = gl.cars[0].a;
  advance(gl, 15, { throttle: 1, steer: -1 });
  const dl = norm(gl.cars[0].a - al0);
  assert.ok(dl < -0.08, `向左转角度应减小，实际 ${dl.toFixed(3)}`);
  // 转向平滑：一帧内不会瞬间打满
  const gs = mk();
  send(gs, 0, { throttle: 1, steer: 1 });
  gs.tick(DT);
  assert.ok(gs.cars[0].steer > 0 && gs.cars[0].steer < 0.5, `转向应平滑，实际 ${gs.cars[0].steer.toFixed(2)}`);
});

test('漂移：按住漂移+转向时转得更紧、积攒氮气；松手自动喷氮并计一次漂移', () => {
  const track = buildTrack();
  const L = track.len;
  const base = { s: 0.01 * L, lateral: -40, speed: 300, u: 0.01 * L };
  const gGrip = makeGame();
  const gDrift = makeGame();
  suppressPads(gGrip);
  suppressPads(gDrift);
  placeCar(gGrip, 0, base);
  placeCar(gDrift, 0, base);
  const gripA0 = gGrip.cars[0].a;
  const driftA0 = gDrift.cars[0].a;
  const events = [];
  advance(gDrift, 24, { throttle: 1, steer: 1, drift: true }, null, events);
  advance(gGrip, 24, { throttle: 1, steer: 1, drift: false });
  const dGrip = Math.abs(norm(gGrip.cars[0].a - gripA0));
  const dDrift = Math.abs(norm(gDrift.cars[0].a - driftA0));
  assert.ok(dDrift > dGrip * 1.25, `漂移应转得更紧：漂移 ${dDrift.toFixed(2)} rad vs 抓地 ${dGrip.toFixed(2)} rad`);
  const dc = gDrift.cars[0];
  assert.equal(dc.drifting, true);
  assert.ok(dc.charge > 0.12, `漂移 0.4s 应积攒氮气，实际 ${dc.charge.toFixed(3)}`);
  assert.ok(events.some((e) => e.type === 'drift' && e.by === 0 && e.on === true), '应发出 drift 开始事件');
  assert.ok(!events.some((e) => e.type === 'drift' && e.by === 0 && e.on === false), '还按着漂移键时不应提前结束');
  assert.ok(onTrack(track, dc), '漂移测试期间不应出界（撞墙会干扰读数）');

  // 松开漂移键（仍踩油门）：氮气自动喷出，charge 清零，driftCount +1
  const events2 = [];
  send(gDrift, 0, { throttle: 1, steer: 0, drift: false });
  gDrift.tick(DT);
  for (const ev of gDrift.events()) events2.push(ev);
  assert.ok(events2.some((e) => e.type === 'drift' && e.by === 0 && e.on === false), '松开漂移应发出 drift 结束事件');
  assert.ok(events2.some((e) => e.type === 'nitro' && e.by === 0), '松开漂移应触发 nitro 事件');
  assert.equal(dc.charge, 0, '喷氮后 charge 归零');
  assert.ok(dc.boostMs > 0, '喷氮后进入提速状态');
  assert.equal(dc.driftCount, 1, '应计入 1 次漂移');
  assert.equal(dc.nitroCount, 1);
  const boostLeft = dc.boostMs;
  advance(gDrift, 10, { throttle: 1 });
  assert.ok(dc.boostMs < boostLeft, '提速计时应递减');
  const snap = gDrift.snapshot();
  assert.equal(snap.players[0].boost > 0, true);
  assert.ok(snap.players[0].speed > 0);
});

test('漂移条件：低速 / 不打方向 / 未按漂移键都不积攒氮气，也不会误触发', () => {
  const L = buildTrack().len;
  // 低速打方向 + 按漂移（不踩油门，速度始终低于漂移门槛）
  const gSlow = makeGame();
  suppressPads(gSlow);
  placeCar(gSlow, 0, { s: 0.01 * L, lateral: -40, speed: 60, u: 0.01 * L });
  advance(gSlow, 30, { throttle: 0, steer: 1, drift: true });
  assert.equal(gSlow.cars[0].drifting, false, '低速不应进入漂移');
  assert.ok(gSlow.cars[0].charge < 0.02, '低速不应积攒氮气');
  // 高速直行 + 按漂移（不打方向）
  const gStraight = makeGame();
  suppressPads(gStraight);
  placeCar(gStraight, 0, { s: 0.01 * L, lateral: 0, speed: 300, u: 0.01 * L });
  advance(gStraight, 30, { throttle: 1, steer: 0, drift: true });
  assert.ok(gStraight.cars[0].charge < 0.02, '不打方向不应积攒氮气');
  assert.equal(gStraight.cars[0].drifting, false);
  // 高速转向但不按漂移
  const gNoKey = makeGame();
  suppressPads(gNoKey);
  placeCar(gNoKey, 0, { s: 0.01 * L, lateral: -40, speed: 300, u: 0.01 * L });
  advance(gNoKey, 12, { throttle: 1, steer: 1, drift: false });
  assert.ok(gNoKey.cars[0].charge < 0.02, '没按漂移键不应积攒氮气');
  // 小漂移（charge < 阈值）松手不喷氮，也不多计一次漂移
  const gTiny = makeGame();
  suppressPads(gTiny);
  placeCar(gTiny, 0, { s: 0.01 * L, lateral: -40, speed: 300, u: 0.01 * L });
  advance(gTiny, 5, { throttle: 1, steer: 1, drift: true });
  const tiny = gTiny.cars[0];
  const ch = tiny.charge;
  assert.ok(ch > 0 && ch < R.nitroMinCharge, `小漂移 charge=${ch.toFixed(3)} 应小于阈值`);
  send(gTiny, 0, { throttle: 1, steer: 0, drift: false });
  gTiny.tick(DT);
  const evs = gTiny.events();
  assert.ok(!evs.some((e) => e.type === 'nitro'), '不足阈值的松开不应喷氮');
  assert.equal(tiny.nitroCount, 0);
  assert.equal(tiny.driftCount, 0, '攒得太少不计漂移次数');
  assert.ok(tiny.charge < R.nitroMinCharge, '不足阈值时不会凭空凑满');
});

/* ============================ 4. 加速带 ============================ */
test('加速带：压过即触发提速，极速短暂突破基础极速，并发出 pad 事件', () => {
  const track = buildTrack();
  const game = makeGame();
  const pad = track.pads[0];
  const L = track.len;
  // 放在加速带前 110px 的直道上，以 280 起步全油门
  const s0 = pad.s - 110;
  placeCar(game, 0, { s: s0, lateral: pad.lateral, speed: 280, u: s0 });
  const events = [];
  let hitAt = -1;
  let maxSpeed = 0;
  for (let i = 0; i < 90; i += 1) {
    send(game, 0, { throttle: 1 });
    game.tick(DT);
    for (const ev of game.events()) events.push(ev);
    const car = game.cars[0];
    const sp = Math.hypot(car.vx, car.vy);
    if (sp > maxSpeed) maxSpeed = sp;
    if (hitAt < 0 && events.some((e) => e.type === 'pad' && e.by === 0)) hitAt = i;
  }
  const car = game.cars[0];
  const padEv = events.find((e) => e.type === 'pad' && e.by === 0);
  assert.ok(padEv, '应触发 pad 事件');
  assert.equal(padEv.index, 0);
  assert.equal(padEv.ms, R.padBoostMs);
  assert.ok(Number.isFinite(padEv.x) && Number.isFinite(padEv.y));
  assert.equal(car.padCount, 1);
  assert.ok(hitAt >= 0 && hitAt < 60, `应在 1s 内压到加速带（实际第 ${hitAt} 帧）`);
  assert.ok(maxSpeed > R.maxSpeed + 20, `加速带后极速应突破基础极速 ${R.maxSpeed}，实际最高 ${maxSpeed.toFixed(0)}`);
  assert.ok(maxSpeed <= R.maxSpeed * R.boostMult + 1e-6, '不应超过提速上限');
  assert.ok(onTrack(track, car), '加速期间不应出界');
  // 提速结束后会回落到极速附近
  advance(game, 150, { throttle: 1 });
  const after = Math.hypot(car.vx, car.vy);
  assert.ok(car.boostMs === 0);
  assert.ok(after <= R.maxSpeed * 1.05, `提速结束后应回落，实际 ${after.toFixed(0)}`);
});

test('加速带冷却：同一加速带冷却期内不会重复触发（不同加速带独立）', () => {
  const track = buildTrack();
  const game = makeGame();
  const pad = track.pads[0];
  // 直接停在加速带上：触发一次后原地等待，冷却结束前不重复计数
  placeCar(game, 0, { s: pad.s, lateral: pad.lateral, speed: 0, u: pad.s });
  const events = [];
  advance(game, 40, { throttle: 0 }, null, events); // 0.67s
  assert.equal(game.cars[0].padCount, 1, '原地停留只应触发一次');
  assert.ok(!events.some((e) => e.type === 'pad' && e.at > 1), '冷却期内不应重复 pad 事件');
  advance(game, 65, { throttle: 0 }, null, events); // 再 1.08s，超过 1.4s 冷却
  assert.ok(game.cars[0].padCount >= 2, '冷却结束后仍在带上会再次触发');
  assert.ok(events.filter((e) => e.type === 'pad' && e.by === 0).length >= 2);
});

/* ============================ 5. 撞墙 / 撞车 ============================ */
test('撞墙：护栏内不会穿出、会掉速并产生火花事件，之后仍能驶回赛道不卡死', () => {
  const track = buildTrack();
  const L = track.len;
  const game = makeGame();
  suppressPads(game);
  placeCar(game, 0, { s: 0.02 * L, lateral: 0, speed: 330, u: 0.02 * L });
  const events = [];
  let minSpeedAfterHit = 1e9;
  let hitSeen = false;
  let worstLat = 0;
  for (let i = 0; i < 90; i += 1) {
    send(game, 0, { throttle: 1, steer: 1 });
    game.tick(DT);
    for (const ev of game.events()) events.push(ev);
    const proj = track.project(game.cars[0].x, game.cars[0].y);
    worstLat = Math.max(worstLat, Math.abs(proj.lat));
    if (events.some((e) => e.type === 'wall-hit' && e.by === 0)) {
      hitSeen = true;
      minSpeedAfterHit = Math.min(minSpeedAfterHit, Math.hypot(game.cars[0].vx, game.cars[0].vy));
    }
  }
  const car = game.cars[0];
  const wallEv = events.find((e) => e.type === 'wall-hit' && e.by === 0);
  assert.ok(wallEv, '持续右转应撞上护栏');
  assert.ok(wallEv.power > 0 && Number.isFinite(wallEv.x) && Number.isFinite(wallEv.y));
  assert.ok(worstLat <= R.roadHalf - R.carRadius + 1.5, `车身中心越界：${worstLat.toFixed(1)}`);
  assert.ok(car.wallCount >= 1, '应计入撞墙次数');
  assert.ok(minSpeedAfterHit < 330, '撞墙后应掉速');
  assert.ok(finiteCar(car), '撞墙后状态仍应有限');
  // 反打方向 + 油门：几秒内应重新提速并沿赛道前进，不卡死
  const uBefore = car.u;
  advance(game, 150, { throttle: 1, steer: -1 });
  assert.ok(onTrack(track, car), '反打后应回到路面内');
  assert.ok(Math.hypot(car.vx, car.vy) > 50, `撞墙后不应卡死，速度 ${Math.hypot(car.vx, car.vy).toFixed(0)}`);
  advance(game, 120, { throttle: 1, steer: 0 });
  assert.ok(car.u > uBefore + 50, '恢复后应继续沿赛道前进');
});

test('随机输入 10 秒：两车始终留在路面内、状态有限、快照可序列化', () => {
  const track = buildTrack();
  const game = makeGame();
  let seed = 20241225;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 600; i += 1) {
    if (game.result()) break;
    for (const slot of [0, 1]) {
      if (i % 4 === 0) {
        game.input(slot, {
          type: 'input',
          throttle: rnd() < 0.8 ? 1 : 0,
          brake: rnd() < 0.12 ? 1 : 0,
          steer: Math.round((rnd() * 2 - 1) * 100) / 100,
          drift: rnd() < 0.4,
        });
      }
    }
    game.tick(DT);
    for (const ev of game.events()) {
      assert.equal(typeof ev.type, 'string');
      assert.ok(JSON.stringify(ev).length < 500);
    }
    for (const car of game.cars) {
      assert.ok(finiteCar(car), `第 ${i} 帧出现非法数值`);
      const proj = track.project(car.x, car.y);
      assert.ok(Math.abs(proj.lat) <= R.roadHalf - R.carRadius + 2, `第 ${i} 帧穿出护栏 lat=${proj.lat.toFixed(1)}`);
      assert.ok(Math.hypot(car.vx, car.vy) <= R.maxSpeed * R.boostMult * 1.15, '速度异常');
    }
    JSON.stringify(game.snapshot());
  }
});

test('撞车：追尾会互相弹开、掉速、产生 car-hit 事件，不会重叠卡死', () => {
  const track = buildTrack();
  const L = track.len;
  const game = makeGame();
  const s0 = 0.03 * L;
  placeCar(game, 0, { s: s0, lateral: 0, speed: 335, u: s0 + 200 });
  placeCar(game, 1, { s: s0 + 85, lateral: 0, speed: 70, u: s0 + 285 });
  // 修正 u：两车都在起跑线后较远处，u 与 s 对齐（用于避免误触发圈数）
  game.cars[0].u = s0 - 100;
  game.cars[1].u = s0 - 15;
  for (const c of game.cars) {
    c.laps = 0;
    c.nextGateIdx = Math.max(0, Math.floor(c.u / (L / 8)) + 1);
    c.prevS = c.s;
  }
  const events = [];
  let minGap = 1e9;
  let hitPower = 0;
  let overlapFrames = 0;
  for (let i = 0; i < 40; i += 1) {
    send(game, 0, { throttle: 1, steer: 0 });
    send(game, 1, { throttle: 0, steer: 0 });
    game.tick(DT);
    for (const ev of game.events()) {
      events.push(ev);
      if (ev.type === 'car-hit') hitPower = Math.max(hitPower, ev.power || 0);
    }
    const a = game.cars[0];
    const b = game.cars[1];
    const gap = Math.hypot(a.x - b.x, a.y - b.y);
    if (gap < R.collisionRadius * 2 - 2) overlapFrames += 1;
    if (gap < minGap) minGap = gap;
  }
  assert.ok(events.some((e) => e.type === 'car-hit'), '追尾应产生 car-hit 事件');
  assert.ok(hitPower > 45, `撞击力度应记录，实际 ${hitPower}`);
  assert.ok(overlapFrames <= 1, `两车不应持续重叠（${overlapFrames} 帧）`);
  const hitEv = events.find((e) => e.type === 'car-hit');
  assert.ok(Number.isFinite(hitEv.x) && Number.isFinite(hitEv.y));
  assert.equal(hitEv.a, 0);
  assert.equal(hitEv.b, 1);
  assert.ok(game.cars[0].carHitCount >= 1 && game.cars[1].carHitCount >= 1);
  const a = game.cars[0];
  assert.ok(Math.hypot(a.vx, a.vy) < 335, '追尾后后车应掉速');
  assert.ok(onTrack(track, a) && onTrack(track, game.cars[1]), '碰撞后两车都仍在路面内');
  assert.ok(finiteCar(a) && finiteCar(game.cars[1]));
});

/* ============================ 6. 圈数 / 冲线 / 100 秒 ============================ */
test('圈数：正向冲过起跑线/圈线才 +1；倒车不会涨圈', () => {
  const track = buildTrack();
  const L = track.len;
  // 从起跑线前 20px 出发 → 第一圈线在 u = L
  const game = makeGame();
  placeCar(game, 0, { s: L - 20, lateral: 0, speed: 300, u: L - 20, lapStartMs: -5000 });
  const events = [];
  advance(game, 20, { throttle: 1 }, null, events);
  const car = game.cars[0];
  assert.equal(car.laps, 1, '正向越过圈线应完成第 1 圈');
  const lapEv = events.find((e) => e.type === 'lap' && e.by === 0);
  assert.ok(lapEv, '应发出 lap 事件');
  assert.equal(lapEv.lap, 1);
  assert.ok(lapEv.lapMs >= 5000, `首圈用时约 5s+，实际 ${lapEv.lapMs}`);
  assert.ok(car.bestLapMs > 0 && car.lapTimes.length === 1);
  assert.ok(game.result() === null, '只跑 1 圈不应结束');

  // 倒车过圈线：不应记圈，u 应回退
  const g2 = makeGame();
  placeCar(g2, 0, { s: L - 12, lateral: 0, speed: 0, u: L - 12, heading: track.sampleAt(L - 12).angle + Math.PI });
  // 车头朝反方向，踩油门往回开（越过起跑线往回）
  const u0 = g2.cars[0].u;
  assert.equal(g2.cars[0].nextGateIdx, 8, '白盒摆位：起跑线前 12px 应已通过 8 个检查点');
  advance(g2, 40, { throttle: 1 });
  assert.ok(g2.cars[0].u < u0 - 10, '倒车时 u 应减少');
  assert.equal(g2.cars[0].laps, 0, '倒车过线不应记圈');
  assert.equal(g2.cars[0].nextGateIdx, 8, '倒车不应推进检查点');
});

test('冲线：最后一圈越过终点线即结束、先到者胜、结算格式标准、result 稳定且只发一次 finish', () => {
  const track = buildTrack();
  const L = track.len;
  const game = makeGame();
  // P1 最后一圈只差 30px；P2 还在起点附近
  placeCar(game, 0, {
    s: L - 30,
    lateral: 0,
    speed: 320,
    u: 3 * L - 30,
    lapStartMs: -17000,
  });
  const events = [];
  let finishCount = 0;
  for (let i = 0; i < 20 && !game.result(); i += 1) {
    send(game, 0, { throttle: 1 });
    game.tick(DT);
    for (const ev of game.events()) {
      events.push(ev);
      if (ev.type === 'finish') finishCount += 1;
    }
  }
  const res = game.result();
  assert.ok(res, '冲线后 result() 应返回结果');
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'finished');
  assert.equal(finishCount, 1, 'finish 事件只应发一次');
  assert.ok(events.some((e) => e.type === 'finish' && e.winner === 0 && e.timedOut === false));
  assert.ok(events.some((e) => e.type === 'lap' && e.by === 0 && e.lap === 3), '应发出第 3 圈 lap 事件');
  assert.equal(game.cars[0].laps, 3);
  assert.equal(game.cars[0].finished, true);
  assert.equal(game.state.phase, 'finished');
  assert.equal(game.state.timedOut, false);

  // 结算格式
  const { stats } = res;
  assert.equal(typeof stats, 'object');
  assert.equal(stats.summary, '3 : 0');
  assert.ok(Array.isArray(stats.rows) && stats.rows.length >= 4);
  const labels = stats.rows.map((r) => r.label);
  for (const need of ['完成圈数', '最快圈速', '漂移次数']) assert.ok(labels.includes(need), `结算缺少「${need}」`);
  for (const row of stats.rows) {
    assert.equal(typeof row.label, 'string');
    assert.ok('p1' in row && 'p2' in row);
    assert.notEqual(row.p1, undefined);
    assert.notEqual(row.p2, undefined);
    assert.ok(String(row.p1).length <= 16 && String(row.p2).length <= 16);
  }
  const lapsRow = stats.rows.find((r) => r.label === '完成圈数');
  assert.equal(lapsRow.p1, '3');
  assert.equal(lapsRow.p2, '0');
  assert.equal(stats.timedOut, false);
  assert.deepEqual(stats.laps, [3, 0]);
  assert.ok(stats.bestLaps[0] >= 17000 && stats.bestLaps[0] < 18500, `最快圈速 ${stats.bestLaps[0]} 应约 17s`);
  assert.equal(stats.finishMs[0] > 0, true);
  assert.equal(stats.finishMs[1], null);

  // 快照反映结束状态
  const snap = game.snapshot();
  assert.equal(snap.phase, 'finished');
  assert.equal(snap.left > 0, true);
  assert.equal(snap.players[0].finished, 1);
  assert.equal(snap.players[0].lap, 3);
  assert.equal(snap.players[0].prog, 1);

  // 结果确定后：tick / input 不再改变任何状态；result() 幂等；副本相等
  const elapsed = game.state.elapsedMs;
  const snapBefore = JSON.stringify(snap);
  game.input(0, { type: 'input', throttle: 1, steer: -1, drift: true });
  game.input(1, { type: 'input', throttle: 1 });
  game.tick(DT);
  game.tick(100);
  assert.equal(game.state.elapsedMs, elapsed, '结束后不应继续计时');
  assert.equal(JSON.stringify(game.snapshot()), snapBefore, '结束后快照应保持不变');
  assert.deepEqual(game.result(), res, 'result() 应稳定返回同一结果');
  assert.equal(game.result(), res, 'result() 返回同一对象（结果只确定一次）');
  assert.deepEqual(game.events(), [], '结束后不应再产生遗留事件');
  // 进行中时 result() 必须为 null（另开一局验证）
  const fresh = makeGame();
  game.tick(DT);
  assert.equal(fresh.result(), null);
  advance(fresh, 100, { throttle: 1 });
  assert.equal(fresh.result(), null, '100 帧内不应结束');
});

test('双车同一帧冲线：越过终点线更多者胜，且两车都记为完成 3 圈', () => {
  const L = buildTrack().len;
  const game = makeGame();
  // 两车都只差 1~2px 过线，且都在第一个 5.56ms 子步内越线：P2 更快，越线后 u 更大
  placeCar(game, 0, { s: L - 1.5, lateral: -40, speed: 300, u: 3 * L - 1.5, lapStartMs: -17000 });
  placeCar(game, 1, { s: L - 1.4, lateral: 40, speed: 360, u: 3 * L - 1.4, lapStartMs: -17000 });
  send(game, 0, { throttle: 1 });
  send(game, 1, { throttle: 1 });
  game.tick(DT); // 一个 16.7ms 的 tick 内两车都会过线
  const res = game.result();
  assert.ok(res, '同一 tick 双车冲线应立即结束');
  assert.equal(res.reason, 'finished');
  const stats = res.stats;
  assert.deepEqual(stats.laps, [3, 3], '同一子步冲线的两车都算完成 3 圈');
  assert.ok(res.winner === 0 || res.winner === 1);
  // 更快的 P2 在同一子步里跨过终点线更多（u 更大）→ 应判 P2 胜
  assert.equal(res.winner, 1, '同一子步双车冲线时应比较过线后的 u');
  assert.equal(stats.summary, '3 : 3');
});

test('100 秒到点：双方都在起点不动 → 平局（winner: null），reason 仍为 finished', () => {
  const game = makeGame();
  let finishEvents = 0;
  // 用 100ms 的 tick 快进（内部按 8ms 子步），共 1000 次 = 100 秒
  for (let i = 0; i < 1000; i += 1) {
    assert.equal(game.result(), null, `第 ${i} 次 tick（${(i * 0.1).toFixed(1)}s）前不应结束`);
    game.tick(100);
    for (const ev of game.events()) if (ev.type === 'finish') finishEvents += 1;
    if (game.result()) break;
  }
  const res = game.result();
  assert.ok(res, '100 秒应产生结果');
  assert.equal(res.winner, null, '双方均未完成且进度相同 → 平局');
  assert.equal(res.reason, 'finished');
  assert.equal(res.stats.timedOut, true);
  assert.equal(res.stats.summary, '0 : 0');
  assert.equal(res.stats.laps[0], 0);
  assert.equal(res.stats.laps[1], 0);
  assert.equal(res.stats.rows.find((r) => r.label === '完成圈数').p1, '0');
  assert.equal(finishEvents, 1);
  assert.equal(game.state.timedOut, true);
  assert.ok(game.state.elapsedMs >= R.raceMs - 1e-6 && game.state.elapsedMs < R.raceMs + 100, '应接近 100 秒整结束');
  assert.equal(game.snapshot().phase, 'finished');
  assert.equal(game.snapshot().left, 0);
  assert.equal(game.cars[0].finished, false);
  // 时间到之前不应有结果：另开一局只跑 99.9 秒
  const g2 = makeGame();
  for (let i = 0; i < 999; i += 1) g2.tick(100);
  assert.ok(g2.state.elapsedMs < R.raceMs);
  assert.equal(g2.result(), null, '99.9s 时不应结束');
});

test('100 秒到点：都未冲线时按完成圈数/赛道进度判胜；进度领先者胜', () => {
  const track = buildTrack();
  const L = track.len;
  // 情形 1：P1 停在 0.75 圈处，P2 在起点 → P1 进度领先
  const g1 = makeGame();
  placeCar(g1, 0, { s: 0.75 * L, lateral: 0, speed: 0, u: 0.75 * L });
  const events = [];
  for (let i = 0; i < 1010 && !g1.result(); i += 1) {
    g1.tick(100);
    for (const ev of g1.events()) events.push(ev);
  }
  const r1 = g1.result();
  assert.ok(r1);
  assert.equal(r1.winner, 0, '完成圈数相同（0）时进度领先的 P1 应胜');
  assert.equal(r1.stats.timedOut, true);
  assert.equal(r1.reason, 'finished');
  assert.equal(r1.stats.summary, '0 : 0');
  assert.deepEqual(r1.stats.laps, [0, 0]);
  assert.ok(r1.stats.progress[0] > r1.stats.progress[1]);
  // progress 是整场 3 圈的比例：0.75 圈 ≈ 0.25
  assert.ok(r1.stats.progress[0] > 0.2 && r1.stats.progress[0] < 0.3, `进度 ${r1.stats.progress[0]} 应约 0.25`);
  assert.ok(r1.stats.progress[1] < 0.01);
  assert.ok(events.some((e) => e.type === 'finish' && e.timedOut === true && e.winner === 0));
  // 最后 10 秒提示：final10 + 9..1 tick 各一次
  assert.equal(events.filter((e) => e.type === 'final10').length, 1);
  const ticks = events.filter((e) => e.type === 'tick').map((e) => e.left);
  assert.deepEqual(ticks, [9, 8, 7, 6, 5, 4, 3, 2, 1], '最后十秒应每秒一个 tick 事件');
  assert.ok(track.len > 0);

  // 情形 2：P1 已完成 1 圈、P2 0 圈同处 0.9 圈进度 → 圈数多者 P1 胜
  const g2 = makeGame();
  placeCar(g2, 0, { s: 0.2 * L, lateral: 0, speed: 0, u: 1.2 * L });
  placeCar(g2, 1, { s: 0.9 * L, lateral: 0, speed: 0, u: 0.9 * L });
  for (let i = 0; i < 1010 && !g2.result(); i += 1) g2.tick(100);
  const r2 = g2.result();
  assert.ok(r2);
  assert.equal(r2.stats.timedOut, true);
  assert.equal(r2.winner, 0, '完成圈数多者优先');
  assert.equal(r2.stats.summary, '1 : 0');
  assert.equal(r2.stats.rows.find((r) => r.label === '完成圈数').p1, '1');

  // 情形 3：P2 进度略领先 → P2 胜
  const g3 = makeGame();
  placeCar(g3, 0, { s: 0.3 * L, lateral: 0, speed: 0, u: 0.3 * L });
  placeCar(g3, 1, { s: 0.31 * L, lateral: 0, speed: 0, u: 0.31 * L });
  for (let i = 0; i < 1010 && !g3.result(); i += 1) g3.tick(100);
  assert.equal(g3.result().winner, 1, '进度更高的 P2 应胜');
});

/* ============================ 7. 整局自动驾驶 ============================ */
test('整局（双人自动油门 + 漂移）：真实输入跑完 3 圈，含加速带/漂移/氮气；先冲线者胜', () => {
  const { runRace } = makeRunner();
  const t0 = Date.now();
  const { game, events, result } = runRace({ useDrift: true, p1: true, p2: true });
  assert.ok(result, '自动驾驶应在 100 秒内完成 3 圈');
  assert.ok(result.reason === 'finished');
  assert.equal(game.state.timedOut, false);
  assert.ok(result.winner === 0 || result.winner === 1);
  const winner = result.winner;
  const loser = 1 - winner;
  assert.equal(game.cars[winner].finished, true);
  assert.equal(game.cars[winner].laps, 3);
  assert.equal(game.cars[loser].finished, false, '先冲线即结束，后车不再继续跑');
  assert.equal(result.stats.summary, `${game.cars[0].laps} : ${game.cars[1].laps}`);
  const winnerRow = result.stats.rows.find((r) => r.label === '完成圈数');
  assert.equal(winnerRow.p1, String(game.cars[0].laps));
  assert.equal(winnerRow.p2, String(game.cars[1].laps));
  assert.equal(result.stats.laps[winner], 3);
  assert.ok(result.stats.bestLaps[winner] > 8000 && result.stats.bestLaps[winner] < 30000);
  // 整局时长落在设计区间：约 60-100 秒（自动驾驶偏快，因此下限放宽到 40s）
  const dur = game.state.elapsedMs;
  assert.ok(dur > 40000 && dur <= R.raceMs, `整局时长 ${(dur / 1000).toFixed(1)}s 应落在 40-100s（3 圈）`);
  assert.ok(game.state.elapsedMs < R.raceMs, '应在时间到之前冲线');
  // 事件链路：go → drift / pad / nitro / lap ... → finish
  assert.equal(events.filter((e) => e.type === 'go').length, 1);
  assert.ok(events.some((e) => e.type === 'lap' && e.lap === 1), '应有第 1 圈 lap 事件');
  assert.ok(events.some((e) => e.type === 'lap' && e.lap === 2), '应有第 2 圈 lap 事件');
  assert.ok(events.some((e) => e.type === 'lap' && e.lap === 3), '应有第 3 圈 lap 事件');
  assert.ok(events.some((e) => e.type === 'pad'), '自动驾驶应压到加速带');
  assert.ok(events.some((e) => e.type === 'drift' && e.on === true), '自动驾驶应使用漂移');
  assert.ok(events.some((e) => e.type === 'nitro'), '漂移松手应触发氮气');
  assert.equal(events.filter((e) => e.type === 'finish').length, 1, 'finish 事件只发一次');
  assert.equal(events.filter((e) => e.type === 'finish')[0].winner, winner);
  // 结算数据完整
  assert.equal(result.stats.rows.length, 8);
  for (const row of result.stats.rows) {
    assert.ok(String(row.p1).length > 0 && String(row.p2).length > 0);
  }
  const drifts = result.stats.rows.find((r) => r.label === '漂移次数');
  assert.ok(Number(drifts.p1) + Number(drifts.p2) > 0, '应有漂移统计');
  // 数据一致
  assert.equal(result.stats.laps[0], game.cars[0].laps);
  assert.equal(result.stats.laps[1], game.cars[1].laps);
  assert.ok(result.stats.durationMs <= R.raceMs);
  assert.ok(Date.now() - t0 < 20000, '测试本身不应太慢');
});

test('整局（不漂移、只踩油门 + 转向）：同样能跑完 3 圈；只跑 P2 时 P2 独自冲线', () => {
  const { runRace } = makeRunner();
  const r1 = runRace({ useDrift: false, p1: true, p2: true });
  assert.ok(r1.result, '不漂移也应能跑完');
  assert.equal(r1.result.winner === 0 || r1.result.winner === 1, true);
  assert.equal(r1.result.stats.laps[r1.result.winner], 3);
  assert.ok(r1.result.stats.drifts.every((v) => v === 0), '不按漂移键不应有漂移次数');
  assert.ok(r1.events.every((e) => e.type !== 'nitro'), '不漂移不应触发氮气');
  // 另一局：只有 P2 自动驾驶（P1 不动）
  const r2 = runRace({ useDrift: true, p1: false, p2: true });
  assert.ok(r2.result, 'P2 独自也应跑完');
  assert.equal(r2.result.winner, 1);
  assert.equal(r2.result.stats.summary, '0 : 3');
  assert.equal(r2.game.cars[0].finished, false);
  assert.equal(r2.game.cars[1].laps, 3);
});

test('确定性：相同输入序列两次运行得到完全一致的结果与快照（不依赖 wall clock / 随机数）', () => {
  const play = () => {
    const game = makeGame();
    const events = [];
    // 一段包含油门/转向/漂移/刹车的脚本化输入
    for (let i = 0; i < 420; i += 1) {
      for (const slot of [0, 1]) {
        const steer = Math.sin(i * 0.05 + slot * 1.3) * 0.8;
        send(game, slot, {
          throttle: i % 90 < 70 ? 1 : 0,
          brake: i % 90 >= 70 && i % 90 < 78 ? 1 : 0,
          steer,
          drift: i % 120 > 45 && i % 120 < 90,
        });
      }
      game.tick(DT);
      for (const ev of game.events()) events.push(ev);
      if (game.result()) break;
    }
    return { snap: game.snapshot(), result: game.result(), events, elapsed: game.state.elapsedMs };
  };
  const a = play();
  const b = play();
  assert.deepEqual(a.snap, b.snap);
  assert.deepEqual(a.result, b.result);
  assert.deepEqual(a.events, b.events);
  assert.equal(a.elapsed, b.elapsed);
});

test('输入超时保护：超过 1.2s 没有有效输入时自动收油回正，不会无人驾驶一路狂飙', () => {
  const game = makeGame();
  suppressPads(game);
  const car = game.cars[0];
  // 先持续给 0.8s 全油门
  advance(game, 48, { throttle: 1 });
  const v1 = Math.hypot(car.vx, car.vy);
  assert.ok(v1 > 150);
  // 不再发任何输入（2s）：1.2s 后控制归零，车靠滑行减速
  advance(game, 120);
  const v2 = Math.hypot(car.vx, car.vy);
  assert.ok(v2 < v1 * 0.75, `失联后应明显减速：${v1.toFixed(0)} → ${v2.toFixed(0)}`);
  assert.ok(car.steer === 0 || Math.abs(car.steer) < 0.1, '转向应回正');
  // 恢复输入后能重新加速
  advance(game, 40, { throttle: 1 });
  assert.ok(Math.hypot(car.vx, car.vy) > v2, '恢复输入应能重新加速');
});

// ============================================================================
// 8. Season 2：三赛道 / 选道选车 / 车型 / 连击氮气档 / 机关 / 新结算
// ============================================================================
const sel = (game, slot, patch = {}) => game.input(slot, { type: 'select', ...patch });

// 选道 → 双方锁定 → 开赛（events 清空后返回）
function enterTrack(trackIdx, { cars = [0, 0], rng = () => 0.5 } = {}) {
  const game = createNeonDrift({ rng, players: [{ slot: 0, name: '甲' }, { slot: 1, name: '乙' }], startAt: 0, now: () => 0 });
  sel(game, 0, { track: trackIdx, car: cars[0] });
  sel(game, 1, { track: trackIdx, car: cars[1] });
  sel(game, 0, { lock: true });
  sel(game, 1, { lock: true });
  game.events();
  return game;
}

// 通用纯追踪自动驾驶（用于验证新赛道可真实跑完；只走公开 input）
function makeTrackBot(track) {
  const L = track.len;
  const BINS = 240;
  const radii = new Float64Array(BINS);
  for (let i = 0; i < BINS; i += 1) {
    const f = i / BINS;
    const a = track.sampleAt((f - 0.004) * L);
    const b = track.sampleAt(f * L);
    const c = track.sampleAt((f + 0.004) * L);
    const ang = Math.abs(norm(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x)));
    radii[i] = ang > 1e-6 ? (0.008 * L) / ang : 1e9;
  }
  const radiusAt = (s) => radii[Math.floor((((s / L) % 1) + 1) % 1 * BINS) % BINS];
  const minAhead = (s, dist, count = 8) => {
    let m = 1e9;
    for (let j = 0; j <= count; j += 1) {
      const r = radiusAt(s + (dist * j) / count);
      if (r < m) m = r;
    }
    return m;
  };
  const corner = (radius, drift) => {
    if (radius > 1400) return R.maxSpeed;
    const mult = drift ? H.driftTurnMult : 1;
    let lo = 0;
    let hi = R.maxSpeed;
    for (let i = 0; i < 18; i += 1) {
      const v = (lo + hi) / 2;
      const yaw = H.turnRate * (1 - H.turnHighDamp * Math.min(1, v / R.maxSpeed)) * mult;
      if (v / radius <= yaw * 0.92) lo = v;
      else hi = v;
    }
    return lo;
  };
  return (car, st) => {
    const speed = Math.hypot(car.vx, car.vy);
    const look = 100 + speed * 0.36;
    const tgt = track.sampleAt(car.s + look);
    const ttx = tgt.x + tgt.nx * st.lane;
    const tty = tgt.y + tgt.ny * st.lane;
    const steer = Math.max(-1, Math.min(1, norm(Math.atan2(tty - car.y, ttx - car.x) - car.a) * 2.5));
    const nearR = minAhead(car.s + 30, 180 + speed * 0.35, 8);
    let drift = false;
    if (st.hold) {
      if (Math.abs(steer) < 0.2) st.hold = false;
      drift = st.hold;
    } else if (Math.abs(steer) > 0.42 && speed > H.driftMinSpeed * 1.25 && nearR < 560) {
      st.hold = true;
      drift = true;
    }
    const ahead = 120 + speed * 0.55;
    let target = car.boostMs > 0 ? R.maxSpeed * R.boostMult : R.maxSpeed;
    for (let j = 0; j <= 16; j += 1) {
      const radius = radiusAt(car.s + (ahead * j) / 16);
      if (radius > 1400) continue;
      const lim = corner(radius, drift);
      if (lim < target) target = lim;
    }
    return { type: 'input', throttle: speed > target * 1.02 ? 0 : 1, brake: speed > target * 1.02 ? 1 : 0, steer, drift };
  };
}

test('Season 2 赛道：三条赛道都闭合、够长、无自交、弯道/加速带/机关/发车都在路面内', () => {
  assert.equal(TRACK_DEFS.length, 3);
  assert.deepEqual(TRACK_DEFS.map((d) => d.id), ['harbor', 'rain', 'tunnel']);
  assert.equal(buildTrack().id, 'harbor', 'buildTrack() 默认仍是旧港环线');
  assert.equal(TRACK_CONTROL.length, TRACK_DEFS[0].control.length);
  for (const def of TRACK_DEFS) {
    const track = buildTrack(def.id);
    const L = track.len;
    assert.equal(track.id, def.id);
    assert.equal(track.half, def.half);
    assert.ok(L > 5000 && L < 7200, `${def.id} 赛道长度 ${Math.round(L)} 应在 5000-7200`);
    assert.ok(track.pads.length >= 3, `${def.id} 至少 3 个加速带`);
    assert.ok(track.render.pts.length >= 120);
    assert.ok(track.phys.pts.length >= 300);
    // 中心线在世界内且留出路面 + 边距
    for (const [x, y] of track.phys.pts) {
      assert.ok(x > def.half + 40 && x < R.worldW - def.half - 40, `${def.id} x=${x.toFixed(0)} 越界`);
      assert.ok(y > def.half + 40 && y < R.worldH - def.half - 40, `${def.id} y=${y.toFixed(0)} 越界`);
    }
    // 非相邻路段间距（不会从一条道穿到另一条道）
    const pts = track.phys.pts;
    const n = pts.length;
    let minSep = 1e9;
    for (let i = 0; i < n; i += 2) {
      for (let j = i + 60; j < n; j += 2) {
        if (j - i > n - 60) continue;
        const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
        if (d < minSep) minSep = d;
      }
    }
    assert.ok(minSep > def.half * 2 + 100, `${def.id} 非相邻最小间距 ${minSep.toFixed(0)} 过小`);
    // 最小曲率半径
    let minR = 1e9;
    for (let i = 0; i < n; i += 2) {
      const a = pts[(i - 3 + n) % n];
      const b = pts[i];
      const c = pts[(i + 3) % n];
      const abx = b[0] - a[0];
      const aby = b[1] - a[1];
      const bcx = c[0] - b[0];
      const bcy = c[1] - b[1];
      const acx = c[0] - a[0];
      const acy = c[1] - a[1];
      const area = Math.abs(abx * acy - aby * acx) / 2;
      const A = Math.hypot(abx, aby);
      const B = Math.hypot(bcx, bcy);
      const Cc = Math.hypot(acx, acy);
      const rad = area < 1e-6 ? 1e9 : (A * B * Cc) / (4 * area);
      if (rad < minR) minR = rad;
    }
    assert.ok(minR > def.half + 80, `${def.id} 最小半径 ${minR.toFixed(0)} 过小`);
    // 发车：同一起点线、并排、不重叠、在路面内
    assert.ok(Math.abs(track.grids[0].s - (L - R.startBack)) < 1e-6);
    assert.ok(Math.abs(track.grids[1].s - track.grids[0].s) < 1e-6);
    const gap = Math.hypot(track.grids[0].x - track.grids[1].x, track.grids[0].y - track.grids[1].y);
    assert.ok(gap > R.collisionRadius * 2 + 20);
    for (const g of track.grids) assert.ok(Math.abs(track.project(g.x, g.y).lat) <= def.half - R.carRadius);
    // 加速带在路面内
    for (const pad of track.pads) {
      const proj = track.project(pad.x, pad.y);
      assert.ok(Math.abs(proj.lat) <= def.half - 30, `${def.id} 加速带 ${pad.index} 太靠边`);
    }
    // 机关在路面内；移动路障全程不越界
    for (const h of track.hazards) {
      if (h.type === 'barrier') {
        assert.ok(Math.abs(h.lat) + h.amp + h.r + 4 <= def.half, `${def.id} 路障横向越界`);
        for (let tms = 0; tms <= 4000; tms += 250) {
          const p = track.hazardPos(h, tms);
          const proj = track.project(p.x, p.y);
          assert.ok(Math.abs(proj.lat) + h.r <= def.half + 1, `${def.id} 路障 ${h.index} 越界`);
        }
      } else {
        const proj = track.project(h.x, h.y);
        assert.ok(Math.abs(proj.lat) + h.r <= def.half, `${def.id} ${h.type} ${h.index} 太靠边`);
      }
    }
    // 主题配色存在
    assert.ok(typeof def.theme.glow === 'string' && def.theme.road && def.theme.sky);
  }
  // 三条赛道长度/宽度/形状不同
  const hs = TRACK_DEFS.map((d) => d.half);
  assert.equal(new Set(hs).size, 3, '三条赛道宽度应不同');
  assert.equal(new Set(TRACK_DEFS.map((d) => d.control.length)).size >= 1, true);
  // 高架雨夜 / 星港隧道 机关种类（至少 2 种）
  const rain = buildTrack('rain');
  const tunnel = buildTrack('tunnel');
  assert.ok(new Set(rain.hazards.map((h) => h.type)).size >= 3, '高架雨夜应有油渍/跳台/路障');
  assert.ok(new Set(tunnel.hazards.map((h) => h.type)).size >= 3, '星港隧道应有油渍/跳台/路障');
  assert.equal(buildTrack(0).hazards.length, 0, '旧港环线保持无机关（旧测试/旧手感不变）');
  assert.equal(buildTrack(0).pads.length, 4);
});

test('选道与选车：首次 select 进入 4s 选道（时钟暂停、赛车原地）；双方锁定开赛；旧客户端不发 select 仍立刻起跑', () => {
  const g = createNeonDrift({ rng: () => 0.5, players: [], startAt: 0, now: () => 0 });
  g.tick(DT);
  assert.ok(g.events().some((e) => e.type === 'go'));
  assert.equal(g.snapshot().grid.open, 0);
  // 首次 select 进入选道
  sel(g, 0, { track: 1, car: 1 });
  let snap = g.snapshot();
  assert.equal(snap.grid.open, 1);
  assert.equal(snap.grid.left, 4000, '4 秒选道');
  assert.equal(snap.grid.track, 1, '预览赛道跟随最新选择');
  assert.deepEqual(snap.grid.picks, [1, -1]);
  assert.deepEqual(snap.grid.carPicks, [1, -1]);
  assert.equal(g.state.elapsedMs, 0, '进入选道时比赛时钟归零并暂停');
  const openEvs = g.events();
  assert.ok(openEvs.some((e) => e.type === 'grid-open'));
  assert.ok(openEvs.some((e) => e.type === 'grid-pick' && e.slot === 0 && e.track === 1));
  // 选道期间赛车不动、比赛时钟不走、倒计时在走
  const x0 = g.cars[0].x;
  for (let i = 0; i < 60; i += 1) g.tick(DT);
  assert.equal(g.state.elapsedMs, 0);
  assert.equal(g.cars[0].x, x0);
  snap = g.snapshot();
  assert.ok(snap.grid.left > 2800 && snap.grid.left < 3100, `选道倒计时 ${snap.grid.left}`);
  assert.equal(snap.elapsed, 0);
  assert.equal(snap.left, R.raceMs);
  // 双方选同一赛道；一方锁定不开赛
  sel(g, 1, { track: 1, car: 2 });
  sel(g, 0, { lock: true });
  snap = g.snapshot();
  assert.equal(snap.grid.open, 1, '只有一方锁定不开赛');
  assert.deepEqual(snap.grid.locked, [1, 0]);
  // 另一方锁定 → 开赛
  sel(g, 1, { lock: true });
  const closeEvs = g.events();
  const close = closeEvs.find((e) => e.type === 'grid-close');
  assert.ok(close, '双方锁定应开赛');
  assert.equal(close.track, 1);
  assert.equal(close.by, 'both');
  assert.equal(close.reason, 'locked');
  assert.deepEqual(close.cars, [1, 2]);
  snap = g.snapshot();
  assert.equal(snap.grid.open, 0);
  assert.equal(snap.track.id, 'rain');
  assert.equal(snap.players[0].car, 1);
  assert.equal(snap.players[1].car, 2);
  // 开赛后计时恢复、可驾驶
  send(g, 0, { throttle: 1 });
  for (let i = 0; i < 30; i += 1) {
    send(g, 0, { throttle: 1 });
    g.tick(DT);
  }
  assert.ok(g.state.elapsedMs > 300, '开赛后比赛时钟恢复');
  assert.ok(Math.hypot(g.cars[0].vx, g.cars[0].vy) > 60, '开赛后可以驾驶');

  // 旧路径：不发 select 的新局 → 立刻起跑，默认旧港环线 + 疾风车
  const gOld = createNeonDrift({ rng: () => 0.5 });
  gOld.tick(DT);
  assert.equal(gOld.snapshot().grid.open, 0);
  assert.equal(gOld.state.trackId, 0);
  assert.deepEqual(gOld.cars.map((c) => c.type), [0, 0]);
  send(gOld, 0, { throttle: 1 });
  for (let i = 0; i < 30; i += 1) gOld.tick(DT);
  assert.ok(Math.hypot(gOld.cars[0].vx, gOld.cars[0].vy) > 60);
});

test('选道裁决：4s 超时自动开赛；一人选直接采用；分歧 rng 二选一；都没选随机；窗口外 select 被忽略', () => {
  // 一人选择 → 超时后采用其选择
  const g1 = createNeonDrift({ rng: () => 0.5 });
  sel(g1, 1, { track: 2, car: 0 });
  for (let i = 0; i < 250; i += 1) g1.tick(DT); // 4.17s > 4s
  const close1 = g1.events().find((e) => e.type === 'grid-close');
  assert.ok(close1, '4.17s 时应已超时开赛');
  assert.equal(close1.reason, 'timeout');
  assert.equal(close1.by, 'p1');
  assert.equal(close1.track, 2, '一人选择 → 采用其选择');
  assert.equal(g1.state.trackId, 2);
  assert.ok(g1.state.elapsedMs > 0, '超时开赛后比赛时钟开始走');

  // 分歧 → rng 二选一（rng 0.9 → 选 P2 的 2；rng 0.1 → 选 P1 的 1）
  const mkDisagree = (rngVal) => {
    const g = createNeonDrift({ rng: () => rngVal });
    sel(g, 0, { track: 1, car: 0 });
    sel(g, 1, { track: 2, car: 0 });
    for (let i = 0; i < 250; i += 1) g.tick(DT);
    return g.events().find((e) => e.type === 'grid-close');
  };
  const c2 = mkDisagree(0.9);
  assert.equal(c2.by, 'random');
  assert.equal(c2.track, 2);
  assert.equal(mkDisagree(0.1).track, 1);
  assert.equal(mkDisagree(0.1).track, 1);

  // 都没选赛道（只选车/直接锁定）→ 随机（rng 0.4 → floor(0.4*3)=1）
  const g3 = createNeonDrift({ rng: () => 0.4 });
  sel(g3, 0, { car: 2, lock: true });
  sel(g3, 1, { lock: true });
  const close3 = g3.events().find((e) => e.type === 'grid-close');
  assert.ok(close3);
  assert.equal(close3.by, 'random');
  assert.equal(close3.track, 1, '无赛道选择 → 随机赛道');
  assert.deepEqual(close3.cars, [2, 0]);

  // 选道窗口外（>900ms）的 select 被忽略
  const g4 = createNeonDrift({ rng: () => 0.5 });
  for (let i = 0; i < 70; i += 1) g4.tick(DT); // 1.17s
  sel(g4, 0, { track: 2, car: 2 });
  assert.equal(g4.snapshot().grid.open, 0, '窗口外 select 不应进入选道');
  assert.equal(g4.state.trackId, 0);

  // 坏 select 数据安全忽略
  const g5 = createNeonDrift({ rng: () => 0.5 });
  assert.doesNotThrow(() => {
    sel(g5, 0, { track: 99, car: -5 });
    sel(g5, 0, { track: 'nope', car: 'nope', lock: 'yes' });
    g5.input(2, { type: 'select', track: 1 });
    g5.input(0, { type: 'select', track: null, car: NaN });
    g5.tick(DT);
  });
  assert.equal(g5.snapshot().grid.open, 0);
  assert.equal(g5.state.trackId, 0);
});

test('选道期间驾驶输入会立刻结束选道（防卡死）；之后正常驾驶', () => {
  const g = createNeonDrift({ rng: () => 0.5 });
  sel(g, 0, { track: 2, car: 1 });
  g.events();
  send(g, 0, { throttle: 1 }); // 驾驶输入 → closeGrid('drive-input')
  const close = g.events().find((e) => e.type === 'grid-close');
  assert.ok(close, '驾驶输入应立刻结束选道');
  assert.equal(close.reason, 'drive-input');
  assert.equal(close.track, 2);
  assert.equal(g.snapshot().grid.open, 0);
  for (let i = 0; i < 40; i += 1) {
    send(g, 0, { throttle: 1, steer: 0, drift: false });
    g.tick(DT);
  }
  assert.ok(g.state.elapsedMs > 300);
  assert.ok(Math.hypot(g.cars[0].vx, g.cars[0].vy) > 60, '结束选道后驾驶生效');
  assert.equal(g.cars[0].type, 1);
});

test('车型：夜刃漂移攒氮更快、雷暴起步更快；氮气时长随车型提升', () => {
  const driftCharge = (carIdx) => {
    const g = enterTrack(0, { cars: [carIdx, 0] });
    const track = g.track;
    suppressPads(g);
    placeCar(g, 0, { s: 0.01 * track.len, lateral: -40, speed: 300, u: 0.01 * track.len });
    for (let i = 0; i < 24; i += 1) {
      send(g, 0, { throttle: 1, steer: 1, drift: true });
      g.tick(DT);
    }
    return { charge: g.cars[0].charge, type: g.cars[0].type, drifting: g.cars[0].drifting };
  };
  const v = driftCharge(0);
  const n = driftCharge(1);
  const th = driftCharge(2);
  assert.equal(v.type, 0);
  assert.equal(v.drifting, true);
  assert.ok(n.charge > v.charge * 1.15, `夜刃攒氮应更快：${n.charge.toFixed(3)} vs ${v.charge.toFixed(3)}`);
  assert.ok(th.charge < v.charge, '雷暴攒氮应更慢（作为加速/氮气加成的代价）');

  const speedAfter = (carIdx) => {
    const g = enterTrack(0, { cars: [carIdx, 0] });
    const track = g.track;
    suppressPads(g);
    placeCar(g, 0, { s: 0.01 * track.len, lateral: 0, speed: 0, u: 0.01 * track.len });
    for (let i = 0; i < 40; i += 1) {
      send(g, 0, { throttle: 1, steer: 0, drift: false });
      g.tick(DT);
    }
    return Math.hypot(g.cars[0].vx, g.cars[0].vy);
  };
  const sv = speedAfter(0);
  const st = speedAfter(2);
  const sn = speedAfter(1);
  assert.ok(st > sv + 4, `雷暴起步应更快：${st.toFixed(0)} vs ${sv.toFixed(0)}`);
  assert.ok(sn < sv, '夜刃起步略慢');

  const nitroOf = (carIdx) => {
    const g = enterTrack(0, { cars: [carIdx, 0] });
    const track = g.track;
    suppressPads(g);
    placeCar(g, 0, { s: 0.01 * track.len, lateral: -40, speed: 300, u: 0.01 * track.len });
    const evs = [];
    for (let i = 0; i < 24; i += 1) {
      send(g, 0, { throttle: 1, steer: 1, drift: true });
      g.tick(DT);
      for (const e of g.events()) evs.push(e);
    }
    send(g, 0, { throttle: 1, steer: 0, drift: false });
    g.tick(DT);
    for (const e of g.events()) evs.push(e);
    return evs.find((e) => e.type === 'nitro' && e.by === 0);
  };
  const nv = nitroOf(0);
  const nn = nitroOf(1);
  const nt = nitroOf(2);
  assert.ok(nv && nn && nt, '三车型都应触发 nitro');
  assert.equal(nv.gear, 1);
  assert.ok(nt.ms > nv.ms, `雷暴氮气应更持久：${nt.ms} vs ${nv.ms}`);
  assert.ok(nn.ms > nv.ms, `夜刃氮气应更持久：${nn.ms} vs ${nv.ms}`);
  // 车型表数值自洽
  assert.equal(CAR_TYPES[0].top, 1);
  assert.equal(CAR_TYPES[0].accel, 1);
  assert.ok(CAR_TYPES.length >= 3);
});

test('漂移连击与 3 档氮气：连续 4 次干净漂移 → 连击 4 / Ⅲ档；氮气档位逐级提升、时长更长', () => {
  const g = enterTrack(0, { cars: [0, 0] });
  const track = g.track;
  suppressPads(g);
  const c = g.cars[0];
  const all = [];
  const nitroEvents = [];
  const s0 = 0.01 * track.len;
  for (let round = 0; round < 4; round += 1) {
    placeCar(g, 0, { s: s0, lateral: -40, speed: 300, u: s0 });
    for (let i = 0; i < 24; i += 1) {
      send(g, 0, { throttle: 1, steer: 1, drift: true });
      g.tick(DT);
      for (const e of g.events()) {
        all.push(e);
        if (e.type === 'nitro') nitroEvents.push(e);
      }
    }
    send(g, 0, { throttle: 1, steer: 0, drift: false });
    g.tick(DT);
    for (const e of g.events()) {
      all.push(e);
      if (e.type === 'nitro') nitroEvents.push(e);
    }
  }
  assert.equal(c.driftCount, 4, '4 次漂移');
  assert.equal(c.combo, 4, '连击 4');
  assert.equal(c.maxCombo, 4);
  assert.equal(c.gear, 3, '连击 4 → Ⅲ档');
  assert.equal(c.maxGear, 3);
  assert.equal(c.nitroCount, 4);
  assert.equal(c.nitroGearMax, 3);
  assert.equal(nitroEvents.length, 4);
  assert.deepEqual(nitroEvents.map((e) => e.gear), [1, 2, 2, 3], '氮气档位随连击升级');
  const combos = all.filter((e) => e.type === 'combo').map((e) => e.combo);
  assert.deepEqual(combos, [1, 2, 3, 4]);
  assert.equal(all.filter((e) => e.type === 'gear' && e.gear === 2).length, 1);
  assert.equal(all.filter((e) => e.type === 'gear' && e.gear === 3).length, 1);
  assert.ok(nitroEvents[3].ms > nitroEvents[0].ms * 1.2, `Ⅲ档氮气应比Ⅰ档持久：${nitroEvents[3].ms} vs ${nitroEvents[0].ms}`);
  assert.ok(c.driftScore > 0, '应有漂移分数');
  // 快照反映连击/档位/分数
  const snap = g.snapshot();
  assert.equal(snap.players[0].combo, 4);
  assert.equal(snap.players[0].gear, 3);
  assert.ok(snap.players[0].driftScore > 0);
});

test('断连掉档：撞墙 / 撞车 / 路障清空连击回到Ⅰ档；油渍不断连；擦墙不撞攒氮更快', () => {
  // 撞墙
  {
    const g = makeGame();
    suppressPads(g);
    const track = g.track;
    const c = g.cars[0];
    placeCar(g, 0, { s: 0.02 * track.len, lateral: 0, speed: 330, u: 0.02 * track.len });
    c.combo = 3;
    c.gear = 2;
    c.maxCombo = 3;
    c.maxGear = 2;
    const evs = [];
    for (let i = 0; i < 90; i += 1) {
      send(g, 0, { throttle: 1, steer: 1 });
      g.tick(DT);
      for (const e of g.events()) evs.push(e);
    }
    assert.ok(evs.some((e) => e.type === 'wall-hit'), '应撞墙');
    assert.equal(c.combo, 0, '撞墙断连');
    assert.equal(c.gear, 1, '撞墙掉回Ⅰ档');
    assert.ok(evs.some((e) => e.type === 'combo-break' && e.by === 0 && e.reason === 'wall'));
  }
  // 撞车
  {
    const g = makeGame();
    suppressPads(g);
    const track = g.track;
    const L = track.len;
    const s0 = 0.03 * L;
    placeCar(g, 0, { s: s0, lateral: 0, speed: 335, u: s0 - 100 });
    placeCar(g, 1, { s: s0 + 85, lateral: 0, speed: 70, u: s0 - 15 });
    for (const c of g.cars) {
      c.combo = 2;
      c.gear = 2;
      c.nextGateIdx = Math.max(0, Math.floor(c.u / (L / 8)) + 1);
      c.prevS = c.s;
    }
    let hit = false;
    let broke = false;
    for (let i = 0; i < 40; i += 1) {
      send(g, 0, { throttle: 1 });
      send(g, 1, { throttle: 0 });
      g.tick(DT);
      for (const e of g.events()) {
        if (e.type === 'car-hit') hit = true;
        if (e.type === 'combo-break' && e.reason === 'car') broke = true;
      }
    }
    assert.ok(hit, '应追尾');
    assert.ok(broke, '撞车应断连');
    assert.equal(g.cars[0].combo, 0);
    assert.equal(g.cars[0].gear, 1);
    assert.equal(g.cars[1].combo, 0);
    assert.equal(g.cars[1].gear, 1);
  }
  // 路障（高架雨夜）
  {
    const g = enterTrack(1, { cars: [0, 0] });
    const track = g.track;
    const bar = track.hazards.find((h) => h.type === 'barrier');
    const c = g.cars[0];
    const bp = track.hazardPos(bar, g.state.elapsedMs + 40);
    c.x = bp.x;
    c.y = bp.y;
    c.a = 0;
    c.vx = 0;
    c.vy = 0;
    c.combo = 2;
    c.gear = 2;
    c.maxCombo = 2;
    let hit = false;
    let broke = false;
    for (let i = 0; i < 30; i += 1) {
      send(g, 0, { throttle: 0 });
      g.tick(DT);
      for (const e of g.events()) {
        if (e.type === 'barrier-hit' && e.by === 0) hit = true;
        if (e.type === 'combo-break' && e.by === 0 && e.reason === 'barrier') broke = true;
      }
      if (hit) break;
    }
    assert.ok(hit, '应撞上移动路障');
    assert.ok(broke, '撞路障应断连');
    assert.equal(c.combo, 0);
    assert.equal(c.gear, 1);
  }
  // 油渍不断连
  {
    const g = enterTrack(1, { cars: [0, 0] });
    const track = g.track;
    const oil = track.hazards.find((h) => h.type === 'oil');
    const c = g.cars[0];
    const p = track.offsetPoint(oil.s, oil.lat);
    c.x = p.x;
    c.y = p.y;
    c.a = p.angle;
    c.vx = Math.cos(p.angle) * 200;
    c.vy = Math.sin(p.angle) * 200;
    c.combo = 2;
    c.gear = 2;
    c.maxCombo = 2;
    let oilEv = false;
    let broke = false;
    for (let i = 0; i < 20; i += 1) {
      send(g, 0, { throttle: 0 });
      g.tick(DT);
      for (const e of g.events()) {
        if (e.type === 'oil' && e.by === 0) oilEv = true;
        if (e.type === 'combo-break') broke = true;
      }
    }
    assert.ok(oilEv, '应压到油渍');
    assert.equal(broke, false, '油渍不应直接断连');
    assert.equal(c.combo, 2);
    assert.equal(c.gear, 2);
  }
  // 擦墙不撞攒氮更快：同一漂移起点，紧贴护栏（wallGap<34）vs 路中间
  {
    const drift = (lateral) => {
      const g = enterTrack(0, { cars: [0, 0] });
      const track = g.track;
      suppressPads(g);
      placeCar(g, 0, { s: 0.01 * track.len, lateral, speed: 300, u: 0.01 * track.len });
      for (let i = 0; i < 18; i += 1) {
        send(g, 0, { throttle: 1, steer: 1, drift: true });
        g.tick(DT);
      }
      return { charge: g.cars[0].charge, gap: g.cars[0].wallGap, ride: g.cars[0].wallRideMs };
    };
    const mid = drift(-40);
    const edge = drift(-(R.roadHalf - R.carRadius - 12));
    assert.ok(edge.charge > mid.charge, `贴边漂移应攒氮更多：${edge.charge.toFixed(3)} vs ${mid.charge.toFixed(3)}`);
    assert.ok(edge.ride > 0, '应记录擦墙时间');
  }
});

test('机关：油渍打滑、跳台腾空免撞墙掉速并提速、移动路障往返；快照含 hazards', () => {
  const g = enterTrack(1, { cars: [0, 0] });
  const track = g.track;
  const ramp = track.hazards.find((h) => h.type === 'ramp');
  const oil = track.hazards.find((h) => h.type === 'oil');
  const bar = track.hazards.find((h) => h.type === 'barrier');
  const c = g.cars[0];
  suppressPads(g);

  // 快照含机关静态数据
  const snap = g.snapshot();
  assert.equal(snap.track.id, 'rain');
  assert.equal(snap.track.hazards.length, 4);
  assert.equal(snap.track.hazards.filter((h) => h.t === 'barrier').length, 1);

  // 移动路障随时间横向往返
  const p0 = track.hazardPos(bar, 0);
  const p1 = track.hazardPos(bar, 700);
  assert.ok(Math.hypot(p1.x - p0.x, p1.y - p0.y) > 10, '路障应随时间移动');
  const pBack = track.hazardPos(bar, (Math.PI * 2 / bar.osc) * 1000);
  assert.ok(Math.hypot(pBack.x - p0.x, pBack.y - p0.y) < 2, '路障运动应周期闭合');

  // 跳台：腾空 + 提速
  placeCar(g, 0, { s: ramp.s - 80, lateral: ramp.lat, speed: 300 });
  let evs = [];
  for (let i = 0; i < 40; i += 1) {
    send(g, 0, { throttle: 1, steer: 0, drift: false });
    g.tick(DT);
    evs = evs.concat(g.events());
  }
  assert.ok(evs.some((e) => e.type === 'ramp' && e.by === 0), '压到跳台应触发 ramp');
  assert.equal(c.rampCount, 1);
  assert.ok(c.boostMs > 0 || c.airMs > 0, '跳台应给腾空/提速（可能已部分消耗）');

  // 腾空时贴墙向外开：只被位置约束、不掉速、不打断连击
  {
    const gA = enterTrack(1, { cars: [0, 0] });
    suppressPads(gA);
    const tA = gA.track;
    const cA = gA.cars[0];
    const o = tA.offsetPoint(ramp.s + 420, tA.half - R.carRadius - 2);
    cA.x = o.x;
    cA.y = o.y;
    cA.a = Math.atan2(o.c.ny, o.c.nx);
    cA.vx = o.c.nx * 300;
    cA.vy = o.c.ny * 300;
    cA.airMs = 500;
    cA.combo = 2;
    cA.gear = 2;
    cA.maxCombo = 2;
    cA.steer = 0;
    const evsA = [];
    for (let i = 0; i < 12; i += 1) {
      send(gA, 0, { throttle: 1, steer: 0, drift: false });
      gA.tick(DT);
      for (const e of gA.events()) evsA.push(e);
    }
    assert.equal(evsA.some((e) => e.type === 'wall-hit'), false, '腾空时撞墙不应产生 wall-hit');
    assert.equal(cA.combo, 2, '腾空撞墙不应断连');
    const proj = tA.project(cA.x, cA.y);
    assert.ok(Math.abs(proj.lat) <= tA.half - R.carRadius + 2, '腾空仍被约束在路面内');
    assert.ok(Math.hypot(cA.vx, cA.vy) > 250, '腾空不应被护栏掉速');
  }

  // 油渍：触发事件、oilMs 计时、oilCount；之后自动消退
  placeCar(g, 0, { s: oil.s - 80, lateral: oil.lat, speed: 300 });
  c.oilMs = 0;
  c.lastOilAt = -1e9;
  let oilEvs = [];
  for (let i = 0; i < 24; i += 1) {
    send(g, 0, { throttle: 1, steer: 0, drift: false });
    g.tick(DT);
    oilEvs = oilEvs.concat(g.events());
  }
  assert.ok(oilEvs.some((e) => e.type === 'oil' && e.by === 0), '应压到油渍');
  assert.equal(c.oilCount, 1);
  assert.ok(c.oilMs > 0 && c.oilMs < 900, '油渍打滑应有剩余时间');
  assert.equal(g.snapshot().players[0].oil, Math.round(c.oilMs));
  // 打滑结束后 oilMs 归零
  for (let i = 0; i < 70; i += 1) g.tick(DT);
  assert.ok(c.oilMs === 0 || c.oilMs < 1, '油渍打滑应消退');
});

test('Season 2 结算：固定 8 行（含最大连击/漂移分数/氮气使用/评价）+ 扩展 stats 字段', () => {
  const { runRace } = makeRunner();
  const { game, result } = runRace({ useDrift: true, p1: true, p2: true });
  assert.ok(result);
  const st = result.stats;
  assert.equal(st.rows.length, 8, 'rows 固定 8 行（兼容旧测试/旧结算布局）');
  const labels = st.rows.map((r) => r.label);
  for (const need of ['完成圈数', '最快圈速', '漂移次数', '最大连击', '漂移分数', '氮气使用', '最高速度', '评价']) {
    assert.ok(labels.includes(need), `结算缺少「${need}」`);
  }
  for (const row of st.rows) {
    assert.ok(String(row.p1).length > 0 && String(row.p1).length <= 16, `行 ${row.label} p1 长度`);
    assert.ok(String(row.p2).length > 0 && String(row.p2).length <= 16, `行 ${row.label} p2 长度`);
  }
  assert.equal(st.trackId, 'harbor');
  assert.equal(st.trackName, '旧港环线');
  assert.deepEqual(st.carIds, ['vortex', 'vortex']);
  assert.ok(st.combos.some((v) => v > 0), '自动驾驶应形成漂移连击');
  assert.ok(st.driftScores.some((v) => v > 0), '应有漂移分数');
  assert.equal(st.grades.length, 2);
  assert.ok(st.grades.every((g) => ['S', 'A', 'B', 'C'].includes(g)));
  assert.ok(st.gears.every((g) => g >= 1 && g <= 3));
  assert.equal(st.mvp, result.winner, '正常完赛时 MVP 给胜者');
  assert.equal(st.summary, `${st.laps[0]} : ${st.laps[1]}`);
  assert.equal(result.winner, game.cars[0].finished ? 0 : 1);
  // 漂移分数/评价与快照一致
  const snap = game.snapshot();
  assert.equal(snap.players[0].driftScore, Math.round(game.cars[0].driftScore));
  assert.doesNotThrow(() => JSON.stringify(result));
});

test('三条赛道都能真实跑完 3 圈并结算：高架雨夜 / 星港隧道（真实输入 + 机关 + 连击 + 氮气）', () => {
  for (const idx of [1, 2]) {
    const g = enterTrack(idx, { cars: [0, 0] });
    const track = g.track;
    assert.equal(g.state.trackId, idx);
    const bots = [makeTrackBot(track), makeTrackBot(track)];
    const states = [{ lane: -30, hold: false }, { lane: -30, hold: false }];
    const evs = [];
    let ticks = 0;
    while (ticks < 6800 && !g.result()) {
      for (const slot of [0, 1]) g.input(slot, bots[slot](g.cars[slot], states[slot]));
      g.tick(DT);
      ticks += 1;
      for (const e of g.events()) evs.push(e);
    }
    const res = g.result();
    assert.ok(res, `赛道 ${track.id} 应能跑完 3 圈或到点结算`);
    assert.equal(res.reason, 'finished');
    assert.equal(res.stats.trackId, track.id);
    assert.equal(res.winner, 0, `同款机器人同 lane，P1 应凭内线先到（${track.id}）`);
    assert.equal(res.stats.laps[0], 3, `P1 应完成 3 圈（${track.id}）`);
    assert.ok(res.stats.durationMs > 20000 && res.stats.durationMs <= R.raceMs);
    assert.equal(res.stats.rows.length, 8);
    for (const need of ['ramp', 'oil', 'barrier-hit', 'combo', 'nitro', 'lap']) {
      assert.ok(evs.some((e) => e.type === need), `赛道 ${track.id} 应触发 ${need}`);
    }
    assert.ok(res.stats.combos[0] > 0 || res.stats.combos[1] > 0, '应形成连击');
    assert.ok(res.stats.grades.every((gr) => ['S', 'A', 'B', 'C'].includes(gr)));
    // 机制计数
    assert.ok(res.stats.ramps[0] + res.stats.ramps[1] > 0);
    assert.ok(res.stats.oils[0] + res.stats.oils[1] > 0);
    assert.ok(res.stats.barrierHits[0] + res.stats.barrierHits[1] > 0);
  }
});

test('快照兼容与隔离：选道/赛道/车型字段齐全、旧快照 <5KB；默认路径不消耗 rng、不产生未知事件', () => {
  const g = createNeonDrift({ rng: () => 0.5 });
  let snap = g.snapshot();
  assert.equal(snap.track.id, 'harbor');
  assert.equal(snap.tracks.length, 3);
  assert.equal(snap.carTypes.length, 3);
  assert.ok(snap.tracks.every((t) => typeof t.id === 'string' && typeof t.n === 'string' && typeof t.d === 'string'));
  assert.ok(snap.carTypes.every((c) => typeof c.id === 'string' && typeof c.n === 'string'));
  assert.equal(snap.grid.open, 0);
  assert.equal(snap.grid.track, 0);
  assert.deepEqual(snap.grid.picks, [-1, -1]);
  assert.ok(JSON.stringify(snap).length < 5000, '默认快照应 < 5KB');
  // 快照隔离：改快照不影响后续
  snap.grid.picks[0] = 2;
  snap.tracks[0].n = 'HACK';
  snap.carTypes[0].n = 'HACK';
  const next = g.snapshot();
  assert.equal(next.grid.picks[0], -1);
  assert.equal(next.tracks[0].n, '旧港环线');
  assert.equal(next.carTypes[0].n, '疾风');
  // 选道/新赛道快照也 < 5KB
  sel(g, 0, { track: 2, car: 2 });
  assert.ok(JSON.stringify(g.snapshot()).length < 5000, '星港隧道选道快照应 < 5KB');

  // 无 select 的旧路径：不消耗 rng、只产生旧类型事件
  let calls = 0;
  const rng = () => {
    calls += 1;
    return 0.5;
  };
  const old = createNeonDrift({ rng });
  const evs = [];
  for (let i = 0; i < 200; i += 1) {
    send(old, 0, { throttle: 1, steer: i % 40 < 20 ? 0.3 : -0.3, drift: i % 60 > 30 });
    old.tick(DT);
    for (const e of old.events()) evs.push(e);
  }
  assert.equal(calls, 0, '默认赛道/无选道不应消耗 rng');
  const oldTypes = new Set(['go', 'drift', 'nitro', 'pad', 'wall-hit', 'car-hit', 'combo', 'combo-break', 'gear', 'lap', 'finish', 'final10', 'tick']);
  for (const e of evs) assert.ok(oldTypes.has(e.type), `旧路径不应产生未知事件类型：${e.type}`);
  assert.equal(old.state.trackId, 0);
  assert.equal(old.snapshot().grid.open, 0);
});
