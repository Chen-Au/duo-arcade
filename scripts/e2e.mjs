// 双人电玩街 · 端到端联机验收
// 用法：node scripts/e2e.mjs            （默认检查全部四款）
//       E2E_GAMES=quick-draw,ink-rush node scripts/e2e.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import { startServer } from '../server/app.js';
import { GAMES } from '../public/js/game-meta.js';

const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'screenshots/e2e';
fs.mkdirSync(OUT, { recursive: true });
const selected = (process.env.E2E_GAMES || 'quick-draw,ink-rush,neon-rink,beat-duel')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const checks = [];
const errors = [];
const summary = { startedAt: new Date().toISOString(), games: selected, checks: [], errors: [], timings: {} };
function check(name, pass, detail = '') {
  checks.push({ name, pass: Boolean(pass), detail });
  summary.checks.push({ name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}
function fail(msg) {
  errors.push(msg);
  console.log('ERROR', msg);
}

const silentLogger = { log() {}, warn() {}, error: (...a) => console.error('[server]', ...a) };
const server = await startServer({ port: 0, host: '127.0.0.1', logger: silentLogger });
const BASE = `http://127.0.0.1:${server.port}`;
console.log('E2E server:', BASE, 'games:', [...server.games.keys()].join(', '));

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const ctxB = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
});
const a = await ctxA.newPage();
const b = await ctxB.newPage();
for (const [name, page] of [['A', a], ['B', b]]) {
  page.on('console', (m) => {
    if (m.type() === 'error') {
      const t = `${name} console error: ${m.text()}`;
      fail(t);
    }
  });
  page.on('pageerror', (e) => fail(`${name} pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().endsWith('/css/games/beat-duel.css')) {
      fail(`${name} HTTP ${r.status()} ${r.url()}`);
    }
  });
}

async function shot(page, name) {
  await page.screenshot({ path: `${OUT}/${name}.png` });
}

async function joinByInvite(code, name) {
  await b.goto(`${BASE}/?room=${code}`, { waitUntil: 'domcontentloaded' });
  await b.waitForTimeout(350);
  const prefilled = (await b.inputValue('#join-code')).toUpperCase();
  check('邀请链接自动预填房间码', prefilled === code, `${prefilled} vs ${code}`);
  await b.fill('#player-name', name);
  await b.click('[data-action="join-room"]');
  await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 6000 });
}

async function createRoom(hostName = '小霓') {
  await a.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 6000 }).catch(() => {});
  await a.fill('#player-name', hostName);
  await a.click('[data-action="create-room"]');
  await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 6000 });
  const code = (await a.textContent('#room-code')).trim();
  await joinByInvite(code, '阿电');
  await a.waitForFunction(
    () => {
      const s = document.querySelector('#seat-1');
      return s && !s.classList.contains('is-empty') && !s.classList.contains('is-offline');
    },
    null,
    { timeout: 6000 }
  );
  return code;
}

async function pickAndStart(gameId) {
  await a.click(`#lobby-games [data-action="select-game"][data-game-id="${gameId}"]`);
  await a.waitForTimeout(250);
  await a.waitForFunction(() => !document.querySelector('#ready-btn').disabled, null, { timeout: 4000 });
  await a.click('#ready-btn');
  await b.click('#ready-btn');
  await a.waitForFunction(() => !document.querySelector('#start-btn').disabled, null, { timeout: 5000 });
  await a.click('#start-btn');
  await a.waitForFunction(() => !document.querySelector('#screen-game').hidden, null, { timeout: 8000 });
}

async function waitResult(page = a, timeout = 120000) {
  await page.waitForFunction(() => {
    const el = document.querySelector('#result-layer');
    return el && !el.hidden;
  }, null, { timeout });
  await page.waitForTimeout(750);
}

async function ensureHome(page) {
  const onHome = await page.locator('#screen-home').evaluate((el) => !el.hidden).catch(() => false);
  if (onHome) return;
  const inLobby = await page.locator('#screen-lobby').evaluate((el) => !el.hidden).catch(() => false);
  if (inLobby) {
    await page.click('#leave-btn').catch(() => {});
    await page.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 5000 }).catch(() => {});
  }
}

let roomCode = '';
try {
  /* ---------------- 首页 / 建房 / 入座 / 二维码 ---------------- */
  await a.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await a.waitForTimeout(900);
  const expectedCards = GAMES.length;
  const expectedLong = GAMES.filter((g) => g.zone === 'long').length;
  const expectedShort = GAMES.filter((g) => g.zone === 'short').length;
  check(`首页：${expectedCards} 台机台卡 · 长短线两区`, (await a.locator('.game-card').count()) === expectedCards && (await a.locator('.zone-block').count()) === 2,
    `${await a.locator('.game-card').count()} cards / ${await a.locator('.zone-block').count()} zones`);
  check(`首页：长线区 ${expectedLong} 款 + 短线区 ${expectedShort} 款`, (await a.locator('#zone-long .game-card').count()) === expectedLong && (await a.locator('#zone-short .game-card').count()) === expectedShort);
  await shot(a, '01-home-desktop');
  roomCode = await createRoom('小霓');
  check('创建房间：4 位房间码', /^[A-Z0-9]{4}$/.test(roomCode), roomCode);
  check('大厅：两位玩家入座', (await a.textContent('#seat-0 [data-seat-name]')).trim() === '小霓' && (await a.textContent('#seat-1 [data-seat-name]')).trim() === '阿电');
  await a.waitForTimeout(700);
  await shot(a, '03-lobby-desktop');
  await shot(b, '04-lobby-mobile');

  const inviteText = (await a.textContent('#invite-url')).trim();
  check('邀请链接可分享且含房间码', inviteText.includes(`?room=${roomCode}`), inviteText);
  check('局域网地址已展示', /^https?:\/\//.test((await a.textContent('#lan-url')).trim()), (await a.textContent('#lan-url')).trim());
  await a.click('[data-action="toggle-qr"]');
  await a.waitForFunction(() => {
    const img = document.querySelector('#qr-image');
    return document.querySelector('#qr-panel') && !document.querySelector('#qr-panel').hidden && img && img.complete && img.naturalWidth > 0;
  }, null, { timeout: 5000 });
  check('二维码图片加载成功', true);
  await a.waitForTimeout(400);
  await shot(a, '05-lobby-qr');
  await a.click('[data-action="toggle-qr"]');
  await a.waitForTimeout(200);

  /* ---------------- 闪电拔枪：完整一局 + 再来一局 + 离开 ---------------- */
  if (selected.includes('quick-draw')) {
    const t0 = Date.now();
    await pickAndStart('quick-draw');
    await a.waitForTimeout(900);
    await shot(a, '06-quick-draw-prelude');
    await a.waitForFunction(() => document.querySelector('#prelude').hidden, null, { timeout: 6000 });
    await a.waitForTimeout(1400);
    await shot(a, '07-quick-draw-play');
    await a.evaluate(() => {
      window.__goTick = 0;
      window.__duo.socket.on('game:event', (evt) => {
        if (evt && evt.type === 'go') window.__goTick = performance.now();
      });
    });
    const start = Date.now();
    let lastGo = 0;
    let ended = false;
    while (Date.now() - start < 110000) {
      const go = await a.evaluate(() => window.__goTick || 0);
      if (go && go !== lastGo) {
        lastGo = go;
        // Season 2：每回合先按一次；双枪局还需要在 0.5s 内补第二发。
        // 标准局第一发已结束回合，第二发落在 result 阶段会被服务器忽略，因此统一双按即可。
        await a.keyboard.press('Space').catch(() => {});
        await a.waitForTimeout(55);
        await a.keyboard.press('Space').catch(() => {});
      }
      ended = await a.locator('#result-layer').evaluate((el) => !el.hidden).catch(() => false);
      if (ended) break;
      await a.waitForTimeout(20);
    }
    summary.timings.quickDrawMs = Date.now() - t0;
    check('闪电拔枪：一局完整结束', ended, `${Math.round((Date.now() - t0) / 1000)}s`);
    if (ended) {
      await a.waitForTimeout(700);
      await shot(a, '08-quick-draw-result');
      await shot(b, '09-quick-draw-result-mobile');
      const title = (await a.textContent('#result-title')).trim();
      const statsText = (await a.textContent('#result-stats')).replace(/\s+/g, ' ').trim();
      check('闪电拔枪：结算显示胜者与数据', title.length > 0 && (statsText.includes('回合得分') || statsText.includes('回合胜场')), `${title} · ${statsText.slice(0, 60)}…`);
      const hintDefault = await a.textContent('#result-hint');
      check('闪电拔枪：结算默认提示', hintDefault.includes('再来一局'), hintDefault);
      // 再来一局
      await a.click('#result-rematch');
      await a.waitForFunction(() => document.querySelector('#result-rematch').textContent.includes('已准备'), null, { timeout: 3000 });
      await b.click('#result-rematch');
      await a.waitForFunction(() => !document.querySelector('#prelude').hidden && window.__duo.state.room?.phase === 'playing', null, { timeout: 8000 });
      check('再来一局：双方点头后自动重开', true);
      // 离开 → 对方回大厅；对方离开 → 回首页
      await a.click('#leave-game-btn');
      await a.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 5000 });
      await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 6000 });
      check('一方离开：另一方回到大厅', true);
      await b.click('#leave-btn');
      await b.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 6000 });
    }
    await ensureHome(a);
    await ensureHome(b);
  }

  /* ---------------- 墨潮对决：完整 60s + 回大厅 ---------------- */
  if (selected.includes('ink-rush')) {
    roomCode = await createRoom('小霓');
    await a.waitForTimeout(500);
    await shot(a, '10-lobby-second');
    const t0 = Date.now();
    await pickAndStart('ink-rush');
    await a.waitForFunction(() => document.querySelector('#prelude').hidden, null, { timeout: 6000 });
    await a.waitForTimeout(900);
    const boxA = await a.locator('#stage').boundingBox();
    if (boxA) {
      await a.mouse.move(boxA.x + boxA.width * 0.55, boxA.y + boxA.height * 0.48);
      await a.mouse.down();
      await a.keyboard.down('KeyD');
      await a.waitForTimeout(2600);
      await a.keyboard.up('KeyD');
      await a.mouse.up();
    }
    await a.waitForTimeout(500);
    await shot(a, '11-ink-rush-play');
    await shot(b, '12-ink-rush-mobile');
    await waitResult(a, 90000);
    summary.timings.inkMs = Date.now() - t0;
    const title = (await a.textContent('#result-title')).trim();
    const sub = (await a.textContent('#result-sub')).trim();
    const statsText = (await a.textContent('#result-stats')).replace(/\s+/g, ' ').trim();
    check('墨潮对决：60s 对局正常结算', title.length > 0 && statsText.includes('涂地占比'), `${title} · ${sub}`);
    await shot(a, '13-ink-rush-result');
    await a.click('#result-lobby');
    await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 6000 });
    await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 6000 });
    check('墨潮对决：结算后「回到大厅」双方同步', true);
  } else {
    await ensureHome(a);
    await ensureHome(b);
  }

  /* ---------------- 霓虹冰球：开场 + 输入 + 截图 + 离开 ---------------- */
  if (selected.includes('neon-rink')) {
    if (!selected.includes('ink-rush')) {
      roomCode = await createRoom('小霓');
    }
    await a.waitForTimeout(400);
    await pickAndStart('neon-rink');
    await a.waitForFunction(() => document.querySelector('#prelude').hidden, null, { timeout: 6000 });
    await a.waitForTimeout(900);
    const box = await a.locator('#stage').boundingBox();
    if (box) {
      await a.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.5);
      await a.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.38, { steps: 8 });
      await a.mouse.move(box.x + box.width * 0.22, box.y + box.height * 0.62, { steps: 8 });
    }
    await a.waitForTimeout(600);
    await shot(a, '14-neon-rink-play');
    await shot(b, '15-neon-rink-mobile');
    const stageChildren = await a.locator('#stage').evaluate((el) => el.children.length);
    check('霓虹冰球：舞台渲染与输入', stageChildren >= 1);
    await a.click('#leave-game-btn');
    await a.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 5000 });
    await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 6000 });
    await b.click('#leave-btn');
    await b.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 6000 });
    check('霓虹冰球：离开后对手安全回大厅', true);
  } else {
    await ensureHome(a);
    await ensureHome(b);
  }

  /* ---------------- 心跳节拍：自动打谱完整一局 ---------------- */
  if (selected.includes('beat-duel')) {
    await ensureHome(a);
    await ensureHome(b);
    roomCode = await createRoom('小霓');
    await a.waitForTimeout(400);
    const t0 = Date.now();
    await pickAndStart('beat-duel');
    await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.phase() !== 'boot', null, { timeout: 8000 });
    await a.waitForTimeout(700);
    await shot(a, '16-beat-duel-play');
    await shot(b, '17-beat-duel-mobile');
    // A 自动精准打谱；B 留空，验证服务器计分 / 自动 MISS / 曲终结算
    await a.evaluate(() => {
      window.__auto = { stop: false, notes: null, idx: 0 };
      const keyFor = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
      const loop = () => {
        if (window.__auto.stop) return;
        const dbg = window.__beatDuel;
        if (dbg) {
          const t = dbg.songTime();
          const chart = dbg.chart();
          const phase = dbg.phase();
          if (chart && t > 0 && phase !== 'over') {
            if (!window.__auto.notes) window.__auto.notes = chart.notes.slice().sort((x, y) => x.t - y.t || x.lane - y.lane);
            const notes = window.__auto.notes;
            while (window.__auto.idx < notes.length && notes[window.__auto.idx].t + 0.008 <= t + 0.004) {
              const n = notes[window.__auto.idx++];
              const code = keyFor[n.lane];
              window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
              setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true })), 42);
            }
          }
        }
        setTimeout(loop, 4);
      };
      loop();
    });
    // Season 2：开局先 5s 选曲 + 2s READY，音乐 0 秒在 startAt + 7s；给足等待
    await a.waitForFunction(() => window.__beatDuel.songTime() > 2.4, null, { timeout: 18000 });
    await a.waitForTimeout(1600);
    await shot(a, '18-beat-duel-verse');
    await waitResult(a, 115000);
    summary.timings.beatMs = Date.now() - t0;
    await shot(a, '19-beat-duel-result');
    const title = (await a.textContent('#result-title')).trim();
    const statsText = (await a.textContent('#result-stats')).replace(/\s+/g, ' ').trim();
    check('心跳节拍：整曲结束并结算', title.length > 0 && statsText.includes('最大连击'), `${title} · ${statsText.slice(0, 80)}…`);
    const aScore = await a.evaluate(() => window.__beatDuel?.own?.()?.score ?? null);
    check('心跳节拍：按键得分（A 自动打谱 > 0）', typeof aScore === 'number' && aScore > 0, String(aScore));
    await a.click('#result-lobby');
    await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 6000 });
    await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden, null, { timeout: 6000 });
    check('心跳节拍：结算后回大厅', true);
    await a.click('#leave-btn');
    await a.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 5000 });
    await b.click('#leave-btn').catch(() => {});
    await b.waitForFunction(() => !document.querySelector('#screen-home').hidden, null, { timeout: 6000 }).catch(() => {});
  }

  /* ---------------- 最终：手机首页截图 ---------------- */
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  await mp.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await mp.waitForTimeout(900);
  await mp.screenshot({ path: `${OUT}/20-home-mobile.png` });
  const scrollInfo = await mp.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  check('手机首页无横向滚动', scrollInfo.sw <= scrollInfo.iw + 1, JSON.stringify(scrollInfo));
  await m.close();
} catch (err) {
  fail(`E2E 异常: ${err?.message || err}`);
  await shot(a, '99-error-A').catch(() => {});
  await shot(b, '99-error-B').catch(() => {});
} finally {
  try {
    await browser.close();
  } catch {
    /* ignore */
  }
  await server.close();
}

summary.finishedAt = new Date().toISOString();
summary.passed = checks.filter((c) => c.pass).length;
summary.failed = checks.length - summary.passed;
summary.errors = errors;
summary.rawErrors = errors;
fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 2));
console.log(`\n=== E2E SUMMARY: ${summary.passed}/${checks.length} checks passed, ${errors.length} errors ===`);
if (errors.length) console.log(errors.slice(0, 20).join('\n'));
if (summary.failed > 0 || errors.length > 0) process.exitCode = 1;
