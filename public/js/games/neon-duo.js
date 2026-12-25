// 霓虹双侠 NEON DUO — 客户端渲染器（Canvas 2D · 霓虹夜城横版闯关 · 桌面键盘 / 触屏）
// 契约：export default { id: 'neon-duo', async create(ctx) } -> { onState, onEvent, onOver, destroy }
// 服务器权威：位置/物理/开关星门/徽章/检查点/出口/存档全在 server/games/neon-duo.js。
// 客户端只做：输入（move / jump / 存档菜单由 save-kit 发送）、镜头、绘制、音乐与粒子表现。
// 关卡定义随快照（切换关卡后的前几帧 / sync 后）下发，渲染器不内置任何地形数据。
// 测试钩子：window.__neonDuo（只读状态 + autoplay 自动输入，仍走真实 game:input）。?test=1 时自动开启 autoplay。
import { audio } from '../audio.js';
import { createSaveMenu } from '../save-kit.js';

const TAU = Math.PI * 2;
const R = {
  PLAYER_W: 30,
  PLAYER_H: 44,
  RUN_SPEED: 330,
  BADGE_MAX: 12,
};
const FONT_CN = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Heiti SC", sans-serif';
const FONT_EN = 'Bahnschrift, "Arial Narrow", "Arial Black", Impact, "Segoe UI", sans-serif';
const FONT_MONO = 'Bahnschrift, Consolas, "Courier New", monospace';
const CREAM = '#fff4e6';
const P_COLORS = [
  { base: '#ff5c8a', hot: '#ff9cc0', light: '#ffe2ee', deep: '#7c1740', rgb: '255,92,138' },
  { base: '#3ee6ff', hot: '#8df2ff', light: '#dcfdff', deep: '#0a5f7c', rgb: '62,230,255' },
];

/* ========================================================================== */
/* 小工具                                                                     */
/* ========================================================================== */

function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}
function rand(a, b) {
  if (b === undefined) return Math.random() * a;
  return a + Math.random() * (b - a);
}
function easeOutCubic(t) {
  const k = 1 - clamp(t, 0, 1);
  return 1 - k * k * k;
}
function easeOutBack(t) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const k = clamp(t, 0, 1) - 1;
  return 1 + c3 * k * k * k + c1 * k * k;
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
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const _hexCache = new Map();
function hexA(hex, alpha) {
  const a = Math.round(clamp(alpha, 0, 1) * 1000) / 1000;
  const key = `${hex}|${a}`;
  let v = _hexCache.get(key);
  if (v) return v;
  let h = String(hex).replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  v = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  _hexCache.set(key, v);
  return v;
}
function fmtTime(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/* ========================================================================== */
/* 主题配置                                                                   */
/* ========================================================================== */

const THEMES = {
  docks: {
    key: 'docks',
    sky: ['#030616', '#0a1640', '#2c1d68'],
    glow: '#4b34c9',
    accent: '#53f0ff',
    accent2: '#ff6ad5',
    warm: '#ffc46b',
    ground: { lip: '#1e3c7e', face: '#0d1838', face2: '#070d22', stripe: '#162a58' },
    abyss: { style: 'water', top: 690, title: '霓虹码头' },
    weather: 'rain',
    moon: { x: 0.8, y: 0.21, r: 0.085, c1: '#fff4d6', c2: '#ffa6dd', halo: 'rgba(255,140,220,0.28)' },
    stars: 46,
    pal: {
      far: '#132356', farTop: '#1c306f', farWin: ['#7fe9ff', '#ffd98a', '#ff9ad5'],
      mid: '#0b1638', midTop: '#13245a', midWin: ['#ffe6a8', '#8df2ff', '#ff8fd6'],
      near: '#050a1e',
    },
  },
  tram: {
    key: 'tram',
    sky: ['#0a0618', '#251345', '#4c2154'],
    glow: '#7a2d7a',
    accent: '#ffcf6b',
    accent2: '#ff5ca8',
    warm: '#ffb86b',
    ground: { lip: '#4a2a5e', face: '#1a1034', face2: '#0b071c', stripe: '#2c1948' },
    abyss: { style: 'water', top: 700, title: '雨巷电车' },
    weather: 'rain',
    moon: null,
    stars: 30,
    pal: {
      far: '#271a4e', farTop: '#382566', farWin: ['#ffd98a', '#ff9ecb', '#9be8ff'],
      mid: '#150e30', midTop: '#20164a', midWin: ['#ffcf7a', '#ff7ab8', '#7ce7ff'],
      near: '#07051a',
    },
  },
  tower: {
    key: 'tower',
    sky: ['#02161b', '#072b34', '#0f4a4a'],
    glow: '#1d7a72',
    accent: '#b6ff5c',
    accent2: '#ffd166',
    warm: '#7cf7ff',
    ground: { lip: '#1c5a4a', face: '#0b2628', face2: '#041214', stripe: '#123a3a' },
    abyss: { style: 'mist', top: 665, title: '信号塔' },
    weather: 'storm',
    moon: null,
    stars: 24,
    pal: {
      far: '#0e343b', farTop: '#15484e', farWin: ['#b6ff5c', '#8ff7ff', '#ffe08a'],
      mid: '#07222a', midTop: '#0c333c', midWin: ['#b6ff5c', '#ffd166', '#7cf7ff'],
      near: '#020d12',
    },
  },
  tunnel: {
    key: 'tunnel',
    sky: ['#100504', '#260b06', '#451508'],
    glow: '#e85a1a',
    accent: '#ff9a4d',
    accent2: '#ffd166',
    warm: '#ff5a3c',
    ground: { lip: '#6a2a14', face: '#220e0a', face2: '#0e0504', stripe: '#3a160d' },
    abyss: { style: 'lava', top: 672, title: '熔光' },
    weather: 'embers',
    moon: null,
    stars: 0,
    pal: {
      far: '#2a0e07', farTop: '#3f170c', farWin: ['#ffb257', '#ffd98a', '#ff7a3c'],
      mid: '#1a0805', midTop: '#2b1008', midWin: ['#ffb257', '#ff8a3d'],
      near: '#0a0403',
    },
  },
  eaves: {
    key: 'eaves',
    sky: ['#080616', '#1b1240', '#3c1b5c'],
    glow: '#6a2d9c',
    accent: '#ffd27a',
    accent2: '#ff6b8a',
    warm: '#ffe9b0',
    ground: { lip: '#4a2d5e', face: '#1a1234', face2: '#0a071c', stripe: '#2c1a46' },
    abyss: { style: 'mist', top: 672, title: '飞檐' },
    weather: 'petals',
    moon: { x: 0.79, y: 0.19, r: 0.145, c1: '#fff6de', c2: '#ffc8a6', halo: 'rgba(255,200,150,0.22)' },
    stars: 40,
    pal: {
      far: '#2c1c5a', farTop: '#3c2874', farWin: ['#ffd27a', '#ff8f9f', '#ffe9b0'],
      mid: '#160d33', midTop: '#221647', midWin: ['#ffd27a', '#ff6b8a', '#ffb86b'],
      near: '#070516',
    },
  },
  sky: {
    key: 'sky',
    sky: ['#050822', '#121a58', '#3b2c80'],
    glow: '#5c4ad6',
    accent: '#7cf7ff',
    accent2: '#ff8de0',
    warm: '#ffe9a8',
    ground: { lip: '#3a408c', face: '#12153e', face2: '#070a22', stripe: '#1d2460' },
    abyss: { style: 'cloud', top: 668, title: '天际' },
    weather: 'motes',
    moon: { x: 0.79, y: 0.2, r: 0.155, c1: '#fff8e4', c2: '#c9d8ff', halo: 'rgba(160,190,255,0.26)' },
    stars: 70,
    pal: {
      far: '#1a2468', farTop: '#29378e', farWin: ['#9defff', '#ffb0ec', '#fff0c2'],
      mid: '#0f1546', midTop: '#1c2668', midWin: ['#a8f2ff', '#ffc2f0'],
      near: '#060a26',
    },
  },
  // Season 2 · 第二幕「霓虹余烬」：夜市追击（market）
  market: {
    key: 'market',
    sky: ['#0a0414', '#2a0f2e', '#5a1e3c'],
    glow: '#a62a52',
    accent: '#ffb347',
    accent2: '#ff4d8d',
    warm: '#ffe08a',
    ground: { lip: '#5a2a4a', face: '#1e0c26', face2: '#0a0414', stripe: '#3a1636' },
    abyss: { style: 'water', top: 700, title: '夜市' },
    weather: 'petals',
    moon: { x: 0.18, y: 0.2, r: 0.075, c1: '#fff3d0', c2: '#ff9a70', halo: 'rgba(255,150,110,0.3)' },
    stars: 38,
    pal: {
      far: '#3a1436', farTop: '#521c44', farWin: ['#ffd98a', '#ff9ad5', '#ffe6a8'],
      mid: '#1e0c26', midTop: '#32133a', midWin: ['#ffb347', '#ff5c9a', '#ffd98a'],
      near: '#0a0414',
    },
  },
  // Season 2 · 终章「天穹之眼」：Boss 竞技场（eye）
  eye: {
    key: 'eye',
    sky: ['#03030f', '#0c0b36', '#2a1560'],
    glow: '#5a3ad6',
    accent: '#8be9ff',
    accent2: '#ff6ad5',
    warm: '#ffe08a',
    ground: { lip: '#2c3c8c', face: '#0d1038', face2: '#05061a', stripe: '#1a2260' },
    abyss: { style: 'cloud', top: 672, title: '天穹' },
    weather: 'motes',
    moon: { x: 0.82, y: 0.17, r: 0.19, c1: '#d8f6ff', c2: '#7a5cff', halo: 'rgba(120,110,255,0.32)' },
    stars: 82,
    pal: {
      far: '#14164e', farTop: '#202574', farWin: ['#8be9ff', '#ff8de0', '#fff0c2'],
      mid: '#0b0b30', midTop: '#181856', midWin: ['#8be9ff', '#ff8de0', '#ffd98a'],
      near: '#040418',
    },
  },
};

function themeOf(stage) {
  if (stage && stage.theme && THEMES[stage.theme]) return THEMES[stage.theme];
  return THEMES.docks;
}

/* ========================================================================== */
/* 背景层：每个主题 3 张 1600×900 离屏视差层（换关时重建）                    */
/* ========================================================================== */

const BG_W = 1600;
const BG_H = 900;

function makeLayer() {
  const c = document.createElement('canvas');
  c.width = BG_W;
  c.height = BG_H;
  const g = c.getContext('2d');
  return { c, g };
}

function softBlob(g, x, y, rx, ry, color) {
  if (!(rx > 0) || !(ry > 0)) return;
  g.save();
  g.translate(x, y);
  g.scale(1, ry / rx);
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, rx);
  gr.addColorStop(0, color);
  gr.addColorStop(0.6, color.replace(/[\d.]+\)$/, (m) => `${(parseFloat(m) * 0.42).toFixed(3)})`));
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr;
  g.beginPath();
  g.arc(0, 0, rx, 0, TAU);
  g.fill();
  g.restore();
}

function paintWindows(g, rng, x, top, w, h, colors, o = {}) {
  const cw = o.cw ?? 8;
  const ch = o.ch ?? 10;
  const gx = o.gapX ?? 6;
  const gy = o.gapY ?? 9;
  const pad = 8;
  const topPad = o.topPad ?? 16;
  const cols = Math.floor((w - pad * 2 + gx) / (cw + gx));
  const rows = Math.floor((h - topPad - pad + gy) / (ch + gy));
  if (cols < 1 || rows < 1) return;
  const sx = x + (w - (cols * cw + (cols - 1) * gx)) / 2;
  const sy = top + topPad;
  const lit = o.lit ?? 0.3;
  for (let r = 0; r < rows; r += 1) {
    const rowLit = rng() < 0.18 ? lit * 0.35 : lit;
    for (let c = 0; c < cols; c += 1) {
      if (rng() > rowLit) continue;
      g.globalAlpha = 0.2 + rng() * 0.62;
      g.fillStyle = colors[Math.floor(rng() * colors.length)];
      g.fillRect(sx + c * (cw + gx), sy + r * (ch + gy), cw, ch);
    }
  }
  g.globalAlpha = 1;
}

function paintSkyline(g, rng, o) {
  let x = o.startX ?? -80;
  const endX = o.endX ?? BG_W + 80;
  while (x < endX) {
    const w = o.minW + rng() * (o.maxW - o.minW);
    const h = o.minH + rng() * (o.maxH - o.minH);
    const top = o.baseY - h;
    const gr = g.createLinearGradient(0, top, 0, o.baseY + 160);
    gr.addColorStop(0, o.bodyTop);
    gr.addColorStop(1, o.body);
    g.fillStyle = gr;
    g.fillRect(x, top, w, h + 320);
    const rv = rng();
    g.fillStyle = o.bodyTop;
    if (rv < 0.26) {
      g.fillRect(x + w * 0.22, top - 10 - rng() * 8, w * 0.56, 12);
      g.fillRect(x + w * 0.36, top - 22 - rng() * 8, w * 0.28, 12);
      if (o.beacon && rng() < 0.55) {
        g.fillStyle = o.beacon;
        g.fillRect(x + w * 0.5 - 1, top - 36, 2, 16);
        g.beginPath();
        g.arc(x + w * 0.5, top - 36, 2.4, 0, TAU);
        g.fill();
      }
    } else if (rv < 0.46) {
      const ah = 22 + rng() * 38;
      g.fillRect(x + w * 0.5 - 1.5, top - ah, 3, ah + 2);
      g.fillStyle = o.beacon || '#ff6a7a';
      g.beginPath();
      g.arc(x + w * 0.5, top - ah, 2.3, 0, TAU);
      g.fill();
    } else if (rv < 0.6) {
      rr(g, x + w * 0.58, top - 15, 16, 15, 3);
      g.fill();
      g.fillRect(x + w * 0.58 + 2, top - 2, 2, 4);
      g.fillRect(x + w * 0.58 + 11, top - 2, 2, 4);
    }
    if (w > 34 && h > 42) {
      paintWindows(g, rng, x, top, w, h, o.win, {
        lit: o.lit ?? 0.3,
        cw: o.cw ?? 7,
        ch: o.ch ?? 10,
        gapX: o.gapX ?? 6,
        gapY: o.gapY ?? 9,
        topPad: o.topPad ?? 16,
      });
    }
    if (o.neon && rng() < (o.neonP ?? 0.34)) {
      const col = o.neon[Math.floor(rng() * o.neon.length)];
      g.save();
      g.globalAlpha = 0.9;
      g.shadowColor = col;
      g.shadowBlur = 12;
      g.fillStyle = col;
      if (rng() < 0.55) g.fillRect(x + 3, top + 8, 2.5, Math.max(10, h - 16));
      else g.fillRect(x + 2, top + 1, w - 4, 2.5);
      g.restore();
    }
    x += w + (o.gapMin ?? 5) + rng() * ((o.gapMax ?? 20) - (o.gapMin ?? 5));
  }
  g.globalAlpha = 0.92;
  g.fillStyle = o.body;
  g.fillRect(0, o.baseY, BG_W, BG_H - o.baseY);
  g.globalAlpha = 1;
}

function neonText(g, text, x, y, size, color, o = {}) {
  g.save();
  g.font = `${o.weight ?? 900} ${size}px ${o.font ?? FONT_CN}`;
  g.textAlign = o.align ?? 'center';
  g.textBaseline = 'middle';
  if (o.alpha != null) g.globalAlpha = o.alpha;
  g.shadowColor = color;
  g.shadowBlur = o.blur ?? size * 0.85;
  g.fillStyle = color;
  if (o.vertical) {
    const chars = Array.from(text);
    const step = size * (o.step ?? 1.1);
    const sy = y - ((chars.length - 1) * step) / 2;
    chars.forEach((ch, i) => g.fillText(ch, x, sy + i * step));
  } else {
    g.fillText(text, x, y);
  }
  g.restore();
}

function vSign(g, chars, x, y, size, color) {
  const arr = Array.from(chars);
  const w = size + 18;
  const h = arr.length * size * 1.08 + 20;
  g.save();
  g.globalAlpha = 0.9;
  g.fillStyle = '#070512';
  rr(g, x - w / 2, y - h / 2, w, h, 7);
  g.fill();
  g.strokeStyle = hexA(color, 0.55);
  g.lineWidth = 2;
  g.stroke();
  g.restore();
  neonText(g, chars, x, y, size, color, { vertical: true, step: 1.08, blur: size * 0.8 });
}

function curvedRoof(g, cx, y, halfW, h, color, rim, tipUp = 12) {
  g.save();
  g.fillStyle = color;
  g.beginPath();
  g.moveTo(cx - halfW, y + tipUp);
  g.quadraticCurveTo(cx - halfW * 0.55, y - h * 0.72, cx, y - h);
  g.quadraticCurveTo(cx + halfW * 0.55, y - h * 0.72, cx + halfW, y + tipUp);
  g.quadraticCurveTo(cx + halfW * 0.72, y + 6, cx + halfW * 0.46, y + h * 0.34);
  g.lineTo(cx - halfW * 0.46, y + h * 0.34);
  g.quadraticCurveTo(cx - halfW * 0.72, y + 6, cx - halfW, y + tipUp);
  g.closePath();
  g.fill();
  if (rim) {
    g.strokeStyle = rim;
    g.lineWidth = 2.5;
    g.shadowColor = rim;
    g.shadowBlur = 12;
    g.beginPath();
    g.moveTo(cx - halfW, y + tipUp);
    g.quadraticCurveTo(cx - halfW * 0.55, y - h * 0.72, cx, y - h);
    g.quadraticCurveTo(cx + halfW * 0.55, y - h * 0.72, cx + halfW, y + tipUp);
    g.stroke();
  }
  g.restore();
}

function drawPagoda(g, cx, baseY, tiers, w0, hTier, color, rim, rng) {
  g.save();
  let y = baseY;
  let w = w0;
  for (let i = 0; i < tiers; i += 1) {
    const bh = hTier * 0.86;
    g.fillStyle = color;
    g.fillRect(cx - w * 0.3, y - bh, w * 0.6, bh + 5);
    const cols = Math.max(1, Math.floor((w * 0.6 - 16) / 24));
    for (let c = 0; c < cols; c += 1) {
      if (rng() < 0.62) {
        g.fillStyle = hexA('#ffd27a', 0.5 + rng() * 0.35);
        g.fillRect(cx - w * 0.3 + 12 + c * 24, y - bh + bh * 0.34, 9, 13);
      }
    }
    curvedRoof(g, cx, y - bh, w * 0.52, hTier * 0.58, color, rim, 12);
    y -= bh + hTier * 0.3;
    w *= 0.8;
  }
  g.strokeStyle = rim;
  g.lineWidth = 3;
  g.shadowColor = rim;
  g.shadowBlur = 12;
  g.beginPath();
  g.moveTo(cx, y + hTier * 0.3);
  g.lineTo(cx, y - 24);
  g.stroke();
  g.restore();
}

function drawLantern(g, x, y, r, color) {
  g.save();
  g.shadowColor = color;
  g.shadowBlur = 18;
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(x, y, r, r * 1.16, 0, 0, TAU);
  g.fill();
  g.shadowBlur = 0;
  g.fillStyle = 'rgba(255,244,214,0.86)';
  g.beginPath();
  g.ellipse(x, y, r * 0.42, r * 0.56, 0, 0, TAU);
  g.fill();
  g.fillStyle = '#2a0d14';
  g.fillRect(x - r * 0.34, y - r * 1.3, r * 0.68, r * 0.28);
  g.fillRect(x - r * 0.34, y + r * 1.05, r * 0.68, r * 0.28);
  g.restore();
}

function drawLanternString(g, x0, y0, x1, y1, sag, n, color, rng) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2 + sag * 2;
  g.save();
  g.strokeStyle = 'rgba(4,3,12,0.8)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(x0, y0);
  g.quadraticCurveTo(cx, cy, x1, y1);
  g.stroke();
  for (let i = 0; i < n; i += 1) {
    const t = (i + 0.5) / n;
    const mt = 1 - t;
    const px = mt * mt * x0 + 2 * mt * t * cx + t * t * x1;
    const py = mt * mt * y0 + 2 * mt * t * cy + t * t * y1;
    g.strokeStyle = 'rgba(4,3,12,0.7)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(px, py);
    g.lineTo(px, py + 10);
    g.stroke();
    drawLantern(g, px, py + 19, 7 + rng() * 2.5, color);
  }
  g.restore();
}

function drawContainer(g, x, y, w, h, color, dark) {
  g.save();
  const gr = g.createLinearGradient(0, y, 0, y + h);
  gr.addColorStop(0, color);
  gr.addColorStop(1, dark || color);
  g.fillStyle = gr;
  g.fillRect(x, y, w, h);
  g.strokeStyle = 'rgba(0,0,0,0.38)';
  g.lineWidth = Math.max(1.2, w * 0.012);
  const ribs = Math.max(3, Math.round(w / 22));
  for (let i = 1; i < ribs; i += 1) {
    g.beginPath();
    g.moveTo(x + (w * i) / ribs, y + 3);
    g.lineTo(x + (w * i) / ribs, y + h - 3);
    g.stroke();
  }
  g.fillStyle = 'rgba(255,255,255,0.16)';
  g.fillRect(x, y, w, 2);
  g.fillStyle = 'rgba(0,0,0,0.4)';
  g.fillRect(x, y + h - 2, w, 2);
  g.restore();
}

function drawCrane(g, x, baseY, h, color, accent, warm) {
  g.save();
  g.strokeStyle = color;
  g.lineCap = 'round';
  const topY = baseY - h;
  const tw = 15;
  // legs
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(x - tw, baseY);
  g.lineTo(x - tw * 0.55, topY);
  g.moveTo(x + tw, baseY);
  g.lineTo(x + tw * 0.55, topY);
  g.stroke();
  // braces
  g.lineWidth = 2.5;
  g.strokeStyle = hexA(accent, 0.34);
  const steps = Math.max(3, Math.floor(h / 34));
  for (let i = 0; i < steps; i += 1) {
    const t0 = i / steps;
    const t1 = (i + 1) / steps;
    const y0 = baseY - h * t0;
    const y1 = baseY - h * t1;
    const w0 = tw - tw * 0.45 * t0;
    const w1 = tw - tw * 0.45 * t1;
    g.beginPath();
    g.moveTo(x - w0, y0);
    g.lineTo(x + w1, y1);
    g.moveTo(x + w0, y0);
    g.lineTo(x - w1, y1);
    g.stroke();
  }
  // boom
  g.strokeStyle = color;
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(x, topY);
  g.lineTo(x + 250, topY - 40);
  g.stroke();
  g.lineWidth = 2.5;
  g.beginPath();
  g.moveTo(x, topY + 22);
  g.lineTo(x + 250, topY - 40);
  g.stroke();
  // counterweight
  g.fillStyle = color;
  g.fillRect(x - 56, topY - 2, 46, 16);
  // cables + container
  g.strokeStyle = hexA(accent, 0.55);
  g.lineWidth = 1.8;
  g.beginPath();
  g.moveTo(x + 196, topY - 31);
  g.lineTo(x + 196, topY + 56);
  g.stroke();
  g.save();
  g.shadowColor = accent;
  g.shadowBlur = 14;
  drawContainer(g, x + 172, topY + 56, 48, 28, accent, '#0a1024');
  g.restore();
  // lights
  g.save();
  g.shadowBlur = 12;
  g.fillStyle = warm || '#ffb86b';
  g.shadowColor = warm || '#ffb86b';
  g.beginPath();
  g.arc(x + 250, topY - 40, 3.2, 0, TAU);
  g.fill();
  g.fillStyle = '#ff5c7a';
  g.shadowColor = '#ff5c7a';
  g.beginPath();
  g.arc(x, topY - 4, 3, 0, TAU);
  g.fill();
  g.restore();
  g.restore();
}

function paintCloudBand(g, rng, yMin, yMax, color, count, rMin, rMax) {
  for (let i = 0; i < count; i += 1) {
    const x = rng() * (BG_W + 300) - 150;
    const y = yMin + rng() * (yMax - yMin);
    const r = rMin + rng() * (rMax - rMin);
    softBlob(g, x, y, r, r * (0.22 + rng() * 0.14), color);
  }
}

function drawMast(g, x, baseY, h, w, color, light, lights) {
  g.save();
  g.strokeStyle = color;
  g.lineWidth = 4;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(x, baseY);
  g.lineTo(x - w * 0.35, baseY - h);
  g.moveTo(x, baseY);
  g.lineTo(x + w * 0.35, baseY - h);
  g.stroke();
  g.lineWidth = 2.2;
  for (let i = 1; i <= 5; i += 1) {
    const t = i / 6;
    const yy = baseY - h * t;
    const ww = w * (0.5 + t * 0.7);
    g.beginPath();
    g.moveTo(x - ww, yy);
    g.lineTo(x + ww, yy);
    g.stroke();
    if (i % 2 === 0) {
      g.beginPath();
      g.moveTo(x - ww, yy);
      g.lineTo(x + ww, yy - h * 0.08);
      g.moveTo(x + ww, yy);
      g.lineTo(x - ww, yy - h * 0.08);
      g.stroke();
    }
  }
  g.save();
  g.shadowColor = light || '#ff6a7a';
  g.shadowBlur = 14;
  g.fillStyle = light || '#ff6a7a';
  g.beginPath();
  g.arc(x, baseY - h, 3.4, 0, TAU);
  g.fill();
  for (let i = 0; i < (lights || 3); i += 1) {
    g.beginPath();
    g.arc(x + (i % 2 ? 1 : -1) * w * 0.5, baseY - h * (0.35 + i * 0.16), 2.2, 0, TAU);
    g.fill();
  }
  g.restore();
  g.restore();
}

function drawDish(g, x, y, r, color, rim) {
  g.save();
  g.translate(x, y);
  g.rotate(-0.55);
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(0, 0, r, r * 0.62, 0, 0, TAU);
  g.fill();
  g.strokeStyle = rim;
  g.lineWidth = 2.6;
  g.shadowColor = rim;
  g.shadowBlur = 10;
  g.stroke();
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(r * 0.55, -r * 0.95);
  g.stroke();
  g.beginPath();
  g.arc(r * 0.6, -r * 1.02, 3, 0, TAU);
  g.fill();
  g.restore();
}

function drawLatticeTower(g, xb, yb, xt, yt, wb, wt, nodes, color, neon, beacon) {
  g.save();
  const L = [];
  const Rr = [];
  for (let i = 0; i <= nodes; i += 1) {
    const t = i / nodes;
    const cx = xb + (xt - xb) * t;
    const cy = yb + (yt - yb) * t;
    const w = wb + (wt - wb) * t;
    L.push([cx - w / 2, cy]);
    Rr.push([cx + w / 2, cy]);
  }
  g.strokeStyle = color;
  g.lineCap = 'round';
  g.lineWidth = 6;
  for (const pts of [L, Rr]) {
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  }
  g.lineWidth = 2.6;
  g.strokeStyle = hexA(neon, 0.4);
  for (let i = 0; i < nodes; i += 1) {
    g.beginPath();
    g.moveTo(L[i][0], L[i][1]);
    g.lineTo(Rr[i + 1][0], Rr[i + 1][1]);
    g.moveTo(Rr[i][0], Rr[i][1]);
    g.lineTo(L[i + 1][0], L[i + 1][1]);
    g.stroke();
  }
  for (let i = 0; i <= nodes; i += 1) {
    if (i % 2 === 0) {
      const w = wb + (wt - wb) * (i / nodes) + 30;
      const cx = (L[i][0] + Rr[i][0]) / 2;
      g.fillStyle = color;
      g.fillRect(cx - w / 2, L[i][1] - 3, w, 5);
    }
    const c = i % 3 === 0 ? beacon : neon;
    g.save();
    g.fillStyle = c;
    g.shadowColor = c;
    g.shadowBlur = 14;
    g.beginPath();
    g.arc(Rr[i][0] + 4, L[i][1], 2.8, 0, TAU);
    g.fill();
    g.restore();
  }
  g.restore();
}

function drawPipe(g, x, y, w, h, color, rim) {
  g.save();
  const horiz = w >= h;
  const gr = horiz ? g.createLinearGradient(0, y, 0, y + h) : g.createLinearGradient(x, 0, x + w, 0);
  gr.addColorStop(0, hexA(rim, 0.34));
  gr.addColorStop(0.22, color);
  gr.addColorStop(1, '#050201');
  g.fillStyle = gr;
  rr(g, x, y, w, h, Math.min(10, Math.min(w, h) / 2.4));
  g.fill();
  g.strokeStyle = 'rgba(0,0,0,0.45)';
  g.lineWidth = 2;
  if (horiz) {
    for (let rx = x + 70; rx < x + w; rx += 150) {
      g.beginPath();
      g.moveTo(rx, y + 1);
      g.lineTo(rx, y + h - 1);
      g.stroke();
    }
  } else {
    for (let ry = y + 70; ry < y + h; ry += 150) {
      g.beginPath();
      g.moveTo(x + 1, ry);
      g.lineTo(x + w - 1, ry);
      g.stroke();
    }
  }
  g.restore();
}

function drawValve(g, x, y, r, color) {
  g.save();
  g.strokeStyle = hexA(color, 0.7);
  g.lineWidth = 4;
  g.shadowColor = color;
  g.shadowBlur = 8;
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
  g.stroke();
  g.beginPath();
  g.moveTo(x - r, y);
  g.lineTo(x + r, y);
  g.moveTo(x, y - r);
  g.lineTo(x, y + r);
  g.stroke();
  g.restore();
}

function drawIsland(g, cx, cy, w, h, top, body, rim, rng) {
  g.save();
  g.fillStyle = body;
  g.beginPath();
  g.moveTo(cx - w, cy);
  g.quadraticCurveTo(cx, cy - h * 0.55, cx + w, cy);
  g.quadraticCurveTo(cx + w * 0.55, cy + h * 0.35, cx + w * 0.3, cy + h * 1.25);
  g.quadraticCurveTo(cx + w * 0.12, cy + h * 0.82, cx, cy + h * 1.65);
  g.quadraticCurveTo(cx - w * 0.16, cy + h * 0.82, cx - w * 0.34, cy + h * 1.2);
  g.quadraticCurveTo(cx - w * 0.6, cy + h * 0.3, cx - w, cy);
  g.closePath();
  g.fill();
  g.fillStyle = top;
  g.beginPath();
  g.ellipse(cx, cy, w * 0.98, h * 0.22, 0, 0, TAU);
  g.fill();
  g.strokeStyle = rim;
  g.lineWidth = 2.5;
  g.shadowColor = rim;
  g.shadowBlur = 14;
  g.beginPath();
  g.ellipse(cx, cy, w * 0.98, h * 0.22, 0, 0, Math.PI, true);
  g.stroke();
  // little ruins
  for (let i = 0; i < 3; i += 1) {
    const px = cx - w * 0.45 + i * w * 0.42 + rng() * 10;
    const ph = 12 + rng() * 20;
    g.fillStyle = top;
    g.fillRect(px, cy - ph, 7 + rng() * 7, ph);
  }
  g.restore();
}

function drawSpire(g, x, baseY, h, color, rim) {
  g.save();
  g.fillStyle = color;
  g.beginPath();
  g.moveTo(x - h * 0.2, baseY);
  g.lineTo(x - h * 0.08, baseY - h * 0.55);
  g.lineTo(x, baseY - h);
  g.lineTo(x + h * 0.1, baseY - h * 0.5);
  g.lineTo(x + h * 0.2, baseY);
  g.closePath();
  g.fill();
  g.strokeStyle = rim;
  g.lineWidth = 2;
  g.shadowColor = rim;
  g.shadowBlur = 12;
  g.beginPath();
  g.moveTo(x, baseY);
  g.lineTo(x, baseY - h);
  g.stroke();
  g.fillStyle = rim;
  g.beginPath();
  g.arc(x, baseY - h, 3, 0, TAU);
  g.fill();
  g.restore();
}

function drawArchGate(g, cx, baseY, w, color, rim) {
  g.save();
  g.fillStyle = color;
  g.fillRect(cx - w / 2 - 14, baseY - 120, 22, 120);
  g.fillRect(cx + w / 2 - 8, baseY - 120, 22, 120);
  g.strokeStyle = color;
  g.lineWidth = 16;
  g.beginPath();
  g.arc(cx, baseY - 116, w / 2, Math.PI, 0);
  g.stroke();
  g.strokeStyle = rim;
  g.lineWidth = 3;
  g.shadowColor = rim;
  g.shadowBlur = 14;
  g.beginPath();
  g.arc(cx, baseY - 116, w / 2 + 12, Math.PI, 0);
  g.stroke();
  g.fillStyle = rim;
  g.beginPath();
  g.arc(cx, baseY - 116 - w / 2 - 12, 4, 0, TAU);
  g.fill();
  g.restore();
}

/* -------------------------------- 各主题层 -------------------------------- */

function paintDocks(g, layer, rng, th) {
  const P = th.pal;
  if (layer === 0) {
    softBlob(g, 1230, 300, 520, 320, hexA(th.moon.c2, 0.17));
    softBlob(g, 280, 560, 540, 240, 'rgba(60,70,200,0.24)');
    paintSkyline(g, rng, {
      baseY: 612, minH: 40, maxH: 150, minW: 30, maxW: 74, gapMin: 2, gapMax: 14,
      bodyTop: P.farTop, body: P.far, win: P.farWin, lit: 0.2, cw: 4, ch: 6, gapX: 4, gapY: 6,
      neon: [th.accent, th.accent2], neonP: 0.14, beacon: '#ff8a9a',
    });
    // suspension bridge across the bay
    g.save();
    g.strokeStyle = P.farTop;
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(-10, 590);
    g.quadraticCurveTo(800, 462, 1620, 590);
    g.stroke();
    g.strokeStyle = hexA(th.accent, 0.32);
    g.lineWidth = 2.5;
    g.beginPath();
    g.moveTo(-10, 560);
    g.quadraticCurveTo(800, 436, 1620, 560);
    g.stroke();
    for (let i = 1; i < 14; i += 1) {
      const t = i / 14;
      const bx = t * 1600;
      const by = 588 - 122 * 4 * t * (1 - t);
      g.strokeStyle = hexA(th.accent, 0.2);
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(bx, by);
      g.lineTo(bx, 634);
      g.stroke();
    }
    for (let i = 0; i < 14; i += 1) {
      const t = (i + 0.5) / 14;
      g.fillStyle = '#ffe1a1';
      g.beginPath();
      g.arc(t * 1600, 634, 2.3, 0, TAU);
      g.fill();
    }
    g.restore();
    softBlob(g, 800, 700, 1000, 180, 'rgba(18,28,86,0.5)');
  } else if (layer === 1) {
    paintSkyline(g, rng, {
      baseY: 704, minH: 80, maxH: 152, minW: 150, maxW: 280, gapMin: 8, gapMax: 40,
      bodyTop: P.midTop, body: P.mid, win: P.midWin, lit: 0.3, cw: 9, ch: 8, gapX: 7, gapY: 8, topPad: 24,
      neon: [th.accent, th.accent2, th.warm], neonP: 0.42,
    });
    drawCrane(g, 230, 712, 330, P.mid, th.accent2, th.warm);
    drawCrane(g, 1010, 712, 392, P.mid, th.accent, th.warm);
    drawCrane(g, 1470, 712, 296, P.mid, th.accent2, th.warm);
    const cs = ['#1b3d78', '#5a2a6e', '#1f5a63', '#7a3a2a'];
    for (let i = 0; i < 9; i += 1) {
      const bx = 20 + i * 176 + rng() * 26;
      const stack = 1 + Math.round(rng());
      for (let k = 0; k < stack; k += 1) drawContainer(g, bx + k * 8, 742 - k * 46, 150, 44, cs[(i + k) % cs.length], '#080e22');
    }
    vSign(g, '霓虹码头', 600, 500, 34, th.accent2);
    vSign(g, '夜航', 1300, 470, 30, th.accent);
    neonText(g, 'NEON DOCKS · PIER 07', 900, 650, 22, th.warm, { font: FONT_EN, alpha: 0.85 });
    softBlob(g, 800, 820, 1100, 160, 'rgba(9,18,56,0.6)');
  } else {
    drawContainer(g, -40, 760, 230, 140, '#0d1b3e', '#050b1e');
    drawContainer(g, 200, 816, 190, 116, '#14224a', '#050b1e');
    drawContainer(g, 1360, 764, 260, 146, '#0d1b3e', '#050b1e');
    drawContainer(g, 1170, 832, 210, 110, '#132048', '#070d22');
    for (const bx of [500, 780, 1050]) {
      g.fillStyle = '#050a1a';
      rr(g, bx - 9, 824, 18, 48, 5);
      g.fill();
      g.fillStyle = hexA(th.warm, 0.55);
      g.fillRect(bx - 9, 824, 18, 3);
    }
    g.save();
    g.strokeStyle = '#040813';
    g.lineWidth = 7;
    g.beginPath();
    g.moveTo(509, 844);
    g.quadraticCurveTo(645, 888, 771, 844);
    g.quadraticCurveTo(915, 888, 1041, 844);
    g.stroke();
    g.restore();
    softBlob(g, 800, 900, 1100, 90, 'rgba(3,8,24,0.95)');
    for (let i = 0; i < 14; i += 1) {
      softBlob(g, rng() * 1600, 846 + rng() * 50, 60 + rng() * 90, 5 + rng() * 5, hexA(rng() < 0.5 ? th.accent : th.accent2, 0.2));
    }
  }
}

function paintTram(g, layer, rng, th) {
  const P = th.pal;
  if (layer === 0) {
    softBlob(g, 320, 330, 540, 320, hexA(th.accent2, 0.15));
    softBlob(g, 1260, 430, 480, 270, hexA(th.accent, 0.11));
    paintSkyline(g, rng, {
      baseY: 642, minH: 160, maxH: 360, minW: 42, maxW: 96, gapMin: 2, gapMax: 16,
      bodyTop: P.farTop, body: P.far, win: P.farWin, lit: 0.3, cw: 5, ch: 7, gapX: 5, gapY: 8,
      neon: [th.accent, th.accent2, '#ff7a8a'], neonP: 0.3, beacon: '#ff8a9a',
    });
    softBlob(g, 800, 700, 1100, 170, 'rgba(30,16,70,0.6)');
  } else if (layer === 1) {
    paintSkyline(g, rng, {
      baseY: 764, minH: 200, maxH: 350, minW: 110, maxW: 190, gapMin: 8, gapMax: 26,
      bodyTop: P.midTop, body: P.mid, win: P.midWin, lit: 0.36, cw: 10, ch: 9, gapX: 8, gapY: 10, topPad: 22,
      neon: [th.accent, th.accent2], neonP: 0.42,
    });
    const awn = ['#7a2a3e', '#8a5a1e', '#2a4a6e', '#5c2a6e'];
    for (let i = 0; i < 8; i += 1) {
      const ax = 40 + i * 200 + rng() * 26;
      const ay = 604 + rng() * 22;
      const aw = 104 + rng() * 48;
      g.save();
      g.globalAlpha = 0.94;
      g.fillStyle = awn[i % awn.length];
      g.beginPath();
      g.moveTo(ax, ay);
      g.lineTo(ax + aw, ay);
      g.lineTo(ax + aw - 12, ay + 28);
      g.lineTo(ax + 12, ay + 28);
      g.closePath();
      g.fill();
      g.strokeStyle = 'rgba(255,220,170,0.35)';
      g.lineWidth = 2;
      for (let s = 0; s < 5; s += 1) {
        g.beginPath();
        g.moveTo(ax + 14 + (s * (aw - 28)) / 4, ay + 2);
        g.lineTo(ax + 16 + (s * (aw - 28)) / 4, ay + 27);
        g.stroke();
      }
      g.restore();
      softBlob(g, ax + aw / 2, ay + 44, aw * 0.7, 22, hexA(th.warm, 0.26));
    }
    const signs = ['夜', '雨', '酒', '湯', '麺', '電', '茶', '灯', '夢', '雨', '夜', '酒'];
    const scol = [th.accent2, th.accent, '#ff7a8a', '#ffe08a', '#7ce7ff'];
    for (let i = 0; i < 10; i += 1) {
      const sx = 80 + i * 152 + rng() * 30;
      const sy = 342 + rng() * 96;
      const two = rng() < 0.42;
      vSign(g, signs[i % signs.length] + (two ? signs[(i + 3) % signs.length] : ''), sx, sy, 28 + rng() * 8, scol[i % scol.length]);
    }
    g.save();
    g.strokeStyle = 'rgba(9,7,22,0.86)';
    g.lineWidth = 2.4;
    g.beginPath();
    g.moveTo(0, 246);
    g.quadraticCurveTo(800, 322, 1600, 246);
    g.stroke();
    g.beginPath();
    g.moveTo(0, 300);
    g.quadraticCurveTo(800, 370, 1600, 300);
    g.stroke();
    for (const px of [180, 700, 1210, 1520]) {
      g.lineWidth = 5.5;
      g.beginPath();
      g.moveTo(px, 0);
      g.lineTo(px, 768);
      g.stroke();
      g.lineWidth = 2.2;
      g.beginPath();
      g.moveTo(px - 42, 238);
      g.lineTo(px, 262);
      g.lineTo(px + 42, 238);
      g.stroke();
    }
    g.restore();
    drawLanternString(g, 0, 250, 800, 302, 46, 11, '#ffcf6b', rng);
    drawLanternString(g, 800, 302, 1600, 250, 46, 11, '#ff7a9a', rng);
    softBlob(g, 800, 806, 1100, 150, 'rgba(18,9,48,0.55)');
  } else {
    for (let i = 0; i < 5; i += 1) {
      const x = -50 + i * 360 + rng() * 40;
      const w = 260 + rng() * 84;
      g.fillStyle = '#05040f';
      g.beginPath();
      g.moveTo(x, 900);
      g.lineTo(x, 806);
      g.lineTo(x + w, 778);
      g.lineTo(x + w + 34, 900);
      g.closePath();
      g.fill();
      g.strokeStyle = hexA(th.accent2, 0.42);
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(x, 806);
      g.lineTo(x + w, 778);
      g.stroke();
      drawLantern(g, x + w * 0.7, 828, 9, '#ff8a6a');
    }
    softBlob(g, 800, 900, 1100, 80, 'rgba(3,2,10,0.95)');
    for (let i = 0; i < 12; i += 1) {
      softBlob(g, rng() * 1600, 844 + rng() * 40, 70 + rng() * 80, 5 + rng() * 4, hexA(rng() < 0.5 ? th.accent : th.accent2, 0.18));
    }
  }
}

function paintTower(g, layer, rng, th) {
  const P = th.pal;
  if (layer === 0) {
    paintCloudBand(g, rng, 540, 700, 'rgba(16,68,80,0.5)', 14, 130, 300);
    drawMast(g, 170, 700, 430, 20, P.far, hexA(th.accent, 0.65), 4);
    drawMast(g, 1420, 700, 360, 16, P.far, hexA(th.accent, 0.65), 3);
    softBlob(g, 800, 600, 820, 300, hexA(th.accent, 0.09));
    paintCloudBand(g, rng, 730, 880, 'rgba(8,40,52,0.68)', 12, 180, 340);
  } else if (layer === 1) {
    drawLatticeTower(g, 1080, 900, 826, 10, 270, 22, 12, P.mid, th.accent, th.accent2);
    drawLatticeTower(g, 300, 900, 384, 110, 176, 26, 8, P.mid, th.accent, th.warm);
    drawDish(g, 746, 300, 44, P.midTop, th.accent);
    drawDish(g, 1176, 520, 52, P.midTop, th.accent2);
    drawDish(g, 852, 150, 34, P.midTop, th.accent);
    drawDish(g, 282, 420, 32, P.midTop, th.warm);
    neonText(g, 'SIGNAL TOWER · 07', 640, 650, 22, th.accent, { font: FONT_EN, alpha: 0.8 });
    paintCloudBand(g, rng, 700, 880, 'rgba(6,32,42,0.72)', 10, 160, 300);
  } else {
    paintCloudBand(g, rng, 770, 900, 'rgba(3,18,26,0.86)', 10, 200, 340);
    drawMast(g, 80, 900, 310, 24, P.near, th.accent, 5);
    drawMast(g, 1536, 900, 350, 26, P.near, th.accent2, 5);
    g.strokeStyle = 'rgba(2,10,14,0.9)';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(80, 590);
    g.quadraticCurveTo(800, 700, 1536, 550);
    g.stroke();
    softBlob(g, 800, 900, 900, 100, 'rgba(2,10,14,0.9)');
  }
}

function paintTunnel(g, layer, rng, th) {
  const P = th.pal;
  if (layer === 0) {
    const gr = g.createLinearGradient(0, 340, 0, 900);
    gr.addColorStop(0, '#080403');
    gr.addColorStop(0.58, '#1b0906');
    gr.addColorStop(1, '#4a1608');
    g.fillStyle = gr;
    g.fillRect(0, 0, BG_W, BG_H);
    for (let i = 0; i < 7; i += 1) {
      const cx = 120 + i * 240;
      g.save();
      g.strokeStyle = hexA('#ff9a4d', 0.15);
      g.lineWidth = 18;
      g.beginPath();
      g.arc(cx, 580, 156, Math.PI, 0);
      g.stroke();
      g.strokeStyle = hexA('#ffcf8a', 0.22);
      g.lineWidth = 2.4;
      g.beginPath();
      g.arc(cx, 580, 144, Math.PI, 0);
      g.stroke();
      g.restore();
    }
    softBlob(g, 800, 840, 900, 240, 'rgba(255,90,31,0.36)');
    g.strokeStyle = 'rgba(255,150,80,0.18)';
    g.lineWidth = 2.4;
    for (const yy of [510, 532, 558]) {
      g.beginPath();
      g.moveTo(0, yy);
      g.lineTo(1600, yy);
      g.stroke();
    }
    for (let i = 0; i < 9; i += 1) {
      softBlob(g, rng() * 1600, 520 + rng() * 120, 50 + rng() * 60, 18 + rng() * 16, 'rgba(255,120,40,0.22)');
    }
  } else if (layer === 1) {
    g.fillStyle = '#070302';
    g.fillRect(0, 0, BG_W, 122);
    g.fillStyle = hexA('#ff8a3d', 0.55);
    g.fillRect(0, 120, BG_W, 3.5);
    drawPipe(g, -20, 150, 1640, 44, '#2a100a', '#ff8a3d');
    drawPipe(g, -20, 216, 1640, 26, '#1c0a06', '#ffcf8a');
    drawPipe(g, 1180, 0, 46, 430, '#24100a', '#ff8a3d');
    drawPipe(g, 176, 0, 32, 336, '#1e0c08', '#ffb257');
    for (const vx of [420, 760, 1350]) drawValve(g, vx, 244, 18, '#ff9a4d');
    for (let i = 0; i < 15; i += 1) {
      const x = 40 + i * 100;
      g.save();
      g.translate(x, 316);
      g.rotate(-0.36);
      g.fillStyle = i % 2 ? hexA('#ffcf6b', 0.5) : 'rgba(10,5,4,0.88)';
      g.fillRect(0, 0, 26, 150);
      g.restore();
    }
    vSign(g, '熔光 04', 520, 430, 34, '#ff9a4d');
    vSign(g, '危险', 1440, 480, 30, '#ff5a3c');
    neonText(g, 'MOLTEN LINE · KEEP OUT', 960, 432, 20, '#ffcf8a', { font: FONT_EN, alpha: 0.72 });
    softBlob(g, 800, 870, 1000, 200, 'rgba(255,90,31,0.45)');
    for (const vx2 of [230, 1040]) {
      g.fillStyle = '#0a0403';
      rr(g, vx2, 562, 134, 62, 8);
      g.fill();
      softBlob(g, vx2 + 67, 594, 84, 38, 'rgba(255,140,50,0.6)');
      for (let k = 0; k < 4; k += 1) {
        g.fillStyle = 'rgba(0,0,0,0.72)';
        g.fillRect(vx2 + 14 + k * 29, 576, 16, 38);
      }
    }
  } else {
    g.fillStyle = '#060302';
    g.fillRect(0, 0, 92, BG_H);
    g.fillRect(1508, 0, 92, BG_H);
    for (const px of [96, 1504]) {
      g.fillStyle = hexA('#ff8a3d', 0.38);
      g.fillRect(px, 0, 4, BG_H);
    }
    g.strokeStyle = 'rgba(8,4,3,0.92)';
    g.lineWidth = 6;
    g.setLineDash([14, 8]);
    g.beginPath();
    g.moveTo(150, 0);
    g.lineTo(150, 250);
    g.moveTo(1470, 0);
    g.lineTo(1470, 196);
    g.stroke();
    g.setLineDash([]);
    const gr = g.createLinearGradient(0, 780, 0, 900);
    gr.addColorStop(0, 'rgba(32,10,5,0)');
    gr.addColorStop(1, 'rgba(14,5,3,0.96)');
    g.fillStyle = gr;
    g.fillRect(0, 780, BG_W, 120);
    softBlob(g, 800, 900, 1000, 80, 'rgba(6,3,2,0.95)');
    for (let i = 0; i < 16; i += 1) {
      softBlob(g, rng() * 1600, 824 + rng() * 60, 60 + rng() * 90, 8 + rng() * 8, 'rgba(255,120,40,0.24)');
    }
  }
}

function paintEaves(g, layer, rng, th) {
  const P = th.pal;
  if (layer === 0) {
    softBlob(g, 1240, 260, 500, 360, hexA(th.moon.c2, 0.22));
    softBlob(g, 300, 520, 540, 260, 'rgba(70,40,140,0.32)');
    g.fillStyle = P.far;
    g.beginPath();
    g.moveTo(0, 650);
    g.quadraticCurveTo(300, 566, 620, 638);
    g.quadraticCurveTo(1000, 544, 1600, 650);
    g.lineTo(1600, 900);
    g.lineTo(0, 900);
    g.closePath();
    g.fill();
    drawPagoda(g, 420, 604, 5, 150, 52, P.far, hexA(th.warm, 0.55), rng);
    drawPagoda(g, 1040, 594, 6, 170, 54, P.far, hexA(th.accent2, 0.5), rng);
    drawPagoda(g, 1390, 624, 4, 120, 46, P.far, hexA(th.warm, 0.45), rng);
    paintCloudBand(g, rng, 640, 730, 'rgba(46,28,92,0.56)', 10, 140, 300);
    softBlob(g, 800, 700, 1100, 180, 'rgba(20,10,52,0.55)');
  } else if (layer === 1) {
    drawPagoda(g, 230, 760, 5, 220, 64, P.mid, th.accent, rng);
    drawPagoda(g, 1370, 780, 4, 240, 70, P.mid, th.accent2, rng);
    for (let i = 0; i < 4; i += 1) {
      const rx = 380 + i * 178;
      curvedRoof(g, rx, 696, 150, 58, P.mid, hexA(th.accent, 0.48));
      g.fillStyle = P.mid;
      g.fillRect(rx - 92, 706, 184, 160);
      for (let k = 0; k < 3; k += 1) {
        g.fillStyle = hexA('#ffd27a', 0.55);
        g.fillRect(rx - 58 + k * 46, 736, 26, 36);
      }
    }
    drawLanternString(g, 280, 520, 700, 470, 60, 8, '#ffcf6b', rng);
    drawLanternString(g, 920, 480, 1330, 530, 60, 8, '#ff8a8a', rng);
    neonText(g, 'MIDNIGHT EAVES', 800, 648, 24, th.accent, { font: FONT_EN, alpha: 0.78 });
    softBlob(g, 800, 806, 1000, 160, 'rgba(20,10,50,0.55)');
  } else {
    curvedRoof(g, 170, 842, 240, 110, '#070516', hexA(th.accent, 0.5));
    curvedRoof(g, 730, 884, 280, 100, '#070516', hexA(th.accent2, 0.45));
    curvedRoof(g, 1380, 852, 260, 120, '#070516', hexA(th.accent, 0.5));
    g.fillStyle = '#070516';
    g.fillRect(0, 864, BG_W, 40);
    for (let i = 0; i < 7; i += 1) {
      drawLantern(g, 80 + i * 240 + rng() * 40, 792 + rng() * 30, 9 + rng() * 3, i % 2 ? '#ff8a8a' : '#ffcf6b');
    }
    softBlob(g, 800, 900, 1000, 80, 'rgba(3,2,10,0.95)');
  }
}

function paintSky(g, layer, rng, th) {
  const P = th.pal;
  if (layer === 0) {
    softBlob(g, 1190, 260, 540, 390, hexA(th.moon.c2, 0.2));
    softBlob(g, 360, 300, 540, 280, 'rgba(70,90,255,0.17)');
    paintSkyline(g, rng, {
      baseY: 764, minH: 40, maxH: 150, minW: 26, maxW: 64, gapMin: 2, gapMax: 12,
      bodyTop: P.farTop, body: P.far, win: P.farWin, lit: 0.24, cw: 4, ch: 6, gapX: 4, gapY: 6,
      neon: [th.accent, th.accent2], neonP: 0.2, beacon: '#ffb0ec',
    });
    drawIsland(g, 320, 430, 130, 46, P.farTop, P.far, th.accent, rng);
    drawIsland(g, 1330, 384, 170, 54, P.farTop, P.far, th.accent2, rng);
    softBlob(g, 800, 800, 1000, 240, 'rgba(80,100,220,0.24)');
  } else if (layer === 1) {
    paintCloudBand(g, rng, 640, 770, 'rgba(96,120,230,0.3)', 14, 160, 340);
    drawIsland(g, 770, 560, 190, 66, P.midTop, P.mid, th.accent, rng);
    drawSpire(g, 770, 500, 96, P.mid, th.accent);
    drawIsland(g, 230, 660, 120, 44, P.midTop, P.mid, th.accent2, rng);
    drawSpire(g, 230, 620, 58, P.mid, th.accent2);
    drawArchGate(g, 1180, 640, 132, P.mid, th.accent);
    softBlob(g, 800, 826, 1100, 200, 'rgba(110,140,255,0.24)');
    paintCloudBand(g, rng, 786, 884, 'rgba(130,160,255,0.3)', 12, 180, 360);
  } else {
    paintCloudBand(g, rng, 760, 900, 'rgba(38,52,138,0.76)', 16, 220, 420);
    drawIsland(g, 130, 790, 180, 70, '#0a0f36', P.near, th.accent2, rng);
    softBlob(g, 800, 900, 1000, 100, 'rgba(4,7,28,0.92)');
    for (let i = 0; i < 10; i += 1) {
      drawLantern(g, 80 + i * 150 + rng() * 40, 762 + rng() * 58, 6 + rng() * 4, i % 2 ? '#9defff' : '#ffb0ec');
    }
  }
}

// Season 2：霓虹夜市（摊位灯串 / 招牌 / 烟火气）与天穹之眼（巨眼 / 星环 / 神殿）
function paintMarket(g, layer, rng, th) {
  const P = th.pal;
  if (layer === 0) {
    softBlob(g, 420, 250, 560, 320, hexA(th.accent2, 0.2));
    softBlob(g, 1240, 300, 500, 300, hexA(th.accent, 0.16));
    paintSkyline(g, rng, {
      baseY: 772, minH: 46, maxH: 168, minW: 24, maxW: 58, gapMin: 2, gapMax: 12,
      bodyTop: P.farTop, body: P.far, win: P.farWin, lit: 0.34, cw: 4, ch: 5, gapX: 4, gapY: 5,
      neon: [th.accent, th.accent2], neonP: 0.26, beacon: '#ffd98a',
    });
    for (let i = 0; i < 8; i += 1) {
      const x = 80 + i * 200 + rng() * 60;
      const y = 640 + rng() * 40;
      drawPagoda(g, x, y, 2 + (i % 2), 52 + rng() * 18, 24, 'rgba(40,16,36,0.92)', th.accent, rng);
      softBlob(g, x, y - 34, 74, 34, hexA(i % 2 ? th.accent : th.accent2, 0.36));
    }
    softBlob(g, 800, 820, 1000, 230, 'rgba(120,40,70,0.26)');
  } else if (layer === 1) {
    for (let i = 0; i < 9; i += 1) {
      const x = 60 + i * 180 + rng() * 40;
      const y = 600 + rng() * 90;
      drawArchGate(g, x, y, 96 + rng() * 26, P.mid, i % 2 ? th.accent : th.accent2);
      drawLanternString(g, x - 60, y - 92, x + 70, y - 88, 22, 4, i % 2 ? th.accent : th.accent2, rng);
      softBlob(g, x, y - 30, 90, 46, hexA(th.accent, 0.2));
    }
    paintCloudBand(g, rng, 700, 800, 'rgba(120,50,80,0.24)', 10, 140, 300);
    softBlob(g, 800, 840, 1100, 200, 'rgba(70,22,48,0.28)');
  } else {
    paintSkyline(g, rng, {
      baseY: 880, minH: 60, maxH: 190, minW: 60, maxW: 120, gapMin: 4, gapMax: 18,
      bodyTop: '#120818', body: P.near, win: ['#ffb347', '#ff5c9a', '#ffe6a8'], lit: 0.42, cw: 5, ch: 5, gapX: 5, gapY: 6,
      neon: [th.accent, th.accent2], neonP: 0.34, beacon: '#ffd98a',
    });
    for (let i = 0; i < 12; i += 1) {
      const x = 50 + i * 140 + rng() * 50;
      drawLantern(g, x, 790 + rng() * 70, 7 + rng() * 5, i % 3 === 0 ? '#ffd98a' : i % 3 === 1 ? '#ff8fc0' : '#ffb347');
    }
    for (let i = 0; i < 6; i += 1) {
      const x = 120 + i * 270 + rng() * 60;
      const y = 838 + rng() * 34;
      softBlob(g, x, y, 120, 26, hexA(i % 2 ? th.accent : th.accent2, 0.34));
      g.fillStyle = 'rgba(18,8,22,0.92)';
      g.fillRect(x - 60, y - 10, 120, 20);
    }
    softBlob(g, 800, 900, 1000, 110, 'rgba(8,3,12,0.9)');
  }
}

function paintEye(g, layer, rng, th) {
  const P = th.pal;
  if (layer === 0) {
    // 远空：巨大的星环与穹顶
    softBlob(g, 800, 300, 720, 420, hexA('#6a4cff', 0.26));
    softBlob(g, 300, 380, 420, 300, hexA(th.accent, 0.16));
    for (let k = 0; k < 4; k += 1) {
      g.strokeStyle = hexA(k % 2 ? th.accent2 : th.accent, 0.16 + k * 0.04);
      g.lineWidth = 3 + k * 2;
      g.beginPath();
      g.ellipse(800, 430, 360 + k * 96, 110 + k * 34, -0.16, 0, TAU);
      g.stroke();
    }
    paintSkyline(g, rng, {
      baseY: 790, minH: 60, maxH: 190, minW: 26, maxW: 70, gapMin: 6, gapMax: 18,
      bodyTop: P.farTop, body: P.far, win: P.farWin, lit: 0.2, cw: 4, ch: 6, gapX: 5, gapY: 7,
      neon: [th.accent, th.accent2], neonP: 0.22, beacon: '#8be9ff',
    });
    for (let i = 0; i < 5; i += 1) {
      drawSpire(g, 120 + i * 360 + rng() * 80, 690 + rng() * 40, 120 + rng() * 80, P.far, i % 2 ? th.accent : th.accent2);
    }
    softBlob(g, 800, 840, 1100, 220, 'rgba(40,30,120,0.3)');
  } else if (layer === 1) {
    // 中景：神殿柱廊与浮空环
    for (let i = 0; i < 6; i += 1) {
      const x = 120 + i * 280 + rng() * 50;
      drawLatticeTower(g, x, 760, x + 6, 420 + rng() * 60, 34, 14, 3, P.mid, i % 2 ? th.accent : th.accent2, false);
      softBlob(g, x + 4, 470, 70, 70, hexA(i % 2 ? th.accent2 : th.accent, 0.24));
    }
    drawArchGate(g, 800, 700, 300, P.mid, th.accent);
    paintCloudBand(g, rng, 700, 820, 'rgba(70,60,180,0.26)', 12, 140, 300);
    softBlob(g, 800, 850, 1100, 200, 'rgba(30,24,100,0.32)');
  } else {
    // 近景：悬浮天台 / 光柱
    softBlob(g, 800, 900, 1100, 130, 'rgba(3,2,14,0.92)');
    for (let i = 0; i < 8; i += 1) {
      const x = 80 + i * 200 + rng() * 40;
      g.fillStyle = 'rgba(8,8,34,0.92)';
      g.fillRect(x - 70, 842 + rng() * 26, 140, 46);
      g.fillStyle = hexA(i % 2 ? th.accent : th.accent2, 0.5);
      g.fillRect(x - 70, 840 + rng() * 26, 140, 3);
      softBlob(g, x, 836, 60, 14, hexA(i % 2 ? th.accent : th.accent2, 0.3));
    }
  }
}

const BG_PAINTERS = {
  docks: paintDocks,
  tram: paintTram,
  tower: paintTower,
  tunnel: paintTunnel,
  eaves: paintEaves,
  sky: paintSky,
  market: paintMarket,
  eye: paintEye,
};

/**
 * 为一个主题构建视差背景：3 张 1600×900 的离屏层 + 星星表 + 主题。
 * 注意：仅使用 Canvas 2D 绘制（不外链图片），换关时按需重建。
 */
function createBackground(themeKey) {
  const th = THEMES[themeKey] || THEMES.docks;
  const painter = BG_PAINTERS[th.key] || paintDocks;
  const factors = [0.16, 0.34, 0.58];
  const layers = [];
  for (let i = 0; i < 3; i += 1) {
    const { c, g } = makeLayer();
    const rng = mulberry32(0x9e3779b1 + i * 7919 + Array.from(th.key).reduce((a, ch) => a + ch.charCodeAt(0), 0) * 131);
    g.save();
    painter(g, i, rng, th);
    g.restore();
    layers.push({ c, factor: factors[i] });
  }
  const stars = [];
  if (th.stars > 0) {
    const rng = mulberry32(0x51ed7 + Array.from(th.key).length * 977);
    for (let i = 0; i < th.stars; i += 1) {
      stars.push({
        x: rng(),
        y: rng() * 0.62,
        s: 0.6 + rng() * 1.6,
        ph: rng() * TAU,
        v: 0.5 + rng() * 1.6,
        c: rng() < 0.25 ? th.accent : rng() < 0.5 ? th.accent2 : '#ffffff',
      });
    }
  }
  return { th, layers, stars };
}

/* ========================================================================== */
/* 自动通关 bot（仅测试钩子 / ?test=1 使用；只产出 move + jump 真输入）         */
/* ========================================================================== */

/**
 * 朝目标点移动的「刹车感知」转向：提前按当前速度估算刹车距离并释放方向，
 * 这样在有网络延迟 / 帧率抖动时也不会冲过开关（压力板只有 80 宽）。
 */
function steerTo(targetX, cx, vx) {
  const d = targetX - cx;
  const ad = Math.abs(d);
  if (ad <= 10) return 0;
  const sgn = d > 0 ? 1 : -1;
  const toward = vx * sgn;
  const stopDist = (toward > 0 ? (toward * toward) / 6400 : 0) + Math.max(0, toward) * 0.12 + 6;
  if (ad <= stopDist) {
    if (ad <= 18 && toward > 25) return -sgn;
    return 0;
  }
  return sgn;
}

function makeClientBot(slot, stage) {
  const PW = R.PLAYER_W;
  const PH = R.PLAYER_H;
  const moving = stage.solids.filter((s) => s.t === 'm');
  const rides = moving.map((m, k) => {
    if (m.kind === 'ferry') {
      const A = m.x - m.dx;
      const B = A + 2 * m.dx + m.w;
      return { mp: k, kind: 'ferry', A, B, w: m.w, waitX: A - 56, exitX: B + 34, loY: m.y, hiY: m.y, state: 0 };
    }
    return {
      mp: k,
      kind: 'elev',
      A: m.x,
      B: m.x + m.w,
      w: m.w,
      waitX: m.x - 56,
      exitX: m.x + m.w + 34,
      loY: m.y + m.dy,
      hiY: m.y - m.dy,
      state: 0,
    };
  });
  const gates = stage.gates.map((g, gi) => {
    const ns = stage.switches[g.sw[0]];
    const fs = stage.switches[g.sw[1]];
    return {
      gi,
      farIdx: g.sw[1],
      nearX: ns.x + ns.w / 2,
      farX: fs.x + fs.w / 2,
      holder: gi % 2 === 0 ? 0 : 1,
      x: g.x,
      w: g.w,
    };
  });
  const exitX = stage.exit.x + stage.exit.w / 2;
  const exitTarget = exitX + (slot === 0 ? -20 : 20); // 两人并排站进出口，不叠在一起
  const staticSolids = stage.solids.filter((s) => s.t !== 'm');
  let jumpHeld = false;
  let jumpTicks = 0;

  function next(snap) {
    const me = snap.players[slot];
    const other = snap.players[1 - slot];
    const out = { dir: 0, jump: false };
    if (!me || !other) return out;
    const cx = me.x + PW / 2;
    const feet = me.y + PH;
    const otherCx = other.x + PW / 2;
    if (me.dead) {
      jumpHeld = false;
      jumpTicks = 0;
      for (const r of rides) if (r.state > 0 && r.state < 5) r.state = 0;
      return out;
    }
    for (const r of rides) {
      if (r.state === 5) continue;
      if (cx > r.exitX) r.state = 5;
    }
    let gate = null;
    for (const g of gates) {
      const selfPast = cx > g.x + g.w + 14;
      const partnerPast = otherCx > g.x + g.w + 14;
      if (g.holder === slot) {
        if (selfPast) continue;
        if (partnerPast && snap.sw[g.farIdx]) gate = { g, mode: 'right', ctrlX: g.x + g.w };
        else gate = { g, mode: 'hold', targetX: g.nearX, ctrlX: g.nearX };
        break;
      }
      if (selfPast && partnerPast) continue;
      gate = { g, mode: 'hold', targetX: g.farX, ctrlX: g.farX };
      break;
    }
    let ride = null;
    for (const r of rides) {
      if (r.state !== 5) {
        ride = r;
        break;
      }
    }
    const activeRide = Boolean(ride && ride.state >= 2 && ride.state <= 4);
    let useGate = Boolean(gate);
    let useRide = Boolean(ride);
    if (activeRide) {
      useGate = false;
      useRide = true;
    } else if (gate && ride) {
      useGate = gate.ctrlX < ride.waitX - 4;
      useRide = !useGate;
    }
    let targetX = exitTarget;
    let manualDir = null;
    let canGapJump = true;
    let canWallJump = true;
    if (useGate) {
      targetX = gate.mode === 'hold' ? gate.targetX : exitTarget;
    } else if (useRide) {
      const r = ride;
      canGapJump = false;
      canWallJump = false;
      const mv = snap.mv[r.mp];
      if (r.state === 0) r.state = 1;
      if (r.state === 1) {
        targetX = r.waitX;
        const flush = r.kind === 'ferry' ? mv[0] <= r.A + 3 : mv[1] >= r.loY - 2.5;
        if (flush && Math.abs(cx - r.waitX) <= 60) r.state = 2;
      } else if (r.state === 2) {
        // 上车：走到浮轨 / 升降台中线偏左的位置停稳（网络延迟时也不会冲过头）
        targetX = r.A + r.w * 0.4;
        if (me.ground === r.mp + 1) r.state = 3;
        else if (r.kind === 'ferry' ? mv[0] > r.A + 12 : mv[1] < r.loY - 12) r.state = 1;
      } else if (r.state === 3) {
        manualDir = 0;
        targetX = null;
        const arrived = r.kind === 'ferry' ? mv[0] + r.w >= r.B - 2.5 : mv[1] <= r.hiY + 7;
        if (arrived) r.state = 4;
      } else if (r.state === 4) {
        manualDir = 1;
        targetX = null;
        if (me.onGround && me.ground === 0 && cx > r.B + 14) r.state = 5;
      }
    }
    let dir;
    if (manualDir != null) dir = manualDir;
    else dir = steerTo(targetX, cx, me.vx);
    // 松跳：至少按住一段时间，避免输入还在路上时看到自己仍在地面就提前松开
    let justReleased = false;
    if (jumpHeld) {
      jumpTicks += 1;
      const airborne = !me.onGround;
      const atApex = airborne && me.vy >= -25;
      const failed = !airborne && jumpTicks >= 20;
      if (atApex || failed || jumpTicks > 80) {
        jumpHeld = false;
        jumpTicks = 0;
        justReleased = true;
      }
    }
    if (!jumpHeld && !justReleased && me.onGround && dir === 1) {
      let want = false;
      for (const h of stage.hazards) {
        if (h.d !== 'up') continue;
        const surface = h.y + h.h;
        if (Math.abs(surface - feet) <= 14 && h.x + h.w > cx + 8 && h.x - cx <= 80) {
          want = true;
          break;
        }
      }
      if (!want && canWallJump) {
        for (const s of staticSolids) {
          const dx = s.x - (cx + PW / 2);
          if (dx <= -2 || dx >= 26) continue;
          const rise = feet - s.y;
          if (rise > 14 && rise <= 140 && s.y + s.h > feet - PH + 2) {
            want = true;
            break;
          }
        }
      }
      if (!want && canGapJump) {
        const sx = cx + 78;
        let hasGround = false;
        for (const s of staticSolids) {
          if (sx >= s.x && sx <= s.x + s.w && s.y >= feet - 4 && s.y <= feet + 10) {
            hasGround = true;
            break;
          }
        }
        if (!hasGround) want = true;
      }
      if (want) {
        jumpHeld = true;
        jumpTicks = 0;
      }
    }
    out.dir = dir;
    out.jump = jumpHeld;
    return out;
  }
  return { next };
}

/* ========================================================================== */
/* 渲染器                                                                     */
/* ========================================================================== */

export default {
  id: 'neon-duo',

  async create(ctx) {
    const stageEl = ctx && ctx.stage;
    if (!stageEl) throw new Error('neon-duo: 缺少 stage');
    const net = (ctx && ctx.net) || {};
    const mySlot = ctx && ctx.mySlot === 1 ? 1 : 0;
    const rawPlayers = Array.isArray(ctx && ctx.players) ? ctx.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && x.slot === slot);
      const nm = p && typeof p.name === 'string' ? p.name.trim() : '';
      return (nm || (slot === 0 ? '玩家一号' : '玩家二号')).slice(0, 12);
    });
    const sendInput = (payload) => {
      try {
        if (typeof net.sendInput === 'function') net.sendInput(payload);
      } catch {
        /* ignore */
      }
    };
    const sfx = (name, opts) => {
      try {
        audio.sfx(name, opts || {});
      } catch {
        /* ignore */
      }
    };
    const unlockAudio = () => {
      try {
        audio.unlock?.();
      } catch {
        /* ignore */
      }
    };
    try {
      audio.startMusic?.('rink');
    } catch {
      /* ignore */
    }

    const params = new URLSearchParams(location.search);
    const autoUrl = params.get('test') === '1' || params.get('neon-duo-auto') === '1';
    const isCoarse =
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      (navigator.maxTouchPoints || 0) > 0;

    /* ------------------------------- DOM ------------------------------- */
    const root = document.createElement('div');
    root.className = 'nd-root is-menu';
    root.innerHTML =
      '<canvas class="nd-canvas" aria-label="霓虹双侠横版关卡"></canvas>' +
      '<div class="nd-touch">' +
      '<button type="button" class="nd-btn nd-btn--left" aria-label="向左移动"><span class="nd-btn__glyph" aria-hidden="true">◀</span></button>' +
      '<button type="button" class="nd-btn nd-btn--right" aria-label="向右移动"><span class="nd-btn__glyph" aria-hidden="true">▶</span></button>' +
      '<button type="button" class="nd-btn nd-btn--jump" aria-label="跳跃（长按跳更高）"><span class="nd-btn__glyph" aria-hidden="true">⤒</span><span class="nd-btn__cap">JUMP</span></button>' +
      '<button type="button" class="nd-btn nd-btn--dash" aria-label="合体冲刺（靠近搭档时，击碎敌人与路障 / 攻击 Boss）"><span class="nd-btn__glyph" aria-hidden="true">»</span><span class="nd-btn__cap">冲刺</span></button>' +
      '<button type="button" class="nd-btn nd-btn--boost" aria-label="搭桥（按住，让搭档踩上头顶借力跳）"><span class="nd-btn__glyph" aria-hidden="true">⤓</span><span class="nd-btn__cap">搭桥</span></button>' +
      '</div>' +
      '<div class="nd-hintbar" aria-hidden="true">A / D 或 ← → 移动 · W / ↑ / 空格 跳跃（长按更高） · S / ↓ 搭桥 · Shift / J 合体冲刺 · 与搭档轮流踩开关过星门</div>' +
      '<div class="nd-rotate" aria-hidden="true">↻ 横屏更爽 · 竖屏也能玩</div>';
    stageEl.appendChild(root);
    if (isCoarse) root.classList.add('is-touch');
    const canvas = root.querySelector('canvas');
    const btnLeft = root.querySelector('.nd-btn--left');
    const btnRight = root.querySelector('.nd-btn--right');
    const btnJump = root.querySelector('.nd-btn--jump');
    const btnDash = root.querySelector('.nd-btn--dash');
    const btnBoost = root.querySelector('.nd-btn--boost');
    const g = canvas.getContext('2d', { alpha: false });
    if (!g) {
      root.remove();
      throw new Error('neon-duo: Canvas 2D 不可用');
    }

    // 长线存档菜单（save-kit 会把 .save-menu / .save-pill 挂到 stage 上）
    const saveMenu = createSaveMenu({
      stage: stageEl,
      net,
      title: '霓虹双侠',
      en: 'NEON DUO',
      accent: '#ff6ad5',
      accent2: '#53f0ff',
      kicker: 'LOCAL SAVE · 本地存档',
      saveLabel: '本地存档',
      tagline: '你在左边拉我一把，我在右边替你挡风。',
      intro: '选一个本地存档位，和搭档接着上次的霓虹夜路。每过一关、到检查点、拾到徽章都会自动存档；下次回来，从还没走完的那一关继续。',
      tips: ['6 段横版关卡', '双人合作', '3 个存档位', '自动存档', '手机横竖屏可玩'],
    });

    /* ---------- Season 2：第二幕「霓虹余烬」入口（注入存档菜单底部） ---------- */
    let ndS2Entry = null;
    function renderAct2Entry() {
      if (!ndS2Entry) return;
      const wrap = ndS2Entry.querySelector('.nd-s2-entry__btns');
      if (!wrap) return;
      const slots = rawSave && Array.isArray(rawSave.slots) ? rawSave.slots : [];
      let html = '';
      for (let s = 1; s <= 3; s += 1) {
        const info = slots.find((x) => x && Number(x.slot) === s);
        const a2 = info && info.act2 ? info.act2 : null;
        const hidden = info && Number.isFinite(Number(info.hidden)) ? Number(info.hidden) : 0;
        let label = '新档进入';
        if (a2 && a2.allClear) label = '已全通 · 可重温';
        else if (a2 && a2.active) label = `第 ${a2.cleared >= 1 ? 8 : 7} 关进行中`;
        else if (info && info.empty === false) label = info.allClear || info.title ? '从第二幕开始' : '新档进入';
        if (info && info.empty === false && hidden > 0) label += ` · 隐藏 ${hidden}/8`;
        html += `<button type="button" class="nd-s2-entry__btn${a2 && a2.allClear ? ' is-done' : ''}" data-nd-act2-slot="${s}"><span class="nd-s2-entry__no">SLOT 0${s}</span><b>第二幕</b><em>${label}</em></button>`;
      }
      wrap.innerHTML = html;
    }
    function ensureAct2Entry() {
      try {
        const foot = stageEl.querySelector('.save-menu__foot');
        if (!foot) return;
        if (!ndS2Entry) {
          ndS2Entry = document.createElement('div');
          ndS2Entry.className = 'nd-s2-entry';
          ndS2Entry.innerHTML = '<p class="nd-s2-entry__kicker"><span>SEASON 2 · 新篇章</span><i aria-hidden="true">✦</i>第二幕「霓虹余烬」</p><p class="nd-s2-entry__desc">2 张新关卡：第 7 关「霓虹夜市」追击、终章第 8 关「天穹之眼」Boss。选一个存档位直接进入（空槽自动建新档；与第一幕共用存档、互不覆盖）。</p><div class="nd-s2-entry__btns" role="group" aria-label="选择进入第二幕的存档位"></div>';
          ndS2Entry.addEventListener('click', (ev) => {
            const btn = ev.target instanceof Element ? ev.target.closest('[data-nd-act2-slot]') : null;
            if (!btn) return;
            ev.preventDefault();
            ev.stopPropagation();
            const slot = Number(btn.getAttribute('data-nd-act2-slot'));
            if (slot >= 1 && slot <= 3) {
              unlockAudio();
              sfx('ui-click', { gain: 0.4 });
              sendInput({ type: 'act2:enter', slot });
            }
          });
        }
        if (ndS2Entry.parentNode !== foot) foot.appendChild(ndS2Entry);
        renderAct2Entry();
      } catch {
        /* 入口渲染失败不影响游戏 */
      }
    }

    /* ------------------------------ 视图 / 状态 ------------------------------ */
    const view = { w: 800, h: 600, dpr: 1 };
    const cam = { x: 520, y: 380, scale: 1, snap: true };
    const playerViews = [0, 1].map((slot) => ({
      slot,
      rx: 120 + slot * 40,
      ry: 596,
      ready: false,
      vx: 0,
      vy: 0,
      face: 1,
      onGround: false,
      dead: false,
      exit: false,
      ground: 0,
      trail: [],
      runPhase: slot * 1.7,
      landT: 0,
      spawnT: 0,
      dustT: 0,
    }));

    let snap = null;
    let rawSave = null;
    let snapSerial = 0;
    let stageDef = null;
    let stageKey = '';
    let knownSr = -1;
    let syncedSr = -1;
    let bg = createBackground('docks');
    let bgTheme = 'docks';
    let over = false;
    let celebrating = false;
    let celebrate = -1;
    let celebrateSpawn = 0;
    let overTitle = '';
    let time = 0;

    let menuVisible = true;
    let lastSaveSig = '';
    let inputReadyAt = 0;
    let sentDir = null;
    let sentJump = null;
    let lastSentAt = 0;
    let saveErrorMsg = '';
    let saveErrorT = 0;
    let banner = null;
    let inputMode = { left: false, right: false, jump: false, boost: false };
    const keys = new Set();

    // 自动通关测试钩子
    let autoplay = autoUrl;
    let bot = null;
    let botKey = '';
    let botAction = null;
    let botSnapSerial = -1;

    // 特效容器
    const parts = []; // 世界坐标粒子
    const floats = []; // 世界坐标 → 屏幕空间浮字
    const sParts = []; // 屏幕坐标彩带 / 烟花
    const deathFx = [];
    let weather = [];
    let weatherKind = null;
    const shake = { x: 0, y: 0, mag: 0 };

    const addShake = (mag) => {
      shake.mag = Math.min(16, Math.max(shake.mag, mag));
    };

    /* ------------------------------- 尺寸 ------------------------------- */
    function resize() {
      const rect = root.getBoundingClientRect();
      const w = Math.max(240, Math.round(rect.width || stageEl.clientWidth || 800));
      const h = Math.max(200, Math.round(rect.height || stageEl.clientHeight || 600));
      let dpr = Math.min(window.devicePixelRatio || 1, 2);
      const maxPixels = 4.4e6;
      if (w * h * dpr * dpr > maxPixels) dpr = Math.sqrt(maxPixels / (w * h));
      dpr = Math.max(1, dpr);
      view.w = w;
      view.h = h;
      view.dpr = dpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      if (weatherKind) {
        weather = initWeather(weatherKind);
      }
    }
    let resizeObs = null;
    if (typeof ResizeObserver === 'function') {
      resizeObs = new ResizeObserver(() => resize());
      resizeObs.observe(root);
    }

    /* ----------------------------- 背景 / 主题 ----------------------------- */
    function applyTheme(themeKey) {
      const key = THEMES[themeKey] ? themeKey : 'docks';
      if (key === bgTheme) return;
      bgTheme = key;
      bg = createBackground(key);
      weatherKind = null;
    }

    function setStageDef(def) {
      if (!def || !Array.isArray(def.solids) || !Array.isArray(def.gates)) return;
      const key = `${def.id}|${def.theme}|${def.w}`;
      const changed = key !== stageKey;
      stageDef = def;
      stageKey = key;
      applyTheme(def.theme);
      if (changed) {
        bot = null;
        botKey = '';
        botAction = null;
        botSnapSerial = -1;
        cam.snap = true;
        for (const v of playerViews) {
          v.ready = false;
          v.trail.length = 0;
        }
        banner = null;
      }
    }

    /* ----------------------------- 天气粒子 ----------------------------- */
    function initWeather(kind) {
      const W = view.w;
      const H = view.h;
      const mkRain = (n, slant, minS, maxS) =>
        Array.from({ length: n }, () => ({
          x: rand(W + 200) - 100,
          y: rand(H),
          len: rand(12, 30),
          spd: rand(minS, maxS),
          a: rand(0.1, 0.32),
          slant,
        }));
      if (kind === 'rain') return mkRain(105, 0.18, 620, 980);
      if (kind === 'storm') return mkRain(92, 0.45, 900, 1500);
      if (kind === 'embers') {
        return Array.from({ length: 46 }, () => ({
          x: rand(W),
          y: rand(H),
          r: rand(1.1, 3.2),
          vy: rand(-74, -26),
          vx: rand(-18, 14),
          ph: rand(TAU),
          a: rand(0.35, 0.9),
          col: Math.random() < 0.35 ? '#ffd27a' : '#ff8a3d',
        }));
      }
      if (kind === 'petals') {
        return Array.from({ length: 30 }, () => ({
          x: rand(W),
          y: rand(H),
          r: rand(2.2, 4.8),
          vx: rand(-28, -8),
          vy: rand(20, 48),
          ph: rand(TAU),
          vr: rand(-2.8, 2.8),
          rot: rand(TAU),
          a: rand(0.35, 0.78),
          col: Math.random() < 0.55 ? '#ffb6c8' : '#ffd9a0',
        }));
      }
      return Array.from({ length: 42 }, () => ({
        x: rand(W),
        y: rand(H),
        r: rand(0.9, 2.3),
        vy: rand(-24, -7),
        vx: rand(-9, 9),
        ph: rand(TAU),
        a: rand(0.3, 0.85),
        col: Math.random() < 0.5 ? '#9defff' : '#ffb0ec',
      }));
    }

    function ensureWeather() {
      const kind = bg.th.weather;
      if (weatherKind === kind) return;
      weatherKind = kind;
      weather = initWeather(kind);
    }

    function updateWeather(dt) {
      if (weatherKind !== bg.th.weather) {
        weatherKind = bg.th.weather;
        weather = initWeather(weatherKind);
      }
      const W = view.w;
      const H = view.h;
      for (const p of weather) {
        if (weatherKind === 'rain' || weatherKind === 'storm') {
          p.y += p.spd * dt;
          p.x += p.spd * p.slant * dt;
          if (p.y > H + 30) {
            p.y = -30 - Math.random() * 40;
            p.x = Math.random() * (W + 160) - 40;
          }
          if (p.x < -80) p.x += W + 160;
        } else if (weatherKind === 'embers') {
          p.y += p.vy * dt;
          p.x += p.vx * dt + Math.sin(time * 1.7 + p.ph) * 16 * dt;
          if (p.y < -12) {
            p.y = H + 12;
            p.x = Math.random() * W;
          }
        } else if (weatherKind === 'petals') {
          p.y += (p.vy + Math.sin(time * 1.3 + p.ph) * 14) * dt;
          p.x += (p.vx + Math.sin(time * 0.9 + p.ph) * 26) * dt;
          p.rot += p.vr * dt;
          if (p.y > H + 20) {
            p.y = -20;
            p.x = Math.random() * W;
          } else if (p.y < -40) {
            p.y = H + 10;
          }
          if (p.x < -20) p.x = W + 10;
        } else {
          p.y += p.vy * dt;
          p.x += p.vx * dt + Math.sin(time + p.ph) * 8 * dt;
          if (p.y < -12) {
            p.y = H + 12;
            p.x = Math.random() * W;
          }
        }
      }
    }

    /* ----------------------------- 粒子 / 浮字 ----------------------------- */
    function spawnPart(p) {
      if (parts.length < 460) parts.push(p);
    }

    function spawnDust(x, y, dir, n) {
      for (let i = 0; i < n; i += 1) {
        spawnPart({
          kind: 'dust',
          x: x + rand(-5, 5),
          y: y - rand(0, 5),
          vx: -dir * rand(14, 48) + rand(-14, 14),
          vy: -rand(6, 34),
          life: rand(0.3, 0.55),
          max: 0.55,
          size: rand(2.4, 6.5),
          color: '#cfe0ff',
          alpha: 0.32,
          grav: -18,
          drag: 2.2,
        });
      }
    }

    function burst(x, y, n, colors, opt = {}) {
      const speed = opt.speed ?? 170;
      for (let i = 0; i < n; i += 1) {
        const a = rand(0, TAU);
        const s = rand(speed * 0.25, speed);
        spawnPart({
          kind: opt.kind || 'dot',
          x: x + rand(-4, 4),
          y: y + rand(-4, 4),
          vx: Math.cos(a) * s,
          vy: Math.sin(a) * s - (opt.up ?? 0),
          life: rand(0.35, 0.8) * (opt.life ?? 1),
          max: 0.8 * (opt.life ?? 1),
          size: rand(1.8, 4) * (opt.size ?? 1),
          color: colors[Math.floor(Math.random() * colors.length)],
          alpha: 0.95,
          grav: opt.grav ?? 380,
          drag: opt.drag ?? 1.8,
          rot: rand(TAU),
          vr: rand(-9, 9),
        });
      }
    }

    function ringFx(x, y, color, r0 = 10, grow = 46, life = 0.5) {
      spawnPart({ kind: 'ring', x, y, vx: 0, vy: 0, life, max: life, size: r0, grow, color, alpha: 0.85, grav: 0, drag: 0 });
    }

    function floatText(x, y, text, color, size = 14) {
      if (floats.length > 14) floats.shift();
      floats.push({ x, y, text, color: color || CREAM, size, life: 1.3, max: 1.3 });
    }

    function updateParticles(dt) {
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const p = parts[i];
        p.life -= dt;
        if (p.life <= 0) {
          parts.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += (p.grav || 0) * dt;
        if (p.drag) {
          const k = Math.max(0, 1 - p.drag * dt);
          p.vx *= k;
          p.vy *= k;
        }
        if (p.vr) p.rot += p.vr * dt;
      }
      for (let i = floats.length - 1; i >= 0; i -= 1) {
        const f = floats[i];
        f.life -= dt;
        f.y -= 30 * dt;
        if (f.life <= 0) floats.splice(i, 1);
      }
      for (let i = sParts.length - 1; i >= 0; i -= 1) {
        const p = sParts[i];
        p.life -= dt;
        if (p.life <= 0) {
          sParts.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += (p.grav || 0) * dt;
        p.vx *= Math.max(0, 1 - (p.drag || 0.6) * dt);
        p.rot += p.vr * dt;
      }
      for (let i = deathFx.length - 1; i >= 0; i -= 1) {
        deathFx[i].t += dt;
        if (deathFx[i].t > 0.75) deathFx.splice(i, 1);
      }
      if (shake.mag > 0.05) {
        const decay = Math.exp(-10 * dt);
        shake.mag *= decay;
        shake.x = (Math.random() * 2 - 1) * shake.mag;
        shake.y = (Math.random() * 2 - 1) * shake.mag;
      } else {
        shake.mag = 0;
        shake.x = 0;
        shake.y = 0;
      }
    }

    function spawnScreenConfetti(n, burstAll) {
      const W = view.w;
      const H = view.h;
      const cols = [P_COLORS[0].base, P_COLORS[1].base, bg.th.accent, bg.th.accent2, bg.th.warm, '#ffffff', '#ffe08a'];
      for (let i = 0; i < n; i += 1) {
        const fromTop = !burstAll || Math.random() < 0.55;
        sParts.push({
          kind: 'confetti',
          x: fromTop ? rand(W) : W * 0.5 + rand(-90, 90),
          y: fromTop ? rand(-H * 0.4, 0) : H * 0.45 + rand(-40, 40),
          vx: fromTop ? rand(-40, 40) : rand(-260, 260),
          vy: fromTop ? rand(90, 240) : rand(-330, -90),
          rot: rand(TAU),
          vr: rand(-9, 9),
          w: rand(5, 11),
          h: rand(3, 6),
          color: cols[Math.floor(Math.random() * cols.length)],
          life: rand(1.8, 3.4),
          max: 3.4,
          grav: fromTop ? 70 : 420,
          drag: fromTop ? 0.4 : 1.2,
        });
      }
    }

    function spawnFirework() {
      const W = view.w;
      const H = view.h;
      const x = rand(W * 0.14, W * 0.86);
      const y = rand(H * 0.14, H * 0.46);
      const cols = [bg.th.accent, bg.th.accent2, bg.th.warm, P_COLORS[0].base, P_COLORS[1].base, '#ffffff'];
      const col = cols[Math.floor(Math.random() * cols.length)];
      const hue = cols[Math.floor(Math.random() * cols.length)];
      const n = 26;
      for (let i = 0; i < n; i += 1) {
        const a = (i / n) * TAU + rand(-0.08, 0.08);
        const s = rand(110, 240);
        sParts.push({
          kind: 'fw',
          x,
          y,
          vx: Math.cos(a) * s,
          vy: Math.sin(a) * s,
          rot: 0,
          vr: 0,
          w: rand(2.2, 3.6),
          h: 0,
          color: i % 3 === 0 ? hue : col,
          life: rand(0.7, 1.15),
          max: 1.15,
          grav: 210,
          drag: 1.5,
        });
      }
      sfx('explode', { gain: 0.22, rate: 1.3 });
    }

    /* ----------------------------- 读档菜单同步 ----------------------------- */
    function applySave(save) {
      if (!save || typeof save !== 'object') return;
      rawSave = save;
      const sig = JSON.stringify(save);
      if (sig === lastSaveSig) return;
      lastSaveSig = sig;
      saveMenu.update(save);
      if (save.status === 'menu') ensureAct2Entry();
      const isMenu = save.status === 'menu';
      if (isMenu !== menuVisible) {
        menuVisible = isMenu;
        root.classList.toggle('is-menu', isMenu);
        if (!isMenu) {
          sentDir = null;
          sentJump = null;
          inputReadyAt = performance.now() + 180;
        } else {
          for (const k of ['left', 'right', 'jump']) {
            inputMode[k] = false;
            root.querySelector(`.nd-btn--${k}`)?.classList.remove('is-down');
          }
          flushInput(true);
        }
      }
    }

    /* ------------------------------- 输入 ------------------------------- */
    const KEY_LEFT = new Set(['ArrowLeft', 'KeyA']);
    const KEY_RIGHT = new Set(['ArrowRight', 'KeyD']);
    const KEY_JUMP = new Set(['ArrowUp', 'KeyW', 'Space']);
    const KEY_BOOST = new Set(['ArrowDown', 'KeyS']);
    const KEY_DASH = new Set(['ShiftLeft', 'ShiftRight', 'KeyJ']);
    const GAME_KEYS = new Set([...KEY_LEFT, ...KEY_RIGHT, ...KEY_JUMP, ...KEY_BOOST, ...KEY_DASH]);

    function modalOpen() {
      const m = document.getElementById('modal');
      return Boolean(m && !m.hidden);
    }

    function resetHumanInput() {
      keys.clear();
      for (const k of ['left', 'right', 'jump', 'boost']) {
        inputMode[k] = false;
        root.querySelector(`.nd-btn--${k}`)?.classList.remove('is-down');
      }
    }

    function readHuman() {
      const left = keys.has('ArrowLeft') || keys.has('KeyA') || inputMode.left;
      const right = keys.has('ArrowRight') || keys.has('KeyD') || inputMode.right;
      const jump = keys.has('ArrowUp') || keys.has('KeyW') || keys.has('Space') || inputMode.jump;
      const boost = keys.has('ArrowDown') || keys.has('KeyS') || inputMode.boost;
      return { dir: (right ? 1 : 0) - (left ? 1 : 0), jump, boost };
    }

    let sentBoost = null;
    let sentDash = false;
    function flushInput(force = false) {
      const now = performance.now();
      let desired = { dir: 0, jump: false, boost: false, dash: false };
      if (!menuVisible && !over && snap && snap.phase === 'playing' && now >= inputReadyAt) {
        desired = autoplay && botAction ? botAction : readHuman();
      }
      if (force) {
        sentDir = null;
        sentJump = null;
        sentBoost = null;
        sentDash = false;
      }
      if (desired.dir !== sentDir) {
        sentDir = desired.dir;
        lastSentAt = now;
        sendInput({ type: 'move', dir: desired.dir });
      }
      if (desired.jump !== sentJump) {
        sentJump = desired.jump;
        lastSentAt = now;
        sendInput({ type: 'jump', down: desired.jump });
      }
      if ((desired.boost === true) !== (sentBoost === true)) {
        sentBoost = desired.boost === true;
        lastSentAt = now;
        sendInput({ type: 'boost', down: desired.boost === true });
      }
      const wantDash = desired.dash === true;
      if (wantDash && !sentDash) {
        sentDash = true;
        lastSentAt = now;
        sendInput({ type: 'dash' });
      } else if (!wantDash) {
        sentDash = false;
      }
      if ((desired.dir !== 0 || desired.jump) && now - lastSentAt > 480) {
        lastSentAt = now;
        sendInput({ type: 'move', dir: desired.dir });
        sendInput({ type: 'jump', down: desired.jump });
      }
    }

    function enableTouch() {
      if (!root.classList.contains('is-touch')) root.classList.add('is-touch');
    }

    function onKeyDown(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!GAME_KEYS.has(e.code)) return;
      const t = e.target;
      if (t instanceof Element) {
        if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
        if (t.closest('.save-menu')) return;
      }
      if (modalOpen() || menuVisible || over) return;
      if (e.repeat && keys.has(e.code)) {
        e.preventDefault();
        return;
      }
      unlockAudio();
      if (KEY_DASH.has(e.code)) {
        e.preventDefault();
        if (!e.repeat) sendInput({ type: 'dash' });
        return;
      }
      keys.add(e.code);
      e.preventDefault();
      flushInput();
    }

    function onKeyUp(e) {
      if (!GAME_KEYS.has(e.code)) return;
      keys.delete(e.code);
      if (t_insideForm(e.target)) return;
      flushInput();
    }

    function t_insideForm(t) {
      return t instanceof Element && Boolean(t.closest('input, textarea, select, [contenteditable="true"], .save-menu'));
    }

    function onWindowBlur() {
      keys.clear();
      for (const k of ['left', 'right', 'jump', 'boost']) {
        inputMode[k] = false;
        root.querySelector(`.nd-btn--${k}`)?.classList.remove('is-down');
      }
      flushInput(true);
    }

    function bindTouchButton(btn, key) {
      const down = (e) => {
        if (menuVisible || over) return;
        e.preventDefault();
        unlockAudio();
        enableTouch();
        try {
          btn.setPointerCapture?.(e.pointerId);
        } catch {
          /* ignore */
        }
        inputMode[key] = true;
        btn.classList.add('is-down');
        flushInput();
      };
      const up = (e) => {
        if (e) e.preventDefault();
        inputMode[key] = false;
        btn.classList.remove('is-down');
        flushInput();
      };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('lostpointercapture', up);
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    bindTouchButton(btnLeft, 'left');
    bindTouchButton(btnRight, 'right');
    bindTouchButton(btnJump, 'jump');
    if (btnBoost) bindTouchButton(btnBoost, 'boost');
    if (btnDash) {
      const dashDown = (e) => {
        if (menuVisible || over) return;
        e.preventDefault();
        e.stopPropagation();
        unlockAudio();
        enableTouch();
        btnDash.classList.add('is-down');
        sendInput({ type: 'dash' });
        setTimeout(() => btnDash.classList.remove('is-down'), 130);
      };
      btnDash.addEventListener('pointerdown', dashDown);
      btnDash.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    function onRootPointerDown(e) {
      unlockAudio();
      if (e.pointerType === 'touch') enableTouch();
    }

    /* ------------------------------- 视觉计算 ------------------------------- */
    const w2s = (wx, wy) => ({
      x: (wx - cam.x) * cam.scale + view.w / 2 + shake.x,
      y: (wy - cam.y) * cam.scale + view.h / 2 + shake.y,
    });

    function softBlobS(g2, x, y, rx, ry, color) {
      if (!(rx > 0) || !(ry > 0)) return;
      g2.save();
      g2.translate(x, y);
      g2.scale(1, ry / rx);
      const gr = g2.createRadialGradient(0, 0, 0, 0, 0, rx);
      gr.addColorStop(0, color);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g2.fillStyle = gr;
      g2.beginPath();
      g2.arc(0, 0, rx, 0, TAU);
      g2.fill();
      g2.restore();
    }

    /* ----------------------------- 背景绘制（屏幕空间） ----------------------------- */
    function drawAurora(now) {
      const W = view.w;
      const H = view.h;
      g.save();
      g.globalCompositeOperation = 'lighter';
      for (let k = 0; k < 3; k += 1) {
        const baseY = H * (0.14 + k * 0.07);
        const amp = H * (0.05 + k * 0.015);
        const grad = g.createLinearGradient(0, baseY - amp * 2, 0, baseY + H * 0.3);
        grad.addColorStop(0, 'rgba(120,255,220,0)');
        grad.addColorStop(0.25, k === 1 ? 'rgba(255,150,230,0.16)' : 'rgba(120,240,255,0.18)');
        grad.addColorStop(0.6, 'rgba(120,150,255,0.07)');
        grad.addColorStop(1, 'rgba(120,150,255,0)');
        g.fillStyle = grad;
        g.beginPath();
        const shift = now * (0.12 + k * 0.05) + k * 2.1;
        g.moveTo(0, 0);
        for (let x = 0; x <= W; x += 22) {
          const yy = baseY + Math.sin(x * 0.0032 + shift) * amp + Math.sin(x * 0.008 + shift * 1.7) * amp * 0.4;
          g.lineTo(x, yy);
        }
        g.lineTo(W, 0);
        g.closePath();
        g.fill();
      }
      g.restore();
    }

    function drawLightning(now) {
      const W = view.w;
      const H = view.h;
      const cycle = 6.4;
      const t = (now * 0.001) % cycle;
      if (t > 0.16) return;
      const idx = Math.floor(now / 1000 / cycle);
      const rng = mulberry32(1234 + idx * 7717);
      const x0 = W * (0.12 + rng() * 0.76);
      const alpha = 1 - t / 0.16;
      g.save();
      g.globalAlpha = alpha;
      g.fillStyle = 'rgba(190,255,220,0.08)';
      g.fillRect(0, 0, W, H);
      g.strokeStyle = 'rgba(220,255,235,0.9)';
      g.shadowColor = '#b6ff5c';
      g.shadowBlur = 22;
      g.lineWidth = 2.6;
      g.beginPath();
      let x = x0;
      let y = H * 0.04;
      g.moveTo(x, y);
      for (let i = 0; i < 7; i += 1) {
        x += (rng() - 0.5) * 60;
        y += (H * 0.3 + rng() * H * 0.3) / 7;
        g.lineTo(x, y);
        if (rng() < 0.4) {
          g.lineTo(x + (rng() - 0.5) * 80, y + 12);
          g.moveTo(x, y);
        }
      }
      g.stroke();
      g.restore();
    }

    function drawBackground(now) {
      const W = view.w;
      const H = view.h;
      const th = bg.th;
      const sky = th.sky;
      const grd = g.createLinearGradient(0, 0, 0, H);
      grd.addColorStop(0, sky[0]);
      grd.addColorStop(0.55, sky[1]);
      grd.addColorStop(1, sky[2]);
      g.fillStyle = grd;
      g.fillRect(0, 0, W, H);

      // 星星
      for (const st of bg.stars) {
        const a = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(now * st.v + st.ph));
        g.globalAlpha = a * 0.85;
        g.fillStyle = st.c;
        const px = st.x * W - (cam.x - 500) * 0.008 * cam.scale;
        g.fillRect(((px % W) + W) % W, st.y * H, st.s, st.s);
      }
      g.globalAlpha = 1;

      // 月亮 / 天体
      const moon = th.moon;
      if (moon) {
        const mx = W * moon.x - (cam.x - 500) * 0.012 * cam.scale;
        const my = H * moon.y - (cam.y - 360) * 0.05 * cam.scale;
        const mr = Math.min(W, H) * moon.r * 1.12;
        softBlobS(g, mx, my, mr * 3.4, mr * 3.4, moon.halo);
        const mg = g.createRadialGradient(mx - mr * 0.3, my - mr * 0.32, mr * 0.08, mx, my, mr);
        mg.addColorStop(0, moon.c1);
        mg.addColorStop(0.72, moon.c2);
        mg.addColorStop(1, hexA(moon.c2, 0.82));
        g.fillStyle = mg;
        g.beginPath();
        g.arc(mx, my, mr, 0, TAU);
        g.fill();
        // 月面纹理
        const cr = mulberry32(77);
        g.save();
        g.beginPath();
        g.arc(mx, my, mr * 0.96, 0, TAU);
        g.clip();
        for (let i = 0; i < 6; i += 1) {
          const cx = mx + (cr() - 0.5) * mr * 1.3;
          const cy = my + (cr() - 0.5) * mr * 1.3;
          const rr2 = mr * (0.05 + cr() * 0.12);
          g.fillStyle = 'rgba(120,90,170,0.12)';
          g.beginPath();
          g.arc(cx, cy, rr2, 0, TAU);
          g.fill();
        }
        g.restore();
      }
      if (bg.themeKey === 'sky' || th.key === 'sky') drawAurora(now);

      // 地平线光晕
      const hg = g.createLinearGradient(0, H * 0.48, 0, H);
      hg.addColorStop(0, 'rgba(0,0,0,0)');
      hg.addColorStop(1, hexA(th.glow, 0.3));
      g.fillStyle = hg;
      g.fillRect(0, H * 0.48, W, H * 0.52);

      // 视差层
      ensureWeather();
      const cover = Math.max(W / BG_W, H / BG_H) * 1.16;
      const dw = BG_W * cover;
      const dh = BG_H * cover;
      for (const layer of bg.layers) {
        const shiftX = cam.x * layer.factor * cam.scale;
        let offX = -(shiftX % dw);
        if (offX > 0) offX -= dw;
        const vy = (H - dh) / 2 + clamp((360 - cam.y) * layer.factor * 0.34 * cam.scale, -H * 0.07, H * 0.07);
        g.drawImage(layer.c, offX, vy, dw, dh);
        g.drawImage(layer.c, offX + dw, vy, dw, dh);
      }

      if (th.key === 'tower') drawLightning(now);
      if (th.key === 'tunnel') {
        const pulse = 0.5 + 0.5 * Math.sin(now * 1.8);
        g.fillStyle = `rgba(255,96,28,${0.035 + 0.03 * pulse})`;
        g.fillRect(0, 0, W, H);
      }
      if (th.key === 'sky') {
        const pulse = 0.5 + 0.5 * Math.sin(now * 0.8);
        softBlobS(g, W * 0.5, H * 0.1, W * 0.55, H * 0.3, hexA(th.accent, 0.06 + pulse * 0.04));
      }
    }

    /* ----------------------------- 关卡（世界空间） ----------------------------- */
    function drawAbyss(now) {
      if (!stageDef) return;
      const a = bg.th.abyss;
      const top = a.top;
      const halfW = view.w / (2 * cam.scale) + 90;
      const x0 = cam.x - halfW;
      const x1 = cam.x + halfW;
      const bottom = cam.y + view.h / (2 * cam.scale) + 80;
      if (bottom <= top) return;
      g.save();
      g.beginPath();
      g.rect(x0, top, x1 - x0, bottom - top);
      g.clip();
      const gr = g.createLinearGradient(0, top, 0, top + 300);
      if (a.style === 'water') {
        gr.addColorStop(0, 'rgba(12,44,88,0.55)');
        gr.addColorStop(0.3, 'rgba(6,25,58,0.95)');
        gr.addColorStop(1, '#020a1c');
      } else if (a.style === 'lava') {
        gr.addColorStop(0, 'rgba(62,16,6,0.32)');
        gr.addColorStop(0.45, 'rgba(120,34,10,0.86)');
        gr.addColorStop(1, '#ff6a22');
      } else if (a.style === 'cloud') {
        gr.addColorStop(0, 'rgba(70,90,200,0.1)');
        gr.addColorStop(0.42, 'rgba(40,54,140,0.66)');
        gr.addColorStop(1, 'rgba(6,10,40,0.95)');
      } else {
        gr.addColorStop(0, 'rgba(4,20,26,0.2)');
        gr.addColorStop(0.5, 'rgba(4,22,28,0.8)');
        gr.addColorStop(1, 'rgba(1,8,12,0.98)');
      }
      g.fillStyle = gr;
      g.fillRect(x0, top, x1 - x0, bottom - top);
      const span = x1 - x0 + 200;
      if (a.style === 'water') {
        for (let k = 0; k < 5; k += 1) {
          const yb = top + 24 + k * 26;
          g.beginPath();
          for (let x = x0; x <= x1; x += 26) {
            const yy = yb + Math.sin(x * 0.012 + now * (0.9 + k * 0.25) + k * 1.7) * 5;
            if (x === x0) g.moveTo(x, yy);
            else g.lineTo(x, yy);
          }
          g.strokeStyle = hexA(k % 2 ? bg.th.accent2 : bg.th.accent, 0.3 - k * 0.035);
          g.lineWidth = 2.2;
          g.stroke();
        }
        for (let k = 0; k < 8; k += 1) {
          const gx = x0 + ((k * 197.3 + now * 12) % span);
          softBlob(g, gx, top + 58 + (k % 3) * 32, 84, 12, hexA(k % 2 ? bg.th.accent2 : bg.th.accent, 0.2));
        }
      } else if (a.style === 'lava') {
        for (let k = 0; k < 8; k += 1) {
          const gx = x0 + ((k * 231.7 + now * 9) % span);
          softBlob(g, gx, top + 40 + (k % 3) * 28, 120, 24, 'rgba(255,140,40,0.34)');
          g.fillStyle = 'rgba(20,6,3,0.72)';
          g.beginPath();
          g.ellipse(gx + 40 * Math.sin(now * 0.6 + k), top + 82 + (k % 4) * 18, 46, 9, 0, 0, TAU);
          g.fill();
        }
        for (let k = 0; k < 12; k += 1) {
          const gx = x0 + ((k * 143.9 + now * 26) % span);
          softBlob(g, gx, top + 120 + (k % 5) * 20, 60, 24, 'rgba(255,200,90,0.28)');
        }
      } else if (a.style === 'cloud') {
        for (let k = 0; k < 12; k += 1) {
          const gx = x0 + ((k * 163.7 + now * 8) % span) - 60;
          softBlob(g, gx, top + 40 + (k % 4) * 30, 150, 36, k % 2 ? 'rgba(170,190,255,0.3)' : 'rgba(110,130,240,0.3)');
        }
      } else {
        for (let k = 0; k < 10; k += 1) {
          const gx = x0 + ((k * 173.3 + now * 10) % span) - 40;
          softBlob(g, gx, top + 50 + (k % 4) * 28, 150, 34, k % 2 ? 'rgba(30,110,110,0.28)' : 'rgba(16,70,84,0.35)');
        }
      }
      g.restore();
    }

    function drawGroundBlock(s, th) {
      const d = th.ground;
      const visH = Math.min(s.h, 160);
      const grd = g.createLinearGradient(0, s.y, 0, s.y + visH);
      grd.addColorStop(0, d.lip);
      grd.addColorStop(0.1, d.face);
      grd.addColorStop(1, d.face2);
      g.fillStyle = grd;
      g.fillRect(s.x, s.y, s.w, s.h);
      g.save();
      g.beginPath();
      g.rect(s.x, s.y, s.w, s.h);
      g.clip();
      g.strokeStyle = 'rgba(255,255,255,0.045)';
      g.lineWidth = 2;
      for (let x = Math.ceil(s.x / 86) * 86; x < s.x + s.w; x += 86) {
        g.beginPath();
        g.moveTo(x, s.y + 16);
        g.lineTo(x, s.y + Math.min(s.h, 128));
        g.stroke();
      }
      g.fillStyle = hexA(th.accent, 0.16);
      g.fillRect(s.x, s.y + 15, s.w, 2);
      for (let x = Math.floor(s.x / 150) * 150 + 46; x < s.x + s.w - 8; x += 150) {
        g.fillStyle = hexA(th.warm, 0.5);
        g.fillRect(x, s.y + 28, 10, 3);
      }
      if (th.key === 'tunnel') {
        for (let x = Math.floor(s.x / 22) * 22; x < s.x + s.w; x += 22) {
          g.fillStyle = hexA('#ffb23d', 0.32);
          g.beginPath();
          g.moveTo(x, s.y + 13);
          g.lineTo(x + 10, s.y + 5);
          g.lineTo(x + 20, s.y + 5);
          g.lineTo(x + 10, s.y + 13);
          g.closePath();
          g.fill();
        }
      }
      g.restore();
      g.save();
      g.shadowColor = th.accent;
      g.shadowBlur = 16;
      g.fillStyle = th.accent;
      g.fillRect(s.x, s.y - 2.5, s.w, 3.5);
      g.restore();
      g.fillStyle = 'rgba(255,255,255,0.35)';
      g.fillRect(s.x + 2, s.y - 0.5, Math.max(0, s.w - 4), 1);
    }

    function drawStone(s, th) {
      const d = th.ground;
      const grd = g.createLinearGradient(0, s.y, 0, s.y + s.h);
      grd.addColorStop(0, d.lip);
      grd.addColorStop(1, d.face2);
      g.fillStyle = grd;
      rr(g, s.x, s.y, s.w, s.h, 4);
      g.fill();
      g.fillStyle = hexA(th.accent2, 0.22);
      g.fillRect(s.x + 4, s.y + s.h - 5, s.w - 8, 2);
      for (let x = s.x + 18; x < s.x + s.w - 8; x += 44) {
        g.fillStyle = 'rgba(255,255,255,0.16)';
        g.beginPath();
        g.arc(x, s.y + s.h * 0.55, 2, 0, TAU);
        g.fill();
      }
      g.save();
      g.shadowColor = th.accent;
      g.shadowBlur = 13;
      g.fillStyle = th.accent;
      g.fillRect(s.x + 2, s.y - 1.5, s.w - 4, 3.2);
      g.restore();
      g.strokeStyle = hexA(th.accent2, 0.4);
      g.lineWidth = 1.8;
      g.beginPath();
      g.moveTo(s.x + 3, s.y + s.h - 1.5);
      g.lineTo(s.x + s.w - 3, s.y + s.h - 1.5);
      g.stroke();
    }

    function drawLedge(s, th) {
      const y = s.y;
      const x = s.x;
      const w = s.w;
      const h = s.h;
      g.save();
      g.strokeStyle = hexA(th.accent, 0.28);
      g.lineWidth = 2;
      for (let bx = x + 22; bx < x + w - 12; bx += 56) {
        g.beginPath();
        g.moveTo(bx, y + h);
        g.lineTo(bx, y + h + 15);
        g.stroke();
        g.fillStyle = hexA(th.accent, 0.55);
        g.beginPath();
        g.arc(bx, y + h + 17.5, 2.4, 0, TAU);
        g.fill();
      }
      const grd = g.createLinearGradient(0, y, 0, y + h);
      grd.addColorStop(0, th.ground.lip);
      grd.addColorStop(0.4, th.ground.face);
      grd.addColorStop(1, th.ground.face2);
      g.fillStyle = grd;
      rr(g, x, y, w, h, 7);
      g.fill();
      g.save();
      g.shadowColor = th.accent;
      g.shadowBlur = 14;
      g.fillStyle = th.accent;
      rr(g, x + 1.5, y - 1.5, w - 3, 3.6, 2);
      g.fill();
      g.restore();
      g.strokeStyle = hexA(th.accent2, 0.55);
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(x + 9, y + h - 3.2);
      g.lineTo(x + w - 9, y + h - 3.2);
      g.stroke();
      g.restore();
    }

    function drawMover(s, x, y, th, now) {
      const w = s.w;
      const h = s.h;
      g.save();
      softBlob(g, x + w / 2, y + h + 18, w * 0.72, 26, hexA(th.accent, 0.32));
      if (s.kind === 'ferry') {
        const grd = g.createLinearGradient(0, y, 0, y + h);
        grd.addColorStop(0, th.ground.lip);
        grd.addColorStop(0.5, th.ground.face);
        grd.addColorStop(1, '#050812');
        g.fillStyle = grd;
        rr(g, x, y, w, h + 6, 9);
        g.fill();
        g.save();
        g.shadowColor = th.accent;
        g.shadowBlur = 16;
        g.fillStyle = th.accent;
        rr(g, x + 2, y - 1.5, w - 4, 3.8, 2);
        g.fill();
        g.restore();
        for (let i = 0; i < 5; i += 1) {
          const lx = x + w * 0.16 + (i * w * 0.68) / 4;
          g.fillStyle = hexA(th.warm, i === 2 ? 0.95 : 0.62);
          rr(g, lx - 5, y + h * 0.34, 10, 6, 2);
          g.fill();
        }
        g.fillStyle = hexA(th.accent2, 0.72);
        g.fillRect(x + 9, y + h + 1.5, w - 18, 2.2);
        softBlob(g, x + w * 0.22, y + h + 13, 27, 10, hexA(th.accent, 0.6));
        softBlob(g, x + w * 0.78, y + h + 13, 27, 10, hexA(th.accent, 0.6));
      } else {
        const grd = g.createLinearGradient(0, y, 0, y + h);
        grd.addColorStop(0, th.ground.lip);
        grd.addColorStop(1, '#050812');
        g.fillStyle = grd;
        rr(g, x, y, w, h, 6);
        g.fill();
        g.save();
        g.shadowColor = th.accent;
        g.shadowBlur = 16;
        g.fillStyle = th.accent;
        rr(g, x + 2, y - 1.5, w - 4, 3.8, 2);
        g.fill();
        g.restore();
        g.strokeStyle = hexA(th.accent2, 0.82);
        g.lineWidth = 2.4;
        g.lineCap = 'round';
        for (let i = 0; i < 2; i += 1) {
          const cy = y + 10 + i * 5.5;
          g.beginPath();
          g.moveTo(x + w * 0.34, cy + 3);
          g.lineTo(x + w * 0.5, cy - 2);
          g.lineTo(x + w * 0.66, cy + 3);
          g.stroke();
        }
        softBlob(g, x + w / 2, y + h + 16, w * 0.66, 22, hexA(th.accent, 0.5));
        g.strokeStyle = hexA(th.accent, 0.16);
        g.lineWidth = 2;
        g.setLineDash([5, 9]);
        g.beginPath();
        g.moveTo(x + 10, y + h + 8);
        g.lineTo(x + 10, y + h + 130);
        g.moveTo(x + w - 10, y + h + 8);
        g.lineTo(x + w - 10, y + h + 130);
        g.stroke();
        g.setLineDash([]);
      }
      g.save();
      g.fillStyle = th.warm;
      g.shadowColor = th.warm;
      g.shadowBlur = 10;
      g.beginPath();
      g.arc(x + 8, y + h * 0.5, 2.2, 0, TAU);
      g.fill();
      g.beginPath();
      g.arc(x + w - 8, y + h * 0.5, 2.2, 0, TAU);
      g.fill();
      g.restore();
      g.restore();
    }

    function drawSwitch(s, on, th, now) {
      const cx = s.x + s.w / 2;
      const y = s.y;
      g.save();
      if (on) {
        const lg = g.createLinearGradient(0, y - 74, 0, y - 8);
        lg.addColorStop(0, 'rgba(0,0,0,0)');
        lg.addColorStop(1, hexA(th.accent, 0.42));
        g.fillStyle = lg;
        g.fillRect(s.x + 10, y - 76, s.w - 20, 66);
        const pulse = 0.5 + 0.5 * Math.sin(now * 6 + s.x * 0.05);
        g.strokeStyle = hexA(th.accent, 0.35 + 0.3 * pulse);
        g.lineWidth = 2;
        g.beginPath();
        g.ellipse(cx, y - 5, s.w * 0.42 + pulse * 6, 4 + pulse * 2.4, 0, 0, TAU);
        g.stroke();
      }
      const grd = g.createLinearGradient(0, y - 10, 0, y + 4);
      if (on) {
        grd.addColorStop(0, th.accent);
        grd.addColorStop(1, '#0c2a2c');
      } else {
        grd.addColorStop(0, '#2b2350');
        grd.addColorStop(1, '#0c0a1e');
      }
      g.save();
      if (on) {
        g.shadowColor = th.accent;
        g.shadowBlur = 18;
      }
      g.fillStyle = grd;
      rr(g, s.x, y - 9, s.w, 12, 5);
      g.fill();
      g.restore();
      g.strokeStyle = on ? '#eaffff' : hexA(th.accent2, 0.55);
      g.lineWidth = 1.8;
      rr(g, s.x, y - 9, s.w, 12, 5);
      g.stroke();
      g.fillStyle = on ? '#062024' : hexA(th.accent2, 0.8);
      g.beginPath();
      g.moveTo(cx, y - 7.5);
      g.lineTo(cx + 4.2, y - 3.2);
      g.lineTo(cx, y + 0.6);
      g.lineTo(cx - 4.2, y - 3.2);
      g.closePath();
      g.fill();
      g.font = `800 9px ${FONT_CN}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = on ? th.accent : hexA(CREAM, 0.62);
      g.fillText(on ? '已踩住' : '踩住', cx, y - 22);
      g.restore();
    }

    function drawGate(gate, open, th, now) {
      const x = gate.x;
      const w = gate.w;
      const top = gate.y;
      const base = gate.base;
      g.save();
      // 顶部发射器 / 底座
      const capGrd = g.createLinearGradient(0, top - 12, 0, top + 6);
      capGrd.addColorStop(0, '#26305a');
      capGrd.addColorStop(1, '#080b1a');
      g.fillStyle = capGrd;
      rr(g, x - 13, top - 12, w + 26, 17, 6);
      g.fill();
      g.strokeStyle = open ? th.accent : hexA(th.accent2, 0.85);
      g.lineWidth = 1.8;
      rr(g, x - 13, top - 12, w + 26, 17, 6);
      g.stroke();
      g.fillStyle = '#080b18';
      rr(g, x - 10, base - 7, w + 20, 11, 4);
      g.fill();

      if (!open) {
        const grd = g.createLinearGradient(0, top, 0, base);
        grd.addColorStop(0, hexA(th.accent2, 0.4));
        grd.addColorStop(0.5, hexA(th.accent2, 0.14));
        grd.addColorStop(1, hexA(th.accent2, 0.42));
        g.fillStyle = grd;
        g.fillRect(x, top + 4, w, base - top - 8);
        g.save();
        g.beginPath();
        g.rect(x, top + 4, w, base - top - 8);
        g.clip();
        for (let yy = top + 4 + ((now * 90) % 26); yy < base; yy += 26) {
          g.fillStyle = hexA('#ffd6f2', 0.2);
          g.fillRect(x, yy, w, 2.4);
        }
        for (let i = 0; i < 4; i += 1) {
          g.fillStyle = hexA(th.accent2, 0.14);
          g.fillRect(x + 4 + i * 5, top, 2.4, base - top);
        }
        g.restore();
        g.save();
        g.shadowColor = th.accent2;
        g.shadowBlur = 16;
        g.fillStyle = hexA(th.accent2, 0.95);
        g.fillRect(x, top + 4, 3, base - top - 8);
        g.fillRect(x + w - 3, top + 4, 3, base - top - 8);
        g.restore();
        g.save();
        g.font = `900 14px ${FONT_CN}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.shadowColor = th.accent2;
        g.shadowBlur = 10;
        g.fillStyle = '#ffe2f4';
        g.fillText('星', x + w / 2, top + 52);
        g.fillText('门', x + w / 2, top + 70);
        g.restore();
        g.save();
        g.fillStyle = th.accent2;
        g.shadowColor = th.accent2;
        g.shadowBlur = 14;
        g.beginPath();
        g.moveTo(x + w / 2, top + base * 0.0 + 150);
        g.lineTo(x + w / 2 + 7, top + 160);
        g.lineTo(x + w / 2, top + 170);
        g.lineTo(x + w / 2 - 7, top + 160);
        g.closePath();
        g.fill();
        g.restore();
      } else {
        g.save();
        g.shadowColor = th.accent;
        g.shadowBlur = 14;
        g.fillStyle = th.accent;
        g.fillRect(x - 2, top + 5, 4, 26);
        g.fillRect(x + w - 2, top + 5, 4, 26);
        g.restore();
        const a = 0.22 + 0.16 * Math.sin(now * 4);
        g.fillStyle = hexA(th.accent, a);
        g.fillRect(x + w / 2 - 1.6, top + 10, 3.2, base - top - 16);
        g.strokeStyle = hexA(th.accent, 0.62);
        g.lineWidth = 2.4;
        g.lineCap = 'round';
        for (let i = 0; i < 3; i += 1) {
          const yy = top + 96 + i * 26;
          g.beginPath();
          g.moveTo(x + w / 2 - 7, yy);
          g.lineTo(x + w / 2 + 4, yy + 9);
          g.lineTo(x + w / 2 - 7, yy + 18);
          g.stroke();
        }
      }
      // 顶部指示灯
      g.save();
      g.fillStyle = open ? th.accent : th.accent2;
      g.shadowColor = open ? th.accent : th.accent2;
      g.shadowBlur = 12;
      g.beginPath();
      g.arc(x + w / 2, top - 4, 3.2, 0, TAU);
      g.fill();
      g.restore();
      g.restore();
    }

    function drawCheckpoint(cp, idx, active, current, th, now) {
      const x = cp.x;
      const y = cp.y;
      const topY = y - 74;
      g.save();
      g.strokeStyle = active ? hexA(th.accent, 0.62) : 'rgba(150,170,235,0.2)';
      g.lineWidth = 2;
      g.beginPath();
      g.ellipse(x, y, 23, 5.2, 0, 0, TAU);
      g.stroke();
      g.strokeStyle = active ? '#e6fdff' : 'rgba(140,160,220,0.5)';
      g.lineWidth = 3;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(x, y - 2);
      g.lineTo(x, topY + 10);
      g.stroke();
      const bob = Math.sin(now * 2 + idx * 1.3) * 2;
      if (active) {
        const lg = g.createLinearGradient(0, topY - 24, 0, y);
        lg.addColorStop(0, hexA(th.accent, 0.2));
        lg.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = lg;
        g.beginPath();
        g.moveTo(x - 8, topY + bob);
        g.lineTo(x + 8, topY + bob);
        g.lineTo(x + 27, y);
        g.lineTo(x - 27, y);
        g.closePath();
        g.fill();
        softBlob(g, x, topY + bob, 44, 44, hexA(th.accent, 0.32));
        g.save();
        g.shadowColor = th.accent;
        g.shadowBlur = 18;
        g.fillStyle = th.accent;
        g.beginPath();
        g.moveTo(x, topY - 13 + bob);
        g.lineTo(x + 9.5, topY + bob);
        g.lineTo(x, topY + 13 + bob);
        g.lineTo(x - 9.5, topY + bob);
        g.closePath();
        g.fill();
        g.restore();
        g.fillStyle = '#ffffff';
        g.beginPath();
        g.arc(x, topY + bob, 3.2, 0, TAU);
        g.fill();
        if (current) {
          const pulse = 0.5 + 0.5 * Math.sin(now * 4 + idx);
          g.strokeStyle = hexA(th.accent, 0.22 + 0.38 * pulse);
          g.lineWidth = 2;
          g.beginPath();
          g.ellipse(x, y, 26 + pulse * 8, 6 + pulse * 2.4, 0, 0, TAU);
          g.stroke();
        }
      } else {
        g.fillStyle = 'rgba(128,148,208,0.5)';
        g.beginPath();
        g.moveTo(x, topY - 8 + bob);
        g.lineTo(x + 6, topY + bob);
        g.lineTo(x, topY + 8 + bob);
        g.lineTo(x - 6, topY + bob);
        g.closePath();
        g.fill();
      }
      g.restore();
    }

    function drawBadge(b, i, th, now) {
      const x = b.x;
      const bob = Math.sin(now * 2.4 + i * 1.7) * 5;
      const y = b.y + bob;
      g.save();
      softBlob(g, x, y, 36, 36, hexA(th.warm, 0.32));
      g.translate(x, y);
      g.rotate(Math.sin(now * 1.4 + i) * 0.24);
      g.strokeStyle = hexA(th.warm, 0.34);
      g.lineWidth = 2;
      for (let k = 0; k < 4; k += 1) {
        const a = now * 0.8 + (k * Math.PI) / 2;
        g.beginPath();
        g.moveTo(Math.cos(a) * 17, Math.sin(a) * 17);
        g.lineTo(Math.cos(a) * 26, Math.sin(a) * 26);
        g.stroke();
      }
      g.save();
      g.shadowColor = th.warm;
      g.shadowBlur = 16;
      const grd = g.createLinearGradient(0, -15, 0, 15);
      grd.addColorStop(0, '#fff6d8');
      grd.addColorStop(0.5, th.warm);
      grd.addColorStop(1, th.accent2);
      g.fillStyle = grd;
      g.beginPath();
      g.moveTo(0, -15);
      g.lineTo(11, 0);
      g.lineTo(0, 15);
      g.lineTo(-11, 0);
      g.closePath();
      g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.82)';
      g.lineWidth = 1.6;
      g.stroke();
      g.restore();
      g.fillStyle = '#fff9e8';
      g.beginPath();
      for (let k = 0; k < 8; k += 1) {
        const a = -Math.PI / 2 + (k * Math.PI) / 4;
        const rr2 = k % 2 ? 2.6 : 6.2;
        const px = Math.cos(a) * rr2;
        const py = Math.sin(a) * rr2;
        if (k === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.closePath();
      g.fill();
      g.restore();
    }

    function drawExit(ex, th, now) {
      const x = ex.x;
      const w = ex.w;
      const y = ex.y;
      const h = ex.h;
      const cx = x + w / 2;
      const ps = snap && Array.isArray(snap.players) ? snap.players : [];
      const anyExit = ps.some((p) => p && p.exit);
      const bothExit = ps.length === 2 && ps.every((p) => p && p.exit);
      softBlob(g, cx, y, w * 1.3, 30, hexA(th.accent, bothExit ? 0.52 : 0.28));
      const grd = g.createLinearGradient(0, y - h, 0, y);
      grd.addColorStop(0, hexA(th.accent2, 0.34));
      grd.addColorStop(0.5, hexA(th.accent, 0.26));
      grd.addColorStop(1, hexA(th.accent, 0.52));
      g.fillStyle = grd;
      g.beginPath();
      g.moveTo(x + 8, y);
      g.lineTo(x + 8, y - h + 26);
      g.quadraticCurveTo(cx, y - h - 36, x + w - 8, y - h + 26);
      g.lineTo(x + w - 8, y);
      g.closePath();
      g.fill();
      for (let k = 0; k < 12; k += 1) {
        const px = x + 14 + ((k * 37 + now * 14) % Math.max(20, w - 28));
        const py = y - 20 - ((k * 29 + now * 22) % Math.max(30, h - 36));
        g.fillStyle = `rgba(255,255,255,${0.22 + 0.4 * (0.5 + 0.5 * Math.sin(now * 3 + k))})`;
        g.fillRect(px, py, 2, 2);
      }
      g.save();
      g.shadowColor = th.accent;
      g.shadowBlur = 16;
      g.strokeStyle = '#eaffff';
      g.lineWidth = 5;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(x + 6, y);
      g.lineTo(x + 6, y - h + 22);
      g.quadraticCurveTo(cx, y - h - 42, x + w - 6, y - h + 22);
      g.lineTo(x + w - 6, y);
      g.stroke();
      g.restore();
      for (let i = 0; i < 2; i += 1) {
        const px = cx + (i === 0 ? -w * 0.22 : w * 0.22);
        const on = Boolean(ps[i] && ps[i].exit);
        g.save();
        if (on) {
          g.shadowColor = P_COLORS[i].base;
          g.shadowBlur = 16;
        }
        g.strokeStyle = on ? P_COLORS[i].light : 'rgba(255,255,255,0.34)';
        g.lineWidth = 3;
        g.beginPath();
        g.arc(px, y - h * 0.48, 11, 0, TAU);
        g.stroke();
        g.fillStyle = on ? P_COLORS[i].base : 'rgba(255,255,255,0.15)';
        g.beginPath();
        g.arc(px, y - h * 0.48, 4.6, 0, TAU);
        g.fill();
        g.restore();
      }
      let signY = y - h - 72;
      if (signY < 16) signY = y - h + 26;
      g.save();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `900 17px ${FONT_CN}`;
      g.shadowColor = th.accent;
      g.shadowBlur = 12;
      g.fillStyle = bothExit ? '#ffffff' : th.accent;
      g.fillText('双星门', cx, signY);
      g.font = `800 9px ${FONT_EN}`;
      g.shadowBlur = 6;
      g.fillStyle = th.warm;
      g.globalAlpha = 0.92;
      g.fillText(bothExit ? 'BOTH IN · GO!' : anyExit ? 'WAITING FOR PARTNER' : 'BOTH IN · 两人到齐', cx, signY + 19);
      g.restore();
      g.save();
      g.shadowColor = th.accent;
      g.shadowBlur = 20;
      g.fillStyle = th.accent;
      rr(g, x - 4, y - 4, w + 8, 5, 2.5);
      g.fill();
      g.restore();
    }

    function drawParticlesWorld() {
      g.save();
      g.globalCompositeOperation = 'lighter';
      for (const p of parts) {
        const a = clamp(p.life / p.max, 0, 1) * (p.alpha ?? 1);
        if (p.kind === 'dust') {
          g.globalCompositeOperation = 'source-over';
          g.globalAlpha = a;
          g.fillStyle = p.color;
          g.beginPath();
          g.arc(p.x, p.y, p.size * (1.1 - a * 0.4), 0, TAU);
          g.fill();
          g.globalCompositeOperation = 'lighter';
          continue;
        }
        g.globalAlpha = a;
        if (p.kind === 'ring') {
          const t = 1 - p.life / p.max;
          g.strokeStyle = p.color;
          g.lineWidth = 2.6 * (1 - t * 0.6);
          g.beginPath();
          g.arc(p.x, p.y, p.size + p.grow * easeOutCubic(t), 0, TAU);
          g.stroke();
          continue;
        }
        g.fillStyle = p.color;
        if (p.kind === 'shard') {
          g.save();
          g.translate(p.x, p.y);
          g.rotate(p.rot || 0);
          g.fillRect(-p.size, -p.size * 0.42, p.size * 2, p.size * 0.84);
          g.restore();
        } else {
          g.beginPath();
          g.arc(p.x, p.y, p.size * (0.5 + 0.5 * a), 0, TAU);
          g.fill();
        }
      }
      g.restore();
      g.globalAlpha = 1;
    }

    function drawDeathFx() {
      for (const fx of deathFx) {
        const p = fx.t / 0.75;
        if (p >= 1) continue;
        const col = P_COLORS[fx.slot].base;
        g.save();
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = (1 - p) * 0.9;
        g.strokeStyle = col;
        g.lineWidth = 3 * (1 - p * 0.5);
        g.beginPath();
        g.arc(fx.x, fx.y, 8 + easeOutCubic(p) * 46, 0, TAU);
        g.stroke();
        g.strokeStyle = P_COLORS[fx.slot].light;
        g.lineWidth = 2;
        for (let i = 0; i < 6; i += 1) {
          const a = (i / 6) * TAU + fx.slot;
          g.beginPath();
          g.moveTo(fx.x + Math.cos(a) * (6 + p * 20), fx.y + Math.sin(a) * (6 + p * 20));
          g.lineTo(fx.x + Math.cos(a) * (14 + p * 40), fx.y + Math.sin(a) * (14 + p * 40));
          g.stroke();
        }
        g.restore();
      }
    }

    function drawKnight(slot, v, now) {
      const col = P_COLORS[slot];
      const cx = v.rx + R.PLAYER_W / 2;
      const feet = v.ry + R.PLAYER_H;
      const moving = Math.abs(v.vx) > 25 && v.onGround;
      const speedK = clamp(Math.abs(v.vx) / R.RUN_SPEED, 0, 1);
      const air = !v.onGround;
      const rising = air && v.vy < -40;
      const falling = air && v.vy > 80;
      const run = v.runPhase;
      const idle = Math.sin(now * 2.1 + slot * 1.7);
      const bob = air ? 0 : moving ? Math.abs(Math.sin(run)) * 2.2 * speedK : idle * 1.1;
      const squash = v.landT > 0 ? 1 - Math.min(0.24, v.landT * 1.7) : 1;
      const stretch = rising ? 1.07 : 1;
      const lean = clamp(v.vx / R.RUN_SPEED, -1, 1) * (air ? 0.1 : 0.06);

      // 地面投影
      g.save();
      g.fillStyle = `rgba(0,0,0,${v.onGround ? 0.34 : 0.15})`;
      g.beginPath();
      g.ellipse(cx, feet + 2, 18, 5, 0, 0, TAU);
      g.fill();
      g.restore();
      softBlob(g, cx, feet - 20, 36, 36, hexA(col.base, 0.17));

      // 拖尾
      if (v.trail.length > 3) {
        g.save();
        g.globalCompositeOperation = 'lighter';
        g.lineCap = 'round';
        for (let i = 1; i < v.trail.length; i += 1) {
          const a = i / v.trail.length;
          g.strokeStyle = hexA(col.base, a * 0.28);
          g.lineWidth = 1 + a * 6;
          g.beginPath();
          g.moveTo(v.trail[i - 1].x, v.trail[i - 1].y - 18);
          g.lineTo(v.trail[i].x, v.trail[i].y - 18);
          g.stroke();
        }
        g.restore();
      }

      g.save();
      g.translate(cx, feet - bob);
      g.rotate(lean);
      g.scale(v.face * (1 + (1 - squash) * 0.55), squash * stretch);

      // P1 背后短刃
      if (slot === 0) {
        g.save();
        g.lineCap = 'round';
        g.shadowColor = col.base;
        g.shadowBlur = 10;
        g.strokeStyle = col.light;
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(-16, -28);
        g.lineTo(-25, -8);
        g.stroke();
        g.strokeStyle = col.deep;
        g.lineWidth = 5;
        g.beginPath();
        g.moveTo(-12, -37);
        g.lineTo(-17, -28);
        g.stroke();
        g.restore();
      }

      // 后臂
      const armSwing = air ? (rising ? -1 : 1) : moving ? Math.sin(run + Math.PI) : idle * 0.3;
      g.strokeStyle = col.deep;
      g.lineWidth = 5;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(-7, -32);
      g.lineTo(-11 - armSwing * 3, -24 + (rising ? -6 : 0));
      g.stroke();

      // 飘带 / 围巾
      const sway = Math.sin(now * 6.2 + slot * 1.3) * 4 + (air ? (falling ? -9 : 5) : 0);
      const trailLen = 34 + speedK * 14 + (air ? 8 : 0);
      g.save();
      g.lineCap = 'round';
      g.shadowColor = col.base;
      g.shadowBlur = 10;
      for (let k = 0; k < 2; k += 1) {
        const scGrad = g.createLinearGradient(2, -38, -trailLen, -24);
        scGrad.addColorStop(0, col.light);
        scGrad.addColorStop(0.45, col.hot);
        scGrad.addColorStop(1, hexA(col.base, 0.15));
        g.strokeStyle = scGrad;
        g.lineWidth = k === 0 ? 6.5 : 4;
        g.beginPath();
        g.moveTo(2, -38 + k * 3);
        g.bezierCurveTo(-10, -40 + k * 4 + sway * 0.4, -22, -30 - sway * 0.8 + k * 3, -trailLen + k * 4, -27 - sway * 1.5 + k * 6);
        g.stroke();
      }
      g.restore();

      // 双腿
      const legF = moving ? Math.sin(run) * 6.5 * speedK : air ? (rising ? -5 : 4) : 0;
      const legB = moving ? Math.sin(run + Math.PI) * 6.5 * speedK : air ? (rising ? 3 : -4) : 0;
      const liftF = air ? (rising ? 6 : 2) : moving ? Math.max(0, Math.cos(run)) * 3.2 * speedK : 0;
      const liftB = air ? 1 : moving ? Math.max(0, -Math.cos(run)) * 3.2 * speedK : 0;
      for (const [hx, sw, lf] of [
        [-5, legB, liftB],
        [5, legF, liftF],
      ]) {
        g.save();
        g.translate(hx + sw * 0.55, -10 - lf);
        g.fillStyle = col.deep;
        rr(g, -3.3, 0, 6.6, 11, 3.2);
        g.fill();
        g.fillStyle = col.base;
        rr(g, -3.3, 7.2, 6.6, 4, 2);
        g.fill();
        g.fillStyle = col.light;
        rr(g, -3.3, 10.2, 6.6, 1.6, 0.8);
        g.fill();
        g.restore();
      }

      // 斗篷身体
      const bodyGrad = g.createLinearGradient(0, -42, 0, -4);
      bodyGrad.addColorStop(0, col.hot);
      bodyGrad.addColorStop(0.45, col.base);
      bodyGrad.addColorStop(1, col.deep);
      g.save();
      g.shadowColor = col.base;
      g.shadowBlur = 16;
      g.fillStyle = bodyGrad;
      g.beginPath();
      g.moveTo(-9, -37);
      g.quadraticCurveTo(-16, -26, -14.5, -10);
      g.quadraticCurveTo(-10, -3.5, 0, -4.5);
      g.quadraticCurveTo(10, -3.5, 14.5, -10);
      g.quadraticCurveTo(16, -26, 9, -37);
      g.quadraticCurveTo(0, -43, -9, -37);
      g.closePath();
      g.fill();
      g.restore();
      g.strokeStyle = col.light;
      g.lineWidth = 1.6;
      g.globalAlpha = 0.8;
      g.beginPath();
      g.moveTo(-9, -37);
      g.quadraticCurveTo(-16, -26, -14.5, -10);
      g.lineTo(-10.5, -7.5);
      g.moveTo(9, -37);
      g.quadraticCurveTo(16, -26, 14.5, -10);
      g.lineTo(10.5, -7.5);
      g.stroke();
      g.globalAlpha = 1;
      // 腰带
      g.fillStyle = '#0b0818';
      rr(g, -12.5, -21, 25, 3.6, 1.6);
      g.fill();
      g.fillStyle = col.light;
      rr(g, -2.6, -22, 5.2, 5.6, 1.6);
      g.fill();
      g.fillStyle = col.base;
      g.beginPath();
      g.moveTo(0, -21);
      g.lineTo(1.6, -19.2);
      g.lineTo(0, -17.4);
      g.lineTo(-1.6, -19.2);
      g.closePath();
      g.fill();

      // 前臂
      g.strokeStyle = col.base;
      g.lineWidth = 5.2;
      g.lineCap = 'round';
      g.beginPath();
      if (air) {
        g.moveTo(8, -33);
        g.lineTo(13, rising ? -42 : -36);
      } else {
        g.moveTo(8, -33);
        g.lineTo(12 + armSwing * 3.5, -25 + armSwing * 1.5);
      }
      g.stroke();
      g.fillStyle = col.light;
      if (air) {
        g.beginPath();
        g.arc(13.5, rising ? -43 : -37, 2.4, 0, TAU);
        g.fill();
      } else {
        g.beginPath();
        g.arc(12.5 + armSwing * 3.5, -24.5 + armSwing * 1.5, 2.3, 0, TAU);
        g.fill();
      }

      // 头部 / 兜帽
      const headY = -45.5 + (air ? -1 : moving ? Math.sin(run * 2) * 0.6 : idle * 0.5);
      g.save();
      g.translate(0.8, headY);
      g.fillStyle = col.base;
      g.shadowColor = col.base;
      g.shadowBlur = 12;
      g.beginPath();
      g.arc(0, 0, 9.4, 0, TAU);
      g.fill();
      g.shadowBlur = 0;
      if (slot === 0) {
        g.fillStyle = col.hot;
        g.beginPath();
        g.moveTo(-8, -3);
        g.quadraticCurveTo(-14, -14, -3, -11.5);
        g.quadraticCurveTo(3, -10, 4, -4);
        g.closePath();
        g.fill();
        g.strokeStyle = col.light;
        g.lineWidth = 1.8;
        g.beginPath();
        g.arc(-6.5, -10.5, 3.2, 0.4, Math.PI * 1.5);
        g.stroke();
      } else {
        g.fillStyle = col.hot;
        g.beginPath();
        g.arc(-2.5, -10.5, 4.6, 0, TAU);
        g.fill();
        g.fillStyle = col.light;
        g.beginPath();
        g.arc(6.5, -8.5, 2.4, 0, TAU);
        g.fill();
      }
      g.fillStyle = '#090714';
      rr(g, -5.6, -3.8, 14.4, 7, 3.4);
      g.fill();
      g.save();
      g.shadowColor = col.light;
      g.shadowBlur = 9;
      g.fillStyle = col.light;
      const blink = (now + slot * 1.7) % 3.8 < 0.14 ? 0.35 : 1;
      g.fillRect(0.4, -1.3, 3.6 * blink, 2.6);
      g.fillRect(-4, -1.3, 2.8 * blink, 2.6);
      g.restore();
      if (slot === 1) {
        const ly = -31 + Math.sin(now * 3.1) * 1.6;
        g.fillStyle = col.light;
        g.shadowColor = col.light;
        g.shadowBlur = 10;
        g.beginPath();
        g.arc(13, ly, 3.2, 0, TAU);
        g.fill();
      }
      g.restore();

      // P2 提灯
      if (slot === 1) {
        const lx = 12;
        const ly = -30 + Math.sin(now * 3.1) * 1.6;
        softBlob(g, lx, ly, 12, 12, hexA(col.light, 0.4));
        g.save();
        g.shadowColor = col.light;
        g.shadowBlur = 10;
        g.fillStyle = col.light;
        g.beginPath();
        g.arc(lx, ly, 3, 0, TAU);
        g.fill();
        g.restore();
      }
      g.restore();
    }

    function drawPlayer(slot, now) {
      const v = playerViews[slot];
      if (v.dead) return;
      if (v.exit) {
        const col = P_COLORS[slot];
        const cx = v.rx + R.PLAYER_W / 2;
        const feet = v.ry + R.PLAYER_H;
        const pulse = 0.5 + 0.5 * Math.sin(now * 5 + slot);
        g.save();
        g.strokeStyle = hexA(col.base, 0.35 + 0.35 * pulse);
        g.lineWidth = 2.2;
        g.beginPath();
        g.ellipse(cx, feet, 22 + pulse * 6, 6 + pulse * 2, 0, 0, TAU);
        g.stroke();
        g.restore();
      }
      const alpha = v.spawnT > 0 ? clamp(1 - v.spawnT / 0.45, 0, 1) * 0.8 + 0.2 : 1;
      g.save();
      g.globalAlpha = alpha;
      drawKnight(slot, v, now);
      g.restore();
    }

    /* ----------------------------- Season 2：第二幕场景绘制 ----------------------------- */
    function drawSecretBadge(b, i, th, now) {
      const x = b.x;
      const bob = Math.sin(now * 2.2 + i * 1.9) * 6;
      const y = b.y + bob;
      g.save();
      softBlob(g, x, y, 44, 44, hexA('#ffe08a', 0.34));
      g.translate(x, y);
      g.rotate(Math.sin(now * 1.2 + i) * 0.28);
      g.strokeStyle = hexA('#ffe08a', 0.5);
      g.lineWidth = 1.8;
      g.setLineDash([5, 5]);
      g.beginPath();
      g.arc(0, 0, 25, 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.save();
      g.shadowColor = '#ffe08a';
      g.shadowBlur = 18;
      const grd = g.createLinearGradient(0, -17, 0, 17);
      grd.addColorStop(0, '#fffbe8');
      grd.addColorStop(0.45, '#ffe08a');
      grd.addColorStop(1, '#8b7bff');
      g.fillStyle = grd;
      g.beginPath();
      g.moveTo(0, -17);
      g.lineTo(13, 0);
      g.lineTo(0, 17);
      g.lineTo(-13, 0);
      g.closePath();
      g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.9)';
      g.lineWidth = 1.6;
      g.stroke();
      g.restore();
      g.fillStyle = '#2a1758';
      g.font = `900 13px ${FONT_EN}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('?', 0, 1);
      g.restore();
    }

    function drawBarrier(b, th, now) {
      const x = b.x;
      const y = b.y;
      const w = b.w;
      const h = b.h;
      g.save();
      softBlob(g, x + w / 2, y + h / 2, w * 1.3, h * 0.62, hexA(th.accent2, 0.2));
      // 外框
      g.fillStyle = 'rgba(10,6,26,0.9)';
      rr(g, x, y, w, h, 12);
      g.fill();
      g.strokeStyle = hexA(th.accent2, 0.75);
      g.lineWidth = 2.4;
      g.stroke();
      // 能量条
      for (let i = 0; i < 6; i += 1) {
        const segY = y + 14 + i * ((h - 28) / 6);
        const glow = 0.35 + 0.25 * Math.sin(now * 3 + i * 0.9);
        const grd = g.createLinearGradient(x + 8, 0, x + w - 8, 0);
        grd.addColorStop(0, hexA(th.accent2, 0.25));
        grd.addColorStop(0.5, hexA(th.accent2, glow + 0.3));
        grd.addColorStop(1, hexA(th.accent, 0.2));
        g.fillStyle = grd;
        rr(g, x + 9, segY, w - 18, 12, 4);
        g.fill();
        g.strokeStyle = hexA('#fff', 0.18);
        g.lineWidth = 1;
        g.stroke();
      }
      // 裂缝纹（可破坏提示）
      g.strokeStyle = hexA(th.warm, 0.75);
      g.lineWidth = 1.8;
      g.beginPath();
      g.moveTo(x + w * 0.5, y + 20);
      g.lineTo(x + w * 0.34, y + h * 0.32);
      g.lineTo(x + w * 0.62, y + h * 0.48);
      g.lineTo(x + w * 0.4, y + h * 0.66);
      g.lineTo(x + w * 0.58, y + h - 20);
      g.stroke();
      // 顶部提示
      g.fillStyle = hexA(th.warm, 0.9);
      g.font = `900 10px ${FONT_CN}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('合体冲刺', x + w / 2, y - 12);
      g.restore();
    }

    function drawEnemy(e, th, now) {
      if (!e || !e.alive) return;
      g.save();
      if (e.type === 'walker') {
        const x = e.x;
        const y = e.y;
        softBlob(g, x, y - 16, 40, 22, hexA('#ff5c8a', 0.24));
        // 履带
        g.fillStyle = '#140c2a';
        rr(g, x - 23, y - 10, 46, 12, 6);
        g.fill();
        g.strokeStyle = hexA('#ff5c8a', 0.65);
        g.lineWidth = 1.4;
        g.stroke();
        for (let k = 0; k < 4; k += 1) {
          g.fillStyle = hexA('#ffd98a', 0.5);
          g.beginPath();
          g.arc(x - 15 + k * 10 + Math.sin(now * 7 + k) * 1.6, y - 4, 2.2, 0, TAU);
          g.fill();
        }
        // 身体
        const grd = g.createLinearGradient(x, y - 40, x, y - 10);
        grd.addColorStop(0, '#3a2258');
        grd.addColorStop(1, '#150a2e');
        g.fillStyle = grd;
        rr(g, x - 20, y - 38, 40, 28, 9);
        g.fill();
        g.strokeStyle = hexA('#ff5c8a', 0.85);
        g.lineWidth = 2;
        g.stroke();
        // 独眼
        const scan = Math.sin(now * 2.6 + e.i) * 5;
        g.fillStyle = '#ffd0e4';
        g.shadowColor = '#ff5c8a';
        g.shadowBlur = 12;
        g.beginPath();
        g.ellipse(x + scan, y - 25, 8, 6, 0, 0, TAU);
        g.fill();
        g.shadowBlur = 0;
        g.fillStyle = '#2a0a22';
        g.beginPath();
        g.arc(x + scan, y - 25, 3, 0, TAU);
        g.fill();
        // 天线
        g.strokeStyle = hexA('#ff8fc0', 0.8);
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(x + 10, y - 38);
        g.lineTo(x + 15, y - 48);
        g.stroke();
        g.fillStyle = '#ff5c8a';
        g.beginPath();
        g.arc(x + 15, y - 49, 2.6 + 0.8 * Math.sin(now * 8 + e.i), 0, TAU);
        g.fill();
      } else if (e.type === 'turret') {
        const x = e.x;
        const y = e.y;
        softBlob(g, x, y - 20, 44, 26, hexA('#ffb347', 0.22));
        // 底座
        g.fillStyle = '#1a1030';
        g.beginPath();
        g.moveTo(x - 24, y);
        g.lineTo(x - 16, y - 16);
        g.lineTo(x + 16, y - 16);
        g.lineTo(x + 24, y);
        g.closePath();
        g.fill();
        g.strokeStyle = hexA('#ffb347', 0.75);
        g.lineWidth = 2;
        g.stroke();
        // 炮身
        g.fillStyle = '#2a1846';
        rr(g, x - 14, y - 40, 28, 26, 8);
        g.fill();
        g.strokeStyle = hexA('#ffb347', 0.85);
        g.lineWidth = 2;
        g.stroke();
        // 炮管（朝左）
        g.fillStyle = '#120a26';
        rr(g, x - 34, y - 34, 24, 11, 5);
        g.fill();
        g.strokeStyle = hexA('#ffd98a', 0.7);
        g.lineWidth = 1.4;
        g.stroke();
        const charge = 0.5 + 0.5 * Math.sin(now * 5.2 + e.i * 1.3);
        g.fillStyle = hexA('#ffd98a', 0.5 + 0.5 * charge);
        g.shadowColor = '#ffb347';
        g.shadowBlur = 14;
        g.beginPath();
        g.arc(x - 34, y - 28.5, 3.4 + charge * 1.6, 0, TAU);
        g.fill();
        g.shadowBlur = 0;
        // 指示灯
        g.fillStyle = charge > 0.6 ? '#ff5c6a' : '#8be9ff';
        g.beginPath();
        g.arc(x + 6, y - 27, 3, 0, TAU);
        g.fill();
      } else if (e.type === 'drone') {
        const x = e.x;
        const y = e.y;
        softBlob(g, x, y, 36, 30, hexA('#8be9ff', 0.24));
        // 旋翼
        const spin = Math.sin(now * 22 + e.i * 2);
        g.strokeStyle = hexA('#bff6ff', 0.7);
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(x - 28 - spin * 5, y - 12);
        g.lineTo(x - 8, y - 12);
        g.moveTo(x + 8, y - 12);
        g.lineTo(x + 28 + spin * 5, y - 12);
        g.stroke();
        // 机身
        const grd = g.createLinearGradient(x, y - 18, x, y + 18);
        grd.addColorStop(0, '#2a4a7a');
        grd.addColorStop(1, '#0e1236');
        g.fillStyle = grd;
        g.beginPath();
        g.ellipse(x, y, 16, 14, 0, 0, TAU);
        g.fill();
        g.strokeStyle = hexA('#8be9ff', 0.85);
        g.lineWidth = 2;
        g.stroke();
        // 眼
        g.fillStyle = '#ffd0ec';
        g.shadowColor = '#ff6ad5';
        g.shadowBlur = 12;
        g.beginPath();
        g.arc(x, y, 6.5, 0, TAU);
        g.fill();
        g.shadowBlur = 0;
        g.fillStyle = '#240a2a';
        g.beginPath();
        g.arc(x + Math.sin(now * 2) * 2, y, 2.8, 0, TAU);
        g.fill();
      }
      g.restore();
    }

    function drawBoss(b, th, now) {
      if (!b) return;
      const x = b.x;
      const y = b.y;
      g.save();
      if (b.defeated) {
        // 击破后的余辉
        softBlob(g, x, y, 90, 70, hexA(th.warm, 0.14));
        for (let k = 0; k < 5; k += 1) {
          const a = now * 0.6 + k * 1.26;
          g.fillStyle = hexA(th.warm, 0.35 + 0.2 * Math.sin(now * 2 + k));
          g.beginPath();
          g.arc(x + Math.cos(a) * (36 + k * 8), y + Math.sin(a * 1.3) * 30, 2.4, 0, TAU);
          g.fill();
        }
        g.restore();
        return;
      }
      const hurt = 1 - clamp(b.hp / Math.max(1, b.maxHp), 0, 1);
      softBlob(g, x, y, 150, 130, hexA(hurt > 0.66 ? '#ff5c6a' : th.accent2, 0.24 + hurt * 0.12));
      // 外环
      g.save();
      g.translate(x, y);
      g.rotate(now * 0.35);
      g.strokeStyle = hexA(th.accent, 0.55);
      g.lineWidth = 3;
      g.setLineDash([18, 12]);
      g.beginPath();
      g.arc(0, 0, 62, 0, TAU);
      g.stroke();
      g.setLineDash([]);
      g.strokeStyle = hexA(th.accent2, 0.55);
      g.lineWidth = 2;
      g.beginPath();
      g.arc(0, 0, 52, 0.4, 2.4);
      g.stroke();
      g.beginPath();
      g.arc(0, 0, 52, 3.5, 5.5);
      g.stroke();
      g.restore();
      // 巨像本体（巨眼）
      const grd = g.createRadialGradient(x - 14, y - 16, 6, x, y, 46);
      grd.addColorStop(0, '#5a3a9a');
      grd.addColorStop(0.55, '#2a1650');
      grd.addColorStop(1, '#0c0626');
      g.fillStyle = grd;
      g.beginPath();
      g.ellipse(x, y, 44, 40, 0, 0, TAU);
      g.fill();
      g.strokeStyle = hurt > 0.66 ? '#ff8a9a' : hexA(th.accent, 0.9);
      g.lineWidth = 3;
      g.stroke();
      // 眼睛
      const blink = Math.sin(now * 1.3) > 0.94 ? 0.2 : 1;
      g.fillStyle = '#fff6da';
      g.shadowColor = hurt > 0.66 ? '#ff5c6a' : '#ffd98a';
      g.shadowBlur = 22;
      g.beginPath();
      g.ellipse(x, y, 27, 18 * blink, 0, 0, TAU);
      g.fill();
      g.shadowBlur = 0;
      g.fillStyle = hurt > 0.66 ? '#ff3c5c' : '#7a2aa8';
      g.beginPath();
      g.arc(x + Math.sin(now * 1.1) * 6, y + Math.cos(now * 0.9) * 3, 9, 0, TAU);
      g.fill();
      g.fillStyle = '#170a2a';
      g.beginPath();
      g.arc(x + Math.sin(now * 1.1) * 6, y + Math.cos(now * 0.9) * 3, 4, 0, TAU);
      g.fill();
      // 尖角
      for (const sgn of [-1, 1]) {
        g.beginPath();
        g.moveTo(x + sgn * 28, y - 30);
        g.quadraticCurveTo(x + sgn * 54, y - 62, x + sgn * 40, y - 76);
        g.quadraticCurveTo(x + sgn * 26, y - 52, x + sgn * 12, y - 40);
        g.closePath();
        g.fillStyle = hexA(hurt > 0.66 ? '#ff8a9a' : th.accent, 0.86);
        g.fill();
      }
      // 血条小标记
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `900 10px ${FONT_EN}`;
      g.fillStyle = 'rgba(255,244,230,0.85)';
      g.fillText('SKYLINE EYE', x, y - 90);
      g.restore();
    }

    function drawStageEntities(now) {
      if (!snap || !stageDef) return;
      const th = bg.th;
      const st = stageDef;
      // 隐藏徽章
      const sec = Array.isArray(snap.secrets) ? snap.secrets : [];
      for (let i = 0; i < (st.secrets || []).length; i += 1) {
        if (!sec[i]) drawSecretBadge(st.secrets[i], i, th, now);
      }
      // 路障
      for (const b of snap.barriers || []) if (!b.broken) drawBarrier(b, th, now);
      // 敌人
      for (const e of snap.enemies || []) drawEnemy(e, th, now);
      // Boss
      if (snap.boss) drawBoss(snap.boss, th, now);
      // 光弹
      for (const o of snap.orbs || []) {
        const isBoss = o.kind === 'boss';
        const r = isBoss ? 10 : 7;
        const col = isBoss ? '#ff8de0' : '#ffb347';
        softBlob(g, o.x, o.y, r * 3.2, r * 3.2, hexA(col, 0.4));
        g.save();
        g.fillStyle = col;
        g.shadowColor = col;
        g.shadowBlur = 14;
        g.beginPath();
        g.arc(o.x, o.y, r, 0, TAU);
        g.fill();
        g.shadowBlur = 0;
        g.fillStyle = '#fff8ee';
        g.beginPath();
        g.arc(o.x - r * 0.25, o.y - r * 0.25, r * 0.42, 0, TAU);
        g.fill();
        if (isBoss) {
          g.strokeStyle = hexA('#ffe08a', 0.8);
          g.lineWidth = 1.6;
          g.beginPath();
          g.arc(o.x, o.y, r + 4, now * 4, now * 4 + Math.PI * 1.4);
          g.stroke();
        }
        g.restore();
      }
      // 合体冲击波（朝冲刺方向的新月形能量弧）
      for (const w of snap.waves || []) {
        g.save();
        g.translate(w.x, w.y);
        g.scale(w.dir === -1 ? -1 : 1, 1);
        g.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 3; k += 1) {
          g.strokeStyle = k === 0 ? hexA('#fff8ee', 0.85) : k === 1 ? hexA(th.accent2, 0.62) : hexA(th.accent, 0.42);
          g.lineWidth = k === 0 ? 4 : k === 1 ? 7 : 10;
          g.beginPath();
          g.arc(-34 - k * 12, 0, 116 - k * 12, -0.82, 0.82);
          g.stroke();
        }
        g.restore();
      }
      // 出口锁定提示
      if (st.boss && snap.boss && !snap.boss.defeated) {
        const ex = st.exit;
        g.save();
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = `900 12px ${FONT_CN}`;
        g.fillStyle = hexA('#ffd98a', 0.9);
        g.fillText('击败天穹巨像后开启', ex.x + ex.w / 2, ex.y - ex.h - 34);
        g.font = `800 9px ${FONT_EN}`;
        g.fillStyle = hexA('#ffd98a', 0.55);
        g.fillText('LOCKED · DEFEAT THE BOSS', ex.x + ex.w / 2, ex.y - ex.h - 18);
        g.restore();
      }
      // 玩家连携状态叠加
      const ps = snap.players || [];
      for (let i = 0; i < ps.length; i += 1) {
        const p = ps[i];
        if (!p || p.dead) continue;
        const col = i === 0 ? '#ff6ad5' : '#53f0ff';
        const cx = p.x + 15;
        const cy = p.y + 22;
        if (p.dashing) {
          g.save();
          g.globalCompositeOperation = 'lighter';
          for (let k = 0; k < 4; k += 1) {
            const ly = p.y + 8 + k * 9;
            g.strokeStyle = hexA(col, 0.7 - k * 0.12);
            g.lineWidth = 3;
            g.lineCap = 'round';
            g.beginPath();
            g.moveTo(cx - (p.face === -1 ? -1 : 1) * 26, ly);
            g.lineTo(cx - (p.face === -1 ? -1 : 1) * (74 + k * 10), ly);
            g.stroke();
          }
          g.restore();
        }
        if (p.boosted) {
          g.save();
          g.globalCompositeOperation = 'lighter';
          g.strokeStyle = hexA('#ffe08a', 0.75);
          g.lineWidth = 2;
          g.beginPath();
          g.arc(cx, cy, 26 + Math.sin(now * 10) * 2, 0, TAU);
          g.stroke();
          g.restore();
        }
        if (p.anchor) {
          g.save();
          g.strokeStyle = hexA(col, 0.8);
          g.lineWidth = 2.4;
          g.setLineDash([6, 5]);
          g.beginPath();
          g.ellipse(cx, p.y + 44, 24, 7, 0, 0, TAU);
          g.stroke();
          g.setLineDash([]);
          g.fillStyle = hexA('#ffe08a', 0.9);
          g.font = `900 9px ${FONT_CN}`;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText('搭桥', cx, p.y - 10);
          g.restore();
        }
        if (p.onPartner) {
          g.save();
          g.fillStyle = hexA('#ffe08a', 0.9);
          g.beginPath();
          g.arc(cx, p.y + 43, 2.4 + Math.sin(now * 9) * 0.9, 0, TAU);
          g.fill();
          g.restore();
        }
      }
    }

    function drawStage(now) {
      if (!stageDef) return;
      const th = bg.th;
      const st = stageDef;
      drawAbyss(now);
      for (const s of st.solids) {
        if (s.t === 'm') continue;
        if (s.t === 'o') drawLedge(s, th);
        else if (s.h <= 60) drawStone(s, th);
        else drawGroundBlock(s, th);
      }
      const mv = snap && Array.isArray(snap.mv) ? snap.mv : [];
      let mi = 0;
      for (const s of st.solids) {
        if (s.t !== 'm') continue;
        const pos = mv[mi] || [s.x, s.y];
        drawMover(s, pos[0], pos[1], th, now);
        mi += 1;
      }
      const cpIdx = snap ? snap.checkpoint : 0;
      for (let i = 0; i < st.checkpoints.length; i += 1) {
        drawCheckpoint(st.checkpoints[i], i, i <= cpIdx, i === cpIdx, th, now);
      }
      drawExit(st.exit, th, now);
      const sw = snap && Array.isArray(snap.sw) ? snap.sw : [];
      const gt = snap && Array.isArray(snap.gt) ? snap.gt : [];
      for (let i = 0; i < st.gates.length; i += 1) drawGate(st.gates[i], Boolean(gt[i]), th, now);
      for (let i = 0; i < st.switches.length; i += 1) drawSwitch(st.switches[i], Boolean(sw[i]), th, now);
      const bd = snap && Array.isArray(snap.badges) ? snap.badges : [];
      for (let i = 0; i < st.badges.length; i += 1) if (!bd[i]) drawBadge(st.badges[i], i, th, now);
      // Season 2：隐藏徽章 / 路障 / 敌人 / Boss / 光弹 / 冲击波 / 连携状态 / 出口锁定提示
      drawStageEntities(now);
      drawDeathFx();
      if (snap && Array.isArray(snap.players)) {
        for (let i = 0; i < 2; i += 1) drawPlayer(i, now);
      }
    }

    /* ----------------------------- 天气 / 叠加层绘制 ----------------------------- */
    function drawWeather() {
      if (!weather.length) return;
      const kind = weatherKind;
      g.save();
      if (kind === 'rain' || kind === 'storm') {
        g.lineCap = 'round';
        for (const p of weather) {
          g.strokeStyle = `rgba(190,235,255,${p.a})`;
          g.lineWidth = kind === 'storm' ? 1.5 : 1.2;
          g.beginPath();
          g.moveTo(p.x, p.y);
          g.lineTo(p.x + p.len * p.slant, p.y + p.len);
          g.stroke();
        }
      } else if (kind === 'embers') {
        g.globalCompositeOperation = 'lighter';
        for (const p of weather) {
          const fl = 0.55 + 0.45 * Math.sin(time * 5 + p.ph);
          g.globalAlpha = p.a * fl;
          g.fillStyle = p.col;
          g.beginPath();
          g.arc(p.x, p.y, p.r, 0, TAU);
          g.fill();
        }
      } else if (kind === 'petals') {
        for (const p of weather) {
          g.save();
          g.translate(p.x, p.y);
          g.rotate(p.rot);
          g.globalAlpha = p.a;
          g.fillStyle = p.col;
          g.beginPath();
          g.ellipse(0, 0, p.r, p.r * 0.55, 0, 0, TAU);
          g.fill();
          g.restore();
        }
      } else {
        g.globalCompositeOperation = 'lighter';
        for (const p of weather) {
          const fl = 0.5 + 0.5 * Math.sin(time * 2.2 + p.ph);
          g.globalAlpha = p.a * (0.45 + 0.55 * fl);
          g.fillStyle = p.col;
          g.beginPath();
          g.arc(p.x, p.y, p.r, 0, TAU);
          g.fill();
        }
      }
      g.restore();
    }

    function drawHintsScreen() {
      if (!stageDef || !Array.isArray(stageDef.hints)) return;
      const hints = stageDef.hints;
      const halfW = view.w / 2 + 220;
      for (let i = 0; i < hints.length; i += 1) {
        const h = hints[i];
        const sx = (h.x - cam.x) * cam.scale + view.w / 2;
        const sy = (h.y - cam.y) * cam.scale + view.h / 2 + Math.sin(time * 1.3 + i) * 2.5;
        if (Math.abs(sx - view.w / 2) > halfW) continue;
        if (sy < 56 || sy > view.h - 60) continue;
        g.save();
        g.font = `800 12px ${FONT_CN}`;
        const tw = g.measureText(h.text).width;
        const bw = tw + 30;
        const bh = 26;
        g.globalAlpha = 0.9;
        g.fillStyle = 'rgba(6,5,18,0.76)';
        rr(g, sx - bw / 2, sy - bh / 2, bw, bh, 13);
        g.fill();
        g.strokeStyle = hexA(bg.th.accent, 0.36);
        g.lineWidth = 1.2;
        g.stroke();
        g.fillStyle = bg.th.accent2;
        g.beginPath();
        g.moveTo(sx - bw / 2 + 12, sy);
        g.lineTo(sx - bw / 2 + 17, sy - 4.5);
        g.lineTo(sx - bw / 2 + 22, sy);
        g.lineTo(sx - bw / 2 + 17, sy + 4.5);
        g.closePath();
        g.fill();
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillStyle = 'rgba(255,244,230,0.92)';
        g.fillText(h.text, sx - bw / 2 + 28, sy + 0.5);
        g.restore();
      }
    }

    function drawNameTags() {
      if (!snap || !Array.isArray(snap.players)) return;
      const tags = [];
      for (let i = 0; i < 2; i += 1) {
        const p = snap.players[i];
        const v = playerViews[i];
        if (!p || p.dead) continue;
        const s = w2s(v.rx + R.PLAYER_W / 2, v.ry - 10);
        if (s.x < -100 || s.x > view.w + 100 || s.y < -40 || s.y > view.h + 60) continue;
        const label = i === mySlot ? `${names[i]} · 你` : names[i];
        g.font = `800 11px ${FONT_CN}`;
        const tw = g.measureText(label).width;
        const bw = tw + 26;
        const bh = 20;
        tags.push({ i, x: s.x - bw / 2, y: s.y - bh, bw, bh, label });
      }
      // 两个人挨在一起时把 P2 的铭牌抬高一层，避免文字叠在一起
      if (tags.length === 2) {
        const [a, b] = tags;
        const overlapX = a.x < b.x + b.bw + 6 && b.x < a.x + a.bw + 6;
        if (overlapX && Math.abs(a.y - b.y) < a.bh + 4) b.y = a.y - a.bh - 4;
      }
      for (const t of tags) {
        const i = t.i;
        const col = P_COLORS[i];
        g.save();
        g.globalAlpha = 0.92;
        g.fillStyle = 'rgba(6,5,18,0.68)';
        rr(g, t.x, t.y, t.bw, t.bh, 999);
        g.fill();
        g.strokeStyle = i === mySlot ? hexA(col.base, 0.8) : 'rgba(255,255,255,0.14)';
        g.lineWidth = 1.2;
        g.stroke();
        g.fillStyle = col.base;
        g.beginPath();
        g.arc(t.x + 10, t.y + t.bh / 2, 3.2, 0, TAU);
        g.fill();
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.font = `800 11px ${FONT_CN}`;
        g.fillStyle = i === mySlot ? '#ffffff' : 'rgba(255,244,230,0.86)';
        g.fillText(t.label, t.x + 17, t.y + t.bh / 2 + 0.5);
        g.restore();
      }
    }

    function drawExitPrompt() {
      if (!snap || !Array.isArray(snap.players) || snap.phase !== 'playing') return;
      const a = Boolean(snap.players[0] && snap.players[0].exit);
      const b = Boolean(snap.players[1] && snap.players[1].exit);
      if (a === b) return;
      const ex = stageDef.exit;
      const s = w2s(ex.x + ex.w / 2, ex.y - ex.h - 116);
      const sy = clamp(s.y, 92, view.h - 120);
      const sx = clamp(s.x, 110, view.w - 110);
      const p = 0.65 + 0.35 * Math.sin(time * 6);
      g.save();
      g.globalAlpha = 0.92;
      g.font = `800 13px ${FONT_CN}`;
      const text = '等搭档一起站进来';
      const tw = g.measureText(text).width;
      g.fillStyle = 'rgba(8,6,22,0.86)';
      rr(g, sx - tw / 2 - 14, sy - 15, tw + 28, 30, 15);
      g.fill();
      g.strokeStyle = hexA(bg.th.warm, 0.45 + 0.35 * p);
      g.lineWidth = 1.4;
      g.stroke();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = bg.th.warm;
      g.fillText(text, sx, sy + 0.5);
      g.restore();
    }

    function drawHUD() {
      if (!stageDef) return;
      const W = view.w;
      const H = view.h;
      const compact = W < 600;
      const x = compact ? 12 : 20;
      const y = compact ? 12 : 18;
      const th = bg.th;
      const panelW = compact ? 216 : 272;
      const panelH = compact ? 68 : 78;
      const st = stageDef;
      g.save();
      // 关卡面板
      g.fillStyle = 'rgba(6,5,18,0.6)';
      rr(g, x, y, panelW, panelH, 15);
      g.fill();
      g.strokeStyle = hexA(th.accent, 0.26);
      g.lineWidth = 1.2;
      g.stroke();
      const badgeW = compact ? 40 : 46;
      g.fillStyle = hexA(th.accent, 0.14);
      rr(g, x + 8, y + 8, badgeW, panelH - 16, 10);
      g.fill();
      g.strokeStyle = hexA(th.accent, 0.55);
      g.lineWidth = 1.4;
      g.stroke();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = th.accent;
      g.font = `900 ${compact ? 8.5 : 9.5}px ${FONT_EN}`;
      g.fillText('STAGE', x + 8 + badgeW / 2, y + (compact ? 19 : 21));
      g.fillStyle = CREAM;
      g.font = `900 ${compact ? 20 : 24}px ${FONT_EN}`;
      g.fillText(String(st.id).padStart(2, '0'), x + 8 + badgeW / 2, y + (compact ? 39 : 46));
      g.textAlign = 'left';
      g.fillStyle = '#fff7ec';
      g.font = `900 ${compact ? 15 : 18}px ${FONT_CN}`;
      g.fillText(`第 ${st.id} 关 · ${st.name}`, x + 8 + badgeW + 10, y + (compact ? 22 : 25));
      g.fillStyle = hexA(th.accent, 0.82);
      g.font = `800 ${compact ? 8.5 : 9.5}px ${FONT_EN}`;
      g.fillText(String(st.en || ''), x + 8 + badgeW + 10, y + (compact ? 39 : 44));
      g.fillStyle = 'rgba(255,244,230,0.68)';
      g.font = `700 ${compact ? 10 : 10.5}px ${FONT_MONO}`;
      const cpText = `TIME ${fmtTime(snap ? snap.time : 0)}  ·  CP ${(snap ? snap.checkpoint : 0) + 1}/${st.checkpoints.length}`;
      g.fillText(cpText, x + 8 + badgeW + 10, y + (compact ? 55 : 62));
      g.restore();

      // 右上角徽章进度（存档 pill 下方）：霓虹徽章 / 隐藏徽章
      const total = snap && Number.isFinite(snap.badgeTotal) ? snap.badgeTotal : 0;
      const badgeMax = snap && Number.isFinite(snap.badgeMax) ? snap.badgeMax : R.BADGE_MAX;
      const chipW = compact ? 104 : 118;
      const chipH = 28;
      const cx0 = W - (compact ? 8 : 14) - chipW;
      const cy0 = compact ? 44 : 52;
      g.save();
      g.fillStyle = 'rgba(6,5,18,0.6)';
      rr(g, cx0, cy0, chipW, chipH, 999);
      g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.1)';
      g.lineWidth = 1;
      g.stroke();
      g.save();
      g.translate(cx0 + 17, cy0 + chipH / 2);
      g.rotate(Math.PI / 4);
      g.fillStyle = th.warm;
      g.shadowColor = th.warm;
      g.shadowBlur = 8;
      g.fillRect(-4.6, -4.6, 9.2, 9.2);
      g.restore();
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillStyle = CREAM;
      g.font = `800 ${compact ? 11 : 12}px ${FONT_CN}`;
      g.fillText(`徽章 ${total}/${badgeMax}`, cx0 + 31, cy0 + chipH / 2 + 1);
      g.restore();
      // 隐藏徽章进度
      const secTot = snap && Number.isFinite(snap.secretTotal) ? snap.secretTotal : 0;
      const secMax = snap && Number.isFinite(snap.secretMax) ? snap.secretMax : 8;
      g.save();
      g.fillStyle = 'rgba(6,5,18,0.6)';
      rr(g, cx0, cy0 + chipH + 6, chipW, 24, 999);
      g.fill();
      g.strokeStyle = 'rgba(255,224,138,0.18)';
      g.lineWidth = 1;
      g.stroke();
      g.save();
      g.translate(cx0 + 17, cy0 + chipH + 18);
      g.rotate(Math.PI / 4);
      g.strokeStyle = secTot > 0 ? '#ffe08a' : 'rgba(255,224,138,0.45)';
      g.lineWidth = 1.8;
      g.strokeRect(-4.2, -4.2, 8.4, 8.4);
      if (secTot > 0) {
        g.fillStyle = '#ffe08a';
        g.shadowColor = '#ffe08a';
        g.shadowBlur = 8;
        g.fillRect(-4.2, -4.2, 8.4, 8.4);
      }
      g.restore();
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillStyle = 'rgba(255,244,230,0.82)';
      g.font = `800 ${compact ? 10 : 11}px ${FONT_CN}`;
      g.fillText(`隐藏 ${secTot}/${secMax}`, cx0 + 31, cy0 + chipH + 19);
      g.restore();
      // 合体冲刺冷却（左上面板下方）
      if (snap && snap.dash && snap.act === 2) {
        const d = snap.dash;
        const pillW = compact ? 138 : 158;
        const pillH = 26;
        const px0 = x;
        const py0 = y + panelH + 8;
        g.save();
        g.fillStyle = 'rgba(6,5,18,0.62)';
        rr(g, px0, py0, pillW, pillH, 999);
        g.fill();
        const ready = d.ready === true;
        g.strokeStyle = ready ? hexA(th.accent2, 0.75) : 'rgba(255,255,255,0.12)';
        g.lineWidth = 1.2;
        g.stroke();
        // 冷却进度条
        const frac = ready ? 1 : 1 - clamp(Number(d.cd) / Math.max(1, Number(d.cdMax) || 2600), 0, 1);
        g.fillStyle = ready ? hexA(th.accent2, 0.32) : hexA(th.accent2, 0.16);
        rr(g, px0 + 6, py0 + pillH - 7, (pillW - 12) * frac, 3, 2);
        g.fill();
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillStyle = ready ? '#ffe3f4' : 'rgba(255,244,230,0.62)';
        g.font = `800 ${compact ? 10 : 11}px ${FONT_CN}`;
        g.fillText(ready ? '合体冲刺 · 就绪' : `合体冲刺 ${(Math.max(0, Number(d.cd)) / 1000).toFixed(1)}s`, px0 + 12, py0 + 11);
        g.restore();
      }
      // Boss 血条（终章）
      if (snap && snap.boss) {
        const b = snap.boss;
        const bw = Math.min(compact ? 240 : 360, W - 40);
        const bx = (W - bw) / 2;
        const by = compact ? 116 : 24;
        g.save();
        g.fillStyle = 'rgba(6,5,18,0.72)';
        rr(g, bx - 10, by - 16, bw + 20, 34, 12);
        g.fill();
        g.strokeStyle = b.defeated ? hexA(th.warm, 0.55) : hexA(th.accent2, 0.55);
        g.lineWidth = 1.2;
        g.stroke();
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillStyle = b.defeated ? hexA(th.warm, 0.9) : '#ffe6f6';
        g.font = `800 ${compact ? 9.5 : 10.5}px ${FONT_CN}`;
        g.fillText(b.defeated ? '天穹巨像 · 已击破 · 出口开启' : `天穹巨像 · ${b.hp}/${b.maxHp}`, W / 2, by - 5);
        const segs = Math.max(1, Number(b.maxHp) || 6);
        const gap = 4;
        const segW = (bw - gap * (segs - 1)) / segs;
        for (let k = 0; k < segs; k += 1) {
          const on = k < Number(b.hp);
          g.fillStyle = b.defeated ? 'rgba(255,224,138,0.28)' : on ? (k < 2 ? '#ff5c8a' : k < 4 ? '#ff8de0' : '#8be9ff') : 'rgba(255,255,255,0.1)';
          rr(g, bx + k * (segW + gap), by + 3, segW, 6, 3);
          g.fill();
        }
        g.restore();
      }
    }

    function drawFloats() {
      if (!floats.length) return;
      g.save();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      for (const f of floats) {
        const t = 1 - f.life / f.max;
        const s = w2s(f.x, f.y);
        const size = Math.round(f.size * clamp(0.86 + cam.scale * 0.22, 0.9, 1.25));
        g.globalAlpha = clamp(f.life / 0.4, 0, 1);
        g.font = `900 ${size}px ${FONT_CN}`;
        g.lineWidth = 4;
        g.strokeStyle = 'rgba(5,4,14,0.8)';
        g.strokeText(f.text, s.x, s.y - t * 36);
        g.fillStyle = f.color;
        g.fillText(f.text, s.x, s.y - t * 36);
      }
      g.restore();
    }

    function drawSParticles() {
      if (!sParts.length) return;
      g.save();
      for (const p of sParts) {
        const a = clamp(p.life / 0.45, 0, 1);
        if (p.kind === 'fw') {
          g.globalCompositeOperation = 'lighter';
          g.globalAlpha = a;
          g.fillStyle = p.color;
          g.beginPath();
          g.arc(p.x, p.y, p.w * (0.4 + 0.6 * a), 0, TAU);
          g.fill();
          continue;
        }
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = a;
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.rot);
        g.fillStyle = p.color;
        g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        g.restore();
      }
      g.restore();
    }

    function drawBanner(now) {
      if (!banner) return;
      const t = banner.t;
      const dur = banner.dur;
      if (t > dur) {
        banner = null;
        return;
      }
      const inT = clamp(t / 0.36, 0, 1);
      const outT = clamp((dur - t) / 0.4, 0, 1);
      const alpha = Math.min(inT, outT);
      const W = view.w;
      const H = view.h;
      const compact = W < 600;
      const y = compact ? H * 0.24 : H * 0.2;
      const slide = (1 - easeOutCubic(inT)) * -26;
      const th = bg.th;
      const color = banner.color || th.accent;
      g.save();
      g.globalAlpha = alpha;
      g.translate(slide, 0);
      // 背光
      softBlobS(g, W / 2, y, Math.min(W * 0.44, 420), 90, hexA(color, 0.16));
      // 英文小标
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `800 ${compact ? 10 : 12}px ${FONT_EN}`;
      g.fillStyle = hexA(color, 0.9);
      g.fillText(banner.sub || '', W / 2, y - (compact ? 30 : 38));
      // 主标题
      const size = compact ? 24 : Math.min(40, 26 + W * 0.012);
      g.font = `900 ${size}px ${FONT_CN}`;
      g.shadowColor = color;
      g.shadowBlur = 22;
      g.fillStyle = '#fff9ef';
      g.fillText(banner.text, W / 2, y);
      g.shadowBlur = 0;
      // 两侧线条
      const tw = g.measureText(banner.text).width;
      const half = Math.min(W * 0.42, tw / 2 + 54);
      g.strokeStyle = hexA(color, 0.7);
      g.lineWidth = 1.6;
      for (const sgn of [-1, 1]) {
        g.beginPath();
        g.moveTo(W / 2 + sgn * (tw / 2 + 16), y);
        g.lineTo(W / 2 + sgn * half, y);
        g.stroke();
        g.fillStyle = color;
        g.save();
        g.translate(W / 2 + sgn * half, y);
        g.rotate(Math.PI / 4);
        g.fillRect(-3, -3, 6, 6);
        g.restore();
      }
      // 副标题
      if (banner.note) {
        g.font = `700 ${compact ? 11 : 13}px ${FONT_CN}`;
        g.fillStyle = 'rgba(255,244,230,0.82)';
        g.fillText(banner.note, W / 2, y + (compact ? 27 : 34));
      }
      g.restore();
    }

    function drawSaveError() {
      if (saveErrorT <= 0) return;
      const W = view.w;
      const alpha = clamp(saveErrorT / 0.4, 0, 1);
      g.save();
      g.globalAlpha = alpha;
      g.font = `800 12px ${FONT_CN}`;
      const text = `⚠ ${saveErrorMsg || '本地存档写入失败，本次进度暂存在内存中'}`;
      const tw = g.measureText(text).width;
      const x = W / 2 - tw / 2 - 14;
      const y = 96;
      g.fillStyle = 'rgba(46,18,10,0.9)';
      rr(g, x, y, tw + 28, 28, 14);
      g.fill();
      g.strokeStyle = 'rgba(255,180,90,0.6)';
      g.lineWidth = 1.4;
      g.stroke();
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillStyle = '#ffe2ae';
      g.fillText(text, x + 14, y + 14.5);
      g.restore();
    }

    function drawLoading() {
      const W = view.w;
      const H = view.h;
      g.save();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `900 ${Math.min(54, W * 0.075)}px ${FONT_CN}`;
      g.shadowColor = '#ff6ad5';
      g.shadowBlur = 30;
      g.fillStyle = '#fff7ee';
      g.fillText('霓虹双侠', W / 2, H * 0.44);
      g.shadowBlur = 0;
      g.font = `800 ${Math.min(20, W * 0.026)}px ${FONT_EN}`;
      g.fillStyle = '#8df2ff';
      g.fillText('N E O N   D U O', W / 2, H * 0.44 + Math.min(54, W * 0.075) * 0.86);
      g.font = `700 12px ${FONT_CN}`;
      g.fillStyle = 'rgba(255,244,230,0.6)';
      g.fillText('正在点亮夜城…', W / 2, H * 0.66);
      g.restore();
    }

    function drawVignette() {
      const W = view.w;
      const H = view.h;
      const grd = g.createRadialGradient(W / 2, H * 0.48, Math.min(W, H) * 0.32, W / 2, H * 0.5, Math.max(W, H) * 0.72);
      grd.addColorStop(0, 'rgba(0,0,0,0)');
      grd.addColorStop(1, 'rgba(2,1,10,0.55)');
      g.fillStyle = grd;
      g.fillRect(0, 0, W, H);
      const top = g.createLinearGradient(0, 0, 0, 70);
      top.addColorStop(0, 'rgba(2,1,10,0.5)');
      top.addColorStop(1, 'rgba(2,1,10,0)');
      g.fillStyle = top;
      g.fillRect(0, 0, W, 70);
    }

    /* ------------------------------- 主绘制 ------------------------------- */
    function drawFrame(now, dt) {
      const W = view.w;
      const H = view.h;
      g.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      drawBackground(now);

      // 世界层
      g.save();
      g.translate(W / 2 + shake.x, H / 2 + shake.y);
      g.scale(cam.scale, cam.scale);
      g.translate(-cam.x, -cam.y);
      if (stageDef) {
        drawStage(now);
        drawParticlesWorld();
      }
      g.restore();

      drawWeather();
      if (stageDef && !menuVisible) {
        drawHintsScreen();
        drawExitPrompt();
        drawNameTags();
      }
      drawSParticles();
      if (stageDef && !menuVisible) drawHUD();
      drawFloats();
      drawBanner(now);
      if (!stageDef) drawLoading();
      drawSaveError();
      drawVignette();
      // 菜单遮罩由 save-kit 负责；这里只负责菜单后方的场景
    }

    /* ------------------------------- 更新 ------------------------------- */
    function updateCamera(dt) {
      const W = view.w;
      const H = view.h;
      if (!stageDef) {
        return;
      }
      const aspect = W / H;
      const targetW = aspect >= 1 ? 980 : 540;
      const targetH = aspect >= 1 ? 600 : 800;
      const base = Math.min(W / targetW, H / targetH);
      const alive = playerViews.filter((v) => v.ready && !v.dead);
      const list = alive.length ? alive : playerViews;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const v of list) {
        const cx = v.rx + R.PLAYER_W / 2;
        const cy = v.ry + R.PLAYER_H / 2;
        minX = Math.min(minX, cx);
        maxX = Math.max(maxX, cx);
        minY = Math.min(minY, cy);
        maxY = Math.max(maxY, cy);
      }
      if (!Number.isFinite(minX)) {
        minX = 420;
        maxX = 500;
        minY = 500;
        maxY = 560;
      }
      const spanX = maxX - minX;
      const spanY = maxY - minY;
      const fit = Math.min(W / (spanX + 300), H / (spanY + 240));
      const scale = clamp(Math.min(base, fit), 0.3, 1.6);
      const viewW = W / scale;
      const viewH = H / scale;
      const stageW = stageDef.w;
      const stageH = stageDef.h || 720;
      let tx = (minX + maxX) / 2;
      let ty = (minY + maxY) / 2 - viewH * 0.05;
      if (viewW >= stageW) tx = stageW / 2;
      else tx = clamp(tx, viewW / 2, stageW - viewW / 2);
      if (viewH >= stageH) ty = stageH / 2;
      else ty = clamp(ty, viewH / 2, stageH - viewH / 2);
      if (cam.snap) {
        cam.x = tx;
        cam.y = ty;
        cam.scale = scale;
        cam.snap = false;
      } else {
        const k = 1 - Math.exp(-7.5 * dt);
        cam.x = lerp(cam.x, tx, k);
        cam.y = lerp(cam.y, ty, k);
        cam.scale = lerp(cam.scale, scale, 1 - Math.exp(-4.8 * dt));
      }
    }

    function updatePlayers(dt) {
      if (!snap || !Array.isArray(snap.players)) return;
      for (let i = 0; i < 2; i += 1) {
        const s = snap.players[i];
        const v = playerViews[i];
        if (!s) continue;
        const tx = s.x;
        const ty = s.y;
        const teleport = !v.ready || (v.dead && !s.dead) || Math.abs(tx - v.rx) > 130 || Math.abs(ty - v.ry) > 130 || Math.abs(s.vx - v.vx) > 700;
        if (teleport) {
          v.rx = tx;
          v.ry = ty;
          v.trail.length = 0;
          v.ready = true;
        } else {
          const k = 1 - Math.exp(-30 * dt);
          v.rx = lerp(v.rx, tx, k);
          v.ry = lerp(v.ry, ty, k);
        }
        v.vx = s.vx;
        v.vy = s.vy;
        v.face = s.face === -1 ? -1 : 1;
        v.onGround = Boolean(s.onGround);
        v.dead = Boolean(s.dead);
        v.exit = Boolean(s.exit);
        v.ground = Number(s.ground) || 0;
        v.landT = Math.max(0, v.landT - dt);
        v.spawnT = Math.max(0, v.spawnT - dt);
        if (v.dead) {
          v.trail.length = 0;
          continue;
        }
        const cx = v.rx + R.PLAYER_W / 2;
        const cy = v.ry + R.PLAYER_H / 2;
        const last = v.trail[v.trail.length - 1];
        if (!last || Math.abs(last.x - cx) > 2 || Math.abs(last.y - cy) > 2) {
          v.trail.push({ x: cx, y: cy });
          if (v.trail.length > 9) v.trail.shift();
        }
        if (v.onGround && Math.abs(v.vx) > 20) v.runPhase += dt * (7 + (8 * Math.abs(v.vx)) / R.RUN_SPEED);
        else v.runPhase += dt * 1.4;
        if (v.onGround && Math.abs(v.vx) > 190) {
          v.dustT -= dt;
          if (v.dustT <= 0) {
            v.dustT = 0.085;
            spawnDust(v.rx + R.PLAYER_W / 2 - v.face * 7, v.ry + R.PLAYER_H - 1, v.face, 1);
          }
        }
      }
    }

    function updateBot() {
      // Season 2：第一幕用旧 bot（逐关踩点）；第二幕用 Act 2 bot（战斗 / 连携 / Boss；每页只驱动自己 slot）
      if (!autoplay || !snap || !stageDef || snap.phase !== 'playing' || over || menuVisible) {
        botAction = null;
        return;
      }
      const key = `${stageDef.id}|${stageDef.w}|${stageDef.theme}`;
      if (!bot || botKey !== key || (snap.act === 2) !== Boolean(bot.isAct2)) {
        bot = snap.act === 2 ? makeAct2ClientBot(mySlot, stageDef) : makeClientBot(mySlot, stageDef);
        bot.isAct2 = snap.act === 2;
        botKey = key;
        botSnapSerial = -1;
      }
      if (botSnapSerial !== snapSerial) {
        botSnapSerial = snapSerial;
        botAction = bot.next(snap);
      }
    }

    function updateCelebrate(dt) {
      if (celebrate < 0) return;
      celebrate += dt;
      celebrateSpawn -= dt;
      if (celebrate < 2.2 && celebrateSpawn <= 0) {
        celebrateSpawn = 0.26;
        spawnFirework();
      }
      if (celebrate > 8) celebrate = -1;
    }

    /* ------------------------------- 事件处理 ------------------------------- */
    function startCelebration(title, sub) {
      if (celebrating) return;
      celebrating = true;
      celebrate = 0;
      celebrateSpawn = 0;
      overTitle = title || overTitle || '';
      addShake(9);
      sfx('goal', { gain: 0.62 });
      spawnScreenConfetti(110, false);
      banner = {
        text: overTitle || '关卡完成',
        sub: sub || 'STAGE CLEAR',
        note: '进度已自动存档 · 两个人一起点「继续旅程」就能接着走',
        color: bg.th.accent2,
        t: 0,
        dur: 3.6,
      };
    }

    function onState(state) {
      if (!state || typeof state !== 'object') return;
      snap = state;
      snapSerial += 1;
      const sr = Number.isFinite(state.sr) ? state.sr : knownSr;
      if (state.stage && typeof state.stage === 'object') {
        knownSr = sr;
        syncedSr = sr;
        setStageDef(state.stage);
      } else if (knownSr >= 0 && sr !== knownSr && syncedSr !== sr) {
        // 漏收了带关卡定义的那一帧：请求服务器补发
        syncedSr = sr;
        knownSr = sr;
        sendInput({ type: 'sync' });
      }
      if (state.save && typeof state.save === 'object') applySave(state.save);
      if (state.phase === 'cleared' && !over) {
        over = true;
        root.classList.add('is-over');
        if (!celebrating) startCelebration('');
      } else if (state.phase === 'playing') {
        over = false;
        root.classList.remove('is-over');
      }
    }

    function onEvent(evt) {
      if (!evt || typeof evt !== 'object') return;
      const type = evt.type;
      if (type === 'start') {
        for (const v of playerViews) {
          v.ready = false;
          v.trail.length = 0;
          v.spawnT = 0.45;
          v.landT = 0;
        }
        celebrating = false;
        celebrate = -1;
        over = false;
        root.classList.remove('is-over');
        cam.snap = true;
        sParts.length = 0;
        const stName = evt.stageName || (stageDef && stageDef.name) || '';
        const isAct2 = evt.act === 2;
        banner = {
          text: isAct2 ? `第二幕 · 第 ${Number(evt.stageId) || 0} 关 · ${stName}` : `第 ${Number(evt.stage) + 1} 关 · ${stName}`,
          sub: (stageDef && stageDef.en) || 'NEON DUO',
          note: isAct2
            ? '敌人挡路：踩踏 / 借力跳 / 靠近搭档合体冲刺 · 两个人一起到出口才算过关'
            : evt.mode === 'load' ? '从检查点继续 · 两个人都到出口才算过关' : '两个人一起走到出口 · 轮流踩住开关打开星门',
          color: bg.th.accent,
          t: 0,
          dur: 3.1,
        };
        sfx(evt.mode === 'load' ? 'ui-ready' : 'ui-join', { gain: 0.42 });
        return;
      }
      if (type === 'jump') {
        sfx('whoosh', { gain: 0.16, rate: 1.5 + evt.by * 0.08, pan: evt.by === 0 ? -0.25 : 0.25 });
        if (typeof evt.x === 'number') spawnDust(evt.x, evt.y, 0, 3);
        return;
      }
      if (type === 'land') {
        const v = Math.abs(Number(evt.v) || 0);
        if (v > 240) {
          sfx('bounce', { gain: clamp(v / 2000, 0.08, 0.3), rate: 0.82 + evt.by * 0.06, pan: evt.by === 0 ? -0.25 : 0.25 });
          if (typeof evt.x === 'number') spawnDust(evt.x, evt.y, 0, v > 700 ? 6 : 3);
          const pv = playerViews[evt.by === 1 ? 1 : 0];
          if (pv) pv.landT = 0.16;
          if (v > 760) addShake(Math.min(5, v / 300));
        }
        return;
      }
      if (type === 'death') {
        const slot = evt.by === 1 ? 1 : 0;
        const col = P_COLORS[slot];
        const x = Number(evt.x) || 0;
        const y = Math.min(Number(evt.y) || 0, 760);
        deathFx.push({ x, y, t: 0, slot });
        burst(x, y, 16, [col.base, col.hot, col.light, '#ffffff'], { speed: 190, up: 60, grav: 300 });
        ringFx(x, y, col.base, 8, 42, 0.45);
        addShake(7.5);
        sfx(evt.cause === 'fall' ? 'fail' : 'hit', { gain: evt.cause === 'fall' ? 0.4 : 0.36, rate: 1.12, pan: slot === 0 ? -0.25 : 0.25 });
        floatText(x, y - 26, evt.cause === 'fall' ? '掉下去了…' : '哎哟！', col.hot, 13);
        return;
      }
      if (type === 'respawn') {
        const slot = evt.by === 1 ? 1 : 0;
        const v = playerViews[slot];
        if (v) {
          v.spawnT = 0.45;
          v.ready = true;
          v.rx = evt.x - R.PLAYER_W / 2;
          v.ry = evt.y - R.PLAYER_H;
          v.trail.length = 0;
        }
        ringFx(evt.x, evt.y - 20, P_COLORS[slot].base, 10, 44, 0.5);
        burst(evt.x, evt.y - 22, 10, [P_COLORS[slot].light, '#ffffff', bg.th.accent], { speed: 120, up: 70, grav: 120 });
        sfx('spawn', { gain: 0.36, pan: slot === 0 ? -0.25 : 0.25 });
        return;
      }
      if (type === 'checkpoint') {
        const col = bg.th.accent;
        ringFx(evt.x, evt.y - 40, col, 12, 60, 0.6);
        burst(evt.x, evt.y - 58, 14, [col, '#ffffff', bg.th.warm], { speed: 170, up: 60, grav: 180 });
        floatText(evt.x, evt.y - 96, `检查点 ${Number(evt.index) + 1}/${evt.count || ''}`, col, 14);
        sfx('ui-ready', { gain: 0.42, rate: 1.08 });
        addShake(1.6);
        return;
      }
      if (type === 'badge') {
        const slot = evt.by === 1 ? 1 : 0;
        const col = bg.th.warm;
        ringFx(evt.x, evt.y, col, 10, 54, 0.6);
        burst(evt.x, evt.y, 20, [col, '#ffffff', bg.th.accent2, bg.th.accent], { speed: 200, up: 50, grav: 160 });
        floatText(evt.x, evt.y - 34, `霓虹徽章 ${Number(evt.total) || 0}/${Number(evt.max) || 12}`, col, 15);
        sfx('powerup', { gain: 0.48, rate: 1.12, pan: slot === 0 ? -0.2 : 0.2 });
        addShake(2.2);
        return;
      }
      if (type === 'switch-on') {
        ringFx(evt.x, evt.y - 4, bg.th.accent, 14, 34, 0.35);
        sfx('ui-tick', { gain: 0.34, rate: 1.25 });
        return;
      }
      if (type === 'gate-open' || type === 'gate-close') {
        const slot = evt.index;
        const x = evt.x || 0;
        const y = (evt.y || 0) + 120;
        if (type === 'gate-open') {
          burst(x, y, 14, [bg.th.accent, '#ffffff', bg.th.warm], { speed: 170, grav: 200 });
          ringFx(x, y, bg.th.accent, 16, 52, 0.5);
          sfx('ui-open', { gain: 0.44, pan: slot % 2 ? 0.2 : -0.2 });
        } else {
          sfx('ui-close', { gain: 0.24 });
        }
        return;
      }
      if (type === 'stage-clear') {
        over = true;
        root.classList.add('is-over');
        startCelebration(evt.title, evt.act === 2 ? (evt.act2AllClear ? 'ALL CLEAR · 霓虹余烬' : 'ACT 2 CLEAR · 第二幕') : evt.allClear ? 'ALL CLEAR · 双侠会师' : 'STAGE CLEAR');
        return;
      }
      /* ---------- Season 2：敌人 / 连携 / Boss / 隐藏徽章 ---------- */
      if (type === 'enemy-down') {
        const isDash = evt.by === 'dash';
        const col = isDash ? bg.th.accent2 : bg.th.warm;
        ringFx(evt.x, evt.y, col, 12, 54, 0.55);
        burst(evt.x, evt.y, 22, [col, '#ffffff', bg.th.accent, '#ff9a5c'], { speed: 220, up: 60, grav: 240 });
        floatText(evt.x, evt.y - 34, isDash ? '冲击击破!' : '踩碎!', col, 15);
        sfx(isDash ? 'explode' : 'hit', { gain: isDash ? 0.46 : 0.4, rate: 1.08 + Math.random() * 0.08 });
        addShake(isDash ? 5.2 : 3.2);
        return;
      }
      if (type === 'barrier-break') {
        const col = bg.th.accent2;
        for (let k = 0; k < 4; k += 1) {
          ringFx(evt.x + (k - 1.5) * 22, evt.y + (k % 2 ? 22 : -24), col, 10, 44, 0.55);
        }
        burst(evt.x, evt.y, 40, [col, '#ffffff', bg.th.accent, bg.th.warm, '#ffb347'], { speed: 280, up: 90, grav: 320 });
        floatText(evt.x, evt.y - 48, '路障粉碎!', col, 18);
        sfx('explode', { gain: 0.55, rate: 0.92 });
        sfx('combo', { gain: 0.3, delay: 0.08 });
        addShake(8.5);
        return;
      }
      if (type === 'boss-hit') {
        const col = bg.th.accent;
        ringFx(evt.x, evt.y, col, 16, 80, 0.55);
        burst(evt.x + (Math.random() - 0.5) * 40, evt.y + (Math.random() - 0.5) * 30, 26, [col, '#ffffff', bg.th.accent2, bg.th.warm], { speed: 260, up: 70, grav: 140 });
        floatText(evt.x + (Math.random() - 0.5) * 40, evt.y - 46, evt.source === 'stomp' ? '借力踩踏 -1' : '合体冲击 -1', col, 19);
        sfx('hit', { gain: 0.58, rate: 0.96 });
        sfx('powerup', { gain: 0.24, delay: 0.06, rate: 0.86 });
        addShake(9);
        return;
      }
      if (type === 'boss-defeat') {
        const col = bg.th.accent2;
        for (let k = 0; k < 6; k += 1) {
          ringFx(evt.x + (Math.random() - 0.5) * 120, evt.y + (Math.random() - 0.5) * 80, k % 2 ? col : bg.th.warm, 18, 110, 0.8);
        }
        burst(evt.x, evt.y, 80, [col, '#ffffff', bg.th.warm, bg.th.accent, '#ffb347'], { speed: 360, up: 120, grav: 260 });
        spawnScreenConfetti(110, false);
        spawnFirework();
        banner = {
          text: '天穹巨像 · 击破',
          sub: 'SKYLINE EYE DOWN · 出口开启',
          note: '撞碎出口前的路障，两个人一起到出口会合',
          color: '#ff8de0',
          t: 0,
          dur: 3.8,
        };
        sfx('goal', { gain: 0.62 });
        sfx('explode', { gain: 0.5, rate: 0.82, delay: 0.05 });
        addShake(15);
        return;
      }
      if (type === 'orb-burst') {
        ringFx(evt.x, evt.y, '#ffb0d8', 8, 30, 0.32);
        burst(evt.x, evt.y, 10, ['#ffd0ec', '#ffffff', bg.th.accent2], { speed: 150, up: 20, grav: 0 });
        sfx('bubble', { gain: 0, rate: 1 });
        sfx('ui-tick', { gain: 0.22, rate: 1.5 });
        return;
      }
      if (type === 'dash') {
        const col = bg.th.accent2;
        if (snap && Array.isArray(snap.players)) {
          for (const p of snap.players) {
            ringFx(p.x + 15, p.y + 22, col, 12, 40, 0.38);
            spawnDust(p.x + 15, p.y + 44, evt.dir || 1, 8);
          }
        }
        floatText(evt.x, evt.y - 52, '合体冲刺!', col, 17);
        sfx('whoosh', { gain: 0.45, rate: 1.3 });
        sfx('dash', { gain: 0.34, rate: 1.1, delay: 0.03 });
        addShake(4.4);
        return;
      }
      if (type === 'dash-fail') {
        floatText(playerViews[evt.by === 1 ? 1 : 0] ? playerViews[evt.by === 1 ? 1 : 0].rx + 15 : 0, 548, '要靠近搭档！', '#ffd98a', 14);
        sfx('ui-error', { gain: 0.3, rate: 1.05 });
        return;
      }
      if (type === 'boost-jump') {
        const col = bg.th.warm;
        ringFx(evt.x, 618, col, 12, 44, 0.42);
        floatText(evt.x, 520, '借力跳!', col, 16);
        sfx('whoosh', { gain: 0.36, rate: 1.55 });
        sfx('powerup', { gain: 0.34, rate: 1.16, delay: 0.04 });
        return;
      }
      if (type === 'secret') {
        const col = '#ffe08a';
        ringFx(evt.x, evt.y, col, 14, 62, 0.6);
        burst(evt.x, evt.y, 26, [col, '#ffffff', bg.th.accent2, bg.th.accent], { speed: 200, up: 50, grav: 120 });
        floatText(evt.x, evt.y - 36, `隐藏徽章 ${Number(evt.total) || 1}/${Number(evt.max) || 8}`, col, 16);
        sfx('perfect', { gain: 0.46 });
        sfx('powerup', { gain: 0.34, rate: 1.2, delay: 0.06 });
        addShake(2.6);
        return;
      }
      if (type === 'turret-fire') {
        sfx('ui-tick', { gain: 0.14, rate: 0.7 });
        return;
      }
      if (type === 'boss-fire') {
        softBlob(g, evt.x, evt.y, 90, 70, hexA('#ff8de0', 0.0));
        sfx('tick', { gain: 0.16, rate: 0.62 });
        return;
      }
      if (type === 'save-error') {
        saveErrorMsg = typeof evt.message === 'string' && evt.message ? evt.message : '本地存档写入失败，本次进度暂存在内存中';
        saveErrorT = 4.5;
        return;
      }
      if (type === 'start-failed') {
        sfx('ui-error', { gain: 0.4 });
      }
    }

    function onOver(result) {
      over = true;
      root.classList.add('is-over');
      const title = result && result.stats && typeof result.stats.title === 'string' ? result.stats.title : '';
      const allClear = Boolean(result && result.stats && result.stats.allClear);
      const isAct2 = Boolean(result && result.stats && result.stats.act === 2);
      startCelebration(title, isAct2 ? (allClear ? 'ALL CLEAR · 霓虹余烬' : 'ACT 2 CLEAR · 第二幕') : allClear ? 'ALL CLEAR · 全关通过' : 'STAGE CLEAR');
    }

    /* ====================================================================== */
    /* Season 2：第二幕自动通关 bot（仅 ?test=1 / autoplay；每页只驱动自己 slot， */
    /* 只产出 move / jump / boost / dash 正常输入；与玩家操作走同一条 flushInput） */
    /* ====================================================================== */

    function makeAct2ClientBot(slot, stage) {
      const mem = { jumpHeld: false, jumpTicks: 0 };
      function next(snap) {
        const PW = 30;
        const PH = 44;
        const out = { dir: 0, jump: false, boost: false, dash: false };
        if (!snap || !stage || snap.phase !== 'playing') return out;
        const me = snap.players && snap.players[slot];
        const other = snap.players && snap.players[1 - slot];
        if (!me || !other) return out;
        if (me.dead) {
          mem.jumpHeld = false;
          mem.jumpTicks = 0;
          return out;
        }
        const cx = me.x + PW / 2;
        const feet = me.y + PH;
        const cy = me.y + PH / 2;
        const ocx = other.x + PW / 2;
        const ocy = other.y + PH / 2;
        const partnerClose = Math.hypot(cx - ocx, cy - ocy) <= 100;
        const dashReady = Boolean(snap.dash && snap.dash.ready && snap.dash.cd <= 0);
        const boss = snap.boss;
        const bossAlive = Boolean(boss && !boss.defeated);
        const bossFight = Boolean(stage.boss && (cx > 2120 || ocx > 2120));
        const exit = stage.exit;
        const exitCx = exit ? exit.x + exit.w / 2 : 5000;
        const pairC = (cx + ocx) / 2;

        let targetX = exitCx - (slot === 0 ? 4 : -6);
        if (bossFight) {
          if (bossAlive) {
            if (pairC < boss.x - 262) targetX = boss.x - 250 + (slot === 0 ? 14 : -14);
            else if (pairC > boss.x - 222) targetX = boss.x - 272 + (slot === 0 ? 14 : -14);
            else targetX = boss.x - 180 + (slot === 0 ? 14 : -14);
          } else {
            targetX = exitCx - (slot === 0 ? 4 : -6);
          }
        }
        let barrier = null;
        for (const b of snap.barriers || []) {
          if (b.broken) continue;
          if (b.x + b.w > cx + 2 && b.x - cx < 240) {
            barrier = b;
            break;
          }
        }
        if (barrier) {
          const stopX = barrier.x - 62;
          if (targetX == null || targetX > stopX) targetX = stopX;
        }
        let dir = 0;
        if (targetX != null) {
          const d = targetX - cx;
          if (Math.abs(d) > 7) dir = d > 0 ? 1 : -1;
        }
        if (dir === 0 && me.face !== 1) {
          if (barrier && barrier.x - cx < 210) dir = 1;
          else if (bossFight && bossAlive) dir = 1;
        }
        let enemyThreat = null;
        for (const e of snap.enemies || []) {
          if (!e.alive) continue;
          const dx = e.x - cx;
          if (e.type === 'walker' || e.type === 'turret') {
            if (dx > -12 && dx < 175 && Math.abs(e.y - 640) < 6) {
              enemyThreat = { e, dx };
              break;
            }
          } else if (e.type === 'drone') {
            if (dx > -25 && dx < 180 && Math.abs(e.y - cy) < 190) {
              enemyThreat = { e, dx };
              break;
            }
          }
        }
        let orbThreat = false;
        for (const o of snap.orbs || []) {
          const dx = o.x - cx;
          if (dx < 2 || dx > 320) continue;
          if (Math.abs(o.y - cy) > 86) continue;
          const closing = 175 + (me.vx || 0);
          if (closing <= 40) continue;
          const tt = dx / closing;
          if (tt > 0.03 && tt < 0.62) {
            orbThreat = true;
            break;
          }
        }
        const canDash = dashReady && partnerClose && me.face === 1 && !me.anchor;
        const barrierNear = barrier && barrier.x - cx < 195;
        if (canDash && (barrierNear || enemyThreat || (bossFight && bossAlive && pairC >= boss.x - 268 && pairC <= boss.x - 235))) {
          out.dash = true;
        }
        let justReleased = false;
        if (mem.jumpHeld) {
          mem.jumpTicks += 1;
          const airborne = !me.onGround;
          const atApex = airborne && me.vy >= -25;
          const failed = !airborne && mem.jumpTicks >= 18;
          if (atApex || failed || mem.jumpTicks > 80) {
            mem.jumpHeld = false;
            mem.jumpTicks = 0;
            justReleased = true;
          }
        }
        const holdJump = () => {
          if (!mem.jumpHeld && !justReleased && me.onGround) {
            mem.jumpHeld = true;
            mem.jumpTicks = 0;
          }
        };
        if (orbThreat) {
          holdJump();
          if (bossFight && bossAlive) dir = -1;
        }
        if (!out.dash && enemyThreat && enemyThreat.e.type !== 'drone' && !barrierNear && enemyThreat.dx < 86) holdJump();
        if (dir === 1 && !out.dash && !barrierNear) {
          let want = false;
          for (const h of stage.hazards || []) {
            if (h.d !== 'up') continue;
            const surface = h.y + h.h;
            if (Math.abs(surface - feet) <= 14 && h.x + h.w > cx + 8 && h.x - cx <= 74) {
              want = true;
              break;
            }
          }
          if (!want) {
            for (const s of stage.solids || []) {
              if (s.t === 'm' || s.t === 'o') continue;
              const dx = s.x - (cx + PW / 2);
              if (dx <= -2 || dx >= 22) continue;
              const rise = feet - s.y;
              if (rise > 14 && rise <= 140 && s.y + s.h > feet - PH + 2) {
                want = true;
                break;
              }
            }
          }
          if (!want) {
            const sx = cx + 72;
            let hasGround = false;
            for (const s of stage.solids || []) {
              if (s.t === 'm' || s.t === 'o') continue;
              if (sx >= s.x && sx <= s.x + s.w && s.y >= feet - 4 && s.y <= feet + 10) {
                hasGround = true;
                break;
              }
            }
            if (!hasGround) want = true;
          }
          if (want) holdJump();
        }
        out.dir = dir;
        out.jump = mem.jumpHeld;
        return out;
      }
      return { slot, next };
    }

    /* ------------------------------- 帧循环 ------------------------------- */
    let raf = 0;
    let lastFrame = performance.now();
    let destroyed = false;

    function frame(nowMs) {
      if (destroyed) return;
      raf = requestAnimationFrame(frame);
      let dt = (nowMs - lastFrame) / 1000;
      lastFrame = nowMs;
      if (!(dt > 0)) dt = 0.016;
      if (dt > 0.05) dt = 0.05;
      time += dt;
      try {
        updateBot();
        updateCamera(dt);
        updatePlayers(dt);
        updateParticles(dt);
        updateCelebrate(dt);
        updateWeather(dt);
        if (banner) banner.t += dt;
        if (saveErrorT > 0) saveErrorT = Math.max(0, saveErrorT - dt);
        drawFrame(time, dt);
        flushInput();
      } catch (err) {
        if (!frame.warned) {
          frame.warned = true;
          console.warn('[neon-duo] 帧更新出错', err);
        }
      }
    }

    /* ------------------------------- 事件绑定 ------------------------------- */
    const onResize = () => resize();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    root.addEventListener('pointerdown', onRootPointerDown);
    document.addEventListener('visibilitychange', onVisibility);
    function onVisibility() {
      if (document.hidden) {
        resetHumanInput();
        flushInput(true);
      } else {
        lastFrame = performance.now();
      }
    }

    /* ------------------------------- 测试钩子 ------------------------------- */
    const hook = {
      version: '1.0.0',
      autoplay(on) {
        autoplay = on === undefined ? true : Boolean(on);
        botAction = null;
        botSnapSerial = -1;
        if (autoplay) {
          sentDir = null;
          sentJump = null;
        }
        return autoplay;
      },
      isAutoplay() {
        return autoplay;
      },
      state() {
        return {
          status: rawSave ? rawSave.status : 'loading',
          phase: snap ? snap.phase : 'loading',
          stageNo: stageDef ? stageDef.id : null,
          stageName: stageDef ? stageDef.name : null,
          stageW: stageDef ? stageDef.w : null,
          saveStatus: rawSave ? rawSave.status : 'loading',
          activeSlot: rawSave ? rawSave.activeSlot : null,
          savedAt: rawSave ? rawSave.savedAt : null,
          slots: rawSave
            ? rawSave.slots.map((s) => ({ slot: s.slot, empty: s.empty, title: s.title || '', subtitle: s.subtitle || '', detail: s.detail || '', updatedAt: s.updatedAt || 0 }))
            : [],
          phase2: snap ? snap.phase : 'loading',
          act: snap ? snap.act : 1,
          act2: snap ? snap.act2 : null,
          checkpoint: snap ? snap.checkpoint : null,
          checkpoints: stageDef ? stageDef.checkpoints.length : null,
          badges: snap ? snap.badges : null,
          badgeTotal: snap ? snap.badgeTotal : null,
          badgeMax: snap ? snap.badgeMax : null,
          secrets: snap ? snap.secrets : null,
          secretTotal: snap ? snap.secretTotal : null,
          secretMax: snap ? snap.secretMax : null,
          dash: snap ? snap.dash : null,
          boss: snap ? snap.boss : null,
          enemies: snap ? snap.enemies : null,
          orbs: snap ? snap.orbs : null,
          barriers: snap ? snap.barriers : null,
          timeMs: snap ? snap.time : null,
          totalMs: snap ? snap.totalMs : null,
          players: snap && Array.isArray(snap.players) ? snap.players.map((p) => ({ x: p.x, y: p.y, dead: p.dead, exit: p.exit, onGround: p.onGround, anchor: p.anchor, onPartner: p.onPartner, boosted: p.boosted, dashing: p.dashing })) : [],
          over,
          celebrating,
          autoplay,
          mySlot,
          names,
          menuVisible,
          saveError: saveErrorMsg,
        };
      },
      snapshot() {
        return snap ? JSON.parse(JSON.stringify(snap)) : null;
      },
      stageDef() {
        return stageDef ? JSON.parse(JSON.stringify(stageDef)) : null;
      },
      // 以下为 Season 2 / 联调辅助：走正常 game:input 通道（服务端校验），不是后门
      send(payload) {
        if (!payload || typeof payload !== 'object') return false;
        sendInput(payload);
        return true;
      },
      act2Enter(slot) {
        sendInput({ type: 'act2:enter', slot: Number(slot) || 1 });
      },
      clickSave(action, slot) {
        const sel = `[data-save-action="${String(action)}"][data-slot="${Number(slot)}"]`;
        const btn = stageEl.querySelector(sel);
        if (btn) {
          btn.click();
          return true;
        }
        return false;
      },
      locate(slot) {
        const i = slot === 1 ? 1 : 0;
        const v = playerViews[i];
        const s = w2s(v.rx + R.PLAYER_W / 2, v.ry + R.PLAYER_H / 2);
        return { x: s.x, y: s.y, scale: cam.scale, camX: cam.x, camY: cam.y, viewW: view.w, viewH: view.h };
      },
      stageSelector: {
        saveMenu: '.nd-root ~ .save-menu, .save-menu',
        slot: (slot) => `.save-slot[data-slot="${Number(slot)}"]`,
        saveBtn: (slot, action) => `.save-slot[data-slot="${Number(slot)}"] [data-save-action="${action}"]`,
      },
    };
    if (typeof window !== 'undefined') window.__neonDuo = hook;

    /* ------------------------------- 启动 ------------------------------- */
    resize();
    for (const el of [btnLeft, btnRight, btnJump]) el.addEventListener('contextmenu', (e) => e.preventDefault());
    lastFrame = performance.now();
    raf = requestAnimationFrame(frame);
    flushInput(true);

    /* ------------------------------- 清理 ------------------------------- */
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        flushInput(true);
      } catch {
        /* ignore */
      }
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      root.removeEventListener('pointerdown', onRootPointerDown);
      try {
        resizeObs?.disconnect();
      } catch {
        /* ignore */
      }
      resizeObs = null;
      try {
        saveMenu.destroy();
      } catch {
        /* ignore */
      }
      try {
        root.remove();
      } catch {
        /* ignore */
      }
      if (typeof window !== 'undefined' && window.__neonDuo === hook) {
        try {
          delete window.__neonDuo;
        } catch {
          window.__neonDuo = undefined;
        }
      }
    }

    return {
      onState,
      onEvent,
      onOver,
      destroy,
      // 仅调试/联调（非契约）
      debug: {
        view,
        get stage() {
          return stageDef;
        },
        get snapshot() {
          return snap;
        },
      },
    };
  },
};

