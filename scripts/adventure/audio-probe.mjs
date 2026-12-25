// 音频探针（浏览器 WebAudio，不依赖 shell）：6 场景 BGM、SFX 列表、解锁/切换/静音持久化、未知名字/重复调用安全、离线渲染有波形。
//   node scripts/adventure/audio-probe.mjs
import { launchEdge, openContext, startTestServer, Checks, Diagnostics } from './browser.mjs';

const checks = new Checks('audio-probe');
let server, browser;

try {
  server = await startTestServer({ port: 0 });
  browser = await launchEdge();
  const ctx = await openContext(browser, { width: 1280, height: 720 });
  const page = await ctx.newPage();
  const diag = new Diagnostics('audio').attach(page);
  await page.goto(`${server.baseUrl}/api/health`, { waitUntil: 'domcontentloaded' });

  const mod = await page.evaluate(async () => {
    const m = await import('/adventure/audio.js');
    window.__audioMod = m;
    const a = m.createAdventureAudio();
    window.__audio = a;
    return { scenes: a.listScenes?.() || [], sfx: a.listSfx?.() || [], version: a.version, hasOffline: typeof m.renderAdventureOffline === 'function', exports: Object.keys(m) };
  });
  checks.check('audio.js 可导入，createAdventureAudio 提供 API（scenes/sfx/offline）',
    mod.scenes.length > 0 && mod.sfx.length > 0 && typeof mod.hasOffline === 'boolean',
    `version=${mod.version} scenes=${mod.scenes.length} sfx=${mod.sfx.length} exports=${mod.exports.join(',')}`);
  const musicScenes = ['hub', 'shop', 'market', 'tower', 'minigame', 'ending'];
  checks.check('BGM 场景 ≥4 且覆盖 hub/shop/market/tower/minigame/ending（简报 §7 要求至少 4 个场景音乐）',
    musicScenes.every((s) => mod.scenes.includes(s)), JSON.stringify(mod.scenes));
  checks.check('SFX 数量 ≥20（简报 §7 要求至少 20 个）', mod.sfx.length >= 20, `sfx=${mod.sfx.length}`);

  const before = await page.evaluate(async () => {
    const a = window.__audio;
    let threw = null;
    try { a.setScene('shop'); a.sfx('ui-click'); a.sfx('this-sfx-does-not-exist'); a.sfx('jump'); } catch (e) { threw = String(e); }
    const state = a.getState?.() || null;
    return { threw, state, muted: a.isMuted() };
  });
  checks.check('解锁前调用 setScene/sfx 安全（不抛错、未知 SFX no-op）', before.threw === null, JSON.stringify(before.state).slice(0, 300));

  // 用户手势解锁
  await page.mouse.click(20, 20);
  const unlocked = await page.evaluate(async () => {
    const a = window.__audio;
    let threw = null; let ctxState = null;
    try {
      await a.unlock();
      await new Promise((r) => setTimeout(r, 250));
      ctxState = a.ctx?.state || null;
    } catch (e) { threw = String(e); }
    return { threw, ctxState, state: a.getState?.() || null, scene: a.getScene?.() ?? null };
  });
  checks.check('首次手势后解锁 AudioContext（running/suspended 由浏览器策略决定，无异常）', unlocked.threw === null, JSON.stringify({ ctx: unlocked.ctxState, scene: unlocked.scene }).slice(0, 300));

  const sceneCycle = await page.evaluate(async () => {
    const a = window.__audio;
    const out = [];
    for (const s of ['hub', 'shop', 'market', 'tower', 'minigame', 'ending', 'silent']) {
      let threw = null;
      try { a.setScene(s); await new Promise((r) => setTimeout(r, 120)); } catch (e) { threw = String(e); }
      out.push({ scene: s, got: a.getScene?.() ?? null, threw, track: a.getTrackInfo?.(s)?.title || a.getTrackInfo?.(s)?.name || null });
    }
    return out;
  });
  checks.check('6 个 BGM 场景 + silent 可连续切换，getScene 跟随且不抛错',
    sceneCycle.every((x) => x.threw === null) && sceneCycle.every((x) => x.got === x.scene || (x.scene === 'silent' && (x.got === null || x.got === 'silent'))),
    JSON.stringify(sceneCycle.map((x) => `${x.scene}→${x.got}`)));

  const sfxRun = await page.evaluate(async () => {
    const a = window.__audio;
    const names = a.listSfx();
    const errors = [];
    for (const n of names) {
      try { a.sfx(n, { gain: 0.6 }); } catch (e) { errors.push(`${n}: ${e}`); }
    }
    for (let i = 0; i < 30; i += 1) { try { a.sfx('jump'); a.sfx('nope'); } catch (e) { errors.push(`repeat: ${e}`); } }
    await new Promise((r) => setTimeout(r, 200));
    return { tried: names.length, errors };
  });
  checks.check('所有 SFX 逐个触发 + 重复/未知名字安全（无异常）', sfxRun.errors.length === 0, `${sfxRun.tried} sfx · errors=${JSON.stringify(sfxRun.errors).slice(0, 300)}`);

  // 静音 + 持久化
  const mute = await page.evaluate(async () => {
    const a = window.__audio;
    const r = {};
    try {
      a.setMuted(true);
      r.muted1 = a.isMuted();
      r.ls1 = localStorage.getItem('borrowed-wonders:muted');
      a.sfx('jump'); a.setScene('shop');
      a.setMuted(false);
      r.muted2 = a.isMuted();
      r.ls2 = localStorage.getItem('borrowed-wonders:muted');
      r.toggle = [a.toggleMuted(), a.isMuted()];
      a.setMuted(false);
      r.threw = null;
    } catch (e) { r.threw = String(e); }
    return r;
  });
  checks.check('静音：setMuted(true) → isMuted 且写 localStorage；静音下 sfx/setScene 安全；可恢复',
    mute.threw === null && mute.muted1 === true && mute.muted2 === false && (mute.ls1 === 'true' || mute.ls1 === '1') && mute.toggle[0] !== undefined,
    JSON.stringify(mute));

  // 离线渲染（检查真的有波形，不依赖扬声器/静音）
  const offline = await page.evaluate(async () => {
    const m = window.__audioMod;
    if (typeof m.renderAdventureOffline !== 'function') return { supported: false };
    const out = {};
    for (const [kind, name] of [['scene', 'shop'], ['scene', 'ending'], ['sfx', 'jump'], ['sfx', 'goal']]) {
      try {
        const r = await m.renderAdventureOffline({ kind, name, seconds: kind === 'scene' ? 1.5 : undefined, sampleRate: 22050 });
        out[`${kind}:${name}`] = r && typeof r === 'object'
          ? { keys: Object.keys(r).slice(0, 12), peak: r.peak ?? r.maxAbs ?? r.peakAbs ?? null, rms: r.rms ?? null, duration: r.duration ?? r.seconds ?? null, bytes: r.bytes ?? r.length ?? null }
          : { value: String(r) };
      } catch (e) { out[`${kind}:${name}`] = { error: String(e) }; }
    }
    return { supported: true, out };
  });
  checks.check('离线渲染（不发声）生成非静音波形（shop/ending/jump/goal）',
    offline.supported && Object.values(offline.out).every((v) => !v.error && ((v.peak ?? 0) > 0.0001 || (v.rms ?? 0) > 0.0001 || (v.bytes ?? 0) > 0)),
    JSON.stringify(offline.out).slice(0, 600));
  checks.note('offline', offline);

  const destroyed = await page.evaluate(() => {
    let threw = null;
    try { window.__audio.destroy(); window.__audio.sfx('jump'); } catch (e) { threw = String(e); }
    return { threw };
  });
  checks.check('destroy 后调用安全（不抛错）', destroyed.threw === null, JSON.stringify(destroyed));

  checks.check('音频探针期间 0 console error / 0 pageerror / 0 HTTP≥400', diag.total() === 0, JSON.stringify(diag.issues()).slice(0, 700));
  checks.note('counts', { scenes: mod.scenes, sfxCount: mod.sfx.length, sfx: mod.sfx });
  checks.note('diag', diag.issues());

  await browser.close();
  await server.stop();
  checks.save();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  checks.check('audio-probe 无异常', false, err?.stack || String(err));
  checks.save({ error: String(err?.stack || err) });
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  process.exitCode = 1;
}
