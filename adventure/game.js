// 万物皆可借 / BORROWED WONDERS · 游戏控制器（壳层所有）
// ---------------------------------------------------------------------------
// 职责：把「模拟（shared/sim.js 本地 / socket 快照 LAN）」「输入（input.js）」「渲染（render/renderer.js）」
//       「音频（audio.js）」胶合在一起；不负责菜单/结算界面（那些在 shell.js）。
//
// 导出：
//   STEP_MS, resolveQuality()
//   importAdventureModule(url) / loadRendererModule()
//   createAdventureRenderer({ container, mode, mySlot, input, quality, levels })
//       → { view, fallback, quality, error? }；renderer.js 未就绪时退回 2D 占位视图（QA/联调可见两人与机关）
//   createGameController(opts) → controller
//
// opts（createGameController）：
//   mode: 'lan'|'local'   mySlot: 0|1   input: inputManager   renderer: view (createAdventureRenderer 的 view)
//   audio: adventure audio | null       hooks: { onSnapshot, onEvent, onOver, onPrelude, onError }
//   local: sim (createSimulation 实例)  startAt: LAN 的服务器 epoch ms（本地可省）
//   serverNow: () => epoch ms (LAN)     players: [{slot,name}]
// controller 方法：start(), handleState(snap), handleEvent(evt), handleOver(result), sendAction(type),
//                  getSnapshot(), getMode(), isLocal(), isEnded(), destroy()
//
// 输入口径（与 input.js / GAMEPAD.md 对齐）：
//   getGameplay(slot) → moveX(右+) / moveY(前+) / jumpPressed / jumpHeld / jumpReleased / abilityPressed /
//   selfAbilityPressed / selfModifier / cyclePressed / interactPressed / pausePressed / cameraX / cameraY /
//   cameraResetPressed；世界方向 = 前向(cos yaw, sin yaw)*moveY + 右向(-sin yaw, cos yaw)*moveX。
// 每个 frame 读一次（边沿读一次即消费）；只有 input.isGameplayEnabled() 为真时读取并发送。
// LAN 只读写 mySlot；本地同屏 0→P1、1→P2（手柄 0/1，键盘作为 P1 备用，由 input.js 负责）。
// ---------------------------------------------------------------------------

export const STEP_MS = 1000 / 60;
const DEFAULT_PLAYERS = [
  { slot: 0, name: '小取' },
  { slot: 1, name: '小予' },
];
const ACT_META_FALLBACK = [
  { no: 1, title: '打烊后的借物铺', en: 'AFTER HOURS', theme: 'shop' },
  { no: 2, title: '浮空夜市', en: 'THE FLOATING MARKET', theme: 'market' },
  { no: 3, title: '星光钟楼', en: 'THE STAR CLOCKTOWER', theme: 'tower' },
];
const PROP_FALLBACK = {
  float: { name: '浮力', color: '#7fe3ff' },
  bounce: { name: '弹力', color: '#ffb84d' },
  slick: { name: '滑力', color: '#9fe8c8' },
  magnet: { name: '磁力', color: '#c9a2ff' },
};
const PROP_KEYS = ['float', 'bounce', 'slick', 'magnet'];

/* ========================================================================== */
/* 画质参数（?quality=low → 透传给 createRenderView({quality})）               */
/* ========================================================================== */

export function resolveQuality(search) {
  let params = search;
  if (!params) {
    try {
      params = new URLSearchParams(location.search);
    } catch {
      params = null;
    }
  }
  const q = params ? String(params.get('quality') || '').toLowerCase() : '';
  if (q === 'low' || q === 'lite' || q === 'performance') return 'low';
  if (q === 'high' || q === 'ultra') return 'high';
  // 自动档：小屏 + 少核心的设备（常见手机/低端平板）默认低画质，其余 high
  try {
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    const cores = Number(navigator.hardwareConcurrency) || 8;
    if (coarse && cores <= 4) return 'low';
  } catch {
    /* ignore */
  }
  return 'high';
}

/* ========================================================================== */
/* 模块加载（先 HEAD 检查，缺文件不产生 404 报错；等队友文件落盘后自动接入）      */
/* ========================================================================== */

export async function importAdventureModule(url) {
  try {
    if (typeof fetch === 'function') {
      const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
      if (!res.ok) return null;
    }
    return await import(url);
  } catch {
    return null;
  }
}

export async function loadRendererModule() {
  return importAdventureModule('./render/renderer.js');
}

/**
 * 创建游戏视图：优先真实 3D 渲染器（render/renderer.js 的 createRenderView）；
 * 未就绪或创建失败时退回内建 2D 占位视图（能看关卡/两人/机关，便于 QA 早期联调）。
 * 返回 { view, fallback, quality, error? }。
 */
export async function createAdventureRenderer({ container, mode, mySlot, input, quality, levels, force2d = false }) {
  const q = quality || resolveQuality();
  let error = '';
  if (!force2d) {
    try {
      const mod = await loadRendererModule();
      if (mod && typeof mod.createRenderView === 'function') {
        const view = mod.createRenderView({ container, mode, mySlot, input, quality: q, ...(levels ? { levels } : {}) });
        if (view && typeof view.render === 'function') return { view, fallback: false, quality: q };
        error = '渲染器返回的视图无效';
      } else {
        error = 'render/renderer.js 尚未就绪';
      }
    } catch (err) {
      error = err && err.message ? err.message : String(err);
    }
  } else {
    error = '测试模式：强制 2D 兜底视图（?render=2d；3D 由 renderer-probe/独立截图验证）';
  }
  try {
    container.replaceChildren();
  } catch {
    /* ignore */
  }
  const view = createFallback2DView({ container, levels });
  return { view, fallback: true, quality: q, error };
}

/* ========================================================================== */
/* 2D 占位视图（仅为渲染器未就绪/失败时的兜底；正式画面以 3D 渲染器为准）          */
/* ========================================================================== */

function createFallback2DView({ container, levels }) {
  const canvas = document.createElement('canvas');
  canvas.className = 'adv-fallback-canvas';
  canvas.setAttribute('aria-label', '2D 占位视图（3D 渲染器加载中）');
  container.appendChild(canvas);
  const g = canvas.getContext('2d');
  let w = 800;
  let h = 500;
  let dpr = 1;
  let snap = null;
  let time = 0;
  let destroyed = false;
  const acts = Array.isArray(levels?.ACTS) && levels.ACTS.length ? levels.ACTS : [];
  const palettes = {
    shop: { sky: ['#0b0824', '#24163f', '#3a2158'], ground: '#3a2a5c', edge: '#ffd27a', fog: 'rgba(255,180,90,0.12)' },
    market: { sky: ['#0a1030', '#272064', '#5a3a86'], ground: '#40306e', edge: '#ffb84d', fog: 'rgba(255,120,200,0.14)' },
    tower: { sky: ['#081226', '#162a4a', '#2b3f6a'], ground: '#2c3a5e', edge: '#c9a2ff', fog: 'rgba(160,140,255,0.14)' },
  };
  function resize() {
    const rect = container.getBoundingClientRect();
    w = Math.max(300, Math.round(rect.width || 800));
    h = Math.max(200, Math.round(rect.height || 500));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  function actInfo() {
    const idx = snap && Number.isFinite(snap.act) ? snap.act : 0;
    return acts[idx] || ACT_META_FALLBACK[idx] || ACT_META_FALLBACK[0];
  }
  function propColor(prop) {
    return (PROP_FALLBACK[prop] && PROP_FALLBACK[prop].color) || '#ffd27a';
  }
  function render(dtMs) {
    if (destroyed || !g) return;
    time += Math.max(0, Math.min(60, Number(dtMs) || 16)) / 1000;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) resize();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const act = actInfo();
    const pal = palettes[act.theme] || palettes.shop;
    const bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, pal.sky[0]);
    bg.addColorStop(0.62, pal.sky[1]);
    bg.addColorStop(1, pal.sky[2]);
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    // 星点
    for (let i = 0; i < 46; i += 1) {
      const x = ((i * 211.7 + 37) % 1000) / 1000 * w;
      const y = ((i * 97.3 + 11) % 1000) / 1000 * h * 0.55;
      g.globalAlpha = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(time * 1.4 + i));
      g.fillStyle = i % 5 === 0 ? '#ffd27a' : '#fff7ea';
      g.fillRect(x, y, 1.8, 1.8);
    }
    g.globalAlpha = 1;
    if (!snap) {
      g.fillStyle = 'rgba(255,244,230,0.82)';
      g.font = '800 22px "Microsoft YaHei UI", sans-serif';
      g.textAlign = 'center';
      g.fillText('正在点亮借物铺…', w / 2, h / 2);
      return;
    }
    const bounds = act.bounds || { xMin: -3, xMax: 60, zMin: -8, zMax: 8, killY: -6 };
    let topY = 10;
    for (const p of act.platforms || []) topY = Math.max(topY, (Number(p.y) || 0) + (Number(p.h) || 1) / 2 + 4);
    const xMin = (Number(bounds.xMin) || 0) - 2;
    const xMax = (Number(bounds.xMax) || 60) + 2;
    const yMin = (Number(bounds.killY) || -6) - 1;
    const yMax = topY + 3;
    const scale = Math.min(w / (xMax - xMin), h / (yMax - yMin));
    const ox = w / 2 - ((xMin + xMax) / 2) * scale;
    const oy = h / 2 + ((yMin + yMax) / 2) * scale;
    const sx = (x) => ox + Number(x || 0) * scale;
    const sy = (y) => oy - Number(y || 0) * scale;
    // 平台
    for (const p of act.platforms || []) {
      const px = sx(p.x);
      const py = sy((Number(p.y) || 0) + (Number(p.h) || 1) / 2);
      const pw = Math.max(4, (Number(p.w) || 1) * scale);
      const ph = Math.max(3, (Number(p.h) || 1) * scale);
      g.fillStyle = pal.ground;
      g.strokeStyle = 'rgba(255,255,255,0.12)';
      g.lineWidth = 1;
      g.beginPath();
      g.roundRect(px - pw / 2, py, pw, ph, Math.min(6, ph / 2));
      g.fill();
      g.stroke();
      if (p.kind !== 'minigame' || true) {
        g.fillStyle = pal.edge;
        g.globalAlpha = 0.7;
        g.fillRect(px - pw / 2 + 3, py, pw - 6, Math.max(1.5, 2));
        g.globalAlpha = 1;
      }
    }
    // 物性源
    for (const src of act.sources || []) {
      const c = propColor(src.prop);
      const px = sx(src.x);
      const py = sy(src.y);
      const r = Math.max(6, 0.34 * scale);
      g.save();
      g.globalAlpha = 0.86;
      g.shadowColor = c;
      g.shadowBlur = 14;
      g.fillStyle = c;
      g.beginPath();
      g.moveTo(px, py - r);
      g.lineTo(px + r, py);
      g.lineTo(px, py + r);
      g.lineTo(px - r, py);
      g.closePath();
      g.fill();
      g.restore();
    }
    // 接收器
    for (const r of snap.receivers || []) {
      const px = sx(r.x);
      const py = sy(r.y);
      const def = (act.receivers || []).find((x) => x.id === r.id) || {};
      const pw = Math.max(6, (Number(def.w) || 1) * scale);
      const ph = Math.max(6, (Number(def.h) || 1) * scale);
      const c = propColor(r.accepts || def.accepts);
      g.save();
      g.fillStyle = r.active ? c : '#2a2352';
      g.globalAlpha = r.active ? 0.85 : 0.8;
      if (r.active) {
        g.shadowColor = c;
        g.shadowBlur = 16;
      }
      g.beginPath();
      g.roundRect(px - pw / 2, py - ph / 2, pw, ph, Math.min(8, ph / 2));
      g.fill();
      g.restore();
      g.strokeStyle = c;
      g.globalAlpha = 0.75;
      g.lineWidth = 1.5;
      g.stroke();
      g.globalAlpha = 1;
    }
    // 星屑
    const collected = new Set(Array.isArray(snap.collected) ? snap.collected : []);
    for (const c of act.collectibles || []) {
      if (collected.has(c.id)) continue;
      const px = sx(c.x);
      const py = sy(c.y);
      const bob = Math.sin(time * 2.4 + (c.x || 0)) * 3;
      drawStar(g, px, py + bob, Math.max(4, 0.26 * scale), '#ffe08a', 0.9);
    }
    // 星门
    if (act.doors && act.doors[0]) {
      const d = act.doors[0];
      const px = sx(d.x);
      const py = sy(d.y);
      const r = Math.max(10, (Number(d.r) || 2.6) * scale * 0.72);
      const inside = snap.door && snap.door.inside ? snap.door.inside : [false, false];
      const pressed = snap.door && snap.door.pressed ? snap.door.pressed : [false, false];
      g.save();
      g.lineWidth = 4;
      g.strokeStyle = 'rgba(255,224,160,0.75)';
      g.shadowColor = '#ffd27a';
      g.shadowBlur = 14;
      g.beginPath();
      g.arc(px, py, r, Math.PI, 0);
      g.stroke();
      g.beginPath();
      g.moveTo(px - r, py);
      g.lineTo(px - r, py + r * 1.3);
      g.moveTo(px + r, py);
      g.lineTo(px + r, py + r * 1.3);
      g.stroke();
      g.restore();
      for (let i = 0; i < 2; i += 1) {
        if (!inside[i] && !pressed[i]) continue;
        g.fillStyle = i === 0 ? '#ff5c8a' : '#3ee6ff';
        g.globalAlpha = pressed[i] ? 1 : 0.55;
        g.beginPath();
        g.arc(px + (i === 0 ? -r * 0.42 : r * 0.42), py - r * 0.15, 4.5, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = 1;
      }
    }
    // 小游戏球与场地
    if (snap.mini && snap.mini.ball) {
      const bx = sx(snap.mini.ball.x);
      const by = sy(0.9);
      drawStar(g, bx, by, 0.62 * scale, '#ffe08a', 1);
    }
    // 玩家
    for (const p of snap.players || []) {
      const px = sx(p.x);
      const py = sy((Number(p.y) || 0) + 0.6);
      const r = Math.max(7, 0.36 * scale);
      const col = p.slot === 0 ? '#ff5c8a' : '#3ee6ff';
      g.save();
      if (p.respawning) g.globalAlpha = 0.35 + 0.3 * Math.sin(time * 14);
      g.shadowColor = col;
      g.shadowBlur = 16;
      g.fillStyle = col;
      g.beginPath();
      g.arc(px, py, r, 0, Math.PI * 2);
      g.fill();
      g.restore();
      g.fillStyle = '#fff7ee';
      g.beginPath();
      g.arc(px - r * 0.32, py - r * 0.18, r * 0.2, 0, Math.PI * 2);
      g.arc(px + r * 0.32, py - r * 0.18, r * 0.2, 0, Math.PI * 2);
      g.fill();
      if (p.effect && p.effect.prop) {
        g.strokeStyle = propColor(p.effect.prop);
        g.lineWidth = 3;
        g.globalAlpha = 0.85;
        g.beginPath();
        g.arc(px, py, r + 6 + Math.sin(time * 5) * 1.5, 0, Math.PI * 2);
        g.stroke();
        g.globalAlpha = 1;
      }
      g.font = '800 12px "Microsoft YaHei UI", sans-serif';
      g.textAlign = 'center';
      g.fillStyle = 'rgba(8,6,22,0.7)';
      const label = p.slot === 0 ? '小取' : '小予';
      const tw = g.measureText(label).width + 12;
      g.beginPath();
      g.roundRect(px - tw / 2, py - r - 26, tw, 18, 9);
      g.fill();
      g.fillStyle = '#fff7ee';
      g.fillText(label, px, py - r - 13);
    }
    // 角标：占位提示
    g.textAlign = 'left';
    g.font = '800 12px "Microsoft YaHei UI", sans-serif';
    g.fillStyle = 'rgba(8,6,22,0.62)';
    g.beginPath();
    g.roundRect(16, h - 42, 268, 26, 13);
    g.fill();
    g.fillStyle = 'rgba(255,232,180,0.9)';
    g.fillText('2D 占位视图 · 3D 渲染器就绪后自动切换', 28, h - 24);
  }
  function drawStar(g2, x, y, r, color, alpha) {
    g2.save();
    g2.globalAlpha = alpha;
    g2.fillStyle = color;
    g2.shadowColor = color;
    g2.shadowBlur = 10;
    g2.beginPath();
    for (let i = 0; i < 8; i += 1) {
      const a = -Math.PI / 2 + (i * Math.PI) / 4;
      const rr = i % 2 ? r * 0.42 : r;
      const px = x + Math.cos(a) * rr;
      const py = y + Math.sin(a) * rr;
      if (i === 0) g2.moveTo(px, py);
      else g2.lineTo(px, py);
    }
    g2.closePath();
    g2.fill();
    g2.restore();
  }
  const onResize = () => resize();
  window.addEventListener('resize', onResize);
  resize();
  return {
    isFallback: true,
    setSnapshot(next) {
      snap = next && typeof next === 'object' ? next : null;
    },
    onEvent() {},
    getCameraYaw() {
      return 0;
    },
    setCameraInput() {},
    render(dtMs) {
      try {
        render(dtMs);
      } catch {
        /* 占位视图渲染失败不影响模拟 */
      }
    },
    resize,
    destroy() {
      destroyed = true;
      window.removeEventListener('resize', onResize);
      try {
        canvas.remove();
      } catch {
        /* ignore */
      }
    },
  };
}

/* ========================================================================== */
/* 事件 → 音效 / 震动（audio.js 规范名；未知名字安全 no-op）                    */
/* ========================================================================== */

const SFX_BY_EVENT = {
  jump: ['jump', 0.5],
  bounce: ['bounce', 0.7],
  borrow: ['borrow', 0.74],
  'already-borrowed': ['borrow', 0.34],
  clear: ['recall', 0.6],
  apply: ['give', 0.74],
  fizzle: ['fizzle', 0.52],
  'receiver-done': ['star-lamp', 0.68],
  checkpoint: ['checkpoint', 0.62],
  star: ['stardust', 0.76],
  respawn: ['respawn', 0.58],
  'act-change': ['act-change', 0.8],
  'minigame-start': ['minigame-start', 0.82],
  'minigame-goal': ['goal', 0.85],
  'minigame-end': ['minigame-end', 0.72],
  'minigame-resume': ['ui-ready', 0.48],
  'ending-start': ['windmill', 0.85],
  complete: ['complete', 0.9],
  'effect-end': ['ui-close', 0.22],
  'ball-hit': ['ball-hit', 0.5],
};

const RUMBLE_BY_EVENT = {
  jump: null,
  land: 'land',
  bounce: 'bounce',
  borrow: 'borrow',
  'already-borrowed': 'borrow',
  clear: 'borrow',
  apply: 'apply',
  fizzle: 'fizzle',
  'receiver-done': 'apply',
  checkpoint: 'checkpoint',
  star: 'checkpoint',
  respawn: 'fail',
  'door-press': 'door',
  'act-change': 'door',
  'minigame-goal': 'goal',
  'minigame-end': 'goal',
  'ending-start': 'clear',
  complete: 'clear',
};

/* ========================================================================== */
/* 游戏控制器                                                                  */
/* ========================================================================== */

/**
 * @param {{
 *   mode: 'lan'|'local', mySlot: 0|1,
 *   input?: any, renderer?: any, audio?: any,
 *   sim?: any, session?: any, startAt?: number, serverNow?: () => number,
 *   players?: Array<{slot:number,name:string}>,
 *   hooks?: { onSnapshot?: Function, onEvent?: Function, onOver?: Function, onPrelude?: Function, onError?: Function },
 *   localPreludeMs?: number,
 * }} opts
 */
export function createGameController(opts = {}) {
  const mode = opts.mode === 'local' ? 'local' : 'lan';
  const isLocal = mode === 'local';
  const mySlot = opts.mySlot === 1 ? 1 : 0;
  const input = opts.input || null;
  const renderer = opts.renderer || null;
  const audio = opts.audio || null;
  const hooks = opts.hooks && typeof opts.hooks === 'object' ? opts.hooks : {};
  const sim = isLocal ? opts.sim || null : null;
  const session = isLocal ? null : opts.session || null;
  const players = Array.isArray(opts.players) && opts.players.length ? opts.players : DEFAULT_PLAYERS;
  const startAt = Number.isFinite(Number(opts.startAt)) ? Number(opts.startAt) : 0;
  const serverNow = typeof opts.serverNow === 'function' ? opts.serverNow : () => Date.now();
  const localPreludeMs = Math.max(600, Number.isFinite(Number(opts.localPreludeMs)) ? Number(opts.localPreludeMs) : 2700);
  // 测试模式/极低端设备可选：每 N 帧才真正提交一次 WebGL 画面，让逻辑/输入仍以接近 60Hz 运行。
  // 正常游玩 renderEvery=1，不改变任何玩法与画面；QA 用 ?test=1 的软渲染全流程可显著提速。
  const renderEvery = Math.max(1, Math.min(12, Math.floor(Number(opts.renderEvery) || 1)));
  let renderFrameNo = 0;
  function renderScene(dtMs) {
    if (!renderer || typeof renderer.render !== 'function') return;
    if (renderEvery > 1 && renderFrameNo++ % renderEvery !== 0) return;
    renderer.render(dtMs);
  }
  const activeSlots = isLocal ? [0, 1] : [mySlot];

  let destroyed = false;
  let raf = 0;
  let lastFrame = performance.now();
  let acc = 0;
  let latest = null;
  let ended = false;
  let started = false;
  let localStarted = false;
  let preludeT0 = 0;
  let preludeShown = null;
  let preludeDoneAt = 0;
  let lastPhase = null;
  let lastScene = '';
  let resumeGraceUntil = 0;
  let lastMoveKey = ['', ''];
  let lastMoveAt = [0, 0];
  let frameNo = 0;

  const sfx = (name, gain = 1, extra = null) => {
    if (!audio || typeof audio.sfx !== 'function') return;
    try {
      audio.sfx(name, { gain, ...(extra || {}) });
    } catch {
      /* ignore */
    }
  };
  const call = (name, ...args) => {
    const fn = hooks[name];
    if (typeof fn !== 'function') return;
    try {
      fn(...args);
    } catch (err) {
      console.warn(`[adventure-game] hooks.${name} 出错:`, err && err.message ? err.message : err);
    }
  };
  const clone = (v) => {
    try {
      return JSON.parse(JSON.stringify(v));
    } catch {
      return null;
    }
  };

  const actMeta = (snap) => {
    if (!snap) return ACT_META_FALLBACK[0];
    const idx = Number.isFinite(Number(snap.act)) ? Number(snap.act) : 0;
    return ACT_META_FALLBACK[idx] || ACT_META_FALLBACK[0];
  };

  function sceneFor(snapshot) {
    if (!snapshot) return '';
    if (snapshot.phase === 'ending' || snapshot.phase === 'complete') return 'ending';
    if ((snapshot.mini && snapshot.mini.active) || snapshot.phase === 'minigame') return 'minigame';
    const theme = snapshot.theme;
    if (theme === 'shop' || theme === 'market' || theme === 'tower') return theme;
    const act = Number(snapshot.act) || 0;
    return ['shop', 'market', 'tower'][act] || 'shop';
  }

  function applySnapshot(next, { fromTick = false } = {}) {
    if (!next || typeof next !== 'object') return;
    const prev = latest;
    latest = next;
    // 从暂停恢复后给一点输入宽限，避免菜单确认键误触跳跃
    if (prev && prev.phase === 'paused' && next.phase !== 'paused') {
      resumeGraceUntil = performance.now() + 180;
    }
    if (next.phase === 'paused' && prev && prev.phase !== 'paused') {
      sfx('ui-pause', 0.5);
    } else if (prev && prev.phase === 'paused' && next.phase !== 'paused') {
      sfx('ui-resume', 0.46);
    }
    lastPhase = next.phase;
    const sc = sceneFor(next);
    if (sc && sc !== lastScene) {
      lastScene = sc;
      try {
        audio?.setScene?.(sc);
      } catch {
        /* ignore */
      }
    }
    try {
      renderer?.setSnapshot?.(next);
    } catch (err) {
      if (!applySnapshot.warned) {
        applySnapshot.warned = true;
        console.warn('[adventure-game] renderer.setSnapshot 出错:', err && err.message ? err.message : err);
      }
    }
    call('onSnapshot', next, { fromTick });
  }

  function rumbleEvent(evt) {
    const preset = RUMBLE_BY_EVENT[evt.type];
    if (!preset || !input) return;
    if (typeof input.rumblePreset !== 'function' && typeof input.rumble !== 'function') return;
    let slot = evt.slot === 0 || evt.slot === 1 ? evt.slot : evt.targetSlot === 0 || evt.targetSlot === 1 ? evt.targetSlot : null;
    const targets = [];
    if (isLocal) {
      if (slot !== null) targets.push(slot);
      else targets.push(0, 1);
    } else {
      if (slot === null || slot === mySlot) targets.push(mySlot);
    }
    for (const s of targets) {
      try {
        if (typeof input.rumblePreset === 'function') input.rumblePreset(s, preset);
        else if (typeof input.rumble === 'function') input.rumble(s, { strong: 0.2, weak: 0.2, ms: 60 });
      } catch {
        /* ignore */
      }
    }
  }

  function processEvent(evt) {
    if (!evt || typeof evt !== 'object' || typeof evt.type !== 'string') return;
    const type = evt.type;
    // 音效（UI 类的 pause/resume/quit 由壳层按钮或快照变化播；这里只处理玩法事件）
    if (type === 'land') {
      const v = Math.abs(Number(evt.vy) || 0);
      if (v > 0.6) sfx(v > 5.2 ? 'land' : 'land-soft', v > 5.2 ? 0.6 : 0.42);
    } else if (type === 'door-press') {
      if (evt.pressed) sfx(evt.both ? 'star-gate' : 'door-press', evt.both ? 0.8 : 0.45);
    } else if (type === 'jump') {
      sfx(Number(evt.vy) < -10 ? 'jump-big' : 'jump', 0.42);
    } else {
      const mapped = SFX_BY_EVENT[type];
      if (mapped) sfx(mapped[0], mapped[1]);
    }
    rumbleEvent(evt);
    call('onEvent', evt);
  }

  /* ------------------------------ 输入读取 ------------------------------ */

  function readGameplay(slot) {
    if (!input || typeof input.getGameplay !== 'function') return null;
    try {
      return input.getGameplay(slot);
    } catch {
      return null;
    }
  }

  function round4(v) {
    return Math.round(v * 10000) / 10000;
  }

  function applyWorldMove(slot, g, nowPerf) {
    const yaw = renderer && typeof renderer.getCameraYaw === 'function' ? Number(renderer.getCameraYaw(slot)) || 0 : 0;
    let mx = Number.isFinite(Number(g.moveX)) ? Number(g.moveX) : 0;
    let my = Number.isFinite(Number(g.moveY)) ? Number(g.moveY) : 0;
    if (mx < -1) mx = -1;
    else if (mx > 1) mx = 1;
    if (my < -1) my = -1;
    else if (my > 1) my = 1;
    const len = Math.hypot(mx, my);
    if (len > 1) {
      mx /= len;
      my /= len;
    }
    const wx = Math.cos(yaw) * my - Math.sin(yaw) * mx;
    const wz = Math.sin(yaw) * my + Math.cos(yaw) * mx;
    const key = `${wx.toFixed(3)},${wz.toFixed(3)}`;
    if (key !== lastMoveKey[slot] || nowPerf - lastMoveAt[slot] > 90) {
      lastMoveKey[slot] = key;
      lastMoveAt[slot] = nowPerf;
      sendInput(slot, { type: 'move', x: round4(wx), z: round4(wz) });
    }
  }

  function sendInput(slot, payload) {
    if (!payload || typeof payload !== 'object') return;
    if (isLocal) {
      try {
        sim.input(slot === 1 ? 1 : 0, payload);
      } catch {
        /* ignore */
      }
    } else if (session && typeof session.sendInput === 'function') {
      session.sendInput(payload);
    }
  }

  function feedInputs(nowPerf, allow) {
    // 相机（即使不允许玩法输入，也把摇杆镜头清零 / 继续驱动，避免残留转动）
    for (const slot of activeSlots) {
      const g = readGameplay(slot);
      if (renderer && typeof renderer.setCameraInput === 'function') {
        try {
          renderer.setCameraInput(slot, {
            x: g ? Math.max(-1, Math.min(1, Number(g.cameraX) || 0)) : 0,
            y: g ? Math.max(-1, Math.min(1, Number(g.cameraY) || 0)) : 0,
            reset: Boolean(g && g.cameraResetPressed),
          });
        } catch {
          /* ignore */
        }
      }
      if (!g || !allow) continue;
      // 移动（世界方向，按各自镜头 yaw 换算）
      applyWorldMove(slot, g, nowPerf);
      // 跳跃（按下 / 松开边沿；sim 支持按住跳得更高）
      if (g.jumpPressed) sendInput(slot, { type: 'jump' });
      if (g.jumpReleased) sendInput(slot, { type: 'jump-release' });
      // 借 / 予（小予 L1+□ 强制给自己）
      if (g.selfAbilityPressed) sendInput(slot, { type: 'ability', self: true });
      else if (g.abilityPressed) sendInput(slot, { type: 'ability', self: Boolean(g.selfModifier) });
      // 切换物性（小予）
      if (g.cyclePressed) sendInput(slot, { type: 'cycle' });
      // 互动 / 一起推门
      if (g.interactPressed) sendInput(slot, { type: 'interact' });
      // 暂停（任意一人；暂停后由 nav 接管 Options）
      if (g.pausePressed && nowPerf >= resumeGraceUntil) {
        sendInput(slot, { type: 'pause-toggle' });
      }
    }
  }

  function gameplayAllowed(nowPerf) {
    if (ended || destroyed) return false;
    if (input && typeof input.isGameplayEnabled === 'function' && !input.isGameplayEnabled()) return false;
    if (isLocal) {
      if (!localStarted || !latest) return false;
      const ph = latest.phase;
      return ph === 'playing' || ph === 'minigame';
    }
    if (serverNow() < startAt + 30) return false;
    if (!latest) return true; // 开局第一帧快照还没到：可以开始发输入（sim 会忽略不合时机的）
    const ph = latest.phase;
    return ph === 'playing' || ph === 'minigame';
  }

  /* ------------------------------ 本地循环 ------------------------------ */

  function tickLocal(nowPerf, dtMs) {
    if (!localStarted || ended || !sim) return;
    acc += dtMs;
    let steps = 0;
    while (acc + 0.01 >= STEP_MS && steps < 6 && !ended) {
      acc -= STEP_MS;
      steps += 1;
      try {
        sim.tick(STEP_MS);
      } catch (err) {
        ended = true;
        call('onError', err && err.message ? err.message : '模拟出错');
        return;
      }
      let evs = [];
      try {
        evs = sim.events() || [];
      } catch {
        evs = [];
      }
      for (const evt of evs) processEvent(evt);
      let res = null;
      try {
        res = sim.result();
      } catch {
        res = null;
      }
      if (res) {
        ended = true;
        let finalSnap = null;
        try {
          finalSnap = sim.snapshot();
        } catch {
          finalSnap = latest;
        }
        if (finalSnap) applySnapshot(finalSnap, { fromTick: true });
        call('onOver', res);
        return;
      }
    }
    if (acc > STEP_MS * 6) acc = 0;
    let next = null;
    try {
      next = sim.snapshot();
    } catch {
      next = null;
    }
    if (next) applySnapshot(next, { fromTick: true });
    else if (latest) call('onSnapshot', latest, { fromTick: true });
  }

  function runPrelude(nowPerf) {
    if (preludeDoneAt && nowPerf - preludeDoneAt >= 0) {
      if (preludeShown !== null) {
        preludeShown = null;
        call('onPrelude', null);
      }
      if (nowPerf - preludeDoneAt > 480) {
        preludeDoneAt = 0;
        if (!ended) call('onSnapshot', latest, { fromTick: true });
      }
      return;
    }
    const t = nowPerf - preludeT0;
    if (t < 0) return;
    let stage;
    if (t < localPreludeMs - 1800) stage = '3';
    else if (t < localPreludeMs - 900) stage = '2';
    else if (t < localPreludeMs) stage = '1';
    else stage = 'go';
    if (stage !== preludeShown) {
      preludeShown = stage;
      const meta = actMeta(latest || { act: 0 });
      call('onPrelude', {
        count: stage === 'go' ? '出发!' : stage,
        go: stage === 'go',
        actNo: meta.no,
        actTitle: latest && latest.actName ? latest.actName : meta.title,
        en: meta.en,
      });
      sfx(stage === 'go' ? 'go' : 'countdown', 0.55);
    }
    if (t >= localPreludeMs) {
      if (!localStarted) {
        localStarted = true;
        // 立即收起预卷遮罩并开始对局；preludeDoneAt 回拨 480ms 以跳过帧循环里的开局冻结
        preludeDoneAt = nowPerf - 480;
        lastFrame = nowPerf;
        acc = 0;
        resumeGraceUntil = nowPerf + 200;
        if (preludeShown !== null) {
          preludeShown = null;
          call('onPrelude', null);
        }
      }
    }
  }

  /* ------------------------------ 帧循环 ------------------------------ */

  function frame(nowPerf) {
    if (destroyed) return;
    raf = requestAnimationFrame(frame);
    frameNo += 1;
    let dt = nowPerf - lastFrame;
    lastFrame = nowPerf;
    if (!(dt > 0)) dt = 16.7;
    if (dt > 60) dt = 60;
    try {
      if (isLocal) {
        if (!started) {
          renderScene(dt);
          return;
        }
        if (!localStarted) {
          runPrelude(nowPerf);
          // 预卷期间不喂玩法输入；只把镜头清零
          if (input && typeof input.getGameplay === 'function') {
            /* 不读取边沿（预卷期间按键不应带入对局） */
          }
          renderScene(dt);
          return;
        }
        const allow = gameplayAllowed(nowPerf);
        if (allow) feedInputs(nowPerf, true);
        const tickDt = preludeDoneAt && nowPerf - preludeDoneAt < 480 ? 0 : dt;
        if (tickDt > 0) tickLocal(nowPerf, tickDt);
        renderScene(dt);
        // 结束/暂停时也让 HUD 有一次最新状态（onSnapshot 在 tickLocal 中已调用）
      } else {
        const allow = gameplayAllowed(nowPerf);
        feedInputs(nowPerf, allow);
        renderScene(dt);
      }
    } catch (err) {
      if (!frame.warned) {
        frame.warned = true;
        console.warn('[adventure-game] 帧循环出错:', err && err.stack ? err.stack : err);
      }
    }
  }

  /* ------------------------------ 生命周期 ------------------------------ */

  function start() {
    if (started || destroyed) return;
    started = true;
    lastFrame = performance.now();
    // 本地：先给渲染器初始快照，进入 3-2-1 预卷
    if (isLocal) {
      if (!sim) {
        call('onError', '本地模拟未创建');
        return;
      }
      try {
        applySnapshot(sim.snapshot());
      } catch (err) {
        call('onError', err && err.message ? err.message : '读取初始快照失败');
        return;
      }
      preludeT0 = performance.now() + 120;
      preludeShown = null;
      preludeDoneAt = 0;
      localStarted = false;
      lastScene = '';
      const sc = sceneFor(latest);
      if (sc) {
        lastScene = sc;
        try {
          audio?.setScene?.(sc);
        } catch {
          /* ignore */
        }
      }
    } else {
      lastScene = '';
    }
    raf = requestAnimationFrame(frame);
  }

  function handleState(snapshot) {
    if (destroyed || isLocal) return;
    if (!snapshot || typeof snapshot !== 'object') return;
    applySnapshot(snapshot);
  }

  function handleEvent(evt) {
    if (destroyed) return;
    processEvent(evt);
  }

  function handleOver() {
    ended = true;
  }

  /** 暂停菜单按钮 / HUD 暂停按钮：resume | restart-act | quit | pause-toggle */
  function sendAction(type) {
    if (destroyed || typeof type !== 'string') return false;
    if (ended) return false;
    if (isLocal) {
      try {
        sim.input(0, { type });
        return true;
      } catch {
        return false;
      }
    }
    if (session && typeof session.sendInput === 'function') {
      session.sendInput({ type });
      return true;
    }
    return false;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (raf) {
      try {
        cancelAnimationFrame(raf);
      } catch {
        /* ignore */
      }
    }
    raf = 0;
    try {
      renderer?.destroy?.();
    } catch {
      /* ignore */
    }
    if (audio) {
      try {
        if (typeof audio.stopAllSfx === 'function') audio.stopAllSfx();
      } catch {
        /* ignore */
      }
    }
  }

  return {
    start,
    handleState,
    handleEvent,
    handleOver,
    sendAction,
    getSnapshot: () => latest,
    getMode: () => mode,
    isLocal: () => isLocal,
    isEnded: () => ended,
    isStarted: () => started,
    isLocalStarted: () => localStarted,
    getStartAt: () => startAt,
    destroy,
  };
}

/* 测试/调试用：把当前快照的可读摘要（只读） */
export function summarizeSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return null;
  return {
    phase: snap.phase,
    act: snap.act,
    actName: snap.actName,
    t: snap.t,
    stars: snap.stars,
    starsTotal: snap.starsTotal,
    bag: Array.isArray(snap.bag) ? snap.bag.slice() : [],
    selected: snap.selected,
    players: (snap.players || []).map((p) => ({ slot: p.slot, x: p.x, y: p.y, z: p.z, respawning: p.respawning })),
  };
}

export default { createGameController, createAdventureRenderer, resolveQuality, importAdventureModule, loadRendererModule, STEP_MS };
