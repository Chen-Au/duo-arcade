// 回声灯阵 ECHO GRID — 权威服务端插件（Season 2「深水夜街」）
//
// 两种模式（同一插件；老单测不发送 mode → 默认 classic，完全保持 Season 1 行为）：
//   · classic（默认）：5×5、5 色 × 5 图案、5 回合、180 秒；P1 看颜色 / P2 看图案。
//   · deep（深水回响）：客户端在开局 briefing 发 {type:'mode', mode:'deep', length:'standard'|'long'} 切换
//       - 6×6 灯阵：6 色 × 3 图案 × 2 回响 = 36 块唯一三元组砖（code = color*6 + pattern*2 + echo）
//       - 第三维线索「回响」：每回合公开 echoHint（目标砖的回响：低鸣/高鸣）；
//         P1 私密线索 = 颜色，P2 私密线索 = 图案；颜色×图案×回响 才唯一确定目标
//         （单独一方：颜色+回响 → 3 候选；图案+回响 → 6 候选；必须合作）
//       - 特殊砖（均不会被选为目标）：
//           wild 星辉砖（万能位）：若搭档站在真正目标上，站在星辉砖上的一方可算命中（两人都站星辉不算）
//           warps 跃迁砖（成对）：踩上即传送到另一块
//           seals 封印砖：不可进入
//       - 角色互换：第 5 回合起 P1 看图案、P2 看颜色（公开 roles 与 role-swap 事件，线索仍私密）
//       - 团队「回响能量」（初始 1、上限 5）：点亮一回合 +1；两人锁定时刻差 ≤1s「同步共鸣」再 +1
//         · 技能 换位 swap（1 能量）：两人交换位置（均未锁定时可用）
//         · 技能 定格 freeze（1 能量）：倒计时暂停 5 秒（可叠加刷新？不可，冷却期间不可再开）
//       - 回合数：standard 7 回合 / 200 秒；long 8 回合 / 240 秒
//       - 错误仍扣 5 秒、移动冷却 120ms、双方都锁定才判定；时间归零失败。
//   隐私硬要求：公共 snapshot() 与公共事件不含 target/私有 clue；echoHint 是设计上公开的第三线索，
//              仅给出目标回响（2 选 1），不足定位（36 砖中 18 块同回响）。
//   classic 模式下 mode 输入（显式选经典）也会被接受：重置计时与站位并发 mode 事件；老单测不发 mode，不受影响。
//
// 计时：只使用 tick(dtMs) 累计时间（时钟 clockMs 始终走；倒计时 elapsedMs 在 deep 的定格期间暂停）；
//       随机性只来自 ctx.rng（测试可注入）。输入全部校验，坏 slot / 坏位置 / 非法 payload 一律安全忽略。

export const GRID_SIZE = 5;
export const TILE_COUNT = GRID_SIZE * GRID_SIZE;
export const ROUNDS = 5;
export const TOTAL_MS = 180_000;
export const ERROR_PENALTY_MS = 5_000;
export const MOVE_COOLDOWN_MS = 120;
const EPS = 1e-6;

// ---- Season 2 深水回响常量 ----
export const DEEP_GRID_SIZE = 6;
export const DEEP_TILE_COUNT = DEEP_GRID_SIZE * DEEP_GRID_SIZE;
export const DEEP_COLORS = Object.freeze([
  { key: 'mint', name: '青绿' },
  { key: 'violet', name: '电紫' },
  { key: 'coral', name: '珊瑚' },
  { key: 'amber', name: '琥珀' },
  { key: 'azure', name: '冰蓝' },
  { key: 'rose', name: '玫红' },
]);
export const DEEP_PATTERNS = Object.freeze([
  { key: 'ring', name: '圆环' },
  { key: 'triangle', name: '三角' },
  { key: 'star', name: '星芒' },
]);
export const DEEP_ECHOES = Object.freeze([
  { key: 'low', name: '低鸣' },
  { key: 'high', name: '高鸣' },
]);
export const DEEP_MODES = Object.freeze({
  standard: Object.freeze({ key: 'standard', name: '标准回声', rounds: 7, totalMs: 200_000 }),
  long: Object.freeze({ key: 'long', name: '深水长局', rounds: 8, totalMs: 240_000 }),
});
export const DEEP_SKILLS = Object.freeze({
  swap: Object.freeze({ key: 'swap', name: '换位', cost: 1 }),
  freeze: Object.freeze({ key: 'freeze', name: '定格', cost: 1, freezeMs: 5_000 }),
});
export const DEEP_SWAP_ROUND = 5;
export const DEEP_ENERGY_START = 1;
export const DEEP_ENERGY_MAX = 5;
export const DEEP_SYNC_MS = 1_000;
export const DEEP_FREEZE_MS = 5_000;
export const DEEP_SPECIAL_COUNTS = Object.freeze({ wild: 1, warps: 2, seals: 2 });

export const COLORS = Object.freeze([
  { key: 'mint', name: '青绿' },
  { key: 'violet', name: '电紫' },
  { key: 'coral', name: '珊瑚' },
  { key: 'amber', name: '琥珀' },
  { key: 'azure', name: '冰蓝' },
]);

export const PATTERNS = Object.freeze([
  { key: 'ring', name: '圆环' },
  { key: 'triangle', name: '三角' },
  { key: 'diamond', name: '菱形' },
  { key: 'star', name: '星芒' },
  { key: 'hex', name: '六边' },
]);

const DIRS = Object.freeze({
  up: Object.freeze([-1, 0]),
  down: Object.freeze([1, 0]),
  left: Object.freeze([0, -1]),
  right: Object.freeze([0, 1]),
});

// P1 在左下角，P2 在右上角；两人可以走到同一格。
const START_POS = Object.freeze([
  Object.freeze([GRID_SIZE - 1, 0]),
  Object.freeze([0, GRID_SIZE - 1]),
]);
const DEEP_START_POS = Object.freeze([
  Object.freeze([DEEP_GRID_SIZE - 1, 0]),
  Object.freeze([0, DEEP_GRID_SIZE - 1]),
]);

// deep 砖编码：color * 6 + pattern * 2 + echo（6 色 × 3 图案 × 2 回响 = 36）
const DEEP_STRIDE = DEEP_PATTERNS.length * DEEP_ECHOES.length; // 6

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fmtTime(ms) {
  const totalSec = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

function decodeDeep(code) {
  const color = Math.floor(code / DEEP_STRIDE);
  const rem = code % DEEP_STRIDE;
  const pattern = Math.floor(rem / DEEP_ECHOES.length);
  const echo = rem % DEEP_ECHOES.length;
  return { color, pattern, echo };
}

export default {
  id: 'echo-grid',
  title: '回声灯阵',
  tickRate: 30,

  create(ctx) {
    const c = isPlainObject(ctx) ? ctx : {};
    const rawRng = typeof c.rng === 'function' ? c.rng : Math.random;

    // 把 rng 约束在 [0, 1) 内，坏值 / 极端值都不会让洗牌或选目标越界。
    function rnd() {
      let v;
      try {
        v = Number(rawRng());
      } catch {
        return 0.5;
      }
      if (!Number.isFinite(v)) return 0.5;
      if (v <= 0) return 0;
      if (v >= 1) return 0.999999;
      return v;
    }

    function shuffle(arr) {
      // Fisher–Yates：只会用到 [0, 1) 内的 rnd()，不依赖 Array.prototype.sort 的随机比较器。
      for (let i = arr.length - 1; i > 0; i -= 1) {
        const j = Math.min(i, Math.floor(rnd() * (i + 1)));
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
      }
      return arr;
    }

    // 25 个组合编码为 color * PATTERNS.length + pattern（0..24 的一个排列）。
    // 每块砖的颜色与图案都可以从编码唯一还原：color = floor(code / 5)，pattern = code % 5。
    function buildClassicTiles() {
      const arr = [];
      for (let color = 0; color < COLORS.length; color += 1) {
        for (let pattern = 0; pattern < PATTERNS.length; pattern += 1) {
          arr.push(color * PATTERNS.length + pattern);
        }
      }
      return shuffle(arr);
    }

    // deep：36 个 (color, pattern, echo) 唯一组合随机排列。
    function buildDeepTiles() {
      const arr = [];
      for (let color = 0; color < DEEP_COLORS.length; color += 1) {
        for (let pattern = 0; pattern < DEEP_PATTERNS.length; pattern += 1) {
          for (let echo = 0; echo < DEEP_ECHOES.length; echo += 1) {
            arr.push(color * DEEP_STRIDE + pattern * DEEP_ECHOES.length + echo);
          }
        }
      }
      return shuffle(arr);
    }

    // ---- 权威状态（classic / deep 共用一套计时/回合/位置/判定骨架） ----
    let deep = false; // false = classic（默认/旧单测）；true = 深水回响
    let modeChosen = false; // 玩家是否已显式选择过模式（deep 或 classic）
    let acted = false; // 是否已经做出过行动（移动/确认/技能）；行动过则锁定当前模式
    let grid = GRID_SIZE;
    let tileCount = TILE_COUNT;
    let totalRounds = ROUNDS;
    let totalMs = TOTAL_MS;
    let tiles = buildClassicTiles(); // 未使用的初值会被下面初始化覆盖一次（避免未初始化）
    let startPos = START_POS;
    let special = { wild: -1, warps: [], seals: [] };
    let deepLength = null; // 'standard' | 'long'

    let phase = 'playing'; // 'playing' | 'over'
    let clockMs = 0; // 始终推进（移动冷却 / 同步共鸣计时用；避免定格期间无法移动）
    let elapsedMs = 0; // 倒计时用的有效时间（deep 定格期间暂停）
    let penaltyMs = 0; // 错误惩罚累计（每错一次 +5s）
    let errors = 0;
    let round = 1; // 当前回合 1..totalRounds
    let target = -1; // 当前目标砖索引（机密：只进私有线索，不进任何公共数据）
    let lit = []; // 已点亮的砖索引（按点亮顺序，公开）
    let pos = START_POS.map((p) => p.slice()); // [[row, col], [row, col]]
    let locked = [false, false];
    let lastMoveAt = [-Infinity, -Infinity];
    let lockAt = [-Infinity, -Infinity];
    let overResult = null;
    const queue = []; // 待发事件

    // deep 资源 / 状态
    let energy = DEEP_ENERGY_START;
    let freezeRemainingMs = 0;
    let roleSwapped = false;
    let wildUses = 0;
    let swapUses = 0;
    let freezeUses = 0;
    let syncBonuses = 0;

    function remainingRaw() {
      return totalMs - elapsedMs - penaltyMs;
    }
    function remainingMs() {
      return Math.max(0, Math.round(remainingRaw()));
    }
    function tileAt(slot) {
      return pos[slot][0] * grid + pos[slot][1];
    }
    function isSpecial(rawIndex) {
      if (!deep || rawIndex < 0) return false;
      return rawIndex === special.wild || special.warps.includes(rawIndex) || special.seals.includes(rawIndex);
    }

    // 每回合只在尚未点亮（deep：且不是特殊砖、且两位玩家都能走到）的砖里随机选。
    // deep 里用静态可达性（避开封印砖、按跃迁落点建模）保证目标永远可被两人到达；
    // 否则「角落被两块封印砖堵死」之类的情况会让回合无法完成。
    function reachableFrom(startTile) {
      const seen = new Set([startTile]);
      const q = [startTile];
      const g = grid;
      while (q.length) {
        const cur = q.shift();
        const r = Math.floor(cur / g);
        const c = cur % g;
        for (const delta of Object.values(DIRS)) {
          const nr = r + delta[0];
          const nc = c + delta[1];
          if (nr < 0 || nr >= g || nc < 0 || nc >= g) continue;
          let nt = nr * g + nc;
          if (special.seals.includes(nt)) continue;
          if (special.warps.includes(nt)) nt = special.warps[0] === nt ? special.warps[1] : special.warps[0];
          if (seen.has(nt)) continue;
          seen.add(nt);
          q.push(nt);
        }
      }
      return seen;
    }
    function reachableBoth() {
      if (!deep) return null;
      const a = reachableFrom(startPos[0][0] * grid + startPos[0][1]);
      const b = reachableFrom(startPos[1][0] * grid + startPos[1][1]);
      const out = new Set();
      for (const t of a) if (b.has(t)) out.add(t);
      return out;
    }

    function pickTarget() {
      const pool = [];
      const both = deep ? reachableBoth() : null;
      for (let i = 0; i < tileCount; i += 1) {
        if (lit.includes(i)) continue;
        if (isSpecial(i)) continue;
        if (both && !both.has(i)) continue;
        pool.push(i);
      }
      if (!pool.length) {
        target = -1;
        return;
      }
      target = pool[Math.min(pool.length - 1, Math.floor(rnd() * pool.length))];
    }

    function clueKindFor(slot) {
      if (!deep) return slot === 0 ? 'color' : 'pattern';
      if (roleSwapped) return slot === 0 ? 'pattern' : 'color';
      return slot === 0 ? 'color' : 'pattern';
    }

    function clueFor(slot, tile = target) {
      if (tile < 0 || tile >= tileCount) return null;
      const code = tiles[tile];
      if (!deep) {
        if (slot === 0) {
          const value = Math.floor(code / PATTERNS.length);
          return { kind: 'color', value, label: COLORS[value] ? COLORS[value].name : '' };
        }
        const value = code % PATTERNS.length;
        return { kind: 'pattern', value, label: PATTERNS[value] ? PATTERNS[value].name : '' };
      }
      const role = clueKindFor(slot);
      const d = decodeDeep(code);
      if (role === 'color') {
        return { kind: 'color', value: d.color, label: DEEP_COLORS[d.color] ? DEEP_COLORS[d.color].name : '' };
      }
      return { kind: 'pattern', value: d.pattern, label: DEEP_PATTERNS[d.pattern] ? DEEP_PATTERNS[d.pattern].name : '' };
    }

    function echoHintValue() {
      if (!deep || target < 0) return 0;
      return decodeDeep(tiles[target]).echo;
    }
    function echoHintView() {
      const value = echoHintValue();
      const def = DEEP_ECHOES[value] || DEEP_ECHOES[0];
      return { value, label: def.name, key: def.key };
    }

    // 初始化 deep 一局（按 length 选 7/8 回合）——会重置全部对局状态与 deep 资源。
    function initDeep(length) {
      const def = DEEP_MODES[length] || DEEP_MODES.standard;
      deep = true;
      deepLength = def.key;
      grid = DEEP_GRID_SIZE;
      tileCount = DEEP_TILE_COUNT;
      totalRounds = def.rounds;
      totalMs = def.totalMs;
      startPos = DEEP_START_POS;
      phase = 'playing';
      clockMs = 0;
      elapsedMs = 0;
      penaltyMs = 0;
      errors = 0;
      round = 1;
      lit = [];
      pos = DEEP_START_POS.map((p) => p.slice());
      locked = [false, false];
      lastMoveAt = [-Infinity, -Infinity];
      lockAt = [-Infinity, -Infinity];
      overResult = null;
      energy = DEEP_ENERGY_START;
      freezeRemainingMs = 0;
      roleSwapped = false;
      wildUses = 0;
      swapUses = 0;
      freezeUses = 0;
      syncBonuses = 0;
      tiles = buildDeepTiles();
      // 特殊砖：避开双方起点；wild×1、warps×2（成对）、seals×2；均不会被选为目标。
      // 放置顺序：先封印 → 再跃迁（从可达格中选）→ 最后星辉（从最终可达格中选），
      // 保证星辉/跃迁不会落在被封印围死的孤岛，目标池也只取「两人都可达」的砖。
      const startTiles = DEEP_START_POS.map((p) => p[0] * grid + p[1]);
      const cand = [];
      for (let i = 0; i < tileCount; i += 1) {
        if (!startTiles.includes(i)) cand.push(i);
      }
      shuffle(cand);
      special = { wild: -1, warps: [], seals: [] };
      special.seals = [cand[0], cand[1]];
      // 先看只有封印时的可达格，用来挑跃迁砖
      let both = reachableBoth();
      const warpCands = cand.filter((i) => !special.seals.includes(i) && both.has(i));
      special.warps = warpCands.slice(0, 2);
      if (special.warps.length < 2) {
        // 极端兜底（几乎不可能）：从剩余非封印格补齐
        for (const i of cand) {
          if (special.warps.length >= 2) break;
          if (special.seals.includes(i) || special.warps.includes(i)) continue;
          special.warps.push(i);
        }
      }
      // 再看放好封印+跃迁后的可达格，用来挑星辉砖
      both = reachableBoth();
      const wildCands = cand.filter(
        (i) => !special.seals.includes(i) && !special.warps.includes(i) && both.has(i),
      );
      special.wild = wildCands.length ? wildCands[0] : cand.find((i) => !special.seals.includes(i) && !special.warps.includes(i));
      target = -1;
      pickTarget();
    }

    // ---- 结束 ----
    function finish(reason) {
      if (overResult) return;
      phase = 'over';
      const cleared = lit.length;
      const elapsed = Math.max(0, Math.round(elapsedMs));
      const remaining = remainingMs();
      const clearedOk = reason === 'cleared';
      const usedText = `用时 ${fmtTime(elapsed)}`;
      const remainText = `剩余 ${fmtTime(remainingRaw())}`;
      const missText = `失误 ${errors} 次`;
      if (!deep) {
        // classic：保持 Season 1 完全一致的结算（旧测试逐项断言）
        const clearedText = `点亮 ${cleared} / ${ROUNDS}`;
        const stats = {
          coop: true,
          title: clearedOk ? '灯阵全亮' : '灯阵熄灭',
          summary: clearedOk ? `${ROUNDS} / ${ROUNDS} 回合全亮` : `点亮 ${cleared} / ${ROUNDS} 回合`,
          notes: [usedText, remainText, missText, clearedText],
          elapsedMs: elapsed,
          remainingMs: remaining,
          errors,
          cleared,
          rounds: ROUNDS,
        };
        if (!clearedOk) stats.failed = true;
        overResult = {
          winner: null,
          reason: clearedOk ? 'cleared' : 'timeout',
          stats,
        };
        queue.push({
          type: clearedOk ? 'cleared' : 'timeout',
          round,
          cleared,
          errors,
          elapsedMs: elapsed,
          remainingMs: remaining,
        });
        return;
      }
      // deep：更丰富的合作结算（title/summary/notes 仍符合 App 约定）
      const modeDef = DEEP_MODES[deepLength] || DEEP_MODES.standard;
      const clearedText = `点亮 ${cleared} / ${totalRounds}`;
      const notes = [
        usedText,
        remainText,
        missText,
        clearedText,
        `模式 ${modeDef.name}`,
        `回响能量 剩 ${energy}`,
        `星辉万能位命中 ${wildUses} 次`,
        `技能 换位×${swapUses} · 定格×${freezeUses} · 同步共鸣×${syncBonuses}`,
      ];
      const stats = {
        coop: true,
        title: clearedOk ? '灯阵全亮' : '灯阵熄灭',
        summary: clearedOk ? `${totalRounds} / ${totalRounds} 回合全亮` : `点亮 ${cleared} / ${totalRounds} 回合`,
        notes,
        elapsedMs: elapsed,
        remainingMs: remaining,
        errors,
        cleared,
        rounds: totalRounds,
        mode: 'deep',
        modeKey: modeDef.key,
        modeName: modeDef.name,
        grid: DEEP_GRID_SIZE,
        energyLeft: energy,
        wildUses,
        swapUses,
        freezeUses,
        syncBonuses,
        swapRound: DEEP_SWAP_ROUND,
      };
      if (!clearedOk) stats.failed = true;
      overResult = {
        winner: null,
        reason: clearedOk ? 'cleared' : 'timeout',
        stats,
      };
      queue.push({
        type: clearedOk ? 'cleared' : 'timeout',
        round,
        cleared,
        errors,
        elapsedMs: elapsed,
        remainingMs: remaining,
      });
    }

    // ---- 判定 ----
    function judge() {
      if (overResult) return;
      if (!deep) {
        // ===== classic（与 Season 1 完全一致） =====
        const correct = tileAt(0) === target && tileAt(1) === target;
        if (correct) {
          const clearedRound = round;
          lit.push(target);
          const finalRound = lit.length >= ROUNDS;
          // 这块砖已经亮了，公开事件里可以带上它的索引；新回合的目标不会被带出去。
          queue.push({
            type: 'round-clear',
            round: clearedRound,
            tile: target,
            cleared: lit.length,
            nextRound: finalRound ? null : clearedRound + 1,
          });
          if (finalRound) {
            finish('cleared');
            return;
          }
          round = clearedRound + 1;
          pickTarget();
          locked[0] = false;
          locked[1] = false;
          queue.push({ type: 'round-start', round });
          return;
        }
        // 没对上：扣 5 秒、双方解锁；时间被扣到 0 就立即按超时结算。
        errors += 1;
        penaltyMs += ERROR_PENALTY_MS;
        const remaining = remainingRaw();
        queue.push({
          type: 'round-fail',
          round,
          penaltyMs: ERROR_PENALTY_MS,
          remainingMs: Math.max(0, Math.round(remaining)),
          errors,
        });
        locked[0] = false;
        locked[1] = false;
        if (remaining <= EPS) finish('timeout');
        return;
      }

      // ===== deep =====
      const t0 = tileAt(0);
      const t1 = tileAt(1);
      const onT0 = t0 === target;
      const onT1 = t1 === target;
      const onW0 = t0 === special.wild;
      const onW1 = t1 === special.wild;
      // 命中：两人都在目标；或一人在目标、另一人在星辉万能位（两人都站星辉不算）
      const correct = (onT0 && onT1) || (onT0 && onW1) || (onW0 && onT1);
      if (correct) {
        const clearedRound = round;
        const usedWild = (onW0 && !onT0) || (onW1 && !onT1);
        if (usedWild) wildUses += 1;
        lit.push(target);
        // 同步共鸣：两人锁定时刻差 ≤ 1s → 额外 +1 能量
        let sync = false;
        if (lockAt[0] > -Infinity && lockAt[1] > -Infinity && Math.abs(lockAt[0] - lockAt[1]) <= DEEP_SYNC_MS) {
          sync = true;
          syncBonuses += 1;
        }
        const gain = 1 + (sync ? 1 : 0);
        energy = Math.min(DEEP_ENERGY_MAX, energy + gain);
        const finalRound = lit.length >= totalRounds;
        queue.push({
          type: 'round-clear',
          round: clearedRound,
          tile: target,
          cleared: lit.length,
          nextRound: finalRound ? null : clearedRound + 1,
          energy,
          sync,
          wild: usedWild,
        });
        if (finalRound) {
          finish('cleared');
          return;
        }
        round = clearedRound + 1;
        pickTarget();
        locked[0] = false;
        locked[1] = false;
        lockAt = [-Infinity, -Infinity];
        // 角色互换：从第 5 回合开始（7 回合 / 8 回合都是第 5 回合）
        if (round >= DEEP_SWAP_ROUND && !roleSwapped) {
          roleSwapped = true;
          queue.push({
            type: 'role-swap',
            round,
            swapRound: DEEP_SWAP_ROUND,
            roles: [clueKindFor(0), clueKindFor(1)],
          });
        }
        queue.push({ type: 'round-start', round });
        return;
      }

      // 没对上：扣 5 秒、双方解锁；时间被扣到 0 就立即按超时结算。
      errors += 1;
      penaltyMs += ERROR_PENALTY_MS;
      const remaining = remainingRaw();
      queue.push({
        type: 'round-fail',
        round,
        penaltyMs: ERROR_PENALTY_MS,
        remainingMs: Math.max(0, Math.round(remaining)),
        errors,
      });
      locked[0] = false;
      locked[1] = false;
      lockAt = [-Infinity, -Infinity];
      if (remaining <= EPS) finish('timeout');
    }

    // ---- 输入：移动 ----
    function handleMoveClassic(slot, dir) {
      if (typeof dir !== 'string') return;
      const delta = DIRS[dir];
      if (!delta) return;
      if (locked[slot]) return; // 锁定后本回合不能再移动
      if (elapsedMs - lastMoveAt[slot] < MOVE_COOLDOWN_MS - EPS) return; // 移动冷却
      const nr = pos[slot][0] + delta[0];
      const nc = pos[slot][1] + delta[1];
      if (nr < 0 || nr >= GRID_SIZE || nc < 0 || nc >= GRID_SIZE) return; // 边界：原地不动，不消耗冷却
      pos[slot][0] = nr;
      pos[slot][1] = nc;
      lastMoveAt[slot] = elapsedMs;
      acted = true;
    }

    function handleMoveDeep(slot, dir) {
      if (typeof dir !== 'string') return;
      const delta = DIRS[dir];
      if (!delta) return;
      if (locked[slot]) return;
      if (clockMs - lastMoveAt[slot] < MOVE_COOLDOWN_MS - EPS) return;
      const nr = pos[slot][0] + delta[0];
      const nc = pos[slot][1] + delta[1];
      if (nr < 0 || nr >= grid || nc < 0 || nc >= grid) return;
      const idx = nr * grid + nc;
      if (special.seals.includes(idx)) return; // 封印砖：不可进入，也不消耗冷却
      pos[slot][0] = nr;
      pos[slot][1] = nc;
      lastMoveAt[slot] = clockMs;
      acted = true;
      // 跃迁砖：踩上即传送到另一块跃迁砖
      if (special.warps.includes(idx)) {
        const partner = special.warps[0] === idx ? special.warps[1] : special.warps[0];
        pos[slot][0] = Math.floor(partner / grid);
        pos[slot][1] = partner % grid;
        queue.push({ type: 'warp', slot, from: idx, to: partner, round });
      }
    }

    function handleMove(slot, dir) {
      if (deep) handleMoveDeep(slot, dir);
      else handleMoveClassic(slot, dir);
    }

    function handleConfirm(slot) {
      if (locked[slot]) return;
      locked[slot] = true;
      if (deep) lockAt[slot] = clockMs;
      acted = true;
      queue.push({ type: 'lock', slot, round });
      if (locked[0] && locked[1]) judge();
    }

    // ---- 输入：deep 团队技能 ----
    function handleSkill(slot, payload) {
      if (!deep || overResult || phase !== 'playing') return;
      const skill = payload.skill;
      if (skill === 'swap') {
        if (energy < DEEP_SKILLS.swap.cost) return;
        if (locked[0] || locked[1]) return; // 锁定后不能换位
        if (pos[0][0] === pos[1][0] && pos[0][1] === pos[1][1]) return; // 同格不换
        const p0 = [pos[0][0], pos[0][1]];
        const p1 = [pos[1][0], pos[1][1]];
        pos[0][0] = p1[0];
        pos[0][1] = p1[1];
        pos[1][0] = p0[0];
        pos[1][1] = p0[1];
        lastMoveAt = [-Infinity, -Infinity];
        energy -= DEEP_SKILLS.swap.cost;
        swapUses += 1;
        acted = true;
        queue.push({ type: 'skill', skill: 'swap', by: slot, round, energy });
        return;
      }
      if (skill === 'freeze') {
        if (energy < DEEP_SKILLS.freeze.cost) return;
        if (freezeRemainingMs > 0) return; // 已在定格中，不叠加
        energy -= DEEP_SKILLS.freeze.cost;
        freezeRemainingMs = DEEP_FREEZE_MS;
        freezeUses += 1;
        acted = true;
        queue.push({ type: 'skill', skill: 'freeze', by: slot, round, energy, freezeMs: DEEP_FREEZE_MS });
      }
    }

    // ---- 输入：模式握手（开局 briefing；首个 mode 输入生效） ----
    // payload: { type:'mode', mode:'deep'|'classic', length?:'standard'|'long' }
    function handleMode(payload) {
      if (overResult || modeChosen || acted) return;
      if (round !== 1 || lit.length !== 0 || errors !== 0) return;
      const mode = payload.mode;
      if (mode === 'classic') {
        modeChosen = true;
        deep = false;
        // briefing 期间可能走了几秒：显式选经典时重新给满 180 秒与初始站位（不改灯阵/目标）。
        elapsedMs = 0;
        penaltyMs = 0;
        errors = 0;
        round = 1;
        locked = [false, false];
        pos = START_POS.map((p) => p.slice());
        lastMoveAt = [-Infinity, -Infinity];
        lockAt = [-Infinity, -Infinity];
        queue.push({
          type: 'mode',
          mode: 'classic',
          grid: GRID_SIZE,
          totalRounds: ROUNDS,
          totalMs: TOTAL_MS,
        });
        return;
      }
      if (mode !== 'deep') return;
      const lenKey = payload.length === 'long' ? 'long' : 'standard';
      modeChosen = true;
      initDeep(lenKey);
      const def = DEEP_MODES[lenKey];
      queue.push({
        type: 'mode',
        mode: 'deep',
        length: lenKey,
        name: def.name,
        grid: DEEP_GRID_SIZE,
        totalRounds: def.rounds,
        totalMs: def.totalMs,
        swapRound: DEEP_SWAP_ROUND,
        energy: energy,
        energyMax: DEEP_ENERGY_MAX,
        echoCount: DEEP_ECHOES.length,
        skills: [
          { key: 'swap', name: DEEP_SKILLS.swap.name, cost: DEEP_SKILLS.swap.cost },
          { key: 'freeze', name: DEEP_SKILLS.freeze.name, cost: DEEP_SKILLS.freeze.cost, freezeMs: DEEP_SKILLS.freeze.freezeMs },
        ],
      });
      queue.push({ type: 'round-start', round: 1 });
    }

    function input(slot, payload) {
      if (slot !== 0 && slot !== 1) return;
      if (overResult || phase !== 'playing') return;
      if (!isPlainObject(payload)) return;
      const type = payload.type;
      if (type === 'mode') {
        handleMode(payload);
        return;
      }
      if (deep) {
        if (type === 'move') handleMoveDeep(slot, payload.dir);
        else if (type === 'confirm') handleConfirm(slot);
        else if (type === 'skill') handleSkill(slot, payload);
        // 其它任何 type 一律忽略
        return;
      }
      // classic
      if (type === 'move') handleMoveClassic(slot, payload.dir);
      else if (type === 'confirm') handleConfirm(slot);
      // 其它任何 type（含 deep 专属 skill）一律忽略
    }

    // ---- 计时推进（固定步长） ----
    function tick(dtMs) {
      if (overResult) return;
      const dt = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
      clockMs += dt;
      if (deep && freezeRemainingMs > 0) {
        // 定格：暂停倒计时（移动冷却/同步计时照常走）
        const paused = Math.min(freezeRemainingMs, dt);
        freezeRemainingMs -= paused;
        elapsedMs += dt - paused;
      } else {
        elapsedMs += dt;
      }
      if (remainingRaw() <= EPS) finish('timeout');
    }

    // ---- 快照 ----
    // 公共快照：绝不含当前目标、任何一方的私密线索或答案。
    // classic 额外带 mode/briefing（旧测试不禁止新增公共字段）；deep 带公开的第三线索 echoHint 与特殊砖/资源。
    function publicSnapshot() {
      const snap = {
        phase,
        round,
        totalRounds,
        remainingMs: remainingMs(),
        elapsedMs: Math.max(0, Math.round(elapsedMs)),
        errors,
        lit: lit.slice(),
        tiles: tiles.slice(),
        pos: [
          [pos[0][0], pos[0][1]],
          [pos[1][0], pos[1][1]],
        ],
        locked: [locked[0], locked[1]],
        mode: deep ? 'deep' : 'classic',
        briefing: !modeChosen && !acted,
      };
      if (deep) {
        snap.grid = DEEP_GRID_SIZE;
        snap.echoHint = echoHintView();
        snap.special = {
          wild: special.wild,
          warps: special.warps.slice(),
          seals: special.seals.slice(),
        };
        snap.energy = energy;
        snap.energyMax = DEEP_ENERGY_MAX;
        snap.freezeRemainingMs = Math.max(0, Math.round(freezeRemainingMs));
        snap.freezeMs = DEEP_FREEZE_MS;
        snap.syncMs = DEEP_SYNC_MS;
        snap.roleSwapped = roleSwapped;
        snap.swapRound = DEEP_SWAP_ROUND;
        snap.roles = [clueKindFor(0), clueKindFor(1)];
        snap.length = deepLength;
        snap.modeName = (DEEP_MODES[deepLength] || DEEP_MODES.standard).name;
      }
      return snap;
    }

    function snapshot() {
      return publicSnapshot();
    }

    // 私有快照：在公共快照上只加「本设备玩家」的线索。classic：P1 颜色 / P2 图案；
    // deep：P1 颜色 / P2 图案，第 5 回合起互换（roleSwapped）。
    // 非法 slot（正常不会出现）只返回公共部分，不泄露任何线索。
    function snapshotFor(slot) {
      const snap = publicSnapshot();
      if (slot !== 0 && slot !== 1) return snap;
      snap.you = slot;
      snap.clue = clueFor(slot);
      return snap;
    }

    // ---- 初始化（默认 classic；旧测试不发 mode 即此路径） ----
    pickTarget();
    queue.push({ type: 'round-start', round: 1 });

    return {
      input,
      tick,
      snapshot,
      snapshotFor,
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
