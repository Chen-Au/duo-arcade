// 双人电玩街 · 客户端主控
// 负责：首页/大厅/游戏壳层、Socket.IO 房间流程、预卷、结算层、音效与状态同步。
import { audio } from './audio.js';
import { GAMES, GAME_BY_ID, PLAYER_COLORS, ZONES } from './game-meta.js';

const SESSION_KEY = 'duo-arcade-session';
const NAME_KEY = 'duo-arcade-name';
const PROFILE_KEY = 'duo-arcade-profile-id';
const PRE_ROLL_FALLBACK = 3200;
const GRACE = 10000;

const state = {
  screen: 'home',
  room: null,
  mySlot: 0,
  session: null,
  lanInfo: null,
  clockOffset: 0,
  runtime: null,
  result: null,
  resultTimer: null,
  qrOpen: false,
  modalOpen: false,
  pending: new Set(),
  prefetched: new Set(),
  cssLoaded: new Set(),
  toasts: new Map(),
  copyHint: null,
  confetti: null,
  audioUnlocked: false,
  spokenWelcome: false,
  resuming: false,
  connected: false,
  joinPrefill: '',
  lastFocus: null,
  zoneTab: 'all',
  lobbyPicksBuilt: false,
};

let socket = null;
let clockTimer = null;
let prefetchFor = null;
let connectErrorShownAt = 0;

/* ---------------- 基础工具 ---------------- */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const node = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function setText(target, text) {
  const el = typeof target === 'string' ? node(target) : target;
  if (!el) return null;
  el.textContent = text == null ? '' : String(text);
  return el;
}

function setHidden(target, hidden) {
  const el = typeof target === 'string' ? node(target) : target;
  if (el) el.hidden = Boolean(hidden);
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sfx(name, opts = {}) {
  try {
    audio.sfx(name, opts);
  } catch {
    /* 音频失败不应影响游戏 */
  }
}

function music(track) {
  try {
    audio.startMusic(track);
  } catch {
    /* ignore */
  }
}

function stopMusic() {
  try {
    audio.stopMusic?.();
  } catch {
    /* ignore */
  }
}

function say(name, opts = {}) {
  try {
    if (typeof audio.say === 'function') audio.say(name, opts);
  } catch {
    /* 语音是彩蛋，失败不影响游戏 */
  }
}

function maybeSpeakWelcome() {
  if (state.spokenWelcome || state.screen !== 'lobby' || !state.audioUnlocked) return;
  try {
    if (typeof audio.isMuted === 'function' && audio.isMuted()) return;
  } catch {
    /* ignore */
  }
  state.spokenWelcome = true;
  setTimeout(() => {
    if (state.screen === 'lobby' && state.audioUnlocked) say('welcome', { gain: 0.72 });
  }, 380);
}

function serverNow() {
  return Date.now() + state.clockOffset;
}

function sanitizeCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
}

// 浏览器持久身份：只用于给「同一对设备」匹配本地存档，不是账号，不上传昵称。
// 取不到 localStorage（隐私模式等）就返回空字符串，服务端会退回用双方昵称匹配。
function loadProfileId() {
  try {
    let id = localStorage.getItem(PROFILE_KEY);
    if (!id) {
      const random =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().replace(/-/g, '')
          : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
      id = `duo_${random}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
      localStorage.setItem(PROFILE_KEY, id);
    }
    return String(id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  } catch {
    return '';
  }
}

const PLAYER_PROFILE_ID = loadProfileId();

function readSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data.code !== 'string' || typeof data.token !== 'string') return null;
    return { code: sanitizeCode(data.code), token: String(data.token), mySlot: Number(data.mySlot) || 0 };
  } catch {
    return null;
  }
}

function writeSession(next) {
  state.session = next;
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
  } catch {
    /* private mode 等 */
  }
}

function clearSession() {
  state.session = null;
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

/* ---------------- Toast ---------------- */

function removeToast(id) {
  const item = state.toasts.get(id);
  if (!item) return;
  state.toasts.delete(id);
  item.remove();
}

function makeToastEl(message, type = '') {
  const el = document.createElement('div');
  el.className = `toast${type ? ` toast--${type}` : ''}`;
  el.setAttribute('role', 'status');
  el.textContent = message;
  return el;
}

function toast(message, { type = '', duration = 3000, id = null } = {}) {
  if (id && state.toasts.has(id)) {
    const existing = state.toasts.get(id);
    const textEl = existing.el.querySelector('.toast__text') || existing.el;
    if (textEl) textEl.textContent = message;
    existing.el.className = `toast${type ? ` toast--${type}` : ''} is-show`;
    return existing.el;
  }
  const root = node('toast') || document.body;
  const el = makeToastEl(message, type);
  root.appendChild(el);
  const show = () => el.classList.add('is-show');
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(show);
  else show();
  let timer = null;
  const remove = () => {
    if (timer) clearTimeout(timer);
    el.classList.remove('is-show');
    setTimeout(() => {
      el.remove();
      if (id && state.toasts.get(id)?.el === el) state.toasts.delete(id);
    }, 280);
  };
  if (duration > 0) timer = setTimeout(remove, duration);
  if (id) state.toasts.set(id, { el, remove });
  return el;
}

function showConnectionToast(message) {
  toast(message, { type: 'error', id: 'connection', duration: 0 });
}

function hideConnectionToast() {
  removeToast('connection');
}

/* ---------------- 音频解锁 / 静音 ---------------- */

function updateMuteUI() {
  const btn = node('mute-toggle');
  if (!btn) return;
  let muted = false;
  try {
    muted = typeof audio.isMuted === 'function' ? Boolean(audio.isMuted()) : false;
  } catch {
    muted = false;
  }
  btn.classList.toggle('is-muted', muted);
  btn.setAttribute('aria-pressed', String(muted));
  btn.setAttribute('aria-label', muted ? '开启声音' : '静音');
  btn.title = muted ? '开启声音' : '静音';
}

function playContextMusic() {
  if (!state.audioUnlocked) return;
  if (state.screen === 'home' || state.screen === 'lobby') {
    music('hub');
  } else if (state.screen === 'game') {
    const id = state.runtime?.id || state.room?.gameId;
    const game = GAME_BY_ID[id];
    if (game && game.id !== 'beat-duel' && game.music) music(game.music);
  }
}

function unlockAudio() {
  if (state.audioUnlocked) return;
  state.audioUnlocked = true;
  Promise.resolve()
    .then(() => (typeof audio.unlock === 'function' ? audio.unlock() : null))
    .then(() => {
      updateMuteUI();
      playContextMusic();
      maybeSpeakWelcome();
    })
    .catch(() => {
      state.audioUnlocked = false;
    });
}

function toggleMute() {
  unlockAudio();
  try {
    if (typeof audio.toggleMuted === 'function') audio.toggleMuted();
  } catch {
    /* ignore */
  }
  updateMuteUI();
  try {
    if (typeof audio.isMuted === 'function' && !audio.isMuted()) {
      sfx('ui-ready', { gain: 0.55 });
      maybeSpeakWelcome();
    }
  } catch {
    /* ignore */
  }
}

/* ---------------- 屏幕 / 游戏生命周期 ---------------- */

function setScreen(name) {
  state.screen = name;
  for (const key of ['home', 'lobby', 'game']) {
    const el = node(`screen-${key}`);
    if (el) el.hidden = key !== name;
  }
  const app = node('app');
  if (app) app.dataset.screen = name;
  document.body.dataset.screen = name;
}

function hidePrelude() {
  const prelude = node('prelude');
  if (prelude) prelude.hidden = true;
  const screen = node('screen-game');
  if (screen) screen.classList.remove('is-preroll');
}

function stopConfetti() {
  const c = state.confetti;
  state.confetti = null;
  if (!c) return;
  if (c.raf) cancelAnimationFrame(c.raf);
  if (c.onResize) window.removeEventListener('resize', c.onResize);
  try {
    if (c.ownCanvas) c.canvas.remove();
    else if (c.ctx) c.ctx.clearRect(0, 0, c.w || 0, c.h || 0);
  } catch {
    /* ignore */
  }
}

function destroyRuntime() {
  const rt = state.runtime;
  state.runtime = null;
  if (!rt) return;
  rt.destroyed = true;
  for (const t of rt.preludeTimers || []) clearTimeout(t);
  rt.preludeTimers = [];
  if (rt.inst && typeof rt.inst.destroy === 'function') {
    try {
      rt.inst.destroy();
    } catch (err) {
      console.warn('[duo-arcade] 游戏 destroy 出错', err);
    }
  }
}

function cleanupGame() {
  if (state.resultTimer) {
    clearTimeout(state.resultTimer);
    state.resultTimer = null;
  }
  hidePrelude();
  stopConfetti();
  const layer = node('result-layer');
  if (layer) {
    layer.hidden = true;
    layer.classList.remove('is-win', 'is-lose', 'is-draw', 'is-p1', 'is-p2', 'is-coop', 'is-coop--fail');
    delete layer.dataset.winner;
  }
  setText('result-tape', 'FINAL RESULT · 赛果');
  const stats = node('result-stats');
  if (stats) stats.innerHTML = '';
  setText('result-hint', '');
  const copyHint = node('copy-hint');
  if (copyHint) copyHint.textContent = '';
  state.copyHint = null;
  destroyRuntime();
  const stage = node('stage');
  if (stage) stage.replaceChildren();
  state.result = null;
}

function enterHome({ keepRoom = false } = {}) {
  cleanupGame();
  closeModal();
  state.qrOpen = false;
  if (!keepRoom) state.room = null;
  state.result = null;
  setScreen('home');
  if (state.audioUnlocked) music('hub');
}

function enterLobby() {
  cleanupGame();
  closeModal();
  if (!state.room) {
    enterHome();
    return;
  }
  setScreen('lobby');
  if (state.audioUnlocked) music('hub');
  renderLobby();
  maybeSpeakWelcome();
}

function leaveRoom({ silent = false } = {}) {
  const hadRoom = Boolean(state.room || state.session);
  const wasGame = state.screen === 'game';
  cleanupGame();
  closeModal();
  clearSession();
  state.room = null;
  state.mySlot = 0;
  state.qrOpen = false;
  state.result = null;
  setScreen('home');
  if (state.audioUnlocked) music('hub');
  if (hadRoom && socket && socket.connected) {
    try {
      socket.emit('room:leave', {}, () => {});
    } catch {
      /* ignore */
    }
  }
  if (!silent && hadRoom) {
    toast(wasGame ? '已离开牌桌，本局结束' : '已离开房间', { duration: 1800 });
  }
}

/* ---------------- Socket / 服务器时钟 ---------------- */

function request(event, payload = {}, timeout = 6000) {
  return new Promise((resolve) => {
    if (!socket || !socket.connected) {
      resolve({ ok: false, error: '还没连上服务器，稍等一下再试' });
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: '服务器没有回应，请再试一次' });
    }, timeout);
    try {
      socket.emit(event, payload, (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res && typeof res === 'object' ? res : { ok: false, error: '服务器没有回应' });
      });
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, error: '发送失败，请再试一次' });
      }
    }
  });
}

async function syncClock() {
  if (!socket || !socket.connected) return;
  const samples = [];
  for (let i = 0; i < 3; i += 1) {
    const t0 = Date.now();
    const res = await new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        resolve(null);
      }, 1200);
      try {
        socket.emit('clock:sync', { t0 }, (r) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(r || null);
        });
      } catch {
        clearTimeout(timer);
        resolve(null);
      }
    });
    if (res && typeof res.t1 === 'number') {
      const t2 = Date.now();
      const rtt = t2 - t0;
      samples.push({ rtt, offset: res.t1 + rtt / 2 - t2 });
    }
    if (i < 2) await sleep(80);
  }
  if (samples.length) {
    samples.sort((a, b) => a.rtt - b.rtt);
    state.clockOffset = samples[0].offset;
  }
}

function initSocket() {
  if (typeof window.io !== 'function') {
    toast('联机脚本没有加载成功，刷新一下页面吧', { type: 'error', duration: 0 });
    return;
  }
  socket = window.io({
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 500,
    reconnectionDelayMax: 2800,
    timeout: 8000,
    transports: ['websocket', 'polling'],
  });

  socket.on('connect', () => {
    state.connected = true;
    hideConnectionToast();
    syncClock();
    if (state.session) {
      resumeSession();
    } else if (state.screen === 'game') {
      cleanupGame();
      enterHome();
    }
  });

  socket.on('disconnect', () => {
    state.connected = false;
    if (!socket || socket.active) {
      showConnectionToast('网络断开，正在重新连接…先别关页面');
    }
  });

  socket.on('connect_error', () => {
    state.connected = false;
    const now = Date.now();
    if (now - connectErrorShownAt > 4000) {
      connectErrorShownAt = now;
      showConnectionToast('连接不上服务器，正在重试…');
    }
  });

  socket.on('session:replaced', () => {
    toast('你在另一个窗口进入了这个房间', { type: 'error' });
    clearSession();
    cleanupGame();
    state.room = null;
    enterHome();
  });

  socket.on('room:update', onRoomUpdate);
  socket.on('room:notice', onRoomNotice);
  socket.on('game:start', onGameStart);
  socket.on('game:state', onGameState);
  socket.on('game:event', onGameEvent);
  socket.on('game:over', onGameOver);
  socket.on('game:aborted', onGameAborted);
}

async function resumeSession() {
  if (!state.session || state.resuming || !socket || !socket.connected) return;
  state.resuming = true;
  const session = state.session;
  const res = await request('room:resume', { code: session.code, token: session.token }, 5000);
  state.resuming = false;
  if (res && res.ok && res.room) {
    state.mySlot = res.slot;
    writeSession({ code: res.code, token: res.token, mySlot: res.slot });
    state.room = res.room;
    enterLobby();
    return;
  }
  clearSession();
  if (state.screen !== 'home') {
    cleanupGame();
    enterHome();
    if (res?.error) toast(res.error, { type: 'error' });
  }
}

/* ---------------- 房间事件 ---------------- */

function onRoomUpdate(room) {
  if (!room || !room.code) return;
  state.room = room;
  if (state.screen === 'game') {
    if (room.phase === 'waiting') {
      enterLobby();
    } else if (room.phase === 'over') {
      updateResultControls();
    }
    return;
  }
  if (state.screen === 'lobby') {
    renderLobby();
  }
}

function onRoomNotice(notice) {
  if (!notice || !notice.type) return;
  if (notice.type === 'player-joined') {
    sfx('ui-join', { gain: 0.8 });
    toast(`${notice.name || '对手'} 入座了`, { type: 'good', duration: 2200 });
  } else if (notice.type === 'opponent-left') {
    sfx('ui-unready', { gain: 0.6 });
    toast(`${notice.name || '对手'} 离开了房间`, { type: 'error', duration: 2600 });
  } else if (notice.type === 'opponent-timeout') {
    sfx('ui-unready', { gain: 0.6 });
    toast(`${notice.name || '对手'} 掉线太久，座位空出来了`, { type: 'error', duration: 3000 });
  }
}

/* ---------------- 大厅渲染 ---------------- */

function baseUrl() {
  const host = location.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (!isLocal) return location.origin;
  const urls = state.lanInfo && Array.isArray(state.lanInfo.urls) ? state.lanInfo.urls : [];
  if (urls.length) return urls[0];
  if (state.lanInfo && state.lanInfo.preferredUrl && isLocal) return state.lanInfo.preferredUrl;
  return location.origin;
}

function inviteUrl() {
  if (!state.room) return '';
  return `${baseUrl()}/?room=${state.room.code}`;
}

function refreshQr() {
  const img = node('qr-image');
  if (!img) return;
  const url = inviteUrl();
  if (!url) return;
  const next = `/api/qr?text=${encodeURIComponent(url)}`;
  if (img.getAttribute('src') !== next) img.setAttribute('src', next);
  img.setAttribute('alt', `加入房间 ${state.room?.code || ''} 的二维码`);
}

function updateQrUI() {
  const panel = node('qr-panel');
  if (panel) panel.hidden = !state.qrOpen;
  for (const btn of $$('[data-action="toggle-qr"]')) btn.setAttribute('aria-expanded', String(state.qrOpen));
  if (state.qrOpen) refreshQr();
}

/* ---------------- 首页 / 大厅：长短线分区渲染 ---------------- */

function gameCardHtml(game, index, zoneId) {
  const isLong = game.zone === 'long';
  const tag = isLong ? '长线' : game.tags.includes('双人合作') ? '双人合作' : game.tags[0] || '1V1';
  const saveBadge = isLong ? '<span class="game-card__save-badge"><i aria-hidden="true">▣</i> 本地存档</span>' : '';
  const newBadge = game.isNew ? '<span class="game-card__new-badge">NEW</span>' : '';
  return `
    <li class="machine-grid__item">
      <button class="game-card" type="button" data-game-id="${escapeHtml(game.id)}" data-zone="${escapeHtml(zoneId || game.zone)}"
        style="--accent:${escapeHtml(game.accent)};--accent-2:${escapeHtml(game.accent2)};--i:${index}"
        aria-label="${escapeHtml(game.title)} ${escapeHtml(game.en)}：查看海报与规则">
        <span class="game-card__poster">
          <img src="${escapeHtml(game.cover)}" width="1280" height="800" alt="" decoding="async" />
          <span class="game-card__no">${escapeHtml(game.no)}</span>
          <span class="game-card__genre">${escapeHtml(game.genreEn || '')}</span>
          ${saveBadge}
          ${newBadge}
          <span class="game-card__peek">看海报 <i aria-hidden="true">↗</i></span>
        </span>
        <span class="game-card__stub">
          <span class="game-card__heading">
            <span class="game-card__cn">${escapeHtml(game.title)}</span>
            <span class="game-card__en">${escapeHtml(game.en)}</span>
          </span>
          <span class="game-card__tagline">${escapeHtml(game.tagline)}</span>
          <span class="game-card__foot">
            <span class="game-card__meta"><b>${escapeHtml(tag)}</b> · ${escapeHtml(game.meta)}</span>
            <span class="game-card__open">规则 <i aria-hidden="true">→</i></span>
          </span>
        </span>
      </button>
    </li>`;
}

function renderHomeZones() {
  const host = node('home-zones');
  if (!host) return;
  host.innerHTML = ZONES.map((zone) => {
    const games = GAMES.filter((g) => g.zone === zone.id);
    const gridClass = zone.id === 'long' ? 'machine-grid machine-grid--long' : 'machine-grid';
    return `
      <section class="zone-block zone-block--${escapeHtml(zone.id)}" id="zone-${escapeHtml(zone.id)}" aria-labelledby="zone-${escapeHtml(zone.id)}-title">
        <header class="zone-head">
          <div class="zone-head__main">
            <p class="zone-head__kicker"><span>${escapeHtml(zone.en)}</span><i aria-hidden="true">✦</i>${escapeHtml(zone.kicker)} · ${games.length} 款</p>
            <h3 class="zone-head__title" id="zone-${escapeHtml(zone.id)}-title">${escapeHtml(zone.label)}<em>${escapeHtml(zone.desc)}</em></h3>
          </div>
          <div class="zone-head__side">
            <p class="zone-head__hint"><i aria-hidden="true"></i>${escapeHtml(zone.hint)}</p>
          </div>
        </header>
        <ol class="${gridClass}" role="list">
          ${games.map((game, index) => gameCardHtml(game, index, zone.id)).join('')}
        </ol>
      </section>`;
  }).join('');
}

function lobbyPickHtml(game) {
  return `
    <button class="machine-pick" type="button" data-action="select-game" data-game-id="${escapeHtml(game.id)}"
      style="--accent:${escapeHtml(game.accent)};--accent-2:${escapeHtml(game.accent2)}" aria-pressed="false">
      <span class="machine-pick__thumb"><img src="${escapeHtml(game.cover)}" alt="" width="1280" height="800" loading="lazy" decoding="async" />${game.isNew ? '<span class="machine-pick__new">NEW</span>' : ''}</span>
      <span class="machine-pick__body">
        <span class="machine-pick__top"><span class="machine-pick__no">${escapeHtml(game.no)}</span><span class="machine-pick__en">${escapeHtml(game.en)}</span></span>
        <span class="machine-pick__name">${escapeHtml(game.title)}</span>
        <span class="machine-pick__meta">${game.long ? '长线 · 自动存档 · ' : ''}${escapeHtml(game.meta)}</span>
      </span>
      <span class="machine-pick__lamp" aria-hidden="true"></span>
    </button>`;
}

function applyLobbyZoneFilter() {
  for (const tab of $$('#lobby-zone-tabs .zone-tab')) {
    tab.setAttribute('aria-selected', String(tab.dataset.zone === state.zoneTab));
    tab.tabIndex = tab.dataset.zone === state.zoneTab ? 0 : -1;
  }
  for (const group of $$('#lobby-games .lobby-zone-group')) {
    group.hidden = state.zoneTab !== 'all' && group.dataset.zone !== state.zoneTab;
  }
}

function renderLobbyPicks() {
  const tabs = node('lobby-zone-tabs');
  const host = node('lobby-games');
  if (!host) return;
  const allCount = GAMES.length;
  if (tabs) {
    tabs.innerHTML = `
      <button class="zone-tab" type="button" role="tab" data-action="zone-tab" data-zone="all" aria-selected="${state.zoneTab === 'all'}" aria-controls="lobby-games">
        全部机台 <span class="zone-tab__count">${allCount}</span>
      </button>
      ${ZONES.map(
        (zone) =>
          `<button class="zone-tab" type="button" role="tab" data-action="zone-tab" data-zone="${escapeHtml(zone.id)}" aria-selected="${state.zoneTab === zone.id}" aria-controls="lobby-games">
            <i class="zone-tab__dot zone-tab__dot--${escapeHtml(zone.id)}" aria-hidden="true"></i>${escapeHtml(zone.label)} <span class="zone-tab__count">${GAMES.filter((g) => g.zone === zone.id).length}</span>
          </button>`
      ).join('')}`;
  }
  host.innerHTML = ZONES.map((zone) => {
    const games = GAMES.filter((g) => g.zone === zone.id);
    if (!games.length) return '';
    return `
      <div class="lobby-zone-group" data-zone="${escapeHtml(zone.id)}">
        <div class="lobby-zone-head">
          <h3 class="lobby-zone-head__title"><i aria-hidden="true"></i>${escapeHtml(zone.label)}<span>${escapeHtml(zone.en)}</span></h3>
          <p class="lobby-zone-head__hint">${escapeHtml(zone.hint)}</p>
        </div>
        <div class="machine-picks" role="group" aria-label="${escapeHtml(zone.label)}机台">
          ${games.map(lobbyPickHtml).join('')}
        </div>
      </div>`;
  }).join('');
  state.lobbyPicksBuilt = true;
  applyLobbyZoneFilter();
}

function renderLobby() {
  const room = state.room;
  if (!room) {
    enterHome();
    return;
  }
  const me = room.players.find((p) => p.slot === state.mySlot) || null;
  const opp = room.players.find((p) => p.slot !== state.mySlot) || null;
  const isHost = room.hostSlot === state.mySlot;

  setText('room-code', room.code);
  const invite = inviteUrl();
  setText('invite-url', invite);
  setText('lan-url', baseUrl());
  const qrPanel = node('qr-panel');
  if (qrPanel) qrPanel.hidden = !state.qrOpen;
  for (const btn of $$('[data-action="toggle-qr"]')) btn.setAttribute('aria-expanded', String(state.qrOpen));
  if (state.qrOpen) refreshQr();

  for (const slot of [0, 1]) {
    const seat = node(`seat-${slot}`);
    if (!seat) continue;
    const p = room.players.find((x) => x.slot === slot) || null;
    seat.classList.toggle('is-empty', !p);
    seat.classList.toggle('is-you', Boolean(p) && slot === state.mySlot);
    seat.classList.toggle('is-host', Boolean(p && p.isHost));
    seat.classList.toggle('is-ready', Boolean(p && p.ready));
    seat.classList.toggle('is-offline', Boolean(p && !p.connected));
    const nameEl = seat.querySelector('[data-seat-name]');
    if (nameEl) nameEl.textContent = p ? p.name : '等待加入';
    const avatarEl = seat.querySelector('[data-seat-avatar]');
    if (avatarEl) avatarEl.textContent = p ? Array.from(p.name)[0] || '?' : '＋';
    const statusEl = seat.querySelector('[data-seat-status]');
    if (statusEl) {
      let status = '';
      if (!p) status = '空位 · 等一个对手';
      else if (!p.connected) status = `${p.isHost ? '房主' : '玩家'} · 掉线重连中…`;
      else {
        const role = p.isHost ? '房主' : '玩家';
        const who = slot === state.mySlot ? ' · 你' : '';
        status = `${role}${who} · ${p.ready ? '已准备' : '还没准备'}`;
      }
      statusEl.textContent = status;
    }
  }

  const selectedGame = GAME_BY_ID[room.gameId] || null;
  if (!state.lobbyPicksBuilt) renderLobbyPicks();
  for (const el of $$('[data-action="select-game"]')) {
    const selected = el.dataset.gameId === room.gameId;
    el.classList.toggle('is-selected', selected);
    el.setAttribute('aria-pressed', String(selected));
  }
  setText('lobby-game-name', selectedGame ? selectedGame.title : '还没选机台');
  setText('lobby-game-tagline', selectedGame ? selectedGame.tagline : '长线与短线，今晚想先翻谁的牌？');

  const twoConnected = room.players.length === 2 && room.players.every((p) => p.connected);
  const readyBtn = node('ready-btn');
  if (readyBtn) {
    readyBtn.disabled = !(room.phase === 'waiting' && twoConnected && room.gameId);
    readyBtn.classList.toggle('is-ready', Boolean(me && me.ready));
    readyBtn.setAttribute('aria-pressed', String(Boolean(me && me.ready)));
    readyBtn.textContent = me && me.ready ? '取消准备' : '准备';
  }
  const startBtn = node('start-btn');
  if (startBtn) {
    const canStart =
      room.phase === 'waiting' &&
      isHost &&
      room.players.length === 2 &&
      twoConnected &&
      Boolean(room.gameId) &&
      room.players.every((p) => p.ready);
    startBtn.disabled = !canStart;
    startBtn.classList.toggle('is-ready', canStart);
  }
  const leaveBtn = node('leave-btn');
  if (leaveBtn) leaveBtn.disabled = false;

  let hint = '';
  if (room.phase !== 'waiting') {
    hint = '开战中……';
  } else if (!room.gameId) {
    hint = isHost ? '先挑一台机台，再喊对手准备' : '等房主挑一台机台';
  } else if (room.players.length < 2) {
    hint = '把房间码或邀请链接发给 TA，等对手入座';
  } else if (!twoConnected) {
    hint = '对手掉线了，正在等 TA 重连……';
  } else if (room.players.every((p) => p.ready)) {
    hint = isHost ? '两个人都准备好了，按下「开战」！' : '已准备，等房主开战';
  } else if (me && me.ready) {
    hint = '已准备，等对手也准备';
  } else if (opp && opp.ready) {
    hint = '对手已准备，就等你';
  } else {
    hint = selectedGame?.long
      ? '长线区 · 本地自动存档已就绪；两人都准备后由房主开战'
      : '选好机台后，两人都准备就能开战';
  }
  setText('lobby-hint', hint);

  if (room.gameId) prefetchGame(room.gameId);
  if (state.room?.phase === 'waiting') {
    const modal = node('modal');
    if (modal && !modal.hidden) { /* 保留规则弹窗 */ }
  }
}

/* ---------------- 首页游戏预览 / 规则弹窗 ---------------- */

function openModal({ title = '', html = '' } = {}) {
  const modal = node('modal');
  if (!modal) return;
  state.lastFocus = document.activeElement;
  setText('modal-title', title);
  const body = node('modal-body');
  if (body) body.innerHTML = html;
  modal.hidden = false;
  state.modalOpen = true;
  document.body.classList.add('modal-open');
  const closeBtn = node('modal-close');
  if (closeBtn) setTimeout(() => closeBtn.focus({ preventScroll: true }), 30);
}

function closeModal() {
  const modal = node('modal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  state.modalOpen = false;
  document.body.classList.remove('modal-open');
  if (state.lastFocus && typeof state.lastFocus.focus === 'function') {
    try {
      state.lastFocus.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
  }
}

function gameModalHtml(game) {
  return `
    ${game.cover ? `<img class="modal-cover" src="${escapeHtml(game.cover)}" alt="" loading="lazy">` : ''}
    <div class="modal-kicker">GAME ${escapeHtml(game.no)} · ${escapeHtml(game.en)}</div>
    <p class="modal-tagline">${escapeHtml(game.tagline)}</p>
    <p class="modal-desc">${escapeHtml(game.description)}</p>
    <div class="modal-meta">
      <span class="modal-tag modal-tag--zone">${game.long ? '长线区 · 慢慢玩' : '短线区 · 马上开打'}</span>
      ${game.save ? '<span class="modal-tag modal-tag--save">本地自动存档</span>' : ''}
      <span class="modal-tag">${escapeHtml(game.meta)}</span>
      ${game.tags.map((t) => `<span class="modal-tag">${escapeHtml(t)}</span>`).join('')}
    </div>
    <h4 class="modal-subtitle">怎么玩</h4>
    <ul class="modal-rules">
      ${game.rules.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}
    </ul>
    <div class="modal-controls">
      <div><span>桌面</span>${escapeHtml(game.controlDesktop)}</div>
      <div><span>手机</span>${escapeHtml(game.controlMobile)}</div>
    </div>
  `;
}

function openGamePreview(gameId) {
  const game = GAME_BY_ID[gameId];
  if (!game) return;
  openModal({ title: `${game.no} · ${game.title}`, html: gameModalHtml(game) });
}

function showRules() {
  const id = state.runtime?.id || state.room?.gameId;
  const game = GAME_BY_ID[id];
  if (game) openGamePreview(game.id);
  else toast('先开一局，才有规则可看', { duration: 1800 });
}

/* ---------------- 创建 / 加入 / 准备 / 开始 ---------------- */

function readPlayerName() {
  const input = node('player-name');
  const name = input ? String(input.value || '').replace(/\s+/g, ' ').trim().slice(0, 12) : '';
  if (name) {
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {
      /* ignore */
    }
  }
  return name;
}

async function createRoom() {
  if (state.pending.has('create')) return;
  state.pending.add('create');
  unlockAudio();
  const res = await request('room:create', { name: readPlayerName(), profileId: PLAYER_PROFILE_ID });
  state.pending.delete('create');
  if (!res || !res.ok) {
    sfx('ui-error');
    toast(res?.error || '开局失败，请再试一次', { type: 'error' });
    return;
  }
  state.mySlot = res.slot;
  writeSession({ code: res.code, token: res.token, mySlot: res.slot });
  state.room = res.room;
  state.qrOpen = false;
  sfx('ui-join');
  enterLobby();
}

async function joinRoom() {
  if (state.pending.has('join')) return;
  const input = node('join-code');
  const code = sanitizeCode(input?.value);
  if (input && input.value !== code) input.value = code;
  if (code.length !== 4) {
    sfx('ui-error');
    toast('暗号是 4 位字母或数字，再核对一下', { type: 'error' });
    input?.focus?.();
    return;
  }
  state.pending.add('join');
  unlockAudio();
  const res = await request('room:join', { code, name: readPlayerName(), profileId: PLAYER_PROFILE_ID });
  state.pending.delete('join');
  if (!res || !res.ok) {
    sfx('ui-error');
    toast(res?.error || '没能进房间，再试一次', { type: 'error' });
    return;
  }
  state.mySlot = res.slot;
  writeSession({ code: res.code, token: res.token, mySlot: res.slot });
  state.room = res.room;
  state.qrOpen = false;
  sfx('ui-join');
  enterLobby();
}

async function selectGame(gameId) {
  if (!state.room || state.screen !== 'lobby') return;
  if (state.room.hostSlot !== state.mySlot) {
    sfx('ui-error');
    toast('只有房主可以换机台', { duration: 1800 });
    return;
  }
  if (!GAME_BY_ID[gameId] || state.pending.has('select')) return;
  state.pending.add('select');
  const res = await request('room:select', { gameId });
  state.pending.delete('select');
  if (!res || !res.ok) {
    sfx('ui-error');
    toast(res?.error || '这台机台暂时没准备好', { type: 'error' });
    return;
  }
  sfx('ui-open', { gain: 0.8 });
  if (state.room) state.room.ready = false;
}

async function toggleReady() {
  if (!state.room || state.screen !== 'lobby' || state.pending.has('ready')) return;
  const me = state.room.players.find((p) => p.slot === state.mySlot);
  const want = !(me && me.ready);
  state.pending.add('ready');
  const res = await request('room:ready', { ready: want });
  state.pending.delete('ready');
  if (!res || !res.ok) {
    sfx('ui-error');
    toast(res?.error || '现在还不能准备', { type: 'error' });
    renderLobby();
    return;
  }
  sfx(want ? 'ui-ready' : 'ui-unready', { gain: 0.85 });
  renderLobby();
}

async function startMatch() {
  if (!state.room || state.screen !== 'lobby' || state.pending.has('start')) return;
  state.pending.add('start');
  const res = await request('room:start', {});
  state.pending.delete('start');
  if (!res || !res.ok) {
    sfx('ui-error');
    toast(res?.error || '还差一点点，再检查一下', { type: 'error' });
    renderLobby();
  }
}

/* ---------------- 游戏：预卷 / 状态 / 结算 ---------------- */

function ensureGameCss(gameId) {
  if (!gameId || state.cssLoaded.has(gameId)) return Promise.resolve();
  if (document.querySelector(`link[data-game-css="${gameId}"]`)) {
    state.cssLoaded.add(gameId);
    return Promise.resolve();
  }
  const href = `/css/games/${gameId}.css`;
  return fetch(href, { method: 'HEAD' })
    .then((res) => {
      if (!res.ok) return;
      return new Promise((resolve) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.dataset.gameCss = gameId;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          state.cssLoaded.add(gameId);
          resolve();
        };
        link.onload = finish;
        link.onerror = finish;
        document.head.appendChild(link);
        setTimeout(finish, 500);
      });
    })
    .catch(() => {});
}

function prefetchGame(gameId) {
  if (!gameId || !GAME_BY_ID[gameId] || state.prefetched.has(gameId)) return;
  state.prefetched.add(gameId);
  ensureGameCss(gameId);
  import(`./games/${gameId}.js`).catch(() => {
    state.prefetched.delete(gameId);
  });
}

function pulsePrelude(text, withSound = false) {
  const el = node('prelude-count');
  if (el) {
    el.textContent = text;
    el.classList.remove('is-pulse');
    // 强制重排，重触发 CSS 动画
    void el.offsetWidth;
    el.classList.add('is-pulse');
  }
  if (withSound) {
    if (text === 'GO!') {
      sfx('ui-go', { gain: 0.86 });
      say('go', { gain: 0.72 });
    } else if (text === '2' || text === '1' || text === '3') {
      sfx('ui-countdown', { gain: 0.36 });
      say(`count${text}`, { gain: 0.62 });
    }
  }
}

function beginPrelude(payload, game, rt) {
  const prelude = node('prelude');
  if (!prelude) return;
  const screen = node('screen-game');
  if (screen) screen.classList.add('is-preroll');
  const isCoop = Boolean(game?.long);
  prelude.classList.toggle('is-coop', isCoop);
  const preludeKicker = node('prelude-kicker');
  if (preludeKicker) {
    preludeKicker.innerHTML = isCoop
      ? '<i class="live-dot"></i> CO-OP JOURNEY <span aria-hidden="true">·</span> 并肩出发'
      : '<i class="live-dot"></i> NEXT UP <span aria-hidden="true">·</span> 即将开战';
  }
  setText('prelude-count-label', isCoop ? 'READY TOGETHER · 一起出发' : 'HANDS OFF · 手放好');
  setText('prelude-hint', isCoop ? '三、二、一 —— 一起出发。' : '三、二、一 —— 别眨眼，也别抢跑。');
  setText('prelude-vs-text', isCoop ? '&' : 'VS');
  setText('prelude-game', game ? game.title : '双人对决');
  setText('prelude-en', game ? game.en : 'DUO ARCADE');
  const p1 = payload.players?.find((p) => p.slot === 0);
  const p2 = payload.players?.find((p) => p.slot === 1);
  setText('prelude-p1', p1?.name || '玩家一号');
  setText('prelude-p2', p2?.name || '玩家二号');
  pulsePrelude('3', true);
  prelude.hidden = false;

  const delta = payload.startAt - serverNow();
  if (delta <= 0) {
    hidePrelude();
    return;
  }
  const schedule = (delay, fn) => {
    const t = setTimeout(() => {
      if (rt.destroyed || state.runtime !== rt) return;
      fn();
    }, Math.max(0, delay));
    rt.preludeTimers.push(t);
  };
  const plan = [
    [delta - 2300, '2'],
    [delta - 1400, '1'],
    [delta - 500, 'GO!'],
  ];
  for (const [at, text] of plan) {
    if (at > 0) schedule(at, () => pulsePrelude(text, true));
  }
  schedule(delta, () => {
    hidePrelude();
  });
}

function onGameStart(payload) {
  if (!payload || !payload.gameId) return;
  const game = GAME_BY_ID[payload.gameId] || null;
  cleanupGame();
  closeModal();
  state.result = null;
  setScreen('game');
  setText('game-bar-title', game ? game.title : '对战中');
  setText('game-code', state.room?.code || '');
  ensureGameCss(payload.gameId);

  const rt = {
    id: payload.gameId,
    inst: null,
    pendingState: null,
    pendingEvents: [],
    pendingOver: null,
    preludeTimers: [],
    destroyed: false,
  };
  state.runtime = rt;
  beginPrelude(payload, game, rt);

  try {
    if (payload.gameId === 'beat-duel' || !game) stopMusic();
    else if (game.music) music(game.music);
  } catch {
    /* ignore */
  }

  setupRenderer(rt, payload, game);
}

async function setupRenderer(rt, payload, game) {
  try {
    const [mod] = await Promise.all([
      import(`./games/${payload.gameId}.js`),
      ensureGameCss(payload.gameId),
    ]);
    if (rt.destroyed || state.runtime !== rt) return;
    const stage = node('stage');
    if (!stage) throw new Error('缺少 #stage');
    const def = mod && mod.default;
    if (!def || typeof def.create !== 'function') throw new Error('游戏模块缺少 default.create');
    stage.replaceChildren();
    const ctx = {
      stage,
      startAt: payload.startAt,
      players: payload.players || [],
      mySlot: state.mySlot,
      audio,
      gameId: payload.gameId,
      net: {
        sendInput(input) {
          if (socket && socket.connected) {
            try {
              socket.emit('game:input', input);
            } catch {
              /* ignore */
            }
          }
        },
        serverNow,
      },
    };
    const inst = await def.create(ctx);
    if (rt.destroyed || state.runtime !== rt) {
      try {
        inst?.destroy?.();
      } catch {
        /* ignore */
      }
      return;
    }
    rt.inst = inst || {};
    if (rt.pendingState) {
      try {
        rt.inst.onState?.(rt.pendingState);
      } catch (err) {
        console.warn('[duo-arcade] onState 出错', err);
      }
      rt.pendingState = null;
    }
    if (rt.pendingEvents.length) {
      const pending = rt.pendingEvents.splice(0);
      for (const ev of pending) {
        try {
          rt.inst.onEvent?.(ev);
        } catch (err) {
          console.warn('[duo-arcade] onEvent 出错', err);
        }
      }
    }
    if (rt.pendingOver) {
      const over = rt.pendingOver;
      rt.pendingOver = null;
      try {
        rt.inst.onOver?.(over);
      } catch (err) {
        console.warn('[duo-arcade] onOver 出错', err);
      }
    }
  } catch (err) {
    console.error('[duo-arcade] 机台加载失败', err);
    if (rt.destroyed || state.runtime !== rt) return;
    setText('prelude-count', '故障');
    toast('机台没亮起来，先回大厅换一台吧', { type: 'error', duration: 2400 });
    setTimeout(() => {
      if (state.runtime === rt && state.screen === 'game') leaveRoom({ silent: true });
    }, 1700);
  }
}

function onGameState(snapshot) {
  const rt = state.runtime;
  if (!rt || !snapshot) return;
  if (!rt.inst) {
    rt.pendingState = snapshot;
    return;
  }
  try {
    rt.inst.onState?.(snapshot);
  } catch (err) {
    console.warn('[duo-arcade] onState 出错', err);
  }
}

function onGameEvent(evt) {
  const rt = state.runtime;
  if (!rt || !evt) return;
  if (!rt.inst) {
    if (rt.pendingEvents.length < 120) rt.pendingEvents.push(evt);
    return;
  }
  try {
    rt.inst.onEvent?.(evt);
  } catch (err) {
    console.warn('[duo-arcade] onEvent 出错', err);
  }
}

function onGameOver(result) {
  if (state.screen !== 'game') return;
  state.result = result;
  const rt = state.runtime;
  if (rt) {
    if (rt.inst) {
      try {
        rt.inst.onOver?.(result);
      } catch (err) {
        console.warn('[duo-arcade] onOver 出错', err);
      }
    } else {
      rt.pendingOver = result;
    }
  }
  if (state.resultTimer) clearTimeout(state.resultTimer);
  state.resultTimer = setTimeout(() => {
    state.resultTimer = null;
    if (state.screen === 'game' && state.result) showResultOverlay(state.result);
  }, 1400);
}

function onGameAborted(payload) {
  if (state.screen !== 'game') return;
  const reason = payload?.reason || 'aborted';
  let message = '本局取消，回大厅再来一局';
  if (reason === 'opponent-disconnected') message = '对手掉线了，本局取消；等 TA 回来再开一局';
  else if (reason === 'player-left') message = '对手离开了房间';
  else if (reason === 'game-error') message = '机台卡了一下，本局取消，换一台试试';
  else if (reason === 'reconnected') message = '网络恢复，本局已取消；回大厅再开一局';
  else if (reason === 'player-disconnected') message = '连接断开了，本局取消';
  if (state.room) state.room = { ...state.room, phase: 'waiting', startAt: null };
  enterLobby();
  toast(message, { type: typeForAbort(reason), duration: 3200 });
}

function typeForAbort(reason) {
  if (reason === 'player-left') return 'error';
  if (reason === 'opponent-disconnected' || reason === 'reconnected' || reason === 'game-error') return 'error';
  return '';
}

function resultNames(result) {
  const list = result?.players || state.room?.players || [];
  const get = (slot) => {
    const p = list.find((x) => x.slot === slot);
    return (p && p.name) || `玩家${slot + 1}`;
  };
  return { p1: get(0), p2: get(1), get };
}

function normalizeStats(result) {
  const stats = result && result.stats && typeof result.stats === 'object' ? result.stats : {};
  let summary = typeof stats.summary === 'string' ? stats.summary : '';
  let rows = Array.isArray(stats.rows)
    ? stats.rows.filter((r) => r && typeof r === 'object').map((r) => ({
        label: r.label ?? '',
        p1: r.p1 ?? '—',
        p2: r.p2 ?? '—',
      }))
    : [];
  if (!summary && Array.isArray(stats.score) && stats.score.length >= 2) {
    summary = `${stats.score[0]} : ${stats.score[1]}`;
  }
  if (!summary && Array.isArray(stats.wins) && stats.wins.length >= 2) {
    summary = `${stats.wins[0]} : ${stats.wins[1]}`;
  }
  if (!rows.length && (typeof stats.p1 === 'number' || typeof stats.p2 === 'number')) {
    rows = [{ label: '得分', p1: stats.p1 ?? '—', p2: stats.p2 ?? '—' }];
  }
  return { summary, rows, raw: stats };
}

function showResultOverlay(result) {
  if (state.screen !== 'game') return;
  const game = GAME_BY_ID[result?.gameId || state.room?.gameId] || null;
  const { p1, p2, get } = resultNames(result);
  const winner = result?.winner === 0 || result?.winner === 1 ? result.winner : null;
  const rawStats = result?.stats && typeof result.stats === 'object' ? result.stats : {};
  const coop = Boolean(rawStats.coop);
  const coopFailed = Boolean(rawStats.failed);
  let kicker = 'DRAW';
  let title = '平局，谁也不服谁';
  let outcome = 'draw';
  if (coop) {
    kicker = coopFailed ? 'CO-OP FAILED' : 'CO-OP CLEAR';
    title = rawStats.title || (coopFailed ? '差一点，再来一次' : '并肩通关');
    outcome = coopFailed ? 'coop-fail' : 'coop';
  } else if (winner != null) {
    const won = winner === state.mySlot;
    kicker = won ? 'YOU WIN' : 'YOU LOSE';
    title = `${get(winner)} 获胜`;
    outcome = won ? 'win' : 'lose';
  }
  const { summary, rows } = normalizeStats(result);
  const coopNotes = Array.isArray(rawStats.notes)
    ? rawStats.notes.filter((n) => typeof n === 'string' && n.trim()).slice(0, 8)
    : [];
  const gameTitle = game ? game.title : '';
  setText('result-kicker', kicker);
  setText('result-title', title);
  setText(
    'result-sub',
    (coop ? [gameTitle, coopFailed ? '差一点，下次再战' : '两个人，一起完成'] : [gameTitle, summary]).filter(Boolean).join(' · ') || '这一局结束了'
  );
  const statsEl = node('result-stats');
  if (statsEl) {
    if (coop) {
      const chips = coopNotes
        .map((note) => `<span class="coop-result__chip"><i aria-hidden="true">✦</i>${escapeHtml(note)}</span>`)
        .join('');
      statsEl.innerHTML = `<div class="coop-result${coopFailed ? ' coop-result--fail' : ''}">
        <span class="coop-result__badge">${coopFailed ? 'NEXT TIME · 再试一次' : 'TWO PLAYERS · ONE JOURNEY'}</span>
        ${summary ? `<p class="coop-result__summary">${escapeHtml(summary)}</p>` : ''}
        ${chips ? `<div class="coop-result__chips">${chips}</div>` : ''}
      </div>`;
    } else {
      let html = '';
      // 主数据行：优先解析 summary 里的 "A : B"，否则取第一行 / 语义最像主比分的一行
      const scoreMatch = summary.match(/^\s*([\d.,%]+)\s*[:：]\s*([\d.,%]+)\s*$/);
      let primary = null;
      if (scoreMatch) primary = { label: '比分', p1: scoreMatch[1], p2: scoreMatch[2] };
      if (!primary) {
        primary =
          rows.find((r) => /^(比分|得分|进球|占地|胜场|回合|分数|最终得分)$/.test(String(r.label).trim())) ||
          rows[0] ||
          null;
      }
      const noteRows = primary ? rows.filter((r) => r !== primary) : rows;
      if (primary) {
        html += `<div class="stat-row">
          <div class="stat stat--p1"><span class="stat__label">${escapeHtml(p1)} <em>P1</em></span><strong class="stat__value">${escapeHtml(primary.p1)}</strong></div>
          <span class="stat__colon" aria-hidden="true">:</span>
          <div class="stat stat--p2"><span class="stat__label">${escapeHtml(p2)} <em>P2</em></span><strong class="stat__value">${escapeHtml(primary.p2)}</strong></div>
        </div>`;
        const notes = [];
        if (primary.label && primary.label !== '比分') {
          notes.push(`<span class="stat-note"><i>✦</i> ${escapeHtml(primary.label)}</span>`);
        }
        for (const row of noteRows) {
          notes.push(
            `<span class="stat-note"><i>✦</i> ${escapeHtml(row.label)} · ${escapeHtml(p1)} ${escapeHtml(row.p1)} / ${escapeHtml(p2)} ${escapeHtml(row.p2)}</span>`
          );
        }
        if (notes.length) html += `<div class="stat-notes">${notes.join('')}</div>`;
      } else if (summary) {
        html += `<div class="result-summary">${escapeHtml(summary)}</div>`;
      }
      statsEl.innerHTML = html;
    }
  }
  setText('result-tape', coop ? (coopFailed ? 'TIME UP · 时间到' : 'JOURNEY LOG · 旅程记录') : 'FINAL RESULT · 赛果');
  const layer = node('result-layer');
  if (layer) {
    layer.classList.remove('is-win', 'is-lose', 'is-draw', 'is-p1', 'is-p2', 'is-coop', 'is-coop--fail');
    if (coop) {
      layer.classList.add('is-coop');
      if (coopFailed) layer.classList.add('is-coop--fail');
      layer.dataset.winner = coopFailed ? 'coop-fail' : 'coop';
    } else {
      layer.classList.add(`is-${outcome}`);
      layer.classList.add(winner === 0 ? 'is-p1' : winner === 1 ? 'is-p2' : 'is-draw');
      layer.dataset.winner = winner == null ? 'draw' : String(winner);
    }
    layer.hidden = false;
  }
  updateResultControls();
  try {
    if (outcome === 'win' || outcome === 'coop') {
      // 号角先落、语音后接；按 audio-dev 的实机峰值校准建议混音
      sfx('ui-victory', { gain: 0.75 });
      say('victory', { gain: 0.9, delay: 0.15 });
    } else if (outcome === 'lose' || outcome === 'coop-fail') {
      sfx('ui-defeat', { gain: 0.75 });
      say('defeat', { gain: 0.9, delay: 0.1 });
    } else sfx('ui-tick');
  } catch {
    /* ignore */
  }
  startConfetti(outcome === 'win' || outcome === 'coop' ? PLAYER_COLORS[state.mySlot] : null);
  setTimeout(() => {
    const btn = node('result-rematch');
    if (btn && !btn.disabled) {
      try {
        btn.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  }, 80);
}

function updateResultControls() {
  const layer = node('result-layer');
  if (!layer || layer.hidden) return;
  const room = state.room;
  if (!room) return;
  const me = room.players.find((p) => p.slot === state.mySlot) || null;
  const opp = room.players.find((p) => p.slot !== state.mySlot) || null;
  const game = GAME_BY_ID[state.result?.gameId || room.gameId] || null;
  const longGame = Boolean(game?.long);
  const rematchBtn = node('result-rematch');
  const lobbyBtn = node('result-lobby');
  const hintEl = node('result-hint');
  if (rematchBtn) {
    const opponentGone = !opp || !opp.connected;
    const waiting = Boolean(me && me.rematch);
    rematchBtn.disabled = waiting || opponentGone || state.pending.has('rematch');
    rematchBtn.textContent = waiting ? '已准备 · 等对手' : longGame ? '继续旅程' : '再来一局';
    rematchBtn.classList.toggle('is-ready', waiting);
    rematchBtn.setAttribute('aria-disabled', String(rematchBtn.disabled));
  }
  if (lobbyBtn) {
    lobbyBtn.disabled = state.pending.has('to-lobby');
  }
  if (hintEl) {
    let hint = '';
    if (!opp) hint = '搭档已经离开，回大厅等新搭档吧';
    else if (!opp.connected) hint = '搭档掉线了，等 TA 重连……';
    else if (me?.rematch && opp?.rematch) hint = longGame ? '双方都准备好了，马上回到存档菜单！' : '双方都准备好了，马上重开！';
    else if (me?.rematch) hint = longGame ? '等搭档也点「继续旅程」……' : '等对手也点「再来一局」……';
    else if (opp?.rematch) hint = '搭档已经准备好了，就等你！';
    else if (longGame) hint = '进度已经自动存档。两人都点「继续旅程」后，回到存档菜单继续下一段。';
    else hint = '再来一局要两个人都点头；想换台也可以回大厅。';
    hintEl.textContent = hint;
  }
}

async function requestRematch() {
  if (!state.room || state.screen !== 'game' || state.pending.has('rematch')) return;
  state.pending.add('rematch');
  updateResultControls();
  const res = await request('room:rematch', {});
  state.pending.delete('rematch');
  if (!res || !res.ok) {
    if (res?.error) {
      sfx('ui-error');
      toast(res.error, { type: 'error' });
    }
    updateResultControls();
    return;
  }
  if (res.starting) {
    // 等待 game:start 事件；先把按钮置为等待态
    const btn = node('result-rematch');
    const longGame = Boolean(GAME_BY_ID[state.result?.gameId || state.room?.gameId]?.long);
    if (btn) {
      btn.disabled = true;
      btn.textContent = longGame ? '双方已就位 · 正在继续…' : '双方已就位 · 正在重开…';
    }
  } else {
    updateResultControls();
  }
}

async function toLobbyFromResult() {
  if (state.pending.has('to-lobby')) return;
  state.pending.add('to-lobby');
  updateResultControls();
  const res = await request('room:toLobby', {});
  state.pending.delete('to-lobby');
  if (!res || !res.ok) {
    if (res?.error) {
      sfx('ui-error');
      toast(res.error, { type: 'error' });
    }
    updateResultControls();
    return;
  }
  if (state.screen === 'game') {
    state.room = state.room ? { ...state.room, phase: 'waiting', startAt: null } : state.room;
    enterLobby();
  }
}

/* ---------------- 彩带 ---------------- */

function startConfetti(primaryColor) {
  stopConfetti();
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const layer = node('result-layer');
  if (!layer) return;
  let canvas = layer.querySelector('canvas.result-confetti');
  let ownCanvas = false;
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'result-confetti';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0;';
    layer.prepend(canvas);
    ownCanvas = true;
  }
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) {
    if (ownCanvas) canvas.remove();
    return;
  }
  const colors = [primaryColor, ...PLAYER_COLORS, '#ffd166', '#b07cff', '#d7ff4f', '#fff4e6'].filter(Boolean);
  const c = { canvas, ctx: ctx2d, raf: 0, particles: [], start: performance.now(), w: 0, h: 0, onResize: null, ownCanvas };
  const resize = () => {
    const rect = layer.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.w = Math.max(1, rect.width);
    c.h = Math.max(1, rect.height);
    canvas.width = Math.max(1, Math.floor(c.w * dpr));
    canvas.height = Math.max(1, Math.floor(c.h * dpr));
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  c.onResize = resize;
  window.addEventListener('resize', resize);
  const count = c.w < 520 ? 80 : 150;
  for (let i = 0; i < count; i += 1) {
    c.particles.push({
      x: Math.random() * c.w,
      y: -30 - Math.random() * c.h * 0.6,
      vx: (Math.random() - 0.5) * 190,
      vy: 70 + Math.random() * 210,
      size: 5 + Math.random() * 8,
      color: colors[Math.floor(Math.random() * colors.length)],
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 9,
      sway: 20 + Math.random() * 60,
      phase: Math.random() * 1000,
      delay: Math.random() * 500,
      round: Math.random() < 0.35,
    });
  }
  let last = performance.now();
  function frame(now) {
    if (state.confetti !== c) return;
    const elapsed = now - c.start;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    ctx2d.clearRect(0, 0, c.w, c.h);
    for (const p of c.particles) {
      if (elapsed < p.delay) continue;
      p.x += (p.vx + Math.sin((elapsed + p.phase) / 320) * p.sway) * dt;
      p.y += p.vy * dt;
      p.vy += 190 * dt;
      p.vx *= 1 - 0.18 * dt;
      p.rot += p.vr * dt;
      if (p.y > c.h + 40) continue;
      ctx2d.save();
      ctx2d.translate(p.x, p.y);
      ctx2d.rotate(p.rot);
      ctx2d.fillStyle = p.color;
      ctx2d.globalAlpha = Math.max(0, Math.min(1, (c.h + 40 - p.y) / 140));
      if (p.round) {
        ctx2d.beginPath();
        ctx2d.arc(0, 0, p.size * 0.5, 0, Math.PI * 2);
        ctx2d.fill();
      } else {
        ctx2d.fillRect(-p.size / 2, -p.size * 0.32, p.size, p.size * 0.64);
      }
      ctx2d.restore();
    }
    if (elapsed < 5600) {
      c.raf = requestAnimationFrame(frame);
    } else {
      stopConfetti();
    }
  }
  state.confetti = c;
  c.raf = requestAnimationFrame(frame);
}

/* ---------------- 交互事件 ---------------- */

function copyToClipboard(text) {
  return new Promise(async (resolve) => {
    if (!text) {
      resolve(false);
      return;
    }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        resolve(true);
        return;
      }
    } catch {
      /* 继续尝试兼容方案 */
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      ta.remove();
      resolve(ok);
    } catch {
      resolve(false);
    }
  });
}

async function copyAction(kind) {
  if (!state.room) return;
  const code = state.room.code;
  const text = kind === 'code' ? code : inviteUrl();
  const ok = await copyToClipboard(text);
  if (ok) {
    sfx('ui-copy');
    const msg = kind === 'code' ? `房间码 ${code} 已复制` : '邀请链接已复制';
    toast(msg, { type: 'good', duration: 1900 });
    const hint = node('copy-hint');
    if (hint) {
      hint.textContent = kind === 'code' ? '已复制暗号 ✓' : '已复制邀请链接 ✓';
      if (state.copyHint) clearTimeout(state.copyHint);
      state.copyHint = setTimeout(() => {
        if (hint) hint.textContent = '';
        state.copyHint = null;
      }, 2200);
    }
  } else {
    sfx('ui-error');
    toast('复制没成功，手动选中复制一下吧', { type: 'error', duration: 2400 });
  }
}

function toggleQr() {
  if (!state.room) return;
  state.qrOpen = !state.qrOpen;
  updateQrUI();
  if (state.qrOpen) refreshQr();
  sfx(state.qrOpen ? 'ui-open' : 'ui-close', { gain: 0.7 });
}

function handleAction(action, el) {
  switch (action) {
    case 'create-room':
      createRoom();
      break;
    case 'join-room':
      // 表单内 type=submit 的按钮交给 form submit 处理，避免重复提交
      if (el && el.closest && el.closest('#join-form') && String(el.type).toLowerCase() === 'submit') break;
      joinRoom();
      break;
    case 'copy-code':
      copyAction('code');
      break;
    case 'copy-invite':
      copyAction('invite');
      break;
    case 'toggle-qr':
      toggleQr();
      break;
    case 'select-game':
      selectGame(el?.dataset?.gameId);
      break;
    case 'zone-tab': {
      const zone = el?.dataset?.zone || 'all';
      if (zone === 'all' || ZONES.some((z) => z.id === zone)) {
        state.zoneTab = zone;
        applyLobbyZoneFilter();
      }
      break;
    }
    case 'ready':
      toggleReady();
      break;
    case 'start':
      startMatch();
      break;
    case 'leave-room':
      leaveRoom();
      break;
    case 'rematch':
      requestRematch();
      break;
    case 'to-lobby':
      toLobbyFromResult();
      break;
    case 'toggle-mute':
      toggleMute();
      break;
    case 'show-rules':
      showRules();
      break;
    case 'close-modal':
      closeModal();
      break;
    case 'preview-game':
      openGamePreview(el?.dataset?.gameId);
      break;
    default:
      break;
  }
}

function onDocumentClick(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const actionEl = target.closest('[data-action]');
  const button = target.closest('button, [data-action]');
  if (button && state.audioUnlocked) sfx('ui-click', { gain: 0.42 });
  if (actionEl) {
    handleAction(actionEl.dataset.action, actionEl);
    return;
  }
  const card = target.closest('.game-card[data-game-id]');
  if (card && state.screen === 'home') {
    openGamePreview(card.dataset.gameId);
  }
}

const GAME_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'KeyF', 'KeyJ', 'KeyK',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Space', 'ShiftLeft', 'ShiftRight',
]);

function onGlobalKeydown(event) {
  unlockAudio();
  if (event.key === 'Escape' && state.modalOpen) {
    event.preventDefault();
    closeModal();
    return;
  }
  // 规则弹窗打开时，别让 D/F/J/K、方向键、空格等误打进正在进行的游戏；
  // 保留 Tab/Enter/Escape 等弹窗自身操作，避免破坏可访问性。
  if (state.modalOpen && state.screen === 'game' && GAME_KEYS.has(event.code)) {
    const target = event.target;
    const interactive =
      target instanceof Element && target.closest('button, a, input, textarea, select, [contenteditable], [role="button"]');
    const activatesControl =
      interactive && (event.code === 'Space' || event.code === 'Enter' || event.code === 'NumpadEnter');
    if (!activatesControl) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
}

function bindEvents() {
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onGlobalKeydown);
  // 封面缺失时别显示浏览器的裂图标：保留深色封面底，不影响卡片布局。
  document.addEventListener(
    'error',
    (event) => {
      const img = event.target;
      if (img instanceof HTMLImageElement) img.classList.add('is-broken');
    },
    true
  );
  window.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });

  const joinForm = node('join-form');
  if (joinForm) {
    joinForm.addEventListener('submit', (event) => {
      event.preventDefault();
      joinRoom();
    });
  }
  const joinCode = node('join-code');
  if (joinCode) {
    joinCode.addEventListener('input', () => {
      const next = sanitizeCode(joinCode.value);
      if (joinCode.value !== next) joinCode.value = next;
    });
    joinCode.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        joinRoom();
      }
    });
  }
  const modal = node('modal');
  if (modal) {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeModal();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && socket && socket.connected) syncClock();
  });
}

/* ---------------- 初始化 ---------------- */

function applyName() {
  const input = node('player-name');
  if (!input) return;
  try {
    const saved = localStorage.getItem(NAME_KEY);
    if (saved && !input.value) input.value = saved.slice(0, 12);
  } catch {
    /* ignore */
  }
}

function applyJoinPrefill() {
  try {
    const params = new URLSearchParams(location.search);
    const room = sanitizeCode(params.get('room'));
    if (!room) return;
    state.joinPrefill = room;
    const input = node('join-code');
    if (input && !input.value) input.value = room;
  } catch {
    /* ignore */
  }
}

function resetOverlays() {
  for (const id of ['modal', 'prelude', 'result-layer', 'qr-panel']) {
    const el = node(id);
    if (el) el.hidden = true;
  }
  document.body.classList.remove('modal-open');
  const stage = node('stage');
  if (stage) stage.replaceChildren();
  const screen = node('screen-game');
  if (screen) screen.classList.remove('is-preroll');
  const stats = node('result-stats');
  if (stats) stats.innerHTML = '';
}

async function loadLanInfo() {
  try {
    const res = await fetch('/api/info', { cache: 'no-store' });
    if (!res.ok) return;
    const info = await res.json();
    state.lanInfo = info;
    if (state.screen === 'lobby') renderLobby();
    if (state.qrOpen) refreshQr();
  } catch {
    /* 离线/静态预览时忽略 */
  }
}

function init() {
  state.session = readSession();
  // 邀请链接优先：同一标签页里旧会话不是这个房间时，给新邀请让路
  try {
    const urlRoom = sanitizeCode(new URLSearchParams(location.search).get('room'));
    if (urlRoom && state.session && state.session.code !== urlRoom) {
      clearSession();
    }
  } catch {
    /* ignore */
  }
  state.mySlot = state.session?.mySlot || 0;
  applyName();
  applyJoinPrefill();
  resetOverlays();
  updateMuteUI();
  bindEvents();
  renderHomeZones();
  renderLobbyPicks();
  setScreen('home');
  if (state.audioUnlocked) music('hub');
  loadLanInfo();
  initSocket();

  clockTimer = setInterval(() => {
    if (socket && socket.connected) syncClock();
  }, 20000);
  if (clockTimer.unref) clockTimer.unref();

  // 方便 E2E / 调试；不暴露 token。
  window.__duo = {
    get state() {
      return state;
    },
    get socket() {
      return socket;
    },
    serverNow,
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
