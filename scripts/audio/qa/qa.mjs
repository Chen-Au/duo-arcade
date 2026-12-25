// audio.js 浏览器 QA（Playwright + 系统 Edge）
// 用法：
//   1) node scripts/audio/qa/server.mjs 3901   （或 QA_BASE 指定已有地址）
//   2) node scripts/audio/qa/qa.mjs
// 前置：QA 页面把 /js/audio.js 实际加载进真实 AudioContext；离线渲染全部 43 个预设做峰值/削波/时长统计。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(OUT_DIR, '..', '..', '..');
const BASE = process.env.QA_BASE || 'http://127.0.0.1:3901';
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

const EXPECTED_PRESETS = [
  'ui-click', 'ui-hover', 'ui-open', 'ui-close', 'ui-error', 'ui-copy', 'ui-ready', 'ui-unready', 'ui-join', 'ui-countdown',
  'ui-go', 'ui-victory', 'ui-defeat', 'ui-tick',
  'hit', 'bounce', 'goal', 'powerup', 'spawn', 'shoot', 'splat', 'dash', 'explode', 'whoosh', 'combo', 'fail', 'tick',
  'heartbeat', 'alarm', 'perfect', 'great', 'good', 'miss', 'gunshot', 'ricochet', 'feint',
  // Season 2
  'chop', 'sizzle', 'serve', 'coin', 'build', 'upgrade', 'portal',
];
const EXPECTED_DUR = { hub: 20.0, rink: 15.0, ink: 17.28, duel: 19.2, kitchen: 20.0, tower: 16.0, gambit: 21.6 };

const report = {
  at: new Date().toISOString(),
  base: BASE,
  checks: [],
  consoleErrors: [],
  consoleWarnings: [],
  pageErrors: [],
  sfx: [],
  edge: [],
  music: {},
  voices: {},
};
let failures = 0;
function check(name, cond, detail) {
  const pass = !!cond;
  report.checks.push({ name, pass, detail: detail === undefined ? null : detail });
  if (pass) console.log('  ok  ', name);
  else {
    failures++;
    console.log('  FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 500));
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--autoplay-policy=document-user-activation-required', '--mute-audio'],
});
const context = await browser.newContext();
const page = await context.newPage();

const consoleAll = [];
page.on('console', (msg) => {
  const entry = { type: msg.type(), text: msg.text() };
  consoleAll.push(entry);
  if (msg.type() === 'error') report.consoleErrors.push(entry.text);
  if (msg.type() === 'warning') report.consoleWarnings.push(entry.text);
});
page.on('pageerror', (err) => {
  report.pageErrors.push(String(err && err.stack ? err.stack : err));
});

const dbg = () => page.evaluate(() => window.__audio._debug());
const waitCurrent = async (track, timeout = 6000) => {
  try {
    await page.waitForFunction((t) => window.__audio._debug().current === t, track, { timeout });
    return true;
  } catch (_) {
    return false;
  }
};
const waitChannels = async (n, timeout = 5000) => {
  try {
    await page.waitForFunction((k) => window.__audio._debug().channels === k, n, { timeout });
    return true;
  } catch (_) {
    return false;
  }
};

try {
  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__audio && window.qa, null, { timeout: 8000 });

  // -------- 1. 初始状态 / 契约形状 --------
  console.log('\n[1] initial state & contract surface');
  const init = await page.evaluate(() => {
    const a = window.__audio;
    const names = ['unlock', 'sfx', 'startMusic', 'stopMusic', 'isMuted', 'setMuted', 'toggleMuted', 'say'];
    const types = {};
    for (const n of names) types[n] = typeof a[n];
    return {
      ctx: a.ctx === null ? null : a.ctx.state,
      ready: a.ready,
      muted: a.isMuted(),
      ls: localStorage.getItem('duo-arcade:muted'),
      presets: a.presets,
      types,
      hasCtxGetter: 'ctx' in a,
      defaultSame: window.__audio === window.__audio,
      masterIn: a.masterIn,
      startupSfx: a.sfx('hit', { gain: 0.5 }),
      startupTrack: a.currentTrack,
    };
  });
  report.initial = init;
  check('ctx is null before gesture', init.ctx === null, init.ctx);
  check('module API methods present', Object.values(init.types).every((t) => t === 'function'), init.types);
  check('43 presets, all contract names (36 S1 + 7 S2)', init.presets.length === 43 && EXPECTED_PRESETS.every((n) => init.presets.includes(n)), init.presets);
  check('muted defaults to false (fresh profile)', init.muted === false, init.muted);
  check('sfx before unlock safely no-ops', init.startupSfx === false, init.startupSfx);
  check('masterIn null before unlock', init.masterIn === null, init.masterIn);

  // startMusic before unlock should be remembered, then started by first gesture
  await page.evaluate(() => window.__audio.startMusic('hub'));
  check('startMusic before unlock stores wanted track', (await dbg()).wantedTrack === 'hub' && (await dbg()).ctxState === null, await dbg());

  // -------- 2. 自动解锁（真实用户手势）--------
  console.log('\n[2] auto unlock on trusted gesture');
  await page.click('h1');
  await page.waitForFunction(() => window.__audio.ctx && window.__audio.ctx.state === 'running', null, { timeout: 5000 }).catch(() => {});
  let d = await dbg();
  check('ctx running after first gesture', d.ctxState === 'running' && d.unlocked, { ctxState: d.ctxState, unlocked: d.unlocked });
  check('pending hub music starts after unlock', await waitCurrent('hub', 6000), (await dbg()).current);
  await sleep(300);
  d = await dbg();
  check('hub buffer decoded (20.0s, stereo)', d.buffers.some((b) => b.track === 'hub' && Math.abs(b.duration - 20) < 0.02 && b.channels === 2), d.buffers);
  check('masterIn exposed as AudioNode', await page.evaluate(() => window.__audio.masterIn instanceof AudioNode));

  // -------- 3. 离线渲染全部 SFX：响度 / 峰值 / 削波 / 时长 --------
  console.log('\n[3] offline render all SFX');
  const sfx = await page.evaluate(async () => await window.qa.renderAll({}));
  report.sfx = sfx;
  for (const s of sfx) {
    if (s.error) {
      check(`sfx ${s.name} renders`, false, s.error);
      continue;
    }
    const ok = s.peak > 0.02 && s.peak < 0.999 && s.clipped === 0 && s.nan === 0 && s.startMs !== null && s.startMs < 150 && s.endMs > 30;
    if (!ok) check(`sfx ${s.name} render sanity`, false, s);
  }
  check('all 43 SFX rendered without errors', sfx.length === 43 && sfx.every((s) => !s.error), sfx.filter((s) => s.error).map((s) => s.name));
  check('all 43 SFX finite, non-silent, non-clipping', sfx.every((s) => !s.error && s.nan === 0 && s.clipped === 0 && s.peak > 0.02 && s.peak < 0.999));
  // 注意：离线渲染的 Chromium DynamicsCompressor 比实时上下文多衰减约 5-7 dB，所以离线峰值整体偏低，
  // 仅作“非静音/无削波”的保守检查；实际响度以 scripts/audio/qa/live-levels.mjs 的实时测量为准。
  check('offline peaks within -28..-0.8 dBFS (non-silent, no clipping)', sfx.every((s) => s.peakDb > -28 && s.peakDb < -0.8), sfx.filter((s) => s.peakDb <= -28 || s.peakDb >= -0.8).map((s) => [s.name, s.peakDb]));
  check('every preset has audible body (head RMS > -60 dBFS)', sfx.every((s) => s.headRmsDb > -60), sfx.filter((s) => s.headRmsDb <= -60).map((s) => [s.name, s.headRmsDb]));

  // edge: gain 2 / rate 0.5 / pan -1 and gain 0.2 / rate 2 / pan +1 / delay 0.3
  const edge = await page.evaluate(async () => await window.qa.renderEdgeCases());
  report.edge = edge;
  check('edge cases all render & stay under 0 dBFS', edge.every((s) => !s.error && s.peak < 0.999 && s.nan === 0), edge.filter((s) => s.error || s.peak >= 0.999).map((s) => [s.name, s.peak]));
  check('edge gain=2 does not clip', edge.filter((s) => s.opts && s.opts.gain === 2).every((s) => s.clipped === 0 && s.peak < 0.999), edge.filter((s) => s.opts && s.opts.gain === 2).map((s) => [s.name, s.peak]));

  // live fire all presets (also with opts)
  console.log('\n[4] live SFX playback + options');
  const live = await page.evaluate(async () => {
    const a = window.__audio;
    const out = { ok: 0, bad: [], unknown: a.sfx('definitely-not-a-preset'), zeroGain: a.sfx('hit', { gain: 0 }), opts: a.sfx('shoot', { gain: 0.5, rate: 1.25, pan: -0.6, delay: 0.05 }) };
    for (const name of a.presets) {
      const ok = a.sfx(name, { gain: 0.45 });
      if (ok) out.ok++;
      else out.bad.push(name);
      await new Promise((r) => setTimeout(r, 18));
    }
    return out;
  });
  check('live: all 43 sfx accepted when unlocked', live.ok === 43 && live.bad.length === 0, live);
  check('unknown name ignored safely', live.unknown === false);
  check('gain=0 safely no-ops', live.zeroGain === false);
  check('opts {gain,rate,pan,delay} accepted', live.opts === true);
  await sleep(800);

  // -------- 5. BGM：加载 / 切歌 / 同曲不重启 / 交叉淡入淡出 --------
  console.log('\n[5] BGM lifecycle');
  const musicLog = {};
  for (const track of ['rink', 'ink', 'duel', 'kitchen', 'tower', 'gambit']) {
    const t0 = Date.now();
    await page.evaluate((t) => window.__audio.startMusic(t), track);
    const ok = await waitCurrent(track, 7000);
    musicLog[track] = { ok, ms: Date.now() - t0 };
    check(`startMusic(${track}) -> current`, ok, musicLog[track]);
    await sleep(900);
  }
  await page.evaluate(() => window.__audio.startMusic('hub'));
  await waitCurrent('hub', 4000);
  await sleep(1000);
  d = await dbg();
  report.music.afterCycle = d;
  const bufs = Object.fromEntries(d.buffers.map((b) => [b.track, b]));
  for (const [track, dur] of Object.entries(EXPECTED_DUR)) {
    check(`buffer ${track} decoded (${dur}s, stereo)`, !!bufs[track] && Math.abs(bufs[track].duration - dur) < 0.02 && bufs[track].channels === 2, bufs[track]);
  }
  check('only 1 active channel after crossfades settle', d.channels === 1 && d.channelInfo.length === 1 && d.channelInfo[0].track === 'hub', d.channelInfo);
  check('currentTrack getter = hub', (await page.evaluate(() => window.__audio.currentTrack)) === 'hub');

  // same-track call does not restart / create new channel
  await page.evaluate(() => window.__audio.startMusic('hub'));
  await sleep(250);
  d = await dbg();
  check('repeat startMusic(same) does not restart', d.channels === 1 && d.channelInfo.length === 1 && !d.channelInfo[0].stopping, d.channelInfo);

  // same-track gain ramp (extra feature)
  await page.evaluate(() => window.__audio.startMusic('hub', { gain: 0.5 }));
  await sleep(450);
  d = await dbg();
  const lvlHalf = d.channelInfo[0] && d.channelInfo[0].level;
  report.music.gainRampHalf = lvlHalf;
  check('startMusic(same,{gain}) ramps channel level', Math.abs(lvlHalf - 0.46) < 0.02, lvlHalf);
  await page.evaluate(() => window.__audio.startMusic('hub', { gain: 1 }));
  await sleep(450);
  d = await dbg();
  check('gain restored', Math.abs(d.channelInfo[0].level - 0.92) < 0.02, d.channelInfo[0] && d.channelInfo[0].level);

  // rapid switching
  await page.evaluate(async () => {
    const a = window.__audio;
    a.startMusic('rink');
    await new Promise((r) => setTimeout(r, 25));
    a.startMusic('ink');
    await new Promise((r) => setTimeout(r, 25));
    a.startMusic('duel');
  });
  const rapidOk = await waitCurrent('duel', 5000);
  await sleep(1400);
  d = await dbg();
  report.music.rapid = d;
  check('rapid switch lands on last requested track', rapidOk, d.current);
  check('rapid switch leaves exactly one channel (no node buildup)', d.channels === 1 && d.channelInfo.length === 1 && d.channelInfo[0].track === 'duel' && !d.channelInfo[0].stopping, d.channelInfo);

  // stopMusic fade
  await page.evaluate(() => window.__audio.stopMusic({ fadeMs: 300 }));
  await sleep(1000);
  d = await dbg();
  report.music.afterStop = d;
  check('stopMusic fades out and clears channels', d.channels === 0 && d.current === null && d.wantedTrack === null, { channels: d.channels, current: d.current, wantedTrack: d.wantedTrack });

  // -------- 6. 后台标签页：不堆积、回来恢复 --------
  console.log('\n[6] visibility / background');
  await page.evaluate(() => window.__audio.startMusic('hub'));
  check('hub restarts', await waitCurrent('hub', 5000));
  await sleep(600);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(700);
  d = await dbg();
  report.music.hidden = d;
  check('hidden: BGM channels drained', d.channels === 0 && d.current === null, { channels: d.channels, current: d.current });
  check('hidden: wanted track retained', d.wantedTrack === 'hub', d.wantedTrack);
  const hiddenSfx = await page.evaluate(() => window.__audio.sfx('hit'));
  check('hidden: sfx no-ops', hiddenSfx === false);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  check('visible: BGM resumes', await waitCurrent('hub', 5000));
  await sleep(500);
  d = await dbg();
  check('visible: one channel again', d.channels === 1, d.channelInfo);

  // -------- 7. 静音：输出归零、停止 BGM、解除后恢复、localStorage --------
  console.log('\n[7] mute / persistence');
  const muteRes = await page.evaluate(() => {
    const a = window.__audio;
    const m1 = a.setMuted(true);
    return { m1, ls: localStorage.getItem('duo-arcade:muted'), is: a.isMuted() };
  });
  check('setMuted(true) returns true & persists', muteRes.m1 === true && muteRes.is === true && muteRes.ls === '1', muteRes);
  await sleep(500);
  d = await dbg();
  report.music.muted = d;
  check('mute: master gain ~0', d.masterGain !== null && d.masterGain < 0.01, d.masterGain);
  check('mute: BGM channels stopped', d.channels === 0, d.channels);
  const mutedSfx = await page.evaluate(() => ({ a: window.__audio.sfx('hit'), b: window.__audio.startMusic('rink') }));
  await sleep(400);
  d = await dbg();
  check('mute: sfx no-op', mutedSfx.a === false);
  check('mute: startMusic stores intent but plays nothing', d.wantedTrack === 'rink' && d.channels === 0, { wantedTrack: d.wantedTrack, channels: d.channels });
  await page.evaluate(() => window.__audio.setMuted(false));
  check('unmute: deferred rink starts', await waitCurrent('rink', 5000));
  await sleep(400);
  d = await dbg();
  report.music.unmuted = d;
  check('unmute: master gain restored', d.masterGain > 0.8, d.masterGain);
  check('unmute: one channel', d.channels === 1 && d.channelInfo[0].track === 'rink', d.channelInfo);
  const toggle = await page.evaluate(() => {
    const a = window.__audio;
    const m = a.toggleMuted();
    return { m, ls: localStorage.getItem('duo-arcade:muted') };
  });
  check('toggleMuted() -> true persisted', toggle.m === true && toggle.ls === '1', toggle);
  // unmute again so reload starts from a clean unmuted state? We want to test persistence of muted=true through reload.
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__audio && window.qa, null, { timeout: 8000 });
  const afterReload = await page.evaluate(() => ({ muted: window.__audio.isMuted(), ctx: window.__audio.ctx, ls: localStorage.getItem('duo-arcade:muted') }));
  check('mute preference survives reload', afterReload.muted === true && afterReload.ctx === null && afterReload.ls === '1', afterReload);
  await page.click('h1');
  await page.waitForFunction(() => window.__audio.ctx && window.__audio.ctx.state === 'running', null, { timeout: 5000 }).catch(() => {});
  await sleep(300);
  d = await dbg();
  check('muted reload: gesture still unlocks ctx (for beat game)', d.ctxState === 'running' && d.muted === true, { ctxState: d.ctxState, muted: d.muted });
  const unmuteReload = await page.evaluate(() => {
    const a = window.__audio;
    a.setMuted(false);
    return { muted: a.isMuted(), ls: localStorage.getItem('duo-arcade:muted') };
  });
  check('unmute after reload updates localStorage', unmuteReload.muted === false && unmuteReload.ls === '0', unmuteReload);
  await sleep(300);
  d = await dbg();
  check('master gain back after reload unmute', d.masterGain > 0.75, d.masterGain);

  // -------- 8. 外部音源 masterIn（beat-duel 主曲接法）--------
  console.log('\n[8] masterIn (beat-duel integration)');
  const beatProbe = await page.evaluate(async () => {
    const a = window.__audio;
    const ctx = a.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    g.gain.value = 0.001;
    osc.frequency.value = 440;
    osc.connect(g);
    g.connect(a.masterIn);
    osc.start();
    osc.stop(ctx.currentTime + 0.08);
    return { masterIn: !!a.masterIn, isNode: a.masterIn instanceof AudioNode, state: ctx.state };
  });
  check('external source can connect to masterIn', beatProbe.masterIn && beatProbe.isNode && beatProbe.state === 'running', beatProbe);
  await sleep(150);

  // -------- 9. 语音彩蛋（若已生成）--------
  console.log('\n[9] optional voices');
  const voicesDir = path.join(ROOT, 'public', 'audio', 'voices');
  const voiceFile = path.join(voicesDir, 'welcome.mp3');
  if (fs.existsSync(voiceFile)) {
    const expectedVoices = ['welcome', 'ready', 'count3', 'count2', 'count1', 'go', 'victory', 'defeat', 'duel', 'ink'];
    const vStats = await page.evaluate(async (names) => await window.qa.voiceStats(names), expectedVoices);
    report.voiceStats = vStats;
    check('all 10 voice mp3s decode', vStats.every((v) => !v.error && v.channels >= 1 && v.duration > 0.25 && v.duration < 6), vStats.filter((v) => v.error).map((v) => v.name));
    check('voice peaks below 0 dBFS', vStats.every((v) => !v.error && v.peak < 0.995 && v.clipped === 0), vStats.map((v) => [v.name, v.peak]));
    const sayOk = await page.evaluate(() => window.__audio.say('welcome'));
    await sleep(900);
    d = await dbg();
    report.voices = { sayOk, loaded: d.voices };
    check('say("welcome") plays & caches buffer', sayOk === true && d.voices.includes('welcome'), report.voices);
    const sayUnknown = await page.evaluate(() => window.__audio.say('nope-not-a-voice'));
    check('say(unknown) safe no-op', sayUnknown === false);
    // voice for countdowns
    for (const v of ['ready', 'count3', 'count2', 'count1', 'go', 'victory', 'defeat', 'duel', 'ink']) {
      const ok = await page.evaluate((n) => window.__audio.say(n, { gain: 0.6 }), v);
      if (!ok) check(`say(${v}) accepted`, false);
      await sleep(260);
    }
    await sleep(800);
    d = await dbg();
    report.voices.loadedAfter = d.voices;
    check('all voice clips decoded via say', expectedVoices.every((v) => d.voices.includes(v)), d.voices);
  } else {
    console.log('  (skipped: public/audio/voices/welcome.mp3 not present)');
    report.voices = { skipped: true };
  }

  // -------- 10. 控制台干净度 --------
  console.log('\n[10] console hygiene');
  const audioWarns = [...report.consoleWarnings, ...report.consoleErrors].filter((t) => t.includes('[audio]'));
  report.audioWarns = audioWarns;
  check('no page errors', report.pageErrors.length === 0, report.pageErrors);
  check('no console errors', report.consoleErrors.length === 0, report.consoleErrors);
  check('no [audio] warnings', audioWarns.length === 0, audioWarns);

  // summary table for SFX
  console.log('\nSFX offline render summary (sorted by peak):');
  for (const s of [...sfx].sort((a, b) => b.peak - a.peak)) {
    if (s.error) continue;
    console.log(`  ${s.name.padEnd(13)} peak ${String(s.peakDb).padStart(7)} dBFS  rms ${String(s.rmsDb).padStart(7)} dBFS  head ${String(s.headRmsDb).padStart(7)}  end ${String(s.endMs).padStart(7)} ms  clipped ${s.clipped}`);
  }
} catch (err) {
  failures++;
  report.fatal = String(err && err.stack ? err.stack : err);
  console.error('FATAL', err);
} finally {
  report.failures = failures;
  report.consoleAll = consoleAll;
  fs.writeFileSync(path.join(OUT_DIR, 'qa-report.json'), JSON.stringify(report, null, 2));
  await browser.close().catch(() => {});
  console.log(`\n=== QA ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failed checks); report -> scripts/audio/qa/qa-report.json ===`);
  process.exit(failures === 0 ? 0 : 1);
}
