// 构建 GitHub Pages 静态站：展示页 + 《万物皆可借》本地同屏版（不需要 Node 服务）。
//   node scripts/build-pages.mjs
// 产物在 site/；仓库 gh-pages 分支根目录发布。源码 main 分支不提交 site/。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES } from '../public/js/game-meta.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const PAGES = path.join(ROOT, 'pages');
const ADV_SRC = path.join(ROOT, 'public', 'adventure');
const ADV_DST = path.join(SITE, 'adventure');

function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }
function mkdir(p) { fs.mkdirSync(p, { recursive: true }); }
function copyFile(src, dst) {
  if (!fs.existsSync(src)) throw new Error(`缺少源文件：${src}`);
  mkdir(path.dirname(dst));
  fs.copyFileSync(src, dst);
}
/** 递归复制，但跳过不需要发布的开发页/测试页。 */
function copyAdventure(src, dst) {
  mkdir(dst);
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (ent.name === 'gamepad-demo.html' || ent.name === 'dev.html') continue;
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyAdventure(s, d);
    else copyFile(s, d);
  }
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

rmrf(SITE);
mkdir(SITE);

/* ---------- 1. 展示页模板与资源 ---------- */
copyFile(path.join(PAGES, 'index.html'), path.join(SITE, 'index.html'));
copyFile(path.join(PAGES, 'pages.css'), path.join(SITE, 'pages.css'));
const assetMap = {
  'screenshots/adventure/3d-01-local-split-1440x900.png': 'assets/adventure-split.png',
  'screenshots/adventure/arcade-home-adventure-promo.png': 'assets/home-entry.png',
  'screenshots/adventure/3d-03-lan-host-1440x900.png': 'assets/adventure-lan-host.png',
  'screenshots/adventure/render/act2-market-1440.png': 'assets/adventure-market.png',
  'screenshots/adventure/render/act3-ending-1440.png': 'assets/adventure-tower.png',
};
for (const [src, dst] of Object.entries(assetMap)) copyFile(path.join(ROOT, src), path.join(SITE, dst));

const cards = GAMES.map((g) => {
  const zone = g.zone === 'long' ? '长线区' : '短线区';
  return `<article class="game-card">
        <div class="game-card__cover"><img src="assets/covers/${escapeHtml(g.id)}.svg" alt="${escapeHtml(g.title)} 封面" loading="lazy" width="1280" height="800" /></div>
        <div class="game-card__body">
          <p class="game-card__no">${escapeHtml(g.no)} <em>${zone}</em></p>
          <h3>${escapeHtml(g.title)}</h3>
          <p class="game-card__en">${escapeHtml(g.en)}</p>
          <p>${escapeHtml(g.tagline || '')}</p>
          <p class="game-card__meta">${escapeHtml(g.genre || '')} · ${escapeHtml(g.meta || '')}</p>
        </div>
      </article>`;
}).join('\n      ');
let showcase = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
if (!showcase.includes('<!-- GAME_CARDS -->')) throw new Error('展示页缺少 <!-- GAME_CARDS --> 占位');
showcase = showcase.replace('<!-- GAME_CARDS -->', cards);
fs.writeFileSync(path.join(SITE, 'index.html'), showcase);
for (const g of GAMES) {
  copyFile(path.join(ROOT, 'public', 'art', 'covers', `${g.id}.svg`), path.join(SITE, 'assets', 'covers', `${g.id}.svg`));
}

/* ---------- 2. 《万物皆可借》静态版（本地同屏可玩，联机入口隐藏） ---------- */
copyAdventure(ADV_SRC, ADV_DST);
const advIndexPath = path.join(ADV_DST, 'index.html');
let advHtml = fs.readFileSync(advIndexPath, 'utf8');
// 静态站没有 Socket.IO 服务：移除脚本（静态模式下 shell 也不会初始化联机 session）。
const socketTag = '  <script src="/socket.io/socket.io.js"></script>\n';
if (!advHtml.includes(socketTag)) throw new Error('adventure/index.html 中未找到 socket.io script 行，构建中止');
advHtml = advHtml.replace(socketTag, '');
// 品牌/返回链接改到上一级展示页（项目 Pages 的站点根）。
advHtml = advHtml.replace(/href="\/"/g, 'href="../"');
// 注入静态标记，必须在 shell.js 之前。
const shellTag = '  <script type="module" src="shell.js"></script>';
if (!advHtml.includes(shellTag)) throw new Error('adventure/index.html 中未找到 shell.js script 行，构建中止');
advHtml = advHtml.replace(shellTag, '  <script>window.__ADVENTURE_STATIC__ = true;</script>\n' + shellTag);
fs.writeFileSync(advIndexPath, advHtml);

/* ---------- 3. 杂项 ---------- */
fs.writeFileSync(path.join(SITE, '.nojekyll'), '');
fs.writeFileSync(path.join(SITE, 'BUILD_INFO.txt'), `Built ${new Date().toISOString()}\nStatic pages site + local-only adventure (GitHub Pages).\n`);

/* ---------- 4. 校验 / 汇总 ---------- */
// 静态冒险副本里不应再有根绝对路径（除注释/说明外，全部相对）。
const checkFiles = [advIndexPath, path.join(SITE, 'index.html')];
for (const f of checkFiles) {
  const txt = fs.readFileSync(f, 'utf8');
  const abs = txt.match(/href="\/[^"]*"|src="\/[^"]*"/g) || [];
  if (abs.length) throw new Error(`${path.relative(ROOT, f)} 仍含根绝对路径：${abs.slice(0, 8).join(', ')}`);
}
let total = 0; let count = 0;
(function walk(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else { count += 1; total += fs.statSync(p).size; } } })(SITE);
console.log(`Built site/: ${count} files, ${(total / 1024 / 1024).toFixed(2)} MB`);
console.log('  index.html (showcase) + pages.css + assets + adventure/ (static local-only)');
