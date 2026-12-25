// 万物皆可借 / BORROWED WONDERS · 独立冒险壳层（标题 / 大厅 / 局域网 / 本地同屏 / 暂停 / 结算）
// ---------------------------------------------------------------------------
// 归属：shell owner（本文件只写壳层 UI、状态机与集成；不改 input.js / nav.js / gamepad.css / render/** /
//       shared/** / audio.js / server/**）。
// 依赖（全部动态、按文件是否存在懒加载；缺失时页面仍可打开）：
//   ./input.js（手柄/键鼠）、./nav.js（菜单焦点）、./ps-glyphs.js（PS 图标）、./audio.js（音频）
//   ./render/renderer.js（3D；未就绪时 game.js 退回 2D 占位视图）、./shared/sim.js（本地权威模拟）
//   ./session.js（房间协议）、./game.js（游戏控制器）
// 状态机（screen）：boot → home ⇄ lan(entry/join/room) / local / controls；game（prelude → playing/minigame
//   → paused* → ending → result）→ 回 home / lan room；`?room=CODE` 自动加入，失败回到 join 视图重试。
// 测试钩子：仅 `?test=1` 暴露 window.__adventureTest（见 docs/adventure/SHELL.md）。
// 详见 docs/adventure/SHELL.md。
// ---------------------------------------------------------------------------

import {
  GAME_ID,
  CHARACTERS,
  CODE_ALPHABET,
  cleanCode,
  readStoredSession,
  createLanSession,
  fetchLanInfo,
} from './session.js';
import { createGameController, createAdventureRenderer, importAdventureModule, resolveQuality } from './game.js';

const PARAMS = new URLSearchParams(location.search);
const TEST_MODE = PARAMS.get('test') === '1';
// GitHub Pages 等纯静态托管：只开放「本地同屏」，不发起联机/服务器请求。
// 由静态站点构建时在 index.html 里注入 window.__ADVENTURE_STATIC__ = true；正常 Node 版本不受影响。
const STATIC_SITE = (() => {
  try { return window.__ADVENTURE_STATIC__ === true; } catch { return false; }
})();
const URL_ROOM = cleanCode(PARAMS.get('room') || '');
const ROOM_CODE_RE = /^[A-Z0-9]{4}$/;
const ACT_CN = ['零', '一', '二', '三', '四', '五', '六'];
const ACT_FALLBACK = [
  { no: 1, title: '打烊后的借物铺', en: 'AFTER HOURS', subtitle: '借一点浮力，把打烊的铺子重新点亮。', theme: 'shop' },
  { no: 2, title: '浮空夜市', en: 'THE FLOATING MARKET', subtitle: '把弹力踩成节拍，让冰桥滑进缺口。', theme: 'market' },
  { no: 3, title: '星光钟楼', en: 'THE STAR CLOCKTOWER', subtitle: '把四种物性还给四盏星灯，把星光还给吸吸。', theme: 'tower' },
];
const PROP_KEYS = ['float', 'bounce', 'slick', 'magnet'];
const PROP_FALLBACK = {
  float: { name: '浮力', en: 'FLOAT', color: '#7fe3ff', glow: '#b8f2ff', desc: '身体变轻，按住跳跃可滑翔；让云桥浮起来。' },
  bounce: { name: '弹力', en: 'BOUNCE', color: '#ffb84d', glow: '#ffe0a3', desc: '跳得更高，按住跳跃落地自动弹起；让弹跳板把你弹高。' },
  slick: { name: '滑力', en: 'SLICK', color: '#9fe8c8', glow: '#d6fff0', desc: '脚下打滑停不下来；让冰块沿轨道滑到位。' },
  magnet: { name: '磁力', en: 'MAGNET', color: '#c9a2ff', glow: '#ead9ff', desc: '被磁力锚点拉过去；让金属星飞向磁座。' },
};
const SCREEN_IDS = ['home', 'lan', 'local', 'controls', 'game'];

/* ========================================================================== *
 * 状态
 * ========================================================================== */
const S = {
  screen: 'boot',
  mode: null, // 'lan' | 'local' | null
  mySlot: 0,
  lanView: 'entry', // 'entry' | 'join' | 'room'
  room: null,
  inRoom: false,
  session: null,
  controller: null,
  renderer: null,
  rendererFallback: false,
  rendererError: '',
  localSim: null,
  latestSnap: null,
  latestResult: null,
  pendingState: null,
  pendingEvents: [],
  lastStartPayload: null,
  startedAt: 0,
  gameToken: 0,
  preRollTimers: [],
  actCardTimer: 0,
  hudToastTimer: 0,
  bootTimer: 0,
  bootResolved: false,
  resultShown: false,
  pauseConfirm: null,
  modalOpen: false,
  joinCode: '',
  joinError: '',
  joinBusy: false,
  busy: {},
  input: null,
  nav: null,
  audio: null,
  ps: null,
  mod: { input: null, nav: null, ps: null, audio: null, props: null, levels: null, sim: null },
  levels: null,
  props: PROP_FALLBACK,
  padInfos: [],
  padCount: 0,
  quality: 'high',
  testMode: TEST_MODE,
  hadStoredSession: false,
  returningTo: 'home',
  muted: false,
  lanInfo: null,
  lastCanStart: false,
  lastHudSig: { players: '', bag: '', prompts: '', hint: '', mini: '' },
  actCardSeen: null,
  everConnected: false,
  wasDisconnected: false,
  leaving: false,
  quitRequested: false,
  rematchPending: false,
  connected: false,
  initialized: false,
  lastPadText: '',
  fatalMode: null,
};

/* ========================================================================== *
 * 小工具
 * ========================================================================== */
function $(id) {
  return document.getElementById(id);
}
function qs(sel, root) {
  try {
    return (root || document).querySelector(sel);
  } catch {
    return null;
  }
}
function qsa(sel, root) {
  try {
    return Array.from((root || document).querySelectorAll(sel));
  } catch {
    return [];
  }
}
function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function fmtTime(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function isTypingTarget(target) {
  try {
    return Boolean(target && target.closest && target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
  } catch {
    return false;
  }
}
function propOf(key) {
  return S.props[key] || PROP_FALLBACK[key] || { name: key, en: String(key || '').toUpperCase(), color: '#ffd27a', glow: '#ffe6b0', desc: '' };
}
function actMeta(snapOrIdx) {
  let idx = 0;
  if (typeof snapOrIdx === 'number') idx = snapOrIdx;
  else if (snapOrIdx && typeof snapOrIdx === 'object') idx = Number.isFinite(Number(snapOrIdx.act)) ? Number(snapOrIdx.act) : 0;
  const act = S.levels?.ACTS?.[idx] || null;
  const fb = ACT_FALLBACK[idx] || ACT_FALLBACK[0];
  const name = snapOrIdx && snapOrIdx.actName ? snapOrIdx.actName : act?.title || fb.title;
  return {
    idx,
    no: act?.no ?? fb.no ?? idx + 1,
    title: name,
    en: act?.en || fb.en,
    subtitle: act?.subtitle || fb.subtitle || '',
    theme: snapOrIdx && snapOrIdx.theme ? snapOrIdx.theme : act?.theme || fb.theme,
  };
}

/* ========================================================================== *
 * 声音
 * ========================================================================== */
function uiSfx(name, gain = 0.45) {
  if (!S.audio || typeof S.audio.sfx !== 'function') return;
  try {
    S.audio.sfx(name, { gain });
  } catch {
    /* ignore */
  }
}
function unlockAudio() {
  try {
    S.audio?.unlock?.();
  } catch {
    /* ignore */
  }
}
function setScene(scene) {
  if (!S.audio || typeof S.audio.setScene !== 'function') return;
  try {
    S.audio.setScene(scene);
  } catch {
    /* ignore */
  }
}
function refreshMuteUI() {
  let muted = S.muted;
  try {
    if (S.audio && typeof S.audio.isMuted === 'function') muted = Boolean(S.audio.isMuted());
  } catch {
    /* ignore */
  }
  S.muted = Boolean(muted);
  for (const btn of [$('adv-mute'), $('hud-mute')]) {
    if (!btn) continue;
    btn.classList.toggle('is-muted', S.muted);
    btn.setAttribute('aria-pressed', S.muted ? 'true' : 'false');
    btn.setAttribute('aria-label', S.muted ? '取消静音' : '静音');
    btn.setAttribute('title', S.muted ? '取消静音 (M)' : '静音 (M)');
  }
  for (const label of qsa('[data-mute-label]')) label.textContent = S.muted ? '取消静音' : '静音';
}
function toggleMute() {
  unlockAudio();
  try {
    if (S.audio && typeof S.audio.toggleMuted === 'function') S.audio.toggleMuted();
    else S.muted = !S.muted;
  } catch {
    S.muted = !S.muted;
  }
  refreshMuteUI();
  toast(S.muted ? '已静音 · 按 M 或点喇叭恢复' : '声音已开启', { tone: 'info', short: true });
  uiSfx('ui-toggle', 0.4);
  return S.muted;
}
function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.();
  } catch {
    /* ignore */
  }
}

/* ========================================================================== *
 * Toast
 * ========================================================================== */
function toast(text, opts = {}) {
  if (!text) return;
  const wrap = $('adv-toasts');
  if (!wrap) return;
  const node = document.createElement('div');
  node.className = `adv-toast${opts.tone ? ` adv-toast--${opts.tone}` : ''}`;
  node.textContent = String(text);
  wrap.appendChild(node);
  while (wrap.children.length > 3) wrap.firstElementChild.remove();
  const ttl = opts.short ? 1900 : opts.duration || 3200;
  setTimeout(() => {
    node.classList.add('is-out');
    setTimeout(() => node.remove(), 340);
  }, ttl);
}
function hudToast(text, tone = 'gold', duration = 2000) {
  const box = $('hud-toast');
  if (!box) return;
  box.textContent = text;
  box.dataset.tone = tone;
  box.hidden = false;
  box.classList.remove('is-show');
  void box.offsetWidth;
  box.classList.add('is-show');
  clearTimeout(S.hudToastTimer);
  S.hudToastTimer = setTimeout(() => {
    box.hidden = true;
    box.classList.remove('is-show');
  }, duration);
}

/* ========================================================================== *
 * PS 图标升级（ps-glyphs.js 存在时把 .pskey 渲染成几何图标）
 * ========================================================================== */
const KEY_SPEC = {
  'pskey--cross': 'cross',
  'pskey--circle': 'circle',
  'pskey--square': 'square',
  'pskey--triangle': 'triangle',
  'pskey--options': 'options',
  'pskey--l1': 'l1',
  'pskey--r3': 'r3',
  'pskey--dpad': 'dpad',
};
function upgradeKeyGlyphs(root) {
  if (!S.ps || typeof S.ps.upgradeGlyphs !== 'function') return;
  const scope = root || document;
  for (const node of qsa('.pskey', scope)) {
    if (node.classList.contains('pskey--glyph')) continue;
    let spec = '';
    for (const cls of node.classList) {
      if (KEY_SPEC[cls]) {
        spec = KEY_SPEC[cls];
        break;
      }
    }
    if (!spec && node.classList.contains('pskey--stick')) {
      spec = (node.textContent || '').trim().toUpperCase() === 'R' ? 'right-stick' : 'left-stick';
    }
    if (!spec) continue;
    node.setAttribute('data-gp', spec);
    node.setAttribute('data-gp-size', spec === 'options' || spec === 'l1' || spec === 'r3' || spec === 'dpad' || spec.includes('stick') ? '19' : '17');
    node.textContent = '';
    node.classList.add('pskey--glyph');
  }
  try {
    S.ps.upgradeGlyphs(scope);
  } catch {
    /* ignore */
  }
}

/* ========================================================================== *
 * 手柄连接状态
 * ========================================================================== */
function rawPads() {
  const out = [];
  try {
    const list = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of list || []) {
      if (gp && gp.connected !== false) out.push(gp);
    }
  } catch {
    /* ignore */
  }
  return out;
}
function refreshPads() {
  S.padInfos = rawPads();
  S.padCount = S.padInfos.length;
  const text = $('adv-pads-text');
  const dot = $('adv-pads-dot');
  const nextText = S.padCount > 0 ? `已连接 ${S.padCount} 个手柄` : '未检测到手柄 · 可用键盘 / 鼠标';
  if (text && S.lastPadText !== nextText) {
    S.lastPadText = nextText;
    text.textContent = nextText;
  }
  if (dot) dot.classList.toggle('is-on', S.padCount > 0);
  if (S.screen === 'local') updateLocalView();
}

/* ========================================================================== *
 * 导航（nav.js / 兜底 focus）
 * ========================================================================== */
function navEnable() {
  if (S.nav) {
    try {
      S.nav.setEnabled(true);
    } catch {
      /* ignore */
    }
  } else {
    setTimeout(focusInitialFallback, 20);
  }
}
function navDisable() {
  if (S.nav) {
    try {
      S.nav.setEnabled(false);
    } catch {
      /* ignore */
    }
  }
}
function navRefocus() {
  if (S.nav && typeof S.nav.isEnabled === 'function' && S.nav.isEnabled()) {
    try {
      S.nav.refocus?.();
      return;
    } catch {
      /* ignore */
    }
  }
  if (!S.nav) focusInitialFallback();
}
function focusInitialFallback() {
  const active = document.querySelector(`.adv-screen[data-screen="${S.screen}"]`);
  if (!active) return;
  const target =
    active.querySelector('[data-nav-initial]:not([disabled])') ||
    active.querySelector('button:not([disabled]), a[href], input:not([disabled])');
  try {
    target?.focus?.();
  } catch {
    /* ignore */
  }
}
function upgradeNavCursor(root) {
  for (const node of qsa('button, a[href]', root || document)) {
    if (!node.hasAttribute('data-nav-cursor')) node.setAttribute('data-nav-cursor', 'off');
  }
}

/* ========================================================================== *
 * 屏幕切换
 * ========================================================================== */
function showScreen(name) {
  if (!SCREEN_IDS.includes(name)) name = 'home';
  S.screen = name;
  document.body.dataset.screen = name;
  for (const node of qsa('.adv-screen[data-screen]')) node.hidden = node.dataset.screen !== name;
  const topbar = $('adv-topbar');
  if (topbar) topbar.hidden = name === 'game';
  hideBoot();
  for (const id of ['adv-preroll', 'adv-act-card', 'adv-ending', 'adv-pause', 'adv-result', 'adv-fatal']) {
    const node = $(id);
    if (node) node.hidden = true;
  }
  if (S.modalOpen) closeModal({ silent: true });
  if (name === 'lan') refreshLan();
  if (name === 'local') updateLocalView();
  if (name !== 'game') {
    setScene('hub');
    navEnable();
    navRefocus();
  }
}
function goHome() {
  S.mode = null;
  S.returningTo = 'home';
  showScreen('home');
  refreshPads();
  navRefocus();
}

/* ========================================================================== *
 * 操作说明（全屏页 + 暂停/结算里复用的 modal）
 * ========================================================================== */
function openControlsScreen() {
  S.returningTo = S.screen === 'game' || S.screen === 'controls' ? 'home' : S.screen;
  uiSfx('ui-open', 0.45);
  showScreen('controls');
}
function closeControlsScreen() {
  uiSfx('ui-back', 0.45);
  const back = S.returningTo && ['home', 'lan', 'local'].includes(S.returningTo) ? S.returningTo : 'home';
  S.returningTo = 'home';
  showScreen(back);
}
function openControlsModal() {
  if (S.modalOpen) return;
  const body = $('adv-modal-body');
  const src = $('controls-content');
  if (body && src) {
    body.replaceChildren(src.cloneNode(true));
    body.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  }
  S.modalOpen = true;
  const modal = $('adv-modal');
  if (modal) modal.hidden = false;
  for (const id of ['adv-main', 'adv-topbar']) {
    const node = $(id);
    if (node) node.inert = true;
  }
  navEnable();
  navRefocus();
  if (!S.nav) setTimeout(() => qs('[data-action="modal-close"]', modal)?.focus?.(), 30);
  uiSfx('ui-open', 0.45);
}
function closeModal(opts = {}) {
  if (!S.modalOpen) return;
  S.modalOpen = false;
  const modal = $('adv-modal');
  if (modal) modal.hidden = true;
  for (const id of ['adv-main', 'adv-topbar']) {
    const node = $(id);
    if (node) node.inert = false;
  }
  if (!opts.silent) {
    uiSfx('ui-close', 0.4);
    navEnable();
    navRefocus();
  }
}

/* ========================================================================== *
 * 本地同屏视图
 * ========================================================================== */
function updateLocalView() {
  if (S.screen !== 'local') return;
  const pads = S.padInfos.length ? S.padInfos : rawPads();
  S.padInfos = pads;
  S.padCount = pads.length;
  for (const slot of [0, 1]) {
    const seat = $(`local-pad-${slot}`);
    const stateEl = $(`local-pad-${slot}-state`);
    const tag = seat ? seat.querySelector('[data-tag]') : null;
    let connected = false;
    let tagText = '未连接';
    let stateText = slot === 0 ? '等待键盘 / 鼠标或手柄…' : '等待手柄…';
    if (S.padCount >= 2) {
      connected = Boolean(pads[slot]);
      tagText = connected ? `手柄 ${slot + 1}` : '未连接';
      stateText = connected ? `手柄 ${slot + 1} 已就绪 · 按 ✕ 跳 / □ ${slot === 0 ? '借' : '予'}` : `等待手柄 ${slot + 1}…`;
    } else if (S.padCount === 1) {
      // 单手柄模式：键盘/鼠标固定给 P1，唯一的手柄给 P2；接上第二只后恢复 手柄1→P1、手柄2→P2。
      connected = true;
      tagText = slot === 0 ? '键盘 / 鼠标' : '手柄（唯一）';
      stateText = slot === 0
        ? '键盘 / 鼠标已就绪 · WASD 或方向键移动，Space 跳，E 借，Q 互动'
        : '手柄已就绪 · 按 ✕ 跳 / □ 予 / △ 切换';
    }
    seat?.classList.toggle('is-filled', connected);
    if (tag) {
      tag.textContent = tagText;
      tag.className = `adv-local-pad__tag${connected ? ' is-ready' : ''}`;
    }
    if (stateEl) stateEl.textContent = stateText;
  }
  // 单手柄 + 键盘也能开：P1 用键盘/鼠标，P2 用唯一手柄；0 手柄仍不能本地同屏（P2 没有输入设备）。
  const enough = S.padCount >= 1 || S.testMode;
  const btn = $('local-start-btn');
  if (btn) btn.disabled = !enough;
  const hint = $('local-start-hint');
  if (hint) {
    hint.textContent = enough
      ? S.testMode && S.padCount < 2
        ? S.padCount === 1
          ? '测试模式（单手柄）：键盘/鼠标 → P1，手柄 → P2'
          : '测试模式：可用 __adventureTest.sendInput 驱动；正常模式至少需 1 只手柄'
        : S.padCount === 1
          ? '单手柄 + 键盘就位，按 ✕ 或点击开始'
          : '两只手柄就位，按 ✕ 出发'
      : '接上 1 只手柄 + 键盘，或 2 只手柄';
  }
  const status = $('local-status');
  if (status) {
    status.textContent =
      S.padCount >= 2
        ? 'P1 小取 ← 手柄 1 · P2 小予 ← 手柄 2；键盘 / 鼠标可作为 P1 备用。支持热插拔。'
        : S.padCount === 1
          ? '单手柄模式：P1 小取 ← 键盘 / 鼠标 · P2 小予 ← 唯一的手柄。接上第二只手柄后自动变为 手柄 1 → P1、手柄 2 → P2；键盘仍可作 P1 备用。'
          : '还没有检测到手柄：本地同屏至少需要 1 只手柄（键盘 / 鼠标可当 P1）；也可以改用「局域网双人」，每台设备用键盘 / 鼠标就能玩。';
  }
  const note = $('local-note');
  if (note) {
    note.textContent = enough
      ? S.padCount === 1
        ? '准备好了：键盘玩家用 WASD / 方向键 + Space、E、Q；手柄玩家用 ✕、□、△、○。按 ✕ 或点「开始冒险」出发。'
        : '准备好了：按 ✕ 开始，随后是 3-2-1 倒计时。掉下去会在最近的检查点回来。'
      : '接上至少 1 只手柄后这里会自动亮起来（支持热插拔）；没有手柄时可试试局域网双人。';
  }
  if (enough && btn && btn.disabled === false && S.nav && S.nav.isEnabled?.() && document.activeElement === document.body) {
    /* 不主动抢焦点；初始焦点由 data-nav-initial 决定 */
  }
}

/* ========================================================================== *
 * 局域网：加入暗号 / 屏幕键盘
 * ========================================================================== */
function setLanView(view) {
  S.lanView = view === 'join' || view === 'room' ? view : 'entry';
  if (S.lanView !== 'room' && S.inRoom) S.lanView = 'room';
  refreshLan();
  if (S.lanView === 'join') {
    /* 初始焦点落到屏幕键盘 A 键 */
    const a = qs('[data-osk="A"]', $('lan-osk'));
    setTimeout(() => {
      if (S.screen === 'lan' && S.lanView === 'join') (a || $('lan-join-submit'))?.focus?.();
    }, 20);
  } else {
    navRefocus();
  }
}
function refreshLan() {
  if (S.screen !== 'lan') return;
  const view = S.inRoom || S.room ? 'room' : S.lanView === 'join' ? 'join' : 'entry';
  for (const [id, name] of [['lan-entry', 'entry'], ['lan-join', 'join'], ['lan-room', 'room']]) {
    const node = $(id);
    if (node) node.hidden = view !== name;
  }
  const hint = $('lan-head-hint');
  if (hint) {
    hint.textContent =
      view === 'room'
        ? '两台设备各看各的镜头；双方入座后自动准备，房主按 ✕「出发」。'
        : view === 'join'
          ? '手柄在屏幕键盘上敲 4 位暗号，也可以直接用键盘输入；或让搭档发邀请链接。'
          : '一人开房，一人扫码或输入暗号；两台设备各看各的镜头，进度实时同步。';
  }
  if (view === 'join') {
    buildOsk();
    updateJoinUI();
  }
  if (view === 'room') refreshRoomUI();
}
function buildOsk() {
  const wrap = $('lan-osk');
  if (!wrap || wrap.dataset.built === '1') return;
  const keys = CODE_ALPHABET.split('');
  wrap.innerHTML =
    keys
      .map(
        (ch, i) =>
          `<button class="adv-osk__key" type="button" data-osk="${ch}"${i === 0 ? ' data-nav-initial' : ''} data-nav-cursor="off" aria-label="字符 ${ch}">${ch}</button>`,
      )
      .join('') +
    '<button class="adv-osk__key adv-osk__key--fn" type="button" data-osk="back" data-nav-cursor="off" aria-label="删除一个字符">⌫ 删除</button>' +
    '<button class="adv-osk__key adv-osk__key--fn" type="button" data-osk="clear" data-nav-cursor="off" aria-label="清空暗号">清空</button>';
  wrap.dataset.built = '1';
}
function updateJoinUI() {
  if (S.screen !== 'lan') return;
  const code = S.joinCode || '';
  for (const span of qsa('#join-code-boxes span')) {
    const i = Number(span.dataset.idx);
    span.textContent = code[i] || '';
    span.classList.toggle('is-filled', Boolean(code[i]));
    span.classList.toggle('is-cursor', i === Math.min(code.length, 3) && code.length < 4);
  }
  const preview = $('lan-osk-preview');
  if (preview) preview.textContent = (code.padEnd(4, '·').slice(0, 4)).split('').join(' ');
  const submit = $('lan-join-submit');
  if (submit) submit.disabled = code.length !== 4 || S.joinBusy;
  const status = $('lan-join-status');
  if (status) {
    if (S.joinBusy) status.textContent = '正在加入房间…';
    else if (S.joinError) status.innerHTML = `<span class="adv-err">${esc(S.joinError)}</span>`;
    else if (code.length === 4) status.innerHTML = '暗号齐了 · 按 <span class="pskey pskey--cross">✕</span> / Enter 加入房间';
    else status.innerHTML = `还差 ${4 - code.length} 位 · 用方向键选字，按 <span class="pskey pskey--cross">✕</span> 确认；也可以直接用键盘敲字母和数字`;
    upgradeKeyGlyphs(status);
  }
}
function joinCodeChanged() {
  S.joinError = '';
  updateJoinUI();
}
function addJoinChar(ch) {
  if (S.joinBusy) return;
  if (S.joinCode.length >= 4) return;
  if (!CODE_ALPHABET.includes(ch)) return;
  S.joinCode += ch;
  joinCodeChanged();
  uiSfx('ui-move', 0.3);
}
function deleteJoinChar() {
  if (S.joinBusy) return;
  if (!S.joinCode) return;
  S.joinCode = S.joinCode.slice(0, -1);
  joinCodeChanged();
  uiSfx('ui-back', 0.28);
}
function clearJoinCode() {
  if (S.joinBusy) return;
  S.joinCode = '';
  S.joinError = '';
  updateJoinUI();
  uiSfx('ui-back', 0.3);
}
function onOskKey(key) {
  if (!key) return;
  if (S.joinBusy) return;
  if (key === 'back') return deleteJoinChar();
  if (key === 'clear') return clearJoinCode();
  addJoinChar(key);
}
function openJoinView(prefill) {
  S.lanView = 'join';
  S.joinError = '';
  if (typeof prefill === 'string') S.joinCode = cleanCode(prefill);
  S.joinBusy = false;
  setLanView('join');
}
async function submitJoin() {
  if (S.joinBusy) return;
  const code = cleanCode(S.joinCode);
  if (!ROOM_CODE_RE.test(code)) {
    S.joinError = '暗号是 4 位字母或数字，再核对一下';
    updateJoinUI();
    uiSfx('ui-error', 0.5);
    return;
  }
  S.joinBusy = true;
  S.joinError = '';
  updateJoinUI();
  uiSfx('ui-confirm', 0.45);
  const res = await S.session?.joinRoom(code);
  S.joinBusy = false;
  if (res && res.ok) {
    S.joinError = '';
    cleanRoomParam();
    enterLanRoom(res.room || S.session?.getRoom?.());
  } else {
    S.joinError = res?.error || '没能进房间，再试一次';
    updateJoinUI();
    uiSfx('ui-error', 0.5);
  }
}
async function createRoomAndEnter() {
  if (S.busy.create) return;
  if (S.session?.isInRoom?.()) {
    enterLanRoom(S.session.getRoom());
    return;
  }
  S.busy.create = true;
  const btn = $('lan-create-btn');
  if (btn) btn.disabled = true;
  uiSfx('ui-confirm', 0.45);
  const res = await S.session?.createRoom();
  S.busy.create = false;
  if (btn) btn.disabled = false;
  if (res && res.ok) {
    cleanRoomParam();
    enterLanRoom(res.room || S.session?.getRoom?.());
  } else {
    toast(res?.error || '开房失败，请再试一次', { tone: 'error' });
    uiSfx('ui-error', 0.5);
  }
}

/* ========================================================================== *
 * 局域网：房间等待室
 * ========================================================================== */
function cleanRoomParam() {
  try {
    const url = new URL(location.href);
    if (url.searchParams.has('room')) {
      url.searchParams.delete('room');
      history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
  } catch {
    /* ignore */
  }
}
function inviteLink(code) {
  const c = cleanCode(code);
  if (!c) return '';
  let base = location.origin;
  try {
    const host = location.hostname;
    if ((host === 'localhost' || host === '127.0.0.1' || host === '::1') && S.lanInfo) {
      const cand = S.lanInfo.urls?.[0] || S.lanInfo.preferredUrl;
      if (typeof cand === 'string' && /^https?:\/\//.test(cand)) base = cand.replace(/\/+$/, '');
    }
  } catch {
    /* ignore */
  }
  return `${base}/adventure/?room=${c}`;
}
function refreshRoomUI() {
  const room = S.room;
  if (!room) return;
  const code = cleanCode(room.code || S.session?.getCode?.() || '');
  const codeEl = $('lan-code');
  if (codeEl) codeEl.textContent = code || '····';
  const link = inviteLink(code);
  const linkInput = $('lan-link');
  if (linkInput && linkInput.value !== link) linkInput.value = link;
  const qr = $('lan-qr');
  if (qr && link && qr.dataset.src !== link) {
    qr.dataset.src = link;
    qr.src = `/api/qr?text=${encodeURIComponent(link)}`;
  }
  const players = Array.isArray(room.players) ? room.players : [];
  const mySlot = S.session?.getMySlot?.() ?? S.mySlot;
  const hostSlot = Number.isInteger(room.hostSlot) ? room.hostSlot : 0;
  for (const slot of [0, 1]) {
    const seat = $(`lan-seat-${slot}`);
    if (!seat) continue;
    const p = players.find((x) => x && x.slot === slot);
    const ch = CHARACTERS[slot];
    seat.classList.toggle('is-filled', Boolean(p));
    seat.classList.toggle('is-me', Boolean(p) && slot === mySlot);
    const body = seat.querySelector('.adv-seat__body b');
    if (body) body.innerHTML = `${esc(ch.name)} <small>${slot === 0 ? 'P1 · 房主' : 'P2 · 搭档'}</small>${slot === mySlot ? ' <em>你</em>' : ''}`;
    const tag = seat.querySelector('[data-tag]');
    const stateEl = seat.querySelector('.adv-seat__state');
    if (p) {
      const isHost = slot === hostSlot;
      if (tag) {
        tag.textContent = isHost ? '房主' : '已入座';
        tag.className = `adv-seat__tag${isHost ? ' is-host' : isReadyTag(p) ? ' is-ready' : ''}`;
      }
      if (stateEl) stateEl.textContent = p.connected === false ? '掉线了 · 10 秒内回来可续座' : p.ready ? '已准备 ✓' : '已入座 · 自动准备中…';
    } else {
      if (tag) {
        tag.textContent = '空位';
        tag.className = 'adv-seat__tag';
      }
      if (stateEl) stateEl.textContent = '等待搭档加入…';
    }
  }
  const isHost = hostSlot === mySlot;
  const both = players.length === 2;
  const allReady = both && players.every((p) => p && p.ready);
  const allConnected = both && players.every((p) => p && p.connected !== false);
  const gameSelected = room.gameId === GAME_ID;
  const canStart = isHost && both && allReady && allConnected && gameSelected && room.phase === 'waiting';
  const startBtn = $('lan-start-btn');
  if (startBtn) {
    startBtn.hidden = !isHost;
    startBtn.disabled = !canStart;
    startBtn.classList.toggle('is-ready', canStart);
  }
  if (canStart && !S.lastCanStart && isHost) {
    setTimeout(() => {
      if (S.screen === 'lan' && S.lanView === 'room' && !startBtn?.hidden && !startBtn?.disabled) startBtn?.focus?.();
    }, 30);
  }
  S.lastCanStart = canStart;
  const status = $('lan-room-status');
  const wait = $('lan-room-wait');
  let statusText = '';
  let waitText = '';
  if (room.phase === 'playing') {
    statusText = '对局进行中…';
    waitText = '马上进入借物镇——3、2、1！';
  } else if (room.phase === 'over') {
    statusText = '本局结束，等待结算…';
    waitText = '看看结算结果吧；也可以回房间再来一局。';
  } else if (!both) {
    statusText = isHost ? '正在等搭档入座…' : '已入座，等房主准备…';
    waitText = '把 4 位暗号、二维码或链接发给搭档，等 TA 入座。';
  } else if (!allConnected) {
    statusText = '搭档掉线了，等 TA 回来…';
    waitText = '10 秒内重新打开页面或回到这个房间，会自动续上座位。';
  } else if (!gameSelected) {
    statusText = isHost ? '正在准备机台…' : '等房主把机台调到「万物皆可借」…';
    waitText = '房主选台后会自动准备。';
  } else if (allReady) {
    statusText = isHost ? '搭档已就位，按 ✕「出发」！' : '已准备，等房主按 ✕ 出发…';
    waitText = isHost ? '两个人都在了。出发后进入 3-2-1，各看各的镜头。' : '房主随时可以出发；你也可以按返回离开房间。';
  } else {
    statusText = '双方入座中，马上自动准备…';
    waitText = '不用手动点准备，两边都会自动 ready。';
  }
  if (status) status.textContent = statusText;
  if (wait) wait.textContent = waitText;
}
function isReadyTag(p) {
  return Boolean(p && p.ready);
}
async function ensureRoomConfig(room) {
  if (!room || room.phase !== 'waiting' || S.screen !== 'lan' || !S.session) return;
  if (!S.session.isInRoom?.()) return;
  const mySlot = S.session.getMySlot?.() ?? S.mySlot;
  const isHost = room.hostSlot === mySlot;
  const players = Array.isArray(room.players) ? room.players : [];
  const both = players.length === 2 && players.every((p) => p && p.connected !== false);
  if (isHost && room.gameId !== GAME_ID) {
    if (S.busy.select) return;
    S.busy.select = true;
    const res = await S.session.selectGame(GAME_ID);
    S.busy.select = false;
    if (!res || !res.ok) {
      toast(res?.error || '选台失败，请重试', { tone: 'error' });
      setTimeout(() => {
        if (S.screen === 'lan' && S.room && S.room.phase === 'waiting' && S.alive) ensureRoomConfig(S.room);
      }, 1400);
    }
    return;
  }
  if (room.gameId === GAME_ID && both) {
    const me = players.find((p) => p.slot === mySlot);
    if (me && !me.ready && !S.busy.ready) {
      S.busy.ready = true;
      await S.session.ready(true);
      setTimeout(() => {
        S.busy.ready = false;
      }, 280);
    }
  }
}
function enterLanRoom(room, opts = {}) {
  S.room = room || S.session?.getRoom?.() || S.room || null;
  S.inRoom = Boolean(S.session?.isInRoom?.());
  S.mySlot = S.session?.getMySlot?.() ?? S.mySlot;
  S.lanView = 'room';
  S.joinError = '';
  S.lastCanStart = false;
  if (S.screen !== 'lan') showScreen('lan');
  else refreshLan();
  if (opts.focus !== false) navRefocus();
  ensureRoomConfig(S.room);
}
async function leaveRoomToHome() {
  if (S.leaving) return;
  S.leaving = true;
  const wasInRoom = Boolean(S.session?.isInRoom?.());
  try {
    teardownGame({ silent: true });
    if (wasInRoom) await S.session.leave();
  } catch {
    /* ignore */
  }
  S.room = null;
  S.inRoom = false;
  S.lanView = 'entry';
  S.leaving = false;
  S.mode = null;
  uiSfx('ui-back', 0.45);
  showScreen('home');
  if (wasInRoom) toast('已离开房间', { short: true });
}
async function startLanFromRoom() {
  if (S.busy.start) return;
  const room = S.room;
  if (!room || room.phase !== 'waiting') return;
  const isHost = (S.session?.isHost?.() ?? false) || room.hostSlot === S.mySlot;
  if (!isHost) {
    toast('等房主出发', { short: true });
    return;
  }
  const players = room.players || [];
  const ready = players.length === 2 && players.every((p) => p && p.ready && p.connected !== false);
  if (!ready || room.gameId !== GAME_ID) {
    toast('等搭档入座并自动准备后再出发', { tone: 'warn' });
    uiSfx('ui-error', 0.45);
    return;
  }
  S.busy.start = true;
  uiSfx('ui-confirm', 0.5);
  const wait = $('lan-room-wait');
  if (wait) wait.textContent = '正在出发…';
  const res = await S.session.start();
  S.busy.start = false;
  if (!res || !res.ok) {
    toast(res?.error || '出发失败，请再试一次', { tone: 'error' });
    uiSfx('ui-error', 0.5);
    refreshRoomUI();
  } else {
    uiSfx('ui-start', 0.6);
  }
}

/* ========================================================================== *
 * 游戏 HUD
 * ========================================================================== */
function actMetaForSnap(snap) {
  const idx = snap && Number.isFinite(Number(snap.act)) ? Number(snap.act) : 0;
  const meta = actMeta(snap || idx);
  return meta;
}
function buildPlayersHtml(snap) {
  const players = Array.isArray(snap.players) ? snap.players : [];
  return players
    .map((p) => {
      const ch = CHARACTERS[p.slot === 1 ? 1 : 0];
      const me = S.mode === 'lan' && p.slot === S.mySlot ? '<em class="adv-you">你</em>' : '';
      let extra = '';
      if (p.effect && p.effect.prop) {
        const pr = propOf(p.effect.prop);
        const secs = Math.max(0, Math.ceil((Number(p.effect.remainingMs) || 0) / 1000));
        extra = `<span class="adv-eff" style="--pc:${pr.color};--pg:${pr.glow || pr.color}">${esc(pr.name)} ${secs}s</span>`;
      } else if (p.respawning) {
        const secs = Math.max(0, Math.ceil((Number(p.respawnMs) || 0) / 1000));
        extra = `<span class="adv-eff adv-eff--warn">重生中… ${secs}s</span>`;
      } else {
        extra = '<span class="adv-eff adv-eff--idle">无临时物性</span>';
      }
      return `<div class="adv-hudplayer adv-hudplayer--p${p.slot === 1 ? 2 : 1}"><span class="adv-hudplayer__dot"></span><b>${esc(ch.name)}<small>${ch.p}</small>${me}</b>${extra}</div>`;
    })
    .join('');
}
function buildBagHtml(snap) {
  const owned = new Set(Array.isArray(snap.bag) ? snap.bag : []);
  const sel = snap.selected;
  const chips = PROP_KEYS.map((key) => {
    const pr = propOf(key);
    const has = owned.has(key);
    const isSel = has && sel === key;
    return `<span class="adv-bagchip${has ? ' is-owned' : ''}${isSel ? ' is-selected' : ''}" style="--pc:${pr.color};--pg:${pr.glow || pr.color}" title="${esc(pr.desc || '')}"><i></i>${esc(pr.name)}${isSel ? '<em>选中</em>' : ''}</span>`;
  }).join('');
  return `<span class="adv-bag__label">物性袋</span>${chips}`;
}
function promptIcon(prompt) {
  if (!prompt) return { cls: 'k-dot', glyph: '·' };
  if (prompt.kind === 'door') return { cls: 'k-circle', glyph: '○' };
  if (prompt.kind === 'borrow' || prompt.kind === 'clear' || prompt.kind === 'apply') return { cls: 'k-square', glyph: '□' };
  return { cls: 'k-dot', glyph: '·' };
}
function buildPromptsHtml(snap) {
  if (S.resultShown) return '';
  const prompts = snap.prompts || null;
  if (!prompts) return '';
  const slots = S.mode === 'lan' ? [S.mySlot] : [0, 1];
  const out = [];
  for (const slot of slots) {
    const p = prompts[slot];
    if (!p || typeof p !== 'object') continue;
    const ch = CHARACTERS[slot === 1 ? 1 : 0];
    const icon = promptIcon(p);
    out.push(
      `<div class="adv-prompt adv-prompt--p${slot === 1 ? 2 : 1}${p.blocked ? ' is-blocked' : ''}"><span class="adv-prompt__who">${esc(ch.name)}</span><span class="adv-prompt__key ${icon.cls}">${icon.glyph}</span><span class="adv-prompt__text">${esc(p.text || '')}</span></div>`,
    );
  }
  return out.join('');
}
function updateMiniHud(snap) {
  const mini = snap.mini;
  const box = $('hud-mini');
  if (!box) return;
  if (!mini || !mini.active) {
    if (!box.hidden) box.hidden = true;
    return;
  }
  box.hidden = false;
  const s1 = $('hud-mini-s1');
  const s2 = $('hud-mini-s2');
  const time = $('hud-mini-time');
  const note = $('hud-mini-note');
  if (s1) s1.textContent = String((mini.scores && mini.scores[0]) || 0);
  if (s2) s2.textContent = String((mini.scores && mini.scores[1]) || 0);
  const remain = mini.phase === 'intro' ? Number(mini.countdownMs) || 0 : Math.max(0, Number(mini.timeLeftMs) || 0);
  if (time) time.textContent = String(Math.max(0, Math.ceil(remain / 1000)));
  let noteText = '';
  if (mini.phase === 'intro') noteText = '准备… 用身体把大星星球撞进对方球门！';
  else if (mini.phase === 'goal') noteText = mini.scorer === 0 ? '小取 进球！' : '小予 进球！';
  else if (mini.phase === 'done') noteText = mini.winner === 0 ? '小取 拿下「弹弹王」！' : mini.winner === 1 ? '小予 拿下「弹弹王」！' : '平手！一起当「弹弹王」';
  else noteText = `先到 ${mini.winScore || 2} 球 · 限时 ${Math.round((mini.durationMs || 50000) / 1000)} 秒`;
  if (note) {
    if (note.textContent !== noteText) note.textContent = noteText;
  }
}
function updateHud(snap) {
  if (!snap || S.screen !== 'game') return;
  const meta = actMetaForSnap(snap);
  const noEl = $('hud-act-no');
  if (noEl) noEl.textContent = `第${ACT_CN[meta.no] || meta.no}幕`;
  const titleEl = $('hud-act-title');
  if (titleEl && titleEl.textContent !== meta.title) titleEl.textContent = meta.title;
  const enEl = $('hud-act-en');
  if (enEl && enEl.textContent !== meta.en) enEl.textContent = meta.en;
  const timeEl = $('hud-time');
  if (timeEl) {
    const t = fmtTime(snap.t);
    if (timeEl.textContent !== t) timeEl.textContent = t;
  }
  const starsEl = $('hud-stars');
  if (starsEl) {
    const st = `${snap.stars ?? 0}/${snap.starsTotal ?? 9}`;
    if (starsEl.textContent !== st) starsEl.textContent = st;
  }
  const cpChip = $('hud-cp');
  const act = S.levels?.ACTS?.[meta.idx];
  const cpCount = act?.checkpoints?.length || 0;
  if (cpChip) {
    if (cpCount > 0 && Number.isFinite(Number(snap.checkpoint))) {
      cpChip.hidden = false;
      const t = `检查点 ${Math.min(cpCount, Number(snap.checkpoint) + 1)}/${cpCount}`;
      const el = $('hud-cp-text');
      if (el && el.textContent !== t) el.textContent = t;
    } else {
      cpChip.hidden = true;
    }
  }
  const players = Array.isArray(snap.players) ? snap.players : [];
  const psig = players
    .map((p) => `${p.slot}|${p.respawning ? 1 : 0}|${p.effect?.prop || ''}|${p.respawning ? Math.ceil((p.respawnMs || 0) / 1000) : p.effect ? Math.ceil((p.effect.remainingMs || 0) / 1000) : 0}`)
    .join(';');
  if (psig !== S.lastHudSig.players) {
    S.lastHudSig.players = psig;
    const box = $('hud-players');
    if (box) box.innerHTML = buildPlayersHtml(snap);
  }
  const bkey = `${(snap.bag || []).join(',')}|${snap.selected || ''}`;
  if (bkey !== S.lastHudSig.bag) {
    S.lastHudSig.bag = bkey;
    const box = $('hud-bag');
    if (box) box.innerHTML = buildBagHtml(snap);
  }
  const pkey = `${JSON.stringify(snap.prompts || null)}|${snap.phase}|${S.mode === 'lan' ? S.mySlot : 'local'}`;
  if (pkey !== S.lastHudSig.prompts) {
    S.lastHudSig.prompts = pkey;
    const box = $('hud-prompts');
    if (box) box.innerHTML = buildPromptsHtml(snap);
  }
  const hint =
    S.mode === 'lan'
      ? S.mySlot === 0
        ? '左摇杆 移动 · 右摇杆 镜头 · ✕ 跳 · □ 借取 · ○ 互动 · OPTIONS 暂停'
        : '左摇杆 移动 · 右摇杆 镜头 · ✕ 跳 · □ 赋予 · △ 切换物性 · ○ 互动 · OPTIONS 暂停'
      : S.padCount === 1
        ? 'P1 小取：WASD/方向键 移动 · Space 跳 · E 借 · Q 互动　｜　P2 小予：手柄 移动 · ✕ 跳 · □ 予 · △ 切换 · ○ 互动'
        : 'P1 小取：摇杆/键盘 移动 · ✕ 跳 · □ 借 · ○ 互动　｜　P2 小予：摇杆 移动 · ✕ 跳 · □ 予 · △ 切换 · ○ 互动';
  if (hint !== S.lastHudSig.hint) {
    S.lastHudSig.hint = hint;
    const box = $('hud-hint');
    if (box) box.textContent = hint;
  }
  updateMiniHud(snap);
}
function showActCard(actIdx, fallbackName) {
  if (S.screen !== 'game') return;
  const meta = actMeta(typeof actIdx === 'number' ? actIdx : 0);
  const noEl = $('act-card-no');
  const titleEl = $('act-card-title');
  const enEl = $('act-card-en');
  const noteEl = $('act-card-note');
  if (noEl) noEl.textContent = `第${ACT_CN[meta.no] || meta.no}幕`;
  if (titleEl) titleEl.textContent = fallbackName || meta.title;
  if (enEl) enEl.textContent = meta.en;
  if (noteEl) noteEl.textContent = meta.subtitle;
  const card = $('adv-act-card');
  if (!card) return;
  card.hidden = false;
  card.style.animation = 'none';
  void card.offsetWidth;
  card.style.animation = '';
  clearTimeout(S.actCardTimer);
  S.actCardTimer = setTimeout(() => {
    if (S.screen === 'game') card.hidden = true;
  }, 2600);
}

/* ========================================================================== *
 * 预卷 / 暂停 / 结算 UI
 * ========================================================================== */
function hidePrelude() {
  const p = $('adv-preroll');
  if (p) p.hidden = true;
}
function showLanPrelude(payload, token) {
  const overlay = $('adv-preroll');
  if (!overlay) return;
  hidePrelude();
  const delta = Math.max(0, Number(payload.startAt || 0) - (S.session?.serverNow?.() ?? Date.now()));
  const kicker = $('preroll-kicker');
  const act = $('preroll-act');
  const note = $('preroll-note');
  const count = $('preroll-count');
  if (kicker) kicker.textContent = 'READY · 准备出发';
  if (act) act.textContent = '第一章 · 借物镇的星光';
  if (note) note.textContent = '两个人一起，把星光借回来。';
  if (count) {
    count.textContent = '3';
    count.classList.remove('is-go');
    count.classList.remove('is-pop');
    count.classList.add('is-pop');
  }
  if (delta <= 80) {
    return;
  }
  overlay.hidden = false;
  const schedule = (ms, fn) => {
    const t = setTimeout(() => {
      if (token !== S.gameToken || S.screen !== 'game' || S.mode !== 'lan') return;
      fn();
    }, Math.max(0, ms));
    S.preRollTimers.push(t);
  };
  const setCount = (text, isGo) => {
    if (!count) return;
    count.textContent = text;
    count.classList.toggle('is-go', Boolean(isGo));
    count.classList.remove('is-pop');
    void count.offsetWidth;
    count.classList.add('is-pop');
  };
  schedule(delta - 2050, () => {
    setCount('2', false);
    uiSfx('countdown', 0.45);
  });
  schedule(delta - 1100, () => {
    setCount('1', false);
    uiSfx('countdown', 0.45);
  });
  schedule(Math.max(0, delta - 260), () => {
    setCount('出发!', true);
    uiSfx('go', 0.55);
  });
  schedule(delta + 80, () => hidePrelude());
}
function openPauseUI() {
  const pause = $('adv-pause');
  if (!pause) return;
  const ending = $('adv-ending');
  if (ending) ending.hidden = true;
  const card = $('adv-act-card');
  if (card) card.hidden = true;
  clearPauseConfirm();
  const status = $('pause-status');
  if (status) status.textContent = '';
  pause.hidden = false;
  upgradeKeyGlyphs(pause);
  navEnable();
  navRefocus();
  try {
    const ae = document.activeElement;
    if (ae && ae.closest && ae.closest('.adv-hud')) ae.blur();
  } catch {
    /* ignore */
  }
}
function closePauseUI() {
  const pause = $('adv-pause');
  if (pause) pause.hidden = true;
  clearPauseConfirm();
  if (!S.modalOpen && !S.resultShown) navDisable();
}
function clearPauseConfirm() {
  S.pauseConfirm = null;
  const box = $('pause-confirm');
  if (box) box.hidden = true;
}
function openPauseConfirm(kind) {
  S.pauseConfirm = kind;
  const box = $('pause-confirm');
  const text = $('pause-confirm-text');
  const btn = $('pause-confirm-btn');
  if (text) {
    text.textContent =
      kind === 'restart'
        ? '重新开始本章？会回到本章开头的检查点；已借到的物性保留，本章进度从头再来。'
        : S.mode === 'lan'
          ? '回到借物铺？会结束本局并回到房间等待页；房主可以再开一局。'
          : '回到借物铺？会结束本局并回到标题大厅；下次可以从头再借。';
  }
  if (btn) btn.textContent = kind === 'restart' ? '确认重开' : '确认回去';
  if (box) box.hidden = false;
  navRefocus();
  setTimeout(() => {
    if (S.screen === 'game' && S.pauseConfirm === kind) btn?.focus?.();
  }, 20);
  uiSfx('ui-open', 0.35);
}
function confirmPauseAction() {
  const kind = S.pauseConfirm;
  if (!kind || !S.controller) return;
  clearPauseConfirm();
  const status = $('pause-status');
  if (kind === 'restart') {
    S.controller.sendAction('restart-act');
    if (status) status.textContent = '正在重开本章…';
    uiSfx('ui-confirm', 0.45);
  } else {
    S.quitRequested = true;
    S.controller.sendAction('quit');
    if (status) status.textContent = '正在回到借物铺…';
    uiSfx('ui-back', 0.45);
  }
}
function resumeFromPause() {
  if (!S.controller) return;
  S.controller.sendAction('resume');
}
function pauseFromHud() {
  if (!S.controller) return;
  S.controller.sendAction('pause-toggle');
}
function handleGameEventUI(evt) {
  if (!evt || typeof evt.type !== 'string') return;
  switch (evt.type) {
    case 'act-change':
      S.actCardSeen = Number.isFinite(Number(evt.to)) ? Number(evt.to) : S.actCardSeen;
      showActCard(Number(evt.to) || 0, evt.actName);
      break;
    case 'checkpoint':
      hudToast('检查点已点亮 · 掉下去会回到这里', 'ok');
      break;
    case 'star':
      hudToast(`星屑 +1（${evt.count ?? '?'}/${evt.total ?? 9}）`, 'gold');
      break;
    case 'borrow':
      hudToast(`小取 借到了「${propOf(evt.prop).name}」${evt.selected && bagFullHint(evt) ? '' : ''}`, 'pink');
      break;
    case 'already-borrowed':
      hudToast(`「${propOf(evt.prop).name}」已经在物性袋里啦`, 'info');
      break;
    case 'clear':
      hudToast(`小取 收回了「${propOf(evt.prop).name}」`, 'info');
      break;
    case 'apply': {
      const target =
        evt.target === 'receiver'
          ? evt.label || '接收器'
          : evt.who === 'self'
            ? '自己'
            : evt.targetSlot === 0
              ? '小取'
              : '小予';
      hudToast(`小予 把「${propOf(evt.prop).name}」给了 ${target}`, 'cyan');
      break;
    }
    case 'fizzle': {
      const map = {
        'empty-bag': '物性袋还是空的：小取先去借一个物性',
        'wrong-prop': '物性不匹配：看看机关需要哪一种',
        'already-active': '这个机关已经激活啦',
        nothing: '附近没有可借的物性',
      };
      hudToast(map[evt.reason] || '这次没成功，再试试', 'warn');
      break;
    }
    case 'receiver-done':
      hudToast('机关到位了！', 'ok');
      break;
    case 'respawn':
      hudToast('掉下去了，回到最近的检查点', 'warn');
      break;
    case 'door-press':
      if (evt.pressed && !evt.both) hudToast('等搭档也按 ○ 一起推门', 'info');
      else if (evt.pressed && evt.both) hudToast('星门开了！', 'ok');
      break;
    case 'minigame-start':
      hudToast('星光弹弹球 · 开始！用身体把大星星球撞进对方球门', 'gold', 2600);
      break;
    case 'minigame-goal': {
      const who = evt.scorer === 0 ? '小取' : '小予';
      const sc = Array.isArray(evt.scores) ? evt.scores : [0, 0];
      hudToast(`${who} 进球！${sc[0]} : ${sc[1]}`, 'gold', 2200);
      break;
    }
    case 'minigame-end': {
      const w = evt.winner;
      hudToast(w === 0 ? '小取 拿下「弹弹王」！' : w === 1 ? '小予 拿下「弹弹王」！' : '平手！一起当「弹弹王」', 'gold', 2600);
      break;
    }
    case 'minigame-resume':
      hudToast('回到夜市主路，继续前进', 'info');
      break;
    case 'ending-start':
      hudToast('四盏星灯都亮了…', 'gold', 2400);
      break;
    default:
      break;
  }
}
function bagFullHint() {
  return false;
}
function onGameSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return;
  S.latestSnap = snap;
  if (S.screen !== 'game') return;
  syncGameOverlays(snap);
  updateHud(snap);
}
function onGameEvent(evt) {
  handleGameEventUI(evt);
}
function syncGameOverlays(snap) {
  if (S.screen !== 'game' || S.resultShown) return;
  const pause = $('adv-pause');
  const pauseOpen = snap.phase === 'paused';
  if (pause) {
    if (pauseOpen && pause.hidden) openPauseUI();
    else if (!pauseOpen && !pause.hidden) closePauseUI();
  }
  const ending = $('adv-ending');
  const endOn = snap.phase === 'ending';
  if (ending && ending.hidden === endOn) ending.hidden = !endOn;
  if (S.actCardSeen === null || S.actCardSeen === undefined) S.actCardSeen = Number.isFinite(Number(snap.act)) ? Number(snap.act) : 0;
  else if (Number(snap.act) !== S.actCardSeen && snap.phase !== 'ending' && snap.phase !== 'complete') {
    S.actCardSeen = Number(snap.act);
    showActCard(Number(snap.act), snap.actName);
  }
}
function showFatal(message, mode) {
  hidePrelude();
  const pause = $('adv-pause');
  const ending = $('adv-ending');
  const card = $('adv-act-card');
  if (pause) pause.hidden = true;
  if (ending) ending.hidden = true;
  if (card) card.hidden = true;
  S.fatalMode = mode || S.mode;
  const msg = $('fatal-msg');
  if (msg) msg.textContent = message || '场景没能加载出来，再试一次看看。';
  const fatal = $('adv-fatal');
  if (fatal) fatal.hidden = false;
  navEnable();
  navRefocus();
  console.warn('[adventure-shell] fatal:', message);
}
function fatalRetry() {
  const fatal = $('adv-fatal');
  if (fatal) fatal.hidden = true;
  const mode = S.fatalMode || S.mode;
  if (mode === 'lan') {
    if (S.lastStartPayload) {
      const payload = S.lastStartPayload;
      teardownGame();
      startLanGame(payload);
    } else {
      teardownGame();
      if (S.inRoom) enterLanRoom(S.room);
      else goHome();
    }
  } else {
    teardownGame();
    startLocalGame();
  }
}
function fatalBack() {
  const fatal = $('adv-fatal');
  if (fatal) fatal.hidden = true;
  const mode = S.fatalMode || S.mode;
  if (mode === 'lan' && S.session?.isInRoom?.()) {
    // 先暂停再退出；服务器结算后由 game:over / room:update 带我们回房间
    S.session.sendInput({ type: 'pause-toggle' });
    setTimeout(() => {
      if (S.screen === 'game' && S.mode === 'lan') S.session.sendInput({ type: 'quit' });
    }, 180);
    setTimeout(() => {
      if (S.screen === 'game' && S.mode === 'lan') {
        teardownGame();
        if (S.inRoom) enterLanRoom(S.room);
        else goHome();
      }
    }, 2600);
    return;
  }
  teardownGame();
  goHome();
}
function updateResultRematchUI(room) {
  if (!S.resultShown || S.mode !== 'lan' || !room) return;
  const players = room.players || [];
  const me = players.find((p) => p.slot === S.mySlot);
  const opp = players.find((p) => p.slot !== S.mySlot);
  if (me && me.rematch) {
    S.rematchPending = true;
    const btn = $('result-again-btn');
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-waiting');
    }
    const hint = $('result-again-hint');
    if (hint) hint.textContent = '已准备 · 等搭档也点「再玩一次」…';
    const rh = $('result-hint');
    if (rh) rh.textContent = opp && opp.rematch ? '双方都准备好了，正在回到 3-2-1…' : '搭档还没决定；也可以等对方按「回到借物铺」。';
  } else if (opp && opp.rematch) {
    const rh = $('result-hint');
    if (rh) rh.textContent = '搭档已经准备再来一局，就等你按「再玩一次」。';
  }
}
function showResult(result) {
  const st = result && result.stats && typeof result.stats === 'object' ? result.stats : {};
  S.resultShown = true;
  S.latestResult = result;
  S.rematchPending = false;
  hidePrelude();
  for (const id of ['adv-pause', 'adv-ending', 'adv-act-card', 'adv-fatal']) {
    const node = $(id);
    if (node) node.hidden = true;
  }
  const local = S.mode === 'local';
  const kicker = $('result-kicker');
  if (kicker) kicker.textContent = 'CHAPTER COMPLETE · 星光重聚';
  const title = $('result-title');
  if (title) title.textContent = st.title || '星光重聚';
  const summary = $('result-summary');
  if (summary) summary.textContent = st.summary || '四种物性回到星光风车，借物镇的夜晚又亮了。';
  const chips = [];
  if (Number.isFinite(Number(st.timeMs))) chips.push(`用时 ${fmtTime(st.timeMs)}`);
  if (Number.isFinite(Number(st.stars))) chips.push(`星屑 ${st.stars}/${st.starsTotal ?? 9}`);
  if ('miniWinner' in st) {
    chips.push(st.miniWinner === 0 ? '弹弹王 · 小取' : st.miniWinner === 1 ? '弹弹王 · 小予' : '弹弹球 · 平手');
  }
  if (Number.isFinite(Number(st.borrowed))) chips.push(`借过的物性 ${st.borrowed}/4`);
  const chipBox = $('result-chips');
  if (chipBox) chipBox.innerHTML = chips.map((c) => `<span class="adv-result__chip">${esc(c)}</span>`).join('');
  const notes = Array.isArray(st.notes) ? st.notes.filter((n) => typeof n === 'string' && n.trim()) : [];
  const notesBox = $('result-notes');
  if (notesBox) notesBox.innerHTML = notes.map((n) => `<li>${esc(n)}</li>`).join('');
  const againHint = $('result-again-hint');
  const homeHint = $('result-home-hint');
  if (againHint) againHint.textContent = local ? '两个人在同一块屏幕上再来一局' : '两个人都点「再玩一次」后，自动回到 3-2-1';
  if (homeHint) homeHint.textContent = local ? '回标题大厅，换一种玩法' : '回房间等待页，可以再来一局或等搭档';
  const againBtn = $('result-again-btn');
  if (againBtn) {
    againBtn.disabled = false;
    againBtn.classList.remove('is-waiting');
  }
  const homeBtn = $('result-home-btn');
  if (homeBtn) homeBtn.disabled = false;
  const rh = $('result-hint');
  if (rh) {
    rh.textContent = local
      ? '今晚这一局已经收进星光里。想再借一次，随时点「再玩一次」。'
      : '结算结果已经记在房间里。回房间会保留搭档；再玩一次要两个人都点。';
  }
  const overlay = $('adv-result');
  if (overlay) overlay.hidden = false;
  navEnable();
  navRefocus();
  upgradeKeyGlyphs(overlay);
  try {
    const ae = document.activeElement;
    if (ae && ae.closest && ae.closest('.adv-hud')) ae.blur();
  } catch {
    /* ignore */
  }
}
function handleGameOver(result) {
  if (S.screen !== 'game') return;
  const stats = result && result.stats && typeof result.stats === 'object' ? result.stats : {};
  const isQuit = Boolean(stats.quit) || (result && result.reason === 'quit');
  if (isQuit) {
    if (S.mode === 'lan') {
      if (S.quitRequested || true) {
        const btn = $('pause-confirm-btn');
        if (btn) btn.disabled = true;
        S.session
          .toLobby()
          .then((res) => {
            if (!res || !res.ok) {
              teardownGame({ silent: true });
              if (S.inRoom) enterLanRoom(S.room);
              else goHome();
              toast(res?.error || '已离开本局', { short: true });
            }
          })
          .catch(() => {});
        const status = $('pause-status');
        if (status) status.textContent = '正在回到借物铺…';
      }
      return;
    }
    teardownGame({ silent: true });
    goHome();
    toast('先回借物铺歇一会儿', { short: true });
    return;
  }
  showResult(result);
}
function resultAgain() {
  if (!S.resultShown) return;
  if (S.mode === 'local') {
    uiSfx('ui-confirm', 0.45);
    startLocalGame();
    return;
  }
  if (S.rematchPending) return;
  S.rematchPending = true;
  const btn = $('result-again-btn');
  if (btn) {
    btn.disabled = true;
    btn.classList.add('is-waiting');
  }
  const hint = $('result-again-hint');
  if (hint) hint.textContent = '已准备 · 等搭档也点「再玩一次」…';
  const rh = $('result-hint');
  if (rh) rh.textContent = '两个人都点后，会自动回到 3-2-1 重新开始。';
  uiSfx('ui-confirm', 0.45);
  S.session
    ?.rematch?.()
    .then((res) => {
      if (!res || res.ok === false) {
        S.rematchPending = false;
        if (btn) {
          btn.disabled = false;
          btn.classList.remove('is-waiting');
        }
        if (hint) hint.textContent = '两个人都点「再玩一次」后，自动回到 3-2-1';
        if (rh) rh.textContent = res?.error || '再来一局没有成功，可稍后再试或回房间';
        uiSfx('ui-error', 0.45);
      } else if (res.starting) {
        if (rh) rh.textContent = '双方都准备好了，正在回到 3-2-1…';
      }
    })
    .catch(() => {});
}
function resultHome() {
  if (!S.resultShown) return;
  uiSfx('ui-confirm', 0.45);
  if (S.mode === 'lan') {
    const btn = $('result-home-btn');
    if (btn) btn.disabled = true;
    S.session
      ?.toLobby?.()
      .then((res) => {
        if (!res || !res.ok) {
          if (btn) btn.disabled = false;
          toast(res?.error || '回房间失败，再试一次', { tone: 'error' });
          uiSfx('ui-error', 0.45);
        }
      })
      .catch(() => {});
    return;
  }
  teardownGame({ silent: true });
  goHome();
}

/* ========================================================================== *
 * 对局启动 / 清理
 * ========================================================================== */
function clearPreRollTimers() {
  for (const t of S.preRollTimers) clearTimeout(t);
  S.preRollTimers = [];
}
function teardownGame(opts = {}) {
  S.gameToken += 1;
  clearPreRollTimers();
  clearTimeout(S.actCardTimer);
  clearTimeout(S.hudToastTimer);
  if (S.modalOpen) closeModal({ silent: true });
  try {
    if (S.controller) S.controller.destroy();
    else S.renderer?.destroy?.();
  } catch {
    /* ignore */
  }
  S.controller = null;
  S.renderer = null;
  S.rendererFallback = false;
  S.rendererError = '';
  S.localSim = null;
  S.latestSnap = null;
  S.latestResult = null;
  S.pendingState = null;
  S.pendingEvents = [];
  S.lastStartPayload = null;
  S.resultShown = false;
  S.pauseConfirm = null;
  S.quitRequested = false;
  S.rematchPending = false;
  S.actCardSeen = null;
  S.fatalMode = null;
  S.mode = null;
  S.lastHudSig = { players: '', bag: '', prompts: '', hint: '', mini: '' };
  clearTimeout(S.actCardTimer);
  clearTimeout(S.hudToastTimer);
  const stage = $('adv-stage');
  if (stage) {
    try {
      stage.replaceChildren();
    } catch {
      /* ignore */
    }
  }
  for (const id of ['adv-preroll', 'adv-act-card', 'adv-ending', 'adv-pause', 'adv-result', 'adv-fatal']) {
    const node = $(id);
    if (node) node.hidden = true;
  }
  const toastBox = $('hud-toast');
  if (toastBox) toastBox.hidden = true;
  const mini = $('hud-mini');
  if (mini) mini.hidden = true;
  for (const id of ['hud-players', 'hud-bag', 'hud-prompts']) {
    const node = $(id);
    if (node) node.innerHTML = '';
  }
  if (!opts.silent) {
    /* caller 负责跳转与场景音乐 */
  }
  try {
    if (S.screen !== 'game') navEnable();
  } catch {
    /* ignore */
  }
}
async function setupLanGame(payload, token) {
  try {
    const r = await createAdventureRenderer({
      container: $('adv-stage'),
      mode: 'lan',
      mySlot: S.mySlot,
      input: S.input,
      quality: S.quality,
      levels: S.levels,
      force2d: S.testMode && PARAMS.get('render') === '2d',
    });
    if (token !== S.gameToken || S.screen !== 'game') {
      r.view?.destroy?.();
      return;
    }
    S.renderer = r.view;
    S.rendererFallback = Boolean(r.fallback);
    S.rendererError = r.error || '';
    if (r.fallback) console.info('[adventure-shell] 3D 渲染器未就绪，先用 2D 占位视图：', r.error || '');
    const controller = createGameController({
      mode: 'lan',
      mySlot: S.mySlot,
      input: S.input,
      renderer: r.view,
      audio: S.audio,
      session: S.session,
      startAt: Number(payload.startAt) || 0,
      serverNow: () => S.session?.serverNow?.() ?? Date.now(),
      players: Array.isArray(payload.players) ? payload.players : undefined,
      renderEvery: S.testMode ? 5 : 1,
      hooks: {
        onSnapshot: onGameSnapshot,
        onEvent: onGameEvent,
        onError: (msg) => showFatal(msg, 'lan'),
      },
    });
    S.controller = controller;
    controller.start();
    if (S.pendingState) {
      const pending = S.pendingState;
      S.pendingState = null;
      controller.handleState(pending);
    }
    for (const evt of S.pendingEvents.splice(0)) controller.handleEvent(evt);
  } catch (err) {
    if (token !== S.gameToken) return;
    showFatal(err && err.message ? err.message : '场景加载失败', 'lan');
  }
}
function startLanGame(payload) {
  if (!payload || (payload.gameId && payload.gameId !== GAME_ID)) {
    if (payload && payload.gameId) toast('房间切到了别的游戏', { tone: 'warn' });
    return;
  }
  teardownGame({ silent: true });
  const token = S.gameToken + 1;
  S.gameToken = token;
  S.mode = 'lan';
  S.mySlot = S.session?.getMySlot?.() ?? S.mySlot;
  S.lastStartPayload = payload;
  S.pendingState = null;
  S.pendingEvents = [];
  S.latestSnap = null;
  S.latestResult = null;
  S.resultShown = false;
  S.actCardSeen = null;
  S.lastHudSig = { players: '', bag: '', prompts: '', hint: '', mini: '' };
  S.busy = {};
  S.lastCanStart = false;
  showScreen('game');
  try {
    S.input?.setMode?.('lan', S.mySlot);
  } catch {
    /* ignore */
  }
  navDisable();
  unlockAudio();
  setScene('shop');
  showLanPrelude(payload, token);
  const hud = $('adv-hud');
  // HUD 初始占位：由第一帧快照填充；预卷期间先显示幕标题
  const noEl = $('hud-act-no');
  const titleEl = $('hud-act-title');
  const enEl = $('hud-act-en');
  const meta = actMeta(0);
  if (noEl) noEl.textContent = `第${ACT_CN[meta.no] || '一'}幕`;
  if (titleEl) titleEl.textContent = meta.title;
  if (enEl) enEl.textContent = meta.en;
  if ($('hud-players')) $('hud-players').innerHTML = '';
  if ($('hud-bag')) $('hud-bag').innerHTML = '';
  if ($('hud-prompts')) $('hud-prompts').innerHTML = '';
  if (hud) hud.setAttribute('aria-hidden', 'false');
  setupLanGame(payload, token);
}
function onLocalPrelude(info) {
  const overlay = $('adv-preroll');
  if (!overlay) return;
  if (!info) {
    overlay.hidden = true;
    return;
  }
  overlay.hidden = false;
  const kicker = $('preroll-kicker');
  const act = $('preroll-act');
  const note = $('preroll-note');
  const count = $('preroll-count');
  const cn = ACT_CN[info.actNo] || String(info.actNo || '一');
  if (kicker) kicker.textContent = info.go ? 'GO · 出发' : 'READY · 准备出发';
  if (act) act.textContent = `第${cn}幕 · ${info.actTitle || ''}`;
  if (note) note.textContent = S.padCount === 1
    ? '本地同屏 · 键盘/鼠标 → 小取（P1） / 唯一手柄 → 小予（P2）'
    : '本地同屏 · 手柄 1 → 小取 / 手柄 2 → 小予';
  if (count) {
    count.textContent = info.count;
    count.classList.toggle('is-go', Boolean(info.go));
    count.classList.remove('is-pop');
    void count.offsetWidth;
    count.classList.add('is-pop');
  }
}
async function setupLocalGame(token) {
  try {
    if (!S.mod.sim) S.mod.sim = await importAdventureModule('./shared/sim.js');
    if (!S.mod.sim || typeof S.mod.sim.createSimulation !== 'function') throw new Error('关卡模拟还没准备好（shared/sim.js 未就绪）');
    if (token !== S.gameToken || S.screen !== 'game') return;
    let sim;
    try {
      sim = S.mod.sim.createSimulation({
        mode: 'local',
        players: [
          { slot: 0, name: '小取' },
          { slot: 1, name: '小予' },
        ],
      });
    } catch (err) {
      throw new Error(err && err.message ? err.message : '关卡数据加载失败');
    }
    if (token !== S.gameToken || S.screen !== 'game') return;
    S.localSim = sim;
    const r = await createAdventureRenderer({
      container: $('adv-stage'),
      mode: 'local',
      mySlot: 0,
      input: S.input,
      quality: S.quality,
      levels: S.levels,
      force2d: S.testMode && PARAMS.get('render') === '2d',
    });
    if (token !== S.gameToken || S.screen !== 'game') {
      r.view?.destroy?.();
      return;
    }
    S.renderer = r.view;
    S.rendererFallback = Boolean(r.fallback);
    S.rendererError = r.error || '';
    if (r.fallback) console.info('[adventure-shell] 3D 渲染器未就绪，先用 2D 占位视图：', r.error || '');
    const controller = createGameController({
      mode: 'local',
      mySlot: 0,
      input: S.input,
      renderer: r.view,
      audio: S.audio,
      sim,
      players: [
        { slot: 0, name: '小取' },
        { slot: 1, name: '小予' },
      ],
      renderEvery: S.testMode ? 5 : 1,
      hooks: {
        onSnapshot: onGameSnapshot,
        onEvent: onGameEvent,
        onPrelude: onLocalPrelude,
        onOver: handleGameOver,
        onError: (msg) => showFatal(msg, 'local'),
      },
    });
    S.controller = controller;
    controller.start();
  } catch (err) {
    if (token !== S.gameToken) return;
    showFatal(err && err.message ? err.message : '本地游戏启动失败', 'local');
  }
}
function startLocalGame() {
  refreshPads();
  // 1 只手柄 + 键盘即可开始（键盘/鼠标 → P1，唯一手柄 → P2）；0 手柄时 P2 没有输入设备，仍不能开。
  const enough = S.padCount >= 1 || S.testMode;
  if (!enough) {
    updateLocalView();
    toast('本地同屏至少需要 1 只手柄（键盘/鼠标可当 P1；0 手柄时请用完整版局域网双人）', { tone: 'warn' });
    uiSfx('ui-error', 0.45);
    return;
  }
  if (S.busy.localStart) return;
  S.busy.localStart = true;
  teardownGame({ silent: true });
  const token = S.gameToken + 1;
  S.gameToken = token;
  S.mode = 'local';
  S.mySlot = 0;
  S.latestSnap = null;
  S.latestResult = null;
  S.resultShown = false;
  S.actCardSeen = 0;
  S.lastHudSig = { players: '', bag: '', prompts: '', hint: '', mini: '' };
  showScreen('game');
  try {
    S.input?.setMode?.('local', 0);
  } catch {
    /* ignore */
  }
  navDisable();
  unlockAudio();
  setScene('shop');
  const meta = actMeta(0);
  const noEl = $('hud-act-no');
  const titleEl = $('hud-act-title');
  const enEl = $('hud-act-en');
  if (noEl) noEl.textContent = `第${ACT_CN[meta.no] || '一'}幕`;
  if (titleEl) titleEl.textContent = meta.title;
  if (enEl) enEl.textContent = meta.en;
  const playersBox = $('hud-players');
  if (playersBox) playersBox.innerHTML = '';
  const bagBox = $('hud-bag');
  if (bagBox) bagBox.innerHTML = '';
  const promptsBox = $('hud-prompts');
  if (promptsBox) promptsBox.innerHTML = '';
  const hintEl = $('hud-time');
  if (hintEl) hintEl.textContent = '00:00';
  setupLocalGame(token).finally(() => {
    S.busy.localStart = false;
  });
}

/* ========================================================================== *
 * 联机会话回调
 * ========================================================================== */
function onConnection(connected) {
  S.connected = Boolean(connected);
  if (connected) {
    if (S.everConnected && S.wasDisconnected && S.screen !== 'boot') toast('网络已恢复', { tone: 'ok', short: true });
    S.everConnected = true;
    S.wasDisconnected = false;
  } else {
    if (S.everConnected && S.screen !== 'boot' && !S.wasDisconnected) {
      S.wasDisconnected = true;
      toast('网络断开了，正在重连…（座位保留 10 秒）', { tone: 'warn', duration: 2800 });
    }
  }
}
function handleRoom(room) {
  if (room === null) {
    S.room = null;
    S.inRoom = false;
    S.lastCanStart = false;
    if (S.screen === 'game') {
      teardownGame({ silent: true });
      goHome();
    } else if (S.screen === 'lan') {
      S.lanView = 'entry';
      S.joinError = '';
      refreshLan();
      navRefocus();
    }
    return;
  }
  S.room = room;
  S.inRoom = Boolean(S.session?.isInRoom?.());
  S.mySlot = S.session?.getMySlot?.() ?? S.mySlot;
  if (S.screen === 'lan') {
    if (room.phase === 'waiting') {
      if (S.lanView !== 'room') {
        S.lanView = 'room';
        refreshLan();
        navRefocus();
      } else {
        refreshLan();
      }
      ensureRoomConfig(room);
    } else {
      refreshLan();
    }
    return;
  }
  if (S.screen === 'game') {
    if (room.phase === 'waiting') {
      const wasQuit = S.quitRequested;
      teardownGame({ silent: true });
      if (S.inRoom && S.session?.isInRoom?.()) {
        enterLanRoom(room);
        if (wasQuit) toast('已回到借物铺', { short: true });
      } else {
        goHome();
      }
    } else if (room.phase === 'over' && S.resultShown) {
      updateResultRematchUI(room);
    }
    return;
  }
}
function handleNotice(notice) {
  const type = notice && notice.type;
  if (type === 'player-joined') toast('搭档入座了', { tone: 'ok', short: true });
  else if (type === 'opponent-left') toast('搭档离开了房间', { tone: 'warn' });
  else if (type === 'opponent-timeout') toast('搭档掉线超时了，房间还在等你', { tone: 'warn' });
}
function handleAborted(payload) {
  if (S.screen !== 'game') return;
  const reason = payload && payload.reason ? String(payload.reason) : 'interrupted';
  const map = {
    'player-left': '搭档离开了房间',
    'opponent-disconnected': '搭档掉线了',
    'opponent-timeout': '搭档掉线超时了',
    'host-left': '房主离开了',
    replaced: '座位被另一个窗口接管了',
  };
  teardownGame({ silent: true });
  toast(`对局中断：${map[reason] || reason}`, { tone: 'warn', duration: 3200 });
  if (S.inRoom && S.session?.isInRoom?.()) {
    S.lanView = 'room';
    showScreen('lan');
    refreshLan();
    navRefocus();
    ensureRoomConfig(S.room);
  } else {
    goHome();
  }
}
function handleSessionLost(message) {
  teardownGame({ silent: true });
  S.room = null;
  S.inRoom = false;
  S.lanView = 'entry';
  S.mode = null;
  S.leaving = false;
  goHome();
  toast(message || '房间座位已失效，请重新开房或加入', { tone: 'error', duration: 3600 });
}
function handleBoot(info) {
  S.bootResolved = true;
  clearTimeout(S.bootTimer);
  if (!info) return;
  if (info.auto === 'resume' || info.auto === 'join') {
    hideBoot();
    cleanRoomParam();
    S.joinError = '';
    enterLanRoom(info.room || S.session?.getRoom?.(), { focus: true });
    if (info.auto === 'resume' && S.hadStoredSession) toast('已回到刚才的房间', { short: true });
  } else if (info.auto === 'join-failed') {
    hideBoot();
    S.joinCode = cleanCode(info.code || URL_ROOM || '');
    S.joinError = info.error || '没能加入房间，再核对一下暗号';
    S.joinBusy = false;
    S.lanView = 'join';
    S.lanView = 'join';
    showScreen('lan');
    refreshLan();
    if (!S.nav) setTimeout(focusInitialFallback, 20);
  } else {
    hideBoot();
    if (S.screen === 'boot') {
      if (URL_ROOM && URL_ROOM.length > 0 && URL_ROOM.length < 4) {
        S.joinCode = URL_ROOM;
        S.lanView = 'join';
        showScreen('lan');
        refreshLan();
      } else {
        showScreen('home');
      }
    }
    if (S.hadStoredSession) toast('上次的房间已经打烊了', { short: true });
  }
}
function handleLanState(snapshot) {
  if (S.mode !== 'lan' || S.screen !== 'game') return;
  if (!snapshot || typeof snapshot !== 'object') return;
  if (S.controller) {
    S.controller.handleState(snapshot);
  } else {
    S.pendingState = snapshot;
    S.latestSnap = snapshot;
  }
}
function handleLanStart(payload) {
  if (!payload || typeof payload !== 'object') return;
  startLanGame(payload);
}
function handleLanOver(result) {
  handleGameOver(result || {});
}
function handleLanEvent(evt) {
  if (!evt || typeof evt !== 'object') return;
  if (S.controller) S.controller.handleEvent(evt);
  else if (S.pendingEvents.length < 400 && S.mode === 'lan' && S.screen === 'game') S.pendingEvents.push(evt);
}

/* ========================================================================== *
 * 操作分发
 * ========================================================================== */
async function handleAction(action, target) {
  const inHud = Boolean(target && target.closest && target.closest('.adv-hud'));
  switch (action) {
    case 'go-local': {
      uiSfx('ui-confirm', 0.45);
      refreshPads();
      try {
        S.input?.setMode?.('local', 0);
      } catch {
        /* ignore */
      }
      S.lanView = S.inRoom ? 'room' : 'entry';
      showScreen('local');
      updateLocalView();
      return;
    }
    case 'go-lan': {
      if (STATIC_SITE) {
        toast('当前是 GitHub Pages 静态试玩版：本地同屏可玩；局域网双人请在本机启动完整版。', { duration: 3600 });
        return;
      }
      uiSfx('ui-confirm', 0.45);
      refreshPads();
      if (S.session?.isInRoom?.()) {
        S.lanView = 'room';
        showScreen('lan');
        refreshLan();
        navRefocus();
        ensureRoomConfig(S.room);
      } else {
        S.lanView = 'entry';
        S.joinError = '';
        showScreen('lan');
        refreshLan();
        navRefocus();
      }
      return;
    }
    case 'go-controls':
      openControlsScreen();
      return;
    case 'controls-back':
      closeControlsScreen();
      return;
    case 'lan-back': {
      if (S.session?.isInRoom?.() && S.inRoom) {
        await leaveRoomToHome();
        return;
      }
      if (S.lanView === 'join') {
        uiSfx('ui-back', 0.45);
        S.joinBusy = false;
        S.joinError = '';
        setLanView('entry');
        return;
      }
      uiSfx('ui-back', 0.45);
      goHome();
      return;
    }
    case 'local-back':
      uiSfx('ui-back', 0.45);
      goHome();
      return;
    case 'local-start':
      startLocalGame();
      return;
    case 'lan-create':
      createRoomAndEnter();
      return;
    case 'lan-join-open':
      uiSfx('ui-open', 0.4);
      openJoinView();
      return;
    case 'lan-join-back':
      uiSfx('ui-back', 0.45);
      S.joinBusy = false;
      S.joinError = '';
      setLanView('entry');
      return;
    case 'lan-join-clear':
      clearJoinCode();
      return;
    case 'lan-join-submit':
      submitJoin();
      return;
    case 'lan-leave':
      await leaveRoomToHome();
      return;
    case 'lan-start':
      await startLanFromRoom();
      return;
    case 'lan-copy-code': {
      const code = cleanCode(S.room?.code || S.session?.getCode?.() || '');
      if (code) await copyText(code, `已复制暗号 ${code}`);
      return;
    }
    case 'lan-copy-link': {
      const code = cleanCode(S.room?.code || S.session?.getCode?.() || '');
      if (code) await copyText(inviteLink(code), '已复制邀请链接');
      return;
    }
    case 'toggle-mute':
      toggleMute();
      if (inHud) target.blur();
      return;
    case 'toggle-fs':
      toggleFullscreen();
      if (inHud) target.blur();
      return;
    case 'game-pause':
      pauseFromHud();
      target?.blur?.();
      return;
    case 'pause-resume':
      resumeFromPause();
      return;
    case 'pause-restart':
      openPauseConfirm('restart');
      return;
    case 'pause-quit':
      openPauseConfirm('quit');
      return;
    case 'pause-cancel':
      clearPauseConfirm();
      uiSfx('ui-back', 0.35);
      navRefocus();
      return;
    case 'pause-confirm':
      confirmPauseAction();
      return;
    case 'pause-controls':
      openControlsModal();
      return;
    case 'modal-close':
      closeModal();
      return;
    case 'result-again':
      resultAgain();
      return;
    case 'result-home':
      resultHome();
      return;
    case 'fatal-retry':
      fatalRetry();
      return;
    case 'fatal-back':
      fatalBack();
      return;
    default:
      break;
  }
}
async function copyText(text, okMsg) {
  if (!text) return;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) throw new Error('copy failed');
    }
    toast(okMsg || '已复制', { tone: 'ok', short: true });
    uiSfx('ui-confirm', 0.35);
  } catch {
    toast('复制失败：请手动选中文字复制', { tone: 'error' });
    uiSfx('ui-error', 0.4);
  }
}

/* ========================================================================== *
 * 测试钩子（仅 ?test=1）
 * ========================================================================== */
function installTestHooks() {
  if (!TEST_MODE) return;
  window.__adventureTest = {
    mode: () => S.mode,
    screen: () => S.screen,
    lanView: () => S.lanView,
    act: () => (S.latestSnap ? S.latestSnap.act : null),
    actName: () => (S.latestSnap ? S.latestSnap.actName : null),
    phase: () => (S.latestSnap ? S.latestSnap.phase : null),
    snapshot: () => {
      if (!S.latestSnap) return null;
      try {
        return JSON.parse(JSON.stringify(S.latestSnap));
      } catch {
        return null;
      }
    },
    sendInput: (slot, payload) => {
      if (!payload || typeof payload !== 'object') return false;
      if (S.mode === 'local' && S.localSim) {
        try {
          S.localSim.input(Number(slot) === 1 ? 1 : 0, payload);
          return true;
        } catch {
          return false;
        }
      }
      if (S.mode === 'lan' && S.session && typeof S.session.sendInput === 'function') {
        // LAN：服务器按 socket 座位归属输入，slot 参数被忽略（等价于键盘/手柄的 game:input）
        return Boolean(S.session.sendInput(payload));
      }
      return false;
    },
    local: () =>
      S.mode === 'local'
        ? { sim: S.localSim, controller: S.controller, renderer: S.renderer, input: S.input }
        : null,
    session: () => S.session,
    room: () => (S.room ? JSON.parse(JSON.stringify(S.room)) : null),
    mySlot: () => S.mySlot,
    status: () => ({
      screen: S.screen,
      mode: S.mode,
      mySlot: S.mySlot,
      lanView: S.lanView,
      inRoom: S.inRoom,
      roomCode: S.room?.code || null,
      connected: Boolean(S.session?.isConnected?.()),
      controller: Boolean(S.controller),
      rendererFallback: S.rendererFallback,
      rendererError: S.rendererError,
      quality: S.quality,
      resultShown: S.resultShown,
      testMode: TEST_MODE,
      pads: S.padCount,
    }),
    // 只读辅助：当前 HUD 数据（避免 QA 解析 DOM）
    hud: () => ({
      prompts: S.latestSnap?.prompts || null,
      bag: S.latestSnap?.bag || [],
      selected: S.latestSnap?.selected || null,
      mini: S.latestSnap?.mini || null,
      checkpoint: S.latestSnap?.checkpoint ?? null,
    }),
  };
  // 兼容只读别名：QA/调试脚本统一用 getSnapshot() 读取最新快照（不提供改状态/传送接口）
  window.__adventureTest.getSnapshot = window.__adventureTest.snapshot;
  window.__adventureTest.snap = window.__adventureTest.snapshot;
}

/* ========================================================================== *
 * 启动
 * ========================================================================== */
function hideBoot() {
  const boot = $('adv-boot');
  if (!boot || boot.hidden) return;
  boot.classList.add('is-out');
  boot.hidden = true;
}
function setBootText(text) {
  const node = $('adv-boot-text');
  if (node && text) node.textContent = text;
}
function onNavSound(e) {
  const action = e && e.detail ? e.detail.action : '';
  if (action === 'focus' || action === 'tab') uiSfx('ui-move', 0.26);
  else if (action === 'back') uiSfx('ui-back', 0.35);
  else if (action === 'pause') uiSfx('ui-pause', 0.35);
}
function onDocumentClick(e) {
  unlockAudio();
  const target = e.target;
  if (!target || !target.closest) return;
  const osk = target.closest('[data-osk]');
  if (osk) {
    e.preventDefault();
    onOskKey(osk.getAttribute('data-osk'));
    return;
  }
  const actionEl = target.closest('[data-action]');
  if (!actionEl) return;
  const action = actionEl.getAttribute('data-action');
  if (!action) return;
  if (actionEl.disabled) return;
  if (action !== 'modal-close') e.preventDefault();
  if (!['toggle-mute', 'toggle-fs', 'modal-close'].includes(action)) uiSfx('ui-confirm', 0.34);
  handleAction(action, actionEl, e);
}
function onWindowKeyDown(e) {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const target = e.target;
  if (isTypingTarget(target)) return;
  // 屏幕键盘：物理键盘直接敲字母数字 / 退格 / 回车
  if (S.screen === 'lan' && S.lanView === 'join' && !S.modalOpen) {
    if (/^[a-zA-Z0-9]$/.test(e.key)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      addJoinChar(e.key.toUpperCase());
      return;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      e.stopImmediatePropagation();
      deleteJoinChar();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!S.joinBusy) submitJoin();
      return;
    }
    return;
  }
  if (e.code === 'KeyM') {
    if (S.modalOpen) return;
    e.preventDefault();
    toggleMute();
  }
}
function bindStaticListeners() {
  document.addEventListener('click', onDocumentClick);
  window.addEventListener('keydown', onWindowKeyDown, true);
  document.addEventListener('adventure:nav', onNavSound);
  window.addEventListener('adventure:audio-muted', () => refreshMuteUI());
  window.addEventListener('borrowed-wonders:audio-muted', () => refreshMuteUI());
  window.addEventListener('fullscreenchange', () => {
    document.body.classList.toggle('is-fullscreen', Boolean(document.fullscreenElement));
  });
  window.addEventListener('pagehide', () => {
    // 不主动 leave：保留座位 10 秒，刷新/返回可自动续座
  });
  window.addEventListener('beforeunload', () => {
    // 同上
  });
  const unlock = () => unlockAudio();
  window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
  window.addEventListener('keydown', unlock, { capture: true });
  setInterval(() => {
    if (S.screen !== 'game' && !S.leaving) refreshPads();
  }, 700);
}
async function loadCoreModules() {
  const [inputMod, navMod, psMod, audioMod, propsMod, levelsMod] = await Promise.all([
    importAdventureModule('./input.js'),
    importAdventureModule('./nav.js'),
    importAdventureModule('./ps-glyphs.js'),
    importAdventureModule('./audio.js'),
    importAdventureModule('./shared/properties.js'),
    importAdventureModule('./shared/levels.js'),
  ]);
  S.mod.input = inputMod;
  S.mod.nav = navMod;
  S.mod.ps = psMod;
  S.mod.audio = audioMod;
  S.mod.props = propsMod;
  S.mod.levels = levelsMod;
  if (propsMod && propsMod.PROPS) S.props = { ...PROP_FALLBACK, ...propsMod.PROPS };
  if (levelsMod && Array.isArray(levelsMod.ACTS) && levelsMod.ACTS.length) S.levels = levelsMod;
  if (inputMod && typeof inputMod.createInputManager === 'function') {
    try {
      S.input = inputMod.createInputManager({ mode: 'lan', mySlot: 0 });
      S.input.on?.('connection', () => refreshPads());
    } catch (err) {
      console.warn('[adventure-shell] input 初始化失败:', err);
      S.input = null;
    }
  }
  if (navMod && typeof navMod.createNav === 'function') {
    try {
      S.nav = navMod.createNav({ input: S.input || undefined });
    } catch (err) {
      console.warn('[adventure-shell] nav 初始化失败:', err);
      S.nav = null;
    }
  }
  if (audioMod && typeof audioMod.createAdventureAudio === 'function') {
    try {
      S.audio = audioMod.createAdventureAudio();
      setScene('hub');
    } catch (err) {
      console.warn('[adventure-shell] audio 初始化失败:', err);
      S.audio = null;
    }
  }
  S.ps = psMod || null;
  upgradeKeyGlyphs(document);
  upgradeNavCursor();
  refreshMuteUI();
}
/** 静态托管（GitHub Pages）专属：隐藏联机入口、把品牌/返回链接指向上一级展示页、加一行说明。 */
function applyStaticSiteUI() {
  const lanBtn = document.getElementById('btn-lan');
  if (lanBtn) {
    lanBtn.hidden = true;
    lanBtn.style.display = 'none';
    lanBtn.removeAttribute('data-nav');
    lanBtn.setAttribute('aria-hidden', 'true');
  }
  const actions = document.querySelector('.adv-home-actions');
  if (actions && !document.getElementById('adv-static-note')) {
    const note = document.createElement('p');
    note.id = 'adv-static-note';
    note.className = 'adv-inline-status';
    note.style.cssText = 'margin:10px 0 0;padding:10px 14px;border:1px solid rgba(255,207,110,.28);border-radius:14px;background:rgba(12,8,30,.5);color:rgba(255,246,228,.82);font-size:13px;line-height:1.7;';
    note.innerHTML = '<b style="color:#ffcf6e">GitHub Pages 静态试玩版</b> · 本地同屏可玩（一台电脑/电视 + 两只手柄，或 1 只手柄 + 键盘/鼠标）；局域网双人与 2D 电玩街需要在本机启动完整版。';
    actions.insertAdjacentElement('afterend', note);
  }
  document.querySelectorAll('a[href="/"]').forEach((a) => {
    a.setAttribute('href', '../');
  });
}
function initSession() {
  const stored = readStoredSession();
  S.hadStoredSession = Boolean(stored);
  S.session = createLanSession({
    urlRoom: URL_ROOM,
    handlers: {
      boot: handleBoot,
      connection: onConnection,
      room: handleRoom,
      notice: handleNotice,
      'game-start': handleLanStart,
      state: handleLanState,
      event: handleLanEvent,
      over: handleLanOver,
      aborted: handleAborted,
      'session-lost': handleSessionLost,
      replaced: () => handleSessionLost('你在另一个窗口接管了这个座位'),
      error: (err) => {
        toast((err && err.message) || '联机出错，请刷新重试', { tone: 'error' });
      },
    },
  });
  S.session.connect();
}
async function init() {
  if (S.initialized) return;
  S.initialized = true;
  bindStaticListeners();
  installTestHooks();
  S.quality = resolveQuality(PARAMS);
  if (!STATIC_SITE) {
    fetchLanInfo().then((info) => {
      S.lanInfo = info || null;
      if (S.screen === 'lan' && S.lanView === 'room') refreshRoomUI();
    }).catch(() => {});
  }
  await loadCoreModules();
  refreshPads();
  if (!STATIC_SITE) initSession();
  if (STATIC_SITE) applyStaticSiteUI();
  const stored = STATIC_SITE ? null : readStoredSession();
  const autoPending = !STATIC_SITE && Boolean(URL_ROOM || (stored && S.hadStoredSession));
  if (autoPending) {
    setBootText(URL_ROOM ? '正在加入搭档的房间…' : '正在回到借物铺…');
    S.bootTimer = setTimeout(() => {
      if (S.bootResolved) return;
      S.bootResolved = true;
      hideBoot();
      S.joinCode = URL_ROOM;
      S.joinError = '连接不上房间：确认两台设备在同一个 Wi-Fi，或让搭档重新开房后重试';
      S.lanView = 'join';
      showScreen('lan');
      refreshLan();
    }, 6500);
  } else {
    hideBoot();
    showScreen('home');
    refreshPads();
  }
  // 若没有 nav（nav.js 缺失），用键盘焦点兜底；有 nav 时 showScreen 已启用
  setTimeout(() => {
    if (S.screen === 'home' && !S.nav) focusInitialFallback();
  }, 40);
}

/* 全局错误兜底：把异常显示在控制台，不阻塞界面 */
window.addEventListener('error', (e) => {
  if (S.screen === 'boot') {
    hideBoot();
    if (!S.bootResolved) {
      S.bootResolved = true;
      clearTimeout(S.bootTimer);
      showScreen('home');
    }
  }
  console.warn('[adventure-shell] window error:', e && e.message ? e.message : e);
});
window.addEventListener('unhandledrejection', (e) => {
  console.warn('[adventure-shell] unhandled rejection:', e && e.reason ? e.reason : e);
});

init().catch((err) => {
  console.warn('[adventure-shell] 初始化失败:', err);
  hideBoot();
  try {
    S.bootResolved = true;
    showScreen('home');
  } catch {
    /* ignore */
  }
});
