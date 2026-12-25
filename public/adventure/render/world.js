// 《万物皆可借》BORROWED WONDERS — 三幕 3D 场景构建（借物铺 / 浮空夜市 / 星光钟楼）
// 读取 shared/levels.js 的 act 数据；所有几何/纹理程序化生成，不加载外网资源。
import * as THREE from '../vendor/three/three.module.min.js';
import {
  PAL, PROP_HEX, PROP_GLOW_HEX, GEO, GeoBatch, GlowField, seeded, clamp, lerp, damp, shade,
} from './materials.js';
import { VfxSystem } from './vfx.js';
import { decorateShop, decorateMarket, decorateTower } from './decor.js';

const TAU = Math.PI * 2;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function scaledBoxUV(w, h, d, tile = 2) {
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

export function topAt(platforms, x, z, margin = 0.05) {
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

/* ------------------------------ 小工具纹理 ------------------------------ */
function canvasTexture(w, h, draw, { repeat = false, srgb = true } = {}) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  draw(cv.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(cv);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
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

function makeSignTexture(main, sub) {
  return canvasTexture(1024, 256, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#3a2468');
    g.addColorStop(0.5, '#2a1850');
    g.addColorStop(1, '#1d113c');
    ctx.fillStyle = g;
    roundRect(ctx, 6, 6, w - 12, h - 12, 56);
    ctx.fill();
    ctx.strokeStyle = '#ffcf6e';
    ctx.lineWidth = 10;
    roundRect(ctx, 16, 16, w - 32, h - 32, 48);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,207,110,0.4)';
    ctx.lineWidth = 3;
    roundRect(ctx, 30, 30, w - 60, h - 60, 38);
    ctx.stroke();
    ctx.fillStyle = '#ffcf6e';
    for (const [x, y, s] of [[86, h / 2, 30], [w - 86, h / 2, 30], [w / 2 - 300, 58, 13], [w / 2 + 300, 58, 13]]) {
      starPath(ctx, x, y, s, s * 0.45, 5);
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
    ctx.fillText(sub, w / 2, 198);
  });
}

function makeSwirlTexture() {
  return canvasTexture(256, 256, (ctx, w, h) => {
    const c = w / 2;
    ctx.clearRect(0, 0, w, h);
    const g = ctx.createRadialGradient(c, c, 4, c, c, c);
    g.addColorStop(0, 'rgba(255,244,210,0.95)');
    g.addColorStop(0.28, 'rgba(255,196,120,0.55)');
    g.addColorStop(0.6, 'rgba(160,120,255,0.25)');
    g.addColorStop(1, 'rgba(80,60,200,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const cols = ['#ffcf6e', '#ff8fa3', '#7fe3ff', '#c9a2ff', '#fff3d0'];
    ctx.lineCap = 'round';
    for (let arm = 0; arm < 5; arm++) {
      ctx.strokeStyle = cols[arm % cols.length];
      ctx.lineWidth = 8 - arm;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) {
        const t = i / 40;
        const a = t * 4.2 + (arm / 5) * TAU;
        const r = 8 + t * (c - 20);
        const x = c + Math.cos(a) * r;
        const y = c + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const rnd = seeded(31);
    for (let i = 0; i < 26; i++) {
      const a = rnd() * TAU;
      const r = 16 + rnd() * (c - 24);
      const s = 2 + rnd() * 5;
      ctx.fillStyle = 'rgba(255,246,220,0.9)';
      starPath(ctx, c + Math.cos(a) * r, c + Math.sin(a) * r, s, s * 0.4, 4);
      ctx.fill();
    }
  });
}

function makeBallTexture() {
  return canvasTexture(256, 256, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#fff6da');
    g.addColorStop(0.45, '#ffd978');
    g.addColorStop(1, '#ff9d6b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const cols = ['#ff7f96', '#5fe3f5', '#c9a2ff', '#9fe8c8', '#ffffff'];
    const rnd = seeded(77);
    for (let i = 0; i < 26; i++) {
      const s = 10 + rnd() * 22;
      ctx.fillStyle = cols[i % cols.length];
      ctx.globalAlpha = 0.85;
      starPath(ctx, rnd() * w, rnd() * h, s, s * 0.44, 5);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, w * 0.42, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,145,110,0.6)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, w * 0.33, 0, TAU);
    ctx.stroke();
  });
}

/** 解析 act.minigame / levels.MINIGAME（只读渲染所需字段，口径对齐 sim.normMinigame） */
export function resolveMinigame(act, actIndex, levels) {
  let src = act && act.minigame && typeof act.minigame === 'object' ? act.minigame : null;
  if (!src) {
    const g = levels && levels.MINIGAME;
    if (g && typeof g === 'object' && clamp(Math.trunc(Number(g.act) || 0), 0, 99) === actIndex) src = g;
  }
  if (!src || !src.trigger || !isNum(src.trigger.x) || !isNum(src.trigger.z)) return null;
  const tx = src.trigger.x;
  const tz = src.trigger.z;
  const ty = isNum(src.trigger.y) ? src.trigger.y : 2;
  const ar = src.arena && typeof src.arena === 'object' ? src.arena : {};
  let xMin, xMax, zMin, zMax;
  if (['xMin', 'xMax', 'zMin', 'zMax'].some((k) => isNum(ar[k]))) {
    xMin = isNum(ar.xMin) ? ar.xMin : tx - 10;
    xMax = isNum(ar.xMax) ? ar.xMax : tx + 10;
    zMin = isNum(ar.zMin) ? ar.zMin : tz - 6;
    zMax = isNum(ar.zMax) ? ar.zMax : tz + 6;
  } else if (isNum(ar.cx) && isNum(ar.cz) && isNum(ar.r)) {
    xMin = ar.cx - ar.r; xMax = ar.cx + ar.r; zMin = ar.cz - ar.r; zMax = ar.cz + ar.r;
  } else {
    xMin = tx - 10; xMax = tx + 10; zMin = tz - 6; zMax = tz + 6;
  }
  if (xMax < xMin) [xMin, xMax] = [xMax, xMin];
  if (zMax < zMin) [zMin, zMax] = [zMax, zMin];
  if (xMax - xMin < 4) xMax = xMin + 4;
  if (zMax - zMin < 4) zMax = zMin + 4;
  const midX = (xMin + xMax) / 2;
  const midZ = (zMin + zMax) / 2;
  const goalsSrc = src.goals && typeof src.goals === 'object' ? src.goals : {};
  const normGoal = (g, dx, dz) => ({
    x: isNum(g?.x) ? g.x : dx,
    z: isNum(g?.z) ? g.z : dz,
    r: clamp(isNum(g?.r) ? g.r : 1.5, 0.3, 8),
  });
  const goals = {
    left: normGoal(goalsSrc.left, xMin + 1.3, midZ),
    right: normGoal(goalsSrc.right, xMax - 1.3, midZ),
  };
  return {
    trigger: { x: tx, y: ty, z: tz, r: isNum(src.trigger.r) ? src.trigger.r : 2.2 },
    arena: { xMin, xMax, zMin, zMax },
    goals,
    ballRadius: clamp(isNum(src.ballRadius) ? src.ballRadius : 0.85, 0.2, 3),
    ballStart: { x: isNum(src.ballStart?.x) ? src.ballStart.x : midX, z: isNum(src.ballStart?.z) ? src.ballStart.z : midZ },
    winScore: isNum(src.winScore) ? src.winScore : (isNum(src.scoreToWin) ? src.scoreToWin : 2),
    label: typeof src.label === 'string' ? src.label : '星光弹弹球',
  };
}

/* ========================================================================== *
 * World
 * ========================================================================== */
export class World {
  /**
   * @param {{act:object, actIndex:number, levels:object, textures:object, quality:'high'|'low', mode:'lan'|'local'}} opts
   */
  constructor({ act, actIndex, levels, textures, quality = 'high', mode = 'lan' }) {
    this.act = act || {};
    this.actIndex = actIndex | 0;
    this.levels = levels || {};
    this.textures = textures;
    this.quality = quality === 'low' ? 'low' : 'high';
    this.mode = mode === 'local' ? 'local' : 'lan';

    const th = String(this.act.theme || ['shop', 'market', 'tower'][this.actIndex] || 'shop').toLowerCase();
    this.theme = th === 'market' || th === 'tower' ? th : 'shop';

    // 边界
    const b = this.act.bounds || {};
    this.bounds = {
      xMin: isNum(b.xMin) ? b.xMin : -3,
      xMax: isNum(b.xMax) ? b.xMax : 40,
      zMin: isNum(b.zMin) ? b.zMin : -10,
      zMax: isNum(b.zMax) ? b.zMax : 10,
      killY: isNum(b.killY) ? b.killY : -8,
    };
    const bd = this.bounds;
    this.xMid = (bd.xMin + bd.xMax) / 2;
    this.zMid = (bd.zMin + bd.zMax) / 2;

    // 数据清洗
    const platforms = [];
    for (const p of Array.isArray(this.act.platforms) ? this.act.platforms : []) {
      if (!p || !isNum(p.x) || !isNum(p.y) || !isNum(p.z)) continue;
      platforms.push({
        id: String(p.id ?? `p${platforms.length}`), x: p.x, y: p.y, z: p.z,
        w: Math.abs(isNum(p.w) ? p.w : 2), h: Math.abs(isNum(p.h) ? p.h : 0.5), d: Math.abs(isNum(p.d) ? p.d : 2),
        style: String(p.style || 'plank'), kind: String(p.kind || ''),
      });
    }
    this.platforms = platforms;
    this.sources = (Array.isArray(this.act.sources) ? this.act.sources : []).filter((s) => s && isNum(s.x) && isNum(s.y) && isNum(s.z) && s.prop);
    this.receiversDef = (Array.isArray(this.act.receivers) ? this.act.receivers : []).filter((r) => r && isNum(r.x) && isNum(r.y) && isNum(r.z));
    this.doorsDef = (Array.isArray(this.act.doors) ? this.act.doors : []).filter((d) => d && isNum(d.x) && isNum(d.z));
    this.collectiblesDef = (Array.isArray(this.act.collectibles) ? this.act.collectibles : []).filter((c) => c && isNum(c.x) && isNum(c.y) && isNum(c.z));
    this.anchorsDef = (Array.isArray(this.act.anchors) ? this.act.anchors : []).filter((a) => a && isNum(a.x) && isNum(a.y) && isNum(a.z));
    this.checkpoints = (Array.isArray(this.act.checkpoints) ? this.act.checkpoints : []).filter((c) => c && isNum(c.x) && isNum(c.z));
    this.mg = resolveMinigame(this.act, this.actIndex, this.levels);

    // 出生点 / 基准地面
    const sp = (Array.isArray(this.act.spawns) && this.act.spawns[0]) || this.checkpoints[0] || { x: bd.xMin + 3, z: 0, y: 0 };
    this.spawnPoint = { x: isNum(sp.x) ? sp.x : bd.xMin + 3, y: isNum(sp.y) ? sp.y : 0, z: isNum(sp.z) ? sp.z : 0 };
    this.baseY = topAt(platforms, this.spawnPoint.x, this.spawnPoint.z) ?? this.spawnPoint.y;

    // 终章星灯中心
    const stars = this.receiversDef.filter((r) => r.kind === 'star' || r.finale === true || String(r.visual || '').toLowerCase().includes('starlamp'));
    if (stars.length) {
      let sx = 0, sy = 0, sz = 0, syMax = -Infinity;
      for (const s of stars) { sx += s.x; sy += s.y; sz += s.z; syMax = Math.max(syMax, s.y + (s.h || 0.9)); }
      this.finaleCenter = { x: sx / stars.length, y: sy / stars.length, z: sz / stars.length, topY: syMax, count: stars.length };
    } else this.finaleCenter = null;

    // 场景
    this.scene = new THREE.Scene();
    this.scene.name = `world-${this.theme}`;
    this.scene.background = new THREE.Color(0x120e38);
    this.decor = new GeoBatch();
    this.emissive = new GeoBatch();
    this.shiny = new GeoBatch();
    this.glow = new GlowField();
    this.animated = [];
    this.colliders = [];
    this.receivers = new Map();
    this.sourcesById = new Map();
    this.doors = [];
    this.collectibles = new Map();
    this.anchors = [];
    this.windmill = null;
    this.minigame = null;
    this.lights = { lamps: [] };
    this.cameraBounds = {
      xMin: bd.xMin - 14, xMax: bd.xMax + 14, zMin: bd.zMin - 14, zMax: bd.zMax + 14,
      yMin: this.baseY - 16, yMax: this.baseY + 36,
    };
    this.ambTimer = 0;
    this.vfx = new VfxSystem(textures, this.quality);
    this._signs = {};
    this._buildMaterials();
    this._buildLights();
    this._buildSky();
    this._buildPlatforms();
    if (this.theme === 'shop') decorateShop(this);
    else if (this.theme === 'market') decorateMarket(this);
    else decorateTower(this);
    this._buildActObjects();
    this._buildMinigame();
    this._finalizeStatics();
    this.scene.add(this.vfx.group);
    this.disposed = false;
  }

  /* ------------------------------ 材质 ------------------------------ */
  _buildMaterials() {
    const T = this.textures;
    const th = this.theme;
    const lam = (map, extra = {}) => new THREE.MeshLambertMaterial({ map, ...extra });
    this.mats = {
      matte: new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
      emissive: new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }),
      shiny: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.22, flatShading: true }),
      lantern: new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }),
      wood: lam(th === 'shop' ? T.woodShop : th === 'market' ? T.woodMarket : T.woodTower),
      floor: lam(th === 'shop' ? T.floorShop : th === 'market' ? T.woodMarket : T.woodTower),
      plank: lam(th === 'shop' ? T.plankShop : th === 'market' ? T.plankMarket : T.plankTower),
      shelf: lam(T.shelf),
      stone: lam(T.stone),
      roof: lam(th === 'shop' ? T.roofShop : T.roofTower),
      metal: lam(th === 'tower' ? T.brass : T.metalCool, { emissive: 0x221408, emissiveIntensity: 0.35 }),
      cloud: lam(T.cloudTop),
      bookCover: lam(T.bookCover),
      pages: lam(T.pages),
      glass: new THREE.MeshPhongMaterial({
        map: T.ice, transparent: true, opacity: 0.9, shininess: 90, specular: 0x9fe8ff,
        emissive: 0x1c5a78, emissiveIntensity: 0.4, depthWrite: true,
      }),
      rug: lam(T.rug, { transparent: true }),
    };
    this._swirlTex = makeSwirlTexture();
    this._ballTex = makeBallTexture();
  }

  _glowSprite(color, size, opacity, tex) {
    const mat = new THREE.SpriteMaterial({
      map: tex || this.textures.glow, color, transparent: true, opacity,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    const sp = new THREE.Sprite(mat);
    sp.scale.setScalar(size);
    sp.renderOrder = 6;
    return sp;
  }

  _iconSprite(prop, size = 0.9) {
    const tex = this.textures.icon && this.textures.icon[prop];
    const mat = new THREE.SpriteMaterial({
      map: tex || this.textures.glow, color: PROP_GLOW_HEX[prop] || 0xffffff,
      transparent: true, opacity: 0.95, depthWrite: false, depthTest: true, fog: false,
    });
    const sp = new THREE.Sprite(mat);
    sp.scale.setScalar(size);
    sp.renderOrder = 9;
    return sp;
  }

  /* ------------------------------ 灯光 ------------------------------ */
  _buildLights() {
    const th = this.theme;
    const cfg = th === 'shop'
      ? { sky: 0xb9adff, ground: 0xffb37a, hemi: 1.1, sun: 0xffe3bd, sunI: 1.85, fill: 0x8c8cff, fillI: 0.45 }
      : th === 'market'
        ? { sky: 0x9a93ff, ground: 0xffb489, hemi: 1.2, sun: 0xffdfb5, sunI: 1.7, fill: 0x6f8cff, fillI: 0.55 }
        : { sky: 0x9c92ff, ground: 0xe0a070, hemi: 1.05, sun: 0xffe1b8, sunI: 1.7, fill: 0x7f8cff, fillI: 0.5 };
    const hemi = new THREE.HemisphereLight(cfg.sky, cfg.ground, cfg.hemi);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(cfg.sun, cfg.sunI);
    sun.castShadow = this.quality !== 'low';
    if (sun.castShadow) {
      const size = this.quality === 'low' ? 1024 : this.mode === 'local' ? 1536 : 2048;
      sun.shadow.mapSize.set(size, size);
      const ext = this.mode === 'local' ? 21 : 18;
      sun.shadow.camera.left = -ext;
      sun.shadow.camera.right = ext;
      sun.shadow.camera.top = ext;
      sun.shadow.camera.bottom = -ext;
      sun.shadow.camera.near = 1;
      sun.shadow.camera.far = 90;
      sun.shadow.bias = -0.0006;
      sun.shadow.normalBias = 0.05;
      sun.userData.extent = ext;
    }
    sun.position.set(12, 22, 9);
    this.scene.add(sun);
    this.scene.add(sun.target);
    const fill = new THREE.DirectionalLight(cfg.fill, cfg.fillI);
    fill.position.set(-10, 8, -12);
    this.scene.add(fill);
    this.lights = { hemi, sun, fill, lamps: [] };
  }

  _addLamp(x, y, z, color = 0xffb45e, intensity = 30, distance = 26, decay = 1.7) {
    const l = new THREE.PointLight(color, intensity, distance, decay);
    l.position.set(x, y, z);
    this.scene.add(l);
    this.lights.lamps.push(l);
    return l;
  }

  /* ------------------------------ 天空 ------------------------------ */
  _makeSkyDome(stops) {
    const geo = new THREE.SphereGeometry(300, 32, 20);
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const cs = stops.map(([t, hex]) => [t, new THREE.Color(hex)]);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 300;
      let a = cs[0];
      let b = cs[cs.length - 1];
      for (let k = 0; k < cs.length - 1; k++) {
        if (y >= cs[k][0] && y <= cs[k + 1][0]) { a = cs[k]; b = cs[k + 1]; break; }
      }
      const tt = clamp((y - a[0]) / Math.max(1e-5, b[0] - a[0]), 0, 1);
      c.copy(a[1]).lerp(b[1], tt);
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, depthWrite: false, fog: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -10;
    mesh.name = 'sky';
    return mesh;
  }

  _addStarField(count, minY = 0.04) {
    const rnd = seeded(901 + this.actIndex * 37);
    const cols = [0xffffff, 0xfff0c8, 0xcfe6ff, 0xd9c8ff, 0xffd0e0, 0xbfeaff];
    for (let i = 0; i < count; i++) {
      const y = minY + rnd() * (0.96 - minY);
      const a = rnd() * TAU;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const R = 255 + rnd() * 16;
      const big = rnd() < 0.08;
      this.glow.add(
        Math.cos(a) * r * R, y * R + 30, Math.sin(a) * r * R,
        cols[Math.floor(rnd() * cols.length)],
        big ? 5.5 + rnd() * 4 : 2.2 + rnd() * rnd() * 3.6,
        big ? 0.95 : 0.5 + rnd() * 0.4, 1,
      );
    }
  }

  _addMoon({ x, y, z, r = 20, color = 0xfff2cf, halo = 0xffd9a0 }) {
    const mat = new THREE.MeshBasicMaterial({ color, fog: false });
    const moon = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 16), mat);
    moon.position.set(x, y, z);
    moon.name = 'moon';
    this.scene.add(moon);
    const crater = new THREE.MeshBasicMaterial({ color: shade(color, -0.12), fog: false });
    const spots = [[-0.3, 0.25, 0.6, 0.22], [0.35, -0.2, 0.55, 0.3], [0.05, 0.42, 0.5, 0.16], [-0.4, -0.3, 0.55, 0.18], [0.5, 0.25, 0.45, 0.14]];
    for (const [dx, dy, dz, s] of spots) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(r * s, 12, 8), crater);
      m.position.set(x + dx * r, y + dy * r, z + dz * r);
      this.scene.add(m);
    }
    // 光晕（用发光点放大）
    this.glow.add(x, y, z, halo, r * 7.5, 0.3, 0);
    this.glow.add(x, y, z, halo, r * 4.2, 0.36, 0);
    this.glow.add(x, y, z, 0xffffff, r * 2.6, 0.3, 0);
  }

  _addSkyGlow(color, x, y, z, size, opacity) {
    const sp = this._glowSprite(color, size, opacity);
    sp.position.set(x, y, z);
    sp.material.depthTest = true;
    this.scene.add(sp);
    return sp;
  }

  _buildSky() {
    const th = this.theme;
    if (th === 'shop') {
      this.scene.background = new THREE.Color(0x130e36);
      this.scene.fog = new THREE.Fog(0x1d1448, 30, 120);
    } else if (th === 'market') {
      this.scene.background = new THREE.Color(0x120e3e);
      this.scene.fog = new THREE.Fog(0x2a1c66, 50, 200);
      this.scene.add(this._makeSkyDome([
        [-0.3, 0x1c1248], [0.0, 0xa8508a], [0.035, 0x6a3598], [0.1, 0x3a2580],
        [0.24, 0x201a64], [0.48, 0x130f48], [0.75, 0x0b0a32], [1, 0x06061e],
      ]));
      this._addStarField(320, 0.015);
      this._addMoon({ x: -84, y: 98, z: -188, r: 21, color: 0xfff3d2, halo: 0xffd29a });
      this._addSkyGlow(0x8a5cff, -150, 40, 120, 190, 0.2);
      this._addSkyGlow(0x5fd0ff, 170, 30, 150, 170, 0.16);
    } else {
      this.scene.background = new THREE.Color(0x0d0b32);
      this.scene.fog = new THREE.Fog(0x1b1650, 50, 200);
      this.scene.add(this._makeSkyDome([
        [-0.3, 0x33205e], [0.02, 0x8a4a98], [0.1, 0x5a3a9a], [0.26, 0x2c2472],
        [0.5, 0x17144e], [0.78, 0x0c0a36], [1, 0x060620],
      ]));
      this._addStarField(280, 0.05);
      this._addMoon({ x: 96, y: 112, z: -186, r: 24, color: 0xfff4d8, halo: 0xbfd4ff });
      this._addSkyGlow(0x6f6cff, -170, 30, 130, 200, 0.18);
      this._addSkyGlow(0xc06aff, 150, 70, 120, 160, 0.14);
    }
  }

  /* ------------------------------ 平台 ------------------------------ */
  _makeTexMesh(geo, mat, x, y, z, { cast = true, receive = true } = {}) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = cast;
    m.receiveShadow = receive;
    this.scene.add(m);
    return m;
  }

  _buildPlatforms() {
    for (let i = 0; i < this.platforms.length; i++) {
      const p = this.platforms[i];
      this.colliders.push({
        minX: p.x - p.w / 2, maxX: p.x + p.w / 2, minY: p.y - p.h / 2, maxY: p.y + p.h / 2,
        minZ: p.z - p.d / 2, maxZ: p.z + p.d / 2, id: p.id,
      });
      this._buildOnePlatform(p, i, seeded(733 + i * 131 + this.actIndex * 17));
    }
  }

  _buildOnePlatform(p, idx, sb) {
    const style = p.style;
    const w = p.w;
    const h = p.h;
    const d = p.d;
    const x = p.x;
    const y = p.y;
    const z = p.z;
    const top = y + h / 2;
    const bot = y - h / 2;
    const M = this.mats;
    const th = this.theme;

    if (style === 'cushion') {
      if (p.kind === 'minigame') {
        // 弹弹球场：深靛紫大软垫 + 金边，给场地发光线留出对比
        this.decor.add(GEO.sphere, 0x5a49b8, x, top - h * 0.92, z, w * 0.49, h * 0.92, d * 0.49);
        this.decor.add(GEO.sphere, 0x7a67e0, x, top - h * 0.92, z, w * 0.38, h * 0.945, d * 0.38);
        this.decor.add(GEO.torus, 0xffcf6e, x, top - h * 0.2, z, w * 0.46, d * 0.46, h * 1.25, Math.PI / 2, 0, 0);
        this.decor.add(GEO.torus, 0xff9fb5, x, top - h * 0.5, z, w * 0.485, d * 0.485, h * 0.5, Math.PI / 2, 0, 0);
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
          this.decor.add(GEO.sphere, 0xffe08a, x + sx * w * 0.2, top - h * 0.085, z + sz * d * 0.2, 0.09, 0.05, 0.09);
        }
        return;
      }
      const cols = [0xff9fb5, 0xffdf9a, 0xc9a2ff, 0xa8e6cf, 0xffc09a];
      const col = cols[idx % cols.length];
      this.decor.add(GEO.sphere, col, x, top - h * 0.92, z, w * 0.49, h * 0.92, d * 0.49);
      this.decor.add(GEO.sphere, shade(col, 0.22), x, top - h * 0.92, z, w * 0.36, h * 0.945, d * 0.36);
      // 滚边
      this.decor.add(GEO.torus, shade(col, -0.2), x, top - h * 0.22, z, w * 0.46, d * 0.46, h * 1.3, Math.PI / 2, 0, 0);
      // 扣子
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        this.decor.add(GEO.sphere, shade(col, -0.32), x + sx * w * 0.2, top - h * 0.085, z + sz * d * 0.2, 0.075, 0.045, 0.075);
      }
      this.decor.add(GEO.sphere, shade(col, -0.34), x, top - h * 0.015, z, 0.08, 0.045, 0.08);
      return;
    }

    if (style === 'cloud') {
      const slabH = Math.max(0.18, h * 0.6);
      this._makeTexMesh(scaledBoxUV(w, slabH, d, 2.6), M.cloud, x, top - slabH / 2, z);
      // 云朵鼓包
      const cols = [0xf3efff, 0xe4dcff, 0xd4c8ff, 0xc8baf7, 0xf8f5ff];
      const n = Math.max(6, Math.round((w * d) / 7));
      for (let i = 0; i < n; i++) {
        const px = x + (sb() - 0.5) * w * 0.95;
        const pz = z + (sb() - 0.5) * d * 0.95;
        const r = 0.6 + sb() * 1.1;
        const col = cols[Math.floor(sb() * cols.length)];
        this.decor.add(GEO.ico1, col, px, top - slabH - r * 0.35 - sb() * 0.3, pz, r, r * 0.8, r, 0, sb() * TAU, 0);
      }
      // 边沿小云
      const edge = (ox, oz) => {
        const r = 0.42 + sb() * 0.35;
        this.decor.add(GEO.ico1, cols[Math.floor(sb() * cols.length)], ox, top - slabH * 0.9, oz, r, r * 0.78, r, 0, sb() * TAU, 0);
      };
      const nx = Math.max(2, Math.round(w / 1.1));
      const nz = Math.max(2, Math.round(d / 1.1));
      for (let i = 0; i <= nx; i++) { edge(x - w / 2 + (i / nx) * w, z - d / 2 + 0.12); edge(x - w / 2 + (i / nx) * w, z + d / 2 - 0.12); }
      for (let i = 0; i <= nz; i++) { edge(x - w / 2 + 0.12, z - d / 2 + (i / nz) * d); edge(x + w / 2 - 0.12, z - d / 2 + (i / nz) * d); }
      return;
    }

    if (style === 'book') {
      const coverH = 0.09;
      const pagesH = Math.max(0.08, h - coverH * 2);
      const pages = this._makeTexMesh(scaledBoxUV(w - 0.28, pagesH, d - 0.24, 0.9), M.pages, x, y, z);
      pages.name = 'book-pages';
      const topCover = this._makeTexMesh(new THREE.BoxGeometry(w, coverH, d), M.bookCover, x, top - coverH / 2, z);
      const botCover = this._makeTexMesh(new THREE.BoxGeometry(w + 0.05, coverH, d + 0.05), M.bookCover, x, bot + coverH / 2, z);
      topCover.name = 'book-cover';
      botCover.name = 'book-cover';
      // 书脊
      const spineCol = th === 'shop' ? 0x7a2f5e : th === 'market' ? 0x3f2f8e : 0x3a2a6e;
      this.decor.add(GEO.box, spineCol, x - w / 2 - 0.02, y, z, 0.14, h * 0.98, d);
      this.decor.add(GEO.box, 0xffcf6e, x - w / 2 - 0.05, y + h * 0.26, z, 0.08, 0.05, d * 0.98);
      this.decor.add(GEO.box, 0xffcf6e, x - w / 2 - 0.05, y - h * 0.26, z, 0.08, 0.05, d * 0.98);
      return;
    }

    // ---- 纹理盒子类 ----
    let mat = M.plank;
    let tile = 1.9;
    if (style === 'wood') { mat = M.wood; tile = 2.2; }
    else if (style === 'floor') { mat = M.floor; tile = 2.5; }
    else if (style === 'plank') { mat = M.plank; tile = 1.8; }
    else if (style === 'shelf') { mat = M.shelf; tile = 2.0; }
    else if (style === 'stone') { mat = M.stone; tile = 2.4; }
    else if (style === 'roof') { mat = M.roof; tile = 2.2; }
    else if (style === 'metal') { mat = M.metal; tile = 2.0; }
    else if (style === 'glass') { mat = M.glass; tile = 1.6; }

    const mesh = this._makeTexMesh(scaledBoxUV(w, h, d, tile), mat, x, y, z, {
      cast: style !== 'glass', receive: style !== 'glass',
    });
    mesh.name = `platform-${p.id}`;

    if (style === 'glass') {
      // 冰晶装饰
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        this.decor.add(GEO.cone, 0xcfF6ff, x + sx * (w / 2 - 0.12), bot - 0.18, z + sz * (d / 2 - 0.12), 0.12, 0.5, 0.12, Math.PI, 0, 0);
        this.decor.add(GEO.sphere, 0xeafcff, x + sx * (w / 2 - 0.2), top + 0.02, z + sz * (d / 2 - 0.2), 0.15, 0.07, 0.15);
      }
      return;
    }

    if (style === 'shelf') {
      const rows = Math.max(1, Math.min(4, Math.floor(h / 0.82)));
      const rowH = h / rows;
      const bookCols = [0xff7f96, 0x5fe3f5, 0xffcf6e, 0x9fe8c8, 0xc9a2ff, 0xfff0d2, 0x5b7cfa, 0xffa3b5, 0xffa64d, 0x7a4fd0];
      for (const side of [-1, 1]) {
        for (let r = 0; r < rows; r++) {
          const rowBottom = bot + r * rowH;
          this.decor.add(GEO.box, 0x3c2418, x, rowBottom + 0.05, z + side * (d / 2 + 0.08), w - 0.06, 0.07, 0.22);
          let cx = x - w / 2 + 0.22;
          const end = x + w / 2 - 0.22;
          let guard = 0;
          while (cx < end - 0.12 && guard++ < 120) {
            if (sb() < 0.14) { cx += 0.22 + sb() * 0.45; continue; }
            const bw = Math.min(0.18, 0.09 + sb() * 0.1);
            const bh = Math.max(0.15, Math.min(rowH - 0.2, 0.3 + sb() * 0.34));
            const bd = 0.07 + sb() * 0.05;
            const col = bookCols[Math.floor(sb() * bookCols.length)];
            const lean = sb() < 0.1 ? (sb() - 0.5) * 0.3 : 0;
            this.decor.add(GEO.box, col, cx + bw / 2, rowBottom + 0.085 + bh / 2, z + side * (d / 2 + 0.06 + bd / 2), bw, bh, bd, 0, 0, lean);
            cx += bw + 0.018;
          }
        }
      }
      // 顶边 + 底边木饰
      this.decor.add(GEO.box, th === 'shop' ? 0x5a3422 : 0x3a2a6e, x, top - 0.045, z, w + 0.02, 0.09, d + 0.02);
      this.decor.add(GEO.box, th === 'shop' ? 0x5a3422 : 0x3a2a6e, x, bot + 0.05, z, w + 0.1, 0.1, d + 0.1);
      return;
    }

    if (style === 'stone') {
      for (let i = 0; i < Math.round(w * 0.8); i++) {
        const px = x + (sb() - 0.5) * (w - 0.3);
        const pz = sb() < 0.5 ? z - d / 2 + 0.06 : z + d / 2 - 0.06;
        this.decor.add(GEO.ico, 0x63c98a, px, top - 0.02, pz, 0.14 + sb() * 0.1, 0.07, 0.14 + sb() * 0.08, 0, sb() * TAU, 0);
      }
      this.decor.add(GEO.box, 0x4f4a86, x, bot - 0.07, z, w + 0.1, 0.14, d + 0.1);
      return;
    }

    if (style === 'roof') {
      // 屋脊
      this.decor.add(GEO.cyl, th === 'shop' ? 0xffcf6e : 0xd9a441, x, top + 0.07, z, 0.11, w * 0.99, 0.11, 0, 0, Math.PI / 2);
      // 山墙封边
      this.decor.add(GEO.box, th === 'shop' ? 0x5a2f7e : 0x2c2a6e, x, bot - 0.05, z, w + 0.06, 0.12, d + 0.06);
      this.decor.add(GEO.box, 0x6e4630, x - w / 2 - 0.02, y, z, 0.12, 0.14, d + 0.04);
      this.decor.add(GEO.box, 0x6e4630, x + w / 2 + 0.02, y, z, 0.12, 0.14, d + 0.04);
      return;
    }

    if (style === 'metal') {
      const trim = th === 'tower' ? 0xffe07a : 0xdfe3ff;
      const edge = 0.07;
      // 四边包边
      this.decor.add(GEO.box, trim, x, top + 0.025, z - d / 2 + edge / 2, w + 0.06, 0.06, edge);
      this.decor.add(GEO.box, trim, x, top + 0.025, z + d / 2 - edge / 2, w + 0.06, 0.06, edge);
      this.decor.add(GEO.box, trim, x - w / 2 + edge / 2, top + 0.025, z, edge, 0.06, d + 0.06);
      this.decor.add(GEO.box, trim, x + w / 2 - edge / 2, top + 0.025, z, edge, 0.06, d + 0.06);
      // 角铆钉
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        this.decor.add(GEO.sphere, trim, x + sx * (w / 2 - 0.22), top + 0.07, z + sz * (d / 2 - 0.22), 0.07, 0.05, 0.07);
      }
      this.decor.add(GEO.box, th === 'tower' ? 0x6b4a2a : 0x3e458f, x, bot - 0.06, z, w * 0.9, 0.12, d * 0.9);
      return;
    }

    // wood / floor / plank 通用裙边
    const trimCol = th === 'shop' ? 0x5a3422 : th === 'market' ? 0x44317e : 0x33243f;
    if (h > 0.34) this.decor.add(GEO.box, trimCol, x, bot - 0.055, z, w + 0.09, 0.11, d + 0.09);
    if (h <= 0.6) {
      this.decor.add(GEO.box, trimCol, x, bot - 0.1, z - d * 0.34, w * 0.94, 0.1, 0.16);
      this.decor.add(GEO.box, trimCol, x, bot - 0.1, z + d * 0.34, w * 0.94, 0.1, 0.16);
    }
    if (style === 'plank' && w > 2.4) {
      // 木板端部金扣
      for (const sx of [-1, 1]) this.decor.add(GEO.box, 0xffcf6e, x + sx * (w / 2 - 0.1), top - 0.02, z, 0.1, 0.05, d * 0.96);
    }
  }

  /* ------------------------------ 通用装饰构件 ------------------------------ */
  _addCloudCluster(cx, cy, cz, w, d, sb, count = 4, cols = [0xf3efff, 0xe2daff, 0xd2c6ff, 0xc6b7f7]) {
    const arr = Array.isArray(cols) ? cols : [cols];
    for (let i = 0; i < count; i++) {
      const px = cx + (sb() - 0.5) * w;
      const pz = cz + (sb() - 0.5) * d;
      const r = 0.55 + sb() * 1.0;
      const col = arr[Math.floor(sb() * arr.length)];
      this.decor.add(GEO.ico1, col, px, cy + (sb() - 0.35) * 0.55 - r * 0.2, pz, r, r * 0.78, r, 0, sb() * TAU, 0);
    }
  }

  _addLantern(x, yTop, z, { len = 1.6, size = 0.62, color = 0xffc45e, accent = 0x8a3f2a, sway = 0.07, speed = 0.9, rope = 0x6a4a2e, light = 0, phase = 0 } = {}) {
    const g = new THREE.Group();
    g.position.set(x, yTop, z);
    const b = new GeoBatch();
    // 绳
    b.add(GEO.cyl, rope, 0, -(len - size * 0.5) / 2, 0, 0.025, Math.max(0.1, len - size), 0.025);
    // 灯身（竖椭球）
    b.add(GEO.sphere, color, 0, -len, 0, size * 0.62, size * 0.78, size * 0.62);
    // 上下盖
    b.add(GEO.cyl, accent, 0, -len + size * 0.74, 0, size * 0.3, size * 0.14, size * 0.3);
    b.add(GEO.cyl, accent, 0, -len - size * 0.74, 0, size * 0.26, size * 0.12, size * 0.26);
    // 流苏
    b.add(GEO.cyl, 0xffd166, 0, -len - size * 0.98, 0, 0.03, size * 0.4, 0.03);
    const mesh = b.build(this.mats.lantern, { castShadow: false });
    mesh.frustumCulled = false;
    g.add(mesh);
    const halo = this._glowSprite(color, size * 4.2, 0.5);
    halo.position.set(0, -len, 0);
    g.add(halo);
    this.scene.add(g);
    const ph = phase || (x * 0.37 + z * 0.53) % TAU;
    this.animated.push({
      update: (dt, time) => {
        g.rotation.z = Math.sin(time * speed + ph) * sway;
        g.rotation.x = Math.cos(time * speed * 0.8 + ph * 1.3) * sway * 0.6;
        halo.material.opacity = 0.45 + 0.12 * Math.sin(time * 2.1 + ph);
      },
    });
    if (light > 0) this._addLamp(x, yTop - len, z, color, light, 24, 1.7);
    return g;
  }

  /** 靠墙书架（世界坐标）；ry 控制朝向 */
  _addBookshelf(x, baseY, z, width, height, ry = 0, sb = seeded(1)) {
    const cs = Math.cos(ry);
    const sn = Math.sin(ry);
    const W = (lx, lz) => x + lx * cs + lz * sn;
    const Z = (lx, lz) => z - lx * sn + lz * cs;
    const depth = 0.62;
    const wood = this.theme === 'shop' ? 0x6e432c : this.theme === 'market' ? 0x4a368e : 0x40305e;
    const woodDark = shade(wood, -0.25);
    // 侧板 + 背板 + 顶板
    for (const sx of [-1, 1]) this.decor.add(GEO.box, wood, W(sx * (width / 2), 0), baseY + height / 2, Z(sx * (width / 2), 0), 0.16, height, depth, 0, ry, 0);
    this.decor.add(GEO.box, woodDark, W(0, -depth / 2 + 0.04), baseY + height / 2, Z(0, -depth / 2 + 0.04), width, height, 0.1, 0, ry, 0);
    this.decor.add(GEO.box, wood, W(0, 0.02), baseY + height + 0.06, Z(0, 0.02), width + 0.24, 0.16, depth + 0.12, 0, ry, 0);
    // 顶饰（拱形山花）
    this.decor.add(GEO.halfTorus, 0xffcf6e, W(0, 0.08), baseY + height + 0.1, Z(0, 0.08), width * 0.28, width * 0.2, width * 0.12, 0, ry, 0);
    const rows = Math.max(2, Math.round(height / 1.05));
    const rowH = height / rows;
    const bookCols = [0xff7f96, 0x5fe3f5, 0xffcf6e, 0x9fe8c8, 0xc9a2ff, 0xfff0d2, 0x5b7cfa, 0xffa3b5, 0xffa64d, 0x7a4fd0, 0x9fe8c8];
    for (let r = 0; r < rows; r++) {
      const ry0 = baseY + r * rowH;
      // 搁板
      this.decor.add(GEO.box, wood, W(0, 0.05), ry0 + 0.04, Z(0, 0.05), width - 0.12, 0.08, depth, 0, ry, 0);
      const top = ry0 + rowH + 0.06;
      let lx = -width / 2 + 0.2;
      const end = width / 2 - 0.2;
      let guard = 0;
      while (lx < end - 0.15 && guard++ < 90) {
        const kindRoll = sb();
        if (kindRoll < 0.1) { lx += 0.28 + sb() * 0.4; continue; }
        if (kindRoll > 0.93) {
          // 星星罐 / 地球仪之类小摆件
          const px = W(lx + 0.24, 0.08);
          const pz = Z(lx + 0.24, 0.08);
          const col = [0xffcf6e, 0x5fe3f5, 0xc9a2ff][Math.floor(sb() * 3)];
          this.decor.add(GEO.cyl, 0xeaf2ff, px, ry0 + 0.24, pz, 0.13, 0.3, 0.13);
          this.decor.add(GEO.sphere, col, px, ry0 + 0.26, pz + 0.06, 0.09, 0.09, 0.09);
          this.glow.add(px, ry0 + 0.26, pz + 0.1, col, 0.8, 0.4, 1);
          lx += 0.58;
          continue;
        }
        const bw = Math.min(0.17, 0.08 + sb() * 0.085);
        const bh = Math.min(rowH - 0.22, 0.42 + sb() * 0.34);
        const bd = 0.3 + sb() * 0.12;
        const col = bookCols[Math.floor(sb() * bookCols.length)];
        const lean = sb() < 0.1 ? (sb() - 0.5) * 0.3 : 0;
        this.decor.add(GEO.box, col, W(lx + bw / 2, depth / 2 - bd / 2 + 0.04), ry0 + 0.08 + bh / 2, Z(lx + bw / 2, depth / 2 - bd / 2 + 0.04), bw, bh, bd, 0, ry, lean);
        lx += bw + 0.016;
      }
    }
    // 暖光串
    for (let k = 0; k < 3; k++) {
      const lx = -width / 2 + (k + 0.5) * (width / 3);
      this.glow.add(W(lx, 0.36), baseY + height * 0.62 + k * 0.6, Z(lx, 0.36), 0xffc46a, 1.8, 0.4, 1);
    }
    return { W, Z, depth };
  }

  _addWindow(x, yBase, z, { w = 4.6, h = 5.8, tex, frame = 0x5a3a2c, gold = 0xffcf6e, curtains = [0x8a3a6e, 0x8a3a6e] } = {}) {
    const mat = new THREE.MeshBasicMaterial({ map: tex || this.textures.windowNight, fog: false });
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    pane.position.set(x, yBase + h / 2, z);
    this.scene.add(pane);
    const fr = 0.24;
    // 窗框
    this.decor.add(GEO.box, frame, x, yBase + h + fr / 2, z + 0.03, w + fr * 2, fr, 0.22);
    this.decor.add(GEO.box, frame, x, yBase - fr / 2, z + 0.03, w + fr * 2.4, fr * 1.2, 0.3);
    this.decor.add(GEO.box, frame, x - w / 2 - fr / 2, yBase + h / 2, z + 0.03, fr, h, 0.22);
    this.decor.add(GEO.box, frame, x + w / 2 + fr / 2, yBase + h / 2, z + 0.03, fr, h, 0.22);
    // 窗棂
    this.decor.add(GEO.box, frame, x, yBase + h / 2, z + 0.05, 0.12, h, 0.12);
    this.decor.add(GEO.box, frame, x, yBase + h * 0.36, z + 0.05, w, 0.11, 0.12);
    this.decor.add(GEO.box, frame, x, yBase + h * 0.68, z + 0.05, w, 0.11, 0.12);
    // 拱顶装饰
    this.decor.add(GEO.halfTorus, gold, x, yBase + h + fr, z + 0.06, w * 0.52, w * 0.34, w * 0.16, 0, 0, 0);
    // 窗帘
    for (const s of [-1, 1]) {
      const cx = x + s * (w / 2 + 0.5);
      this.decor.add(GEO.sphere, curtains[s < 0 ? 0 : 1], cx, yBase + h * 0.52, z + 0.22, 0.5, h * 0.52, 0.22);
      this.decor.add(GEO.torus, gold, cx, yBase + h * 0.42, z + 0.22, 0.34, 0.34, 0.12, 0, 0, 0);
    }
    // 窗台
    this.decor.add(GEO.box, frame, x, yBase - fr - 0.04, z + 0.28, w + 1.2, 0.14, 0.62);
    this.glow.add(x, yBase + h * 0.55, z + 0.4, 0xbfd8ff, w * 1.9, 0.16, 0);
    return pane;
  }

  /* ------------------------------ 幕内动态物体 ------------------------------ */
  _buildActObjects() {
    for (const s of this.sources) this._buildSource(s);
    for (const r of this.receiversDef) this._buildReceiver(r);
    for (const d of this.doorsDef) this._buildDoor(d);
    for (const c of this.collectiblesDef) this._buildCollectible(c);
    for (const a of this.anchorsDef) this._buildAnchor(a);
    if (this.theme === 'tower' || this.finaleCenter) this._buildWindmill();
  }

  _buildSource(def) {
    const prop = def.prop;
    const color = PROP_HEX[prop] || 0xffffff;
    const g = new THREE.Group();
    g.position.set(def.x, def.y, def.z);
    const vis = String(def.visual || '').toLowerCase();
    const label = String(def.label || '');
    const b = new GeoBatch();
    let bounceAmp = 0;

    if (prop === 'float') {
      if (vis.includes('jar') || label.includes('罐')) {
        // 云朵罐：玻璃罐里养着一小团云
        b.add(GEO.cyl, 0xfff0d6, 0, -0.62, 0, 0.5, 0.12, 0.5);
        b.add(GEO.sphere, 0xffe2a8, 0, -0.5, 0, 0.46, 0.16, 0.46);
        b.add(GEO.cyl, 0xbfe9ff, 0, 0.0, 0, 0.42, 0.94, 0.42);
        b.add(GEO.sphere, 0xffffff, -0.18, 0.14, 0.26, 0.24, 0.2, 0.2);
        b.add(GEO.sphere, 0xffffff, 0.16, 0.06, 0.3, 0.28, 0.22, 0.2);
        b.add(GEO.sphere, 0xe8f4ff, 0.02, 0.3, 0.24, 0.24, 0.22, 0.2);
        b.add(GEO.sphere, 0xf6faff, -0.08, -0.1, 0.36, 0.3, 0.15, 0.15);
        b.add(GEO.cyl, 0xffcf6e, 0, 0.56, 0, 0.32, 0.16, 0.32);
        b.add(GEO.sphere, 0xffe08a, 0, 0.7, 0, 0.1, 0.1, 0.1);
        b.add(GEO.star4, 0x9fe8ff, 0.32, 0.24, 0.4, 0.13, 0.13, 0.07);
        b.add(GEO.box, 0xffffff, -0.27, 0.2, 0.36, 0.06, 0.36, 0.05);
      } else if (vis.includes('cloud') || label.includes('云')) {
        b.add(GEO.ico1, 0xf4f0ff, 0, 0.0, 0, 0.66, 0.5, 0.62);
        b.add(GEO.ico1, 0xe4dcff, -0.4, -0.1, 0.14, 0.44, 0.36, 0.42);
        b.add(GEO.ico1, 0xffffff, 0.4, -0.06, -0.1, 0.42, 0.35, 0.44);
        b.add(GEO.sphere, 0xfff0c0, 0.3, -0.34, 0.36, 0.11, 0.11, 0.1);
        b.add(GEO.star5, 0x7fe3ff, 0.42, 0.32, 0.34, 0.2, 0.2, 0.12);
      } else {
        // 气球束
        b.add(GEO.sphere, 0x6fd6f7, 0, 0.42, 0, 0.42, 0.52, 0.42);
        b.add(GEO.cone, 0x4fb6dd, 0, -0.08, 0, 0.11, 0.16, 0.11, Math.PI, 0, 0);
        b.add(GEO.sphere, 0xffa3c4, -0.42, 0.2, -0.2, 0.28, 0.35, 0.28);
        b.add(GEO.cone, 0xe07f9c, -0.42, -0.14, -0.2, 0.08, 0.12, 0.08, Math.PI, 0, 0);
        b.add(GEO.sphere, 0xffe08a, 0.36, 0.12, -0.28, 0.21, 0.26, 0.21);
        b.add(GEO.cone, 0xe0b85c, 0.36, -0.13, -0.28, 0.06, 0.1, 0.06, Math.PI, 0, 0);
        b.add(GEO.sphere, 0xffffff, 0.16, 0.62, 0.3, 0.1, 0.08, 0.06);
        for (const [cx, cy, cz] of [[0, -0.08, 0], [-0.42, -0.14, -0.2], [0.36, -0.13, -0.28]]) {
          b.add(GEO.cyl, 0xfff4dd, cx * 0.55, -0.62, cz * 0.55, 0.016, 0.85, 0.016, 0, 0, -cx * 0.35);
        }
        b.add(GEO.sphere, 0xffd166, -0.06, -1.05, -0.05, 0.09, 0.09, 0.09);
      }
    } else if (prop === 'bounce') {
      if (vis.includes('pudding') || label.includes('布丁')) {
        // 弹弹布丁
        b.add(GEO.cyl, 0xfff6e8, 0, -0.64, 0, 0.7, 0.1, 0.7);
        b.add(GEO.sphere, 0xffe2a0, 0, -0.2, 0, 0.55, 0.52, 0.55);
        b.add(GEO.sphere, 0xfff0c8, 0, -0.24, 0, 0.58, 0.42, 0.58);
        b.add(GEO.sphere, 0xc8752a, 0, 0.26, 0, 0.46, 0.2, 0.46);
        for (let k = 0; k < 5; k++) {
          const aa = (k / 5) * TAU + 0.3;
          b.add(GEO.sphere, 0xc8752a, Math.cos(aa) * 0.4, 0.14, Math.sin(aa) * 0.4, 0.09, 0.17, 0.09);
        }
        b.add(GEO.sphere, 0xfffbf0, 0, 0.42, 0, 0.16, 0.11, 0.16);
        b.add(GEO.sphere, 0xff5a78, 0, 0.58, 0, 0.13, 0.13, 0.13);
        b.add(GEO.star4, 0xfff6e0, 0.4, 0.0, 0.34, 0.1, 0.1, 0.06);
        bounceAmp = 1;
      } else if (vis.includes('mushroom') || label.includes('蘑菇')) {
        b.add(GEO.cyl, 0xfff0d2, 0, -0.28, 0, 0.28, 0.62, 0.28);
        b.add(GEO.dome, 0xff7f96, 0, 0.02, 0, 0.62, 0.52, 0.62);
        b.add(GEO.sphere, 0xfff0d2, 0.3, 0.34, 0.24, 0.1, 0.06, 0.1);
        b.add(GEO.sphere, 0xfff0d2, -0.34, 0.26, 0.18, 0.08, 0.05, 0.08);
        b.add(GEO.sphere, 0xfff0d2, 0.02, 0.46, -0.2, 0.085, 0.05, 0.085);
        bounceAmp = 1;
      } else {
        // 弹簧玩具
        b.add(GEO.box, 0xff7f96, 0, -0.62, 0, 0.86, 0.12, 0.86);
        for (let i = 0; i < 4; i++) {
          b.add(GEO.torus, 0xffcf6e, 0, -0.46 + i * 0.16, 0, 0.3 - i * 0.015, 0.3 - i * 0.015, 0.2, Math.PI / 2, 0, 0);
        }
        b.add(GEO.box, 0xfff0d2, 0, 0.22, 0, 0.7, 0.1, 0.7);
        b.add(GEO.star5, 0xffb84d, 0, 0.44, 0, 0.26, 0.26, 0.16);
        b.add(GEO.sphere, 0xfff0d2, 0, 0.44, 0.16, 0.09, 0.09, 0.05);
      }
    } else if (prop === 'slick') {
      if (vis.includes('cone') || vis.includes('icecream') || label.includes('冰激凌') || label.includes('冰淇淋')) {
        b.add(GEO.cone, 0xe9b56e, 0, -0.12, 0, 0.3, 0.72, 0.3, Math.PI, 0, 0);
        b.add(GEO.sphere, 0x9fe8c8, 0, 0.28, 0, 0.34, 0.3, 0.34);
        b.add(GEO.sphere, 0xffb3c4, 0.05, 0.54, 0.02, 0.28, 0.25, 0.28);
        b.add(GEO.sphere, 0xfff0d2, -0.03, 0.76, 0.02, 0.2, 0.18, 0.2);
        b.add(GEO.sphere, 0xff6b7a, 0.0, 0.94, 0.0, 0.09, 0.09, 0.09);
      } else {
        // 冰棒
        b.add(GEO.cyl, 0xf2d9a6, 0, -0.5, 0, 0.06, 0.5, 0.06);
        b.add(GEO.box, 0x8fe6d2, 0, 0.12, 0, 0.62, 0.94, 0.26);
        b.add(GEO.sphere, 0x8fe6d2, 0, 0.59, 0, 0.31, 0.26, 0.13);
        b.add(GEO.box, 0xfff6e4, 0, 0.32, 0, 0.64, 0.12, 0.28);
        b.add(GEO.box, 0xfff6e4, -0.18, 0.2, 0, 0.1, 0.26, 0.29);
        b.add(GEO.star4, 0xfff6e4, 0, 0.0, 0.15, 0.1, 0.1, 0.05);
        b.add(GEO.cyl, 0xcfeeff, 0.02, -0.06, 0.14, 0.02, 0.28, 0.02, 0, 0, 0.5);
      }
    } else {
      // magnet：马蹄磁铁
      if (vis.includes('stone') || vis.includes('rock') || label.includes('磁石')) {
        b.add(GEO.ico1, 0x8f86d8, 0, 0, 0, 0.56, 0.5, 0.56);
        b.add(GEO.ico, 0xc9a2ff, 0.24, 0.26, 0.2, 0.24, 0.24, 0.24);
        b.add(GEO.star5, 0xe6d4ff, -0.02, 0.02, 0.5, 0.2, 0.2, 0.12);
      } else {
        b.add(GEO.halfTorus, 0xe8546a, 0, 0.16, 0, 0.4, 0.4, 0.62, 0, 0, 0);
        b.add(GEO.box, 0xe8546a, -0.33, -0.16, 0, 0.25, 0.42, 0.34);
        b.add(GEO.box, 0xe8546a, 0.33, -0.16, 0, 0.25, 0.42, 0.34);
        b.add(GEO.box, 0xdfe8ff, -0.33, -0.44, 0, 0.27, 0.16, 0.36);
        b.add(GEO.box, 0xdfe8ff, 0.33, -0.44, 0, 0.27, 0.16, 0.36);
        b.add(GEO.star4, 0xffe6a8, 0.33, -0.44, 0.2, 0.08, 0.08, 0.05);
        b.add(GEO.star4, 0xffe6a8, -0.33, -0.44, 0.2, 0.08, 0.08, 0.05);
      }
    }
    const mesh = b.build(this.mats.matte, { castShadow: this.quality !== 'low' });
    mesh.frustumCulled = false;
    g.add(mesh);
    const halo = this._glowSprite(PROP_GLOW_HEX[prop] || color, 2.9, 0.4);
    halo.position.y = 0.1;
    g.add(halo);
    const ringMat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.72, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.78, 0.035, 6, 36), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -0.78;
    g.add(ring);
    // 底部图标（提示这里能借什么）
    const icon = this._iconSprite(prop, 0.62);
    icon.position.set(0, 0.95, 0);
    icon.material.opacity = 0.85;
    g.add(icon);
    this.scene.add(g);
    const ctrl = { def, group: g, halo, ring, icon, mesh, prop, hi: 0, baseY: def.y, phase: (def.x * 0.7 + def.z * 0.3) % TAU, bounceAmp };
    this.sourcesById.set(def.id, ctrl);
    this.animated.push({
      update: (dt, time) => {
        const t = time + ctrl.phase;
        g.position.y = ctrl.baseY + Math.sin(t * 1.5) * 0.12;
        g.rotation.y = t * 0.55;
        const pulse = 1 + 0.06 * Math.sin(t * 2.6) + 0.16 * ctrl.hi;
        halo.material.opacity = 0.32 + 0.1 * Math.sin(t * 2.2) + 0.3 * ctrl.hi;
        halo.scale.setScalar(2.9 * pulse);
        ring.rotation.z = t * 0.8;
        ring.scale.setScalar(1 + 0.05 * Math.sin(t * 2.4) + 0.12 * ctrl.hi);
        ringMat.opacity = 0.6 + 0.15 * Math.sin(t * 2.4) + 0.25 * ctrl.hi;
        icon.position.y = 0.98 + Math.sin(t * 1.8) * 0.06;
        icon.material.opacity = 0.62 + 0.28 * ctrl.hi;
        icon.scale.setScalar(0.62 + 0.16 * ctrl.hi);
        if (ctrl.bounceAmp) {
          const sq = 1 + Math.sin(t * 3.4) * 0.06;
          mesh.scale.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq));
        }
      },
    });
  }

  _updateReceiver(r, snap, dt, time, ad) {
    const tx = snap ? snap.x : r.def.x;
    const ty = snap ? snap.y : r.def.y;
    const tz = snap ? snap.z : r.def.z;
    // 位置跟随（滑轨/升降直接平滑逼近）
    const k = r.moving ? 24 : 14;
    r.group.position.x = damp(r.group.position.x, tx, k, dt);
    r.group.position.y = damp(r.group.position.y, ty, k, dt);
    r.group.position.z = damp(r.group.position.z, tz, k, dt);
    const active = snap ? Boolean(snap.active) : Boolean(r.def.active);
    if (active && !r.active) { r.actT = 0.6; r.active = true; }
    if (!active) r.active = false;
    r.actT = Math.max(0, r.actT - dt);
    r.look(ad, time, r);
  }

  _buildReceiver(def) {
    const kind = ['rise', 'slide', 'magnet', 'bouncePad', 'star'].includes(def.kind) ? def.kind : 'rise';
    const accepts = def.accepts || 'float';
    const color = PROP_HEX[accepts] || 0xffffff;
    const glowCol = PROP_GLOW_HEX[accepts] || 0xffffff;
    const vis = String(def.visual || '').toLowerCase();
    const w = Math.abs(isNum(def.w) ? def.w : kind === 'star' ? 0.9 : 2);
    const h = Math.abs(isNum(def.h) ? def.h : kind === 'star' ? 0.9 : 0.5);
    const d = Math.abs(isNum(def.d) ? def.d : kind === 'star' ? 0.9 : 2);
    const g = new THREE.Group();
    g.position.set(def.x, def.y, def.z);
    this.scene.add(g);
    const M = this.mats;

    const rimMat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide,
    });
    let rim = null;
    const icon = this._iconSprite(accepts, 0.95);
    icon.position.set(0, h / 2 + 1.25, 0);
    g.add(icon);

    const r = {
      def, group: g, kind, accepts, active: false, actT: 0, icon, rimMat,
      moveFlash: 0, pulse: 0,
    };

    const makeRim = (sx, sy, thick = 0.035) => {
      const m = new THREE.Mesh(new THREE.TorusGeometry(0.8, thick, 6, 44), rimMat);
      m.rotation.x = Math.PI / 2;
      m.scale.set(sx, sy, 1);
      m.position.y = h / 2 + 0.06;
      g.add(m);
      return m;
    };

    if (kind === 'star' || vis.includes('starlamp') || vis.includes('star')) {
      // 星灯座
      const b = new GeoBatch();
      const stoneCol = this.theme === 'tower' ? 0x7a72b8 : 0x8a86c8;
      b.add(GEO.box, stoneCol, 0, -h / 2 + 0.1, 0, 1.05, 0.2, 1.05);
      b.add(GEO.box, shade(stoneCol, 0.15), 0, -h / 2 + 0.25, 0, 0.82, 0.12, 0.82);
      b.add(GEO.cyl, 0xd9b77a, 0, -h / 2 + 0.25 + (h - 0.3) * 0.42, 0, 0.24, (h - 0.3) * 0.84, 0.24);
      b.add(GEO.torus, 0xffcf6e, 0, -h / 2 + 0.42, 0, 0.3, 0.3, 0.14, Math.PI / 2, 0, 0);
      b.add(GEO.torus, 0xffcf6e, 0, h / 2 - 0.28, 0, 0.32, 0.32, 0.14, Math.PI / 2, 0, 0);
      b.add(GEO.box, 0x9a92d8, 0, h / 2 - 0.08, 0, 0.9, 0.16, 0.9);
      const base = b.build(M.matte, { castShadow: true });
      base.frustumCulled = false;
      g.add(base);
      // 星灯
      const starMat = new THREE.MeshLambertMaterial({
        color: shade(color, -0.3), emissive: glowCol, emissiveIntensity: 0.12, flatShading: true,
      });
      const star = new THREE.Mesh(GEO.star5, starMat);
      star.scale.set(0.62, 0.62, 0.44);
      star.position.y = h / 2 + 0.62;
      star.castShadow = false;
      g.add(star);
      const halo = this._glowSprite(glowCol, 3.2, 0.16);
      halo.position.y = h / 2 + 0.62;
      g.add(halo);
      r.star = star;
      r.starMat = starMat;
      r.halo = halo;
      rim = makeRim(Math.max(w, 0.9) * 0.62, Math.max(d, 0.9) * 0.62, 0.04);
      rim.position.y = h / 2 + 0.1;
      r.rim = rim;
      r.icon.position.set(0, h / 2 + 1.35, 0);
      r.look = (ad, time, rr) => {
        const act = rr.active;
        const ease = rr.actT > 0 ? 1 + rr.actT * 0.6 : 1;
        star.rotation.y = time * (act ? 2.2 : 0.7) + 0.4;
        star.position.y = h / 2 + 0.62 + Math.sin(time * 1.8 + rr.pulse) * 0.05;
        const k = damp(starMat.emissiveIntensity, act ? 1.5 * (0.88 + 0.12 * Math.sin(time * 4)) : 0.12, 5, ad);
        starMat.emissiveIntensity = k;
        starMat.color.set(act ? color : shade(color, -0.35));
        star.scale.setScalar((act ? 0.72 : 0.62) * ease * (1 + 0.04 * Math.sin(time * 3.4)));
        halo.material.opacity = damp(halo.material.opacity, act ? 0.55 + 0.15 * Math.sin(time * 4.2) : 0.16, 6, ad);
        halo.scale.setScalar((act ? 4.2 : 3.2) * (1 + 0.08 * Math.sin(time * 4)));
        halo.material.color.set(act ? glowCol : color);
        rr.rimMat.opacity = act ? 0.85 : 0.35 + 0.2 * Math.sin(time * 3 + rr.pulse);
        rr.icon.material.opacity = act ? 0 : 0.9;
        rr.icon.position.y = h / 2 + 1.35 + Math.sin(time * 1.9 + rr.pulse) * 0.07;
      };
      this.receivers.set(def.id, r);
      return;
    }

    if (kind === 'bouncePad' || vis.includes('spring') || vis.includes('pad')) {
      // 弹跳垫
      const pad = new THREE.Group();
      g.add(pad);
      const b = new GeoBatch();
      const padCol = accepts === 'bounce' ? 0xffb066 : 0xff8fb0;
      b.add(GEO.box, 0x8a5a3a, 0, -h / 2 + 0.08, 0, w * 0.88, 0.16, d * 0.88);
      b.add(GEO.box, 0xffd166, 0, -h / 2 + 0.2, 0, w * 0.8, 0.08, d * 0.8);
      for (let i = 0; i < 3; i++) {
        b.add(GEO.torus, 0xffcf6e, 0, -h / 2 + 0.3 + i * 0.11, 0, Math.min(w, d) * 0.3, Math.min(w, d) * 0.3, 0.2, Math.PI / 2, 0, 0);
      }
      b.add(GEO.sphere, padCol, 0, -h * 0.05 + 0.02, 0, w * 0.46, h * 0.56, d * 0.46);
      b.add(GEO.sphere, shade(padCol, 0.22), 0, h / 2 - h * 0.28, 0, w * 0.34, h * 0.3, d * 0.34);
      b.add(GEO.star5, 0xfff3d0, 0, h / 2 + 0.02, 0, 0.26, 0.26, 0.12, -Math.PI / 2, 0, 0);
      const mesh = b.build(M.matte, { castShadow: true });
      mesh.frustumCulled = false;
      pad.add(mesh);
      const halo = this._glowSprite(glowCol, Math.max(w, d) * 1.6, 0.22);
      halo.position.y = 0.2;
      g.add(halo);
      rim = makeRim(w * 0.47, d * 0.47, 0.04);
      r.pad = pad;
      r.halo = halo;
      r.rim = rim;
      r.look = (ad, time, rr) => {
        const squash = 1 - 0.26 * Math.max(0, rr.actT / 0.6);
        pad.scale.set(1 + (1 - squash) * 0.5, squash, 1 + (1 - squash) * 0.5);
        const act = rr.active;
        halo.material.opacity = damp(halo.material.opacity, act ? 0.48 + 0.12 * Math.sin(time * 4) : 0.2, 6, ad);
        halo.scale.setScalar(Math.max(w, d) * (act ? 2.0 : 1.6) * (1 + 0.05 * Math.sin(time * 3)));
        rr.rimMat.opacity = act ? 0.85 : 0.35 + 0.2 * Math.sin(time * 3 + rr.pulse);
        rr.icon.material.opacity = act ? 0 : 0.9;
        rr.icon.position.y = h / 2 + 1.3 + Math.sin(time * 1.9 + rr.pulse) * 0.07;
      };
      this.receivers.set(def.id, r);
      return;
    }

    if (kind === 'slide' || accepts === 'slick' || vis.includes('ice')) {
      // 冰块滑板
      const mesh = new THREE.Mesh(scaledBoxUV(w, h, d, 1.6), M.glass);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      g.add(mesh);
      const b = new GeoBatch();
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        b.add(GEO.cone, 0xcff6ff, sx * (w / 2 - 0.14), -h / 2 - 0.16, sz * (d / 2 - 0.14), 0.1, 0.46, 0.1, Math.PI, 0, 0);
        b.add(GEO.sphere, 0xeafcff, sx * (w / 2 - 0.16), h / 2 + 0.01, sz * (d / 2 - 0.16), 0.13, 0.06, 0.13);
      }
      b.add(GEO.star4, 0xffffff, 0, h / 2 + 0.035, 0, 0.34, 0.34, 0.05, -Math.PI / 2, 0, 0);
      const deco = b.build(M.matte, { castShadow: false });
      deco.frustumCulled = false;
      g.add(deco);
      const halo = this._glowSprite(glowCol, Math.max(w, d) * 1.7, 0.2);
      halo.position.y = 0.1;
      g.add(halo);
      rim = makeRim(w * 0.5, d * 0.5, 0.04);
      r.halo = halo;
      r.rim = rim;
      r.look = (ad, time, rr) => {
        const act = rr.active;
        halo.material.opacity = damp(halo.material.opacity, act ? 0.5 + 0.12 * Math.sin(time * 4) : 0.18, 6, ad);
        halo.scale.setScalar(Math.max(w, d) * (act ? 2.1 : 1.7));
        mesh.material.emissiveIntensity = damp(mesh.material.emissiveIntensity, act ? 0.85 : 0.35, 4, ad);
        rr.rimMat.opacity = act ? 0.85 : 0.35 + 0.2 * Math.sin(time * 3 + rr.pulse);
        rr.icon.material.opacity = act ? 0 : 0.9;
        rr.icon.position.y = h / 2 + 1.3 + Math.sin(time * 1.9 + rr.pulse) * 0.07;
      };
      this.receivers.set(def.id, r);
      return;
    }

    if (kind === 'magnet' || accepts === 'magnet' || vis.includes('metal')) {
      // 金属板
      const mat = this.theme === 'tower' ? M.metal : M.metal;
      const mesh = new THREE.Mesh(scaledBoxUV(w, h, d, 1.8), mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      g.add(mesh);
      const b = new GeoBatch();
      const trim = 0xffd88a;
      b.add(GEO.box, trim, 0, h / 2 + 0.02, d / 2 - 0.05, w + 0.04, 0.05, 0.08);
      b.add(GEO.box, trim, 0, h / 2 + 0.02, -d / 2 + 0.05, w + 0.04, 0.05, 0.08);
      b.add(GEO.box, trim, w / 2 - 0.05, h / 2 + 0.02, 0, 0.08, 0.05, d + 0.04);
      b.add(GEO.box, trim, -w / 2 + 0.05, h / 2 + 0.02, 0, 0.08, 0.05, d + 0.04);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        b.add(GEO.sphere, trim, sx * (w / 2 - 0.25), h / 2 + 0.06, sz * (d / 2 - 0.25), 0.065, 0.045, 0.065);
      }
      const deco = b.build(M.matte, { castShadow: false });
      deco.frustumCulled = false;
      g.add(deco);
      const halo = this._glowSprite(glowCol, Math.max(w, d) * 1.7, 0.2);
      halo.position.y = 0.1;
      g.add(halo);
      rim = makeRim(w * 0.5, d * 0.5, 0.04);
      r.halo = halo;
      r.rim = rim;
      r.look = (ad, time, rr) => {
        const act = rr.active;
        halo.material.opacity = damp(halo.material.opacity, act ? 0.5 + 0.12 * Math.sin(time * 4) : 0.18, 6, ad);
        halo.scale.setScalar(Math.max(w, d) * (act ? 2.1 : 1.7));
        rr.rimMat.opacity = act ? 0.85 : 0.35 + 0.2 * Math.sin(time * 3 + rr.pulse);
        rr.icon.material.opacity = act ? 0 : 0.9;
        rr.icon.position.y = h / 2 + 1.3 + Math.sin(time * 1.9 + rr.pulse) * 0.07;
      };
      this.receivers.set(def.id, r);
      return;
    }

    if (vis.includes('cloud') || accepts === 'float' || kind === 'rise') {
      // 云桥 / 浮空台
      const slabH = Math.max(0.2, h * 0.62);
      const topSlab = new THREE.Mesh(scaledBoxUV(w, slabH, d, 2.4), M.cloud);
      topSlab.position.y = h / 2 - slabH / 2;
      topSlab.castShadow = true;
      topSlab.receiveShadow = true;
      g.add(topSlab);
      const b = new GeoBatch();
      const cols = [0xf3efff, 0xe4dcff, 0xd4c8ff, 0xf8f5ff];
      const sb = seeded(91 + (def.id ? def.id.length * 13 : 0));
      const n = Math.max(5, Math.round((w * d) / 4.5));
      for (let i = 0; i < n; i++) {
        const px = (sb() - 0.5) * w * 0.9;
        const pz = (sb() - 0.5) * d * 0.86;
        const rr = 0.42 + sb() * 0.5;
        b.add(GEO.ico1, cols[Math.floor(sb() * cols.length)], px, h / 2 - slabH - rr * 0.3, pz, rr, rr * 0.8, rr, 0, sb() * TAU, 0);
      }
      for (const s of [-1, 1]) {
        b.add(GEO.ico1, cols[iOdd(sb)], 0, h / 2 - slabH * 0.8, s * (d / 2 - 0.04), w * 0.2, 0.3, 0.32, 0, 0, 0);
        b.add(GEO.ico1, cols[iOdd(sb)], s * (w / 2 - 0.04), h / 2 - slabH * 0.8, 0, 0.32, 0.3, d * 0.2, 0, 0, 0);
      }
      // 物性标记星星
      b.add(GEO.star5, color, 0, h / 2 + 0.06, 0, 0.22, 0.22, 0.08, -Math.PI / 2, 0, 0);
      const deco = b.build(M.matte, { castShadow: false });
      deco.frustumCulled = false;
      g.add(deco);
      const halo = this._glowSprite(glowCol, Math.max(w, d) * 1.7, 0.2);
      halo.position.y = 0.1;
      g.add(halo);
      rim = makeRim(w * 0.5, d * 0.5, 0.04);
      r.halo = halo;
      r.rim = rim;
      r.look = (ad, time, rr) => {
        const act = rr.active;
        halo.material.opacity = damp(halo.material.opacity, act ? 0.5 + 0.12 * Math.sin(time * 4) : 0.2, 6, ad);
        halo.scale.setScalar(Math.max(w, d) * (act ? 2.1 : 1.7));
        rr.rimMat.opacity = act ? 0.85 : 0.4 + 0.2 * Math.sin(time * 3 + rr.pulse);
        rr.icon.material.opacity = act ? 0 : 0.9;
        rr.icon.position.y = h / 2 + 1.3 + Math.sin(time * 1.9 + rr.pulse) * 0.07;
      };
      this.receivers.set(def.id, r);
      return;
    }
    this.receivers.set(def.id, r);
  }

  _buildDoor(def) {
    const r = clamp(isNum(def.r) ? def.r : 2.8, 1.2, 8);
    const floorY = topAt(this.platforms, def.x, def.z) ?? def.y;
    const g = new THREE.Group();
    g.position.set(def.x, floorY, def.z);
    this.scene.add(g);
    const b = new GeoBatch();
    const postCol = this.theme === 'market' ? 0xfff0d6 : 0xd9b77a;
    const gold = 0xffcf6e;
    const pillarZ = r * 0.62;
    const H = r * 1.35;
    for (const s of [-1, 1]) {
      b.add(GEO.box, 0x6a4a8e, s * pillarZ, 0.18, 0, 0.62, 0.36, 0.62);
      b.add(GEO.cyl, postCol, s * pillarZ, H / 2 + 0.3, 0, 0.24, H, 0.24);
      b.add(GEO.torus, gold, s * pillarZ, H * 0.45, 0, 0.28, 0.28, 0.16, Math.PI / 2, 0, 0);
      b.add(GEO.torus, gold, s * pillarZ, H * 0.82, 0, 0.28, 0.28, 0.16, Math.PI / 2, 0, 0);
      b.add(GEO.sphere, gold, s * pillarZ, H + 0.42, 0, 0.24, 0.24, 0.24);
      b.add(GEO.sphere, 0xfff3d0, s * pillarZ, H + 0.72, 0, 0.14, 0.14, 0.14);
    }
    // 顶拱
    b.add(GEO.halfTorus, gold, 0, H * 0.72 + 0.2, 0, pillarZ, H * 0.4, 0.42, 0, Math.PI / 2, 0);
    b.add(GEO.star5, 0xffe08a, 0, H * 0.72 + 0.2 + pillarZ * 0.0 + H * 0.4 * 0 + 0.95, 0, 0.32, 0.32, 0.2);
    const staticMesh = b.build(this.mats.matte, { castShadow: this.quality !== 'low' });
    staticMesh.frustumCulled = false;
    g.add(staticMesh);

    // 传送门漩涡
    const portalMat = new THREE.MeshBasicMaterial({
      map: this._swirlTex, color: 0xfff2e0, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false,
    });
    const portal = new THREE.Mesh(new THREE.CircleGeometry(1, 44), portalMat);
    portal.scale.setScalar(r * 0.5);
    portal.position.set(0, 1.15 + r * 0.42, 0);
    portal.rotation.y = Math.PI / 2;
    g.add(portal);
    const halo = this._glowSprite(0xffd9a0, r * 2.2, 0.35);
    halo.position.set(0, 1.15 + r * 0.42, 0);
    g.add(halo);

    // 两位玩家的小灯（左 P1 珊瑚 / 右 P2 电青）
    const lampCols = [0xff8fa3, 0x6fe3f5];
    const lamps = [];
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      const sp = this._glowSprite(lampCols[i], 1.5, 0.45);
      sp.position.set(0.32, 2.15, side * pillarZ);
      g.add(sp);
      const orbMat = new THREE.MeshBasicMaterial({ color: lampCols[i], fog: false });
      const orb = new THREE.Mesh(GEO.sphere, orbMat);
      orb.scale.setScalar(0.16);
      orb.position.set(0.3, 2.15, side * pillarZ);
      g.add(orb);
      lamps.push({ sp, orb, orbMat });
    }
    // 地面光环
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffcf6e, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 0.82, 0.05, 6, 48), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.08;
    g.add(ring);

    const ctrl = { def, group: g, portal, portalMat, lamps, halo, ring, ringMat, press: 0, state: { inside: [false, false], pressed: [false, false] }, spin: 0.7 };
    this.doors.push(ctrl);
    this.animated.push({
      update: (ad, time) => {
        const st = ctrl.state;
        const pressedCount = (st.pressed[0] ? 1 : 0) + (st.pressed[1] ? 1 : 0);
        const insideCount = (st.inside[0] ? 1 : 0) + (st.inside[1] ? 1 : 0);
        ctrl.spin = damp(ctrl.spin, 0.7 + pressedCount * 1.6 + insideCount * 0.6 + (pressedCount === 2 ? 2.5 : 0), 4, ad);
        portal.rotation.z -= ctrl.spin * ad;
        portalMat.opacity = 0.72 + 0.12 * Math.sin(time * 2.4) + pressedCount * 0.08;
        portal.scale.setScalar(r * (0.5 + 0.015 * Math.sin(time * 3)) * (1 + pressedCount * 0.03));
        halo.material.opacity = 0.3 + 0.08 * Math.sin(time * 2) + pressedCount * 0.14;
        halo.scale.setScalar(r * (2.2 + pressedCount * 0.25));
        ring.rotation.z = time * 0.3;
        ringMat.opacity = 0.3 + 0.1 * Math.sin(time * 2.6) + pressedCount * 0.25;
        for (let i = 0; i < 2; i++) {
          const L = lamps[i];
          const pressed = st.pressed[i];
          const inside = st.inside[i];
          const target = pressed ? 1.0 : inside ? 0.7 : 0.4;
          L.sp.material.opacity = damp(L.sp.material.opacity, target + 0.08 * Math.sin(time * (pressed ? 9 : 3) + i), 8, ad);
          L.sp.scale.setScalar((pressed ? 2.2 : inside ? 1.8 : 1.45) * (1 + 0.06 * Math.sin(time * 5 + i)));
          L.orbMat.color.set(pressed ? 0xffffff : lampCols[i]);
        }
      },
    });
  }

  _buildCollectible(def) {
    const g = new THREE.Group();
    g.position.set(def.x, def.y, def.z);
    const starMat = new THREE.MeshStandardMaterial({
      color: 0xffd76a, emissive: 0xb8781e, emissiveIntensity: 0.85, roughness: 0.35, metalness: 0.25, flatShading: true,
    });
    const star = new THREE.Mesh(GEO.star5, starMat);
    star.scale.setScalar(0.32);
    star.castShadow = false;
    g.add(star);
    const halo = this._glowSprite(0xffd98a, 1.7, 0.55);
    g.add(halo);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffe08a, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.025, 6, 30), ringMat);
    ring.rotation.x = Math.PI / 2;
    g.add(ring);
    this.scene.add(g);
    this.collectibles.set(def.id, { def, group: g, star, halo, ring, ringMat, phase: (def.x * 0.6 + def.z) % TAU });
    this.animated.push({
      update: (ad, time) => {
        if (!g.visible) return;
        const t = time + def.x * 0.6;
        g.position.y = def.y + Math.sin(t * 1.9) * 0.16;
        star.rotation.y = t * 2.2;
        star.rotation.z = Math.sin(t * 1.2) * 0.15;
        ring.rotation.z = t * 0.9;
        ring.scale.setScalar(1 + 0.08 * Math.sin(t * 2.6));
        halo.scale.setScalar(1.7 + 0.2 * Math.sin(t * 2.2));
      },
    });
  }

  _buildAnchor(def) {
    const g = new THREE.Group();
    g.position.set(def.x, def.y, def.z);
    const b = new GeoBatch();
    b.add(GEO.torus, 0xffcf6e, 0, 0, 0, 0.62, 0.62, 0.5, 0, 0, 0);
    b.add(GEO.torus, 0xc9a2ff, 0, 0, 0, 0.44, 0.44, 0.4, Math.PI / 2, 0, 0);
    b.add(GEO.halfTorus, 0xe8546a, 0, 0.06, 0, 0.26, 0.26, 0.42, 0, 0, 0);
    b.add(GEO.box, 0xe8546a, -0.22, -0.08, 0, 0.16, 0.28, 0.22);
    b.add(GEO.box, 0xe8546a, 0.22, -0.08, 0, 0.16, 0.28, 0.22);
    b.add(GEO.box, 0xdfe8ff, -0.22, -0.24, 0, 0.18, 0.1, 0.24);
    b.add(GEO.box, 0xdfe8ff, 0.22, -0.24, 0, 0.18, 0.1, 0.24);
    b.add(GEO.star4, 0xe6d4ff, 0, 0, 0.32, 0.16, 0.16, 0.08);
    const mesh = b.build(this.mats.matte, { castShadow: false });
    mesh.frustumCulled = false;
    g.add(mesh);
    const halo = this._glowSprite(0xd9b8ff, 2.6, 0.45);
    g.add(halo);
    this.scene.add(g);
    const ctrl = { def, group: g, halo, mesh };
    this.anchors.push(ctrl);
    this.animated.push({
      update: (ad, time) => {
        const t = time + def.x * 0.4;
        g.position.y = def.y + Math.sin(t * 1.4) * 0.14;
        mesh.rotation.y = t * 0.8;
        mesh.rotation.x = Math.sin(t * 0.7) * 0.15;
        halo.material.opacity = 0.38 + 0.12 * Math.sin(t * 2.2);
        halo.scale.setScalar(2.6 + 0.25 * Math.sin(t * 1.8));
      },
    });
  }

  /* ------------------------------ 小游戏场地 ------------------------------ */
  _buildMinigame() {
    const mg = this.mg;
    if (!mg) return;
    const a = mg.arena;
    const cx = (a.xMin + a.xMax) / 2;
    const cz = (a.zMin + a.zMax) / 2;
    const aw = a.xMax - a.xMin;
    const ad = a.zMax - a.zMin;
    const top = Math.max(topAt(this.platforms, cx, cz) ?? -Infinity, topAt(this.platforms, mg.trigger.x, mg.trigger.z) ?? -Infinity);
    const arenaY = Number.isFinite(top) ? top : mg.trigger.y;

    const mgi = {
      mg, arenaY, cx, cz, aw, ad,
      rimMats: [], goalRings: {}, ball: null, active: false, done: false,
      phase: 'idle', ballVisible: false, trailT: 0, scorePulse: [0, 0],
    };

    // 若关卡未提供场地平台，则视觉上补一块（不参与碰撞）
    if (!Number.isFinite(top)) {
      const floor = new THREE.Mesh(scaledBoxUV(aw, 0.5, ad, 2.4), this.theme === 'market' ? this.mats.cloud : this.mats.plank);
      floor.position.set(cx, arenaY - 0.27, cz);
      floor.receiveShadow = true;
      this.scene.add(floor);
      this.colliders.push({ minX: a.xMin, maxX: a.xMax, minY: arenaY - 0.52, maxY: arenaY, minZ: a.zMin, maxZ: a.zMax, id: 'arena-floor' });
    }

    // 场地边线
    const lineMat = (color) => new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide,
    });
    const mkLine = (color, w, d, x, z) => {
      const mat = lineMat(color);
      const m = new THREE.Mesh(GEO.plane, mat);
      m.rotation.x = -Math.PI / 2;
      m.scale.set(w, d, 1);
      m.position.set(x, arenaY + 0.045, z);
      m.renderOrder = 3;
      this.scene.add(m);
      mgi.rimMats.push(mat);
      return m;
    };
    const T = 0.16;
    mkLine(0x9fe3ff, aw, T, cx, a.zMin + T / 2);
    mkLine(0x9fe3ff, aw, T, cx, a.zMax - T / 2);
    mkLine(0x9fe3ff, T, ad, a.xMin + T / 2, cz);
    mkLine(0x9fe3ff, T, ad, a.xMax - T / 2, cz);
    // 中线 + 中圈
    mkLine(0xffe2a0, 0.1, ad, cx, cz);
    {
      const mat = lineMat(0xffe2a0);
      const ring = new THREE.Mesh(new THREE.RingGeometry(38, 41, 64), mat);
      ring.rotation.x = -Math.PI / 2;
      ring.scale.set(0.06, 0.06, 1);
      ring.position.set(cx, arenaY + 0.05, cz);
      ring.renderOrder = 3;
      this.scene.add(ring);
      mgi.rimMats.push(mat);
    }
    // 中央星徽
    {
      const mat = lineMat(0xffd166);
      mat.opacity = 0.5;
      const m = new THREE.Mesh(GEO.star5, mat);
      m.rotation.x = -Math.PI / 2;
      m.scale.set(1.5, 1.5, 0.03);
      m.position.set(cx, arenaY + 0.06, cz);
      m.renderOrder = 3;
      this.scene.add(m);
      mgi.centerStar = m;
    }

    // 球门
    const goalColors = { left: 0xff7f96, right: 0x5fe3f5 };
    for (const side of ['left', 'right']) {
      const gd = mg.goals[side];
      const gr = clamp(gd.r, 0.7, 4) * 1.08;
      const gmat = new THREE.MeshBasicMaterial({
        color: goalColors[side], transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(gr, 0.16, 8, 44), gmat);
      ring.rotation.y = Math.PI / 2;
      ring.position.set(gd.x, arenaY + gr + 0.05, gd.z);
      this.scene.add(ring);
      const halo = this._glowSprite(goalColors[side], gr * 4.2, 0.3);
      halo.position.set(gd.x, arenaY + gr + 0.05, gd.z);
      this.scene.add(halo);
      // 球门柱 + 小旗
      const b = new GeoBatch();
      for (const s of [-1, 1]) {
        b.add(GEO.cyl, 0xfff0d6, 0, (arenaY + gr + 0.05 + arenaY) / 2, gd.z + s * (gr + 0.28), 0.12, gr * 0.95, 0.12);
        b.add(GEO.sphere, 0xffcf6e, 0, arenaY + gr * 0.95 + 0.25, gd.z + s * (gr + 0.28), 0.2, 0.2, 0.2);
        b.add(GEO.box, goalColors[side], gd.x, arenaY + gr * 0.78, gd.z + s * (gr + 0.28) + 0.2, 0.06, 0.36, 0.42);
      }
      b.add(GEO.box, 0xfff0d6, 0, arenaY + gr * 0.95 + 0.1, gd.z, 0.16, 0.16, gr * 2 + 0.9);
      const mesh = b.build(this.mats.matte, { castShadow: this.quality !== 'low' });
      mesh.frustumCulled = false;
      mesh.position.x = gd.x;
      this.scene.add(mesh);
      // 球门地面区
      const zoneMat = new THREE.MeshBasicMaterial({
        color: goalColors[side], transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide,
      });
      const zone = new THREE.Mesh(new THREE.RingGeometry(0.82, 1, 40), zoneMat);
      zone.rotation.x = -Math.PI / 2;
      zone.scale.setScalar(clamp(gd.r, 0.7, 4) * 1.05);
      zone.position.set(gd.x, arenaY + 0.055, gd.z);
      zone.renderOrder = 3;
      this.scene.add(zone);
      mgi.goalRings[side] = { ring, mat: gmat, halo, zoneMat, pulse: 0, def: gd };
      // 球门处暖光
      this.glow.add(gd.x, arenaY + gr + 0.1, gd.z, goalColors[side], gr * 5, 0.25, 0.6);
    }

    // 四角灯柱
    for (const [sx, sz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
      const px = cx + sx * (aw / 2 - 0.4);
      const pz = cz + sz * (ad / 2 - 0.4);
      const b = new GeoBatch();
      b.add(GEO.cyl, 0xfff0d6, px, arenaY + 1.15, pz, 0.11, 2.3, 0.11);
      b.add(GEO.sphere, 0xffcf6e, px, arenaY + 2.42, pz, 0.22, 0.26, 0.22);
      b.add(GEO.torus, 0xffcf6e, px, arenaY + 2.15, pz, 0.2, 0.2, 0.2, Math.PI / 2, 0, 0);
      const m = b.build(this.mats.matte, { castShadow: false });
      m.frustumCulled = false;
      this.scene.add(m);
      this.glow.add(px, arenaY + 2.42, pz, 0xffd98a, 2.6, 0.55, 0.5);
    }

    // 触发区标记（进入即开赛）：漂浮大星星
    {
      const ty = topAt(this.platforms, mg.trigger.x, mg.trigger.z) ?? mg.trigger.y;
      const smat = new THREE.MeshBasicMaterial({ color: 0xffd76a, fog: false });
      const star = new THREE.Mesh(GEO.star5, smat);
      star.scale.setScalar(0.7);
      star.position.set(mg.trigger.x, ty + 2.7, mg.trigger.z);
      this.scene.add(star);
      const halo = this._glowSprite(0xffd98a, 4.2, 0.5);
      halo.position.copy(star.position);
      this.scene.add(halo);
      mgi.triggerStar = { star, halo, y: ty + 2.7 };
      this.animated.push({
        update: (ad, time) => {
          if (!star.visible) return;
          star.rotation.y = time * 1.3;
          star.position.y = mgi.triggerStar.y + Math.sin(time * 1.8) * 0.18;
          halo.position.y = star.position.y;
          halo.scale.setScalar(4.2 + 0.3 * Math.sin(time * 2.1));
        },
      });
    }

    // 大星星球
    {
      const br = mg.ballRadius;
      const ballGroup = new THREE.Group();
      const ballMat = new THREE.MeshStandardMaterial({
        map: this._ballTex, emissive: 0x8a4a12, emissiveIntensity: 0.45, roughness: 0.38, metalness: 0.2, flatShading: false,
      });
      const ball = new THREE.Mesh(new THREE.SphereGeometry(br, 22, 16), ballMat);
      ball.castShadow = this.quality !== 'low';
      ballGroup.add(ball);
      const halo = this._glowSprite(0xffd98a, br * 6.5, 0.5);
      ballGroup.add(halo);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xfff0c0, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(br * 1.35, br * 0.07, 6, 36), ringMat);
      ring.rotation.x = Math.PI / 2.4;
      ballGroup.add(ring);
      ballGroup.position.set(mg.ballStart.x, arenaY + br + 0.06, mg.ballStart.z);
      ballGroup.visible = false;
      this.scene.add(ballGroup);
      mgi.ball = { group: ballGroup, mesh: ball, mat: ballMat, halo, ring, ringMat, radius: br, lastX: mg.ballStart.x, lastZ: mg.ballStart.z, angle: 0 };
    }

    // 场边氛围光
    this._addLamp(cx, arenaY + 6, cz + 2, 0xffc66e, 34, 34, 1.6);
    this.minigame = mgi;
  }

  _updateMinigame(dt, time, snapshot, ad) {
    const mgi = this.minigame;
    if (!mgi) return;
    const mini = snapshot && snapshot.mini && snapshot.mini.active ? snapshot.mini : null;
    const phase = snapshot ? snapshot.phase : 'playing';
    const playing = Boolean(mini) && (phase === 'minigame');
    mgi.active = playing;
    mgi.phase = mini ? mini.phase : 'idle';
    mgi.done = Boolean(snapshot && snapshot.miniDone);
    const winter = this.winterLevel || 0;

    // 边线明暗
    const rimTarget = playing ? 0.62 + 0.1 * Math.sin(time * 3.4) : 0.24 + 0.06 * Math.sin(time * 1.6);
    for (const m of mgi.rimMats) m.opacity = damp(m.opacity, rimTarget, 4, ad);
    if (mgi.centerStar) {
      mgi.centerStar.rotation.z = time * 0.25;
      mgi.centerStar.material.opacity = damp(mgi.centerStar.material.opacity, playing ? 0.62 : 0.26, 4, ad);
    }
    if (mgi.triggerStar) {
      const show = !mini && !mgi.done;
      mgi.triggerStar.star.visible = show;
      mgi.triggerStar.halo.visible = show;
    }
    // 球门
    for (const side of ['left', 'right']) {
      const G = mgi.goalRings[side];
      G.pulse = Math.max(0, G.pulse - dt * 1.4);
      const base = playing ? 0.85 + 0.12 * Math.sin(time * 4 + (side === 'left' ? 0 : 1.5)) : 0.32 + 0.08 * Math.sin(time * 1.7);
      G.mat.opacity = clamp(base + G.pulse * 0.6, 0, 1);
      const s = 1 + 0.04 * Math.sin(time * 3.2 + (side === 'left' ? 0 : 1.2)) + G.pulse * 0.2;
      G.ring.scale.setScalar(s);
      G.halo.material.opacity = (playing ? 0.3 : 0.12) + 0.1 * Math.sin(time * 2.6) + G.pulse * 0.3;
      G.halo.scale.setScalar(G.def.r * 4.2 * s);
      G.zoneMat.opacity = (playing ? 0.3 : 0.1) + G.pulse * 0.3;
    }
    // 球
    const B = mgi.ball;
    if (mini) {
      B.group.visible = true;
      const br = B.radius;
      const bx = mini.ball.x;
      const bz = mini.ball.z;
      const dx = bx - B.lastX;
      const dz = bz - B.lastZ;
      const moved = Math.hypot(dx, dz);
      B.lastX = bx;
      B.lastZ = bz;
      const bob = mini.phase === 'play' ? Math.abs(Math.sin(time * 5.2)) * 0.07 : 0.05;
      B.group.position.set(bx, mgi.arenaY + br + 0.06 + bob, bz);
      if (moved > 0.002) {
        B.angle += moved / br;
        // 沿移动方向滚动的近似
        const axisX = -dz / (moved || 1);
        const axisZ = dx / (moved || 1);
        B.mesh.rotation.x += (dx / br) * 0.9;
        B.mesh.rotation.z -= (dz / br) * 0.9;
        B.mesh.rotation.y += moved * 0.3;
      }
      const sp = Math.hypot(mini.ball.vx || 0, mini.ball.vz || 0);
      B.ring.rotation.z = time * (1.5 + sp * 0.6);
      B.ring.scale.setScalar(1 + 0.06 * Math.sin(time * 6) + Math.min(0.2, sp * 0.02));
      B.halo.material.opacity = 0.42 + 0.12 * Math.sin(time * 5) + Math.min(0.2, sp * 0.03);
      B.mat.emissiveIntensity = 0.4 + Math.min(0.6, sp * 0.05) + (mini.phase === 'goal' ? 0.5 : 0);
      // 拖尾
      mgi.trailT += dt;
      if (mgi.trailT > 0.028) {
        mgi.trailT = 0;
        if (sp > 1.2 || mini.phase === 'goal') {
          const cols = [0xffe08a, 0xff9fb5, 0x8fe9ff, 0xffffff];
          this.vfx.mote({ x: bx, y: mgi.arenaY + br + 0.1 + Math.random() * 0.4, z: bz }, cols[Math.floor(Math.random() * cols.length)], br * 0.55, 0.5, 0.65);
        }
      }
    } else {
      B.group.visible = false;
    }
    // 节日飘带（终场）
    if (playing && Math.random() < dt * 1.5) {
      const px = mgi.cx + (Math.random() - 0.5) * mgi.aw * 0.9;
      const pz = mgi.cz + (Math.random() - 0.5) * mgi.ad * 0.9;
      this.vfx.mote({ x: px, y: mgi.arenaY + 3 + Math.random() * 2, z: pz }, [0xffe08a, 0xff9fb5, 0x8fe9ff][Math.floor(Math.random() * 3)], 0.3, 1.2, 0.6);
    }
  }

  /* ------------------------------ 星光风车 ------------------------------ */
  _buildWindmill() {
    const th = this.theme;
    const fw = this.act && this.act.finale && this.act.finale.windmill;
    const hasFW = fw && isNum(fw.x) && isNum(fw.y) && isNum(fw.z);
    let hx, hy, hz, orientY = 0, baseBottom;
    if (hasFW) {
      hx = fw.x; hy = fw.y + 3.3; hz = fw.z;
      orientY = th === 'tower' ? -Math.PI / 2 : 0;
      baseBottom = topAt(this.platforms, hx, hz) ?? (fw.y - 3.2);
    } else if (this.finaleCenter) {
      const f = this.finaleCenter;
      if (th === 'tower') {
        hx = f.x + 3.4; hz = f.z - 0.6; hy = f.topY + 5.4; orientY = -Math.PI / 2;
        baseBottom = topAt(this.platforms, hx, hz) ?? (f.topY - 1.6);
      } else {
        hx = f.x; hz = f.z - 3.6; hy = f.topY + 5.0; orientY = 0;
        baseBottom = topAt(this.platforms, hx, hz) ?? (f.topY - 5.0);
      }
    } else {
      hx = this.xMid; hy = this.baseY + 9.6; hz = this.bounds.zMin - 1.5; orientY = 0;
      baseBottom = topAt(this.platforms, hx, hz) ?? this.baseY;
    }
    if (baseBottom > hy - 1.4) baseBottom = hy - 5.6;
    const H = hy - baseBottom;
    const fwdX = Math.sin(orientY);
    const fwdZ = Math.cos(orientY);
    const latX = Math.cos(orientY);
    const latZ = -Math.sin(orientY);

    // 朝向组：局部 +Z 为风车正面（面向玩家），局部 XY 平面为叶片旋转面
    const orient = new THREE.Group();
    orient.position.set(hx, hy, hz);
    orient.rotation.y = orientY;
    this.scene.add(orient);

    // 支架塔（局部坐标：轮毂在原点，塔身在 -Z 后方）
    const yb = baseBottom - hy;
    const b = new GeoBatch();
    const bodyCol = th === 'tower' ? 0x6b4a8e : 0x8a4f9a;
    const bodyCol2 = th === 'tower' ? 0x8a64b0 : 0xb06ab0;
    if (H > 0.5) {
      b.add(GEO.box, 0x5a3a6e, 0, yb + 0.3, -1.5, 3.4, 0.6, 2.8);
      b.add(GEO.box, 0x7a5298, 0, yb + 1.05, -1.5, 2.7, 0.9, 2.3);
      b.add(GEO.cyl, bodyCol, 0, yb + H * 0.52, -1.5, 1.2, H * 0.9, 1.2);
      b.add(GEO.cyl, bodyCol2, 0, yb + 1.85, -1.5, 1.5, 0.32, 1.5);
      for (let i = 0; i < 3; i++) {
        const yy = yb + 2.5 + i * Math.max(1.2, (H - 3.2) / 3);
        if (yy < -1.3) b.add(GEO.torus, 0xffcf6e, 0, yy, -1.5, 1.28, 1.28, 0.22, Math.PI / 2, 0, 0);
      }
      b.add(GEO.box, 0x5a3a6e, 0, -0.95, -1.5, 2.8, 1.4, 2.6);
      b.add(GEO.halfTorus, 0xffcf6e, 0, -0.32, -1.5, 1.45, 0.95, 0.5, 0, 0, 0);
      for (const sx of [-1, 1]) b.add(GEO.box, 0xffe6a8, sx * 0.66, -0.9, -0.18, 0.48, 0.6, 0.08);
      b.add(GEO.star5, 0xffd76a, 0, -0.95, -0.12, 0.34, 0.34, 0.12);
    }
    const towerMesh = b.build(this.mats.matte, { castShadow: this.quality !== 'low' });
    towerMesh.frustumCulled = false;
    orient.add(towerMesh);

    // 叶片组
    const R = hasFW ? 4.4 : 5.2;
    const blades = new THREE.Group();
    blades.position.set(0, 0, 0.62);
    orient.add(blades);
    const N = 6;
    const bb = new GeoBatch();
    bb.add(GEO.cyl, 0xffcf6e, 0, 0, 0.1, 0.72, 0.42, 0.72, Math.PI / 2, 0, 0);
    bb.add(GEO.torus, 0xffe08a, 0, 0, 0.34, 0.7, 0.7, 0.35, 0, 0, 0);
    const sailCols = [0x7fe3ff, 0xffb84d, 0x9fe8c8, 0xc9a2ff, 0xff8fa3, 0xffe08a];
    const tipColsHex = [0x7fe3ff, 0xffb84d, 0x9fe8c8, 0xc9a2ff, 0xff8fa3, 0xffe08a];
    const tipMats = [];
    const eb = new GeoBatch();
    for (let i = 0; i < N; i++) {
      const a = (i / N) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      bb.add(GEO.box, 0x8a5a3a, ca * R * 0.5, sa * R * 0.5, 0.28, R * 0.98, 0.2, 0.14, 0, 0, a);
      const ox = -sa * R * 0.2;
      const oy = ca * R * 0.2;
      bb.add(GEO.box, sailCols[i], ca * R * 0.6 + ox, sa * R * 0.6 + oy, 0.26, R * 0.56, R * 0.34, 0.07, 0, 0, a);
      bb.add(GEO.box, 0xfff6e4, ca * R * 0.6 + ox, sa * R * 0.6 + oy, 0.3, R * 0.56, 0.08, 0.06, 0, 0, a);
      eb.add(GEO.star4, 0xfff6dc, ca * R * 0.99, sa * R * 0.99, 0.35, 0.34, 0.34, 0.22, 0, 0, a);
      const sm = new THREE.SpriteMaterial({
        map: this.textures.glow, color: tipColsHex[i], transparent: true, opacity: 0.55,
        blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
      });
      const sp = new THREE.Sprite(sm);
      sp.position.set(ca * R * 1.0, sa * R * 1.0, 0.55);
      sp.scale.setScalar(1.8);
      blades.add(sp);
      tipMats.push(sm);
    }
    const bladeMesh = bb.build(this.mats.matte, { castShadow: false });
    bladeMesh.frustumCulled = false;
    blades.add(bladeMesh);
    const tipMesh = eb.build(this.mats.emissive, { castShadow: false });
    tipMesh.frustumCulled = false;
    blades.add(tipMesh);

    // 轮毂大星（不随叶片转，只自转）+ 光晕
    const hubMat = new THREE.MeshBasicMaterial({ color: 0xffd76a, fog: false });
    const hubStar = new THREE.Mesh(GEO.star5, hubMat);
    hubStar.position.set(0, 0, 1.12);
    hubStar.scale.setScalar(0.95);
    hubStar.name = 'windmill-hub';
    orient.add(hubStar);
    const hubHalo = this._glowSprite(0xffd98a, 8, 0.45);
    hubHalo.position.set(0, 0, 1.3);
    orient.add(hubHalo);

    // 终章点光（世界坐标：轮毂前下方）
    const light = new THREE.PointLight(0xffcf7a, 12, 48, 1.5);
    light.position.set(hx + fwdX * 3.0, hy - 0.8, hz + fwdZ * 3.0);
    this.scene.add(light);

    this.windmill = {
      orient, blades, hubStar, hubMat, hubHalo, light, tipMats,
      speed: 0.42, targetSpeed: 0.42, glow: 0.5, active: false,
      hx, hy, hz, R, fx: fwdX, fz: fwdZ, lx: latX, lz: latZ,
    };
  }

  _updateWindmill(dt, time, snapshot, ad) {
    const W = this.windmill;
    if (!W) return;
    let active = false;
    if (snapshot) {
      if (snapshot.phase === 'ending' || snapshot.phase === 'complete') active = true;
      else if (snapshot.ending) active = true;
      else if (Array.isArray(snapshot.receivers)) {
        const stars = snapshot.receivers.filter((r) => r.kind === 'star');
        if (stars.length >= 4 && stars.every((r) => r.active)) active = true;
      }
    }
    W.active = active;
    W.targetSpeed = active ? 2.6 : 0.42;
    W.speed = damp(W.speed, W.targetSpeed, active ? 1.4 : 0.8, ad);
    W.blades.rotation.z += W.speed * ad;
    W.hubStar.rotation.z = -time * 0.35;
    W.hubStar.scale.setScalar((active ? 1.18 : 0.95) * (1 + 0.05 * Math.sin(time * (active ? 6 : 2.4))));
    W.hubMat.color.set(active ? 0xffe9a8 : 0xffd76a);
    W.glow = damp(W.glow, active ? 1 : 0.45, 2.5, ad);
    W.hubHalo.material.opacity = 0.3 + 0.35 * W.glow + 0.08 * Math.sin(time * 3.2);
    W.hubHalo.scale.setScalar(7 + 4.5 * W.glow + 0.5 * Math.sin(time * 2.6));
    W.light.intensity = 10 + 70 * W.glow;
    for (const m of W.tipMats) m.opacity = 0.42 + 0.4 * W.glow + 0.1 * Math.sin(time * 5 + m.color.r * 10);
    // 终章星光从叶片间飘出
    if (active && snapshot.phase !== 'paused') {
      this.ambTimer += dt * 14;
      let guard = 0;
      while (this.ambTimer >= 1 && guard++ < 10) {
        this.ambTimer -= 1;
        const a = Math.random() * TAU;
        const rr = Math.random() * W.R * 1.2;
        const cols = [0xffe08a, 0x7fe3ff, 0xffb84d, 0x9fe8c8, 0xc9a2ff, 0xff8fa3];
        this.vfx.spawn({
          x: W.hx + W.lx * Math.cos(a) * rr + W.fx * (1.4 + Math.random() * 1.8),
          y: W.hy + Math.sin(a) * rr,
          z: W.hz + W.lz * Math.cos(a) * rr + W.fz * (1.4 + Math.random() * 1.8),
          vx: W.fx * (0.5 + Math.random() * 1.2) + (Math.random() - 0.5) * 0.8,
          vy: -0.3 - Math.random() * 0.8,
          vz: W.fz * (0.5 + Math.random() * 1.2) + (Math.random() - 0.5) * 0.8,
          life: 1.6 + Math.random() * 1.2, size: 0.34 + Math.random() * 0.36, sizeEnd: 0.08, alpha: 0.9,
          color: cols[Math.floor(Math.random() * cols.length)], grav: 0.15, drag: 0.4, twinkle: true,
        });
      }
    }
  }

  /* ------------------------------ 收尾静态合批 ------------------------------ */
  _finalizeStatics() {
    const cast = this.quality !== 'low';
    if (this.decor.verts) {
      const decorMat = this.decor.verts > 0 ? this.mats.matte : null;
      const dm = this.decor.build(decorMat, { castShadow: cast, receiveShadow: true, name: 'decor' });
      dm.frustumCulled = false;
      this.scene.add(dm);
    }
    if (this.shiny.verts) {
      const sm = this.shiny.build(this.mats.shiny, { castShadow: false, receiveShadow: true, name: 'shiny' });
      sm.frustumCulled = false;
      this.scene.add(sm);
    }
    if (this.emissive.verts) {
      const em = this.emissive.build(this.mats.emissive, { castShadow: false, receiveShadow: false, name: 'emissive' });
      em.frustumCulled = false;
      this.scene.add(em);
    }
    const gp = this.glow.build(this.textures.glow);
    this.scene.add(gp);
    this.glowPoints = gp;
  }

  /* ------------------------------ 每帧更新 ------------------------------ */
  update(dt, time, snapshot, focus) {
    if (this.disposed) return;
    const paused = Boolean(snapshot && snapshot.phase === 'paused');
    const ad = paused ? dt * 0.2 : dt;

    for (const a of this.animated) a.update(ad, time);

    // 阴影跟随
    if (this.lights.sun) {
      const fx = focus ? focus.x : this.spawnPoint.x;
      const fy = focus ? focus.y : this.baseY;
      const fz = focus ? focus.z : this.spawnPoint.z;
      const sun = this.lights.sun;
      sun.target.position.set(fx, Math.max(fy, this.baseY - 2), fz);
      sun.position.set(fx + 11, fy + 21, fz + 8);
      sun.target.updateMatrixWorld();
    }

    // 接收器
    let rmap = null;
    if (snapshot && Array.isArray(snapshot.receivers)) {
      rmap = new Map();
      for (const s of snapshot.receivers) rmap.set(s.id, s);
    }
    for (const r of this.receivers.values()) {
      this._updateReceiver(r, rmap ? rmap.get(r.def.id) : null, dt, time, ad);
    }

    // 物性源：提示高亮 + 呼吸
    const prompts = snapshot && snapshot.prompts ? snapshot.prompts : null;
    for (const src of this.sourcesById.values()) {
      let hi = false;
      if (prompts) {
        for (const key of ['0', '1']) {
          const pr = prompts[key];
          if (pr && pr.targetId === src.def.id) hi = true;
        }
      }
      src.hi = damp(src.hi, hi ? 1 : 0, 10, dt);
    }

    // 星门状态
    const doorSnap = snapshot ? snapshot.door : null;
    for (const d of this.doors) {
      if (doorSnap && Array.isArray(doorSnap.inside) && Array.isArray(doorSnap.pressed)) {
        d.state = { inside: [Boolean(doorSnap.inside[0]), Boolean(doorSnap.inside[1])], pressed: [Boolean(doorSnap.pressed[0]), Boolean(doorSnap.pressed[1])] };
      } else if (doorSnap === null) {
        d.state = { inside: [false, false], pressed: [false, false] };
      }
    }

    // 星屑显隐
    const collected = new Set(snapshot && Array.isArray(snapshot.collected) ? snapshot.collected : []);
    for (const [id, c] of this.collectibles) {
      const vis = !collected.has(id);
      if (c.group.visible !== vis) c.group.visible = vis;
      // 提示高亮（不强制）
    }

    // 小游戏 & 风车
    this._updateMinigame(dt, time, snapshot, ad);
    this._updateWindmill(dt, time, snapshot, ad);

    // 环境粒子
    if (!paused) this._ambient(dt, time, focus);

    this.vfx.update(paused ? dt * 0.3 : dt);
    if (this.glowPoints) this.glowPoints.material.uniforms.uTime.value = time;
  }

  _ambient(dt, time, focus) {
    const th = this.theme;
    const rate = this.quality === 'low' ? (th === 'shop' ? 2.5 : 4) : (th === 'shop' ? 8 : 12);
    this.ambTimer += dt * rate;
    const fx = focus ? focus.x : this.spawnPoint.x;
    const fy = focus ? focus.y : this.baseY;
    const fz = focus ? focus.z : this.spawnPoint.z;
    const palettes = th === 'shop'
      ? [0xffd98a, 0xffb46a, 0xfff0c8, 0xffc9a0]
      : th === 'market'
        ? [0xffe08a, 0x8fe9ff, 0xff9fb5, 0x9fe8c8, 0xffc46a]
        : [0xffe08a, 0xc9a2ff, 0x8fe9ff, 0xfff0c8];
    let guard = 0;
    while (this.ambTimer >= 1 && guard++ < 8) {
      this.ambTimer -= 1;
      const col = palettes[Math.floor(Math.random() * palettes.length)];
      const size = 0.14 + Math.random() * 0.22;
      this.vfx.spawn({
        x: fx + (Math.random() - 0.5) * 22, y: fy + 0.2 + Math.random() * 4.2, z: fz + (Math.random() - 0.5) * 18,
        vx: (Math.random() - 0.5) * 0.5, vy: 0.15 + Math.random() * 0.45, vz: (Math.random() - 0.5) * 0.5,
        life: 2.6 + Math.random() * 2.2, size, sizeEnd: size * 0.4, alpha: 0.5 + Math.random() * 0.3,
        color: col, grav: th === 'shop' ? -0.02 : 0.02, drag: 0.25, twinkle: true,
      });
    }
    if (this.ambTimer > 8) this.ambTimer = 0;
  }

  /* ------------------------------ 相机碰撞用 AABB ------------------------------ */
  getCameraBoxes() {
    return this.colliders;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const shared = new Set(Object.values(this.textures || {}).filter((v) => v && v.isTexture));
    if (this.textures && this.textures.icon) for (const v of Object.values(this.textures.icon)) shared.add(v);
    const sopts = new Set();
    this.scene.traverse((o) => {
      if (o.geometry) sopts.add(o.geometry);
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m) continue;
          if (m.map && shared.has(m.map)) m.map = null;
          m.dispose();
        }
      }
    });
    const geoset = new Set(Object.values(GEO));
    for (const g of sopts) {
      if (geoset.has(g)) continue;
      g.dispose();
    }
    if (this._swirlTex) this._swirlTex.dispose();
    if (this._ballTex) this._ballTex.dispose();
    if (this.scene.fog) this.scene.fog = null;
    this.scene.clear();
  }
}

function iOdd(sb) {
  return 2 + Math.floor(sb() * 2);
}
// 兼容占位（避免未使用告警）
void PROP_GLOW_HEX;
void PAL;
