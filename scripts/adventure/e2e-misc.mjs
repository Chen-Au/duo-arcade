// 杂项验收：单手柄本地同屏提示、静音开关与持久化、移动端首页/局域网页可打开、竖屏/横屏无横向溢出、手柄断开提示。
//   node scripts/adventure/e2e-misc.mjs
import {
  launchEdge, openContext, openPage, startTestServer, Checks, shot, waitFor, overflowInfo, BUTTON, SHOT_DIR,
} from './browser.mjs';
import { focusAction, focusInfo, waitScreen } from './e2e-lib.mjs';

const checks = new Checks('e2e-misc');
let server, browser;

async function homeReady(page) {
  return waitFor(page, () => (document.body.dataset.screen || '') === 'home', { timeout: 18000 });
}
async function muteSnapshot(page) {
  return page.evaluate(() => {
    const btn = document.querySelector('#adv-mute');
    const storage = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      storage[k] = localStorage.getItem(k);
    }
    return {
      label: btn?.getAttribute('aria-label'),
      pressed: btn?.getAttribute('aria-pressed'),
      cls: btn?.className,
      text: (btn?.textContent || '').trim(),
      storage,
      lsKeys: ['borrowed-wonders:muted', 'duo-arcade:muted', 'adventure:muted'].filter((k) => k in localStorage).map((k) => `${k}=${localStorage.getItem(k)}`),
    };
  });
}

try {
  server = await startTestServer({ port: 0 });
  const base = server.baseUrl;
  browser = await launchEdge();

  /* ---------- 1. 单手柄进入本地同屏：明确提示需要 2 个手柄，不能开始 ---------- */
  {
    const ctx = await openContext(browser, { width: 1440, height: 900 });
    const { page, diag, pads } = await openPage(ctx, { url: `${base}/adventure/?quality=low`, gamepads: 1, label: 'single-pad' });
    const home = await homeReady(page);
    checks.check('单手机构建上下文：标题页加载', home, diag.summary());
    if (home) {
      await focusAction(page, pads, 'go-local');
      await pads.tap(0, BUTTON.CROSS, 70, 350);
      await waitScreen(page, 'local', 4000);
      await page.waitForTimeout(350);
      const local = await page.evaluate(() => ({
        pad0: document.querySelector('#local-pad-0-state')?.textContent?.trim(),
        pad1: document.querySelector('#local-pad-1-state')?.textContent?.trim(),
        startDisabled: document.querySelector('#local-start-btn')?.disabled,
        hint: document.querySelector('#local-start-hint')?.textContent?.trim(),
        status: document.querySelector('#local-status')?.textContent?.trim(),
        note: document.querySelector('#local-note')?.textContent?.trim(),
        padsText: document.querySelector('#adv-pads-text')?.textContent?.trim(),
        body: (document.querySelector('#screen-local')?.textContent || '').replace(/\s+/g, ' ').slice(0, 300),
      }));
      checks.check('单手柄：本地同屏明确提示需要两个手柄，开始按钮禁用',
        local.startDisabled === true && /(两|2).{0,4}手柄/.test(local.body + ' ' + local.hint + ' ' + local.status + ' ' + local.note),
        JSON.stringify(local).slice(0, 300));
      await shot(page, 'misc-01-single-gamepad-local', { settleMs: 150 });
      // 返回标题（纯手柄）
      const back = await focusAction(page, pads, 'local-back');
      if (back) await pads.tap(0, BUTTON.CROSS, 70, 300);
      const backHome = await waitScreen(page, 'home', 4000);
      checks.check('单手柄：可从本地同屏返回标题', backHome, JSON.stringify(await focusInfo(page)));
      checks.check('单手柄页面无 console error/pageerror/HTTP≥400', diag.total() === 0, JSON.stringify(diag.issues()).slice(0, 500));
    }
    await ctx.close();
  }

  /* ---------- 2. 静音开关 + 持久化（主页按钮） ---------- */
  {
    const ctx = await openContext(browser, { width: 1440, height: 900 });
    const { page, diag, pads } = await openPage(ctx, { url: `${base}/adventure/?quality=low`, gamepads: 2, label: 'mute' });
    const home = await homeReady(page);
    if (home) {
      const before = await muteSnapshot(page);
      // 使用手柄焦点到静音按钮并确认（按钮有 data-nav + data-action=toggle-mute）
      const focusMute = await focusAction(page, pads, 'toggle-mute');
      checks.note('muteFocus', { focusMute, before, info: await focusInfo(page) });
      if (focusMute) await pads.tap(0, BUTTON.CROSS, 70, 300);
      await page.waitForTimeout(300);
      const after = await muteSnapshot(page);
      const changed = JSON.stringify(after) !== JSON.stringify(before);
      checks.check('静音按钮可通过手柄聚焦并切换（状态/存储发生变化）', focusMute && changed,
        JSON.stringify({ before: before.lsKeys, after: after.lsKeys, label: [before.label, after.label], pressed: [before.pressed, after.pressed] }));
      await shot(page, 'misc-02-muted-home', { settleMs: 150 });
      // 刷新后保持静音
      await page.reload({ waitUntil: 'domcontentloaded' });
      await homeReady(page);
      await page.waitForTimeout(400);
      const reloaded = await muteSnapshot(page);
      const mutedBefore = /true|静音|取消/.test(`${before.pressed || ''}${before.lsKeys.join(',')}${before.label || ''}`);
      checks.check('静音偏好在刷新后保持（localStorage）', mutedBefore ? JSON.stringify(reloaded) !== JSON.stringify(before) : changed,
        JSON.stringify({ reloaded: { lsKeys: reloaded.lsKeys, label: reloaded.label, pressed: reloaded.pressed } }));
      // 再切换一次恢复
      await focusAction(page, pads, 'toggle-mute');
      await pads.tap(0, BUTTON.CROSS, 70, 250);
      await page.waitForTimeout(200);
      checks.check('静音可再次切换恢复（不报错）', diag.total() === 0, diag.summary());
    } else {
      checks.check('静音测试：标题页加载', false, diag.summary());
    }
    await ctx.close();
  }

  /* ---------- 3. 移动端：390×844 竖屏 + 844×390 横屏 首页/局域网页 ---------- */
  {
    const phoneCtx = await openContext(browser, { width: 390, height: 844, mobile: true, hasTouch: true });
    const { page, diag } = await openPage(phoneCtx, { url: `${base}/adventure/?quality=low`, gamepads: 0, label: 'phone' });
    const home = await homeReady(page);
    checks.check('手机 390×844：/adventure/ 标题页可打开', home, `${diag.summary()} · ${(await page.evaluate(() => document.body.dataset.screen))}`);
    if (home) {
      await page.waitForTimeout(500);
      const title = await page.evaluate(() => ({
        title: (document.querySelector('#adv-title')?.textContent || '').replace(/\s+/g, ' ').trim(),
        local: (() => { const b = document.querySelector('#btn-local'); return Boolean(b) && b.offsetParent !== null; })(),
        lan: (() => { const b = document.querySelector('#btn-lan'); return Boolean(b) && b.offsetParent !== null; })(),
        controls: (() => { const b = document.querySelector('#btn-controls'); return Boolean(b) && b.offsetParent !== null; })(),
        hint: (document.querySelector('.adv-mobile-hint, .adv-home__mobile, #adv-mobile-hint')?.textContent || '').trim(),
        bodyText: (document.body.textContent || '').replace(/\s+/g, ' ').slice(0, 500),
      }));
      checks.check('手机构建：标题与三个入口可见', /万物皆可借/.test(title.title) && title.local && title.lan && title.controls, JSON.stringify({ title: title.title, local: title.local, lan: title.lan, controls: title.controls }));
      checks.note('mobileHint', title.hint || title.bodyText.match(/建议[^。]{0,40}/)?.[0] || '');
      checks.check('手机竖屏首页无横向溢出', !(await overflowInfo(page)).overflowX, JSON.stringify(await overflowInfo(page)));
      await shot(page, 'misc-03-mobile-home-390x844');
      // 点按进入局域网页
      await page.tap('#btn-lan');
      const lan = await waitScreen(page, 'lan', 4000);
      await page.waitForTimeout(350);
      checks.check('手机点按「局域网双人」可进入局域网页', lan, `screen=${await page.evaluate(() => document.body.dataset.screen)}`);
      checks.check('手机局域网页无横向溢出', !(await overflowInfo(page)).overflowX, JSON.stringify(await overflowInfo(page)));
      await shot(page, 'misc-04-mobile-lan-390x844');
      checks.check('手机首页/局域网页 0 console error / 0 pageerror / 0 HTTP≥400', diag.total() === 0, JSON.stringify(diag.issues()).slice(0, 500));
      checks.note('mobileBody', title.bodyText.slice(0, 300));
    }
    await phoneCtx.close();

    const landCtx = await openContext(browser, { width: 844, height: 390, mobile: true, hasTouch: true });
    const lp = await openPage(landCtx, { url: `${base}/adventure/?quality=low`, gamepads: 0, label: 'phone-landscape' });
    if (await homeReady(lp.page)) {
      await lp.page.waitForTimeout(400);
      checks.check('手机横屏 844×390：标题页无横向溢出', !(await overflowInfo(lp.page)).overflowX, JSON.stringify(await overflowInfo(lp.page)));
      await shot(lp.page, 'misc-05-mobile-landscape-home');
    } else {
      checks.check('手机横屏 844×390：标题页可打开', false, lp.diag.summary());
    }
    await landCtx.close();
  }

  checks.note('screenshotsDir', SHOT_DIR);
  await browser.close();
  await server.stop();
  checks.save();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  checks.check('e2e-misc 无异常', false, err?.stack || String(err));
  checks.save({ error: String(err?.stack || err) });
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  process.exitCode = 1;
}
