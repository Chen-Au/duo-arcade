// 《万物皆可借》QA · 虚拟手柄工具
// 用 Playwright addInitScript 在任何页面脚本之前覆盖 navigator.getGamepads()，
// 提供最多 4 个 standard-mapping 虚拟手柄（按钮/摇杆/边缘、震动记录、热插拔事件）。
//
// 快速使用：
//   import { installVirtualGamepads, BUTTON } from './virtual-gamepad.mjs';
//   const pads = await installVirtualGamepads(page, { count: 2 }); // 必须在 page.goto 之前
//   await page.goto(url);
//   await pads.press(0, BUTTON.CROSS);  await pads.wait(80);  await pads.release(0, BUTTON.CROSS);
//   await pads.setStick(0, { lx: 1, ly: 0 });
//   console.log(await pads.getVibration());       // 记录到的 playEffect 调用
//   console.log(await pads.getState());           // 页面内手柄状态快照
//
// 页面内 API（window.__QA_GAMEPADS__）：不依赖本模块也能手动驱动。
//   setStick(slot, x, y) / setAxes(slot, [lx,ly,rx,ry]) / press(slot,btn) / release(slot,btn)
//   setTrigger(slot, 6|7, value) / reset(slot) / connect(slot) / disconnect(slot)
//   getState() / getVibration() / clearVibration() / tap(slot,btn,ms)

export const BUTTON = Object.freeze({
  CROSS: 0,
  CIRCLE: 1,
  SQUARE: 2,
  TRIANGLE: 3,
  L1: 4,
  R1: 5,
  L2: 6,
  R2: 7,
  SHARE: 8,
  OPTIONS: 9,
  L3: 10,
  R3: 11,
  UP: 12,
  DOWN: 13,
  LEFT: 14,
  RIGHT: 15,
  PS: 16,
  TOUCHPAD: 17, // 简报 §5 列出的 DualSense 扩展位；真实 standard mapping 通常只有 0..16
});

export const BUTTON_NAMES = Object.freeze([
  'cross', 'circle', 'square', 'triangle', 'l1', 'r1', 'l2', 'r2', 'share', 'options',
  'l3', 'r3', 'up', 'down', 'left', 'right', 'ps', 'touchpad',
]);

/** 默认虚拟手柄数量（本地同屏需要 2 个；LAN 每页通常 1 个）。 */
export const DEFAULT_GAMEPAD_OPTIONS = Object.freeze({
  count: 2,
  ids: null,        // 可选：每个 slot 的自定义 id 数组
  emitEvents: true, // DOMContentLoaded/load 时派发 gamepadconnected，并监听 connect/disconnect
  rejectVibration: false,
  extraButtons: 1,  // 在 17 个标准按钮后追加 touchpad(17)，与简报 §5 对齐
});

/**
 * 在页面主世界执行的初始化函数（由 Playwright 序列化）。
 * 注意：此函数不能引用模块作用域的任何变量。
 * @param {{count?:number, ids?:string[]|null, emitEvents?:boolean, rejectVibration?:boolean}} opts
 */
export function virtualGamepadInit(opts = {}) {
  const o = opts || {};
  const SLOTS = 4; // 标准 GamepadList 长度
  const EXTRA_BUTTONS = Number.isInteger(o.extraButtons) ? o.extraButtons : 1;
  const BUTTON_COUNT = 17 + EXTRA_BUTTONS; // 0..16 标准 + touchpad(17)
  const DEFAULT_IDS = [
    'DualSense Wireless Controller (QA virtual 0)',
    'DualShock 4 Wireless Controller (QA virtual 1)',
    'Xbox Wireless Controller (QA virtual 2)',
    'QA Virtual Gamepad 3',
  ];
  const now = () => Math.round(performance.now() * 1000) / 1000;
  const clamp = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return Math.max(-1, Math.min(1, n));
  };
  const state = {
    version: 1,
    slots: SLOTS,
    pads: [],
    vibrationLog: [],
    inputLog: [], // 最近的操作记录（帮助定位时序问题）
    eventsEmitted: 0,
    emitEvents: o.emitEvents !== false,
  };

  function log(kind, detail) {
    try {
      state.inputLog.push({ kind, detail, at: now() });
      if (state.inputLog.length > 400) state.inputLog.splice(0, state.inputLog.length - 400);
    } catch { /* 忽略 */ }
  }

  function makeActuator(index) {
    return {
      playEffect(type, params) {
        const rec = {
          index,
          type: String(type),
          strongMagnitude: Number.isFinite(Number(params?.strongMagnitude)) ? Number(params.strongMagnitude) : null,
          weakMagnitude: Number.isFinite(Number(params?.weakMagnitude)) ? Number(params.weakMagnitude) : null,
          startDelay: Number.isFinite(Number(params?.startDelay)) ? Number(params.startDelay) : null,
          duration: Number.isFinite(Number(params?.duration)) ? Number(params.duration) : null,
          params: Object.assign({}, params || {}),
          at: now(),
        };
        state.vibrationLog.push(rec);
        if (state.vibrationLog.length > 500) state.vibrationLog.splice(0, state.vibrationLog.length - 500);
        log('vibration', rec);
        if (o.rejectVibration) return Promise.reject(new Error('QA virtual vibration rejected'));
        return Promise.resolve('complete');
      },
      reset() {
        return Promise.resolve('complete');
      },
      get effects() {
        return [];
      },
    };
  }

  function makePad(index, connected) {
    const id = (Array.isArray(o.ids) && typeof o.ids[index] === 'string' && o.ids[index])
      || DEFAULT_IDS[index]
      || `QA Virtual Gamepad ${index}`;
    const buttons = [];
    for (let i = 0; i < BUTTON_COUNT; i += 1) buttons.push({ pressed: false, touched: false, value: 0 });
    return {
      id,
      index,
      connected: Boolean(connected),
      mapping: 'standard',
      axes: [0, 0, 0, 0],
      buttons,
      timestamp: now(),
      vibrationActuator: makeActuator(index),
      hapticActuators: [],
    };
  }

  for (let i = 0; i < SLOTS; i += 1) {
    state.pads.push(makePad(i, i < (Number.isInteger(o.count) ? o.count : 2)));
  }

  function pad(slot) {
    const p = state.pads[Number(slot)];
    return p && p.connected ? p : null;
  }
  function touch(p) {
    if (p) p.timestamp = now();
  }

  function setAxes(slot, axes) {
    const p = state.pads[Number(slot)];
    if (!p) return false;
    if (Array.isArray(axes)) {
      for (let i = 0; i < 4; i += 1) p.axes[i] = clamp(axes[i] ?? 0);
    } else if (axes && typeof axes === 'object') {
      if ('lx' in axes) p.axes[0] = clamp(axes.lx);
      if ('ly' in axes) p.axes[1] = clamp(axes.ly);
      if ('rx' in axes) p.axes[2] = clamp(axes.rx);
      if ('ry' in axes) p.axes[3] = clamp(axes.ry);
      if (Array.isArray(axes.axes)) {
        for (let i = 0; i < 4; i += 1) p.axes[i] = clamp(axes.axes[i] ?? 0);
      }
    }
    touch(p);
    log('axes', { slot: Number(slot), axes: p.axes.slice() });
    return true;
  }

  function setButton(slot, index, value, pressedOverride) {
    const p = state.pads[Number(slot)];
    const b = p && p.buttons[Number(index)];
    if (!b) return false;
    const v = Math.max(0, Math.min(1, Number.isFinite(Number(value)) ? Number(value) : 0));
    b.value = v;
    // 模拟浏览器：值 > 0.5 视为按下；press()/release() 会显式写 pressed，不受此阈值影响。
    b.pressed = typeof pressedOverride === 'boolean' ? pressedOverride : v > 0.5;
    b.touched = b.pressed || v > 0;
    touch(p);
    return true;
  }

  function press(slot, index) {
    const p = state.pads[Number(slot)];
    const b = p && p.buttons[Number(index)];
    if (!b) return false;
    b.pressed = true;
    b.touched = true;
    b.value = 1;
    touch(p);
    log('press', { slot: Number(slot), index: Number(index) });
    return true;
  }

  function release(slot, index) {
    const p = state.pads[Number(slot)];
    const b = p && p.buttons[Number(index)];
    if (!b) return false;
    b.pressed = false;
    b.touched = false;
    b.value = 0;
    touch(p);
    log('release', { slot: Number(slot), index: Number(index) });
    return true;
  }

  function setTrigger(slot, index, value) {
    return setButton(slot, index, value);
  }

  function reset(slot) {
    const p = state.pads[Number(slot)];
    if (!p) return false;
    p.axes = [0, 0, 0, 0];
    for (const b of p.buttons) {
      b.pressed = false;
      b.touched = false;
      b.value = 0;
    }
    touch(p);
    log('reset', { slot: Number(slot) });
    return true;
  }

  function emit(type, p) {
    state.eventsEmitted += 1;
    try {
      const ev = new Event(type);
      // 与真实 GamepadEvent 一致：listener 读 e.gamepad
      Object.defineProperty(ev, 'gamepad', { value: p, enumerable: true });
      window.dispatchEvent(ev);
    } catch { /* 某些环境不允许定义属性，忽略 */ }
  }

  function connect(slot) {
    const p = state.pads[Number(slot)];
    if (!p) return false;
    p.connected = true;
    touch(p);
    log('connect', { slot: Number(slot) });
    if (state.emitEvents) emit('gamepadconnected', p);
    return true;
  }

  function disconnect(slot) {
    const p = state.pads[Number(slot)];
    if (!p) return false;
    p.connected = false;
    p.axes = [0, 0, 0, 0];
    for (const b of p.buttons) {
      b.pressed = false;
      b.touched = false;
      b.value = 0;
    }
    touch(p);
    log('disconnect', { slot: Number(slot) });
    if (state.emitEvents) emit('gamepaddisconnected', p);
    return true;
  }

  function getState() {
    return JSON.parse(JSON.stringify({
      pads: state.pads.map((p) => ({
        index: p.index,
        id: p.id,
        connected: p.connected,
        mapping: p.mapping,
        axes: p.axes,
        buttons: p.buttons.map((b) => ({ pressed: b.pressed, touched: b.touched, value: b.value })),
        timestamp: p.timestamp,
      })),
      vibrationLog: state.vibrationLog,
      inputLog: state.inputLog.slice(-80),
      eventsEmitted: state.eventsEmitted,
    }));
  }

  // --- 覆盖 navigator.getGamepads / webkitGetGamepads ---
  let fallbackStore = null;
  try {
    const getGamepads = function getGamepads() {
      const list = new Array(SLOTS);
      for (let i = 0; i < SLOTS; i += 1) {
        const p = state.pads[i];
        list[i] = p && p.connected ? p : null;
      }
      return list;
    };
    const define = (name, fn) => {
      try {
        Object.defineProperty(Navigator.prototype, name, { value: fn, configurable: true, writable: true });
        if (navigator[name] !== fn) {
          Object.defineProperty(navigator, name, { value: fn, configurable: true, writable: true });
        }
      } catch {
        try { navigator[name] = fn; } catch { /* 只读则放弃 */ }
      }
    };
    define('getGamepads', getGamepads);
    define('webkitGetGamepads', getGamepads);
  } catch (err) {
    fallbackStore = String(err);
  }

  const api = {
    version: 1,
    get __fallbackStore() { return fallbackStore; },
    slotCount: SLOTS,
    buttonCount: BUTTON_COUNT,
    setAxes,
    setStick(slot, x, y) { return setAxes(slot, { lx: x, ly: y }); },
    setCamera(slot, x, y) { return setAxes(slot, { rx: x, ry: y }); },
    setButton,
    setTrigger,
    press,
    release,
    tap(slot, index, ms = 80) {
      press(slot, index);
      return new Promise((resolve) => setTimeout(() => { release(slot, index); resolve(true); }, ms));
    },
    reset,
    connect,
    disconnect,
    emit,
    emitConnected,
    getState,
    getVibration(slot) {
      const list = slot === undefined || slot === null
        ? state.vibrationLog
        : state.vibrationLog.filter((v) => v.index === Number(slot));
      return JSON.parse(JSON.stringify(list));
    },
    clearVibration() { state.vibrationLog.length = 0; return true; },
    clearInputLog() { state.inputLog.length = 0; return true; },
    // 测试页内直接读手柄的便捷方法（真实输入管理器不依赖它）
    _pads: () => state.pads,
  };
  try {
    Object.defineProperty(window, '__QA_GAMEPADS__', { value: api, configurable: true });
  } catch {
    window.__QA_GAMEPADS__ = api;
  }

  function emitConnected() {
    for (const p of state.pads) {
      if (p.connected) emit('gamepadconnected', p);
    }
  }

  if (state.emitEvents) {
    // 只派发一次（与真实浏览器一致）：DOMContentLoaded 时模块脚本已执行完。
    // 若页面在更晚才创建输入管理器，应轮询 getGamepads()，或显式调用 emitConnected()。
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', emitConnected, { once: true });
    } else {
      emitConnected();
    }
  }
}

/**
 * 在 page.goto(...) 之前调用。可重复调用（会重新 addInitScript）。
 * @param {import('playwright-core').Page} page
 * @param {Partial<typeof DEFAULT_GAMEPAD_OPTIONS>} [options]
 */
export async function installVirtualGamepads(page, options = {}) {
  const opts = { ...DEFAULT_GAMEPAD_OPTIONS, ...options };
  await page.addInitScript(virtualGamepadInit, opts);
  return new VirtualGamepadClient(page);
}

/** Node 侧驱动封装：每个方法都是一次 page.evaluate。 */
export class VirtualGamepadClient {
  constructor(page) {
    this.page = page;
    this.opts = null;
  }

  async waitReady(timeout = 8000) {
    await this.page.waitForFunction(() => Boolean(window.__QA_GAMEPADS__), null, { timeout });
    return true;
  }

  async _call(method, ...args) {
    // 多页面 E2E 中，后台标签的 rAF 会被浏览器节流；操作虚拟手柄前把该页带到前台。
    // 真实双设备游玩不会遇到这个问题；这只是测试底座让多页各自可靠轮询。
    if (method !== 'getState' && method !== 'getVibration') {
      try { await this.page.bringToFront(); } catch { /* ignore */ }
      // 切到前台后给它一两帧恢复 rAF 轮询，再改手柄状态（多页 E2E 才稳定；真实游玩无此问题）。
      try { await this.page.waitForTimeout(50); } catch { /* ignore */ }
    }
    return this.page.evaluate(([m, a]) => {
      const api = window.__QA_GAMEPADS__;
      if (!api) throw new Error('QA virtual gamepads not installed');
      if (typeof api[m] !== 'function') throw new Error(`QA virtual gamepads: no method ${m}`);
      return api[m](...a);
    }, [method, args]);
  }

  async press(slot, index) { return this._call('press', slot, index); }
  async release(slot, index) { return this._call('release', slot, index); }
  async tap(slot, index, holdMs = 80, settleMs = 80) {
    await this.press(slot, index);
    await this.wait(holdMs);
    await this.release(slot, index);
    if (settleMs) await this.wait(settleMs);
  }
  async setButton(slot, index, value) { return this._call('setButton', slot, index, value); }
  async setTrigger(slot, index, value) { return this._call('setTrigger', slot, index, value); }
  async setStick(slot, x, y) { return this._call('setStick', slot, x, y); }
  async setCamera(slot, x, y) { return this._call('setCamera', slot, x, y); }
  async setAxes(slot, axes) { return this._call('setAxes', slot, axes); }
  async reset(slot) { return this._call('reset', slot); }
  async connect(slot) { return this._call('connect', slot); }
  async disconnect(slot) { return this._call('disconnect', slot); }
  async getState() { return this._call('getState'); }
  async getVibration(slot) { return this._call('getVibration', slot); }
  async clearVibration() { return this._call('clearVibration'); }
  async wait(ms) { await this.page.waitForTimeout(ms); }

  /** 按住方向键/摇杆一段时间后松开。stick: {lx, ly} 或方向名 'up'|'down'|'left'|'right' */
  async holdStick(slot, stick, ms = 300) {
    const map = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
    const v = typeof stick === 'string' ? map[stick] : [stick.lx || 0, stick.ly || 0];
    await this.setStick(slot, v[0], v[1]);
    await this.wait(ms);
    await this.reset(slot);
  }

  /** 组合键：先按住 modifiers 里的按钮，再点一下最后一个按钮，最后反向松开。 */
  async chord(slot, buttons, holdMs = 90, settleMs = 80) {
    if (!buttons.length) return;
    for (const b of buttons.slice(0, -1)) await this.press(slot, b);
    await this.wait(40);
    await this.tap(slot, buttons[buttons.length - 1], holdMs, settleMs);
    for (const b of buttons.slice(0, -1).reverse()) await this.release(slot, b);
  }
}

/** 供页面内手动测试：返回 init 脚本字符串（几乎不用，addInitScript 直接传函数即可）。 */
export function virtualGamepadInitSource(options = {}) {
  return `(${virtualGamepadInit.toString()})(${JSON.stringify({ ...DEFAULT_GAMEPAD_OPTIONS, ...options })});`;
}
