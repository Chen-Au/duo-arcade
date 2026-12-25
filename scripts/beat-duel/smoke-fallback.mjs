// 心跳节拍 · 音频失败兜底 E2E（beat-dev 自测；Season 2 已适配选曲流程）
// 场景 1：A 页的 song.wav 首次请求失败（双方不选曲 → 默认旧曲）→ 音乐起点 +0.9s 出现「音乐没加载出来」浮层；
//         放行后点「重试加载音乐」→ 从当前歌曲位置切入（audio 模式），后续按键仍得分。
// 场景 2：A 页 song.wav 一直失败 → 浮层点「静音继续」→ silent 模式（服务器时钟），仍可按键得分。
// 用法：node scripts/beat-duel/smoke-fallback.mjs（需先启动服务器；BASE 可覆盖）
// 时间线：startAt 后 5s 选曲 + 2s READY → 音乐 0 秒；选曲默认旧曲，旧曲音频失败走兜底。
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://localhost:3888';
const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SONG_GLOB = '**/audio/games/beat-duel/song.wav';

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const errors = [];
const log = (...a) => console.log(...a);

async function setupRoom(a, b, nameA, nameB) {
  await a.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await a.waitForTimeout(350);
  await a.fill('#player-name', nameA);
  await a.click('[data-action="create-room"]');
  await a.waitForFunction(() => !document.querySelector('#screen-lobby').hidden);
  const code = (await a.textContent('#room-code')).trim();
  await b.goto(`${BASE}/?room=${code}`, { waitUntil: 'domcontentloaded' });
  await b.waitForTimeout(300);
  await b.fill('#player-name', nameB);
  await b.click('[data-action="join-room"]');
  await b.waitForFunction(() => !document.querySelector('#screen-lobby').hidden);
  await a.waitForFunction(() => {
    const s = document.querySelector('#seat-1');
    return s && !s.classList.contains('is-empty');
  });
  await a.click('[data-action="select-game"][data-game-id="beat-duel"]');
  await a.waitForTimeout(200);
  await a.click('[data-action="ready"]');
  await b.click('[data-action="ready"]');
  await a.waitForTimeout(150);
  await a.click('[data-action="start"]');
  await a.waitForFunction(() => !document.querySelector('#screen-game').hidden, null, { timeout: 6000 });
  return code;
}

async function installAuto(page, delaySec = 0) {
  await page.evaluate((delaySec) => {
    window.__auto = { stop: false, notes: null, idx: 0 };
    const keyFor = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
    const loop = () => {
      if (window.__auto.stop) return;
      const dbg = window.__beatDuel;
      if (dbg) {
        const t = dbg.songTime();
        const chart = dbg.chart();
        if (chart && t > 0 && dbg.phase() !== 'over') {
          if (!window.__auto.notes) window.__auto.notes = chart.notes.slice().sort((x, y) => x.t - y.t || x.lane - y.lane);
          const notes = window.__auto.notes;
          while (window.__auto.idx < notes.length && notes[window.__auto.idx].t + delaySec <= t + 0.004) {
            const n = notes[window.__auto.idx++];
            if (n.t + 0.25 < t) continue; // 已经过去的音符（失败等待期间已被判 MISS）不再补按
            const code = keyFor[n.lane];
            window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
            setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true })), 40);
          }
        }
      }
      setTimeout(loop, 4);
    };
    loop();
  }, delaySec);
}

async function makePages(tag) {
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  for (const [name, page] of [[`${tag}-A`, a], [`${tag}-B`, b]]) {
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`${name}: ${m.text()}`);
    });
    page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`));
  }
  return { ctxA, ctxB, a, b };
}

// ---------------------------------------------------------------------------
// 场景 1：失败 → 重试 → 从当前位置切入
// ---------------------------------------------------------------------------
{
  log('\n=== 场景 1：song.wav 失败 → 重试加载（晚切歌）===');
  const { ctxA, ctxB, a, b } = await makePages('retry');
  let failSong = true;
  await a.route(SONG_GLOB, (route) => (failSong ? route.abort() : route.continue()));
  const code = await setupRoom(a, b, '阿桃', '汽水');
  log('room:', code);
  await b.waitForFunction(() => window.__beatDuel && window.__beatDuel.audioScheduled(), null, { timeout: 11000 }).catch(() => {});
  await installAuto(b, 0);

  // 音乐起点 = startAt + 7s；+0.9s 才弹浮层（setupRoom 返回时约在 startAt 前 3.2s）
  await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.overlay() === 'audioError', null, { timeout: 16000 });
  const overlayInfo = await a.evaluate(() => {
    const ov = document.querySelector('.bd-overlay');
    return {
      kind: ov.dataset.kind,
      title: ov.querySelector('[data-overlay-title]').textContent,
      text: ov.querySelector('[data-overlay-text]').textContent,
      buttons: Array.from(ov.querySelectorAll('[data-act]')).filter((btn) => !btn.hidden).map((btn) => btn.dataset.act),
      songTime: +window.__beatDuel.songTime().toFixed(2),
      audioScheduled: window.__beatDuel.audioScheduled(),
      silent: window.__beatDuel.silent(),
    };
  });
  log('overlay:', JSON.stringify(overlayInfo));

  // 放行并点重试
  failSong = false;
  await a.click('[data-act="retry"]');
  await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.audioScheduled() && window.__beatDuel.overlay() === 'none', null, { timeout: 6000 });
  await a.waitForTimeout(250);
  const afterRetry = await a.evaluate(() => ({
    mode: window.__beatDuel.audioMode(),
    overlay: window.__beatDuel.overlay(),
    songTime: +window.__beatDuel.songTime().toFixed(2),
    serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
    silent: window.__beatDuel.silent(),
    err: null,
  }));
  log('after retry:', JSON.stringify(afterRetry));
  await a.screenshot({ path: 'screenshots/games/beat-duel-retry-late.png' });
  await installAuto(a, 0);
  await a.waitForTimeout(7000);
  const s1 = await a.evaluate(() => ({
    own: window.__beatDuel.own(),
    opp: window.__beatDuel.opp(),
    songTime: +window.__beatDuel.songTime().toFixed(2),
    serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
    mode: window.__beatDuel.audioMode(),
  }));
  const s1b = await b.evaluate(() => ({ own: window.__beatDuel.own(), opp: window.__beatDuel.opp() }));
  log('A after 7s:', JSON.stringify(s1));
  log('B after 7s:', JSON.stringify(s1b));
  const ok1 = afterRetry.mode === 'audio' && !afterRetry.silent && s1.own.score > 0 && s1b.opp.score > 0;
  log('PASS(retry→late audio):', ok1);
  await ctxA.close();
  await ctxB.close();
}

// ---------------------------------------------------------------------------
// 场景 2：失败 → 静音继续（服务器时钟）
// ---------------------------------------------------------------------------
{
  log('\n=== 场景 2：song.wav 一直失败 → 静音继续 ===');
  const { ctxA, ctxB, a, b } = await makePages('silent');
  await a.route(SONG_GLOB, (route) => route.abort());
  const code = await setupRoom(a, b, '阿桃', '汽水');
  log('room:', code);
  await b.waitForFunction(() => window.__beatDuel && window.__beatDuel.audioScheduled(), null, { timeout: 11000 }).catch(() => {});
  await installAuto(b, 0);

  // 音乐起点 = startAt + 7s；+0.9s 才弹浮层（setupRoom 返回时约在 startAt 前 3.2s）
  await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.overlay() === 'audioError', null, { timeout: 16000 });
  await a.screenshot({ path: 'screenshots/games/beat-duel-audio-error.png' });
  await a.click('[data-act="silent"]');
  await a.waitForFunction(() => window.__beatDuel && window.__beatDuel.silent() && window.__beatDuel.overlay() === 'none', null, { timeout: 4000 });
  await a.waitForTimeout(200);
  const afterSilent = await a.evaluate(() => ({
    mode: window.__beatDuel.audioMode(),
    silent: window.__beatDuel.silent(),
    songTime: +window.__beatDuel.songTime().toFixed(2),
    serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
  }));
  log('after silent:', JSON.stringify(afterSilent));
  await installAuto(a, 0);
  await a.waitForTimeout(7000);
  const s2 = await a.evaluate(() => ({
    own: window.__beatDuel.own(),
    opp: window.__beatDuel.opp(),
    songTime: +window.__beatDuel.songTime().toFixed(2),
    serverElapsed: +window.__beatDuel.serverElapsed().toFixed(2),
    mode: window.__beatDuel.audioMode(),
    overlay: window.__beatDuel.overlay(),
  }));
  const s2b = await b.evaluate(() => ({ own: window.__beatDuel.own(), opp: window.__beatDuel.opp() }));
  log('A after 7s:', JSON.stringify(s2));
  log('B after 7s:', JSON.stringify(s2b));
  await a.screenshot({ path: 'screenshots/games/beat-duel-silent-mode.png' });
  const ok2 = afterSilent.mode === 'silent' && afterSilent.silent && s2.own.score > 0 && s2b.opp.score > 0 && s2.overlay === 'none';
  log('PASS(silent mode):', ok2);
  await ctxA.close();
  await ctxB.close();
}

log('\nconsole/page errors:', errors.length ? '\n' + errors.slice(0, 12).join('\n---\n') : '(none)');
await browser.close();
