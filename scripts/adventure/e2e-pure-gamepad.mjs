// 纯手柄（虚拟 Gamepad API）本地同屏 E2E：
//   标题 → 导航 → 本地同屏（双手柄）→ 开始 → 3-2-1 → 移动/跳跃/借/予/第一谜题 → 暂停/继续 → 重开本章 → 返回首页
//   截图：1440×900、1920×1080、分屏；诊断：console error/pageerror/HTTP≥400；HUD 无横向溢出。
//   node scripts/adventure/e2e-pure-gamepad.mjs
import {
  launchEdge, openContext, openPage, startTestServer, Checks, shot, waitFor, overflowInfo, BUTTON, SHOT_DIR,
} from './browser.mjs';

const checks = new Checks('e2e-pure-gamepad');
let server, browser;
const snapshots = {};

async function screen(page) {
  return page.evaluate(() => document.body.dataset.screen || null);
}
async function waitScreen(page, name, timeout = 15000) {
  return waitFor(page, (n) => {
    const sec = document.querySelector(`[data-screen="${n}"]`);
    return (document.body.dataset.screen === n) || (sec && !sec.hidden);
  }, { timeout, arg: name });
}
async function focusInfo(page) {
  return page.evaluate(() => {
    const ae = document.activeElement;
    const act = ae && ae.closest ? ae.closest('[data-action]') : null;
    const focusEl = document.querySelector('.nav-focus') || ae;
    const fAct = focusEl && focusEl.closest ? focusEl.closest('[data-action]') : null;
    return {
      id: ae ? ae.id : null,
      action: act ? act.dataset.action : null,
      navFocusId: focusEl ? focusEl.id : null,
      navFocusAction: fAct ? fAct.dataset.action : null,
      navActive: document.documentElement.classList.contains('nav-active'),
    };
  });
}
/** 纯手柄把焦点移到某个 data-action 上（按方向键循环，最多轮数） */
async function focusAction(page, pads, action, slot = 0, maxSteps = 10) {
  let f = await focusInfo(page);
  if (f.navFocusAction === action) return true;
  for (let i = 0; i < maxSteps; i += 1) {
    await pads.tap(slot, BUTTON.DOWN, 130, 220);
    f = await focusInfo(page);
    if (f.navFocusAction === action) return true;
  }
  // 尝试向上
  for (let i = 0; i < maxSteps; i += 1) {
    await pads.tap(slot, BUTTON.UP, 130, 220);
    f = await focusInfo(page);
    if (f.navFocusAction === action) return true;
  }
  return false;
}
/** 读 sim 快照（shell/game 暴露的只读调试钩子；具体名字落地后在此集中适配） */
async function getSnap(page) {
  return page.evaluate(() => {
    const w = window;
    const tries = [
      () => w.__adv?.getSnapshot?.(),
      () => w.__adventure?.getSnapshot?.(),
      () => w.__advDebug?.getSnapshot?.(),
      () => w.__advDebug?.snapshot?.(),
      () => w.__adventureDebug?.getSnapshot?.(),
      () => w.__adventureDebug?.state?.snapshot,
      () => w.__adv?.snap,
      () => w.__adv?.controller?.getSnapshot?.(),
      () => w.__advShell?.getSnapshot?.(),
      () => w.__advShell?.debug?.snapshot,
      () => w.__adventureTest?.getSnapshot?.(),
    ];
    for (const f of tries) {
      try { const s = f(); if (s && Array.isArray(s.players)) return s; } catch { /* next */ }
    }
    return null;
  });
}
async function getHud(page) {
  return page.evaluate(() => {
    const t = (sel) => (document.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      actTitle: t('#hud-act-title'),
      actNo: t('#hud-act-no'),
      time: t('#hud-time'),
      stars: t('#hud-stars'),
      bag: t('#hud-bag'),
      prompts: t('#hud-prompts'),
      cpHidden: document.querySelector('#hud-cp')?.hidden,
      cpText: t('#hud-cp-text'),
      pauseHidden: document.querySelector('#adv-pause')?.hidden,
      resultHidden: document.querySelector('#adv-result')?.hidden,
      pauseOpen: document.querySelector('#adv-pause')?.hidden === false,
      resultOpen: document.querySelector('#adv-result')?.hidden === false,
    };
  });
}
/** 用虚拟手柄把某玩家走到世界坐标 (tx,tz)（相机 yaw 约定 0：上=+X，右=+Z） */
async function walkTo(page, pads, slot, tx, tz, { timeout = 12000, tol = 0.35 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    const s = await getSnap(page);
    if (!s || s.phase !== 'playing') { await page.waitForTimeout(60); continue; }
    const p = s.players[slot];
    if (!p) return false;
    last = p;
    const dx = tx - p.x; const dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d <= tol) { await pads.setStick(slot, 0, 0); return true; }
    const yaw = 0; // 未操作右摇杆，相机保持默认朝 +X
    const len = Math.hypot(dx, dz) || 1;
    const mag = Math.min(1, Math.max(0.45, d / 0.8));
    const wx = (dx / len) * mag; const wz = (dz / len) * mag;
    // 世界 → 本地：moveY=wx（前），moveX=wz（右）；raw stick y = -moveY
    await pads.setStick(slot, wz, -wx);
    await page.waitForTimeout(70);
  }
  await pads.setStick(slot, 0, 0);
  checks.note('walkToFail', { slot, tx, tz, last });
  return false;
}

async function driveFirstPuzzle(page, pads) {
  const done = {};
  // P1 走到气球旁（levels: shop-balloon 5.6,1.7,-1.8, r 2.4）
  done.walkBalloon = await walkTo(page, pads, 0, 5.5, -1.7);
  await page.waitForTimeout(300);
  let hud = await getHud(page);
  await shot(page, '05-local-p1-near-balloon', { settleMs: 150 });
  // 等提示里出现可借取（提示来自 snapshot.prompts；渲染在 #hud-prompts）
  const hasBorrowPrompt = await waitFor(page, () => /借取/.test(document.querySelector('#hud-prompts')?.textContent || ''), { timeout: 2500 });
  checks.check('P1 走到气球旁，HUD 出现「借取」上下文提示', hasBorrowPrompt, `prompts=${hud.prompts.slice(0, 80)}`);
  await pads.tap(0, BUTTON.SQUARE, 140, 250);
  const s1 = await getSnap(page);
  const bagDom1 = (await getHud(page)).bag;
  checks.check('P1 按 □ 借取浮力：物性袋出现 float（快照 bag 与 HUD 一致）',
    (s1 ? s1.bag.includes('float') : /浮/.test(bagDom1)) && (bagDom1.includes('浮') || Boolean(s1?.bag?.includes('float'))),
    `bag=${JSON.stringify(s1?.bag)} hud=${bagDom1.slice(0, 80)}`);
  await shot(page, '06-local-borrowed-float', { settleMs: 150 });

  // P2 走到云桥旁 (levels: shop-cloud-bridge 13.8,-0.9,0 / 触发点 11.2,0.6)
  done.walkBridge = await walkTo(page, pads, 1, 11.2, 0.6);
  await page.waitForTimeout(300);
  hud = await getHud(page);
  const hasGivePrompt = await waitFor(page, () => /赋予/.test(document.querySelector('#hud-prompts')?.textContent || ''), { timeout: 2500 });
  checks.check('P2 走到云桥旁，HUD 出现「赋予」上下文提示', hasGivePrompt, `prompts=${hud.prompts.slice(0, 80)}`);
  await pads.tap(1, BUTTON.SQUARE, 140, 400);
  const s2 = await getSnap(page);
  const bridgeActive = s2 ? s2.receivers.some((r) => r.id === 'shop-cloud-bridge' && r.active) : null;
  checks.check('P2 按 □ 赋予浮力 → 云桥接收器激活', bridgeActive === true, `active=${JSON.stringify(s2?.receivers?.filter((r) => r.active).map((r) => r.id))}`);
  await page.waitForTimeout(1200);
  await shot(page, '07-local-cloud-bridge-up', { settleMs: 150 });

  // P1 过桥到检查点 2 附近（18.8,0.8）
  done.walkCross = await walkTo(page, pads, 0, 18.8, 0.8, { timeout: 14000 });
  const s3 = await getSnap(page);
  checks.check('P1 走过升起的云桥（x>17，通过原缺口）', done.walkCross === true && (!s3 || s3.players[0].x > 17), s3 ? `P1=(${s3.players[0].x.toFixed(1)},${s3.players[0].y.toFixed(1)},${s3.players[0].z.toFixed(1)})` : 'no-hook');
  // 跳跃：按 ✕ 观察 y 上升
  const beforeY = s3?.players?.[0]?.y ?? 0;
  await pads.press(0, BUTTON.CROSS);
  await page.waitForTimeout(220);
  await pads.release(0, BUTTON.CROSS);
  let jumped = false; let maxY = beforeY;
  for (let i = 0; i < 20; i += 1) {
    const s = await getSnap(page);
    if (s) { maxY = Math.max(maxY, s.players[0].y); if (s.players[0].y > beforeY + 0.35) jumped = true; }
    await page.waitForTimeout(40);
  }
  checks.check('P1 按 ✕ 跳跃（跳跃高度 > 0.35m 或可见离地）', jumped || (!s3), `y ${beforeY.toFixed(2)}→${maxY.toFixed(2)}`);
  await shot(page, '08-local-first-puzzle-crossed', { settleMs: 250 });
  // 检查点提示（optional DOM）
  const hudAfter = await getHud(page);
  checks.note('hudAfterFirstPuzzle', hudAfter);
  return done;
}

try {
  server = await startTestServer({ port: 0 });
  const base = server.baseUrl;
  const info = await (await fetch(`${base}/api/info`)).json();
  console.log('E2E server:', base, 'games:', (info.games || []).map((g) => g.id).join(','));
  browser = await launchEdge();
  const ctx = await openContext(browser, { width: 1440, height: 900 });
  const { page, diag, pads } = await openPage(ctx, { url: `${base}/adventure/?quality=low&test=1&render=2d`, gamepads: 2, label: 'desktop' });
  await pads.waitReady();

  /* ---------- 0. 页面可用性 ---------- */
  const diagAllow = diag;
  const homeOk = await waitScreen(page, 'home', 18000);
  checks.check('/adventure/ 标题页加载（boot → home）', homeOk, `bodyScreen=${await screen(page)} · diag=${diag.summary()}`);
  if (!homeOk) {
    await shot(page, '00-home-timeout', { settleMs: 0 });
    checks.note('diag', diag.issues());
    checks.save({ base });
    await browser.close();
    await server.stop();
    process.exitCode = 1;
    // 不再继续（后续断言依赖标题页）
    throw new Error('title screen not ready');
  }
  await page.waitForTimeout(900);
  const title = await page.evaluate(() => ({
    title: document.querySelector('#adv-title')?.textContent?.replace(/\s+/g, ' ').trim(),
    sub: document.querySelector('.adv-subtitle, .adv-title__sub, #adv-title + *')?.textContent?.trim()?.slice(0, 80) || '',
    local: Boolean(document.querySelector('#btn-local')),
    lan: Boolean(document.querySelector('#btn-lan')),
    controls: Boolean(document.querySelector('#btn-controls')),
    focus: document.querySelector('.nav-focus')?.id || document.activeElement?.id || null,
    padsText: document.querySelector('#adv-pads-text')?.textContent?.trim(),
  }));
  checks.check('标题页：大标题「万物皆可借」+ 三个入口（本地同屏/局域网双人/操作说明）',
    /万物皆可借/.test(title.title || '') && title.local && title.lan && title.controls, JSON.stringify(title));
  checks.check('初始焦点（nav-focus）存在并落在标题页内', Boolean(title.focus), `focus=${title.focus}`);
  checks.check('手柄连接状态显示（2 个虚拟手柄）', /2|已连接|只手柄/.test(title.padsText || ''), `padsText=${title.padsText}`);
  await shot(page, '01-home-1440x900');

  /* ---------- 1. 手柄菜单导航 ---------- */
  const f0 = await focusInfo(page);
  await pads.tap(0, BUTTON.DOWN, 140, 280);
  const f1 = await focusInfo(page);
  await pads.tap(0, BUTTON.UP, 140, 280);
  const f2 = await focusInfo(page);
  checks.check('纯手柄菜单导航：↓/↑ 改变焦点（nav-focus 跟随）',
    f0.navFocusId !== f1.navFocusId && f2.navFocusId === f0.navFocusId, `${f0.navFocusId}→${f1.navFocusId}→${f2.navFocusId}`);

  // 确认：进入本地同屏（先确保焦点在 btn-local）
  const onLocalEntry = await focusAction(page, pads, 'go-local');
  checks.check('纯手柄把焦点移到「本地同屏」', onLocalEntry, JSON.stringify(await focusInfo(page)));
  await pads.tap(0, BUTTON.CROSS, 140, 300);
  const localScreen = await waitScreen(page, 'local', 5000);
  checks.check('✕ 确认 → 本地同屏页', localScreen, `screen=${await screen(page)}`);
  await page.waitForTimeout(400);
  const localInfo = await page.evaluate(() => ({
    pad0: document.querySelector('#local-pad-0-state')?.textContent?.trim(),
    pad1: document.querySelector('#local-pad-1-state')?.textContent?.trim(),
    startDisabled: document.querySelector('#local-start-btn')?.disabled,
    startHint: document.querySelector('#local-start-hint')?.textContent?.trim(),
    focus: document.querySelector('.nav-focus')?.id,
    padsText: document.querySelector('#adv-pads-text')?.textContent?.trim(),
  }));
  checks.check('本地同屏：识别两个虚拟手柄、开始按钮可用、提示正确',
    localInfo.startDisabled === false && /手柄/.test(localInfo.startHint || '') && localInfo.pad0 && localInfo.pad1, JSON.stringify(localInfo));
  await shot(page, '02-local-screen-1440x900');

  /* ---------- 2. 开始 → 3-2-1 → 游戏 ---------- */
  const startFocused = await focusAction(page, pads, 'local-start');
  checks.check('本地同屏初始/可导航焦点到「开始冒险」', startFocused, JSON.stringify(await focusInfo(page)));
  await pads.tap(0, BUTTON.CROSS, 140, 350);
  const gameScreen = await waitScreen(page, 'game', 6000);
  checks.check('✕ 开始 → 进入游戏画面（预卷）', gameScreen, `screen=${await screen(page)}`);
  await page.waitForTimeout(450);
  await shot(page, '03-local-preroll', { settleMs: 0 });
  const prerollText = await page.evaluate(() => ({
    hidden: document.querySelector('#adv-preroll')?.hidden,
    count: document.querySelector('#preroll-count')?.textContent?.trim(),
    note: document.querySelector('#preroll-note')?.textContent?.trim(),
  }));
  checks.note('preroll', prerollText);
  // 等预卷结束 & sim 开始跑
  const gameStarted = await waitFor(page, () => {
    const pre = document.querySelector('#adv-preroll');
    const t = document.querySelector('#hud-time')?.textContent || '00:00';
    const screenOk = document.body.dataset.screen === 'game';
    return screenOk && pre && pre.hidden && t !== '00:00';
  }, { timeout: 12000 });
  const snapStart = await getSnap(page);
  checks.check('3-2-1 预卷结束、对局开始（HUD 计时走动）', gameStarted, `snap=${snapStart ? `phase=${snapStart.phase} t=${snapStart.t}` : 'no-hook'} · time=${(await getHud(page)).time}`);
  await page.waitForTimeout(600);
  const stage = await page.evaluate(() => {
    const host = document.querySelector('#adv-stage');
    const canvases = Array.from(host?.querySelectorAll('canvas') || []);
    return {
      hostChildren: host?.children.length || 0,
      canvases: canvases.length,
      canvas: canvases[0] ? { w: canvases[0].width, h: canvases[0].height, cw: canvases[0].clientWidth, ch: canvases[0].clientHeight, cls: canvases[0].className } : null,
      fallback: host?.querySelector('[class*="fallback"], .adv-fallback, .render-fallback') !== null || host?.dataset?.fallback || null,
      stageText: (host?.textContent || '').replace(/\s+/g, ' ').slice(0, 80),
    };
  });
  checks.check('游戏画面有 3D canvas（非空白）', stage.canvases >= 1 && stage.canvas && stage.canvas.w > 0 && stage.canvas.h > 0, JSON.stringify(stage));
  checks.note('stage', stage);
  const hud0 = await getHud(page);
  checks.check('HUD：幕名「打烊后的借物铺」、时间、星屑 0/9',
    /打烊后的借物铺/.test(hud0.actTitle) && hud0.time !== '00:00' && /0\s*\/\s*9/.test(hud0.stars), JSON.stringify(hud0));
  checks.check('HUD 无横向溢出（1440×900）', !(await overflowInfo(page)).overflowX, JSON.stringify(await overflowInfo(page)));
  await shot(page, '04-local-game-start-1440x900');

  /* ---------- 3. 第一谜题：借 → 予 → 过桥 ---------- */
  if (snapStart) {
    await driveFirstPuzzle(page, pads);
  } else {
    checks.check('游戏调试快照可用（用于第一谜题闭环操作）', false, '未找到只读快照钩子；第一谜题无法闭环验证');
  }

  /* ---------- 4. 暂停 / 继续 ---------- */
  await pads.tap(0, BUTTON.OPTIONS, 140, 350);
  const paused = await waitFor(page, () => document.querySelector('#adv-pause')?.hidden === false, { timeout: 3000 });
  checks.check('按 Options 暂停：暂停遮罩出现', paused, JSON.stringify(await focusInfo(page)));
  const snapPaused = await getSnap(page);
  checks.check('暂停时 sim.phase=paused', snapPaused ? snapPaused.phase === 'paused' : true, snapPaused ? `phase=${snapPaused.phase} by=${snapPaused.pausedBy}` : 'no-hook');
  await shot(page, '09-pause-menu-1440x900');
  // 继续：Options（任意玩家）
  await pads.tap(1, BUTTON.OPTIONS, 140, 350);
  const resumed = await waitFor(page, () => document.querySelector('#adv-pause')?.hidden === true, { timeout: 3000 });
  const snapResumed = await getSnap(page);
  checks.check('另一玩家（P2 手柄）再按 Options → 恢复游戏', resumed && (!snapResumed || snapResumed.phase === 'playing'),
    snapResumed ? `phase=${snapResumed.phase}` : 'no-hook');

  /* ---------- 5. 重开本章（纯手柄菜单） ---------- */
  await pads.tap(0, BUTTON.OPTIONS, 140, 350);
  await waitFor(page, () => document.querySelector('#adv-pause')?.hidden === false, { timeout: 3000 });
  // 焦点应在「继续游戏」；↓ 到「重开本章」
  const focusRestart = await focusAction(page, pads, 'pause-restart');
  checks.check('暂停菜单可用手柄焦点到「重开本章」', focusRestart, JSON.stringify(await focusInfo(page)));
  await pads.tap(0, BUTTON.CROSS, 140, 300);
  await page.waitForTimeout(300);
  const confirmShown = await page.evaluate(() => document.querySelector('#pause-confirm')?.hidden === false);
  checks.note('restartConfirmShown', confirmShown);
  if (confirmShown) {
    // 确认弹窗默认焦点应为确认按钮；若不是，导航过去
    const onConfirm = await focusAction(page, pads, 'pause-confirm');
    checks.note('restartConfirmFocus', onConfirm);
    await pads.tap(0, BUTTON.CROSS, 140, 600);
  }
  await page.waitForTimeout(800);
  const snapRestart = await getSnap(page);
  const restartOk = await waitFor(page, () => {
    const pause = document.querySelector('#adv-pause');
    return pause && pause.hidden;
  }, { timeout: 6000 });
  checks.check('重开本章：回到本幕起点、物性袋清空、暂停遮罩关闭可继续',
    restartOk && (!snapRestart || (snapRestart.act === 0 && snapRestart.bag.length === 0 && snapRestart.phase === 'playing' && snapRestart.players[0].x < 6)),
    snapRestart ? JSON.stringify({ phase: snapRestart.phase, act: snapRestart.act, bag: snapRestart.bag, p0: snapRestart.players[0] }) : 'no-hook');
  await shot(page, '10-after-restart-1440x900');

  /* ---------- 6. 回到借物铺（结束/返回） ---------- */
  await pads.tap(0, BUTTON.OPTIONS, 140, 350);
  await waitFor(page, () => document.querySelector('#adv-pause')?.hidden === false, { timeout: 3000 });
  const focusQuit = await focusAction(page, pads, 'pause-quit');
  checks.check('暂停菜单可用手柄焦点到「回到借物铺」', focusQuit, JSON.stringify(await focusInfo(page)));
  await pads.tap(0, BUTTON.CROSS, 140, 350);
  await page.waitForTimeout(350);
  const quitConfirm = await page.evaluate(() => document.querySelector('#pause-confirm')?.hidden === false);
  if (quitConfirm) {
    await focusAction(page, pads, 'pause-confirm');
    await pads.tap(0, BUTTON.CROSS, 140, 500);
  }
  const backHome = await waitScreen(page, 'home', 8000);
  checks.check('确认「回到借物铺」→ 本地模式返回标题页', backHome, `screen=${await screen(page)} · confirm=${quitConfirm}`);
  await page.waitForTimeout(400);
  await shot(page, '11-back-home-1440x900');

  /* ---------- 7. 1920×1080 电视分辨率截图 ---------- */
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForTimeout(500);
  await shot(page, '12-home-1920x1080');
  const homeOverflow = await overflowInfo(page);
  checks.check('1920×1080 标题页无横向溢出', !homeOverflow.overflowX, JSON.stringify(homeOverflow));
  const localAgain = await focusAction(page, pads, 'go-local');
  if (localAgain) {
    await pads.tap(0, BUTTON.CROSS, 140, 350);
    await waitScreen(page, 'local', 4000);
    await shot(page, '13-local-1920x1080');
    const startFocused2 = await focusAction(page, pads, 'local-start');
    if (startFocused2) {
      await pads.tap(0, BUTTON.CROSS, 140, 400);
      await waitScreen(page, 'game', 5000);
      await page.waitForTimeout(1200);
      await shot(page, '14-split-game-1920x1080');
      const canvasInfo = await page.evaluate(() => {
        const cs = Array.from(document.querySelectorAll('#adv-stage canvas'));
        return cs.map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight }));
      });
      checks.check('1920×1080 本地分屏游戏画面存在且无横向溢出',
        canvasInfo.length >= 1 && !(await overflowInfo(page)).overflowX, JSON.stringify(canvasInfo));
      // 退出回首页，避免遗留对局
      await pads.tap(0, BUTTON.OPTIONS, 140, 300);
      await waitFor(page, () => document.querySelector('#adv-pause')?.hidden === false, { timeout: 3000 });
      await focusAction(page, pads, 'pause-quit');
      await pads.tap(0, BUTTON.CROSS, 140, 300);
      if (await page.evaluate(() => document.querySelector('#pause-confirm')?.hidden === false)) {
        await focusAction(page, pads, 'pause-confirm');
        await pads.tap(0, BUTTON.CROSS, 140, 300);
      }
      await waitScreen(page, 'home', 5000);
    }
    // 回到 1440 便于后续
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  /* ---------- 8. 诊断与收尾 ---------- */
  await page.waitForTimeout(500);
  checks.check('全程 0 console error / 0 pageerror / 0 HTTP≥400（本地同屏纯手柄路径）', diag.total() === 0,
    JSON.stringify(diag.issues()).slice(0, 900));
  checks.note('diagnostics', diag.issues());
  checks.note('screenshotsDir', SHOT_DIR);

  await browser.close();
  await server.stop();
  checks.save();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  checks.check('e2e-pure-gamepad 无异常', false, err?.stack || String(err));
  checks.save({ error: String(err?.stack || err) });
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  process.exitCode = 1;
}
