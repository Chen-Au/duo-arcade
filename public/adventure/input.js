// 万物皆可借 / BORROWED WONDERS · 输入管理器（gamepad-dev 所有）
//
// 职责：
//   - 标准 Gamepad API（PS4 / PS5 / Xbox 等 mapping==='standard'，Chromium/Edge）：
//     左摇杆移动（径向死区 0.20 + 边缘归一化）、右摇杆视角（径向死区 0.18）、
//     标准按钮映射、热插拔、多手柄按 getGamepads() 顺序映射。
//   - 键盘 / 鼠标备用（LAN 每人一台设备；本地同屏键盘作为 P1 备用）：
//     WASD/方向键、Space 跳、E 借/予、R 切换、Q 互动、Shift+E 强制给自己、Esc 暂停、C 重置相机、
//     鼠标在 canvas 或 [data-camera-drag] 上拖动/滚轮控制相机。
//   - 提供 getGameplay(slot) / getMenu() / rumble(slot, ...) / getConnectedCount() 等接口。
//
// 模式约定（createInputManager({ mode, mySlot })）：
//   · mode:'lan'   —— 本机只控制 mySlot；使用「第一个可用手柄」+ 键鼠；getGameplay(对方 slot) 返回全 0。
//   · mode:'local' —— 本地同屏：手柄 0 → P1(slot 0)，手柄 1 → P2(slot 1)；键盘/鼠标作为 P1 备用。
//
// 轴向约定（重要，与 docs/adventure/GAMEPAD.md 一致）：
//   · getGameplay().moveX = 向右为正；moveY = 向前为正（摇杆上推 = +1）。
//   · getGameplay().cameraX = 向右为正；cameraY = 向上为正（摇杆上推 = +1）。
//   · 世界方向换算：world = forward * moveY + right * moveX，其中 forward=(cos yaw,0,sin yaw)、
//     right=(-sin yaw,0,cos yaw)。可直接用本文件导出的 worldMoveFromLocal(moveX, moveY, yaw)。
//
// 边沿（pressed 类）语义：
//   · getGameplay(slot) / getMenu() 返回的 pressed 类字段是「锁存边沿」：按下后一直为 true，
//     直到被读取一次（默认消费）或下一次 setGameplayEnabled/flush 清除；不会因为两次读取而重复触发，
//     也不会因为读取慢而丢按键（快速按下+松开会在同一帧读到 pressed + released）。
//   · 请每帧读一次；若同一帧有多个消费者，请让其中一个消费、其它使用 `{ consumeEdges:false }`，
//     或传 `{ consumeEdges:false }` 自己管理。nav.js 走的是 onMenu() 事件流，不依赖 getMenu() 锁存。
//
// 本文件顶层不访问 window/document，可在 Node 中导入纯函数（applyRadialDeadzone / worldMoveFromLocal 等）。

export const STANDARD_BUTTONS = Object.freeze({
  cross: 0,
  circle: 1,
  square: 2,
  triangle: 3,
  l1: 4,
  r1: 5,
  l2: 6,
  r2: 7,
  share: 8,
  options: 9,
  l3: 10,
  r3: 11,
  dpadUp: 12,
  dpadDown: 13,
  dpadLeft: 14,
  dpadRight: 15,
  ps: 16,
  touchpad: 17,
});

export const DEADZONE = Object.freeze({ left: 0.2, right: 0.18 });
export const MENU_REPEAT = Object.freeze({ delayMs: 350, intervalMs: 110 });
export const RUMBLE_LIMITS = Object.freeze({ minMs: 20, maxMs: 400, minIntervalMs: 45 });

// 给 shell 直接用的轻量震动预设（按 sim 事件名取用；都保持在「轻量」范围）。
export const RUMBLE_PRESETS = Object.freeze({
  land: Object.freeze({ strong: 0.32, weak: 0.18, ms: 65 }),
  borrow: Object.freeze({ strong: 0.2, weak: 0.28, ms: 75 }),
  apply: Object.freeze({ strong: 0.22, weak: 0.3, ms: 85 }),
  fizzle: Object.freeze({ strong: 0.12, weak: 0.22, ms: 55 }),
  bounce: Object.freeze({ strong: 0.28, weak: 0.14, ms: 55 }),
  goal: Object.freeze({ strong: 0.55, weak: 0.38, ms: 170 }),
  door: Object.freeze({ strong: 0.36, weak: 0.36, ms: 120 }),
  checkpoint: Object.freeze({ strong: 0.18, weak: 0.18, ms: 65 }),
  clear: Object.freeze({ strong: 0.6, weak: 0.45, ms: 260 }),
  fail: Object.freeze({ strong: 0.2, weak: 0.12, ms: 90 }),
});

const BUTTON_INDEX_TO_NAME = Object.keys(STANDARD_BUTTONS).reduce((acc, name) => {
  acc[STANDARD_BUTTONS[name]] = name;
  return acc;
}, {});

const MOVE_KEY_MAP = Object.freeze({
  KeyW: ['forward', 1],
  ArrowUp: ['forward', 1],
  KeyS: ['forward', -1],
  ArrowDown: ['forward', -1],
  KeyD: ['right', 1],
  ArrowRight: ['right', 1],
  KeyA: ['right', -1],
  ArrowLeft: ['right', -1],
});

const KEY_FALLBACK = Object.freeze({
  w: 'KeyW', W: 'KeyW', a: 'KeyA', A: 'KeyA', s: 'KeyS', S: 'KeyS', d: 'KeyD', D: 'KeyD',
  ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
  ' ': 'Space', Spacebar: 'Space', Shift: 'ShiftLeft', Escape: 'Escape', Esc: 'Escape',
  e: 'KeyE', E: 'KeyE', r: 'KeyR', R: 'KeyR', q: 'KeyQ', Q: 'KeyQ', c: 'KeyC', C: 'KeyC',
});

const GAMEPLAY_KEY_CODES = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Space', 'KeyE', 'KeyR', 'KeyQ', 'KeyC', 'Escape', 'ShiftLeft', 'ShiftRight',
]);

const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';
const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [role="button"], [data-no-camera-drag]';

const DEFAULT_CAMERA_DRAG_SELECTOR = 'canvas, [data-camera-drag]';

const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v) => clamp(num(v, 0), 0, 1);

/**
 * 径向死区 + 边缘归一化（返回原始摇杆方向：x 右为正、y 下为正，与 Gamepad API 一致）。
 * 死区内输出 0；死区外把 (mag - deadzone) / (1 - deadzone) 映射到 0..1，方向保持不变。
 * @param {number} x
 * @param {number} y
 * @param {number} [deadzone=0.2]
 * @returns {{x:number,y:number,magnitude:number}}
 */
export function applyRadialDeadzone(x, y, deadzone = DEADZONE.left) {
  const nx = num(x, 0);
  const ny = num(y, 0);
  const dz = clamp(num(deadzone, 0.2), 0, 0.95);
  const mag = Math.hypot(nx, ny);
  if (!(mag > dz) || mag === 0) return { x: 0, y: 0, magnitude: 0 };
  const magnitude = Math.min(1, (mag - dz) / (1 - dz));
  if (magnitude <= 0) return { x: 0, y: 0, magnitude: 0 };
  return { x: (nx / mag) * magnitude, y: (ny / mag) * magnitude, magnitude };
}

/**
 * 把「本地摇杆/键盘方向」换算为世界 XZ 方向（相机相对；与 ADVENTURE_BRIEF §2.2 一致）。
 * forward=(cos yaw,0,sin yaw), right=(-sin yaw,0,cos yaw)。
 * @param {number} moveX 右为正
 * @param {number} moveY 前为正
 * @param {number} yaw 相机水平朝向（弧度，默认 0 看向 +X）
 * @returns {{x:number,z:number}}
 */
export function worldMoveFromLocal(moveX, moveY, yaw = 0) {
  const mx = num(moveX, 0);
  const my = num(moveY, 0);
  const y = num(yaw, 0);
  const cos = Math.cos(y);
  const sin = Math.sin(y);
  return { x: cos * my - sin * mx, z: sin * my + cos * mx };
}

function emptyGameplay(slot, extra = {}) {
  return {
    slot,
    enabled: false,
    mode: 'lan',
    moveX: 0,
    moveY: 0,
    moveForward: 0,
    moveRight: 0,
    jumpPressed: false,
    jumpHeld: false,
    jumpReleased: false,
    abilityPressed: false,
    selfModifier: false,
    selfAbilityPressed: false,
    cyclePressed: false,
    interactPressed: false,
    pausePressed: false,
    cameraX: 0,
    cameraY: 0,
    cameraResetPressed: false,
    cameraDeltaX: 0,
    cameraDeltaY: 0,
    cameraWheel: 0,
    connectedGamepad: false,
    usingKeyboard: false,
    frame: 0,
    ...extra,
  };
}

function emptyMenu(frame = 0) {
  return {
    up: false,
    down: false,
    left: false,
    right: false,
    confirm: false,
    back: false,
    tabLeft: false,
    tabRight: false,
    pause: false,
    repeat: false,
    frame,
  };
}

/**
 * 创建输入管理器。
 * @param {{
 *   mode?: 'lan'|'local', mySlot?: 0|1,
 *   autoPoll?: boolean, keyboard?: boolean, mouse?: boolean, gamepadMenu?: boolean,
 *   rumble?: boolean, cameraDragSelector?: string,
 *   deadzoneLeft?: number, deadzoneRight?: number,
 *   menuRepeatDelayMs?: number, menuRepeatIntervalMs?: number,
 *   rumbleMinIntervalMs?: number, mouseGain?: number, mouseDecayMs?: number,
 *   onConnectionChange?: (info: {count:number, gamepads:Array, usable:number}) => void,
 *   onMenu?: (menu: object) => void,
 *   window?: Window, document?: Document, navigator?: Navigator, now?: () => number,
 * }} [options]
 */
export function createInputManager(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const win = opts.window || (typeof window !== 'undefined' ? window : null);
  const doc = opts.document || (win && win.document) || (typeof document !== 'undefined' ? document : null);
  const navi = opts.navigator || (win && win.navigator) || (typeof navigator !== 'undefined' ? navigator : null);
  const perf = (win && win.performance) || (typeof performance !== 'undefined' ? performance : null);
  const now = typeof opts.now === 'function' ? opts.now : () => (perf && typeof perf.now === 'function' ? perf.now() : Date.now());

  const cfg = {
    mode: opts.mode === 'local' ? 'local' : 'lan',
    mySlot: opts.mySlot === 1 ? 1 : 0,
    autoPoll: opts.autoPoll !== false,
    keyboard: opts.keyboard !== false,
    mouse: opts.mouse !== false,
    gamepadMenu: opts.gamepadMenu !== false,
    rumbleEnabled: opts.rumble !== false,
    cameraDragSelector: typeof opts.cameraDragSelector === 'string' && opts.cameraDragSelector.trim()
      ? opts.cameraDragSelector.trim()
      : DEFAULT_CAMERA_DRAG_SELECTOR,
    deadzoneLeft: clamp(num(opts.deadzoneLeft, DEADZONE.left), 0.05, 0.6),
    deadzoneRight: clamp(num(opts.deadzoneRight, DEADZONE.right), 0.05, 0.6),
    menuRepeatDelayMs: clamp(num(opts.menuRepeatDelayMs, MENU_REPEAT.delayMs), 120, 1200),
    menuRepeatIntervalMs: clamp(num(opts.menuRepeatIntervalMs, MENU_REPEAT.intervalMs), 50, 400),
    rumbleMinIntervalMs: clamp(num(opts.rumbleMinIntervalMs, RUMBLE_LIMITS.minIntervalMs), 0, 500),
    mouseGain: clamp(num(opts.mouseGain, 0.022), 0.002, 0.2),
    mouseDecayMs: clamp(num(opts.mouseDecayMs, 110), 20, 1000),
  };

  let destroyed = false;
  // 默认开启（单独使用 input.js 时开箱即用）；与 nav 联动时由 nav.setEnabled() 自动切换。
  let gameplayEnabled = opts.gameplayEnabled !== false;
  let frame = 0;
  let loopActive = false;
  let rafId = 0;
  let updating = false;

  /* ------------------------------ 事件 ------------------------------ */
  const listeners = new Map(); // event -> Set<fn>
  const menuListeners = new Set();
  function on(event, fn) {
    if (typeof fn !== 'function') return () => {};
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => off(event, fn);
  }
  function off(event, fn) {
    const set = listeners.get(event);
    if (set) set.delete(fn);
  }
  function emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try {
        fn(payload);
      } catch (err) {
        console.warn(`[adventure-input] "${event}" listener failed:`, err && err.message ? err.message : err);
      }
    }
  }
  function onMenu(fn) {
    if (typeof fn !== 'function') return () => {};
    menuListeners.add(fn);
    return () => menuListeners.delete(fn);
  }
  function emitMenu(menu) {
    for (const fn of Array.from(menuListeners)) {
      try {
        fn(menu);
      } catch (err) {
        console.warn('[adventure-input] menu listener failed:', err && err.message ? err.message : err);
      }
    }
  }
  if (typeof opts.onConnectionChange === 'function') on('connection', opts.onConnectionChange);
  if (typeof opts.onMenu === 'function') menuListeners.add(opts.onMenu);

  /* ------------------------------ 手柄读取 ------------------------------ */
  function rawGamepadList() {
    if (!navi || typeof navi.getGamepads !== 'function') return [];
    let list;
    try {
      list = navi.getGamepads();
    } catch {
      return [];
    }
    if (!list) return [];
    const out = [];
    const seen = new Set();
    for (let i = 0; i < list.length; i += 1) {
      const gp = list[i];
      if (!gp || gp.connected === false) continue;
      const key = Number.isInteger(gp.index) ? gp.index : i;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(gp);
    }
    return out;
  }

  function isUsablePad(gp) {
    return !!(gp && gp.connected !== false && gp.buttons && gp.buttons.length >= 16 && gp.axes && gp.axes.length >= 2);
  }

  function usablePads() {
    return rawGamepadList().filter(isUsablePad);
  }

  function describe(gamepads) {
    return gamepads.map((gp) => ({
      index: Number.isInteger(gp.index) ? gp.index : -1,
      id: typeof gp.id === 'string' ? gp.id : '',
      mapping: typeof gp.mapping === 'string' ? gp.mapping : '',
      usable: isUsablePad(gp),
    }));
  }

  function buttonState(gp, index) {
    const b = gp && gp.buttons ? gp.buttons[index] : undefined;
    if (b == null) return { pressed: false, value: 0 };
    if (typeof b === 'number') return { pressed: b > 0.5, value: clamp01(b) };
    const value = Number.isFinite(b.value) ? clamp01(b.value) : b.pressed ? 1 : 0;
    return { pressed: !!b.pressed || value >= 0.5, value };
  }

  // 一次读取同时生成「原始按钮数组 + 死区/归一化后的摇杆」。
  function readPad(gp) {
    const buttons = new Array(18).fill(false);
    const values = new Array(18).fill(0);
    for (let i = 0; i < 18; i += 1) {
      const s = buttonState(gp, i);
      buttons[i] = s.pressed;
      values[i] = s.value;
    }
    const axes = [0, 0, 0, 0];
    for (let i = 0; i < 4; i += 1) axes[i] = num(gp && gp.axes ? gp.axes[i] : 0, 0);
    return {
      index: Number.isInteger(gp && gp.index) ? gp.index : -1,
      buttons,
      values,
      rawAxes: axes,
      left: applyRadialDeadzone(axes[0], axes[1], cfg.deadzoneLeft),
      right: applyRadialDeadzone(axes[2], axes[3], cfg.deadzoneRight),
    };
  }

  function currentPads() {
    return usablePads();
  }

  // 槽位 → 手柄（LAN：本机槽位用第一个手柄；本地：槽 0→手柄0，槽 1→手柄1）
  function localSlots() {
    return cfg.mode === 'local' ? [0, 1] : [cfg.mySlot];
  }
  function padForSlot(slot, pads = currentPads()) {
    if (!localSlots().includes(slot)) return null;
    if (cfg.mode === 'local') {
      // 两只手柄：手柄 0 → P1、手柄 1 → P2（键盘/鼠标始终可作 P1 备用）。
      if (pads.length >= 2) return pads[slot] || null;
      // 单手柄 + 键盘：P1 用键盘/鼠标，唯一的手柄固定给 P2（小予）。
      if (pads.length === 1) return slot === 1 ? pads[0] : null;
      return null;
    }
    return pads[0] || null;
  }
  // 键盘 / 鼠标归属：LAN = 本机角色；本地 = P1（slot 0）
  function keyboardSlot() {
    return cfg.mode === 'local' ? 0 : cfg.mySlot;
  }

  /* ------------------------------ 连接状态 ------------------------------ */
  let connectionInfo = { count: 0, gamepads: [], usable: 0, signature: '', announced: false };
  function connectionSignature(gamepads) {
    return gamepads.map((gp) => `${gp.index}:${gp.mapping || ''}:${gp.id || ''}`).join('|');
  }
  function refreshConnection(rawList) {
    const list = rawList || rawGamepadList();
    const gamepads = describe(list);
    const usable = gamepads.filter((g) => g.usable).length;
    const signature = connectionSignature(list);
    let changed = false;
    if (signature !== connectionInfo.signature) changed = true;
    const firstAnnounce = !connectionInfo.announced;
    connectionInfo = {
      count: usable,
      gamepads,
      usable,
      signature: signature,
      announced: true,
    };
    if (changed || firstAnnounce) {
      emit('connection', { count: usable, gamepads: gamepads.slice(), initial: firstAnnounce });
    }
    return connectionInfo;
  }

  /* ------------------------------ 键盘 / 鼠标 ------------------------------ */
  const keys = new Set();
  const mouseCam = { x: 0, y: 0 };
  const rawMouse = { dx: 0, dy: 0, wheel: 0 };
  let rawMouseOwner = -1;
  let drag = null;
  let lastUpdateAt = 0;

  function isEditableTarget(target) {
    if (!target) return false;
    try {
      if (target.isContentEditable) return true;
      if (typeof target.closest === 'function' && target.closest(EDITABLE_SELECTOR)) return true;
      if (target.ownerDocument && target.ownerDocument.activeElement === target) {
        const ae = target.ownerDocument.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable)) return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  function eventCode(e) {
    if (!e) return '';
    if (typeof e.code === 'string' && e.code) return e.code;
    if (typeof e.key === 'string') return KEY_FALLBACK[e.key] || '';
    return '';
  }

  function clearKeyboardState() {
    keys.clear();
    drag = null;
    mouseCam.x = 0;
    mouseCam.y = 0;
    rawMouse.dx = 0;
    rawMouse.dy = 0;
    rawMouse.wheel = 0;
  }

  function onKeyDown(e) {
    if (destroyed || !cfg.keyboard || !gameplayEnabled) return;
    if (!e || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target)) return;
    const code = eventCode(e);
    if (!GAMEPLAY_KEY_CODES.has(code)) return;
    try {
      e.preventDefault();
    } catch {
      /* ignore */
    }
    if (e.repeat) return;
    keys.add(code);

    // 键盘动作键直接锁存边沿：不依赖下一次轮询是否正好看到按键（快速点按也不丢）。
    // 轮询里的 kbEdge 仍会兜底（长按跨帧），只是重复置位布尔锁存，不会重复触发。
    const slot = keyboardSlot();
    if (gameplayEnabled && localSlots().includes(slot)) {
      const latch = latches[slot];
      if (code === 'Space') {
        latch.jumpPressed = true;
        jumpArmed[slot] = true;
      } else if (code === 'KeyE') {
        latch.abilityPressed = true;
        if (keys.has('ShiftLeft') || keys.has('ShiftRight')) latch.selfAbilityPressed = true;
      } else if (code === 'KeyR') {
        latch.cyclePressed = true;
      } else if (code === 'KeyQ') {
        latch.interactPressed = true;
      } else if (code === 'Escape') {
        latch.pausePressed = true;
      } else if (code === 'KeyC') {
        latch.cameraResetPressed = true;
        // 回正相机时把鼠标相机的余速一并清掉，避免松手后还继续漂一点。
        mouseCam.x = 0;
        mouseCam.y = 0;
      }
    }
  }

  function onKeyUp(e) {
    if (destroyed || !cfg.keyboard) return;
    const code = eventCode(e);
    if (!code) return;
    keys.delete(code);
    // 快速点按（按下+松开都发生在两次轮询之间）也要产生 jumpReleased。
    if (code === 'Space') {
      const slot = keyboardSlot();
      if (gameplayEnabled && localSlots().includes(slot) && jumpArmed[slot]) {
        latches[slot].jumpReleased = true;
        jumpArmed[slot] = false;
      }
    }
  }

  function cameraDragAllowed(target) {
    if (!target || typeof target.closest !== 'function') return false;
    try {
      if (target.closest(INTERACTIVE_SELECTOR)) return false;
      return !!target.closest(cfg.cameraDragSelector);
    } catch {
      return false;
    }
  }

  function onPointerDown(e) {
    if (destroyed || !cfg.mouse || !gameplayEnabled) return;
    if (!e || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (!cameraDragAllowed(e.target)) return;
    drag = {
      pointerId: e.pointerId == null ? 1 : e.pointerId,
      x: num(e.clientX, 0),
      y: num(e.clientY, 0),
    };
    try {
      e.preventDefault();
    } catch {
      /* ignore */
    }
  }

  function onPointerMove(e) {
    if (destroyed || !drag || !e) return;
    if (e.pointerId != null && e.pointerId !== drag.pointerId) return;
    const x = num(e.clientX, 0);
    const y = num(e.clientY, 0);
    const dx = x - drag.x;
    const dy = y - drag.y;
    drag.x = x;
    drag.y = y;
    if (!dx && !dy) return;
    mouseCam.x = clamp(mouseCam.x + dx * cfg.mouseGain, -2.5, 2.5);
    mouseCam.y = clamp(mouseCam.y - dy * cfg.mouseGain, -2.5, 2.5);
    rawMouse.dx += dx;
    rawMouse.dy += dy;
  }

  function onPointerUp(e) {
    if (!drag || !e) return;
    if (e.pointerId != null && e.pointerId !== drag.pointerId) return;
    drag = null;
  }

  function onWheel(e) {
    if (destroyed || !cfg.mouse || !gameplayEnabled || !e) return;
    if (!cameraDragAllowed(e.target)) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dx = num(e.deltaX, 0) * unit;
    const dy = num(e.deltaY, 0) * unit;
    if (!dx && !dy) return;
    try {
      e.preventDefault();
    } catch {
      /* ignore */
    }
    // 滚轮：上下 → cameraY（上为正）；左右 → cameraX（右为正）。只是短脉冲，滚一点转一点。
    mouseCam.y = clamp(mouseCam.y - dy * 0.0018, -2.5, 2.5);
    mouseCam.x = clamp(mouseCam.x + dx * 0.0018, -2.5, 2.5);
    rawMouse.wheel += dy;
    rawMouse.dx += dx;
  }

  function onBlurWindow() {
    // 窗口失焦：清掉键盘按住与拖动，避免「卡键」。游戏手柄状态交给下一次 update 对比（会自然产生 release 边沿）。
    keys.clear();
    drag = null;
  }

  function onVisibilityChange() {
    if (!doc) return;
    if (doc.hidden) {
      keys.clear();
      drag = null;
    }
  }

  // 热插拔事件：只刷新连接状态（按键边沿交给下一次 update；有 autoPoll 时很快会跑）。
  function onGamepadEvent() {
    if (destroyed) return;
    refreshConnection();
  }

  /* ------------------------------ 手柄槽位状态 ------------------------------ */
  // 每个槽位的历史（用于边沿）：手柄与键盘分开对比，热插拔/换手柄时不产生假按键。
  function makePrev() {
    return {
      padIndex: null,
      padButtons: null,
      kb: { jump: false, ability: false, cycle: false, interact: false, pause: false, reset: false },
    };
  }
  const prevSlots = [makePrev(), makePrev()];

  // 锁存边沿（读取时消费）
  function makeGameplayLatch() {
    return {
      jumpPressed: false,
      jumpReleased: false,
      abilityPressed: false,
      selfAbilityPressed: false,
      cyclePressed: false,
      interactPressed: false,
      pausePressed: false,
      cameraResetPressed: false,
    };
  }
  const latches = [makeGameplayLatch(), makeGameplayLatch()];
  // 只有「在游戏输入启用期间真正按下过跳跃」才允许产生 jumpReleased；
  // 避免用 ✕ 确认菜单/开始游戏时仍按住的键，在进入游戏后松手被误判成一次跳跃释放。
  const jumpArmed = [false, false];

  // 最近一次 update 计算出的「连续态」（按住/摇杆/相机），供 getGameplay 使用。
  function makeContinuous() {
    return {
      moveX: 0,
      moveY: 0,
      jumpHeld: false,
      selfModifier: false,
      cameraX: 0,
      cameraY: 0,
      connectedGamepad: false,
      usingKeyboard: false,
    };
  }
  const continuous = [makeContinuous(), makeContinuous()];

  let menuLatch = {
    up: false,
    down: false,
    left: false,
    right: false,
    confirm: false,
    back: false,
    tabLeft: false,
    tabRight: false,
    pause: false,
  };
  const menuPrev = { index: null, buttons: null };
  // 每个手柄上一帧的按钮：用于允许「任意一只本地手柄」的 Options 暂停/继续
  const menuPrevByPad = new Map();
  const menuDirState = { dir: null, nextRepeatAt: 0 };
  let menuLastRepeat = false;
  // 从游戏切回菜单时，若摇杆/D-pad 还按着，先等它回中，避免菜单焦点自己乱跑。
  let menuSuppressUntilNeutral = true;

  function clearGameplayLatches() {
    latches[0] = makeGameplayLatch();
    latches[1] = makeGameplayLatch();
  }
  function clearMenuLatch() {
    menuLatch = { up: false, down: false, left: false, right: false, confirm: false, back: false, tabLeft: false, tabRight: false, pause: false };
    menuLastRepeat = false;
  }

  function resetPrevSlots() {
    prevSlots[0] = makePrev();
    prevSlots[1] = makePrev();
  }

  // 键盘逻辑态（仅针对当前键盘槽位）
  function keyboardLogical() {
    const shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
    return {
      forward: (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0),
      right: (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0),
      jump: keys.has('Space'),
      ability: keys.has('KeyE'),
      cycle: keys.has('KeyR'),
      interact: keys.has('KeyQ'),
      pause: keys.has('Escape'),
      reset: keys.has('KeyC'),
      shift,
    };
  }

  function safePlayerMove(x, y) {
    let mx = num(x, 0);
    let my = num(y, 0);
    const mag = Math.hypot(mx, my);
    if (mag > 1) {
      mx /= mag;
      my /= mag;
    }
    return [mx, my];
  }

  /* ------------------------------ 更新 ------------------------------ */
  function update() {
    if (destroyed || updating) return;
    updating = true;
    try {
      const t = now();
      const rawList = rawGamepadList();
      refreshConnection(rawList);
      const pads = rawList.filter(isUsablePad);
      const dt = lastUpdateAt ? clamp(t - lastUpdateAt, 0, 250) : 16;
      lastUpdateAt = t;

      // 鼠标相机脉冲衰减（时间常数 mouseDecayMs）
      const decay = Math.exp(-dt / cfg.mouseDecayMs);
      mouseCam.x *= decay;
      mouseCam.y *= decay;
      if (Math.abs(mouseCam.x) < 0.002) mouseCam.x = 0;
      if (Math.abs(mouseCam.y) < 0.002) mouseCam.y = 0;

      const kbSlot = keyboardSlot();
      const kbEnabled = cfg.keyboard && gameplayEnabled;
      const kb = kbEnabled ? keyboardLogical() : null;

      for (let slot = 0; slot < 2; slot += 1) {
        const local = localSlots().includes(slot);
        const gp = local ? padForSlot(slot, pads) : null;
        const padNow = gp ? readPad(gp) : null;
        const isKbSlot = local && slot === kbSlot;
        const kbNow = kb && isKbSlot ? kb : null;
        const prev = prevSlots[slot];
        const latch = latches[slot];

        const padButtons = padNow ? padNow.buttons : null;
        const samePad = !!(padNow && prev.padIndex === padNow.index && prev.padButtons);
        const p = (i) => !!(samePad && padButtons[i]);

        // 手柄 / 键盘各自的边沿
        const padEdge = {
          jump: samePad && padButtons[0] && !prev.padButtons[0],
          ability: samePad && padButtons[2] && !prev.padButtons[2],
          cycle: samePad && padButtons[3] && !prev.padButtons[3],
          interact: samePad && padButtons[1] && !prev.padButtons[1],
          pause: samePad && padButtons[9] && !prev.padButtons[9],
          reset: samePad && padButtons[11] && !prev.padButtons[11],
        };
        const kbEdge = {
          jump: !!(kbNow && kbNow.jump && !prev.kb.jump),
          ability: !!(kbNow && kbNow.ability && !prev.kb.ability),
          cycle: !!(kbNow && kbNow.cycle && !prev.kb.cycle),
          interact: !!(kbNow && kbNow.interact && !prev.kb.interact),
          pause: !!(kbNow && kbNow.pause && !prev.kb.pause),
          reset: !!(kbNow && kbNow.reset && !prev.kb.reset),
        };

        // 按住态
        const jumpHeld = !!(padNow && padNow.buttons[0]) || !!(kbNow && kbNow.jump);
        const selfModifier = !!(padNow && padNow.buttons[4]) || !!(kbNow && kbNow.shift);

        // 移动（局部坐标：x 右+，y 前+）
        let mvX = 0;
        let mvY = 0;
        if (padNow) {
          mvX += padNow.left.x;
          mvY += -padNow.left.y;
          if (padButtons[15]) mvX += 1;
          if (padButtons[14]) mvX -= 1;
          if (padButtons[12]) mvY += 1;
          if (padButtons[13]) mvY -= 1;
        }
        if (kbNow) {
          mvX += kbNow.right;
          mvY += kbNow.forward;
        }
        [mvX, mvY] = safePlayerMove(mvX, mvY);

        // 相机：右摇杆（上为正）+ 鼠标（仅键盘槽位）
        let camX = padNow ? padNow.right.x : 0;
        let camY = padNow ? -padNow.right.y : 0;
        if (isKbSlot && cfg.mouse) {
          camX += mouseCam.x;
          camY += mouseCam.y;
        }
        camX = clamp(camX, -1, 1);
        camY = clamp(camY, -1, 1);

        continuous[slot] = {
          moveX: mvX,
          moveY: mvY,
          jumpHeld,
          selfModifier,
          cameraX: camX,
          cameraY: camY,
          connectedGamepad: !!padNow,
          usingKeyboard: !!kbNow && (Math.abs(kbNow.right) + Math.abs(kbNow.forward) > 0 || kbNow.jump || kbNow.ability || kbNow.cycle || kbNow.interact || kbNow.pause || kbNow.reset || kbNow.shift),
        };

        // 只有 gameplayEnabled 时才锁存边沿；否则 prev 持续跟随当前态，重新启用时不会补发旧按键。
        if (gameplayEnabled && local) {
          if (padEdge.jump || kbEdge.jump) {
            latch.jumpPressed = true;
            jumpArmed[slot] = true;
          }
          if (!jumpHeld && jumpArmed[slot]) {
            latch.jumpReleased = true;
            jumpArmed[slot] = false;
          }
          if (padEdge.ability || kbEdge.ability) {
            latch.abilityPressed = true;
            const selfNow = !!(padEdge.ability && padNow && padNow.buttons[4]) || !!(kbEdge.ability && kbNow && kbNow.shift);
            if (selfNow) latch.selfAbilityPressed = true;
          }
          if (padEdge.cycle || kbEdge.cycle) latch.cyclePressed = true;
          if (padEdge.interact || kbEdge.interact) latch.interactPressed = true;
          if (padEdge.pause || kbEdge.pause) latch.pausePressed = true;
          if (padEdge.reset || kbEdge.reset) {
            latch.cameraResetPressed = true;
            mouseCam.x = 0;
            mouseCam.y = 0;
          }
        }

        // 记录 prev（即使未启用也更新，确保重新启用时当前按住的键不产生边沿）
        prev.padIndex = padNow ? padNow.index : null;
        prev.padButtons = padNow ? padButtons.slice() : null;
        prev.kb = kbNow
          ? { jump: kbNow.jump, ability: kbNow.ability, cycle: kbNow.cycle, interact: kbNow.interact, pause: kbNow.pause, reset: kbNow.reset }
          : { jump: false, ability: false, cycle: false, interact: false, pause: false, reset: false };
        prev.jumpHeld = jumpHeld;
      }

      // 菜单（手柄 0；键盘菜单由 nav.js 自己处理）
      if (cfg.gamepadMenu) {
        const menuPad = pads[0] ? readPad(pads[0]) : null;
        const edge = emptyMenu(frame);
        // 方向（D-pad + 左摇杆，阈值 0.4 避开漂移）
        let dir = null;
        if (menuPad) {
          let dx = 0;
          let dy = 0;
          if (Math.abs(menuPad.left.x) >= 0.4) dx += menuPad.left.x;
          if (Math.abs(menuPad.left.y) >= 0.4) dy += menuPad.left.y;
          if (menuPad.buttons[15]) dx += 1;
          if (menuPad.buttons[14]) dx -= 1;
          if (menuPad.buttons[13]) dy += 1;
          if (menuPad.buttons[12]) dy -= 1;
          if (dx || dy) dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
        }
        if (menuSuppressUntilNeutral) {
          menuDirState.dir = dir;
          menuDirState.nextRepeatAt = t + cfg.menuRepeatDelayMs;
          if (dir === null) menuSuppressUntilNeutral = false;
        } else if (dir !== menuDirState.dir) {
          menuDirState.dir = dir;
          if (dir) {
            menuDirState.nextRepeatAt = t + cfg.menuRepeatDelayMs;
            edge[dir] = true;
          }
        } else if (dir && t >= menuDirState.nextRepeatAt) {
          edge[dir] = true;
          edge.repeat = true;
          menuDirState.nextRepeatAt = t + cfg.menuRepeatIntervalMs;
        }
        // 按钮边沿（确认 ✕ / 返回 ○ / 页签 L1 R1 / Options）
        const sameMenuPad = !!(menuPad && menuPrev.index === menuPad.index && menuPrev.buttons);
        const mEdge = (i) => !!(sameMenuPad && menuPad.buttons[i] && !menuPrev.buttons[i]);
        if (mEdge(0)) edge.confirm = true;
        if (mEdge(1)) edge.back = true;
        if (mEdge(4)) edge.tabLeft = true;
        if (mEdge(5)) edge.tabRight = true;
        if (mEdge(9)) edge.pause = true;

        // 暂停/继续必须「任意一人」都能按：Options 边沿取自所有已连接手柄（本地同屏 P1/P2 均可）
        for (const gp of pads) {
          if (!gp) continue;
          const rp = readPad(gp);
          const prevButtons = menuPrevByPad.get(gp.index);
          if (prevButtons && rp.buttons[9] && !prevButtons[9]) edge.pause = true;
          menuPrevByPad.set(gp.index, rp.buttons.slice());
        }
        for (const key of Array.from(menuPrevByPad.keys())) {
          if (!pads.some((p) => p && p.index === key)) menuPrevByPad.delete(key);
        }

        menuPrev.index = menuPad ? menuPad.index : null;
        menuPrev.buttons = menuPad ? menuPad.buttons.slice() : null;

        const anyEdge = edge.up || edge.down || edge.left || edge.right || edge.confirm || edge.back || edge.tabLeft || edge.tabRight || edge.pause;
        if (anyEdge) {
          for (const k of ['up', 'down', 'left', 'right', 'confirm', 'back', 'tabLeft', 'tabRight', 'pause']) {
            if (edge[k]) menuLatch[k] = true;
          }
          menuLastRepeat = !!edge.repeat;
          edge.frame = frame;
          emitMenu(edge);
        }
      }

      frame += 1;
    } finally {
      updating = false;
    }
  }

  /* ------------------------------ 读取 ------------------------------ */
  /**
   * 读取本帧的游戏输入。边沿字段默认「读一次就消费」；连续态（摇杆、按住）持续有效。
   * @param {0|1} slot
   * @param {{consumeEdges?: boolean}} [readOpts]
   */
  function getGameplay(slot, readOpts = {}) {
    const s = slot === 1 ? 1 : 0;
    const consume = readOpts.consumeEdges !== false;
    const local = localSlots().includes(s);
    const c = continuous[s] || makeContinuous();
    const latch = latches[s];
    const kbSlot = keyboardSlot();
    const isKbSlot = s === kbSlot;
    const base = emptyGameplay(s, {
      enabled: gameplayEnabled && local,
      mode: cfg.mode,
      moveX: local ? c.moveX : 0,
      moveY: local ? c.moveY : 0,
      moveForward: local ? c.moveY : 0,
      moveRight: local ? c.moveX : 0,
      jumpHeld: local && gameplayEnabled ? c.jumpHeld : false,
      selfModifier: local && gameplayEnabled ? c.selfModifier : false,
      cameraX: local && gameplayEnabled ? c.cameraX : 0,
      cameraY: local && gameplayEnabled ? c.cameraY : 0,
      connectedGamepad: local ? c.connectedGamepad : false,
      usingKeyboard: local && gameplayEnabled ? c.usingKeyboard : false,
      frame,
    });
    if (gameplayEnabled && local) {
      base.jumpPressed = latch.jumpPressed;
      base.jumpReleased = latch.jumpReleased;
      base.abilityPressed = latch.abilityPressed;
      base.selfAbilityPressed = latch.selfAbilityPressed;
      base.cyclePressed = latch.cyclePressed;
      base.interactPressed = latch.interactPressed;
      base.pausePressed = latch.pausePressed;
      base.cameraResetPressed = latch.cameraResetPressed;
      if (isKbSlot && cfg.mouse) {
        base.cameraDeltaX = rawMouse.dx;
        base.cameraDeltaY = rawMouse.dy;
        base.cameraWheel = rawMouse.wheel;
        if (consume) {
          rawMouse.dx = 0;
          rawMouse.dy = 0;
          rawMouse.wheel = 0;
        }
      }
      if (consume) {
        latches[s] = makeGameplayLatch();
      }
    }
    return base;
  }

  /**
   * 读取菜单输入（仅手柄；键盘菜单导航由 nav.js 处理）。
   * 边沿默认读一次消费；nav.js 使用 onMenu 事件流。方向键按住会以 350ms/110ms 自动重复。
   */
  function getMenu(readOpts = {}) {
    const consume = readOpts.consumeEdges !== false;
    const out = {
      ...emptyMenu(frame),
      ...menuLatch,
      repeat: menuLastRepeat,
    };
    if (consume) clearMenuLatch();
    return out;
  }

  function flushMenus() {
    clearMenuLatch();
  }
  function flushEdges() {
    clearGameplayLatches();
    clearMenuLatch();
    jumpArmed[0] = false;
    jumpArmed[1] = false;
    rawMouse.dx = 0;
    rawMouse.dy = 0;
    rawMouse.wheel = 0;
  }

  /* ------------------------------ 启用 / 模式 ------------------------------ */
  function setGameplayEnabled(enabled) {
    const next = enabled !== false;
    if (next === gameplayEnabled) return;
    gameplayEnabled = next;
    clearGameplayLatches();
    jumpArmed[0] = false;
    jumpArmed[1] = false;
    rawMouse.dx = 0;
    rawMouse.dy = 0;
    rawMouse.wheel = 0;
    mouseCam.x = 0;
    mouseCam.y = 0;
    drag = null;
    keys.clear();
    // 重新启用时不要因为「之前按住的跳跃」补一个 release；切回菜单时方向键要等回中。
    for (const p of prevSlots) p.jumpHeld = false;
    if (!next) menuSuppressUntilNeutral = true;
    if (next && doc) {
      // 进入游戏：把焦点从菜单按钮上移开，避免 Enter/Space 误触残留按钮。
      try {
        const ae = doc.activeElement;
        if (ae && ae !== doc.body && ae !== doc.documentElement && typeof ae.blur === 'function') ae.blur();
      } catch {
        /* ignore */
      }
    }
  }
  function isGameplayEnabled() {
    return gameplayEnabled;
  }
  function setMode(mode, mySlot) {
    const nextMode = mode === 'local' ? 'local' : 'lan';
    const nextSlot = mySlot === 1 ? 1 : mySlot === 0 ? 0 : cfg.mySlot;
    if (nextMode === cfg.mode && nextSlot === cfg.mySlot) return;
    cfg.mode = nextMode;
    cfg.mySlot = nextSlot;
    resetPrevSlots();
    clearGameplayLatches();
    jumpArmed[0] = false;
    jumpArmed[1] = false;
    clearMenuLatch();
    menuPrev.index = null;
    menuPrev.buttons = null;
    menuPrevByPad.clear();
    menuDirState.dir = null;
    menuDirState.nextRepeatAt = 0;
    menuSuppressUntilNeutral = true;
    drag = null;
    keyStateReset();
  }
  function getMode() {
    return { mode: cfg.mode, mySlot: cfg.mySlot };
  }
  function keyStateReset() {
    keys.clear();
    rawMouse.dx = 0;
    rawMouse.dy = 0;
    rawMouse.wheel = 0;
  }

  /* ------------------------------ 连接数 / 原始状态 ------------------------------ */
  function getConnectedCount() {
    return usablePads().length;
  }
  function getConnectedGamepads() {
    return describe(rawGamepadList());
  }

  /**
   * 暴露原始/合并按钮状态（HUD 调试、教学提示用；不消费边沿）。基于当前 getGamepads()。
   */
  function getRawState(slot) {
    const s = slot === 1 ? 1 : 0;
    const pads = currentPads();
    const gp = padForSlot(s, pads);
    const pad = gp ? readPad(gp) : null;
    const buttons = {};
    for (let i = 0; i < 18; i += 1) buttons[BUTTON_INDEX_TO_NAME[i] || `b${i}`] = pad ? pad.buttons[i] : false;
    const kbSlot = keyboardSlot();
    const kbActive = s === kbSlot;
    const keyList = kbActive ? Array.from(keys) : [];
    return {
      slot: s,
      mode: cfg.mode,
      gamepad: pad
        ? {
            connected: true,
            index: pad.index,
            buttons,
            values: Object.fromEntries(Array.from({ length: 18 }, (_, i) => [BUTTON_INDEX_TO_NAME[i] || `b${i}`, pad.values[i]])),
            axes: {
              leftX: pad.rawAxes[0],
              leftY: pad.rawAxes[1],
              rightX: pad.rawAxes[2],
              rightY: pad.rawAxes[3],
            },
            leftStick: { ...pad.left },
            rightStick: { ...pad.right },
          }
        : { connected: false, index: null, buttons, values: {}, axes: null, leftStick: { x: 0, y: 0, magnitude: 0 }, rightStick: { x: 0, y: 0, magnitude: 0 } },
      keyboard: { active: kbActive, keys: keyList, shift: keyList.includes('ShiftLeft') || keyList.includes('ShiftRight') },
      gameplayEnabled,
      frame,
    };
  }

  /* ------------------------------ 震动 ------------------------------ */
  const lastRumbleAt = new Map();
  const RUMBLE_EFFECTS = ['dual-rumble', 'duck-rumble'];

  function rumbleParams(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    return {
      strong: clamp01(o.strong != null ? o.strong : 0.35),
      weak: clamp01(o.weak != null ? o.weak : 0.2),
      ms: clamp(Math.round(num(o.ms, 100)), RUMBLE_LIMITS.minMs, RUMBLE_LIMITS.maxMs),
    };
  }

  function resolveRumbleTarget(slot) {
    if (cfg.mode === 'lan' && slot !== cfg.mySlot) return null;
    const s = slot === 1 ? 1 : slot === 0 ? 0 : cfg.mode === 'lan' ? cfg.mySlot : 0;
    if (!localSlots().includes(s)) return null;
    return padForSlot(s, currentPads());
  }

  /**
   * 震动：轻量、节流、可关、失败安全 no-op。
   * @param {0|1} slot
   * @param {{strong?: number, weak?: number, ms?: number}} [opts]
   * @returns {boolean} 是否尝试触发了震动
   */
  function rumble(slot, opts) {
    if (destroyed || !cfg.rumbleEnabled || !win) return false;
    if (doc && doc.hidden) return false;
    const gp = resolveRumbleTarget(slot === undefined ? (cfg.mode === 'lan' ? cfg.mySlot : 0) : slot);
    if (!gp) return false;
    const actuator = gp.vibrationActuator;
    if (!actuator || typeof actuator.playEffect !== 'function') return false;
    const { strong, weak, ms } = rumbleParams(opts);
    if (strong <= 0 && weak <= 0) return stopRumble(slot);
    const t = now();
    const key = Number.isInteger(gp.index) ? gp.index : 0;
    if (t - (lastRumbleAt.get(key) || -1e9) < cfg.rumbleMinIntervalMs) return false;
    lastRumbleAt.set(key, t);
    const params = { startDelay: 0, duration: ms, strongMagnitude: strong, weakMagnitude: weak };
    const tryEffect = (i) => {
      if (i >= RUMBLE_EFFECTS.length) return;
      let result;
      try {
        result = actuator.playEffect(RUMBLE_EFFECTS[i], params);
      } catch {
        tryEffect(i + 1);
        return;
      }
      if (result === false) {
        tryEffect(i + 1);
      } else if (result && typeof result.then === 'function') {
        result.then(
          (value) => {
            if (value === false) tryEffect(i + 1);
          },
          () => tryEffect(i + 1),
        );
      }
    };
    tryEffect(0);
    return true;
  }

  function stopRumble(slot) {
    if (destroyed) return false;
    const gp = resolveRumbleTarget(slot === undefined ? (cfg.mode === 'lan' ? cfg.mySlot : 0) : slot);
    if (!gp) return false;
    const actuator = gp.vibrationActuator;
    if (!actuator) return false;
    let done = false;
    if (typeof actuator.reset === 'function') {
      try {
        actuator.reset();
        done = true;
      } catch {
        /* ignore */
      }
    }
    if (typeof actuator.playEffect === 'function') {
      for (const effect of RUMBLE_EFFECTS) {
        try {
          const r = actuator.playEffect(effect, { startDelay: 0, duration: 1, strongMagnitude: 0, weakMagnitude: 0 });
          if (r && typeof r.then === 'function') r.catch(() => {});
          if (r !== false) done = true;
        } catch {
          /* ignore */
        }
      }
    }
    return done;
  }

  function rumblePreset(slot, name) {
    const preset = RUMBLE_PRESETS[name];
    if (!preset) return false;
    return rumble(slot, preset);
  }

  function setRumbleEnabled(enabled) {
    cfg.rumbleEnabled = enabled !== false;
    if (!cfg.rumbleEnabled) stopRumble(undefined);
  }
  function isRumbleEnabled() {
    return cfg.rumbleEnabled;
  }

  /* ------------------------------ 轮询 / 生命周期 ------------------------------ */
  function loop() {
    rafId = 0;
    if (!loopActive || destroyed) return;
    update();
    if (loopActive && !destroyed && win && typeof win.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(loop);
    }
  }
  function startPolling() {
    if (destroyed || loopActive) return;
    if (!win || typeof win.requestAnimationFrame !== 'function') return;
    loopActive = true;
    rafId = win.requestAnimationFrame(loop);
  }
  function stopPolling() {
    loopActive = false;
    if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
        /* ignore */
      }
    }
    rafId = 0;
  }

  // 事件绑定
  if (win && typeof win.addEventListener === 'function') {
    if (cfg.keyboard) {
      win.addEventListener('keydown', onKeyDown, true);
      win.addEventListener('keyup', onKeyUp, true);
    }
    if (cfg.mouse) {
      win.addEventListener('pointerdown', onPointerDown, true);
      win.addEventListener('pointermove', onPointerMove, true);
      win.addEventListener('pointerup', onPointerUp, true);
      win.addEventListener('pointercancel', onPointerUp, true);
      win.addEventListener('wheel', onWheel, { capture: true, passive: false });
    }
    win.addEventListener('blur', onBlurWindow);
    win.addEventListener('gamepadconnected', onGamepadEvent);
    win.addEventListener('gamepaddisconnected', onGamepadEvent);
  }
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', onVisibilityChange);
  }

  // 自动轮询；第一次 update（或第一次连接事件）时发出初始 connection 事件（含 0 个手柄）。
  if (cfg.autoPoll) startPolling();

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopPolling();
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('keydown', onKeyDown, true);
      win.removeEventListener('keyup', onKeyUp, true);
      win.removeEventListener('pointerdown', onPointerDown, true);
      win.removeEventListener('pointermove', onPointerMove, true);
      win.removeEventListener('pointerup', onPointerUp, true);
      win.removeEventListener('pointercancel', onPointerUp, true);
      win.removeEventListener('wheel', onWheel, true);
      win.removeEventListener('blur', onBlurWindow);
      win.removeEventListener('gamepadconnected', onGamepadEvent);
      win.removeEventListener('gamepaddisconnected', onGamepadEvent);
    }
    if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibilityChange);
    clearKeyboardState();
    listeners.clear();
    menuListeners.clear();
    latches[0] = makeGameplayLatch();
    latches[1] = makeGameplayLatch();
    clearMenuLatch();
  }

  return {
    // 核心要求
    update,
    getGameplay,
    getMenu,
    rumble,
    rumblePreset,
    stopRumble,
    getConnectedCount,
    // 生命周期 / 联动
    destroy,
    startPolling,
    stopPolling,
    setMode,
    getMode,
    setGameplayEnabled,
    isGameplayEnabled,
    setRumbleEnabled,
    isRumbleEnabled,
    flushMenus,
    flushEdges,
    // 事件 / 调试 / UI
    on,
    off,
    onMenu,
    getConnectedGamepads,
    getRawState,
    // 配置只读快照
    getOptions() {
      return {
        mode: cfg.mode,
        mySlot: cfg.mySlot,
        autoPoll: cfg.autoPoll,
        keyboard: cfg.keyboard,
        mouse: cfg.mouse,
        gamepadMenu: cfg.gamepadMenu,
        deadzoneLeft: cfg.deadzoneLeft,
        deadzoneRight: cfg.deadzoneRight,
        menuRepeatDelayMs: cfg.menuRepeatDelayMs,
        menuRepeatIntervalMs: cfg.menuRepeatIntervalMs,
        rumbleMinIntervalMs: cfg.rumbleMinIntervalMs,
      };
    },
  };
}

export default { createInputManager, applyRadialDeadzone, worldMoveFromLocal, STANDARD_BUTTONS, RUMBLE_PRESETS };
