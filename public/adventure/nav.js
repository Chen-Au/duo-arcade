// 万物皆可借 / BORROWED WONDERS · 手柄菜单焦点导航（gamepad-dev 所有）
//
// 设计目标：
//   - 用 DOM 属性驱动，不改 shell 的业务逻辑：
//       [data-nav]            显式可导航项（原生 button/a[href]/input/select/textarea/[tabindex] 自动纳入）
//       [data-nav-initial]    进入菜单时的初始焦点（值可写 CSS 选择器；不写则自己就是目标）
//       [data-nav-back]       ○ / Esc 返回/关闭 的目标（当前焦点本身/祖先带此属性时优先生效；否则取最后一个可见的）
//       [data-nav-pause]      Options 在菜单里的目标（例如暂停菜单的「继续」）
//       [data-nav-tab-left]   L1 / Q / PageUp 的目标；[data-nav-tab-right] 同理（R1 / E / PageDown）
//       [data-nav-wrap]       容器内到达边缘时循环回绕
//       [data-nav="off"] / [data-nav-skip]  不参与导航（含子树）
//       [data-nav-disabled]  或原生 disabled / aria-disabled="true" → 跳过（动态变化即时生效）
//   - 空间导航算法：按 8 向半平面 + 主轴距离 + 2.2×垂直偏移 打分；对纵向列表、横向按钮、网格键盘都稳。
//   - 焦点明显：gamepad.css 里 `.nav-active .nav-focus` 粗描边 + 放大 + 对比色；nav 会加/移除 `.nav-focus`。
//   - 与鼠标/键盘点击共存：不拦截指针事件；focusin 由 rAF 同步；键盘 Tab 保持原生。
//   - 与游戏运行互斥：
//       传入 input（recommended）：nav.setEnabled(true) → 自动 input.setGameplayEnabled(false) 并 flushMenus；
//                                  nav.setEnabled(false) → 自动 input.setGameplayEnabled(true) 并 flushEdges。
//       不传 input：菜单仍可用键盘/鼠标；手柄菜单由 nav 内置的轻量标准手柄读取器处理（只用于菜单）。
//   - 事件：document 上派发 CustomEvent('adventure:nav', { detail:{ action:'focus'|'activate'|'back'|'pause'|'tab', ... } })
//           供 shell 播 ui-move / ui-confirm / ui-back；也可用 options 的 onFocus/onActivate/onBack/onPause/onTab。

const NAV_SELECTOR = '[data-nav], button, a[href], input, select, textarea, [tabindex]';
const NATIVE_SELECTOR = 'button, a[href], input, select, textarea, [tabindex]';
const OFF_VALUES = new Set(['off', 'false', '0', 'none', 'skip']);
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';
const DEFAULT_DEADZONE = 0.2;
const MENU_REPEAT = { delayMs: 340, intervalMs: 110 };
const KEYBOARD_REPEAT_MS = 70;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

function isEditableTarget(target) {
  if (!target) return false;
  try {
    if (target.isContentEditable) return true;
    if (typeof target.closest === 'function' && target.closest(EDITABLE_SELECTOR)) return true;
  } catch {
    /* ignore */
  }
  return false;
}

function radial(x, y, dz = DEFAULT_DEADZONE) {
  const nx = Number.isFinite(Number(x)) ? Number(x) : 0;
  const ny = Number.isFinite(Number(y)) ? Number(y) : 0;
  const mag = Math.hypot(nx, ny);
  if (!(mag > dz)) return { x: 0, y: 0 };
  const m = Math.min(1, (mag - dz) / (1 - dz));
  return { x: (nx / mag) * m, y: (ny / mag) * m };
}

function buttonDown(b) {
  if (b == null) return false;
  if (typeof b === 'number') return b > 0.5;
  return !!b.pressed || (Number.isFinite(b.value) && b.value >= 0.5);
}

function readPads(navi) {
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
    if (!(gp.buttons && gp.buttons.length >= 16 && gp.axes && gp.axes.length >= 2)) continue;
    const key = Number.isInteger(gp.index) ? gp.index : i;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(gp);
  }
  return out;
}

function readPad(gp) {
  const buttons = [];
  for (let i = 0; i < 16; i += 1) buttons[i] = buttonDown(gp.buttons[i]);
  const stick = radial(gp.axes[0], gp.axes[1], DEFAULT_DEADZONE);
  let dx = Math.abs(stick.x) >= 0.4 ? stick.x : 0;
  let dy = Math.abs(stick.y) >= 0.4 ? stick.y : 0;
  if (buttons[15]) dx += 1;
  if (buttons[14]) dx -= 1;
  if (buttons[13]) dy += 1;
  if (buttons[12]) dy -= 1;
  let dir = null;
  if (dx || dy) dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
  return { index: Number.isInteger(gp.index) ? gp.index : -1, buttons, dir, raw: { x: gp.axes[0], y: gp.axes[1] } };
}

/**
 * 创建手柄菜单导航控制器。
 * @param {{
 *   input?: object,                // createInputManager() 返回值（推荐；自动联动 setGameplayEnabled/flush）
 *   root?: Element|Document|string,// 导航范围；默认 document.body（不存在则 document）
 *   coordinateGameplay?: boolean,  // 默认 true：与 input 联动
 *   initialFocus?: boolean,        // 默认 true：启用时聚焦 data-nav-initial / 第一个可导航项
 *   scrollIntoView?: boolean,      // 默认 true
 *   scrollBehavior?: 'auto'|'smooth',
 *   keyboard?: boolean,            // 默认 true
 *   gamepad?: boolean,             // 无 input 时是否启用内置菜单手柄读取（默认 true）
 *   autoEnable?: boolean,          // 默认 false
 *   gamepadDeadzone?: number,
 *   onFocus?, onActivate?, onBack?, onPause?, onTab?,
 * }} [options]
 */
export function createNav(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const doc = opts.document || (typeof document !== 'undefined' ? document : null);
  const win = opts.window || (typeof window !== 'undefined' ? window : null);
  const navi = opts.navigator || (win && win.navigator) || (typeof navigator !== 'undefined' ? navigator : null);
  const input = opts.input || null;
  const hasInput = !!(input && typeof input.getGameplay === 'function');
  const usesMenuEvents = !!(hasInput && typeof input.onMenu === 'function');

  const config = {
    coordinateGameplay: opts.coordinateGameplay !== false,
    initialFocus: opts.initialFocus !== false,
    scrollIntoView: opts.scrollIntoView !== false,
    scrollBehavior: opts.scrollBehavior === 'smooth' ? 'smooth' : 'auto',
    keyboard: opts.keyboard !== false,
    gamepad: opts.gamepad !== false,
    deadzone: clamp(Number.isFinite(Number(opts.gamepadDeadzone)) ? Number(opts.gamepadDeadzone) : DEFAULT_DEADZONE, 0.05, 0.6),
  };

  let rootEl = null;
  if (doc) {
    if (typeof opts.root === 'string') rootEl = doc.querySelector(opts.root);
    else if (opts.root && opts.root.nodeType) rootEl = opts.root;
    if (!rootEl) rootEl = doc.body || doc.documentElement || doc;
  }

  let enabled = false;
  let destroyed = false;
  let everEnabled = false;
  let rafId = 0;
  let rafActive = false;
  let current = null;
  let previousFocus = null;
  let lastRepeatAt = 0;

  // 内置手柄读取状态（仅当没有 input 或 input 没有 onMenu 时使用）
  const fallback = {
    active: false,
    prevPadIndex: null,
    prevButtons: null,
    dir: null,
    nextRepeatAt: 0,
    suppressUntilNeutral: true,
    lastMenuFrame: -1,
  };

  const callbacks = {
    focus: typeof opts.onFocus === 'function' ? opts.onFocus : null,
    activate: typeof opts.onActivate === 'function' ? opts.onActivate : null,
    back: typeof opts.onBack === 'function' ? opts.onBack : null,
    pause: typeof opts.onPause === 'function' ? opts.onPause : null,
    tab: typeof opts.onTab === 'function' ? opts.onTab : null,
  };

  /* ------------------------------ DOM 帮助 ------------------------------ */
  function rootNode() {
    return rootEl || (doc ? doc.body || doc.documentElement : null);
  }
  function rootContains(el) {
    const r = rootNode();
    if (!el || !r || el.nodeType !== 1) return false;
    try {
      if (r.nodeType === 9) return r.contains(el);
      if (r === el) return true;
      return typeof r.contains === 'function' ? r.contains(el) : false;
    } catch {
      return false;
    }
  }
  function queryAll(selector) {
    const r = rootNode();
    if (!r || typeof r.querySelectorAll !== 'function') return [];
    return Array.from(r.querySelectorAll(selector));
  }
  function navOff(el) {
    if (!el || el.nodeType !== 1) return true;
    try {
      if (el.closest('[data-nav-skip]')) return true;
      const v = el.getAttribute('data-nav');
      if (v != null && OFF_VALUES.has(String(v).trim().toLowerCase())) return true;
    } catch {
      /* ignore */
    }
    return false;
  }
  function isCandidate(el) {
    if (!el || el.nodeType !== 1) return false;
    if (navOff(el)) return false;
    const explicit = el.hasAttribute('data-nav');
    try {
      if (el.matches('input[type="hidden"]')) return false;
      if (!explicit && el.tabIndex < 0) return false;
    } catch {
      return false;
    }
    return true;
  }
  function isDisabled(el) {
    if (!el || el.nodeType !== 1) return true;
    try {
      if (el.disabled === true) return true;
      if (typeof el.matches === 'function' && el.matches(':disabled')) return true;
      if (String(el.getAttribute('aria-disabled') || '').toLowerCase() === 'true') return true;
      const nd = el.getAttribute('data-nav-disabled');
      if (nd != null && !['false', '0', 'off'].includes(String(nd).trim().toLowerCase())) return true;
    } catch {
      /* ignore */
    }
    return false;
  }
  function isVisible(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    try {
      let n = el;
      while (n && n.nodeType === 1) {
        if (n.hidden || n.inert) return false;
        if (n.getAttribute && n.getAttribute('aria-hidden') === 'true') return false;
        const cs = win && win.getComputedStyle ? win.getComputedStyle(n) : null;
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) return false;
        n = n.parentElement;
      }
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    } catch {
      return false;
    }
  }
  function isUsable(el) {
    return isCandidate(el) && !isDisabled(el) && isVisible(el);
  }
  function isNavElement(el) {
    if (!el || el.nodeType !== 1) return false;
    return el.hasAttribute('data-nav') || (() => {
      try {
        return el.matches(NATIVE_SELECTOR) && el.tabIndex >= 0;
      } catch {
        return false;
      }
    })();
  }

  function collect() {
    const r = rootNode();
    if (!r) return [];
    const out = [];
    const seen = new Set();
    const add = (el) => {
      if (!el || seen.has(el) || !isUsable(el)) return;
      seen.add(el);
      out.push(el);
    };
    if (r.nodeType === 1 && typeof r.matches === 'function') {
      try {
        if (r.matches(NAV_SELECTOR)) add(r);
      } catch {
        /* ignore */
      }
    }
    for (const el of queryAll(NAV_SELECTOR)) add(el);
    return out;
  }

  function firstItem() {
    const items = collect();
    return items[0] || null;
  }

  function findInitial() {
    const r = rootNode();
    for (const el of queryAll('[data-nav-initial]')) {
      const raw = el.getAttribute('data-nav-initial');
      const v = raw == null ? '' : raw.trim();
      if (v && !['true', '1', 'auto', 'yes'].includes(v.toLowerCase())) {
        let sel = null;
        try {
          sel = r && typeof r.querySelector === 'function' ? r.querySelector(v) : null;
          if (!sel && r && r.nodeType !== 9) sel = r.querySelector(v);
        } catch {
          sel = null;
        }
        if (!sel) {
          try {
            sel = doc && typeof doc.getElementById === 'function' ? doc.getElementById(v) : null;
          } catch {
            sel = null;
          }
        }
        if (sel && rootContains(sel) && isUsable(sel)) return sel;
      } else if (isUsable(el) && rootContains(el)) {
        return el;
      }
    }
    return null;
  }

  /* ------------------------------ 事件派发 ------------------------------ */
  function emit(action, detail) {
    const d = { action, ...detail };
    try {
      if (doc && typeof doc.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent('adventure:nav', { bubbles: true, cancelable: false, detail: d }));
      }
    } catch {
      /* ignore */
    }
    try {
      if (action === 'focus' && callbacks.focus) callbacks.focus(d.target, d.previous, d);
      else if (action === 'activate' && callbacks.activate) callbacks.activate(d.target, d);
      else if (action === 'back' && callbacks.back) callbacks.back(d.target || null, d);
      else if (action === 'pause' && callbacks.pause) callbacks.pause(d.target || null, d);
      else if (action === 'tab' && callbacks.tab) callbacks.tab(d.direction, d.target || null, d);
    } catch (err) {
      console.warn(`[adventure-nav] "${action}" callback failed:`, err && err.message ? err.message : err);
    }
  }

  /* ------------------------------ 焦点样式 / 滚动 ------------------------------ */
  function setFocusClass(el) {
    if (!doc) return;
    for (const old of Array.from(doc.querySelectorAll('.nav-focus'))) {
      if (old !== el) old.classList.remove('nav-focus');
    }
    if (el && el.nodeType === 1 && el.classList) el.classList.add('nav-focus');
  }
  function clearFocusClass() {
    if (!doc) return;
    for (const old of Array.from(doc.querySelectorAll('.nav-focus'))) old.classList.remove('nav-focus');
  }
  function scrollTo(el) {
    if (!config.scrollIntoView || !el || typeof el.scrollIntoView !== 'function') return;
    try {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: config.scrollBehavior });
    } catch {
      try {
        el.scrollIntoView(false);
      } catch {
        /* ignore */
      }
    }
  }
  function focusOn(el, { source = 'auto', direction = null, scroll = true, event = true } = {}) {
    if (!el || !isUsable(el)) return false;
    const prev = current;
    if (doc && doc.activeElement !== el) {
      try {
        el.focus({ preventScroll: true });
      } catch {
        try {
          el.focus();
        } catch {
          /* ignore */
        }
      }
      // 自定义 [data-nav] 元素（div 等）默认不可聚焦：第一次聚焦失败时补 tabindex=-1 再试。
      if (doc.activeElement !== el) {
        try {
          const naturallyFocusable = el.matches('button, a[href], input, select, textarea, [tabindex]');
          if (!naturallyFocusable && !el.hasAttribute('tabindex')) {
            el.setAttribute('tabindex', '-1');
            el.focus({ preventScroll: true });
          }
        } catch {
          /* ignore */
        }
      }
    }
    current = el;
    previousFocus = prev;
    setFocusClass(el);
    if (scroll) scrollTo(el);
    if (event) emit('focus', { target: el, previous: prev, direction, source });
    return true;
  }

  /* ------------------------------ 空间导航 ------------------------------ */
  const DIRS = {
    up: { x: 0, y: -1 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 },
  };

  function rectOf(el) {
    const r = el.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }

  function pickCandidate(items, fromEl, direction) {
    const dir = DIRS[direction];
    if (!dir || !fromEl) return null;
    const from = rectOf(fromEl);
    let best = null;
    let bestScore = Infinity;
    for (const el of items) {
      if (el === fromEl) continue;
      const r = rectOf(el);
      const dx = r.cx - from.cx;
      const dy = r.cy - from.cy;
      const primary = dx * dir.x + dy * dir.y;
      if (primary <= 4) continue;
      // 垂直方向偏移（中心线距离）；同轴对齐的候选优先
      const perp = Math.abs(dx * dir.y - dy * dir.x);
      // 对细长列表，加入少量「投影面积重叠」奖励（同一行/列优先）
      const overlap = dir.x !== 0
        ? Math.max(0, Math.min(from.bottom, r.bottom) - Math.max(from.top, r.top))
        : Math.max(0, Math.min(from.right, r.right) - Math.max(from.left, r.left));
      const span = dir.x !== 0 ? Math.max(1, Math.min(from.h, r.h)) : Math.max(1, Math.min(from.w, r.w));
      const overlapBonus = (overlap / span) * 8;
      const score = primary + perp * 2.2 - overlapBonus;
      if (score < bestScore - 0.0001) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  function nearestWrapContainer(el) {
    try {
      return el && el.closest ? el.closest('[data-nav-wrap]') : null;
    } catch {
      return null;
    }
  }

  function pickWrap(items, fromEl, direction, container) {
    const dir = DIRS[direction];
    if (!dir) return null;
    const from = rectOf(fromEl);
    let best = null;
    let bestScore = Infinity;
    for (const el of items) {
      if (el === fromEl) continue;
      if (container && !container.contains(el)) continue;
      const r = rectOf(el);
      const dx = r.cx - from.cx;
      const dy = r.cy - from.cy;
      const primary = dx * dir.x + dy * dir.y;
      if (primary >= -4) continue; // 回绕：必须来自反方向
      const perp = Math.abs(dx * dir.y - dy * dir.x);
      // 回绕时：选最靠边（反方向最远）的，再按垂直对齐程度
      const score = Math.abs(primary) + perp * 2.2;
      if (score < bestScore - 0.0001) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  function move(direction, source = 'gamepad') {
    if (destroyed || !DIRS[direction]) return false;
    const items = collect();
    if (!items.length) return false;
    let fromEl = doc && doc.activeElement && items.includes(doc.activeElement) ? doc.activeElement : current && items.includes(current) ? current : null;
    if (!fromEl) {
      const target = (config.initialFocus && findInitial()) || items[0];
      focusOn(target, { source, direction: null });
      return true;
    }
    let next = pickCandidate(items, fromEl, direction);
    if (!next) {
      const container = nearestWrapContainer(fromEl);
      if (container) next = pickWrap(items, fromEl, direction, container);
    }
    if (!next) return false;
    focusOn(next, { source, direction });
    return true;
  }

  /* ------------------------------ 确认 / 返回 / 暂停 / 页签 ------------------------------ */
  function clickTarget(el) {
    if (!el) return false;
    try {
      if (typeof el.click === 'function') {
        el.click();
        return true;
      }
      if (typeof el.dispatchEvent === 'function' && typeof MouseEvent === 'function') {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: win || null }));
        return true;
      }
    } catch (err) {
      console.warn('[adventure-nav] click failed:', err && err.message ? err.message : err);
    }
    return false;
  }

  function activate(el, source = 'gamepad') {
    if (destroyed) return false;
    let target = el || (doc && doc.activeElement) || current;
    if (!target || !isUsable(target)) {
      const fallbackTarget = (config.initialFocus && findInitial()) || firstItem();
      if (!fallbackTarget) return false;
      target = fallbackTarget;
      focusOn(target, { source, direction: null });
    } else if (doc && doc.activeElement !== target) {
      focusOn(target, { source, direction: null, event: false });
    }
    emit('activate', { target, previous: current === target ? previousFocus : current, source });
    clickTarget(target);
    return true;
  }

  function findBackTarget() {
    const ae = doc && doc.activeElement;
    if (ae && isUsable(ae)) {
      try {
        const own = ae.closest('[data-nav-back]');
        if (own && isUsable(own)) return own;
      } catch {
        /* ignore */
      }
    }
    const backs = queryAll('[data-nav-back]').filter((el) => isUsable(el));
    return backs.length ? backs[backs.length - 1] : null;
  }

  function back(source = 'gamepad') {
    if (destroyed) return false;
    const target = findBackTarget();
    if (target) {
      if (target !== (doc && doc.activeElement)) focusOn(target, { source, direction: null, event: false });
      emit('back', { target, source });
      clickTarget(target);
      return true;
    }
    emit('back', { target: null, source });
    return false;
  }

  function pauseMenu(source = 'gamepad') {
    if (destroyed) return false;
    const targets = queryAll('[data-nav-pause]').filter((el) => isUsable(el));
    const target = targets.length ? targets[0] : null;
    if (target) {
      if (doc && doc.activeElement !== target) focusOn(target, { source, direction: null, event: false });
      emit('pause', { target, source });
      clickTarget(target);
      return true;
    }
    emit('pause', { target: null, source });
    return false;
  }

  function tab(direction, source = 'gamepad') {
    if (destroyed) return false;
    const dir = direction === 'left' || direction === -1 ? -1 : 1;
    const attr = dir < 0 ? 'data-nav-tab-left' : 'data-nav-tab-right';
    const targets = queryAll(`[${attr}]`).filter((el) => isUsable(el));
    const target = targets.length ? targets[0] : null;
    emit('tab', { direction: dir, target, source });
    if (target) {
      clickTarget(target);
      return true;
    }
    return false;
  }

  /* ------------------------------ 菜单输入分发 ------------------------------ */
  function handleMenu(menu) {
    if (!enabled || destroyed || !menu) return;
    const hasAction = !!(menu.confirm || menu.back || menu.pause || menu.tabLeft || menu.tabRight);
    if (hasAction) {
      // 有动作键时忽略同一 tick 的方向（避免「按住方向 + 按 ✕」确认到相邻项）；动作优先级固定。
      if (menu.confirm) activate(null, 'gamepad');
      else if (menu.back) back('gamepad');
      else if (menu.pause) pauseMenu('gamepad');
      else if (menu.tabLeft) tab('left', 'gamepad');
      else if (menu.tabRight) tab('right', 'gamepad');
      return;
    }
    if (menu.up) move('up', 'gamepad');
    if (menu.down) move('down', 'gamepad');
    if (menu.left) move('left', 'gamepad');
    if (menu.right) move('right', 'gamepad');
  }

  // 内置手柄菜单读取（没有 input 或 input 不提供 onMenu 时）
  function pollFallbackGamepad() {
    if (!config.gamepad) return null;
    const pads = readPads(navi);
    const gp = pads[0] || null;
    const pad = gp ? readPad(gp) : null;
    const t = nowMs();
    const edge = { up: false, down: false, left: false, right: false, confirm: false, back: false, tabLeft: false, tabRight: false, pause: false };
    const dir = pad ? pad.dir : null;
    if (fallback.suppressUntilNeutral) {
      fallback.dir = dir;
      fallback.nextRepeatAt = t + MENU_REPEAT.delayMs;
      if (dir === null) fallback.suppressUntilNeutral = false;
    } else if (dir !== fallback.dir) {
      fallback.dir = dir;
      if (dir) {
        edge[dir] = true;
        fallback.nextRepeatAt = t + MENU_REPEAT.delayMs;
      }
    } else if (dir && t >= fallback.nextRepeatAt) {
      edge[dir] = true;
      fallback.nextRepeatAt = t + MENU_REPEAT.intervalMs;
    }
    const same = !!(pad && fallback.prevPadIndex === pad.index && fallback.prevButtons);
    const pressed = (i) => !!(same && pad.buttons[i] && !fallback.prevButtons[i]);
    if (pressed(0)) edge.confirm = true;
    if (pressed(1)) edge.back = true;
    if (pressed(4)) edge.tabLeft = true;
    if (pressed(5)) edge.tabRight = true;
    if (pressed(9)) edge.pause = true;
    fallback.prevPadIndex = pad ? pad.index : null;
    fallback.prevButtons = pad ? pad.buttons.slice() : null;
    return edge.confirm || edge.back || edge.tabLeft || edge.tabRight || edge.pause || edge.up || edge.down || edge.left || edge.right ? edge : null;
  }

  // input 没有 onMenu 但有 getMenu 时的兼容轮询（按 frame 去重）
  function pollInputMenu() {
    if (!input || typeof input.getMenu !== 'function') return null;
    let menu;
    try {
      menu = input.getMenu({ consumeEdges: true });
    } catch {
      return null;
    }
    if (!menu) return null;
    if (Number.isFinite(menu.frame)) {
      if (menu.frame === fallback.lastMenuFrame) return null;
      fallback.lastMenuFrame = menu.frame;
    }
    const any = menu.up || menu.down || menu.left || menu.right || menu.confirm || menu.back || menu.tabLeft || menu.tabRight || menu.pause;
    return any ? menu : null;
  }

  /* ------------------------------ 键盘 ------------------------------ */
  const KEY_ACTIONS = {
    ArrowUp: 'up',
    KeyW: 'up',
    ArrowDown: 'down',
    KeyS: 'down',
    ArrowLeft: 'left',
    KeyA: 'left',
    ArrowRight: 'right',
    KeyD: 'right',
    Enter: 'confirm',
    NumpadEnter: 'confirm',
    Space: 'confirm',
    Escape: 'back',
    Backspace: 'back',
    KeyQ: 'tabLeft',
    PageUp: 'tabLeft',
    KeyE: 'tabRight',
    PageDown: 'tabRight',
  };
  const KEY_FALLBACK = {
    ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
    ' ': 'Space', Spacebar: 'Space', Enter: 'Enter', Escape: 'Escape', Esc: 'Escape', Backspace: 'Backspace',
    w: 'KeyW', W: 'KeyW', a: 'KeyA', A: 'KeyA', s: 'KeyS', S: 'KeyS', d: 'KeyD', D: 'KeyD',
    q: 'KeyQ', Q: 'KeyQ', e: 'KeyE', E: 'KeyE', PageUp: 'PageUp', PageDown: 'PageDown',
  };

  function keyCodeOf(e) {
    if (!e) return '';
    if (typeof e.code === 'string' && e.code) return e.code;
    if (typeof e.key === 'string') return KEY_FALLBACK[e.key] || '';
    return '';
  }

  function handleKeyboard(e) {
    if (!enabled || destroyed || !config.keyboard || !e) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const code = keyCodeOf(e);
    const action = KEY_ACTIONS[code];
    if (!action) return;
    const editable = isEditableTarget(e.target);
    // 输入框中只处理 Esc 返回；方向/Enter/空格留给输入框
    if (editable && action !== 'back') return;
    try {
      e.preventDefault();
    } catch {
      /* ignore */
    }
    const isDirection = action === 'up' || action === 'down' || action === 'left' || action === 'right';
    if (e.repeat) {
      if (!isDirection) return;
      const t = nowMs();
      if (t - lastRepeatAt < KEYBOARD_REPEAT_MS) return;
      lastRepeatAt = t;
    }
    if (action === 'confirm') activate(null, 'keyboard');
    else if (action === 'back') back('keyboard');
    else if (action === 'tabLeft') tab('left', 'keyboard');
    else if (action === 'tabRight') tab('right', 'keyboard');
    else move(action, 'keyboard');
  }

  /* ------------------------------ 焦点恢复循环 ------------------------------ */
  function syncActiveFocus() {
    if (!enabled || destroyed || !doc) return;
    const ae = doc.activeElement;
    if (ae && ae !== doc.body && ae !== doc.documentElement && rootContains(ae) && isUsable(ae)) {
      current = ae;
      setFocusClass(ae);
      return;
    }
    // 当前焦点丢失 / 被隐藏 / 被禁用 / 在导航范围外：恢复到初始项或第一个可用项
    const target = (config.initialFocus && findInitial()) || firstItem();
    if (target) {
      focusOn(target, { source: 'auto', direction: null, scroll: true, event: true });
    } else {
      current = null;
      clearFocusClass();
    }
  }

  function tick() {
    rafId = 0;
    if (!rafActive || destroyed) return;
    if (enabled) {
      // 手柄菜单输入：优先 input.onMenu 事件流；否则用内置读取或兼容轮询
      if (!usesMenuEvents) {
        const edge = input && typeof input.getMenu === 'function' ? pollInputMenu() : pollFallbackGamepad();
        if (edge) handleMenu(edge);
      }
      syncActiveFocus();
    }
    if (rafActive && !destroyed && win && typeof win.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(tick);
    }
  }

  function startLoop() {
    if (rafActive || destroyed) return;
    if (!win || typeof win.requestAnimationFrame !== 'function') return;
    rafActive = true;
    rafId = win.requestAnimationFrame(tick);
  }
  function stopLoop() {
    rafActive = false;
    if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
        /* ignore */
      }
    }
    rafId = 0;
  }

  /* ------------------------------ 启用 / 关闭 ------------------------------ */
  function resetMenuInputState() {
    fallback.prevPadIndex = null;
    fallback.prevButtons = null;
    fallback.dir = null;
    fallback.nextRepeatAt = 0;
    fallback.suppressUntilNeutral = true;
    fallback.lastMenuFrame = -1;
    lastRepeatAt = 0;
  }

  function setEnabled(next) {
    const want = next !== false;
    if (destroyed || want === enabled) return;
    enabled = want;
    if (enabled) {
      everEnabled = true;
      resetMenuInputState();
      if (doc && doc.documentElement && doc.documentElement.classList) doc.documentElement.classList.add('nav-active');
      if (hasInput && config.coordinateGameplay && typeof input.setGameplayEnabled === 'function') {
        try {
          input.setGameplayEnabled(false);
        } catch {
          /* ignore */
        }
      }
      if (hasInput && typeof input.flushMenus === 'function') {
        try {
          input.flushMenus();
        } catch {
          /* ignore */
        }
      }
      if (win && typeof win.addEventListener === 'function') win.addEventListener('keydown', handleKeyboard, true);
      startLoop();
      // 立即聚焦；如果初始项还没渲染出来，rAF 里的 syncActiveFocus 会继续尝试。
      if (config.initialFocus) {
        const ae = doc && doc.activeElement;
        const activeOk = !!(ae && ae !== doc.body && ae !== doc.documentElement && rootContains(ae) && isUsable(ae) && isNavElement(ae));
        if (!activeOk) {
          const target = findInitial() || firstItem();
          if (target) focusOn(target, { source: 'auto', direction: null });
        } else {
          current = ae;
          setFocusClass(ae);
        }
      }
    } else {
      if (win && typeof win.removeEventListener === 'function') win.removeEventListener('keydown', handleKeyboard, true);
      stopLoop();
      clearFocusClass();
      if (doc && doc.documentElement && doc.documentElement.classList) doc.documentElement.classList.remove('nav-active');
      if (hasInput && config.coordinateGameplay && everEnabled && typeof input.setGameplayEnabled === 'function') {
        try {
          input.setGameplayEnabled(true);
        } catch {
          /* ignore */
        }
        if (typeof input.flushEdges === 'function') {
          try {
            input.flushEdges();
          } catch {
            /* ignore */
          }
        }
      }
    }
  }

  function refocus() {
    if (destroyed) return null;
    if (!enabled) return null;
    const target = (config.initialFocus && findInitial()) || firstItem();
    if (target) {
      focusOn(target, { source: 'auto', direction: null });
      return target;
    }
    return null;
  }

  /* ------------------------------ 订阅 input.onMenu ------------------------------ */
  let unsubscribeMenu = null;
  if (usesMenuEvents) {
    unsubscribeMenu = input.onMenu((menu) => {
      if (!enabled || destroyed) return;
      handleMenu(menu);
    });
  }

  if (opts.autoEnable === true) setEnabled(true);

  return {
    setEnabled,
    enable() {
      setEnabled(true);
    },
    disable() {
      setEnabled(false);
    },
    isEnabled() {
      return enabled;
    },
    refocus,
    move,
    activate,
    back,
    pauseMenu,
    tab,
    collect,
    getItems() {
      return collect();
    },
    getFocused() {
      return (doc && doc.activeElement) || current || null;
    },
    getRoot() {
      return rootNode();
    },
    destroy() {
      if (destroyed) return;
      if (enabled) {
        enabled = false;
        if (win && typeof win.removeEventListener === 'function') win.removeEventListener('keydown', handleKeyboard, true);
        stopLoop();
        clearFocusClass();
        if (doc && doc.documentElement && doc.documentElement.classList) doc.documentElement.classList.remove('nav-active');
      }
      destroyed = true;
      try {
        if (typeof unsubscribeMenu === 'function') unsubscribeMenu();
      } catch {
        /* ignore */
      }
      unsubscribeMenu = null;
      if (everEnabled && hasInput && config.coordinateGameplay && typeof input.setGameplayEnabled === 'function') {
        try {
          input.setGameplayEnabled(true);
        } catch {
          /* ignore */
        }
      }
    },
  };
}

/**
 * 创建并立即启用导航（等价于 createNav(opts).setEnabled(true)）。
 */
export function enableNav(options = {}) {
  const nav = createNav(options);
  nav.setEnabled(true);
  return nav;
}

export default { createNav, enableNav };
