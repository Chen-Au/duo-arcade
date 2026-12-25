// 双人电玩街 · 本地存档仓库
// ---------------------------------------------------------------------------
// 长线游戏共享存档：按「两位玩家的稳定身份」生成 pairKey，每个游戏 3 个槽位。
// 数据落在本地 JSON 文件里（默认 server/data_local/saves.json），服务器重启后仍在；
// 写入使用临时文件 + rename，避免进程中途退出写坏存档。
//
// 用法：
//   const store = createSaveStore({ file: 'server/data_local/saves.json' });
//   const scoped = store.scope('star-isles', pairKey);
//   scoped.list()                 -> [{ slot, meta, updatedAt }]
//   scoped.get(slot)              -> { slot, data, meta, updatedAt } | null
//   scoped.set(slot, data, meta)  -> { ok: true, updatedAt } | { ok: false, error }
//   scoped.delete(slot)           -> { ok: true, removed }
//
// 游戏插件拿到的是 roomManager 注入的 ctx.store（已经绑定 gameId 和 pairKey）。
// 存档内容必须可 JSON 序列化；单个槽位上限 64KB。
// 第 3 个参数可传 { players: [{ slot, name, profileId }] }：双方昵称与玩家 ID 会随
// 存档一起写进 saves.json 的 pairs[pairKey].players，方便确认这份进度属于谁。
import fs from 'node:fs';
import path from 'node:path';

export const SAVE_SLOTS = 3;
export const MAX_DATA_BYTES = 64 * 1024;
export const MAX_META_BYTES = 4 * 1024;
const MAX_SAVE_FILE_BYTES = 8 * 1024 * 1024;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toJsonSafe(value, fallback = null) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return fallback;
  }
}

function byteLength(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function normalizeSlot(raw) {
  const slot = Number(raw);
  if (!Number.isInteger(slot) || slot < 1 || slot > SAVE_SLOTS) return null;
  return slot;
}

function validKey(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(value);
}

function validGameId(value) {
  return typeof value === 'string' && /^[a-z0-9-]{2,40}$/.test(value);
}

function cleanText(value, max) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
}

/**
 * 规范化「这对存档的主人」：只保留 slot/name/id（id 即玩家的持久 profileId）。
 * 不存 token、不存 socketId，也不把 ID 当作登录凭据。
 */
export function normalizeSaveIdentity(players) {
  if (!Array.isArray(players)) return [];
  const bySlot = new Map();
  for (const raw of players) {
    if (!isPlainObject(raw)) continue;
    const slot = Number(raw.slot);
    if (slot !== 0 && slot !== 1) continue;
    bySlot.set(slot, {
      slot,
      name: cleanText(raw.name, 24),
      id: cleanText(raw.id ?? raw.profileId, 64),
    });
  }
  return [0, 1].filter((slot) => bySlot.has(slot)).map((slot) => bySlot.get(slot));
}

function emptyDb() {
  return { version: 1, pairs: {} };
}

/**
 * 创建存档仓库。
 * @param {{file?: string|null, now?: () => number, logger?: {warn?: Function, error?: Function}}} options
 *   file 传 null 时仅保存在内存（测试用）；不传时默认写到 server/data_local/saves.json。
 */
export function createSaveStore(options = {}) {
  const logger = options.logger || console;
  const clock = typeof options.now === 'function' ? options.now : () => Date.now();
  let file = options.file;
  if (file === undefined) file = path.resolve('server', 'data_local', 'saves.json');
  const filePath = file ? path.resolve(String(file)) : null;

  function readDb() {
    if (!filePath) return emptyDb();
    try {
      if (!fs.existsSync(filePath)) return emptyDb();
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > MAX_SAVE_FILE_BYTES) {
        logger.warn?.(`[saves] 存档文件异常（${stat.size} 字节），暂不载入：${filePath}`);
        return emptyDb();
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) return emptyDb();
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed) || !isPlainObject(parsed.pairs)) return emptyDb();
      return { version: 1, pairs: parsed.pairs };
    } catch (err) {
      logger.warn?.(`[saves] 读取存档失败，将从空存档开始：${err?.message || err}`);
      return emptyDb();
    }
  }

  let db = readDb();

  function persist(next) {
    if (!filePath) return true;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next), 'utf8');
      fs.renameSync(tmp, filePath);
      return true;
    } catch (err) {
      logger.error?.(`[saves] 写入存档失败：${err?.message || err}`);
      return false;
    }
  }

  function ensurePair(next, pairKey) {
    if (!isPlainObject(next.pairs[pairKey])) next.pairs[pairKey] = { games: {} };
    if (!isPlainObject(next.pairs[pairKey].games)) next.pairs[pairKey].games = {};
    return next.pairs[pairKey].games;
  }

  function scope(gameId, pairKey, options = {}) {
    if (!validGameId(gameId)) throw new Error('invalid gameId for save scope');
    if (!validKey(pairKey)) throw new Error('invalid pairKey for save scope');
    const identity = normalizeSaveIdentity(options && options.players);

    const game = () => {
      const pairs = db.pairs[pairKey];
      if (!isPlainObject(pairs) || !isPlainObject(pairs.games)) return null;
      const slots = pairs.games[gameId];
      return isPlainObject(slots) ? slots : null;
    };

    return {
      gameId,
      pairKey,

      /** 返回当前已使用的槽位（不会包含 data，避免快照过大）。 */
      list() {
        const slots = game();
        if (!slots) return [];
        return Object.keys(slots)
          .map((k) => normalizeSlot(k))
          .filter(Boolean)
          .sort((a, b) => a - b)
          .map((slot) => ({
            slot,
            updatedAt: Number(slots[slot]?.updatedAt) || 0,
            meta: isPlainObject(slots[slot]?.meta) ? toJsonSafe(slots[slot].meta, {}) : {},
          }));
      },

      get(rawSlot) {
        const slot = normalizeSlot(rawSlot);
        if (!slot) return null;
        const slots = game();
        const entry = slots && slots[slot];
        if (!isPlainObject(entry)) return null;
        return {
          slot,
          updatedAt: Number(entry.updatedAt) || 0,
          meta: isPlainObject(entry.meta) ? toJsonSafe(entry.meta, {}) : {},
          data: entry.data === undefined ? null : toJsonSafe(entry.data, null),
        };
      },

      set(rawSlot, rawData, rawMeta = {}) {
        const slot = normalizeSlot(rawSlot);
        if (!slot) return { ok: false, error: '存档位无效' };
        if (rawData === undefined) return { ok: false, error: '存档内容为空' };
        let data;
        try {
          data = JSON.parse(JSON.stringify(rawData));
        } catch {
          return { ok: false, error: '存档内容无法保存' };
        }
        if (data === undefined) return { ok: false, error: '存档内容无法保存' };
        if (Buffer.byteLength(JSON.stringify(data), 'utf8') > MAX_DATA_BYTES) {
          return { ok: false, error: '存档内容过大' };
        }
        const safeMeta = rawMeta === undefined ? {} : toJsonSafe(rawMeta, null);
        if (!isPlainObject(safeMeta)) return { ok: false, error: '存档说明无效' };
        if (Buffer.byteLength(JSON.stringify(safeMeta), 'utf8') > MAX_META_BYTES) {
          return { ok: false, error: '存档说明过长' };
        }
        const updatedAt = Number(clock()) || Date.now();
        const next = structuredClone(db);
        const games = ensurePair(next, pairKey);
        if (!isPlainObject(games[gameId])) games[gameId] = {};
        games[gameId][String(slot)] = { data, meta: safeMeta, updatedAt };
        if (identity.length) {
          const pair = next.pairs[pairKey];
          pair.players = identity.map((p) => ({ ...p }));
          pair.playersUpdatedAt = updatedAt;
          if (!pair.createdAt) pair.createdAt = updatedAt;
        }
        if (!persist(next)) return { ok: false, error: '本地存档写入失败，请检查磁盘权限' };
        db = next;
        return { ok: true, updatedAt };
      },

      delete(rawSlot) {
        const slot = normalizeSlot(rawSlot);
        if (!slot) return { ok: false, error: '存档位无效' };
        const current = game();
        if (!current || !current[slot]) return { ok: true, removed: false };
        const next = structuredClone(db);
        delete next.pairs[pairKey].games[gameId][String(slot)];
        if (!persist(next)) return { ok: false, error: '本地存档写入失败，请检查磁盘权限' };
        db = next;
        return { ok: true, removed: true };
      },
    };
  }

  return {
    file: filePath,
    scope,
    /** 仅供测试/诊断：返回整个仓库的副本。 */
    dump() {
      return structuredClone(db);
    },
  };
}

/** 纯内存存档仓库，用于单元测试 / 无磁盘环境。 */
export function createMemorySaveStore() {
  return createSaveStore({ file: null });
}
