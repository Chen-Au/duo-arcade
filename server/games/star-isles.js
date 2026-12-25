// 星屿奇旅 STAR ISLES — 权威服务端插件（Season 2「深水夜街」）
// ---------------------------------------------------------------------------
// 六座星屿的长线双人合作探险 + Season 2 终章试炼「星链天穹」：
//   星链（靠近成链，链桥可通行 / 技能冷却加速 / 试炼不断链）
//   星灵技能（P1 流光冲刺 · 可越过危险格；P2 辉光护盾 · 护住身边搭档）
//   守护者试炼（双印记启动 → 12 秒内两人一起点亮三枚星辉 → 试炼之门打开）
//   隐藏星图碎片 + 每岛 1–3 星探索度评价（重玩动力）
//
// 旧六岛、旧存档、旧流程保持原样；新内容全部以加法方式叠加：
//   - loadIslandWorlds() 仍返回旧六岛（旧测试/旧接口不变）
//   - loadFinaleWorld() 返回第 7 座「星链天穹」（worlds.json 的 finale）
//   - 存档在旧字段之外追加 shards / ratings / trial；旧档缺字段自动补默认
//   - 菜单态新增 {type:'trial:enter', slot} 进入终章试炼；save:new/load/delete 行为不变
//
// 地图数据位于 public/art/games/star-isles/worlds.json（客户端读同一份文件做渲染）。
// 旧图例：. 地面  # 岩壁  ~ 海水  T 树  R 遗迹柱  ^ 山峰  ! 熔火/暗潮（踩到回起点）
//        0/1 出生点  * 星屑  o 记忆碎片  V 信标  = 共鸣星桥  a-f 星纹板  A-F 星门
//        x/y 双生星印（P1/P2）  X 双生星门  l/m 雾灯  G 雾门
// 终章图例：C 星链桥（星链亮时可行走） u/v 试炼印记（P1/P2） Z 守护者祭坛（不可行走） H 试炼之门
// ---------------------------------------------------------------------------
import fs from 'node:fs';

export const GAME_ID = 'star-isles';
export const SAVE_SLOTS = [1, 2, 3];
export const SAVE_VERSION = 2;
export const CORE_ISLAND_COUNT = 6;
export const FINALE_INDEX = 6;
export const DEFAULT_CHECKPOINT_MS = 20000;
export const CLEAR_CELEBRATION_MS = 2400;
export const PLAYER_SPEED = 4.4; // 格/秒
export const PLAYER_RADIUS = 0.28;
export const PICKUP_RADIUS = 0.62;
export const SHARD_RADIUS = 0.62;
export const BEACON_RADIUS = 2.15;
export const LANTERN_RADIUS = 1.6;
export const HAZARD_STUN_MS = 800;
export const HAZARD_INVULN_MS = 1600;
export const INTERACT_COOLDOWN_MS = 110;
export const CHAIN_RADIUS = 3.0; // 两人相距 ≤ 3 格时星链亮起
export const CHAIN_COOLDOWN_BOOST = 1.25; // 星链同频时技能冷却速度
export const DASH_SPEED = 13.5; // 格/秒
export const DASH_MS = 190; // 冲刺持续 → 约 2.57 格
export const DASH_COOLDOWN_MS = 6000;
export const WARD_MS = 4000;
export const WARD_COOLDOWN_MS = 9000;
export const WARD_RADIUS = 2.0;
export const TRIAL_RETRY_MS = 1400;
export const TRIAL_DEFAULT_MS = 12000;
export const TRIAL_DEFAULT_NODE_RADIUS = 1.3;
const LATCH_DEFAULT_MS = 550;
const RUNE_HOLD_DEFAULT_MS = 800;
const LANTERN_WINDOW_DEFAULT_MS = 14000;
const RESONANCE_DEFAULT = 6.0;
const SAVE_CLONE = (value) => {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
};

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clampInt = (v, lo, hi) => clamp(Math.floor(Number.isFinite(Number(v)) ? Number(v) : lo), lo, hi);
const dist2 = (a, b) => {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
};

/* ============================== 地图加载与解析 ============================== */

const WORLD_FILE = new URL('../../public/art/games/star-isles/worlds.json', import.meta.url);

const FLOOR_CHARS = new Set(['.', '0', '1', '*', 'o', 'V', '!', '=', 'a', 'b', 'c', 'd', 'e', 'f', 'x', 'y']);
const WALL_CHARS = new Set(['#', '~', 'T', 'R', '^', 'l', 'm']);
const GATE_RE = /^[A-HX]$/;
const FINALE_ALLOWED = new Set([...'.01*!oVCuvH#~TR^Z']);
const FINALE_WALKABLE_STATIC = new Set(['.', '0', '1', '*', 'o', 'V', '!', 'u', 'v']);

let worldsCache = null;
let finaleCache = null;

function parseShardList(src, rows, w, h) {
  const out = [];
  if (!Array.isArray(src?.shards)) return out;
  for (const item of src.shards) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const tx = Math.floor(Number(item[0]));
    const ty = Math.floor(Number(item[1]));
    if (!Number.isInteger(tx) || !Number.isInteger(ty) || tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
    if (rows[ty][tx] !== '.') continue;
    if (out.some((s) => s.tx === tx && s.ty === ty)) continue;
    out.push({ id: out.length, x: tx + 0.5, y: ty + 0.5, tx, ty });
  }
  return out;
}

function parseWorlds(raw) {
  if (!isPlainObject(raw) || !Array.isArray(raw.islands) || raw.islands.length !== CORE_ISLAND_COUNT) {
    throw new Error('star-isles 地图数据不合法：需要 6 座星屿');
  }
  const islands = raw.islands.map((src, index) => {
    if (!isPlainObject(src) || !Array.isArray(src.rows) || !src.rows.length) {
      throw new Error(`star-isles 第 ${index + 1} 座星屿缺少地图`);
    }
    const rows = src.rows.map((r) => String(r));
    const h = rows.length;
    const w = rows[0].length;
    if (!w || rows.some((r) => r.length !== w)) throw new Error(`star-isles 第 ${index + 1} 座星屿地图行列不一致`);
    const stars = [];
    const memos = [];
    const plates = {};
    const platePos = {};
    const gates = {};
    const gateRules = {};
    const hazards = [];
    const lanterns = [];
    const bridgeTiles = [];
    const runes = { p1: [], p2: [] };
    const spawns = [null, null];
    let beacon = null;
    for (let ty = 0; ty < h; ty += 1) {
      for (let tx = 0; tx < w; tx += 1) {
        const ch = rows[ty][tx];
        const center = { x: tx + 0.5, y: ty + 0.5, tx, ty };
        if (ch === '*') stars.push({ id: stars.length, ...center });
        else if (ch === 'o') memos.push({ id: memos.length, ...center });
        else if (ch === '!') hazards.push(center);
        else if (ch === '=') bridgeTiles.push(center);
        else if (ch === 'l' || ch === 'm') lanterns.push({ index: lanterns.length, ch, ...center });
        else if (ch === 'x') runes.p1.push(center);
        else if (ch === 'y') runes.p2.push(center);
        else if (ch === '0' || ch === '1') spawns[Number(ch)] = { x: center.x, y: center.y, tx, ty };
        else if (ch === 'V') beacon = center;
        else if (ch >= 'a' && ch <= 'f') {
          plates[ch] = true;
          if (!platePos[ch]) platePos[ch] = center;
        }
        else if (GATE_RE.test(ch)) gates[ch] = true;
        else if (!FLOOR_CHARS.has(ch) && !WALL_CHARS.has(ch) && ch !== '~') {
          // 未知字符按墙处理，避免出现可穿越的漏洞
        }
      }
    }
    if (!spawns[0] || !spawns[1]) throw new Error(`star-isles 第 ${index + 1} 座星屿缺少出生点`);
    if (!beacon) throw new Error(`star-isles 第 ${index + 1} 座星屿缺少信标`);
    if (!stars.length) throw new Error(`star-isles 第 ${index + 1} 座星屿缺少星屑`);
    // 星门规则：显式规则 + 特殊门（X 双生星印 / G 双灯同明）
    for (const g of Object.keys(gates)) {
      const rule = isPlainObject(src.gateRules) ? src.gateRules[g] : null;
      if (isPlainObject(rule) && Array.isArray(rule.plates) && rule.plates.length) {
        if (g === 'X' || g === 'G') throw new Error(`star-isles 第 ${index + 1} 座星屿的 ${g} 门规则冲突`);
        const validPlates = rule.plates.filter((p) => typeof p === 'string' && plates[p]);
        if (!validPlates.length) throw new Error(`star-isles 第 ${index + 1} 座星屿的 ${g} 门没有对应踏板`);
        gateRules[g] = {
          mode: rule.mode === 'any' ? 'any' : 'all',
          plates: [...new Set(validPlates)],
          latchMs: clamp(Number(rule.latchMs) || LATCH_DEFAULT_MS, 100, 5000),
        };
      } else if (g === 'X') {
        gateRules[g] = { mode: 'runes' };
      } else if (g === 'G') {
        gateRules[g] = { mode: 'lanterns' };
      } else {
        gateRules[g] = { mode: 'any', plates: [] };
      }
    }
    return {
      index,
      id: String(src.id || `island-${index + 1}`),
      no: Number(src.no) || index + 1,
      name: String(src.name || `第 ${index + 1} 座星屿`),
      en: String(src.en || ''),
      tagline: String(src.tagline || ''),
      intro: String(src.intro || ''),
      goal: String(src.goal || ''),
      hint: String(src.hint || ''),
      mechanic: String(src.mechanic || ''),
      lore: Array.isArray(src.lore) ? src.lore.map((t) => String(t)) : [],
      ambient: String(src.ambient || 'stardust'),
      style: String(src.style || 'shore'),
      palette: isPlainObject(src.palette) ? src.palette : {},
      rows,
      w,
      h,
      stars,
      memos,
      shards: parseShardList(src, rows, w, h),
      plates,
      platePos,
      gates,
      gateList: Object.keys(gates).map((ch) => ({ ch })),
      gateRules,
      hazards,
      bridgeTiles,
      lanterns,
      runes,
      spawns,
      beacon,
      bridge: src.bridge === true || rows.some((r) => r.includes('=')),
      resonanceRadius: clamp(Number(src.resonanceRadius) || RESONANCE_DEFAULT, 2, 12),
      runeHoldMs: clamp(Number(src.runeHoldMs) || RUNE_HOLD_DEFAULT_MS, 100, 5000),
      lanternWindowMs: clamp(Number(src.lanternWindowMs) || LANTERN_WINDOW_DEFAULT_MS, 3000, 60000),
      checkpointMs: clamp(Number(raw.checkpointMs) || DEFAULT_CHECKPOINT_MS, 5000, 30000),
    };
  });
  return { islands, checkpointMs: islands[0].checkpointMs };
}

/** 解析第 7 座终章试炼岛「星链天穹」（新增机制：星链桥 C / 试炼印记 u,v / 祭坛 Z / 试炼之门 H）。 */
function parseFinale(src) {
  if (!isPlainObject(src) || !Array.isArray(src.rows) || !src.rows.length) {
    throw new Error('star-isles 终章试炼地图缺失');
  }
  const rows = src.rows.map((r) => String(r));
  const h = rows.length;
  const w = rows[0].length;
  if (!w || rows.some((r) => r.length !== w)) throw new Error('star-isles 终章试炼地图行列不一致');
  const stars = [];
  const memos = [];
  const hazards = [];
  const chainTiles = [];
  const trialGates = [];
  const spawns = [null, null];
  const seals = { p1: [], p2: [] };
  let beacon = null;
  let altar = null;
  for (let ty = 0; ty < h; ty += 1) {
    for (let tx = 0; tx < w; tx += 1) {
      const ch = rows[ty][tx];
      if (!FINALE_ALLOWED.has(ch)) throw new Error(`star-isles 终章试炼出现未定义字符 '${ch}'`);
      const center = { x: tx + 0.5, y: ty + 0.5, tx, ty };
      if (ch === '*') stars.push({ id: stars.length, ...center });
      else if (ch === 'o') memos.push({ id: memos.length, ...center });
      else if (ch === '!') hazards.push(center);
      else if (ch === 'C') chainTiles.push(center);
      else if (ch === 'u') seals.p1.push(center);
      else if (ch === 'v') seals.p2.push(center);
      else if (ch === 'Z') altar = center;
      else if (ch === 'H') trialGates.push(center);
      else if (ch === '0' || ch === '1') spawns[Number(ch)] = center;
      else if (ch === 'V') beacon = center;
    }
  }
  if (!spawns[0] || !spawns[1]) throw new Error('star-isles 终章试炼缺少出生点');
  if (!beacon) throw new Error('star-isles 终章试炼缺少信标');
  if (!stars.length) throw new Error('star-isles 终章试炼缺少星屑');
  const rawTrial = isPlainObject(src.trial) ? src.trial : {};
  const nodes = [];
  if (Array.isArray(rawTrial.nodes)) {
    for (const item of rawTrial.nodes) {
      if (!Array.isArray(item) || item.length < 2) continue;
      const tx = Math.floor(Number(item[0]));
      const ty = Math.floor(Number(item[1]));
      if (!Number.isInteger(tx) || !Number.isInteger(ty) || tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
      if (!FINALE_WALKABLE_STATIC.has(rows[ty][tx])) continue;
      if (nodes.some((n) => n.tx === tx && n.ty === ty)) continue;
      nodes.push({ id: nodes.length, x: tx + 0.5, y: ty + 0.5, tx, ty });
    }
  }
  const trial = {
    enabled: nodes.length > 0 && seals.p1.length > 0 && seals.p2.length > 0 && trialGates.length > 0,
    nodes,
    ms: clamp(Number(rawTrial.ms) || TRIAL_DEFAULT_MS, 6000, 30000),
    nodeRadius: clamp(Number(rawTrial.nodeRadius) || TRIAL_DEFAULT_NODE_RADIUS, 0.8, 2.2),
  };
  return {
    index: FINALE_INDEX,
    id: String(src.id || 'starweave-sanctum'),
    no: CORE_ISLAND_COUNT + 1,
    name: String(src.name || '星链天穹'),
    en: String(src.en || 'ASTRAL WEAVE'),
    tagline: String(src.tagline || ''),
    intro: String(src.intro || ''),
    goal: String(src.goal || ''),
    hint: String(src.hint || ''),
    mechanic: String(src.mechanic || '星链 · 守护者试炼'),
    lore: Array.isArray(src.lore) ? src.lore.map((t) => String(t)) : [],
    ambient: String(src.ambient || 'aurora'),
    style: String(src.style || 'weave'),
    palette: isPlainObject(src.palette) ? src.palette : {},
    rows,
    w,
    h,
    stars,
    memos,
    shards: parseShardList(src, rows, w, h),
    plates: {},
    platePos: {},
    gates: trialGates.length ? { H: true } : {},
    gateList: trialGates.length ? [{ ch: 'H' }] : [],
    gateRules: trialGates.length ? { H: { mode: 'trial' } } : {},
    hazards,
    bridgeTiles: [],
    bridge: false,
    lanterns: [],
    runes: { p1: [], p2: [] },
    spawns,
    beacon,
    chainTiles,
    trialSeals: seals,
    altar,
    trialGateTiles: trialGates,
    trial,
    isFinale: true,
    resonanceRadius: RESONANCE_DEFAULT,
    runeHoldMs: RUNE_HOLD_DEFAULT_MS,
    lanternWindowMs: LANTERN_WINDOW_DEFAULT_MS,
    checkpointMs: DEFAULT_CHECKPOINT_MS,
  };
}

/** 读取六座星屿的权威地图（首次调用后缓存；旧接口保持不变）。 */
export function loadIslandWorlds() {
  if (!worldsCache) {
    const raw = JSON.parse(fs.readFileSync(WORLD_FILE, 'utf8'));
    worldsCache = parseWorlds(raw);
  }
  return worldsCache;
}

/** 读取第 7 座终章试炼岛「星链天穹」。 */
export function loadFinaleWorld() {
  if (!finaleCache) {
    const raw = JSON.parse(fs.readFileSync(WORLD_FILE, 'utf8'));
    finaleCache = parseFinale(raw.finale);
  }
  return finaleCache;
}

/** 全部可玩岛屿（旧六岛 + 终章试炼）。 */
export function loadAllIslandWorlds() {
  return [...loadIslandWorlds().islands, loadFinaleWorld()];
}

/** 给测试/工具用：把一串字符行解析成可查询的实体坐标。 */
export function scanIslandRows(rows) {
  const out = { stars: [], memos: [], plates: [], gates: [], lanterns: [], hazards: [], runes: [], spawns: [null, null], beacon: null, w: rows[0]?.length || 0, h: rows.length };
  rows.forEach((row, ty) => {
    [...row].forEach((ch, tx) => {
      const pos = { x: tx + 0.5, y: ty + 0.5, tx, ty };
      if (ch === '*') out.stars.push(pos);
      else if (ch === 'o') out.memos.push(pos);
      else if (ch === '!') out.hazards.push(pos);
      else if (ch === 'l' || ch === 'm') out.lanterns.push({ ch, ...pos });
      else if (ch === 'x') out.runes.push({ slot: 0, ...pos });
      else if (ch === 'y') out.runes.push({ slot: 1, ...pos });
      else if (ch === '0' || ch === '1') out.spawns[Number(ch)] = pos;
      else if (ch === 'V') out.beacon = pos;
      else if (ch >= 'a' && ch <= 'f') out.plates.push({ ch, ...pos });
      else if (GATE_RE.test(ch)) out.gates.push({ ch, ...pos });
    });
  });
  return out;
}

/** 终章地图的实体扫描（新增 C 链桥 / u,v 印记 / H 试炼门 / Z 祭坛）。 */
export function scanFinaleRows(rows) {
  const out = { stars: [], memos: [], hazards: [], chainTiles: [], trialGates: [], seals: { p1: [], p2: [] }, spawns: [null, null], beacon: null, altar: null, w: rows[0]?.length || 0, h: rows.length };
  rows.forEach((row, ty) => {
    [...row].forEach((ch, tx) => {
      const pos = { x: tx + 0.5, y: ty + 0.5, tx, ty };
      if (ch === '*') out.stars.push(pos);
      else if (ch === 'o') out.memos.push(pos);
      else if (ch === '!') out.hazards.push(pos);
      else if (ch === 'C') out.chainTiles.push(pos);
      else if (ch === 'u') out.seals.p1.push(pos);
      else if (ch === 'v') out.seals.p2.push(pos);
      else if (ch === 'Z') out.altar = pos;
      else if (ch === 'H') out.trialGates.push(pos);
      else if (ch === '0' || ch === '1') out.spawns[Number(ch)] = pos;
      else if (ch === 'V') out.beacon = pos;
    });
  });
  return out;
}

/* ============================== 文本与评价工具 ============================== */

function fmtDuration(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m} 分 ${s} 秒` : `${s} 秒`;
}

function isSaveSlot(raw) {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 3;
}

/** 探索度：星屑 + 记忆碎片 + 星图碎片 全算；70% → 2★，全收集 → 3★，通关保底 1★。 */
export function ratingFor(isl, starGot, memoGot, shardGot) {
  const starTotal = isl?.stars?.length || 0;
  const memoTotal = isl?.memos?.length || 0;
  const shardTotal = isl?.shards?.length || 0;
  const total = starTotal + memoTotal + shardTotal;
  const got = Math.min(starGot, starTotal) + Math.min(memoGot, memoTotal) + Math.min(shardGot, shardTotal);
  if (got >= total && total > 0) return 3;
  if (total > 0 && got / total >= 0.7 - 1e-9) return 2;
  return 1;
}

export function explorePercent(isl, starGot, memoGot, shardGot) {
  const total = (isl?.stars?.length || 0) + (isl?.memos?.length || 0) + (isl?.shards?.length || 0);
  if (!total) return 100;
  const got = Math.min(starGot, isl.stars.length) + Math.min(memoGot, isl.memos.length) + Math.min(shardGot, isl.shards?.length || 0);
  return Math.round((got / total) * 100);
}

export function ratingStars(n) {
  const v = clampInt(n, 0, 3);
  return '★'.repeat(v) + '☆'.repeat(3 - v);
}

/* ============================== 插件 ============================== */

export default {
  id: GAME_ID,
  title: '星屿奇旅',
  tickRate: 30,

  create(rawCtx) {
    const ctx = isPlainObject(rawCtx) ? rawCtx : {};
    const core = loadIslandWorlds();
    const finale = loadFinaleWorld();
    const islands = [...core.islands, finale]; // 0..5 主线六岛，6 终章试炼
    const checkpointMs = core.checkpointMs;
    const clock = typeof ctx.now === 'function' ? () => {
      try {
        const v = Number(ctx.now());
        return Number.isFinite(v) ? v : Date.now();
      } catch {
        return Date.now();
      }
    } : () => Date.now();
    const rawStore = ctx.store;
    const hasStore = Boolean(
      rawStore && typeof rawStore.get === 'function' && typeof rawStore.set === 'function' && typeof rawStore.delete === 'function',
    );
    const allStar = core.islands.reduce((sum, isl) => sum + isl.stars.length, 0);
    const allMemo = core.islands.reduce((sum, isl) => sum + isl.memos.length, 0);
    const allShard = core.islands.reduce((sum, isl) => sum + (isl.shards?.length || 0), 0);
    const MAX_RATING = CORE_ISLAND_COUNT * 3;
    const gateRulesByIsland = core.islands.map((isl) => isl.gateRules || {});
    const FINALE_STARS = finale.stars.length;
    const FINALE_MEMOS = finale.memos.length;
    const FINALE_SHARDS = finale.shards.length;
    const TRAIL_MEMO = 'memos';

    /* ---------------------------- 存档数据归一化 ---------------------------- */
    function normalizeTrial(raw) {
      const tr = isPlainObject(raw) ? raw : {};
      const done = tr.done === true;
      return {
        done,
        best: clampInt(tr.best, 0, 3),
        star: idsFrom(tr.star, FINALE_STARS),
        memo: idsFrom(tr.memo, FINALE_MEMOS),
        shard: idsFrom(tr.shard, FINALE_SHARDS),
        gates: done ? ['H'] : [],
        playMs: clampInt(tr.playMs, 0, 1e9),
      };
    }

    function idsFrom(arr, max) {
      if (!Array.isArray(arr)) return [];
      const set = new Set();
      for (const v of arr) {
        const n = Number(v);
        if (Number.isInteger(n) && n >= 0 && n < max) set.add(n);
      }
      return [...set].sort((a, b) => a - b);
    }

    function normalizeShards(raw) {
      const out = {};
      if (!isPlainObject(raw)) return out;
      for (let i = 0; i < CORE_ISLAND_COUNT; i += 1) {
        const list = Array.isArray(raw[i]) ? raw[i] : Array.isArray(raw[String(i)]) ? raw[String(i)] : [];
        const ids = idsFrom(list, core.islands[i].shards.length);
        if (ids.length) out[i] = ids;
      }
      return out;
    }

    function normalizeRatings(raw) {
      const out = new Array(CORE_ISLAND_COUNT).fill(0);
      if (Array.isArray(raw)) {
        for (let i = 0; i < CORE_ISLAND_COUNT; i += 1) out[i] = clampInt(raw[i], 0, 3);
      }
      return out;
    }

    function normalizeSaveData(raw) {
      if (!isPlainObject(raw)) return null;
      const clearedRaw = clampInt(raw.cleared, 0, 6);
      const finished = raw.finished === true || clearedRaw >= 6;
      const replay = raw.replay === true && finished;
      const islandIdx = finished ? 5 : clampInt(raw.island, 0, 5);
      const isl = core.islands[islandIdx];
      const totalsRaw = isPlainObject(raw.totals) ? raw.totals : {};
      const playRaw = Number(raw.playMs);
      // 已锁存打开的星门（A-F 的同时踏板门 / X 双生星印 / G 雾灯门）随存档保留；接力门是临时状态不保留
      const gates = [];
      const islandGateRules = gateRulesByIsland[islandIdx] || {};
      if (Array.isArray(raw.gates)) {
        for (const g of raw.gates) {
          if (typeof g !== 'string') continue;
          const rule = islandGateRules[g];
          if (isl.gates[g] && rule && rule.mode !== 'any' && !gates.includes(g)) gates.push(g);
        }
      }
      gates.sort();
      return {
        v: SAVE_VERSION,
        island: islandIdx,
        cleared: finished ? 6 : islandIdx,
        finished,
        replay,
        star: idsFrom(raw.star, isl.stars.length),
        memo: idsFrom(raw.memo, isl.memos.length),
        gates,
        playMs: Number.isFinite(playRaw) ? clamp(Math.round(playRaw), 0, 1e9) : 0,
        totals: {
          star: clampInt(totalsRaw.star, 0, allStar),
          memo: clampInt(totalsRaw.memo, 0, allMemo),
        },
        shards: normalizeShards(raw.shards),
        ratings: normalizeRatings(raw.ratings),
        trial: normalizeTrial(raw.trial),
      };
    }

    function freshData() {
      return {
        v: SAVE_VERSION,
        island: 0,
        cleared: 0,
        finished: false,
        replay: false,
        star: [],
        memo: [],
        gates: [],
        playMs: 0,
        totals: { star: 0, memo: 0 },
        shards: {},
        ratings: new Array(CORE_ISLAND_COUNT).fill(0),
        trial: normalizeTrial(null),
      };
    }

    function shardCountOf(data) {
      let n = 0;
      for (const list of Object.values(data.shards || {})) n += list.length;
      return n;
    }

    function ratingSumOf(data) {
      return (data.ratings || []).reduce((a, b) => a + (Number(b) || 0), 0);
    }

    function buildMeta(data) {
      const isl = core.islands[data.island] || core.islands[0];
      const trialDone = data.trial?.done === true;
      const trialWord = trialDone ? '已通关' : '待挑战';
      const trialBest = data.trial?.best || 0;
      if (data.finished && !data.replay) {
        return {
          title: '星屿全通',
          subtitle: `六座信标全部点亮 · 星屑 ${data.totals.star}/${allStar} · 记忆 ${data.totals.memo}/${allMemo} · 星级 ${ratingSumOf(data)}/${MAX_RATING}`,
          detail: `六岛终章已达成 · 终章试炼「星链天穹」${trialDone ? `已通关 ${ratingStars(trialBest)}` : '待挑战'}`,
        };
      }
      if (data.finished && data.replay) {
        return {
          title: `第 ${isl.no} 座 · ${isl.name}`,
          subtitle: `重温终章 · 星屑 ${data.star.length}/${isl.stars.length} · 记忆 ${data.memo.length}/${isl.memos.length}`,
          detail: `已全通 6/6 · 星图 ${shardCountOf(data)}/${allShard} · 自动存档 · 终章试炼${trialWord}`,
        };
      }
      const shardGot = (data.shards?.[data.island] || []).length;
      return {
        title: `第 ${isl.no} 座 · ${isl.name}`,
        subtitle: `星屑 ${data.star.length}/${isl.stars.length} · 记忆 ${data.memo.length}/${isl.memos.length}`,
        detail: `自动存档 · ${data.cleared > 0 ? `已点亮 ${data.cleared}/6 座信标` : '旅程从这里开始'} · 星图 ${shardCountOf(data)}/${allShard} · 终章试炼${trialWord}`,
      };
    }

    /* ---------------------------- 存档适配器（优雅降级） ---------------------------- */
    // 以内存镜像为准（本局始终可玩），有 ctx.store 时同步写入；store 缺失/报错不崩。
    const mem = new Map(); // slot -> { data, updatedAt }

    // 启动时从 ctx.store 读取 3 个槽位（坏数据忽略）。
    if (hasStore) {
      for (const slot of SAVE_SLOTS) {
        try {
          const entry = rawStore.get(slot);
          if (!entry || !isPlainObject(entry)) continue;
          const data = normalizeSaveData(entry.data);
          if (!data) continue;
          const updatedAt = Number(entry.updatedAt);
          mem.set(slot, { data, updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0 });
        } catch {
          /* 单个槽位读失败不影响其它槽位与游戏 */
        }
      }
    }

    function latestSlot() {
      let best = null;
      let bestAt = -1;
      for (const [slot, entry] of mem) {
        const at = Number(entry.updatedAt) || 0;
        if (at > bestAt || (at === bestAt && (best == null || slot > best))) {
          best = slot;
          bestAt = at;
        }
      }
      return best;
    }

    function writeSlot(slot, data, meta) {
      const now = clock();
      const safeData = normalizeSaveData(SAVE_CLONE(data));
      if (!safeData) return { ok: false, updatedAt: now, persisted: false };
      let updatedAt = now;
      let persisted = false;
      if (hasStore) {
        try {
          const res = rawStore.set(slot, safeData, SAVE_CLONE(meta || buildMeta(safeData)) || {});
          if (res && res.ok) {
            persisted = true;
            const at = Number(res.updatedAt);
            if (Number.isFinite(at) && at > 0) updatedAt = at;
          }
        } catch {
          persisted = false;
        }
      }
      mem.set(slot, { data: safeData, updatedAt });
      return { ok: true, updatedAt, persisted };
    }

    function deleteSlotFromStore(slot) {
      if (!hasStore) return;
      try {
        rawStore.delete(slot);
      } catch {
        /* ignore */
      }
    }

    /* ---------------------------- 游戏状态 ---------------------------- */
    let status = 'menu'; // 'menu' | 'playing'
    let mode = 'campaign'; // 'campaign' | 'trial'
    let activeSlot = null;
    let savedAt = null;
    let persistOk = hasStore;
    let overResult = null;
    const queue = [];
    let elapsedMs = 0; // 本局实例累计（用于交互冷却/检查点计时）
    let islandIdx = 0;
    let island = core.islands[0];
    let clearedCount = 0;
    let finishedFlag = false;
    let replayingFinal = false;
    let collectedStars = [];
    let collectedMemos = [];
    let collectedShards = [];
    let shardMap = {};
    let ratingList = new Array(CORE_ISLAND_COUNT).fill(0);
    let trialLoaded = normalizeTrial(null); // 存档里的试炼进度（非试炼模式时用于原样写回）
    let trialDone = false;
    let trialBest = 0;
    let trialPlayMs = 0;
    let totalStar = 0;
    let totalMemo = 0;
    let totalPlayMs = 0;
    let islandMs = 0;
    let lastCheckpointAt = 0;
    let clearedFlag = false;
    let clearT = 0;
    let lastClear = null;
    let hazardHits = 0;
    let dirtyPickup = false;
    let campaignBase = null; // 试炼模式下要原样保留的主线字段

    // 每座岛的可变机关/玩家状态
    let players = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
    let intents = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
    let stunMs = [0, 0];
    let invulnUntil = [0, 0];
    let lastInteractAt = [-1e9, -1e9];
    let gateOpen = {};
    let gatePrev = {};
    let latchHold = {};
    let platesOn = {};
    let runeHold = 0;
    let runeP1 = false;
    let runeP2 = false;
    let lanternLit = [];
    let lanternRemain = [];
    let lanternsDone = false;
    let beaconArmed = [false, false];
    let beaconLit = false;
    let bridgeWasActive = false;

    // Season 2：星链 / 星灵技能 / 守护者试炼
    let chainWasActive = false;
    let dashMs = [0, 0];
    let dashDir = [{ x: 1, y: 0 }, { x: -1, y: 0 }];
    let lastDir = [{ x: 1, y: 0 }, { x: -1, y: 0 }];
    let cooldowns = [0, 0];
    let wardMs = 0;
    let trialActive = false;
    let trialArmed = true;
    let trialNodeIdx = 0;
    let trialRemain = 0;
    let trialMs = 0;
    let trialRetryAt = 0;
    let trialNodesLit = [];
    let trialSeal0 = false;
    let trialSeal1 = false;

    /* ---------------------------- 事件 ---------------------------- */
    function emit(evt) {
      if (isPlainObject(evt) && typeof evt.type === 'string') queue.push(evt);
    }

    /* ---------------------------- 地图/碰撞 ---------------------------- */
    function tileAt(x, y) {
      const tx = Math.floor(x);
      const ty = Math.floor(y);
      if (tx < 0 || ty < 0 || tx >= island.w || ty >= island.h) return '#';
      return island.rows[ty][tx];
    }

    function bridgeActiveNow() {
      if (!island.bridge) return false;
      const d2 = dist2(players[0], players[1]);
      return d2 <= island.resonanceRadius * island.resonanceRadius + 1e-9;
    }

    /** 星链：两人相距 ≤ CHAIN_RADIUS 时亮起。 */
    function chainActiveNow() {
      return dist2(players[0], players[1]) <= CHAIN_RADIUS * CHAIN_RADIUS + 1e-9;
    }

    function trialGateOpen() {
      return islandIdx === FINALE_INDEX && gateOpen.H === true;
    }

    function tileWalkable(tx, ty) {
      if (tx < 0 || ty < 0 || tx >= island.w || ty >= island.h) return false;
      const ch = island.rows[ty][tx];
      if (ch === '=') return bridgeActiveNow();
      if (ch === 'C') return chainActiveNow();
      if (ch === 'u' || ch === 'v') return true;
      if (GATE_RE.test(ch)) return gateOpen[ch] === true;
      return FLOOR_CHARS.has(ch);
    }

    function pointTileDistance(px, py, tx, ty) {
      const nx = clamp(px, tx, tx + 1);
      const ny = clamp(py, ty, ty + 1);
      return Math.hypot(px - nx, py - ny);
    }

    function circleOverlapsTile(px, py, tx, ty) {
      return pointTileDistance(px, py, tx, ty) < PLAYER_RADIUS - 1e-9;
    }

    // from 为本次移动前的位置：若某格在脚下才关上（例如接力门/星链桥），允许玩家离开该格，
    // 但只允许“不再深入”该格（到该格的距离不减小），因此星链断开时不能继续向前穿桥。
    function collides(x, y, from) {
      const r = PLAYER_RADIUS;
      const x0 = Math.floor(x - r);
      const x1 = Math.floor(x + r);
      const y0 = Math.floor(y - r);
      const y1 = Math.floor(y + r);
      for (let ty = y0; ty <= y1; ty += 1) {
        for (let tx = x0; tx <= x1; tx += 1) {
          if (tileWalkable(tx, ty)) continue;
          if (!circleOverlapsTile(x, y, tx, ty)) continue;
          if (from) {
            const dFrom = pointTileDistance(from.x, from.y, tx, ty);
            const dTo = pointTileDistance(x, y, tx, ty);
            // 只允许“离开/不再深入”这格；继续往门/桥里走会被挡住
            if (dTo + 1e-9 >= dFrom) continue;
          }
          return true;
        }
      }
      return false;
    }

    function withinBeacon(slot) {
      return dist2(players[slot], island.beacon) <= BEACON_RADIUS * BEACON_RADIUS + 1e-9;
    }

    /* ---------------------------- 进入岛屿 ---------------------------- */
    function resetIslandRuntime(starIds, memoIds, savedGates = [], shardIds = []) {
      island = islands[islandIdx];
      const keptGates = new Set(Array.isArray(savedGates) ? savedGates : []);
      players = [
        { x: island.spawns[0].x, y: island.spawns[0].y },
        { x: island.spawns[1].x, y: island.spawns[1].y },
      ];
      intents = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
      stunMs = [0, 0];
      invulnUntil = [0, 0];
      lastInteractAt = [-1e9, -1e9];
      gateOpen = {};
      gatePrev = {};
      latchHold = {};
      platesOn = {};
      for (const g of Object.keys(island.gates)) {
        const rule = island.gateRules[g];
        let keep = keptGates.has(g) && rule && rule.mode !== 'any';
        if (g === 'H') keep = trialDone === true;
        gateOpen[g] = keep;
        gatePrev[g] = keep;
        latchHold[g] = keep && rule ? rule.latchMs || 0 : 0;
      }
      for (const p of Object.keys(island.plates)) platesOn[p] = false;
      runeHold = gateOpen.X ? island.runeHoldMs : 0;
      runeP1 = false;
      runeP2 = false;
      lanternsDone = gateOpen.G === true;
      lanternLit = island.lanterns.map(() => lanternsDone);
      lanternRemain = island.lanterns.map(() => (lanternsDone ? -1 : 0));
      beaconArmed = [false, false];
      beaconLit = false;
      bridgeWasActive = bridgeActiveNow();
      clearedFlag = false;
      clearT = 0;
      lastClear = null;
      islandMs = 0;
      hazardHits = 0;
      dirtyPickup = false;
      collectedStars = Array.isArray(starIds) ? starIds.slice() : [];
      collectedMemos = Array.isArray(memoIds) ? memoIds.slice() : [];
      collectedShards = Array.isArray(shardIds) ? shardIds.slice() : [];
      // Season 2 运行态
      dashMs = [0, 0];
      dashDir = [{ x: 1, y: 0 }, { x: -1, y: 0 }];
      lastDir = [{ x: 1, y: 0 }, { x: -1, y: 0 }];
      cooldowns = [0, 0];
      wardMs = 0;
      chainWasActive = chainActiveNow();
      trialActive = false;
      trialArmed = true;
      trialNodeIdx = 0;
      trialRemain = 0;
      trialMs = 0;
      trialRetryAt = 0;
      trialNodesLit = island.trial?.nodes ? island.trial.nodes.map(() => false) : [];
      trialSeal0 = false;
      trialSeal1 = false;
      lastCheckpointAt = elapsedMs;
      overResult = null;
    }

    function extractCampaign(data) {
      return {
        island: clampInt(data.island, 0, 5),
        cleared: clampInt(data.cleared, 0, 6),
        finished: data.finished === true,
        replay: data.replay === true,
        star: Array.isArray(data.star) ? data.star.slice() : [],
        memo: Array.isArray(data.memo) ? data.memo.slice() : [],
        gates: Array.isArray(data.gates) ? data.gates.slice() : [],
        playMs: Math.max(0, Math.round(Number(data.playMs) || 0)),
        totals: {
          star: clampInt(data.totals?.star, 0, allStar),
          memo: clampInt(data.totals?.memo, 0, allMemo),
        },
      };
    }

    function enterIsland(index, saved, { resumed = false, trialMode = false } = {}) {
      mode = trialMode ? 'trial' : 'campaign';
      trialLoaded = normalizeTrial(saved.trial);
      trialDone = trialLoaded.done === true;
      trialBest = trialLoaded.best;
      islandIdx = mode === 'trial' ? FINALE_INDEX : clampInt(index, 0, 5);
      island = islands[islandIdx];
      clearedCount = clampInt(saved.cleared, 0, 6);
      finishedFlag = saved.finished === true;
      // 已全通的存档再次进入游戏 = 重温终章（不重复累计全通总计）
      replayingFinal = mode === 'campaign' && finishedFlag;
      totalStar = clampInt(saved.totals?.star, 0, allStar);
      totalMemo = clampInt(saved.totals?.memo, 0, allMemo);
      totalPlayMs = Math.max(0, Number(saved.playMs) || 0);
      shardMap = normalizeShards(saved.shards);
      ratingList = normalizeRatings(saved.ratings);
      campaignBase = extractCampaign(saved);
      status = 'playing';
      if (mode === 'trial') {
        trialPlayMs = trialLoaded.playMs || 0;
        resetIslandRuntime(trialLoaded.star, trialLoaded.memo, trialDone ? ['H'] : [], trialLoaded.shard);
      } else {
        resetIslandRuntime(saved.star, saved.memo, saved.gates, shardMap[islandIdx] || []);
      }
      emit({ type: 'island-enter', island: islandIdx, resumed: Boolean(resumed), no: island.no, name: island.name, trial: mode === 'trial', finale: islandIdx === FINALE_INDEX });
    }

    /* ---------------------------- 序列化 / 存档 ---------------------------- */
    function latchedGates() {
      return Object.keys(island.gates)
        .filter((g) => gateOpen[g] === true && island.gateRules[g] && island.gateRules[g].mode !== 'any')
        .sort();
    }

    function shardsOut() {
      const out = {};
      for (const k of Object.keys(shardMap)) {
        const arr = shardMap[k];
        if (Array.isArray(arr) && arr.length) out[k] = arr.slice().sort((a, b) => a - b);
      }
      return out;
    }

    function trialOut() {
      if (mode !== 'trial') {
        const t = normalizeTrial(trialLoaded);
        return { done: t.done, best: t.best, star: t.star.slice(), memo: t.memo.slice(), shard: t.shard.slice(), gates: t.gates.slice(), playMs: t.playMs };
      }
      return {
        done: trialDone === true,
        best: clampInt(trialBest, 0, 3),
        star: collectedStars.slice(),
        memo: collectedMemos.slice(),
        shard: collectedShards.slice(),
        gates: trialDone ? ['H'] : [],
        playMs: Math.round(trialPlayMs),
      };
    }

    function serializeLive() {
      const shards = shardsOut();
      const ratings = ratingList.slice();
      const trial = trialOut();
      if (mode === 'trial') {
        const base = campaignBase || extractCampaign(freshData());
        return {
          v: SAVE_VERSION,
          island: base.island,
          cleared: base.cleared,
          finished: base.finished,
          replay: base.replay,
          star: base.star.slice(),
          memo: base.memo.slice(),
          gates: base.gates.slice(),
          playMs: base.playMs,
          totals: { star: base.totals.star, memo: base.totals.memo },
          shards,
          ratings,
          trial,
        };
      }
      return {
        v: SAVE_VERSION,
        island: islandIdx,
        cleared: clearedCount,
        finished: finishedFlag,
        replay: replayingFinal,
        star: collectedStars.slice(),
        memo: collectedMemos.slice(),
        gates: latchedGates(),
        playMs: Math.round(totalPlayMs),
        totals: { star: totalStar, memo: totalMemo },
        shards,
        ratings,
        trial,
      };
    }

    function saveNow() {
      if (!isSaveSlot(activeSlot)) return { ok: false, updatedAt: clock(), persisted: false };
      const data = serializeLive();
      const norm = normalizeSaveData(SAVE_CLONE(data));
      const res = writeSlot(activeSlot, data, norm ? buildMeta(norm) : undefined);
      if (res.ok) {
        savedAt = res.updatedAt;
        persistOk = res.persisted;
      }
      return res;
    }

    // 章节完成时写入的存档：主线指针推进到下一座（或标记全通/重温）；试炼模式只更新试炼与收集，主线字段原样保留。
    function saveAfterClear(finalIsland) {
      if (!isSaveSlot(activeSlot)) return;
      let data;
      if (mode === 'trial') {
        const base = campaignBase || extractCampaign(freshData());
        data = {
          v: SAVE_VERSION,
          island: base.island,
          cleared: base.cleared,
          finished: base.finished,
          replay: base.replay,
          star: base.star.slice(),
          memo: base.memo.slice(),
          gates: base.gates.slice(),
          playMs: base.playMs,
          totals: { star: base.totals.star, memo: base.totals.memo },
          shards: shardsOut(),
          ratings: ratingList.slice(),
          trial: trialOut(),
        };
      } else {
        const wasReplay = replayingFinal;
        data = {
          v: SAVE_VERSION,
          island: finalIsland ? 5 : Math.min(islandIdx + 1, 5),
          cleared: finalIsland ? 6 : Math.max(1, Math.min(6, clearedCount)),
          finished: finalIsland ? true : false,
          replay: finalIsland ? wasReplay : false,
          star: finalIsland ? collectedStars.slice() : [],
          memo: finalIsland ? collectedMemos.slice() : [],
          gates: [],
          playMs: Math.round(totalPlayMs),
          totals: { star: totalStar, memo: totalMemo },
          shards: shardsOut(),
          ratings: ratingList.slice(),
          trial: trialOut(),
        };
      }
      const norm = normalizeSaveData(SAVE_CLONE(data));
      const res = writeSlot(activeSlot, data, norm ? buildMeta(norm) : undefined);
      if (res.ok) {
        savedAt = res.updatedAt;
        persistOk = res.persisted;
      }
    }

    function saveInfo() {
      const slots = SAVE_SLOTS.map((slot) => {
        const entry = mem.get(slot);
        if (!entry) return { slot, empty: true, title: '', subtitle: '', detail: '', updatedAt: 0, trial: null };
        const data = entry.data;
        const meta = buildMeta(data);
        return {
          slot,
          empty: false,
          title: meta.title,
          subtitle: meta.subtitle,
          detail: meta.detail,
          updatedAt: entry.updatedAt || 0,
          trial: { done: data.trial?.done === true, best: data.trial?.best || 0 },
          cleared: data.cleared || 0,
        };
      });
      return { status, activeSlot, savedAt, slots };
    }

    /* ---------------------------- 菜单操作 ---------------------------- */
    function selectLatestAsActive() {
      const latest = latestSlot();
      activeSlot = latest;
      savedAt = latest ? mem.get(latest)?.updatedAt || null : null;
    }

    function handleSaveNew(slot) {
      const data = freshData();
      const res = writeSlot(slot, data, buildMeta(data));
      activeSlot = slot;
      savedAt = res.updatedAt;
      persistOk = res.persisted;
      // 用写入后的归一化数据启动（含真实 updatedAt 无关的 fresh 内容）
      enterIsland(0, normalizeSaveData(data) || data, { resumed: false });
    }

    function handleSaveLoad(slot) {
      const entry = mem.get(slot);
      if (!entry) {
        emit({ type: 'save-missing', slot });
        return;
      }
      const data = normalizeSaveData(entry.data);
      if (!data) {
        emit({ type: 'save-missing', slot });
        return;
      }
      activeSlot = slot;
      savedAt = entry.updatedAt || null;
      persistOk = hasStore;
      if (data.finished && !data.replay) {
        // 已全通的存档：从终章重温（存档里的终章星屑不重复计入全通总计；新字段原样保留）
        enterIsland(5, {
          ...data,
          star: [],
          memo: [],
          gates: [],
          playMs: data.playMs,
          totals: data.totals,
        }, { resumed: true });
      } else {
        enterIsland(data.island, data, { resumed: true });
      }
    }

    /** 终章试炼入口：用指定存档位进入「星链天穹」；空槽自动建一份新档。 */
    function handleTrialEnter(slotRaw) {
      // 显式传入的 slot 必须是合法存档位；未传时回退到当前高亮 / 最近使用 / 1 号位
      if (slotRaw !== undefined && slotRaw !== null && !isSaveSlot(slotRaw)) return;
      let slot = slotRaw;
      if (!isSaveSlot(slot)) slot = isSaveSlot(activeSlot) ? activeSlot : latestSlot() ?? 1;
      const entry = mem.get(slot);
      let data = entry ? normalizeSaveData(entry.data) : null;
      if (!data) {
        data = freshData();
        const res = writeSlot(slot, data, buildMeta(data));
        persistOk = res.persisted;
        savedAt = res.updatedAt;
      } else {
        savedAt = entry.updatedAt || null;
      }
      activeSlot = slot;
      persistOk = hasStore;
      enterIsland(FINALE_INDEX, data, { resumed: false, trialMode: true });
    }

    function handleSaveDelete(slot) {
      const had = mem.has(slot);
      mem.delete(slot);
      deleteSlotFromStore(slot);
      if (activeSlot === slot) selectLatestAsActive();
      if (had) emit({ type: 'save-deleted', slot });
    }

    /* ---------------------------- 机关 ---------------------------- */
    function tileOfPlayer(slot) {
      return tileAt(players[slot].x, players[slot].y);
    }

    function refreshPlates() {
      for (const p of Object.keys(island.plates)) platesOn[p] = false;
      for (const slot of [0, 1]) {
        const ch = tileOfPlayer(slot);
        if (island.plates[ch]) platesOn[ch] = true;
      }
    }

    /* ---------------------------- 守护者试炼 ---------------------------- */
    function startTrial() {
      const trial = island.trial;
      trialActive = true;
      trialArmed = false;
      trialNodeIdx = 0;
      trialRemain = trial.ms;
      trialMs = 0;
      trialNodesLit = trial.nodes.map(() => false);
      emit({ type: 'trial-start', ms: trial.ms, nodes: trial.nodes.length, x: island.altar?.x ?? players[0].x, y: island.altar?.y ?? players[0].y });
    }

    function failTrial(reason) {
      const at = trialNodeIdx;
      trialActive = false;
      trialArmed = false;
      trialRetryAt = elapsedMs + TRIAL_RETRY_MS;
      trialNodeIdx = 0;
      trialRemain = 0;
      trialMs = 0;
      trialNodesLit = island.trial.nodes.map(() => false);
      emit({ type: 'trial-fail', reason: reason === 'chain' ? 'chain' : 'time', node: at, x: island.altar?.x ?? 0, y: island.altar?.y ?? 0 });
    }

    function succeedTrial() {
      trialActive = false;
      trialArmed = false;
      trialDone = true;
      trialRemain = 0;
      if (island.gates.H) {
        gateOpen.H = true;
      }
      trialLoaded = { ...trialOut(), done: true, best: Math.max(trialBest, 1) };
      emit({ type: 'trial-success', ms: Math.round(trialMs), nodes: island.trial.nodes.length, x: island.altar?.x ?? 0, y: island.altar?.y ?? 0 });
      saveNow();
    }

    function updateTrial(dt) {
      if (islandIdx !== FINALE_INDEX || mode !== 'trial' || !island.trial?.enabled) return;
      const onU = tileOfPlayer(0) === 'u';
      const onV = tileOfPlayer(1) === 'v';
      trialSeal0 = onU;
      trialSeal1 = onV;
      if (trialDone) {
        trialActive = false;
        return;
      }
      if (!trialActive) {
        if (!(onU && onV)) trialArmed = true;
        if (onU && onV && trialArmed && chainActiveNow() && elapsedMs + 1e-6 >= trialRetryAt) startTrial();
        return;
      }
      trialMs += dt;
      trialRemain -= dt;
      if (!chainActiveNow()) {
        failTrial('chain');
        return;
      }
      const nodes = island.trial.nodes;
      const node = nodes[trialNodeIdx];
      if (node) {
        const r2 = island.trial.nodeRadius * island.trial.nodeRadius + 1e-9;
        if (dist2(players[0], node) <= r2 && dist2(players[1], node) <= r2) {
          trialNodesLit[trialNodeIdx] = true;
          emit({ type: 'trial-node', index: trialNodeIdx, total: nodes.length, x: node.x, y: node.y });
          trialNodeIdx += 1;
          if (trialNodeIdx >= nodes.length) {
            succeedTrial();
            return;
          }
        }
      }
      if (trialRemain <= 0) failTrial('time');
    }

    function applyMechanisms(dt) {
      refreshPlates();
      // 1) 星纹板机关：any 门随踏板实时开/关（不锁存）；all 门在两人同时踩住片刻后永久打开
      for (const g of Object.keys(island.gateRules)) {
        const rule = island.gateRules[g];
        if (rule.mode === 'any') {
          gateOpen[g] = rule.plates.some((p) => platesOn[p]);
        } else if (rule.mode === 'all' && !gateOpen[g]) {
          const ok = rule.plates.length > 0 && rule.plates.every((p) => platesOn[p]);
          if (ok) {
            latchHold[g] += dt;
            if (latchHold[g] + 1e-6 >= rule.latchMs) gateOpen[g] = true;
          } else {
            latchHold[g] = 0;
          }
        }
      }
      // 2) 双生星印：P1 必须站在 x，P2 必须站在 y；同时站定片刻后星门永久打开
      if (island.gates.X) {
        runeP1 = tileOfPlayer(0) === 'x';
        runeP2 = tileOfPlayer(1) === 'y';
        if (gateOpen.X) {
          runeHold = island.runeHoldMs;
        } else if (runeP1 && runeP2) {
          runeHold += dt;
          if (runeHold + 1e-6 >= island.runeHoldMs) {
            runeHold = island.runeHoldMs;
            gateOpen.X = true;
          }
        } else {
          runeHold = 0;
        }
      }
      // 3) 雾灯：单盏亮 lanternWindowMs；两盏同时亮 → 雾门永久打开；熄灭前未凑齐则各自归零
      if (island.gates.G && !lanternsDone) {
        for (let i = 0; i < lanternLit.length; i += 1) {
          if (!lanternLit[i]) continue;
          lanternRemain[i] -= dt;
          if (lanternRemain[i] <= 0) {
            lanternLit[i] = false;
            lanternRemain[i] = 0;
            emit({ type: 'lantern-fade', index: i });
          }
        }
        if (lanternLit.length >= 2 && lanternLit[0] && lanternLit[1]) {
          lanternsDone = true;
          gateOpen.G = true;
          lanternRemain = lanternRemain.map(() => -1);
        }
      }
      // 3.5) 终章试炼（可能打开试炼之门 H）
      updateTrial(dt);
      // 4) 星门开/关事件（含锁存门与接力门的动态开关）
      let latchedOpened = false;
      for (const g of Object.keys(island.gates)) {
        const nowOpen = gateOpen[g] === true;
        if (nowOpen !== gatePrev[g]) {
          gatePrev[g] = nowOpen;
          emit({ type: nowOpen ? 'gate-open' : 'gate-close', gate: g });
          const rule = island.gateRules[g];
          if (nowOpen && rule && rule.mode !== 'any') latchedOpened = true;
        }
      }
      // 5) 共鸣星桥状态变化
      if (island.bridge) {
        const active = bridgeActiveNow();
        if (active !== bridgeWasActive) {
          bridgeWasActive = active;
          emit({ type: 'bridge', active });
        }
      }
      // 6) 星链状态变化（终章链桥 / 技能冷却加速 / 试炼都依赖它）
      const chainNow = chainActiveNow();
      if (chainNow !== chainWasActive) {
        chainWasActive = chainNow;
        emit({ type: 'chain', active: chainNow });
      }
      // 7) 离开信标范围则取消“已就位”
      if (!beaconLit) {
        for (const slot of [0, 1]) {
          if (beaconArmed[slot] && !withinBeacon(slot)) {
            beaconArmed[slot] = false;
            emit({ type: 'beacon-arm', slot, armed: false });
          }
        }
      }
      return latchedOpened;
    }

    /* ---------------------------- 信标 ---------------------------- */
    function lightBeacon(slot) {
      if (clearedFlag || overResult) return;
      if (!withinBeacon(0) || !withinBeacon(1)) return;
      clearedFlag = true;
      clearT = 0;
      beaconLit = true;
      beaconArmed = [true, true];
      const starGot = collectedStars.length;
      const memoGot = collectedMemos.length;
      const shardGot = collectedShards.length;
      const starTotal = island.stars.length;
      const memoTotal = island.memos.length;
      const shardTotal = island.shards.length;
      const rating = ratingFor(island, starGot, memoGot, shardGot);
      const isTrial = mode === 'trial';
      if (isTrial) {
        trialDone = true;
        trialActive = false;
        trialBest = Math.max(trialBest, rating);
        trialSavedRuntimeSync();
        lastClear = {
          trial: true,
          final: false,
          wasReplay: false,
          islandIndex: islandIdx,
          islandNo: island.no,
          name: island.name,
          starGot,
          starTotal,
          memoGot,
          memoTotal,
          shardGot,
          shardTotal,
          rating,
          islandMs,
          hazardHits,
        };
        saveAfterClear(false);
        emit({ type: 'beacon-lit', island: islandIdx, slot, final: false, trial: true });
        return;
      }
      const finalIsland = islandIdx === 5;
      const wasReplay = replayingFinal;
      // 星图碎片：拾取即持久；通关时合并
      const merged = new Set([...(shardMap[islandIdx] || []), ...collectedShards]);
      shardMap[islandIdx] = [...merged].sort((a, b) => a - b);
      ratingList[islandIdx] = Math.max(ratingList[islandIdx] || 0, rating);
      if (!wasReplay) {
        totalStar += starGot;
        totalMemo += memoGot;
        clearedCount = Math.min(6, clearedCount + 1);
      } else {
        clearedCount = 6;
      }
      if (finalIsland) finishedFlag = true;
      lastClear = {
        final: finalIsland,
        wasReplay,
        islandIndex: islandIdx,
        islandNo: island.no,
        name: island.name,
        starGot,
        starTotal,
        memoGot,
        memoTotal,
        shardGot,
        shardTotal,
        rating,
        islandMs,
        hazardHits,
      };
      saveAfterClear(finalIsland);
      emit({ type: 'beacon-lit', island: islandIdx, slot, final: finalIsland });
    }

    function trialSavedRuntimeSync() {
      // 把试炼运行态同步到 trialLoaded，保证非试炼模式或序列化时读到最新值
      trialLoaded = {
        done: trialDone === true,
        best: clampInt(trialBest, 0, 3),
        star: collectedStars.slice(),
        memo: collectedMemos.slice(),
        shard: collectedShards.slice(),
        gates: trialDone ? ['H'] : [],
        playMs: Math.round(trialPlayMs),
      };
    }

    function finalizeClear() {
      if (overResult || !lastClear) return;
      const c = lastClear;
      const stars = ratingStars(c.rating);
      const totalItems = c.starTotal + c.memoTotal + c.shardTotal;
      const pct = totalItems ? Math.round(((c.starGot + c.memoGot + c.shardGot) / totalItems) * 100) : 100;
      if (c.trial) {
        overResult = {
          winner: null,
          reason: 'island-clear',
          stats: {
            coop: true,
            title: '星链天穹 · 终章试炼完成',
            summary: '星链没有断，织星兽为你们让开了路；天穹尽头的信标，被两双手一起点亮。',
            notes: [
              `星屑 ${c.starGot}/${c.starTotal}`,
              `记忆碎片 ${c.memoGot}/${c.memoTotal}`,
              `星图碎片 ${c.shardGot}/${c.shardTotal}`,
              `试炼用时 ${fmtDuration(c.islandMs)}`,
              `探索度 ${pct}% · 评价 ${stars}`,
              `终章试炼最佳评价 ${ratingStars(trialBest)}`,
            ],
            failed: false,
            trial: true,
            trialBest,
            rating: c.rating,
          },
        };
        emit({ type: 'island-clear', island: c.islandIndex, final: false, trial: true });
        return;
      }
      const title = c.final ? '星屿全通' : `第 ${c.islandNo} 座星屿 · 完成`;
      const summary = c.final
        ? '六座星屿的信标全部点亮，夜海为你们亮起新的航路。'
        : `${c.name}的信标被你们一起点亮了，星海又亮起一座岛。`;
      const notes = [`星屑 ${c.starGot}/${c.starTotal}`, `记忆碎片 ${c.memoGot}/${c.memoTotal}`, `本岛用时 ${fmtDuration(c.islandMs)}`];
      if (c.shardTotal > 0) notes.push(`星图碎片 ${c.shardGot}/${c.shardTotal}`);
      notes.push(`探索度 ${pct}% · 评价 ${stars}`);
      if (c.final) {
        notes.push(`全程用时 ${fmtDuration(totalPlayMs)}`);
        notes.push('六座信标 6/6 全部点亮');
        if (c.wasReplay) notes.push(`重温终章 · 星屑 ${c.starGot}/${c.starTotal} · 记忆 ${c.memoGot}/${c.memoTotal}`);
        else notes.push(`星屑总计 ${totalStar}/${allStar} · 记忆总计 ${totalMemo}/${allMemo}`);
        notes.push('终章试炼「星链天穹」已解锁 · 可在存档菜单进入');
      } else {
        notes.push(`已点亮 ${clearedCount}/6 座信标`);
        notes.push(
          persistOk && hasStore
            ? `进度已自动存档 · 存档位 0${activeSlot}`
            : hasStore
              ? '本地存档写入失败 · 进度仅保留在本局'
              : '本地存档不可用 · 进度仅保留在本局',
        );
      }
      overResult = {
        winner: null,
        reason: 'island-clear',
        stats: {
          coop: true,
          title,
          summary,
          notes,
          failed: false,
          rating: c.rating,
        },
      };
      emit({ type: 'island-clear', island: c.islandIndex, final: c.final });
    }

    /* ---------------------------- 输入处理 ---------------------------- */
    function setIntent(slot, x, y) {
      // 只接受真正的有限数字：字符串/对象/数组等一律忽略
      if (typeof x !== 'number' || typeof y !== 'number') return;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      let mx = clamp(x, -1, 1);
      let my = clamp(y, -1, 1);
      const len = Math.hypot(mx, my);
      if (len < 0.16) {
        intents[slot] = { x: 0, y: 0 };
        return;
      }
      if (len > 1) {
        mx /= len;
        my /= len;
      }
      intents[slot] = { x: mx, y: my };
      lastDir[slot] = { x: mx, y: my };
    }

    function trySkill(slot) {
      if (clearedFlag || overResult || status !== 'playing') return;
      if (stunMs[slot] > 0) return;
      if (cooldowns[slot] > 0) return;
      if (slot === 0) {
        if (dashMs[0] > 0) return;
        const d = lastDir[0] || { x: 1, y: 0 };
        const len = Math.hypot(d.x, d.y) || 1;
        dashDir[0] = { x: d.x / len, y: d.y / len };
        dashMs[0] = DASH_MS;
        cooldowns[0] = DASH_COOLDOWN_MS;
        emit({ type: 'skill', slot: 0, kind: 'dash', dirX: Math.round(dashDir[0].x * 100) / 100, dirY: Math.round(dashDir[0].y * 100) / 100, cd: DASH_COOLDOWN_MS, x: players[0].x, y: players[0].y });
      } else {
        wardMs = WARD_MS;
        cooldowns[1] = WARD_COOLDOWN_MS;
        emit({ type: 'skill', slot: 1, kind: 'ward', ms: WARD_MS, cd: WARD_COOLDOWN_MS, x: players[1].x, y: players[1].y });
      }
    }

    function tryInteract(slot) {
      if (clearedFlag || overResult || status !== 'playing') return;
      if (stunMs[slot] > 0) return;
      if (elapsedMs - lastInteractAt[slot] < INTERACT_COOLDOWN_MS) return;
      lastInteractAt[slot] = elapsedMs;

      // 信标：靠近后各按一次互动；两人都在范围内且都已就位 → 点亮
      if (withinBeacon(slot)) {
        if (beaconLit) return;
        const other = 1 - slot;
        if (beaconArmed[slot]) {
          // 再按一次可以取消自己的就位
          beaconArmed[slot] = false;
          emit({ type: 'beacon-arm', slot, armed: false });
          return;
        }
        if (!withinBeacon(other)) {
          // 搭档还不在信标旁：先记下“已就位”，等搭档赶到；离开范围会自动取消
          beaconArmed[slot] = true;
          emit({ type: 'beacon-arm', slot, armed: true, waiting: true });
          return;
        }
        beaconArmed[slot] = true;
        if (beaconArmed[other]) {
          emit({ type: 'beacon-arm', slot, armed: true });
          lightBeacon(slot);
        } else {
          emit({ type: 'beacon-arm', slot, armed: true, waiting: true });
        }
        return;
      }

      // 雾灯：靠近未点亮的雾灯 → 点亮；两盏同时亮 → 雾门锁存
      if (island.lanterns.length) {
        for (let i = 0; i < island.lanterns.length; i += 1) {
          const l = island.lanterns[i];
          if (dist2(players[slot], l) > LANTERN_RADIUS * LANTERN_RADIUS + 1e-9) continue;
          if (lanternsDone || lanternLit[i]) return;
          lanternLit[i] = true;
          lanternRemain[i] = island.lanternWindowMs;
          emit({ type: 'lantern-lit', index: i, slot, windowMs: island.lanternWindowMs });
          if (lanternLit.length >= 2 && lanternLit.every(Boolean)) {
            lanternsDone = true;
            gateOpen.G = true;
            lanternRemain = lanternRemain.map(() => -1);
          }
          return;
        }
      }
    }

    function input(rawSlot, payload) {
      const slot = rawSlot === 0 || rawSlot === 1 ? rawSlot : null;
      if (slot === null) return;
      if (!isPlainObject(payload)) return;
      if (overResult) return;
      const type = typeof payload.type === 'string' ? payload.type : '';
      if (status === 'menu') {
        // 菜单状态只接受存档操作与终章试炼入口
        if (type === 'save:new') {
          if (isSaveSlot(payload.slot)) handleSaveNew(payload.slot);
        } else if (type === 'save:load') {
          if (isSaveSlot(payload.slot)) handleSaveLoad(payload.slot);
        } else if (type === 'save:delete') {
          if (isSaveSlot(payload.slot)) handleSaveDelete(payload.slot);
        } else if (type === 'trial:enter') {
          handleTrialEnter(payload.slot);
        }
        return;
      }
      if (clearedFlag) return;
      if (type === 'move') {
        setIntent(slot, payload.x, payload.y);
      } else if (type === 'interact') {
        tryInteract(slot);
      } else if (type === 'skill') {
        trySkill(slot);
      }
    }

    /* ---------------------------- 移动 / 收集 / 危险区 ---------------------------- */
    function movePlayers(stepMs) {
      const seconds = stepMs / 1000;
      for (const slot of [0, 1]) {
        if (stunMs[slot] > 0) continue;
        const p = players[slot];
        // 星灵·流光冲刺：沿冲刺方向高速位移（撞墙即停，期间跳过危险格判定）
        if (dashMs[slot] > 0) {
          const d = dashDir[slot];
          const step = Math.min(stepMs, dashMs[slot]);
          dashMs[slot] = Math.max(0, dashMs[slot] - stepMs);
          const dist = (DASH_SPEED * step) / 1000;
          if (d.x !== 0) {
            const nx = p.x + d.x * dist;
            if (!collides(nx, p.y, p)) p.x = nx;
          }
          if (d.y !== 0) {
            const ny = p.y + d.y * dist;
            if (!collides(p.x, ny, p)) p.y = ny;
          }
          p.x = clamp(p.x, 0.001, island.w - 0.001);
          p.y = clamp(p.y, 0.001, island.h - 0.001);
          if (dashMs[slot] <= 0) emit({ type: 'dash-end', slot, x: p.x, y: p.y });
          continue;
        }
        const intent = intents[slot];
        if (!intent || (intent.x === 0 && intent.y === 0)) continue;
        const dx = intent.x * PLAYER_SPEED * seconds;
        const dy = intent.y * PLAYER_SPEED * seconds;
        if (dx !== 0) {
          const nx = p.x + dx;
          if (!collides(nx, p.y, p)) p.x = nx;
        }
        if (dy !== 0) {
          const ny = p.y + dy;
          if (!collides(p.x, ny, p)) p.y = ny;
        }
        p.x = clamp(p.x, 0.001, island.w - 0.001);
        p.y = clamp(p.y, 0.001, island.h - 0.001);
      }
    }

    function collectPickups() {
      for (const slot of [0, 1]) {
        const p = players[slot];
        for (const s of island.stars) {
          if (collectedStars.includes(s.id)) continue;
          if (dist2(p, s) <= PICKUP_RADIUS * PICKUP_RADIUS + 1e-9) {
            collectedStars.push(s.id);
            emit({ type: 'collect', slot, kind: 'star', id: s.id, island: islandIdx });
            dirtyPickup = true;
          }
        }
        for (const m of island.memos) {
          if (collectedMemos.includes(m.id)) continue;
          if (dist2(p, m) <= PICKUP_RADIUS * PICKUP_RADIUS + 1e-9) {
            collectedMemos.push(m.id);
            emit({ type: 'collect', slot, kind: 'memory', id: m.id, island: islandIdx });
            dirtyPickup = true;
          }
        }
        for (const sh of island.shards || []) {
          if (collectedShards.includes(sh.id)) continue;
          if (dist2(p, sh) <= SHARD_RADIUS * SHARD_RADIUS + 1e-9) {
            collectedShards.push(sh.id);
            if (mode === 'campaign') {
              const cur = new Set([...(shardMap[islandIdx] || []), sh.id]);
              shardMap[islandIdx] = [...cur].sort((a, b) => a - b);
            }
            emit({ type: 'collect', slot, kind: 'shard', id: sh.id, island: islandIdx, total: collectedShards.length, max: (island.shards || []).length });
            dirtyPickup = true;
          }
        }
      }
    }

    function hazardShielded(slot) {
      if (dashMs[slot] > 0) return true;
      if (wardMs > 0 && dist2(players[slot], players[1]) <= WARD_RADIUS * WARD_RADIUS + 1e-9) return true;
      return false;
    }

    function checkHazards() {
      for (const slot of [0, 1]) {
        if (elapsedMs < invulnUntil[slot]) continue;
        if (tileOfPlayer(slot) !== '!') continue;
        if (hazardShielded(slot)) continue;
        const spawn = island.spawns[slot];
        players[slot] = { x: spawn.x, y: spawn.y };
        intents[slot] = { x: 0, y: 0 };
        stunMs[slot] = HAZARD_STUN_MS;
        invulnUntil[slot] = elapsedMs + HAZARD_INVULN_MS;
        hazardHits += 1;
        emit({ type: 'hazard', slot, island: islandIdx });
      }
    }

    /* ---------------------------- 主循环 ---------------------------- */
    function tick(rawDt) {
      if (overResult || status !== 'playing') return;
      let dt = Number(rawDt);
      if (!Number.isFinite(dt) || dt <= 0) return;
      dt = Math.min(dt, 60000);

      if (clearedFlag) {
        clearT += dt;
        if (clearT + 1e-6 >= CLEAR_CELEBRATION_MS) finalizeClear();
        return;
      }

      elapsedMs += dt;
      islandMs += dt;
      if (mode === 'trial') trialPlayMs += dt;
      else totalPlayMs += dt;
      for (const slot of [0, 1]) {
        if (stunMs[slot] > 0) stunMs[slot] = Math.max(0, stunMs[slot] - dt);
      }
      // 星灵技能冷却：星链同频时冷却加速 25%
      const cdGain = chainActiveNow() ? CHAIN_COOLDOWN_BOOST : 1;
      for (const slot of [0, 1]) {
        if (cooldowns[slot] > 0) cooldowns[slot] = Math.max(0, cooldowns[slot] - dt * cdGain);
      }
      if (wardMs > 0) {
        wardMs = Math.max(0, wardMs - dt);
        if (wardMs <= 0) emit({ type: 'ward-end', slot: 1, x: players[1].x, y: players[1].y });
      }

      // 移动按 ≤33.4ms 的子步执行，防止大步长穿墙/跳过收集；一帧最多模拟 700ms 的位移
      const moveSpan = Math.min(dt, 700);
      const steps = Math.max(1, Math.ceil(moveSpan / 33.34 - 1e-9));
      const stepMs = moveSpan / steps;
      dirtyPickup = false;
      for (let i = 0; i < steps; i += 1) {
        movePlayers(stepMs);
        collectPickups();
        checkHazards();
      }
      const latchedOpened = applyMechanisms(dt);

      // 收集或锁存星门打开触发即时自动存档（同一 tick 内多处变化合并为一次写入）
      if ((dirtyPickup || latchedOpened) && !clearedFlag) saveNow();

      // 检查点：每 20 秒写盘一次（即使没有任何变化）
      if (!clearedFlag && elapsedMs - lastCheckpointAt + 1e-6 >= checkpointMs) {
        lastCheckpointAt = elapsedMs;
        saveNow();
      }
    }

    /* ---------------------------- 快照 ---------------------------- */
    function snapshot() {
      const save = saveInfo();
      if (status === 'menu') {
        return { status: 'menu', save };
      }
      const gates = {};
      for (const g of Object.keys(island.gates)) {
        const rule = island.gateRules[g];
        let p = gateOpen[g] ? 1 : 0;
        if (!gateOpen[g]) {
          if (rule && rule.mode === 'all') p = clamp(latchHold[g] / rule.latchMs, 0, 1);
          else if (rule && rule.mode === 'runes') p = clamp(runeHold / island.runeHoldMs, 0, 1);
          else if (rule && rule.mode === 'trial' && trialActive) p = clamp(trialRemain / Math.max(1, island.trial.ms), 0, 1);
        }
        gates[g] = { open: gateOpen[g] === true, p: Math.round(p * 100) / 100 };
      }
      const beaconArmedOut = [beaconArmed[0] === true, beaconArmed[1] === true];
      const chainNow = chainActiveNow();
      const snap = {
        status: 'playing',
        save,
        mode,
        island: islandIdx,
        cleared: clearedCount,
        finished: finishedFlag,
        replay: replayingFinal,
        t: Math.round(elapsedMs),
        islandT: Math.round(islandMs),
        islandCleared: clearedFlag,
        clearP: clearedFlag ? Math.round(clamp(clearT / CLEAR_CELEBRATION_MS, 0, 1) * 100) / 100 : 0,
        players: [0, 1].map((slot) => {
          const p = players[slot];
          const dashing = dashMs[slot] > 0;
          const moving = dashing || (stunMs[slot] <= 0 && (Math.abs(intents[slot].x) > 0.01 || Math.abs(intents[slot].y) > 0.01));
          return {
            slot,
            x: Math.round(p.x * 100) / 100,
            y: Math.round(p.y * 100) / 100,
            stun: Math.round(stunMs[slot]),
            armed: beaconArmedOut[slot],
            moving,
            dashing,
          };
        }),
        got: { star: collectedStars.slice(), memo: collectedMemos.slice(), shard: collectedShards.slice() },
        plates: { ...platesOn },
        gates,
        beacon: { lit: beaconLit, armed: beaconArmedOut },
        chain: {
          active: chainNow,
          dist: Math.round(Math.sqrt(dist2(players[0], players[1])) * 10) / 10,
          radius: CHAIN_RADIUS,
        },
        skill: [
          {
            cd: Math.round(cooldowns[0]),
            cdMax: DASH_COOLDOWN_MS,
            ready: cooldowns[0] <= 0 && stunMs[0] <= 0,
            active: dashMs[0] > 0,
          },
          {
            cd: Math.round(cooldowns[1]),
            cdMax: WARD_COOLDOWN_MS,
            ready: cooldowns[1] <= 0 && stunMs[1] <= 0,
            active: wardMs > 0,
            remain: Math.round(Math.max(0, wardMs)),
          },
        ],
        ward: { active: wardMs > 0, remain: Math.round(Math.max(0, wardMs)), radius: WARD_RADIUS },
        shardTotal: (island.shards || []).length,
        rating: mode === 'trial' ? trialBest : ratingList[islandIdx] || 0,
      };
      if (island.runes.p1.length || island.runes.p2.length) {
        snap.runes = {
          p: Math.round(clamp(runeHold / island.runeHoldMs, 0, 1) * 100) / 100,
          p1: runeP1 === true,
          p2: runeP2 === true,
        };
      }
      if (island.lanterns.length) {
        snap.lanterns = island.lanterns.map((l, i) => ({
          lit: lanternLit[i] === true,
          remain: lanternLit[i] ? Math.max(0, Math.round(lanternRemain[i] < 0 ? 0 : lanternRemain[i])) : 0,
          done: lanternsDone && lanternLit[i] === true,
        }));
        snap.lanternWindowMs = island.lanternWindowMs;
      }
      if (island.bridge) {
        const d = Math.sqrt(dist2(players[0], players[1]));
        snap.bridge = {
          active: bridgeActiveNow(),
          dist: Math.round(d * 10) / 10,
          radius: island.resonanceRadius,
        };
      }
      if (islandIdx === FINALE_INDEX && island.trial) {
        snap.trial = {
          enabled: island.trial.enabled === true,
          done: trialDone === true,
          active: trialActive === true,
          armed: trialArmed === true,
          remain: Math.round(Math.max(0, trialRemain)),
          ms: island.trial.ms,
          node: trialNodeIdx,
          nodes: trialNodesLit.slice(),
          total: island.trial.nodes.length,
          nodeRadius: island.trial.nodeRadius,
          seals: [trialSeal0 === true, trialSeal1 === true],
          retry: Math.max(0, Math.round(trialRetryAt - elapsedMs)),
          time: Math.round(trialMs),
          best: trialBest,
          playMs: Math.round(trialPlayMs),
          doneNodes: (island.trial.nodes || []).map((n) => ({ x: n.x, y: n.y })),
          entrance: island.trialSeals ? { p1: island.trialSeals.p1[0] ? { x: island.trialSeals.p1[0].x, y: island.trialSeals.p1[0].y } : null, p2: island.trialSeals.p2[0] ? { x: island.trialSeals.p2[0].x, y: island.trialSeals.p2[0].y } : null } : null,
        };
      }
      return snap;
    }

    // 初始化：进入菜单，高亮最近使用的存档位
    selectLatestAsActive();
    for (const g of Object.keys(core.islands[0].gates)) gateOpen[g] = false;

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
