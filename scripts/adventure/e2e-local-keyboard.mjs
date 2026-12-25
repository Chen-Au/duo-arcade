// 本地同屏「键盘启用」回归：0 手柄不能开；1 手柄 + 键盘可以开，且键盘只控 P1、单手柄控 P2。
//   node scripts/adventure/e2e-local-keyboard.mjs
import {
  launchEdge, openContext, openPage, startTestServer, waitFor, Checks,
} from './browser.mjs';

const checks = new Checks('e2e-local-keyboard');
let server, browser;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openLocal(ctx, { base, query = '', gamepads = 1, label }) {
  const boot = await openPage(ctx, { url: `${base}/adventure/${query}`, gamepads, label });
  if (gamepads >= 1) await boot.pads.waitReady();
  await waitFor(boot.page, () => document.body.dataset.screen === 'home', { timeout: 16000 });
  await boot.page.waitForTimeout(600);
  await boot.page.evaluate(() => document.querySelector('#btn-local').click());
  await waitFor(boot.page, () => document.body.dataset.screen === 'local', { timeout: 5000 });
  await boot.page.waitForTimeout(500);
  return boot;
}

async function localUi(page) {
  return page.evaluate(() => ({
    startDisabled: document.querySelector('#local-start-btn')?.disabled,
    hint: document.querySelector('#local-start-hint')?.textContent?.trim(),
    status: document.querySelector('#local-status')?.textContent?.trim(),
    seat0: document.querySelector('#local-pad-0-state')?.textContent?.trim(),
    seat1: document.querySelector('#local-pad-1-state')?.textContent?.trim(),
    tag0: document.querySelector('#local-pad-0 [data-tag]')?.textContent?.trim(),
    tag1: document.querySelector('#local-pad-1 [data-tag]')?.textContent?.trim(),
  }));
}

async function snap(page) {
  return page.evaluate(() => {
    const s = window.__adventureTest?.snapshot?.();
    return s ? { phase: s.phase, t: s.t, players: s.players.map((p) => ({ x: p.x, y: p.y, z: p.z })) } : null;
  });
}

try {
  server = await startTestServer({ port: 0 });
  const base = server.baseUrl;
  browser = await launchEdge();

  /* ---------- A. 0 手柄：不能开始，提示至少 1 只手柄 ---------- */
  {
    const ctx = await openContext(browser, { width: 1280, height: 720 });
    const boot = await openLocal(ctx, { base, gamepads: 0, label: 'kb-0pad' });
    const ui = await localUi(boot.page);
    checks.check('0 手柄：本地同屏「开始冒险」禁用，不再要求两只手柄', ui.startDisabled === true && /至少|1 只手柄/.test(ui.hint + ui.status),
      JSON.stringify(ui));
    await boot.page.close();
  }

  /* ---------- B. 正常模式（无 test=1）：1 手柄 + 键盘即可开始 ---------- */
  {
    const ctx = await openContext(browser, { width: 1280, height: 720 });
    const boot = await openLocal(ctx, { base, query: '?quality=low', gamepads: 1, label: 'kb-1pad-normal' });
    const ui = await localUi(boot.page);
    checks.check('正常模式：1 只手柄时开始按钮已启用，UI 显示“键盘/鼠标 → P1、手柄（唯一）→ P2”',
      ui.startDisabled === false && /单手柄/.test(ui.hint || '') && /P1 小取 ← 键盘 \/ 鼠标/.test(ui.status || '') && /唯一的手柄/.test(ui.status || ''),
      JSON.stringify(ui));
    await boot.page.evaluate(() => document.querySelector('#local-start-btn').click());
    const started = await waitFor(boot.page, () => document.body.dataset.screen === 'game', { timeout: 8000 }).then(() => true).catch(() => false);
    // 真实 3D 渲染器在进入 game 后还要异步加载 Three.js / 关卡；等画布真正出现。
    await waitFor(boot.page, () => Boolean(document.querySelector('#adv-stage canvas')), { timeout: 15000 }).catch(() => {});
    await boot.page.waitForTimeout(400);
    const canvas = await boot.page.evaluate(() => {
      const c = document.querySelector('#adv-stage canvas');
      const st = window.__adventureTest?.status?.();
      return c ? { w: c.width, h: c.height, fallback: st?.rendererFallback } : null;
    });
    checks.check('正常模式：点击开始即可进入本地同屏游戏（单手柄 + 键盘）', started && canvas && canvas.w > 0,
      JSON.stringify({ started, canvas, diag: boot.diag.summary() }));
    checks.check('正常模式：0 console error / 0 pageerror / 0 HTTP≥400', boot.diag.total() === 0, JSON.stringify(boot.diag.issues()).slice(0, 400));
    await boot.page.close();
  }

  /* ---------- C. 输入归属：键盘 → P1，唯一手柄 → P2 ---------- */
  {
    const ctx = await openContext(browser, { width: 1280, height: 720 });
    const boot = await openLocal(ctx, { base, query: '?test=1&render=2d', gamepads: 1, label: 'kb-1pad-map' });
    const page = boot.page;
    const ui = await localUi(page);
    checks.check('测试模式：1 手柄时开始按钮可用、双人座位均显示已就绪', ui.startDisabled === false && /键盘 \/ 鼠标/.test(ui.tag0 || '') && /手柄/.test(ui.tag1 || ''),
      JSON.stringify(ui));
    await page.evaluate(() => document.querySelector('#local-start-btn').click());
    const playing = await waitFor(page, () => {
      const s = window.__adventureTest?.snapshot?.();
      return s && s.phase === 'playing' && s.t > 250;
    }, { timeout: 12000 }).then(() => true).catch(() => false);
    const s0 = await snap(page);
    checks.check('进入 playing', playing && Boolean(s0), JSON.stringify(s0));

    // 键盘只按 P1：W 向前 + D 向右（相机相对），持续约 900ms。
    await page.bringToFront();
    await page.waitForTimeout(250);
    await page.keyboard.down('w');
    await page.keyboard.down('d');
    await page.waitForTimeout(900);
    await page.keyboard.up('w');
    await page.keyboard.up('d');
    await page.waitForTimeout(250);
    const s1 = await snap(page);
    const p1Moved = Math.hypot(s1.players[0].x - s0.players[0].x, s1.players[0].z - s0.players[0].z);
    const p2AfterKb = Math.hypot(s1.players[1].x - s0.players[1].x, s1.players[1].z - s0.players[1].z);
    checks.check('键盘 WASD 只驱动 P1 小取（移动），P2 不动', p1Moved > 0.4 && p2AfterKb < 0.05,
      JSON.stringify({ p1Moved: +p1Moved.toFixed(2), p2AfterKb: +p2AfterKb.toFixed(2), before: s0.players, after: s1.players }));

    // 唯一手柄只控 P2：左摇杆向右持续约 700ms。
    await boot.pads.setStick(0, 1, 0);
    await page.waitForTimeout(700);
    await boot.pads.reset(0);
    await page.waitForTimeout(250);
    const s2 = await snap(page);
    const p2Moved = Math.hypot(s2.players[1].x - s1.players[1].x, s2.players[1].z - s1.players[1].z);
    const p1AfterPad = Math.hypot(s2.players[0].x - s1.players[0].x, s2.players[0].z - s1.players[0].z);
    checks.check('唯一手柄只驱动 P2 小予（移动到新位置），P1 不再被手柄带动', p2Moved > 0.35 && p1AfterPad < 0.1,
      JSON.stringify({ p2Moved: +p2Moved.toFixed(2), p1AfterPad: +p1AfterPad.toFixed(2), before: s1.players, after: s2.players }));

    // P1 用 Space 跳，确认键盘跳跃也应落到 P1 身上。
    await page.keyboard.down('Space');
    await page.waitForTimeout(180);
    await page.keyboard.up('Space');
    await page.waitForTimeout(160);
    const s3 = await snap(page);
    checks.check('键盘 Space 让 P1 起跳（P2 保持地面）', s3.players[0].y > 0.25 && s3.players[1].y < 0.05,
      JSON.stringify({ p1y: +s3.players[0].y.toFixed(2), p2y: +s3.players[1].y.toFixed(2) }));
    checks.check('全程 0 console error / 0 pageerror / 0 HTTP≥400', boot.diag.total() === 0, JSON.stringify(boot.diag.issues()).slice(0, 400));
    await page.close();
  }

  await browser.close();
  await server.stop();
  checks.save();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  checks.check('e2e-local-keyboard 无异常', false, err?.stack || String(err));
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  checks.save({ error: String(err?.stack || err) });
  process.exitCode = 1;
}
