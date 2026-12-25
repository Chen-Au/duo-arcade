// 霓虹冰球 NEON RINK · 客户端渲染器
// 服务器权威物理；本文件只做：输入采集（鼠标/触控/键盘）→ net.sendInput({type:'move', x, y})，
// 60Hz 快照的轻量视觉插值、Canvas 2D 霓虹冰场、拖尾/粒子/屏震/大字/HUD、音效触发。
// 世界坐标 1600×900；冰面 x∈[80,1520]、y∈[60,840]；球门在左右，门洞 y∈[330,570]；均与服务器一致。
import { audio } from '../audio.js';

const W = 1600;
const H = 900;
const DEFAULT_ARENA = Object.freeze({
  left: 80,
  right: 1520,
  top: 60,
  bottom: 840,
  goalTop: 330,
  goalBottom: 570,
  cx: 800,
  cy: 450,
});
const FIRST_TO = 7;
const MATCH_MS = 90000;
const SHIELD_OFFSET = 46;
const P_COLORS = ['#ff5c8a', '#3ee6ff'];
const P_TAGS = ['P1', 'P2'];
const P_COLOR_NAMES = ['珊瑚粉', '电青'];
const C = {
  ink: '#07060f',
  cream: '#fff4e6',
  white: '#ffffff',
  pink: '#ff4d78',
  coral: '#ff5c8a',
  cyan: '#38f3ff',
  ice: '#3ee6ff',
  gold: '#ffd24a',
  amber: '#ffb547',
  purple: '#b07cff',
  lime: '#d7ff4f',
};
const POWER_META = {
  wide: { en: 'WIDE', cn: '大拍', color: '#ffb547' },
  magnet: { en: 'MAGNET', cn: '磁力', color: '#b07cff' },
  shield: { en: 'SHIELD', cn: '护盾', color: '#38f3ff' },
  turbo: { en: 'TURBO', cn: '涡轮', color: '#d7ff4f' },
  double: { en: 'DOUBLE', cn: '双倍', color: '#ffd24a' },
  split: { en: 'SPLIT', cn: '分裂', color: '#ff9f43' },
  freeze: { en: 'FREEZE', cn: '冻结', color: '#a5f3ff' },
};
// 场地事件（与服务器 ARENA_EVENT_META 对齐；id 来自快照，这里只做兜底文案/配色）
const ARENA_EVENT_FALLBACK = {
  classic: { cn: '经典场', en: 'CLASSIC', desc: '' },
  rush: { cn: '急流带', en: 'RUSH', desc: '两侧急流带会推着冰球加速' },
  bigGoal: { cn: '大球门', en: 'BIG GOAL', desc: '门洞加宽，进球更容易' },
  tinyGoal: { cn: '紧缩门', en: 'TIGHT GOAL', desc: '门洞变窄，考验准头' },
  powerRush: { cn: '道具雨', en: 'POWER RUSH', desc: '道具刷新更快，捡到手软' },
};
const OVERDRIVE_FULL = 100;
const OVERDRIVE_MS_UI = 3600;
const FONT_DISPLAY = 'Bahnschrift, "Arial Black", Impact, "Arial Narrow", "Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", sans-serif';
const FONT_NUM = '"Bahnschrift", "Arial Narrow", "Arial Black", Consolas, "Microsoft YaHei UI", monospace';
const FONT_UI = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Hiragino Sans GB", sans-serif';

/* ============================ 通用小工具 ============================ */
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const hash01 = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

const rgbaCache = new Map();
function rgba(hex, a) {
  const alpha = Math.max(0, Math.min(1, Number.isFinite(a) ? a : 1));
  const key = `${hex}|${alpha.toFixed(3)}`;
  const hit = rgbaCache.get(key);
  if (hit) return hit;
  let h = String(hex || '#ffffff').replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const out = `rgba(${r},${g},${b},${alpha})`;
  if (rgbaCache.size > 900) rgbaCache.clear();
  rgbaCache.set(key, out);
  return out;
}

function rr(c, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  c.beginPath();
  c.moveTo(x + rad, y);
  c.arcTo(x + w, y, x + w, y + h, rad);
  c.arcTo(x + w, y + h, x, y + h, rad);
  c.arcTo(x, y + h, x, y, rad);
  c.arcTo(x, y, x + w, y, rad);
  c.closePath();
}

function truncateText(c, text, maxWidth) {
  const src = String(text == null ? '' : text);
  if (c.measureText(src).width <= maxWidth) return src;
  const chars = Array.from(src);
  while (chars.length > 1 && c.measureText(`${chars.join('')}…`).width > maxWidth) chars.pop();
  return `${chars.join('')}…`;
}

function fmtTime(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isEditableTarget(t) {
  if (!t || !t.tagName) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable === true;
}

/* ---------- 道具矢量图标（Canvas 绘制，无外部图片） ---------- */
function drawPowerIcon(c, type, x, y, s, color) {
  c.save();
  c.translate(x, y);
  c.strokeStyle = color;
  c.fillStyle = color;
  c.lineWidth = Math.max(1.5, s * 0.24);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  switch (type) {
    case 'wide': {
      c.beginPath();
      c.moveTo(-s, 0);
      c.lineTo(s, 0);
      c.moveTo(-s, 0);
      c.lineTo(-s * 0.46, -s * 0.52);
      c.moveTo(-s, 0);
      c.lineTo(-s * 0.46, s * 0.52);
      c.moveTo(s, 0);
      c.lineTo(s * 0.46, -s * 0.52);
      c.moveTo(s, 0);
      c.lineTo(s * 0.46, s * 0.52);
      c.stroke();
      break;
    }
    case 'magnet': {
      c.beginPath();
      c.moveTo(-s * 0.72, -s * 0.82);
      c.lineTo(-s * 0.72, -s * 0.05);
      c.arc(0, -s * 0.05, s * 0.72, Math.PI, 0, true);
      c.lineTo(s * 0.72, -s * 0.82);
      c.stroke();
      c.lineWidth = Math.max(2, s * 0.36);
      c.beginPath();
      c.moveTo(-s * 0.72, -s * 0.86);
      c.lineTo(-s * 0.72, -s * 0.62);
      c.moveTo(s * 0.72, -s * 0.86);
      c.lineTo(s * 0.72, -s * 0.62);
      c.stroke();
      break;
    }
    case 'shield': {
      c.beginPath();
      c.moveTo(0, -s * 0.95);
      c.lineTo(s * 0.78, -s * 0.62);
      c.lineTo(s * 0.78, s * 0.05);
      c.quadraticCurveTo(s * 0.72, s * 0.72, 0, s * 1.0);
      c.quadraticCurveTo(-s * 0.72, s * 0.72, -s * 0.78, s * 0.05);
      c.lineTo(-s * 0.78, -s * 0.62);
      c.closePath();
      c.stroke();
      c.beginPath();
      c.moveTo(-s * 0.34, 0.02 * s);
      c.lineTo(-s * 0.06, s * 0.3);
      c.lineTo(s * 0.4, -s * 0.26);
      c.stroke();
      break;
    }
    case 'turbo': {
      c.beginPath();
      c.moveTo(s * 0.16, -s * 1.0);
      c.lineTo(-s * 0.66, s * 0.1);
      c.lineTo(-s * 0.04, s * 0.1);
      c.lineTo(-s * 0.2, s * 1.0);
      c.lineTo(s * 0.66, -s * 0.16);
      c.lineTo(s * 0.04, -s * 0.16);
      c.closePath();
      c.fill();
      break;
    }
    case 'double': {
      c.font = `900 ${s * 1.5}px ${FONT_DISPLAY}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText('×2', 0, s * 0.08);
      break;
    }
    case 'split': {
      // 一颗母球分出两颗光球：中心圆点 + 两条分叉箭头
      c.beginPath();
      c.arc(0, s * 0.62, s * 0.22, 0, Math.PI * 2);
      c.fill();
      c.beginPath();
      c.moveTo(0, s * 0.36);
      c.lineTo(-s * 0.56, -s * 0.5);
      c.moveTo(-s * 0.56, -s * 0.5);
      c.lineTo(-s * 0.58, -s * 0.08);
      c.moveTo(-s * 0.56, -s * 0.5);
      c.lineTo(-s * 0.14, -s * 0.46);
      c.moveTo(0, s * 0.36);
      c.lineTo(s * 0.56, -s * 0.5);
      c.moveTo(s * 0.56, -s * 0.5);
      c.lineTo(s * 0.58, -s * 0.08);
      c.moveTo(s * 0.56, -s * 0.5);
      c.lineTo(s * 0.14, -s * 0.46);
      c.stroke();
      break;
    }
    case 'freeze': {
      // 雪花：六向冰晶
      c.lineWidth = Math.max(1.5, s * 0.2);
      for (let k = 0; k < 3; k += 1) {
        c.save();
        c.rotate((k * Math.PI) / 3);
        c.beginPath();
        c.moveTo(0, -s);
        c.lineTo(0, s);
        c.stroke();
        for (const dir of [-1, 1]) {
          c.beginPath();
          c.moveTo(0, dir * s * 0.58);
          c.lineTo(s * 0.34, dir * s * 0.9);
          c.moveTo(0, dir * s * 0.58);
          c.lineTo(-s * 0.34, dir * s * 0.9);
          c.stroke();
        }
        c.restore();
      }
      break;
    }
    default:
      break;
  }
  c.restore();
}

/* 街机大字：斜体 + 粗描边 + 渐变 + 可选霓虹光晕 */
function drawMarquee(c, text, x, y, size, opts = {}) {
  const color = opts.color || C.cream;
  const alpha = opts.alpha == null ? 1 : opts.alpha;
  const pop = opts.pop == null ? 1 : opts.pop;
  const italic = opts.italic == null ? 0.16 : opts.italic;
  const font = opts.font || FONT_DISPLAY;
  const weight = opts.weight || 900;
  c.save();
  c.globalAlpha *= clamp(alpha, 0, 1);
  c.translate(x, y);
  c.scale(pop, pop);
  c.rotate(opts.rotate == null ? -0.035 : opts.rotate);
  if (italic) c.transform(1, 0, -italic, 1, 0, 0);
  c.font = `${weight} ${Math.max(1, size)}px ${font}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.strokeStyle = 'rgba(7,6,15,0.94)';
  c.lineWidth = Math.max(3, size * 0.14);
  c.strokeText(text, 0, 0);
  const g = c.createLinearGradient(0, -size * 0.55, 0, size * 0.55);
  g.addColorStop(0, opts.top || '#fff8ee');
  g.addColorStop(0.46, color);
  g.addColorStop(1, opts.bottom || color);
  if (opts.glow) {
    c.shadowColor = rgba(opts.glow, 0.9);
    c.shadowBlur = size * 0.26;
  }
  c.fillStyle = g;
  c.fillText(text, 0, 0);
  c.restore();
}

/* ============================ 客户端渲染器 ============================ */
export default {
  id: 'neon-rink',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage) throw new Error('neon-rink: 缺少 stage');

    const mySlot = ctx.mySlot === 1 ? 1 : 0;
    const players = [
      { slot: 0, name: '玩家一' },
      { slot: 1, name: '玩家二' },
    ];
    if (Array.isArray(ctx.players)) {
      for (const p of ctx.players) {
        if (!p) continue;
        const s = p.slot === 1 ? 1 : p.slot === 0 ? 0 : -1;
        if (s < 0) continue;
        const nm = String(p.name == null ? '' : p.name).replace(/\s+/g, ' ').trim();
        if (nm) players[s].name = Array.from(nm).slice(0, 12).join('');
      }
    }
    const reduceMotion = (() => {
      try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch {
        return false;
      }
    })();
    const coarse = (() => {
      try {
        return window.matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints || 0) > 0;
      } catch {
        return false;
      }
    })();

    /* ---------------- DOM ---------------- */
    const root = document.createElement('div');
    root.className = 'nr';
    root.style.cssText = 'position:absolute;inset:0;overflow:hidden;background:#07060f;';
    const cvs = document.createElement('canvas');
    cvs.className = 'nr__canvas';
    cvs.setAttribute('role', 'img');
    cvs.setAttribute('aria-label', '霓虹冰球对战画面');
    const crt = document.createElement('div');
    crt.className = 'nr__crt';
    crt.setAttribute('aria-hidden', 'true');
    const hintEl = document.createElement('div');
    hintEl.className = 'nr__hint';
    hintEl.setAttribute('aria-hidden', 'true');
    const keyHint = mySlot === 0 ? 'W / S' : '↑ / ↓';
    hintEl.innerHTML = coarse
      ? `<i class="nr__hint-dot" style="background:${P_COLORS[mySlot]};color:${P_COLORS[mySlot]}"></i><span><b>你是 ${P_TAGS[mySlot]}</b> · 按住拖动球拍 · 能量满点 ⚡ 超载 · 建议横屏更爽</span>`
      : `<i class="nr__hint-dot" style="background:${P_COLORS[mySlot]};color:${P_COLORS[mySlot]}"></i><span><b>你是 ${P_TAGS[mySlot]}</b> · 拖动鼠标控制球拍 · <b>${keyHint}</b> 备用 · 能量满点按 <b>Space</b> 超载</span>`;
    // 手机/桌面通用的超载按钮：能量满 100 时出现（也可按 Space / Enter 触发）
    const odBtn = document.createElement('button');
    odBtn.type = 'button';
    odBtn.className = 'nr__od';
    odBtn.hidden = true;
    odBtn.setAttribute('aria-label', '触发超载');
    odBtn.innerHTML = '<span class="nr__od-bolt" aria-hidden="true">⚡</span><span class="nr__od-text"><b>超载</b><i>OVERDRIVE</i></span><kbd>Space</kbd>';
    root.append(cvs, crt, hintEl, odBtn);
    stage.append(root);
    const c2d = cvs.getContext('2d', { alpha: false });
    if (!c2d) {
      root.remove();
      throw new Error('neon-rink: 无法创建 2D 画布');
    }

    let destroyed = false;
    let raf = 0;
    let lastFrame = 0;
    let frameErrLogged = false;
    let hintShown = true;
    let hintTimer = 0;
    let ro = null;
    let layoutDirty = true;
    let cacheKey = '';
    let bgCache = null;
    let rinkCache = null;
    let snap = null;
    let snapAtPerf = 0;
    let arena = { ...DEFAULT_ARENA };
    let view = { cw: 0, ch: 0, dpr: 1, portrait: false, scale: 1, rw: 0, rh: 0, ox: 0, oy: 0, reserve: 0 };

    const homeX = (slot) => (slot === 0 ? arena.left + 240 : arena.right - 240);

    /* ---------------- 音频小工具 ---------------- */
    function sfx(name, opts) {
      try {
        audio.sfx(name, opts || {});
      } catch {
        /* 音频失败不影响游戏 */
      }
    }
    function audioReady() {
      try {
        return Boolean(audio.ctx) && !(typeof audio.isMuted === 'function' && audio.isMuted());
      } catch {
        return false;
      }
    }
    // 用共享 AudioContext 合成少量额外音色（上扬、琶音、低频警告）
    function tone({ f = 440, f2 = 0, dur = 0.16, type = 'triangle', gain = 0.045, delay = 0, pan = 0 }) {
      if (!audioReady() || document.hidden) return;
      try {
        const ac = audio.ctx;
        const t0 = ac.currentTime + 0.012 + Math.max(0, delay);
        const osc = ac.createOscillator();
        const g = ac.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(Math.max(20, f), t0);
        if (f2) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t0 + dur);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.014);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        let tail = g;
        if (pan && typeof ac.createStereoPanner === 'function') {
          const p = ac.createStereoPanner();
          p.pan.value = clamp(pan, -1, 1);
          g.connect(p);
          tail = p;
        }
        osc.connect(g);
        tail.connect(audio.masterIn || ac.destination);
        osc.start(t0);
        osc.stop(t0 + dur + 0.04);
        osc.onended = () => {
          try {
            tail.disconnect();
            g.disconnect();
            osc.disconnect();
          } catch {
            /* ignore */
          }
        };
      } catch {
        /* ignore */
      }
    }
    const panFor = (slot) => (slot === 0 ? -0.42 : 0.42);
    function goalSynth(doubled) {
      tone({ f: doubled ? 196 : 164.8, f2: doubled ? 988 : 784, dur: 0.55, type: 'sawtooth', gain: 0.03 });
      tone({ f: doubled ? 523.25 : 440, f2: doubled ? 1568 : 1175, dur: 0.42, type: 'triangle', gain: 0.028, delay: 0.04 });
    }
    function pickupSynth(type, slot) {
      const base = { wide: 392, magnet: 329.6, shield: 440, turbo: 523.25, double: 587.33, split: 349.23, freeze: 659.25 }[type] || 392;
      for (let i = 0; i < 3; i += 1) {
        tone({ f: base * [1, 1.26, 1.587][i], dur: 0.16, type: 'triangle', gain: 0.04, delay: i * 0.055, pan: panFor(slot) });
      }
    }
    function suddenSynth() {
      tone({ f: 110, f2: 46, dur: 1.05, type: 'sawtooth', gain: 0.045 });
      tone({ f: 220, f2: 92, dur: 1.05, type: 'square', gain: 0.012, delay: 0.02 });
    }
    function serveSynth(sudden) {
      tone({ f: sudden ? 523.25 : 659.25, f2: sudden ? 1046.5 : 1318.5, dur: 0.2, type: 'triangle', gain: 0.035 });
    }
    function overSynth(winner) {
      const win = winner === mySlot;
      const draw = winner === null;
      if (draw) {
        tone({ f: 440, f2: 440, dur: 0.4, type: 'triangle', gain: 0.04 });
      } else if (win) {
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone({ f, dur: 0.32, type: 'triangle', gain: 0.042, delay: 0.06 + i * 0.09 }));
      } else {
        [392, 329.63, 261.63].forEach((f, i) => tone({ f, dur: 0.36, type: 'triangle', gain: 0.036, delay: 0.08 + i * 0.12 }));
      }
    }

    /* ---------------- 视觉状态 ---------------- */
    const makePad = (slot) => ({
      x: homeX(slot),
      y: arena.cy,
      tx: homeX(slot),
      ty: arena.cy,
      r: 58,
      tr: 58,
      has: false,
      lastTX: homeX(slot),
      lastTY: arena.cy,
    });
    const vis = {
      time: 0,
      ready: false,
      phase: 'kickoff',
      sudden: false,
      puck: { x: arena.cx, y: arena.cy, tx: arena.cx, ty: arena.cy, vx: 0, vy: 0, mvx: 0, mvy: 0, spin: 0, has: false, placed: false, lastX: arena.cx, lastY: arena.cy, active: false, golden: false },
      pads: [makePad(0), makePad(1)],
      puckTrail: [],
      padTrail: [[], []],
      particles: [],
      rings: [],
      floaters: [],
      confetti: [],
      confettiWave: null,
      shake: 0,
      shakeT: 0,
      flash: { t: 1, dur: 0.4, color: C.cream, strength: 0.3 },
      score: [0, 0],
      scorePop: [0, 0],
      puckMoteAcc: 0,
      goal: null,
      suddenBanner: null,
      powerBanner: null,
      finalBanner: null,
      over: null,
      overAt: 0,
      overDelay: 0.12,
      countNum: null,
      finalPulse: 0,
      shieldFlash: [0, 0],
      // Season 2
      energy: [0, 0],
      od: [0, 0],
      extras: [],
      arenaEventId: null,
      arenaIntro: null,
      odReadyCued: false,
    };
    let odState = '';
    let lastOdAt = -1e9;

    /* ---------------- 版本/布局 ---------------- */
    function computeLayout() {
      const cw = Math.max(1, root.clientWidth || stage.clientWidth || 1);
      const ch = Math.max(1, root.clientHeight || stage.clientHeight || 1);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const portrait = cw / ch < 1.08;
      const reserve = portrait ? 64 : ch < 520 ? 46 : 0;
      const availH = Math.max(100, ch - reserve);
      let scale;
      let rw;
      let rh;
      let ox;
      let oy;
      if (portrait) {
        scale = Math.min((cw - 6) / H, availH / W);
        rw = H * scale;
        rh = W * scale;
        ox = (cw - rw) / 2;
        oy = reserve + (availH - rh) / 2;
      } else {
        scale = Math.min(cw / W, availH / H);
        rw = W * scale;
        rh = H * scale;
        ox = (cw - rw) / 2;
        oy = reserve + (availH - rh) / 2;
      }
      const bw = Math.max(1, Math.round(cw * dpr));
      const bh = Math.max(1, Math.round(ch * dpr));
      if (cvs.width !== bw || cvs.height !== bh) {
        cvs.width = bw;
        cvs.height = bh;
      }
      view = { cw, ch, dpr, portrait, scale, rw, rh, ox, oy, reserve };
    }

    function w2s(x, y) {
      if (view.portrait) return { x: view.ox + y * view.scale, y: view.oy + (W - x) * view.scale };
      return { x: view.ox + x * view.scale, y: view.oy + y * view.scale };
    }
    function screenToWorld(sx, sy) {
      if (view.portrait) return { x: W - (sy - view.oy) / view.scale, y: (sx - view.ox) / view.scale };
      return { x: (sx - view.ox) / view.scale, y: (sy - view.oy) / view.scale };
    }
    // 世界坐标 → 画布像素（含 dpr 与震屏偏移）
    function applyWorldTransform(c, shx, shy) {
      const s = view.scale * view.dpr;
      if (view.portrait) {
        c.setTransform(0, -s, s, 0, (view.ox + shx) * view.dpr, (view.oy + shy + W * view.scale) * view.dpr);
      } else {
        c.setTransform(s, 0, 0, s, (view.ox + shx) * view.dpr, (view.oy + shy) * view.dpr);
      }
    }

    /* ---------------- 离屏静态画：背景 + 冰场 ---------------- */
    function paintBackdrop(b) {
      const cw = view.cw;
      const ch = view.ch;
      b.save();
      b.fillStyle = C.ink;
      b.fillRect(0, 0, cw, ch);
      let g = b.createLinearGradient(0, 0, cw, ch);
      g.addColorStop(0, '#0d0a22');
      g.addColorStop(0.5, '#080614');
      g.addColorStop(1, '#05040c');
      b.fillStyle = g;
      b.fillRect(0, 0, cw, ch);
      const glow = (x, y, r, color, a) => {
        const rg = b.createRadialGradient(x, y, 0, x, y, r);
        rg.addColorStop(0, rgba(color, a));
        rg.addColorStop(0.55, rgba(color, a * 0.35));
        rg.addColorStop(1, rgba(color, 0));
        b.fillStyle = rg;
        b.fillRect(x - r, y - r, r * 2, r * 2);
      };
      const big = Math.max(cw, ch);
      glow(cw * 0.04, ch * 0.14, big * 0.55, '#ff4d78', 0.22);
      glow(cw * 0.98, ch * 0.84, big * 0.6, '#38f3ff', 0.18);
      glow(cw * 0.52, ch * 0.5, big * 0.48, '#b07cff', 0.1);
      // 远景霓虹透视地板
      const rnd = makeRng(1337);
      b.save();
      const horizon = ch * 0.58;
      b.strokeStyle = 'rgba(130,95,255,0.10)';
      b.lineWidth = 1;
      for (let i = 0; i < 16; i += 1) {
        const y = horizon + (ch - horizon) * Math.pow(i / 16, 1.9);
        b.beginPath();
        b.moveTo(0, y);
        b.lineTo(cw, y);
        b.stroke();
      }
      for (let i = -14; i <= 14; i += 1) {
        b.beginPath();
        b.moveTo(cw * 0.5 + i * cw * 0.016, horizon);
        b.lineTo(cw * 0.5 + i * cw * 0.11, ch);
        b.stroke();
      }
      b.restore();
      // 夜街散景
      b.save();
      for (let i = 0; i < 46; i += 1) {
        const x = rnd() * cw;
        const y = rnd() * ch;
        const rad = 0.8 + rnd() * 2.6;
        const col = i % 3 === 0 ? '#ff9ab4' : i % 3 === 1 ? '#8ff4ff' : '#fff4e6';
        b.fillStyle = rgba(col, 0.05 + rnd() * 0.13);
        b.beginPath();
        b.arc(x, y, rad, 0, Math.PI * 2);
        b.fill();
      }
      b.restore();
      // 四角压暗
      const vg = b.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.25, cw / 2, ch / 2, Math.max(cw, ch) * 0.8);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(0.68, 'rgba(3,2,8,0.26)');
      vg.addColorStop(1, 'rgba(2,1,6,0.72)');
      b.fillStyle = vg;
      b.fillRect(0, 0, cw, ch);
      b.restore();
    }

    function paintRink(rc) {
      const L = arena.left;
      const R = arena.right;
      const T = arena.top;
      const B = arena.bottom;
      const cx = arena.cx;
      const cy = arena.cy;
      const gt = arena.goalTop;
      const gb = arena.goalBottom;
      const rw = R - L;
      const rh = B - T;
      const rnd = makeRng(20241224);
      rc.save();

      /* ---- 霓虹边框灯管 ---- */
      const borderR = 56;
      rc.save();
      rc.shadowColor = 'rgba(176,124,255,0.9)';
      rc.shadowBlur = 46;
      rr(rc, L - 7, T - 7, rw + 14, rh + 14, borderR + 7);
      const tube = rc.createLinearGradient(L, T, R, B);
      tube.addColorStop(0, '#ff4d78');
      tube.addColorStop(0.35, '#ff5c8a');
      tube.addColorStop(0.62, '#b07cff');
      tube.addColorStop(0.82, '#38f3ff');
      tube.addColorStop(1, '#3ee6ff');
      rc.strokeStyle = tube;
      rc.lineWidth = 13;
      rc.stroke();
      rc.restore();
      rc.save();
      rc.shadowColor = 'rgba(255,244,230,0.8)';
      rc.shadowBlur = 14;
      rr(rc, L - 7, T - 7, rw + 14, rh + 14, borderR + 7);
      rc.strokeStyle = 'rgba(255,244,230,0.82)';
      rc.lineWidth = 3;
      rc.stroke();
      rc.restore();
      rr(rc, L - 1, T - 1, rw + 2, rh + 2, borderR);
      rc.strokeStyle = 'rgba(5,4,12,0.9)';
      rc.lineWidth = 8;
      rc.stroke();

      /* ---- 冰面 ---- */
      rc.save();
      rr(rc, L, T, rw, rh, borderR);
      rc.clip();
      let g = rc.createLinearGradient(L, T, R, B);
      g.addColorStop(0, '#13224c');
      g.addColorStop(0.32, '#0c1838');
      g.addColorStop(0.62, '#0a1430');
      g.addColorStop(1, '#0f1d40');
      rc.fillStyle = g;
      rc.fillRect(L, T, rw, rh);
      // 半场染色
      let hg = rc.createLinearGradient(L, 0, cx, 0);
      hg.addColorStop(0, 'rgba(255,77,120,0.18)');
      hg.addColorStop(0.55, 'rgba(255,77,120,0.06)');
      hg.addColorStop(1, 'rgba(255,77,120,0)');
      rc.fillStyle = hg;
      rc.fillRect(L, T, cx - L, rh);
      hg = rc.createLinearGradient(R, 0, cx, 0);
      hg.addColorStop(0, 'rgba(56,243,255,0.17)');
      hg.addColorStop(0.55, 'rgba(56,243,255,0.06)');
      hg.addColorStop(1, 'rgba(56,243,255,0)');
      rc.fillStyle = hg;
      rc.fillRect(cx, T, R - cx, rh);
      // 中央冷光
      let rg = rc.createRadialGradient(cx, cy, 20, cx, cy, 640);
      rg.addColorStop(0, 'rgba(120,200,255,0.18)');
      rg.addColorStop(0.5, 'rgba(90,140,255,0.06)');
      rg.addColorStop(1, 'rgba(90,140,255,0)');
      rc.fillStyle = rg;
      rc.fillRect(L, T, rw, rh);
      // 冰面网格
      rc.save();
      rc.strokeStyle = 'rgba(140,200,255,0.055)';
      rc.lineWidth = 1.5;
      for (let x = L + 120; x < R; x += 120) {
        rc.beginPath();
        rc.moveTo(x, T);
        rc.lineTo(x, B);
        rc.stroke();
      }
      for (let y = T + 120; y < B; y += 120) {
        rc.beginPath();
        rc.moveTo(L, y);
        rc.lineTo(R, y);
        rc.stroke();
      }
      rc.restore();
      // 冰面高光斜带
      rc.save();
      rc.globalCompositeOperation = 'lighter';
      const sheen = (x0, w, a) => {
        const sg = rc.createLinearGradient(x0, T, x0 + w * 2.2, B);
        sg.addColorStop(0, 'rgba(255,255,255,0)');
        sg.addColorStop(0.5, `rgba(200,230,255,${a})`);
        sg.addColorStop(1, 'rgba(255,255,255,0)');
        rc.fillStyle = sg;
        rc.beginPath();
        rc.moveTo(x0, T);
        rc.lineTo(x0 + w, T);
        rc.lineTo(x0 + w - 380, B);
        rc.lineTo(x0 - 380, B);
        rc.closePath();
        rc.fill();
      };
      sheen(L + 160, 150, 0.065);
      sheen(L + 500, 70, 0.045);
      sheen(cx + 150, 230, 0.055);
      sheen(R - 210, 90, 0.04);
      rc.restore();
      // 冰刀划痕
      rc.save();
      rc.lineCap = 'round';
      for (let i = 0; i < 96; i += 1) {
        const x = L + 40 + rnd() * (rw - 80);
        const y = T + 40 + rnd() * (rh - 80);
        const len = 18 + rnd() * 110;
        const ang = (rnd() - 0.5) * 0.9 + (i % 2 ? 0 : Math.PI * 0.5);
        rc.strokeStyle = `rgba(190,230,255,${(0.03 + rnd() * 0.055).toFixed(3)})`;
        rc.lineWidth = 1 + rnd() * 1.6;
        rc.beginPath();
        rc.moveTo(x, y);
        rc.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
        rc.stroke();
      }
      for (let i = 0; i < 9; i += 1) {
        const x = L + 80 + rnd() * (rw - 160);
        const y = T + 60 + rnd() * (rh - 120);
        const rad = 60 + rnd() * 130;
        rc.strokeStyle = 'rgba(200,235,255,0.045)';
        rc.lineWidth = 1.4;
        rc.beginPath();
        rc.arc(x, y, rad, rnd() * 3, rnd() * 2 + 2.5);
        rc.stroke();
      }
      rc.restore();

      /* ---- 场地线 ---- */
      rc.save();
      rc.strokeStyle = 'rgba(255,244,230,0.13)';
      rc.lineWidth = 4;
      rc.beginPath();
      rc.moveTo(L + 290, T + 26);
      rc.lineTo(L + 290, B - 26);
      rc.stroke();
      rc.beginPath();
      rc.moveTo(R - 290, T + 26);
      rc.lineTo(R - 290, B - 26);
      rc.stroke();
      rc.restore();
      for (const fx of [L + 290, R - 290]) {
        rc.save();
        rc.strokeStyle = 'rgba(255,244,230,0.16)';
        rc.lineWidth = 3;
        rc.beginPath();
        rc.arc(fx, cy, 86, 0, Math.PI * 2);
        rc.stroke();
        rc.fillStyle = 'rgba(255,244,230,0.22)';
        rc.beginPath();
        rc.arc(fx, cy, 5, 0, Math.PI * 2);
        rc.fill();
        rc.restore();
      }
      // 中线（粉 / 青双线 + 白芯）
      rc.save();
      rc.globalCompositeOperation = 'lighter';
      rc.strokeStyle = 'rgba(190,130,255,0.28)';
      rc.lineWidth = 16;
      rc.beginPath();
      rc.moveTo(cx, T + 8);
      rc.lineTo(cx, B - 8);
      rc.stroke();
      rc.restore();
      rc.save();
      rc.lineCap = 'round';
      rc.strokeStyle = '#ff5c8a';
      rc.lineWidth = 4;
      rc.beginPath();
      rc.moveTo(cx - 6, T + 14);
      rc.lineTo(cx - 6, B - 14);
      rc.stroke();
      rc.strokeStyle = '#3ee6ff';
      rc.lineWidth = 4;
      rc.beginPath();
      rc.moveTo(cx + 6, T + 14);
      rc.lineTo(cx + 6, B - 14);
      rc.stroke();
      rc.restore();
      // 中圈
      rc.save();
      const cg = rc.createLinearGradient(cx - 130, cy - 130, cx + 130, cy + 130);
      cg.addColorStop(0, 'rgba(255,92,138,0.78)');
      cg.addColorStop(0.5, 'rgba(255,244,230,0.62)');
      cg.addColorStop(1, 'rgba(62,230,255,0.78)');
      rc.strokeStyle = cg;
      rc.lineWidth = 5;
      rc.beginPath();
      rc.arc(cx, cy, 132, 0, Math.PI * 2);
      rc.stroke();
      rc.strokeStyle = 'rgba(255,244,230,0.22)';
      rc.lineWidth = 2.5;
      rc.beginPath();
      rc.arc(cx, cy, 106, 0, Math.PI * 2);
      rc.stroke();
      rc.strokeStyle = 'rgba(255,244,230,0.15)';
      rc.lineWidth = 2;
      rc.beginPath();
      rc.arc(cx, cy, 46, 0, Math.PI * 2);
      rc.stroke();
      rc.restore();
      // 中央 LOGO
      rc.save();
      rc.translate(cx, cy);
      rc.globalAlpha = 0.46;
      rc.fillStyle = C.cream;
      for (let k = 0; k < 4; k += 1) {
        rc.save();
        rc.rotate((k * Math.PI) / 2 + Math.PI / 4);
        rc.beginPath();
        rc.moveTo(0, -27);
        rc.quadraticCurveTo(5, -5, 0, 0);
        rc.quadraticCurveTo(-5, -5, 0, -27);
        rc.fill();
        rc.restore();
      }
      rc.globalAlpha = 0.44;
      rc.textAlign = 'center';
      rc.textBaseline = 'middle';
      rc.font = `900 30px ${FONT_DISPLAY}`;
      if ('letterSpacing' in rc) rc.letterSpacing = '7px';
      rc.fillStyle = C.cream;
      rc.fillText('NEON RINK', 4, -60);
      if ('letterSpacing' in rc) rc.letterSpacing = '0px';
      rc.font = `800 14px ${FONT_DISPLAY}`;
      rc.fillStyle = 'rgba(255,244,230,0.7)';
      rc.fillText('2P · 1V1 · 90s', 1, 64);
      rc.restore();
      // 球门区弧线
      for (const slot of [0, 1]) {
        const gx = slot === 0 ? L : R;
        const col = P_COLORS[slot];
        const arcR = 210;
        const start = slot === 0 ? -Math.PI * 0.36 : Math.PI * 0.64;
        const end = slot === 0 ? Math.PI * 0.36 : Math.PI * 1.36;
        rc.save();
        const rgc = rc.createRadialGradient(gx, cy, 10, gx, cy, arcR);
        rgc.addColorStop(0, rgba(col, 0.22));
        rgc.addColorStop(1, rgba(col, 0.02));
        rc.fillStyle = rgc;
        rc.beginPath();
        rc.arc(gx, cy, arcR, start, end);
        rc.lineTo(gx, cy);
        rc.closePath();
        rc.fill();
        rc.strokeStyle = rgba(col, 0.55);
        rc.lineWidth = 4;
        rc.beginPath();
        rc.arc(gx, cy, arcR, start, end);
        rc.stroke();
        rc.restore();
      }
      // 角落幽灵 P1 / P2
      rc.save();
      rc.font = `900 96px ${FONT_DISPLAY}`;
      rc.textBaseline = 'middle';
      rc.fillStyle = rgba(P_COLORS[0], 0.12);
      rc.textAlign = 'left';
      rc.fillText('P1', L + 42, B - 88);
      rc.fillStyle = rgba(P_COLORS[1], 0.12);
      rc.textAlign = 'right';
      rc.fillText('P2', R - 42, B - 88);
      rc.restore();
      rc.restore(); // unclip rink

      /* ---- 球门：能量门 + 网格 ---- */
      for (const slot of [0, 1]) {
        const col = P_COLORS[slot];
        const gx = slot === 0 ? L : R;
        const depth = 58;
        const nx0 = slot === 0 ? gx - depth : gx;
        const nx1 = slot === 0 ? gx : gx + depth;
        rc.save();
        rr(rc, nx0, gt - 4, nx1 - nx0, gb - gt + 8, 14);
        const ng = rc.createLinearGradient(nx0, 0, nx1, 0);
        ng.addColorStop(slot === 0 ? 0 : 1, 'rgba(8,7,20,0.96)');
        ng.addColorStop(slot === 0 ? 1 : 0, rgba(col, 0.26));
        rc.fillStyle = ng;
        rc.fill();
        rc.save();
        rr(rc, nx0, gt - 4, nx1 - nx0, gb - gt + 8, 14);
        rc.clip();
        rc.strokeStyle = rgba(col, 0.36);
        rc.lineWidth = 1.5;
        for (let i = -8; i < 26; i += 1) {
          rc.beginPath();
          rc.moveTo(nx0 - 20 + i * 18, gb + 10);
          rc.lineTo(nx0 + 70 + i * 18, gt - 10);
          rc.stroke();
          rc.beginPath();
          rc.moveTo(nx0 - 20 + i * 18, gt - 10);
          rc.lineTo(nx0 + 70 + i * 18, gb + 10);
          rc.stroke();
        }
        rc.restore();
        rr(rc, nx0, gt - 4, nx1 - nx0, gb - gt + 8, 14);
        rc.strokeStyle = rgba(col, 0.9);
        rc.lineWidth = 4;
        rc.stroke();
        rc.restore();
        // 球门线（能量门）
        rc.save();
        rc.shadowColor = col;
        rc.shadowBlur = 26;
        rc.strokeStyle = rgba(col, 0.55);
        rc.lineWidth = 11;
        rc.lineCap = 'round';
        rc.beginPath();
        rc.moveTo(gx, gt + 8);
        rc.lineTo(gx, gb - 8);
        rc.stroke();
        rc.strokeStyle = '#fff4e6';
        rc.lineWidth = 3.5;
        rc.beginPath();
        rc.moveTo(gx, gt + 8);
        rc.lineTo(gx, gb - 8);
        rc.stroke();
        rc.restore();
        // 门柱
        for (const py of [gt, gb]) {
          rc.save();
          rc.shadowColor = col;
          rc.shadowBlur = 24;
          rc.fillStyle = '#fff4e6';
          rc.beginPath();
          rc.arc(gx, py, 11, 0, Math.PI * 2);
          rc.fill();
          rc.fillStyle = col;
          rc.beginPath();
          rc.arc(gx, py, 7.5, 0, Math.PI * 2);
          rc.fill();
          rc.restore();
        }
        // 门内箭头
        rc.save();
        rc.globalAlpha = 0.55;
        rc.strokeStyle = '#fff4e6';
        rc.lineWidth = 3;
        rc.lineJoin = 'round';
        rc.lineCap = 'round';
        const midX = (nx0 + nx1) / 2;
        for (let k = 0; k < 2; k += 1) {
          const ox = midX + (slot === 0 ? -1 : 1) * (k * 12 - 6);
          rc.beginPath();
          rc.moveTo(ox + (slot === 0 ? 7 : -7), cy - 16);
          rc.lineTo(ox, cy);
          rc.lineTo(ox + (slot === 0 ? 7 : -7), cy + 16);
          rc.stroke();
        }
        rc.restore();
      }
      // 场边灯泡
      rc.save();
      for (let x = L + 80; x <= R - 80; x += 80) {
        const idx = Math.round((x - L) / 80);
        const colBulb = idx % 3 === 0 ? '#ff5c8a' : idx % 3 === 1 ? '#38f3ff' : '#ffd24a';
        for (const yy of [T - 20, B + 20]) {
          rc.save();
          rc.shadowColor = colBulb;
          rc.shadowBlur = 12;
          rc.fillStyle = colBulb;
          rc.globalAlpha = 0.85;
          rc.beginPath();
          rc.arc(x, yy, 4, 0, Math.PI * 2);
          rc.fill();
          rc.restore();
        }
      }
      rc.restore();
      rc.restore();
    }

    function buildCaches() {
      computeLayout();
      const key = `${view.cw}x${view.ch}@${view.dpr}|${arena.left},${arena.right},${arena.top},${arena.bottom},${arena.goalTop},${arena.goalBottom},${arena.cx},${arena.cy}`;
      if (key === cacheKey && bgCache && rinkCache) return;
      cacheKey = key;
      const dpr = view.dpr;
      const bg = document.createElement('canvas');
      bg.width = Math.max(1, Math.round(view.cw * dpr));
      bg.height = Math.max(1, Math.round(view.ch * dpr));
      const bc = bg.getContext('2d');
      bc.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintBackdrop(bc);
      bgCache = bg;

      const rk = document.createElement('canvas');
      rk.width = Math.max(1, Math.round(view.rw * dpr));
      rk.height = Math.max(1, Math.round(view.rh * dpr));
      const rc = rk.getContext('2d');
      const s = view.scale * dpr;
      if (view.portrait) rc.setTransform(0, -s, s, 0, 0, W * s);
      else rc.setTransform(s, 0, 0, s, 0, 0);
      paintRink(rc);
      rinkCache = rk;
    }

    /* ---------------- 输入 ---------------- */
    const ctrl = {
      mode: 'pointer', // 'pointer' | 'key'
      target: { x: mySlot === 0 ? 0.1667 : 0.8333, y: 0.5 },
      dirty: true,
      lastSend: -1e9,
      lastSent: null,
    };
    let activePointer = null;
    const keys = new Set();

    function hideHint() {
      if (!hintShown) return;
      hintShown = false;
      hintEl.classList.add('is-off');
      if (hintTimer) {
        clearTimeout(hintTimer);
        hintTimer = 0;
      }
    }
    function unlockAudio() {
      try {
        if (audio.unlock) audio.unlock();
      } catch {
        /* ignore */
      }
    }
    function setTargetFromPointer(evt) {
      const rect = cvs.getBoundingClientRect();
      const sx = evt.clientX - rect.left;
      const sy = evt.clientY - rect.top;
      const w = screenToWorld(sx, sy);
      const nx = clamp((w.x - arena.left) / (arena.right - arena.left), 0, 1);
      const ny = clamp((w.y - arena.top) / (arena.bottom - arena.top), 0, 1);
      ctrl.mode = 'pointer';
      ctrl.target.x = nx;
      ctrl.target.y = ny;
      ctrl.dirty = true;
      hideHint();
    }
    function onPointerDown(e) {
      if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
      unlockAudio();
      if (e.pointerType !== 'mouse') {
        if (activePointer !== null && activePointer !== e.pointerId) return;
        activePointer = e.pointerId;
        try {
          cvs.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      }
      setTargetFromPointer(e);
      e.preventDefault();
    }
    function onPointerMove(e) {
      const isMouse = e.pointerType === 'mouse' || e.pointerType === undefined;
      if (isMouse || e.pointerId === activePointer) {
        setTargetFromPointer(e);
        if (!isMouse) e.preventDefault();
      }
    }
    function onPointerUp(e) {
      if (e.pointerId === activePointer) activePointer = null;
    }
    function triggerOverdrive() {
      if (vis.over) return;
      const now = performance.now();
      if (now - lastOdAt < 180) return;
      const e = snap && Array.isArray(snap.energy) ? num(snap.energy[mySlot], 0) : 0;
      const od = snap && Array.isArray(snap.od) ? num(snap.od[mySlot], 0) : 0;
      if (od > 0 || e < OVERDRIVE_FULL - 1) return; // 没满槽就不发包（HUD 会显示进度）
      lastOdAt = now;
      try {
        ctx.net?.sendInput?.({ type: 'overdrive' });
      } catch {
        /* ignore */
      }
      hideHint();
    }
    function onOdClick(e) {
      e.preventDefault();
      unlockAudio();
      hideHint();
      triggerOverdrive();
    }
    odBtn.addEventListener('click', onOdClick);
    // 能量条/超载按钮状态（每帧轮询，状态变化才碰 DOM）
    function updateOverdriveButton() {
      const e = snap && Array.isArray(snap.energy) ? num(snap.energy[mySlot], 0) : 0;
      const od = snap && Array.isArray(snap.od) ? num(snap.od[mySlot], 0) : 0;
      let state = 'off';
      if (!vis.over) {
        if (od > 0) state = 'active';
        else if (e >= OVERDRIVE_FULL - 0.5) state = 'ready';
      }
      if (state === odState) return;
      odState = state;
      odBtn.hidden = state === 'off';
      odBtn.classList.toggle('is-ready', state === 'ready');
      odBtn.classList.toggle('is-active', state === 'active');
      const b = odBtn.querySelector('b');
      const i = odBtn.querySelector('i');
      if (b) b.textContent = state === 'active' ? '超载中' : '超载';
      if (i) i.textContent = state === 'active' ? 'ACTIVE' : 'OVERDRIVE';
    }
    function onKeyDown(e) {
      if (isEditableTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const code = e.code || '';
      if (code === 'Space' || code === 'Enter' || code === 'NumpadEnter') {
        // 抢下 Space/Enter：既触发超载，也避免焦点残留的按钮（如已隐藏的「开始」）被误触；
        // 顶栏按钮用鼠标/触摸点击即可。输入框/可编辑区域已在上面放行。
        e.preventDefault();
        if (e.repeat) return;
        unlockAudio();
        hideHint();
        triggerOverdrive();
        return;
      }
      if (code !== 'KeyW' && code !== 'KeyS' && code !== 'ArrowUp' && code !== 'ArrowDown') return;
      e.preventDefault();
      keys.add(code);
      unlockAudio();
      hideHint();
      if (ctrl.mode !== 'key') {
        ctrl.mode = 'key';
        ctrl.target.x = mySlot === 0 ? 0.36 : 0.64;
        ctrl.dirty = true;
      }
    }
    function onKeyUp(e) {
      const code = e.code || '';
      if (code === 'KeyW' || code === 'KeyS' || code === 'ArrowUp' || code === 'ArrowDown') {
        keys.delete(code);
        if (!isEditableTarget(e.target)) e.preventDefault();
      }
    }
    function clearKeys() {
      keys.clear();
    }
    function onContextMenu(e) {
      e.preventDefault();
    }
    function onVisChange() {
      lastFrame = performance.now();
    }

    cvs.addEventListener('pointerdown', onPointerDown, { passive: false });
    cvs.addEventListener('pointermove', onPointerMove, { passive: false });
    cvs.addEventListener('pointerup', onPointerUp);
    cvs.addEventListener('pointercancel', onPointerUp);
    cvs.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown, { passive: false });
    window.addEventListener('keyup', onKeyUp, { passive: false });
    window.addEventListener('blur', clearKeys);
    document.addEventListener('visibilitychange', onVisChange);

    hintTimer = setTimeout(() => hideHint(), 6800);

    function updateKeyboard(dt) {
      if (ctrl.mode !== 'key') return;
      const up = keys.has('KeyW') || keys.has('ArrowUp');
      const down = keys.has('KeyS') || keys.has('ArrowDown');
      if (up === down) return;
      ctrl.target.y = clamp(ctrl.target.y + (down ? 1 : -1) * 2.15 * dt, 0, 1);
      ctrl.dirty = true;
    }
    function sendInputIfNeeded(now) {
      if (vis.over) return;
      const gap = ctrl.dirty ? 32 : 250;
      if (now - ctrl.lastSend < gap) return;
      const x = Math.round(ctrl.target.x * 1000) / 1000;
      const y = Math.round(ctrl.target.y * 1000) / 1000;
      try {
        ctx.net?.sendInput?.({ type: 'move', x, y });
      } catch {
        /* ignore */
      }
      ctrl.lastSend = now;
      ctrl.lastSent = { x, y };
      ctrl.dirty = false;
    }

    /* ---------------- 快照 / 事件入口 ---------------- */
    function snapAgeMs() {
      if (!snap) return 0;
      const sn = num(snap.serverNow, NaN);
      if (!Number.isFinite(sn)) return clamp(performance.now() - snapAtPerf, 0, 500);
      let nowServer = Date.now();
      try {
        const t = ctx.net && typeof ctx.net.serverNow === 'function' ? ctx.net.serverNow() : NaN;
        if (Number.isFinite(t)) nowServer = t;
      } catch {
        /* ignore */
      }
      return clamp(nowServer - sn, 0, 500);
    }

    function onState(s) {
      if (destroyed || !s || typeof s !== 'object') return;
      snap = s;
      snapAtPerf = performance.now();
      if (s.arena && typeof s.arena === 'object') {
        let changed = false;
        for (const k of ['left', 'right', 'top', 'bottom', 'goalTop', 'goalBottom', 'cx', 'cy']) {
          const v = s.arena[k];
          if (Number.isFinite(v) && v !== arena[k]) {
            arena[k] = v;
            changed = true;
          }
        }
        if (changed) {
          cacheKey = '';
          layoutDirty = true; // 门洞尺寸变了（大球门/紧缩门）→ 下一帧重建静态冰场缓存
          if (!vis.ready) {
            for (let i = 0; i < 2; i += 1) {
              vis.pads[i].x = vis.pads[i].tx = homeX(i);
              vis.pads[i].y = vis.pads[i].ty = arena.cy;
            }
            vis.puck.x = vis.puck.tx = arena.cx;
            vis.puck.y = vis.puck.ty = arena.cy;
          }
        }
      }
      const first = !vis.ready;
      const prevPhase = vis.phase;
      const vpk = vis.puck;

      if (Array.isArray(s.paddles)) {
        for (let i = 0; i < 2; i += 1) {
          const p = s.paddles[i];
          const vp = vis.pads[i];
          if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
          vp.tx = p.x;
          vp.ty = p.y;
          vp.tr = Number.isFinite(p.r) && p.r > 0 ? p.r : 58;
          if (first || !vp.has) {
            vp.x = p.x;
            vp.y = p.y;
            vp.r = vp.tr;
            vp.lastTX = p.x;
            vp.lastTY = p.y;
            vp.has = true;
          }
        }
      }
      if (s.puck && Number.isFinite(s.puck.x) && Number.isFinite(s.puck.y)) {
        const pk = s.puck;
        vpk.tx = pk.x;
        vpk.ty = pk.y;
        vpk.has = true;
        vpk.active = pk.active !== false;
        vpk.golden = !!pk.golden;
        vpk.spin = num(pk.spin, 0);
        vpk.vx = num(pk.vx, 0);
        vpk.vy = num(pk.vy, 0);
        if (first || !vpk.placed) {
          vpk.x = pk.x;
          vpk.y = pk.y;
          vpk.lastX = pk.x;
          vpk.lastY = pk.y;
          vpk.placed = true;
        }
        if (s.phase === 'kickoff' && prevPhase !== 'kickoff') {
          // 进球/死球后重置中圈：直接吸附，避免球横穿冰场
          vpk.x = pk.x;
          vpk.y = pk.y;
          vpk.lastX = pk.x;
          vpk.lastY = pk.y;
          vis.puckTrail.length = 0;
        }
      }
      if (Array.isArray(s.score)) {
        for (let i = 0; i < 2; i += 1) {
          const v = Number(s.score[i]);
          if (Number.isFinite(v)) {
            if (v > vis.score[i] && vis.ready) vis.scorePop[i] = 1;
            vis.score[i] = v;
          }
        }
      }
      // ---- Season 2：超载能量 / 分裂球 / 场地事件 ----
      {
        const prevMe = vis.energy[mySlot];
        if (Array.isArray(s.energy)) {
          for (let i = 0; i < 2; i += 1) vis.energy[i] = clamp(num(s.energy[i], 0), 0, OVERDRIVE_FULL);
        }
        if (Array.isArray(s.od)) {
          for (let i = 0; i < 2; i += 1) vis.od[i] = Math.max(0, num(s.od[i], 0));
        }
        // 自己能量刚满槽 → 就绪提示音（每局每槽一次，超载用掉后可再次触发）
        if (prevMe < OVERDRIVE_FULL - 0.5 && vis.energy[mySlot] >= OVERDRIVE_FULL - 0.5 && vis.od[mySlot] <= 0 && !vis.over) {
          sfx('ui-ready', { gain: 0.36, rate: 1.08, pan: panFor(mySlot) });
          tone({ f: 660, f2: 990, dur: 0.18, type: 'triangle', gain: 0.028, pan: panFor(mySlot) });
        }
      }
      {
        // 分裂球（额外光球）：按索引匹配并平滑
        const src = Array.isArray(s.extras) ? s.extras : [];
        const next = [];
        for (let i = 0; i < src.length; i += 1) {
          const it = src[i];
          if (!Array.isArray(it) || !Number.isFinite(it[0]) || !Number.isFinite(it[1])) continue;
          const owner = it[2] === 1 ? 1 : 0;
          const prev = vis.extras[i];
          if (prev && prev.owner === owner) {
            prev.tx = it[0];
            prev.ty = it[1];
            next.push(prev);
          } else {
            next.push({ x: it[0], y: it[1], tx: it[0], ty: it[1], owner, has: true });
          }
        }
        vis.extras = next;
      }
      {
        // 场地事件：首次见到非 classic 事件时播报「本场事件」
        const ev = s.arena && s.arena.event && typeof s.arena.event === 'object' ? s.arena.event : null;
        const eid = ev && typeof ev.id === 'string' ? ev.id : null;
        if (eid && eid !== vis.arenaEventId) {
          vis.arenaEventId = eid;
          if (eid !== 'classic') {
            const fb = ARENA_EVENT_FALLBACK[eid] || {};
            vis.arenaIntro = {
              at: vis.time,
              id: eid,
              cn: typeof ev.cn === 'string' && ev.cn ? ev.cn : fb.cn || eid,
              en: typeof ev.en === 'string' && ev.en ? ev.en : fb.en || '',
              desc: typeof ev.desc === 'string' && ev.desc ? ev.desc : fb.desc || '',
              dur: 2.25,
            };
          }
        }
      }
      const nextPhase = typeof s.phase === 'string' ? s.phase : vis.phase;
      if (nextPhase !== vis.phase) {
        if (nextPhase === 'kickoff') {
          vis.puckTrail.length = 0;
          vis.countNum = null;
          vis.powerBanner = null;
        }
        vis.phase = nextPhase;
      }
      vis.sudden = !!s.sudden || nextPhase === 'sudden';
      if (first) vis.ready = true;
    }

    function spawnSparks(x, y, opts = {}) {
      const count = Math.max(0, Math.round(num(opts.count, 8)));
      const cap = reduceMotion ? 170 : 560;
      const colors = opts.colors && opts.colors.length ? opts.colors : [opts.color || C.cream];
      const spread = num(opts.spread, Math.PI * 2);
      const dir = num(opts.dir, 0);
      const speed = num(opts.speed, 320);
      const life = num(opts.life, 0.36);
      const size = num(opts.size, 2.4);
      const drag = num(opts.drag, 2.4);
      const gravity = num(opts.gravity, 0);
      const kind = opts.kind || 'spark';
      for (let i = 0; i < count; i += 1) {
        const ang = dir + (Math.random() * 2 - 1) * (spread / 2);
        const sp = speed * (0.35 + Math.random() * 0.85);
        const lf = life * (0.6 + Math.random() * 0.7);
        vis.particles.push({
          x: x + (Math.random() - 0.5) * num(opts.jitter, 8),
          y: y + (Math.random() - 0.5) * num(opts.jitter, 8),
          vx: Math.cos(ang) * sp,
          vy: Math.sin(ang) * sp,
          life: lf,
          maxLife: lf,
          size: size * (0.5 + Math.random() * 0.8),
          color: colors[Math.floor(Math.random() * colors.length)],
          drag,
          gravity,
          kind,
        });
      }
      if (vis.particles.length > cap) vis.particles.splice(0, vis.particles.length - cap);
    }

    function addRing(x, y, opts = {}) {
      vis.rings.push({
        x,
        y,
        r: num(opts.r, 14),
        vr: num(opts.vr, 320),
        life: num(opts.life, 0.4),
        maxLife: num(opts.life, 0.4),
        color: opts.color || C.cream,
        width: num(opts.width, 4),
      });
      if (vis.rings.length > 40) vis.rings.splice(0, vis.rings.length - 40);
    }

    function addFloater(x, y, text, color, opts = {}) {
      vis.floaters.push({
        x,
        y,
        text: String(text),
        color: color || C.cream,
        life: num(opts.life, 1.0),
        maxLife: num(opts.life, 1.0),
        rise: num(opts.rise, 46),
        mul: num(opts.mul, 1),
      });
      if (vis.floaters.length > 12) vis.floaters.shift();
    }

    function goalBurst(x, y, by, color, doubled) {
      const gx = by === 0 ? arena.right : arena.left;
      const gy = clamp(num(y, arena.cy), arena.goalTop + 20, arena.goalBottom - 20);
      const inward = by === 0 ? Math.PI : 0;
      const palette = [color, '#fff4e6', '#ffffff', doubled ? '#ffd24a' : '#8ff6ff', P_COLORS[1 - by]];
      const count = reduceMotion ? 32 : 84;
      for (let i = 0; i < count; i += 1) {
        const ang = inward + (Math.random() * 2 - 1) * 1.35;
        const sp = 180 + Math.random() * 1180;
        const lf = 0.45 + Math.random() * 0.8;
        vis.particles.push({
          x: gx + (Math.random() - 0.5) * 26,
          y: gy + (Math.random() - 0.5) * 150,
          vx: Math.cos(ang) * sp,
          vy: Math.sin(ang) * sp + (Math.random() - 0.5) * 280,
          life: lf,
          maxLife: lf,
          size: 1.8 + Math.random() * 3.8,
          color: palette[Math.floor(Math.random() * palette.length)],
          drag: 1.5 + Math.random() * 1.5,
          gravity: 50 + Math.random() * 150,
          kind: Math.random() < 0.55 ? 'spark' : 'glow',
        });
      }
      // 门内喷出的彩纸方块
      for (let i = 0; i < (reduceMotion ? 5 : 16); i += 1) {
        const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.3;
        const sp = 300 + Math.random() * 640;
        const lf = 0.7 + Math.random() * 0.65;
        vis.particles.push({
          x: gx + (Math.random() - 0.5) * 22,
          y: gy + (Math.random() - 0.5) * 150,
          vx: Math.cos(ang) * sp,
          vy: Math.sin(ang) * sp,
          life: lf,
          maxLife: lf,
          size: 4 + Math.random() * 4.5,
          color: doubled ? '#ffd24a' : color,
          drag: 1.1,
          gravity: 640,
          kind: 'square',
        });
      }
      // 沿门线的火花
      for (let i = 0; i < (reduceMotion ? 4 : 14); i += 1) {
        const ly = arena.goalTop + 16 + Math.random() * (arena.goalBottom - arena.goalTop - 32);
        const ang = inward + (Math.random() * 2 - 1) * 0.95;
        const sp = 380 + Math.random() * 900;
        const lf = 0.32 + Math.random() * 0.4;
        vis.particles.push({
          x: gx,
          y: ly,
          vx: Math.cos(ang) * sp,
          vy: Math.sin(ang) * sp,
          life: lf,
          maxLife: lf,
          size: 2 + Math.random() * 2.6,
          color: doubled ? '#ffd24a' : '#fff4e6',
          drag: 2.2,
          gravity: 0,
          kind: 'spark',
        });
      }
      addRing(gx, gy, { r: 24, vr: 900, life: 0.55, color: doubled ? C.gold : C.cream, width: 8 });
      addRing(gx, gy, { r: 12, vr: 540, life: 0.78, color, width: 7 });
      addRing(gx, gy, { r: 40, vr: 300, life: 0.98, color: doubled ? C.gold : P_COLORS[by], width: 12 });
      if (vis.particles.length > (reduceMotion ? 170 : 560)) vis.particles.splice(0, vis.particles.length - (reduceMotion ? 170 : 560));
    }

    function pushConfetti(colors, count) {
      const cw = view.cw;
      const ch = view.ch;
      for (let i = 0; i < count; i += 1) {
        const fromCenter = i % 5 === 0;
        const side = i % 2 === 0 ? 0 : 1;
        const ox = fromCenter ? cw * (0.3 + Math.random() * 0.4) : side === 0 ? cw * 0.04 + Math.random() * cw * 0.1 : cw * 0.86 + Math.random() * cw * 0.1;
        const oy = fromCenter ? ch * 0.3 + Math.random() * 24 : ch * 0.97 + Math.random() * 10;
        const ang = fromCenter ? -Math.PI / 2 + (Math.random() - 0.5) * 1.8 : -Math.PI / 2 + (side === 0 ? 1 : -1) * (0.3 + Math.random() * 0.55);
        const sp = (fromCenter ? 360 : 620) + Math.random() * 760;
        const life = 2.1 + Math.random() * 2.1;
        vis.confetti.push({
          x: ox,
          y: oy,
          vx: Math.cos(ang) * sp,
          vy: Math.sin(ang) * sp,
          rot: Math.random() * 6.28,
          vr: (Math.random() * 2 - 1) * 9,
          w: 5 + Math.random() * 6,
          h: 8 + Math.random() * 9,
          color: colors[Math.floor(Math.random() * colors.length)],
          life,
          maxLife: life,
          gravity: 620 + Math.random() * 180,
          drag: 0.5 + Math.random() * 0.45,
        });
      }
      if (vis.confetti.length > 200) vis.confetti.splice(0, vis.confetti.length - 200);
    }

    function spawnConfetti(winner) {
      const win = winner === mySlot;
      const draw = winner === null;
      const colors = draw
        ? [C.gold, C.cream, P_COLORS[0], P_COLORS[1]]
        : win
          ? [P_COLORS[mySlot], C.gold, C.cream, '#ffffff', P_COLORS[1 - mySlot]]
          : [P_COLORS[1 - mySlot], C.gold, C.cream, '#a78bfa', '#8ff4ff'];
      const count = reduceMotion ? 22 : win ? 92 : draw ? 48 : 36;
      pushConfetti(colors, count);
      if (win && !reduceMotion) vis.confettiWave = { at: vis.time + 0.2, colors, count: 44 };
    }

    function onEvent(evt) {
      if (destroyed || !evt || typeof evt.type !== 'string') return;
      const type = evt.type;
      if (type === 'kickoff') {
        vis.countNum = null;
        addRing(arena.cx, arena.cy, { r: 44, vr: 220, life: 0.6, color: evt.mode === 'sudden' ? C.gold : C.cream, width: 3 });
        return;
      }
      if (type === 'serve') {
        sfx('ui-go', { gain: 0.85 });
        serveSynth(!!evt.sudden);
        addRing(arena.cx, arena.cy, { r: 30, vr: 520, life: 0.5, color: evt.sudden ? C.gold : C.cream, width: 5 });
        spawnSparks(arena.cx, arena.cy, {
          count: reduceMotion ? 6 : 16,
          color: evt.sudden ? C.gold : '#9ff6ff',
          speed: 340,
          life: 0.32,
          size: 2.4,
          jitter: 26,
        });
        return;
      }
      if (type === 'paddle-hit') {
        const slot = evt.slot === 1 ? 1 : 0;
        const en = clamp((num(evt.speed, 600) - 250) / 1800, 0, 1);
        const x = num(evt.x, 800);
        const y = num(evt.y, 450);
        const color = P_COLORS[slot];
        spawnSparks(x, y, {
          count: reduceMotion ? 5 : 9 + Math.round(en * 12),
          colors: [color, '#fff4e6', '#ffffff'],
          speed: 170 + en * 560,
          life: 0.3 + en * 0.22,
          size: 2 + en * 2.6,
          jitter: 10,
        });
        addRing(x, y, { r: 16, vr: 220 + en * 280, life: 0.3, color, width: 3 });
        vis.shake = Math.max(vis.shake, 0.12 + en * 0.28 + (evt.turbo ? 0.12 : 0));
        sfx('hit', { rate: clamp(0.82 + en * 0.52, 0.8, 1.45), gain: clamp(0.5 + en * 0.42, 0.5, 0.95), pan: panFor(slot) });
        if (en > 0.55) sfx('shoot', { rate: 0.9 + en * 0.2, gain: 0.22 + en * 0.22, pan: panFor(slot) });
        return;
      }
      if (type === 'wall-hit') {
        const x = num(evt.x, 800);
        const y = num(evt.y, 450);
        const en = clamp(num(evt.speed, 500) / 1600, 0.15, 1);
        let dir = 0;
        if (evt.side === 'top') dir = Math.PI / 2;
        else if (evt.side === 'bottom') dir = -Math.PI / 2;
        else if (evt.side === 'left') dir = 0;
        else if (evt.side === 'right') dir = Math.PI;
        spawnSparks(x, y, {
          count: reduceMotion ? 4 : 7 + Math.round(en * 5),
          colors: ['#9be9ff', '#ffffff', '#3ee6ff'],
          speed: 150 + en * 320,
          life: 0.24 + en * 0.16,
          size: 1.8,
          dir,
          spread: Math.PI * 0.9,
          jitter: 6,
        });
        addRing(x, y, { r: 10, vr: 190 + en * 180, life: 0.36, color: '#9be9ff', width: 2.5 });
        vis.shake = Math.max(vis.shake, 0.05 + en * 0.1);
        sfx('bounce', { rate: 0.92 + Math.random() * 0.24, gain: 0.32 + en * 0.26, pan: clamp((x - arena.cx) / 720, -0.75, 0.75) });
        return;
      }
      if (type === 'post-hit') {
        const x = num(evt.x, arena.left);
        const y = num(evt.y, arena.cy);
        spawnSparks(x, y, { count: reduceMotion ? 5 : 12, colors: ['#fff4e6', '#ffd24a', '#ffffff'], speed: 380, life: 0.34, size: 2.2, jitter: 8 });
        addRing(x, y, { r: 8, vr: 260, life: 0.34, color: C.gold, width: 3 });
        vis.shake = Math.max(vis.shake, 0.2);
        sfx('ricochet', { rate: 0.95 + Math.random() * 0.22, gain: 0.6, pan: panFor(x < arena.cx ? 0 : 1) });
        return;
      }
      if (type === 'goal') {
        const by = evt.by === 1 ? 1 : 0;
        const color = P_COLORS[by];
        const doubled = !!evt.double;
        const sudden = !!evt.sudden;
        const x = num(evt.x, by === 0 ? arena.right : arena.left);
        const y = num(evt.y, arena.cy);
        vis.goal = { by, at: vis.time, color, double: doubled, sudden, extra: !!evt.extra, x, y };
        vis.puckTrail.length = 0;
        vis.powerBanner = null;
        vis.shake = Math.max(vis.shake, reduceMotion ? 0.35 : 1);
        vis.flash = { color: doubled ? C.gold : color, t: 0, dur: 0.42, strength: reduceMotion ? 0.1 : 0.28 };
        goalBurst(x, y, by, color, doubled);
        sfx('goal', { gain: 1, pan: by === 0 ? -0.15 : 0.15 });
        sfx('explode', { gain: reduceMotion ? 0.36 : 0.62, delay: 0.03, pan: by === 0 ? -0.2 : 0.2 });
        if (doubled) sfx('powerup', { gain: 0.45, rate: 0.85, delay: 0.08 });
        goalSynth(doubled);
        return;
      }
      if (type === 'powerup-spawn') {
        const x = num(evt.x, arena.cx);
        const y = num(evt.y, arena.cy);
        const meta = POWER_META[evt.powerup] || POWER_META.wide;
        addRing(x, y, { r: 12, vr: 260, life: 0.5, color: meta.color, width: 3 });
        addRing(x, y, { r: 4, vr: 120, life: 0.65, color: '#fff4e6', width: 2 });
        sfx('spawn', { gain: 0.3, rate: 1.04 });
        return;
      }
      if (type === 'powerup') {
        const slot = evt.slot === 1 ? 1 : 0;
        const ptype = POWER_META[evt.powerup] ? evt.powerup : 'wide';
        const meta = POWER_META[ptype];
        const x = num(evt.x, homeX(slot));
        const y = num(evt.y, arena.cy);
        vis.powerBanner = { at: vis.time, type: ptype, slot, dur: 1.05 };
        spawnSparks(x, y, {
          count: reduceMotion ? 10 : 26,
          colors: [meta.color, '#fff4e6', '#ffffff'],
          speed: 420,
          life: 0.5,
          size: 2.8,
          jitter: 20,
          gravity: 120,
        });
        addRing(x, y, { r: 20, vr: 460, life: 0.55, color: meta.color, width: 5 });
        addRing(x, y, { r: 10, vr: 240, life: 0.7, color: '#fff4e6', width: 3 });
        addFloater(x, y, `${meta.en} · ${meta.cn}`, meta.color, { life: 1.0, rise: 58, mul: 1.12 });
        vis.shake = Math.max(vis.shake, 0.2);
        sfx('powerup', { gain: 0.78, rate: 1.0 + slot * 0.05, pan: panFor(slot) });
        pickupSynth(ptype, slot);
        return;
      }
      if (type === 'powerup-end') {
        if (evt.reason === 'expired') {
          // 效果到期：轻提示
          sfx('ui-tick', { gain: 0.13, rate: 0.8 });
        }
        return;
      }
      if (type === 'powerup-expire') {
        const x = num(evt.x, arena.cx);
        const y = num(evt.y, arena.cy);
        addRing(x, y, { r: 30, vr: 100, life: 0.35, color: '#9aa0b8', width: 2 });
        return;
      }
      if (type === 'shield-hit') {
        const slot = evt.slot === 1 ? 1 : 0;
        const x = num(evt.x, slot === 0 ? arena.left + SHIELD_OFFSET : arena.right - SHIELD_OFFSET);
        const y = num(evt.y, arena.cy);
        const color = P_COLORS[slot];
        vis.shieldFlash[slot] = 1;
        vis.shake = Math.max(vis.shake, 0.45);
        spawnSparks(x, y, {
          count: reduceMotion ? 8 : 22,
          colors: [color, '#9ff6ff', '#fff4e6'],
          speed: 520,
          life: 0.42,
          size: 2.6,
          dir: slot === 0 ? 0 : Math.PI,
          spread: Math.PI * 0.9,
          jitter: 26,
        });
        addRing(x, y, { r: 22, vr: 620, life: 0.42, color: '#9ff6ff', width: 6 });
        addRing(x, y, { r: 12, vr: 360, life: 0.55, color, width: 5 });
        addFloater(x, y - 40, 'BLOCK!', '#9ff6ff', { life: 0.85, rise: 40, mul: 0.95 });
        sfx('ricochet', { gain: 0.72, rate: 0.78, pan: panFor(slot) });
        sfx('bounce', { gain: 0.55, rate: 0.7, pan: panFor(slot) });
        tone({ f: 740, f2: 300, dur: 0.22, type: 'square', gain: 0.028, pan: panFor(slot) });
        return;
      }
      if (type === 'overdrive-start') {
        const slot = evt.slot === 1 ? 1 : 0;
        const color = P_COLORS[slot];
        const x = num(evt.x, homeX(slot));
        const y = num(evt.y, arena.cy);
        vis.od[slot] = Math.max(vis.od[slot], num(evt.ms, OVERDRIVE_MS_UI));
        addFloater(x, y, 'OVERDRIVE!', C.gold, { life: 1.15, rise: 66, mul: 1.2 });
        spawnSparks(x, y, {
          count: reduceMotion ? 10 : 28,
          colors: [C.gold, '#fff4e6', color, '#ffb547'],
          speed: 520,
          life: 0.55,
          size: 2.8,
          jitter: 16,
          gravity: 80,
        });
        addRing(x, y, { r: 26, vr: 560, life: 0.55, color: C.gold, width: 7 });
        addRing(x, y, { r: 12, vr: 300, life: 0.75, color, width: 5 });
        vis.shake = Math.max(vis.shake, 0.38);
        vis.flash = { color: C.gold, t: 0, dur: 0.26, strength: reduceMotion ? 0.04 : 0.1 };
        sfx('whoosh', { gain: 0.62, rate: 1.12, pan: panFor(slot) });
        sfx('powerup', { gain: 0.5, rate: 1.18, pan: panFor(slot) });
        tone({ f: 220, f2: 880, dur: 0.34, type: 'sawtooth', gain: 0.03, pan: panFor(slot) });
        return;
      }
      if (type === 'overdrive-end') {
        const slot = evt.slot === 1 ? 1 : 0;
        vis.od[slot] = 0;
        const vp = vis.pads[slot];
        addRing(vp.x, vp.y, { r: 30, vr: 160, life: 0.35, color: C.gold, width: 3 });
        return;
      }
      if (type === 'turbo-hit') {
        const slot = evt.slot === 1 ? 1 : 0;
        const x = num(evt.x, 800);
        const y = num(evt.y, 450);
        vis.shake = Math.max(vis.shake, 0.32);
        spawnSparks(x, y, {
          count: reduceMotion ? 8 : 20,
          colors: ['#d7ff4f', '#fff4e6', '#ffd24a'],
          speed: 640,
          life: 0.38,
          size: 2.6,
          jitter: 10,
        });
        addRing(x, y, { r: 14, vr: 520, life: 0.4, color: '#d7ff4f', width: 5 });
        sfx('whoosh', { gain: 0.55, rate: 1.25, pan: panFor(slot) });
        return;
      }
      if (type === 'sudden-death') {
        // 横幅在发球（1.2s）前淡出，避免盖住中圈开球
        vis.suddenBanner = { at: vis.time, dur: 1.16 };
        vis.shake = Math.max(vis.shake, reduceMotion ? 0.25 : 0.75);
        vis.flash = { color: C.gold, t: 0, dur: 0.3, strength: 0.16 };
        addRing(arena.cx, arena.cy, { r: 80, vr: 760, life: 0.9, color: C.gold, width: 10 });
        addRing(arena.cx, arena.cy, { r: 140, vr: 460, life: 1.25, color: '#fff4e6', width: 5 });
        sfx('alarm', { gain: 0.78 });
        suddenSynth();
        return;
      }
      if (type === 'final-ten') {
        const left = num(evt.left, 10);
        vis.finalPulse = 1;
        if (left === 10) vis.finalBanner = { at: vis.time, dur: 1.15 };
        if (left <= 3) vis.shake = Math.max(vis.shake, 0.1);
        sfx('tick', { gain: left <= 3 ? 0.85 : 0.5, rate: left <= 3 ? 1.24 : 1.0 });
        return;
      }
      if (type === 'dead-puck') {
        sfx('ui-countdown', { gain: 0.3, rate: 0.82 });
        vis.countNum = null;
        return;
      }
      // 未知事件忽略
    }

    function onOver(result) {
      if (destroyed || vis.over) return;
      const r = result && typeof result === 'object' ? result : {};
      const winner = r.winner === 0 || r.winner === 1 ? r.winner : null;
      const stats = r.stats && typeof r.stats === 'object' ? r.stats : {};
      const score = Array.isArray(stats.score) && stats.score.length >= 2 ? [num(stats.score[0], vis.score[0]), num(stats.score[1], vis.score[1])] : [vis.score[0], vis.score[1]];
      vis.over = {
        winner,
        mySlot,
        reason: typeof r.reason === 'string' ? r.reason : 'finished',
        summary: typeof stats.summary === 'string' ? stats.summary : '',
        score,
        rows: Array.isArray(stats.rows) ? stats.rows : [],
      };
      vis.overAt = vis.time;
      const goalJustNow = Boolean(vis.goal) && vis.time - vis.goal.at < 0.7;
      vis.overDelay = goalJustNow ? 0.6 : 0.12;
      vis.powerBanner = null;
      vis.finalBanner = null;
      if (winner === null) {
        vis.shake = Math.max(vis.shake, 0.25);
      } else if (winner === mySlot) {
        vis.shake = Math.max(vis.shake, reduceMotion ? 0.2 : 0.5);
        vis.flash = { color: P_COLORS[mySlot], t: 0, dur: 0.5, strength: reduceMotion ? 0.06 : 0.14 };
      } else {
        vis.shake = Math.max(vis.shake, 0.2);
      }
      spawnConfetti(winner);
      // 注意：胜负主音 ui-victory / ui-defeat 由 App 结算层负责，这里只做轻量氛围音
      sfx('whoosh', { gain: 0.28, rate: 0.9 });
      overSynth(winner);
    }

    /* ---------------- 逻辑插值 / 粒子更新 ---------------- */
    function getEffects() {
      const out = [[], []];
      const arr = snap && Array.isArray(snap.effects) ? snap.effects : [];
      const age = snapAgeMs();
      for (const e of arr) {
        if (!e || (e.slot !== 0 && e.slot !== 1)) continue;
        if (!POWER_META[e.type]) continue;
        const left = Math.max(0, num(e.left, 0) - age);
        if (left <= 0) continue;
        if (out[e.slot].length >= 6) continue;
        out[e.slot].push({ type: e.type, left, dur: Math.max(1, num(e.dur, 7000)), color: POWER_META[e.type].color });
      }
      return out;
    }

    function updateVisuals(dt) {
      const fPad = 1 - Math.exp(-dt * 42);
      for (let i = 0; i < 2; i += 1) {
        const vp = vis.pads[i];
        if (!vp.has) continue;
        const dx = vp.tx - vp.x;
        const dy = vp.ty - vp.y;
        if (Math.hypot(dx, dy) > 340) {
          vp.x = vp.tx;
          vp.y = vp.ty;
        } else {
          vp.x += dx * fPad;
          vp.y += dy * fPad;
        }
        vp.r += (vp.tr - vp.r) * (1 - Math.exp(-dt * 16));
        if (Math.hypot(vp.x - vp.lastTX, vp.y - vp.lastTY) > 3) {
          vp.lastTX = vp.x;
          vp.lastTY = vp.y;
          vis.padTrail[i].push({ x: vp.x, y: vp.y, r: vp.r, t: vis.time });
          if (vis.padTrail[i].length > 9) vis.padTrail[i].shift();
        }
        while (vis.padTrail[i].length && vis.time - vis.padTrail[i][0].t > 0.16) vis.padTrail[i].shift();
      }
      const vpk = vis.puck;
      if (vpk.has) {
        const dx = vpk.tx - vpk.x;
        const dy = vpk.ty - vpk.y;
        if (Math.hypot(dx, dy) > 420) {
          vpk.x = vpk.tx;
          vpk.y = vpk.ty;
        } else {
          const f = 1 - Math.exp(-dt * 36);
          vpk.x += dx * f;
          vpk.y += dy * f;
        }
        const ndt = Math.max(dt, 0.001);
        vpk.mvx = (vpk.x - vpk.lastX) / ndt;
        vpk.mvy = (vpk.y - vpk.lastY) / ndt;
        vpk.lastX = vpk.x;
        vpk.lastY = vpk.y;
        const msp = Math.hypot(vpk.mvx, vpk.mvy);
        const gameLive = vis.phase === 'play' || vis.phase === 'sudden';
        // 高速滑行时从光球上抖落的星火（粒子拖尾）
        if (vpk.active && gameLive && !vis.over && msp > 260 && !reduceMotion) {
          vis.puckMoteAcc = Math.min(6, vis.puckMoteAcc + dt * (26 + clamp(msp / 2200, 0, 1) * 46));
          while (vis.puckMoteAcc >= 1) {
            vis.puckMoteAcc -= 1;
            const ang = Math.random() * Math.PI * 2;
            const sp = 16 + Math.random() * 86;
            const lf = 0.2 + Math.random() * 0.26;
            vis.particles.push({
              x: vpk.x + (Math.random() - 0.5) * 16,
              y: vpk.y + (Math.random() - 0.5) * 16,
              vx: -vpk.mvx * 0.06 + Math.cos(ang) * sp,
              vy: -vpk.mvy * 0.06 + Math.sin(ang) * sp,
              life: lf,
              maxLife: lf,
              size: 1.2 + Math.random() * 2.0,
              color: vpk.golden ? '#ffd24a' : '#8ff4ff',
              drag: 2.0,
              gravity: 0,
              kind: 'glow',
            });
          }
          if (vis.particles.length > 560) vis.particles.splice(0, vis.particles.length - 560);
        } else {
          vis.puckMoteAcc = 0;
        }
        if (vpk.active && gameLive && !vis.over && msp > 70) {
          const trail = vis.puckTrail;
          const last = trail.length ? trail[trail.length - 1] : null;
          if (last) {
            // 高速时在两点间补点，拖尾是连续光带而不是一串泡泡
            const dx = vpk.x - last.x;
            const dy = vpk.y - last.y;
            const seg = Math.hypot(dx, dy);
            if (seg > 9) {
              const n = Math.min(10, Math.ceil(seg / 9));
              for (let k = 1; k <= n; k += 1) trail.push({ x: last.x + (dx * k) / n, y: last.y + (dy * k) / n, t: vis.time });
            } else {
              trail.push({ x: vpk.x, y: vpk.y, t: vis.time });
            }
          } else {
            trail.push({ x: vpk.x, y: vpk.y, t: vis.time });
          }
          if (trail.length > 110) trail.splice(0, trail.length - 110);
        }
        while (vis.puckTrail.length && vis.time - vis.puckTrail[0].t > 0.22) vis.puckTrail.shift();
        if ((!vpk.active || !gameLive) && vis.puckTrail.length > 2) {
          vis.puckTrail.splice(0, Math.max(1, Math.floor(vis.puckTrail.length * 0.3)));
        }
      }
      // 分裂球（额外光球）位置平滑
      for (let i = 0; i < vis.extras.length; i += 1) {
        const ex = vis.extras[i];
        if (!ex.has) continue;
        const dx = ex.tx - ex.x;
        const dy = ex.ty - ex.y;
        if (Math.hypot(dx, dy) > 300) {
          ex.x = ex.tx;
          ex.y = ex.ty;
        } else {
          const f = 1 - Math.exp(-dt * 38);
          ex.x += dx * f;
          ex.y += dy * f;
        }
      }
      // 粒子
      for (let i = vis.particles.length - 1; i >= 0; i -= 1) {
        const p = vis.particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          vis.particles[i] = vis.particles[vis.particles.length - 1];
          vis.particles.pop();
          continue;
        }
        const drag = Math.exp(-p.drag * dt);
        p.vx *= drag;
        p.vy *= drag;
        p.vy += p.gravity * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
      // 冲击波环
      for (let i = vis.rings.length - 1; i >= 0; i -= 1) {
        const r = vis.rings[i];
        r.life -= dt;
        if (r.life <= 0) {
          vis.rings[i] = vis.rings[vis.rings.length - 1];
          vis.rings.pop();
          continue;
        }
        r.r += r.vr * dt;
      }
      // 浮字
      for (let i = vis.floaters.length - 1; i >= 0; i -= 1) {
        const f = vis.floaters[i];
        f.life -= dt;
        if (f.life <= 0) vis.floaters.splice(i, 1);
      }
      // 屏幕彩带
      for (let i = vis.confetti.length - 1; i >= 0; i -= 1) {
        const p = vis.confetti[i];
        p.life -= dt;
        if (p.life <= 0 || p.y > view.ch + 40) {
          vis.confetti.splice(i, 1);
          continue;
        }
        const drag = Math.exp(-p.drag * dt);
        p.vx *= drag;
        p.vy += p.gravity * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        p.vx += Math.sin(vis.time * 5 + p.rot) * 26 * dt;
      }
      if (vis.confettiWave && vis.time >= vis.confettiWave.at) {
        pushConfetti(vis.confettiWave.colors, vis.confettiWave.count);
        vis.confettiWave = null;
      }
      // 计时/衰减
      vis.shakeT += dt;
      vis.shake *= Math.exp(-dt * 4.6);
      if (vis.shake < 0.004) vis.shake = 0;
      vis.flash.t += dt;
      for (let i = 0; i < 2; i += 1) {
        vis.scorePop[i] = Math.max(0, vis.scorePop[i] - dt * 2.6);
        vis.shieldFlash[i] = Math.max(0, vis.shieldFlash[i] - dt * 3.6);
      }
      vis.finalPulse = Math.max(0, vis.finalPulse - dt * 2.2);
      if (vis.goal && vis.time - vis.goal.at > 1.75) vis.goal = null;
      if (vis.finalBanner && vis.time - vis.finalBanner.at > vis.finalBanner.dur) vis.finalBanner = null;
      if (vis.powerBanner && vis.time - vis.powerBanner.at > vis.powerBanner.dur) vis.powerBanner = null;
    }

    function updateCountdownSound() {
      if (!snap || snap.phase !== 'kickoff' || vis.over) {
        vis.countNum = null;
        return;
      }
      if (vis.suddenBanner && vis.time - vis.suddenBanner.at < 1.2) {
        vis.countNum = null;
        return;
      }
      const age = snapAgeMs();
      const left = Math.max(0, num(snap.pauseLeft, 0) - age);
      const n = clamp(Math.ceil(left / 400), 1, 3);
      if (n !== vis.countNum) {
        vis.countNum = n;
        // 开局第一次：App 预卷刚播过 3-2-1 和 GO，这里不再叠一个 3
        if (!(snap.kickoffMode === 'start' && n === 3)) {
          sfx('ui-countdown', { gain: 0.48, rate: 0.95 + (3 - n) * 0.045 });
        }
      }
    }

    /* ---------------- 世界绘制 ---------------- */
    function drawGoalEnergy(c, t) {
      const cy = (arena.goalTop + arena.goalBottom) / 2;
      for (const slot of [0, 1]) {
        const gx = slot === 0 ? arena.left : arena.right;
        const color = P_COLORS[slot];
        let heat = 0;
        if (vis.puck.has && vis.puck.active) heat = clamp(1 - Math.abs(vis.puck.x - gx) / 270, 0, 1);
        let flash = 0;
        if (vis.goal && vis.goal.by === 1 - slot) flash = clamp(1 - (vis.time - vis.goal.at) / 1.1, 0, 1);
        const pulse = 0.5 + 0.5 * Math.sin(t * 3.4 + slot * 2.1);
        const a = 0.14 + 0.1 * pulse + heat * 0.26 + flash * 0.55;
        c.save();
        c.globalCompositeOperation = 'lighter';
        const rg = c.createRadialGradient(gx, cy, 8, gx, cy, 235);
        rg.addColorStop(0, rgba(color, a));
        rg.addColorStop(0.45, rgba(color, a * 0.35));
        rg.addColorStop(1, rgba(color, 0));
        c.fillStyle = rg;
        c.fillRect(gx - 240, arena.goalTop - 120, 480, arena.goalBottom - arena.goalTop + 240);
        // 门线能量刻度
        c.strokeStyle = rgba('#fff4e6', 0.26 + heat * 0.38 + flash * 0.3);
        c.lineWidth = 2.4;
        c.lineCap = 'round';
        for (let k = 0; k < 5; k += 1) {
          const u = (((t * 0.42 * (slot === 0 ? 1 : -1) + k / 5) % 1) + 1) % 1;
          const y = arena.goalTop + 28 + u * (arena.goalBottom - arena.goalTop - 56);
          const ox = gx + (slot === 0 ? 5 : -5);
          c.beginPath();
          c.moveTo(ox, y - 11);
          c.lineTo(ox, y + 11);
          c.stroke();
        }
        c.restore();
      }
    }

    function drawShields(c, t, effs) {
      for (const slot of [0, 1]) {
        if (!effs[slot].some((e) => e.type === 'shield')) continue;
        const sx = slot === 0 ? arena.left + SHIELD_OFFSET : arena.right - SHIELD_OFFSET;
        const y0 = arena.goalTop - 8;
        const y1 = arena.goalBottom + 8;
        const color = P_COLORS[slot];
        const flash = vis.shieldFlash[slot];
        const pulse = 0.5 + 0.5 * Math.sin(t * 5 + slot * 1.7);
        c.save();
        c.lineCap = 'round';
        c.globalCompositeOperation = 'lighter';
        c.strokeStyle = rgba(color, 0.16 + 0.1 * pulse + flash * 0.4);
        c.lineWidth = 30 + flash * 18;
        c.beginPath();
        c.moveTo(sx, y0);
        c.lineTo(sx, y1);
        c.stroke();
        c.strokeStyle = rgba('#9ff6ff', 0.86);
        c.lineWidth = 5;
        c.beginPath();
        c.moveTo(sx, y0 + 4);
        c.lineTo(sx, y1 - 4);
        c.stroke();
        c.strokeStyle = rgba('#fff4e6', 0.72 + flash * 0.28);
        c.lineWidth = 2.4;
        for (let k = 0; k < 24; k += 1) {
          const y = y0 + 10 + k * 13 + ((t * 26) % 13);
          if (y > y1 - 8) continue;
          c.beginPath();
          c.moveTo(sx - 9, y + 6);
          c.lineTo(sx + 9, y - 6);
          c.stroke();
        }
        c.fillStyle = '#fff4e6';
        for (const yy of [y0, y1]) {
          c.beginPath();
          c.arc(sx, yy, 4.5, 0, Math.PI * 2);
          c.fill();
        }
        c.restore();
        drawPowerIcon(c, 'shield', sx, (arena.goalTop + arena.goalBottom) / 2, 13, 'rgba(255,244,230,0.92)');
      }
    }

    function drawTrail(c, arr, color, baseR, alpha) {
      if (!arr.length) return;
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < arr.length; i += 1) {
        const p = arr[i];
        const age = (vis.time - p.t) / 0.22;
        if (age >= 1) continue;
        const f = 1 - age;
        c.fillStyle = rgba(color, alpha * f * f);
        c.beginPath();
        c.arc(p.x, p.y, baseR * (0.35 + 0.65 * f), 0, Math.PI * 2);
        c.fill();
      }
      c.restore();
    }

    function drawPadTrail(c, slot) {
      const arr = vis.padTrail[slot];
      if (!arr.length) return;
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < arr.length; i += 1) {
        const p = arr[i];
        const age = (vis.time - p.t) / 0.16;
        if (age >= 1) continue;
        const f = 1 - age;
        c.fillStyle = rgba(P_COLORS[slot], 0.15 * f);
        c.beginPath();
        c.arc(p.x, p.y, p.r * (0.72 + 0.22 * f), 0, Math.PI * 2);
        c.fill();
      }
      c.restore();
    }

    function drawPowerup(c, item, t) {
      const meta = POWER_META[item.type];
      if (!meta) return;
      const color = meta.color;
      const x = num(item.x, arena.cx);
      const y = num(item.y, arena.cy) + Math.sin(t * 2.3 + x * 0.011) * 4;
      const ttl = num(item.ttl, 12000) - snapAgeMs();
      const frac = clamp(ttl / 12000, 0, 1);
      const blink = ttl < 2400 ? 0.62 + 0.38 * Math.abs(Math.sin(t * 8)) : 1;
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.globalAlpha = blink;
      const rg = c.createRadialGradient(x, y, 2, x, y, 78);
      rg.addColorStop(0, rgba(color, 0.52));
      rg.addColorStop(0.42, rgba(color, 0.18));
      rg.addColorStop(1, rgba(color, 0));
      c.fillStyle = rg;
      c.beginPath();
      c.arc(x, y, 78, 0, Math.PI * 2);
      c.fill();
      c.restore();
      // 旋转菱形框
      c.save();
      c.globalAlpha = blink;
      c.translate(x, y);
      c.rotate(t * 0.9 + (num(item.id, 0) % 7) * 0.4);
      c.strokeStyle = rgba(color, 0.9);
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(0, -38);
      c.lineTo(38, 0);
      c.lineTo(0, 38);
      c.lineTo(-38, 0);
      c.closePath();
      c.stroke();
      c.rotate(-t * 1.7);
      c.strokeStyle = rgba('#fff4e6', 0.5);
      c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(0, -45);
      c.lineTo(45, 0);
      c.lineTo(0, 45);
      c.lineTo(-45, 0);
      c.closePath();
      c.stroke();
      c.restore();
      // 内核
      const disc = c.createRadialGradient(x - 6, y - 8, 3, x, y, 28);
      disc.addColorStop(0, '#fff8ee');
      disc.addColorStop(0.38, color);
      disc.addColorStop(1, rgba(color, 0.55));
      c.fillStyle = disc;
      c.beginPath();
      c.arc(x, y, 27, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = rgba('#fff4e6', 0.85);
      c.lineWidth = 2.2;
      c.beginPath();
      c.arc(x, y, 27, 0, Math.PI * 2);
      c.stroke();
      drawPowerIcon(c, item.type, x, y, 16, '#150b2b');
      // 剩余时间弧
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.strokeStyle = rgba('#fff4e6', 0.85);
      c.lineWidth = 3.2;
      c.lineCap = 'round';
      c.beginPath();
      c.arc(x, y, 44, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
      c.stroke();
      c.restore();
      // 英文名（随冰场旋转，在竖屏下是一块转向的霓虹招牌）
      c.save();
      c.globalAlpha = 0.92 * blink;
      c.font = `800 15px ${FONT_DISPLAY}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.strokeStyle = 'rgba(7,6,15,0.85)';
      c.lineWidth = 4;
      c.strokeText(meta.en, x, y + 68);
      c.fillStyle = color;
      c.fillText(meta.en, x, y + 68);
      c.restore();
    }

    function drawPaddle(c, p, slot, t, effs) {
      if (!p.has) return;
      const color = P_COLORS[slot];
      const r = p.r;
      const has = (ty) => effs.some((e) => e.type === ty);
      // 影子
      c.save();
      c.fillStyle = 'rgba(2,4,12,0.55)';
      c.beginPath();
      c.ellipse(p.x + 7, p.y + 10, r * 1.02, r * 0.9, 0, 0, Math.PI * 2);
      c.fill();
      c.restore();
      // 外发光
      c.save();
      c.globalCompositeOperation = 'lighter';
      const glowR = r * (has('wide') ? 1.95 : 1.9);
      const g = c.createRadialGradient(p.x, p.y, r * 0.55, p.x, p.y, glowR);
      g.addColorStop(0, rgba(color, 0.36));
      g.addColorStop(0.55, rgba(color, 0.13));
      g.addColorStop(1, rgba(color, 0));
      c.fillStyle = g;
      c.beginPath();
      c.arc(p.x, p.y, glowR, 0, Math.PI * 2);
      c.fill();
      c.restore();

      c.save();
      c.translate(p.x, p.y);
      // 拍面
      let bg = c.createRadialGradient(-r * 0.32, -r * 0.36, r * 0.08, 0, 0, r);
      bg.addColorStop(0, '#2d2647');
      bg.addColorStop(0.52, '#171329');
      bg.addColorStop(1, '#0a0818');
      c.fillStyle = bg;
      c.beginPath();
      c.arc(0, 0, r, 0, Math.PI * 2);
      c.fill();
      // 外圈霓虹
      const rim = c.createLinearGradient(-r, -r, r, r);
      rim.addColorStop(0, '#fff8ee');
      rim.addColorStop(0.35, color);
      rim.addColorStop(1, rgba(color, 0.72));
      c.strokeStyle = rim;
      c.lineWidth = Math.max(3, r * 0.11);
      c.beginPath();
      c.arc(0, 0, r - c.lineWidth * 0.5, 0, Math.PI * 2);
      c.stroke();
      // 内圈
      c.strokeStyle = rgba(color, 0.46);
      c.lineWidth = Math.max(1.6, r * 0.045);
      c.beginPath();
      c.arc(0, 0, r * 0.72, 0, Math.PI * 2);
      c.stroke();
      // 高光弧
      c.strokeStyle = 'rgba(255,248,238,0.58)';
      c.lineWidth = Math.max(2, r * 0.075);
      c.lineCap = 'round';
      c.beginPath();
      c.arc(0, 0, r * 0.72, Math.PI * 1.06, Math.PI * 1.42);
      c.stroke();
      // 中央徽记
      c.save();
      c.rotate(Math.PI / 4 + Math.sin(t * 1.4 + slot * 2) * 0.07);
      c.fillStyle = rgba(color, 0.95);
      rr(c, -r * 0.22, -r * 0.22, r * 0.44, r * 0.44, r * 0.1);
      c.fill();
      c.fillStyle = '#0b0818';
      rr(c, -r * 0.1, -r * 0.1, r * 0.2, r * 0.2, r * 0.045);
      c.fill();
      c.restore();
      // P1/P2 标记点
      c.fillStyle = rgba('#fff4e6', 0.9);
      for (let k = 0; k <= slot; k += 1) {
        c.beginPath();
        c.arc((k - slot / 2) * r * 0.17, -r * 0.5, r * 0.056, 0, Math.PI * 2);
        c.fill();
      }
      // 道具光环
      if (has('wide')) {
        c.save();
        c.rotate(t * 0.8);
        c.strokeStyle = rgba(C.amber, 0.9);
        c.lineWidth = Math.max(2.5, r * 0.045);
        c.setLineDash([r * 0.34, r * 0.2]);
        c.beginPath();
        c.arc(0, 0, r + 8, 0, Math.PI * 2);
        c.stroke();
        c.restore();
      }
      if (has('magnet')) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 2; k += 1) {
          const ph = ((t * 0.9 + k * 0.5) % 1 + 1) % 1;
          const rr2 = r * 1.25 + ph * r * 0.95;
          c.strokeStyle = rgba(C.purple, (1 - ph) * 0.62);
          c.lineWidth = 2.6;
          c.setLineDash([3, 8]);
          c.lineDashOffset = -t * 20;
          c.beginPath();
          c.arc(0, 0, rr2, 0, Math.PI * 2);
          c.stroke();
        }
        c.restore();
      }
      if (has('turbo')) {
        c.save();
        c.rotate(t * 4.2);
        c.strokeStyle = rgba(C.lime, 0.9);
        c.lineWidth = 3;
        c.lineCap = 'round';
        for (let k = 0; k < 3; k += 1) {
          c.beginPath();
          c.arc(0, 0, r * 1.12, (k * Math.PI * 2) / 3, (k * Math.PI * 2) / 3 + 0.82);
          c.stroke();
        }
        c.restore();
      }
      if (has('double')) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 4; k += 1) {
          const a = t * 1.8 + (k * Math.PI) / 2;
          const d = r * 1.18;
          c.fillStyle = rgba(C.gold, 0.72 + 0.28 * Math.sin(t * 5 + k));
          c.beginPath();
          c.arc(Math.cos(a) * d, Math.sin(a) * d, r * 0.085, 0, Math.PI * 2);
          c.fill();
        }
        c.restore();
      }
      // 超载：金色电弧环绕球拍
      if ((vis.od[slot] || 0) > 0) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        c.strokeStyle = rgba(C.gold, 0.85);
        c.lineWidth = Math.max(2.2, r * 0.05);
        c.lineCap = 'round';
        c.lineJoin = 'round';
        for (let k = 0; k < 3; k += 1) {
          const base = t * 5.2 + (k * Math.PI * 2) / 3;
          c.beginPath();
          for (let j = 0; j < 5; j += 1) {
            const a = base + j * 0.26;
            const rad = r * 1.22 + (j % 2 ? r * 0.16 : -r * 0.04);
            const px = Math.cos(a) * rad;
            const py = Math.sin(a) * rad;
            if (j === 0) c.moveTo(px, py);
            else c.lineTo(px, py);
          }
          c.stroke();
        }
        c.strokeStyle = rgba('#fff4e6', 0.55);
        c.lineWidth = 2;
        c.setLineDash([r * 0.3, r * 0.22]);
        c.lineDashOffset = -t * 90;
        c.beginPath();
        c.arc(0, 0, r * 1.36, 0, Math.PI * 2);
        c.stroke();
        c.restore();
      }
      // 冻结：冰壳 + 霜花
      if (has('freeze')) {
        c.save();
        c.fillStyle = 'rgba(150,240,255,0.24)';
        c.beginPath();
        c.arc(0, 0, r * 0.96, 0, Math.PI * 2);
        c.fill();
        c.strokeStyle = 'rgba(225,252,255,0.92)';
        c.lineWidth = Math.max(2.5, r * 0.06);
        c.beginPath();
        c.arc(0, 0, r * 0.94, 0, Math.PI * 2);
        c.stroke();
        c.rotate(Math.sin(t * 1.6) * 0.12);
        drawPowerIcon(c, 'freeze', 0, 0, r * 0.36, 'rgba(235,253,255,0.95)');
        c.restore();
      }
      c.restore();
    }

    function drawPuck(c, t) {
      const vpk = vis.puck;
      if (!vpk.has) return;
      const x = vpk.x;
      const y = vpk.y;
      const golden = vpk.golden || Boolean(vis.goal && vis.goal.double && vis.time - vis.goal.at < 0.6);
      const glow = golden ? '#ffb52e' : '#38f3ff';
      const deep = golden ? '#ff7a1a' : '#1a7dff';
      const core = golden ? '#ffe27a' : '#eaffff';
      const r = 22;
      if (!vpk.active) {
        // 开球前待发：中圈微光 + 旋转虚线环
        c.save();
        c.globalAlpha = 0.62 + 0.22 * Math.sin(t * 5);
        c.globalCompositeOperation = 'lighter';
        const rg = c.createRadialGradient(x, y, 2, x, y, 54);
        rg.addColorStop(0, rgba(glow, 0.55));
        rg.addColorStop(1, rgba(glow, 0));
        c.fillStyle = rg;
        c.beginPath();
        c.arc(x, y, 54, 0, Math.PI * 2);
        c.fill();
        c.restore();
        c.save();
        c.translate(x, y);
        c.rotate(t * 1.2);
        c.strokeStyle = rgba('#fff4e6', 0.55);
        c.lineWidth = 2.5;
        c.setLineDash([10, 12]);
        c.beginPath();
        c.arc(0, 0, 42, 0, Math.PI * 2);
        c.stroke();
        c.restore();
        c.save();
        c.globalAlpha = 0.8;
        const g2 = c.createRadialGradient(x - 5, y - 6, 2, x, y, r * 0.82);
        g2.addColorStop(0, '#ffffff');
        g2.addColorStop(0.45, core);
        g2.addColorStop(1, deep);
        c.fillStyle = g2;
        c.beginPath();
        c.arc(x, y, r * 0.8, 0, Math.PI * 2);
        c.fill();
        c.restore();
        return;
      }
      const msp = Math.hypot(vpk.mvx, vpk.mvy);
      const speedN = clamp(msp / 2200, 0, 1);
      // 影子
      c.save();
      c.fillStyle = 'rgba(2,4,12,0.5)';
      c.beginPath();
      c.ellipse(x + 5, y + 8, r * 1.02, r * 0.9, 0, 0, Math.PI * 2);
      c.fill();
      c.restore();
      // 速度尾焰
      if (msp > 200) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        const len = clamp(msp * 0.035, 10, 88);
        const nx = vpk.mvx / msp;
        const ny = vpk.mvy / msp;
        const g = c.createLinearGradient(x, y, x - nx * len, y - ny * len);
        g.addColorStop(0, rgba(glow, 0.5));
        g.addColorStop(1, rgba(glow, 0));
        c.strokeStyle = g;
        c.lineWidth = 16 + speedN * 14;
        c.lineCap = 'round';
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(x - nx * len, y - ny * len);
        c.stroke();
        c.restore();
      }
      // 光晕
      c.save();
      c.globalCompositeOperation = 'lighter';
      const glowR = 58 + speedN * 30;
      const g = c.createRadialGradient(x, y, r * 0.4, x, y, glowR);
      g.addColorStop(0, rgba(glow, 0.62));
      g.addColorStop(0.45, rgba(glow, 0.22));
      g.addColorStop(1, rgba(glow, 0));
      c.fillStyle = g;
      c.beginPath();
      c.arc(x, y, glowR, 0, Math.PI * 2);
      c.fill();
      c.restore();
      // 光球本体
      c.save();
      const body = c.createRadialGradient(x - 7, y - 8, 2, x, y, r);
      body.addColorStop(0, '#ffffff');
      body.addColorStop(0.32, core);
      body.addColorStop(0.66, glow);
      body.addColorStop(1, deep);
      c.fillStyle = body;
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = rgba('#fff8ee', 0.92);
      c.lineWidth = 2.4;
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.stroke();
      // 旋度弧线
      c.translate(x, y);
      c.rotate(t * 2.4 + vpk.spin * 1.1);
      c.strokeStyle = rgba(deep, 0.75);
      c.lineWidth = 3.2;
      c.lineCap = 'round';
      for (let k = 0; k < 3; k += 1) {
        c.beginPath();
        c.arc(0, 0, r * 0.58, (k * Math.PI * 2) / 3, (k * Math.PI * 2) / 3 + 0.78);
        c.stroke();
      }
      c.restore();
      // 环绕星点
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (let k = 0; k < 3; k += 1) {
        const a = t * (golden ? 5.4 : 3.8) + (k * Math.PI * 2) / 3;
        const d = r * 1.42 + Math.sin(t * 7 + k) * 2.4;
        c.fillStyle = rgba(golden ? C.gold : '#9ff6ff', 0.6 + 0.35 * Math.sin(t * 9 + k * 2));
        c.beginPath();
        c.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, 2.2 + (k % 2) * 0.9, 0, Math.PI * 2);
        c.fill();
      }
      c.restore();
    }

    function drawParticles(c) {
      const arr = vis.particles;
      if (!arr.length) return;
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.lineCap = 'round';
      for (let i = 0; i < arr.length; i += 1) {
        const p = arr[i];
        const frac = clamp(p.life / p.maxLife, 0, 1);
        if (p.kind === 'square') {
          c.save();
          c.globalAlpha = Math.min(1, frac * 1.6);
          c.translate(p.x, p.y);
          c.rotate(p.x * 0.02 + vis.time * 4);
          c.fillStyle = p.color;
          c.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.62);
          c.restore();
        } else if (p.kind === 'spark') {
          c.strokeStyle = rgba(p.color, Math.min(1, frac * frac * 1.2));
          c.lineWidth = Math.max(0.8, p.size * (0.35 + 0.65 * frac));
          c.beginPath();
          c.moveTo(p.x, p.y);
          c.lineTo(p.x - p.vx * 0.024, p.y - p.vy * 0.024);
          c.stroke();
        } else {
          c.fillStyle = rgba(p.color, frac * frac);
          c.beginPath();
          c.arc(p.x, p.y, Math.max(0.4, p.size * (0.35 + 0.65 * frac)), 0, Math.PI * 2);
          c.fill();
        }
      }
      c.restore();
    }

    function drawRings(c) {
      const arr = vis.rings;
      if (!arr.length) return;
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < arr.length; i += 1) {
        const r = arr[i];
        const frac = clamp(r.life / r.maxLife, 0, 1);
        c.strokeStyle = rgba(r.color, frac * frac * 0.85);
        c.lineWidth = Math.max(0.8, r.width * (0.35 + 0.65 * frac));
        c.beginPath();
        c.arc(r.x, r.y, r.r, 0, Math.PI * 2);
        c.stroke();
      }
      c.restore();
    }

    // 场地事件「急流带」：两侧半场竖向加速带（与服务器 zones 对齐；只做视觉，物理在服务器）
    function drawArenaField(c, t) {
      const ev = snap && snap.arena && snap.arena.event ? snap.arena.event : null;
      if (!ev || ev.id !== 'rush' || !Array.isArray(ev.zones)) return;
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (const z of ev.zones) {
        const x0 = num(z[0], 0);
        const x1 = num(z[1], 0);
        if (!(x1 > x0)) continue;
        const g = c.createLinearGradient(x0, 0, x1, 0);
        g.addColorStop(0, 'rgba(56,243,255,0)');
        g.addColorStop(0.5, 'rgba(255,214,110,0.13)');
        g.addColorStop(1, 'rgba(56,243,255,0)');
        c.fillStyle = g;
        c.fillRect(x0, arena.top + 4, x1 - x0, arena.bottom - arena.top - 8);
        c.strokeStyle = 'rgba(255,214,110,0.4)';
        c.lineWidth = 3;
        c.beginPath();
        c.moveTo(x0, arena.top + 14);
        c.lineTo(x0, arena.bottom - 14);
        c.moveTo(x1, arena.top + 14);
        c.lineTo(x1, arena.bottom - 14);
        c.stroke();
        // 向上游动的箭头
        const n = 8;
        for (let k = 0; k < n; k += 1) {
          const u = (((t * 0.5 + k / n) % 1) + 1) % 1;
          const yy = arena.bottom - 34 - u * (arena.bottom - arena.top - 70);
          const a = Math.sin(u * Math.PI);
          c.strokeStyle = `rgba(255,224,150,${(a * 0.6).toFixed(3)})`;
          c.lineWidth = 4;
          c.lineJoin = 'round';
          c.lineCap = 'round';
          c.beginPath();
          c.moveTo(x0 + 14, yy + 12);
          c.lineTo((x0 + x1) / 2, yy - 9);
          c.lineTo(x1 - 14, yy + 12);
          c.stroke();
        }
      }
      c.restore();
    }

    // 分裂球：带团队色描边的小光球
    function drawExtraOrbs(c, t) {
      for (let i = 0; i < vis.extras.length; i += 1) {
        const e = vis.extras[i];
        if (!e.has) continue;
        const x = e.x;
        const y = e.y;
        const color = P_COLORS[e.owner === 1 ? 1 : 0];
        c.save();
        c.globalCompositeOperation = 'lighter';
        const rg = c.createRadialGradient(x, y, 2, x, y, 46);
        rg.addColorStop(0, rgba(color, 0.6));
        rg.addColorStop(0.42, 'rgba(255,181,71,0.22)');
        rg.addColorStop(1, rgba(color, 0));
        c.fillStyle = rg;
        c.beginPath();
        c.arc(x, y, 46, 0, Math.PI * 2);
        c.fill();
        c.restore();
        const body = c.createRadialGradient(x - 4, y - 5, 1, x, y, 15);
        body.addColorStop(0, '#ffffff');
        body.addColorStop(0.38, '#ffe9b0');
        body.addColorStop(0.74, '#ffb547');
        body.addColorStop(1, color);
        c.fillStyle = body;
        c.beginPath();
        c.arc(x, y, 15, 0, Math.PI * 2);
        c.fill();
        c.strokeStyle = rgba('#fff8ee', 0.9);
        c.lineWidth = 2;
        c.beginPath();
        c.arc(x, y, 15, 0, Math.PI * 2);
        c.stroke();
        c.save();
        c.translate(x, y);
        c.rotate(t * 3.2 + i);
        c.strokeStyle = rgba(color, 0.85);
        c.lineWidth = 2.4;
        for (let k = 0; k < 2; k += 1) {
          c.beginPath();
          c.arc(0, 0, 21, Math.PI * (0.15 + k), Math.PI * (0.55 + k));
          c.stroke();
        }
        c.restore();
      }
    }

    function drawWorld(c) {
      const t = vis.time;
      const effs = getEffects();
      drawArenaField(c, t);
      drawGoalEnergy(c, t);
      drawShields(c, t, effs);
      drawTrail(c, vis.puckTrail, vis.puck.golden ? '#ffd24a' : '#8ff4ff', 22, 0.34);
      for (let i = 0; i < 2; i += 1) drawPadTrail(c, i);
      const items = snap && Array.isArray(snap.powerups) ? snap.powerups : [];
      for (const item of items) {
        if (item && Number.isFinite(item.x) && Number.isFinite(item.y)) drawPowerup(c, item, t);
      }
      for (let i = 0; i < 2; i += 1) drawPaddle(c, vis.pads[i], i, t, effs[i]);
      if (vis.puck.has && (vis.puck.active || vis.phase === 'kickoff')) drawPuck(c, t);
      drawExtraOrbs(c, t);
      drawParticles(c);
      drawRings(c);
    }

    /* ---------------- 屏幕空间：HUD / 大字 / 倒计时 / 彩带 ---------------- */
    function hudScale() {
      return clamp(Math.min(view.cw / 1280, view.ch / 760), 0.58, 1.08);
    }

    function drawAmbient(c) {
      if (reduceMotion) return;
      c.save();
      c.globalCompositeOperation = 'lighter';
      const cw = view.cw;
      const ch = view.ch;
      for (let i = 0; i < 12; i += 1) {
        const bx = hash01(i * 3.1 + 1.7) * cw;
        const by = hash01(i * 7.3 + 4.1) * ch;
        const x = bx + Math.sin(vis.time * (0.1 + (i % 5) * 0.025) + i * 1.7) * 28;
        const y = by + Math.cos(vis.time * (0.08 + (i % 3) * 0.03) + i * 2.3) * 22;
        const a = 0.07 + 0.055 * (0.5 + 0.5 * Math.sin(vis.time * 0.9 + i * 1.7));
        c.fillStyle = i % 3 === 0 ? `rgba(255,92,138,${a.toFixed(3)})` : i % 3 === 1 ? `rgba(62,230,255,${a.toFixed(3)})` : `rgba(255,244,230,${a.toFixed(3)})`;
        c.beginPath();
        c.arc(x, y, 1.4 + (i % 3) * 0.8, 0, Math.PI * 2);
        c.fill();
      }
      c.restore();
    }

    function drawHud(c, effs) {
      const cw = view.cw;
      const ch = view.ch;
      const hs = hudScale();
      const padX = clamp(cw * 0.022, 10, 34);
      const top = clamp(ch * 0.014, 7, 16);
      const nameSize = Math.max(11, 15 * hs);
      const scoreSize = clamp(50 * hs, 30, 54);
      const timerSize = clamp(38 * hs, 23, 41);
      const tagSize = Math.max(9.5, 10.5 * hs);
      const tagH = tagSize + 7;
      const t = vis.time;

      // 顶部压暗
      const scrimH = Math.min(ch * 0.42, 150 * hs + 30);
      const sg = c.createLinearGradient(0, 0, 0, scrimH);
      sg.addColorStop(0, 'rgba(6,5,14,0.93)');
      sg.addColorStop(0.55, 'rgba(6,5,14,0.58)');
      sg.addColorStop(1, 'rgba(6,5,14,0)');
      c.fillStyle = sg;
      c.fillRect(0, 0, cw, scrimH);

      const score = [
        snap && Array.isArray(snap.score) && Number.isFinite(Number(snap.score[0])) ? Number(snap.score[0]) : vis.score[0],
        snap && Array.isArray(snap.score) && Number.isFinite(Number(snap.score[1])) ? Number(snap.score[1]) : vis.score[1],
      ];
      const phase = snap && typeof snap.phase === 'string' ? snap.phase : vis.phase;
      const sudden = Boolean(snap && snap.sudden);
      const age = snapAgeMs();
      let timeMs = snap && Number.isFinite(Number(snap.timeLeft)) ? Number(snap.timeLeft) : MATCH_MS;
      if (phase === 'play') timeMs = Math.max(0, timeMs - age);
      const finalTen = phase === 'play' && timeMs <= 10000;
      const timerColor = sudden ? C.gold : finalTen ? '#ffd86e' : C.cream;

      // 两侧玩家块
      for (const slot of [0, 1]) {
        const isLeft = slot === 0;
        const color = P_COLORS[slot];
        const anchorX = isLeft ? padX : cw - padX;
        c.save();
        c.textBaseline = 'middle';
        const tagText = `${P_TAGS[slot]}${slot === mySlot ? ' · YOU' : ''}`;
        c.font = `800 ${tagSize}px ${FONT_DISPLAY}`;
        const tw = c.measureText(tagText).width;
        const pillW = tw + tagSize * 1.15;
        const pillH = tagH;
        const pillX = isLeft ? anchorX : anchorX - pillW;
        const pillY = top;
        c.save();
        c.shadowColor = rgba(color, 0.85);
        c.shadowBlur = 10;
        c.fillStyle = color;
        rr(c, pillX, pillY, pillW, pillH, pillH / 2);
        c.fill();
        c.restore();
        c.fillStyle = '#150b2b';
        c.textAlign = 'center';
        c.fillText(tagText, pillX + pillW / 2, pillY + pillH / 2 + 0.6);
        // 名字
        c.font = `700 ${nameSize}px ${FONT_UI}`;
        c.fillStyle = 'rgba(255,244,230,0.94)';
        c.textAlign = isLeft ? 'left' : 'right';
        const nameMax = Math.max(34, cw * (view.portrait ? 0.19 : 0.15));
        const nm = truncateText(c, players[slot].name || (slot === 0 ? '玩家一' : '玩家二'), nameMax);
        const nameX = isLeft ? pillX + pillW + 7 : pillX - 7;
        c.fillText(nm, nameX, pillY + pillH / 2 + 0.6);

        // 比分
        const pop = vis.scorePop[slot];
        const scoreY = pillY + pillH + 4 + scoreSize * 0.86;
        c.save();
        c.translate(anchorX, scoreY);
        c.scale(1 + pop * 0.22, 1 + pop * 0.22);
        c.font = `900 ${scoreSize}px ${FONT_DISPLAY}`;
        c.textAlign = isLeft ? 'left' : 'right';
        c.textBaseline = 'alphabetic';
        c.lineJoin = 'round';
        c.strokeStyle = 'rgba(7,6,15,0.94)';
        c.lineWidth = Math.max(4, scoreSize * 0.14);
        c.strokeText(String(score[slot]), 0, 0);
        const grad = c.createLinearGradient(0, -scoreSize * 0.85, 0, scoreSize * 0.14);
        grad.addColorStop(0, '#fff8ee');
        grad.addColorStop(0.52, color);
        grad.addColorStop(1, color);
        c.fillStyle = grad;
        c.fillText(String(score[slot]), 2, 0);
        c.restore();
        c.restore();
      }

      // 超载能量条（双方比分下方）
      const energyY = top + tagH + 6 + scoreSize * 0.88;
      const barW = clamp(78 * hs, 52, 98);
      const barH = Math.max(4.5, 5.5 * hs);
      for (const slot of [0, 1]) {
        const isLeft = slot === 0;
        const color = P_COLORS[slot];
        const bx = isLeft ? padX : cw - padX - barW;
        const by = energyY;
        const eNow = clamp(num(snap && snap.energy ? snap.energy[slot] : 0, 0), 0, OVERDRIVE_FULL);
        const odNow = Math.max(0, num(snap && snap.od ? snap.od[slot] : 0, 0));
        const active = odNow > 0;
        const ready = !active && eNow >= OVERDRIVE_FULL - 0.5;
        c.save();
        rr(c, bx, by, barW, barH, barH / 2);
        c.fillStyle = 'rgba(7,6,15,0.82)';
        c.fill();
        c.lineWidth = 1;
        c.strokeStyle = active || ready ? rgba(C.gold, 0.9) : 'rgba(255,244,230,0.24)';
        c.stroke();
        const frac = active ? clamp(odNow / OVERDRIVE_MS_UI, 0, 1) : clamp(eNow / OVERDRIVE_FULL, 0, 1);
        if (frac > 0.01) {
          const fillW = Math.max(barH - 2, (barW - 3) * frac);
          const g2 = c.createLinearGradient(bx, 0, bx + barW, 0);
          if (active) {
            g2.addColorStop(0, '#fff4e6');
            g2.addColorStop(1, C.gold);
          } else {
            g2.addColorStop(0, color);
            g2.addColorStop(0.7, '#ffd24a');
            g2.addColorStop(1, C.gold);
          }
          rr(c, bx + 1.5, by + 1.5, Math.min(barW - 3, fillW), barH - 3, (barH - 3) / 2);
          c.fillStyle = g2;
          if (ready || active) {
            c.shadowColor = C.gold;
            c.shadowBlur = 8 + 5 * Math.sin(t * 8);
          }
          c.fill();
        }
        c.restore();
        // 小标签：能量百分比 / READY / OVERDRIVE 剩余秒数
        c.save();
        c.font = `800 ${Math.max(8, 8.8 * hs)}px ${FONT_DISPLAY}`;
        c.textBaseline = 'middle';
        c.textAlign = isLeft ? 'left' : 'right';
        const labelX = isLeft ? bx + barW + 6 : bx - 6;
        let txt;
        let tcol;
        if (active) {
          txt = `OVERDRIVE ${(odNow / 1000).toFixed(1)}s`;
          tcol = C.gold;
        } else if (ready) {
          txt = slot === mySlot ? '⚡ READY · SPACE' : '⚡ READY';
          tcol = C.gold;
        } else {
          txt = `⚡ ${Math.round(eNow)}`;
          tcol = 'rgba(255,244,230,0.55)';
        }
        if ('letterSpacing' in c) c.letterSpacing = '0.8px';
        const room = isLeft ? cw / 2 - (bx + barW + 12) : bx - 12 - cw / 2;
        if (c.measureText(txt).width <= room + 6) c.fillText(txt, labelX, by + barH / 2 + 0.5);
        else if (ready || active) c.fillText('⚡', labelX, by + barH / 2 + 0.5);
        if ('letterSpacing' in c) c.letterSpacing = '0px';
        c.restore();
      }

      // 中央计时
      c.save();
      c.textBaseline = 'middle';
      let timerText = fmtTime(timeMs);
      if (sudden || phase === 'sudden') timerText = '0:00';
      const tScale = 1 + vis.finalPulse * 0.1 + (sudden ? 0.03 * Math.sin(t * 6) : 0);
      c.font = `800 ${Math.round(timerSize * tScale)}px ${FONT_DISPLAY}`;
      const tW = c.measureText(timerText).width;
      const pillPadX = Math.max(11, timerSize * 0.42);
      const tpW = tW + pillPadX * 2;
      const tpH = timerSize + 13;
      const tcx = cw / 2;
      const tcy = top + tagH * 0.5 + 8 + tpH / 2;
      c.save();
      rr(c, tcx - tpW / 2, tcy - tpH / 2, tpW, tpH, 10);
      c.fillStyle = 'rgba(7,6,15,0.8)';
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = sudden ? rgba(C.gold, 0.88) : finalTen ? rgba('#ffd86e', 0.82) : 'rgba(255,244,230,0.26)';
      c.stroke();
      if (sudden || finalTen) {
        c.save();
        c.shadowColor = timerColor;
        c.shadowBlur = 14 + 10 * vis.finalPulse;
        c.strokeStyle = rgba(timerColor, 0.85);
        rr(c, tcx - tpW / 2, tcy - tpH / 2, tpW, tpH, 10);
        c.stroke();
        c.restore();
      }
      c.restore();
      c.fillStyle = timerColor;
      c.textAlign = 'center';
      c.fillText(timerText, tcx, tcy + 1);

      let label = 'FIRST TO 7';
      let labelColor = 'rgba(255,244,230,0.58)';
      if (sudden || phase === 'sudden') {
        label = 'SUDDEN DEATH';
        labelColor = rgba(C.gold, 0.72 + 0.28 * Math.abs(Math.sin(t * 5)));
      } else if (finalTen) {
        label = 'FINAL 10';
        labelColor = rgba('#ffd86e', 0.72 + 0.28 * Math.abs(Math.sin(t * 7)));
      } else if (phase === 'over') {
        label = 'FINAL';
      } else if (phase === 'goal') {
        label = 'GOAL!';
        labelColor = rgba(C.cream, 0.8);
      }
      c.font = `800 ${Math.max(8.5, 9.6 * hs)}px ${FONT_DISPLAY}`;
      c.textAlign = 'center';
      if ('letterSpacing' in c) c.letterSpacing = '1.6px';
      c.fillStyle = labelColor;
      c.fillText(label, tcx, tcy + tpH / 2 + Math.max(7, 9 * hs));
      if ('letterSpacing' in c) c.letterSpacing = '0px';
      c.restore();

      // 本场场地事件常驻小标签（经典场不显示）
      const evNow = snap && snap.arena && snap.arena.event ? snap.arena.event : null;
      if (evNow && typeof evNow.id === 'string' && evNow.id !== 'classic') {
        const fb = ARENA_EVENT_FALLBACK[evNow.id] || {};
        const cnNow = typeof evNow.cn === 'string' && evNow.cn ? evNow.cn : fb.cn || evNow.id;
        const eTxt = cw >= 430 ? `EVENT · ${cnNow}` : cnNow;
        c.save();
        c.font = `800 ${Math.max(8, 8.6 * hs)}px ${FONT_UI}`;
        const tw2 = c.measureText(eTxt).width + 14;
        const ey = tcy + tpH / 2 + Math.max(7, 9 * hs) + 11;
        rr(c, tcx - tw2 / 2, ey - 7, tw2, 14, 7);
        c.fillStyle = 'rgba(7,6,15,0.72)';
        c.fill();
        c.strokeStyle = rgba('#ffd86e', 0.55);
        c.lineWidth = 1;
        c.stroke();
        c.fillStyle = rgba('#ffd86e', 0.92);
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(eTxt, tcx, ey + 0.5);
        c.restore();
      }

      // 道具状态胶囊
      const chipsY = energyY + barH + 13;
      for (const slot of [0, 1]) {
        const list = effs[slot];
        if (!list.length) continue;
        const isLeft = slot === 0;
        const chipH = Math.max(15, 16.5 * hs);
        const chipFont = Math.max(9, 10 * hs);
        const iconS = chipFont * 0.62;
        const gap = 5;
        let cursor = isLeft ? padX : cw - padX;
        const maxChips = 3;
        for (let i = 0; i < Math.min(list.length, maxChips); i += 1) {
          const e = list[i];
          const meta = POWER_META[e.type];
          if (!meta) continue;
          const secText = `${Math.ceil(e.left / 1000)}s`;
          c.font = `800 ${chipFont}px ${FONT_DISPLAY}`;
          const sw = c.measureText(secText).width;
          const chipW = iconS * 2 + 5 + sw + 13;
          const x = isLeft ? cursor : cursor - chipW;
          c.save();
          rr(c, x, chipsY, chipW, chipH, chipH / 2);
          c.fillStyle = 'rgba(7,6,15,0.84)';
          c.fill();
          c.lineWidth = 1.2;
          c.strokeStyle = rgba(meta.color, 0.75);
          c.stroke();
          const frac = clamp(e.left / (e.dur || 7000), 0, 1);
          c.fillStyle = rgba(meta.color, 0.92);
          c.fillRect(x + 5, chipsY + chipH - 2.6, (chipW - 10) * frac, 1.5);
          drawPowerIcon(c, e.type, x + 6 + iconS, chipsY + chipH / 2 - 0.5, iconS, meta.color);
          c.fillStyle = 'rgba(255,244,230,0.96)';
          c.font = `800 ${chipFont}px ${FONT_DISPLAY}`;
          c.textAlign = 'left';
          c.textBaseline = 'middle';
          c.fillText(secText, x + 6 + iconS * 2 + 4, chipsY + chipH / 2);
          c.restore();
          cursor = isLeft ? x + chipW + gap : x - gap;
        }
      }
    }

    function drawYouMarker(c) {
      if (!snap || vis.over) return;
      if (vis.phase === 'goal' || vis.phase === 'over') return;
      const vp = vis.pads[mySlot];
      if (!vp.has) return;
      const s = w2s(vp.x, vp.y);
      const hs = hudScale();
      const y = s.y - vp.r * view.scale - Math.max(13, 14 * hs);
      const color = P_COLORS[mySlot];
      c.save();
      c.globalAlpha = 0.68 + 0.28 * Math.sin(vis.time * 3.2);
      c.strokeStyle = color;
      c.fillStyle = color;
      c.lineWidth = 2.4;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(s.x - 7, y - 5);
      c.lineTo(s.x, y + 3);
      c.lineTo(s.x + 7, y - 5);
      c.stroke();
      c.font = `800 ${Math.max(9, 9.5 * hs)}px ${FONT_DISPLAY}`;
      c.textAlign = 'center';
      c.textBaseline = 'bottom';
      if ('letterSpacing' in c) c.letterSpacing = '1.2px';
      c.fillText('YOU', s.x, y - 8);
      if ('letterSpacing' in c) c.letterSpacing = '0px';
      c.restore();
    }

    function drawCountdown(c) {
      if (!snap || snap.phase !== 'kickoff') return;
      // 金球横幅演出期间不画倒计时圆环，避免叠字
      if (vis.suddenBanner && vis.time - vis.suddenBanner.at < 1.2) return;
      const age = snapAgeMs();
      const left = Math.max(0, num(snap.pauseLeft, 0) - age);
      const mode = snap.kickoffMode || 'start';
      const sudden = mode === 'sudden' || Boolean(snap.sudden);
      const kickoffMs = Math.max(200, num(snap.kickoffMs, 1200));
      const frac = clamp(left / kickoffMs, 0, 1);
      const n = clamp(Math.ceil(left / 400), 1, 3);
      const since = ((((kickoffMs - left) % 400) + 400) % 400) / 400;
      const pop = 1 + 0.42 * Math.exp(-since * 9);
      const ctr = w2s(arena.cx, arena.cy);
      const r = clamp(Math.min(view.rw, view.rh) * 0.12, 38, 92);
      const t = vis.time;
      c.save();
      // 半透明底盘
      const disc = c.createRadialGradient(ctr.x, ctr.y, r * 0.2, ctr.x, ctr.y, r * 1.2);
      disc.addColorStop(0, 'rgba(6,5,14,0.9)');
      disc.addColorStop(0.72, 'rgba(6,5,14,0.86)');
      disc.addColorStop(0.9, 'rgba(6,5,14,0.55)');
      disc.addColorStop(1, 'rgba(6,5,14,0)');
      c.fillStyle = disc;
      c.beginPath();
      c.arc(ctr.x, ctr.y, r * 1.22, 0, Math.PI * 2);
      c.fill();
      // 外圈光晕
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.strokeStyle = rgba(sudden ? C.gold : C.pink, 0.3 + 0.12 * Math.sin(t * 6));
      c.lineWidth = 12;
      c.beginPath();
      c.arc(ctr.x, ctr.y, r, 0, Math.PI * 2);
      c.stroke();
      c.restore();
      // 底环
      c.strokeStyle = 'rgba(255,244,230,0.18)';
      c.lineWidth = 5;
      c.beginPath();
      c.arc(ctr.x, ctr.y, r, 0, Math.PI * 2);
      c.stroke();
      // 剩余进度弧
      const grad = c.createLinearGradient(ctr.x - r, ctr.y - r, ctr.x + r, ctr.y + r);
      if (sudden) {
        grad.addColorStop(0, '#fff0b8');
        grad.addColorStop(1, C.gold);
      } else {
        grad.addColorStop(0, '#fff4e6');
        grad.addColorStop(0.5, C.pink);
        grad.addColorStop(1, C.cyan);
      }
      c.strokeStyle = grad;
      c.lineWidth = 6;
      c.lineCap = 'round';
      c.beginPath();
      c.arc(ctr.x, ctr.y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
      c.stroke();
      // 数字
      const nSize = r * 1.35 * pop;
      drawMarquee(c, String(n), ctr.x, ctr.y + r * 0.05, nSize, {
        color: sudden ? C.gold : C.cream,
        glow: sudden ? C.gold : null,
        italic: 0.08,
        rotate: 0,
        pop: 1,
        alpha: 0.98,
      });
      // 上下小字
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = `800 ${Math.max(10, r * 0.235)}px ${FONT_DISPLAY}`;
      if ('letterSpacing' in c) c.letterSpacing = '2px';
      c.fillStyle = sudden ? C.gold : 'rgba(255,244,230,0.86)';
      c.fillText(sudden ? 'SUDDEN DEATH' : 'FACE OFF', ctr.x, ctr.y - r * 1.47);
      if ('letterSpacing' in c) c.letterSpacing = '0px';
      c.font = `700 ${Math.max(9.5, r * 0.2)}px ${FONT_UI}`;
      c.fillStyle = 'rgba(255,244,230,0.64)';
      c.fillText(sudden ? '下一球定胜负' : '准备开球 · 守住你的半场', ctr.x, ctr.y + r * 1.46);
      c.restore();
    }

    function drawIdle(c) {
      if (snap) return;
      const ctr = w2s(arena.cx, arena.cy);
      const t = vis.time;
      const r = clamp(Math.min(view.rw, view.rh) * 0.11, 38, 84);
      c.save();
      c.globalAlpha = 0.72 + 0.18 * Math.sin(t * 4);
      c.strokeStyle = rgba(C.cyan, 0.7);
      c.lineWidth = 4;
      c.setLineDash([12, 14]);
      c.lineDashOffset = -t * 40;
      c.beginPath();
      c.arc(ctr.x, ctr.y, r, 0, Math.PI * 2);
      c.stroke();
      c.restore();
      drawMarquee(c, 'NEON RINK', ctr.x, ctr.y - r - 34, clamp(view.cw * 0.06, 28, 68), {
        color: C.cyan,
        glow: C.cyan,
        alpha: 0.92,
        pop: 1,
      });
      c.save();
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = `700 ${Math.max(11, 14 * hudScale())}px ${FONT_UI}`;
      c.fillStyle = 'rgba(255,244,230,0.74)';
      c.fillText('正在给冰面抛光…', ctr.x, ctr.y + r + 30);
      c.restore();
    }

    function drawGoalBanner(c) {
      const g = vis.goal;
      if (!g) return;
      const age = vis.time - g.at;
      const DUR = 1.55;
      if (age > DUR) {
        vis.goal = null;
        return;
      }
      const tIn = clamp(age / 0.1, 0, 1);
      const tOut = clamp((DUR - age) / 0.28, 0, 1);
      const alpha = Math.min(tIn, tOut);
      const pop = 1 + 0.45 * Math.exp(-age * 9) * Math.cos(age * 18);
      const cx = view.ox + view.rw / 2;
      const cy = view.oy + view.rh * 0.41;
      const size = clamp(view.cw * 0.14, 54, 156);
      c.save();
      c.globalCompositeOperation = 'lighter';
      const rg = c.createRadialGradient(cx, cy, 8, cx, cy, size * 2.7);
      rg.addColorStop(0, rgba(g.color, 0.3 * alpha));
      rg.addColorStop(0.5, rgba(g.color, 0.1 * alpha));
      rg.addColorStop(1, rgba(g.color, 0));
      c.fillStyle = rg;
      c.fillRect(cx - size * 2.8, cy - size * 2.3, size * 5.6, size * 4.6);
      c.restore();
      // 两侧速度线
      c.save();
      c.globalAlpha = alpha * 0.8;
      c.strokeStyle = g.color;
      c.lineCap = 'round';
      for (let k = 0; k < 6; k += 1) {
        const yy = cy - size * 0.42 + k * size * 0.17;
        const len = size * (0.55 + (k % 2) * 0.4) * clamp(age * 5, 0, 1);
        const off = size * (0.95 + 0.09 * k);
        c.lineWidth = k % 2 ? 2.5 : 4.5;
        c.beginPath();
        c.moveTo(cx + off, yy);
        c.lineTo(cx + off + len, yy);
        c.stroke();
        c.beginPath();
        c.moveTo(cx - off, yy);
        c.lineTo(cx - off - len, yy);
        c.stroke();
      }
      c.restore();
      drawMarquee(c, 'GOAL!', cx, cy, size, {
        color: g.color,
        glow: g.color,
        alpha,
        pop,
        rotate: -0.055,
        italic: 0.2,
      });
      const subSize = clamp(view.cw * 0.026, 14, 30);
      const sub = `${P_TAGS[g.by]} ${players[g.by].name} 得分${g.double ? ' · 金球双倍' : g.sudden ? ' · 金球制胜' : ''}${g.extra ? ' · 分裂球' : ''}`;
      c.save();
      c.globalAlpha = alpha * 0.96;
      c.font = `800 ${subSize}px ${FONT_UI}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.strokeStyle = 'rgba(7,6,15,0.9)';
      c.lineWidth = Math.max(3, subSize * 0.3);
      c.strokeText(sub, cx, cy + size * 0.7);
      c.fillStyle = '#fff4e6';
      c.fillText(sub, cx, cy + size * 0.7);
      c.restore();
      // GOLDEN / SUDDEN 徽章
      const badge = g.double ? 'GOLDEN ×2' : g.sudden ? 'SUDDEN DEATH' : g.extra ? 'SPLIT SHOT' : '';
      if (badge) {
        const bs = clamp(view.cw * 0.021, 11, 20);
        c.save();
        c.globalAlpha = alpha;
        c.font = `800 ${bs}px ${FONT_DISPLAY}`;
        if ('letterSpacing' in c) c.letterSpacing = '2px';
        const bw = c.measureText(badge).width + 26;
        const by = cy - size * 0.74;
        rr(c, cx - bw / 2, by - bs * 0.9, bw, bs * 1.8, bs * 0.9);
        c.fillStyle = C.gold;
        c.fill();
        c.fillStyle = '#150b2b';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(badge, cx + 1, by + 0.5);
        if ('letterSpacing' in c) c.letterSpacing = '0px';
        c.restore();
      }
    }

    function drawSuddenBanner(c) {
      const b = vis.suddenBanner;
      if (!b) return;
      const age = vis.time - b.at;
      if (age > b.dur) {
        vis.suddenBanner = null;
        return;
      }
      const tIn = clamp(age / 0.1, 0, 1);
      const tOut = clamp((b.dur - age) / 0.3, 0, 1);
      const alpha = Math.min(tIn, tOut);
      const cx = view.ox + view.rw / 2;
      const cy = view.oy + view.rh * 0.43;
      const bandH = clamp(view.ch * 0.19, 74, 160);
      c.save();
      c.globalAlpha = alpha;
      const bg = c.createLinearGradient(0, cy - bandH / 2, 0, cy + bandH / 2);
      bg.addColorStop(0, 'rgba(7,6,15,0)');
      bg.addColorStop(0.14, 'rgba(7,6,15,0.86)');
      bg.addColorStop(0.86, 'rgba(7,6,15,0.86)');
      bg.addColorStop(1, 'rgba(7,6,15,0)');
      c.fillStyle = bg;
      c.fillRect(0, cy - bandH / 2, view.cw, bandH);
      // 警示条
      c.save();
      c.fillStyle = C.gold;
      c.globalAlpha = alpha * 0.88;
      for (const yy of [cy - bandH / 2 + 9, cy + bandH / 2 - 14]) {
        for (let x = -34 + ((age * 110) % 30); x < view.cw + 34; x += 30) {
          c.beginPath();
          c.moveTo(x, yy);
          c.lineTo(x + 12, yy);
          c.lineTo(x + 24, yy + 5);
          c.lineTo(x + 12, yy + 5);
          c.closePath();
          c.fill();
        }
      }
      c.restore();
      const size = clamp(view.cw * 0.088, 32, 94);
      const pop = 1 + 0.35 * Math.exp(-age * 8) * Math.cos(age * 15);
      drawMarquee(c, 'SUDDEN DEATH', cx, cy - size * 0.12, size, {
        color: C.gold,
        glow: C.gold,
        alpha,
        pop,
        rotate: -0.02,
        italic: 0.16,
      });
      c.globalAlpha = alpha;
      c.font = `800 ${clamp(view.cw * 0.024, 13, 24)}px ${FONT_UI}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.strokeStyle = 'rgba(7,6,15,0.85)';
      c.lineWidth = 4;
      const sub = '金球制胜 · 下一球定胜负';
      c.strokeText(sub, cx, cy + size * 0.62);
      c.fillStyle = '#ffe9b0';
      c.fillText(sub, cx, cy + size * 0.62);
      c.restore();
    }

    function drawPowerBanner(c) {
      const b = vis.powerBanner;
      if (!b) return;
      const age = vis.time - b.at;
      if (age > b.dur) {
        vis.powerBanner = null;
        return;
      }
      if (vis.goal && vis.time - vis.goal.at < 1.35) return; // 进球大字优先
      const meta = POWER_META[b.type];
      if (!meta) return;
      const tIn = clamp(age / 0.08, 0, 1);
      const tOut = clamp((b.dur - age) / 0.22, 0, 1);
      const alpha = Math.min(tIn, tOut);
      const cx = view.ox + view.rw / 2;
      const cy = view.oy + view.rh * 0.3;
      const size = clamp(view.cw * 0.062, 30, 70);
      const pop = 1 + 0.3 * Math.exp(-age * 10) * Math.cos(age * 20);
      drawMarquee(c, 'POWER UP', cx, cy, size, {
        color: meta.color,
        glow: meta.color,
        alpha,
        pop,
        rotate: -0.03,
        italic: 0.18,
      });
      const subSize = clamp(view.cw * 0.024, 13, 24);
      const sub = `${P_TAGS[b.slot]} ${players[b.slot].name} · ${meta.cn} ${meta.en}`;
      c.save();
      c.globalAlpha = alpha;
      c.font = `800 ${subSize}px ${FONT_UI}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.strokeStyle = 'rgba(7,6,15,0.9)';
      c.lineWidth = Math.max(3, subSize * 0.32);
      c.strokeText(sub, cx, cy + size * 0.72);
      c.fillStyle = meta.color;
      c.fillText(sub, cx, cy + size * 0.72);
      c.restore();
    }

    function drawFinalBanner(c) {
      const b = vis.finalBanner;
      if (!b) return;
      const age = vis.time - b.at;
      if (age > b.dur) {
        vis.finalBanner = null;
        return;
      }
      if (vis.goal && vis.time - vis.goal.at < 1.35) return;
      const alpha = Math.min(clamp(age / 0.08, 0, 1), clamp((b.dur - age) / 0.25, 0, 1));
      const cx = view.ox + view.rw / 2;
      const cy = view.oy + view.rh * 0.29;
      const size = clamp(view.cw * 0.07, 32, 80);
      drawMarquee(c, 'FINAL 10', cx, cy, size, {
        color: '#ffd86e',
        glow: '#ffd86e',
        alpha,
        pop: 1 + 0.25 * Math.exp(-age * 10),
        rotate: -0.03,
        italic: 0.18,
      });
      const subSize = clamp(view.cw * 0.024, 13, 24);
      c.save();
      c.globalAlpha = alpha;
      c.font = `800 ${subSize}px ${FONT_UI}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.strokeStyle = 'rgba(7,6,15,0.88)';
      c.lineWidth = Math.max(3, subSize * 0.32);
      const sub = '最后十秒 · 守住比分！';
      c.strokeText(sub, cx, cy + size * 0.72);
      c.fillStyle = '#fff4e6';
      c.fillText(sub, cx, cy + size * 0.72);
      c.restore();
    }

    function drawFloaters(c) {
      if (!vis.floaters.length) return;
      const base = clamp(view.cw * 0.017, 13, 26);
      for (const f of vis.floaters) {
        const frac = clamp(f.life / f.maxLife, 0, 1);
        const alpha = Math.min(1, frac * 2.4);
        const p = w2s(f.x, f.y);
        const y = p.y - (1 - frac) * f.rise;
        const size = base * (f.mul || 1);
        c.save();
        c.globalAlpha = alpha;
        c.font = `800 ${size}px ${FONT_UI}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.lineJoin = 'round';
        c.strokeStyle = 'rgba(7,6,15,0.9)';
        c.lineWidth = Math.max(3, size * 0.34);
        c.strokeText(f.text, p.x, y);
        c.fillStyle = f.color;
        c.fillText(f.text, p.x, y);
        c.restore();
      }
    }

    function drawOverBanner(c) {
      const o = vis.over;
      if (!o) return;
      const t = vis.time - vis.overAt - vis.overDelay;
      if (t < 0) return;
      const win = o.winner !== null && o.winner === mySlot;
      const draw = o.winner === null;
      const color = draw ? C.cream : win ? P_COLORS[mySlot] : P_COLORS[1 - mySlot];
      const cx = view.ox + view.rw / 2;
      const cy = view.oy + view.rh * 0.41;
      const alpha = clamp(t / 0.14, 0, 1);
      const pop = 1 + 0.32 * Math.exp(-t * 7) * Math.cos(t * 13);
      const size = clamp(view.cw * 0.112, 46, 126);
      // 背景光
      c.save();
      c.globalCompositeOperation = 'lighter';
      const rg = c.createRadialGradient(cx, cy, 10, cx, cy, size * 2.9);
      rg.addColorStop(0, rgba(color, 0.26 * alpha));
      rg.addColorStop(0.55, rgba(color, 0.1 * alpha));
      rg.addColorStop(1, rgba(color, 0));
      c.fillStyle = rg;
      c.fillRect(cx - size * 3, cy - size * 2.4, size * 6, size * 4.8);
      c.restore();
      // 压暗中间带，保证字可读
      c.save();
      c.globalAlpha = alpha * 0.72;
      const bg = c.createLinearGradient(0, cy - size * 1.3, 0, cy + size * 1.7);
      bg.addColorStop(0, 'rgba(7,6,15,0)');
      bg.addColorStop(0.35, 'rgba(7,6,15,0.62)');
      bg.addColorStop(0.72, 'rgba(7,6,15,0.62)');
      bg.addColorStop(1, 'rgba(7,6,15,0)');
      c.fillStyle = bg;
      c.fillRect(0, cy - size * 1.3, view.cw, size * 3.0);
      c.restore();
      const title = draw ? 'DRAW' : win ? 'YOU WIN' : 'YOU LOSE';
      drawMarquee(c, title, cx, cy, size, {
        color: draw ? C.gold : color,
        glow: draw ? C.gold : color,
        alpha,
        pop,
        rotate: -0.04,
        italic: 0.19,
      });
      const subSize = clamp(view.cw * 0.031, 15, 33);
      let sub = o.summary;
      if (!sub) {
        const rt = o.reason === 'sudden-death' ? '金球制胜' : o.reason === 'time' ? '90 秒结束' : o.reason === 'score' ? `先到 ${FIRST_TO} 球` : '';
        sub = `${o.score[0]} : ${o.score[1]}${rt ? ` · ${rt}` : ''}`;
      }
      c.save();
      c.globalAlpha = alpha;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.font = `800 ${subSize}px ${FONT_UI}`;
      c.strokeStyle = 'rgba(7,6,15,0.92)';
      c.lineWidth = Math.max(4, subSize * 0.36);
      c.strokeText(sub, cx, cy + size * 0.72);
      c.fillStyle = '#fff4e6';
      c.fillText(sub, cx, cy + size * 0.72);
      if (!draw && o.winner !== null) {
        c.font = `700 ${Math.max(12, subSize * 0.62)}px ${FONT_UI}`;
        c.fillStyle = 'rgba(255,244,230,0.74)';
        c.lineWidth = Math.max(3, subSize * 0.22);
        const sub2 = `${P_TAGS[o.winner]} ${players[o.winner].name} 拿下这一局`;
        c.strokeText(sub2, cx, cy + size * 0.72 + subSize * 1.4);
        c.fillText(sub2, cx, cy + size * 0.72 + subSize * 1.4);
      }
      c.restore();
    }

    function drawConfetti(c) {
      if (!vis.confetti.length) return;
      for (const p of vis.confetti) {
        const frac = clamp(p.life / p.maxLife, 0, 1);
        c.save();
        c.globalAlpha = Math.min(1, frac * 3);
        c.translate(p.x, p.y);
        c.rotate(p.rot);
        c.fillStyle = p.color;
        c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        c.restore();
      }
    }

    // 开局场地事件播报（本场事件 · 急流带 / 大球门 / 紧缩门 / 道具雨）
    function drawArenaIntro(c) {
      const b = vis.arenaIntro;
      if (!b) return;
      const age = vis.time - b.at;
      if (age > b.dur) {
        vis.arenaIntro = null;
        return;
      }
      const alpha = Math.min(clamp(age / 0.16, 0, 1), clamp((b.dur - age) / 0.4, 0, 1));
      const pop = 1 + 0.28 * Math.exp(-age * 8) * Math.cos(age * 15);
      const cx = view.ox + view.rw / 2;
      const cy = view.oy + view.rh * 0.22;
      const size = clamp(view.cw * 0.078, 30, 78);
      const bandH = size * 2.3;
      c.save();
      c.globalAlpha = alpha * 0.86;
      const g = c.createLinearGradient(0, cy - bandH / 2, 0, cy + bandH / 2);
      g.addColorStop(0, 'rgba(7,6,15,0)');
      g.addColorStop(0.2, 'rgba(7,6,15,0.84)');
      g.addColorStop(0.8, 'rgba(7,6,15,0.84)');
      g.addColorStop(1, 'rgba(7,6,15,0)');
      c.fillStyle = g;
      c.fillRect(0, cy - bandH / 2, view.cw, bandH);
      c.restore();
      c.save();
      c.globalAlpha = alpha;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = `800 ${Math.max(9.5, 11 * hudScale())}px ${FONT_DISPLAY}`;
      if ('letterSpacing' in c) c.letterSpacing = '2.4px';
      c.fillStyle = 'rgba(255,244,230,0.74)';
      c.fillText('FIELD EVENT · 本场事件', cx, cy - size * 0.84);
      if ('letterSpacing' in c) c.letterSpacing = '0px';
      c.restore();
      drawMarquee(c, b.cn || '', cx, cy, size, { color: '#ffd86e', glow: '#ffd86e', alpha, pop, rotate: -0.03, italic: 0.14, font: FONT_UI });
      const sub = `${b.en || ''}${b.desc ? ` · ${b.desc}` : ''}`;
      if (sub) {
        const subSize = clamp(view.cw * 0.021, 11.5, 22);
        c.save();
        c.globalAlpha = alpha * 0.96;
        c.font = `800 ${subSize}px ${FONT_UI}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.lineJoin = 'round';
        c.strokeStyle = 'rgba(7,6,15,0.9)';
        c.lineWidth = Math.max(3, subSize * 0.3);
        c.strokeText(sub, cx, cy + size * 0.78);
        c.fillStyle = 'rgba(255,244,230,0.92)';
        c.fillText(sub, cx, cy + size * 0.78);
        c.restore();
      }
    }

    /* ---------------- 主循环 ---------------- */
    function render(now, dt) {
      const c = c2d;
      c.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = C.ink;
      c.fillRect(0, 0, view.cw, view.ch);
      if (bgCache) {
        c.globalAlpha = 1;
        c.drawImage(bgCache, 0, 0, view.cw, view.ch);
      }
      drawAmbient(c);
      // 震屏
      let shx = 0;
      let shy = 0;
      if (vis.shake > 0.004 && !reduceMotion) {
        const amp = Math.min(24, view.cw * 0.014) * Math.pow(vis.shake, 1.15);
        const st = vis.shakeT;
        shx = (Math.sin(st * 71) * 0.7 + Math.sin(st * 127 + 1.3) * 0.3) * amp;
        shy = (Math.cos(st * 59 + 0.7) * 0.7 + Math.sin(st * 103) * 0.3) * amp;
      }
      if (rinkCache) c.drawImage(rinkCache, view.ox + shx, view.oy + shy, view.rw, view.rh);
      c.save();
      applyWorldTransform(c, shx, shy);
      drawWorld(c);
      c.restore();
      // 世界层绘制后重置为 CSS 像素
      c.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      // 闪白 / 进球色闪
      if (vis.flash.t < vis.flash.dur) {
        const f = 1 - vis.flash.t / vis.flash.dur;
        c.save();
        c.globalCompositeOperation = 'lighter';
        c.fillStyle = rgba(vis.flash.color, f * f * vis.flash.strength);
        c.fillRect(0, 0, view.cw, view.ch);
        c.restore();
      }
      const effs = getEffects();
      drawHud(c, effs);
      drawYouMarker(c);
      drawIdle(c);
      drawArenaIntro(c);
      drawCountdown(c);
      drawGoalBanner(c);
      drawSuddenBanner(c);
      drawPowerBanner(c);
      drawFinalBanner(c);
      drawFloaters(c);
      drawOverBanner(c);
      drawConfetti(c);
    }

    function frame(now) {
      if (destroyed) return;
      raf = requestAnimationFrame(frame);
      const dt = lastFrame ? Math.min(0.05, Math.max(0, (now - lastFrame) / 1000)) : 0.016;
      lastFrame = now;
      vis.time += dt;
      try {
        if (layoutDirty) {
          layoutDirty = false;
          buildCaches();
        }
        updateVisuals(dt);
        updateKeyboard(dt);
        sendInputIfNeeded(now);
        updateCountdownSound();
        updateOverdriveButton();
        render(now, dt);
      } catch (err) {
        if (!frameErrLogged) {
          frameErrLogged = true;
          console.warn('[neon-rink] 渲染异常', err);
        }
      }
    }

    // 尺寸监听
    try {
      if (typeof ResizeObserver === 'function') {
        ro = new ResizeObserver(() => {
          layoutDirty = true;
        });
        ro.observe(root);
      }
    } catch {
      ro = null;
    }
    function onResize() {
      layoutDirty = true;
    }
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);

    buildCaches();
    layoutDirty = true;
    lastFrame = 0;
    // App 在 game:start 时通常已切到 rink；这里再调一次（重复调用同曲不重启），保证直接挂载也有音乐
    try {
      if (audio.startMusic) audio.startMusic('rink');
    } catch {
      /* ignore */
    }
    raf = requestAnimationFrame(frame);

    return {
      onState,
      onEvent,
      onOver,
      destroy() {
        if (destroyed) return;
        destroyed = true;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        if (hintTimer) clearTimeout(hintTimer);
        hintTimer = 0;
        if (ro) {
          try {
            ro.disconnect();
          } catch {
            /* ignore */
          }
          ro = null;
        }
        cvs.removeEventListener('pointerdown', onPointerDown);
        cvs.removeEventListener('pointermove', onPointerMove);
        cvs.removeEventListener('pointerup', onPointerUp);
        cvs.removeEventListener('pointercancel', onPointerUp);
        cvs.removeEventListener('contextmenu', onContextMenu);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', clearKeys);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('orientationchange', onResize);
        document.removeEventListener('visibilitychange', onVisChange);
        odBtn.removeEventListener('click', onOdClick);
        bgCache = null;
        rinkCache = null;
        snap = null;
        vis.particles.length = 0;
        vis.rings.length = 0;
        vis.confetti.length = 0;
        vis.floaters.length = 0;
        vis.puckTrail.length = 0;
        vis.padTrail[0].length = 0;
        vis.padTrail[1].length = 0;
        vis.extras.length = 0;
        vis.arenaIntro = null;
        try {
          root.remove();
        } catch {
          /* ignore */
        }
      },
    };
  },
};
