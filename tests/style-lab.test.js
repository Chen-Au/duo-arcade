// 霓虹衣橱 STYLE LAB — 服务端规则单测
// 用固定步长 tick（不依赖真实计时器）驱动状态机；rng 可复现。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import plugin, {
  ROUND_MS,
  REVEAL_MS,
  TOTAL_ROUNDS,
  FINALE_ROUND,
  MAX_ROUNDS,
  FINALE_MULTIPLIER,
  REROLLS_PER_PLAYER,
  PART_KEYS,
  PART_LABELS,
  LAYER_KEYS,
  LAYER_LABELS,
  LAYERS,
  JUDGES,
  SPIRIT_CARDS,
  HIT_POINTS,
  MAX_ITEM_HITS,
  SYNERGY_BONUS,
  DEFAULT_SELECTION,
  DEFAULT_COLOR,
  THEMES,
  WARDROBE,
  COLORS,
  pickThemes,
  pickSpiritCards,
  scoreOutfit,
  scoreLayer,
  judgeScoreFor,
  judgeCommentFor,
  evaluateSpirit,
  decideWinner,
  decideFinalWinner,
} from '../server/games/style-lab.js';

const DT = 1000 / plugin.tickRate; // 33.333ms @30Hz
const TOL = 1e-6;

function seededRng(seed = 42) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeHarness({ rng = seededRng(7), players, startAt = 1_900_000_000_000 } = {}) {
  const game = plugin.create({
    players:
      players === undefined
        ? [
            { slot: 0, name: '小霓' },
            { slot: 1, name: '阿电' },
          ]
        : players,
    startAt,
    now: () => startAt,
    rng,
  });
  let now = startAt;
  let elapsed = 0;
  let ticks = 0;
  const allEvents = [];
  function drain() {
    const ev = game.events();
    allEvents.push(...ev);
    return ev;
  }
  const initialEvents = drain();

  function step(ms = DT) {
    now += ms;
    elapsed += ms;
    ticks += 1;
    game.tick(ms);
    const events = drain();
    return { snap: game.snapshot(), events, result: game.result(), now, elapsed, ticks };
  }
  function advance(ms) {
    const n = Math.ceil(ms / DT - 1e-9);
    let last = null;
    for (let i = 0; i < n; i += 1) last = step();
    return last;
  }
  function until(pred, maxMs = 120000, label = 'condition') {
    let guard = Math.ceil(maxMs / DT) + 5;
    while (guard > 0) {
      const snap = game.snapshot();
      if (pred(snap, game.result())) return { snap, result: game.result(), now, elapsed, ticks };
      step();
      guard -= 1;
    }
    throw new Error(`until() timed out waiting for ${label}; phase=${game.snapshot().phase}`);
  }
  function waitPhase(name, maxMs = 120000) {
    return until((s) => s.phase === name, maxMs, `phase=${name}`);
  }
  function input(slot, payload) {
    game.input(slot, payload);
    return drain();
  }
  function pick(slot, cat, idx) {
    return input(slot, { type: 'pick', cat, idx });
  }
  function color(slot, idx) {
    return input(slot, { type: 'color', idx });
  }
  function seal(slot) {
    return input(slot, { type: 'seal' });
  }
  function next(slot) {
    return input(slot, { type: 'next' });
  }
  function pickAll(slot, selection) {
    PART_KEYS.forEach((cat, i) => pick(slot, cat, selection[i]));
  }
  function eventsOf(type) {
    return allEvents.filter((e) => e.type === type);
  }
  return {
    game,
    get elapsed() {
      return elapsed;
    },
    get ticks() {
      return ticks;
    },
    get now() {
      return now;
    },
    initialEvents,
    allEvents,
    drain,
    step,
    advance,
    until,
    waitPhase,
    input,
    pick,
    color,
    seal,
    next,
    pickAll,
    eventsOf,
  };
}

// 找一条让首回合主题为指定主题的种子（只用于测试；pickThemes 本身已单测）。
function seedForFirstTheme(themeId) {
  for (let seed = 1; seed < 5000; seed += 1) {
    if (pickThemes(seededRng(seed), 1)[0] === themeId) return seed;
  }
  throw new Error(`no seed found for ${themeId}`);
}

// 某个主题下，按「风格画像」找到每个部位能拿 20 分的第一个单品索引。
const PROFILE_TAGS = {
  P1: ['浪漫', '未来', '优雅'],
  P2: ['赛博', '机能', '街头'],
  P3: ['甜酷', '波普', '派对'],
  P4: ['优雅', '甜酷', '自然'],
  P5: ['复古', '波普', '街头'],
  P6: ['浪漫', '机能', '派对'],
};
function bestSelection(theme, profileName) {
  const tags = PROFILE_TAGS[profileName];
  return PART_KEYS.map((part) => {
    const idx = WARDROBE[part].findIndex((item) => item.tags.filter((t) => tags.includes(t)).length >= 2);
    assert.ok(idx >= 0, `${part} 应有命中 ${profileName} 两个标签的单品`);
    return idx;
  });
}

/* ================================================================== *
 * 1. 插件契约 / 数据表
 * ================================================================== */
test('插件契约：id/title/tickRate 与实例方法齐全，快照可 JSON 序列化', () => {
  assert.equal(plugin.id, 'style-lab');
  assert.equal(plugin.title, '霓虹衣橱');
  assert.equal(plugin.tickRate, 30);
  assert.equal(typeof plugin.create, 'function');

  const h = makeHarness();
  for (const fn of ['input', 'tick', 'snapshot', 'snapshotFor', 'events', 'result']) {
    assert.equal(typeof h.game[fn], 'function', `实例缺少 ${fn}`);
  }
  const pub = h.game.snapshot();
  const p0 = h.game.snapshotFor(0);
  const p1 = h.game.snapshotFor(1);
  assert.deepEqual(JSON.parse(JSON.stringify(pub)), pub);
  assert.deepEqual(JSON.parse(JSON.stringify(p0)), p0);
  assert.deepEqual(JSON.parse(JSON.stringify(p1)), p1);
  assert.ok(JSON.stringify(p1).length < 20000);
  assert.equal(h.game.result(), null);
  // 初始事件里有 round-start（第一次 tick 时发出）
  assert.equal(h.initialEvents[0].type, 'round-start');
  assert.equal(h.initialEvents[0].round, 1);
  assert.equal(h.initialEvents[0].ms, ROUND_MS);
});

test('主题池：至少 4 个主题、3 个不重复抽取、标签偏好各不相同', () => {
  assert.ok(THEMES.length >= 4);
  assert.equal(new Set(THEMES.map((t) => t.id)).size, THEMES.length);
  const allTags = new Set(Object.values(WARDROBE).flatMap((items) => items.flatMap((it) => it.tags)));
  const seenTagSets = new Set();
  for (const theme of THEMES) {
    assert.equal(theme.tags.length, 3, `${theme.id} 应有 3 个主题标签`);
    assert.equal(new Set(theme.tags).size, 3);
    for (const tag of theme.tags) assert.ok(allTags.has(tag), `${theme.id} 标签 ${tag} 不在衣橱词表中`);
    const key = theme.tags.slice().sort().join('|');
    assert.ok(!seenTagSets.has(key), `主题 ${theme.id} 的标签组合与其他主题重复`);
    seenTagSets.add(key);
  }

  // 每个主题在每个部位都有能命中 2 个标签的单品（上限 20 分可达）
  for (const theme of THEMES) {
    for (const part of PART_KEYS) {
      const best = Math.max(
        ...WARDROBE[part].map((item) => Math.min(item.tags.filter((t) => theme.tags.includes(t)).length, MAX_ITEM_HITS)),
      );
      assert.equal(best, 2, `主题 ${theme.id} 在 ${part} 应能拿到 20 分`);
    }
  }

  // 不同主题的最优单品索引并不相同（需要逐主题换搭配）
  const patterns = new Set(
    THEMES.map((theme) => {
      const sel = PART_KEYS.map((part) => {
        const idx = WARDROBE[part].findIndex(
          (item) => item.tags.filter((t) => theme.tags.includes(t)).length >= 2,
        );
        return idx;
      });
      return sel.join(',');
    }),
  );
  assert.ok(patterns.size >= 4, '至少 4 个主题应有不同的最优搭配位置');

  // 抽取：3 个不重复；多种子下能抽到至少 4 个不同主题；同种子可复现
  const seenThemes = new Set();
  for (let seed = 1; seed <= 120; seed += 1) {
    const ids = pickThemes(seededRng(seed), TOTAL_ROUNDS);
    assert.equal(ids.length, 3);
    assert.equal(new Set(ids).size, 3, '三回合主题不能重复');
    for (const id of ids) seenThemes.add(id);
  }
  assert.equal(seenThemes.size, THEMES.length);
  assert.deepEqual(pickThemes(seededRng(99), 3), pickThemes(seededRng(99), 3));
});

test('衣橱与主色：5 部位 × 6 单品，每件 2–3 个标签；至少 5 个主色', () => {
  assert.deepEqual(PART_KEYS, ['hair', 'top', 'bottom', 'shoes', 'accessory']);
  assert.equal(Object.keys(WARDROBE).length, 5);
  assert.ok(COLORS.length >= 5);
  const allTags = new Set(Object.values(WARDROBE).flatMap((items) => items.flatMap((it) => it.tags)));
  const ids = new Set();
  for (const part of PART_KEYS) {
    assert.ok(Array.isArray(WARDROBE[part]));
    assert.ok(WARDROBE[part].length >= 5, `${part} 至少 5 个选项`);
    assert.ok(PART_LABELS[part]);
    for (const item of WARDROBE[part]) {
      assert.ok(!ids.has(item.id), `单品 id 重复: ${item.id}`);
      ids.add(item.id);
      assert.equal(typeof item.name, 'string');
      assert.ok(item.tags.length >= 2 && item.tags.length <= 3, `${item.id} 标签数量应为 2–3`);
      assert.equal(new Set(item.tags).size, item.tags.length);
      for (const tag of item.tags) assert.ok(allTags.has(tag));
    }
  }
  assert.equal(new Set(COLORS.map((c) => c.id)).size, COLORS.length);
  assert.equal(DEFAULT_SELECTION.length, PART_KEYS.length);
  assert.ok(DEFAULT_COLOR >= 0 && DEFAULT_COLOR < COLORS.length);
});

/* ================================================================== *
 * 2. 计分：主题分 / 默契加成 / 回合总分
 * ================================================================== */
test('计分：命中标签数 × 10、每件封顶 20；主色相同各 +20 默契；总分 = 主题分 + 默契', () => {
  // rng=0 → 洗牌结果固定：第 1 回合 arcade-allnight（波普/街头/赛博）
  const h = makeHarness({ rng: () => 0 });
  const snap = h.until((s) => s.phase === 'prep').snap;
  assert.equal(snap.theme.id, 'arcade-allnight');
  assert.deepEqual(snap.theme.tags, ['波普', '街头', '赛博']);

  // P1 全选 P2 画像（每件命中 街头+赛博 = 20 分）；P2 选 P5 画像（每件 20 分）
  const p1Sel = bestSelection(THEMES.find((t) => t.id === 'arcade-allnight'), 'P2');
  const p2Sel = bestSelection(THEMES.find((t) => t.id === 'arcade-allnight'), 'P5');
  assert.deepEqual(p1Sel, [3, 0, 1, 1, 3]);
  assert.deepEqual(p2Sel, [4, 4, 5, 5, 1]);

  h.pickAll(0, p1Sel);
  h.pickAll(1, p2Sel);
  h.color(0, 2);
  h.color(1, 2); // 同主色 → 默契 +20
  h.seal(0);
  const p2Before = h.game.snapshotFor(1);
  assert.equal(p2Before.phase, 'prep'); // 只有一方定妆，还在准备阶段
  h.seal(1);
  const revealSnap = h.game.snapshotFor(0);
  assert.equal(revealSnap.phase, 'reveal');

  const r = revealSnap.reveal;
  assert.equal(r.round, 1);
  assert.equal(r.sameColor, true);
  assert.equal(r.synergyBonus, SYNERGY_BONUS);
  assert.deepEqual(r.combos[0].selections, p1Sel);
  assert.deepEqual(r.combos[1].selections, p2Sel);
  assert.equal(r.combos[0].color, 2);
  assert.equal(r.combos[1].color, 2);

  for (const slot of [0, 1]) {
    const sc = r.scores[slot];
    assert.equal(sc.parts.length, 5);
    assert.deepEqual(
      sc.parts.map((p) => p.points),
      [20, 20, 20, 20, 20],
    );
    assert.deepEqual(sc.parts.map((p) => p.hits), [2, 2, 2, 2, 2]);
    assert.equal(sc.parts[0].matched.length, 2);
    assert.equal(sc.themeScore, 100);
    assert.equal(sc.synergy, 20);
    assert.equal(sc.total, 120);
  }
  assert.deepEqual(r.roundTotal, [120, 120]);
  assert.deepEqual(r.totals, [120, 120]);
  assert.deepEqual(r.themeTotals, [100, 100]);
  assert.deepEqual(r.synergyTotals, [20, 20]);

  // 每回合只有 1 个标签命中时 10 分，0 个命中 0 分，3 个命中仍封顶 20 分
  const theme = THEMES.find((t) => t.id === 'arcade-allnight');
  const zero = scoreOutfit(theme, [0, 1, 0, 2, 0], 0);
  // hair 0: 甜酷+波普+派对 → 命中波普 1 个 → 10
  // top 1: 浪漫+未来+优雅 → 0；bottom 0: 0；shoes 2: 0；accessory 0: 0
  assert.deepEqual(zero.parts.map((p) => p.points), [10, 0, 0, 0, 0]);
  assert.equal(zero.themeScore, 10);
  const capped = scoreOutfit(
    { tags: ['甜酷', '波普', '派对'] },
    [0, 2, 2, 4, 4], // hair0 命中 3 个 → 封顶 2 → 20；其余各 20
    0,
  );
  assert.deepEqual(capped.parts.map((p) => p.hits), [2, 2, 2, 2, 2]);
  assert.equal(capped.parts[0].matched.length, 3);
  assert.equal(capped.parts[0].points, 20);
  assert.equal(capped.themeScore, 100);
});

test('计分：主色不同 → 无默契加成；回合胜负看主题分', () => {
  const h = makeHarness({ rng: () => 0 });
  const arcade = THEMES.find((t) => t.id === 'arcade-allnight');
  const p1Sel = [3, 0, 1, 1, 3]; // 100 分
  const p2Sel = [0, 4, 2, 4, 4]; // 10 + 20 + 10 + 10 + 10 = 60 分
  assert.deepEqual(scoreOutfit(arcade, p2Sel, 0).parts.map((p) => p.points), [10, 20, 10, 10, 10]);
  h.pickAll(0, p1Sel);
  h.pickAll(1, p2Sel);
  h.color(0, 1);
  h.color(1, 4); // 主色不同
  h.seal(0);
  h.seal(1);
  const reveal = h.game.snapshotFor(0).reveal;
  assert.equal(reveal.sameColor, false);
  assert.equal(reveal.synergyBonus, 0);
  assert.equal(reveal.scores[0].themeScore, 100);
  assert.equal(reveal.scores[0].synergy, 0);
  assert.equal(reveal.scores[0].total, 100);
  assert.equal(reveal.scores[1].themeScore, 60);
  assert.equal(reveal.scores[1].total, 60);
  assert.deepEqual(reveal.roundTotal, [100, 60]);
  assert.deepEqual(reveal.totals, [100, 60]);
  assert.deepEqual(reveal.synergyTotals, [0, 0]);

  // 下一回合：两人同主色时双方都 +20
  h.next(0);
  h.next(1);
  const snap2 = h.game.snapshotFor(0);
  assert.equal(snap2.phase, 'prep');
  assert.equal(snap2.round, 2);
  assert.equal(snap2.theme.id, 'starport-picnic');
  const sp = THEMES.find((t) => t.id === 'starport-picnic');
  const defaultSp = scoreOutfit(sp, DEFAULT_SELECTION, DEFAULT_COLOR).themeScore;
  assert.equal(defaultSp, 40);
  h.pickAll(0, bestSelection(sp, 'P1'));
  h.pickAll(1, [0, 0, 0, 0, 0]); // 默认：0 + 0 + 20 + 0 + 20 = 40
  h.color(0, 5);
  h.color(1, 5);
  h.seal(0);
  h.seal(1);
  const r2 = h.game.snapshotFor(1).reveal;
  assert.equal(r2.sameColor, true);
  assert.equal(r2.scores[0].themeScore, 100);
  assert.equal(r2.scores[0].total, 120);
  assert.equal(r2.scores[1].themeScore, 40);
  assert.equal(r2.scores[1].total, 60);
  assert.deepEqual(r2.totals, [220, 120]);
  assert.deepEqual(r2.themeTotals, [200, 100]);
  assert.deepEqual(r2.synergyTotals, [20, 20]);
});

test('胜负判定：总分 → 主题分 → 默契分 → 平局', () => {
  assert.equal(decideWinner([300, 280], [260, 240], [40, 40]), 0);
  assert.equal(decideWinner([280, 300], [240, 260], [40, 40]), 1);
  // 总分相同 → 比主题分（构造数据验证纯函数分支）
  assert.equal(decideWinner([300, 300], [270, 260], [30, 40]), 0);
  assert.equal(decideWinner([300, 300], [250, 260], [50, 40]), 1);
  // 总分、主题分都相同 → 比默契分
  assert.equal(decideWinner([300, 300], [260, 260], [40, 30]), 0);
  assert.equal(decideWinner([300, 300], [260, 260], [20, 40]), 1);
  // 三项全平 → 平局
  assert.equal(decideWinner([300, 300], [260, 260], [40, 40]), null);
  assert.equal(decideWinner([0, 0], [0, 0], [0, 0]), null);
});

test('整场：镜像选择 + 同主色 → 三回合全平、总分相同 → 平局', () => {
  const h = makeHarness({ rng: () => 0 });
  for (let r = 1; r <= 3; r += 1) {
    const th = THEMES.find((t) => t.id === h.game.snapshot().theme.id);
    const profile = r === 1 ? 'P2' : r === 2 ? 'P4' : 'P3';
    const sel = bestSelection(th, profile);
    h.pickAll(0, sel);
    h.pickAll(1, sel);
    h.color(0, r);
    h.color(1, r);
    h.seal(0);
    h.seal(1);
    if (r < 3) {
      h.next(0);
      h.next(1);
    }
  }
  const finalSnap = h.game.snapshotFor(0);
  assert.equal(finalSnap.phase, 'reveal');
  assert.equal(finalSnap.reveal.round, 3);
  assert.equal(finalSnap.reveal.isFinal, true);
  assert.equal(finalSnap.reveal.finalWinner, null);
  h.next(0);
  h.next(1);
  const res = h.game.result();
  assert.ok(res, '三回合揭晓后应给出结果');
  assert.equal(res.winner, null);
  assert.equal(res.reason, 'finished');
  assert.equal(res.stats.summary, '360 : 360');
  assert.deepEqual(res.stats.rows[0], { label: '总得分', p1: '360', p2: '360' });
  assert.deepEqual(res.stats.rows[1], { label: '主题分', p1: '300', p2: '300' });
  assert.deepEqual(res.stats.rows[2], { label: '默契分', p1: '60', p2: '60' });
  assert.deepEqual(res.stats.rows[3], { label: '第 1 回合', p1: '120', p2: '120' });
  assert.deepEqual(res.stats.rows[4], { label: '第 2 回合', p1: '120', p2: '120' });
  assert.deepEqual(res.stats.rows[5], { label: '第 3 回合', p1: '120', p2: '120' });
});

/* ================================================================== *
 * 3. 流程：45 秒准备 / 提前定妆 / 揭晓 / 下一回合 / 最终结果
 * ================================================================== */
test('准备阶段：45 秒内不会自动结算；选完实时进自己快照；时间到自动进入揭晓', () => {
  const h = makeHarness({ rng: () => 0 });
  const first = h.until((s) => s.phase === 'prep');
  assert.equal(first.snap.round, 1);
  assert.equal(first.snap.phaseMs, ROUND_MS);
  // 40 秒：还在准备
  h.advance(40000);
  assert.equal(h.game.snapshot().phase, 'prep');
  assert.equal(h.game.result(), null);
  h.pick(0, 'hair', 3);
  h.color(0, 1);
  const me = h.game.snapshotFor(0).me;
  assert.equal(me.selections[0], 3);
  assert.equal(me.color, 1);
  // 44.9 秒仍未结算
  h.advance(4900);
  assert.equal(h.game.snapshot().phase, 'prep');
  assert.ok(h.elapsed < ROUND_MS, `应在 45s 之前保持 prep（elapsed=${h.elapsed}）`);
  // 到 45 秒：自动揭晓，未定妆玩家的未选部位用默认补齐
  h.advance(200);
  assert.ok(h.elapsed >= ROUND_MS && h.elapsed < ROUND_MS + 120, `45s 左右应进入揭晓（elapsed=${h.elapsed}）`);
  const revealSnap = h.game.snapshotFor(1);
  assert.equal(revealSnap.phase, 'reveal');
  const r = revealSnap.reveal;
  assert.equal(r.timedOut, true);
  assert.equal(r.round, 1);
  assert.deepEqual(r.combos[0].selections, [3, 0, 0, 0, 0]);
  assert.equal(r.combos[0].color, 1);
  assert.deepEqual(r.combos[1].selections, DEFAULT_SELECTION);
  assert.equal(r.combos[1].color, DEFAULT_COLOR);
  // 选了头发 3（P2 画像：赛博+机能+街头）命中 2 个 → 20；其余默认
  const arcade = THEMES.find((t) => t.id === 'arcade-allnight');
  const expectP1 = scoreOutfit(arcade, [3, 0, 0, 0, 0], 1);
  assert.equal(r.scores[0].themeScore, expectP1.themeScore);
  assert.equal(r.scores[1].themeScore, scoreOutfit(arcade, DEFAULT_SELECTION, DEFAULT_COLOR).themeScore);
  assert.equal(r.combos[1].autoFilled, true);
  // 揭晓事件已经发出，且事件里不含具体选择
  const reveals = h.eventsOf('reveal');
  assert.equal(reveals.length, 1);
  assert.equal(reveals[0].timedOut, true);
  assert.equal(reveals[0].isFinal, false);
  assert.equal(JSON.stringify(reveals[0]).includes('selections'), false);
});

test('提前定妆：双方都定妆立即揭晓；单方定妆等待；重复定妆/定妆后再改被忽略', () => {
  const h = makeHarness({ rng: () => 0 });
  h.pickAll(0, [1, 2, 3, 4, 5]);
  h.color(0, 2);
  const events1 = h.seal(0);
  assert.equal(h.game.snapshot().phase, 'prep');
  assert.equal(h.game.snapshot().sealed[0], true);
  assert.equal(h.game.snapshot().sealed[1], false);
  assert.equal(h.game.snapshotFor(0).me.sealed, true);
  assert.equal(h.game.snapshotFor(1).opp.sealed, true);
  assert.equal(events1.filter((e) => e.type === 'seal').length, 1);
  assert.equal(events1[events1.length - 1].allSealed, false);

  // 定妆后改选无效
  h.pick(0, 'hair', 5);
  h.color(0, 0);
  assert.deepEqual(h.game.snapshotFor(0).me.selections, [1, 2, 3, 4, 5]);
  assert.equal(h.game.snapshotFor(0).me.color, 2);
  // 重复定妆无效，不会触发揭晓
  const eventsDup = h.seal(0);
  assert.equal(eventsDup.filter((e) => e.type === 'seal').length, 0);
  assert.equal(h.game.snapshot().phase, 'prep');

  // 对手只要还没定妆，时间仍继续走；0.5 秒后双方都定妆 → 立刻揭晓
  h.advance(500);
  h.pick(1, 'top', 4);
  h.seal(1);
  assert.equal(h.game.snapshot().phase, 'reveal');
  const r = h.game.snapshotFor(0).reveal;
  assert.equal(r.timedOut, false);
  assert.deepEqual(r.combos[1].selections, [0, 4, 0, 0, 0]);
  assert.equal(r.combos[1].color, DEFAULT_COLOR);
  assert.equal(r.combos[1].autoFilled, false);
  assert.equal(r.combos[0].selections[0], 1);
  const sealEvents = h.eventsOf('seal');
  assert.equal(sealEvents.length, 2);
  assert.equal(sealEvents[1].allSealed, true);
  assert.equal(h.eventsOf('reveal').length, 1);
});

test('揭晓：约 7.5 秒后自动进入下一回合；可双方点「下一回合」跳过', () => {
  const h = makeHarness({ rng: () => 0 });
  h.seal(0);
  h.seal(1);
  assert.equal(h.game.snapshot().phase, 'reveal');
  h.advance(7000);
  assert.equal(h.game.snapshot().phase, 'reveal', '7 秒时仍在揭晓');
  h.advance(600);
  const snap = h.game.snapshot();
  assert.equal(snap.phase, 'prep', '约 7.5 秒后应进入下一回合');
  assert.equal(snap.round, 2);
  assert.equal(h.game.snapshotFor(0).reveal, null);
  assert.equal(h.game.snapshotFor(0).history.length, 1);
  assert.equal(h.eventsOf('round-start').length, 2);
  assert.equal(h.eventsOf('round-start')[1].round, 2);

  // 第 2 回合：一方点 next 不跳过；双方都点才直接进入第 3 回合
  const round2Theme = h.game.snapshot().theme.id;
  assert.notEqual(round2Theme, 'arcade-allnight');
  h.pick(0, 'hair', 2);
  h.seal(0);
  h.seal(1);
  assert.equal(h.game.snapshot().phase, 'reveal');
  h.advance(300);
  const ev1 = h.next(0);
  assert.equal(h.game.snapshot().phase, 'reveal');
  assert.equal(h.game.snapshot().ready[0], true);
  assert.equal(h.game.snapshot().ready[1], false);
  assert.equal(ev1.filter((e) => e.type === 'ready').length, 1);
  // 重复 next 忽略
  h.next(0);
  assert.equal(h.eventsOf('ready').length, 1);
  // 对手也点 → 立即进入第 3 回合（不需要等 7.5 秒）
  h.next(1);
  const snap3 = h.game.snapshot();
  assert.equal(snap3.phase, 'prep');
  assert.equal(snap3.round, 3);
  assert.equal(h.game.snapshotFor(0).reveal, null);
  assert.equal(h.game.snapshotFor(1).me.selections[0], 0, '新回合选择应重置为默认显示');
});

test('三回合自动走完（双方不操作）：默认补齐、37.5s/回合、约 157.5s 后出结果', () => {
  const h = makeHarness({ rng: () => 0 });
  h.advance(45000 + 7500);
  assert.equal(h.game.snapshot().round, 2);
  assert.equal(h.game.snapshot().phase, 'prep');
  h.advance(45000 + 7500);
  assert.equal(h.game.snapshot().round, 3);
  assert.equal(h.game.snapshot().phase, 'prep');
  h.advance(45000);
  assert.equal(h.game.snapshot().phase, 'reveal');
  assert.equal(h.game.result(), null, '第 3 回合揭晓期间还不能出最终结果');
  // 第 3 回合揭晓剩 ~7.5 秒
  h.advance(7400);
  assert.equal(h.game.result(), null);
  assert.equal(h.game.snapshot().phase, 'reveal');
  const hit = h.until((s, r) => r != null, 2000, '最终结果');
  const res = hit.result;
  assert.ok(res, '第 3 回合揭晓结束应出最终结果');
  assert.ok(hit.elapsed >= 157450 && hit.elapsed <= 157550, `总时长应约 157.5s（elapsed=${hit.elapsed}）`);
  assert.equal(h.game.snapshot().phase, 'over');
  assert.equal(res.reason, 'finished');
  assert.equal(res.winner, null);
  // rng=0 → 主题顺序 arcade-allnight / starport-picnic / sugar-parade；双方默认同主色
  assert.equal(res.stats.summary, '180 : 180');
  assert.deepEqual(res.stats.rows, [
    { label: '总得分', p1: '180', p2: '180' },
    { label: '主题分', p1: '120', p2: '120' },
    { label: '默契分', p1: '60', p2: '60' },
    { label: '第 1 回合', p1: '50', p2: '50' },
    { label: '第 2 回合', p1: '60', p2: '60' },
    { label: '第 3 回合', p1: '70', p2: '70' },
  ]);
  assert.equal(h.eventsOf('reveal').length, 3);
  assert.equal(h.eventsOf('match-over').length, 1);
  assert.equal(h.eventsOf('match-over')[0].winner, null);
  // 结束后不再推进、不再产生事件、结果稳定
  h.advance(1000);
  assert.equal(h.game.result(), res);
  assert.equal(h.game.snapshot().phase, 'over');
  assert.equal(h.game.events().length, 0);
});

test('完整对局：主题分更高者获胜；结果格式与回合/主题/默契分一致', () => {
  const h = makeHarness({ rng: () => 0 });
  const picksByRound = [
    { p1: bestSelection(THEMES.find((t) => t.id === 'arcade-allnight'), 'P2'), p2: [0, 4, 2, 4, 4] }, // 主题 100 vs 60
    { p1: [0, 0, 0, 0, 0], p2: bestSelection(THEMES.find((t) => t.id === 'starport-picnic'), 'P1') }, // 主题 40 vs 100
    { p1: bestSelection(THEMES.find((t) => t.id === 'sugar-parade'), 'P3'), p2: [0, 0, 0, 0, 0] }, // 主题 100 vs 50
  ];
  const colorsByRound = [
    { p1: 0, p2: 1 }, // 不同色
    { p1: 2, p2: 2 }, // 同色 +20
    { p1: 3, p2: 4 }, // 不同色
  ];
  for (let r = 0; r < 3; r += 1) {
    h.pickAll(0, picksByRound[r].p1);
    h.pickAll(1, picksByRound[r].p2);
    h.color(0, colorsByRound[r].p1);
    h.color(1, colorsByRound[r].p2);
    h.seal(0);
    h.seal(1);
    if (r < 2) {
      h.next(0);
      h.next(1);
    }
  }
  // 第 3 回合揭晓中的 finalWinner 与最终结果一致
  const finalReveal = h.game.snapshotFor(1).reveal;
  assert.equal(finalReveal.isFinal, true);
  assert.equal(finalReveal.finalWinner, 0);
  assert.deepEqual(finalReveal.roundTotal, [100, 50]);
  // 回合总分：100+60+100=260 vs 60+120+50=230；主题分：100+40+100=240 vs 60+100+50=210
  assert.deepEqual(finalReveal.totals, [260, 230]);
  assert.equal(h.game.result(), null);
  h.next(0);
  assert.equal(h.game.result(), null, '只有一方点「看结果」时不能结束');
  h.next(1);
  const res = h.game.result();
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'finished');
  assert.equal(res.stats.summary, '260 : 230');
  assert.deepEqual(res.stats.rows, [
    { label: '总得分', p1: '260', p2: '230' },
    { label: '主题分', p1: '240', p2: '210' },
    { label: '默契分', p1: '20', p2: '20' },
    { label: '第 1 回合', p1: '100', p2: '60' },
    { label: '第 2 回合', p1: '60', p2: '120' },
    { label: '第 3 回合', p1: '100', p2: '50' },
  ]);
  // 结束后所有输入被忽略
  h.pick(0, 'hair', 2);
  h.seal(0);
  h.next(0);
  assert.equal(h.game.result(), res);
  assert.equal(h.game.snapshot().phase, 'over');
});

/* ================================================================== *
 * 4. 私密快照
 * ================================================================== */
test('私密快照：准备阶段拿不到对手的选择/主色；公共 snapshot 任何阶段都不含选择与分数', () => {
  const h = makeHarness({ rng: () => 0 });
  // P2 选了很显眼的搭配：发型 5、配饰 4、主色 5
  h.pick(0, 'hair', 1);
  h.color(0, 2);
  h.pick(1, 'hair', 5);
  h.pick(1, 'top', 2);
  h.color(1, 5);

  const for0 = h.game.snapshotFor(0);
  const for1 = h.game.snapshotFor(1);
  // 自己的选择完整可见
  assert.deepEqual(for0.me.selections, [1, 0, 0, 0, 0]);
  assert.equal(for0.me.color, 2);
  assert.deepEqual(for1.me.selections, [5, 2, 0, 0, 0]);
  assert.equal(for1.me.color, 5);
  // 对手只有进度字段
  assert.deepEqual(Object.keys(for0.opp).sort(), ['name', 'ready', 'sealed', 'slot']);
  assert.deepEqual(Object.keys(for1.opp).sort(), ['name', 'ready', 'sealed', 'slot']);
  assert.equal(for0.opp.selections, undefined);
  assert.equal(for0.opp.color, undefined);
  assert.equal(for1.opp.selections, undefined);
  assert.equal(for1.opp.color, undefined);
  assert.equal(for0.reveal, null);
  assert.equal(for1.reveal, null);
  // 快照原始 JSON 里不能出现对手的当前搭配 / 主色索引 / 分数误差
  const raw0 = JSON.stringify(for0);
  assert.equal(raw0.includes('"selections":[5'), false);
  assert.equal(raw0.includes('"combos"'), false);
  assert.equal(raw0.includes('"scores"'), false);
  const raw1 = JSON.stringify(for1);
  assert.equal(raw1.includes('"selections":[1,0'), false);

  // 对手定妆后，仍只能看到「已定妆」状态，看不到其选择
  h.seal(1);
  const afterSeal0 = h.game.snapshotFor(0);
  assert.equal(afterSeal0.opp.sealed, true);
  assert.equal(afterSeal0.opp.selections, undefined);
  assert.equal(afterSeal0.opp.color, undefined);
  assert.equal(afterSeal0.reveal, null);
  assert.equal(JSON.stringify(afterSeal0).includes('"selections":[5'), false);

  // 公共 snapshot：准备阶段不能有任何选择/分数/历史
  const pubPrep = h.game.snapshot();
  const pubPrepRaw = JSON.stringify(pubPrep);
  for (const key of ['selections', 'color', 'me', 'opp', 'reveal', 'scores', 'totals', 'history', 'themeTotals', 'synergyTotals', 'winner']) {
    assert.equal(key in pubPrep, false, `公共 snapshot 不应包含 ${key}`);
  }
  assert.equal(pubPrepRaw.includes('"selections"'), false);

  // 双方定妆后进入揭晓：两边都能看到两套完整造型与得分
  h.seal(0);
  const rev0 = h.game.snapshotFor(0);
  const rev1 = h.game.snapshotFor(1);
  assert.equal(rev0.phase, 'reveal');
  assert.equal(rev1.phase, 'reveal');
  assert.deepEqual(rev0.reveal.combos[1].selections, [5, 2, 0, 0, 0]);
  assert.deepEqual(rev1.reveal.combos[0].selections, [1, 0, 0, 0, 0]);
  assert.equal(rev0.reveal.combos[1].color, 5);
  assert.equal(rev1.reveal.combos[0].color, 2);
  assert.deepEqual(rev0.reveal.scores.map((s) => s.total), rev1.reveal.scores.map((s) => s.total));
  // 揭晓阶段公共 snapshot 依旧只有公开信息（不重复广播造型/分数）
  const pubReveal = h.game.snapshot();
  for (const key of ['selections', 'color', 'reveal', 'scores', 'combos', 'totals', 'winner']) {
    assert.equal(key in pubReveal, false, `揭晓阶段公共 snapshot 不应包含 ${key}`);
  }
  assert.equal(pubReveal.phase, 'reveal');
  assert.equal(pubReveal.round, 1);
});

test('公共 snapshot 与私密快照字段稳定；over 后私密快照含最终造型/得分/winner', () => {
  const h = makeHarness({ rng: () => 0 });
  for (let r = 0; r < 3; r += 1) {
    h.seal(0);
    h.seal(1);
    if (r < 2) {
      h.next(0);
      h.next(1);
    }
  }
  h.next(0);
  h.next(1);
  assert.equal(h.game.snapshot().phase, 'over');
  const pub = h.game.snapshot();
  assert.equal(pub.phase, 'over');
  assert.equal('reveal' in pub, false);
  assert.equal('winner' in pub, false);
  const p0 = h.game.snapshotFor(0);
  const p1 = h.game.snapshotFor(1);
  assert.equal(p0.phase, 'over');
  assert.equal(p1.phase, 'over');
  assert.equal(p0.winner, null);
  assert.equal(p0.reveal.round, 3);
  assert.equal(p0.reveal.isFinal, true);
  assert.equal(p0.reveal.combos.length, 2);
  assert.equal(p0.reveal.scores.length, 2);
  assert.equal(p0.history.length, 3);
  assert.equal(p1.history.length, 3);
  assert.deepEqual(p0.reveal.totals, [180, 180]);
});

/* ================================================================== *
 * 5. 坏输入 / 重复输入 / 越权输入
 * ================================================================== */
test('坏输入全部忽略：非法部位/单品/主色/类型/槽位/非对象 payload，不崩不改变状态', () => {
  const h = makeHarness({ rng: () => 0 });
  const before = h.game.snapshotFor(0);

  // 非法槽位
  h.game.input(2, { type: 'pick', cat: 'hair', idx: 3 });
  h.game.input(-1, { type: 'seal' });
  h.game.input('0', { type: 'seal' });
  h.game.input(null, { type: 'seal' });
  h.game.input(undefined, { type: 'seal' });
  // 非对象 payload
  for (const payload of [null, undefined, 'seal', 42, true, [], [{ type: 'seal' }], () => {}]) {
    h.input(0, payload);
  }
  // 非法 type
  for (const type of [undefined, null, 1, {}, [], 'SEAL', 'seal!', 'next', 'select', 'ready', '__proto__']) {
    h.input(0, { type });
  }
  // 非法 cat
  for (const cat of [undefined, null, 'hat', 'Hair', ' hair', 'hair ', '', 0, 1, {}, []]) {
    h.input(0, { type: 'pick', cat, idx: 2 });
  }
  // 非法 idx（部位）
  for (const idx of [undefined, null, -1, 6, 99, 1.5, '2', '0', NaN, Infinity, {}, [], true]) {
    h.input(0, { type: 'pick', cat: 'hair', idx });
  }
  // 非法颜色（数量和范围）；注意 5 是合法索引（6 个主色），6 起才越界
  for (const type of ['color', 'colour', 'pick']) {
    for (const idx of [undefined, null, -1, 6, 99, 1.5, '2', '0', NaN, Infinity, {}, []]) {
      h.input(0, { type, cat: 'hair', idx });
    }
  }
  // 额外字段 payload 不能污染状态
  h.input(0, { type: 'pick', cat: 'hair', idx: 2, slot: 1, sealed: true, picks: [5, 5, 5, 5, 5], color: 4 });
  let snap = h.game.snapshotFor(0);
  // 合法的那个 pick 生效，但其他字段被忽略（不能改槽位/定妆/主色/其他部位）
  assert.equal(snap.me.selections[0], 2);
  for (let i = 1; i < 5; i += 1) assert.equal(snap.me.selections[i], 0);
  assert.equal(snap.me.color, 0);
  assert.equal(snap.me.sealed, false);
  assert.equal(h.game.snapshot().sealed[1], false);
  assert.equal(h.game.snapshot().phase, 'prep');

  // 把状态改回未选后继续测试纯坏输入：快照除 round-start 外无变化
  const snapA = JSON.stringify(h.game.snapshotFor(1));
  const badPayloads = [
    null,
    'x',
    [],
    {},
    { type: 'pick' },
    { type: 'pick', cat: 'hair', idx: 5.1 },
    { type: 'pick', cat: 'shoes', idx: -1 },
    { type: 'color', idx: 9 },
    { type: 'next' },
    { type: 'drop' },
  ];
  for (const p of badPayloads) h.game.input(1, p);
  assert.equal(JSON.stringify(h.game.snapshotFor(1)), snapA);
  assert.equal(h.game.snapshot().phase, 'prep');
  assert.equal(h.game.result(), null);
  // 坏输入后游戏仍可正常进行
  h.seal(0);
  h.seal(1);
  assert.equal(h.game.snapshot().phase, 'reveal');
  assert.ok(h.game.snapshotFor(0).reveal);
  assert.ok(before);
  snap = h.game.snapshotFor(1);
  assert.equal(snap.phase, 'reveal');
});

test('阶段输入隔离：准备阶段 next 无效；揭晓阶段 pick/color/seal 无效；重复 next 无效', () => {
  const h = makeHarness({ rng: () => 0 });
  // 准备阶段 next 无效
  h.next(0);
  h.next(1);
  assert.equal(h.game.snapshot().phase, 'prep');
  assert.deepEqual(h.game.snapshot().ready, [false, false]);

  h.pick(0, 'hair', 3);
  h.seal(0);
  h.seal(1);
  assert.equal(h.game.snapshot().phase, 'reveal');
  const beforeReveal = JSON.stringify(h.game.snapshotFor(0));
  // 揭晓阶段尝试改选择、改主色、再次定妆、坏 next
  h.pick(0, 'hair', 5);
  h.color(0, 4);
  h.seal(0);
  h.input(0, { type: 'next', slot: 1, ready: [true, true] });
  assert.equal(h.game.snapshot().phase, 'reveal');
  assert.equal(h.game.snapshot().ready[0], true);
  assert.equal(h.game.snapshot().ready[1], false);
  // 自己的 me 仍是已结算的造型
  const after = h.game.snapshotFor(0);
  assert.equal(after.me.selections[0], 3);
  assert.equal(after.reveal.combos[0].selections[0], 3);
  assert.equal(JSON.stringify(after.reveal), JSON.stringify(JSON.parse(beforeReveal).reveal));
  // 重复 next 不会让对局提前进入下一回合（对手还没点）
  h.next(0);
  assert.equal(h.game.snapshot().phase, 'reveal');
  assert.equal(h.game.snapshot().ready[0], true);
  h.next(1);
  assert.equal(h.game.snapshot().phase, 'prep');
  assert.equal(h.game.snapshot().round, 2);
});

/* ================================================================== *
 * 6. 结果格式
 * ================================================================== */
test('结果格式：{winner, reason, stats:{summary, rows}}，固定标签与回合行，可解释', () => {
  const h = makeHarness({ rng: seededRng(123) });
  // 自动打完三回合
  h.advance(160000);
  const res = h.game.result();
  assert.ok(res);
  assert.equal(res.reason, 'finished');
  assert.ok(res.winner === 0 || res.winner === 1 || res.winner === null);
  assert.equal(typeof res.stats.summary, 'string');
  assert.match(res.stats.summary, /^\d+ : \d+$/);
  assert.ok(Array.isArray(res.stats.rows));
  assert.deepEqual(
    res.stats.rows.map((r) => r.label),
    ['总得分', '主题分', '默契分', '第 1 回合', '第 2 回合', '第 3 回合'],
  );
  for (const row of res.stats.rows) {
    assert.equal(typeof row.p1, 'string');
    assert.equal(typeof row.p2, 'string');
    assert.match(row.p1, /^\d+$/);
    assert.match(row.p2, /^\d+$/);
  }
  const [total, theme, synergy, r1, r2, r3] = res.stats.rows;
  assert.equal(res.stats.summary, `${total.p1} : ${total.p2}`);
  assert.equal(Number(theme.p1) + Number(synergy.p1), Number(total.p1));
  assert.equal(Number(theme.p2) + Number(synergy.p2), Number(total.p2));
  assert.equal(Number(r1.p1) + Number(r2.p1) + Number(r3.p1), Number(total.p1));
  assert.equal(Number(r1.p2) + Number(r2.p2) + Number(r3.p2), Number(total.p2));
  // 每回合总分 = 主题分 + 默契分（单回合 0 / 20）；主题分 ≤ 100
  for (const row of [r1, r2, r3]) {
    assert.ok(Number(row.p1) <= 120 && Number(row.p2) <= 120);
  }
  // 附加结构字段与 rows/summary 一致
  assert.deepEqual(res.stats.totals, [Number(total.p1), Number(total.p2)]);
  assert.deepEqual(res.stats.themeTotals, [Number(theme.p1), Number(theme.p2)]);
  assert.deepEqual(res.stats.synergyTotals, [Number(synergy.p1), Number(synergy.p2)]);
  assert.equal(res.stats.rounds.length, 3);
  // 结果 JSON 可序列化、无多余隐私（不含任何单品选择）
  assert.equal(JSON.stringify(res).includes('selections'), false);
  assert.equal(JSON.stringify(res).includes('combos'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(res)), res);
});

test('玩家名安全处理：异常名字不崩、不污染快照', () => {
  const h = makeHarness({
    rng: () => 0,
    players: [
      { slot: 0, name: '   ' },
      { slot: 1, name: '阿电'.repeat(30) },
    ],
  });
  const s = h.game.snapshotFor(0);
  assert.ok(s.me.name.length > 0 && s.me.name.length <= 16);
  assert.ok(s.opp.name.length > 0 && s.opp.name.length <= 16);
  const h2 = makeHarness({ rng: () => 0, players: null });
  assert.equal(h2.game.snapshotFor(0).me.name, '玩家一号');
  assert.equal(h2.game.snapshotFor(1).me.name, '玩家二号');
  // 非数字 tick 不崩、不推进
  const t0 = h2.game.snapshot().phaseT;
  h2.game.tick(NaN);
  h2.game.tick(-100);
  h2.game.tick('abc');
  assert.equal(h2.game.snapshot().phaseT, t0);
});

test('一方提前定妆 + 时间到：已定妆者保留选择，未定妆者未选部位用默认补齐', () => {
  const h = makeHarness({ rng: () => 0 });
  h.pick(0, 'hair', 3);
  h.seal(0); // 定妆：其余部位补默认
  h.pick(1, 'top', 4); // 未定妆，只选了一件
  h.advance(ROUND_MS + 40);
  const snap = h.game.snapshotFor(0);
  assert.equal(snap.phase, 'reveal');
  const r = snap.reveal;
  assert.equal(r.timedOut, true);
  assert.deepEqual(r.combos[0].selections, [3, 0, 0, 0, 0]);
  assert.equal(r.combos[0].autoFilled, false);
  assert.deepEqual(r.combos[1].selections, [0, 4, 0, 0, 0]);
  assert.equal(r.combos[1].autoFilled, true);
  assert.equal(r.combos[1].color, DEFAULT_COLOR);
});

test('素材对齐：客户端衣橱名称/标签、主色、主题场景与服务端一致；封面文件已就位', () => {
  const root = new URL('../', import.meta.url);
  const client = fs.readFileSync(new URL('public/js/games/style-lab.js', root), 'utf8');
  const css = fs.readFileSync(new URL('public/css/games/style-lab.css', root), 'utf8');
  const cover = fs.readFileSync(new URL('public/art/covers/style-lab.svg', root), 'utf8');

  // 客户端 CATALOG 的每个单品：id / 名称 / 标签与服务端一一对应
  for (const part of PART_KEYS) {
    for (const item of WARDROBE[part]) {
      assert.ok(client.includes(`id: '${item.id}'`), `客户端缺少单品 id: ${item.id}`);
      assert.ok(client.includes(`name: '${item.name}'`), `客户端缺少单品名称: ${item.name}`);
      assert.ok(
        client.includes(`tags: ['${item.tags.join("', '")}']`),
        `客户端标签与服务端不一致: ${item.id} → [${item.tags.join(', ')}]`,
      );
    }
  }
  // 主色板与服务端一致
  for (const c of COLORS) {
    assert.ok(client.includes(`id: '${c.id}'`) && client.includes(`main: '${c.main}'`), `客户端主色不一致: ${c.id}`);
  }
  // 每个主题在客户端都有对应场景（backdropSvg 分支）与至少一个可命中的主题标签词
  for (const theme of THEMES) {
    assert.ok(client.includes(`'${theme.id}'`), `客户端缺少主题场景: ${theme.id}`);
  }
  assert.ok(css.length > 5000, 'style-lab.css 应当包含完整样式');
  assert.match(css, /@media \(max-width: 760px\)/, '应有手机竖屏适配');

  // 封面：1280×800 原创矢量、无外链图片
  assert.match(cover, /viewBox="0 0 1280 800"/);
  assert.match(cover, /width="1280"/);
  assert.match(cover, /height="800"/);
  assert.equal(/<image\b/i.test(cover), false, '封面不应嵌入位图');
  assert.equal(/href="https?:/i.test(cover), false, '封面不应有外链');
  assert.equal(/url\(https?:/i.test(cover), false, '封面不应有外链资源');
  assert.ok(cover.includes('霓虹衣橱') && cover.includes('STYLE LAB'), '封面应包含游戏名');
  assert.ok(cover.includes('P1') && cover.includes('P2'), '封面应包含两位玩家/模特标识');
});

test('元数据约定一致：game-meta 中 style-lab 的规则与实现相符', () => {
  const root = new URL('../', import.meta.url);
  const meta = fs.readFileSync(new URL('public/js/game-meta.js', root), 'utf8');
  const start = meta.indexOf("id: 'style-lab'");
  assert.ok(start > 0, 'game-meta 应包含 style-lab');
  const block = meta.slice(start, start + 2600);
  assert.match(block, /cover: '\/art\/covers\/style-lab\.svg'/);
  assert.match(block, /music: 'ink'/);
  assert.match(block, /3 回合/);
  assert.match(block, /45 秒/);
  assert.match(block, /默契加成/);
  assert.match(block, /主题分/);
  // 与本实现的常量 / 主题池规模对齐
  assert.equal(TOTAL_ROUNDS, 3);
  assert.equal(ROUND_MS, 45000);
  assert.equal(SYNERGY_BONUS, 20);
  assert.ok(THEMES.length >= 4);
});

/* ================================================================== *
 * Season 2 新增测试：评审团 / 灵感卡 / 外套层 / 终场大秀 / 隐私 / 旧路径兼容
 * ================================================================== */

/** 打完前三个常规回合，停在第三回合揭晓（默认选择 + 同主色）。 */
function autoThreeRounds(h) {
  for (let r = 1; r <= TOTAL_ROUNDS; r += 1) {
    h.pickAll(0, DEFAULT_SELECTION);
    h.pickAll(1, DEFAULT_SELECTION);
    h.color(0, 0);
    h.color(1, 0);
    h.seal(0);
    h.seal(1);
    if (r < TOTAL_ROUNDS) {
      h.next(0);
      h.next(1);
    }
  }
}

test('S2 评审团：3 位评委、权重/标签/主色偏好各不相同，评分与评语随造型变化', () => {
  assert.equal(JUDGES.length, 3);
  assert.equal(new Set(JUDGES.map((j) => j.id)).size, 3);
  // 权重、偏好标签、偏好主色各不相同
  assert.equal(new Set(JUDGES.map((j) => j.weight)).size, 3, '3 位评委权重应不同');
  assert.equal(new Set(JUDGES.map((j) => j.tags.slice().sort().join('|'))).size, 3, '标签偏好应不同');
  assert.equal(new Set(JUDGES.map((j) => j.colors.join('|'))).size, 3, '主色偏好应不同');
  const allTags = new Set(Object.values(WARDROBE).flatMap((items) => items.flatMap((it) => it.tags)));
  for (const j of JUDGES) {
    assert.equal(j.tags.length, 3);
    assert.ok(j.weight > 0 && j.weight <= 2);
    for (const t of j.tags) assert.ok(allTags.has(t), `评委 ${j.id} 偏好标签 ${t} 应在衣橱词表内`);
    for (const c of j.colors) assert.ok(COLORS.some((x) => x.id === c), `评委 ${j.id} 偏好主色 ${c} 应存在`);
    for (const band of ['high', 'mid', 'low']) {
      assert.ok(Array.isArray(j.comments[band]) && j.comments[band].length >= 2, `评委 ${j.id} 的 ${band} 评语池应 ≥2 条`);
      for (const line of j.comments[band]) assert.ok(typeof line === 'string' && line.length >= 6);
    }
  }
  // 同一套造型：三位评委给分不完全相同（权重/偏好不同）
  const moon = THEMES.find((t) => t.id === 'moon-date');
  const moonBest = bestSelection(moon, 'P1');
  const scoresMoon = JUDGES.map((j) => judgeScoreFor(j, moon, moonBest, 0, 4));
  assert.ok(new Set(scoresMoon.map((s) => s.score)).size >= 2, '同一套造型在 3 位评委处应有不同得分');
  assert.ok(scoresMoon.every((s) => Number.isInteger(s.score) && s.score >= 0 && s.score <= 60));
  // 诺瓦（戏剧派：赛博/派对/甜酷，偏好莓果粉/柠檬黄）更爱街机通宵的 P2 系造型
  const nova = JUDGES.find((j) => j.id === 'nova');
  const arcade = THEMES.find((t) => t.id === 'arcade-allnight');
  const novaHi = judgeScoreFor(nova, arcade, bestSelection(arcade, 'P2'), 1, 0);
  const novaLo = judgeScoreFor(nova, arcade, bestSelection(moon, 'P1'), 0, 4);
  assert.ok(novaHi.score > novaLo.score, `诺瓦应更偏爱赛博/街头/派对：${novaHi.score} > ${novaLo.score}`);
  assert.equal(novaHi.colorMatch, true);
  assert.equal(novaLo.colorMatch, false);
  // 评语：非空、带造型细节、随分档/对象变化、对同一输入确定
  const cHi = judgeCommentFor(nova, novaHi, { round: 1, slot: 0, key: 'hi' });
  const cHi2 = judgeCommentFor(nova, novaHi, { round: 1, slot: 0, key: 'hi' });
  const cLo = judgeCommentFor(nova, novaLo, { round: 1, slot: 1, key: 'lo' });
  assert.equal(cHi, cHi2, '同一输入评语应确定');
  assert.ok(cHi.length > 8 && cLo.length > 8);
  assert.notEqual(cHi, cLo);
  assert.ok(cHi.includes('（') && cHi.includes('）'), '高分评语应附带针对造型的细节');
  assert.ok(cHi.includes('色卡') || cHi.includes('偏好') || cHi.includes('胃口') || cHi.includes('外套'));
  // 三位评委对同一套造型的评语互不相同（人设不同）
  const comments = JUDGES.map((j) => judgeCommentFor(j, judgeScoreFor(j, arcade, bestSelection(arcade, 'P2'), 1, 1), { round: 1, slot: 0, key: 'same' }));
  assert.equal(new Set(comments).size, 3);
});

test('S2 灵感卡：常规 ≥ 10 / 终场 ≥ 3；tag/avoid/layer/pair/sameTag/combo 判定正确', () => {
  const regular = SPIRIT_CARDS.filter((c) => !c.finale);
  const finals = SPIRIT_CARDS.filter((c) => c.finale);
  assert.ok(regular.length >= 10, `常规灵感卡应 ≥10（实际 ${regular.length}）`);
  assert.ok(finals.length >= 3, `终场命题应 ≥3（实际 ${finals.length}）`);
  assert.equal(new Set(SPIRIT_CARDS.map((c) => c.id)).size, SPIRIT_CARDS.length, '灵感卡 id 不能重复');
  for (const c of SPIRIT_CARDS) {
    assert.equal(typeof c.name, 'string');
    assert.equal(typeof c.desc, 'string');
    assert.ok(c.desc.length >= 8);
    assert.ok(Number.isInteger(c.reward) && c.reward >= 8);
    if (c.finale) assert.ok(c.reward >= 18, '终场命题奖励应更高');
    assert.equal(evaluateSpirit(c, DEFAULT_SELECTION, -1, 0, THEMES[0]).id, c.id);
  }
  // 每张卡都有至少一个「满足」与一个「不满足」的构造，保证不是空命题
  const pop = SPIRIT_CARDS.find((c) => c.id === 'pop-party');
  assert.equal(pop.kind, 'tag');
  const popEv = evaluateSpirit(pop, [0, 4, 2, 4, 4], -1, 0, 'arcade-allnight');
  assert.equal(popEv.satisfied, true);
  assert.equal(popEv.points, pop.reward);
  assert.equal(evaluateSpirit(pop, [1, 0, 0, 0, 0], -1, 0, 'arcade-allnight').satisfied, false);
  assert.equal(evaluateSpirit(pop, [0, 1, 1, 1, 0], -1, 0, 'moon-date').points, 0);

  // avoid：全身不出现某标签（含外套）
  const noCyber = SPIRIT_CARDS.find((c) => c.id === 'no-cyber');
  assert.equal(evaluateSpirit(noCyber, [0, 1, 2, 4, 4], -1, 0, 'moon-date').satisfied, true);
  assert.equal(evaluateSpirit(noCyber, [0, 1, 2, 4, 4], 5, 0, 'moon-date').satisfied, false, '赛博战术马甲应破坏「不出现赛博」');
  assert.equal(evaluateSpirit(noCyber, [3, 1, 2, 4, 4], -1, 0, 'moon-date').satisfied, false, '星轨高马尾带赛博标签');

  // layer：外套带指定标签 / 任意外套
  const outerRetro = SPIRIT_CARDS.find((c) => c.id === 'outer-retro');
  const outerAny = SPIRIT_CARDS.find((c) => c.id === 'outer-layer');
  assert.equal(outerRetro.kind, 'layer');
  assert.equal(evaluateSpirit(outerRetro, DEFAULT_SELECTION, 4, 0, 'moon-date').satisfied, true, '复古牛仔外套应满足');
  assert.equal(evaluateSpirit(outerRetro, DEFAULT_SELECTION, 0, 0, 'moon-date').satisfied, false);
  assert.equal(evaluateSpirit(outerRetro, DEFAULT_SELECTION, -1, 0, 'moon-date').satisfied, false, '不穿外套不满足');
  assert.equal(evaluateSpirit(outerAny, DEFAULT_SELECTION, 5, 0, 'moon-date').satisfied, true);
  assert.equal(evaluateSpirit(outerAny, DEFAULT_SELECTION, -1, 0, 'moon-date').satisfied, false);

  // pair：两种标签各至少 1 件
  const twin = SPIRIT_CARDS.find((c) => c.id === 'twin-style');
  assert.equal(evaluateSpirit(twin, [0, 2, 2, 4, 4], -1, 0, 'sugar-parade').satisfied, true);
  assert.equal(evaluateSpirit(twin, [2, 1, 3, 2, 0], -1, 0, 'sugar-parade').satisfied, false, '有甜酷但没有任何派对标签');

  // sameTag：至少 3 件共享同一标签（含外套）
  const same3 = SPIRIT_CARDS.find((c) => c.id === 'same-three');
  const mixed = [1, 0, 0, 4, 1]; // 每标签最多 2 件
  assert.equal(evaluateSpirit(same3, mixed, -1, 0, 'moon-date').satisfied, false);
  assert.equal(evaluateSpirit(same3, [0, 0, 0, 0, 0], -1, 0, 'moon-date').satisfied, true);
  assert.equal(evaluateSpirit(same3, mixed, 4, 0, 'moon-date').satisfied, true, '复古牛仔外套补上第 3 件复古/街头');

  // combo（终场联合命题）：多层条件同时满足才得分
  const combo = SPIRIT_CARDS.find((c) => c.id === 'finale-layer-three');
  assert.equal(combo.kind, 'combo');
  assert.ok(Array.isArray(combo.conds) && combo.conds.length === 2);
  const cSel = [0, 0, 0, 4, 1]; // 甜酷/波普 ≥3；加外套 4 复古：还需同标签 ≥3（波普/街头 3）
  const cEv = evaluateSpirit(combo, cSel, 4, 0, 'neon-rain');
  assert.equal(cEv.satisfied, true);
  assert.equal(cEv.points, combo.reward);
  assert.equal(cEv.conds.length, 2);
  assert.ok(cEv.conds.every((c) => c.ok === true));
  assert.equal(evaluateSpirit(combo, cSel, -1, 0, 'neon-rain').satisfied, false, '缺外套');
  assert.equal(evaluateSpirit(combo, [1, 0, 2, 2, 4], 4, 0, 'neon-rain').satisfied, false, '有外套但最多只有 2 件共享同一标签');
  assert.equal(evaluateSpirit(combo, mixed, 4, 0, 'neon-rain').conds[0].ok, true, '混合造型 + 复古外套满足外套条件');
  assert.equal(evaluateSpirit(combo, [1, 0, 2, 2, 4], 4, 0, 'neon-rain').conds[0].ok, true);
  assert.equal(evaluateSpirit(combo, [1, 0, 2, 2, 4], 4, 0, 'neon-rain').conds[1].ok, false);
  assert.equal(evaluateSpirit(combo, cSel, 4, 0, 'neon-rain').points, combo.reward);
  // 每局牌堆：常规回合各 2 张备选、终场 2 张；抽到的是真实卡且一局内不重复
  const deck = pickSpiritCards(seededRng(5));
  for (let r = 1; r <= TOTAL_ROUNDS; r += 1) {
    assert.equal(deck[r].length, 2);
    assert.ok(!deck[r][0].finale, '常规回合不应抽到终场命题');
    assert.ok(!deck[r][1].finale, '常规回合不应抽到终场命题');
    assert.notEqual(deck[r][0].id, deck[r][1].id);
  }
  assert.equal(deck[FINALE_ROUND].length, 2);
  assert.deepEqual(deck[FINALE_ROUND].map((c) => c.finale), [true, true]);
  const allIds = [...deck[1], ...deck[2], ...deck[3], ...deck[FINALE_ROUND]].map((c) => c.id);
  assert.equal(new Set(allIds).size, allIds.length, '一局牌堆内不应重复同一张卡');
  assert.deepEqual(pickSpiritCards(seededRng(5)), deck, '同种子牌堆可复现');
});

test('S2 外套层 / 扩品 / 扩主题：8 件每部位、外套 6 件、10 主题；外套计分封顶 20 且不影响旧 5 部位分', () => {
  assert.equal(THEMES.length, 10, '主题池应扩到 10 个');
  assert.equal(new Set(THEMES.map((t) => t.id)).size, 10);
  assert.deepEqual(LAYER_KEYS, ['outer']);
  assert.equal(LAYER_LABELS.outer, '外套');
  assert.equal(LAYERS.outer.length, 6);
  const outerIds = new Set();
  for (const item of LAYERS.outer) {
    assert.ok(!outerIds.has(item.id));
    outerIds.add(item.id);
    assert.equal(typeof item.name, 'string');
    assert.ok(item.tags.length >= 2 && item.tags.length <= 3);
  }
  for (const part of PART_KEYS) assert.equal(WARDROBE[part].length, 8, `${part} 应扩到 8 件`);
  const itemIds = new Set();
  for (const part of PART_KEYS) for (const item of WARDROBE[part]) {
    assert.ok(!itemIds.has(item.id), `单品 id 重复：${item.id}`);
    itemIds.add(item.id);
  }
  // 10 个主题：每个部位都能拿到 20 分（含新主题），且新主题的最优搭配位置有差异
  const patterns = new Set();
  for (const theme of THEMES) {
    const best = PART_KEYS.map((part) => {
      let bestHits = 0;
      let bestIdx = -1;
      WARDROBE[part].forEach((item, idx) => {
        const hits = Math.min(2, item.tags.filter((t) => theme.tags.includes(t)).length);
        if (hits > bestHits) {
          bestHits = hits;
          bestIdx = idx;
        }
      });
      assert.equal(bestHits, 2, `${theme.id} 在 ${part} 应能拿到 20 分`);
      return bestIdx;
    });
    patterns.add(best.join(','));
  }
  assert.ok(patterns.size >= 6, '至少 6 个主题应有不同的最优搭配位置');
  // 每个主题 4 个不重复抽取，200 个种子覆盖全部 10 个主题
  const seen = new Set();
  for (let seed = 1; seed <= 200; seed += 1) {
    const ids = pickThemes(seededRng(seed), MAX_ROUNDS);
    assert.equal(ids.length, 4);
    assert.equal(new Set(ids).size, 4, '4 个回合主题不能重复');
    for (const id of ids) seen.add(id);
  }
  assert.equal(seen.size, THEMES.length);
  // 外套分：-1 = 0；命中主题标签每件封顶 20
  assert.equal(scoreLayer('arcade-allnight', -1).points, 0);
  assert.equal(scoreLayer('arcade-allnight', 1).points, 20, '霓虹棒球外套街头+波普 → 20');
  assert.equal(scoreLayer('arcade-allnight', 0).points, 0, '云朵斗篷不命中街机通宵');
  assert.equal(scoreLayer('moon-date', 0).points, 20);
  assert.equal(scoreLayer('moon-date', 2).points, 20, '月光风衣 未来+优雅 → 20');
  // 旧 scoreOutfit 契约不变：5 部位、不含外套
  const base = scoreOutfit('arcade-allnight', [3, 0, 1, 1, 3], 2);
  assert.equal(base.parts.length, 5);
  assert.equal(base.themeScore, 100);
  assert.equal(base.parts.every((p) => p.points <= 20), true);
});

test('S2 完整终场大秀：第 4 回合 ×1.5、评审/灵感计入 final 总分与结算行，数值可逐项对账', () => {
  const h = makeHarness({ rng: () => 0 });
  const rng0Themes = pickThemes(() => 0, MAX_ROUNDS);
  assert.deepEqual(rng0Themes, ['arcade-allnight', 'starport-picnic', 'sugar-parade', 'neon-rain']);

  // ---- 第 1 回合：街机通宵；P1 走波普（灵感 pop-party 达成），P2 走月面系（0 分）
  h.pickAll(0, [0, 4, 2, 4, 4]);
  h.input(0, { type: 'layer', idx: 0 }); // 云朵斗篷：不命中
  h.pickAll(1, [1, 1, 3, 2, 2]);
  h.input(1, { type: 'layer', idx: 1 }); // 霓虹棒球外套：街头+波普 = 20
  h.color(0, 0);
  h.color(1, 1); // 不同主色
  h.seal(0);
  h.seal(1);
  let rv = h.game.snapshotFor(0).reveal;
  assert.equal(rv.round, 1);
  assert.equal(rv.isFinaleRound, false);
  assert.equal(rv.combos[0].layer, 0);
  assert.equal(rv.combos[0].layerName, '云朵斗篷');
  assert.equal(rv.combos[1].layer, 1);
  assert.equal(rv.combos[1].layerName, '霓虹棒球外套');
  // 基础分：P1 5 件命中 60 + 外套 0 + 不同色 0 = 60；P2 主题 0 + 外套 20 = 20
  assert.equal(rv.scores[0].themeScore, 60);
  assert.equal(rv.scores[0].layerScore, 0);
  assert.equal(rv.scores[0].total, 60);
  assert.equal(rv.scores[1].themeScore, 0);
  assert.equal(rv.scores[1].layerScore, 20);
  assert.equal(rv.scores[1].total, 20);
  // 灵感卡：pop-party（≥2 件波普）；P1 达成 +10，P2 未达成
  assert.equal(rv.spirit.card.id, 'pop-party');
  assert.equal(rv.spirit.bySlot[0].satisfied, true);
  assert.equal(rv.spirit.bySlot[0].points, 10);
  assert.equal(rv.spirit.bySlot[1].satisfied, false);
  assert.deepEqual(rv.spiritRound, [10, 0]);
  // 评审团：逐位按公式核对，三位合计 = judgeRound
  for (const slot of [0, 1]) {
    const combo = rv.combos[slot];
    const expectJudge = JUDGES.map((j) => judgeScoreFor(j, 'arcade-allnight', combo.selections, combo.layer, combo.color).score);
    assert.deepEqual(rv.judges.map((j) => j.bySlot[slot].score), expectJudge);
    assert.equal(rv.judgeRound[slot], expectJudge.reduce((a, b) => a + b, 0));
    for (const j of rv.judges) {
      assert.ok(j.bySlot[slot].comment.length > 5, '每位评委都应给出评语');
      assert.equal(typeof j.bySlot[slot].comment, 'string');
    }
    assert.equal(rv.scores[slot].judgeScore, rv.judgeRound[slot]);
    assert.equal(rv.scores[slot].spiritPoints, rv.spiritRound[slot]);
    assert.equal(rv.scores[slot].grand, rv.scores[slot].total + rv.judgeRound[slot] + rv.spiritRound[slot]);
    assert.equal(rv.grandRound[slot], rv.scores[slot].grand);
    assert.equal(rv.grandTotals[slot], rv.scores[slot].grand);
  }
  assert.equal(rv.finalWinner, null, '第 1 回合不产生最终冠军');
  // 公共 snapshot 在揭晓时仍不泄露选择/外套/评分/评审/灵感结果
  const pubRaw = JSON.stringify(h.game.snapshot());
  for (const k of ['selections', 'layer', 'color', 'combos', 'scores', 'judges', 'judgeRound', 'spiritRound', 'bySlot', 'grandTotals', 'opp', 'me']) {
    assert.equal(pubRaw.includes(`"${k}"`), false, `公共快照不应含 ${k}`);
  }
  assert.equal(h.game.snapshot().spiritCard.id, 'pop-party', '当前灵感卡是公开信息');

  // ---- 第 2、3 回合：双方都用默认选择 + 同主色（基础/评审/灵感同分）
  h.next(0);
  h.next(1);
  for (let r = 2; r <= TOTAL_ROUNDS; r += 1) {
    h.seal(0);
    h.seal(1);
    if (r < TOTAL_ROUNDS) {
      h.next(0);
      h.next(1);
    }
  }
  assert.equal(h.game.snapshot().round, 3);
  assert.equal(h.game.snapshot().phase, 'reveal');
  // 第三回合揭晓：尚未进入终场；finaleAvailable 提示、旧 next 未发
  let p0 = h.game.snapshotFor(0);
  assert.equal(p0.finaleAvailable, true);
  assert.equal(p0.totalRounds, 3);
  assert.equal(p0.reveal.isFinaleRound, false);
  assert.equal(p0.reveal.round, 3);
  assert.ok(p0.reveal.isFinal, '第 3 回合仍按旧契约标记 isFinal（旧路径用）');
  const beforeFinale = {
    totals: p0.totals.slice(),
    themeTotals: p0.themeTotals.slice(),
    layerTotals: p0.layerTotals.slice(),
    synergyTotals: p0.synergyTotals.slice(),
    judgeTotals: p0.judgeTotals.slice(),
    spiritTotals: p0.spiritTotals.slice(),
  };
  // 只一方点终场：仍在揭晓，不泄露任何东西；双方都点 → 第 4 回合准备
  const ev1 = h.input(0, { type: 'finale' });
  assert.equal(ev1.filter((e) => e.type === 'finale-ready').length, 1);
  assert.equal(h.game.snapshotFor(0).phase, 'reveal');
  assert.equal(h.game.snapshotFor(1).finaleReady[0], true);
  assert.equal(h.game.snapshotFor(0).finaleReady[1], false);
  h.input(1, { type: 'finale' });
  p0 = h.game.snapshotFor(0);
  const p1 = h.game.snapshotFor(1);
  assert.equal(p0.phase, 'prep');
  assert.equal(p0.round, FINALE_ROUND);
  assert.equal(p0.totalRounds, MAX_ROUNDS);
  assert.equal(p0.theme.id, 'neon-rain', '终场主题 = 第 4 个抽取主题');
  assert.equal(p0.spiritCard.id, 'finale-layer-three', '终场联合命题');
  assert.equal(p0.spiritCard.finale, true);
  assert.equal(p0.spiritCard.reward, 22);
  assert.deepEqual(p0.me.selections, DEFAULT_SELECTION);
  assert.equal(p0.me.layer, -1);
  assert.equal(p0.me.rerollsLeft, REROLLS_PER_PLAYER);
  assert.equal(p1.me.layer, -1);
  assert.equal(p0.finaleAvailable, false);
  assert.equal(p0.reveal, null);
  assert.equal(p0.opp.selections, undefined);
  const r4Events = h.drain();
  assert.ok(r4Events.length >= 0);

  // ---- 第 4 回合（neon-rain 赛博/机能/浪漫）：P1 穿赛博战术马甲 + 赛博系 5 件，满足终场命题
  h.pickAll(0, [3, 0, 1, 1, 3]);
  h.input(0, { type: 'layer', idx: 5 }); // 赛博战术马甲
  h.color(0, 0);
  h.pickAll(1, [0, 4, 2, 4, 4]);
  h.input(1, { type: 'layer', idx: -1 }); // 不穿外套
  h.color(1, 1);
  h.seal(0);
  h.seal(1);
  rv = h.game.snapshotFor(0).reveal;
  assert.equal(rv.round, FINALE_ROUND);
  assert.equal(rv.isFinaleRound, true);
  assert.equal(rv.finale, true);
  assert.equal(rv.roundMult, FINALE_MULTIPLIER);
  assert.equal(rv.isFinal, true);
  // P1：5 件各 20 = 100 + 外套 20 = 120 → ×1.5 = 180；不同色无默契
  assert.equal(rv.scores[0].themeScore, 100);
  assert.equal(rv.scores[0].layerScore, 20);
  assert.equal(rv.scores[0].themeRound, 150);
  assert.equal(rv.scores[0].layerRound, 30);
  assert.equal(rv.scores[0].synergyRound, 0);
  assert.equal(rv.scores[0].total, 180);
  // P2：街机/派对系在霓虹雨夜全部 0 分 → 0
  assert.equal(rv.scores[1].themeScore, 0);
  assert.equal(rv.scores[1].layerScore, 0);
  assert.equal(rv.scores[1].total, 0);
  // 灵感：终场联合命题（外套 + ≥3 件同标签）；P1 达成 +22，P2 未达成
  assert.equal(rv.spirit.card.id, 'finale-layer-three');
  assert.equal(rv.spirit.bySlot[0].satisfied, true);
  assert.equal(rv.spiritRound[0], 22);
  assert.equal(rv.spirit.bySlot[1].satisfied, false);
  assert.equal(rv.spiritRound[1], 0);
  // 评审逐位核对
  for (const slot of [0, 1]) {
    const combo = rv.combos[slot];
    const expectJudge = JUDGES.map((j) => judgeScoreFor(j, 'neon-rain', combo.selections, combo.layer, combo.color).score);
    assert.deepEqual(rv.judges.map((j) => j.bySlot[slot].score), expectJudge);
    assert.equal(rv.judgeRound[slot], expectJudge.reduce((a, b) => a + b, 0));
    assert.equal(rv.scores[slot].grand, rv.scores[slot].total + rv.judgeRound[slot] + rv.spiritRound[slot]);
    assert.equal(rv.grandRound[slot], rv.scores[slot].grand);
  }
  // 累计分 = 前三回合 + 终场回合；grandTotals = 基础累计 + 评审累计 + 灵感累计
  assert.deepEqual(rv.totals, [beforeFinale.totals[0] + rv.scores[0].total, beforeFinale.totals[1] + rv.scores[1].total]);
  assert.deepEqual(rv.grandTotals, [rv.totals[0] + rv.judgeTotals[0] + rv.spiritTotals[0], rv.totals[1] + rv.judgeTotals[1] + rv.spiritTotals[1]]);
  assert.deepEqual(rv.layerTotals, [beforeFinale.layerTotals[0] + 30, beforeFinale.layerTotals[1] + 0]);
  assert.deepEqual(rv.judgeTotals, [beforeFinale.judgeTotals[0] + rv.judgeRound[0], beforeFinale.judgeTotals[1] + rv.judgeRound[1]]);
  assert.deepEqual(rv.spiritTotals, [beforeFinale.spiritTotals[0] + 22, beforeFinale.spiritTotals[1] + 0]);
  // 终场冠军：P1 大幅领先，finalWinner = 0；且与 decideFinalWinner 一致
  assert.equal(rv.finalWinner, 0);
  assert.equal(
    decideFinalWinner(rv.grandTotals, rv.totals, rv.themeTotals, rv.layerTotals, rv.synergyTotals, rv.judgeTotals, rv.spiritTotals),
    0,
  );
  // 终场揭晓后：私密快照含完整评审/灵感/外套信息；公共快照仍只有公开信息
  const pubFinale = JSON.stringify(h.game.snapshot());
  for (const k of ['selections', 'layer', 'combos', 'scores', 'judges', 'bySlot', 'spiritRound', 'grandTotals']) {
    assert.equal(pubFinale.includes(`"${k}"`), false, `公共快照（终场）不应含 ${k}`);
  }

  // ---- 双方「看最终结果」→ over；结算行 = 总得分/主题分/外套分/默契分/评审分/灵感分 + 第 1–4 回合
  h.next(0);
  assert.equal(h.game.result(), null, '只有一方点「看最终结果」时不能结束');
  h.next(1);
  const res = h.game.result();
  assert.ok(res);
  assert.equal(res.winner, 0);
  assert.equal(res.reason, 'finished');
  assert.equal(res.stats.finale, true);
  assert.deepEqual(res.stats.rows.map((r) => r.label), ['总得分', '主题分', '外套分', '默契分', '评审分', '灵感分', '第 1 回合', '第 2 回合', '第 3 回合', '第 4 回合']);
  const rows = Object.fromEntries(res.stats.rows.map((r) => [r.label, [Number(r.p1), Number(r.p2)]]));
  assert.deepEqual(rows['总得分'], rv.grandTotals, '结算总分 = 终场累计总分');
  assert.deepEqual(rows['主题分'], rv.themeTotals);
  assert.deepEqual(rows['外套分'], rv.layerTotals);
  assert.deepEqual(rows['默契分'], rv.synergyTotals);
  assert.deepEqual(rows['评审分'], rv.judgeTotals);
  assert.deepEqual(rows['灵感分'], rv.spiritTotals);
  for (let s = 0; s < 2; s += 1) {
    assert.equal(
      rows['总得分'][s],
      rows['主题分'][s] + rows['外套分'][s] + rows['默契分'][s] + rows['评审分'][s] + rows['灵感分'][s],
      '总得分 = 各维度之和',
    );
    assert.equal(
      rows['总得分'][s],
      rows['第 1 回合'][s] + rows['第 2 回合'][s] + rows['第 3 回合'][s] + rows['第 4 回合'][s],
      '总得分 = 四个回合总分之和',
    );
  }
  assert.deepEqual(rows['第 4 回合'], rv.grandRound);
  assert.equal(res.stats.summary, `${rv.grandTotals[0]} : ${rv.grandTotals[1]}`);
  assert.deepEqual(res.stats.totals, rv.grandTotals);
  assert.deepEqual(res.stats.baseTotals, rv.totals);
  assert.deepEqual(res.stats.grandTotals, rv.grandTotals);
  assert.equal(res.stats.judges.length, 3);
  assert.deepEqual(res.stats.rounds.map((r) => r.round), [1, 2, 3, 4]);
  // 结果不泄露任何人的具体选择 / 外套 / 主色
  const resRaw = JSON.stringify(res);
  for (const k of ['selections', 'combos', 'layer', 'color', 'bySlot']) assert.equal(resRaw.includes(`"${k}"`), false, `结算不应含 ${k}`);
  // 结束后快照：winner、finalWinner 一致；输入全部忽略
  const endSnap = h.game.snapshotFor(1);
  assert.equal(endSnap.phase, 'over');
  assert.equal(endSnap.winner, 0);
  assert.equal(endSnap.reveal.finalWinner, 0);
  assert.equal(endSnap.reveal.isFinaleRound, true);
  assert.equal(h.game.snapshot().phase, 'over');
  h.pick(0, 'hair', 5);
  h.input(0, { type: 'finale' });
  h.next(0);
  assert.deepEqual(h.game.result(), res);
});

test('S2 终场兜底：第 3 回合揭晓只一方点终场，7.5 秒后自动进入第 4 回合；无人点则旧路径直接结束', () => {
  // 只一方点终场 → 揭晓超时自动进入终场
  {
    const h = makeHarness({ rng: () => 0 });
    autoThreeRounds(h);
    assert.equal(h.game.snapshot().round, TOTAL_ROUNDS);
    assert.equal(h.game.snapshot().phase, 'reveal');
    assert.equal(h.game.snapshotFor(0).finaleAvailable, true);
    h.input(0, { type: 'finale' });
    h.advance(REVEAL_MS + 80);
    assert.equal(h.game.snapshot().phase, 'prep');
    assert.equal(h.game.snapshot().round, FINALE_ROUND);
    assert.equal(h.game.snapshot().totalRounds, MAX_ROUNDS);
    assert.equal(h.game.snapshotFor(0).theme.id, 'neon-rain');
    assert.equal(h.game.snapshotFor(1).spiritCard.id, 'finale-layer-three');
    assert.equal(h.game.snapshotFor(0).finaleAvailable, false);
  }
  // 无人点终场 → 旧路径直接结束：基础分结算、行结构与旧版一致、无 finale
  {
    const h = makeHarness({ rng: () => 0 });
    autoThreeRounds(h);
    assert.equal(h.game.result(), null);
    h.advance(REVEAL_MS + 120);
    const res = h.game.result();
    assert.ok(res, '旧路径应在第 3 回合揭晓结束后给出结果');
    assert.equal(res.stats.finale, false);
    assert.equal(res.stats.rows.length, 6, '旧路径行结构：总得分/主题分/默契分 + 3 回合');
    assert.deepEqual(res.stats.rows.map((r) => r.label), ['总得分', '主题分', '默契分', '第 1 回合', '第 2 回合', '第 3 回合']);
    assert.equal(h.game.snapshot().phase, 'over');
    assert.equal(h.game.snapshotFor(0).totalRounds, TOTAL_ROUNDS);
    assert.equal(h.game.snapshotFor(0).winner, res.winner === 0 || res.winner === 1 ? res.winner : null);
    // 旧路径下评审/灵感仍被记录为附加数据，但不进入旧 rows
    assert.equal(res.stats.judges.length, 3);
    assert.equal(Array.isArray(res.stats.judgeTotals), true);
    assert.equal(Array.isArray(res.stats.spiritTotals), true);
    assert.equal(res.stats.finale, false);
    assert.deepEqual(res.stats.totals, res.stats.baseTotals);
  }
});

test('S2 终场胜负判定：最终总分 → 基础 → 主题 → 外套 → 默契 → 评审 → 灵感 → 平局（评审/灵感可翻盘）', () => {
  // 最终总分高者胜（基础总分落后也能靠评审/灵感翻盘）
  const base = [360, 390]; // P2 基础领先 30
  const theme = [300, 330];
  const layer = [40, 40];
  const synergy = [20, 20];
  const judge = [80, 20]; // P1 评审领先 60
  const spirit = [20, 0];
  const grand = [base[0] + judge[0] + spirit[0], base[1] + judge[1] + spirit[1]];
  assert.deepEqual(grand, [460, 410]);
  assert.equal(decideFinalWinner(grand, base, theme, layer, synergy, judge, spirit), 0, '评审+灵感应让基础落后者翻盘');
  assert.equal(decideFinalWinner([400, 480], base, theme, layer, synergy, judge, spirit), 1, '最终总分优先');
  // 最终总分相同 → 比基础总分
  assert.equal(decideFinalWinner([420, 420], [320, 330], theme, layer, synergy, judge, spirit), 1);
  // 最终总分、基础都相同 → 主题分
  assert.equal(decideFinalWinner([420, 420], [320, 320], [260, 250], layer, synergy, judge, spirit), 0);
  // 主题分相同 → 外套分
  assert.equal(decideFinalWinner([420, 420], [320, 320], [260, 260], [10, 20], synergy, judge, spirit), 1);
  // 外套分相同 → 默契分
  assert.equal(decideFinalWinner([420, 420], [320, 320], [260, 260], [20, 20], [10, 20], judge, spirit), 1);
  // 默契分相同 → 评审分
  assert.equal(decideFinalWinner([420, 420], [320, 320], [260, 260], [20, 20], [20, 20], [30, 40], spirit), 1);
  // 评审分相同 → 灵感分
  assert.equal(decideFinalWinner([420, 420], [320, 320], [260, 260], [20, 20], [20, 20], [30, 30], [10, 20]), 1);
  // 全平 → 平局
  assert.equal(decideFinalWinner([420, 420], [320, 320], [260, 260], [20, 20], [20, 20], [30, 30], [20, 20]), null);
});

test('S2 私密性：准备阶段不泄露对手外套/主色/重抽；公共快照无选择/外套/分数/评审；外套与重抽属本人快照', () => {
  const h = makeHarness({ rng: () => 0 });
  // 对手（P2）选了显眼的东西：像素短发 7、极光开衫 6、外套 5、主色 4，并重抽
  h.pick(1, 'hair', 7);
  h.pick(1, 'top', 6);
  h.input(1, { type: 'layer', idx: 5 });
  h.color(1, 4);
  const rr = h.input(1, { type: 'reroll' });
  assert.ok(rr.some((e) => e.type === 'spirit-reroll'));
  const s0 = h.game.snapshotFor(0);
  assert.deepEqual(Object.keys(s0.opp).sort(), ['name', 'ready', 'sealed', 'slot'], 'opp 字段固定为四个键');
  assert.equal(s0.opp.selections, undefined);
  assert.equal(s0.opp.layer, undefined);
  assert.equal(s0.opp.color, undefined);
  assert.equal(s0.reveal, null);
  assert.equal(s0.spiritCard.id, 'no-cyber', '当前灵感卡是公开信息（重抽后全桌可见）');
  const raw0 = JSON.stringify(s0);
  assert.equal(raw0.includes('"selections":[7'), false, '0 号快照不应出现 1 号的选择');
  assert.equal(raw0.includes('"layer":5'), false, '0 号快照不应出现 1 号的外套');
  assert.equal(raw0.includes('"color":4'), false, '0 号快照不应出现 1 号的主色');
  assert.equal(raw0.includes('"bySlot"'), false, '准备阶段不公开任何评委打分');
  assert.equal(raw0.includes('"judgeRound"'), false);
  assert.equal(raw0.includes('"spiritRound"'), false);
  assert.ok(raw0.includes('"grandTotals"'), '累计总分属于公开聚合信息');
  assert.deepEqual(s0.grandTotals, [0, 0]);
  // 本人快照能看到自己的新选择、外套、主色、剩余重抽次数与换过的卡
  const s1 = h.game.snapshotFor(1);
  assert.equal(s1.me.selections[0], 7);
  assert.equal(s1.me.selections[1], 6);
  assert.equal(s1.me.layer, 5);
  assert.equal(s1.me.color, 4);
  assert.equal(s1.me.rerollsLeft, 0);
  assert.equal(s1.spiritCard.id, 'no-cyber');
  assert.deepEqual(s1.rerolls, [REROLLS_PER_PLAYER, 0]);
  assert.equal(s1.opp.selections, undefined);
  assert.equal(s1.opp.layer, undefined);
  // 对手定妆后，0 号仍只能看到进度
  h.seal(1);
  const s0b = h.game.snapshotFor(0);
  assert.equal(s0b.opp.sealed, true);
  assert.equal(s0b.opp.layer, undefined);
  assert.equal(JSON.stringify(s0b).includes('"layer":5'), false);
  assert.equal(s0b.reveal, null);
  // 自己的选择进入快照（0 号选 7、外套 3）
  h.pick(0, 'hair', 7);
  h.input(0, { type: 'layer', idx: 3 });
  const s0c = h.game.snapshotFor(0);
  assert.equal(s0c.me.selections[0], 7);
  assert.equal(s0c.me.layer, 3);
  // 公共快照：任何阶段都不含选择/外套/主色/分数/评审/灵感结果
  const pub = h.game.snapshot();
  const pubRaw = JSON.stringify(pub);
  for (const key of ['selections', 'layer', 'color', 'combos', 'scores', 'judges', 'bySlot', 'judgeRound', 'spiritRound', 'grandTotals', 'opp', 'me', 'reveal', 'winner', 'history']) {
    assert.equal(pubRaw.includes(`"${key}"`), false, `公共快照不应含 ${key}`);
  }
  assert.equal(pub.spiritCard.id, 'no-cyber');
  assert.equal(pub.sealed[0], false);
  assert.equal(pub.sealed[1], true);
  // 揭晓后两边都能看到完整造型、外套、评审与灵感
  h.seal(0);
  const rev0 = h.game.snapshotFor(0);
  const rev1 = h.game.snapshotFor(1);
  assert.equal(rev0.phase, 'reveal');
  assert.deepEqual(rev0.reveal.combos[1].selections, [7, 6, 0, 0, 0]);
  assert.equal(rev0.reveal.combos[1].layer, 5);
  assert.equal(rev1.reveal.combos[0].layer, 3);
  assert.equal(rev0.reveal.judges.length, 3);
  assert.equal(rev0.reveal.judges[0].bySlot.length, 2);
  assert.equal(rev0.reveal.spirit.bySlot.length, 2);
});

test('S2 重抽与坏输入：重抽每人 1 次、换卡公开；非法外套/重抽/终场/重复/越权输入全部忽略', () => {
  const h = makeHarness({ rng: () => 0 });
  // 初始卡为 pop-party；重抽前快照：回合 1
  assert.equal(h.game.snapshotFor(0).spiritCard.id, 'pop-party');
  assert.equal(h.game.snapshotFor(0).me.layer, -1);
  // 非法外套索引全部忽略
  for (const idx of [6, 7, 8, -2, 99, 1.5, '2', '0', null, undefined, {}, [], true, NaN, Infinity, -Infinity]) {
    h.input(0, { type: 'layer', idx });
  }
  assert.equal(h.game.snapshotFor(0).me.layer, -1);
  // 准备阶段 finale / next 无效
  assert.deepEqual(h.input(0, { type: 'finale' }), []);
  assert.deepEqual(h.input(0, { type: 'next' }), []);
  assert.equal(h.game.snapshotFor(0).phase, 'prep');
  // 合法选外套；越界的 idx 不覆盖已选外套
  h.input(0, { type: 'layer', idx: 2 });
  assert.equal(h.game.snapshotFor(0).me.layer, 2);
  for (const idx of [6, -2, 2.5, '4']) h.input(0, { type: 'layer', idx });
  assert.equal(h.game.snapshotFor(0).me.layer, 2);
  // 负值 -1 = 不穿（合法）
  h.input(0, { type: 'layer', idx: -1 });
  assert.equal(h.game.snapshotFor(0).me.layer, -1);
  // 带额外字段的 layer 负载不能污染其它状态
  h.input(0, { type: 'layer', idx: 1, slot: 1, picks: [7, 7, 7, 7, 7], color: 4, sealed: true, rerollsLeft: [5, 5] });
  const afterExtra = h.game.snapshotFor(0);
  assert.equal(afterExtra.me.layer, 1);
  assert.equal(afterExtra.me.sealed, false);
  assert.equal(afterExtra.me.color, DEFAULT_COLOR);
  assert.deepEqual(afterExtra.me.selections, DEFAULT_SELECTION);
  assert.deepEqual(afterExtra.rerolls, [REROLLS_PER_PLAYER, REROLLS_PER_PLAYER]);
  assert.equal(h.game.snapshot().sealed[1], false);

  // 重抽：P1 → 换到备选卡 no-cyber，次数 -1；事件公开新卡
  const ev = h.input(0, { type: 'reroll' });
  const rr = ev.find((e) => e.type === 'spirit-reroll');
  assert.ok(rr);
  assert.equal(rr.slot, 0);
  assert.equal(rr.card.id, 'no-cyber');
  assert.deepEqual(rr.rerollsLeft, [0, 1]);
  assert.equal(h.game.snapshotFor(0).spiritCard.id, 'no-cyber');
  assert.equal(h.game.snapshotFor(1).spiritCard.id, 'no-cyber');
  // P1 再重抽 → 无次数，忽略
  assert.deepEqual(h.input(0, { type: 'reroll' }), []);
  assert.equal(h.game.snapshotFor(0).spiritCard.id, 'no-cyber');
  // P2 重抽：本回合仅 2 张卡，已是备选 → 没有下一张，忽略且不扣次数
  assert.deepEqual(h.input(1, { type: 'reroll' }), []);
  assert.equal(h.game.snapshotFor(1).me.rerollsLeft, REROLLS_PER_PLAYER);
  // 定妆后不能重抽/换外套/改选
  h.seal(0);
  const l0 = h.game.snapshotFor(0);
  assert.deepEqual(h.input(0, { type: 'reroll' }), []);
  h.input(0, { type: 'layer', idx: 5 });
  h.pick(0, 'hair', 6);
  const l1 = h.game.snapshotFor(0);
  assert.equal(l1.spiritCard.id, l0.spiritCard.id);
  assert.equal(l1.me.layer, 1);
  assert.equal(l1.me.selections[0], 0);
  // 对手仍可准备并重抽
  h.seal(1);
  assert.equal(h.game.snapshotFor(0).phase, 'reveal');
  const revealBefore = JSON.stringify(h.game.snapshotFor(0).reveal);
  // 揭晓阶段：外套/选装/主色/重抽/再次定妆全部无效；重复 finale 无效
  h.input(0, { type: 'layer', idx: 5 });
  h.pick(0, 'hair', 7);
  h.color(0, 3);
  h.input(0, { type: 'reroll' });
  h.seal(0);
  assert.equal(JSON.stringify(h.game.snapshotFor(0).reveal), revealBefore);
  assert.deepEqual(h.input(0, { type: 'finale' }), [], '第 1 回合揭晓期间不能点终场');
  assert.equal(h.game.snapshotFor(0).phase, 'reveal');
  // 进入第 2 回合：新灵感卡；P2 仍保留自己的重抽次数，可用于第 2 回合换卡
  h.next(0);
  h.next(1);
  assert.equal(h.game.snapshotFor(0).phase, 'prep');
  assert.equal(h.game.snapshotFor(0).round, 2);
  assert.equal(h.game.snapshotFor(0).spiritCard.id, 'outer-layer');
  const ev2 = h.input(1, { type: 'reroll' });
  assert.equal(ev2.find((e) => e.type === 'spirit-reroll').card.id, 'outer-retro');
  assert.equal(h.game.snapshotFor(1).me.rerollsLeft, 0);
  assert.equal(h.game.snapshotFor(1).spiritCard.id, 'outer-retro');
  // P1 已无次数
  assert.deepEqual(h.input(0, { type: 'reroll' }), []);
  assert.equal(h.game.snapshotFor(0).spiritCard.id, 'outer-retro');
});

test('S2 素材与文案对齐：客户端包含全部新单品/外套/评委/新主题场景；CSS 有 Season 2 面板与手机适配', () => {
  const root = new URL('../', import.meta.url);
  const client = fs.readFileSync(new URL('public/js/games/style-lab.js', root), 'utf8');
  const css = fs.readFileSync(new URL('public/css/games/style-lab.css', root), 'utf8');
  for (const part of PART_KEYS) {
    for (const item of WARDROBE[part]) {
      assert.ok(client.includes(`id: '${item.id}'`), `客户端缺少单品 id: ${item.id}`);
      assert.ok(client.includes(`name: '${item.name}'`), `客户端缺少单品名称: ${item.name}`);
      assert.ok(client.includes(`tags: ['${item.tags.join("', '")}']`), `客户端标签与服务端不一致: ${item.id}`);
    }
  }
  for (const item of LAYERS.outer) {
    assert.ok(client.includes(`id: '${item.id}'`), `客户端缺少外套 id: ${item.id}`);
    assert.ok(client.includes(`name: '${item.name}'`), `客户端缺少外套名称: ${item.name}`);
    assert.ok(client.includes(`tags: ['${item.tags.join("', '")}']`), `客户端外套标签与服务端不一致: ${item.id}`);
  }
  for (const j of JUDGES) {
    assert.ok(client.includes(`id: '${j.id}'`), `客户端缺少评委 id: ${j.id}`);
    assert.ok(client.includes(`name: '${j.name}'`), `客户端缺少评委名称: ${j.name}`);
    assert.ok(client.includes(`tags: ['${j.tags.join("', '")}']`), `客户端评委偏好与服务端不一致: ${j.id}`);
  }
  for (const theme of THEMES) assert.ok(client.includes(`'${theme.id}'`), `客户端缺少主题场景: ${theme.id}`);
  for (const key of ['sl-spirit', 'sl-jury', 'sl-reroll', 'sl-juryboard', 'sl-verdict', 'sl-layer', 'outer']) {
    assert.ok(client.includes(key) || css.includes(key), `客户端/CSS 缺少 Season 2 结构: ${key}`);
  }
  assert.equal(/setInterval\s*\(/.test(client), false, '客户端不应依赖 setInterval 轮询');
  assert.equal(/https?:\/\//.test(client.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')), false, '客户端不应有外链资源');
  assert.match(css, /@media \(max-width: 760px\)/, '应有手机竖屏适配');
  assert.ok(css.includes('.sl-spirit') && css.includes('.sl-juryboard'), 'CSS 应包含 Season 2 新面板样式');
  assert.ok(css.length > 20000);
});
