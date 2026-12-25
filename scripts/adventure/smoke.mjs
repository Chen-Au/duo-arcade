// 快速冒烟：/adventure/ 当前是否可加载、首页 DOM/诊断/截图。
//   node scripts/adventure/smoke.mjs
import { launchEdge, openContext, openPage, startTestServer, Checks, shot, RESULTS_DIR, waitFor, overflowInfo } from './browser.mjs';
import fs from 'node:fs';

const checks = new Checks('smoke');
const outDir = RESULTS_DIR;
fs.mkdirSync(outDir, { recursive: true });
let server; let browser;
try {
  server = await startTestServer({ port: 0 });
  const base = server.baseUrl;
  console.log('smoke server:', base);
  const head = await fetch(`${base}/adventure/`);
  checks.check('/adventure/ 返回 200', head.status === 200, `HTTP ${head.status}`);
  if (head.status !== 200) {
    checks.save({ base, note: 'entry not ready' });
    await server.stop();
    process.exit(0);
  }
  for (const f of ['shell.js', 'input.js', 'nav.js', 'game.js', 'session.js', 'shell.css', 'audio.js', 'shared/levels.js', 'render/renderer.js']) {
    const r = await fetch(`${base}/adventure/${f}`);
    checks.note(`asset:${f}`, { status: r.status, bytes: (await r.text()).length });
    console.log(`asset ${f}: HTTP ${r.status} ${r.headers.get('content-type') || ''}`);
  }
  browser = await launchEdge();
  const ctx = await openContext(browser, { width: 1440, height: 900 });
  const { page, diag, pads } = await openPage(ctx, { url: `${base}/adventure/?quality=low`, gamepads: 2, label: 'smoke' });
  await page.waitForTimeout(2500);
  checks.check('页面有可见画面（body 非空）', await page.evaluate(() => document.body.innerText.trim().length > 0),
    (await page.evaluate(() => document.body.innerText.trim().slice(0, 80))).replace(/\n/g, ' '));
  checks.check('UI 诊断无 console error / pageerror / http>=400', diag.total() === 0,
    JSON.stringify(diag.issues()).slice(0, 800));
  checks.check('无横向溢出（1440×900）', !(await overflowInfo(page)).overflowX, JSON.stringify(await overflowInfo(page)));
  await shot(page, 'smoke-home', { dir: outDir });
  checks.note('bodyScreen', await page.evaluate(() => document.body.dataset.screen || null));
  checks.note('diag', diag.issues());
  checks.save({ base });
  await browser.close();
  await server.stop();
} catch (err) {
  checks.check('smoke 无异常', false, err?.stack || String(err));
  checks.save({ error: String(err?.stack || err) });
  if (browser) await browser.close().catch(() => {});
  if (server) await server.stop().catch(() => {});
  process.exitCode = 1;
}
