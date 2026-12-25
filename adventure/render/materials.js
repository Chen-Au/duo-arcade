// 《万物皆可借》BORROWED WONDERS — 渲染共用：调色板 / 程序化 Canvas 纹理 / 几何合批 / 发光点材质
// 只依赖 vendor 的 Three.js；不加载任何外网资源。
import * as THREE from '../vendor/three/three.module.min.js';

/* ========================================================================== *
 * 调色板（午夜靛紫 + 暖金灯火 + 珊瑚粉/电青/薄荷/淡紫）
 * ========================================================================== */
export const PAL = Object.freeze({
  night: 0x0d0a2c,
  deep: 0x151040,
  indigo: 0x1e1858,
  violet: 0x2f2176,
  plum: 0x452a78,
  purple: 0x7a4fd0,
  lavender: 0xc9a2ff,
  lilac: 0xe3d2ff,
  gold: 0xffcf6e,
  amber: 0xffa64d,
  orange: 0xff8448,
  peach: 0xffb98a,
  cream: 0xfff0d2,
  sand: 0xf2d9a6,
  paper: 0xfff6e4,
  brown: 0x8a5638,
  darkwood: 0x5a3726,
  wood: 0xb87844,
  honey: 0xe0a25e,
  coral: 0xff7f96,
  rose: 0xffa3b5,
  pink: 0xffc4d2,
  cyan: 0x5fe3f5,
  teal: 0x27b6c9,
  mint: 0x9fe8c8,
  lime: 0xc8f08a,
  blue: 0x5b7cfa,
  sky: 0x8fc7ff,
  cloud: 0xdcd6ff,
  cloudLow: 0x9c8fe0,
  white: 0xffffff,
  brass: 0xd9a441,
  brassDark: 0x8a6427,
  iron: 0x6b6f9e,
  red: 0xff6b7a,
  leaf: 0x63c98a,
  leafDark: 0x348a6a,
});

export const PROP_HEX = Object.freeze({
  float: 0x7fe3ff,
  bounce: 0xffb84d,
  slick: 0x9fe8c8,
  magnet: 0xc9a2ff,
});
export const PROP_GLOW_HEX = Object.freeze({
  float: 0xb8f2ff,
  bounce: 0xffe0a3,
  slick: 0xd6fff0,
  magnet: 0xead9ff,
});

export const CAMERA_FOV = 55;
export const CAMERA_NEAR = 0.1;
export const CAMERA_FAR = 420;

export function css(hex, alpha = 1) {
  const c = new THREE.Color(hex);
  // 直接按 sRGB 十六进制画到 canvas
  const r = Math.round(hexToSrgb(hex).r * 255);
  const g = Math.round(hexToSrgb(hex).g * 255);
  const b = Math.round(hexToSrgb(hex).b * 255);
  return alpha >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`;
}

/**
 * 调亮 / 调暗一个颜色（世界/装饰/角色共用）。
 * amount ∈ [-1, 1]：正数向白色靠近，负数向黑色靠近；返回 `#rrggbb`。
 */
export function shade(hex, amount = 0) {
  const c = new THREE.Color(hex);
  const a = clamp(Number.isFinite(amount) ? amount : 0, -1, 1);
  if (a >= 0) c.lerp(new THREE.Color(0xffffff), a);
  else c.lerp(new THREE.Color(0x000000), -a);
  return `#${c.getHexString()}`;
}
function hexToSrgb(hex) {
  const n = typeof hex === 'number' ? hex : parseInt(String(hex).replace('#', ''), 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}
function rgba(hex, a) {
  const c = hexToSrgb(hex);
  return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`;
}

/** 小随机（纹理里的星点用固定种子，保证每次一样） */
export function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* ========================================================================== *
 * 程序化 Canvas 纹理
 * ========================================================================== */
function canvasTex(w, h, draw, { repeat = true, srgb = true, aniso = 4 } = {}) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(cv);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = aniso;
  tex.needsUpdate = true;
  return tex;
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawWood(ctx, w, h, o) {
  ctx.fillStyle = o.base;
  ctx.fillRect(0, 0, w, h);
  const planks = o.planks ?? 4;
  const ph = h / planks;
  for (let p = 0; p < planks; p++) {
    const y = p * ph;
    ctx.fillStyle = p % 2 ? 'rgba(255,255,255,0.055)' : 'rgba(0,0,0,0.07)';
    ctx.fillRect(0, y, w, ph);
    for (let g = 0; g < 7; g++) {
      const gy = y + ((g + 0.6) / 7) * ph;
      ctx.strokeStyle = g % 2 ? o.light : o.dark;
      ctx.globalAlpha = 0.14 + (g % 3) * 0.06;
      ctx.lineWidth = 1 + (g % 2) * 0.7;
      ctx.beginPath();
      const off = (p * 53 + g * 31) % w;
      for (let x = -8; x <= w + 8; x += 16) {
        const yy = gy + Math.sin((x + off) * 0.045 + g) * 1.7;
        if (x === -8) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = rgba(0xffffff, 0.28);
    ctx.fillRect(0, y, w, 1.6);
    ctx.fillStyle = o.seam;
    ctx.fillRect(0, y + ph - 2, w, 2);
    const jointX = ((p * 97 + 40) % (w * 0.7)) + w * 0.15;
    ctx.fillStyle = o.seam;
    ctx.fillRect(jointX, y, 2, ph);
    ctx.fillStyle = o.nails || '#3a2418';
    ctx.beginPath();
    ctx.arc(11, y + ph * 0.5, 2.2, 0, 6.3);
    ctx.arc(w - 11, y + ph * 0.5 - 1, 2.2, 0, 6.3);
    ctx.fill();
  }
}

function drawStone(ctx, w, h, o) {
  ctx.fillStyle = o.mortar;
  ctx.fillRect(0, 0, w, h);
  const rows = 4;
  const cols = 4;
  const bh = h / rows;
  const bw = w / cols;
  for (let r = 0; r < rows; r++) {
    for (let c = -1; c < cols; c++) {
      const x = c * bw + (r % 2 ? bw * 0.5 : 0) + 2;
      const y = r * bh + 2;
      const i = (r * cols + c + cols) % 3;
      ctx.fillStyle = i === 0 ? o.base : i === 1 ? o.alt : o.alt2 || o.base;
      roundRect(ctx, x, y, bw - 4, bh - 4, 6);
      ctx.fill();
      ctx.fillStyle = rgba(0xffffff, 0.12);
      roundRect(ctx, x + 2, y + 2, bw - 8, 5, 3);
      ctx.fill();
      ctx.fillStyle = rgba(0x000000, 0.14);
      ctx.fillRect(x + 4, y + bh - 8, bw - 12, 3);
    }
  }
}

function drawRoof(ctx, w, h, o) {
  ctx.fillStyle = o.seam;
  ctx.fillRect(0, 0, w, h);
  const rows = 5;
  const cols = 6;
  const tw = w / cols;
  const th = h / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = -1; c <= cols; c++) {
      const x = c * tw + (r % 2 ? tw * 0.5 : 0);
      const y = r * th;
      const k = (r * 3 + c + 9) % 4;
      ctx.fillStyle = k === 0 ? o.base : k === 1 ? o.alt : k === 2 ? o.alt2 : o.base;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + tw, y);
      ctx.lineTo(x + tw, y + th * 0.62);
      ctx.quadraticCurveTo(x + tw * 0.5, y + th * 1.18, x, y + th * 0.62);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = rgba(0x000000, 0.18);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.strokeStyle = rgba(0xffffff, 0.2);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x + 3, y + 3);
      ctx.lineTo(x + tw - 3, y + 3);
      ctx.stroke();
    }
  }
}

function drawBrass(ctx, w, h, o) {
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, o.light);
  g.addColorStop(0.45, o.base);
  g.addColorStop(1, o.dark);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 46; i++) {
    const y = (i / 46) * h + Math.sin(i * 3.1) * 2;
    ctx.strokeStyle = i % 2 ? rgba(0xffffff, 0.12) : rgba(0x000000, 0.1);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y + Math.sin(i) * 1.5);
    ctx.stroke();
  }
  ctx.strokeStyle = rgba(0x000000, 0.28);
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, w - 6, h - 6);
  ctx.strokeStyle = rgba(0xffffff, 0.22);
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, w - 20, h - 20);
  // 铆钉
  for (const [x, y] of [[20, 20], [w - 20, 20], [20, h - 20], [w - 20, h - 20]]) {
    ctx.fillStyle = rgba(0x000000, 0.35);
    ctx.beginPath();
    ctx.arc(x + 1.5, y + 1.5, 6, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = o.light;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = rgba(0xffffff, 0.55);
    ctx.beginPath();
    ctx.arc(x - 1.5, y - 1.5, 2, 0, 6.3);
    ctx.fill();
  }
}

function drawPages(ctx, w, h, o) {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, o.light);
  g.addColorStop(0.5, o.base);
  g.addColorStop(1, o.dark);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  for (let y = 10; y < h - 6; y += 11) {
    ctx.fillStyle = rgba(o.ink, 0.32);
    ctx.fillRect(14, y, w - 28 - ((y * 7) % 22), 2.2);
  }
  ctx.fillStyle = rgba(0x000000, 0.16);
  ctx.fillRect(0, 0, 6, h);
  ctx.fillRect(w - 6, 0, 6, h);
  ctx.fillStyle = o.gold;
  ctx.fillRect(0, h - 8, w, 8);
}

function drawShelf(ctx, w, h, o) {
  drawWood(ctx, w, h, { ...o, planks: 3 });
  ctx.fillStyle = rgba(0x000000, 0.26);
  ctx.fillRect(0, 0, w, 10);
  ctx.fillRect(0, h - 12, w, 12);
  ctx.fillStyle = rgba(0xffffff, 0.14);
  ctx.fillRect(0, 10, w, 2.5);
  ctx.fillStyle = rgba(0x000000, 0.18);
  for (const y of [h * 0.36, h * 0.68]) ctx.fillRect(8, y, w - 16, 5);
  ctx.fillStyle = rgba(o.light, 0.22);
  for (const y of [h * 0.36, h * 0.68]) ctx.fillRect(8, y + 5, w - 16, 2);
}

function drawGlowTexture(shape = 'glow') {
  const size = 128;
  return canvasTex(size, size, (ctx) => {
    const c = size / 2;
    if (shape === 'glow') {
      const g = ctx.createRadialGradient(c, c, 0, c, c, c);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.22, 'rgba(255,255,255,0.72)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.26)');
      g.addColorStop(0.78, 'rgba(255,255,255,0.06)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    } else {
      // spark：软核 + 四芒星
      const g = ctx.createRadialGradient(c, c, 0, c, c, c * 0.55);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.35, 'rgba(255,255,255,0.6)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
      const beam = (angle, len, wid) => {
        ctx.save();
        ctx.translate(c, c);
        ctx.rotate(angle);
        const lg = ctx.createLinearGradient(-len, 0, len, 0);
        lg.addColorStop(0, 'rgba(255,255,255,0)');
        lg.addColorStop(0.5, 'rgba(255,255,255,0.95)');
        lg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.moveTo(-len, 0);
        ctx.lineTo(0, -wid);
        ctx.lineTo(len, 0);
        ctx.lineTo(0, wid);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      };
      beam(0, c * 0.98, 5);
      beam(Math.PI / 2, c * 0.98, 5);
      beam(Math.PI / 4, c * 0.55, 3);
      beam(-Math.PI / 4, c * 0.55, 3);
      const core = ctx.createRadialGradient(c, c, 0, c, c, c * 0.28);
      core.addColorStop(0, 'rgba(255,255,255,1)');
      core.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = core;
      ctx.fillRect(0, 0, size, size);
    }
  }, { repeat: false, srgb: false, aniso: 1 });
}

function texWindowNight(seed = 7) {
  return canvasTex(512, 512, (ctx, w, h) => {
    const rnd = seeded(seed);
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#0a0a36');
    g.addColorStop(0.45, '#241c72');
    g.addColorStop(0.78, '#5a3a94');
    g.addColorStop(1, '#e07a86');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // 星云
    const neb = ctx.createRadialGradient(w * 0.3, h * 0.35, 10, w * 0.3, h * 0.35, w * 0.5);
    neb.addColorStop(0, 'rgba(160,120,255,0.22)');
    neb.addColorStop(1, 'rgba(160,120,255,0)');
    ctx.fillStyle = neb;
    ctx.fillRect(0, 0, w, h);
    // 星
    for (let i = 0; i < 150; i++) {
      const x = rnd() * w;
      const y = rnd() * h * 0.72;
      const r = 0.6 + rnd() * rnd() * 2.6;
      ctx.fillStyle = `rgba(255,${230 + Math.floor(rnd() * 25)},${190 + Math.floor(rnd() * 50)},${0.45 + rnd() * 0.55})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 6.3);
      ctx.fill();
    }
    // 十字星
    for (let i = 0; i < 7; i++) {
      const x = 40 + rnd() * (w - 80);
      const y = 30 + rnd() * h * 0.5;
      const r = 7 + rnd() * 8;
      ctx.strokeStyle = 'rgba(255,245,210,0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - r, y);
      ctx.lineTo(x + r, y);
      ctx.moveTo(x, y - r);
      ctx.lineTo(x, y + r);
      ctx.stroke();
    }
    // 月亮
    const mx = w * 0.74;
    const my = h * 0.24;
    const mg = ctx.createRadialGradient(mx, my, 8, mx, my, 110);
    mg.addColorStop(0, 'rgba(255,240,200,0.55)');
    mg.addColorStop(0.45, 'rgba(255,225,180,0.16)');
    mg.addColorStop(1, 'rgba(255,225,180,0)');
    ctx.fillStyle = mg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#fff3cf';
    ctx.beginPath();
    ctx.arc(mx, my, 42, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = 'rgba(224,188,138,0.5)';
    for (const [dx, dy, rr] of [[-14, -8, 8], [12, 10, 11], [-4, 16, 5], [16, -16, 5], [-20, 12, 4]]) {
      ctx.beginPath();
      ctx.arc(mx + dx, my + dy, rr, 0, 6.3);
      ctx.fill();
    }
    // 远处屋顶剪影
    ctx.fillStyle = '#1a1348';
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, h * 0.84);
    for (let x = 0; x <= w; x += 32) {
      const top = h * (0.8 - 0.05 * Math.abs(Math.sin(x * 0.021 + 1.2)) - (x % 96 === 0 ? 0.05 : 0));
      ctx.lineTo(x, top);
      ctx.lineTo(x + 16, top - 14);
      ctx.lineTo(x + 32, top);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
    for (let i = 0; i < 26; i++) {
      ctx.fillStyle = ['#ffcf6e', '#ff9d6e', '#ffe7a8'][i % 3];
      ctx.globalAlpha = 0.9;
      ctx.fillRect(14 + rnd() * (w - 28), h * (0.84 + rnd() * 0.1), 6, 8);
    }
    ctx.globalAlpha = 1;
  }, { repeat: false });
}

function texClockFace() {
  return canvasTex(512, 512, (ctx, w, h) => {
    const c = w / 2;
    ctx.clearRect(0, 0, w, h);
    // 外圈
    ctx.fillStyle = '#3c2a63';
    ctx.beginPath();
    ctx.arc(c, c, 252, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = '#d9a441';
    ctx.beginPath();
    ctx.arc(c, c, 238, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = '#8a6427';
    ctx.beginPath();
    ctx.arc(c, c, 222, 0, 6.3);
    ctx.fill();
    // 表盘
    const g = ctx.createRadialGradient(c, c - 40, 20, c, c, 214);
    g.addColorStop(0, '#fff8e6');
    g.addColorStop(0.75, '#ffe9bd');
    g.addColorStop(1, '#e8c88a');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(c, c, 214, 0, 6.3);
    ctx.fill();
    // 刻度
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      const big = i % 5 === 0;
      ctx.strokeStyle = big ? '#4a2f6e' : 'rgba(74,47,110,0.45)';
      ctx.lineWidth = big ? 6 : 2.5;
      ctx.beginPath();
      ctx.moveTo(c + Math.sin(a) * (big ? 178 : 192), c - Math.cos(a) * (big ? 178 : 192));
      ctx.lineTo(c + Math.sin(a) * 204, c - Math.cos(a) * 204);
      ctx.stroke();
    }
    const roman = ['XII', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];
    ctx.fillStyle = '#3b2560';
    ctx.font = 'bold 38px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.save();
      ctx.translate(c + Math.sin(a) * 146, c - Math.cos(a) * 146);
      ctx.rotate(a);
      ctx.fillText(roman[i], 0, 0);
      ctx.restore();
    }
    // 中心星盘
    ctx.fillStyle = 'rgba(201,162,255,0.32)';
    ctx.beginPath();
    ctx.arc(c, c, 86, 0, 6.3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(74,47,110,0.4)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(c + Math.sin(a) * 86, c - Math.cos(a) * 86);
      ctx.lineTo(c + Math.sin(a) * 124, c - Math.cos(a) * 124);
      ctx.stroke();
    }
    starPath(ctx, c, c, 34, 14, 5);
    ctx.fillStyle = '#ffcf6e';
    ctx.fill();
    ctx.strokeStyle = '#8a6427';
    ctx.lineWidth = 3;
    ctx.stroke();
    // 高光
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(c, c, 228, Math.PI * 1.05, Math.PI * 1.45);
    ctx.stroke();
  }, { repeat: false });
}

function starPath(ctx, cx, cy, outer, inner, points) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function texStarMap(seed = 21) {
  return canvasTex(512, 512, (ctx, w, h) => {
    const rnd = seeded(seed);
    const c = w / 2;
    ctx.clearRect(0, 0, w, h);
    // 淡淡底色盘
    const g = ctx.createRadialGradient(c, c, 20, c, c, 250);
    g.addColorStop(0, 'rgba(70,60,170,0.42)');
    g.addColorStop(0.72, 'rgba(40,34,120,0.36)');
    g.addColorStop(1, 'rgba(20,16,70,0.15)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(c, c, 250, 0, 6.3);
    ctx.fill();
    // 同心圆
    for (const r of [88, 150, 204, 246]) {
      ctx.strokeStyle = r === 246 ? 'rgba(255,207,110,0.95)' : 'rgba(255,207,110,0.55)';
      ctx.lineWidth = r === 246 ? 6 : 2;
      ctx.setLineDash(r === 150 ? [10, 10] : []);
      ctx.beginPath();
      ctx.arc(c, c, r, 0, 6.3);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // 放射线
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.strokeStyle = 'rgba(255,207,110,0.3)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a) * 80, c + Math.sin(a) * 80);
      ctx.lineTo(c + Math.cos(a) * 238, c + Math.sin(a) * 238);
      ctx.stroke();
    }
    // 星座连线与星
    const stars = [];
    for (let i = 0; i < 34; i++) {
      const a = rnd() * Math.PI * 2;
      const r = 34 + rnd() * 200;
      stars.push({ x: c + Math.cos(a) * r, y: c + Math.sin(a) * r, r: 1.8 + rnd() * 3.6 });
    }
    for (let i = 0; i < stars.length - 1; i += 2) {
      const a = stars[i];
      const b = stars[i + 1];
      if (Math.hypot(a.x - b.x, a.y - b.y) > 150) continue;
      ctx.strokeStyle = 'rgba(180,220,255,0.62)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    for (const s of stars) {
      const gg = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r * 4);
      gg.addColorStop(0, 'rgba(255,250,220,1)');
      gg.addColorStop(0.35, 'rgba(255,220,150,0.55)');
      gg.addColorStop(1, 'rgba(255,220,150,0)');
      ctx.fillStyle = gg;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r * 4, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = '#fffbe8';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, 6.3);
      ctx.fill();
    }
    // 中心八角星
    ctx.save();
    ctx.translate(c, c);
    ctx.fillStyle = 'rgba(255,207,110,0.9)';
    starPath(ctx, 0, 0, 46, 16, 8);
    ctx.fill();
    ctx.restore();
  }, { repeat: false });
}

function texRug() {
  return canvasTex(512, 256, (ctx, w, h) => {
    ctx.fillStyle = '#5a2148';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#f2b45a';
    ctx.lineWidth = 14;
    ctx.strokeRect(12, 12, w - 24, h - 24);
    ctx.strokeStyle = '#ff8f9f';
    ctx.lineWidth = 5;
    ctx.strokeRect(30, 30, w - 60, h - 60);
    ctx.fillStyle = 'rgba(60,20,80,0.55)';
    roundRect(ctx, 44, 44, w - 88, h - 88, 20);
    ctx.fill();
    // 中央菱形
    const c = { x: w / 2, y: h / 2 };
    const dia = (r, col) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(c.x, c.y - r);
      ctx.lineTo(c.x + r * 1.9, c.y);
      ctx.lineTo(c.x, c.y + r);
      ctx.lineTo(c.x - r * 1.9, c.y);
      ctx.closePath();
      ctx.fill();
    };
    dia(78, '#f2b45a');
    dia(56, '#7a3370');
    dia(36, '#ff8f9f');
    dia(16, '#ffe9b8');
    // 角落装饰
    for (const [x, y] of [[70, 70], [w - 70, 70], [70, h - 70], [w - 70, h - 70]]) {
      ctx.fillStyle = '#ffcf6e';
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = '#5a2148';
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, 6.3);
      ctx.fill();
    }
    // 流苏
    ctx.fillStyle = '#ffe2a8';
    for (let y = 4; y < h; y += 12) {
      ctx.fillRect(0, y, 8, 6);
      ctx.fillRect(w - 8, y, 8, 6);
    }
  }, { repeat: false });
}

/**
 * 创建全部共享纹理。maxAniso 由 renderer.capabilities 提供。
 */
export function createTextures(maxAniso = 4) {
  const a = Math.max(1, Math.min(8, maxAniso || 1));
  const T = {};
  T.glow = drawGlowTexture('glow');
  T.spark = drawGlowTexture('spark');

  // 木地板（借物铺暖蜂蜜色）
  T.woodShop = canvasTex(256, 256, (ctx, w, h) => drawWood(ctx, w, h, {
    base: '#c1854c', dark: '#8a5630', light: '#f0bd7c', seam: 'rgba(70,38,22,0.85)', planks: 4, nails: '#4a2a1a',
  }), { aniso: a });
  T.floorShop = canvasTex(256, 256, (ctx, w, h) => drawWood(ctx, w, h, {
    base: '#b07442', dark: '#7a4a2a', light: '#e8ad6a', seam: 'rgba(58,30,18,0.9)', planks: 6, nails: '#3d2216',
  }), { aniso: a });
  T.plankShop = canvasTex(256, 256, (ctx, w, h) => drawWood(ctx, w, h, {
    base: '#e2b077', dark: '#a87646', light: '#ffe0aa', seam: 'rgba(96,56,30,0.85)', planks: 2, nails: '#5a3822',
  }), { aniso: a });
  T.shelf = canvasTex(256, 256, (ctx, w, h) => drawShelf(ctx, w, h, {
    base: '#7a4b34', dark: '#4a2a1e', light: '#c98a58', seam: 'rgba(40,20,12,0.9)', planks: 3, nails: '#2e1a10',
  }), { aniso: a });
  T.bookCover = canvasTex(256, 256, (ctx, w, h) => {
    ctx.fillStyle = '#7a3f8f';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    for (let i = 0; i < 14; i++) ctx.fillRect(0, i * 19, w, 8);
    ctx.strokeStyle = 'rgba(255,207,110,0.85)';
    ctx.lineWidth = 7;
    ctx.strokeRect(12, 12, w - 24, h - 24);
    ctx.fillStyle = 'rgba(255,207,110,0.9)';
    starPath(ctx, w / 2, h / 2, 46, 19, 5);
    ctx.fill();
  }, { aniso: a });
  T.pages = canvasTex(256, 128, (ctx, w, h) => drawPages(ctx, w, h, {
    base: '#f7e6c4', light: '#fff6e2', dark: '#e2c898', ink: '#7a5a3a', gold: '#e9b24c',
  }), { aniso: a });

  // 夜市：偏冷的木/粉紫
  T.woodMarket = canvasTex(256, 256, (ctx, w, h) => drawWood(ctx, w, h, {
    base: '#8a6fd0', dark: '#5b439c', light: '#c0a8ff', seam: 'rgba(34,22,84,0.85)', planks: 4, nails: '#2a1a5a',
  }), { aniso: a });
  T.plankMarket = canvasTex(256, 256, (ctx, w, h) => drawWood(ctx, w, h, {
    base: '#e9b7d6', dark: '#b280b6', light: '#ffe3f3', seam: 'rgba(96,58,120,0.8)', planks: 2, nails: '#5c3a6e',
  }), { aniso: a });
  T.cloudTop = canvasTex(256, 256, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#f4f0ff');
    g.addColorStop(0.5, '#d9d2ff');
    g.addColorStop(1, '#b9aef5');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const rnd = seeded(5);
    for (let i = 0; i < 20; i++) {
      const x = rnd() * w;
      const y = rnd() * h;
      const r = 24 + rnd() * 42;
      const gg = ctx.createRadialGradient(x - r * 0.25, y - r * 0.3, 2, x, y, r);
      gg.addColorStop(0, 'rgba(255,255,255,0.55)');
      gg.addColorStop(0.7, 'rgba(255,255,255,0.12)');
      gg.addColorStop(1, 'rgba(160,140,230,0.12)');
      ctx.fillStyle = gg;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 6.3);
      ctx.fill();
    }
  }, { aniso: a });

  // 钟楼：深色木、石头、屋顶、黄铜
  T.woodTower = canvasTex(256, 256, (ctx, w, h) => drawWood(ctx, w, h, {
    base: '#6b4a6e', dark: '#3d2a4c', light: '#a67aa8', seam: 'rgba(24,14,40,0.9)', planks: 4, nails: '#c9a441',
  }), { aniso: a });
  T.plankTower = canvasTex(256, 256, (ctx, w, h) => drawWood(ctx, w, h, {
    base: '#b98a6a', dark: '#7d5844', light: '#e9c2a0', seam: 'rgba(50,30,40,0.85)', planks: 2, nails: '#d9a441',
  }), { aniso: a });
  T.stone = canvasTex(256, 256, (ctx, w, h) => drawStone(ctx, w, h, {
    mortar: '#2a2350', base: '#7a72b8', alt: '#6a62a8', alt2: '#8a80c8',
  }), { aniso: a });
  T.roofShop = canvasTex(256, 256, (ctx, w, h) => drawRoof(ctx, w, h, {
    seam: '#2a1c50', base: '#7a4fc0', alt: '#6840aa', alt2: '#8a5cd0',
  }), { aniso: a });
  T.roofTower = canvasTex(256, 256, (ctx, w, h) => drawRoof(ctx, w, h, {
    seam: '#241a48', base: '#3f4fa8', alt: '#35448f', alt2: '#4a5cc0',
  }), { aniso: a });
  T.brass = canvasTex(256, 256, (ctx, w, h) => drawBrass(ctx, w, h, {
    base: '#d9a441', light: '#ffe7a0', dark: '#8a6427',
  }), { aniso: a });
  T.metalCool = canvasTex(256, 256, (ctx, w, h) => drawBrass(ctx, w, h, {
    base: '#8f95d8', light: '#dfe3ff', dark: '#4a4f96',
  }), { aniso: a });
  T.ice = canvasTex(256, 256, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#e8fdff');
    g.addColorStop(0.4, '#a8ecfb');
    g.addColorStop(1, '#5fc4ea');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 5;
    const rnd = seeded(11);
    for (let i = 0; i < 7; i++) {
      ctx.beginPath();
      const x = rnd() * w;
      const y = rnd() * h;
      ctx.moveTo(x, y);
      ctx.lineTo(x + (rnd() - 0.5) * 140, y + (rnd() - 0.2) * 140);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    for (let i = 0; i < 12; i++) {
      roundRect(ctx, rnd() * w, rnd() * h, 10 + rnd() * 30, 4, 2);
      ctx.fill();
    }
  }, { aniso: a });

  // 具体景物
  T.windowNight = texWindowNight(7);
  T.clockFace = texClockFace();
  T.starMap = texStarMap(21);
  T.rug = texRug();
  T.windowNight2 = texWindowNight(19);

  // 物性图标（白色，由 SpriteMaterial.color 染色）
  T.icon = {
    float: texIcon('float'),
    bounce: texIcon('bounce'),
    slick: texIcon('slick'),
    magnet: texIcon('magnet'),
  };
  return T;
}

function texIcon(prop) {
  return canvasTex(128, 128, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    // 柔光底
    const g = ctx.createRadialGradient(w / 2, h / 2, 6, w / 2, h / 2, 62);
    g.addColorStop(0, 'rgba(255,255,255,0.35)');
    g.addColorStop(0.6, 'rgba(255,255,255,0.12)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (prop === 'float') {
      // 云
      ctx.beginPath();
      ctx.arc(40, 76, 20, 0, 6.3);
      ctx.arc(64, 58, 25, 0, 6.3);
      ctx.arc(90, 74, 19, 0, 6.3);
      ctx.fill();
      roundRect(ctx, 24, 72, 82, 24, 12);
      ctx.fill();
    } else if (prop === 'bounce') {
      // 双上箭头
      ctx.lineWidth = 15;
      for (const oy of [6, 34]) {
        ctx.beginPath();
        ctx.moveTo(30, 74 + oy);
        ctx.lineTo(64, 38 + oy);
        ctx.lineTo(98, 74 + oy);
        ctx.stroke();
      }
    } else if (prop === 'slick') {
      // 水滴
      ctx.beginPath();
      ctx.moveTo(64, 16);
      ctx.bezierCurveTo(88, 50, 100, 66, 100, 82);
      ctx.arc(64, 82, 36, 0, Math.PI);
      ctx.bezierCurveTo(28, 66, 40, 50, 64, 16);
      ctx.fill();
      ctx.fillStyle = 'rgba(30,40,90,0.35)';
      ctx.beginPath();
      ctx.arc(52, 84, 8, 0, 6.3);
      ctx.fill();
    } else {
      // 马蹄磁铁
      ctx.lineWidth = 24;
      ctx.beginPath();
      ctx.arc(64, 66, 30, Math.PI, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(34, 66);
      ctx.lineTo(34, 104);
      ctx.moveTo(94, 66);
      ctx.lineTo(94, 104);
      ctx.stroke();
    }
  }, { repeat: false, srgb: true, aniso: 1 });
}

/* ========================================================================== *
 * 几何缓存（全部非索引、单位尺寸），供 GeoBatch 合批
 * ========================================================================== */
function nonIndexed(geo) {
  return geo.index ? geo.toNonIndexed() : geo;
}

function makeStarGeometry(points = 5, inner = 0.46, depth = 0.36) {
  const shape = new THREE.Shape();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? 1 : inner;
    const a = (i / (points * 2)) * Math.PI * 2 + Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: depth * 0.22, bevelSize: 0.075, bevelSegments: 1, curveSegments: 1,
  });
  geo.center();
  return nonIndexed(geo);
}

function makeHeartGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, -0.9);
  s.bezierCurveTo(-1.4, 0.1, -0.9, 1.1, 0, 0.35);
  s.bezierCurveTo(0.9, 1.1, 1.4, 0.1, 0, -0.9);
  const geo = new THREE.ExtrudeGeometry(s, { depth: 0.4, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.06, bevelSegments: 1, curveSegments: 5 });
  geo.center();
  return nonIndexed(geo);
}

export const GEO = Object.freeze({
  box: nonIndexed(new THREE.BoxGeometry(1, 1, 1)),
  sphere: nonIndexed(new THREE.SphereGeometry(1, 14, 10)),
  sphereLo: nonIndexed(new THREE.SphereGeometry(1, 9, 7)),
  sphereHi: nonIndexed(new THREE.SphereGeometry(1, 20, 14)),
  ico: nonIndexed(new THREE.IcosahedronGeometry(1, 0)),
  ico1: nonIndexed(new THREE.IcosahedronGeometry(1, 1)),
  cyl: nonIndexed(new THREE.CylinderGeometry(1, 1, 1, 12)),
  cylLo: nonIndexed(new THREE.CylinderGeometry(1, 1, 1, 8)),
  cyl6: nonIndexed(new THREE.CylinderGeometry(1, 1, 1, 6)),
  cone: nonIndexed(new THREE.ConeGeometry(1, 1, 12)),
  coneLo: nonIndexed(new THREE.ConeGeometry(1, 1, 7)),
  torus: nonIndexed(new THREE.TorusGeometry(1, 0.28, 7, 18)),
  torusThin: nonIndexed(new THREE.TorusGeometry(1, 0.12, 6, 20)),
  ring: nonIndexed(new THREE.RingGeometry(0.62, 1, 28)),
  plane: nonIndexed(new THREE.PlaneGeometry(1, 1)),
  circle: nonIndexed(new THREE.CircleGeometry(1, 28)),
  dome: nonIndexed(new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2)),
  capsule: nonIndexed(new THREE.CapsuleGeometry(1, 1.4, 4, 9)),
  star5: makeStarGeometry(5, 0.46, 0.36),
  star4: makeStarGeometry(4, 0.34, 0.3),
  heart: makeHeartGeometry(),
  octa: nonIndexed(new THREE.OctahedronGeometry(1, 0)),
  tetra: nonIndexed(new THREE.TetrahedronGeometry(1, 0)),
  halfTorus: nonIndexed(new THREE.TorusGeometry(1, 0.28, 8, 16, Math.PI)),
  arch: nonIndexed(new THREE.TorusGeometry(1, 0.16, 6, 16, Math.PI)),
});

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _nm = new THREE.Matrix3();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _col = new THREE.Color();

/**
 * 合批器：把大量不同颜色的小几何合并成一个带顶点色的 BufferGeometry（一次 draw call）。
 */
export class GeoBatch {
  constructor() {
    this.p = [];
    this.n = [];
    this.c = [];
    this.verts = 0;
  }

  /**
   * @param {THREE.BufferGeometry} geo GEO.* 中的单位几何
   * @param {number|string} color 十六进制颜色
   * @param {number} x @param {number} y @param {number} z
   * @param {number} sx @param {number} sy @param {number} sz
   * @param {number} rx @param {number} ry @param {number} rz
   */
  add(geo, color, x = 0, y = 0, z = 0, sx = 1, sy = sx, sz = sx, rx = 0, ry = 0, rz = 0) {
    if (!Number.isFinite(x + y + z + sx + sy + sz + rx + ry + rz)) {
      throw new Error(`GeoBatch.add: 非有限变换参数 (${[x, y, z, sx, sy, sz, rx, ry, rz].join(',')}) color=${color}`);
    }
    _p.set(x, y, z);
    _e.set(rx, ry, rz, 'XYZ');
    _q.setFromEuler(_e);
    _s.set(sx, sy, sz);
    _m.compose(_p, _q, _s);
    _nm.getNormalMatrix(_m);
    _col.set(color);
    const pa = geo.attributes.position;
    const na = geo.attributes.normal;
    const cr = _col.r;
    const cg = _col.g;
    const cb = _col.b;
    for (let i = 0; i < pa.count; i++) {
      _v.fromBufferAttribute(pa, i).applyMatrix4(_m);
      _n.fromBufferAttribute(na, i).applyMatrix3(_nm).normalize();
      this.p.push(_v.x, _v.y, _v.z);
      this.n.push(_n.x, _n.y, _n.z);
      this.c.push(cr, cg, cb);
    }
    this.verts += pa.count;
    return this;
  }

  /** 便捷：以 (x,y) 为中心、y 为底的盒子（底面在 y，顶面 y+h） */
  boxBottom(color, x, y, z, w, h, d, ry = 0) {
    return this.add(GEO.box, color, x, y + h / 2, z, w, h, d, 0, ry, 0);
  }

  buildGeometry() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    geo.computeBoundingSphere();
    return geo;
  }

  build(material, { castShadow = false, receiveShadow = false, name = '' } = {}) {
    const mesh = new THREE.Mesh(this.buildGeometry(), material);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.name = name;
    return mesh;
  }
}

/** 发光点材质（静态光环 / 粒子共用） */
export function createGlowMaterial(texture, { blending = THREE.AdditiveBlending, depthTest = true } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: texture },
      uTime: { value: 0 },
      uHeight: { value: 900 },
      uTanHalfFov: { value: Math.tan((CAMERA_FOV * Math.PI) / 360) },
    },
    vertexShader: /* glsl */`
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      attribute float aPhase;
      attribute float aTwinkle;
      uniform float uHeight;
      uniform float uTanHalfFov;
      uniform float uTime;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float dist = max(0.25, -mv.z);
        gl_PointSize = clamp(aSize * uHeight / (2.0 * uTanHalfFov * dist), 1.0, 640.0);
        float tw = 0.76 + 0.24 * sin(uTime * 2.3 + aPhase);
        vAlpha = aAlpha * mix(1.0, tw, aTwinkle);
        vColor = aColor;
      }
    `,
    fragmentShader: /* glsl */`
      uniform sampler2D uMap;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec4 t = texture2D(uMap, gl_PointCoord);
        if (t.a * vAlpha < 0.002) discard;
        gl_FragColor = vec4(vColor, t.a * vAlpha);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    blending,
    depthWrite: false,
    depthTest,
    fog: false,
  });
}

/**
 * 静态光晕收集器（灯笼光、星点、灯火），可闪烁。
 */
export class GlowField {
  constructor() {
    this.pos = [];
    this.col = [];
    this.size = [];
    this.alpha = [];
    this.phase = [];
    this.twinkle = [];
    this.count = 0;
  }

  add(x, y, z, color, size, alpha = 1, twinkle = 0) {
    _col.set(color);
    this.pos.push(x, y, z);
    this.col.push(_col.r, _col.g, _col.b);
    this.size.push(size);
    this.alpha.push(alpha);
    this.phase.push((this.count * 1.713) % 6.283);
    this.twinkle.push(twinkle ? 1 : 0);
    this.count++;
    return this;
  }

  build(texture) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('aColor', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setAttribute('aSize', new THREE.Float32BufferAttribute(this.size, 1));
    geo.setAttribute('aAlpha', new THREE.Float32BufferAttribute(this.alpha, 1));
    geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(this.phase, 1));
    geo.setAttribute('aTwinkle', new THREE.Float32BufferAttribute(this.twinkle, 1));
    const mat = createGlowMaterial(texture);
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 5;
    return pts;
  }
}

/** 平滑缓动小工具 */
export const ease = {
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  outBack: (t) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2),
  inOut: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  outElastic: (t) => (t === 0 ? 0 : t === 1 ? 1 : Math.pow(2, -9 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
};

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
export function lerp(a, b, t) {
  return a + (b - a) * t;
}
/** 帧率无关的指数逼近 */
export function damp(cur, target, lambda, dt) {
  return lerp(cur, target, 1 - Math.exp(-lambda * dt));
}
export function angleLerp(a, b, t) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
export function dampAngle(cur, target, lambda, dt) {
  return angleLerp(cur, target, 1 - Math.exp(-lambda * dt));
}
