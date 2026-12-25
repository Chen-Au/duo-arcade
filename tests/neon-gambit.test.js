// 霓虹棋局 NEON GAMBIT — 服务端规则单测
// 固定步长 tick（不依赖真实计时器 / wall clock）；洗牌与抽牌用可复现的 seeded rng。
// 覆盖：准备/选边隐私、回合流转、合法行动、移动(BFS)、攻击、技能、四类手牌、金库占点、
//       核心击毁、回合上限/平局、超时、私密快照、防作弊与坏输入。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import plugin, {
  GAME_ID,
  BOARD_SIZE,
  MAX_ROUNDS,
  SETUP_MS,
  TURN_MS,
  AP_PER_TURN,
  HAND_LIMIT,
  START_HAND,
  CORE_HP,
  CHIPS_TO_WIN,
  SKILL_COOLDOWN,
  VAULT,
  UNIT_TYPES,
  FACTIONS,
  CARD_TYPES,
  DECK_RECIPE,
} from '../server/games/neon-gambit.js';

const DT = 1000 / plugin.tickRate;
const EPS = 1e-6;

function seededRng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeHarness({ seed = 1, players, factions = ['prism', 'crimson'], autoStart = true } = {}) {
  const game = plugin.create({
    players:
      players === undefined
        ? [
            { slot: 0, name: '阿电' },
            { slot: 1, name: '小霓' },
          ]
        : players,
    startAt: 1_900_000_000_000,
    now: () => 1_900_000_000_000,
    rng: seededRng(seed),
  });
  const allEvents = [];
  const drain = () => {
    const evs = game.events();
    allEvents.push(...evs);
    return evs;
  };
  drain(); // setup-start

  const h = {
    game,
    allEvents,
    pub: () => game.snapshot(),
    view: (slot) => game.snapshotFor(slot),
    result: () => game.result(),
    unit: (id) => game.snapshot().units.find((u) => u.id === id) || null,
    hand: (slot) => game.snapshotFor(slot).hand,
    card: (slot, type) => game.snapshotFor(slot).hand.find((c) => c.type === type) || null,
    legal: (slot) => game.snapshotFor(slot).legal,
    active: () => game.snapshot().turn,
    eventsOf: (type) => allEvents.filter((e) => e.type === type),
    input(slot, payload) {
      game.input(slot, payload);
      return drain();
    },
    pick(slot, faction) {
      return h.input(slot, { type: 'pick-faction', faction });
    },
    end(slot) {
      return h.input(slot, { type: 'end-turn' });
    },
    move(slot, unitId, to) {
      return h.input(slot, { type: 'move', unitId, to });
    },
    attack(slot, unitId, targetId) {
      return h.input(slot, { type: 'attack', unitId, targetId });
    },
    skill(slot, unitId, targetId) {
      return h.input(slot, { type: 'skill', unitId, targetId });
    },
    play(slot, cardId, extra = {}) {
      return h.input(slot, { type: 'play-card', cardId, ...extra });
    },
    step(ms = DT) {
      game.tick(ms);
      return drain();
    },
    advance(ms) {
      const n = Math.max(0, Math.ceil(ms / DT - 1e-9));
      const evs = [];
      for (let i = 0; i < n; i += 1) evs.push(...h.step());
      return evs;
    },
  };

  if (autoStart) {
    h.pick(0, factions[0]);
    h.pick(1, factions[1]);
  }
  return h;
}

function typesOf(h, owner) {
  const counts = {};
  for (const u of h.pub().units) {
    if (u.owner !== owner || u.type === 'core') continue;
    counts[u.type] = (counts[u.type] || 0) + 1;
  }
  return counts;
}

function cellOf(h, unitId) {
  const u = h.unit(unitId);
  return u ? [u.r, u.c] : null;
}

// 每个 P1 回合优先打出一张可打出的牌（绝不打核心 / 不占金库），用于验证抽牌与洗回。
function autoPlayOneCard(h) {
  const v = h.view(0);
  if (!v || !v.legal) return null;
  for (const type of ['overload', 'shield', 'railgun', 'blink']) {
    const card = v.hand.find((c) => c.type === type);
    const info = card && v.legal.cards[card.id];
    if (!card || !info || !info.playable) continue;
    if (type === 'overload') {
      h.play(0, card.id);
      return type;
    }
    if (type === 'shield') {
      h.play(0, card.id, { targetId: 'p0-core' });
      return type;
    }
    if (type === 'railgun') {
      h.play(0, card.id, { targetId: info.targets[0] });
      return type;
    }
    if (type === 'blink') {
      for (const uid of info.units) {
        const dest = (info.blink[uid] || []).find(([r, c]) => !(r === VAULT.r && c === VAULT.c));
        if (dest) {
          h.play(0, card.id, { unitId: uid, to: dest });
          return type;
        }
      }
    }
  }
  return null;
}

/* ================================================================== *
 * 准备阶段 / 选边隐私
 * ================================================================== */

test('准备阶段：公共快照没有单位/手牌，倒计时 10 秒；非法 slot 无副作用', () => {
  const h = makeHarness({ autoStart: false });
  const s = h.pub();
  assert.equal(s.game, GAME_ID);
  assert.equal(s.phase, 'setup');
  assert.equal(s.setupMs, SETUP_MS);
  assert.equal(s.setupLeftMs, SETUP_MS);
  assert.deepEqual(s.units, []);
  assert.deepEqual(s.factions, [null, null]);
  assert.deepEqual(s.picked, [false, false]);
  assert.deepEqual(s.handCounts, [0, 0]);
  assert.equal('hand' in s, false);
  assert.equal('legal' in s, false);
  assert.equal('myPick' in s, false);
  assert.equal(s.winner, null);
  assert.equal(h.view(0).legal, null);
  assert.deepEqual(h.view(0).hand, []);
  assert.deepEqual(h.view(1).hand, []);
  assert.equal(h.view(0).myPick, null);
  assert.equal(h.allEvents[0].type, 'setup-start');
  assert.equal(h.allEvents[0].setupMs, SETUP_MS);
  // 非法 slot 只拿公开快照
  assert.equal(h.game.snapshotFor(7).phase, 'setup');
  assert.equal('hand' in h.game.snapshotFor(7), false);
});

test('选边隐私：单方选择不进入公共快照与公共事件，双方选完才公开', () => {
  const h = makeHarness({ autoStart: false });
  const evs = h.pick(0, 'crimson');
  assert.deepEqual(h.pub().picked, [true, false]);
  assert.deepEqual(h.pub().factions, [null, null]);
  assert.equal(h.view(0).myPick, 'crimson');
  assert.equal(h.view(1).myPick, null);
  assert.equal(JSON.stringify(h.pub()).includes('crimson'), false);
  assert.equal(JSON.stringify(h.view(1)).includes('crimson'), false);
  assert.equal(JSON.stringify(evs).includes('crimson'), false);
  assert.ok(evs.some((e) => e.type === 'faction-picked' && e.slot === 0));
  assert.equal(h.pub().phase, 'setup');

  // 在对方尚未选择前，可以改选
  h.pick(0, 'prism');
  assert.equal(h.view(0).myPick, 'prism');
  assert.equal(h.pub().phase, 'setup');

  const done = h.pick(1, 'crimson');
  const s = h.pub();
  assert.equal(s.phase, 'playing');
  assert.deepEqual(s.factions, ['prism', 'crimson']);
  assert.ok(done.some((e) => e.type === 'setup-done'));
  assert.deepEqual(done.find((e) => e.type === 'setup-done').factions, ['prism', 'crimson']);
  assert.ok(done.some((e) => e.type === 'turn-start' && e.slot === 0));
  assert.deepEqual(h.pub().picked, [true, true]);
});

test('选边超时：双方默认棱镜议会，自动开局并进入 P1 回合', () => {
  const h = makeHarness({ autoStart: false });
  h.advance(SETUP_MS - 100);
  assert.equal(h.pub().phase, 'setup');
  assert.ok(h.pub().setupLeftMs > 0);
  h.advance(200);
  const s = h.pub();
  assert.equal(s.phase, 'playing');
  assert.deepEqual(s.factions, ['prism', 'prism']);
  assert.equal(s.turn, 0);
  assert.equal(s.turnNo, 1);
  assert.equal(s.ap, AP_PER_TURN);
  assert.equal(s.round, 1);
  assert.equal(s.units.length, 10);
  assert.equal(s.handCounts[0], 3);
  assert.equal(s.handCounts[1], 2);
  // 默认阵容是棱镜议会：双突击 + 哨兵 + 守卫
  assert.deepEqual(typesOf(h, 0), { striker: 2, sentinel: 1, guardian: 1 });
});

test('准备阶段忽略非选边输入、非法阵营与越权 slot', () => {
  const h = makeHarness({ autoStart: false });
  const before = JSON.stringify(h.pub());
  h.pick(0, 'chaos');
  h.pick(0, '');
  h.pick(1, null);
  h.input(0, { type: 'move', unitId: 'p0-0', to: [2, 1] });
  h.input(0, { type: 'end-turn' });
  h.input(0, { type: 'play-card', cardId: 'p0-c1' });
  h.game.input(4, { type: 'pick-faction', faction: 'prism' });
  assert.equal(JSON.stringify(h.pub()), before);
  assert.deepEqual(h.pub().picked, [false, false]);
  assert.equal(h.view(0).myPick, null);
  assert.equal(h.pub().phase, 'setup');
  // 之后仍能正常选边
  h.pick(0, 'prism');
  h.pick(1, 'prism');
  assert.equal(h.pub().phase, 'playing');
});

/* ================================================================== *
 * 开局 / 回合流转
 * ================================================================== */

test('开局阵容：每方 1 核心 + 4 棋子，P1 先手；起始手牌/牌库/公共字段正确', () => {
  const h = makeHarness({ seed: 1 });
  const s = h.pub();
  assert.equal(s.phase, 'playing');
  assert.equal(s.round, 1);
  assert.equal(s.maxRounds, MAX_ROUNDS);
  assert.equal(s.turn, 0);
  assert.equal(s.turnNo, 1);
  assert.equal(s.ap, AP_PER_TURN);
  assert.equal(s.units.length, 10);
  assert.equal(s.units.filter((u) => u.type === 'core').length, 2);
  assert.equal(s.handCounts[0], 3); // 起始 2 + 回合开始补 1
  assert.equal(s.handCounts[1], START_HAND);
  assert.equal(s.deckCounts[0], DECK_RECIPE.length - START_HAND - 1);
  assert.equal(s.deckCounts[1], DECK_RECIPE.length - START_HAND);
  assert.deepEqual(s.discardCounts, [0, 0]);
  assert.equal(s.handLimit, HAND_LIMIT);
  assert.deepEqual(s.chips, [0, 0]);
  assert.deepEqual(s.factions, ['prism', 'crimson']);
  assert.deepEqual(s.vault, { r: VAULT.r, c: VAULT.c, chipsToWin: CHIPS_TO_WIN });
  assert.equal(s.handCounts[0], h.view(0).hand.length);
  assert.equal(h.view(0).legal !== null, true);
  assert.equal(h.view(1).legal, null);

  // 双方核心
  const c0 = h.unit('p0-core');
  const c1 = h.unit('p1-core');
  assert.deepEqual([c0.r, c0.c], [4, 2]);
  assert.deepEqual([c1.r, c1.c], [0, 2]);
  assert.equal(c0.hp, CORE_HP);
  assert.equal(c1.hp, CORE_HP);
  assert.equal(c0.maxHp, CORE_HP);

  // 初始阵容（棱镜 vs 绯夜）
  assert.deepEqual(typesOf(h, 0), { striker: 2, sentinel: 1, guardian: 1 });
  assert.deepEqual(typesOf(h, 1), { striker: 1, sentinel: 2, guardian: 1 });

  // 所有棋子都在棋盘内、位置互不重叠
  const cells = s.units.map((u) => `${u.r},${u.c}`);
  assert.equal(new Set(cells).size, cells.length);
  for (const u of s.units) {
    assert.ok(Number.isInteger(u.r) && u.r >= 0 && u.r < BOARD_SIZE);
    assert.ok(Number.isInteger(u.c) && u.c >= 0 && u.c < BOARD_SIZE);
  }
});

test('阵营改变阵容与镜像站位（P1 绯夜 / P2 棱镜）', () => {
  const h = makeHarness({ seed: 1, factions: ['crimson', 'prism'] });
  assert.deepEqual(h.pub().factions, ['crimson', 'prism']);
  assert.deepEqual(typesOf(h, 0), { striker: 1, sentinel: 2, guardian: 1 });
  assert.deepEqual(typesOf(h, 1), { striker: 2, sentinel: 1, guardian: 1 });
  // 绯夜帮 P1：突击 (3,2)，双哨兵 (3,1)/(3,3)，守卫 (4,3)
  assert.equal(h.unit('p0-0').type, 'striker');
  assert.deepEqual(cellOf(h, 'p0-0'), [3, 2]);
  assert.deepEqual(cellOf(h, 'p0-1'), [3, 1]);
  assert.deepEqual(cellOf(h, 'p0-2'), [3, 3]);
  assert.deepEqual(cellOf(h, 'p0-3'), [4, 3]);
  // 棱镜议会 P2 上下镜像
  assert.deepEqual(cellOf(h, 'p1-0'), [1, 1]);
  assert.deepEqual(cellOf(h, 'p1-1'), [1, 3]);
  assert.deepEqual(cellOf(h, 'p1-2'), [1, 2]);
  assert.deepEqual(cellOf(h, 'p1-3'), [0, 1]);
  assert.deepEqual(cellOf(h, 'p0-core'), [4, 2]);
  assert.deepEqual(cellOf(h, 'p1-core'), [0, 2]);
});

test('双人同阵营也可开局：双方镜像站位不重叠', () => {
  const h = makeHarness({ seed: 5, factions: ['prism', 'prism'] });
  assert.deepEqual(h.pub().factions, ['prism', 'prism']);
  assert.deepEqual(typesOf(h, 0), typesOf(h, 1));
  const cells = h.pub().units.map((u) => `${u.r},${u.c}`);
  assert.equal(h.pub().units.length, 10);
  assert.equal(new Set(cells).size, 10);
});

test('回合流转：结束回合换手、AP 重置、P2 首回合补牌、P2 结束进入第 2 轮', () => {
  const h = makeHarness({ seed: 1 });
  h.end(0);
  let s = h.pub();
  assert.equal(s.turn, 1);
  assert.equal(s.round, 1);
  assert.equal(s.ap, AP_PER_TURN);
  assert.equal(s.turnNo, 2);
  assert.equal(s.handCounts[1], 3); // P2 首回合补 1 张
  assert.equal(h.view(1).legal !== null, true);
  assert.equal(h.view(0).legal, null);
  assert.equal(h.view(1).hand.length, 3);
  assert.ok(h.eventsOf('turn-start').some((e) => e.slot === 1 && e.round === 1));
  assert.ok(h.eventsOf('turn-end').some((e) => e.slot === 0 && e.nextTurn === 1));

  h.end(1);
  s = h.pub();
  assert.equal(s.turn, 0);
  assert.equal(s.round, 2);
  assert.equal(s.ap, AP_PER_TURN);
  assert.equal(s.turnNo, 3);
  assert.equal(s.handCounts[0], 3); // 手牌已满，不再补牌
  assert.equal(s.handCounts[1], 3);
  assert.ok(h.eventsOf('turn-end').some((e) => e.slot === 1 && e.nextRound === 2));
});

test('不同 rng 种子给出不同起始手牌（可重玩），牌库数量一致', () => {
  const a = makeHarness({ seed: 1 });
  const b = makeHarness({ seed: 2 });
  assert.notDeepEqual(
    a.hand(0).map((c) => c.type),
    b.hand(0).map((c) => c.type),
  );
  assert.equal(a.pub().deckCounts[0], b.pub().deckCounts[0]);
  assert.deepEqual(a.pub().factions, b.pub().factions);
  assert.equal(a.hand(0).length, HAND_LIMIT);
});

/* ================================================================== *
 * 移动 / 攻击
 * ================================================================== */

test('移动（BFS）：只能沿空格走，消耗 1 AP；被己方棋子围住的哨兵只能进金库', () => {
  const h = makeHarness({ seed: 1 });
  const legal = h.view(0).legal;
  // 棱镜 P1：哨兵 (3,2) 上下左右是己方突击/突击/核心，只剩金库
  assert.deepEqual(legal.units['p0-2'].moves, [[2, 2]]);
  // 守卫 (4,1)：上方己方突击、右方己方核心，只能往左
  assert.deepEqual(legal.units['p0-3'].moves, [[4, 0]]);
  // 突击 (3,1) 有 2 格移动力，初始可达 5 个空格
  assert.equal(legal.units['p0-0'].moves.length, 5);

  const evs = h.move(0, 'p0-0', [2, 1]);
  assert.equal(h.pub().ap, 1);
  assert.deepEqual(cellOf(h, 'p0-0'), [2, 1]);
  const mv = evs.find((e) => e.type === 'move');
  assert.ok(mv);
  assert.equal(mv.unitId, 'p0-0');
  assert.deepEqual(mv.from, [3, 1]);
  assert.deepEqual(mv.to, [2, 1]);
  assert.equal(mv.ap, 1);
  assert.equal(mv.slot, 0);
});

test('移动校验：越界/超距/占用格/敌方或核心棋子/错误坐标都被拒绝', () => {
  const h = makeHarness({ seed: 1 });
  h.end(0); // 让 P2 走一步，然后 P1 继续测试
  h.end(1);
  // P1 第 2 回合，AP 2，棋盘初始
  const cases = [
    [0, 'p0-0', [1, 1]], // 被 P2 哨兵占据
    [0, 'p0-0', [1, 3]], // 距离 3，超出 2 格移动力
    [0, 'p0-0', [3, 1]], // 原点
    [0, 'p0-0', [4, 2]], // 己方核心占据
    [0, 'p0-2', [1, 2]], // 哨兵只有 1 移动力，且目标被占
    [0, 'p0-3', [4, 2]], // 守卫 1 格，核心占据
    [0, 'p1-0', [2, 2]], // 敌方棋子
    [0, 'p0-core', [3, 2]], // 核心不能移动
    [0, 'nope', [2, 2]],
    [0, 'p0-0', [2]],
    [0, 'p0-0', [2.5, 1]],
    [0, 'p0-0', ['2', '1']],
    [0, 'p0-0', [-1, 2]],
    [0, 'p0-0', [5, 0]],
    [0, 'p0-0', [2, 1, 0]],
  ];
  for (const [slot, unitId, to] of cases) {
    h.move(slot, unitId, to);
    assert.equal(h.pub().ap, AP_PER_TURN, `bad move should be rejected: ${unitId} -> ${JSON.stringify(to)}`);
    assert.deepEqual(cellOf(h, 'p0-0'), [3, 1]);
    assert.deepEqual(cellOf(h, 'p0-2'), [3, 2]);
  }
  // 对手回合也不能动
  // 正确的移动仍然有效
  h.move(0, 'p0-2', [2, 2]);
  assert.equal(h.pub().ap, 1);
  assert.deepEqual(cellOf(h, 'p0-2'), [2, 2]);
});

test('攻击：射程、伤害、AP 与事件；敌方回合/越距/己方目标/核心目标均被校验', () => {
  const h = makeHarness({ seed: 1 });
  // 哨兵 (3,2) 射程 2：能打到 P2 突击 (1,2)，打不到 (1,1) 的哨兵
  assert.deepEqual(h.view(0).legal.units['p0-2'].attacks, ['p1-0']);
  assert.deepEqual(h.view(0).legal.units['p0-0'].attacks, []);
  assert.deepEqual(h.view(0).legal.units['p0-3'].attacks, []);

  let evs = h.attack(0, 'p0-2', 'p1-0');
  assert.equal(h.unit('p1-0').hp, 4);
  assert.equal(h.pub().ap, 1);
  const atk = evs.find((e) => e.type === 'attack');
  assert.ok(atk);
  assert.equal(atk.unitId, 'p0-2');
  assert.equal(atk.targetId, 'p1-0');
  assert.equal(atk.damage, 2);
  assert.equal(atk.absorbed, 0);
  assert.equal(atk.killed, false);
  assert.equal(atk.ap, 1);

  // 超距
  h.attack(0, 'p0-2', 'p1-1');
  assert.equal(h.unit('p1-1').hp, 4);
  assert.equal(h.pub().ap, 1);
  // 己方目标
  h.attack(0, 'p0-2', 'p0-core');
  assert.equal(h.unit('p0-core').hp, CORE_HP);
  // 敌方棋子（非当前回合方）不能当攻击者
  h.attack(1, 'p1-2', 'p0-0');
  assert.equal(h.unit('p0-0').hp, 6);
  // 核心不能当攻击者
  h.attack(0, 'p0-core', 'p1-core');
  assert.equal(h.unit('p1-core').hp, CORE_HP);

  // 第二次攻击把 P2 突击打到 2 血，AP 归零
  h.attack(0, 'p0-2', 'p1-0');
  assert.equal(h.unit('p1-0').hp, 2);
  assert.equal(h.pub().ap, 0);
  // AP 为 0 时无法再攻击
  h.attack(0, 'p0-2', 'p1-0');
  assert.equal(h.unit('p1-0').hp, 2);
});

/* ================================================================== *
 * 手牌
 * ================================================================== */

test('护盾先吸收伤害，再扣耐久（攻击事件区分 absorbed / damage）', () => {
  const h = makeHarness({ seed: 2 });
  const shield = h.card(0, 'shield');
  h.play(0, shield.id, { targetId: 'p0-0' });
  assert.equal(h.unit('p0-0').shield, 3);
  assert.equal(h.pub().ap, 1);
  h.end(0);
  // P2 绯夜哨兵 (1,1) 用 2 AP 连续两次打 (3,1) 的 P1 突击
  let evs = h.attack(1, 'p1-1', 'p0-0');
  assert.equal(h.unit('p0-0').shield, 1);
  assert.equal(h.unit('p0-0').hp, 6);
  const a1 = evs.find((e) => e.type === 'attack');
  assert.equal(a1.absorbed, 2);
  assert.equal(a1.damage, 0);
  assert.equal(a1.killed, false);

  evs = h.attack(1, 'p1-1', 'p0-0');
  assert.equal(h.unit('p0-0').shield, 0);
  assert.equal(h.unit('p0-0').hp, 5);
  const a2 = evs.find((e) => e.type === 'attack');
  assert.equal(a2.absorbed, 1);
  assert.equal(a2.damage, 1);
  assert.equal(h.pub().ap, 0);
});

test('护盾卡：只能给己方；+3 护盾；打出后进弃牌堆并消耗 1 AP', () => {
  const h = makeHarness({ seed: 2 });
  const shield = h.card(0, 'shield');
  const deckBefore = h.pub().deckCounts[0];

  h.play(0, shield.id, { targetId: 'p1-core' }); // 敌方核心
  assert.equal(h.unit('p1-core').shield, 0);
  assert.equal(h.pub().ap, AP_PER_TURN);
  assert.equal(h.hand(0).length, 3);

  h.play(0, shield.id, { targetId: 'missing' });
  assert.equal(h.pub().ap, AP_PER_TURN);
  assert.equal(h.hand(0).length, 3);

  const evs = h.play(0, shield.id, { targetId: 'p0-core' });
  assert.equal(h.unit('p0-core').shield, 3);
  assert.equal(h.pub().ap, AP_PER_TURN - 1);
  assert.equal(h.hand(0).length, 2);
  assert.equal(h.pub().handCounts[0], 2);
  assert.equal(h.pub().discardCounts[0], 1);
  assert.equal(h.pub().deckCounts[0], deckBefore);
  assert.ok(h.card(0, 'shield')); // 手里还有第二张护盾
  const ev = evs.find((e) => e.type === 'card');
  assert.ok(ev);
  assert.equal(ev.cardType, 'shield');
  assert.equal(ev.targetId, 'p0-core');
  assert.equal(ev.shieldGain, 3);
  assert.equal(ev.shield, 3);
});

test('闪现卡：2 格内空格、无视阻挡；占用格/超距/敌方/原地闪被拒绝', () => {
  const h = makeHarness({ seed: 1 });
  const blinks = h.hand(0).filter((c) => c.type === 'blink');
  assert.equal(blinks.length, 2);
  const card = blinks[0];
  const info = h.view(0).legal.cards[card.id];
  assert.equal(info.playable, true);
  assert.ok(info.units.includes('p0-3'));
  // 守卫 (4,1) → (4,3)：中间隔着己方核心 (4,2)，闪现可越过
  assert.ok(info.blink['p0-3'].some(([r, c]) => r === 4 && c === 3));
  assert.equal(info.blink['p0-3'].some(([r, c]) => r === 4 && c === 2), false);
  assert.equal(info.blink['p0-3'].some(([r, c]) => r === 2 && c === 0), false);

  h.play(0, card.id, { unitId: 'p0-3', to: [4, 2] }); // 己方核心占用
  h.play(0, card.id, { unitId: 'p0-3', to: [2, 0] }); // 距离 3
  h.play(0, card.id, { unitId: 'p0-3', to: [4, 1] }); // 原地
  h.play(0, card.id, { unitId: 'p1-0', to: [2, 0] }); // 敌方棋子
  assert.deepEqual(cellOf(h, 'p0-3'), [4, 1]);
  assert.equal(h.pub().ap, AP_PER_TURN);
  assert.equal(h.hand(0).length, 3);

  const evs = h.play(0, card.id, { unitId: 'p0-3', to: [4, 3] });
  assert.deepEqual(cellOf(h, 'p0-3'), [4, 3]);
  assert.equal(h.pub().ap, AP_PER_TURN - 1);
  assert.equal(h.hand(0).length, 2);
  const ev = evs.find((e) => e.type === 'card');
  assert.equal(ev.cardType, 'blink');
  assert.deepEqual(ev.from, [4, 1]);
  assert.deepEqual(ev.to, [4, 3]);
  assert.equal(ev.unitId, 'p0-3');
});

test('轨道炮：任意敌方棋子 4 伤害并可击杀 4 血哨兵；不能打核心/己方；耗 2 AP', () => {
  const h = makeHarness({ seed: 4 });
  const rg = h.card(0, 'railgun');
  assert.ok(rg);
  const info = h.view(0).legal.cards[rg.id];
  assert.equal(info.playable, true);
  assert.ok(info.targets.includes('p1-1'));
  assert.equal(info.targets.includes('p1-core'), false);
  assert.equal(info.targets.includes('p0-0'), false);

  h.play(0, rg.id, { targetId: 'p1-core' });
  assert.equal(h.unit('p1-core').hp, CORE_HP);
  assert.equal(h.pub().ap, AP_PER_TURN);
  assert.equal(h.hand(0).length, 3);

  h.play(0, rg.id, { targetId: 'p0-0' });
  assert.equal(h.unit('p0-0').hp, 6);
  assert.equal(h.pub().ap, AP_PER_TURN);

  const evs = h.play(0, rg.id, { targetId: 'p1-1' }); // 绯夜哨兵 4 血
  assert.equal(h.unit('p1-1'), null);
  assert.equal(h.pub().ap, 0);
  assert.equal(h.pub().handCounts[0], 2);
  assert.ok(evs.some((e) => e.type === 'card' && e.cardType === 'railgun' && e.killed === true));
  assert.ok(evs.some((e) => e.type === 'unit-destroyed' && e.unitId === 'p1-1' && e.by === 0));
  assert.equal(h.pub().discardCounts[0], 1);

  // AP 为 0，不能再移动
  h.move(0, 'p0-0', [2, 1]);
  assert.deepEqual(cellOf(h, 'p0-0'), [3, 1]);
});

test('过载：0 费 +1 AP，可超过基础上限；连打两张变 4 AP', () => {
  const h = makeHarness({ seed: 31 });
  const overloads = h.hand(0).filter((c) => c.type === 'overload');
  assert.equal(overloads.length, 2);
  h.play(0, overloads[0].id);
  assert.equal(h.pub().ap, AP_PER_TURN + 1);
  const evs = h.play(0, overloads[1].id);
  assert.equal(h.pub().ap, AP_PER_TURN + 2);
  assert.equal(h.pub().handCounts[0], 1);
  assert.equal(h.pub().discardCounts[0], 2);
  const ev = evs.find((e) => e.type === 'card');
  assert.equal(ev.cardType, 'overload');
  assert.equal(ev.ap, 4);
  assert.equal(h.hand(0)[0].type, 'blink');
  // 用了 0 AP 的牌，AP 保留可继续用
  h.move(0, 'p0-0', [2, 1]);
  assert.equal(h.pub().ap, 3);
});

test('AP 耗尽：费用不足的牌不可打出并标记 playable=false；过载仍可 0 费打出', () => {
  const h = makeHarness({ seed: 2 }); // 起始手牌：过载、护盾、护盾
  h.move(0, 'p0-0', [2, 1]);
  h.move(0, 'p0-1', [2, 3]);
  assert.equal(h.pub().ap, 0);
  const shield = h.card(0, 'shield');
  const overload = h.card(0, 'overload');
  assert.equal(h.view(0).legal.cards[shield.id].playable, false);
  assert.equal(h.view(0).legal.cards[overload.id].playable, true);

  h.play(0, shield.id, { targetId: 'p0-core' });
  assert.equal(h.unit('p0-core').shield, 0);
  assert.equal(h.hand(0).length, 3);

  h.play(0, overload.id);
  assert.equal(h.pub().ap, 1);
  assert.equal(h.view(0).legal.cards[shield.id].playable, true);
  h.play(0, shield.id, { targetId: 'p0-core' });
  assert.equal(h.unit('p0-core').shield, 3);
  assert.equal(h.pub().ap, 0);
});

test('手牌上限 3：满手不补牌；打出一张后下回合补 1 张', () => {
  const h = makeHarness({ seed: 2 });
  assert.equal(h.hand(0).length, HAND_LIMIT);
  const deck0 = h.pub().deckCounts[0];
  h.end(0);
  h.end(1);
  assert.equal(h.hand(0).length, HAND_LIMIT);
  assert.equal(h.pub().deckCounts[0], deck0);

  const shield = h.card(0, 'shield');
  const evs = h.play(0, shield.id, { targetId: 'p0-core' });
  assert.ok(evs.some((e) => e.type === 'card'));
  assert.equal(h.hand(0).length, HAND_LIMIT - 1);
  h.end(0);
  h.end(1);
  assert.equal(h.hand(0).length, HAND_LIMIT);
  assert.equal(h.pub().deckCounts[0], deck0 - 1);
  assert.equal(h.pub().discardCounts[0], 1);
});

test('牌库耗尽后弃牌堆会洗回（reshuffle），手牌始终不超过上限', () => {
  const h = makeHarness({ seed: 2 });
  let reshuffled = false;
  for (let turn = 1; turn <= 12 && !reshuffled; turn += 1) {
    assert.ok(h.hand(0).length <= HAND_LIMIT);
    autoPlayOneCard(h);
    h.end(0);
    h.end(1);
    assert.equal(h.result(), null);
    reshuffled = h.eventsOf('reshuffle').some((e) => e.slot === 0);
    assert.equal(h.pub().handCounts[0], h.hand(0).length);
    assert.equal(h.pub().handCounts[0] + h.pub().deckCounts[0] + h.pub().discardCounts[0], DECK_RECIPE.length);
  }
  assert.equal(reshuffled, true, 'expected deck to reshuffle within 12 turns');
  assert.ok(h.pub().deckCounts[0] > 0);
});

/* ================================================================== *
 * 私密性 / 防作弊 / 坏输入
 * ================================================================== */

test('卡牌隐私：公共快照与事件不含手牌；私人快照只含自己的牌', () => {
  const h = makeHarness({ seed: 4 });
  const hand0 = h.hand(0);
  assert.equal(hand0.length, 3);
  const pubJson = JSON.stringify(h.pub());
  assert.equal(pubJson.includes('"hand"'), false);
  assert.equal(pubJson.includes('"legal"'), false);
  assert.equal(pubJson.includes('"myPick"'), false);
  for (const c of hand0) assert.equal(pubJson.includes(c.id), false);

  const shield = h.card(0, 'shield');
  const evs = h.play(0, shield.id, { targetId: 'p0-core' });
  const evJson = JSON.stringify(evs);
  assert.equal(evJson.includes('railgun'), false);
  const remaining = h.hand(0);
  assert.equal(remaining.length, 2);
  for (const c of remaining) {
    assert.equal(JSON.stringify(h.pub()).includes(c.id), false);
    assert.equal(evJson.includes(c.id), false);
  }
  // 对手视图也不能看到 P1 的手牌（只看到自己的）
  const p2Json = JSON.stringify(h.view(1));
  assert.equal(p2Json.includes(shield.id), false);
  for (const c of remaining) assert.equal(p2Json.includes(c.id), false);

  // 抽牌 / 换回合不产生带牌面的事件
  h.end(0);
  const startEvents = h.eventsOf('turn-start');
  assert.equal(JSON.stringify(startEvents).includes('railgun'), false);
  assert.equal(JSON.stringify(h.eventsOf('reshuffle')).includes('railgun'), false);

  // 非法 slot 只返回公共快照
  const odd = h.game.snapshotFor(9);
  assert.equal('hand' in odd, false);
  assert.equal('myPick' in odd, false);
  assert.equal('legal' in odd, false);
});

test('合法行动只下发给当前行动方，且只含自己的棋子', () => {
  const h = makeHarness({ seed: 1 });
  assert.ok(h.view(0).legal);
  assert.equal(h.view(1).legal, null);
  h.end(0);
  assert.equal(h.view(0).legal, null);
  assert.ok(h.view(1).legal);
  const legal = h.view(1).legal;
  for (const id of Object.keys(legal.units)) {
    const u = h.unit(id);
    assert.ok(u);
    assert.equal(u.owner, 1);
    assert.notEqual(u.type, 'core');
  }
  for (const cardId of Object.keys(legal.cards)) {
    assert.ok(h.hand(1).some((c) => c.id === cardId));
  }
  // 对手手里没有自己的牌
  for (const id of Object.keys(legal.cards)) {
    assert.equal(h.hand(0).some((c) => c.id === id), false);
  }
});

test('坏输入 / 越权操作不抛错、不改变状态，之后仍可正常行动', () => {
  const h = makeHarness({ seed: 1 });
  const before = JSON.stringify(h.pub());
  const bad = [
    null,
    undefined,
    [],
    'move',
    5,
    {},
    { type: 42 },
    { type: 'move' },
    { type: 'move', unitId: {}, to: [2, 1] },
    { type: 'move', unitId: 'p0-0', to: ['2', '1'] },
    { type: 'move', unitId: 'p0-0', to: [1.5, 2] },
    { type: 'move', unitId: 'p0-0', to: [9, 9] },
    { type: 'attack', unitId: 'p0-0', targetId: 'p0-0' },
    { type: 'attack', unitId: 'p0-0', targetId: {} },
    { type: 'skill', unitId: 'p0-0', targetId: 'p1-0' },
    { type: 'play-card', cardId: 'fake' },
    { type: 'play-card', cardId: null },
    { type: 'play-card', cardId: 'p0-does-not-exist', targetId: [] },
    { type: 'dance' },
  ];
  for (const payload of bad) {
    assert.doesNotThrow(() => h.input(0, payload));
  }
  assert.doesNotThrow(() => h.game.input(2, { type: 'end-turn' }));
  assert.doesNotThrow(() => h.game.input(-1, { type: 'move', unitId: 'p0-0', to: [2, 1] }));
  assert.equal(JSON.stringify(h.pub()), before);
  assert.equal(h.pub().ap, AP_PER_TURN);

  // 无效的 tick 不会推进时间/回合
  assert.doesNotThrow(() => h.game.tick(NaN));
  assert.doesNotThrow(() => h.game.tick('bad'));
  assert.doesNotThrow(() => h.game.tick(-100));
  assert.doesNotThrow(() => h.game.tick(0));
  assert.equal(h.pub().turnT, 0);
  assert.equal(h.pub().turn, 0);

  // 之后仍可正常行动
  h.move(0, 'p0-0', [2, 1]);
  assert.equal(h.pub().ap, 1);
  assert.deepEqual(cellOf(h, 'p0-0'), [2, 1]);
  // 快照/事件都是可 JSON 序列化的轻量对象
  for (const snap of [h.pub(), h.view(0), h.view(1)]) {
    const text = JSON.stringify(snap);
    assert.ok(text.length > 2 && text.length < 20_000);
    assert.equal(JSON.parse(text).game, GAME_ID);
  }
});

test('防作弊：不能打对手的牌；伪造 cardType/cost/damage 字段无效；非当前回合无权行动', () => {
  const h = makeHarness({ seed: 4 });
  h.end(0); // P2 回合，P2 补牌
  h.end(1); // P1 第 2 回合
  const p2Card = h.hand(1)[0];
  assert.ok(p2Card);
  const apBefore = h.pub().ap;
  const handBefore = h.hand(0).length;
  h.play(0, p2Card.id, { targetId: 'p1-core' });
  assert.equal(h.pub().ap, apBefore);
  assert.equal(h.hand(0).length, handBefore);
  assert.equal(h.unit('p1-core').shield, 0);
  assert.equal(h.unit('p1-core').hp, CORE_HP);

  // 伪造字段：把护盾牌说成轨道炮、0 费、99 伤害、目标填自己核心 → 仍按护盾牌结算
  const shield = h.card(0, 'shield');
  const evs = h.play(0, shield.id, {
    cardType: 'railgun',
    cost: 0,
    damage: 99,
    targetId: 'p0-core',
  });
  const ev = evs.find((e) => e.type === 'card');
  assert.equal(ev.cardType, 'shield');
  assert.equal(h.unit('p0-core').shield, 3);
  assert.equal(h.pub().ap, apBefore - 1);
  assert.equal(h.hand(0).length, handBefore - 1);

  // 非当前回合：P2 在 P1 回合尝试移动/结束回合（end-turn 只有当前行动方有效）
  h.input(1, { type: 'move', unitId: 'p1-0', to: [2, 2] });
  assert.deepEqual(cellOf(h, 'p1-0'), [1, 2]);
  h.end(1); // P1 的回合，P2 发 end-turn 无效
  assert.equal(h.pub().turn, 0);
  assert.equal(h.pub().turnNo, 3);
});

/* ================================================================== *
 * 技能
 * ================================================================== */

test('哨兵技能·禁锢弹：1 伤害 + 禁锢；被禁锢的棋子不能行动也不能占金库；回合结束后解除', () => {
  const h = makeHarness({ seed: 1 });
  // P1：哨兵进金库；先检查 2 格内技能目标（不含核心）
  h.move(0, 'p0-2', [2, 2]);
  const legal1 = h.view(0).legal.units['p0-2'];
  assert.ok(legal1.attacks.includes('p1-core')); // 射程 2 可以普通攻击核心
  assert.ok(legal1.skillTargets.includes('p1-0'));
  assert.equal(legal1.skillTargets.includes('p1-core'), false); // 禁锢弹不能打核心
  h.attack(0, 'p0-2', 'p1-core'); // AP 0
  h.end(0);
  assert.equal(h.pub().chips[0], 1);
  assert.equal(h.pub().turn, 1);

  // P2 哨兵 (1,1) 对金库上的 P1 哨兵使用禁锢弹（距离 2）
  assert.ok(h.view(1).legal.units['p1-1'].skillTargets.includes('p0-2'));
  const evs = h.skill(1, 'p1-1', 'p0-2');
  const sk = evs.find((e) => e.type === 'skill');
  assert.ok(sk);
  assert.equal(sk.skill, 'pin');
  assert.equal(sk.damage, 1);
  assert.equal(sk.stunned, true);
  assert.equal(h.unit('p0-2').hp, 3);
  assert.equal(h.unit('p0-2').stun, 1);
  assert.equal(h.unit('p1-1').cooldown, SKILL_COOLDOWN);
  assert.equal(h.pub().ap, 1);
  h.end(1);

  // P1 第 2 回合：被禁锢 → 没有合法行动；强行输入无效
  const legal2 = h.view(0).legal.units['p0-2'];
  assert.deepEqual(legal2.moves, []);
  assert.deepEqual(legal2.attacks, []);
  assert.deepEqual(legal2.skillTargets, []);
  assert.equal(legal2.skillReady, false);
  h.move(0, 'p0-2', [1, 2]);
  h.attack(0, 'p0-2', 'p1-core');
  h.skill(0, 'p0-2', 'p1-0');
  assert.equal(h.pub().ap, AP_PER_TURN);
  assert.deepEqual(cellOf(h, 'p0-2'), [2, 2]);
  assert.equal(h.unit('p1-core').hp, 10);

  // 回合结束：被禁锢的棋子不占点；禁锢在拥有者回合结束时解除
  const endEvs = h.end(0);
  const endEv = endEvs.find((e) => e.type === 'turn-end');
  assert.equal(endEv.vaultBlocked, true);
  assert.equal(endEv.vaultGain, false);
  assert.equal(h.pub().chips[0], 1);
  assert.equal(h.unit('p0-2').stun, 0);
  h.end(1); // P1 第 3 回合
  assert.ok(h.view(0).legal.units['p0-2'].moves.length > 0);
  h.end(0);
  assert.equal(h.pub().chips[0], 2);
});

test('突击技能·裂空斩：3 伤害、冷却 2 回合（每两回合才能再用）', () => {
  const h = makeHarness({ seed: 1 });
  h.move(0, 'p0-0', [2, 1]); // 与 P2 哨兵 (1,1) 相邻
  const legal = h.view(0).legal.units['p0-0'];
  assert.ok(legal.skillTargets.includes('p1-1'));
  assert.equal(legal.skillReady, true);

  const evs = h.skill(0, 'p0-0', 'p1-1');
  const sk = evs.find((e) => e.type === 'skill');
  assert.equal(sk.skill, 'rend');
  assert.equal(sk.damage, 3);
  assert.equal(h.unit('p1-1').hp, 1); // 4 - 3
  assert.equal(h.pub().ap, 0); // 2 - 1 移动 - 1 技能
  assert.equal(h.unit('p0-0').cooldown, SKILL_COOLDOWN);

  // 冷却中：立刻再用无效
  h.skill(0, 'p0-0', 'p1-1');
  assert.equal(h.unit('p1-1').hp, 1);
  assert.equal(h.pub().ap, 0);
  h.end(0);
  h.end(1);
  // 第 2 回合：冷却从 2 → 1，仍不能用
  assert.equal(h.pub().ap, AP_PER_TURN);
  assert.equal(h.unit('p0-0').cooldown, 1);
  assert.equal(h.view(0).legal.units['p0-0'].skillTargets.length, 0);
  h.skill(0, 'p0-0', 'p1-1');
  assert.equal(h.unit('p1-1').hp, 1);
  // 普通攻击收掉 1 血哨兵
  h.attack(0, 'p0-0', 'p1-1');
  assert.equal(h.unit('p1-1'), null);
  h.end(0);
  h.end(1);
  // 第 3 回合：冷却归 0，技能重新可用
  assert.equal(h.unit('p0-0').cooldown, 0);
});

test('突击技能击杀返还 1 AP，并产生击毁事件（裂空斩）', () => {
  const h = makeHarness({ seed: 1 });
  h.move(0, 'p0-0', [2, 1]);
  h.attack(0, 'p0-0', 'p1-1'); // 普攻 2：4 → 2 血
  assert.equal(h.unit('p1-1').hp, 2);
  assert.equal(h.pub().ap, 0);
  h.end(0);
  h.end(1);
  assert.equal(h.pub().ap, AP_PER_TURN);

  const evs = h.skill(0, 'p0-0', 'p1-1'); // 3 伤害击杀
  assert.equal(h.unit('p1-1'), null);
  assert.equal(h.pub().ap, AP_PER_TURN); // 2 - 1 + 1 返还
  assert.ok(evs.some((e) => e.type === 'skill' && e.refund === 1 && e.killed === true));
  assert.ok(evs.some((e) => e.type === 'unit-destroyed' && e.unitId === 'p1-1' && e.by === 0));
  assert.equal(h.unit('p0-0').cooldown, SKILL_COOLDOWN);
  // 返还的 AP 可继续使用
  h.move(0, 'p0-0', [2, 2]);
  assert.deepEqual(cellOf(h, 'p0-0'), [2, 2]);
  assert.equal(h.pub().ap, AP_PER_TURN - 1);
});

test('守卫技能·相位壁垒：2 格内己方 +3 护盾（可自己）；超出范围/敌方/冷却被拒绝', () => {
  const h = makeHarness({ seed: 1 });
  const legal = h.view(0).legal.units['p0-3'];
  assert.equal(legal.skillReady, true);
  assert.deepEqual(legal.skillTargets.slice().sort(), ['p0-0', 'p0-2', 'p0-3', 'p0-core'].sort());
  assert.equal(legal.skillTargets.includes('p0-1'), false); // 距离 3

  h.skill(0, 'p0-3', 'p0-1'); // 超距
  assert.equal(h.unit('p0-1').shield, 0);
  assert.equal(h.pub().ap, AP_PER_TURN);
  h.skill(0, 'p0-3', 'p1-0'); // 敌方
  assert.equal(h.unit('p1-0').shield, 0);
  assert.equal(h.pub().ap, AP_PER_TURN);

  let evs = h.skill(0, 'p0-3', 'p0-core');
  let ev = evs.find((e) => e.type === 'skill');
  assert.equal(ev.skill, 'aegis');
  assert.equal(ev.shieldGain, 3);
  assert.equal(h.unit('p0-core').shield, 3);
  assert.equal(h.pub().ap, 1);
  assert.equal(h.unit('p0-3').cooldown, SKILL_COOLDOWN);

  // 冷却中不能给自己加盾
  h.skill(0, 'p0-3', 'p0-3');
  assert.equal(h.unit('p0-3').shield, 0);
  h.end(0);
  h.end(1);
  h.skill(0, 'p0-3', 'p0-3'); // 第 2 回合冷却 1
  assert.equal(h.unit('p0-3').shield, 0);
  h.end(0);
  h.end(1);
  // 第 3 回合冷却 0，可对自己使用
  assert.equal(h.unit('p0-3').cooldown, 0);
  evs = h.skill(0, 'p0-3', 'p0-3');
  ev = evs.find((e) => e.type === 'skill');
  assert.equal(ev.targetId, 'p0-3');
  assert.equal(h.unit('p0-3').shield, 3);
  assert.equal(h.pub().ap, AP_PER_TURN - 1);
  assert.equal(h.unit('p0-3').cooldown, SKILL_COOLDOWN);
});

/* ================================================================== *
 * 金库占点 / 核心击毁 / 结算
 * ================================================================== */

test('金库占点：回合结束站在金库 +1 筹码；3 枚筹码直接获胜，结算格式标准', () => {
  const h = makeHarness({ seed: 1 });
  // 回合 1：哨兵走进金库并打核心 2 点；结束 +1 筹码
  h.move(0, 'p0-2', [2, 2]);
  h.attack(0, 'p0-2', 'p1-core');
  assert.equal(h.unit('p1-core').hp, 10);
  h.end(0);
  assert.equal(h.pub().chips[0], 1);
  h.end(1);

  // 回合 2：哨兵两次攻击核心（10 → 6）；结束 +1 → 2 筹码
  h.attack(0, 'p0-2', 'p1-core');
  h.attack(0, 'p0-2', 'p1-core');
  assert.equal(h.unit('p1-core').hp, 6);
  h.end(0);
  assert.equal(h.pub().chips[0], 2);
  h.end(1);

  // 回合 3：再攻击两次（6 → 2）；结束占点 → 3 筹码 victory
  h.attack(0, 'p0-2', 'p1-core');
  h.attack(0, 'p0-2', 'p1-core');
  assert.equal(h.unit('p1-core').hp, 2);
  const evs = h.end(0);
  const res = h.result();
  assert.ok(res);
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'vault-control');
  assert.equal(h.pub().phase, 'over');
  assert.equal(h.pub().winner, 0);
  assert.equal(h.pub().reason, 'vault-control');
  const stats = res.stats;
  assert.equal(typeof stats.summary, 'string');
  assert.ok(stats.summary.includes('金库'));
  assert.ok(Array.isArray(stats.rows));
  const rowLabels = stats.rows.map((r) => r.label);
  for (const label of ['核心耐久', '金库筹码', '击毁棋子', '造成伤害', '使用手牌', '技能次数', '超时次数', '回合数']) {
    assert.ok(rowLabels.includes(label), `missing row ${label}`);
  }
  const roundRow = stats.rows.find((r) => r.label === '回合数');
  assert.equal(roundRow.p1, '3');
  assert.equal(roundRow.p2, '3');
  for (const row of stats.rows) {
    assert.equal(typeof row.label, 'string');
    assert.equal(typeof row.p1, 'string');
    assert.equal(typeof row.p2, 'string');
  }
  const chipRow = stats.rows.find((r) => r.label === '金库筹码');
  assert.deepEqual([chipRow.p1, chipRow.p2], ['3', '0']);
  const coreRow = stats.rows.find((r) => r.label === '核心耐久');
  assert.equal(coreRow.p1, '12 / 12');
  assert.equal(coreRow.p2, '2 / 12');
  assert.equal(JSON.parse(JSON.stringify(res)).winner, 0);
  assert.ok(evs.some((e) => e.type === 'vault-point' && e.chips === 3 && e.slot === 0));
  assert.ok(evs.some((e) => e.type === 'over' && e.winner === 0));

  // 结束后任何输入都被忽略
  const frozen = JSON.stringify(h.pub());
  h.attack(0, 'p0-2', 'p1-core');
  h.end(0);
  h.input(0, { type: 'pick-faction', faction: 'crimson' });
  h.input(1, { type: 'end-turn' });
  assert.equal(JSON.stringify(h.pub()), frozen);
});

test('核心击毁：清出非金库射击位后打爆核心；占点 2 枚但未触发金库胜利', () => {
  const h = makeHarness({ seed: 11 }); // P1 起始手牌：闪现、轨道炮、轨道炮
  const rg = h.card(0, 'railgun');
  assert.ok(rg);

  // T1：哨兵进金库，打核心 2；占点 1
  h.move(0, 'p0-2', [2, 2]);
  h.attack(0, 'p0-2', 'p1-core');
  h.end(0);
  assert.equal(h.pub().chips[0], 1);
  h.end(1);

  // T2：轨道炮把 P2 突击打到 2 血；占点 2
  h.play(0, rg.id, { targetId: 'p1-0' });
  assert.equal(h.unit('p1-0').hp, 2);
  assert.equal(h.pub().ap, 0);
  h.end(0);
  assert.equal(h.pub().chips[0], 2);
  h.end(1);

  // T3：普攻收掉突击，哨兵走进 (1,2)（非金库）——本回合不占点
  h.attack(0, 'p0-2', 'p1-0');
  h.move(0, 'p0-2', [1, 2]);
  assert.equal(h.unit('p1-0'), null);
  assert.deepEqual(cellOf(h, 'p0-2'), [1, 2]);
  h.end(0);
  assert.equal(h.pub().chips[0], 2);
  h.end(1);

  // T4：从 (1,2) 两次攻击核心（10 → 6）
  h.attack(0, 'p0-2', 'p1-core');
  h.attack(0, 'p0-2', 'p1-core');
  assert.equal(h.unit('p1-core').hp, 6);
  h.end(0);
  assert.equal(h.pub().chips[0], 2);
  h.end(1);

  // T5：再两次（6 → 2）
  h.attack(0, 'p0-2', 'p1-core');
  h.attack(0, 'p0-2', 'p1-core');
  assert.equal(h.unit('p1-core').hp, 2);
  h.end(0);
  h.end(1);

  // T6：最后一击，核心归零 → core-destroyed
  const evs = h.attack(0, 'p0-2', 'p1-core');
  const res = h.result();
  assert.ok(res);
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'core-destroyed');
  assert.ok(res.stats.summary.includes('核心击毁'));
  const coreRow = res.stats.rows.find((r) => r.label === '核心耐久');
  assert.equal(coreRow.p2, '0 / 12');
  const chipRow = res.stats.rows.find((r) => r.label === '金库筹码');
  assert.equal(chipRow.p1, '2');
  assert.ok(evs.some((e) => e.type === 'attack' && e.targetId === 'p1-core' && e.killed === true));
  assert.ok(evs.some((e) => e.type === 'over' && e.winner === 0 && e.reason === 'core-destroyed'));
  assert.equal(h.unit('p1-core').hp, 0);
  assert.equal(h.unit('p1-core').stun, 0);
});

/* ================================================================== *
 * 回合上限 / 平局 / 超时
 * ================================================================== */

function finishAllTurns(h, maxTurns = 80) {
  let turns = 0;
  while (!h.result() && turns < maxTurns) {
    h.end(h.pub().turn);
    turns += 1;
  }
  return turns;
}

test('打满 16 轮仍完全均势 → 平局（draw），之后不再接受输入', () => {
  const h = makeHarness({ seed: 1 });
  const turns = finishAllTurns(h);
  assert.equal(turns, MAX_ROUNDS * 2);
  const res = h.result();
  assert.ok(res);
  assert.equal(res.winner, null);
  assert.equal(res.reason, 'draw');
  assert.equal(h.pub().phase, 'over');
  assert.equal(h.pub().round, MAX_ROUNDS);
  assert.equal(res.stats.turns, MAX_ROUNDS * 2);
  assert.equal(res.stats.rounds, MAX_ROUNDS);
  assert.ok(res.stats.summary.includes('难分'));
  const coreRow = res.stats.rows.find((r) => r.label === '核心耐久');
  assert.deepEqual([coreRow.p1, coreRow.p2], ['12 / 12', '12 / 12']);
  const frozen = JSON.stringify(h.pub());
  h.end(0);
  h.move(1, 'p1-0', [2, 2]);
  assert.equal(JSON.stringify(h.pub()), frozen);
});

test('打满回合按核心耐久判定：P1 造成过 2 点核心伤害 → 回合耗尽胜', () => {
  const h = makeHarness({ seed: 1 });
  // T1：P1 哨兵进金库、打核心 2 点；占点 1
  h.move(0, 'p0-2', [2, 2]);
  h.attack(0, 'p0-2', 'p1-core');
  h.end(0);
  assert.equal(h.pub().chips[0], 1);
  h.end(1);
  // T2：哨兵离开金库，不再占点；结束本轮后双方一直结束回合
  h.move(0, 'p0-2', [2, 3]);
  h.end(0);
  assert.equal(h.pub().chips[0], 1);
  h.end(1);
  const extra = finishAllTurns(h);
  assert.ok(extra > 0);
  const res = h.result();
  assert.ok(res);
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'round-limit');
  assert.equal(h.pub().round, MAX_ROUNDS);
  const coreRow = res.stats.rows.find((r) => r.label === '核心耐久');
  assert.deepEqual([coreRow.p1, coreRow.p2], ['12 / 12', '10 / 12']);
  assert.ok(res.stats.summary.includes('回合打满'));
});

test('打满回合时核心耐久相同则比金库筹码：P1 多 1 枚筹码 → 回合耗尽胜', () => {
  const h = makeHarness({ seed: 1 });
  // T1：P1 哨兵进金库结束 → 1 筹码；不攻击核心
  h.move(0, 'p0-2', [2, 2]);
  h.end(0);
  assert.equal(h.pub().chips[0], 1);
  assert.equal(h.unit('p1-core').hp, CORE_HP);
  h.end(1);
  // T2：离开金库
  h.move(0, 'p0-2', [2, 3]);
  h.end(0);
  h.end(1);
  finishAllTurns(h);
  const res = h.result();
  assert.ok(res);
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'round-limit');
  const coreRow = res.stats.rows.find((r) => r.label === '核心耐久');
  assert.deepEqual([coreRow.p1, coreRow.p2], ['12 / 12', '12 / 12']);
  const chipRow = res.stats.rows.find((r) => r.label === '金库筹码');
  assert.deepEqual([chipRow.p1, chipRow.p2], ['1', '0']);
});

test('回合限时：28 秒未行动自动结束回合并计入超时；不执行自动行动；金库仍按站位结算', () => {
  const h = makeHarness({ seed: 1 });
  h.move(0, 'p0-2', [2, 2]); // 耗 1 AP 后挂机
  assert.equal(h.pub().ap, 1);
  h.advance(TURN_MS - 100);
  assert.equal(h.pub().turn, 0);
  assert.equal(h.pub().chips[0], 0);

  const evs = h.advance(200);
  assert.equal(h.pub().turn, 1);
  assert.equal(h.pub().ap, AP_PER_TURN);
  assert.equal(h.pub().chips[0], 1); // 超时结束仍按站位结算金库
  assert.ok(evs.some((e) => e.type === 'turn-timeout' && e.slot === 0));
  // 没有自动行动：哨兵位置没变、核心没掉血、AP 保留到换手前（换手后重置）
  assert.deepEqual(cellOf(h, 'p0-2'), [2, 2]);
  assert.equal(h.unit('p1-core').hp, CORE_HP);
  assert.equal(h.unit('p0-2').hp, 4);

  // P2 也挂机 → 超时，进入第 2 轮；P1 第 2 回合开始
  const evs2 = h.advance(TURN_MS + 10);
  assert.equal(h.pub().turn, 0);
  assert.equal(h.pub().round, 2);
  assert.equal(h.pub().ap, AP_PER_TURN);
  assert.ok(evs2.some((e) => e.type === 'turn-timeout' && e.slot === 1));
  // P1 此时仍在金库上，但筹码只在结束自己的回合时结算
  assert.equal(h.pub().chips[0], 1);
  h.end(0);
  assert.equal(h.pub().chips[0], 2);
});

test('超时规则的边界：正好达到 28 秒触发；提前 1 tick 不触发', () => {
  const h = makeHarness({ seed: 1 });
  const ticks = Math.round(TURN_MS / DT);
  h.advance((ticks - 1) * DT);
  assert.equal(h.pub().turn, 0);
  assert.equal(h.pub().turnT, Math.round((ticks - 1) * DT));
  h.step(); // 第 ticks 个 tick，累计 ≥ 28s
  assert.equal(h.pub().turn, 1);
  assert.equal(h.pub().chips[0], 0); // 没人在金库
  assert.equal(h.eventsOf('turn-timeout').length, 1);
});

/* ================================================================== *
 * 交付物完整性（客户端 / 样式 / 素材）
 * ================================================================== */

test('客户端与样式就位：只读钩子、移动端紧凑布局、reduced motion、BGM/音效接入、无外链', () => {
  const client = fs.readFileSync(new URL('../public/js/games/neon-gambit.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../public/css/games/neon-gambit.css', import.meta.url), 'utf8');
  const emblem = new URL('../public/art/games/neon-gambit/emblem.svg', import.meta.url);
  assert.ok(fs.existsSync(emblem), '霓虹棋局 emblem.svg 应存在');
  assert.ok(client.length > 20_000, '客户端渲染器应包含完整交互/布局/特效逻辑');
  assert.ok(css.length > 8_000, 'CSS 应包含完整主题与响应式样式');
  assert.match(client, /id: 'neon-gambit'/, '客户端 id 应为 neon-gambit');
  assert.match(client, /window\.__neonGambit/, '应暴露只读诊断钩子 window.__neonGambit');
  assert.match(client, /__neonGambit: true/, '诊断钩子应自描述只读');
  assert.match(client, /startMusic\('gambit'\)/, '应接入 gambit BGM（未就绪时安全降级）');
  assert.match(client, /ng--compact/, '应按舞台宽度切换手机紧凑布局');
  assert.match(client, /prefers-reduced-motion: reduce/, '应尊重 prefers-reduced-motion');
  assert.match(client, /data-card-id=/, '手牌应带稳定选择器');
  assert.match(client, /cleanLegal\(raw\.legal\)/, '合法行动应只来自自己的私有快照');
  assert.match(client, /ng-faction-confirm/, '选边阶段应有确认按钮');
  assert.doesNotMatch(client, /https?:\/\//, '客户端不得依赖外网资源');
  assert.doesNotMatch(css, /https?:\/\//, 'CSS 不得依赖外网资源');
  assert.match(css, /\.ng--compact\b/, '应有手机紧凑布局样式');
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, '应有 reduced-motion 媒体查询');
  assert.match(css, /\.ng-card\b/, '应有票根手牌样式');
  assert.match(css, /\.ng__over\b/, '应有胜负演出样式');
  assert.match(css, /--board-size/, '棋盘尺寸应由布局变量控制');
});
