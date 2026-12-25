// 霓虹漂移 NEON DRIFT · 客户端渲染器
// 服务器权威：本文件只负责 输入采集 → net.sendInput({type:'input',...})、快照插值、
// 手写 Canvas 2D 霓虹夜城赛道、漂移烟雾/火花/氮气尾焰/速度线、HUD、音效触发。
// 赛道几何优先采用服务器快照里的 track（与服务器物理完全一致）；首个快照前用同一套
// 控制点生成的本地回退赛道画待机画面。
//
// 调试 / E2E：window.__neonDrift 暴露只读状态与 autopilot(true)（用正常输入接口自动跑完，
// 不绕过服务器校验；也可用 URL 参数 ?autopilot=1 或 #autopilot 自动开启）。
import { audio } from '../audio.js';

/* ============================ 常量 ============================ */
const TAU = Math.PI * 2;
const WORLD = { w: 3000, h: 2000 };
const HALF = 124;
const START_BACK = 150;
const START_LATERAL = 46;
const N_RENDER = 180;
const START_TARGET = [1420, 1790];
// 与服务端 TRACK_CONTROL 保持一致（回退赛道 / 调试用）
const CTRL = [
  [760, 1775], [1120, 1795], [1500, 1795], [1900, 1770],
  [2240, 1680], [2500, 1510], [2630, 1260], [2560, 1020],
  [2330, 890], [2060, 900], [1790, 820], [1480, 610],
  [1150, 430], [800, 430], [520, 610], [380, 860],
  [345, 1110], [350, 1330], [400, 1510], [520, 1685],
];
const PAD_SPECS = [[0.06, -38], [0.36, 36], [0.56, -30], [0.76, 34]];
// 与服务器 NEON_DRIFT_HANDLING 一致的驾驶参数（自动驾驶 / 速度表用）
const H = { maxSpeed: 330, boostMult: 1.42, turnRate: 1.82, turnHighDamp: 0.44, driftTurnMult: 1.85, driftMinSpeed: 130 };
const SPEED_TO_KMH = 0.7;
const P_COLORS = ['#ff5c8a', '#3ee6ff'];
const P_LIGHT = ['#ffc8d6', '#c4fbff'];
const P_DARK = ['#7d1535', '#0a5470'];
const P_TAGS = ['P1', 'P2'];
const C = {
  ink: '#07060f', cream: '#fff4e6', white: '#ffffff',
  pink: '#ff5c8a', cyan: '#3ee6ff', amber: '#ffb547', orange: '#ff8a3d',
  teal: '#40e6d0', gold: '#ffd24a', purple: '#b07cff', violet: '#7c5cff', red: '#ff3b5c', dim: '#9c97bb',
};
const FONT_DISPLAY = 'Bahnschrift, "Arial Black", Impact, "Arial Narrow", "Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", sans-serif';
const FONT_NUM = '"Bahnschrift", "Arial Narrow", "Arial Black", Consolas, "Microsoft YaHei UI", monospace';
const FONT_UI = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Hiragino Sans GB", sans-serif';
const AUTO_PARAM = (() => {
  try {
    const q = new URLSearchParams(location.search);
    return q.get('autopilot') === '1' || q.get('ndAuto') === '1' || /(?:^|[#&?])autopilot\b/.test(location.hash || '');
  } catch {
    return false;
  }
})();
// 调试/E2E：?autopilot=1&track=1&car=2 可指定选道/选车（普通玩家用界面/键盘选择）
const PICK_PARAM = (() => {
  try {
    const q = new URLSearchParams(location.search);
    const t = Number(q.get('track'));
    const c = Number(q.get('car'));
    return {
      track: Number.isFinite(t) && t >= 0 && t < 3 ? Math.floor(t) : 0,
      car: Number.isFinite(c) && c >= 0 && c < 3 ? Math.floor(c) : 0,
    };
  } catch {
    return { track: 0, car: 0 };
  }
})();
const ROMAN_UI = ['—', 'Ⅰ', 'Ⅱ', 'Ⅲ'];
const TRACK_THEME_FALLBACK = { road: '#131022', road2: '#0a0918', glow: '#ff8a3d', accent: '#40e6d0', sky: '#080a18', fog: '#1c1a3a' };

/* ============================ 小工具 ============================ */
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const lerp = (a, b, t) => a + (b - a) * t;
const hash01 = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const wrapAngle = (a) => {
  let x = a % TAU;
  if (x > Math.PI) x -= TAU;
  if (x <= -Math.PI) x += TAU;
  return x;
};
function mulberry32(seed) {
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
  const alpha = Math.max(0, Math.min(1, Number.isFinite(a) ? a : 1));
  const key = `${hex}|${alpha.toFixed(3)}`;
  const hit = rgbaCache.get(key);
  if (hit) return hit;
  let h = String(hex || '#ffffff').replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16) || 0;
  const out = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  if (rgbaCache.size > 700) rgbaCache.clear();
  rgbaCache.set(key, out);
  return out;
}
function mixHex(a, b, t) {
  const k = clamp(t, 0, 1);
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const r = Math.round(lerp((pa >> 16) & 255, (pb >> 16) & 255, k));
  const g = Math.round(lerp((pa >> 8) & 255, (pb >> 8) & 255, k));
  const bl = Math.round(lerp(pa & 255, pb & 255, k));
  return `#${((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1)}`;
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
function fmtLap(ms) {
  if (!(ms > 0)) return '--';
  return `${(ms / 1000).toFixed(2)}s`;
}
function fmtClock(left) {
  const l = Math.max(0, left);
  if (l <= 10000) return (l / 1000).toFixed(1);
  const s = Math.ceil(l / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function isEditableTarget(t) {
  if (!t || !t.tagName) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable === true;
}
function screenOf(view, x, y) {
  if (view.mode === 'full') return { x: view.ox + x * view.scale, y: view.oy + y * view.scale };
  return { x: view.w / 2 + (x - view.camX) * view.scale, y: view.h / 2 + (y - view.camY) * view.scale };
}

/* ============================ 回退赛道（与服务器同一算法，N=180） ============================ */
function crPoint(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}
function catmullClosed(ctrl, perSeg = 48) {
  const n = ctrl.length;
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const p0 = ctrl[(i - 1 + n) % n];
    const p1 = ctrl[i];
    const p2 = ctrl[(i + 1) % n];
    const p3 = ctrl[(i + 2) % n];
    for (let k = 0; k < perSeg; k += 1) out.push(crPoint(p0, p1, p2, p3, k / perSeg));
  }
  return out;
}
function resampleClosed(poly, count) {
  const n = poly.length;
  const segLen = new Array(n);
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segLen[i] = d;
    total += d;
  }
  const step = total / count;
  const pts = new Array(count);
  let seg = 0;
  let acc = 0;
  for (let k = 0; k < count; k += 1) {
    const target = k * step;
    while (seg < n - 1 && acc + segLen[seg] < target) {
      acc += segLen[seg];
      seg += 1;
    }
    const a = poly[seg];
    const b = poly[(seg + 1) % n];
    const t = segLen[seg] > 1e-9 ? (target - acc) / segLen[seg] : 0;
    pts[k] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  return { pts, total };
}
function buildFallbackTrack() {
  const dense = catmullClosed(CTRL, 48);
  const rs = resampleClosed(dense, N_RENDER);
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < N_RENDER; i += 1) {
    const d = (rs.pts[i][0] - START_TARGET[0]) ** 2 + (rs.pts[i][1] - START_TARGET[1]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  const pts = rs.pts.slice(best).concat(rs.pts.slice(0, best));
  const total = rs.total;
  const sample = (s) => {
    const f = ((((s % total) + total) % total) / total) * N_RENDER;
    const i = Math.floor(f) % N_RENDER;
    const j = (i + 1) % N_RENDER;
    const tt = f - Math.floor(f);
    const x = lerp(pts[i][0], pts[j][0], tt);
    const y = lerp(pts[i][1], pts[j][1], tt);
    const a = pts[(i - 1 + N_RENDER) % N_RENDER];
    const b = pts[(i + 2) % N_RENDER];
    const tx0 = b[0] - a[0];
    const ty0 = b[1] - a[1];
    const tl = Math.hypot(tx0, ty0) || 1;
    const tx = tx0 / tl;
    const ty = ty0 / tl;
    return { x, y, tx, ty, nx: -ty, ny: tx, angle: Math.atan2(ty, tx) };
  };
  const pads = PAD_SPECS.map(([frac, lateral]) => {
    const c = sample(frac * total);
    return [Math.round(c.x + c.nx * lateral), Math.round(c.y + c.ny * lateral), Math.round(c.angle * 1000) / 1000];
  });
  const g0 = sample(total - START_BACK);
  const flat = new Array(N_RENDER * 2);
  for (let i = 0; i < N_RENDER; i += 1) {
    flat[i * 2] = Math.round(pts[i][0]);
    flat[i * 2 + 1] = Math.round(pts[i][1]);
  }
  return {
    w: WORLD.w,
    h: WORLD.h,
    half: HALF,
    len: Math.round(total),
    pts: flat,
    pads,
    start: [Math.round(g0.x - g0.nx * START_LATERAL), Math.round(g0.y - g0.ny * START_LATERAL), Math.round(g0.angle * 1000) / 1000],
  };
}

/* ============================ 赛道数据准备 ============================ */
function prepareTrack(raw) {
  const flat = raw && Array.isArray(raw.pts) ? raw.pts : [];
  const n = Math.floor(flat.length / 2);
  const pts = new Array(n);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i += 1) {
    const x = num(flat[i * 2], 0);
    const y = num(flat[i * 2 + 1], 0);
    pts[i] = { x, y };
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const half = num(raw && raw.half, HALF);
  const out = new Array(n);
  const inn = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const a = pts[(i - 1 + n) % n];
    const b = pts[(i + 1) % n];
    const tx0 = b.x - a.x;
    const ty0 = b.y - a.y;
    const len = Math.hypot(tx0, ty0) || 1;
    const nx = -ty0 / len;
    const ny = tx0 / len;
    out[i] = { x: pts[i].x + nx * half, y: pts[i].y + ny * half };
    inn[i] = { x: pts[i].x - nx * half, y: pts[i].y - ny * half };
  }
  const pads = Array.isArray(raw && raw.pads)
    ? raw.pads.map((p) => ({ x: num(p[0], 0), y: num(p[1], 0), a: num(p[2], 0) }))
    : [];
  const rawHazards = Array.isArray(raw && raw.hazards) ? raw.hazards : [];
  const hazards = rawHazards.map((h) => ({
    t: h && typeof h.t === 'string' ? h.t : 'oil',
    x: num(h && h.x, 0),
    y: num(h && h.y, 0),
    a: num(h && h.a, 0),
    r: num(h && h.r, 40),
    s: num(h && h.s, 0),
    lat: num(h && h.lat, 0),
    amp: num(h && h.amp, 0),
    o: num(h && h.o, 0),
    ph: num(h && h.ph, 0),
  }));
  return {
    w: num(raw && raw.w, WORLD.w),
    h: num(raw && raw.h, WORLD.h),
    half,
    len: Math.max(1, num(raw && raw.len, 1)),
    n,
    pts,
    out,
    inn,
    pads,
    hazards,
    id: raw && raw.id ? String(raw.id) : 'harbor',
    name: raw && raw.n ? String(raw.n) : '旧港环线',
    en: raw && raw.e ? String(raw.e) : 'HARBOR LOOP',
    stars: num(raw && raw.stars, 2),
    theme: raw && raw.theme && typeof raw.theme === 'object' ? { ...TRACK_THEME_FALLBACK, ...raw.theme } : { ...TRACK_THEME_FALLBACK },
    start: raw && Array.isArray(raw.start) ? raw.start : [0, 0, 0],
    bbox: { minX, maxX, minY, maxY },
    // 视觉包围盒（含路肩/路灯光晕），用于整图适配
    vbbox: { minX: minX - half - 70, maxX: maxX + half + 70, minY: minY - half - 64, maxY: maxY + half + 64 },
  };
}
function trackAt(track, frac) {
  const n = track.n;
  if (!n) return { x: 0, y: 0, tx: 1, ty: 0, nx: 0, ny: 1, angle: 0 };
  const f = ((((frac % 1) + 1) % 1) * n) % n;
  const i = Math.floor(f) % n;
  const j = (i + 1) % n;
  const t = f - Math.floor(f);
  const p0 = track.pts[i];
  const p1 = track.pts[j];
  const a = track.pts[(i - 1 + n) % n];
  const b = track.pts[(i + 2) % n];
  const tx0 = b.x - a.x;
  const ty0 = b.y - a.y;
  const tl = Math.hypot(tx0, ty0) || 1;
  const tx = tx0 / tl;
  const ty = ty0 / tl;
  return { x: lerp(p0.x, p1.x, t), y: lerp(p0.y, p1.y, t), tx, ty, nx: -ty, ny: tx, angle: Math.atan2(ty, tx) };
}
function trackAtS(track, s) {
  return trackAt(track, s / track.len);
}
function projectOnTrack(track, x, y) {
  let best = Infinity;
  let bi = 0;
  let bt = 0;
  const pts = track.pts;
  const n = track.n;
  for (let i = 0; i < n; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 1e-9 ? ((x - a.x) * dx + (y - a.y) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = a.x + dx * t;
    const qy = a.y + dy * t;
    const d = (x - qx) * (x - qx) + (y - qy) * (y - qy);
    if (d < best) {
      best = d;
      bi = i;
      bt = t;
    }
  }
  return { s: ((bi + bt) / n) * track.len, dist: Math.sqrt(best), i: bi };
}
function buildBotPlan(track) {
  const BINS = 240;
  const radii = new Float64Array(BINS);
  for (let i = 0; i < BINS; i += 1) {
    const f = i / BINS;
    const a = trackAt(track, f - 0.004);
    const b = trackAt(track, f);
    const c = trackAt(track, f + 0.004);
    const ang = Math.abs(wrapAngle(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x)));
    radii[i] = ang > 1e-6 ? (0.008 * track.len) / ang : 1e9;
  }
  return {
    radii,
    radiusAt(s) {
      const f = ((((s / track.len) % 1) + 1) % 1);
      return radii[Math.floor(f * BINS) % BINS];
    },
    minAhead(s, dist, count = 8) {
      let m = 1e9;
      for (let j = 0; j <= count; j += 1) {
        const r = radii[Math.floor((((s + (dist * j) / count) / track.len) % 1 + 1) % 1 * BINS) % BINS];
        if (r < m) m = r;
      }
      return m;
    },
    maxCornerSpeed(radius, drift) {
      if (radius > 1400) return H.maxSpeed;
      const mult = drift ? H.driftTurnMult : 1;
      let lo = 0;
      let hi = H.maxSpeed;
      for (let i = 0; i < 18; i += 1) {
        const v = (lo + hi) / 2;
        const yaw = H.turnRate * (1 - H.turnHighDamp * Math.min(1, v / H.maxSpeed)) * mult;
        if (v / radius <= yaw * 0.92) lo = v;
        else hi = v;
      }
      return lo;
    },
  };
}

/* ============================ 静态图层：霓虹夜城 + 赛道 ============================ */
const SIGNS = [
  { frac: 0.018, side: -1, text: 'NEON DRIFT', sub: '霓虹漂移 · 3 LAPS', color: '#ff5c8a', size: 56, dist: 66 },
  { frac: 0.105, side: -1, text: 'NITRO', sub: '漂移攒氮 · 松手喷', color: '#3ee6ff', size: 46, dist: 56 },
  { frac: 0.208, side: 1, text: 'DRIFT', sub: '弯道见真章', color: '#ffb547', size: 48, dist: 56 },
  { frac: 0.31, side: -1, text: '2P', sub: 'DUO ARCADE', color: '#ff8a3d', size: 58, dist: 56 },
  { frac: 0.43, side: 1, text: '宵夜', sub: 'WINNER DECIDES', color: '#40e6d0', size: 54, dist: 54 },
  { frac: 0.535, side: -1, text: '双人电玩街', sub: 'DUO ARCADE · 2P', color: '#ff5c8a', size: 46, dist: 62 },
  { frac: 0.66, side: 1, text: 'TURBO', sub: '压加速带 · 冲', color: '#ffd24a', size: 46, dist: 54 },
  { frac: 0.80, side: 1, text: 'NEON', sub: '夜城环线', color: '#b07cff', size: 52, dist: 54 },
  { frac: 0.915, side: -1, text: 'FINAL LAP', sub: '最后一圈', color: '#ff8a3d', size: 42, dist: 56 },
];
const NEON_WINDOW = ['#ffd9a0', '#ffd9a0', '#ff5c8a', '#3ee6ff', '#ffb547', '#b07cff', '#40e6d0'];
const ROOF_PALETTES = [
  ['#101228', '#1c1c40'],
  ['#0e1729', '#152742'],
  ['#160f2c', '#261845'],
  ['#0e1b22', '#14323c'],
  ['#170f1c', '#2b1a2b'],
  ['#111020', '#1e1938'],
];
const ROOF_SIGNS = ['NEON', '24H', 'BAR', '夜市', '拉面', 'HOTEL', '2P', 'ARCADE', '宵夜', 'TURBO', 'KTV', 'OPEN', 'DRIFT', '电玩'];

function drawGlowText(c, text, x, y, size, color, alpha = 1, font = FONT_DISPLAY, weight = 900, align = 'center', glow = 18) {
  c.save();
  c.globalAlpha *= clamp(alpha, 0, 1);
  c.font = `${weight} ${size}px ${font}`;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.shadowColor = color;
  c.shadowBlur = glow;
  c.fillStyle = color;
  c.fillText(String(text), x, y);
  c.shadowBlur = 0;
  c.fillStyle = 'rgba(255,255,255,0.82)';
  c.globalAlpha *= 0.45;
  c.fillText(String(text), x, y);
  c.restore();
}

function drawBuilding(g, x, y, w, h, rnd, kind, signs) {
  const pal = ROOF_PALETTES[Math.floor(rnd() * ROOF_PALETTES.length)];
  const neon = ['#ff5c8a', '#3ee6ff', '#ffb547', '#b07cff', '#40e6d0', '#ff8a3d'][Math.floor(rnd() * 6)];
  g.save();
  g.fillStyle = 'rgba(0,0,0,0.5)';
  rr(g, x + 8, y + 10, w, h, 12);
  g.fill();

  if (kind === 'park') {
    g.fillStyle = '#08161a';
    rr(g, x, y, w, h, 12);
    g.fill();
    g.strokeStyle = rgba('#40e6d0', 0.35);
    g.lineWidth = 2;
    rr(g, x + 2, y + 2, w - 4, h - 4, 10);
    g.stroke();
    // winding path
    g.strokeStyle = 'rgba(180,170,150,0.2)';
    g.lineWidth = 7;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(x + 12, y + h * 0.72);
    g.bezierCurveTo(x + w * 0.36, y + h * 0.3, x + w * 0.62, y + h * 0.86, x + w - 12, y + h * 0.36);
    g.stroke();
    // pond
    g.fillStyle = 'rgba(30,120,160,0.35)';
    g.beginPath();
    g.ellipse(x + w * 0.26, y + h * 0.34, w * 0.16, h * 0.14, 0.3, 0, TAU);
    g.fill();
    g.strokeStyle = 'rgba(62,230,255,0.35)';
    g.lineWidth = 1.6;
    g.stroke();
    // trees
    const trees = 8 + Math.floor(rnd() * 8);
    for (let i = 0; i < trees; i += 1) {
      const tx = x + 16 + rnd() * (w - 32);
      const ty = y + 16 + rnd() * (h - 32);
      const r = 5 + rnd() * 7;
      g.fillStyle = 'rgba(40,60,50,0.65)';
      g.beginPath();
      g.arc(tx + 2, ty + 3, r, 0, TAU);
      g.fill();
      g.shadowColor = rnd() < 0.45 ? '#40e6d0' : '#9be15d';
      g.shadowBlur = 10;
      g.fillStyle = rnd() < 0.45 ? 'rgba(64,230,208,0.45)' : 'rgba(150,220,110,0.38)';
      g.beginPath();
      g.arc(tx, ty, r, 0, TAU);
      g.fill();
      g.shadowBlur = 0;
    }
    g.restore();
    return;
  }

  if (kind === 'lot') {
    g.fillStyle = '#0c0d1c';
    rr(g, x, y, w, h, 9);
    g.fill();
    g.strokeStyle = 'rgba(255,244,230,0.1)';
    g.lineWidth = 2;
    rr(g, x + 2, y + 2, w - 4, h - 4, 8);
    g.stroke();
    g.strokeStyle = 'rgba(255,244,230,0.13)';
    g.lineWidth = 2;
    for (let px = x + 22; px < x + w - 16; px += 22) {
      g.beginPath();
      g.moveTo(px, y + 20);
      g.lineTo(px, y + h - 20);
      g.stroke();
    }
    const cars = 2 + Math.floor(rnd() * 3);
    for (let i = 0; i < cars; i += 1) {
      const cx = x + 16 + rnd() * (w - 48);
      const cy = y + 26 + rnd() * (h - 56);
      g.save();
      g.translate(cx + 11, cy + 8);
      g.rotate(Math.PI / 2 + (rnd() - 0.5) * 0.1);
      g.fillStyle = 'rgba(0,0,0,0.5)';
      rr(g, -16, -8, 32, 16, 5);
      g.fill();
      g.fillStyle = ['#3a2540', '#1c2c40', '#3c2c1c', '#243c34'][Math.floor(rnd() * 4)];
      rr(g, -15, -8, 30, 15, 5);
      g.fill();
      g.fillStyle = rgba(rnd() < 0.5 ? '#ff5c8a' : '#3ee6ff', 0.35);
      g.fillRect(-12, -2, 24, 3);
      g.restore();
    }
    if (rnd() < 0.6) {
      g.strokeStyle = rgba(neon, 0.65);
      g.lineWidth = 3;
      g.shadowColor = neon;
      g.shadowBlur = 12;
      g.beginPath();
      g.moveTo(x + 12, y + 12);
      g.lineTo(x + w - 12, y + 12);
      g.stroke();
      g.shadowBlur = 0;
    }
    g.restore();
    return;
  }

  // tower / low
  const grad = g.createLinearGradient(x, y, x + w, y + h);
  grad.addColorStop(0, pal[1]);
  grad.addColorStop(1, pal[0]);
  g.fillStyle = grad;
  rr(g, x, y, w, h, 11);
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.1)';
  g.lineWidth = 2;
  rr(g, x + 2, y + 2, w - 4, h - 4, 9);
  g.stroke();
  // inner roof
  g.fillStyle = 'rgba(0,0,0,0.24)';
  rr(g, x + 12, y + 12, w - 24, h - 24, 6);
  g.fill();

  if (kind === 'tower') {
    // window grid
    const cols = Math.max(3, Math.floor((w - 34) / 17));
    const rows = Math.max(2, Math.floor((h - 34) / 15));
    const startX = x + (w - cols * 17) / 2 + 3;
    const startY = y + (h - rows * 15) / 2 + 2;
    for (let r = 0; r < rows; r += 1) {
      for (let cI = 0; cI < cols; cI += 1) {
        const lit = rnd() < 0.36;
        if (!lit) {
          g.fillStyle = 'rgba(8,8,20,0.6)';
        } else {
          const col = NEON_WINDOW[Math.floor(rnd() * NEON_WINDOW.length)];
          g.fillStyle = rgba(col, 0.45 + rnd() * 0.35);
        }
        g.fillRect(startX + cI * 17, startY + r * 15, 8, 5);
      }
    }
    // neon trim on one side
    const side = Math.floor(rnd() * 4);
    g.strokeStyle = rgba(neon, 0.8);
    g.lineWidth = 3.2;
    g.shadowColor = neon;
    g.shadowBlur = 14;
    g.beginPath();
    if (side === 0) {
      g.moveTo(x + 10, y + 6);
      g.lineTo(x + w - 10, y + 6);
    } else if (side === 1) {
      g.moveTo(x + 6, y + 10);
      g.lineTo(x + 6, y + h - 10);
    } else if (side === 2) {
      g.moveTo(x + w - 6, y + 10);
      g.lineTo(x + w - 6, y + h - 10);
    } else {
      g.moveTo(x + 10, y + h - 6);
      g.lineTo(x + w - 10, y + h - 6);
    }
    g.stroke();
    g.shadowBlur = 0;
    // rooftop units
    const units = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < units; i += 1) {
      const ux = x + 16 + rnd() * (w - 48);
      const uy = y + 16 + rnd() * (h - 44);
      g.fillStyle = 'rgba(8,8,18,0.8)';
      rr(g, ux, uy, 20 + rnd() * 12, 12 + rnd() * 8, 3);
      g.fill();
      g.fillStyle = rgba(rnd() < 0.5 ? '#ff5c8a' : '#3ee6ff', 0.8);
      g.fillRect(ux + 4, uy + 4, 3, 3);
    }
    if (rnd() < 0.38) {
      const text = signs[Math.floor(rnd() * signs.length)];
      const fs = Math.min(40, Math.max(20, w * 0.2));
      drawGlowText(g, text, x + w * (0.32 + rnd() * 0.36), y + h * (0.42 + rnd() * 0.2), fs, neon, 0.78, /[\u4e00-\u9fff]/.test(text) ? FONT_UI : FONT_DISPLAY, 900, 'center', 12);
    }
  } else {
    // low building: roof bands / solar panels + big sign
    g.save();
    g.beginPath();
    rr(g, x + 10, y + 10, w - 20, h - 20, 5);
    g.clip();
    for (let i = 0; i < 4; i += 1) {
      g.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.12)';
      g.fillRect(x + 10, y + 12 + i * ((h - 24) / 4), w - 20, (h - 24) / 8);
    }
    // solar panels
    if (rnd() < 0.65) {
      g.strokeStyle = 'rgba(62,160,230,0.3)';
      g.lineWidth = 1.4;
      const px0 = x + 22;
      const py0 = y + 24;
      for (let r = 0; r < 3; r += 1) {
        for (let cI = 0; cI < 5; cI += 1) {
          g.fillStyle = 'rgba(20,56,92,0.55)';
          g.fillRect(px0 + cI * 20, py0 + r * 16, 17, 12);
          g.strokeRect(px0 + cI * 20, py0 + r * 16, 17, 12);
        }
      }
    }
    g.restore();
    const text = signs[Math.floor(rnd() * signs.length)];
    const fs = Math.min(42, Math.max(20, w * 0.19));
    drawGlowText(g, text, x + w * 0.62, y + h * 0.62, fs, neon, 0.85, /[\u4e00-\u9fff]/.test(text) ? FONT_UI : FONT_DISPLAY, 900, 'center', 14);
    g.strokeStyle = rgba(neon, 0.6);
    g.lineWidth = 3;
    g.shadowColor = neon;
    g.shadowBlur = 12;
    g.beginPath();
    g.moveTo(x + 10, y + 8);
    g.lineTo(x + w - 10, y + 8);
    g.stroke();
    g.shadowBlur = 0;
  }
  g.restore();
}

function drawCityGround(g, track) {
  const W = track.w;
  const H = track.h;
  const rnd = mulberry32(0x51f15e);
  g.fillStyle = '#06050f';
  g.fillRect(0, 0, W, H);
  const wash = (x, y, r, color, a) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, rgba(color, a));
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  wash(520, 320, 920, '#ff4d78', 0.17);
  wash(2480, 300, 960, '#38f3ff', 0.14);
  wash(1500, 1260, 900, '#7c5cff', 0.14);
  wash(2700, 1760, 740, '#ffb547', 0.1);
  wash(340, 1760, 660, '#ff8a3d', 0.09);
  wash(2800, 980, 520, '#40e6d0', 0.07);

  // 街道网格
  const cw = 230;
  const ch = 195;
  const x0 = 100;
  const y0 = 80;
  g.fillStyle = 'rgba(21,18,44,0.96)';
  for (let k = 0; k <= 13; k += 1) g.fillRect(x0 + k * cw - 9, 0, 18, H);
  for (let k = 0; k <= 10; k += 1) g.fillRect(0, y0 + k * ch - 9, W, 18);
  g.strokeStyle = 'rgba(255,244,230,0.075)';
  g.lineWidth = 2.4;
  g.setLineDash([13, 27]);
  for (let k = 0; k <= 13; k += 1) {
    const x = x0 + k * cw;
    g.beginPath();
    g.moveTo(x, 16);
    g.lineTo(x, H - 16);
    g.stroke();
  }
  for (let k = 0; k <= 10; k += 1) {
    const y = y0 + k * ch;
    g.beginPath();
    g.moveTo(16, y);
    g.lineTo(W - 16, y);
    g.stroke();
  }
  g.setLineDash([]);
  // 街灯小点
  for (let k = 0; k <= 13; k += 1) {
    for (let j = 0; j <= 10; j += 1) {
      const x = x0 + k * cw;
      const y = y0 + j * ch;
      g.fillStyle = rgba((k + j) % 2 ? '#ffb547' : '#3ee6ff', 0.5);
      g.beginPath();
      g.arc(x, y, 3, 0, TAU);
      g.fill();
    }
  }
  // 地面霓虹尘
  for (let i = 0; i < 280; i += 1) {
    const x = rnd() * W;
    const y = rnd() * H;
    g.fillStyle = rnd() < 0.5 ? 'rgba(255,244,230,0.055)' : 'rgba(130,160,255,0.055)';
    g.fillRect(x, y, 1.6 + rnd() * 1.6, 1.6 + rnd() * 1.6);
  }

  // 街区
  for (let ix = 0; ix < 12; ix += 1) {
    for (let iy = 0; iy < 9; iy += 1) {
      const bx = x0 + ix * cw + 27;
      const by = y0 + iy * ch + 25;
      const bw = cw - 54;
      const bh = ch - 50;
      // 中央广场留空
      if (Math.hypot(bx + bw / 2 - 1500, by + bh / 2 - 1105) < 205) continue;
      // 与赛道保持距离
      let near = Infinity;
      for (let sx = 0; sx <= 2; sx += 1) {
        for (let sy = 0; sy <= 2; sy += 1) {
          const px = bx + (bw * sx) / 2;
          const py = by + (bh * sy) / 2;
          const d = projectOnTrack(track, px, py).dist;
          if (d < near) near = d;
        }
      }
      if (near < track.half + 44) continue;
      const r = rnd();
      const kind = r < 0.52 ? 'tower' : r < 0.72 ? 'low' : r < 0.87 ? 'park' : 'lot';
      drawBuilding(g, bx, by, bw, bh, rnd, kind, ROOF_SIGNS);
    }
  }
  // 中央广场
  drawCentralMarquee(g, track);
}

function edgePath(g, pts, close = true) {
  if (!pts.length) return;
  g.beginPath();
  g.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i += 1) g.lineTo(pts[i].x, pts[i].y);
  if (close) g.closePath();
}
function roadPolygon(g, track) {
  const n = track.n;
  g.beginPath();
  g.moveTo(track.out[0].x, track.out[0].y);
  for (let i = 1; i < n; i += 1) g.lineTo(track.out[i].x, track.out[i].y);
  for (let i = n - 1; i >= 0; i -= 1) g.lineTo(track.inn[i].x, track.inn[i].y);
  g.closePath();
}

function drawCentralMarquee(g, track) {
  const cx = 1500;
  const cy = 1105;
  g.save();
  // 广场底
  g.fillStyle = 'rgba(8,7,20,0.92)';
  rr(g, cx - 310, cy - 165, 620, 330, 26);
  g.fill();
  g.strokeStyle = 'rgba(176,124,255,0.35)';
  g.lineWidth = 3;
  rr(g, cx - 306, cy - 161, 612, 322, 24);
  g.stroke();
  // 霓虹圆环
  g.save();
  g.strokeStyle = rgba('#7c5cff', 0.55);
  g.lineWidth = 6;
  g.shadowColor = '#7c5cff';
  g.shadowBlur = 26;
  g.beginPath();
  g.arc(cx, cy + 16, 140, 0, TAU);
  g.stroke();
  g.strokeStyle = rgba('#3ee6ff', 0.5);
  g.lineWidth = 2;
  g.setLineDash([16, 14]);
  g.beginPath();
  g.arc(cx, cy + 16, 162, 0, TAU);
  g.stroke();
  g.setLineDash([]);
  g.restore();
  // 广告牌
  g.fillStyle = 'rgba(0,0,0,0.55)';
  rr(g, cx - 256, cy - 70, 524, 138, 18);
  g.fill();
  const grad = g.createLinearGradient(cx - 250, cy - 68, cx + 250, cy + 68);
  grad.addColorStop(0, '#1a0c24');
  grad.addColorStop(0.5, '#100b22');
  grad.addColorStop(1, '#081a26');
  g.fillStyle = grad;
  rr(g, cx - 250, cy - 76, 500, 132, 16);
  g.fill();
  g.strokeStyle = 'rgba(255,92,138,0.8)';
  g.lineWidth = 3.5;
  g.shadowColor = '#ff5c8a';
  g.shadowBlur = 22;
  rr(g, cx - 250, cy - 76, 500, 132, 16);
  g.stroke();
  g.shadowBlur = 0;
  // 标题渐变
  g.save();
  g.font = `900 74px ${FONT_DISPLAY}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const tg = g.createLinearGradient(cx - 210, 0, cx + 210, 0);
  tg.addColorStop(0, '#ff5c8a');
  tg.addColorStop(0.5, '#fff4e6');
  tg.addColorStop(1, '#3ee6ff');
  g.shadowColor = 'rgba(255,92,138,0.8)';
  g.shadowBlur = 26;
  g.fillStyle = tg;
  g.fillText('NEON DRIFT', cx, cy - 14);
  g.shadowBlur = 0;
  g.font = `800 18px ${FONT_UI}`;
  g.fillStyle = 'rgba(255,244,230,0.82)';
  g.fillText('霓虹漂移 · 双人电玩街 · 3 LAPS / 100 SEC', cx, cy + 36);
  g.restore();
  // 顶部小灯
  for (let i = 0; i < 11; i += 1) {
    const x = cx - 225 + i * 45;
    g.fillStyle = i % 2 ? rgba('#3ee6ff', 0.9) : rgba('#ff5c8a', 0.9);
    g.shadowColor = i % 2 ? '#3ee6ff' : '#ff5c8a';
    g.shadowBlur = 12;
    g.beginPath();
    g.arc(x, cy - 86, 4, 0, TAU);
    g.fill();
  }
  g.shadowBlur = 0;
  g.restore();
}

function drawRoadBase(g, track) {
  const n = track.n;
  const rnd = mulberry32(0xa11ce);
  g.save();
  g.lineJoin = 'round';
  g.lineCap = 'round';
  // 赛道外发光（让整条环线在夜城里“亮起来”）
  g.strokeStyle = 'rgba(100,70,220,0.2)';
  g.lineWidth = 96;
  g.shadowColor = 'rgba(110,80,255,0.7)';
  g.shadowBlur = 70;
  edgePath(g, track.pts);
  g.stroke();
  g.restore();

  // 路面
  roadPolygon(g, track);
  const roadGrad = g.createLinearGradient(0, 0, track.w, track.h);
  roadGrad.addColorStop(0, '#16162e');
  roadGrad.addColorStop(0.42, '#0c0c1c');
  roadGrad.addColorStop(0.75, '#0e0e20');
  roadGrad.addColorStop(1, '#12122a');
  g.fillStyle = roadGrad;
  g.fill();

  // 路面细节
  g.save();
  roadPolygon(g, track);
  g.clip();
  // 中央浅色带
  g.strokeStyle = 'rgba(255,255,255,0.028)';
  g.lineWidth = track.half * 1.2;
  g.lineJoin = 'round';
  edgePath(g, track.pts);
  g.stroke();
  // 沥青颗粒
  for (let i = 0; i < 1300; i += 1) {
    const x = track.bbox.minX - 140 + rnd() * (track.bbox.maxX - track.bbox.minX + 280);
    const y = track.bbox.minY - 140 + rnd() * (track.bbox.maxY - track.bbox.minY + 280);
    g.fillStyle = rnd() < 0.58 ? 'rgba(255,255,255,0.05)' : 'rgba(130,180,255,0.06)';
    const s = 1 + rnd() * 2.6;
    g.fillRect(x, y, s, s);
  }
  // 轮胎痕
  for (let i = 0; i < 46; i += 1) {
    const f = rnd();
    const p = trackAt(track, f);
    const lat = (rnd() * 2 - 1) * (track.half - 26);
    const x = p.x + p.nx * lat;
    const y = p.y + p.ny * lat;
    g.save();
    g.translate(x, y);
    g.rotate(p.angle + (rnd() - 0.5) * 0.35);
    g.strokeStyle = 'rgba(4,3,10,0.32)';
    g.lineWidth = 5 + rnd() * 5;
    g.beginPath();
    g.moveTo(-30 - rnd() * 30, 0);
    g.lineTo(30 + rnd() * 30, (rnd() - 0.5) * 8);
    g.stroke();
    g.restore();
  }
  // 广告牌/路灯的霓虹倒影
  g.globalCompositeOperation = 'lighter';
  for (const sign of SIGNS) {
    const p = trackAt(track, sign.frac);
    const cxp = p.x + p.nx * sign.side * (track.half * 0.35);
    const cyp = p.y + p.ny * sign.side * (track.half * 0.35);
    const gr = g.createRadialGradient(cxp, cyp, 0, cxp, cyp, track.half * 1.5);
    gr.addColorStop(0, rgba(sign.color, 0.15));
    gr.addColorStop(1, rgba(sign.color, 0));
    g.fillStyle = gr;
    g.fillRect(cxp - track.half * 1.6, cyp - track.half * 1.6, track.half * 3.2, track.half * 3.2);
  }
  for (const pad of track.pads) {
    const gr = g.createRadialGradient(pad.x, pad.y, 0, pad.x, pad.y, 110);
    gr.addColorStop(0, 'rgba(255,181,71,0.22)');
    gr.addColorStop(1, 'rgba(255,181,71,0)');
    g.fillStyle = gr;
    g.fillRect(pad.x - 110, pad.y - 110, 220, 220);
  }
  g.globalCompositeOperation = 'source-over';
  g.restore();

  // 中央虚线
  g.save();
  g.strokeStyle = 'rgba(255,244,230,0.17)';
  g.lineWidth = 3;
  g.setLineDash([18, 34]);
  edgePath(g, track.pts);
  g.stroke();
  g.restore();

  // 路面方向箭头
  const chevFracs = [0.028, 0.14, 0.235, 0.33, 0.40, 0.47, 0.52, 0.61, 0.70, 0.79, 0.87, 0.955];
  for (const f of chevFracs) {
    const p = trackAt(track, f);
    g.save();
    g.translate(p.x, p.y);
    g.rotate(p.angle);
    g.strokeStyle = 'rgba(255,244,230,0.14)';
    g.lineWidth = 7;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (let k = 0; k < 3; k += 1) {
      const x = -40 + k * 36;
      g.beginPath();
      g.moveTo(x - 15, -27);
      g.lineTo(x + 12, 0);
      g.lineTo(x - 15, 27);
      g.stroke();
    }
    g.restore();
  }

  // 护栏
  drawBarriers(g, track);

  // 加速带底座
  for (const pad of track.pads) {
    g.save();
    g.translate(pad.x, pad.y);
    g.rotate(pad.a);
    g.fillStyle = 'rgba(0,0,0,0.48)';
    rr(g, -58, -30, 116, 68, 18);
    g.fill();
    const gr = g.createLinearGradient(-58, 0, 58, 0);
    gr.addColorStop(0, 'rgba(46,28,8,0.95)');
    gr.addColorStop(0.5, 'rgba(88,52,12,0.95)');
    gr.addColorStop(1, 'rgba(46,28,8,0.95)');
    g.fillStyle = gr;
    rr(g, -58, -34, 116, 64, 18);
    g.fill();
    g.strokeStyle = 'rgba(255,181,71,0.8)';
    g.lineWidth = 3;
    g.shadowColor = '#ffb547';
    g.shadowBlur = 16;
    rr(g, -58, -34, 116, 64, 18);
    g.stroke();
    g.shadowBlur = 0;
    for (let k = 0; k < 3; k += 1) {
      const x = -30 + k * 26;
      g.strokeStyle = 'rgba(255,214,120,0.55)';
      g.lineWidth = 6;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(x - 9, -15);
      g.lineTo(x + 8, 0);
      g.lineTo(x - 9, 15);
      g.stroke();
    }
    g.restore();
  }

  // 起跑 / 终点 / 发车格
  drawStartZone(g, track);

  // 街灯
  drawStreetLamps(g, track);

  // 广告牌
  drawBillboards(g, track);
}

function drawBarriers(g, track) {
  const n = track.n;
  g.save();
  g.lineJoin = 'round';
  g.lineCap = 'round';
  // 暗色护栏底
  for (const arr of [track.out, track.inn]) {
    g.strokeStyle = '#0a0816';
    g.lineWidth = 22;
    edgePath(g, arr);
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.06)';
    g.lineWidth = 1.6;
    edgePath(g, arr);
    g.stroke();
  }
  // 分段霓虹
  const SEG = 30;
  for (let edge = 0; edge < 2; edge += 1) {
    const arr = edge === 0 ? track.out : track.inn;
    for (let k = 0; k < SEG; k += 1) {
      const i0 = Math.floor((k * n) / SEG);
      const i1 = Math.floor(((k + 1) * n) / SEG);
      const f = (k + 0.5) / SEG;
      const wave = 0.5 - 0.5 * Math.cos(f * TAU * 2 + (edge === 0 ? 0 : 0.5));
      const col = edge === 0 ? mixHex('#ff4d78', '#ffb547', wave) : mixHex('#38f3ff', '#40e6d0', wave);
      g.save();
      g.strokeStyle = rgba(col, 0.42);
      g.lineWidth = 16;
      g.shadowColor = col;
      g.shadowBlur = 28;
      g.beginPath();
      for (let i = i0; i <= i1; i += 1) {
        const p = arr[i % n];
        if (i === i0) g.moveTo(p.x, p.y);
        else g.lineTo(p.x, p.y);
      }
      g.stroke();
      g.strokeStyle = col;
      g.lineWidth = 4.8;
      g.shadowColor = col;
      g.shadowBlur = 16;
      g.beginPath();
      for (let i = i0; i <= i1; i += 1) {
        const p = arr[i % n];
        if (i === i0) g.moveTo(p.x, p.y);
        else g.lineTo(p.x, p.y);
      }
      g.stroke();
      g.strokeStyle = 'rgba(255,250,245,0.85)';
      g.lineWidth = 1.5;
      g.shadowBlur = 0;
      g.beginPath();
      for (let i = i0; i <= i1; i += 1) {
        const p = arr[i % n];
        if (i === i0) g.moveTo(p.x, p.y);
        else g.lineTo(p.x, p.y);
      }
      g.stroke();
      g.restore();
    }
  }
  // 护栏灯珠 + 警示短线
  for (let i = 0; i < n; i += 4) {
    const deg = (i / n) * TAU * 2;
    for (let edge = 0; edge < 2; edge += 1) {
      const arr = edge === 0 ? track.out : track.inn;
      const p = arr[i];
      const nx = (p.x - track.pts[i].x) / track.half;
      const ny = (p.y - track.pts[i].y) / track.half;
      const col = edge === 0 ? mixHex('#ff4d78', '#ffb547', 0.5 - 0.5 * Math.cos(((i / n) + 0.0) * TAU * 2)) : mixHex('#38f3ff', '#40e6d0', 0.5 - 0.5 * Math.cos((i / n) * TAU * 2 + 0.5));
      g.strokeStyle = 'rgba(255,244,230,0.3)';
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(p.x + nx * 8, p.y + ny * 8);
      g.lineTo(p.x + nx * 16, p.y + ny * 16);
      g.stroke();
      if (i % 8 === 0) {
        g.fillStyle = rgba(col, 0.95);
        g.shadowColor = col;
        g.shadowBlur = 14;
        g.beginPath();
        g.arc(p.x + nx * 3, p.y + ny * 3, 4, 0, TAU);
        g.fill();
        g.shadowBlur = 0;
      }
    }
    void deg;
  }
  g.restore();
}

function drawStartZone(g, track) {
  const p = trackAtS(track, 0);
  const half = track.half;
  // 格子旗
  g.save();
  g.translate(p.x, p.y);
  g.rotate(p.angle);
  const depth = 34;
  const cols = 12;
  const sq = (half * 2) / cols;
  g.shadowColor = 'rgba(255,210,74,0.5)';
  g.shadowBlur = 24;
  for (let r = 0; r < 2; r += 1) {
    for (let cI = 0; cI < cols; cI += 1) {
      g.fillStyle = (r + cI) % 2 === 0 ? 'rgba(255,247,235,0.9)' : 'rgba(8,7,16,0.95)';
      g.fillRect(-depth + r * depth, -half + cI * sq, depth, sq + 0.5);
    }
  }
  g.shadowBlur = 0;
  g.fillStyle = 'rgba(255,210,74,0.9)';
  g.fillRect(-depth - 5, -half, 3, half * 2);
  g.fillRect(depth + 2, -half, 3, half * 2);
  g.restore();
  // 终点门柱
  for (const side of [-1, 1]) {
    const x = p.x + p.nx * side * (half + 16);
    const y = p.y + p.ny * side * (half + 16);
    g.fillStyle = '#0e0c1e';
    rr(g, x - 11, y - 11, 22, 22, 6);
    g.fill();
    g.strokeStyle = 'rgba(255,210,74,0.85)';
    g.lineWidth = 2.4;
    g.shadowColor = '#ffd24a';
    g.shadowBlur = 14;
    rr(g, x - 11, y - 11, 22, 22, 6);
    g.stroke();
    g.shadowBlur = 0;
    g.fillStyle = '#fff4e6';
    g.beginPath();
    g.arc(x, y, 4.5, 0, TAU);
    g.fill();
  }
  // START / FINISH 字样（外侧）
  g.save();
  const sp = trackAtS(track, 0);
  g.translate(sp.x + sp.nx * (half + 46), sp.y + sp.ny * (half + 46));
  let ang = sp.angle;
  if (Math.cos(ang) < 0) ang += Math.PI;
  g.rotate(ang);
  drawGlowText(g, 'START · FINISH', 0, 0, 24, '#ffd24a', 0.9, FONT_DISPLAY, 800, 'center', 14);
  g.restore();
  // 发车格
  const startS = track.len - START_BACK;
  for (let slot = 0; slot < 2; slot += 1) {
    const gp = trackAtS(track, startS);
    const lat = slot === 0 ? -START_LATERAL : START_LATERAL;
    const x = gp.x + gp.nx * lat;
    const y = gp.y + gp.ny * lat;
    g.save();
    g.translate(x, y);
    g.rotate(gp.angle);
    const col = P_COLORS[slot];
    g.strokeStyle = rgba(col, 0.62);
    g.lineWidth = 3.2;
    g.shadowColor = col;
    g.shadowBlur = 12;
    g.beginPath();
    // 半包围括号
    g.moveTo(-30, 22);
    g.lineTo(-30, -22);
    g.lineTo(18, -22);
    g.moveTo(34, 22);
    g.lineTo(34, -22);
    g.lineTo(-10, 22);
    g.moveTo(-30, 22);
    g.lineTo(-8, 22);
    g.stroke();
    g.shadowBlur = 0;
    g.font = `800 15px ${FONT_DISPLAY}`;
    g.fillStyle = rgba(col, 0.85);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(P_TAGS[slot], 4, 0);
    g.restore();
  }
  // 路面上写 NEON DRIFT
  const tp = trackAtS(track, track.len - 300);
  g.save();
  g.translate(tp.x, tp.y);
  let ta = tp.angle;
  if (Math.cos(ta) < 0) ta += Math.PI;
  g.rotate(ta);
  g.font = `900 54px ${FONT_DISPLAY}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = 'rgba(255,244,230,0.13)';
  g.fillText('NEON DRIFT', 0, -26);
  g.font = `800 20px ${FONT_UI}`;
  g.fillStyle = 'rgba(255,244,230,0.12)';
  g.fillText('3 LAPS  ·  FIRST TO THE LINE', 0, 22);
  g.restore();
}

function drawStreetLamps(g, track) {
  const count = 26;
  for (let i = 0; i < count; i += 1) {
    const frac = (i + 0.5) / count;
    const side = i % 2 === 0 ? 1 : -1;
    const p = trackAt(track, frac);
    const lx = p.x + p.nx * side * (track.half + 34);
    const ly = p.y + p.ny * side * (track.half + 34);
    // 路面光晕
    g.save();
    g.globalCompositeOperation = 'lighter';
    const gr = g.createRadialGradient(p.x + p.nx * side * (track.half - 46), p.y + p.ny * side * (track.half - 46), 0, p.x + p.nx * side * (track.half - 46), p.y + p.ny * side * (track.half - 46), 168);
    gr.addColorStop(0, 'rgba(255,206,140,0.17)');
    gr.addColorStop(0.5, 'rgba(255,190,120,0.07)');
    gr.addColorStop(1, 'rgba(255,190,120,0)');
    g.fillStyle = gr;
    g.fillRect(p.x - 190, p.y - 190, 380, 380);
    g.restore();
    // 灯杆
    g.fillStyle = '#14122a';
    rr(g, lx - 8, ly - 8, 16, 16, 5);
    g.fill();
    g.strokeStyle = 'rgba(255,244,230,0.22)';
    g.lineWidth = 2;
    rr(g, lx - 8, ly - 8, 16, 16, 5);
    g.stroke();
    g.fillStyle = 'rgba(255,230,180,0.95)';
    g.shadowColor = '#ffd9a0';
    g.shadowBlur = 18;
    g.beginPath();
    g.arc(lx, ly, 5, 0, TAU);
    g.fill();
    g.shadowBlur = 0;
  }
}

function drawBillboards(g, track) {
  for (const sign of SIGNS) {
    const p = trackAt(track, sign.frac);
    g.save();
    g.font = `900 ${sign.size}px ${/[\u4e00-\u9fff]/.test(sign.text) ? FONT_UI : FONT_DISPLAY}`;
    const tw = g.measureText(sign.text).width;
    g.font = `700 ${Math.max(13, sign.size * 0.32)}px ${FONT_UI}`;
    const sw = g.measureText(sign.sub).width;
    const bw = Math.max(tw, sw, 150) + 56;
    const bh = sign.size * 1.2 + 54;
    const dist = track.half + 22 + bh / 2 + sign.dist * 0.25;
    const bx = p.x + p.nx * sign.side * dist;
    const by = p.y + p.ny * sign.side * dist;
    let ang = p.angle;
    if (Math.cos(ang) < 0) ang += Math.PI;
    g.translate(bx, by);
    g.rotate(ang);
    // 投影
    g.fillStyle = 'rgba(0,0,0,0.55)';
    rr(g, -bw / 2 + 8, -bh / 2 + 10, bw, bh, 14);
    g.fill();
    // 灯板
    const gr = g.createLinearGradient(-bw / 2, -bh / 2, bw / 2, bh / 2);
    gr.addColorStop(0, '#0d0b1e');
    gr.addColorStop(1, '#070612');
    g.fillStyle = gr;
    rr(g, -bw / 2, -bh / 2, bw, bh, 14);
    g.fill();
    g.strokeStyle = rgba(sign.color, 0.85);
    g.lineWidth = 3.4;
    g.shadowColor = sign.color;
    g.shadowBlur = 20;
    rr(g, -bw / 2, -bh / 2, bw, bh, 14);
    g.stroke();
    g.shadowBlur = 0;
    // 文字
    g.font = `900 ${sign.size}px ${/[\u4e00-\u9fff]/.test(sign.text) ? FONT_UI : FONT_DISPLAY}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.shadowColor = sign.color;
    g.shadowBlur = 18;
    g.fillStyle = sign.color;
    g.fillText(sign.text, 0, -bh * 0.1);
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(255,255,255,0.72)';
    g.fillText(sign.text, 0, -bh * 0.1);
    g.font = `700 ${Math.max(13, sign.size * 0.3)}px ${FONT_UI}`;
    g.fillStyle = 'rgba(255,244,230,0.72)';
    g.fillText(sign.sub, 0, bh * 0.28);
    // 两侧灯珠
    for (const sx of [-1, 1]) {
      g.fillStyle = rgba(sign.color, 0.95);
      g.shadowColor = sign.color;
      g.shadowBlur = 12;
      g.beginPath();
      g.arc(sx * (bw / 2 - 10), -bh / 2 + 9, 3.2, 0, TAU);
      g.fill();
    }
    g.shadowBlur = 0;
    g.restore();
  }
}

function buildBase(track, baseScale) {
  const cv = document.createElement('canvas');
  cv.width = Math.max(2, Math.round(track.w * baseScale));
  cv.height = Math.max(2, Math.round(track.h * baseScale));
  const g = cv.getContext('2d');
  if (!g) return cv;
  g.scale(baseScale, baseScale);
  drawCityGround(g, track);
  drawRoadBase(g, track);
  // Season 2：按赛道主题做一层色调（旧港橙青 / 雨夜冰蓝 / 隧道金紫）
  if (track.theme) {
    try {
      g.save();
      g.globalCompositeOperation = 'soft-light';
      g.fillStyle = rgba(track.theme.glow, 0.18);
      g.fillRect(0, 0, track.w, track.h);
      g.globalCompositeOperation = 'screen';
      g.fillStyle = rgba(track.theme.accent, 0.055);
      g.fillRect(0, 0, track.w, track.h);
      g.restore();
    } catch {
      /* ignore */
    }
  }
  return cv;
}

/* ============================ 客户端渲染器 ============================ */
export default {
  id: 'neon-drift',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage) throw new Error('neon-drift: 缺少 stage');
    const canvas = document.createElement('canvas');
    const root = document.createElement('div');
    root.className = 'nd-root';
    root.appendChild(canvas);
    root.insertAdjacentHTML(
      'beforeend',
      `<div class="nd-touch" aria-hidden="true">
        <button type="button" class="nd-tbtn nd-tbtn--left" tabindex="-1" aria-label="左转">◀</button>
        <button type="button" class="nd-tbtn nd-tbtn--drift" tabindex="-1" aria-label="漂移"><b>漂移</b><i>DRIFT</i></button>
        <button type="button" class="nd-tbtn nd-tbtn--right" tabindex="-1" aria-label="右转">▶</button>
      </div>
      <div class="nd-hint" role="note"></div>
      <div class="nd-grid" hidden>
        <div class="nd-grid__card" role="dialog" aria-label="选道选车">
          <div class="nd-grid__head">
            <span class="nd-grid__kicker">GRID SELECT <i>·</i> 选道选车</span>
            <span class="nd-grid__clock" data-nd-clock>4s</span>
          </div>
          <h3 class="nd-grid__title">今晚跑哪条街？</h3>
          <p class="nd-grid__sub">两人各选赛道与车型：同一条直接开跑；不同就由系统抽签；都没选就随机。倒计时结束自动发车。</p>
          <div class="nd-grid__section">
            <div class="nd-grid__label"><span>赛道</span><em>TRACK</em></div>
            <div class="nd-grid__tracks" data-nd-tracks></div>
          </div>
          <div class="nd-grid__section">
            <div class="nd-grid__label"><span>车型</span><em>CAR</em></div>
            <div class="nd-grid__cars" data-nd-cars></div>
          </div>
          <div class="nd-grid__foot">
            <span class="nd-grid__keys" data-nd-keys></span>
            <button type="button" class="nd-grid__lock" data-nd-lock>锁定出发</button>
          </div>
        </div>
      </div>`
    );
    stage.appendChild(root);
    const c2d = canvas.getContext('2d');
    if (!c2d) throw new Error('neon-drift: Canvas 2D 不可用');
    const hintEl = root.querySelector('.nd-hint');
    const touchEl = root.querySelector('.nd-touch');
    const btnLeft = root.querySelector('.nd-tbtn--left');
    const btnRight = root.querySelector('.nd-tbtn--right');
    const btnDrift = root.querySelector('.nd-tbtn--drift');
    const gridEl = root.querySelector('.nd-grid');
    const gridTracksEl = root.querySelector('[data-nd-tracks]');
    const gridCarsEl = root.querySelector('[data-nd-cars]');
    const gridClockEl = root.querySelector('[data-nd-clock]');
    const gridLockEl = root.querySelector('[data-nd-lock]');
    const gridKeysEl = root.querySelector('[data-nd-keys]');

    const mySlot = ctx.mySlot === 1 ? 1 : 0;
    const players = [{ slot: 0, name: '玩家一' }, { slot: 1, name: '玩家二' }];
    if (Array.isArray(ctx.players)) {
      for (const p of ctx.players) {
        if (!p) continue;
        const s = p.slot === 1 ? 1 : p.slot === 0 ? 0 : -1;
        if (s < 0) continue;
        const nm = String(p.name == null ? '' : p.name).replace(/\s+/g, ' ').trim();
        if (nm) players[s].name = Array.from(nm).slice(0, 10).join('');
      }
    }

    const reduceMotion = (() => {
      try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch {
        return false;
      }
    })();

    /* ---------- 状态 ---------- */
    const fallbackRaw = buildFallbackTrack();
    const S = {
      destroyed: false,
      mySlot,
      players,
      track: prepareTrack(fallbackRaw),
      trackSig: 'fallback',
      trackFromServer: false,
      bot: null,
      raceMs: 100000,
      laps: 3,
      leftMs: 100000,
      elapsedMs: 0,
      keys: new Set(),
      touch: { left: false, right: false, drift: false },
      touchPids: { left: null, right: null, drift: null },
      hintTimer: null,
      hintHidden: false,
      lastKey: '',
      lastSentAt: 0,
      isTouch: false,
      view: {
        w: 800, h: 600, dpr: 1, mode: 'full', scale: 1, ox: 0, oy: 0,
        compact: false, portrait: false, short: false, touch: false, controlsH: 0,
        camX: 1500, camY: 1000,
      },
      base: null,
      baseScale: 0,
      baseTrack: null,
      fx: null,
      fxKey: '',
      auto: { enabled: AUTO_PARAM, driftHold: false },
      // Season 2：选道选车
      pick: { track: PICK_PARAM.track, car: PICK_PARAM.car },
      trackList: [],
      carTypes: [],
      grid: {
        attempted: false,
        waiting: false,
        attemptedAt: 0,
        open: false,
        left: 0,
        track: 0,
        picks: [-1, -1],
        carPicks: [-1, -1],
        locked: [0, 0],
        localLocked: false,
        seenOpen: false,
        openAt: 0,
      },
      lastStateVis: 0,
      vis: {
        time: 0,
        ready: false,
        raw: null,
        cars: [],
        over: null,
        finishAt: -99,
        goAt: -99,
        finalAt: -99,
        shake: 0,
        flash: null,
        particles: [],
        skids: [],
        rings: [],
        floats: [],
        banners: [],
        confetti: [],
        padFlash: [0, 0, 0, 0],
        cam: { x: 1500, y: 1000, init: false },
        tagPulse: [0, 0],
      },
    };
    S.vis.cars = [makeVisCar(0), makeVisCar(1)];
    S.bot = buildBotPlan(S.track);
    S.isTouch = (() => {
      try {
        return window.matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints || 0) > 0;
      } catch {
        return false;
      }
    })();

    function makeVisCar(slot) {
      const gp = trackAtS(S.track, S.track.len - START_BACK);
      const lat = slot === 0 ? -START_LATERAL : START_LATERAL;
      const x = gp.x + gp.nx * lat;
      const y = gp.y + gp.ny * lat;
      return {
        x, y, a: gp.angle, tx: x, ty: y, ta: gp.angle,
        speed: 0, charge: 0, chargeShown: 0, boost: 0, drifting: 0, lap: 0, prog: 0, rank: slot,
        finished: 0, lapTime: 0, bestLap: 0, fresh: true,
        mvx: 0, mvy: 0, lastTx: x, lastTy: y, lastStateAt: 0,
        combo: 0, gear: 1, driftScore: 0, air: 0, oil: 0, carType: 0,
      };
    }

    /* ---------- 音效 ---------- */
    let lastSfxAt = {};
    function sfx(name, opts) {
      try {
        const now = performance.now();
        if (lastSfxAt[name] && now - lastSfxAt[name] < 24) return;
        lastSfxAt[name] = now;
        audio.sfx?.(name, opts || {});
      } catch {
        /* ignore */
      }
    }
    function panForSlot(slot) {
      return mySlot === slot ? -0.25 : 0.25;
    }
    function gainFor(slot) {
      return mySlot === slot ? 1 : 0.5;
    }

    /* ---------- 布局 ---------- */
    function layout() {
      if (S.destroyed) return;
      const rect = root.getBoundingClientRect();
      const w = Math.max(240, Math.floor(rect.width || stage.clientWidth || window.innerWidth || 800));
      const h = Math.max(200, Math.floor(rect.height || stage.clientHeight || window.innerHeight || 600));
      let dpr = Math.min(window.devicePixelRatio || 1, 2);
      const maxPixels = 4.2e6;
      if (w * h * dpr * dpr > maxPixels) dpr = Math.max(1, Math.sqrt(maxPixels / (w * h)));
      const view = S.view;
      view.w = w;
      view.h = h;
      view.dpr = dpr;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      view.touch = S.isTouch;
      view.compact = w < 680;
      view.portrait = h >= w * 1.04;
      view.short = h < 520;
      root.classList.toggle('nd-touch-on', view.touch);
      root.classList.toggle('nd-portrait', view.portrait);
      root.classList.toggle('nd-short', view.short);
      const bb = S.track.vbbox;
      const topPad = view.compact ? 64 : 78;
      const bottomPad = view.compact ? 14 : 22;
      const sidePad = view.compact ? 10 : 28;
      const fit = Math.min((w - sidePad * 2) / (bb.maxX - bb.minX), (h - topPad - bottomPad) / (bb.maxY - bb.minY));
      view.mode = Math.max(0.01, fit) * 64 >= 15 ? 'full' : 'follow';
      root.classList.toggle('nd-follow', view.mode === 'follow');
      if (view.mode === 'full') {
        view.scale = Math.max(0.05, fit);
        view.ox = (w - (bb.maxX - bb.minX) * view.scale) / 2 - bb.minX * view.scale;
        view.oy = topPad + (h - topPad - bottomPad - (bb.maxY - bb.minY) * view.scale) / 2 - bb.minY * view.scale;
        view.controlsH = 0;
      } else {
        view.scale = clamp(Math.min(w / 1180, h / 1080), 0.2, 0.62);
        view.ox = 0;
        view.oy = 0;
        view.controlsH = view.touch ? (view.short ? 94 : 138) : 0;
      }
      // 静态图层
      const bs = clamp(view.scale * dpr * 1.15, 0.6, 0.9);
      if (!S.base || S.baseTrack !== S.track || Math.abs(bs - S.baseScale) > 0.07) {
        S.baseScale = bs;
        S.baseTrack = S.track;
        S.base = buildBase(S.track, bs);
      }
      // 屏幕叠加层（暗角 + 扫描线）
      const fxKey = `${w}x${h}@${dpr}`;
      if (S.fxKey !== fxKey) {
        S.fxKey = fxKey;
        S.fx = buildFx(w, h, dpr, reduceMotion);
      }
      if (hintEl) {
        hintEl.textContent = view.touch
          ? '自动油门 · 左右转向 · 按住漂移过弯攒氮气，松开喷氮'
          : 'W/↑ 油门 · S/↓ 刹车 · A D / ← → 转向 · Shift / 空格 漂移（按住过弯攒氮 · 松开喷氮）';
      }
    }

    function buildFx(w, h, dpr, calm) {
      const cv = document.createElement('canvas');
      cv.width = Math.max(2, Math.round(w * dpr));
      cv.height = Math.max(2, Math.round(h * dpr));
      const g = cv.getContext('2d');
      if (!g) return cv;
      g.scale(dpr, dpr);
      const vg = g.createRadialGradient(w / 2, h * 0.48, Math.min(w, h) * 0.34, w / 2, h * 0.48, Math.max(w, h) * 0.78);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(0.62, 'rgba(0,0,0,0.16)');
      vg.addColorStop(1, 'rgba(0,0,0,0.62)');
      g.fillStyle = vg;
      g.fillRect(0, 0, w, h);
      if (!calm) {
        g.fillStyle = 'rgba(0,0,0,0.11)';
        for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
      }
      return cv;
    }

    /* ---------- 粒子 / 屏幕效果 ---------- */
    function addParticle(p) {
      const vis = S.vis;
      const max = reduceMotion ? 180 : 460;
      if (vis.particles.length >= max) vis.particles.shift();
      vis.particles.push(p);
    }
    function addRing(x, y, color, r0, r1, life = 0.45, width = 4) {
      S.vis.rings.push({ x, y, color, r0, r1, life, maxLife: life, width });
      if (S.vis.rings.length > 24) S.vis.rings.shift();
    }
    function addFloat(x, y, text, color, opts = {}) {
      S.vis.floats.push({ x, y, text, color, life: opts.life || 0.9, maxLife: opts.life || 0.9, size: opts.size || 24, rise: opts.rise || 46 });
      if (S.vis.floats.length > 12) S.vis.floats.shift();
    }
    function addBanner(kind, text, sub, color, opts = {}) {
      const vis = S.vis;
      vis.banners = vis.banners.filter((b) => b.kind !== kind);
      vis.banners.push({
        kind, text, sub: sub || '', color,
        at: vis.time, dur: opts.dur ?? 1.35,
        y: opts.y ?? 0.33, size: opts.size ?? 0, slot: opts.slot,
      });
      if (vis.banners.length > 5) vis.banners.shift();
    }
    function spawnSparks(x, y, color, count, power = 1, dir = null) {
      const n = reduceMotion ? Math.max(2, Math.round(count * 0.35)) : count;
      for (let i = 0; i < n; i += 1) {
        const ang = dir === null ? Math.random() * TAU : dir + (Math.random() - 0.5) * 1.7;
        const sp = (140 + Math.random() * 480) * power;
        addParticle({
          kind: 'spark', x, y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp,
          life: 0.22 + Math.random() * 0.34, maxLife: 0.56, size: 1.6 + Math.random() * 2.2,
          color, drag: 2.6, gravity: 0,
        });
      }
    }
    function spawnSmoke(x, y, color, count = 1, power = 1) {
      const n = reduceMotion ? (count > 0 ? 1 : 0) : count;
      for (let i = 0; i < n; i += 1) {
        addParticle({
          kind: 'smoke', x: x + (Math.random() - 0.5) * 8, y: y + (Math.random() - 0.5) * 8,
          vx: (Math.random() - 0.5) * 46, vy: (Math.random() - 0.5) * 46,
          life: 0.42 + Math.random() * 0.42, maxLife: 0.84, size: 8 + Math.random() * 10,
          grow: 30 * power, color: color || '#cfd8ff', drag: 1.4, alpha: 0.13 + Math.random() * 0.1,
        });
      }
    }
    function spawnConfetti(colors, count) {
      const vis = S.vis;
      const w = S.view.w;
      const h = S.view.h;
      const n = reduceMotion ? Math.min(22, count) : count;
      for (let i = 0; i < n; i += 1) {
        const fromCenter = i % 5 === 0;
        const side = i % 2 === 0 ? 0 : 1;
        const ox = fromCenter ? w * (0.32 + Math.random() * 0.36) : side === 0 ? w * 0.04 + Math.random() * w * 0.14 : w * 0.82 + Math.random() * w * 0.14;
        const oy = fromCenter ? h * 0.34 + Math.random() * 26 : h * 0.96 + Math.random() * 10;
        const ang = fromCenter ? -Math.PI / 2 + (Math.random() - 0.5) * 1.9 : -Math.PI / 2 + (side === 0 ? 1 : -1) * (0.25 + Math.random() * 0.6);
        const sp = (fromCenter ? 300 : 520) + Math.random() * 680;
        vis.confetti.push({
          x: ox, y: oy, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp,
          rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 12,
          w: 5 + Math.random() * 6, h: 8 + Math.random() * 9,
          color: colors[Math.floor(Math.random() * colors.length)],
          life: 2.2 + Math.random() * 1.6, maxLife: 3.8,
        });
      }
      if (vis.confetti.length > 190) vis.confetti.splice(0, vis.confetti.length - 190);
    }

    /* ---------- Season 2：选道选车（服务端权威；客户端只发 select 与渲染） ---------- */
    let gridUiSig = '';
    function escHtml(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }
    function sendSelect(patch) {
      try {
        ctx.net?.sendInput?.({ type: 'select', ...patch });
      } catch {
        /* ignore */
      }
    }
    function gridTrackCount() {
      return Math.max(1, S.trackList.length || 3);
    }
    function gridCarCount() {
      return Math.max(1, S.carTypes.length || 3);
    }
    function pickTrack(idx) {
      const n = gridTrackCount();
      const next = ((Math.floor(num(idx, 0)) % n) + n) % n;
      if (next === S.pick.track && !S.grid.localLocked) return;
      S.pick.track = next;
      S.grid.localLocked = false;
      sendSelect({ track: next, car: S.pick.car });
      sfx('ui-click', { gain: 0.32 });
      syncGridUi(true);
    }
    function pickCar(idx) {
      const n = gridCarCount();
      const next = ((Math.floor(num(idx, 0)) % n) + n) % n;
      if (next === S.pick.car && !S.grid.localLocked) return;
      S.pick.car = next;
      S.grid.localLocked = false;
      sendSelect({ track: S.pick.track, car: next });
      sfx('ui-click', { gain: 0.32 });
      syncGridUi(true);
    }
    function lockPick() {
      if (!S.grid.open || S.grid.localLocked || S.vis.over) return;
      S.grid.localLocked = true;
      sendSelect({ track: S.pick.track, car: S.pick.car, lock: true });
      sfx('ui-ready', { gain: 0.55 });
      syncGridUi(true);
    }
    function handleGridKey(e) {
      const code = e.code || '';
      const isTrack = code === 'KeyA' || code === 'ArrowLeft' || code === 'KeyD' || code === 'ArrowRight';
      const isCar = code === 'KeyW' || code === 'ArrowUp' || code === 'KeyS' || code === 'ArrowDown';
      const isLock = code === 'Space' || code === 'Enter' || code === 'NumpadEnter';
      if (!isTrack && !isCar && !isLock) return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      if (e.repeat) return;
      try {
        audio.unlock?.();
      } catch {
        /* ignore */
      }
      if (isTrack) pickTrack(S.pick.track + (code === 'KeyA' || code === 'ArrowLeft' ? -1 : 1));
      else if (isCar) pickCar(S.pick.car + (code === 'KeyW' || code === 'ArrowUp' ? -1 : 1));
      else lockPick();
    }
    function onGridClick(e) {
      if (!S.grid.open) return;
      const t = e.target && e.target.closest ? e.target.closest('[data-nd-track],[data-nd-car],[data-nd-lock]') : null;
      if (!t) return;
      if (t.disabled) return;
      e.preventDefault();
      try {
        audio.unlock?.();
      } catch {
        /* ignore */
      }
      if (t.hasAttribute('data-nd-track')) pickTrack(Number(t.getAttribute('data-nd-track')));
      else if (t.hasAttribute('data-nd-car')) pickCar(Number(t.getAttribute('data-nd-car')));
      else lockPick();
    }
    root.addEventListener('click', onGridClick);
    function syncGridUi(force = false) {
      const open = !!S.grid.open;
      root.classList.toggle('is-grid', open);
      if (!open) {
        if (!gridEl.hidden) gridEl.hidden = true;
        gridUiSig = '';
        return;
      }
      if (!S.trackList.length) return;
      const secLeft = S.grid.left <= 0 ? 0 : Math.ceil(S.grid.left / 1000);
      const sig = [
        secLeft,
        S.grid.track,
        S.grid.picks.join(','),
        S.grid.carPicks.join(','),
        S.grid.locked.join(','),
        S.pick.track,
        S.pick.car,
        S.grid.localLocked ? 1 : 0,
        S.trackList.map((t) => `${t.i}:${t.n}`).join('|'),
        S.carTypes.map((c) => `${c.i}:${c.n}`).join('|'),
        S.isTouch ? 1 : 0,
        players.map((p) => p.name).join('|'),
      ].join(';');
      if (!force && sig === gridUiSig) return;
      gridUiSig = sig;
      gridEl.hidden = false;
      gridTracksEl.innerHTML = S.trackList
        .map((t) => {
          const cls = ['nd-gtrack'];
          if (S.grid.track === t.i) cls.push('is-preview');
          if (S.pick.track === t.i) cls.push('is-local');
          if (S.grid.picks[0] === t.i) cls.push('is-p1');
          if (S.grid.picks[1] === t.i) cls.push('is-p2');
          return `<button type="button" class="${cls.join(' ')}" data-nd-track="${num(t.i, 0)}" style="--tr:${escHtml(t.c || '#ff8a3d')};--tr2:${escHtml(t.c2 || '#40e6d0')}">
            <span class="nd-gtrack__no">${String(num(t.i, 0) + 1).padStart(2, '0')}</span>
            <span class="nd-gtrack__name">${escHtml(t.n)}<em>${escHtml(t.e)}</em></span>
            <span class="nd-gtrack__stars">${'★'.repeat(Math.max(1, Math.min(5, num(t.s, 2))))}</span>
            <span class="nd-gtrack__desc">${escHtml(t.d || '')}</span>
            <span class="nd-gtrack__picks">${S.grid.picks[0] === t.i ? `<b class="is-p1">${escHtml(players[0].name)}</b>` : ''}${S.grid.picks[1] === t.i ? `<b class="is-p2">${escHtml(players[1].name)}</b>` : ''}</span>
          </button>`;
        })
        .join('');
      gridCarsEl.innerHTML = S.carTypes
        .map((car) => {
          const cls = ['nd-gcar'];
          if (S.pick.car === car.i) cls.push('is-local');
          if (S.grid.carPicks[0] === car.i) cls.push('is-p1');
          if (S.grid.carPicks[1] === car.i) cls.push('is-p2');
          return `<button type="button" class="${cls.join(' ')}" data-nd-car="${num(car.i, 0)}" style="--cr:${escHtml(car.c || '#ff8a3d')}">
            <span class="nd-gcar__dot"></span>
            <span class="nd-gcar__name">${escHtml(car.n)}<em>${escHtml(car.e)}</em></span>
            <span class="nd-gcar__desc">${escHtml(car.d || '')}</span>
          </button>`;
        })
        .join('');
      if (gridClockEl) gridClockEl.textContent = `${secLeft}s`;
      const mineLocked = S.grid.localLocked || S.grid.locked[mySlot] === 1;
      if (gridLockEl) {
        gridLockEl.disabled = mineLocked;
        gridLockEl.classList.toggle('is-locked', mineLocked);
        gridLockEl.textContent = mineLocked ? (S.grid.locked[0] && S.grid.locked[1] ? '发车！' : '已锁定 · 等对手') : '锁定出发';
      }
      if (gridKeysEl) {
        gridKeysEl.textContent = S.isTouch
          ? '点选赛道与车型 · 锁定出发（倒计时结束自动发车）'
          : 'A/D 或 ←/→ 选赛道 · W/S 或 ↑/↓ 选车型 · 空格/Enter 锁定 · 也可直接点选';
      }
    }
    // 首次快照后尝试进入选道（新客户端才发 select；旧客户端/旧服务端不发）
    function tryOpenGrid() {
      if (S.grid.attempted || S.vis.over || S.destroyed) return;
      const raw = S.vis.raw;
      if (!raw || raw.phase !== 'racing') return;
      if (!Array.isArray(S.trackList) || !S.trackList.length) return;
      S.grid.attempted = true;
      if (S.grid.open) {
        S.grid.seenOpen = true;
        return;
      }
      if (num(raw.elapsed, 0) > 650) return; // 已起跑一小段（例如旧服务端/迟到的标签页）→ 不选道，直接比赛
      S.grid.waiting = true;
      S.grid.attemptedAt = performance.now();
      sendSelect({ track: S.pick.track, car: S.pick.car });
    }

    /* ---------- 输入 ---------- */
    let sendCount = 0;
    function buildInput() {
      if (S.auto.enabled) {
        const a = computeAutoInput();
        if (a) return a;
      }
      const k = S.keys;
      const t = S.touch;
      const left = k.has('KeyA') || k.has('ArrowLeft') || t.left;
      const right = k.has('KeyD') || k.has('ArrowRight') || t.right;
      const up = k.has('KeyW') || k.has('ArrowUp');
      const down = k.has('KeyS') || k.has('ArrowDown');
      const drift = k.has('ShiftLeft') || k.has('ShiftRight') || k.has('Space') || t.drift;
      let throttle = up ? 1 : 0;
      let brake = down ? 1 : 0;
      if (S.view.touch && !up && !down) throttle = 1; // 手机自动油门
      return { type: 'input', throttle, brake, steer: (right ? 1 : 0) - (left ? 1 : 0), drift };
    }
    function pushInput(force = false) {
      if (S.vis.over || S.destroyed) return;
      // 首帧快照到达前不发输入：避免一帧全 0 中性输入抢在 select 之前到达服务器
      if (!S.vis.ready) return;
      // 选道期间（或等待选道界面打开时）绝不发驾驶输入，否则服务端会立刻结束选道
      if (S.grid.open || S.grid.waiting) return;
      const view = S.view;
      if (!view || !view.w) return;
      let inp;
      try {
        inp = buildInput();
      } catch {
        return;
      }
      const key = `${inp.throttle}|${inp.brake}|${inp.steer}|${inp.drift}`;
      const now = performance.now();
      if (!force && key === S.lastKey && now - S.lastSentAt < 90) return;
      S.lastKey = key;
      S.lastSentAt = now;
      try {
        ctx.net?.sendInput?.(inp);
        sendCount += 1;
      } catch {
        /* ignore */
      }
    }
    function clearInputState(sendNeutral = true) {
      S.keys.clear();
      S.touch.left = false;
      S.touch.right = false;
      S.touch.drift = false;
      for (const b of [btnLeft, btnRight, btnDrift]) {
        try {
          b.classList.remove('is-down');
        } catch {
          /* ignore */
        }
      }
      if (sendNeutral && S.vis.ready && !S.vis.over && !S.grid.open && !S.grid.waiting) {
        S.lastKey = '';
        try {
          ctx.net?.sendInput?.({ type: 'input', throttle: 0, brake: 0, steer: 0, drift: false });
        } catch {
          /* ignore */
        }
      }
    }

    /* ---------- 自动驾驶（E2E / 调试；只通过正常输入接口发送） ---------- */
    function computeAutoInput() {
      const vis = S.vis;
      const raw = vis.raw;
      if (!vis.ready || !raw || raw.phase === 'finished' || vis.over) return null;
      const p = raw.players && raw.players[S.mySlot];
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.a)) return null;
      const track = S.track;
      const plan = S.bot;
      const speed = num(p.speed, 0);
      const s = projectOnTrack(track, p.x, p.y).s;
      const look = 100 + speed * 0.36;
      const tgt = trackAt(track, ((s + look) / track.len) % 1);
      const lane = S.mySlot === 0 ? -30 : 30;
      const ttx = tgt.x + tgt.nx * lane;
      const tty = tgt.y + tgt.ny * lane;
      let steer = wrapAngle(Math.atan2(tty - p.y, ttx - p.x) - p.a) * 2.5;
      steer = clamp(steer, -1, 1);
      const nearR = plan.minAhead(s + 30, 180 + speed * 0.35, 8);
      const auto = S.auto;
      if (auto.driftHold) {
        if (Math.abs(steer) < 0.2) auto.driftHold = false;
      } else if (Math.abs(steer) > 0.42 && speed > H.driftMinSpeed * 1.25 && nearR < 560) {
        auto.driftHold = true;
      }
      const drift = auto.driftHold && !S.vis.over;
      const ahead = 120 + speed * 0.55;
      let target = num(p.boost, 0) > 0 ? H.maxSpeed * H.boostMult : H.maxSpeed;
      for (let j = 0; j <= 16; j += 1) {
        const radius = plan.radiusAt(s + (ahead * j) / 16);
        if (radius > 1400) continue;
        const lim = plan.maxCornerSpeed(radius, drift);
        if (lim < target) target = lim;
      }
      const brake = speed > target * 1.02 ? 1 : 0;
      return { type: 'input', throttle: brake ? 0 : 1, brake, steer, drift };
    }

    /* ---------- 键盘 / 触控 ---------- */
    const KEY_CODES = new Set([
      'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space',
    ]);
    function onKeyDown(e) {
      if (S.vis.over || S.destroyed) return;
      if (isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (S.grid.open) {
        // 选道界面：A/D 选赛道、W/S 选车型、空格/Enter 锁定（不进入驾驶键状态）
        handleGridKey(e);
        return;
      }
      const code = e.code || '';
      if (!KEY_CODES.has(code)) return;
      if (code === 'Space' || code.startsWith('Arrow')) e.preventDefault();
      S.keys.add(code);
      try {
        audio.unlock?.();
      } catch {
        /* ignore */
      }
      pushInput(true);
    }
    function onKeyUp(e) {
      const code = e.code || '';
      if (!KEY_CODES.has(code)) return;
      if (S.keys.has(code)) {
        S.keys.delete(code);
        pushInput(true);
      }
      if (S.vis.over) S.keys.clear();
    }
    function onBlurWin() {
      clearInputState();
    }
    function onVisChange() {
      if (document.hidden) clearInputState();
    }
    function bindTouch(btn, key) {
      const down = (e) => {
        if (S.vis.over || S.destroyed) return;
        e.preventDefault();
        if (S.touchPids[key] !== null) return;
        S.touchPids[key] = e.pointerId;
        S.touch[key] = true;
        btn.classList.add('is-down');
        try {
          btn.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        try {
          audio.unlock?.();
        } catch {
          /* ignore */
        }
        if (!S.isTouch) {
          S.isTouch = true;
          layout();
        }
        pushInput(true);
      };
      const up = (e) => {
        if (S.touchPids[key] === null) return;
        if (e.pointerId !== undefined && e.pointerId !== S.touchPids[key]) return;
        S.touchPids[key] = null;
        S.touch[key] = false;
        btn.classList.remove('is-down');
        pushInput(true);
      };
      btn.addEventListener('pointerdown', down, { passive: false });
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('lostpointercapture', up);
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    bindTouch(btnLeft, 'left');
    bindTouch(btnRight, 'right');
    bindTouch(btnDrift, 'drift');
    function onRootPointer(e) {
      if (!S.isTouch && e.pointerType === 'touch') {
        S.isTouch = true;
        layout();
      }
      if (!isEditableTarget(e.target)) {
        try {
          audio.unlock?.();
        } catch {
          /* ignore */
        }
      }
    }
    root.addEventListener('pointerdown', onRootPointer, { passive: true });
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', onKeyDown, { passive: false });
    window.addEventListener('keyup', onKeyUp, { passive: false });
    window.addEventListener('blur', onBlurWin);
    document.addEventListener('visibilitychange', onVisChange);

    /* ---------- 服务端快照 / 事件 ---------- */
    function trackSig(raw) {
      const pts = raw.pts || [];
      return `${raw.w},${raw.h},${raw.half},${raw.len},${pts.length},${pts[0]},${pts[1]},${pts[Math.floor(pts.length / 2)]},${pts[Math.floor(pts.length / 2) + 1]}`;
    }
    function adoptTrack(raw) {
      if (!raw || !Array.isArray(raw.pts) || raw.pts.length < 60 || !raw.pads || !raw.start) return;
      const sig = trackSig(raw);
      if (sig === S.trackSig && S.track) return;
      S.track = prepareTrack(raw);
      S.trackSig = sig;
      S.trackFromServer = true;
      S.bot = buildBotPlan(S.track);
      S.baseTrack = null;
      S.vis.cam.init = false;
      layout();
    }
    function onState(s) {
      if (S.destroyed || !s || typeof s !== 'object') return;
      try {
        if (s.track) adoptTrack(s.track);
        const raceMs = num(s.raceMs, 100000);
        if (raceMs > 1000) S.raceMs = raceMs;
        if (Number.isFinite(s.left)) S.leftMs = Math.max(0, s.left);
        if (Number.isFinite(s.elapsed)) S.elapsedMs = s.elapsed;
        if (Number.isFinite(s.laps)) S.laps = s.laps;
        const vis = S.vis;
        const arr = Array.isArray(s.players) ? s.players : [];
        for (let slot = 0; slot < 2; slot += 1) {
          const p = arr[slot];
          const car = vis.cars[slot];
          if (!p || typeof p !== 'object') continue;
          if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.a)) {
            if (car.fresh) {
              car.x = p.x;
              car.y = p.y;
              car.a = p.a;
              car.tx = p.x;
              car.ty = p.y;
              car.ta = p.a;
              car.lastTx = p.x;
              car.lastTy = p.y;
              car.fresh = false;
            } else {
              const now = performance.now();
              const dtm = Math.max(1, now - (car.lastStateAt || now));
              const ivx = ((p.x - car.lastTx) / dtm) * 1000;
              const ivy = ((p.y - car.lastTy) / dtm) * 1000;
              car.mvx = car.mvx * 0.3 + ivx * 0.7;
              car.mvy = car.mvy * 0.3 + ivy * 0.7;
              car.lastTx = p.x;
              car.lastTy = p.y;
              car.lastStateAt = now;
              car.tx = p.x;
              car.ty = p.y;
              car.ta = p.a;
            }
          }
          car.speed = num(p.speed, car.speed);
          car.charge = clamp(num(p.charge, 0), 0, 1);
          car.boost = Math.max(0, num(p.boost, 0));
          car.drifting = num(p.drifting, 0) ? 1 : 0;
          car.lap = num(p.lap, 0);
          car.prog = clamp(num(p.prog, 0), 0, 1);
          car.rank = num(p.rank, car.rank);
          car.finished = num(p.finished, 0) ? 1 : 0;
          car.lapTime = num(p.lapTime, 0);
          car.bestLap = num(p.bestLap, 0);
          // Season 2：连击 / 氮气档 / 车型 / 腾空 / 油渍
          car.combo = Math.max(0, num(p.combo, 0));
          car.gear = clamp(Math.floor(num(p.gear, 1)), 1, 3);
          car.driftScore = num(p.driftScore, 0);
          car.air = Math.max(0, num(p.air, 0));
          car.oil = Math.max(0, num(p.oil, 0));
          car.carType = num(p.car, 0);
        }
        if (!vis.ready) {
          vis.ready = true;
          vis.cam.init = false;
          S.readyAt = vis.time;
          for (const car of vis.cars) {
            if (car.fresh) {
              car.fresh = false;
              car.lastStateAt = performance.now();
            }
          }
        }
        // Season 2：选道 / 赛道与车型列表 / 连击与机关
        if (Array.isArray(s.tracks) && s.tracks.length) S.trackList = s.tracks;
        if (Array.isArray(s.carTypes) && s.carTypes.length) S.carTypes = s.carTypes;
        {
          const gr = s.grid && typeof s.grid === 'object' ? s.grid : null;
          if (gr) {
            const wasOpen = S.grid.open;
            S.grid.open = gr.open === 1 || gr.open === true;
            S.grid.left = Math.max(0, num(gr.left, 0));
            S.grid.track = num(gr.track, 0);
            S.grid.picks = Array.isArray(gr.picks) ? [num(gr.picks[0], -1), num(gr.picks[1], -1)] : [-1, -1];
            S.grid.carPicks = Array.isArray(gr.carPicks) ? [num(gr.carPicks[0], -1), num(gr.carPicks[1], -1)] : [-1, -1];
            S.grid.locked = Array.isArray(gr.locked) ? [gr.locked[0] ? 1 : 0, gr.locked[1] ? 1 : 0] : [0, 0];
            if (S.grid.open && !wasOpen) {
              S.grid.openAt = performance.now();
              S.grid.seenOpen = true;
              S.grid.waiting = false;
              S.grid.localLocked = S.grid.locked[mySlot] === 1;
              S.keys.clear();
              S.auto.driftHold = false;
            } else if (!S.grid.open && wasOpen) {
              S.grid.localLocked = false;
              S.grid.waiting = false;
            }
          }
        }
        S.lastStateVis = vis.time;
        vis.raw = s;
        tryOpenGrid();
        syncGridUi();
      } catch (err) {
        console.warn('[neon-drift] onState 解析失败', err);
      }
    }

    function onEvent(evt) {
      if (S.destroyed || !evt || typeof evt !== 'object' || typeof evt.type !== 'string') return;
      try {
        const vis = S.vis;
        const type = evt.type;
        const slot = evt.by === 1 ? 1 : 0;
        const color = P_COLORS[slot];
        switch (type) {
          case 'go': {
            // 选道期间的首个 go 不播（等 grid-close 再发车）
            if (S.grid.waiting || S.grid.open) break;
            vis.goAt = vis.time;
            addBanner('go', 'GO!', '', C.cream, { dur: 0.95, y: 0.44, size: 0.15 });
            break;
          }
          case 'grid-close': {
            S.grid.open = false;
            S.grid.waiting = false;
            S.grid.localLocked = false;
            S.grid.seenOpen = true;
            S.pick.track = num(evt.track, S.pick.track);
            vis.goAt = vis.time;
            addBanner('go', 'GO!', `${num(evt.track, 0) + 1} 号赛道 · ${String(evt.name || S.track?.name || '')}`, C.cream, { dur: 1.1, y: 0.44, size: 0.15 });
            sfx('ui-go', { gain: 0.85 });
            break;
          }
          case 'combo': {
            const combo = Math.max(1, num(evt.combo, 1));
            const car = vis.cars[slot];
            const x = num(evt.x, car.x);
            const y = num(evt.y, car.y);
            const isMine = slot === mySlot;
            if (combo >= 2) {
              addFloat(x, y - 18, `COMBO ×${combo}`, C.gold, { size: 22 + Math.min(10, combo * 1.6) });
              addRing(x, y, C.gold, 8, 34 + combo * 4, 0.32, 3);
              sfx('combo', { gain: 0.42 * gainFor(slot), pan: panForSlot(slot), rate: 0.94 + Math.min(3, combo) * 0.05 });
              if (isMine && combo >= 3) vis.shake = Math.max(vis.shake, 0.1);
            }
            break;
          }
          case 'gear': {
            const gear = clamp(num(evt.gear, 1), 1, 3);
            const car = vis.cars[slot];
            const x = num(evt.x, car.x);
            const y = num(evt.y, car.y);
            addFloat(x, y - 30, `NITRO ${ROMAN_UI[gear]}档`, C.gold, { size: 30 });
            addRing(x, y, C.gold, 12, 70, 0.45, 5);
            sfx('ui-ready', { gain: 0.46 * gainFor(slot), pan: panForSlot(slot), rate: 0.9 + gear * 0.08 });
            break;
          }
          case 'combo-break': {
            const car = vis.cars[slot];
            const x = num(evt.x, car.x);
            const y = num(evt.y, car.y);
            if (num(evt.combo, 0) > 0) {
              addFloat(x, y - 26, 'COMBO BREAK', '#ff8a8a', { size: 24 });
              addRing(x, y, '#ff8a8a', 14, 52, 0.3, 3);
              sfx('ui-error', { gain: 0.3 * gainFor(slot), pan: panForSlot(slot) });
            }
            break;
          }
          case 'oil': {
            const x = num(evt.x, 0);
            const y = num(evt.y, 0);
            addFloat(x, y - 16, '打滑!', '#a5f3ff', { size: 24 });
            spawnSmoke(x, y, '#9fb6d8', 5, 0.8);
            if (slot === mySlot) {
              sfx('fail', { gain: 0.28, rate: 0.8 });
              vis.shake = Math.max(vis.shake, 0.12);
            }
            break;
          }
          case 'ramp': {
            const x = num(evt.x, 0);
            const y = num(evt.y, 0);
            addFloat(x, y - 22, 'JUMP!', C.gold, { size: 30 });
            addRing(x, y, C.gold, 14, 90, 0.45, 5);
            spawnSparks(x, y, '#ffd24a', 12, 1);
            sfx('whoosh', { gain: 0.4 * gainFor(slot), pan: panForSlot(slot), rate: 1.1 });
            if (slot === mySlot) vis.shake = Math.max(vis.shake, 0.2);
            break;
          }
          case 'barrier-hit': {
            const car = vis.cars[slot];
            const x = num(evt.x, car.x);
            const y = num(evt.y, car.y);
            addFloat(x, y - 22, '路障!', '#ff8a8a', { size: 24 });
            spawnSparks(x, y, '#ffb547', 12, 1.1);
            addRing(x, y, '#ff8a8a', 12, 56, 0.36, 4);
            sfx('hit', { gain: 0.5 * gainFor(slot), pan: panForSlot(slot), rate: 0.9 });
            if (slot === mySlot) vis.shake = Math.max(vis.shake, 0.35);
            break;
          }
          case 'lap': {
            const lap = Math.max(1, num(evt.lap, 1));
            const total = S.laps || 3;
            const isMine = slot === mySlot;
            const existingMine = vis.banners.some((b) => b.kind === 'lap' && b.slot === mySlot && vis.time - b.at < 0.5);
            if (!isMine && existingMine) break;
            const title = lap >= total ? 'FINAL LAP' : `LAP ${lap}/${total}`;
            addBanner('lap', title, `${P_TAGS[slot]} ${players[slot].name} · ${fmtLap(num(evt.lapMs, 0))}`, color, {
              dur: 1.35, y: 0.31, size: 0.082, slot,
            });
            vis.lastLap = { slot, lap, at: vis.time };
            sfx('goal', { gain: (isMine ? 0.42 : 0.22) + (lap >= total ? 0.1 : 0), pan: panForSlot(slot), rate: lap >= total ? 1.08 : 1 });
            break;
          }
          case 'pad': {
            const x = num(evt.x, 0);
            const y = num(evt.y, 0);
            const isMine = slot === mySlot;
            addRing(x, y, '#ffb547', 14, 78, 0.5, 5);
            addRing(x, y, color, 8, 54, 0.36, 3);
            addFloat(x, y - 10, 'BOOST!', '#ffd24a', { size: 28 });
            spawnSparks(x, y, '#ffd24a', 12, 0.9);
            if (Number.isFinite(evt.index)) vis.padFlash[clamp(evt.index, 0, vis.padFlash.length - 1)] = 1;
            sfx('powerup', { gain: 0.55 * gainFor(slot), pan: panForSlot(slot), rate: 1.12 });
            if (isMine) vis.shake = Math.max(vis.shake, 0.25);
            break;
          }
          case 'nitro': {
            const car = vis.cars[slot];
            const power = clamp(num(evt.power, 0.5), 0, 1);
            const x = num(evt.x, car.x);
            const y = num(evt.y, car.y);
            addRing(x, y, color, 10, 56 + power * 46, 0.42, 4);
            addFloat(x, y - 14, power > 0.72 ? 'NITRO!!' : 'NITRO!', P_LIGHT[slot], { size: 26 + power * 8 });
            spawnSparks(x, y, color, 10, 0.9);
            if (slot === mySlot) vis.shake = Math.max(vis.shake, 0.3 + power * 0.25);
            sfx('dash', { gain: 0.62 * gainFor(slot), pan: panForSlot(slot), rate: 0.95 + power * 0.25 });
            break;
          }
          case 'wall-hit': {
            const x = num(evt.x, 0);
            const y = num(evt.y, 0);
            const pw = clamp(num(evt.power, 120) / 420, 0.25, 1);
            spawnSparks(x, y, '#ffe0a8', Math.round(8 + pw * 14), 0.7 + pw * 0.6);
            spawnSparks(x, y, color, Math.round(4 + pw * 8), 0.7 + pw * 0.5);
            addRing(x, y, '#ffd9a0', 8, 30 + pw * 30, 0.3, 3);
            addFloat(x, y - 12, '撞墙!', '#ffd9a0', { size: 20, life: 0.6, rise: 28 });
            if (slot === mySlot) {
              vis.shake = Math.max(vis.shake, 0.35 + pw * 0.55);
              vis.flash = { t: 0, dur: 0.22, color: '255,120,120', a: 0.24 };
            }
            sfx('bounce', { gain: (0.42 + pw * 0.3) * gainFor(slot), pan: panForSlot(slot), rate: 0.92 + pw * 0.22 });
            break;
          }
          case 'car-hit': {
            const x = num(evt.x, 0);
            const y = num(evt.y, 0);
            const pw = clamp(num(evt.power, 120) / 360, 0.25, 1);
            spawnSparks(x, y, '#ffe6b8', Math.round(10 + pw * 14), 0.8 + pw * 0.6);
            spawnSparks(x, y, P_COLORS[0], Math.round(3 + pw * 5), 0.8);
            spawnSparks(x, y, P_COLORS[1], Math.round(3 + pw * 5), 0.8);
            addRing(x, y, '#ffd9a0', 8, 34 + pw * 30, 0.3, 3);
            vis.shake = Math.max(vis.shake, 0.32 + pw * 0.5);
            sfx('hit', { gain: (0.36 + pw * 0.3) * 0.85, pan: 0, rate: 0.9 + pw * 0.2 });
            break;
          }
          case 'drift': {
            const on = evt.on === true;
            if (on) {
              const x = num(evt.x, 0);
              const y = num(evt.y, 0);
              spawnSmoke(x, y, color, 2, 0.7);
              sfx('whoosh', { gain: 0.16 * gainFor(slot), pan: panForSlot(slot), rate: 1.5 });
            }
            break;
          }
          case 'final10': {
            vis.finalAt = vis.time;
            addBanner('final', 'FINAL 10s', '最后十秒 · 冲！', C.amber, { dur: 1.5, y: 0.27, size: 0.075 });
            sfx('alarm', { gain: 0.35, pan: 0 });
            break;
          }
          case 'tick': {
            const left = num(evt.left, 0);
            if (left >= 1 && left <= 5) {
              addBanner('tick', String(left), left <= 3 ? '冲线！' : '', left <= 3 ? C.red : C.amber, { dur: 0.8, y: 0.37, size: 0.1 });
              sfx('ui-tick', { gain: 0.42, pan: 0, rate: left <= 3 ? 1.25 : 1 });
            } else {
              sfx('ui-tick', { gain: 0.28, pan: 0 });
            }
            break;
          }
          case 'finish': {
            vis.finishAt = vis.time;
            const w = evt.winner === 0 || evt.winner === 1 ? evt.winner : null;
            const cols = w === null ? [C.cream, C.amber, C.gold, C.cyan, C.pink] : [P_COLORS[w], P_LIGHT[w], C.gold, C.cream, C.pink, C.cyan];
            spawnConfetti(cols, reduceMotion ? 24 : 90);
            vis.flash = { t: 0, dur: 0.4, color: '255,244,230', a: 0.22 };
            sfx('whoosh', { gain: 0.45, pan: 0, rate: 0.8 });
            break;
          }
          default:
            break;
        }
      } catch (err) {
        console.warn('[neon-drift] onEvent 处理失败', err);
      }
    }

    function onOver(result) {
      if (S.destroyed) return;
      try {
        const vis = S.vis;
        const r = result && typeof result === 'object' ? result : {};
        const winner = r.winner === 0 || r.winner === 1 ? r.winner : null;
        const stats = r.stats && typeof r.stats === 'object' ? r.stats : {};
        if (!vis.over) {
          S.grid.open = false;
          S.grid.waiting = false;
          S.grid.localLocked = false;
          syncGridUi(true);
          if (gridEl) gridEl.hidden = true;
          root.classList.remove('is-grid');
          vis.over = {
            winner,
            timedOut: Boolean(stats.timedOut),
            summary: String(stats.summary || ''),
            at: vis.time,
            winnerName: winner === null ? '' : players[winner].name,
            rows: Array.isArray(stats.rows) ? stats.rows : [],
            trackName: String(stats.trackName || S.track?.name || ''),
            grades: Array.isArray(stats.grades) ? stats.grades : [],
            combos: Array.isArray(stats.combos) ? stats.combos : [],
            mvp: stats.mvp === 0 || stats.mvp === 1 ? stats.mvp : null,
          };
          clearInputState();
          const win = winner !== null && winner === mySlot;
          const draw = winner === null;
          const cols = draw ? [C.cream, C.amber, C.gold, C.cyan, C.pink] : win ? [P_COLORS[mySlot], P_LIGHT[mySlot], C.gold, C.cream, C.amber] : [P_COLORS[1 - mySlot], C.gold, C.cream, C.orange];
          spawnConfetti(cols, reduceMotion ? 26 : win ? 100 : draw ? 60 : 42);
          if (win) vis.flash = { t: 0, dur: 0.5, color: '255,244,230', a: 0.28 };
          root.classList.add('is-over');
          if (hintEl) hintEl.classList.add('is-fade');
        }
      } catch (err) {
        console.warn('[neon-drift] onOver 处理失败', err);
      }
    }

    /* ---------- 更新 ---------- */
    function update(dt) {
      const vis = S.vis;
      vis.time += dt;
      const view = S.view;
      // 车辆插值
      const k = 1 - Math.exp(-dt * 32);
      for (const car of vis.cars) {
        car.x += (car.tx - car.x) * k;
        car.y += (car.ty - car.y) * k;
        car.a = wrapAngle(car.a + wrapAngle(car.ta - car.a) * k);
        car.chargeShown += (car.charge - car.chargeShown) * (1 - Math.exp(-dt * 10));
      }
      // 相机
      if (view.mode === 'follow') {
        const me = vis.cars[S.mySlot];
        let leadX = 0;
        let leadY = 0;
        const mv = Math.hypot(me.mvx, me.mvy);
        if (mv > 30) {
          leadX = me.mvx / mv;
          leadY = me.mvy / mv;
        } else {
          leadX = Math.cos(me.a);
          leadY = Math.sin(me.a);
        }
        const lead = 64 + clamp(me.speed, 0, 520) * 0.3;
        let tx = me.x + leadX * lead;
        let ty = me.y + leadY * lead;
        const halfW = view.w / 2 / view.scale;
        const halfH = view.h / 2 / view.scale;
        const clampX = (v) => (view.w / view.scale >= S.track.w ? S.track.w / 2 : clamp(v, halfW, S.track.w - halfW));
        const clampY = (v) => (view.h / view.scale >= S.track.h ? S.track.h / 2 : clamp(v, halfH, S.track.h - halfH));
        tx = clampX(tx);
        ty = clampY(ty);
        if (!vis.cam.init) {
          vis.cam.x = tx;
          vis.cam.y = ty;
          vis.cam.init = true;
        } else {
          const kc = 1 - Math.exp(-dt * 6.5);
          vis.cam.x += (tx - vis.cam.x) * kc;
          vis.cam.y += (ty - vis.cam.y) * kc;
        }
      } else {
        vis.cam.x = S.track.w / 2;
        vis.cam.y = S.track.h / 2;
      }
      view.camX = vis.cam.x;
      view.camY = vis.cam.y;

      // 抖动 / 闪屏
      vis.shake *= Math.exp(-dt * 7.2);
      if (vis.shake < 0.004) vis.shake = 0;
      if (vis.flash) {
        vis.flash.t += dt;
        if (vis.flash.t >= vis.flash.dur) vis.flash = null;
      }
      for (let i = 0; i < vis.padFlash.length; i += 1) vis.padFlash[i] = Math.max(0, vis.padFlash[i] - dt * 2.2);

      // 漂移 / 加速粒子（由服务器快照状态驱动，纯视觉）
      if (vis.ready && !vis.over) {
        for (let slot = 0; slot < 2; slot += 1) {
          const car = vis.cars[slot];
          const col = P_COLORS[slot];
          const rearX = car.x - Math.cos(car.a) * 24;
          const rearY = car.y - Math.sin(car.a) * 24;
          const rightX = -Math.sin(car.a);
          const rightY = Math.cos(car.a);
          if (car.drifting && car.speed > 110) {
            const intensity = clamp(car.speed / 360, 0.4, 1.2);
            if (Math.random() < (slot === mySlot ? 0.72 : 0.4)) {
              spawnSmoke(rearX + rightX * 9, rearY + rightY * 9, slot === 0 ? '#ffd0dc' : '#c8fbff', 1, 0.7 + intensity * 0.5);
            }
            if (Math.random() < 0.55 + intensity * 0.25) {
              spawnSparks(rearX + rightX * 11, rearY + rightY * 11, slot === 0 ? '#ffd27a' : '#a8f6ff', 1, 0.5 + intensity * 0.35, car.a + Math.PI + (Math.random() - 0.5) * 0.8);
            }
          }
          if (car.boost > 0) {
            if (Math.random() < 0.7) {
              addParticle({
                kind: 'glow', x: rearX - Math.cos(car.a) * (8 + Math.random() * 22), y: rearY - Math.sin(car.a) * (8 + Math.random() * 22),
                vx: -Math.cos(car.a) * 120 + (Math.random() - 0.5) * 60, vy: -Math.sin(car.a) * 120 + (Math.random() - 0.5) * 60,
                life: 0.22 + Math.random() * 0.2, maxLife: 0.42, size: 8 + Math.random() * 10,
                color: Math.random() < 0.5 ? col : '#ffe0a0', drag: 2.2, alpha: 0.5,
              });
            }
          }
        }
      }

      // 粒子
      const parts = vis.particles;
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const p = parts[i];
        p.life -= dt;
        if (p.life <= 0) {
          parts.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const drag = Math.exp(-(p.drag || 2) * dt);
        p.vx *= drag;
        p.vy *= drag;
        if (p.gravity) p.vy += p.gravity * dt;
        if (p.grow) p.size += p.grow * dt;
      }
      // 漂移胎痕
      const sk = vis.skids;
      for (let i = sk.length - 1; i >= 0; i -= 1) {
        sk[i].age += dt;
        if (sk[i].age > 3.4) sk.splice(i, 1);
      }
      const skNow = vis.time;
      for (let slot = 0; slot < 2; slot += 1) {
        const car = vis.cars[slot];
        if (car.drifting && car.speed > 100 && !vis.over && (vis.ready || S.view)) {
          const rx = -Math.sin(car.a);
          const ry = Math.cos(car.a);
          for (const side of [-1, 1]) {
            const wx = car.x - Math.cos(car.a) * 22 + rx * side * 11;
            const wy = car.y - Math.sin(car.a) * 22 + ry * side * 11;
            if (car.skidSide === undefined) car.skidSide = [null, null];
            const prev = car.skidSide[side < 0 ? 0 : 1];
            if (prev && Math.hypot(wx - prev.x, wy - prev.y) > 4 && Math.hypot(wx - prev.x, wy - prev.y) < 120) {
              sk.push({ x1: prev.x, y1: prev.y, x2: wx, y2: wy, age: 0, color: P_COLORS[slot] });
              if (sk.length > 260) sk.shift();
            }
            car.skidSide[side < 0 ? 0 : 1] = { x: wx, y: wy };
          }
        } else {
          car.skidSide = [null, null];
        }
      }
      // 扩散环
      for (let i = vis.rings.length - 1; i >= 0; i -= 1) {
        const r = vis.rings[i];
        r.life -= dt;
        if (r.life <= 0) vis.rings.splice(i, 1);
      }
      // 飘字
      for (let i = vis.floats.length - 1; i >= 0; i -= 1) {
        const f = vis.floats[i];
        f.life -= dt;
        if (f.life <= 0) vis.floats.splice(i, 1);
      }
      // 横幅
      for (let i = vis.banners.length - 1; i >= 0; i -= 1) {
        if (vis.time - vis.banners[i].at > vis.banners[i].dur) vis.banners.splice(i, 1);
      }
      // 彩带
      const cf = vis.confetti;
      if (cf.length) {
        for (let i = cf.length - 1; i >= 0; i -= 1) {
          const p = cf[i];
          p.life -= dt;
          if (p.life <= 0) {
            cf.splice(i, 1);
            continue;
          }
          p.vy += 580 * dt;
          p.vx *= Math.exp(-0.7 * dt);
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.rot += p.vr * dt;
        }
      }
    }

    /* ---------- 渲染：静态赛道动态层 ---------- */
    function drawPadsDynamic(c) {
      const vis = S.vis;
      const t = S.track;
      for (let i = 0; i < t.pads.length; i += 1) {
        const pad = t.pads[i];
        const flash = vis.padFlash[i] || 0;
        const pulse = 0.62 + 0.38 * Math.sin(vis.time * 3.4 + i * 1.3);
        c.save();
        c.translate(pad.x, pad.y);
        c.rotate(pad.a);
        c.globalCompositeOperation = 'lighter';
        const gr = c.createLinearGradient(-62, 0, 62, 0);
        gr.addColorStop(0, 'rgba(255,150,40,0)');
        gr.addColorStop(0.5, `rgba(255,196,92,${0.2 * pulse + flash * 0.35})`);
        gr.addColorStop(1, 'rgba(255,150,40,0)');
        c.fillStyle = gr;
        c.fillRect(-64, -34, 128, 68);
        c.globalCompositeOperation = 'source-over';
        // 流动箭头
        for (let k = 0; k < 3; k += 1) {
          const phase = ((vis.time * 2.2 + i * 0.31 + k * 0.33) % 1 + 1) % 1;
          const x = -40 + phase * 80;
          const a = Math.sin(phase * Math.PI) * (0.55 + pulse * 0.35 + flash * 0.4);
          c.strokeStyle = `rgba(255,224,140,${clamp(a, 0, 1)})`;
          c.lineWidth = 7;
          c.lineCap = 'round';
          c.lineJoin = 'round';
          c.shadowColor = '#ffb547';
          c.shadowBlur = 14;
          c.beginPath();
          c.moveTo(x - 10, -16);
          c.lineTo(x + 8, 0);
          c.lineTo(x - 10, 16);
          c.stroke();
        }
        c.restore();
      }
    }

    function drawSkids(c) {
      const sk = S.vis.skids;
      if (!sk.length) return;
      c.save();
      c.lineCap = 'round';
      for (const s of sk) {
        const a = clamp(1 - s.age / 3.4, 0, 1);
        c.strokeStyle = `rgba(4,3,10,${0.38 * a})`;
        c.lineWidth = 6.4;
        c.beginPath();
        c.moveTo(s.x1, s.y1);
        c.lineTo(s.x2, s.y2);
        c.stroke();
        c.strokeStyle = rgba(s.color, 0.16 * a);
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(s.x1, s.y1);
        c.lineTo(s.x2, s.y2);
        c.stroke();
      }
      c.restore();
    }

    function drawParticles(c, layer) {
      const vis = S.vis;
      if (!vis.particles.length) return;
      c.save();
      if (layer === 'over') c.globalCompositeOperation = 'lighter';
      for (const p of vis.particles) {
        const frac = clamp(p.life / p.maxLife, 0, 1);
        if (p.kind === 'smoke' && layer !== 'under') continue;
        if (p.kind !== 'smoke' && layer !== 'over') continue;
        if (p.kind === 'smoke') {
          const a = (p.alpha || 0.2) * Math.min(1, frac * 1.8);
          c.fillStyle = rgba(p.color || '#cfd8ff', a);
          c.beginPath();
          c.arc(p.x, p.y, p.size, 0, TAU);
          c.fill();
        } else if (p.kind === 'spark') {
          const a = Math.min(1, frac * 1.6);
          c.strokeStyle = rgba(p.color || '#fff4e6', a);
          c.lineWidth = p.size * (0.5 + frac * 0.6);
          c.lineCap = 'round';
          c.beginPath();
          c.moveTo(p.x, p.y);
          c.lineTo(p.x - p.vx * 0.028, p.y - p.vy * 0.028);
          c.stroke();
        } else {
          const a = (p.alpha || 0.5) * Math.min(1, frac * 1.7);
          const gr = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size);
          gr.addColorStop(0, rgba(p.color || '#fff4e6', a));
          gr.addColorStop(1, rgba(p.color || '#fff4e6', 0));
          c.fillStyle = gr;
          c.fillRect(p.x - p.size, p.y - p.size, p.size * 2, p.size * 2);
        }
      }
      c.restore();
    }

    function drawRings(c) {
      const vis = S.vis;
      if (!vis.rings.length) return;
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (const r of vis.rings) {
        const f = 1 - r.life / r.maxLife;
        const rr2 = lerp(r.r0, r.r1, f);
        c.strokeStyle = rgba(r.color, (1 - f) * 0.8);
        c.lineWidth = r.width * (1 - f * 0.6);
        c.beginPath();
        c.arc(r.x, r.y, rr2, 0, TAU);
        c.stroke();
      }
      c.restore();
    }

    function drawFloats(c) {
      const vis = S.vis;
      if (!vis.floats.length) return;
      c.save();
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      for (const f of vis.floats) {
        const frac = clamp(f.life / f.maxLife, 0, 1);
        const y = f.y - (1 - frac) * f.rise;
        c.font = `900 ${f.size}px ${FONT_DISPLAY}`;
        c.globalAlpha = Math.min(1, frac * 2.2) * 0.95;
        c.lineWidth = 5;
        c.strokeStyle = 'rgba(7,6,15,0.85)';
        c.strokeText(f.text, f.x, y);
        c.fillStyle = f.color;
        c.fillText(f.text, f.x, y);
      }
      c.restore();
    }

    function drawCars(c) {
      const vis = S.vis;
      const order = vis.cars[0].y <= vis.cars[1].y ? [0, 1] : [1, 0];
      // 让本机玩家始终最后绘制（压在最上面）
      const sorted = order.slice().sort((a, b) => (a === mySlot ? 1 : 0) - (b === mySlot ? 1 : 0));
      for (const slot of sorted) drawOneCar(c, vis.cars[slot], slot);
    }
    function drawOneCar(c, car, slot) {
      const color = P_COLORS[slot];
      c.save();
      c.translate(car.x, car.y);
      c.rotate(car.a);
      // 阴影
      c.fillStyle = 'rgba(0,0,0,0.5)';
      c.beginPath();
      c.ellipse(3, 6, 36, 17, 0, 0, TAU);
      c.fill();
      // 底盘霓虹
      c.save();
      c.globalCompositeOperation = 'lighter';
      const ug = c.createRadialGradient(0, 0, 4, 0, 0, 56);
      ug.addColorStop(0, rgba(color, 0.5 + (car.boost > 0 ? 0.2 : 0)));
      ug.addColorStop(0.5, rgba(color, 0.18));
      ug.addColorStop(1, rgba(color, 0));
      c.fillStyle = ug;
      c.beginPath();
      c.ellipse(0, 0, 58, 42, 0, 0, TAU);
      c.fill();
      c.restore();
      // 尾焰（加速中）
      if (car.boost > 0) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        const t = S.vis.time;
        const len = 26 + Math.min(1, car.boost / 900) * 26 + Math.sin(t * 47 + slot) * 6;
        for (const side of [-1, 1]) {
          const fy = side * 7.5;
          const fg = c.createLinearGradient(-38, fy, -38 - len, fy);
          fg.addColorStop(0, 'rgba(255,255,255,0.95)');
          fg.addColorStop(0.25, rgba(P_LIGHT[slot], 0.9));
          fg.addColorStop(0.6, rgba(color, 0.7));
          fg.addColorStop(1, rgba('#ffb547', 0));
          c.fillStyle = fg;
          c.beginPath();
          c.moveTo(-36, fy - 5.5);
          c.quadraticCurveTo(-38 - len * 0.55, fy - 4, -38 - len, fy);
          c.quadraticCurveTo(-38 - len * 0.55, fy + 4, -36, fy + 5.5);
          c.closePath();
          c.fill();
        }
        const gl = c.createRadialGradient(-44, 0, 0, -44, 0, 34);
        gl.addColorStop(0, rgba(color, 0.55));
        gl.addColorStop(1, rgba(color, 0));
        c.fillStyle = gl;
        c.fillRect(-80, -34, 76, 68);
        c.restore();
      }
      // 车轮
      c.fillStyle = '#05050c';
      for (const [wx, wy] of [[-19, -15], [-19, 15], [16, -15], [16, 15]]) {
        rr(c, wx - 7, wy - 4.5, 14, 9, 3.5);
        c.fill();
      }
      // 尾翼
      c.fillStyle = '#12101f';
      rr(c, -41, -16, 9, 32, 3);
      c.fill();
      c.fillStyle = rgba(color, 0.95);
      c.fillRect(-40, -15, 2.4, 30);
      // 车身
      const body = c.createLinearGradient(0, -16, 0, 16);
      body.addColorStop(0, P_LIGHT[slot]);
      body.addColorStop(0.28, color);
      body.addColorStop(0.7, color);
      body.addColorStop(1, P_DARK[slot]);
      c.fillStyle = body;
      c.beginPath();
      c.moveTo(-34, -13);
      c.quadraticCurveTo(-37, -13, -37, -6);
      c.lineTo(-37, 6);
      c.quadraticCurveTo(-37, 13, -34, 13);
      c.lineTo(4, 14.5);
      c.quadraticCurveTo(27, 13.5, 35, 0);
      c.quadraticCurveTo(27, -13.5, 4, -14.5);
      c.closePath();
      c.fill();
      c.strokeStyle = 'rgba(255,255,255,0.4)';
      c.lineWidth = 1.2;
      c.stroke();
      // 侧面高光
      c.strokeStyle = 'rgba(255,255,255,0.28)';
      c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(-28, -10.5);
      c.quadraticCurveTo(0, -12, 26, -6);
      c.stroke();
      // 驾驶舱玻璃
      const glass = c.createLinearGradient(2, -10, 22, 10);
      glass.addColorStop(0, 'rgba(180,250,255,0.85)');
      glass.addColorStop(0.5, 'rgba(30,70,110,0.9)');
      glass.addColorStop(1, 'rgba(8,18,36,0.95)');
      c.fillStyle = glass;
      c.beginPath();
      c.moveTo(9, -9);
      c.lineTo(19, -6);
      c.lineTo(21, 0);
      c.lineTo(19, 6);
      c.lineTo(9, 9);
      c.lineTo(3, 7);
      c.lineTo(3, -7);
      c.closePath();
      c.fill();
      // 车顶
      c.fillStyle = rgba('#0a0a18', 0.85);
      rr(c, -13, -8.5, 15, 17, 5);
      c.fill();
      c.fillStyle = rgba(color, 0.9);
      c.fillRect(-11, -1.4, 11, 2.8);
      // 车头灯
      for (const side of [-1, 1]) {
        c.fillStyle = 'rgba(255,250,220,0.95)';
        c.shadowColor = '#ffe6a8';
        c.shadowBlur = 12;
        c.beginPath();
        c.ellipse(30, side * 8.5, 4, 2.4, 0, 0, TAU);
        c.fill();
      }
      c.shadowBlur = 0;
      // 尾灯
      for (const side of [-1, 1]) {
        c.fillStyle = 'rgba(255,70,90,0.95)';
        c.shadowColor = '#ff3b5c';
        c.shadowBlur = 10;
        rr(c, -36.5, side * 8 - 2.2, 3.5, 5.2, 1.6);
        c.fill();
      }
      c.shadowBlur = 0;
      c.restore();
    }

    /* ---------- 渲染：HUD ---------- */
    function glass(c, x, y, w, h, r, color, alpha = 0.72, border = 0.42) {
      rr(c, x, y, w, h, r);
      const g = c.createLinearGradient(x, y, x, y + h);
      g.addColorStop(0, `rgba(18,13,34,${alpha})`);
      g.addColorStop(1, `rgba(7,6,16,${alpha})`);
      c.fillStyle = g;
      c.fill();
      c.strokeStyle = rgba(color, border);
      c.lineWidth = 1.4;
      c.stroke();
    }
    function drawBadge(c, x, y, r, slot, leader, small) {
      const color = P_COLORS[slot];
      c.save();
      c.beginPath();
      c.arc(x, y, r, 0, TAU);
      if (leader) {
        c.fillStyle = color;
        c.shadowColor = color;
        c.shadowBlur = 14;
        c.fill();
        c.shadowBlur = 0;
      } else {
        c.fillStyle = 'rgba(8,7,18,0.85)';
        c.fill();
        c.strokeStyle = rgba(color, 0.8);
        c.lineWidth = 2;
        c.stroke();
      }
      c.fillStyle = leader ? '#0b0814' : '#fff4e6';
      c.font = `900 ${small ? 15 : 18}px ${FONT_NUM}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(String(slot + 1), x, y + 0.5);
      c.restore();
    }

    function drawTopHud(c) {
      const view = S.view;
      const vis = S.vis;
      const w = view.w;
      const h = view.h;
      const small = w < 720 || h < 500;
      // 顶部压暗，避免世界里的飘字/速度线穿透 HUD 影响读数
      {
        const shadeH = small ? 88 : 116;
        const shade = c.createLinearGradient(0, 0, 0, shadeH);
        shade.addColorStop(0, 'rgba(5,4,12,0.88)');
        shade.addColorStop(0.62, 'rgba(5,4,12,0.52)');
        shade.addColorStop(1, 'rgba(5,4,12,0)');
        c.fillStyle = shade;
        c.fillRect(0, 0, w, shadeH);
      }
      const m = small ? 8 : 14;
      const panelW = small ? clamp(w * 0.29, 102, 158) : clamp(w * 0.2, 168, 244);
      const panelH = small ? 46 : 62;
      const me = vis.cars[mySlot];
      const laps = S.laps || 3;
      const myLap = me.finished ? laps : Math.min(laps, me.lap + 1);
      const b0 = vis.cars[0].bestLap;
      const b1 = vis.cars[1].bestLap;
      let best = 0;
      if (b0 > 0) best = b0;
      if (b1 > 0 && (!best || b1 < best)) best = b1;
      const left = S.leftMs;
      const finalTen = left <= 10000;
      const finalPulse = finalTen ? 0.5 + 0.5 * Math.sin(vis.time * 9) : 0;

      // 两侧玩家面板
      for (let slot = 0; slot < 2; slot += 1) {
        const car = vis.cars[slot];
        const color = P_COLORS[slot];
        const x = slot === 0 ? m : w - m - panelW;
        const y = m;
        glass(c, x, y, panelW, panelH, small ? 11 : 13, color, 0.74, slot === mySlot ? 0.72 : 0.34);
        const badgeR = small ? 14 : 18;
        const badgeX = x + (small ? 22 : 27);
        const badgeY = y + panelH / 2;
        drawBadge(c, badgeX, badgeY, badgeR, slot, car.rank === 0, small);
        const nameX = x + (small ? 42 : 54);
        const nameY = y + (small ? 16 : 21);
        c.textBaseline = 'middle';
        c.textAlign = 'left';
        c.font = `800 ${small ? 12 : 14.5}px ${FONT_UI}`;
        c.fillStyle = slot === mySlot ? C.cream : 'rgba(255,244,230,0.86)';
        const chipW = slot === mySlot ? (small ? 28 : 32) : 0;
        const maxName = panelW - (small ? 48 : 62) - chipW - 8;
        const nm = truncateText(c, players[slot].name || P_TAGS[slot], maxName);
        c.fillText(nm, nameX, nameY);
        if (slot === mySlot) {
          const nw = c.measureText(nm).width;
          const cx = nameX + nw + 5;
          c.fillStyle = rgba(color, 0.95);
          rr(c, cx, nameY - (small ? 7.5 : 8.5), chipW, small ? 15 : 17, 5);
          c.fill();
          c.fillStyle = '#0b0814';
          c.font = `900 ${small ? 8.5 : 9.5}px ${FONT_DISPLAY}`;
          c.textAlign = 'center';
          c.fillText('YOU', cx + chipW / 2, nameY + 0.5);
          c.textAlign = 'left';
        }
        // 第二行
        c.font = `700 ${small ? 10 : 12}px ${FONT_UI}`;
        c.fillStyle = 'rgba(255,244,230,0.66)';
        const lapTxt = `LAP ${car.finished ? laps : Math.min(laps, car.lap + 1)}/${laps}`;
        c.fillText(lapTxt, nameX, y + (small ? 34 : 44));
        if (!small) {
          const lw = c.measureText(lapTxt).width;
          const room = x + panelW - 14 - (nameX + lw + 6);
          c.fillStyle = 'rgba(255,244,230,0.45)';
          if (room > 28) c.fillText(truncateText(c, `· 最快 ${fmtLap(car.bestLap)}`, room), nameX + lw + 6, y + 44);
        } else {
          c.textAlign = 'right';
          c.font = `800 ${small ? 10.5 : 12}px ${FONT_UI}`;
          c.fillStyle = car.rank === 0 ? C.gold : 'rgba(255,244,230,0.55)';
          c.fillText(car.rank === 0 ? '领先' : '追赶', x + panelW - 9, y + 34);
          c.textAlign = 'left';
        }
      }

      // 中央：倒计时
      const cw = small ? clamp(w - panelW * 2 - 24, 76, 150) : 196;
      const cx = w / 2;
      const timerW = small ? Math.min(cw, 104) : 142;
      const timerH = small ? 32 : 42;
      const ty = m;
      glass(c, cx - timerW / 2, ty, timerW, timerH, small ? 10 : 12, finalTen ? C.amber : C.cream, 0.76, finalTen ? 0.75 : 0.3);
      c.save();
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = `900 ${small ? 22 : 30}px ${FONT_NUM}`;
      c.fillStyle = finalTen ? mixHex(C.amber, C.red, finalPulse) : C.cream;
      if (finalTen) {
        c.shadowColor = C.amber;
        c.shadowBlur = 10 + finalPulse * 10;
      }
      c.fillText(fmtClock(left), cx, ty + timerH / 2 + 1);
      c.restore();
      // 副行：我的圈数 + 全场最快圈
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = `700 ${small ? 10 : 12}px ${FONT_UI}`;
      c.fillStyle = 'rgba(255,244,230,0.82)';
      const subY = ty + timerH + (small ? 12 : 14);
      c.fillText(`LAP ${myLap}/${laps}  ·  最快圈 ${fmtLap(best)}`, cx, subY);
      // 进度条
      const barW = small ? Math.min(cw, 140) : 214;
      const barH = small ? 5 : 6;
      const bx = cx - barW / 2;
      const by = subY + (small ? 12 : 14);
      rr(c, bx, by, barW, barH, barH / 2);
      c.fillStyle = 'rgba(255,244,230,0.14)';
      c.fill();
      // 起点刻度
      c.fillStyle = 'rgba(255,244,230,0.5)';
      c.fillRect(bx + barW - 2, by - 3, 2, barH + 6);
      c.fillRect(bx, by - 3, 2, barH + 6);
      for (let slot = 0; slot < 2; slot += 1) {
        const car = vis.cars[slot];
        const px = bx + clamp(car.prog, 0, 1) * (barW - 8) + 4;
        c.save();
        c.fillStyle = P_COLORS[slot];
        c.shadowColor = P_COLORS[slot];
        c.shadowBlur = 8;
        c.beginPath();
        c.arc(px, by + barH / 2, small ? 4 : 4.6, 0, TAU);
        c.fill();
        c.restore();
      }
    }

    function drawSpeedo(c) {
      const view = S.view;
      const vis = S.vis;
      const w = view.w;
      const h = view.h;
      const me = vis.cars[mySlot];
      const color = P_COLORS[mySlot];
      const light = P_LIGHT[mySlot];
      const kmh = Math.max(0, Math.round(me.speed * SPEED_TO_KMH));
      const maxKmh = Math.round(H.maxSpeed * H.boostMult * SPEED_TO_KMH);
      const charge = clamp(me.chargeShown, 0, 1);
      const boosting = me.boost > 40;
      const compact = view.touch || view.mode !== 'full' || view.short;
      c.save();
      c.textBaseline = 'middle';
      if (!compact) {
        // 桌面全图模式：左下弧形速度表
        const cx = 100;
        const cy = h - 70;
        const r = 56;
        const a0 = Math.PI * 0.78;
        const a1 = Math.PI * 2.22;
        glass(c, 16, h - 146, 300, 128, 16, color, 0.64, 0.36);
        // 底板
        c.beginPath();
        c.arc(cx, cy, r + 12, 0, TAU);
        c.fillStyle = 'rgba(6,5,14,0.6)';
        c.fill();
        // 背景弧
        c.lineCap = 'round';
        c.strokeStyle = 'rgba(255,244,230,0.14)';
        c.lineWidth = 9;
        c.beginPath();
        c.arc(cx, cy, r, a0, a1);
        c.stroke();
        // 进度弧
        const frac = clamp(kmh / maxKmh, 0, 1);
        c.strokeStyle = color;
        c.shadowColor = color;
        c.shadowBlur = 14;
        c.beginPath();
        c.arc(cx, cy, r, a0, a0 + (a1 - a0) * frac);
        c.stroke();
        c.shadowBlur = 0;
        // 刻度
        for (let i = 0; i <= 6; i += 1) {
          const aa = a0 + ((a1 - a0) * i) / 6;
          const x1 = cx + Math.cos(aa) * (r - 15);
          const y1 = cy + Math.sin(aa) * (r - 15);
          const x2 = cx + Math.cos(aa) * (r - 7);
          const y2 = cy + Math.sin(aa) * (r - 7);
          c.strokeStyle = 'rgba(255,244,230,0.4)';
          c.lineWidth = 2;
          c.beginPath();
          c.moveTo(x1, y1);
          c.lineTo(x2, y2);
          c.stroke();
        }
        // 数字
        c.textAlign = 'center';
        c.font = `900 34px ${FONT_NUM}`;
        c.fillStyle = C.cream;
        c.fillText(String(kmh), cx, cy + 2);
        c.font = `700 10.5px ${FONT_DISPLAY}`;
        c.fillStyle = 'rgba(255,244,230,0.6)';
        c.fillText('KM/H', cx, cy + 26);
        // 氮气区
        const nx = 190;
        c.textAlign = 'left';
        c.font = `800 11px ${FONT_UI}`;
        c.fillStyle = 'rgba(255,244,230,0.8)';
        c.fillText('氮气 NITRO', nx, h - 116);
        rr(c, nx, h - 104, 112, 9, 4.5);
        c.fillStyle = 'rgba(255,244,230,0.14)';
        c.fill();
        if (charge > 0.004) {
          rr(c, nx, h - 104, Math.max(6, 112 * charge), 9, 4.5);
          const cg = c.createLinearGradient(nx, 0, nx + 112, 0);
          cg.addColorStop(0, '#ffb547');
          cg.addColorStop(1, light);
          c.fillStyle = cg;
          c.shadowColor = '#ffb547';
          c.shadowBlur = 10;
          c.fill();
          c.shadowBlur = 0;
        }
        // 状态行
        c.font = `700 11px ${FONT_UI}`;
        if (boosting) {
          c.fillStyle = C.amber;
          c.fillText(`BOOST ${(me.boost / 1000).toFixed(1)}s`, nx, h - 80);
        } else if (me.drifting) {
          c.fillStyle = light;
          c.fillText('DRIFT · 漂移蓄力中', nx, h - 80);
        } else if (charge >= 0.18) {
          c.fillStyle = (Math.sin(vis.time * 8) > 0) ? C.amber : 'rgba(255,214,120,0.55)';
          c.fillText('松开漂移 → 喷氮！', nx, h - 80);
        } else {
          c.fillStyle = 'rgba(255,244,230,0.5)';
          c.fillText('按住漂移过弯蓄氮', nx, h - 80);
        }
        c.fillStyle = 'rgba(255,244,230,0.42)';
        c.font = `700 10px ${FONT_UI}`;
        c.fillText(me.rank === 0 ? '当前第 1 名 · 保持住' : '当前第 2 名 · 追上去', nx, h - 60);
        if (S.auto.enabled) {
          c.fillStyle = C.gold;
          c.font = `800 10px ${FONT_DISPLAY}`;
          c.fillText('AUTO PILOT', 30, h - 28);
        }
      } else {
        // 紧凑条（手机 / 跟随镜头）
        const pw = Math.min(w - 24, view.touch ? 214 : 196);
        const ph = view.short ? 42 : 52;
        const px = (w - pw) / 2;
        const py = h - view.controlsH - ph - (view.touch ? 12 : 14);
        glass(c, px, py, pw, ph, 12, boosting ? C.amber : color, 0.84, boosting ? 0.8 : 0.42);
        // 速度数字
        c.textAlign = 'left';
        c.font = `900 ${view.short ? 25 : 30}px ${FONT_NUM}`;
        c.fillStyle = C.cream;
        const spTxt = String(kmh);
        c.fillText(spTxt, px + 12, py + ph / 2 + 1);
        const sw = c.measureText(spTxt).width;
        c.font = `700 9.5px ${FONT_DISPLAY}`;
        c.fillStyle = 'rgba(255,244,230,0.6)';
        c.fillText('KM/H', px + 15 + sw, py + ph / 2 + 4);
        // 氮气
        const barX = px + pw * 0.55;
        const barW = pw * 0.37 - 10;
        const barY = py + ph / 2 - 2;
        c.font = `800 9px ${FONT_UI}`;
        c.fillStyle = boosting ? C.amber : 'rgba(255,244,230,0.78)';
        c.fillText(boosting ? `BOOST ${(me.boost / 1000).toFixed(1)}s` : '氮气 NITRO', barX, py + 13);
        rr(c, barX, barY, barW, 7, 3.5);
        c.fillStyle = 'rgba(255,244,230,0.14)';
        c.fill();
        if (charge > 0.004) {
          rr(c, barX, barY, Math.max(5, barW * charge), 7, 3.5);
          const cg = c.createLinearGradient(barX, 0, barX + barW, 0);
          cg.addColorStop(0, '#ffb547');
          cg.addColorStop(1, light);
          c.fillStyle = cg;
          c.shadowColor = '#ffb547';
          c.shadowBlur = 8;
          c.fill();
          c.shadowBlur = 0;
        }
        c.font = `700 9.5px ${FONT_UI}`;
        c.fillStyle = boosting ? C.amber : me.drifting ? light : charge >= 0.18 ? C.gold : 'rgba(255,244,230,0.52)';
        const status = boosting ? '加速中！' : me.drifting ? '漂移蓄力…' : charge >= 0.18 ? '松开喷氮！' : me.rank === 0 ? '第 1 名' : '第 2 名';
        c.fillText(status, barX, py + ph - 11);
        // 速度条
        rr(c, px + 10, py + ph - 8, pw - 20, 2.6, 1.3);
        c.fillStyle = 'rgba(255,244,230,0.12)';
        c.fill();
        const sf = clamp(kmh / maxKmh, 0, 1);
        if (sf > 0.01) {
          rr(c, px + 10, py + ph - 8, (pw - 20) * sf, 2.6, 1.3);
          c.fillStyle = rgba(color, 0.9);
          c.fill();
        }
        if (S.auto.enabled) {
          c.textAlign = 'right';
          c.font = `800 9px ${FONT_DISPLAY}`;
          c.fillStyle = C.gold;
          c.fillText('AUTO', px + pw - 12, py + 13);
        }
      }
      c.restore();
    }

    function drawMinimap(c) {
      const view = S.view;
      const vis = S.vis;
      const t = S.track;
      const w = view.short ? 108 : 128;
      const h = view.short ? 66 : 78;
      const x = view.w - w - (view.short ? 10 : 14);
      const y = (view.short ? 8 : 14) + (view.compact ? 60 : 76);
      c.save();
      glass(c, x, y, w, h, 10, C.violet, 0.9, 0.48);
      // 适配赛道
      const bb = t.bbox;
      const pad = 10;
      const sc = Math.min((w - pad * 2) / (bb.maxX - bb.minX), (h - pad * 2) / (bb.maxY - bb.minY));
      const ox = x + (w - (bb.maxX - bb.minX) * sc) / 2 - bb.minX * sc;
      const oy = y + (h - (bb.maxY - bb.minY) * sc) / 2 - bb.minY * sc;
      c.lineJoin = 'round';
      edgePath(c, t.pts.map((p) => ({ x: ox + p.x * sc, y: oy + p.y * sc })));
      c.strokeStyle = 'rgba(160,150,220,0.34)';
      c.lineWidth = Math.max(3, t.half * 2 * sc);
      c.stroke();
      c.strokeStyle = 'rgba(255,244,230,0.34)';
      c.lineWidth = 1;
      c.stroke();
      // 终点
      const sp = trackAtS(t, 0);
      c.fillStyle = C.gold;
      c.beginPath();
      c.arc(ox + sp.x * sc, oy + sp.y * sc, 2, 0, TAU);
      c.fill();
      // 加速带
      for (const pad of t.pads) {
        c.fillStyle = 'rgba(255,181,71,0.8)';
        c.beginPath();
        c.arc(ox + pad.x * sc, oy + pad.y * sc, 1.6, 0, TAU);
        c.fill();
      }
      // 两辆车
      for (let slot = 0; slot < 2; slot += 1) {
        const car = vis.cars[slot];
        const px = ox + car.x * sc;
        const py = oy + car.y * sc;
        const isMe = slot === mySlot;
        c.save();
        c.fillStyle = P_COLORS[slot];
        c.shadowColor = P_COLORS[slot];
        c.shadowBlur = isMe ? 9 : 5;
        c.beginPath();
        c.arc(px, py, isMe ? 3.4 : 2.7, 0, TAU);
        c.fill();
        c.restore();
        if (isMe) {
          c.strokeStyle = 'rgba(255,255,255,0.9)';
          c.lineWidth = 1.2;
          c.beginPath();
          c.arc(px, py, 5.4, 0, TAU);
          c.stroke();
        }
      }
      c.font = `800 8px ${FONT_DISPLAY}`;
      c.fillStyle = 'rgba(255,244,230,0.5)';
      c.textAlign = 'left';
      c.textBaseline = 'middle';
      c.fillText('TRACK MAP', x + 8, y + h - 7);
      c.restore();
    }

    function drawScreenFx(c) {
      const view = S.view;
      const vis = S.vis;
      const w = view.w;
      const h = view.h;
      // 速度线 / 加速氛围
      const me = vis.cars[mySlot];
      const boost = me.boost > 0;
      const spN = clamp((me.speed - H.maxSpeed * 0.82) / (H.maxSpeed * 0.22), 0, 1);
      const intensity = clamp((boost ? 0.62 + Math.min(1, me.boost / 900) * 0.28 : 0) + spN * 0.32, 0, 1);
      if (intensity > 0.04) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        const cx = w / 2;
        const cy = h * 0.5;
        const n = reduceMotion ? 8 : 22;
        const color = P_COLORS[mySlot];
        for (let i = 0; i < n; i += 1) {
          const seed = i * 13.7 + 2.1;
          const ang = hash01(seed) * TAU;
          const speedPhase = (vis.time * (0.9 + hash01(seed + 1) * 0.9) + hash01(seed + 2)) % 1;
          const r0 = 0.36 + speedPhase * 0.28;
          const lenF = 0.1 + hash01(seed + 3) * 0.16;
          const x1 = cx + Math.cos(ang) * r0 * w * 0.78;
          const y1 = cy + Math.sin(ang) * r0 * h * 0.78;
          const x2 = cx + Math.cos(ang) * (r0 + lenF) * w * 0.78;
          const y2 = cy + Math.sin(ang) * (r0 + lenF) * h * 0.78;
          const a = intensity * (0.18 + 0.3 * hash01(seed + 4)) * Math.sin(speedPhase * Math.PI);
          c.strokeStyle = i % 3 === 0 ? rgba('#fff4e6', a) : rgba(color, a);
          c.lineWidth = 1.2 + hash01(seed + 5) * 2;
          c.lineCap = 'round';
          c.beginPath();
          c.moveTo(x1, y1);
          c.lineTo(x2, y2);
          c.stroke();
        }
        // 边缘速度光晕
        const vg = c.createRadialGradient(cx, cy, Math.min(w, h) * 0.34, cx, cy, Math.max(w, h) * 0.72);
        vg.addColorStop(0, rgba(color, 0));
        vg.addColorStop(0.72, rgba(color, 0.05 * intensity));
        vg.addColorStop(1, rgba(color, 0.22 * intensity));
        c.fillStyle = vg;
        c.fillRect(0, 0, w, h);
        c.restore();
      }
      // 闪屏
      if (vis.flash) {
        const f = vis.flash;
        const a = clamp(1 - f.t / f.dur, 0, 1) * (f.a || 0.2);
        c.fillStyle = `rgba(${f.color || '255,244,230'},${a})`;
        c.fillRect(0, 0, w, h);
      }
    }

    function drawCarTags(c) {
      const vis = S.vis;
      const view = S.view;
      if (!vis.ready) return;
      const small = view.w < 720 || view.h < 500;
      c.save();
      c.textBaseline = 'middle';
      for (let slot = 0; slot < 2; slot += 1) {
        const car = vis.cars[slot];
        const p = screenOf(view, car.x, car.y);
        if (p.x < -40 || p.x > view.w + 40 || p.y < -40 || p.y > view.h + 40) continue;
        const color = P_COLORS[slot];
        const isMe = slot === mySlot;
        const label = isMe ? `${P_TAGS[slot]} · YOU` : P_TAGS[slot];
        c.font = `900 ${small ? 9 : 10.5}px ${FONT_DISPLAY}`;
        const tw = c.measureText(label).width;
        const pw = tw + 12;
        const ph = small ? 15 : 17;
        const x = clamp(p.x - pw / 2, 4, view.w - pw - 4);
        const y = p.y - (small ? 22 : 27) - ph / 2;
        rr(c, x, y, pw, ph, ph / 2);
        c.fillStyle = rgba(color, isMe ? 0.95 : 0.8);
        c.fill();
        c.fillStyle = '#0b0814';
        c.textAlign = 'center';
        c.fillText(label, x + pw / 2, y + ph / 2 + 0.5);
        // 小三角指向车
        c.fillStyle = rgba(color, isMe ? 0.95 : 0.8);
        c.beginPath();
        c.moveTo(p.x - 4, y + ph + 1);
        c.lineTo(p.x + 4, y + ph + 1);
        c.lineTo(p.x, y + ph + 6);
        c.closePath();
        c.fill();
      }
      c.restore();
    }

    function drawBanners(c) {
      const view = S.view;
      const vis = S.vis;
      const w = view.w;
      const h = view.h;
      if (!vis.banners.length) return;
      c.save();
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const sorted = vis.banners.slice().sort((a, b) => a.at - b.at);
      for (const b of sorted) {
        const age = vis.time - b.at;
        const tIn = clamp(age / 0.1, 0, 1);
        const tOut = clamp((b.dur - age) / 0.26, 0, 1);
        const alpha = Math.min(tIn, tOut);
        if (alpha <= 0.01) continue;
        const base = b.size ? b.size * w : clamp(w * 0.082, 32, 88);
        const size = b.kind === 'go' ? clamp(w * 0.15, 54, 130) : base;
        const pop = 1 + 0.32 * Math.exp(-age * 9) * Math.cos(age * 16);
        const cx = w / 2;
        const cy = h * b.y;
        c.save();
        c.globalAlpha *= alpha;
        // 背后光
        const rg = c.createRadialGradient(cx, cy, 6, cx, cy, size * 2.8);
        rg.addColorStop(0, rgba(b.color, 0.22));
        rg.addColorStop(1, rgba(b.color, 0));
        c.fillStyle = rg;
        c.fillRect(cx - size * 3, cy - size * 3, size * 6, size * 6);
        // 大字
        c.save();
        c.translate(cx, cy);
        c.scale(pop, pop);
        c.transform(1, 0, -0.16, 1, 0, 0);
        c.font = `900 ${size}px ${b.kind === 'lap' ? FONT_DISPLAY : FONT_DISPLAY}`;
        c.lineJoin = 'round';
        c.lineWidth = Math.max(4, size * 0.14);
        c.strokeStyle = 'rgba(7,6,15,0.92)';
        c.strokeText(b.text, 0, 0);
        const tg = c.createLinearGradient(0, -size * 0.55, 0, size * 0.55);
        tg.addColorStop(0, '#fff8ee');
        tg.addColorStop(0.48, b.color);
        tg.addColorStop(1, b.color);
        c.shadowColor = b.color;
        c.shadowBlur = size * 0.26;
        c.fillStyle = tg;
        c.fillText(b.text, 0, 0);
        c.restore();
        if (b.sub) {
          const ss = clamp(w * 0.021, 12, 20);
          c.font = `800 ${ss}px ${FONT_UI}`;
          const sy = cy + size * 0.66 + 8;
          c.lineWidth = 4;
          c.strokeStyle = 'rgba(7,6,15,0.82)';
          c.strokeText(b.sub, cx, sy);
          c.fillStyle = 'rgba(255,244,230,0.92)';
          c.fillText(b.sub, cx, sy);
        }
        c.restore();
      }
      c.restore();
    }

    function drawOver(c) {
      const view = S.view;
      const vis = S.vis;
      const o = vis.over;
      if (!o) return;
      const w = view.w;
      const h = view.h;
      const t = vis.time - o.at;
      if (t < 0.02) return;
      const win = o.winner !== null && o.winner === mySlot;
      const draw = o.winner === null;
      const color = draw ? C.amber : win ? P_COLORS[mySlot] : P_COLORS[1 - mySlot];
      const alpha = clamp(t / 0.16, 0, 1);
      const pop = 1 + 0.28 * Math.exp(-t * 7) * Math.cos(t * 13);
      const cx = w / 2;
      const cy = h * 0.4;
      const size = clamp(w * 0.115, 46, 122);
      c.save();
      c.globalAlpha *= alpha;
      // 暗带
      const bandH = size * 2.1;
      const bg = c.createLinearGradient(0, cy - bandH / 2, 0, cy + bandH / 2);
      bg.addColorStop(0, 'rgba(7,6,15,0)');
      bg.addColorStop(0.28, 'rgba(7,6,15,0.82)');
      bg.addColorStop(0.72, 'rgba(7,6,15,0.82)');
      bg.addColorStop(1, 'rgba(7,6,15,0)');
      c.fillStyle = bg;
      c.fillRect(0, cy - bandH / 2, w, bandH);
      const rg = c.createRadialGradient(cx, cy, 10, cx, cy, size * 3);
      rg.addColorStop(0, rgba(color, 0.32));
      rg.addColorStop(1, rgba(color, 0));
      c.fillStyle = rg;
      c.fillRect(cx - size * 3, cy - size * 3, size * 6, size * 6);
      // 标题
      const title = draw ? 'DRAW' : win ? 'YOU WIN' : 'YOU LOSE';
      c.save();
      c.translate(cx, cy);
      c.scale(pop, pop);
      c.transform(1, 0, -0.16, 1, 0, 0);
      c.font = `900 ${size}px ${FONT_DISPLAY}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.lineWidth = Math.max(5, size * 0.15);
      c.strokeStyle = 'rgba(7,6,15,0.95)';
      c.strokeText(title, 0, 0);
      const tg = c.createLinearGradient(0, -size * 0.55, 0, size * 0.55);
      tg.addColorStop(0, '#fff8ee');
      tg.addColorStop(0.5, color);
      tg.addColorStop(1, color);
      c.shadowColor = color;
      c.shadowBlur = size * 0.3;
      c.fillStyle = tg;
      c.fillText(title, 0, 0);
      c.restore();
      // 副标题
      const ss = clamp(w * 0.028, 14, 24);
      c.font = `800 ${ss}px ${FONT_UI}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      let sub;
      if (draw) sub = '双方同时冲线 · 平局';
      else if (o.timedOut) sub = `${o.summary} 圈 · 100 秒进度判定`;
      else sub = `${o.summary} 圈 · 先冲线者胜`;
      c.lineWidth = 4;
      c.strokeStyle = 'rgba(7,6,15,0.85)';
      c.strokeText(sub, cx, cy + size * 0.86 + 10);
      c.fillStyle = 'rgba(255,244,230,0.94)';
      c.fillText(sub, cx, cy + size * 0.86 + 10);
      if (!draw && o.winnerName) {
        c.font = `800 ${Math.max(12, ss * 0.72)}px ${FONT_UI}`;
        c.fillStyle = rgba(P_COLORS[o.winner], 0.95);
        c.fillText(`${P_TAGS[o.winner]} ${o.winnerName} 拿下这一局`, cx, cy + size * 0.86 + 10 + ss * 1.5);
      }
      c.restore();
    }

    function drawConfetti(c) {
      const vis = S.vis;
      if (!vis.confetti.length) return;
      c.save();
      for (const p of vis.confetti) {
        const a = clamp(p.life / 0.6, 0, 1);
        c.save();
        c.globalAlpha *= a;
        c.translate(p.x, p.y);
        c.rotate(p.rot);
        c.fillStyle = p.color;
        c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        c.restore();
      }
      c.restore();
    }

    function drawIdleOverlay(c) {
      const view = S.view;
      const vis = S.vis;
      if (vis.ready) return; // 首个快照到达后由 GO 横幅接管，不再盖住赛道
      const w = view.w;
      const h = view.h;
      const age = vis.time;
      c.save();
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.globalAlpha = 1;
      const cx = w / 2;
      const cy = h * 0.42;
      const size = clamp(w * 0.105, 36, 92);
      c.save();
      c.translate(cx, cy);
      c.transform(1, 0, -0.16, 1, 0, 0);
      c.font = `900 ${size}px ${FONT_DISPLAY}`;
      c.lineJoin = 'round';
      c.lineWidth = Math.max(5, size * 0.15);
      c.strokeStyle = 'rgba(7,6,15,0.94)';
      c.strokeText('NEON DRIFT', 0, 0);
      const tg = c.createLinearGradient(-size * 3, 0, size * 3, 0);
      tg.addColorStop(0, C.pink);
      tg.addColorStop(0.5, C.cream);
      tg.addColorStop(1, C.cyan);
      c.shadowColor = 'rgba(255,92,138,0.85)';
      c.shadowBlur = size * 0.3;
      c.fillStyle = tg;
      c.fillText('NEON DRIFT', 0, 0);
      c.restore();
      c.font = `800 ${clamp(w * 0.03, 14, 24)}px ${FONT_UI}`;
      c.fillStyle = 'rgba(255,244,230,0.9)';
      c.shadowColor = 'rgba(0,0,0,0.9)';
      c.shadowBlur = 10;
      c.fillText('霓 虹 漂 移  ·  3 圈  ·  先冲线者胜', cx, cy + size * 0.9 + 14);
      c.restore();
      void age;
    }

    /* ---------- 主渲染 ---------- */
    /* ---------- Season 2：机关 / 天气 / 连击 HUD ---------- */
    function drawHazards(c) {
      const track = S.track;
      if (!track || !Array.isArray(track.hazards) || !track.hazards.length) return;
      const vis = S.vis;
      const elapsed = S.elapsedMs + Math.max(0, vis.time - (S.lastStateVis || vis.time)) * 1000;
      for (const h of track.hazards) {
        if (h.t === 'oil') {
          const x = h.x;
          const y = h.y;
          const r = h.r || 44;
          c.save();
          c.translate(x, y);
          const g = c.createRadialGradient(-r * 0.2, -r * 0.25, r * 0.1, 0, 0, r * 1.15);
          g.addColorStop(0, 'rgba(120,190,255,0.42)');
          g.addColorStop(0.55, 'rgba(40,50,110,0.82)');
          g.addColorStop(1, 'rgba(8,10,24,0.9)');
          c.fillStyle = g;
          c.beginPath();
          c.ellipse(0, 0, r * 1.18, r * 0.82, 0.2, 0, TAU);
          c.fill();
          c.strokeStyle = 'rgba(165,243,255,0.42)';
          c.lineWidth = 2.5;
          c.beginPath();
          c.ellipse(0, 0, r * 1.1, r * 0.76, 0.2, 0, TAU);
          c.stroke();
          c.strokeStyle = 'rgba(255,181,71,0.38)';
          c.lineWidth = 2;
          c.beginPath();
          c.ellipse(-r * 0.15, -r * 0.12, r * 0.58, r * 0.32, -0.3, 0, TAU);
          c.stroke();
          c.restore();
        } else if (h.t === 'ramp') {
          const x = h.x;
          const y = h.y;
          const r = h.r || 44;
          c.save();
          c.translate(x, y);
          c.rotate(h.a || 0);
          c.globalCompositeOperation = 'lighter';
          const w = r * 1.5;
          const len = r * 2.1;
          const g = c.createLinearGradient(0, -len / 2, 0, len / 2);
          g.addColorStop(0, 'rgba(255,210,74,0.07)');
          g.addColorStop(0.5, 'rgba(255,210,74,0.4)');
          g.addColorStop(1, 'rgba(255,210,74,0.07)');
          c.fillStyle = g;
          rr(c, -w / 2, -len / 2, w, len, 8);
          c.fill();
          c.strokeStyle = 'rgba(255,224,138,0.85)';
          c.lineWidth = 3;
          for (let k = -1; k <= 1; k += 1) {
            const yy = k * len * 0.26;
            c.beginPath();
            c.moveTo(-w * 0.28, yy + 9);
            c.lineTo(0, yy - 8);
            c.lineTo(w * 0.28, yy + 9);
            c.stroke();
          }
          c.restore();
        } else if (h.t === 'barrier') {
          const lateral = num(h.lat, 0) + num(h.amp, 0) * Math.sin(num(h.ph, 0) + (elapsed / 1000) * num(h.o, 0));
          const tp = trackAtS(track, num(h.s, 0) / Math.max(1, track.len));
          const bx = tp.x + tp.nx * lateral;
          const by = tp.y + tp.ny * lateral;
          const r = h.r || 28;
          c.save();
          c.translate(bx, by);
          c.globalCompositeOperation = 'lighter';
          const g = c.createRadialGradient(0, 0, r * 0.3, 0, 0, r * 2.1);
          g.addColorStop(0, 'rgba(255,138,61,0.55)');
          g.addColorStop(1, 'rgba(255,138,61,0)');
          c.fillStyle = g;
          c.beginPath();
          c.arc(0, 0, r * 2.1, 0, TAU);
          c.fill();
          c.globalCompositeOperation = 'source-over';
          c.rotate(vis.time * 0.6);
          c.fillStyle = '#1a1024';
          rr(c, -r * 0.72, -r * 0.72, r * 1.44, r * 1.44, r * 0.26);
          c.fill();
          c.strokeStyle = '#ffb547';
          c.lineWidth = 4;
          rr(c, -r * 0.72, -r * 0.72, r * 1.44, r * 1.44, r * 0.26);
          c.stroke();
          c.strokeStyle = 'rgba(255,210,74,0.9)';
          c.lineWidth = 3;
          for (let k = -1; k <= 1; k += 1) {
            c.beginPath();
            c.moveTo(-r * 0.5, k * r * 0.34 - 6);
            c.lineTo(0, k * r * 0.34 + 6);
            c.lineTo(r * 0.5, k * r * 0.34 - 6);
            c.stroke();
          }
          c.restore();
        }
      }
    }

    function drawTrackWeather(c) {
      const id = S.track && S.track.id;
      const view = S.view;
      const vis = S.vis;
      const w = view.w;
      const h = view.h;
      if (id === 'rain') {
        c.save();
        c.strokeStyle = 'rgba(170,225,255,0.2)';
        c.lineWidth = 1.6;
        c.lineCap = 'round';
        for (let i = 0; i < 64; i += 1) {
          const sp = 0.7 + hash01(i * 3.7) * 0.8;
          const x = ((hash01(i * 1.31 + 0.7) * w + vis.time * 260 * sp) % (w + 120)) - 60;
          const y = ((hash01(i * 2.71 + 3.1) * h + vis.time * 900 * sp) % (h + 80)) - 40;
          c.beginPath();
          c.moveTo(x, y);
          c.lineTo(x - 14, y + 30);
          c.stroke();
        }
        const g = c.createLinearGradient(0, h * 0.72, 0, h);
        g.addColorStop(0, 'rgba(90,160,220,0)');
        g.addColorStop(1, 'rgba(90,160,220,0.14)');
        c.fillStyle = g;
        c.fillRect(0, h * 0.72, w, h * 0.28);
        c.restore();
      } else if (id === 'tunnel') {
        c.save();
        const g = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.28, w / 2, h / 2, Math.max(w, h) * 0.72);
        g.addColorStop(0, 'rgba(4,6,12,0)');
        g.addColorStop(0.7, 'rgba(4,6,12,0.28)');
        g.addColorStop(1, 'rgba(3,5,10,0.72)');
        c.fillStyle = g;
        c.fillRect(0, 0, w, h);
        c.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 18; i += 1) {
          const x = ((hash01(i * 5.1 + 2.3) * w + vis.time * 160) % (w + 80)) - 40;
          const y = hash01(i * 3.3 + 1.1) * h * 0.3;
          c.fillStyle = `rgba(255,210,74,${(0.12 + 0.12 * Math.sin(vis.time * 2 + i)).toFixed(3)})`;
          c.beginPath();
          c.arc(x, y + 8, 2.2, 0, TAU);
          c.fill();
        }
        c.restore();
      }
    }

    function drawComboHud(c) {
      if (S.grid.open) return;
      const view = S.view;
      const vis = S.vis;
      const w = view.w;
      const h = view.h;
      const small = w < 720 || h < 500;
      const m = small ? 8 : 14;
      const panelW = small ? clamp(w * 0.29, 102, 158) : clamp(w * 0.2, 168, 244);
      const panelH = small ? 46 : 62;
      for (let slot = 0; slot < 2; slot += 1) {
        const car = vis.cars[slot];
        const color = P_COLORS[slot];
        const x = slot === 0 ? m : w - m - panelW;
        const y = m + panelH + (small ? 6 : 7);
        const combo = car.combo | 0;
        const gear = clamp(car.gear || 1, 1, 3);
        let flags = '';
        if (car.air > 0) flags += ' · 腾空';
        if (car.oil > 0) flags += ' · 打滑';
        c.save();
        c.font = `800 ${small ? 9.5 : 11}px ${FONT_UI}`;
        c.textBaseline = 'middle';
        c.textAlign = 'left';
        const full = `连击 ×${combo} · 氮气 ${ROMAN_UI[gear]}档${flags}`;
        const short = `×${combo} · ${ROMAN_UI[gear]}档${flags}`;
        const txt = small && c.measureText(full).width + 14 > panelW ? short : full;
        const tw = c.measureText(txt).width + (small ? 14 : 18);
        const pillH = small ? 16 : 19;
        glass(c, x, y, Math.min(panelW, tw), pillH, pillH / 2, combo > 0 ? C.gold : color, 0.68, combo > 0 ? 0.55 : 0.24);
        c.fillStyle = combo > 0 ? C.gold : 'rgba(255,244,230,0.62)';
        c.fillText(txt, x + (small ? 7 : 9), y + pillH / 2 + 0.5);
        c.restore();
      }
    }

    function render(dt) {
      const view = S.view;
      const vis = S.vis;
      const c = c2d;
      const w = view.w;
      const h = view.h;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, canvas.width, canvas.height);
      c.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      c.fillStyle = '#05040c';
      c.fillRect(0, 0, w, h);
      // 世界
      c.save();
      const shakeAmp = vis.shake > 0.01 ? Math.min(18, w * 0.016) * vis.shake : 0;
      const shx = shakeAmp * Math.sin(vis.time * 93 + 1.7);
      const shy = shakeAmp * Math.cos(vis.time * 71 + 0.4);
      if (view.mode === 'full') {
        // 全图模式：极轻微的呼吸/提速缩放（始终保证完整赛道留在画面内）
        const meCar = vis.cars[mySlot];
        const boostN = meCar.boost > 0 ? clamp(meCar.boost / 700, 0.35, 1) : 0;
        const spN = clamp((meCar.speed - H.maxSpeed * 0.6) / (H.maxSpeed * 0.4), 0, 1);
        const zoom = 1 + 0.012 * boostN + 0.007 * spN + 0.0025 * Math.sin(vis.time * 2.1);
        const zs = view.scale * zoom;
        c.translate(view.ox + 1500 * view.scale + shx, view.oy + 1000 * view.scale + shy);
        c.scale(zs, zs);
        c.translate(-S.track.w / 2, -S.track.h / 2);
      } else {
        c.translate(w / 2 + shx, h / 2 + shy);
        c.scale(view.scale, view.scale);
        c.translate(-vis.cam.x, -vis.cam.y);
      }
      c.imageSmoothingEnabled = true;
      c.imageSmoothingQuality = 'high';
      if (S.base) c.drawImage(S.base, 0, 0, S.track.w, S.track.h);
      drawHazards(c);
      drawPadsDynamic(c);
      drawSkids(c);
      drawParticles(c, 'under');
      drawCars(c);
      drawRings(c);
      drawParticles(c, 'over');
      drawFloats(c);
      c.restore();
      // 屏幕叠加
      c.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      if (S.fx) c.drawImage(S.fx, 0, 0, w, h);
      drawScreenFx(c);
      drawTrackWeather(c);
      drawCarTags(c);
      drawTopHud(c);
      drawComboHud(c);
      drawSpeedo(c);
      if (view.mode === 'follow') drawMinimap(c);
      drawBanners(c);
      drawIdleOverlay(c);
      if (vis.over) drawOver(c);
      drawConfetti(c);
      // 调试：帧计数
      S.frames = (S.frames || 0) + 1;
    }

    /* ---------- 主循环 ---------- */
    let raf = 0;
    let lastFrame = 0;
    let ro = null;
    let hintTimer = null;
    function frame(now) {
      if (S.destroyed) return;
      raf = requestAnimationFrame(frame);
      const dt = lastFrame ? Math.min(0.05, Math.max(0, (now - lastFrame) / 1000)) : 0.016;
      lastFrame = now;
      try {
        update(dt);
        // 选道：等待界面打开的兜底 / 自动驾驶自动锁定 / 倒计时秒数刷新
        if (S.grid.waiting && !S.grid.open && performance.now() - S.grid.attemptedAt > 850) S.grid.waiting = false;
        if (S.auto.enabled && S.grid.open && !S.grid.localLocked && S.grid.openAt && performance.now() - S.grid.openAt > 700) lockPick();
        if (S.grid.open) syncGridUi();
        if (!S.vis.over) pushInput(false);
        render(dt);
      } catch (err) {
        // 渲染异常不应打断循环；限制报错频率
        if (!S.errAt || now - S.errAt > 2000) {
          S.errAt = now;
          console.error('[neon-drift] 渲染异常', err);
        }
      }
    }

    /* ---------- 布局 / 生命周期 ---------- */
    function onResize() {
      layout();
    }
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    if (typeof ResizeObserver === 'function') {
      try {
        ro = new ResizeObserver(() => layout());
        ro.observe(root);
      } catch {
        ro = null;
      }
    }
    try {
      audio.startMusic?.('rink');
    } catch {
      /* ignore */
    }
    layout();
    // 首帧定位：把相机对到本机发车位
    {
      const me = S.vis.cars[mySlot];
      S.vis.cam.x = me.x;
      S.vis.cam.y = me.y;
    }
    hintTimer = setTimeout(() => {
      if (!S.destroyed && hintEl) hintEl.classList.add('is-fade');
    }, 9000);

    /* ---------- 调试 / E2E ---------- */
    const dbg = {
      version: '1.0',
      get mySlot() {
        return mySlot;
      },
      ready() {
        return Boolean(S.vis.ready);
      },
      mode() {
        return S.view.mode;
      },
      auto() {
        return S.auto.enabled;
      },
      autopilot(on = true) {
        S.auto.enabled = Boolean(on);
        S.auto.driftHold = false;
        return S.auto.enabled;
      },
      snapshot() {
        try {
          return S.vis.raw ? JSON.parse(JSON.stringify(S.vis.raw)) : null;
        } catch {
          return null;
        }
      },
      state() {
        const vis = S.vis;
        const me = vis.cars[mySlot];
        return {
          ready: vis.ready,
          phase: vis.raw ? vis.raw.phase : null,
          elapsed: S.elapsedMs,
          left: S.leftMs,
          mySlot,
          mode: S.view.mode,
          auto: S.auto.enabled,
          over: vis.over ? { ...vis.over } : null,
          trackLen: S.track.len,
          players: vis.cars.map((c2, i) => ({
            slot: i,
            name: players[i].name,
            x: c2.x,
            y: c2.y,
            a: c2.a,
            speed: c2.speed,
            lap: c2.lap,
            rank: c2.rank,
            prog: c2.prog,
            bestLap: c2.bestLap,
            finished: c2.finished,
          })),
          me: { x: me.x, y: me.y, a: me.a, speed: me.speed, boost: me.boost, drifting: me.drifting, charge: me.charge },
          input: { lastKey: S.lastKey, sends: sendCount },
          autoParam: AUTO_PARAM,
        };
      },
    };
    try {
      window.__neonDrift = dbg;
    } catch {
      /* ignore */
    }

    // 开始主循环
    raf = requestAnimationFrame(frame);

    function destroy() {
      S.destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (ro) {
        try {
          ro.disconnect();
        } catch {
          /* ignore */
        }
        ro = null;
      }
      if (hintTimer) clearTimeout(hintTimer);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlurWin);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      document.removeEventListener('visibilitychange', onVisChange);
      root.removeEventListener('click', onGridClick);
      S.keys.clear();
      S.grid.open = false;
      S.grid.waiting = false;
      S.vis.particles.length = 0;
      S.vis.skids.length = 0;
      S.vis.confetti.length = 0;
      try {
        if (window.__neonDrift === dbg) delete window.__neonDrift;
      } catch {
        /* ignore */
      }
      try {
        root.remove();
      } catch {
        /* ignore */
      }
    }

    return {
      onState,
      onEvent,
      onOver,
      destroy,
    };
  },
};
