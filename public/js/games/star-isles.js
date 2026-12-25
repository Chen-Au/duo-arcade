// 星屿奇旅 STAR ISLES — 客户端渲染器
// ---------------------------------------------------------------------------
// 服务器权威：移动/碰撞/机关/信标/存档都在 server/games/star-isles.js。
// 本文件负责：读取同一份星屿地图（/art/games/star-isles/worlds.json）、Canvas 2D 原创霓虹星海与
// 六座风格各异的岛屿、双人 HUD、桌面/触屏操作、存档菜单（复用 save-kit）、音效与粒子演出。
// 约定：所有输入都走 ctx.net.sendInput → 服务器校验；测试钩子 window.__starIsles 也只读状态 +
// 通过正常输入通道发送 move / interact / save:*，不绕过服务端。
import { audio as sharedAudio } from '../audio.js';
import { createSaveMenu } from '../save-kit.js';

const GAME_ID = 'star-isles';
const WORLDS_URL = '/art/games/star-isles/worlds.json';
const PLAYER_COLORS = ['#ff5c8a', '#3ee6ff'];
const PLAYER_SOFT = ['#ffd3e0', '#c8f8ff'];
const PLAYER_DARK = ['#7a1f3d', '#0e4f66'];
const SAVE_SLOTS = [1, 2, 3];
const BEACON_RADIUS = 2.15;
const LANTERN_RADIUS = 1.6;
const TAU = Math.PI * 2;
const FONT_UI = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Hiragino Sans GB", sans-serif';
const FONT_DISPLAY = 'Bahnschrift, "Arial Narrow", "Arial Black", "Microsoft YaHei UI", sans-serif';
const MENU_PALETTE = {
  deep: '#050416', sea: '#0a0828', sea2: '#241a5c',
  floor: '#1a1548', floor2: '#28215f', floorEdge: '#0b0824',
  wall: '#110d30', wall2: '#6f5ae6',
  water: '#100d3e', water2: '#8b7bff',
  accent: '#ffcb6b', accent2: '#7c5cff',
  glow: '#ffe3ae', mist: '#e6d9ff', petal: '#ffe0a3',
};

/* ============================== 小工具 ============================== */
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const hash2 = (x, y, s = 0) => {
  const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
  return v - Math.floor(v);
};
const esc = (value) =>
  String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const rgbCache = new Map();
function hexToRgb(hex) {
  const key = String(hex || '#ffffff');
  if (rgbCache.has(key)) return rgbCache.get(key);
  let h = key.replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) h = 'ffffff';
  const out = { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
  rgbCache.set(key, out);
  return out;
}
function rgba(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r},${g},${b},${clamp(Number.isFinite(alpha) ? alpha : 1, 0, 1)})`;
}
function mix(hexA, hexB, t) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const k = clamp(Number.isFinite(t) ? t : 0.5, 0, 1);
  const r = Math.round(lerp(a.r, b.r, k));
  const g = Math.round(lerp(a.g, b.g, k));
  const bl = Math.round(lerp(a.b, b.b, k));
  return `#${[r, g, bl].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
function roundRectPath(c, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  c.beginPath();
  c.moveTo(x + rr, y);
  c.lineTo(x + w - rr, y);
  c.quadraticCurveTo(x + w, y, x + w, y + rr);
  c.lineTo(x + w, y + h - rr);
  c.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  c.lineTo(x + rr, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - rr);
  c.lineTo(x, y + rr);
  c.quadraticCurveTo(x, y, x + rr, y);
  c.closePath();
}
function starPath(c, cx, cy, outer, inner, points = 4, rot = 0) {
  c.beginPath();
  for (let i = 0; i < points * 2; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const a = rot - Math.PI / 2 + (i * Math.PI) / points;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) c.moveTo(px, py);
    else c.lineTo(px, py);
  }
  c.closePath();
}
function diamondPath(c, cx, cy, rx, ry) {
  c.beginPath();
  c.moveTo(cx, cy - ry);
  c.lineTo(cx + rx, cy);
  c.lineTo(cx, cy + ry);
  c.lineTo(cx - rx, cy);
  c.closePath();
}
function fmtClock(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  try {
    const d = new Date(n);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

/* ============================== 地图解析（客户端渲染用） ============================== */
function parseIsland(src, index) {
  const rows = Array.isArray(src?.rows) ? src.rows.map((r) => String(r)) : [];
  const h = rows.length;
  const w = h ? rows[0].length : 0;
  const stars = [];
  const memos = [];
  const hazards = [];
  const waterCells = [];
  const bridgeTiles = [];
  const plateList = [];
  const plateMap = {};
  const gateMap = {};
  const gateList = [];
  const lanternList = [];
  const runes = {};
  const spawns = [null, null];
  let beacon = null;
  // Season 2：星链桥 / 试炼印记 / 祭坛 / 试炼之门 / 隐藏星图碎片
  const chainTiles = [];
  const trialSeals = { p1: [], p2: [] };
  const trialGateTiles = [];
  let altar = null;
  let trialGate = null;
  const shardRaw = Array.isArray(src?.shards) ? src.shards : [];
  const shards = [];
  for (let ty = 0; ty < h; ty += 1) {
    for (let tx = 0; tx < w; tx += 1) {
      const ch = rows[ty][tx];
      const pos = { tx, ty, x: tx + 0.5, y: ty + 0.5 };
      if (ch === '*') stars.push({ id: stars.length, ...pos });
      else if (ch === 'o') memos.push({ id: memos.length, ...pos });
      else if (ch === '!') hazards.push(pos);
      else if (ch === '~') waterCells.push({ tx, ty });
      else if (ch === '=') bridgeTiles.push(pos);
      else if (ch === 'C') chainTiles.push(pos);
      else if (ch === 'u') trialSeals.p1.push(pos);
      else if (ch === 'v') trialSeals.p2.push(pos);
      else if (ch === 'Z') altar = pos;
      else if (ch === 'H') trialGateTiles.push(pos);
      else if (ch === 'l' || ch === 'm') lanternList.push({ index: lanternList.length, ch, ...pos });
      else if (ch === 'x' || ch === 'y') runes[ch] = { ...pos, slot: ch === 'x' ? 0 : 1 };
      else if (ch === '0' || ch === '1') spawns[Number(ch)] = pos;
      else if (ch === 'V') beacon = pos;
      else if (ch >= 'a' && ch <= 'f') {
        if (!plateMap[ch]) {
          const item = { ch, ...pos };
          plateMap[ch] = item;
          plateList.push(item);
        }
      } else if (/^[A-HX]$/.test(ch)) {
        if (!gateMap[ch]) {
          gateMap[ch] = { ch, tiles: [] };
          gateList.push(gateMap[ch]);
        }
        gateMap[ch].tiles.push(pos);
        if (ch === 'H') trialGate = gateMap[ch];
      }
    }
  }
  const shardSeen = new Set();
  for (const item of shardRaw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const tx = Math.floor(Number(item[0]));
    const ty = Math.floor(Number(item[1]));
    if (!(tx >= 0 && ty >= 0 && tx < w && ty < h) || shardSeen.has(`${tx},${ty}`)) continue;
    shardSeen.add(`${tx},${ty}`);
    shards.push({ id: shards.length, tx, ty, x: tx + 0.5, y: ty + 0.5 });
  }
  const trialRaw = src && typeof src.trial === 'object' && src.trial ? src.trial : {};
  const trialNodes = [];
  if (Array.isArray(trialRaw.nodes)) {
    for (const item of trialRaw.nodes) {
      if (!Array.isArray(item) || item.length < 2) continue;
      const tx = Math.floor(Number(item[0]));
      const ty = Math.floor(Number(item[1]));
      if (tx >= 0 && ty >= 0 && tx < w && ty < h) trialNodes.push({ tx, ty, x: tx + 0.5, y: ty + 0.5 });
    }
  }
  const trial = {
    enabled: trialNodes.length > 0 && trialSeals.p1.length > 0 && trialSeals.p2.length > 0 && trialGateTiles.length > 0,
    nodes: trialNodes,
    ms: Number(trialRaw.ms) || 12000,
    nodeRadius: Number(trialRaw.nodeRadius) || 1.3,
  };
  const gateRules = src && typeof src.gateRules === 'object' && src.gateRules ? src.gateRules : {};
  const gateLinks = [];
  for (const g of Object.keys(gateRules)) {
    const rule = gateRules[g];
    if (rule && Array.isArray(rule.plates)) {
      for (const p of rule.plates) gateLinks.push({ gate: g, plate: p });
    }
  }
  return {
    ...src,
    index,
    rows,
    w,
    h,
    stars,
    memos,
    hazards,
    waterCells,
    bridgeTiles,
    chainTiles,
    trialSeals,
    trialGateTiles,
    trialGate,
    altar,
    shards,
    trial,
    plateList,
    plateMap,
    gateMap,
    gateList,
    lanternList,
    runes,
    spawns,
    beacon,
    gateRules,
    gateLinks,
  };
}

/* ============================== 静态地图层（每座岛画一次） ============================== */
function drawStaticMap(isl, tile, dpr) {
  const T = tile;
  const pal = isl.palette;
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(isl.w * T * dpr));
  cv.height = Math.max(1, Math.round(isl.h * T * dpr));
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const style = isl.style || 'shore';
  const waterAt = (x, y) => x < 0 || y < 0 || x >= isl.w || y >= isl.h || isl.rows[y][x] === '~';

  const drawRim = (x1, y1, x2, y2) => {
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.strokeStyle = rgba(pal.accent2, 0.36);
    c.lineWidth = Math.max(1, T * 0.055);
    c.lineCap = 'round';
    c.stroke();
  };

  const drawFloor = (gx, gy, hsh) => {
    const inset = T * 0.04;
    const base = mix(pal.floor, pal.floor2, 0.25 + hsh * 0.65);
    roundRectPath(c, gx + inset, gy + inset, T - inset * 2, T - inset * 2, T * 0.2);
    const g = c.createLinearGradient(gx, gy, gx + T, gy + T);
    g.addColorStop(0, mix(base, '#ffffff', 0.06));
    g.addColorStop(0.55, base);
    g.addColorStop(1, mix(base, '#000000', 0.16));
    c.fillStyle = g;
    c.fill();
    c.strokeStyle = rgba(pal.wall2, 0.14 + hsh * 0.08);
    c.lineWidth = Math.max(0.6, T * 0.025);
    c.stroke();
    // 风格化地面细节
    if (style === 'glass') {
      c.save();
      roundRectPath(c, gx + inset, gy + inset, T - inset * 2, T - inset * 2, T * 0.2);
      c.clip();
      c.strokeStyle = rgba('#ffffff', 0.07);
      c.lineWidth = Math.max(1, T * 0.06);
      c.beginPath();
      c.moveTo(gx + T * (0.1 + hsh * 0.2), gy + T);
      c.lineTo(gx + T * (0.75 + hsh * 0.2), gy);
      c.stroke();
      c.restore();
    } else if (style === 'meadow') {
      const k = 2;
      for (let i = 0; i < k; i += 1) {
        const px = gx + T * (0.2 + hash2(gx + i, gy, 3) * 0.6);
        const py = gy + T * (0.25 + hash2(gx, gy + i, 5) * 0.55);
        c.strokeStyle = rgba(pal.accent2, 0.34);
        c.lineWidth = Math.max(0.8, T * 0.035);
        c.beginPath();
        c.moveTo(px, py + T * 0.08);
        c.quadraticCurveTo(px + T * 0.05, py, px + T * 0.12, py - T * 0.05);
        c.stroke();
      }
    } else if (style === 'ember') {
      c.strokeStyle = rgba(pal.accent, 0.16);
      c.lineWidth = Math.max(0.7, T * 0.03);
      c.beginPath();
      c.moveTo(gx + T * (0.15 + hsh * 0.2), gy + T * 0.25);
      c.lineTo(gx + T * (0.5 + hsh * 0.2), gy + T * 0.55);
      c.lineTo(gx + T * (0.62 + hsh * 0.2), gy + T * 0.82);
      c.stroke();
    } else if (style === 'astral' || style === 'glass') {
      if (hsh > 0.72) {
        starPath(c, gx + T * (0.3 + hsh * 0.4), gy + T * (0.3 + hash2(gx, gy, 9) * 0.4), T * 0.075, T * 0.025, 4, 0.4);
        c.fillStyle = rgba(pal.accent, 0.32);
        c.fill();
      }
    } else if (style === 'fog') {
      c.fillStyle = rgba(pal.mist, 0.07 + hsh * 0.05);
      c.beginPath();
      c.arc(gx + T * (0.25 + hsh * 0.5), gy + T * (0.3 + hash2(gx, gy, 4) * 0.4), T * 0.09, 0, TAU);
      c.fill();
    } else {
      if (hsh > 0.62) {
        c.fillStyle = rgba(pal.accent, 0.26);
        c.beginPath();
        c.arc(gx + T * (0.28 + hsh * 0.44), gy + T * (0.3 + hash2(gx, gy, 7) * 0.4), Math.max(0.7, T * 0.035), 0, TAU);
        c.fill();
      }
    }
  };

  const drawWater = (gx, gy, hsh) => {
    const inset = T * 0.05;
    roundRectPath(c, gx + inset, gy + inset, T - inset * 2, T - inset * 2, T * 0.22);
    const g = c.createLinearGradient(gx, gy, gx + T, gy + T);
    g.addColorStop(0, rgba(mix(pal.water, pal.sea, 0.2), 0.42));
    g.addColorStop(1, rgba(mix(pal.water, pal.deep, 0.25), 0.5));
    c.fillStyle = g;
    c.fill();
    if (hsh > 0.28) {
      c.strokeStyle = rgba(pal.water2, 0.22 + hsh * 0.14);
      c.lineWidth = Math.max(0.7, T * 0.04);
      c.lineCap = 'round';
      c.beginPath();
      const wy = gy + T * (0.38 + hsh * 0.28);
      c.moveTo(gx + T * 0.24, wy);
      c.quadraticCurveTo(gx + T * 0.38, wy - T * 0.12, gx + T * 0.52, wy);
      c.quadraticCurveTo(gx + T * 0.64, wy + T * 0.1, gx + T * 0.78, wy);
      c.stroke();
    }
  };

  const drawRock = (gx, gy, hsh) => {
    const inset = T * 0.03;
    roundRectPath(c, gx + inset, gy + inset, T - inset * 2, T - inset * 2, T * 0.24);
    const g = c.createLinearGradient(gx, gy, gx + T, gy + T);
    g.addColorStop(0, mix(pal.wall2, pal.wall, 0.3 + hsh * 0.2));
    g.addColorStop(0.55, mix(pal.wall, '#000000', 0.08));
    g.addColorStop(1, mix(pal.wall, '#000000', 0.38));
    c.fillStyle = g;
    c.fill();
    c.strokeStyle = rgba(pal.wall2, 0.55);
    c.lineWidth = Math.max(0.8, T * 0.045);
    c.stroke();
    // 岩面高光
    c.beginPath();
    c.ellipse(gx + T * 0.48, gy + T * 0.34, T * 0.27, T * 0.15, -0.15, 0, TAU);
    c.fillStyle = rgba(pal.wall2, 0.34);
    c.fill();
    c.beginPath();
    c.moveTo(gx + T * 0.3, gy + T * 0.5);
    c.lineTo(gx + T * 0.52, gy + T * 0.64);
    c.lineTo(gx + T * 0.7, gy + T * 0.52);
    c.strokeStyle = rgba(pal.accent2, 0.2);
    c.lineWidth = Math.max(0.8, T * 0.04);
    c.stroke();
    if (hsh > 0.55) {
      starPath(c, gx + T * 0.66, gy + T * 0.34, T * 0.08, T * 0.028, 4, 0.3);
      c.fillStyle = rgba(pal.accent, 0.5);
      c.fill();
    }
  };

  const drawTree = (gx, gy, hsh) => {
    // 树影
    c.beginPath();
    c.ellipse(gx + T * 0.5, gy + T * 0.74, T * 0.36, T * 0.16, 0, 0, TAU);
    c.fillStyle = 'rgba(0,0,0,0.28)';
    c.fill();
    // 树干
    c.fillStyle = mix(pal.wall, '#000000', 0.05);
    roundRectPath(c, gx + T * 0.44, gy + T * 0.46, T * 0.12, T * 0.34, T * 0.05);
    c.fill();
    const leafA = mix(pal.wall2, style === 'meadow' ? '#7dffb2' : pal.accent2, 0.42);
    const leafB = style === 'meadow' ? mix(pal.wall2, pal.petal, 0.55) : mix(pal.wall2, pal.accent, 0.24);
    const blobs = [
      [0.5, 0.36, 0.29, leafA],
      [0.34, 0.48, 0.22, leafB],
      [0.66, 0.48, 0.22, mix(leafA, '#000000', 0.18)],
      [0.5, 0.24, 0.16, mix(leafA, '#ffffff', 0.18)],
    ];
    for (const [bx, by, br, col] of blobs) {
      const g = c.createRadialGradient(gx + T * (bx - 0.06), gy + T * (by - 0.08), T * 0.02, gx + T * bx, gy + T * by, T * br);
      g.addColorStop(0, mix(col, '#ffffff', 0.35));
      g.addColorStop(0.55, col);
      g.addColorStop(1, mix(col, '#000000', 0.45));
      c.beginPath();
      c.arc(gx + T * bx, gy + T * by, T * br, 0, TAU);
      c.fillStyle = g;
      c.fill();
    }
    if (style === 'meadow') {
      for (let i = 0; i < 3; i += 1) {
        c.beginPath();
        c.arc(gx + T * (0.32 + i * 0.16 + hsh * 0.06), gy + T * (0.36 + (i % 2) * 0.14), T * 0.05, 0, TAU);
        c.fillStyle = rgba(pal.petal, 0.85);
        c.fill();
      }
    } else if (style === 'astral' || style === 'glass') {
      starPath(c, gx + T * 0.52, gy + T * 0.34, T * 0.1, T * 0.035, 4, 0.4);
      c.fillStyle = rgba(pal.glow, 0.8);
      c.fill();
    } else if (style === 'ember') {
      c.fillStyle = rgba(pal.accent, 0.55);
      for (let i = 0; i < 3; i += 1) {
        c.beginPath();
        c.arc(gx + T * (0.34 + i * 0.14), gy + T * (0.3 + i * 0.1), T * 0.03, 0, TAU);
        c.fill();
      }
    }
  };

  const drawRuin = (gx, gy) => {
    c.beginPath();
    c.ellipse(gx + T * 0.5, gy + T * 0.76, T * 0.32, T * 0.13, 0, 0, TAU);
    c.fillStyle = 'rgba(0,0,0,0.3)';
    c.fill();
    roundRectPath(c, gx + T * 0.3, gy + T * 0.28, T * 0.4, T * 0.5, T * 0.08);
    const g = c.createLinearGradient(gx, gy + T * 0.2, gx + T, gy + T * 0.8);
    g.addColorStop(0, mix(pal.wall2, '#ffffff', 0.18));
    g.addColorStop(0.5, pal.wall2);
    g.addColorStop(1, pal.wall);
    c.fillStyle = g;
    c.fill();
    c.strokeStyle = rgba(pal.accent, 0.55);
    c.lineWidth = Math.max(0.8, T * 0.04);
    c.stroke();
    c.beginPath();
    c.ellipse(gx + T * 0.5, gy + T * 0.28, T * 0.2, T * 0.07, 0, 0, TAU);
    c.fillStyle = mix(pal.wall2, '#ffffff', 0.3);
    c.fill();
    c.strokeStyle = rgba(pal.accent2, 0.6);
    c.lineWidth = Math.max(0.7, T * 0.035);
    c.beginPath();
    c.moveTo(gx + T * 0.5, gy + T * 0.42);
    c.lineTo(gx + T * 0.42, gy + T * 0.55);
    c.lineTo(gx + T * 0.5, gy + T * 0.68);
    c.lineTo(gx + T * 0.58, gy + T * 0.55);
    c.closePath();
    c.stroke();
  };

  const drawPeak = (gx, gy) => {
    c.beginPath();
    c.moveTo(gx + T * 0.5, gy + T * 0.12);
    c.lineTo(gx + T * 0.9, gy + T * 0.86);
    c.lineTo(gx + T * 0.1, gy + T * 0.86);
    c.closePath();
    const g = c.createLinearGradient(gx, gy + T * 0.1, gx + T, gy + T * 0.9);
    g.addColorStop(0, mix(pal.wall2, '#ffffff', 0.34));
    g.addColorStop(0.5, pal.wall2);
    g.addColorStop(1, mix(pal.wall, '#000000', 0.25));
    c.fillStyle = g;
    c.fill();
    c.strokeStyle = rgba(pal.accent2, 0.55);
    c.lineWidth = Math.max(0.8, T * 0.045);
    c.stroke();
    c.beginPath();
    c.moveTo(gx + T * 0.5, gy + T * 0.13);
    c.lineTo(gx + T * 0.62, gy + T * 0.44);
    c.lineTo(gx + T * 0.52, gy + T * 0.4);
    c.lineTo(gx + T * 0.42, gy + T * 0.48);
    c.closePath();
    c.fillStyle = rgba(pal.glow, 0.55);
    c.fill();
  };

  const drawLanternBase = (gx, gy) => {
    c.beginPath();
    c.ellipse(gx + T * 0.5, gy + T * 0.66, T * 0.32, T * 0.15, 0, 0, TAU);
    c.fillStyle = rgba(pal.wall, 0.92);
    c.fill();
    c.strokeStyle = rgba(pal.wall2, 0.7);
    c.lineWidth = Math.max(0.8, T * 0.04);
    c.stroke();
    c.beginPath();
    c.ellipse(gx + T * 0.5, gy + T * 0.62, T * 0.2, T * 0.09, 0, 0, TAU);
    c.fillStyle = rgba(pal.wall2, 0.7);
    c.fill();
  };

  const drawHazardBase = (gx, gy) => {
    roundRectPath(c, gx + T * 0.07, gy + T * 0.07, T * 0.86, T * 0.86, T * 0.24);
    c.fillStyle = 'rgba(4,3,10,0.72)';
    c.fill();
    c.strokeStyle = rgba(isl.style === 'ember' ? '#ff8a4c' : '#b07cff', 0.4);
    c.lineWidth = Math.max(0.8, T * 0.04);
    c.stroke();
  };

  const drawBridgeBase = (gx, gy) => {
    roundRectPath(c, gx + T * 0.06, gy + T * 0.12, T * 0.88, T * 0.76, T * 0.2);
    c.fillStyle = rgba(pal.water, 0.55);
    c.fill();
  };

  // 星链桥底：水面上的一块浮光（星链亮起时动态层再叠光）
  const drawChainBridgeBase = (gx, gy) => {
    roundRectPath(c, gx + T * 0.05, gy + T * 0.14, T * 0.9, T * 0.72, T * 0.24);
    c.fillStyle = rgba(mix(pal.water, pal.accent2, 0.32), 0.62);
    c.fill();
    c.strokeStyle = rgba(pal.accent, 0.32);
    c.lineWidth = Math.max(0.8, T * 0.04);
    c.stroke();
  };

  for (let y = 0; y < isl.h; y += 1) {
    for (let x = 0; x < isl.w; x += 1) {
      const ch = isl.rows[y][x];
      const gx = x * T;
      const gy = y * T;
      const hsh = hash2(x, y, isl.index + 1);
      if (ch === '~') {
        drawWater(gx, gy, hsh);
        continue;
      }
      drawFloor(gx, gy, hsh);
      // 临水边缘的微光
      if (waterAt(x - 1, y)) drawRim(gx + T * 0.05, gy + T * 0.08, gx + T * 0.05, gy + T * 0.92);
      if (waterAt(x + 1, y)) drawRim(gx + T * 0.95, gy + T * 0.08, gx + T * 0.95, gy + T * 0.92);
      if (waterAt(x, y - 1)) drawRim(gx + T * 0.08, gy + T * 0.05, gx + T * 0.92, gy + T * 0.05);
      if (waterAt(x, y + 1)) drawRim(gx + T * 0.08, gy + T * 0.95, gx + T * 0.92, gy + T * 0.95);
      if (ch === '#') drawRock(gx, gy, hsh);
      else if (ch === 'T') drawTree(gx, gy, hsh);
      else if (ch === 'R') drawRuin(gx, gy);
      else if (ch === '^') drawPeak(gx, gy);
      else if (ch === 'l' || ch === 'm') drawLanternBase(gx, gy);
      else if (ch === '!') drawHazardBase(gx, gy);
      else if (ch === '=') drawBridgeBase(gx, gy);
      else if (ch === 'C') drawChainBridgeBase(gx, gy);
    }
  }
  return cv;
}

/* ============================== 渲染器 ============================== */
export default {
  id: GAME_ID,

  async create(ctx) {
    const stage = ctx?.stage;
    if (!stage) throw new Error('star-isles 缺少 stage');
    const net = ctx.net && typeof ctx.net.sendInput === 'function' ? ctx.net : { sendInput() {} };
    const mySlot = ctx.mySlot === 1 ? 1 : 0;
    const playersInfo = Array.isArray(ctx.players) ? ctx.players : [];
    const audio = ctx.audio || sharedAudio;
    const sendInput = (payload) => {
      try {
        net.sendInput(payload);
      } catch {
        /* 网络发送失败不影响本局表现 */
      }
    };
    const playSfx = (name, opts = {}) => {
      try {
        audio?.sfx?.(name, opts);
      } catch {
        /* 音频失败不影响游戏 */
      }
    };
    try {
      audio?.startMusic?.('hub');
    } catch {
      /* ignore */
    }

    /* ---------- 读取地图（与服务器同一份 JSON） ---------- */
    const res = await fetch(WORLDS_URL, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`星屿地图加载失败（${res.status}）`);
    const rawWorlds = await res.json();
    if (!rawWorlds || !Array.isArray(rawWorlds.islands) || rawWorlds.islands.length < 6) throw new Error('星屿地图数据不完整');
    const worlds = rawWorlds.islands.map((src, i) => parseIsland(src, i));
    // Season 2：第 7 座终章试炼岛（worlds.json 的 finale）
    if (rawWorlds.finale && typeof rawWorlds.finale === 'object') {
      worlds.push(parseIsland(rawWorlds.finale, 6));
    }
    const IS_TRIAL = (idx) => Boolean(worlds[idx]?.isFinale || worlds[idx]?.trial?.enabled);

    const playerName = (slot) => {
      const hit = playersInfo.find((p) => p && Number(p.slot) === slot);
      const name = hit && typeof hit.name === 'string' ? hit.name.trim() : '';
      return name || (slot === 0 ? '玩家一号' : '玩家二号');
    };

    /* ---------- 状态变量 ---------- */
    let snap = null;
    let world = null;
    let activeIsland = -1;
    let introShownFor = -1;
    let over = false;
    let result = null;
    let menuVisible = false;
    let lastSaveKey = '';
    let lastSave = null;
    let destroyed = false;
    let time = 0;
    let lastTs = 0;
    let rafId = 0;
    let W = 1;
    let H = 1;
    let dpr = 1;
    let touchMode = false;
    let zoomMode = false; // 竖屏触屏的“放大跟随”镜头（默认关，保持全图可见；玩家可点按钮切换）
    let zoomable = false;
    let lastTouchDetect = false;
    const layout = {
      tile: 20,
      ox: 0,
      oy: 0,
      mapW: 0,
      mapH: 0,
      key: '',
      topPad: 0,
      bottomPad: 0,
      fit: { tile: 20, ox: 0, oy: 0 },
    };
    const smooth = [
      { x: 0, y: 0, init: false },
      { x: 0, y: 0, init: false },
    ];
    const facing = [
      { x: 0.55, y: 1 },
      { x: -0.55, y: -1 },
    ];
    const collected = { star: new Set(), memo: new Set() };
    const keyState = { up: false, down: false, left: false, right: false };
    const stickState = { active: false, pointerId: null, x: 0, y: 0, cx: 0, cy: 0, radius: 1 };
    const lastSentMove = { x: 0, y: 0, at: 0, sent: false };
    const particles = [];
    const shake = { t: 0, dur: 0.3, mag: 0 };
    const flash = { a: 0, decay: 2.5, color: '#ffffff' };
    let staticCanvas = null;
    let staticKey = '';
    let stars = [];
    let bgGrad = null;
    let bgGradKey = '';
    let vignetteGrad = null;
    let introTimer = 0;
    let loreTimer = 0;
    let toastTimer = 0;
    let bannerTimer = 0;
    let ambientAcc = 0;
    let beaconSparkAcc = 0;
    let bridgeSparkAcc = 0;
    let trailAcc = [0, 0];
    let lastBridgeSfx = 0;
    let lastBridgeToast = 0;
    let lastHazardToast = 0;
    let flashArc = { t: 0 };
    let drawWarned = false;

    /* ---------- DOM ---------- */
    const root = document.createElement('div');
    root.className = 'si-root is-menu';
    root.innerHTML = `
      <canvas class="si-canvas" aria-label="星屿奇旅游戏画面"></canvas>
      <div class="si-hud">
        <div class="si-top">
          <div class="si-top__left">
            <div class="si-island">
              <span class="si-island__no" id="si-island-no">ISLE 01</span>
              <div class="si-island__name"><strong id="si-island-name">潮灯屿</strong><em id="si-island-en">TIDE LANTERN ISLE</em></div>
              <div class="si-pips" id="si-pips" aria-label="六座信标进度"></div>
            </div>
            <div class="si-stats">
              <span class="si-chip si-chip--star" id="si-chip-star"><i aria-hidden="true">✦</i><b id="si-star-count">0/10</b><span>星屑</span></span>
              <span class="si-chip si-chip--memo" id="si-chip-memo"><i aria-hidden="true">◆</i><b id="si-memo-count">0/2</b><span>记忆</span></span>
              <span class="si-chip si-chip--shard" id="si-chip-shard"><i aria-hidden="true">✧</i><b id="si-shard-count">0/1</b><span>星图</span></span>
              <span class="si-chip si-chip--rank" id="si-chip-rank"><i aria-hidden="true">★</i><b id="si-rank">☆☆☆</b><span>评价</span></span>
              <span class="si-chip si-chip--chain" id="si-chip-chain"><i aria-hidden="true">∞</i><b id="si-chain-text">星链</b><span>3格内</span></span>
            </div>
          </div>
          <div class="si-objective"><span class="si-objective__tag" id="si-objective-tag">目标</span><span class="si-objective__text" id="si-objective-text">选一个存档位，和搭档一起出发。</span></div>
        </div>
        <div class="si-keys">
          <span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> / <kbd>方向键</kbd> 移动</span>
          <span><kbd>E</kbd> / <kbd>空格</kbd> 互动</span>
          <span><kbd>Shift</kbd> / <kbd>F</kbd> 星灵技能</span>
        </div>
        <div class="si-trial" id="si-trial" hidden>
          <span class="si-trial__kicker">GUARDIAN TRIAL · 守护者试炼</span>
          <strong class="si-trial__title" id="si-trial-title">点亮三枚星辉</strong>
          <span class="si-trial__sub" id="si-trial-sub"></span>
          <div class="si-trial__stars" id="si-trial-stars"></div>
        </div>
        <button type="button" class="si-skill si-touch" id="si-skill" aria-label="释放星灵技能"><span class="si-skill__ring" id="si-skill-ring"></span><span class="si-skill__icon" aria-hidden="true">✦</span><span class="si-skill__label" id="si-skill-label">星灵</span></button>
        <div class="si-stick si-touch" id="si-stick" role="application" aria-label="移动摇杆">
          <span class="si-stick__ring"></span>
          <span class="si-stick__knob" id="si-knob"></span>
        </div>
        <button type="button" class="si-act si-touch" id="si-act" aria-label="互动"><span class="si-act__label">互动</span><span class="si-act__sub">靠近后按下</span></button>
        <button type="button" class="si-cam si-touch" id="si-cam" aria-label="切换镜头：放大跟随或看全图" aria-pressed="false"><i aria-hidden="true">⤢</i><span id="si-cam-label">放大跟随</span></button>
        <div class="si-intro" id="si-intro" hidden>
          <div class="si-intro__card">
            <p class="si-intro__kicker"><span id="si-intro-no">ISLE 01 / 06</span><i aria-hidden="true">✦</i><span id="si-intro-mech">双星踏板</span></p>
            <h2 class="si-intro__title"><strong id="si-intro-name">潮灯屿</strong><em id="si-intro-en">TIDE LANTERN ISLE</em></h2>
            <p class="si-intro__tag" id="si-intro-tag"></p>
            <p class="si-intro__story" id="si-intro-story"></p>
            <div class="si-intro__goal"><span>本岛目标</span><p id="si-intro-goal"></p></div>
            <p class="si-intro__hint"><i aria-hidden="true">✦</i><span id="si-intro-hint"></span></p>
            <p class="si-intro__tip"><i aria-hidden="true">⤢</i>竖屏字小？进岛后点底部「放大跟随」，镜头会跟着两位旅人；横屏更大。</p>
            <button type="button" class="si-intro__go" id="si-intro-go">出发 <i aria-hidden="true">→</i></button>
          </div>
        </div>
        <div class="si-lore" id="si-lore" hidden><span class="si-lore__tag" id="si-lore-tag">记忆碎片</span><p id="si-lore-text"></p></div>
        <div class="si-banner" id="si-banner" hidden><span class="si-banner__kicker" id="si-banner-kicker">BEACON LIT</span><strong class="si-banner__title" id="si-banner-title">信标点亮</strong><em class="si-banner__sub" id="si-banner-sub"></em></div>
        <div class="si-toast" id="si-toast" role="status" aria-live="polite"></div>
      </div>
    `;
    stage.appendChild(root);

    const $ = (sel) => root.querySelector(sel);
    const canvas = $('.si-canvas');
    const c2d = canvas.getContext('2d');
    const el = {
      islandNo: $('#si-island-no'),
      islandName: $('#si-island-name'),
      islandEn: $('#si-island-en'),
      pips: $('#si-pips'),
      starCount: $('#si-star-count'),
      memoCount: $('#si-memo-count'),
      shardCount: $('#si-shard-count'),
      rank: $('#si-rank'),
      chainText: $('#si-chain-text'),
      chipStar: $('#si-chip-star'),
      chipMemo: $('#si-chip-memo'),
      chipShard: $('#si-chip-shard'),
      chipChain: $('#si-chip-chain'),
      trial: $('#si-trial'),
      trialTitle: $('#si-trial-title'),
      trialSub: $('#si-trial-sub'),
      trialStars: $('#si-trial-stars'),
      skill: $('#si-skill'),
      skillRing: $('#si-skill-ring'),
      skillLabel: $('#si-skill-label'),
      objectiveTag: $('#si-objective-tag'),
      objectiveText: $('#si-objective-text'),
      intro: $('#si-intro'),
      introNo: $('#si-intro-no'),
      introMech: $('#si-intro-mech'),
      introName: $('#si-intro-name'),
      introEn: $('#si-intro-en'),
      introTag: $('#si-intro-tag'),
      introStory: $('#si-intro-story'),
      introGoal: $('#si-intro-goal'),
      introHint: $('#si-intro-hint'),
      introGo: $('#si-intro-go'),
      lore: $('#si-lore'),
      loreTag: $('#si-lore-tag'),
      loreText: $('#si-lore-text'),
      banner: $('#si-banner'),
      bannerKicker: $('#si-banner-kicker'),
      bannerTitle: $('#si-banner-title'),
      bannerSub: $('#si-banner-sub'),
      toast: $('#si-toast'),
      stick: $('#si-stick'),
      knob: $('#si-knob'),
      act: $('#si-act'),
      cam: $('#si-cam'),
      camLabel: $('#si-cam-label'),
      hud: $('.si-hud'),
    };
    const setText = (node, text) => {
      if (node && node.textContent !== text) node.textContent = text;
    };

    /* ---------- 存档菜单（save-kit 复用） ---------- */
    const saveMenu = createSaveMenu({
      stage,
      net: { sendInput },
      title: '星屿奇旅',
      en: 'STAR ISLES',
      tagline: '把今晚，走成一张会发光的航海图。',
      intro: '选一个本地存档位，和搭档接着上次的星屿继续，或者从潮灯屿重新启程。六座星屿、三处本地存档，进度会自动写进开房电脑。',
      accent: '#ffcb6b',
      accent2: '#7c5cff',
      kicker: 'LOCAL SAVE · 星海航海图',
      saveLabel: '星海航程',
      tips: ['3 个本地存档位', '六座星屿 · 约 20–30 分钟', '两位旅人共用一份进度', '拾取 / 点亮 / 每 20 秒自动存档'],
    });

    /* ---------- Season 2：终章试炼入口（注入存档菜单底部，只有本游戏菜单内出现） ---------- */
    let s2Entry = null;
    function renderTrialEntry() {
      if (!s2Entry) return;
      const wrap = s2Entry.querySelector('.si-s2-entry__btns');
      if (!wrap) return;
      const slots = Array.isArray(lastSave?.slots) ? lastSave.slots : [];
      let html = '';
      for (const slot of SAVE_SLOTS) {
        const info = slots.find((s) => s && Number(s.slot) === slot);
        const done = Boolean(info && info.trial && info.trial.done === true);
        const best = info && info.trial ? Math.max(0, Math.min(3, Number(info.trial.best) || 0)) : 0;
        const label = done ? `${'★'.repeat(best)}${'☆'.repeat(3 - best)} 已通关` : info && info.empty === false ? '待挑战' : '新档进入';
        html += `<button type="button" class="si-s2-entry__btn${done ? ' is-done' : ''}" data-si-trial-slot="${slot}" aria-label="用 ${slot} 号存档位进入终章试炼"><span class="si-s2-entry__no">存档 0${slot}</span><b>终章试炼</b><em>${label}</em></button>`;
      }
      wrap.innerHTML = html;
    }
    function ensureTrialEntry() {
      try {
        const foot = stage.querySelector('.save-menu__foot');
        if (!foot) return;
        if (!s2Entry) {
          s2Entry = document.createElement('div');
          s2Entry.className = 'si-s2-entry';
          s2Entry.innerHTML = '<p class="si-s2-entry__kicker"><span>SEASON 2 · 新篇章</span><i aria-hidden="true">✦</i>终章试炼「星链天穹」</p><p class="si-s2-entry__desc">第 7 座隐藏岛：星链桥 · 星灵技能 · 守护者试炼 · 隐藏星图碎片。选一个存档位直接进入（空槽会自动建新档，不覆盖主线进度）。</p><div class="si-s2-entry__btns" role="group" aria-label="选择进入终章试炼的存档位"></div>';
          s2Entry.addEventListener('click', (event) => {
            const btn = event.target instanceof Element ? event.target.closest('[data-si-trial-slot]') : null;
            if (!btn) return;
            event.preventDefault();
            event.stopPropagation();
            const slot = Number(btn.getAttribute('data-si-trial-slot'));
            if (slot >= 1 && slot <= 3) {
              playSfx('ui-click', { gain: 0.4 });
              sendInput({ type: 'trial:enter', slot });
            }
          });
        }
        if (s2Entry.parentNode !== foot) foot.appendChild(s2Entry);
        renderTrialEntry();
      } catch {
        /* 菜单入口失败不影响游戏 */
      }
    }

    /* ---------- 存档数据归一化（防御坏数据） ---------- */
    function normalizeSave(raw, statusHint) {
      const fallbackStatus = statusHint === 'playing' ? 'playing' : 'menu';
      if (!raw || typeof raw !== 'object') {
        return {
          status: fallbackStatus,
          activeSlot: null,
          savedAt: null,
          slots: SAVE_SLOTS.map((slot) => ({ slot, empty: true, title: '', subtitle: '', detail: '', updatedAt: 0 })),
        };
      }
      const bySlot = new Map();
      if (Array.isArray(raw.slots)) {
        for (const item of raw.slots) {
          if (!item || typeof item !== 'object') continue;
          const s = Number(item.slot);
          if (SAVE_SLOTS.includes(s)) bySlot.set(s, item);
        }
      }
      const slots = SAVE_SLOTS.map((slot) => {
        const found = bySlot.get(slot);
        if (!found || found.empty !== false) return { slot, empty: true, title: '', subtitle: '', detail: '', updatedAt: 0, trial: null };
        return {
          slot,
          empty: false,
          title: String(found.title || `存档 ${slot}`),
          subtitle: String(found.subtitle || ''),
          detail: String(found.detail || '自动存档'),
          updatedAt: Math.max(0, Number(found.updatedAt) || 0),
          trial: found.trial && typeof found.trial === 'object'
            ? { done: found.trial.done === true, best: Math.max(0, Math.min(3, Number(found.trial.best) || 0)) }
            : null,
        };
      });
      const active = Number(raw.activeSlot);
      return {
        status: raw.status === 'playing' ? 'playing' : 'menu',
        activeSlot: SAVE_SLOTS.includes(active) ? active : null,
        savedAt: Number.isFinite(Number(raw.savedAt)) && Number(raw.savedAt) > 0 ? Number(raw.savedAt) : null,
        slots,
        // 由服务器注入的「这对存档的主人」（双方昵称 + 玩家 ID），交给 save-kit 展示
        identity: raw.identity && typeof raw.identity === 'object' ? raw.identity : null,
      };
    }

    /* ---------- 轻提示 / 台词 / 开场卡 / 大横幅 ---------- */
    function showToast(text, tone = 'info', ms = 2200) {
      if (!el.toast || !text) return;
      el.toast.textContent = text;
      el.toast.className = `si-toast is-show${tone === 'warn' ? ' is-warn' : tone === 'good' ? ' is-good' : ''}`;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        if (el.toast) el.toast.className = 'si-toast';
      }, ms);
    }
    function hideToast() {
      clearTimeout(toastTimer);
      if (el.toast) el.toast.className = 'si-toast';
    }
    function showLore(index, text) {
      if (!el.lore || !text) return;
      el.loreTag.textContent = `记忆碎片 0${index + 1}`;
      el.loreText.textContent = text;
      el.lore.hidden = false;
      el.lore.classList.remove('is-show');
      // 触发重排以重播入场动画
      void el.lore.offsetWidth;
      el.lore.classList.add('is-show');
      clearTimeout(loreTimer);
      loreTimer = setTimeout(() => {
        el.lore.classList.remove('is-show');
        loreTimer = setTimeout(() => {
          if (el.lore) el.lore.hidden = true;
        }, 380);
      }, 4300);
    }
    function hideLore() {
      clearTimeout(loreTimer);
      if (el.lore) {
        el.lore.classList.remove('is-show');
        el.lore.hidden = true;
      }
    }
    function showBanner({ kicker, title, sub, ms = 1900 }) {
      if (!el.banner) return;
      el.bannerKicker.textContent = kicker || 'BEACON LIT';
      el.bannerTitle.textContent = title || '信标点亮';
      el.bannerSub.textContent = sub || '';
      el.banner.hidden = false;
      el.banner.classList.remove('is-show');
      void el.banner.offsetWidth;
      el.banner.classList.add('is-show');
      clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => {
        if (el.banner) {
          el.banner.classList.remove('is-show');
          bannerTimer = setTimeout(() => {
            if (el.banner) el.banner.hidden = true;
          }, 420);
        }
      }, ms);
    }
    function hideBanner() {
      clearTimeout(bannerTimer);
      if (el.banner) {
        el.banner.classList.remove('is-show');
        el.banner.hidden = true;
      }
    }
    function hideIntro() {
      clearTimeout(introTimer);
      root.classList.remove('is-intro');
      if (el.intro) {
        el.intro.hidden = true;
        el.intro.classList.remove('is-show');
      }
    }
    function showIntro(index) {
      const isl = worlds[index];
      if (!isl || !el.intro) return;
      introShownFor = index;
      root.classList.add('is-intro');
      if (isl.isFinale || isl.trial?.enabled) {
        el.introNo.textContent = `FINALE TRIAL · 终章试炼 · 第 ${isl.no} 座`;
        el.introMech.textContent = `S2 新机关 · ${isl.mechanic || '星链 · 守护者试炼'}`;
      } else {
        el.introNo.textContent = `ISLE 0${isl.no} / 06 · 第 ${isl.no} 座星屿`;
        el.introMech.textContent = `机关 · ${isl.mechanic || '星屿谜题'}`;
      }
      el.introName.textContent = isl.name;
      el.introEn.textContent = isl.en || '';
      el.introTag.textContent = isl.tagline || '';
      el.introStory.textContent = isl.intro || '';
      el.introGoal.textContent = isl.goal || '';
      el.introHint.textContent = isl.hint || '';
      el.intro.hidden = false;
      el.intro.classList.remove('is-show');
      void el.intro.offsetWidth;
      el.intro.classList.add('is-show');
      clearTimeout(introTimer);
      introTimer = setTimeout(hideIntro, 5600);
    }

    /* ---------- 尺寸 / 布局 ---------- */
    function detectTouch() {
      try {
        return Boolean(
          (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
            (navigator.maxTouchPoints > 0 && window.innerWidth < 1100) ||
            window.innerWidth < 900,
        );
      } catch {
        return false;
      }
    }
    function computeLayout() {
      // 竖屏触屏设备允许“放大跟随”；默认仍是全图可见
      zoomable = Boolean(world && touchMode && W < 760 && H > W * 1.08);
      if (!zoomable) zoomMode = false;
      syncZoomUi();
      if (!world) {
        layout.tile = 20;
        layout.ox = 0;
        layout.oy = 0;
        layout.mapW = 0;
        layout.mapH = 0;
        layout.topPad = 0;
        layout.bottomPad = 0;
        layout.fit = { tile: 20, ox: 0, oy: 0 };
        return;
      }
      const narrow = W < 760 || H > W * 1.04;
      const short = H < 470;
      // 矮屏（手机横屏）把地图放在顶部 HUD 下方、撑满可用高度；底部摇杆/按钮在两侧，不会挡住地图
      const top = short ? 86 : narrow ? Math.min(118, H * 0.17) : 70;
      const bottom = short ? 4 : narrow ? Math.min(170, H * 0.25) : 50;
      const side = short ? 10 : narrow ? 5 : Math.max(22, W * 0.03);
      const availW = Math.max(120, W - side * 2);
      const availH = Math.max(100, H - top - bottom);
      const tile = Math.max(8, Math.min(availW / world.w, availH / world.h));
      const fit = { tile, ox: (W - tile * world.w) / 2, oy: top + (availH - tile * world.h) / 2 };
      layout.fit = fit;
      layout.topPad = top;
      layout.bottomPad = bottom;
      // 尺寸变化/切岛时直接吸附到全图适配位置；若处于放大跟随，下一帧再由 updateCamera 平滑推近
      layout.tile = fit.tile;
      layout.ox = fit.ox;
      layout.oy = fit.oy;
      layout.mapW = tile * world.w;
      layout.mapH = tile * world.h;
    }
    function syncZoomUi() {
      root.classList.toggle('is-zoomable', Boolean(zoomable));
      if (!el.cam) return;
      el.cam.setAttribute('aria-pressed', String(zoomMode));
      el.cam.classList.toggle('is-on', zoomMode);
      if (el.camLabel) el.camLabel.textContent = zoomMode ? '看全图' : '放大跟随';
    }
    function cameraPlayerPos(slot) {
      const sm = smooth[slot];
      if (sm && sm.init) return { x: sm.x, y: sm.y };
      const p = snap && Array.isArray(snap.players) ? snap.players.find((q) => Number(q?.slot) === slot) : null;
      if (p) return { x: num(p.x, world ? world.spawns[slot].x : 0), y: num(p.y, world ? world.spawns[slot].y : 0) };
      return world ? { x: world.spawns[slot].x, y: world.spawns[slot].y } : { x: 0, y: 0 };
    }
    function cameraTarget() {
      const fit = layout.fit;
      if (!zoomMode || !zoomable || !world || !snap || snap.status !== 'playing') return fit;
      const top = layout.topPad;
      const availH = Math.max(100, H - top - layout.bottomPad);
      const p0 = cameraPlayerPos(0);
      const p1 = cameraPlayerPos(1);
      const spanX = Math.abs(p0.x - p1.x);
      const spanY = Math.abs(p0.y - p1.y);
      const margin = 3.2; // 两人各自至少留 3.2 格的视野余量
      const maxTile = Math.max(fit.tile, Math.min((W - 8) / 11, availH / 9.5));
      let tile = Math.min(maxTile, W / (spanX + margin * 2), availH / (spanY + margin * 2 + 1.2));
      tile = Math.max(fit.tile, Math.min(maxTile, tile));
      const mapW = world.w * tile;
      const mapH = world.h * tile;
      const cx = (p0.x + p1.x) / 2;
      const cy = (p0.y + p1.y) / 2;
      let ox;
      let oy;
      if (mapW <= W) ox = (W - mapW) / 2;
      else ox = clamp(W / 2 - cx * tile, W - mapW, 0);
      if (mapH <= availH) oy = top + (availH - mapH) / 2;
      else oy = clamp(top + availH / 2 - cy * tile, top + availH - mapH, top);
      return { tile, ox, oy };
    }
    function updateCamera(dt) {
      if (!world || !layout.fit.tile) return;
      const target = cameraTarget();
      const k = 1 - Math.exp(-Math.max(0.001, dt) * 7.5);
      let tile = layout.tile + (target.tile - layout.tile) * k;
      let ox = layout.ox + (target.ox - layout.ox) * k;
      let oy = layout.oy + (target.oy - layout.oy) * k;
      if (Math.abs(target.tile - tile) < 0.02) tile = target.tile;
      if (Math.abs(target.ox - ox) < 0.25) ox = target.ox;
      if (Math.abs(target.oy - oy) < 0.25) oy = target.oy;
      if (tile !== layout.tile || ox !== layout.ox || oy !== layout.oy) {
        layout.tile = tile;
        layout.ox = ox;
        layout.oy = oy;
        layout.mapW = world.w * tile;
        layout.mapH = world.h * tile;
      }
    }
    function rebuildStatic(force = false) {
      if (!world) return;
      // 静态地形按固定高分辨率（44px/格）绘制一次，之后按当前镜头 tile 缩放绘制；放大跟随时也清晰
      const key = `${world.id}|${dpr}|static`;
      if (!force && key === staticKey && staticCanvas) return;
      staticKey = key;
      try {
        staticCanvas = drawStaticMap(world, 44, dpr);
      } catch (err) {
        console.warn('[star-isles] 静态地图绘制失败', err);
        staticCanvas = null;
      }
    }
    function regenerateStars() {
      stars = [];
      const count = Math.round(clamp((W * H) / 11000, 36, 120));
      for (let i = 0; i < count; i += 1) {
        stars.push({
          x: hash2(i, 1, 11) * W,
          y: hash2(i, 2, 23) * H,
          r: 0.6 + hash2(i, 3, 37) * 1.6,
          phase: hash2(i, 4, 41) * TAU,
          speed: 0.4 + hash2(i, 5, 53) * 1.3,
          hue: hash2(i, 6, 67),
        });
      }
    }
    function applyPaletteClass() {
      const pal = world?.palette || MENU_PALETTE;
      root.style.setProperty('--si-accent', pal.accent || '#ffcb6b');
      root.style.setProperty('--si-accent2', pal.accent2 || '#7c5cff');
      root.style.setProperty('--si-deep', pal.deep || '#050416');
      root.dataset.island = world ? world.id : 'menu';
      bgGrad = null;
      vignetteGrad = null;
      staticKey = '';
    }
    function resize() {
      if (destroyed) return;
      const rect = root.getBoundingClientRect();
      W = Math.max(240, Math.round(rect.width || stage.clientWidth || window.innerWidth));
      H = Math.max(240, Math.round(rect.height || stage.clientHeight || window.innerHeight));
      dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      touchMode = detectTouch();
      root.classList.toggle('is-touch', touchMode);
      regenerateStars();
      computeLayout();
      rebuildStatic(true);
      updateHud();
    }
    let resizeObserver = null;
    try {
      resizeObserver = new ResizeObserver(() => resize());
      resizeObserver.observe(root);
    } catch {
      /* ignore */
    }

    /* ---------- 音效 / 粒子 ---------- */
    function spawnParticle(p) {
      if (particles.length > 360) particles.shift();
      particles.push({
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        life: 0.8,
        max: 0.8,
        size: 3,
        color: '#ffcb6b',
        kind: 'dot',
        gravity: 0,
        drag: 1.6,
        rot: Math.random() * TAU,
        vr: (Math.random() - 0.5) * 4,
        ...p,
      });
    }
    function screenOfTile(x, y) {
      return { x: layout.ox + x * layout.tile, y: layout.oy + y * layout.tile };
    }
    function burstAtTile(tx, ty, opts = {}) {
      if (!layout.mapW) return;
      const p = screenOfTile(tx, ty);
      spawnBurst(p.x, p.y, opts);
    }
    function spawnBurst(sx, sy, opts = {}) {
      const colors = Array.isArray(opts.colors) && opts.colors.length ? opts.colors : ['#ffcb6b', '#fff4e6'];
      const count = Math.max(1, Math.round(opts.count ?? 12));
      const speed = Number(opts.speed ?? 120);
      const size = Number(opts.size ?? 4);
      const life = Number(opts.life ?? 0.7);
      const kind = opts.kind || 'spark';
      for (let i = 0; i < count; i += 1) {
        const a = Math.random() * TAU;
        const sp = speed * (0.25 + Math.random() * 0.85);
        spawnParticle({
          x: sx + (Math.random() - 0.5) * size * 1.5,
          y: sy + (Math.random() - 0.5) * size * 1.5,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - (opts.up ?? 0),
          life: life * (0.6 + Math.random() * 0.7),
          max: life * 1.3,
          size: size * (0.55 + Math.random() * 0.9),
          color: colors[Math.floor(Math.random() * colors.length)],
          kind: i % 4 === 0 ? (kind === 'spark' ? 'star' : kind) : kind,
          gravity: Number(opts.gravity ?? 40),
          drag: Number(opts.drag ?? 2.2),
          vr: (Math.random() - 0.5) * 5,
        });
      }
    }
    function sparkRing(sx, sy, color, count = 20, radius = 70, life = 0.9) {
      for (let i = 0; i < count; i += 1) {
        const a = (i / count) * TAU + Math.random() * 0.2;
        const sp = radius * (1.6 + Math.random() * 0.5);
        spawnParticle({
          x: sx + Math.cos(a) * radius * 0.3,
          y: sy + Math.sin(a) * radius * 0.3,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          life: life * (0.7 + Math.random() * 0.5),
          max: life * 1.2,
          size: 3 + Math.random() * 2.5,
          color,
          kind: 'spark',
          gravity: 0,
          drag: 3.2,
        });
      }
    }
    function updateParticles(dt) {
      for (let i = particles.length - 1; i >= 0; i -= 1) {
        const p = particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          particles.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += p.gravity * dt;
        const damp = Math.max(0, 1 - p.drag * dt);
        p.vx *= damp;
        p.vy *= damp;
        p.rot += p.vr * dt;
      }
    }
    function drawParticles() {
      if (!particles.length) return;
      c2d.save();
      for (const p of particles) {
        const k = clamp(p.life / p.max, 0, 1);
        const alpha = Math.min(1, k * 1.8);
        if (p.kind === 'petal') {
          c2d.save();
          c2d.translate(p.x, p.y);
          c2d.rotate(p.rot);
          c2d.globalAlpha = alpha * 0.8;
          c2d.fillStyle = p.color;
          c2d.beginPath();
          c2d.ellipse(0, 0, p.size * 1.5, p.size * 0.7, 0, 0, TAU);
          c2d.fill();
          c2d.restore();
          continue;
        }
        c2d.globalCompositeOperation = 'lighter';
        c2d.globalAlpha = alpha;
        if (p.kind === 'star') {
          starPath(c2d, p.x, p.y, p.size * 1.8, p.size * 0.55, 4, p.rot);
          c2d.fillStyle = p.color;
          c2d.fill();
        } else if (p.kind === 'ring') {
          const rr = p.size + (1 - k) * (p.ring || 30);
          c2d.globalAlpha = alpha * 0.7;
          c2d.strokeStyle = p.color;
          c2d.lineWidth = Math.max(1, p.size * 0.35);
          c2d.beginPath();
          c2d.arc(p.x, p.y, rr, 0, TAU);
          c2d.stroke();
        } else if (p.kind === 'spark') {
          c2d.strokeStyle = p.color;
          c2d.lineWidth = Math.max(1, p.size * 0.55);
          c2d.lineCap = 'round';
          c2d.beginPath();
          c2d.moveTo(p.x, p.y);
          c2d.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
          c2d.stroke();
        } else {
          c2d.fillStyle = p.color;
          c2d.beginPath();
          c2d.arc(p.x, p.y, Math.max(0.6, p.size * (0.4 + k * 0.6)), 0, TAU);
          c2d.fill();
        }
      }
      c2d.restore();
    }
    function updateAmbient(dt) {
      if (!world || !snap || snap.status !== 'playing' || !layout.mapW) return;
      const isl = world;
      const pal = isl.palette;
      const T = layout.tile;
      const rateMap = { fireflies: 8, petals: 6, stardust: 13, fog: 5, embers: 11, aurora: 9 };
      const rate = rateMap[isl.ambient] ?? 8;
      ambientAcc += dt * rate;
      let guard = 0;
      // 粒子只在“地图 ∩ 当前可见区域”里生成（放大跟随时也能看到足量氛围粒子）
      const visX0 = Math.max(layout.ox, 0);
      const visX1 = Math.min(layout.ox + layout.mapW, W);
      const visY0 = Math.max(layout.oy, Math.min(layout.topPad, Math.max(0, H - 40)));
      const visY1 = Math.min(layout.oy + layout.mapH, H);
      const visW = Math.max(1, visX1 - visX0);
      const visH = Math.max(1, visY1 - visY0);
      while (ambientAcc >= 1 && particles.length < 300 && guard < 4) {
        ambientAcc -= 1;
        guard += 1;
        const x = visX0 + Math.random() * visW;
        const y = visY0 + Math.random() * visH;
        switch (isl.ambient) {
          case 'petals':
            spawnParticle({ x, y: visY0 - 10, vx: 14 + Math.random() * 16, vy: 16 + Math.random() * 16, life: 4 + Math.random() * 2, max: 6, size: Math.max(2.2, T * 0.08), color: Math.random() < 0.6 ? pal.petal : '#fff4e6', kind: 'petal', gravity: 2, drag: 0.02 });
            break;
          case 'embers':
            spawnParticle({ x, y, vx: (Math.random() - 0.5) * 22, vy: -16 - Math.random() * 26, life: 2 + Math.random() * 1.6, max: 3.6, size: Math.max(1.4, T * 0.055), color: Math.random() < 0.5 ? pal.accent : '#ffe3ae', kind: 'dot', gravity: -12, drag: 0.3 });
            break;
          case 'stardust':
            spawnParticle({ x, y, vx: (Math.random() - 0.5) * 8, vy: -5 - Math.random() * 8, life: 2.4 + Math.random() * 2, max: 4.4, size: Math.max(1.4, T * 0.055), color: Math.random() < 0.5 ? pal.accent2 : pal.glow, kind: Math.random() < 0.4 ? 'star' : 'dot', gravity: -2, drag: 0.15 });
            break;
          case 'fog':
            spawnParticle({ x, y, vx: 16 + Math.random() * 22, vy: (Math.random() - 0.5) * 8, life: 3.5 + Math.random() * 2, max: 5.5, size: Math.max(2, T * 0.07), color: pal.mist, kind: 'dot', gravity: 0, drag: 0.1 });
            break;
          case 'aurora':
            spawnParticle({ x, y, vx: (Math.random() - 0.5) * 8, vy: -8 - Math.random() * 12, life: 2.4 + Math.random() * 2, max: 4.5, size: Math.max(1.4, T * 0.06), color: Math.random() < 0.5 ? pal.accent : pal.accent2, kind: Math.random() < 0.5 ? 'star' : 'dot', gravity: -2, drag: 0.2 });
            break;
          case 'fireflies':
          default:
            spawnParticle({ x, y, vx: (Math.random() - 0.5) * 10, vy: -4 - Math.random() * 8, life: 2.6 + Math.random() * 2, max: 4.6, size: Math.max(1.2, T * 0.05), color: Math.random() < 0.55 ? pal.glow : pal.accent, kind: 'dot', gravity: -1, drag: 0.2 });
            break;
        }
      }
      // 信标点亮后的持续星光
      if (snap.beacon?.lit) {
        beaconSparkAcc += dt * 16;
        let n = 0;
        while (beaconSparkAcc >= 1 && n < 3) {
          beaconSparkAcc -= 1;
          n += 1;
          const b = isl.beacon;
          const base = screenOfTile(b.x, b.y);
          const a = Math.random() * TAU;
          const rr = T * (0.3 + Math.random() * 1.2);
          spawnParticle({ x: base.x + Math.cos(a) * rr, y: base.y + Math.sin(a) * rr * 0.5, vx: (Math.random() - 0.5) * 30, vy: -40 - Math.random() * 70, life: 1.4 + Math.random() * 1.2, max: 2.6, size: Math.max(1.5, T * 0.07), color: Math.random() < 0.5 ? pal.glow : pal.accent, kind: Math.random() < 0.5 ? 'star' : 'dot', gravity: -20, drag: 0.5 });
        }
      }
      // 共鸣星桥上的星光
      if (snap.bridge?.active && isl.bridgeTiles.length) {
        bridgeSparkAcc += dt * 10;
        let n = 0;
        while (bridgeSparkAcc >= 1 && n < 2) {
          bridgeSparkAcc -= 1;
          n += 1;
          const bt = isl.bridgeTiles[Math.floor(Math.random() * isl.bridgeTiles.length)];
          const p = screenOfTile(bt.x, bt.y);
          spawnParticle({ x: p.x + (Math.random() - 0.5) * T * 0.8, y: p.y + (Math.random() - 0.5) * T * 0.5, vx: (Math.random() - 0.5) * 14, vy: -18 - Math.random() * 24, life: 0.8 + Math.random() * 0.8, max: 1.6, size: Math.max(1.2, T * 0.05), color: Math.random() < 0.5 ? pal.accent2 : pal.glow, kind: 'star', gravity: -10, drag: 0.6 });
        }
      }
    }

    /* ---------- 移动输入 ---------- */
    function canControl() {
      return Boolean(snap && snap.status === 'playing' && !over && !snap.islandCleared);
    }
    function keyboardVector() {
      let x = 0;
      let y = 0;
      if (keyState.left) x -= 1;
      if (keyState.right) x += 1;
      if (keyState.up) y -= 1;
      if (keyState.down) y += 1;
      return { x, y };
    }
    function currentMoveVector() {
      const kb = keyboardVector();
      if (Math.abs(kb.x) + Math.abs(kb.y) > 0) {
        const len = Math.hypot(kb.x, kb.y) || 1;
        return { x: kb.x / len, y: kb.y / len };
      }
      if (stickState.active) return { x: stickState.x, y: stickState.y };
      return { x: 0, y: 0 };
    }
    function flushMove(now, force = false) {
      if (!canControl()) {
        if (lastSentMove.sent && (lastSentMove.x !== 0 || lastSentMove.y !== 0)) {
          sendInput({ type: 'move', x: 0, y: 0 });
          lastSentMove.x = 0;
          lastSentMove.y = 0;
          lastSentMove.sent = true;
        }
        return;
      }
      const v = currentMoveVector();
      const qx = Math.round(v.x * 100) / 100;
      const qy = Math.round(v.y * 100) / 100;
      const changed = !lastSentMove.sent || Math.abs(qx - lastSentMove.x) > 0.02 || Math.abs(qy - lastSentMove.y) > 0.02;
      const nonZero = qx !== 0 || qy !== 0;
      if (changed || (nonZero && now - lastSentMove.at > 85) || force) {
        sendInput({ type: 'move', x: qx, y: qy });
        lastSentMove.x = qx;
        lastSentMove.y = qy;
        lastSentMove.at = now;
        lastSentMove.sent = true;
      }
    }
    function resetInputs() {
      keyState.up = false;
      keyState.down = false;
      keyState.left = false;
      keyState.right = false;
      stickState.active = false;
      stickState.pointerId = null;
      stickState.x = 0;
      stickState.y = 0;
      if (el.knob) el.knob.style.transform = 'translate(0px, 0px)';
      lastSentMove.sent = false;
      lastSentMove.x = 0;
      lastSentMove.y = 0;
    }
    function triggerInteract() {
      if (!snap || snap.status !== 'playing' || over) return;
      sendInput({ type: 'interact' });
      if (el.act) {
        el.act.classList.remove('is-pressed');
        void el.act.offsetWidth;
        el.act.classList.add('is-pressed');
      }
    }
    function triggerSkill() {
      if (!snap || snap.status !== 'playing' || over) return;
      sendInput({ type: 'skill' });
      if (el.skill) {
        el.skill.classList.remove('is-pressed');
        void el.skill.offsetWidth;
        el.skill.classList.add('is-pressed');
      }
    }

    const MOVE_CODES = {
      ArrowUp: 'up', KeyW: 'up', KeyZ: 'up',
      ArrowDown: 'down', KeyS: 'down',
      ArrowLeft: 'left', KeyA: 'left', KeyQ: 'left',
      ArrowRight: 'right', KeyD: 'right',
    };
    function isTypingTarget(target) {
      if (!(target instanceof Element)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    }
    function onKeyDown(event) {
      if (event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      const can = canControl();
      if (!can) return;
      const dir = MOVE_CODES[event.code];
      if (dir) {
        if (!keyState[dir]) hideIntro();
        keyState[dir] = true;
        event.preventDefault();
        flushMove(performance.now(), true);
        return;
      }
      if (event.code === 'KeyE' || event.code === 'Space' || event.code === 'Enter') {
        if (event.code === 'Enter' && event.target instanceof Element && event.target.closest('button')) return;
        event.preventDefault();
        if (!event.repeat) {
          hideIntro();
          triggerInteract();
          flushMove(performance.now(), true);
        }
        return;
      }
      if (event.code === 'ShiftLeft' || event.code === 'ShiftRight' || event.code === 'KeyF') {
        event.preventDefault();
        if (!event.repeat) {
          hideIntro();
          triggerSkill();
          flushMove(performance.now(), true);
        }
      }
    }
    function onKeyUp(event) {
      const dir = MOVE_CODES[event.code];
      if (!dir) return;
      if (keyState[dir]) {
        keyState[dir] = false;
        if (canControl()) event.preventDefault();
        flushMove(performance.now(), true);
      }
    }
    function onWindowBlur() {
      const had = keyState.up || keyState.down || keyState.left || keyState.right || stickState.active;
      resetInputs();
      if (had) flushMove(performance.now(), true);
    }
    function onVisibility() {
      if (document.hidden) onWindowBlur();
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibility);

    /* ---------- 触屏摇杆 / 互动按钮 ---------- */
    function updateStickFromEvent(event) {
      const dx = event.clientX - stickState.cx;
      const dy = event.clientY - stickState.cy;
      const len = Math.hypot(dx, dy);
      const max = stickState.radius;
      const clamped = Math.min(1, len / max);
      const nx = len > 0.001 ? dx / len : 0;
      const ny = len > 0.001 ? dy / len : 0;
      stickState.x = Math.round(nx * clamped * 100) / 100;
      stickState.y = Math.round(ny * clamped * 100) / 100;
      if (el.knob) el.knob.style.transform = `translate(${nx * clamped * max}px, ${ny * clamped * max}px)`;
      flushMove(performance.now(), true);
    }
    function onStickDown(event) {
      if (!canControl()) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      hideIntro();
      try {
        el.stick.setPointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
      const rect = el.stick.getBoundingClientRect();
      stickState.active = true;
      stickState.pointerId = event.pointerId;
      stickState.cx = rect.left + rect.width / 2;
      stickState.cy = rect.top + rect.height / 2;
      stickState.radius = Math.max(20, rect.width * 0.31);
      el.stick.classList.add('is-active');
      updateStickFromEvent(event);
    }
    function onStickMove(event) {
      if (!stickState.active || event.pointerId !== stickState.pointerId) return;
      event.preventDefault();
      updateStickFromEvent(event);
    }
    function endStick(event) {
      if (!stickState.active || (event && event.pointerId !== stickState.pointerId)) return;
      stickState.active = false;
      stickState.pointerId = null;
      stickState.x = 0;
      stickState.y = 0;
      if (el.knob) el.knob.style.transform = 'translate(0px, 0px)';
      if (el.stick) el.stick.classList.remove('is-active');
      flushMove(performance.now(), true);
    }
    if (el.stick) {
      el.stick.addEventListener('pointerdown', onStickDown);
      el.stick.addEventListener('pointermove', onStickMove);
      el.stick.addEventListener('pointerup', endStick);
      el.stick.addEventListener('pointercancel', endStick);
      el.stick.addEventListener('lostpointercapture', endStick);
      el.stick.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    function onActDown(event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      if (!canControl()) return;
      hideIntro();
      triggerInteract();
      flushMove(performance.now(), true);
    }
    if (el.act) {
      el.act.addEventListener('pointerdown', onActDown);
      el.act.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    // Season 2：星灵技能按钮（触屏）；桌面 Shift / F
    function onSkillDown(event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (!canControl()) return;
      hideIntro();
      triggerSkill();
    }
    if (el.skill) {
      el.skill.addEventListener('pointerdown', onSkillDown);
      el.skill.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    // 竖屏触屏：全图 / 放大跟随 镜头切换（默认全图，点击后镜头跟着两位旅人，并始终保持两人都在画面内）
    function onCamClick(event) {
      event.preventDefault();
      event.stopPropagation();
      if (!canControl() || !zoomable) return;
      zoomMode = !zoomMode;
      syncZoomUi();
      playSfx('ui-click', { gain: 0.3 });
      if (event.currentTarget instanceof HTMLElement) event.currentTarget.blur();
    }
    if (el.cam) el.cam.addEventListener('click', onCamClick);
    const onCanvasDown = (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      hideIntro();
    };
    canvas.addEventListener('pointerdown', onCanvasDown);
    const onIntroGo = (event) => {
      event.preventDefault();
      event.stopPropagation();
      hideIntro();
      if (event.currentTarget instanceof HTMLElement) event.currentTarget.blur();
    };
    if (el.introGo) el.introGo.addEventListener('click', onIntroGo);
    if (el.intro) {
      el.intro.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Element && event.target.closest('button')) return;
        hideIntro();
      });
    }

    /* ---------- HUD / 目标提示 ---------- */
    const hudCache = { island: '', star: '', memo: '', shard: '', rank: '', chain: '', skill: '', trial: '', obj: '', tag: '', pips: '', cleared: -1 };
    function objectiveText(s) {
      if (!world || !s || s.status !== 'playing') return '选一个存档位，和搭档一起出发。';
      const isl = world;
      const gate = (g) => s.gates && s.gates[g] && s.gates[g].open === true;
      const armed = Array.isArray(s.beacon?.armed) ? s.beacon.armed : [false, false];
      const armedCount = (armed[0] ? 1 : 0) + (armed[1] ? 1 : 0);
      let text = '';
      switch (isl.id) {
        case 'tide-lantern':
          text = gate('A') ? '穿过星门，到岛心与搭档一起点亮信标' : '两人同时踩住两块星纹踏板，星门就会亮起';
          break;
        case 'wind-meadow': {
          const a = gate('A');
          const b = gate('B');
          if (!a && !b) text = '轮流踩住星纹板：先让搭档过第一道星门，再换位';
          else if (a && !b) text = '第一道门已亮 · 再帮搭档过第二道星门';
          else if (!a && b) text = '第二道门已亮 · 换位替搭档撑住第一道门';
          else text = '两道星门都亮了，一起到草甸深处点亮信标';
          break;
        }
        case 'mirror-lake': {
          const br = s.bridge || { active: false, dist: 0, radius: 6 };
          text = br.active
            ? `星桥已亮 · 保持步调一致（共鸣 ${num(br.dist).toFixed(1)} / ${num(br.radius).toFixed(1)}）`
            : `靠近搭档，星桥才会亮起（当前 ${num(br.dist).toFixed(1)} / ${num(br.radius).toFixed(1)}）`;
          break;
        }
        case 'fogsea-light': {
          const lanterns = Array.isArray(s.lanterns) ? s.lanterns : [];
          const lit = lanterns.filter((l) => l && l.lit);
          if (gate('G') || (lanterns.length > 0 && lanterns.every((l) => l && l.lit))) text = '雾门已开，到灯塔下和搭档一起点亮信标';
          else if (lit.length === 1) text = `一盏雾灯亮着 · 还剩 ${Math.max(0, Math.ceil(num(lit[0].remain) / 1000))} 秒，快去点亮另一盏！`;
          else text = '分头点亮两座雾灯（14 秒内都亮着），雾门才会出现';
          break;
        }
        case 'ember-canyon':
          text = gate('X') ? '星烬之门已开，绕过熔火去峡谷另一头点亮信标' : 'P1 站珊瑚星印、P2 站电青星印，同时站定片刻';
          break;
        case 'astral-summit':
          if (!gate('A')) text = '先同时踩亮两块星纹踏板，打开第一道星门';
          else if (!gate('X')) text = 'P1 站珊瑚星印、P2 站电青星印，同时站定片刻';
          else text = '两人一起靠近信标，各按一次互动，点亮终章';
          break;
        case 'starweave-sanctum': {
          const tr = s.trial || {};
          const total = Math.max(1, num(tr.total, 3));
          if (tr.done) {
            text = gate('H') ? '试炼之门已开 · 两人一起到天穹尽头点亮信标' : '试炼已完成 · 穿过试炼之门去点亮信标';
          } else if (tr.active) {
            text = `守护者试炼进行中 · 一起点亮第 ${Math.min(total, num(tr.node, 0) + 1)}/${total} 枚星辉 · 别让星链断开！`;
          } else if (num(tr.retry, 0) > 0) {
            text = `试炼中断了 · 稍等 ${Math.ceil(num(tr.retry, 0) / 1000)} 秒，离开 u / v 印记再重新踩上`;
          } else {
            text = 'P1 站 u 印记、P2 站 v 印记（相距 ≤3 格保持星链）→ 守护者试炼开始';
          }
          break;
        }
        default:
          text = isl.hint || isl.goal || '';
      }
      if (!s.islandCleared && isl.beacon && Array.isArray(s.players)) {
        const near = s.players.map((p) => {
          const px = num(p?.x, -99);
          const py = num(p?.y, -99);
          return Math.hypot(px - isl.beacon.x, py - isl.beacon.y) <= BEACON_RADIUS - 0.02;
        });
        if (near[0] && near[1]) {
          if (armedCount === 1) text = '信标已就位 1/2 · 另一位也按一次互动';
          else if (armedCount === 0) text = '两位旅人都在信标旁 · 各按一次互动点亮它';
        } else if (armedCount === 1) {
          text = '信标已就位 1/2 · 等搭档也靠近信标按一次互动';
        } else if (near[0] || near[1]) {
          text = '已靠近信标 · 等搭档也过来，两人各按一次互动';
        }
      }
      return text;
    }
    function updateHud() {
      if (!el.hud) return;
      if (!snap || snap.status !== 'playing' || !world) return;
      const isl = world;
      const noKey = `${isl.id}`;
      if (hudCache.island !== noKey) {
        hudCache.island = noKey;
        hudCache.cleared = -1;
        if (isl.isFinale || isl.trial?.enabled) {
          setText(el.islandNo, 'FINALE 07 · 终章试炼');
          setText(el.islandName, isl.name);
          setText(el.islandEn, isl.en || '');
          if (el.pips) el.pips.classList.add('is-finale');
        } else {
          setText(el.islandNo, `ISLE 0${isl.no} · 第 ${isl.no} 座`);
          setText(el.islandName, isl.name);
          setText(el.islandEn, isl.en || '');
          if (el.pips) el.pips.classList.remove('is-finale');
        }
      }
      const starGot = Array.isArray(snap.got?.star) ? snap.got.star.length : 0;
      const memoGot = Array.isArray(snap.got?.memo) ? snap.got.memo.length : 0;
      const shardGot = Array.isArray(snap.got?.shard) ? snap.got.shard.length : 0;
      const starTxt = `${starGot}/${isl.stars.length}`;
      const memoTxt = `${memoGot}/${isl.memos.length}`;
      const shardTxt = `${shardGot}/${(isl.shards || []).length}`;
      if (hudCache.star !== starTxt) {
        hudCache.star = starTxt;
        setText(el.starCount, starTxt);
      }
      if (hudCache.memo !== memoTxt) {
        hudCache.memo = memoTxt;
        setText(el.memoCount, memoTxt);
      }
      if (hudCache.shard !== shardTxt) {
        hudCache.shard = shardTxt;
        setText(el.shardCount, shardTxt);
      }
      const ratingBest = clamp(Math.round(num(snap.rating, 0)), 0, 3);
      const ratingTxt = `${'★'.repeat(ratingBest)}${'☆'.repeat(3 - ratingBest)}`;
      if (hudCache.rank !== ratingTxt) {
        hudCache.rank = ratingTxt;
        setText(el.rank, ratingTxt);
      }
      // 星链
      const chainOn = snap.chain && snap.chain.active === true;
      const chainTxt = chainOn ? `已连成 ${num(snap.chain?.dist, 0).toFixed(1)}/${num(snap.chain?.radius, 3).toFixed(0)}` : '断开';
      if (hudCache.chain !== chainTxt) {
        hudCache.chain = chainTxt;
        setText(el.chainText, chainTxt);
        if (el.chipChain) el.chipChain.classList.toggle('is-on', chainOn);
      }
      const clearedNow = clamp(num(snap.cleared, 0), 0, 6);
      if (hudCache.cleared !== clearedNow || hudCache.pips !== isl.id) {
        hudCache.cleared = clearedNow;
        hudCache.pips = isl.id;
        if (el.pips) {
          let html = '';
          for (let i = 0; i < worlds.length; i += 1) {
            const isDone = i < clearedNow;
            const isHere = i === isl.index;
            const isFin = i === 6;
            html += `<span class="si-pip${isDone ? ' is-done' : ''}${isHere ? ' is-here' : ''}${isFin ? ' is-finale' : ''}" title="${isFin ? '终章试炼' : `第 ${i + 1} 座`}"></span>`;
          }
          el.pips.innerHTML = html;
        }
      }
      // 星灵技能（P1 冲刺 / P2 护盾）
      const sk = Array.isArray(snap.skill) ? snap.skill[mySlot] : null;
      const skillName = mySlot === 0 ? '星灵·冲刺' : '星灵·护盾';
      if (sk && el.skill) {
        const cdSec = Math.max(0, Math.ceil(num(sk.cd, 0) / 1000));
        const pct = sk.cdMax > 0 ? clamp(num(sk.cd, 0) / sk.cdMax, 0, 1) : 0;
        const label = sk.ready ? skillName : `${skillName} ${cdSec}s`;
        if (hudCache.skill !== label) {
          hudCache.skill = label;
          if (el.skillLabel) setText(el.skillLabel, label);
          el.skill.classList.toggle('is-ready', sk.ready === true);
          el.skill.classList.toggle('is-active', sk.active === true);
          el.skill.setAttribute('aria-label', `${skillName}${sk.ready ? ' · 就绪' : ` · 冷却 ${cdSec} 秒`}`);
        }
        if (el.skillRing) el.skillRing.style.setProperty('--cd', String(Math.round((1 - pct) * 100)));
        el.skill.dataset.cd = String(cdSec);
        el.skill.dataset.ready = sk.ready ? '1' : '0';
      }
      // 守护者试炼面板（终章岛）
      const isTrialIsland = Boolean(isl.trial && isl.trial.enabled);
      const tr = snap.trial || null;
      if (el.trial) {
        if (isTrialIsland && tr) {
          if (el.trial.hidden) el.trial.hidden = false;
          const total = Math.max(1, num(tr.total, 3));
          const node = clamp(num(tr.node, 0), 0, total);
          const lit = Array.isArray(tr.nodes) ? tr.nodes : [];
          let title = '站上 u / v 印记，启动试炼';
          let sub = `相距 ≤3 格保持星链 · 点亮 ${total} 枚星辉 · ${Math.round(num(tr.ms, 12000) / 1000)} 秒`;
          if (tr.done) {
            title = '试炼完成 · 织星兽让开了路';
            sub = '穿过试炼之门，去天穹尽头点亮信标';
          } else if (tr.active) {
            title = `点亮第 ${Math.min(total, node + 1)} 枚星辉`;
            sub = `剩余 ${Math.ceil(num(tr.remain, 0) / 1000)} 秒 · 别让星链断开（两人一起踩进光点）`;
          } else if (num(tr.retry, 0) > 0) {
            title = '星链断了 / 超时了';
            sub = `${Math.ceil(num(tr.retry, 0) / 1000)} 秒后离开 u / v 再重新踩上`;
          }
          const key = `${title}|${sub}|${lit.map((v) => (v ? 1 : 0)).join('')}|${tr.active ? node : 9}|${tr.done ? 1 : 0}`;
          if (hudCache.trial !== key) {
            hudCache.trial = key;
            setText(el.trialTitle, title);
            setText(el.trialSub, sub);
            if (el.trialStars) {
              let html = '';
              for (let i = 0; i < total; i += 1) {
                const on = lit[i] === true;
                const now = tr.active && i === node;
                html += `<span class="si-trial__star${on ? ' is-lit' : ''}${now ? ' is-now' : ''}">✦</span>`;
              }
              el.trialStars.innerHTML = html;
            }
          }
          el.trial.classList.toggle('is-active', tr.active === true);
          el.trial.classList.toggle('is-done', tr.done === true);
        } else if (!el.trial.hidden) {
          el.trial.hidden = true;
        }
      }
      const obj = objectiveText(snap);
      if (hudCache.obj !== obj) {
        hudCache.obj = obj;
        setText(el.objectiveText, obj);
      }
      const tag = snap.islandCleared ? '完成' : '目标';
      if (hudCache.tag !== tag) {
        hudCache.tag = tag;
        setText(el.objectiveTag, tag);
      }
    }
    function refreshActButton() {
      if (!el.act) return;
      let ready = false;
      if (snap && snap.status === 'playing' && !snap.islandCleared && world && snap.players) {
        const p = snap.players[mySlot];
        if (p) {
          const px = num(p.x, -99);
          const py = num(p.y, -99);
          if (world.beacon && Math.hypot(px - world.beacon.x, py - world.beacon.y) <= BEACON_RADIUS) ready = true;
          if (world.lanternList.length && Array.isArray(snap.lanterns)) {
            world.lanternList.forEach((l, i) => {
              const ls = snap.lanterns[i];
              if (ls && !ls.lit && !snap.lanterns.every((x) => x && x.lit) && Math.hypot(px - l.x, py - l.y) <= LANTERN_RADIUS) ready = true;
            });
          }
        }
      }
      if (el.act.classList.contains('is-ready') !== ready) el.act.classList.toggle('is-ready', ready);
    }

    /* ---------- 服务端状态 / 事件 ---------- */
    function syncWorldFor(islandIndex, force = false) {
      const idx = clamp(Math.round(num(islandIndex, 0)), 0, worlds.length - 1);
      const nextWorld = worlds[idx];
      if (!nextWorld) return;
      const changed = force || !world || world.index !== idx || activeIsland !== idx;
      if (!changed) return;
      activeIsland = idx;
      world = nextWorld;
      applyPaletteClass();
      computeLayout();
      rebuildStatic(true);
      collected.star = new Set(Array.isArray(snap?.got?.star) ? snap.got.star : []);
      collected.memo = new Set(Array.isArray(snap?.got?.memo) ? snap.got.memo : []);
      smooth[0].init = false;
      smooth[1].init = false;
      hudCache.island = '';
      hudCache.cleared = -1;
      hudCache.pips = '';
      hudCache.obj = '';
      hudCache.star = '';
      hudCache.memo = '';
      hudCache.shard = '';
      hudCache.rank = '';
      hudCache.chain = '';
      hudCache.skill = '';
      hudCache.trial = '';
      if (Array.isArray(snap?.players)) {
        for (const p of snap.players) {
          const slot = Number(p?.slot) === 1 ? 1 : 0;
          smooth[slot].x = num(p.x, world.spawns[slot]?.x ?? 0);
          smooth[slot].y = num(p.y, world.spawns[slot]?.y ?? 0);
          smooth[slot].init = true;
        }
      }
      if (el.intro && introShownFor !== idx) showIntro(idx);
    }

    function onState(next) {
      if (destroyed || !next || typeof next !== 'object') return;
      const prevStatus = snap && snap.status;
      snap = next;
      const isMenu = next.status === 'menu';
      if (isMenu) {
        if (!menuVisible) {
          menuVisible = true;
          root.classList.add('is-menu');
          hideIntro();
          hideLore();
          hideBanner();
          hideToast();
          resetInputs();
          over = false;
          result = null;
          introShownFor = -1;
        }
      } else if (next.status === 'playing') {
        if (menuVisible || prevStatus === 'menu') {
          menuVisible = false;
          root.classList.remove('is-menu');
          resetInputs();
          over = false;
          result = null;
          hideToast();
        }
        const idx = clamp(Math.round(num(next.island, 0)), 0, worlds.length - 1);
        syncWorldFor(idx);
        if (Array.isArray(next.got?.star)) collected.star = new Set(next.got.star);
        if (Array.isArray(next.got?.memo)) collected.memo = new Set(next.got.memo);
        if (introShownFor !== idx) showIntro(idx);
      }
      // 存档菜单只在数据变化时刷新，避免每帧重建按钮
      const safeSave = normalizeSave(next.save, next.status);
      const saveKey = JSON.stringify(safeSave);
      if (safeSave.status === 'menu' && menuVisible === false) {
        menuVisible = true;
        root.classList.add('is-menu');
      }
      if (saveKey !== lastSaveKey || !lastSave) {
        lastSaveKey = saveKey;
        lastSave = safeSave;
        try {
          saveMenu.update(safeSave);
          if (safeSave.status === 'menu') ensureTrialEntry();
        } catch (err) {
          console.warn('[star-isles] 存档菜单更新失败', err);
        }
      }
      updateHud();
      flushMove(performance.now(), true);
    }

    function handleEvent(evt) {
      if (destroyed || !evt || typeof evt.type !== 'string') return;
      const pal = world?.palette || MENU_PALETTE;
      switch (evt.type) {
        case 'island-enter': {
          const idx = clamp(Math.round(num(evt.island, 0)), 0, worlds.length - 1);
          over = false;
          result = null;
          syncWorldFor(idx, true);
          hideBanner();
          hideLore();
          hideToast();
          clearParticles();
          shake.t = 0;
          flash.a = 0;
          showIntro(idx);
          playSfx('ui-open', { gain: 0.42 });
          playSfx('whoosh', { gain: 0.3, delay: 0.06 });
          break;
        }
        case 'collect': {
          const idx = clamp(Math.round(num(evt.island, activeIsland)), 0, worlds.length - 1);
          const isl = worlds[idx];
          if (!isl) break;
          const slot = evt.slot === 1 ? 1 : 0;
          const list = evt.kind === 'memory' ? isl.memos : evt.kind === 'shard' ? isl.shards || [] : isl.stars;
          const item = list.find((it) => it.id === Number(evt.id));
          if (evt.kind === 'memory') {
            if (item) burstAtTile(item.x, item.y, { colors: [pal.accent2, '#ffffff', pal.glow, pal.petal], count: 26, speed: 150, size: Math.max(3, layout.tile * 0.11), life: 0.95, up: 24 });
            const spawn = isl.spawns[slot];
            if (item && spawn && layout.mapW) {
              // 从拾取者到拾取点的小星线
              const a = screenOfTile(smoothedTilePos(slot).x, smoothedTilePos(slot).y);
              const b = screenOfTile(item.x, item.y);
              for (let i = 0; i < 5; i += 1) {
                const t = i / 5;
                spawnParticle({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), vx: (Math.random() - 0.5) * 20, vy: -20 - Math.random() * 20, life: 0.5 + Math.random() * 0.3, max: 0.8, size: Math.max(1.6, layout.tile * 0.06), color: pal.accent2, kind: 'dot', gravity: -10, drag: 0.8 });
              }
            }
            playSfx('perfect', { gain: 0.5 });
            playSfx('powerup', { gain: 0.22, rate: 1.12, delay: 0.08 });
            const lore = isl.lore?.[Number(evt.id)] || '';
            if (lore) showLore(Number(evt.id), lore);
            if (el.chipMemo) {
              el.chipMemo.classList.remove('is-pop');
              void el.chipMemo.offsetWidth;
              el.chipMemo.classList.add('is-pop');
            }
          } else if (evt.kind === 'shard') {
            // 隐藏星图碎片：金色星图 + 解锁提示
            if (item) {
              burstAtTile(item.x, item.y, { colors: ['#fff1c4', pal.accent, pal.accent2, '#ffffff'], count: 24, speed: 150, size: Math.max(2.6, layout.tile * 0.09), life: 0.9, up: 26 });
              if (layout.mapW) sparkRing(screenOfTile(item.x, item.y).x, screenOfTile(item.x, item.y).y, pal.accent, 12, Math.max(20, layout.tile * 1.1), 0.8);
            }
            playSfx('powerup', { gain: 0.55, rate: 1.18 });
            playSfx('perfect', { gain: 0.28, delay: 0.08 });
            showToast(`隐藏星图碎片 ${Number(evt.total) || 1}/${Number(evt.max) || 8} · 探索度上升`, 'good', 1900);
            if (el.chipShard) {
              el.chipShard.classList.remove('is-pop');
              void el.chipShard.offsetWidth;
              el.chipShard.classList.add('is-pop');
            }
          } else {
            if (item) burstAtTile(item.x, item.y, { colors: [pal.accent, pal.glow, '#ffffff'], count: 12, speed: 105, size: Math.max(2.4, layout.tile * 0.08), life: 0.65, up: 16 });
            playSfx('tick', { gain: 0.34, rate: 0.96 + (Number(evt.id) % 5) * 0.055 + slot * 0.02 });
            if (el.chipStar) {
              el.chipStar.classList.remove('is-pop');
              void el.chipStar.offsetWidth;
              el.chipStar.classList.add('is-pop');
            }
          }
          break;
        }
        case 'gate-open': {
          const isl = world;
          if (!isl) break;
          const gate = isl.gateMap[evt.gate];
          if (gate) {
            for (const t of gate.tiles) burstAtTile(t.tx + 0.5, t.ty + 0.5, { colors: [pal.accent, pal.glow, pal.accent2], count: 12, speed: 130, size: Math.max(2.6, layout.tile * 0.085), life: 0.8, up: 20 });
          }
          playSfx('powerup', { gain: 0.52 });
          if (evt.gate === 'G') showToast('雾门在雾里亮起来了', 'good');
          else if (evt.gate === 'X') showToast('星印共鸣 · 星门打开了', 'good');
          else if (evt.gate === 'H') showToast('试炼之门为你们打开了', 'good', 2200);
          else showToast('星门打开了', 'good');
          break;
        }
        case 'gate-close': {
          playSfx('whoosh', { gain: 0.2, rate: 0.78 });
          break;
        }
        case 'bridge': {
          const nowMs = performance.now();
          if (evt.active) {
            if (nowMs - lastBridgeSfx > 500) {
              lastBridgeSfx = nowMs;
              playSfx('whoosh', { gain: 0.3, rate: 1.15 });
            }
            if (nowMs - lastBridgeToast > 1600) {
              lastBridgeToast = nowMs;
              showToast('共鸣星桥亮起来了', 'good', 1400);
            }
          } else {
            if (nowMs - lastBridgeSfx > 500) {
              lastBridgeSfx = nowMs;
              playSfx('ui-error', { gain: 0.22, rate: 0.82 });
            }
            if (nowMs - lastBridgeToast > 1600) {
              lastBridgeToast = nowMs;
              showToast('星桥暗了，靠近搭档让共鸣继续', 'warn', 1500);
            }
          }
          break;
        }
        case 'lantern-lit': {
          const idx = Number(evt.index) || 0;
          const l = world?.lanternList?.[idx];
          if (l) burstAtTile(l.x, l.y, { colors: [pal.accent, pal.glow, '#ffffff'], count: 18, speed: 120, size: Math.max(2.6, layout.tile * 0.085), life: 0.9, up: 26 });
          playSfx('spawn', { gain: 0.46 });
          const secs = Math.round(num(evt.windowMs, 14000) / 1000);
          showToast(`雾灯亮了 · ${secs} 秒内点亮另一盏`, 'info', 1800);
          break;
        }
        case 'lantern-fade': {
          playSfx('fail', { gain: 0.34 });
          showToast('雾灯熄灭了，重新点亮吧', 'warn');
          break;
        }
        case 'beacon-arm': {
          if (evt.armed) {
            playSfx('ui-ready', { gain: 0.36 });
            if (evt.waiting) showToast('已就位 · 等搭档也靠近信标按互动', 'info', 1800);
          } else {
            playSfx('ui-unready', { gain: 0.24 });
          }
          break;
        }
        case 'beacon-lit': {
          const isl = world;
          const final = evt.final === true || activeIsland === 5;
          const isFinale = evt.trial === true || Boolean(isl?.isFinale);
          if (isl) {
            const p = screenOfTile(isl.beacon.x, isl.beacon.y);
            sparkRing(p.x, p.y, pal.accent, 22, layout.tile * 1.8, 1.1);
            sparkRing(p.x, p.y, pal.accent2, 14, layout.tile * 1.2, 0.9);
            spawnBurst(p.x, p.y, { colors: [pal.glow, pal.accent, pal.accent2, '#ffffff'], count: 46, speed: layout.tile * 9, size: Math.max(3, layout.tile * 0.11), life: 1.3, up: 70, gravity: -30, drag: 1.6 });
            flash.a = 0.45;
            flash.color = pal.glow || '#ffe3ae';
            flash.decay = 1.4;
            showBanner({
              kicker: final ? 'ASTREA ALL CLEAR · 六岛终章' : isFinale ? 'ASTRAL WEAVE · 终章试炼' : 'BEACON LIT · 信标点亮',
              title: final ? '星屿全通' : isFinale ? '星链天穹 · 试炼完成' : `${isl.name} · 信标点亮`,
              sub: final ? '六座星屿的光，连成了你们的航路' : isFinale ? '星链没断，天穹为你们亮起' : '星海又亮起一座岛',
              ms: 2100,
            });
          }
          playSfx('perfect', { gain: 0.58 });
          playSfx('combo', { gain: 0.42, delay: 0.16 });
          break;
        }
        case 'hazard': {
          const slot = evt.slot === 1 ? 1 : 0;
          const sp = smoothedTilePos(slot);
          if (layout.mapW) {
            const p = screenOfTile(sp.x, sp.y);
            spawnBurst(p.x, p.y, { colors: ['#ff7a4c', '#ffd27a', '#ffffff'], count: 18, speed: layout.tile * 5, size: Math.max(2.6, layout.tile * 0.085), life: 0.7, up: 30 });
          }
          shake.t = 0.32;
          shake.dur = 0.32;
          shake.mag = Math.max(4, layout.tile * 0.35);
          flash.a = 0.22;
          flash.color = world?.style === 'ember' ? '#ff7a3c' : '#b07cff';
          flash.decay = 2.2;
          playSfx('hit', { gain: 0.5 });
          const nowMs = performance.now();
          if (nowMs - lastHazardToast > 1400) {
            lastHazardToast = nowMs;
            const msg = world?.style === 'ember' ? '熔火太烫了！被送回了起点' : world?.style === 'fog' ? '暗潮把旅人卷回了起点' : '星蚀暗潮把旅人送回了起点';
            showToast(msg, 'warn', 1600);
          }
          break;
        }
        case 'island-clear': {
          // 结算由 App 负责；这里只让舞台继续播放点亮后的演出
          break;
        }
        /* ---------- Season 2：星链 / 星灵技能 / 守护者试炼 ---------- */
        case 'skill': {
          const slot = evt.slot === 1 ? 1 : 0;
          const sp = smoothedTilePos(slot);
          if (layout.mapW) {
            const p = screenOfTile(sp.x, sp.y);
            if (evt.kind === 'dash') {
              spawnBurst(p.x, p.y, { colors: [pal.accent, pal.glow, '#ffffff'], count: 20, speed: layout.tile * 9, size: Math.max(2.6, layout.tile * 0.09), life: 0.6, up: 10, gravity: 0 });
              playSfx('dash', { gain: 0.5, rate: 1.12 });
            } else {
              sparkRing(p.x, p.y, pal.accent2, 16, layout.tile * 1.9, 0.8);
              spawnBurst(p.x, p.y, { colors: [pal.accent2, '#ffffff', pal.accent], count: 14, speed: layout.tile * 6, size: Math.max(2.2, layout.tile * 0.075), life: 0.7, up: 26 });
              playSfx('powerup', { gain: 0.5, rate: 1.2 });
            }
          }
          showToast(evt.kind === 'dash' ? '星灵·流光冲刺！' : '星灵·辉光护盾 · 4 秒内护住身边的搭档', 'info', 1400);
          break;
        }
        case 'dash-end': {
          break;
        }
        case 'ward-end': {
          playSfx('ui-unready', { gain: 0.22 });
          break;
        }
        case 'trial-start': {
          const p = screenOfTile(num(evt.x, world?.altar?.x ?? 0), num(evt.y, world?.altar?.y ?? 0));
          flash.a = 0.3;
          flash.color = pal.accent2;
          flash.decay = 2.2;
          shake.t = 0.3;
          shake.dur = 0.3;
          shake.mag = Math.max(4, layout.tile * 0.32);
          sparkRing(p.x, p.y, pal.accent, 22, layout.tile * 2.2, 1.1);
          playSfx('alarm', { gain: 0.42 });
          playSfx('combo', { gain: 0.36, delay: 0.1 });
          showToast('守护者试炼开始！一起点亮三枚星辉，别走散', 'info', 2200);
          break;
        }
        case 'trial-node': {
          const p = screenOfTile(num(evt.x, 0), num(evt.y, 0));
          sparkRing(p.x, p.y, pal.accent, 20, layout.tile * 1.8, 0.9);
          sparkRing(p.x, p.y, pal.accent2, 12, layout.tile * 1.1, 0.7);
          spawnBurst(p.x, p.y, { colors: [pal.glow, pal.accent, pal.accent2, '#ffffff'], count: 26, speed: layout.tile * 8, size: Math.max(2.6, layout.tile * 0.09), life: 0.9, up: 40 });
          flash.a = 0.18;
          flash.color = pal.glow;
          flash.decay = 2.6;
          playSfx('perfect', { gain: 0.55 });
          playSfx('combo', { gain: 0.36, delay: 0.08, rate: 1 + (Number(evt.index) || 0) * 0.06 });
          showToast(`星辉点亮 ${(Number(evt.index) || 0) + 1}/${Number(evt.total) || 3}`, 'good', 1400);
          break;
        }
        case 'trial-fail': {
          shake.t = 0.34;
          shake.dur = 0.34;
          shake.mag = Math.max(5, layout.tile * 0.36);
          flash.a = 0.22;
          flash.color = '#ff7a6a';
          flash.decay = 2.4;
          playSfx('fail', { gain: 0.48 });
          playSfx('alarm', { gain: 0.24, rate: 0.86 });
          showToast(evt.reason === 'chain' ? '星链断了！试炼中断——离开 u / v 再重新踩上' : '试炼超时了——离开 u / v 再重新踩上', 'warn', 2400);
          break;
        }
        case 'trial-success': {
          const p = screenOfTile(num(evt.x, world?.altar?.x ?? 0), num(evt.y, world?.altar?.y ?? 0));
          flash.a = 0.4;
          flash.color = pal.glow;
          flash.decay = 1.5;
          shake.t = 0.3;
          shake.dur = 0.3;
          shake.mag = Math.max(4, layout.tile * 0.3);
          sparkRing(p.x, p.y, pal.accent, 26, layout.tile * 2.6, 1.3);
          sparkRing(p.x, p.y, pal.accent2, 18, layout.tile * 1.7, 1.0);
          spawnBurst(p.x, p.y, { colors: [pal.glow, pal.accent, pal.accent2, '#ffffff'], count: 40, speed: layout.tile * 10, size: Math.max(3, layout.tile * 0.1), life: 1.2, up: 60, gravity: -24 });
          playSfx('perfect', { gain: 0.6 });
          playSfx('combo', { gain: 0.44, delay: 0.12 });
          showToast('试炼通过！织星兽让开了路，试炼之门打开', 'good', 2400);
          break;
        }
        case 'chain': {
          const nowMs = performance.now();
          if (nowMs - lastBridgeSfx > 420) {
            lastBridgeSfx = nowMs;
            playSfx(evt.active ? 'powerup' : 'whoosh', { gain: 0.26, rate: evt.active ? 1.35 : 0.8 });
          }
          if (world?.chainTiles?.length) {
            if (evt.active) showToast('星链亮起 · 链桥可以走了', 'good', 1300);
            else showToast('星链断开 · 链桥暗了下去', 'warn', 1500);
          }
          break;
        }
        case 'save-missing': {
          playSfx('ui-error', { gain: 0.5 });
          showToast('这个存档位没有可继续的旅程，换一个试试', 'warn', 2200);
          break;
        }
        case 'save-deleted': {
          break;
        }
        default:
          break;
      }
    }

    function onOver(next) {
      over = true;
      result = next && typeof next === 'object' ? next : null;
      hideIntro();
      hideLore();
      hideToast();
      resetInputs();
      const tag = result?.stats?.coop ? 'CO-OP CLEAR' : '';
      if (tag && world) {
        const p = screenOfTile(world.beacon.x, world.beacon.y);
        sparkRing(p.x, p.y, palSafe().glow, 12, Math.max(24, layout.tile * 1.2), 1.2);
      }
      updateHud();
    }
    function palSafe() {
      return world?.palette || MENU_PALETTE;
    }
    function smoothedTilePos(slot) {
      const sm = smooth[slot] || smooth[0];
      if (sm.init) return sm;
      const p = snap?.players?.find((x) => Number(x?.slot) === slot);
      if (p) return { x: num(p.x, 0), y: num(p.y, 0) };
      return { x: 0, y: 0 };
    }
    function clearParticles() {
      particles.length = 0;
    }

    /* ---------- 每帧更新（平滑位置 / 朝向 / 拖尾） ---------- */
    function updateFrame(dt) {
      time += dt;
      const nowMs = performance.now();
      // 结束/非游玩状态下也要让旧粒子衰减
      if (shake.t > 0) shake.t = Math.max(0, shake.t - dt);
      if (flash.a > 0) flash.a = Math.max(0, flash.a - flash.decay * dt);
      updateParticles(dt);
      updateAmbient(dt);
      if (!snap || snap.status !== 'playing' || !world) return;
      const ps = Array.isArray(snap.players) ? snap.players : [];
      for (const p of ps) {
        const slot = Number(p?.slot) === 1 ? 1 : 0;
        const tx = num(p.x, 0);
        const ty = num(p.y, 0);
        const sm = smooth[slot];
        if (!sm.init) {
          sm.x = tx;
          sm.y = ty;
          sm.init = true;
          continue;
        }
        const dist = Math.hypot(tx - sm.x, ty - sm.y);
        if (dist > 2.2) {
          sm.x = tx;
          sm.y = ty;
          continue;
        }
        const k = 1 - Math.exp(-dt * 21);
        const nx = sm.x + (tx - sm.x) * k;
        const ny = sm.y + (ty - sm.y) * k;
        const mdx = nx - sm.x;
        const mdy = ny - sm.y;
        sm.x = nx;
        sm.y = ny;
        const ml = Math.hypot(mdx, mdy);
        if (ml > 0.002) {
          facing[slot].x = lerp(facing[slot].x, mdx / ml, 0.35);
          facing[slot].y = lerp(facing[slot].y, mdy / ml, 0.35);
          const fl = Math.hypot(facing[slot].x, facing[slot].y) || 1;
          facing[slot].x /= fl;
          facing[slot].y /= fl;
        }
        // 移动拖尾
        const moving = p.moving === true && num(p.stun, 0) <= 0 && layout.mapW;
        if (moving) {
          trailAcc[slot] += dt;
          if (trailAcc[slot] > 0.055) {
            trailAcc[slot] = 0;
            const sp = screenOfTile(sm.x, sm.y);
            spawnParticle({ x: sp.x + (Math.random() - 0.5) * layout.tile * 0.45, y: sp.y + layout.tile * 0.28 + (Math.random() - 0.5) * layout.tile * 0.25, vx: (Math.random() - 0.5) * 12, vy: 8 + Math.random() * 14, life: 0.45 + Math.random() * 0.25, max: 0.7, size: Math.max(1.2, layout.tile * 0.055), color: PLAYER_COLORS[slot], kind: 'dot', gravity: 0, drag: 1.4 });
          }
        }
      }
    }

    /* ============================== 绘制 ============================== */
    function drawBackground(t) {
      const pal = palSafe();
      const key = `${pal.deep}|${pal.sea}|${H}`;
      if (!bgGrad || bgGradKey !== key) {
        bgGradKey = key;
        bgGrad = c2d.createLinearGradient(0, 0, 0, H);
        bgGrad.addColorStop(0, pal.deep);
        bgGrad.addColorStop(0.52, pal.sea);
        bgGrad.addColorStop(1, mix(pal.deep, '#020208', 0.55));
      }
      c2d.fillStyle = bgGrad;
      c2d.fillRect(0, 0, W, H);
      // 星云
      const nebula = (nx, ny, rad, color, alpha) => {
        const cx = nx * W;
        const cy = ny * H;
        const g = c2d.createRadialGradient(cx, cy, 0, cx, cy, rad);
        g.addColorStop(0, rgba(color, alpha));
        g.addColorStop(0.55, rgba(color, alpha * 0.35));
        g.addColorStop(1, rgba(color, 0));
        c2d.fillStyle = g;
        c2d.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
      };
      nebula(0.18 + 0.05 * Math.sin(t * 0.06), 0.2, W * 0.52, pal.accent2, 0.13);
      nebula(0.84 + 0.04 * Math.sin(t * 0.05 + 2.1), 0.72, W * 0.55, pal.accent, 0.1);
      nebula(0.5, 0.45 + 0.03 * Math.sin(t * 0.04 + 4), W * 0.42, pal.water2 || pal.accent2, 0.07);
      // 极光
      if (world?.style === 'astral' || world?.style === 'glass' || (!world && snap?.status !== 'playing')) {
        drawAurora(t, pal);
      }
      // 星点
      for (const s of stars) {
        const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase));
        c2d.globalAlpha = tw * (0.45 + s.hue * 0.5);
        c2d.fillStyle = s.hue > 0.8 ? pal.accent : s.hue > 0.55 ? pal.accent2 : '#fff4e6';
        c2d.beginPath();
        c2d.arc(s.x, s.y, s.r, 0, TAU);
        c2d.fill();
        if (s.r > 1.7 && tw > 0.7) {
          c2d.globalAlpha = tw * 0.35;
          starPath(c2d, s.x, s.y, s.r * 3.2, s.r * 0.7, 4, s.phase);
          c2d.fill();
        }
      }
      c2d.globalAlpha = 1;
      // 海面波纹
      c2d.save();
      c2d.strokeStyle = rgba(pal.water2 || pal.accent2, 0.1);
      c2d.lineWidth = 1.2;
      for (let i = 0; i < 3; i += 1) {
        const yy = H * (0.86 + i * 0.045) + Math.sin(t * 0.4 + i) * 4;
        c2d.beginPath();
        c2d.moveTo(0, yy);
        c2d.bezierCurveTo(W * 0.3, yy - 10, W * 0.55, yy + 10, W, yy - 4);
        c2d.stroke();
      }
      c2d.restore();
    }
    function drawAurora(t, pal) {
      c2d.save();
      c2d.globalCompositeOperation = 'lighter';
      const cols = [pal.accent2 || '#7c5cff', pal.petals || pal.accent || '#ff7ad9', '#3ee6ff'];
      for (let b = 0; b < 3; b += 1) {
        const yBase = H * (0.08 + b * 0.055);
        const g = c2d.createLinearGradient(0, yBase - 30, 0, yBase + 90);
        g.addColorStop(0, rgba(cols[b % cols.length], 0));
        g.addColorStop(0.45, rgba(cols[b % cols.length], 0.11));
        g.addColorStop(1, rgba(cols[b % cols.length], 0));
        c2d.fillStyle = g;
        c2d.beginPath();
        c2d.moveTo(0, yBase);
        for (let x = 0; x <= W; x += Math.max(24, W / 16)) {
          const yy = yBase + Math.sin(x * 0.006 + t * 0.35 + b * 1.7) * 26 + Math.sin(x * 0.013 + t * 0.22 + b) * 12;
          c2d.lineTo(x, yy);
        }
        c2d.lineTo(W, yBase + 110);
        c2d.lineTo(0, yBase + 110);
        c2d.closePath();
        c2d.fill();
      }
      c2d.restore();
    }

    function drawMenuScene(t) {
      const pal = MENU_PALETTE;
      // 远处光晕
      c2d.save();
      c2d.globalCompositeOperation = 'lighter';
      const cx = W / 2;
      const cy = H * 0.76;
      const halo = c2d.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * 0.6);
      halo.addColorStop(0, rgba(pal.accent2, 0.16));
      halo.addColorStop(0.6, rgba(pal.accent, 0.05));
      halo.addColorStop(1, rgba(pal.accent2, 0));
      c2d.fillStyle = halo;
      c2d.fillRect(0, 0, W, H);
      c2d.restore();
      // 六座星屿的星图航线
      const nodeCount = 6;
      const n = 48;
      const ptAt = (u) => {
        const x = lerp(W * 0.05, W * 0.95, u);
        const y = H * 0.79 + Math.sin(u * Math.PI * 1.35 + 0.35) * H * 0.075 * -1 + Math.sin(u * 9.5 + 0.6) * H * 0.016;
        return { x, y };
      };
      c2d.save();
      c2d.strokeStyle = rgba(pal.accent, 0.28);
      c2d.lineWidth = 1.6;
      c2d.setLineDash([4, 9]);
      c2d.lineDashOffset = -t * 16;
      c2d.beginPath();
      for (let i = 0; i <= n; i += 1) {
        const p = ptAt(i / n);
        if (i === 0) c2d.moveTo(p.x, p.y);
        else c2d.lineTo(p.x, p.y);
      }
      c2d.stroke();
      c2d.setLineDash([]);
      c2d.restore();
      for (let i = 0; i < nodeCount; i += 1) {
        const u = 0.06 + (i / (nodeCount - 1)) * 0.88;
        const p = ptAt(u);
        const accent = worlds[i]?.palette?.accent || pal.accent;
        const accent2 = worlds[i]?.palette?.accent2 || pal.accent2;
        const rr = Math.max(11, Math.min(30, H * 0.032));
        const pulse = 0.5 + 0.5 * Math.sin(t * 1.2 + i * 1.1);
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        const g = c2d.createRadialGradient(p.x, p.y, 0, p.x, p.y, rr * 3.4);
        g.addColorStop(0, rgba(accent, 0.32 + pulse * 0.14));
        g.addColorStop(0.5, rgba(accent2, 0.12));
        g.addColorStop(1, rgba(accent, 0));
        c2d.fillStyle = g;
        c2d.beginPath();
        c2d.arc(p.x, p.y, rr * 3.4, 0, TAU);
        c2d.fill();
        c2d.restore();
        // 小岛剪影
        c2d.save();
        c2d.translate(p.x, p.y);
        c2d.fillStyle = 'rgba(7,6,20,0.82)';
        c2d.beginPath();
        c2d.ellipse(0, rr * 0.35, rr * 1.5, rr * 0.52, 0, 0, TAU);
        c2d.fill();
        c2d.fillStyle = rgba(accent2, 0.55);
        c2d.beginPath();
        c2d.ellipse(0, rr * 0.28, rr * 1.32, rr * 0.36, 0, 0, TAU);
        c2d.fill();
        c2d.fillStyle = rgba(accent, 0.95);
        starPath(c2d, 0, -rr * 0.12, rr * 0.5, rr * 0.17, 4, t * 0.25 + i);
        c2d.fill();
        c2d.strokeStyle = rgba('#fff4e6', 0.55);
        c2d.lineWidth = 1;
        c2d.beginPath();
        c2d.arc(0, -rr * 0.1, rr * 0.86, 0, TAU);
        c2d.stroke();
        c2d.restore();
        c2d.font = `800 ${Math.max(9, rr * 0.46)}px ${FONT_DISPLAY}`;
        c2d.textAlign = 'center';
        c2d.textBaseline = 'top';
        c2d.fillStyle = rgba('#fff4e6', 0.55);
        c2d.fillText(`0${i + 1}`, p.x, p.y + rr * 1.05);
        c2d.textAlign = 'left';
        c2d.textBaseline = 'alphabetic';
      }
      // 两位旅人的星光沿航线巡游
      for (let k = 0; k < 2; k += 1) {
        const u = (t * 0.035 + k * 0.42) % 1;
        const p = ptAt(u);
        const col = PLAYER_COLORS[k];
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        const g = c2d.createRadialGradient(p.x, p.y, 0, p.x, p.y, 26);
        g.addColorStop(0, rgba(col, 0.85));
        g.addColorStop(0.35, rgba(col, 0.35));
        g.addColorStop(1, rgba(col, 0));
        c2d.fillStyle = g;
        c2d.beginPath();
        c2d.arc(p.x, p.y, 26, 0, TAU);
        c2d.fill();
        c2d.restore();
        c2d.fillStyle = '#fff4e6';
        c2d.beginPath();
        c2d.arc(p.x, p.y, 3.2, 0, TAU);
        c2d.fill();
        c2d.fillStyle = rgba(col, 0.9);
        c2d.beginPath();
        c2d.arc(p.x, p.y, 5.4, 0, TAU);
        c2d.fill();
      }
      // 漂浮的星屑
      for (let i = 0; i < 26; i += 1) {
        const bx = hash2(i, 1, 7) * W;
        const by = ((hash2(i, 2, 9) * H + t * (8 + hash2(i, 3, 5) * 16)) % H + H) % H;
        const tw = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(t * (0.8 + hash2(i, 4, 3)) + i));
        c2d.globalAlpha = tw * 0.7;
        c2d.fillStyle = i % 3 === 0 ? pal.accent : i % 3 === 1 ? pal.accent2 : '#fff4e6';
        if (i % 2 === 0) {
          starPath(c2d, bx, by, 4.5, 1.4, 4, t * 0.4 + i);
          c2d.fill();
        } else {
          c2d.beginPath();
          c2d.arc(bx, by, 1.6, 0, TAU);
          c2d.fill();
        }
      }
      c2d.globalAlpha = 1;
    }

    /* ---------- 游玩场景 ---------- */
    function drawWaterShimmer(t) {
      if (!world) return;
      const pal = world.palette;
      const T = layout.tile;
      const ox = layout.ox;
      const oy = layout.oy;
      c2d.save();
      c2d.strokeStyle = rgba(pal.water2, 0.3);
      c2d.lineWidth = Math.max(0.8, T * 0.055);
      c2d.lineCap = 'round';
      for (const wc of world.waterCells) {
        const ph = hash2(wc.tx, wc.ty, 5) * TAU;
        const a = 0.12 + 0.2 * Math.max(0, Math.sin(t * 1.2 + ph));
        if (a < 0.14) continue;
        c2d.globalAlpha = a;
        const gx = ox + wc.tx * T;
        const gy = oy + wc.ty * T;
        const wy = gy + T * (0.42 + 0.18 * Math.sin(ph));
        c2d.beginPath();
        c2d.moveTo(gx + T * 0.24, wy);
        c2d.quadraticCurveTo(gx + T * 0.4, wy - T * 0.14, gx + T * 0.56, wy);
        c2d.stroke();
      }
      c2d.restore();
    }

    function drawLinkLines(t) {
      if (!world || !snap) return;
      const pal = world.palette;
      const T = layout.tile;
      for (const link of world.gateLinks) {
        const pressed = snap.plates && snap.plates[link.plate] === true;
        if (!pressed) continue;
        const gate = world.gateMap[link.gate];
        const plate = world.plateMap[link.plate];
        if (!gate || !plate || !gate.tiles.length) continue;
        const gt = gate.tiles[Math.floor(gate.tiles.length / 2)];
        const ax = layout.ox + plate.x * T;
        const ay = layout.oy + plate.y * T;
        const bx = layout.ox + (gt.x) * T;
        const by = layout.oy + (gt.y) * T;
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        c2d.strokeStyle = rgba(pal.accent, 0.55);
        c2d.lineWidth = Math.max(1.4, T * 0.075);
        c2d.setLineDash([T * 0.32, T * 0.3]);
        c2d.lineDashOffset = -t * T * 1.6;
        c2d.beginPath();
        c2d.moveTo(ax, ay);
        const mx = (ax + bx) / 2;
        c2d.quadraticCurveTo(mx, Math.min(ay, by) - T * 0.7, bx, by);
        c2d.stroke();
        c2d.restore();
      }
    }

    function drawBridge(t) {
      if (!world || !world.bridgeTiles.length) return;
      const pal = world.palette;
      const T = layout.tile;
      const active = snap?.bridge?.active === true;
      const pulse = 0.5 + 0.5 * Math.sin(t * 3.2);
      for (const bt of world.bridgeTiles) {
        const cx = layout.ox + bt.x * T;
        const cy = layout.oy + bt.y * T;
        if (active) {
          c2d.save();
          c2d.globalCompositeOperation = 'lighter';
          const g = c2d.createRadialGradient(cx, cy, 0, cx, cy, T * 1.15);
          g.addColorStop(0, rgba(pal.accent2, 0.42 + pulse * 0.12));
          g.addColorStop(0.55, rgba(pal.accent, 0.18));
          g.addColorStop(1, rgba(pal.accent, 0));
          c2d.fillStyle = g;
          c2d.fillRect(cx - T * 1.15, cy - T * 1.15, T * 2.3, T * 2.3);
          c2d.restore();
          roundRectPath(c2d, cx - T * 0.43, cy - T * 0.35, T * 0.86, T * 0.7, T * 0.2);
          const lg = c2d.createLinearGradient(cx - T * 0.4, cy - T * 0.3, cx + T * 0.4, cy + T * 0.3);
          lg.addColorStop(0, rgba(pal.accent, 0.85));
          lg.addColorStop(1, rgba(pal.accent2, 0.8));
          c2d.fillStyle = lg;
          c2d.fill();
          c2d.strokeStyle = rgba('#fff4e6', 0.7);
          c2d.lineWidth = Math.max(1, T * 0.045);
          c2d.stroke();
          starPath(c2d, cx, cy, T * 0.2, T * 0.07, 4, t * 0.8);
          c2d.fillStyle = rgba('#ffffff', 0.86);
          c2d.fill();
        } else {
          roundRectPath(c2d, cx - T * 0.43, cy - T * 0.35, T * 0.86, T * 0.7, T * 0.2);
          c2d.fillStyle = rgba(pal.water, 0.32);
          c2d.fill();
          c2d.setLineDash([T * 0.14, T * 0.12]);
          c2d.strokeStyle = rgba(pal.mist, 0.36);
          c2d.lineWidth = Math.max(0.9, T * 0.045);
          c2d.stroke();
          c2d.setLineDash([]);
          starPath(c2d, cx, cy, T * 0.15, T * 0.055, 4, 0.4);
          c2d.fillStyle = rgba(pal.mist, 0.28);
          c2d.fill();
        }
      }
    }

    function drawPlates(t) {
      if (!world) return;
      const pal = world.palette;
      const T = layout.tile;
      const pulse = 0.5 + 0.5 * Math.sin(t * 3);
      for (const pl of world.plateList) {
        const pressed = snap?.plates?.[pl.ch] === true;
        const cx = layout.ox + pl.x * T;
        const cy = layout.oy + pl.y * T;
        const R = T * 0.36;
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        if (pressed) {
          const g = c2d.createRadialGradient(cx, cy, 0, cx, cy, T * 1.1);
          g.addColorStop(0, rgba(pal.accent, 0.55 + pulse * 0.15));
          g.addColorStop(0.6, rgba(pal.accent, 0.16));
          g.addColorStop(1, rgba(pal.accent, 0));
          c2d.fillStyle = g;
          c2d.fillRect(cx - T * 1.1, cy - T * 1.1, T * 2.2, T * 2.2);
        }
        c2d.restore();
        c2d.beginPath();
        c2d.arc(cx, cy, R, 0, TAU);
        c2d.fillStyle = pressed ? rgba(pal.accent, 0.9) : 'rgba(8,7,20,0.62)';
        c2d.fill();
        c2d.strokeStyle = pressed ? rgba('#fff4e6', 0.92) : rgba(pal.accent, 0.72);
        c2d.lineWidth = Math.max(1.2, T * 0.06);
        c2d.stroke();
        if (!pressed) {
          c2d.save();
          c2d.setLineDash([T * 0.12, T * 0.1]);
          c2d.strokeStyle = rgba(pal.accent, 0.4);
          c2d.lineWidth = Math.max(0.8, T * 0.035);
          c2d.beginPath();
          c2d.arc(cx, cy, R * 1.32, t * 0.6, t * 0.6 + TAU);
          c2d.stroke();
          c2d.restore();
        } else {
          c2d.beginPath();
          c2d.arc(cx, cy, R * (1.3 + 0.2 * pulse), 0, TAU);
          c2d.strokeStyle = rgba(pal.glow, 0.5 + 0.35 * pulse);
          c2d.lineWidth = Math.max(1.2, T * 0.06);
          c2d.stroke();
        }
        starPath(c2d, cx, cy, R * 0.58, R * 0.22, 5, t * 0.4 + pl.ch.charCodeAt(0));
        c2d.fillStyle = pressed ? '#2a1a06' : rgba(pal.accent, 0.9);
        c2d.fill();
      }
    }

    function drawRunes(t) {
      if (!world || (!world.runes.x && !world.runes.y)) return;
      const T = layout.tile;
      const state = snap?.runes || { p: 0, p1: false, p2: false };
      const holdP = num(state.p, 0);
      const pulse = 0.5 + 0.5 * Math.sin(t * 3.2);
      for (const ch of ['x', 'y']) {
        const r = world.runes[ch];
        if (!r) continue;
        const col = PLAYER_COLORS[r.slot];
        const soft = PLAYER_SOFT[r.slot];
        const active = ch === 'x' ? state.p1 === true : state.p2 === true;
        const cx = layout.ox + r.x * T;
        const cy = layout.oy + r.y * T;
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        if (active) {
          const g = c2d.createRadialGradient(cx, cy, 0, cx, cy, T * 1.25);
          g.addColorStop(0, rgba(col, 0.5 + pulse * 0.15));
          g.addColorStop(0.6, rgba(col, 0.14));
          g.addColorStop(1, rgba(col, 0));
          c2d.fillStyle = g;
          c2d.fillRect(cx - T * 1.25, cy - T * 1.25, T * 2.5, T * 2.5);
        }
        c2d.restore();
        // 菱形星印
        diamondPath(c2d, cx, cy, T * 0.4, T * 0.44);
        c2d.fillStyle = active ? rgba(col, 0.88) : 'rgba(8,7,20,0.7)';
        c2d.fill();
        c2d.strokeStyle = active ? rgba('#fff4e6', 0.94) : rgba(col, 0.85);
        c2d.lineWidth = Math.max(1.2, T * 0.06);
        c2d.stroke();
        // 星印里的旅人符号（I / II）
        c2d.fillStyle = active ? '#170a12' : soft;
        c2d.font = `900 ${Math.max(8, T * 0.34)}px ${FONT_DISPLAY}`;
        c2d.textAlign = 'center';
        c2d.textBaseline = 'middle';
        c2d.fillText(r.slot === 0 ? 'I' : 'II', cx, cy + T * 0.02);
        c2d.textAlign = 'left';
        c2d.textBaseline = 'alphabetic';
        // 共鸣进度
        if (holdP > 0 && holdP < 1) {
          c2d.beginPath();
          c2d.arc(cx, cy, T * 0.56, -Math.PI / 2, -Math.PI / 2 + TAU * holdP);
          c2d.strokeStyle = rgba(soft, 0.95);
          c2d.lineWidth = Math.max(2, T * 0.09);
          c2d.lineCap = 'round';
          c2d.stroke();
        } else if (!active) {
          c2d.save();
          c2d.setLineDash([T * 0.12, T * 0.12]);
          c2d.strokeStyle = rgba(col, 0.42);
          c2d.lineWidth = Math.max(1, T * 0.045);
          c2d.beginPath();
          c2d.arc(cx, cy, T * 0.56, -t * 0.5, -t * 0.5 + TAU);
          c2d.stroke();
          c2d.restore();
        }
      }
    }

    function hazardColors() {
      const style = world?.style;
      if (style === 'ember') return ['#ff7a3c', '#ffd27a'];
      if (style === 'astral') return ['#c46bff', '#7c5cff'];
      return ['#6fb8ff', '#7c5cff'];
    }
    function drawHazards(t) {
      if (!world || !world.hazards.length) return;
      const T = layout.tile;
      const [ca, cb] = hazardColors();
      const pulse = 0.5 + 0.5 * Math.sin(t * 4);
      for (const hz of world.hazards) {
        const cx = layout.ox + hz.x * T;
        const cy = layout.oy + hz.y * T;
        const R = T * 0.42;
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        const g = c2d.createRadialGradient(cx, cy, 0, cx, cy, T * 0.72);
        g.addColorStop(0, rgba(ca, 0.68 + pulse * 0.2));
        g.addColorStop(0.55, rgba(cb, 0.34));
        g.addColorStop(1, rgba(ca, 0));
        c2d.fillStyle = g;
        roundRectPath(c2d, cx - T * 0.44, cy - T * 0.44, T * 0.88, T * 0.88, T * 0.24);
        c2d.fill();
        c2d.restore();
        // 气泡
        for (let i = 0; i < 3; i += 1) {
          const ph = (t * (0.5 + i * 0.17) + hash2(hz.tx, hz.ty, i + 2)) % 1;
          const bx = cx + (hash2(hz.tx + i, hz.ty, 7) - 0.5) * T * 0.5;
          const by = cy + T * 0.22 - ph * T * 0.5;
          c2d.globalAlpha = 0.75 * (1 - ph);
          c2d.fillStyle = i === 0 ? '#fff4e6' : cb;
          c2d.beginPath();
          c2d.arc(bx, by, Math.max(1, T * 0.055 * (1 - ph * 0.4)), 0, TAU);
          c2d.fill();
        }
        c2d.globalAlpha = 1;
        // 警示小三角
        c2d.save();
        c2d.translate(cx, cy - T * 0.02);
        c2d.beginPath();
        c2d.moveTo(0, -T * 0.15);
        c2d.lineTo(T * 0.14, T * 0.11);
        c2d.lineTo(-T * 0.14, T * 0.11);
        c2d.closePath();
        c2d.fillStyle = 'rgba(10,6,12,0.6)';
        c2d.fill();
        c2d.strokeStyle = rgba('#fff4e6', 0.7);
        c2d.lineWidth = Math.max(0.8, T * 0.035);
        c2d.stroke();
        c2d.fillStyle = rgba('#fff4e6', 0.85);
        c2d.fillRect(-T * 0.02, -T * 0.07, T * 0.04, T * 0.11);
        c2d.restore();
      }
    }

    function drawGates(t) {
      if (!world || !world.gateList.length || !snap) return;
      const pal = world.palette;
      const T = layout.tile;
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.6);
      for (const gate of world.gateList) {
        const gs = snap.gates?.[gate.ch] || { open: false, p: 0 };
        const open = gs.open === true;
        const progress = clamp(num(gs.p, 0), 0, 1);
        for (const tile of gate.tiles) {
          const cx = layout.ox + tile.x * T;
          const cy = layout.oy + tile.y * T;
          if (open) {
            c2d.save();
            c2d.globalCompositeOperation = 'lighter';
            const g = c2d.createRadialGradient(cx, cy, 0, cx, cy, T * 0.7);
            g.addColorStop(0, rgba(pal.accent, 0.26 + 0.08 * pulse));
            g.addColorStop(0.6, rgba(pal.accent2, 0.1));
            g.addColorStop(1, rgba(pal.accent, 0));
            c2d.fillStyle = g;
            c2d.fillRect(cx - T * 0.7, cy - T * 0.7, T * 1.4, T * 1.4);
            c2d.restore();
            c2d.strokeStyle = rgba(pal.glow, 0.5);
            c2d.lineWidth = Math.max(1, T * 0.05);
            roundRectPath(c2d, cx - T * 0.34, cy - T * 0.34, T * 0.68, T * 0.68, T * 0.16);
            c2d.stroke();
            starPath(c2d, cx, cy, T * 0.16, T * 0.055, 4, t * 0.9);
            c2d.fillStyle = rgba(pal.glow, 0.8);
            c2d.fill();
          } else {
            // 封印屏障
            roundRectPath(c2d, cx - T * 0.42, cy - T * 0.42, T * 0.84, T * 0.84, T * 0.2);
            const g = c2d.createLinearGradient(cx - T * 0.4, cy - T * 0.4, cx + T * 0.4, cy + T * 0.4);
            g.addColorStop(0, rgba(pal.accent2, 0.32 + 0.08 * pulse));
            g.addColorStop(0.5, rgba(pal.wall, 0.86));
            g.addColorStop(1, rgba(pal.accent, 0.3 + 0.08 * pulse));
            c2d.fillStyle = g;
            c2d.fill();
            c2d.strokeStyle = rgba(pal.accent, 0.8);
            c2d.lineWidth = Math.max(1.2, T * 0.055);
            c2d.stroke();
            c2d.save();
            c2d.translate(cx, cy);
            c2d.rotate(t * 0.5);
            starPath(c2d, 0, 0, T * 0.24, T * 0.09, 6, 0);
            c2d.strokeStyle = rgba(pal.glow, 0.8);
            c2d.lineWidth = Math.max(1, T * 0.045);
            c2d.stroke();
            c2d.restore();
            // 锁芯
            c2d.fillStyle = rgba(pal.glow, 0.95);
            diamondPath(c2d, cx, cy, T * 0.09, T * 0.12);
            c2d.fill();
            if (progress > 0) {
              c2d.beginPath();
              c2d.arc(cx, cy, T * 0.58, -Math.PI / 2, -Math.PI / 2 + TAU * progress);
              c2d.strokeStyle = rgba(pal.accent, 0.95);
              c2d.lineWidth = Math.max(2, T * 0.09);
              c2d.lineCap = 'round';
              c2d.stroke();
            }
          }
        }
      }
    }

    function drawLanterns(t) {
      if (!world || !world.lanternList.length) return;
      const pal = world.palette;
      const T = layout.tile;
      const states = Array.isArray(snap?.lanterns) ? snap.lanterns : [];
      const windowMs = num(snap?.lanternWindowMs, 14000) || 14000;
      world.lanternList.forEach((l, i) => {
        const st = states[i] || { lit: false, remain: 0, done: false };
        const cx = layout.ox + l.x * T;
        const cy = layout.oy + l.y * T;
        const lit = st.lit === true;
        const pulse = 0.5 + 0.5 * Math.sin(t * 3 + i);
        if (lit) {
          c2d.save();
          c2d.globalCompositeOperation = 'lighter';
          const g = c2d.createRadialGradient(cx, cy - T * 0.13, 0, cx, cy - T * 0.13, T * 2.8);
          g.addColorStop(0, rgba(pal.accent, 0.5 + 0.12 * pulse));
          g.addColorStop(0.4, rgba(pal.accent, 0.2));
          g.addColorStop(1, rgba(pal.accent, 0));
          c2d.fillStyle = g;
          c2d.fillRect(cx - T * 2.8, cy - T * 2.8, T * 5.6, T * 5.6);
          c2d.restore();
        }
        // 灯柱
        c2d.strokeStyle = mix(pal.wall2, '#000000', 0.25);
        c2d.lineWidth = Math.max(2, T * 0.11);
        c2d.lineCap = 'round';
        c2d.beginPath();
        c2d.moveTo(cx, cy + T * 0.3);
        c2d.lineTo(cx, cy - T * 0.08);
        c2d.stroke();
        c2d.strokeStyle = rgba(pal.wall2, 0.9);
        c2d.lineWidth = Math.max(1, T * 0.04);
        c2d.beginPath();
        c2d.moveTo(cx - T * 0.15, cy - T * 0.06);
        c2d.lineTo(cx + T * 0.15, cy - T * 0.06);
        c2d.stroke();
        // 灯罩
        c2d.beginPath();
        c2d.arc(cx, cy - T * 0.26, T * 0.25, 0, TAU);
        const lg = c2d.createRadialGradient(cx - T * 0.07, cy - T * 0.33, T * 0.02, cx, cy - T * 0.26, T * 0.3);
        if (lit) {
          lg.addColorStop(0, '#fffdf0');
          lg.addColorStop(0.45, pal.glow);
          lg.addColorStop(1, pal.accent);
        } else {
          lg.addColorStop(0, rgba(pal.mist, 0.42));
          lg.addColorStop(1, rgba(pal.wall, 0.85));
        }
        c2d.fillStyle = lg;
        c2d.fill();
        c2d.strokeStyle = lit ? rgba(pal.glow, 0.95) : rgba(pal.mist, 0.45);
        c2d.lineWidth = Math.max(1.2, T * 0.05);
        c2d.stroke();
        if (lit) {
          starPath(c2d, cx, cy - T * 0.26, T * 0.14, T * 0.05, 4, t * 1.2);
          c2d.fillStyle = '#fffdf0';
          c2d.fill();
          if (!st.done) {
            const frac = clamp(num(st.remain, 0) / windowMs, 0, 1);
            c2d.beginPath();
            c2d.arc(cx, cy - T * 0.26, T * 0.46, -Math.PI / 2, -Math.PI / 2 + TAU * frac);
            c2d.strokeStyle = rgba(pal.glow, 0.92);
            c2d.lineWidth = Math.max(2, T * 0.085);
            c2d.lineCap = 'round';
            c2d.stroke();
          } else {
            // 双灯齐明：旋转光芒
            c2d.save();
            c2d.translate(cx, cy - T * 0.26);
            c2d.rotate(t * 0.6);
            for (let k = 0; k < 8; k += 1) {
              c2d.rotate(TAU / 8);
              c2d.fillStyle = rgba(pal.glow, 0.5);
              c2d.beginPath();
              c2d.moveTo(0, -T * 0.34);
              c2d.lineTo(T * 0.06, -T * 0.62);
              c2d.lineTo(-T * 0.06, -T * 0.62);
              c2d.closePath();
              c2d.fill();
            }
            c2d.restore();
          }
        } else {
          // 未点亮：等待的小星
          starPath(c2d, cx, cy - T * 0.26, T * 0.1, T * 0.04, 4, t * 0.3 + i);
          c2d.fillStyle = rgba(pal.mist, 0.5 + 0.2 * pulse);
          c2d.fill();
        }
      });
    }

    function drawBeacon(t) {
      if (!world || !world.beacon) return;
      const pal = world.palette;
      const T = layout.tile;
      const b = world.beacon;
      const cx = layout.ox + b.x * T;
      const cy = layout.oy + b.y * T;
      const lit = snap?.beacon?.lit === true;
      const armed = Array.isArray(snap?.beacon?.armed) ? snap.beacon.armed : [false, false];
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.4);
      // 靠近提示圈
      if (!lit && snap?.players?.some((p) => Math.hypot(num(p.x, -99) - b.x, num(p.y, -99) - b.y) < 4.2)) {
        c2d.save();
        c2d.setLineDash([T * 0.16, T * 0.16]);
        c2d.strokeStyle = rgba(pal.accent2, 0.26 + 0.12 * pulse);
        c2d.lineWidth = Math.max(1.2, T * 0.045);
        c2d.beginPath();
        c2d.arc(cx, cy, T * BEACON_RADIUS, t * 0.25, t * 0.25 + TAU);
        c2d.stroke();
        c2d.restore();
      }
      // 点亮后的巨大光晕
      if (lit) {
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        const g = c2d.createRadialGradient(cx, cy - T * 0.4, 0, cx, cy - T * 0.4, T * 5.2);
        g.addColorStop(0, rgba(pal.glow, 0.55));
        g.addColorStop(0.28, rgba(pal.accent, 0.28));
        g.addColorStop(0.62, rgba(pal.accent2, 0.12));
        g.addColorStop(1, rgba(pal.accent2, 0));
        c2d.fillStyle = g;
        c2d.fillRect(cx - T * 5.2, cy - T * 5.2, T * 10.4, T * 10.4);
        c2d.restore();
      }
      // 基座
      c2d.beginPath();
      c2d.ellipse(cx, cy + T * 0.24, T * 0.62, T * 0.26, 0, 0, TAU);
      c2d.fillStyle = 'rgba(7,6,18,0.72)';
      c2d.fill();
      c2d.strokeStyle = rgba(lit ? pal.glow : pal.wall2, 0.85);
      c2d.lineWidth = Math.max(1.2, T * 0.055);
      c2d.stroke();
      c2d.beginPath();
      c2d.ellipse(cx, cy + T * 0.2, T * 0.4, T * 0.16, 0, 0, TAU);
      c2d.fillStyle = rgba(lit ? pal.accent : pal.wall2, lit ? 0.8 : 0.5);
      c2d.fill();
      // 信标水晶柱
      const topY = cy - T * 0.86;
      const crystalGrad = c2d.createLinearGradient(cx, topY, cx, cy + T * 0.2);
      if (lit) {
        crystalGrad.addColorStop(0, '#ffffff');
        crystalGrad.addColorStop(0.35, pal.glow);
        crystalGrad.addColorStop(0.7, pal.accent);
        crystalGrad.addColorStop(1, mix(pal.accent, pal.accent2, 0.55));
      } else {
        crystalGrad.addColorStop(0, rgba(pal.mist, 0.75));
        crystalGrad.addColorStop(0.5, rgba(pal.accent2, 0.62));
        crystalGrad.addColorStop(1, rgba(pal.wall, 0.92));
      }
      c2d.save();
      c2d.shadowColor = rgba(lit ? pal.glow : pal.accent2, lit ? 0.95 : 0.5);
      c2d.shadowBlur = lit ? T * 1.6 : T * 0.5 + T * 0.2 * pulse;
      c2d.beginPath();
      c2d.moveTo(cx, topY);
      c2d.lineTo(cx + T * 0.3, cy - T * 0.34);
      c2d.lineTo(cx + T * 0.2, cy + T * 0.16);
      c2d.lineTo(cx - T * 0.2, cy + T * 0.16);
      c2d.lineTo(cx - T * 0.3, cy - T * 0.34);
      c2d.closePath();
      c2d.fillStyle = crystalGrad;
      c2d.fill();
      c2d.restore();
      c2d.strokeStyle = rgba(lit ? '#ffffff' : pal.glow, 0.8);
      c2d.lineWidth = Math.max(1, T * 0.045);
      c2d.stroke();
      // 晶体内部刻面
      c2d.beginPath();
      c2d.moveTo(cx, topY);
      c2d.lineTo(cx, cy + T * 0.14);
      c2d.lineTo(cx + T * 0.19, cy + T * 0.14);
      c2d.moveTo(cx, topY);
      c2d.lineTo(cx - T * 0.2, cy - T * 0.32);
      c2d.strokeStyle = rgba('#ffffff', 0.34);
      c2d.lineWidth = Math.max(0.8, T * 0.035);
      c2d.stroke();
      // 未点亮时的小星核
      if (!lit) {
        starPath(c2d, cx, cy - T * 0.36, T * (0.17 + 0.03 * pulse), T * 0.06, 4, t * 0.6);
        c2d.fillStyle = rgba(pal.glow, 0.75 + 0.2 * pulse);
        c2d.fill();
      }
      // 已就位环（P1/P2 颜色）
      for (let slot = 0; slot < 2; slot += 1) {
        if (!armed[slot] || lit) continue;
        const col = PLAYER_COLORS[slot];
        c2d.save();
        c2d.strokeStyle = rgba(col, 0.9);
        c2d.lineWidth = Math.max(1.6, T * 0.07);
        c2d.setLineDash([T * 0.2, T * 0.14]);
        c2d.lineDashOffset = (slot === 0 ? 1 : -1) * t * T * 1.2;
        c2d.beginPath();
        c2d.arc(cx, cy, T * (0.95 + slot * 0.22), 0, TAU);
        c2d.stroke();
        c2d.restore();
        // 就位小星
        const ang = t * 0.9 + slot * Math.PI;
        starPath(c2d, cx + Math.cos(ang) * T * (0.95 + slot * 0.22), cy + Math.sin(ang) * T * (0.95 + slot * 0.22), T * 0.1, T * 0.035, 4, t);
        c2d.fillStyle = PLAYER_SOFT[slot];
        c2d.fill();
      }
    }

    function drawBeaconRays(t) {
      if (!world || !world.beacon || snap?.beacon?.lit !== true) return;
      const pal = world.palette;
      const T = layout.tile;
      const b = world.beacon;
      const cx = layout.ox + b.x * T;
      const cy = layout.oy + b.y * T;
      c2d.save();
      c2d.globalCompositeOperation = 'lighter';
      // 冲天光柱
      const beam = c2d.createLinearGradient(0, cy - T * 0.6, 0, 0);
      beam.addColorStop(0, rgba(pal.glow, 0.42));
      beam.addColorStop(0.45, rgba(pal.accent, 0.16));
      beam.addColorStop(1, rgba(pal.accent, 0));
      c2d.fillStyle = beam;
      c2d.beginPath();
      c2d.moveTo(cx - T * 0.32, cy);
      c2d.lineTo(cx - T * 1.15, 0);
      c2d.lineTo(cx + T * 1.15, 0);
      c2d.lineTo(cx + T * 0.32, cy);
      c2d.closePath();
      c2d.fill();
      // 旋转光芒
      c2d.translate(cx, cy - T * 0.35);
      c2d.rotate(t * 0.24);
      for (let k = 0; k < 12; k += 1) {
        c2d.rotate(TAU / 12);
        const len = T * (2.1 + 0.5 * Math.sin(t * 2 + k * 1.3));
        const rg = c2d.createLinearGradient(0, 0, 0, -len);
        rg.addColorStop(0, rgba(pal.glow, 0.4));
        rg.addColorStop(1, rgba(pal.glow, 0));
        c2d.fillStyle = rg;
        c2d.beginPath();
        c2d.moveTo(-T * 0.07, -T * 0.4);
        c2d.lineTo(0, -len);
        c2d.lineTo(T * 0.07, -T * 0.4);
        c2d.closePath();
        c2d.fill();
      }
      c2d.restore();
      // 扩散光环
      c2d.save();
      c2d.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 3; i += 1) {
        const ph = ((t * 0.5 + i / 3) % 1 + 1) % 1;
        c2d.globalAlpha = (1 - ph) * 0.5;
        c2d.strokeStyle = i % 2 === 0 ? pal.glow : pal.accent2;
        c2d.lineWidth = Math.max(1.6, T * 0.07 * (1 - ph * 0.5));
        c2d.beginPath();
        c2d.ellipse(cx, cy + T * 0.1, T * (0.6 + ph * 4.4), T * (0.28 + ph * 1.9), 0, 0, TAU);
        c2d.stroke();
      }
      c2d.restore();
    }

    function drawCollectibles(t) {
      if (!world) return;
      const pal = world.palette;
      const T = layout.tile;
      // 星屑
      for (const s of world.stars) {
        if (collected.star.has(s.id)) continue;
        const cx = layout.ox + s.x * T;
        const cy = layout.oy + s.y * T;
        const bob = Math.sin(t * 2.2 + s.id * 1.3) * T * 0.09;
        const pulse = 0.6 + 0.4 * Math.sin(t * 3 + s.id);
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        const g = c2d.createRadialGradient(cx, cy + bob, 0, cx, cy + bob, T * 0.95);
        g.addColorStop(0, rgba(pal.accent, 0.58 + 0.15 * pulse));
        g.addColorStop(0.4, rgba(pal.glow, 0.22));
        g.addColorStop(1, rgba(pal.accent, 0));
        c2d.fillStyle = g;
        c2d.beginPath();
        c2d.arc(cx, cy + bob, T * 0.95, 0, TAU);
        c2d.fill();
        starPath(c2d, cx, cy + bob, T * 0.3, T * 0.1, 4, t * 0.7 + s.id);
        c2d.fillStyle = '#fff8e6';
        c2d.fill();
        starPath(c2d, cx, cy + bob, T * 0.36, T * 0.12, 4, t * 0.7 + s.id);
        c2d.strokeStyle = rgba(pal.accent, 0.9);
        c2d.lineWidth = Math.max(1, T * 0.045);
        c2d.stroke();
        c2d.restore();
        // 环绕的小光点
        const oa = t * 1.3 + s.id * 2.1;
        c2d.fillStyle = rgba(pal.glow, 0.9);
        c2d.beginPath();
        c2d.arc(cx + Math.cos(oa) * T * 0.46, cy + bob + Math.sin(oa) * T * 0.2, Math.max(1, T * 0.05), 0, TAU);
        c2d.fill();
      }
      // 记忆碎片
      for (const m of world.memos) {
        if (collected.memo.has(m.id)) continue;
        const cx = layout.ox + m.x * T;
        const cy = layout.oy + m.y * T;
        const bob = Math.sin(t * 1.8 + m.id * 1.7) * T * 0.1;
        const pulse = 0.5 + 0.5 * Math.sin(t * 2.6 + m.id);
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        const g = c2d.createRadialGradient(cx, cy + bob, 0, cx, cy + bob, T * 1.25);
        g.addColorStop(0, rgba(pal.accent2, 0.55 + 0.15 * pulse));
        g.addColorStop(0.45, rgba(pal.accent2, 0.2));
        g.addColorStop(1, rgba(pal.accent2, 0));
        c2d.fillStyle = g;
        c2d.beginPath();
        c2d.arc(cx, cy + bob, T * 1.25, 0, TAU);
        c2d.fill();
        c2d.restore();
        // 旋转光环
        c2d.save();
        c2d.translate(cx, cy + bob);
        c2d.rotate(t * 0.7 + m.id);
        c2d.strokeStyle = rgba(pal.accent2, 0.85);
        c2d.lineWidth = Math.max(1.2, T * 0.055);
        c2d.setLineDash([T * 0.2, T * 0.16]);
        c2d.beginPath();
        c2d.ellipse(0, 0, T * 0.5, T * 0.32, 0, 0, TAU);
        c2d.stroke();
        c2d.restore();
        // 水晶碎片
        const rg = c2d.createLinearGradient(cx, cy + bob - T * 0.36, cx, cy + bob + T * 0.36);
        rg.addColorStop(0, '#ffffff');
        rg.addColorStop(0.45, pal.accent2);
        rg.addColorStop(1, mix(pal.accent2, pal.wall, 0.45));
        c2d.beginPath();
        c2d.moveTo(cx, cy + bob - T * 0.38);
        c2d.lineTo(cx + T * 0.24, cy + bob);
        c2d.lineTo(cx, cy + bob + T * 0.38);
        c2d.lineTo(cx - T * 0.24, cy + bob);
        c2d.closePath();
        c2d.fillStyle = rg;
        c2d.fill();
        c2d.strokeStyle = rgba('#fff4e6', 0.85);
        c2d.lineWidth = Math.max(1, T * 0.04);
        c2d.stroke();
        c2d.beginPath();
        c2d.moveTo(cx, cy + bob - T * 0.36);
        c2d.lineTo(cx, cy + bob + T * 0.34);
        c2d.moveTo(cx - T * 0.22, cy + bob);
        c2d.lineTo(cx + T * 0.22, cy + bob);
        c2d.strokeStyle = rgba('#ffffff', 0.38);
        c2d.lineWidth = Math.max(0.8, T * 0.03);
        c2d.stroke();
      }
    }

    function drawResonance(t) {
      if (!world || !world.bridge || !snap?.players) return;
      const pal = world.palette;
      const T = layout.tile;
      const a = smoothedTilePos(0);
      const b = smoothedTilePos(1);
      const ax = layout.ox + a.x * T;
      const ay = layout.oy + a.y * T;
      const bx = layout.ox + b.x * T;
      const by = layout.oy + b.y * T;
      const active = snap.bridge?.active === true;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const R = num(snap.bridge?.radius, world.resonanceRadius || 6);
      c2d.save();
      c2d.globalCompositeOperation = 'lighter';
      if (active) {
        const lg = c2d.createLinearGradient(ax, ay, bx, by);
        lg.addColorStop(0, rgba(PLAYER_COLORS[0], 0.8));
        lg.addColorStop(0.5, rgba(pal.glow, 0.9));
        lg.addColorStop(1, rgba(PLAYER_COLORS[1], 0.8));
        c2d.strokeStyle = lg;
        c2d.lineWidth = Math.max(2, T * 0.12);
        c2d.lineCap = 'round';
        c2d.setLineDash([T * 0.22, T * 0.28]);
        c2d.lineDashOffset = -t * T * 1.4;
        c2d.beginPath();
        c2d.moveTo(ax, ay);
        c2d.lineTo(bx, by);
        c2d.stroke();
        c2d.setLineDash([]);
        // 中点共鸣星
        const mx = (ax + bx) / 2;
        const my = (ay + by) / 2;
        const pulse = 0.6 + 0.4 * Math.sin(t * 4);
        const g = c2d.createRadialGradient(mx, my, 0, mx, my, T * 0.9);
        g.addColorStop(0, rgba(pal.glow, 0.5 * pulse));
        g.addColorStop(1, rgba(pal.glow, 0));
        c2d.fillStyle = g;
        c2d.beginPath();
        c2d.arc(mx, my, T * 0.9, 0, TAU);
        c2d.fill();
        starPath(c2d, mx, my, T * (0.22 + 0.04 * pulse), T * 0.08, 4, t * 1.2);
        c2d.fillStyle = '#fff8e6';
        c2d.fill();
      } else {
        c2d.strokeStyle = rgba('#ff8a9a', 0.34);
        c2d.lineWidth = Math.max(1.6, T * 0.07);
        c2d.setLineDash([T * 0.12, T * 0.3]);
        c2d.lineDashOffset = t * T * 0.6;
        c2d.beginPath();
        c2d.moveTo(ax, ay);
        c2d.lineTo(bx, by);
        c2d.stroke();
      }
      c2d.restore();
      // 共鸣距离提示（仅在本岛且距离接近阈值时显示在两人中点下方）
      if (dist > 0.5) {
        const mx = (ax + bx) / 2;
        const my = (ay + by) / 2 - T * 0.9;
        if (my > 16) {
          const txt = `${dist.toFixed(1)} / ${R.toFixed(1)}`;
          const fs = Math.max(9.5, Math.min(13, T * 0.34));
          c2d.font = `800 ${fs}px ${FONT_DISPLAY}`;
          c2d.textAlign = 'center';
          c2d.textBaseline = 'middle';
          const tw = c2d.measureText(txt).width;
          roundRectPath(c2d, mx - tw / 2 - fs, my - fs * 0.82, tw + fs * 2, fs * 1.64, fs * 0.82);
          c2d.fillStyle = 'rgba(7,6,18,0.72)';
          c2d.fill();
          c2d.strokeStyle = rgba(active ? pal.accent : '#ff8a9a', 0.7);
          c2d.lineWidth = 1;
          c2d.stroke();
          c2d.fillStyle = active ? pal.glow : '#ffb3bd';
          c2d.fillText(txt, mx, my + 0.5);
          c2d.textAlign = 'left';
          c2d.textBaseline = 'alphabetic';
        }
      }
    }

    /* ---------- Season 2：星链 / 守护者试炼 / 星图碎片 / 护盾 / 冲刺 ---------- */
    function drawChainTiles(t) {
      if (!world || !world.chainTiles?.length) return;
      const T = layout.tile;
      const pal = world.palette;
      const on = snap?.chain?.active === true;
      const pulse = 0.5 + 0.5 * Math.sin(t * 3.2);
      for (const tile of world.chainTiles) {
        const cx = layout.ox + tile.x * T;
        const cy = layout.oy + tile.y * T;
        c2d.save();
        if (on) {
          c2d.globalCompositeOperation = 'lighter';
          const g = c2d.createRadialGradient(cx, cy, 0, cx, cy, T * 0.9);
          g.addColorStop(0, rgba(pal.accent2, 0.34 + 0.1 * pulse));
          g.addColorStop(0.55, rgba(pal.accent, 0.16));
          g.addColorStop(1, rgba(pal.accent2, 0));
          c2d.fillStyle = g;
          c2d.fillRect(cx - T * 0.9, cy - T * 0.9, T * 1.8, T * 1.8);
          c2d.restore();
          c2d.save();
          c2d.strokeStyle = rgba(pal.glow, 0.85);
          c2d.lineWidth = Math.max(1.2, T * 0.06);
          roundRectPath(c2d, cx - T * 0.36, cy - T * 0.36, T * 0.72, T * 0.72, T * 0.2);
          c2d.stroke();
          c2d.fillStyle = rgba(pal.accent, 0.55 + 0.25 * pulse);
          starPath(c2d, cx, cy, T * 0.16, T * 0.06, 4, t * 1.2 + tile.x);
          c2d.fill();
        } else {
          c2d.setLineDash([T * 0.12, T * 0.14]);
          c2d.strokeStyle = rgba(pal.wall2, 0.5);
          c2d.lineWidth = Math.max(1, T * 0.045);
          roundRectPath(c2d, cx - T * 0.32, cy - T * 0.32, T * 0.64, T * 0.64, T * 0.18);
          c2d.stroke();
          c2d.setLineDash([]);
          c2d.fillStyle = rgba(pal.wall2, 0.4);
          c2d.font = `700 ${Math.max(7, T * 0.3)}px ${FONT_DISPLAY}`;
          c2d.textAlign = 'center';
          c2d.textBaseline = 'middle';
          c2d.fillText('∞', cx, cy + T * 0.02);
        }
        c2d.restore();
      }
    }

    function drawShards(t) {
      if (!world || !world.shards?.length) return;
      const T = layout.tile;
      const pal = world.palette;
      const got = new Set(Array.isArray(snap?.got?.shard) ? snap.got.shard : []);
      for (const sh of world.shards) {
        if (got.has(sh.id)) continue;
        const cx = layout.ox + sh.x * T;
        const cy = layout.oy + sh.y * T + Math.sin(t * 2.2 + sh.id) * T * 0.1;
        const pulse = 0.5 + 0.5 * Math.sin(t * 3 + sh.id * 1.7);
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        const g = c2d.createRadialGradient(cx, cy, 0, cx, cy, T * 1.2);
        g.addColorStop(0, rgba(pal.accent, 0.32 + 0.12 * pulse));
        g.addColorStop(1, rgba(pal.accent2, 0));
        c2d.fillStyle = g;
        c2d.beginPath();
        c2d.arc(cx, cy, T * 1.2, 0, TAU);
        c2d.fill();
        c2d.restore();
        c2d.save();
        c2d.translate(cx, cy);
        c2d.rotate(Math.sin(t * 1.4 + sh.id) * 0.2);
        c2d.strokeStyle = rgba(pal.glow, 0.9);
        c2d.lineWidth = Math.max(1.2, T * 0.05);
        c2d.fillStyle = rgba(mix(pal.accent, pal.accent2, 0.4), 0.85);
        diamondPath(c2d, 0, 0, T * 0.26, T * 0.34);
        c2d.fill();
        c2d.stroke();
        c2d.fillStyle = rgba('#fff8e6', 0.95);
        c2d.font = `900 ${Math.max(8, T * 0.3)}px ${FONT_DISPLAY}`;
        c2d.textAlign = 'center';
        c2d.textBaseline = 'middle';
        c2d.fillText('?', 0, T * 0.02);
        c2d.restore();
      }
    }

    function drawTrialArt(t) {
      if (!world || !(world.trial?.enabled || world.isFinale)) return;
      const T = layout.tile;
      const pal = world.palette;
      const tr = snap?.trial || null;
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.4);
      // 试炼印记 u / v
      const seals = [[world.trialSeals?.p1?.[0], 0, pal.accent], [world.trialSeals?.p2?.[0], 1, pal.accent2]];
      for (const [seal, slot, col] of seals) {
        if (!seal) continue;
        const cx = layout.ox + seal.x * T;
        const cy = layout.oy + seal.y * T;
        const on = tr?.seals?.[slot] === true;
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        const r = T * (on ? 1.25 : 0.95);
        const g = c2d.createRadialGradient(cx, cy, 0, cx, cy, r);
        g.addColorStop(0, rgba(col, on ? 0.5 : 0.22 + 0.1 * pulse));
        g.addColorStop(1, rgba(col, 0));
        c2d.fillStyle = g;
        c2d.beginPath();
        c2d.arc(cx, cy, r, 0, TAU);
        c2d.fill();
        c2d.restore();
        c2d.save();
        c2d.translate(cx, cy);
        c2d.strokeStyle = rgba(col, on ? 0.95 : 0.72);
        c2d.lineWidth = Math.max(1.4, T * 0.065);
        c2d.beginPath();
        c2d.arc(0, 0, T * 0.34, 0, TAU);
        c2d.stroke();
        c2d.setLineDash([T * 0.12, T * 0.1]);
        c2d.lineDashOffset = -t * T * 0.5;
        c2d.beginPath();
        c2d.arc(0, 0, T * 0.46, 0, TAU);
        c2d.stroke();
        c2d.setLineDash([]);
        c2d.fillStyle = rgba(col, on ? 0.95 : 0.8);
        c2d.font = `900 ${Math.max(9, T * 0.4)}px ${FONT_DISPLAY}`;
        c2d.textAlign = 'center';
        c2d.textBaseline = 'middle';
        c2d.fillText(slot === 0 ? 'u' : 'v', 0, T * 0.03);
        c2d.restore();
      }
      // 织星兽（祭坛 Z）
      if (world.altar) {
        const cx = layout.ox + world.altar.x * T;
        const cy = layout.oy + world.altar.y * T;
        const done = tr?.done === true;
        const active = tr?.active === true;
        const bob = Math.sin(t * (active ? 4.6 : 1.6)) * T * 0.08;
        const col = done ? pal.accent : active ? pal.accent2 : mix(pal.accent2, pal.wall2, 0.35);
        const glowR = T * (done ? 2.6 : active ? 2.9 : 1.9);
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        const g = c2d.createRadialGradient(cx, cy + bob, 0, cx, cy + bob, glowR);
        g.addColorStop(0, rgba(col, done ? 0.42 : active ? 0.5 : 0.24 + 0.08 * pulse));
        g.addColorStop(0.5, rgba(col, 0.14));
        g.addColorStop(1, rgba(col, 0));
        c2d.fillStyle = g;
        c2d.beginPath();
        c2d.arc(cx, cy + bob, glowR, 0, TAU);
        c2d.fill();
        c2d.restore();
        c2d.save();
        c2d.translate(cx, cy + bob);
        for (const sgn of [-1, 1]) {
          c2d.beginPath();
          c2d.moveTo(sgn * T * 0.34, -T * 0.2);
          c2d.quadraticCurveTo(sgn * T * 0.62, -T * 0.66, sgn * T * 0.42, -T * 0.78);
          c2d.quadraticCurveTo(sgn * T * 0.3, -T * 0.5, sgn * T * 0.16, -T * 0.3);
          c2d.closePath();
          c2d.fillStyle = rgba(mix(col, '#ffffff', 0.16), 0.88);
          c2d.fill();
        }
        c2d.beginPath();
        c2d.ellipse(0, 0, T * 0.52, T * 0.46, 0, 0, TAU);
        const bg = c2d.createRadialGradient(-T * 0.14, -T * 0.18, T * 0.05, 0, 0, T * 0.6);
        bg.addColorStop(0, rgba(mix(col, '#ffffff', 0.45), 0.96));
        bg.addColorStop(0.6, rgba(col, 0.92));
        bg.addColorStop(1, rgba(mix(col, pal.deep, 0.55), 0.96));
        c2d.fillStyle = bg;
        c2d.fill();
        c2d.strokeStyle = rgba(pal.glow, 0.65);
        c2d.lineWidth = Math.max(1, T * 0.045);
        c2d.stroke();
        for (const sgn of [-1, 1]) {
          c2d.beginPath();
          c2d.ellipse(sgn * T * 0.18, -T * 0.04, T * 0.075, done ? T * 0.03 : T * 0.095, 0, 0, TAU);
          c2d.fillStyle = done ? rgba(pal.glow, 0.9) : rgba('#0a0820', 0.92);
          c2d.fill();
          if (!done) {
            c2d.beginPath();
            c2d.arc(sgn * T * 0.18 - T * 0.02, -T * 0.075, T * 0.03, 0, TAU);
            c2d.fillStyle = 'rgba(255,255,255,0.92)';
            c2d.fill();
          }
        }
        c2d.fillStyle = rgba(done ? '#fff8e6' : pal.glow, done ? 0.95 : 0.6 + 0.3 * pulse);
        starPath(c2d, 0, -T * 0.24, T * 0.11, T * 0.04, 4, t * (done ? 0.4 : 1.1));
        c2d.fill();
        c2d.strokeStyle = rgba(col, 0.7);
        c2d.lineWidth = Math.max(1.2, T * 0.05);
        c2d.lineCap = 'round';
        c2d.beginPath();
        for (let i = 0; i <= 10; i += 1) {
          const u = i / 10;
          const x = T * 0.42 + u * T * 0.3;
          const y = T * 0.16 + Math.sin(u * 5 + t * (active ? 5 : 2)) * T * 0.12 * (0.4 + u);
          if (i === 0) c2d.moveTo(x, y);
          else c2d.lineTo(x, y);
        }
        c2d.stroke();
        c2d.restore();
      }
      // 三枚星辉节点
      if (world.trial?.nodes?.length) {
        const n = world.trial.nodes.length;
        const cur = clamp(num(tr?.node, 0), 0, n);
        for (let i = 0; i < n; i += 1) {
          const node = world.trial.nodes[i];
          const cx = layout.ox + node.x * T;
          const cy = layout.oy + node.y * T;
          const lit = tr?.nodes?.[i] === true;
          const now = tr?.active === true && i === cur;
          const col = lit ? pal.accent : now ? pal.accent2 : pal.wall2;
          const rr = T * world.trial.nodeRadius;
          c2d.save();
          if (now) {
            c2d.strokeStyle = rgba(pal.accent2, 0.35 + 0.2 * pulse);
            c2d.lineWidth = Math.max(1, T * 0.035);
            c2d.setLineDash([T * 0.16, T * 0.14]);
            c2d.lineDashOffset = -t * T * 0.6;
            c2d.beginPath();
            c2d.arc(cx, cy, rr, 0, TAU);
            c2d.stroke();
            c2d.setLineDash([]);
            c2d.globalCompositeOperation = 'lighter';
            const g = c2d.createRadialGradient(cx, cy, 0, cx, cy, T * 1.5);
            g.addColorStop(0, rgba(pal.accent2, 0.26 + 0.12 * pulse));
            g.addColorStop(1, rgba(pal.accent2, 0));
            c2d.fillStyle = g;
            c2d.beginPath();
            c2d.arc(cx, cy, T * 1.5, 0, TAU);
            c2d.fill();
          }
          c2d.restore();
          c2d.save();
          c2d.translate(cx, cy + (lit ? 0 : Math.sin(t * 2.6 + i) * T * 0.08));
          c2d.globalCompositeOperation = 'lighter';
          const g2 = c2d.createRadialGradient(0, 0, 0, 0, 0, T * (lit ? 1.05 : now ? 0.9 : 0.6));
          g2.addColorStop(0, rgba(col, lit ? 0.6 : now ? 0.42 : 0.16));
          g2.addColorStop(1, rgba(col, 0));
          c2d.fillStyle = g2;
          c2d.beginPath();
          c2d.arc(0, 0, T * 1.05, 0, TAU);
          c2d.fill();
          c2d.globalCompositeOperation = 'source-over';
          c2d.fillStyle = lit ? rgba(pal.glow, 0.98) : rgba(col, now ? 0.9 : 0.5);
          starPath(c2d, 0, 0, T * (lit ? 0.3 : 0.24), T * (lit ? 0.1 : 0.085), 4, t * (lit ? 0.5 : 1.3) + i * 0.6);
          c2d.fill();
          if (lit) {
            c2d.strokeStyle = rgba('#ffffff', 0.85);
            c2d.lineWidth = Math.max(1, T * 0.04);
            c2d.beginPath();
            c2d.arc(0, 0, T * 0.36, 0, TAU);
            c2d.stroke();
          }
          c2d.restore();
        }
      }
    }

    function drawChainLink(t) {
      if (!world || !snap?.players || snap.players.length < 2) return;
      const T = layout.tile;
      const pal = world.palette;
      const a0 = smoothedTilePos(0);
      const a1 = smoothedTilePos(1);
      const s0 = screenOfTile(a0.x, a0.y);
      const s1 = screenOfTile(a1.x, a1.y);
      const d = Math.hypot(a0.x - a1.x, a0.y - a1.y);
      const on = snap.chain?.active === true;
      const radius = num(snap.chain?.radius, 3);
      // 星链范围内圈（终章 / 试炼进行时提示 3 格距离）
      if (on && (world.isFinale || snap.trial?.active)) {
        c2d.save();
        c2d.setLineDash([T * 0.18, T * 0.18]);
        c2d.lineDashOffset = -t * T * 0.5;
        c2d.strokeStyle = rgba(pal.accent2, snap.trial?.active ? 0.26 : 0.12);
        c2d.lineWidth = Math.max(1, T * 0.035);
        c2d.beginPath();
        c2d.arc(s1.x, s1.y, radius * T, 0, TAU);
        c2d.stroke();
        c2d.restore();
      }
      if (on && d > 0.35) {
        const mx = (s0.x + s1.x) / 2;
        const my = (s0.y + s1.y) / 2 - T * 0.35;
        const alpha = clamp(1 - d / (radius + 0.6), 0.25, 1);
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        const g = c2d.createLinearGradient(s0.x, s0.y, s1.x, s1.y);
        g.addColorStop(0, rgba(pal.accent, 0.7 * alpha));
        g.addColorStop(0.5, rgba(pal.glow, 0.9 * alpha));
        g.addColorStop(1, rgba(pal.accent2, 0.7 * alpha));
        c2d.strokeStyle = g;
        c2d.lineWidth = Math.max(1.6, T * 0.075);
        c2d.lineCap = 'round';
        c2d.beginPath();
        c2d.moveTo(s0.x, s0.y);
        c2d.quadraticCurveTo(mx, my, s1.x, s1.y);
        c2d.stroke();
        c2d.strokeStyle = rgba('#ffffff', 0.7 * alpha);
        c2d.lineWidth = Math.max(0.8, T * 0.03);
        c2d.setLineDash([T * 0.18, T * 0.22]);
        c2d.lineDashOffset = -t * T * 1.6;
        c2d.beginPath();
        c2d.moveTo(s0.x, s0.y);
        c2d.quadraticCurveTo(mx, my, s1.x, s1.y);
        c2d.stroke();
        c2d.setLineDash([]);
        c2d.fillStyle = rgba('#fffbe8', 0.95);
        starPath(c2d, mx, my, T * 0.16, T * 0.055, 4, t * 1.8);
        c2d.fill();
        c2d.restore();
      }
    }

    function drawWard(t) {
      if (!world || !snap?.ward?.active) return;
      const T = layout.tile;
      const pal = world.palette;
      const w = snap.ward;
      const p2 = smoothedTilePos(1);
      const s = screenOfTile(p2.x, p2.y);
      const pulse = 0.5 + 0.5 * Math.sin(t * 5.2);
      const r = num(w.radius, 2) * T;
      c2d.save();
      c2d.globalCompositeOperation = 'lighter';
      const g = c2d.createRadialGradient(s.x, s.y, r * 0.35, s.x, s.y, r);
      g.addColorStop(0, rgba(pal.accent2, 0.05));
      g.addColorStop(0.82, rgba(pal.accent2, 0.14 + 0.05 * pulse));
      g.addColorStop(1, rgba(pal.accent2, 0.04));
      c2d.fillStyle = g;
      c2d.beginPath();
      c2d.arc(s.x, s.y, r, 0, TAU);
      c2d.fill();
      c2d.strokeStyle = rgba('#d9fbff', 0.72 + 0.18 * pulse);
      c2d.lineWidth = Math.max(1.4, T * 0.06);
      c2d.beginPath();
      c2d.arc(s.x, s.y, r, 0, TAU);
      c2d.stroke();
      c2d.setLineDash([T * 0.2, T * 0.16]);
      c2d.lineDashOffset = t * T * 0.9;
      c2d.strokeStyle = rgba(pal.accent, 0.6);
      c2d.lineWidth = Math.max(1, T * 0.04);
      c2d.beginPath();
      c2d.arc(s.x, s.y, r * 0.86, 0, TAU);
      c2d.stroke();
      c2d.setLineDash([]);
      c2d.restore();
    }

    function drawDashTrail(t) {
      if (!world || !snap?.players) return;
      const T = layout.tile;
      for (const p of snap.players) {
        if (p.dashing !== true) continue;
        const sp = screenOfTile(smoothedTilePos(p.slot).x, smoothedTilePos(p.slot).y);
        const sgn = p.face === -1 ? -1 : 1;
        c2d.save();
        c2d.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 5; i += 1) {
          const y = sp.y - T * 0.42 + i * T * 0.2;
          const len = T * (1.4 + i * 0.22);
          const g = c2d.createLinearGradient(sp.x - sgn * len, y, sp.x, y);
          g.addColorStop(0, rgba(PLAYER_COLORS[p.slot], 0));
          g.addColorStop(1, rgba(PLAYER_COLORS[p.slot], 0.7));
          c2d.strokeStyle = g;
          c2d.lineWidth = Math.max(1.4, T * 0.07);
          c2d.lineCap = 'round';
          c2d.beginPath();
          c2d.moveTo(sp.x - sgn * len, y);
          c2d.lineTo(sp.x + sgn * T * 0.2, y);
          c2d.stroke();
        }
        c2d.restore();
      }
    }

    function drawPlayer(slot, t) {
      if (!world) return;
      const T = layout.tile;
      const pal = world.palette;
      const p = smoothedTilePos(slot);
      const st = snap?.players?.find((x) => Number(x?.slot) === slot);
      const stun = st ? num(st.stun, 0) > 0 : false;
      const armed = st?.armed === true;
      const col = PLAYER_COLORS[slot];
      const soft = PLAYER_SOFT[slot];
      const dark = PLAYER_DARK[slot];
      const x = layout.ox + p.x * T;
      const yBase = layout.oy + p.y * T;
      const moving = st?.moving === true && !stun;
      const bob = stun ? 0 : moving ? Math.sin(t * 13 + slot * 1.7) * T * 0.05 : Math.sin(t * 2.2 + slot * 2) * T * 0.035;
      const y = yBase - T * 0.08 + bob;
      const R = T * 0.62;
      const local = slot === mySlot;
      // 影子
      c2d.save();
      c2d.fillStyle = 'rgba(0,0,0,0.34)';
      c2d.beginPath();
      c2d.ellipse(x, yBase + T * 0.3, R * 0.82, R * 0.34, 0, 0, TAU);
      c2d.fill();
      c2d.restore();
      // 光晕
      c2d.save();
      c2d.globalCompositeOperation = 'lighter';
      const haloR = R * (stun ? 1.4 : 2.15);
      const g = c2d.createRadialGradient(x, y, 0, x, y, haloR);
      g.addColorStop(0, rgba(col, armed ? 0.62 : 0.44));
      g.addColorStop(0.5, rgba(col, 0.14));
      g.addColorStop(1, rgba(col, 0));
      c2d.fillStyle = g;
      c2d.beginPath();
      c2d.arc(x, y, haloR, 0, TAU);
      c2d.fill();
      c2d.restore();
      // 脚下的光环（本地玩家实线 + 双圈；搭档虚线）
      c2d.save();
      c2d.lineWidth = Math.max(1.4, T * 0.065);
      c2d.strokeStyle = rgba(col, local ? 0.9 : 0.6);
      if (!local) c2d.setLineDash([T * 0.16, T * 0.14]);
      c2d.beginPath();
      c2d.ellipse(x, yBase + T * 0.28, R * 0.95, R * 0.4, 0, 0, TAU);
      c2d.stroke();
      c2d.restore();
      if (local) {
        c2d.save();
        c2d.strokeStyle = rgba(soft, 0.45 + 0.2 * Math.sin(t * 3));
        c2d.lineWidth = Math.max(1, T * 0.04);
        c2d.beginPath();
        c2d.ellipse(x, yBase + T * 0.28, R * 1.2, R * 0.5, 0, 0, TAU);
        c2d.stroke();
        c2d.restore();
      }
      c2d.save();
      if (stun) c2d.globalAlpha = 0.62;
      const face = facing[slot] || { x: 0, y: 1 };
      // 披风小尾巴（朝移动反方向飘）
      c2d.beginPath();
      c2d.moveTo(x - face.x * R * 0.4, y + R * 0.35);
      c2d.quadraticCurveTo(x - face.x * R * 1.25 - face.y * R * 0.5, y + R * 0.5 + Math.sin(t * 7 + slot) * R * 0.16, x - face.x * R * 1.05 + face.y * R * 0.62, y + R * 0.74 + Math.cos(t * 6 + slot) * R * 0.1);
      c2d.quadraticCurveTo(x - face.x * R * 0.5 + face.y * R * 0.45, y + R * 0.58, x - face.x * R * 0.2, y + R * 0.52);
      c2d.closePath();
      c2d.fillStyle = rgba(col, 0.78);
      c2d.fill();
      // 身体（连帽斗篷）
      const bodyGrad = c2d.createRadialGradient(x - R * 0.22, y - R * 0.35, R * 0.1, x, y, R * 1.08);
      bodyGrad.addColorStop(0, soft);
      bodyGrad.addColorStop(0.35, col);
      bodyGrad.addColorStop(1, dark);
      c2d.beginPath();
      c2d.moveTo(x, y - R * 0.98);
      c2d.bezierCurveTo(x + R * 0.72, y - R * 0.92, x + R * 0.96, y - R * 0.1, x + R * 0.76, y + R * 0.55);
      c2d.bezierCurveTo(x + R * 0.5, y + R * 0.86, x - R * 0.5, y + R * 0.86, x - R * 0.76, y + R * 0.55);
      c2d.bezierCurveTo(x - R * 0.96, y - R * 0.1, x - R * 0.72, y - R * 0.92, x, y - R * 0.98);
      c2d.closePath();
      c2d.fillStyle = bodyGrad;
      c2d.fill();
      c2d.strokeStyle = rgba('#fff4e6', 0.82);
      c2d.lineWidth = Math.max(1.2, T * 0.06);
      c2d.stroke();
      // 兜帽尖
      c2d.beginPath();
      c2d.moveTo(x - R * 0.34, y - R * 0.82);
      c2d.quadraticCurveTo(x - R * 0.1, y - R * 1.36, x + R * 0.3, y - R * 0.86);
      c2d.quadraticCurveTo(x, y - R * 1.0, x - R * 0.34, y - R * 0.82);
      c2d.closePath();
      c2d.fillStyle = col;
      c2d.fill();
      c2d.strokeStyle = rgba('#fff4e6', 0.7);
      c2d.lineWidth = Math.max(1, T * 0.045);
      c2d.stroke();
      // 脸
      const fx = x + face.x * R * 0.1;
      const fy = y - R * 0.06 + face.y * R * 0.05;
      c2d.beginPath();
      c2d.ellipse(fx, fy, R * 0.5, R * 0.46, 0, 0, TAU);
      c2d.fillStyle = '#fff1de';
      c2d.fill();
      c2d.strokeStyle = rgba(dark, 0.55);
      c2d.lineWidth = Math.max(1, T * 0.04);
      c2d.stroke();
      // 眼睛（会眨）
      const blink = ((t + slot * 1.37) % 3.9) < 0.13;
      const ex = fx + face.x * R * 0.15;
      const ey = fy + face.y * R * 0.12 + R * 0.02;
      c2d.fillStyle = '#2a1a2e';
      if (blink) {
        c2d.strokeStyle = '#2a1a2e';
        c2d.lineWidth = Math.max(1.2, R * 0.09);
        c2d.lineCap = 'round';
        c2d.beginPath();
        c2d.moveTo(ex - R * 0.24, ey);
        c2d.lineTo(ex - R * 0.09, ey);
        c2d.moveTo(ex + R * 0.09, ey);
        c2d.lineTo(ex + R * 0.24, ey);
        c2d.stroke();
      } else {
        c2d.beginPath();
        c2d.arc(ex - R * 0.17, ey, Math.max(1.2, R * 0.085), 0, TAU);
        c2d.arc(ex + R * 0.17, ey, Math.max(1.2, R * 0.085), 0, TAU);
        c2d.fill();
        c2d.fillStyle = rgba('#ffffff', 0.85);
        c2d.beginPath();
        c2d.arc(ex - R * 0.14, ey - R * 0.03, Math.max(0.6, R * 0.03), 0, TAU);
        c2d.arc(ex + R * 0.2, ey - R * 0.03, Math.max(0.6, R * 0.03), 0, TAU);
        c2d.fill();
      }
      // 腮红
      c2d.fillStyle = rgba('#ff8fa8', 0.5);
      c2d.beginPath();
      c2d.arc(ex - R * 0.34, ey + R * 0.14, R * 0.09, 0, TAU);
      c2d.arc(ex + R * 0.34, ey + R * 0.14, R * 0.09, 0, TAU);
      c2d.fill();
      // 胸前的小星徽
      starPath(c2d, x - face.x * R * 0.05, y + R * 0.42, R * 0.17, R * 0.06, 4, t * 0.5);
      c2d.fillStyle = rgba('#fff4e6', 0.92);
      c2d.fill();
      c2d.restore();
      // 头顶星饰（本地玩家是金色，搭档是银白）
      const starY = y - R * 1.5 + Math.sin(t * 2.4 + slot * 1.3) * T * 0.06;
      starPath(c2d, x + R * 0.72, starY, R * 0.22, R * 0.075, 4, t * 0.8 + slot);
      c2d.fillStyle = local ? '#ffe08a' : '#f2fbff';
      c2d.fill();
      c2d.strokeStyle = rgba(col, 0.9);
      c2d.lineWidth = Math.max(0.8, T * 0.035);
      c2d.stroke();
      // 眩晕星星
      if (stun) {
        for (let k = 0; k < 3; k += 1) {
          const a = t * 5 + (k * TAU) / 3;
          starPath(c2d, x + Math.cos(a) * R * 0.85, y - R * 1.35 + Math.sin(a) * R * 0.3, R * 0.16, R * 0.06, 4, a);
          c2d.fillStyle = '#ffe08a';
          c2d.fill();
        }
      }
      // 名字标签
      drawPlayerLabel(slot, x, yBase, R, local);
    }

    function drawPlayerLabel(slot, x, yBase, R, local) {
      const T = layout.tile;
      const col = PLAYER_COLORS[slot];
      const name = playerName(slot);
      const raw = `${local ? '你 · ' : ''}${name}`;
      const label = [...raw].slice(0, 9).join('');
      const fs = Math.max(9.5, Math.min(13, T * 0.36));
      c2d.font = `800 ${fs}px ${FONT_UI}`;
      c2d.textAlign = 'left';
      c2d.textBaseline = 'middle';
      const tw = c2d.measureText(label).width;
      const bh = fs * 1.7;
      const bw = tw + bh * 0.95;
      const bx = clamp(x - bw / 2, 4, W - bw - 4);
      const by = yBase - R * 2.15 - bh;
      // 小尖角
      c2d.beginPath();
      c2d.moveTo(x - bh * 0.28, by + bh - 1);
      c2d.lineTo(x, by + bh + bh * 0.34);
      c2d.lineTo(x + bh * 0.28, by + bh - 1);
      c2d.closePath();
      c2d.fillStyle = 'rgba(7,6,18,0.82)';
      c2d.fill();
      roundRectPath(c2d, bx, by, bw, bh, bh / 2);
      c2d.fillStyle = 'rgba(7,6,18,0.82)';
      c2d.fill();
      c2d.strokeStyle = rgba(col, local ? 0.95 : 0.7);
      c2d.lineWidth = 1.1;
      c2d.stroke();
      c2d.beginPath();
      c2d.arc(bx + bh * 0.5, by + bh * 0.52, fs * 0.22, 0, TAU);
      c2d.fillStyle = col;
      c2d.fill();
      c2d.fillStyle = '#fff4e6';
      c2d.fillText(label, bx + bh * 0.86, by + bh * 0.56);
      c2d.textAlign = 'left';
      c2d.textBaseline = 'alphabetic';
    }

    function drawFog(t) {
      if (!world) return;
      const pal = world.palette;
      const style = world.style;
      if (style !== 'fog' && style !== 'glass' && style !== 'astral') return;
      const T = layout.tile;
      const strength = style === 'fog' ? 1 : style === 'glass' ? 0.38 : 0.32;
      c2d.save();
      c2d.globalCompositeOperation = 'screen';
      for (let i = 0; i < 5; i += 1) {
        const dir = i % 2 === 0 ? 1 : -1;
        const speed = 7 + i * 2.2;
        const span = W + 360;
        let fx = ((hash2(i, 1, 31) * span + dir * t * speed) % span + span) % span - 180;
        const fy = layout.oy + layout.mapH * (0.12 + hash2(i, 2, 37) * 0.78) + Math.sin(t * 0.25 + i * 1.6) * T * 0.7;
        const rx = Math.max(160, W * (0.22 + hash2(i, 3, 41) * 0.16));
        const ry = Math.max(50, layout.mapH * (0.16 + hash2(i, 4, 43) * 0.12));
        const g = c2d.createRadialGradient(fx, fy, 0, fx, fy, rx);
        const a = (style === 'fog' ? 0.17 : 0.1) * strength * (0.8 + 0.2 * Math.sin(t * 0.4 + i));
        g.addColorStop(0, rgba(pal.mist, a));
        g.addColorStop(0.55, rgba(pal.mist, a * 0.45));
        g.addColorStop(1, rgba(pal.mist, 0));
        c2d.save();
        c2d.translate(fx, fy);
        c2d.scale(1, ry / rx);
        c2d.translate(-fx, -fy);
        c2d.fillStyle = g;
        c2d.fillRect(fx - rx, fy - rx, rx * 2, rx * 2);
        c2d.restore();
      }
      c2d.restore();
    }

    function drawVignette() {
      if (!vignetteGrad) {
        vignetteGrad = c2d.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.36, W / 2, H / 2, Math.max(W, H) * 0.72);
        vignetteGrad.addColorStop(0, 'rgba(0,0,0,0)');
        vignetteGrad.addColorStop(0.7, 'rgba(0,0,0,0.2)');
        vignetteGrad.addColorStop(1, 'rgba(0,0,0,0.56)');
      }
      c2d.fillStyle = vignetteGrad;
      c2d.fillRect(0, 0, W, H);
    }

    function drawIslandScene(t) {
      if (!world || !layout.mapW) return;
      const T = layout.tile;
      const pal = world.palette;
      // 岛下光晕
      c2d.save();
      c2d.globalCompositeOperation = 'lighter';
      c2d.translate(layout.ox + layout.mapW / 2, layout.oy + layout.mapH / 2);
      c2d.scale(1, layout.mapH / Math.max(1, layout.mapW));
      const halo = c2d.createRadialGradient(0, 0, layout.mapW * 0.2, 0, 0, layout.mapW * 0.7);
      halo.addColorStop(0, rgba(pal.accent2, 0.16));
      halo.addColorStop(0.58, rgba(pal.accent, 0.07));
      halo.addColorStop(1, rgba(pal.accent2, 0));
      c2d.fillStyle = halo;
      c2d.beginPath();
      c2d.arc(0, 0, layout.mapW * 0.7, 0, TAU);
      c2d.fill();
      c2d.restore();
      // 静态地图按高分辨率绘制、按当前镜头缩放（放大跟随时保持清晰）
      if (staticCanvas) {
        c2d.drawImage(staticCanvas, layout.ox, layout.oy, world.w * layout.tile, world.h * layout.tile);
      }
      drawWaterShimmer(t);
      drawLinkLines(t);
      drawBridge(t);
      drawPlates(t);
      drawRunes(t);
      drawHazards(t);
      drawGates(t);
      drawLanterns(t);
      drawBeacon(t);
      drawCollectibles(t);
      drawResonance(t);
      // Season 2：星链桥 / 星图碎片 / 守护者试炼（印记·织星兽·星辉）/ 星链连线 / 护盾 / 冲刺拖尾
      drawChainTiles(t);
      drawShards(t);
      drawTrialArt(t);
      drawChainLink(t);
      drawWard(t);
      drawDashTrail(t);
      // 玩家（P2 先画，P1 在上；本地玩家最后画）
      const order = mySlot === 0 ? [1, 0] : [0, 1];
      for (const slot of order) drawPlayer(slot, t);
      drawBeaconRays(t);
      drawParticles();
      drawFog(t);
    }

    function drawFrame() {
      if (destroyed) return;
      const pal = palSafe();
      c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      c2d.clearRect(0, 0, W, H);
      c2d.save();
      if (shake.t > 0) {
        const k = shake.t / Math.max(0.001, shake.dur);
        c2d.translate((Math.random() * 2 - 1) * shake.mag * k, (Math.random() * 2 - 1) * shake.mag * k);
      }
      drawBackground(time);
      const inMenu = !snap || snap.status !== 'playing';
      if (inMenu) drawMenuScene(time);
      else drawIslandScene(time);
      c2d.restore();
      if (flash.a > 0) {
        c2d.fillStyle = rgba(flash.color, clamp(flash.a, 0, 0.85));
        c2d.fillRect(0, 0, W, H);
      }
      drawVignette();
      // 画布内的小标题（菜单背景中隐约的英文标识）
      if (inMenu) {
        c2d.save();
        c2d.globalAlpha = 0.5;
        c2d.font = `900 ${Math.max(28, Math.min(64, W * 0.06))}px ${FONT_DISPLAY}`;
        c2d.textAlign = 'center';
        c2d.fillStyle = rgba(pal.accent, 0.18);
        c2d.fillText('STAR ISLES', W / 2, H * 0.13);
        c2d.font = `700 ${Math.max(10, Math.min(15, W * 0.013))}px ${FONT_DISPLAY}`;
        c2d.fillStyle = rgba('#fff4e6', 0.26);
        c2d.fillText('TWO TRAVELERS · SIX ISLES · ONE NIGHT SEA', W / 2, H * 0.13 + Math.max(18, Math.min(30, W * 0.026)));
        c2d.restore();
      }
    }

    /* ---------- 主循环 ---------- */
    function frame(ts) {
      if (destroyed) return;
      const now = typeof ts === 'number' ? ts : performance.now();
      const dt = lastTs ? Math.min(0.05, Math.max(0, (now - lastTs) / 1000)) : 0.016;
      lastTs = now;
      try {
        updateFrame(dt);
        updateCamera(dt);
        refreshActButton();
        drawFrame();
        flushMove(performance.now());
      } catch (err) {
        if (!drawWarned) {
          drawWarned = true;
          console.warn('[star-isles] 渲染出错', err);
        }
      }
      rafId = requestAnimationFrame(frame);
    }

    /* ---------- 测试钩子（只读状态 + 通过正常输入通道驱动） ---------- */
    const hook = {
      version: 1,
      game: GAME_ID,
      get snapshot() {
        return snap;
      },
      get save() {
        return snap?.save || null;
      },
      get state() {
        return {
          status: snap?.status || 'boot',
          menuVisible,
          island: snap?.status === 'playing' ? activeIsland : null,
          islandNo: snap?.status === 'playing' ? activeIsland + 1 : null,
          islandName: snap?.status === 'playing' ? world?.name || '' : '',
          cleared: snap?.cleared ?? 0,
          islandCleared: snap?.islandCleared === true,
          mode: snap?.mode || 'campaign',
          finale: Boolean(world?.isFinale || world?.trial?.enabled),
          over,
          result,
          mySlot,
          gotStar: snap?.got?.star?.length ?? 0,
          gotMemo: snap?.got?.memo?.length ?? 0,
          gotShard: snap?.got?.shard?.length ?? 0,
          starTotal: world?.stars?.length ?? 0,
          memoTotal: world?.memos?.length ?? 0,
          shardTotal: world?.shards?.length ?? 0,
          rating: snap?.rating ?? 0,
          chain: snap?.chain || null,
          skill: snap?.skill || null,
          ward: snap?.ward || null,
          trial: snap?.trial || null,
          trialNodes: world?.trial?.nodes?.length ?? 0,
          players: snap?.players || [],
          save: snap?.save || null,
          bridge: snap?.bridge || null,
          gates: snap?.gates || null,
          beacon: snap?.beacon || null,
          lanterns: snap?.lanterns || null,
          runes: snap?.runes || null,
          view: {
            zoomable,
            zoomed: zoomMode,
            tile: Math.round(layout.tile * 10) / 10,
            ox: Math.round(layout.ox),
            oy: Math.round(layout.oy),
            mapW: Math.round(layout.mapW),
            mapH: Math.round(layout.mapH),
            topPad: layout.topPad,
            bottomPad: layout.bottomPad,
            W,
            H,
          },
        };
      },
      // 以下都是把正常输入交给服务器校验（移动/互动/存档），不是绕过：
      move(x, y) {
        sendInput({ type: 'move', x: Number(x), y: Number(y) });
      },
      stop() {
        sendInput({ type: 'move', x: 0, y: 0 });
      },
      interact() {
        sendInput({ type: 'interact' });
      },
      skill() {
        sendInput({ type: 'skill' });
      },
      trialEnter(slot) {
        sendInput({ type: 'trial:enter', slot: Number(slot) || 1 });
      },
      saveAction(type, slot) {
        if (type === 'save:new' || type === 'save:load' || type === 'save:delete') sendInput({ type, slot: Number(slot) });
      },
    };
    try {
      window.__starIsles = hook;
    } catch {
      /* ignore */
    }

    /* ---------- 生命周期 ---------- */
    applyPaletteClass();
    resize();
    window.addEventListener('resize', resize);
    rafId = requestAnimationFrame(frame);
    playSfx('whoosh', { gain: 0.2 });

    return {
      onState,
      onEvent: handleEvent,
      onOver,
      destroy() {
        if (destroyed) return;
        destroyed = true;
        cancelAnimationFrame(rafId);
        clearTimeout(introTimer);
        clearTimeout(loreTimer);
        clearTimeout(toastTimer);
        clearTimeout(bannerTimer);
        window.removeEventListener('resize', resize);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onWindowBlur);
        document.removeEventListener('visibilitychange', onVisibility);
        try {
          resizeObserver?.disconnect();
        } catch {
          /* ignore */
        }
        try {
          el.stick?.removeEventListener('pointerdown', onStickDown);
        } catch {
          /* ignore */
        }
        try {
          saveMenu.destroy();
        } catch {
          /* ignore */
        }
        root.remove();
        if (window.__starIsles === hook) {
          try {
            delete window.__starIsles;
          } catch {
            window.__starIsles = undefined;
          }
        }
      },
    };
  },
};
