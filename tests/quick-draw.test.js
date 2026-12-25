// 闪电拔枪 QUICK DRAW — 服务端规则单测
// 用假时钟（now）+ 可复现 rng 驱动状态机，不依赖真实计时器。
import test from 'node:test';
import assert from 'node:assert/strict';

import plugin, {
  WINS_TO_WIN,
  MAX_ROUNDS,
  SIMUL_MS,
  CONFIRM_MS,
  GO_TIMEOUT_MS,
  FEINT_DUR,
  S2_ROUNDS,
  S2_WIN_POINTS,
  S2_FOCUS_MAX,
  S2_FOCUS_COST,
  S2_FOCUS_START,
  S2_DOUBLE_WINDOW_MS,
  S2_ICE_MS,
  S2_RULES,
  S2_BOUNTIES,
} from '../server/games/quick-draw.js';

const DT = 1000 / plugin.tickRate;
const FEINT_TAIL_MS = 320;

function seededRng(seed = 42) {
  let s = seed >>> 0 || 1;
  return () => {
    // mulberry32
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeHarness({ seed = 42, rng, startNow = 1_800_000_000_000, players } = {}) {
  let now = startNow;
  const random = rng || seededRng(seed);
  const game = plugin.create({
    players: players || [
      { slot: 0, name: 'P1' },
      { slot: 1, name: 'P2' },
    ],
    startAt: now,
    now: () => now,
    rng: random,
  });
  const allEvents = [];
  let ticks = 0;
  const emitted = game.events();
  allEvents.push(...emitted);

  function step(ms = DT) {
    now += ms;
    ticks += 1;
    game.tick(ms);
    const events = game.events();
    allEvents.push(...events);
    return { snap: game.snapshot(), events, result: game.result(), now, ticks };
  }
  function jump(ms) {
    now += ms;
    return now;
  }
  function drain() {
    const events = game.events();
    allEvents.push(...events);
    return events;
  }
  function press(slot, ...args) {
    // 不传 payload 时默认发 {type:'shoot'}；显式传 undefined/null 等则原样透传（用于非法输入测试）
    const payload = args.length ? args[0] : { type: 'shoot' };
    game.input(slot, payload);
    return drain();
  }
  function until(pred, maxMs = 20000, label = 'condition') {
    let guard = Math.ceil(maxMs / DT) + 5;
    while (guard > 0) {
      const snap = game.snapshot();
      if (pred(snap, game.result())) return { snap, result: game.result(), now, ticks };
      step();
      guard -= 1;
    }
    throw new Error(`until() timed out waiting for ${label}; phase=${game.snapshot().phase}`);
  }
  function skip(ms) {
    const n = Math.ceil(ms / DT);
    for (let i = 0; i < n; i += 1) step();
  }
  function waitPhase(name, maxMs = 20000) {
    return until((s) => s.phase === name, maxMs, `phase=${name}`);
  }
  function eventsOf(roundNo, type, replayNo) {
    return allEvents.filter(
      (e) =>
        e.type === type &&
        (roundNo == null || e.round === roundNo) &&
        (replayNo == null || e.replay === replayNo),
    );
  }
  return {
    game,
    get now() {
      return now;
    },
    get ticks() {
      return ticks;
    },
    initialEvents: emitted,
    allEvents,
    step,
    jump,
    press,
    drain,
    until,
    skip,
    waitPhase,
    eventsOf,
    snap: () => game.snapshot(),
    result: () => game.result(),
  };
}

// 打完一回合（从任意阶段进入），返回该回合的 round-result 事件与当前快照。
function playRound(h, script) {
  const before = h.allEvents.length;
  if (script.type === 'falseStart') {
    h.until((s) => s.phase === 'armed', 15000, 'armed');
    if (script.afterArmed) h.skip(script.afterArmed);
    h.press(script.slot);
  } else {
    h.until((s) => s.phase === 'go', 15000, 'go');
    if (script.type === 'shot') {
      const first = script.first ?? 180;
      h.jump(first);
      h.press(script.winner);
      if (script.loserFiresAt != null) {
        const delta = Math.max(0, script.loserFiresAt - first);
        h.jump(delta);
        h.press(1 - script.winner);
      }
      h.until((s) => s.phase === 'result', 5000, 'result after shot');
    } else if (script.type === 'simul') {
      const first = script.first ?? 200;
      const firstSlot = script.firstSlot ?? 0;
      h.jump(first);
      h.press(firstSlot);
      h.jump(script.gap ?? 20);
      h.press(1 - firstSlot);
    } else if (script.type === 'timeout') {
      h.until((s) => s.phase === 'result', 6000, 'timeout result');
    } else {
      throw new Error(`unknown script type: ${script.type}`);
    }
  }
  const produced = h.allEvents.slice(before);
  const resultEvt = produced.find((e) => e.type === 'round-result');
  assert.ok(resultEvt, 'round must emit round-result');
  return { resultEvt, snap: h.snap(), produced };
}

// 从 result 阶段推进到下一回合 intro 或整场结束
function advanceAfterResult(h) {
  if (h.result()) return 'over';
  h.until((s) => s.phase !== 'result', 8000, 'leave result');
  return h.result() ? 'over' : 'next';
}

function makeValidPayloads() {
  return [{ type: 'shoot' }];
}

// ---------------------------------------------------------------------------
test('插件形状：id/title/tickRate 与返回 API', () => {
  assert.equal(plugin.id, 'quick-draw');
  assert.equal(plugin.title, '闪电拔枪');
  assert.ok(plugin.tickRate >= 20 && plugin.tickRate <= 30, 'tickRate 20-30');
  assert.equal(plugin.tickRate, 30);
  const h = makeHarness();
  assert.equal(typeof h.game.input, 'function');
  assert.equal(typeof h.game.tick, 'function');
  assert.equal(typeof h.game.snapshot, 'function');
  assert.equal(typeof h.game.events, 'function');
  assert.equal(typeof h.game.result, 'function');
  assert.equal(h.result(), null);
});

test('初始为 intro，事件 phase 顺序 intro → ready → armed → go', () => {
  const h = makeHarness({ seed: 7 });
  assert.equal(h.snap().phase, 'intro');
  assert.ok(h.initialEvents.some((e) => e.type === 'round-intro'));
  h.waitPhase('ready');
  h.waitPhase('armed');
  assert.equal(h.snap().round, 1);
  assert.deepEqual(h.snap().scores, [0, 0]);
  assert.equal(h.snap().winsToWin, WINS_TO_WIN);
  assert.equal(h.snap().maxRounds, MAX_ROUNDS);
  h.waitPhase('go');
  const types = h.allEvents.map((e) => e.type);
  assert.ok(types.indexOf('round-intro') < types.indexOf('round-ready'));
  assert.ok(types.indexOf('round-ready') < types.indexOf('round-armed'));
  assert.ok(types.indexOf('round-armed') < types.indexOf('go'));
});

test('intro / ready 阶段输入被忽略（不算抢跑、不推进状态）', () => {
  const h = makeHarness({ seed: 11 });
  assert.equal(h.snap().phase, 'intro');
  h.press(0);
  h.press(1);
  h.game.input(0, { type: 'shoot' });
  assert.equal(h.snap().phase, 'intro');
  assert.deepEqual(h.snap().scores, [0, 0]);
  h.waitPhase('ready');
  // ready 阶段连续按也不应判负
  h.press(0);
  h.press(0);
  h.press(1);
  assert.equal(h.snap().phase, 'ready');
  assert.deepEqual(h.snap().scores, [0, 0]);
  assert.equal(h.result(), null);
  // 仍能正常进入 armed
  h.waitPhase('armed');
  assert.equal(h.snap().phase, 'armed');
});

test('非法输入/未知类型/坏 slot 一律忽略，不会误判抢跑', () => {
  const h = makeHarness({ seed: 13 });
  h.waitPhase('armed');
  const bads = [
    null,
    undefined,
    'shoot',
    123,
    [],
    ['shoot'],
    {},
    { type: 'SHOOT' },
    { type: 'fire' },
    { type: 'shoot ' },
    { type: 'ready' },
    { type: 'shoot2' },
    new String('shoot'),
  ];
  for (const p of bads) {
    h.press(0, p);
    h.press(1, p);
  }
  // 坏 slot
  for (const slot of [-1, 2, 3, 0.5, '0', null, undefined, NaN]) {
    h.game.input(slot, { type: 'shoot' });
  }
  assert.equal(h.snap().phase, 'armed', 'bad inputs must not trigger a false start');
  assert.deepEqual(h.snap().scores, [0, 0]);
  assert.equal(h.allEvents.filter((e) => e.type === 'round-result').length, 0);
});

test('armed 阶段抢跑：抢跑者直接输掉该回合，对手得分；result 阶段输入被忽略', () => {
  const h = makeHarness({ seed: 21 });
  h.waitPhase('armed');
  h.skip(500);
  h.press(0);
  assert.equal(h.snap().phase, 'result');
  const res = h.snap().last;
  assert.equal(res.outcome, 'false-start');
  assert.equal(res.reason, 'false-start');
  assert.equal(res.winner, 1);
  assert.equal(res.loser, 0);
  assert.deepEqual(res.falseStart, [true, false]);
  assert.deepEqual(res.scores, [0, 1]);
  assert.deepEqual(res.reactionMs, [null, null]);
  assert.equal(res.replayed, false);
  assert.equal(res.next, 'next-round');
  assert.ok(res.earlyMs[0] >= 450 && res.earlyMs[0] <= 600, `earlyMs ${res.earlyMs[0]}`);
  assert.equal(res.earlyMs[1], null);
  assert.ok(res.beforeGoMs[0] > 0, 'beforeGoMs recorded');
  assert.equal(h.result(), null);

  const rr = h.allEvents.filter((e) => e.type === 'round-result');
  assert.equal(rr.length, 1);
  assert.equal(rr[0].winner, 1);
  assert.equal(rr[0].outcome, 'false-start');

  // result 阶段双方乱按都无效
  h.press(0);
  h.press(1);
  h.press(1);
  assert.equal(h.snap().phase, 'result');
  assert.deepEqual(h.snap().scores, [0, 1]);
  assert.equal(h.allEvents.filter((e) => e.type === 'round-result').length, 1);

  // 展示 2-3 秒后进入第 2 回合
  const t0 = h.ticks;
  h.waitPhase('intro');
  const gap = (h.ticks - t0) * DT;
  assert.ok(gap >= 2000 && gap <= 3000 + DT, `result display ${gap}ms should be 2-3s`);
  assert.equal(h.snap().round, 2);
  assert.equal(h.snap().replay, 0);
  assert.deepEqual(h.snap().scores, [0, 1]);
});

test('go 后先手：开火到达时间决定胜负，反应毫秒 = 到达时间 - goAt', () => {
  const h = makeHarness({ seed: 31 });
  const go = h.waitPhase('go');
  const goAt = h.snap().goAt;
  assert.equal(goAt, go.now);
  h.jump(180);
  h.press(0);
  // 单发先到：要等确认窗，不能立刻结束
  assert.equal(h.snap().phase, 'go');
  assert.equal(h.result(), null);
  // 未到确认窗
  h.step();
  assert.equal(h.snap().phase, 'go', 'confirm window not yet elapsed');
  const done = h.until((s) => s.phase === 'result', 2000, 'result');
  const res = h.snap().last;
  assert.equal(res.outcome, 'shot');
  assert.equal(res.reason, 'first-shot');
  assert.equal(res.winner, 0);
  assert.equal(res.loser, 1);
  assert.deepEqual(res.reactionMs, [180, null], 'winner reaction is server arrival minus goAt');
  assert.deepEqual(res.scores, [1, 0]);
  assert.equal(res.replayed, false);
  assert.equal(res.final, false);
  assert.equal(res.next, 'next-round');
  assert.ok(h.ticks > 0 && done.result === null);
});

test('第二人慢于 40ms → 先手胜；两人反应都记录（边界 40ms 算先手）', () => {
  // 45ms 差
  {
    const h = makeHarness({ seed: 41 });
    h.waitPhase('go');
    h.jump(200);
    h.press(0);
    h.jump(45);
    h.press(1);
    assert.equal(h.snap().phase, 'result', 'pair resolved immediately');
    const res = h.snap().last;
    assert.equal(res.outcome, 'shot');
    assert.equal(res.winner, 0);
    assert.deepEqual(res.reactionMs, [200, 245]);
    assert.deepEqual(res.scores, [1, 0]);
  }
  // 正好 40ms（不小于 40 → 先手胜，不算同时）
  {
    const h = makeHarness({ seed: 41 });
    h.waitPhase('go');
    h.jump(250);
    h.press(1);
    h.jump(SIMUL_MS);
    h.press(0);
    const res = h.snap().last;
    assert.equal(res.outcome, 'shot');
    assert.equal(res.winner, 1);
    assert.deepEqual(res.reactionMs, [290, 250]);
    assert.equal(res.deltaMs, null);
  }
});

test('同时开火（< 40ms）→ 本回合重赛、不加分、不推进回合号', () => {
  for (const gap of [0, 5, 20, 39]) {
    const h = makeHarness({ seed: 51 });
    h.waitPhase('go');
    h.jump(220);
    h.press(1);
    h.jump(gap);
    h.press(0);
    assert.equal(h.snap().phase, 'result');
    const res = h.snap().last;
    assert.equal(res.outcome, 'simul', `gap=${gap}`);
    assert.equal(res.reason, 'simultaneous');
    assert.equal(res.winner, null);
    assert.equal(res.loser, null);
    assert.equal(res.replayed, true);
    assert.equal(res.final, false);
    assert.equal(res.next, 'replay');
    assert.deepEqual(res.scores, [0, 0]);
    assert.deepEqual(res.reactionMs, [220 + gap, 220]);
    assert.equal(res.deltaMs, gap);
    // 重赛：进入 intro 时 round 不变、replay=1
    h.until((s) => s.phase === 'intro', 6000, 'replay intro');
    assert.equal(h.snap().round, 1);
    assert.equal(h.snap().replay, 1);
    assert.deepEqual(h.snap().scores, [0, 0]);
    const intro = h.allEvents.filter((e) => e.type === 'round-intro').pop();
    assert.equal(intro.replay, 1);
    assert.equal(intro.round, 1);
    assert.ok(intro.introMs <= 1400, 'replay intro is shorter');
  }
});

test('双方超时（约 2.5s 无人开火）→ 重赛；之后的输入被忽略', () => {
  const h = makeHarness({ seed: 61 });
  h.waitPhase('go');
  h.skip(GO_TIMEOUT_MS - 100);
  assert.equal(h.snap().phase, 'go', 'not timed out yet');
  const res = h.until((s) => s.phase === 'result', 1000, 'timeout result').snap.last;
  assert.equal(res.outcome, 'timeout');
  assert.equal(res.reason, 'timeout');
  assert.equal(res.winner, null);
  assert.equal(res.replayed, true);
  assert.deepEqual(res.reactionMs, [null, null]);
  assert.deepEqual(res.scores, [0, 0]);
  assert.equal(res.next, 'replay');
  // 超时后输入无效
  h.press(0);
  h.press(1);
  assert.equal(h.snap().phase, 'result');
  h.until((s) => s.phase === 'intro', 6000, 'replay intro');
  assert.equal(h.snap().round, 1);
  assert.equal(h.snap().replay, 1);
});

test('一人开火、另一人不开火 → 确认窗后先手胜；重复输入与迟到输入无效', () => {
  const h = makeHarness({ seed: 71 });
  h.waitPhase('go');
  h.jump(300);
  h.press(1);
  h.press(1); // 重复开火忽略
  h.jump(10);
  h.press(1); // 仍是同一人重复，不能变成“双方开火”
  assert.equal(h.snap().phase, 'go', 'duplicate shoot must not pair with itself');
  h.until((s) => s.phase === 'result', 2000, 'confirm result');
  const res = h.snap().last;
  assert.equal(res.outcome, 'shot');
  assert.equal(res.winner, 1);
  assert.equal(res.loser, 0);
  assert.deepEqual(res.reactionMs, [null, 300]);
  assert.deepEqual(res.scores, [0, 1]);
  // 结果阶段对手再按也无效
  h.press(0);
  h.jump(10);
  h.press(0);
  assert.equal(h.snap().last.winner, 1);
  assert.deepEqual(h.snap().scores, [0, 1]);
});

test('重复开火不会把先手变成同时；确认窗内第二人慢于 40ms 到达则先手仍胜', () => {
  const h = makeHarness({ seed: 81 });
  h.waitPhase('go');
  h.jump(150);
  h.press(0);
  h.jump(10);
  h.press(0); // 重复
  h.jump(50); // 现在 go+210，距先手 60ms，>= 40
  h.press(1);
  assert.equal(h.snap().phase, 'result');
  const res = h.snap().last;
  assert.equal(res.outcome, 'shot');
  assert.equal(res.winner, 0);
  assert.deepEqual(res.reactionMs, [150, 210]);
});

test('先到 3 胜结束整场：4 回合 3-1 结束；result() 字段与 stats 正确', () => {
  const h = makeHarness({ seed: 91 });
  // R1: P1 先手 180ms 胜，P2 未开火
  let r = playRound(h, { type: 'shot', winner: 0, first: 180 });
  assert.equal(r.resultEvt.final, false);
  assert.equal(advanceAfterResult(h), 'next');
  // R2: P2 先手 240ms 胜，P1 270ms 后开火（差 30ms→同时？注意 270-240=30<40 -> 不行）
  // 改为 P1 在 295ms 开火（差 55ms，先手 P2 胜）
  r = playRound(h, { type: 'shot', winner: 1, first: 240, loserFiresAt: 295 });
  assert.equal(r.resultEvt.outcome, 'shot');
  assert.equal(r.resultEvt.winner, 1);
  assert.deepEqual(r.resultEvt.reactionMs, [295, 240]);
  assert.equal(r.resultEvt.final, false);
  assert.equal(advanceAfterResult(h), 'next');
  // R3: P1 抢跑，P2 得分（P1 0-2? 此时比分应为 [1,2] → 等等：R1 P1 胜 [1,0]，R2 P2 胜 [1,1]，R3 P1 抢跑 → [1,2]）
  r = playRound(h, { type: 'falseStart', slot: 0, afterArmed: 400 });
  assert.equal(r.resultEvt.outcome, 'false-start');
  assert.equal(r.resultEvt.winner, 1);
  assert.deepEqual(r.resultEvt.scores, [1, 2]);
  assert.equal(advanceAfterResult(h), 'next');
  // R4: P1 必须赢否则结束；先模拟 P2 拿不到赛点：实际比分 [1,2]，P2 赛点。让 P1 先手 160ms 胜 → [2,2]
  r = playRound(h, { type: 'shot', winner: 0, first: 160, loserFiresAt: 230 });
  assert.deepEqual(r.resultEvt.scores, [2, 2]);
  assert.equal(r.resultEvt.next, 'next-round');
  assert.equal(advanceAfterResult(h), 'next');
  // R5 决胜局（闪电局）：P1 先手 190ms 胜 → [3,2] 结束
  const goSnap = h.until((s) => s.phase === 'go', 15000, 'decider go').snap;
  assert.equal(goSnap.round, 5);
  assert.equal(goSnap.decider, true);
  r = playRound(h, { type: 'shot', winner: 0, first: 190 });
  assert.equal(r.resultEvt.final, true);
  assert.equal(r.resultEvt.winner, 0);
  assert.equal(r.resultEvt.next, 'match-over');
  assert.deepEqual(r.resultEvt.scores, [3, 2]);
  assert.equal(r.resultEvt.decider, true);
  // 终局展示 2.5-3.2s 后才结算
  assert.equal(h.result(), null, 'still showing the final round result');
  const t0 = h.ticks;
  const fin = h.until((s, res) => res != null, 5000, 'match over');
  const shown = (h.ticks - t0) * DT;
  assert.ok(shown >= 2600 && shown <= 3400, `final result displayed ${shown}ms`);
  const over = fin.result;
  assert.equal(over.winner, 0);
  assert.equal(over.reason, 'first-to-3');
  const st = over.stats;
  assert.deepEqual(st.wins, [3, 2]);
  assert.deepEqual(st.score, [3, 2]);
  assert.deepEqual(st.falseStarts, [1, 0]);
  assert.deepEqual(st.shots, [4, 2]);
  assert.equal(st.simul, 0);
  assert.equal(st.timeouts, 0);
  assert.equal(st.roundsPlayed, 5);
  assert.deepEqual(
    st.reactions.p1.slice().sort((a, b) => a - b),
    [160, 180, 190, 295],
  );
  assert.deepEqual(
    st.reactions.p2.slice().sort((a, b) => a - b),
    [230, 240],
  );
  assert.deepEqual(st.fastestMs, [160, 230]);
  assert.equal(st.avgMs[0], 206, 'avg of 180,295,160,190');
  assert.equal(st.avgMs[1], 235, 'avg of 240,230');
  assert.deepEqual(st.fastest, { slot: 0, ms: 160 });
  // 统一结算格式：App 结算层直接渲染 summary / rows
  assert.equal(st.summary, '3 : 2');
  assert.deepEqual(
    st.rows.map((r) => r.label),
    ['回合胜场', '最快反应', '平均反应', '有效开火', '抢跑次数'],
  );
  assert.deepEqual(st.rows[0], { label: '回合胜场', p1: '3', p2: '2' });
  assert.deepEqual(st.rows[1], { label: '最快反应', p1: '160ms', p2: '230ms' });
  assert.deepEqual(st.rows[2], { label: '平均反应', p1: '206ms', p2: '235ms' });
  assert.deepEqual(st.rows[3], { label: '有效开火', p1: '4', p2: '2' });
  assert.deepEqual(st.rows[4], { label: '抢跑次数', p1: '1', p2: '0' });
  assert.equal(h.snap().phase, 'over');
  assert.equal(h.snap().winner, 0);
  assert.equal(h.snap().last.winner, 0);
  assert.ok(h.allEvents.some((e) => e.type === 'match-over'));
  // 结束后再 tick / 再输入都不改变结果
  const before = JSON.stringify(over);
  h.press(0);
  h.press(1);
  h.step();
  assert.equal(JSON.stringify(h.result()), before);
  assert.equal(h.snap().phase, 'over');
});

test('先到 3 即止：3-0 只打 3 回合；不会出现第 4 回合', () => {
  const h = makeHarness({ seed: 101 });
  for (let i = 0; i < 3; i += 1) {
    const r = playRound(h, { type: 'shot', winner: 1, first: 200 + i * 10 });
    assert.equal(r.resultEvt.winner, 1);
    if (i < 2) assert.equal(advanceAfterResult(h), 'next');
    else {
      assert.equal(r.resultEvt.final, true);
      assert.equal(r.resultEvt.next, 'match-over');
      h.until((s, res) => res != null, 6000, 'over');
    }
  }
  const over = h.result();
  assert.equal(over.winner, 1);
  assert.deepEqual(over.stats.wins, [0, 3]);
  assert.equal(over.stats.roundsPlayed, 3);
  // 没有 round 4 的 intro
  assert.equal(h.allEvents.filter((e) => e.type === 'round-intro').length, 3);
});

test('升级回合：蓄势区间逐回合缩短；2-2 决胜为闪电局（更短 + 假动作）', () => {
  const h = makeHarness({ seed: 2024 });
  const perRound = [];
  const scriptedWinners = [0, 1, 0, 1, 0]; // 前四回合打成 2-2，第 5 回合决胜
  for (let i = 0; i < 5; i += 1) {
    h.until((s) => s.phase === 'armed', 15000, 'armed');
    const armedRound = h.snap().round;
    const armedDecider = h.snap().decider;
    let armedTicks = 0;
    let feintCount = 0;
    let lastFeintEndRel = -1;
    // 在 armed 内逐步走，直到进入 go
    while (h.snap().phase === 'armed') {
      const r = h.step();
      armedTicks += 1;
      for (const e of r.events) {
        if (e.type === 'feint') {
          feintCount += 1;
          assert.ok(Object.prototype.hasOwnProperty.call(FEINT_DUR, e.kind), `valid kind ${e.kind}`);
          assert.equal(e.dur, FEINT_DUR[e.kind]);
          assert.ok(e.at >= 140, 'feint not too early');
          lastFeintEndRel = Math.max(lastFeintEndRel, e.at + e.dur);
        }
        if (e.type === 'go') {
          assert.equal(e.at, r.snap.goAt, 'go event carries at=goAt');
        }
        assert.ok(!('armedMs' in e), 'events must not leak armed duration');
      }
    }
    assert.equal(h.snap().phase, 'go');
    const armedApprox = armedTicks * DT; // 真实 armed 时长落在 (armedApprox-DT, armedApprox]
    const expected = armedDecider
      ? { min: 1200, max: 2300 }
      : {
          1: { min: 1800, max: 4200 },
          2: { min: 1700, max: 3900 },
          3: { min: 1600, max: 3600 },
          4: { min: 1500, max: 3300 },
          5: { min: 1300, max: 2700 },
        }[armedRound];
    assert.ok(expected, `known round ${armedRound}`);
    assert.ok(
      armedApprox >= expected.min - 1 && armedApprox <= expected.max + DT + 1,
      `round ${armedRound}${armedDecider ? ' (decider)' : ''} armed≈${armedApprox} within [${expected.min}, ${expected.max}]`,
    );
    assert.ok(feintCount >= 1, `round ${armedRound} has at least one feint`);
    // 假动作必须在 GO 前至少 ~300ms 结束（按绝对时间推算，留 tick 粒度误差）
    assert.ok(
      lastFeintEndRel >= 0 && lastFeintEndRel <= armedApprox - 280,
      `feint tail gap: end=${lastFeintEndRel}, armed≈${armedApprox}`,
    );
    perRound.push({ round: armedRound, decider: armedDecider, armedApprox, feintCount, scoresBefore: h.snap().scores.slice() });

    // 按 scriptedWinners 打这一回合（P1/P2 交替先手）
    const winner = scriptedWinners[i];
    h.jump(170 + i * 10);
    h.press(winner);
    h.until((s) => s.phase === 'result', 3000, 'result');
    const res = h.snap().last;
    assert.equal(res.outcome, 'shot');
    assert.equal(res.winner, winner);
    if (i < 4) {
      assert.equal(res.final, false, `round ${armedRound} must not end the match`);
      assert.equal(advanceAfterResult(h), 'next');
    } else {
      assert.equal(res.final, true);
      assert.equal(res.next, 'match-over');
      assert.deepEqual(res.scores, [3, 2]);
      h.until((s, rr) => rr != null, 6000, 'over');
    }
  }
  assert.ok(h.result(), 'match should finish');
  assert.equal(h.result().winner, 0);
  assert.equal(perRound.length, 5, 'went the full 5 rounds');
  assert.equal(perRound[4].round, 5);
  assert.equal(perRound[4].decider, true, 'round 5 at 2-2 is the lightning decider');
  assert.deepEqual(perRound[4].scoresBefore, [2, 2]);
  for (const r of perRound.slice(0, 4)) assert.equal(r.decider, false);
  // 第 5 回合（闪电局）蓄势上限明显短于第 1 回合
  assert.ok(perRound[4].armedApprox <= 2300 + DT + 1, 'lightning armed window is shorter');
  assert.ok(perRound[4].armedApprox < 4200, 'lightning round is shorter than round 1 max');
  // 后段回合（2-4）假动作总数不少于 4（升级回合更热闹）
  assert.ok(perRound[1].feintCount + perRound[2].feintCount + perRound[3].feintCount >= 4);
  // 首回合恰好 1 个假动作
  assert.equal(perRound[0].feintCount, 1);
});

test('假动作事件：只在 armed 触发，至少 320ms 尾巴，不与 GO 混淆；rng 可复现', () => {
  // 用多个种子检查首回合的 feint 与 armed 边界
  for (let seed = 1; seed <= 12; seed += 1) {
    const h = makeHarness({ seed });
    h.waitPhase('armed');
    let feintEmittedAt = -1;
    let armedTicks = 0;
    let goIndex = -1;
    let gotFeint = 0;
    const feintsSeen = [];
    while (h.snap().phase === 'armed') {
      const r = h.step();
      armedTicks += 1;
      for (const e of r.events) {
        if (e.type === 'feint') {
          gotFeint += 1;
          assert.equal(r.snap.phase, 'armed', 'feint must be emitted during armed');
          feintsSeen.push(e);
          feintEmittedAt = armedTicks;
        }
        if (e.type === 'go') goIndex = armedTicks;
      }
    }
    assert.equal(h.snap().phase, 'go');
    assert.ok(gotFeint >= 1, `seed ${seed}: at least 1 feint`);
    assert.ok(goIndex >= 1);
    assert.ok(armedTicks * DT >= 1800 - 1 && armedTicks * DT <= 4200 + DT + 1, `seed ${seed} armed`);
    for (const e of feintsSeen) {
      // 假动作完整落在 armed 内，且结尾与 GO 之间留有足够安全空档
      assert.ok(e.at >= 140, 'feint starts after the armed prompt settles');
      assert.ok(e.at + e.dur <= armedTicks * DT - 280, `feint fits before go: ${JSON.stringify(e)}, armed≈${armedTicks * DT}`);
    }
    if (feintEmittedAt >= 0) {
      // 假动作触发时距 GO 至少 500ms
      assert.ok((goIndex - feintEmittedAt) * DT >= 500, `seed ${seed} feint-tail ${(goIndex - feintEmittedAt) * DT}`);
    }
    // 进入 go 后到 result 前不应再出现 feint
    const feintsBefore = h.allEvents.filter((e) => e.type === 'feint').length;
    h.until((s) => s.phase === 'result', 5000, 'timeout result');
    assert.equal(h.allEvents.filter((e) => e.type === 'feint').length, feintsBefore);
  }

  // 相同种子 → 相同事件/快照序列；不同种子 → 至少一次蓄势时长或假动作不同
  function runScript(seed) {
    const h = makeHarness({ seed });
    const trace = [];
    for (let i = 0; i < 900; i += 1) {
      const r = h.step();
      trace.push(JSON.stringify({ s: r.snap, e: r.events.map((x) => ({ ...x, at: x.type === 'go' ? undefined : x.at })) }));
      if (h.snap().phase === 'go' && h.snap().phaseT > 400) break;
    }
    return trace;
  }
  assert.deepEqual(runScript(1234), runScript(1234));
  assert.notDeepEqual(runScript(1234), runScript(4321));
});

test('快照与事件不泄露蓄势时长 / goAt；体积小且可 JSON 序列化', () => {
  const h = makeHarness({ seed: 303 });
  let maxBytes = 0;
  function checkSnap(snap) {
    const json = JSON.stringify(snap);
    assert.equal(typeof json, 'string');
    assert.ok(json.length < 2048, `snapshot too big: ${json.length}`);
    maxBytes = Math.max(maxBytes, json.length);
    if (snap.phase !== 'go') {
      assert.ok(!('goAt' in snap), `goAt leaked in phase ${snap.phase}`);
    }
    if (snap.phase === 'armed') {
      assert.ok(!('phaseMs' in snap), 'phaseMs leaked while armed');
      assert.ok(!('armedMs' in snap) && !('duration' in snap), 'armed duration leaked');
    }
  }
  // 走完前两回合 + 在 armed 中检查快照里的 feint 字段
  h.waitPhase('armed');
  for (let i = 0; i < 20 && h.snap().phase === 'armed'; i += 1) {
    const r = h.step();
    checkSnap(r.snap);
    if (r.snap.feint) {
      assert.ok(['crow', 'tumbleweed', 'sign', 'whistle'].includes(r.snap.feint.kind));
      assert.ok(r.snap.feint.at + r.snap.feint.dur <= 100000);
      assert.ok(r.snap.feint.age >= 0);
    }
    for (const e of r.events) {
      const s = JSON.stringify(e);
      assert.ok(!/armedMs|durationMs|goAt/.test(s), `event leaks timing: ${s}`);
    }
  }
  h.until((s) => s.phase === 'go', 8000, 'go');
  checkSnap(h.snap());
  assert.equal(typeof h.snap().goAt, 'number');
  h.jump(210);
  h.press(0);
  h.until((s) => s.phase === 'result', 3000, 'result');
  checkSnap(h.snap());
  const last = h.snap().last;
  assert.ok(last && typeof last === 'object');
  assert.equal(last.winner, 0);
  // 事件字段检查
  for (const e of h.allEvents) {
    assert.equal(typeof e.type, 'string');
    assert.ok(!('armedMs' in e));
    assert.ok(!('durationMs' in e));
  }
  assert.ok(maxBytes < 2048);
});

test('整场统计：抢跑、超时重赛、同时重赛都计入 stats；重赛不推进回合号', () => {
  const h = makeHarness({ seed: 404 });
  // R1：P2 抢跑 → P1 得分 [1,0]
  let r = playRound(h, { type: 'falseStart', slot: 1, afterArmed: 300 });
  assert.equal(r.resultEvt.outcome, 'false-start');
  assert.deepEqual(r.resultEvt.scores, [1, 0]);
  assert.equal(advanceAfterResult(h), 'next');
  // R2：双方超时 → 重赛；重赛后 P2 先手胜 [1,1]
  r = playRound(h, { type: 'timeout' });
  assert.equal(r.resultEvt.outcome, 'timeout');
  assert.equal(r.resultEvt.replayed, true);
  assert.equal(advanceAfterResult(h), 'next');
  assert.equal(h.snap().phase, 'intro');
  assert.equal(h.snap().round, 2);
  assert.equal(h.snap().replay, 1);
  r = playRound(h, { type: 'shot', winner: 1, first: 260 });
  assert.equal(r.resultEvt.outcome, 'shot');
  assert.equal(r.resultEvt.replay, 1, 'round-result of the replayed attempt carries replay=1');
  assert.deepEqual(r.resultEvt.scores, [1, 1]);
  assert.equal(advanceAfterResult(h), 'next');
  // R3：同时开火 → 重赛；重赛后 P1 先手胜 [2,1]
  r = playRound(h, { type: 'simul', first: 200, gap: 12, firstSlot: 0 });
  assert.equal(r.resultEvt.outcome, 'simul');
  assert.equal(r.resultEvt.deltaMs, 12);
  assert.equal(advanceAfterResult(h), 'next');
  assert.equal(h.snap().round, 3);
  assert.equal(h.snap().replay, 1);
  r = playRound(h, { type: 'shot', winner: 0, first: 190, loserFiresAt: 240 });
  assert.equal(r.resultEvt.replay, 1);
  assert.deepEqual(r.resultEvt.scores, [2, 1]);
  // 注意：2-1 时 R4 若 P1 赢 → [3,1] 结束
  assert.equal(advanceAfterResult(h), 'next');
  r = playRound(h, { type: 'shot', winner: 0, first: 170 });
  assert.equal(r.resultEvt.final, true);
  assert.deepEqual(r.resultEvt.scores, [3, 1]);
  h.until((s, res) => res != null, 6000, 'over');
  const st = h.result().stats;
  assert.equal(h.result().winner, 0);
  assert.deepEqual(st.wins, [3, 1]);
  assert.deepEqual(st.falseStarts, [0, 1]);
  assert.deepEqual(st.shots, [2, 2]);
  assert.equal(st.timeouts, 1);
  assert.equal(st.simul, 1);
  assert.equal(st.roundsPlayed, 6, '4 decided round wins + 2 replays');
  assert.deepEqual(st.fastestMs, [170, 240]);
  assert.deepEqual(st.reactions.p1.slice().sort((a, b) => a - b), [170, 190]);
  assert.deepEqual(st.reactions.p2.slice().sort((a, b) => a - b), [240, 260]);
  assert.deepEqual(st.fastest, { slot: 0, ms: 170 });
});

test('回合结果的展示时长在 2-3s 区间（终局略长）', () => {
  const h = makeHarness({ seed: 505 });
  // 正常回合
  let r = playRound(h, { type: 'shot', winner: 0, first: 180 });
  let t0 = h.ticks;
  h.waitPhase('intro');
  let shown = (h.ticks - t0) * DT;
  assert.ok(shown >= 2300 && shown <= 2800, `normal result shown ${shown}`);
  // 抢跑回合
  r = playRound(h, { type: 'falseStart', slot: 0, afterArmed: 250 });
  t0 = h.ticks;
  h.waitPhase('intro');
  shown = (h.ticks - t0) * DT;
  assert.ok(shown >= 2200 && shown <= 2700, `false-start result shown ${shown}`);
  // 重赛（超时）
  r = playRound(h, { type: 'timeout' });
  t0 = h.ticks;
  h.waitPhase('intro');
  shown = (h.ticks - t0) * DT;
  assert.ok(shown >= 2100 && shown <= 2600, `timeout result shown ${shown}`);
  // 重赛结果之后 intro 更短（约 1.3s）
  t0 = h.ticks;
  h.waitPhase('ready');
  const introShown = (h.ticks - t0) * DT;
  assert.ok(introShown >= 1100 && introShown <= 1500, `replay intro shown ${introShown}`);
});

test('任意 mock rng 极端值（0 / 1 / 异常）不崩、不越界', () => {
  for (const value of [0, 0.999999, 0.5]) {
    const h = makeHarness({ rng: () => value });
    const goInfo = h.until((s) => s.phase === 'go', 15000, 'go');
    assert.equal(goInfo.snap.phase, 'go');
    const goEvt = h.allEvents.find((e) => e.type === 'go');
    assert.ok(goEvt.at > 0);
    // 保证有至少一个假动作
    assert.ok(h.allEvents.some((e) => e.type === 'feint'));
  }
  // rng 返回 NaN / 负数 / 大于 1
  for (const fn of [() => NaN, () => -5, () => 42]) {
    const h = makeHarness({ rng: fn });
    h.until((s) => s.phase === 'go', 15000, 'go');
    assert.equal(h.snap().phase, 'go');
    assert.ok(h.allEvents.some((e) => e.type === 'feint'));
  }
});

test('输入验收：payload 需要的只是 {type:"shoot"}；附加字段被忽略', () => {
  const h = makeHarness({ seed: 606 });
  h.waitPhase('go');
  h.jump(230);
  h.press(0, { type: 'shoot', clientTime: 12345, reactionMs: 1, winner: 0, slot: 1, round: 99 });
  h.until((s) => s.phase === 'result', 2000, 'result');
  const res = h.snap().last;
  assert.equal(res.winner, 0);
  assert.deepEqual(res.reactionMs, [230, null], 'server computes reaction; client values ignored');
  assert.equal(res.round, 1);
});

test('统一结算格式：全场无有效开火时反应显示 —，summary 为胜场比', () => {
  const h = makeHarness({ seed: 909 });
  for (let i = 0; i < 3; i += 1) {
    const r = playRound(h, { type: 'falseStart', slot: 0, afterArmed: 300 });
    assert.equal(r.resultEvt.winner, 1);
    if (i < 2) assert.equal(advanceAfterResult(h), 'next');
    else h.until((s, res) => res != null, 6000, 'over');
  }
  const over = h.result();
  assert.equal(over.winner, 1);
  assert.equal(over.stats.summary, '0 : 3');
  assert.deepEqual(over.stats.rows, [
    { label: '回合胜场', p1: '0', p2: '3' },
    { label: '最快反应', p1: '—', p2: '—' },
    { label: '平均反应', p1: '—', p2: '—' },
    { label: '有效开火', p1: '0', p2: '0' },
    { label: '抢跑次数', p1: '3', p2: '0' },
  ]);
  assert.equal(over.stats.fastest, null);
});

test('纯函数式重复：两个独立 harness 用同 seed 打出相同整场结果', () => {
  function play(seed) {
    const h = makeHarness({ seed });
    for (let i = 0; i < 5; i += 1) {
      const r = playRound(h, { type: 'shot', winner: i % 2, first: 180 + i * 10 });
      if (r.resultEvt.final) {
        h.until((s, res) => res != null, 6000, 'over');
        break;
      }
      advanceAfterResult(h);
    }
    return h.result();
  }
  const a = play(777);
  const b = play(777);
  assert.deepEqual(a, b);
  assert.ok(a && a.stats && a.stats.roundsPlayed >= 3);
});

/* =========================================================================
 * Season 2「深水对决」：模式握手 / 回合规则轮换 / 双枪 / 静音 / 赏金 / 逆风 /
 * 专注→稳手 / 赏金目标 / 扩展赛制 / 结算与隐私
 * ========================================================================= */
function makeS2(opts = {}) {
  let now = 1_800_000_000_000;
  const random = opts.rng || seededRng(opts.seed ?? 2025);
  const ctx = {
    players: [
      { slot: 0, name: '阿电' },
      { slot: 1, name: '小霓' },
    ],
    startAt: now,
    now: () => now,
    rng: random,
  };
  const ctxMode = opts.ctxMode === undefined ? 's2' : opts.ctxMode;
  if (ctxMode) ctx.mode = ctxMode;
  const game = plugin.create(ctx);
  const allEvents = [];
  let ticks = 0;
  const initialEvents = game.events();
  allEvents.push(...initialEvents);
  function drain() {
    const events = game.events();
    allEvents.push(...events);
    return events;
  }
  function step(ms = DT) {
    now += ms;
    ticks += 1;
    game.tick(ms);
    return { snap: game.snapshot(), events: drain(), result: game.result(), now, ticks };
  }
  function jump(ms) {
    now += ms;
    return now;
  }
  function press(slot, ...args) {
    const payload = args.length ? args[0] : { type: 'shoot' };
    game.input(slot, payload);
    return drain();
  }
  function input(slot, payload) {
    game.input(slot, payload);
    return drain();
  }
  function until(pred, maxMs = 30000, label = 'condition') {
    let guard = Math.ceil(maxMs / DT) + 100;
    while (guard > 0) {
      if (pred(game.snapshot(), game.result())) return { snap: game.snapshot(), result: game.result(), now, ticks };
      if (game.result()) return { snap: game.snapshot(), result: game.result(), now, ticks };
      step();
      guard -= 1;
    }
    const s = game.snapshot();
    throw new Error(`until() timed out waiting for ${label}; phase=${s.phase} round=${s.round} replay=${s.replay}`);
  }
  function skip(ms) {
    const n = Math.ceil(ms / DT);
    for (let i = 0; i < n; i += 1) step();
  }
  function waitPhase(name, maxMs = 25000) {
    return until((s) => s.phase === name, maxMs, `phase=${name}`);
  }
  return {
    game,
    get now() {
      return now;
    },
    get ticks() {
      return ticks;
    },
    allEvents,
    initialEvents,
    step,
    jump,
    press,
    input,
    drain,
    until,
    skip,
    waitPhase,
    snap: () => game.snapshot(),
    priv: (slot) => game.snapshotFor(slot),
    result: () => game.result(),
  };
}

const s2Go = (h, round) => h.until((s) => s.phase === 'go' && s.round === round, 30000, `go r${round}`);
const s2Ready = (h, round) => h.until((s) => s.phase === 'ready' && s.round === round, 30000, `ready r${round}`);
const s2Armed = (h, round) => h.until((s) => s.phase === 'armed' && s.round === round, 30000, `armed r${round}`);
const s2Result = (h, round) => h.until((s) => s.phase === 'result' && s.round === round, 6000, `result r${round}`);
const s2NextIntro = (h) => h.until((s) => s.phase === 'intro', 9000, 'next round intro');
const s2Over = (h) => h.until((s, res) => res != null, 9000, 'match over');

function s2SingleWin(h, round, winner, at) {
  s2Go(h, round);
  h.jump(at);
  h.press(winner);
  return s2Result(h, round).snap.last;
}
function s2DoubleWin(h, round, winner, at1, gap) {
  s2Go(h, round);
  h.jump(at1);
  h.press(winner);
  h.jump(gap);
  h.press(winner);
  return s2Result(h, round).snap.last;
}

test('S2 握手：mode 输入只在开局 intro/ready 且未行动时生效；s2 = 7 回合 / 先到 5 分 / 初始专注 1', () => {
  const h = makeS2({ ctxMode: null, seed: 11 });
  assert.equal(h.snap().mode, 'classic');
  assert.equal(h.snap().winsToWin, 3);
  assert.equal(h.snap().maxRounds, 5);
  assert.equal(h.snap().totalRounds, undefined, 'classic snapshot unchanged (no s2 fields)');
  // classic 下 focus 输入被忽略（不结束、不产生事件、不误判抢跑）
  assert.equal(h.input(0, { type: 'focus' }).length, 0);
  assert.equal(h.input(1, { type: 'focus', slot: 0 }).length, 0);
  assert.equal(h.snap().mode, 'classic');
  // 坏 mode 输入忽略
  for (const bad of [null, undefined, 's2', 1, [], {}, { mode: 'x' }, { mode: 's2 ' }, { mode: 'S2' }, { mode: 2 }]) {
    assert.equal(h.input(0, bad).length, 0);
  }
  assert.equal(h.snap().mode, 'classic');
  assert.equal(h.allEvents.filter((e) => e.type === 'mode').length, 0);
  // 合法切换：事件 mode → round-intro
  const evs = h.input(0, { type: 'mode', mode: 's2' });
  assert.deepEqual(evs.map((e) => e.type), ['mode', 'round-intro']);
  const me = evs[0];
  assert.equal(me.mode, 's2');
  assert.equal(me.totalRounds, 7);
  assert.equal(me.winPoints, 5);
  assert.equal(me.focusMax, 3);
  assert.equal(me.focusCost, 2);
  assert.deepEqual(me.focus, [1, 1]);
  assert.equal(me.rules.length, 7);
  assert.deepEqual(me.rules.map((r) => r.key), ['standard', 'double', 'silent', 'bounty', 'crosswind', 'double', 'bountyFinal']);
  assert.deepEqual(me.rules.map((r) => r.points), [1, 1, 1, 2, 1, 1, 2]);
  assert.deepEqual(me.bounties.map((b) => b.id), ['clean', 'ice', 'bounty', 'iron']);
  for (const r of me.rules) {
    for (const k of ['armedMin', 'armedMax', 'feintsMin', 'feintsMax', 'introMs', 'readyMs']) {
      assert.ok(!(k in r), `public rule leaks ${k}`);
    }
    assert.equal(typeof r.name, 'string');
    assert.equal(typeof r.double, 'boolean');
    assert.equal(typeof r.silent, 'boolean');
  }
  assert.equal(evs[1].rule.key, 'standard');
  const s = h.snap();
  assert.equal(s.mode, 's2');
  assert.equal(s.round, 1);
  assert.equal(s.totalRounds, 7);
  assert.equal(s.winPoints, 5);
  assert.equal(s.winsToWin, 5);
  assert.equal(s.maxRounds, 7);
  assert.deepEqual(s.scores, [0, 0]);
  assert.deepEqual(s.focus, [1, 1]);
  assert.deepEqual(s.steady, [false, false]);
  assert.equal(s.focusMax, S2_FOCUS_MAX);
  assert.equal(s.focusCost, S2_FOCUS_COST);
  assert.equal(s.rule.key, 'standard');
  assert.equal(s.rule.points, 1);
  assert.deepEqual(s.bounties, { p1: [], p2: [] });
  // 第二次 mode 输入无效
  assert.equal(h.input(1, { type: 'mode', mode: 's2' }).length, 0);
  assert.equal(h.input(0, { type: 'mode', mode: 's2' }).length, 0);

  // classic 一直拖到 armed 后再发 mode：无效
  const c = makeS2({ ctxMode: null, seed: 12 });
  c.waitPhase('armed');
  assert.equal(c.input(0, { type: 'mode', mode: 's2' }).length, 0);
  assert.equal(c.snap().mode, 'classic');

  // 直接 ctx.mode='s2'：开局即 s2（无 mode 事件）
  const d = makeS2({ seed: 13 });
  assert.equal(d.snap().mode, 's2');
  assert.equal(d.snap().winsToWin, S2_WIN_POINTS);
  assert.deepEqual(d.initialEvents.map((e) => e.type), ['round-intro']);
  assert.equal(d.initialEvents[0].rule.key, 'standard');
  assert.equal(d.initialEvents[0].rule.value, undefined);
});

test('S2 赛制：7 回合规则轮换 + 分值；打满 7 回合 5:4 决胜（赏金决胜局 2 分）', () => {
  const h = makeS2({ seed: 222 });
  // R1 标准：P1 300ms 胜
  let r = s2SingleWin(h, 1, 0, 300);
  assert.equal(r.outcome, 'shot');
  assert.equal(r.rule.key, 'standard');
  assert.equal(r.points, 1);
  assert.deepEqual(r.scores, [1, 0]);
  assert.equal(r.final, false);
  assert.equal(r.scores.length, 2);
  s2NextIntro(h);
  // R2 双枪：P2 首枪 230 → 第二枪 +60 = 290ms 完成；P1 不按
  r = s2DoubleWin(h, 2, 1, 230, 60);
  assert.equal(r.rule.key, 'double');
  assert.equal(r.rule.double, true);
  assert.equal(r.outcome, 'shot');
  assert.equal(r.winner, 1);
  assert.deepEqual(r.reactionMs, [null, 290]);
  assert.deepEqual(r.firstTapMs, [null, 230]);
  assert.deepEqual(r.tapCounts, [0, 2]);
  assert.deepEqual(r.scores, [1, 1]);
  s2NextIntro(h);
  // R3 静音：P1 300ms 胜（服务端判定同普通局）
  r = s2SingleWin(h, 3, 0, 300);
  assert.equal(r.rule.key, 'silent');
  assert.equal(r.rule.silent, true);
  assert.deepEqual(r.scores, [2, 1]);
  s2NextIntro(h);
  // R4 赏金（2 分）：P2 400ms 胜 → 2:3
  r = s2SingleWin(h, 4, 1, 400);
  assert.equal(r.rule.key, 'bounty');
  assert.equal(r.points, 2);
  assert.equal(r.rule.points, 2);
  assert.deepEqual(r.scores, [2, 3]);
  assert.equal(r.final, false);
  assert.ok(r.bountyEarned[1].includes('bounty'));
  s2NextIntro(h);
  // R5 逆风：P1 300ms 胜 → 3:3
  r = s2SingleWin(h, 5, 0, 300);
  assert.equal(r.rule.key, 'crosswind');
  assert.deepEqual(r.scores, [3, 3]);
  s2NextIntro(h);
  // R6 双枪：P1 只点一枪（240ms）未完成；P2 首枪 250 + 第二枪 +70 = 320 完成 → 3:4
  s2Go(h, 6);
  h.jump(240);
  h.press(0);
  h.jump(10);
  h.press(1);
  h.jump(70);
  h.press(1);
  r = s2Result(h, 6).snap.last;
  assert.equal(r.rule.key, 'double');
  assert.equal(r.winner, 1);
  assert.deepEqual(r.reactionMs, [null, 320]);
  assert.deepEqual(r.firstTapMs, [null, 250]);
  assert.deepEqual(r.tapCounts, [1, 2]);
  assert.deepEqual(r.scores, [3, 4]);
  assert.equal(r.final, false);
  s2NextIntro(h);
  // R7 赏金决胜：P1 300ms 胜 → 5:4 终局
  const go7 = s2Go(h, 7);
  assert.equal(go7.snap.decider, true);
  assert.equal(go7.snap.rule.key, 'bountyFinal');
  h.jump(300);
  h.press(0);
  r = s2Result(h, 7).snap.last;
  assert.equal(r.rule.key, 'bountyFinal');
  assert.equal(r.points, 2);
  assert.equal(r.decider, true);
  assert.equal(r.final, true);
  assert.equal(r.next, 'match-over');
  assert.equal(r.matchWinner, 0);
  assert.deepEqual(r.scores, [5, 4]);
  assert.equal(h.result(), null, 'final round result is still on display');
  s2Over(h);
  const over = h.result();
  assert.equal(over.winner, 0);
  assert.equal(over.reason, 'first-to-5');
  const st = over.stats;
  assert.equal(st.mode, 's2');
  assert.equal(st.summary, '5 : 4');
  assert.equal(st.winPoints, 5);
  assert.equal(st.totalRounds, 7);
  assert.deepEqual(st.wins, [5, 4]);
  assert.deepEqual(st.shots, [4, 3]);
  assert.deepEqual(st.falseStarts, [0, 0]);
  assert.deepEqual(st.fastestMs, [300, 290]);
  assert.deepEqual(st.avgMs, [300, 337]);
  assert.deepEqual(st.reactions.p1, [300, 300, 300, 300]);
  assert.deepEqual(st.reactions.p2, [290, 400, 320]);
  assert.deepEqual(st.bounties.p1, ['bounty', 'clean']);
  assert.deepEqual(st.bounties.p2, ['ice', 'bounty', 'clean']);
  assert.deepEqual(st.bountyCounts, [2, 3]);
  assert.deepEqual(st.bountyNames.p2, ['闪电快手', '赏金猎人', '零失误']);
  assert.deepEqual(st.absorbed, [0, 0]);
  assert.deepEqual(st.earlyPresses, [0, 0]);
  assert.deepEqual(st.focusLeft, [3, 3]);
  assert.deepEqual(st.rows.map((x) => x.label), ['回合得分', '最快反应', '平均反应', '有效开火', '抢跑次数', '赏金目标', '稳手挡枪']);
  assert.deepEqual(st.rows[0], { label: '回合得分', p1: '5', p2: '4' });
  assert.deepEqual(st.rows[1], { label: '最快反应', p1: '300ms', p2: '290ms' });
  assert.deepEqual(st.rows[2], { label: '平均反应', p1: '300ms', p2: '337ms' });
  assert.deepEqual(st.rows[3], { label: '有效开火', p1: '4', p2: '3' });
  assert.deepEqual(st.rows[4], { label: '抢跑次数', p1: '0', p2: '0' });
  assert.deepEqual(st.rows[5], { label: '赏金目标', p1: '2/4', p2: '3/4' });
  assert.deepEqual(st.rows[6], { label: '稳手挡枪', p1: '0', p2: '0' });
  assert.equal(h.allEvents.filter((e) => e.type === 'round-intro').length, 7);
});

test('S2 提前结束：赢下 R4 赏金局到 5 分即终局（5:0），不会硬打第 5 回合', () => {
  const h = makeS2({ seed: 303 });
  let r = s2SingleWin(h, 1, 0, 300);
  assert.equal(r.final, false);
  s2NextIntro(h);
  r = s2DoubleWin(h, 2, 0, 200, 80);
  assert.equal(r.final, false);
  s2NextIntro(h);
  r = s2SingleWin(h, 3, 0, 300);
  assert.equal(r.final, false);
  s2NextIntro(h);
  r = s2SingleWin(h, 4, 0, 350);
  assert.equal(r.rule.key, 'bounty');
  assert.equal(r.points, 2);
  assert.equal(r.final, true);
  assert.equal(r.next, 'match-over');
  assert.deepEqual(r.scores, [5, 0]);
  s2Over(h);
  const over = h.result();
  assert.equal(over.winner, 0);
  assert.equal(over.reason, 'first-to-5');
  assert.equal(over.stats.summary, '5 : 0');
  assert.equal(over.stats.roundsPlayed, 4);
  assert.equal(h.allEvents.filter((e) => e.type === 'round-intro').length, 4);
});

test('S2 双枪：一发不算完成；两发间隔 >0.5s 重新起算；只点一发 → 超时重赛', () => {
  // 双枪局在 R2：先正常打完 R1（P1 300ms 胜）进入 R2。
  function enterDouble(seed) {
    const h = makeS2({ seed });
    s2SingleWin(h, 1, 0, 300);
    s2NextIntro(h);
    assert.equal(h.snap().round, 2);
    assert.equal(h.snap().rule.key, 'double');
    return h;
  }
  // 1) 只点一发 → 超时重赛
  {
    const h = enterDouble(31);
    s2Go(h, 2);
    h.jump(500);
    h.press(0);
    h.until((s) => s.phase === 'result', 5000, 'timeout result');
    const r = h.snap().last;
    assert.equal(r.outcome, 'timeout');
    assert.equal(r.replayed, true);
    assert.equal(r.next, 'replay');
    assert.equal(r.rule.key, 'double');
    assert.deepEqual(r.reactionMs, [null, null]);
    assert.deepEqual(r.scores, [1, 0]);
    assert.deepEqual(r.tapCounts, [1, 0]);
    assert.equal(h.snap().round, 2);
    assert.equal(h.result(), null);
    h.until((s) => s.phase === 'intro', 6000, 'replay intro');
    assert.equal(h.snap().replay, 1);
    assert.equal(h.snap().rule.key, 'double');
  }
  // 2) 间隔 > 500ms：第二下变成新的第一发，需要第三下才完成
  {
    const h = enterDouble(32);
    s2Go(h, 2);
    h.jump(150);
    h.press(0);
    h.jump(560);
    h.press(0); // 710ms：超过 500ms 窗口 → 作为新第一发，不完成
    assert.equal(h.snap().phase, 'go');
    assert.equal(h.snap().last, undefined);
    h.jump(100);
    h.press(0); // 810ms：完成；firstTap = 710
    h.until((s) => s.phase === 'result', 2000, 'result');
    const r = h.snap().last;
    assert.equal(r.outcome, 'shot');
    assert.equal(r.winner, 0);
    assert.deepEqual(r.reactionMs, [810, null]);
    assert.deepEqual(r.firstTapMs, [710, null]);
    assert.deepEqual(r.tapCounts, [3, 0]);
    assert.deepEqual(r.scores, [2, 0]);
  }
  // 3) 刚好 500ms 仍算完成
  {
    const h = enterDouble(33);
    s2Go(h, 2);
    h.jump(200);
    h.press(0);
    h.jump(S2_DOUBLE_WINDOW_MS);
    h.press(0);
    h.until((s) => s.phase === 'result', 2000, 'result');
    const r = h.snap().last;
    assert.deepEqual(r.reactionMs, [200 + S2_DOUBLE_WINDOW_MS, null]);
    assert.deepEqual(r.firstTapMs, [200, null]);
  }
  // 4) 完成后的多余按键被忽略
  {
    const h = enterDouble(34);
    s2Go(h, 2);
    h.jump(200);
    h.press(0);
    h.jump(100);
    h.press(0);
    const evs = h.press(0); // 完成后第三下
    assert.equal(evs.length, 0);
    h.until((s) => s.phase === 'result', 2000, 'result');
    const r = h.snap().last;
    assert.deepEqual(r.reactionMs, [300, null]);
    assert.deepEqual(r.tapCounts, [2, 0]);
  }
  // 5) 双枪局的 armed 开火仍是普通抢跑（不是第一发）
  {
    const h = enterDouble(35);
    s2Armed(h, 2);
    h.skip(300);
    h.press(1);
    const r = h.snap().last;
    assert.equal(r.outcome, 'false-start');
    assert.equal(r.rule.key, 'double');
    assert.equal(r.winner, 0);
    assert.deepEqual(r.tapCounts, [0, 0]);
    assert.deepEqual(r.scores, [2, 0]);
  }
});

test('S2 双枪：双方完成差 <40ms → 重赛；≥40ms 先完成者胜；确认窗内无人完成 → 只算先手', () => {
  function enterDouble(seed) {
    const h = makeS2({ seed });
    s2SingleWin(h, 1, 0, 300);
    s2NextIntro(h);
    return h;
  }
  // 同时（差 10ms）
  {
    const h = enterDouble(41);
    s2Go(h, 2);
    h.jump(200);
    h.press(0); // P1 第一发 200
    h.jump(10);
    h.press(1); // P2 第一发 210
    h.jump(70);
    h.press(0); // P1 完成 280
    h.jump(10);
    h.press(1); // P2 完成 290
    assert.equal(h.snap().phase, 'result');
    const r = h.snap().last;
    assert.equal(r.outcome, 'simul');
    assert.equal(r.rule.key, 'double');
    assert.equal(r.winner, null);
    assert.deepEqual(r.reactionMs, [280, 290]);
    assert.equal(r.deltaMs, 10);
    assert.equal(r.replayed, true);
    assert.deepEqual(r.scores, [1, 0]);
    assert.equal(r.next, 'replay');
    h.until((s) => s.phase === 'intro', 6000, 'replay intro');
    assert.equal(h.snap().round, 2);
    assert.equal(h.snap().replay, 1);
    assert.equal(h.snap().rule.key, 'double');
  }
  // 第二人慢 45ms（≥40）：先完成者胜，双方反应都记录
  {
    const h = enterDouble(42);
    s2Go(h, 2);
    h.jump(200);
    h.press(0);
    h.jump(10);
    h.press(1);
    h.jump(60);
    h.press(0); // P1 完成 270
    h.jump(45);
    h.press(1); // P2 完成 315 → 差 45
    const r = h.snap().last;
    assert.equal(r.outcome, 'shot');
    assert.equal(r.winner, 0);
    assert.deepEqual(r.reactionMs, [270, 315]);
    assert.equal(r.deltaMs, null);
    assert.deepEqual(r.scores, [2, 0]);
  }
  // 先完成者等确认窗：第二人 100ms 后才完成 → 只算先手，第二人没有反应
  {
    const h = enterDouble(43);
    s2Go(h, 2);
    h.jump(200);
    h.press(0);
    h.jump(60);
    h.press(0); // complete at 260
    h.jump(50);
    h.press(1); // P2 第一发 at 310
    h.until((s) => s.phase === 'result', 2000, 'confirm');
    const r = h.snap().last;
    assert.equal(r.outcome, 'shot');
    assert.equal(r.winner, 0);
    assert.deepEqual(r.reactionMs, [260, null]);
    assert.deepEqual(r.tapCounts, [2, 1]);
    assert.deepEqual(r.firstTapMs, [200, null]);
    // 结果阶段 P2 再按无效
    assert.equal(h.press(1).length, 0);
  }
});

test('S2 专注：撑过假动作才涨（上限 3）；抢跑者不涨；跨回合保留', () => {
  // 场景 1：R1 P1 在第一个假动作之后抢跑 → P1 不涨，P2 涨 1
  {
    const h = makeS2({ seed: 51 });
    assert.deepEqual(h.snap().focus, [S2_FOCUS_START, S2_FOCUS_START]);
    s2Armed(h, 1);
    h.skip(600); // 第一个假动作 at 300..470 已触发
    h.press(0);
    const r = h.snap().last;
    assert.equal(r.outcome, 'false-start');
    assert.equal(r.rule.key, 'standard');
    assert.deepEqual(r.scores, [0, 1]);
    assert.deepEqual(r.focusGained, [0, 1]);
    assert.deepEqual(r.focusAfter, [1, 2]);
    assert.deepEqual(h.snap().focus, [1, 2]);
    assert.equal(r.final, false);
    // 补满第 2 回合（双枪）：P2 完成 150+60=210 → 再 +feints（封顶 3）
    s2NextIntro(h);
    const r2 = s2DoubleWin(h, 2, 1, 150, 60);
    assert.ok(r2.focusAfter[1] <= S2_FOCUS_MAX);
    assert.equal(r2.focusGained[0] > 0, true, 'P1 held feints in R2 → gains focus');
    assert.ok(r2.focusAfter[0] >= 2 && r2.focusAfter[0] <= 3);
  }
  // 场景 2：双方撑过假动作 → 每回合按假动作数涨；到上限后不再涨
  {
    const h = makeS2({ seed: 52 });
    s2Go(h, 1);
    h.jump(300);
    h.press(0);
    h.until((s) => s.phase === 'result', 2000, 'r1 result');
    let r = h.snap().last;
    assert.deepEqual(r.focusAfter, [2, 2]);
    assert.deepEqual(r.focusGained, [1, 1]);
    s2NextIntro(h);
    // R2 双枪：P1 完成 200+60 = 260
    r = s2DoubleWin(h, 2, 0, 200, 60);
    const feints2 = h.allEvents.filter((e) => e.type === 'feint').length - 1; // R1 恰好 1 个
    assert.ok(feints2 >= 1, 'double round has at least 1 feint');
    assert.deepEqual(r.focusAfter, [3, 3]);
    assert.deepEqual(r.focusGained, [1, 1]);
    s2NextIntro(h);
    r = s2SingleWin(h, 3, 1, 300);
    assert.deepEqual(r.focusAfter, [3, 3]);
    assert.deepEqual(r.focusGained, [0, 0]);
  }
});

test('S2 稳手：花 2 专注挡下一次 armed 开火、回合继续；第二下照常抢跑；稳手不跨回合', () => {
  const h = makeS2({ seed: 61 });
  s2SingleWin(h, 1, 0, 300);
  s2NextIntro(h);
  assert.deepEqual(h.snap().focus, [2, 2]);
  // R2（双枪）ready 阶段 P1 开稳手
  s2Ready(h, 2);
  const fev = h.input(0, { type: 'focus' });
  assert.equal(fev.length, 1);
  assert.equal(fev[0].type, 'focus');
  assert.equal(fev[0].slot, 0);
  assert.equal(fev[0].focus, 0);
  assert.equal(fev[0].steady, true);
  assert.deepEqual(h.snap().focus, [0, 2]);
  assert.deepEqual(h.snap().steady, [true, false]);
  // 重复开稳手无效
  assert.equal(h.input(0, { type: 'focus' }).length, 0);
  // armed：P1 第一下被挡下
  s2Armed(h, 2);
  h.skip(200);
  const bev = h.press(0);
  assert.equal(bev.length, 1);
  assert.equal(bev[0].type, 'steady');
  assert.equal(bev[0].slot, 0);
  assert.equal(h.snap().phase, 'armed');
  assert.deepEqual(h.snap().scores, [1, 0]);
  assert.deepEqual(h.snap().steady, [false, false]);
  assert.deepEqual(h.snap().focus, [0, 2]);
  // 再按一下（还在 armed）→ 抢跑判负，P2 拿分
  h.skip(100);
  h.press(0);
  const r = h.snap().last;
  assert.equal(r.outcome, 'false-start');
  assert.equal(r.winner, 1);
  assert.deepEqual(r.scores, [1, 1]);
  assert.equal(r.rule.key, 'double');
  assert.deepEqual(r.falseStart, [true, false]);
  assert.equal(r.focusAfter[0], 0, 'P1 early-pressed & used steady → no focus gain');
  assert.ok(r.focusAfter[1] >= 2 && r.focusAfter[1] <= S2_FOCUS_MAX);
  assert.deepEqual(r.focusGained, [0, r.focusGained[1]]);
  assert.deepEqual(r.steadyUsed, [true, false]);
  assert.equal(r.final, false);
  // 下一回合稳手不保留
  h.until((s) => s.phase === 'intro', 8000, 'next intro');
  assert.deepEqual(h.snap().steady, [false, false]);
  assert.deepEqual(h.snap().focus, r.focusAfter);
});

test('S2 专注/稳手输入的边界：不足 2、阶段不对、payload 非法一律忽略；slot 以服务端参数为准', () => {
  const h = makeS2({ seed: 71 });
  // 初始 focus 1，不够 2：ready 开稳手无效
  s2Ready(h, 1);
  assert.equal(h.input(0, { type: 'focus' }).length, 0);
  assert.deepEqual(h.snap().focus, [1, 1]);
  assert.deepEqual(h.snap().steady, [false, false]);
  // intro 阶段无效
  const k = makeS2({ seed: 72 });
  assert.equal(k.input(0, { type: 'focus' }).length, 0);
  assert.equal(k.input(1, { type: 'focus' }).length, 0);
  // 拿够 2 后：go 阶段开稳手无效（太晚）
  s2Go(h, 1);
  h.jump(250);
  h.press(0);
  h.until((s) => s.phase === 'result', 2000, 'r1 result');
  assert.deepEqual(h.snap().focus, [2, 2]);
  s2NextIntro(h);
  s2Go(h, 2);
  assert.equal(h.input(0, { type: 'focus' }).length, 0);
  assert.deepEqual(h.snap().focus, [2, 2]);
  assert.deepEqual(h.snap().steady, [false, false]);

  // 坏 payload + slot 权威
  const q = makeS2({ seed: 73 });
  s2SingleWin(q, 1, 0, 300);
  s2NextIntro(q);
  assert.deepEqual(q.snap().focus, [2, 2]);
  for (const bad of [null, undefined, 'focus', 1, [], {}, { type: 'focus2' }, { type: 'FOCUS' }, { type: 'shoot2' }]) {
    assert.equal(q.input(0, bad).length, 0);
  }
  assert.deepEqual(q.snap().focus, [2, 2]);
  s2Ready(q, 2);
  // 用 slot=1 调 focus：只扣 P2 的专注、只给 P2 稳手（payload.slot 被忽略）
  const fe2 = q.input(1, { type: 'focus', slot: 0 });
  assert.equal(fe2.length, 1);
  assert.equal(fe2[0].slot, 1);
  assert.equal(fe2[0].focus, 0);
  assert.deepEqual(q.snap().focus, [2, 0]);
  assert.deepEqual(q.snap().steady, [false, true]);
  // 再让 P1 开稳手（带多余字段也忽略）
  const fe1 = q.input(0, { type: 'focus', extra: 1, slot: 1 });
  assert.equal(fe1.length, 1);
  assert.equal(fe1[0].slot, 0);
  assert.deepEqual(q.snap().focus, [0, 0]);
  assert.deepEqual(q.snap().steady, [true, true]);
  // 专注不足后再按无效
  assert.equal(q.input(0, { type: 'focus' }).length, 0);
  assert.equal(q.input(1, { type: 'focus' }).length, 0);
});

test('S2 赏金目标：闪电快手严格 <300ms（299 给 300 不给）；铁壁；零失误（稳手挡下也算提前扣扳机）', () => {
  // 边界：300ms 不给；299ms 给
  {
    const h = makeS2({ seed: 81 });
    let r = s2SingleWin(h, 1, 0, S2_ICE_MS); // 300ms
    assert.equal(r.reactionMs[0], 300);
    assert.deepEqual(r.bountyEarned, [[], []]);
    assert.deepEqual(r.scores, [1, 0]);
    s2NextIntro(h);
    // R2 双枪：P2 首枪 200 → 第二枪 +99 = 299ms 完成
    r = s2DoubleWin(h, 2, 1, 200, 99);
    assert.deepEqual(r.reactionMs, [null, 299]);
    assert.deepEqual(r.bountyEarned, [[], ['ice']]);
    assert.deepEqual(r.scores, [1, 1]);
    s2NextIntro(h);
    // R3 静音：P2 300ms 胜 → 不再给 ice
    r = s2SingleWin(h, 3, 1, 300);
    assert.deepEqual(r.bountyEarned, [[], []]);
    assert.deepEqual(r.scores, [1, 2]);
  }
  // 铁壁 + 零失误
  {
    const h = makeS2({ seed: 82 });
    s2SingleWin(h, 1, 0, 300); // P1 300ms 胜；双方 focus 2；无 early
    s2NextIntro(h);
    s2Ready(h, 2);
    h.input(0, { type: 'focus' }); // P1 稳手（focus 0）
    s2Armed(h, 2);
    h.skip(150);
    h.press(0); // 被稳手挡下
    assert.deepEqual(h.snap().steady, [false, false]);
    assert.equal(h.snap().phase, 'armed');
    // 等 GO 后 P1 完成双枪：260 + 70 = 330ms（≥300 不触发闪电快手）
    s2Go(h, 2);
    h.jump(260);
    h.press(0);
    h.jump(70);
    h.press(0);
    h.until((s) => s.phase === 'result', 2000, 'r2 result');
    let r = h.snap().last;
    assert.equal(r.outcome, 'shot');
    assert.equal(r.winner, 0);
    assert.deepEqual(r.reactionMs, [330, null]);
    assert.deepEqual(r.bountyEarned, [['iron'], []]);
    assert.deepEqual(r.scores, [2, 0]);
    assert.equal(r.focusAfter[0], 0, 'used steady: no focus gain');
    assert.deepEqual(r.steadyUsed, [true, false]);
    s2NextIntro(h);
    // R3 静音 P1 300ms 胜；R4 赏金局 P1 300ms 胜 → 2+1+2=5 终局（R1 1 + R2 1 + R3 1 + R4 2）
    s2SingleWin(h, 3, 0, 300);
    s2NextIntro(h);
    r = s2SingleWin(h, 4, 0, 300);
    assert.equal(r.final, true);
    assert.deepEqual(r.scores, [5, 0]);
    s2Over(h);
    const over = h.result();
    assert.equal(over.reason, 'first-to-5');
    const st = over.stats;
    assert.deepEqual(st.earlyPresses, [1, 0]);
    assert.deepEqual(st.absorbed, [1, 0]);
    // P1 提前扣过扳机（被稳手挡下也算）→ 没零失误；P2 从未提前扣 → 有零失误
    assert.deepEqual(st.bounties.p1, ['iron', 'bounty']);
    assert.deepEqual(st.bounties.p2, ['clean']);
    assert.deepEqual(st.bountyCounts, [2, 1]);
    assert.deepEqual(st.bountyNames.p1, ['铁壁', '赏金猎人']);
    assert.deepEqual(st.bountyNames.p2, ['零失误']);
    assert.deepEqual(st.rows.find((x) => x.label === '赏金目标'), { label: '赏金目标', p1: '2/4', p2: '1/4' });
    assert.deepEqual(st.rows.find((x) => x.label === '稳手挡枪'), { label: '稳手挡枪', p1: '1', p2: '0' });
    assert.equal(st.rows.find((x) => x.label === '回合得分').p1, '5');
  }
});

test('S2 抢跑：赏金局抢跑对手得 2 分；双枪局抢跑不算第一发；零失误会被打断', () => {
  const h = makeS2({ seed: 91 });
  s2SingleWin(h, 1, 0, 300);
  s2NextIntro(h);
  s2DoubleWin(h, 2, 0, 200, 80);
  s2NextIntro(h);
  s2SingleWin(h, 3, 0, 300);
  s2NextIntro(h);
  // R4 赏金局：P1 抢跑 → P2 得 2 分，比分 3:2
  s2Armed(h, 4);
  h.skip(420);
  h.press(0);
  let r = h.snap().last;
  assert.equal(r.outcome, 'false-start');
  assert.equal(r.rule.key, 'bounty');
  assert.equal(r.points, 2);
  assert.equal(r.winner, 1);
  assert.deepEqual(r.scores, [3, 2]);
  assert.equal(r.final, false);
  s2NextIntro(h);
  // R5 逆风：P1 300ms 胜 → 4:2
  r = s2SingleWin(h, 5, 0, 300);
  assert.deepEqual(r.scores, [4, 2]);
  assert.equal(r.final, false);
  s2NextIntro(h);
  // R6 双枪：P2 在 armed 抢跑 → 不是第一发、不补分；P1 得 1 分 → 5:2 终局
  s2Armed(h, 6);
  h.skip(500);
  h.press(1);
  r = h.snap().last;
  assert.equal(r.outcome, 'false-start');
  assert.equal(r.rule.key, 'double');
  assert.equal(r.winner, 0);
  assert.deepEqual(r.scores, [5, 2]);
  assert.equal(r.final, true);
  assert.deepEqual(r.reactionMs, [null, null]);
  assert.deepEqual(r.falseStart, [false, true]);
  s2Over(h);
  const over = h.result();
  assert.equal(over.winner, 0);
  assert.equal(over.reason, 'first-to-5');
  assert.equal(over.stats.summary, '5 : 2');
  assert.deepEqual(over.stats.falseStarts, [1, 1]);
  assert.deepEqual(over.stats.bounties.p1.includes('clean'), false);
  assert.deepEqual(over.stats.bounties.p2.includes('clean'), false);
});

test('S2 公平/隐私：armed 不泄露蓄势时长/goAt；公开规则与事件不含 armed 区间；快照 < 2KB', () => {
  const h = makeS2({ seed: 101 });
  let maxBytes = 0;
  const leakRe = /armedMin|armedMax|armedMs|feintsMin|feintsMax|introMs|readyMs/;
  const evtLeakRe = /armedMin|armedMax|armedMs|feintsMin|feintsMax/;
  function check(snap) {
    const json = JSON.stringify(snap);
    maxBytes = Math.max(maxBytes, json.length);
    assert.ok(json.length < 2048, 'snapshot too big: ' + json.length);
    assert.ok(!leakRe.test(json), 'snapshot leaks rule internals: ' + json);
    if (snap.phase === 'armed') {
      assert.ok(!('goAt' in snap), 'goAt leaked while armed');
      assert.ok(!('phaseMs' in snap), 'phaseMs leaked while armed');
      assert.ok(!('target' in snap) && !('clue' in snap));
    }
    if (snap.phase !== 'go') assert.ok(!('goAt' in snap), 'goAt in ' + snap.phase);
    if (snap.rule) for (const k of ['armedMin', 'armedMax', 'feintsMin', 'feintsMax', 'introMs', 'readyMs']) assert.ok(!(k in snap.rule), 'rule leaks ' + k);
  }
  function checkEvents(events) {
    for (const e of events) assert.ok(!evtLeakRe.test(JSON.stringify(e)), 'event leaks rule internals: ' + JSON.stringify(e));
  }
  s2Armed(h, 1);
  for (let i = 0; i < 30; i += 1) {
    const r = h.step();
    check(r.snap);
    checkEvents(r.events);
    if (r.snap.phase !== 'armed') break;
  }
  s2Go(h, 1);
  check(h.snap());
  assert.equal(typeof h.snap().goAt, 'number');
  assert.equal(h.snap().rule.key, 'standard');
  h.jump(300);
  h.press(0);
  h.until((s) => s.phase === 'result', 3000, 'r1 result');
  check(h.snap());
  s2NextIntro(h);
  check(h.snap());
  s2DoubleWin(h, 2, 1, 220, 60);
  check(h.snap());
  s2NextIntro(h);
  s2SingleWin(h, 3, 0, 300);
  s2NextIntro(h);
  s2SingleWin(h, 4, 1, 300); // R4 赏金局 P2 胜（+2）→ 2:3
  s2NextIntro(h);
  s2SingleWin(h, 5, 0, 300); // 3:3
  s2NextIntro(h);
  s2DoubleWin(h, 6, 1, 200, 60); // R6 双枪 P2 胜 → 3:4
  s2NextIntro(h);
  const go7 = s2Go(h, 7);
  check(go7.snap);
  assert.equal(go7.snap.decider, true);
  assert.equal(go7.snap.rule.key, 'bountyFinal');
  h.jump(300);
  h.press(0);
  h.until((s) => s.phase === 'result', 3000, 'r7 result');
  check(h.snap());
  s2Over(h);
  checkEvents(h.allEvents);
  const over = h.result();
  assert.equal(over.winner, 0);
  assert.equal(over.stats.summary, '5 : 4');
  assert.ok(maxBytes < 2048, `max snapshot ${maxBytes}`);
});

test('S2 输入防御：坏 slot / 非法 payload / 未知类型安全忽略；结束后的输入无效', () => {
  const h = makeS2({ seed: 111 });
  s2Go(h, 1);
  const base = JSON.stringify(h.snap());
  for (const bad of [
    null,
    undefined,
    'shoot',
    5,
    [],
    {},
    { type: 'shoot2' },
    { type: 'Shoot' },
    { type: 'skill', skill: 'swap' },
    { type: 'mode', mode: 's2' },
    { type: 'confirm' },
  ]) {
    for (const slot of [0, 1]) assert.doesNotThrow(() => h.game.input(slot, bad));
  }
  for (const slot of [-1, 2, '0', 0.5, null, undefined, NaN, Infinity, [], {}]) {
    assert.doesNotThrow(() => h.game.input(slot, { type: 'shoot' }));
  }
  assert.equal(JSON.stringify(h.snap()), base);
  // 合法第一发后正常收尾
  h.jump(300);
  h.press(0);
  h.until((s) => s.phase === 'result', 2000, 'result');
  assert.equal(h.snap().last.winner, 0);
  // 结束整场后输入无效
  s2NextIntro(h);
  s2DoubleWin(h, 2, 0, 200, 60);
  s2NextIntro(h);
  s2SingleWin(h, 3, 0, 300);
  s2NextIntro(h);
  const fin = s2SingleWin(h, 4, 0, 300); // 1+1+1+2=5 → 终局
  assert.equal(fin.final, true);
  s2Over(h);
  const before = JSON.stringify(h.result());
  h.game.input(0, { type: 'shoot' });
  h.game.input(1, { type: 'focus' });
  h.game.input(0, { type: 'move', dir: 'up' });
  assert.equal(JSON.stringify(h.result()), before);
  assert.equal(h.snap().phase, 'over');
});

