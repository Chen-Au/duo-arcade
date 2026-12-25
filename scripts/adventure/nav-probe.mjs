// nav.js 浏览器级验证（隔离页面）：初始焦点、D-pad/摇杆方向、disabled/hidden 跳过、✕ 确认（单次）、○ 返回、长按重复、键盘导航、启用/禁用。
//   node scripts/adventure/nav-probe.mjs
import { launchEdge, openContext, startTestServer, Checks, BUTTON } from './browser.mjs';
import { installVirtualGamepads } from './virtual-gamepad.mjs';

const checks = new Checks('nav-probe');
let server, browser;

const HTML = `<!doctype html><html><head><meta charset="utf-8"><title>nav probe</title>
<style>
 body{margin:0;font-family:sans-serif} #app{display:flex;flex-direction:column;gap:10px;padding:20px;width:340px}
 button{height:44px;font-size:16px} .nav-focus{outline:4px solid #ffb84d}
</style></head><body>
<div id="app">
  <h1 style="font-size:18px">nav probe</h1>
  <button id="btn-a" data-nav data-nav-initial>入口 A</button>
  <button id="btn-b" data-nav>入口 B</button>
  <button id="btn-c" data-nav disabled>禁用 C</button>
  <button id="btn-d" data-nav>入口 D</button>
  <button id="btn-hidden" data-nav hidden>隐藏 E</button>
  <button id="btn-e" data-nav>入口 E</button>
  <button id="btn-f" data-nav>入口 F</button>
  <button id="btn-back" data-nav data-nav-back>返回</button>
</div>
<script>
  window.__clicks = [];
  for (const b of document.querySelectorAll('button')) b.addEventListener('click', () => window.__clicks.push(b.id));
</script></body></html>`;

async function focusInfo(page) {
  return page.evaluate(() => {
    const ae = document.activeElement;
    return {
      id: ae ? ae.id : null,
      tag: ae ? ae.tagName : null,
      navFocus: Array.from(document.querySelectorAll('.nav-focus')).map((e) => e.id),
      clicks: window.__clicks.slice(),
      navActive: document.documentElement.classList.contains('nav-active'),
    };
  });
}

async function waitFocus(page, id, timeout = 1500) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if ((await focusInfo(page)).id === id) return true;
    await page.waitForTimeout(25);
  }
  return false;
}

try {
  server = await startTestServer({ port: 0 });
  browser = await launchEdge();
  const context = await openContext(browser, { width: 900, height: 700 });
  const page = await context.newPage();
  const pads = await installVirtualGamepads(page, { count: 2 });
  await page.goto(`${server.baseUrl}/api/health`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async (html) => {
    document.open();
    document.write(html);
    document.close();
    await new Promise((r) => setTimeout(r, 30));
    const inputMod = await import('/adventure/input.js');
    const navMod = await import('/adventure/nav.js');
    window.__input = inputMod.createInputManager({
      mode: 'local', gameplayEnabled: false, autoPoll: true, keyboard: false, mouse: false, gamepadMenu: true,
    });
    window.__focusLog = [];
    window.__nav = navMod.createNav({
      input: window.__input,
      autoEnable: true,
      onFocus: (el) => { if (el) window.__focusLog.push(el.id); },
    });
  }, HTML);
  await pads.waitReady();
  await page.waitForTimeout(300);

  let f = await focusInfo(page);
  checks.check('初始焦点落在 data-nav-initial（#btn-a）且带 .nav-focus、html.nav-active',
    f.id === 'btn-a' && f.navFocus.includes('btn-a') && f.navActive, JSON.stringify(f));

  await pads.tap(0, BUTTON.DOWN, 70, 170);
  checks.check('D-pad ↓（虚拟手柄）→ 焦点移到 #btn-b', (await waitFocus(page, 'btn-b')), JSON.stringify(await focusInfo(page)));

  await pads.tap(0, BUTTON.DOWN, 70, 170);
  f = await focusInfo(page);
  checks.check('disabled 按钮 #btn-c 被跳过 → 焦点到 #btn-d', f.id === 'btn-d', JSON.stringify({ id: f.id, navFocus: f.navFocus }));

  await pads.setStick(0, 0, 1);
  await page.waitForTimeout(70);
  await pads.reset(0);
  await page.waitForTimeout(150);
  f = await focusInfo(page);
  checks.check('左摇杆向下（超过 0.4 阈值）越过隐藏按钮 → 焦点到 #btn-e',
    f.id === 'btn-e', JSON.stringify({ id: f.id, navFocus: f.navFocus }));

  // 回到 btn-b 并确认
  await page.evaluate(() => window.__nav.refocus());
  await page.waitForTimeout(120);
  f = await focusInfo(page);
  const initialAfterRefocus = f.id;
  await pads.tap(0, BUTTON.DOWN, 70, 150); // b
  await pads.tap(0, BUTTON.CROSS, 70, 200);
  f = await focusInfo(page);
  checks.check('✕ 确认触发按钮 click 恰好一次（onMenu 与 nav 不重复触发）',
    f.clicks.filter((c) => c === 'btn-b').length === 1, `clicks=${JSON.stringify(f.clicks)} refocus=${initialAfterRefocus}`);

  // ○ 返回：当前焦点 btn-b 不在 [data-nav-back] 内 → 触发最后一个可见 [data-nav-back]（#btn-back）
  await pads.tap(0, BUTTON.CIRCLE, 70, 220);
  f = await focusInfo(page);
  checks.check('○ 返回触发 [data-nav-back] 目标（#btn-back 被点击）', f.clicks.includes('btn-back'), `clicks=${JSON.stringify(f.clicks)} focus=${f.id}`);

  // 长按重复：从 btn-a 按住 ↓ 900ms，应移动多次（初始 350ms 延迟 + 110ms 间隔）
  await page.evaluate(() => { window.__focusLog.length = 0; window.__nav.refocus(); });
  await page.waitForTimeout(100);
  await pads.press(0, BUTTON.DOWN);
  await page.waitForTimeout(950);
  await pads.release(0, BUTTON.DOWN);
  await page.waitForTimeout(120);
  const focusLog = await page.evaluate(() => window.__focusLog.slice());
  checks.check('长按方向键自动重复（约 0.95s 内焦点移动 ≥ 3 次，跳过 disabled）',
    focusLog.length >= 3 && !focusLog.includes('btn-c') && focusLog.includes('btn-d'),
    `focusLog=${JSON.stringify(focusLog)}`);

  // 隐藏按钮永不被聚焦
  await page.evaluate(() => { window.__nav.refocus(); });
  await page.waitForTimeout(80);
  for (let i = 0; i < 7; i += 1) {
    await pads.tap(0, BUTTON.DOWN, 50, 90);
  }
  const seenHidden = await page.evaluate(() => window.__focusLog.includes('btn-hidden') || document.activeElement.id === 'btn-hidden');
  checks.check('hidden 按钮不参与导航（从未被聚焦）', seenHidden === false, `focus=${JSON.stringify((await focusInfo(page)).id)}`);

  // 键盘导航（nav.js 自带）：↑↓ + Enter + Escape
  await page.evaluate(() => { window.__clicks.length = 0; window.__focusLog.length = 0; window.__nav.refocus(); });
  await page.waitForTimeout(100);
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(120);
  const kbFocus = (await focusInfo(page)).id;
  await page.keyboard.press('Enter');
  await page.waitForTimeout(120);
  const kbClicks = (await focusInfo(page)).clicks;
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  const kbBack = (await focusInfo(page)).clicks;
  checks.check('键盘导航：ArrowDown 移动焦点，Enter 确认（单次）', kbFocus === 'btn-b' && kbClicks.filter((c) => c === 'btn-b').length === 1,
    `focus=${kbFocus} clicks=${JSON.stringify(kbClicks)}`);
  checks.check('键盘导航：Escape 触发返回目标', kbBack.includes('btn-back'), JSON.stringify(kbBack));

  // 禁用后不再响应；重新启用后恢复初始焦点
  await page.evaluate(() => { window.__nav.disable(); window.__clicks.length = 0; window.__focusLog.length = 0; });
  await page.waitForTimeout(100);
  await pads.tap(0, BUTTON.DOWN, 60, 150);
  await pads.tap(0, BUTTON.CROSS, 60, 150);
  const disabledState = await page.evaluate(() => ({
    enabled: window.__nav.isEnabled(),
    clicks: window.__clicks.slice(),
    navActive: document.documentElement.classList.contains('nav-active'),
    focusLog: window.__focusLog.slice(),
  }));
  checks.check('nav.disable() 后手柄输入被忽略（不移动、不点击、无 nav-focus）',
    disabledState.enabled === false && disabledState.clicks.length === 0 && disabledState.focusLog.length === 0,
    JSON.stringify(disabledState));
  await page.evaluate(() => { window.__nav.enable(); });
  await page.waitForTimeout(150);
  f = await focusInfo(page);
  checks.check('nav.enable() 后恢复初始焦点 #btn-a', f.id === 'btn-a', `focus=${f.id} navFocus=${JSON.stringify(f.navFocus)}`);

  // 两个手柄中只有手柄 0 驱动菜单（按规范）
  await pads.tap(1, BUTTON.DOWN, 70, 150);
  f = await focusInfo(page);
  checks.check('手柄 1 不驱动菜单焦点（只有手柄 0 / 主手柄导航）', f.id === 'btn-a', `focus=${f.id}`);

  checks.save({ focusLog });
  await browser.close();
  await server.stop();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  checks.check('nav-probe 无异常', false, err?.stack || String(err));
  checks.save({ error: String(err?.stack || err) });
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  process.exitCode = 1;
}
