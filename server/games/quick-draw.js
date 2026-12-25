// 闪电拔枪 QUICK DRAW — 权威服务端插件（Season 2「深水夜街」）
//
// 两种模式（同一插件，靠手握手切换，旧测试/旧玩法保持默认）：
//   · classic（默认）：最佳 5 回合、先到 3 胜。与 Season 1 完全一致（旧 22 测即此路径）。
//   · s2（深水对决）：客户端在开局 intro/ready 发 {type:'mode', mode:'s2'} 切换（或 create({mode:'s2'})）。
//       - 7 回合、先到 5 分；回合规则轮换：标准 / 双枪 / 静音 / 赏金(2分) / 逆风 / 双枪 / 赏金决胜(2分)
//       - 双枪局：开火后须连按两次 shoot，两次间隔 ≤0.5s；第二发到达时间定胜负（反应 = 第二发 - goAt）
//       - 静音局：判定不变；客户端不播 GO 提示音，只看绿字「开火!」
//       - 逆风局：蓄势更短、假动作更密
//       - 赏金局/赏金决胜局：赢下该回合得 2 分
//       - 跨回合资源「专注」：每回合撑过 N 个假动作 +N（上限 3，触发稳手/抢跑的那回合不涨）；
//         在 ready/armed 按 focus（F）花 2 专注开「稳手」：本回合第一次在 armed 按开火被挡下（不算抢跑、
//         不发子弹、回合继续），稳手用后消失；再次抢跑照常判负。
//       - 赏金目标（4 项）：零失误（整场没提前扣扳机）/ 闪电快手（<300ms 赢一回合）/
//         赏金猎人（赢一局赏金回合）/ 铁壁（稳手挡下抢跑后仍赢下该回合）。
//       - 结算：summary 仍是 "A : B"（A/B 为回合得分），rows 追加「赏金目标」「稳手挡枪」。
//
// 判定（两模式一致，除双枪的第二发规则外）：只认服务端收到输入的时刻 ctx.now()，不采信客户端时间戳。
//   - armed 阶段开火 = 抢跑（稳手可挡一次）；go 阶段先完成者胜；完成时间差 <40ms = 同时→重赛；
//     go 超时（2.5s）无人完成 → 重赛；单发完成后 80ms 确认窗内无人以 ≥40ms 差完成 → 先手胜。
// 公平/清晰：intro/ready/result/over 忽略开火；armed 阶段不向客户端泄露蓄势时长/goAt；
//            公开规则（rule）只含 key/name/en/points/double/silent，不含蓄势区间；真信号只由 go 事件/快照发出。

export const WINS_TO_WIN = 3;
export const MAX_ROUNDS = 5;
export const SIMUL_MS = 40;
export const CONFIRM_MS = 80;
export const GO_TIMEOUT_MS = 2500;
const REPLAY_INTRO_MS = 1300;
const EPS = 1e-6;

// ---- Season 2 常量 ----
export const S2_ROUNDS = 7;
export const S2_WIN_POINTS = 5;
export const S2_FOCUS_MAX = 3;
export const S2_FOCUS_COST = 2;
export const S2_FOCUS_START = 1;
export const S2_DOUBLE_WINDOW_MS = 500;
export const S2_ICE_MS = 300;
export const S2_BOUNTIES = Object.freeze([
  { id: 'clean', name: '零失误', desc: '整场没有提前扣扳机（稳手挡下也不算）' },
  { id: 'ice', name: '闪电快手', desc: '以 <300ms 的反应赢下一回合' },
  { id: 'bounty', name: '赏金猎人', desc: '赢下一局赏金回合（2 分）' },
  { id: 'iron', name: '铁壁', desc: '用稳手挡下抢跑后仍赢下该回合' },
]);
export const S2_BOUNTY_NAMES = Object.freeze({ clean: '零失误', ice: '闪电快手', bounty: '赏金猎人', iron: '铁壁' });

// 假动作：全部为“别动”性质的干扰（红字灯牌 / 乌鸦 / 风滚草 / 口哨），绝不使用绿色与“开火”字样。
// 时长单位 ms；会保证在 GO 之前至少留出 FEINT_TAIL_MS 的干净空档。
export const FEINT_DUR = { crow: 560, tumbleweed: 680, sign: 460, whistle: 380 };
const FEINT_KINDS = ['crow', 'tumbleweed', 'sign', 'whistle'];
const FEINT_TAIL_MS = 320;
const FEINT_MIN_START = 300;
const FEINT_MAX_START = 470;

// classic：升级回合（蓄势逐回合缩短、假动作变多；2-2 决胜「闪电局」）。
const ROUND_PLANS = {
  1: { introMs: 2000, readyMs: 950, armedMin: 1800, armedMax: 4200, feintsMin: 1, feintsMax: 1 },
  2: { introMs: 1500, readyMs: 850, armedMin: 1700, armedMax: 3900, feintsMin: 1, feintsMax: 2 },
  3: { introMs: 1450, readyMs: 820, armedMin: 1600, armedMax: 3600, feintsMin: 2, feintsMax: 2 },
  4: { introMs: 1400, readyMs: 800, armedMin: 1500, armedMax: 3300, feintsMin: 2, feintsMax: 3 },
  5: { introMs: 1600, readyMs: 820, armedMin: 1300, armedMax: 2700, feintsMin: 2, feintsMax: 3 },
};
const LIGHTNING_PLAN = { introMs: 1700, readyMs: 800, armedMin: 1200, armedMax: 2300, feintsMin: 1, feintsMax: 2, lightning: true };

// s2：7 回合规则轮换。armed 区间只在服务端内部；publicRule() 不外泄。
export const S2_RULES = Object.freeze([
  { key: 'standard', name: '标准局', en: 'STANDARD', points: 1, double: false, silent: false, introMs: 1500, readyMs: 900, armedMin: 1800, armedMax: 4200, feintsMin: 1, feintsMax: 1 },
  { key: 'double', name: '双枪局', en: 'DOUBLE TAP', points: 1, double: true, silent: false, introMs: 1500, readyMs: 900, armedMin: 1700, armedMax: 3900, feintsMin: 1, feintsMax: 2 },
  { key: 'silent', name: '静音局', en: 'SILENT NIGHT', points: 1, double: false, silent: true, introMs: 1500, readyMs: 900, armedMin: 1700, armedMax: 3900, feintsMin: 1, feintsMax: 2 },
  { key: 'bounty', name: '赏金局', en: 'BOUNTY', points: 2, double: false, silent: false, introMs: 1650, readyMs: 900, armedMin: 1600, armedMax: 3500, feintsMin: 2, feintsMax: 2 },
  { key: 'crosswind', name: '逆风局', en: 'CROSSWIND', points: 1, double: false, silent: false, introMs: 1500, readyMs: 900, armedMin: 2000, armedMax: 3000, feintsMin: 2, feintsMax: 3 },
  { key: 'double', name: '双枪局', en: 'DOUBLE TAP', points: 1, double: true, silent: false, introMs: 1500, readyMs: 900, armedMin: 1500, armedMax: 3200, feintsMin: 2, feintsMax: 2 },
  { key: 'bountyFinal', name: '赏金决胜局', en: 'BOUNTY FINAL', points: 2, double: false, silent: false, introMs: 1750, readyMs: 900, armedMin: 1300, armedMax: 2500, feintsMin: 2, feintsMax: 2 },
]);

function publicRule(cfg) {
  return { key: cfg.key, name: cfg.name, en: cfg.en, points: cfg.points, double: !!cfg.double, silent: !!cfg.silent };
}
const S2_PUBLIC_SCHEDULE = S2_RULES.map(publicRule);
const S2_BOUNTY_LIST = S2_BOUNTIES.map((b) => ({ id: b.id, name: b.name }));

// 回合结果展示时长（ms）：均落在 2-3s 的“喘口气”区间；终局稍长。
const RESULT_MS = { shot: 2500, falseStart: 2400, simul: 2300, timeout: 2400, final: 3000 };

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export default {
  id: 'quick-draw',
  title: '闪电拔枪',
  tickRate: 30,

  create(ctx) {
    const c = isPlainObject(ctx) ? ctx : {};
    const rawNow = typeof c.now === 'function' ? c.now : () => Date.now();
    const rawRng = typeof c.rng === 'function' ? c.rng : Math.random;

    // ---- 时钟 / 随机（测试可注入） ----
    let lastNow = Number(rawNow());
    if (!Number.isFinite(lastNow)) lastNow = 0;
    function readNow() {
      const v = Number(rawNow());
      if (Number.isFinite(v)) lastNow = v;
      return lastNow;
    }
    function rnd() {
      const v = Number(rawRng());
      if (!Number.isFinite(v)) return 0.5;
      if (v <= 0) return 0;
      if (v >= 1) return 0.999999;
      return v;
    }
    function randRange(min, max) {
      return min + (max - min) * rnd();
    }
    function randInt(min, max) {
      return min + Math.floor(rnd() * (max - min + 1));
    }
    function shuffled(arr) {
      const a = arr.slice();
      for (let i = a.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rnd() * (i + 1));
        const tmp = a[i];
        a[i] = a[j];
        a[j] = tmp;
      }
      return a;
    }

    // ---- 模式 ----
    let s2 = c.mode === 's2'; // Season 2 深水对决；否则 classic（旧规则）
    let modeChosen = s2;

    // ---- 状态 ----
    let phase = 'intro';
    let phaseT = 0; // 当前阶段累计 tick 时间（ms）
    let phaseDur = 0; // intro / ready / result 的展示时长（armed 不暴露）
    let round = 1;
    let replay = 0; // 当前回合重赛次数
    let scores = [0, 0];
    let decider = false;
    let plan = ROUND_PLANS[1];
    let armedMs = 0; // 本回合蓄势时长（保密，仅在服务端内部 / result 阶段计算 beforeGoMs）
    let feints = []; // [{id, kind, at, dur}]
    let feintIdx = 0;
    let activeFeint = null;
    let shots = [null, null]; // [{t, reactionMs, firstTapMs?}]；classic=第一发有效到达；s2=双枪第二发完成
    let taps = [null, null]; // s2 双枪：每位玩家当前第一发 {t}
    let goAt = 0;
    let roundResolved = false;
    let lastResult = null;
    let resultMs = 0;
    let matchWinner = null;
    let overResult = null;
    const queue = [];

    // 整场统计
    let roundsPlayed = 0; // 含重赛的已判定回合数
    let shotCounts = [0, 0];
    let falseStartCounts = [0, 0];
    let reactions = [[], []];
    let simulCount = 0;
    let timeoutCount = 0;

    // s2 资源 / 赏金 / 回合内标记
    let focus = [s2 ? S2_FOCUS_START : 0, s2 ? S2_FOCUS_START : 0];
    let steady = [false, false]; // 本回合稳手是否还在
    let steadyUsedRound = [false, false]; // 本回合是否开过稳手（开过则该回合不涨专注）
    let rawEarly = [false, false]; // 本回合是否在 armed 按过开火（含被稳手挡下）
    let absorbedRound = [0, 0]; // 本回合稳手挡下的次数
    let absorbedCounts = [0, 0]; // 整场稳手挡下次数
    let earlyPresses = [0, 0]; // 整场提前扣扳机次数（含被挡下）
    let bounties = [[], []]; // 已获得的赏金目标 id（按获得顺序）
    let lastBountyRound = [[], []];
    let lastFocusGain = [0, 0];
    let feintEventsRound = 0;
    let tapCounts = [0, 0]; // 本回合双枪按键次数（含未完成的第一发）

    function isDoubleRule() {
      return s2 && !!ruleNow().double;
    }
    function ruleNow() {
      return s2 ? S2_RULES[Math.min(round, S2_ROUNDS) - 1] : null;
    }
    function pointsNow() {
      return s2 ? ruleNow().points : 1;
    }
    function winTargetNow() {
      return s2 ? S2_WIN_POINTS : WINS_TO_WIN;
    }
    function maxRoundsNow() {
      return s2 ? S2_ROUNDS : MAX_ROUNDS;
    }

    // ---- 每回合计划 ----
    function getPlan() {
      if (s2) return ruleNow();
      const isDecider = round >= MAX_ROUNDS && scores[0] === WINS_TO_WIN - 1 && scores[1] === WINS_TO_WIN - 1;
      if (isDecider) return LIGHTNING_PLAN;
      return ROUND_PLANS[round] || ROUND_PLANS[MAX_ROUNDS];
    }

    // 在 armed 时长内安排假动作：随机种类/时间，互不重叠，且都结束在 GO 前 FEINT_TAIL_MS 以上。
    function planFeints(durationMs, roundPlan) {
      const endLimit = durationMs - FEINT_TAIL_MS;
      const want = randInt(roundPlan.feintsMin, roundPlan.feintsMax);
      const out = [];
      let cursor = randRange(FEINT_MIN_START, FEINT_MAX_START);
      const minDur = Math.min(...FEINT_KINDS.map((k) => FEINT_DUR[k]));
      cursor = Math.max(180, Math.min(cursor, endLimit - minDur));
      let lastKind = '';
      for (let i = 0; i < want; i += 1) {
        const order = shuffled(FEINT_KINDS);
        let chosen = null;
        for (const kind of order) {
          if (kind === lastKind && order.length > 1) continue;
          const dur = FEINT_DUR[kind];
          if (cursor + dur <= endLimit) {
            chosen = { kind, dur };
            break;
          }
        }
        if (!chosen) {
          if (i === 0) {
            // 兜底：至少排入一个最短假动作（正常参数下不会走到这里）
            let best = FEINT_KINDS[0];
            for (const k of FEINT_KINDS) if (FEINT_DUR[k] < FEINT_DUR[best]) best = k;
            const dur = FEINT_DUR[best];
            const at = Math.max(140, Math.round(endLimit - dur));
            out.push({ id: `r${round}-p${replay}-f${i + 1}`, kind: best, at, dur });
          }
          break;
        }
        const at = Math.round(cursor);
        out.push({ id: `r${round}-p${replay}-f${i + 1}`, kind: chosen.kind, at, dur: chosen.dur });
        lastKind = chosen.kind;
        cursor = at + chosen.dur + randRange(260, 420);
      }
      return out;
    }

    // ---- 阶段切换 ----
    function setPhase(next) {
      phase = next;
      phaseT = 0;
      phaseDur = 0;
      const rule = s2 ? ruleNow() : null;
      if (next === 'intro') {
        plan = getPlan();
        decider = s2 ? round >= S2_ROUNDS : !!plan.lightning;
        phaseDur = replay > 0 ? REPLAY_INTRO_MS : plan.introMs;
        const evt = { type: 'round-intro', round, replay, decider, introMs: phaseDur, scores: scores.slice() };
        if (s2) evt.rule = publicRule(rule);
        queue.push(evt);
      } else if (next === 'ready') {
        phaseDur = replay > 0 ? Math.min(plan.readyMs, 820) : plan.readyMs;
        const evt = { type: 'round-ready', round, replay, readyMs: phaseDur };
        if (s2) evt.rule = publicRule(rule);
        queue.push(evt);
      } else if (next === 'armed') {
        armedMs = Math.round(randRange(plan.armedMin, plan.armedMax));
        feints = planFeints(armedMs, plan);
        feintIdx = 0;
        activeFeint = null;
        const evt = { type: 'round-armed', round, replay, decider };
        if (s2) evt.rule = publicRule(rule);
        queue.push(evt);
      } else if (next === 'go') {
        goAt = readNow();
        shots = [null, null];
        taps = [null, null];
        tapCounts = [0, 0];
        activeFeint = null;
        const evt = { type: 'go', round, replay, decider, at: goAt };
        if (s2) evt.rule = publicRule(rule);
        queue.push(evt);
      } else if (next === 'result') {
        phaseDur = resultMs;
        queue.push({ ...lastResult, type: 'round-result', resultMs });
      } else if (next === 'over') {
        phaseDur = 0;
      }
    }

    function resetRoundRuntime() {
      shots = [null, null];
      taps = [null, null];
      tapCounts = [0, 0];
      feints = [];
      feintIdx = 0;
      activeFeint = null;
      roundResolved = false;
      armedMs = 0;
      goAt = 0;
      steady = [false, false];
      steadyUsedRound = [false, false];
      rawEarly = [false, false];
      absorbedRound = [0, 0];
      lastBountyRound = [[], []];
      lastFocusGain = [0, 0];
      feintEventsRound = 0;
    }

    function beginRound() {
      resetRoundRuntime();
      lastResult = null;
      setPhase('intro');
    }

    // ---- s2 辅助：专注 / 赏金 / 结果扩展 ----
    function awardBounty(slot, id) {
      if (!s2 || (slot !== 0 && slot !== 1)) return;
      if (S2_BOUNTY_NAMES[id] == null) return;
      if (!bounties[slot].includes(id)) {
        bounties[slot].push(id);
        lastBountyRound[slot].push(id);
      }
    }

    // 把本回合撑过的假动作换成专注：抢跑（含被稳手挡下）或开过稳手的那回合不涨。
    function applyFocusGains() {
      lastFocusGain = [0, 0];
      if (!s2) return lastFocusGain;
      for (let slot = 0; slot < 2; slot += 1) {
        if (rawEarly[slot] || steadyUsedRound[slot]) continue;
        const room = Math.max(0, S2_FOCUS_MAX - focus[slot]);
        const gain = Math.min(room, feintEventsRound);
        if (gain > 0) {
          focus[slot] += gain;
          lastFocusGain[slot] = gain;
        }
      }
      return lastFocusGain;
    }

    // s2 结果额外字段（classic 不调用，旧事件/旧测试形状不变）
    function augmentS2(r) {
      if (!s2) return r;
      const rule = ruleNow();
      r.mode = 's2';
      r.rule = publicRule(rule);
      r.points = rule.points;
      r.focusAfter = [focus[0], focus[1]];
      r.focusGained = [lastFocusGain[0], lastFocusGain[1]];
      r.bountyEarned = [lastBountyRound[0].slice(), lastBountyRound[1].slice()];
      r.steadyUsed = [steadyUsedRound[0], steadyUsedRound[1]];
      if (rule.double) {
        r.firstTapMs = [
          shots[0] && shots[0].firstTapMs != null ? shots[0].firstTapMs : null,
          shots[1] && shots[1].firstTapMs != null ? shots[1].firstTapMs : null,
        ];
        r.tapCounts = [tapCounts[0], tapCounts[1]];
      }
      return r;
    }

    // ---- 结果构造 ----
    function makeResult(outcome, reason, winner, loser, reactionMs, extra) {
      const replayed = outcome === 'simul' || outcome === 'timeout';
      const final = !replayed && winner != null && scores[winner] >= winTargetNow();
      const next = replayed ? 'replay' : final ? 'match-over' : 'next-round';
      return {
        round,
        replay,
        outcome,
        reason,
        winner: winner == null ? null : winner,
        loser: loser == null ? null : loser,
        reactionMs: [
          reactionMs && reactionMs[0] != null ? Math.max(0, Math.round(reactionMs[0])) : null,
          reactionMs && reactionMs[1] != null ? Math.max(0, Math.round(reactionMs[1])) : null,
        ],
        falseStart: extra && extra.falseStart ? extra.falseStart : [false, false],
        earlyMs: extra && extra.earlyMs ? extra.earlyMs : [null, null],
        beforeGoMs: extra && extra.beforeGoMs ? extra.beforeGoMs : [null, null],
        deltaMs: extra && extra.deltaMs != null ? extra.deltaMs : null,
        scores: [scores[0], scores[1]],
        decider,
        replayed,
        final,
        matchWinner: final ? winner : null,
        next,
      };
    }

    function commitResult(result) {
      lastResult = result;
      if (result.final) resultMs = RESULT_MS.final;
      else if (result.outcome === 'shot') resultMs = RESULT_MS.shot;
      else if (result.outcome === 'false-start') resultMs = RESULT_MS.falseStart;
      else if (result.outcome === 'simul') resultMs = RESULT_MS.simul;
      else resultMs = RESULT_MS.timeout;
      roundResolved = true;
      activeFeint = null;
      if (s2) steady = [false, false]; // 稳手只保本回合；结算后熄灭
      if (result.final) matchWinner = result.winner;
      setPhase('result');
    }

    function resolveShotWin(winner) {
      if (roundResolved) return;
      const loser = 1 - winner;
      const a = shots[0];
      const b = shots[1];
      const reactionMs = [a ? a.reactionMs : null, b ? b.reactionMs : null];
      scores[winner] += pointsNow();
      if (a) {
        shotCounts[0] += 1;
        reactions[0].push(a.reactionMs);
      }
      if (b) {
        shotCounts[1] += 1;
        reactions[1].push(b.reactionMs);
      }
      roundsPlayed += 1;
      if (s2) {
        const rule = ruleNow();
        if (rule.points >= 2) awardBounty(winner, 'bounty');
        if (reactionMs[winner] != null && reactionMs[winner] < S2_ICE_MS) awardBounty(winner, 'ice');
        if (steadyUsedRound[winner] && absorbedRound[winner] > 0) awardBounty(winner, 'iron');
        applyFocusGains();
      }
      commitResult(augmentS2(makeResult('shot', 'first-shot', winner, loser, reactionMs)));
    }

    function resolveShotPair() {
      if (roundResolved) return;
      const a = shots[0];
      const b = shots[1];
      if (!a || !b) return;
      const delta = Math.abs(a.t - b.t);
      if (delta < SIMUL_MS) {
        simulCount += 1;
        roundsPlayed += 1;
        if (s2) applyFocusGains();
        commitResult(
          augmentS2(
            makeResult('simul', 'simultaneous', null, null, [a.reactionMs, b.reactionMs], {
              deltaMs: Math.round(delta),
            }),
          ),
        );
        return;
      }
      resolveShotWin(a.t <= b.t ? 0 : 1);
    }

    function resolveTimeout() {
      if (roundResolved) return;
      roundsPlayed += 1;
      timeoutCount += 1;
      if (s2) applyFocusGains();
      commitResult(augmentS2(makeResult('timeout', 'timeout', null, null, [null, null])));
    }

    function recordFalseStart(slot) {
      if (roundResolved) return;
      const early = Math.max(0, Math.round(phaseT));
      const beforeGo = Math.max(0, Math.round(armedMs - phaseT));
      const winner = 1 - slot;
      falseStartCounts[slot] += 1;
      scores[winner] += pointsNow();
      roundsPlayed += 1;
      if (s2) {
        rawEarly[slot] = true;
        const rule = ruleNow();
        if (rule.points >= 2) awardBounty(winner, 'bounty');
        if (steadyUsedRound[winner] && absorbedRound[winner] > 0) awardBounty(winner, 'iron');
        applyFocusGains();
      }
      const falseStart = slot === 0 ? [true, false] : [false, true];
      const earlyMs = slot === 0 ? [early, null] : [null, early];
      const beforeGoMs = slot === 0 ? [beforeGo, null] : [null, beforeGo];
      commitResult(
        augmentS2(
          makeResult('false-start', 'false-start', winner, slot, [null, null], {
            falseStart,
            earlyMs,
            beforeGoMs,
          }),
        ),
      );
    }

    // ---- 输入 ----
    function recordShot(slot) {
      if (roundResolved || phase !== 'go') return;
      if (shots[slot]) return; // 一人一回合只认第一发
      const t = readNow();
      const reactionMs = Math.max(0, Math.round(t - goAt));
      shots[slot] = { t, reactionMs };
      if (shots[0] && shots[1]) resolveShotPair();
    }

    // 双枪局：开火后连按两次；两次间隔 ≤0.5s 才算完成（第二发到达时间定胜负）。
    // 超过 0.5s 的再一次按键视为「新的一发第一枪」，需要再跟一发才能完成。
    function recordDoubleTap(slot) {
      if (roundResolved || phase !== 'go') return;
      if (shots[slot]) return; // 已完成，后续按键忽略
      const t = readNow();
      tapCounts[slot] += 1;
      const tap = taps[slot];
      if (tap && t >= tap.t && t - tap.t <= S2_DOUBLE_WINDOW_MS + EPS) {
        const reactionMs = Math.max(0, Math.round(t - goAt));
        const firstTapMs = Math.max(0, Math.round(tap.t - goAt));
        shots[slot] = { t, reactionMs, firstTapMs };
        taps[slot] = null;
        if (shots[0] && shots[1]) resolveShotPair();
      } else {
        taps[slot] = { t };
      }
    }

    // 专注→稳手：只能在自己 ready/armed 且未结算时；消耗 2 专注，本回合第一次 armed 开火被挡下。
    function handleFocus(slot) {
      if (!s2 || overResult || roundResolved) return;
      if (phase !== 'ready' && phase !== 'armed') return;
      if (steady[slot] || focus[slot] < S2_FOCUS_COST) return;
      focus[slot] -= S2_FOCUS_COST;
      steady[slot] = true;
      steadyUsedRound[slot] = true;
      queue.push({ type: 'focus', slot, round, replay, focus: focus[slot], steady: true });
    }

    // Season 2 手握手：只在开局 intro/ready、尚未有任何回合结果/输入时接受一次；首个 mode 输入生效。
    function handleMode(payload) {
      if (s2 || modeChosen || overResult) return;
      if (payload.mode !== 's2') return;
      if (phase !== 'intro' && phase !== 'ready') return;
      if (round !== 1 || replay !== 0 || scores[0] !== 0 || scores[1] !== 0 || roundsPlayed !== 0) return;
      s2 = true;
      modeChosen = true;
      queue.length = 0;
      round = 1;
      replay = 0;
      scores = [0, 0];
      decider = false;
      plan = S2_RULES[0];
      armedMs = 0;
      matchWinner = null;
      lastResult = null;
      resultMs = 0;
      roundResolved = false;
      roundsPlayed = 0;
      shotCounts = [0, 0];
      falseStartCounts = [0, 0];
      reactions = [[], []];
      simulCount = 0;
      timeoutCount = 0;
      focus = [S2_FOCUS_START, S2_FOCUS_START];
      steady = [false, false];
      absorbedCounts = [0, 0];
      earlyPresses = [0, 0];
      bounties = [[], []];
      resetRoundRuntime();
      queue.push({
        type: 'mode',
        mode: 's2',
        totalRounds: S2_ROUNDS,
        winPoints: S2_WIN_POINTS,
        focusMax: S2_FOCUS_MAX,
        focusCost: S2_FOCUS_COST,
        focus: focus.slice(),
        rules: S2_PUBLIC_SCHEDULE,
        bounties: S2_BOUNTY_LIST,
      });
      beginRound();
    }

    function input(slot, payload) {
      if (slot !== 0 && slot !== 1) return;
      if (!isPlainObject(payload)) return;
      const type = payload.type;
      if (type === 'mode') {
        handleMode(payload);
        return;
      }
      if (type === 'focus') {
        handleFocus(slot);
        return;
      }
      if (type !== 'shoot') return; // 未知输入一律忽略
      if (overResult || roundResolved) return;
      if (phase === 'armed') {
        if (s2) {
          rawEarly[slot] = true;
          earlyPresses[slot] += 1;
          if (steady[slot]) {
            // 稳手挡下：不算抢跑、不发子弹、回合继续；之后再次提前开火照常判负
            steady[slot] = false;
            absorbedRound[slot] += 1;
            absorbedCounts[slot] += 1;
            queue.push({ type: 'steady', slot, round, replay, absorbed: true, focus: focus[slot] });
            return;
          }
        }
        recordFalseStart(slot);
      } else if (phase === 'go') {
        if (isDoubleRule()) recordDoubleTap(slot);
        else recordShot(slot);
      }
      // intro / ready / result / over：忽略，不作为抢跑
    }

    // ---- 计时推进 ----
    function tick(dtMs) {
      if (overResult) return;
      const dt = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
      phaseT += dt;
      if (phase === 'intro') {
        if (phaseT + EPS >= phaseDur) setPhase('ready');
      } else if (phase === 'ready') {
        if (phaseT + EPS >= phaseDur) setPhase('armed');
      } else if (phase === 'armed') {
        while (feintIdx < feints.length && phaseT + EPS >= feints[feintIdx].at) {
          const f = feints[feintIdx];
          feintIdx += 1;
          activeFeint = { id: f.id, kind: f.kind, at: f.at, dur: f.dur };
          feintEventsRound += 1;
          queue.push({ type: 'feint', id: f.id, kind: f.kind, at: f.at, dur: f.dur });
        }
        if (activeFeint && phaseT >= activeFeint.at + activeFeint.dur) activeFeint = null;
        if (phaseT + EPS >= armedMs) setPhase('go');
      } else if (phase === 'go') {
        const t = readNow();
        const a = shots[0];
        const b = shots[1];
        if (a && b) {
          resolveShotPair();
        } else if (a || b) {
          const one = a || b;
          if (t - one.t >= CONFIRM_MS - EPS || phaseT + EPS >= GO_TIMEOUT_MS) {
            resolveShotWin(a ? 0 : 1);
          }
        } else if (phaseT + EPS >= GO_TIMEOUT_MS) {
          resolveTimeout();
        }
      } else if (phase === 'result') {
        if (phaseT + EPS >= resultMs) {
          if (matchWinner != null) {
            finishMatch(matchWinner);
          } else if (round >= maxRoundsNow()) {
            // 理论不可达的保险：打满仍无人达到目标分时按已得分判定，避免死循环
            const w = scores[0] >= scores[1] ? 0 : 1;
            matchWinner = w;
            finishMatch(w);
          } else {
            if (lastResult && lastResult.replayed) {
              replay += 1;
            } else {
              round += 1;
              replay = 0;
            }
            beginRound();
          }
        }
      }
    }

    // ---- 结算 ----
    function avgOf(arr) {
      if (!arr.length) return null;
      return Math.round(arr.reduce((s, v) => s + v, 0) / arr.length);
    }
    function fastestOf(arr) {
      if (!arr.length) return null;
      return Math.min(...arr);
    }

    function buildStats() {
      const fastestMs = [fastestOf(reactions[0]), fastestOf(reactions[1])];
      let fastest = null;
      if (fastestMs[0] != null || fastestMs[1] != null) {
        if (fastestMs[0] != null && (fastestMs[1] == null || fastestMs[0] <= fastestMs[1])) {
          fastest = { slot: 0, ms: fastestMs[0] };
        } else {
          fastest = { slot: 1, ms: fastestMs[1] };
        }
      }
      const avgMs = [avgOf(reactions[0]), avgOf(reactions[1])];
      const fmtMs = (v) => (v == null ? '—' : `${v}ms`);
      const rows = [
        { label: s2 ? '回合得分' : '回合胜场', p1: String(scores[0]), p2: String(scores[1]) },
        { label: '最快反应', p1: fmtMs(fastestMs[0]), p2: fmtMs(fastestMs[1]) },
        { label: '平均反应', p1: fmtMs(avgMs[0]), p2: fmtMs(avgMs[1]) },
        { label: '有效开火', p1: String(shotCounts[0]), p2: String(shotCounts[1]) },
        { label: '抢跑次数', p1: String(falseStartCounts[0]), p2: String(falseStartCounts[1]) },
      ];
      const base = {
        // 统一结算格式（App 结算层直接渲染）
        summary: `${scores[0]} : ${scores[1]}`,
        rows,
        // 额外结构化字段（保留给调试/扩展）
        wins: [scores[0], scores[1]],
        score: [scores[0], scores[1]],
        fastestMs,
        avgMs,
        shots: [shotCounts[0], shotCounts[1]],
        falseStarts: [falseStartCounts[0], falseStartCounts[1]],
        reactions: { p1: reactions[0].slice(), p2: reactions[1].slice() },
        simul: simulCount,
        timeouts: timeoutCount,
        roundsPlayed,
        fastest,
      };
      if (s2) {
        rows.push({ label: '赏金目标', p1: `${bounties[0].length}/${S2_BOUNTIES.length}`, p2: `${bounties[1].length}/${S2_BOUNTIES.length}` });
        rows.push({ label: '稳手挡枪', p1: String(absorbedCounts[0]), p2: String(absorbedCounts[1]) });
        base.mode = 's2';
        base.winPoints = S2_WIN_POINTS;
        base.totalRounds = S2_ROUNDS;
        base.bounties = { p1: bounties[0].slice(), p2: bounties[1].slice() };
        base.bountyNames = { p1: bounties[0].map((id) => S2_BOUNTY_NAMES[id]), p2: bounties[1].map((id) => S2_BOUNTY_NAMES[id]) };
        base.bountyCounts = [bounties[0].length, bounties[1].length];
        base.focusLeft = [focus[0], focus[1]];
        base.absorbed = [absorbedCounts[0], absorbedCounts[1]];
        base.earlyPresses = [earlyPresses[0], earlyPresses[1]];
      }
      return base;
    }

    function finishMatch(winner) {
      if (overResult) return;
      if (s2) {
        // 零失误：整场没有提前扣扳机（含被稳手挡下）
        for (let slot = 0; slot < 2; slot += 1) {
          if (earlyPresses[slot] === 0) awardBounty(slot, 'clean');
        }
      }
      matchWinner = winner;
      phase = 'over';
      phaseT = 0;
      phaseDur = 0;
      activeFeint = null;
      roundResolved = true;
      const reason = s2 ? 'first-to-5' : 'first-to-3';
      overResult = {
        winner,
        reason,
        stats: buildStats(),
      };
      queue.push({ type: 'match-over', winner, reason });
    }

    // ---- 快照 ----
    function snapshot() {
      const snap = {
        phase,
        round,
        replay,
        scores: [scores[0], scores[1]],
        decider,
        phaseT: Math.round(phaseT),
        winsToWin: winTargetNow(),
        maxRounds: maxRoundsNow(),
        mode: s2 ? 's2' : 'classic',
      };
      if (phase === 'intro' || phase === 'ready' || phase === 'result') {
        snap.phaseMs = Math.round(phaseDur);
      }
      if (phase === 'armed' && activeFeint) {
        snap.feint = {
          id: activeFeint.id,
          kind: activeFeint.kind,
          at: activeFeint.at,
          dur: activeFeint.dur,
          age: Math.round(phaseT - activeFeint.at),
        };
      }
      if (phase === 'go') snap.goAt = goAt;
      if ((phase === 'result' || phase === 'over') && lastResult) snap.last = lastResult;
      if (phase === 'over') snap.winner = matchWinner;
      if (s2) {
        // 公共资源 / 当前规则 / 已获赏金（不含任何蓄势时长）
        snap.totalRounds = S2_ROUNDS;
        snap.winPoints = S2_WIN_POINTS;
        snap.rule = publicRule(ruleNow());
        snap.focus = [focus[0], focus[1]];
        snap.steady = [steady[0], steady[1]];
        snap.focusMax = S2_FOCUS_MAX;
        snap.focusCost = S2_FOCUS_COST;
        snap.bounties = { p1: bounties[0].slice(), p2: bounties[1].slice() };
      }
      return snap;
    }

    // ---- 初始化 ----
    beginRound();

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
  },
};
