// 霓虹靶场 NEON RANGE · 客户端渲染器
// 只操作 ctx.stage 内部；所有判定以服务器快照/事件为准：
// - 输入：鼠标移动准星，左键/按住开火；触屏点按开火（含空白处）。只发 {type:'shoot', x, y} 归一化坐标，不发送任何分数。
// - 表现：Canvas 2D 夜市霓虹靶场（灯笼、摊位、天际线、透视网格、扫描线、光靶、准星、枪手剪影、粒子/震屏/闪光/飘分） + DOM HUD。
// - 光靶位置/类型/剩余时间/已命中者来自同一份服务器快照；客户端只做平滑与演出，不自行判定命中。
// - 诊断：window.__neonRange 为只读状态（快照、场地、当前光靶的页面坐标等），仅供联调/验收读取；没有任何改分/改时间/跳过结算的钩子。
import { audio } from '../audio.js';

const W = 1000;
const H = 600;
const MATCH_MS = 60000;
const OVERTIME_MS = 10000;
const HIT_SLACK = 18; // 与服务器一致（仅用于准星锁定提示）
const RATE_MS = 125; // 客户端本地节流（服务器 120ms；留 5ms 余量）
const HOLD_RATE_MS = 136;
const PAD = 16; // 背景过扫描，震屏时不露底

const P_COLORS = ['#ff5c8a', '#3ee6ff'];
const P_RGB = [
  [255, 92, 138],
  [62, 230, 255],
];
const P_NAMES = ['P1', 'P2'];

const FONT_DISPLAY =
  '"Bahnschrift", "Arial Black", "Impact", "Arial Narrow", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';
const FONT_NUM = '"Bahnschrift", "Arial Narrow", "Arial Black", Consolas, "Microsoft YaHei UI", monospace';
const FONT_UI = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Hiragino Sans GB", sans-serif';

const TAU = Math.PI * 2;

/* ============================== 小工具 ============================== */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t), 3);
const easeOutBack = (t) => {
  const x = clamp(t) - 1;
  const c1 = 1.70158;
  return 1 + (c1 + 1) * x * x * x + c1 * x * x;
};
const easeOutQuint = (t) => 1 - Math.pow(1 - clamp(t), 5);
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rgbaCache = new Map();
function rgba(hex, a) {
  const alpha = clamp(Number.isFinite(a) ? a : 1, 0, 1);
  const key = `${hex}|${alpha.toFixed(3)}`;
  const hit = rgbaCache.get(key);
  if (hit) return hit;
  let h = String(hex || '#ffffff').replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16) || 0xffffff;
  const out = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  if (rgbaCache.size > 900) rgbaCache.clear();
  rgbaCache.set(key, out);
  return out;
}
function rr(g, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  g.beginPath();
  g.moveTo(x + rad, y);
  g.arcTo(x + w, y, x + w, y + h, rad);
  g.arcTo(x + w, y + h, x, y + h, rad);
  g.arcTo(x, y + h, x, y, rad);
  g.arcTo(x, y, x + w, y, rad);
  g.closePath();
}
function starPath(g, cx, cy, spikes, outer, inner, rot = 0) {
  g.beginPath();
  for (let i = 0; i < spikes * 2; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const a = rot - Math.PI / 2 + (i * Math.PI) / spikes;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.closePath();
}
function drawSparkle(g, x, y, r, color, alpha = 1) {
  if (r <= 0.2) return;
  g.save();
  g.globalAlpha *= clamp(alpha, 0, 1);
  g.globalCompositeOperation = 'lighter';
  g.fillStyle = color;
  starPath(g, x, y, 4, r, r * 0.24, 0.3);
  g.fill();
  g.restore();
}
function isCoarsePointer() {
  try {
    return !!(window.matchMedia && (window.matchMedia('(hover: none)').matches || window.matchMedia('(pointer: coarse)').matches));
  } catch {
    return false;
  }
}

const TARGET_NORMAL = { main: '#ff6b5a', hot: '#ffe6d2', deep: '#9e2233', glow: '255,122,90' };
const TARGET_GOLD = { main: '#ffd84d', hot: '#fff6c2', deep: '#c96a12', glow: '255,216,77' };

/* ---- Season 2 新靶种 / 补给配色 ---- */
const TARGET_SHIELD = { main: '#4dd8ff', hot: '#eafcff', deep: '#1b5e9e', glow: '77,216,255' };
const TARGET_BOMB = { main: '#ff3b4a', hot: '#ffd0c8', deep: '#3a0a12', glow: '255,59,74' };
const TARGET_SPLIT = { main: '#c77dff', hot: '#fff0ff', deep: '#5a1a9e', glow: '199,125,255' };
const TARGET_MINI = { main: '#ff9de0', hot: '#fff2fb', deep: '#8a1a6a', glow: '255,157,224' };
const TARGET_BOSS = { main: '#ff5a3c', hot: '#ffe9c8', deep: '#6a0a14', glow: '255,120,70' };
const TARGET_PAL = {
  normal: TARGET_NORMAL,
  gold: TARGET_GOLD,
  shield: TARGET_SHIELD,
  bomb: TARGET_BOMB,
  split: TARGET_SPLIT,
  mini: TARGET_MINI,
  boss: TARGET_BOSS,
};
const S2_KINDS = new Set(['normal', 'gold', 'shield', 'bomb', 'split', 'mini', 'boss']);
const KIND_R = { normal: 34, gold: 44, shield: 40, bomb: 35, split: 36, mini: 21, boss: 60 };
const KIND_NAME = { normal: '普通靶', gold: '金靶', shield: '盾靶', bomb: '炸弹靶', split: '分裂靶', mini: '小靶', boss: 'BOSS' };
const PICKUP_PAL = {
  rapid: { main: '#ffd84d', hot: '#fff7cc', glow: '255,216,77', label: '连发', sub: '射速↑' },
  double: { main: '#7dffb0', hot: '#eafff2', glow: '125,255,176', label: '双倍', sub: '得分×2' },
  magnet: { main: '#8fb6ff', hot: '#eef4ff', glow: '143,182,255', label: '磁力', sub: '容错↑' },
};
const STAGE_NAMES = ['热身', '提速', 'Boss 狂潮'];
const STAGE_SHORT = ['热身', '提速', 'BOSS 狂潮'];
const S2_RATE = { click: 125, hold: 136, rapid: 74, rapidHold: 80, od: 80, odHold: 86, both: 68, bothHold: 73 };

/* ============================== 插件 ============================== */
export default {
  id: 'neon-range',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage || typeof stage.appendChild !== 'function') {
      throw new Error('neon-range: ctx.stage is required');
    }
    const mySlot = ctx.mySlot === 1 ? 1 : 0;
    const foeSlot = 1 - mySlot;
    const rawPlayers = Array.isArray(ctx.players) ? ctx.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && Number(x.slot) === slot);
      const n = p && typeof p.name === 'string' ? p.name.trim().slice(0, 16) : '';
      return n || (slot === 0 ? '玩家 1' : '玩家 2');
    });
    const coarse = isCoarsePointer();
    const startAt = num(ctx.startAt, 0);
    const nowPerf = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

    /* ------------------------------ 状态 ------------------------------ */
    const S = {
      w: 0,
      h: 0,
      dpr: 1,
      hudH: 92,
      hintH: 32,
      hasLayout: false,
      layoutDirty: true,
      L: { portrait: false, aspect: 5 / 3, fx: 0, fy: 0, fw: 0, fh: 0 },
      time: 0,
      phase: 'boot',
      hasState: false,
      snap: null,
      left: MATCH_MS,
      finalTen: false,
      ot: false,
      scores: [0, 0],
      combos: [0, 0],
      mults: [1, 1],
      targets: new Map(),
      aim: {
        x: 0,
        y: 0,
        visible: false,
        mouse: false,
        down: false,
        recoil: 0,
        lastFireAt: -10,
        touchAt: -10,
        rapidAt: -10,
        locked: false,
      },
      parts: [],
      confetti: [],
      shots: [],
      banners: null,
      goldToast: null,
      shake: 0,
      flash: null,
      over: null,
      hitMarkAt: -10,
      finalPulseAt: -10,
      goldFlashAt: -10,
      otAt: -10,
      otHitAt: -10,
      events: [],
      gun: null,
      lanterns: [],
      motes: [],
      reduced: false,
      destroyed: false,
      raf: 0,
      lastFrame: 0,
      frameErr: false,
      timers: new Set(),
      prevScoreShown: [0, 0],
      hudCache: {},
      // ---- Season 2 ----
      isS2: false,
      handshakeAt: -1,
      lastHandshakeAt: -10,
      stage: 0,
      buffs: [
        { rapid: 0, double: 0, magnet: 0 },
        { rapid: 0, double: 0, magnet: 0 },
      ],
      feverMs: [0, 0],
      charge: [0, 0],
      overdriveMs: [0, 0],
      pickups: new Map(),
      fireGapMs: S2_RATE.click,
      holdGapMs: S2_RATE.hold,
      lastOdClickAt: -10,
      bossSpawnAt: -10,
      bossDownAt: -10,
      s2Tints: { feverAt: -10, odAt: -10, stageAt: -10 },
    };

    let backdrop = null;
    let ro = null;
    let roHud = null;

    /* ------------------------------ DOM ------------------------------ */
    const root = document.createElement('div');
    root.className = 'nr';
    root.dataset.phase = 'boot';
    root.dataset.layout = 'landscape';
    root.dataset.final = '0';
    root.dataset.ot = '0';
    root.dataset.mine = String(mySlot);
    root.dataset.coarse = coarse ? '1' : '0';
    root.innerHTML = `
      <canvas class="nr__canvas" aria-hidden="true"></canvas>
      <div class="nr__crt" aria-hidden="true"></div>
      <div class="nr__edge" aria-hidden="true"></div>
      <header class="nr__hud" aria-label="对局信息">
        <div class="nr__player nr__player--p1" data-card="0">
          <div class="nr__name"><span class="nr__tag">P1</span><span class="nr__pname" data-name="0"></span><span class="nr__you" data-you="0">YOU</span></div>
          <div class="nr__score" data-score="0">0</div>
          <div class="nr__combo" data-combo-chip="0" aria-label="连击"><span class="nr__combo-label">连击</span><b data-combo="0">0</b><em class="nr__mult" data-mult="0">×1.0</em></div>
          <div class="nr__status" data-status="0" aria-hidden="true">
            <span class="nr__buff nr__buff--rapid" data-buff="0-rapid">连发</span>
            <span class="nr__buff nr__buff--double" data-buff="0-double">双倍</span>
            <span class="nr__buff nr__buff--magnet" data-buff="0-magnet">磁力</span>
            <span class="nr__buff nr__buff--fever" data-buff="0-fever">FEVER</span>
            <span class="nr__buff nr__buff--od" data-buff="0-od">超载</span>
          </div>
        </div>
        <div class="nr__clock" data-clock>
          <div class="nr__clock-label" data-clock-label>剩余时间</div>
          <div class="nr__clock-time"><span data-time>60</span><small>s</small></div>
          <div class="nr__clock-bar" aria-hidden="true"><i data-bar></i></div>
          <div class="nr__clock-tag" data-phase-tag>60 秒 · 同分金靶加时</div>
          <div class="nr__stages" data-stages aria-label="比赛阶段">
            <span data-stage-dot="0">热身</span>
            <span data-stage-dot="1">提速</span>
            <span data-stage-dot="2">BOSS</span>
          </div>
        </div>
        <div class="nr__player nr__player--p2" data-card="1">
          <div class="nr__name"><span class="nr__tag">P2</span><span class="nr__pname" data-name="1"></span><span class="nr__you" data-you="1">YOU</span></div>
          <div class="nr__score" data-score="1">0</div>
          <div class="nr__combo" data-combo-chip="1" aria-label="连击"><span class="nr__combo-label">连击</span><b data-combo="1">0</b><em class="nr__mult" data-mult="1">×1.0</em></div>
          <div class="nr__status" data-status="1" aria-hidden="true">
            <span class="nr__buff nr__buff--rapid" data-buff="1-rapid">连发</span>
            <span class="nr__buff nr__buff--double" data-buff="1-double">双倍</span>
            <span class="nr__buff nr__buff--magnet" data-buff="1-magnet">磁力</span>
            <span class="nr__buff nr__buff--fever" data-buff="1-fever">FEVER</span>
            <span class="nr__buff nr__buff--od" data-buff="1-od">超载</span>
          </div>
        </div>
      </header>
      <div class="nr__hint" data-hint>
        <span class="nr__hint-main" data-hint-main></span>
        <span class="nr__hint-rule" data-hint-rule>连击倍率 = 1 + 连击 × 0.1（上限 ×2.0）· 空枪断连击 · 金靶 +30</span>
      </div>
      <button class="nr__od" data-od type="button" aria-label="超载技能，充能满后触发">
        <i class="nr__od-ring" aria-hidden="true"></i>
        <span class="nr__od-main">超载</span>
        <small class="nr__od-sub" data-od-sub>充能 0%</small>
      </button>
      <div class="nr__sr" role="status" aria-live="polite"></div>
    `;
    stage.appendChild(root);

    const el = {
      canvas: root.querySelector('.nr__canvas'),
      hud: root.querySelector('.nr__hud'),
      hint: root.querySelector('.nr__hint'),
      hintMain: root.querySelector('[data-hint-main]'),
      hintRule: root.querySelector('[data-hint-rule]'),
      clock: root.querySelector('[data-clock]'),
      label: root.querySelector('[data-clock-label]'),
      tag: root.querySelector('[data-phase-tag]'),
      time: root.querySelector('[data-time]'),
      bar: root.querySelector('[data-bar]'),
      live: root.querySelector('.nr__sr'),
      cards: [root.querySelector('[data-card="0"]'), root.querySelector('[data-card="1"]')],
      names: [root.querySelector('[data-name="0"]'), root.querySelector('[data-name="1"]')],
      yous: [root.querySelector('[data-you="0"]'), root.querySelector('[data-you="1"]')],
      scores: [root.querySelector('[data-score="0"]'), root.querySelector('[data-score="1"]')],
      combos: [root.querySelector('[data-combo="0"]'), root.querySelector('[data-combo="1"]')],
      mults: [root.querySelector('[data-mult="0"]'), root.querySelector('[data-mult="1"]')],
      chips: [root.querySelector('[data-combo-chip="0"]'), root.querySelector('[data-combo-chip="1"]')],
      status: [root.querySelector('[data-status="0"]'), root.querySelector('[data-status="1"]')],
      buffs: [0, 1].map((slot) => ({
        rapid: root.querySelector(`[data-buff="${slot}-rapid"]`),
        double: root.querySelector(`[data-buff="${slot}-double"]`),
        magnet: root.querySelector(`[data-buff="${slot}-magnet"]`),
        fever: root.querySelector(`[data-buff="${slot}-fever"]`),
        od: root.querySelector(`[data-buff="${slot}-od"]`),
      })),
      stages: root.querySelector('[data-stages]'),
      stageDots: [
        root.querySelector('[data-stage-dot="0"]'),
        root.querySelector('[data-stage-dot="1"]'),
        root.querySelector('[data-stage-dot="2"]'),
      ],
      od: root.querySelector('[data-od]'),
      odSub: root.querySelector('[data-od-sub]'),
    };
    const cvs = el.canvas;
    const g = cvs.getContext('2d');

    for (const slot of [0, 1]) {
      el.names[slot].textContent = names[slot];
      el.names[slot].title = names[slot];
      el.cards[slot].style.setProperty('--pc', P_COLORS[slot]);
      el.cards[slot].style.setProperty('--pc-soft', rgba(P_COLORS[slot], 0.42));
      el.cards[slot].style.setProperty('--pc-faint', rgba(P_COLORS[slot], 0.16));
      el.cards[slot].classList.toggle('is-me', slot === mySlot);
      el.yous[slot].hidden = slot !== mySlot;
    }
    el.hintMain.textContent = coarse
      ? '点按光靶开火 · 点空白处也算开枪'
      : '鼠标瞄准 · 左键开火（可按住连发）';
    if (el.od) el.od.hidden = true;

    // CSS 兜底：若 App 没注入样式（例如独立预览），自己补一份
    try {
      if (!document.querySelector('link[href*="games/neon-range.css"]')) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = '/css/games/neon-range.css';
        link.dataset.nrCss = '1';
        document.head.appendChild(link);
      }
    } catch {
      /* ignore */
    }
    try {
      S.reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      S.reduced = false;
    }

    /* ------------------------------ 音频 ------------------------------ */
    function sfx(name, opts) {
      if (S.destroyed) return;
      try {
        if (audio && typeof audio.sfx === 'function') audio.sfx(name, opts || {});
      } catch {
        /* 音频失败不影响游戏 */
      }
    }
    function unlockAudio() {
      try {
        if (audio && typeof audio.unlock === 'function') audio.unlock();
      } catch {
        /* ignore */
      }
    }
    try {
      if (audio && typeof audio.startMusic === 'function') audio.startMusic('ink');
    } catch {
      /* ignore */
    }
    const panFor = (slot) => (slot === 1 ? 0.5 : -0.5);

    function announce(text) {
      if (!text || S.destroyed) return;
      try {
        if (el.live.textContent !== text) el.live.textContent = text;
      } catch {
        /* ignore */
      }
    }

    /* ------------------------------ Season 2：握手 / 超载技能 / 提示 ------------------------------ */
    function applyHintMode() {
      if (S.destroyed) return;
      if (S.isS2) {
        el.hintMain.textContent = coarse
          ? '点按光靶/补给开火 · 躲开炸弹靶 · 点右下「超载」'
          : '鼠标瞄准 · 左键开火/按住连发 · 空格 超载';
        el.hintRule.textContent = '盾靶打 2 次 · 炸弹靶别打(-12) · 补给：连发/双倍/磁力 · 15 连击 FEVER';
        if (el.od) el.od.hidden = false;
      } else {
        el.hintMain.textContent = coarse
          ? '点按光靶开火 · 点空白处也算开枪'
          : '鼠标瞄准 · 左键开火（可按住连发）';
        el.hintRule.textContent = '连击倍率 = 1 + 连击 × 0.1（上限 ×2.0）· 空枪断连击 · 金靶 +30';
        if (el.od) el.od.hidden = true;
      }
      S.layoutDirty = true;
    }

    // S2 模式握手：服务器在开局 1.5s 内、双方未开火时接受；首帧 state 后立即发，之后每 120ms 重试直到快照确认 v2
    function sendHandshake(force) {
      if (S.isS2 || S.destroyed || S.over) return;
      const now = S.time;
      if (S.handshakeAt < 0) S.handshakeAt = now;
      if (!force && now - S.lastHandshakeAt < 0.12) return;
      if (now - S.handshakeAt > 1.08) return;
      S.lastHandshakeAt = now;
      try {
        ctx.net?.sendInput?.({ type: 'mode', mode: 's2' });
      } catch {
        /* ignore */
      }
    }

    function refreshFireGaps() {
      if (!S.isS2) {
        S.fireGapMs = S2_RATE.click;
        S.holdGapMs = S2_RATE.hold;
        return;
      }
      const b = S.buffs[mySlot] || S.buffs[0];
      const rapid = (b.rapid || 0) > 0;
      const od = (S.overdriveMs[mySlot] || 0) > 0;
      if (rapid && od) {
        S.fireGapMs = S2_RATE.both;
        S.holdGapMs = S2_RATE.bothHold;
      } else if (rapid) {
        S.fireGapMs = S2_RATE.rapid;
        S.holdGapMs = S2_RATE.rapidHold;
      } else if (od) {
        S.fireGapMs = S2_RATE.od;
        S.holdGapMs = S2_RATE.odHold;
      } else {
        S.fireGapMs = S2_RATE.click;
        S.holdGapMs = S2_RATE.hold;
      }
    }

    // 主动技能「超载」：充能 100 后触发；是否生效由服务器快照/事件确认
    function activateOverdrive() {
      if (S.destroyed || !S.isS2 || S.over) return;
      if (S.phase !== 'playing' && S.phase !== 'overtime') return;
      const ready = (S.charge[mySlot] || 0) >= 100 && (S.overdriveMs[mySlot] || 0) <= 0;
      if (!ready) {
        S.lastOdClickAt = S.time;
        S.aim.rapidAt = S.time;
        sfx('ui-error', { gain: 0.16, rate: 1.3 });
        return;
      }
      if (S.time - S.lastOdClickAt < 0.2) return;
      S.lastOdClickAt = S.time;
      try {
        ctx.net?.sendInput?.({ type: 'activate', skill: 'overdrive' });
      } catch {
        /* ignore */
      }
      if (!S.reduced) addShake(1.4);
    }

    function onKeyDown(e) {
      if (S.destroyed || S.over || !S.isS2) return;
      if (e.repeat) return;
      const tgt = e.target;
      const tag = tgt && tgt.tagName ? String(tgt.tagName).toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (tgt && tgt.isContentEditable)) return;
      if (e.code === 'Space' || e.key === ' ' || e.code === 'KeyE' || e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        unlockAudio();
        activateOverdrive();
      }
    }

    /* ------------------------------ 布局 ------------------------------ */
    function computeLayout(w, h, hudH, hintH) {
      const ratio = w / Math.max(1, h);
      const portrait = ratio < 1.08;
      const aspect = ratio < 0.72 ? 1.0 : ratio < 1.25 ? 4 / 3 : 5 / 3;
      const padX = portrait ? 10 : Math.max(18, Math.round(w * 0.02));
      const top = hudH + (portrait ? 6 : 8);
      const hintBottom = h - hintH - (portrait ? 8 : 6);
      // S2 超载按钮停靠区：靶场底边必须高于按钮顶边，避免光靶被技能按钮遮住点不到
      const odDock = portrait ? 68 : h <= 460 ? 58 : 78;
      const bottom = Math.min(hintBottom, h - odDock);
      const availW = Math.max(160, w - padX * 2);
      const availH = Math.max(120, bottom - top);
      let fw = Math.min(availW, availH * aspect, portrait ? 720 : 1240);
      if (ratio < 0.72) fw = Math.min(fw, w - 16);
      fw = Math.max(120, fw);
      const fh = fw / aspect;
      const fx = Math.round((w - fw) / 2);
      const fy = Math.round(top + Math.max(2, (availH - fh) * (portrait ? 0.34 : 0.5)));
      return { portrait, aspect, fx, fy, fw, fh, ratio };
    }

    function parseLayout(L) {
      S.L = L;
    }

    function screenFromLogical(lx, ly) {
      return { x: S.L.fx + (lx / W) * S.L.fw, y: S.L.fy + (ly / H) * S.L.fh };
    }
    function rxOf(r) {
      return (r / W) * S.L.fw;
    }
    function ryOf(r) {
      return (r / H) * S.L.fh;
    }
    function fieldCenter() {
      return { x: S.L.fx + S.L.fw / 2, y: S.L.fy + S.L.fh / 2 };
    }

    function resize() {
      if (S.destroyed) return;
      const rect = root.getBoundingClientRect();
      const w = Math.max(260, Math.round(rect.width || stage.clientWidth || 960));
      const h = Math.max(220, Math.round(rect.height || stage.clientHeight || 540));
      let dpr = 1;
      try {
        dpr = clamp(window.devicePixelRatio || 1, 1, 2);
      } catch {
        dpr = 1;
      }
      let hudH = 92;
      let hintH = 32;
      try {
        if (el.hud) hudH = clamp(Math.round(el.hud.getBoundingClientRect().bottom - rect.top), 44, 200);
        if (el.hint) hintH = clamp(Math.round(rect.bottom - el.hint.getBoundingClientRect().top), 20, 100);
      } catch {
        /* ignore */
      }
      const L = computeLayout(w, h, hudH, hintH);
      const changed =
        !S.hasLayout ||
        w !== S.w ||
        h !== S.h ||
        dpr !== S.dpr ||
        L.fx !== S.L.fx ||
        L.fy !== S.L.fy ||
        L.fw !== S.L.fw ||
        L.fh !== S.L.fh ||
        hudH !== S.hudH ||
        hintH !== S.hintH;
      if (!changed) {
        S.layoutDirty = false;
        return;
      }
      S.w = w;
      S.h = h;
      S.dpr = dpr;
      S.hudH = hudH;
      S.hintH = hintH;
      parseLayout(L);
      S.hasLayout = true;
      cvs.width = Math.max(2, Math.round(w * dpr));
      cvs.height = Math.max(2, Math.round(h * dpr));
      root.dataset.layout = L.portrait ? 'portrait' : 'landscape';
      if (!S.aim.visible) {
        S.aim.x = L.fx + L.fw / 2;
        S.aim.y = L.fy + L.fh / 2;
      } else {
        S.aim.x = clamp(S.aim.x, L.fx, L.fx + L.fw);
        S.aim.y = clamp(S.aim.y, L.fy, L.fy + L.fh);
      }
      buildBackdrop();
      buildLanterns();
      buildMotes();
      S.gun = computeGun();
      S.layoutDirty = false;
    }

    /* ------------------------------ 背景：夜空 / 天际线 / 摊位 / 招牌 ------------------------------ */
    function paintSkyline(bg, w, h, rnd) {
      const baseY = Math.round(h * 0.8);
      let x = -24;
      let guard = 0;
      while (x < w + 24 && guard < 60) {
        guard += 1;
        const bw = 34 + rnd() * 68;
        const bh = Math.min(h * 0.36, 70 + rnd() * h * 0.26);
        const top = baseY - bh;
        bg.fillStyle = '#0c081c';
        bg.fillRect(x, top, bw, h - top + 2);
        // 屋顶受光
        bg.fillStyle = 'rgba(255,150,110,.16)';
        bg.fillRect(x, top, bw, 1.5);
        bg.fillStyle = 'rgba(7,5,16,.65)';
        bg.fillRect(x + bw - 3, top, 3, bh);
        // 窗
        const cols = Math.max(1, Math.floor((bw - 8) / 11));
        const rows = Math.max(1, Math.floor((bh - 12) / 14));
        for (let r = 0; r < rows; r += 1) {
          for (let c = 0; c < cols; c += 1) {
            if (rnd() > 0.42) continue;
            const warm = rnd() < 0.72;
            bg.fillStyle = warm ? `rgba(255,196,112,${0.3 + rnd() * 0.4})` : `rgba(62,230,255,${0.22 + rnd() * 0.24})`;
            bg.fillRect(x + 6 + c * 11, top + 8 + r * 14, 5, 7);
          }
        }
        // 屋顶小招牌
        if (rnd() < 0.4 && bw > 48) {
          const label = ['夜市', '电玩', 'OPEN', '24H', '靶', 'NEON'][Math.floor(rnd() * 6)];
          const col = rnd() < 0.5 ? '#ff8a6b' : '#3ee6ff';
          bg.save();
          bg.font = `900 ${Math.max(9, Math.min(15, bw * 0.24))}px ${label.length > 2 ? FONT_DISPLAY : FONT_UI}`;
          bg.textAlign = 'center';
          bg.textBaseline = 'middle';
          bg.shadowColor = rgba(col, 0.9);
          bg.shadowBlur = 9;
          bg.fillStyle = rgba(col, 0.92);
          bg.fillText(label, x + bw / 2, top - 10);
          bg.restore();
        }
        x += bw + 5 + rnd() * 12;
      }
    }

    function paintStalls(bg, w, h, rnd) {
      const n = Math.max(3, Math.round(w / (w < 600 ? 190 : 270)));
      for (let i = 0; i < n; i += 1) {
        const cx = (i + 0.5) * (w / n) + (rnd() - 0.5) * 24;
        const sw = Math.min(210, (w / n) * 1.06);
        const top = h - Math.min(96, Math.max(66, h * 0.135));
        const x = cx - sw / 2;
        // 暖光
        bg.save();
        bg.globalCompositeOperation = 'lighter';
        const glow = bg.createRadialGradient(cx, top + 26, 4, cx, top + 26, sw * 0.75);
        glow.addColorStop(0, 'rgba(255,170,90,.28)');
        glow.addColorStop(0.5, 'rgba(255,110,70,.10)');
        glow.addColorStop(1, 'rgba(0,0,0,0)');
        bg.fillStyle = glow;
        bg.fillRect(x - sw * 0.3, top - 30, sw * 1.6, h - top + 40);
        bg.restore();
        // 摊位主体
        bg.fillStyle = '#170d24';
        bg.fillRect(x + sw * 0.06, top + 28, sw * 0.88, h - top);
        // 条纹雨棚
        const stripes = 9;
        const awnH = 30;
        for (let s = 0; s < stripes; s += 1) {
          const sx = x + (sw * s) / stripes;
          const swi = sw / stripes;
          bg.fillStyle = s % 2 === 0 ? 'rgba(190,60,68,.62)' : 'rgba(255,226,190,.42)';
          bg.beginPath();
          bg.moveTo(sx, top + 6);
          bg.lineTo(sx + swi, top + 6);
          bg.lineTo(sx + swi + 2, top + awnH);
          bg.quadraticCurveTo(sx + swi * 0.5 + 2, top + awnH + 10, sx + 2, top + awnH);
          bg.closePath();
          bg.fill();
        }
        // 棚顶横梁
        bg.fillStyle = '#28123a';
        bg.fillRect(x - 4, top + 2, sw + 8, 6);
        bg.fillStyle = 'rgba(255,200,130,.35)';
        bg.fillRect(x - 4, top + 2, sw + 8, 1.4);
        // 立柱
        bg.fillStyle = '#0c0718';
        bg.fillRect(x + 4, top + 28, 5, h - top);
        bg.fillRect(x + sw - 9, top + 28, 5, h - top);
        // 棚下灯泡
        for (let b = 0; b < stripes; b += 1) {
          const bx = x + (sw * (b + 0.5)) / stripes;
          const by = top + awnH + 9;
          bg.save();
          bg.globalCompositeOperation = 'lighter';
          const gl = bg.createRadialGradient(bx, by, 0, bx, by, 13);
          gl.addColorStop(0, 'rgba(255,226,170,.8)');
          gl.addColorStop(0.4, 'rgba(255,170,90,.32)');
          gl.addColorStop(1, 'rgba(0,0,0,0)');
          bg.fillStyle = gl;
          bg.beginPath();
          bg.arc(bx, by, 13, 0, TAU);
          bg.fill();
          bg.restore();
          bg.fillStyle = '#fff1cf';
          bg.beginPath();
          bg.arc(bx, by, 2, 0, TAU);
          bg.fill();
        }
        // 摊位里的小灯牌
        if (rnd() < 0.7) {
          const text = ['烤串', '糖水', '关东煮', '套圈', '冰粉'][Math.floor(rnd() * 5)];
          bg.save();
          bg.font = `800 ${Math.max(10, sw * 0.075)}px ${FONT_UI}`;
          bg.textAlign = 'center';
          bg.textBaseline = 'middle';
          bg.fillStyle = 'rgba(255,214,160,.5)';
          bg.shadowColor = 'rgba(255,140,80,.8)';
          bg.shadowBlur = 8;
          bg.fillText(text, cx, top + awnH + 38);
          bg.restore();
        }
      }
    }

    function paintLightStrings(bg, w, h, rnd) {
      // 顶部与摊位上方各拉一条小灯串（静态）
      const lines = [
        { y: Math.max(20, h * 0.045), sag: Math.min(46, h * 0.08), n: Math.max(12, Math.round(w / 78)) },
        { y: h - Math.min(94, Math.max(66, h * 0.135)) - 4, sag: 14, n: Math.max(8, Math.round(w / 96)) },
      ];
      for (const ln of lines) {
        bg.save();
        bg.strokeStyle = 'rgba(10,7,22,.8)';
        bg.lineWidth = 1.4;
        bg.beginPath();
        bg.moveTo(-10, ln.y);
        bg.quadraticCurveTo(w / 2, ln.y + ln.sag * 2, w + 10, ln.y);
        bg.stroke();
        for (let i = 0; i < ln.n; i += 1) {
          const t = (i + 0.5) / ln.n;
          const x = t * w;
          const y = ln.y + Math.sin(t * Math.PI) * ln.sag * 1.0;
          const col = ['#ffd84d', '#ff8a6b', '#3ee6ff', '#ff5c8a'][i % 4];
          bg.save();
          bg.globalCompositeOperation = 'lighter';
          const gl = bg.createRadialGradient(x, y + 4, 0, x, y + 4, 10);
          gl.addColorStop(0, rgba(col, 0.85));
          gl.addColorStop(0.35, rgba(col, 0.3));
          gl.addColorStop(1, rgba(col, 0));
          bg.fillStyle = gl;
          bg.beginPath();
          bg.arc(x, y + 4, 10, 0, TAU);
          bg.fill();
          bg.restore();
          bg.fillStyle = '#fff7e6';
          bg.beginPath();
          bg.arc(x, y + 4, 1.7, 0, TAU);
          bg.fill();
        }
        bg.restore();
      }
      void rnd;
    }

    function paintSideSigns(bg, w, h) {
      const L = S.L;
      const marginL = L.fx;
      const marginR = w - (L.fx + L.fw);
      const drawSign = (x, y, bw, bh, chars, color, sub) => {
        bg.save();
        bg.shadowColor = rgba(color, 0.85);
        bg.shadowBlur = 18;
        bg.fillStyle = 'rgba(8,6,20,.86)';
        rr(bg, x, y, bw, bh, 9);
        bg.fill();
        bg.shadowBlur = 0;
        bg.strokeStyle = rgba(color, 0.92);
        bg.lineWidth = 2;
        rr(bg, x, y, bw, bh, 9);
        bg.stroke();
        bg.strokeStyle = rgba(color, 0.35);
        bg.lineWidth = 1;
        rr(bg, x + 4, y + 4, bw - 8, bh - 8, 6);
        bg.stroke();
        bg.textAlign = 'center';
        bg.textBaseline = 'middle';
        const fs = Math.min(bw * 0.66, (bh - 28) / chars.length * 0.82);
        bg.font = `900 ${fs}px ${FONT_UI}`;
        bg.fillStyle = '#fff4e6';
        bg.shadowColor = rgba(color, 0.95);
        bg.shadowBlur = 14;
        chars.forEach((ch, i) => {
          bg.fillText(ch, x + bw / 2, y + 16 + (i + 0.5) * ((bh - 30) / chars.length));
        });
        if (sub) {
          bg.shadowBlur = 0;
          bg.font = `800 ${Math.max(8, bw * 0.2)}px ${FONT_DISPLAY}`;
          bg.fillStyle = rgba('#ffd84d', 0.92);
          bg.fillText(sub, x + bw / 2, y + bh - 10);
        }
        bg.restore();
      };
      if (marginL > 84) {
        const bw = clamp(marginL * 0.3, 26, 46);
        const bh = bw * 2.9;
        drawSign(Math.max(10, marginL * 0.24), L.fy + L.fh * 0.1, bw, bh, ['夜', '市'], '#ff7a6b', '24H');
        if (marginL > 130) {
          drawSign(Math.max(10, marginL * 0.24), L.fy + L.fh * 0.62, bw, bw * 2.0, ['靶', '场'], '#ffd84d', null);
        }
      }
      if (marginR > 84) {
        const bw = clamp(marginR * 0.3, 26, 46);
        const bh = bw * 2.9;
        drawSign(w - Math.max(10, marginR * 0.24) - bw, L.fy + L.fh * 0.12, bw, bh, ['霓', '虹'], '#3ee6ff', 'OPEN');
        if (marginR > 130) {
          drawSign(w - Math.max(10, marginR * 0.24) - bw, L.fy + L.fh * 0.64, bw, bw * 2.0, ['电', '玩'], '#ff5c8a', null);
        }
      }
      // 竖屏：底部留白处放一行小霓虹字
      if (L.portrait) {
        bg.save();
        bg.font = `800 ${Math.max(9, Math.round(w * 0.026))}px ${FONT_UI}`;
        bg.textAlign = 'center';
        bg.textBaseline = 'middle';
        bg.fillStyle = 'rgba(255,244,230,.32)';
        const y = h - S.hintH - 14;
        if (y > L.fy + L.fh + 44) {
          bg.fillText('N E O N   N I G H T   M A R K E T  ·  霓 虹 夜 市', w / 2, y);
        }
        bg.restore();
      }
    }

    function drawPlaque(bg, fx, fy, fw, fh) {
      const pw = clamp(fw * 0.46, 168, 410);
      const ph = clamp(fh * 0.1, 34, 48);
      const px = fx + fw / 2 - pw / 2;
      const py = fy - ph * 0.56;
      bg.save();
      bg.shadowColor = 'rgba(255,120,110,.55)';
      bg.shadowBlur = 20;
      bg.fillStyle = '#0a0719';
      rr(bg, px, py, pw, ph, ph * 0.34);
      bg.fill();
      bg.restore();
      const grad = bg.createLinearGradient(px, 0, px + pw, 0);
      grad.addColorStop(0, '#ff5c8a');
      grad.addColorStop(0.3, '#ff9a6b');
      grad.addColorStop(0.5, '#ffe7b8');
      grad.addColorStop(0.72, '#a9f4ff');
      grad.addColorStop(1, '#3ee6ff');
      bg.strokeStyle = grad;
      bg.lineWidth = 2;
      rr(bg, px, py, pw, ph, ph * 0.34);
      bg.stroke();
      // 跑马灯
      const bulbs = Math.max(7, Math.floor(pw / 30));
      for (let i = 0; i < bulbs; i += 1) {
        const bx = px + 16 + (i / (bulbs - 1)) * (pw - 32);
        const by = py + 5;
        bg.fillStyle = i % 2 === 0 ? '#ffd84d' : '#ff8a6b';
        bg.beginPath();
        bg.arc(bx, by, 2, 0, TAU);
        bg.fill();
      }
      bg.textAlign = 'center';
      bg.textBaseline = 'middle';
      bg.font = `900 italic ${Math.round(ph * 0.46)}px ${FONT_DISPLAY}`;
      bg.shadowColor = 'rgba(255,130,110,.8)';
      bg.shadowBlur = 10;
      bg.fillStyle = '#fff4e6';
      bg.fillText('NEON RANGE', px + pw / 2, py + ph * 0.45);
      bg.shadowBlur = 0;
      bg.font = `700 ${Math.max(8, Math.round(ph * 0.19))}px ${FONT_UI}`;
      bg.fillStyle = 'rgba(255,216,77,.92)';
      bg.fillText('霓 虹 靶 场  ·  6 0 s', px + pw / 2, py + ph * 0.83);
      bg.restore();
    }

    function paintFieldBoard(bg, w, h) {
      const { fx, fy, fw, fh } = S.L;
      // 场地外溢的光
      bg.save();
      bg.globalCompositeOperation = 'lighter';
      const halo = bg.createRadialGradient(fx + fw / 2, fy + fh / 2, Math.min(fw, fh) * 0.2, fx + fw / 2, fy + fh / 2, Math.max(fw, fh) * 0.85);
      halo.addColorStop(0, 'rgba(255,110,120,.13)');
      halo.addColorStop(0.6, 'rgba(150,80,210,.06)');
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      bg.fillStyle = halo;
      bg.fillRect(0, 0, w, h);
      bg.restore();

      // 外框光晕底
      bg.save();
      bg.shadowColor = 'rgba(255,110,110,.6)';
      bg.shadowBlur = 26;
      bg.fillStyle = '#080617';
      rr(bg, fx - 9, fy - 9, fw + 18, fh + 18, 20);
      bg.fill();
      bg.restore();

      // 内场
      bg.save();
      rr(bg, fx, fy, fw, fh, 12);
      bg.clip();
      const floor = bg.createLinearGradient(0, fy, 0, fy + fh);
      floor.addColorStop(0, '#0c0824');
      floor.addColorStop(0.5, '#0d0827');
      floor.addColorStop(1, '#180b2f');
      bg.fillStyle = floor;
      bg.fillRect(fx, fy, fw, fh);

      // 中央柔光
      const c = { x: fx + fw / 2, y: fy + fh * 0.48 };
      let rad = bg.createRadialGradient(c.x, c.y, 0, c.x, c.y, Math.max(fw, fh) * 0.56);
      rad.addColorStop(0, 'rgba(255,120,120,.11)');
      rad.addColorStop(0.5, 'rgba(140,90,255,.06)');
      rad.addColorStop(1, 'rgba(0,0,0,0)');
      bg.fillStyle = rad;
      bg.fillRect(fx, fy, fw, fh);

      // 两侧玩家色氛围
      let lg = bg.createLinearGradient(fx, 0, fx + fw * 0.3, 0);
      lg.addColorStop(0, 'rgba(255,92,138,.16)');
      lg.addColorStop(1, 'rgba(255,92,138,0)');
      bg.fillStyle = lg;
      bg.fillRect(fx, fy, fw * 0.3, fh);
      lg = bg.createLinearGradient(fx + fw, 0, fx + fw * 0.7, 0);
      lg.addColorStop(0, 'rgba(62,230,255,.14)');
      lg.addColorStop(1, 'rgba(62,230,255,0)');
      bg.fillStyle = lg;
      bg.fillRect(fx + fw * 0.7, fy, fw * 0.3, fh);

      // 雷达环
      for (const k of [0.16, 0.3, 0.44, 0.58, 0.72]) {
        bg.strokeStyle = `rgba(255,244,230,${0.06 - k * 0.045})`;
        bg.lineWidth = 1;
        bg.beginPath();
        bg.ellipse(fx + fw / 2, fy + fh / 2, fw * k * 1.05, fh * k * 1.05, 0, 0, TAU);
        bg.stroke();
      }
      // 透视地板网格
      const yH = fy + fh * 0.42;
      for (let i = 1; i <= 7; i += 1) {
        const t = i / 7;
        const yy = yH + (fy + fh - yH) * Math.pow(t, 1.75);
        bg.strokeStyle = `rgba(120,220,255,${0.07 + 0.05 * t})`;
        bg.lineWidth = 1 + t * 0.7;
        bg.beginPath();
        bg.moveTo(fx, yy);
        bg.lineTo(fx + fw, yy);
        bg.stroke();
      }
      for (let k = -5; k <= 5; k += 1) {
        const xTop = fx + fw / 2 + k * fw * 0.052;
        const xBot = fx + fw / 2 + k * fw * 0.34;
        const grad = bg.createLinearGradient(0, yH, 0, fy + fh);
        grad.addColorStop(0, 'rgba(255,120,120,0)');
        grad.addColorStop(0.35, 'rgba(255,120,130,.10)');
        grad.addColorStop(1, 'rgba(120,220,255,.12)');
        bg.strokeStyle = grad;
        bg.lineWidth = 1;
        bg.beginPath();
        bg.moveTo(xTop, yH);
        bg.lineTo(xBot, fy + fh);
        bg.stroke();
      }
      // 地平线亮线
      bg.strokeStyle = 'rgba(255,190,160,.22)';
      bg.lineWidth = 1.2;
      bg.beginPath();
      bg.moveTo(fx, yH);
      bg.lineTo(fx + fw, yH);
      bg.stroke();
      // 四角刻度
      bg.strokeStyle = 'rgba(255,244,230,.2)';
      bg.lineWidth = 1.4;
      const pad = 14;
      for (const [sx, sy] of [
        [fx + pad, fy + pad],
        [fx + fw - pad, fy + pad],
        [fx + pad, fy + fh - pad],
        [fx + fw - pad, fy + fh - pad],
      ]) {
        bg.beginPath();
        bg.moveTo(sx - 7, sy);
        bg.lineTo(sx + 7, sy);
        bg.moveTo(sx, sy - 7);
        bg.lineTo(sx, sy + 7);
        bg.stroke();
      }
      bg.restore();

      // 内描边
      bg.strokeStyle = 'rgba(255,244,230,.22)';
      bg.lineWidth = 1;
      rr(bg, fx + 2.5, fy + 2.5, fw - 5, fh - 5, 10);
      bg.stroke();

      // 渐变霓虹边框
      const fg = bg.createLinearGradient(fx, 0, fx + fw, 0);
      fg.addColorStop(0, '#ff5c8a');
      fg.addColorStop(0.28, '#ff8a6b');
      fg.addColorStop(0.5, '#ffe7b8');
      fg.addColorStop(0.72, '#a9f4ff');
      fg.addColorStop(1, '#3ee6ff');
      bg.save();
      bg.shadowColor = 'rgba(255,140,120,.55)';
      bg.shadowBlur = 14;
      bg.strokeStyle = fg;
      bg.lineWidth = 2.6;
      rr(bg, fx - 5, fy - 5, fw + 10, fh + 10, 17);
      bg.stroke();
      bg.restore();

      // 四角金色角标
      bg.save();
      bg.strokeStyle = '#ffd84d';
      bg.shadowColor = 'rgba(255,216,77,.9)';
      bg.shadowBlur = 8;
      bg.lineWidth = 3;
      bg.lineCap = 'round';
      const arm = clamp(Math.min(fw, fh) * 0.035, 12, 22);
      const corners = [
        [fx - 5, fy - 5, 1, 1],
        [fx + fw + 5, fy - 5, -1, 1],
        [fx - 5, fy + fh + 5, 1, -1],
        [fx + fw + 5, fy + fh + 5, -1, -1],
      ];
      for (const [cx, cy, dx, dy] of corners) {
        bg.beginPath();
        bg.moveTo(cx + dx * arm, cy);
        bg.lineTo(cx, cy);
        bg.lineTo(cx, cy + dy * arm);
        bg.stroke();
      }
      bg.restore();

      drawPlaque(bg, fx, fy, fw, fh);
    }

    function buildBackdrop() {
      if (!S.w || !S.h) return;
      const dpr = S.dpr;
      const c = document.createElement('canvas');
      c.width = Math.max(2, Math.round((S.w + PAD * 2) * dpr));
      c.height = Math.max(2, Math.round((S.h + PAD * 2) * dpr));
      const bg = c.getContext('2d');
      bg.setTransform(dpr, 0, 0, dpr, PAD * dpr, PAD * dpr);
      const w = S.w;
      const h = S.h;
      const rnd = makeRng(0x9e0a11);

      // 夜空
      const sky = bg.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#050410');
      sky.addColorStop(0.38, '#0c0822');
      sky.addColorStop(0.72, '#1a0e33');
      sky.addColorStop(1, '#2a1235');
      bg.fillStyle = sky;
      bg.fillRect(0, 0, w, h);

      let rad = bg.createRadialGradient(w * 0.07, h * 0.1, 0, w * 0.07, h * 0.1, Math.max(w, h) * 0.55);
      rad.addColorStop(0, 'rgba(255,92,138,.2)');
      rad.addColorStop(0.55, 'rgba(170,60,160,.07)');
      rad.addColorStop(1, 'rgba(0,0,0,0)');
      bg.fillStyle = rad;
      bg.fillRect(0, 0, w, h);
      rad = bg.createRadialGradient(w * 0.93, h * 0.12, 0, w * 0.93, h * 0.12, Math.max(w, h) * 0.55);
      rad.addColorStop(0, 'rgba(62,230,255,.15)');
      rad.addColorStop(0.55, 'rgba(70,90,220,.06)');
      rad.addColorStop(1, 'rgba(0,0,0,0)');
      bg.fillStyle = rad;
      bg.fillRect(0, 0, w, h);

      // 星星
      const starN = Math.round((w * h) / 8500);
      for (let i = 0; i < starN; i += 1) {
        const sx = rnd() * w;
        const sy = rnd() * rnd() * h * 0.72;
        const sr = 0.5 + rnd() * 1.3;
        const sa = 0.14 + rnd() * 0.5 * (1 - sy / (h * 0.75));
        bg.fillStyle = `rgba(255,240,220,${sa})`;
        bg.beginPath();
        bg.arc(sx, sy, sr, 0, TAU);
        bg.fill();
      }
      for (let i = 0; i < 6; i += 1) {
        drawSparkle(bg, rnd() * w, rnd() * h * 0.4, 2.4 + rnd() * 3.4, '#fff4e6', 0.55);
      }

      paintSkyline(bg, w, h, rnd);
      paintStalls(bg, w, h, rnd);
      paintLightStrings(bg, w, h, rnd);
      paintSideSigns(bg, w, h);
      paintFieldBoard(bg, w, h);

      backdrop = c;
    }

    /* ------------------------------ 灯笼 / 光尘 ------------------------------ */
    const lanternSprites = new Map();
    function getLanternSprite(color) {
      let sp = lanternSprites.get(color);
      if (sp) return sp;
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 320;
      const lg = c.getContext('2d');
      const cx = 128;
      const cy = 140;
      const r = 42;
      // 光晕
      lg.save();
      lg.globalCompositeOperation = 'lighter';
      const gl = lg.createRadialGradient(cx, cy, r * 0.2, cx, cy, 122);
      gl.addColorStop(0, rgba(color, 0.42));
      gl.addColorStop(0.45, rgba(color, 0.16));
      gl.addColorStop(1, rgba(color, 0));
      lg.fillStyle = gl;
      lg.beginPath();
      lg.arc(cx, cy, 122, 0, TAU);
      lg.fill();
      lg.restore();
      // 提绳
      lg.strokeStyle = 'rgba(255,220,170,.45)';
      lg.lineWidth = 2;
      lg.beginPath();
      lg.moveTo(cx, 28);
      lg.lineTo(cx, cy - r * 1.1);
      lg.stroke();
      // 灯体
      lg.save();
      lg.translate(cx, cy);
      const body = lg.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.1, 0, 0, r * 1.16);
      body.addColorStop(0, '#fff8e6');
      body.addColorStop(0.32, color);
      body.addColorStop(0.78, rgba(color, 0.95));
      body.addColorStop(1, '#6d1418');
      lg.fillStyle = body;
      lg.beginPath();
      lg.ellipse(0, 0, r * 0.84, r, 0, 0, TAU);
      lg.fill();
      lg.strokeStyle = 'rgba(70,16,20,.32)';
      lg.lineWidth = 2;
      for (const k of [-0.45, 0, 0.45]) {
        lg.beginPath();
        lg.ellipse(0, 0, Math.abs(k) * r * 0.84 + 0.6, r, 0, 0, TAU);
        lg.stroke();
      }
      // 上下盖
      lg.fillStyle = '#2a1408';
      rr(lg, -r * 0.44, -r * 1.14, r * 0.88, r * 0.26, 2.4);
      lg.fill();
      rr(lg, -r * 0.44, r * 0.88, r * 0.88, r * 0.26, 2.4);
      lg.fill();
      lg.fillStyle = 'rgba(255,210,130,.9)';
      lg.fillRect(-r * 0.44, -r * 1.13, r * 0.88, 2);
      // 流苏
      lg.strokeStyle = 'rgba(255,205,110,.85)';
      lg.lineWidth = 2.2;
      lg.lineCap = 'round';
      for (const k of [-0.16, 0, 0.16]) {
        lg.beginPath();
        lg.moveTo(k * r, r * 1.14);
        lg.lineTo(k * r * 1.7, r * 1.75);
        lg.stroke();
      }
      lg.restore();
      sp = c;
      lanternSprites.set(color, sp);
      return sp;
    }

    function buildLanterns() {
      const L = S.L;
      const w = S.w;
      const h = S.h;
      const rnd = makeRng(0x1a2b3c);
      const palette = ['#ff4d4d', '#ff8a3d', '#ffd84a', '#ff5c8a', '#ffb04a', '#ff6b6b'];
      const arr = [];
      const topY = S.hudH + 12;
      const fieldTop = L.fy;
      const fieldBottom = L.fy + L.fh;
      const topSpace = fieldTop - topY;
      const bottomSpace = h - S.hintH - fieldBottom;
      const marginL = L.fx;
      const marginR = w - (L.fx + L.fw);
      const add = (x, y, r) => {
        arr.push({
          x,
          y,
          r,
          color: palette[Math.floor(rnd() * palette.length)],
          ph: rnd() * TAU,
          sway: 0.05 + rnd() * 0.07,
          speed: 0.5 + rnd() * 0.55,
        });
      };
      // 靶场上方：一串灯笼（竖屏的主要装饰）
      if (topSpace > 52) {
        const count = clamp(Math.round(L.fw / 78), 4, 11);
        const sag = Math.min(46, Math.max(16, topSpace - 62));
        for (let i = 0; i < count; i += 1) {
          const t = (i + 0.5) / count;
          const x = L.fx + L.fw * t;
          const y = topY + Math.sin(t * Math.PI) * sag + 15;
          add(x, y, clamp(L.fw * 0.022, 10, 17) + rnd() * 4);
        }
      }
      // 左右侧边（宽屏）：垂挂灯笼
      for (const [margin, side] of [
        [marginL, 0],
        [marginR, 1],
      ]) {
        if (margin < 74) continue;
        const count = clamp(Math.round(L.fh / 92), 3, 7);
        for (let i = 0; i < count; i += 1) {
          const t = (i + 0.5) / count;
          const x = side === 0 ? margin * (0.58 + 0.1 * Math.sin(i * 1.9)) : w - margin * (0.58 + 0.1 * Math.sin(i * 1.9));
          const y = L.fy + L.fh * (0.04 + 0.92 * t) + (rnd() - 0.5) * 12;
          add(x, y, clamp(margin * 0.085, 10, 19) + rnd() * 4);
        }
      }
      // 下方留白（竖屏）：矮灯笼
      if (bottomSpace > 78) {
        const count = clamp(Math.round(L.fw / 86), 4, 9);
        for (let i = 0; i < count; i += 1) {
          const t = (i + 0.5) / count;
          // 让开中间提示条与枪手位置，只在两侧/更靠下摆
          if (Math.abs(t - 0.5) < 0.16) continue;
          const x = L.fx + L.fw * t;
          const y = fieldBottom + bottomSpace * (0.42 + 0.1 * (i % 2));
          add(x, y, clamp(L.fw * 0.016, 8, 14) + rnd() * 3);
        }
      }
      S.lanterns = arr;
    }

    function drawLanterns(ctx2, t) {
      for (const ln of S.lanterns) {
        const ang = Math.sin(t * ln.speed + ln.ph) * ln.sway;
        const sp = getLanternSprite(ln.color);
        const scale = ln.r / 42;
        ctx2.save();
        ctx2.translate(ln.x, ln.y);
        ctx2.rotate(ang);
        ctx2.globalAlpha = 0.86 + 0.14 * Math.sin(t * 1.7 + ln.ph);
        ctx2.drawImage(sp, -128 * scale, -140 * scale, 256 * scale, 320 * scale);
        ctx2.restore();
      }
    }

    function buildMotes() {
      const rnd = makeRng(0x51f15e);
      const count = S.reduced ? 10 : 26;
      S.motes = [];
      for (let i = 0; i < count; i += 1) {
        S.motes.push({
          x: rnd() * S.w,
          y: rnd() * S.h,
          vx: -(4 + rnd() * 16),
          vy: -(6 + rnd() * 18),
          r: 0.8 + rnd() * 2,
          a: 0.14 + rnd() * 0.34,
          ph: rnd() * TAU,
          sp: 0.6 + rnd() * 1.4,
          col: rnd() < 0.5 ? '255,205,140' : '255,130,130',
        });
      }
    }

    function drawMotes(ctx2, t, dt) {
      ctx2.save();
      ctx2.globalCompositeOperation = 'lighter';
      for (const m of S.motes) {
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        if (m.y < -10 || m.x < -10) {
          m.x = Math.random() * S.w;
          m.y = S.h + 10;
        }
        const a = m.a * (0.55 + 0.45 * Math.sin(t * m.sp + m.ph));
        ctx2.fillStyle = `rgba(${m.col},${a})`;
        ctx2.beginPath();
        ctx2.arc(m.x, m.y, m.r, 0, TAU);
        ctx2.fill();
      }
      ctx2.restore();
    }

    /* ------------------------------ 粒子 / 飘字 / 彩带 ------------------------------ */
    function pushPart(p) {
      if (S.parts.length > 340) S.parts.shift();
      S.parts.push({
        kind: 'spark',
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        g: 0,
        drag: 0,
        rot: 0,
        vr: 0,
        size: 2,
        grow: 0,
        color: '#fff4e6',
        stroke: null,
        glow: null,
        alpha: 1,
        age: 0,
        life: 0.5,
        text: '',
        weight: 900,
        ...p,
      });
    }
    function sparkBurst(x, y, count, colors, power = 260) {
      const n = S.reduced ? Math.ceil(count * 0.45) : count;
      for (let i = 0; i < n; i += 1) {
        const a = Math.random() * TAU;
        const sp = (0.22 + Math.random() * 0.9) * power;
        pushPart({
          kind: 'spark',
          x: x + (Math.random() - 0.5) * 8,
          y: y + (Math.random() - 0.5) * 8,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 36,
          g: 380,
          drag: 1.9,
          life: 0.24 + Math.random() * 0.34,
          size: 1.5 + Math.random() * 2.2,
          color: colors[i % colors.length],
        });
      }
    }
    function spawnRing(x, y, r, color, life = 0.4, width = 3) {
      pushPart({ kind: 'ring', x, y, r, color, life, size: width, age: 0, grow: 0, alpha: 0.9 });
    }
    function puff(x, y, count, rgb = [180, 170, 190], power = 1) {
      const n = S.reduced ? Math.ceil(count * 0.5) : count;
      for (let i = 0; i < n; i += 1) {
        pushPart({
          kind: 'puff',
          x: x + (Math.random() - 0.5) * 6,
          y: y + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 42 * power,
          vy: -(8 + Math.random() * 26) * power,
          drag: 1.6,
          life: 0.38 + Math.random() * 0.3,
          size: 5 + Math.random() * 5,
          grow: 42,
          rgb,
          alpha: 0.34,
        });
      }
    }
    function floater(text, x, y, color, size = 24, life = 0.7, opts = {}) {
      pushPart({
        kind: 'text',
        text,
        x,
        y: y - 6,
        vy: -(46 + (opts.rise || 0)),
        drag: 1.15,
        life,
        size,
        color,
        stroke: opts.stroke || 'rgba(10,7,20,.9)',
        glow: opts.glow || null,
        weight: opts.weight || 900,
        alpha: 1,
      });
    }
    function spawnMuzzleFx(x, y) {
      sparkBurst(x, y, 7, [P_COLORS[mySlot], '#fff4e6', '#ffd84d'], 210);
      pushPart({ kind: 'glow', x, y, life: 0.1, size: 26, color: P_COLORS[mySlot], age: 0 });
    }
    function spawnConfetti() {
      const cols = [...P_COLORS, '#ffd84d', '#fff4e6', '#ff8a6b', '#b07cff'];
      const n = S.reduced ? 30 : 90;
      for (let i = 0; i < n; i += 1) {
        S.confetti.push({
          x: L.fx + Math.random() * L.fw,
          y: L.fy + L.fh * (0.1 + Math.random() * 0.3),
          vx: (Math.random() - 0.5) * 260,
          vy: -120 - Math.random() * 240,
          g: 380,
          drag: 1.1,
          rot: Math.random() * TAU,
          vr: (Math.random() - 0.5) * 12,
          w: 5 + Math.random() * 6,
          h: 3 + Math.random() * 5,
          color: cols[i % cols.length],
          age: 0,
          life: 1.6 + Math.random() * 1.2,
          ph: Math.random() * TAU,
        });
      }
      if (S.confetti.length > 200) S.confetti.splice(0, S.confetti.length - 200);
    }

    function updateParts(dt) {
      for (let i = S.parts.length - 1; i >= 0; i -= 1) {
        const p = S.parts[i];
        p.age += dt;
        if (p.age >= p.life) {
          S.parts.splice(i, 1);
          continue;
        }
        p.vy += p.g * dt;
        if (p.drag) {
          const d = Math.exp(-p.drag * dt);
          p.vx *= d;
          p.vy *= d;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
      }
      for (let i = S.confetti.length - 1; i >= 0; i -= 1) {
        const c = S.confetti[i];
        c.age += dt;
        if (c.age >= c.life) {
          S.confetti.splice(i, 1);
          continue;
        }
        c.vy += c.g * dt;
        const d = Math.exp(-c.drag * dt);
        c.vx *= d;
        c.vy *= d;
        c.x += (c.vx + Math.sin(c.age * 7 + c.ph) * 34) * dt;
        c.y += c.vy * dt;
        c.rot += c.vr * dt;
      }
    }

    function drawParts(ctx2, t) {
      for (const p of S.parts) {
        const k = clamp(p.age / p.life, 0, 1);
        if (p.kind === 'spark') {
          const a = (1 - k) * p.alpha;
          ctx2.save();
          ctx2.globalCompositeOperation = 'lighter';
          ctx2.strokeStyle = rgba(p.color, a);
          ctx2.lineWidth = p.size * (1 - k * 0.6);
          ctx2.lineCap = 'round';
          ctx2.beginPath();
          ctx2.moveTo(p.x - p.vx * 0.022, p.y - p.vy * 0.022);
          ctx2.lineTo(p.x, p.y);
          ctx2.stroke();
          ctx2.restore();
        } else if (p.kind === 'ring') {
          const r = p.r * (0.42 + 0.72 * easeOutCubic(k));
          ctx2.save();
          ctx2.globalCompositeOperation = 'lighter';
          ctx2.strokeStyle = rgba(p.color, (1 - k) * p.alpha);
          ctx2.lineWidth = Math.max(1, p.size * (1 - k * 0.6));
          ctx2.beginPath();
          ctx2.arc(p.x, p.y, r, 0, TAU);
          ctx2.stroke();
          ctx2.restore();
        } else if (p.kind === 'text') {
          const pop = 0.72 + 0.28 * easeOutBack(clamp(p.age / 0.16, 0, 1));
          const fade = clamp((p.life - p.age) / 0.24, 0, 1);
          ctx2.save();
          ctx2.globalAlpha = fade;
          ctx2.translate(p.x, p.y);
          ctx2.scale(pop, pop);
          ctx2.font = `${p.weight} ${p.size}px ${FONT_DISPLAY}`;
          ctx2.textAlign = 'center';
          ctx2.textBaseline = 'middle';
          ctx2.lineJoin = 'round';
          ctx2.strokeStyle = p.stroke;
          ctx2.lineWidth = Math.max(3, p.size * 0.2);
          ctx2.strokeText(p.text, 0, 0);
          if (p.glow) {
            ctx2.shadowColor = p.glow;
            ctx2.shadowBlur = p.size * 0.55;
          }
          ctx2.fillStyle = p.color;
          ctx2.fillText(p.text, 0, 0);
          ctx2.restore();
        } else if (p.kind === 'puff') {
          const r = p.size + p.grow * k;
          ctx2.save();
          ctx2.globalCompositeOperation = 'lighter';
          ctx2.fillStyle = `rgba(${p.rgb[0]},${p.rgb[1]},${p.rgb[2]},${(1 - k) * p.alpha})`;
          ctx2.beginPath();
          ctx2.arc(p.x, p.y, r, 0, TAU);
          ctx2.fill();
          ctx2.restore();
        } else if (p.kind === 'glow') {
          const a = (1 - k) * 0.7;
          ctx2.save();
          ctx2.globalCompositeOperation = 'lighter';
          const gr = ctx2.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size * (0.7 + k * 1.2));
          gr.addColorStop(0, rgba(p.color, a));
          gr.addColorStop(1, rgba(p.color, 0));
          ctx2.fillStyle = gr;
          ctx2.beginPath();
          ctx2.arc(p.x, p.y, p.size * (0.7 + k * 1.2), 0, TAU);
          ctx2.fill();
          ctx2.restore();
        }
      }
      void t;
    }

    function drawConfetti(ctx2) {
      for (const c of S.confetti) {
        const k = clamp(c.age / c.life, 0, 1);
        ctx2.save();
        ctx2.globalAlpha = clamp((1 - k) * 2.2, 0, 1);
        ctx2.translate(c.x, c.y);
        ctx2.rotate(c.rot);
        ctx2.fillStyle = c.color;
        ctx2.fillRect(-c.w / 2, -c.h / 2, c.w, c.h * (0.5 + 0.5 * Math.abs(Math.sin(c.age * 8 + c.ph))));
        ctx2.restore();
      }
    }

    /* ------------------------------ 枪手剪影 ------------------------------ */
    function computeGun() {
      const L = S.L;
      const low = S.h - S.hintH;
      const fieldBottom = L.fy + L.fh;
      const below = low - fieldBottom;
      const side = mySlot === 0 ? 1 : -1;
      if (below > 96) {
        return {
          x: L.fx + L.fw * (mySlot === 0 ? 0.11 : 0.89),
          y: fieldBottom + Math.min(below * 0.62, 74),
          scale: clamp(L.fw * 0.14, 46, 86),
          side,
        };
      }
      const marginL = L.fx;
      const marginR = S.w - (L.fx + L.fw);
      const mx = mySlot === 0 ? Math.max(34, marginL * 0.52) : S.w - Math.max(34, marginR * 0.52);
      return { x: mx, y: S.h - Math.max(22, S.hintH * 0.86), scale: clamp(S.w * 0.056, 42, 68), side };
    }
    function gunAngle() {
      const gun = S.gun;
      if (!gun) return 0;
      if (S.aim.visible) return Math.atan2(S.aim.y - gun.y, S.aim.x - gun.x);
      const c = fieldCenter();
      return Math.atan2(c.y - gun.y - 40, c.x - gun.x);
    }
    function muzzlePos() {
      const gun = S.gun || computeGun();
      const ang = gunAngle();
      const s = gun.scale / 64;
      return { x: gun.x + Math.cos(ang) * 74 * s, y: gun.y + Math.sin(ang) * 74 * s - 2 * s, ang, s, gun };
    }
    function drawGunner(ctx2, t) {
      const gun = S.gun;
      if (!gun) return;
      const s = gun.scale / 64;
      const ang = gunAngle();
      const col = P_COLORS[mySlot];
      const firing = t - S.aim.lastFireAt < 0.09;
      // 身后柔光，保证深色剪影在夜市背景上读得出来
      ctx2.save();
      ctx2.globalCompositeOperation = 'lighter';
      const halo = ctx2.createRadialGradient(gun.x, gun.y - 6 * s, 2, gun.x, gun.y - 6 * s, 74 * s);
      halo.addColorStop(0, rgba(col, 0.34));
      halo.addColorStop(0.5, rgba(col, 0.12));
      halo.addColorStop(1, rgba(col, 0));
      ctx2.fillStyle = halo;
      ctx2.beginPath();
      ctx2.arc(gun.x, gun.y - 6 * s, 74 * s, 0, TAU);
      ctx2.fill();
      ctx2.restore();
      // 手臂
      ctx2.save();
      ctx2.lineCap = 'round';
      ctx2.strokeStyle = '#0a0716';
      ctx2.lineWidth = 27 * s;
      ctx2.beginPath();
      ctx2.moveTo(gun.x - gun.side * 20 * s, gun.y + 36 * s);
      ctx2.quadraticCurveTo(gun.x - gun.side * 8 * s, gun.y + 22 * s, gun.x, gun.y + 8 * s);
      ctx2.stroke();
      ctx2.strokeStyle = rgba(col, 0.5);
      ctx2.lineWidth = 2 * s;
      ctx2.beginPath();
      ctx2.moveTo(gun.x - gun.side * 30 * s, gun.y + 30 * s);
      ctx2.quadraticCurveTo(gun.x - gun.side * 18 * s, gun.y + 12 * s, gun.x - 5 * s, gun.y + 4 * s);
      ctx2.stroke();
      ctx2.restore();
      // 手枪
      ctx2.save();
      ctx2.translate(gun.x, gun.y);
      ctx2.rotate(ang);
      ctx2.translate(-5 * S.aim.recoil * s, 0);
      ctx2.fillStyle = '#0a0716';
      rr(ctx2, 8 * s, -12 * s, 52 * s, 15 * s, 5 * s);
      ctx2.fill();
      rr(ctx2, 54 * s, -8 * s, 17 * s, 8 * s, 3 * s);
      ctx2.fill();
      rr(ctx2, -5 * s, -10 * s, 27 * s, 28 * s, 6 * s);
      ctx2.fill();
      ctx2.save();
      ctx2.translate(7 * s, 16 * s);
      ctx2.rotate(0.34);
      rr(ctx2, -8 * s, -4 * s, 16 * s, 32 * s, 6 * s);
      ctx2.fill();
      ctx2.restore();
      ctx2.strokeStyle = '#0a0716';
      ctx2.lineWidth = 4 * s;
      ctx2.beginPath();
      ctx2.arc(23 * s, 9 * s, 9 * s, 0.15, Math.PI - 0.45);
      ctx2.stroke();
      // 霓虹描边
      ctx2.strokeStyle = rgba(col, 0.92);
      ctx2.lineWidth = 2.2 * s;
      ctx2.lineCap = 'round';
      ctx2.beginPath();
      ctx2.moveTo(12 * s, -11 * s);
      ctx2.lineTo(57 * s, -11 * s);
      ctx2.stroke();
      ctx2.strokeStyle = 'rgba(255,244,230,.5)';
      ctx2.lineWidth = 1.3 * s;
      ctx2.beginPath();
      ctx2.moveTo(-3 * s, -9 * s);
      ctx2.lineTo(19 * s, -9 * s);
      ctx2.stroke();
      ctx2.restore();
      // 枪口火光
      const mz = muzzlePos();
      const mk = 1 - (t - S.aim.lastFireAt) / 0.1;
      if (firing && mk > 0) {
        ctx2.save();
        ctx2.globalCompositeOperation = 'lighter';
        const gr = ctx2.createRadialGradient(mz.x, mz.y, 0, mz.x, mz.y, 38 * s * (0.6 + mk));
        gr.addColorStop(0, 'rgba(255,246,220,.95)');
        gr.addColorStop(0.35, rgba(col, 0.6));
        gr.addColorStop(1, rgba(col, 0));
        ctx2.fillStyle = gr;
        ctx2.beginPath();
        ctx2.arc(mz.x, mz.y, 38 * s * (0.6 + mk), 0, TAU);
        ctx2.fill();
        ctx2.restore();
        drawSparkle(ctx2, mz.x, mz.y, 15 * s * (0.6 + mk), '#fff6dc', 0.95);
      }
      // 弹道
      for (const sh of S.shots) {
        const k = 1 - (t - sh.at) / 0.14;
        if (k <= 0) continue;
        ctx2.save();
        ctx2.globalCompositeOperation = 'lighter';
        const lg = ctx2.createLinearGradient(sh.x0, sh.y0, sh.x1, sh.y1);
        lg.addColorStop(0, rgba(sh.col, 0.15 * k));
        lg.addColorStop(0.65, rgba(sh.col, 0.75 * k));
        lg.addColorStop(1, 'rgba(255,248,230,0)');
        ctx2.strokeStyle = lg;
        ctx2.lineWidth = Math.max(1.2, 2.4 * k);
        ctx2.lineCap = 'round';
        ctx2.beginPath();
        ctx2.moveTo(sh.x0, sh.y0);
        ctx2.lineTo(sh.x1, sh.y1);
        ctx2.stroke();
        ctx2.restore();
      }
    }

    /* ------------------------------ 光靶同步 / 绘制 ------------------------------ */
    function syncTargets(list) {
      const incoming = new Map();
      for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue;
        const id = Number(raw.id);
        if (!Number.isFinite(id)) continue;
        const lx = clamp(num(raw.x, 0), 0, W);
        const ly = clamp(num(raw.y, 0), 0, H);
        const kk = typeof raw.kind === 'string' && S2_KINDS.has(raw.kind) ? raw.kind : raw.kind === 'gold' ? 'gold' : 'normal';
        incoming.set(id, {
          id,
          kind: kk,
          lx,
          ly,
          r: Math.max(4, num(raw.r, KIND_R[kk] || 34)),
          rem: Math.max(0, num(raw.rem, 0)),
          life: Math.max(1, num(raw.life, 1500)),
          hit: [Number(raw.hit && raw.hit[0]) ? 1 : 0, Number(raw.hit && raw.hit[1]) ? 1 : 0],
          hp: Array.isArray(raw.hp) ? [Math.max(0, Math.round(num(raw.hp[0], 0))), Math.max(0, Math.round(num(raw.hp[1], 0)))] : null,
        });
      }
      // 移除
      for (const [id, v] of S.targets) {
        if (!incoming.has(id)) {
          if (!v.hit[mySlot]) {
            const q = screenFromLogical(v.x, v.y);
            puff(q.x, q.y, v.kind === 'boss' ? 12 : 4, [150, 130, 170], v.kind === 'boss' ? 1.5 : 0.8);
          }
          S.targets.delete(id);
        }
      }
      // 新增 / 更新
      for (const [id, t] of incoming) {
        let v = S.targets.get(id);
        if (!v) {
          const pal = TARGET_PAL[t.kind] || TARGET_NORMAL;
          v = {
            id,
            kind: t.kind,
            x: t.lx,
            y: t.ly,
            tx: t.lx,
            ty: t.ly,
            r: t.r,
            rem: t.rem,
            life: t.life,
            hit: t.hit.slice(),
            hp: t.hp ? t.hp.slice() : null,
            hitAt: [0, 0],
            firstSeen: S.time,
            trail: [{ x: t.lx, y: t.ly, t: S.time }],
            lastTrail: { x: t.lx, y: t.ly },
          };
          S.targets.set(id, v);
          const q = screenFromLogical(t.lx, t.ly);
          const big = t.kind === 'gold' || t.kind === 'boss';
          spawnRing(q.x, q.y, rxOf(t.r) * (big ? 2.6 : 1.9), pal.main, 0.36, big ? 3 : 2);
        } else {
          for (const slot of [0, 1]) {
            if (t.hit[slot] && !v.hit[slot]) v.hitAt[slot] = S.time;
          }
          v.kind = t.kind;
          v.r = t.r;
          v.life = t.life;
          v.rem = t.rem;
          v.hit = t.hit.slice();
          v.hp = t.hp ? t.hp.slice() : null;
        }
        v.tx = t.lx;
        v.ty = t.ly;
      }
    }

    function syncPickups(list) {
      if (!S.isS2) return;
      const incoming = new Map();
      if (Array.isArray(list)) {
        for (const raw of list) {
          if (!raw || typeof raw !== 'object') continue;
          const id = Number(raw.id);
          if (!Number.isFinite(id)) continue;
          const kk = raw.kind === 'rapid' || raw.kind === 'double' || raw.kind === 'magnet' ? raw.kind : 'rapid';
          const got = [Number(raw.got && raw.got[0]) ? 1 : 0, Number(raw.got && raw.got[1]) ? 1 : 0];
          incoming.set(id, {
            id,
            kind: kk,
            lx: clamp(num(raw.x, 0), 0, W),
            ly: clamp(num(raw.y, 0), 0, H),
            r: Math.max(8, num(raw.r, 30)),
            rem: Math.max(0, num(raw.rem, 0)),
            life: Math.max(1, num(raw.life, 3800)),
            got,
          });
        }
      }
      for (const [id, v] of S.pickups) {
        if (!incoming.has(id)) {
          if (!v.got[mySlot]) {
            const q = screenFromLogical(v.x, v.y);
            puff(q.x, q.y, 5, [200, 190, 230], 0.8);
          }
          S.pickups.delete(id);
        }
      }
      for (const [id, p] of incoming) {
        let v = S.pickups.get(id);
        if (!v) {
          const pal = PICKUP_PAL[p.kind] || PICKUP_PAL.rapid;
          v = {
            id,
            kind: p.kind,
            x: p.lx,
            y: p.ly,
            tx: p.lx,
            ty: p.ly,
            r: p.r,
            rem: p.rem,
            life: p.life,
            got: p.got.slice(),
            firstSeen: S.time,
            seed: (id * 0.37) % TAU,
          };
          S.pickups.set(id, v);
          const q = screenFromLogical(p.lx, p.ly);
          spawnRing(q.x, q.y, rxOf(p.r) * 2.4, pal.main, 0.45, 2.6);
        } else {
          v.kind = p.kind;
          v.r = p.r;
          v.rem = p.rem;
          v.life = p.life;
          v.got = p.got.slice();
        }
        v.tx = p.lx;
        v.ty = p.ly;
      }
    }

    function drawTargets(ctx2, t) {
      const order = { boss: 0, mini: 1, split: 2, shield: 3, bomb: 4, normal: 5, gold: 6 };
      const arr = Array.from(S.targets.values()).sort((a, b) => {
        const ka = order[a.kind] != null ? order[a.kind] : 5;
        const kb = order[b.kind] != null ? order[b.kind] : 5;
        return ka - kb || a.id - b.id;
      });
      for (const v of arr) {
        if (v.kind === 'shield') drawShieldTarget(ctx2, v, t);
        else if (v.kind === 'bomb') drawBombTarget(ctx2, v, t);
        else if (v.kind === 'split') drawSplitTarget(ctx2, v, t);
        else if (v.kind === 'mini') drawMiniTarget(ctx2, v, t);
        else if (v.kind === 'boss') drawBossTarget(ctx2, v, t);
        else drawTarget(ctx2, v, t);
      }
      // 补给画在光靶之上（可拾取目标）
      drawPickups(ctx2, t);
    }

    function drawTarget(ctx2, v, t) {
      const L = S.L;
      const cx = L.fx + (v.x / W) * L.fw;
      const cy = L.fy + (v.y / H) * L.fh;
      const rx = (v.r / W) * L.fw;
      const ry = (v.r / H) * L.fh;
      const gold = v.kind === 'gold';
      const pal = gold ? TARGET_GOLD : TARGET_NORMAL;
      const mine = v.hit[mySlot] === 1;
      const opp = v.hit[foeSlot] === 1;
      const age = Math.max(0, t - v.firstSeen);
      const remFrac = clamp(v.rem / Math.max(1, v.life), 0, 1);
      const expiring = remFrac < 0.22;
      const blink = expiring ? 0.56 + 0.44 * (0.5 + 0.5 * Math.sin(t * (18 + (1 - remFrac) * 42))) : 1;
      const pop = age < 0.24 ? 1 + 0.34 * (1 - easeOutCubic(age / 0.24)) : 1;
      const alpha = (mine ? 0.36 : opp ? 0.88 : 1) * blink;
      const sc = Math.min(rx, ry) / 28;

      // 拖尾
      if (v.trail && v.trail.length > 1) {
        ctx2.save();
        ctx2.lineCap = 'round';
        for (let i = 1; i < v.trail.length; i += 1) {
          const a = v.trail[i - 1];
          const b = v.trail[i];
          const k = i / v.trail.length;
          const p1 = screenFromLogical(a.x, a.y);
          const p2 = screenFromLogical(b.x, b.y);
          ctx2.strokeStyle = rgba(pal.main, 0.2 * k);
          ctx2.lineWidth = Math.max(2, Math.min(rx, ry) * 0.9 * k);
          ctx2.beginPath();
          ctx2.moveTo(p1.x, p1.y);
          ctx2.lineTo(p2.x, p2.y);
          ctx2.stroke();
        }
        ctx2.restore();
      }

      ctx2.save();
      ctx2.translate(cx, cy);
      ctx2.globalAlpha = alpha;

      // 外发光
      const glowR = Math.max(rx, ry) * (gold ? 3.1 : 2.7) * pop;
      const gg = ctx2.createRadialGradient(0, 0, Math.min(rx, ry) * 0.2, 0, 0, glowR);
      gg.addColorStop(0, `rgba(${pal.glow},${gold ? 0.4 : 0.27})`);
      gg.addColorStop(0.5, `rgba(${pal.glow},${gold ? 0.15 : 0.09})`);
      gg.addColorStop(1, `rgba(${pal.glow},0)`);
      ctx2.save();
      ctx2.globalCompositeOperation = 'lighter';
      ctx2.fillStyle = gg;
      ctx2.beginPath();
      ctx2.arc(0, 0, glowR, 0, TAU);
      ctx2.fill();
      ctx2.restore();

      const rx2 = rx * pop;
      const ry2 = ry * pop;

      // 金靶旋转光芒
      if (gold) {
        ctx2.save();
        ctx2.rotate(t * 0.7 + v.id * 0.3);
        ctx2.strokeStyle = 'rgba(255,232,150,.7)';
        ctx2.lineWidth = Math.max(1.3, 2 * sc);
        ctx2.lineCap = 'round';
        for (let i = 0; i < 8; i += 1) {
          const a = (i / 8) * TAU;
          const r1 = 1.32 + 0.05 * Math.sin(t * 4 + i);
          const r2 = 1.58 + 0.12 * Math.sin(t * 5 + i * 1.7);
          ctx2.beginPath();
          ctx2.moveTo(Math.cos(a) * rx2 * r1, Math.sin(a) * ry2 * r1);
          ctx2.lineTo(Math.cos(a) * rx2 * r2, Math.sin(a) * ry2 * r2);
          ctx2.stroke();
        }
        ctx2.restore();
      }

      // 注意：非等比取景（竖屏 1:1 / 4:3）下不能旋转椭圆环——旋转会把长短轴转反；
      // 虚线环的流动改用 lineDashOffset，倒计时弧直接用起始角，保证横竖屏都端正。
      const ring = (k, lw, color, a, dash, flow) => {
        ctx2.save();
        ctx2.strokeStyle = rgba(color, a);
        ctx2.lineWidth = Math.max(1.2, lw);
        if (dash) {
          ctx2.setLineDash(dash.map((d) => d * rx2));
          ctx2.lineDashOffset = flow;
        }
        ctx2.beginPath();
        ctx2.ellipse(0, 0, rx2 * k, ry2 * k, 0, 0, TAU);
        ctx2.stroke();
        ctx2.restore();
      };
      ring(1.15, 2 * sc, pal.hot, 0.9, [0.42, 0.24], -t * rx2 * (gold ? 1.8 : 1.15));
      ring(0.86, 1.5 * sc, '#fff4e6', 0.45, null, 0);

      // 灯体
      ctx2.save();
      ctx2.scale(rx2 / 28, ry2 / 28);
      const body = ctx2.createRadialGradient(-8, -9, 2.5, 0, 0, 32);
      if (gold) {
        body.addColorStop(0, '#fffdf0');
        body.addColorStop(0.3, '#fff0a8');
        body.addColorStop(0.6, '#ffd84d');
        body.addColorStop(0.84, '#f08b22');
        body.addColorStop(1, '#a84d0e');
      } else {
        body.addColorStop(0, '#fff9f2');
        body.addColorStop(0.3, '#ffd9c2');
        body.addColorStop(0.6, '#ff8a63');
        body.addColorStop(0.84, '#e8443f');
        body.addColorStop(1, '#8f1c35');
      }
      ctx2.fillStyle = body;
      ctx2.beginPath();
      ctx2.ellipse(0, 0, 24, 28, 0, 0, TAU);
      ctx2.fill();
      // 灯骨
      ctx2.strokeStyle = 'rgba(70,20,22,.25)';
      ctx2.lineWidth = 1.5;
      for (const k of [0.4, 0.74]) {
        ctx2.beginPath();
        ctx2.ellipse(0, 0, 24 * k, 28, 0, 0, TAU);
        ctx2.stroke();
      }
      ctx2.beginPath();
      ctx2.moveTo(0, -28);
      ctx2.lineTo(0, 28);
      ctx2.stroke();
      // 上下盖
      ctx2.fillStyle = gold ? '#4a2608' : '#3b1218';
      rr(ctx2, -10, -33, 20, 7, 2.4);
      ctx2.fill();
      rr(ctx2, -10, 26, 20, 7, 2.4);
      ctx2.fill();
      // 高光
      ctx2.strokeStyle = 'rgba(255,255,255,.55)';
      ctx2.lineWidth = 1.5;
      ctx2.beginPath();
      ctx2.ellipse(0, 0, 22.5, 27, 0, Math.PI * 1.04, Math.PI * 1.55);
      ctx2.stroke();
      // 数字
      const fs = clamp(Math.min(ry2 * 0.68, rx2 * 1.02), 9, 42);
      ctx2.font = `900 ${fs}px ${FONT_DISPLAY}`;
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      ctx2.fillStyle = 'rgba(42,14,14,.95)';
      ctx2.fillText(gold ? '30' : '10', 0, ry2 * 0.03 * (28 / Math.max(1, ry2)));
      ctx2.restore();

      // 金靶星点
      if (gold) {
        for (let i = 0; i < 3; i += 1) {
          const a = t * 1.25 + i * 2.1 + v.id;
          drawSparkle(ctx2, Math.cos(a) * rx2 * 1.24, Math.sin(a) * ry2 * 1.02, Math.max(3.5, 6.5 * sc) * (0.65 + 0.35 * Math.sin(t * 6 + i * 2)), '#fff8d8', 0.9);
        }
      }

      // 剩余时间弧（不旋转椭圆：从正上方 -PI/2 起画，竖屏取景下仍是端正的椭圆环）
      ctx2.save();
      ctx2.strokeStyle = 'rgba(255,244,230,.14)';
      ctx2.lineWidth = Math.max(1.5, 2 * sc);
      ctx2.beginPath();
      ctx2.ellipse(0, 0, rx2 * 1.34, ry2 * 1.34, 0, 0, TAU);
      ctx2.stroke();
      ctx2.strokeStyle = expiring ? '#ff5a5a' : rgba(pal.main, 0.92);
      ctx2.lineWidth = Math.max(1.8, 2.4 * sc);
      ctx2.lineCap = 'round';
      ctx2.beginPath();
      ctx2.ellipse(0, 0, rx2 * 1.34, ry2 * 1.34, 0, -Math.PI / 2, -Math.PI / 2 + TAU * remFrac);
      ctx2.stroke();
      ctx2.restore();

      // 命中徽章
      for (const slot of [0, 1]) {
        if (!v.hit[slot]) continue;
        const side = slot === 0 ? -1 : 1;
        const fr = v.hitAt[slot] ? clamp((t - v.hitAt[slot]) / 0.24, 0, 1) : 1;
        const br = Math.max(8, Math.min(rx2 * 0.38, 13));
        ctx2.save();
        ctx2.translate(side * rx2 * 0.84, ry2 * 0.88);
        ctx2.scale(1 + (1 - fr) * 0.8 + 0.1 * Math.sin(fr * Math.PI), 1 + (1 - fr) * 0.8 + 0.1 * Math.sin(fr * Math.PI));
        ctx2.fillStyle = P_COLORS[slot];
        ctx2.beginPath();
        ctx2.arc(0, 0, br, 0, TAU);
        ctx2.fill();
        ctx2.strokeStyle = '#0b0718';
        ctx2.lineWidth = Math.max(1.5, br * 0.2);
        ctx2.stroke();
        ctx2.strokeStyle = '#0b0718';
        ctx2.lineWidth = Math.max(1.8, br * 0.22);
        ctx2.lineCap = 'round';
        ctx2.lineJoin = 'round';
        ctx2.beginPath();
        ctx2.moveTo(-br * 0.4, 0.02 * br);
        ctx2.lineTo(-br * 0.08, br * 0.34);
        ctx2.lineTo(br * 0.44, -br * 0.3);
        ctx2.stroke();
        ctx2.restore();
      }

      // 自己已命中：叠一层我的颜色细环
      if (mine) {
        ctx2.save();
        ctx2.strokeStyle = rgba(P_COLORS[mySlot], 0.55);
        ctx2.lineWidth = Math.max(1.4, 2 * sc);
        ctx2.setLineDash([rx2 * 0.2, rx2 * 0.16]);
        ctx2.beginPath();
        ctx2.ellipse(0, 0, rx2 * 0.95, ry2 * 0.95, 0, 0, TAU);
        ctx2.stroke();
        ctx2.restore();
      }
      ctx2.restore();
    }

    /* ------------------------------ Season 2 新靶种 / 补给绘制 ------------------------------ */
    function targetGeom(v) {
      const L = S.L;
      const rx = (v.r / W) * L.fw;
      const ry = (v.r / H) * L.fh;
      return {
        cx: L.fx + (v.x / W) * L.fw,
        cy: L.fy + (v.y / H) * L.fh,
        rx,
        ry,
        sc: Math.min(rx, ry) / 28,
      };
    }
    function targetFade(v, t) {
      const mine = v.hit[mySlot] === 1 || (v.hp && v.hp[mySlot] <= 0);
      const opp = v.hit[foeSlot] === 1;
      const remFrac = clamp(v.rem / Math.max(1, v.life), 0, 1);
      const blink = remFrac < 0.22 ? 0.56 + 0.44 * (0.5 + 0.5 * Math.sin(t * (18 + (1 - remFrac) * 42))) : 1;
      const age = Math.max(0, t - v.firstSeen);
      const pop = age < 0.24 ? 1 + 0.34 * (1 - easeOutCubic(age / 0.24)) : 1;
      return { mine, opp, remFrac, pop, alpha: (mine ? 0.34 : opp ? 0.88 : 1) * blink, age };
    }
    function drawTrail(ctx2, v, pal) {
      if (!v.trail || v.trail.length <= 1) return;
      ctx2.save();
      ctx2.lineCap = 'round';
      for (let i = 1; i < v.trail.length; i += 1) {
        const a = v.trail[i - 1];
        const b = v.trail[i];
        const k = i / v.trail.length;
        const p1 = screenFromLogical(a.x, a.y);
        const p2 = screenFromLogical(b.x, b.y);
        ctx2.strokeStyle = rgba(pal.main, 0.2 * k);
        ctx2.lineWidth = Math.max(2, rxOf(v.r) * 0.9 * k);
        ctx2.beginPath();
        ctx2.moveTo(p1.x, p1.y);
        ctx2.lineTo(p2.x, p2.y);
        ctx2.stroke();
      }
      ctx2.restore();
    }
    function drawTimerArc(ctx2, cx, cy, rx, ry, remFrac, pal, widthK = 1) {
      const expiring = remFrac < 0.22;
      ctx2.save();
      ctx2.translate(cx, cy);
      const lw = Math.max(1.5, Math.min(rx, ry) * 0.075) * widthK;
      ctx2.strokeStyle = 'rgba(255,244,230,.14)';
      ctx2.lineWidth = lw;
      ctx2.beginPath();
      ctx2.ellipse(0, 0, rx * 1.34, ry * 1.34, 0, 0, TAU);
      ctx2.stroke();
      ctx2.strokeStyle = expiring ? '#ff5a5a' : rgba(pal.main, 0.92);
      ctx2.lineWidth = lw * 1.25;
      ctx2.lineCap = 'round';
      ctx2.beginPath();
      ctx2.ellipse(0, 0, rx * 1.34, ry * 1.34, 0, -Math.PI / 2, -Math.PI / 2 + TAU * remFrac);
      ctx2.stroke();
      ctx2.restore();
    }
    function drawHitBadges(ctx2, v, t, cx, cy, rx, ry) {
      for (const slot of [0, 1]) {
        if (v.hit[slot] !== 1) continue;
        const side = slot === 0 ? -1 : 1;
        const fr = v.hitAt[slot] ? clamp((t - v.hitAt[slot]) / 0.24, 0, 1) : 1;
        const br = Math.max(7, Math.min(rx * 0.38, 13));
        ctx2.save();
        ctx2.translate(cx + side * rx * 0.84, cy + ry * 0.88);
        ctx2.scale(1 + (1 - fr) * 0.8 + 0.1 * Math.sin(fr * Math.PI), 1 + (1 - fr) * 0.8 + 0.1 * Math.sin(fr * Math.PI));
        ctx2.fillStyle = P_COLORS[slot];
        ctx2.beginPath();
        ctx2.arc(0, 0, br, 0, TAU);
        ctx2.fill();
        ctx2.strokeStyle = '#0b0718';
        ctx2.lineWidth = Math.max(1.5, br * 0.2);
        ctx2.stroke();
        ctx2.strokeStyle = '#0b0718';
        ctx2.lineWidth = Math.max(1.8, br * 0.22);
        ctx2.lineCap = 'round';
        ctx2.lineJoin = 'round';
        ctx2.beginPath();
        ctx2.moveTo(-br * 0.4, 0.02 * br);
        ctx2.lineTo(-br * 0.08, br * 0.34);
        ctx2.lineTo(br * 0.44, -br * 0.3);
        ctx2.stroke();
        ctx2.restore();
      }
    }
    function drawKindTag(ctx2, cx, y, text, color) {
      const fs = clamp(S.L.fh * 0.022, 9, 12);
      ctx2.save();
      ctx2.translate(cx, y);
      ctx2.font = `800 ${fs}px ${FONT_UI}`;
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      const tw = ctx2.measureText(text).width + fs * 1.1;
      ctx2.fillStyle = 'rgba(8,6,16,.78)';
      rr(ctx2, -tw / 2, -fs * 0.78, tw, fs * 1.56, fs * 0.78);
      ctx2.fill();
      ctx2.strokeStyle = rgba(color, 0.7);
      ctx2.lineWidth = 1;
      ctx2.stroke();
      ctx2.fillStyle = color;
      ctx2.fillText(text, 0, 0.5);
      ctx2.restore();
    }

    function drawShieldTarget(ctx2, v, t) {
      const { cx, cy, rx, ry } = targetGeom(v);
      const pal = TARGET_SHIELD;
      const { remFrac, pop, alpha } = targetFade(v, t);
      const hp = v.hp ? Math.max(0, Math.min(2, v.hp[mySlot])) : v.hit[mySlot] ? 0 : 2;
      const hpMax = 2;
      drawTrail(ctx2, v, pal);
      ctx2.save();
      ctx2.translate(cx, cy);
      ctx2.globalAlpha = alpha;
      const gg = ctx2.createRadialGradient(0, 0, Math.max(2, rx * 0.2), 0, 0, Math.max(rx, ry) * 2.7 * pop);
      gg.addColorStop(0, `rgba(${pal.glow},.38)`);
      gg.addColorStop(0.55, `rgba(${pal.glow},.12)`);
      gg.addColorStop(1, `rgba(${pal.glow},0)`);
      ctx2.save();
      ctx2.globalCompositeOperation = 'lighter';
      ctx2.fillStyle = gg;
      ctx2.beginPath();
      ctx2.arc(0, 0, Math.max(rx, ry) * 2.7 * pop, 0, TAU);
      ctx2.fill();
      ctx2.restore();
      // 旋转虚线外环（椭圆，不旋转取景）
      ctx2.save();
      ctx2.strokeStyle = rgba(pal.hot, 0.72);
      ctx2.lineWidth = Math.max(1.5, Math.min(rx, ry) * 0.065);
      ctx2.setLineDash([Math.max(4, rx * 0.34), Math.max(3, rx * 0.24)]);
      ctx2.lineDashOffset = -t * rx * 1.1;
      ctx2.beginPath();
      ctx2.ellipse(0, 0, rx * 1.2, ry * 1.2, 0, 0, TAU);
      ctx2.stroke();
      ctx2.restore();
      // 盾体
      ctx2.save();
      ctx2.scale((rx / v.r) * pop, (ry / v.r) * pop);
      const r = v.r;
      const shieldPath = (k) => {
        ctx2.beginPath();
        ctx2.moveTo(-r * 0.74 * k, -r * 0.66 * k);
        ctx2.lineTo(r * 0.74 * k, -r * 0.66 * k);
        ctx2.lineTo(r * 0.74 * k, r * 0.08 * k);
        ctx2.quadraticCurveTo(r * 0.64 * k, r * 0.66 * k, 0, r * 0.92 * k);
        ctx2.quadraticCurveTo(-r * 0.64 * k, r * 0.66 * k, -r * 0.74 * k, r * 0.08 * k);
        ctx2.closePath();
      };
      const body = ctx2.createLinearGradient(0, -r * 0.8, 0, r * 0.9);
      if (hp >= hpMax) {
        body.addColorStop(0, '#f4feff');
        body.addColorStop(0.32, '#8ce7ff');
        body.addColorStop(0.72, '#2f9fe0');
        body.addColorStop(1, '#124a80');
      } else {
        body.addColorStop(0, '#e6fbff');
        body.addColorStop(0.38, '#9febff');
        body.addColorStop(0.8, '#3aa9e6');
        body.addColorStop(1, '#0f3b66');
      }
      shieldPath(1);
      ctx2.fillStyle = body;
      ctx2.fill();
      ctx2.strokeStyle = rgba(pal.hot, 0.96);
      ctx2.lineWidth = Math.max(2, r * 0.075);
      ctx2.stroke();
      shieldPath(0.72);
      ctx2.strokeStyle = 'rgba(9,42,74,.34)';
      ctx2.lineWidth = Math.max(1.4, r * 0.04);
      ctx2.stroke();
      if (hp === 1) {
        ctx2.save();
        ctx2.strokeStyle = 'rgba(8,30,58,.84)';
        ctx2.lineWidth = Math.max(1.8, r * 0.065);
        ctx2.lineCap = 'round';
        ctx2.lineJoin = 'round';
        ctx2.beginPath();
        ctx2.moveTo(-r * 0.2, -r * 0.62);
        ctx2.lineTo(r * 0.04, -r * 0.24);
        ctx2.lineTo(-r * 0.12, r * 0.08);
        ctx2.lineTo(r * 0.14, r * 0.4);
        ctx2.lineTo(r * 0.02, r * 0.68);
        ctx2.moveTo(r * 0.04, -r * 0.24);
        ctx2.lineTo(r * 0.36, -r * 0.06);
        ctx2.lineTo(r * 0.3, r * 0.24);
        ctx2.stroke();
        ctx2.restore();
      }
      // 剩余击数
      ctx2.font = `900 ${Math.round(r * 0.72)}px ${FONT_DISPLAY}`;
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      ctx2.lineJoin = 'round';
      ctx2.strokeStyle = 'rgba(8,30,58,.92)';
      ctx2.lineWidth = Math.max(3, r * 0.13);
      ctx2.strokeText(String(hp), 0, r * 0.08);
      ctx2.fillStyle = hp > 0 ? '#ffffff' : '#ffd0c8';
      ctx2.fillText(String(hp), 0, r * 0.08);
      ctx2.font = `800 ${Math.max(8, Math.round(r * 0.28))}px ${FONT_UI}`;
      ctx2.lineWidth = Math.max(2, r * 0.08);
      ctx2.strokeText('盾', 0, -r * 0.42);
      ctx2.fillStyle = '#eafcff';
      ctx2.fillText('盾', 0, -r * 0.42);
      for (let i = 0; i < hpMax; i += 1) {
        const on = i < hp;
        ctx2.beginPath();
        ctx2.arc((i - (hpMax - 1) / 2) * r * 0.3, -r * 1.0, Math.max(2.4, r * 0.075), 0, TAU);
        ctx2.fillStyle = on ? pal.main : 'rgba(10,24,44,.7)';
        ctx2.fill();
        ctx2.strokeStyle = 'rgba(234,252,255,.85)';
        ctx2.lineWidth = Math.max(1, r * 0.03);
        ctx2.stroke();
      }
      ctx2.restore();
      ctx2.restore();
      drawTimerArc(ctx2, cx, cy, rx, ry, remFrac, pal);
      drawHitBadges(ctx2, v, t, cx, cy, rx, ry);
    }

    function drawBombTarget(ctx2, v, t) {
      const { cx, cy, rx, ry } = targetGeom(v);
      const pal = TARGET_BOMB;
      const { remFrac, pop, alpha } = targetFade(v, t);
      const pulse = 0.5 + 0.5 * Math.sin(t * 8.5 + v.id * 1.7);
      drawTrail(ctx2, v, pal);
      ctx2.save();
      ctx2.translate(cx, cy);
      ctx2.globalAlpha = alpha;
      const gg = ctx2.createRadialGradient(0, 0, Math.max(2, rx * 0.2), 0, 0, Math.max(rx, ry) * 3 * pop);
      gg.addColorStop(0, `rgba(${pal.glow},${0.3 + 0.18 * pulse})`);
      gg.addColorStop(0.55, 'rgba(255,59,74,.1)');
      gg.addColorStop(1, 'rgba(255,59,74,0)');
      ctx2.save();
      ctx2.globalCompositeOperation = 'lighter';
      ctx2.fillStyle = gg;
      ctx2.beginPath();
      ctx2.arc(0, 0, Math.max(rx, ry) * 3 * pop, 0, TAU);
      ctx2.fill();
      ctx2.restore();
      // 红色警示虚线圈（流动）
      ctx2.save();
      ctx2.strokeStyle = rgba(pal.main, 0.85);
      ctx2.lineWidth = Math.max(1.8, Math.min(rx, ry) * 0.07);
      ctx2.setLineDash([Math.max(4, rx * 0.32), Math.max(3, rx * 0.24)]);
      ctx2.lineDashOffset = t * rx * 1.6;
      ctx2.beginPath();
      ctx2.ellipse(0, 0, rx * 1.22, ry * 1.22, 0, 0, TAU);
      ctx2.stroke();
      ctx2.restore();
      ctx2.save();
      ctx2.scale((rx / v.r) * pop, (ry / v.r) * pop);
      const r = v.r;
      // 引信 + 火花
      ctx2.strokeStyle = '#c9a36a';
      ctx2.lineWidth = Math.max(2, r * 0.075);
      ctx2.lineCap = 'round';
      ctx2.beginPath();
      ctx2.moveTo(r * 0.16, -r * 0.8);
      ctx2.quadraticCurveTo(r * 0.42, -r * 1.0, r * 0.28, -r * 1.2);
      ctx2.stroke();
      drawSparkle(ctx2, r * 0.28, -r * 1.24, r * 0.3 * (0.8 + 0.45 * pulse), '#ffd84d', 0.95);
      // 弹体
      const body = ctx2.createRadialGradient(-r * 0.28, -r * 0.3, r * 0.08, 0, 0, r * 0.95);
      body.addColorStop(0, '#6a2a34');
      body.addColorStop(0.42, '#2c0f18');
      body.addColorStop(0.82, '#150609');
      body.addColorStop(1, '#050203');
      ctx2.fillStyle = body;
      ctx2.beginPath();
      ctx2.arc(0, 0, r * 0.88, 0, TAU);
      ctx2.fill();
      ctx2.strokeStyle = rgba(pal.main, 0.9);
      ctx2.lineWidth = Math.max(2, r * 0.075);
      ctx2.stroke();
      ctx2.strokeStyle = 'rgba(255,190,180,.34)';
      ctx2.lineWidth = Math.max(1.5, r * 0.05);
      ctx2.beginPath();
      ctx2.arc(0, 0, r * 0.66, Math.PI * 1.04, Math.PI * 1.5);
      ctx2.stroke();
      // 大 X 警示
      ctx2.strokeStyle = `rgba(255,${Math.round(70 + 70 * pulse)},${60},.96)`;
      ctx2.lineWidth = Math.max(3, r * 0.17);
      ctx2.lineCap = 'round';
      for (const s of [-1, 1]) {
        ctx2.beginPath();
        ctx2.moveTo(-r * 0.34, s * r * 0.34);
        ctx2.lineTo(r * 0.34, -s * r * 0.34);
        ctx2.stroke();
      }
      ctx2.font = `900 ${Math.round(r * 0.36)}px ${FONT_NUM}`;
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      ctx2.strokeStyle = 'rgba(0,0,0,.9)';
      ctx2.lineWidth = Math.max(2.4, r * 0.11);
      ctx2.strokeText('-12', 0, r * 0.56);
      ctx2.fillStyle = '#ff9a90';
      ctx2.fillText('-12', 0, r * 0.56);
      ctx2.restore();
      ctx2.restore();
      drawTimerArc(ctx2, cx, cy, rx, ry, remFrac, pal);
      drawKindTag(ctx2, cx, cy + ry * 1.78, '炸弹靶 · 别打', pal.main);
    }

    function drawSplitTarget(ctx2, v, t) {
      const { cx, cy, rx, ry } = targetGeom(v);
      const pal = TARGET_SPLIT;
      const { remFrac, pop, alpha } = targetFade(v, t);
      drawTrail(ctx2, v, pal);
      ctx2.save();
      ctx2.translate(cx, cy);
      ctx2.globalAlpha = alpha;
      const gg = ctx2.createRadialGradient(0, 0, Math.max(2, rx * 0.2), 0, 0, Math.max(rx, ry) * 2.6 * pop);
      gg.addColorStop(0, `rgba(${pal.glow},.34)`);
      gg.addColorStop(0.55, `rgba(${pal.glow},.11)`);
      gg.addColorStop(1, `rgba(${pal.glow},0)`);
      ctx2.save();
      ctx2.globalCompositeOperation = 'lighter';
      ctx2.fillStyle = gg;
      ctx2.beginPath();
      ctx2.arc(0, 0, Math.max(rx, ry) * 2.6 * pop, 0, TAU);
      ctx2.fill();
      ctx2.restore();
      ctx2.save();
      ctx2.strokeStyle = rgba(pal.hot, 0.72);
      ctx2.lineWidth = Math.max(1.5, Math.min(rx, ry) * 0.065);
      ctx2.setLineDash([Math.max(4, rx * 0.32), Math.max(3, rx * 0.22)]);
      ctx2.lineDashOffset = -t * rx * 1.2;
      ctx2.beginPath();
      ctx2.ellipse(0, 0, rx * 1.2, ry * 1.2, 0, 0, TAU);
      ctx2.stroke();
      ctx2.restore();
      ctx2.save();
      ctx2.scale((rx / v.r) * pop, (ry / v.r) * pop);
      const r = v.r;
      // 两枚分核
      const drawLobe = (sx, hot) => {
        const rad = r * 0.48;
        const gr = ctx2.createRadialGradient(sx - rad * 0.3, -rad * 0.35, rad * 0.1, sx, 0, rad);
        gr.addColorStop(0, '#fff4ff');
        gr.addColorStop(0.45, hot ? '#f0c2ff' : '#d99bff');
        gr.addColorStop(0.82, '#a14dff');
        gr.addColorStop(1, '#4a168a');
        ctx2.fillStyle = gr;
        ctx2.beginPath();
        ctx2.arc(sx, 0, rad, 0, TAU);
        ctx2.fill();
        ctx2.strokeStyle = rgba(pal.hot, 0.92);
        ctx2.lineWidth = Math.max(1.8, r * 0.07);
        ctx2.stroke();
      };
      drawLobe(-r * 0.36, true);
      drawLobe(r * 0.36, false);
      // 中缝锯齿
      ctx2.strokeStyle = 'rgba(255,244,255,.94)';
      ctx2.lineWidth = Math.max(1.6, r * 0.06);
      ctx2.lineJoin = 'round';
      ctx2.beginPath();
      ctx2.moveTo(0, -r * 0.56);
      ctx2.lineTo(-r * 0.07, -r * 0.26);
      ctx2.lineTo(r * 0.07, r * 0.02);
      ctx2.lineTo(-r * 0.07, r * 0.28);
      ctx2.lineTo(0, r * 0.56);
      ctx2.stroke();
      ctx2.restore();
      ctx2.restore();
      drawTimerArc(ctx2, cx, cy, rx, ry, remFrac, pal);
      drawKindTag(ctx2, cx, cy + ry * 1.78, '分裂靶 · 打中分 2', pal.main);
      drawHitBadges(ctx2, v, t, cx, cy, rx, ry);
    }

    function drawMiniTarget(ctx2, v, t) {
      const { cx, cy, rx, ry } = targetGeom(v);
      const pal = TARGET_MINI;
      const { remFrac, pop, alpha } = targetFade(v, t);
      drawTrail(ctx2, v, pal);
      ctx2.save();
      ctx2.translate(cx, cy);
      ctx2.globalAlpha = alpha;
      const gg = ctx2.createRadialGradient(0, 0, Math.max(2, rx * 0.2), 0, 0, Math.max(rx, ry) * 2.5 * pop);
      gg.addColorStop(0, `rgba(${pal.glow},.34)`);
      gg.addColorStop(1, `rgba(${pal.glow},0)`);
      ctx2.save();
      ctx2.globalCompositeOperation = 'lighter';
      ctx2.fillStyle = gg;
      ctx2.beginPath();
      ctx2.arc(0, 0, Math.max(rx, ry) * 2.5 * pop, 0, TAU);
      ctx2.fill();
      ctx2.restore();
      ctx2.save();
      ctx2.strokeStyle = rgba(pal.hot, 0.78);
      ctx2.lineWidth = Math.max(1.4, Math.min(rx, ry) * 0.075);
      ctx2.setLineDash([Math.max(3, rx * 0.36), Math.max(2, rx * 0.24)]);
      ctx2.lineDashOffset = -t * rx * 1.8;
      ctx2.beginPath();
      ctx2.ellipse(0, 0, rx * 1.2, ry * 1.2, 0, 0, TAU);
      ctx2.stroke();
      ctx2.restore();
      ctx2.save();
      ctx2.scale((rx / v.r) * pop, (ry / v.r) * pop);
      const r = v.r;
      const body = ctx2.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.08, 0, 0, r * 0.95);
      body.addColorStop(0, '#fff4fb');
      body.addColorStop(0.38, '#ffb9ea');
      body.addColorStop(0.72, '#f06ccb');
      body.addColorStop(1, '#8a1a6a');
      ctx2.fillStyle = body;
      ctx2.beginPath();
      ctx2.arc(0, 0, r * 0.88, 0, TAU);
      ctx2.fill();
      ctx2.strokeStyle = rgba(pal.hot, 0.95);
      ctx2.lineWidth = Math.max(1.8, r * 0.085);
      ctx2.stroke();
      ctx2.font = `900 ${Math.round(r * 0.78)}px ${FONT_DISPLAY}`;
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      ctx2.lineJoin = 'round';
      ctx2.strokeStyle = 'rgba(60,8,46,.92)';
      ctx2.lineWidth = Math.max(2.4, r * 0.15);
      ctx2.strokeText('8', 0, r * 0.03);
      ctx2.fillStyle = '#ffffff';
      ctx2.fillText('8', 0, r * 0.03);
      ctx2.restore();
      ctx2.restore();
      drawTimerArc(ctx2, cx, cy, rx, ry, remFrac, pal, 0.9);
      drawHitBadges(ctx2, v, t, cx, cy, rx, ry);
    }

    function drawBossTarget(ctx2, v, t) {
      const { cx, cy, rx, ry } = targetGeom(v);
      const pal = TARGET_BOSS;
      const { pop, alpha } = targetFade(v, t);
      const hp = v.hp || [6, 6];
      const pulse = 0.5 + 0.5 * Math.sin(t * 4.6 + v.id * 0.9);
      ctx2.save();
      ctx2.translate(cx, cy);
      ctx2.globalAlpha = alpha;
      const gg = ctx2.createRadialGradient(0, 0, Math.max(3, rx * 0.2), 0, 0, Math.max(rx, ry) * (2.5 + 0.3 * pulse) * pop);
      gg.addColorStop(0, `rgba(${pal.glow},${0.34 + 0.16 * pulse})`);
      gg.addColorStop(0.5, 'rgba(255,90,60,.14)');
      gg.addColorStop(1, 'rgba(255,90,60,0)');
      ctx2.save();
      ctx2.globalCompositeOperation = 'lighter';
      ctx2.fillStyle = gg;
      ctx2.beginPath();
      ctx2.arc(0, 0, Math.max(rx, ry) * 3 * pop, 0, TAU);
      ctx2.fill();
      ctx2.restore();
      ctx2.save();
      ctx2.scale((rx / v.r) * pop, (ry / v.r) * pop);
      const r = v.r;
      // 旋转外圈警示齿
      ctx2.save();
      ctx2.rotate(t * 0.55);
      ctx2.lineCap = 'round';
      for (let i = 0; i < 12; i += 1) {
        const a0 = (i / 12) * TAU;
        const a1 = a0 + (TAU / 12) * 0.6;
        ctx2.strokeStyle = i % 2 ? 'rgba(255,216,77,.78)' : 'rgba(255,90,60,.86)';
        ctx2.lineWidth = r * 0.09;
        ctx2.beginPath();
        ctx2.arc(0, 0, r * 1.1, a0, a1);
        ctx2.stroke();
      }
      ctx2.restore();
      // 装甲圆盘
      const armor = ctx2.createRadialGradient(-r * 0.26, -r * 0.3, r * 0.08, 0, 0, r * 0.95);
      armor.addColorStop(0, '#fff2d8');
      armor.addColorStop(0.28, '#ffb37a');
      armor.addColorStop(0.55, '#e8543a');
      armor.addColorStop(0.82, '#8f1d20');
      armor.addColorStop(1, '#3a0710');
      ctx2.fillStyle = armor;
      ctx2.beginPath();
      ctx2.arc(0, 0, r * 0.86, 0, TAU);
      ctx2.fill();
      ctx2.strokeStyle = 'rgba(255,224,160,.9)';
      ctx2.lineWidth = r * 0.065;
      ctx2.stroke();
      // 装甲分瓣线
      ctx2.save();
      ctx2.rotate(-t * 0.2);
      ctx2.strokeStyle = 'rgba(48,8,12,.55)';
      ctx2.lineWidth = r * 0.04;
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * TAU + 0.2;
        ctx2.beginPath();
        ctx2.moveTo(Math.cos(a) * r * 0.34, Math.sin(a) * r * 0.34);
        ctx2.lineTo(Math.cos(a) * r * 0.82, Math.sin(a) * r * 0.82);
        ctx2.stroke();
      }
      ctx2.restore();
      // 内核
      const core = ctx2.createRadialGradient(-r * 0.09, -r * 0.12, r * 0.03, 0, 0, r * 0.34);
      core.addColorStop(0, '#ffffff');
      core.addColorStop(0.35, '#fff1a8');
      core.addColorStop(0.7, '#ffb347');
      core.addColorStop(1, '#c93a12');
      ctx2.fillStyle = core;
      ctx2.beginPath();
      ctx2.arc(0, 0, r * 0.33, 0, TAU);
      ctx2.fill();
      ctx2.strokeStyle = 'rgba(255,236,190,.95)';
      ctx2.lineWidth = r * 0.05;
      ctx2.stroke();
      // 自己剩余血量
      ctx2.font = `900 italic ${Math.round(r * 0.5)}px ${FONT_DISPLAY}`;
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      ctx2.lineJoin = 'round';
      ctx2.strokeStyle = 'rgba(40,6,10,.95)';
      ctx2.lineWidth = Math.max(3.5, r * 0.13);
      ctx2.strokeText(String(hp[mySlot] || 0), 0, r * 0.03);
      ctx2.fillStyle = '#ffffff';
      ctx2.fillText(String(hp[mySlot] || 0), 0, r * 0.03);
      ctx2.restore();
      // 屏幕坐标：自己的 6 段 HP 弧 + 对手细环
      ctx2.save();
      for (let i = 0; i < 6; i += 1) {
        const a0 = -Math.PI / 2 + (i / 6) * TAU + 0.09;
        const a1 = -Math.PI / 2 + ((i + 1) / 6) * TAU - 0.09;
        ctx2.beginPath();
        ctx2.ellipse(0, 0, rx * 1.36, ry * 1.36, 0, a0, a1);
        ctx2.strokeStyle = i < (hp[mySlot] || 0) ? (i < 2 ? '#ffd84d' : '#ff7a5c') : 'rgba(255,220,200,.18)';
        ctx2.lineWidth = Math.max(3.5, Math.min(rx, ry) * 0.085);
        ctx2.lineCap = 'butt';
        ctx2.stroke();
      }
      if ((hp[foeSlot] || 0) !== (hp[mySlot] || 0) && (hp[foeSlot] || 0) > 0) {
        const fr = clamp((hp[foeSlot] || 0) / 6, 0, 1);
        ctx2.beginPath();
        ctx2.ellipse(0, 0, rx * 1.22, ry * 1.22, 0, -Math.PI / 2, -Math.PI / 2 + TAU * fr);
        ctx2.strokeStyle = rgba(P_COLORS[foeSlot], 0.82);
        ctx2.lineWidth = 2.2;
        ctx2.stroke();
      }
      ctx2.restore();
      // BOSS 标签
      const fs = clamp(Math.min(rx, ry) * 0.3, 10, 16);
      ctx2.font = `900 italic ${fs}px ${FONT_DISPLAY}`;
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      const label = 'BOSS';
      const tw = ctx2.measureText(label).width + fs * 1.2;
      const ly = -ry * 1.36 - fs * 1.75;
      ctx2.fillStyle = 'rgba(24,4,8,.86)';
      rr(ctx2, -tw / 2, ly, tw, fs * 1.6, fs * 0.8);
      ctx2.fill();
      ctx2.strokeStyle = 'rgba(255,216,77,.85)';
      ctx2.lineWidth = 1.4;
      ctx2.stroke();
      ctx2.fillStyle = '#ffe9a8';
      ctx2.fillText(label, 0, ly + fs * 0.85);
      ctx2.restore();
    }

    function drawPickups(ctx2, t) {
      if (!S.pickups.size) return;
      for (const v of S.pickups.values()) {
        if (v.got[mySlot] === 1) continue;
        const pal = PICKUP_PAL[v.kind] || PICKUP_PAL.rapid;
        const remFrac = clamp(v.rem / Math.max(1, v.life), 0, 1);
        if (remFrac <= 0.001) continue;
        const L = S.L;
        const age = Math.max(0, t - v.firstSeen);
        const pop = age < 0.26 ? 1 + 0.36 * (1 - easeOutCubic(age / 0.26)) : 1;
        const blink = remFrac < 0.22 ? 0.58 + 0.42 * (0.5 + 0.5 * Math.sin(t * 20)) : 1;
        const bob = Math.sin(t * 2.8 + v.seed) * ryOf(v.r) * 0.1;
        const cx = L.fx + (v.x / W) * L.fw;
        const cy = L.fy + (v.y / H) * L.fh + bob;
        const rx = (v.r / W) * L.fw;
        const ry = (v.r / H) * L.fh;
        ctx2.save();
        ctx2.translate(cx, cy);
        ctx2.globalAlpha = blink;
        const gg = ctx2.createRadialGradient(0, 0, Math.max(2, rx * 0.2), 0, 0, Math.max(rx, ry) * 2.6 * pop);
        gg.addColorStop(0, rgba(pal.main, 0.32));
        gg.addColorStop(0.55, rgba(pal.main, 0.1));
        gg.addColorStop(1, rgba(pal.main, 0));
        ctx2.save();
        ctx2.globalCompositeOperation = 'lighter';
        ctx2.fillStyle = gg;
        ctx2.beginPath();
        ctx2.arc(0, 0, Math.max(rx, ry) * 2.6 * pop, 0, TAU);
        ctx2.fill();
        ctx2.restore();
        ctx2.save();
        ctx2.strokeStyle = rgba(pal.main, 0.8);
        ctx2.lineWidth = Math.max(1.5, Math.min(rx, ry) * 0.075);
        ctx2.setLineDash([Math.max(3, rx * 0.32), Math.max(3, rx * 0.24)]);
        ctx2.lineDashOffset = -t * rx * 1.9;
        ctx2.beginPath();
        ctx2.ellipse(0, 0, rx * 1.24, ry * 1.24, 0, 0, TAU);
        ctx2.stroke();
        ctx2.restore();
        ctx2.save();
        ctx2.scale((rx / v.r) * pop, (ry / v.r) * pop);
        const r = v.r;
        const body = ctx2.createRadialGradient(-r * 0.26, -r * 0.3, r * 0.08, 0, 0, r * 0.96);
        body.addColorStop(0, pal.hot);
        body.addColorStop(0.38, pal.main);
        body.addColorStop(0.78, v.kind === 'double' ? '#1f8f5a' : v.kind === 'magnet' ? '#3556b8' : '#a86a12');
        body.addColorStop(1, '#1a1230');
        ctx2.fillStyle = body;
        ctx2.beginPath();
        ctx2.arc(0, 0, r * 0.9, 0, TAU);
        ctx2.fill();
        ctx2.strokeStyle = rgba(pal.hot, 0.95);
        ctx2.lineWidth = Math.max(2, r * 0.075);
        ctx2.stroke();
        ctx2.textAlign = 'center';
        ctx2.textBaseline = 'middle';
        ctx2.lineJoin = 'round';
        ctx2.font = `900 ${Math.round(r * 0.56)}px ${FONT_UI}`;
        ctx2.strokeStyle = 'rgba(10,8,20,.9)';
        ctx2.lineWidth = Math.max(3, r * 0.16);
        ctx2.strokeText(pal.label, 0, -r * 0.06);
        ctx2.fillStyle = '#ffffff';
        ctx2.fillText(pal.label, 0, -r * 0.06);
        ctx2.font = `800 ${Math.round(r * 0.32)}px ${FONT_NUM}`;
        ctx2.strokeStyle = 'rgba(10,8,20,.9)';
        ctx2.lineWidth = Math.max(2, r * 0.1);
        ctx2.strokeText(pal.sub, 0, r * 0.46);
        ctx2.fillStyle = pal.hot;
        ctx2.fillText(pal.sub, 0, r * 0.46);
        ctx2.restore();
        ctx2.restore();
        ctx2.save();
        ctx2.translate(cx, cy);
        ctx2.strokeStyle = rgba(pal.main, 0.9);
        ctx2.lineWidth = Math.max(1.8, Math.min(rx, ry) * 0.08);
        ctx2.lineCap = 'round';
        ctx2.beginPath();
        ctx2.ellipse(0, 0, rx * 1.38, ry * 1.38, 0, -Math.PI / 2, -Math.PI / 2 + TAU * remFrac);
        ctx2.stroke();
        ctx2.restore();
        drawKindTag(ctx2, cx, cy + ry * 1.95 + 3, `拾取 · ${pal.label}`, pal.main);
      }
    }

    function drawGoldToast(ctx2, t) {
      const gt = S.goldToast;
      if (!gt) return;
      const age = t - gt.at;
      if (age > gt.dur) {
        S.goldToast = null;
        return;
      }
      const v = S.targets.get(gt.id);
      if (!v) return;
      const k = age / gt.dur;
      const alpha = Math.min(1, age / 0.12) * Math.min(1, (1 - k) / 0.25);
      const cx = S.L.fx + (v.x / W) * S.L.fw;
      const cy = S.L.fy + (v.y / H) * S.L.fh - ryOf(v.r) - 30 - Math.sin(clamp(age / 0.3, 0, 1) * Math.PI) * 5;
      ctx2.save();
      ctx2.globalAlpha = alpha;
      const fs = clamp(S.L.fw * 0.024, 11, 15);
      ctx2.font = `800 ${fs}px ${FONT_UI}`;
      const text = '金靶 +30';
      const tw = ctx2.measureText(text).width + fs * 1.5;
      const th = fs * 1.9;
      ctx2.shadowColor = 'rgba(255,190,60,.75)';
      ctx2.shadowBlur = 14;
      const gr = ctx2.createLinearGradient(cx - tw / 2, 0, cx + tw / 2, 0);
      gr.addColorStop(0, '#ffd84d');
      gr.addColorStop(0.5, '#fff6c2');
      gr.addColorStop(1, '#ffd84d');
      ctx2.fillStyle = gr;
      rr(ctx2, cx - tw / 2, cy - th / 2, tw, th, th / 2);
      ctx2.fill();
      ctx2.shadowBlur = 0;
      ctx2.fillStyle = '#3a1a06';
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      ctx2.fillText(text, cx, cy + 0.5);
      ctx2.restore();
    }

    function drawCrosshair(ctx2, t) {
      if (!S.aim.visible || S.phase === 'over' || S.over) return;
      const x = S.aim.x;
      const y = S.aim.y;
      const locked = S.aim.locked && (S.phase === 'playing' || S.phase === 'overtime');
      const col = locked ? '#ffd84d' : P_COLORS[mySlot];
      const base = clamp(Math.min(S.L.fw, S.L.fh) * 0.047, 15, 30);
      const rec = S.aim.recoil;
      ctx2.save();
      ctx2.translate(x, y);
      // 光晕
      const gl = ctx2.createRadialGradient(0, 0, 0, 0, 0, base * 2.6);
      gl.addColorStop(0, rgba(col, 0.2));
      gl.addColorStop(0.5, rgba(col, 0.07));
      gl.addColorStop(1, rgba(col, 0));
      ctx2.save();
      ctx2.globalCompositeOperation = 'lighter';
      ctx2.fillStyle = gl;
      ctx2.beginPath();
      ctx2.arc(0, 0, base * 2.6, 0, TAU);
      ctx2.fill();
      ctx2.restore();
      // 旋转外环（4 段）
      ctx2.save();
      ctx2.rotate(t * (locked ? 2.1 : 0.7));
      ctx2.strokeStyle = col;
      ctx2.lineWidth = 2.3;
      ctx2.lineCap = 'round';
      const rr1 = base * (1.2 + rec * 0.28);
      for (let i = 0; i < 4; i += 1) {
        ctx2.beginPath();
        ctx2.arc(0, 0, rr1, i * (Math.PI / 2) + 0.3, (i + 1) * (Math.PI / 2) - 0.3);
        ctx2.stroke();
      }
      ctx2.restore();
      // 十字刻度
      ctx2.strokeStyle = rgba(col, 0.95);
      ctx2.lineWidth = 2;
      ctx2.lineCap = 'round';
      const r0 = base * 0.48 + rec * 5;
      const r1 = base * 0.84 + rec * 5;
      for (let i = 0; i < 4; i += 1) {
        const a = i * (Math.PI / 2);
        ctx2.beginPath();
        ctx2.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
        ctx2.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
        ctx2.stroke();
      }
      // 中心点
      ctx2.fillStyle = '#fff8ee';
      ctx2.beginPath();
      ctx2.arc(0, 0, Math.max(2, base * 0.1), 0, TAU);
      ctx2.fill();
      // 锁定菱形
      if (locked) {
        ctx2.save();
        ctx2.rotate(Math.PI / 4 + t * 1.2);
        ctx2.strokeStyle = 'rgba(255,216,77,.9)';
        ctx2.lineWidth = 1.6;
        const d = base * 0.9;
        ctx2.strokeRect(-d * 0.34, -d * 0.34, d * 0.68, d * 0.68);
        ctx2.restore();
      }
      // 命中确认 X
      const hk = 1 - (t - S.hitMarkAt) / 0.22;
      if (hk > 0) {
        ctx2.save();
        ctx2.strokeStyle = rgba('#fff8e0', hk);
        ctx2.lineWidth = 3;
        ctx2.lineCap = 'round';
        const r = base * (1.0 + (1 - hk) * 0.35);
        for (let i = 0; i < 4; i += 1) {
          const a = Math.PI / 4 + i * (Math.PI / 2);
          ctx2.beginPath();
          ctx2.moveTo(Math.cos(a) * r * 0.62, Math.sin(a) * r * 0.62);
          ctx2.lineTo(Math.cos(a) * r, Math.sin(a) * r);
          ctx2.stroke();
        }
        ctx2.restore();
      }
      // 冷却/过快提示
      const rk = 1 - (t - S.aim.rapidAt) / 0.32;
      if (rk > 0) {
        ctx2.save();
        ctx2.globalAlpha = Math.min(1, rk * 1.6);
        ctx2.font = `800 ${clamp(base * 0.62, 11, 15)}px ${FONT_UI}`;
        ctx2.textAlign = 'center';
        ctx2.textBaseline = 'bottom';
        ctx2.lineJoin = 'round';
        ctx2.strokeStyle = 'rgba(10,7,20,.9)';
        ctx2.lineWidth = 4;
        ctx2.strokeText('太快了', 0, -base * 1.55);
        ctx2.fillStyle = '#ffd0c8';
        ctx2.fillText('太快了', 0, -base * 1.55);
        ctx2.restore();
      }
      ctx2.restore();
    }

    /* ------------------------------ 覆盖层 / 文字 ------------------------------ */
    function drawFieldDynamics(ctx2, t) {
      const L = S.L;
      const { fx, fy, fw, fh } = L;
      ctx2.save();
      rr(ctx2, fx, fy, fw, fh, 12);
      ctx2.clip();
      // 扫描线
      const sy = fy + ((t * 0.16) % 1) * fh;
      const lg = ctx2.createLinearGradient(0, sy - 36, 0, sy + 36);
      lg.addColorStop(0, 'rgba(120,230,255,0)');
      lg.addColorStop(0.5, 'rgba(160,240,255,.075)');
      lg.addColorStop(1, 'rgba(120,230,255,0)');
      ctx2.fillStyle = lg;
      ctx2.fillRect(fx, sy - 36, fw, 72);
      ctx2.fillStyle = 'rgba(200,250,255,.1)';
      ctx2.fillRect(fx, sy - 0.6, fw, 1.2);

      // 雷达扩散
      for (const offset of [0.0, 0.5]) {
        const ph = ((t * 0.42 + offset) % 1 + 1) % 1;
        const rx = fw * (0.16 + 0.62 * easeOutCubic(ph));
        const ry = fh * (0.16 + 0.62 * easeOutCubic(ph));
        ctx2.strokeStyle = `rgba(255,244,230,${0.11 * (1 - ph)})`;
        ctx2.lineWidth = 1.2;
        ctx2.beginPath();
        ctx2.ellipse(fx + fw / 2, fy + fh / 2, rx, ry, 0, 0, TAU);
        ctx2.stroke();
      }

      // 加时：中央聚焦 + 旋转金芒
      if (S.phase === 'overtime') {
        const c = fieldCenter();
        const pulse = 0.5 + 0.5 * Math.sin(t * 4.4);
        ctx2.save();
        const focus = ctx2.createRadialGradient(c.x, c.y, 0, c.x, c.y, Math.max(fw, fh) * 0.6);
        focus.addColorStop(0, 'rgba(255,216,77,.20)');
        focus.addColorStop(0.32, 'rgba(255,170,70,.10)');
        focus.addColorStop(0.62, 'rgba(8,5,18,.32)');
        focus.addColorStop(1, 'rgba(8,5,18,.72)');
        ctx2.fillStyle = focus;
        ctx2.fillRect(fx, fy, fw, fh);
        ctx2.save();
        ctx2.globalCompositeOperation = 'lighter';
        ctx2.translate(c.x, c.y);
        ctx2.rotate(t * 0.24);
        for (let i = 0; i < 14; i += 1) {
          const a = (i / 14) * TAU;
          const r1 = Math.min(fw, fh) * 0.12;
          const r2 = Math.max(fw, fh) * 0.72;
          const al = 0.05 + 0.035 * Math.sin(t * 2.2 + i * 1.3);
          ctx2.strokeStyle = `rgba(255,220,130,${al})`;
          ctx2.lineWidth = 1.5;
          ctx2.beginPath();
          ctx2.moveTo(Math.cos(a) * r1 * (fw / Math.max(fw, fh)), Math.sin(a) * r1 * (fh / Math.max(fw, fh)));
          ctx2.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
          ctx2.stroke();
        }
        ctx2.restore();
        ctx2.restore();
        void pulse;
      }
      // S2 阶段 2：Boss 狂潮警戒斜纹（场内上下沿）
      if (S.isS2 && S.phase === 'playing' && S.stage >= 2) {
        ctx2.save();
        ctx2.globalAlpha = 0.16 + 0.08 * Math.sin(t * 4.2);
        ctx2.strokeStyle = '#ff6a4a';
        ctx2.lineWidth = 2;
        const step = 46;
        const off = (t * 38) % step;
        ctx2.beginPath();
        for (let x = fx - step + off; x < fx + fw + step; x += step) {
          ctx2.moveTo(x, fy + 9);
          ctx2.lineTo(x + 20, fy + 29);
          ctx2.moveTo(x, fy + fh - 9);
          ctx2.lineTo(x + 20, fy + fh - 29);
        }
        ctx2.stroke();
        ctx2.restore();
      }
      ctx2.restore();
    }

    function drawS2Tints(ctx2, t) {
      if (!S.isS2) return;
      const w = S.w;
      const h = S.h;
      // Fever（我这里）：洋红/金边脉动
      if ((S.feverMs[mySlot] || 0) > 0) {
        const pulse = 0.5 + 0.5 * Math.sin(t * 10);
        const a = 0.16 + 0.1 * pulse;
        let lg = ctx2.createLinearGradient(0, 0, w * 0.14, 0);
        lg.addColorStop(0, `rgba(255,80,190,${a})`);
        lg.addColorStop(1, 'rgba(255,80,190,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(0, 0, w * 0.14, h);
        lg = ctx2.createLinearGradient(w, 0, w - w * 0.14, 0);
        lg.addColorStop(0, `rgba(255,216,77,${a})`);
        lg.addColorStop(1, 'rgba(255,216,77,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(w - w * 0.14, 0, w * 0.14, h);
        lg = ctx2.createLinearGradient(0, 0, 0, h * 0.14);
        lg.addColorStop(0, `rgba(255,120,220,${a * 0.8})`);
        lg.addColorStop(1, 'rgba(255,120,220,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(0, 0, w, h * 0.14);
        lg = ctx2.createLinearGradient(0, h, 0, h - h * 0.14);
        lg.addColorStop(0, `rgba(255,180,80,${a * 0.8})`);
        lg.addColorStop(1, 'rgba(255,180,80,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(0, h - h * 0.14, w, h * 0.14);
      }
      // 超载（我这里）：金白电光上下边
      if ((S.overdriveMs[mySlot] || 0) > 0) {
        const pulse = 0.5 + 0.5 * Math.sin(t * 14);
        const a = 0.1 + 0.08 * pulse;
        let lg = ctx2.createLinearGradient(0, 0, 0, h * 0.12);
        lg.addColorStop(0, `rgba(255,236,150,${a})`);
        lg.addColorStop(1, 'rgba(255,236,150,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(0, 0, w, h * 0.12);
        lg = ctx2.createLinearGradient(0, h, 0, h - h * 0.12);
        lg.addColorStop(0, `rgba(255,236,150,${a})`);
        lg.addColorStop(1, 'rgba(255,236,150,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(0, h - h * 0.12, w, h * 0.12);
      }
      // 阶段 2：红色警戒呼吸（弱）
      if (S.phase === 'playing' && S.stage >= 2) {
        const a = 0.05 + 0.04 * (0.5 + 0.5 * Math.sin(t * 3.4));
        const lg = ctx2.createLinearGradient(0, 0, 0, h * 0.1);
        lg.addColorStop(0, `rgba(255,70,60,${a})`);
        lg.addColorStop(1, 'rgba(255,70,60,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(0, 0, w, h * 0.1);
      }
    }

    function drawScreenTints(ctx2, t) {
      const w = S.w;
      const h = S.h;
      const ot = S.phase === 'overtime';
      const finalTen = S.phase === 'playing' && S.finalTen;
      if (ot) {
        const pulse = 0.5 + 0.5 * Math.sin(t * 5);
        const a = 0.1 + 0.07 * pulse;
        const edges = [
          [0, 0, w, h * 0.16, 0, 1],
          [0, h, w, h * 0.16, 0, -1],
          [0, 0, w * 0.12, h, 1, 0],
          [w, 0, w * 0.12, h, -1, 0],
        ];
        for (const [x0, y0, ww, hh, dx, dy] of edges) {
          const gr = dx || dy;
          let lg;
          if (dy === 1) lg = ctx2.createLinearGradient(0, 0, 0, h * 0.16);
          else if (dy === -1) lg = ctx2.createLinearGradient(0, h, 0, h - h * 0.16);
          else if (dx === 1) lg = ctx2.createLinearGradient(0, 0, w * 0.12, 0);
          else lg = ctx2.createLinearGradient(w, 0, w - w * 0.12, 0);
          lg.addColorStop(0, `rgba(255,200,70,${a + 0.08})`);
          lg.addColorStop(1, 'rgba(255,200,70,0)');
          ctx2.fillStyle = lg;
          ctx2.fillRect(x0, y0, ww, hh);
          void gr;
        }
      } else if (finalTen) {
        const urgency = 1 - S.left / 10000;
        const pulse = 0.5 + 0.5 * Math.sin(t * (5 + urgency * 5));
        const a = 0.1 + 0.12 * pulse;
        let lg = ctx2.createLinearGradient(0, 0, 0, h * 0.18);
        lg.addColorStop(0, `rgba(255,40,70,${a})`);
        lg.addColorStop(1, 'rgba(255,40,70,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(0, 0, w, h * 0.18);
        lg = ctx2.createLinearGradient(0, h, 0, h - h * 0.18);
        lg.addColorStop(0, `rgba(255,40,70,${a})`);
        lg.addColorStop(1, 'rgba(255,40,70,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(0, h - h * 0.18, w, h * 0.18);
        lg = ctx2.createLinearGradient(0, 0, w * 0.12, 0);
        lg.addColorStop(0, `rgba(255,40,70,${a * 0.9})`);
        lg.addColorStop(1, 'rgba(255,40,70,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(0, 0, w * 0.12, h);
        lg = ctx2.createLinearGradient(w, 0, w - w * 0.12, 0);
        lg.addColorStop(0, `rgba(255,40,70,${a * 0.9})`);
        lg.addColorStop(1, 'rgba(255,40,70,0)');
        ctx2.fillStyle = lg;
        ctx2.fillRect(w - w * 0.12, 0, w * 0.12, h);
      }
    }

    function showBanner(text, sub, color, dur = 1.2, y = 0.34, scale = 1) {
      S.banners = { text, sub: sub || '', color: color || '#fff4e6', at: S.time, dur: Math.max(0.3, dur), y, scale };
    }

    function drawBanner(ctx2, t) {
      const b = S.banners;
      if (!b) return;
      const age = t - b.at;
      if (age > b.dur) {
        S.banners = null;
        return;
      }
      const L = S.L;
      const fin = clamp(age / 0.16, 0, 1);
      const fout = clamp((b.dur - age) / 0.26, 0, 1);
      const alpha = Math.min(fin, fout);
      const pop = 0.82 + 0.18 * easeOutBack(clamp(age / 0.3, 0, 1));
      const x = L.fx + L.fw / 2;
      const y = L.fy + L.fh * b.y;
      const size = clamp(Math.min(L.fw * 0.135, L.fh * 0.2), 30, 104) * (b.scale || 1);
      ctx2.save();
      ctx2.globalAlpha = alpha;
      ctx2.translate(x, y);
      ctx2.scale(pop, pop);
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      ctx2.font = `900 italic ${size}px ${FONT_DISPLAY}`;
      const tw = ctx2.measureText(b.text).width;
      // 底衬暗带
      const slab = ctx2.createLinearGradient(-tw / 2 - 46, 0, tw / 2 + 46, 0);
      slab.addColorStop(0, 'rgba(6,4,14,0)');
      slab.addColorStop(0.2, 'rgba(6,4,14,.62)');
      slab.addColorStop(0.8, 'rgba(6,4,14,.62)');
      slab.addColorStop(1, 'rgba(6,4,14,0)');
      ctx2.fillStyle = slab;
      ctx2.fillRect(-tw / 2 - 46, -size * 0.64, tw + 92, size * 1.28);
      // 字
      ctx2.lineJoin = 'round';
      ctx2.strokeStyle = 'rgba(6,4,14,.94)';
      ctx2.lineWidth = Math.max(6, size * 0.15);
      ctx2.strokeText(b.text, 0, 0);
      ctx2.shadowColor = rgba(b.color, 0.9);
      ctx2.shadowBlur = size * 0.42;
      ctx2.strokeStyle = rgba(b.color, 0.95);
      ctx2.lineWidth = Math.max(2.4, size * 0.055);
      ctx2.strokeText(b.text, 0, 0);
      ctx2.shadowBlur = 0;
      const grad = ctx2.createLinearGradient(0, -size * 0.55, 0, size * 0.45);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.5, '#fff4e6');
      grad.addColorStop(1, b.color);
      ctx2.fillStyle = grad;
      ctx2.fillText(b.text, 0, 0);
      if (b.sub) {
        const ss = clamp(size * 0.27, 11, 22);
        ctx2.font = `800 ${ss}px ${FONT_UI}`;
        ctx2.shadowColor = 'rgba(0,0,0,.9)';
        ctx2.shadowBlur = 8;
        ctx2.fillStyle = 'rgba(255,244,230,.94)';
        ctx2.fillText(b.sub, 0, size * 0.62);
        ctx2.shadowBlur = 0;
      }
      ctx2.restore();
    }

    function drawAttract(ctx2, t) {
      const L = S.L;
      const c = { x: L.fx + L.fw / 2, y: L.fy + L.fh * 0.48 };
      // 待机时的幽灵光靶（纯装饰）
      const spots = [
        [0.22, 0.3, 'normal', 0.9],
        [0.78, 0.26, 'gold', 1.3],
        [0.5, 0.58, 'normal', 1.7],
        [0.34, 0.72, 'normal', 2.3],
        [0.68, 0.68, 'normal', 2.9],
      ];
      for (const [ux, uy, kind, ph] of spots) {
        const x = L.fx + L.fw * (ux + 0.035 * Math.sin(t * 0.7 + ph));
        const y = L.fy + L.fh * (uy + 0.03 * Math.cos(t * 0.9 + ph * 1.3));
        const r = kind === 'gold' ? 44 : 34;
        const rx = rxOf(r);
        const ry = ryOf(r);
        const gold = kind === 'gold';
        ctx2.save();
        ctx2.translate(x, y);
        ctx2.globalAlpha = 0.9;
        const gg = ctx2.createRadialGradient(0, 0, 2, 0, 0, Math.max(rx, ry) * 3);
        gg.addColorStop(0, gold ? 'rgba(255,216,77,.36)' : 'rgba(255,122,90,.28)');
        gg.addColorStop(1, 'rgba(255,122,90,0)');
        ctx2.save();
        ctx2.globalCompositeOperation = 'lighter';
        ctx2.fillStyle = gg;
        ctx2.beginPath();
        ctx2.arc(0, 0, Math.max(rx, ry) * 3, 0, TAU);
        ctx2.fill();
        ctx2.restore();
        const body = ctx2.createRadialGradient(-rx * 0.3, -ry * 0.3, rx * 0.1, 0, 0, rx * 1.05);
        if (gold) {
          body.addColorStop(0, '#fffdf0');
          body.addColorStop(0.55, '#ffd84d');
          body.addColorStop(1, '#c96a12');
        } else {
          body.addColorStop(0, '#fff9f2');
          body.addColorStop(0.55, '#ff8a63');
          body.addColorStop(1, '#b0283a');
        }
        ctx2.fillStyle = body;
        ctx2.beginPath();
        ctx2.ellipse(0, 0, rx * 0.86, ry * 0.92, 0, 0, TAU);
        ctx2.fill();
        ctx2.strokeStyle = rgba(gold ? '#fff3b0' : '#ffb08a', 0.8);
        ctx2.lineWidth = 2;
        ctx2.setLineDash([rx * 0.4, rx * 0.24]);
        ctx2.lineDashOffset = t * 24;
        ctx2.beginPath();
        ctx2.ellipse(0, 0, rx * 1.18, ry * 1.18, 0, 0, TAU);
        ctx2.stroke();
        ctx2.setLineDash([]);
        ctx2.font = `900 ${clamp(Math.min(ry * 0.7, rx * 1.0), 10, 40)}px ${FONT_DISPLAY}`;
        ctx2.textAlign = 'center';
        ctx2.textBaseline = 'middle';
        ctx2.fillStyle = 'rgba(42,14,14,.95)';
        ctx2.fillText(gold ? '30' : '10', 0, ry * 0.03);
        ctx2.restore();
      }
      // 标题
      ctx2.save();
      ctx2.globalAlpha = 0.94;
      ctx2.translate(c.x, c.y - L.fh * 0.06);
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      const size = clamp(Math.min(L.fw * 0.11, L.fh * 0.16), 28, 72);
      ctx2.font = `900 italic ${size}px ${FONT_DISPLAY}`;
      ctx2.lineJoin = 'round';
      ctx2.strokeStyle = 'rgba(6,4,14,.92)';
      ctx2.lineWidth = size * 0.16;
      ctx2.strokeText('NEON RANGE', 0, 0);
      const grad = ctx2.createLinearGradient(0, -size * 0.6, 0, size * 0.5);
      grad.addColorStop(0, '#fff8e8');
      grad.addColorStop(0.55, '#ffcf6a');
      grad.addColorStop(1, '#ff6b6b');
      ctx2.shadowColor = 'rgba(255,130,100,.85)';
      ctx2.shadowBlur = size * 0.4;
      ctx2.fillStyle = grad;
      ctx2.fillText('NEON RANGE', 0, 0);
      ctx2.shadowBlur = 0;
      ctx2.font = `800 ${Math.max(12, size * 0.32)}px ${FONT_UI}`;
      ctx2.fillStyle = 'rgba(255,244,230,.9)';
      ctx2.fillText('霓 虹 靶 场', 0, size * 0.72);
      ctx2.font = `700 ${Math.max(10, size * 0.22)}px ${FONT_UI}`;
      ctx2.fillStyle = 'rgba(255,216,77,.86)';
      ctx2.globalAlpha = 0.6 + 0.4 * Math.abs(Math.sin(t * 2.2));
      ctx2.fillText('准 备 开 战 …', 0, size * 1.25);
      ctx2.restore();
    }

    function drawFlash(ctx2, t) {
      const f = S.flash;
      if (!f) return;
      const k = 1 - (t - f.at) / f.dur;
      if (k <= 0) {
        S.flash = null;
        return;
      }
      ctx2.save();
      ctx2.globalCompositeOperation = 'lighter';
      ctx2.fillStyle = `rgba(${f.color[0]},${f.color[1]},${f.color[2]},${f.alpha * k})`;
      ctx2.fillRect(0, 0, S.w, S.h);
      ctx2.restore();
    }

    function drawOver(ctx2, t) {
      const o = S.over;
      if (!o) return;
      const age = t - o.at;
      if (age < 0.1) return;
      const k = easeOutCubic(clamp((age - 0.1) / 0.5, 0, 1));
      const cx = S.L.fx + S.L.fw / 2;
      const cy = S.L.fy + S.L.fh * 0.44;
      const col = o.outcome === 'win' ? P_COLORS[mySlot] : o.outcome === 'lose' ? '#aab6dc' : '#ffd84d';
      ctx2.save();
      ctx2.fillStyle = `rgba(5,4,15,${0.56 * k})`;
      ctx2.fillRect(0, 0, S.w, S.h);
      const rg = ctx2.createRadialGradient(cx, cy, 0, cx, cy, Math.max(S.L.fw, S.L.fh) * 0.62);
      rg.addColorStop(0, rgba(col, 0.3 * k));
      rg.addColorStop(0.5, rgba(col, 0.1 * k));
      rg.addColorStop(1, rgba(col, 0));
      ctx2.fillStyle = rg;
      ctx2.fillRect(0, 0, S.w, S.h);
      ctx2.restore();

      drawConfetti(ctx2);

      ctx2.save();
      ctx2.translate(cx, cy + (1 - k) * 16);
      ctx2.globalAlpha = k;
      ctx2.textAlign = 'center';
      ctx2.textBaseline = 'middle';
      const big = o.outcome === 'win' ? 'WIN' : o.outcome === 'lose' ? 'LOSE' : 'DRAW';
      const cn = o.outcome === 'win' ? '胜利！' : o.outcome === 'lose' ? '惜败' : '平局';
      const size = clamp(Math.min(S.L.fw * 0.25, S.L.fh * 0.34), 58, 184);
      ctx2.font = `900 italic ${size}px ${FONT_DISPLAY}`;
      ctx2.lineJoin = 'round';
      ctx2.strokeStyle = 'rgba(6,4,14,.94)';
      ctx2.lineWidth = Math.max(7, size * 0.13);
      ctx2.strokeText(big, 0, -size * 0.14);
      ctx2.shadowColor = rgba(col, 0.95);
      ctx2.shadowBlur = size * 0.38;
      ctx2.strokeStyle = rgba(col, 0.95);
      ctx2.lineWidth = Math.max(2.6, size * 0.05);
      ctx2.strokeText(big, 0, -size * 0.14);
      ctx2.shadowBlur = 0;
      const grad = ctx2.createLinearGradient(0, -size * 0.66, 0, size * 0.3);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.45, '#fff4e6');
      grad.addColorStop(1, o.outcome === 'lose' ? '#b9c4e6' : col);
      ctx2.fillStyle = grad;
      ctx2.fillText(big, 0, -size * 0.14);
      const s1 = clamp(size * 0.2, 15, 30);
      ctx2.font = `800 ${s1}px ${FONT_UI}`;
      ctx2.shadowColor = 'rgba(0,0,0,.8)';
      ctx2.shadowBlur = 10;
      ctx2.fillStyle = '#fff4e6';
      ctx2.fillText(`${cn}  ${o.summary}`, 0, size * 0.5);
      if (o.overtime) {
        const s2 = clamp(size * 0.15, 12, 20);
        ctx2.font = `800 ${s2}px ${FONT_UI}`;
        ctx2.fillStyle = rgba('#ffd84d', 0.96);
        ctx2.shadowColor = 'rgba(255,180,50,.8)';
        ctx2.fillText(o.golden ? '金 靶 加 时 · 金 靶 绝 杀' : '金 靶 加 时 · 无 人 命 中', 0, size * 0.5 + s1 * 1.7);
      }
      ctx2.shadowBlur = 0;
      ctx2.restore();
    }

    /* ------------------------------ 渲染一帧 ------------------------------ */
    function render() {
      if (!S.hasLayout || !backdrop) return;
      const t = S.time;
      const L = S.L;
      const dpr = S.dpr;
      const w = S.w;
      const h = S.h;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      // 震屏
      const sh = S.shake;
      const shx = sh > 0.05 ? Math.sin(t * 113.7) * sh : 0;
      const shy = sh > 0.05 ? Math.cos(t * 87.3) * sh * 0.8 : 0;
      g.save();
      g.translate(shx, shy);
      // 背景（含过扫描）
      g.drawImage(backdrop, -PAD, -PAD, w + PAD * 2, h + PAD * 2);
      // 环境动态：灯笼 / 光尘
      drawLanterns(g, t);
      drawMotes(g, t, S.lastDt || 0.016);
      // 靶场动态层
      drawFieldDynamics(g, t);
      if (!S.hasState) {
        drawAttract(g, t);
      } else {
        drawTargets(g, t);
        drawGoldToast(g, t);
      }
      // 粒子 / 飘字
      drawParts(g, t);
      // 屏幕边缘紧张化
      drawScreenTints(g, t);
      // S2：Fever / 超载 / 阶段 2 警戒
      drawS2Tints(g, t);
      // 枪手与准星
      if (S.hasLayout) {
        drawGunner(g, t);
        if (!S.over) drawCrosshair(g, t);
      }
      // 公告
      drawBanner(g, t);
      // 闪光
      drawFlash(g, t);
      // 结束覆盖
      drawOver(g, t);
      g.restore();
    }

    /* ------------------------------ HUD ------------------------------ */
    const hudCache = S.hudCache;
    function setText(node, key, value) {
      if (!node) return;
      if (hudCache[key] === value) return;
      hudCache[key] = value;
      node.textContent = value;
    }
    function popClass(node, cls) {
      if (!node) return;
      try {
        node.classList.remove(cls);
        void node.offsetWidth;
        node.classList.add(cls);
      } catch {
        /* ignore */
      }
    }

    function updateHud() {
      const phase = S.phase;
      const left = Math.max(0, Math.round(S.left));
      if (root.dataset.phase !== phase) root.dataset.phase = phase;
      const finalFlag = S.phase === 'playing' && S.finalTen ? '1' : '0';
      if (root.dataset.final !== finalFlag) root.dataset.final = finalFlag;
      const otFlag = S.phase === 'overtime' || (S.phase === 'over' && S.over && S.over.overtime) ? '1' : '0';
      if (root.dataset.ot !== otFlag) root.dataset.ot = otFlag;
      if (root.dataset.timeLeft !== String(left)) root.dataset.timeLeft = String(left);

      // 分数
      for (const slot of [0, 1]) {
        const sc = Math.max(0, Math.round(S.scores[slot] || 0));
        if (hudCache[`score${slot}`] !== sc) {
          const prev = hudCache[`score${slot}`];
          hudCache[`score${slot}`] = sc;
          el.scores[slot].textContent = String(sc);
          root.dataset[`score${slot}`] = String(sc);
          if (prev != null && sc > prev) popClass(el.scores[slot], 'is-pop');
        }
        const combo = Math.max(0, Math.round(S.combos[slot] || 0));
        if (hudCache[`combo${slot}`] !== combo) {
          const prev = hudCache[`combo${slot}`];
          hudCache[`combo${slot}`] = combo;
          el.combos[slot].textContent = String(combo);
          root.dataset[`combo${slot}`] = String(combo);
          el.chips[slot].classList.toggle('is-idle', combo <= 0);
          el.chips[slot].classList.toggle('is-hot', combo >= 10);
          if (prev != null && combo > prev) popClass(el.chips[slot], 'is-pop');
          else if (prev != null && combo < prev) popClass(el.chips[slot], 'is-break');
        }
        const mult = Math.max(1, Math.round(num(S.mults[slot], 1) * 10) / 10);
        const multTxt = `×${mult.toFixed(1)}`;
        if (hudCache[`mult${slot}`] !== multTxt) {
          hudCache[`mult${slot}`] = multTxt;
          el.mults[slot].textContent = multTxt;
        }
      }

      // 时钟
      let timeTxt = '60';
      let label = '剩余时间';
      let tag = '金靶 +30 · 同分金靶加时';
      let frac = 1;
      let clockMode = '';
      let goldFlash = false;
      if (phase === 'boot') {
        timeTxt = '60';
        label = '准备时间';
        tag = '金靶 +30 · 同分金靶加时';
        frac = 1;
      } else if (phase === 'playing') {
        if (S.finalTen) {
          timeTxt = (Math.max(0, S.left) / 1000).toFixed(1);
          label = '最后冲刺';
          tag = '最后 10 秒 · 别断连击！';
          clockMode = 'is-final';
          frac = clamp(S.left / MATCH_MS, 0, 1);
        } else {
          timeTxt = String(Math.max(0, Math.ceil(S.left / 1000)));
          label = '剩余时间';
          if (S.isS2) {
            label = ['热身', '提速', 'BOSS 狂潮'][S.stage] || '剩余时间';
            if (S.time - S.goldFlashAt < 1.4) {
              tag = S.stage >= 2 ? '金靶狂潮！命中 +30' : '金靶出现！命中 +30';
              goldFlash = true;
            } else if (S.stage >= 2) {
              tag = 'BOSS 狂潮 · 金靶概率↑ · 小心炸弹';
            } else if (S.stage === 1) {
              tag = '提速 · 光靶更快更密';
            } else {
              tag = '热身 · 盾靶 / 分裂靶 / 炸弹靶';
            }
          } else if (S.time - S.goldFlashAt < 1.4) {
            tag = '金靶出现！命中 +30';
            goldFlash = true;
          } else {
            tag = '金靶 +30 · 同分金靶加时';
          }
          frac = clamp(S.left / MATCH_MS, 0, 1);
        }
      } else if (phase === 'overtime') {
        timeTxt = (Math.max(0, S.left) / 1000).toFixed(1);
        label = '金靶加时';
        tag = '先命中中央金靶者获胜';
        clockMode = 'is-ot';
        frac = clamp(S.left / OVERTIME_MS, 0, 1);
      } else {
        timeTxt = '0.0';
        label = '本局结束';
        tag = '看结算';
        clockMode = 'is-over';
        frac = 0;
      }
      setText(el.time, 'time', timeTxt);
      setText(el.label, 'label', label);
      setText(el.tag, 'tag', tag);
      if (hudCache.clockMode !== clockMode) {
        hudCache.clockMode = clockMode;
        el.clock.classList.toggle('is-final', clockMode === 'is-final');
        el.clock.classList.toggle('is-ot', clockMode === 'is-ot');
        el.clock.classList.toggle('is-over', clockMode === 'is-over');
      }
      if (hudCache.goldFlash !== goldFlash) {
        hudCache.goldFlash = goldFlash;
        el.clock.classList.toggle('is-gold', goldFlash);
      }
      if (hudCache.frac !== frac.toFixed(4)) {
        hudCache.frac = frac.toFixed(4);
        el.bar.style.transform = `scaleX(${frac.toFixed(4)})`;
      }

      // ---- S2 HUD：阶段 / 增益 / 超载按钮 ----
      const s2Flag = S.isS2 ? '1' : '0';
      if (root.dataset.s2 !== s2Flag) root.dataset.s2 = s2Flag;
      const stageNow = !S.isS2 ? -1 : S.phase === 'playing' ? S.stage : 2;
      for (let i = 0; i < 3; i += 1) {
        const st = stageNow < 0 ? 'off' : i === stageNow ? 'on' : i < stageNow ? 'done' : 'todo';
        const key = `stageDot${i}`;
        if (hudCache[key] !== st) {
          hudCache[key] = st;
          const node = el.stageDots[i];
          if (node) {
            node.classList.toggle('is-on', st === 'on');
            node.classList.toggle('is-done', st === 'done');
            node.classList.toggle('is-todo', st === 'todo');
          }
        }
      }
      for (const slot of [0, 1]) {
        const b = S.buffs[slot] || { rapid: 0, double: 0, magnet: 0 };
        const secs = (ms) => Math.max(0, Math.ceil((ms || 0) / 1000));
        const parts = [
          ['rapid', S.isS2 && (b.rapid || 0) > 0, `连发 ${secs(b.rapid)}s`],
          ['double', S.isS2 && (b.double || 0) > 0, `双倍 ${secs(b.double)}s`],
          ['magnet', S.isS2 && (b.magnet || 0) > 0, `磁力 ${secs(b.magnet)}s`],
          ['fever', S.isS2 && (S.feverMs[slot] || 0) > 0, 'FEVER'],
          ['od', S.isS2 && (S.overdriveMs[slot] || 0) > 0, `超载 ${secs(S.overdriveMs[slot])}s`],
        ];
        let activeCount = 0;
        for (const [kind, on, text] of parts) {
          if (on) activeCount += 1;
          const key = `buff:${slot}:${kind}:${on ? text : ''}`;
          if (hudCache[key] !== '1') {
            // 清理同项旧 key 的文本变化通过键值对比完成：保存最新文本
            hudCache[key] = '1';
            hudCache[`buffTxt:${slot}:${kind}`] = on ? text : '';
            const node = el.buffs[slot][kind];
            if (node) {
              node.classList.toggle('is-on', !!on);
              if (on) node.textContent = text;
            }
          }
        }
        const emptyKey = `statusEmpty${slot}`;
        const empty = activeCount === 0;
        if (hudCache[emptyKey] !== empty) {
          hudCache[emptyKey] = empty;
          el.status[slot].classList.toggle('is-empty', empty);
        }
      }
      // 超载按钮：充能环 + 就绪/生效状态
      const charge = S.isS2 ? Math.max(0, Math.min(100, Math.round(S.charge[mySlot] || 0))) : 0;
      const odOn = S.isS2 && (S.overdriveMs[mySlot] || 0) > 0;
      const odReady = S.isS2 && charge >= 100 && !odOn && (S.phase === 'playing' || S.phase === 'overtime');
      const odTenth = odOn ? Math.ceil((S.overdriveMs[mySlot] || 0) / 100) : 0;
      const odKey = `${charge}|${odOn ? 1 : 0}|${odTenth}|${odReady ? 1 : 0}|${S.isS2 ? 1 : 0}`;
      if (hudCache.odKey !== odKey) {
        hudCache.odKey = odKey;
        if (el.od) {
          el.od.hidden = !S.isS2;
          el.od.classList.toggle('is-ready', odReady);
          el.od.classList.toggle('is-active', odOn);
          el.od.classList.toggle('is-locked', !odReady && !odOn);
          el.od.style.setProperty('--charge', String(charge / 100));
          el.od.style.setProperty('--charge-deg', `${(charge * 3.6).toFixed(1)}deg`);
          el.od.dataset.charge = String(charge);
          el.od.dataset.ready = odReady ? '1' : '0';
          el.od.dataset.active = odOn ? '1' : '0';
          if (el.odSub) {
            el.odSub.textContent = odOn
              ? `生效 ${(Math.max(0, S.overdriveMs[mySlot]) / 1000).toFixed(1)}s`
              : charge >= 100
                ? '就绪 · 空格/点击'
                : `充能 ${charge}%`;
          }
          el.od.setAttribute(
            'aria-label',
            odOn ? '超载生效中' : charge >= 100 ? '超载已就绪，点击或按空格触发' : `超载充能 ${charge}%`,
          );
          if (odReady && !hudCache.odReadyPrev) {
            hudCache.odReadyPrev = true;
            popClass(el.od, 'is-ping');
          } else if (!odReady) {
            hudCache.odReadyPrev = false;
          }
        }
      }
    }

    /* ------------------------------ 事件处理 ------------------------------ */
    function onHitEvent(evt, t) {
      const slot = evt.slot === 1 ? 1 : 0;
      const own = slot === mySlot;
      const kind = typeof evt.kind === 'string' && TARGET_PAL[evt.kind] ? evt.kind : evt.gold ? 'gold' : 'normal';
      const gold = !!evt.gold || kind === 'gold';
      const pal = TARGET_PAL[kind] || TARGET_NORMAL;
      const q = screenFromLogical(num(evt.x, W / 2), num(evt.y, H / 2));
      const col = P_COLORS[slot];
      const combo = Math.max(0, Math.round(num(evt.combo, 0)));
      const pts = Math.max(0, Math.round(num(evt.points, 0)));
      const overtime = !!evt.overtime;
      const r = num(evt.r, KIND_R[kind] || (gold ? 44 : 34));
      const broke = !!evt.broke;
      const down = !!evt.down;
      const dbl = !!evt.double;
      const od = !!evt.overdrive;

      if (own) {
        const cols = gold || down ? ['#ffd84d', '#fff3b0', '#ffffff', '#ffb347'] : [pal.hot, pal.main, '#ffffff', col];
        sparkBurst(q.x, q.y, gold || down ? 30 : broke ? 12 : 18, cols, gold || down ? 430 : 300);
        spawnRing(q.x, q.y, rxOf(r) * (gold || down ? 2.7 : 2.1), pal.main, gold || down ? 0.5 : 0.4, gold || down ? 4 : 3);
        if (gold) spawnRing(q.x, q.y, rxOf(r) * 3.8, '#fff3b0', 0.66, 2.4);
        S.hitMarkAt = t;
        const fs = clamp(rxOf(r) * 1.28, 22, 44);
        if (broke) {
          floater('破盾!', q.x, q.y - ryOf(r) * 0.9, '#8be8ff', fs, 0.8, { stroke: '#0b2233', glow: '#4dd8ff', rise: 10 });
          floater('再打一次得分', q.x, q.y + ryOf(r) * 1.45, '#d9f7ff', clamp(fs * 0.42, 12, 17), 0.7, { stroke: '#0b2233' });
        } else {
          floater(`+${pts}`, q.x, q.y - ryOf(r) * 0.9, gold ? '#ffd84d' : pal.hot, fs, 0.8, { stroke: '#1a0a14', glow: pal.main, rise: 12 });
          if (kind === 'boss') {
            floater(down ? 'BOSS 击破!' : 'BOSS 受击', q.x, q.y - ryOf(r) * 2.0, down ? '#ffd84d' : '#ffb08a', clamp(fs * 0.8, 18, 30), 0.9, {
              stroke: '#2a0a08',
              glow: gold ? '#ffd84d' : '#ff5a3c',
            });
          }
          if (kind === 'mini') floater('小靶', q.x, q.y + ryOf(r) * 1.5, '#ffb9ea', clamp(fs * 0.45, 12, 16), 0.55, { stroke: '#2a0a22' });
          if (kind === 'split') floater('分裂!', q.x, q.y + ryOf(r) * 1.5, '#e6b8ff', clamp(fs * 0.5, 13, 18), 0.65, { stroke: '#1a0828' });
        }
        if (combo >= 2 && !broke) {
          floater(`×${num(evt.mult, 1).toFixed(1)} 连击 ${combo}`, q.x, q.y + ryOf(r) * 1.65, combo >= 10 ? '#ffd84d' : '#fff4e6', clamp(fs * 0.44, 13, 19), 0.62, {
            stroke: '#170a1c',
            glow: combo >= 10 ? '#ffd84d' : null,
          });
        }
        if (combo === 10 || (combo > 10 && combo % 10 === 0)) {
          floater('MAX ×2.0!', q.x, q.y - ryOf(r) * 3.4, '#ffd84d', clamp(fs * 0.62, 16, 24), 0.95, { stroke: '#3a1a06', glow: '#ffd84d' });
        }
        if (dbl || od) {
          const tags = `${dbl ? '双倍' : ''}${dbl && od ? ' · ' : ''}${od ? '超载' : ''}`;
          floater(tags, q.x, q.y - ryOf(r) * (kind === 'boss' ? 2.9 : 2.2), dbl ? '#8dffbf' : '#ffe98a', clamp(fs * 0.42, 12, 16), 0.6, { stroke: '#170a1c' });
        }
      } else {
        sparkBurst(q.x, q.y, gold || down ? 14 : 8, gold || down ? ['#ffd84d', '#fff3b0', '#ffffff'] : [pal.hot, pal.main], 200);
        spawnRing(q.x, q.y, rxOf(r) * 1.9, pal.main, 0.4, 2.4);
        const fs = clamp(rxOf(r) * 0.92, 13, 19);
        const label = broke
          ? `P${slot + 1} 破盾`
          : kind === 'boss'
            ? `P${slot + 1} ${down ? '击破 BOSS' : '打中 BOSS'} +${pts}`
            : `P${slot + 1} +${pts}${gold ? ' 金靶' : kind !== 'normal' ? ` ${KIND_NAME[kind] || ''}` : ''}`;
        floater(label, q.x, q.y - ryOf(r) * 0.85, col, fs, 0.66, { stroke: '#120a1c', glow: null });
      }

      // 震屏 / 闪光
      const power = own ? (gold || down ? 6.5 : (kind === 'boss' ? 4.2 : 3.2) + Math.min(combo, 10) * 0.28) : gold || down ? 2.4 : 1.4;
      addShake(power + (overtime ? 6 : 0));
      if (gold || overtime || down || broke) {
        S.flash = {
          color: gold || down ? [255, 216, 120] : broke ? [120, 220, 255] : [255, 255, 255],
          alpha: own ? (overtime ? 0.26 : down ? 0.2 : 0.12) : 0.05,
          at: t,
          dur: overtime ? 0.55 : 0.34,
        };
      }
      if (overtime) {
        S.otHitAt = t;
        sparkBurst(q.x, q.y, 46, ['#ffd84d', '#fff3b0', '#ffffff', '#ffb347', col], 560);
        spawnRing(q.x, q.y, Math.max(90, S.L.fw * 0.22), '#ffd84d', 0.9, 8);
        spawnRing(q.x, q.y, Math.max(130, S.L.fw * 0.3), '#fff3b0', 1.1, 4);
      }

      // 音效
      if (own) {
        if (broke) {
          sfx('hit', { gain: 0.58, rate: 1.28, pan: panFor(slot) * 0.4 });
          sfx('ui-click', { gain: 0.26, rate: 0.82 });
        } else {
          sfx('hit', { gain: gold || down ? 0.86 : 0.72, rate: 0.95 + Math.min(combo, 10) * 0.035, pan: panFor(slot) * 0.4 });
          if (gold) sfx('goal', { gain: 0.62, rate: 1.0, pan: panFor(slot) * 0.4 });
          if (kind === 'boss') sfx('explode', { gain: 0.26, rate: down ? 1.5 : 1.05 });
          if (down) sfx('goal', { gain: 0.66, rate: 0.82 });
          if (kind === 'split' || kind === 'mini') sfx('splat', { gain: 0.24, rate: kind === 'mini' ? 1.4 : 1.0 });
        }
        if (combo >= 2 && !broke) sfx('combo', { gain: 0.3 + Math.min(combo, 10) * 0.012, rate: 0.9 + Math.min(combo, 10) * 0.035 });
        if (overtime) {
          sfx('explode', { gain: 0.62 });
          sfx('goal', { gain: 0.72, rate: 0.86 });
        }
      } else {
        sfx('hit', { gain: gold || down ? 0.36 : 0.24, rate: 0.86, pan: panFor(slot) });
        if (gold || down) sfx('goal', { gain: 0.28, rate: 0.92, pan: panFor(slot) });
        if (overtime) sfx('explode', { gain: 0.5 });
      }
      if (own) {
        if (broke) announce('破盾，再打一次得分');
        else if (down) announce(`击破 BOSS，加 ${pts} 分`);
        else if (combo === 10) announce('十连击，倍率封顶');
        else if (gold) announce(`金靶命中，加 ${pts} 分`);
        else if (kind === 'shield') announce(`盾靶击破，加 ${pts} 分`);
      }
    }

    function onMissEvent(evt, t) {
      const slot = evt.slot === 1 ? 1 : 0;
      const own = slot === mySlot;
      const q = screenFromLogical(num(evt.x, W / 2), num(evt.y, H / 2));
      const saved = !!evt.saved;
      if (own) {
        const fs = clamp(S.L.fw * 0.02, 12, 16);
        if (saved) {
          floater('空枪（超载保连）', q.x, q.y - 22, '#ffe98a', fs, 0.62, { stroke: '#1b0a14' });
          spawnRing(q.x, q.y, 14, 'rgba(255,232,150,.7)', 0.3, 1.6);
          puff(q.x, q.y, 4, [190, 170, 150], 0.7);
          addShake(0.7);
          sfx('miss', { gain: 0.2, rate: 1.05 });
        } else {
          floater('空枪', q.x, q.y - 22, '#ffc2b8', fs + 2, 0.6, { stroke: '#1b0a14' });
          if (num(evt.comboBefore, 0) >= 2) {
            floater('连击中断', q.x, q.y + 8, '#ff9d94', fs - 1, 0.66, { stroke: '#1b0a14' });
          }
          spawnRing(q.x, q.y, 14, 'rgba(255,220,210,.7)', 0.3, 1.6);
          puff(q.x, q.y, 5, [176, 160, 186], 0.8);
          addShake(1.2);
          sfx('miss', { gain: 0.35, rate: 1.03 });
        }
      } else {
        puff(q.x, q.y, 4, [140, 132, 164], 0.7);
        sfx('miss', { gain: 0.11, rate: 1.2, pan: panFor(slot) });
      }
      void t;
    }

    function onEvent(evt) {
      if (S.destroyed || !evt || typeof evt !== 'object') return;
      const type = typeof evt.type === 'string' ? evt.type : '';
      if (!type) return;
      S.events.push(type);
      if (S.events.length > 80) S.events.shift();
      const t = S.time;
      switch (type) {
        case 'match-start': {
          S.banners = null;
          S.goldToast = null;
          showBanner('开火!', '60 秒 · 把整条街的灯都打亮', P_COLORS[mySlot], 1.0, 0.42);
          sfx('whoosh', { gain: 0.32, rate: 1.2 });
          announce('比赛开始，60 秒，打亮整条街');
          break;
        }
        case 'golden-target': {
          const id = Number(evt.id);
          S.goldToast = { id, at: t, dur: 1.0 };
          S.goldFlashAt = t;
          const q = screenFromLogical(num(evt.x, W / 2), num(evt.y, H / 2));
          spawnRing(q.x, q.y, rxOf(num(evt.r, 44)) * 2.4, '#ffd84d', 0.55, 3.4);
          sparkBurst(q.x, q.y, 12, ['#ffd84d', '#fff3b0', '#ffb347'], 170);
          sfx('spawn', { gain: 0.4, rate: 0.88 });
          sfx('powerup', { gain: 0.2, rate: 1.35 });
          announce('金靶出现，加 30 分');
          break;
        }
        case 'mode': {
          if (evt.mode === 's2' && !S.isS2) {
            S.isS2 = true;
            applyHintMode();
            announce('深水靶场模式已启用');
          }
          break;
        }
        case 'phase': {
          const ph = num(evt.phase, 1);
          S.stage = clamp(ph, 0, 2);
          S.s2Tints.stageAt = t;
          if (ph === 1) {
            showBanner('提速!', '20 秒 · 光靶更快更密 · 新靶种更多', '#ffd84d', 1.25, 0.3);
            S.flash = { color: [255, 170, 90], alpha: 0.08, at: t, dur: 0.32 };
            addShake(2.6);
            sfx('whoosh', { gain: 0.44, rate: 1.25 });
            announce('进入提速阶段，光靶更快');
          } else if (ph >= 2) {
            showBanner('BOSS 狂潮!', '40 秒 · 金靶概率↑ · Boss 即将登场', '#ff7a4d', 1.5, 0.3);
            S.flash = { color: [255, 100, 70], alpha: 0.13, at: t, dur: 0.42 };
            addShake(4);
            sfx('alarm', { gain: 0.32, rate: 0.86 });
            sfx('powerup', { gain: 0.28, rate: 0.72 });
            announce('进入 Boss 狂潮阶段，金靶概率提升');
          }
          break;
        }
        case 'pickup-spawn': {
          const q = screenFromLogical(num(evt.x, W / 2), num(evt.y, H / 2));
          const pk = PICKUP_PAL[evt.kind] || PICKUP_PAL.rapid;
          const rr0 = ryOf(num(evt.r, 30));
          spawnRing(q.x, q.y, rxOf(num(evt.r, 30)) * 2.6, pk.main, 0.5, 3);
          sparkBurst(q.x, q.y, 10, [pk.hot, pk.main, '#ffffff'], 170);
          floater(`${pk.label}补给!`, q.x, q.y - rr0 * 1.9, pk.main, clamp(S.L.fw * 0.026, 14, 20), 0.85, { stroke: '#120a1c', glow: pk.main });
          sfx('spawn', { gain: 0.26, rate: 1.15 });
          sfx('powerup', { gain: 0.16, rate: 1.3 });
          break;
        }
        case 'pickup': {
          const slot = evt.slot === 1 ? 1 : 0;
          const own = slot === mySlot;
          const q = screenFromLogical(num(evt.x, W / 2), num(evt.y, H / 2));
          const pk = PICKUP_PAL[evt.kind] || PICKUP_PAL.rapid;
          const secs = Math.round(num(evt.durationMs, 0) / 1000);
          const r0 = num(evt.r, 30);
          spawnRing(q.x, q.y, rxOf(r0) * 2.2, pk.main, 0.45, 3);
          sparkBurst(q.x, q.y, own ? 18 : 8, [pk.hot, pk.main, '#ffffff'], own ? 300 : 190);
          const fs = clamp(S.L.fw * (own ? 0.034 : 0.024), 15, 26);
          floater(`${own ? '' : `P${slot + 1} `}${pk.label} ${secs}s!`, q.x, q.y - ryOf(r0) * 1.7, pk.main, fs, own ? 1.0 : 0.7, {
            stroke: '#0e0818',
            glow: own ? pk.main : null,
          });
          addShake(own ? 2.2 : 0.8);
          if (own) {
            sfx('powerup', { gain: 0.46, rate: evt.kind === 'rapid' ? 1.35 : evt.kind === 'double' ? 1.15 : 0.95 });
            sfx('ui-ready', { gain: 0.26, rate: 1.15 });
            S.flash = { color: [255, 244, 220], alpha: 0.07, at: t, dur: 0.26 };
            announce(`拾取${pk.label}补给，${secs}秒`);
          } else {
            sfx('powerup', { gain: 0.26, rate: 1.2, pan: panFor(slot) });
          }
          break;
        }
        case 'bomb': {
          const slot = evt.slot === 1 ? 1 : 0;
          const own = slot === mySlot;
          const q = screenFromLogical(num(evt.x, W / 2), num(evt.y, H / 2));
          const r0 = num(evt.r, 35);
          const lost = Math.max(0, Math.round(num(evt.lost, num(evt.penalty, 12))));
          spawnRing(q.x, q.y, rxOf(r0) * 3.2, '#ff3b4a', 0.55, 5);
          sparkBurst(q.x, q.y, own ? 30 : 16, ['#ff3b4a', '#ffd0c8', '#ffffff', '#331018'], own ? 420 : 250);
          puff(q.x, q.y, own ? 14 : 8, [70, 40, 50], 1.4);
          const fs = clamp(S.L.fw * (own ? 0.036 : 0.026), 16, 28);
          floater(own ? `误击炸弹! -${lost}` : `P${slot + 1} 误击炸弹 -${lost}`, q.x, q.y - ryOf(r0) * 1.5, '#ff7a70', fs, own ? 1.05 : 0.8, {
            stroke: '#1c0206',
            glow: own ? '#ff3b4a' : null,
          });
          addShake(own ? 7.5 : 3);
          if (own) {
            S.flash = { color: [255, 50, 50], alpha: 0.18, at: t, dur: 0.38 };
            sfx('explode', { gain: 0.58, rate: 0.92 });
            sfx('alarm', { gain: 0.24, rate: 0.8 });
            sfx('fail', { gain: 0.3, rate: 1.08 });
            announce('误击炸弹靶，扣分并中断连击');
          } else {
            sfx('explode', { gain: 0.24, rate: 1.05, pan: panFor(slot) });
          }
          break;
        }
        case 'split': {
          const slot = evt.slot === 1 ? 1 : 0;
          const q = screenFromLogical(num(evt.x, W / 2), num(evt.y, H / 2));
          if (Array.isArray(evt.ids)) {
            for (const id of evt.ids) {
              const sv = S.targets.get(Number(id));
              if (sv) {
                const p2 = screenFromLogical(sv.tx, sv.ty);
                spawnRing(p2.x, p2.y, rxOf(sv.r) * 2.2, TARGET_MINI.main, 0.42, 2.6);
              }
            }
          }
          spawnRing(q.x, q.y, rxOf(36) * 2.6, TARGET_SPLIT.main, 0.42, 2.4);
          sfx('splat', { gain: slot === mySlot ? 0.34 : 0.18, rate: 1.22, pan: panFor(slot) });
          break;
        }
        case 'boss-spawn': {
          const q = screenFromLogical(num(evt.x, W / 2), num(evt.y, H / 2));
          const rr0 = rxOf(num(evt.r, 60));
          S.bossSpawnAt = t;
          spawnRing(q.x, q.y, rr0 * 2.2, '#ff7a4d', 0.6, 4);
          spawnRing(q.x, q.y, rr0 * 3.0, '#ffd84d', 0.8, 2.6);
          sparkBurst(q.x, q.y, 26, ['#ffd84d', '#ff7a4d', '#fff3b0'], 320);
          floater('BOSS 登场!', q.x, q.y - rr0 * 1.3, '#ffd84d', clamp(S.L.fw * 0.04, 18, 30), 1.1, { stroke: '#2a0806', glow: '#ff7a4d' });
          addShake(4.5);
          S.flash = { color: [255, 120, 80], alpha: 0.1, at: t, dur: 0.34 };
          sfx('alarm', { gain: 0.34, rate: 0.82 });
          sfx('powerup', { gain: 0.3, rate: 0.72 });
          announce('Boss 登场，六格血，击破得高分');
          break;
        }
        case 'boss-down': {
          const slot = evt.slot === 1 ? 1 : 0;
          const own = slot === mySlot;
          const q = screenFromLogical(num(evt.x, W / 2), num(evt.y, H / 2));
          const r0 = num(evt.r, 60);
          spawnRing(q.x, q.y, rxOf(r0) * 2.4, '#ffd84d', 0.7, 6);
          spawnRing(q.x, q.y, rxOf(r0) * 3.6, '#ff7a4d', 0.95, 3);
          sparkBurst(q.x, q.y, 44, ['#ffd84d', '#fff3b0', '#ff7a4d', '#ffffff'], 520);
          const fs = clamp(S.L.fw * (own ? 0.042 : 0.028), 18, 32);
          floater(own ? `BOSS 击破! +${Math.round(num(evt.points, 0))}` : `P${slot + 1} 击破 BOSS!`, q.x, q.y - ryOf(r0) * 1.2, '#ffd84d', fs, 1.1, {
            stroke: '#2a0806',
            glow: '#ffd84d',
          });
          addShake(own ? 8 : 4.5);
          if (own) {
            S.flash = { color: [255, 224, 130], alpha: 0.2, at: t, dur: 0.46 };
            sfx('explode', { gain: 0.62, rate: 0.86 });
            sfx('goal', { gain: 0.62, rate: 0.88 });
            sfx('combo', { gain: 0.4, rate: 1.2 });
            announce('击破 Boss');
          } else {
            sfx('explode', { gain: 0.34, rate: 1.0, pan: panFor(slot) });
          }
          break;
        }
        case 'fever': {
          const slot = evt.slot === 1 ? 1 : 0;
          const own = slot === mySlot;
          if (own) {
            S.s2Tints.feverAt = t;
            showBanner('FEVER!', '得分 ×1.5 · 6 秒 · 别断连击', '#ff7ad9', 1.2, 0.31, 0.8);
            S.flash = { color: [255, 130, 220], alpha: 0.1, at: t, dur: 0.34 };
            addShake(3.4);
            sfx('powerup', { gain: 0.42, rate: 1.25 });
            sfx('ui-ready', { gain: 0.24, rate: 1.1 });
            announce('Fever 触发，得分一点五倍');
          } else {
            const c = fieldCenter();
            floater(`P${slot + 1} FEVER!`, c.x, S.L.fy + S.L.fh * 0.18, P_COLORS[slot], clamp(S.L.fw * 0.03, 14, 22), 0.85, { stroke: '#1a081c' });
            sfx('powerup', { gain: 0.24, rate: 1.1, pan: panFor(slot) });
          }
          break;
        }
        case 'fever-end': {
          if (evt.slot === mySlot) {
            sfx('tick', { gain: 0.2, rate: 0.86 });
            announce('Fever 结束');
          }
          break;
        }
        case 'overdrive': {
          const slot = evt.slot === 1 ? 1 : 0;
          const own = slot === mySlot;
          if (own) {
            S.s2Tints.odAt = t;
            showBanner('超载启动!', '5 秒 · 得分 ×1.5 · 空枪不断连击', '#ffe066', 1.2, 0.34, 0.8);
            S.flash = { color: [255, 236, 150], alpha: 0.14, at: t, dur: 0.4 };
            addShake(4);
            sfx('explode', { gain: 0.34, rate: 1.32 });
            sfx('goal', { gain: 0.46, rate: 0.95 });
            sfx('powerup', { gain: 0.36, rate: 1.2 });
            announce('超载启动，5 秒内得分提升且空枪不断连击');
          } else {
            const c = fieldCenter();
            floater(`P${slot + 1} 超载!`, c.x, S.L.fy + S.L.fh * 0.18, '#ffe066', clamp(S.L.fw * 0.03, 14, 22), 0.85, { stroke: '#1a1208' });
            sfx('powerup', { gain: 0.24, rate: 1.2, pan: panFor(slot) });
          }
          break;
        }
        case 'charge-full': {
          if (evt.slot === mySlot) {
            sfx('powerup', { gain: 0.3, rate: 1.32 });
            announce('超载充能已满：按空格或点击超载按钮');
          }
          break;
        }
        case 'speed-up': {
          const tier = num(evt.tier, 1);
          if (!S.isS2) {
            showBanner('光靶加速!', tier >= 2 ? '最后一档 · 全速冲刺' : '光靶更快了 · 稳住准星', tier >= 2 ? '#ff9a4d' : '#ffd84d', 1.15, 0.3);
            announce(tier >= 2 ? '最后冲刺，光靶再次加速' : '光靶加速');
          }
          S.flash = { color: [255, 130, 90], alpha: S.isS2 ? 0.04 : 0.07, at: t, dur: 0.32 };
          addShake(S.isS2 ? 1.2 : 2.4);
          sfx('whoosh', { gain: S.isS2 ? 0.22 : 0.42, rate: tier >= 2 ? 1.45 : 1.2 });
          break;
        }
        case 'final-ten': {
          const left = num(evt.left, 10);
          S.finalPulseAt = t;
          if (left === 10) {
            showBanner('最后 10 秒!', '倒计时开始 · 别断连击', '#ff5a5a', 1.1, 0.32);
            sfx('alarm', { gain: 0.3, rate: 1.1 });
            announce('最后 10 秒');
          }
          sfx('tick', { gain: left <= 3 ? 0.5 : 0.26, rate: left <= 3 ? 1.36 : 1.06 });
          if (left <= 3) addShake(1.4);
          break;
        }
        case 'hit':
          onHitEvent(evt, t);
          break;
        case 'miss':
          onMissEvent(evt, t);
          break;
        case 'reject': {
          if (evt.slot === mySlot) {
            S.aim.rapidAt = t;
            sfx('ui-tick', { gain: 0.16, rate: 1.5 });
          }
          break;
        }
        case 'time-up': {
          if (evt.tied && !evt.overtime) {
            // 进入加时：由 overtime-start 提示
          } else if (evt.overtime && evt.draw) {
            showBanner('时间到', '无人命中 · 平局', '#fff4e6', 0.95, 0.4);
            sfx('whoosh', { gain: 0.34, rate: 0.8 });
          } else if (!evt.tied) {
            showBanner('时间到!', '本局结束', '#fff4e6', 0.9, 0.4);
            sfx('whoosh', { gain: 0.42, rate: 0.82 });
          }
          break;
        }
        case 'overtime-start': {
          S.ot = true;
          S.phase = 'overtime';
          S.finalTen = false;
          S.over = null;
          S.goldToast = null;
          S.otAt = t;
          showBanner('金靶加时!', '先命中中央金靶者获胜 · 10 秒', '#ffd84d', 1.95, 0.23, 0.86);
          S.flash = { color: [255, 210, 90], alpha: 0.14, at: t, dur: 0.5 };
          addShake(5);
          const c = fieldCenter();
          spawnRing(c.x, c.y, Math.max(60, S.L.fw * 0.14), '#ffd84d', 0.8, 6);
          spawnRing(c.x, c.y, Math.max(90, S.L.fw * 0.22), '#fff3b0', 1.05, 3);
          sparkBurst(c.x, c.y, 24, ['#ffd84d', '#fff3b0', '#ff9d2e'], 270);
          sfx('whoosh', { gain: 0.5, rate: 0.78 });
          sfx('powerup', { gain: 0.36, rate: 0.7 });
          sfx('alarm', { gain: 0.24, rate: 0.9 });
          announce('金靶加时，10 秒，先命中中央金靶者获胜');
          break;
        }
        case 'match-over': {
          S.phase = 'over';
          S.finalTen = false;
          S.ot = !!evt.overtime;
          S.aim.down = false;
          break;
        }
        default:
          break;
      }
    }

    function onOver(result) {
      if (S.destroyed) return;
      const r = result && typeof result === 'object' ? result : {};
      const winner = r.winner === 0 || r.winner === 1 ? r.winner : null;
      const stats = r.stats && typeof r.stats === 'object' ? r.stats : {};
      const score = Array.isArray(stats.score) && stats.score.length >= 2 ? [Math.max(0, Math.round(num(stats.score[0], 0))), Math.max(0, Math.round(num(stats.score[1], 0)))] : [S.scores[0], S.scores[1]];
      const outcome = winner == null ? 'draw' : winner === mySlot ? 'win' : 'lose';
      const otInfo = stats.overtime && typeof stats.overtime === 'object' ? stats.overtime : {};
      S.over = {
        outcome,
        winner,
        score,
        summary: typeof stats.summary === 'string' && stats.summary ? stats.summary : `${score[0]} : ${score[1]}`,
        overtime: !!otInfo.played,
        golden: !!otInfo.golden,
        at: S.time,
      };
      S.phase = 'over';
      S.aim.down = false;
      S.finalTen = false;
      S.banners = null;
      S.goldToast = null;
      S.scores = [score[0], score[1]];
      S.left = 0;
      S.confetti.length = 0;
      if (outcome === 'win') {
        spawnConfetti();
        addShake(6);
        S.flash = { color: [255, 224, 150], alpha: 0.16, at: S.time, dur: 0.5 };
        sfx('explode', { gain: 0.5, rate: 0.9 });
        sfx('goal', { gain: 0.5, rate: 0.92 });
      } else if (outcome === 'lose') {
        sparkBurst(S.w / 2, S.h * 0.5, 16, ['#7f8ab8', '#b9c4e6', P_COLORS[foeSlot]], 220);
        addShake(3);
        sfx('whoosh', { gain: 0.3, rate: 0.7 });
        sfx('miss', { gain: 0.16, rate: 0.82 });
      } else {
        addShake(3);
        S.flash = { color: [200, 220, 255], alpha: 0.07, at: S.time, dur: 0.4 };
        sfx('tick', { gain: 0.3, rate: 0.8 });
      }
      announce(outcome === 'win' ? '你赢了' : outcome === 'lose' ? '惜败' : '平局');
    }

    function onState(s) {
      if (S.destroyed || !s || typeof s !== 'object') return;
      S.snap = s;
      S.hasState = true;
      const s2 = s.mode === 's2' || s.v === 2;
      if (s2 && !S.isS2) {
        S.isS2 = true;
        applyHintMode();
      }
      const phase = s.phase === 'overtime' || s.phase === 'over' ? s.phase : 'playing';
      S.phase = phase;
      S.finalTen = !!s.finalTen && phase === 'playing';
      S.ot = !!s.ot || phase === 'overtime';
      S.left = Math.max(0, num(s.left, 0));
      if (Array.isArray(s.score)) {
        S.scores = [Math.max(0, Math.round(num(s.score[0], 0))), Math.max(0, Math.round(num(s.score[1], 0)))];
      }
      if (Array.isArray(s.combo)) {
        S.combos = [Math.max(0, Math.round(num(s.combo[0], 0))), Math.max(0, Math.round(num(s.combo[1], 0)))];
      }
      if (Array.isArray(s.mult)) {
        S.mults = [num(s.mult[0], 1), num(s.mult[1], 1)];
      }
      if (s2) {
        S.stage = Math.max(0, Math.min(2, Math.round(num(s.stage, 0))));
        if (Array.isArray(s.buffs)) {
          for (const slot of [0, 1]) {
            const b = s.buffs[slot] && typeof s.buffs[slot] === 'object' ? s.buffs[slot] : {};
            S.buffs[slot] = {
              rapid: Math.max(0, num(b.rapid, 0)),
              double: Math.max(0, num(b.double, 0)),
              magnet: Math.max(0, num(b.magnet, 0)),
            };
          }
        }
        if (Array.isArray(s.fever)) {
          S.feverMs = [Math.max(0, num(s.fever[0], 0)), Math.max(0, num(s.fever[1], 0))];
        }
        if (Array.isArray(s.charge)) {
          S.charge = [Math.max(0, num(s.charge[0], 0)), Math.max(0, num(s.charge[1], 0))];
        }
        if (Array.isArray(s.overdrive)) {
          S.overdriveMs = [Math.max(0, num(s.overdrive[0], 0)), Math.max(0, num(s.overdrive[1], 0))];
        }
        syncPickups(Array.isArray(s.pickups) ? s.pickups : []);
        refreshFireGaps();
      } else if (phase === 'playing') {
        // 模式握手重试（首帧 v1 → 服务器切 s2 → 下一帧 v2 确认）
        sendHandshake(false);
      }
      if (S.ot && phase === 'overtime' && S.over) S.over = null;
      syncTargets(Array.isArray(s.targets) ? s.targets : []);
    }

    /* ------------------------------ 输入 ------------------------------ */
    function updateAimFromEvent(e) {
      const rect = root.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      S.aim.x = clamp(px, S.L.fx, S.L.fx + S.L.fw);
      S.aim.y = clamp(py, S.L.fy, S.L.fy + S.L.fh);
    }

    function rapidFeedback() {
      S.aim.rapidAt = S.time;
      if (S.time - (S.aim.lastRapidSfxAt || -10) > 0.28) {
        S.aim.lastRapidSfxAt = S.time;
        sfx('ui-tick', { gain: 0.12, rate: 1.55 });
      }
    }

    function fire() {
      if (S.destroyed || S.over) return;
      if (S.phase !== 'playing' && S.phase !== 'overtime') return;
      const since = S.time - S.aim.lastFireAt;
      if (since < S.fireGapMs / 1000 - 0.002) {
        rapidFeedback();
        return;
      }
      // 本地只做轻量节流；是否命中/得分仍由服务器按收到输入时的靶场状态判定
      const nx = clamp((S.aim.x - S.L.fx) / S.L.fw, 0, 1);
      const ny = clamp((S.aim.y - S.L.fy) / S.L.fh, 0, 1);
      S.aim.lastFireAt = S.time;
      try {
        ctx.net?.sendInput?.({ type: 'shoot', x: Math.round(nx * 1000) / 1000, y: Math.round(ny * 1000) / 1000 });
      } catch {
        /* ignore */
      }
      const mz = muzzlePos();
      S.shots.push({ x0: mz.x, y0: mz.y, x1: S.aim.x, y1: S.aim.y, at: S.time, col: P_COLORS[mySlot] });
      if (S.shots.length > 8) S.shots.shift();
      S.aim.recoil = 1;
      spawnMuzzleFx(mz.x, mz.y);
      addShake(0.8 + (S.phase === 'overtime' ? 0.8 : 0));
      sfx('shoot', { gain: 0.46, rate: 0.94 + Math.random() * 0.12, pan: panFor(mySlot) * 0.35 });
    }

    let activePointerId = null;
    function onPointerDown(e) {
      if (S.destroyed) return;
      if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
      if (e.isPrimary === false) return;
      unlockAudio();
      if (!S.hasLayout) return;
      updateAimFromEvent(e);
      S.aim.visible = true;
      const isMouse = e.pointerType === 'mouse' || e.pointerType === undefined;
      if (isMouse) {
        S.aim.mouse = true;
        S.aim.down = true;
      } else {
        S.aim.mouse = false;
        S.aim.down = false;
        S.aim.touchAt = S.time;
        activePointerId = e.pointerId;
      }
      try {
        if (cvs.setPointerCapture && e.pointerId != null) cvs.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      e.preventDefault();
      fire();
    }
    function onPointerMove(e) {
      if (S.destroyed || !S.hasLayout) return;
      const isMouse = e.pointerType === 'mouse' || e.pointerType === undefined;
      if (isMouse) {
        updateAimFromEvent(e);
        S.aim.visible = true;
        S.aim.mouse = true;
      }
    }
    function onPointerUp(e) {
      const isMouse = e.pointerType === 'mouse' || e.pointerType === undefined;
      if (isMouse) S.aim.down = false;
      if (activePointerId != null && e.pointerId === activePointerId) activePointerId = null;
      try {
        if (cvs.releasePointerCapture && e.pointerId != null) cvs.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    function onPointerCancel() {
      S.aim.down = false;
      activePointerId = null;
    }
    function onPointerLeave(e) {
      const isMouse = e.pointerType === 'mouse' || e.pointerType === undefined;
      if (isMouse) {
        S.aim.visible = false;
        S.aim.down = false;
      }
    }
    function onPointerEnter(e) {
      const isMouse = e.pointerType === 'mouse' || e.pointerType === undefined;
      if (isMouse && S.hasLayout && !S.destroyed) {
        updateAimFromEvent(e);
        S.aim.visible = true;
        S.aim.mouse = true;
      }
    }
    function onContextMenu(e) {
      e.preventDefault();
    }
    function onBlur() {
      S.aim.down = false;
    }
    function onTouchStart(e) {
      // 阻止双击缩放/滚动造成的延迟（pointerdown 已是唯一开火入口，不会重复触发）
      if (e.cancelable) e.preventDefault();
    }
    function onVisChange() {
      S.lastFrame = 0;
      S.aim.down = false;
      if (!document.hidden) S.lastFrame = nowPerf();
    }

    cvs.addEventListener('pointerdown', onPointerDown, { passive: false });
    cvs.addEventListener('pointermove', onPointerMove, { passive: true });
    cvs.addEventListener('pointerup', onPointerUp, { passive: true });
    cvs.addEventListener('pointercancel', onPointerCancel, { passive: true });
    cvs.addEventListener('pointerleave', onPointerLeave, { passive: true });
    cvs.addEventListener('pointerenter', onPointerEnter, { passive: true });
    function onOdDown(e) {
      e.preventDefault();
      e.stopPropagation();
      unlockAudio();
      activateOverdrive();
    }
    function onOdClick(e) {
      e.preventDefault();
      e.stopPropagation();
      // 键盘（Enter / 空格聚焦按钮）触发的 click：detail === 0
      if (e.detail === 0) {
        unlockAudio();
        activateOverdrive();
      }
    }
    if (el.od) {
      el.od.addEventListener('pointerdown', onOdDown, { passive: false });
      el.od.addEventListener('click', onOdClick);
    }
    cvs.addEventListener('contextmenu', onContextMenu);
    cvs.addEventListener('touchstart', onTouchStart, { passive: false });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('visibilitychange', onVisChange);

    /* ------------------------------ 反馈工具 ------------------------------ */
    function addShake(px) {
      const amount = S.reduced ? px * 0.25 : px;
      S.shake = Math.max(S.shake, Math.min(16, amount));
    }

    /* ------------------------------ 主循环 ------------------------------ */
    function update(dt) {
      const t = S.time;
      // 震屏衰减
      if (S.shake > 0) S.shake = Math.max(0, S.shake - dt * (18 + S.shake * 7));
      // 准星回弹
      if (S.aim.recoil > 0) S.aim.recoil = Math.max(0, S.aim.recoil - dt * 7.5);
      // 触屏准星淡出
      if (!S.aim.mouse && S.aim.visible && t - S.aim.touchAt > 0.9) S.aim.visible = false;
      // 按住鼠标连发（触屏不连发）
      const active = S.phase === 'playing' || S.phase === 'overtime';
      if (S.aim.down && S.aim.mouse && active && t - S.aim.lastFireAt >= S.holdGapMs / 1000) fire();
      // 光靶平滑 + 拖尾
      const f = 1 - Math.exp(-dt * 26);
      for (const v of S.targets.values()) {
        const dx = v.tx - v.x;
        const dy = v.ty - v.y;
        if (Math.hypot(dx, dy) > 90) {
          v.x = v.tx;
          v.y = v.ty;
        } else {
          v.x += dx * f;
          v.y += dy * f;
        }
        if (!v.lastTrail || Math.hypot(v.x - v.lastTrail.x, v.y - v.lastTrail.y) > 1.1) {
          v.trail.push({ x: v.x, y: v.y, t });
          v.lastTrail = { x: v.x, y: v.y };
          if (v.trail.length > 9) v.trail.shift();
        }
        while (v.trail.length && t - v.trail[0].t > 0.26) v.trail.shift();
      }
      // 补给平滑
      for (const p of S.pickups.values()) {
        const f2 = 1 - Math.exp(-dt * 20);
        const dx = p.tx - p.x;
        const dy = p.ty - p.y;
        if (Math.hypot(dx, dy) > 80) {
          p.x = p.tx;
          p.y = p.ty;
        } else {
          p.x += dx * f2;
          p.y += dy * f2;
        }
      }
      // 准星锁定提示（仅表现；判定在服务器）
      let locked = false;
      if (active && S.aim.visible) {
        const alx = ((S.aim.x - S.L.fx) / Math.max(1, S.L.fw)) * W;
        const aly = ((S.aim.y - S.L.fy) / Math.max(1, S.L.fh)) * H;
        for (const v of S.targets.values()) {
          if (v.kind === 'bomb') continue;
          const finished = v.hit[mySlot] === 1 || (v.hp && v.hp[mySlot] <= 0);
          if (finished) continue;
          if (Math.hypot(alx - v.tx, aly - v.ty) <= v.r + HIT_SLACK) {
            locked = true;
            break;
          }
        }
      }
      S.aim.locked = locked;
      // 粒子和弹道
      updateParts(dt);
      for (let i = S.shots.length - 1; i >= 0; i -= 1) {
        if (t - S.shots[i].at > 0.16) S.shots.splice(i, 1);
      }
    }

    function frame(now) {
      if (S.destroyed) return;
      S.raf = requestAnimationFrame(frame);
      const dt = S.lastFrame ? Math.min(0.05, Math.max(0, (now - S.lastFrame) / 1000)) : 0.016;
      S.lastFrame = now;
      S.lastDt = dt;
      S.time += dt;
      try {
        if (S.layoutDirty) resize();
        update(dt);
        updateHud();
        render();
      } catch (err) {
        if (!S.frameErr) {
          S.frameErr = true;
          try {
            console.warn('[neon-range] 渲染异常', err);
          } catch {
            /* ignore */
          }
        }
      }
    }

    /* ------------------------------ 只读诊断（联调/验收用） ------------------------------ */
    const debugApi = {
      get gameId() {
        return 'neon-range';
      },
      get slot() {
        return mySlot;
      },
      get phase() {
        return S.phase;
      },
      get snapshot() {
        return S.snap ? JSON.parse(JSON.stringify(S.snap)) : null;
      },
      get field() {
        const rect = root.getBoundingClientRect();
        return {
          x: rect.left + S.L.fx,
          y: rect.top + S.L.fy,
          w: S.L.fw,
          h: S.L.fh,
          aspect: S.L.aspect,
          portrait: S.L.portrait,
          cssW: S.w,
          cssH: S.h,
          dpr: S.dpr,
        };
      },
      get targets() {
        const rect = root.getBoundingClientRect();
        return Array.from(S.targets.values()).map((v) => ({
          id: v.id,
          kind: v.kind,
          x: v.tx,
          y: v.ty,
          r: v.r,
          rem: v.rem,
          life: v.life,
          hit: v.hit.slice(),
          hp: v.hp ? v.hp.slice() : null,
          clientX: rect.left + S.L.fx + (v.tx / W) * S.L.fw,
          clientY: rect.top + S.L.fy + (v.ty / H) * S.L.fh,
        }));
      },
      get pickups() {
        const rect = root.getBoundingClientRect();
        return Array.from(S.pickups.values()).map((v) => ({
          id: v.id,
          kind: v.kind,
          x: v.tx,
          y: v.ty,
          r: v.r,
          rem: v.rem,
          life: v.life,
          got: v.got.slice(),
          clientX: rect.left + S.L.fx + (v.tx / W) * S.L.fw,
          clientY: rect.top + S.L.fy + (v.ty / H) * S.L.fh,
        }));
      },
      get hud() {
        return {
          phase: S.phase,
          scores: S.scores.slice(),
          combos: S.combos.slice(),
          mults: S.mults.slice(),
          left: Math.round(S.left),
          finalTen: S.finalTen,
          ot: S.ot,
          over: S.over ? { ...S.over } : null,
          mode: S.isS2 ? 's2' : 'classic',
          v: S.snap ? num(S.snap.v, 1) : 1,
          stage: S.stage,
          buffs: S.buffs.map((b) => ({ ...b })),
          fever: S.feverMs.slice(),
          charge: S.charge.slice(),
          overdrive: S.overdriveMs.slice(),
        };
      },
      get s2() {
        const kinds = {};
        for (const v of S.targets.values()) kinds[v.kind] = (kinds[v.kind] || 0) + 1;
        const pk = {};
        for (const v of S.pickups.values()) pk[v.kind] = (pk[v.kind] || 0) + 1;
        return {
          active: S.isS2,
          mode: S.isS2 ? 's2' : 'classic',
          stage: S.stage,
          stageName: STAGE_NAMES[S.stage] || '',
          targetKinds: kinds,
          pickups: pk,
          pickupsOnField: S.pickups.size,
          charge: S.charge[mySlot] || 0,
          feverRem: S.feverMs[mySlot] || 0,
          overdriveRem: S.overdriveMs[mySlot] || 0,
          buffs: { ...(S.buffs[mySlot] || {}) },
          fireGapMs: S.fireGapMs,
          overdriveReady: S.isS2 && (S.charge[mySlot] || 0) >= 100 && (S.overdriveMs[mySlot] || 0) <= 0,
          targetCount: S.targets.size,
        };
      },
      get recentEvents() {
        return S.events.slice();
      },
      get counts() {
        return { targets: S.targets.size, pickups: S.pickups.size, parts: S.parts.length, confetti: S.confetti.length };
      },
    };
    try {
      // 只读诊断口：冻结后不可改写字段；没有任何改分/改时间/跳过结算的方法
      Object.freeze(debugApi);
      window.__neonRange = debugApi;
    } catch {
      /* ignore */
    }

    /* ------------------------------ 尺寸监听 / 启动 ------------------------------ */
    try {
      if (typeof ResizeObserver === 'function') {
        ro = new ResizeObserver(() => {
          S.layoutDirty = true;
        });
        ro.observe(root);
        roHud = new ResizeObserver(() => {
          S.layoutDirty = true;
        });
        if (el.hud) roHud.observe(el.hud);
        if (el.hint) roHud.observe(el.hint);
      }
    } catch {
      ro = null;
      roHud = null;
    }
    function onResize() {
      S.layoutDirty = true;
    }
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    // 字体加载后 HUD 高度可能变化，补一次测量
    for (const delay of [120, 600]) {
      const timer = setTimeout(() => {
        S.timers.delete(timer);
        if (!S.destroyed) S.layoutDirty = true;
      }, delay);
      S.timers.add(timer);
    }

    resize();
    S.aim.x = S.L.fx + S.L.fw / 2;
    S.aim.y = S.L.fy + S.L.fh / 2;
    updateHud();
    S.lastFrame = 0;
    S.raf = requestAnimationFrame(frame);

    return {
      onState,
      onEvent,
      onOver,
      destroy() {
        if (S.destroyed) return;
        S.destroyed = true;
        if (S.raf) cancelAnimationFrame(S.raf);
        S.raf = 0;
        for (const t of S.timers) clearTimeout(t);
        S.timers.clear();
        try {
          if (ro) ro.disconnect();
          if (roHud) roHud.disconnect();
        } catch {
          /* ignore */
        }
        ro = null;
        roHud = null;
        cvs.removeEventListener('pointerdown', onPointerDown);
        cvs.removeEventListener('pointermove', onPointerMove);
        cvs.removeEventListener('pointerup', onPointerUp);
        cvs.removeEventListener('pointercancel', onPointerCancel);
        cvs.removeEventListener('pointerleave', onPointerLeave);
        cvs.removeEventListener('pointerenter', onPointerEnter);
        cvs.removeEventListener('contextmenu', onContextMenu);
        cvs.removeEventListener('touchstart', onTouchStart);
        if (el.od) {
          el.od.removeEventListener('pointerdown', onOdDown);
          el.od.removeEventListener('click', onOdClick);
        }
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('blur', onBlur);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('orientationchange', onResize);
        document.removeEventListener('visibilitychange', onVisChange);
        try {
          if (window.__neonRange === debugApi) delete window.__neonRange;
        } catch {
          /* ignore */
        }
        backdrop = null;
        S.targets.clear();
        S.pickups.clear();
        S.parts.length = 0;
        S.confetti.length = 0;
        S.shots.length = 0;
        S.lanterns.length = 0;
        S.motes.length = 0;
        S.snap = null;
        S.aim.down = false;
        try {
          root.remove();
        } catch {
          /* ignore */
        }
      },
    };
  },
};
