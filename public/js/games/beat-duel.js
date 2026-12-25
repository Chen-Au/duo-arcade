// 心跳节拍 BEAT DUEL — 客户端渲染器（Season 2：双曲库选曲 + Hold 长按 + FEVER 过载）
// ---------------------------------------------------------------------------
// 两首原创曲（songs.json 共用清单）：《Heartbeat Overdrive》126 BPM / 80.0s（标准，默认）
// 与《Neon Pulse》152 BPM / 72.63s（进阶，14 个 Hold）。每局在开局后 3s 选曲 + 2s READY，
// 音乐起点由服务端 musicStartAt 决定（t=0 为音乐 0 秒）；双方都选同一首才切换，否则默认第一首。
//   - 选机台时 App 预取本模块 → 顶层立即预取 songs.json + 两首 chart + 两首 WAV；
//   - create（game:start，距 startAt 约 3.2s）解码两首 WAV；音乐起点前用 audio.ctx 精确排程
//     所选曲目（source→analyser→gain→audio.masterIn，受共享静音/限幅）；
//   - 判定以本地音频时钟为准（补偿输出延迟），上报 {type:'hit', noteId, lane, judgment, deltaMs}；
//     Hold 头判同 Tap；松开/到尾端上报 {type:'holdEnd', noteId, deltaMs}；满槽上报 {type:'fever'}；
//   - 曲终由服务端按音乐起点 + duration 结算；onOver 停歌 + 舞台高光（不重复播胜负主音）。
// 兜底：音乐起点时音频未就绪 → 最多等 0.9s 后从当前歌曲位置切入；仍不行显示重试/静音继续浮层。
// 旧曲/旧谱未改动；旧自动打谱（等待 songTime>0）在选曲 + READY 结束后照常工作。
// 归属：beat-dev。只操作 ctx.stage 内部 DOM；destroy 清理 rAF / 监听 / 音频节点 / DOM。
import { audio } from '../audio.js';

export const SONGS_URL = '/audio/games/beat-duel/songs.json';
export const ASSET_BASE = '/audio/games/beat-duel/';
export const SONG_URL = ASSET_BASE + 'song.wav';
export const CHART_URL = ASSET_BASE + 'chart.json';

// 与服务端保持一致（服务端为准；这些用于本地镜像与 UI）
export const PICK_MS = 5000;
export const COUNTDOWN_MS = 2000;
export const FEVER_MS = 8000;
export const FEVER_MULT = 1.5;
export const FEVER_MAX = 100;
export const FEVER_GAIN = { PERFECT: 5, GREAT: 3, GOOD: 1, MISS: -6 };
export const HOLD_BONUS_BASE = 450;
export const HOLD_GRACE_MS = 150;
export const HOLD_BREAK_PENALTY = 8;
export const HOLD_COMPLETE_GAIN = 2;

const TAU = Math.PI * 2;
const P_COLORS = ['#ff5c8a', '#3ee6ff'];
const P_RGB = [[255, 92, 138], [62, 230, 255]];
const GOLD = [255, 211, 107];
const CREAM = [255, 244, 230];
const VIOLET = [176, 124, 255];
const RED = [255, 92, 107];
const GREEN = [215, 255, 79];
const JUDGE_RGB = {
  PERFECT: [255, 226, 138],
  GREAT: [62, 230, 255],
  GOOD: [176, 124, 255],
  MISS: [255, 92, 107],
};
// 与服务端 / 谱面一致（服务端为准）
const WINDOW_MS = { perfect: 45, great: 90, good: 135 };
const BASE_SCORE = { PERFECT: 1000, GREAT: 700, GOOD: 400 };
const ACC_WEIGHT = { PERFECT: 10, GREAT: 7, GOOD: 4, MISS: 0 };
const COMBO_CAP = 100;
const COMBO_BONUS = 0.5;
const MILESTONES = [10, 25, 50, 100, 150, 200];
const KEYMAP = {
  KeyD: 0, KeyF: 1, KeyJ: 2, KeyK: 3,
  ArrowLeft: 0, ArrowDown: 1, ArrowUp: 2, ArrowRight: 3,
};
const KEY_LABELS = [
  ['D', '←'], ['F', '↓'], ['J', '↑'], ['K', '→'],
];
const FONT_EN = '"Bahnschrift", "Arial Black", Impact, "Segoe UI", sans-serif';
const FONT_ZH = '"Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
const FONT_MONO = 'Consolas, "Bahnschrift", "Courier New", monospace';

// ===========================================================================
// 小工具
// ===========================================================================
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const easeOut = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const rand = (a, b) => a + Math.random() * (b - a);
const rgba = (rgb, a) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
const fmtInt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
function mixRgb(a, b, t) {
  return [Math.round(lerp(a[0], b[0], t)), Math.round(lerp(a[1], b[1], t)), Math.round(lerp(a[2], b[2], t))];
}
function roundRect(c, x, y, w, h, r) {
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  if (typeof c.roundRect === 'function') {
    c.beginPath();
    c.roundRect(x, y, w, h, rr);
    return;
  }
  c.beginPath();
  c.moveTo(x + rr, y);
  c.arcTo(x + w, y, x + w, y + h, rr);
  c.arcTo(x + w, y + h, x, y + h, rr);
  c.arcTo(x, y + h, x, y, rr);
  c.arcTo(x, y, x + w, y, rr);
  c.closePath();
}
function heartPath(c, x, y, s) {
  c.beginPath();
  c.moveTo(x, y + s * 0.9);
  c.bezierCurveTo(x - s * 1.55, y - s * 0.1, x - s * 0.95, y - s * 1.18, x, y - s * 0.46);
  c.bezierCurveTo(x + s * 0.95, y - s * 1.18, x + s * 1.55, y - s * 0.1, x, y + s * 0.9);
  c.closePath();
}
function safeSfx(A, name, opts) {
  if (!A || typeof A.sfx !== 'function') return;
  try {
    A.sfx(name, opts);
  } catch {
    /* ignore */
  }
}

// ===========================================================================
// 资源预取 / 解码（S2：songs.json + 两首 chart + 两首 WAV；模块顶层即开始预取）
// ===========================================================================
const load = {
  manifest: null,
  manifestP: null,
  manifestErr: null,
  charts: new Map(),
  chartP: new Map(),
  chartErr: new Map(),
  songs: new Map(),
  songP: new Map(),
  songErr: new Map(),
  decoded: new Map(),
  decodedCtx: null,
  decodeP: new Map(),
  decodeErr: new Map(),
};

function getSongDef(songId) {
  const m = load.manifest;
  return m && Array.isArray(m.songs) ? m.songs.find((s) => s && s.id === songId) || null : null;
}

function fetchManifest() {
  if (load.manifest) return Promise.resolve(load.manifest);
  if (load.manifestP) return load.manifestP;
  load.manifestP = fetch(SONGS_URL, { cache: 'force-cache' })
    .then((r) => {
      if (!r.ok) throw new Error(`曲库 HTTP ${r.status}`);
      return r.json();
    })
    .then((m) => {
      if (!m || !Array.isArray(m.songs) || m.songs.length === 0) throw new Error('曲库内容异常');
      load.manifest = m;
      load.manifestErr = null;
      return m;
    })
    .catch((err) => {
      load.manifestErr = err;
      load.manifestP = null;
      throw err;
    });
  return load.manifestP;
}

function fetchChart(songId) {
  const def = getSongDef(songId);
  if (!def) return Promise.reject(new Error(`未知曲目 ${songId}`));
  if (load.charts.has(songId)) return Promise.resolve(load.charts.get(songId));
  if (load.chartP.has(songId)) return load.chartP.get(songId);
  const p = fetch(ASSET_BASE + def.chart, { cache: 'force-cache' })
    .then((r) => {
      if (!r.ok) throw new Error(`谱面 HTTP ${r.status}`);
      return r.json();
    })
    .then((data) => {
      if (!data || !Array.isArray(data.notes) || data.notes.length === 0) throw new Error('谱面内容异常');
      load.charts.set(songId, data);
      load.chartErr.delete(songId);
      return data;
    })
    .catch((err) => {
      load.chartErr.set(songId, err);
      load.chartP.delete(songId);
      throw err;
    });
  load.chartP.set(songId, p);
  return p;
}

function fetchSong(songId) {
  const def = getSongDef(songId);
  if (!def) return Promise.reject(new Error(`未知曲目 ${songId}`));
  if (load.songs.has(songId)) return Promise.resolve(load.songs.get(songId));
  if (load.songP.has(songId)) return load.songP.get(songId);
  const p = fetch(ASSET_BASE + def.audio, { cache: 'force-cache' })
    .then((r) => {
      if (!r.ok) throw new Error(`歌曲 HTTP ${r.status}`);
      return r.arrayBuffer();
    })
    .then((ab) => {
      if (!ab || ab.byteLength < 200000) throw new Error('歌曲文件异常（过小）');
      load.songs.set(songId, ab);
      load.songErr.delete(songId);
      return ab;
    })
    .catch((err) => {
      load.songErr.set(songId, err);
      load.songP.delete(songId);
      throw err;
    });
  load.songP.set(songId, p);
  return p;
}

function decodeWith(ctxA, ab) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ok = (b) => {
      if (!settled) {
        settled = true;
        resolve(b);
      }
    };
    const fail = (e) => {
      if (!settled) {
        settled = true;
        reject(e || new Error('音频解码失败'));
      }
    };
    try {
      const copy = ab.slice(0);
      const ret = ctxA.decodeAudioData(copy, ok, fail);
      if (ret && typeof ret.then === 'function') ret.then(ok, fail);
    } catch (e) {
      fail(e);
    }
  });
}

function decodeSong(A, songId) {
  const ctxA = A && A.ctx;
  if (!ctxA) {
    const e = new Error('音频上下文未就绪');
    e.code = 'gesture';
    return Promise.reject(e);
  }
  if (load.decodedCtx !== ctxA) {
    // AudioContext 变了（极少见）：清掉旧缓冲缓存
    load.decoded.clear();
    load.decodeP.clear();
    load.decodeErr.clear();
    load.decodedCtx = ctxA;
  }
  if (load.decoded.has(songId)) return Promise.resolve(load.decoded.get(songId));
  if (load.decodeP.has(songId)) return load.decodeP.get(songId);
  const p = fetchSong(songId)
    .then((ab) => decodeWith(ctxA, ab))
    .then((buf) => {
      if (!buf || !buf.length) throw new Error('音频解码结果为空');
      load.decoded.set(songId, buf);
      load.decodeErr.delete(songId);
      return buf;
    })
    .catch((err) => {
      load.decodeErr.set(songId, err);
      if (load.decodedCtx === ctxA) load.decodeP.delete(songId);
      throw err;
    });
  load.decodeP.set(songId, p);
  return p;
}

/** 预计算歌曲能量包络（30 帧/秒，0..1），用于背景心跳/频谱的呼吸（不依赖 Analyser 抖动）。 */
function computeEnvelope(buf) {
  try {
    const sc = buf.sampleRate || 44100;
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
    const hop = Math.max(256, Math.round(sc / 30));
    const frames = Math.floor(buf.length / hop);
    if (frames < 8) return null;
    const arr = new Float32Array(frames);
    for (let f = 0; f < frames; f += 1) {
      const a = f * hop;
      let sum = 0;
      for (let i = 0; i < hop; i += 1) {
        const v0 = ch0[a + i];
        const v1 = ch1[a + i];
        sum += (v0 * v0 + v1 * v1) * 0.5;
      }
      arr[f] = Math.sqrt(sum / hop);
    }
    const sorted = Array.from(arr).sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] || sorted[sorted.length - 1] || 1;
    for (let f = 0; f < frames; f += 1) arr[f] = clamp(arr[f] / p95, 0, 1);
    return { rms: arr, rate: sc / hop };
  } catch {
    return null;
  }
}

// 模块加载即开始预取（App 选机台时 import 本模块 → 提前拿数据）
fetchManifest()
  .then((m) => {
    for (const s of m.songs) {
      fetchChart(s.id).catch(() => {});
      fetchSong(s.id).catch(() => {});
    }
  })
  .catch(() => {});

// ===========================================================================
// 渲染器
// ===========================================================================
export default {
  id: 'beat-duel',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    const api = {
      onState() {},
      onEvent() {},
      onOver() {},
      destroy() {},
    };
    if (!stage || typeof stage.appendChild !== 'function') return api;

    const A = (ctx && ctx.audio) || audio;
    try {
      A && typeof A.stopMusic === 'function' && A.stopMusic({ fadeMs: 220 });
    } catch {
      /* ignore */
    }

    const mySlot = ctx.mySlot === 1 ? 1 : 0;
    const oppSlot = 1 - mySlot;
    const myRgb = P_RGB[mySlot];
    const oppRgb = P_RGB[oppSlot];
    const myHex = P_COLORS[mySlot];
    const oppHex = P_COLORS[oppSlot];
    const startAt = Number.isFinite(Number(ctx.startAt)) ? Number(ctx.startAt) : Date.now() + 3200;
    const serverNow =
      ctx.net && typeof ctx.net.serverNow === 'function'
        ? () => {
            try {
              const v = Number(ctx.net.serverNow());
              return Number.isFinite(v) ? v : Date.now();
            } catch {
              return Date.now();
            }
          }
        : () => Date.now();
    const players = Array.isArray(ctx.players) ? ctx.players : [];
    const nameOf = (slot) => {
      const p = players.find((x) => x && x.slot === slot);
      return (p && typeof p.name === 'string' && p.name.trim()) || (slot === 0 ? '玩家一号' : '玩家二号');
    };
    const myName = nameOf(mySlot);
    const oppName = nameOf(oppSlot);
    const reduced = (() => {
      try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch {
        return false;
      }
    })();

    // ------------------------------------------------------------------ DOM
    const root = document.createElement('div');
    root.className = 'bd-root';
    root.dataset.game = 'beat-duel';
    root.style.setProperty('--me', myHex);
    root.style.setProperty('--opp', oppHex);
    root.style.setProperty('--me-rgb', myRgb.join(','));
    root.style.setProperty('--opp-rgb', oppRgb.join(','));
    root.innerHTML = `
      <canvas class="bd-canvas bd-canvas--bg" aria-hidden="true"></canvas>
      <canvas class="bd-canvas bd-canvas--play" aria-hidden="true"></canvas>
      <div class="bd-scan" aria-hidden="true"></div>
      <div class="bd-hud">
        <section class="bd-card bd-card--me" aria-label="你的成绩">
          <div class="bd-card__top">
            <span class="bd-card__tag">YOU · 你</span>
            <span class="bd-card__name" data-me-name></span>
            <span class="bd-card__last" data-me-last hidden></span>
          </div>
          <div class="bd-card__score" data-me-score>0</div>
          <div class="bd-card__meta">
            <span class="bd-card__combo">× <b data-me-combo>0</b> COMBO</span>
            <span class="bd-card__acc" data-me-acc>100.0%</span>
          </div>
          <button type="button" class="bd-fever" data-me-fever aria-label="FEVER 过载槽：满槽后触发（键盘 Space）">
            <span class="bd-fever__label">FEVER</span>
            <span class="bd-fever__bar"><i data-me-gauge></i></span>
            <span class="bd-fever__hint" data-me-fever-hint>0%</span>
          </button>
        </section>
        <div class="bd-mid">
          <div class="bd-mid__title">
            <strong data-song-title>Heartbeat Overdrive</strong>
            <span data-song-sub>126 BPM · 4 LANES</span>
          </div>
          <div class="bd-progress" data-progress role="progressbar" aria-label="歌曲进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
            <i class="bd-progress__fill" data-progress-fill></i>
            <span class="bd-progress__ticks" data-progress-ticks></span>
          </div>
          <div class="bd-mid__row">
            <span class="bd-mid__section"><b data-section>前奏 · INTRO</b><span class="bd-mult" data-mult hidden>×1.5</span></span>
            <span class="bd-lead" data-lead>准备</span>
            <span class="bd-mid__time" data-time>1:20</span>
          </div>
        </div>
        <section class="bd-card bd-card--opp" aria-label="对手成绩">
          <div class="bd-card__top">
            <span class="bd-card__tag">RIVAL · 对手</span>
            <span class="bd-card__name" data-opp-name></span>
            <span class="bd-card__last" data-opp-last hidden></span>
          </div>
          <div class="bd-card__score" data-opp-score>0</div>
          <div class="bd-card__meta">
            <span class="bd-card__combo">× <b data-opp-combo>0</b> COMBO</span>
            <span class="bd-card__acc" data-opp-acc>100.0%</span>
          </div>
          <div class="bd-fever bd-fever--opp" data-opp-fever aria-hidden="true">
            <span class="bd-fever__label">FEVER</span>
            <span class="bd-fever__bar"><i data-opp-gauge></i></span>
            <span class="bd-fever__hint" data-opp-fever-hint>0%</span>
          </div>
        </section>
      </div>
      <div class="bd-pick" data-pick hidden>
        <div class="bd-pick__head">
          <span class="bd-pick__kicker">CHOOSE YOUR TRACK · 选曲</span>
          <h2 class="bd-pick__title">今夜听哪一首？</h2>
          <p class="bd-pick__hint">两人都选同一首才会切换；不选或各选不同 → 默认《Heartbeat Overdrive》</p>
        </div>
        <div class="bd-pick__cards" data-pick-cards></div>
        <div class="bd-pick__foot">
          <div class="bd-pick__timer"><i data-pick-bar></i></div>
          <div class="bd-pick__status">
            <span class="bd-pick__who" data-pick-p1></span>
            <span class="bd-pick__who" data-pick-p2></span>
            <span class="bd-pick__count" data-pick-remaining></span>
          </div>
        </div>
      </div>
      <div class="bd-ready" data-ready hidden>
        <div class="bd-ready__kicker">GET READY · 准备</div>
        <div class="bd-ready__song" data-ready-song></div>
        <div class="bd-ready__count" data-ready-count>3</div>
        <div class="bd-ready__hint">长按音符：按住到尾端；满槽后按 Space / FEVER 按钮过载 8 秒 ×1.5</div>
      </div>
      <div class="bd-overlay" data-overlay hidden>
        <div class="bd-overlay__card" role="dialog" aria-modal="true" aria-labelledby="bd-overlay-title">
          <div class="bd-overlay__icon" aria-hidden="true"><span class="bd-heart-glyph">♥</span><i></i></div>
          <h2 class="bd-overlay__title" id="bd-overlay-title" data-overlay-title>正在接入节拍…</h2>
          <p class="bd-overlay__text" data-overlay-text>曲目与谱面加载中</p>
          <div class="bd-overlay__actions">
            <button type="button" class="bd-btn bd-btn--primary" data-act="unlock" hidden>点击开启声音</button>
            <button type="button" class="bd-btn bd-btn--primary" data-act="retry" hidden>重试加载音乐</button>
            <button type="button" class="bd-btn bd-btn--ghost" data-act="silent" hidden>静音继续</button>
          </div>
          <div class="bd-overlay__bar" aria-hidden="true"><i></i></div>
        </div>
      </div>`;
    stage.appendChild(root);

    const $ = (sel) => root.querySelector(sel);
    const $$ = (sel) => Array.from(root.querySelectorAll(sel));
    const bgCanvas = $('.bd-canvas--bg');
    const playCanvas = $('.bd-canvas--play');
    const bgCtx = bgCanvas.getContext('2d');
    const playCtx = playCanvas.getContext('2d');
    const hudEl = $('.bd-hud');
    const overlayEl = $('[data-overlay]');
    const overlayTitle = $('[data-overlay-title]');
    const overlayText = $('[data-overlay-text]');
    const overlayBar = $('.bd-overlay__bar');
    const btnUnlock = $('[data-act="unlock"]');
    const btnRetry = $('[data-act="retry"]');
    const btnSilent = $('[data-act="silent"]');
    const meNameEl = $('[data-me-name]');
    const oppNameEl = $('[data-opp-name]');
    const meScoreEl = $('[data-me-score]');
    const meComboEl = $('[data-me-combo]');
    const meAccEl = $('[data-me-acc]');
    const meLastEl = $('[data-me-last]');
    const oppScoreEl = $('[data-opp-score]');
    const oppComboEl = $('[data-opp-combo]');
    const oppAccEl = $('[data-opp-acc]');
    const oppLastEl = $('[data-opp-last]');
    const songTitleEl = $('[data-song-title]');
    const songSubEl = $('[data-song-sub]');
    const sectionEl = $('[data-section]');
    const multEl = $('[data-mult]');
    const leadEl = $('[data-lead]');
    const timeEl = $('[data-time]');
    const progressEl = $('[data-progress]');
    const progressFill = $('[data-progress-fill]');
    const progressTicks = $('[data-progress-ticks]');
    // ---- Season 2 新 DOM ----
    const meFeverEl = $('[data-me-fever]');
    const meGaugeEl = $('[data-me-gauge]');
    const meFeverHint = $('[data-me-fever-hint]');
    const oppFeverEl = $('[data-opp-fever]');
    const oppGaugeEl = $('[data-opp-gauge]');
    const oppFeverHint = $('[data-opp-fever-hint]');
    const pickEl = $('[data-pick]');
    const pickCardsEl = $('[data-pick-cards]');
    const pickBarEl = $('[data-pick-bar]');
    const pickP1El = $('[data-pick-p1]');
    const pickP2El = $('[data-pick-p2]');
    const pickRemainEl = $('[data-pick-remaining]');
    const readyEl = $('[data-ready]');
    const readySongEl = $('[data-ready-song]');
    const readyCountEl = $('[data-ready-count]');
    meNameEl.textContent = myName;
    oppNameEl.textContent = oppName;

    // 4 个轨道触控区（透明大按钮 + 底部键帽）
    const pads = [];
    const padPointers = [new Set(), new Set(), new Set(), new Set()];
    for (let lane = 0; lane < 4; lane += 1) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'bd-pad';
      b.dataset.lane = String(lane);
      b.tabIndex = -1;
      b.setAttribute('aria-label', `轨道 ${lane + 1}：${KEY_LABELS[lane][0]} 或 ${KEY_LABELS[lane][1]}`);
      b.innerHTML = `<span class="bd-key"><span class="bd-key__main">${KEY_LABELS[lane][0]}</span><span class="bd-key__sub">${KEY_LABELS[lane][1]}</span></span>`;
      root.insertBefore(b, overlayEl);
      pads.push(b);
    }

    // ------------------------------------------------------------------ 状态
    const S = {
      root,
      ctx,
      A,
      mySlot,
      oppSlot,
      myRgb,
      oppRgb,
      myHex,
      startAt,
      serverNow,
      reduced,
      disposed: false,
      raf: 0,
      lastFrame: 0,
      timers: [],
      W: 0,
      H: 0,
      dpr: 1,
      narrow: false,
      chart: null,
      notes: [],
      byId: new Map(),
      byLane: [[], [], [], []],
      sections: [],
      fallTime: 1.9,
      section: null,
      prevSongTime: -99,
      phase: 'boot', // boot | pick | ready | playing | over
      clockMode: 'server', // audio | silent | over
      t0: 0,
      song: null,
      audioScheduled: false,
      audioTrying: false,
      audioErr: null,
      silentMode: false,
      overlay: 'loading',
      retrying: false,
      overlayShownAt: 0,
      // ---- Season 2：曲库 / 选曲 / Hold / FEVER ----
      manifest: null,
      pickMs: PICK_MS,
      countdownMs: COUNTDOWN_MS,
      musicStartAt: startAt + PICK_MS + COUNTDOWN_MS,
      chosenSongId: null,
      chosenDef: null,
      selectedSong: null, // 本机在选曲阶段的临时选择
      picksLive: [null, null],
      pickRemainingMs: PICK_MS,
      songResolved: false,
      audioReady: false, // 已尝试解码（可能有部分失败）
      audioDecoding: false,
      decodedSongIds: new Set(),
      audioDecodeErr: new Map(),
      holds: [null, null, null, null], // 本机进行中的 Hold（每轨至多一个）
      feverVisual: 0,
      feverLayer: null,
      noiseBuf: null,
      ownSnap: null,
      own: newSide(),
      oppSnap: null,
      finalOwn: null,
      finalOpp: null,
      result: null,
      winner: undefined,
      overAt: 0,
      overSongTime: 0,
      overParts: [],
      lastHudAt: 0,
      hudCache: {},
      oppLast: null,
      oppLastAt: 0,
      parts: [],
      popups: [],
      floats: [],
      laneHitAt: [-9, -9, -9, -9],
      laneMissAt: [-9, -9, -9, -9],
      laneDown: [0, 0, 0, 0],
      heldKeys: new Set(),
      milestone: null,
      banner: null,
      comboPop: 0,
      flash: 0,
      shake: 0,
      lastMissSfx: 0,
      lastJudgment: null,
      lastJudgmentAt: 0,
      lateGoAt: 0,
      silentAt: 0,
      suspendedFor: 0,
      env: null,
      spec: null,
      barVals: new Float32Array(28),
      amb: [],
      L: null,
      bgGrad: null,
      playGrad: null,
      chartErr: null,
      firstFrameDrawn: false,
      rafCount: 0,
    };

    function newSide() {
      return {
        resolved: new Set(),
        counts: { PERFECT: 0, GREAT: 0, GOOD: 0, MISS: 0 },
        combo: 0,
        maxCombo: 0,
        score: 0,
        weighted: 0,
        cursor: 0,
        // Season 2 本地镜像（用于即时 HUD / 倍率）
        gauge: 0,
        feverEndSongMs: 0,
        feverCount: 0,
        holdCompletions: 0,
        holdBreaks: 0,
        holdBonus: 0,
      };
    }
    for (let i = 0; i < 28; i += 1) {
      S.amb.push({
        x: Math.random(),
        y: Math.random(),
        s: rand(2.2, 7.5),
        vy: rand(0.012, 0.045),
        sway: rand(0.004, 0.018),
        ph: rand(0, TAU),
        kind: i % 3 === 0 ? 'heart' : 'dot',
        col: [myRgb, oppRgb, VIOLET, GOLD][i % 4],
      });
    }

    // ------------------------------------------------------------------ 布局
    function measure() {
      const rect = root.getBoundingClientRect();
      const W = Math.max(1, Math.round(rect.width));
      const H = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (W === S.W && H === S.H && dpr === S.dpr && S.L) return;
      S.W = W;
      S.H = H;
      S.dpr = dpr;
      for (const cv of [bgCanvas, playCanvas]) {
        cv.width = Math.round(W * dpr);
        cv.height = Math.round(H * dpr);
      }
      bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      playCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const narrow = W < 760;
      S.narrow = narrow;
      const hudH = Math.ceil(hudEl.getBoundingClientRect().height || (narrow ? 112 : 84));
      const fieldW = narrow ? Math.min(W * 0.94, 540) : Math.min(W * 0.46, 600);
      const fieldX = (W - fieldW) / 2;
      const laneW = fieldW / 4;
      const panelTop = hudH + (narrow ? 8 : 14);
      const panelBottom = H - (narrow ? 8 : 16);
      const judgeY = panelBottom - Math.max(narrow ? 74 : 86, (panelBottom - panelTop) * (narrow ? 0.13 : 0.15));
      const travelTop = panelTop - 26;
      const L = {
        W, H, narrow, hudH, fieldW, fieldX, laneW,
        panelTop, panelBottom, panelX: fieldX - (narrow ? 7 : 16), panelW: fieldW + (narrow ? 14 : 32),
        panelY: panelTop - 12, panelH: panelBottom - panelTop + 24,
        judgeY, travelTop, travelSpan: judgeY - travelTop,
        // 矮屏（手机横屏）时按可视行程收窄音符高度，避免 8 分音符挤在一起
        noteH: clamp(Math.min(laneW * 0.27, (judgeY - travelTop) * 0.042), 12, 28),
        noteW: laneW * 0.76,
        approach: clamp(S.fallTime || 1.9, 1.2, 2.6),
        heartX: W / 2,
        heartY: H * 0.47,
        heartS: Math.min(W, H) * (narrow ? 0.18 : 0.2),
        ecgY: H * (narrow ? 0.34 : 0.36),
        keyY: 0,
      };
      S.L = L;

      // pads 对齐轨道
      pads.forEach((p, i) => {
        p.style.left = `${fieldX + i * laneW}px`;
        p.style.top = `${panelTop - 4}px`;
        p.style.width = `${laneW}px`;
        p.style.height = `${H - panelTop + 4}px`;
      });

      // 缓存渐变
      const sky = bgCtx.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, '#07060f');
      sky.addColorStop(0.45, '#0d0920');
      sky.addColorStop(0.78, '#150b2b');
      sky.addColorStop(1, '#1d0d2e');
      const gp = bgCtx.createRadialGradient(W * 0.16, H * 0.78, 0, W * 0.16, H * 0.78, Math.max(W, H) * 0.55);
      gp.addColorStop(0, rgba(myRgb, 0.42));
      gp.addColorStop(0.55, rgba(myRgb, 0.12));
      gp.addColorStop(1, rgba(myRgb, 0));
      const go = bgCtx.createRadialGradient(W * 0.86, H * 0.24, 0, W * 0.86, H * 0.24, Math.max(W, H) * 0.5);
      go.addColorStop(0, rgba(oppRgb, 0.32));
      go.addColorStop(0.6, rgba(oppRgb, 0.08));
      go.addColorStop(1, rgba(oppRgb, 0));
      const gv = bgCtx.createRadialGradient(W * 0.5, H * 0.5, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.5);
      gv.addColorStop(0, rgba(VIOLET, 0.26));
      gv.addColorStop(0.65, rgba(VIOLET, 0.07));
      gv.addColorStop(1, rgba(VIOLET, 0));
      const ecg = bgCtx.createLinearGradient(0, 0, W, 0);
      ecg.addColorStop(0, rgba(myRgb, 0.15));
      ecg.addColorStop(0.5, rgba(CREAM, 0.9));
      ecg.addColorStop(1, rgba(oppRgb, 0.15));
      const hg = bgCtx.createLinearGradient(W * 0.35, H * 0.3, W * 0.65, H * 0.66);
      hg.addColorStop(0, '#ff7ab0');
      hg.addColorStop(0.5, '#b07cff');
      hg.addColorStop(1, '#3ee6ff');
      const heartGlow = bgCtx.createRadialGradient(L.heartX, L.heartY, 0, L.heartX, L.heartY, L.heartS * 4.2);
      heartGlow.addColorStop(0, rgba([255, 92, 168], 0.28));
      heartGlow.addColorStop(0.5, rgba([176, 124, 255], 0.12));
      heartGlow.addColorStop(1, 'rgba(176,124,255,0)');
      S.bgGrad = { sky, gp, go, gv, ecg, hg, heartGlow };

      // play canvas 渐变
      const panel = playCtx.createLinearGradient(0, L.panelY, 0, L.panelY + L.panelH);
      panel.addColorStop(0, 'rgba(8,6,19,0.62)');
      panel.addColorStop(0.55, 'rgba(8,6,19,0.50)');
      panel.addColorStop(1, 'rgba(8,6,19,0.68)');
      const laneBase = [];
      const laneHot = [];
      const laneMissG = [];
      for (let i = 0; i < 4; i += 1) {
        const g = playCtx.createLinearGradient(0, L.panelTop, 0, L.judgeY);
        g.addColorStop(0, rgba(myRgb, 0));
        g.addColorStop(0.55, rgba(myRgb, 0.035));
        g.addColorStop(1, rgba(myRgb, 0.11));
        laneBase.push(g);
        const g2 = playCtx.createLinearGradient(0, L.panelTop, 0, L.judgeY);
        g2.addColorStop(0, rgba(myRgb, 0));
        g2.addColorStop(0.4, rgba(myRgb, 0.10));
        g2.addColorStop(1, rgba(myRgb, 0.34));
        laneHot.push(g2);
        const g3 = playCtx.createLinearGradient(0, L.panelTop, 0, L.judgeY);
        g3.addColorStop(0, rgba(RED, 0));
        g3.addColorStop(1, rgba(RED, 0.22));
        laneMissG.push(g3);
      }
      const beam = playCtx.createLinearGradient(0, L.judgeY, 0, L.judgeY - L.travelSpan * 0.56);
      beam.addColorStop(0, rgba(myRgb, 0.5));
      beam.addColorStop(0.35, rgba(myRgb, 0.18));
      beam.addColorStop(1, rgba(myRgb, 0));
      const judge = playCtx.createLinearGradient(L.fieldX, 0, L.fieldX + L.fieldW, 0);
      judge.addColorStop(0, rgba(myRgb, 0.1));
      judge.addColorStop(0.5, rgba(CREAM, 0.95));
      judge.addColorStop(1, rgba(myRgb, 0.1));
      const fieldEdge = playCtx.createLinearGradient(0, L.panelTop, 0, L.panelBottom);
      fieldEdge.addColorStop(0, rgba(myRgb, 0.05));
      fieldEdge.addColorStop(0.7, rgba(myRgb, 0.35));
      fieldEdge.addColorStop(1, rgba(myRgb, 0.6));
      S.playGrad = { panel, laneBase, laneHot, laneMissG, beam, judge, fieldEdge };
    }

    // ------------------------------------------------------------------ 音效
    function panFor(lane) {
      return (lane - 1.5) / 1.5 * 0.42;
    }
    function sfxHit(j, lane) {
      const name = j === 'PERFECT' ? 'perfect' : j === 'GREAT' ? 'great' : 'good';
      const gain = j === 'PERFECT' ? 0.42 : j === 'GREAT' ? 0.38 : 0.34;
      safeSfx(S.A, name, { gain, pan: panFor(lane) });
    }

    // ------------------------------------------------------------------ 音频调度
    function latencyComp(actx) {
      try {
        const v = Number(actx.outputLatency);
        if (Number.isFinite(v) && v > 0) return Math.min(0.08, v);
        const b = Number(actx.baseLatency);
        if (Number.isFinite(b) && b > 0) return Math.min(0.08, b);
      } catch {
        /* ignore */
      }
      return 0;
    }

    // ------------------------------------------------------------------ 选曲 UI / 歌曲时间
    function defaultMusicStartAt() {
      return S.startAt + (Number(S.pickMs) || 0) + (Number(S.countdownMs) || 0);
    }

    function songTimeNow() {
      if (S.phase === 'over') return S.overSongTime;
      if (S.clockMode === 'audio' && S.song && S.song.ctx) {
        return S.song.ctx.currentTime + S.t0;
      }
      return (S.serverNow() - S.musicStartAt) / 1000;
    }

    function isOwnFeverAt(songMs) {
      return S.own.feverEndSongMs > 0 && songMs < S.own.feverEndSongMs;
    }
    function feverMultLocal(songMs) {
      return isOwnFeverAt(songMs) ? FEVER_MULT : 1;
    }

    function songLabel(songId) {
      if (!songId) return '未选择';
      const def = S.manifest && S.manifest.songs.find((s) => s.id === songId);
      return def ? `${def.titleZh} ${def.title}` : songId;
    }

    function buildPickCards() {
      if (!pickCardsEl || !S.manifest) return;
      const order = S.manifest.songs;
      pickCardsEl.innerHTML = '';
      for (const def of order) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'bd-song';
        card.dataset.song = def.id;
        card.style.setProperty('--song-a', def.accent || '#ff5c8a');
        card.style.setProperty('--song-b', def.accent2 || '#b07cff');
        const stars = '★'.repeat(Math.max(1, Math.min(7, Number(def.level) || 4)));
        const metaBits = [`${def.bpm} BPM`, `${Number(def.duration).toFixed(1)}s`, `${def.noteCount} notes`];
        if (def.holdCount > 0) metaBits.push(`${def.holdCount} HOLD`);
        if (def.doubleCount > 0) metaBits.push(`${def.doubleCount} 双押`);
        const isDefault = def.id === S.manifest.defaultSong;
        const chartFailed = load.chartErr.has(def.id) && !load.charts.has(def.id);
        card.innerHTML = `
          <span class="bd-song__top">
            <span class="bd-song__diff">${def.difficulty || ''} <em>${def.difficultyEn || ''}</em></span>
            <span class="bd-song__lvl" aria-label="难度 ${def.level} 星">${stars}</span>
          </span>
          <span class="bd-song__title">${def.title || ''}</span>
          <span class="bd-song__zh">${def.titleZh || ''}</span>
          <span class="bd-song__tags">${metaBits.join(' · ')}</span>
          <span class="bd-song__desc">${def.desc || ''}</span>
          <span class="bd-song__foot">
            <span class="bd-song__pick">${chartFailed ? '谱面加载失败 · 不可选' : '选择这首'}</span>
            <span class="bd-song__mark">${isDefault ? 'DEFAULT · 默认' : 'NEED BOTH · 双方同选'}</span>
          </span>
          <span class="bd-song__badge" data-badge hidden>已选</span>
          <span class="bd-song__opp" data-oppbadge hidden></span>`;
        if (chartFailed) card.disabled = true;
        card.addEventListener('click', () => pickSong(def.id));
        pickCardsEl.appendChild(card);
      }
      renderPicks();
    }

    function renderPicks() {
      if (!pickCardsEl) return;
      const myPick = S.selectedSong || S.picksLive[S.mySlot] || null;
      const oppPick = S.picksLive[S.oppSlot] || null;
      for (const card of Array.from(pickCardsEl.children)) {
        const id = card.dataset.song;
        const mine = myPick === id;
        card.classList.toggle('is-mine', mine);
        card.classList.toggle('is-opp', oppPick === id);
        card.setAttribute('aria-pressed', String(mine));
        const badge = card.querySelector('[data-badge]');
        if (badge) badge.hidden = !mine;
        const oppBadge = card.querySelector('[data-oppbadge]');
        if (oppBadge) {
          oppBadge.hidden = !(oppPick === id);
          if (oppPick === id) oppBadge.textContent = `对手已选 · ${oppName}`;
        }
      }
      const both = myPick && oppPick && myPick === oppPick;
      if (pickP1El) {
        pickP1El.textContent = `P1 ${nameOf(0)}：${songLabel(S.picksLive[0])}`;
        pickP1El.classList.toggle('is-mine', S.mySlot === 0);
      }
      if (pickP2El) {
        pickP2El.textContent = `P2 ${nameOf(1)}：${songLabel(S.picksLive[1])}`;
        pickP2El.classList.toggle('is-mine', S.mySlot === 1);
      }
      if (pickRemainEl && both) pickRemainEl.dataset.both = '1';
      else if (pickRemainEl) delete pickRemainEl.dataset.both;
    }

    function pickSong(songId) {
      if (S.disposed || S.phase !== 'pick' || !S.manifest) return;
      if (S.overlay !== 'none' && S.overlay !== 'loading') return;
      const def = S.manifest.songs.find((s) => s.id === songId);
      if (!def) return;
      if (load.chartErr.has(songId) && !load.charts.has(songId)) return;
      if (S.selectedSong === songId) return;
      S.selectedSong = songId;
      try {
        if (S.ctx.net && typeof S.ctx.net.sendInput === 'function') S.ctx.net.sendInput({ type: 'pick', song: songId });
      } catch {
        /* ignore */
      }
      safeSfx(S.A, 'ui-click', { gain: 0.26 });
      renderPicks();
    }

    function applyManifest(m) {
      S.manifest = m;
      S.pickMs = Number.isFinite(Number(m.pickMs)) ? Number(m.pickMs) : PICK_MS;
      S.countdownMs = Number.isFinite(Number(m.countdownMs)) ? Number(m.countdownMs) : COUNTDOWN_MS;
      S.musicStartAt = S.startAt + S.pickMs + S.countdownMs;
      // 若服务端快照已先到（极少见），以服务端时间为准
      if (S.snap && Number.isFinite(Number(S.snap.musicStartAt))) S.musicStartAt = Number(S.snap.musicStartAt);
      const def = m.songs.find((s) => s.id === m.defaultSong) || m.songs[0];
      if (songTitleEl && !S.chosenSongId && def) {
        songTitleEl.textContent = def.title || 'BEAT DUEL';
        songSubEl.textContent = `${def.titleZh || ''} · ${def.bpm || ''} BPM`;
      }
      buildPickCards();
      if (S.phase === 'boot') S.phase = 'pick';
      if (pickEl) pickEl.hidden = false;
      // 若选曲已由服务端结算（快照先到），直接激活
      if (S.snap && S.snap.song && !S.songResolved) ensureSongActivated(String(S.snap.song));
      updateHud(true);
    }

    // ------------------------------------------------------------------ 选曲结果 → 激活曲目
    let resolvingSongId = null;

    function ensureSongActivated(songId) {
      if (S.disposed || !S.manifest || !songId) return;
      if (S.chosenSongId === songId && S.chart) return;
      const def = S.manifest.songs.find((s) => s.id === songId);
      if (!def) return;
      S.chosenSongId = songId;
      S.chosenDef = def;
      S.songResolved = true;
      if (pickEl) pickEl.hidden = true;
      if (readyEl) readyEl.hidden = false;
      if (readySongEl) readySongEl.textContent = `${def.titleZh} ${def.title} · ${def.difficulty}`;
      const chart = load.charts.get(songId);
      if (chart) {
        applyActiveSong(def, chart);
        maybeSchedule();
        return;
      }
      if (resolvingSongId === songId) return;
      resolvingSongId = songId;
      fetchChart(songId)
        .then((c) => {
          resolvingSongId = null;
          if (S.disposed || S.chosenSongId !== songId) return;
          applyActiveSong(def, c);
          maybeSchedule();
        })
        .catch((err) => {
          resolvingSongId = null;
          load.chartErr.set(songId, err);
          if (!S.disposed) showOverlay('chartError');
        });
    }

    function applyActiveSong(def, data) {
      const notes = [];
      const byId = new Map();
      const byLane = [[], [], [], []];
      const raw = Array.isArray(data.notes) ? data.notes : [];
      for (const n of raw) {
        if (!n || !Number.isInteger(n.id) || !Number.isFinite(n.t) || !Number.isInteger(n.lane) || n.lane < 0 || n.lane > 3) continue;
        const note = {
          id: n.id,
          t: Number(n.t),
          lane: n.lane,
          hold: n.hold === true,
          dur: n.hold === true ? Number(n.dur) || 0 : 0,
        };
        if (byId.has(note.id)) continue;
        byId.set(note.id, note);
        notes.push(note);
        byLane[note.lane].push(note);
      }
      notes.sort((a, b) => a.t - b.t || a.lane - b.lane);
      for (const list of byLane) list.sort((a, b) => a.t - b.t);
      if (!notes.length) {
        showOverlay('chartError');
        return;
      }
      S.chart = data;
      S.notes = notes;
      S.byId = byId;
      S.byLane = byLane;
      S.fallTime = clamp(Number(data.fallTime) || 1.9, 1.15, 2.6);
      const secs = Array.isArray(data.sections) && data.sections.length ? data.sections : [];
      S.sections = secs
        .filter((s) => s && Number.isFinite(s.start) && Number.isFinite(s.end))
        .map((s) => ({
          name: String(s.name || 'section'),
          label: String(s.label || ''),
          en: String(s.en || s.name || ''),
          start: Number(s.start),
          end: Number(s.end),
          energy: clamp(Number(s.energy) || 0.6, 0, 1),
        }))
        .sort((a, b) => a.start - b.start);
      S.section = sectionAt(0);
      S.songResolved = true;

      // 重置本机局内状态（此时尚未开歌）
      S.own = newSide();
      S.holds = [null, null, null, null];
      S.parts.length = 0;
      S.popups.length = 0;
      S.floats.length = 0;
      S.ownSnap = null;
      S.env = null;
      S.envSongId = null;
      S.barVals.fill(0);
      S.banner = null;
      S.milestone = null;
      S.feverVisual = 0;
      S.feverLayer && stopFeverLayer();
      S.prevSongTime = -99;
      S.lastHudAt = 0;

      // HUD 标题 / 进度刻度
      const title = (def && def.title) || data.title || 'Heartbeat Overdrive';
      const titleZh = (def && def.titleZh) || data.titleZh || '';
      songTitleEl.textContent = title;
      const diff = (def && def.difficulty) || data.difficulty || '';
      const bpm = (def && def.bpm) || Number(data.bpm) || 126;
      const holdTotal = notes.filter((n) => n.hold).length;
      songSubEl.textContent = `${titleZh ? `${titleZh} · ` : ''}${diff ? `${diff} · ` : ''}${bpm} BPM${holdTotal ? ` · ${holdTotal} HOLD` : ''}`;
      progressTicks.innerHTML = '';
      for (const sec of S.sections) {
        if (sec.start <= 0.01) continue;
        const i = document.createElement('i');
        i.style.left = `${clamp((sec.start / S.duration()) * 100, 0, 100)}%`;
        if (sec.name === 'finalChorus') i.classList.add('is-final');
        progressTicks.appendChild(i);
      }
      if (readyEl) {
        readyEl.hidden = false;
        if (readySongEl) readySongEl.textContent = `${titleZh} ${title}${diff ? ` · ${diff}` : ''}`;
      }
      measure();
      if (S.phase !== 'over') S.phase = songTimeNow() < -0.02 ? 'ready' : 'playing';
      updateHud(true);
    }

    S.duration = function duration() {
      return Number(S.chart && S.chart.duration) || 80;
    };

    function sectionAt(t) {
      const secs = S.sections;
      if (!secs.length) return null;
      if (t <= secs[0].start) return secs[0];
      for (let i = 0; i < secs.length; i += 1) {
        if (t >= secs[i].start && t < secs[i].end) return secs[i];
      }
      return secs[secs.length - 1];
    }

    // ------------------------------------------------------------------ 音频调度
    function stopSong(fade = 0.4) {
      const s = S.song;
      S.song = null;
      if (!s) return;
      try {
        const t = s.ctx.currentTime;
        const g = s.gain.gain;
        g.cancelScheduledValues(t);
        const cur = Math.max(0.0001, Number(g.value) || 0.0001);
        g.setValueAtTime(cur, t);
        g.exponentialRampToValueAtTime(0.0001, t + Math.max(0.03, fade));
        s.source.stop(t + Math.max(0.04, fade) + 0.03);
      } catch {
        /* ignore */
      }
      const tid = setTimeout(() => {
        try {
          s.source.disconnect();
          if (s.analyser) s.analyser.disconnect();
          s.gain.disconnect();
        } catch {
          /* ignore */
        }
      }, 1400);
      S.timers.push(tid);
    }

    function chosenBuffer() {
      return S.chosenSongId ? load.decoded.get(S.chosenSongId) || null : null;
    }
    function chosenDecodeError() {
      if (!S.chosenSongId) return null;
      return S.audioDecodeErr.get(S.chosenSongId) || load.decodeErr.get(S.chosenSongId) || null;
    }

    function maybeSchedule() {
      if (S.disposed || S.phase === 'over' || S.audioScheduled || S.silentMode) return false;
      if (!S.songResolved || !S.chosenSongId) return false;
      const A = S.A;
      let actx = null;
      try {
        actx = A && A.ctx;
      } catch {
        actx = null;
      }
      if (!actx || actx.state !== 'running') return false;
      if (chosenDecodeError()) {
        S.audioErr = Object.assign(new Error('所选曲目音频加载失败'), { code: 'audio' });
        return false;
      }
      const buf = chosenBuffer();
      if (!buf) return false;
      if (S.env == null || S.envSongId !== S.chosenSongId) {
        S.env = computeEnvelope(buf);
        S.envSongId = S.chosenSongId;
      }
      if (!S.spec) {
        try {
          S.spec = new Uint8Array(128);
        } catch {
          S.spec = null;
        }
      }
      return scheduleSong(actx, buf);
    }

    function scheduleSong(actxA, buf) {
      try {
        const nowS = S.serverNow();
        const late = (nowS - S.musicStartAt) / 1000;
        const lat = latencyComp(actxA);
        let when;
        let offset = 0;
        if (late <= -0.04) {
          when = actxA.currentTime + -late;
        } else {
          // 已过音乐起点：从当前歌曲位置切入，保持歌曲/谱面/服务器时钟一致
          const lead = 0.09;
          when = actxA.currentTime + lead;
          offset = Math.max(0, (nowS - S.musicStartAt) / 1000 + lead + lat);
          if (offset >= buf.duration - 1.0) {
            enterSilent('too-late');
            return false;
          }
        }
        const source = actxA.createBufferSource();
        source.buffer = buf;
        let analyser = null;
        try {
          analyser = actxA.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.82;
        } catch {
          analyser = null;
        }
        const gain = actxA.createGain();
        gain.gain.value = 0.0001;
        if (analyser) {
          source.connect(analyser);
          analyser.connect(gain);
        } else {
          source.connect(gain);
        }
        let dest = actxA.destination;
        try {
          if (S.A && S.A.masterIn && typeof S.A.masterIn.connect === 'function') dest = S.A.masterIn;
        } catch {
          /* ignore */
        }
        gain.connect(dest);

        source.start(when, offset);
        const tNow = actxA.currentTime;
        gain.gain.setValueAtTime(0.0001, Math.max(tNow, when - 0.012));
        gain.gain.exponentialRampToValueAtTime(1, Math.max(tNow + 0.02, when) + 0.06);

        S.song = { source, gain, analyser, ctx: actxA, when, offset, latencyComp: lat, songId: S.chosenSongId };
        S.t0 = offset - when - lat;
        S.clockMode = 'audio';
        S.audioScheduled = true;
        S.audioErr = null;
        S.suspendedFor = 0;
        if (offset > 0.3) S.lateGoAt = performance.now();
        hideOverlay();
        return true;
      } catch (err) {
        S.audioErr = Object.assign(new Error('歌曲调度失败'), { code: 'audio', cause: err });
        return false;
      }
    }

    async function ensureAudio(force = false) {
      if (S.disposed || S.audioScheduled || S.silentMode || !S.manifest) return false;
      if (S.audioTrying && !force) return false;
      S.audioTrying = true;
      try {
        const A = S.A;
        if (!A) {
          const e = new Error('音频引擎不可用');
          e.code = 'audio';
          throw e;
        }
        let actx = null;
        try {
          actx = A.ctx;
        } catch {
          actx = null;
        }
        if (!actx || actx.state !== 'running') {
          try {
            if (typeof A.unlock === 'function') await A.unlock();
          } catch {
            /* ignore */
          }
          try {
            actx = A.ctx;
          } catch {
            actx = null;
          }
        }
        if (!actx || actx.state !== 'running') {
          const e = new Error('需要一次点击开启声音');
          e.code = 'gesture';
          throw e;
        }
        // 解码两首曲目（都可能在选曲阶段被选中）
        if (S.audioDecoding) {
          // 另一路已在解码：等它完成即可（避免重复解码）
        } else {
          S.audioDecoding = true;
          try {
            const ids = S.manifest.songs.map((s) => s.id);
            await Promise.allSettled(
              ids.map(async (id) => {
                try {
                  await decodeSong(A, id);
                  S.decodedSongIds.add(id);
                  S.audioDecodeErr.delete(id);
                } catch (err) {
                  S.audioDecodeErr.set(id, err);
                }
              }),
            );
          } finally {
            S.audioDecoding = false;
          }
        }
        S.audioReady = true;
        if (S.disposed || S.audioScheduled || S.silentMode) return false;
        const ok = maybeSchedule();
        if (ok) {
          S.audioErr = null;
          if (S.phase !== 'pick') hideOverlay();
          return true;
        }
        if (S.songResolved && songTimeNow() >= 0.9) {
          if (chosenDecodeError()) {
            S.audioErr = Object.assign(new Error('所选曲目音频加载失败'), { code: 'audio', cause: chosenDecodeError() });
          }
          showAudioOverlay();
        }
        return false;
      } catch (err) {
        S.audioErr = err && err.code ? err : Object.assign(new Error('音频加载失败'), { code: 'audio', cause: err });
        const st = songTimeNow();
        if (!S.disposed && S.songResolved && st >= 0.9) showAudioOverlay();
        return false;
      } finally {
        S.audioTrying = false;
      }
    }

    function enterSilent(reason) {
      if (S.disposed) return;
      const already = S.silentMode;
      if (S.song) stopSong(0.14);
      S.silentMode = true;
      S.audioScheduled = false;
      S.audioErr = null;
      S.clockMode = 'silent';
      S.session = reason || 'silent';
      stopFeverLayer();
      hideOverlay();
      if (!already) {
        S.silentAt = performance.now();
        root.classList.add('is-silent');
        S.lateGoAt = performance.now();
        if (S.phase === 'boot') S.phase = 'pick';
      }
    }

    // ------------------------------------------------------------------ 浮层
    function setOverlayButton(btn, show) {
      if (!btn) return;
      btn.hidden = !show;
    }
    function showOverlay(kind, opts = {}) {
      S.overlay = kind;
      S.overlayShownAt = performance.now();
      overlayEl.hidden = false;
      overlayEl.dataset.kind = kind;
      const titles = {
        loading: opts.title || '正在接入节拍…',
        slow: '音乐加载慢了一点',
        gesture: '还差一下点击',
        audioError: '音乐没加载出来',
        chartError: '谱面没加载出来',
      };
      const texts = {
        loading: opts.text || '曲目与谱面加载中，马上开始',
        slow: '谱面与歌曲会保持对齐，稍等片刻；也可以先静音继续（节拍与计分照常）',
        gesture: '浏览器需要一次点击才能开启声音。点下面按钮，或先静音继续。',
        audioError: '可以重试加载；或先静音继续——谱面、判定与计分仍按服务器时钟同步。',
        chartError: '检查一下连接后再试。没有曲库/谱面就无法开始这一局。',
      };
      overlayTitle.textContent = titles[kind] || '';
      overlayText.textContent = texts[kind] || '';
      overlayBar.hidden = kind !== 'loading';
      setOverlayButton(btnUnlock, kind === 'gesture');
      setOverlayButton(btnRetry, kind !== 'loading' && kind !== 'gesture');
      setOverlayButton(btnSilent, kind !== 'loading' && kind !== 'chartError');
      try {
        const primary = kind === 'gesture' ? btnUnlock : kind === 'loading' ? null : btnRetry;
        if (primary && !primary.hidden) primary.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
    function hideOverlay() {
      S.overlay = 'none';
      overlayEl.hidden = true;
      overlayEl.dataset.kind = 'none';
    }
    function showAudioOverlay() {
      if (S.silentMode || S.phase === 'over' || S.audioScheduled || !S.chosenSongId) return;
      if (S.audioErr && S.audioErr.code === 'gesture') showOverlay('gesture');
      else if (S.audioErr) showOverlay('audioError');
      else showOverlay('slow');
    }
    function onOverlayClick(e) {
      const btn = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
      if (!btn) return;
      const act = btn.dataset.act;
      e.preventDefault();
      if (act === 'silent') {
        enterSilent('user');
      } else if (act === 'retry' || act === 'unlock') {
        retryAudio(act === 'unlock');
      }
    }
    async function retryAudio(alsoUnlock) {
      if (S.retrying || S.disposed) return;
      S.retrying = true;
      S.audioErr = null;
      showOverlay('loading', { title: alsoUnlock ? '正在开启声音…' : '重新加载中…', text: '马上就好，谱面与歌曲会保持对齐' });
      try {
        const chartsMissing = !S.manifest || S.manifest.songs.some((s) => load.chartErr.has(s.id) && !load.charts.has(s.id));
        if (!S.chosenSongId && (chartsMissing || S.chartErr)) {
          await bootFlow(true);
        } else if (S.chosenSongId && !load.charts.has(S.chosenSongId) && load.chartErr.has(S.chosenSongId)) {
          // 所选曲目谱面失败：重新拉取
          try {
            const c = await fetchChart(S.chosenSongId);
            const def = S.manifest.songs.find((s) => s.id === S.chosenSongId);
            if (def && c && !S.disposed) {
              applyActiveSong(def, c);
              hideOverlay();
            }
          } catch (err) {
            load.chartErr.set(S.chosenSongId, err);
            showOverlay('chartError');
            return;
          }
          if (alsoUnlock) {
            try {
              if (S.A && typeof S.A.unlock === 'function') await S.A.unlock();
            } catch {
              /* ignore */
            }
          }
          await ensureAudio(true);
        } else {
          if (alsoUnlock) {
            try {
              if (S.A && typeof S.A.unlock === 'function') await S.A.unlock();
            } catch {
              /* ignore */
            }
          }
          // 等已在进行的解码/调度；强制重试解码失败的曲目
          await ensureAudio(true);
        }
      } finally {
        S.retrying = false;
        if (S.overlay === 'loading') {
          if (S.chosenSongId) {
            if (!S.audioScheduled && !S.silentMode) showAudioOverlay();
            else hideOverlay();
          } else if (!S.manifest) showOverlay('chartError');
          else hideOverlay();
        }
      }
    }

    // ------------------------------------------------------------------ 启动 / 重试
    async function bootFlow(isRetry) {
      try {
        S.chartErr = null;
        if (!S.manifest) showOverlay('loading', { title: isRetry ? '重新加载曲库…' : undefined, text: isRetry ? '再试一次，马上就好' : undefined });
        const m = await fetchManifest();
        if (S.disposed) return;
        if (!S.manifest) applyManifest(m);
        // 拉取两首谱面（并行；失败不影响选曲，卡片会标记/或选曲后重试）
        const results = await Promise.allSettled(m.songs.map((s) => fetchChart(s.id)));
        results.forEach((r, i) => {
          if (r.status === 'rejected') load.chartErr.set(m.songs[i].id, r.reason);
        });
        if (S.disposed) return;
        buildPickCards();
        if (S.phase === 'pick' || S.phase === 'boot') {
          if (pickEl) pickEl.hidden = false;
          hideOverlay();
        }
        ensureAudio();
        if (S.chosenSongId && !S.audioScheduled && !S.silentMode && songTimeNow() >= 0.9) showAudioOverlay();
      } catch (err) {
        S.chartErr = err;
        if (S.disposed) return;
        if (S.overlay !== 'chartError') showOverlay('chartError');
      }
    }

    // ------------------------------------------------------------------ 判定 / 计分（S2：Hold + FEVER）
    function noteScore(j, comboAfter, noteT, feverMult = 1) {
      const base = BASE_SCORE[j] || 0;
      if (!base) return 0;
      const comboMult = 1 + (Math.min(Math.max(comboAfter, 0), COMBO_CAP) / COMBO_CAP) * COMBO_BONUS;
      const ch = S.chart;
      const secMult = ch && noteT >= (Number(ch.finalChorusStart) || Infinity) - 1e-6 ? Number(ch.finalChorusMult) || 1.5 : 1;
      return Math.round(base * comboMult * secMult * (Number(feverMult) || 1));
    }
    function sectionMultAt(t) {
      const ch = S.chart;
      return ch && t >= (Number(ch.finalChorusStart) || Infinity) - 1e-6 ? Number(ch.finalChorusMult) || 1.5 : 1;
    }
    function holdTailScoreLocal(note, comboAfter, feverMult = 1) {
      const comboMult = 1 + (Math.min(Math.max(comboAfter, 0), COMBO_CAP) / COMBO_CAP) * COMBO_BONUS;
      return Math.round(HOLD_BONUS_BASE * comboMult * sectionMultAt(note.t + note.dur) * (Number(feverMult) || 1));
    }
    function feverAddLocal(delta, songMs) {
      if (isOwnFeverAt(songMs)) return;
      S.own.gauge = Math.max(0, Math.min(FEVER_MAX, S.own.gauge + delta));
    }

    function markMiss(side, note, feedback) {
      if (side.resolved.has(note.id)) return;
      side.resolved.add(note.id);
      side.counts.MISS += 1;
      side.combo = 0;
      if (side === S.own) {
        feverAddLocal(FEVER_GAIN.MISS, songTimeNow() * 1000);
        if (feedback) missFx(note.lane);
      }
    }

    function finalizeBefore(side, t, feedback) {
      const ns = S.notes;
      for (let i = 0; i < ns.length; i += 1) {
        const n = ns[i];
        if (n.t >= t - 1e-6) break;
        if (!side.resolved.has(n.id)) markMiss(side, n, feedback);
      }
    }

    function updateOwnMisses(songTime) {
      const own = S.own;
      const ns = S.notes;
      const limit = WINDOW_MS.good / 1000;
      while (own.cursor < ns.length && ns[own.cursor].t + limit < songTime) {
        const n = ns[own.cursor];
        own.cursor += 1;
        if (!own.resolved.has(n.id)) markMiss(own, n, true);
      }
    }

    function pickNote(lane, now) {
      const list = S.byLane[lane];
      if (!list || !list.length) return null;
      const own = S.own;
      const good = WINDOW_MS.good / 1000;
      let best = null;
      let bestAbs = Infinity;
      for (let k = 0; k < list.length; k += 1) {
        const n = list[k];
        if (own.resolved.has(n.id)) continue;
        const dt = now - n.t;
        if (dt < -good) break; // 后面只会更晚
        if (dt > good) continue; // 已过窗（通常已自动 MISS）
        const abs = Math.abs(dt);
        if (abs < bestAbs) {
          best = n;
          bestAbs = abs;
        }
        if (best) break;
      }
      return best;
    }

    function sendHit(note, judgment, deltaMs) {
      try {
        if (S.ctx.net && typeof S.ctx.net.sendInput === 'function') {
          S.ctx.net.sendInput({ type: 'hit', noteId: note.id, lane: note.lane, judgment, deltaMs });
        }
      } catch {
        /* ignore */
      }
    }
    function sendHoldEnd(noteId, deltaMs) {
      try {
        if (S.ctx.net && typeof S.ctx.net.sendInput === 'function') {
          S.ctx.net.sendInput({ type: 'holdEnd', noteId, deltaMs });
        }
      } catch {
        /* ignore */
      }
    }

    function handlePress(lane) {
      if (S.disposed) return;
      if (S.phase !== 'playing' || S.overlay !== 'none' || !S.chart || !S.notes.length) return;
      const now = songTimeNow();
      if (now < -0.02) return;
      const songMs = now * 1000;
      const own = S.own;
      const note = pickNote(lane, now);
      if (!note) return;
      // 与服务端一致：先算上报的延迟（毫秒，保留 0.1ms）
      const deltaMs = Math.round((now - note.t) * 10000) / 10;
      const abs = Math.abs(deltaMs);
      if (abs > WINDOW_MS.good) return;
      const j = abs <= WINDOW_MS.perfect ? 'PERFECT' : abs <= WINDOW_MS.great ? 'GREAT' : 'GOOD';
      finalizeBefore(own, note.t, true);
      const feverMult = feverMultLocal(songMs);
      own.resolved.add(note.id);
      own.counts[j] += 1;
      own.combo += 1;
      if (own.combo > own.maxCombo) own.maxCombo = own.combo;
      own.weighted += ACC_WEIGHT[j];
      const pts = noteScore(j, own.combo, note.t, feverMult);
      own.score += pts;
      feverAddLocal(FEVER_GAIN[j], songMs);
      spawnHitFx(lane, j, pts);
      S.lastJudgment = j;
      S.lastJudgmentAt = performance.now();
      if (note.hold) {
        // 进入长按：按住直到尾端（松开/到尾端时结算）
        S.holds[lane] = {
          noteId: note.id,
          lane,
          startT: note.t,
          endT: note.t + note.dur,
          done: false,
          broken: false,
          brokenAt: 0,
          doneAt: 0,
        };
      }
      if (MILESTONES.includes(own.combo)) milestoneFx(own.combo);
      pulseEl(meScoreEl);
      pulseEl(meComboEl);
      updateHud(true);
      sendHit(note, j, deltaMs);
    }

    // ---- Hold 尾端 / 提前松开 ----
    function completeOwnHold(lane, deltaMs) {
      const h = S.holds[lane];
      if (!h || h.done || h.broken) return;
      const note = S.byId.get(h.noteId);
      h.done = true;
      h.doneAt = performance.now();
      if (!note) return;
      const songMs = songTimeNow() * 1000;
      const feverMult = feverMultLocal(songMs);
      const tail = holdTailScoreLocal(note, S.own.combo, feverMult);
      S.own.score += tail;
      S.own.holdBonus += tail;
      S.own.holdCompletions += 1;
      feverAddLocal(HOLD_COMPLETE_GAIN, songMs);
      spawnHoldCompleteFx(lane, tail);
      safeSfx(S.A, 'hit', { gain: 0.22, rate: 1.55, pan: panFor(lane) });
      pulseEl(meScoreEl);
      updateHud(true);
      if (deltaMs != null) sendHoldEnd(h.noteId, deltaMs);
    }

    function breakOwnHold(lane, deltaMs, songMs) {
      const h = S.holds[lane];
      if (!h || h.done || h.broken) return;
      h.broken = true;
      h.brokenAt = performance.now();
      S.own.combo = 0;
      S.own.holdBreaks += 1;
      feverAddLocal(-HOLD_BREAK_PENALTY, songMs);
      spawnHoldBreakFx(lane);
      safeSfx(S.A, 'fail', { gain: 0.3, pan: panFor(lane) });
      updateHud(true);
      if (deltaMs != null) sendHoldEnd(h.noteId, deltaMs);
    }

    /** 轨道松开（键/手指全部抬起）时结算当前 Hold。 */
    function onLaneRelease(lane) {
      if (S.phase !== 'playing') return;
      const h = S.holds[lane];
      if (!h || h.done || h.broken) return;
      const now = songTimeNow();
      const deltaMs = Math.round((now - h.endT) * 10000) / 10;
      if (deltaMs < -HOLD_GRACE_MS) {
        breakOwnHold(lane, deltaMs, now * 1000);
      } else {
        completeOwnHold(lane, deltaMs);
      }
    }

    /** 一直按住：到尾端自动完成并上报（deltaMs≈0），之后松开不再重复结算。 */
    function autoCompleteHolds(songTime) {
      for (let lane = 0; lane < 4; lane += 1) {
        const h = S.holds[lane];
        if (!h || h.done || h.broken) continue;
        if (songTime >= h.endT - 0.012) {
          const deltaMs = Math.round((songTime - h.endT) * 1000 * 10) / 10;
          completeOwnHold(lane, deltaMs);
        }
      }
    }

    // ---- FEVER ----
    function triggerFeverLocal() {
      if (S.disposed || S.phase !== 'playing' || S.overlay !== 'none') return;
      const song = songTimeNow();
      const songMs = song * 1000;
      if (isOwnFeverAt(songMs)) return;
      if (S.own.gauge < FEVER_MAX - 0.5) return;
      // 乐观进入本地 FEVER；服务端确认后由 snapshot/event 校正
      S.own.feverEndSongMs = songMs + FEVER_MS;
      S.own.feverCount += 1;
      S.own.gauge = 0;
      S.feverOptimisticAt = performance.now();
      S.feverVisual = Math.max(S.feverVisual, 0.7);
      S.flash = Math.max(S.flash, 0.5);
      S.shake = Math.max(S.shake, 5);
      safeSfx(S.A, 'powerup', { gain: 0.42 });
      try {
        if (S.ctx.net && typeof S.ctx.net.sendInput === 'function') S.ctx.net.sendInput({ type: 'fever' });
      } catch {
        /* ignore */
      }
      pulseEl(meFeverEl);
      updateHud(true);
    }

    function startFeverLayer() {
      if (S.feverLayer || S.disposed) return;
      const A = S.A;
      let actx = null;
      try {
        actx = A && A.ctx;
      } catch {
        actx = null;
      }
      if (!actx || actx.state !== 'running') return;
      try {
        const dest = A && A.masterIn && typeof A.masterIn.connect === 'function' ? A.masterIn : actx.destination;
        const out = actx.createGain();
        out.gain.value = 0.0001;
        out.connect(dest);
        const t0 = actx.currentTime + 0.04;
        if (!S.noiseBuf) {
          const len = Math.floor(actx.sampleRate * 0.12);
          const buf = actx.createBuffer(1, len, actx.sampleRate);
          const data = buf.getChannelData(0);
          for (let i = 0; i < len; i += 1) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
          S.noiseBuf = buf;
        }
        const bpm = Number(S.chart && S.chart.bpm) || 152;
        const step = 60 / bpm / 2; // 8 分音符
        const scale = [74, 77, 81, 84, 86, 84, 81, 77];
        const nodes = [];
        const nSteps = Math.floor(FEVER_MS / 1000 / step);
        for (let i = 0; i < nSteps; i += 1) {
          const t = t0 + i * step;
          const osc = actx.createOscillator();
          osc.type = i % 2 === 0 ? 'triangle' : 'sawtooth';
          osc.frequency.value = 440 * Math.pow(2, (scale[i % scale.length] - 69) / 12);
          const g = actx.createGain();
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.07, t + 0.012);
          g.gain.exponentialRampToValueAtTime(0.0001, t + step * 0.86);
          let tail = g;
          if (typeof actx.createStereoPanner === 'function') {
            const p = actx.createStereoPanner();
            p.pan.value = i % 2 === 0 ? -0.35 : 0.35;
            g.connect(p);
            tail = p;
          }
          tail.connect(out);
          osc.connect(g);
          osc.start(t);
          osc.stop(t + step);
          nodes.push(osc);
          const src = actx.createBufferSource();
          src.buffer = S.noiseBuf;
          const hp = actx.createBiquadFilter();
          hp.type = 'highpass';
          hp.frequency.value = 7200;
          const hg = actx.createGain();
          hg.gain.setValueAtTime(0.03, t);
          hg.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
          src.connect(hp);
          hp.connect(hg);
          hg.connect(out);
          src.start(t);
          src.stop(t + 0.07);
          nodes.push(src);
        }
        const stopAt = t0 + nSteps * step;
        out.gain.setValueAtTime(0.0001, Math.max(actx.currentTime, t0 - 0.03));
        out.gain.exponentialRampToValueAtTime(0.9, t0 + 0.07);
        out.gain.setValueAtTime(0.9, Math.max(t0 + 0.1, stopAt - 0.4));
        out.gain.exponentialRampToValueAtTime(0.0001, stopAt);
        S.feverLayer = { out, nodes, stopAt, startedAt: performance.now() };
      } catch (err) {
        S.feverLayer = null;
      }
    }

    function stopFeverLayer() {
      const layer = S.feverLayer;
      S.feverLayer = null;
      if (!layer) return;
      try {
        let actx = null;
        try {
          actx = S.A && S.A.ctx;
        } catch {
          actx = null;
        }
        if (actx) {
          const now = actx.currentTime;
          layer.out.gain.cancelScheduledValues(now);
          layer.out.gain.setValueAtTime(Math.max(0.0001, Number(layer.out.gain.value) || 0.0001), now);
          layer.out.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
          for (const n of layer.nodes) {
            try {
              n.stop(now + 0.25);
            } catch {
              /* ignore */
            }
          }
        }
      } catch {
        /* ignore */
      }
      const tid = setTimeout(() => {
        try {
          for (const n of layer.nodes) {
            try {
              n.disconnect();
            } catch {
              /* ignore */
            }
          }
          layer.out.disconnect();
        } catch {
          /* ignore */
        }
      }, 700);
      S.timers.push(tid);
    }

    function syncFeverLayer(songMs) {
      const want = S.phase === 'playing' && isOwnFeverAt(songMs) && !S.silentMode;
      if (want && !S.feverLayer) startFeverLayer();
      else if (!want && S.feverLayer) stopFeverLayer();
    }

    // ------------------------------------------------------------------ 粒子 / 反馈
    function pulseEl(el) {
      if (!el || reduced || typeof el.animate !== 'function') return;
      try {
        el.animate([{ transform: 'scale(1.16)' }, { transform: 'scale(1)' }], { duration: 170, easing: 'ease-out' });
      } catch {
        /* ignore */
      }
    }

    function spawnHitFx(lane, j, pts) {
      const L = S.L;
      if (!L) return;
      const t = performance.now();
      const cx = L.fieldX + (lane + 0.5) * L.laneW;
      const cy = L.judgeY;
      S.laneHitAt[lane] = t;
      const jc = JUDGE_RGB[j];
      const k = reduced ? 0.35 : 1;
      S.popups.push({
        x: cx, y: cy - 48, text: j, color: jc,
        size: j === 'PERFECT' ? 34 : j === 'GREAT' ? 30 : 26,
        at: t, ttl: 0.6, kind: 'judge',
      });
      if (S.popups.length > 18) S.popups.shift();
      S.floats.push({
        x: cx + rand(-10, 10), y: cy - 16, text: `+${fmtInt(pts)}`,
        color: j === 'PERFECT' ? GOLD : CREAM, at: t, ttl: 0.8,
      });
      if (S.floats.length > 14) S.floats.shift();

      S.parts.push({ kind: 'ring', x: cx, y: cy, at: t, ttl: 0.42, color: S.myRgb, r0: L.noteW * 0.5, r1: L.noteW * 2.0 });
      const nSparks = Math.round((j === 'PERFECT' ? 16 : j === 'GREAT' ? 10 : 5) * k);
      const palette = j === 'PERFECT' ? [S.myRgb, S.myRgb, GOLD, CREAM] : j === 'GREAT' ? [S.myRgb, CREAM, jc] : [S.myRgb, jc];
      for (let i = 0; i < nSparks; i += 1) {
        const a = rand(-Math.PI * 0.92, -Math.PI * 0.08);
        const sp = rand(120, 430);
        S.parts.push({
          kind: 'spark', x: cx + rand(-L.noteW * 0.35, L.noteW * 0.35), y: cy + rand(-4, 4),
          vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.9 - 40, grav: 760,
          size: rand(1.4, 3.4), color: palette[i % palette.length], at: t, ttl: rand(0.42, 0.8),
        });
      }
      const nHearts = j === 'PERFECT' ? 2 : j === 'GREAT' ? 1 : 0;
      for (let i = 0; i < nHearts; i += 1) {
        S.parts.push({
          kind: 'heart', x: cx + rand(-L.laneW * 0.3, L.laneW * 0.3), y: cy - 12,
          vx: rand(-42, 42), vy: rand(-105, -58), grav: 26,
          size: rand(5, 9.5), color: i === 0 ? S.myRgb : GOLD,
          rot: rand(-0.35, 0.35), vr: rand(-1.2, 1.2), at: t, ttl: rand(0.85, 1.25),
        });
      }
      if (S.parts.length > 260) S.parts.splice(0, S.parts.length - 260);
      S.comboPop = 1;
      S.shake = Math.max(S.shake, j === 'PERFECT' ? 2.4 : j === 'GREAT' ? 1.5 : 0.6);
      S.flash = Math.max(S.flash, j === 'PERFECT' ? 0.15 : j === 'GREAT' ? 0.08 : 0.03);
      sfxHit(j, lane);
    }

    function missFx(lane) {
      const L = S.L;
      if (!L) return;
      const t = performance.now();
      S.laneMissAt[lane] = t;
      const cx = L.fieldX + (lane + 0.5) * L.laneW;
      S.popups.push({ x: cx, y: L.judgeY - 30, text: 'MISS', color: JUDGE_RGB.MISS, size: 20, at: t, ttl: 0.48, kind: 'miss' });
      if (S.popups.length > 18) S.popups.shift();
      if (t - S.lastMissSfx > 70) {
        S.lastMissSfx = t;
        safeSfx(S.A, 'miss', { gain: 0.26, pan: panFor(lane) });
      }
      if (!reduced) {
        for (let i = 0; i < 2; i += 1) {
          S.parts.push({
            kind: 'spark', x: cx + rand(-L.noteW * 0.3, L.noteW * 0.3), y: L.judgeY,
            vx: rand(-70, 70), vy: rand(-80, -20), grav: 420,
            size: rand(1.2, 2.2), color: RED, at: t, ttl: rand(0.3, 0.5),
          });
        }
      }
    }

    function milestoneFx(n) {
      const t = performance.now();
      S.milestone = { n, at: t };
      S.flash = Math.max(S.flash, 0.55);
      S.shake = Math.max(S.shake, 7);
      const L = S.L;
      if (L) {
        const k = reduced ? 0.4 : 1;
        for (let i = 0; i < Math.round(18 * k); i += 1) {
          S.parts.push({
            kind: i % 2 ? 'heart' : 'spark',
            x: L.W / 2 + rand(-L.fieldW * 0.42, L.fieldW * 0.42),
            y: L.judgeY - rand(40, L.travelSpan * 0.7),
            vx: rand(-70, 70), vy: rand(-160, -40), grav: i % 2 ? 40 : 220,
            size: i % 2 ? rand(6, 12) : rand(2, 4), color: i % 2 ? S.myRgb : GOLD,
            rot: rand(-0.4, 0.4), vr: rand(-1.5, 1.5), at: t, ttl: rand(0.8, 1.4),
          });
        }
      }
      const idx = MILESTONES.indexOf(n);
      safeSfx(S.A, 'combo', { gain: 0.5, rate: 1 + Math.max(0, idx) * 0.045 });
    }

    function spawnHoldCompleteFx(lane, pts) {
      const L = S.L;
      if (!L) return;
      const t = performance.now();
      const cx = L.fieldX + (lane + 0.5) * L.laneW;
      S.popups.push({ x: cx, y: L.judgeY - 54, text: 'HOLD OK', color: [255, 226, 138], size: 22, at: t, ttl: 0.62, kind: 'judge' });
      if (S.popups.length > 18) S.popups.shift();
      S.floats.push({ x: cx + rand(-8, 8), y: L.judgeY - 18, text: `+${fmtInt(pts)}`, color: GOLD, at: t, ttl: 0.9 });
      if (S.floats.length > 14) S.floats.shift();
      S.parts.push({ kind: 'ring', x: cx, y: L.judgeY, at: t, ttl: 0.5, color: GOLD, r0: L.noteW * 0.6, r1: L.noteW * 2.4 });
      const k = reduced ? 0.4 : 1;
      for (let i = 0; i < Math.round(8 * k); i += 1) {
        const a = rand(-Math.PI * 0.9, -Math.PI * 0.1);
        const sp = rand(140, 380);
        S.parts.push({
          kind: i % 3 === 0 ? 'heart' : 'spark',
          x: cx + rand(-8, 8), y: L.judgeY,
          vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30,
          grav: i % 3 === 0 ? 40 : 520,
          size: i % 3 === 0 ? rand(5, 9) : rand(1.5, 3),
          color: i % 2 ? GOLD : CREAM,
          rot: rand(-0.4, 0.4), vr: rand(-1, 1), at: t, ttl: rand(0.6, 1.1),
        });
      }
      if (S.parts.length > 280) S.parts.splice(0, S.parts.length - 280);
      S.comboPop = Math.max(S.comboPop, 0.6);
    }

    function spawnHoldBreakFx(lane) {
      const L = S.L;
      if (!L) return;
      const t = performance.now();
      const cx = L.fieldX + (lane + 0.5) * L.laneW;
      S.laneMissAt[lane] = t;
      S.popups.push({ x: cx, y: L.judgeY - 40, text: 'BREAK', color: JUDGE_RGB.MISS, size: 24, at: t, ttl: 0.6, kind: 'miss' });
      if (S.popups.length > 18) S.popups.shift();
      S.shake = Math.max(S.shake, 3);
      if (!reduced) {
        for (let i = 0; i < 6; i += 1) {
          S.parts.push({
            kind: 'spark', x: cx + rand(-L.noteW * 0.3, L.noteW * 0.3), y: L.judgeY - rand(0, 30),
            vx: rand(-140, 140), vy: rand(-140, 20), grav: 500,
            size: rand(1.4, 2.8), color: RED, at: t, ttl: rand(0.35, 0.6),
          });
        }
      }
    }

    // ------------------------------------------------------------------ 节拍/能量
    function beatPhase(songTime) {
      const bpm = Number(S.chart && S.chart.bpm) || 126;
      const p = (songTime * bpm) / 60;
      return p - Math.floor(p);
    }
    function beatPulse(songTime) {
      const ph = beatPhase(songTime);
      // lub-dub：主拍 + 1/3 拍处的副脉冲（像心跳）
      return Math.exp(-ph * 4.6) + 0.34 * Math.exp(-Math.pow((ph - 0.3) / 0.1, 2));
    }
    function energyAt(songTime) {
      const env = S.env;
      if (env && env.rms && env.rms.length) {
        const i = clamp(Math.floor(songTime * env.rate), 0, env.rms.length - 1);
        return clamp(0.22 + 0.78 * env.rms[i], 0, 1);
      }
      const sec = sectionAt(songTime);
      return sec ? Math.max(0.22, sec.energy * 0.88) : 0.32;
    }
    function readSpectrum(fallbackEnergy, fallbackTime) {
      const bars = S.barVals;
      let got = false;
      if (S.song && S.song.analyser && S.spec && S.song.ctx && S.song.ctx.state === 'running') {
        try {
          S.song.analyser.getByteFrequencyData(S.spec);
          const n = Math.min(bars.length, S.spec.length);
          for (let i = 0; i < n; i += 1) {
            const idx = Math.min(S.spec.length - 1, 2 + Math.floor(Math.pow(i / (n - 1), 1.55) * 78));
            const v = S.spec[idx] / 255;
            if (v > 0.01) got = true;
            bars[i] = Math.max(bars[i] * 0.84, v);
          }
          if (!got) for (let i = 0; i < bars.length; i += 1) bars[i] *= 0.86;
        } catch {
          got = false;
        }
      }
      if (!got) {
        // 静音/无音频时：用段落能量 + 节拍做稳定、不抖动的“呼吸频谱”
        const e = fallbackEnergy != null ? fallbackEnergy : energyAt(fallbackTime || 0);
        const tt = performance.now() / 1000;
        for (let i = 0; i < bars.length; i += 1) {
          const target = e * (0.22 + 0.58 * Math.abs(Math.sin(i * 0.71 + tt * 1.9))) * (0.55 + 0.45 * Math.abs(Math.sin(i * 0.23 + tt * 0.7)));
          bars[i] = Math.max(bars[i] * 0.86, target);
        }
      }
      return bars;
    }

    // ------------------------------------------------------------------ 粒子更新
    function updateFx(dt, nowPerf) {
      // 粒子的年龄用真实时间（避免 tab 切回时突然全部过期）
      const parts = S.parts;
      let w = 0;
      for (let i = 0; i < parts.length; i += 1) {
        const p = parts[i];
        const age = (nowPerf - p.at) / 1000;
        if (age >= p.ttl) continue;
        if (p.kind === 'spark' || p.kind === 'heart') {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.vy += p.grav * dt;
          if (p.vr) p.rot = (p.rot || 0) + p.vr * dt;
        }
        parts[w] = p;
        w += 1;
      }
      parts.length = w;
      for (const arr of [S.popups, S.floats]) {
        let j = 0;
        for (let i = 0; i < arr.length; i += 1) {
          if ((nowPerf - arr[i].at) / 1000 < arr[i].ttl) arr[j++] = arr[i];
        }
        arr.length = j;
      }
      S.comboPop = Math.max(0, S.comboPop - dt * 3.2);
      S.flash = Math.max(0, S.flash - dt * 2.6);
      S.shake = Math.max(0, S.shake - dt * 22);
      if (S.milestone && nowPerf - S.milestone.at > 1300) S.milestone = null;
      if (S.banner && nowPerf - S.banner.at > 1900) S.banner = null;
      if (S.oppLast && nowPerf - S.oppLast.at > 1000) S.oppLast = null;
      // FEVER 视觉强度平滑
      const songMsNow = songTimeNow() * 1000;
      const feverNow =
        S.phase === 'playing' && (isOwnFeverAt(songMsNow) || !!(S.oppSnap && S.oppSnap.fever));
      S.feverVisual += ((feverNow ? 1 : 0) - S.feverVisual) * Math.min(1, dt * 5);
      // 清理已结算 Hold 的短暂残留（完成金闪 / 断按红闪）
      for (let lane = 0; lane < 4; lane += 1) {
        const h = S.holds[lane];
        if (!h) continue;
        if (h.broken && nowPerf - h.brokenAt > 340) S.holds[lane] = null;
        else if (h.done && nowPerf - h.doneAt > 240) S.holds[lane] = null;
      }
      if (S.phase === 'over') {
        // 结算高光：持续飘心/火花
        if (!reduced && Math.random() < dt * 30) {
          const L = S.L;
          const cols = [S.myRgb, S.oppRgb, GOLD, VIOLET];
          S.overParts.push({
            kind: Math.random() < 0.5 ? 'heart' : 'spark',
            x: L.W / 2 + rand(-L.W * 0.4, L.W * 0.4),
            y: L.H * 0.62 + rand(0, 40),
            vx: rand(-40, 40), vy: rand(-200, -80), grav: 18,
            size: rand(4, 10), color: cols[Math.floor(Math.random() * cols.length)],
            rot: rand(-0.5, 0.5), vr: rand(-1.5, 1.5), at: nowPerf, ttl: rand(1.1, 2.2),
          });
          if (S.overParts.length > 120) S.overParts.shift();
        }
      }
      if (S.overParts && S.overParts.length) {
        let k = 0;
        for (let i = 0; i < S.overParts.length; i += 1) {
          const p = S.overParts[i];
          const age = (nowPerf - p.at) / 1000;
          if (age >= p.ttl) continue;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.vy += p.grav * dt;
          if (p.vr) p.rot += p.vr * dt;
          S.overParts[k++] = p;
        }
        S.overParts.length = k;
      }
    }

    // ------------------------------------------------------------------ 绘制：背景
    const ECG_TABLE = (() => {
      const n = 96;
      const a = new Float32Array(n);
      const g = (u, c, w) => {
        let d = u - c;
        if (d > 0.5) d -= 1;
        if (d < -0.5) d += 1;
        return Math.exp(-(d * d) / (w * w));
      };
      for (let i = 0; i < n; i += 1) {
        const u = i / n;
        let v = 0.022 * Math.sin(u * TAU * 5);
        v += 0.14 * g(u, 0.16, 0.028); // P
        v -= 0.22 * g(u, 0.255, 0.012); // Q
        v += 1.0 * g(u, 0.295, 0.014); // R
        v -= 0.36 * g(u, 0.335, 0.014); // S
        v += 0.24 * g(u, 0.52, 0.045); // T
        a[i] = v;
      }
      return a;
    })();

    function drawBg(c, nowPerf, songTime, energy, beat) {
      const L = S.L;
      if (!L || !S.bgGrad) return;
      const { W, H } = L;
      const G = S.bgGrad;
      c.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      c.fillStyle = G.sky;
      c.fillRect(0, 0, W, H);

      const over = S.phase === 'over';
      const pulse = Math.min(1.25, beat) * energy;

      // 大色块呼吸
      c.globalAlpha = clamp(0.34 + 0.34 * pulse + (over ? 0.2 : 0), 0, 1);
      c.fillStyle = G.gp;
      c.fillRect(0, 0, W, H);
      c.globalAlpha = clamp(0.28 + 0.3 * pulse + (over ? 0.16 : 0), 0, 1);
      c.fillStyle = G.go;
      c.fillRect(0, 0, W, H);
      c.globalAlpha = clamp(0.36 + 0.28 * pulse, 0, 1);
      c.fillStyle = G.gv;
      c.fillRect(0, 0, W, H);
      c.globalAlpha = 1;

      // 透视地板网格
      c.save();
      c.globalCompositeOperation = 'lighter';
      const horizon = H * 0.66;
      c.strokeStyle = rgba(VIOLET, 0.14);
      c.lineWidth = 1;
      c.beginPath();
      for (let i = -9; i <= 9; i += 1) {
        c.moveTo(W / 2 + i * (W / 16), horizon);
        c.lineTo(W / 2 + i * (W / 3.2), H + 20);
      }
      const scroll = (nowPerf / 1000) * 0.22;
      for (let i = 0; i < 7; i += 1) {
        const u = ((i + scroll) % 7) / 7;
        const y = horizon + Math.pow(u, 2.3) * (H - horizon);
        c.moveTo(0, y);
        c.lineTo(W, y);
      }
      c.stroke();
      c.restore();

      // 副歌/结算光辉
      const sec = S.section;
      const goldMode = over || (sec && sec.name === 'finalChorus') || (S.chart && songTime >= (Number(S.chart.finalChorusStart) || Infinity) - 0.02);
      if (energy > 0.72 || over) {
        const cx = W / 2;
        const cy = H * 0.52;
        c.save();
        c.globalCompositeOperation = 'lighter';
        const rays = 16;
        const rot = (nowPerf / 1000) * (over ? 0.22 : 0.1);
        const rad = Math.max(W, H) * 0.85;
        const col = goldMode ? GOLD : S.myRgb;
        for (let i = 0; i < rays; i += 1) {
          const a = rot + (i * TAU) / rays;
          const wdt = i % 2 === 0 ? 0.085 : 0.045;
          c.fillStyle = rgba(col, (i % 2 === 0 ? 0.055 : 0.03) * clamp(energy * 0.8 + pulse * 0.5, 0.25, 1.2));
          c.beginPath();
          c.moveTo(cx, cy);
          c.lineTo(cx + Math.cos(a - wdt) * rad, cy + Math.sin(a - wdt) * rad);
          c.lineTo(cx + Math.cos(a + wdt) * rad, cy + Math.sin(a + wdt) * rad);
          c.closePath();
          c.fill();
        }
        c.restore();
      }

      // 心电图
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.lineJoin = 'round';
      c.lineCap = 'round';
      const cycles = L.narrow ? 3 : 5;
      const amp = (L.narrow ? 16 : 22) + (L.narrow ? 22 : 32) * energy * clamp(0.6 + 0.5 * beat, 0, 1.35);
      const seg = L.narrow ? 3 : 4;
      const step = Math.max(2, Math.floor(seg));
      const ecgY = L.ecgY;
      for (let pass = 0; pass < 2; pass += 1) {
        c.beginPath();
        for (let x = 0; x <= W; x += step) {
          const u0 = ((x / W) * cycles + (over ? nowPerf / 1000 : songTime) / 0.47619 + 0.295) % 1;
          const idx = ((u0 + 1) % 1) * ECG_TABLE.length;
          const i0 = Math.floor(idx) % ECG_TABLE.length;
          const i1 = (i0 + 1) % ECG_TABLE.length;
          const f = idx - Math.floor(idx);
          const v = ECG_TABLE[i0] * (1 - f) + ECG_TABLE[i1] * f;
          const y = ecgY - v * amp;
          if (x === 0) c.moveTo(x, y);
          else c.lineTo(x, y);
        }
        if (pass === 0) {
          c.strokeStyle = rgba(S.myRgb, 0.18);
          c.lineWidth = 7;
        } else {
          c.strokeStyle = G.ecg;
          c.lineWidth = 1.8;
          c.globalAlpha = 0.72;
        }
        c.stroke();
      }
      c.restore();

      // 大心脏（霓虹）
      const hs = L.heartS * (1 + 0.055 * beat * energy + (over ? 0.06 + 0.03 * Math.sin(nowPerf / 180) : 0));
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.globalAlpha = clamp(0.45 + 0.35 * energy, 0, 1);
      c.fillStyle = G.heartGlow;
      c.fillRect(0, 0, W, H);
      c.globalAlpha = 1;
      heartPath(c, L.heartX, L.heartY, hs);
      c.fillStyle = rgba([255, 92, 168], 0.16 + 0.12 * pulse);
      c.fill();
      c.strokeStyle = rgba(S.myRgb, 0.42 + 0.32 * pulse);
      c.lineWidth = Math.max(2, hs * 0.035);
      c.stroke();
      c.strokeStyle = rgba(CREAM, 0.28 + 0.25 * pulse);
      c.lineWidth = Math.max(1, hs * 0.012);
      c.stroke();
      // 内层小爱心
      heartPath(c, L.heartX, L.heartY, hs * 0.52);
      c.strokeStyle = rgba(oppRgb, 0.32 + 0.25 * pulse);
      c.lineWidth = Math.max(1, hs * 0.018);
      c.stroke();
      c.restore();

      // 频谱条
      const bars = readSpectrum(energy, songTime);
      c.save();
      c.globalCompositeOperation = 'lighter';
      if (L.narrow) {
        const n = bars.length;
        const bw = W / n;
        const baseY = H - 4;
        const maxH = H * 0.16;
        for (let i = 0; i < n; i += 1) {
          const h = Math.max(2, bars[i] * maxH);
          c.fillStyle = rgba(i < n / 2 ? S.myRgb : oppRgb, 0.15);
          c.fillRect(i * bw + 1, baseY - h, bw - 2, h);
        }
      } else {
        const n = 14;
        const maxH = Math.min(H * 0.2, 150);
        const baseY = H - 16;
        const sideW = Math.max(40, L.fieldX - 44);
        const bw = Math.max(6, Math.min(18, (sideW / n) * 0.58));
        const gap = sideW / n;
        for (let i = 0; i < n; i += 1) {
          const v = bars[i % bars.length] || 0;
          const v2 = bars[(i + 14) % bars.length] || 0;
          const h = Math.max(3, v * maxH);
          const h2 = Math.max(3, v2 * maxH);
          const xL = 22 + i * gap;
          const xR = W - 22 - i * gap - bw;
          c.fillStyle = rgba(S.myRgb, 0.26 + 0.18 * v);
          roundRect(c, xL, baseY - h, bw, h, bw * 0.35);
          c.fill();
          c.fillStyle = rgba(oppRgb, 0.26 + 0.18 * v2);
          roundRect(c, xR, baseY - h2, bw, h2, bw * 0.35);
          c.fill();
        }
      }
      c.restore();

      // FEVER：金色场域 + 加速光带
      if (S.feverVisual > 0.02) {
        const fv = S.feverVisual;
        c.save();
        c.globalCompositeOperation = 'lighter';
        c.globalAlpha = clamp(0.28 * fv * (0.75 + 0.25 * Math.sin(nowPerf / 140)), 0, 1);
        c.fillStyle = G.gv;
        c.fillRect(0, 0, W, H);
        c.globalAlpha = clamp(0.11 * fv, 0, 1);
        c.fillStyle = rgba(GOLD, 1);
        c.fillRect(0, 0, W, H);
        c.globalAlpha = clamp(0.16 * fv, 0, 1);
        c.strokeStyle = rgba(GOLD, 1);
        c.lineWidth = 2;
        for (let i = 0; i < 11; i += 1) {
          const yy = ((i * 131 + nowPerf * 0.32 * (0.6 + fv)) % (H + 240)) - 120;
          c.beginPath();
          c.moveTo(0, yy);
          c.lineTo(W, yy - 70);
          c.stroke();
        }
        c.restore();
      }

      // 漂浮爱心/光点
      c.save();
      c.globalCompositeOperation = 'lighter';
      const tt = nowPerf / 1000;
      for (const p of S.amb) {
        const yy = (((p.y - tt * p.vy * (reduced ? 0.35 : 1)) % 1) + 1) % 1;
        const x = p.x * W + Math.sin(tt * 0.5 + p.ph) * p.sway * W;
        const y = yy * H;
        const a = (0.18 + 0.22 * energy) * (0.5 + 0.5 * Math.sin(tt * 0.9 + p.ph));
        c.globalAlpha = clamp(a, 0, 1);
        c.fillStyle = rgba(p.col, 1);
        if (p.kind === 'heart') {
          heartPath(c, x, y, p.s * (L.narrow ? 0.7 : 1));
          c.fill();
        } else {
          c.beginPath();
          c.arc(x, y, p.s * 0.42, 0, TAU);
          c.fill();
        }
      }
      c.restore();

      // 静音模式提示
      if (S.silentMode && S.phase !== 'over') {
        c.save();
        c.font = `800 12px ${FONT_ZH}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = 'rgba(255,244,230,0.5)';
        c.fillText('静音模式 · 按服务器时钟同步', W / 2, H - 10);
        c.restore();
      }
    }

    // ------------------------------------------------------------------ 绘制：轨道 / 音符 / 特效
    function drawCountdown(c, songTime, nowPerf) {
      const L = S.L;
      const ch = S.chart;
      if (!ch) return;
      if (S.phase === 'ready') return; // READY 阶段由 DOM 倒计时负责
      const cues = Array.isArray(ch.countIn) ? ch.countIn : [];
      const cx = L.W / 2;
      const cy = L.judgeY - L.travelSpan * 0.5;
      // 晚开歌 / 静音切换的 GO 提示
      if (S.lateGoAt && nowPerf - S.lateGoAt < 750 && songTime > 0.3) {
        const dt = (nowPerf - S.lateGoAt) / 1000;
        const k = dt / 0.75;
        c.save();
        c.globalAlpha = (1 - k) * 0.9;
        c.font = `900 ${Math.round((L.narrow ? 64 : 92) * (1.15 - 0.2 * k))}px ${FONT_EN}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = rgba(GOLD, 0.95);
        c.fillText('GO!', cx, cy);
        c.restore();
      }
      if (songTime < -0.05) {
        c.save();
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = `900 ${L.narrow ? 34 : 46}px ${FONT_EN}`;
        c.fillStyle = rgba(CREAM, 0.82);
        c.fillText('READY', cx, cy - 10);
        c.font = `700 ${L.narrow ? 12 : 14}px ${FONT_ZH}`;
        c.fillStyle = rgba(CREAM, 0.5);
        c.fillText('心 跳 即 将 同 步', cx, cy + 28);
        c.restore();
        return;
      }
      let activeCue = null;
      for (const cue of cues) {
        const dt = songTime - Number(cue.t);
        if (dt >= 0 && dt < 0.4) {
          activeCue = { label: String(cue.label || ''), dt };
          break;
        }
      }
      if (activeCue) {
        const k = activeCue.dt / 0.4;
        const isGo = activeCue.label === 'GO!';
        const scale = 1.2 - 0.2 * easeOut(k * 1.5);
        c.save();
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.globalAlpha = 1 - Math.pow(k, 3) * 0.8;
        c.font = `900 ${Math.round((activeCue.label.length > 1 ? (L.narrow ? 58 : 82) : L.narrow ? 72 : 104) * scale)}px ${FONT_EN}`;
        c.fillStyle = isGo ? rgba(GOLD, 0.98) : rgba(CREAM, 0.9);
        c.fillText(activeCue.label, cx, cy);
        c.restore();
      } else if (cues.length && songTime >= 0 && songTime < Number(cues[0].t) - 0.15) {
        c.save();
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = `800 ${L.narrow ? 13 : 15}px ${FONT_ZH}`;
        c.fillStyle = rgba(CREAM, 0.42 + 0.2 * Math.sin(nowPerf / 240));
        c.fillText('♪ 前奏 · LISTEN', cx, cy);
        c.restore();
      }
    }

    function drawBanner(c, nowPerf) {
      const L = S.L;
      const b = S.banner;
      if (!b) return;
      const age = (nowPerf - b.at) / 1000;
      const ttl = 1.9;
      if (age < 0 || age > ttl) return;
      const kin = clamp(age / 0.22, 0, 1);
      const kout = clamp((ttl - age) / 0.4, 0, 1);
      const alpha = easeOut(kin) * easeOut(kout);
      const isFinal = b.name === 'finalChorus';
      const col = isFinal ? GOLD : CREAM;
      const cx = L.W / 2;
      const cy = L.panelTop + L.travelSpan * 0.3;
      const scale = 0.92 + 0.08 * easeOut(kin);
      c.save();
      c.globalAlpha = alpha * 0.92;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.translate(cx, cy);
      c.scale(scale, scale);
      c.font = `900 ${L.narrow ? 34 : 54}px ${FONT_EN}`;
      c.fillStyle = rgba(col, 0.92);
      c.fillText(b.en, 0, -8);
      c.font = `800 ${L.narrow ? 13 : 16}px ${FONT_ZH}`;
      c.fillStyle = rgba(isFinal ? GOLD : S.myRgb, 0.95);
      c.fillText(isFinal ? `${b.zh} · 最终副歌 ×${Number(S.chart.finalChorusMult) || 1.5}` : b.zh, 0, L.narrow ? 22 : 30);
      if (isFinal) {
        c.font = `900 ${L.narrow ? 13 : 16}px ${FONT_EN}`;
        c.fillStyle = rgba(CREAM, 0.75);
        c.fillText('HEART RATE MAX', 0, L.narrow ? 42 : 56);
      }
      c.restore();
    }

    function drawMilestone(c, nowPerf) {
      const L = S.L;
      const m = S.milestone;
      if (!m) return;
      const age = (nowPerf - m.at) / 1000;
      if (age < 0 || age > 1.3) return;
      const kin = clamp(age / 0.14, 0, 1);
      const kout = clamp((1.3 - age) / 0.3, 0, 1);
      const alpha = easeOut(kin) * easeOut(kout);
      const scale = 0.7 + 0.3 * (1 - Math.pow(1 - kin, 3)) + (age < 0.18 ? 0.04 * Math.sin(age * 60) : 0);
      const cx = L.W / 2;
      const cy = L.judgeY - L.travelSpan * 0.56;
      const gold = m.n >= 100;
      c.save();
      c.globalAlpha = alpha;
      c.translate(cx, cy);
      c.scale(scale, scale);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = `900 ${L.narrow ? 44 : 70}px ${FONT_EN}`;
      c.fillStyle = gold ? rgba(GOLD, 0.98) : rgba(CREAM, 0.95);
      c.fillText(`${m.n} COMBO`, 0, 0);
      c.font = `800 ${L.narrow ? 12 : 15}px ${FONT_ZH}`;
      c.fillStyle = rgba(gold ? GOLD : S.myRgb, 0.95);
      c.fillText(gold ? '心跳全开 · 别停！' : '心跳加速 · 别停！', 0, L.narrow ? 30 : 42);
      c.strokeStyle = rgba(gold ? GOLD : S.myRgb, 0.7);
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(-(L.narrow ? 110 : 170), L.narrow ? 12 : 16);
      c.lineTo(L.narrow ? 110 : 170, L.narrow ? 12 : 16);
      c.stroke();
      c.restore();
    }

    function drawNote(c, x, y, w, h, alpha) {
      const myRgb = S.myRgb;
      const light = mixRgb(myRgb, CREAM, 0.42);
      c.save();
      c.globalAlpha = alpha;
      // 尾迹
      const tailH = h * 2.2;
      const tg = c.createLinearGradient(0, y - h / 2 - tailH, 0, y - h / 2);
      tg.addColorStop(0, rgba(myRgb, 0));
      tg.addColorStop(1, rgba(myRgb, 0.3));
      c.fillStyle = tg;
      roundRect(c, x - w * 0.3, y - h / 2 - tailH, w * 0.6, tailH, w * 0.3);
      c.fill();
      // 外发光
      c.globalCompositeOperation = 'lighter';
      c.fillStyle = rgba(myRgb, 0.22);
      roundRect(c, x - w / 2 - 5, y - h / 2 - 5, w + 10, h + 10, (h + 10) / 2);
      c.fill();
      c.globalCompositeOperation = 'source-over';
      // 主体
      const body = c.createLinearGradient(0, y - h / 2, 0, y + h / 2);
      body.addColorStop(0, rgba(light, 0.98));
      body.addColorStop(0.55, rgba(myRgb, 0.96));
      body.addColorStop(1, rgba(mixRgb(myRgb, [90, 20, 60], 0.35), 0.95));
      c.fillStyle = body;
      roundRect(c, x - w / 2, y - h / 2, w, h, h / 2);
      c.fill();
      // 顶部高光
      c.fillStyle = 'rgba(255,255,255,0.45)';
      roundRect(c, x - w * 0.36, y - h * 0.36, w * 0.72, Math.max(1.5, h * 0.16), h * 0.08);
      c.fill();
      // 中心小菱形
      c.fillStyle = 'rgba(255,255,255,0.85)';
      c.beginPath();
      c.moveTo(x, y - h * 0.2);
      c.lineTo(x + h * 0.16, y);
      c.lineTo(x, y + h * 0.2);
      c.lineTo(x - h * 0.16, y);
      c.closePath();
      c.fill();
      c.restore();
    }

    /** 长按音符的长条：yTop 为远端（尾端），yBottom 为近端（头/判定线）。 */
    function drawHoldBar(c, x, yTop, yBottom, width, alpha, active, broken, nowPerf) {
      const h = Math.max(4, yBottom - yTop);
      const myRgb = S.myRgb;
      const baseCol = mixRgb(myRgb, GOLD, 0.28 * (S.feverVisual || 0));
      const col = broken ? RED : baseCol;
      c.save();
      c.globalAlpha = clamp(alpha, 0, 1);
      // 外发光
      c.globalCompositeOperation = 'lighter';
      c.fillStyle = rgba(col, active ? 0.28 : 0.14);
      roundRect(c, x - width / 2 - 5, yTop - 4, width + 10, h + 8, (width + 10) / 2);
      c.fill();
      c.globalCompositeOperation = 'source-over';
      // 主体
      const body = c.createLinearGradient(0, yTop, 0, yBottom);
      body.addColorStop(0, rgba(mixRgb(col, CREAM, 0.22), 0.58));
      body.addColorStop(0.5, rgba(col, active ? 0.74 : 0.52));
      body.addColorStop(1, rgba(mixRgb(col, [90, 20, 60], 0.25), active ? 0.92 : 0.74));
      c.fillStyle = body;
      roundRect(c, x - width / 2, yTop, width, h, width / 2);
      c.fill();
      // 流动高光
      if (!broken) {
        const flow = ((nowPerf / 520) % 1 + 1) % 1;
        const gy = yTop + flow * h;
        const gl = c.createLinearGradient(0, gy - 22, 0, gy + 22);
        gl.addColorStop(0, rgba(CREAM, 0));
        gl.addColorStop(0.5, rgba(CREAM, active ? 0.52 : 0.26));
        gl.addColorStop(1, rgba(CREAM, 0));
        c.fillStyle = gl;
        roundRect(c, x - width * 0.28, Math.max(yTop, gy - 22), width * 0.56, Math.min(44, h), 10);
        c.fill();
      }
      // 边框
      c.strokeStyle = rgba(mixRgb(col, CREAM, 0.35), active ? 0.9 : 0.55);
      c.lineWidth = active ? 2 : 1.3;
      roundRect(c, x - width / 2, yTop, width, h, width / 2);
      c.stroke();
      // 尾端小圆帽
      c.fillStyle = rgba(mixRgb(col, CREAM, 0.4), broken ? 0.6 : 0.9);
      c.beginPath();
      c.ellipse(x, yTop + 3, width * 0.42, Math.max(2, Math.min(4, h * 0.2)), 0, 0, TAU);
      c.fill();
      c.restore();
    }

    function drawParticles(c, nowPerf) {
      const L = S.L;
      const parts = S.parts;
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (const p of parts) {
        const age = (nowPerf - p.at) / 1000;
        const k = clamp(1 - age / p.ttl, 0, 1);
        if (p.kind === 'ring') {
          const r = lerp(p.r0, p.r1, 1 - Math.pow(1 - (1 - k), 2));
          c.globalAlpha = k * 0.8;
          c.strokeStyle = rgba(p.color, 1);
          c.lineWidth = 2 + 3 * k;
          c.beginPath();
          c.arc(p.x, p.y, r, 0, TAU);
          c.stroke();
          // 横向拍扁的判定线波纹
          c.beginPath();
          c.ellipse(p.x, p.y, r * 1.25, r * 0.32, 0, 0, TAU);
          c.stroke();
        } else if (p.kind === 'spark') {
          c.globalAlpha = k;
          c.fillStyle = rgba(p.color, 1);
          c.beginPath();
          c.arc(p.x, p.y, p.size * (0.5 + 0.5 * k), 0, TAU);
          c.fill();
          // 拖尾
          c.globalAlpha = k * 0.4;
          c.strokeStyle = rgba(p.color, 1);
          c.lineWidth = Math.max(1, p.size * 0.5);
          c.beginPath();
          c.moveTo(p.x, p.y);
          c.lineTo(p.x - p.vx * 0.028, p.y - p.vy * 0.028);
          c.stroke();
        }
      }
      c.restore();
      // 爱心用普通混合，有实体感
      c.save();
      for (const p of parts) {
        if (p.kind !== 'heart') continue;
        const age = (nowPerf - p.at) / 1000;
        const k = clamp(1 - age / p.ttl, 0, 1);
        c.save();
        c.translate(p.x, p.y);
        c.rotate(p.rot || 0);
        c.globalAlpha = clamp(k * 1.1, 0, 1);
        c.fillStyle = rgba(p.color, 0.95);
        heartPath(c, 0, 0, p.size * (0.6 + 0.4 * k));
        c.fill();
        c.restore();
      }
      c.restore();
    }

    function drawPopups(c, nowPerf) {
      const L = S.L;
      c.save();
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      for (const p of S.popups) {
        const age = (nowPerf - p.at) / 1000;
        const k = clamp(age / p.ttl, 0, 1);
        const alpha = k < 0.12 ? k / 0.12 : clamp((1 - k) / 0.35, 0, 1);
        const rise = (p.kind === 'judge' ? 30 : 18) * easeOut(k);
        const scale = p.kind === 'judge' ? 1.24 - 0.24 * easeOut(k / 0.25) : 1;
        c.save();
        c.translate(p.x, p.y - rise);
        c.scale(scale, scale);
        c.globalAlpha = clamp(alpha, 0, 1);
        const size = L.narrow ? p.size * 0.72 : p.size;
        c.font = `900 ${size}px ${FONT_EN}`;
        c.fillStyle = rgba(p.color, 0.25);
        c.fillText(p.text, 0, 2.5);
        c.fillStyle = rgba(p.color, 0.98);
        c.fillText(p.text, 0, 0);
        c.restore();
      }
      for (const p of S.floats) {
        const age = (nowPerf - p.at) / 1000;
        const k = clamp(age / p.ttl, 0, 1);
        c.globalAlpha = clamp((1 - k) * 1.2, 0, 1) * (k < 0.1 ? k / 0.1 : 1);
        c.font = `800 ${L.narrow ? 12 : 14}px ${FONT_MONO}`;
        c.fillStyle = rgba(p.color, 0.95);
        c.fillText(p.text, p.x, p.y - 34 * easeOut(k));
      }
      c.restore();
    }

    function drawPlay(c, nowPerf, songTime, energy, beat) {
      const L = S.L;
      if (!L) return;
      c.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
      c.clearRect(0, 0, L.W, L.H);
      if (S.phase === 'over') {
        drawOver(c, nowPerf);
        return;
      }
      if (S.phase === 'pick' || !S.chart) return; // 选曲阶段：背景 + 选曲浮层（DOM）
      const G = S.playGrad;
      const myRgb = S.myRgb;
      const { W, H } = L;

      // 受击抖动
      const sh = S.shake > 0.05 && !reduced ? S.shake : 0;
      c.save();
      if (sh) c.translate(rand(-sh, sh), rand(-sh, sh));

      // 面板
      c.fillStyle = G.panel;
      roundRect(c, L.panelX, L.panelY, L.panelW, L.panelH, 22);
      c.fill();
      c.strokeStyle = rgba(myRgb, 0.3 + 0.2 * beat * energy);
      c.lineWidth = 1.4;
      roundRect(c, L.panelX + 0.5, L.panelY + 0.5, L.panelW - 1, L.panelH - 1, 22);
      c.stroke();

      // 轨道
      const nowS = nowPerf / 1000;
      for (let lane = 0; lane < 4; lane += 1) {
        const x = L.fieldX + lane * L.laneW;
        c.fillStyle = G.laneBase[lane];
        c.fillRect(x, L.panelTop, L.laneW, L.judgeY - L.panelTop + 10);
        const down = S.laneDown[lane] > 0;
        const hitAge = (nowPerf - S.laneHitAt[lane]) / 1000;
        const missAge = (nowPerf - S.laneMissAt[lane]) / 1000;
        const glow = Math.max(down ? 0.9 : 0, hitAge >= 0 && hitAge < 0.26 ? Math.pow(1 - hitAge / 0.26, 2) : 0);
        if (glow > 0.01) {
          c.save();
          c.globalAlpha = glow;
          c.fillStyle = G.laneHot[lane];
          c.fillRect(x, L.panelTop, L.laneW, L.judgeY - L.panelTop + 10);
          c.restore();
        }
        if (missAge >= 0 && missAge < 0.3) {
          c.save();
          c.globalAlpha = Math.pow(1 - missAge / 0.3, 1.6);
          c.fillStyle = G.laneMissG[lane];
          c.fillRect(x, L.panelTop, L.laneW, L.judgeY - L.panelTop + 10);
          c.restore();
        }
        // 命中光柱
        if (hitAge >= 0 && hitAge < 0.42) {
          const k = Math.pow(1 - hitAge / 0.42, 2);
          c.save();
          c.globalCompositeOperation = 'lighter';
          c.globalAlpha = k * 0.85;
          c.fillStyle = G.beam;
          const bw = L.laneW * 0.62;
          c.fillRect(x + (L.laneW - bw) / 2, L.judgeY - L.travelSpan * 0.56, bw, L.travelSpan * 0.56);
          c.restore();
        }
      }

      // 轨道分隔线（霓虹灯管）
      for (let i = 0; i <= 4; i += 1) {
        const x = L.fieldX + i * L.laneW;
        const edge = i === 0 || i === 4;
        c.fillStyle = rgba(myRgb, (edge ? 0.24 : 0.13) + 0.12 * beat * energy);
        c.fillRect(x - (edge ? 1.2 : 0.7), L.panelTop, edge ? 2.4 : 1.4, L.judgeY - L.panelTop + 10);
      }
      // 中央“琴弦”
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (let lane = 0; lane < 4; lane += 1) {
        const x = L.fieldX + (lane + 0.5) * L.laneW;
        const g = c.createLinearGradient(0, L.panelTop, 0, L.judgeY);
        g.addColorStop(0, rgba(myRgb, 0));
        g.addColorStop(0.7, rgba(myRgb, 0.05 + 0.05 * beat));
        g.addColorStop(1, rgba(CREAM, 0.16 + 0.12 * beat));
        c.strokeStyle = g;
        c.lineWidth = 1;
        c.beginPath();
        c.moveTo(x, L.panelTop);
        c.lineTo(x, L.judgeY);
        c.stroke();
      }
      c.restore();

      // 连击水印
      const combo = S.own.combo;
      if (combo >= 2) {
        c.save();
        const size = Math.min(L.narrow ? 150 : 230, L.laneW * 2.2);
        c.font = `900 ${size}px ${FONT_EN}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.globalAlpha = clamp(0.06 + 0.06 * S.comboPop + combo * 0.0003, 0, 0.2);
        c.fillStyle = rgba(myRgb, 1);
        c.fillText(String(combo), W / 2, L.judgeY - L.travelSpan * 0.46);
        c.font = `900 ${Math.max(12, size * 0.13)}px ${FONT_EN}`;
        c.fillText('COMBO', W / 2, L.judgeY - L.travelSpan * 0.46 + size * 0.62);
        c.restore();
      }

      // 倒计时 / 段落横幅（在音符下层）
      drawCountdown(c, songTime, nowPerf);
      drawBanner(c, nowPerf);

      // 音符（只画本机未结算的；Hold 画长条 + 头）
      const approach = L.approach;
      const own = S.own;
      for (let i = 0; i < S.notes.length; i += 1) {
        const n = S.notes[i];
        if (own.resolved.has(n.id)) continue;
        const rem = n.t - songTime;
        if (rem > approach + 0.02 || rem < -0.16) continue;
        const x = L.fieldX + (n.lane + 0.5) * L.laneW;
        if (n.hold) {
          const remEnd = rem + n.dur;
          if (remEnd < -0.16) continue;
          const yBottom = L.judgeY - (rem / approach) * L.travelSpan;
          let yTop = L.judgeY - (remEnd / approach) * L.travelSpan;
          let alpha = clamp((approach - remEnd) / 0.26, 0, 1);
          if (rem < 0) alpha *= clamp((rem + 0.16) / 0.1, 0, 1);
          if (alpha <= 0.01) continue;
          yTop = Math.max(yTop, L.travelTop - 6);
          drawHoldBar(c, x, yTop, yBottom, L.noteW * 0.5, alpha, false, false, nowPerf);
          drawNote(c, x, yBottom, L.noteW, L.noteH, alpha);
        } else {
          const y = L.judgeY - (rem / approach) * L.travelSpan;
          let alpha = clamp((approach - rem) / 0.24, 0, 1);
          if (rem < 0) alpha *= clamp((rem + 0.16) / 0.1, 0, 1);
          if (alpha <= 0.01) continue;
          drawNote(c, x, y, L.noteW, L.noteH, alpha);
        }
      }

      // 进行中的 Hold：从判定线一直连到远端尾端（按住时高亮/脉冲；断按红闪；完成金闪）
      for (let lane = 0; lane < 4; lane += 1) {
        const hd = S.holds[lane];
        if (!hd) continue;
        const x = L.fieldX + (lane + 0.5) * L.laneW;
        const remEnd = hd.endT - songTime;
        const tailY = L.judgeY - (remEnd / approach) * L.travelSpan;
        const yTop = Math.max(tailY, L.travelTop - 6);
        const yBottom = L.judgeY;
        if (hd.broken) {
          const age = (nowPerf - hd.brokenAt) / 1000;
          const alpha = clamp(1 - age / 0.34, 0, 1) * 0.85;
          if (alpha > 0.02) drawHoldBar(c, x, Math.min(yTop, yBottom - 24), yBottom, L.noteW * 0.5, alpha, false, true, nowPerf);
          continue;
        }
        if (hd.done) {
          const age = (nowPerf - hd.doneAt) / 1000;
          const alpha = clamp(1 - age / 0.24, 0, 1) * 0.75;
          if (alpha > 0.02) drawHoldBar(c, x, Math.min(yTop, yBottom - 16), yBottom, L.noteW * 0.5, alpha, false, false, nowPerf);
          continue;
        }
        if (yBottom - yTop > 4) {
          drawHoldBar(c, x, yTop, yBottom, L.noteW * 0.56, 1, true, false, nowPerf);
          // 按住时的脉冲光柱
          c.save();
          c.globalCompositeOperation = 'lighter';
          c.globalAlpha = 0.32 + 0.16 * Math.sin(nowPerf / 90);
          c.fillStyle = rgba(mixRgb(S.myRgb, GOLD, 0.25 + 0.2 * S.feverVisual), 1);
          roundRect(c, x - L.noteW * 0.18, Math.max(yTop, L.judgeY - 160), L.noteW * 0.36, Math.min(160, yBottom - yTop + 10), L.noteW * 0.18);
          c.fill();
          c.restore();
        }
      }

      // FEVER 场域：金色染色 + 大字水印
      if (S.feverVisual > 0.02) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        const fv = S.feverVisual;
        c.globalAlpha = 0.09 + 0.05 * Math.sin(nowPerf / 120);
        c.fillStyle = rgba(GOLD, 1);
        c.fillRect(L.fieldX - 14, L.panelTop, L.fieldW + 28, L.judgeY - L.panelTop + 20);
        c.globalAlpha = 0.42 * fv;
        c.font = `900 ${Math.min(L.narrow ? 46 : 88, L.laneW * 0.62)}px ${FONT_EN}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = rgba(GOLD, 1);
        c.fillText('FEVER ×1.5', W / 2, L.panelTop + L.travelSpan * 0.13);
        c.restore();
      }

      // 判定线
      c.save();
      c.globalCompositeOperation = 'lighter';
      const jp = 0.55 + 0.45 * clamp(beat, 0, 1) * energy;
      c.fillStyle = rgba(myRgb, 0.16 * jp);
      c.fillRect(L.fieldX - 10, L.judgeY - 9, L.fieldW + 20, 18);
      const jg = c.createLinearGradient(L.fieldX - 8, 0, L.fieldX + L.fieldW + 8, 0);
      jg.addColorStop(0, rgba(myRgb, 0.15));
      jg.addColorStop(0.2, rgba(myRgb, 0.85));
      jg.addColorStop(0.5, rgba(CREAM, 0.98));
      jg.addColorStop(0.8, rgba(myRgb, 0.85));
      jg.addColorStop(1, rgba(myRgb, 0.15));
      c.fillStyle = jg;
      c.fillRect(L.fieldX - 8, L.judgeY - 1.6, L.fieldW + 16, 3.2);
      for (let lane = 0; lane < 4; lane += 1) {
        const x = L.fieldX + (lane + 0.5) * L.laneW;
        const down = S.laneDown[lane] > 0;
        const hitAge = (nowPerf - S.laneHitAt[lane]) / 1000;
        const pop = down ? 1 : hitAge >= 0 && hitAge < 0.18 ? 1 - hitAge / 0.18 : 0;
        const w = L.noteW * (0.66 + 0.2 * pop);
        const h = 5 + 3 * pop;
        c.fillStyle = rgba(mixRgb(myRgb, CREAM, 0.3 + 0.35 * pop), 0.5 + 0.42 * pop);
        roundRect(c, x - w / 2, L.judgeY - h / 2, w, h, h / 2);
        c.fill();
        if (pop > 0.05) {
          c.fillStyle = rgba(CREAM, 0.5 * pop);
          roundRect(c, x - w * 0.36, L.judgeY - h / 2 - 3, w * 0.72, 2.4, 1.2);
          c.fill();
        }
      }
      c.restore();

      // 粒子 / 文字
      drawParticles(c, nowPerf);
      drawMilestone(c, nowPerf);
      drawPopups(c, nowPerf);

      // 连击里程碑 / 特别提示的“DANGER? no”——恢复抖动
      c.restore();

      // 全屏闪光（不随抖动）
      if (S.flash > 0.01) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        c.fillStyle = rgba(GOLD, clamp(S.flash * 0.32, 0, 0.55));
        c.fillRect(0, 0, W, H);
        c.restore();
      }
    }

    // ------------------------------------------------------------------ 绘制：结算高光
    function drawOver(c, nowPerf) {
      const L = S.L;
      if (!L) return;
      const { W, H } = L;
      const t = Math.max(0, (nowPerf - S.overAt) / 1000);
      const winner = S.winner;
      const outcome = winner == null ? 'draw' : winner === S.mySlot ? 'win' : 'lose';
      const wcol = winner === 0 ? P_RGB[0] : winner === 1 ? P_RGB[1] : GOLD;
      c.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
      c.clearRect(0, 0, W, H);
      const cx = W / 2;
      // 标题区放在 HUD 之下；大心脏在标题区下方，避免文字压到 HUD 或心脏
      const topY = Math.max(L.hudH + 14, H * 0.12);
      const titleY = topY + (L.narrow ? 48 : 58);
      const subY = titleY + (L.narrow ? 42 : 54);
      const scoreY = subY + (L.narrow ? 36 : 46);
      // 心脏在标题/比分下方：按最大爆开尺寸留出空间，避免压住文字
      const hsBase = Math.min(W, H) * (L.narrow ? 0.15 : 0.14);
      const cy = Math.max(H * 0.58, scoreY + 68 + hsBase * 1.15 * 1.5);

      // 暗幕 + 胜利色光
      const vg = c.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * 0.72);
      vg.addColorStop(0, rgba(wcol, 0.24));
      vg.addColorStop(0.55, rgba(wcol, 0.08));
      vg.addColorStop(1, 'rgba(7,6,15,0.72)');
      c.fillStyle = vg;
      c.fillRect(0, 0, W, H);

      // 放射光
      c.save();
      c.globalCompositeOperation = 'lighter';
      const rays = 18;
      const rot = t * 0.26;
      const rad = Math.max(W, H) * 0.95;
      for (let i = 0; i < rays; i += 1) {
        const a = rot + (i * TAU) / rays;
        const wdt = i % 2 === 0 ? 0.1 : 0.05;
        c.fillStyle = rgba(wcol, (i % 2 === 0 ? 0.11 : 0.06) * clamp(0.5 + t * 0.6, 0, 1));
        c.beginPath();
        c.moveTo(cx, cy);
        c.lineTo(cx + Math.cos(a - wdt) * rad, cy + Math.sin(a - wdt) * rad);
        c.lineTo(cx + Math.cos(a + wdt) * rad, cy + Math.sin(a + wdt) * rad);
        c.closePath();
        c.fill();
      }
      c.restore();

      // 大心脏爆开
      const burst = easeOut(clamp(t / 0.5, 0, 1));
      const hs = hsBase * (0.72 + 0.4 * burst + 0.035 * Math.sin(t * 6.2));
      c.save();
      c.globalCompositeOperation = 'lighter';
      const glow = c.createRadialGradient(cx, cy, 0, cx, cy, hs * 4.6);
      glow.addColorStop(0, rgba(wcol, 0.36 * burst));
      glow.addColorStop(0.55, rgba(VIOLET, 0.12 * burst));
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = glow;
      c.fillRect(0, 0, W, H);
      heartPath(c, cx, cy, hs);
      c.fillStyle = rgba(wcol, 0.26 + 0.08 * Math.sin(t * 6.2));
      c.fill();
      c.strokeStyle = rgba(mixRgb(wcol, CREAM, 0.3), 0.9);
      c.lineWidth = Math.max(2.5, hs * 0.035);
      c.stroke();
      heartPath(c, cx, cy, hs * 0.52);
      c.strokeStyle = rgba(CREAM, 0.55);
      c.lineWidth = 1.6;
      c.stroke();
      c.restore();

      // 结算文字（先垫一条柔和暗带，避免与背景心电图/面板抢字）
      c.save();
      const bandTop = topY - 30;
      const bandH = scoreY - topY + 82;
      const band = c.createLinearGradient(0, bandTop, 0, bandTop + bandH);
      band.addColorStop(0, 'rgba(7,6,15,0)');
      band.addColorStop(0.2, 'rgba(7,6,15,0.66)');
      band.addColorStop(0.82, 'rgba(7,6,15,0.66)');
      band.addColorStop(1, 'rgba(7,6,15,0)');
      c.fillStyle = band;
      c.fillRect(0, bandTop, W, bandH);
      c.restore();

      const textIn = easeOut(clamp((t - 0.08) / 0.32, 0, 1));
      c.save();
      c.globalAlpha = textIn;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const kicker = outcome === 'win' ? 'HEART SYNC COMPLETE' : outcome === 'lose' ? 'HEART SYNC COMPLETE' : 'HEART SYNC DRAW';
      c.font = `800 ${L.narrow ? 11 : 14}px ${FONT_EN}`;
      c.fillStyle = rgba(CREAM, 0.62);
      c.fillText(kicker.split('').join(' '), cx, topY);
      // 曲名 + 难度（S2 结算显示）
      if (S.chosenDef) {
        c.font = `800 ${L.narrow ? 12 : 14}px ${FONT_ZH}`;
        c.fillStyle = rgba(CREAM, 0.82);
        c.fillText(`${S.chosenDef.titleZh} ${S.chosenDef.title} · ${S.chosenDef.difficulty}${S.chosenDef.difficultyEn ? ` / ${S.chosenDef.difficultyEn}` : ''}`, cx, topY + (L.narrow ? 21 : 25));
      }
      const title = outcome === 'win' ? 'YOU WIN' : outcome === 'lose' ? 'GOOD GAME' : 'DRAW';
      c.font = `900 ${L.narrow ? 52 : 102}px ${FONT_EN}`;
      c.fillStyle = rgba(wcol, 0.35);
      c.fillText(title, cx, titleY + 4);
      c.fillStyle = rgba(mixRgb(wcol, CREAM, 0.35), 0.98);
      c.fillText(title, cx, titleY);
      c.font = `800 ${L.narrow ? 15 : 20}px ${FONT_ZH}`;
      c.fillStyle = rgba(CREAM, 0.9);
      const sub = outcome === 'win' ? '心率同频 · 这一局你赢了' : outcome === 'lose' ? '对手先一步踩准了拍子 · 再来一局' : '两颗心跳成了同一个节拍';
      c.fillText(sub, cx, subY);
      // 最终比分
      if (S.result && S.result.stats) {
        const st = S.result.stats;
        const s1 = st.p1 && typeof st.p1.score === 'number' ? fmtInt(st.p1.score) : null;
        const s2 = st.p2 && typeof st.p2.score === 'number' ? fmtInt(st.p2.score) : null;
        if (s1 && s2) {
          c.font = `900 ${L.narrow ? 22 : 32}px ${FONT_MONO}`;
          c.fillStyle = rgba(CREAM, 0.92);
          c.fillText(`${s1} : ${s2}`, cx, scoreY);
        }
      }
      c.restore();

      // 结算粒子
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (const p of S.overParts) {
        if (p.kind !== 'spark') continue;
        const age = (nowPerf - p.at) / 1000;
        const k = clamp(1 - age / p.ttl, 0, 1);
        c.globalAlpha = k;
        c.fillStyle = rgba(p.color, 1);
        c.beginPath();
        c.arc(p.x, p.y, p.size * (0.4 + 0.6 * k), 0, TAU);
        c.fill();
      }
      c.restore();
      c.save();
      for (const p of S.overParts) {
        if (p.kind !== 'heart') continue;
        const age = (nowPerf - p.at) / 1000;
        const k = clamp(1 - age / p.ttl, 0, 1);
        c.save();
        c.translate(p.x, p.y);
        c.rotate(p.rot || 0);
        c.globalAlpha = clamp(k * 1.1, 0, 1);
        c.fillStyle = rgba(p.color, 0.92);
        heartPath(c, 0, 0, p.size * (0.6 + 0.4 * k));
        c.fill();
        c.restore();
      }
      c.restore();

      // 开场白闪
      if (t < 0.16) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        c.fillStyle = rgba(CREAM, 0.5 * (1 - t / 0.16));
        c.fillRect(0, 0, W, H);
        c.restore();
      }
    }

    // ------------------------------------------------------------------ HUD 更新
    function setText(key, el, text) {
      if (!el) return;
      if (S.hudCache[key] === text) return;
      S.hudCache[key] = text;
      el.textContent = text;
    }
    function fmtTime(sec) {
      const s = Math.max(0, Math.ceil(sec));
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }
    function updateHud(force, st) {
      const now = performance.now();
      const songTime = st != null ? st : songTimeNow();
      const dur = S.duration();
      const isOver = S.phase === 'over';
      const isPick = S.phase === 'pick' || !S.chosenSongId;
      const isReady = !isPick && !isOver && (S.phase === 'ready' || songTime < -0.02);
      const isPlaying = !isOver && !isPick && !isReady;
      const prog = isOver ? 1 : isPlaying ? clamp(songTime / dur, 0, 1) : 0;
      if (progressFill) progressFill.style.transform = `scaleX(${prog.toFixed(4)})`;

      // 选曲倒计时条：每帧更新（便宜）
      if (pickBarEl) {
        const k = S.pickMs > 0 ? clamp(S.pickRemainingMs / S.pickMs, 0, 1) : 0;
        pickBarEl.style.transform = `scaleX(${k.toFixed(4)})`;
      }
      // READY 3·2·1 数字：每帧更新
      if (isReady && readyCountEl) {
        let txt = '3';
        if (songTime > -0.08) txt = 'GO!';
        else if (songTime > -S.countdownMs / 3000) txt = '1';
        else if (songTime > (-S.countdownMs * 2) / 3000) txt = '2';
        setText('readyCount', readyCountEl, txt);
      }

      if (!force && now - S.lastHudAt < 65) return;
      S.lastHudAt = now;

      const own = S.own;
      const ownResolved = own.resolved.size;
      let ownScore = own.score;
      let ownCombo = own.combo;
      let ownAcc = ownResolved ? (own.weighted / (ownResolved * 10)) * 100 : 100;
      if (isOver && S.finalOwn) {
        ownScore = S.finalOwn.score;
        ownCombo = S.finalOwn.maxCombo;
        ownAcc = S.finalOwn.accuracy;
      }
      let eScore;
      let eCombo;
      let eAcc;
      if (isOver && S.finalOpp) {
        eScore = S.finalOpp.score;
        eCombo = S.finalOpp.maxCombo;
        eAcc = S.finalOpp.accuracy;
      } else if (!isPick && !isReady && S.oppSnap) {
        eScore = S.oppSnap.score;
        eCombo = S.oppSnap.combo;
        eAcc = S.oppSnap.accuracy;
      } else {
        eScore = 0;
        eCombo = 0;
        eAcc = 100;
      }
      setText('meScore', meScoreEl, fmtInt(ownScore));
      setText('meCombo', meComboEl, String(Math.max(0, Math.round(ownCombo))));
      setText('meAcc', meAccEl, `${(Number(ownAcc) || 0).toFixed(1)}%`);
      setText('oppScore', oppScoreEl, fmtInt(eScore));
      setText('oppCombo', oppComboEl, String(Math.max(0, Math.round(eCombo))));
      setText('oppAcc', oppAccEl, `${(Number(eAcc) || 0).toFixed(1)}%`);
      setText('time', timeEl, isOver ? '0:00' : isPick ? '--:--' : fmtTime(dur - Math.max(0, songTime)));
      progressEl.setAttribute('aria-valuenow', String(Math.round(prog * 100)));

      // 段落 + 倍率
      let secLabel = '选曲 · PICK';
      let isFinal = false;
      if (isOver) {
        secLabel = '曲终 · FINISH';
      } else if (isPick) {
        secLabel = '选曲 · PICK';
      } else if (isReady) {
        secLabel = 'READY · 准备';
      } else if (S.section) {
        secLabel = `${S.section.label || S.section.en} · ${S.section.en}`;
        isFinal = S.section.name === 'finalChorus';
      }
      setText('section', sectionEl, secLabel);
      sectionEl.classList.toggle('is-final', isFinal);
      const showMult = isPlaying && S.chart && songTime >= (Number(S.chart.finalChorusStart) || Infinity) - 0.02;
      if (multEl) {
        if (multEl.hidden === showMult) multEl.hidden = !showMult;
        setText('mult', multEl, `×${Number(S.chart && S.chart.finalChorusMult) || 1.5}`);
      }

      // 领先/追赶
      let leadText;
      let leadKind = 'even';
      if (isOver) {
        if (S.winner == null) {
          leadText = '平局';
        } else {
          const diff = ownScore - eScore;
          if (diff > 0) {
            leadText = `领先 +${fmtInt(diff)}`;
            leadKind = 'ahead';
          } else if (diff < 0) {
            leadText = `追赶 ${fmtInt(-diff)}`;
            leadKind = 'behind';
          } else {
            leadText = '平局';
          }
        }
      } else if (isPick) {
        leadText = '选曲中';
      } else if (isReady) {
        leadText = '准备';
      } else {
        const diff = ownScore - eScore;
        if (Math.abs(diff) < 5) {
          leadText = '势均力敌';
        } else if (diff > 0) {
          leadText = `领先 +${fmtInt(diff)}`;
          leadKind = 'ahead';
        } else {
          leadText = `追赶 ${fmtInt(-diff)}`;
          leadKind = 'behind';
        }
      }
      setText('lead', leadEl, leadText);
      if (leadEl && leadEl.dataset.kind !== leadKind) {
        leadEl.dataset.kind = leadKind;
      }

      // 选曲剩余时间
      if (isPick && pickRemainEl) {
        const both = S.picksLive[0] && S.picksLive[0] === S.picksLive[1];
        setText('pickRemain', pickRemainEl, `${(Math.max(0, S.pickRemainingMs) / 1000).toFixed(1)}s${both ? ' · 已一致' : ''}`);
      }

      // ---- FEVER 槽 ----
      const songMs = songTime * 1000;
      const ownFever = isPlaying && isOwnFeverAt(songMs);
      const ownFeverRemain = ownFever ? Math.max(0, S.own.feverEndSongMs - songMs) : 0;
      const ownGauge = isPlaying ? clamp(S.own.gauge, 0, FEVER_MAX) : 0;
      const ownReady = isPlaying && !ownFever && ownGauge >= FEVER_MAX - 0.5;
      if (meGaugeEl) {
        const k = ownFever ? clamp(ownFeverRemain / FEVER_MS, 0, 1) : clamp(ownGauge / FEVER_MAX, 0, 1);
        meGaugeEl.style.transform = `scaleX(${k.toFixed(4)})`;
      }
      if (meFeverEl) {
        meFeverEl.classList.toggle('is-ready', ownReady);
        meFeverEl.classList.toggle('is-active', ownFever);
        meFeverEl.disabled = !(ownReady && !ownFever);
        meFeverEl.setAttribute(
          'aria-label',
          ownFever
            ? `FEVER 过载中，剩余 ${(ownFeverRemain / 1000).toFixed(1)} 秒`
            : ownReady
              ? 'FEVER 已就绪，点击或按空格触发'
              : `FEVER 槽 ${Math.round(ownGauge)}%，命中可积攒`,
        );
      }
      let meFeverText;
      if (ownFever) meFeverText = `×1.5 ${(ownFeverRemain / 1000).toFixed(1)}s`;
      else if (ownReady) meFeverText = L0Narrow() ? 'READY · TAP' : 'READY · SPACE';
      else meFeverText = `${Math.round(ownGauge)}%`;
      setText('feHint', meFeverHint, meFeverText);

      const op = S.oppSnap;
      const oppFever = isPlaying && !!(op && op.fever);
      const oppRemain = oppFever ? Math.max(0, Number(op.feverRemainingMs) || 0) : 0;
      const oppGauge = isPlaying && op ? clamp(Number(op.gauge) || 0, 0, FEVER_MAX) : 0;
      const oppReadyFlag = isPlaying && !oppFever && !!(op && op.feverReady);
      if (oppGaugeEl) {
        const k = oppFever ? clamp(oppRemain / FEVER_MS, 0, 1) : clamp(oppGauge / FEVER_MAX, 0, 1);
        oppGaugeEl.style.transform = `scaleX(${k.toFixed(4)})`;
      }
      if (oppFeverEl) {
        oppFeverEl.classList.toggle('is-active', oppFever);
        oppFeverEl.classList.toggle('is-ready', oppReadyFlag);
      }
      let oppFeverText;
      if (oppFever) oppFeverText = `×1.5 ${(oppRemain / 1000).toFixed(1)}s`;
      else if (oppReadyFlag) oppFeverText = 'READY';
      else oppFeverText = `${Math.round(oppGauge)}%`;
      setText('opFeHint', oppFeverHint, oppFeverText);

      // 最近判定小徽章（自己 / 对手）
      const showLast = (el, j, at, kind) => {
        if (!el) return;
        if (!j || now - at > 950) {
          if (!el.hidden) el.hidden = true;
          return;
        }
        if (el.hidden) el.hidden = false;
        if (el.dataset.j !== j) el.dataset.j = j;
        if (el.textContent !== j) el.textContent = j;
        if (el.dataset.kind !== kind) el.dataset.kind = kind;
      };
      showLast(meLastEl, S.lastJudgment, S.lastJudgmentAt, 'me');
      showLast(oppLastEl, S.oppLast && S.oppLast.j, S.oppLast ? S.oppLast.at : 0, 'opp');
    }
    function L0Narrow() {
      return !!S.narrow;
    }

    // ------------------------------------------------------------------ 服务端事件
    function onState(snap) {
      if (!snap || typeof snap !== 'object' || S.disposed) return;
      S.snap = snap;
      if (Number.isFinite(Number(snap.musicStartAt))) S.musicStartAt = Number(snap.musicStartAt);
      if (Number.isFinite(Number(snap.pickMs))) S.pickMs = Math.max(0, Number(snap.pickMs));
      if (Number.isFinite(Number(snap.countdownMs))) S.countdownMs = Math.max(0, Number(snap.countdownMs));
      if (Number.isFinite(Number(snap.pickRemainingMs))) S.pickRemainingMs = Math.max(0, Number(snap.pickRemainingMs));
      if (Array.isArray(snap.picked)) {
        const p0 = typeof snap.picked[0] === 'string' ? snap.picked[0] : null;
        const p1 = typeof snap.picked[1] === 'string' ? snap.picked[1] : null;
        if (p0 !== S.picksLive[0] || p1 !== S.picksLive[1]) {
          S.picksLive = [p0, p1];
          if (S.manifest) renderPicks();
        }
      }
      if (snap.song && !S.songResolved && S.manifest) ensureSongActivated(String(snap.song));
      const arr = snap.players;
      if (Array.isArray(arr)) {
        const op = arr[S.oppSlot];
        if (op && typeof op === 'object') {
          const wasFever = !!(S.oppSnap && S.oppSnap.fever);
          S.oppSnap = {
            score: Number(op.score) || 0,
            combo: Number(op.combo) || 0,
            maxCombo: Number(op.maxCombo) || 0,
            accuracy: Number.isFinite(Number(op.accuracy)) ? Number(op.accuracy) : 100,
            miss: Number(op.miss) || 0,
            resolved: Number(op.resolved) || 0,
            gauge: Number(op.gauge) || 0,
            fever: !!op.fever,
            feverRemainingMs: Number(op.feverRemainingMs) || 0,
            feverReady: !!op.feverReady,
            feverCount: Number(op.feverCount) || 0,
            holdCompletions: Number(op.holdCompletions) || 0,
            holdBreaks: Number(op.holdBreaks) || 0,
          };
          if (S.oppSnap.fever && !wasFever && S.phase === 'playing') {
            // 对手开启 FEVER：轻提示
            safeSfx(S.A, 'powerup', { gain: 0.16, rate: 0.82 });
          }
        }
        const me = arr[S.mySlot];
        if (me && typeof me === 'object') {
          S.ownSnap = { ...me };
          // 服务端权威兜底（正常情况本地镜像与服务端一致）：只往高同步，避免短暂漏包显示偏低
          const sc = Number(me.score);
          if (Number.isFinite(sc) && sc > S.own.score) S.own.score = sc;
          const mc = Number(me.maxCombo);
          if (Number.isFinite(mc) && mc > S.own.maxCombo) S.own.maxCombo = mc;
          const songMs = songTimeNow() * 1000;
          if (me.fever) {
            S.own.feverEndSongMs = songMs + (Number(me.feverRemainingMs) || 0);
            S.feverOptimisticAt = 0;
          } else if (S.own.feverEndSongMs > 0) {
            if (songMs >= S.own.feverEndSongMs - 5) {
              S.own.feverEndSongMs = 0;
            } else if (S.feverOptimisticAt && performance.now() - S.feverOptimisticAt > 800) {
              // 服务端未确认（例如槽未满/已结束）→ 取消乐观 FEVER
              S.own.feverEndSongMs = 0;
              S.feverOptimisticAt = 0;
            }
          }
          S.own.feverCount = Math.max(S.own.feverCount, Number(me.feverCount) || 0);
          S.own.holdCompletions = Math.max(S.own.holdCompletions, Number(me.holdCompletions) || 0);
          S.own.holdBreaks = Math.max(S.own.holdBreaks, Number(me.holdBreaks) || 0);
          // 槽：非 FEVER 且未在乐观触发时，与服务端差值过大（>6）才校正，避免 30Hz 抖动
          if (!me.fever && S.own.feverEndSongMs <= 0 && !S.feverOptimisticAt) {
            const sg = Number(me.gauge);
            if (Number.isFinite(sg) && Math.abs(sg - S.own.gauge) > 6) S.own.gauge = clamp(sg, 0, FEVER_MAX);
          }
        }
      }
      maybeSchedule();
    }

    function onEvent(evt) {
      if (!evt || typeof evt !== 'object' || S.disposed) return;
      if (evt.type === 'song') {
        if (typeof evt.song === 'string' && S.manifest && !S.songResolved) ensureSongActivated(evt.song);
      } else if (evt.type === 'hit') {
        if (evt.by === S.oppSlot) {
          const j = typeof evt.judgment === 'string' ? evt.judgment.toUpperCase() : '';
          if (JUDGE_RGB[j]) {
            S.oppLast = { j, at: performance.now() };
          }
          // 对手命中 → 卡片轻微脉冲
          if (!reduced && oppScoreEl && typeof oppScoreEl.animate === 'function') {
            try {
              oppScoreEl.animate([{ transform: 'scale(1.1)' }, { transform: 'scale(1)' }], { duration: 150, easing: 'ease-out' });
            } catch {
              /* ignore */
            }
          }
        }
      } else if (evt.type === 'hold') {
        if (evt.by === S.oppSlot) {
          S.oppLast = { j: evt.result === 'complete' ? 'HOLD' : 'BREAK', at: performance.now() };
        }
      } else if (evt.type === 'fever') {
        if (evt.by === S.oppSlot && evt.songMs != null) {
          S.oppLast = { j: 'FEVER', at: performance.now() };
        }
      } else if (evt.type === 'finalChorus') {
        if (S.chart && S.section && S.section.name !== 'finalChorus') {
          const sec = S.sections.find((s) => s.name === 'finalChorus');
          if (sec) {
            S.banner = { en: sec.en || 'FINAL DROP', zh: sec.label || '最终副歌', name: 'finalChorus', at: performance.now() };
            S.flash = Math.max(S.flash, 0.5);
            S.shake = Math.max(S.shake, 5);
          }
        }
      }
      // 其他事件忽略
    }

    function onOver(result) {
      if (S.disposed || !result) return;
      // 先取当前歌曲时钟，再切到 over（songTimeNow 在 over 相位会返回冻结值）
      const frozenT = songTimeNow();
      S.result = result;
      S.phase = 'over';
      S.overAt = performance.now();
      S.overSongTime = frozenT;
      S.overParts = [];
      S.winner = result.winner === 0 || result.winner === 1 ? result.winner : null;
      const st = result.stats && typeof result.stats === 'object' ? result.stats : {};
      const ownKey = S.mySlot === 0 ? 'p1' : 'p2';
      const oppKey = S.mySlot === 0 ? 'p2' : 'p1';
      const ownF = st[ownKey];
      const oppF = st[oppKey];
      if (ownF && typeof ownF === 'object') {
        S.finalOwn = {
          score: Number(ownF.score) || 0,
          accuracy: Number.isFinite(Number(ownF.accuracy)) ? Number(ownF.accuracy) : 0,
          maxCombo: Number(ownF.maxCombo) || 0,
        };
        // 以服务端最终结果为准（含 Hold 尾段 / FEVER 倍率 / 断连等），便于 debug API 与 HUD 一致
        if (S.finalOwn.score >= S.own.score) S.own.score = S.finalOwn.score;
        if (S.finalOwn.maxCombo > S.own.maxCombo) S.own.maxCombo = S.finalOwn.maxCombo;
        S.own.combo = 0;
      }
      if (oppF && typeof oppF === 'object') {
        S.finalOpp = {
          score: Number(oppF.score) || 0,
          accuracy: Number.isFinite(Number(oppF.accuracy)) ? Number(oppF.accuracy) : 0,
          maxCombo: Number(oppF.maxCombo) || 0,
        };
      }
      // 停歌（onOver 职责）；App 负责 ui-victory / ui-defeat 与结算层
      S.own.feverEndSongMs = 0;
      stopFeverLayer();
      stopSong(0.55);
      S.clockMode = 'over';
      S.audioScheduled = false;
      hideOverlay();
      S.silentMode = false;
      root.classList.remove('is-silent');
      root.classList.add('is-over');
      if (pickEl) pickEl.hidden = true;
      if (readyEl) readyEl.hidden = true;
      S.holds = [null, null, null, null];
      S.milestone = null;
      S.banner = null;
      S.popups.length = 0;
      S.floats.length = 0;
      S.flash = 0.9;
      S.shake = 5;
      updateHud(true, S.overSongTime);
      // 只播一个轻柔心跳收尾，不播胜负主音（App 会播）
      safeSfx(S.A, 'heartbeat', { gain: 0.32 });
    }

    // ------------------------------------------------------------------ 主循环
    function frame(nowPerf) {
      if (S.disposed) return;
      S.raf = requestAnimationFrame(frame);
      const now0 = nowPerf || performance.now();
      const dt = S.lastFrame ? clamp((now0 - S.lastFrame) / 1000, 0, 0.06) : 0.016;
      S.lastFrame = now0;
      S.rafCount += 1;

      // 尺寸变化兜底（ResizeObserver 不可用或 HUD 高度变化）
      const rw = root.clientWidth;
      const rh = root.clientHeight;
      if (rw !== S.W || rh !== S.H || !S.L) measure();

      let songTime = songTimeNow();

      // 阶段推导：选曲/曲终由服务端驱动；歌曲时间由本地音频时钟（未开歌时为负）
      if (S.phase !== 'boot') {
        if (S.phase === 'over') {
          // 保持
        } else if (!S.chosenSongId) {
          S.phase = 'pick';
        } else {
          S.phase = songTime < -0.02 ? 'ready' : 'playing';
        }
      }
      // 选曲 / READY 浮层显隐
      if (pickEl) {
        const showPick = !S.chosenSongId && !!S.manifest && S.overlay === 'none' && S.phase === 'pick';
        if (pickEl.hidden === showPick) pickEl.hidden = !showPick;
      }
      if (readyEl) {
        const showReady = !!S.chosenSongId && S.phase !== 'over' && songTime < -0.02 && S.overlay === 'none';
        if (readyEl.hidden === showReady) readyEl.hidden = !showReady;
      }

      if (S.phase !== 'over') {
        // 音频时钟挂起兜底：切到静音/服务器时钟
        if (S.clockMode === 'audio' && S.song && S.song.ctx) {
          if (S.song.ctx.state !== 'running') {
            S.suspendedFor += dt;
            if (S.suspendedFor > 0.9) enterSilent('suspended');
          } else {
            S.suspendedFor = 0;
          }
        }
        if (S.phase === 'playing' && S.chart) {
          updateOwnMisses(songTime);
          // 长按：到尾端自动完成（仍按住）
          autoCompleteHolds(songTime);
          // FEVER 音频层与视觉
          syncFeverLayer(songTime * 1000);
          // 段落切换 → 横幅/闪光
          const sec = sectionAt(songTime);
          if (sec && sec !== S.section) {
            const prev = S.section;
            S.section = sec;
            if (prev && sec.name !== 'intro' && ['build', 'chorus', 'break', 'build2', 'finalChorus', 'outro'].includes(sec.name)) {
              S.banner = { en: sec.en, zh: sec.label, name: sec.name, at: now0 };
              if (sec.name === 'finalChorus') {
                S.flash = Math.max(S.flash, 0.72);
                S.shake = Math.max(S.shake, 8);
              } else if (sec.name === 'chorus') {
                S.flash = Math.max(S.flash, 0.34);
              } else if (sec.name === 'outro') {
                S.flash = Math.max(S.flash, 0.26);
              }
            }
          }
          // 倒计时提示音（曲目自带 countIn）
          if (Array.isArray(S.chart.countIn)) {
            for (const cue of S.chart.countIn) {
              const ct = Number(cue.t);
              if (S.prevSongTime < ct && songTime >= ct && songTime - ct < 0.3) {
                safeSfx(S.A, String(cue.label) === 'GO!' ? 'ui-go' : 'tick', { gain: String(cue.label) === 'GO!' ? 0.26 : 0.15 });
              }
            }
          }
          S.prevSongTime = songTime;
        } else {
          // 选曲 / READY：不结算音符，停掉 FEVER 层
          if (S.feverLayer) stopFeverLayer();
          S.prevSongTime = songTime;
        }
        // 音频迟迟未就绪（以音乐起点为基准）：先显示“接入中”，0.9s 后给重试 / 静音继续
        if (S.chosenSongId && !S.audioScheduled && !S.silentMode && S.chart) {
          if (songTime >= 0.9) {
            if (S.overlay === 'loading' || S.overlay === 'none') showAudioOverlay();
          } else if (songTime >= 0.25 && S.phase === 'playing' && S.overlay === 'none') {
            showOverlay('loading', { title: '正在接入节拍…', text: '音乐马上接入，谱面与歌曲会保持对齐' });
          }
        }
        updateFx(dt, now0);
      } else {
        // over：继续用真实时间驱动高光/粒子
        songTime = S.overSongTime;
        updateFx(dt, now0);
      }

      const energy = S.phase === 'over' ? 0.85 : S.phase === 'pick' || S.phase === 'boot' ? 0.34 : energyAt(songTime);
      const beat = S.phase === 'over' ? 0.7 + 0.3 * Math.sin(now0 / 260) : beatPulse(Math.max(0, songTime));
      drawBg(bgCtx, now0, songTime, energy, beat);
      drawPlay(playCtx, now0, songTime, energy, beat);
      updateHud(false, S.phase === 'over' ? S.overSongTime : songTime);
      S.firstFrameDrawn = true;
    }

    // ------------------------------------------------------------------ 输入绑定
    function laneDown(lane) {
      S.laneDown[lane] += 1;
      if (pads[lane]) pads[lane].classList.add('is-down');
    }
    function laneUp(lane) {
      S.laneDown[lane] = Math.max(0, S.laneDown[lane] - 1);
      if (S.laneDown[lane] === 0) {
        if (pads[lane]) pads[lane].classList.remove('is-down');
        onLaneRelease(lane);
      }
    }
    function onKeyDown(e) {
      if (S.disposed || !e) return;
      const code = e.code;
      const t = e.target;
      if (t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]')) return;
      // 选曲阶段：1 / 2 选择（也支持小键盘）
      if (S.phase === 'pick' && (code === 'Digit1' || code === 'Numpad1' || code === 'Digit2' || code === 'Numpad2')) {
        if (S.overlay !== 'none' || e.repeat) return;
        e.preventDefault();
        const songs = S.manifest ? S.manifest.songs : [];
        const idx = code === 'Digit1' || code === 'Numpad1' ? 0 : 1;
        if (songs[idx]) pickSong(songs[idx].id);
        return;
      }
      // FEVER：Space（仅游戏进行中；满槽才生效）
      if (code === 'Space') {
        if (S.phase === 'playing' && S.overlay === 'none') {
          e.preventDefault();
          if (!e.repeat) triggerFeverLocal();
        }
        return;
      }
      if (!code || !(code in KEYMAP)) return;
      if (e.repeat || S.heldKeys.has(code)) return;
      if (S.overlay !== 'none' || S.phase !== 'playing') return;
      e.preventDefault();
      S.heldKeys.add(code);
      const lane = KEYMAP[code];
      laneDown(lane);
      handlePress(lane);
    }
    function onKeyUp(e) {
      if (S.disposed || !e) return;
      const code = e.code;
      if (!code || !(code in KEYMAP)) return;
      if (S.heldKeys.delete(code)) {
        laneUp(KEYMAP[code]);
      }
    }
    function releaseAll() {
      for (const code of Array.from(S.heldKeys)) {
        S.heldKeys.delete(code);
        laneUp(KEYMAP[code]);
      }
      for (let lane = 0; lane < 4; lane += 1) {
        padPointers[lane].clear();
        S.laneDown[lane] = 0;
        if (pads[lane]) pads[lane].classList.remove('is-down');
        onLaneRelease(lane);
      }
    }
    function onPadDown(e) {
      if (S.disposed) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const lane = Number(e.currentTarget.dataset.lane);
      if (!(lane >= 0 && lane < 4)) return;
      try {
        padPointers[lane].add(e.pointerId);
      } catch {
        /* ignore */
      }
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      if (S.overlay !== 'none' || S.phase !== 'playing') return;
      laneDown(lane);
      handlePress(lane);
    }
    function onPadUp(e) {
      const lane = Number(e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.lane : -1);
      if (!(lane >= 0 && lane < 4)) return;
      if (padPointers[lane].delete(e.pointerId)) laneUp(lane);
    }
    pads.forEach((pad) => {
      pad.addEventListener('pointerdown', onPadDown);
      pad.addEventListener('pointerup', onPadUp);
      pad.addEventListener('pointercancel', onPadUp);
      pad.addEventListener('lostpointercapture', onPadUp);
      pad.addEventListener('contextmenu', (e) => e.preventDefault());
    });
    // FEVER 按钮（点击 / 触摸；桌面也可按空格）
    const onFeverClick = (e) => {
      if (e) e.preventDefault();
      triggerFeverLocal();
    };
    if (meFeverEl) meFeverEl.addEventListener('click', onFeverClick);

    // 浮层按钮 + 任意手势重试音频
    overlayEl.addEventListener('click', onOverlayClick);
    const gestureRetry = () => {
      if (S.disposed || S.audioScheduled || S.silentMode || S.phase === 'over' || !S.manifest) return;
      // 用户手势后：若音频上下文刚解锁 / 之前失败过，则重试（解码两首并尝试排程）
      if (S.overlay === 'gesture' || S.audioErr) ensureAudio(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseAll);
    window.addEventListener('pointerdown', gestureRetry, true);
    window.addEventListener('keydown', gestureRetry, true);
    document.addEventListener('visibilitychange', onVisibility);

    function onVisibility() {
      if (document.hidden) releaseAll();
    }
    root.addEventListener('contextmenu', (e) => e.preventDefault());

    // 尺寸观察
    let ro = null;
    try {
      if (typeof ResizeObserver === 'function') {
        ro = new ResizeObserver(() => {
          if (!S.disposed) measure();
        });
        ro.observe(root);
        ro.observe(hudEl);
      }
    } catch {
      ro = null;
    }
    let hudSizeCheck = 0;
    const hudCheck = () => {
      if (S.disposed) return;
      const h = Math.ceil(hudEl.getBoundingClientRect().height || 0);
      if (h && S.L && Math.abs(h - S.L.hudH) > 2) measure();
    };

    // ------------------------------------------------------------------ 启动
    measure();
    showOverlay('loading');
    requestAnimationFrame((t) => {
      if (!S.disposed) frame(t);
    });
    bootFlow(false);

    // 低频校正 HUD 高度（字体加载/换行变化）
    const hudTimer = setInterval(() => {
      if (S.disposed) return;
      hudCheck();
      // 对手数据过期保护：若长时间没有快照，保留最后值即可
    }, 600);
    S.timers.push(hudTimer);

    // 调试/测试钩子（只读 + 无害；E2E 可用它读取时钟与谱面）
    try {
      window.__beatDuel = {
        songTime: () => songTimeNow(),
        serverElapsed: () => (S.serverNow() - S.startAt) / 1000,
        startAt: () => S.startAt,
        musicStartAt: () => S.musicStartAt,
        phase: () => S.phase,
        audioMode: () => S.clockMode,
        audioScheduled: () => S.audioScheduled,
        silent: () => S.silentMode,
        overlay: () => S.overlay,
        mySlot: () => S.mySlot,
        // Season 2
        songId: () => S.chosenSongId,
        selectedSong: () => S.selectedSong,
        picked: () => [S.picksLive[0], S.picksLive[1]],
        songs: () =>
          S.manifest
            ? S.manifest.songs.map((s) => ({
                id: s.id,
                title: s.title,
                titleZh: s.titleZh,
                difficulty: s.difficulty,
                bpm: s.bpm,
                duration: s.duration,
                noteCount: s.noteCount,
                holdCount: s.holdCount,
                doubleCount: s.doubleCount,
                level: s.level,
              }))
            : [],
        own: () => {
          const songMs = songTimeNow() * 1000;
          const fever = S.phase === 'playing' && isOwnFeverAt(songMs);
          return {
            score: S.own.score,
            combo: S.own.combo,
            counts: { ...S.own.counts },
            maxCombo: S.own.maxCombo,
            gauge: Math.round(S.own.gauge * 10) / 10,
            fever,
            feverReady: S.phase === 'playing' && !fever && S.own.gauge >= FEVER_MAX - 0.5,
            feverRemainingMs: fever ? Math.max(0, Math.round(S.own.feverEndSongMs - songMs)) : 0,
            feverCount: S.own.feverCount,
            holdCompletions: S.own.holdCompletions,
            holdBreaks: S.own.holdBreaks,
            holdBonus: S.own.holdBonus,
          };
        },
        opp: () => (S.oppSnap ? { ...S.oppSnap } : null),
        holdInfo: () => S.holds.map((h) => (h ? { noteId: h.noteId, endT: h.endT, done: h.done, broken: h.broken } : null)),
        feverLayer: () => !!S.feverLayer,
        layout: () => (S.L ? { ...S.L } : null),
        chart: () => S.chart,
        version: 2,
      };
    } catch {
      /* ignore */
    }

    // ------------------------------------------------------------------ 清理
    function destroy() {
      if (S.disposed) return;
      S.disposed = true;
      cancelAnimationFrame(S.raf);
      for (const tid of S.timers) {
        try {
          clearTimeout(tid);
          clearInterval(tid);
        } catch {
          /* ignore */
        }
      }
      S.timers.length = 0;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseAll);
      window.removeEventListener('pointerdown', gestureRetry, true);
      window.removeEventListener('keydown', gestureRetry, true);
      document.removeEventListener('visibilitychange', onVisibility);
      overlayEl.removeEventListener('click', onOverlayClick);
      try {
        if (meFeverEl) meFeverEl.removeEventListener('click', onFeverClick);
      } catch {
        /* ignore */
      }
      // 停掉 FEVER 音频层
      try {
        stopFeverLayer();
      } catch {
        /* ignore */
      }
      S.holds = [null, null, null, null];
      pads.forEach((pad) => {
        pad.removeEventListener('pointerdown', onPadDown);
        pad.removeEventListener('pointerup', onPadUp);
        pad.removeEventListener('pointercancel', onPadUp);
        pad.removeEventListener('lostpointercapture', onPadUp);
      });
      try {
        if (ro) ro.disconnect();
      } catch {
        /* ignore */
      }
      // 停歌 + 释放节点
      if (S.song) {
        const s = S.song;
        S.song = null;
        try {
          const t = s.ctx.currentTime;
          s.gain.gain.cancelScheduledValues(t);
          s.gain.gain.setValueAtTime(Math.max(0.0001, Number(s.gain.gain.value) || 0.0001), t);
          s.gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
          s.source.stop(t + 0.1);
        } catch {
          /* ignore */
        }
        const tid = setTimeout(() => {
          try {
            s.source.disconnect();
            if (s.analyser) s.analyser.disconnect();
            s.gain.disconnect();
          } catch {
            /* ignore */
          }
        }, 500);
        S.timers.push(tid);
      }
      try {
        if (window.__beatDuel) delete window.__beatDuel;
      } catch {
        /* ignore */
      }
      try {
        root.remove();
      } catch {
        /* ignore */
      }
    }

    api.onState = onState;
    api.onEvent = onEvent;
    api.onOver = onOver;
    api.destroy = destroy;
    return api;
  },
};
