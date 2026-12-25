// 局域网双人 E2E：两个独立浏览器上下文（桌面房主 + 手机客人），真实 Socket.IO 房间协议。
//   房主纯手柄：标题 → 局域网 → 创建房间（4 位码/QR/邀请链接）→ 等客人 → 出发 → 3-2-1 → 游戏
//   客人：打开邀请链接（?room=CODE）自动加入 → 自动准备 → 游戏
//   双页各自独立视角/状态同步/独立移动 → 暂停/恢复 → 暂停退出回大厅。
//   node scripts/adventure/e2e-lan.mjs
import {
  launchEdge, openContext, openPage, startTestServer, Checks, shot, waitFor, overflowInfo, BUTTON, SHOT_DIR,
} from './browser.mjs';
import { focusInfo, focusAction, getSnap, getHud, walkTo, openPause, confirmPauseDialog } from './e2e-lib.mjs';

const checks = new Checks('e2e-lan');
let server, browser;

// 多页 E2E 的保险：后台页切回前台后的第一下 ✕ 偶尔会落在 rAF 节流窗口里；
// 真正的按键/焦点逻辑不变，只是确认未生效时再按一次（最多 4 次）。
async function confirmWithRetry(page, pads, verify, { slot = 0, tries = 4 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    try { await page.bringToFront(); } catch { /* ignore */ }
    await page.waitForTimeout(140);
    await pads.tap(slot, BUTTON.CROSS, 160, 500);
    if (await verify()) return true;
    await page.waitForTimeout(260);
  }
  return false;
}

async function checkResult(page) {
  return page.evaluate(() => ({
    screen: document.body.dataset.screen,
    gameVisible: document.querySelector('#screen-game')?.hidden === false,
    lanVisible: document.querySelector('#screen-lan')?.hidden === false,
    lanRoomHidden: document.querySelector('#lan-room')?.hidden,
    lanCode: (document.querySelector('#lan-code')?.textContent || '').trim(),
    startHidden: document.querySelector('#lan-start-btn')?.hidden,
    startDisabled: document.querySelector('#lan-start-btn')?.disabled,
    roomStatus: (document.querySelector('#lan-room-status')?.textContent || '').trim(),
    seat0: (document.querySelector('#lan-seat-0')?.textContent || '').replace(/\s+/g, ' ').trim(),
    seat1: (document.querySelector('#lan-seat-1')?.textContent || '').replace(/\s+/g, ' ').trim(),
    qrLoaded: (() => { const img = document.querySelector('#lan-qr'); return Boolean(img && img.complete && img.naturalWidth > 0 && img.src.includes('/api/qr')); })(),
    link: document.querySelector('#lan-link')?.value || '',
  }));
}

try {
  server = await startTestServer({ port: 0 });
  const base = server.baseUrl;
  const info = await (await fetch(`${base}/api/info`)).json();
  console.log('LAN E2E server:', base, 'games:', (info.games || []).map((g) => g.id).join(','));

  browser = await launchEdge();
  const hostCtx = await openContext(browser, { width: 1440, height: 900 });
  const guestCtx = await openContext(browser, { width: 390, height: 844, mobile: true, hasTouch: true });
  const host = await openPage(hostCtx, { url: `${base}/adventure/?quality=low&test=1&render=2d`, gamepads: 1, label: 'host' });
  const guest = await openPage(guestCtx, { gamepads: 1, label: 'guest' });
  await host.pads.waitReady();

  const hostHome = await waitFor(host.page, () => (document.body.dataset.screen || '') === 'home', { timeout: 18000 });
  checks.check('房主桌面：/adventure/ 标题页加载', hostHome, `screen=${(await checkResult(host.page)).screen} · ${host.diag.summary()}`);
  checks.check('客人手机：上下文/页面创建成功', await guest.page.evaluate(() => document.readyState) !== 'loading');

  /* ---------- 房主纯手柄：标题 → 局域网 → 创建房间 ---------- */
  const toLan = await focusAction(host.page, host.pads, 'go-lan');
  checks.check('房主手柄焦点移到「局域网双人」', toLan, JSON.stringify(await focusInfo(host.page)));
  const lanScreen = await confirmWithRetry(host.page, host.pads, async () => {
    return waitFor(host.page, () => document.querySelector('#screen-lan')?.hidden === false, { timeout: 1600 }).then(() => true).catch(() => false);
  });
  checks.check('房主进入局域网页', lanScreen, `screen=${(await checkResult(host.page)).screen}`);
  if (lanScreen) {
    // 页面切换后等一拍，避免焦点由 home 动画/初始焦点抢回
    await host.page.waitForTimeout(350);
    const createFocused = await focusAction(host.page, host.pads, 'lan-create');
    checks.check('房主手柄焦点移到「创建房间」', createFocused, JSON.stringify(await focusInfo(host.page)));
  }
  const roomReady = lanScreen && await confirmWithRetry(host.page, host.pads, async () => {
    return waitFor(host.page, () => {
      const room = document.querySelector('#lan-room');
      const code = document.querySelector('#lan-code')?.textContent?.trim() || '';
      return room && !room.hidden && /^[A-Z0-9]{4}$/.test(code);
    }, { timeout: 2000 }).then(() => true).catch(() => false);
  });
  const hostRoom0 = await checkResult(host.page);
  checks.check('创建房间：显示 4 位房间码', roomReady, `code=${hostRoom0.lanCode} · status=${hostRoom0.roomStatus}`);
  checks.check('房间 QR 图片加载（/api/qr）', hostRoom0.qrLoaded, `qrLoaded=${hostRoom0.qrLoaded}`);
  checks.check('邀请链接含 ?room=CODE', hostRoom0.link.includes(`?room=${hostRoom0.lanCode}`), hostRoom0.link);
  await shot(host.page, 'lan-01-host-room-desktop', { settleMs: 500 });

  /* ---------- 客人：打开邀请链接自动加入 ---------- */
  const code = hostRoom0.lanCode;
  await guest.page.goto(`${base}/adventure/?room=${code}&quality=low&test=1&render=2d`, { waitUntil: 'domcontentloaded' });
  await guest.pads.waitReady();
  const guestEntered = await waitFor(guest.page, () => {
    const room = document.querySelector('#lan-room');
    const box = document.querySelector('#lan-code');
    return room && !room.hidden && (box?.textContent?.trim() === (new URL(location.href).searchParams.get('room') || '').toUpperCase());
  }, { timeout: 12000 });
  if (!guestEntered) {
    // 兼容：若邀请链接只预填加入确认，则用键盘敲入 4 位暗号并确认（仍为真实加入路径）
    const joinVisible = await guest.page.evaluate(() => document.querySelector('#lan-join')?.hidden === false);
    if (joinVisible) {
      await guest.page.keyboard.type(code, { delay: 60 });
      await guest.page.waitForTimeout(250);
      await guest.page.keyboard.press('Enter');
      await guest.page.waitForTimeout(900);
    }
  }
  const guestRoom = await waitFor(guest.page, () => {
    const room = document.querySelector('#lan-room');
    return room && !room.hidden;
  }, { timeout: 8000 });
  checks.check('客人打开邀请链接 → 进入房间（无需手柄输入；若预填则按暗号确认）', guestRoom,
    JSON.stringify({ guest: await checkResult(guest.page), host: await checkResult(host.page) }).slice(0, 400));

  // 双方自动准备：等待房主 start 按钮可用
  const bothReady = await waitFor(host.page, () => {
    const b = document.querySelector('#lan-start-btn');
    return b && !b.hidden && !b.disabled;
  }, { timeout: 12000 });
  const hostRoom1 = await checkResult(host.page);
  const guestRoom1 = await checkResult(guest.page);
  checks.check('两位玩家入座并自动准备（房主「出发」可用）',
    bothReady && hostRoom1.seat0.length > 0 && hostRoom1.seat1.length > 0 && /QA|小取|小予|玩家|已准备|准备/.test(hostRoom1.seat0 + hostRoom1.seat1 + hostRoom1.roomStatus),
    JSON.stringify({ seats: [hostRoom1.seat0, hostRoom1.seat1], status: hostRoom1.roomStatus }));
  checks.check('客人手机端房间页正常显示、无横向溢出',
    guestRoom1.lanCode === code && !(await overflowInfo(guest.page)).overflowX,
    JSON.stringify({ code: guestRoom1.lanCode, overflow: await overflowInfo(guest.page) }));
  await shot(guest.page, 'lan-02-guest-room-mobile', { settleMs: 500 });

  /* ---------- 房主手柄：出发 → 3-2-1 → 双页进入游戏 ---------- */
  const startFocus = await focusAction(host.page, host.pads, 'lan-start');
  checks.check('房主手柄焦点移到「出发」', startFocus, JSON.stringify(await focusInfo(host.page)));
  const hostGame = await confirmWithRetry(host.page, host.pads, async () => {
    return waitFor(host.page, () => document.body.dataset.screen === 'game', { timeout: 1800 }).then(() => true).catch(() => false);
  });
  const guestGame = hostGame && await waitFor(guest.page, () => document.body.dataset.screen === 'game', { timeout: 12000 }).then(() => true).catch(() => false);
  checks.check('房主出发 → 双方都进入游戏画面（game:start → 3-2-1）', hostGame && guestGame,
    `hostScreen=${(await checkResult(host.page)).screen} guestScreen=${(await checkResult(guest.page)).screen}`);
  // 预卷：记录倒计时文本
  const pre = await Promise.all([
    host.page.evaluate(() => ({ hidden: document.querySelector('#adv-preroll')?.hidden, count: document.querySelector('#preroll-count')?.textContent?.trim() })),
    guest.page.evaluate(() => ({ hidden: document.querySelector('#adv-preroll')?.hidden, count: document.querySelector('#preroll-count')?.textContent?.trim() })),
  ]);
  checks.note('preroll', pre);
  await shot(host.page, 'lan-03-host-preroll', { settleMs: 0 });
  const hostRun = await waitFor(host.page, () => {
    const t = document.querySelector('#hud-time')?.textContent || '00:00';
    const p = document.querySelector('#adv-preroll');
    return document.body.dataset.screen === 'game' && (!p || p.hidden) && t !== '00:00';
  }, { timeout: 14000 });
  const guestRun = await waitFor(guest.page, () => {
    const t = document.querySelector('#hud-time')?.textContent || '00:00';
    const p = document.querySelector('#adv-preroll');
    return document.body.dataset.screen === 'game' && (!p || p.hidden) && t !== '00:00';
  }, { timeout: 14000 });
  checks.check('3-2-1 预卷结束，双方各自开始游戏（HUD 计时走动）', hostRun && guestRun,
    JSON.stringify({ host: await getHud(host.page), guest: await getHud(guest.page) }).slice(0, 350));
  await host.page.waitForTimeout(1200);

  /* ---------- 各自独立视角 / 状态同步 ---------- */
  const [hSnap0, gSnap0] = await Promise.all([getSnap(host.page), getSnap(guest.page)]);
  if (hSnap0 && gSnap0) {
    checks.check('双方收到同一对局（act=0、两名玩家、t 同步，允许网络抖动差值）',
      hSnap0.act === gSnap0.act && hSnap0.players.length === 2 && gSnap0.players.length === 2 &&
      Math.abs(hSnap0.t - gSnap0.t) < 250, `tHost=${hSnap0.t} tGuest=${gSnap0.t} act=${hSnap0.act}`);
  } else {
    checks.check('双方都有只读快照钩子（用于同步/独立移动断言）', false, 'no-hook');
  }
  const hostCanvases = await host.page.evaluate(() => Array.from(document.querySelectorAll('#adv-stage canvas')).map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight })));
  const guestCanvases = await guest.page.evaluate(() => Array.from(document.querySelectorAll('#adv-stage canvas')).map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight })));
  checks.check('LAN 两页各自有 3D canvas（各自独立视角；单视图不是分屏）',
    hostCanvases.length >= 1 && guestCanvases.length >= 1, JSON.stringify({ host: hostCanvases, guest: guestCanvases }));
  await shot(host.page, 'lan-04-host-game-desktop', { settleMs: 300 });
  await shot(guest.page, 'lan-05-guest-game-mobile', { settleMs: 300 });

  if (hSnap0 && gSnap0) {
    // 房主移动 P1：两页都应看到 P1.x 增加，P2 不动
    const before = hSnap0.players.map((p) => ({ x: p.x, z: p.z }));
    await host.pads.setStick(0, 0, -1); // 向前 +X
    await host.page.waitForTimeout(900);
    await host.pads.reset(0);
    await host.page.waitForTimeout(350);
    const [hSnap1, gSnap1] = await Promise.all([getSnap(host.page), getSnap(guest.page)]);
    checks.check('房主手柄移动 P1 → 房主本地与客人页面都看到 P1 前进（状态同步）',
      hSnap1?.players[0].x - before[0].x > 0.8 && gSnap1?.players[0].x - before[0].x > 0.5,
      `host dX=${(hSnap1?.players[0].x - before[0].x).toFixed(2)} guest dX=${(gSnap1?.players[0].x - before[0].x).toFixed(2)}`);
    checks.check('房主移动不影响 P2（未输入的玩家保持不动）',
      Math.abs((hSnap1?.players[1].x ?? 0) - before[1].x) < 0.05,
      `P2 dX=${(hSnap1?.players[1].x - before[1].x).toFixed(3)}`);
    // 客人移动 P2：两页都应看到 P2 移动
    const before2 = hSnap1.players.map((p) => ({ x: p.x, z: p.z }));
    await guest.pads.setStick(0, 0, -1);
    await guest.page.waitForTimeout(900);
    await guest.pads.reset(0);
    await guest.page.waitForTimeout(350);
    const [hSnap2, gSnap2] = await Promise.all([getSnap(host.page), getSnap(guest.page)]);
    checks.check('客人手机手柄移动 P2 → 两页都看到 P2 前进、P1 不受影响（独立移动）',
      hSnap2?.players[1].x - before2[1].x > 0.8 && gSnap2?.players[1].x - before2[1].x > 0.5 &&
      Math.abs((hSnap2?.players[0].x ?? 0) - before2[0].x) < 0.05,
      `guest P2 dX=${(hSnap2?.players[1].x - before2[1].x).toFixed(2)} host P2 dX=${(hSnap2?.players[1].x - before2[1].x).toFixed(2)} P1 dX=${(hSnap2?.players[0].x - before2[0].x).toFixed(3)}`);
  }

  /* ---------- 暂停 / 恢复（双页同步） ---------- */
  await host.pads.tap(0, BUTTON.OPTIONS, 140, 400);
  const hostPaused = await waitFor(host.page, () => document.querySelector('#adv-pause')?.hidden === false, { timeout: 4000 });
  const guestPaused = await waitFor(guest.page, () => document.querySelector('#adv-pause')?.hidden === false, { timeout: 4000 });
  checks.check('房主按 Options 暂停 → 两页都出现暂停遮罩（房间广播）', hostPaused && guestPaused,
    JSON.stringify({ hostPaused, guestPaused }));
  const hPaused = await getSnap(host.page);
  if (hPaused) checks.check('暂停状态同步（sim.phase=paused，pausedBy=0）', hPaused.phase === 'paused' && hPaused.pausedBy === 0, `phase=${hPaused.phase} by=${hPaused.pausedBy}`);
  await shot(host.page, 'lan-06-host-paused', { settleMs: 200 });
  await shot(guest.page, 'lan-07-guest-paused', { settleMs: 200 });
  // 客人按 Options 恢复
  await guest.pads.tap(0, BUTTON.OPTIONS, 140, 500);
  const hostResumed = await waitFor(host.page, () => document.querySelector('#adv-pause')?.hidden === true, { timeout: 4000 });
  const guestResumed = await waitFor(guest.page, () => document.querySelector('#adv-pause')?.hidden === true, { timeout: 4000 });
  checks.check('客人按 Options → 两页同步恢复', hostResumed && guestResumed, JSON.stringify({ hostResumed, guestResumed }));

  /* ---------- 暂停 → 回到借物铺 → 双方回 LAN 大厅 ---------- */
  await openPause(host.page, host.pads, 0);
  const quitFocused = await focusAction(host.page, host.pads, 'pause-quit');
  checks.check('房主手柄焦点到「回到借物铺」', quitFocused, JSON.stringify(await focusInfo(host.page)));
  await host.pads.tap(0, BUTTON.CROSS, 140, 350);
  await confirmPauseDialog(host.page, host.pads, 0);
  // 等待双方回到 LAN 房间页（game:over → room:toLobby）
  const hostBack = await waitFor(host.page, () => {
    const lan = document.querySelector('#screen-lan');
    const room = document.querySelector('#lan-room');
    return lan && !lan.hidden && room && !room.hidden;
  }, { timeout: 9000 });
  const guestBack = await waitFor(guest.page, () => {
    const lan = document.querySelector('#screen-lan');
    const room = document.querySelector('#lan-room');
    return lan && !lan.hidden && room && !room.hidden;
  }, { timeout: 9000 });
  checks.check('退出对局 → 两页都回到局域网大厅（game:over → room:toLobby）', hostBack && guestBack,
    JSON.stringify({ host: await checkResult(host.page), guest: await checkResult(guest.page) }).slice(0, 400));
  const hostRoom2 = await checkResult(host.page);
  const afterLobbyReady = await waitFor(host.page, () => {
    const b = document.querySelector('#lan-start-btn');
    return b && !b.hidden && !b.disabled;
  }, { timeout: 8000 }).catch(() => false);
  checks.check('回大厅后仍可再次出发（已重新自动准备）', afterLobbyReady, `startHidden=${hostRoom2.startHidden} disabled=${hostRoom2.startDisabled}`);
  await shot(host.page, 'lan-08-host-back-lobby', { settleMs: 400 });
  await shot(guest.page, 'lan-09-guest-back-lobby', { settleMs: 400 });

  /* ---------- 诊断 ---------- */
  checks.check('房主页：0 console error / 0 pageerror / 0 HTTP≥400', host.diag.total() === 0, JSON.stringify(host.diag.issues()).slice(0, 600));
  checks.check('客人页：0 console error / 0 pageerror / 0 HTTP≥400', guest.diag.total() === 0, JSON.stringify(guest.diag.issues()).slice(0, 600));
  checks.note('diag', { host: host.diag.issues(), guest: guest.diag.issues() });
  checks.note('roomCode', code);
  checks.note('screenshotsDir', SHOT_DIR);

  await browser.close();
  await server.stop();
  checks.save();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  checks.check('e2e-lan 无异常', false, err?.stack || String(err));
  checks.save({ error: String(err?.stack || err) });
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  process.exitCode = 1;
}
