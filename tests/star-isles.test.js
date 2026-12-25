// 星屿奇旅 STAR ISLES — 服务端插件 / 地图数据 / 客户端资源 验收测试
// 运行：node --test tests/star-isles.test.js
// 说明：全部使用内存存档或临时文件存档，不触碰正式存档；
//       玩法测试通过真实 input（move / interact / save:*）驱动，不使用后门改状态。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import plugin, {
  CLEAR_CELEBRATION_MS,
  DEFAULT_CHECKPOINT_MS,
  PLAYER_SPEED,
  SAVE_SLOTS,
  CHAIN_RADIUS,
  DASH_COOLDOWN_MS,
  DASH_MS,
  WARD_COOLDOWN_MS,
  WARD_MS,
  WARD_RADIUS,
  FINALE_INDEX,
  loadIslandWorlds,
  loadFinaleWorld,
  loadAllIslandWorlds,
  scanIslandRows,
  scanFinaleRows,
  ratingFor,
  explorePercent,
  ratingStars,
} from '../server/games/star-isles.js';
import { createMemorySaveStore, createSaveStore } from '../server/saveStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DT = 1000 / 30;
const worlds = loadIslandWorlds();
const islands = worlds.islands;

/* ============================== 测试工具 ============================== */

function memoryStore() {
  return createMemorySaveStore().scope('star-isles', 'pair-test-01');
}

function makeGame(store, { players = [{ slot: 0, name: '阿星' }, { slot: 1, name: '小屿' }], now } = {}) {
  let clock = 1700000000000;
  const g = plugin.create({
    players,
    startAt: 0,
    now: typeof now === 'function' ? now : () => (clock += 5),
    rng: () => 0.5,
    store,
  });
  return g;
}

function snapshotJson(g) {
  const snap = g.snapshot();
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(snap)));
  return snap;
}

function drainTypes(g) {
  return g.events().map((e) => e.type);
}

/** 在已有内存 store（已 scope）里预置一份存档，用于从指定章节开始测试。 */
function seedSlot(scope, slot, islandIdx, opts = {}) {
  const isl = islands[islandIdx];
  const data = {
    v: 1,
    island: islandIdx,
    cleared: opts.cleared ?? (opts.finished ? 6 : islandIdx),
    finished: opts.finished === true,
    replay: opts.replay === true,
    star: Array.isArray(opts.star) ? opts.star : [],
    memo: Array.isArray(opts.memo) ? opts.memo : [],
    gates: Array.isArray(opts.gates) ? opts.gates : [],
    playMs: opts.playMs ?? 120000,
    totals: opts.totals ?? { star: Math.min(63, islandIdx * 10), memo: Math.min(17, islandIdx * 2) },
  };
  const res = scope.set(slot, data, { title: `seed-${islandIdx}` });
  assert.equal(res.ok, true, '预置存档应写入成功');
  return { data, isl };
}

/** 玩法测试驱动：真实输入 + 基于当前星门状态的寻路（避开熔火/暗潮）。 */
function makeDriver(store, { slot = 1, load = true, preTick = true } = {}) {
  const g = makeGame(store);
  const events = [];
  let snap = g.snapshot();
  function drain() {
    const list = g.events();
    events.push(...list);
    return list;
  }
  function tick(n = 1) {
    for (let i = 0; i < n; i += 1) {
      g.tick(DT);
      snap = g.snapshot();
    }
    drain();
    return snap;
  }
  function advance(ms) {
    return tick(Math.max(1, Math.round(ms / DT)));
  }
  function input(s, payload) {
    g.input(s, payload);
    drain();
  }
  if (load) {
    input(0, { type: 'save:load', slot });
    tick(1);
  }
  function gateMap() {
    const out = {};
    for (const [k, v] of Object.entries(snap.gates || {})) out[k] = v.open === true;
    return out;
  }
  function passable(isl, tx, ty, gates) {
    if (tx < 0 || ty < 0 || tx >= isl.w || ty >= isl.h) return false;
    const ch = isl.rows[ty][tx];
    if ('#~TR^lm'.includes(ch)) return false;
    if ('ABCDEFGX'.includes(ch)) return gates[ch] === true;
    if (ch === '!') return false;
    return true;
  }
  /** 从 fromPos 所在格出发，按当前门状态 BFS 找一条四向路径到满足 goalFn 的格。 */
  function findPath(isl, fromPos, goalFn, gates = gateMap()) {
    const sx = Math.floor(fromPos.x);
    const sy = Math.floor(fromPos.y);
    const key = (x, y) => y * 1000 + x;
    const prev = new Map([[key(sx, sy), null]]);
    const q = [[sx, sy]];
    let found = null;
    while (q.length) {
      const [x, y] = q.shift();
      if (goalFn(x, y)) {
        found = [x, y];
        break;
      }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (prev.has(key(nx, ny)) || !passable(isl, nx, ny, gates)) continue;
        prev.set(key(nx, ny), [x, y]);
        q.push([nx, ny]);
      }
    }
    if (!found) return null;
    const route = [];
    let cur = found;
    while (cur) {
      route.unshift(cur);
      cur = prev.get(key(cur[0], cur[1]));
    }
    return route;
  }
  function walkTo(slotNo, goalFn, { timeoutMs = 20000, label = '' } = {}) {
    const isl = islands[snap.island];
    const goalFnFor = (x, y) => goalFn(x, y);
    let route = findPath(isl, snap.players[slotNo], goalFnFor);
    assert.ok(route, `P${slotNo + 1} 在 ${isl.id} 找不到通往目标的路径 ${label}`);
    let idx = 0;
    let elapsed = 0;
    while (idx < route.length - 1) {
      const [tx, ty] = route[idx + 1];
      const cx = tx + 0.5;
      const cy = ty + 0.5;
      const cur = snap.players[slotNo];
      const dx = cx - cur.x;
      const dy = cy - cur.y;
      if (Math.hypot(dx, dy) < 0.2) {
        idx += 1;
        continue;
      }
      let mx = 0;
      let my = 0;
      if (Math.abs(dx) > Math.abs(dy)) mx = Math.sign(dx);
      else my = Math.sign(dy);
      if (Math.abs(dx) < 0.05) mx = 0;
      if (Math.abs(dy) < 0.05) my = 0;
      input(slotNo, { type: 'move', x: mx, y: my });
      tick(1);
      elapsed += DT;
      const np = snap.players[slotNo];
      if (np.stun > 0) {
        input(slotNo, { type: 'move', x: 0, y: 0 });
        const r2 = findPath(isl, snap.players[slotNo], goalFnFor);
        assert.ok(r2, `P${slotNo + 1} 在 ${isl.id} 被送回后找不到路径 ${label}`);
        route = r2;
        idx = 0;
      }
      assert.ok(elapsed <= timeoutMs, `P${slotNo + 1} 在 ${isl.id} 行走超时（${label}），当前位置 ${JSON.stringify(snap.players[slotNo])}`);
    }
    input(slotNo, { type: 'move', x: 0, y: 0 });
    tick(1);
    const fin = snap.players[slotNo];
    assert.ok(goalFn(Math.floor(fin.x), Math.floor(fin.y)), `P${slotNo + 1} 没有到达目标（${label}），当前 ${JSON.stringify(fin)}`);
    return snap;
  }
  function walkToTile(slotNo, tile, opts) {
    const [tx, ty] = tile;
    return walkTo(slotNo, (x, y) => x === tx && y === ty, opts);
  }
  function walkNear(slotNo, tx, ty, maxTiles = 1.25, opts) {
    const isl = islands[snap.island];
    return walkTo(
      slotNo,
      (x, y) => {
        if (x === tx && y === ty) return false;
        const ch = isl.rows[y][x];
        if ('#~TR^lm!'.includes(ch)) return false;
        if ('ABCDEFGX='.includes(ch)) return false;
        return Math.hypot(x - tx, y - ty) <= maxTiles;
      },
      opts,
    );
  }
  /** 两名玩家同时直线走向各自目标（用于共鸣星桥同步过桥）。 */
  function syncWalk(targets, { timeoutMs = 8000 } = {}) {
    assert.equal(targets.length, 2, 'syncWalk 需要两名玩家');
    let elapsed = 0;
    while (targets.some(({ slot: s, x, y }) => Math.hypot(snap.players[s].x - x, snap.players[s].y - y) > 0.2)) {
      for (const { slot: s, x, y } of targets) {
        const p = snap.players[s];
        const dx = x - p.x;
        const dy = y - p.y;
        if (Math.hypot(dx, dy) <= 0.2) {
          input(s, { type: 'move', x: 0, y: 0 });
          continue;
        }
        input(s, { type: 'move', x: Math.abs(dx) > 0.05 ? Math.sign(dx) : 0, y: Math.abs(dy) > 0.05 ? Math.sign(dy) : 0 });
      }
      tick(1);
      elapsed += DT;
      assert.ok(elapsed <= timeoutMs, `syncWalk 超时：${JSON.stringify(snap.players.map((p) => [p.x, p.y]))} → ${JSON.stringify(targets)}`);
    }
    for (const { slot: s } of targets) input(s, { type: 'move', x: 0, y: 0 });
    tick(1);
    return snap;
  }
  function waitFor(pred, ms = 5000, label = '') {
    let t = 0;
    while (!pred() && t < ms) {
      tick(1);
      t += DT;
    }
    assert.ok(pred(), `等待超时：${label}`);
    return snap;
  }
  function interact(slotNo) {
    input(slotNo, { type: 'interact' });
    tick(1);
  }
  return {
    g,
    get snap() {
      return snap;
    },
    events,
    drain,
    tick,
    advance,
    input,
    walkTo,
    walkToTile,
    walkNear,
    syncWalk,
    waitFor,
    interact,
    gateMap,
    findPath,
    isl: () => islands[snap.island],
  };
}

function waitResult(d, ms = 5000) {
  d.waitFor(() => d.g.result() !== null, ms, '结算 result()');
  return d.g.result();
}

function assertCoopResult(result, { title, final = false } = {}) {
  assert.ok(result && typeof result === 'object', 'result 应为对象');
  assert.equal(result.winner, null, '合作结算 winner 必须为 null');
  assert.equal(result.reason, 'island-clear');
  const st = result.stats;
  assert.equal(st.coop, true);
  assert.equal(st.failed, false);
  assert.equal(typeof st.title, 'string');
  assert.ok(st.title.length > 0);
  if (title) assert.equal(st.title, title);
  assert.equal(typeof st.summary, 'string');
  assert.ok(st.summary.length > 0);
  assert.ok(Array.isArray(st.notes), 'notes 必须是数组');
  assert.ok(st.notes.length >= 3);
  for (const note of st.notes) assert.equal(typeof note, 'string', 'notes 每项必须为字符串');
  assert.ok(st.notes.some((n) => /星屑 \d+\/\d+/.test(n)), 'notes 应包含星屑统计');
  assert.ok(st.notes.some((n) => /记忆(碎片)? \d+\/\d+/.test(n)), 'notes 应包含记忆统计');
  if (final) {
    assert.equal(st.title, '星屿全通');
    assert.ok(st.notes.some((n) => /六座信标 6\/6/.test(n)));
    assert.ok(st.notes.some((n) => /全程用时/.test(n)));
  }
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(result)));
}

function findFirstRowChar(isl, ch) {
  for (let y = 0; y < isl.h; y += 1) {
    for (let x = 0; x < isl.w; x += 1) {
      if (isl.rows[y][x] === ch) return [x, y];
    }
  }
  return null;
}

/* ============================== 1. 契约与地图数据 ============================== */

test('插件契约：id / title / tickRate / create 返回标准接口', () => {
  assert.equal(plugin.id, 'star-isles');
  assert.equal(plugin.title, '星屿奇旅');
  assert.ok(Number.isFinite(plugin.tickRate) && plugin.tickRate >= 10 && plugin.tickRate <= 60);
  assert.equal(typeof plugin.create, 'function');
  const g = makeGame(memoryStore());
  for (const fn of ['input', 'tick', 'snapshot', 'events', 'result']) {
    assert.equal(typeof g[fn], 'function', `实例缺少 ${fn}()`);
  }
  const snap = snapshotJson(g);
  assert.equal(snap.status, 'menu');
  assert.deepEqual(g.events(), []);
  assert.equal(g.result(), null);
});

test('地图数据：六座星屿各有不同地图、配色、机关与主题（不是换皮）', () => {
  assert.equal(islands.length, 6);
  assert.equal(new Set(islands.map((i) => i.id)).size, 6);
  assert.equal(new Set(islands.map((i) => i.name)).size, 6);
  assert.equal(new Set(islands.map((i) => i.rows.join('\n'))).size, 6, '六张地图不能重复');
  assert.equal(new Set(islands.map((i) => i.style)).size, 6);
  assert.equal(new Set(islands.map((i) => i.ambient)).size, 6);
  assert.equal(new Set(islands.map((i) => i.mechanic)).size, 6);
  assert.ok(new Set(islands.map((i) => i.palette.accent)).size >= 5, '六座岛的主色应各不相同（首尾同为星海金）');
  assert.equal(new Set(islands.map((i) => `${i.palette.accent}|${i.palette.accent2}`)).size, 6, '六座岛的主/辅色组合都应不同');
  assert.equal(new Set(islands.map((i) => i.palette.floor)).size, 6);
  const allowed = new Set([...'.#~TR^!*=V01oabcdefxyABCDEFGXlm']);
  for (const isl of islands) {
    assert.ok(isl.rows.length >= 10 && isl.w >= 18, `${isl.id} 地图尺寸过小`);
    assert.ok(isl.rows.every((r) => r.length === isl.w), `${isl.id} 每行等宽`);
    for (const row of isl.rows) for (const ch of row) assert.ok(allowed.has(ch), `${isl.id} 出现未定义字符 '${ch}'`);
    assert.ok(isl.stars.length >= 9, `${isl.id} 星屑至少 9 个`);
    assert.ok(isl.memos.length >= 2, `${isl.id} 记忆碎片至少 2 个`);
    assert.equal(isl.lore.length, isl.memos.length, `${isl.id} 每枚记忆碎片都应有台词`);
    assert.ok(isl.tagline && isl.intro && isl.goal && isl.hint, `${isl.id} 应有文案`);
    assert.equal(isl.spawns[0] && isl.spawns[1] ? 1 : 0, 1);
    assert.ok(isl.beacon && isl.beacon.x && isl.beacon.y);
    // 从 P1 出生点出发（忽略星门与危险区）所有收集物、信标、机关都能到达
    const seen = new Set();
    const q = [isl.spawns[0]];
    seen.add(`${isl.spawns[0].tx},${isl.spawns[0].ty}`);
    const walkable = (x, y) => {
      if (x < 0 || y < 0 || x >= isl.w || y >= isl.h) return false;
      const ch = isl.rows[y][x];
      if ('#~TR^lm'.includes(ch)) return false;
      if ('ABCDEFGX='.includes(ch)) return true; // 机关/桥按“最终会打开”做静态连通性检查
      return true;
    };
    while (q.length) {
      const p = q.shift();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = p.tx + dx;
        const ny = p.ty + dy;
        if (!walkable(nx, ny) || seen.has(`${nx},${ny}`)) continue;
        seen.add(`${nx},${ny}`);
        q.push({ tx: nx, ty: ny });
      }
    }
    const entities = [...isl.stars, ...isl.memos, isl.beacon, ...Object.values(isl.platePos || {})];
    for (const item of entities) {
      assert.ok(seen.has(`${item.tx},${item.ty}`), `${isl.id} 的实体 (${item.tx},${item.ty}) 不可达`);
    }
    // 雾灯本身是不可站立的灯柱：要求每盏灯至少有一个可站立的相邻格
    for (const lan of isl.lanterns) {
      const adjacent = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => seen.has(`${lan.tx + dx},${lan.ty + dy}`));
      assert.ok(adjacent, `${isl.id} 的雾灯 (${lan.tx},${lan.ty}) 周围没有可站立格`);
    }
  }
  // 各岛机关配置
  assert.deepEqual(islands[0].gateRules.A.plates, ['a', 'b']);
  assert.equal(islands[0].gateRules.A.mode, 'all');
  assert.equal(islands[0].hazards.length, 0);
  assert.deepEqual(islands[1].gateRules.A.plates, ['a', 'c']);
  assert.deepEqual(islands[1].gateRules.B.plates, ['b', 'd']);
  assert.equal(islands[1].gateRules.A.mode, 'any');
  assert.equal(islands[1].gateRules.B.mode, 'any');
  assert.equal(islands[2].bridge, true);
  assert.equal(islands[2].gateList.length, 0);
  assert.equal(islands[2].bridgeTiles.length, 8);
  assert.ok(islands[2].resonanceRadius > 5 && islands[2].resonanceRadius < 7);
  assert.equal(islands[3].lanterns.length, 2);
  assert.equal(islands[3].gateRules.G.mode, 'lanterns');
  assert.ok(islands[3].lanternWindowMs >= 10000 && islands[3].lanternWindowMs <= 20000);
  assert.equal(islands[4].gateRules.X.mode, 'runes');
  assert.equal(islands[4].gateRules.X.mode, 'runes');
  assert.ok(islands[4].hazards.length >= 6);
  assert.equal(islands[5].gateRules.A.mode, 'all');
  assert.equal(islands[5].gateRules.X.mode, 'runes');
  assert.ok(islands[5].hazards.length >= 6);
  assert.equal(DEFAULT_CHECKPOINT_MS, 20000);
  assert.ok(DEFAULT_CHECKPOINT_MS >= 15000 && DEFAULT_CHECKPOINT_MS <= 30000, '检查点间隔应在 15–30 秒内');
  assert.deepEqual(SAVE_SLOTS, [1, 2, 3]);
  // scanIslandRows 与解析结果一致
  const scanned = scanIslandRows(islands[0].rows);
  assert.equal(scanned.stars.length, islands[0].stars.length);
  assert.equal(scanned.beacon.tx, islands[0].beacon.tx);
  assert.equal(scanned.gates.length, 3);
});

test('资源：原创封面 1280×800、无外链图片/字体；客户端与 CSS 文件就位', () => {
  const coverPath = path.join(ROOT, 'public/art/covers/star-isles.svg');
  const svg = fs.readFileSync(coverPath, 'utf8');
  assert.ok(svg.length > 12000, '封面应是有细节的矢量插画');
  assert.match(svg, /viewBox="0 0 1280 800"/);
  assert.match(svg, /width="1280"/);
  assert.match(svg, /height="800"/);
  assert.ok(svg.includes('星屿奇旅') && svg.includes('STAR ISLES'));
  assert.ok(!/<image\b/i.test(svg), '不允许嵌入位图');
  assert.ok(!/(href|src)\s*=\s*["']https?:/i.test(svg), '不允许外链');
  assert.ok(!/url\(\s*["']?https?:/i.test(svg), '不允许外链资源');
  assert.ok(!/@import|@font-face/i.test(svg), '不允许外链字体');
  assert.ok(!/<script\b/i.test(svg), '封面不应含脚本');
  assert.ok((svg.match(/<path\b/g) || []).length > 40, '封面应有足够矢量细节');
  const clientPath = path.join(ROOT, 'public/js/games/star-isles.js');
  const client = fs.readFileSync(clientPath, 'utf8');
  assert.match(client, /export default \{/);
  assert.match(client, /id:\s*GAME_ID/);
  assert.match(client, /createSaveMenu/);
  assert.match(client, /window\.__starIsles\s*=\s*hook/);
  assert.match(client, /snapshot\.save|safeSave/, '渲染器应消费 snapshot.save');
  assert.ok(!/document\.body\.innerHTML|document\.querySelector\(['"]#stage/.test(client), '不要动 stage 之外的 DOM');
  assert.ok(fs.existsSync(path.join(ROOT, 'public/css/games/star-isles.css')));
  assert.ok(fs.existsSync(path.join(ROOT, 'public/art/games/star-isles/worlds.json')));
});

/* ============================== 2. 存档菜单与存档位 ============================== */

test('菜单：初始 snapshot.save 符合 save-kit 约定；菜单态只接受 save 操作', () => {
  const g = makeGame(memoryStore());
  let snap = g.snapshot();
  assert.equal(snap.status, 'menu');
  assert.deepEqual(Object.keys(snap.save).sort(), ['activeSlot', 'savedAt', 'slots', 'status'].sort());
  assert.equal(snap.save.status, 'menu');
  assert.equal(snap.save.activeSlot, null);
  assert.equal(snap.save.savedAt, null);
  assert.equal(snap.save.slots.length, 3);
  assert.deepEqual(snap.save.slots.map((s) => s.slot), [1, 2, 3]);
  for (const slot of snap.save.slots) {
    assert.equal(slot.empty, true);
    assert.equal(slot.updatedAt, 0);
    assert.equal(typeof slot.title, 'string');
    assert.equal(typeof slot.subtitle, 'string');
    assert.equal(typeof slot.detail, 'string');
  }
  // 菜单态：移动 / 互动 / 未知输入全部忽略
  g.input(0, { type: 'move', x: 1, y: 0 });
  g.input(1, { type: 'interact' });
  g.input(0, { type: 'nonsense', slot: 1 });
  g.input(0, { type: 'save:save', slot: 1 });
  for (let i = 0; i < 30; i += 1) g.tick(DT);
  snap = g.snapshot();
  assert.equal(snap.status, 'menu');
  assert.equal(snap.save.activeSlot, null);
  assert.deepEqual(g.events(), []);
  // 非法存档操作（坏槽位 / 不存在的槽位）全部安全忽略
  const badSlots = [0, 4, -1, '1', 1.5, null, undefined, NaN, Infinity, {}, []];
  for (const bad of badSlots) {
    for (const type of ['save:new', 'save:load', 'save:delete']) {
      assert.doesNotThrow(() => g.input(0, { type, slot: bad }));
      assert.equal(g.snapshot().status, 'menu', `${type} slot=${String(bad)} 不应生效`);
    }
  }
  g.input(0, null);
  g.input(0, undefined);
  g.input(0, []);
  g.input(0, 'save:new');
  g.input(0, { type: 'save:load', slot: 2 });
  assert.equal(g.snapshot().status, 'menu', '空槽 load 不应进入游戏');
  const missing = g.events().filter((e) => e.type === 'save-missing');
  assert.ok(missing.length >= 1, '读空槽应给出 save-missing 反馈事件');
  assert.equal(g.snapshot().save.slots.every((s) => s.empty), true);
});

test('建档：save:new 进入第 1 座，存档元数据/事件/持久化正确', () => {
  const store = memoryStore();
  const g = makeGame(store);
  let snap = g.snapshot();
  g.input(0, { type: 'save:new', slot: 2 });
  snap = g.snapshot();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.island, 0);
  assert.equal(snap.save.status, 'playing');
  assert.equal(snap.save.activeSlot, 2);
  assert.ok(Number.isFinite(snap.save.savedAt) && snap.save.savedAt > 0);
  const slot2 = snap.save.slots[1];
  assert.equal(slot2.empty, false);
  assert.equal(slot2.title, '第 1 座 · 潮灯屿');
  assert.equal(slot2.subtitle, '星屑 0/10 · 记忆 0/2');
  assert.match(slot2.detail, /自动存档/);
  assert.ok(slot2.updatedAt > 0);
  assert.equal(snap.save.slots[0].empty, true);
  assert.equal(snap.save.slots[2].empty, true);
  assert.equal(snap.islandCleared, false);
  assert.equal(snap.players.length, 2);
  const events = g.events();
  assert.ok(events.some((e) => e.type === 'island-enter' && e.island === 0 && e.resumed === false));
  // 已写入 store，且内容为初始存档
  const saved = store.get(2);
  assert.ok(saved, 'slot 2 应已写入 store');
  assert.equal(saved.data.island, 0);
  assert.equal(saved.data.cleared, 0);
  assert.deepEqual(saved.data.star, []);
  assert.deepEqual(saved.data.memo, []);
  assert.equal(saved.data.finished, false);
  assert.equal(saved.meta.title, '第 1 座 · 潮灯屿');
  // 游玩中 save:new / save:load / save:delete 一律忽略
  g.input(1, { type: 'save:new', slot: 1 });
  g.input(1, { type: 'save:load', slot: 2 });
  g.input(1, { type: 'save:delete', slot: 2 });
  assert.equal(g.snapshot().status, 'playing');
  assert.ok(store.get(2), '游玩中不应删掉当前存档');
  assert.equal(store.list().length, 1);
});

test('三个存档位：新建 / 写入 / 读取 / 删除 / 覆盖', async () => {
  const store = memoryStore();
  // 槽 1：建档并拿一颗星
  let d = makeDriver(store, { load: false });
  d.input(0, { type: 'save:new', slot: 1 });
  d.tick(1);
  assert.equal(d.snap.status, 'playing');
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.waitFor(() => d.snap.got.star.length >= 1, 4000, 'P1 拾取星屑');
  d.input(0, { type: 'move', x: 0, y: 0 });
  await new Promise((r) => setTimeout(r, 8));
  // 槽 3：新实例 → 建档（全新第 1 座）
  let h = makeDriver(store, { load: false });
  let menu = h.snap;
  assert.equal(menu.status, 'menu');
  assert.equal(menu.save.activeSlot, 1, '菜单应高亮最近使用的存档位');
  assert.equal(menu.save.slots[0].subtitle, '星屑 1/10 · 记忆 0/2');
  h.input(0, { type: 'save:new', slot: 3 });
  h.tick(1);
  assert.equal(h.snap.status, 'playing');
  assert.equal(h.snap.got.star.length, 0, '新档应从头开始');
  await new Promise((r) => setTimeout(r, 8));
  // 新实例：菜单列出槽 1 与槽 3，activeSlot 指向最近写入的 3
  let m = makeDriver(store, { load: false });
  assert.equal(m.snap.save.slots[0].empty, false);
  assert.equal(m.snap.save.slots[1].empty, true);
  assert.equal(m.snap.save.slots[2].empty, false);
  assert.equal(m.snap.save.activeSlot, 3);
  assert.equal(m.snap.save.slots[2].subtitle, '星屑 0/10 · 记忆 0/2');
  // 读取槽 1：恢复已收集的星屑
  m.input(1, { type: 'save:load', slot: 1 });
  m.tick(1);
  assert.equal(m.snap.status, 'playing');
  assert.equal(m.snap.save.activeSlot, 1);
  assert.ok(m.snap.got.star.length >= 1, '读档应恢复已收集星屑');
  assert.equal(m.snap.players[0].x, 2.5, '读档从出生点开始');
  // 覆盖槽 3：重新开始（乐观：直接覆盖，客户端已做二次确认）
  await new Promise((r) => setTimeout(r, 8));
  let o = makeDriver(store, { load: false });
  assert.equal(o.snap.save.slots[2].empty, false);
  o.input(0, { type: 'save:new', slot: 3 });
  o.tick(1);
  assert.equal(o.snap.save.activeSlot, 3);
  await new Promise((r) => setTimeout(r, 8));
  // 删除槽 3：回到菜单后为空，activeSlot 回落到仍存在的槽 1
  let del = makeDriver(store, { load: false });
  const beforeDel = del.snap.save.slots[2].title;
  assert.equal(beforeDel, '第 1 座 · 潮灯屿');
  del.input(0, { type: 'save:delete', slot: 3 });
  del.tick(1);
  let after = del.snap;
  assert.equal(after.status, 'menu');
  assert.equal(after.save.slots[2].empty, true);
  assert.equal(after.save.activeSlot, 1);
  assert.ok(del.events.some((e) => e.type === 'save-deleted' && e.slot === 3));
  assert.equal(store.get(3), null);
  assert.equal(store.list().length, 1);
  // 删除不存在的槽位：安全无副作用
  del.input(0, { type: 'save:delete', slot: 3 });
  del.tick(1);
  assert.equal(del.snap.save.activeSlot, 1);
  // 删除最后一个槽位 → 菜单全空，activeSlot 为 null
  del.input(0, { type: 'save:delete', slot: 1 });
  del.tick(1);
  after = del.snap;
  assert.equal(after.status, 'menu');
  assert.equal(after.save.slots.every((s) => s.empty), true);
  assert.equal(after.save.activeSlot, null);
  assert.equal(after.save.savedAt, null);
  assert.equal(store.list().length, 0);
  // 再读已删槽位 → 仍留在菜单并提示
  del.events.length = 0;
  del.input(0, { type: 'save:load', slot: 1 });
  del.tick(1);
  assert.equal(del.snap.status, 'menu');
  assert.ok(del.events.some((e) => e.type === 'save-missing'));
});

test('自动存档：拾取星屑/记忆碎片即写盘，读档恢复收集但不重复计数', async () => {
  const store = memoryStore();
  const d = makeDriver(store, { load: false });
  d.input(0, { type: 'save:new', slot: 1 });
  d.tick(1);
  const isl = d.isl();
  // 第一颗星就在出生点右侧（4,6）
  const firstStar = isl.stars.find((s) => s.tx === 4 && s.ty === 6);
  assert.ok(firstStar, '第 1 座出生点旁应有一颗引导星屑');
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.waitFor(() => d.snap.got.star.includes(firstStar.id), 3000, '拾取引导星屑');
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  let entry = store.get(1);
  assert.deepEqual(entry.data.star, [firstStar.id]);
  assert.equal(entry.meta.subtitle, '星屑 1/10 · 记忆 0/2');
  assert.equal(d.snap.save.slots[0].subtitle, '星屑 1/10 · 记忆 0/2');
  assert.equal(d.snap.islandCleared, false);
  // 打开星门后拾取一枚记忆碎片：关键收集也应立刻写盘
  d.walkToTile(0, [isl.platePos.a.tx, isl.platePos.a.ty], { label: 'P1 去踏板 a' });
  d.walkToTile(1, [isl.platePos.b.tx, isl.platePos.b.ty], { label: 'P2 去踏板 b' });
  d.waitFor(() => d.snap.gates.A.open === true, 2500, '星门 A 锁存');
  assert.deepEqual(store.get(1).data.gates, ['A'], '星门打开应写盘');
  const memo = isl.memos[0];
  d.walkToTile(0, [memo.tx, memo.ty], { label: 'P1 穿过星门去拿记忆碎片' });
  assert.ok(d.snap.got.memo.includes(memo.id), '应拾取到记忆碎片');
  entry = store.get(1);
  assert.deepEqual(entry.data.memo, [memo.id]);
  assert.deepEqual(entry.data.gates, ['A']);
  assert.match(entry.meta.subtitle, /记忆 1\/2/);
  assert.ok(d.events.some((e) => e.type === 'collect' && e.kind === 'memory' && e.id === memo.id));
  const gotStarIds = [...d.snap.got.star].sort((a, b) => a - b);
  assert.ok(gotStarIds.includes(firstStar.id));
  assert.match(entry.meta.subtitle, new RegExp(`^星屑 ${gotStarIds.length}\\/10 · 记忆 1\\/2$`));
  // 新实例读档：收集状态与锁存星门恢复，且不会重复计数
  await new Promise((r) => setTimeout(r, 8));
  let d2 = makeDriver(store, { slot: 1 });
  assert.equal(d2.snap.status, 'playing');
  assert.deepEqual([...d2.snap.got.star].sort((a, b) => a - b), gotStarIds);
  assert.deepEqual(d2.snap.got.memo, [memo.id]);
  assert.equal(d2.snap.gates.A.open, true, '锁存星门随存档恢复');
  assert.equal(d2.snap.players[0].x, 2.5);
  d2.tick(10);
  assert.deepEqual([...d2.snap.got.star].sort((a, b) => a - b), gotStarIds, '不重复计数');
  assert.equal(store.get(1).data.star.length, gotStarIds.length);
  // 再拾取另一颗未收集的星屑（西南侧 (6,10)）：摘要同步更新
  const nextStar = isl.stars.find((s) => !gotStarIds.includes(s.id) && s.tx === 6 && s.ty === 10);
  assert.ok(nextStar, '应存在西南侧星屑');
  d2.walkToTile(0, [nextStar.tx, nextStar.ty], { label: 'P1 去拿西南侧星屑' });
  assert.ok(d2.snap.got.star.includes(nextStar.id), '应拾取到新的星屑');
  d2.tick(1);
  const countAfter = d2.snap.got.star.length;
  assert.ok(countAfter > gotStarIds.length);
  assert.equal(store.get(1).meta.subtitle, `星屑 ${countAfter}/10 · 记忆 1/2`);
  assert.equal(d2.snap.save.slots[0].subtitle, `星屑 ${countAfter}/10 · 记忆 1/2`);
});

test('检查点：静止游玩每 20 秒自动写盘一次（即使没有收集）', () => {
  const backing = createMemorySaveStore().scope('star-isles', 'pair-checkpoint');
  const calls = [];
  const spy = {
    get: (slot) => backing.get(slot),
    set: (slot, data, meta) => {
      calls.push({ slot, data: JSON.parse(JSON.stringify(data)), meta: JSON.parse(JSON.stringify(meta || {})) });
      return backing.set(slot, data, meta);
    },
    delete: (slot) => backing.delete(slot),
  };
  const d = makeDriver(spy, { load: false });
  d.input(0, { type: 'save:new', slot: 1 });
  d.tick(1);
  assert.equal(calls.length, 1, '建档立即写盘一次');
  d.advance(19000);
  assert.equal(calls.length, 1, '未到 20 秒不应触发检查点');
  d.advance(1600);
  assert.ok(calls.length >= 2, '超过 20 秒应触发检查点写盘');
  const last = calls[calls.length - 1];
  assert.ok(last.data.playMs >= DEFAULT_CHECKPOINT_MS, `检查点数据 playMs=${last.data.playMs} 应 ≥ 20000`);
  assert.equal(d.snap.island, 0);
  const savedAt = d.snap.save.savedAt;
  assert.ok(Number.isFinite(savedAt) && savedAt > 0);
  // 再过 20 秒会再写一次
  const before = calls.length;
  d.advance(20100);
  assert.ok(calls.length > before, '每个 20 秒周期都应写盘');
  // 收集会在检查点之间额外写盘
  const beforeCollect = calls.length;
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.waitFor(() => d.snap.got.star.length >= 1, 4000, '检查点之间拾取星屑');
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  assert.ok(calls.length > beforeCollect, '拾取应触发即时写盘');
});

test('锁存星门随存档保留：读档后星门仍开着、可直接通过', async () => {
  const store = memoryStore();
  const d = makeDriver(store, { load: false });
  d.input(0, { type: 'save:new', slot: 1 });
  d.tick(1);
  const isl = d.isl();
  const plateA = isl.platePos.a;
  const plateB = isl.platePos.b;
  d.walkToTile(0, [plateA.tx, plateA.ty]);
  d.walkToTile(1, [plateB.tx, plateB.ty]);
  let beforeOpen = store.get(1).data;
  assert.deepEqual(beforeOpen.gates, [], '未开门前存档不应带门状态');
  d.waitFor(() => d.snap.gates.A.open === true, 2500, '星门 A 锁存');
  const afterOpen = store.get(1).data;
  assert.deepEqual(afterOpen.gates, ['A'], '开门后应立即自动存档并记录锁存门');
  assert.ok(d.events.some((e) => e.type === 'gate-open' && e.gate === 'A'));
  // 新实例读档：门保持打开，玩家可从出生点走到门后
  await new Promise((r) => setTimeout(r, 8));
  const d2 = makeDriver(store, { slot: 1 });
  assert.equal(d2.snap.status, 'playing');
  assert.equal(d2.snap.gates.A.open, true, '读档后星门 A 应仍为打开');
  d2.walkTo(0, (x, y) => x === 10 && y === 7, { label: '穿过已开的星门 A' });
  assert.ok(d2.snap.players[0].x > 9, '应能走过原本被星门挡住的区域');
});

test('ctx.store 缺失或异常时优雅降级：游戏可玩，不抛异常', () => {
  // 没有 store
  const g = plugin.create({ players: [{ slot: 0, name: 'A' }, { slot: 1, name: 'B' }], startAt: 0 });
  assert.equal(g.snapshot().status, 'menu');
  assert.equal(g.snapshot().save.slots.every((s) => s.empty), true);
  g.input(0, { type: 'save:new', slot: 1 });
  for (let i = 0; i < 5; i += 1) g.tick(DT);
  let snap = g.snapshot();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.save.slots[0].empty, false);
  assert.equal(snap.save.activeSlot, 1);
  g.input(0, { type: 'move', x: 1, y: 0 });
  for (let i = 0; i < 30; i += 1) g.tick(DT);
  snap = g.snapshot();
  assert.ok(snap.got.star.length >= 1, '没有 store 也能正常收集');
  assert.equal(snap.save.slots[0].empty, false);
  // 没有 store 时，新实例不会继承（仅内存），但自身菜单正常
  const g2 = plugin.create({});
  assert.equal(g2.snapshot().status, 'menu');
  assert.equal(g2.snapshot().save.slots[0].empty, true);
  g2.input(0, { type: 'save:new', slot: 3 });
  g2.tick(DT);
  assert.equal(g2.snapshot().status, 'playing');
  assert.equal(g2.snapshot().save.activeSlot, 3);
  // 坏的 store：方法抛异常 / 返回失败
  const broken = {
    get() {
      throw new Error('boom-get');
    },
    set() {
      return { ok: false, error: 'disk full' };
    },
    delete() {
      throw new Error('boom-delete');
    },
  };
  assert.doesNotThrow(() => {
    const g3 = plugin.create({ store: broken });
    assert.equal(g3.snapshot().status, 'menu');
    g3.input(0, { type: 'save:new', slot: 1 });
    g3.tick(DT);
    assert.equal(g3.snapshot().status, 'playing');
    g3.input(0, { type: 'move', x: 1, y: 0 });
    for (let i = 0; i < 30; i += 1) g3.tick(DT);
    assert.ok(g3.snapshot().got.star.length >= 1);
    g3.input(0, { type: 'move', x: 0, y: 0 });
    for (let i = 0; i < 50; i += 1) g3.tick(DT);
    const s = g3.snapshot();
    assert.equal(s.save.slots[0].empty, false);
    assert.equal(s.save.activeSlot, 1);
    assert.ok(Number.isFinite(s.save.savedAt));
    assert.ok(Array.isArray(g3.events()));
  });
  // 只有 scope() 的根 store 不算可用 store：也按缺失降级
  const rootOnly = createMemorySaveStore();
  assert.doesNotThrow(() => {
    const g4 = plugin.create({ store: rootOnly });
    g4.input(0, { type: 'save:new', slot: 1 });
    g4.tick(DT);
    assert.equal(g4.snapshot().status, 'playing');
  });
});

test('损坏/异常存档数据不影响启动与读档', () => {
  const store = memoryStore();
  // 预先塞入各种奇怪数据
  store.set(1, { island: 999, cleared: -5, star: 'oops', memo: [1, 2, 999, -1, 'x'], gates: ['Z', 'A', 'A', 5], totals: { star: 9999, memo: -3 }, playMs: -50, finished: 'yes' }, { title: 'weird' });
  store.set(2, 'just-a-string', { title: 'bad' });
  store.set(3, { island: 2, cleared: 2, finished: false, star: [0, 0, 1, 999], memo: [2, 2], gates: ['A', 'X', '='], totals: { star: 30, memo: 6 }, playMs: 42000 }, { title: 'ok' });
  assert.doesNotThrow(() => {
    const g = makeGame(store);
    const snap = g.snapshot();
    assert.equal(snap.status, 'menu');
    assert.equal(snap.save.slots[1].empty, true, '非对象数据应视为空槽');
    assert.equal(snap.save.slots[2].empty, false);
    assert.equal(snap.save.slots[2].title, '第 3 座 · 镜湖星桥');
    assert.match(snap.save.slots[2].subtitle, /星屑 2\/10 · 记忆 1\/3/);
    assert.equal(snap.save.slots[0].empty, false, '畸形但可归一化的数据仍可读');
    // 归一化后读档不应崩溃，也不应越界
    g.input(0, { type: 'save:load', slot: 1 });
    for (let i = 0; i < 5; i += 1) g.tick(DT);
    const s1 = g.snapshot();
    if (s1.status === 'playing') {
      assert.ok(s1.island >= 0 && s1.island <= 5);
      assert.ok(s1.got.star.every((id) => Number.isInteger(id) && id >= 0 && id < islands[s1.island].stars.length));
    }
    const g2 = makeGame(store);
    g2.input(0, { type: 'save:load', slot: 3 });
    for (let i = 0; i < 5; i += 1) g2.tick(DT);
    const s2 = g2.snapshot();
    assert.equal(s2.status, 'playing');
    assert.equal(s2.island, 2);
    assert.deepEqual(s2.got.star.sort((a, b) => a - b), [0, 1]);
    assert.deepEqual(s2.got.memo.sort((a, b) => a - b), [2]);
    assert.deepEqual(s2.gates, {}, '镜湖星桥没有星门，不应凭空恢复星门状态');
  });
});

test('真实临时文件存档：createSaveStore(file) 新建/读取/删除均落盘', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'star-isles-save-'));
  const file = path.join(dir, 'saves.json');
  try {
    const rawStore = createSaveStore({ file });
    const scope = rawStore.scope('star-isles', 'pair-file-test');
    const d = makeDriver(scope, { load: false });
    d.input(0, { type: 'save:new', slot: 1 });
    d.tick(1);
    d.input(0, { type: 'move', x: 1, y: 0 });
    d.waitFor(() => d.snap.got.star.length >= 1, 4000, '文件存档模式拾取星屑');
    d.input(0, { type: 'move', x: 0, y: 0 });
    d.tick(1);
    assert.ok(fs.existsSync(file), '存档文件应已写入磁盘');
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    const slot = onDisk.pairs['pair-file-test'].games['star-isles']['1'];
    assert.ok(slot, '磁盘存档应包含 slot 1');
    assert.ok(slot.data.star.length >= 1);
    assert.equal(slot.meta.title, '第 1 座 · 潮灯屿');
    // 重新打开同一个文件（模拟服务器重启）→ 菜单仍能读到
    const rawStore2 = createSaveStore({ file });
    const scope2 = rawStore2.scope('star-isles', 'pair-file-test');
    const d2 = makeDriver(scope2, { slot: 1 });
    assert.equal(d2.snap.status, 'playing');
    assert.ok(d2.snap.got.star.length >= 1);
    assert.equal(d2.snap.save.slots[0].empty, false);
    // 删除后磁盘同步移除
    const g3 = makeGame(scope2);
    assert.equal(g3.snapshot().status, 'menu');
    g3.input(0, { type: 'save:delete', slot: 1 });
    g3.tick(1);
    const onDisk2 = JSON.parse(fs.readFileSync(file, 'utf8'));
    const slots2 = onDisk2.pairs['pair-file-test'].games['star-isles'];
    assert.equal(slots2['1'], undefined);
    assert.equal(g3.snapshot().save.slots[0].empty, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ============================== 3. 移动与碰撞 ============================== */

test('移动：WASD/矢量输入平滑移动，速度约 4.4 格/秒', () => {
  const d = makeDriver(memoryStore(), { load: false });
  d.input(0, { type: 'save:new', slot: 1 });
  d.tick(1);
  const start = d.snap.players[0];
  assert.equal(start.x, 2.5);
  assert.equal(start.y, 6.5);
  // 向右走 0.6 秒（出生点到星屑 4.6 之间有 2.6 格空间，不会撞门）
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(600);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  const moved = d.snap.players[0];
  const dx = moved.x - start.x;
  assert.ok(dx > 2.2 && dx < 3.0, `0.6 秒位移 ${dx.toFixed(2)} 应接近 ${(PLAYER_SPEED * 0.6).toFixed(2)}`);
  assert.ok(Math.abs(moved.y - start.y) < 0.01, '水平移动不应产生纵向偏移');
  // 斜向输入被归一化：不会比直行更快
  const d2 = makeDriver(memoryStore(), { load: false });
  d2.input(0, { type: 'save:new', slot: 1 });
  d2.tick(1);
  d2.input(0, { type: 'move', x: 1, y: 1 });
  d2.advance(500);
  d2.input(0, { type: 'move', x: 0, y: 0 });
  d2.tick(1);
  const p = d2.snap.players[0];
  const diag = Math.hypot(p.x - 2.5, p.y - 6.5);
  assert.ok(diag > 1.6 && diag < 2.5, `斜向 0.5 秒位移 ${diag.toFixed(2)} 应约 2.0–2.2，不应超过速度上限`);
  assert.ok(Math.abs(p.y - 6.5) > 0.4, '斜向输入应真正产生纵向位移');
});

test('边界与碰撞：撞海/撞岩壁/撞关闭的星门都会被挡住，且不穿透', () => {
  const d = makeDriver(memoryStore(), { load: false });
  d.input(0, { type: 'save:new', slot: 1 });
  d.tick(1);
  // 向左：出生点 (2,6) 左侧是海（x=0 列），最多走到 x≈1.28
  d.input(0, { type: 'move', x: -1, y: 0 });
  d.advance(2200);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  let p = d.snap.players[0];
  assert.ok(p.x > 1.0 && p.x < 1.6, `左侧应被海挡住，实际 x=${p.x}`);
  assert.ok(Math.abs(p.y - 6.5) < 0.05);
  // 向上：第 1 行是陆地，第 0 行是海，最多到 y≈1.28
  d.input(0, { type: 'move', x: 0, y: -1 });
  d.advance(3000);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  p = d.snap.players[0];
  assert.ok(p.y > 1.0 && p.y < 1.6, `上方应被海挡住，实际 y=${p.y}`);
  // 向右：星门 A（x=8 列）未开，应停在门左侧
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(4000);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  p = d.snap.players[0];
  assert.ok(p.x < 8 && p.x > 7.2, `关闭的星门应挡住玩家，实际 x=${p.x}`);
  // 从上方绕路也不行：门两侧是岩壁（第 5 行 x=8 是岩壁）
  d.input(0, { type: 'move', x: 0, y: -1 });
  d.advance(1500);
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(1500);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  p = d.snap.players[0];
  assert.ok(p.x < 8, `绕上方也应被岩壁挡住，实际 x=${p.x}, y=${p.y}`);
  // 玩家 2 的出生点在 (2,8)，向左同样是海
  d.input(1, { type: 'move', x: -1, y: 0 });
  d.advance(1500);
  d.input(1, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  const p2 = d.snap.players[1];
  assert.ok(p2.x > 1.0 && p2.x < 1.6, `P2 也应被海挡住，实际 x=${p2.x}`);
});

test('坏输入：非法 move / interact / payload 全部安全处理，不瞬移不崩溃', () => {
  const d = makeDriver(memoryStore(), { load: false });
  d.input(0, { type: 'save:new', slot: 1 });
  d.tick(1);
  const before = { ...d.snap.players[0] };
  const badPayloads = [
    null, undefined, 0, 42, 'move', [], {}, { type: 1 }, { type: 'move' }, { type: 'move', x: NaN, y: 0 },
    { type: 'move', x: Infinity, y: 0 }, { type: 'move', x: '-1', y: 0 }, { type: 'move', x: {}, y: [] },
    { type: 'interact', extra: { huge: 'x'.repeat(20000) } }, { type: 'unknown', x: 1, y: 1 },
  ];
  for (const payload of badPayloads) {
    assert.doesNotThrow(() => d.input(0, payload));
    assert.doesNotThrow(() => d.input(1, payload));
  }
  assert.doesNotThrow(() => d.input(9, { type: 'move', x: 1, y: 0 }));
  assert.doesNotThrow(() => d.input(-1, { type: 'interact' }));
  assert.doesNotThrow(() => d.input('0', { type: 'move', x: 1, y: 0 }));
  assert.doesNotThrow(() => d.input(null, { type: 'interact' }));
  d.tick(2);
  // 非法数值不能造成位移（'－1' 字符串、NaN、Infinity 等都被拒绝）
  let p = d.snap.players[0];
  assert.ok(Math.hypot(p.x - before.x, p.y - before.y) < 0.05, `坏输入不应移动玩家：${JSON.stringify(p)}`);
  // 极大数值被夹紧并归一化：只按 1 格/秒左右? 不，是速度 4.4 格/秒，0.5 秒约 2.2 格
  d.input(0, { type: 'move', x: 1e9, y: -1e9 });
  d.advance(500);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  p = d.snap.players[0];
  const dist = Math.hypot(p.x - before.x, p.y - before.y);
  assert.ok(dist < PLAYER_SPEED * 0.7 + 0.4, `巨大输入应被夹紧到正常速度，实际位移 ${dist.toFixed(2)}`);
  // 非有限 dt 不推进、不抛异常
  const t0 = d.snap.t;
  for (const badDt of [NaN, Infinity, -100, 0, 'x', undefined, null, {}]) {
    assert.doesNotThrow(() => d.g.tick(badDt));
  }
  assert.equal(d.snap.t, t0, '非法 dt 不应推进时间');
  // 超长 type 字符串、超深 payload 不崩溃
  assert.doesNotThrow(() => d.input(0, { type: 'a'.repeat(50000), x: 1 }));
  assert.doesNotThrow(() => d.input(0, { type: 'move', x: 0, y: 0, junk: new Array(100).fill({ a: 1 }) }));
  // snapshot 仍然合法且体积可控
  const snap = snapshotJson(d.g);
  assert.ok(JSON.stringify(snap).length < 12000, 'snapshot 应保持轻量（<12KB）');
});

/* ============================== 4. 六座星屿的机关与信标 ============================== */

test('第 1 座 潮灯屿：必须两人同时踩住两块星纹踏板，星门锁存后不再关闭', () => {
  const store = memoryStore();
  seedSlot(store, 1, 0, { cleared: 0 });
  const d = makeDriver(store, { slot: 1 });
  const isl = d.isl();
  const [ax, ay] = [isl.platePos.a.tx, isl.platePos.a.ty];
  const [bx, by] = [isl.platePos.b.tx, isl.platePos.b.ty];
  // 只有 P1 踩一块：不打开
  d.walkToTile(0, [ax, ay]);
  d.advance(1200);
  assert.equal(d.snap.gates.A.open, false, '只有一块踏板被踩住时星门不应打开');
  assert.equal(d.snap.plates.a, true);
  assert.equal(d.snap.plates.b, false);
  // P2 站上另一块：需要保持一小会儿才锁存
  d.walkToTile(1, [bx, by]);
  assert.equal(d.snap.plates.a && d.snap.plates.b, true, '两人应同时踩在踏板 a/b 上');
  d.advance(250);
  assert.equal(d.snap.gates.A.open, false, '刚踩上时还不应立刻开门');
  assert.ok(d.snap.gates.A.p > 0 && d.snap.gates.A.p < 1, '应能看到锁存进度');
  d.waitFor(() => d.snap.gates.A.open === true, 1500, '星门 A 锁存');
  assert.equal(d.snap.gates.A.p, 1);
  assert.ok(d.events.some((e) => e.type === 'gate-open' && e.gate === 'A'));
  // 离开踏板星门不关闭（锁存）
  d.walkToTile(0, [ax, ay - 1]);
  d.advance(300);
  assert.equal(d.snap.gates.A.open, true, '锁存星门离开踏板后仍应保持打开');
  assert.equal(d.snap.plates.a, false);
  // 两人到岛心，一起点亮信标
  const beacon = [isl.beacon.tx, isl.beacon.ty];
  d.walkToTile(0, beacon, { label: 'P1 去信标' });
  d.walkToTile(1, beacon, { label: 'P2 去信标' });
  d.interact(0);
  d.tick(2);
  assert.equal(d.snap.beacon.lit, false, '只有一人互动时信标不应点亮');
  d.interact(1);
  assert.equal(d.snap.beacon.lit, true, '两人都互动后信标点亮');
  assert.ok(d.snap.islandCleared);
  assert.ok(d.events.some((e) => e.type === 'beacon-lit' && e.island === 0));
  const result = waitResult(d);
  assertCoopResult(result, { title: '第 1 座星屿 · 完成' });
  assert.ok(result.stats.notes.some((n) => /已点亮 1\/6/.test(n)));
  // 解锁后存档推进到第 2 座
  const saved = store.get(1);
  assert.equal(saved.data.island, 1);
  assert.equal(saved.data.cleared, 1);
  assert.equal(saved.data.finished, false);
  assert.deepEqual(saved.data.star, []);
  assert.equal(saved.meta.title, '第 2 座 · 风歌草甸');
  assert.match(saved.meta.subtitle, /^星屑 0\/10 · 记忆 0\/3$/);
  // 结算后输入被忽略、不会产生第二个结果
  assert.doesNotThrow(() => d.input(0, { type: 'move', x: 1, y: 0 }));
  assert.doesNotThrow(() => d.input(1, { type: 'interact' }));
  d.tick(2);
  assert.equal(d.g.result(), result);
});

test('第 2 座 风歌草甸：踩板让搭档先过，再从门对面接力（星门可开可关）', () => {
  const store = memoryStore();
  seedSlot(store, 1, 1, { cleared: 1, totals: { star: 10, memo: 2 }, gates: [] });
  const d = makeDriver(store, { slot: 1 });
  const isl = d.isl();
  assert.equal(isl.id, 'wind-meadow');
  const tile = (ch) => [isl.platePos[ch].tx, isl.platePos[ch].ty];
  // 没有人踩板：P2 尝试直接穿第一道星门会被挡住
  d.input(1, { type: 'move', x: 1, y: 0 });
  d.advance(2500);
  d.input(1, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  assert.ok(d.snap.players[1].x < 8, `无人踩板时 P2 不应穿过星门 A（x=${d.snap.players[1].x}）`);
  assert.equal(d.snap.gates.A.open, false);
  // P1 去踩 a；P2 趁门开着走到对面 c
  d.walkToTile(0, tile('a'));
  d.waitFor(() => d.snap.gates.A.open === true, 1200, 'P1 踩 a 打开 A');
  d.walkToTile(1, tile('c'), { label: 'P2 趁门开走到 c' });
  assert.ok(d.snap.players[1].x > 9, 'P2 应已穿过第一道星门');
  assert.equal(d.snap.gates.A.open, true, 'P2 踩住 c 后 A 仍开');
  // P1 离开 a 去踩 b：c 继续撑住 A，P1 可穿过 A 到 b
  d.walkToTile(0, tile('b'), { label: 'P1 穿过 A 去 b' });
  assert.ok(d.snap.players[0].x > 9, 'P1 应已穿过 A');
  assert.equal(d.snap.gates.A.open, true, 'P2 还踩在 c 上，A 仍开');
  assert.equal(d.snap.gates.B.open, true, 'P1 踩住 b 打开 B');
  // P2 从 c 穿 B 到 d
  d.walkToTile(1, tile('d'), { label: 'P2 穿过 B 到 d' });
  assert.ok(d.snap.players[1].x > 17, 'P2 应已穿过第二道星门 B');
  // P1 离开 b 穿 B（d 撑住 B）到信标
  const beacon = [isl.beacon.tx, isl.beacon.ty];
  d.walkToTile(0, beacon, { label: 'P1 穿过 B 去信标' });
  assert.equal(d.snap.gates.B.open, true, 'P2 在 d 上撑住 B');
  assert.equal(d.snap.gates.A.open, false, 'a、c 都离开后接力门 A 关闭');
  d.walkToTile(1, beacon, { label: 'P2 去信标' });
  d.interact(0);
  d.tick(2);
  d.interact(1);
  const result = waitResult(d);
  assertCoopResult(result, { title: '第 2 座星屿 · 完成' });
  assert.equal(store.get(1).data.island, 2);
  assert.equal(store.get(1).data.cleared, 2);
});

test('第 2 座 接力门关闭时不会把站在门格里的玩家卡死', () => {
  const store = memoryStore();
  seedSlot(store, 1, 1, { cleared: 1, totals: { star: 10, memo: 2 }, gates: [] });
  const d = makeDriver(store, { slot: 1 });
  const isl = d.isl();
  const a = [isl.platePos.a.tx, isl.platePos.a.ty];
  d.walkToTile(0, a);
  d.waitFor(() => d.snap.gates.A.open === true, 1200, 'P1 踩 a 打开 A');
  // P2 穿过星门走到门格正中间（8,7 中心）停下
  d.walkToTile(1, [8, 7], { label: 'P2 停在门格' });
  assert.equal(d.snap.gates.A.open, true);
  // P1 离开踏板 → 门关闭，P2 正好在门格上
  d.walkToTile(0, [a[0], a[1] - 1]);
  d.advance(300);
  assert.equal(d.snap.gates.A.open, false, '无人踩板后接力门应关闭');
  // P2 仍能走出门格（不会被关在门里）
  const gateTileX = Math.floor(d.snap.players[1].x);
  if (gateTileX === 8) {
    d.input(1, { type: 'move', x: 1, y: 0 });
    d.advance(700);
    d.input(1, { type: 'move', x: 0, y: 0 });
    d.tick(1);
    assert.ok(d.snap.players[1].x > 8.3, `P2 应能从关闭的门格走出，实际 x=${d.snap.players[1].x}`);
  }
});

test('第 3 座 镜湖星桥：两人靠近星桥才亮；步调一致可过湖，分开太远会被阻断', () => {
  const store = memoryStore();
  seedSlot(store, 1, 2, { cleared: 2, totals: { star: 20, memo: 4 }, gates: [] });
  const d = makeDriver(store, { slot: 1 });
  const isl = d.isl();
  assert.equal(isl.id, 'mirror-lake');
  assert.equal(d.snap.gates && Object.keys(d.snap.gates).length, 0, '本岛没有星门，只有共鸣星桥');
  assert.ok(d.snap.bridge && d.snap.bridge.radius > 5);
  // 初始两人都在西岸出生点附近，距离近 → 共鸣激活
  assert.equal(d.snap.bridge.active, true, '出生点两人靠近时共鸣应激活');
  // P1 先走到上桥口；P2 留在出生点 → 距离拉开后共鸣断开，P1 不能踏上桥面
  d.walkToTile(0, [10, 5], { label: 'P1 到上桥口' });
  assert.equal(d.snap.bridge.active, false, 'P2 还在出生点时两人距离应超出共鸣半径');
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(1000);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  assert.ok(d.snap.players[0].x < 11, `共鸣断开时不能踏上星桥，实际 x=${d.snap.players[0].x}`);
  // P2 走到下桥口：两人分处两座桥的桥头，距离约 5 → 共鸣恢复
  d.walkToTile(1, [10, 10], { label: 'P2 到下桥口' });
  d.waitFor(() => d.snap.bridge.active === true, 800, '两人到桥头后共鸣恢复');
  // 两人同步过桥（P1 走上桥、P2 走下桥）
  d.syncWalk([
    { slot: 0, x: 15.5, y: 5.5 },
    { slot: 1, x: 15.5, y: 10.5 },
  ], { timeoutMs: 6000 });
  assert.ok(d.snap.players[0].x > 15 && d.snap.players[1].x > 15, '两人都应到达东岸');
  // 到东岸后各自散开，共鸣断开但不会把已经上岸的人困住
  assert.equal(d.snap.status, 'playing');
  // 一起到东岸信标
  const beacon = [isl.beacon.tx, isl.beacon.ty];
  d.walkToTile(0, beacon, { label: 'P1 去信标' });
  d.walkToTile(1, beacon, { label: 'P2 去信标' });
  d.interact(0);
  d.tick(2);
  d.interact(1);
  const result = waitResult(d);
  assertCoopResult(result, { title: '第 3 座星屿 · 完成' });
  assert.equal(store.get(1).data.island, 3);
});

test('第 3 座 镜湖星桥：一人走太快把共鸣拉断时会被“卡”在桥上，搭档靠近即可恢复', () => {
  const store = memoryStore();
  seedSlot(store, 1, 2, { cleared: 2, totals: { star: 20, memo: 4 }, gates: [] });
  const d = makeDriver(store, { slot: 1 });
  // 两人先到各自桥头
  d.walkToTile(0, [10, 5]);
  d.walkToTile(1, [10, 10]);
  d.waitFor(() => d.snap.bridge.active === true, 800, '桥头共鸣');
  // P1 先走到桥面中段（不出桥），P2 仍停在桥头
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(560);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  const mid = d.snap.players[0];
  assert.ok(mid.x > 11.5 && mid.x < 14, `P1 应在桥面中段，实际 x=${mid.x.toFixed(2)}`);
  // P2 沿西岸往回走拉开距离 → 共鸣断开
  d.input(1, { type: 'move', x: -1, y: 0 });
  d.advance(1400);
  d.input(1, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  assert.equal(d.snap.bridge.active, false, 'P2 走远后共鸣应断开');
  // 桥面暗着：P1 继续向右走不动，无法独自到对岸
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(900);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  const stuck = d.snap.players[0];
  assert.ok(stuck.x < 14 && stuck.x < 15, `共鸣断开后不能独自走到对岸，实际 x=${stuck.x.toFixed(2)}`);
  // P2 沿西岸走到 P1 附近（同一侧岸边）→ 共鸣恢复
  d.walkToTile(1, [10, 6], { label: 'P2 沿西岸靠近 P1' });
  d.waitFor(() => d.snap.bridge.active === true, 800, 'P2 靠近后共鸣恢复');
  // P1 趁共鸣稳定继续走到东岸
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(1600);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  assert.ok(d.snap.players[0].x > 15, `共鸣恢复后 P1 应能到达东岸，实际 x=${d.snap.players[0].x}`);
});

test('第 4 座 雾海灯塔：两盏雾灯 14 秒内同时亮起才开雾门；超时熄灭可重来', () => {
  const store = memoryStore();
  seedSlot(store, 1, 3, { cleared: 3, totals: { star: 30, memo: 6 }, gates: [] });
  const d = makeDriver(store, { slot: 1 });
  const isl = d.isl();
  assert.equal(isl.id, 'fogsea-light');
  const l0 = isl.lanterns[0];
  const l1 = isl.lanterns[1];
  const windowMs = isl.lanternWindowMs;
  assert.ok(windowMs >= 10000 && windowMs <= 20000);
  // 两人各自走到一盏雾灯旁（隔着半座岛，需要分头）
  d.walkNear(0, l0.tx, l0.ty);
  d.walkNear(1, l1.tx, l1.ty);
  // 还没互动：雾门关着
  assert.equal(d.snap.lanterns[0].lit, false);
  assert.equal(d.snap.lanterns[1].lit, false);
  assert.equal(d.snap.gates.G.open, false);
  assert.equal(d.snap.gates.G.p, 0);
  // 只点亮一盏：雾门不开；倒计时在走；过了窗口时间熄灭
  d.interact(0);
  assert.equal(d.snap.lanterns[0].lit, true, 'P1 点亮雾灯 l');
  assert.ok(d.snap.lanterns[0].remain > windowMs - 500 && d.snap.lanterns[0].remain <= windowMs);
  assert.equal(d.snap.gates.G.open, false, '只有一盏亮时雾门不开');
  d.tick(5);
  assert.ok(d.snap.lanterns[0].remain < windowMs, '雾灯倒计时应递减');
  // 留在灯旁等它熄灭（超过 14 秒窗口）
  d.advance(windowMs + 500);
  assert.equal(d.snap.lanterns[0].lit, false, '超过窗口时间雾灯应熄灭');
  assert.ok(d.events.some((e) => e.type === 'lantern-fade' && e.index === 0), '应发出熄灭事件');
  assert.equal(d.snap.gates.G.open, false);
  // 两人重新站到灯旁（P1 走回），先后点亮两盏 → 雾门锁存
  d.walkNear(0, l0.tx, l0.ty);
  d.interact(0);
  assert.equal(d.snap.lanterns[0].lit, true);
  d.interact(1);
  assert.equal(d.snap.lanterns[1].lit, true, '第二盏也应亮起');
  assert.equal(d.snap.gates.G.open, true, '两盏同时亮 → 雾门打开');
  d.waitFor(() => d.snap.lanterns[0].done === true && d.snap.lanterns[1].done === true, 500, '双灯齐明状态');
  assert.ok(d.events.some((e) => e.type === 'gate-open' && e.gate === 'G'));
  // 雾门锁存：即使过一会儿也不熄灭
  d.advance(1000);
  assert.equal(d.snap.lanterns[0].lit, true);
  assert.equal(d.snap.gates.G.open, true);
  // 存档记录锁存门 G
  assert.deepEqual(store.get(1).data.gates, ['G']);
  // 两人穿过雾门到灯塔下（南侧小湾）一起点亮信标
  const beacon = [isl.beacon.tx, isl.beacon.ty];
  d.walkToTile(0, beacon, { label: 'P1 穿过雾门去灯塔' });
  d.walkToTile(1, beacon, { label: 'P2 穿过雾门去灯塔' });
  d.interact(0);
  d.tick(2);
  d.interact(1);
  const result = waitResult(d);
  assertCoopResult(result, { title: '第 4 座星屿 · 完成' });
  assert.equal(store.get(1).data.island, 4);
});

test('第 4 座 雾海灯塔：已锁存的雾门随存档保留，读档后双灯齐明、不再熄灭', () => {
  const store = memoryStore();
  seedSlot(store, 1, 3, { cleared: 3, totals: { star: 30, memo: 6 }, gates: ['G'] });
  const d = makeDriver(store, { slot: 1 });
  const isl = d.isl();
  assert.equal(isl.id, 'fogsea-light');
  assert.equal(d.snap.gates.G.open, true, '读档后锁存的雾门应仍打开');
  assert.ok(d.snap.lanterns.every((l) => l.lit === true && l.done === true), '读档后两盏雾灯应保持齐明');
  d.advance(16000); // 超过 14 秒窗口
  assert.equal(d.snap.gates.G.open, true, '锁存雾门不应超时关闭');
  assert.ok(d.snap.lanterns.every((l) => l.lit === true), '双灯齐明后不应再熄灭');
  const beacon = [isl.beacon.tx, isl.beacon.ty];
  d.walkToTile(0, beacon, { label: 'P1 穿过雾门去灯塔' });
  d.walkToTile(1, beacon, { label: 'P2 穿过雾门去灯塔' });
  d.interact(0);
  d.tick(2);
  d.interact(1);
  const result = waitResult(d);
  assertCoopResult(result, { title: '第 4 座星屿 · 完成' });
  assert.equal(store.get(1).data.island, 4);
});

test('第 5 座 星烬峡谷：双生星印分认 P1/P2，同时站定才开星烬之门；熔火会送回起点', () => {
  const store = memoryStore();
  seedSlot(store, 1, 4, { cleared: 4, totals: { star: 40, memo: 8 }, gates: [] });
  const d = makeDriver(store, { slot: 1 });
  const isl = d.isl();
  assert.equal(isl.id, 'ember-canyon');
  const rx = [isl.runes.p1[0].tx, isl.runes.p1[0].ty];
  const ry = [isl.runes.p2[0].tx, isl.runes.p2[0].ty];
  // P1 一个人站上自己的星印：不会开门（必须两人同时站定才会累积共鸣）
  d.walkToTile(0, rx);
  d.advance(1200);
  assert.equal(d.snap.runes.p1, true);
  assert.equal(d.snap.runes.p2, false);
  assert.equal(d.snap.gates.X.open, false, '只有 P1 站星印时门不应打开');
  assert.equal(d.snap.runes.p, 0, '缺少另一枚星印时不应累积进度');
  // P2 站上错误的星印（P1 的 x）也不算
  d.walkToTile(1, rx, { label: 'P2 站到 P1 的星印上' });
  d.advance(900);
  assert.equal(d.snap.gates.X.open, false, 'P2 站在 P1 的星印上不算数');
  assert.equal(d.snap.runes.p2, false);
  // P2 走到 P2 星印：两人同时站定 → 星烬之门锁存
  d.walkToTile(1, ry, { label: 'P2 走到自己的星印' });
  d.waitFor(() => d.snap.gates.X.open === true, 2500, '星烬之门 X 打开');
  assert.ok(d.events.some((e) => e.type === 'gate-open' && e.gate === 'X'));
  assert.deepEqual(store.get(1).data.gates, ['X']);
  // 熔火测试：P1 走到熔火旁 (7,4)，再向右踩进熔火 (8,4) → 被送回起点并眩晕
  d.walkToTile(0, [7, 4], { label: 'P1 走到熔火旁' });
  d.events.length = 0;
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.waitFor(() => d.snap.players[0].stun > 0, 2500, '踩到熔火被送回起点');
  d.input(0, { type: 'move', x: 0, y: 0 });
  const respawned = d.snap.players[0];
  assert.ok(Math.abs(respawned.x - 4.5) < 0.2 && Math.abs(respawned.y - 7.5) < 0.2, `应回到 P1 出生点附近，实际 ${JSON.stringify(respawned)}`);
  assert.ok(d.events.some((e) => e.type === 'hazard' && e.slot === 0));
  // 眩晕期间不能移动
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(200);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  assert.ok(Math.abs(d.snap.players[0].x - respawned.x) < 0.05, '眩晕期间不能移动');
  // 眩晕结束后恢复正常
  d.advance(1000);
  d.walkTo(0, (x, y) => x === 10 && y === 2, { label: 'P1 眩晕结束后继续前行' });
  // 过门到东岸，避开熔火走到信标
  const beacon = [isl.beacon.tx, isl.beacon.ty];
  d.walkToTile(0, beacon, { label: 'P1 去信标' });
  d.walkToTile(1, beacon, { label: 'P2 去信标' });
  d.interact(0);
  d.tick(2);
  d.interact(1);
  const result = waitResult(d);
  assertCoopResult(result, { title: '第 5 座星屿 · 完成' });
  assert.equal(store.get(1).data.island, 5);
  assert.equal(store.get(1).meta.title, '第 6 座 · 星穹之巅');
});

test('第 6 座 星穹之巅：双星踏板 → 双生星印 → 双人信标，终章结算“星屿全通”', async () => {
  const store = memoryStore();
  seedSlot(store, 1, 5, { cleared: 5, totals: { star: 30, memo: 6 }, star: [], memo: [], gates: [] });
  const d = makeDriver(store, { slot: 1 });
  const isl = d.isl();
  assert.equal(isl.id, 'astral-summit');
  const plateA = [isl.platePos.a.tx, isl.platePos.a.ty];
  const plateB = [isl.platePos.b.tx, isl.platePos.b.ty];
  const rx = [isl.runes.p1[0].tx, isl.runes.p1[0].ty];
  const ry = [isl.runes.p2[0].tx, isl.runes.p2[0].ty];
  // 阶段 0：第一道星门 A 关闭，后面的区域到不了
  assert.equal(d.snap.gates.A.open, false);
  assert.equal(d.snap.gates.X.open, false);
  // 阶段 1：两人同时踩住 a、b → A 锁存
  d.walkToTile(0, plateA);
  d.walkToTile(1, plateB);
  d.waitFor(() => d.snap.gates.A.open === true, 2500, '终章星门 A 锁存');
  assert.ok(d.events.some((e) => e.type === 'gate-open' && e.gate === 'A'));
  assert.deepEqual(store.get(1).data.gates, ['A']);
  // 阶段 2：各自站上属于自己的星印 → X 锁存
  d.walkToTile(0, rx, { label: 'P1 去 x 星印' });
  d.walkToTile(1, ry, { label: 'P2 去 y 星印' });
  d.waitFor(() => d.snap.gates.X.open === true, 2500, '终章星门 X 锁存');
  assert.ok(d.events.some((e) => e.type === 'gate-open' && e.gate === 'X'));
  assert.deepEqual(store.get(1).data.gates, ['A', 'X'], '两个锁存星门都应写入存档');
  // 阶段 3：两人到穹顶信标，先后互动
  const beacon = [isl.beacon.tx, isl.beacon.ty];
  d.walkToTile(0, beacon, { label: 'P1 去信标' });
  d.walkToTile(1, beacon, { label: 'P2 去信标' });
  d.interact(0);
  d.tick(2);
  assert.equal(d.snap.beacon.lit, false);
  assert.deepEqual(d.snap.beacon.armed, [true, false]);
  d.interact(1);
  assert.equal(d.snap.beacon.lit, true);
  assert.ok(d.snap.islandCleared);
  assert.ok(d.events.some((e) => e.type === 'beacon-lit' && e.final === true));
  const result = waitResult(d);
  assertCoopResult(result, { final: true });
  assert.equal(result.stats.title, '星屿全通');
  // 最终存档：全通标记、清零星门、统计累计
  const saved = store.get(1);
  assert.equal(saved.data.island, 5);
  assert.equal(saved.data.cleared, 6);
  assert.equal(saved.data.finished, true);
  assert.equal(saved.data.replay, false);
  assert.deepEqual(saved.data.gates, []);
  assert.equal(saved.meta.title, '星屿全通');
  assert.match(saved.meta.detail, /六岛终章/);
  assert.ok(saved.data.totals.star >= 30);
  // 新实例：菜单显示星屿全通；点继续旅程 = 重温终章（不破坏全通记录）
  await new Promise((r) => setTimeout(r, 8));
  let again = makeDriver(store, { load: false });
  assert.equal(again.snap.status, 'menu');
  assert.equal(again.snap.save.slots[0].title, '星屿全通');
  assert.match(again.snap.save.slots[0].subtitle, /六座信标全部点亮/);
  again.input(0, { type: 'save:load', slot: 1 });
  again.tick(1);
  assert.equal(again.snap.status, 'playing');
  assert.equal(again.snap.island, 5);
  assert.equal(again.snap.cleared, 6);
  assert.equal(again.snap.finished, true);
  assert.equal(again.snap.replay, true);
  assert.equal(again.snap.gates.A.open, false, '重温终章从星门关闭状态重新开始');
  assert.equal(again.snap.beacon.lit, false);
  assert.deepEqual(again.snap.got.star, []);
});

test('信标：必须两人都在范围内各自互动；一方离开范围会取消就位；单人或分开不算', () => {
  const store = memoryStore();
  // 用第 1 座，预置已锁存 A 门，方便直接走到信标
  seedSlot(store, 1, 0, { cleared: 0, gates: ['A'], star: [5], memo: [] });
  const d = makeDriver(store, { slot: 1 });
  const isl = d.isl();
  assert.equal(d.snap.gates.A.open, true, '预置锁存门应恢复');
  const beacon = [isl.beacon.tx, isl.beacon.ty];
  d.walkToTile(0, beacon, { label: 'P1 去信标' });
  // P1 一人互动：只是就位，不点亮
  d.interact(0);
  assert.equal(d.snap.beacon.lit, false);
  assert.deepEqual(d.snap.beacon.armed, [true, false]);
  assert.ok(d.events.some((e) => e.type === 'beacon-arm' && e.slot === 0 && e.armed === true));
  // P1 走开（向左离开信标范围）→ 就位取消
  d.input(0, { type: 'move', x: -1, y: 0 });
  d.waitFor(() => d.snap.beacon.armed[0] === false, 2500, '离开信标范围后取消就位');
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  assert.ok(!d.snap.beacon.lit);
  // P2 走到信标旁单独互动：只就位自己
  d.walkToTile(1, beacon, { label: 'P2 去信标' });
  d.interact(1);
  d.tick(2);
  assert.equal(d.snap.beacon.lit, false, '只有 P2 就位时不应点亮');
  assert.deepEqual(d.snap.beacon.armed, [false, true]);
  // P1 回来并互动 → 两人都在范围内且都就位 → 点亮
  d.walkToTile(0, beacon, { label: 'P1 回到信标' });
  d.interact(0);
  assert.equal(d.snap.beacon.lit, true, '两人都在信标旁且都互动后应点亮');
  const result = waitResult(d);
  assertCoopResult(result, { title: '第 1 座星屿 · 完成' });
  assert.equal(result.winner, null);
});

/* ============================== 5. 全流程推进 ============================== */

test('完整流程：六座星屿依次通关，存档自动推进，最终星屿全通', async () => {
  const store = memoryStore();
  // 建档
  let setup = makeDriver(store, { load: false });
  setup.input(0, { type: 'save:new', slot: 1 });
  setup.tick(1);
  assert.equal(setup.snap.status, 'playing');
  const titles = [
    '第 1 座星屿 · 完成',
    '第 2 座星屿 · 完成',
    '第 3 座星屿 · 完成',
    '第 4 座星屿 · 完成',
    '第 5 座星屿 · 完成',
    '星屿全通',
  ];
  const seenIslands = [];
  for (let n = 0; n < 6; n += 1) {
    await new Promise((r) => setTimeout(r, 6));
    const d = makeDriver(store, { slot: 1 });
    assert.equal(d.snap.status, 'playing', `第 ${n + 1} 座应能从菜单读档进入`);
    const isl = d.isl();
    seenIslands.push(isl.id);
    assert.equal(d.snap.island, n);
    assert.equal(d.snap.cleared, n);
    d.events.length = 0;
    // 每座岛开始都能正常读档/移动
    d.tick(3);
    assert.ok(d.snap.players.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y)));
    const beacon = [isl.beacon.tx, isl.beacon.ty];
    if (isl.id === 'tide-lantern') {
      d.walkToTile(0, [isl.platePos.a.tx, isl.platePos.a.ty]);
      d.walkToTile(1, [isl.platePos.b.tx, isl.platePos.b.ty]);
      d.waitFor(() => d.snap.gates.A.open === true, 2500, 'A 门');
    } else if (isl.id === 'wind-meadow') {
      d.walkToTile(0, [isl.platePos.a.tx, isl.platePos.a.ty]);
      d.waitFor(() => d.snap.gates.A.open === true, 1500, 'A 门');
      d.walkToTile(1, [isl.platePos.c.tx, isl.platePos.c.ty]);
      d.walkToTile(0, [isl.platePos.b.tx, isl.platePos.b.ty]);
      d.walkToTile(1, [isl.platePos.d.tx, isl.platePos.d.ty]);
    } else if (isl.id === 'mirror-lake') {
      d.walkToTile(0, [10, 5]);
      d.walkToTile(1, [10, 10]);
      d.waitFor(() => d.snap.bridge.active === true, 1000, '共鸣');
      d.syncWalk([{ slot: 0, x: 15.5, y: 5.5 }, { slot: 1, x: 15.5, y: 10.5 }]);
    } else if (isl.id === 'fogsea-light') {
      const [l0, l1] = isl.lanterns;
      d.walkNear(0, l0.tx, l0.ty);
      d.walkNear(1, l1.tx, l1.ty);
      d.interact(0);
      d.interact(1);
      d.waitFor(() => d.snap.gates.G.open === true, 1000, 'G 门');
    } else if (isl.id === 'ember-canyon') {
      d.walkToTile(0, [isl.runes.p1[0].tx, isl.runes.p1[0].ty]);
      d.walkToTile(1, [isl.runes.p2[0].tx, isl.runes.p2[0].ty]);
      d.waitFor(() => d.snap.gates.X.open === true, 2500, 'X 门');
    } else if (isl.id === 'astral-summit') {
      d.walkToTile(0, [isl.platePos.a.tx, isl.platePos.a.ty]);
      d.walkToTile(1, [isl.platePos.b.tx, isl.platePos.b.ty]);
      d.waitFor(() => d.snap.gates.A.open === true, 2500, 'A 门');
      d.walkToTile(0, [isl.runes.p1[0].tx, isl.runes.p1[0].ty]);
      d.walkToTile(1, [isl.runes.p2[0].tx, isl.runes.p2[0].ty]);
      d.waitFor(() => d.snap.gates.X.open === true, 2500, 'X 门');
    }
    d.walkToTile(0, beacon, { label: `P1 去第 ${n + 1} 座信标` });
    d.walkToTile(1, beacon, { label: `P2 去第 ${n + 1} 座信标` });
    d.interact(0);
    d.tick(2);
    d.interact(1);
    const result = waitResult(d);
    assertCoopResult(result, { title: titles[n], final: n === 5 });
    // 完成后的存档检查
    const saved = store.get(1);
    assert.equal(saved.data.cleared, n + 1);
    if (n < 5) {
      assert.equal(saved.data.island, n + 1);
      assert.equal(saved.data.finished, false);
      assert.equal(saved.data.star.length, 0);
      assert.equal(saved.meta.title, `第 ${n + 2} 座 · ${islands[n + 1].name}`);
    } else {
      assert.equal(saved.data.finished, true);
      assert.equal(saved.data.island, 5);
      assert.equal(saved.meta.title, '星屿全通');
    }
  }
  assert.deepEqual(seenIslands, islands.map((i) => i.id), '应按顺序走完六座不同星屿');
  // 最终菜单与新实例
  await new Promise((r) => setTimeout(r, 8));
  const menuGame = makeGame(store);
  const menu = menuGame.snapshot();
  assert.equal(menu.status, 'menu');
  assert.equal(menu.save.slots[0].title, '星屿全通');
  assert.equal(menu.save.activeSlot, 1);
  // 存档位元数据记录完整
  assert.ok(store.get(1).data.playMs > 0);
  assert.equal(store.get(1).data.cleared, 6);
});

/* ============================== 6. 客户端资源/接口补充 ============================== */

test('客户端渲染器：save-kit 约定字段、输入协议与六岛提示文案覆盖', () => {
  const client = fs.readFileSync(path.join(ROOT, 'public/js/games/star-isles.js'), 'utf8');
  // 读取存档输入的三种类型
  for (const token of ['save:new', 'save:load', 'save:delete']) assert.ok(client.includes(token), `客户端应处理 ${token}`);
  // 输入发送
  for (const token of ["type: 'move'", "type: 'interact'"]) assert.ok(client.includes(token), `客户端应发送 ${token}`);
  // 移动端：摇杆与互动按钮
  assert.match(client, /si-stick/);
  assert.match(client, /si-act/);
  // 音效走共享 audio
  assert.match(client, /audio\?\.sfx\?\.\(|audio\.sfx\(/);
  assert.ok(!/new Audio\(|AudioContext\(/.test(client), '不要自行创建音频上下文/音频元素');
  // 不直接改 stage 之外的 DOM 或全局样式
  assert.ok(!/document\.head\.appendChild|document\.body\.appendChild/.test(client));
  // 六座岛的文案（来自 worlds.json）在数据里都有提示与目标
  for (const isl of islands) {
    assert.ok(isl.goal.length >= 10);
    assert.ok(isl.hint.length >= 8);
    assert.ok(isl.intro.length >= 20);
  }
  // 菜单提示应与实现一致
  assert.ok(client.includes('3 个本地存档位'));
  assert.ok(client.includes('每 20 秒自动存档'));
});

test('共玩体验：两名玩家的移动/位置都出现在同一份 snapshot 中，且各自独立', () => {
  const store = memoryStore();
  const d = makeDriver(store, { load: false });
  d.input(0, { type: 'save:new', slot: 1 });
  d.tick(1);
  const p0 = { ...d.snap.players[0] };
  const p1 = { ...d.snap.players[1] };
  // P1 向右走，P2 留在原地
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(400);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  const q0 = d.snap.players[0];
  const q1 = d.snap.players[1];
  assert.ok(q0.x > p0.x + 1, 'P1 应已移动');
  assert.ok(Math.abs(q1.x - p1.x) < 0.01 && Math.abs(q1.y - p1.y) < 0.01, 'P2 不应被 P1 的输入带着走');
  // P2 向上走，P1 不动
  d.input(1, { type: 'move', x: 0, y: -1 });
  d.advance(300);
  d.input(1, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  assert.ok(d.snap.players[1].y < q1.y - 0.8, 'P2 应能独立移动');
  assert.ok(Math.abs(d.snap.players[0].x - q0.x) < 0.01, 'P1 不应被 P2 的输入带着走');
  // snapshot 中同时包含两人的位置与状态字段
  for (const p of d.snap.players) {
    assert.equal(typeof p.slot, 'number');
    assert.equal(typeof p.x, 'number');
    assert.equal(typeof p.y, 'number');
    assert.equal(typeof p.stun, 'number');
    assert.equal(typeof p.armed, 'boolean');
  }
  // 玩家可以重叠（不互相卡住）：P2 走到 P1 的格子不会阻塞
  d.walkToTile(1, [Math.floor(d.snap.players[0].x), Math.floor(d.snap.players[0].y)], { label: 'P2 走到 P1 所在区域' });
  assert.equal(d.snap.status, 'playing');
});

/* ============================== 7. Season 2：星链天穹（终章试炼） ============================== */

const finaleWorld = loadFinaleWorld();
const s2Islands = [...islands, finaleWorld];

/** 终章/旧岛通用：按快照里的门状态 + 可选项做 BFS。 */
function s2Passable(w, x, y, { gates = {}, allowChain = false, allowHazards = false } = {}) {
  if (x < 0 || y < 0 || x >= w.w || y >= w.h) return false;
  const ch = w.rows[y][x];
  if ('#~TR^lmZ'.includes(ch)) return false;
  if (ch === '!') return allowHazards;
  if (ch === '=') return false;
  if (ch === 'C') return allowChain;
  if (/^[A-HX]$/.test(ch)) return gates[ch] === true;
  return '.01*oVuv'.includes(ch);
}

function s2FindPath(w, from, goalFn, opts = {}) {
  const sx = Math.floor(from.x);
  const sy = Math.floor(from.y);
  const key = (x, y) => y * 1000 + x;
  const prev = new Map([[key(sx, sy), null]]);
  const q = [[sx, sy]];
  let found = null;
  while (q.length) {
    const [x, y] = q.shift();
    if (goalFn(x, y)) {
      found = [x, y];
      break;
    }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (prev.has(key(nx, ny)) || !s2Passable(w, nx, ny, opts)) continue;
      prev.set(key(nx, ny), [x, y]);
      q.push([nx, ny]);
    }
  }
  if (!found) return null;
  const route = [];
  let cur = found;
  while (cur) {
    route.unshift(cur);
    cur = prev.get(key(cur[0], cur[1]));
  }
  return route;
}

/** Season 2 测试驱动：真实输入（move / interact / skill / trial:enter / save:*），不直接改状态。 */
function makeS2Driver(store, { slot = 1, start = 'new' } = {}) {
  const g = makeGame(store);
  const events = [];
  let snap = g.snapshot();
  function drain() {
    const list = g.events();
    events.push(...list);
    return list;
  }
  function tick(n = 1) {
    for (let i = 0; i < n; i += 1) {
      g.tick(DT);
      snap = g.snapshot();
    }
    drain();
    return snap;
  }
  function advance(ms) {
    return tick(Math.max(1, Math.round(ms / DT)));
  }
  function input(s, payload) {
    g.input(s, payload);
    drain();
  }
  if (start === 'new') input(0, { type: 'save:new', slot });
  else if (start === 'trial') input(0, { type: 'trial:enter', slot });
  tick(1);
  function gatesNow() {
    const out = {};
    for (const [k, v] of Object.entries(snap.gates || {})) out[k] = v.open === true;
    return out;
  }
  function isl() {
    return s2Islands[snap.island] || finaleWorld;
  }
  function walkTo(slotNo, goalFn, { timeoutMs = 20000, allowHazards = false, allowChain = false, label = '' } = {}) {
    let route = null;
    let idx = 0;
    let elapsed = 0;
    let guard = 0;
    while (elapsed <= timeoutMs && guard < 4000) {
      guard += 1;
      const cur = snap.players[slotNo];
      if (goalFn(Math.floor(cur.x), Math.floor(cur.y))) break;
      if (cur.stun > 0) {
        input(slotNo, { type: 'move', x: 0, y: 0 });
        tick(1);
        elapsed += DT;
        continue;
      }
      if (!route) {
        route = s2FindPath(isl(), cur, goalFn, { gates: gatesNow(), allowHazards, allowChain });
        assert.ok(route, `P${slotNo + 1} 找不到路径（${label}）`);
        idx = 0;
      }
      while (idx < route.length - 1 && Math.hypot(cur.x - (route[idx + 1][0] + 0.5), cur.y - (route[idx + 1][1] + 0.5)) < 0.22) idx += 1;
      const goal = idx >= route.length - 1 ? { x: route[route.length - 1][0] + 0.5, y: route[route.length - 1][1] + 0.5 } : { x: route[idx + 1][0] + 0.5, y: route[idx + 1][1] + 0.5 };
      const dx = goal.x - cur.x;
      const dy = goal.y - cur.y;
      input(slotNo, { type: 'move', x: Math.abs(dx) > 0.08 ? Math.sign(dx) : 0, y: Math.abs(dy) > 0.08 ? Math.sign(dy) : 0 });
      tick(1);
      elapsed += DT;
    }
    input(slotNo, { type: 'move', x: 0, y: 0 });
    tick(1);
    const fin = snap.players[slotNo];
    assert.ok(goalFn(Math.floor(fin.x), Math.floor(fin.y)), `P${slotNo + 1} 没有到达目标（${label}），当前 ${JSON.stringify(fin)}`);
    return snap;
  }
  function walkToTile(slotNo, tile, opts = {}) {
    const [tx, ty] = tile;
    return walkTo(slotNo, (x, y) => x === tx && y === ty, opts);
  }
  /** 两人同步走到连续坐标目标（可指定 allowChain 过星链桥）。 */
  function syncWalk(targets, { timeoutMs = 12000, allowChain = false, label = '' } = {}) {
    const routes = targets.map((t) => {
      const goalTx = Math.floor(t.x);
      const goalTy = Math.floor(t.y);
      const route = s2FindPath(isl(), snap.players[t.slot], (x, y) => x === goalTx && y === goalTy, { gates: gatesNow(), allowChain });
      assert.ok(route, `syncWalk 找不到路径（${label}, P${t.slot + 1}）`);
      return route;
    });
    const idx = targets.map(() => 0);
    let elapsed = 0;
    let guard = 0;
    while (guard < 4000) {
      guard += 1;
      const done = targets.every((t) => Math.hypot(snap.players[t.slot].x - t.x, snap.players[t.slot].y - t.y) <= 0.22);
      if (done) break;
      for (let i = 0; i < targets.length; i += 1) {
        const t = targets[i];
        const cur = snap.players[t.slot];
        const route = routes[i];
        if (Math.hypot(cur.x - t.x, cur.y - t.y) <= 0.2) {
          input(t.slot, { type: 'move', x: 0, y: 0 });
          continue;
        }
        while (idx[i] < route.length - 1 && Math.hypot(cur.x - (route[idx[i] + 1][0] + 0.5), cur.y - (route[idx[i] + 1][1] + 0.5)) < 0.22) idx[i] += 1;
        let goal;
        if (idx[i] >= route.length - 1) goal = { x: t.x, y: t.y };
        else if (Math.hypot(cur.x - t.x, cur.y - t.y) <= 0.8) goal = { x: t.x, y: t.y };
        else goal = { x: route[idx[i] + 1][0] + 0.5, y: route[idx[i] + 1][1] + 0.5 };
        const dx = goal.x - cur.x;
        const dy = goal.y - cur.y;
        let mx = Math.abs(dx) > 0.08 ? Math.sign(dx) : 0;
        let my = Math.abs(dy) > 0.08 ? Math.sign(dy) : 0;
        const len = Math.hypot(mx, my) || 1;
        input(t.slot, { type: 'move', x: mx / len, y: my / len });
      }
      tick(1);
      elapsed += DT;
      assert.ok(elapsed <= timeoutMs, `syncWalk 超时（${label}）：${JSON.stringify(snap.players.map((p) => [p.x, p.y]))} → ${JSON.stringify(targets)}`);
    }
    for (const t of targets) input(t.slot, { type: 'move', x: 0, y: 0 });
    tick(1);
    return snap;
  }
  function interact(slotNo) {
    input(slotNo, { type: 'interact' });
    tick(1);
  }
  function skill(slotNo) {
    input(slotNo, { type: 'skill' });
    tick(1);
  }
  function waitFor(pred, ms = 5000, label = '') {
    let t = 0;
    while (!pred() && t < ms) {
      tick(1);
      t += DT;
    }
    assert.ok(pred(), `等待超时：${label}`);
    return snap;
  }
  function waitResult(ms = 6000) {
    waitFor(() => g.result() !== null, ms, '结算 result()');
    return g.result();
  }
  return { g, get snap() { return snap; }, events, drain, tick, advance, input, walkTo, walkToTile, syncWalk, interact, skill, waitFor, waitResult, isl, gatesNow };
}

/** 从入口走到试炼场（过星链桥），返回时两人已在桥另一侧。 */
function s2CrossChainBridge(d) {
  // 1) 两人分别走到西桥头（9,7）/（9,8）
  d.walkToTile(0, [9, 7], { label: 'P1 西桥头' });
  d.walkToTile(1, [9, 8], { label: 'P2 西桥头' });
  assert.equal(d.snap.chain.active, true, '桥头靠近应成链');
  // 2) 同步走过链桥（C 只在星链亮时可走）
  d.syncWalk(
    [
      { slot: 0, x: 13.6, y: 7.5 },
      { slot: 1, x: 13.6, y: 8.5 },
    ],
    { allowChain: true, label: '同步过星链桥' },
  );
  d.tick(2);
}

test('Season 2 地图：终章试炼「星链天穹」+ 旧六岛隐藏星图碎片，旧接口仍只返回六岛', () => {
  // 旧接口不变（旧测试、旧客户端依赖）
  assert.equal(islands.length, 6);
  assert.equal(loadIslandWorlds().islands.length, 6);
  // 新接口：七座可玩岛屿
  const all = loadAllIslandWorlds();
  assert.equal(all.length, 7);
  assert.equal(FINALE_INDEX, 6);
  const fin = loadFinaleWorld();
  assert.equal(fin.id, 'starweave-sanctum');
  assert.equal(fin.no, 7);
  assert.equal(fin.name, '星链天穹');
  assert.equal(fin.isFinale, true);
  assert.equal(fin.rows.length, 17);
  assert.equal(fin.w, 30);
  assert.ok(fin.rows.every((r) => r.length === 30));
  assert.ok(fin.tagline && fin.intro && fin.goal && fin.hint);
  assert.equal(fin.lore.length, fin.memos.length, '每枚记忆碎片都应有台词');
  assert.ok(fin.stars.length >= 12, '终章星屑足够多');
  assert.ok(fin.memos.length >= 3);
  assert.equal(fin.shards.length, 2, '终章 2 枚隐藏星图碎片');
  assert.equal(fin.hazards.length, 5, '终章有守护星图碎片的熔火口袋');
  assert.equal(fin.chainTiles.length, 6, '星链桥 2×3');
  assert.equal(fin.trialGateTiles.length, 2, '试炼之门 H 两格');
  assert.deepEqual(fin.trialSeals.p1.map((p) => [p.tx, p.ty]), [[16, 9]]);
  assert.deepEqual(fin.trialSeals.p2.map((p) => [p.tx, p.ty]), [[18, 9]]);
  assert.deepEqual(fin.trial.nodes.map((n) => [n.tx, n.ty]), [[15, 5], [20, 8], [17, 13]]);
  assert.equal(fin.trial.enabled, true);
  assert.equal(fin.trial.ms, 16000);
  assert.equal(fin.altar.tx, 17);
  assert.equal(fin.altar.ty, 10);
  assert.deepEqual(fin.gateRules, { H: { mode: 'trial' } });
  assert.deepEqual(scanFinaleRows(fin.rows).trialGates.length, 2);
  // 旧六岛：各追加 1 枚隐藏星图碎片（旧地图行不变）
  for (const isl of islands) {
    assert.equal(isl.shards.length, 1, `${isl.id} 应藏 1 枚星图碎片`);
    const sh = isl.shards[0];
    assert.equal(isl.rows[sh.ty][sh.tx], '.', '星图碎片落在可站立地面');
  }
  assert.equal(new Set(islands.map((i) => i.shards[0].tx + ',' + i.shards[0].ty)).size, 6);
  // 终章：静态连通性（忽略危险格与门）——所有星屑/记忆/碎片/信标/印记/节点可达
  const staticWalk = (from, allowHazards, allowChain) => {
    const seen = new Set([`${from.tx},${from.ty}`]);
    const q = [[from.tx, from.ty]];
    while (q.length) {
      const [x, y] = q.shift();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= fin.w || ny >= fin.h) continue;
        const ch = fin.rows[ny][nx];
        if ('#~TR^Z'.includes(ch)) continue;
        if (ch === '!' && !allowHazards) continue;
        if (ch === 'C' && !allowChain) continue;
        const k = `${nx},${ny}`;
        if (seen.has(k)) continue;
        seen.add(k);
        q.push([nx, ny]);
      }
    }
    return seen;
  };
  const allSeen = staticWalk(fin.spawns[0], true, true);
  for (const item of [...fin.stars, ...fin.memos, ...fin.shards, fin.beacon, ...fin.trial.nodes, ...fin.trialSeals.p1, ...fin.trialSeals.p2]) {
    assert.ok(allSeen.has(`${item.tx},${item.ty}`), `终章实体 (${item.tx},${item.ty}) 不可达`);
  }
  // 不走星链桥 → 到不了中段（链桥是唯一通路）
  const noChain = staticWalk(fin.spawns[0], true, false);
  assert.ok(!noChain.has('15,5'), '不过链桥不应到达中段');
  // 不跨越熔火 → 到不了星图碎片口袋 (9,12)；其余收集物仍可达
  const noHazard = staticWalk(fin.spawns[0], false, true);
  assert.ok(!noHazard.has('9,12'), '星图碎片应被熔火口袋守护');
  for (const item of [...fin.stars, ...fin.memos, fin.beacon, fin.shards[1]]) {
    assert.ok(noHazard.has(`${item.tx},${item.ty}`), `终章实体 (${item.tx},${item.ty}) 不应被熔火隔断`);
  }
  // 旧六岛的星图碎片都可达（忽略星门与危险，门按开启算）
  for (const isl of islands) {
    const sh = isl.shards[0];
    const seen = new Set([`${isl.spawns[0].tx},${isl.spawns[0].ty}`]);
    const q = [[isl.spawns[0].tx, isl.spawns[0].ty]];
    while (q.length) {
      const [x, y] = q.shift();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= isl.w || ny >= isl.h) continue;
        const ch = isl.rows[ny][nx];
        if ('#~TR^lm!'.includes(ch)) continue;
        const k = `${nx},${ny}`;
        if (seen.has(k)) continue;
        seen.add(k);
        q.push([nx, ny]);
      }
    }
    assert.ok(seen.has(`${sh.tx},${sh.ty}`), `${isl.id} 的星图碎片 (${sh.tx},${sh.ty}) 不可达`);
  }
  // 评价函数：1★ 通关 / 2★ ≥70% / 3★ 全收集
  assert.equal(ratingFor(fin, 0, 0, 0), 1);
  assert.equal(ratingFor(fin, 0, 0, 1), 1, '只有 1 枚碎片（1/23）仍是 1★');
  assert.equal(ratingFor(fin, fin.stars.length, fin.memos.length, 0), 2, '星屑+记忆全收（21/23≈91%）→ 2★');
  assert.equal(ratingFor(fin, fin.stars.length, fin.memos.length, fin.shards.length), 3);
  assert.equal(explorePercent(fin, fin.stars.length, fin.memos.length, fin.shards.length), 100);
  assert.equal(ratingStars(1), '★☆☆');
  assert.equal(ratingStars(3), '★★★');
});

test('终章试炼入口：菜单态 trial:enter 空槽自动建档并进入星链天穹；坏 slot 忽略；旧 save:* 行为不变', () => {
  const store = memoryStore();
  const g = makeGame(store);
  assert.equal(g.snapshot().status, 'menu');
  // 坏 slot：忽略，不进入
  for (const bad of [0, 4, -1, '1', 1.5, 'x', {}, [], NaN, 99]) {
    g.input(0, { type: 'trial:enter', slot: bad });
    assert.equal(g.snapshot().status, 'menu', `坏 slot ${String(bad)} 不应进入试炼`);
  }
  assert.equal(store.list().length, 0, '坏输入不应建槽');
  // 未指定 slot：回退到 1 号位（空槽自动建新档）
  g.input(0, { type: 'trial:enter' });
  let snap = g.snapshot();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.mode, 'trial');
  assert.equal(snap.island, FINALE_INDEX);
  assert.equal(snap.island, 6);
  assert.equal(snap.cleared, 0);
  assert.equal(snap.finished, false);
  assert.equal(snap.players.length, 2);
  assert.equal(snap.trial.done, false);
  assert.equal(snap.trial.total, 3);
  assert.equal(snap.trial.enabled, true);
  assert.equal(snap.chain.active, true, '出生点相距约 2.2 格，星链初始亮起');
  assert.equal(snap.chain.radius, CHAIN_RADIUS);
  assert.equal(snap.gates.H.open, false);
  assert.equal(snap.shardTotal, 2);
  assert.equal(snap.got.shard.length, 0);
  assert.equal(snap.skill[0].ready, true);
  assert.equal(snap.skill[1].ready, true);
  const evs = g.events();
  assert.ok(evs.some((e) => e.type === 'island-enter' && e.island === 6 && e.trial === true));
  // 自动建了 1 号档，且主线字段仍是初始状态（v2 存档带默认新字段）
  const saved = store.get(1);
  assert.ok(saved, '应自动写入 1 号存档');
  assert.equal(saved.data.island, 0);
  assert.equal(saved.data.cleared, 0);
  assert.equal(saved.data.finished, false);
  assert.equal(saved.data.trial.done, false);
  assert.equal(saved.data.trial.star.length, 0);
  assert.equal(saved.data.trial.playMs >= 0, true);
  assert.equal(Array.isArray(saved.data.ratings), true);
  assert.equal(saved.data.ratings.length, 6);
  assert.equal(saved.data.shards && typeof saved.data.shards === 'object', true);
  assert.equal(JSON.parse(JSON.stringify(snap)).status, 'playing');
  // 游玩中 trial:enter / save:* 一律忽略
  g.input(0, { type: 'trial:enter', slot: 2 });
  g.input(0, { type: 'save:new', slot: 2 });
  assert.equal(g.snapshot().island, 6);
  assert.equal(store.get(2), null);
  // 菜单：自动建的 1 号档显示「待挑战」；旧 save:load 仍进入主线第 1 岛
  const g2 = makeGame(store);
  const menu = g2.snapshot();
  assert.equal(menu.save.slots[0].empty, false);
  assert.equal(menu.save.slots[0].title, '第 1 座 · 潮灯屿');
  assert.equal(menu.save.slots[0].trial.done, false);
  assert.match(menu.save.slots[0].detail, /试炼待挑战/);
  g2.input(0, { type: 'save:load', slot: 1 });
  g2.tick(1);
  const s2 = g2.snapshot();
  assert.equal(s2.status, 'playing');
  assert.equal(s2.mode, 'campaign');
  assert.equal(s2.island, 0, '旧 continue 读档仍进入主线');
});

test('星链与星链桥：相距 ≤3 格成链、走出 3 格外断链；链断时不能踏上/深入 C 格，靠近后可通过', () => {
  const store = memoryStore();
  const d = makeS2Driver(store, { start: 'trial', slot: 1 });
  assert.equal(d.snap.island, 6);
  // 初始出生相距 2 格 → 成链
  assert.equal(d.snap.chain.active, true);
  assert.equal(d.snap.chain.dist, 2.2);
  // P2 往下走远（左下角），断开星链
  d.input(1, { type: 'move', x: 0, y: 1 });
  d.advance(650);
  d.input(1, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  assert.equal(d.snap.chain.active, false, '相距 > 3 格应断链');
  assert.ok(d.events.some((e) => e.type === 'chain' && e.active === false), '断链应有 chain 事件');
  // 断链时 P1 单独走到 (9,7) 桥头后向右：被 C 格挡住（不能进入第 10 列）
  d.walkToTile(0, [9, 7], { label: 'P1 到西桥头' });
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(900);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  const p1 = d.snap.players[0];
  assert.ok(p1.x > 9.1 && p1.x < 10, `断链时不能踏入链桥 C 格，实际 x=${p1.x}`);
  // P2 走到 P1 附近（(8,7) 上方）→ 链重新亮起（距离 ≤3）
  d.walkToTile(1, [8, 7], { label: 'P2 靠近 P1' });
  assert.equal(d.snap.chain.active, true, '靠近后星链重新亮起');
  assert.ok(d.events.some((e) => e.type === 'chain' && e.active === true), '重新成链应有 chain 事件');
  // 现在 P1 可以踏上 C 格（(10,7)）
  d.walkToTile(0, [10, 7], { allowChain: true, label: 'P1 踏上链桥' });
  assert.equal(Math.floor(d.snap.players[0].x), 10);
  // P2 退回远处 → 断链；P1 在 C 格上，只能退回西岸，不能继续深入东岸
  d.input(1, { type: 'move', x: -1, y: 0 });
  d.advance(1000);
  d.input(1, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  assert.equal(d.snap.chain.active, false);
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.advance(1200);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  const stuck = d.snap.players[0];
  assert.ok(stuck.x < 11, `断链后不能从链桥深入（应停在 C 格西侧），实际 x=${stuck.x}`);
  // 两人重新靠近后，同步走过星链桥
  d.walkToTile(1, [9, 8], { label: 'P2 回西桥头' });
  d.walkToTile(0, [9, 7], { label: 'P1 退回西桥头' });
  assert.equal(d.snap.chain.active, true);
  d.syncWalk(
    [
      { slot: 0, x: 13.6, y: 7.5 },
      { slot: 1, x: 13.6, y: 8.5 },
    ],
    { allowChain: true, label: '同步过链桥' },
  );
  assert.ok(d.snap.players[0].x > 13 && d.snap.players[1].x > 13, '两人都到达中段');
  // 过桥后全程保持星链
  assert.equal(d.snap.chain.active, true);
});

test('星灵技能：P1 流光冲刺越过熔火拿到隐藏星图碎片；冷却 6 秒；撞墙不穿墙；链上冷却加速', () => {
  const store = memoryStore();
  const d = makeS2Driver(store, { start: 'trial', slot: 1 });
  // 过链桥到中段，再回到左侧熔火口袋附近？——直接走左侧：从出生点走到 (7,12)
  d.walkToTile(0, [7, 12], { label: 'P1 到熔火口袋外' });
  d.walkToTile(1, [6, 12], { label: 'P2 在后方（不提供护盾）' });
  // 让 P1 最后朝向为「右」
  d.input(0, { type: 'move', x: 1, y: 0 });
  d.tick(1);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(1);
  const before = d.snap.players[0];
  assert.equal(d.events.filter((e) => e.type === 'hazard').length, 0);
  // 释放冲刺
  d.skill(0);
  assert.ok(d.events.some((e) => e.type === 'skill' && e.slot === 0 && e.kind === 'dash'), '应发出 dash 技能事件');
  assert.equal(d.snap.skill[0].active, true);
  assert.equal(d.snap.skill[0].ready, false);
  assert.ok(d.snap.skill[0].cd > 5000, '冲刺后进入约 6 秒冷却');
  // 冲刺期间穿过熔火格 (8,12)，不触发危险，落在 (9,12) 拾取碎片
  d.advance(DASH_MS + 80);
  const after = d.snap.players[0];
  assert.ok(after.x > 9.0 && after.x < 10, `冲刺应越过熔火落在星图碎片格，实际 x=${after.x}`);
  assert.equal(d.events.filter((e) => e.type === 'hazard').length, 0, '冲刺越过熔火不应触发危险');
  assert.ok(d.events.some((e) => e.type === 'collect' && e.kind === 'shard' && e.id === 0), '应拾取到终章隐藏星图碎片（熔火口袋）');
  assert.deepEqual([...d.snap.got.shard], [0]);
  assert.ok(store.get(1).data.trial.shard.includes(0), '碎片拾取即写盘');
  assert.equal(d.snap.skill[0].ready, false, '冷却中');
  // 冷却中再次释放：无效（不产生第二个 skill 事件；位移也不因它发生）
  const evCount = d.events.filter((e) => e.type === 'skill').length;
  d.skill(0);
  assert.equal(d.events.filter((e) => e.type === 'skill').length, evCount, '冷却中技能应被忽略');
  // 保持远离（不吃链上冷却加速），等冷却结束
  d.input(1, { type: 'move', x: -1, y: 0 });
  d.advance(600);
  d.input(1, { type: 'move', x: 0, y: 0 });
  d.tick(2);
  assert.equal(d.snap.chain.active, false, 'P2 走远断链（无冷却加速）');
  // 在口袋内朝左冲刺 → 越过熔火回到西侧，不会触发危险
  d.input(0, { type: 'move', x: -1, y: 0 });
  d.tick(1);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.waitFor(() => d.snap.skill[0].ready === true, 6500, '冷却结束');
  d.input(0, { type: 'move', x: -1, y: 0 });
  d.tick(1);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.skill(0);
  d.advance(DASH_MS + 100);
  const back = d.snap.players[0];
  assert.ok(back.x < 8.2 && back.x > 6.5, `反向冲刺应越过熔火回到西侧并停在可站格，实际 x=${back.x}`);
  assert.equal(d.events.filter((e) => e.type === 'hazard').length, 0, '冲刺途中仍不触发熔火');
  // 撞墙不穿墙：走到左上角 (1,2) 朝左冲刺，应被西侧海水挡住
  const beforeWall = d.snap.players[0];
  d.walkToTile(0, [1, 2], { label: 'P1 到左上角' });
  d.waitFor(() => d.snap.skill[0].ready === true, 7000, '第二次冷却结束');
  d.input(0, { type: 'move', x: -1, y: 0 });
  d.tick(1);
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.skill(0);
  d.advance(DASH_MS + 200);
  const wall = d.snap.players[0];
  assert.ok(wall.x >= 1.2 && wall.x < 2.1, `撞到西侧海水应被挡住（不穿墙出界），实际 x=${wall.x}`);
  assert.equal(d.events.filter((e) => e.type === 'hazard').length, 0);
  // 链上冷却加速：成链时冷却推进 1.25 倍（用两次冲刺的冷却时长对比）
  const d2 = makeS2Driver(memoryStore(), { start: 'trial', slot: 2 });
  d2.input(0, { type: 'move', x: 0, y: 1 });
  d2.tick(2);
  d2.input(0, { type: 'move', x: 0, y: 0 });
  d2.tick(1);
  d2.skill(0); // P1 朝 P2 方向（下）冲刺，落点仍在 P2 3 格内 → 成链
  d2.advance(DASH_MS + 20);
  assert.equal(d2.snap.chain.active, true, '冲刺落点仍在搭档 3 格内');
  const cdAfter = d2.snap.skill[0].cd;
  d2.advance(1000);
  const cdNext = d2.snap.skill[0].cd;
  const drop = cdAfter - cdNext;
  assert.ok(drop > 1220 && drop < 1320, `链上 1 秒冷却应推进约 1250ms，实际 ${drop}ms`);
  assert.ok(beforeWall.x > 6.5 && beforeWall.x < 8.2, '前置条件：上一段冲刺回到西侧');
});

test('星灵护盾：P2 开盾 4 秒，护住 2 格内的自己与搭档；盾消/走远后熔火照常触发；坏输入安全', () => {
  const store = memoryStore();
  const d = makeS2Driver(store, { start: 'trial', slot: 1 });
  d.walkToTile(0, [7, 12], { label: 'P1 到熔火口袋外' });
  d.walkToTile(1, [7, 12], { label: 'P2 到熔火口袋外' });
  // 坏技能输入：不崩、不产生技能事件
  const skillEvBefore = d.events.filter((e) => e.type === 'skill').length;
  for (const bad of [null, undefined, 0, 'skill', [], { type: 'skillx', junk: 'x'.repeat(1000) }, { type: 'dash' }, { type: 'skills', slot: 9, nested: { slot: 0 } }]) {
    assert.doesNotThrow(() => d.g.input(0, bad));
    assert.doesNotThrow(() => d.g.input(1, bad));
  }
  d.tick(2);
  assert.equal(d.events.filter((e) => e.type === 'skill').length, skillEvBefore, '坏输入不应触发技能');
  // P2 开盾
  d.skill(1);
  assert.ok(d.events.some((e) => e.type === 'skill' && e.slot === 1 && e.kind === 'ward'), '应发出 ward 事件');
  assert.equal(d.snap.ward.active, true);
  assert.equal(d.snap.ward.remain > WARD_MS - 200, true);
  assert.equal(d.snap.skill[1].ready, false);
  assert.equal(d.snap.skill[1].cd > WARD_COOLDOWN_MS - 400, true);
  // P1 走进熔火格 (8,12)：在 P2 的 2 格护盾内 → 不被送回
  d.walkToTile(0, [8, 12], { allowHazards: true, label: 'P1 走进熔火（护盾内）' });
  assert.equal(d.events.filter((e) => e.type === 'hazard').length, 0, '护盾内搭档不应触发熔火');
  assert.equal(Math.floor(d.snap.players[0].x), 8);
  // P2 向左走远到 3 格外（P1 仍在熔火上）→ 失去护盾，熔火触发，P1 被送回出生点
  d.input(1, { type: 'move', x: -1, y: 0 });
  d.waitFor(() => d.events.some((e) => e.type === 'hazard' && e.slot === 0), 2500, '离开护盾范围后 P1 被熔火送回');
  d.input(1, { type: 'move', x: 0, y: 0 });
  d.tick(2);
  const hp = d.snap.players[0];
  assert.ok(Math.hypot(hp.x - 2.5, hp.y - 2.5) < 0.4, 'P1 应被送回自己的出生点');
  const p2 = d.snap.players[1];
  assert.ok(p2.x < 6.7 && p2.y > 11.4 && p2.y < 13.2, `P2 应已走出 2 格护盾范围: ${JSON.stringify(p2)}`);
  // 等护盾自然结束（WARD_MS 4 秒）→ ward.active=false，冷却继续
  d.waitFor(() => d.snap.ward.active === false, WARD_MS + 1200, '护盾自然结束');
  assert.ok(d.events.some((e) => e.type === 'ward-end' && e.slot === 1), '护盾结束应有 ward-end 事件');
  // 护盾结束后再踩熔火：正常触发（P2 此时在护盾外）
  assert.ok(d.snap.players[0].stun > 0 || Math.hypot(d.snap.players[0].x - 2.5, d.snap.players[0].y - 2.5) < 0.4);
  // 冷却结束后可再次开盾；开盾 4 秒内 P2 自己踩熔火不掉血，并能进入熔火口袋拿到星图碎片
  d.waitFor(() => d.snap.skill[1].ready === true, WARD_COOLDOWN_MS + 2000, '护盾冷却结束');
  d.walkToTile(1, [7, 12], { label: 'P2 回到口袋外' });
  d.skill(1);
  assert.equal(d.snap.ward.active, true);
  const hzBefore = d.events.filter((e) => e.type === 'hazard').length;
  d.walkToTile(1, [8, 12], { allowHazards: true, label: 'P2 开盾踩熔火' });
  assert.equal(d.events.filter((e) => e.type === 'hazard').length, hzBefore, 'P2 开盾踩熔火不应掉血');
  assert.equal(Math.floor(d.snap.players[1].x), 8);
  d.walkToTile(1, [9, 12], { allowHazards: true, label: 'P2 开盾进入星图碎片口袋' });
  assert.equal(d.events.filter((e) => e.type === 'collect' && e.kind === 'shard').length, 1, '开盾可帮助拿到熔火口袋里的星图碎片');
  assert.equal(d.events.filter((e) => e.type === 'hazard').length, hzBefore, '护盾期间全程不掉血');
});

test('守护者试炼：双印记启动 → 依次点亮三枚星辉；走散/超时失败并可重来；成功开门并写盘', () => {
  const store = memoryStore();
  const d = makeS2Driver(store, { start: 'trial', slot: 1 });
  s2CrossChainBridge(d);
  // 两人分别站上 u / v 印记
  d.walkToTile(0, [16, 9], { label: 'P1 站 u 印记' });
  assert.equal(d.snap.trial.active, false, '只有 P1 站上印记不应启动');
  assert.deepEqual(d.snap.trial.seals, [true, false]);
  d.walkToTile(1, [18, 9], { label: 'P2 站 v 印记' });
  d.waitFor(() => d.snap.trial.active === true, 1200, '试炼启动');
  assert.ok(d.events.some((e) => e.type === 'trial-start' && e.nodes === 3), '应有 trial-start 事件');
  assert.equal(d.snap.trial.node, 0);
  assert.ok(d.snap.trial.remain > 15000 && d.snap.trial.remain <= 16000);
  assert.equal(d.snap.gates.H.open, false);
  // 走散（P1 向左跑出 3 格）→ 试炼失败（chain）
  d.input(0, { type: 'move', x: -1, y: 0 });
  d.waitFor(() => d.events.some((e) => e.type === 'trial-fail' && e.reason === 'chain'), 2500, '走散导致试炼失败');
  d.input(0, { type: 'move', x: 0, y: 0 });
  d.tick(2);
  assert.equal(d.snap.trial.active, false);
  assert.equal(d.snap.trial.armed, true, '离开印记后重新武装（需重踩印记才会再次启动）');
  assert.equal(d.snap.gates.H.open, false);
  // 回到印记：仍在失败重试冷却/未重新踏印前不自动开始
  d.walkToTile(0, [16, 9], { label: 'P1 回到 u 印记' });
  d.tick(3);
  // 若冷却已过且重新踏印完成，应重新启动；否则稍等
  if (d.snap.trial.active !== true) {
    d.walkToTile(0, [16, 8], { label: 'P1 离开印记' });
    d.walkToTile(0, [16, 9], { label: 'P1 重新踩上印记' });
    d.waitFor(() => d.snap.trial.active === true, 2500, '重新踩印启动试炼');
  }
  assert.equal(d.snap.trial.active, true, '重踩印记后试炼重新开始');
  // 超时失败：原地不动，等 16 秒
  d.advance(16100);
  d.tick(2);
  assert.ok(d.events.some((e) => e.type === 'trial-fail' && e.reason === 'time'), '超时应导致试炼失败');
  assert.equal(d.snap.trial.active, false);
  assert.equal(d.snap.gates.H.open, false);
  // 重新踏印（先离开再站回 u）
  d.walkToTile(0, [16, 8], { label: 'P1 离开 u' });
  d.waitFor(() => d.snap.trial.armed === true, 2600, '重试冷却结束并重新武装');
  d.walkToTile(0, [16, 9], { label: 'P1 重踩 u' });
  d.waitFor(() => d.snap.trial.active === true, 1500, '第三次启动试炼');
  // 依次点亮三枚星辉：两人一起进入节点 1.3 格内
  const nodeTargets = [
    [{ slot: 0, x: 15.25, y: 5.55 }, { slot: 1, x: 15.75, y: 5.55 }],
    [{ slot: 0, x: 20.25, y: 8.5 }, { slot: 1, x: 20.75, y: 8.5 }],
    [{ slot: 0, x: 17.25, y: 13.5 }, { slot: 1, x: 17.75, y: 13.5 }],
  ];
  for (let i = 0; i < 3; i += 1) {
    d.syncWalk(nodeTargets[i], { allowChain: true, label: `前往第 ${i + 1} 枚星辉` });
    d.tick(2);
    if (i < 2) {
      assert.equal(d.snap.trial.active, true, `点亮第 ${i + 1} 枚后试炼继续`);
      assert.equal(d.snap.trial.node, i + 1, '试炼应推进到下一枚星辉');
      assert.equal(d.snap.trial.nodes[i], true);
      assert.ok(d.events.some((e) => e.type === 'trial-node' && e.index === i), '应有 trial-node 事件');
    }
  }
  d.waitFor(() => d.events.some((e) => e.type === 'trial-success'), 1200, '试炼成功');
  d.tick(2);
  assert.equal(d.snap.trial.done, true);
  assert.equal(d.snap.trial.active, false);
  assert.equal(d.snap.gates.H.open, true, '试炼成功后试炼之门 H 打开');
  assert.ok(d.events.some((e) => e.type === 'gate-open' && e.gate === 'H'));
  // 试炼状态已写盘：trial.done / gates H；主线字段保持不变
  const savedMid = store.get(1).data;
  assert.equal(savedMid.trial.done, true);
  assert.deepEqual(savedMid.trial.gates, ['H']);
  assert.equal(savedMid.island, 0);
  assert.equal(savedMid.finished, false);
  // 穿过 H 到天穹信标：两人各互动一次
  d.walkToTile(0, [23, 8], { label: 'P1 穿过试炼之门' });
  d.walkToTile(1, [23, 9], { label: 'P2 穿过试炼之门' });
  d.walkToTile(0, [26, 8], { label: 'P1 到信标' });
  d.walkToTile(1, [26, 7], { label: 'P2 到信标旁' });
  d.events.length = 0;
  d.interact(0);
  d.tick(2);
  assert.equal(d.snap.beacon.lit, false, '只有 P1 就位不点亮');
  d.interact(1);
  assert.equal(d.snap.beacon.lit, true, '两人各互动后点亮');
  assert.ok(d.events.some((e) => e.type === 'beacon-lit' && e.trial === true));
  const result = d.waitResult(6000);
  assert.equal(result.winner, null);
  assert.equal(result.reason, 'island-clear');
  assert.equal(result.stats.coop, true);
  assert.equal(result.stats.title, '星链天穹 · 终章试炼完成');
  assert.equal(result.stats.trial, true);
  assert.equal(result.stats.failed, false);
  assert.ok(result.stats.notes.some((n) => /星屑 \d+\/17/.test(n)), `notes 应含星屑统计: ${result.stats.notes.join(' | ')}`);
  assert.ok(result.stats.notes.some((n) => /记忆碎片 \d+\/4/.test(n)));
  assert.ok(result.stats.notes.some((n) => /星图碎片 \d+\/2/.test(n)));
  assert.ok(result.stats.notes.some((n) => /评价 [★☆]{3}/.test(n)), 'notes 应含星级评价');
  assert.ok(result.stats.notes.some((n) => /试炼用时/.test(n)));
  // 结算后的存档：试炼通关/最佳评价/收集进度；主线字段原样保留（新档 = 第 1 岛未出发）
  const fin = store.get(1);
  assert.equal(fin.data.trial.done, true);
  assert.equal(fin.data.trial.best >= 1, true);
  assert.equal(fin.data.trial.star.length, d.snap.got.star.length, '试炼星屑与快照一致');
  assert.equal(fin.data.trial.memo.length, d.snap.got.memo.length, '试炼记忆与快照一致');
  assert.equal(fin.data.trial.shard.length, d.snap.got.shard.length, '试炼碎片与快照一致');
  assert.equal(fin.data.island, 0);
  assert.equal(fin.data.cleared, 0);
  assert.equal(fin.data.finished, false);
  // 菜单槽位：仍显示主线第 1 岛，但提示试炼已通关
  const g2 = makeGame(store);
  const slot = g2.snapshot().save.slots[0];
  assert.equal(slot.title, '第 1 座 · 潮灯屿');
  assert.equal(slot.trial.done, true);
  assert.match(slot.detail, /终章试炼已通关/);
});

test('星级评价（旧岛实跑）：收齐星屑/记忆 + 隐藏星图碎片 → 3★ 并写入 ratings 与存档', () => {
  const store = memoryStore();
  // 预置：第 1 岛，已开 A 门，星屑与记忆全部收齐（测试只跑「隐藏碎片 + 信标」这一段真实输入）
  const isl = islands[0];
  seedSlot(store, 1, 0, {
    cleared: 0,
    gates: ['A'],
    star: isl.stars.map((s) => s.id),
    memo: isl.memos.map((m) => m.id),
    totals: { star: 0, memo: 0 },
  });
  const d = makeDriver(store, { slot: 1 });
  // 旧档没有 shards/ratings 字段 → 读档后应补默认
  assert.deepEqual(d.snap.got.shard, []);
  assert.equal(d.snap.rating, 0);
  // 走到角落里的隐藏星图碎片（真实移动拾取）
  const sh = isl.shards[0];
  d.walkToTile(0, [sh.tx, sh.ty], { label: 'P1 走到隐藏星图碎片' });
  assert.deepEqual(d.snap.got.shard, [0]);
  assert.ok(d.events.some((e) => e.type === 'collect' && e.kind === 'shard'));
  // 三个碎片应已持久化（拾取即写盘）
  assert.deepEqual(store.get(1).data.shards, { 0: [0] });
  // 两人到信标，各互动一次
  const beacon = [isl.beacon.tx, isl.beacon.ty];
  d.walkToTile(0, beacon, { label: 'P1 去信标' });
  d.walkToTile(1, beacon, { label: 'P2 去信标' });
  d.interact(0);
  d.tick(2);
  d.interact(1);
  const result = waitResult(d);
  assert.equal(result.stats.title, '第 1 座星屿 · 完成');
  assert.ok(result.stats.notes.some((n) => /星图碎片 1\/1/.test(n)), 'notes 应含星图碎片');
  assert.ok(result.stats.notes.some((n) => /评价 ★★★/.test(n)), `notes 应含 3★ 评价: ${result.stats.notes.join(' | ')}`);
  assert.ok(result.stats.notes.some((n) => /探索度 100%/.test(n)));
  assert.equal(result.stats.rating, 3);
  // 写盘：ratings[0] = 3；shards 持久；旧字段保持原样
  const saved = store.get(1);
  assert.equal(saved.data.ratings[0], 3);
  assert.deepEqual(saved.data.shards, { 0: [0] });
  assert.equal(saved.data.island, 1);
  assert.equal(saved.data.cleared, 1);
  assert.equal(saved.data.finished, false);
  assert.equal(saved.meta.title, '第 2 座 · 风歌草甸');
  assert.equal(saved.meta.subtitle, '星屑 0/10 · 记忆 0/3', '旧副标题格式保持不变');
  assert.match(saved.meta.detail, /星图 1\/6/);
  // 未收齐（只通关）→ 1★：用另一份临时存档在第 1 岛只点亮信标
  const store2 = memoryStore();
  seedSlot(store2, 1, 0, { cleared: 0, gates: ['A'], totals: { star: 0, memo: 0 } });
  const d2 = makeDriver(store2, { slot: 1 });
  d2.walkToTile(0, beacon, { label: 'P1 去信标' });
  d2.walkToTile(1, beacon, { label: 'P2 去信标' });
  d2.interact(0);
  d2.tick(2);
  d2.interact(1);
  const r2 = waitResult(d2);
  assert.ok(r2.stats.notes.some((n) => /评价 ★☆☆/.test(n)), `只通关应为 1★: ${r2.stats.notes.join(' | ')}`);
  assert.equal(store2.get(1).data.ratings[0], 1);
});

test('旧档兼容：v1 六岛全通旧档可读、可进终章试炼；试炼不覆盖主线；新字段缺省补默认', () => {
  const store = memoryStore();
  // 模拟 Season 1 旧档：finished=true, 没有 shards / ratings / trial 字段
  store.set(
    1,
    {
      v: 1,
      island: 5,
      cleared: 6,
      finished: true,
      replay: false,
      star: [],
      memo: [],
      gates: [],
      playMs: 1234567,
      totals: { star: 40, memo: 9 },
    },
    { title: '星屿全通', subtitle: '六座信标全部点亮 · 星屑 40/63 · 记忆 9/17', detail: '六岛终章已达成 · 可重温终章' },
  );
  // 旧档读取：归一化补默认，不崩
  const g = makeGame(store);
  const menu = g.snapshot();
  assert.equal(menu.status, 'menu');
  const slot = menu.save.slots[0];
  assert.equal(slot.empty, false);
  assert.equal(slot.title, '星屿全通', '旧档标题保持「星屿全通」');
  assert.match(slot.subtitle, /^六座信标全部点亮/, '旧档副标题保持「六座信标全部点亮」前缀');
  assert.match(slot.subtitle, /星屑 40\/63 · 记忆 9\/17/);
  assert.match(slot.detail, /六岛终章/);
  assert.match(slot.detail, /终章试炼「星链天穹」待挑战/);
  assert.equal(slot.trial.done, false);
  // 旧行为：save:load 六岛全通档 → 重温终章（第 6 岛），不破坏全通记录
  g.input(0, { type: 'save:load', slot: 1 });
  g.tick(1);
  let snap = g.snapshot();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.island, 5, '旧档读取仍进入第 6 岛重温');
  assert.equal(snap.mode, 'campaign');
  assert.equal(snap.cleared, 6);
  assert.equal(snap.finished, true);
  assert.equal(snap.replay, true);
  assert.equal(snap.gates.A.open, false);
  // 直接把旧档改成「未全通」再测：旧档中途（第 3 岛）→ 进试炼 → 试炼存档不覆盖主线
  const store2 = memoryStore();
  store2.set(
    2,
    { v: 1, island: 2, cleared: 2, finished: false, replay: false, star: [0, 3], memo: [1], gates: [], playMs: 42000, totals: { star: 20, memo: 4 } },
    { title: '第 3 座 · 镜湖星桥' },
  );
  const g2 = makeGame(store2);
  const m2 = g2.snapshot();
  assert.equal(m2.save.slots[1].title, '第 3 座 · 镜湖星桥');
  assert.equal(m2.save.slots[1].subtitle, '星屑 2/10 · 记忆 1/3', '旧档副标题原样');
  assert.equal(m2.save.slots[1].trial.done, false);
  // 进入终章试炼（对已有旧档使用 2 号槽）
  g2.input(0, { type: 'trial:enter', slot: 2 });
  g2.tick(DT);
  g2.tick(DT);
  snap = g2.snapshot();
  assert.equal(snap.island, 6);
  assert.equal(snap.mode, 'trial');
  // 试炼中真实拾取星屑（P1 向右走，出生点右侧 (4,2) 附近有星屑）
  {
    let picked = null;
    for (let i = 0; i < 80 && !picked; i += 1) {
      g2.input(0, { type: 'move', x: 1, y: 0 });
      g2.tick(DT);
      picked = g2.events().find((e) => e.type === 'collect' && e.kind === 'star');
    }
    g2.input(0, { type: 'move', x: 0, y: 0 });
    g2.tick(DT);
    assert.ok(picked, '试炼中应能拾取星屑（真实输入）');
  }
  const saved2 = store2.get(2).data;
  assert.ok(store2.get(2).data.trial, '试炼中拾取/检查点写盘后带 trial 字段');
  assert.equal(saved2.trial.star.length >= 1, true, '试炼星屑写入 trial.star');
  assert.equal(saved2.island, 2, '主线岛索引不被试炼覆盖');
  assert.equal(saved2.cleared, 2);
  assert.deepEqual(saved2.star, [0, 3], '主线当前岛已收集星屑不被覆盖');
  assert.deepEqual(saved2.memo, [1]);
  assert.equal(saved2.totals.star, 20);
  assert.equal(saved2.playMs, 42000);
  // 新实例：菜单仍显示第 3 座；读档回到主线第 3 岛（旧流程）
  const g3 = makeGame(store2);
  assert.equal(g3.snapshot().save.slots[1].title, '第 3 座 · 镜湖星桥');
  assert.equal(g3.snapshot().save.slots[1].subtitle, '星屑 2/10 · 记忆 1/3');
  g3.input(0, { type: 'save:load', slot: 2 });
  g3.tick(DT);
  const s3 = g3.snapshot();
  assert.equal(s3.island, 2);
  assert.equal(s3.mode, 'campaign');
  assert.deepEqual(s3.got.star.sort((a, b) => a - b), [0, 3]);
  assert.deepEqual(s3.got.memo, [1]);
  // 终章碎片在试炼里拾取：不写入主线 shards，写入 trial.shard
  const g4 = makeGame(store2);
  g4.input(0, { type: 'trial:enter', slot: 2 });
  g4.tick(DT);
  assert.equal(g4.snapshot().trial.done, false);
  assert.equal(g4.snapshot().got.shard.length, 0);
});

test('终章试炼：坏输入 / 快照字段 / 存档体积与稳定性（skill / trial:enter / 超长 payload）', () => {
  const store = memoryStore();
  const d = makeS2Driver(store, { start: 'trial', slot: 3 });
  const before = { ...d.snap.players[0] };
  const badPayloads = [
    null, undefined, 0, 42, 'skill', [], {}, { type: 1 }, { type: 'skills' },
    { type: 'skillx', slot: 0, junk: 'x'.repeat(30000) },
    { type: 'dash' },
    { type: 'trial:enter' }, { type: 'trial:enter', slot: 'bad' },
    { type: 'move', x: NaN, y: 1 }, { type: 'move', x: '1', y: '1' },
    { type: 'interact', at: 'now' }, { type: 'unknown', x: 1, y: 1 },
  ];
  for (const payload of badPayloads) {
    assert.doesNotThrow(() => d.input(0, payload));
    assert.doesNotThrow(() => d.input(1, payload));
  }
  assert.doesNotThrow(() => d.input(7, { type: 'skill' }));
  d.tick(2);
  // 坏输入不产生位移/技能
  assert.ok(Math.hypot(d.snap.players[0].x - before.x, d.snap.players[0].y - before.y) < 0.05);
  assert.equal(d.snap.skill[0].cd, 0);
  assert.equal(d.snap.skill[1].cd, 0);
  // 非有限 dt 不推进
  const t0 = d.snap.t;
  for (const badDt of [NaN, Infinity, -100, 0, 'x', undefined, null, {}]) {
    assert.doesNotThrow(() => d.g.tick(badDt));
  }
  assert.equal(d.snap.t, t0);
  // 快照字段稳定：chain / skill / ward / trial 数值有限
  const snap = d.snap;
  assert.equal(typeof snap.chain.active, 'boolean');
  assert.ok(Number.isFinite(snap.chain.dist) && Number.isFinite(snap.chain.radius));
  for (const s of snap.skill) {
    assert.ok(Number.isFinite(s.cd) && Number.isFinite(s.cdMax) && typeof s.ready === 'boolean');
  }
  assert.equal(typeof snap.ward.active, 'boolean');
  assert.ok(Number.isFinite(snap.ward.remain));
  assert.equal(snap.trial.enabled, true);
  assert.equal(snap.trial.nodes.length, 3);
  assert.equal(snap.trial.doneNodes.length, 3);
  assert.deepEqual(snap.trial.seals, [false, false]);
  // 30 秒连续 tick（含一次失败重试）快照始终有限、体积可控
  d.input(0, { type: 'move', x: 1, y: 1 });
  for (let i = 0; i < 900; i += 1) {
    d.g.tick(DT);
    if (i % 30 === 0) {
      const s = d.g.snapshot();
      assert.doesNotThrow(() => JSON.parse(JSON.stringify(s)));
      const raw = JSON.stringify(s);
      assert.ok(raw.length < 14000, `终章快照应保持轻量（当前 ${raw.length} 字节）`);
    }
  }
  d.input(0, { type: 'move', x: 0, y: 0 });
  // 试炼中不会因为 30 秒静止自动过关或卡死
  assert.equal(d.g.result(), null);
  assert.equal(d.snap.trial.active, false, '超时后应回到未激活状态（可重试）');
  assert.equal(d.snap.trial.done, false);
  // 试炼失败不写坏存档：trial.done 仍为 false
  assert.equal(store.get(3).data.trial.done, false);
  // 菜单快照结构不变（旧 save-kit 契约）
  const menu = makeGame(store).snapshot();
  assert.deepEqual(Object.keys(menu.save).sort(), ['activeSlot', 'savedAt', 'slots', 'status'].sort());
});
