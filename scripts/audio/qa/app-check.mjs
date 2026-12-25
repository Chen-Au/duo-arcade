// 真实 App 集成冒烟：首页解锁 → hub 音乐 → 静音按钮 → 刷新后偏好 → 解除静音恢复音乐。
// 用法：node scripts/audio/qa/app-check.mjs [url]   （默认 http://127.0.0.1:3888/，不要创建房间）
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = path.dirname(fileURLToPath(import.meta.url));
const URL_ = process.argv[2] || process.env.APP_URL || 'http://127.0.0.1:3888/';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
let fails = 0;
const report = { url: URL_, at: new Date().toISOString(), checks: [], consoleErrors: [], pageErrors: [], consoleAudio: [] };
const check = (name, pass, detail) => {
  report.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail });
  if (pass) console.log('  ok  ', name);
  else { fails++; console.log('  FAIL', name, JSON.stringify(detail ?? null).slice(0, 400)); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--autoplay-policy=document-user-activation-required', '--mute-audio'] });
const context = await browser.newContext();
const page = await context.newPage();
page.on('console', (m) => {
  if (m.type() === 'error') report.consoleErrors.push(m.text());
  if (m.text().includes('[audio]')) report.consoleAudio.push(m.text());
});
page.on('pageerror', (e) => report.pageErrors.push(String(e)));
const state = () => page.evaluate(async () => {
  const { audio } = await import('/js/audio.js');
  return {
    ctxState: audio.ctx ? audio.ctx.state : null,
    muted: audio.isMuted(),
    currentTrack: audio.currentTrack,
    debug: audio._debug(),
    muteBtn: document.getElementById('mute-toggle') && { pressed: document.getElementById('mute-toggle').getAttribute('aria-pressed'), cls: document.getElementById('mute-toggle').className },
    ls: localStorage.getItem('duo-arcade:muted'),
  };
});

try {
  await page.goto(URL_, { waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('hero-title'), null, { timeout: 10000 });
  await sleep(600);
  let s = await state();
  report.initial = s;
  check('home: audio locked before gesture', s.ctxState === null && s.debug.channels === 0, { ctxState: s.ctxState, channels: s.debug.channels });
  // click title (any pointerdown triggers App unlockAudio + our auto unlock)
  await page.click('#hero-title');
  await page.waitForFunction(async () => { const { audio } = await import('/js/audio.js'); return audio.ctx && audio.ctx.state === 'running'; }, null, { timeout: 6000 }).catch(() => {});
  await sleep(1600);
  s = await state();
  report.afterGesture = s;
  check('home: ctx running after first click', s.ctxState === 'running', s.ctxState);
  check('home: hub music playing', s.debug.current === 'hub' && s.debug.wantedTrack === 'hub', { current: s.debug.current, wanted: s.debug.wantedTrack });
  check('home: exactly one music channel', s.debug.channels === 1, s.debug.channelInfo);
  check('home: hub buffer decoded', s.debug.buffers.some((b) => b.track === 'hub' && Math.abs(b.duration - 20) < 0.02), s.debug.buffers);
  // App mute button
  await page.click('#mute-toggle');
  await sleep(600);
  s = await state();
  report.afterMute = s;
  check('mute button: audio.isMuted() true', s.muted === true, s.muted);
  check('mute button: persisted to localStorage', s.ls === '1', s.ls);
  check('mute button: App UI reflects muted', s.muteBtn && s.muteBtn.pressed === 'true' && s.muteBtn.cls.includes('is-muted'), s.muteBtn);
  check('mute button: music channels stopped', s.debug.channels === 0, s.debug.channels);
  check('mute button: master gain ~0', s.debug.masterGain < 0.01, s.debug.masterGain);
  // toggle back
  await page.click('#mute-toggle');
  await sleep(1400);
  s = await state();
  report.afterUnmute = s;
  check('unmute button: audio unmuted & persisted', s.muted === false && s.ls === '0', { muted: s.muted, ls: s.ls });
  check('unmute button: hub resumes automatically', s.debug.current === 'hub' && s.debug.channels === 1, { current: s.debug.current, channels: s.debug.channels });
  check('unmute button: App UI cleared', s.muteBtn && s.muteBtn.pressed === 'false' && !s.muteBtn.cls.includes('is-muted'), s.muteBtn);
  // reload while muted, verify UI reads persisted state and music stays silent until unmuted
  await page.click('#mute-toggle');
  await sleep(500);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('mute-toggle'), null, { timeout: 10000 });
  await sleep(700);
  s = await state();
  report.afterReloadMuted = s;
  check('reload: muted preference restored from localStorage', s.muted === true && s.ls === '1', { muted: s.muted, ls: s.ls });
  check('reload: mute button shows muted', s.muteBtn && s.muteBtn.pressed === 'true', s.muteBtn);
  await page.click('#hero-title');
  await sleep(1200);
  s = await state();
  report.afterReloadGesture = s;
  check('reload muted: ctx still unlocks on gesture', s.ctxState === 'running', s.ctxState);
  check('reload muted: no music channels while muted', s.debug.channels === 0, s.debug.channels);
  await page.click('#mute-toggle');
  await sleep(1500);
  s = await state();
  report.afterReloadUnmute = s;
  check('reload: unmute -> hub starts', s.debug.current === 'hub', { current: s.debug.current, wanted: s.debug.wantedTrack, channels: s.debug.channels });
  check('no page errors', report.pageErrors.length === 0, report.pageErrors);
  const audioErrors = report.consoleErrors.filter((t) => /audio|wav|mp3|music/i.test(t));
  check('no audio-related console errors', audioErrors.length === 0, audioErrors);
  report.otherConsoleErrors = report.consoleErrors.filter((t) => !/audio|wav|mp3|music/i.test(t));
  if (report.otherConsoleErrors.length) console.log('  (non-audio console errors present at time of test):', report.otherConsoleErrors.slice(0, 5));
  check('no [audio] warnings', report.consoleAudio.length === 0, report.consoleAudio);
} catch (err) {
  fails++;
  report.fatal = String(err && err.stack ? err.stack : err);
  console.error('FATAL', err);
} finally {
  report.failures = fails;
  fs.writeFileSync(path.join(OUT_DIR, 'app-check-report.json'), JSON.stringify(report, null, 2));
  await browser.close().catch(() => {});
  console.log(`\n=== APP CHECK ${fails === 0 ? 'PASS' : 'FAIL'} (${fails} failed) -> scripts/audio/qa/app-check-report.json ===`);
  process.exit(fails === 0 ? 0 : 1);
}
