// 渲染器隔离探针（不依赖 shell）：用真实 levels + sim 快照驱动 createRenderView，
// 验证 WebGL2 canvas、双人本地分屏、LAN 单视图、HUD 之外的 3D 场景可渲染、无 console error。
//   node scripts/adventure/renderer-probe.mjs
import { launchEdge, openContext, startTestServer, Checks, shot, RESULTS_DIR } from './browser.mjs';
import fs from 'node:fs';

const checks = new Checks('renderer-probe');
let server, browser;
const outDir = RESULTS_DIR;

async function mountView(page, mode, { width, height } = {}) {
  await page.goto(`${server.baseUrl}/api/health`, { waitUntil: 'domcontentloaded' });
  const info = await page.evaluate(async ({ mode }) => {
    document.body.innerHTML = '';
    document.body.style.margin = '0';
    const host = document.createElement('div');
    host.id = 'qa-render-host';
    host.style.cssText = 'position:fixed;inset:0;background:#0b0a1a;overflow:hidden;';
    document.body.appendChild(host);
    window.__qaErrors = [];
    window.addEventListener('error', (e) => window.__qaErrors.push({ type: 'error', message: String(e.message || e.error), stack: String(e.error?.stack || '').slice(0, 1800), filename: e.filename, lineno: e.lineno, colno: e.colno }));
    window.addEventListener('unhandledrejection', (e) => window.__qaErrors.push({ type: 'rejection', message: String(e.reason?.message || e.reason), stack: String(e.reason?.stack || '').slice(0, 1200) }));
    const [levels, simMod, inputMod, renderMod] = await Promise.all([
      import('/adventure/shared/levels.js'),
      import('/adventure/shared/sim.js'),
      import('/adventure/input.js'),
      import('/adventure/render/renderer.js'),
    ]);
    const input = inputMod.createInputManager({ mode, mySlot: 0, autoPoll: false, keyboard: false, mouse: false });
    const sim = simMod.createSimulation({ mode, acts: levels.ACTS, minigame: levels.MINIGAME });
    const view = renderMod.createRenderView({ container: host, mode, mySlot: 0, input, quality: 'low', levels });
    window.__qa = { host, sim, view, input, running: true, frame: 0, ticks: 0, viewMs: [], tickSim: true };
    let last = performance.now(); let acc = 0;
    const loop = (now) => {
      if (!window.__qa.running) return;
      const dt = Math.min(50, now - last); last = now; acc += dt;
      while (acc >= 1000 / 60) {
        if (window.__qa.tickSim) { sim.tick(1000 / 60); sim.events(); window.__qa.ticks += 1; }
        acc -= 1000 / 60;
      }
      const t0 = performance.now();
      const snap = sim.snapshot();
      view.setSnapshot(snap);
      view.render(dt);
      window.__qa.viewMs.push(performance.now() - t0);
      if (window.__qa.viewMs.length > 240) window.__qa.viewMs.shift();
      window.__qa.frame += 1;
      window.__qa.snap = snap;
      window.__qa.raf = requestAnimationFrame(loop);
    };
    window.__qa.raf = requestAnimationFrame(loop);
    await new Promise((r) => setTimeout(r, 600));
    const canvases = Array.from(host.querySelectorAll('canvas')).map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight, cls: c.className }));
    let debug = null;
    try { debug = view.getDebugState ? view.getDebugState() : null; } catch (e) { debug = { error: String(e) }; }
    return { canvases, debug, hostChildren: host.children.length, hostRect: { w: host.clientWidth, h: host.clientHeight }, phase: sim.snapshot().phase };
  }, { mode });
  return info;
}

try {
  server = await startTestServer({ port: 0 });
  browser = await launchEdge();
  const ctx = await openContext(browser, { width: 1440, height: 900 });
  const page = await ctx.newPage();
  const diag = { consoleErrors: [], pageErrors: [] };
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    let loc = '';
    try { loc = m.location()?.url || ''; } catch { /* ignore */ }
    if (/favicon\.ico/.test(t) || /favicon\.ico/.test(loc)) return;
    diag.consoleErrors.push(`${t}${loc ? ` @ ${loc}` : ''}`);
  });
  page.on('pageerror', (e) => diag.pageErrors.push(e.message));
  page.on('response', (r) => { if (r.status() >= 400 && !/favicon\.ico/.test(r.url())) diag.consoleErrors.push(`HTTP ${r.status()} ${r.url()}`); });

  // 本地同屏双视图
  const local = await mountView(page, 'local');
  await page.waitForTimeout(1800);
  const localLive = await page.evaluate(() => {
    const q = window.__qa;
    const ms = q.viewMs.slice(-120);
    const avg = ms.reduce((a, b) => a + b, 0) / (ms.length || 1);
    const canvases = Array.from(q.host.querySelectorAll('canvas')).map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight }));
    let debug = null; try { debug = q.view.getDebugState ? q.view.getDebugState() : null; } catch (e) { debug = { error: String(e) }; }
    q.running = false; cancelAnimationFrame(q.raf);
    return { frames: q.frame, ticks: q.ticks, avgViewMs: avg, canvases, debug, errors: window.__qaErrors, snapAct: q.snap?.act, phase: q.snap?.phase };
  });
  checks.check('createRenderView(local) 创建成功，真实关卡（levelSource=option，不是 fallback）',
    local.debug?.levelSource === 'option' || localLive.debug?.levelSource === 'option', JSON.stringify({ levelSource: local.debug?.levelSource, mode: local.debug?.mode }));
  checks.check('本地同屏渲染出 canvas 且尺寸非零', localLive.canvases.length >= 1 && localLive.canvases.every((c) => c.w > 0 && c.h > 0), JSON.stringify(localLive.canvases));
  checks.check('rAF 渲染循环持续推进（frame/tick 推进；SwiftShader 软渲染下帧率不作 60fps 门槛）',
    localLive.frames >= 3 && localLive.ticks >= 3, `frames=${localLive.frames} ticks=${localLive.ticks}`);
  checks.check('渲染耗时（SwiftShader 软渲染参考）：低于 400ms/帧', localLive.avgViewMs < 400, `${localLive.avgViewMs.toFixed(1)}ms/frame`);
  checks.check('本地同屏无页面内异常（window error/unhandledrejection）', localLive.errors.length === 0, JSON.stringify(localLive.errors).slice(0, 300));
  const localShot = await shot(page, 'renderer-local-1440', { dir: outDir });
  checks.note('local', { ...localLive, screenshot: localShot, debugKeys: Object.keys(localLive.debug || {}) });

  // LAN 单视图
  await page.evaluate(() => { window.__qaErrors = []; });
  const lan = await mountView(page, 'lan');
  await page.waitForTimeout(1500);
  const lanLive = await page.evaluate(() => {
    const q = window.__qa;
    const ms = q.viewMs.slice(-120);
    const avg = ms.reduce((a, b) => a + b, 0) / (ms.length || 1);
    const canvases = Array.from(q.host.querySelectorAll('canvas')).map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight }));
    let debug = null; try { debug = q.view.getDebugState ? q.view.getDebugState() : null; } catch (e) { debug = { error: String(e) }; }
    q.running = false; cancelAnimationFrame(q.raf);
    return { frames: q.frame, avgViewMs: avg, canvases, debug, errors: window.__qaErrors };
  });
  checks.check('createRenderView(lan) 单视图渲染正常', lanLive.frames >= 3 && lanLive.canvases.length >= 1, `frames=${lanLive.frames} canvases=${JSON.stringify(lanLive.canvases)}`);
  checks.check('LAN 视图无页面内异常', lanLive.errors.length === 0, JSON.stringify(lanLive.errors).slice(0, 300));
  const lanShot = await shot(page, 'renderer-lan-1440', { dir: outDir });
  checks.note('lan', { ...lanLive, screenshot: lanShot });

  checks.check('渲染探针期间 console error / pageerror 为 0', diag.consoleErrors.length === 0 && diag.pageErrors.length === 0,
    JSON.stringify({ consoleErrors: diag.consoleErrors.slice(0, 6), pageErrors: diag.pageErrors.slice(0, 3) }));
  checks.note('consoleErrors', diag.consoleErrors);

  checks.save();
  await browser.close();
  await server.stop();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  checks.check('renderer-probe 无异常', false, err?.stack || String(err));
  checks.save({ error: String(err?.stack || err) });
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  process.exitCode = 1;
}
