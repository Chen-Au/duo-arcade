// 双人电玩街 · 14 台机台全量开局冒烟（真实 App + 双浏览器）
// 用法：node scripts/e2e-all-games.mjs
// 只验证：14 张首页卡/封面/分区、每款游戏能建房→加入→选台→准备→开战→预卷→舞台渲染；不验证完整对局（各游戏专项 E2E 负责）。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import { startServer } from '../server/app.js';
import { GAMES } from '../public/js/game-meta.js';

const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'screenshots/season2-smoke';
const SKIP = new Set((process.env.E2E_SKIP || '').split(',').map((s) => s.trim()).filter(Boolean));
fs.mkdirSync(OUT, { recursive: true });
const silent = { log() {}, warn() {}, error: (...a) => console.error('[server]', ...a) };
const server = await startServer({ port: 0, host: '127.0.0.1', saveFile: null, logger: silent });
const BASE = `http://127.0.0.1:${server.port}`;
const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
const a = await ctxA.newPage();
const b = await ctxB.newPage();
const errors = [];
let current = 'init';
for (const [name, page] of [['A', a], ['B', b]]) {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[${current}] ${name} console: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[${current}] ${name} pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && r.request().method() !== 'HEAD') errors.push(`[${current}] ${name} HTTP ${r.status()} ${r.url()}`);
  });
}
const results = [];
function report(ok, detail = '') {
  results.push({ game: current, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${current}${detail ? `  — ${detail}` : ''}`);
}

async function homeReady(page) {
  const home = await page.locator('#screen-home').evaluate((el) => !el.hidden).catch(() => false);
  if (home) return;
  const lobby = await page.locator('#screen-lobby').evaluate((el) => !el.hidden).catch(() => false);
  if (lobby) {
    await page.click('#leave-btn').catch(() => {});
    await page.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 5000 }).catch(() => {});
  }
}

try {
  current = 'home';
  await a.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await a.waitForTimeout(1100);
  const cardCount = await a.locator('.game-card').count();
  const longCount = await a.locator('#zone-long .game-card').count();
  const shortCount = await a.locator('#zone-short .game-card').count();
  const expectedLong = GAMES.filter((g) => g.zone === 'long').length;
  const expectedShort = GAMES.filter((g) => g.zone === 'short').length;
  report(cardCount === GAMES.length && longCount === expectedLong && shortCount === expectedShort, `${cardCount} cards / ${longCount} long / ${shortCount} short`);
  const brokenCovers = await a.evaluate(() =>
    Array.from(document.querySelectorAll('.game-card__poster img')).filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.getAttribute('src'))
  );
  report(brokenCovers.length === 0, brokenCovers.length ? `broken covers: ${brokenCovers.join(', ')}` : 'all covers loaded');
  await a.screenshot({ path: `${OUT}/00-home.png`, fullPage: false });

  for (const game of GAMES) {
    current = game.id;
    if (SKIP.has(game.id)) {
      console.log(`SKIP  ${game.id}`);
      continue;
    }
    await homeReady(a);
    await homeReady(b);
    await a.fill('#player-name', '小霓');
    await a.click('[data-action="create-room"]');
    await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 7000 });
    const code = (await a.textContent('#room-code')).trim();
    await b.goto(`${BASE}/?room=${code}`, { waitUntil: 'domcontentloaded' });
    await b.waitForTimeout(300);
    await b.fill('#player-name', '阿电');
    await b.click('[data-action="join-room"]');
    await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 7000 });
    await a.waitForFunction(() => document.querySelector('#seat-1') && !document.querySelector('#seat-1').classList.contains('is-empty'), null, { timeout: 7000 });
    await a.click(`#lobby-games [data-action="select-game"][data-game-id="${game.id}"]`);
    await a.waitForTimeout(250);
    await a.waitForFunction(() => !document.querySelector('#ready-btn').disabled, null, { timeout: 5000 });
    await a.click('#ready-btn');
    await b.click('#ready-btn');
    await a.waitForFunction(() => !document.querySelector('#start-btn').disabled, null, { timeout: 5000 });
    await a.click('#start-btn');
    await a.waitForFunction(() => !document.querySelector('#screen-game').hidden, null, { timeout: 8000 });
    await a.waitForFunction(() => document.querySelector('#prelude').hidden, null, { timeout: 9000 });
    await a.waitForFunction(() => {
      const stage = document.querySelector('#stage');
      return stage && stage.children.length > 0;
    }, null, { timeout: 6000 });
    await a.waitForTimeout(900);
    const info = await a.locator('#stage').evaluate((el) => ({
      children: el.children.length,
      canvases: el.querySelectorAll('canvas').length,
      text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 70),
    })).catch(() => null);
    await a.screenshot({ path: `${OUT}/${game.no}-${game.id}.png` });
    report(Boolean(info && info.children > 0), info ? `${info.children} children / ${info.canvases} canvas / ${info.text || ''}` : 'no stage');
    // 离开：A 回首页，B 回大厅后再离开
    await a.click('#leave-game-btn').catch(() => {});
    await a.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 6000 }).catch(() => {});
    await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 7000 }).catch(() => {});
    await b.click('#leave-btn').catch(() => {});
    await b.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 6000 }).catch(() => {});
    await a.waitForTimeout(150);
  }
} catch (err) {
  errors.push(`[${current}] exception: ${err?.message || err}`);
  console.log('EXCEPTION', current, err?.message || err);
} finally {
  try {
    await browser.close();
  } catch {
    /* ignore */
  }
  await server.close();
}
const passed = results.filter((r) => r.ok).length;
fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify({ at: new Date().toISOString(), games: GAMES.length, passed, total: results.length, results, errors }, null, 2));
console.log(`\n=== SEASON 2 SMOKE: ${passed}/${results.length} checks passed, ${errors.length} errors ===`);
if (errors.length) console.log(errors.slice(0, 30).join('\n'));
if (passed !== results.length || errors.length) process.exitCode = 1;
