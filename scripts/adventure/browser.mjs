// 《万物皆可借》QA · 浏览器与服务器测试底座
// 统一：系统 Edge headless（WebGL2 走 SwiftShader）、临时测试服务器（port:0，不占 3888/3889/3947）、
// 页面诊断（console error / pageerror / HTTP>=400 / requestfailed）、截图、断言汇总。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../server/app.js';
import { installVirtualGamepads, BUTTON } from './virtual-gamepad.mjs';

export { BUTTON };
export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const SHOT_DIR = path.join(ROOT, 'screenshots', 'adventure');
export const RESULTS_DIR = path.join(ROOT, 'test-results', 'adventure');

export const EDGE_CANDIDATES = [
  process.env.EDGE,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);

export function findEdge() {
  for (const p of EDGE_CANDIDATES) if (fs.existsSync(p)) return p;
  throw new Error(`找不到系统 Edge（可用 EDGE 环境变量指定）：${EDGE_CANDIDATES.join(', ')}`);
}

export const CHROMIUM_ARGS = Object.freeze([
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--autoplay-policy=no-user-gesture-required',
  '--mute-audio',
  // WebGL2：无头/无 GPU 环境走 ANGLE SwiftShader
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--enable-webgl',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--hide-scrollbars',
]);

/** 启动系统 Edge headless。 */
export async function launchEdge({ headless = true, args = [] } = {}) {
  return chromium.launch({
    executablePath: findEdge(),
    headless,
    args: [...CHROMIUM_ARGS, ...args],
  });
}

const quietLogger = {
  log() {},
  info() {},
  warn(...a) { if (process.env.QA_VERBOSE) console.warn('[server]', ...a); },
  error(...a) { console.error('[server:error]', ...a); },
};

/**
 * 启动自己的临时测试服务器。默认 port:0（临时端口），绝不使用 3888/3889/3947。
 * saveFile:null → 内存存档，不写正式存档。
 */
export async function startTestServer({ port = 0, host = '127.0.0.1', logger = quietLogger } = {}) {
  const server = await startServer({ port, host, logger, saveFile: null });
  return {
    ...server,
    baseUrl: `http://127.0.0.1:${server.port}`,
    async stop() { await server.close(); },
  };
}

/** 页面诊断：收集 console error / pageerror / HTTP >= 400 / requestfailed。 */
export class Diagnostics {
  constructor(label = 'page') {
    this.label = label;
    this.consoleErrors = [];
    this.pageErrors = [];
    this.httpErrors = [];
    this.requestFailures = [];
    this.ignore = [
      /favicon\.ico$/,
      /net::ERR_ABORTED/,
      // 页面主动取消的请求或导航产生的 aborted 归为 requestfailed 噪声，但 console 仍会记录
    ];
  }

  attach(page) {
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const text = m.text();
      let loc = '';
      try { loc = m.location()?.url || ''; } catch { /* ignore */ }
      // 控制台错误文本常只有 "Failed to load resource..."，用 location.url 归属（如 favicon.ico）
      if (this.ignore.some((re) => re.test(text) || (loc && re.test(loc)))) return;
      this.consoleErrors.push({ text, location: m.location() });
    });
    page.on('pageerror', (e) => {
      this.pageErrors.push({ message: e.message, stack: e.stack });
    });
    page.on('response', (r) => {
      if (r.status() < 400) return;
      const url = r.url();
      if (this.ignore.some((re) => re.test(url))) return;
      this.httpErrors.push({ status: r.status(), url });
    });
    page.on('requestfailed', (r) => {
      const url = r.url();
      const err = r.failure()?.errorText || '';
      if (this.ignore.some((re) => re.test(url) || re.test(err))) return;
      this.requestFailures.push({ url, error: err });
    });
    return this;
  }

  /** 可恢复噪声：单条子串加入忽略。 */
  allow(pattern) {
    this.ignore.push(pattern instanceof RegExp ? pattern : new RegExp(pattern));
    return this;
  }

  issues() {
    return {
      consoleErrors: this.consoleErrors,
      pageErrors: this.pageErrors,
      httpErrors: this.httpErrors,
      requestFailures: this.requestFailures,
    };
  }

  total() {
    return this.consoleErrors.length + this.pageErrors.length + this.httpErrors.length + this.requestFailures.length;
  }

  summary() {
    return `${this.label}: console=${this.consoleErrors.length} pageerror=${this.pageErrors.length} http=${this.httpErrors.length} netfail=${this.requestFailures.length}`;
  }
}

/**
 * 打开页面：安装虚拟手柄（必须在 goto 之前）并挂诊断。
 * @param {import('playwright-core').Browser} browser
 * @param {{width?:number,height?:number,mobile?:boolean,hasTouch?:boolean,deviceScaleFactor?:number}} contextOptions
 */
export async function openContext(browser, {
  width = 1440,
  height = 900,
  mobile = false,
  hasTouch = false,
  deviceScaleFactor = 1,
} = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor,
    isMobile: mobile,
    hasTouch,
    locale: 'zh-CN',
  });
  return context;
}

/**
 * 新建页面（带虚拟手柄 + 诊断）。url 省略时返回空白页，之后由调用者 goto。
 * @param {import('playwright-core').Context} context
 * @param {{url?:string, gamepads?:number|null, label?:string, waitUntil?:string, contextOptions?:object, gamepadOptions?:object}} [opts]
 */
export async function openPage(context, {
  url,
  gamepads = 2,
  label = 'page',
  waitUntil = 'domcontentloaded',
  gamepadOptions = {},
} = {}) {
  const page = await context.newPage();
  const diag = new Diagnostics(label).attach(page);
  let pads = null;
  if (gamepads !== null && gamepads !== 0) {
    pads = await installVirtualGamepads(page, { count: gamepads, ...gamepadOptions });
  }
  if (url) await page.goto(url, { waitUntil });
  return { page, diag, pads };
}

/** 截图到 screenshots/adventure/<name>.png（或自定义目录）。 */
export async function shot(page, name, { dir = SHOT_DIR, fullPage = false, settleMs = 120 } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  if (settleMs) await page.waitForTimeout(settleMs);
  const file = path.join(dir, name.endsWith('.png') ? name : `${name}.png`);
  await page.screenshot({ path: file, fullPage });
  return file;
}

/** 检查器：PASS/FAIL 汇总，最后写 summary.json 并输出退出码。 */
export class Checks {
  constructor(title, { resultsDir = RESULTS_DIR } = {}) {
    this.title = title;
    this.resultsDir = resultsDir;
    this.items = [];
    this.extra = {};
    this.startedAt = new Date().toISOString();
  }

  check(name, pass, detail = '') {
    const item = { name, pass: Boolean(pass), detail: String(detail ?? '') };
    this.items.push(item);
    console.log(`${item.pass ? 'PASS' : 'FAIL'}  ${name}${item.detail ? `  — ${item.detail}` : ''}`);
    return item.pass;
  }

  note(key, value) { this.extra[key] = value; }

  get passed() { return this.items.filter((i) => i.pass).length; }
  get failed() { return this.items.length - this.passed; }

  save(extra = {}) {
    fs.mkdirSync(this.resultsDir, { recursive: true });
    const summary = {
      title: this.title,
      startedAt: this.startedAt,
      finishedAt: new Date().toISOString(),
      passed: this.passed,
      failed: this.failed,
      total: this.items.length,
      checks: this.items,
      extra: { ...this.extra, ...extra },
    };
    const safe = this.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '-');
    const file = path.join(this.resultsDir, `${safe}.json`);
    fs.writeFileSync(file, JSON.stringify(summary, null, 2));
    console.log(`\n=== ${this.title}: ${this.passed}/${this.items.length} checks passed, ${this.failed} failed · ${file} ===`);
    return summary;
  }
}

/** 等待条件并输出布尔值（不抛异常），用于验收判定。 */
export async function waitFor(page, fn, { timeout = 6000, arg = null } = {}) {
  try {
    await page.waitForFunction(fn, arg, { timeout });
    return true;
  } catch {
    return false;
  }
}

export async function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 页面是否有横向溢出（文档宽度 > 视口 + 1）。 */
export async function overflowInfo(page) {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
}

/** 记录浏览器/系统时间线，方便报告。 */
export function stamp() {
  const d = new Date();
  return d.toLocaleString('zh-CN', { hour12: false });
}
