// 墨潮对决 INK RUSH — 客户端渲染器（Canvas 2D 涂鸦风 / 触控双摇杆 / 桌面 WASD+鼠标）
// 契约：export default { id: 'ink-rush', async create(ctx) } -> { onState, onEvent, onOver, destroy }
// 服务器权威：位置、朝向、子弹、墨迹网格、覆盖率、冲刺/墨爆冷却、计时。客户端只做表现与输入。
import { audio } from '../audio.js';

/* ============================================================================
 * 常量与调色
 * ========================================================================== */
const TAU = Math.PI * 2;
const ARENA_W = 1600;
const ARENA_H = 1000;
const GW = 64;
const GH = 40;
const CELL = 25;
const TOTAL_CELLS = GW * GH;
const OBSTACLES = [
  { x: 700, y: 200, w: 200, h: 150 },
  { x: 700, y: 650, w: 200, h: 150 },
];
// Season 2：三张地图（与服务端 server/games/ink-rush.js 的 INK_RUSH_MAPS 保持一致）
const MAPS = [
  {
    id: 'classic',
    name: '霓虹主场',
    en: 'NEON COURT',
    obstacles: OBSTACLES,
    vents: [],
    belts: [],
    tags: ['INK!', 'RUSH'],
    tint: ['#101b36', '#151336', '#0d1732', '#0a1127'],
    glowA: 'rgba(176,124,255,0.20)',
    glowB: 'rgba(215,255,79,0.10)',
  },
  {
    id: 'spring',
    name: '墨泉回廊',
    en: 'INK SPRING',
    obstacles: [
      { x: 525, y: 175, w: 150, h: 150 },
      { x: 925, y: 175, w: 150, h: 150 },
      { x: 525, y: 675, w: 150, h: 150 },
      { x: 925, y: 675, w: 150, h: 150 },
    ],
    vents: [
      { x: 800, y: 250 },
      { x: 800, y: 750 },
    ],
    belts: [],
    tags: ['泉', 'FLOW', '涌', '泉'],
    tint: ['#0e2028', '#112b2c', '#0c1c2a', '#081420'],
    glowA: 'rgba(62,230,255,0.16)',
    glowB: 'rgba(215,255,79,0.16)',
  },
  {
    id: 'docks',
    name: '传送带码头',
    en: 'CONVEYOR DOCKS',
    obstacles: [
      { x: 500, y: 250, w: 150, h: 200 },
      { x: 950, y: 250, w: 150, h: 200 },
      { x: 500, y: 550, w: 150, h: 200 },
      { x: 950, y: 550, w: 150, h: 200 },
    ],
    vents: [],
    belts: [
      { x: 300, y: 420, w: 1000, h: 50, dx: 170 },
      { x: 300, y: 530, w: 1000, h: 50, dx: -170 },
    ],
    tags: ['码头', 'CARGO', 'CARGO', '码头'],
    tint: ['#0d1830', '#111a38', '#0c152c', '#081022'],
    glowA: 'rgba(255,181,71,0.12)',
    glowB: 'rgba(62,230,255,0.16)',
  },
];
const CORE_RULES = Object.freeze({ x: 800, y: 500, spawnMs: 6000, radius: 96, pulseRadius: 155 });
const VENT_CYCLE_MS = 5000;
const VENT_ERUPT_AT_MS = 3600;
const VENT_RADIUS = 88;
const WEAPON_INFO = [
  { id: 'blaster', name: '速射枪', short: '速射', ammo: 0 },
  { id: 'sniper', name: '狙击墨弹', short: '狙击', ammo: 6, color: '#ffd84d' },
  { id: 'shotgun', name: '散弹墨枪', short: '散弹', ammo: 8, color: '#ff8a5c' },
  { id: 'roller', name: '滚刷', short: '滚刷', ammo: 8, color: '#c9a2ff' },
];
const BULLET_SPEEDS = [900, 1900, 840];
const SPAWN = [
  { x: 260, y: 500, a: 0 },
  { x: 1340, y: 500, a: Math.PI },
];
const DURATION_MS = 60000;
const DASH_CD_MS = 2400;
const BURST_CD_MS = 9000;
const BULLET_SPEED_DEFAULT = 900;
const EARLY_WIN = 65;

const FONT_CN = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Heiti SC", sans-serif';
const FONT_EN = 'Bahnschrift, "Arial Black", Impact, "Segoe UI", sans-serif';
const FONT_MONO = 'Bahnschrift, Consolas, "Courier New", monospace';
const CREAM = '#fff4e6';
const ACCENT = '#d7ff4f';
const ACCENT2 = '#b07cff';

// 玩家 / 墨色（P1 珊瑚粉 vs P2 电青；与全局玩家色一致，墨色略提饱和以压住深色场地）
const PLAYERS = [
  { base: '#ff5c8a', hot: '#ff9cc0', light: '#ffd6e4', deep: '#9c1548', r: 255, g: 92, b: 138 },
  { base: '#3ee6ff', hot: '#8df2ff', light: '#d4fcff', deep: '#087c9e', r: 62, g: 230, b: 255 },
];
const INK = [
  { base: '#ff4f91', hot: '#ff7fae', light: '#ffd2e3', deep: '#b8175b' },
  { base: '#24d8f7', hot: '#62e9ff', light: '#ccfbff', deep: '#0784ad' },
];

/* ============================================================================
 * 小工具
 * ========================================================================== */
function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}
function rand(a, b) {
  if (b === undefined) return Math.random() * a;
  return a + Math.random() * (b - a);
}
function angleDelta(a, b) {
  let d = (a - b) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}
function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function easeOutBack(t) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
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
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function num(v, d = 0) {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}
function mkCanvas(w, h, alpha = true) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d', { alpha });
  return { c, x };
}
function glowFill(g, x, y, r, color) {
  const gr = g.createRadialGradient(x, y, 0, x, y, r);
  gr.addColorStop(0, color);
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr;
  g.fillRect(x - r, y - r, r * 2, r * 2);
}
function starPath(g, x, y, spikes, outer, inner, rot = 0) {
  g.beginPath();
  for (let i = 0; i < spikes * 2; i += 1) {
    const a = rot + (i * Math.PI) / spikes;
    const r = i % 2 ? inner : outer;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) g.moveTo(px, py);
    else g.lineTo(px, py);
  }
  g.closePath();
}

/* ============================================================================
 * 渲染器
 * ========================================================================== */
export default {
  id: 'ink-rush',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage) throw new Error('ink-rush: 缺少 stage');
    const mySlot = ctx.mySlot === 1 ? 1 : 0;
    const oppSlot = 1 - mySlot;
    const rawPlayers = Array.isArray(ctx.players) ? ctx.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && x.slot === slot);
      const nm = p && typeof p.name === 'string' ? p.name.trim() : '';
      return (nm || (slot === 0 ? 'P1' : 'P2')).slice(0, 12);
    });
    const net = (ctx && ctx.net) || {};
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

    const isTouchLike =
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      (navigator.maxTouchPoints || 0) > 0;
    const animateSheen = !isTouchLike;

    /* ------------------------------ DOM ------------------------------ */
    const root = document.createElement('div');
    root.className = 'ink-root';
    root.innerHTML =
      '<canvas class="ink-canvas" aria-label="墨潮对决球场"></canvas>' +
      '<div class="ink-loadout" role="group" aria-label="特殊武器（每局只能选择一次）">' +
      '<button type="button" class="ink-wpn" data-w="1" aria-label="狙击墨弹：6 发，远射拖墨，按 1 键">' +
      '<span class="ink-wpn__key">1</span><span class="ink-wpn__name">狙击</span><span class="ink-wpn__meta">6 发</span></button>' +
      '<button type="button" class="ink-wpn" data-w="2" aria-label="散弹墨枪：8 发，近距扇形，按 2 键">' +
      '<span class="ink-wpn__key">2</span><span class="ink-wpn__name">散弹</span><span class="ink-wpn__meta">8 发</span></button>' +
      '<button type="button" class="ink-wpn" data-w="3" aria-label="滚刷：8 秒，持续刷地近战，按 3 键">' +
      '<span class="ink-wpn__key">3</span><span class="ink-wpn__name">滚刷</span><span class="ink-wpn__meta">8 秒</span></button>' +
      '</div>' +
      '<div class="ink-actions">' +
      '<button type="button" class="ink-btn ink-btn--burst" aria-label="墨爆（E 键）">' +
      '<span class="ink-btn__icon" aria-hidden="true">✹</span><span class="ink-btn__label">墨爆</span><span class="ink-btn__key">E</span></button>' +
      '<button type="button" class="ink-btn ink-btn--dash" aria-label="冲刺（Shift 键）">' +
      '<span class="ink-btn__icon" aria-hidden="true">»</span><span class="ink-btn__label">冲刺</span><span class="ink-btn__key">Shift</span></button>' +
      '</div>' +
      '<div class="ink-hint" aria-hidden="true">WASD 移动 · 鼠标瞄准 · 左键/空格喷墨 · Shift 冲刺 · E 墨爆 · 1/2/3 特殊武器（每局一次）· 站墨核/踩墨泉</div>' +
      '<div class="ink-rotate-tip" aria-hidden="true">↻ 横屏更爽 · 竖屏也能玩</div>';
    const canvas = root.querySelector('canvas');
    const btnDash = root.querySelector('.ink-btn--dash');
    const btnBurst = root.querySelector('.ink-btn--burst');
    const wpnBtns = Array.from(root.querySelectorAll('.ink-wpn'));
    const g = canvas.getContext('2d', { alpha: false });
    if (!g) throw new Error('ink-rush: Canvas 2D 不可用');
    stage.appendChild(root);

    /* ------------------------------ 视图 ------------------------------ */
    const view = {
      w: 800,
      h: 600,
      dpr: 1,
      compact: false,
      scale: 0.5,
      ax: 0,
      ay: 0,
      aw: 800,
      ah: 500,
    };
    function layout() {
      const rect = root.getBoundingClientRect();
      const w = Math.max(240, Math.floor(rect.width || stage.clientWidth || window.innerWidth || 800));
      const h = Math.max(200, Math.floor(rect.height || stage.clientHeight || window.innerHeight || 600));
      view.w = w;
      view.h = h;
      let dpr = Math.min(window.devicePixelRatio || 1, 2);
      const maxPixels = 5.4e6;
      if (w * h * dpr * dpr > maxPixels) dpr = Math.sqrt(maxPixels / (w * h));
      dpr = Math.max(1, dpr);
      view.dpr = dpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      view.compact = w < 680 || h < 500;
      // Season 2：顶部多一排特殊武器按钮
      root.classList.toggle('is-compact', view.compact);
      const topPad = view.compact ? 134 : 142;
      const bottomPad = isTouchLike ? 6 : 72;
      const marginX = isTouchLike ? 0 : 18;
      const availW = w - marginX * 2;
      const availH = h - topPad - bottomPad;
      view.scale = Math.max(0.05, Math.min(availW / ARENA_W, availH / ARENA_H));
      view.aw = ARENA_W * view.scale;
      view.ah = ARENA_H * view.scale;
      view.ax = (w - view.aw) / 2;
      view.ay = topPad + Math.max(0, (availH - view.ah) / 2);
    }

    /* --------------------------- 离屏画布 / 美术 --------------------------- */
    const floorCv = mkCanvas(ARENA_W, ARENA_H, false);
    const propsCv = mkCanvas(ARENA_W, ARENA_H, true);
    const inkCv = mkCanvas(ARENA_W, ARENA_H, true);
    const inkCompCv = mkCanvas(ARENA_W, ARENA_H, true);
    const arenaCv = mkCanvas(ARENA_W, ARENA_H, false);
    const inkCtx = inkCv.x;
    const inkCompCtx = inkCompCv.x;
    const arenaCtx = arenaCv.x;
    const floorCtx = floorCv.x;
    const propsCtx = propsCv.x;

    // 每格墨 blob 的径向渐变（以原点为中心，绘制时 translate 复用）
    const inkGrads = INK.map((c) => {
      const gr = inkCtx.createRadialGradient(0, 0, 1, 0, 0, 37);
      gr.addColorStop(0, c.light);
      gr.addColorStop(0.2, c.hot);
      gr.addColorStop(0.46, c.base);
      gr.addColorStop(0.76, c.base);
      gr.addColorStop(0.9, hexToRgba(c.base, 0.85));
      gr.addColorStop(1, hexToRgba(c.base, 0));
      return gr;
    });

    function buildFloor() {
      const f = floorCtx;
      const R = lcg(0x1a2b3c4d);
      // 底色：午夜茄紫 + 深青，不是纯黑
      let bg = f.createLinearGradient(0, 0, 1600, 1000);
      bg.addColorStop(0, '#101b36');
      bg.addColorStop(0.4, '#151336');
      bg.addColorStop(0.72, '#0d1732');
      bg.addColorStop(1, '#0a1127');
      f.fillStyle = bg;
      f.fillRect(0, 0, 1600, 1000);
      // 霓虹气团
      glowFill(f, 360, 280, 440, 'rgba(176,124,255,0.20)');
      glowFill(f, 1250, 720, 500, 'rgba(215,255,79,0.10)');
      glowFill(f, 1260, 240, 380, 'rgba(62,230,255,0.10)');
      glowFill(f, 340, 760, 380, 'rgba(255,92,138,0.11)');

      // 半调网点
      for (let y = 14; y < 1000; y += 24) {
        for (let x = 10 + ((y / 24) % 2) * 12; x < 1600; x += 24) {
          const k = (Math.sin(x * 0.011 + y * 0.013) + 1) / 2;
          const rad = 1 + k * 2.2;
          f.fillStyle = (x + y) % 3 === 0 ? 'rgba(215,255,79,0.07)' : 'rgba(176,124,255,0.08)';
          f.beginPath();
          f.arc(x, y, rad, 0, TAU);
          f.fill();
        }
      }

      // 球场线
      f.save();
      f.strokeStyle = 'rgba(215,255,79,0.13)';
      f.lineWidth = 6;
      f.beginPath();
      f.arc(800, 500, 150, 0, TAU);
      f.stroke();
      f.strokeStyle = 'rgba(255,244,230,0.10)';
      f.lineWidth = 5;
      f.beginPath();
      f.moveTo(800, 26);
      f.lineTo(800, 974);
      f.stroke();
      f.beginPath();
      f.arc(0, 500, 300, -0.58, 0.58);
      f.stroke();
      f.beginPath();
      f.arc(1600, 500, 300, Math.PI - 0.58, Math.PI + 0.58);
      f.stroke();
      f.strokeStyle = 'rgba(255,244,230,0.08)';
      f.lineWidth = 4;
      rr(f, 34, 34, 1532, 932, 22);
      f.stroke();
      // 中线小三角
      f.fillStyle = 'rgba(215,255,79,0.20)';
      f.beginPath();
      f.moveTo(800, 500 - 22);
      f.lineTo(800 + 26, 500);
      f.lineTo(800, 500 + 22);
      f.lineTo(800 - 26, 500);
      f.closePath();
      f.fill();
      f.restore();

      // 中央涂鸦大字（会被墨覆盖，开局才有）
      f.save();
      f.translate(800, 500);
      f.rotate(-0.07);
      f.textAlign = 'center';
      f.textBaseline = 'middle';
      f.lineJoin = 'round';
      f.font = `900 214px ${FONT_EN}`;
      f.fillStyle = 'rgba(215,255,79,0.095)';
      f.fillText('INK RUSH', 0, -18);
      f.lineWidth = 5;
      f.strokeStyle = 'rgba(215,255,79,0.16)';
      f.strokeText('INK RUSH', 0, -18);
      f.font = `800 76px ${FONT_CN}`;
      f.fillStyle = 'rgba(255,244,230,0.13)';
      f.fillText('墨 潮 对 决', 0, 128);
      f.restore();

      // 喷漆飞溅（低透明底纹）
      const sprites = ['#ff5c8a', '#3ee6ff', '#b07cff', '#d7ff4f', '#fff4e6'];
      for (let i = 0; i < 16; i += 1) {
        const x = 120 + R() * 1360;
        const y = 100 + R() * 800;
        const r = 26 + R() * 70;
        const c = sprites[(R() * sprites.length) | 0];
        glowFill(f, x, y, r, hexToRgba(c, 0.05 + R() * 0.06));
        for (let k = 0; k < 8; k += 1) {
          f.fillStyle = hexToRgba(c, 0.07 + R() * 0.1);
          f.beginPath();
          f.arc(x + (R() - 0.5) * r * 2.4, y + (R() - 0.5) * r * 2.4, 1.2 + R() * 3, 0, TAU);
          f.fill();
        }
      }

      // 涂鸦贴纸：星星 / 闪电 / 箭头 / 笑脸
      f.save();
      f.globalAlpha = 0.5;
      // 星星
      f.save();
      f.translate(210, 170);
      f.rotate(-0.32);
      f.fillStyle = 'rgba(215,255,79,0.34)';
      f.strokeStyle = 'rgba(9,8,22,0.85)';
      f.lineWidth = 5;
      starPath(f, 0, 0, 5, 38, 16);
      f.fill();
      f.stroke();
      f.restore();
      // 闪电
      f.save();
      f.translate(1400, 170);
      f.rotate(0.22);
      f.fillStyle = 'rgba(176,124,255,0.5)';
      f.strokeStyle = 'rgba(9,8,22,0.85)';
      f.lineWidth = 5;
      f.beginPath();
      f.moveTo(8, -40);
      f.lineTo(-20, 4);
      f.lineTo(-2, 4);
      f.lineTo(-12, 42);
      f.lineTo(22, -8);
      f.lineTo(2, -8);
      f.closePath();
      f.fill();
      f.stroke();
      f.restore();
      // 笑脸喷漆
      f.save();
      f.translate(220, 860);
      f.rotate(0.12);
      f.fillStyle = 'rgba(255,92,138,0.4)';
      f.strokeStyle = 'rgba(9,8,22,0.8)';
      f.lineWidth = 5;
      f.beginPath();
      f.arc(0, 0, 34, 0, TAU);
      f.fill();
      f.stroke();
      f.fillStyle = 'rgba(9,8,22,0.85)';
      f.beginPath();
      f.arc(-12, -8, 5, 0, TAU);
      f.arc(12, -8, 5, 0, TAU);
      f.fill();
      f.strokeStyle = 'rgba(9,8,22,0.85)';
      f.lineWidth = 5;
      f.beginPath();
      f.arc(0, 4, 17, 0.25, Math.PI - 0.25);
      f.stroke();
      f.restore();
      // 箭头
      f.save();
      f.translate(1404, 850);
      f.rotate(-0.42);
      f.strokeStyle = 'rgba(62,230,255,0.55)';
      f.lineWidth = 12;
      f.lineCap = 'round';
      f.beginPath();
      f.moveTo(-34, 24);
      f.lineTo(26, -26);
      f.moveTo(26, -26);
      f.lineTo(0, -28);
      f.moveTo(26, -26);
      f.lineTo(28, 0);
      f.stroke();
      f.restore();
      f.restore();

      // 边角小字
      f.save();
      f.fillStyle = 'rgba(255,244,230,0.30)';
      f.font = `700 22px ${FONT_EN}`;
      f.textBaseline = 'middle';
      f.fillText('COURT 02 · INK RUSH', 48, 66);
      f.textAlign = 'right';
      f.fillText('DUO ARCADE · OPEN ONLY FOR TWO', 1552, 66);
      f.textAlign = 'left';
      f.font = `700 18px ${FONT_EN}`;
      f.fillStyle = 'rgba(215,255,79,0.34)';
      f.fillText('60s · FIRST TO 65% LOCKS THE FLOOR', 48, 936);
      f.textAlign = 'right';
      f.fillText('P1 CORAL  VS  P2 VOLT', 1552, 936);
      f.restore();
    }

    function drawStickerTag(g2, o, text, color, rot, icon) {
      const cx = o.x + o.w / 2;
      const cy = o.y + o.h / 2 + 4;
      g2.save();
      g2.translate(cx, cy);
      g2.rotate(rot);
      if (icon === 'star') {
        g2.fillStyle = color;
        g2.strokeStyle = 'rgba(9,8,22,0.9)';
        g2.lineWidth = 5;
        starPath(g2, -62, -14, 5, 22, 9, 0.3);
        g2.fill();
        g2.stroke();
      }
      g2.font = `900 46px ${FONT_EN}`;
      g2.textAlign = 'center';
      g2.textBaseline = 'middle';
      g2.lineJoin = 'round';
      g2.lineWidth = 12;
      g2.strokeStyle = 'rgba(9,8,22,0.92)';
      g2.strokeText(text, 0, 0);
      g2.lineWidth = 4;
      g2.strokeStyle = 'rgba(255,244,230,0.7)';
      g2.strokeText(text, 0, 0);
      g2.fillStyle = color;
      g2.fillText(text, 0, 0);
      g2.restore();
    }

    function buildProps() {
      const p = propsCtx;
      // 内围栏：深色边框压住墨迹溢出
      p.save();
      p.lineJoin = 'round';
      p.strokeStyle = 'rgba(8,8,20,0.95)';
      p.lineWidth = 20;
      rr(p, 7, 7, 1586, 986, 24);
      p.stroke();
      // 霓虹主框
      p.shadowColor = 'rgba(215,255,79,0.9)';
      p.shadowBlur = 22;
      p.strokeStyle = 'rgba(215,255,79,0.9)';
      p.lineWidth = 4.5;
      rr(p, 15, 15, 1570, 970, 20);
      p.stroke();
      p.shadowColor = 'rgba(176,124,255,0.9)';
      p.shadowBlur = 16;
      p.strokeStyle = 'rgba(176,124,255,0.7)';
      p.lineWidth = 2.5;
      rr(p, 24, 24, 1552, 952, 16);
      p.stroke();
      p.shadowBlur = 0;
      // 围栏灯珠
      for (let i = 0; i < 16; i += 1) {
        const t = i / 16;
        const x = 80 + t * 1440;
        for (const y of [15, 985]) {
          p.beginPath();
          p.arc(x, y, 5, 0, TAU);
          p.fillStyle = i % 2 ? 'rgba(215,255,79,0.95)' : 'rgba(62,230,255,0.9)';
          p.shadowColor = i % 2 ? 'rgba(215,255,79,0.9)' : 'rgba(62,230,255,0.9)';
          p.shadowBlur = 14;
          p.fill();
        }
        const y2 = 80 + t * 840;
        for (const x2 of [15, 1585]) {
          p.beginPath();
          p.arc(x2, y2, 5, 0, TAU);
          p.fillStyle = i % 2 ? 'rgba(62,230,255,0.9)' : 'rgba(215,255,79,0.95)';
          p.shadowColor = i % 2 ? 'rgba(62,230,255,0.9)' : 'rgba(215,255,79,0.9)';
          p.shadowBlur = 14;
          p.fill();
        }
      }
      p.restore();

      // 掩体
      for (let oi = 0; oi < OBSTACLES.length; oi += 1) {
        const o = OBSTACLES[oi];
        // 投影
        p.save();
        p.fillStyle = 'rgba(0,0,0,0.42)';
        rr(p, o.x + 8, o.y + 16, o.w, o.h, 18);
        p.fill();
        p.restore();

        // 主体
        p.save();
        const bg = p.createLinearGradient(0, o.y, 0, o.y + o.h);
        bg.addColorStop(0, '#38326c');
        bg.addColorStop(0.45, '#231f4a');
        bg.addColorStop(1, '#121129');
        rr(p, o.x, o.y, o.w, o.h, 18);
        p.fillStyle = bg;
        p.fill();
        p.save();
        rr(p, o.x, o.y, o.w, o.h, 18);
        p.clip();
        // 顶部受光
        p.fillStyle = 'rgba(255,255,255,0.08)';
        p.fillRect(o.x, o.y, o.w, 24);
        // 底部警示斜纹
        const bandY = o.y + o.h - 26;
        p.fillStyle = ACCENT;
        p.fillRect(o.x, bandY, o.w, 26);
        p.strokeStyle = 'rgba(9,8,22,0.88)';
        p.lineWidth = 13;
        for (let sx = o.x - 40; sx < o.x + o.w + 40; sx += 28) {
          p.beginPath();
          p.moveTo(sx, o.y + o.h + 8);
          p.lineTo(sx + 28, bandY - 4);
          p.stroke();
        }
        // 喷漆飞点
        const rr2 = lcg(900 + oi * 37);
        for (let k = 0; k < 26; k += 1) {
          p.fillStyle = k % 2 ? 'rgba(255,92,138,0.35)' : 'rgba(62,230,255,0.35)';
          p.beginPath();
          p.arc(o.x + 20 + rr2() * (o.w - 40), o.y + 14 + rr2() * (o.h - 50), 1.5 + rr2() * 2.6, 0, TAU);
          p.fill();
        }
        p.restore();
        // 描边
        p.lineJoin = 'round';
        rr(p, o.x, o.y, o.w, o.h, 18);
        p.lineWidth = 4;
        p.strokeStyle = 'rgba(255,244,230,0.9)';
        p.stroke();
        rr(p, o.x + 8, o.y + 8, o.w - 16, o.h - 16, 11);
        p.lineWidth = 2;
        p.strokeStyle = 'rgba(176,124,255,0.85)';
        p.stroke();
        // 角铆钉
        for (const [bx, by] of [
          [o.x + 18, o.y + 18],
          [o.x + o.w - 18, o.y + 18],
          [o.x + 18, o.y + o.h - 18],
          [o.x + o.w - 18, o.y + o.h - 18],
        ]) {
          p.beginPath();
          p.arc(bx, by, 4.5, 0, TAU);
          p.fillStyle = 'rgba(255,244,230,0.85)';
          p.fill();
          p.lineWidth = 2;
          p.strokeStyle = 'rgba(9,8,22,0.9)';
          p.stroke();
        }
        p.restore();
      }
      drawStickerTag(propsCtx, OBSTACLES[0], 'INK!', '#ff5c8a', -0.1, 'star');
      drawStickerTag(propsCtx, OBSTACLES[1], 'RUSH', '#3ee6ff', 0.07, null);

      // 压暗四角，让场地更深邃
      const vg = p.createRadialGradient(800, 500, 320, 800, 500, 980);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(0.75, 'rgba(4,4,14,0.20)');
      vg.addColorStop(1, 'rgba(4,4,14,0.58)');
      p.fillStyle = vg;
      p.fillRect(0, 0, 1600, 1000);
    }

    // Season 2：新地图底图/掩体（经典场继续用上面的 buildFloor/buildProps，画面不变）
    function buildMapArt(idx) {
      if (idx === 0) {
        buildFloor();
        buildProps();
        return;
      }
      const map = MAPS[idx] || MAPS[0];
      const f = floorCtx;
      f.save();
      f.clearRect(0, 0, ARENA_W, ARENA_H);
      const bg = f.createLinearGradient(0, 0, 1600, 1000);
      bg.addColorStop(0, map.tint[0]);
      bg.addColorStop(0.42, map.tint[1]);
      bg.addColorStop(0.75, map.tint[2]);
      bg.addColorStop(1, map.tint[3]);
      f.fillStyle = bg;
      f.fillRect(0, 0, 1600, 1000);
      glowFill(f, 380, 300, 460, map.glowA);
      glowFill(f, 1240, 720, 480, map.glowB);
      glowFill(f, 1220, 260, 360, 'rgba(62,230,255,0.08)');
      glowFill(f, 360, 740, 360, 'rgba(255,92,138,0.08)');
      for (let y = 16; y < 1000; y += 26) {
        for (let x = 12 + ((y / 26) % 2) * 13; x < 1600; x += 26) {
          const k = (Math.sin(x * 0.011 + y * 0.013) + 1) / 2;
          f.fillStyle = (x + y) % 3 === 0 ? 'rgba(215,255,79,0.07)' : 'rgba(176,124,255,0.07)';
          f.beginPath();
          f.arc(x, y, 1 + k * 2, 0, TAU);
          f.fill();
        }
      }
      f.save();
      f.strokeStyle = 'rgba(215,255,79,0.12)';
      f.lineWidth = 6;
      f.beginPath();
      f.arc(800, 500, 150, 0, TAU);
      f.stroke();
      f.strokeStyle = 'rgba(255,244,230,0.09)';
      f.lineWidth = 5;
      f.beginPath();
      f.moveTo(800, 26);
      f.lineTo(800, 974);
      f.moveTo(160, 26);
      f.lineTo(160, 974);
      f.moveTo(1440, 26);
      f.lineTo(1440, 974);
      f.stroke();
      f.strokeStyle = 'rgba(255,244,230,0.07)';
      f.lineWidth = 4;
      rr(f, 34, 34, 1532, 932, 22);
      f.stroke();
      f.restore();
      f.save();
      f.translate(800, 500);
      f.rotate(-0.07);
      f.textAlign = 'center';
      f.textBaseline = 'middle';
      f.lineJoin = 'round';
      f.font = `900 200px ${FONT_EN}`;
      f.fillStyle = 'rgba(215,255,79,0.09)';
      f.fillText('INK RUSH', 0, -24);
      f.lineWidth = 5;
      f.strokeStyle = 'rgba(215,255,79,0.15)';
      f.strokeText('INK RUSH', 0, -24);
      f.font = `800 70px ${FONT_CN}`;
      f.fillStyle = 'rgba(255,244,230,0.12)';
      f.fillText('墨 潮 对 决', 0, 118);
      f.font = `800 32px ${FONT_CN}`;
      f.fillStyle = 'rgba(215,255,79,0.28)';
      f.fillText(`— ${map.name} · ${map.en} —`, 0, 180);
      f.restore();
      const R2 = lcg(idx * 777 + 42);
      const sprites = ['#ff5c8a', '#3ee6ff', '#b07cff', '#d7ff4f', '#fff4e6'];
      for (let i = 0; i < 14; i += 1) {
        const x = 120 + R2() * 1360;
        const y = 100 + R2() * 800;
        const r = 26 + R2() * 70;
        const c = sprites[(R2() * sprites.length) | 0];
        glowFill(f, x, y, r, hexToRgba(c, 0.05 + R2() * 0.05));
        for (let k = 0; k < 6; k += 1) {
          f.fillStyle = hexToRgba(c, 0.08 + R2() * 0.08);
          f.beginPath();
          f.arc(x + (R2() - 0.5) * r * 2.2, y + (R2() - 0.5) * r * 2.2, 1.2 + R2() * 2.6, 0, TAU);
          f.fill();
        }
      }
      if (map.id === 'spring') {
        for (const v of map.vents) {
          glowFill(f, v.x, v.y, 125, 'rgba(62,230,255,0.16)');
          f.fillStyle = 'rgba(8,10,24,0.55)';
          f.beginPath();
          f.arc(v.x, v.y, 98, 0, TAU);
          f.fill();
          f.strokeStyle = 'rgba(215,255,79,0.32)';
          f.lineWidth = 5;
          f.stroke();
          f.strokeStyle = 'rgba(176,124,255,0.5)';
          f.lineWidth = 2;
          f.setLineDash([10, 8]);
          f.beginPath();
          f.arc(v.x, v.y, 78, 0, TAU);
          f.stroke();
          f.setLineDash([]);
        }
        f.strokeStyle = 'rgba(62,230,255,0.10)';
        f.lineWidth = 8;
        f.lineCap = 'round';
        for (let k = 0; k < 5; k += 1) {
          f.beginPath();
          for (let x = 120; x <= 1480; x += 40) {
            const y = 110 + k * 190 + Math.sin(x * 0.02 + k) * 14;
            if (x === 120) f.moveTo(x, y);
            else f.lineTo(x, y);
          }
          f.stroke();
        }
      }
      if (map.id === 'docks') {
        for (const b of map.belts) {
          f.fillStyle = 'rgba(8,8,20,0.55)';
          rr(f, b.x, b.y, b.w, b.h, 14);
          f.fill();
          f.strokeStyle = b.dx > 0 ? 'rgba(255,181,71,0.5)' : 'rgba(62,230,255,0.55)';
          f.lineWidth = 4;
          f.stroke();
          f.strokeStyle = 'rgba(255,244,230,0.14)';
          f.lineWidth = 2;
          f.setLineDash([14, 10]);
          rr(f, b.x + 10, b.y + 8, b.w - 20, b.h - 16, 8);
          f.stroke();
          f.setLineDash([]);
        }
        f.strokeStyle = 'rgba(255,181,71,0.10)';
        f.lineWidth = 8;
        for (let k = 0; k < 4; k += 1) {
          f.beginPath();
          f.moveTo(150 + k * 30, 60);
          f.lineTo(150 + k * 30, 940);
          f.stroke();
          f.beginPath();
          f.moveTo(1450 - k * 30, 60);
          f.lineTo(1450 - k * 30, 940);
          f.stroke();
        }
        // 码头吊机/集装箱线条
        f.strokeStyle = 'rgba(255,181,71,0.22)';
        f.lineWidth = 5;
        for (let k = 0; k < 3; k += 1) {
          const yy = 120 + k * 60;
          f.beginPath();
          f.moveTo(60, yy);
          f.lineTo(200, yy);
          f.moveTo(1400, 1000 - yy);
          f.lineTo(1540, 1000 - yy);
          f.stroke();
        }
      }
      f.save();
      f.fillStyle = 'rgba(255,244,230,0.30)';
      f.font = `700 22px ${FONT_EN}`;
      f.textBaseline = 'middle';
      f.fillText(`COURT 02-${idx + 1} · ${map.name} / ${map.en}`, 48, 66);
      f.textAlign = 'right';
      f.fillText('DUO ARCADE · OPEN ONLY FOR TWO', 1552, 66);
      f.textAlign = 'left';
      f.font = `700 18px ${FONT_EN}`;
      f.fillStyle = 'rgba(215,255,79,0.34)';
      f.fillText('60s · FIRST TO 65% LOCKS THE FLOOR', 48, 936);
      f.textAlign = 'right';
      f.fillText('P1 CORAL  VS  P2 VOLT', 1552, 936);
      f.restore();
      f.restore();

      const p = propsCtx;
      p.clearRect(0, 0, ARENA_W, ARENA_H);
      p.save();
      p.lineJoin = 'round';
      p.strokeStyle = 'rgba(8,8,20,0.95)';
      p.lineWidth = 20;
      rr(p, 7, 7, 1586, 986, 24);
      p.stroke();
      const accent = map.id === 'spring' ? 'rgba(62,230,255,0.9)' : 'rgba(255,181,71,0.9)';
      p.shadowColor = accent;
      p.shadowBlur = 22;
      p.strokeStyle = accent;
      p.lineWidth = 4.5;
      rr(p, 15, 15, 1570, 970, 20);
      p.stroke();
      p.shadowColor = 'rgba(176,124,255,0.9)';
      p.shadowBlur = 16;
      p.strokeStyle = 'rgba(176,124,255,0.7)';
      p.lineWidth = 2.5;
      rr(p, 24, 24, 1552, 952, 16);
      p.stroke();
      p.shadowBlur = 0;
      for (let i = 0; i < 16; i += 1) {
        const tt = i / 16;
        const x = 80 + tt * 1440;
        for (const y of [15, 985]) {
          p.beginPath();
          p.arc(x, y, 5, 0, TAU);
          p.fillStyle = i % 2 ? 'rgba(215,255,79,0.95)' : accent;
          p.fill();
        }
        const y2 = 80 + tt * 840;
        for (const x2 of [15, 1585]) {
          p.beginPath();
          p.arc(x2, y2, 5, 0, TAU);
          p.fillStyle = i % 2 ? 'rgba(62,230,255,0.9)' : 'rgba(215,255,79,0.95)';
          p.fill();
        }
      }
      p.restore();
      const colors = ['#ff5c8a', '#3ee6ff', '#d7ff4f', '#b07cff'];
      const rots = [-0.1, 0.07, -0.05, 0.09];
      for (let oi = 0; oi < map.obstacles.length; oi += 1) {
        const o = map.obstacles[oi];
        p.save();
        p.fillStyle = 'rgba(0,0,0,0.42)';
        rr(p, o.x + 8, o.y + 16, o.w, o.h, 18);
        p.fill();
        p.restore();
        p.save();
        const obg = p.createLinearGradient(0, o.y, 0, o.y + o.h);
        obg.addColorStop(0, '#38326c');
        obg.addColorStop(0.45, '#231f4a');
        obg.addColorStop(1, '#121129');
        rr(p, o.x, o.y, o.w, o.h, 18);
        p.fillStyle = obg;
        p.fill();
        p.save();
        rr(p, o.x, o.y, o.w, o.h, 18);
        p.clip();
        p.fillStyle = 'rgba(255,255,255,0.08)';
        p.fillRect(o.x, o.y, o.w, 22);
        const bandY = o.y + o.h - 24;
        p.fillStyle = ACCENT;
        p.fillRect(o.x, bandY, o.w, 24);
        p.strokeStyle = 'rgba(9,8,22,0.88)';
        p.lineWidth = 12;
        for (let sx = o.x - 40; sx < o.x + o.w + 40; sx += 28) {
          p.beginPath();
          p.moveTo(sx, o.y + o.h + 8);
          p.lineTo(sx + 28, bandY - 4);
          p.stroke();
        }
        const rr2 = lcg(900 + idx * 57 + oi * 37);
        for (let k = 0; k < 18; k += 1) {
          p.fillStyle = k % 2 ? 'rgba(255,92,138,0.35)' : 'rgba(62,230,255,0.35)';
          p.beginPath();
          p.arc(o.x + 18 + rr2() * (o.w - 36), o.y + 12 + rr2() * (o.h - 46), 1.4 + rr2() * 2.4, 0, TAU);
          p.fill();
        }
        p.restore();
        rr(p, o.x, o.y, o.w, o.h, 18);
        p.lineWidth = 4;
        p.strokeStyle = 'rgba(255,244,230,0.9)';
        p.stroke();
        rr(p, o.x + 8, o.y + 8, o.w - 16, o.h - 16, 11);
        p.lineWidth = 2;
        p.strokeStyle = 'rgba(176,124,255,0.85)';
        p.stroke();
        for (const [bx, by] of [
          [o.x + 18, o.y + 18],
          [o.x + o.w - 18, o.y + 18],
          [o.x + 18, o.y + o.h - 18],
          [o.x + o.w - 18, o.y + o.h - 18],
        ]) {
          p.beginPath();
          p.arc(bx, by, 4.5, 0, TAU);
          p.fillStyle = 'rgba(255,244,230,0.85)';
          p.fill();
          p.lineWidth = 2;
          p.strokeStyle = 'rgba(9,8,22,0.9)';
          p.stroke();
        }
        p.restore();
        drawStickerTag(propsCtx, o, map.tags[oi % map.tags.length], colors[(oi + idx) % colors.length], rots[oi % rots.length], oi === 0 ? 'star' : null);
      }
      const vg = p.createRadialGradient(800, 500, 320, 800, 500, 980);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(0.75, 'rgba(4,4,14,0.20)');
      vg.addColorStop(1, 'rgba(4,4,14,0.58)');
      p.fillStyle = vg;
      p.fillRect(0, 0, 1600, 1000);
    }

    function makeGlossTile() {
      const { c, x } = mkCanvas(256, 256, true);
      const R = lcg(0x5eed1234);
      x.lineCap = 'round';
      // 斜向湿亮反光条
      for (let i = 0; i < 9; i += 1) {
        const sx = R() * 300 - 20;
        const sy = R() * 280 - 20;
        const len = 36 + R() * 90;
        x.strokeStyle = `rgba(255,255,255,${0.08 + R() * 0.14})`;
        x.lineWidth = 1.6 + R() * 3.6;
        x.beginPath();
        x.moveTo(sx, sy);
        x.lineTo(sx + len * 0.5, sy + len * 0.86);
        x.stroke();
      }
      // 高光小点 / 小泡泡
      for (let i = 0; i < 16; i += 1) {
        const sx = R() * 256;
        const sy = R() * 256;
        const r = 1 + R() * 3.4;
        x.strokeStyle = `rgba(255,255,255,${0.12 + R() * 0.2})`;
        x.lineWidth = 1.2 + R() * 1.2;
        x.beginPath();
        x.arc(sx, sy, r, 0, TAU);
        x.stroke();
        x.fillStyle = `rgba(255,255,255,${0.2 + R() * 0.25})`;
        x.beginPath();
        x.arc(sx - r * 0.3, sy - r * 0.35, r * 0.34, 0, TAU);
        x.fill();
      }
      // 细碎闪粉
      for (let i = 0; i < 40; i += 1) {
        x.fillStyle = `rgba(255,255,255,${0.10 + R() * 0.18})`;
        x.fillRect(R() * 256, R() * 256, 1.4, 1.4);
      }
      return c;
    }
    let glossPattern = null;
    try {
      const tile = makeGlossTile();
      glossPattern = inkCompCtx.createPattern(tile, 'repeat');
    } catch {
      glossPattern = null;
    }

    buildFloor();
    buildProps();

    /* --------------------------- 墨迹层 --------------------------- */
    const inkPrev = new Uint8Array(TOTAL_CELLS);
    let arenaDirty = true;

    function decodeGridB64(b64) {
      const bin = atob(b64);
      const cells = new Uint8Array(TOTAL_CELLS);
      for (let i = 0; i < TOTAL_CELLS; i += 1) {
        const byte = bin.charCodeAt(i >> 2);
        cells[i] = (byte >> ((i & 3) * 2)) & 3;
      }
      return cells;
    }

    function drawInkCell(idx, v) {
      const i = idx % GW;
      const j = (idx / GW) | 0;
      inkCtx.clearRect(i * CELL, j * CELL, CELL, CELL);
      if (v !== 1 && v !== 2) return;
      const cx = i * CELL + CELL / 2;
      const cy = j * CELL + CELL / 2;
      inkCtx.save();
      inkCtx.translate(cx, cy);
      inkCtx.fillStyle = inkGrads[v - 1];
      inkCtx.beginPath();
      inkCtx.arc(0, 0, 37, 0, TAU);
      inkCtx.fill();
      inkCtx.restore();
    }

    function applyGrid(cells) {
      let changed = false;
      for (let idx = 0; idx < TOTAL_CELLS; idx += 1) {
        const v = cells[idx];
        if (v === inkPrev[idx]) continue;
        inkPrev[idx] = v;
        drawInkCell(idx, v);
        changed = true;
      }
      if (changed) arenaDirty = true;
    }

    function compositeArena(now) {
      const ix = inkCompCtx;
      ix.setTransform(1, 0, 0, 1, 0, 0);
      ix.globalCompositeOperation = 'source-over';
      ix.clearRect(0, 0, ARENA_W, ARENA_H);
      ix.drawImage(inkCv.c, 0, 0);
      // 湿亮高光只作用在墨上
      ix.globalCompositeOperation = 'source-atop';
      if (glossPattern) {
        ix.fillStyle = glossPattern;
        ix.fillRect(0, 0, ARENA_W, ARENA_H);
      }
      if (animateSheen) {
        // 缓慢横扫的湿面高光带
        const t = (now % 5600) / 5600;
        const bx = -1100 + t * 2900;
        ix.save();
        ix.translate(800, 500);
        ix.rotate(-0.62);
        const sh = ix.createLinearGradient(bx, 0, bx + 360, 0);
        sh.addColorStop(0, 'rgba(255,255,255,0)');
        sh.addColorStop(0.5, 'rgba(255,255,255,0.14)');
        sh.addColorStop(1, 'rgba(255,255,255,0)');
        ix.fillStyle = sh;
        ix.fillRect(bx, -1000, 360, 2000);
        ix.restore();
      }
      ix.globalCompositeOperation = 'source-over';
      arenaCtx.setTransform(1, 0, 0, 1, 0, 0);
      arenaCtx.globalCompositeOperation = 'source-over';
      arenaCtx.drawImage(floorCv.c, 0, 0);
      arenaCtx.drawImage(inkCompCv.c, 0, 0);
      arenaCtx.drawImage(propsCv.c, 0, 0);
    }

    // 首次快照确定地图：重建底图/掩体并清空墨迹层（准备阶段先按经典场显示）
    let currentMap = 0;
    function setMap(idx) {
      const m = idx === 1 || idx === 2 ? idx : 0;
      if (m === currentMap) return;
      currentMap = m;
      buildMapArt(m);
      inkCtx.clearRect(0, 0, ARENA_W, ARENA_H);
      inkPrev.fill(0);
      arenaDirty = true;
    }

    /* --------------------------- 运行时状态 --------------------------- */
    const disp = [0, 1].map((slot) => ({
      x: SPAWN[slot].x,
      y: SPAWN[slot].y,
      a: SPAWN[slot].a,
      tx: SPAWN[slot].x,
      ty: SPAWN[slot].y,
      ta: SPAWN[slot].a,
      dashCd: 0,
      burstCd: 0,
      slow: 0,
      dash: 0,
      muzzle: 0,
      flash: 0,
      lastGhost: 0,
      lastBrushFx: 0,
      w: 0,
      wa: 0,
      ws: 0,
      f: 0,
      ch: 0,
    }));
    const state = {
      started: false,
      phase: 'play',
      leftBase: DURATION_MS,
      stateAt: 0,
      cov: [0, 0],
      bulletSpeed: BULLET_SPEED_DEFAULT,
      elapsed: 0,
      map: 0,
      core: null,
      vents: null,
    };
    // 墨核快照差分（用于无事件情况下的音效/粒子反馈）
    const coreFx = { seen: false, owner: -1, ps: 0, ct: 0 };
    const fxState = { brushSfxAt: 0, corePulseAt: 0, ventFxAt: 0 };
    const bullets = new Map();
    const particles = [];
    const ghosts = [];
    const motes = [];
    for (let i = 0; i < 26; i += 1) {
      motes.push({
        x: rand(0, ARENA_W),
        y: rand(0, ARENA_H),
        vx: rand(-10, 10),
        vy: rand(-22, -5),
        r: rand(1.4, 3.4),
        a: rand(0.1, 0.28),
        ph: rand(0, TAU),
        color: i % 3 === 0 ? '#ff5c8a' : i % 3 === 1 ? '#3ee6ff' : '#d7ff4f',
      });
    }
    const hud = { p1: 0, p2: 0, left: DURATION_MS };
    const shake = { mag: 0, x: 0, y: 0 };
    const flash = { a: 0, color: '#ffffff' };
    let banner = null;
    let over = null;

    const keys = new Set();
    const mouse = { x: 0, y: 0, inside: false, seen: false, down: false };
    let touchUsed = false;
    let stickR = 66;
    function makeStick() {
      return { active: false, id: null, ox: 0, oy: 0, x: 0, y: 0, vx: 0, vy: 0, angle: 0, moved: false, everUsed: false, lastUsed: -99999 };
    }
    const sticks = { move: makeStick(), aim: makeStick() };
    const netState = { moveX: 0, moveY: 0, moveAt: 0, aimSent: null, aimAt: 0, shootSent: false, shootAt: 0 };

    function activeNow() {
      return state.started && !over && state.phase !== 'end';
    }

    /* --------------------------- 粒子 / 特效 --------------------------- */
    function pushP(p) {
      particles.push(p);
      if (particles.length > 480) particles.splice(0, particles.length - 480);
    }
    function addShake(mag) {
      shake.mag = Math.min(26, Math.max(shake.mag, mag) + mag * 0.3);
    }
    function addFlash(a, color) {
      flash.a = Math.max(flash.a, a);
      flash.color = color || '#ffffff';
    }
    function spawnDrops(x, y, slot, count, opts = {}) {
      const ink = INK[slot];
      for (let i = 0; i < count; i += 1) {
        const ang =
          opts.dir !== undefined
            ? opts.dir + (Math.random() * 2 - 1) * (opts.spread ?? 0.7)
            : Math.random() * TAU;
        const spd = rand(opts.minSpd ?? 120, opts.maxSpd ?? 500);
        const life = (opts.life ?? 0.7) * rand(0.65, 1.15);
        const pick = Math.random();
        pushP({
          kind: 'drop',
          x: x + Math.cos(ang) * 6,
          y: y + Math.sin(ang) * 6,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          drag: 2.8,
          life,
          max: life,
          size: (opts.size ?? 1) * rand(4, 9.5),
          color: pick < 0.3 ? ink.light : pick < 0.55 ? ink.hot : ink.base,
        });
      }
    }
    function spawnRing(x, y, r0, r1, color, life, w, alpha) {
      pushP({ kind: 'ring', x, y, r0, r1, color, life, max: life, w: w ?? 7, alpha: alpha ?? 0.75 });
    }
    function spawnStar(x, y, size, color, life = 0.22) {
      pushP({ kind: 'star', x, y, size, color, life, max: life, rot: rand(-0.4, 0.4) });
    }
    function spawnConfetti(winner) {
      const palette =
        winner === 0
          ? ['#ff5c8a', '#ffd6e4', '#d7ff4f', '#fff4e6', '#b07cff']
          : winner === 1
            ? ['#3ee6ff', '#d4fcff', '#d7ff4f', '#fff4e6', '#ff5c8a']
            : ['#ff5c8a', '#3ee6ff', '#d7ff4f', '#b07cff', '#fff4e6'];
      for (let i = 0; i < 80; i += 1) {
        const life = rand(2.0, 3.4);
        pushP({
          kind: 'confetti',
          x: rand(0, ARENA_W),
          y: rand(-160, 60),
          vx: rand(-70, 70),
          vy: rand(90, 300),
          grav: 120,
          drag: 0.35,
          rot: rand(0, TAU),
          vr: rand(-7, 7),
          life,
          max: life,
          size: rand(9, 18),
          color: palette[(Math.random() * palette.length) | 0],
        });
      }
    }
    function updateEffects(dt, now) {
      for (let i = particles.length - 1; i >= 0; i -= 1) {
        const p = particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          particles[i] = particles[particles.length - 1];
          particles.pop();
          continue;
        }
        if (p.kind === 'ring') continue;
        if (p.grav) p.vy += p.grav * dt;
        p.x += (p.vx || 0) * dt;
        p.y += (p.vy || 0) * dt;
        if (p.drag) {
          const f = Math.exp(-p.drag * dt);
          if (p.vx) p.vx *= f;
          if (p.vy) p.vy *= f;
        }
        if (p.vr) p.rot = (p.rot || 0) + p.vr * dt;
      }
      for (let i = ghosts.length - 1; i >= 0; i -= 1) {
        ghosts[i].life -= dt;
        if (ghosts[i].life <= 0) ghosts.splice(i, 1);
      }
      for (const m of motes) {
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        if (m.y < -20) {
          m.y = 1020;
          m.x = rand(0, ARENA_W);
        }
        if (m.x < -20) m.x = ARENA_W + 20;
        if (m.x > ARENA_W + 20) m.x = -20;
      }
      void now;
    }

    /* --------------------------- 服务器消息 --------------------------- */
    function showBanner(text, sub, color, dur, opts = {}) {
      banner = {
        text,
        sub: sub || '',
        color: color || ACCENT,
        at: performance.now(),
        dur: dur || 1.4,
        y: opts.y ?? 0.3,
        scale: opts.scale ?? 1,
        rot: opts.rot ?? -0.025,
      };
    }

    function syncBullets(list, now) {
      const seen = new Set();
      for (const b of list) {
        if (!b || typeof b !== 'object') continue;
        const x = Number(b.x);
        const y = Number(b.y);
        const a = Number(b.a);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(a)) continue;
        const id = b.id ?? `${x}_${y}`;
        seen.add(id);
        const cur = bullets.get(id);
        if (cur) {
          cur.x = x;
          cur.y = y;
          cur.a = a;
          cur.at = now;
        } else {
          bullets.set(id, { x, y, a, o: b.o === 1 ? 1 : 0, at: now });
        }
      }
      for (const id of Array.from(bullets.keys())) {
        if (!seen.has(id)) bullets.delete(id);
      }
    }

    let introShown = false;
    function onState(snap) {
      if (!snap || typeof snap !== 'object' || over) return;
      const now = performance.now();
      const wasStarted = state.started;

      // Season 2：地图在首帧快照确定（必须先切图再应用墨迹网格）
      if (Number.isFinite(Number(snap.map))) {
        const mapIdx = Number(snap.map) === 1 || Number(snap.map) === 2 ? Number(snap.map) : 0;
        state.map = mapIdx;
        setMap(mapIdx);
      }

      if (typeof snap.grid === 'string' && snap.grid.length > 0) {
        try {
          const cells = decodeGridB64(snap.grid);
          if (cells.length === TOTAL_CELLS) applyGrid(cells);
        } catch {
          /* 坏数据忽略，保留上一帧墨迹 */
        }
      }
      if (Array.isArray(snap.players)) {
        for (const slot of [0, 1]) {
          const sp = snap.players[slot];
          if (!sp || typeof sp !== 'object') continue;
          const sx = Number(sp.x);
          const sy = Number(sp.y);
          const sa = Number(sp.a);
          if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
          const p = disp[slot];
          if (!wasStarted) {
            p.x = p.tx = sx;
            p.y = p.ty = sy;
            if (Number.isFinite(sa)) p.a = p.ta = sa;
          } else {
            p.tx = sx;
            p.ty = sy;
            if (Number.isFinite(sa)) p.ta = sa;
          }
          p.dashCd = Math.max(0, num(sp.dashCd, 0));
          p.burstCd = Math.max(0, num(sp.burstCd, 0));
          p.slow = sp.slow ? 1 : 0;
          p.dash = sp.dash ? 1 : 0;
          // Season 2：特殊武器 / 连涂
          p.w = sp.w === 1 || sp.w === 2 || sp.w === 3 ? sp.w : 0;
          p.wa = Math.max(0, num(sp.wa, 0));
          p.ws = sp.ws === 1 ? 1 : sp.ws === 2 ? 2 : 0;
          p.f = sp.f ? 1 : 0;
          p.ch = clamp(Math.round(num(sp.ch, 0)), 0, 99);
        }
      }
      if (Array.isArray(snap.bullets)) syncBullets(snap.bullets, now);
      if (Array.isArray(snap.coverage)) {
        state.cov = [clamp(num(snap.coverage[0], state.cov[0]), 0, 100), clamp(num(snap.coverage[1], state.cov[1]), 0, 100)];
      }
      // Season 2：墨核 / 墨泉归属
      state.core = snap.core && typeof snap.core === 'object' && Number.isFinite(Number(snap.core.x)) ? snap.core : null;
      state.vents = Array.isArray(snap.vents) ? snap.vents : null;
      state.bulletSpeed = num(snap.bspeed, BULLET_SPEED_DEFAULT) || BULLET_SPEED_DEFAULT;
      state.phase = snap.phase === 'ot' ? 'ot' : snap.phase === 'end' ? 'end' : 'play';
      state.leftBase = Math.max(0, num(snap.left, state.leftBase));
      state.stateAt = now;
      if (!wasStarted) {
        state.started = true;
        netState.aimSent = null;
        if (!introShown) {
          introShown = true;
          if (state.phase !== 'end') showBanner('开涂!', 'INK IT!', ACCENT, 0.95, { y: 0.3 });
        }
        addShake(4);
      }
    }

    function onEvent(evt) {
      if (!evt || typeof evt !== 'object' || over) return;
      const type = evt.type;
      switch (type) {
        case 'shoot': {
          const slot = evt.by === 1 ? 1 : 0;
          const x = num(evt.x, 0);
          const y = num(evt.y, 0);
          const a = num(evt.a, 0);
          disp[slot].muzzle = 1;
          spawnDrops(x, y, slot, 5, { dir: a, spread: 0.55, minSpd: 160, maxSpd: 480, size: 0.72, life: 0.42 });
          spawnStar(x + Math.cos(a) * 8, y + Math.sin(a) * 8, 15, INK[slot].light, 0.14);
          sfx('shoot', {
            rate: 0.9 + Math.random() * 0.22,
            gain: slot === mySlot ? 0.42 : 0.3,
            pan: slot === 0 ? -0.35 : 0.35,
          });
          break;
        }
        case 'splat': {
          const slot = evt.by === 1 ? 1 : 0;
          const x = num(evt.x, 800);
          const y = num(evt.y, 500);
          const r = num(evt.r, 96);
          spawnRing(x, y, r * 0.28, r * 0.98, INK[slot].base, 0.42, 7, 0.55);
          spawnDrops(x, y, slot, evt.blocked ? 12 : 9, { minSpd: 110, maxSpd: 540, size: 0.95, life: 0.7 });
          if (evt.blocked) {
            spawnStar(x, y, 22, INK[slot].light, 0.18);
            spawnRing(x, y, 6, 46, INK[slot].light, 0.26, 4, 0.7);
          }
          sfx('splat', {
            rate: 0.84 + Math.random() * 0.34,
            gain: slot === mySlot ? 0.4 : 0.3,
            pan: slot === 0 ? -0.35 : 0.35,
          });
          break;
        }
        case 'hit': {
          const slot = evt.by === 1 ? 1 : 0;
          const target = evt.target === 1 ? 1 : 0;
          const x = num(evt.x, 0);
          const y = num(evt.y, 0);
          disp[target].flash = 1;
          addShake(target === mySlot ? 13 : 9);
          addFlash(0.10, INK[slot].light);
          spawnRing(x, y, 24, 150, INK[slot].base, 0.45, 10, 0.8);
          spawnRing(x, y, 10, 80, INK[slot].light, 0.3, 5, 0.85);
          spawnDrops(x, y, slot, 20, { minSpd: 150, maxSpd: 680, size: 1.2, life: 0.8 });
          spawnStar(x, y, 44, INK[slot].light, 0.24);
          sfx('hit', {
            rate: 0.92 + Math.random() * 0.18,
            gain: 0.72,
            pan: slot === 0 ? -0.3 : 0.3,
          });
          sfx('splat', {
            rate: 0.78 + Math.random() * 0.2,
            gain: 0.34,
            pan: target === 0 ? -0.3 : 0.3,
            delay: 0.03,
          });
          break;
        }
        case 'dash': {
          const slot = evt.by === 1 ? 1 : 0;
          const x = num(evt.x, 0);
          const y = num(evt.y, 0);
          const dx = num(evt.dx, 1);
          const dy = num(evt.dy, 0);
          const ang = Math.atan2(dy, dx);
          for (let k = 1; k <= 3; k += 1) {
            ghosts.push({
              x: x - Math.cos(ang) * k * 38,
              y: y - Math.sin(ang) * k * 38,
              slot,
              life: 0.34 - k * 0.05,
              max: 0.34,
            });
          }
          for (let i = 0; i < 12; i += 1) {
            const perp = ang + Math.PI / 2 + rand(-0.3, 0.3);
            const off = rand(-22, 22);
            const sp = rand(180, 480);
            pushP({
              kind: 'streak',
              x: x + Math.cos(perp) * off - Math.cos(ang) * k2(i),
              y: y + Math.sin(perp) * off - Math.sin(ang) * k2(i),
              vx: Math.cos(ang) * sp,
              vy: Math.sin(ang) * sp,
              drag: 3.2,
              life: 0.32,
              max: 0.32,
              w: rand(2.5, 5),
              color: i % 3 === 0 ? INK[slot].light : INK[slot].base,
            });
          }
          spawnRing(x, y, 18, 78, INK[slot].base, 0.32, 6, 0.55);
          spawnDrops(x, y, slot, 6, { minSpd: 80, maxSpd: 280, size: 0.8, life: 0.45 });
          sfx('dash', { rate: 0.95 + Math.random() * 0.12, gain: 0.5, pan: slot === 0 ? -0.35 : 0.35 });
          break;
        }
        case 'burst': {
          const slot = evt.by === 1 ? 1 : 0;
          const x = num(evt.x, 0);
          const y = num(evt.y, 0);
          const r = num(evt.r, 170);
          addShake(16);
          addFlash(0.10, INK[slot].light);
          spawnRing(x, y, 26, r * 1.06, INK[slot].base, 0.5, 12, 0.85);
          spawnRing(x, y, 10, r * 0.7, INK[slot].light, 0.32, 6, 0.9);
          spawnDrops(x, y, slot, 30, { minSpd: 180, maxSpd: 760, size: 1.25, life: 0.9 });
          spawnStar(x, y, 62, INK[slot].light, 0.3);
          sfx('explode', { rate: 0.9 + Math.random() * 0.16, gain: 0.7, pan: slot === 0 ? -0.35 : 0.35 });
          sfx('splat', { rate: 0.72, gain: 0.38, pan: slot === 0 ? -0.35 : 0.35, delay: 0.02 });
          break;
        }
        // Season 2：特殊武器 / 滚刷 / 墨泉
        case 'weapon': {
          const slot = evt.by === 1 ? 1 : 0;
          const w = Number(evt.w);
          const info = WEAPON_INFO[w] || WEAPON_INFO[1];
          if (slot === mySlot) {
            const sub = w === 3 ? '8 秒持续刷地 · 每局一次' : `${info.ammo} 发 · 每局一次`;
            showBanner(`${info.name}!`, sub, info.color || ACCENT, 1.15, { y: 0.24 });
          }
          spawnRing(disp[slot].x, disp[slot].y, 18, 124, info.color || ACCENT, 0.38, 6, 0.7);
          spawnStar(disp[slot].x, disp[slot].y, 46, info.color || ACCENT, 0.28);
          sfx('powerup', { gain: 0.42, rate: 0.92 + w * 0.04 });
          break;
        }
        case 'weapon-end': {
          const slot = evt.by === 1 ? 1 : 0;
          if (slot === mySlot) showBanner('特殊武器用尽', 'BACK TO BLASTER', CREAM, 0.85, { y: 0.24 });
          break;
        }
        case 'brush': {
          const slot = evt.by === 1 ? 1 : 0;
          const x = num(evt.x, 0);
          const y = num(evt.y, 0);
          const a = num(evt.a, 0);
          const t = performance.now();
          if (t - fxState.brushSfxAt > 170) {
            fxState.brushSfxAt = t;
            spawnDrops(x + Math.cos(a) * 16, y + Math.sin(a) * 16, slot, 4, {
              dir: a,
              spread: 1.25,
              minSpd: 80,
              maxSpd: 330,
              size: 0.7,
              life: 0.4,
            });
            sfx('splat', { rate: 1.12 + Math.random() * 0.2, gain: slot === mySlot ? 0.18 : 0.13, pan: slot === 0 ? -0.3 : 0.3 });
          }
          break;
        }
        case 'brush-hit': {
          const slot = evt.by === 1 ? 1 : 0;
          const target = evt.target === 1 ? 1 : 0;
          const x = num(evt.x, 0);
          const y = num(evt.y, 0);
          disp[target].flash = 1;
          addShake(7);
          spawnStar(x, y, 38, INK[slot].light, 0.22);
          spawnDrops(x, y, slot, 12, { minSpd: 120, maxSpd: 460, size: 0.9, life: 0.55 });
          sfx('hit', { gain: 0.55, rate: 0.98, pan: slot === 0 ? -0.3 : 0.3 });
          break;
        }
        case 'vent': {
          const slot = evt.by === 1 ? 1 : 0;
          const x = num(evt.x, 0);
          const y = num(evt.y, 0);
          spawnRing(x, y, 30, 120, PLAYERS[slot].base, 0.5, 7, 0.7);
          sfx('powerup', { gain: 0.32, rate: 1.18, pan: slot === 0 ? -0.3 : 0.3 });
          break;
        }
        case 'vent-erupt': {
          const slot = evt.by === 1 ? 1 : 0;
          const x = num(evt.x, 0);
          const y = num(evt.y, 0);
          const r = clamp(num(evt.r, 88), 30, 220);
          spawnRing(x, y, 18, r * 1.15, INK[slot].base, 0.5, 9, 0.78);
          spawnRing(x, y, 8, r * 0.65, INK[slot].light, 0.34, 5, 0.85);
          spawnDrops(x, y, slot, 14, { minSpd: 100, maxSpd: 520, size: 0.95, life: 0.65 });
          sfx('splat', { rate: 0.86, gain: 0.38, pan: slot === 0 ? -0.3 : 0.3 });
          break;
        }
        case 'final10': {
          showBanner('最后 10 秒!', 'FINAL 10s · 抢地!', '#ff6b6b', 1.45, { y: 0.3 });
          addShake(5);
          addFlash(0.10, '#ff3860');
          sfx('alarm', { gain: 0.55, rate: 1 });
          break;
        }
        case 'tick': {
          const left = num(evt.left, 0);
          sfx('tick', { gain: 0.42, rate: 0.9 + Math.max(0, Math.min(9, 10 - left)) * 0.025 });
          break;
        }
        case 'overtime': {
          showBanner('加时! 墨潮未分', 'SUDDEN INK · +10s', ACCENT, 1.7, { y: 0.3 });
          addShake(7);
          addFlash(0.14, ACCENT);
          sfx('powerup', { gain: 0.65, rate: 1 });
          break;
        }
        case 'finish': {
          state.phase = 'end';
          state.finishReason = typeof evt.reason === 'string' ? evt.reason : 'finished';
          break;
        }
        default:
          break;
      }
    }

    function onOver(result) {
      if (over) return;
      const res = result && typeof result === 'object' ? result : {};
      const winner = res.winner === 0 || res.winner === 1 ? res.winner : null;
      const stats = res.stats && typeof res.stats === 'object' ? res.stats : {};
      const now = performance.now();
      releaseInputs(true);
      over = {
        at: now,
        winner,
        reason: typeof res.reason === 'string' ? res.reason : 'finished',
        stats,
        mySlot,
      };
      state.phase = 'end';
      state.finishReason = over.reason;
      if (Array.isArray(stats.coverage) && stats.coverage.length >= 2) {
        state.cov = [clamp(num(stats.coverage[0], state.cov[0]), 0, 100), clamp(num(stats.coverage[1], state.cov[1]), 0, 100)];
      }
      addShake(19);
      addFlash(0.26, winner === null ? ACCENT : PLAYERS[winner].base);
      spawnConfetti(winner);
      const covStr = Array.isArray(stats.coverage)
        ? `${num(stats.coverage[0]).toFixed(1)}% : ${num(stats.coverage[1]).toFixed(1)}%`
        : '';
      let text;
      let sub;
      if (winner === null) {
        text = '平局! 墨潮未分';
        sub = 'DRAW · 加时仍平';
      } else if (winner === mySlot) {
        text = '你占领了球场!';
        sub = `P${winner + 1} WINS${covStr ? ' · ' + covStr : ''}`;
      } else {
        text = `P${winner + 1} 占领了球场!`;
        sub = `${names[winner]} WINS${covStr ? ' · ' + covStr : ''}`;
      }
      if (over.reason === 'early') sub = `65% 提前锁定 · ${sub}`;
      else if (over.reason === 'overtime') sub = `加时决胜 · ${sub}`;
      else if (over.reason === 'time') sub = `60 秒终场 · ${sub}`;
      showBanner(text, sub, winner === null ? ACCENT : PLAYERS[winner].base, 6.5, { y: 0.2, scale: 0.92 });
      sfx('whoosh', { gain: 0.45, rate: 0.9 });
    }

    // 在 dash 粒子生成里用到的小偏移
    function k2(i) {
      return (i % 4) * 26 + 10;
    }

    /* --------------------------- 输入：桌面键鼠 --------------------------- */
    const MOVE_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
    function isTypingTarget(t) {
      if (!t || !t.tagName) return false;
      const tag = t.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable === true;
    }
    const pressTimers = new Map();
    function pulseBtn(btn) {
      if (!btn) return;
      btn.classList.add('is-pressed');
      const old = pressTimers.get(btn);
      if (old) clearTimeout(old);
      pressTimers.set(
        btn,
        setTimeout(() => {
          btn.classList.remove('is-pressed');
          pressTimers.delete(btn);
        }, 130),
      );
    }
    function doDash() {
      if (!activeNow()) return;
      sendInput({ type: 'dash' });
      pulseBtn(btnDash);
    }
    function doBurst() {
      if (!activeNow()) return;
      sendInput({ type: 'burst' });
      pulseBtn(btnBurst);
    }
    // Season 2：特殊武器（每局一次；点按钮 / 按 1·2·3）
    function pickWeapon(w) {
      if (!activeNow()) return;
      if (w !== 1 && w !== 2 && w !== 3) return;
      if (disp[mySlot].ws !== 0) return;
      sendInput({ type: 'weapon', w });
      pulseBtn(wpnBtns[w - 1]);
    }
    function bindWeaponButton(btn) {
      const w = Number(btn.dataset && btn.dataset.w) || 0;
      if (!w) return;
      const meta = btn.querySelector('.ink-wpn__meta');
      if (meta && !btn.dataset.meta) btn.dataset.meta = meta.textContent;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        unlockAudio();
        pickWeapon(w);
      });
      btn.addEventListener('click', (e) => {
        if (e.detail === 0) {
          e.preventDefault();
          unlockAudio();
          pickWeapon(w);
        }
      });
      btn.addEventListener('contextmenu', onContextMenu);
    }
    for (const btn of wpnBtns) bindWeaponButton(btn);

    function onKeyDown(e) {
      if (isTypingTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const code = e.code;
      if (MOVE_CODES.has(code)) {
        keys.add(code);
        if (activeNow()) e.preventDefault();
        return;
      }
      if (code === 'Space') {
        keys.add('Space');
        unlockAudio();
        if (activeNow()) e.preventDefault();
        return;
      }
      if (code === 'ShiftLeft' || code === 'ShiftRight') {
        if (!e.repeat) doDash();
        return;
      }
      if (code === 'KeyE') {
        if (!e.repeat) doBurst();
      }
      if (code === 'Digit1' || code === 'Numpad1') {
        if (!e.repeat) pickWeapon(1);
        if (activeNow()) e.preventDefault();
        return;
      }
      if (code === 'Digit2' || code === 'Numpad2') {
        if (!e.repeat) pickWeapon(2);
        if (activeNow()) e.preventDefault();
        return;
      }
      if (code === 'Digit3' || code === 'Numpad3') {
        if (!e.repeat) pickWeapon(3);
        if (activeNow()) e.preventDefault();
      }
    }
    function onKeyUp(e) {
      keys.delete(e.code);
    }
    function onWindowBlur() {
      releaseInputs(true);
    }
    function onVisibilityChange() {
      if (document.hidden) releaseInputs(true);
    }

    function releaseInputs(send) {
      keys.clear();
      mouse.down = false;
      for (const s of [sticks.move, sticks.aim]) {
        s.active = false;
        s.id = null;
        s.vx = 0;
        s.vy = 0;
        s.moved = false;
      }
      if (send && state.started) {
        if (netState.shootSent) {
          netState.shootSent = false;
          sendInput({ type: 'shoot', on: false });
        }
        if (netState.moveX !== 0 || netState.moveY !== 0) {
          netState.moveX = 0;
          netState.moveY = 0;
          sendInput({ type: 'move', x: 0, y: 0 });
        }
      }
    }

    function localPos(e) {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    function onCanvasPointerDown(e) {
      unlockAudio();
      const pos = localPos(e);
      if (e.pointerType === 'mouse') {
        mouse.x = pos.x;
        mouse.y = pos.y;
        mouse.inside = true;
        mouse.seen = true;
        if (e.button === 0) {
          mouse.down = true;
          e.preventDefault();
        } else if (e.button === 2) {
          e.preventDefault();
          doDash();
        }
        return;
      }
      // 触控 / 触控笔：左半屏移动摇杆，右半屏瞄准并自动开火
      e.preventDefault();
      touchUsed = true;
      const isLeft = pos.x < view.w * 0.5;
      const stick = isLeft ? sticks.move : sticks.aim;
      if (stick.active) return;
      stick.active = true;
      stick.id = e.pointerId;
      stick.ox = pos.x;
      stick.oy = pos.y;
      stick.x = pos.x;
      stick.y = pos.y;
      stick.vx = 0;
      stick.vy = 0;
      stick.moved = false;
      stick.everUsed = true;
      stick.lastUsed = performance.now();
      if (stick === sticks.aim) {
        // 点右半屏立刻开火，默认朝球场中心
        stick.angle = Math.atan2(500 - disp[mySlot].y, 800 - disp[mySlot].x);
        stick.moved = true;
      }
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    function onWindowPointerMove(e) {
      if (e.pointerType === 'mouse' || !e.pointerType) {
        const r = canvas.getBoundingClientRect();
        mouse.x = e.clientX - r.left;
        mouse.y = e.clientY - r.top;
        mouse.inside = mouse.x >= -2 && mouse.y >= -2 && mouse.x <= r.width + 2 && mouse.y <= r.height + 2;
        if (mouse.inside) mouse.seen = true;
        return;
      }
      for (const s of [sticks.move, sticks.aim]) {
        if (!s.active || s.id !== e.pointerId) continue;
        const pos = localPos(e);
        let dx = pos.x - s.ox;
        let dy = pos.y - s.oy;
        const len = Math.hypot(dx, dy);
        if (len > stickR) {
          dx = (dx / len) * stickR;
          dy = (dy / len) * stickR;
        }
        s.x = s.ox + dx;
        s.y = s.oy + dy;
        const mag = Math.hypot(dx, dy) / stickR;
        if (s === sticks.move) {
          if (mag > 0.16) {
            s.vx = dx / (mag * stickR);
            s.vy = dy / (mag * stickR);
            s.moved = true;
          } else {
            s.vx = 0;
            s.vy = 0;
          }
        } else if (mag > 0.2) {
          s.angle = Math.atan2(dy, dx);
          s.moved = true;
        }
        if (e.cancelable) e.preventDefault();
      }
    }
    function onWindowPointerEnd(e) {
      if (e.pointerType === 'mouse' || !e.pointerType) {
        if (e.button === 0 || e.type === 'pointercancel') mouse.down = false;
        return;
      }
      for (const s of [sticks.move, sticks.aim]) {
        if (s.active && s.id === e.pointerId) {
          s.active = false;
          s.id = null;
          s.vx = 0;
          s.vy = 0;
          s.moved = false;
          s.lastUsed = performance.now();
        }
      }
    }
    function onContextMenu(e) {
      e.preventDefault();
    }

    // 动作按钮（触控 + 鼠标可点；键盘走 Shift / E）
    function bindButton(btn, fn) {
      const down = (e) => {
        e.preventDefault();
        e.stopPropagation();
        unlockAudio();
        fn();
      };
      const up = () => btn.classList.remove('is-pressed');
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('pointerleave', up);
      btn.addEventListener('click', (e) => {
        if (e.detail === 0) fn();
      });
      btn.addEventListener('contextmenu', onContextMenu);
    }
    bindButton(btnDash, doDash);
    bindButton(btnBurst, doBurst);

    canvas.addEventListener('pointerdown', onCanvasPointerDown);
    window.addEventListener('pointermove', onWindowPointerMove, { passive: false });
    window.addEventListener('pointerup', onWindowPointerEnd);
    window.addEventListener('pointercancel', onWindowPointerEnd);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    root.addEventListener('contextmenu', onContextMenu);

    let resizeObs = null;
    const onResize = () => {
      layout();
      stickR = clamp(Math.min(view.w, view.h) * 0.17, 40, 76);
    };
    if (typeof ResizeObserver === 'function') {
      resizeObs = new ResizeObserver(onResize);
      resizeObs.observe(root);
    }
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);

    layout();
    stickR = clamp(Math.min(view.w, view.h) * 0.17, 40, 76);

    /* --------------------------- 每帧输入同步 --------------------------- */
    function updateInput(now) {
      const active = activeNow();
      // ---- 移动 ----
      let mx = 0;
      let my = 0;
      if (active) {
        if (sticks.move.active) {
          mx = sticks.move.vx;
          my = sticks.move.vy;
        } else {
          const kx = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
          const ky = (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
          if (kx || ky) {
            const l = Math.hypot(kx, ky);
            mx = kx / l;
            my = ky / l;
          }
        }
      }
      const moveChanged =
        Math.abs(mx - netState.moveX) > 0.02 || Math.abs(my - netState.moveY) > 0.02;
      if (active) {
        if (moveChanged) {
          netState.moveX = mx;
          netState.moveY = my;
          netState.moveAt = now;
          sendInput({ type: 'move', x: +mx.toFixed(3), y: +my.toFixed(3) });
        } else if ((mx !== 0 || my !== 0) && now - netState.moveAt > 240) {
          netState.moveAt = now;
          sendInput({ type: 'move', x: +mx.toFixed(3), y: +my.toFixed(3) });
        }
      } else if (netState.moveX !== 0 || netState.moveY !== 0) {
        netState.moveX = 0;
        netState.moveY = 0;
        sendInput({ type: 'move', x: 0, y: 0 });
      }

      // ---- 瞄准 ----
      if (active) {
        let aim = null;
        if (sticks.aim.active) {
          aim = sticks.aim.angle;
        } else if (mouse.seen && mouse.inside) {
          const wx = (mouse.x - view.ax) / view.scale;
          const wy = (mouse.y - view.ay) / view.scale;
          aim = Math.atan2(wy - disp[mySlot].y, wx - disp[mySlot].x);
        } else if (!mouse.seen && !touchUsed) {
          // 纯键盘兜底：朝移动方向/球场中心
          aim = mx || my ? Math.atan2(my, mx) : Math.atan2(500 - disp[mySlot].y, 800 - disp[mySlot].x);
        }
        if (aim !== null && Number.isFinite(aim)) {
          const diff =
            netState.aimSent === null
              ? Infinity
              : Math.abs(angleDelta(aim, netState.aimSent));
          if (diff > 0.012 && now - netState.aimAt > 28) {
            netState.aimSent = aim;
            netState.aimAt = now;
            sendInput({ type: 'aim', a: +aim.toFixed(3) });
          }
        }
      } else {
        netState.aimSent = null;
      }

      // ---- 开火（按住）----
      const wantShoot = active && (keys.has('Space') || mouse.down || sticks.aim.active);
      if (wantShoot !== netState.shootSent || (wantShoot && now - netState.shootAt > 1400)) {
        netState.shootSent = wantShoot;
        netState.shootAt = now;
        sendInput({ type: 'shoot', on: wantShoot });
      }
    }

    let lastBtnUi = 0;
    function updateButtons(now) {
      if (now - lastBtnUi < 70) return;
      lastBtnUi = now;
      const p = disp[mySlot];
      const active = activeNow();
      const rows = [
        [btnDash, p.dashCd, DASH_CD_MS, 'Shift'],
        [btnBurst, p.burstCd, BURST_CD_MS, 'E'],
      ];
      for (const [btn, cd, maxCd, keyName] of rows) {
        const cooling = active && cd > 0;
        const ratio = cooling ? clamp(cd / maxCd, 0, 1) : 0;
        btn.style.setProperty('--cd', `${(ratio * 100).toFixed(1)}%`);
        btn.classList.toggle('is-ready', active && !cooling);
        btn.classList.toggle('is-cooling', cooling);
        btn.setAttribute('aria-disabled', active && cooling ? 'true' : 'false');
        const keyEl = btn.querySelector('.ink-btn__key');
        if (keyEl) {
          const txt = cooling ? `${(cd / 1000).toFixed(1)}s` : keyName;
          if (keyEl.textContent !== txt) keyEl.textContent = txt;
        }
      }
      // Season 2：特殊武器按钮状态（未用 / 使用中 / 已用）
      const ws = p.ws;
      for (const btn of wpnBtns) {
        const w = Number(btn.dataset.w) || 0;
        const activeW = active && ws === 1 && p.w === w;
        btn.classList.toggle('is-active', activeW);
        btn.classList.toggle('is-ready', active && ws === 0);
        btn.classList.toggle('is-used', active && ws !== 0 && !activeW);
        btn.setAttribute('aria-disabled', ws !== 0 ? 'true' : 'false');
        const meta = btn.querySelector('.ink-wpn__meta');
        if (meta) {
          let txt;
          if (activeW) {
            txt = p.w === 3 ? `${Math.max(0, p.wa / 1000).toFixed(1)}s` : `${Math.max(0, Math.round(p.wa))} 发`;
          } else if (ws === 2) {
            txt = '已用';
          } else if (ws === 1) {
            txt = '锁定';
          } else {
            txt = btn.dataset.meta || meta.textContent;
          }
          if (meta.textContent !== txt) meta.textContent = txt;
        }
      }
    }

    /* --------------------------- 更新 --------------------------- */
    function update(dt, now) {
      const dtMs = dt * 1000;
      for (let slot = 0; slot < 2; slot += 1) {
        const p = disp[slot];
        const k = 1 - Math.exp(-dt * (state.started ? 24 : 10));
        const ox = p.x;
        const oy = p.y;
        p.x += (p.tx - p.x) * k;
        p.y += (p.ty - p.y) * k;
        const da = angleDelta(p.ta, p.a);
        p.a += da * Math.min(1, dt * 22);
        if (p.a > Math.PI) p.a -= TAU;
        else if (p.a < -Math.PI) p.a += TAU;
        p.dashCd = Math.max(0, p.dashCd - dtMs);
        p.burstCd = Math.max(0, p.burstCd - dtMs);
        p.muzzle = Math.max(0, p.muzzle - dt * 7);
        p.flash = Math.max(0, p.flash - dt * 2.6);
        const sp = Math.hypot(p.x - ox, p.y - oy) / Math.max(0.001, dt);
        // 移动时甩出的小墨滴
        if (state.started && !over && sp > 60 && Math.random() < dt * 13) {
          pushP({
            kind: 'drop',
            x: p.x + rand(-14, 14),
            y: p.y + 14 + rand(-6, 10),
            vx: rand(-50, 50),
            vy: rand(-28, 68),
            drag: 2,
            life: 0.34,
            max: 0.34,
            size: rand(2.6, 5.2),
            color: INK[slot].base,
          });
        }
        // 冲刺残影
        if (p.dash && state.started && !over && now - p.lastGhost > 42) {
          p.lastGhost = now;
          ghosts.push({ x: p.x, y: p.y, slot, life: 0.28, max: 0.28 });
        }
      }

      // HUD 拉锯动画
      const targetP1 = state.cov[0];
      const targetP2 = state.cov[1];
      const kHud = 1 - Math.exp(-dt * 9);
      hud.p1 += (targetP1 - hud.p1) * kHud;
      hud.p2 += (targetP2 - hud.p2) * kHud;
      if (over && Math.abs(hud.p1 - targetP1) < 0.06 && Math.abs(hud.p2 - targetP2) < 0.06) {
        hud.p1 = targetP1;
        hud.p2 = targetP2;
      }

      // 计时（本地按上次快照 left 外推）；终局定格在最后一帧的剩余时间（提前胜时即锁定瞬间的余时）
      let targetLeft;
      if (over || state.phase === 'end') targetLeft = Math.max(0, state.leftBase);
      else if (!state.started) targetLeft = DURATION_MS;
      else targetLeft = Math.max(0, state.leftBase - (now - state.stateAt));
      if (Math.abs(targetLeft - hud.left) > 1200) hud.left = targetLeft;
      else hud.left += (targetLeft - hud.left) * Math.min(1, dt * 16);
      if (hud.left < 0.4) hud.left = 0;

      // 屏幕震动与闪白
      shake.mag *= Math.exp(-6.2 * dt);
      if (shake.mag < 0.12) shake.mag = 0;
      shake.x = (Math.random() * 2 - 1) * shake.mag;
      shake.y = (Math.random() * 2 - 1) * shake.mag;
      flash.a *= Math.exp(-5.2 * dt);
      if (flash.a < 0.012) flash.a = 0;

      updateEffects(dt, now);
      updateInput(now);
      updateButtons(now);
    }

    /* --------------------------- 绘制：粒子 --------------------------- */
    function drawMotes(g2, now) {
      g2.save();
      g2.globalCompositeOperation = 'lighter';
      for (const m of motes) {
        g2.globalAlpha = m.a * (0.55 + 0.45 * Math.sin(now * 0.001 + m.ph));
        g2.fillStyle = m.color;
        g2.beginPath();
        g2.arc(m.x, m.y, m.r, 0, TAU);
        g2.fill();
      }
      g2.restore();
    }
    function drawParticles(g2, layer) {
      for (const p of particles) {
        const isRing = p.kind === 'ring';
        if ((layer === 'ground') !== isRing) continue;
        const lr = clamp(p.life / p.max, 0, 1);
        if (p.kind === 'ring') {
          const pr = 1 - lr;
          const rad = p.r0 + (p.r1 - p.r0) * (1 - Math.pow(1 - pr, 2));
          g2.save();
          g2.globalAlpha = Math.pow(lr, 1.25) * (p.alpha ?? 0.7);
          g2.strokeStyle = p.color;
          g2.lineWidth = p.w ?? 6;
          g2.beginPath();
          g2.arc(p.x, p.y, Math.max(0.5, rad), 0, TAU);
          g2.stroke();
          g2.restore();
        } else if (p.kind === 'drop') {
          g2.globalAlpha = clamp(lr / 0.35, 0, 1);
          g2.fillStyle = p.color;
          g2.beginPath();
          g2.arc(p.x, p.y, Math.max(0.6, p.size * (0.45 + 0.55 * lr)), 0, TAU);
          g2.fill();
        } else if (p.kind === 'streak') {
          g2.globalAlpha = clamp(lr / 0.4, 0, 1) * 0.85;
          g2.strokeStyle = p.color;
          g2.lineWidth = p.w ?? 3;
          g2.lineCap = 'round';
          g2.beginPath();
          g2.moveTo(p.x, p.y);
          g2.lineTo(p.x - (p.vx || 0) * 0.04, p.y - (p.vy || 0) * 0.04);
          g2.stroke();
        } else if (p.kind === 'star') {
          const s = p.size * (0.35 + 0.65 * lr);
          g2.save();
          g2.globalAlpha = Math.pow(lr, 1.1);
          g2.translate(p.x, p.y);
          g2.rotate(p.rot || 0);
          g2.fillStyle = p.color;
          g2.beginPath();
          for (let k = 0; k < 8; k += 1) {
            const ang = (k * Math.PI) / 4;
            const r = k % 2 ? s * 0.28 : s;
            const px = Math.cos(ang) * r;
            const py = Math.sin(ang) * r;
            if (k === 0) g2.moveTo(px, py);
            else g2.lineTo(px, py);
          }
          g2.closePath();
          g2.fill();
          g2.restore();
        } else if (p.kind === 'confetti') {
          g2.save();
          g2.globalAlpha = clamp(lr / 0.25, 0, 1);
          g2.translate(p.x, p.y);
          g2.rotate(p.rot || 0);
          g2.fillStyle = p.color;
          g2.fillRect(-p.size / 2, -p.size * 0.32, p.size, p.size * 0.64);
          g2.restore();
        }
      }
      g2.globalAlpha = 1;
    }

    function drawGhosts(g2) {
      for (const gh of ghosts) {
        const col = PLAYERS[gh.slot];
        g2.save();
        g2.globalAlpha = clamp(gh.life / gh.max, 0, 1) * 0.4;
        g2.fillStyle = col.base;
        g2.beginPath();
        g2.arc(gh.x, gh.y, 29, 0, TAU);
        g2.fill();
        g2.restore();
      }
    }

    function drawBullets(g2, now) {
      const speed = state.bulletSpeed || BULLET_SPEED_DEFAULT;
      for (const b of bullets.values()) {
        const age = clamp((now - b.at) / 1000, 0, 0.085);
        const x = clamp(b.x + Math.cos(b.a) * speed * age, 8, ARENA_W - 8);
        const y = clamp(b.y + Math.sin(b.a) * speed * age, 8, ARENA_H - 8);
        const col = INK[b.o];
        g2.save();
        g2.translate(x, y);
        g2.rotate(b.a);
        // 拖尾
        const tg = g2.createLinearGradient(-68, 0, 4, 0);
        tg.addColorStop(0, hexToRgba(col.base, 0));
        tg.addColorStop(0.55, hexToRgba(col.base, 0.4));
        tg.addColorStop(1, hexToRgba(col.light, 0.85));
        g2.fillStyle = tg;
        g2.beginPath();
        g2.moveTo(-68, 0);
        g2.quadraticCurveTo(-30, -13, 2, -11);
        g2.lineTo(2, 11);
        g2.quadraticCurveTo(-30, 13, -68, 0);
        g2.fill();
        // 光晕
        g2.globalCompositeOperation = 'lighter';
        const gl = g2.createRadialGradient(0, 0, 2, 0, 0, 38);
        gl.addColorStop(0, hexToRgba(col.hot, 0.5));
        gl.addColorStop(1, hexToRgba(col.hot, 0));
        g2.fillStyle = gl;
        g2.beginPath();
        g2.arc(0, 0, 38, 0, TAU);
        g2.fill();
        g2.globalCompositeOperation = 'source-over';
        // 墨滴本体
        const bg = g2.createRadialGradient(-6, -4, 2, 0, 0, 22);
        bg.addColorStop(0, col.light);
        bg.addColorStop(0.42, col.hot);
        bg.addColorStop(0.8, col.base);
        bg.addColorStop(1, col.deep);
        g2.fillStyle = bg;
        g2.beginPath();
        g2.ellipse(0, 0, 22, 14.5, 0, 0, TAU);
        g2.fill();
        g2.lineWidth = 3;
        g2.strokeStyle = 'rgba(8,7,20,0.72)';
        g2.stroke();
        g2.fillStyle = 'rgba(255,255,255,0.72)';
        g2.beginPath();
        g2.ellipse(-6, -5, 6.5, 3.2, -0.2, 0, TAU);
        g2.fill();
        g2.restore();
      }
    }

    /* --------------------------- 绘制：Season 2 世界机关 --------------------------- */
    function drawVents(g2, now) {
      const map = MAPS[currentMap] || MAPS[0];
      const vents = map && map.vents ? map.vents : [];
      if (!vents.length) return;
      const owners = Array.isArray(state.vents) ? state.vents : [];
      for (let i = 0; i < vents.length; i += 1) {
        const v = vents[i];
        const owner = owners[i] === 0 || owners[i] === 1 ? owners[i] : -1;
        const col = owner >= 0 ? PLAYERS[owner] : null;
        const pulse = 0.5 + 0.5 * Math.sin(now * 0.006 + i * 1.9);
        g2.save();
        g2.translate(v.x, v.y);
        g2.globalCompositeOperation = 'lighter';
        const gr = g2.createRadialGradient(0, 0, 8, 0, 0, 138);
        gr.addColorStop(0, col ? hexToRgba(col.base, 0.34 + 0.16 * pulse) : `rgba(215,255,79,${0.16 + 0.1 * pulse})`);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        g2.fillStyle = gr;
        g2.beginPath();
        g2.arc(0, 0, 138, 0, TAU);
        g2.fill();
        g2.globalCompositeOperation = 'source-over';
        g2.lineWidth = 7;
        g2.strokeStyle = col ? hexToRgba(col.base, 0.9) : 'rgba(215,255,79,0.45)';
        g2.beginPath();
        g2.arc(0, 0, 96, 0, TAU);
        g2.stroke();
        g2.lineWidth = 2.5;
        g2.strokeStyle = col ? hexToRgba(col.light, 0.85) : 'rgba(215,255,79,0.75)';
        g2.setLineDash([10, 9]);
        g2.lineDashOffset = -now * 0.02;
        g2.beginPath();
        g2.arc(0, 0, 76 + pulse * 4, 0, TAU);
        g2.stroke();
        g2.setLineDash([]);
        g2.textAlign = 'center';
        g2.textBaseline = 'middle';
        g2.font = `900 22px ${FONT_CN}`;
        g2.lineWidth = 6;
        g2.strokeStyle = 'rgba(6,5,16,0.9)';
        g2.strokeText('墨泉', 0, 1);
        g2.fillStyle = col ? col.light : CREAM;
        g2.fillText('墨泉', 0, 1);
        g2.restore();
      }
    }

    function drawCore(g2, now) {
      const c = state.core;
      if (!c) return;
      const x = num(c.x, 800);
      const y = num(c.y, 500);
      const r = clamp(num(c.r, 96), 40, 160);
      const owner = c.ow === 0 || c.ow === 1 ? c.ow : -1;
      const col = owner >= 0 ? PLAYERS[owner] : null;
      const claim = clamp(num(c.cl, 0), -100, 100);
      const pct = Math.abs(claim) / 100;
      const pulse = 0.5 + 0.5 * Math.sin(now * 0.0045);
      g2.save();
      g2.translate(x, y);
      // 外圈光晕
      g2.globalCompositeOperation = 'lighter';
      const gr = g2.createRadialGradient(0, 0, r * 0.4, 0, 0, r * 1.85);
      gr.addColorStop(0, col ? hexToRgba(col.base, 0.34 + 0.14 * pulse) : 'rgba(215,255,79,0.16)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g2.fillStyle = gr;
      g2.beginPath();
      g2.arc(0, 0, r * 1.85, 0, TAU);
      g2.fill();
      g2.globalCompositeOperation = 'source-over';
      // 核心底盘
      const bg = g2.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.1, 0, 0, r);
      bg.addColorStop(0, col ? hexToRgba(col.light, 0.95) : '#fff4e6');
      bg.addColorStop(0.42, col ? hexToRgba(col.base, 0.92) : 'rgba(215,255,79,0.85)');
      bg.addColorStop(1, 'rgba(10,9,26,0.9)');
      g2.fillStyle = bg;
      g2.beginPath();
      g2.arc(0, 0, r, 0, TAU);
      g2.fill();
      g2.lineWidth = 4;
      g2.strokeStyle = col ? col.light : 'rgba(215,255,79,0.9)';
      g2.stroke();
      // 归属进度环
      g2.lineWidth = 11;
      g2.strokeStyle = 'rgba(8,7,20,0.6)';
      g2.beginPath();
      g2.arc(0, 0, r + 20, 0, TAU);
      g2.stroke();
      if (pct > 0.005) {
        const cc = claim > 0 ? PLAYERS[0] : PLAYERS[1];
        g2.strokeStyle = cc.base;
        g2.lineCap = 'round';
        g2.beginPath();
        g2.arc(0, 0, r + 20, -Math.PI / 2, -Math.PI / 2 + TAU * pct);
        g2.stroke();
        g2.lineCap = 'butt';
      }
      if (c.ct) {
        g2.save();
        g2.strokeStyle = `rgba(255,255,255,${0.45 + 0.35 * pulse})`;
        g2.lineWidth = 4;
        g2.setLineDash([8, 8]);
        g2.lineDashOffset = -now * 0.035;
        g2.beginPath();
        g2.arc(0, 0, r + 36, 0, TAU);
        g2.stroke();
        g2.restore();
      }
      // 文案
      g2.textAlign = 'center';
      g2.textBaseline = 'middle';
      g2.font = `900 30px ${FONT_CN}`;
      g2.lineJoin = 'round';
      g2.lineWidth = 10;
      g2.strokeStyle = 'rgba(6,5,16,0.72)';
      g2.strokeText('墨核', 0, -10);
      g2.fillStyle = '#fff4e6';
      g2.fillText('墨核', 0, -10);
      g2.font = `800 22px ${FONT_MONO}`;
      const sub = c.ct ? '争夺' : owner >= 0 ? `P${owner + 1}` : `${Math.round(pct * 100)}%`;
      g2.lineWidth = 7;
      g2.strokeText(sub, 0, 24);
      g2.fillStyle = col ? col.hot : 'rgba(215,255,79,0.95)';
      g2.fillText(sub, 0, 24);
      g2.restore();
    }

    function drawPlayer(g2, slot, now) {
      const p = disp[slot];
      const col = PLAYERS[slot];
      const x = p.x;
      const y = p.y;
      const ca = Math.cos(p.a);
      const sa = Math.sin(p.a);
      g2.save();
      g2.translate(x, y);

      // 影子
      g2.fillStyle = 'rgba(0,0,0,0.38)';
      g2.beginPath();
      g2.ellipse(0, 15, 33, 15, 0, 0, TAU);
      g2.fill();

      // 减速虚线环
      if (p.slow) {
        g2.save();
        g2.strokeStyle = 'rgba(255,255,255,0.5)';
        g2.lineWidth = 2.6;
        g2.setLineDash([6, 8]);
        g2.lineDashOffset = -now * 0.02;
        g2.beginPath();
        g2.arc(0, 0, 40 + Math.sin(now * 0.012) * 2, 0, TAU);
        g2.stroke();
        g2.restore();
      }

      // 墨枪（朝瞄准方向）
      g2.save();
      g2.rotate(p.a);
      const gunGrad = g2.createLinearGradient(16, -8, 56, 8);
      gunGrad.addColorStop(0, col.deep);
      gunGrad.addColorStop(0.55, col.base);
      gunGrad.addColorStop(1, col.hot);
      g2.fillStyle = gunGrad;
      rr(g2, 15, -9, 39, 18, 7);
      g2.fill();
      g2.lineWidth = 3;
      g2.strokeStyle = 'rgba(8,7,20,0.9)';
      g2.stroke();
      g2.fillStyle = col.light;
      g2.beginPath();
      g2.ellipse(54, 0, 6, 9.5, 0, 0, TAU);
      g2.fill();
      g2.lineWidth = 2.5;
      g2.stroke();
      g2.fillStyle = 'rgba(8,7,20,0.78)';
      g2.beginPath();
      g2.ellipse(55, 0, 3, 5, 0, 0, TAU);
      g2.fill();
      if (p.muzzle > 0.01) {
        g2.save();
        g2.globalCompositeOperation = 'lighter';
        const mf = p.muzzle;
        const mg = g2.createRadialGradient(62, 0, 0, 62, 0, 40);
        mg.addColorStop(0, `rgba(255,255,255,${0.9 * mf})`);
        mg.addColorStop(0.35, hexToRgba(col.light, 0.8 * mf));
        mg.addColorStop(1, hexToRgba(col.base, 0));
        g2.fillStyle = mg;
        g2.beginPath();
        g2.arc(62, 0, 40, 0, TAU);
        g2.fill();
        g2.restore();
      }
      g2.restore();

      // 墨团身体
      const breathe = 1 + Math.sin(now * 0.007 + slot * 1.7) * 0.022;
      g2.save();
      g2.scale(breathe, 2 - breathe);
      // 滴落小墨团
      g2.lineWidth = 2.6;
      g2.strokeStyle = 'rgba(8,7,20,0.9)';
      g2.fillStyle = col.base;
      g2.beginPath();
      g2.arc(23, 15, 9, 0, TAU);
      g2.fill();
      g2.stroke();
      g2.beginPath();
      g2.arc(-24, 12, 7.5, 0, TAU);
      g2.fill();
      g2.stroke();
      // 主体
      const bg = g2.createRadialGradient(-10, -12, 4, 0, 2, 37);
      bg.addColorStop(0, col.light);
      bg.addColorStop(0.36, col.base);
      bg.addColorStop(0.82, col.deep);
      bg.addColorStop(1, col.deep);
      g2.fillStyle = bg;
      g2.beginPath();
      g2.arc(0, 0, 29, 0, TAU);
      g2.fill();
      g2.lineWidth = 3.2;
      g2.strokeStyle = 'rgba(8,7,20,0.92)';
      g2.stroke();
      // 轮廓光
      g2.strokeStyle = hexToRgba(col.light, 0.85);
      g2.lineWidth = 2.4;
      g2.beginPath();
      g2.arc(0, 0, 25.5, -2.5, -1.15);
      g2.stroke();
      // 湿润高光
      g2.fillStyle = 'rgba(255,255,255,0.6)';
      g2.beginPath();
      g2.ellipse(-9, -13, 9, 4.5, -0.55, 0, TAU);
      g2.fill();
      g2.fillStyle = 'rgba(255,255,255,0.35)';
      g2.beginPath();
      g2.arc(-17, -5, 2.6, 0, TAU);
      g2.fill();
      g2.restore();

      // 眼睛（看向瞄准方向）
      g2.save();
      g2.translate(ca * 3.2, sa * 2.6 - 1);
      for (const ex of [-8.5, 8.5]) {
        g2.fillStyle = '#fff7ef';
        g2.beginPath();
        g2.ellipse(ex, -3, 6.2, 7.4, 0, 0, TAU);
        g2.fill();
        g2.lineWidth = 2;
        g2.strokeStyle = 'rgba(8,7,20,0.85)';
        g2.stroke();
        g2.fillStyle = '#141026';
        g2.beginPath();
        g2.arc(ex + ca * 2.2, -3 + sa * 2.2, 3.1, 0, TAU);
        g2.fill();
        g2.fillStyle = 'rgba(255,255,255,0.9)';
        g2.beginPath();
        g2.arc(ex + ca * 2.2 - 1, -4.2 + sa * 2.2, 1.1, 0, TAU);
        g2.fill();
      }
      g2.restore();

      // 受击闪环
      if (p.flash > 0.01) {
        g2.save();
        g2.globalCompositeOperation = 'lighter';
        g2.globalAlpha = Math.min(1, p.flash);
        g2.strokeStyle = '#ffffff';
        g2.lineWidth = 5;
        g2.beginPath();
        g2.arc(0, 0, 34 + (1 - p.flash) * 24, 0, TAU);
        g2.stroke();
        g2.restore();
      }
      g2.restore();
    }

    function drawPlayers(g2, now) {
      // 对手先画、自己后画（自己永远在最上层）
      drawPlayer(g2, oppSlot, now);
      drawPlayer(g2, mySlot, now);
    }

    /* --------------------------- 绘制：结束染色 --------------------------- */
    function drawEndTint(g2, now) {
      if (!over) return;
      const age = (now - over.at) / 1000;
      const e = 1 - Math.pow(1 - clamp(age / 0.55, 0, 1), 3);
      const w = over.winner;
      const x0 = view.ax + shake.x;
      const y0 = view.ay + shake.y;
      const wA = view.aw;
      const hA = view.ah;
      g2.save();
      rr(g2, x0, y0, wA, hA, Math.max(4, 12 * Math.min(1, view.scale * 1.6)));
      g2.clip();
      if (w === null) {
        const g1 = g2.createLinearGradient(x0, 0, x0 + wA, 0);
        g1.addColorStop(0, hexToRgba(PLAYERS[0].base, 0.32 * e));
        g1.addColorStop(0.5, 'rgba(176,124,255,0.06)');
        g1.addColorStop(1, hexToRgba(PLAYERS[1].base, 0.32 * e));
        g2.fillStyle = g1;
        g2.fillRect(x0, y0, wA, hA);
      } else {
        const col = PLAYERS[w];
        const gr = g2.createLinearGradient(x0, 0, x0 + wA, 0);
        if (w === 0) {
          gr.addColorStop(0, hexToRgba(col.base, 0.42 * e));
          gr.addColorStop(0.55, hexToRgba(col.base, 0.22 * e));
          gr.addColorStop(1, hexToRgba(col.base, 0.04 * e));
        } else {
          gr.addColorStop(0, hexToRgba(col.base, 0.04 * e));
          gr.addColorStop(0.45, hexToRgba(col.base, 0.22 * e));
          gr.addColorStop(1, hexToRgba(col.base, 0.42 * e));
        }
        g2.fillStyle = gr;
        g2.fillRect(x0, y0, wA, hA);
        // 扫过的高光带
        const fx = w === 0 ? x0 + wA * e : x0 + wA * (1 - e);
        const sw = g2.createLinearGradient(fx - 80, 0, fx + 80, 0);
        sw.addColorStop(0, hexToRgba(col.light, 0));
        sw.addColorStop(0.5, hexToRgba(col.light, 0.55 * (1 - clamp(age / 1.4, 0, 0.7))));
        sw.addColorStop(1, hexToRgba(col.light, 0));
        g2.fillStyle = sw;
        g2.fillRect(fx - 80, y0, 160, hA);
      }
      // 大字水印
      g2.save();
      g2.translate(x0 + wA / 2, y0 + hA * 0.58);
      g2.rotate(-0.07);
      g2.textAlign = 'center';
      g2.textBaseline = 'middle';
      const fs = Math.max(30, wA * 0.11);
      g2.font = `900 ${fs}px ${FONT_EN}`;
      const wm = w === null ? 'DRAW' : `P${w + 1} WINS`;
      g2.fillStyle = w === null ? 'rgba(215,255,79,0.20)' : hexToRgba(PLAYERS[w].light, 0.2 + 0.07 * Math.sin(age * 4));
      g2.fillText(wm, 0, 0);
      g2.restore();
      g2.restore();
    }

    /* --------------------------- 绘制：场外底纹（竖屏留白用） --------------------------- */
    function drawBackdropBrand(g2) {
      const spare = view.h - view.ah;
      if (spare < 240) return;
      const cx = view.w / 2;
      const topC = Math.max(118, Math.min(view.ay * 0.58, view.ay - 74));
      const fs = Math.min(view.w * 0.19, 110);
      g2.save();
      g2.translate(cx, topC);
      g2.rotate(-0.06);
      g2.textAlign = 'center';
      g2.textBaseline = 'middle';
      g2.font = `900 ${fs}px ${FONT_EN}`;
      g2.fillStyle = 'rgba(215,255,79,0.075)';
      g2.fillText('INK RUSH', 0, 0);
      g2.lineWidth = 2;
      g2.strokeStyle = 'rgba(215,255,79,0.14)';
      g2.strokeText('INK RUSH', 0, 0);
      g2.font = `800 ${fs * 0.32}px ${FONT_CN}`;
      g2.fillStyle = 'rgba(255,244,230,0.08)';
      g2.fillText('墨 潮 对 决', 0, fs * 0.74);
      g2.restore();
    }

    /* --------------------------- 绘制：HUD --------------------------- */
    function fitText(g2, text, maxW) {
      let t = text;
      if (g2.measureText(t).width <= maxW) return t;
      while (t.length > 1 && g2.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
      return `${t}…`;
    }

    function drawPill(g2, slot, side, compact) {
      const col = PLAYERS[slot];
      const pct = `${(slot === 0 ? hud.p1 : hud.p2).toFixed(1)}%`;
      const nameFont = `700 ${compact ? 12 : 13}px ${FONT_CN}`;
      const pctFont = `800 ${compact ? 12 : 14}px ${FONT_MONO}`;
      g2.font = nameFont;
      const maxNameW = compact ? (view.w >= 680 ? 96 : 52) : 108;
      const nm = fitText(g2, names[slot] || (slot ? 'P2' : 'P1'), maxNameW);
      const nameW = Math.min(maxNameW, g2.measureText(nm).width);
      g2.font = pctFont;
      const pctW = g2.measureText(pct).width;
      const pad = compact ? 8 : 11;
      const dot = compact ? 7 : 8;
      const gap = 6;
      const wPill = pad * 2 + dot + gap + nameW + gap + pctW;
      const hPill = compact ? 28 : 30;
      const x = side === 'left' ? (compact ? 8 : 14) : view.w - wPill - (compact ? 8 : 14);
      const y = compact ? 8 : 9;
      rr(g2, x, y, wPill, hPill, hPill / 2);
      g2.fillStyle = 'rgba(8,7,20,0.86)';
      g2.fill();
      g2.lineWidth = slot === mySlot ? 1.8 : 1;
      g2.strokeStyle = slot === mySlot ? col.base : 'rgba(255,255,255,0.16)';
      g2.stroke();
      // 色点
      g2.beginPath();
      g2.arc(x + pad + dot / 2, y + hPill / 2, dot / 2, 0, TAU);
      g2.fillStyle = col.base;
      g2.fill();
      if (slot === mySlot) {
        g2.beginPath();
        g2.arc(x + pad + dot / 2, y + hPill / 2, dot / 2 + 2.6, 0, TAU);
        g2.strokeStyle = hexToRgba(col.base, 0.65);
        g2.lineWidth = 1.2;
        g2.stroke();
      }
      g2.textAlign = 'left';
      g2.textBaseline = 'middle';
      g2.font = nameFont;
      g2.fillStyle = CREAM;
      g2.fillText(nm, x + pad + dot + gap, y + hPill / 2 + 0.5);
      g2.font = pctFont;
      g2.fillStyle = col.hot;
      g2.fillText(pct, x + pad + dot + gap + nameW + gap, y + hPill / 2 + 0.5);
    }

    function drawHud(g2, now) {
      const w = view.w;
      const compact = view.compact;
      const phase = state.phase;
      const ended = !!over || phase === 'end';
      const earlyLock = ended && state.finishReason === 'early';
      const finalTen = !ended && state.started && phase !== 'ot' && hud.left <= 10000.5;
      const pulse = 0.5 + 0.5 * Math.sin(now * 0.013);
      const barW = Math.min(w - (compact ? 20 : 44), 760);
      const barH = compact ? 12 : 15;
      const barX = (w - barW) / 2;
      const barY = compact ? 47 : 54;

      drawPill(g2, 0, 'left', compact);
      drawPill(g2, 1, 'right', compact);

      // 计时胶囊
      const tw = compact ? 92 : 116;
      const th = compact ? 36 : 42;
      const ty = 6;
      const tx = (w - tw) / 2;
      rr(g2, tx, ty, tw, th, 12);
      g2.fillStyle = 'rgba(8,7,20,0.88)';
      g2.fill();
      g2.lineWidth = 1.5;
      g2.strokeStyle = finalTen
        ? `rgba(255,90,90,${0.5 + 0.45 * pulse})`
        : phase === 'ot' && !ended
          ? 'rgba(215,255,79,0.7)'
          : 'rgba(255,255,255,0.18)';
      g2.stroke();
      g2.textAlign = 'center';
      g2.textBaseline = 'middle';
      g2.font = `800 ${compact ? 8 : 9}px ${FONT_CN}`;
      g2.fillStyle = finalTen ? '#ff7b7b' : earlyLock ? ACCENT : phase === 'ot' && !ended ? ACCENT : 'rgba(255,244,230,0.55)';
      const label = ended
        ? earlyLock
          ? '65% LOCK'
          : 'TIME UP'
        : phase === 'ot'
          ? 'OVERTIME · 加时'
          : finalTen
            ? 'FINAL 10s'
            : 'TIME';
      g2.fillText(label, w / 2, ty + (compact ? 10 : 11));
      const secs = Math.max(0, Math.ceil(hud.left / 1000));
      const timeStr = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      const scalePulse = finalTen ? 1 + 0.07 * pulse : 1;
      g2.save();
      g2.translate(w / 2, ty + (compact ? 24.5 : 28));
      g2.scale(scalePulse, scalePulse);
      g2.font = `900 ${compact ? 19 : 22}px ${FONT_MONO}`;
      g2.fillStyle = finalTen ? '#ff6b6b' : CREAM;
      if (finalTen) {
        g2.shadowColor = 'rgba(255,80,80,0.85)';
        g2.shadowBlur = 12;
      }
      g2.fillText(timeStr, 0, 1);
      g2.restore();

      // 墨量拔河条
      rr(g2, barX, barY, barW, barH, barH / 2);
      g2.fillStyle = 'rgba(8,7,20,0.9)';
      g2.fill();
      g2.save();
      rr(g2, barX, barY, barW, barH, barH / 2);
      g2.clip();
      const p1w = barW * clamp(hud.p1 / 100, 0, 1);
      const p2w = barW * clamp(hud.p2 / 100, 0, 1);
      if (p1w > 0.5) {
        const lg = g2.createLinearGradient(barX, 0, barX + barW, 0);
        lg.addColorStop(0, '#c21f63');
        lg.addColorStop(0.5, '#ff5c8a');
        lg.addColorStop(1, '#ffb3cd');
        g2.fillStyle = lg;
        g2.fillRect(barX, barY, p1w, barH);
        g2.fillStyle = 'rgba(255,255,255,0.26)';
        g2.fillRect(barX, barY + 2, p1w, Math.max(2, barH * 0.2));
        g2.shadowColor = '#ff9cc0';
        g2.shadowBlur = 10;
        g2.fillStyle = '#ffe1ec';
        g2.fillRect(barX + p1w - 2, barY - 1, 3, barH + 2);
        g2.shadowBlur = 0;
      }
      if (p2w > 0.5) {
        const x2 = barX + barW - p2w;
        const lg = g2.createLinearGradient(barX + barW, 0, barX, 0);
        lg.addColorStop(0, '#0fa6cc');
        lg.addColorStop(0.5, '#3ee6ff');
        lg.addColorStop(1, '#c5fbff');
        g2.fillStyle = lg;
        g2.fillRect(x2, barY, p2w, barH);
        g2.fillStyle = 'rgba(255,255,255,0.28)';
        g2.fillRect(x2, barY + 2, p2w, Math.max(2, barH * 0.2));
        g2.shadowColor = '#8df2ff';
        g2.shadowBlur = 10;
        g2.fillStyle = '#dcfdff';
        g2.fillRect(x2 - 1, barY - 1, 3, barH + 2);
        g2.shadowBlur = 0;
      }
      // 65% 提前胜刻度（左：P1 到 0.65；右：P2 到 0.35）
      for (const mx of [0.35, 0.65]) {
        const x = barX + barW * mx;
        g2.strokeStyle = 'rgba(255,244,230,0.55)';
        g2.lineWidth = 1.5;
        g2.setLineDash([3, 3]);
        g2.beginPath();
        g2.moveTo(x, barY - 1);
        g2.lineTo(x, barY + barH + 1);
        g2.stroke();
        g2.setLineDash([]);
      }
      // 光带扫过
      const shx = barX + ((now * 0.11) % (barW + 140)) - 70;
      const sg = g2.createLinearGradient(shx - 44, 0, shx + 44, 0);
      sg.addColorStop(0, 'rgba(255,255,255,0)');
      sg.addColorStop(0.5, 'rgba(255,255,255,0.16)');
      sg.addColorStop(1, 'rgba(255,255,255,0)');
      g2.fillStyle = sg;
      g2.fillRect(shx - 44, barY, 88, barH);
      g2.restore();
      rr(g2, barX, barY, barW, barH, barH / 2);
      g2.lineWidth = 1.2;
      g2.strokeStyle = finalTen ? `rgba(255,90,90,${0.42 + 0.45 * pulse})` : 'rgba(255,255,255,0.2)';
      g2.stroke();
      // 刻度小菱形 + 桌面端 65% 标签
      for (const mx of [0.35, 0.65]) {
        const x = barX + barW * mx;
        g2.fillStyle = 'rgba(255,244,230,0.88)';
        g2.beginPath();
        g2.moveTo(x, barY - 5.5);
        g2.lineTo(x + 3.6, barY - 1.6);
        g2.lineTo(x, barY + 2.2);
        g2.lineTo(x - 3.6, barY - 1.6);
        g2.closePath();
        g2.fill();
      }
      if (!compact) {
        g2.font = `700 9px ${FONT_MONO}`;
        g2.fillStyle = 'rgba(255,244,230,0.5)';
        g2.textAlign = 'center';
        g2.textBaseline = 'bottom';
        g2.fillText('65%', barX + barW * 0.65 - 14, barY - 5);
        g2.fillText('65%', barX + barW * 0.35 + 14, barY - 5);
      }

      // Season 2：连涂 + 墨核状态（HUD 中央，计时条下方）
      if (state.started && !ended) {
        const me = disp[mySlot];
        const core = state.core;
        const parts = [];
        if (me.ch > 0) parts.push({ t: `连涂 ×${me.ch}`, c: ACCENT });
        if (core) {
          const ow = core.ow === 0 || core.ow === 1 ? core.ow : -1;
          const lbl = core.ct ? '争夺中' : ow === 0 ? 'P1 控制' : ow === 1 ? 'P2 控制' : '中立';
          const cc = ow === 0 ? PLAYERS[0].hot : ow === 1 ? PLAYERS[1].hot : 'rgba(255,244,230,0.78)';
          parts.push({ t: `墨核 ${lbl}`, c: cc });
        }
        if (parts.length) {
          g2.save();
          g2.font = `800 ${compact ? 10 : 11}px ${FONT_CN}`;
          g2.textBaseline = 'middle';
          const gap = compact ? 10 : 14;
          const widths = parts.map((p) => g2.measureText(p.t).width);
          const total = widths.reduce((a, b) => a + b, 0) + gap * (parts.length - 1);
          const stripW = Math.min(w - 16, total + 24);
          const stripH = compact ? 18 : 20;
          const stripY = barY + barH + (compact ? 5 : 6);
          rr(g2, (w - stripW) / 2, stripY, stripW, stripH, stripH / 2);
          g2.fillStyle = 'rgba(8,7,20,0.84)';
          g2.fill();
          g2.lineWidth = 1;
          g2.strokeStyle = 'rgba(255,255,255,0.14)';
          g2.stroke();
          let px = (w - Math.min(total, stripW - 24)) / 2;
          g2.textAlign = 'left';
          for (let i = 0; i < parts.length; i += 1) {
            g2.fillStyle = parts[i].c;
            g2.fillText(parts[i].t, px, stripY + stripH / 2 + 0.5);
            px += widths[i] + gap;
          }
          g2.restore();
        }
      }
    }

    /* --------------------------- 绘制：名牌 / 待机 / 横幅 --------------------------- */
    function drawNameTags(g2, now, sx, sy) {
      for (const slot of [oppSlot, mySlot]) {
        const p = disp[slot];
        const col = PLAYERS[slot];
        const isMe = slot === mySlot;
        const px = view.ax + sx + p.x * view.scale;
        const py = view.ay + sy + p.y * view.scale;
        const fontSize = view.compact ? 10 : 11;
        g2.font = `800 ${fontSize}px ${FONT_CN}`;
        let nm = names[slot] || (slot ? 'P2' : 'P1');
        const maxNameW = view.compact ? 50 : 76;
        while (nm.length > 1 && g2.measureText(nm).width > maxNameW) nm = nm.slice(0, -1);
        const nameW = g2.measureText(nm).width;
        const youW = isMe ? 19 : 0;
        const padX = 6;
        const hPill = fontSize + 8;
        const wPill = padX * 2 + youW + (isMe ? 4 : 0) + nameW;
        let x0 = px - wPill / 2;
        let y0 = py - 31 * view.scale - hPill - 10;
        if (y0 < view.ay + 3) y0 = view.ay + 3;
        x0 = clamp(x0, 4, view.w - wPill - 4);
        rr(g2, x0, y0, wPill, hPill, hPill / 2);
        g2.fillStyle = 'rgba(8,7,20,0.8)';
        g2.fill();
        g2.lineWidth = 1;
        g2.strokeStyle = isMe ? hexToRgba(col.base, 0.95) : 'rgba(255,255,255,0.22)';
        g2.stroke();
        let tx = x0 + padX;
        if (isMe) {
          g2.fillStyle = ACCENT;
          rr(g2, tx, y0 + 2.5, youW, hPill - 5, 4);
          g2.fill();
          g2.fillStyle = '#141026';
          g2.font = `900 ${fontSize - 2.4}px ${FONT_EN}`;
          g2.textAlign = 'center';
          g2.textBaseline = 'middle';
          g2.fillText('YOU', tx + youW / 2, y0 + hPill / 2 + 0.5);
          tx += youW + 4;
        }
        g2.font = `800 ${fontSize}px ${FONT_CN}`;
        g2.textAlign = 'left';
        g2.textBaseline = 'middle';
        g2.fillStyle = isMe ? CREAM : hexToRgba(col.light, 0.95);
        g2.fillText(nm, tx, y0 + hPill / 2 + 0.5);
        // 小箭头指向玩家
        if (py - 31 * view.scale - 8 > view.ay + 2) {
          g2.fillStyle = isMe ? col.base : 'rgba(255,255,255,0.3)';
          g2.beginPath();
          g2.moveTo(px - 4, y0 + hPill);
          g2.lineTo(px + 4, y0 + hPill);
          g2.lineTo(px, y0 + hPill + 5);
          g2.closePath();
          g2.fill();
        }
      }
      void now;
    }

    function drawStandby(g2, now) {
      const x = view.ax + shake.x;
      const y = view.ay + shake.y;
      const wA = view.aw;
      const hA = view.ah;
      g2.save();
      rr(g2, x, y, wA, hA, Math.max(4, 12 * Math.min(1, view.scale * 1.6)));
      g2.clip();
      g2.fillStyle = 'rgba(7,6,18,0.4)';
      g2.fillRect(x, y, wA, hA);
      const cx = x + wA / 2;
      const cy = y + hA / 2;
      g2.textAlign = 'center';
      g2.textBaseline = 'middle';
      const titleFs = clamp(wA * 0.085, 26, 88);
      g2.font = `900 ${titleFs}px ${FONT_EN}`;
      g2.lineJoin = 'round';
      g2.strokeStyle = 'rgba(7,6,18,0.85)';
      g2.lineWidth = titleFs * 0.16;
      g2.strokeText('INK RUSH', cx, cy - titleFs * 0.42);
      g2.fillStyle = ACCENT;
      g2.shadowColor = 'rgba(215,255,79,0.65)';
      g2.shadowBlur = 26;
      g2.fillText('INK RUSH', cx, cy - titleFs * 0.42);
      g2.shadowBlur = 0;
      const cnFs = clamp(wA * 0.05, 16, 46);
      g2.font = `800 ${cnFs}px ${FONT_CN}`;
      g2.lineWidth = cnFs * 0.28;
      g2.strokeText('墨 潮 对 决', cx, cy + titleFs * 0.12);
      g2.fillStyle = CREAM;
      g2.fillText('墨 潮 对 决', cx, cy + titleFs * 0.12);
      const tipFs = clamp(wA * 0.022, 11, 19);
      g2.font = `700 ${tipFs}px ${FONT_CN}`;
      g2.fillStyle = 'rgba(255,244,230,0.72)';
      const tip = '60 秒后，这座球场只认一种颜色';
      g2.fillText(tip, cx, cy + titleFs * 0.42 + cnFs * 0.9);
      // 呼吸的小提示
      const blink = 0.55 + 0.45 * Math.sin(now * 0.006);
      g2.globalAlpha = blink;
      g2.font = `800 ${tipFs}px ${FONT_CN}`;
      g2.fillStyle = ACCENT;
      g2.fillText('准 备 开 涂 · READY', cx, cy + titleFs * 0.42 + cnFs * 0.9 + tipFs * 1.9);
      g2.restore();
    }

    function drawBanner(g2, now) {
      if (!banner) return;
      const age = (now - banner.at) / 1000;
      if (age >= banner.dur) {
        banner = null;
        return;
      }
      const tIn = clamp(age / 0.26, 0, 1);
      const tOut = clamp((banner.dur - age) / 0.3, 0, 1);
      const pop = easeOutBack(tIn);
      const alpha = Math.min(1, tIn * 2.4) * tOut;
      const cx = view.w / 2;
      const cy = view.ay + view.ah * banner.y;
      const bigSize = clamp(view.w * 0.062, 25, 60) * banner.scale;
      g2.save();
      g2.globalAlpha = alpha;
      g2.translate(cx, cy);
      g2.rotate(banner.rot);
      g2.scale(0.55 + 0.45 * pop, 0.55 + 0.45 * pop);
      g2.textAlign = 'center';
      g2.textBaseline = 'middle';
      g2.lineJoin = 'round';
      g2.font = `900 ${bigSize}px ${FONT_CN}`;
      // 厚描边压底，保证在墨迹上也清晰
      g2.strokeStyle = 'rgba(6,5,16,0.94)';
      g2.lineWidth = bigSize * 0.3;
      g2.strokeText(banner.text, 0, 0);
      g2.fillStyle = banner.color;
      g2.fillText(banner.text, 0, 0);
      if (banner.sub) {
        const ss = Math.max(11, bigSize * 0.3);
        g2.font = `800 ${ss}px ${FONT_EN}, ${FONT_CN}`;
        g2.lineWidth = ss * 0.52;
        g2.strokeStyle = 'rgba(6,5,16,0.94)';
        g2.strokeText(banner.sub, 0, bigSize * 0.78);
        g2.fillStyle = CREAM;
        g2.fillText(banner.sub, 0, bigSize * 0.78);
      }
      g2.restore();
    }

    /* --------------------------- 绘制：触控摇杆 --------------------------- */
    function hintGeometry() {
      return {
        hintR: clamp(stickR * 0.72, 30, 54),
        hintY: view.h - Math.max(146, Math.min(172, view.h * 0.185)),
        hintXL: Math.max(56, Math.min(92, view.w * 0.13)),
        hintXR: view.w - Math.max(56, Math.min(92, view.w * 0.13)),
      };
    }
    function drawStickBase(g2, x, y, r, color, icon, label, alpha) {
      g2.save();
      g2.globalAlpha = alpha;
      g2.beginPath();
      g2.arc(x, y, r, 0, TAU);
      g2.fillStyle = 'rgba(9,8,22,0.42)';
      g2.fill();
      g2.lineWidth = 2;
      g2.strokeStyle = hexToRgba(color, 0.55);
      g2.setLineDash([5, 6]);
      g2.stroke();
      g2.setLineDash([]);
      g2.strokeStyle = 'rgba(255,255,255,0.28)';
      g2.lineWidth = 1.5;
      g2.beginPath();
      g2.arc(x, y, r * 0.46, 0, TAU);
      g2.stroke();
      drawStickIcon(g2, x, y, r * 0.34, color, icon);
      if (label) {
        g2.font = `700 10px ${FONT_CN}`;
        g2.textAlign = 'center';
        g2.textBaseline = 'middle';
        g2.fillStyle = 'rgba(255,244,230,0.78)';
        g2.fillText(label, x, y + r + 14);
      }
      g2.restore();
    }
    function drawStickIcon(g2, x, y, s, color, icon) {
      g2.save();
      g2.translate(x, y);
      g2.strokeStyle = color;
      g2.fillStyle = color;
      g2.lineWidth = 2.2;
      g2.lineCap = 'round';
      if (icon === 'move') {
        for (let i = 0; i < 4; i += 1) {
          g2.save();
          g2.rotate((i * Math.PI) / 2);
          g2.beginPath();
          g2.moveTo(0, -s * 0.45);
          g2.lineTo(0, -s);
          g2.stroke();
          g2.beginPath();
          g2.moveTo(0, -s * 1.28);
          g2.lineTo(-s * 0.34, -s * 0.86);
          g2.lineTo(s * 0.34, -s * 0.86);
          g2.closePath();
          g2.fill();
          g2.restore();
        }
      } else {
        g2.beginPath();
        g2.arc(0, 0, s * 0.86, 0, TAU);
        g2.stroke();
        g2.beginPath();
        g2.moveTo(-s * 1.2, 0);
        g2.lineTo(s * 1.2, 0);
        g2.moveTo(0, -s * 1.2);
        g2.lineTo(0, s * 1.2);
        g2.stroke();
        g2.beginPath();
        g2.arc(0, 0, s * 0.2, 0, TAU);
        g2.fill();
      }
      g2.restore();
    }
    function drawTouchUI(g2, now) {
      if (!isTouchLike && !touchUsed) return;
      const myCol = PLAYERS[mySlot].base;
      const hg = hintGeometry();
      // 静息提示
      if (!sticks.move.active && now - sticks.move.lastUsed > 300) {
        drawStickBase(g2, hg.hintXL, hg.hintY, hg.hintR, myCol, 'move', '移动', sticks.move.everUsed ? 0.3 : 0.62);
      }
      if (!sticks.aim.active && now - sticks.aim.lastUsed > 300) {
        drawStickBase(g2, hg.hintXR, hg.hintY, hg.hintR, myCol, 'aim', '瞄准 · 自动开火', sticks.aim.everUsed ? 0.3 : 0.62);
      }
      // 激活中的摇杆
      for (const key of ['move', 'aim']) {
        const s = sticks[key];
        if (!s.active) continue;
        const isAim = key === 'aim';
        g2.save();
        g2.globalAlpha = 0.92;
        // 底盘
        g2.beginPath();
        g2.arc(s.ox, s.oy, stickR, 0, TAU);
        g2.fillStyle = 'rgba(9,8,22,0.3)';
        g2.fill();
        g2.lineWidth = 2.5;
        g2.strokeStyle = hexToRgba(myCol, 0.65);
        g2.stroke();
        // 方向提示
        g2.strokeStyle = hexToRgba(myCol, 0.4);
        g2.lineWidth = 2;
        g2.setLineDash([4, 7]);
        g2.beginPath();
        g2.arc(s.ox, s.oy, stickR * 0.56, 0, TAU);
        g2.stroke();
        g2.setLineDash([]);
        if (isAim) {
          const a = s.angle;
          g2.strokeStyle = hexToRgba(PLAYERS[mySlot].light, 0.75);
          g2.lineWidth = 3;
          g2.lineCap = 'round';
          g2.beginPath();
          g2.moveTo(s.ox + Math.cos(a) * stickR * 0.5, s.oy + Math.sin(a) * stickR * 0.5);
          g2.lineTo(s.ox + Math.cos(a) * stickR * 0.92, s.oy + Math.sin(a) * stickR * 0.92);
          g2.stroke();
        }
        // 摇杆头
        const kx = s.x;
        const ky = s.y;
        const kr = stickR * 0.42;
        const kg = g2.createRadialGradient(kx - kr * 0.3, ky - kr * 0.35, 2, kx, ky, kr);
        kg.addColorStop(0, PLAYERS[mySlot].light);
        kg.addColorStop(0.5, myCol);
        kg.addColorStop(1, PLAYERS[mySlot].deep);
        g2.beginPath();
        g2.arc(kx, ky, kr, 0, TAU);
        g2.fillStyle = kg;
        g2.fill();
        g2.lineWidth = 2.5;
        g2.strokeStyle = 'rgba(8,7,20,0.85)';
        g2.stroke();
        drawStickIcon(g2, kx, ky, kr * 0.52, 'rgba(10,8,22,0.82)', isAim ? 'aim' : 'move');
        g2.restore();
      }
    }

    /* --------------------------- 绘制：主循环 --------------------------- */
    function drawFrame(now) {
      const { w, h, dpr } = view;
      const sx = shake.x;
      const sy = shake.y;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      // 场外底色
      g.fillStyle = '#07060f';
      g.fillRect(0, 0, w, h);
      glowFill(g, view.ax + view.aw * 0.2, view.ay + view.ah * 0.15, Math.max(w, h) * 0.6, 'rgba(176,124,255,0.10)');
      glowFill(g, view.ax + view.aw * 0.85, view.ay + view.ah * 0.9, Math.max(w, h) * 0.55, 'rgba(62,230,255,0.08)');
      drawBackdropBrand(g);

      if (animateSheen || arenaDirty) {
        compositeArena(now);
        arenaDirty = false;
      }
      g.drawImage(arenaCv.c, view.ax + sx, view.ay + sy, view.aw, view.ah);

      // 场内实体（裁剪到球场）
      g.save();
      rr(g, view.ax + sx, view.ay + sy, view.aw, view.ah, Math.max(3, 12 * Math.min(1, view.scale * 1.6)));
      g.clip();
      g.translate(view.ax + sx, view.ay + sy);
      g.scale(view.scale, view.scale);
      drawMotes(g, now);
      drawVents(g, now);
      drawCore(g, now);
      drawParticles(g, 'ground');
      drawBullets(g, now);
      drawGhosts(g);
      drawPlayers(g, now);
      drawParticles(g, 'air');
      g.restore();

      drawEndTint(g, now);
      drawNameTags(g, now, sx, sy);
      if (!state.started && !over) drawStandby(g, now);
      drawHud(g, now);
      drawBanner(g, now);
      drawTouchUI(g, now);

      if (flash.a > 0.006) {
        g.save();
        g.globalAlpha = Math.min(0.85, flash.a);
        g.fillStyle = flash.color;
        g.fillRect(0, 0, w, h);
        g.restore();
      }
    }

    /* --------------------------- rAF --------------------------- */
    let raf = 0;
    let lastNow = 0;
    let destroyed = false;

    function frame() {
      if (destroyed) return;
      raf = requestAnimationFrame(frame);
      const now = performance.now();
      let dt = (now - lastNow) / 1000;
      if (!(dt > 0)) dt = 0.016;
      if (dt > 0.06) dt = 0.06;
      lastNow = now;
      try {
        update(dt, now);
        drawFrame(now);
      } catch (err) {
        // 帧内异常不应让整个游戏卡死；打印一次便于定位
        if (!frame.warned) {
          frame.warned = true;
          console.warn('[ink-rush] 帧渲染异常', err);
        }
      }
    }

    lastNow = performance.now();
    raf = requestAnimationFrame(frame);

    /* --------------------------- destroy --------------------------- */
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      releaseInputs(false);
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (resizeObs) {
        try {
          resizeObs.disconnect();
        } catch {
          /* ignore */
        }
        resizeObs = null;
      }
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerEnd);
      window.removeEventListener('pointercancel', onWindowPointerEnd);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      for (const t of pressTimers.values()) clearTimeout(t);
      pressTimers.clear();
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
      // 便于联调/自测（非契约）
      debug: { view, state, disp, particles },
    };
  },
};
