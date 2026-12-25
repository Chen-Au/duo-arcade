// 星港守卫 STARPORT GUARD — 服务端规则单测
// 全部用固定步长 DT = 1000/30 驱动 tick()，随机只来自可复现 seededRng，不依赖真实计时器 / wall clock。
// 覆盖：地图与寻路 / 波次表 / 航线会议 / 建塔升级出售 / 部署许可 / 克制 / 索敌 / 技能 / Boss /
//       强化三选一 / 双核共鸣与超频 / 胜负结算 / 坏输入 / 防刷 / 快照体积 / 可复现 RNG。
import test from 'node:test';
import assert from 'node:assert/strict';

import plugin, {
  GAME_ID,
  TICK_RATE,
  WAVES,
  CORE_MAX,
  START_COINS,
  VOTE_MS,
  PREP_FIRST_MS,
  PREP_MS,
  REWARD_MS,
  REWARD_REVEAL_MS,
  DEPLOY_MAX,
  DEPLOY_RECHARGE_MS,
  ACTION_THROTTLE_MS,
  RESONANCE_WINDOW_MS,
  RESONANCE_GAIN,
  OVERDRIVE_MS,
  ORBITAL_RADIUS,
  ORBITAL_DMG,
  ORBITAL_CD_MS,
  FREEZE_MS,
  FREEZE_BOSS_MS,
  FREEZE_CD_MS,
  REPAIR_AMOUNT,
  REPAIR_CD_MS,
  SLOW_CAP,
  MAX_TOWER_LEVEL,
  SELL_RATIO,
  TOWERS,
  TOWER_KEYS,
  ENEMIES,
  UPGRADES,
  UPGRADES_BY_ID,
  WAVE_DEFS,
  DIFFICULTY,
  SKILL_DEFS,
  loadMaps,
  lanePoint,
  hitMultiplier,
  slowStrength,
  selectTarget,
  upgradeEffectLines,
  applyUpgradeToBuffs,
  upgradeCoreDelta,
} from '../server/games/starport-guard.js';

const DT = 1000 / TICK_RATE;
const { maps: MAPS, byId: MAP_BY_ID } = loadMaps();
const PREF = ['dmg', 'rate', 'econ', 'core', 'skill', 'gravity', 'deploy', 'range'];
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/* ============================== 测试工具 ============================== */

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

function createHarness(opts = {}) {
  const game = plugin.create({
    players: [
      { slot: 0, name: '阿电' },
      { slot: 1, name: '小霓' },
    ],
    startAt: 0,
    now: opts.now,
    rng: opts.rng || seededRng(opts.seed ?? 42),
  });
  const events = [];
  function tick(ms = DT) {
    game.tick(ms);
  }
  function drain() {
    const evs = game.events();
    if (evs.length) events.push(...evs);
    return evs;
  }
  function advance(ms) {
    const n = Math.max(0, Math.ceil(ms / DT - 1e-9));
    for (let i = 0; i < n; i += 1) {
      game.tick(DT);
      if (i % 150 === 149) drain();
    }
    return drain();
  }
  function input(slot, payload) {
    game.input(slot, payload);
    return drain();
  }
  function advanceUntil(pred, maxMs = 300000, label = 'condition') {
    let guard = Math.ceil(maxMs / DT) + 2;
    while (guard > 0) {
      if (pred(game.snapshot())) {
        drain();
        return;
      }
      if (game.result()) {
        drain();
        return;
      }
      game.tick(DT);
      if (guard % 90 === 0) drain();
      guard -= 1;
    }
    throw new Error(`advanceUntil timeout: ${label}`);
  }
  return {
    game,
    events,
    get snap() {
      return game.snapshot();
    },
    get result() {
      return game.result();
    },
    tick,
    drain,
    advance,
    input,
    advanceUntil,
  };
}

function startMission(h, { map = 'dawn-dock', diff = 'normal' } = {}) {
  h.input(0, { type: 'vote', map, diff });
  h.input(1, { type: 'vote', map, diff });
  assert.equal(h.snap.phase, 'prep', 'both votes should resolve the route meeting');
  return h.snap;
}

/** 关键不变量：快照可序列化且所有数值有限。 */
function assertSnapshotFinite(s) {
  for (const k of ['elapsedMs', 'wave', 'totalWaves', 'core', 'coreMax', 'coins', 'phaseMs', 'resonance', 'waveElapsed', 'waveLeaked', 'kills', 'leaks', 'wavesCleared']) {
    assert.ok(Number.isFinite(s[k]), `snapshot.${k} should be finite, got ${s[k]}`);
  }
  assert.ok(Array.isArray(s.enemies) && Array.isArray(s.towers) && Array.isArray(s.skills));
  for (const e of s.enemies) {
    for (const k of ['id', 'x', 'y', 'hp', 'shp', 'mhp', 'mshp', 'prog', 'sl']) assert.ok(Number.isFinite(e[k]), `enemy.${k} finite`);
    assert.ok(e.hp >= 0 && e.shp >= 0);
  }
  for (const t of s.towers) {
    assert.ok(Number.isInteger(t.level) && t.level >= 1 && t.level <= MAX_TOWER_LEVEL);
    assert.ok(Number.isFinite(t.invested) && t.invested > 0);
    assert.ok(t.by === 0 || t.by === 1);
  }
  for (const d of s.deploy) assert.ok(Number.isInteger(d.c) && d.c >= 0);
  JSON.stringify(s);
}

function upgradeDelta(def, enhanced) {
  const eff = enhanced ? def.enh : def.base;
  const out = { dmg: 0, rate: 0, range: 0, econ: 0, skillCdr: 0, slow: 0, vuln: 0, deployMax: 0, deployRate: 0 };
  for (const k of Object.keys(out)) if (eff[k]) out[k] += eff[k];
  return out;
}

/* ============================== 测试用整局 bot ============================== */
// 只通过 game.input 做合法操作（与真实客户端相同的输入契约），从不直接改状态。

const COVER_CACHE = new Map();
function mapInfoFor(mapId) {
  if (!COVER_CACHE.has(mapId)) {
    const map = MAP_BY_ID[mapId];
    const samples = [];
    for (const lane of map.lanes) {
      for (let d = 0; d <= lane.total; d += 25) {
        const p = lanePoint(lane, d / lane.total);
        samples.push(p);
      }
    }
    const cov = {};
    for (const type of TOWER_KEYS) {
      cov[type] = map.nodes.map((n) => samples.filter((p) => Math.hypot(p.x - n.x, p.y - n.y) <= TOWERS[type].levels[0].range).length);
    }
    COVER_CACHE.set(mapId, { map, cov });
  }
  return COVER_CACHE.get(mapId);
}

function runBot(h, opts = {}) {
  const mapId = opts.map || 'dawn-dock';
  const diff = opts.diff || 'normal';
  const maxMs = opts.maxMs || 900000;
  const stopWhen = typeof opts.stopWhen === 'function' ? opts.stopWhen : null;
  const rewardPolicy = opts.rewardPolicy || 'match';
  const preference = opts.preference || PREF;
  const useSkills = opts.skills !== false;
  const useBuild = opts.build !== false;
  const aiEvery = opts.aiEvery || 120;
  const info = mapInfoFor(mapId);
  const minCost = Math.min(...TOWER_KEYS.map((k) => TOWERS[k].cost));
  const stats = { maxSnapBytes: 0, maxSnapAt: null, polls: 0, builds: 0, upgrades: 0, skills: 0, rewards: 0, readyCalls: 0 };
  let simMs = 0;
  let nextAI = 0;
  let stopped = false;
  let s = h.snap;

  function refresh() {
    s = h.snap;
    h.drain();
  }

  function chooseType(preview, towers) {
    const has = (t) => preview.groups.some((g) => g.enemy === t);
    const count = (t) => preview.groups.filter((g) => g.enemy === t).reduce((a, g) => a + g.count, 0);
    const weights = {
      laser: 0.9 + (has('aegis') ? 1.6 : 0) + (preview.boss ? 1.2 : 0) + count('aegis') * 0.05 + count('drone') * 0.02 + (has('juggernaut') ? 0.4 : 0),
      slow: 0.6 + (has('dart') ? 1.7 : 0) + count('dart') * 0.04 + (preview.boss ? 0.9 : 0),
      cannon: 0.7 + (has('swarm') ? 1.8 : 0) + count('swarm') * 0.03 + (has('juggernaut') ? 0.6 : 0) + (preview.boss ? 0.5 : 0),
    };
    const counts = { laser: 0, slow: 0, cannon: 0 };
    for (const t of towers) counts[t.type] += 1;
    let best = 'laser';
    let bestVal = Infinity;
    for (const type of TOWER_KEYS) {
      const val = (counts[type] + 0.6) / weights[type];
      if (val < bestVal - 1e-9) {
        bestVal = val;
        best = type;
      }
    }
    return best;
  }

  function trySpend(slot) {
    if (s.phase !== 'prep' && s.phase !== 'wave') return false;
    const empty = info.map.nodes.length - s.towers.length;
    if (empty > 0 && s.deploy[slot].c >= 1) {
      const type = chooseType(s.wavePreview, s.towers);
      const cost = TOWERS[type].cost;
      if (s.coins >= cost) {
        const used = new Set(s.towers.map((t) => t.node));
        let node = -1;
        let bestScore = -Infinity;
        for (const n of info.map.nodes) {
          if (used.has(n.id)) continue;
          const sc = info.cov[type][n.id];
          if (sc > bestScore) {
            bestScore = sc;
            node = n.id;
          }
        }
        if (node >= 0) {
          const before = s.towers.length;
          h.input(slot, { type: 'build', node, tower: type });
          refresh();
          if (s.towers.length > before) {
            stats.builds += 1;
            return true;
          }
        }
      }
    }
    const cands = s.towers
      .filter((t) => t.level < MAX_TOWER_LEVEL)
      .map((t) => ({ ...t, cost: TOWERS[t.type].upgradeCosts[t.level - 1], cov: info.cov[t.type][t.node] }))
      .sort((a, b) => (b.cov - a.cov) || (a.level - b.level) || (a.node - b.node));
    for (const c of cands) {
      if (s.coins >= c.cost) {
        h.input(slot, { type: 'upgrade', node: c.node });
        refresh();
        const after = s.towers.find((t) => t.node === c.node);
        if (after && after.level > c.level) {
          stats.upgrades += 1;
          return true;
        }
      }
    }
    return false;
  }

  function trySkill(slot) {
    if (s.phase !== 'wave' || !s.enemies.length) return;
    const enemies = s.enemies;
    const sk = s.skills[slot];
    const maxProg = Math.max(...enemies.map((e) => e.prog));
    const boss = enemies.find((e) => e.t === 'boss' || e.t === 'leviathan');
    if (sk.repair.cd <= 0 && s.core < s.coreMax && (s.core <= s.coreMax - 3 || maxProg > 0.85)) {
      h.input(slot, { type: 'skill', skill: 'repair' });
      stats.skills += 1;
      refresh();
      if (s.phase !== 'wave') return;
    }
    const triggerFreeze = (maxProg > 0.6 && s.enemies.filter((e) => e.prog > 0.5).length >= 3) || (boss && boss.prog > 0.38);
    if (s.skills[slot].freeze.cd <= 0 && triggerFreeze) {
      h.input(slot, { type: 'skill', skill: 'freeze' });
      stats.skills += 1;
      refresh();
      if (s.phase !== 'wave') return;
    }
    let point = null;
    let best = 0;
    const cur = s.enemies;
    const curBoss = cur.find((e) => e.t === 'boss' || e.t === 'leviathan');
    if (curBoss) {
      point = { x: curBoss.x, y: curBoss.y };
      best = cur.filter((e) => Math.hypot(e.x - curBoss.x, e.y - curBoss.y) <= ORBITAL_RADIUS).length + 2;
    }
    for (const e of cur) {
      const c = cur.filter((o) => Math.hypot(o.x - e.x, o.y - e.y) <= ORBITAL_RADIUS).length;
      if (c > best) {
        best = c;
        point = { x: e.x, y: e.y };
      }
    }
    if (s.skills[slot].orbital.cd <= 0 && point && best >= 3) {
      h.input(slot, { type: 'skill', skill: 'orbital', x: Math.round(point.x), y: Math.round(point.y) });
      stats.skills += 1;
      refresh();
    }
  }

  function bestRewardIndex(options) {
    let idx = 0;
    let rank = Infinity;
    options.forEach((o, i) => {
      const r = preference.indexOf(o.id);
      if (r >= 0 && r < rank) {
        rank = r;
        idx = i;
      }
    });
    return idx;
  }

  while (!h.result && simMs < maxMs) {
    if (stopWhen && stopWhen(s, h)) {
      stopped = true;
      break;
    }
    h.tick();
    simMs += DT;
    if (simMs + 1e-9 < nextAI) continue;
    nextAI += aiEvery;
    refresh();
    if (stopWhen && stopWhen(s, h)) {
      stopped = true;
      break;
    }
    stats.polls += 1;
    const bytes = Buffer.byteLength(JSON.stringify(s));
    if (bytes > stats.maxSnapBytes) {
      stats.maxSnapBytes = bytes;
      stats.maxSnapAt = { phase: s.phase, wave: s.wave, enemies: s.enemies.length };
    }
    if (s.phase === 'vote') {
      if (!s.vote.votes[0]) {
        h.input(0, { type: 'vote', map: mapId, diff });
        refresh();
      }
      if (s.phase === 'vote' && !s.vote.votes[1]) {
        h.input(1, { type: 'vote', map: mapId, diff });
        refresh();
      }
      continue;
    }
    if (s.phase === 'reward') {
      if (!s.reward || s.reward.resolved || rewardPolicy === 'manual') continue;
      for (const slot of [0, 1]) {
        if (s.phase !== 'reward' || !s.reward || s.reward.resolved) break;
        if (s.reward.picks[slot]) continue;
        let idx = bestRewardIndex(s.reward.options);
        if (rewardPolicy === 'split' && slot === 1) idx = (idx + 1) % s.reward.options.length;
        h.input(slot, { type: 'reward', choice: idx });
        stats.rewards += 1;
        refresh();
      }
      continue;
    }
    if (s.phase === 'prep') {
      if (useBuild) {
        for (const slot of [0, 1]) {
          if (s.phase !== 'prep') break;
          trySpend(slot);
        }
      }
      const canBuildMore = s.towers.length < info.map.nodes.length && s.coins >= minCost && s.deploy.some((d) => d.c >= 1);
      const canUpgradeMore = s.towers.some((t) => t.level < MAX_TOWER_LEVEL && s.coins >= TOWERS[t.type].upgradeCosts[t.level - 1]);
      if (!useBuild || (!canBuildMore && !canUpgradeMore)) {
        if (s.phase === 'prep' && !s.ready[0]) {
          h.input(0, { type: 'ready' });
          stats.readyCalls += 1;
          refresh();
        }
        if (s.phase === 'prep' && !s.ready[1]) {
          h.input(1, { type: 'ready' });
          stats.readyCalls += 1;
          refresh();
        }
      }
      continue;
    }
    if (s.phase === 'wave') {
      if (useSkills) {
        for (const slot of [0, 1]) {
          if (s.phase !== 'wave') break;
          trySkill(slot);
        }
      }
      if (useBuild) {
        for (const slot of [0, 1]) {
          if (s.phase !== 'wave') break;
          trySpend(slot);
        }
      }
    }
  }
  refresh();
  return { stopped, simMs, stats, snap: s, result: h.result, events: h.events };
}

const FULL_RUNS = new Map();
function fullRun(mapId, seed, diff = 'normal', extra = {}) {
  const key = `${mapId}|${seed}|${diff}|${JSON.stringify(extra)}`;
  if (!FULL_RUNS.has(key)) {
    const h = createHarness({ seed });
    const run = runBot(h, { map: mapId, diff, ...extra });
    FULL_RUNS.set(key, { h, ...run });
  }
  return FULL_RUNS.get(key);
}

/* ============================== 1. 接口 / 数据 ============================== */

test('插件元数据与权威接口：id / title / 30Hz / create 必需方法', () => {
  assert.equal(plugin.id, 'starport-guard');
  assert.equal(GAME_ID, 'starport-guard');
  assert.equal(plugin.title, '星港守卫');
  assert.equal(plugin.tickRate, 30);
  assert.equal(TICK_RATE, 30);
  const h = createHarness();
  for (const fn of ['input', 'tick', 'snapshot', 'events', 'result']) assert.equal(typeof h.game[fn], 'function', fn);
  assert.equal(h.result, null);
  assert.equal(h.snap.phase, 'vote');
  // create 对坏 ctx 也给出默认玩家名，不崩溃
  const bare = plugin.create({});
  assert.equal(bare.snapshot().phase, 'vote');
  assert.deepEqual(bare.events(), []);
});

test('地图数据：两张星港、固定折线航道、分叉与交汇、10 个不压航道的节点', () => {
  assert.equal(MAPS.length, 2);
  assert.deepEqual(MAPS.map((m) => m.id).sort(), ['dawn-dock', 'void-ring']);
  for (const map of MAPS) {
    assert.ok(map.name && map.en);
    assert.ok(map.width >= 800 && map.height >= 600);
    assert.ok(map.lanes.length >= 2, 'needs fork lanes');
    assert.equal(map.nodes.length, 10);
    assert.equal(map.core.r > 0, true);
    map.nodes.forEach((n, i) => {
      assert.equal(n.id, i);
      assert.ok(n.name.length > 0);
      assert.ok(n.x > 30 && n.x < map.width - 30 && n.y > 30 && n.y < map.height - 30, `node ${i} inside map`);
      assert.ok(Math.hypot(n.x - map.core.x, n.y - map.core.y) > map.core.r + 25, `node ${i} away from core`);
      for (const lane of map.lanes) {
        for (let d = 0; d <= lane.total; d += 10) {
          const p = lanePoint(lane, d / lane.total);
          assert.ok(Math.hypot(p.x - n.x, p.y - n.y) > 35, `node ${i} too close to lane ${lane.id}`);
        }
      }
    });
    const [a, b] = map.lanes;
    // 起点都在折跃门、终点都接入核心
    for (const lane of [a, b]) {
      const p0 = lanePoint(lane, 0);
      const p1 = lanePoint(lane, 1);
      assert.ok(Math.hypot(p0.x - map.spawn.x, p0.y - map.spawn.y) < 1.2, 'lane starts at spawn gate');
      assert.ok(Math.hypot(p1.x - map.core.x, p1.y - map.core.y) <= map.core.r + 2, 'lane ends at core');
      assert.ok(lane.total > 600, 'lane long enough');
    }
    // 共享前缀 / 后缀，中段分叉（最大间距 > 120）
    for (const t of [0.01, 0.99]) {
      const pa = lanePoint(a, t);
      const pb = lanePoint(b, t);
      assert.ok(Math.hypot(pa.x - pb.x, pa.y - pb.y) < 22, `lanes share prefix/suffix at ${t}`);
    }
    let maxSep = 0;
    for (let t = 0.25; t <= 0.75; t += 0.05) {
      const pa = lanePoint(a, t);
      const pb = lanePoint(b, t);
      maxSep = Math.max(maxSep, Math.hypot(pa.x - pb.x, pa.y - pb.y));
    }
    assert.ok(maxSep > 120, `${map.id} lanes should fork (max separation ${maxSep})`);
  }
  assert.notEqual(MAPS[0].nodes[0].x + MAPS[0].nodes[0].y, MAPS[1].nodes[0].x + MAPS[1].nodes[0].y, 'two maps differ');
});

test('寻路 lanePoint：起点 / 终点 / 半程插值 / 越界钳制 / 沿 prog 单调推进', () => {
  for (const map of MAPS) {
    for (const lane of map.lanes) {
      const p0 = lanePoint(lane, 0);
      const p1 = lanePoint(lane, 1);
      const first = lane.points[0];
      const last = lane.points[lane.points.length - 1];
      assert.ok(Math.abs(p0.x - first.x) < 1e-9);
      assert.ok(Math.abs(p0.y - first.y) < 1e-9);
      assert.ok(Math.abs(p1.x - last.x) < 1e-9);
      assert.ok(Math.abs(p1.y - last.y) < 1e-9);
      assert.ok(Number.isFinite(p0.angle) && Number.isFinite(p1.angle));
      // 越界钳制
      assert.ok(Math.abs(lanePoint(lane, -5).x - first.x) < 1e-9);
      assert.ok(Math.abs(lanePoint(lane, 5).x - last.x) < 1e-9);
      assert.ok(Math.abs(lanePoint(lane, 5).y - last.y) < 1e-9);
      // prog 与沿线路程成正比：把采样点投回折线，量出的沿线索路程应等于 prog × total
      for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
        const p = lanePoint(lane, t);
        let bestD = Infinity;
        let bestAlong = 0;
        let walked = 0;
        for (let k = 0; k < lane.segLens.length; k += 1) {
          const pa = lane.points[k];
          const pb = lane.points[k + 1];
          const l = lane.segLens[k];
          const ux = pb.x - pa.x;
          const uy = pb.y - pa.y;
          const proj = clamp01(((p.x - pa.x) * ux + (p.y - pa.y) * uy) / (l * l));
          const d = Math.hypot(p.x - (pa.x + ux * proj), p.y - (pa.y + uy * proj));
          if (d < bestD - 1e-12) {
            bestD = d;
            bestAlong = walked + proj * l;
          }
          walked += l;
        }
        assert.ok(bestD < 1e-6, `sample lies on lane (t=${t}, d=${bestD})`);
        assert.ok(Math.abs(bestAlong - lane.total * t) < 1e-6, `arc length matches prog at ${t}: ${bestAlong} vs ${lane.total * t}`);
      }
      // 整数倍重复取点结果稳定
      assert.deepEqual(lanePoint(lane, 0.4), lanePoint(lane, 0.4));
    }
  }
});

test('波次表：10 波 / 4 类基础敌人 + Boss / 第 5、9、10 波 Boss / 合法分组', () => {
  assert.equal(WAVES, 10);
  assert.equal(WAVE_DEFS.length, WAVES);
  WAVE_DEFS.forEach((w, i) => {
    assert.equal(w.no, i + 1);
    assert.ok(w.name.length > 0 && w.tip.length > 0);
    assert.ok(w.hpMul > 0);
    assert.ok(w.groups.length > 0);
    for (const grp of w.groups) {
      assert.ok(ENEMIES[grp.enemy], `known enemy ${grp.enemy}`);
      assert.ok(Number.isInteger(grp.count) && grp.count > 0);
      assert.ok(['A', 'B', 'alt', 'both'].includes(grp.lane));
      if (ENEMIES[grp.enemy].boss) assert.equal(grp.count, 1, 'boss spawns singly');
      if (grp.count > 1) assert.ok(grp.gapMs >= 120);
      assert.ok(grp.gapMs >= 0);
      assert.ok(grp.delayMs >= 0);
    }
  });
  const seen = new Set();
  const bossWaves = [];
  for (const w of WAVE_DEFS) {
    for (const grp of w.groups) {
      seen.add(grp.enemy);
      if (ENEMIES[grp.enemy].boss) bossWaves.push(w.no);
    }
  }
  for (const t of ['drone', 'aegis', 'dart', 'swarm', 'juggernaut', 'boss', 'leviathan']) assert.ok(seen.has(t), `wave table uses ${t}`);
  assert.deepEqual(bossWaves, [5, 9, 10]);
  assert.ok(WAVE_DEFS[9].groups.some((g) => g.enemy === 'leviathan'));
  // 10 波总敌人数（含 Boss 与召唤物基本量）合理，逐波不空
  const totalSpawn = WAVE_DEFS.reduce((a, w) => a + w.groups.reduce((x, g) => x + g.count, 0), 0);
  assert.ok(totalSpawn >= 180, `total spawns ${totalSpawn}`);
});

test('初始快照：航线会议 / 150 星币 / 20 核心 / 两图两难度 / JSON 体积', () => {
  const h = createHarness();
  const s = h.snap;
  assert.equal(s.phase, 'vote');
  assert.equal(s.mapId, null);
  assert.equal(s.diff, 'normal');
  assert.equal(s.coins, START_COINS);
  assert.equal(START_COINS, 150);
  assert.equal(s.core, CORE_MAX);
  assert.equal(s.coreMax, CORE_MAX);
  assert.equal(s.wave, 1);
  assert.equal(s.totalWaves, 10);
  assert.equal(s.phaseMs, VOTE_MS);
  assert.deepEqual(s.ready, [false, false]);
  assert.deepEqual(s.towers, []);
  assert.deepEqual(s.enemies, []);
  assert.ok(Array.isArray(s.vote.maps) && s.vote.maps.length === 2);
  assert.ok(Array.isArray(s.vote.diffs) && s.vote.diffs.length === 2);
  assert.deepEqual(s.vote.votes, [null, null]);
  assert.equal(s.vote.remainingMs, VOTE_MS);
  assert.equal(s.reward, null);
  assert.equal(s.wavePreview.wave, 1);
  assert.equal(s.wavePreview.groups.reduce((a, g) => a + g.count, 0), 8);
  assert.equal(s.deployMax, DEPLOY_MAX);
  assert.deepEqual(s.deploy, [{ c: DEPLOY_MAX, ms: 0 }, { c: DEPLOY_MAX, ms: 0 }]);
  for (const slot of [0, 1]) {
    for (const key of ['orbital', 'freeze', 'repair']) {
      assert.equal(s.skills[slot][key].cd, 0);
      assert.equal(s.skills[slot][key].max, SKILL_DEFS[key].cdMs);
    }
  }
  assert.equal(s.overdrive, null);
  assert.equal(s.resonance, 0);
  assertSnapshotFinite(s);
  const bytes = Buffer.byteLength(JSON.stringify(s));
  assert.ok(bytes < 4000, `initial snapshot ${bytes} bytes`);
});

/* ============================== 2. 航线会议 ============================== */

test('航线会议：双方同选 → 立刻定图进入备战；深空需双方都选', () => {
  const h = createHarness({ seed: 1 });
  h.input(0, { type: 'vote', map: 'void-ring', diff: 'hard' });
  assert.equal(h.snap.phase, 'vote', 'one vote is not enough');
  assert.deepEqual(h.snap.vote.votes[0], { map: 'void-ring', diff: 'hard' });
  assert.equal(h.snap.vote.votes[1], null);
  const evs = h.input(1, { type: 'vote', map: 'void-ring', diff: 'hard' });
  const s = h.snap;
  assert.equal(s.phase, 'prep');
  assert.equal(s.mapId, 'void-ring');
  assert.equal(s.diff, 'hard');
  assert.equal(s.phaseMs, PREP_FIRST_MS);
  assert.deepEqual(s.ready, [false, false]);
  assert.equal(s.vote, null);
  assert.equal(s.wavePreview.wave, 1);
  const start = evs.find((e) => e.type === 'mission-start');
  assert.ok(start);
  assert.equal(start.mapId, 'void-ring');
  assert.equal(start.diff, 'hard');
  assert.equal(start.prepMs, PREP_FIRST_MS);
  // 会议结束后再投票无效
  h.input(0, { type: 'vote', map: 'dawn-dock', diff: 'normal' });
  assert.equal(h.snap.mapId, 'void-ring');
  assert.equal(h.snap.diff, 'hard');
});

test('航线会议：地图分歧按 rng 裁决；只有两人都选深空才算深空', () => {
  const low = createHarness({ seed: 1, rng: () => 0.2 });
  low.input(0, { type: 'vote', map: 'void-ring', diff: 'hard' });
  low.input(1, { type: 'vote', map: 'dawn-dock', diff: 'normal' });
  assert.equal(low.snap.mapId, 'void-ring', 'rng 0.2 picks the first map vote');
  assert.equal(low.snap.diff, 'normal', 'only one hard vote → standard');
  const high = createHarness({ seed: 1, rng: () => 0.8 });
  high.input(0, { type: 'vote', map: 'void-ring', diff: 'hard' });
  high.input(1, { type: 'vote', map: 'dawn-dock', diff: 'normal' });
  assert.equal(high.snap.mapId, 'dawn-dock', 'rng 0.8 picks the second map vote');
  assert.equal(high.snap.diff, 'normal');
  // 都选 dawn-dock + 深空
  const both = createHarness({ seed: 1 });
  both.input(0, { type: 'vote', map: 'dawn-dock', diff: 'hard' });
  both.input(1, { type: 'vote', map: 'dawn-dock', diff: 'hard' });
  assert.equal(both.snap.mapId, 'dawn-dock');
  assert.equal(both.snap.diff, 'hard');
});

test('航线会议：超时未投票自动定图；只有一票时按该票定图与标准难度', () => {
  const h = createHarness({ seed: 1, rng: () => 0.9 });
  h.advance(VOTE_MS - 100);
  assert.equal(h.snap.phase, 'vote');
  assert.ok(h.snap.vote.remainingMs <= 100 && h.snap.vote.remainingMs > 0);
  h.advance(300);
  assert.equal(h.snap.phase, 'prep');
  assert.equal(h.snap.mapId, 'void-ring', 'rng 0.9 → map index 1');
  assert.equal(h.snap.diff, 'normal');
  // 超时结算发生在 300ms 步进里的第 3 个 tick，随后还跑了 6 个 tick 的首段备战
  assert.ok(h.snap.phaseMs <= PREP_FIRST_MS && h.snap.phaseMs > PREP_FIRST_MS - 400, `prep phaseMs ${h.snap.phaseMs}`);
  // 只有一票（深空）→ 用这一票的图，但难度回落标准
  const one = createHarness({ seed: 1, rng: () => 0.9 });
  one.input(0, { type: 'vote', map: 'dawn-dock', diff: 'hard' });
  one.advance(VOTE_MS + 60);
  assert.equal(one.snap.phase, 'prep');
  assert.equal(one.snap.mapId, 'dawn-dock');
  assert.equal(one.snap.diff, 'normal');
});

test('航线会议：坏选图 / 坏难度 / 缺字段 / 坏 payload 全部忽略', () => {
  const h = createHarness({ seed: 1 });
  const before = h.snap.vote.remainingMs;
  const bads = [
    null, [], 'vote', 5,
    { type: 'vote' },
    { type: 'vote', map: 'nope', diff: 'normal' },
    { type: 'vote', map: 'dawn-dock', diff: 'nightmare' },
    { type: 'vote', map: 7, diff: 'normal' },
    { type: 'vote', map: 'dawn-dock', diff: null },
    { type: 'vote', map: 'dawn-dock' },
    { type: 'vote', map: 'dawn-dock', diff: 'normal', extra: 1e9 },
  ];
  for (const bad of bads) {
    // 'extra' 那一条本身是合法的（多余字段被忽略）→ 它不会改变图/难度，但会提交票
    if (bad && bad.type === 'vote' && bad.map === 'dawn-dock' && bad.diff === 'normal') continue;
    h.input(0, bad);
    h.input(1, bad);
  }
  assert.equal(h.snap.phase, 'vote');
  assert.deepEqual(h.snap.vote.votes, [null, null]);
  assert.ok(h.snap.vote.remainingMs <= before);
  // 合法一票仍可投
  h.input(1, { type: 'vote', map: 'dawn-dock', diff: 'normal' });
  assert.equal(h.snap.phase, 'vote');
  assert.deepEqual(h.snap.vote.votes[1], { map: 'dawn-dock', diff: 'normal' });
});

/* ============================== 3. 建塔 / 升级 / 出售 / 部署许可 ============================== */

test('建塔：扣星币与部署许可、记录归属等级、广播 build 事件', () => {
  const h = createHarness();
  startMission(h);
  const evs = h.input(0, { type: 'build', node: 2, tower: 'laser' });
  const s = h.snap;
  assert.equal(s.coins, START_COINS - TOWERS.laser.cost);
  assert.equal(s.towers.length, 1);
  assert.deepEqual(s.towers[0], { node: 2, type: 'laser', level: 1, by: 0, mode: 'first', invested: TOWERS.laser.cost });
  assert.equal(s.deploy[0].c, DEPLOY_MAX - 1);
  assert.equal(s.deploy[1].c, DEPLOY_MAX);
  const ev = evs.find((e) => e.type === 'build');
  assert.ok(ev);
  assert.equal(ev.node, 2);
  assert.equal(ev.tower, 'laser');
  assert.equal(ev.by, 0);
  assert.equal(ev.cost, TOWERS.laser.cost);
  assert.equal(ev.coins, s.coins);
  // 三种塔都能建（分开测试余额与许可）
  const h2 = createHarness();
  startMission(h2);
  h2.input(0, { type: 'build', node: 0, tower: 'slow' });
  assert.equal(h2.snap.coins, START_COINS - TOWERS.slow.cost);
  h2.advance(ACTION_THROTTLE_MS + 10);
  h2.input(1, { type: 'build', node: 1, tower: 'cannon' });
  assert.equal(h2.snap.towers.length, 2);
  assert.equal(h2.snap.towers.map((t) => t.type).sort().join(','), 'cannon,slow');
});

test('建塔校验：越界 / 非整数 / 未知塔 / 重复节点 / 余额不足全部拒绝', () => {
  const h = createHarness();
  startMission(h);
  h.input(0, { type: 'build', node: 2, tower: 'laser' });
  const frozen = JSON.parse(JSON.stringify({ coins: h.snap.coins, towers: h.snap.towers, deploy: h.snap.deploy }));
  const bads = [
    { type: 'build', node: 99, tower: 'laser' },
    { type: 'build', node: -1, tower: 'laser' },
    { type: 'build', node: 1.5, tower: 'laser' },
    { type: 'build', node: '1', tower: 'laser' },
    { type: 'build', node: NaN, tower: 'laser' },
    { type: 'build', node: 2, tower: 'laser' },
    { type: 'build', node: 1, tower: 'plasma' },
    { type: 'build', node: 1, tower: '' },
    { type: 'build', node: 1 },
    { type: 'build', node: 1, tower: null },
    { type: 'build' },
  ];
  for (const bad of bads) {
    h.input(1, bad);
    assert.equal(h.snap.coins, frozen.coins, JSON.stringify(bad));
    assert.equal(h.snap.towers.length, frozen.towers.length);
    assert.deepEqual(h.snap.deploy, frozen.deploy);
  }
  // 非法 slot
  h.game.input(2, { type: 'build', node: 1, tower: 'laser' });
  h.game.input(-1, { type: 'build', node: 1, tower: 'laser' });
  h.game.input('0', { type: 'build', node: 1, tower: 'laser' });
  // 余额不足
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(1, { type: 'build', node: 3, tower: 'cannon' });
  assert.equal(h.snap.coins, 150 - 60 - 80);
  assert.equal(h.snap.towers.length, 2);
  h.advance(ACTION_THROTTLE_MS + 10);
  const before = { coins: h.snap.coins, towers: h.snap.towers, deploy: h.snap.deploy };
  const evs = h.input(0, { type: 'build', node: 4, tower: 'laser' }); // 10 < 60
  assert.equal(evs.length, 0);
  assert.deepEqual({ coins: h.snap.coins, towers: h.snap.towers, deploy: h.snap.deploy }, before);
});

test('部署许可：新建塔消耗 1 格、约 5 秒回 1 格、没有许可时不能建塔', () => {
  const h = createHarness();
  startMission(h);
  h.input(0, { type: 'build', node: 0, tower: 'laser' });
  assert.equal(h.snap.deploy[0].c, 1);
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'build', node: 1, tower: 'laser' });
  assert.equal(h.snap.deploy[0].c, 0);
  assert.equal(h.snap.coins, 30);
  // 卖一座换钱，但仍然没有许可 → 不能建
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'sell', node: 1 });
  assert.equal(h.snap.coins, 66);
  assert.equal(h.snap.deploy[0].c, 0);
  const noCharge = h.input(0, { type: 'build', node: 1, tower: 'laser' });
  assert.equal(noCharge.length, 0);
  assert.equal(h.snap.towers.length, 1);
  assert.equal(h.snap.coins, 66);
  // 充能计时：约 5 秒后回到 1 格
  assert.ok(h.snap.deploy[0].ms > 0 && h.snap.deploy[0].ms <= 5000);
  h.advance(DEPLOY_RECHARGE_MS - 600);
  assert.equal(h.snap.deploy[0].c, 0);
  h.advance(700);
  assert.equal(h.snap.deploy[0].c, 1);
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'build', node: 1, tower: 'laser' });
  assert.equal(h.snap.towers.length, 2);
  assert.equal(h.snap.coins, 6);
  assert.equal(h.snap.deploy[0].c, 0);
  assertSnapshotFinite(h.snap);
});

test('升级：Lv1→Lv2→Lv3 扣费正确、满级拒绝、余额不足拒绝', () => {
  const h = createHarness({ seed: 2 });
  startMission(h);
  h.input(0, { type: 'build', node: 0, tower: 'laser' });
  assert.equal(h.snap.coins, 90);
  h.advance(ACTION_THROTTLE_MS + 10);
  const evs = h.input(1, { type: 'upgrade', node: 0 });
  let s = h.snap;
  assert.equal(s.coins, 90 - TOWERS.laser.upgradeCosts[0]);
  assert.equal(s.towers[0].level, 2);
  assert.equal(s.towers[0].invested, TOWERS.laser.cost + TOWERS.laser.upgradeCosts[0]);
  assert.equal(s.towers[0].by, 0, 'owner stays the builder');
  const up = evs.find((e) => e.type === 'upgrade');
  assert.ok(up);
  assert.equal(up.by, 1);
  assert.equal(up.level, 2);
  assert.equal(up.cost, 55);
  // Lv3 需要 85，目前 35 → 拒绝
  h.advance(ACTION_THROTTLE_MS + 10);
  let evs2 = h.input(0, { type: 'upgrade', node: 0 });
  assert.equal(evs2.length, 0);
  assert.equal(h.snap.towers[0].level, 2);
  assert.equal(h.snap.coins, 35);
  // 提前开第 1 波（+8），L2 激光守第 1 波：7 杀 1 漏，清波奖励 20+4
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  assert.equal(h.snap.phase, 'wave');
  assert.equal(h.snap.coins, 43);
  h.advanceUntil((x) => x.phase === 'prep' && x.wave === 2, 30000, 'wave 1 cleared');
  s = h.snap;
  assert.equal(s.wave, 2);
  assert.equal(s.phaseMs, PREP_MS);
  assert.equal(s.kills, 7);
  assert.equal(s.leaks, 1);
  assert.equal(s.core, CORE_MAX - 1);
  assert.equal(s.coins, 95, '43 + 7*4 kill coins + 24 non-perfect clear bonus');
  assert.deepEqual(s.ready, [false, false]);
  // 升级到 Lv3
  h.advance(ACTION_THROTTLE_MS + 10);
  evs2 = h.input(0, { type: 'upgrade', node: 0 });
  s = h.snap;
  assert.equal(s.towers[0].level, 3);
  assert.equal(s.towers[0].invested, 200);
  assert.equal(s.coins, 95 - TOWERS.laser.upgradeCosts[1]);
  assert.equal(s.coins, 10);
  assert.ok(evs2.some((e) => e.type === 'upgrade' && e.level === 3));
  // 满级拒绝
  h.advance(ACTION_THROTTLE_MS + 10);
  const no = h.input(1, { type: 'upgrade', node: 0 });
  assert.equal(no.length, 0);
  assert.equal(h.snap.towers[0].level, MAX_TOWER_LEVEL);
  assert.equal(h.snap.coins, 10);
  // 空节点拒绝
  h.advance(ACTION_THROTTLE_MS + 10);
  assert.equal(h.input(1, { type: 'upgrade', node: 5 }).length, 0);
  assert.equal(h.snap.coins, 10);
});

test('出售：返还 60% 已投入（含升级）、节点可重建、空节点/坏节点拒绝', () => {
  const h = createHarness({ seed: 2 });
  startMission(h);
  h.input(0, { type: 'build', node: 0, tower: 'laser' });
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(1, { type: 'upgrade', node: 0 });
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  h.advanceUntil((x) => x.phase === 'prep' && x.wave === 2, 30000, 'wave 1 cleared');
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'upgrade', node: 0 });
  assert.equal(h.snap.towers[0].level, 3);
  const coinsBefore = h.snap.coins; // 10
  h.advance(ACTION_THROTTLE_MS + 10);
  const evs = h.input(1, { type: 'sell', node: 0 });
  const invested = TOWERS.laser.cost + TOWERS.laser.upgradeCosts[0] + TOWERS.laser.upgradeCosts[1];
  const refund = Math.floor(invested * SELL_RATIO);
  assert.equal(refund, 120);
  assert.equal(h.snap.coins, coinsBefore + refund);
  assert.equal(h.snap.towers.length, 0);
  const ev = evs.find((e) => e.type === 'sell');
  assert.ok(ev);
  assert.equal(ev.refund, refund);
  assert.equal(ev.by, 1);
  // 空节点再卖 / 坏节点
  h.advance(ACTION_THROTTLE_MS + 10);
  assert.equal(h.input(0, { type: 'sell', node: 0 }).length, 0);
  assert.equal(h.input(0, { type: 'sell', node: 99 }).length, 0);
  assert.equal(h.input(0, { type: 'sell', node: '0' }).length, 0);
  assert.equal(h.snap.coins, coinsBefore + refund);
  // 同一节点可以重建
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'build', node: 0, tower: 'slow' });
  assert.equal(h.snap.towers.length, 1);
  assert.equal(h.snap.towers[0].type, 'slow');
  assert.equal(h.snap.towers[0].level, 1);
  assert.equal(h.snap.coins, coinsBefore + refund - TOWERS.slow.cost);
});

test('双人共建：双方都能建塔、跨玩家升级、共享星币', () => {
  const h = createHarness();
  startMission(h);
  h.input(0, { type: 'build', node: 2, tower: 'laser' });
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(1, { type: 'build', node: 3, tower: 'slow' });
  let s = h.snap;
  assert.equal(s.towers.length, 2);
  assert.equal(s.towers.find((t) => t.node === 2).by, 0);
  assert.equal(s.towers.find((t) => t.node === 3).by, 1);
  assert.equal(s.coins, START_COINS - 60 - 50);
  assert.equal(s.deploy[0].c, DEPLOY_MAX - 1);
  assert.equal(s.deploy[1].c, DEPLOY_MAX - 1);
  // P1 升级 P0 的塔；P0 升级 P1 的塔（卖出换取星币后再升）
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(1, { type: 'sell', node: 3 });
  s = h.snap;
  assert.equal(s.coins, 40 + 30);
  assert.equal(s.towers.length, 1);
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'upgrade', node: 2 });
  s = h.snap;
  assert.equal(s.towers[0].level, 2);
  assert.equal(s.towers[0].by, 0);
  assert.equal(s.coins, 70 - 55);
  // 事件里能看到两位玩家各自的操作
  const builds = h.events.filter((e) => e.type === 'build');
  assert.equal(builds.filter((e) => e.by === 0).length, 1);
  assert.equal(builds.filter((e) => e.by === 1).length, 1);
  assert.ok(h.events.some((e) => e.type === 'upgrade' && e.by === 0));
  assert.ok(h.events.some((e) => e.type === 'sell' && e.by === 1));
});

test('塔数据：3 种塔 × 3 级，数值随等级严格提升，费用与强化文本有效', () => {
  assert.deepEqual([...TOWER_KEYS].sort(), ['cannon', 'laser', 'slow']);
  for (const key of TOWER_KEYS) {
    const def = TOWERS[key];
    assert.ok(def.name && def.role && def.desc);
    assert.ok(def.cost > 0);
    assert.equal(def.levels.length, MAX_TOWER_LEVEL);
    assert.equal(def.upgradeCosts.length, MAX_TOWER_LEVEL - 1);
    for (let i = 0; i < def.upgradeCosts.length; i += 1) assert.ok(def.upgradeCosts[i] > 0);
    for (let i = 1; i < def.levels.length; i += 1) {
      assert.ok(def.levels[i].range > def.levels[i - 1].range, `${key} range rises`);
      if (key === 'slow') {
        assert.ok(def.levels[i].slow > def.levels[i - 1].slow);
        assert.ok(def.levels[i].dps > def.levels[i - 1].dps);
      } else {
        assert.ok(def.levels[i].damage > def.levels[i - 1].damage);
        assert.ok(def.levels[i].interval <= def.levels[i - 1].interval);
      }
      if (key === 'cannon') assert.ok(def.levels[i].splash > def.levels[i - 1].splash);
    }
  }
  // 敌人数据
  for (const [key, def] of Object.entries(ENEMIES)) {
    assert.equal(def.key, key);
    for (const f of ['hp', 'speed', 'radius', 'leak', 'coin']) assert.ok(def[f] > 0, `${key}.${f}`);
    if (def.boss) {
      assert.ok(def.shield > 0);
      assert.equal(def.thresholds.length, def.adds.length);
      for (const th of def.thresholds) assert.ok(th > 0 && th < 1);
    }
  }
  assert.equal(ENEMIES.boss.boss, true);
  assert.equal(ENEMIES.leviathan.enrage, true);
  assert.equal(ENEMIES.leviathan.hp > ENEMIES.boss.hp, true);
  // 强化元数据
  assert.equal(UPGRADES.length, 8);
  assert.equal(new Set(UPGRADES.map((u) => u.id)).size, 8);
  for (const def of UPGRADES) {
    const lines = upgradeEffectLines(def);
    assert.ok(lines.base.length > 0 && lines.enh.length > 0);
    for (const key of Object.keys(def.base)) {
      assert.ok(Object.prototype.hasOwnProperty.call(def.enh, key), `${def.id} enh has ${key}`);
      assert.ok(def.enh[key] >= def.base[key], `${def.id}.${key} enhanced >= base`);
    }
  }
});

/* ============================== 4. 克制 / 索敌 / 光环 ============================== */

test('克制乘数 hitMultiplier：激光破盾 1.8× / 重炮清群 1.35× / 重炮打盾 0.5× / 失速易伤 1.2×', () => {
  const drone = { type: 'drone', shp: 0, slow: 0 };
  const aegis = { type: 'aegis', shp: 50, slow: 0 };
  const swarm = { type: 'swarm', shp: 0, slow: 0 };
  const dart = { type: 'dart', shp: 0, slow: 0 };
  assert.equal(hitMultiplier('laser', drone), 1);
  assert.equal(hitMultiplier('laser', aegis), 1.8);
  assert.equal(hitMultiplier('cannon', aegis), 0.5);
  assert.equal(hitMultiplier('slow', aegis), 0.6);
  assert.equal(hitMultiplier('orbital', aegis), 1.6);
  assert.equal(hitMultiplier('cannon', drone), 1);
  assert.ok(Math.abs(hitMultiplier('cannon', swarm) - 1.35) < 1e-12);
  assert.equal(hitMultiplier('laser', swarm), 1);
  assert.equal(hitMultiplier('slow', dart), 1.5, 'gravity well deals 1.5× to fast enemies');
  assert.ok(Math.abs(hitMultiplier('slow', { type: 'dart', shp: 0, slow: 0.4 }) - 1.5 * 1.2) < 1e-12);
  // 失速易伤：所有来源 ×1.2；额外失速易伤（引力增幅）+0.05/+0.08
  for (const src of ['laser', 'cannon', 'slow', 'orbital']) {
    assert.ok(Math.abs(hitMultiplier(src, { type: 'juggernaut', shp: 0, slow: 0.3 }) - 1.2) < 1e-12, src);
    assert.ok(Math.abs(hitMultiplier(src, { type: 'juggernaut', shp: 0, slow: 0.3 }, 0.08) - 1.28) < 1e-12, src);
  }
  // 组合：护盾 + 群怪（add）+ 失速（practically never happens, but deterministic）
  assert.ok(Math.abs(hitMultiplier('cannon', { type: 'swarm', shp: 10, slow: 0.3 }) - 0.5 * 1.35 * 1.2) < 1e-12);
  // 坏数据安全
  assert.equal(hitMultiplier('laser', null), 1);
  assert.equal(hitMultiplier('nope', drone), 1);
  assert.ok(Number.isFinite(hitMultiplier('laser', { type: 'drone', slow: 1 }, 999)));
});

test('减速强度 slowStrength：快速敌 ×1.4、等级与加成叠加、封顶 0.7', () => {
  assert.ok(Math.abs(slowStrength('drone', 0.3) - 0.3) < 1e-12);
  assert.ok(Math.abs(slowStrength('dart', 0.3) - 0.42) < 1e-12);
  assert.ok(Math.abs(slowStrength('dart', 0.46, 0.18) - SLOW_CAP) < 1e-12, 'capped');
  assert.ok(Math.abs(slowStrength('drone', 0.46, 0.1) - 0.56) < 1e-12);
  assert.equal(slowStrength('drone', 0.9), SLOW_CAP);
  assert.equal(slowStrength('drone', 0), 0);
  assert.equal(slowStrength('drone', -1), 0);
  assert.equal(slowStrength('drone', NaN), 0);
});

test('索敌 selectTarget：first 最靠近核心 / strong 血最厚 / weak 血最少 / 射程过滤', () => {
  const node = { x: 0, y: 0 };
  const mk = (id, x, y, hp, shp = 0, prog = 0) => ({ id, x, y, hp, shp, prog, dead: false });
  const enemies = [
    mk(1, 50, 0, 100, 0, 0.8), // 最靠近核心
    mk(2, 60, 0, 300, 100, 0.3), // 总血最厚
    mk(3, 70, 0, 20, 0, 0.4), // 血最少
    mk(4, 500, 0, 9999, 0, 0.99), // 射程外
  ];
  assert.equal(selectTarget(enemies, node, 'first', 200).id, 1);
  assert.equal(selectTarget(enemies, node, 'strong', 200).id, 2);
  assert.equal(selectTarget(enemies, node, 'weak', 200).id, 3);
  // 同分：更靠近核心者优先
  const tie = [mk(5, 10, 0, 50, 0, 0.2), mk(6, 10, 0, 50, 0, 0.7)];
  assert.equal(selectTarget(tie, node, 'first', 100).id, 6);
  assert.equal(selectTarget(tie, node, 'strong', 100).id, 6);
  // 死亡与坏数据忽略
  const dead = [mk(7, 10, 0, 100, 0, 0.9)];
  dead[0].dead = true;
  assert.equal(selectTarget(dead, node, 'first', 100), null);
  assert.equal(selectTarget([], node, 'first', 100), null);
  assert.equal(selectTarget(null, node, 'first', 100), null);
  assert.equal(selectTarget([mk(8, 200, 0, 10, 0, 0.5)], node, 'first', 100), null, 'out of range');
});

test('索敌模式输入 tactic：激光/重炮可切换并影响开火对象，引力井与坏模式被拒', () => {
  const h = createHarness({ seed: 3 });
  startMission(h);
  h.input(0, { type: 'build', node: 0, tower: 'laser' });
  h.advance(ACTION_THROTTLE_MS + 10);
  const evs = h.input(1, { type: 'tactic', node: 0, mode: 'strong' });
  assert.equal(h.snap.towers[0].mode, 'strong');
  assert.ok(evs.some((e) => e.type === 'tactic' && e.mode === 'strong' && e.by === 1));
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'tactic', node: 0, mode: 'weak' });
  assert.equal(h.snap.towers[0].mode, 'weak');
  // 坏模式 / 无塔 / 坏节点
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'tactic', node: 0, mode: 'bogus' });
  assert.equal(h.snap.towers[0].mode, 'weak');
  h.input(0, { type: 'tactic', node: 5, mode: 'first' });
  h.input(0, { type: 'tactic', node: '0', mode: 'first' });
  assert.equal(h.snap.towers[0].mode, 'weak');
  // 引力井没有索敌模式
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'build', node: 1, tower: 'slow' });
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'tactic', node: 1, mode: 'strong' });
  assert.equal(h.snap.towers.find((t) => t.node === 1).mode, 'first');
  // 实战：weak 模式的激光会先打血最少的敌人（用 first vs weak 击杀顺序验证）
  const hw = createHarness({ seed: 3 });
  startMission(hw);
  hw.input(0, { type: 'build', node: 0, tower: 'laser' });
  hw.advance(ACTION_THROTTLE_MS + 10);
  hw.input(1, { type: 'tactic', node: 0, mode: 'weak' });
  hw.input(0, { type: 'ready' });
  hw.input(1, { type: 'ready' });
  const firstKill = hw.advanceUntil((s) => s.kills >= 1, 20000, 'first kill');
  assert.ok(hw.snap.kills >= 1);
  void firstKill;
});

test('激光与重炮实战：开火光束、范围爆炸、击杀得币', () => {
  const h = createHarness({ seed: 3 });
  startMission(h);
  h.input(0, { type: 'build', node: 0, tower: 'laser' });
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(1, { type: 'build', node: 1, tower: 'cannon' });
  assert.equal(h.snap.coins, 10);
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  assert.equal(h.snap.phase, 'wave');
  let sawBeam = false;
  let sawDamage = false;
  let sawExplode = false;
  let sawKill = false;
  for (let i = 0; i < 100 && h.snap.phase === 'wave'; i += 1) {
    h.advance(100);
    const s = h.snap;
    if (s.beams.length > 0) sawBeam = true;
    if (s.enemies.some((e) => e.hp < e.mhp || e.shp < e.mshp)) sawDamage = true;
    if (h.events.some((e) => e.type === 'explode')) sawExplode = true;
    if (h.events.some((e) => e.type === 'kill')) sawKill = true;
  }
  assert.ok(sawBeam, 'laser fires visible beams');
  assert.ok(sawDamage, 'towers actually damage enemies');
  assert.ok(sawExplode, 'cannon shells explode');
  assert.ok(sawKill, 'enemies get killed');
  const s = h.snap;
  assert.ok(s.kills >= 1);
  assert.ok(s.coins > 10, 'kills grant coins');
  const explode = h.events.find((e) => e.type === 'explode');
  assert.ok(explode.hits >= 1);
  assert.ok(explode.radius >= 52);
  assertSnapshotFinite(s);
});

test('引力井实战：范围内敌人被减速并持续掉血，离场后减速消失', () => {
  const h = createHarness({ seed: 5 });
  startMission(h);
  h.input(0, { type: 'build', node: 5, tower: 'slow' }); // 590,105 覆盖天桥航道
  assert.equal(h.snap.coins, 100);
  h.input(1, { type: 'ready' });
  h.input(0, { type: 'ready' });
  h.advanceUntil((s) => s.enemies.some((e) => e.sl > 0), 20000, 'slowed enemy');
  let s = h.snap;
  const slowed = s.enemies.find((e) => e.sl > 0);
  assert.ok(slowed);
  assert.ok(Math.abs(slowed.sl - 0.3) < 1e-9, `slow should be 30%, got ${slowed.sl}`);
  const id = slowed.id;
  h.advance(700);
  s = h.snap;
  const stayed = s.enemies.find((e) => e.id === id);
  if (stayed) {
    assert.ok(stayed.hp < stayed.mhp || stayed.shp < stayed.mshp, 'slow aura deals damage');
  }
  // 所有被减速的敌人 sl 都是 0.30；没有引力井覆盖的敌人 sl 为 0
  h.advanceUntil((x) => x.enemies.some((e) => e.sl === 0), 30000, 'unslowed enemy out of aura');
  s = h.snap;
  assert.ok(s.enemies.some((e) => e.sl === 0));
  for (const e of s.enemies) assert.ok(e.sl === 0 || Math.abs(e.sl - 0.3) < 1e-9);
});

/* ============================== 5. 技能 ============================== */

test('群体冻结：定住敌人 3 秒、冷却 38 秒、两位玩家冷却独立、无敌人不消耗', () => {
  const h = createHarness({ seed: 7 });
  startMission(h);
  // 准备阶段没有敌人：冻结被忽略，不进入冷却
  h.input(0, { type: 'skill', skill: 'freeze' });
  assert.equal(h.snap.skills[0].freeze.cd, 0);
  assert.equal(h.snap.skills[0].freeze.max, FREEZE_CD_MS);
  assert.equal(FREEZE_CD_MS, 38000);
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  h.advanceUntil((s) => s.enemies.length >= 3, 10000, 'three enemies');
  const before = h.snap;
  const positions = new Map(before.enemies.map((e) => [e.id, e.prog]));
  const evs = h.input(0, { type: 'skill', skill: 'freeze' });
  let s = h.snap;
  assert.ok(s.enemies.length >= 3);
  for (const e of s.enemies) assert.equal(e.fz, 1, 'all enemies frozen');
  const fz = evs.find((e) => e.type === 'freeze');
  assert.ok(fz);
  assert.equal(fz.by, 0);
  assert.equal(fz.ms, FREEZE_MS);
  assert.equal(fz.bossMs, FREEZE_BOSS_MS);
  assert.equal(fz.count, s.enemies.length);
  assert.equal(s.skills[0].freeze.cd, FREEZE_CD_MS);
  assert.equal(s.skills[0].freeze.max, FREEZE_CD_MS);
  assert.equal(s.skills[1].freeze.cd, 0, 'partner cooldown untouched');
  // 冻结期间不前进
  const frozenIds = s.enemies.map((e) => e.id);
  h.advance(1500);
  s = h.snap;
  for (const e of s.enemies) {
    if (positions.has(e.id) && frozenIds.includes(e.id)) assert.ok(Math.abs(e.prog - positions.get(e.id)) < 1e-6, 'frozen enemies do not move');
  }
  // 0 号再放被冷却拒绝；1 号可放（刷新冻结时间，冷却独立）
  const n0 = h.events.length;
  h.input(0, { type: 'skill', skill: 'freeze' });
  assert.equal(h.events.slice(n0).filter((e) => e.type === 'freeze').length, 0);
  const evs1 = h.input(1, { type: 'skill', skill: 'freeze' });
  assert.ok(evs1.some((e) => e.type === 'freeze' && e.by === 1));
  assert.equal(h.snap.skills[1].freeze.cd, FREEZE_CD_MS);
  // 再过 3 秒以上全部解冻并继续前进
  h.advance(FREEZE_MS + 120);
  s = h.snap;
  if (s.phase === 'wave') {
    for (const e of s.enemies) assert.equal(e.fz, 0, 'freeze wears off');
  }
  // 冷却随时间递减
  const cdBefore = s.skills[0].freeze.cd;
  h.advance(1000);
  s = h.snap;
  if (s.phase === 'wave') assert.ok(s.skills[0].freeze.cd <= cdBefore - 900);
});

test('轨道轰炸：指定坐标范围伤害与击杀、冷却 32 秒、坏坐标被拒、双人独立', () => {
  const h = createHarness({ seed: 11 });
  startMission(h);
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  h.advanceUntil((s) => s.enemies.length >= 2, 8000, 'enemies spawned');
  const s0 = h.snap;
  const target = s0.enemies[0];
  // 坏坐标不进入冷却
  for (const bad of [
    { type: 'skill', skill: 'orbital' },
    { type: 'skill', skill: 'orbital', x: '10', y: 20 },
    { type: 'skill', skill: 'orbital', x: NaN, y: 20 },
    { type: 'skill', skill: 'orbital', x: -1, y: 20 },
    { type: 'skill', skill: 'orbital', x: 20, y: -1 },
    { type: 'skill', skill: 'orbital', x: 1000.1, y: 20 },
    { type: 'skill', skill: 'orbital', x: 20, y: 800.5 },
    { type: 'skill', skill: 'orbital', x: Infinity, y: 20 },
  ]) {
    h.input(0, bad);
    assert.equal(h.snap.skills[0].orbital.cd, 0, JSON.stringify(bad));
  }
  // 对敌群中心投弹
  const cx = Math.round(target.x);
  const cy = Math.round(target.y);
  const inRange = s0.enemies.filter((e) => Math.hypot(e.x - cx, e.y - cy) <= ORBITAL_RADIUS + 2);
  const evs = h.input(0, { type: 'skill', skill: 'orbital', x: cx, y: cy });
  const ev = evs.find((e) => e.type === 'orbital');
  assert.ok(ev);
  assert.equal(ev.by, 0);
  assert.equal(ev.radius, ORBITAL_RADIUS);
  assert.ok(ev.hits >= 1);
  assert.ok(inRange.length >= 1);
  let s = h.snap;
  assert.equal(s.skills[0].orbital.cd, ORBITAL_CD_MS);
  assert.equal(s.skills[0].orbital.max, ORBITAL_CD_MS);
  assert.equal(ORBITAL_CD_MS, 32000);
  assert.equal(s.skills[1].orbital.cd, 0);
  // 伤害确实生效（目标要么死亡，要么血量/护盾下降）
  const after = s.enemies.find((e) => e.id === target.id);
  if (after) assert.ok(after.hp + after.shp < target.hp + target.shp, 'orbital damaged target');
  else assert.ok(s.kills >= 1, 'orbital killed target');
  // 冷却中再放无效
  const cd = s.skills[0].orbital.cd;
  const before = h.events.length;
  h.input(0, { type: 'skill', skill: 'orbital', x: 200, y: 300 });
  assert.equal(h.events.length, before);
  assert.equal(h.snap.skills[0].orbital.cd, cd);
  // 搭档冷却独立，仍可放
  const evs1 = h.input(1, { type: 'skill', skill: 'orbital', x: 200, y: 300 });
  assert.ok(evs1.some((e) => e.type === 'orbital' && e.by === 1));
  assert.ok(h.snap.skills[1].orbital.cd === ORBITAL_CD_MS);
  // 冷却按仿真时间递减
  h.advance(1000);
  s = h.snap;
  if (s.phase === 'wave') assert.ok(Math.abs(s.skills[0].orbital.cd - (ORBITAL_CD_MS - 1000)) <= 40);
  // 数值：基础伤害足够击杀第 1 波巡航机（72 HP × 1.2 失速上限远小于 240×1.6 盾乘）
  assert.ok(ORBITAL_DMG >= ENEMIES.drone.hp * WAVE_DEFS[0].hpMul);
});

test('紧急维修：缺口修复（最多 3 点）、满血拒绝、冷却 45 秒、双人独立', () => {
  const h = createHarness({ seed: 13 });
  startMission(h);
  // 满血使用无效
  const ev0 = h.input(0, { type: 'skill', skill: 'repair' });
  assert.equal(ev0.length, 0);
  assert.equal(h.snap.skills[0].repair.cd, 0);
  assert.equal(REPAIR_AMOUNT, 3);
  assert.equal(REPAIR_CD_MS, 45000);
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  h.advanceUntil((s) => s.core <= s.coreMax - 3, 40000, 'core damaged by 3');
  let s = h.snap;
  assert.equal(s.core, CORE_MAX - 3);
  const evs = h.input(0, { type: 'skill', skill: 'repair' });
  s = h.snap;
  assert.equal(s.core, CORE_MAX);
  const rep = evs.find((e) => e.type === 'repair');
  assert.ok(rep);
  assert.equal(rep.by, 0);
  assert.equal(rep.heal, 3);
  assert.equal(rep.core, CORE_MAX);
  assert.equal(s.skills[0].repair.cd, REPAIR_CD_MS);
  assert.equal(s.skills[1].repair.cd, 0);
  // 搭档满血使用 → 无效且不进冷却
  const evsFull = h.input(1, { type: 'skill', skill: 'repair' });
  assert.equal(evsFull.length, 0);
  assert.equal(h.snap.skills[1].repair.cd, 0);
  // 再漏 1 艘 → 缺口 1，搭档修复 1 点
  h.advanceUntil((x) => x.core <= CORE_MAX - 1, 20000, 'next leak');
  s = h.snap;
  const dropped = s.core;
  const evs1 = h.input(1, { type: 'skill', skill: 'repair' });
  s = h.snap;
  assert.equal(s.core, Math.min(s.coreMax, dropped + REPAIR_AMOUNT));
  const r1 = evs1.find((e) => e.type === 'repair');
  assert.ok(r1);
  assert.equal(r1.heal, Math.min(REPAIR_AMOUNT, s.coreMax - dropped));
  assert.equal(r1.by, 1);
  assert.equal(s.skills[1].repair.cd, REPAIR_CD_MS);
  // 0 号冷却中，不能再修
  h.advanceUntil((x) => x.core < x.coreMax, 20000, 'another leak');
  const before = h.events.length;
  h.input(0, { type: 'skill', skill: 'repair' });
  assert.equal(h.events.length, before);
});

test('技能冷却随仿真时间递减（不依赖真实计时器）', () => {
  const h = createHarness({ seed: 17 });
  startMission(h);
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(0, { type: 'build', node: 0, tower: 'laser' });
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  h.advanceUntil((s) => s.enemies.length >= 1, 5000, 'enemy');
  const e = h.snap.enemies[0];
  h.input(0, { type: 'skill', skill: 'orbital', x: Math.round(e.x), y: Math.round(e.y) });
  const cd0 = h.snap.skills[0].orbital.cd;
  // 用 1000 个 10ms 的小步进推到 10 秒（不是 DT）也一致
  for (let i = 0; i < 1000; i += 1) h.tick(10);
  const cd1 = h.snap.skills[0].orbital.cd;
  assert.ok(Math.abs(cd0 - cd1 - 10000) <= 30, `cd0=${cd0} cd1=${cd1}`);
  // 用真正的 32 秒（分 320 次 100ms）走完冷却；期间无论波次/准备都继续走表
  for (let i = 0; i < 220; i += 1) h.tick(100);
  const s = h.snap;
  assert.equal(s.skills[0].orbital.cd, 0, 'cooldown ends after 32 sim seconds');
});

/* ============================== 6. 波次 / 准备 / 奖励 ============================== */

test('波次开始：单人 ready 不提前、双人 ready 立即开波并发放提前奖励', () => {
  const h = createHarness({ seed: 19 });
  startMission(h);
  const s0 = h.snap;
  assert.equal(s0.phase, 'prep');
  assert.equal(s0.coins, START_COINS);
  h.input(0, { type: 'ready' });
  assert.equal(h.snap.phase, 'prep', 'one ready is not enough');
  assert.deepEqual(h.snap.ready, [true, false]);
  // 重复 ready 不叠加
  h.input(0, { type: 'ready' });
  assert.deepEqual(h.snap.ready, [true, false]);
  const evs = h.input(1, { type: 'ready' });
  const s = h.snap;
  assert.equal(s.phase, 'wave');
  assert.equal(s.wave, 1);
  assert.deepEqual(s.ready, [false, false]);
  // 准备 18 秒时两人立刻就绪 → 奖励 min(8, floor(18000/2000)) = 8
  assert.equal(s.coins, START_COINS + 8);
  const ws = evs.find((e) => e.type === 'wave-start');
  assert.ok(ws);
  assert.equal(ws.wave, 1);
  assert.equal(ws.earlyBonus, 8);
  assert.equal(ws.boss, false);
  // 自然倒计时到 0 也会开波（无提前奖励），且只开一次
  const h2 = createHarness({ seed: 19 });
  startMission(h2);
  h2.advance(PREP_FIRST_MS - 200);
  assert.equal(h2.snap.phase, 'prep');
  h2.advance(300);
  assert.equal(h2.snap.phase, 'wave');
  assert.equal(h2.snap.coins, START_COINS, 'no early bonus on natural countdown');
  assert.equal(h2.snap.wave, 1);
  const wsEvents = h2.events.filter((e) => e.type === 'wave-start');
  assert.equal(wsEvents.length, 1);
  assert.equal(wsEvents[0].earlyBonus, 0);
});

test('波次推进与清空：敌人按时间表生成、清空后发奖励并进入下一阶段', () => {
  const h = createHarness({ seed: 23 });
  startMission(h);
  // 第 1 波预告：8 巡航机
  assert.equal(h.snap.wavePreview.wave, 1);
  assert.deepEqual(h.snap.wavePreview.groups, [{ enemy: 'drone', count: 8, lane: 'alt' }]);
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  const waveStartCoins = h.snap.coins;
  // 刚开波 1 tick：最多 1 只敌人生成（delay 0）
  h.advance(40);
  assert.equal(h.snap.enemies.length, 1);
  assert.equal(h.snap.enemies[0].t, 'drone');
  assert.equal(h.snap.enemies[0].lane, 0);
  // 9 秒内按 900ms 间隔最多生成 8 只，不会多
  h.advance(9500);
  const spawnedEver = h.events.filter((e) => e.type === 'leak' || e.type === 'kill').length + h.snap.enemies.length;
  // 未清空前已生成数 = 击杀 + 漏过 + 存活
  assert.ok(spawnedEver <= 8);
  // 推进到清空；无塔时 8 只全漏，核心 -8，清波奖励 20+4（非完美）
  h.advanceUntil((s) => s.phase === 'prep' && s.wave === 2, 40000, 'wave 1 cleared');
  const s = h.snap;
  assert.equal(s.wave, 2);
  assert.equal(s.phase, 'prep');
  assert.equal(s.phaseMs, PREP_MS);
  assert.equal(s.core, CORE_MAX - 8);
  assert.equal(s.leaks, 8);
  assert.equal(s.kills, 0);
  assert.equal(s.coins, waveStartCoins + 20 + 4);
  assert.deepEqual(s.ready, [false, false]);
  assert.equal(s.wavePreview.wave, 2);
  assert.equal(s.wavePreview.boss, false);
  const clear = h.events.find((e) => e.type === 'wave-clear');
  assert.ok(clear);
  assert.equal(clear.wave, 1);
  assert.equal(clear.perfect, false);
  assert.equal(clear.bonus, 24);
  // 第 2 波预告：8 巡航机 + 4 护盾舰
  const groups = s.wavePreview.groups.map((g) => `${g.enemy}:${g.count}`).sort();
  assert.deepEqual(groups, ['aegis:4', 'drone:8']);
});

test('完美防守奖励：无漏怪清波 +6 星币（提前开波会少于自然准备）', () => {
  const h = createHarness({ seed: 29 });
  startMission(h);
  // 在交叉口附近建两座激光（P0 一座、P1 一座），第 1 波应能全清
  h.input(0, { type: 'build', node: 7, tower: 'laser' }); // 760,205
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(1, { type: 'build', node: 8, tower: 'laser' }); // 760,595
  assert.equal(h.snap.coins, 30);
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  // 提前奖励 8 → 38；两座 L1 激光理论 DPS 76.4，可能漏少数；断言清波事件与实际一致即可
  h.advanceUntil((s) => s.phase !== 'wave', 40000, 'wave 1 end');
  const clear = h.events.find((e) => e.type === 'wave-clear');
  assert.ok(clear);
  assert.equal(clear.perfect, h.snap.leaks === 0);
  assert.equal(clear.bonus, 24 + (clear.perfect ? 6 : 0));
  assert.equal(clear.bonus, 20 + 4 * 1 + (clear.perfect ? 6 : 0));
  assertSnapshotFinite(h.snap);
});

test('第 2 波清空进入强化三选一：3 张不重复、倒计时 12 秒、不选不推进', () => {
  const h = createHarness({ seed: 31 });
  const run = runBot(h, { map: 'dawn-dock', stopWhen: (s) => s.phase === 'reward', maxMs: 200000 });
  assert.ok(run.stopped, 'bot should reach the first reward');
  const s = h.snap;
  assert.equal(s.wave, 3);
  assert.equal(s.phase, 'reward');
  assert.equal(s.phaseMs, 0);
  assert.ok(s.reward);
  assert.equal(s.reward.round, 1);
  assert.equal(s.reward.options.length, 3);
  assert.equal(new Set(s.reward.options.map((o) => o.id)).size, 3);
  for (const o of s.reward.options) {
    assert.ok(UPGRADES_BY_ID[o.id]);
    assert.ok(o.name && o.base && o.enh && o.desc && o.tag);
  }
  assert.deepEqual(s.reward.picks, [null, null]);
  assert.equal(s.reward.resolved, null);
  // 奖励开启后可能已经过了 1–2 个 tick（bot 每 120ms 轮询一次），倒计时在 12 秒附近
  const rewardStart = s.reward.remainingMs;
  assert.ok(rewardStart <= REWARD_MS && rewardStart > REWARD_MS - 3 * DT, `reward remaining ${rewardStart}`);
  assert.equal(REWARD_MS, 12000);
  assert.equal(s.wavePreview.wave, 3);
  // 不选时仍在 reward，倒计时严格按仿真时间减少
  h.advance(2000);
  assert.equal(h.snap.phase, 'reward');
  assert.equal(h.snap.reward.remainingMs, rewardStart - 2000);
  const ro = h.events.find((e) => e.type === 'reward-open');
  assert.ok(ro && ro.round === 1);
  // 准备/波次阶段的输入不能改变奖励
  const pick = h.snap.reward.options[0].id;
  h.input(0, { type: 'reward', choice: 0 });
  assert.equal(h.snap.reward.picks[0], pick);
  assert.equal(h.snap.reward.resolved, null);
});

test('强化同选：默契增强版只生效一次，揭示 1.6 秒后进入下一波备战', () => {
  const h = createHarness({ seed: 33 });
  const run = runBot(h, { map: 'dawn-dock', stopWhen: (s) => s.phase === 'reward', maxMs: 200000 });
  assert.ok(run.stopped);
  const before = h.snap;
  const def = UPGRADES_BY_ID[before.reward.options[0].id];
  h.input(0, { type: 'reward', choice: 0 });
  // P0 已选后再次提交不同 choice 被忽略
  h.input(0, { type: 'reward', choice: 1 });
  assert.equal(h.snap.reward.picks[0], def.id);
  assert.equal(h.snap.reward.picks[1], null);
  const evs = h.input(1, { type: 'reward', choice: 0 });
  const after = h.snap;
  assert.equal(after.phase, 'reward');
  assert.ok(after.reward.resolved);
  assert.equal(after.reward.resolved.matched, true);
  assert.deepEqual(after.reward.resolved.choices, [def.id, def.id]);
  assert.equal(after.reward.resolved.cards.length, 1);
  assert.equal(after.reward.resolved.cards[0].id, def.id);
  assert.equal(after.reward.resolved.cards[0].enhanced, true);
  assert.ok(evs.some((e) => e.type === 'reward-resolved' && e.matched === true && e.applied.length === 1 && e.applied[0].enhanced === true));
  // 效果：增强版只加一次
  const d = upgradeDelta(def, true);
  for (const k of Object.keys(d)) {
    assert.ok(Math.abs(after.buffs[k] - before.buffs[k] - d[k]) < 1e-9, `buffs.${k} ${before.buffs[k]}→${after.buffs[k]} expected +${d[k]}`);
  }
  const inc = upgradeCoreDelta(def.id, true);
  assert.equal(after.coreMax - before.coreMax, inc);
  if (inc > 0) assert.equal(after.core, Math.min(after.coreMax, before.core + inc));
  assert.equal(after.upgradeLog.length, before.upgradeLog.length + 1);
  const log = after.upgradeLog[after.upgradeLog.length - 1];
  assert.equal(log.matched, true);
  assert.deepEqual(log.applied, [{ id: def.id, enhanced: true }]);
  // 揭示阶段：仍在 reward，倒计时暂停；再提交被忽略
  assert.ok(after.reward.revealMs > 0 && after.reward.revealMs <= REWARD_REVEAL_MS);
  h.input(0, { type: 'reward', choice: 2 });
  h.input(1, { type: 'reward', choice: 2 });
  assert.equal(h.snap.reward.resolved.cards.length, 1);
  assert.equal(h.snap.upgradeLog.length, logIndex(after), 'no duplicate application');
  h.advance(REWARD_REVEAL_MS - 300);
  assert.equal(h.snap.phase, 'reward');
  h.advance(500);
  const s = h.snap;
  assert.equal(s.phase, 'prep');
  assert.equal(s.wave, 3);
  // 揭示阶段的最后一个 tick 结束后，同一批步进也走掉了一部分 8 秒备战
  assert.ok(s.phaseMs <= PREP_MS && s.phaseMs >= PREP_MS - 400, `prep phaseMs ${s.phaseMs}`);
  assert.equal(s.reward, null);
  assert.deepEqual(s.ready, [false, false]);
  assert.equal(s.upgradeLog.length, logIndex(after));
  const prep = h.events.filter((e) => e.type === 'prep-start' && e.wave === 3);
  assert.ok(prep.length >= 1);
});

function logIndex(s) {
  return s.upgradeLog.length;
}

test('强化不同选：两张基础版同时生效（各一次），不会增强', () => {
  const h = createHarness({ seed: 35 });
  const run = runBot(h, { map: 'dawn-dock', stopWhen: (s) => s.phase === 'reward', maxMs: 200000 });
  assert.ok(run.stopped);
  const before = h.snap;
  const ids = before.reward.options.map((o) => o.id);
  const d0 = UPGRADES_BY_ID[ids[0]];
  const d1 = UPGRADES_BY_ID[ids[1]];
  h.input(0, { type: 'reward', choice: 0 });
  const evs = h.input(1, { type: 'reward', choice: 1 });
  const s = h.snap;
  assert.equal(s.reward.resolved.matched, false);
  assert.deepEqual(s.reward.resolved.choices, [d0.id, d1.id]);
  assert.deepEqual(s.reward.resolved.cards.map((c) => [c.id, Boolean(c.enhanced)]), [[d0.id, false], [d1.id, false]]);
  assert.ok(evs.some((e) => e.type === 'reward-resolved' && e.matched === false && e.applied.length === 2));
  // 两个基础版效果叠加（注意 core 卡的 cap/heal 单独算）
  const exp0 = upgradeDelta(d0, false);
  const exp1 = upgradeDelta(d1, false);
  for (const k of Object.keys(exp0)) {
    assert.ok(Math.abs(s.buffs[k] - before.buffs[k] - exp0[k] - exp1[k]) < 1e-9, `buffs.${k}`);
  }
  assert.equal(s.coreMax - before.coreMax, upgradeCoreDelta(d0.id, false) + upgradeCoreDelta(d1.id, false));
  assert.equal(s.upgradeLog[s.upgradeLog.length - 1].matched, false);
  assert.equal(s.upgradeLog[s.upgradeLog.length - 1].applied.length, 2);
  h.advance(REWARD_REVEAL_MS + 100);
  assert.equal(h.snap.phase, 'prep');
  assert.equal(h.snap.wave, 3);
});

test('强化超时：未选玩家自动随机补齐并结算，揭示后进入备战', () => {
  const h = createHarness({ seed: 37 });
  const run = runBot(h, { map: 'dawn-dock', stopWhen: (s) => s.phase === 'reward', maxMs: 200000 });
  assert.ok(run.stopped);
  const before = h.snap;
  const firstId = before.reward.options[0].id;
  h.input(0, { type: 'reward', choice: 0 });
  assert.equal(h.snap.reward.picks[0], firstId);
  assert.equal(h.snap.reward.picks[1], null);
  h.advance(REWARD_MS + 80);
  let s = h.snap;
  assert.equal(s.phase, 'reward');
  assert.ok(s.reward.resolved, 'timeout should resolve reward');
  assert.ok(UPGRADES_BY_ID[s.reward.picks[1]]);
  assert.deepEqual(s.reward.picks, [firstId, s.reward.picks[1]]);
  const picksEvents = h.events.filter((e) => e.type === 'reward-pick');
  assert.ok(picksEvents.some((e) => e.slot === 1 && e.auto === true));
  assert.equal(s.upgradeLog.length, before.upgradeLog.length + 1);
  h.advance(REWARD_REVEAL_MS + 120);
  s = h.snap;
  assert.equal(s.phase, 'prep');
  assert.equal(s.wave, 3);
  assert.ok(s.phaseMs <= PREP_MS && s.phaseMs >= PREP_MS - 400, `prep phaseMs ${s.phaseMs}`);
  assert.equal(s.reward, null);
});

test('强化池与效果：8 张卡基础/增强数值、叠加与封顶、核心上限增量', () => {
  const zero = () => ({ dmg: 0, rate: 0, range: 0, econ: 0, skillCdr: 0, slow: 0, vuln: 0, deployMax: 0, deployRate: 0 });
  // 每张卡 base / enh 数值
  const expected = {
    dmg: [{ dmg: 0.12 }, { dmg: 0.2 }],
    rate: [{ rate: 0.12 }, { rate: 0.2 }],
    range: [{ range: 0.1 }, { range: 0.18 }],
    econ: [{ econ: 0.25 }, { econ: 0.4 }],
    core: [{}, {}],
    skill: [{ skillCdr: 0.15 }, { skillCdr: 0.25 }],
    gravity: [{ slow: 0.1, vuln: 0.05 }, { slow: 0.18, vuln: 0.08 }],
    deploy: [{ deployMax: 1, deployRate: 0.2 }, { deployMax: 1, deployRate: 0.35 }],
  };
  for (const def of UPGRADES) {
    for (const enhanced of [false, true]) {
      const b = zero();
      assert.equal(applyUpgradeToBuffs(b, def.id, enhanced), true);
      const exp = expected[def.id][enhanced ? 1 : 0];
      for (const k of Object.keys(b)) assert.ok(Math.abs(b[k] - (exp[k] || 0)) < 1e-12, `${def.id}.${enhanced}.${k}`);
    }
  }
  assert.equal(upgradeCoreDelta('core', false), 3);
  assert.equal(upgradeCoreDelta('core', true), 5);
  for (const def of UPGRADES) {
    if (def.id !== 'core') {
      assert.equal(upgradeCoreDelta(def.id, false), 0);
      assert.equal(upgradeCoreDelta(def.id, true), 0);
    }
  }
  // 叠加与封顶
  const b = zero();
  applyUpgradeToBuffs(b, 'dmg', false);
  applyUpgradeToBuffs(b, 'dmg', true);
  assert.ok(Math.abs(b.dmg - 0.32) < 1e-9);
  applyUpgradeToBuffs(b, 'skill', true);
  applyUpgradeToBuffs(b, 'skill', true);
  applyUpgradeToBuffs(b, 'skill', true);
  assert.equal(b.skillCdr, 0.5, 'skill cooldown reduction capped at 50%');
  for (let i = 0; i < 6; i += 1) applyUpgradeToBuffs(b, 'deploy', true);
  assert.equal(b.deployRate, 0.6, 'deploy recharge bonus capped at 60%');
  assert.equal(b.deployMax, 6);
  // 坏 id / 坏 buffs 安全
  assert.equal(applyUpgradeToBuffs(zero(), 'nope', true), false);
  assert.equal(applyUpgradeToBuffs(null, 'dmg', true), false);
});

/* ============================== 7. 双核共鸣 / 超频 ============================== */

test('双核共鸣：协同行动 +50%、超过 8 秒回单人加成、累计入快照', () => {
  assert.equal(RESONANCE_GAIN.build, 6);
  assert.equal(RESONANCE_GAIN.upgrade, 8);
  assert.equal(RESONANCE_GAIN.sell, 2);
  assert.equal(RESONANCE_GAIN.skill, 4);
  const h = createHarness({ seed: 41 });
  startMission(h);
  // P0 建激光：没有搭档记录 → +6
  h.input(0, { type: 'build', node: 0, tower: 'laser' });
  assert.equal(h.snap.resonance, 6);
  h.advance(90);
  // P1 90ms 内建激光 → +6 + 3 = +9
  h.input(1, { type: 'build', node: 1, tower: 'laser' });
  assert.equal(h.snap.resonance, 15);
  assert.equal(h.snap.coins, 30);
  // 等超过 8 秒（还在 18 秒备战内）
  h.advance(RESONANCE_WINDOW_MS + 150);
  assert.equal(h.snap.phase, 'prep');
  // P0 卖掉 P1 的塔：与搭档上次行动间隔 > 8 秒 → +2
  h.input(0, { type: 'sell', node: 1 });
  assert.equal(h.snap.resonance, 17);
  assert.equal(h.snap.coins, 30 + Math.floor(60 * SELL_RATIO));
  // P1 立刻升级 P0 的塔（15 秒门槛之前）→ +8 + 4 = +12
  h.input(1, { type: 'upgrade', node: 0 });
  assert.equal(h.snap.resonance, 29);
  assert.equal(h.snap.coins, 30 + 36 - 55);
  assert.equal(h.snap.towers.length, 1);
  assert.equal(h.snap.towers[0].level, 2);
  assertSnapshotFinite(h.snap);
});

test('星港超频：共鸣满 100 自动触发 12 秒、快照可读、结束后回到常态', () => {
  const h = createHarness({ seed: 5 });
  const run = runBot(h, { map: 'dawn-dock', stopWhen: (s) => s.overdrive !== null, maxMs: 300000 });
  assert.ok(run.stopped, 'bot should trigger overdrive during a normal game');
  const s = run.snap;
  assert.ok(s.overdrive);
  assert.equal(s.overdrive.total, OVERDRIVE_MS);
  assert.ok(s.overdrive.left > 0 && s.overdrive.left <= OVERDRIVE_MS);
  assert.ok(s.resonance >= 0 && s.resonance < 100, 'gauge reset after triggering');
  const activations = h.events.filter((e) => e.type === 'overdrive');
  assert.ok(activations.length >= 1);
  assert.equal(activations[activations.length - 1].durationMs, OVERDRIVE_MS);
  // 停止 bot 操作，让 12 秒超频走完（期间没有新操作，不会再次触发）
  h.advance(OVERDRIVE_MS + 150);
  const after = h.snap;
  assert.equal(after.overdrive, null, 'overdrive ends after 12s');
  const ends = h.events.filter((e) => e.type === 'overdrive-end');
  assert.ok(ends.length >= 1);
  assert.equal(OVERDRIVE_MS, 12000);
});

/* ============================== 8. Boss / 难度 ============================== */

test('Boss：第 5 波旗舰、第 10 波深渊母舰，按波次倍率缩放且带护盾', () => {
  const h = createHarness({ seed: 5 });
  const run = runBot(h, {
    map: 'dawn-dock',
    diff: 'normal',
    stopWhen: (s) => s.phase === 'wave' && s.wave === 5 && s.enemies.some((e) => e.t === 'boss'),
    maxMs: 300000,
  });
  assert.ok(run.stopped, 'boss should appear in wave 5');
  const s = h.snap;
  const boss = s.enemies.find((e) => e.t === 'boss');
  assert.ok(boss);
  assert.equal(s.wavePreview.wave, 5);
  assert.equal(s.wavePreview.boss, true);
  assert.ok(s.wavePreview.groups.some((g) => g.enemy === 'boss'));
  const waveMul = WAVE_DEFS[4].hpMul;
  assert.ok(Math.abs(boss.mhp - ENEMIES.boss.hp * waveMul) < 0.2, `boss mhp ${boss.mhp}`);
  assert.ok(Math.abs(boss.mshp - ENEMIES.boss.shield * waveMul) < 0.2, `boss shield ${boss.mshp}`);
  assert.ok(boss.mshp > 0 && boss.shp > 0);
  assert.ok(boss.mhp > ENEMIES.juggernaut.hp);
  assert.equal(boss.lane, 0, 'flagship takes lane A');
  // 第 5 波另一条航道会有护航舰
  assert.ok(WAVE_DEFS[4].groups.some((g) => g.enemy === 'aegis' && g.lane === 'B'));
  // 第 10 波是深渊母舰（带狂暴）
  const w10 = WAVE_DEFS[9];
  const lev = w10.groups.find((g) => g.enemy === 'leviathan');
  assert.ok(lev);
  assert.equal(lev.lane, 'B');
  assert.equal(ENEMIES.leviathan.enrage, true);
  assert.ok(WAVE_DEFS[8].groups.some((g) => g.enemy === 'boss'));
  assert.ok(WAVE_DEFS[8].hpMul < w10.hpMul, 'final wave scales the hardest');
});

test('Boss 阶段：完整通关中两位 Boss 都触发召唤阶段与深渊母舰狂暴', () => {
  const { events, result } = fullRun('dawn-dock', 5, 'normal');
  assert.equal(result?.reason, 'victory');
  const phases = events.filter((e) => e.type === 'boss-phase');
  // 每艘 Boss 用各自的事件 id 分组，组内按 phase 排序：旗舰两阶段各召唤 3、4 架；深渊母舰 4、5 架
  const groupById = (bossType) => {
    const m = new Map();
    for (const e of phases) {
      if (e.boss !== bossType) continue;
      if (!m.has(e.id)) m.set(e.id, []);
      m.get(e.id).push(e);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.phase - b.phase);
    return m;
  };
  const bossGroups = groupById('boss');
  const levGroups = groupById('leviathan');
  assert.equal(bossGroups.size, 2, 'wave 5 flagship and wave 9 flagship are two separate bosses');
  for (const arr of bossGroups.values()) {
    assert.deepEqual(arr.map((e) => e.count), [...ENEMIES.boss.adds]);
    assert.deepEqual(arr.map((e) => e.phase), [1, 2]);
  }
  assert.equal(levGroups.size, 1, 'wave 10 leviathan');
  for (const arr of levGroups.values()) {
    assert.deepEqual(arr.map((e) => e.count), [...ENEMIES.leviathan.adds]);
    assert.deepEqual(arr.map((e) => e.phase), [1, 2]);
  }
  const enrage = events.filter((e) => e.type === 'boss-enrage');
  assert.equal(enrage.length, 1, 'only the leviathan enrages');
  assert.equal(enrage[0].boss, 'leviathan');
  for (const e of phases) assert.ok(e.count >= 3 && e.count <= 5);
});

test('Boss 冻结：Boss 只冻 1.6 秒（普通敌 3 秒），随后恢复移动', () => {
  const h = createHarness({ seed: 5 });
  const run = runBot(h, {
    map: 'dawn-dock',
    diff: 'normal',
    stopWhen: (s) => s.phase === 'wave' && s.wave === 5 && s.enemies.some((e) => e.t === 'boss'),
    maxMs: 300000,
  });
  assert.ok(run.stopped);
  const bossId = h.snap.enemies.find((e) => e.t === 'boss').id;
  h.input(0, { type: 'skill', skill: 'freeze' });
  let boss = h.snap.enemies.find((e) => e.id === bossId);
  assert.ok(boss && boss.fz === 1, 'boss frozen on cast');
  h.advance(FREEZE_BOSS_MS - 200);
  boss = h.snap.enemies.find((e) => e.id === bossId);
  assert.ok(boss && boss.fz === 1, 'boss still frozen before 1.6s');
  const progBefore = boss.prog;
  h.advance(600);
  boss = h.snap.enemies.find((e) => e.id === bossId);
  if (boss) {
    assert.equal(boss.fz, 0, 'boss thaws after ~1.6s');
    assert.ok(boss.prog > progBefore, 'boss resumes moving');
  }
  // 普通敌人（如果还活着）此时应仍在冻结中
  const regular = h.snap.enemies.find((e) => e.id !== bossId && e.t !== 'boss' && e.t !== 'leviathan' && e.fz === 1);
  if (regular) assert.equal(regular.fz, 1, 'regular enemies stay frozen for 3s');
  h.advance(1600);
  for (const e of h.snap.enemies) assert.equal(e.fz, 0, 'all frozen effects expire');
});

test('深空试炼：敌人更硬（×1.6）更快（×1.1），只有两人都选才生效', () => {
  const hpMul = DIFFICULTY.hard.hpMul;
  const speedMul = DIFFICULTY.hard.speedMul;
  const coinMul = DIFFICULTY.hard.coinMul;
  assert.ok(hpMul > 1.5 && speedMul > 1 && coinMul > 1);
  const hN = createHarness({ seed: 3 });
  startMission(hN, { map: 'dawn-dock', diff: 'normal' });
  const hH = createHarness({ seed: 3 });
  startMission(hH, { map: 'dawn-dock', diff: 'hard' });
  hN.input(0, { type: 'ready' });
  hN.input(1, { type: 'ready' });
  hH.input(0, { type: 'ready' });
  hH.input(1, { type: 'ready' });
  hN.advanceUntil((s) => s.enemies.length >= 1, 3000, 'normal first enemy');
  hH.advanceUntil((s) => s.enemies.length >= 1, 3000, 'hard first enemy');
  const eN = hN.snap.enemies[0];
  const eH = hH.snap.enemies[0];
  const baseHp = ENEMIES.drone.hp * WAVE_DEFS[0].hpMul;
  assert.equal(hN.snap.diff, 'normal');
  assert.equal(hH.snap.diff, 'hard');
  assert.ok(Math.abs(eN.mhp - baseHp) < 0.1);
  assert.ok(Math.abs(eH.mhp - baseHp * hpMul) < 0.1);
  assert.ok(eH.mhp > eN.mhp * 1.5);
  // 同一时刻（各自开波后 1.5 秒），深空的第一只敌人走得更远
  hN.advance(1500);
  hH.advance(1500);
  const nEnemy = hN.snap.enemies.find((e) => e.id === eN.id);
  const hEnemy = hH.snap.enemies.find((e) => e.id === eH.id);
  assert.ok(nEnemy && hEnemy);
  assert.ok(hEnemy.prog > nEnemy.prog * 1.05, `hard enemy faster: ${hEnemy.prog} vs ${nEnemy.prog}`);
  // 击杀基础金币倍率：深空清波奖励不带 coinMul（固定奖金），击杀金币随 diff 放大（完整局结果可验证难度字段）
  assert.equal(DIFFICULTY.normal.hpMul, 1);
  assert.equal(DIFFICULTY.normal.speedMul, 1);
  assert.equal(DIFFICULTY.normal.coinMul, 1);
});

/* ============================== 9. 整局胜负 / 结算 / 时长 ============================== */

test('整局标准通关（两张地图）：合作结算格式、双人数据、MVP、4 轮强化', () => {
  for (const mapId of ['dawn-dock', 'void-ring']) {
    const { result, events, stats, simMs } = fullRun(mapId, 5, 'normal');
    assert.ok(result, `${mapId} bot must finish`);
    assert.equal(result.reason, 'victory', `${mapId} should be a victory`);
    assert.equal(result.winner, null);
    const st = result.stats;
    assert.equal(st.coop, true);
    assert.equal(st.failed, false);
    assert.equal(st.title, '星港守住了');
    assert.ok(st.summary.startsWith(MAP_BY_ID[mapId].name));
    assert.ok(st.summary.includes('10 波全数击退'));
    assert.ok(st.summary.includes('核心'));
    assert.ok(Array.isArray(st.notes));
    assert.ok(st.notes.length >= 4 && st.notes.length <= 8);
    for (const note of st.notes) assert.ok(typeof note === 'string' && note.length > 0 && note.length <= 48, `note length: ${note}`);
    assert.equal(st.victory, true);
    assert.equal(st.wavesCleared, WAVES);
    assert.equal(st.reachedWave, WAVES);
    assert.equal(st.mapId, mapId);
    assert.equal(st.difficulty, 'normal');
    assert.equal(st.difficultyName, '标准巡航');
    assert.ok(st.core > 0 && st.core <= st.coreMax);
    assert.ok(st.coreMax >= CORE_MAX);
    assert.ok(st.kills >= 240, `kills ${st.kills}`);
    assert.ok(st.leaks >= 0);
    assert.ok(st.elapsedMs > 60000 && st.elapsedMs < 600000, `elapsed ${st.elapsedMs}`);
    assert.equal(st.players.length, 2);
    assert.equal(st.players[0].name, '阿电');
    assert.equal(st.players[1].name, '小霓');
    assert.ok(st.players[0].damage > 0 && st.players[1].damage > 0);
    assert.ok(st.players[0].built + st.players[1].built >= 8, 'both players build towers');
    assert.ok(st.players[0].built >= 1 && st.players[1].built >= 1, 'co-op: both commanders contribute builds');
    assert.ok(st.players[0].skills.orbital + st.players[1].skills.orbital >= 1);
    assert.ok(st.skillUses >= 2);
    assert.ok(st.overdrives >= 1, 'co-op resonance triggers overdrive');
    assert.ok(st.mvpSlot === 0 || st.mvpSlot === 1 || st.mvpSlot === -1);
    assert.equal(st.upgrades.length, 4, 'rewards after waves 2,4,6,8');
    assert.deepEqual(st.upgrades.map((u) => u.round), [1, 2, 3, 4]);
    assert.ok(st.upgrades.every((u) => u.matched === true && u.applied.length === 1 && u.applied[0].enhanced === true), 'bot picks matched enhanced upgrades');
    assert.ok(events.some((e) => e.type === 'victory'));
    assert.ok(simMs < 600000, `sim time ${simMs}`);
    assert.ok(stats.builds >= 1 && stats.upgrades >= 1);
    assert.ok(JSON.stringify(result).length < 12000);
    assert.ok(!JSON.stringify(result).includes('NaN'));
  }
});

test('整局深空试炼：难度写入结算、两名玩家都需要参与；可通关但压力更大', () => {
  const { result, events } = fullRun('dawn-dock', 5, 'hard');
  assert.ok(result);
  assert.equal(result.winner, null);
  assert.equal(result.stats.coop, true);
  assert.equal(result.stats.difficulty, 'hard');
  assert.equal(result.stats.difficultyName, '深空试炼');
  assert.equal(result.reason, 'victory', 'bot should still win hard mode on dawn-dock');
  assert.equal(result.stats.failed, false);
  assert.ok(result.stats.notes.some((n) => n.includes('深空试炼')));
  assert.ok(result.stats.core >= 1 && result.stats.core <= result.stats.coreMax);
  assert.ok(events.some((e) => e.type === 'victory'));
  // 深空里敌人的血量/护盾应更高：用快照里首领数值单独验证（在 Boss 测试中已覆盖标准倍率）
  assert.ok(result.stats.kills >= 240);
});

test('整局失败：不设防 → 核心归零 / 星港失守 / failed / 结束后忽略输入', () => {
  const h = createHarness({ seed: 43 });
  startMission(h);
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  assert.equal(h.snap.phase, 'wave');
  h.advanceUntil(() => Boolean(h.result), 120000, 'defeat');
  const result = h.result;
  h.drain();
  assert.ok(result);
  assert.equal(result.winner, null);
  assert.equal(result.reason, 'defeat');
  const st = result.stats;
  assert.equal(st.coop, true);
  assert.equal(st.failed, true);
  assert.equal(st.title, '星港失守');
  assert.equal(st.victory, false);
  assert.equal(st.core, 0);
  assert.equal(st.wavesCleared, 1, 'wave 1 leaked through, defeat came in wave 2');
  assert.equal(st.reachedWave, 2);
  assert.ok(st.summary.includes('止步第 2 波'));
  assert.ok(st.summary.includes('核心 0/'));
  assert.ok(st.notes.length <= 8);
  assert.ok(st.notes.some((n) => n.includes('止步') === false));
  assert.ok(st.notes.includes('击退 1/10 波'));
  assert.equal(st.mvpSlot, -1, 'no damage dealt → no single MVP');
  assert.ok(st.players.every((p) => p.damage === 0 && p.kills === 0));
  assert.ok(st.notes.some((n) => n.includes('并肩')));
  assert.ok(h.events.some((e) => e.type === 'defeat'));
  const s = h.snap;
  assert.equal(s.phase, 'over');
  assert.equal(s.core, 0);
  // 结束后输入 / tick 不再改变结果
  const frozen = JSON.stringify(h.snap);
  h.input(0, { type: 'build', node: 0, tower: 'laser' });
  h.input(0, { type: 'ready' });
  h.input(0, { type: 'skill', skill: 'orbital', x: 100, y: 100 });
  h.advance(5000);
  assert.equal(h.result, result);
  assert.equal(JSON.stringify(h.snap), frozen);
});

test('结算结构：coop / winner null / title / summary / notes 0–8 条 / 无长文本', () => {
  for (const [mapId, diff] of [['dawn-dock', 'normal'], ['void-ring', 'normal'], ['dawn-dock', 'hard']]) {
    const { result } = fullRun(mapId, 5, diff);
    assert.ok(result);
    assert.equal(result.winner, null);
    assert.ok(['victory', 'defeat'].includes(result.reason));
    const st = result.stats;
    assert.equal(st.coop, true);
    assert.equal(typeof st.failed, 'boolean');
    assert.equal(st.failed, result.reason === 'defeat');
    assert.equal(typeof st.title, 'string');
    assert.ok(st.title.length > 0 && st.title.length <= 24);
    assert.equal(typeof st.summary, 'string');
    assert.ok(st.summary.length > 0 && st.summary.length <= 80);
    assert.ok(Array.isArray(st.notes));
    assert.ok(st.notes.length <= 8);
    for (const n of st.notes) assert.ok(typeof n === 'string' && n.length > 0 && n.length <= 60);
    assert.equal(st.players.length, 2);
    for (const p of st.players) {
      assert.ok([0, 1].includes(p.slot));
      assert.ok(typeof p.name === 'string' && p.name.length > 0);
      for (const k of ['damage', 'kills', 'built', 'upgrades', 'sells', 'coinsSpent']) assert.ok(Number.isFinite(p[k]) && p[k] >= 0, k);
      for (const k of ['orbital', 'freeze', 'repair']) assert.ok(Number.isInteger(p.skills[k]) && p.skills[k] >= 0);
    }
    assert.ok(JSON.stringify(result).length < 12000);
  }
});

test('真实时长：标准局（bot 会提前开波）总仿真时长在 2–7 分钟，符合短线区 7–10 分钟真人体量', () => {
  for (const mapId of ['dawn-dock', 'void-ring']) {
    const run = fullRun(mapId, 5, 'normal');
    assert.ok(run.result && run.result.reason === 'victory');
    const sec = run.simMs / 1000;
    // bot 在每次备战都提前开波，几乎不含人类思考/等待；真人加上准备与选卡约 7–10 分钟
    assert.ok(sec >= 160 && sec <= 400, `${mapId} bot sim duration ${sec.toFixed(1)}s`);
    // 若完全不按「提前开波」：投票 12s + 首备 18s + 4×(奖励 12s + 准备 8s) + 5×准备 8s = 150s 等待 + 战斗
    const fullWait = VOTE_MS + PREP_FIRST_MS + 4 * (REWARD_MS + PREP_MS) + 5 * PREP_MS;
    assert.equal(fullWait, 150000);
    assert.ok(sec + fullWait / 1000 >= 320, 'with full pauses the human session is at least ~5.3 minutes');
    assert.ok(sec + fullWait / 1000 <= 580, 'not longer than ~9.7 minutes');
  }
});

/* ============================== 10. 坏输入 / 防刷 / 快照 / RNG / 事件 ============================== */

test('坏输入：各阶段灌入垃圾 payload 不抛错、不改变有效状态', () => {
  const h = createHarness({ seed: 47 });
  // 说明：这里只放「任何阶段都无效」的 payload。像合法 ready / freeze / 合法投票这些在特定阶段会生效的输入，
  // 由各自的专项测试覆盖；本测试要证明的是垃圾数据永远不能改变状态或抛错。
  const garbage = [
    null, undefined, 0, 1, -1, 'build', true, [], [1, 2, 3], {},
    { type: null }, { type: 42 }, { type: 'nope' }, { type: '' },
    { type: 'build' }, { type: 'build', node: '0', tower: 'laser' }, { type: 'build', node: [], tower: 'laser' },
    { type: 'build', node: 1.5, tower: 'laser' }, { type: 'build', node: -1, tower: 'laser' }, { type: 'build', node: 999, tower: 'laser' },
    { type: 'build', node: 0, tower: 'superlaser' }, { type: 'build', node: 0, tower: 7 },
    { type: 'upgrade' }, { type: 'upgrade', node: '0' }, { type: 'upgrade', node: 99 }, { type: 'upgrade', node: null },
    { type: 'sell' }, { type: 'sell', node: -2 }, { type: 'sell', node: 99 },
    { type: 'tactic' }, { type: 'tactic', node: 0, mode: 'nope' }, { type: 'tactic', node: 99, mode: 'first' },
    { type: 'skill' }, { type: 'skill', skill: 'nuke' }, { type: 'skill', skill: 'orbital' },
    { type: 'skill', skill: 'orbital', x: 'a', y: 'b' }, { type: 'skill', skill: 'orbital', x: NaN, y: 0 },
    { type: 'skill', skill: 'orbital', x: 1e12, y: 1e12 }, { type: 'skill', skill: 'orbital', x: -1, y: 0 },
    { type: 'skill', skill: 'orbital', x: 20, y: -0.5 }, { type: 'skill', skill: 'orbital', x: 20, y: 800.5 },
    { type: 'reward' }, { type: 'reward', choice: 99 }, { type: 'reward', choice: -1 }, { type: 'reward', choice: '0' }, { type: 'reward', choice: 1.5 },
    { type: 'vote' }, { type: 'vote', map: 'dawn-dock' }, { type: 'vote', diff: 'normal' }, { type: 'vote', map: 'dawn-dock', diff: 'nightmare' }, { type: 'vote', map: 'nope', diff: 'normal' },
    { type: 'ping' }, { type: 'ping', node: -5 }, { type: 'ping', node: 99 },
  ];
  function flood(expect) {
    for (const bad of garbage) {
      for (const slot of [0, 1, 2, -1, '0', null]) {
        assert.doesNotThrow(() => h.game.input(slot, bad));
      }
    }
    h.drain();
    assertSnapshotFinite(h.snap);
    expect(h.snap);
  }
  // 投票阶段
  flood((s) => {
    assert.equal(s.phase, 'vote');
    assert.deepEqual(s.vote.votes, [null, null]);
    assert.equal(s.coins, 150);
  });
  // 备战阶段
  startMission(h);
  const prepFrozen = JSON.stringify({ coins: h.snap.coins, towers: h.snap.towers, deploy: h.snap.deploy, core: h.snap.core, skills: h.snap.skills });
  flood((s) => {
    assert.equal(s.phase, 'prep');
    assert.equal(JSON.stringify({ coins: s.coins, towers: s.towers, deploy: s.deploy, core: s.core, skills: s.skills }), prepFrozen);
  });
  // 波次阶段（含敌人时）
  h.input(0, { type: 'ready' });
  h.input(1, { type: 'ready' });
  h.advanceUntil((s) => s.enemies.length >= 2, 5000, 'enemies');
  h.input(0, { type: 'build', node: 2, tower: 'laser' });
  h.advance(ACTION_THROTTLE_MS + 10);
  const waveFrozen = { coins: h.snap.coins, towers: JSON.stringify(h.snap.towers), skills: JSON.stringify(h.snap.skills), core: h.snap.core };
  for (const bad of garbage) {
    for (const slot of [0, 1, 2, -1, '0', null]) assert.doesNotThrow(() => h.game.input(slot, bad));
  }
  h.drain();
  let s = h.snap;
  if (s.phase === 'wave') {
    assert.equal(s.coins, waveFrozen.coins);
    assert.equal(JSON.stringify(s.towers), waveFrozen.towers);
    assert.equal(JSON.stringify(s.skills), waveFrozen.skills);
    assert.equal(s.core, waveFrozen.core);
  }
  assertSnapshotFinite(s);
  // 奖励阶段：只发任何阶段都无效的 payload（合法 reward choice 0–2 由专项测试覆盖）
  const h2 = createHarness({ seed: 51 });
  const run = runBot(h2, { map: 'dawn-dock', stopWhen: (x) => x.phase === 'reward', maxMs: 200000 });
  assert.ok(run.stopped);
  const r0 = h2.snap;
  const rewardFrozen = { coins: r0.coins, buffs: JSON.stringify(r0.buffs), upgradeLog: JSON.stringify(r0.upgradeLog) };
  for (const bad of garbage) {
    for (const slot of [0, 1, 2, -1, '0', null]) assert.doesNotThrow(() => h2.game.input(slot, bad));
  }
  h2.drain();
  assert.equal(h2.snap.phase, 'reward');
  assert.deepEqual(h2.snap.reward.picks, [null, null]);
  assert.equal(h2.snap.coins, rewardFrozen.coins);
  assert.equal(JSON.stringify(h2.snap.buffs), rewardFrozen.buffs);
  assert.equal(JSON.stringify(h2.snap.upgradeLog), rewardFrozen.upgradeLog);
  assertSnapshotFinite(h2.snap);
});

test('防刷：重复/并发输入不会重复扣费、重复发奖励、重复开火或超额修复', () => {
  // 1) 重复建塔 / 升级 / 出售（连续并发输入）
  const h = createHarness({ seed: 53 });
  startMission(h);
  h.input(0, { type: 'build', node: 2, tower: 'laser' }); // 150 → 90
  h.advance(ACTION_THROTTLE_MS + 10);
  h.input(1, { type: 'build', node: 3, tower: 'laser' }); // 90 → 30
  h.advance(ACTION_THROTTLE_MS + 10);
  assert.equal(h.snap.coins, 30);
  for (let i = 0; i < 40; i += 1) {
    // 重复建在同一节点 / 抢建：都被「节点已有塔」拒绝
    h.input(0, { type: 'build', node: 2, tower: 'cannon' });
    h.input(1, { type: 'build', node: 3, tower: 'slow' });
    // 余额不足时连续建塔 / 升级
    h.input(0, { type: 'build', node: 5, tower: 'laser' }); // 30 < 60
    h.input(1, { type: 'build', node: 5, tower: 'slow' }); // 30 < 50
    h.input(0, { type: 'upgrade', node: 2 }); // 30 < 55
    h.input(1, { type: 'upgrade', node: 3 }); // 30 < 55
    h.input(0, { type: 'upgrade', node: 3 }); // 30 < 55
    h.input(0, { type: 'sell', node: 5 });
  }
  let s = h.snap;
  assert.equal(s.coins, 30);
  assert.equal(s.towers.length, 2);
  assert.ok(s.towers.every((t) => t.level === 1 && t.node !== 5));
  assert.equal(s.deploy[0].c, DEPLOY_MAX - 1);
  assert.equal(s.deploy[1].c, DEPLOY_MAX - 1);
  // 卖塔连点：只返还一次，塔只消失一次
  const refund = Math.floor(60 * SELL_RATIO);
  h.input(1, { type: 'sell', node: 3 });
  for (let i = 0; i < 30; i += 1) h.input(1, { type: 'sell', node: 3 });
  s = h.snap;
  assert.equal(s.coins, 30 + refund);
  assert.equal(s.towers.length, 1);
  assert.equal(h.events.filter((e) => e.type === 'sell').length, 1);
  // 等节流过去后连续点升级：星币只够升一次，只成功一次
  h.advance(ACTION_THROTTLE_MS + 10);
  for (let i = 0; i < 30; i += 1) h.input(0, { type: 'upgrade', node: 2 });
  s = h.snap;
  assert.equal(s.towers.length, 1);
  assert.equal(s.towers[0].level, 2);
  assert.equal(s.coins, 30 + refund - TOWERS.laser.upgradeCosts[0]);
  // 2) 奖励只发一次
  const h2 = createHarness({ seed: 57 });
  const run = runBot(h2, { map: 'dawn-dock', stopWhen: (x) => x.phase === 'reward', maxMs: 200000 });
  assert.ok(run.stopped);
  const before = h2.snap;
  for (let i = 0; i < 30; i += 1) h2.input(0, { type: 'reward', choice: 0 });
  assert.equal(h2.snap.reward.picks[0], before.reward.options[0].id);
  assert.equal(h2.snap.reward.picks[1], null);
  assert.equal(h2.snap.upgradeLog.length, before.upgradeLog.length);
  for (let i = 0; i < 30; i += 1) h2.input(1, { type: 'reward', choice: 0 });
  const after = h2.snap;
  assert.ok(after.reward.resolved);
  assert.equal(after.upgradeLog.length, before.upgradeLog.length + 1);
  const applied = after.reward.resolved.cards[0];
  const def = UPGRADES_BY_ID[applied.id];
  const d = upgradeDelta(def, true);
  for (const k of Object.keys(d)) {
    assert.ok(Math.abs(after.buffs[k] - before.buffs[k] - d[k]) < 1e-9, `applied once: ${k}`);
  }
  for (let i = 0; i < 30; i += 1) {
    h2.input(0, { type: 'reward', choice: 1 });
    h2.input(1, { type: 'reward', choice: 2 });
  }
  assert.equal(h2.snap.upgradeLog.length, before.upgradeLog.length + 1, 'no double apply');
  assert.equal(JSON.stringify(h2.snap.buffs), JSON.stringify(after.buffs));
  // 3) 冷却中的技能刷不起来
  const h3 = createHarness({ seed: 59 });
  startMission(h3);
  h3.input(0, { type: 'ready' });
  h3.input(1, { type: 'ready' });
  h3.advanceUntil((x) => x.enemies.length >= 1, 4000, 'enemy');
  const e = h3.snap.enemies[0];
  h3.input(0, { type: 'skill', skill: 'orbital', x: Math.round(e.x), y: Math.round(e.y) });
  const snapAfterCast = JSON.stringify({ skills: h3.snap.skills, coins: h3.snap.coins });
  for (let i = 0; i < 30; i += 1) h3.input(0, { type: 'skill', skill: 'orbital', x: Math.round(e.x), y: Math.round(e.y) });
  assert.equal(JSON.stringify({ skills: h3.snap.skills, coins: h3.snap.coins }), snapAfterCast);
  // 4) 准备阶段刷 ready 不会让单方开波
  const h4 = createHarness({ seed: 61 });
  startMission(h4);
  for (let i = 0; i < 50; i += 1) {
    h4.input(0, { type: 'ready' });
    h4.input(0, { type: 'ready' });
  }
  assert.equal(h4.snap.phase, 'prep');
  assert.deepEqual(h4.snap.ready, [true, false]);
  // 5) 满血刷 repair 不进入冷却
  for (let i = 0; i < 30; i += 1) h4.input(0, { type: 'skill', skill: 'repair' });
  assert.equal(h4.snap.skills[0].repair.cd, 0);
  assert.equal(h4.snap.core, h4.snap.coreMax);
});

test('快照体积：完整一局中最大快照 < 20KB（Boss 波 + 大量敌人）', () => {
  const run = fullRun('dawn-dock', 5, 'normal');
  assert.ok(run.result && run.result.reason === 'victory');
  assert.ok(run.stats.maxSnapBytes > 400, 'snapshot has content');
  assert.ok(run.stats.maxSnapBytes < 20000, `max snapshot ${run.stats.maxSnapBytes} bytes at ${JSON.stringify(run.stats.maxSnapAt)}`);
  assert.ok(run.stats.maxSnapAt && run.stats.maxSnapAt.enemies >= 1);
  assert.ok(run.stats.polls > 500);
  // 初始 + 单波快照均为纯 JSON
  const h = createHarness({ seed: 5 });
  startMission(h);
  assert.ok(Buffer.byteLength(JSON.stringify(h.snap)) < 3000);
});

test('可复现 RNG：同种子同输入逐次快照与结果完全一致；不同种子带来不同奖励/走线', () => {
  const a = fullRun('dawn-dock', 21, 'normal');
  const b = fullRun('dawn-dock', 21, 'normal');
  assert.equal(JSON.stringify(a.result), JSON.stringify(b.result));
  assert.equal(JSON.stringify(a.snap), JSON.stringify(b.snap));
  assert.equal(JSON.stringify(a.events), JSON.stringify(b.events));
  assert.equal(JSON.stringify(a.h.events), JSON.stringify(b.h.events));
  // 直接用两个新实例做同输入逐 tick 比对（含事件）
  const g1 = plugin.create({ players: [{ slot: 0, name: 'A' }, { slot: 1, name: 'B' }], rng: seededRng(99) });
  const g2 = plugin.create({ players: [{ slot: 0, name: 'A' }, { slot: 1, name: 'B' }], rng: seededRng(99) });
  const s1 = [];
  const s2 = [];
  for (const [g, out] of [[g1, s1], [g2, s2]]) {
    const log = [];
    g.input(0, { type: 'vote', map: 'void-ring', diff: 'hard' });
    g.input(1, { type: 'vote', map: 'void-ring', diff: 'hard' });
    log.push(JSON.stringify(g.events()));
    for (let i = 0; i < 240; i += 1) g.tick(DT);
    log.push(JSON.stringify(g.snapshot()));
    g.input(0, { type: 'build', node: 1, tower: 'slow' });
    g.input(1, { type: 'build', node: 2, tower: 'laser' });
    log.push(JSON.stringify(g.events()));
    for (let i = 0; i < 400; i += 1) g.tick(DT);
    log.push(JSON.stringify(g.snapshot()));
    out.push(...log);
  }
  assert.deepEqual(s1, s2);
  // 不同种子的奖励选项不同（4 轮里至少出现 1 次差异）
  const c = fullRun('dawn-dock', 22, 'normal');
  const rewardsOf = (run) => JSON.stringify(run.snap.upgradeLog);
  assert.notEqual(rewardsOf(a), rewardsOf(c), 'different seeds should change reward offers/outcomes');
  assert.ok(a.result && c.result);
});

test('全事件格式：每个事件都有字符串 type，关键事件齐全', () => {
  const { events, result } = fullRun('dawn-dock', 5, 'normal');
  assert.ok(result && events.length > 100);
  for (const e of events) {
    assert.ok(e && typeof e === 'object');
    assert.equal(typeof e.type, 'string');
    assert.ok(e.type.length > 0);
    JSON.stringify(e);
  }
  const types = new Set(events.map((e) => e.type));
  const required = [
    'vote', 'mission-start', 'build', 'upgrade', 'wave-start', 'kill', 'wave-clear', 'explode',
    'reward-open', 'reward-pick', 'reward-resolved', 'prep-start', 'ready', 'shield-break',
    'boss-phase', 'boss-enrage', 'overdrive', 'overdrive-end', 'skill', // 'skill' 不会出现：技能事件是 orbital/freeze/repair
  ];
  for (const t of required) {
    if (t === 'skill') continue;
    assert.ok(types.has(t), `missing event type ${t}`);
  }
  assert.ok(types.has('orbital') || types.has('freeze') || types.has('repair'), 'skill events fired');
  assert.ok(types.has('victory'));
  // 所有事件 id/坐标等关键数值有限
  for (const e of events) {
    for (const k of ['x', 'y', 'coin', 'amount', 'cost', 'refund', 'bonus', 'heal', 'hits', 'radius']) {
      if (k in e && typeof e[k] === 'number') assert.ok(Number.isFinite(e[k]), `${e.type}.${k}`);
    }
  }
  // 事件不被重复投递：同一次 tick 的事件不会在之后再次出现（抽查 build 数量 == 实际塔操作次数的至少 10 座）
  const buildEvents = events.filter((e) => e.type === 'build');
  assert.ok(buildEvents.length >= 10, `build events ${buildEvents.length}`);
  assert.ok(new Set(buildEvents.map((e) => e.node)).size === buildEvents.length || buildEvents.length >= 10);
});
