// Season 2 平台集成检查：我们的 14 款机台目录、资源、插件、分区与元数据完整性。
// 说明：工作区可能同时有其它并行线新增的额外游戏/插件（例如 borrowed-wonders/adventure），
// 这里的断言只针对「双人电玩街 Season 2」自己的 14 款，不要求注册表/目录恰好只有 14 个。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES, GAME_IDS, GAME_BY_ID, ZONES } from '../public/js/game-meta.js';
import { loadGames } from '../server/games/registry.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const silent = { log() {}, warn() {}, error() {} };

const OUR_IDS = [
  'neon-rink', 'ink-rush', 'beat-duel', 'quick-draw',
  'star-isles', 'neon-duo', 'dumpling-home', 'neon-drift', 'echo-grid', 'neon-range', 'style-lab',
  'night-kitchen', 'starport-guard', 'neon-gambit',
];
const ourGames = OUR_IDS.map((id) => GAME_BY_ID[id]).filter(Boolean);

test('Season 2 目录：14 款自有唯一机台 + 3 长线 / 11 短线 + 新游戏标记', () => {
  for (const id of OUR_IDS) assert.ok(GAME_BY_ID[id], `game-meta 缺少 ${id}`);
  assert.equal(ourGames.length, 14);
  assert.equal(new Set(GAME_IDS).size, GAME_IDS.length, '全部 id 不能重复');
  assert.equal(new Set(ourGames.map((g) => g.no)).size, 14, '自有 14 款编号不能重复');
  assert.deepEqual(
    ourGames.filter((g) => g.zone === 'long').map((g) => g.id).sort(),
    ['dumpling-home', 'neon-duo', 'star-isles']
  );
  assert.equal(ourGames.filter((g) => g.zone === 'short').length, 11);
  assert.deepEqual(
    ourGames.filter((g) => g.isNew).map((g) => g.id).sort(),
    ['neon-gambit', 'night-kitchen', 'starport-guard']
  );
  assert.equal(GAME_BY_ID['night-kitchen'].title, '深夜食堂');
  assert.equal(GAME_BY_ID['starport-guard'].title, '星港守卫');
  assert.equal(GAME_BY_ID['neon-gambit'].title, '霓虹棋局');
  assert.ok(ZONES.find((z) => z.id === 'short' && !/一局定输赢/.test(z.desc + z.hint)), '短线区文案不应再写一局定输赢');
});

test('Season 2 目录：每款自有游戏都有服务器插件、客户端渲染器、CSS 与封面', () => {
  const required = ['id', 'no', 'title', 'en', 'zone', 'genre', 'tagline', 'description', 'tags', 'meta', 'accent', 'accent2', 'cover', 'controlDesktop', 'controlMobile', 'rules'];
  for (const game of ourGames) {
    for (const key of required) {
      assert.ok(game[key] !== undefined && game[key] !== null && game[key] !== '', `${game.id} 缺少字段 ${key}`);
      if (key !== 'zone' && Array.isArray(game[key])) assert.ok(game[key].length > 0, `${game.id}.${key} 不能为空`);
    }
    assert.ok(game.rules.length >= 3, `${game.id} 规则至少 3 条`);
    assert.ok(exists(`server/games/${game.id}.js`), `缺少 server/games/${game.id}.js`);
    assert.ok(exists(`public/js/games/${game.id}.js`), `缺少 public/js/games/${game.id}.js`);
    assert.ok(exists(`public/css/games/${game.id}.css`), `缺少 public/css/games/${game.id}.css`);
    assert.ok(exists(`public/art/covers/${game.id}.svg`), `缺少封面 public/art/covers/${game.id}.svg`);
    if (game.music && game.music !== 'beat') {
      assert.ok(exists(`public/audio/music/${game.music}.wav`), `${game.id} 的音乐 ${game.music} 未落盘`);
    }
    assert.equal(game.cover, `/art/covers/${game.id}.svg`, `${game.id} 封面路径约定`);
  }
});

test('Season 2 目录：14 款服务器插件可被注册表加载（允许并行线额外插件）', async () => {
  const games = await loadGames({ logger: silent });
  for (const id of OUR_IDS) {
    const def = games.get(id);
    assert.ok(def, `注册表缺少 ${id}`);
    assert.equal(def.id, id);
    assert.equal(typeof def.create, 'function', `${id} 缺少 create`);
    assert.ok(Number(def.tickRate) >= 10 && Number(def.tickRate) <= 60, `${id} tickRate 不合法`);
  }
});

test('Season 2 客户端：14 个渲染器可被动态 import，且导出 id/create', async () => {
  const pending = ourGames.map(async (game) => {
    const url = new URL(`../public/js/games/${game.id}.js`, import.meta.url).href;
    const mod = await import(url);
    assert.ok(mod.default, `${game.id} 缺少 default export`);
    assert.equal(mod.default.id, game.id, `${game.id} renderer id 不一致`);
    assert.equal(typeof mod.default.create, 'function', `${game.id} renderer 缺少 create`);
  });
  await Promise.all(pending);
});
