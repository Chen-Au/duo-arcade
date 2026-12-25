// 《万物皆可借》BORROWED WONDERS — 三幕主题布景（借物铺 / 浮空夜市 / 星光钟楼）
// 由 world.js 调用：decorateShop(world) / decorateMarket(world) / decorateTower(world)
// 全部几何合批进 world.decor / world.emissive / world.shiny，发光点进 world.glow。
import * as THREE from '../vendor/three/three.module.min.js';
import { GEO, GeoBatch, seeded, clamp, shade } from './materials.js';

const TAU = Math.PI * 2;

/* ------------------------------ 本地工具 ------------------------------ */
function boxUV(w, h, d, tile = 2) {
  const geo = new THREE.BoxGeometry(w, h, d);
  const uv = geo.attributes.uv;
  const sizes = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    for (let i = 0; i < 4; i++) {
      const idx = f * 4 + i;
      uv.setXY(idx, (uv.getX(idx) * sizes[f][0]) / tile, (uv.getY(idx) * sizes[f][1]) / tile);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

function topAtLocal(platforms, x, z, margin = 0.05) {
  let best = -Infinity;
  for (const p of platforms) {
    if (!p) continue;
    if (Math.abs(x - p.x) <= p.w / 2 + margin && Math.abs(z - p.z) <= p.d / 2 + margin) {
      const top = p.y + p.h / 2;
      if (top > best) best = top;
    }
  }
  return Number.isFinite(best) ? best : null;
}

function addWall(w, mat, x, y, z, sx, sy, sz, tile = 3, cast = false) {
  const m = new THREE.Mesh(boxUV(sx, sy, sz, tile), mat);
  m.position.set(x, y, z);
  m.castShadow = cast;
  m.receiveShadow = true;
  w.scene.add(m);
  return m;
}

function signPlane(w, tex, x, y, z, sw, sh, ry = 0) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(sw, sh), new THREE.MeshBasicMaterial({
    map: tex, transparent: true, fog: false, depthWrite: false, side: THREE.DoubleSide,
  }));
  m.position.set(x, y, z);
  m.rotation.y = ry;
  m.renderOrder = 4;
  w.scene.add(m);
  return m;
}

function signTexture(main, sub) {
  const cv = document.createElement('canvas');
  cv.width = 1024;
  cv.height = 256;
  const ctx = cv.getContext('2d');
  const w = 1024;
  const h = 256;
  const rr = (x, y, ww, hh, r) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + ww, y, x + ww, y + hh, r);
    ctx.arcTo(x + ww, y + hh, x, y + hh, r);
    ctx.arcTo(x, y + hh, x, y, r);
    ctx.arcTo(x, y, x + ww, y, r);
    ctx.closePath();
  };
  const star = (cx, cy, outer, inner, n) => {
    ctx.beginPath();
    for (let i = 0; i < n * 2; i++) {
      const r = i % 2 === 0 ? outer : inner;
      const a = (i / (n * 2)) * TAU - Math.PI / 2;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#3d246c');
  g.addColorStop(0.5, '#2a1852');
  g.addColorStop(1, '#1c103c');
  ctx.fillStyle = g;
  rr(6, 6, w - 12, h - 12, 56);
  ctx.fill();
  ctx.strokeStyle = '#ffcf6e';
  ctx.lineWidth = 10;
  rr(16, 16, w - 32, h - 32, 48);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,207,110,0.4)';
  ctx.lineWidth = 3;
  rr(30, 30, w - 60, h - 60, 38);
  ctx.stroke();
  ctx.fillStyle = '#ffcf6e';
  for (const [x, y, s] of [[88, h / 2, 30], [w - 88, h / 2, 30], [w / 2 - 318, 58, 13], [w / 2 + 318, 58, 13]]) {
    star(x, y, s, s * 0.45, 5);
    ctx.fill();
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffe9b8';
  ctx.font = 'bold 112px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "SimHei", sans-serif';
  ctx.shadowColor = 'rgba(255,180,80,0.65)';
  ctx.shadowBlur = 18;
  ctx.fillText(main, w / 2, 108);
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#c9a2ff';
  ctx.font = '600 32px Georgia, "Times New Roman", serif';
  ctx.fillText(sub, w / 2, 200);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/* ========================================================================== *
 * 第一幕 · 打烊后的借物铺
 * ========================================================================== */
export function decorateShop(w) {
  const b = w.bounds;
  const baseY = w.baseY;
  const T = w.textures;
  const M = w.mats;
  const D = (...a) => w.decor.add(...a);
  const sb = seeded(311);
  const xMin = b.xMin;
  const xMax = b.xMax;
  const zMin = b.zMin;
  const zMax = b.zMax;
  const width = xMax - xMin;
  const xMid = (xMin + xMax) / 2;
  const zMid = (zMin + zMax) / 2;
  const z0 = zMin - 1.0;
  const z1 = zMax + 1.0;
  const x0 = xMin - 3.5;
  const x1 = xMax + 4.5;
  const wallTop = baseY + 9.4;
  const wallBot = baseY - 5.2;
  const wallH = wallTop - wallBot;
  const roomW = x1 - x0;
  const roomD = z1 - z0;
  const roomX = (x0 + x1) / 2;
  const roomZ = (z0 + z1) / 2;

  w.cameraBounds = {
    xMin: x0 + 1.6, xMax: x1 - 1.6, zMin: z0 + 1.25, zMax: z1 - 1.25,
    yMin: baseY + 0.55, yMax: wallTop - 0.9,
  };

  // ---- 房间外壳 ----
  addWall(w, M.shelf, roomX, (wallTop + wallBot) / 2, z0 - 0.35, roomW, wallH, 0.7, 3.2); // 背墙
  addWall(w, M.shelf, roomX, (wallTop + wallBot) / 2, z1 + 0.35, roomW, wallH, 0.7, 3.2); // 前墙
  addWall(w, M.shelf, x0 - 0.35, (wallTop + wallBot) / 2, roomZ, 0.7, wallH, roomD + 1.4, 3.2); // 左端墙
  addWall(w, M.shelf, x1 + 0.35, (wallTop + wallBot) / 2, roomZ, 0.7, wallH, roomD + 1.4, 3.2); // 右端墙
  // 天花板
  D(GEO.box, 0x1c163e, roomX, wallTop + 0.3, roomZ, roomW + 1, 0.7, roomD + 1.4);
  // 天花梁
  for (let x = x0 + 2.2; x < x1; x += 4.4) {
    D(GEO.box, 0x4c2f2c, x, wallTop - 0.22, roomZ, 0.32, 0.52, roomD);
  }
  D(GEO.box, 0x4c2f2c, roomX, wallTop - 0.36, roomZ - 3.8, roomW - 1, 0.36, 0.34);
  D(GEO.box, 0x4c2f2c, roomX, wallTop - 0.36, roomZ + 3.8, roomW - 1, 0.36, 0.34);

  // ---- 木饰（墙裙 / 腰线 / 踢脚） ----
  for (const zz of [z0 + 0.07, z1 - 0.07]) {
    const s = zz < roomZ ? 1 : -1;
    D(GEO.box, 0x6e452c, roomX, baseY + 0.95, zz + s * 0.04, roomW - 2, 1.9, 0.16);
    D(GEO.box, 0xffcf6e, roomX, baseY + 1.95, zz + s * 0.06, roomW - 2, 0.16, 0.18);
    D(GEO.box, 0x3e2418, roomX, baseY + 0.08, zz + s * 0.08, roomW - 1, 0.18, 0.2);
    // 上墙竖向饰条
    for (let x = x0 + 2; x < x1 - 1; x += 3.4) {
      D(GEO.box, 0x5a3a2c, x, baseY + 5.65, zz + s * 0.04, 0.14, 6.5, 0.1);
    }
  }

  // ---- 夜窗（左右两扇大窗） ----
  const winTex = [T.windowNight, T.windowNight2];
  const curtainCols = [[0x8a3a6e, 0x2f5e8a], [0x2f5e8a, 0x8a3a6e]];
  [0.15, 0.85].forEach((f, i) => {
    const wx = xMin + f * width;
    w._addWindow(wx, baseY + 2.0, z0 + 0.04, { w: 4.8, h: 4.7, tex: winTex[i], curtains: curtainCols[i] });
  });

  // ---- 中央玫瑰花窗 ----
  {
    const cy = baseY + 4.9;
    const tex = T.windowNight2;
    const pane = new THREE.Mesh(new THREE.CircleGeometry(2.2, 40), new THREE.MeshBasicMaterial({ map: tex, fog: false }));
    pane.position.set(xMid, cy, z0 + 0.05);
    w.scene.add(pane);
    D(GEO.torus, 0x7a4b30, xMid, cy, z0 + 0.1, 2.4, 2.4, 0.7, 0, 0, 0);
    D(GEO.torus, 0xffcf6e, xMid, cy, z0 + 0.16, 2.26, 2.26, 0.32, 0, 0, 0);
    D(GEO.star5, 0xffd76a, xMid, cy, z0 + 0.22, 0.58, 0.58, 0.3);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU;
      D(GEO.box, 0x7a4b30, xMid + Math.cos(a) * 1.12, cy + Math.sin(a) * 1.12, z0 + 0.12, 2.08, 0.085, 0.1, 0, 0, a);
      D(GEO.sphere, 0xffe08a, xMid + Math.cos(a + 0.39) * 2.32, cy + Math.sin(a + 0.39) * 2.32, z0 + 0.28, 0.095, 0.095, 0.08);
    }
    w.glow.add(xMid, cy, z0 + 0.5, 0xffd9a0, 8.0, 0.3, 0.3);
  }

  // ---- 靠墙大书架 ----
  [0.04, 0.31, 0.69, 0.96].forEach((f) => {
    const bx = xMin + f * width;
    w._addBookshelf(bx, baseY, z0 + 0.42, 4.0, 6.1, 0, sb);
  });
  // 两端横向书架（朝室内）
  w._addBookshelf(x0 + 0.5, baseY, zMid, 6.2, 6.1, Math.PI / 2, sb);
  w._addBookshelf(x1 - 0.5, baseY, zMid, 6.2, 6.1, -Math.PI / 2, sb);

  // ---- 店招 ----
  const signTex = signTexture('借物铺', 'BORROWED WONDERS · AFTER HOURS');
  signPlane(w, signTex, xMid, baseY + 8.15, z0 + 0.14, 8.6, 2.15);
  D(GEO.box, 0xffcf6e, xMid, baseY + 9.28, z0 + 0.1, 8.9, 0.11, 0.16);
  D(GEO.box, 0x6e452c, xMid, baseY + 9.12, z0 + 0.1, 0.18, 0.4, 0.16);
  D(GEO.box, 0x6e452c, xMid - 4.05, baseY + 9.12, z0 + 0.1, 0.18, 0.4, 0.16);
  D(GEO.box, 0x6e452c, xMid + 4.05, baseY + 9.12, z0 + 0.1, 0.18, 0.4, 0.16);

  // ---- 地毯 ----
  const rugMat = M.rug;
  const rug1 = new THREE.Mesh(new THREE.PlaneGeometry(9.4, 4.8), rugMat);
  rug1.rotation.x = -Math.PI / 2;
  rug1.rotation.z = Math.PI / 2;
  rug1.position.set(xMin + 9.5, baseY + 0.035, zMid);
  rug1.receiveShadow = true;
  w.scene.add(rug1);
  const rug2 = new THREE.Mesh(new THREE.PlaneGeometry(7.6, 4.2), rugMat);
  rug2.rotation.x = -Math.PI / 2;
  rug2.position.set(xMid + width * 0.22, baseY + 0.035, zMid + 0.4);
  rug2.receiveShadow = true;
  w.scene.add(rug2);

  // ---- 柜台（贴背墙） ----
  {
    const cx = xMin + 5.2;
    const cz = zMin - 0.28;
    const cw = 4.6;
    D(GEO.box, 0x7a4b30, cx, baseY + 0.6, cz, cw, 1.2, 1.0);
    D(GEO.box, 0x9c6240, cx, baseY + 1.26, cz, cw + 0.3, 0.14, 1.18);
    D(GEO.box, 0xffcf6e, cx, baseY + 1.12, cz + 0.52, cw + 0.3, 0.07, 0.08);
    for (let i = -1; i <= 1; i++) {
      D(GEO.box, 0x5e3824, cx + i * 1.35, baseY + 0.62, cz + 0.51, 1.05, 0.7, 0.06);
      D(GEO.box, 0xffcf6e, cx + i * 1.35, baseY + 0.62, cz + 0.55, 0.18, 0.18, 0.05, 0, 0, Math.PI / 4);
    }
    // 收银机
    D(GEO.box, 0xbfc7ff, cx - 1.2, baseY + 1.66, cz, 0.78, 0.52, 0.55);
    D(GEO.box, 0x2a2350, cx - 1.2, baseY + 1.82, cz + 0.29, 0.5, 0.22, 0.05);
    D(GEO.sphere, 0xffcf6e, cx - 1.2, baseY + 2.0, cz, 0.14, 0.14, 0.14);
    D(GEO.box, 0x7a4b30, cx - 1.2, baseY + 1.4, cz, 0.9, 0.12, 0.65);
    // 柜台书堆 + 星灯
    D(GEO.box, 0xff7f96, cx + 1.3, baseY + 1.5, cz, 0.8, 0.14, 0.6);
    D(GEO.box, 0x5fe3f5, cx + 1.32, baseY + 1.64, cz + 0.02, 0.72, 0.14, 0.54, 0, 0.2, 0);
    D(GEO.box, 0xffcf6e, cx + 1.28, baseY + 1.78, cz - 0.02, 0.64, 0.14, 0.5, 0, -0.15, 0);
    const lampX = cx + 0.3;
    D(GEO.cyl, 0x5a3422, lampX, baseY + 1.55, cz, 0.05, 0.45, 0.05);
    D(GEO.cyl, 0x5a3422, lampX, baseY + 1.34, cz, 0.24, 0.06, 0.24);
    const shade1 = new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.42, 14, 1, true), new THREE.MeshBasicMaterial({ color: 0xffe6a8, side: THREE.DoubleSide, fog: false }));
    shade1.position.set(lampX, baseY + 1.86, cz);
    w.scene.add(shade1);
    w.glow.add(lampX, baseY + 1.7, cz + 0.2, 0xffd98a, 2.6, 0.7, 0.4);
    const gl = w._glowSprite(0xffc67a, 3.0, 0.5);
    gl.position.set(lampX, baseY + 1.8, cz + 0.1);
    w.scene.add(gl);
    w._addLamp(lampX, baseY + 2.5, cz + 0.8, 0xffb86a, 24, 16, 1.7);
  }

  // ---- 吊灯 ----
  const lanCols = [0xffc45e, 0xff8f9c, 0x8fe6c8, 0xc9a2ff, 0xffb3d1, 0xffd27a];
  const lanXs = [xMin + 10.5, xMin + 22, xMin + 32.5, xMin + 43, xMin + 53.5, xMax - 8.5];
  const lanTop = wallTop - 0.1;
  lanXs.forEach((lx, i) => {
    const side = i % 2 === 0 ? -1 : 1;
    const lz = zMid + side * (i % 3 === 0 ? 3.6 : 2.0);
    const len = 2.0 + (i % 3) * 0.4;
    w._addLantern(lx, lanTop, lz, {
      len, size: 0.62 + (i % 2) * 0.16, color: lanCols[i % lanCols.length], accent: 0x7a3a2a,
      sway: 0.06, speed: 0.8 + i * 0.07, light: i % 2 === 0 ? 24 : 0,
    });
  });
  // 近景大灯笼
  w._addLantern(xMin + 2.8, lanTop, zMid - 2.6, { len: 2.7, size: 0.95, color: 0xffc45e, accent: 0x8a3f2a, sway: 0.045, speed: 0.7, light: 24 });
  w._addLantern(xMin + 2.8, lanTop, zMid + 2.8, { len: 2.4, size: 0.86, color: 0xff9aa8, accent: 0x8a3f2a, sway: 0.05, speed: 0.75 });
  w._addLantern(xMin + 15.5, lanTop, zMid - 1.4, { len: 2.8, size: 0.9, color: 0xc9a2ff, accent: 0x7a3a5a, sway: 0.05, speed: 0.62, light: 22 });
  w._addLantern(xMid + 8.5, lanTop, zMid + 1.6, { len: 2.9, size: 0.88, color: 0x8fe6c8, accent: 0x2f6a5a, sway: 0.05, speed: 0.68, light: 22 });
  w._addLantern(xMin + 22, lanTop, zMid + 0.6, { len: 2.7, size: 0.84, color: 0xffd27a, accent: 0x8a5a2a, sway: 0.055, speed: 0.72, light: 20 });
  w._addLantern(xMin + 40, lanTop, zMid - 0.8, { len: 2.6, size: 0.84, color: 0xffb3d1, accent: 0x8a3f5a, sway: 0.055, speed: 0.66, light: 20 });

  // ---- 彩灯串（沿背墙檐口 + 天花） ----
  const bulbCols = [0xffd27a, 0xff9fb5, 0x8fe9ff, 0x9fe8c8, 0xc9a2ff, 0xfff0c8];
  const festoon = (x0s, x1s, y, z, sag, n, size = 0.075, csize = 1.15) => {
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = x0s + (x1s - x0s) * t;
      const yy = y - sag * 4 * t * (1 - t);
      const col = bulbCols[i % bulbCols.length];
      w.emissive.add(GEO.sphere, col, x, yy, z, size, size * 1.15, size);
      w.glow.add(x, yy, z + 0.06, col, csize, 0.6, 1);
    }
  };
  const bayW = 6.4;
  for (let x = x0 + 1.2; x < x1 - 1; x += bayW) {
    festoon(x, Math.min(x + bayW, x1 - 1), baseY + 7.45, z0 + 0.42, 0.5, 9);
  }
  for (let x = x0 + 2; x < x1 - 2; x += bayW * 1.25) {
    festoon(x, Math.min(x + bayW * 1.25, x1 - 2), wallTop - 0.62, zMid + 2.2, 0.7, 8, 0.07, 1.05);
  }
  // 星形吊饰
  for (let i = 0; i < 7; i++) {
    const x = xMin + 4 + ((i + 0.5) / 7) * width;
    const z = zMid + (i % 2 ? 2.2 : -2.4);
    const y = wallTop - 1.15 - (i % 3) * 0.3;
    D(GEO.cyl, 0x6a4a2e, x, (wallTop + y) / 2, z, 0.02, wallTop - y, 0.02);
    w.emissive.add(GEO.star5, i % 2 ? 0xffd76a : 0xffc0d2, x, y, z, 0.24, 0.24, 0.15, 0, 0.4, 0);
    w.glow.add(x, y, z, 0xffd98a, 1.8, 0.55, 1);
  }

  // ---- 靠背墙的杂货（尽量贴墙，不挡路） ----
  const wallZ = zMin - 0.1;
  const propAt = (f, builder) => builder(xMin + f * width, baseY, wallZ, sb);
  // 盆栽
  const plant = (x, y0, z, s) => {
    D(GEO.cyl, 0xc46a4a, x, y0 + 0.45 * s, z, 0.46 * s, 0.9 * s, 0.46 * s);
    D(GEO.torus, 0xe08a62, x, y0 + 0.9 * s, z, 0.48 * s, 0.48 * s, 0.2 * s, Math.PI / 2, 0, 0);
    D(GEO.sphere, 0x4a3226, x, y0 + 0.9 * s, z, 0.4 * s, 0.08 * s, 0.4 * s);
    const cols = [0x63c98a, 0x4fae78, 0x86d99a, 0x3d9a70];
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * TAU + 0.3;
      const rr = 0.28 * s + (i % 2) * 0.12 * s;
      D(GEO.cone, cols[i % cols.length], x + Math.cos(a) * rr, y0 + (1.35 + (i % 3) * 0.3) * s, z + Math.sin(a) * rr, 0.2 * s, (1.0 + (i % 2) * 0.35) * s, 0.16 * s, Math.sin(a) * 0.5, 0, -Math.cos(a) * 0.5);
    }
    D(GEO.sphere, 0xff8fa3, x, y0 + 2.1 * s, z, 0.14 * s, 0.14 * s, 0.14 * s);
  };
  const giftStack = (x, y0, z) => {
    const cols = [0xff7f96, 0x5fe3f5, 0xffcf6e, 0x9fe8c8, 0xc9a2ff];
    let y = y0;
    const n = 2 + Math.floor(sb() * 2);
    let ww = 1.5;
    for (let i = 0; i < n; i++) {
      const hh = 0.7 + sb() * 0.3;
      const c = cols[Math.floor(sb() * cols.length)];
      D(GEO.box, c, x + (sb() - 0.5) * 0.3, y + hh / 2, z, ww, hh, ww);
      D(GEO.box, 0xfff0c8, x + (sb() - 0.5) * 0.3, y + hh / 2, z, 0.16, hh + 0.03, ww + 0.03);
      D(GEO.box, 0xfff0c8, x + (sb() - 0.5) * 0.3, y + hh / 2, z, ww + 0.03, hh + 0.03, 0.16);
      y += hh + 0.02;
      ww *= 0.78;
    }
    D(GEO.star5, 0xffcf6e, x, y + 0.34, z, 0.26, 0.26, 0.16, 0, 0.3, 0);
    w.glow.add(x, y + 0.34, z + 0.2, 0xffd98a, 1.8, 0.5, 1);
  };
  const crateStack = (x, y0, z) => {
    D(GEO.box, 0x9c6a44, x, y0 + 0.6, z, 1.7, 1.2, 1.1);
    D(GEO.box, 0x5e3a24, x, y0 + 0.1, z, 1.76, 0.14, 1.16);
    D(GEO.box, 0x5e3a24, x, y0 + 1.12, z, 1.76, 0.14, 1.16);
    D(GEO.box, 0x5e3a24, x, y0 + 0.6, z, 0.14, 1.16, 1.16);
    D(GEO.sphere, 0xbfe9ff, x - 0.3, y0 + 1.42, z, 0.3, 0.3, 0.3);
    D(GEO.sphere, 0xffcf6e, x + 0.35, y0 + 1.38, z + 0.08, 0.26, 0.26, 0.26);
    D(GEO.star4, 0xffe08a, x + 0.8, y0 + 1.38, z - 0.1, 0.24, 0.24, 0.12);
    // 大玩具熊（圆滚滚）
    D(GEO.sphere, 0xd9a066, x + 1.9, y0 + 0.72, z, 0.62, 0.66, 0.56);
    D(GEO.sphere, 0xd9a066, x + 1.9, y0 + 1.52, z, 0.44, 0.42, 0.42);
    D(GEO.sphere, 0xd9a066, x + 1.62, y0 + 1.86, z, 0.17, 0.17, 0.14);
    D(GEO.sphere, 0xd9a066, x + 2.18, y0 + 1.86, z, 0.17, 0.17, 0.14);
    D(GEO.sphere, 0xffe9d2, x + 1.9, y0 + 1.48, z + 0.24, 0.2, 0.17, 0.14);
    D(GEO.sphere, 0x4a2f22, x + 1.9, y0 + 1.58, z + 0.38, 0.06, 0.05, 0.04);
    D(GEO.sphere, 0x2a1c1a, x + 1.76, y0 + 1.64, z + 0.28, 0.05, 0.06, 0.05);
    D(GEO.sphere, 0x2a1c1a, x + 2.04, y0 + 1.64, z + 0.28, 0.05, 0.06, 0.05);
    D(GEO.torus, 0xff7f96, x + 1.9, y0 + 1.24, z, 0.34, 0.34, 0.22, Math.PI / 2, 0, 0);
  };
  const globe = (x, y0, z) => {
    D(GEO.cyl, 0x7a4b30, x, y0 + 0.45, z, 0.5, 0.9, 0.5);
    D(GEO.torus, 0xffcf6e, x, y0 + 0.92, z, 0.46, 0.46, 0.3, Math.PI / 2, 0, 0);
    D(GEO.sphere, 0x5fa8e8, x, y0 + 1.8, z, 0.72, 0.72, 0.72);
    D(GEO.sphere, 0x8fe6c8, x + 0.12, y0 + 1.88, z + 0.56, 0.26, 0.2, 0.14);
    D(GEO.sphere, 0xffe08a, x - 0.24, y0 + 1.66, z + 0.52, 0.18, 0.13, 0.1);
    D(GEO.torus, 0xffcf6e, x, y0 + 1.8, z, 0.82, 0.82, 0.14, 0.5, 0, 0.4);
    w.glow.add(x, y0 + 1.8, z + 0.4, 0x8fc8ff, 2.4, 0.35, 0.6);
  };
  propAt(0.155, (x, y0, z) => plant(x, y0, z, 1.05));
  propAt(0.37, giftStack);
  propAt(0.60, crateStack);
  propAt(0.845, globe);
  propAt(0.895, (x, y0, z) => plant(x, y0, z, 0.9));
  // 靠前墙一侧：零星箱子、绿植，保持画面四周有细节
  {
    const pz = zMax + 0.15;
    plant(xMin + width * 0.22, baseY, pz, 1.0);
    giftStack(xMin + width * 0.56, baseY, pz);
    globe(xMin + width * 0.8, baseY, pz);
    crateStack(xMin + width * 0.74 + 2.4, baseY, pz);
  }

  // ---- 室内暖光点 ----
  w._addLamp(xMin + 0.32 * width, baseY + 6.4, zMid, 0xffbf7a, 30, 30, 1.65);
  w._addLamp(xMin + 0.7 * width, baseY + 6.4, zMid, 0xffb070, 28, 30, 1.65);
  w._addLamp(xMin + 0.5 * width, baseY + 4.6, zMin + 2.5, 0xffd0a0, 22, 22, 1.7);
}

/* ========================================================================== *
 * 第二幕 · 浮空夜市
 * ========================================================================== */
function addIsland(w, cx, cy, cz, r, sb, variant) {
  const D = (...a) => w.decor.add(...a);
  // 底部岩石
  D(GEO.cone, 0x5b4a9c, cx, cy - r * 0.95, cz, r * 0.92, r * 2.0, r * 0.92, Math.PI, 0, 0);
  D(GEO.ico, 0x4a3c86, cx + r * 0.3, cy - r * 0.66, cz + r * 0.16, r * 0.46, r * 0.58, r * 0.46, 0, sb() * TAU, 0);
  D(GEO.ico, 0x6a58b0, cx - r * 0.36, cy - r * 0.52, cz - r * 0.12, r * 0.4, r * 0.52, r * 0.4, 0, sb() * TAU, 0);
  // 顶面草地 + 云环
  D(GEO.sphere, 0x8f7be8, cx, cy - r * 0.1, cz, r * 1.04, r * 0.36, r * 1.04);
  D(GEO.sphere, 0x8fe0c0, cx, cy + r * 0.02, cz, r * 0.88, r * 0.28, r * 0.88);
  const ccols = [0xf3efff, 0xe4dcff, 0xd4c8ff, 0xfdfbff];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + sb() * 0.4;
    const rr = r * (0.92 + sb() * 0.16);
    const s = r * (0.2 + sb() * 0.12);
    D(GEO.ico1, ccols[i % ccols.length], cx + Math.cos(a) * rr, cy - r * 0.12 + sb() * r * 0.1, cz + Math.sin(a) * rr, s, s * 0.8, s, 0, sb() * TAU, 0);
  }
  const top = cy + r * 0.18;
  if (variant === 0) {
    // 小屋
    const hc = [0xfff0d6, 0xffd9e6, 0xe6f6ff][Math.floor(sb() * 3)];
    const rc = [0xff7f96, 0x7a5fd0, 0x5fb8d8][Math.floor(sb() * 3)];
    D(GEO.box, hc, cx, top + r * 0.3, cz, r * 0.56, r * 0.6, r * 0.5);
    D(GEO.cone, rc, cx, top + r * 0.82, cz, r * 0.5, r * 0.56, r * 0.46);
    D(GEO.box, 0xffe6a8, cx, top + r * 0.34, cz + r * 0.26, r * 0.16, r * 0.2, 0.07);
    D(GEO.box, 0xffe6a8, cx + r * 0.29, top + r * 0.34, cz, 0.07, r * 0.2, r * 0.16);
    D(GEO.cyl, 0xd8b8a8, cx - r * 0.17, top + r * 0.86, cz - r * 0.05, r * 0.07, r * 0.34, r * 0.07);
    w.glow.add(cx, top + r * 0.36, cz + r * 0.4, 0xffd98a, r * 0.85, 0.6, 0.4);
    w.glow.add(cx + r * 0.42, top + r * 0.36, cz, 0xffd98a, r * 0.7, 0.5, 0.4);
    w.emissive.add(GEO.sphere, 0xffe08a, cx, top + r * 0.2, cz + r * 0.34, r * 0.05, r * 0.06, r * 0.04);
  } else if (variant === 1) {
    // 树
    D(GEO.cyl, 0x8a5a4a, cx, top + r * 0.22, cz, r * 0.07, r * 0.46, r * 0.07);
    const cols = [0x63c98a, 0x4fae9a, 0x86d99a, 0x9fe8c8];
    D(GEO.ico1, cols[0], cx, top + r * 0.62, cz, r * 0.3, r * 0.34, r * 0.3);
    D(GEO.ico1, cols[1], cx + r * 0.24, top + r * 0.46, cz + r * 0.08, r * 0.2, r * 0.22, r * 0.2);
    D(GEO.ico1, cols[2], cx - r * 0.22, top + r * 0.44, cz - r * 0.06, r * 0.18, r * 0.2, r * 0.18);
    w.glow.add(cx, top + r * 0.5, cz + r * 0.3, 0x9fe8c8, r * 0.7, 0.3, 1);
  } else {
    // 小塔 + 大星星
    D(GEO.cyl, 0x7a5a9e, cx, top + r * 0.42, cz, r * 0.16, r * 0.86, r * 0.16);
    D(GEO.cone, 0xc9a2ff, cx, top + r * 0.96, cz, r * 0.26, r * 0.3, r * 0.26);
    w.emissive.add(GEO.star5, 0xffd76a, cx, top + r * 1.2, cz, r * 0.16, r * 0.16, r * 0.1);
    w.glow.add(cx, top + r * 1.2, cz, 0xffd98a, r * 0.9, 0.65, 1);
    w.glow.add(cx, top + r * 0.5, cz + r * 0.24, 0xffe0a0, r * 0.5, 0.4, 1);
  }
}

function addMarketStall(w, x, baseY, z, ry, pal, sb, withLight) {
  const D = (...a) => w.decor.add(...a);
  const cs = Math.cos(ry);
  const sn = Math.sin(ry);
  const X = (lx, lz) => x + lx * cs + lz * sn;
  const Z = (lx, lz) => z - lx * sn + lz * cs;
  const P = (geo, color, lx, ly, lz, sx, sy, sz, rx = 0, ry2 = 0, rz = 0) => D(geo, color, X(lx, lz), baseY + ly, Z(lx, lz), sx, sy, sz, rx, ry + ry2, rz);
  const wood = 0x8a5a44;
  const woodDark = 0x5e3a2e;
  // 云底座
  w._addCloudCluster(x, baseY - 0.55, z, 5.6, 4.2, sb, 7, [0xf3efff, 0xe4dcff, 0xd4c8ff, 0xfdfbff]);
  // 地板
  P(GEO.box, wood, 0, 0.08, 0, 4.2, 0.18, 3.0);
  // 四柱
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    P(GEO.cyl, 0xffe9c8, sx * 1.85, 1.55, sz * 1.25, 0.085, 2.9, 0.085);
  }
  // 柜台
  P(GEO.box, wood, 0, 0.72, 0.62, 3.3, 0.95, 0.72);
  P(GEO.box, 0xfff0d6, 0, 1.21, 0.62, 3.5, 0.1, 0.86);
  P(GEO.box, pal[0], 0, 0.72, 0.99, 3.1, 0.5, 0.05);
  P(GEO.box, 0xfff0d6, 0, 0.72, 1.0, 0.26, 0.6, 0.05);
  // 条纹棚
  const stripeW = 0.52;
  for (let i = 0; i < 8; i++) {
    const lx = -1.82 + stripeW / 2 + i * stripeW;
    P(GEO.box, pal[i % 2], lx, 3.06, 0.02, stripeW + 0.01, 0.08, 3.3, 0.24, 0, 0);
  }
  // 棚沿垂边（半圆球）
  for (let i = 0; i < 8; i++) {
    const lx = -1.82 + stripeW / 2 + i * stripeW;
    P(GEO.sphere, pal[i % 2], lx, 2.5, 1.52, stripeW * 0.5, 0.22, 0.05);
  }
  // 串灯
  for (let i = 0; i < 4; i++) {
    const lx = -1.35 + i * 0.9;
    const yy = baseY + 2.32;
    const wx = X(lx, 0.5);
    const wz = Z(lx, 0.5);
    w.emissive.add(GEO.sphere, 0xffe2a0, wx, yy, wz, 0.085, 0.1, 0.085);
    w.glow.add(wx, yy, wz, i % 2 ? 0xffd27a : 0xffb0c8, 1.7, 0.62, 1);
  }
  // 货品：圆滚滚水果/点心
  const goods = [0xff8f6a, 0xffd166, 0xff9fb5, 0x9fe8c8, 0xc9a2ff, 0xffe08a];
  for (let i = 0; i < 9; i++) {
    const lx = -1.35 + (i % 5) * 0.62 + (i > 4 ? 0.3 : 0);
    const c = goods[(i + Math.floor(sb() * 3)) % goods.length];
    const s = 0.17 + sb() * 0.06;
    if (i < 5) P(GEO.sphere, c, lx, 1.42, 0.55, s, s, s);
    else if (i === 5) { P(GEO.cyl, 0xfff0d6, 0.85, 1.5, 0.62, 0.26, 0.5, 0.26); P(GEO.cyl, 0xffe2b8, 0.85, 1.82, 0.62, 0.3, 0.14, 0.3); P(GEO.sphere, 0xff7f6a, 0.85, 2.0, 0.62, 0.1, 0.1, 0.1); }
    else if (i === 6) { P(GEO.cone, 0xe9b56e, -0.9, 1.5, 0.6, 0.15, 0.42, 0.15, Math.PI, 0, 0); P(GEO.sphere, 0xffc4d2, -0.9, 1.76, 0.6, 0.19, 0.17, 0.19); }
    else if (i === 7) { P(GEO.cyl, 0x9fe8ff, 0.1, 1.52, 0.66, 0.09, 0.42, 0.09); P(GEO.sphere, 0xffe08a, 0.1, 1.76, 0.66, 0.11, 0.11, 0.11); }
    else { P(GEO.cyl, 0xc9a2ff, 0.3, 1.5, 0.55, 0.08, 0.38, 0.08); P(GEO.sphere, 0xff9fb5, 0.3, 1.72, 0.55, 0.1, 0.1, 0.1); }
  }
  // 招牌（空白木牌 + 星星）
  P(GEO.box, 0xfff0d6, 0, 3.62, 1.3, 2.0, 0.52, 0.1);
  P(GEO.box, 0xffcf6e, 0, 3.62, 1.36, 2.06, 0.08, 0.06);
  P(GEO.star5, pal[0], 0, 3.62, 1.38, 0.2, 0.2, 0.08);
  for (const sx of [-1, 1]) P(GEO.cyl, 0xffe9c8, sx * 0.9, 3.3, 1.3, 0.05, 0.5, 0.05);
  // 摊子小点光
  if (withLight) {
    w._addLamp(X(0, 0.9), baseY + 2.8, Z(0, 0.9), pal[0], 26, 20, 1.7);
  }
}

function addMarketPudding(w, x, baseY, z, sb) {
  const D = (...a) => w.decor.add(...a);
  w._addCloudCluster(x, baseY - 0.75, z, 6.4, 5.2, sb, 8, [0xf3efff, 0xe4dcff, 0xd4c8ff, 0xfdfbff]);
  D(GEO.cyl, 0xfff6e4, x, baseY + 0.16, z, 3.1, 0.3, 3.1);
  D(GEO.cyl, 0xffe2b8, x, baseY + 0.34, z, 2.86, 0.12, 2.86);
  D(GEO.sphere, 0xffd27a, x, baseY + 1.5, z, 2.2, 1.95, 2.2);
  D(GEO.sphere, 0xfff0c8, x, baseY + 1.2, z, 2.24, 1.5, 2.24);
  D(GEO.sphere, 0xc8752a, x, baseY + 3.3, z, 1.82, 0.56, 1.82);
  // 焦糖滴落
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + 0.2;
    const rr = 1.78;
    D(GEO.sphere, 0xc8752a, x + Math.cos(a) * rr, baseY + 2.98 - (i % 2) * 0.16, z + Math.sin(a) * rr, 0.2, 0.34 + (i % 3) * 0.1, 0.2);
  }
  // 奶油 + 樱桃
  D(GEO.sphere, 0xfffbf0, x, baseY + 3.95, z, 0.52, 0.34, 0.52);
  D(GEO.sphere, 0xff5a78, x, baseY + 4.34, z, 0.34, 0.32, 0.34);
  D(GEO.cyl, 0x5e8a3e, x + 0.06, baseY + 4.76, z, 0.04, 0.4, 0.04, 0, 0, -0.25);
  w.glow.add(x, baseY + 3.4, z, 0xffd9a0, 6.5, 0.32, 0.3);
}

function addMarketMushroom(w, x, baseY, z, sb, big = 1) {
  const D = (...a) => w.decor.add(...a);
  w._addCloudCluster(x, baseY - 0.7, z, 6.0 * big, 5.0 * big, sb, 8, [0xf3efff, 0xe4dcff, 0xd4c8ff, 0xfdfbff]);
  // 三朵蘑菇
  const shrooms = [[0, 0, 1.0], [-1.9, 0.6, 0.58], [1.7, -0.4, 0.48]];
  for (const [dx, dz, s] of shrooms) {
    const mx = x + dx * big;
    const mz = z + dz * big;
    D(GEO.cyl, 0xfff0dc, mx, baseY + 0.9 * s * big, mz, 0.62 * s * big, 1.8 * s * big, 0.62 * s * big);
    D(GEO.sphere, 0xff7f96, mx, baseY + 1.95 * s * big, mz, 1.75 * s * big, 0.95 * s * big, 1.75 * s * big);
    D(GEO.sphere, 0xff9fb0, mx, baseY + 2.0 * s * big, mz, 1.62 * s * big, 0.86 * s * big, 1.62 * s * big);
    const spots = [[0.75, 0.36, 0.6, 0.22], [-0.8, 0.3, 0.45, 0.2], [0.1, 0.62, 0.15, 0.22], [0.25, 0.42, 1.1, 0.18], [-0.4, 0.35, 0.95, 0.16], [-0.2, 0.5, -0.8, 0.19], [0.62, 0.25, -0.72, 0.15]];
    for (const [px, py, pz, ps] of spots) {
      D(GEO.sphere, 0xfff6ea, mx + px * s * big, baseY + py * s * big + 1.4 * s * big, mz + pz * s * big, ps * s * big, 0.05 * s * big, ps * s * big, 0.35, 0, 0.25);
    }
    w.glow.add(mx, baseY + 1.6 * s * big, mz + 0.4, 0xffc4d2, 3.6 * s * big, 0.25, 0.3);
  }
}

function addMarketIceCart(w, x, baseY, z, ry, sb) {
  const D = (...a) => w.decor.add(...a);
  const cs = Math.cos(ry);
  const sn = Math.sin(ry);
  const X = (lx, lz) => x + lx * cs + lz * sn;
  const Z = (lx, lz) => z - lx * sn + lz * cs;
  const P = (geo, color, lx, ly, lz, sx, sy, sz, rx = 0, ry2 = 0, rz = 0) => D(geo, color, X(lx, lz), baseY + ly, Z(lx, lz), sx, sy, sz, rx, ry + ry2, rz);
  w._addCloudCluster(x, baseY - 0.8, z, 6.0, 5.0, sb, 8, [0xffe6f4, 0xf3efff, 0xe4dcff, 0xd4c8ff]);
  // 车身
  P(GEO.box, 0xfff0e0, 0, 1.1, 0, 3.0, 1.3, 1.5);
  P(GEO.box, 0x5fd8ee, 0, 1.78, 0, 3.14, 0.16, 1.64);
  P(GEO.box, 0xff9fb5, 0, 1.1, 0.78, 3.04, 0.42, 0.05);
  // 轮子
  for (const sx of [-1, 1]) {
    const wx = X(sx * 1.15, 0.3);
    const wz = Z(sx * 1.15, 0.3);
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.14, 8, 18), w.mats.matte);
    // 轮子用合批几何更简单
    P(GEO.torus, 0x4a3a6e, sx * 1.15, 0.5, 0.5, 0.46, 0.46, 0.5, 0, 0, 0);
    P(GEO.torus, 0x4a3a6e, sx * 1.15, 0.5, -0.5, 0.46, 0.46, 0.5, 0, 0, 0);
    P(GEO.sphere, 0xffcf6e, sx * 1.15, 0.5, 0.58, 0.12, 0.12, 0.06);
    P(GEO.sphere, 0xffcf6e, sx * 1.15, 0.5, -0.58, 0.12, 0.12, 0.06);
    void wx; void wz; void wheel;
  }
  // 大甜筒
  P(GEO.cone, 0xe9b56e, 0.35, 2.62, 0, 0.52, 1.3, 0.52, Math.PI, 0, 0);
  P(GEO.sphere, 0x9fe8c8, 0.35, 3.25, 0, 0.62, 0.5, 0.62);
  P(GEO.sphere, 0xffb3c4, 0.38, 3.72, 0.02, 0.5, 0.42, 0.5);
  P(GEO.sphere, 0xfff0d2, 0.3, 4.1, 0.02, 0.36, 0.3, 0.36);
  P(GEO.sphere, 0xff5a78, 0.32, 4.38, 0.02, 0.15, 0.15, 0.15);
  P(GEO.box, 0xfff6ea, 0.35, 2.5, 0, 0.9, 0.1, 0.9);
  // 遮阳伞
  P(GEO.cyl, 0xffe9c8, -1.25, 3.1, 0, 0.06, 3.2, 0.06);
  const umbCols = [0xff9fb5, 0xfff0d6, 0x5fd8ee, 0xfff0d6, 0xffcf6e, 0xfff0d6, 0x9fe8c8, 0xfff0d6];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    P(GEO.cone, umbCols[i], -1.25 + Math.cos(a) * 0.85, 4.35, Math.sin(a) * 0.85, 0.62, 0.75, 0.62, 0, -a, 0.62);
  }
  P(GEO.sphere, 0xffcf6e, -1.25, 4.95, 0, 0.14, 0.14, 0.14);
  w.glow.add(X(0.3, 0.5), baseY + 3.5, Z(0.3, 0.5), 0x9fe8ff, 4.2, 0.32, 0.3);
  w._addLamp(X(0, 0.8), baseY + 2.8, Z(0, 0.8), 0x8fe3ff, 24, 20, 1.7);
}

function addMarketLollipops(w, x, baseY, z, sb) {
  const D = (...a) => w.decor.add(...a);
  w._addCloudCluster(x, baseY - 0.8, z, 5.8, 4.6, sb, 8, [0xf3efff, 0xe4dcff, 0xd4c8ff, 0xfdfbff]);
  const pops = [[-1.2, 0, 3.4, 0xff9fb5, 0xfff0d6, 0.9], [0.2, 0.5, 4.5, 0x9fe8c8, 0xfff0d6, 1.15], [1.4, -0.3, 2.8, 0xc9a2ff, 0xfff0d6, 0.8]];
  for (const [dx, dz, hgt, c1, c2, r] of pops) {
    D(GEO.cyl, 0xfff0dc, x + dx, baseY + hgt / 2, z + dz, 0.08, hgt, 0.08);
    const cx = x + dx;
    const cz = z + dz;
    const cy = baseY + hgt + r * 0.5;
    D(GEO.cyl, c1, cx, cy, cz, r, 0.22, r, Math.PI / 2, 0, 0);
    D(GEO.torus, c2, cx, cy, cz + 0.12, r * 0.62, r * 0.62, 0.7, 0, 0, 0);
    D(GEO.torus, c2, cx, cy, cz - 0.12, r * 0.62, r * 0.62, 0.7, 0, 0, 0);
    D(GEO.torus, c2, cx, cy, cz + 0.13, r * 0.28, r * 0.28, 0.55, 0, 0, 0);
    w.glow.add(cx, cy, cz + 0.5, c1, r * 4.2, 0.3, 0.4);
  }
}

export function decorateMarket(w) {
  const b = w.bounds;
  const baseY = w.baseY;
  const T = w.textures;
  const M = w.mats;
  const D = (...a) => w.decor.add(...a);
  const sb = seeded(521);
  const xMin = b.xMin;
  const xMax = b.xMax;
  const zMin = b.zMin;
  const zMax = b.zMax;
  const width = xMax - xMin;
  const xMid = (xMin + xMax) / 2;
  const zMid = (zMin + zMax) / 2;
  const midZ = zMid;

  w.cameraBounds = {
    xMin: xMin - 14, xMax: xMax + 14, zMin: zMin - 16, zMax: zMax + 16,
    yMin: baseY - 15, yMax: baseY + 36,
  };

  // ---- 云海（下方） ----
  const seaCols = [0xfbf9ff, 0xf3efff, 0xe9e2ff, 0xded4ff, 0xd2c4fc, 0xffe2f0];
  const seaY = baseY - 8.4;
  for (let i = 0; i < 96; i++) {
    const x = xMin - 26 + sb() * (width + 52);
    const z = zMin - 30 + sb() * (zMax - zMin + 60);
    const s = 3.2 + sb() * 4.4;
    w._addCloudCluster(x, seaY + (sb() - 0.5) * 2.4, z, s * 1.5, s * 1.1, sb, 3, seaCols);
  }
  // 远处大云层（地平线）
  for (let i = 0; i < 34; i++) {
    const side = i % 3 === 0 ? -1 : 1;
    const x = xMin - 55 + sb() * (width + 110);
    const z = side > 0 ? zMax + 32 + sb() * 34 : zMin - 32 - sb() * 34;
    const s = 7 + sb() * 6;
    w._addCloudCluster(x, baseY - 5 + sb() * 9, z, s * 1.6, s * 1.1, sb, 4, [0xf3efff, 0xe8e2ff, 0xded4ff, 0xffe2f0]);
  }

  // ---- 浮空岛（远景，绕场一圈） ----
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU + 0.5;
    const rx = (width / 2) + 34 + sb() * 16;
    const rz = (zMax - zMin) / 2 + 34 + sb() * 16;
    const ix = xMid + Math.cos(a) * rx;
    const iz = zMid + Math.sin(a) * rz;
    const iy = baseY + (sb() * 14 - 4);
    addIsland(w, ix, iy, iz, 5.2 + sb() * 3.6, sb, i % 3);
  }

  // ---- 摊位（两侧） ----
  const palettes = [
    [0xff8a9a, 0xfff1dc], [0x5fd8ee, 0xfff1dc], [0xffcf6e, 0xfff1dc], [0x9fe8c8, 0xfff1dc], [0xc9a2ff, 0xaddcff],
  ];
  const stallFs = [0.14, 0.37, 0.62, 0.87];
  stallFs.forEach((f, i) => {
    const side = i % 2 === 0 ? -1 : 1;
    const sx = xMin + f * width;
    const sz = zMid + side * ((zMax - zMin) / 2 + 5.4);
    const ry = side < 0 ? 0.12 : -0.12 + Math.PI; // 面向场地中央
    addMarketStall(w, sx, baseY, sz, side < 0 ? 0 : Math.PI, palettes[i % palettes.length], sb, i < 3);
  });

  // ---- 巨型点心 / 布景 ----
  addMarketPudding(w, xMin + width * 0.08, baseY, zMin - 0.6, sb);
  addMarketMushroom(w, xMin + width * 0.29, baseY, zMax + 1.2, sb, 1.0);
  addMarketIceCart(w, xMin + width * 0.5, baseY, zMin - 1.0, 0.15, sb);
  addMarketLollipops(w, xMin + width * 0.72, baseY, zMax + 1.4, sb);
  addMarketMushroom(w, xMin + width * 0.9, baseY, zMin - 0.8, sb, 0.75);

  // ---- 灯串 & 灯杆（沿两侧） ----
  const poleStep = Math.max(9, width / 6.5);
  const poleTop = baseY + 5.4;
  const bulbCols = [0xffd27a, 0xff9fb5, 0x8fe9ff, 0x9fe8c8, 0xc9a2ff, 0xfff0c8];
  for (const side of [-1, 1]) {
    const pz = zMid + side * ((zMax - zMin) / 2 + 2.9);
    let prev = null;
    for (let x = xMin + 3; x <= xMax - 2; x += poleStep) {
      D(GEO.cyl, 0xfff0dc, x, baseY + 2.3, pz, 0.1, 5.4, 0.1);
      D(GEO.sphere, 0xffcf6e, x, poleTop + 0.24, pz, 0.24, 0.28, 0.24);
      D(GEO.torus, 0xffcf6e, x, poleTop - 0.05, pz, 0.2, 0.2, 0.2, Math.PI / 2, 0, 0);
      w.glow.add(x, poleTop + 0.24, pz, 0xffd98a, 2.4, 0.55, 0.6);
      w._addCloudCluster(x, baseY - 0.5, pz, 2.2, 1.8, sb, 3, [0xf3efff, 0xe4dcff, 0xd4c8ff]);
      if (prev !== null) {
        // 悬链线灯串
        const n = 14;
        for (let i = 1; i < n; i++) {
          const t = i / n;
          const lx = prev + (x - prev) * t;
          const ly = poleTop - 1.15 * 4 * t * (1 - t);
          const col = bulbCols[i % bulbCols.length];
          w.emissive.add(GEO.sphere, col, lx, ly, pz, 0.08, 0.1, 0.08);
          w.glow.add(lx, ly, pz + side * 0.05, col, 1.45, 0.6, 1);
        }
      }
      prev = x;
    }
  }

  // ---- 空中大星星（路线正上方，缓慢旋转） ----
  const bigStarCols = [0xffd76a, 0x8fe9ff, 0xff9fb5];
  [0.25, 0.52, 0.78].forEach((f, i) => {
    const sx = xMin + f * width;
    const sy = baseY + 9.8 + (i % 2) * 0.8;
    const sz = zMid + (i % 2 ? 1.6 : -1.4);
    const bstar = new GeoBatch();
    bstar.add(GEO.star5, bigStarCols[i], 0, 0, 0, 1.15, 1.15, 0.7);
    bstar.add(GEO.torus, 0xfff0d6, 0, 0, 0, 1.35, 1.35, 0.16, Math.PI / 2, 0, 0);
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
    const mesh = bstar.build(mat, { castShadow: false });
    mesh.position.set(sx, sy, sz);
    mesh.frustumCulled = false;
    w.scene.add(mesh);
    const halo = w._glowSprite(bigStarCols[i], 7.5, 0.45);
    halo.position.set(sx, sy, sz);
    w.scene.add(halo);
    // 吊绳
    D(GEO.cyl, 0x6a5a9e, sx, (sy + 1.5 + baseY + 17) / 2, sz, 0.025, baseY + 17 - sy - 1.5, 0.025);
    w.animated.push({
      update: (ad, time) => {
        mesh.rotation.y = time * 0.5 + i * 1.2;
        mesh.position.y = sy + Math.sin(time * 0.9 + i) * 0.25;
        halo.position.y = mesh.position.y;
        halo.material.opacity = 0.4 + 0.1 * Math.sin(time * 2 + i);
      },
    });
  });

  // ---- 夜市招牌（入口旁，面向出生点） ----
  const signTex = signTexture('浮空夜市', 'STARLIT NIGHT MARKET');
  signPlane(w, signTex, xMin + 4.6, baseY + 7.6, zMid, 9.5, 2.4, -Math.PI / 2 + 0.18);
  for (const dz of [-3.4, 3.4]) {
    D(GEO.cyl, 0x6a5a9e, xMin + 4.75, baseY + 10.0, zMid + dz, 0.04, 3.4, 0.04);
    w.glow.add(xMin + 4.6, baseY + 7.6, zMid + dz * 0.9, 0xc9a2ff, 3.2, 0.22, 0);
  }

  // ---- 飘浮的云团（动态） ----
  for (let i = 0; i < 6; i++) {
    const cb = new GeoBatch();
    const cols = [[0xffffff, 0xe8e0ff, 0xd8ccff], [0xffe4f0, 0xffd0e4, 0xf3efff]][i % 2];
    for (let k = 0; k < 5; k++) {
      const r = 0.8 + sb() * 0.9;
      cb.add(GEO.ico1, cols[k % cols.length], (k - 2) * 0.9 + (sb() - 0.5) * 0.4, (sb() - 0.5) * 0.4, (sb() - 0.5) * 0.8, r, r * 0.74, r, 0, sb() * TAU, 0);
    }
    const cm = cb.build(M.matte, { castShadow: false });
    cm.frustumCulled = false;
    const side = i % 2 ? 1 : -1;
    const bx = xMin + (i / 6 + 0.08) * width;
    const by = baseY + 3.2 + sb() * 5.5;
    const bz = zMid + side * ((zMax - zMin) / 2 + 9 + sb() * 8);
    cm.position.set(bx, by, bz);
    w.scene.add(cm);
    w.animated.push({
      update: (ad, time) => {
        cm.position.x = bx + Math.sin(time * 0.07 + i * 1.7) * 5.5;
        cm.position.y = by + Math.sin(time * 0.22 + i) * 0.5;
      },
    });
  }

  // ---- 天灯（高空光点） ----
  for (let i = 0; i < 20; i++) {
    const side = i % 2 ? 1 : -1;
    const x = xMin - 10 + sb() * (width + 20);
    const y = baseY + 10 + sb() * 16;
    const z = zMid + side * ((zMax - zMin) / 2 + 8 + sb() * 26);
    w.glow.add(x, y, z, [0xffd27a, 0xffb46a, 0xffe6b0][i % 3], 2.4 + sb() * 1.6, 0.5, 0.6);
  }

  // ---- 主场暖光 ----
  w._addLamp(xMin + 0.22 * width, baseY + 6.5, zMid, 0xffc070, 28, 32, 1.65);
  w._addLamp(xMin + 0.55 * width, baseY + 6.0, zMid, 0xffa8c8, 24, 30, 1.65);
  w._addLamp(xMin + 0.82 * width, baseY + 6.5, zMid, 0x9fd8ff, 26, 32, 1.65);
  void T;
}

/* ========================================================================== *
 * 第三幕 · 星光钟楼
 * ========================================================================== */
function buildGear(w, r, teeth, colorA, colorB, x, y, z, speed, phase = 0) {
  const b = new GeoBatch();
  // 盘体
  b.add(GEO.cyl, colorA, 0, 0, 0, r * 0.84, 0.42, r * 0.84, Math.PI / 2, 0, 0);
  b.add(GEO.torus, colorB, 0, 0, 0.02, r * 0.8, r * 0.8, 0.92, 0, 0, 0);
  b.add(GEO.torus, colorA, 0, 0, 0.06, r * 0.5, r * 0.5, 0.5, 0, 0, 0);
  // 齿
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * TAU;
    b.add(GEO.box, colorB, Math.cos(a) * r * 0.97, Math.sin(a) * r * 0.97, 0, r * 0.17, r * 0.14, 0.38, 0, 0, a);
  }
  // 辐条
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + 0.35;
    b.add(GEO.box, colorA, Math.cos(a) * r * 0.42, Math.sin(a) * r * 0.42, 0, r * 0.84, r * 0.11, 0.32, 0, 0, a);
  }
  // 轮毂
  b.add(GEO.cyl, colorB, 0, 0, 0.12, r * 0.24, 0.56, r * 0.24, Math.PI / 2, 0, 0);
  b.add(GEO.sphere, 0xffe08a, 0, 0, 0.38, r * 0.11, r * 0.11, r * 0.08);
  const mesh = b.build(w.mats.shiny, { castShadow: false, receiveShadow: false });
  mesh.position.set(x, y, z);
  mesh.frustumCulled = false;
  w.scene.add(mesh);
  w.animated.push({
    update: (ad, time) => {
      mesh.rotation.z = phase + speed * time;
    },
  });
  return mesh;
}

function addColumn(w, x, yBot, z, h, stoneCol = 0x6e66ae) {
  const D = (...a) => w.decor.add(...a);
  D(GEO.box, 0x4c447e, x, yBot + 0.6, z, 1.8, 1.2, 1.8);
  D(GEO.box, 0x8a80c8, x, yBot + 1.35, z, 1.4, 0.34, 1.4);
  D(GEO.cyl, stoneCol, x, yBot + h / 2, z, 0.5, h, 0.5);
  D(GEO.torus, 0xd9a441, x, yBot + 2.2, z, 0.58, 0.58, 0.18, Math.PI / 2, 0, 0);
  D(GEO.torus, 0xd9a441, x, yBot + h * 0.52, z, 0.58, 0.58, 0.18, Math.PI / 2, 0, 0);
  D(GEO.torus, 0xd9a441, x, yBot + h - 1.2, z, 0.58, 0.58, 0.18, Math.PI / 2, 0, 0);
  D(GEO.box, 0x8a80c8, x, yBot + h - 0.5, z, 1.5, 0.7, 1.5);
  D(GEO.box, 0x4c447e, x, yBot + h + 0.2, z, 1.9, 0.7, 1.9);
  // 星徽
  w.emissive.add(GEO.star4, 0xffd76a, x + 0.52, yBot + h * 0.72, z, 0.26, 0.26, 0.08, 0, Math.PI / 2, 0);
}

export function decorateTower(w) {
  const b = w.bounds;
  const baseY = w.baseY;
  const T = w.textures;
  const M = w.mats;
  const D = (...a) => w.decor.add(...a);
  const sb = seeded(731);
  const xMin = b.xMin;
  const xMax = b.xMax;
  const zMin = b.zMin;
  const zMax = b.zMax;
  const width = xMax - xMin;
  const xMid = (xMin + xMax) / 2;
  const zMid = (zMin + zMax) / 2;
  const fc = w.finaleCenter;
  const clockX = fc ? fc.x : xMid;
  const backZ = zMin - 2.8;
  const wallW = Math.max(46, width + 28);
  const x0 = clockX - wallW / 2;
  const x1 = clockX + wallW / 2;
  const wallTopY = baseY + 25;
  const wallBotY = baseY - 9;

  w.cameraBounds = {
    xMin: xMin - 9, xMax: xMax + 9, zMin: backZ + 1.5, zMax: zMax + 15,
    yMin: baseY - 12, yMax: baseY + 34,
  };

  // ---- 背墙 ----
  addWall(w, M.shelf, clockX, (wallTopY + wallBotY) / 2, backZ - 0.6, wallW, wallTopY - wallBotY, 1.2, 3.6);
  // 竖向壁柱 + 横梁
  for (let x = x0 + 3; x < x1 - 1; x += 7.2) {
    D(GEO.box, 0x4a3450, x, baseY + 8, backZ + 0.12, 0.55, 32, 0.3);
    D(GEO.box, 0xffcf6e, x, baseY + 17.2, backZ + 0.14, 0.72, 0.22, 0.34);
  }
  for (const y of [baseY + 2.25, baseY + 15.4, baseY + 0.35]) {
    D(GEO.box, 0xd9a441, clockX, y, backZ + 0.16, wallW - 2, 0.18, 0.2);
  }
  D(GEO.box, 0x3d2c5c, clockX, baseY + 1.2, backZ + 0.1, wallW - 2, 1.8, 0.2);

  // ---- 立柱 + 顶梁 ----
  const colXs = [];
  for (let x = xMin - 2.5; x <= xMax + 2.5; x += 8.5) colXs.push(x);
  const zBackCol = zMin - 1.55;
  const zFrontCol = zMax + 1.55;
  for (const x of colXs) {
    addColumn(w, x, baseY - 7, zBackCol, 24.5);
    addColumn(w, x, baseY - 7, zFrontCol, 24.5);
    // 顶部横梁（连接前后柱）
    D(GEO.box, 0x4a3364, x, baseY + 17.6, (zBackCol + zFrontCol) / 2, 0.5, 0.6, zFrontCol - zBackCol + 2.2);
    D(GEO.torus, 0xffcf6e, x, baseY + 16.1, (zBackCol + zFrontCol) / 2, 0.7, 0.7, 0.2, 0, Math.PI / 2, 0);
    D(GEO.halfTorus, 0xd9a441, x, baseY + 15.2, (zBackCol + zFrontCol) / 2, 1.9, 1.05, 0.4, 0, Math.PI / 2, 0) ;
  }
  // 纵向顶梁
  D(GEO.box, 0x3d2c5c, clockX, baseY + 17.95, zBackCol - 0.4, wallW, 0.42, 0.42);
  D(GEO.box, 0x3d2c5c, clockX, baseY + 17.95, zFrontCol + 0.4, wallW, 0.42, 0.42);
  D(GEO.box, 0x3d2c5c, clockX, baseY + 17.95, zMid, wallW, 0.42, 0.42);

  // ---- 大钟面 ----
  {
    const cy = baseY + 10.4;
    const faceR = 6.1;
    const face = new THREE.Mesh(new THREE.CircleGeometry(faceR, 56), new THREE.MeshBasicMaterial({ map: T.clockFace, fog: false }));
    face.position.set(clockX, cy, backZ + 0.28);
    w.scene.add(face);
    D(GEO.torus, 0xffd166, clockX, cy, backZ + 0.36, faceR * 1.075, faceR * 1.075, 0.9, 0, 0, 0);
    D(GEO.torus, 0x8a6427, clockX, cy, backZ + 0.3, faceR * 1.16, faceR * 1.16, 0.5, 0, 0, 0);
    // 钟面外圈灯泡
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU;
      const bx = clockX + Math.cos(a) * faceR * 1.075;
      const by = cy + Math.sin(a) * faceR * 1.075;
      w.glow.add(bx, by, backZ + 0.62, i % 2 ? 0xffd27a : 0xfff0c8, 1.7, 0.55, 0.7);
    }
    w.glow.add(clockX, cy, backZ + 0.5, 0xffd9a0, faceR * 4.6, 0.32, 0);
    // 指针
    const handMat = new THREE.MeshBasicMaterial({ color: 0x3a2a6e, fog: false });
    const hourGeo = new THREE.BoxGeometry(0.46, 3.4, 0.16);
    hourGeo.translate(0, 1.6, 0);
    const hourH = new THREE.Mesh(hourGeo, handMat);
    hourH.position.set(clockX, cy, backZ + 0.5);
    const minGeo = new THREE.BoxGeometry(0.32, 4.9, 0.16);
    minGeo.translate(0, 2.3, 0);
    const minH = new THREE.Mesh(minGeo, handMat);
    minH.position.set(clockX, cy, backZ + 0.62);
    w.scene.add(hourH, minH);
    const hub = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 10), new THREE.MeshBasicMaterial({ color: 0xffcf6e, fog: false }));
    hub.position.set(clockX, cy, backZ + 0.72);
    w.scene.add(hub);
    w.animated.push({
      update: (ad, time) => {
        hourH.rotation.z = -(time * 0.055 + 1.15);
        minH.rotation.z = -(time * 0.55 + 2.2);
      },
    });
    // 钟面侧边齿轮
    buildGear(w, 3.1, 14, 0xb9862f, 0xffd27a, clockX - faceR - 3.6, cy + 2.2, backZ + 0.55, 0.22, 0.2);
    buildGear(w, 2.3, 11, 0x8b6aa8, 0xd9b8ff, clockX - faceR - 7.2, cy - 1.2, backZ + 0.55, -0.34, 0.5);
    buildGear(w, 3.4, 16, 0xa87a3c, 0xffd27a, clockX + faceR + 3.9, cy + 1.6, backZ + 0.55, -0.2, 0.1);
    buildGear(w, 2.5, 12, 0x7a5a9e, 0xd9b8ff, clockX + faceR + 7.6, cy - 1.8, backZ + 0.55, 0.3, 0.7);
  }

  // ---- 彩色星窗 ----
  for (const [dx, tex, starCol] of [[-16.5, T.windowNight2, 0xffe08a], [16.5, T.windowNight, 0xc9a2ff]]) {
    const wx = clockX + dx;
    if (wx < x0 + 3 || wx > x1 - 3) continue;
    const wy = baseY + 9.8;
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 7.2), new THREE.MeshBasicMaterial({ map: tex, fog: false }));
    pane.position.set(wx, wy, backZ + 0.26);
    w.scene.add(pane);
    D(GEO.box, 0x8a6a3a, wx, wy + 3.8, backZ + 0.34, 5.2, 0.34, 0.3);
    D(GEO.box, 0x8a6a3a, wx, wy - 3.8, backZ + 0.34, 5.2, 0.34, 0.3);
    for (const s of [-1, 1]) D(GEO.box, 0x8a6a3a, wx + s * 2.42, wy, backZ + 0.34, 0.34, 7.8, 0.3);
    D(GEO.halfTorus, 0xffcf6e, wx, wy + 3.95, backZ + 0.36, 2.6, 1.9, 1.0, 0, 0, 0);
    w.emissive.add(GEO.star5, starCol, wx, wy + 0.4, backZ + 0.46, 1.3, 1.3, 0.5);
    w.glow.add(wx, wy + 0.4, backZ + 0.8, starCol, 8.5, 0.34, 0.4);
  }

  // ---- 黄铜管道（背墙） ----
  {
    const zP = backZ + 0.42;
    const pipeCols = [0xd9a441, 0xb9862f, 0x9c7a4a];
    for (const [y, r, c] of [[2.62, 0.16, 0xd9a441], [3.6, 0.12, 0xc28a3a], [4.45, 0.1, 0x9c7a4a]]) {
      w.shiny.add(GEO.cyl, c, clockX, baseY + y, zP, r, wallW - 10, r, 0, 0, Math.PI / 2);
      for (let x = x0 + 5; x < x1 - 4; x += 7.2) {
        w.shiny.add(GEO.sphere, 0xffd27a, x, baseY + y, zP, r * 1.7, r * 1.7, r * 1.7);
      }
    }
    for (const dx of [-11.5, 11.5]) {
      const vx = clockX + dx;
      w.shiny.add(GEO.cyl, 0xd9a441, vx, baseY + 8.6, zP, 0.14, 13.2, 0.14);
      w.shiny.add(GEO.torus, 0xe8546a, vx, baseY + 6.2, zP + 0.2, 0.55, 0.55, 0.4, 0, 0, 0);
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * TAU;
        w.shiny.add(GEO.box, 0xe8546a, vx + Math.cos(a) * 0.27, baseY + 6.2 + Math.sin(a) * 0.27, zP + 0.2, 0.5, 0.07, 0.09, 0, 0, a);
      }
    }
  }

  // ---- 吊灯（链式枝形） ----
  [0.18, 0.5, 0.82].forEach((f, i) => {
    const lx = xMin + f * width;
    const lz = zMid + (i % 2 ? 1.6 : -1.4);
    const topY = baseY + 17.8;
    const y = baseY + 9.4 + (i % 2) * 0.7;
    D(GEO.cyl, 0x3a3050, lx, (topY + y) / 2 + 0.5, lz, 0.05, topY - y - 1, 0.05);
    D(GEO.torus, 0xffcf6e, lx, y + 0.55, lz, 1.5, 1.5, 0.28, Math.PI / 2, 0, 0);
    D(GEO.star5, 0xffd76a, lx, y - 0.5, lz, 0.5, 0.5, 0.3);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * TAU;
      const px = lx + Math.cos(a) * 1.4;
      const pz = lz + Math.sin(a) * 1.4;
      D(GEO.cyl, 0xfff0d6, px, y + 0.85, pz, 0.1, 0.42, 0.1);
      w.emissive.add(GEO.sphere, 0xffe6a8, px, y + 1.12, pz, 0.16, 0.2, 0.16);
      w.glow.add(px, y + 1.16, pz, 0xffd98a, 2.8, 0.62, 0.6);
    }
    w.glow.add(lx, y, lz, 0xffd9a0, 6.2, 0.3, 0.3);
    w._addLamp(lx, y, lz, 0xffbe74, 30, 34, 1.6);
  });

  // ---- 钟摆 ----
  [[xMin + width * 0.34, zBackCol + 0.6, 5.6, 0.24], [xMin + width * 0.66, zFrontCol - 0.6, 4.8, 0.18]].forEach(([px, pz, len, amp], i) => {
    const pivotY = baseY + 17.2;
    const g = new THREE.Group();
    g.position.set(px, pivotY, pz);
    const bq = new GeoBatch();
    bq.add(GEO.cyl, 0x5a4a8a, 0, -len / 2, 0, 0.07, len, 0.07);
    bq.add(GEO.sphere, 0xd9a441, 0, -len - 0.2, 0, 0.62, 0.62, 0.62);
    bq.add(GEO.sphere, 0xffe08a, 0.2, -len - 0.05, 0.3, 0.26, 0.26, 0.26);
    bq.add(GEO.torus, 0xffcf6e, 0, -len * 0.45, 0, 0.28, 0.28, 0.18, Math.PI / 2, 0, 0);
    const m = bq.build(M.matte, { castShadow: false });
    m.frustumCulled = false;
    g.add(m);
    w.scene.add(g);
    w.animated.push({
      update: (ad, time) => {
        g.rotation.z = Math.sin(time * (0.75 + i * 0.15) + i * 1.3) * amp;
      },
    });
  });

  // ---- 天花星灯串 ----
  const cols = [0xffd27a, 0xc9a2ff, 0x8fe9ff, 0x9fe8c8, 0xff9fb5];
  for (let x = x0 + 3; x < x1 - 3; x += 5.6) {
    for (let k = 0; k < 3; k++) {
      const yy = baseY + 16.8 - Math.abs(Math.sin((x + k) * 0.3)) * 1.2;
      w.glow.add(x + k * 1.4, yy, zBackCol + 1.6 + k * 1.3, cols[(Math.round(x) + k) % cols.length], 1.9, 0.5, 1);
    }
  }

  // ---- 风车下的星图地贴 ----
  if (fc) {
    const fy = topAtLocal(w.platforms, fc.x, fc.z);
    if (Number.isFinite(fy)) {
      const decal = new THREE.Mesh(new THREE.PlaneGeometry(15, 15), new THREE.MeshBasicMaterial({
        map: T.starMap, transparent: true, opacity: 0.95, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -2,
      }));
      decal.rotation.x = -Math.PI / 2;
      decal.position.set(fc.x, fy + 0.04, fc.z);
      decal.renderOrder = 2;
      w.scene.add(decal);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU + 0.3;
        w.glow.add(fc.x + Math.cos(a) * 5.4, fy + 0.3, fc.z + Math.sin(a) * 5.4, cols[i % cols.length], 1.9, 0.5, 1);
      }
    }
  }

  // ---- 墙面装饰：挂旗 / 星星战利品 ----
  for (let i = 0; i < 5; i++) {
    const bx = clockX - wallW * 0.38 + i * wallW * 0.19;
    if (Math.abs(bx - clockX) < 8.5) continue;
    D(GEO.box, 0x5a2f7e, bx, baseY + 14.2, backZ + 0.42, 1.7, 2.4, 0.08);
    D(GEO.cone, 0x5a2f7e, bx, baseY + 12.6, backZ + 0.42, 0.85, 0.8, 0.05, 0, 0, Math.PI);
    w.emissive.add(GEO.star5, cols[i % cols.length], bx, baseY + 14.3, backZ + 0.5, 0.4, 0.4, 0.14);
  }

  // ---- 暖光 ----
  w._addLamp(clockX, baseY + 8.5, zMin + 1.5, 0xffc47a, 34, 34, 1.6);
  w._addLamp(xMin + width * 0.2, baseY + 6.5, zMid, 0xbfa8ff, 22, 28, 1.65);
  w._addLamp(xMax - width * 0.2, baseY + 6.5, zMid, 0x8fd8ff, 22, 28, 1.65);
  void sb;
}
