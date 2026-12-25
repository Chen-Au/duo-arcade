// 《万物皆可借》真实 3D 画面验收（不是 2D 兜底）：本地同屏 + 局域网各看各的镜头。
//   node scripts/adventure/e2e-3d-visual.mjs
// 用 ?quality=low&test=1（页面/输入/渲染都是正式代码，测试模式仅每 5 帧提交一次 WebGL 以适配 SwiftShader），
// 截图保存 screenshots/adventure/；功能全流程由 e2e-flow（2D 提速）与单测覆盖。
import fs from 'node:fs';
import path from 'node:path';
import {
  launchEdge, openContext, openPage, startTestServer, waitFor, shot, Checks, SHOT_DIR,
} from './browser.mjs';

const checks = new Checks('e2e-3d-visual');
let server, browser;
const resultsDir = path.resolve('test-results/adventure');
fs.mkdirSync(resultsDir, { recursive: true });

async function viewInfo(page) {
  return page.evaluate(() => {
    const api = window.__adventureTest;
    const s = api?.snapshot?.();
    const st = api?.status?.();
    const host = document.querySelector('#adv-stage');
    const c = host?.querySelector('canvas');
    return {
      fallback: st?.rendererFallback,
      rendererError: st?.rendererError || '',
      screen: document.body.dataset.screen,
      canvas: c ? { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight, cls: c.className || '' } : null,
      snap: s ? { phase: s.phase, t: Math.round(s.t), act: s.act, p: s.players.map((p) => ({ x: +p.x.toFixed(2), z: +p.z.toFixed(2) })) } : null,
      frames: st?.frames ?? null,
    };
  });
}

try {
  server = await startTestServer({ port: 0 });
  const base = server.baseUrl;
  browser = await launchEdge();
  const checksLocal = [];

  /* ---------------- A. 本地同屏：真实 3D，左右两台相机 ---------------- */
  const ctxA = await openContext(browser, { width: 1440, height: 900 });
  const local = await openPage(ctxA, { url: `${base}/adventure/?quality=low&test=1`, gamepads: 2, label: 'local-3d' });
  await waitFor(local.page, () => document.body.dataset.screen === 'home', { timeout: 18000 });
  await local.page.evaluate(() => document.querySelector('#btn-local').click());
  await waitFor(local.page, () => document.body.dataset.screen === 'local', { timeout: 4000 });
  await local.page.waitForTimeout(300);
  await local.page.evaluate(() => document.querySelector('#local-start-btn').click());
  const localStarted = await waitFor(local.page, () => {
    const s = window.__adventureTest?.snapshot?.();
    return s && s.phase === 'playing' && s.t > 200;
  }, { timeout: 20000 }).catch(() => false);
  await local.page.waitForTimeout(1400);
  const li = await viewInfo(local.page);
  checks.check('本地同屏：真实 3D 渲染器（非 2D 兜底）创建 canvas 且正常出帧', localStarted && li.screen === 'game' && li.fallback === false && li.canvas && li.canvas.w > 0 && li.canvas.h > 0,
    JSON.stringify(li));
  await shot(local.page, '3d-01-local-split-1440x900', { settleMs: 350 });
  // 收起 HUD 再截一张纯画面，用于观察分屏/美术
  await local.page.evaluate(() => { const h = document.querySelector('#adv-hud'); if (h) h.style.visibility = 'hidden'; });
  await local.page.waitForTimeout(500);
  await shot(local.page, '3d-02-local-split-clean-1440x900', { settleMs: 200 });
  await local.page.evaluate(() => { const h = document.querySelector('#adv-hud'); if (h) h.style.visibility = ''; });
  checks.check('本地同屏 3D：无页面异常/资源失败', local.diag.total() === 0, JSON.stringify(local.diag.issues()).slice(0, 500));
  await local.page.close();

  /* ---------------- B. 局域网双人：两台设备各看各的 3D 镜头 ---------------- */
  const hostCtx = await openContext(browser, { width: 1440, height: 900 });
  const guestCtx = await openContext(browser, { width: 1024, height: 680 });
  const host = await openPage(hostCtx, { url: `${base}/adventure/?quality=low&test=1`, gamepads: 1, label: 'host-3d' });
  const guest = await openPage(guestCtx, { gamepads: 1, label: 'guest-3d' });
  await waitFor(host.page, () => document.body.dataset.screen === 'home', { timeout: 20000 });
  await host.page.bringToFront();
  await host.page.evaluate(() => document.querySelector('#btn-lan').click());
  await waitFor(host.page, () => document.querySelector('#screen-lan') && !document.querySelector('#screen-lan').hidden, { timeout: 5000 });
  await host.page.evaluate(() => document.querySelector('#lan-create-btn').click());
  const roomShown = await waitFor(host.page, () => {
    const b = document.querySelector('#lan-room');
    const c = document.querySelector('#lan-code')?.textContent?.trim() || '';
    return Boolean(b && !b.hidden && /^[A-Z0-9]{4}$/.test(c));
  }, { timeout: 10000 }).catch(() => false);
  const room = roomShown ? await host.page.evaluate(() => document.querySelector('#lan-code')?.textContent?.trim() || '') : '';
  checks.check('局域网：房主创建房间并显示 4 位暗号', Boolean(room), `room=${room}`);
  await guest.page.goto(`${base}/adventure/?room=${room}&quality=low&test=1`, { waitUntil: 'domcontentloaded' });
  await waitFor(guest.page, () => {
    const b = document.querySelector('#lan-room');
    return b && !b.hidden;
  }, { timeout: 14000 }).catch(() => false);
  const ready = await waitFor(host.page, () => {
    const b = document.querySelector('#lan-start-btn');
    return b && !b.hidden && !b.disabled;
  }, { timeout: 14000 }).catch(() => false);
  checks.check('局域网：客人打开邀请链接入座，双方自动准备、房主「出发」可用', Boolean(ready), JSON.stringify({ room }));
  if (ready) {
    await host.page.bringToFront();
    await host.page.evaluate(() => document.querySelector('#lan-start-btn').click());
    const bothStarted = await waitFor(host.page, () => {
      const s = window.__adventureTest?.snapshot?.();
      return s && s.phase === 'playing' && s.t > 200;
    }, { timeout: 22000 }).catch(() => false);
    await host.page.waitForTimeout(1400);
    const hi = await viewInfo(host.page);
    const gi = await viewInfo(guest.page);
    checks.check('局域网房主：真实 3D 单视图（不是分屏兜底）', bothStarted && hi.fallback === false && hi.canvas && hi.canvas.w > 0 && hi.screen === 'game', JSON.stringify(hi));
    checks.check('局域网客人：真实 3D 单视图（不是分屏兜底）', gi.fallback === false && gi.canvas && gi.canvas.w > 0 && gi.screen === 'game', JSON.stringify(gi));
    // 本脚本的用途是画面；两页顺序采样且后台页 rAF 会节流，时间容差放宽到 2s。
    // 精确同步由 e2e-lan（27/27，双方 t 完全一致）验证。
    checks.check('局域网双人同步（同一 act / 两名玩家 / 时间接近）', hi.snap && gi.snap && hi.snap.act === gi.snap.act && hi.snap.p.length === 2 && gi.snap.p.length === 2 && Math.abs(hi.snap.t - gi.snap.t) < 2000,
      JSON.stringify({ host: hi.snap, guest: gi.snap }));
    await host.page.bringToFront();
    await host.page.evaluate(() => { const h = document.querySelector('#adv-hud'); if (h) h.style.visibility = 'hidden'; });
    await host.page.waitForTimeout(500);
    await shot(host.page, '3d-03-lan-host-1440x900', { settleMs: 250 });
    await host.page.evaluate(() => { const h = document.querySelector('#adv-hud'); if (h) h.style.visibility = ''; });
    await guest.page.bringToFront();
    await guest.page.waitForTimeout(700);
    await shot(guest.page, '3d-04-lan-guest-1024x680', { settleMs: 200 });
  }
  checks.check('局域网两页 0 console error / 0 pageerror / 0 HTTP≥400', host.diag.total() === 0 && guest.diag.total() === 0,
    JSON.stringify({ host: host.diag.issues(), guest: guest.diag.issues() }).slice(0, 600));
  checks.note('screenshotsDir', SHOT_DIR);
  await browser.close();
  await server.stop();
  checks.save();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  checks.check('e2e-3d-visual 无异常', false, err?.stack || String(err));
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  checks.save({ error: String(err?.stack || err) });
  process.exitCode = 1;
}
