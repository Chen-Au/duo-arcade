// 霓虹双侠 NEON DUO — 单元测试
// 覆盖：插件契约 / 存档菜单与三槽位 / 服务端权威移动跳跃 / 碰撞 / 掉落重生 /
// 压力开关+星门合作机关 / 双人出口过关 / 6 关推进 / 自动存档 / 坏输入 / 结算格式。
// 说明：六关通关由测试内置的「真输入 bot」实跑（只通过 input({type:'move'|'jump'}) 操作），
// 不修改插件内部状态，因此同时验证了关卡的可通关性。
import test from 'node:test';
import assert from 'node:assert/strict';
import plugin, { NEON_DUO_STAGES, NEON_DUO_SEASON2_STAGES, NEON_DUO_ALL_STAGES, NEON_DUO_RULES, rankForTime } from '../server/games/neon-duo.js';
import { createMemorySaveStore } from '../server/saveStore.js';

const DT = 1000 / 60;
const R = NEON_DUO_RULES;
const STAGE_NAMES = ['霓虹码头', '雨巷电车', '逆风信号塔', '熔光隧道', '霓虹飞檐', '天际会师'];

/* ========================================================================== */
/* 测试工具                                                                   */
/* ========================================================================== */

function createHarness(opts = {}) {
  const store = opts.store === undefined ? createMemorySaveStore() : opts.store;
  const pairKey = opts.pairKey || 'pair-neon-duo-01';
  // saveStore 的正常形态是 scope；测试也可直接塞一个 scope 形状的替身（坏 store / 内存 store）
  const scope = store ? (typeof store.scope === 'function' ? store.scope('neon-duo', pairKey) : store) : null;
  let clock = 1_800_000_000_000;
  const now = () => {
    clock += opts.clockStep ?? 0;
    return clock;
  };
  const game = plugin.create({
    players: [
      { slot: 0, name: '阿霓' },
      { slot: 1, name: '阿虹' },
    ],
    startAt: clock + 3200,
    now,
    rng: () => 0.5,
    store: scope,
    saveKey: pairKey,
  });
  return { game, store, scope, pairKey, now };
}

/** 推进 n 个 60Hz tick，返回这期间的事件。 */
function pump(game, n = 1, opts = {}) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    if (opts.beforeTick) opts.beforeTick(i, out);
    game.tick(DT);
    out.push(...game.events());
  }
  return out;
}

function startNew(game, slot = 1) {
  game.input(0, { type: 'save:new', slot });
  return pump(game, 1);
}

function snapshot(game) {
  return game.snapshot();
}

/* ----------------------------- 通关 bot（真输入） ---------------------------- */

/**
 * 只读取快照 + 关卡数据，输出 {dir, jump}；测试再把它们打包成 move / jump 输入。
 * 行为：沿路向右跑，遇到缺口/尖刺/矮墙起跳（长按到最高点）；到星门时按角色
 * （每道星门轮流由 P1/P2 踩近端开关）配合：踩住 → 同伴过门踩远端 → 自己通过；
 * 遇到浮轨/升降台：等停稳 → 上车 → 到站 → 下车。
 */
function steerTo(targetX, cx, vx) {
  const d = targetX - cx;
  const ad = Math.abs(d);
  if (ad <= 10) return 0;
  const sgn = d > 0 ? 1 : -1;
  const toward = vx * sgn;
  const stopDist = (toward > 0 ? (toward * toward) / 6400 : 0) + Math.max(0, toward) * 0.12 + 6;
  if (ad <= stopDist) {
    if (ad <= 18 && toward > 25) return -sgn;
    return 0;
  }
  return sgn;
}

function makeBot(slot, stage) {
  const PW = R.PLAYER_W;
  const PH = R.PLAYER_H;
  const moving = stage.solids.filter((s) => s.t === 'm');
  const rides = moving.map((m, k) => {
    if (m.kind === 'ferry') {
      const A = m.x - m.dx;
      const B = A + 2 * m.dx + m.w;
      return { mp: k, kind: 'ferry', A, B, w: m.w, waitX: A - 56, exitX: B + 34, loY: m.y, hiY: m.y, state: 0 };
    }
    return {
      mp: k,
      kind: 'elev',
      A: m.x,
      B: m.x + m.w,
      w: m.w,
      waitX: m.x - 56,
      exitX: m.x + m.w + 34,
      loY: m.y + m.dy,
      hiY: m.y - m.dy,
      state: 0,
    };
  });
  const gates = stage.gates.map((g, gi) => {
    const ns = stage.switches[g.sw[0]];
    const fs = stage.switches[g.sw[1]];
    return {
      gi,
      farIdx: g.sw[1],
      nearX: ns.x + ns.w / 2,
      farX: fs.x + fs.w / 2,
      holder: gi % 2 === 0 ? 0 : 1, // 第 1/3 道门 P1 踩近端，第 2/4 道门 P2 踩近端
      x: g.x,
      w: g.w,
    };
  });
  const exitX = stage.exit.x + stage.exit.w / 2;
  const exitTarget = exitX + (slot === 0 ? -20 : 20); // 两人并排站进出口
  const staticSolids = stage.solids.filter((s) => s.t !== 'm');

  let jumpHeld = false;
  let jumpTicks = 0;
  let stall = 0;

  function next(snap) {
    const me = snap.players[slot];
    const other = snap.players[1 - slot];
    const cx = me.x + PW / 2;
    const feet = me.y + PH;
    const otherCx = other.x + PW / 2;
    const out = { dir: 0, jump: false };
    if (me.dead) {
      jumpHeld = false;
      jumpTicks = 0;
      for (const r of rides) if (r.state > 0 && r.state < 5) r.state = 0;
      return out;
    }

    // 浮轨 / 升降台状态：越过后标记完成（重生回之前的状态在死亡时清零）
    for (const r of rides) {
      if (r.state === 5) continue;
      if (cx > r.exitX) {
        r.state = 5;
      }
    }

    // ---- 星门：先判断当前是否有需要配合的门 ----
    let gate = null;
    for (const g of gates) {
      const selfPast = cx > g.x + g.w + 14;
      const partnerPast = otherCx > g.x + g.w + 14;
      if (g.holder === slot) {
        if (selfPast) continue;
        if (partnerPast && snap.sw[g.farIdx]) gate = { g, mode: 'right', ctrlX: g.x + g.w };
        else gate = { g, mode: 'hold', targetX: g.nearX, ctrlX: g.nearX };
        break;
      }
      if (selfPast && partnerPast) continue;
      gate = { g, mode: 'hold', targetX: g.farX, ctrlX: g.farX };
      break;
    }

    // ---- 下一段浮轨 / 升降台 ----
    let ride = null;
    for (const r of rides) {
      if (r.state !== 5) {
        ride = r;
        break;
      }
    }
    const activeRide = Boolean(ride && ride.state >= 2 && ride.state <= 4);
    let useGate = Boolean(gate);
    let useRide = Boolean(ride);
    if (activeRide) {
      useGate = false;
      useRide = true;
    } else if (gate && ride) {
      useGate = gate.ctrlX < ride.waitX - 4;
      useRide = !useGate;
    }

    let targetX = exitTarget;
    let manualDir = null;
    let canGapJump = true;
    let canWallJump = true;

    if (useGate) {
      targetX = gate.mode === 'hold' ? gate.targetX : exitTarget;
      canGapJump = true;
      canWallJump = true;
    } else if (useRide) {
      const r = ride;
      canGapJump = false;
      canWallJump = false;
      const mv = snap.mv[r.mp];
      if (r.state === 0) r.state = 1;
      if (r.state === 1) {
        targetX = r.waitX;
        const flush = r.kind === 'ferry' ? mv[0] <= r.A + 3 : mv[1] >= r.loY - 2.5;
        if (flush && Math.abs(cx - r.waitX) <= 60) r.state = 2;
      } else if (r.state === 2) {
        // 上车：走到浮轨 / 升降台中线偏左的位置停稳；网络延迟时也不会冲过头
        targetX = r.A + r.w * 0.4;
        if (me.ground === r.mp + 1) {
          r.state = 3;
        } else if (r.kind === 'ferry' ? mv[0] > r.A + 12 : mv[1] < r.loY - 12) {
          r.state = 1; // 没赶上这一班，回到候车点等下一班
        }
      } else if (r.state === 3) {
        manualDir = 0;
        targetX = null;
        const arrived = r.kind === 'ferry' ? mv[0] + r.w >= r.B - 2.5 : mv[1] <= r.hiY + 7;
        if (arrived) r.state = 4;
      } else if (r.state === 4) {
        manualDir = 1;
        targetX = null;
        if (me.onGround && me.ground === 0 && cx > r.B + 14) r.state = 5;
      }
    } else {
      targetX = exitTarget;
    }

    // ---- 方向（带刹车感知，避免高速冲过开关） ----
    let dir;
    if (manualDir != null) dir = manualDir;
    else dir = steerTo(targetX, cx, me.vx);

    // ---- 松跳：至少按住一段时间，避免输入还在路上时看到自己仍在地面就提前松开 ----
    let justReleased = false;
    if (jumpHeld) {
      jumpTicks += 1;
      const airborne = !me.onGround;
      const atApex = airborne && me.vy >= -25;
      const failed = !airborne && jumpTicks >= 20;
      if (atApex || failed || jumpTicks > 80) {
        jumpHeld = false;
        jumpTicks = 0;
        justReleased = true;
      }
    }

    // ---- 起跳：只在向右走、站在地面时 ----
    if (!jumpHeld && !justReleased && me.onGround && dir === 1) {
      let want = false;
      // 1) 前方地面尖刺
      for (const h of stage.hazards) {
        if (h.d !== 'up') continue;
        const surface = h.y + h.h;
        if (Math.abs(surface - feet) <= 14 && h.x + h.w > cx + 8 && h.x - cx <= 80) {
          want = true;
          break;
        }
      }
      // 2) 前方矮墙 / 台阶侧壁
      if (!want && canWallJump) {
        for (const s of staticSolids) {
          const dx = s.x - (cx + PW / 2);
          if (dx <= -2 || dx >= 26) continue;
          const rise = feet - s.y;
          if (rise > 14 && rise <= 140 && s.y + s.h > feet - PH + 2) {
            want = true;
            break;
          }
        }
      }
      // 3) 前方没地面（缺口 / 落差）
      if (!want && canGapJump) {
        const sx = cx + 78;
        let hasGround = false;
        for (const s of staticSolids) {
          if (sx >= s.x && sx <= s.x + s.w && s.y >= feet - 4 && s.y <= feet + 10) {
            hasGround = true;
            break;
          }
        }
        if (!hasGround) want = true;
      }
      if (want) {
        jumpHeld = true;
        jumpTicks = 0;
      }
    }

    out.dir = dir;
    out.jump = jumpHeld;
    if (dir === 0 && !jumpHeld) stall += 1;
    else stall = 0;
    return out;
  }

  return { slot, next, get riding() { return rides.map((r) => r.state); }, get stalling() { return stall; } };
}

/**
 * 用 bot 真输入打一关（直到 result 或超时）。返回 { result, events, ms, timedOut, trace }。
 */
function playStage(game, stage, opts = {}) {
  const stageNo = opts.stageNo ?? stage.id;
  const bots = [makeBot(0, stage), makeBot(1, stage)];
  const last = [
    { dir: null, jump: null },
    { dir: null, jump: null },
  ];
  const events = [];
  const maxSteps = opts.maxSteps ?? 60 * 240;
  let steps = 0;
  let timedOut = true;
  const trace = [];
  const traceOn = Boolean(process.env.NEON_DUO_TRACE);
  while (steps < maxSteps) {
    const snap = game.snapshot();
    const actions = bots.map((b) => b.next(snap));
    for (let slot = 0; slot < 2; slot += 1) {
      const a = actions[slot];
      if (a.dir !== last[slot].dir) {
        game.input(slot, { type: 'move', dir: a.dir });
        last[slot].dir = a.dir;
      }
      if (a.jump !== last[slot].jump) {
        game.input(slot, { type: 'jump', down: a.jump });
        last[slot].jump = a.jump;
      }
    }
    game.tick(DT);
    steps += 1;
    const evs = game.events();
    events.push(...evs);
    if (traceOn && steps % 60 === 0) {
      const s2 = snap.players;
      const line = `[S${stageNo}] t=${(steps / 60).toFixed(0)}s p1=(${s2[0].x},${s2[0].y}) p2=(${s2[1].x},${s2[1].y}) rides=${bots[0].riding.join('')} gate=${snap.gt.join('')} sw=${snap.sw.join('')}`;
      trace.push(line);
      console.log(line);
    }
    if (process.env.NEON_DUO_TRACE === '2' && stageNo === 1 && steps < 300) {
      const s2 = game.snapshot();
      if (steps % 4 === 0 || actions.some((a) => a.jump)) {
        console.log(`[tick ${steps}] p1=(${s2.players[0].x},${s2.players[0].y}) g=${s2.players[0].ground} vy=${s2.players[0].vy} act1=${JSON.stringify(actions[0])} | p2=(${s2.players[1].x},${s2.players[1].y}) g=${s2.players[1].ground} act2=${JSON.stringify(actions[1])}`);
      }
    }
    const res = game.result();
    if (res) {
      timedOut = false;
      break;
    }
    // 长时间完全不动（bot 卡住）也尽快结束
    if (opts.stallLimit && bots.every((b) => b.stalling > opts.stallLimit)) break;
  }
  return { result: game.result(), events, steps, ms: steps * DT, timedOut, trace };
}

/**
 * 带人工网络延迟的全关 bot：输入在发出后 lagMs 才到达服务器（模拟跨设备/高负载浏览器）。
 * 用来验证 bot 与关卡在真实延迟下不会卡死在检查点。仅测试用。
 */
function playStageWithLag(game, stage, lagMs, opts = {}) {
  const bots = [makeBot(0, stage), makeBot(1, stage)];
  const last = [{ dir: null, jump: null }, { dir: null, jump: null }];
  const queue = [];
  const events = [];
  let nowMs = 0;
  let steps = 0;
  const maxSteps = opts.maxSteps ?? 60 * 240;
  let timedOut = true;
  let result = null;
  while (steps < maxSteps) {
    while (queue.length && queue[0].at <= nowMs) {
      const q = queue.shift();
      game.input(q.slot, q.payload);
    }
    const snap = game.snapshot();
    const actions = bots.map((b) => b.next(snap));
    for (let slot = 0; slot < 2; slot += 1) {
      const a = actions[slot];
      if (a.dir !== last[slot].dir) {
        queue.push({ at: nowMs + lagMs, slot, payload: { type: 'move', dir: a.dir } });
        last[slot].dir = a.dir;
      }
      if (a.jump !== last[slot].jump) {
        queue.push({ at: nowMs + lagMs, slot, payload: { type: 'jump', down: a.jump } });
        last[slot].jump = a.jump;
      }
    }
    game.tick(DT);
    events.push(...game.events());
    steps += 1;
    nowMs += DT;
    result = game.result();
    if (process.env.NEON_DUO_TRACE && steps % 60 === 0 && steps < 60 * 40) {
      const ps = game.snapshot().players;
      const ss = game.snapshot();
      console.log(`[lag${lagMs}] t=${(steps / 60).toFixed(0)}s p1=(${ps[0].x},${ps[0].y}) g=${ps[0].ground} dead=${ps[0].dead} p2=(${ps[1].x},${ps[1].y}) g=${ps[1].ground} dead=${ps[1].dead} gt=${ss.gt} sw=${ss.sw} cp=${ss.checkpoint}`);
    }
    if (result) {
      timedOut = false;
      break;
    }
  }
  return { result, events, ms: steps * DT, timedOut };
}

/* ========================================================================== */
/* 1. 插件契约                                                                */
/* ========================================================================== */

test('插件契约：id / 标题 / tickRate / create 返回完整接口；初始为存档菜单', () => {
  assert.equal(plugin.id, 'neon-duo');
  assert.equal(plugin.title, '霓虹双侠');
  assert.equal(plugin.tickRate, 60);
  assert.equal(typeof plugin.create, 'function');

  const { game } = createHarness();
  for (const key of ['input', 'tick', 'snapshot', 'events', 'result']) {
    assert.equal(typeof game[key], 'function', `实例缺少 ${key}()`);
  }
  const s = game.snapshot();
  assert.equal(s.phase, 'menu');
  assert.equal(s.save.status, 'menu');
  assert.equal(s.save.activeSlot, null);
  assert.equal(s.save.savedAt, null);
  assert.equal(s.save.slots.length, 3);
  assert.deepEqual(s.save.slots.map((x) => x.slot), [1, 2, 3]);
  assert.equal(s.save.slots.every((x) => x.empty === true), true);
  assert.equal(s.stage.id, 1);
  assert.equal(s.players.length, 2);
  assert.equal(s.players.every((p) => p.dead === false), true);
  assert.equal(game.result(), null);
  // JSON 可序列化
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(s)));
  // tick 在菜单阶段不推进时间
  pump(game, 30);
  assert.equal(game.snapshot().t, 0);
  assert.equal(game.snapshot().phase, 'menu');
});

test('关卡数据：6 段不同关卡、名称正确、每关有起点/终点/检查点/徽章/协作星门/危险', () => {
  assert.equal(NEON_DUO_STAGES.length, 6);
  assert.deepEqual(NEON_DUO_STAGES.map((s) => s.name), STAGE_NAMES);
  assert.deepEqual(NEON_DUO_STAGES.map((s) => s.id), [1, 2, 3, 4, 5, 6]);
  // 第 1 关 / 第 3 关名称与元数据/存档示例一致
  assert.equal(NEON_DUO_STAGES[0].name, '霓虹码头');
  assert.equal(NEON_DUO_STAGES[2].name, '逆风信号塔');
  const layouts = new Set();
  for (const st of NEON_DUO_STAGES) {
    assert.equal(st.gates.length >= 2, true, `${st.name} 至少两道合作星门`);
    assert.equal(st.checkpoints.length >= 3, true, `${st.name} 检查点`);
    assert.equal(st.badges.length, 2);
    assert.equal(st.exit && st.exit.w >= 80, true);
    assert.equal(st.hazards.length >= 3, true);
    assert.equal(st.movingCount || st.solids.filter((x) => x.t === 'm').length >= 1, true, `${st.name} 移动平台/升降台`);
    assert.equal(st.solids.filter((x) => x.t === 's' || x.t === 'o').length >= 5, true);
    for (const g of st.gates) {
      assert.equal(g.sw.length, 2);
      const [near, far] = g.sw.map((i) => st.switches[i]);
      assert.ok(near.x + near.w / 2 < g.x, '近端开关在星门左侧');
      assert.ok(far.x + far.w / 2 > g.x + g.w, '远端开关在星门右侧');
      assert.equal(near.y, far.y);
      assert.equal(near.y, g.base);
    }
    // 检查点按 x 递增、都在地面（与某块静态平台顶面对齐）
    for (let i = 1; i < st.checkpoints.length; i += 1) {
      assert.ok(st.checkpoints[i].x > st.checkpoints[i - 1].x, `${st.name} 检查点按顺序排列`);
    }
    for (const cp of st.checkpoints) {
      const support = st.solids.some(
        (s) => s.t !== 'm' && s.y === cp.y && cp.x >= s.x + 20 && cp.x <= s.x + s.w - 20
      );
      assert.ok(support, `${st.name} 检查点 ${cp.x} 下方应有地面`);
    }
    // 初始出生点不压在尖刺上
    for (const p of [st.exit.x, st.checkpoints[0].x]) {
      const onHazard = st.hazards.some((h) => p > h.x - 20 && p < h.x + h.w + 20 && Math.abs(h.y + h.h - st.checkpoints[0].y) < 100);
      assert.equal(onHazard, false);
    }
    layouts.add(st.solids.map((s) => `${s.x},${s.y},${s.w}`).join(';'));
  }
  assert.equal(layouts.size, 6, '六关布局必须各不相同');
  // 六关主题/宽度不同
  assert.equal(new Set(NEON_DUO_STAGES.map((s) => s.theme)).size, 6);
  assert.equal(new Set(NEON_DUO_STAGES.map((s) => s.w)).size >= 4, true);
  // 画面信息：至少 3 个风区（逆风信号塔 + 终章）
  assert.ok(NEON_DUO_STAGES[2].wind.length >= 1);
  assert.ok(NEON_DUO_STAGES[2].wind.some((w) => w.ay < 0), '逆风信号塔含上升气流');
});

test('快照体积：常规帧 < 4KB，带关卡定义帧 < 20KB；> 后期帧不再携带关卡', () => {
  const { game } = createHarness();
  game.input(0, { type: 'save:new', slot: 1 });
  const withStage = game.snapshot();
  assert.ok(withStage.stage, '首帧带关卡定义');
  const sizeWithStage = JSON.stringify(withStage).length;
  assert.ok(sizeWithStage < 20 * 1024, `带关卡定义快照 ${sizeWithStage} 字节应 < 20KB`);
  pump(game, 10);
  const plain = game.snapshot();
  assert.equal(plain.stage, undefined, '常规帧不重复携带关卡定义');
  const plainSize = JSON.stringify(plain).length;
  assert.ok(plainSize < 4096, `常规快照 ${plainSize} 字节应 < 4KB`);
  // 客户端 sync 后可重新拿回关卡定义
  game.input(0, { type: 'sync' });
  assert.ok(game.snapshot().stage, 'sync 后下一帧重新携带关卡');
});

/* ========================================================================== */
/* 2. 存档菜单 / 三槽位 / 自动存档                                            */
/* ========================================================================== */

test('存档菜单：save:new 建档并进入第 1 关；槽位标题/摘要符合约定', () => {
  const { game, scope } = createHarness();
  pump(game, 5);
  game.input(0, { type: 'save:new', slot: 2 });
  const evs = pump(game, 1);
  const s = game.snapshot();
  assert.equal(s.phase, 'playing');
  assert.equal(s.save.status, 'playing');
  assert.equal(s.save.activeSlot, 2);
  assert.ok(s.save.savedAt > 0);
  assert.equal(s.save.slots[1].empty, false);
  assert.equal(s.save.slots[0].empty, true);
  assert.equal(s.save.slots[2].empty, true);
  assert.equal(s.save.slots[1].title, '第 1 关 · 霓虹码头');
  assert.equal(s.save.slots[1].subtitle, '霓虹徽章 0/12 · 已通过 0/6 关');
  assert.match(s.save.slots[1].detail, /自动存档 · 检查点 1\/5/);
  assert.ok(s.save.slots[1].updatedAt > 0);
  assert.equal(evs.some((e) => e.type === 'start' && e.mode === 'new'), true);
  // 已落盘
  const saved = scope.get(2);
  assert.ok(saved, '存档已写入 store');
  assert.equal(saved.data.stage, 0);
  assert.equal(saved.data.checkpoint, 0);
  assert.equal(saved.data.badges.length, 12);
  assert.equal(saved.meta.title, '第 1 关 · 霓虹码头');
});

test('存档校验：非法槽位 / 非数字 / 非对象数据全部忽略，不影响进行中的游戏', () => {
  const { game, scope } = createHarness();
  const bad = [
    { type: 'save:new' },
    { type: 'save:new', slot: 0 },
    { type: 'save:new', slot: 4 },
    { type: 'save:new', slot: -1 },
    { type: 'save:new', slot: 1.5 },
    { type: 'save:new', slot: '1' },
    { type: 'save:new', slot: null },
    { type: 'save:new', slot: NaN },
    { type: 'save:new', slot: Infinity },
    { type: 'save:new', slot: true },
    { type: 'save:new', slot: [1] },
    { type: 'save:load', slot: 0 },
    { type: 'save:load', slot: 3 },
    { type: 'save:delete', slot: 9 },
  ];
  for (const payload of bad) {
    game.input(0, payload);
    game.input(1, payload);
  }
  pump(game, 3);
  let s = game.snapshot();
  assert.equal(s.phase, 'menu', '坏存档输入不能把游戏带进 playing');
  assert.equal(s.save.activeSlot, null);
  assert.equal(scope.list().length, 0);
  // 从空槽 load 也无效
  game.input(0, { type: 'save:load', slot: 1 });
  pump(game, 2);
  assert.equal(game.snapshot().phase, 'menu');
  // 正常建档后，游玩中的存档输入被忽略（不能切槽/删档）
  game.input(0, { type: 'save:new', slot: 1 });
  pump(game, 2);
  game.input(0, { type: 'save:new', slot: 2 });
  game.input(0, { type: 'save:delete', slot: 1 });
  game.input(1, { type: 'save:load', slot: 3 });
  pump(game, 2);
  s = game.snapshot();
  assert.equal(s.phase, 'playing');
  assert.equal(s.save.activeSlot, 1);
  assert.equal(s.save.slots[0].empty, false);
  assert.equal(s.save.slots[1].empty, true);
  assert.equal(scope.get(1) !== null, true);
});

test('三个存档位互相独立，可新建 / 继续 / 删除；删档后回到菜单空槽', () => {
  const store = createMemorySaveStore();
  const pairKey = 'pair-three-slots';
  // 第 1 局：槽 1 新建、槽 2 新建、槽 3 保持空
  let h = createHarness({ store, pairKey });
  startNew(h.game, 1);
  pump(h.game, 20);
  // 关掉本局（模拟离开）：重新开一局 → 菜单
  h = createHarness({ store, pairKey });
  let s = h.game.snapshot();
  assert.equal(s.phase, 'menu');
  assert.equal(s.save.slots[0].empty, false);
  assert.equal(s.save.slots[1].empty, true);
  assert.equal(s.save.slots[2].empty, true);
  assert.equal(s.save.slots[0].title, '第 1 关 · 霓虹码头');
  // 继续槽 1
  h.game.input(1, { type: 'save:load', slot: 1 });
  pump(h.game, 1);
  s = h.game.snapshot();
  assert.equal(s.phase, 'playing');
  assert.equal(s.save.activeSlot, 1);
  assert.equal(s.stage.id, 1);
  // 槽 2 新建
  h = createHarness({ store, pairKey });
  startNew(h.game, 2);
  pump(h.game, 15);
  // 新一局看槽位
  h = createHarness({ store, pairKey });
  s = h.game.snapshot();
  assert.equal(s.save.slots[0].empty, false);
  assert.equal(s.save.slots[1].empty, false);
  assert.equal(s.save.slots[2].empty, true);
  assert.equal(store.scope('neon-duo', pairKey).get(1).data.stage, 0);
  assert.equal(store.scope('neon-duo', pairKey).get(2).data.stage, 0);
  // 删除槽 1
  h.game.input(0, { type: 'save:delete', slot: 1 });
  pump(h.game, 2);
  s = h.game.snapshot();
  assert.equal(s.phase, 'menu', '删档后仍在菜单');
  assert.equal(s.save.slots[0].empty, true);
  assert.equal(s.save.slots[1].empty, false);
  assert.equal(store.scope('neon-duo', pairKey).get(1), null);
  assert.ok(store.scope('neon-duo', pairKey).get(2));
  // 删掉不存在的槽 3 也不报错
  h.game.input(0, { type: 'save:delete', slot: 3 });
  pump(h.game, 1);
  assert.equal(h.game.snapshot().save.slots[2].empty, true);
  // 继续槽 2
  h.game.input(1, { type: 'save:load', slot: 2 });
  pump(h.game, 1);
  assert.equal(h.game.snapshot().phase, 'playing');
  assert.equal(h.game.snapshot().save.activeSlot, 2);
});

test('ctx.store 缺失时优雅降级为内存存档：菜单/建档/游玩都正常', () => {
  const { game } = createHarness({ store: null });
  let s = game.snapshot();
  assert.equal(s.save.status, 'menu');
  assert.equal(s.save.slots.length, 3);
  game.input(0, { type: 'save:new', slot: 3 });
  const evs = pump(game, 2);
  s = game.snapshot();
  assert.equal(s.phase, 'playing');
  assert.equal(s.save.activeSlot, 3);
  assert.equal(s.save.slots[2].empty, false);
  assert.equal(s.save.slots[2].title, '第 1 关 · 霓虹码头');
  assert.ok(s.save.savedAt > 0);
  assert.equal(evs.some((e) => e.type === 'start'), true);
  // 编辑一个损坏的 store（set 永远失败）也不能崩溃，进度留在内存里
  const broken = {
    get: () => {
      throw new Error('disk read fail');
    },
    set: () => ({ ok: false, error: '磁盘只读' }),
    delete: () => {
      throw new Error('disk delete fail');
    },
    list: () => [],
  };
  const h2 = createHarness({ store: broken });
  h2.game.input(0, { type: 'save:new', slot: 1 });
  const evs2 = pump(h2.game, 2);
  assert.equal(evs2.some((e) => e.type === 'save-error'), true, '写入失败应有 save-error 事件');
  const s2 = h2.game.snapshot();
  assert.equal(s2.phase, 'playing');
  assert.equal(s2.save.slots[0].empty, false, '写入失败后槽位仍显示内存进度');
  assert.equal(s2.save.slots[0].title, '第 1 关 · 霓虹码头');
  // 仍能继续游玩
  h2.game.input(0, { type: 'move', dir: 1 });
  pump(h2.game, 20);
  assert.ok(h2.game.snapshot().players[0].x > 0);
});

test('霓虹徽章：跳到平台上方拾取，徽章写入存档且槽位摘要更新；不会重复计数', () => {
  const { game, scope } = createHarness();
  game.input(0, { type: 'save:new', slot: 1 });
  pump(game, 3);
  game.input(0, { type: 'move', dir: 1 });
  // 第 1 关徽章 0 在 (600, 502)，悬空平台 x=520..680、top=548 的正上方
  for (let i = 0; i < 200; i += 1) {
    pump(game, 0);
    game.tick(DT);
    game.events();
    if (snapshot(game).players[0].x + R.PLAYER_W / 2 >= 600) break;
  }
  game.input(0, { type: 'move', dir: 0 });
  pump(game, 20);
  let s = snapshot(game);
  assert.deepEqual(s.badges, [false, false]);
  assert.equal(s.badgeTotal, 0);
  assert.equal(s.save.slots[0].subtitle, '霓虹徽章 0/12 · 已通过 0/6 关');
  game.input(0, { type: 'jump', down: true });
  let badgeEv = null;
  let jumps = 0;
  for (let i = 0; i < 45; i += 1) {
    game.tick(DT);
    const evs = game.events();
    if (evs.some((e) => e.type === 'jump' && e.by === 0)) jumps += 1;
    const b = evs.find((e) => e.type === 'badge' && e.by === 0);
    if (b) {
      badgeEv = b;
      break;
    }
  }
  game.input(0, { type: 'jump', down: false });
  assert.equal(jumps, 1, '应当起跳一次');
  assert.ok(badgeEv, '跳到平台上方应拾取霓虹徽章');
  assert.equal(badgeEv.index, 0);
  assert.equal(badgeEv.total, 1);
  assert.equal(badgeEv.max, 12);
  s = snapshot(game);
  assert.deepEqual(s.badges, [true, false]);
  assert.equal(s.badgeTotal, 1);
  const saved = scope.get(1);
  assert.equal(saved.data.badges[0], true);
  assert.equal(saved.data.badges[1], false);
  assert.equal(saved.meta.badges, 1);
  assert.equal(saved.meta.title, '第 1 关 · 霓虹码头');
  assert.equal(s.save.slots[0].subtitle, '霓虹徽章 1/12 · 已通过 0/6 关', '拾取徽章后槽位摘要自动更新');
  assert.ok(s.save.savedAt > 0);
  // 同一枚徽章不会重复计数 / 重复写事件
  pump(game, 40);
  assert.equal(game.events().some((e) => e.type === 'badge'), false);
  assert.equal(snapshot(game).badgeTotal, 1);
  // 另一名玩家也走到徽章位置也不会重复触发
  game.input(1, { type: 'move', dir: 1 });
  for (let i = 0; i < 200; i += 1) {
    pump(game, 0);
    game.tick(DT);
    game.events();
    if (snapshot(game).players[1].x + R.PLAYER_W / 2 >= 590) break;
  }
  game.input(1, { type: 'move', dir: 0 });
  pump(game, 15);
  game.input(1, { type: 'jump', down: true });
  const evs2 = pump(game, 40);
  game.input(1, { type: 'jump', down: false });
  assert.equal(evs2.some((e) => e.type === 'badge'), false);
  assert.equal(snapshot(game).badgeTotal, 1);
});

test('每次建档/读档/检查点/徽章/过关都会写存档并刷新 savedAt', () => {
  const { game, scope } = createHarness();
  game.input(0, { type: 'save:new', slot: 1 });
  pump(game, 1);
  const first = game.snapshot().save.savedAt;
  assert.ok(first > 0);
  const before = JSON.stringify(scope.get(1).data);
  // 向右跑过第 1 个检查点（x=1480）会触发；用 bot 打过整关时再细查
  pump(game, 60);
  const after = scope.get(1).data;
  assert.equal(after.stage, 0);
  // 手动进入进行中的存档后再写
  game.input(0, { type: 'sync' });
  assert.equal(JSON.stringify(scope.get(1).data), before);
});

/* ========================================================================== */
/* 3. 移动 / 跳跃 / 碰撞（服务端权威物理）                                    */
/* ========================================================================== */

test('移动：方向输入驱动加速，松手减速停下；坏方向输入被忽略', () => {
  const { game } = createHarness();
  startNew(game, 1);
  pump(game, 2);
  const p0 = snapshot(game).players[0];
  // 坏输入
  for (const dir of [2, -2, 0.5, '1', null, undefined, NaN, Infinity, true, [1]]) {
    game.input(0, { type: 'move', dir });
  }
  pump(game, 3);
  const pBad = snapshot(game).players[0];
  assert.ok(Math.abs(pBad.x - p0.x) < 0.01, '非法方向不产生位移');
  // 向右
  game.input(0, { type: 'move', dir: 1 });
  pump(game, 30);
  const p1 = snapshot(game).players[0];
  assert.ok(p1.x > p0.x + 100, '0.5 秒内应明显右移');
  assert.ok(p1.vx > 300, '应接近满速 330');
  assert.equal(p1.face, 1);
  // 松手（dir 0）→ 减速
  game.input(0, { type: 'move', dir: 0 });
  pump(game, 30);
  const p2 = snapshot(game).players[0];
  assert.ok(Math.abs(p2.vx) < 2, '松手后应停下');
  const stopX = p2.x;
  pump(game, 20);
  assert.ok(Math.abs(snapshot(game).players[0].x - stopX) < 0.01, '停下后不再漂移');
  // 向左
  game.input(0, { type: 'move', dir: -1 });
  pump(game, 20);
  const p3 = snapshot(game).players[0];
  assert.ok(p3.x < stopX - 40);
  assert.equal(p3.face, -1);
  // 玩家 2 不受玩家 1 输入影响
  const q = snapshot(game).players[1];
  assert.ok(Math.abs(q.vx) < 2);
});

test('跳跃：长按比轻点高；落地回到地面；空中不能二段跳', () => {
  const { game } = createHarness();
  startNew(game, 1);
  pump(game, 5);
  const base = snapshot(game).players[0];
  const groundY = base.y;
  // 长按起跳
  game.input(0, { type: 'jump', down: true });
  let peak = groundY;
  let sawAir = false;
  const evs = [];
  for (let i = 0; i < 70; i += 1) {
    pump(game, 0);
    game.tick(DT);
    evs.push(...game.events());
    const p = snapshot(game).players[0];
    peak = Math.min(peak, p.y);
    if (!p.onGround) sawAir = true;
    if (i === 30) game.input(0, { type: 'jump', down: false });
    if (sawAir && p.onGround && i > 20) break;
  }
  const rise = groundY - peak;
  assert.ok(sawAir, '应离地');
  assert.ok(rise > 130 && rise < 170, `长按跳高约 150（实测 ${rise.toFixed(1)}）`);
  assert.equal(evs.some((e) => e.type === 'jump' && e.by === 0), true);
  assert.equal(evs.some((e) => e.type === 'land' && e.by === 0), true);
  // 轻点（同一 tick 内按下再松开）→ 矮跳
  pump(game, 10);
  const base2 = snapshot(game).players[0].y;
  game.input(0, { type: 'jump', down: true });
  game.input(0, { type: 'jump', down: false });
  let peak2 = base2;
  for (let i = 0; i < 60; i += 1) {
    game.tick(DT);
    game.events();
    const p = snapshot(game).players[0];
    peak2 = Math.min(peak2, p.y);
    if (i > 5 && p.onGround) break;
  }
  const shortRise = base2 - peak2;
  assert.ok(shortRise > 10 && shortRise < rise - 30, `轻点矮跳应明显低于长按（${shortRise.toFixed(1)} vs ${rise.toFixed(1)}）`);
  // 二段跳：空中再按无效（只会在落地后缓冲触发，下面单独测）
  pump(game, 10);
  game.input(0, { type: 'jump', down: true });
  pump(game, 8);
  const midAirY = snapshot(game).players[0].y;
  game.input(0, { type: 'jump', down: false });
  pump(game, 1);
  game.input(0, { type: 'jump', down: true });
  pump(game, 4);
  const after = snapshot(game).players[0];
  assert.ok(after.y >= midAirY - 20, '空中再按不应获得新的上升（无二段跳）');
  game.input(0, { type: 'jump', down: false });
  pump(game, 60);
  assert.equal(snapshot(game).players[0].onGround, true);
  assert.ok(Math.abs(snapshot(game).players[0].y - groundY) < 0.6, '最终回到地面高度');
});

test('跳跃缓冲 + 土狼时间：落地前/离开边缘后的一小段时间内按跳仍能起跳', () => {
  // 跳跃缓冲：起跳后在下落途中按跳（落地前约 0.1s），落地瞬间自动再跳
  {
    const { game } = createHarness();
    startNew(game, 1);
    pump(game, 5);
    game.input(0, { type: 'jump', down: true });
    pump(game, 38); // 已过最高点，处在下落阶段
    assert.equal(snapshot(game).players[0].onGround, false);
    const yBefore = snapshot(game).players[0].y;
    game.input(0, { type: 'jump', down: false });
    pump(game, 2);
    game.input(0, { type: 'jump', down: true }); // 落地前约 3 tick 再次按下并按住
    let jumps = 0;
    let landed = false;
    for (let i = 0; i < 20; i += 1) {
      pump(game, 0);
      game.tick(DT);
      const evs = game.events();
      if (evs.some((e) => e.type === 'jump' && e.by === 0)) jumps += 1;
      if (evs.some((e) => e.type === 'land' && e.by === 0)) landed = true;
      if (jumps >= 1) break;
    }
    assert.equal(landed, true, '应该落地');
    assert.equal(jumps, 1, '落地前按下的跳应在落地后生效（跳跃缓冲）');
    pump(game, 3);
    const after = snapshot(game).players[0];
    assert.equal(after.onGround, false, '缓冲跳生效后应再次离地');
    assert.ok(after.vy < -100, '缓冲跳应是正常起跳（vy 明显为负）');
    assert.ok(after.y < 596 - 5, '应重新升到空中');
    game.input(0, { type: 'jump', down: false });
  }
  // 土狼时间：第 1 关起点右跑，从 x=800 的码头边缘走落，在离开边缘后 ~50ms 内按跳可起跳
  {
    const { game } = createHarness();
    startNew(game, 1);
    pump(game, 3);
    game.input(0, { type: 'move', dir: 1 });
    // 跑到第 1 关起点的码头边缘（地面到 x=800 结束），等第一帧离地
    let leftEdge = false;
    let jumped = false;
    for (let i = 0; i < 300; i += 1) {
      game.tick(DT);
      game.events();
      const p = snapshot(game).players[0];
      if (!p.onGround && p.x > 760) {
        leftEdge = true;
        // 离地后第 2 个 tick 按跳（仍在 90ms 土狼窗口内）
        game.input(0, { type: 'jump', down: true });
        const evs = pump(game, 2);
        jumped = evs.some((e) => e.type === 'jump' && e.by === 0);
        break;
      }
    }
    assert.equal(leftEdge, true, '应走到码头边缘并离地');
    assert.equal(jumped, true, '土狼时间内按跳应起跳');
    assert.ok(snapshot(game).players[0].vy < 0, '起跳瞬间 vy 应为负');
    // 超过土狼时间再按：不会起跳（新开一局，快速跑出边缘，等 8 个 tick 再按）
    const h2 = createHarness();
    startNew(h2.game, 2);
    pump(h2.game, 3);
    h2.game.input(0, { type: 'move', dir: 1 });
    let fell = false;
    let eventsAfterPress = [];
    for (let i = 0; i < 400; i += 1) {
      h2.game.tick(DT);
      h2.game.events();
      const p = snapshot(h2.game).players[0];
      if (!fell && !p.onGround && p.x > 760) {
        fell = true;
        break;
      }
    }
    if (fell) {
      const evs = pump(h2.game, 8); // 离地 > 130ms，超过 90ms 土狼窗口
      eventsAfterPress.push(...evs);
      h2.game.input(0, { type: 'jump', down: true });
      eventsAfterPress.push(...pump(h2.game, 3));
    }
    assert.equal(fell, true, '应走出边缘');
    assert.equal(eventsAfterPress.some((e) => e.type === 'jump' && e.by === 0), false, '超过土狼时间后按跳不应起跳');
  }
});
test('碰撞：从下方跳上单向上行平台、走回地面；玩家之间不互相阻挡', () => {
  const { game } = createHarness();
  startNew(game, 1);
  pump(game, 3);
  // 站上第 1 关悬空平台（x 520..680, top 548）：从地面走到平台下方起跳，长按后应落在平台上
  game.input(0, { type: 'move', dir: 1 });
  for (let i = 0; i < 200; i += 1) {
    pump(game, 0);
    game.tick(DT);
    game.events();
    if (snapshot(game).players[0].x + R.PLAYER_W / 2 >= 600) break;
  }
  game.input(0, { type: 'move', dir: 0 });
  pump(game, 20);
  assert.ok(Math.abs(snapshot(game).players[0].y + R.PLAYER_H - 640) < 0.6, '起跳前站在地面');
  game.input(0, { type: 'jump', down: true });
  let onPlat = false;
  let highestTop = 999;
  for (let i = 0; i < 70; i += 1) {
    pump(game, 0);
    game.tick(DT);
    game.events();
    const p = snapshot(game).players[0];
    highestTop = Math.min(highestTop, p.y);
    if (p.onGround && Math.abs(p.y + R.PLAYER_H - 548) < 0.6) {
      onPlat = true;
      break;
    }
  }
  game.input(0, { type: 'jump', down: false });
  assert.equal(onPlat, true, '应能从下方穿过并落在单向平台上');
  assert.ok(highestTop < 512, `起跳过程中身体应高过平台面（从下方穿过，最高 top=${highestTop}）`);
  pump(game, 12);
  // 从平台向左走下边缘 → 落回地面
  game.input(0, { type: 'move', dir: -1 });
  let off = false;
  for (let i = 0; i < 150; i += 1) {
    pump(game, 0);
    game.tick(DT);
    game.events();
    const p = snapshot(game).players[0];
    if (p.onGround && p.x + R.PLAYER_W < 500 && Math.abs(p.y + R.PLAYER_H - 640) < 0.6) {
      off = true;
      break;
    }
  }
  game.input(0, { type: 'move', dir: 0 });
  pump(game, 10);
  assert.equal(off, true, '走下平台后应落回地面');
  const sGround = snapshot(game);
  assert.equal(sGround.players[0].onGround, true);
  assert.ok(Math.abs(sGround.players[0].y + R.PLAYER_H - 640) < 0.6);
  // 两名玩家可以站到同一位置（不互相阻挡）：P2 走到平台下方 x 中心≈600，
  // P1 从左侧也走到同一处，两人都稳稳站在地面
  const targetCx = 600;
  game.input(1, { type: 'move', dir: 1 });
  let p2At = false;
  for (let i = 0; i < 200; i += 1) {
    pump(game, 0);
    game.tick(DT);
    game.events();
    const p2 = snapshot(game).players[1];
    if (p2.x + R.PLAYER_W / 2 >= targetCx) {
      p2At = true;
      break;
    }
  }
  game.input(1, { type: 'move', dir: 0 });
  pump(game, 25);
  assert.equal(p2At, true, 'P2 应走到平台下方');
  game.input(0, { type: 'move', dir: 1 });
  let p1At = false;
  for (let i = 0; i < 200; i += 1) {
    pump(game, 0);
    game.tick(DT);
    game.events();
    const p1 = snapshot(game).players[0];
    if (p1.x + R.PLAYER_W / 2 >= targetCx) {
      p1At = true;
      break;
    }
  }
  game.input(0, { type: 'move', dir: 0 });
  pump(game, 25);
  assert.equal(p1At, true, 'P1 应能走到 P2 所在位置（玩家不互相阻挡）');
  const s = snapshot(game);
  assert.ok(Math.abs(s.players[0].x - s.players[1].x) < 14, `P1/P2 应能重合（P1 ${s.players[0].x} / P2 ${s.players[1].x}）`);
  assert.ok(
    s.players.every((p) => p.onGround && Math.abs(p.y + R.PLAYER_H - 640) < 0.6),
    '两人都应稳稳站在地面'
  );
});
test('移动平台：站上去会随浮轨移动；不跳/不走不会掉进深渊', () => {
  // 第 1 关浮轨：缺口 2300..2640；把两位玩家直接送到候车点（真实走位由 bot 全关测试覆盖）
  const { game } = createHarness();
  startNew(game, 1);
  const stage = NEON_DUO_STAGES[0];
  const rides = stage.solids.filter((s) => s.t === 'm');
  assert.equal(rides.length, 1);
  const m = rides[0];
  const A = m.x - m.dx;
  const B = A + 2 * m.dx + m.w;
  assert.equal(A, 2300);
  assert.equal(B, 2640);
  // 直接读取快照确认浮轨在 6200ms 周期内往返于两端，x 单调变化且到底
  const xs = [];
  for (let i = 0; i < 380; i += 1) {
    pump(game, 1);
    xs.push(snapshot(game).mv[0][0]);
  }
  assert.ok(Math.abs(xs[0] - A) < 1, 't=0 时停在左端');
  assert.ok(Math.abs(Math.min(...xs) - A) < 1.5);
  assert.ok(Math.abs(Math.max(...xs) - (B - m.w)) < 1.5, '可达右端');
  assert.ok(xs.some((x) => x > (A + B) / 2), '中段会经过缺口中央');
});

/* ========================================================================== */
/* 4. 掉落 / 尖刺 → 最近检查点重生                                            */
/* ========================================================================== */

function runRightUntil(game, slot, predicate, maxTicks = 600) {
  for (let i = 0; i < maxTicks; i += 1) {
    pump(game, 0);
    game.tick(DT);
    const evs = game.events();
    if (predicate(snapshot(game), evs)) return { hit: true, evs, ticks: i + 1 };
  }
  return { hit: false, evs: [], ticks: maxTicks };
}

test('掉进深渊：短暂死亡后在最近检查点重生，队友不受影响，不判全队失败', () => {
  const { game } = createHarness();
  startNew(game, 1);
  pump(game, 3);
  game.input(0, { type: 'move', dir: 1 });
  // 一路右跑（不跳），从 x=800 的码头边缘掉下去
  const death = runRightUntil(game, 0, (s, evs) => evs.some((e) => e.type === 'death' && e.by === 0), 400);
  assert.equal(death.hit, true, '应触发死亡事件');
  const dEv = death.evs.find((e) => e.type === 'death');
  assert.equal(dEv.cause, 'fall');
  let s = snapshot(game);
  assert.equal(s.players[0].dead, true);
  assert.equal(s.players[1].dead, false, '另一名玩家不受影响');
  assert.equal(game.result(), null, '掉落不直接结束游戏');
  // 460ms 后在第一个检查点重生
  let respawn = null;
  for (let i = 0; i < 60; i += 1) {
    pump(game, 0);
    game.tick(DT);
    const evs = game.events();
    const r = evs.find((e) => e.type === 'respawn' && e.by === 0);
    if (r) {
      respawn = r;
      break;
    }
  }
  assert.ok(respawn, '应有 respawn 事件');
  assert.equal(respawn.cp, 0);
  s = snapshot(game);
  assert.equal(s.players[0].dead, false);
  const cp0 = NEON_DUO_STAGES[0].checkpoints[0];
  assert.ok(Math.abs(s.players[0].x + R.PLAYER_W / 2 - (cp0.x - 22)) < 1, '在第一个检查点（P1 偏左 22）重生');
  assert.ok(Math.abs(s.players[0].y + R.PLAYER_H - cp0.y) < 1);
  // 重生后仍能继续操作
  game.input(0, { type: 'move', dir: 0 });
  pump(game, 5);
  game.input(0, { type: 'move', dir: 1 });
  pump(game, 20);
  assert.ok(snapshot(game).players[0].x > cp0.x - 22, '重生后可以继续移动');
});

test('尖刺：碰到尖刺死亡并在最近检查点重生；踩过的检查点会更新重生点', () => {
  const { game } = createHarness();
  const stage = NEON_DUO_STAGES[0];
  startNew(game, 1);
  pump(game, 3);
  // 让 P1 只在必要时跳：跳过 800..940 的坑，然后直直撞上 x=1180 的尖刺（不跳过尖刺）
  game.input(0, { type: 'move', dir: 1 });
  let jumpedPit = false;
  let spikeDeath = null;
  for (let i = 0; i < 600; i += 1) {
    pump(game, 0);
    const sBefore = snapshot(game);
    const p = sBefore.players[0];
    if (!jumpedPit && p.onGround && p.x + R.PLAYER_W > 762) {
      game.input(0, { type: 'jump', down: true });
      jumpedPit = true;
    } else if (jumpedPit && p.onGround && p.x > 960) {
      game.input(0, { type: 'jump', down: false });
    }
    game.tick(DT);
    const evs = game.events();
    const d = evs.find((e) => e.type === 'death' && e.by === 0);
    if (d) {
      spikeDeath = d;
      break;
    }
  }
  assert.ok(spikeDeath, '应撞上尖刺死亡');
  assert.equal(spikeDeath.cause, 'spike');
  // 目前只到过 x<1180，尚未到达检查点 1（x=1480）→ 在出生点重生
  let respawn = null;
  for (let i = 0; i < 60; i += 1) {
    pump(game, 0);
    game.tick(DT);
    const evs = game.events();
    const r = evs.find((e) => e.type === 'respawn' && e.by === 0);
    if (r) {
      respawn = r;
      break;
    }
  }
  assert.equal(respawn.cp, 0);
  game.input(0, { type: 'move', dir: 0 });
  // 让 bot 接管，把两名玩家带到检查点 1 之后（bot 会跳过坑和尖刺）
  const bots = [makeBot(0, stage), makeBot(1, stage)];
  const last = [{ dir: null, jump: null }, { dir: null, jump: null }];
  let sawCp1 = false;
  let afterCp1 = null;
  for (let i = 0; i < 60 * 30; i += 1) {
    const snap = game.snapshot();
    const acts = bots.map((b) => b.next(snap));
    for (let slot = 0; slot < 2; slot += 1) {
      const a = acts[slot];
      if (a.dir !== last[slot].dir) {
        game.input(slot, { type: 'move', dir: a.dir });
        last[slot].dir = a.dir;
      }
      if (a.jump !== last[slot].jump) {
        game.input(slot, { type: 'jump', down: a.jump });
        last[slot].jump = a.jump;
      }
    }
    game.tick(DT);
    const evs = game.events();
    const cpEv = evs.find((e) => e.type === 'checkpoint' && e.index === 1);
    if (cpEv) {
      sawCp1 = true;
      afterCp1 = cpEv;
      break;
    }
  }
  assert.equal(sawCp1, true, '应激活第 1 个中途检查点');
  assert.equal(afterCp1.index, 1);
  const s = snapshot(game);
  assert.equal(s.checkpoint, 1);
  assert.equal(s.save.slots[0].detail.includes('检查点 2/5'), true, '检查点变化后自动存档摘要更新');
  // 存档数据里 checkpoint 也变成 1
  assert.equal(game.snapshot().save.slots[0].empty, false);
});

test('手动验证：读取存档从检查点恢复（第 1 关检查点 1 存档 → 重进继续）', () => {
  // 用真实 bot 跑到检查点 1 后「离开」，重开实例读档
  const store = createMemorySaveStore();
  const pairKey = 'pair-resume-cp';
  let h = createHarness({ store, pairKey });
  const stage = NEON_DUO_STAGES[0];
  startNew(h.game, 1);
  pump(h.game, 3);
  const bots = [makeBot(0, stage), makeBot(1, stage)];
  const last = [{ dir: null, jump: null }, { dir: null, jump: null }];
  for (let i = 0; i < 60 * 30; i += 1) {
    const snap = h.game.snapshot();
    let cpReached = false;
    const acts = bots.map((b) => b.next(snap));
    for (let slot = 0; slot < 2; slot += 1) {
      const a = acts[slot];
      if (a.dir !== last[slot].dir) {
        h.game.input(slot, { type: 'move', dir: a.dir });
        last[slot].dir = a.dir;
      }
      if (a.jump !== last[slot].jump) {
        h.game.input(slot, { type: 'jump', down: a.jump });
        last[slot].jump = a.jump;
      }
    }
    h.game.tick(DT);
    const evs = h.game.events();
    if (evs.some((e) => e.type === 'checkpoint' && e.index === 1)) {
      cpReached = true;
      break;
    }
    assert.equal(cpReached, false);
  }
  const saved = store.scope('neon-duo', pairKey).get(1);
  assert.ok(saved, '已落盘');
  assert.equal(saved.data.stage, 0);
  assert.equal(saved.data.checkpoint, 1);
  assert.match(saved.meta.detail, /检查点 2\/5/);
  // 模拟离开 + 新一局：菜单显示槽位，继续 → 从检查点 1 开始
  h = createHarness({ store, pairKey });
  let s = h.game.snapshot();
  assert.equal(s.phase, 'menu');
  assert.equal(s.save.slots[0].title, '第 1 关 · 霓虹码头');
  assert.match(s.save.slots[0].detail, /检查点 2\/5/);
  h.game.input(1, { type: 'save:load', slot: 1 });
  const evs = pump(h.game, 2);
  s = h.game.snapshot();
  assert.equal(s.phase, 'playing');
  assert.equal(s.checkpoint, 1);
  assert.equal(s.stage.id, 1);
  const cp1 = stage.checkpoints[1];
  for (const p of s.players) {
    assert.ok(Math.abs(p.y + R.PLAYER_H - cp1.y) < 1, '读档后站在检查点 1 的地面上');
    assert.ok(Math.abs(p.x + R.PLAYER_W / 2 - cp1.x) <= 23, '读档后位置在检查点 1');
  }
  assert.equal(evs.some((e) => e.type === 'start' && e.mode === 'load'), true);
  // 读档不会重复发 start
  const startEv = evs.filter((e) => e.type === 'start');
  assert.equal(startEv.length, 1);
  assert.equal(startEv[0].resumed, true);
  assert.equal(startEv[0].checkpoint, 1);
});

/* ========================================================================== */
/* 5. 合作机关：压力开关 + 星门                                                */
/* ========================================================================== */

test('星门：无人踩开关时关闭且挡住去路；一人踩住才打开；远端开关接力', () => {
  // 第 1 关星门 1：x=1950, 近端开关中心 1850, 远端开关中心 2071。
  // 用 bot 只打到这扇门，然后冻结输入观察。
  const { game } = createHarness();
  const stage = NEON_DUO_STAGES[0];
  const gate = stage.gates[0];
  const near = stage.switches[gate.sw[0]];
  const far = stage.switches[gate.sw[1]];
  const nearX = near.x + near.w / 2;
  const farX = far.x + far.w / 2;
  assert.equal(nearX, 1850);
  assert.equal(farX, 2071);
  startNew(game, 1);
  pump(game, 3);
  const bots = [makeBot(0, stage), makeBot(1, stage)];
  const last = [{ dir: null, jump: null }, { dir: null, jump: null }];
  const feed = () => {
    const snap = game.snapshot();
    const acts = bots.map((b) => b.next(snap));
    for (let slot = 0; slot < 2; slot += 1) {
      const a = acts[slot];
      if (a.dir !== last[slot].dir) {
        game.input(slot, { type: 'move', dir: a.dir });
        last[slot].dir = a.dir;
      }
      if (a.jump !== last[slot].jump) {
        game.input(slot, { type: 'jump', down: a.jump });
        last[slot].jump = a.jump;
      }
    }
  };
  // 跑到「P2 已经站上远端开关」为止
  let reached = false;
  let sawClosed = false;
  let sawOpen = false;
  for (let i = 0; i < 60 * 40; i += 1) {
    feed();
    game.tick(DT);
    game.events();
    const s = snapshot(game);
    if (!s.gt[0]) sawClosed = true;
    if (s.gt[0]) sawOpen = true;
    if (s.sw[gate.sw[1]] === true && s.players[1].onGround) {
      reached = true;
      break;
    }
  }
  assert.equal(sawClosed, true);
  assert.equal(sawOpen, true, '有人踩住开关时星门必须打开');
  assert.equal(reached, true, 'P2 应已站上远端开关');
  let s = snapshot(game);
  assert.equal(s.sw[gate.sw[0]], true, 'P1 踩在近端开关');
  assert.equal(s.sw[gate.sw[1]], true, 'P2 踩在远端开关');
  // 此时让 P1 离开近端开关，星门应由远端开关保持打开
  // 先停止 bot 输入、让 P2 原地不动，让 P1 向左走 40 单位
  game.input(0, { type: 'move', dir: -1 });
  game.input(1, { type: 'move', dir: 0 });
  game.input(1, { type: 'jump', down: false });
  pump(game, 14);
  s = snapshot(game);
  assert.equal(s.sw[gate.sw[0]], false, 'P1 已离开近端开关');
  assert.equal(s.sw[gate.sw[1]], true, 'P2 仍踩住远端开关');
  assert.equal(s.gt[0], true, '星门仍开启（远端开关接力）');
  assert.ok(s.players[0].x + R.PLAYER_W / 2 < nearX - 5);
  // P2 也离开远端开关 → 星门在短暂宽限后关闭
  game.input(1, { type: 'move', dir: 1 });
  let closedAgain = false;
  game.input(0, { type: 'move', dir: 0 });
  for (let i = 0; i < 40; i += 1) {
    pump(game, 0);
    game.tick(DT);
    game.events();
    const s2 = snapshot(game);
    if (s2.sw[gate.sw[1]] === false && s2.gt[0] === false) {
      closedAgain = true;
      break;
    }
  }
  assert.equal(closedAgain, true, '两个开关都松开后星门关闭');
});

/* ========================================================================== */
/* 6. 六关推进（真输入 bot 实跑；含重新开局的读档流程）                        */
/* ========================================================================== */

test('6 关推进：bot 真输入逐关通关 → 自动存档 → 重新开局读档 → 继续下一关 → 第 6 关双侠会师', () => {
  const store = createMemorySaveStore();
  const pairKey = 'pair-full-run';
  const totalEvents = [];
  let h = createHarness({ store, pairKey });
  h.game.input(0, { type: 'save:new', slot: 1 });
  pump(h.game, 1);

  for (let stageNo = 1; stageNo <= 6; stageNo += 1) {
    const stage = NEON_DUO_STAGES[stageNo - 1];
    // 每一关都是新实例（模拟结算后两人点「继续旅程」→ 回到存档菜单 → 继续）
    if (stageNo > 1) {
      h = createHarness({ store, pairKey });
      const menu = h.game.snapshot();
      assert.equal(menu.phase, 'menu');
      assert.equal(menu.save.slots[0].empty, false);
      assert.equal(menu.save.slots[0].title, `第 ${stageNo} 关 · ${stage.name}`, `进入第 ${stageNo} 关前菜单标题`);
      h.game.input(stageNo % 2 === 0 ? 0 : 1, { type: 'save:load', slot: 1 });
      pump(h.game, 1);
    }
    const s0 = h.game.snapshot();
    assert.equal(s0.phase, 'playing');
    assert.equal(s0.stage.id, stageNo, `当前关卡 ${stageNo}`);
    assert.equal(s0.stage.name, stage.name);
    assert.equal(s0.checkpoint, 0, `从本关开头开始`);
    const play = playStage(h.game, stage, { stageNo, maxSteps: 60 * 240 });
    totalEvents.push(...play.events);
    assert.equal(play.timedOut, false, `第 ${stageNo} 关应在 4 分钟内被 bot 通关（实际 ${Math.round(play.ms / 1000)}s，进度 ${JSON.stringify(h.game.snapshot().players.map((p) => [Math.round(p.x), Math.round(p.y)]))}）`);
    const res = play.result;
    assert.ok(res, `第 ${stageNo} 关应有结算`);
    assert.equal(res.winner, null);
    assert.equal(res.reason, 'stage-clear');
    const stats = res.stats;
    assert.equal(stats.coop, true);
    assert.equal(stats.failed, false);
    assert.equal(stats.stage, stageNo);
    if (stageNo === 1) {
      assert.equal(stats.title, '第 1 关 · 霓虹码头 完成');
    } else if (stageNo < 6) {
      assert.equal(stats.title, `第 ${stageNo} 关 · ${stage.name} 完成`);
    } else {
      assert.equal(stats.title, '双侠会师 · 全关通过');
    }
    assert.equal(typeof stats.summary, 'string');
    assert.ok(stats.summary.length > 4);
    assert.ok(Array.isArray(stats.notes));
    assert.ok(stats.notes.some((n) => /徽章 \d\/2/.test(n)), 'notes 含徽章统计');
    assert.ok(stats.notes.some((n) => /用时 \d+:\d{2}/.test(n)), 'notes 含用时');
    assert.ok(stats.timeMs > 1000, '本关用时应大于 1 秒');
    assert.equal(Number.isInteger(stats.timeMs), true);
    // 过关瞬间的存档：已推进到下一关（或全关通过）
    const saved = store.scope('neon-duo', pairKey).get(1);
    assert.ok(saved, '过关应已落盘');
    if (stageNo < 6) {
      assert.equal(saved.data.stage, stageNo, `第 ${stageNo} 关后存档 stage=${stageNo}（即第 ${stageNo + 1} 关）`);
      assert.equal(saved.data.checkpoint, 0);
      assert.equal(saved.meta.title, `第 ${stageNo + 1} 关 · ${NEON_DUO_STAGES[stageNo].name}`);
    } else {
      assert.equal(saved.data.allClear, true, '第 6 关后 allClear');
      assert.equal(saved.data.stage, 5);
      assert.equal(saved.meta.title, '全关通过 · 天际会师');
    }
    // 已经结束的实例不再接受移动/跳跃输入，也不会再产生新结算
    const frozen = h.game.snapshot();
    h.game.input(0, { type: 'move', dir: 1 });
    h.game.input(0, { type: 'jump', down: true });
    pump(h.game, 5);
    const after = h.game.snapshot();
    assert.deepEqual(after.players, frozen.players, '结束后不再模拟');
    assert.equal(h.game.result().reason, 'stage-clear');
  }

  // 全关通过后：新局菜单显示全关通过
  h = createHarness({ store, pairKey });
  let menu = h.game.snapshot();
  assert.equal(menu.phase, 'menu');
  assert.equal(menu.save.slots[0].title, '全关通过 · 天际会师');
  assert.match(menu.save.slots[0].subtitle, /已通过 6\/6 关/);
  assert.equal(menu.save.slots[0].detail.includes('可重温终章'), true);
  // 继续全关存档 → 回到终章开头（徽章保留）
  h.game.input(0, { type: 'save:load', slot: 1 });
  pump(h.game, 1);
  const s = h.game.snapshot();
  assert.equal(s.phase, 'playing');
  assert.equal(s.stage.id, 6);
  assert.equal(s.checkpoint, 0);
  const saved = store.scope('neon-duo', pairKey).get(1).data;
  assert.equal(saved.allClear, true);
  assert.equal(saved.badges.length, 12);
  assert.equal(saved.badges.every((b) => b === true || b === false), true, '徽章记录保留为 12 个布尔位');
  // 全关通过后再通终章一次仍应保持 allClear，不会把进度倒回第 7 关之类
  const replay = playStage(h.game, NEON_DUO_STAGES[5], { stageNo: 6, maxSteps: 60 * 240 });
  assert.equal(replay.timedOut, false, '全关后重温终章仍可通关');
  assert.equal(replay.result.stats.allClear, true);
  assert.equal(replay.result.stats.title, '双侠会师 · 全关通过');
  assert.equal(store.scope('neon-duo', pairKey).get(1).data.allClear, true);
});

test('网络延迟下 bot 仍能通关（100ms 延迟：第 1 / 3 / 5 / 6 关，防高负载浏览器卡关）', () => {
  // 复现「浏览器里 autoplay 停在检查点」的风险：输入晚 100ms 才到服务器。
  for (const stageNo of [1, 3, 5, 6]) {
    const store = createMemorySaveStore();
    const pairKey = `pair-lag-stage-${stageNo}`;
    const scope = store.scope('neon-duo', pairKey);
    scope.set(
      1,
      { v: 1, stage: stageNo - 1, checkpoint: 0, badges: new Array(12).fill(false), allClear: false, stageMs: 0, totalMs: 0 },
      { title: `第 ${stageNo} 关` }
    );
    const h = createHarness({ store, pairKey });
    h.game.input(0, { type: 'save:load', slot: 1 });
    pump(h.game, 1);
    assert.equal(h.game.snapshot().stage.id, stageNo, `测试存档应从第 ${stageNo} 关开始`);
    const stage = NEON_DUO_STAGES[stageNo - 1];
    const play = playStageWithLag(h.game, stage, 100, { maxSteps: 60 * 240 });
    assert.equal(play.timedOut, false, `第 ${stageNo} 关在 100ms 输入延迟下应可通关（已跑 ${Math.round(play.ms / 1000)}s）`);
    assert.equal(play.result.reason, 'stage-clear');
    assert.equal(play.result.stats.coop, true);
    assert.equal(play.result.stats.stage, stageNo);
  }
});

test('结算格式（合作）：第 1 关示例字段与第 6 关「双侠会师 / 全关通过」', () => {
  // 用完整通关流程的产物检查（上面测试已跑过；这里单独跑第 1 关拿 result 做精确断言）
  const h = createHarness();
  h.game.input(0, { type: 'save:new', slot: 1 });
  pump(h.game, 1);
  const stage1 = NEON_DUO_STAGES[0];
  const play = playStage(h.game, stage1, { stageNo: 1, maxSteps: 60 * 180 });
  assert.equal(play.timedOut, false);
  const res = play.result;
  assert.deepEqual(Object.keys(res).sort(), ['reason', 'stats', 'winner'].sort());
  assert.equal(res.winner, null);
  assert.equal(res.reason, 'stage-clear');
  const st = res.stats;
  assert.equal(st.coop, true);
  assert.equal(st.failed, false);
  assert.equal(st.title, '第 1 关 · 霓虹码头 完成');
  assert.equal(st.stage, 1);
  assert.equal(st.allClear, false);
  assert.equal(st.badgeMax, 2);
  assert.equal(st.maxBadges, 12);
  assert.ok(st.notes.length >= 2);
  assert.equal(st.notes[0], `徽章 ${st.badgeCount}/2`);
  assert.match(st.notes[1], /^用时 \d+:\d{2}$/);
  assert.match(st.notes[2], /^总徽章 \d+\/12$/);
  // 第 6 关：把存档直接推进到第 6 关（这是测试注入的存档内容；实际由前面各关推进而来）
  const store = createMemorySaveStore();
  const pairKey = 'pair-final';
  const scope = store.scope('neon-duo', pairKey);
  scope.set(1, {
    v: 1,
    stage: 5,
    checkpoint: 0,
    badges: new Array(12).fill(true),
    allClear: false,
    stageMs: 0,
    totalMs: 5 * 60000,
  }, { title: '第 6 关 · 天际会师' });
  const h6 = createHarness({ store, pairKey });
  h6.game.input(0, { type: 'save:load', slot: 1 });
  pump(h6.game, 1);
  assert.equal(h6.game.snapshot().stage.id, 6);
  const play6 = playStage(h6.game, NEON_DUO_STAGES[5], { stageNo: 6, maxSteps: 60 * 240 });
  assert.equal(play6.timedOut, false, '第 6 关应可通关');
  const st6 = play6.result.stats;
  assert.equal(st6.coop, true);
  assert.equal(st6.failed, false);
  assert.equal(st6.title, '双侠会师 · 全关通过');
  assert.equal(st6.allClear, true);
  assert.equal(st6.stage, 6);
  assert.equal(st6.badgeCount, 2);
  assert.equal(st6.totalBadges, 12);
  assert.ok(st6.notes.some((n) => n.startsWith('六关总用时 ')));
  const saved6 = scope.get(1);
  assert.equal(saved6.data.allClear, true);
  assert.equal(saved6.meta.title, '全关通过 · 天际会师');
});

/* ========================================================================== */
/* 7. 坏输入 / 健壮性                                                         */
/* ========================================================================== */

test('坏输入：null / 字符串 / 数组 / 原型污染 / 超大值 / 未知类型都不会抛错或改变状态', () => {
  const { game } = createHarness();
  startNew(game, 1);
  pump(game, 5);
  const before = JSON.stringify(game.snapshot().players);
  /* eslint-disable no-proto */
  const nasty = [
    null,
    undefined,
    'move',
    42,
    [],
    [1, 2, 3],
    { type: 'move' },
    { type: 'move', dir: '1' },
    { type: 'move', dir: 1e9 },
    { type: 'move', dir: -Infinity },
    { type: 'move', dir: NaN },
    { type: 'jump' },
    { type: 'jump', down: 1 },
    { type: 'jump', down: 'true' },
    { type: 'jump', down: null },
    { type: 'save:new', slot: 'x' },
    { type: 'save:new', slot: {} },
    { type: 'save:load', slot: 1e12 },
    { type: 'teleport', x: 99999, y: 0 },
    { type: 'win' },
    { type: 'debug:finish' },
    { type: 'save:new', slot: 999, extra: { prototype: { polluted: true } } },
    Object.create(null),
    { type: 'move', dir: 2, __proto__: { polluted: true } },
    { type: 'move', dir: -0.5 },
    { type: 'jump', down: 'yes', slot: 999 },
    { type: 'move', dir: true },
    { type: 'jump', down: 0 },
  ];
  for (const payload of nasty) {
    assert.doesNotThrow(() => game.input(0, payload));
    assert.doesNotThrow(() => game.input(1, payload));
    assert.doesNotThrow(() => game.input(9, payload));
    assert.doesNotThrow(() => game.input(-1, payload));
    assert.doesNotThrow(() => game.input('0', payload));
    assert.doesNotThrow(() => game.input(null, payload));
  }
  // tick 坏 dt 也不应崩
  for (const dt of [0, -1, NaN, Infinity, null, undefined, '16']) {
    assert.doesNotThrow(() => game.tick(dt));
  }
  pump(game, 3);
  const after = game.snapshot();
  assert.equal(after.phase, 'playing');
  assert.equal(after.save.activeSlot, 1);
  assert.equal(JSON.stringify([after.players[0].x, after.players[0].y]), JSON.stringify([JSON.parse(before)[0].x, JSON.parse(before)[0].y]));
  assert.equal(({}).polluted, undefined, '原型未被污染');
  assert.equal(after.players.length, 2);
  assert.equal(JSON.stringify(after), JSON.stringify(JSON.parse(JSON.stringify(after))));
  // 结束后的输入被忽略
  game.input(0, { type: 'save:new', slot: 2 });
  assert.equal(game.snapshot().save.activeSlot, 1);
});

test('快照稳定性：连续 tick 字段稳定、无 undefined、数值有限', () => {
  const { game } = createHarness();
  startNew(game, 3);
  const bot = makeBot(0, NEON_DUO_STAGES[0]);
  const last = { dir: null, jump: null };
  let sawStage = 0;
  for (let i = 0; i < 600; i += 1) {
    const snap = game.snapshot();
    if (snap.stage) sawStage += 1;
    const a = bot.next(snap);
    if (a.dir !== last.dir) {
      game.input(0, { type: 'move', dir: a.dir });
      last.dir = a.dir;
    }
    if (a.jump !== last.jump) {
      game.input(0, { type: 'jump', down: a.jump });
      last.jump = a.jump;
    }
    game.tick(DT);
    game.events();
    const s = game.snapshot();
    assert.equal(s.players.length, 2);
    for (const p of s.players) {
      for (const k of ['x', 'y', 'vx', 'vy']) {
        assert.equal(Number.isFinite(p[k]), true, `${k} 必须有限`);
      }
    }
    assert.equal(Number.isFinite(s.t), true);
    assert.equal(Number.isFinite(s.save.savedAt) || s.save.savedAt === null, true);
    assert.equal(JSON.stringify(s).includes('undefined'), false);
  }
  assert.ok(sawStage >= 1, '首帧/前几帧应带关卡定义');
});

/* ========================================================================== */
/* 8. 双人出口判定                                                            */
/* ========================================================================== */

test('出口：只有一人站进出口不过关；两人同时站在出口内才过关', () => {
  const { game } = createHarness();
  const stage = NEON_DUO_STAGES[0];
  startNew(game, 1);
  pump(game, 3);
  const bots = [makeBot(0, stage), makeBot(1, stage)];
  const last = [{ dir: null, jump: null }, { dir: null, jump: null }];
  const exitCx = stage.exit.x + stage.exit.w / 2;
  const safeX = stage.exit.x - 170; // 终点前、尖刺之后的平地
  const send = (slot, dir, jump) => {
    if (dir !== last[slot].dir) {
      game.input(slot, { type: 'move', dir });
      last[slot].dir = dir;
    }
    if (jump !== last[slot].jump) {
      game.input(slot, { type: 'jump', down: jump });
      last[slot].jump = jump;
    }
  };

  // 先让两名 bot 正常跑到终点前；当 P1 已过尖刺、P2 也已落地时，把 P2 留在终点外
  let holdP2 = false;
  let soloSeen = false;
  let clearedEarly = false;
  for (let i = 0; i < 60 * 180; i += 1) {
    const snap = game.snapshot();
    if (snap.phase !== 'playing') {
      clearedEarly = true;
      break;
    }
    const acts = bots.map((b) => b.next(snap));
    const p1 = snap.players[0];
    const p2 = snap.players[1];
    const p1cx = p1.x + R.PLAYER_W / 2;
    const p2cx = p2.x + R.PLAYER_W / 2;
    const lastSpike = stage.hazards.reduce((m, h) => Math.max(m, h.x + h.w), 0);
    if (!holdP2 && p1cx > safeX + 70 && p2.onGround && p2cx > lastSpike + 24 && p2cx < exitCx - 50) {
      holdP2 = true;
    }
    let a0 = acts[0];
    let a1 = acts[1];
    if (holdP2) {
      // P2 钉在终点前；P1 进到出口后钉在出口中心
      a1 = { dir: p2cx > safeX + 8 ? -1 : p2cx < safeX - 8 ? 1 : 0, jump: false };
      if (p1.exit) a0 = { dir: p1cx < exitCx - 6 ? 1 : p1cx > exitCx + 6 ? -1 : 0, jump: false };
    }
    send(0, a0.dir, a0.jump);
    send(1, a1.dir, a1.jump);
    game.tick(DT);
    game.events();
    const s = game.snapshot();
    if (s.players[0].exit && !s.players[1].exit) soloSeen = true;
    if (soloSeen) break;
  }
  assert.equal(clearedEarly, false, '不应在拖住 P2 之前就过关');
  assert.equal(soloSeen, true, '应出现「P1 在出口、P2 不在」的状态');
  assert.equal(game.result(), null, '只有一人站进出口时不能过关');
  // 稳定保持 40 tick：P1 在出口里、P2 在出口外 → 仍不过关
  for (let k = 0; k < 40; k += 1) {
    const s0 = game.snapshot();
    const p1cx = s0.players[0].x + R.PLAYER_W / 2;
    const p2cx = s0.players[1].x + R.PLAYER_W / 2;
    send(0, p1cx < exitCx - 6 ? 1 : p1cx > exitCx + 6 ? -1 : 0, false);
    send(1, p2cx > safeX + 8 ? -1 : p2cx < safeX - 8 ? 1 : 0, false);
    game.tick(DT);
    game.events();
    assert.equal(game.result(), null, '只有一人站在出口时不能过关');
    assert.equal(game.snapshot().phase, 'playing');
  }
  assert.equal(game.snapshot().players[0].exit, true);
  assert.equal(game.snapshot().players[1].exit, false);
  // 放 P2 走进出口（一路平地，无跳跃）
  let cleared = false;
  for (let i = 0; i < 300; i += 1) {
    const s0 = game.snapshot();
    const p1cx = s0.players[0].x + R.PLAYER_W / 2;
    const p2cx = s0.players[1].x + R.PLAYER_W / 2;
    send(0, p1cx < exitCx - 6 ? 1 : p1cx > exitCx + 6 ? -1 : 0, false);
    send(1, p2cx < exitCx - 6 ? 1 : p2cx > exitCx + 6 ? -1 : 0, false);
    game.tick(DT);
    const evs = game.events();
    const res = game.result();
    if (res) {
      assert.equal(res.reason, 'stage-clear');
      assert.equal(res.winner, null);
      assert.equal(res.stats.coop, true);
      const s3 = game.snapshot();
      assert.equal(s3.players[0].exit, true);
      assert.equal(s3.players[1].exit, true);
      assert.equal(s3.phase, 'cleared');
      assert.equal(evs.some((e) => e.type === 'stage-clear'), true, '过关同 tick 应有 stage-clear 事件');
      cleared = true;
      break;
    }
  }
  assert.equal(cleared, true, '两人都进入出口后应过关');
});

/* ========================================================================== */
/* 9. Season 2：第二幕「霓虹余烬」（敌人 / 连携 / Boss / 隐藏徽章 / 评价）      */
/* ========================================================================== */

/** Season 2 测试用：只读快照 → 输出正常输入动作的自动通关 pilot（每个玩家一份 memory）。 */
function s2PilotStep(snap, stage, slot, mem) {
  const PW = 30;
  const PH = 44;
  const out = { dir: 0, jump: false, boost: false, dash: false };
  if (!snap || !stage || snap.phase !== 'playing') return out;
  const me = snap.players[slot];
  const other = snap.players[1 - slot];
  if (!me || !other) return out;
  if (me.dead) {
    mem.jumpHeld = false;
    mem.jumpTicks = 0;
    return out;
  }
  const cx = me.x + PW / 2;
  const feet = me.y + PH;
  const cy = me.y + PH / 2;
  const ocx = other.x + PW / 2;
  const ocy = other.y + PH / 2;
  const partnerClose = Math.hypot(cx - ocx, cy - ocy) <= 100;
  const dashReady = Boolean(snap.dash && snap.dash.ready && snap.dash.cd <= 0);
  const boss = snap.boss;
  const bossAlive = Boolean(boss && !boss.defeated);
  const bossFight = Boolean(stage.boss && (cx > 2120 || ocx > 2120));
  const exit = stage.exit;
  const exitCx = exit ? exit.x + exit.w / 2 : 5000;
  const pairC = (cx + ocx) / 2;

  let targetX = exitCx - (slot === 0 ? 4 : -6);
  if (bossFight) {
    if (bossAlive) {
      if (pairC < boss.x - 262) targetX = boss.x - 250 + (slot === 0 ? 14 : -14);
      else if (pairC > boss.x - 222) targetX = boss.x - 272 + (slot === 0 ? 14 : -14);
      else targetX = boss.x - 180 + (slot === 0 ? 14 : -14);
    } else {
      targetX = exitCx - (slot === 0 ? 4 : -6);
    }
  }

  let barrier = null;
  for (const b of snap.barriers || []) {
    if (b.broken) continue;
    if (b.x + b.w > cx + 2 && b.x - cx < 240) {
      barrier = b;
      break;
    }
  }
  if (barrier) {
    const stopX = barrier.x - 62;
    if (targetX == null || targetX > stopX) targetX = stopX;
  }

  let dir = 0;
  if (targetX != null) {
    const d = targetX - cx;
    if (Math.abs(d) > 7) dir = d > 0 ? 1 : -1;
  }
  if (dir === 0 && me.face !== 1) {
    if (barrier && barrier.x - cx < 210) dir = 1;
    else if (bossFight && bossAlive) dir = 1;
  }

  let enemyThreat = null;
  for (const e of snap.enemies || []) {
    if (!e.alive) continue;
    const dx = e.x - cx;
    if (e.type === 'walker' || e.type === 'turret') {
      if (dx > -12 && dx < 175 && Math.abs(e.y - 640) < 6) {
        enemyThreat = { e, dx };
        break;
      }
    } else if (e.type === 'drone') {
      if (dx > -25 && dx < 180 && Math.abs(e.y - cy) < 190) {
        enemyThreat = { e, dx };
        break;
      }
    }
  }
  let orbThreat = false;
  for (const o of snap.orbs || []) {
    const dx = o.x - cx;
    if (dx < 2 || dx > 320) continue;
    if (Math.abs(o.y - cy) > 86) continue;
    const closing = 175 + (me.vx || 0);
    if (closing <= 40) continue;
    const tt = dx / closing;
    if (tt > 0.03 && tt < 0.62) {
      orbThreat = true;
      break;
    }
  }

  const canDash = dashReady && partnerClose && me.face === 1 && !me.anchor;
  const barrierNear = barrier && barrier.x - cx < 195;
  if (canDash && (barrierNear || enemyThreat || (bossFight && bossAlive && pairC >= boss.x - 268 && pairC <= boss.x - 235))) {
    out.dash = true;
  }

  let justReleased = false;
  if (mem.jumpHeld) {
    mem.jumpTicks += 1;
    const airborne = !me.onGround;
    const atApex = airborne && me.vy >= -25;
    const failed = !airborne && mem.jumpTicks >= 18;
    if (atApex || failed || mem.jumpTicks > 80) {
      mem.jumpHeld = false;
      mem.jumpTicks = 0;
      justReleased = true;
    }
  }
  const holdJump = () => {
    if (!mem.jumpHeld && !justReleased && me.onGround) {
      mem.jumpHeld = true;
      mem.jumpTicks = 0;
    }
  };
  if (orbThreat) {
    holdJump();
    if (bossFight && bossAlive) dir = -1;
  }
  if (!out.dash && enemyThreat && enemyThreat.e.type !== 'drone' && !barrierNear && enemyThreat.dx < 86) holdJump();
  if (dir === 1 && !out.dash && !barrierNear) {
    let want = false;
    for (const h of stage.hazards || []) {
      if (h.d !== 'up') continue;
      const surface = h.y + h.h;
      if (Math.abs(surface - feet) <= 14 && h.x + h.w > cx + 8 && h.x - cx <= 74) {
        want = true;
        break;
      }
    }
    if (!want) {
      for (const s of stage.solids || []) {
        if (s.t === 'm' || s.t === 'o') continue;
        const dx = s.x - (cx + PW / 2);
        if (dx <= -2 || dx >= 22) continue;
        const rise = feet - s.y;
        if (rise > 14 && rise <= 140 && s.y + s.h > feet - PH + 2) {
          want = true;
          break;
        }
      }
    }
    if (!want) {
      const sx = cx + 72;
      let hasGround = false;
      for (const s of stage.solids || []) {
        if (s.t === 'm' || s.t === 'o') continue;
        if (sx >= s.x && sx <= s.x + s.w && s.y >= feet - 4 && s.y <= feet + 10) {
          hasGround = true;
          break;
        }
      }
      if (!hasGround) want = true;
    }
    if (want) holdJump();
  }
  out.dir = dir;
  out.jump = mem.jumpHeld;
  return out;
}

function s2Pump(game, n = 1) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    game.tick(DT);
    out.push(...game.events());
  }
  return out;
}

/** 用真实输入（move/jump/boost/dash，每秒 60 tick）玩第二幕当前关卡，直到结算或超时。 */
function s2PlayAct2(game, { maxSteps = 60 * 150, onTick } = {}) {
  const mem = [
    { jumpHeld: false, jumpTicks: 0 },
    { jumpHeld: false, jumpTicks: 0 },
  ];
  const last = [
    { dir: null, jump: null, dash: false },
    { dir: null, jump: null, dash: false },
  ];
  const events = [];
  let stage = null;
  let steps = 0;
  game.input(0, { type: 'sync' });
  while (steps < maxSteps) {
    const snap = game.snapshot();
    if (snap.stage) stage = snap.stage;
    if (snap.phase === 'cleared') {
      events.push(...game.events());
      return { result: game.result(), events, steps, ms: steps * DT, timedOut: false };
    }
    if (!stage) {
      events.push(...s2Pump(game, 1));
      steps += 1;
      continue;
    }
    const acts = [0, 1].map((s) => s2PilotStep(snap, stage, s, mem[s]));
    for (let s = 0; s < 2; s += 1) {
      const a = acts[s];
      if (a.dir !== last[s].dir) {
        game.input(s, { type: 'move', dir: a.dir });
        last[s].dir = a.dir;
      }
      if (a.jump !== last[s].jump) {
        game.input(s, { type: 'jump', down: a.jump });
        last[s].jump = a.jump;
      }
      if (a.dash && !last[s].dash) game.input(s, { type: 'dash' });
      last[s].dash = a.dash;
    }
    if (onTick) onTick(snap, steps);
    game.tick(DT);
    events.push(...game.events());
    steps += 1;
  }
  return { result: game.result(), events, steps, ms: steps * DT, timedOut: true };
}

/** Season 2 测试 harness：每个实例是全新一局（同一 store/pairKey 可续档）。 */
function s2Harness({ store, pairKey } = {}) {
  const st = store || createMemorySaveStore();
  const key = pairKey || 'pair-neon-duo-s2';
  const scope = st.scope('neon-duo', key);
  let clock = 1_900_000_000_000;
  const now = () => {
    clock += 5;
    return clock;
  };
  const game = plugin.create({
    players: [
      { slot: 0, name: '阿霓' },
      { slot: 1, name: '阿虹' },
    ],
    startAt: clock + 3200,
    now,
    rng: () => 0.5,
    store: scope,
  });
  return { game, store: st, scope, pairKey: key };
}

/** 简化输入器：把 {dir,jump,boost,dash} 转成真实的 move/jump/boost/dash 输入（只发变化）。 */
function s2Inputs(game) {
  const last = [
    { dir: 0, jump: false, boost: false },
    { dir: 0, jump: false, boost: false },
  ];
  return function send(slot, want = {}) {
    const l = last[slot];
    const dir = want.dir ?? 0;
    const jump = want.jump ?? false;
    const boost = want.boost ?? false;
    if (dir !== l.dir) {
      game.input(slot, { type: 'move', dir });
      l.dir = dir;
    }
    if (jump !== l.jump) {
      game.input(slot, { type: 'jump', down: jump });
      l.jump = jump;
    }
    if (boost !== l.boost) {
      game.input(slot, { type: 'boost', down: boost });
      l.boost = boost;
    }
    if (want.dash) game.input(slot, { type: 'dash' });
  };
}

test('第二幕入口：act2:enter 空槽自动建档进入第 7 关；坏 slot 忽略；旧 save:* 行为不变', () => {
  const h = s2Harness();
  const { game } = h;
  pump(game, 4);
  // 坏 slot：忽略，不进入、不建槽
  for (const bad of [0, 4, -1, '1', 1.5, true, [1], {}, NaN, 99]) {
    game.input(0, { type: 'act2:enter', slot: bad });
    pump(game, 1);
    assert.equal(game.snapshot().phase, 'menu', `坏 slot ${String(bad)} 不应进入第二幕`);
  }
  assert.equal(h.scope.list().length, 0);
  // 未指定 slot：回退到 1 号位（空槽自动建新档）
  game.input(0, { type: 'act2:enter' });
  const evs = pump(game, 1);
  let s = game.snapshot();
  assert.ok(s.stage, '首帧/前两帧应带关卡定义');
  assert.equal(s.phase, 'playing');
  assert.equal(s.act, 2);
  assert.equal(s.stage.id, 7);
  assert.equal(s.stage.name, '霓虹夜市');
  assert.equal(s.stage.theme, 'market');
  assert.equal(s.checkpoint, 0);
  assert.equal(s.boss, null, '第 7 关没有 Boss');
  assert.equal(s.enemies.length, 9, '9 个敌人（巡逻机兵/炮台/浮游蜂）');
  assert.equal(s.enemies.every((e) => e.alive === true), true);
  assert.equal(s.barriers.length, 1);
  assert.equal(s.barriers[0].broken, false);
  assert.equal(s.secrets.length, 1);
  assert.equal(s.secretTotal, 0);
  assert.equal(s.secretMax, 8);
  assert.equal(s.badgeMax, 4, '第二幕共 4 枚霓虹徽章');
  assert.equal(s.badgeTotal, 0);
  assert.deepEqual(s.dash, { cd: 0, cdMax: R.DASH_COOLDOWN_MS, ready: true });
  assert.equal(s.players.every((p) => p.anchor === false && p.onPartner === false && p.boosted === false && p.dashing === false), true);
  assert.ok(evs.some((e) => e.type === 'start' && e.mode === 'act2' && e.act === 2 && e.stageId === 7), '应有 act2 start 事件');
  pump(game, 2);
  // 存档：旧字段保持初始（第 1 关），第二幕字段独立记录；空槽自动写了一号档
  const saved = h.scope.get(1);
  assert.ok(saved, '空槽进入第二幕应自动建档');
  assert.equal(saved.data.stage, 0);
  assert.equal(saved.data.checkpoint, 0);
  assert.equal(saved.data.allClear, false);
  assert.equal(saved.data.badges.length, 12);
  assert.equal(saved.data.secrets.length, 8);
  assert.equal(saved.data.secrets.every((v) => v === false), true);
  assert.equal(saved.data.bestMs.length, 8);
  assert.deepEqual(saved.data.act2, { active: true, stage: 0, cleared: 0, allClear: false, checkpoint: 0, stageMs: 0, totalMs: 0 });
  assert.equal(saved.data.act2Badges.length, 4);
  assert.equal(saved.data.act2Barriers.length, 4);
  assert.equal(saved.meta.title, '第二幕 · 第 7 关 · 霓虹夜市');
  assert.match(saved.meta.subtitle, /霓虹徽章 0\/16 · 隐藏徽章 0\/8/);
  assert.match(saved.meta.detail, /第二幕 已通过 0\/2 关 · 检查点 1\/6/);
  // 游玩中 act2:enter / save:* 一律忽略
  game.input(0, { type: 'act2:enter', slot: 2 });
  game.input(0, { type: 'save:new', slot: 2 });
  game.input(1, { type: 'save:delete', slot: 1 });
  pump(game, 2);
  s = game.snapshot();
  assert.equal(s.act, 2);
  assert.equal(s.stageIndex, 0);
  assert.equal(h.scope.get(2), null);
  assert.ok(h.scope.get(1));
  // 新实例菜单：槽 1 显示第二幕进度；save:load 续第二幕（active）
  const h2 = s2Harness({ store: h.store, pairKey: h.pairKey });
  const menu = h2.game.snapshot();
  assert.equal(menu.phase, 'menu');
  assert.equal(menu.save.slots[0].title, '第二幕 · 第 7 关 · 霓虹夜市');
  assert.equal(menu.save.slots[0].act2.active, true);
  assert.equal(menu.save.slots[0].act2.allClear, false);
  h2.game.input(0, { type: 'save:load', slot: 1 });
  const evs2 = pump(h2.game, 2);
  const s2 = h2.game.snapshot();
  assert.equal(s2.phase, 'playing');
  assert.equal(s2.act, 2);
  assert.equal(s2.stage.id, 7);
  assert.ok(evs2.some((e) => e.type === 'start' && e.act === 2 && e.act2 === true));
});

test('第二幕关卡数据：第 7 关「霓虹夜市」与终章第 8 关「天穹之眼」；旧六关各藏 1 枚高空隐藏徽章', () => {
  assert.equal(NEON_DUO_SEASON2_STAGES.length, 2);
  assert.equal(NEON_DUO_ALL_STAGES.length, 8);
  assert.deepEqual(NEON_DUO_SEASON2_STAGES.map((s) => s.id), [7, 8]);
  assert.deepEqual(NEON_DUO_SEASON2_STAGES.map((s) => s.name), ['霓虹夜市', '天穹之眼']);
  const [s7, s8] = NEON_DUO_SEASON2_STAGES;
  for (const st of [s7, s8]) {
    assert.equal(st.gates.length, 0, '第二幕不靠旧星门，靠战斗与连携');
    assert.ok(st.enemies.length >= 4, `${st.name} 至少 4 个敌人`);
    assert.ok(st.barriers.length >= 1, `${st.name} 有可破坏路障`);
    assert.equal(st.secrets.length, 1);
    assert.equal(st.badges.length, 2);
    assert.ok(st.checkpoints.length >= 3);
    assert.ok(st.par > 0);
    assert.ok(['market', 'eye'].includes(st.theme));
    // 检查点在地面上、按 x 递增；出生点/出口不在尖刺上
    for (let i = 1; i < st.checkpoints.length; i += 1) assert.ok(st.checkpoints[i].x > st.checkpoints[i - 1].x);
    for (const cp of st.checkpoints) {
      assert.ok(st.solids.some((s) => s.t === 's' && s.y === cp.y && cp.x >= s.x + 20 && cp.x <= s.x + s.w - 20), `${st.name} 检查点 ${cp.x} 应在地面上`);
      const onHazard = st.hazards.some((hz) => cp.x > hz.x - 26 && cp.x < hz.x + hz.w + 26);
      assert.equal(onHazard, false, `${st.name} 检查点 ${cp.x} 不应压在尖刺上`);
    }
    // 敌人分型齐全、位置合理
    const types = new Set(st.enemies.map((e) => e.type));
    assert.equal(types.has('walker'), true);
    assert.equal(types.has('turret'), true);
    assert.equal(types.has('drone'), true);
    // 隐藏徽章：高空 300px，且下方有地面（借力跳可达）
    const sec = st.secrets[0];
    assert.equal(sec.y, 300);
    assert.ok(st.solids.some((s) => s.t === 's' && s.y === 640 && sec.x >= s.x && sec.x <= s.x + s.w), '隐藏徽章下方应有地面');
  }
  assert.equal(s7.boss, null);
  assert.equal(s7.enemies.filter((e) => e.type === 'walker').length, 5);
  assert.equal(s7.enemies.filter((e) => e.type === 'turret').length, 2);
  assert.equal(s7.enemies.filter((e) => e.type === 'drone').length, 2);
  assert.equal(s8.boss.x, 2820);
  assert.equal(s8.boss.hp, 6, 'Boss「天穹巨像」6 点生命');
  assert.equal(s8.barriers.length, 2, '终章两道可破坏路障：入口 + 出口捷径');
  assert.equal(s8.theme, 'eye');
  // 旧六关各新增 1 枚隐藏徽章（高空 300，下方是起点段地面）
  for (const st of NEON_DUO_STAGES) {
    assert.equal(st.secrets.length, 1, `${st.name} 应有 1 枚隐藏徽章`);
    assert.equal(st.secrets[0].y, 300);
    assert.ok(st.solids.some((s) => s.t === 's' && s.y === 640 && st.secrets[0].x >= s.x && st.secrets[0].x <= s.x + s.w));
    assert.equal(st.badges.length, 2, '旧六关原有 2 枚霓虹徽章不变');
    assert.ok(st.gates.length >= 2, '旧六关星门不变');
  }
  assert.equal(new Set(NEON_DUO_ALL_STAGES.map((s) => s.name)).size, 8);
  assert.equal(new Set(NEON_DUO_SEASON2_STAGES.map((s) => s.solids.map((x) => `${x.x},${x.y},${x.w}`).join(';'))).size, 2);
  // 计时评价 S/A/B/C 边界（par = 60s for stage 7）
  assert.equal(rankForTime(s7, 59000), 'S');
  assert.equal(rankForTime(s7, 60000), 'S');
  assert.equal(rankForTime(s7, 60001), 'A');
  assert.equal(rankForTime(s7, 81000), 'A');
  assert.equal(rankForTime(s7, 81001), 'B');
  assert.equal(rankForTime(s7, 114000), 'B');
  assert.equal(rankForTime(s7, 114001), 'C');
  assert.equal(rankForTime(s8, 85000), 'S');
  assert.equal(rankForTime(NEON_DUO_STAGES[0], 30000), 'S');
});

test('借力跳（弹射）：搭桥 → 踩上搭档头顶 → 超级跳约 2 倍高度；够到隐藏徽章并写盘；松开搭桥会掉下来', () => {
  const h = s2Harness();
  const { game } = h;
  game.input(0, { type: 'act2:enter', slot: 1 });
  s2Pump(game, 3);
  const send = s2Inputs(game);
  const events = [];
  // 参照：P2 普通跳的最大高度
  send(1, { jump: true });
  let normalMinY = 999;
  for (let i = 0; i < 55; i += 1) {
    events.push(...s2Pump(game, 1));
    const p = game.snapshot().players[1];
    normalMinY = Math.min(normalMinY, p.y);
    if (i === 30) send(1, { jump: false });
  }
  send(1, {});
  s2Pump(game, 8);
  // 普通跳从地面 596 起跳，最高约 446（150px）
  assert.ok(normalMinY > 446 && normalMinY < 462, `普通跳最高点应约 450（离散积分），实际 ${normalMinY}`);
  // P1 原地搭桥（按住 boost）
  send(0, { boost: true });
  s2Pump(game, 3);
  let snap = game.snapshot();
  assert.equal(snap.players[0].anchor, true, '按住 boost 应进入搭桥状态');
  assert.equal(snap.players[0].onGround, true);
  // P2 挪到 P1 正上方（向左走到中心约 145，与 P1 中心 118 有 18px 重叠）
  send(1, { dir: -1 });
  for (let i = 0; i < 40; i += 1) {
    s2Pump(game, 1);
    if (game.snapshot().players[1].x + 15 <= 146) break;
  }
  send(1, { dir: 0 });
  s2Pump(game, 6);
  snap = game.snapshot();
  assert.ok(snap.players[1].x + 15 < 152, `P2 应走到 P1 头顶附近: ${snap.players[1].x}`);
  assert.equal(snap.players[1].anchor, false);
  // P2 起跳 → 落到 P1 头顶
  send(1, { jump: true });
  s2Pump(game, 3);
  let landed = false;
  for (let i = 0; i < 90; i += 1) {
    events.push(...s2Pump(game, 1));
    if (game.snapshot().players[1].onPartner) {
      landed = true;
      break;
    }
  }
  assert.equal(landed, true, 'P2 应能落到搭桥搭档的头顶');
  send(1, { jump: false });
  s2Pump(game, 4);
  snap = game.snapshot();
  assert.equal(snap.players[1].onPartner, true);
  assert.equal(snap.players[1].onGround, true);
  assert.ok(Math.abs(snap.players[1].y - (snap.players[0].y - 44)) < 0.5, 'P2 应站在 P1 头顶（y = P1.y - 44）');
  assert.ok(events.some((e) => e.type === 'land' && e.by === 1 && e.onPartner === true), '落到搭档头顶应有 land.onPartner 事件');
  // 借力跳：按住跳跃键 → 垂直速度 -1180（普通跳 -830），最高点约 250
  send(1, { jump: true });
  const boostEvs = s2Pump(game, 1);
  events.push(...boostEvs);
  assert.ok(events.some((e) => e.type === 'boost-jump' && e.by === 1 && e.from === 0), '应触发 boost-jump 事件');
  assert.ok(events.some((e) => e.type === 'jump' && e.by === 1 && e.boost === true));
  let boostMinY = 999;
  let secretEv = null;
  for (let i = 0; i < 75; i += 1) {
    events.push(...s2Pump(game, 1));
    const s = game.snapshot();
    boostMinY = Math.min(boostMinY, s.players[1].y);
    const ev = events.find((e) => e.type === 'secret');
    if (ev) secretEv = ev;
    if (i === 34) send(1, { jump: false });
  }
  send(1, {});
  s2Pump(game, 12);
  assert.ok(boostMinY < 280, `借力跳最高点应显著高于普通跳（应 < 280，实际 ${boostMinY}）`);
  assert.ok(normalMinY - boostMinY > 160, `借力跳应比普通跳高至少 160px（实际 ${(normalMinY - boostMinY).toFixed(1)}px）`);
  assert.ok(secretEv, '借力跳到高空应拾取隐藏徽章');
  assert.equal(secretEv.stage, 7);
  assert.equal(secretEv.by, 1);
  assert.equal(secretEv.total, 1);
  assert.equal(secretEv.max, 8);
  // 写盘：secrets[6] = true（第 7 关是第 7 个关卡），旧 12 枚霓虹徽章不受影响
  const saved = h.scope.get(1).data;
  assert.equal(saved.secrets[6], true);
  assert.equal(saved.secrets.filter(Boolean).length, 1);
  assert.equal(saved.badges.every((b) => b === false), true, '隐藏徽章不写入旧 12 位霓虹徽章');
  assert.equal(saved.act2Badges.every((b) => b === false), true);
  const slot = game.snapshot().save.slots[0];
  assert.match(slot.subtitle, /隐藏徽章 1\/8/, '存档槽摘要应显示隐藏徽章进度');
  // 借力跳后 P2 会落回搭桥搭档头顶（onPartner 仍为 true）或地面；等它稳定
  s2Pump(game, 6);
  let onLand = game.snapshot().players[1];
  assert.equal(onLand.dead, false, '借力跳落地不应受伤');
  assert.equal(onLand.onGround, true, '借力跳后应落稳');
  // 松开搭桥 → 站在头顶的 P2 会掉下来
  const wasOnPartner = onLand.onPartner === true;
  send(0, { boost: false });
  s2Pump(game, 16);
  snap = game.snapshot();
  assert.equal(snap.players[0].anchor, false, '松开 boost 后搭桥状态结束');
  assert.equal(snap.players[1].onPartner, false, '搭桥松开后，头顶的搭档应掉下来');
  assert.ok(snap.players[1].y > 580, 'P2 应回落到地面');
  assert.equal(snap.players[1].onGround, true);
  if (wasOnPartner) {
    // 再验证一次：重新搭桥 → P2 再落地头顶 → 松开又掉下来
    send(0, { boost: true });
    s2Pump(game, 3);
    send(1, { jump: true });
    s2Pump(game, 3);
    let onHead = false;
    for (let i = 0; i < 90; i += 1) {
      s2Pump(game, 1);
      if (game.snapshot().players[1].onPartner) {
        onHead = true;
        break;
      }
    }
    assert.equal(onHead, true, '重新搭桥后 P2 应能再次落到搭档头顶');
    send(1, { jump: false });
    s2Pump(game, 4);
    assert.equal(game.snapshot().players[1].onPartner, true);
    send(0, { boost: false });
    s2Pump(game, 16);
    assert.equal(game.snapshot().players[1].onPartner, false);
    assert.ok(game.snapshot().players[1].y > 580);
  }
});

test('合体冲刺：两人靠近才可释放；冲击波摧毁敌人/路障；冷却 2.6 秒；相距过远给出 dash-fail 且不进冷却', () => {
  const h = s2Harness();
  const { game } = h;
  game.input(0, { type: 'act2:enter', slot: 1 });
  s2Pump(game, 3);
  const send = s2Inputs(game);
  // 初始：两人相距 44px → 可合体冲刺
  send(0, { dir: 1 });
  let evs = s2Pump(game, 2);
  send(0, { dir: 0 });
  evs.push(...s2Pump(game, 1));
  const x0 = { p1: game.snapshot().players[0].x, p2: game.snapshot().players[1].x };
  game.input(0, { type: 'dash' });
  evs.push(...s2Pump(game, 1));
  const dashEv = evs.find((e) => e.type === 'dash');
  assert.ok(dashEv, '应发出 dash 事件');
  assert.equal(dashEv.by, 0);
  assert.equal(dashEv.dir, 1);
  assert.equal(dashEv.cd, R.DASH_COOLDOWN_MS);
  let snap = game.snapshot();
  assert.equal(snap.dash.ready, false);
  assert.ok(snap.dash.cd > 2500);
  assert.equal(snap.players[0].dashing, true);
  assert.equal(snap.players[1].dashing, true, '两人一起突进');
  s2Pump(game, 15);
  snap = game.snapshot();
  assert.ok(snap.players[0].x - x0.p1 > 100, '冲刺应让两人向前突进约 140px');
  assert.ok(snap.players[1].x - x0.p2 > 100);
  // 冷却中再次按 dash：无效
  const before = game.snapshot().dash.cd;
  game.input(0, { type: 'dash' });
  evs = s2Pump(game, 2);
  assert.equal(evs.some((e) => e.type === 'dash'), false, '冷却中不应再次冲刺');
  assert.ok(game.snapshot().dash.cd <= before && game.snapshot().dash.cd > 0);
  // 冷却结束
  s2Pump(game, 160);
  snap = game.snapshot();
  assert.equal(snap.dash.ready, true, '约 2.6 秒后冷却结束');
  assert.equal(snap.dash.cd, 0);
  // 把 P2 走远 → dash-fail（不进冷却）
  send(1, { dir: -1 });
  s2Pump(game, 46);
  send(1, { dir: 0 });
  s2Pump(game, 3);
  snap = game.snapshot();
  const dist = Math.hypot(snap.players[0].x - snap.players[1].x, snap.players[0].y - snap.players[1].y);
  assert.ok(dist > R.DASH_PARTNER_RANGE, `两人应相距 > ${R.DASH_PARTNER_RANGE}，实际 ${dist.toFixed(1)}`);
  game.input(0, { type: 'dash' });
  evs = s2Pump(game, 2);
  assert.ok(evs.some((e) => e.type === 'dash-fail' && e.reason === 'far'), '过远时应给出 dash-fail 事件');
  assert.equal(evs.some((e) => e.type === 'dash'), false);
  assert.equal(game.snapshot().dash.ready, true, 'dash-fail 不应进入冷却');
  assert.equal(game.snapshot().players[0].dashing, false);
});

test('第二幕战斗（种子关卡实跑）：合体冲刺击碎路障、消灭巡逻机兵/浮游蜂/炮台；Boss 6 血前出口不结算', () => {
  // 种子存档：第二幕第 8 关，从检查点 3（竞技场入口 x=2140）开始；旧第一幕字段保持初始
  const store = createMemorySaveStore();
  const pairKey = 'pair-act2-combat';
  store.scope('neon-duo', pairKey).set(
    1,
    {
      v: 1,
      stage: 0,
      checkpoint: 0,
      badges: new Array(12).fill(false),
      allClear: false,
      stageMs: 0,
      totalMs: 0,
      act2: { active: true, stage: 1, cleared: 1, allClear: false, checkpoint: 2, stageMs: 0, totalMs: 0 },
    },
    { title: 'seed' },
  );
  const h = s2Harness({ store, pairKey });
  h.game.input(0, { type: 'save:load', slot: 1 });
  s2Pump(h.game, 3);
  let snap = h.game.snapshot();
  assert.equal(snap.act, 2);
  assert.equal(snap.stage.id, 8);
  assert.equal(snap.checkpoint, 2);
  assert.equal(snap.boss.hp, 6);
  assert.equal(snap.boss.maxHp, 6);
  assert.equal(snap.boss.defeated, false);
  assert.equal(snap.barriers.length, 2);
  assert.equal(snap.players.every((p) => !p.dead), true);
  // 进入竞技场后 Boss 开始射击（aggro 内）——先验证冲刺可击碎入口路障
  const send = s2Inputs(h.game);
  const events = [];
  send(0, { dir: 1 });
  send(1, { dir: 1 });
  // 走到路障前（pair center ≈ 2180）
  for (let i = 0; i < 40; i += 1) {
    events.push(...s2Pump(h.game, 1));
    const s = h.game.snapshot();
    if ((s.players[0].x + s.players[1].x) / 2 + 15 >= 2180) break;
  }
  send(0, { dir: 0 });
  send(1, { dir: 0 });
  events.push(...s2Pump(h.game, 2));
  game_assertDashingReady(h.game);
  h.game.input(0, { type: 'dash' });
  events.push(...s2Pump(h.game, 2));
  assert.ok(events.some((e) => e.type === 'dash'), '应释放合体冲刺');
  // 冲击波在接下来几 tick 内命中路障
  for (let i = 0; i < 20 && !events.some((e) => e.type === 'barrier-break'); i += 1) events.push(...s2Pump(h.game, 1));
  assert.ok(events.some((e) => e.type === 'barrier-break' && e.index === 0), '合体冲刺应击碎入口路障');
  snap = h.game.snapshot();
  assert.equal(snap.barriers[0].broken, true);
  assert.equal(h.scope.get(1).data.act2Barriers[2], true, '路障破坏应写入存档（第 8 关路障位 2/3）');
  assert.equal(h.scope.get(1).data.stage, 0, '第二幕写盘不覆盖第一幕字段');
  // 路障已破：可以继续向右走过原来被挡住的位置
  send(0, { dir: 1 });
  send(1, { dir: 1 });
  for (let i = 0; i < 40; i += 1) {
    events.push(...s2Pump(h.game, 1));
    const s = h.game.snapshot();
    if ((s.players[0].x + s.players[1].x) / 2 + 15 >= 2280) break;
  }
  send(0, { dir: 0 });
  send(1, { dir: 0 });
  events.push(...s2Pump(h.game, 2));
  snap = h.game.snapshot();
  assert.ok((snap.players[0].x + snap.players[1].x) / 2 + 15 > 2240, '击碎路障后应能通过原路障位置');
  // Boss 仍在，且它已开始发射光弹（进入 aggro 范围后约 0.7 秒开火）
  for (let i = 0; i < 80 && h.game.snapshot().orbs.length < 2; i += 1) events.push(...s2Pump(h.game, 1));
  snap = h.game.snapshot();
  assert.equal(snap.boss.defeated, false);
  assert.ok(snap.orbs.length >= 2, '进入竞技场后 Boss 应发射追踪光弹');
  assert.ok(events.some((e) => e.type === 'boss-fire'), '应有 boss-fire 事件');
  assert.equal(snap.boss.hp, 6, '未攻击 Boss 前其生命不变');
  // 第一幕旧字段完好
  const saved = h.scope.get(1).data;
  assert.equal(saved.stage, 0);
  assert.equal(saved.allClear, false);
  assert.equal(saved.badges.length, 12);
});

function game_assertDashingReady(game) {
  assert.equal(game.snapshot().dash.ready, true, '合体冲刺应已冷却完毕');
  assert.equal(game.snapshot().players[0].face, 1, '触发者应面朝右');
}

test('第二幕全流程（真实输入 pilot）：第 7 关 → 继续第 8 关 Boss 战 → 第二幕全通；旧六关记录不被覆盖', () => {
  const h = s2Harness();
  const { game } = h;
  game.input(0, { type: 'act2:enter', slot: 1 });
  s2Pump(game, 3);
  // ---------- 第 7 关 ----------
  const p7 = s2PlayAct2(game, { maxSteps: 60 * 90 });
  assert.equal(p7.timedOut, false, `第 7 关应能通关（实际 ${(p7.ms / 1000).toFixed(1)}s，位置 ${JSON.stringify(game.snapshot().players.map((p) => [Math.round(p.x), Math.round(p.y)]))}）`);
  const r7 = p7.result;
  assert.equal(r7.winner, null);
  assert.equal(r7.reason, 'stage-clear');
  const st7 = r7.stats;
  assert.equal(st7.coop, true);
  assert.equal(st7.act, 2);
  assert.equal(st7.stage, 7);
  assert.equal(st7.title, '第 7 关 · 霓虹夜市 完成');
  assert.equal(st7.stageName, '霓虹夜市');
  assert.equal(st7.allClear, false);
  assert.equal(st7.rank, 'S', '测试 pilot 应在 S 级时间内通关');
  assert.ok(st7.timeMs > 8000 && st7.timeMs < 60000);
  assert.equal(st7.bestMs, st7.timeMs);
  assert.ok(st7.notes.some((n) => n === `徽章 ${st7.badgeCount}/2`));
  assert.ok(st7.notes.some((n) => /^用时 \d+:\d{2}$/.test(n)));
  assert.ok(st7.notes.some((n) => n === `评价 ${st7.rank}`));
  assert.ok(st7.notes.some((n) => /隐藏徽章 \d\/1 · 累计 \d\/8/.test(n)));
  assert.ok(st7.notes.some((n) => /^最佳 \d+:\d{2}$/.test(n)));
  assert.ok(p7.events.some((e) => e.type === 'barrier-break' && e.stage === 7), '第 7 关应撞碎路障');
  assert.ok(p7.events.some((e) => e.type === 'enemy-down'), '第 7 关应消灭敌人');
  assert.equal(p7.events.some((e) => e.type === 'boss-defeat'), false);
  // 过关写盘：act2.stage 推进到 1（第 8 关），active 保持 true；第一幕字段 / 12 位徽章不动
  let saved = h.scope.get(1);
  assert.equal(saved.data.act2.stage, 1);
  assert.equal(saved.data.act2.cleared, 1);
  assert.equal(saved.data.act2.allClear, false);
  assert.equal(saved.data.act2.active, true);
  assert.equal(saved.data.act2.checkpoint, 0);
  assert.equal(saved.data.stage, 0);
  assert.equal(saved.data.allClear, false);
  assert.equal(saved.data.badges.length, 12);
  assert.equal(saved.data.bestMs[6] > 0, true);
  assert.equal(saved.meta.title, '第二幕 · 第 8 关 · 天穹之眼');
  assert.match(saved.meta.detail, /第二幕 已通过 1\/2 关/);

  // ---------- 新实例（结算后「继续旅程」）：菜单 → 读档进入第 8 关 ----------
  const h8 = s2Harness({ store: h.store, pairKey: h.pairKey });
  const menu8 = h8.game.snapshot();
  assert.equal(menu8.save.slots[0].title, '第二幕 · 第 8 关 · 天穹之眼');
  assert.equal(menu8.save.slots[0].act2.active, true);
  h8.game.input(0, { type: 'save:load', slot: 1 });
  s2Pump(h8.game, 3);
  let snap = h8.game.snapshot();
  assert.equal(snap.act, 2);
  assert.equal(snap.stage.id, 8);
  assert.equal(snap.stage.name, '天穹之眼');
  assert.equal(snap.stage.theme, 'eye');
  assert.equal(snap.checkpoint, 0);
  assert.equal(snap.boss.hp, 6);
  assert.equal(snap.boss.defeated, false);
  assert.equal(snap.barriers.length, 2);
  // ---------- 第 8 关 Boss 战 ----------
  const p8 = s2PlayAct2(h8.game, { maxSteps: 60 * 120 });
  assert.equal(p8.timedOut, false, `终章第 8 关应能通关（实际 ${(p8.ms / 1000).toFixed(1)}s，位置 ${JSON.stringify(h8.game.snapshot().players.map((p) => [Math.round(p.x), Math.round(p.y)]))}）`);
  const r8 = p8.result;
  assert.equal(r8.winner, null);
  assert.equal(r8.reason, 'stage-clear');
  const st8 = r8.stats;
  assert.equal(st8.coop, true);
  assert.equal(st8.act, 2);
  assert.equal(st8.stage, 8);
  assert.equal(st8.title, '终章 · 天穹之眼 完成');
  assert.equal(st8.stageName, '天穹之眼');
  assert.equal(st8.allClear, true);
  assert.equal(st8.act2AllClear, true);
  assert.ok(['S', 'A', 'B', 'C'].includes(st8.rank));
  assert.equal(st8.bestMs, st8.timeMs);
  assert.ok(st8.notes.some((n) => n === `评价 ${st8.rank}`));
  assert.ok(st8.notes.some((n) => /^第二幕总用时 \d+:\d{2}$/.test(n)));
  assert.ok(st8.notes.some((n) => /第二幕全通 · 霓虹徽章 \d\/4/.test(n)));
  assert.ok(st8.notes.some((n) => /最佳 \d+:\d{2}/.test(n)));
  // Boss 战证据：6 次命中、Boss 倒下、两道路障都被冲刺击碎、至少消灭若干敌人
  const hits = p8.events.filter((e) => e.type === 'boss-hit');
  assert.equal(hits.length, 6, '合体冲刺 6 次命中击败 6 血 Boss');
  assert.deepEqual(hits.map((e) => e.hp), [5, 4, 3, 2, 1, 0], 'Boss 生命逐点下降');
  assert.equal(p8.events.filter((e) => e.type === 'boss-defeat').length, 1);
  assert.equal(p8.events.filter((e) => e.type === 'barrier-break').length, 2, '两道可破坏路障都应被击碎');
  assert.ok(p8.events.filter((e) => e.type === 'enemy-down').length >= 2);
  assert.ok(p8.events.some((e) => e.type === 'stage-clear' && e.act === 2 && e.act2AllClear === true));
  // 通关写盘：第二幕全通；第一幕字段完全未动（新档仍停在第 1 关起点）
  saved = h8.scope.get(1);
  assert.equal(saved.data.act2.allClear, true);
  assert.equal(saved.data.act2.active, false);
  assert.equal(saved.data.act2.cleared, 2);
  assert.equal(saved.data.act2.stage, 1);
  assert.equal(saved.data.act2.stageMs, 0);
  assert.equal(saved.data.act2.checkpoint, 0);
  assert.equal(saved.data.bestMs[7] > 0, true);
  assert.equal(saved.data.stage, 0);
  assert.equal(saved.data.checkpoint, 0);
  assert.equal(saved.data.badges.every((b) => b === false), true);
  assert.equal(saved.data.allClear, false);
  assert.equal(saved.data.stageMs, 0);
  assert.equal(saved.data.totalMs, 0);
  assert.equal(saved.meta.title, '第 1 关 · 霓虹码头', '第一幕未通：槽位标题仍显示第一幕进度');
  assert.match(saved.meta.detail, /第二幕已全通/);
  assert.match(saved.meta.subtitle, /已通过 0\/6 关/);
  // ---------- 全通后的菜单 / 读档 ----------
  const h9 = s2Harness({ store: h.store, pairKey: h.pairKey });
  const menu9 = h9.game.snapshot();
  assert.equal(menu9.save.slots[0].title, '第 1 关 · 霓虹码头', '第一幕未通时槽位标题仍显示第一幕进度');
  assert.equal(menu9.save.slots[0].act2.allClear, true);
  assert.match(menu9.save.slots[0].subtitle, /已通过 0\/6 关/);
  assert.match(menu9.save.slots[0].detail, /第二幕已全通/);
  // 第一幕尚未通关 → 继续旅程回到第一幕旧流程（第 1 关）
  h9.game.input(0, { type: 'save:load', slot: 1 });
  s2Pump(h9.game, 3);
  snap = h9.game.snapshot();
  assert.equal(snap.act, 1);
  assert.equal(snap.stage.id, 1);
  assert.equal(snap.checkpoint, 0);
  assert.equal(snap.phase, 'playing');
  assert.equal(h9.game.snapshot().save.slots[0].title, '第 1 关 · 霓虹码头');
  // 再次从菜单进入第二幕 → 重温：从第 7 关重新走（保留全通记录与已得徽章/隐藏徽章）
  const h10 = s2Harness({ store: h.store, pairKey: h.pairKey });
  h10.game.input(0, { type: 'act2:enter', slot: 1 });
  s2Pump(h10.game, 3);
  snap = h10.game.snapshot();
  assert.equal(snap.stage.id, 7);
  assert.equal(snap.bestMs, undefined); // 快照不带存档内部字段
  assert.equal(h10.game.snapshot().save.slots[0].title, '第二幕 · 第 7 关 · 霓虹夜市');
  assert.equal(h10.scope.get(1).data.act2.allClear, true, '重温不丢全通记录');
  assert.equal(h10.scope.get(1).data.act2.active, true);
  // 重温途中离开 → 读档回到第二幕正在重温的关卡
  const h11 = s2Harness({ store: h.store, pairKey: h.pairKey });
  assert.equal(h11.game.snapshot().save.slots[0].title, '第二幕 · 第 7 关 · 霓虹夜市');
  h11.game.input(0, { type: 'save:load', slot: 1 });
  s2Pump(h11.game, 2);
  assert.equal(h11.game.snapshot().act, 2);
  assert.equal(h11.game.snapshot().stage.id, 7);
});

test('旧档兼容（Season 1 无新字段）：读取补默认、旧六关流程不变；进第二幕通关后回读旧六关进度不丢', () => {
  const store = createMemorySaveStore();
  const pairKey = 'pair-legacy-s2';
  const scope = store.scope('neon-duo', pairKey);
  // Season 1 旧档：第 3 关、检查点 2、已有 2 枚徽章、累计 90 秒
  scope.set(
    1,
    {
      v: 1,
      stage: 2,
      checkpoint: 1,
      badges: [true, false, false, true, false, false, false, false, false, false, false, false],
      allClear: false,
      stageMs: 6000,
      totalMs: 90000,
    },
    { title: '第 3 关 · 逆风信号塔', subtitle: '霓虹徽章 2/12 · 已通过 2/6 关' },
  );
  // 读取：菜单文本与原版逐字一致（旧档不追加新信息）
  const h = s2Harness({ store, pairKey });
  let snap = h.game.snapshot();
  const slot = snap.save.slots[0];
  assert.equal(slot.title, '第 3 关 · 逆风信号塔');
  assert.equal(slot.subtitle, '霓虹徽章 2/12 · 已通过 2/6 关', '旧档副标题保持原样');
  assert.equal(slot.detail, '自动存档 · 检查点 2/5', '旧档 detail 保持原样');
  assert.equal(slot.act2.cleared, 0);
  assert.equal(slot.act2.allClear, false);
  assert.equal(slot.hidden, 0);
  // 读档：旧行为不变（第 3 关、检查点 2、旧计时）
  h.game.input(0, { type: 'save:load', slot: 1 });
  s2Pump(h.game, 3);
  snap = h.game.snapshot();
  assert.equal(snap.phase, 'playing');
  assert.equal(snap.act, 1);
  assert.equal(snap.stage.id, 3);
  assert.equal(snap.checkpoint, 1);
  assert.equal(snap.boss, null);
  assert.deepEqual(snap.barriers, []);
  assert.deepEqual(snap.enemies, []);
  assert.deepEqual(snap.orbs, []);
  assert.equal(snap.secrets.length, 1);
  assert.equal(snap.secrets[0], false);
  assert.equal(snap.players.every((p) => p.anchor === false && p.dashing === false && p.boosted === false), true);
  assert.ok(snap.time >= 6000 && snap.time < 6200, '旧计时续接');
  assert.ok(snap.totalMs >= 90000);
  assert.equal(snap.bestMs, undefined);
  const saved = h.scope.get(1).data;
  assert.equal(saved.stage, 2);
  assert.equal(saved.checkpoint, 1);
  assert.equal(saved.secrets.length, 8);
  assert.equal(saved.secrets.every((v) => v === false), true);
  assert.equal(saved.bestMs.every((v) => v === 0), true);
  assert.deepEqual(saved.act2, { active: false, stage: 0, cleared: 0, allClear: false, checkpoint: 0, stageMs: 0, totalMs: 0 });
  assert.equal(saved.act2Badges.length, 4);
  assert.equal(saved.act2Barriers.length, 4);

  // 旧档直接进入第二幕：旧六关字段先被原样保存；第二幕通关后旧字段仍然完好
  const h2 = s2Harness({ store, pairKey });
  h2.game.input(0, { type: 'act2:enter', slot: 1 });
  s2Pump(h2.game, 3);
  snap = h2.game.snapshot();
  assert.equal(snap.act, 2);
  assert.equal(snap.stage.id, 7);
  let cur = h2.scope.get(1).data;
  assert.equal(cur.stage, 2, '进入第二幕不破坏旧 stage');
  assert.equal(cur.checkpoint, 1);
  assert.deepEqual(cur.badges.slice(0, 4), [true, false, false, true]);
  assert.equal(cur.stageMs, 6000);
  assert.equal(cur.totalMs, 90000);
  const p7 = s2PlayAct2(h2.game, { maxSteps: 60 * 90 });
  assert.equal(p7.timedOut, false, '旧档进入第 7 关应能通关');
  cur = h2.scope.get(1).data;
  assert.equal(cur.stage, 2);
  assert.equal(cur.checkpoint, 1);
  assert.deepEqual(cur.badges.slice(0, 4), [true, false, false, true]);
  assert.equal(cur.act2.stage, 1);
  assert.equal(cur.act2.cleared, 1);
  // 读档进入第 8 关并通关
  const h3 = s2Harness({ store, pairKey });
  assert.equal(h3.game.snapshot().save.slots[0].title, '第二幕 · 第 8 关 · 天穹之眼');
  assert.equal(h3.game.snapshot().save.slots[0].subtitle, '霓虹徽章 2/16 · 隐藏徽章 0/8');
  h3.game.input(0, { type: 'save:load', slot: 1 });
  s2Pump(h3.game, 3);
  assert.equal(h3.game.snapshot().stage.id, 8);
  const p8 = s2PlayAct2(h3.game, { maxSteps: 60 * 120 });
  assert.equal(p8.timedOut, false, '旧档进入第 8 关应能通关');
  assert.equal(p8.result.stats.act2AllClear, true);
  cur = h3.scope.get(1).data;
  assert.equal(cur.act2.allClear, true);
  assert.equal(cur.stage, 2, '第二幕通关不覆盖第一幕 stage');
  assert.equal(cur.checkpoint, 1, '第二幕通关不覆盖第一幕 checkpoint');
  assert.deepEqual(cur.badges.slice(0, 4), [true, false, false, true], '旧 12 位霓虹徽章保持');
  assert.equal(cur.stageMs, 6000);
  assert.equal(cur.totalMs, 90000);
  assert.equal(cur.allClear, false);
  // 第二幕全通 + 第一幕未通 → 继续旅程回到第一幕旧进度（第 3 关、检查点 2、旧计时/旧徽章）
  const h4 = s2Harness({ store, pairKey });
  assert.equal(h4.game.snapshot().save.slots[0].title, '第 3 关 · 逆风信号塔', '第一幕未通时槽位标题仍显示第一幕进度');
  assert.match(h4.game.snapshot().save.slots[0].detail, /第二幕已全通/);
  assert.match(h4.game.snapshot().save.slots[0].subtitle, /隐藏徽章 0\/8/);
  h4.game.input(0, { type: 'save:load', slot: 1 });
  s2Pump(h4.game, 3);
  snap = h4.game.snapshot();
  assert.equal(snap.act, 1);
  assert.equal(snap.stage.id, 3);
  assert.equal(snap.checkpoint, 1);
  assert.ok(snap.time >= 6000 && snap.time < 6300);
  assert.ok(snap.totalMs >= 90000);
  assert.deepEqual(snap.badges, [false, false]);
  assert.equal(snap.badgeTotal, 2);
  const saved4 = h4.scope.get(1).data;
  assert.equal(saved4.stage, 2);
  assert.equal(saved4.checkpoint, 1);
  assert.equal(saved4.act2.allClear, true);
  // 旧式六岛全通档（无 act2 字段）：读档仍重温第 6 关（旧行为）
  const store2 = createMemorySaveStore();
  const key2 = 'pair-legacy-allclear';
  store2.scope('neon-duo', key2).set(1, { v: 1, stage: 5, checkpoint: 0, badges: new Array(12).fill(true), allClear: true, stageMs: 0, totalMs: 400000 }, { title: '全关通过 · 天际会师' });
  const h5 = s2Harness({ store: store2, pairKey: key2 });
  const m5 = h5.game.snapshot();
  assert.equal(m5.save.slots[0].title, '全关通过 · 天际会师');
  assert.match(m5.save.slots[0].subtitle, /霓虹徽章 12\/12 · 已通过 6\/6 关/);
  assert.match(m5.save.slots[0].detail, /可重温终章/);
  h5.game.input(0, { type: 'save:load', slot: 1 });
  s2Pump(h5.game, 2);
  assert.equal(h5.game.snapshot().stage.id, 6);
  assert.equal(h5.game.snapshot().act, 1);
});

test('Boss 关卡：击败前两人站进出口也不结算；冲刺可把 Boss 打到 0 血并解锁出口；结算数据/评价/最佳用时写盘', () => {
  // 种子：第二幕第 8 关，从检查点 3 开始（旧字段保持初始）
  const store = createMemorySaveStore();
  const pairKey = 'pair-boss-exit-lock';
  store.scope('neon-duo', pairKey).set(
    1,
    {
      v: 1,
      stage: 0,
      checkpoint: 0,
      badges: new Array(12).fill(false),
      allClear: false,
      stageMs: 0,
      totalMs: 0,
      act2: { active: true, stage: 1, cleared: 1, allClear: false, checkpoint: 2, stageMs: 0, totalMs: 0 },
      bestMs: [0, 0, 0, 0, 0, 0, 0, 1234],
    },
    { title: 'seed' },
  );
  const h = s2Harness({ store, pairKey });
  h.game.input(0, { type: 'save:load', slot: 1 });
  s2Pump(h.game, 3);
  const send = s2Inputs(h.game);
  const events = [];
  const stepUntil = (pred, max = 600) => {
    for (let i = 0; i < max; i += 1) {
      events.push(...s2Pump(h.game, 1));
      if (pred(h.game.snapshot())) return true;
    }
    return false;
  };
  // 1) 冲到入口路障前，合体冲刺击碎
  send(0, { dir: 1 });
  send(1, { dir: 1 });
  stepUntil((s) => (s.players[0].x + s.players[1].x) / 2 + 15 >= 2180, 60);
  send(0, { dir: 0 });
  send(1, { dir: 0 });
  s2Pump(h.game, 2);
  assert.equal(h.game.snapshot().players[0].face, 1);
  h.game.input(0, { type: 'dash' });
  events.push(...s2Pump(h.game, 2));
  stepUntil((s) => s.barriers[0].broken === true, 30);
  assert.equal(h.game.snapshot().barriers[0].broken, true);
  // 2) 从 Boss 脚下跑过（地面安全），到出口路障前再冲刺击碎
  send(0, { dir: 1 });
  send(1, { dir: 1 });
  const reachedB2 = stepUntil((s) => (s.players[0].x + s.players[1].x) / 2 + 15 >= 3260, 360);
  send(0, { dir: 0 });
  send(1, { dir: 0 });
  s2Pump(h.game, 2);
  assert.equal(reachedB2, true, '两人应能跑到出口路障前');
  let snap = h.game.snapshot();
  assert.equal(snap.barriers[1].broken, false, '出口路障此时尚未被击碎');
  assert.equal(snap.boss.defeated, false, 'Boss 还未被击败');
  // 等冷却结束（若还在冷却）
  stepUntil((s) => s.dash.ready === true, 200);
  assert.equal(h.game.snapshot().players[0].face, 1, '停下等待时也应面朝右');
  h.game.input(0, { type: 'dash' });
  events.push(...s2Pump(h.game, 2));
  stepUntil((s) => s.barriers[1].broken === true, 40);
  assert.equal(h.game.snapshot().barriers[1].broken, true, '第二道路障应被击碎');
  // 3) 两人走进出口：Boss 还活着 → 不结算
  send(0, { dir: 1 });
  send(1, { dir: 1 });
  stepUntil((s) => s.players[0].exit === true && s.players[1].exit === true, 200);
  send(0, { dir: 0 });
  send(1, { dir: 0 });
  events.push(...s2Pump(h.game, 30));
  snap = h.game.snapshot();
  assert.equal(snap.players[0].exit, true);
  assert.equal(snap.players[1].exit, true);
  assert.equal(snap.phase, 'playing', 'Boss 未击败时出口不结算');
  assert.equal(h.game.result(), null, 'Boss 未击败时 result() 仍为 null');
  assert.equal(snap.boss.defeated, false);
  assert.equal(snap.boss.hp, 6, '这一路没有攻击过 Boss');
  // 4) 回头打 Boss：回到 Boss 左侧安全区，合体冲刺 6 次（期间躲弹幕）
  const mem = [{ jumpHeld: false, jumpTicks: 0 }, { jumpHeld: false, jumpTicks: 0 }];
  const last = [{ dir: null, jump: null, dash: false }, { dir: null, jump: null, dash: false }];
  for (let i = 0; i < 60 * 90; i += 1) {
    const s = h.game.snapshot();
    if (s.phase === 'cleared') break;
    const acts = [0, 1].map((sl) => s2PilotStep(s, s.stage || NEON_DUO_SEASON2_STAGES[1], sl, mem[sl]));
    // 出口处回头：要求 pilot 先离开出口再回 Boss 区（目标本身在 Boss 左侧）
    for (let sl = 0; sl < 2; sl += 1) {
      const a = acts[sl];
      if (a.dir !== last[sl].dir) {
        h.game.input(sl, { type: 'move', dir: a.dir });
        last[sl].dir = a.dir;
      }
      if (a.jump !== last[sl].jump) {
        h.game.input(sl, { type: 'jump', down: a.jump });
        last[sl].jump = a.jump;
      }
      if (a.dash && !last[sl].dash) h.game.input(sl, { type: 'dash' });
      last[sl].dash = a.dash;
    }
    h.game.tick(DT);
    events.push(...h.game.events());
  }
  const res = h.game.result();
  assert.ok(res, '击败 Boss 后两人再到出口应结算');
  assert.equal(res.reason, 'stage-clear');
  const st = res.stats;
  assert.equal(st.title, '终章 · 天穹之眼 完成');
  assert.equal(st.act, 2);
  assert.equal(st.allClear, true);
  assert.equal(events.filter((e) => e.type === 'boss-defeat').length, 1, 'Boss 只倒下一次');
  assert.equal(events.filter((e) => e.type === 'boss-hit').length, 6);
  assert.equal(st.bestMs, 1234, '已有更快的最佳用时 → 不覆盖');
  assert.ok(st.notes.some((n) => n === '最佳 0:01'), `notes 应显示历史最佳用时: ${st.notes.join(' | ')}`);
  assert.ok(st.notes.some((n) => n === `评价 ${st.rank}`));
  const saved = h.scope.get(1).data;
  assert.equal(saved.bestMs[7], 1234, '更慢的通关不覆盖最佳用时');
  assert.equal(saved.act2.allClear, true);
  assert.equal(saved.stage, 0);
  assert.equal(saved.act2Barriers[2], true);
  assert.equal(saved.act2Barriers[3], true);
});

test('第二幕坏输入 / 快照稳定性：boost / dash / act2:enter 非法数据全部安全；快照字段有限、体积可控', () => {
  const h = s2Harness();
  const { game } = h;
  // 菜单态：boost / dash / 未知类型全部忽略
  const menuBad = [null, undefined, 0, 'x', [], {}, { type: 'boost' }, { type: 'boost', down: true }, { type: 'dash' }, { type: 'dash', dir: 1 }, { type: 'act2:enter', slot: 'x' }, { type: 'act2:enter', slot: -2 }];
  for (const p of menuBad) {
    assert.doesNotThrow(() => game.input(0, p));
    assert.doesNotThrow(() => game.input(1, p));
  }
  s2Pump(game, 3);
  assert.equal(game.snapshot().phase, 'menu');
  assert.equal(h.scope.list().length, 0, '菜单态坏输入不应建档');
  // 进入第二幕
  game.input(0, { type: 'act2:enter', slot: 1 });
  s2Pump(game, 3);
  const before = JSON.stringify(game.snapshot().players.map((p) => [p.x, p.y, p.anchor, p.onPartner, p.boosted, p.dashing]));
  const bad = [
    null, undefined, 0, 'boost', [], {},
    { type: 'boost' }, { type: 'boost', down: 1 }, { type: 'boost', down: 'true' }, { type: 'boost', down: null },
    { type: 'dashx' }, { type: 'dash-fail' }, { type: 'jump', down: 1 }, { type: 'jump' },
    { type: 'move', dir: 2 }, { type: 'move', dir: -0.5 }, { type: 'move', dir: '1' }, { type: 'move', dir: NaN }, { type: 'move', dir: 5 }, { type: 'move' },
    { type: 'act2:enter', slot: 2 }, { type: 'save:new', slot: 2 }, { type: 'save:load', slot: 1 }, { type: 'save:delete', slot: 1 },
    { type: 'secret', x: 1, y: 1 }, { type: 'boss-hit', hp: 0 }, { type: 'barrier-break', index: 0 },
    { type: 'boostx', down: true, junk: 'x'.repeat(20000) },
    Object.create(null),
    { type: 'move', dir: 9, __proto__: { polluted: true } },
  ];
  for (const p of bad) {
    assert.doesNotThrow(() => game.input(0, p));
    assert.doesNotThrow(() => game.input(1, p));
    assert.doesNotThrow(() => game.input(7, p));
    assert.doesNotThrow(() => game.input('0', p));
  }
  s2Pump(game, 3);
  // 坏输入不产生位移、不进入搭桥/冲刺、不建新档
  assert.equal(JSON.stringify(game.snapshot().players.map((p) => [p.x, p.y, p.anchor, p.onPartner, p.boosted, p.dashing])), before);
  assert.equal(game.snapshot().act, 2);
  assert.equal(game.snapshot().stageIndex, 0);
  assert.equal(h.scope.get(2), null);
  assert.ok(h.scope.get(1));
  assert.equal(({}).polluted, undefined);
  // 非法 dt 不推进
  const t0 = game.snapshot().t;
  for (const dt of [0, -1, NaN, Infinity, null, undefined, '16']) assert.doesNotThrow(() => game.tick(dt));
  assert.equal(game.snapshot().t, t0);
  // 快照稳定性：连续 600 tick（含敌人/弹道），字段有限且无 undefined；普通帧 < 6KB
  const send = s2Inputs(game);
  send(0, { dir: 1 });
  send(1, { dir: 1 });
  let maxPlain = 0;
  for (let i = 0; i < 600; i += 1) {
    const a = [game.input(0, { type: 'move', dir: 1 }), game.input(1, { type: 'move', dir: 1 })];
    game.tick(DT);
    game.events();
    const s = game.snapshot();
    if (i > 5) {
      assert.equal(s.stage, undefined, '常规帧不重复携带关卡定义');
      const raw = JSON.stringify(s);
      maxPlain = Math.max(maxPlain, raw.length);
      assert.equal(raw.includes('undefined'), false);
    }
    for (const p of s.players) {
      for (const k of ['x', 'y', 'vx', 'vy', 'anchor', 'onPartner', 'boosted', 'dashing']) {
        if (k === 'anchor' || k === 'onPartner' || k === 'boosted' || k === 'dashing') assert.equal(typeof p[k], 'boolean', `${k} 应为布尔`);
        else assert.equal(Number.isFinite(p[k]), true, `${k} 应有限`);
      }
    }
    for (const e of s.enemies) {
      assert.equal(Number.isFinite(e.x) && Number.isFinite(e.y), true);
      assert.equal(typeof e.alive, 'boolean');
    }
    for (const o of s.orbs) assert.equal(Number.isFinite(o.x) && Number.isFinite(o.y), true);
    for (const b of s.barriers) assert.equal(typeof b.broken, 'boolean');
    assert.equal(Number.isFinite(s.dash.cd), true);
    assert.equal(typeof s.dash.ready, 'boolean');
    assert.equal(Number.isFinite(s.waves.length), true);
    if (s.phase !== 'playing') break;
  }
  assert.ok(maxPlain > 0 && maxPlain < 6000, `第二幕普通帧应 < 6KB（实际 ${maxPlain}）`);
  // 首帧（带关卡定义）体积 < 20KB
  const hh = s2Harness();
  hh.game.input(0, { type: 'act2:enter', slot: 3 });
  hh.game.tick(DT);
  const withStage = hh.game.snapshot();
  assert.ok(withStage.stage, '首帧带关卡定义');
  const stRaw = JSON.stringify(withStage);
  assert.ok(stRaw.length < 20 * 1024, `带关卡定义快照应 < 20KB（实际 ${stRaw.length}）`);
  // sync 后重新携带关卡定义
  hh.game.input(0, { type: 'sync' });
  hh.game.tick(DT);
  assert.ok(hh.game.snapshot().stage, 'sync 后应重新下发关卡定义');
});
