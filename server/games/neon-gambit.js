// 霓虹棋局 NEON GAMBIT — 权威服务端插件（1v1 回合制策略棋）
//
// 一局结构：setup（10s 私密选阵营）→ playing（P1 先手，每回合 2 行动点、28s 限时）
//   → over。双方各 1 个核心（12 HP）+ 4 枚棋子；先击毁对手核心，或累计 3 枚金库筹码者胜；
//   16 轮打满仍无人获胜时依次比较：核心耐久 → 金库筹码，仍相同则平局。
//
// 棋盘：5×5；P1 核心在 [4,2]，P2 核心在 [0,2]，中央 [2,2] 是「霓虹金库」。
// 棋子（3 类，技能/冷却不同）：
//   · 突击 striker  HP6  ATK2 移动2 射程1  技能「裂空斩」：相邻敌人 3 伤害，击毁棋子返还 1 AP
//   · 哨兵 sentinel HP4  ATK2 移动1 射程2  技能「禁锢弹」：2 格内敌方棋子 1 伤害并禁锢一回合
//   · 守卫 guardian HP8  ATK1 移动1 射程1  技能「相位壁垒」：2 格内己方棋子/核心 +3 护盾
// 阵营（2 套，初始阵容/站位不同）：
//   · 棱镜议会 prism：突击×2 + 哨兵 + 守卫（正面压制）
//   · 绯夜帮 crimson：突击 + 哨兵×2 + 守卫（远程控场）
// 战术手牌（4 种；起始 2 张，每回合开始时若未满 3 张补 1 张；手牌上限 3）：
//   相位护盾(1 AP，己方棋子/核心 +3 护盾) / 量子闪现(1 AP，己方棋子瞬移到 2 格内空格)
//   过载(0 AP，+1 行动点) / 轨道炮(2 AP，任意敌方棋子 4 伤害，不能打核心)
// 金库：回合结束时，若己方有一枚未被禁锢的棋子站在 [2,2]，+1 筹码；先到 3 枚者胜。
//
// 规则要点：
//   · 行动点用于移动(1)/攻击(1)/技能(1)/手牌(费用)；同一枚棋子可在一回合内多次行动。
//   · 移动是沿空格逐格行走（BFS 寻路，不能穿过任何棋子或核心），不是跳跃。
//   · 攻击不受阻挡；伤害先扣护盾再扣耐久。禁锢中的棋子不能移动/攻击/技能，但可以被护盾/闪现。
//   · 每回合 28s；超时自动结束回合（仍结算金库占点与禁锢）；不执行任何自动行动。
//   · 手牌、抽牌堆、选阵营选择都是私密信息：只通过 snapshotFor(slot) 下发；
//     公共 snapshot() 与所有公共事件都不含未打出的手牌、牌库内容或未揭晓的阵营选择。
//
// 输入（全部服务端校验，非法/越权/过期输入一律安全忽略）：
//   setup:   { type:'pick-faction', faction:'prism'|'crimson' }
//   playing: { type:'move', unitId, to:[r,c] }
//            { type:'attack', unitId, targetId }
//            { type:'skill', unitId, targetId }
//            { type:'play-card', cardId, targetId?, unitId?, to? }
//            { type:'end-turn' }
//
// 结算：标准 1v1 { winner, reason, stats:{ summary, rows } }；reason 为
//   'core-destroyed' | 'vault-control' | 'round-limit' | 'draw'。

export const GAME_ID = 'neon-gambit';
export const BOARD_SIZE = 5;
export const MAX_ROUNDS = 16;
export const SETUP_MS = 10_000;
export const TURN_MS = 28_000;
export const AP_PER_TURN = 2;
export const HAND_LIMIT = 3;
export const START_HAND = 2;
export const CORE_HP = 12;
export const CHIPS_TO_WIN = 3;
export const SKILL_COOLDOWN = 2;
export const VAULT = Object.freeze({ r: 2, c: 2 });

const EPS = 1e-6;
const DEFAULT_NAMES = ['玩家一', '玩家二'];

export const UNIT_TYPES = Object.freeze({
  striker: Object.freeze({
    id: 'striker',
    name: '突击',
    en: 'STRIKER',
    hp: 6,
    atk: 2,
    move: 2,
    range: 1,
    skill: Object.freeze({
      id: 'rend',
      name: '裂空斩',
      en: 'REND',
      cost: 1,
      damage: 3,
      refundOnKill: true,
      desc: '对相邻的一个敌人造成 3 点伤害；若击毁的是棋子，返还 1 行动点。',
    }),
  }),
  sentinel: Object.freeze({
    id: 'sentinel',
    name: '哨兵',
    en: 'SENTINEL',
    hp: 4,
    atk: 2,
    move: 1,
    range: 2,
    skill: Object.freeze({
      id: 'pin',
      name: '禁锢弹',
      en: 'LOCKDOWN',
      cost: 1,
      damage: 1,
      stun: true,
      desc: '对 2 格内的一个敌方棋子造成 1 点伤害并禁锢：它下个回合不能移动、攻击或使用技能，也不能占领金库。',
    }),
  }),
  guardian: Object.freeze({
    id: 'guardian',
    name: '守卫',
    en: 'GUARDIAN',
    hp: 8,
    atk: 1,
    move: 1,
    range: 1,
    skill: Object.freeze({
      id: 'aegis',
      name: '相位壁垒',
      en: 'AEGIS',
      cost: 1,
      shield: 3,
      desc: '为 2 格内的一个己方棋子或核心增加 3 点护盾（可以选自己）。',
    }),
  }),
  core: Object.freeze({
    id: 'core',
    name: '核心',
    en: 'CORE',
    hp: CORE_HP,
    atk: 0,
    move: 0,
    range: 0,
    skill: null,
  }),
});

// 阵营：roster 与 layout 一一对应；P1 用原始坐标（下方），P2 上下镜像（上方）。
export const FACTIONS = Object.freeze({
  prism: Object.freeze({
    id: 'prism',
    name: '棱镜议会',
    en: 'PRISM COUNCIL',
    tagline: '双刃并进 · 正面压制',
    desc: '双突击压上，靠机动与裂空斩撕开防线；攻守均衡的经典阵容。',
    accent: '#f6c453',
    roster: Object.freeze(['striker', 'striker', 'sentinel', 'guardian']),
    layout: Object.freeze([
      Object.freeze([3, 1]),
      Object.freeze([3, 3]),
      Object.freeze([3, 2]),
      Object.freeze([4, 1]),
    ]),
    core: Object.freeze([4, 2]),
  }),
  crimson: Object.freeze({
    id: 'crimson',
    name: '绯夜帮',
    en: 'CRIMSON SYNDICATE',
    tagline: '双哨兵布网 · 远程控场',
    desc: '双哨兵交叉火力，禁锢与消耗见长；用射程与站位慢慢勒紧对手。',
    accent: '#ff5c8a',
    roster: Object.freeze(['striker', 'sentinel', 'sentinel', 'guardian']),
    layout: Object.freeze([
      Object.freeze([3, 2]),
      Object.freeze([3, 1]),
      Object.freeze([3, 3]),
      Object.freeze([4, 3]),
    ]),
    core: Object.freeze([4, 2]),
  }),
});

export const FACTION_KEYS = Object.freeze(Object.keys(FACTIONS));

export const CARD_TYPES = Object.freeze({
  shield: Object.freeze({
    id: 'shield',
    name: '相位护盾',
    en: 'SHIELD',
    cost: 1,
    amount: 3,
    targeting: 'own',
    desc: '为一个己方棋子或核心增加 3 点护盾。',
  }),
  blink: Object.freeze({
    id: 'blink',
    name: '量子闪现',
    en: 'BLINK',
    cost: 1,
    range: 2,
    targeting: 'own-unit',
    desc: '把一枚己方棋子传送到 2 格内的任意空格（无视阻挡，不能是核心）。',
  }),
  overload: Object.freeze({
    id: 'overload',
    name: '过载',
    en: 'OVERLOAD',
    cost: 0,
    targeting: 'none',
    desc: '本回合立即获得 1 行动点。',
  }),
  railgun: Object.freeze({
    id: 'railgun',
    name: '轨道炮',
    en: 'RAILGUN',
    cost: 2,
    damage: 4,
    targeting: 'enemy-unit',
    desc: '对任意一个敌方棋子造成 4 点伤害（不能选择核心）。',
  }),
});

// 固定牌库（11 张），双方同配方；每局用 ctx.rng 洗牌。
export const DECK_RECIPE = Object.freeze([
  'shield',
  'shield',
  'shield',
  'shield',
  'blink',
  'blink',
  'blink',
  'overload',
  'overload',
  'railgun',
  'railgun',
]);

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCoord = (v) =>
  Array.isArray(v) &&
  v.length === 2 &&
  Number.isInteger(v[0]) &&
  Number.isInteger(v[1]) &&
  v[0] >= 0 &&
  v[0] < BOARD_SIZE &&
  v[1] >= 0 &&
  v[1] < BOARD_SIZE;
const manhattan = (a, b) => Math.abs(a.r - b.r) + Math.abs(a.c - b.c);

function safeName(raw, slot) {
  const s = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, 16) : '';
  return s || DEFAULT_NAMES[slot] || `玩家${slot + 1}`;
}

function safeRngValue(rng) {
  let v;
  try {
    v = Number(rng());
  } catch {
    v = 0.5;
  }
  if (!Number.isFinite(v)) return 0.5;
  if (v <= 0) return 0;
  if (v >= 1) return 0.999999;
  return v;
}

export default {
  id: GAME_ID,
  title: '霓虹棋局',
  tickRate: 30,

  create(ctx) {
    const c = isPlainObject(ctx) ? ctx : {};
    const rawPlayers = Array.isArray(c.players) ? c.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && Number(x.slot) === slot);
      return safeName(p && p.name, slot);
    });
    const rawRng = typeof c.rng === 'function' ? c.rng : Math.random;

    // 洗牌只使用注入的 rng，且把值钳制在 [0,1)；坏 rng 不会让洗牌越界。
    function shuffle(arr) {
      const a = arr.slice();
      for (let i = a.length - 1; i > 0; i -= 1) {
        const j = Math.min(i, Math.floor(safeRngValue(rawRng) * (i + 1)));
        const tmp = a[i];
        a[i] = a[j];
        a[j] = tmp;
      }
      return a;
    }

    // ---- 权威状态 ----
    let phase = 'setup'; // 'setup' | 'playing' | 'over'
    let setupT = 0;
    let round = 1;
    let turn = 0;
    let turnNo = 0;
    let turnT = 0;
    let ap = 0;

    let picks = [null, null]; // 私密选择
    let picked = [false, false];
    let factions = [null, null]; // 双方选完后公开
    let units = []; // { id, owner, type, r, c, hp, maxHp, shield, stun, cooldown }
    let chips = [0, 0];
    let hands = [[], []]; // [{ id, type }]
    let decks = [[], []];
    let discards = [[], []];
    let nextCardNo = [1, 1];
    let overResult = null;
    const stats = [
      { damage: 0, kills: 0, cards: 0, skills: 0, timeouts: 0 },
      { damage: 0, kills: 0, cards: 0, skills: 0, timeouts: 0 },
    ];
    const queue = [];

    function pushEvt(evt) {
      if (evt && typeof evt.type === 'string') queue.push(evt);
    }

    // ---- 小工具（只读当前 units） ----
    function unitById(id) {
      if (typeof id !== 'string') return null;
      for (const u of units) if (u.id === id) return u;
      return null;
    }
    function coreOf(slot) {
      for (const u of units) if (u.type === 'core' && u.owner === slot) return u;
      return null;
    }
    function unitAt(r, c) {
      for (const u of units) if (u.r === r && u.c === c) return u;
      return null;
    }
    function removeUnit(target) {
      const i = units.indexOf(target);
      if (i >= 0) units.splice(i, 1);
    }

    // 从演员当前位置 BFS 可达的空格（只能穿过空格；任何棋子/核心都阻挡）。
    function reachableCells(actor, maxSteps) {
      const out = [];
      const seen = new Set([actor.r * BOARD_SIZE + actor.c]);
      const queueCells = [{ r: actor.r, c: actor.c, d: 0 }];
      const dirs = [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ];
      for (let head = 0; head < queueCells.length; head += 1) {
        const cur = queueCells[head];
        if (cur.d >= maxSteps) continue;
        for (const [dr, dc] of dirs) {
          const nr = cur.r + dr;
          const nc = cur.c + dc;
          if (nr < 0 || nr >= BOARD_SIZE || nc < 0 || nc >= BOARD_SIZE) continue;
          const key = nr * BOARD_SIZE + nc;
          if (seen.has(key)) continue;
          if (unitAt(nr, nc)) continue;
          seen.add(key);
          out.push([nr, nc]);
          queueCells.push({ r: nr, c: nc, d: cur.d + 1 });
        }
      }
      return out;
    }

    // 闪现落点：2 格内（曼哈顿距离）任意空格，无视阻挡，不含当前格。
    function blinkCells(actor) {
      const out = [];
      const range = CARD_TYPES.blink.range;
      for (let r = 0; r < BOARD_SIZE; r += 1) {
        for (let col = 0; col < BOARD_SIZE; col += 1) {
          if (r === actor.r && col === actor.c) continue;
          if (Math.abs(r - actor.r) + Math.abs(col - actor.c) > range) continue;
          if (unitAt(r, col)) continue;
          out.push([r, col]);
        }
      }
      return out;
    }

    // ---- 伤害结算（先护盾后耐久） ----
    function applyDamage(target, amount, bySlot) {
      let remaining = Number.isFinite(amount) && amount > 0 ? Math.floor(amount) : 0;
      const absorbed = Math.min(Math.max(0, target.shield), remaining);
      target.shield -= absorbed;
      remaining -= absorbed;
      const dealt = Math.min(Math.max(0, target.hp), remaining);
      target.hp -= dealt;
      if (bySlot === 0 || bySlot === 1) stats[bySlot].damage += absorbed + dealt;
      return { absorbed, dealt, killed: target.hp <= 0 };
    }

    // ---- 牌库 ----
    function drawCard(slot) {
      if (!decks[slot].length) {
        if (!discards[slot].length) return null;
        // 弃牌堆保存的是打出的卡牌对象；洗回牌库时只取牌面类型，抽出时重新生成卡牌 id。
        decks[slot] = shuffle(discards[slot].map((card) => card.type));
        discards[slot] = [];
        pushEvt({ type: 'reshuffle', slot });
      }
      const type = decks[slot].pop();
      if (!CARD_TYPES[type]) return null;
      const card = { id: `p${slot}-c${nextCardNo[slot]}`, type };
      nextCardNo[slot] += 1;
      hands[slot].push(card);
      return card;
    }
    function spendCard(slot, cardIndex) {
      const [card] = hands[slot].splice(cardIndex, 1);
      if (card) discards[slot].push(card);
      stats[slot].cards += 1;
      return card || null;
    }

    // ---- 结果 ----
    function buildResult(winner, reason) {
      const coreHp = [coreOf(0) ? coreOf(0).hp : 0, coreOf(1) ? coreOf(1).hp : 0];
      const roundsPlayed = Math.min(round, MAX_ROUNDS);
      let summary;
      if (reason === 'core-destroyed') summary = `核心击毁 · 剩余核心 ${coreHp[0]} : ${coreHp[1]}`;
      else if (reason === 'vault-control') summary = `金库制霸 · 筹码 ${chips[0]} : ${chips[1]}`;
      else if (reason === 'round-limit') summary = `回合打满 · 核心耐久 ${coreHp[0]} : ${coreHp[1]}`;
      else summary = `难分高下 · 核心耐久 ${coreHp[0]} : ${coreHp[1]}`;
      const rows = [
        { label: '核心耐久', p1: `${coreHp[0]} / ${CORE_HP}`, p2: `${coreHp[1]} / ${CORE_HP}` },
        { label: '金库筹码', p1: String(chips[0]), p2: String(chips[1]) },
        { label: '击毁棋子', p1: String(stats[0].kills), p2: String(stats[1].kills) },
        { label: '造成伤害', p1: String(stats[0].damage), p2: String(stats[1].damage) },
        { label: '使用手牌', p1: String(stats[0].cards), p2: String(stats[1].cards) },
        { label: '技能次数', p1: String(stats[0].skills), p2: String(stats[1].skills) },
        { label: '超时次数', p1: String(stats[0].timeouts), p2: String(stats[1].timeouts) },
        { label: '回合数', p1: String(roundsPlayed), p2: String(roundsPlayed) },
      ];
      return {
        winner: winner === 0 || winner === 1 ? winner : null,
        reason,
        stats: {
          summary,
          rows,
          // 结构化附加字段（App 只用 summary / rows；留给调试 / 后续扩展）
          coreHp,
          chips: chips.slice(),
          kills: [stats[0].kills, stats[1].kills],
          damage: [stats[0].damage, stats[1].damage],
          cards: [stats[0].cards, stats[1].cards],
          skills: [stats[0].skills, stats[1].skills],
          timeouts: [stats[0].timeouts, stats[1].timeouts],
          rounds: roundsPlayed,
          turns: turnNo,
          factions: factions.slice(),
          names: names.slice(),
        },
      };
    }

    function finish(winner, reason) {
      if (overResult) return;
      phase = 'over';
      overResult = buildResult(winner, reason);
      pushEvt({ type: 'over', winner: overResult.winner, reason });
    }

    function decideByTiebreak() {
      const coreHp = [coreOf(0) ? coreOf(0).hp : 0, coreOf(1) ? coreOf(1).hp : 0];
      // 只比较与阵营无关的两项：核心耐久 → 金库筹码；仍相同即平局。
      const boards = [coreHp, chips];
      for (const board of boards) {
        if (board[0] > board[1]) return 0;
        if (board[1] > board[0]) return 1;
      }
      return null;
    }

    function finishByRoundLimit() {
      const w = decideByTiebreak();
      finish(w, w == null ? 'draw' : 'round-limit');
    }

    // ---- 阵容 / 开局 ----
    function buildUnits() {
      units = [];
      for (let slot = 0; slot < 2; slot += 1) {
        const faction = FACTIONS[factions[slot]];
        const mirror = slot === 1;
        const coreR = mirror ? BOARD_SIZE - 1 - faction.core[0] : faction.core[0];
        units.push({
          id: `p${slot}-core`,
          owner: slot,
          type: 'core',
          r: coreR,
          c: faction.core[1],
          hp: CORE_HP,
          maxHp: CORE_HP,
          shield: 0,
          stun: 0,
          cooldown: 0,
        });
        faction.roster.forEach((type, i) => {
          const def = UNIT_TYPES[type];
          const [baseR, baseC] = faction.layout[i];
          const r = mirror ? BOARD_SIZE - 1 - baseR : baseR;
          units.push({
            id: `p${slot}-${i}`,
            owner: slot,
            type,
            r,
            c: baseC,
            hp: def.hp,
            maxHp: def.hp,
            shield: 0,
            stun: 0,
            cooldown: 0,
          });
        });
      }
    }

    function startTurn(slot) {
      turn = slot;
      turnNo += 1;
      turnT = 0;
      ap = AP_PER_TURN;
      for (const u of units) {
        if (u.owner === slot && u.cooldown > 0) u.cooldown -= 1;
      }
      if (hands[slot].length < HAND_LIMIT) drawCard(slot);
      pushEvt({ type: 'turn-start', slot, round, turnNo });
    }

    function startBattle() {
      if (phase !== 'setup') return;
      factions = [null, null];
      for (let slot = 0; slot < 2; slot += 1) {
        const pick = picks[slot];
        factions[slot] = typeof pick === 'string' && FACTIONS[pick] ? pick : 'prism';
        hands[slot] = [];
        discards[slot] = [];
        decks[slot] = shuffle(DECK_RECIPE);
        nextCardNo[slot] = 1;
      }
      chips = [0, 0];
      round = 1;
      turnNo = 0;
      turnT = 0;
      ap = 0;
      buildUnits();
      phase = 'playing';
      // 起始手牌：双方各 2 张（不广播具体牌）。
      for (let slot = 0; slot < 2; slot += 1) {
        for (let i = 0; i < START_HAND; i += 1) drawCard(slot);
      }
      pushEvt({ type: 'setup-done', factions: factions.slice(), starter: 0, round, maxRounds: MAX_ROUNDS });
      startTurn(0);
    }

    // ---- 回合结束 ----
    function endTurn(slot, { timeout = false } = {}) {
      if (phase !== 'playing' || turn !== slot) return;
      if (timeout) {
        stats[slot].timeouts += 1;
        pushEvt({ type: 'turn-timeout', slot, round, turn });
      }
      // 金库占点：回合结束时站在金库上的己方棋子 +1 筹码（被禁锢的棋子不能占领）。
      let vaultGain = false;
      let vaultBlocked = false;
      const holder = units.find(
        (u) => u.owner === slot && u.type !== 'core' && u.r === VAULT.r && u.c === VAULT.c,
      );
      if (holder) {
        if (holder.stun > 0) {
          vaultBlocked = true;
        } else {
          vaultGain = true;
          chips[slot] += 1;
          pushEvt({
            type: 'vault-point',
            slot,
            unitId: holder.id,
            chips: chips[slot],
            goal: CHIPS_TO_WIN,
          });
        }
      }
      // 禁锢只持续到拥有者的回合结束。
      for (const u of units) {
        if (u.owner === slot && u.stun > 0) u.stun -= 1;
      }
      if (vaultGain && chips[slot] >= CHIPS_TO_WIN) {
        finish(slot, 'vault-control');
        return;
      }
      const atRoundLimit = slot === 1 && round >= MAX_ROUNDS;
      const nextRound = slot === 1 ? (atRoundLimit ? null : round + 1) : round;
      pushEvt({
        type: 'turn-end',
        slot,
        nextTurn: atRoundLimit ? null : 1 - slot,
        round,
        nextRound,
        vaultGain,
        vaultBlocked,
        timedOut: timeout,
      });
      if (slot === 1) {
        if (atRoundLimit) {
          finishByRoundLimit();
          return;
        }
        round += 1;
      }
      startTurn(1 - slot);
    }

    // ---- 行动 ----
    function handleMove(slot, payload) {
      if (ap < 1) return;
      const actor = unitById(payload.unitId);
      if (!actor || actor.owner !== slot || actor.type === 'core' || actor.stun > 0) return;
      if (!isCoord(payload.to)) return;
      const [r, col] = payload.to;
      if (r === actor.r && col === actor.c) return;
      if (!reachableCells(actor, UNIT_TYPES[actor.type].move).some(([rr, cc]) => rr === r && cc === col)) {
        return;
      }
      ap -= 1;
      const from = [actor.r, actor.c];
      actor.r = r;
      actor.c = col;
      pushEvt({ type: 'move', slot, unitId: actor.id, from, to: [r, col], ap });
    }

    function handleAttack(slot, payload) {
      if (ap < 1) return;
      const actor = unitById(payload.unitId);
      if (!actor || actor.owner !== slot || actor.type === 'core' || actor.stun > 0) return;
      const target = unitById(payload.targetId);
      if (!target || target.owner === slot) return;
      if (manhattan(actor, target) > UNIT_TYPES[actor.type].range) return;
      ap -= 1;
      const def = UNIT_TYPES[actor.type];
      const res = applyDamage(target, def.atk, slot);
      pushEvt({
        type: 'attack',
        slot,
        unitId: actor.id,
        targetId: target.id,
        damage: res.dealt,
        absorbed: res.absorbed,
        hp: target.hp,
        shield: target.shield,
        killed: res.killed,
        ap,
      });
      if (!res.killed) return;
      if (target.type === 'core') {
        finish(slot, 'core-destroyed');
        return;
      }
      removeUnit(target);
      stats[slot].kills += 1;
      pushEvt({ type: 'unit-destroyed', unitId: target.id, owner: target.owner, by: slot });
    }

    function handleSkill(slot, payload) {
      const actor = unitById(payload.unitId);
      if (!actor || actor.owner !== slot || actor.type === 'core' || actor.stun > 0) return;
      const def = UNIT_TYPES[actor.type];
      const sk = def && def.skill;
      if (!sk) return;
      if (actor.cooldown > 0) return;
      if (ap < sk.cost) return;
      const target = unitById(payload.targetId);
      if (!target) return;
      const dist = manhattan(actor, target);
      if (sk.id === 'rend') {
        if (target.owner === slot || dist > 1) return;
      } else if (sk.id === 'pin') {
        if (target.owner === slot || target.type === 'core' || dist > 2) return;
      } else if (sk.id === 'aegis') {
        if (target.owner !== slot || dist > 2) return;
      } else {
        return;
      }

      ap -= sk.cost;
      actor.cooldown = SKILL_COOLDOWN;
      stats[slot].skills += 1;

      if (sk.id === 'aegis') {
        target.shield += sk.shield;
        pushEvt({
          type: 'skill',
          slot,
          unitId: actor.id,
          skill: sk.id,
          skillName: sk.name,
          targetId: target.id,
          damage: 0,
          absorbed: 0,
          shieldGain: sk.shield,
          hp: target.hp,
          shield: target.shield,
          killed: false,
          stunned: false,
          refund: 0,
          ap,
        });
        return;
      }

      const res = applyDamage(target, sk.damage, slot);
      let stunned = false;
      let refund = 0;
      if (sk.id === 'pin' && target.type !== 'core' && target.hp > 0) {
        target.stun = Math.max(target.stun, 1);
        stunned = true;
      }
      if (sk.id === 'rend' && target.type !== 'core' && res.killed) {
        ap += 1;
        refund = 1;
      }
      pushEvt({
        type: 'skill',
        slot,
        unitId: actor.id,
        skill: sk.id,
        skillName: sk.name,
        targetId: target.id,
        damage: res.dealt,
        absorbed: res.absorbed,
        shieldGain: 0,
        hp: target.hp,
        shield: target.shield,
        killed: res.killed,
        stunned,
        refund,
        ap,
      });
      if (!res.killed) return;
      if (target.type === 'core') {
        finish(slot, 'core-destroyed');
        return;
      }
      removeUnit(target);
      stats[slot].kills += 1;
      pushEvt({ type: 'unit-destroyed', unitId: target.id, owner: target.owner, by: slot });
    }

    function handlePlayCard(slot, payload) {
      const index = hands[slot].findIndex((card) => card.id === payload.cardId);
      if (index < 0) return;
      const card = hands[slot][index];
      const def = CARD_TYPES[card.type];
      if (!def) return;
      if (ap < def.cost) return;

      if (card.type === 'shield') {
        const target = unitById(payload.targetId);
        if (!target || target.owner !== slot) return;
        spendCard(slot, index);
        ap -= def.cost;
        target.shield += def.amount;
        pushEvt({
          type: 'card',
          slot,
          cardId: card.id,
          cardType: 'shield',
          targetId: target.id,
          damage: 0,
          absorbed: 0,
          shieldGain: def.amount,
          hp: target.hp,
          shield: target.shield,
          killed: false,
          ap,
        });
        return;
      }

      if (card.type === 'blink') {
        const actor = unitById(payload.unitId);
        if (!actor || actor.owner !== slot || actor.type === 'core') return;
        if (!isCoord(payload.to)) return;
        const [r, col] = payload.to;
        if (r === actor.r && col === actor.c) return;
        if (manhattan(actor, { r, c: col }) > def.range) return;
        if (unitAt(r, col)) return;
        spendCard(slot, index);
        ap -= def.cost;
        const from = [actor.r, actor.c];
        actor.r = r;
        actor.c = col;
        pushEvt({
          type: 'card',
          slot,
          cardId: card.id,
          cardType: 'blink',
          unitId: actor.id,
          from,
          to: [r, col],
          ap,
        });
        return;
      }

      if (card.type === 'overload') {
        spendCard(slot, index);
        ap -= def.cost;
        ap += 1;
        pushEvt({ type: 'card', slot, cardId: card.id, cardType: 'overload', ap });
        return;
      }

      if (card.type === 'railgun') {
        const target = unitById(payload.targetId);
        if (!target || target.owner === slot || target.type === 'core') return;
        spendCard(slot, index);
        ap -= def.cost;
        const res = applyDamage(target, def.damage, slot);
        pushEvt({
          type: 'card',
          slot,
          cardId: card.id,
          cardType: 'railgun',
          targetId: target.id,
          damage: res.dealt,
          absorbed: res.absorbed,
          hp: target.hp,
          shield: target.shield,
          killed: res.killed,
          ap,
        });
        if (!res.killed) return;
        removeUnit(target);
        stats[slot].kills += 1;
        pushEvt({ type: 'unit-destroyed', unitId: target.id, owner: target.owner, by: slot });
      }
    }

    function pickFaction(slot, faction) {
      if (phase !== 'setup') return;
      if (typeof faction !== 'string' || !FACTIONS[faction]) return;
      picks[slot] = faction;
      picked[slot] = true;
      // 只广播「谁选好了」，不广播选了什么；直到双方都选完才在 setup-done 里公开。
      pushEvt({ type: 'faction-picked', slot, picked: [picked[0], picked[1]] });
      if (picked[0] && picked[1]) startBattle();
    }

    // ---- 输入入口 ----
    function input(slot, payload) {
      if (slot !== 0 && slot !== 1) return;
      if (!isPlainObject(payload)) return;
      if (overResult) return;
      const type = payload.type;
      if (typeof type !== 'string') return;

      if (phase === 'setup') {
        if (type === 'pick-faction') pickFaction(slot, payload.faction);
        return;
      }
      if (phase !== 'playing') return;

      if (type === 'end-turn') {
        if (turn === slot) endTurn(slot);
        return;
      }
      if (turn !== slot) return;
      if (type === 'move') handleMove(slot, payload);
      else if (type === 'attack') handleAttack(slot, payload);
      else if (type === 'skill') handleSkill(slot, payload);
      else if (type === 'play-card') handlePlayCard(slot, payload);
      // 其它任何输入：安全忽略
    }

    // ---- 固定步长计时 ----
    function tick(dtMs) {
      if (overResult) return;
      const dt = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
      if (!dt) return;
      if (phase === 'setup') {
        setupT += dt;
        if (setupT + EPS >= SETUP_MS) startBattle();
      } else if (phase === 'playing') {
        turnT += dt;
        if (turnT + EPS >= TURN_MS) endTurn(turn, { timeout: true });
      }
    }

    // ---- 公共快照（绝不含手牌、牌库、未揭晓的选边、合法行动） ----
    function publicSnapshot() {
      return {
        game: GAME_ID,
        phase,
        round,
        maxRounds: MAX_ROUNDS,
        turn,
        turnNo,
        ap,
        apPerTurn: AP_PER_TURN,
        chips: [chips[0], chips[1]],
        factions: [factions[0], factions[1]],
        picked: [picked[0], picked[1]],
        units: units.map((u) => ({
          id: u.id,
          owner: u.owner,
          type: u.type,
          r: u.r,
          c: u.c,
          hp: u.hp,
          maxHp: u.maxHp,
          shield: u.shield,
          stun: u.stun,
          cooldown: u.cooldown,
        })),
        vault: { r: VAULT.r, c: VAULT.c, chipsToWin: CHIPS_TO_WIN },
        handCounts: [hands[0].length, hands[1].length],
        deckCounts: [decks[0].length, decks[1].length],
        discardCounts: [discards[0].length, discards[1].length],
        handLimit: HAND_LIMIT,
        setupMs: SETUP_MS,
        setupT: phase === 'setup' ? Math.round(setupT) : 0,
        setupLeftMs: phase === 'setup' ? Math.max(0, Math.round(SETUP_MS - setupT)) : 0,
        turnMs: TURN_MS,
        turnT: phase === 'playing' ? Math.round(turnT) : 0,
        turnLeftMs: phase === 'playing' ? Math.max(0, Math.round(TURN_MS - turnT)) : 0,
        winner: overResult ? overResult.winner : null,
        reason: overResult ? overResult.reason : null,
      };
    }

    function snapshot() {
      return publicSnapshot();
    }

    // ---- 私密快照：只加「本设备玩家」的手牌 / 选边 / 当前回合的合法行动 ----
    function legalActions(slot) {
      const out = { units: {}, cards: {}, canEndTurn: true };
      if (phase !== 'playing' || turn !== slot) return out;

      const ownLiving = units.filter((u) => u.owner === slot);
      for (const u of ownLiving) {
        if (u.type === 'core') continue;
        const def = UNIT_TYPES[u.type];
        const entry = { moves: [], attacks: [], skillTargets: [], skillReady: false };
        if (!u.stun && ap >= 1) {
          entry.moves = reachableCells(u, def.move);
          for (const t of units) {
            if (t.owner === slot) continue;
            const dist = manhattan(u, t);
            if (dist <= def.range) entry.attacks.push(t.id);
            if (u.cooldown === 0 && ap >= def.skill.cost) {
              if (def.skill.id === 'rend' && dist <= 1) entry.skillTargets.push(t.id);
              else if (def.skill.id === 'pin' && t.type !== 'core' && dist <= 2) entry.skillTargets.push(t.id);
            }
          }
          if (u.cooldown === 0 && ap >= def.skill.cost && def.skill.id === 'aegis') {
            for (const t of units) {
              if (t.owner === slot && manhattan(u, t) <= 2) entry.skillTargets.push(t.id);
            }
          }
          entry.skillReady = u.cooldown === 0 && ap >= def.skill.cost && entry.skillTargets.length > 0;
        }
        out.units[u.id] = entry;
      }

      for (const card of hands[slot]) {
        const def = CARD_TYPES[card.type];
        if (!def) continue;
        const affordable = ap >= def.cost;
        const info = { playable: false };
        if (card.type === 'shield') {
          if (affordable) {
            info.playable = true;
            info.targets = units.filter((t) => t.owner === slot).map((t) => t.id);
          }
        } else if (card.type === 'railgun') {
          const targets = units.filter((t) => t.owner !== slot && t.type !== 'core').map((t) => t.id);
          if (affordable && targets.length) {
            info.playable = true;
            info.targets = targets;
          }
        } else if (card.type === 'blink') {
          const ownUnits = units.filter((t) => t.owner === slot && t.type !== 'core');
          if (affordable && ownUnits.length) {
            info.playable = true;
            info.units = ownUnits.map((t) => t.id);
            info.blink = {};
            for (const t of ownUnits) {
              const cells = blinkCells(t);
              if (cells.length) info.blink[t.id] = cells;
            }
          }
        } else if (card.type === 'overload') {
          info.playable = true;
        }
        out.cards[card.id] = info;
      }
      return out;
    }

    function snapshotFor(slot) {
      const snap = publicSnapshot();
      if (slot !== 0 && slot !== 1) return snap;
      snap.you = slot;
      snap.myPick = picks[slot] || null;
      snap.hand = hands[slot].map((card) => ({ id: card.id, type: card.type }));
      snap.legal = phase === 'playing' && turn === slot ? legalActions(slot) : null;
      return snap;
    }

    // ---- 初始化 ----
    pushEvt({ type: 'setup-start', setupMs: SETUP_MS, factions: FACTION_KEYS.slice() });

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
