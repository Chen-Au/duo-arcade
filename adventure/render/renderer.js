// 《万物皆可借》BORROWED WONDERS — 主渲染视图 createRenderView
// 接口（docs/adventure/RENDER.md 定稿）：
//   createRenderView({ container, mode, mySlot, input, quality, levels? }) → {
//     setSnapshot(snapshot), onEvent(evt), getCameraYaw(slot), setCameraInput(slot, {x,y,reset}),
//     render(dtMs), resize(), destroy(), getDebugState()
//   }
// 只依赖 vendor 的 Three.js 与本地程序化资源；无任何外网请求。
import * as THREE from '../vendor/three/three.module.min.js';
import {
  createTextures, CAMERA_FOV, CAMERA_NEAR, CAMERA_FAR, clamp, damp, dampAngle, lerp,
  PROP_HEX, PROP_GLOW_HEX,
} from './materials.js';
import { World, topAt } from './world.js';
import { Character } from './characters.js';
import { FALLBACK_LEVELS } from './fallback-levels.js';

const TAU = Math.PI * 2;
const ARENA_YAW = -Math.PI / 2;
const DEFAULT_CAM = { yaw: 0, pitch: 0.34, dist: 6.6 };

function normalizeLevels(mod) {
  if (!mod) return null;
  let root = mod;
  if (mod.default && typeof mod.default === 'object') root = { ...mod.default, ...mod };
  const acts = Array.isArray(root.ACTS) ? root.ACTS : Array.isArray(mod) ? mod : null;
  if (!acts || !acts.length) return null;
  return { ACTS: acts, MINIGAME: root.MINIGAME || null };
}

/** 射线 vs 膨胀后的 AABB，返回 [0,1] 内的 t 或 null */
function rayBox(ox, oy, oz, dx, dy, dz, b, m) {
  let tmin = 0;
  let tmax = 1;
  const mins = [b.minX - m, b.minY - m, b.minZ - m];
  const maxs = [b.maxX + m, b.maxY + m, b.maxZ + m];
  const o = [ox, oy, oz];
  const d = [dx, dy, dz];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-8) {
      if (o[i] < mins[i] || o[i] > maxs[i]) return null;
    } else {
      let t1 = (mins[i] - o[i]) / d[i];
      let t2 = (maxs[i] - o[i]) / d[i];
      if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
  }
  return tmin > 1e-4 ? tmin : null; // 起点在盒内时不吸相机
}

function makeEmptySnapshot() {
  return {
    v: 1, phase: 'playing', act: 0, theme: '', players: [], receivers: [], collected: [], prompts: null, door: null, mini: null, ending: null, bag: [], selected: null,
  };
}

/**
 * @param {object} options
 * @param {HTMLElement} options.container 挂载容器（canvas 绝对定位铺满）
 * @param {'lan'|'local'} [options.mode]
 * @param {number} [options.mySlot]
 * @param {object} [options.input] 保留（相机输入通过 setCameraInput 传入）
 * @param {'high'|'low'} [options.quality]
 * @param {object} [options.levels] 可选：{ACTS, MINIGAME}；缺省时动态 import ../shared/levels.js，失败回退内置临时关卡
 */
export function createRenderView(options = {}) {
  const opt = options || {};
  const container = opt.container;
  if (!container || typeof container.appendChild !== 'function') {
    throw new Error('createRenderView: options.container 必须是可挂载的 DOM 元素');
  }
  const mode = opt.mode === 'local' ? 'local' : 'lan';
  const mySlot = opt.mySlot === 1 ? 1 : 0;
  const quality = opt.quality === 'low' ? 'low' : 'high';
  const reduce = quality === 'low';

  let disposed = false;
  let time = 0;
  let frameCount = 0;

  /* ------------------------------ WebGL 基础 ------------------------------ */
  const renderer = new THREE.WebGLRenderer({
    antialias: !reduce, alpha: false, stencil: false, depth: true, powerPreference: 'high-performance',
  });
  renderer.shadowMap.enabled = !reduce;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x0d0a2c, 1);
  renderer.info.autoReset = true;
  const canvas = renderer.domElement;
  canvas.style.cssText = 'display:block;position:absolute;left:0;top:0;width:100%;height:100%;outline:none;';
  canvas.setAttribute('aria-hidden', 'true');
  try {
    if (typeof getComputedStyle === 'function' && getComputedStyle(container).position === 'static') {
      container.style.position = 'relative';
    }
  } catch { /* ignore */ }
  container.appendChild(canvas);

  const textures = createTextures(Math.min(8, renderer.capabilities.getMaxAnisotropy()));

  /* ------------------------------ 关卡数据 ------------------------------ */
  let levels = normalizeLevels(opt.levels) || FALLBACK_LEVELS;
  let levelSource = normalizeLevels(opt.levels) ? 'option' : 'fallback';
  const worlds = new Map();
  let snapshot = makeEmptySnapshot();
  let hasSnapshot = false;
  let currentWorld = null;
  let currentAct = -1;

  if (!opt.levels) {
    // 真实 levels.js 就绪后自动替换临时数据
    import('../shared/levels.js').then((mod) => {
      if (disposed) return;
      const lv = normalizeLevels(mod);
      if (!lv) return;
      levels = lv;
      levelSource = 'levels.js';
      rebuildWorlds();
    }).catch(() => { /* 保留临时数据 */ });
  }

  /* ------------------------------ 角色 ------------------------------ */
  const characters = [new Character(0, textures, quality), new Character(1, textures, quality)];

  /* ------------------------------ 相机状态 ------------------------------ */
  function newCam() {
    return {
      yaw: DEFAULT_CAM.yaw, pitch: DEFAULT_CAM.pitch, dist: DEFAULT_CAM.dist,
      inputX: 0, inputY: 0, resetting: 0,
      focus: new THREE.Vector3(), look: new THREE.Vector3(), pos: new THREE.Vector3(),
      init: false, arenaBlend: 0, finaleBlend: 0, shake: 0,
    };
  }
  const cams = [newCam(), newCam()];
  const cameras = [
    new THREE.PerspectiveCamera(CAMERA_FOV, 16 / 9, CAMERA_NEAR, CAMERA_FAR),
    new THREE.PerspectiveCamera(CAMERA_FOV, 16 / 9, CAMERA_NEAR, CAMERA_FAR),
  ];
  cameras[0].name = 'camera-p1';
  cameras[1].name = 'camera-p2';

  // 复用的临时向量
  const V = {
    v1: new THREE.Vector3(), v2: new THREE.Vector3(), v3: new THREE.Vector3(), v4: new THREE.Vector3(),
    v5: new THREE.Vector3(), v6: new THREE.Vector3(), v7: new THREE.Vector3(), v8: new THREE.Vector3(),
    focus: new THREE.Vector3(), follow: new THREE.Vector3(), arenaP: new THREE.Vector3(), arenaL: new THREE.Vector3(),
  };

  /* ------------------------------ 世界管理 ------------------------------ */
  function detachCharacters(w) {
    for (const c of characters) if (c.root.parent === w.scene) w.scene.remove(c.root);
  }

  function getWorld(actIdx) {
    const idx = clamp(actIdx | 0, 0, levels.ACTS.length - 1);
    let w = worlds.get(idx);
    if (!w) {
      w = new World({ act: levels.ACTS[idx], actIndex: idx, levels, textures, quality, mode });
      worlds.set(idx, w);
    }
    return w;
  }

  function resetCamerasForAct() {
    for (const c of cams) {
      c.yaw = DEFAULT_CAM.yaw;
      c.pitch = DEFAULT_CAM.pitch;
      c.resetting = 0;
      c.arenaBlend = 0;
      c.init = false;
      c.focus.set(0, 0, 0);
      c.look.set(0, 0, 0);
      c.pos.set(0, 0, 0);
      c.shake = 0;
    }
  }

  function switchToAct(idx) {
    const target = clamp(idx | 0, 0, levels.ACTS.length - 1);
    const w = getWorld(target);
    if (w === currentWorld) {
      currentAct = target;
      return;
    }
    if (currentWorld) detachCharacters(currentWorld);
    currentWorld = w;
    currentAct = target;
    for (const c of characters) w.scene.add(c.root);
    resetCamerasForAct();
    if (w.vfx) w.vfx.clear();
  }

  function rebuildWorlds() {
    if (currentWorld) detachCharacters(currentWorld);
    for (const w of worlds.values()) w.dispose();
    worlds.clear();
    currentWorld = null;
    currentAct = -1;
    resetCamerasForAct();
    if (hasSnapshot) switchToAct(clamp(snapshot.act | 0, 0, levels.ACTS.length - 1));
  }

  /* ------------------------------ 尺寸 / 分屏 ------------------------------ */
  let width = 1;
  let height = 1;
  let pixelRatio = 1;

  function computePixelRatio() {
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1;
    if (reduce) return 1;
    return mode === 'local' ? Math.min(dpr, 1.5) : Math.min(dpr, 2);
  }

  function resize() {
    if (disposed) return;
    let cw = container.clientWidth;
    let ch = container.clientHeight;
    if ((!cw || !ch) && typeof window !== 'undefined') {
      cw = cw || window.innerWidth || 1280;
      ch = ch || window.innerHeight || 720;
    }
    width = Math.max(240, Math.floor(cw || 1280));
    height = Math.max(160, Math.floor(ch || 720));
    const pr = computePixelRatio();
    if (pr !== pixelRatio) {
      pixelRatio = pr;
      renderer.setPixelRatio(pr);
    }
    renderer.setSize(width, height, false);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
  }

  function viewRects() {
    if (mode !== 'local') return [{ slot: mySlot, x: 0, y: 0, w: width, h: height }];
    if (width / height >= 1.25) {
      const w0 = Math.floor(width / 2);
      return [
        { slot: 0, x: 0, y: 0, w: w0, h: height },
        { slot: 1, x: w0, y: 0, w: width - w0, h: height },
      ];
    }
    const h0 = Math.floor(height / 2);
    return [
      { slot: 0, x: 0, y: 0, w: width, h: h0 },
      { slot: 1, x: 0, y: h0, w: width, h: height - h0 },
    ];
  }

  function rectAspect(slot) {
    if (mode !== 'local') return width / Math.max(1, height);
    const rs = viewRects();
    const r = rs.find((rr) => rr.slot === slot) || rs[0];
    return r.w / Math.max(1, r.h);
  }

  let resizeObserver = null;
  function onWindowResize() { resize(); }
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => resize());
    try { resizeObserver.observe(container); } catch { /* ignore */ }
  }
  if (typeof window !== 'undefined') window.addEventListener('resize', onWindowResize);
  resize();

  /* ------------------------------ 快照 / 事件 ------------------------------ */
  function playerOf(slot) {
    const ps = snapshot && Array.isArray(snapshot.players) ? snapshot.players : null;
    if (!ps) return null;
    for (const p of ps) if (p && p.slot === slot) return p;
    return null;
  }

  function setSnapshot(snap) {
    if (disposed) return;
    if (!snap || typeof snap !== 'object') return;
    snapshot = snap;
    hasSnapshot = true;
    const idx = clamp(Number.isFinite(snap.act) ? snap.act | 0 : 0, 0, levels.ACTS.length - 1);
    if (!currentWorld || idx !== currentAct) switchToAct(idx);
  }

  function addShake(amount) {
    const slots = mode === 'local' ? [0, 1] : [mySlot];
    for (const s of slots) cams[s].shake = Math.min(1.2, Math.max(cams[s].shake, amount));
  }

  function isEnding() {
    return snapshot.phase === 'ending' || snapshot.phase === 'complete';
  }

  function inArena() {
    return Boolean(
      snapshot && snapshot.phase === 'minigame' && snapshot.mini && snapshot.mini.active && currentWorld && currentWorld.minigame,
    );
  }

  function onEvent(evt) {
    if (disposed || !evt || typeof evt.type !== 'string' || !currentWorld) return;
    const w = currentWorld;
    const vfx = w.vfx;
    const type = evt.type;
    const slot = evt.slot === 1 ? 1 : 0;
    const p = V.v1;
    const q = V.v2;

    const propCols = (prop) => {
      const a = PROP_GLOW_HEX[prop] || 0xfff0c8;
      const b = PROP_HEX[prop] || 0xffd98a;
      return [a, b, 0xffffff];
    };

    switch (type) {
      case 'borrow': {
        const cols = propCols(evt.prop);
        characters[0].trigger('borrow');
        const src = w.sourcesById.get(evt.sourceId);
        if (src) p.copy(src.group.position); else { playerOf(0); p.set(0, 0, 0); }
        vfx.burst(p, { colors: cols, count: 26, speed: 4.8, shape: 'sphere', gravity: 1.6, life: 0.75, size: 0.42, twinkle: 0.4 });
        vfx.flash(p, { color: cols[0], size: 2.2, sizeEnd: 4.8, life: 0.34, alpha: 0.78 });
        vfx.ring({ x: p.x, y: p.y - 0.3, z: p.z }, { color: cols[1], r0: 0.4, r1: 3.2, life: 0.55, alpha: 0.6 });
        if (src) {
          const pl = playerOf(0);
          if (pl) {
            for (let i = 1; i < 9; i++) {
              const t = i / 9;
              vfx.mote({
                x: lerp(p.x, pl.x, t), y: lerp(p.y, pl.y + 0.8, t) + Math.sin(t * Math.PI) * 0.6, z: lerp(p.z, pl.z, t),
              }, cols[i % 2], 0.34, 0.55, 0.8);
            }
          }
        }
        break;
      }
      case 'already-borrowed': {
        characters[slot].trigger('borrow');
        const pl = playerOf(slot);
        if (pl) {
          vfx.ring({ x: pl.x, y: pl.y + 0.08, z: pl.z }, { color: propCols(evt.prop)[1], r0: 0.3, r1: 1.9, life: 0.45, alpha: 0.55 });
          vfx.burst({ x: pl.x, y: pl.y + 0.9, z: pl.z }, { colors: propCols(evt.prop), count: 8, speed: 2.2, life: 0.5, size: 0.28 });
        }
        break;
      }
      case 'clear': {
        characters[slot].trigger('clear');
        const pl = playerOf(evt.targetSlot === 1 ? 1 : slot);
        if (pl) {
          vfx.burst({ x: pl.x, y: pl.y + 0.9, z: pl.z }, { colors: [0xffffff, 0xdff6ff, 0xbfe9ff], count: 16, speed: 3.0, life: 0.55, size: 0.32, shape: 'sphere' });
          vfx.ring({ x: pl.x, y: pl.y + 0.08, z: pl.z }, { color: 0xdff6ff, r0: 0.3, r1: 2.2, life: 0.45, alpha: 0.5 });
        }
        break;
      }
      case 'apply': {
        const cols = propCols(evt.prop);
        characters[1].trigger('apply');
        if (evt.target === 'receiver') {
          const rc = w.receivers.get(evt.targetId);
          if (rc) {
            p.copy(rc.group.position);
            const topY = p.y + ((rc.def.h || 1) / 2);
            p.y = topY + 0.3;
            rc.actT = 0.7;
          } else {
            const pl = playerOf(1);
            p.set(pl ? pl.x : 0, pl ? pl.y + 1 : 1, pl ? pl.z : 0);
          }
          vfx.burst(p, { colors: cols, count: 30, speed: 5.2, shape: 'sphere', gravity: 1.4, life: 0.8, size: 0.46, twinkle: 0.4 });
          vfx.flash(p, { color: cols[0], size: 2.6, sizeEnd: 5.6, life: 0.38, alpha: 0.8 });
          vfx.ring({ x: p.x, y: p.y - 0.4, z: p.z }, { color: cols[1], r0: 0.5, r1: 4.2, life: 0.65, alpha: 0.7 });
          addShake(0.12);
        } else {
          const pl = playerOf(evt.targetSlot === 1 ? 1 : 0);
          if (pl) {
            p.set(pl.x, pl.y + 0.95, pl.z);
            vfx.burst(p, { colors: cols, count: 22, speed: 3.6, shape: 'sphere', up: 0.4, gravity: 1.2, life: 0.8, size: 0.4, twinkle: 0.5 });
            vfx.ring({ x: pl.x, y: pl.y + 0.08, z: pl.z }, { color: cols[1], r0: 0.4, r1: 2.8, life: 0.6, alpha: 0.7 });
            vfx.flash(p, { color: cols[0], size: 1.8, sizeEnd: 3.6, life: 0.3, alpha: 0.65 });
          }
        }
        break;
      }
      case 'fizzle': {
        characters[slot].trigger('fizzle');
        const pl = playerOf(slot);
        if (pl) {
          vfx.burst({ x: pl.x, y: pl.y + 0.95, z: pl.z }, { colors: [0xff9a9a, 0xcfc6e8, 0x8a86a8], count: 10, speed: 2.0, gravity: 3.0, life: 0.45, size: 0.26 });
        }
        break;
      }
      case 'jump': {
        characters[slot].trigger('jump');
        const pl = playerOf(slot);
        if (pl) vfx.burst({ x: pl.x, y: pl.y + 0.08, z: pl.z }, { colors: [0xfff2d8, 0xe8dcc8], count: 6, speed: 1.2, shape: 'ring', gravity: 1.2, life: 0.32, size: 0.2, alpha: 0.6 });
        break;
      }
      case 'land': {
        characters[slot].trigger('land', { power: clamp(Math.abs(evt.vy || 4) / 12, 0.25, 1.25) });
        const px = Number.isFinite(evt.x) ? evt.x : (playerOf(slot)?.x ?? 0);
        const pz = Number.isFinite(evt.z) ? evt.z : (playerOf(slot)?.z ?? 0);
        const py = (playerOf(slot)?.y ?? 0);
        vfx.ring({ x: px, y: py + 0.07, z: pz }, { color: 0xfff0d8, r0: 0.25, r1: evt.onPad ? 2.6 : 1.5, life: 0.38, alpha: 0.5 });
        vfx.burst({ x: px, y: py + 0.1, z: pz }, { colors: [0xfff2dc, 0xe8d8c0], count: evt.onPad ? 12 : 6, speed: 1.6, shape: 'ring', up: 0.6, gravity: 2.4, life: 0.4, size: 0.22, alpha: 0.6 });
        break;
      }
      case 'bounce': {
        characters[slot].trigger('bounce');
        const px = Number.isFinite(evt.x) ? evt.x : (playerOf(slot)?.x ?? 0);
        const pz = Number.isFinite(evt.z) ? evt.z : (playerOf(slot)?.z ?? 0);
        const py = playerOf(slot)?.y ?? 0;
        vfx.burst({ x: px, y: py + 0.15, z: pz }, { colors: [0xffb84d, 0xffe0a3, 0xffffff, 0xff8a6a], count: 20, speed: 4.4, shape: 'up', up: 1.0, gravity: 4.2, life: 0.65, size: 0.4 });
        vfx.ring({ x: px, y: py + 0.07, z: pz }, { color: 0xffb84d, r0: 0.3, r1: 2.8, life: 0.5, alpha: 0.7 });
        vfx.flash({ x: px, y: py + 0.4, z: pz }, { color: 0xffd18a, size: 1.4, sizeEnd: 3.0, life: 0.28, alpha: 0.6 });
        addShake(0.18);
        break;
      }
      case 'respawn': {
        characters[slot].trigger('hurt');
        p.set(Number.isFinite(evt.x) ? evt.x : 0, Number.isFinite(evt.y) ? evt.y : 0, Number.isFinite(evt.z) ? evt.z : 0);
        p.y += 0.8;
        vfx.burst(p, { colors: [0xc9a2ff, 0xff9fd0, 0x8fe9ff, 0xffffff], count: 22, speed: 3.2, shape: 'up', gravity: 0.6, life: 0.85, size: 0.42, twinkle: 0.5 });
        vfx.ring({ x: p.x, y: p.y - 0.7, z: p.z }, { color: 0xc9a2ff, r0: 0.3, r1: 2.8, life: 0.7, alpha: 0.7 });
        vfx.flash(p, { color: 0xd9b8ff, size: 2.0, sizeEnd: 4.4, life: 0.4, alpha: 0.7 });
        break;
      }
      case 'checkpoint': {
        p.set(Number.isFinite(evt.x) ? evt.x : 0, (Number.isFinite(evt.y) ? evt.y : 0) + 0.9, Number.isFinite(evt.z) ? evt.z : 0);
        vfx.ring({ x: p.x, y: p.y - 0.8, z: p.z }, { color: 0xffd27a, r0: 0.5, r1: 3.8, life: 0.8, alpha: 0.7 });
        vfx.burst(p, { colors: [0xffd27a, 0xfff0c8, 0xaef0ff, 0xffa3c4], count: 24, speed: 3.4, shape: 'up', up: 1.2, gravity: 1.4, life: 1.0, size: 0.36, twinkle: 0.6 });
        vfx.flash(p, { color: 0xffe2a8, size: 2.0, sizeEnd: 4.6, life: 0.4, alpha: 0.6 });
        break;
      }
      case 'star': {
        characters[slot].trigger('star');
        p.set(Number.isFinite(evt.x) ? evt.x : 0, Number.isFinite(evt.y) ? evt.y : 1, Number.isFinite(evt.z) ? evt.z : 0);
        vfx.burst(p, { colors: [0xffe08a, 0xffd166, 0xfff6d8, 0xffffff], count: 26, speed: 4.2, shape: 'sphere', gravity: 1.6, life: 0.8, size: 0.44, twinkle: 0.5 });
        vfx.ring({ x: p.x, y: p.y - 0.1, z: p.z }, { color: 0xffd76a, r0: 0.3, r1: 2.6, life: 0.55, alpha: 0.7 });
        vfx.flash(p, { color: 0xffe2a0, size: 2.0, sizeEnd: 4.2, life: 0.3, alpha: 0.8 });
        break;
      }
      case 'door-press': {
        const d = w.doors[0];
        if (d) {
          p.copy(d.group.position);
          p.y += 2.1;
          vfx.burst(p, { colors: [0xffe08a, 0xfff0c8, evt.slot === 1 ? 0x7fe9ff : 0xff9fb5], count: evt.both ? 24 : 10, speed: evt.both ? 5.0 : 2.4, gravity: 1.2, life: 0.7, size: 0.36 });
          if (evt.both) {
            vfx.flash(p, { color: 0xffe6a8, size: 4, sizeEnd: 10, life: 0.5, alpha: 0.75 });
            vfx.ring({ x: p.x, y: d.group.position.y + 0.1, z: p.z }, { color: 0xffd27a, r0: 1.0, r1: 6.5, life: 0.7, alpha: 0.7 });
            addShake(0.12);
          }
        }
        break;
      }
      case 'receiver-done': {
        const cols = propCols(evt.accepts);
        p.set(Number.isFinite(evt.x) ? evt.x : 0, Number.isFinite(evt.y) ? evt.y : 0, Number.isFinite(evt.z) ? evt.z : 0);
        vfx.ring({ x: p.x, y: p.y + 0.2, z: p.z }, { color: cols[1], r0: 0.6, r1: 4.0, life: 0.7, alpha: 0.65 });
        vfx.burst(p, { colors: cols, count: 18, speed: 3.2, shape: 'sphere', gravity: 1.2, life: 0.75, size: 0.4, twinkle: 0.4 });
        break;
      }
      case 'minigame-start': {
        const mg = w.minigame;
        if (mg) {
          p.set(mg.cx, mg.arenaY + 1.2, mg.cz);
          for (const gs of ['left', 'right']) {
            const G = mg.goalRings[gs];
            if (G) G.pulse = 1.0;
          }
          vfx.ring({ x: mg.cx, y: mg.arenaY + 0.1, z: mg.cz }, { color: 0xffe2a0, r0: 1.2, r1: Math.max(mg.aw, mg.ad) * 0.55, life: 0.9, alpha: 0.7 });
          vfx.burst(p, { colors: [0xffe08a, 0xff9fb5, 0x8fe9ff, 0x9fe8c8, 0xffffff], count: 40, speed: 6.5, shape: 'up', up: 1.2, gravity: 3.0, life: 1.1, size: 0.46, twinkle: 0.5 });
          vfx.flash(p, { color: 0xffe6b0, size: 3.4, sizeEnd: 9, life: 0.5, alpha: 0.6 });
          addShake(0.2);
        }
        break;
      }
      case 'minigame-goal': {
        const mg = w.minigame;
        if (mg) {
          const side = evt.side === 'right' ? 'right' : 'left';
          const G = mg.goalRings[side];
          const col = side === 'left' ? 0xff8fa8 : 0x6fe3f5;
          if (G) {
            p.copy(G.ring.position);
            G.pulse = 1.3;
          } else p.set(mg.cx, mg.arenaY + 1, mg.cz);
          vfx.burst(p, { colors: [col, 0xffe08a, 0xffffff, 0xfff0c8], count: 46, speed: 7.2, shape: 'sphere', gravity: 2.6, life: 1.1, size: 0.5, twinkle: 0.4 });
          vfx.ring({ x: p.x, y: mg.arenaY + 0.12, z: p.z }, { color: col, r0: 0.6, r1: 6.0, life: 0.8, alpha: 0.8 });
          vfx.flash(p, { color: col, size: 3.8, sizeEnd: 10, life: 0.5, alpha: 0.8 });
          addShake(0.45);
          if (evt.scorer === 0 || evt.scorer === 1) characters[evt.scorer].trigger('cheer', { duration: 1.3 });
        }
        break;
      }
      case 'minigame-end': {
        const mg = w.minigame;
        if (mg) {
          p.set(mg.cx, mg.arenaY + 1.4, mg.cz);
          vfx.burst(p, { colors: [0xffe08a, 0xff9fb5, 0x8fe9ff, 0x9fe8c8, 0xc9a2ff, 0xffffff], count: 60, speed: 8.0, shape: 'up', up: 1.15, gravity: 3.4, life: 1.4, size: 0.5, twinkle: 0.5 });
          vfx.flash(p, { color: 0xffe6b0, size: 4.2, sizeEnd: 11, life: 0.6, alpha: 0.65 });
          addShake(0.3);
          characters[0].trigger('cheer', { duration: 2.0 });
          characters[1].trigger('cheer', { duration: 2.0 });
        }
        break;
      }
      case 'ending-start': {
        characters[0].trigger('cheer', { duration: 4.0 });
        characters[1].trigger('cheer', { duration: 4.0 });
        const wm = w.windmill;
        if (wm) {
          for (let k = 0; k < 3; k++) {
            const lat = (Math.random() - 0.5) * 4;
            const fw = 2.6 + Math.random() * 1.2;
            p.set(wm.hx + wm.lx * lat + wm.fx * fw, wm.hy + (Math.random() - 0.5) * 3, wm.hz + wm.lz * lat + wm.fz * fw);
            vfx.burst(p, { colors: [0xffe08a, 0xffb84d, 0x8fe9ff, 0x9fe8c8, 0xc9a2ff, 0xff9fb5], count: 46, speed: 8.5, shape: 'sphere', gravity: 2.2, life: 1.4, size: 0.56, twinkle: 0.4 });
          }
          p.set(wm.hx + wm.fx * 2.0, wm.hy, wm.hz + wm.fz * 2.0);
          vfx.flash(p, { color: 0xffe6b0, size: 8, sizeEnd: 26, life: 0.8, alpha: 0.7 });
        }
        characters[0].getCastPoint(p);
        vfx.ring({ x: p.x, y: (playerOf(0)?.y ?? 0) + 0.1, z: p.z }, { color: 0xffd27a, r0: 0.8, r1: 5.5, life: 0.9, alpha: 0.6 });
        addShake(0.35);
        break;
      }
      case 'complete': {
        const wm = w.windmill;
        for (let k = 0; k < 4; k++) {
          if (wm) {
            const lat = (Math.random() - 0.5) * 10;
            const fw = 2.4 + Math.random() * 3.2;
            p.set(wm.hx + wm.lx * lat + wm.fx * fw, wm.hy + (Math.random() - 0.5) * 5 + 2, wm.hz + wm.lz * lat + wm.fz * fw);
          } else p.set(V.focus.x + (Math.random() - 0.5) * 6, V.focus.y + 5 + Math.random() * 2, V.focus.z + (Math.random() - 0.5) * 6);
          vfx.burst(p, { colors: [0xffe08a, 0xff9fb5, 0x8fe9ff, 0x9fe8c8, 0xc9a2ff, 0xffffff], count: 50, speed: 9.0, shape: 'sphere', gravity: 2.4, life: 1.6, size: 0.56, twinkle: 0.4 });
        }
        // 星屑雨
        for (let i = 0; i < 80; i++) {
          vfx.spawn({
            x: V.focus.x + (Math.random() - 0.5) * 18, y: V.focus.y + 7 + Math.random() * 4, z: V.focus.z + (Math.random() - 0.5) * 14,
            vx: (Math.random() - 0.5) * 1.4, vy: -0.5 - Math.random() * 1.2, vz: (Math.random() - 0.5) * 1.4,
            life: 2.4 + Math.random() * 1.8, size: 0.3 + Math.random() * 0.35, sizeEnd: 0.1, alpha: 0.9,
            color: [0xffe08a, 0xff9fb5, 0x8fe9ff, 0x9fe8c8, 0xc9a2ff, 0xffffff][i % 6], grav: 0.6, drag: 0.4, twinkle: true,
          });
        }
        addShake(0.4);
        break;
      }
      case 'restart-act': {
        if (w.vfx) w.vfx.clear();
        characters[0].trigger('clear');
        characters[1].trigger('clear');
        break;
      }
      case 'quit': {
        if (w.vfx) w.vfx.clear();
        break;
      }
      case 'effect-end': {
        const pl = playerOf(slot);
        if (pl) vfx.burst({ x: pl.x, y: pl.y + 0.9, z: pl.z }, { colors: propCols(evt.prop), count: 8, speed: 1.8, life: 0.5, size: 0.28 });
        break;
      }
      default:
        break;
    }
  }

  /* ------------------------------ 相机 ------------------------------ */
  function setCameraInput(slot, inp) {
    const s = slot === 1 ? 1 : 0;
    const c = cams[s];
    if (!inp || typeof inp !== 'object') return;
    if (typeof inp.x === 'number' && Number.isFinite(inp.x)) c.inputX = clamp(inp.x, -1, 1);
    if (typeof inp.y === 'number' && Number.isFinite(inp.y)) c.inputY = clamp(inp.y, -1, 1);
    if (inp.reset) c.resetting = 0.42;
  }

  function getCameraYaw(slot) {
    const s = slot === 1 ? 1 : 0;
    if (inArena()) return ARENA_YAW;
    return cams[s].yaw;
  }

  function arenaView(world, aspect, outPos, outLook) {
    const mg = world.minigame;
    const aw = mg.aw;
    const ad = mg.ad;
    const vHalf = Math.tan((CAMERA_FOV * Math.PI) / 360);
    const hHalf = vHalf * Math.max(0.45, aspect);
    const Dw = (aw * 0.58) / hHalf;
    const Dd = (ad * 0.92) / (2 * vHalf) * 0.85;
    const D = clamp(Math.max(Dw, Dd, 9.5), 9.5, 27);
    outPos.set(mg.cx, mg.arenaY + D * 0.58 + 1.4, mg.cz + D * 0.84);
    outLook.set(mg.cx, mg.arenaY + 0.9, mg.cz - ad * 0.04);
    return D;
  }

  function resolveFollow(w, focus, yaw, pitch, dist, out) {
    const cb = w.cameraBounds;
    const cy = focus.y + 1.25;
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const fx = Math.cos(yaw);
    const fz = Math.sin(yaw);
    let px = focus.x - fx * Math.cos(pitch) * dist;
    let pz = focus.z - fz * Math.cos(pitch) * dist;
    let py = cy + Math.sin(pitch) * dist + 0.2;
    px = clamp(px, cb.xMin, cb.xMax);
    pz = clamp(pz, cb.zMin, cb.zMax);
    py = clamp(py, cb.yMin, cb.yMax);
    let dx = px - focus.x;
    let dy = py - cy;
    let dz = pz - focus.z;
    // 限制总距离（clamp 后可能变短）
    let tHit = 1;
    const cols = w.colliders;
    for (let i = 0; i < cols.length; i++) {
      const t = rayBox(focus.x, cy, focus.z, dx, dy, dz, cols[i], 0.16);
      if (t !== null && t < tHit) tHit = t;
    }
    if (tHit < 1) {
      const t = Math.max(0.1, tHit - 0.035);
      out.set(focus.x + dx * t, cy + dy * t, focus.z + dz * t);
      if (out.y < cb.yMin) out.y = cb.yMin;
    } else {
      out.set(px, py, pz);
    }
    // 相机不低于脚底附近的地面（简单防穿地）
    if (out.y < focus.y + 0.25) out.y = focus.y + 0.25;
    return out;
  }

  function updateCamera(slot, dt, rectAsp) {
    const c = cams[slot];
    const cam = cameras[slot];
    const w = currentWorld;
    if (!w) return;

    // 输入
    const ix = c.inputX;
    const iy = c.inputY;
    if (Math.abs(ix) > 0.02) {
      c.yaw += ix * 2.7 * dt;
      c.resetting = 0;
    }
    if (Math.abs(iy) > 0.02) {
      c.pitch = clamp(c.pitch - iy * 1.7 * dt, -0.18, 1.06);
      c.resetting = 0;
    }
    if (c.resetting > 0) {
      c.resetting -= dt;
      c.yaw = dampAngle(c.yaw, DEFAULT_CAM.yaw, 9, dt);
      c.pitch = damp(c.pitch, DEFAULT_CAM.pitch, 9, dt);
      c.inputX = 0;
      c.inputY = 0;
    }
    // 限制 yaw 到 [-π, π]
    if (c.yaw > Math.PI) c.yaw -= TAU;
    else if (c.yaw < -Math.PI) c.yaw += TAU;

    // 跟随对象
    let p = playerOf(slot);
    if (!p) {
      // 还没有快照：用出生点占位
      const sp = w.spawnPoint;
      p = { x: sp.x, y: sp.y, z: sp.z };
    }
    const snapJump = Math.hypot(p.x - c.focus.x, p.z - c.focus.z) + Math.abs(p.y - c.focus.y) * 0.5;
    if (!c.init || snapJump > 8) {
      c.focus.set(p.x, p.y, p.z);
      c.init = true;
      c.look.set(p.x, p.y + 1.2, p.z);
    } else {
      c.focus.x = damp(c.focus.x, p.x, 13, dt);
      c.focus.y = damp(c.focus.y, p.y, 9, dt);
      c.focus.z = damp(c.focus.z, p.z, 13, dt);
    }

    const followLook = V.v1.set(c.focus.x, c.focus.y + 1.2, c.focus.z);
    const followPos = resolveFollow(w, c.focus, c.yaw, c.pitch, c.dist, V.v2);

    const arenaOn = inArena() && w.minigame;
    c.arenaBlend = damp(c.arenaBlend, arenaOn ? 1 : 0, arenaOn ? 3.6 : 3.0, dt);
    let desPos = followPos;
    let desLook = followLook;
    if (c.arenaBlend > 0.001 && w.minigame) {
      arenaView(w, rectAsp, V.arenaP, V.arenaL);
      desPos = V.v3.copy(followPos).lerp(V.arenaP, c.arenaBlend);
      desLook = V.v4.copy(followLook).lerp(V.arenaL, c.arenaBlend);
    }
    // 终章镜头：拉远看风车与四盏星灯（ending / complete）
    const finaleOn = isEnding() && w.windmill;
    c.finaleBlend = damp(c.finaleBlend, finaleOn ? 1 : 0, 1.9, dt);
    if (c.finaleBlend > 0.001 && w.windmill) {
      const W = w.windmill;
      const lat = 2.8 + Math.sin(time * 0.22 + slot * 0.5) * 2.2;
      const back = 15.2 + Math.sin(time * 0.17) * 0.8;
      V.v7.set(W.hx + W.fx * back + W.lx * lat, W.hy - 1.9 + Math.sin(time * 0.3) * 0.35, W.hz + W.fz * back + W.lz * lat);
      V.v8.set(W.hx + W.fx * 0.5 - W.lx * 0.5, W.hy - 2.9, W.hz + W.fz * 0.5 - W.lz * 0.5);
      desPos = V.v5.copy(desPos).lerp(V.v7, c.finaleBlend);
      desLook = V.v6.copy(desLook).lerp(V.v8, c.finaleBlend);
    }

    const cine = arenaOn || c.finaleBlend > 0.05;
    const lookK = 1 - Math.exp(-(cine ? 6 : 13) * dt);
    const posK = 1 - Math.exp(-(cine ? 5 : 22) * dt);
    c.look.lerp(desLook, lookK);
    if (c.pos.distanceToSquared(desPos) > 400 || c.pos.lengthSq() === 0) c.pos.copy(desPos);
    else c.pos.lerp(desPos, posK);

    // 抖动
    c.shake = Math.max(0, c.shake - dt * 1.8);
    const sh = c.shake;
    const ox = sh > 0 ? Math.sin(time * 61 + slot) * sh * 0.14 : 0;
    const oy = sh > 0 ? Math.sin(time * 53 + slot * 2) * sh * 0.12 : 0;
    const oz = sh > 0 ? Math.sin(time * 47 + slot * 3) * sh * 0.1 : 0;

    cam.position.set(c.pos.x + ox, c.pos.y + oy, c.pos.z + oz);
    cam.up.set(0, 1, 0);
    cam.lookAt(c.look.x + ox * 0.5, c.look.y + oy * 0.5, c.look.z + oz * 0.5);
    cam.fov = CAMERA_FOV;
    cam.near = CAMERA_NEAR;
    cam.far = CAMERA_FAR;
    cam.aspect = rectAsp;
    cam.updateProjectionMatrix();
  }

  /* ------------------------------ 每帧更新 ------------------------------ */
  let effectMoteT = 0;
  let finaleT = 0.4;
  let arenaTrailT = 0;

  function computeFocus(out) {
    const w = currentWorld;
    if (mode === 'local') {
      const p0 = playerOf(0);
      const p1 = playerOf(1);
      if (p0 && p1) out.set((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, (p0.z + p1.z) / 2);
      else if (p0) out.set(p0.x, p0.y, p0.z);
      else if (p1) out.set(p1.x, p1.y, p1.z);
      else out.set(w.spawnPoint.x, w.spawnPoint.y, w.spawnPoint.z);
    } else {
      const p = playerOf(mySlot) || playerOf(0) || playerOf(1);
      if (p) out.set(p.x, p.y, p.z);
      else out.set(w.spawnPoint.x, w.spawnPoint.y, w.spawnPoint.z);
    }
    return out;
  }

  function setPointHeights(hPx) {
    const w = currentWorld;
    if (!w) return;
    if (w.vfx) w.vfx.setHeight(hPx);
    if (w.glowPoints) w.glowPoints.material.uniforms.uHeight.value = hPx;
    for (const c of characters) {
      if (c.auraMat) c.auraMat.uniforms.uHeight.value = hPx;
    }
  }

  function updateFinaleFx(dt) {
    const w = currentWorld;
    if (!w || !isEnding() || snapshot.phase === 'paused') return;
    finaleT -= dt;
    if (finaleT > 0) return;
    finaleT = 0.2 + Math.random() * 0.22;
    const vfx = w.vfx;
    const wm = w.windmill;
    const cols = [0xffe08a, 0xff9fb5, 0x8fe9ff, 0x9fe8c8, 0xc9a2ff, 0xffffff];
    const color = cols[Math.floor(Math.random() * cols.length)];
    if (wm) {
      const lat = (Math.random() - 0.5) * 7;
      const fw = 2.4 + Math.random() * 1.5;
      const p = V.v5.set(wm.hx + wm.lx * lat + wm.fx * fw, wm.hy + (Math.random() - 0.5) * 4, wm.hz + wm.lz * lat + wm.fz * fw);
      vfx.burst(p, { colors: [color, 0xffffff, cols[Math.floor(Math.random() * cols.length)]], count: 30, speed: 6.5, shape: 'sphere', gravity: 2.2, life: 1.2, size: 0.5, twinkle: 0.5 });
      vfx.flash(p, { color, size: 2.8, sizeEnd: 7, life: 0.42, alpha: 0.55 });
    } else {
      const p = V.v5.set(V.focus.x + (Math.random() - 0.5) * 8, V.focus.y + 5 + Math.random() * 2, V.focus.z - 2);
      vfx.burst(p, { colors: [color, 0xffffff], count: 30, speed: 6.5, shape: 'sphere', gravity: 2.2, life: 1.2, size: 0.5, twinkle: 0.5 });
    }
    if (Math.random() < 0.4) addShake(0.08);
    if (w.vfx && snapshot.phase === 'ending') {
      // 星屑小爆
      const q = V.v6.set(
        wm ? wm.hx + wm.fx * 2 : V.focus.x,
        wm ? wm.hy : V.focus.y + 4,
        wm ? wm.hz + wm.fz * 2 : V.focus.z,
      );
      vfx.burst(q, { colors: cols, count: 18, speed: 4.2, shape: 'up', gravity: 1.2, life: 1.3, size: 0.4, twinkle: 0.6 });
    }
  }

  function render(dtMs) {
    if (disposed) return;
    const dt = Number.isFinite(dtMs) && dtMs > 0 ? Math.min(dtMs, 50) / 1000 : 1 / 60;
    time += dt;
    // 尺寸变化兜底
    if (container.clientWidth && (container.clientWidth !== width || container.clientHeight !== height)) resize();
    if (!currentWorld) {
      if (hasSnapshot) switchToAct(clamp(snapshot.act | 0, 0, levels.ACTS.length - 1));
      if (!currentWorld) return;
    }
    const w = currentWorld;

    // 角色
    const ending = isEnding();
    const players = Array.isArray(snapshot.players) ? snapshot.players : [];
    for (let s = 0; s < 2; s++) {
      let p = null;
      for (const pl of players) if (pl && pl.slot === s) { p = pl; break; }
      if (p) characters[s].update(dt, time, p, { ending, phase: snapshot.phase });
      // 本体位置永远给角色（即使无快照不更新）
    }

    // 焦点 & 世界更新
    const focus = computeFocus(V.focus);
    w.update(dt, time, hasSnapshot ? snapshot : null, focus);

    // 效果拖尾粒子
    effectMoteT += dt;
    if (effectMoteT > 0.085) {
      effectMoteT = 0;
      for (const p of players) {
        if (!p || !p.effect || !p.effect.prop) continue;
        const col = PROP_GLOW_HEX[p.effect.prop] || 0xfff0c8;
        w.vfx.mote({ x: p.x + (Math.random() - 0.5) * 0.5, y: p.y + 0.25 + Math.random() * 0.9, z: p.z + (Math.random() - 0.5) * 0.5 }, col, 0.24, 0.6, 0.6);
      }
    }

    // 终章烟花
    updateFinaleFx(dt);

    // 相机（两名都更新，切换分屏/调试更稳）
    for (let s = 0; s < 2; s++) updateCamera(s, dt, rectAspect(s));

    // 渲染
    const rects = viewRects();
    const w2 = w;
    renderer.setScissorTest(true);
    for (const r of rects) {
      const cam = cameras[r.slot];
      const yGL = height - r.y - r.h;
      renderer.setViewport(r.x, yGL, r.w, r.h);
      renderer.setScissor(r.x, yGL, r.w, r.h);
      const hPx = r.h * pixelRatio;
      setPointHeights(hPx);
      if (w2.glowPoints) w2.glowPoints.material.uniforms.uTime.value = time;
      renderer.render(w2.scene, cam);
    }
    renderer.setScissorTest(false);
    frameCount++;
  }

  /* ------------------------------ 销毁 ------------------------------ */
  function destroy() {
    if (disposed) return;
    disposed = true;
    if (resizeObserver) {
      try { resizeObserver.disconnect(); } catch { /* ignore */ }
      resizeObserver = null;
    }
    if (typeof window !== 'undefined') window.removeEventListener('resize', onWindowResize);
    if (currentWorld) detachCharacters(currentWorld);
    for (const w of worlds.values()) {
      try { w.dispose(); } catch { /* ignore */ }
    }
    worlds.clear();
    currentWorld = null;
    for (const c of characters) {
      try { c.dispose(); } catch { /* ignore */ }
    }
    // 共享纹理
    for (const v of Object.values(textures)) {
      if (!v) continue;
      if (v.isTexture) { try { v.dispose(); } catch { /* ignore */ } }
      else if (typeof v === 'object') {
        for (const t of Object.values(v)) if (t && t.isTexture) { try { t.dispose(); } catch { /* ignore */ } }
      }
    }
    try {
      renderer.dispose();
      if (renderer.forceContextLoss) renderer.forceContextLoss();
    } catch { /* ignore */ }
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  /** 调试/自测辅助（非契约必需，稳定只读） */
  function getDebugState() {
    const w = currentWorld;
    return {
      mode, mySlot, quality, levelSource, act: currentAct, theme: w ? w.theme : null,
      width, height, pixelRatio, frameCount, time,
      cameraYaw: [cams[0].yaw, cams[1].yaw],
      arena: inArena(),
      drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
      worldReady: Boolean(w), minigameUi: w && w.minigame ? { arenaY: w.minigame.arenaY, cx: w.minigame.cx, cz: w.minigame.cz, aw: w.minigame.aw, ad: w.minigame.ad } : null,
      players: (snapshot.players || []).map((p) => ({ slot: p.slot, x: p.x, y: p.y, z: p.z })),
    };
  }

  return {
    setSnapshot,
    onEvent,
    getCameraYaw,
    setCameraInput,
    render,
    resize,
    destroy,
    // —— 额外（可选）——
    getDebugState,
    get scene() { return currentWorld ? currentWorld.scene : null; },
    get container() { return container; },
  };
}

export default createRenderView;
void topAt;
