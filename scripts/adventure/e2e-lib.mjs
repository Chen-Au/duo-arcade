// E2E 公共小工具（QA 自有）：屏幕/焦点/快照/HUD/手柄菜单确认弹窗。
// 快照读取集中在 getSnap()：shell/game 暴露只读调试钩子后只需改这一处。
import { BUTTON, waitFor, shot, SHOT_DIR } from './browser.mjs';

export { BUTTON };

export async function screenOf(page) {
  return page.evaluate(() => {
    const visible = Array.from(document.querySelectorAll('[data-screen]'))
      .filter((el) => !el.hidden && el.offsetParent !== null || !el.hidden)
      .map((el) => el.dataset.screen);
    return { body: document.body.dataset.screen || null, visible };
  });
}

export async function waitScreen(page, name, timeout = 15000) {
  return waitFor(page, (n) => {
    const sec = document.querySelector(`[data-screen="${n}"]`);
    return document.body.dataset.screen === n || (sec && !sec.hidden);
  }, { timeout, arg: name });
}

export async function focusInfo(page) {
  return page.evaluate(() => {
    const ae = document.activeElement;
    const focusEl = document.querySelector('.nav-focus') || ae;
    const action = (el) => (el && el.closest ? el.closest('[data-action]')?.dataset.action || null : null);
    return {
      id: ae ? ae.id : null,
      action: action(ae),
      text: ((focusEl && focusEl.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      navFocusId: focusEl ? focusEl.id : null,
      navFocusAction: action(focusEl),
      navActive: document.documentElement.classList.contains('nav-active'),
      pauseHidden: document.querySelector('#adv-pause')?.hidden,
      confirmHidden: document.querySelector('#pause-confirm')?.hidden,
    };
  });
}

/** 把手柄焦点移到指定 data-action（先向下，再向上；可传方向序列）。 */
export async function focusAction(page, pads, action, { slot = 0, maxSteps = 14, order = ['DOWN', 'UP'] } = {}) {
  let f = await focusInfo(page);
  if (f.navFocusAction === action) return true;
  for (const dir of order) {
    for (let i = 0; i < maxSteps; i += 1) {
      await pads.tap(slot, BUTTON[dir], 130, 220);
      f = await focusInfo(page);
      if (f.navFocusAction === action) return true;
    }
  }
  return false;
}

/** 读取 sim 快照：集中适配 shell/game 的只读调试钩子。 */
export async function getSnap(page) {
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
      () => w.__advTest?.getSnapshot?.(),
      () => w.__game?.getSnapshot?.(),
    ];
    for (const f of tries) {
      try { const s = f(); if (s && Array.isArray(s.players)) return s; } catch { /* next */ }
    }
    return null;
  });
}

export async function getHud(page) {
  return page.evaluate(() => {
    const t = (sel) => (document.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      actTitle: t('#hud-act-title'),
      actNo: t('#hud-act-no'),
      time: t('#hud-time'),
      stars: t('#hud-stars'),
      bag: t('#hud-bag'),
      prompts: t('#hud-prompts'),
      cpText: t('#hud-cp-text'),
      cpHidden: document.querySelector('#hud-cp')?.hidden,
      pauseOpen: document.querySelector('#adv-pause')?.hidden === false,
      resultOpen: document.querySelector('#adv-result')?.hidden === false,
      endingOpen: document.querySelector('#adv-ending')?.hidden === false,
      screen: document.body.dataset.screen || null,
    };
  });
}

export function hasPrompt(hud, re) { return re.test(hud.prompts || ''); }

/** 世界 XZ 目标行走（相机 yaw=0：摇杆上=+X，右=+Z）。需要 getSnap 钩子。 */
export async function walkTo(page, pads, slot, tx, tz, { timeout = 14000, tol = 0.35, yaw = 0, log = null } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    const s = await getSnap(page);
    if (!s || (s.phase !== 'playing' && s.phase !== 'minigame')) { await page.waitForTimeout(70); continue; }
    const p = s.players[slot];
    if (!p) return false;
    last = p;
    const dx = tx - p.x; const dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d <= tol) { await pads.setStick(slot, 0, 0); return true; }
    const mag = Math.min(1, Math.max(0.45, d / 0.8));
    const wx = (dx / d) * mag; const wz = (dz / d) * mag;
    // world = forward*(cos yaw, sin yaw) + right*(-sin yaw, cos yaw)
    const cos = Math.cos(yaw); const sin = Math.sin(yaw);
    const localRight = wz * cos - wx * sin;    // 本地 right 分量
    const localFwd = wx * cos + wz * sin;      // 本地 forward 分量
    await pads.setStick(slot, localRight, -localFwd);
    await page.waitForTimeout(65);
  }
  await pads.setStick(slot, 0, 0);
  if (log) log.push({ slot, tx, tz, last });
  return false;
}

/** 若暂停确认弹窗打开，则用纯手柄确认（默认焦点 pause-confirm）。 */
export async function confirmPauseDialog(page, pads, slot = 0) {
  const open = await page.evaluate(() => document.querySelector('#pause-confirm')?.hidden === false);
  if (!open) return false;
  const f = await focusInfo(page);
  if (f.navFocusAction !== 'pause-confirm') await focusAction(page, pads, 'pause-confirm', { slot });
  await pads.tap(slot, BUTTON.CROSS, 140, 350);
  return true;
}

/** 暂停菜单：按 Options 打开，等待遮罩出现。 */
export async function openPause(page, pads, slot = 0) {
  const before = await page.evaluate(() => document.querySelector('#adv-pause')?.hidden !== false);
  if (!before) return true;
  await pads.tap(slot, BUTTON.OPTIONS, 140, 350);
  return waitFor(page, () => document.querySelector('#adv-pause')?.hidden === false, { timeout: 3000 });
}

export async function waitGameRunning(page, timeout = 15000) {
  return waitFor(page, () => {
    const pre = document.querySelector('#adv-preroll');
    const t = document.querySelector('#hud-time')?.textContent || '00:00';
    return (document.body.dataset.screen === 'game') && (!pre || pre.hidden) && t !== '00:00';
  }, { timeout });
}

export async function snapShot(page, name, opts = {}) {
  return shot(page, name, { dir: SHOT_DIR, ...opts });
}
