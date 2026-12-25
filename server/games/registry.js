// 自动发现 server/games/*.js 里的游戏插件。
// 每个插件 default export: { id, title, tickRate, create(ctx) }
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export async function loadGames({ directory = HERE, logger = console } = {}) {
  const games = new Map();
  let files = [];
  try {
    files = fs.readdirSync(directory);
  } catch {
    return games;
  }

  const gameFiles = files
    .filter((f) => f.endsWith('.js'))
    .filter((f) => !f.startsWith('_'))
    .filter((f) => f !== 'registry.js')
    .filter((f) => !f.includes('.test.'))
    .sort();

  for (const file of gameFiles) {
    const full = path.join(directory, file);
    const baseId = file.replace(/\.js$/, '');
    try {
      const mod = await import(pathToFileURL(full).href + `?v=${Date.now()}`);
      const def = mod.default;
      if (!def || typeof def !== 'object') {
        logger.warn?.(`[games] 跳过 ${file}: 缺少 default export`);
        continue;
      }
      if (typeof def.create !== 'function') {
        logger.warn?.(`[games] 跳过 ${file}: 缺少 create(ctx)`);
        continue;
      }
      const id = String(def.id || baseId);
      if (!/^[a-z0-9-]+$/.test(id)) {
        logger.warn?.(`[games] 跳过 ${file}: 非法 id ${id}`);
        continue;
      }
      const tickRate = Math.max(10, Math.min(60, Number(def.tickRate) || 30));
      games.set(id, {
        ...def,
        id,
        title: def.title || id,
        tickRate,
      });
    } catch (err) {
      logger.error?.(`[games] 加载 ${file} 失败: ${err?.message || err}`);
    }
  }
  return games;
}
