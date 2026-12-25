/* ============================================================================
 * 万物皆可借 / BORROWED WONDERS — 冒险音频引擎（自包含 WebAudio，无外部资源）
 * ----------------------------------------------------------------------------
 * 入口：import { createAdventureAudio } from '/adventure/audio.js'
 *       const audio = createAdventureAudio();
 *   - 也提供默认单例：import audio from '/adventure/audio.js'（懒创建，首次调用方法时创建）
 *
 * API（与 docs/ADVENTURE_BRIEF.md §7 对齐）：
 *   unlock()                    首次用户手势解锁；幂等；返回 Promise<AudioContext|null>
 *   setMuted(bool)              静音（持久化到 localStorage['borrowed-wonders:muted']；初始读 duo-arcade:muted）
 *   isMuted() / toggleMuted()
 *   setScene(name, opts?)       'hub'|'shop'|'market'|'tower'|'minigame'|'ending'|'silent'；带淡入淡出
 *   sfx(name, opts?)            opts: { gain?: 1, rate?: 1, pan?: -1..1, delay?: 秒 }；未知名字安全 no-op
 *   destroy()                   停掉调度、释放节点、关闭 AudioContext、移除监听
 * 额外便利（非契约，供壳层/QA）：
 *   audio.ctx / audio.ready / audio.getScene() / audio.getState()
 *   audio.listScenes() / audio.listSfx() / audio.getTrackInfo(scene?) / audio.version
 *   renderAdventureOffline({ kind:'scene'|'sfx', name, seconds?, sampleRate?, gain?, rate? })
 *       用 OfflineAudioContext 离线渲染（QA 测峰值/频段/削波，不发声）
 *
 * 设计：
 *   - 6 首场景 BGM 全部纯代码实时合成 + 前瞻调度（setInterval 80ms，提前 0.5s 排程）：
 *       hub      标题/大厅    「借一点星光」     D 大调 84 BPM  八音盒 + 暖 pad + lofi 鼓
 *       shop     借物铺       「打烊后的八音盒」  G 大调 88 BPM  lofi 电钢 + 八音盒 + 雨声
 *       market   浮空夜市     「灯笼与棉花糖」    A 大调 104 BPM 弹跳贝斯 + 马林巴 + 蒸汽波电钢
 *       tower    星光钟楼     「齿轮与星图」      E 小调 76 BPM 钟声 + 合成器琶音 + 风
 *       minigame 星光弹弹球   「弹弹王进行曲」    A 大调 140 BPM 夜市动机变奏 + 四拍鼓
 *       ending   终章/结算    「星光重聚」        D 大调 84 BPM 弦乐 + 合唱感 pad + hub 主题再现
 *   - 49 个 SFX 预设（UI/移动/物性/世界/小游戏/终章），别名表兼容常见叫法；全部可重复调用。
 *   - 主链路：各 bus → masterIn → master(静音/总音量) → 压缩 → 软限幅 → destination；
 *     静态软限幅曲线封顶，任何叠加都不硬削波；音乐/SFX 分 bus，SFX 始终压过音乐。
 *   - 自动播放策略：首次可信手势（pointerdown/touchstart/keydown/click 捕获阶段）自动解锁；
 *     壳层显式调用 unlock() 同样有效；解锁前 setScene 会记住期望场景，解锁后自动开始。
 *   - 静音：停音乐（记住期望场景与进度入口）、master 渐变到 0、sfx no-op；解除后自动续上场景。
 *   - 页面隐藏：暂停调度并淡出音乐（页面回到前台后从当前场景开头淡入）；隐藏期间 sfx no-op。
 *   - 所有音频操作 try/catch 包裹；无 AudioContext 时所有方法安全降级，绝不抛到壳层。
 *
 * 资产：无（纯合成，代码即资源；不需要 public/audio/games/borrowed-wonders/**）
 * 文档：docs/adventure/AUDIO.md
 * ========================================================================== */

const VERSION = '1.0.0';
const HAS_DOM = typeof window !== 'undefined' && typeof document !== 'undefined';
const HAS_LOCALSTORAGE = (() => {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch (_) {
    return false;
  }
})();

const STORAGE_KEY = 'borrowed-wonders:muted';
const LEGACY_MUTE_KEYS = ['duo-arcade:muted', 'duo-arcade-muted', 'duoArcadeMuted'];

const EPS = 0.0001;
const MASTER_LEVEL = 0.9;
const MUSIC_BUS_LEVEL = 0.62;
const SFX_BUS_LEVEL = 0.94;
const LOOKAHEAD_SEC = 0.55;
const SCHED_INTERVAL_MS = 80;
const DEFAULT_FADE_IN = 1.0;
const DEFAULT_FADE_OUT = 0.7;
const RETIRED_GRACE_MS = 4000;

const SCENE_NAMES = ['hub', 'shop', 'market', 'tower', 'minigame', 'ending', 'silent'];

/* 场景别名（壳层/渲染器可能用的叫法） */
const SCENE_ALIASES = {
  hub: 'hub', title: 'hub', 'title-screen': 'hub', lobby: 'hub', home: 'hub', menu: 'hub', main: 'hub', entry: 'hub',
  shop: 'shop', store: 'shop', 'borrow-shop': 'shop', 'borrow-shop-after-hours': 'shop', act1: 'shop', 'act-1': 'shop', act_1: 'shop', chapter1: 'shop', 'chapter-1': 'shop', library: 'shop',
  market: 'market', 'night-market': 'market', nightmarket: 'market', bazaar: 'market', festival: 'market', act2: 'market', 'act-2': 'market', act_2: 'market', chapter2: 'market', 'chapter-2': 'market',
  tower: 'tower', 'clock-tower': 'tower', clocktower: 'tower', clock: 'tower', act3: 'tower', 'act-3': 'tower', act_3: 'tower', chapter3: 'tower', 'chapter-3': 'tower',
  minigame: 'minigame', 'mini-game': 'minigame', mini: 'minigame', ball: 'minigame', 'star-ball': 'minigame', 'bounce-ball': 'minigame', pong: 'minigame', 'ball-game': 'minigame', 'minigame-ball': 'minigame',
  ending: 'ending', finale: 'ending', 'ending-scene': 'ending', credits: 'ending', results: 'ending', complete: 'ending', 'chapter-complete': 'ending', victory: 'ending',
  silent: 'silent', none: 'silent', off: 'silent', stop: 'silent', muted: 'silent', quiet: 'silent',
};

/* 轻量工具 */
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const numOr = (v, fb) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
function isHidden() {
  try {
    return HAS_DOM && document.visibilityState === 'hidden';
  } catch (_) {
    return false;
  }
}
function isIosLike() {
  try {
    return HAS_DOM && /iP(hone|ad|od)|Macintosh/.test(navigator.userAgent || '') && 'ontouchend' in document;
  } catch (_) {
    return false;
  }
}

function readStoredMute() {
  if (!HAS_LOCALSTORAGE) return false;
  try {
    const own = localStorage.getItem(STORAGE_KEY);
    if (own === '1' || own === 'true') return true;
    if (own === '0' || own === 'false') return false;
    for (const key of LEGACY_MUTE_KEYS) {
      const v = localStorage.getItem(key);
      if (v === '1' || v === 'true') return true;
      if (v === '0' || v === 'false') return false;
    }
  } catch (_) {
    /* 隐私模式 / 存储被禁：退回内存状态 */
  }
  return false;
}
function persistMuted(value) {
  if (!HAS_LOCALSTORAGE) return;
  try {
    localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
  } catch (_) {
    /* ignore */
  }
}

/* 音名 → 频率（A4 = 440）；支持数字直接作为频率 */
const NOTE_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const noteCache = new Map();
function noteFreq(name) {
  if (typeof name === 'number' && Number.isFinite(name)) return name;
  const key = String(name);
  const cached = noteCache.get(key);
  if (cached != null) return cached;
  const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(key.trim());
  if (!m) {
    noteCache.set(key, 440);
    return 440;
  }
  const pc = NOTE_PC[m[1].toUpperCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  const midi = (Number(m[3]) + 1) * 12 + pc;
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  noteCache.set(key, f);
  return f;
}
function up(notes, semis = 12) {
  const mul = Math.pow(2, semis / 12);
  return notes.map((n) => noteFreq(n) * mul);
}

/* ============================================================================
 * 合成原语（全部基于传入 core 的 ctx；干声进 bus.dry，混响送出进 bus.wet）
 * ========================================================================== */

const driveCurveCache = new Map();
function driveCurve(amount) {
  const k = clamp(Math.round(amount * 2) / 2, 0.5, 14);
  let curve = driveCurveCache.get(k);
  if (!curve) {
    const n = 1025;
    curve = new Float32Array(n);
    const norm = Math.tanh(k);
    for (let i = 0; i < n; i += 1) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(k * x) / norm;
    }
    driveCurveCache.set(k, curve);
  }
  return curve;
}
let softClipCache = null;
function softClipCurve() {
  if (softClipCache) return softClipCache;
  const n = 4097;
  const curve = new Float32Array(n);
  const lin = 0.72;
  const range = 1 - lin;
  for (let i = 0; i < n; i += 1) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    const y = a <= lin ? a : lin + range * Math.tanh((a - lin) / range);
    curve[i] = x < 0 ? -y : y;
  }
  softClipCache = curve;
  return curve;
}

/**
 * 把节点接到总线：干声 → bus.dry；湿声（wet>0）→ 增益 → bus.wet。
 * bus = { dry, wet, wetScale }；音乐湿声的 wetScale=1，SFX 的 wetScale=本次总增益。
 */
function emit(core, node, bus, wet = 0, pan = 0) {
  const ctx = core.ctx;
  let tail = node;
  if (pan && typeof ctx.createStereoPanner === 'function') {
    try {
      const p = ctx.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      tail.connect(p);
      tail = p;
    } catch (_) {
      /* ignore */
    }
  }
  try {
    tail.connect(bus.dry);
  } catch (_) {
    /* ignore */
  }
  if (wet > 0 && bus.wet) {
    try {
      const w = ctx.createGain();
      w.gain.value = wet * (bus.wetScale == null ? 1 : bus.wetScale);
      tail.connect(w);
      w.connect(bus.wet);
    } catch (_) {
      /* ignore */
    }
  }
}

/** 单音振荡器（可滑音 / 低通 / 高通 / 驱动）。指数衰减或 hold+release。 */
function pluck(core, t, o, bus) {
  const ctx = core.ctx;
  const attack = Math.max(0.0008, o.attack == null ? 0.004 : o.attack);
  const peak = Math.max(0.0004, o.gain == null ? 0.1 : o.gain);
  const hasHold = o.hold != null;
  const dur = Math.max(0.02, o.dur == null ? 0.2 : o.dur);
  const rel = Math.max(0.012, o.release == null ? 0.06 : o.release);
  const endT = hasHold ? t + attack + Math.max(0, o.hold) + rel : t + Math.max(dur, attack + 0.012);

  const osc = ctx.createOscillator();
  osc.type = o.type || 'sine';
  const f = Math.max(8, o.f == null ? 440 : o.f);
  osc.frequency.setValueAtTime(f, t);
  if (o.f1 != null && o.f1 > 0) {
    const gd = o.glide == null ? endT - t : o.glide;
    osc.frequency.exponentialRampToValueAtTime(Math.max(8, o.f1), t + Math.max(0.012, gd));
  }
  if (o.detune) osc.detune.setValueAtTime(o.detune, t);

  let node = osc;
  if (o.lowpass) {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.max(30, o.lowpass), t);
    if (o.lpF1) lp.frequency.exponentialRampToValueAtTime(Math.max(30, o.lpF1), t + Math.max(0.012, o.lpDur == null ? endT - t : o.lpDur));
    lp.Q.value = o.q == null ? 0.7 : o.q;
    node.connect(lp);
    node = lp;
  }
  if (o.highpass) {
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(Math.max(20, o.highpass), t);
    hp.Q.value = o.hq == null ? 0.7 : o.hq;
    node.connect(hp);
    node = hp;
  }
  if (o.drive) {
    const ws = ctx.createWaveShaper();
    ws.curve = driveCurve(o.drive).slice();
    ws.oversample = 'none';
    node.connect(ws);
    node = ws;
  }
  const g = ctx.createGain();
  g.gain.setValueAtTime(EPS, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  if (hasHold) {
    g.gain.setValueAtTime(peak, t + attack + o.hold);
    g.gain.exponentialRampToValueAtTime(EPS, t + attack + o.hold + rel);
  } else {
    g.gain.exponentialRampToValueAtTime(EPS, endT);
  }
  node.connect(g);
  emit(core, g, bus, o.wet == null ? 0 : o.wet, o.pan == null ? 0 : o.pan);
  osc.start(t);
  osc.stop(endT + 0.05);
}

/** 噪声层（白/粉），可带滤波扫频、高通、驱动。噪声启动对齐到 128 采样量子边界，避免单采样尖峰。 */
function noiseHit(core, t, o, bus) {
  const ctx = core.ctx;
  try {
    const sr = ctx.sampleRate || 48000;
    t = Math.ceil((t * sr) / 128 - 1e-9) * 128 / sr;
  } catch (_) {
    /* ignore */
  }
  const attack = Math.max(0.0006, o.attack == null ? 0.002 : o.attack);
  const peak = Math.max(0.0004, o.gain == null ? 0.1 : o.gain);
  const hasHold = o.hold != null;
  const dur = Math.max(0.015, o.dur == null ? 0.12 : o.dur);
  const rel = Math.max(0.015, o.release == null ? 0.06 : o.release);
  const endT = hasHold ? t + attack + Math.max(0, o.hold) + rel : t + Math.max(dur, attack + 0.01);

  const src = ctx.createBufferSource();
  src.buffer = o.pink ? core.pink : core.white;
  src.loop = true;
  const bufDur = src.buffer.duration || 2;
  const span = Math.min(bufDur - 0.05, endT - t + 0.12);
  const off = Math.max(0, Math.random() * Math.max(0.001, bufDur - span));
  let node = src;
  if (o.type !== 'none') {
    const bq = ctx.createBiquadFilter();
    bq.type = o.type || 'bandpass';
    bq.frequency.setValueAtTime(Math.max(20, o.f == null ? 1200 : o.f), t);
    if (o.f1 != null) {
      const sw = o.sweep == null ? endT - t : o.sweep;
      bq.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + Math.max(0.012, sw));
    }
    bq.Q.value = o.q == null ? 0.9 : o.q;
    src.connect(bq);
    node = bq;
  }
  if (o.hp) {
    const h = ctx.createBiquadFilter();
    h.type = 'highpass';
    h.frequency.setValueAtTime(Math.max(20, o.hp), t);
    h.Q.value = 0.7;
    node.connect(h);
    node = h;
  }
  if (o.drive) {
    const ws = ctx.createWaveShaper();
    ws.curve = driveCurve(o.drive).slice();
    ws.oversample = 'none';
    node.connect(ws);
    node = ws;
  }
  const g = ctx.createGain();
  g.gain.setValueAtTime(EPS, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  if (hasHold) {
    g.gain.setValueAtTime(peak, t + attack + o.hold);
    g.gain.exponentialRampToValueAtTime(EPS, t + attack + o.hold + rel);
  } else {
    g.gain.exponentialRampToValueAtTime(EPS, endT);
  }
  node.connect(g);
  emit(core, g, bus, o.wet == null ? 0 : o.wet, o.pan == null ? 0 : o.pan);
  src.start(t, off);
  src.stop(endT + 0.08);
}

/** 低频冲击（正弦下滑 + 可选驱动）。 */
function thump(core, t, o, bus) {
  const ctx = core.ctx;
  const attack = Math.max(0.001, o.attack == null ? 0.003 : o.attack);
  const peak = Math.max(0.001, o.gain == null ? 0.4 : o.gain);
  const dur = Math.max(0.05, o.dur == null ? 0.28 : o.dur);
  const endT = t + dur;
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(Math.max(16, o.f0 == null ? 170 : o.f0), t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(14, o.f1 == null ? 45 : o.f1), t + Math.max(0.02, o.glide == null ? dur * 0.55 : o.glide));
  let node = osc;
  if (o.drive) {
    const ws = ctx.createWaveShaper();
    ws.curve = driveCurve(o.drive).slice();
    ws.oversample = 'none';
    osc.connect(ws);
    node = ws;
  }
  const g = ctx.createGain();
  g.gain.setValueAtTime(EPS, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(EPS, endT);
  node.connect(g);
  emit(core, g, bus, o.wet == null ? 0 : o.wet, o.pan == null ? 0 : o.pan);
  osc.start(t);
  osc.stop(endT + 0.06);
}

/** FM 钟 / 铃音：载波 + 指数衰减的调制深度；可叠泛音 (harm)。 */
function fmBell(core, t, o, bus) {
  const ctx = core.ctx;
  const attack = Math.max(0.001, o.attack == null ? 0.004 : o.attack);
  const peak = Math.max(0.0004, o.gain == null ? 0.1 : o.gain);
  const dur = Math.max(0.05, o.dur == null ? 0.4 : o.dur);
  const f = Math.max(40, o.f == null ? 880 : o.f);
  const ratio = o.ratio == null ? 2 : o.ratio;
  const index = o.index == null ? 1.2 : o.index;
  const endT = t + dur;

  const carrier = ctx.createOscillator();
  carrier.type = 'sine';
  carrier.frequency.setValueAtTime(f, t);
  if (o.f1 != null && o.f1 > 0) carrier.frequency.exponentialRampToValueAtTime(Math.max(30, o.f1), t + dur);

  const mod = ctx.createOscillator();
  mod.type = 'sine';
  mod.frequency.setValueAtTime(f * ratio, t);
  const modGain = ctx.createGain();
  modGain.gain.setValueAtTime(Math.max(0.01, f * index), t);
  modGain.gain.exponentialRampToValueAtTime(Math.max(0.005, f * index * 0.05), t + dur * 0.72);
  mod.connect(modGain);
  modGain.connect(carrier.frequency);

  const g = ctx.createGain();
  g.gain.setValueAtTime(EPS, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(EPS, endT);
  carrier.connect(g);
  emit(core, g, bus, o.wet == null ? 0 : o.wet, o.pan == null ? 0 : o.pan);

  carrier.start(t);
  carrier.stop(endT + 0.05);
  mod.start(t);
  mod.stop(endT + 0.05);

  if (o.harm) {
    const h = ctx.createOscillator();
    h.type = 'sine';
    h.frequency.setValueAtTime(Math.max(30, f * o.harm), t);
    const hg = ctx.createGain();
    const hp = Math.max(0.0003, peak * (o.harmGain == null ? 0.3 : o.harmGain));
    hg.gain.setValueAtTime(EPS, t);
    hg.gain.exponentialRampToValueAtTime(hp, t + attack * 1.4);
    hg.gain.exponentialRampToValueAtTime(EPS, t + dur * 0.8);
    h.connect(hg);
    emit(core, hg, bus, o.wet == null ? 0 : o.wet, o.pan == null ? 0 : o.pan);
    h.start(t);
    h.stop(t + dur * 0.8 + 0.05);
  }
}

/* ============================================================================
 * 噪声 / 混响 IR / 主图
 * ========================================================================== */
function makeNoiseBuffer(ctx, seconds, pink) {
  const sr = ctx.sampleRate || 44100;
  const len = Math.max(1, Math.floor(sr * seconds));
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  if (!pink) {
    for (let i = 0; i < len; i += 1) d[i] = Math.random() * 2 - 1;
  } else {
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < len; i += 1) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.22;
    }
  }
  return buf;
}

function makeHallIR(ctx, seconds, decay) {
  const sr = ctx.sampleRate || 44100;
  const len = Math.max(1, Math.floor(sr * seconds));
  const buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch += 1) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i += 1) {
      const x = i / len;
      const env = Math.pow(1 - x, decay) * (1 - Math.exp(-i / (sr * 0.004)));
      lp += (0.5 - 0.32 * x) * (Math.random() * 2 - 1 - lp);
      d[i] = lp * env;
    }
  }
  return buf;
}

/**
 * 构建总线图：masterIn → master → 压缩 → 软限幅 → destination；
 * musicBus / sfxBus → masterIn；reverbIn → convolver → reverbWet → masterIn。
 */
function createCore(context, opts = {}) {
  const audible = opts.audible !== false;
  const masterIn = context.createGain();
  masterIn.gain.value = 1;
  const master = context.createGain();
  master.gain.value = audible ? MASTER_LEVEL : 0;

  const comp = context.createDynamicsCompressor();
  comp.threshold.value = -8;
  comp.knee.value = 12;
  comp.ratio.value = 3.2;
  comp.attack.value = 0.005;
  comp.release.value = 0.2;

  const soft = context.createWaveShaper();
  soft.curve = softClipCurve().slice();
  soft.oversample = 'none';

  masterIn.connect(master);
  if (opts.bypassLimit) {
    master.connect(context.destination);
  } else {
    master.connect(comp);
    comp.connect(soft);
    soft.connect(context.destination);
  }

  const musicBus = context.createGain();
  musicBus.gain.value = MUSIC_BUS_LEVEL;
  musicBus.connect(masterIn);

  const sfxBus = context.createGain();
  sfxBus.gain.value = SFX_BUS_LEVEL;
  sfxBus.connect(masterIn);

  const reverbIn = context.createGain();
  reverbIn.gain.value = 1;
  const convolver = context.createConvolver();
  convolver.normalize = true;
  convolver.buffer = makeHallIR(context, 1.45, 2.6);
  const reverbWet = context.createGain();
  reverbWet.gain.value = 0.62;
  reverbIn.connect(convolver);
  convolver.connect(reverbWet);
  reverbWet.connect(masterIn);

  const white = makeNoiseBuffer(context, 2.4, false);
  const pink = makeNoiseBuffer(context, 2.4, true);

  return { ctx: context, masterIn, master, comp, soft, musicBus, sfxBus, reverbIn, convolver, reverbWet, white, pink };
}

/* ============================================================================
 * SFX 预设（49 个）与别名
 *   每个预设：sfx(标称时长秒, (core, t, r, bus) => { ... })
 *   t = 起音绝对时间；r = 速率/音高倍率（含微抖动）；bus 见 emit()。
 *   所有频率乘 r，时间偏移除 r，保证升/降调时长度与音高一致变化。
 * ========================================================================== */
const sfx = (dur, fn) => ({ dur, fn });

const SFX_PRESETS = {
  /* ------------------------------ UI ------------------------------ */
  // 菜单移动：很轻的“嗒”
  'ui-move': sfx(0.22, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'sine', f: 1480 * r, f1: 1640 * r, dur: 0.05 * s, gain: 0.09, attack: 0.002, wet: 0.12 }, b);
    pluck(c, t, { type: 'triangle', f: 740 * r, dur: 0.04 * s, gain: 0.035, attack: 0.002, wet: 0.08 }, b);
    noiseHit(c, t, { dur: 0.016 * s, gain: 0.022, attack: 0.0008, type: 'highpass', f: 5200, wet: 0.04 }, b);
  }),
  // 通用轻点击
  'ui-click': sfx(0.26, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.026 * s, gain: 0.08, attack: 0.0008, type: 'highpass', f: 3200 * r, wet: 0.04 }, b);
    pluck(c, t, { type: 'triangle', f: 1120 * r, f1: 820 * r, dur: 0.055 * s, gain: 0.15, attack: 0.002, wet: 0.08 }, b);
    pluck(c, t, { type: 'sine', f: 200 * r, f1: 135 * r, dur: 0.055 * s, gain: 0.1, attack: 0.002 }, b);
  }),
  // 确认：E5→B5 上行钟音 + 三角托底
  'ui-confirm': sfx(0.62, (c, t, r, b) => {
    const s = 1 / r;
    fmBell(c, t, { f: 659.25 * r, ratio: 2, index: 0.9, dur: 0.3 * s, gain: 0.15, wet: 0.3 }, b);
    fmBell(c, t + 0.08 * s, { f: 987.77 * r, ratio: 2, index: 1.0, dur: 0.44 * s, gain: 0.14, wet: 0.34 }, b);
    pluck(c, t, { type: 'triangle', f: 329.63 * r, dur: 0.16 * s, gain: 0.085, wet: 0.16 }, b);
    pluck(c, t + 0.08 * s, { type: 'triangle', f: 493.88 * r, dur: 0.22 * s, gain: 0.07, wet: 0.2 }, b);
    noiseHit(c, t + 0.08 * s, { dur: 0.12 * s, gain: 0.032, attack: 0.02 * s, type: 'highpass', f: 5200, wet: 0.26 }, b);
  }),
  // 返回/取消：A5→E5 下行，柔和收尾
  'ui-back': sfx(0.56, (c, t, r, b) => {
    const s = 1 / r;
    fmBell(c, t, { f: 880 * r, ratio: 2, index: 0.8, dur: 0.28 * s, gain: 0.11, wet: 0.28 }, b);
    fmBell(c, t + 0.085 * s, { f: 659.25 * r, ratio: 2, index: 0.8, dur: 0.34 * s, gain: 0.1, wet: 0.3 }, b);
    pluck(c, t + 0.085 * s, { type: 'triangle', f: 329.63 * r, dur: 0.22 * s, gain: 0.065, wet: 0.15 }, b);
    noiseHit(c, t, { dur: 0.16 * s, gain: 0.035, attack: 0.04 * s, type: 'bandpass', f: 2200, f1: 700, q: 1.0, wet: 0.16 }, b);
  }),
  // 打开面板：上行气扫 + 五度上滑 + 星点
  'ui-open': sfx(0.62, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.24 * s, gain: 0.075, attack: 0.06 * s, type: 'bandpass', f: 450 * r, f1: 2800 * r, q: 1.2, wet: 0.2 }, b);
    pluck(c, t, { type: 'triangle', f: 392 * r, f1: 784 * r, dur: 0.2 * s, gain: 0.14, attack: 0.012 * s, lowpass: 2800, wet: 0.25 }, b);
    pluck(c, t + 0.03 * s, { type: 'sine', f: 587.33 * r, f1: 1174.66 * r, dur: 0.2 * s, gain: 0.08, attack: 0.015 * s, wet: 0.25 }, b);
    fmBell(c, t + 0.14 * s, { f: 1567.98 * r, ratio: 2, index: 1.1, dur: 0.24 * s, gain: 0.05, wet: 0.36 }, b);
  }),
  // 关闭面板：下行气扫 + 下滑音
  'ui-close': sfx(0.52, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.2 * s, gain: 0.07, attack: 0.015, type: 'bandpass', f: 2600, f1: 380, q: 1.1, wet: 0.18 }, b);
    pluck(c, t, { type: 'triangle', f: 720 * r, f1: 340 * r, dur: 0.18 * s, gain: 0.12, attack: 0.008, lowpass: 2400, wet: 0.2 }, b);
    pluck(c, t, { type: 'sine', f: 500 * r, f1: 220 * r, dur: 0.16 * s, gain: 0.07, attack: 0.008, wet: 0.15 }, b);
  }),
  // 开关/静音切换：两声木质感小拨片
  'ui-toggle': sfx(0.34, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'triangle', f: 659.25 * r, dur: 0.07 * s, gain: 0.11, attack: 0.002, lowpass: 2200, wet: 0.16 }, b);
    pluck(c, t + 0.06 * s, { type: 'triangle', f: 880 * r, dur: 0.1 * s, gain: 0.11, attack: 0.002, lowpass: 2600, wet: 0.2 }, b);
    noiseHit(c, t, { dur: 0.02 * s, gain: 0.035, type: 'highpass', f: 3600, wet: 0.06 }, b);
  }),
  // 错误：柔和的“不行哦”两下下行
  'ui-error': sfx(0.46, (c, t, r, b) => {
    const s = 1 / r;
    for (let i = 0; i < 2; i += 1) {
      const tt = t + i * 0.115 * s;
      const f = (i === 0 ? 196 : 164.81) * r;
      const d = (i === 0 ? 0.11 : 0.16) * s;
      pluck(c, tt, { type: 'sawtooth', f, dur: d, gain: 0.13, attack: 0.008, lowpass: 760, q: 1.2, wet: 0.06 }, b);
      pluck(c, tt, { type: 'triangle', f: f * 0.5, dur: d, gain: 0.1, attack: 0.008, lowpass: 400 }, b);
      noiseHit(c, tt, { dur: 0.07 * s, gain: 0.032, type: 'bandpass', f: 900, q: 1.5, wet: 0.05 }, b);
    }
  }),
  // 暂停：E5→C5→A4 下行 + 气声收束
  'ui-pause': sfx(0.7, (c, t, r, b) => {
    const s = 1 / r;
    const seq = [
      [0, 659.25, 0.1, 0.09],
      [0.1, 523.25, 0.11, 0.085],
      [0.21, 440.0, 0.18, 0.08],
    ];
    for (const [dt, f, d, g] of seq) {
      fmBell(c, t + dt * s, { f: f * r, ratio: 2, index: 0.8, dur: (d + 0.18) * s, gain: g, wet: 0.3 }, b);
      pluck(c, t + dt * s, { type: 'triangle', f: f * 0.5 * r, dur: d * s, gain: g * 0.45, wet: 0.16 }, b);
    }
    noiseHit(c, t, { dur: 0.34 * s, gain: 0.045, attack: 0.08 * s, type: 'bandpass', f: 1400, f1: 420, q: 1.0, wet: 0.2 }, b);
    thump(c, t + 0.2 * s, { f0: 110 * r, f1: 60 * r, dur: 0.22 * s, gain: 0.12, wet: 0.04 }, b);
  }),
  // 继续：A4→C#5→E5 上行，轻轻提气
  'ui-resume': sfx(0.66, (c, t, r, b) => {
    const s = 1 / r;
    const seq = [
      [0, 440.0, 0.09, 0.08],
      [0.09, 554.37, 0.1, 0.085],
      [0.19, 659.25, 0.22, 0.095],
    ];
    for (const [dt, f, d, g] of seq) {
      fmBell(c, t + dt * s, { f: f * r, ratio: 2, index: 0.9, dur: (d + 0.24) * s, gain: g, wet: 0.32 }, b);
      pluck(c, t + dt * s, { type: 'triangle', f: f * 0.5 * r, dur: d * s, gain: g * 0.45, wet: 0.16 }, b);
    }
    noiseHit(c, t, { dur: 0.36 * s, gain: 0.04, attack: 0.1 * s, type: 'bandpass', f: 600, f1: 2600, q: 1.1, wet: 0.22 }, b);
  }),
  // 准备/加入：明亮的双钟上行
  'ui-ready': sfx(0.62, (c, t, r, b) => {
    const s = 1 / r;
    fmBell(c, t, { f: 659.25 * r, ratio: 2, index: 0.9, dur: 0.3 * s, gain: 0.13, wet: 0.3 }, b);
    fmBell(c, t + 0.09 * s, { f: 987.77 * r, ratio: 2, index: 1.0, dur: 0.4 * s, gain: 0.13, wet: 0.34 }, b);
    pluck(c, t + 0.09 * s, { type: 'triangle', f: 493.88 * r, dur: 0.22 * s, gain: 0.07, wet: 0.2 }, b);
    noiseHit(c, t + 0.09 * s, { dur: 0.16 * s, gain: 0.035, attack: 0.02 * s, type: 'highpass', f: 5200, wet: 0.22 }, b);
  }),
  // 出发：上行琶音 + 气流 + 轻落鼓
  'ui-start': sfx(1.0, (c, t, r, b) => {
    const s = 1 / r;
    const notes = [440.0, 554.37, 659.25, 880.0, 1108.73];
    notes.forEach((f, i) => {
      const tt = t + i * 0.062 * s;
      fmBell(c, tt, { f: f * r, ratio: 2, index: 0.95, dur: (0.36 - i * 0.03) * s, gain: 0.095, wet: 0.34 }, b);
      pluck(c, tt, { type: 'triangle', f: f * r, dur: 0.16 * s, gain: 0.07, attack: 0.004, wet: 0.22 }, b);
    });
    noiseHit(c, t, { dur: 0.4 * s, gain: 0.08, attack: 0.12 * s, type: 'bandpass', f: 500 * r, f1: 3800 * r, q: 1.2, wet: 0.26 }, b);
    thump(c, t + 0.3 * s, { f0: 140 * r, f1: 58 * r, dur: 0.3 * s, gain: 0.26, drive: 1.3, wet: 0.06 }, b);
    fmBell(c, t + 0.33 * s, { f: 1760 * r, ratio: 2, index: 1.0, dur: 0.42 * s, gain: 0.06, wet: 0.4 }, b);
  }),

  /* --------------------------- 倒计时 / 小游戏 --------------------------- */
  // 3-2-1 倒计时：温暖街机蜂鸣
  countdown: sfx(0.36, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'triangle', f: 880 * r, dur: 0.2 * s, gain: 0.19, attack: 0.006, hold: 0.075 * s, release: 0.09 * s, lowpass: 2400, wet: 0.1 }, b);
    pluck(c, t, { type: 'sine', f: 1760 * r, dur: 0.12 * s, gain: 0.055, attack: 0.006, wet: 0.14 }, b);
    pluck(c, t, { type: 'sine', f: 440 * r, dur: 0.16 * s, gain: 0.09, attack: 0.006, wet: 0.04 }, b);
    noiseHit(c, t, { dur: 0.015 * s, gain: 0.045, type: 'highpass', f: 3500, wet: 0.02 }, b);
  }),
  // GO：开放五度和弦 + 上扬气扫 + 落鼓
  go: sfx(0.9, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.16 * s, gain: 0.1, attack: 0.03 * s, type: 'bandpass', f: 500 * r, f1: 3200 * r, q: 1.2, wet: 0.2 }, b);
    [293.66, 440, 587.33, 880].forEach((f) => {
      pluck(c, t + 0.035 * s, { type: 'sawtooth', f: f * r, dur: 0.34 * s, gain: 0.07, attack: 0.008, lowpass: 3000, q: 0.8, wet: 0.22 }, b);
    });
    fmBell(c, t + 0.035 * s, { f: 1174.66 * r, ratio: 2, index: 1.2, dur: 0.34 * s, gain: 0.09, wet: 0.32 }, b);
    thump(c, t + 0.02 * s, { f0: 150 * r, f1: 52 * r, dur: 0.26 * s, gain: 0.32, drive: 1.5, wet: 0.05 }, b);
    noiseHit(c, t + 0.03 * s, { dur: 0.12 * s, gain: 0.085, type: 'bandpass', f: 1800, q: 0.8, wet: 0.15 }, b);
  }),
  // 短哨：裁判哨（带一点颤音感）
  whistle: sfx(0.6, (c, t, r, b) => {
    const s = 1 / r;
    for (let i = 0; i < 3; i += 1) {
      const tt = t + i * 0.032 * s;
      pluck(c, tt, { type: 'sine', f: (2050 + i * 45) * r, f1: 2180 * r, dur: 0.26 * s, gain: 0.1 - i * 0.015, attack: 0.005, hold: 0.12 * s, release: 0.05 * s, wet: 0.24 }, b);
    }
    pluck(c, t, { type: 'sine', f: 2760 * r, f1: 2900 * r, dur: 0.2 * s, gain: 0.035, attack: 0.008, wet: 0.22 }, b);
    noiseHit(c, t, { dur: 0.26 * s, gain: 0.045, attack: 0.012, type: 'bandpass', f: 2600 * r, q: 2.4, wet: 0.18 }, b);
  }),
  // 终场长哨：短-短-长
  'whistle-long': sfx(1.6, (c, t, r, b) => {
    const s = 1 / r;
    const bursts = [
      [0, 0.14, 0.085],
      [0.22, 0.14, 0.08],
      [0.46, 0.62, 0.1],
    ];
    for (const [dt, len, g] of bursts) {
      const tt = t + dt * s;
      pluck(c, tt, { type: 'sine', f: 2080 * r, f1: 2210 * r, dur: (len + 0.08) * s, gain: g, attack: 0.008, hold: len * s, release: 0.06 * s, wet: 0.26 }, b);
      pluck(c, tt, { type: 'sine', f: 2800 * r, f1: 2960 * r, dur: (len + 0.04) * s, gain: g * 0.34, attack: 0.01, hold: len * s, release: 0.05 * s, wet: 0.24 }, b);
      noiseHit(c, tt, { dur: len * s, gain: 0.04, attack: 0.012, type: 'bandpass', f: 2600 * r, q: 2.4, wet: 0.18 }, b);
    }
  }),
  // 小游戏开始：弹跳上行 + 八音盒琶音
  'minigame-start': sfx(1.1, (c, t, r, b) => {
    const s = 1 / r;
    const arp = [440, 554.37, 659.25, 880, 1108.73, 1318.51];
    arp.forEach((f, i) => {
      const tt = t + i * 0.055 * s;
      fmBell(c, tt, { f: f * r, ratio: 2, index: 1.0, dur: 0.28 * s, gain: 0.085, wet: 0.32 }, b);
      pluck(c, tt, { type: 'triangle', f: f * 0.5 * r, dur: 0.14 * s, gain: 0.075, wet: 0.18 }, b);
    });
    pluck(c, t + 0.06 * s, { type: 'sine', f: 220 * r, f1: 520 * r, dur: 0.26 * s, gain: 0.16, attack: 0.02, wet: 0.15 }, b);
    noiseHit(c, t, { dur: 0.36 * s, gain: 0.075, attack: 0.12 * s, type: 'bandpass', f: 600 * r, f1: 4200 * r, q: 1.2, wet: 0.26 }, b);
    thump(c, t + 0.33 * s, { f0: 150 * r, f1: 58 * r, dur: 0.28 * s, gain: 0.28, drive: 1.4, wet: 0.06 }, b);
  }),
  // 小游戏结束：三连音号角 + 铃
  'minigame-end': sfx(1.3, (c, t, r, b) => {
    const s = 1 / r;
    const seq = [
      [0, 587.33, 0.12],
      [0.12, 739.99, 0.12],
      [0.24, 880.0, 0.3],
    ];
    for (const [dt, f, len] of seq) {
      pluck(c, t + dt * s, { type: 'sawtooth', f: f * r, dur: (len + 0.14) * s, gain: 0.095, attack: 0.01, lowpass: 2800, q: 0.8, wet: 0.26 }, b);
      pluck(c, t + dt * s, { type: 'triangle', f: f * 2 * r, dur: (len + 0.1) * s, gain: 0.06, attack: 0.008, wet: 0.28 }, b);
      fmBell(c, t + dt * s, { f: f * 2 * r, ratio: 2, index: 0.9, dur: (len + 0.3) * s, gain: 0.055, wet: 0.34 }, b);
    }
    [1174.66, 1479.98, 1760].forEach((f, i) => {
      fmBell(c, t + (0.44 + i * 0.08) * s, { f: f * r, ratio: 2, index: 1.0, dur: 0.36 * s, gain: 0.05, wet: 0.4 }, b);
    });
    thump(c, t + 0.24 * s, { f0: 140 * r, f1: 60 * r, dur: 0.34 * s, gain: 0.28, drive: 1.4, wet: 0.08 }, b);
    noiseHit(c, t + 0.24 * s, { dur: 0.32 * s, gain: 0.08, type: 'highpass', f: 4500, wet: 0.28 }, b);
  }),
  // 进球：弹一下 + 上行三连音 + 星点
  goal: sfx(0.95, (c, t, r, b) => {
    const s = 1 / r;
    thump(c, t, { f0: 180 * r, f1: 70 * r, dur: 0.2 * s, gain: 0.3, drive: 1.4, wet: 0.06 }, b);
    pluck(c, t, { type: 'sine', f: 300 * r, f1: 640 * r, dur: 0.2 * s, gain: 0.17, attack: 0.006, wet: 0.16 }, b);
    const notes = [659.25, 783.99, 987.77, 1318.51];
    notes.forEach((f, i) => {
      const tt = t + (0.09 + i * 0.06) * s;
      fmBell(c, tt, { f: f * r, ratio: 2, index: 1.0, dur: (0.34 - i * 0.03) * s, gain: 0.1, wet: 0.34 }, b);
      pluck(c, tt, { type: 'triangle', f: f * r, dur: 0.14 * s, gain: 0.06, wet: 0.2 }, b);
    });
    noiseHit(c, t + 0.1 * s, { dur: 0.3 * s, gain: 0.06, attack: 0.04 * s, type: 'highpass', f: 5200, wet: 0.3 }, b);
  }),
  // 球被撞：短促“嘣”
  'ball-hit': sfx(0.36, (c, t, r, b) => {
    const s = 1 / r;
    thump(c, t, { f0: 190 * r, f1: 74 * r, dur: 0.16 * s, gain: 0.34, drive: 1.2, wet: 0.05 }, b);
    pluck(c, t, { type: 'triangle', f: 560 * r, f1: 300 * r, dur: 0.13 * s, gain: 0.15, attack: 0.002, lowpass: 1800, wet: 0.12 }, b);
    noiseHit(c, t, { dur: 0.045 * s, gain: 0.07, type: 'bandpass', f: 1500 * r, q: 1.4, wet: 0.08 }, b);
  }),

  /* ------------------------------ 移动 / 物理 ------------------------------ */
  // 跳跃：弹簧上滑
  jump: sfx(0.3, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'triangle', f: 330 * r, f1: 760 * r, dur: 0.14 * s, gain: 0.14, attack: 0.004, lowpass: 2600, wet: 0.14 }, b);
    pluck(c, t, { type: 'sine', f: 660 * r, f1: 1520 * r, dur: 0.1 * s, gain: 0.05, attack: 0.004, wet: 0.18 }, b);
    noiseHit(c, t, { dur: 0.1 * s, gain: 0.035, attack: 0.02 * s, type: 'bandpass', f: 900 * r, f1: 2600 * r, q: 1.0, wet: 0.12 }, b);
  }),
  // 大力跳 / 弹力加成
  'jump-big': sfx(0.44, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'triangle', f: 250 * r, f1: 980 * r, dur: 0.22 * s, gain: 0.16, attack: 0.005, lowpass: 3200, wet: 0.16 }, b);
    pluck(c, t, { type: 'sine', f: 500 * r, f1: 1960 * r, dur: 0.16 * s, gain: 0.065, attack: 0.004, wet: 0.2 }, b);
    noiseHit(c, t, { dur: 0.16 * s, gain: 0.05, attack: 0.025 * s, type: 'bandpass', f: 700 * r, f1: 3600 * r, q: 1.1, wet: 0.15 }, b);
    thump(c, t, { f0: 160 * r, f1: 80 * r, dur: 0.14 * s, gain: 0.16, wet: 0.04 }, b);
  }),
  // 落地：短促低频 + 轻尘
  land: sfx(0.3, (c, t, r, b) => {
    const s = 1 / r;
    thump(c, t, { f0: 170 * r, f1: 58 * r, dur: 0.2 * s, gain: 0.3, drive: 1.3, wet: 0.05 }, b);
    noiseHit(c, t, { dur: 0.09 * s, gain: 0.08, attack: 0.002, type: 'lowpass', f: 700 * r, q: 0.8, wet: 0.08 }, b);
    pluck(c, t, { type: 'triangle', f: 180 * r, f1: 100 * r, dur: 0.08 * s, gain: 0.07, lowpass: 900, wet: 0.06 }, b);
  }),
  // 轻轻落地 / 脚步
  'land-soft': sfx(0.22, (c, t, r, b) => {
    const s = 1 / r;
    thump(c, t, { f0: 130 * r, f1: 64 * r, dur: 0.12 * s, gain: 0.15, wet: 0.04 }, b);
    noiseHit(c, t, { dur: 0.06 * s, gain: 0.04, attack: 0.003, type: 'lowpass', f: 600 * r, wet: 0.06 }, b);
  }),
  // 弹跳板：弹簧“嘣—哟”
  bounce: sfx(0.62, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'sine', f: 170 * r, f1: 430 * r, dur: 0.24 * s, gain: 0.22, attack: 0.006, lowpass: 1400, wet: 0.14 }, b);
    pluck(c, t + 0.07 * s, { type: 'sine', f: 430 * r, f1: 260 * r, dur: 0.3 * s, gain: 0.15, attack: 0.006, wet: 0.18 }, b);
    pluck(c, t, { type: 'triangle', f: 340 * r, f1: 860 * r, dur: 0.16 * s, gain: 0.055, attack: 0.004, wet: 0.16 }, b);
    thump(c, t, { f0: 160 * r, f1: 70 * r, dur: 0.18 * s, gain: 0.22, drive: 1.3, wet: 0.05 }, b);
    noiseHit(c, t + 0.04 * s, { dur: 0.18 * s, gain: 0.035, attack: 0.03 * s, type: 'bandpass', f: 1300 * r, f1: 3200 * r, q: 1.2, wet: 0.2 }, b);
  }),
  // 滑力：打滑起步
  slick: sfx(0.64, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.36 * s, gain: 0.11, attack: 0.02 * s, type: 'bandpass', f: 1900 * r, f1: 520 * r, q: 1.3, wet: 0.18 }, b);
    pluck(c, t, { type: 'triangle', f: 520 * r, f1: 900 * r, dur: 0.34 * s, gain: 0.08, attack: 0.03 * s, lowpass: 1500, wet: 0.16 }, b);
    pluck(c, t, { type: 'sine', f: 260 * r, f1: 190 * r, dur: 0.4 * s, gain: 0.07, attack: 0.02 * s, wet: 0.08 }, b);
  }),
  // 滑动过程轻响（可重复调用）
  slide: sfx(0.36, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.24 * s, gain: 0.07, attack: 0.03 * s, type: 'bandpass', f: 1100 * r, f1: 420 * r, q: 1.1, wet: 0.14 }, b);
    pluck(c, t, { type: 'sine', f: 300 * r, f1: 220 * r, dur: 0.2 * s, gain: 0.045, attack: 0.02 * s, wet: 0.1 }, b);
  }),
  // 磁力拉拽：低频上升 + 金属颤动
  'magnet-pull': sfx(0.9, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'sawtooth', f: 85 * r, f1: 230 * r, dur: 0.5 * s, gain: 0.13, attack: 0.06 * s, lowpass: 720, q: 2.0, wet: 0.18 }, b);
    pluck(c, t, { type: 'sine', f: 170 * r, f1: 460 * r, dur: 0.46 * s, gain: 0.12, attack: 0.08 * s, wet: 0.16 }, b);
    pluck(c, t + 0.1 * s, { type: 'sine', f: 880 * r, f1: 1240 * r, dur: 0.42 * s, gain: 0.04, attack: 0.12 * s, wet: 0.3 }, b);
    noiseHit(c, t, { dur: 0.46 * s, gain: 0.045, attack: 0.12 * s, type: 'bandpass', f: 500 * r, f1: 2600 * r, q: 2.2, wet: 0.24 }, b);
    thump(c, t + 0.42 * s, { f0: 130 * r, f1: 60 * r, dur: 0.24 * s, gain: 0.16, wet: 0.06 }, b);
  }),
  // 磁力吸附 / 金属扣合
  'magnet-attach': sfx(0.56, (c, t, r, b) => {
    const s = 1 / r;
    thump(c, t, { f0: 180 * r, f1: 72 * r, dur: 0.2 * s, gain: 0.3, drive: 1.5, wet: 0.06 }, b);
    fmBell(c, t, { f: 660 * r, ratio: 2.4, index: 1.3, dur: 0.28 * s, gain: 0.09, wet: 0.32 }, b);
    fmBell(c, t + 0.025 * s, { f: 990 * r, ratio: 2.1, index: 1.0, dur: 0.34 * s, gain: 0.065, wet: 0.34 }, b);
    noiseHit(c, t, { dur: 0.05 * s, gain: 0.09, type: 'bandpass', f: 3200 * r, q: 1.6, wet: 0.12 }, b);
    noiseHit(c, t + 0.02 * s, { dur: 0.3 * s, gain: 0.03, attack: 0.04 * s, type: 'highpass', f: 6000, wet: 0.3 }, b);
  }),
  // 浮力：轻盈上升
  float: sfx(0.75, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'sine', f: 300 * r, f1: 720 * r, dur: 0.42 * s, gain: 0.11, attack: 0.06 * s, wet: 0.26 }, b);
    pluck(c, t + 0.06 * s, { type: 'triangle', f: 450 * r, f1: 1080 * r, dur: 0.38 * s, gain: 0.055, attack: 0.06 * s, lowpass: 2400, wet: 0.3 }, b);
    noiseHit(c, t, { dur: 0.42 * s, gain: 0.055, attack: 0.16 * s, type: 'bandpass', f: 900 * r, f1: 4200 * r, q: 1.3, wet: 0.28 }, b);
    fmBell(c, t + 0.28 * s, { f: 1174.66 * r, ratio: 2, index: 0.8, dur: 0.34 * s, gain: 0.045, wet: 0.4 }, b);
  }),
  // 重生：轻“噗” + 上行两音，温柔不惩罚
  respawn: sfx(0.8, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.26 * s, gain: 0.075, attack: 0.04 * s, type: 'bandpass', f: 500 * r, f1: 2400 * r, q: 1.2, wet: 0.24 }, b);
    pluck(c, t + 0.12 * s, { type: 'triangle', f: 392 * r, f1: 523.25 * r, dur: 0.14 * s, gain: 0.09, attack: 0.02 * s, wet: 0.24 }, b);
    fmBell(c, t + 0.2 * s, { f: 659.25 * r, ratio: 2, index: 0.9, dur: 0.34 * s, gain: 0.09, wet: 0.34 }, b);
    fmBell(c, t + 0.3 * s, { f: 783.99 * r, ratio: 2, index: 0.9, dur: 0.4 * s, gain: 0.075, wet: 0.36 }, b);
    noiseHit(c, t + 0.16 * s, { dur: 0.3 * s, gain: 0.035, attack: 0.08 * s, type: 'highpass', f: 5200, wet: 0.3 }, b);
  }),

  /* --------------------------- 借 / 予 / 回收 / 物性袋 --------------------------- */
  // 借取：上行闪光三连 + 小“啵”
  borrow: sfx(0.72, (c, t, r, b) => {
    const s = 1 / r;
    const notes = [659.25, 830.61, 987.77, 1318.51];
    notes.forEach((f, i) => {
      const tt = t + i * 0.055 * s;
      fmBell(c, tt, { f: f * r, ratio: 2, index: 1.0, dur: (0.34 - i * 0.02) * s, gain: 0.085, wet: 0.36 }, b);
      pluck(c, tt, { type: 'triangle', f: f * r, dur: 0.14 * s, gain: 0.06, attack: 0.003, wet: 0.22 }, b);
    });
    pluck(c, t, { type: 'sine', f: 260 * r, f1: 620 * r, dur: 0.14 * s, gain: 0.12, attack: 0.008, wet: 0.12 }, b);
    noiseHit(c, t, { dur: 0.3 * s, gain: 0.055, attack: 0.06 * s, type: 'bandpass', f: 900 * r, f1: 5200 * r, q: 1.3, wet: 0.28 }, b);
    thump(c, t + 0.16 * s, { f0: 160 * r, f1: 80 * r, dur: 0.12 * s, gain: 0.11, wet: 0.04 }, b);
  }),
  // 赋予：沉稳温暖的下行传递 + 落点，“予”与“借”音色成对
  give: sfx(0.72, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'triangle', f: 740 * r, f1: 493.88 * r, dur: 0.18 * s, gain: 0.13, attack: 0.008, lowpass: 2600, wet: 0.22 }, b);
    fmBell(c, t, { f: 987.77 * r, ratio: 2, index: 0.9, dur: 0.3 * s, gain: 0.085, wet: 0.32 }, b);
    fmBell(c, t + 0.09 * s, { f: 659.25 * r, ratio: 2, index: 0.9, dur: 0.42 * s, gain: 0.105, wet: 0.36 }, b);
    thump(c, t + 0.06 * s, { f0: 150 * r, f1: 72 * r, dur: 0.22 * s, gain: 0.22, drive: 1.2, wet: 0.06 }, b);
    noiseHit(c, t, { dur: 0.26 * s, gain: 0.045, attack: 0.04 * s, type: 'bandpass', f: 3000 * r, f1: 900 * r, q: 1.2, wet: 0.24 }, b);
    fmBell(c, t + 0.22 * s, { f: 1318.51 * r, ratio: 2, index: 0.8, dur: 0.32 * s, gain: 0.045, wet: 0.38 }, b);
  }),
  // 收回：反吸一小口 + 下滑音
  recall: sfx(0.58, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'sine', f: 880 * r, f1: 300 * r, dur: 0.26 * s, gain: 0.12, attack: 0.012, wet: 0.16 }, b);
    pluck(c, t, { type: 'triangle', f: 620 * r, f1: 220 * r, dur: 0.22 * s, gain: 0.06, attack: 0.01, wet: 0.12 }, b);
    noiseHit(c, t, { dur: 0.28 * s, gain: 0.065, attack: 0.03 * s, type: 'bandpass', f: 2600 * r, f1: 600 * r, q: 1.4, wet: 0.18 }, b);
    thump(c, t + 0.22 * s, { f0: 120 * r, f1: 66 * r, dur: 0.14 * s, gain: 0.13, wet: 0.04 }, b);
  }),
  // fizzle：无效 / 不匹配（柔和泄气，不刺耳）
  fizzle: sfx(0.54, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.3 * s, gain: 0.09, attack: 0.014 * s, type: 'bandpass', f: 760 * r, f1: 320 * r, q: 0.9, wet: 0.12 }, b);
    noiseHit(c, t + 0.04 * s, { dur: 0.22 * s, gain: 0.04, attack: 0.02 * s, type: 'highpass', f: 2800, f1: 1200, wet: 0.16 }, b);
    pluck(c, t, { type: 'triangle', f: 250 * r, f1: 150 * r, dur: 0.22 * s, gain: 0.12, attack: 0.01, lowpass: 800, wet: 0.1 }, b);
    pluck(c, t + 0.09 * s, { type: 'sine', f: 160 * r, f1: 96 * r, dur: 0.24 * s, gain: 0.1, attack: 0.01, wet: 0.06 }, b);
    noiseHit(c, t + 0.26 * s, { dur: 0.08 * s, gain: 0.045, type: 'bandpass', f: 500, q: 1.0, wet: 0.08 }, b);
  }),
  // 切换物性：双音小拨片
  'prop-cycle': sfx(0.3, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'triangle', f: 1046.5 * r, dur: 0.07 * s, gain: 0.1, attack: 0.002, lowpass: 3200, wet: 0.18 }, b);
    pluck(c, t + 0.055 * s, { type: 'triangle', f: 1396.91 * r, dur: 0.1 * s, gain: 0.1, attack: 0.002, lowpass: 3600, wet: 0.22 }, b);
    fmBell(c, t + 0.055 * s, { f: 2093 * r, ratio: 2, index: 0.7, dur: 0.18 * s, gain: 0.03, wet: 0.3 }, b);
    noiseHit(c, t, { dur: 0.018 * s, gain: 0.03, type: 'highpass', f: 4800, wet: 0.08 }, b);
  }),
  // 选中物性：轻亮的单音提示
  'prop-select': sfx(0.28, (c, t, r, b) => {
    const s = 1 / r;
    pluck(c, t, { type: 'sine', f: 1318.51 * r, dur: 0.09 * s, gain: 0.095, attack: 0.002, wet: 0.22 }, b);
    pluck(c, t, { type: 'triangle', f: 659.25 * r, dur: 0.08 * s, gain: 0.05, attack: 0.002, wet: 0.14 }, b);
    noiseHit(c, t, { dur: 0.016 * s, gain: 0.025, type: 'highpass', f: 5200, wet: 0.08 }, b);
  }),

  /* ------------------------------ 世界 / 收集 ------------------------------ */
  // 星屑：三连晶亮上行
  stardust: sfx(0.85, (c, t, r, b) => {
    const s = 1 / r;
    const notes = [
      [0, 1318.51, 0.1],
      [0.06, 1661.22, 0.09],
      [0.12, 1975.53, 0.085],
    ];
    for (const [dt, f, g] of notes) {
      fmBell(c, t + dt * s, { f: f * r, ratio: 2, index: 1.1, dur: 0.4 * s, gain: g, wet: 0.42 }, b);
      pluck(c, t + dt * s, { type: 'sine', f: f * r, dur: 0.16 * s, gain: g * 0.5, attack: 0.002, wet: 0.3 }, b);
    }
    noiseHit(c, t, { dur: 0.36 * s, gain: 0.05, attack: 0.05 * s, type: 'highpass', f: 6500, wet: 0.34 }, b);
    fmBell(c, t + 0.2 * s, { f: 2637.02 * r, ratio: 2, index: 0.7, dur: 0.36 * s, gain: 0.04, wet: 0.44 }, b);
  }),
  // 检查点：温暖确认 + 上滑气声
  checkpoint: sfx(0.95, (c, t, r, b) => {
    const s = 1 / r;
    fmBell(c, t, { f: 783.99 * r, ratio: 2, index: 1.0, dur: 0.4 * s, gain: 0.115, wet: 0.36 }, b);
    fmBell(c, t + 0.1 * s, { f: 1174.66 * r, ratio: 2, index: 1.05, dur: 0.56 * s, gain: 0.12, wet: 0.4 }, b);
    pluck(c, t, { type: 'triangle', f: 392 * r, dur: 0.26 * s, gain: 0.075, wet: 0.2 }, b);
    pluck(c, t + 0.1 * s, { type: 'triangle', f: 587.33 * r, dur: 0.3 * s, gain: 0.065, wet: 0.22 }, b);
    noiseHit(c, t, { dur: 0.45 * s, gain: 0.045, attack: 0.12 * s, type: 'bandpass', f: 900 * r, f1: 4600 * r, q: 1.2, wet: 0.3 }, b);
    fmBell(c, t + 0.26 * s, { f: 1760 * r, ratio: 2, index: 0.8, dur: 0.36 * s, gain: 0.04, wet: 0.42 }, b);
  }),
  // 星门打开：大气扫 + 四音上行 + 落鼓
  'star-gate': sfx(1.6, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.5 * s, gain: 0.13, attack: 0.16 * s, type: 'bandpass', f: 320 * r, f1: 3600 * r, q: 1.4, wet: 0.32 }, b);
    noiseHit(c, t + 0.2 * s, { dur: 0.4 * s, gain: 0.06, attack: 0.1 * s, type: 'highpass', f: 4200, wet: 0.32 }, b);
    const notes = [293.66, 440, 587.33, 880, 1174.66];
    notes.forEach((f, i) => {
      const tt = t + (0.1 + i * 0.065) * s;
      fmBell(c, tt, { f: f * r, ratio: 2, index: 1.1, dur: (0.5 - i * 0.03) * s, gain: 0.09, wet: 0.4 }, b);
      pluck(c, tt, { type: 'triangle', f: f * r, dur: 0.26 * s, gain: 0.055, attack: 0.012, wet: 0.28 }, b);
    });
    thump(c, t + 0.4 * s, { f0: 130 * r, f1: 58 * r, dur: 0.3 * s, gain: 0.22, drive: 1.3, wet: 0.08 }, b);
    fmBell(c, t + 0.52 * s, { f: 1760 * r, ratio: 2, index: 1.0, dur: 0.5 * s, gain: 0.06, wet: 0.46 }, b);
    fmBell(c, t + 0.66 * s, { f: 2349.32 * r, ratio: 2, index: 0.8, dur: 0.5 * s, gain: 0.045, wet: 0.46 }, b);
  }),
  // 一人按下星门按钮：轻“笃” + 单音，提示搭档快来
  'door-press': sfx(0.36, (c, t, r, b) => {
    const s = 1 / r;
    thump(c, t, { f0: 190 * r, f1: 100 * r, dur: 0.12 * s, gain: 0.15, drive: 1.1, wet: 0.05 }, b);
    pluck(c, t, { type: 'triangle', f: 659.25 * r, dur: 0.1 * s, gain: 0.1, attack: 0.003, lowpass: 2000, wet: 0.18 }, b);
    pluck(c, t + 0.03 * s, { type: 'sine', f: 987.77 * r, dur: 0.16 * s, gain: 0.055, attack: 0.004, wet: 0.24 }, b);
    noiseHit(c, t, { dur: 0.02 * s, gain: 0.035, type: 'bandpass', f: 1800 * r, q: 1.4, wet: 0.06 }, b);
  }),
  // 幕切换：大气扫 + 钟群 + 落鼓（1.0–1.4s 转场）
  'act-change': sfx(1.7, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.6 * s, gain: 0.1, attack: 0.14 * s, type: 'bandpass', f: 3600 * r, f1: 380 * r, q: 1.2, wet: 0.34 }, b);
    noiseHit(c, t + 0.35 * s, { dur: 0.6 * s, gain: 0.09, attack: 0.16 * s, type: 'bandpass', f: 420 * r, f1: 3200 * r, q: 1.2, wet: 0.34 }, b);
    [146.83, 220, 293.66, 440].forEach((f, i) => {
      fmBell(c, t + (0.1 + i * 0.07) * s, { f: f * r, ratio: 2.3, index: 1.4, dur: (1.1 - i * 0.08) * s, gain: 0.085, wet: 0.46 }, b);
    });
    thump(c, t + 0.48 * s, { f0: 120 * r, f1: 50 * r, dur: 0.42 * s, gain: 0.34, drive: 1.4, wet: 0.08 }, b);
    fmBell(c, t + 0.5 * s, { f: 880 * r, ratio: 2, index: 0.9, dur: 0.7 * s, gain: 0.05, wet: 0.48 }, b);
    noiseHit(c, t + 0.5 * s, { dur: 0.42 * s, gain: 0.06, attack: 0.05 * s, type: 'highpass', f: 5200, wet: 0.32 }, b);
  }),
  // 星灯点亮：温暖单钟 + 星点
  'star-lamp': sfx(1.0, (c, t, r, b) => {
    const s = 1 / r;
    fmBell(c, t, { f: 987.77 * r, ratio: 2, index: 1.05, dur: 0.8 * s, gain: 0.13, wet: 0.44 }, b);
    fmBell(c, t + 0.12 * s, { f: 1479.98 * r, ratio: 2, index: 0.9, dur: 0.6 * s, gain: 0.08, wet: 0.42 }, b);
    pluck(c, t, { type: 'triangle', f: 493.88 * r, dur: 0.3 * s, gain: 0.075, wet: 0.24 }, b);
    noiseHit(c, t, { dur: 0.4 * s, gain: 0.045, attack: 0.1 * s, type: 'highpass', f: 5600, wet: 0.34 }, b);
    thump(c, t, { f0: 120 * r, f1: 70 * r, dur: 0.2 * s, gain: 0.12, wet: 0.06 }, b);
  }),
  // 风车启动：齿轮加速 + 气流 + 和弦
  windmill: sfx(1.8, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 1.0 * s, gain: 0.11, attack: 0.4 * s, type: 'bandpass', f: 420 * r, f1: 2600 * r, q: 1.3, wet: 0.32 }, b);
    for (let i = 0; i < 7; i += 1) {
      const dt = 0.05 + i * (0.07 + i * 0.018);
      thump(c, t + dt * s, { f0: 200 * r + i * 6, f1: 110 * r, dur: 0.07 * s, gain: 0.08 + i * 0.012, drive: 1.2, wet: 0.04 }, b);
      noiseHit(c, t + dt * s, { dur: 0.025 * s, gain: 0.045, type: 'bandpass', f: 1800 * r, q: 1.6, wet: 0.08 }, b);
    }
    const chord = [293.66, 440, 587.33, 739.99];
    chord.forEach((f, i) => {
      fmBell(c, t + (0.55 + i * 0.06) * s, { f: f * r, ratio: 2, index: 1.0, dur: 0.8 * s, gain: 0.085, wet: 0.42 }, b);
      pluck(c, t + (0.55 + i * 0.06) * s, { type: 'triangle', f: f * r, dur: 0.5 * s, gain: 0.055, attack: 0.02, wet: 0.28 }, b);
    });
    thump(c, t + 0.7 * s, { f0: 120 * r, f1: 52 * r, dur: 0.4 * s, gain: 0.24, drive: 1.4, wet: 0.08 }, b);
    for (let i = 0; i < 4; i += 1) noiseHit(c, t + (0.82 + i * 0.05) * s, { dur: 0.06 * s, gain: 0.045, type: 'highpass', f: 5600, wet: 0.26 }, b);
  }),
  // 吸吸吸入：俏皮的吸尘器“呜—啾”
  suck: sfx(1.0, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.56 * s, gain: 0.11, attack: 0.08 * s, type: 'bandpass', f: 420 * r, f1: 2400 * r, q: 2.2, wet: 0.2 }, b);
    pluck(c, t, { type: 'triangle', f: 140 * r, f1: 520 * r, dur: 0.5 * s, gain: 0.13, attack: 0.1 * s, lowpass: 900, q: 2.0, wet: 0.18 }, b);
    pluck(c, t + 0.08 * s, { type: 'sine', f: 280 * r, f1: 1040 * r, dur: 0.42 * s, gain: 0.06, attack: 0.12 * s, wet: 0.2 }, b);
    pluck(c, t + 0.42 * s, { type: 'sine', f: 620 * r, f1: 180 * r, dur: 0.18 * s, gain: 0.11, attack: 0.006, wet: 0.12 }, b);
    thump(c, t + 0.52 * s, { f0: 150 * r, f1: 68 * r, dur: 0.24 * s, gain: 0.22, drive: 1.3, wet: 0.06 }, b);
  }),
  // 吸吸弹出 / 第五盏灯：啵 + 上行滑音 + 星点
  'suck-pop': sfx(1.1, (c, t, r, b) => {
    const s = 1 / r;
    thump(c, t, { f0: 190 * r, f1: 64 * r, dur: 0.2 * s, gain: 0.32, drive: 1.4, wet: 0.06 }, b);
    pluck(c, t + 0.02 * s, { type: 'sine', f: 360 * r, f1: 1180 * r, dur: 0.34 * s, gain: 0.14, attack: 0.01, wet: 0.24 }, b);
    pluck(c, t + 0.04 * s, { type: 'triangle', f: 720 * r, f1: 2360 * r, dur: 0.26 * s, gain: 0.06, attack: 0.012, wet: 0.28 }, b);
    fmBell(c, t + 0.2 * s, { f: 1174.66 * r, ratio: 2, index: 1.05, dur: 0.5 * s, gain: 0.105, wet: 0.4 }, b);
    fmBell(c, t + 0.3 * s, { f: 1567.98 * r, ratio: 2, index: 1.0, dur: 0.55 * s, gain: 0.095, wet: 0.42 }, b);
    noiseHit(c, t + 0.14 * s, { dur: 0.42 * s, gain: 0.06, attack: 0.08 * s, type: 'highpass', f: 5200, wet: 0.34 }, b);
    for (const [dt, f, g] of [[0.42, 2637.02, 0.045], [0.5, 2349.32, 0.038]]) fmBell(c, t + dt * s, { f: f * r, ratio: 2, index: 0.8, dur: 0.36 * s, gain: g, wet: 0.44 }, b);
  }),
  // 贴纸：撕开 + 贴上
  sticker: sfx(0.62, (c, t, r, b) => {
    const s = 1 / r;
    noiseHit(c, t, { dur: 0.15 * s, gain: 0.075, attack: 0.03 * s, type: 'bandpass', f: 1200 * r, f1: 3600 * r, q: 1.6, wet: 0.16 }, b);
    pluck(c, t + 0.11 * s, { type: 'triangle', f: 880 * r, dur: 0.11 * s, gain: 0.1, attack: 0.002, lowpass: 3200, wet: 0.2 }, b);
    fmBell(c, t + 0.2 * s, { f: 1318.51 * r, ratio: 2, index: 1.0, dur: 0.32 * s, gain: 0.095, wet: 0.36 }, b);
    fmBell(c, t + 0.27 * s, { f: 1975.53 * r, ratio: 2, index: 0.9, dur: 0.36 * s, gain: 0.075, wet: 0.38 }, b);
    thump(c, t + 0.2 * s, { f0: 160 * r, f1: 90 * r, dur: 0.12 * s, gain: 0.12, wet: 0.04 }, b);
  }),
  // 通关号角：D 大调上行 + 和弦 + 钟琴
  victory: sfx(2.0, (c, t, r, b) => {
    const s = 1 / r;
    const lead = [
      [0.0, 587.33, 0.16],
      [0.12, 739.99, 0.16],
      [0.24, 880.0, 0.16],
      [0.36, 1174.66, 0.26],
    ];
    for (const [dt, f, d] of lead) {
      pluck(c, t + dt * s, { type: 'sawtooth', f: f * r, dur: (d + 0.16) * s, gain: 0.09, attack: 0.012, lowpass: 2600, q: 0.9, wet: 0.28 }, b);
      pluck(c, t + dt * s, { type: 'triangle', f: f * 2 * r, dur: (d + 0.1) * s, gain: 0.06, attack: 0.01, wet: 0.3 }, b);
      fmBell(c, t + dt * s, { f: f * 2 * r, ratio: 2, index: 0.95, dur: (d + 0.4) * s, gain: 0.05, wet: 0.36 }, b);
    }
    [587.33, 739.99, 880.0, 1174.66].forEach((f) => {
      pluck(c, t + 0.52 * s, { type: 'sawtooth', f: f * r, gain: 0.075, attack: 0.015, hold: 0.34 * s, release: 0.6 * s, lowpass: 3000, q: 0.8, wet: 0.32 }, b);
    });
    fmBell(c, t + 0.52 * s, { f: 2349.32 * r, ratio: 2, index: 1.0, dur: 0.9 * s, gain: 0.055, wet: 0.42 }, b);
    thump(c, t + 0.52 * s, { f0: 130 * r, f1: 58 * r, dur: 0.42 * s, gain: 0.32, drive: 1.5, wet: 0.1 }, b);
    noiseHit(c, t + 0.52 * s, { dur: 0.42 * s, gain: 0.095, attack: 0.004, type: 'highpass', f: 4500, wet: 0.3 }, b);
    [1174.66, 1479.98, 1760, 2349.32, 2959.96].forEach((f, i) => {
      fmBell(c, t + (0.6 + i * 0.085) * s, { f: f * r, ratio: 2, index: 1.0, dur: 0.36 * s, gain: 0.048, wet: 0.42 }, b);
    });
  }),
  // 终章完成：更完整的暖色收束（弦乐感 + 唱诗和声 + 星点）
  complete: sfx(2.8, (c, t, r, b) => {
    const s = 1 / r;
    const chord = [293.66, 440, 587.33, 739.99, 880.0];
    chord.forEach((f, i) => {
      pluck(c, t + i * 0.055 * s, { type: 'triangle', f: f * r, dur: 0.9 * s, gain: 0.085, attack: 0.02, lowpass: 2600, wet: 0.36 }, b);
      pluck(c, t + i * 0.055 * s, { type: 'sawtooth', f: f * r, dur: 0.9 * s, gain: 0.032, attack: 0.04, lowpass: 1500, wet: 0.36 }, b);
      fmBell(c, t + i * 0.055 * s, { f: f * 2 * r, ratio: 2, index: 0.95, dur: 1.0 * s, gain: 0.06, wet: 0.42 }, b);
    });
    [146.83, 220, 293.66, 369.99, 440.0].forEach((f) => {
      pluck(c, t + 0.42 * s, { type: 'sawtooth', f: f * r, gain: 0.05, attack: 0.22 * s, hold: 0.7 * s, release: 1.1 * s, lowpass: 1500, wet: 0.42 }, b);
      pluck(c, t + 0.42 * s, { type: 'triangle', f: f * r, gain: 0.055, attack: 0.22 * s, hold: 0.7 * s, release: 1.1 * s, wet: 0.36 }, b);
    });
    thump(c, t + 0.42 * s, { f0: 120 * r, f1: 52 * r, dur: 0.5 * s, gain: 0.34, drive: 1.4, wet: 0.1 }, b);
    noiseHit(c, t + 0.42 * s, { dur: 0.6 * s, gain: 0.07, attack: 0.1 * s, type: 'highpass', f: 5000, wet: 0.34 }, b);
    [1174.66, 1479.98, 1760, 2349.32, 2959.96, 3520].forEach((f, i) => {
      fmBell(c, t + (0.74 + i * 0.09) * s, { f: f * r, ratio: 2, index: 0.95, dur: 0.5 * s, gain: 0.045, wet: 0.44 }, b);
    });
    noiseHit(c, t + 1.2 * s, { dur: 0.9 * s, gain: 0.035, attack: 0.4 * s, type: 'highpass', f: 6000, wet: 0.4 }, b);
  }),
};

/* 常见叫法 → 规范名（壳层/渲染器用哪个都能响；规范名也可用） */
const SFX_ALIASES = {
  'ui-hover': 'ui-move', 'ui-nav': 'ui-move', 'ui-cursor': 'ui-move', nav: 'ui-move', 'nav-move': 'ui-move', move: 'ui-move', cursor: 'ui-move', focus: 'ui-move', 'menu-move': 'ui-move',
  click: 'ui-click', button: 'ui-click',
  'ui-select': 'ui-confirm', confirm: 'ui-confirm', select: 'ui-confirm', accept: 'ui-confirm', ok: 'ui-confirm',
  'ui-cancel': 'ui-back', back: 'ui-back', cancel: 'ui-back', return: 'ui-back', escape: 'ui-back',
  open: 'ui-open', 'menu-open': 'ui-open',
  'menu-close': 'ui-close', dismiss: 'ui-close',
  toggle: 'ui-toggle', switch: 'ui-toggle', 'mute-toggle': 'ui-toggle',
  error: 'ui-error', deny: 'ui-error', 'ui-deny': 'ui-error', 'ui-fail': 'ui-error',
  pause: 'ui-pause', 'pause-open': 'ui-pause', 'pause-enter': 'ui-pause',
  resume: 'ui-resume', unpause: 'ui-resume', 'pause-close': 'ui-resume', continue: 'ui-resume',
  ready: 'ui-ready', 'ui-join': 'ui-ready', join: 'ui-ready',
  'ui-go': 'go', 'ui-countdown': 'countdown', 'count-down': 'countdown', count: 'countdown', 'count-beep': 'countdown', tick: 'countdown',
  'go-start': 'go', 'race-go': 'go', 'start-go': 'go', 'minigame-whistle': 'whistle', referee: 'whistle', 'referee-whistle': 'whistle',
  'whistle-final': 'whistle-long', 'full-time': 'whistle-long', fulltime: 'whistle-long', 'end-whistle': 'whistle-long',
  'mini-start': 'minigame-start', 'ball-start': 'minigame-start', 'minigame-go': 'minigame-start', 'pong-start': 'minigame-start', 'game-start': 'minigame-start',
  'mini-end': 'minigame-end', 'ball-end': 'minigame-end', 'minigame-finish': 'minigame-end', 'minigame-result': 'minigame-end',
  'minigame-goal': 'goal', score: 'goal', 'score-goal': 'goal', 'ball-goal': 'goal',
  'bounce-ball': 'ball-hit', 'hit-ball': 'ball-hit', 'ball-bounce': 'ball-hit', 'kick-ball': 'ball-hit',
  'jump-press': 'jump', 'jump-small': 'jump',
  'double-jump': 'jump-big', 'bounce-jump': 'jump-big', 'jump-bounce': 'jump-big', 'spring-jump': 'jump-big',
  'land-hard': 'land', thud: 'land', 'footstep-land': 'land',
  'land-quiet': 'land-soft', step: 'land-soft', footstep: 'land-soft',
  'bounce-pad': 'bounce', bouncepad: 'bounce', trampoline: 'bounce', boing: 'bounce', 'spring-boing': 'bounce',
  'slick-start': 'slick', slip: 'slick', 'ice-slip': 'slick', slippery: 'slick',
  'slide-start': 'slide', 'slide-whoosh': 'slide', 'ice-slide': 'slide',
  magnet: 'magnet-pull', 'magnet-on': 'magnet-pull', 'magnet-loop': 'magnet-pull', pull: 'magnet-pull',
  'magnet-hit': 'magnet-attach', 'magnet-lock': 'magnet-attach', 'magnet-clank': 'magnet-attach',
  'float-on': 'float', glide: 'float', lift: 'float', 'float-start': 'float',
  'respawn-start': 'respawn', revive: 'respawn',
  pick: 'borrow', grab: 'borrow', take: 'borrow', 'borrow-prop': 'borrow', 'borrow-ok': 'borrow', 'ability-borrow': 'borrow', 'prop-borrow': 'borrow',
  apply: 'give', assign: 'give', 'give-prop': 'give', 'give-ok': 'give', 'ability-give': 'give', 'prop-give': 'give',
  reclaim: 'recall', 'clear-effect': 'recall', 'remove-effect': 'recall', 'take-back': 'recall', clear: 'recall',
  invalid: 'fizzle', 'fail-soft': 'fizzle', 'fizzle-out': 'fizzle', 'deny-soft': 'fizzle', wrong: 'fizzle',
  'cycle-prop': 'prop-cycle', 'prop-switch': 'prop-cycle', cycle: 'prop-cycle', 'switch-prop': 'prop-cycle',
  'select-prop': 'prop-select', 'prop-pick': 'prop-select', 'choose-prop': 'prop-select',
  star: 'stardust', sparkle: 'stardust', collect: 'stardust', 'star-dust': 'stardust', 'star-collect': 'stardust', 'stardust-collect': 'stardust', 'star-obtain': 'stardust', 'star-pickup': 'stardust',
  'check-point': 'checkpoint', save: 'checkpoint', 'checkpoint-on': 'checkpoint', 'checkpoint-reached': 'checkpoint',
  gate: 'star-gate', 'gate-open': 'star-gate', portal: 'star-gate', 'door-open': 'star-gate', 'star-door': 'star-gate',
  'gate-press': 'door-press', 'door-press-ok': 'door-press', 'press-door': 'door-press', 'gate-push': 'door-press',
  transition: 'act-change', 'scene-change': 'act-change', 'chapter-transition': 'act-change', 'act-transition': 'act-change',
  lamp: 'star-lamp', 'star-lite': 'star-lamp', 'star-lamp-lit': 'star-lamp', 'finale-lamp': 'star-lamp', 'lamp-lit': 'star-lamp', 'lamp-on': 'star-lamp',
  'windmill-start': 'windmill', 'star-wheel': 'windmill', 'windmill-spin': 'windmill', 'finale-windmill': 'windmill',
  xixi: 'suck', 'xixi-suck': 'suck', vacuum: 'suck', slurp: 'suck', 'suck-in': 'suck',
  'xixi-pop': 'suck-pop', 'pop-out': 'suck-pop', 'fifth-light': 'suck-pop', 'xixi-happy': 'suck-pop',
  'chapter-clear': 'victory', 'act-clear': 'victory', 'clear-chapter': 'victory', win: 'victory',
  'ending-complete': 'complete', 'chapter-complete': 'complete', finish: 'complete', finale: 'complete', credits: 'complete',
  'sticker-get': 'sticker', 'sticker-award': 'sticker', badge: 'sticker', medal: 'sticker',
};

/*
 * 响度校准表：gain=1 时、经主链路后的目标峰值（dBFS ≈ 20*log10(该音色基准峰值 × level)）。
 * 基准峰值由 `test-results/adventure-audio/offline-qa.json`（Edge OfflineAudioContext，44.1kHz）
 * 实测；level = 目标峰值 / 基准峰值，四舍五入到 0.1。目标层级：
 *   UI 轻交互 ~-18..-12 dBFS；玩法反馈 ~-9..-5 dBFS；大事件（通关/终章/星门）~-5..-3 dBFS。
 * 壳层/game.js 会在调用时再乘 gain（0.42~0.9），所以实际峰值按表中值 × gain。
 * 修改基准配方后请用 `public/audio/games/borrowed-wonders/qa.html` 重新测峰值并回填。
 */
const SFX_LEVEL = {
  // UI（目标峰值 0.14–0.46）
  'ui-move': 3.3,
  'ui-click': 2.1,
  'ui-confirm': 2.0,
  'ui-back': 2.3,
  'ui-open': 4.0,
  'ui-close': 3.3,
  'ui-toggle': 2.9,
  'ui-error': 2.7,
  'ui-pause': 2.2,
  'ui-resume': 2.6,
  'ui-ready': 1.9,
  'ui-start': 1.7,
  // 倒计时 / 小游戏（0.38–0.62）
  countdown: 2.4,
  go: 2.4,
  whistle: 1.8,
  'whistle-long': 3.1,
  'minigame-start': 1.8,
  'minigame-end': 1.45,
  goal: 3.3,
  'ball-hit': 2.2,
  // 移动 / 物理（0.34–0.56）
  jump: 8.7,
  'jump-big': 5.2,
  land: 3.1,
  'land-soft': 6.6,
  bounce: 2.6,
  slick: 4.6,
  slide: 10.3,
  'magnet-pull': 2.7,
  'magnet-attach': 2.9,
  float: 4.5,
  respawn: 4.8,
  // 借 / 予 / 物性袋（0.28–0.48）
  borrow: 2.5,
  give: 2.6,
  recall: 3.8,
  fizzle: 4.2,
  'prop-cycle': 4.3,
  'prop-select': 5.6,
  // 世界 / 收集（0.38–0.58）
  stardust: 3.2,
  checkpoint: 2.8,
  'star-gate': 1.95,
  'door-press': 4.7,
  'act-change': 1.65,
  'star-lamp': 3.6,
  windmill: 1.8,
  suck: 2.5,
  'suck-pop': 3.8,
  // 终章（0.52–0.68）
  sticker: 2.7,
  victory: 1.5,
  complete: 1.8,
};

const SFX_NAMES = Object.keys(SFX_PRESETS);

function resolveSfxName(name) {
  if (typeof name !== 'string') return null;
  const key = name.trim().toLowerCase();
  if (!key) return null;
  if (Object.prototype.hasOwnProperty.call(SFX_PRESETS, key)) return key;
  const alias = SFX_ALIASES[key];
  return alias && Object.prototype.hasOwnProperty.call(SFX_PRESETS, alias) ? alias : null;
}

function resolveSceneName(name) {
  if (typeof name !== 'string') return null;
  const key = name.trim().toLowerCase();
  if (!key) return null;
  if (SCENE_NAMES.includes(key)) return key;
  const alias = SCENE_ALIASES[key];
  return alias && SCENE_NAMES.includes(alias) ? alias : null;
}

/* ============================================================================
 * 音乐声部（voices）—— 每个音色都可独立复用；事件 *ev* 已含绝对时间 t 与秒时长 dur
 * ========================================================================== */

function percHit(core, t, o, bus) {
  // 小鼓/拍手类共用的噪声 + 体音
  noiseHit(core, t, { dur: o.noiseDur ?? 0.12, gain: o.noiseGain ?? 0.12, attack: 0.002, type: o.type ?? 'bandpass', f: o.f ?? 1800, q: o.q ?? 1.0, wet: o.wet ?? 0.1, pan: o.pan ?? 0, pink: o.pink }, bus);
  if (o.body) {
    pluck(core, t, { type: 'triangle', f: o.body, f1: o.body * 0.62, dur: o.bodyDur ?? 0.11, gain: o.bodyGain ?? 0.12, attack: 0.002, lowpass: 1600, wet: (o.wet ?? 0.1) * 0.6, pan: o.pan ?? 0 }, bus);
  }
}

const VOICES = {
  /* 八音盒：FM 钟 + 基音 + 极轻的拨片“嗒” */
  musicBox(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.42 : ev.wet;
    const pan = ev.pan == null ? 0 : ev.pan;
    const ring = clamp(Math.max(0.55, ev.dur * 1.9), 0.55, 2.2);
    ev.freqs.forEach((f, i) => {
      const p = pan + (ev.freqs.length > 1 ? (i - (ev.freqs.length - 1) / 2) * 0.12 : 0);
      fmBell(core, ev.t, { f, ratio: 2.0, index: 0.85, dur: ring, gain: 0.2 * g, attack: 0.003, wet, pan: p }, bus);
      pluck(core, ev.t, { type: 'sine', f, dur: ring * 1.05, gain: 0.11 * g, attack: 0.003, lowpass: 5000, wet: wet * 0.8, pan: p }, bus);
      noiseHit(core, ev.t, { dur: 0.016, gain: 0.03 * g, attack: 0.0008, type: 'highpass', f: 5200, wet: wet * 0.3, pan: p }, bus);
    });
  },
  /* 钟琴 / 玻璃质感高音 */
  glock(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.55 : ev.wet;
    const pan = ev.pan == null ? 0 : ev.pan;
    const ring = clamp(ev.dur * 1.6, 0.7, 2.2);
    ev.freqs.forEach((f, i) => {
      const p = pan + (ev.freqs.length > 1 ? (i - (ev.freqs.length - 1) / 2) * 0.18 : 0);
      fmBell(core, ev.t, { f, ratio: 2.76, index: 0.7, dur: ring, gain: 0.15 * g, attack: 0.002, wet, pan: p }, bus);
      pluck(core, ev.t, { type: 'sine', f, dur: ring * 0.75, gain: 0.055 * g, attack: 0.002, wet, pan: p }, bus);
    });
  },
  /* 卡林巴：柔和拨片 + 金属泛音 */
  kalimba(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.3 : ev.wet;
    const pan = ev.pan == null ? 0 : ev.pan;
    ev.freqs.forEach((f, i) => {
      const p = pan + (i % 2 ? 0.16 : -0.12);
      pluck(core, ev.t, { type: 'sine', f, dur: clamp(ev.dur * 1.35, 0.26, 1.0), gain: 0.19 * g, attack: 0.003, lowpass: 4200, wet, pan: p }, bus);
      pluck(core, ev.t, { type: 'sine', f: f * 4, dur: 0.07, gain: 0.045 * g, attack: 0.001, wet: wet * 0.6, pan: p }, bus);
      noiseHit(core, ev.t, { dur: 0.02, gain: 0.02 * g, attack: 0.001, type: 'bandpass', f: 2600, q: 1.6, wet: wet * 0.4, pan: p }, bus);
    });
  },
  /* 马林巴：圆润木琴 */
  marimba(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.28 : ev.wet;
    const pan = ev.pan == null ? 0 : ev.pan;
    ev.freqs.forEach((f, i) => {
      const p = pan + (i % 2 ? 0.14 : -0.1);
      pluck(core, ev.t, { type: 'triangle', f, dur: clamp(ev.dur * 1.1, 0.2, 0.85), gain: 0.24 * g, attack: 0.002, lowpass: 3200, wet, pan: p }, bus);
      pluck(core, ev.t, { type: 'sine', f: f * 4, dur: 0.07, gain: 0.05 * g, attack: 0.001, wet: wet * 0.6, pan: p }, bus);
      noiseHit(core, ev.t, { dur: 0.028, gain: 0.028 * g, attack: 0.001, type: 'lowpass', f: 1400, wet: wet * 0.4, pan: p }, bus);
    });
  },
  /* 电钢（lofi / 蒸汽波）：FM ratio 1 + 三角托底 */
  ep(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.32 : ev.wet;
    const pan = ev.pan == null ? 0 : ev.pan;
    const scale = ev.freqs.length > 1 ? 0.66 : 1;
    const ring = clamp(ev.dur * 1.3, 0.8, 2.4);
    ev.freqs.forEach((f, i) => {
      const p = pan + (i - (ev.freqs.length - 1) / 2) * 0.07;
      fmBell(core, ev.t, { f, ratio: 1, index: 1.05, dur: ring, gain: 0.105 * g * scale, attack: 0.006, wet, pan: p }, bus);
      pluck(core, ev.t, { type: 'triangle', f, dur: ring * 0.8, gain: 0.045 * g * scale, attack: 0.006, lowpass: 1700, wet: wet * 0.7, pan: p }, bus);
    });
  },
  /* 暖 pad：两层微失谐锯齿 + 低通 + 慢起慢落 */
  pad(core, ev, bus) {
    const ctx = core.ctx;
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.35 : ev.wet;
    const dur = Math.max(0.2, ev.dur);
    const attack = Math.min(Math.max(0.05, ev.attack == null ? 0.8 : ev.attack), dur * 0.55);
    const release = Math.max(0.1, ev.release == null ? 1.2 : ev.release);
    const total = dur + release;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(ev.cutoff == null ? 1100 : ev.cutoff, ev.t);
    if (ev.cutoffEnd) filt.frequency.exponentialRampToValueAtTime(ev.cutoffEnd, ev.t + dur);
    filt.Q.value = ev.q == null ? 0.5 : ev.q;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(EPS, ev.t);
    amp.gain.linearRampToValueAtTime(1, ev.t + attack);
    amp.gain.setValueAtTime(1, ev.t + Math.max(attack + 0.02, dur - 0.04));
    amp.gain.linearRampToValueAtTime(EPS, ev.t + total);
    filt.connect(amp);
    emit(core, amp, bus, wet, ev.pan == null ? 0 : ev.pan);
    const scale = ev.freqs.length > 1 ? 0.6 : 1;
    const oscGain = ev.oscGain == null ? 0.06 : ev.oscGain;
    for (const f of ev.freqs) {
      for (const det of [-7, 7]) {
        const osc = ctx.createOscillator();
        osc.type = ev.wave || 'sawtooth';
        osc.frequency.setValueAtTime(f, ev.t);
        osc.detune.setValueAtTime(det, ev.t);
        const og = ctx.createGain();
        og.gain.value = oscGain * g * scale * 0.5;
        osc.connect(og);
        og.connect(filt);
        osc.start(ev.t);
        osc.stop(ev.t + total + 0.05);
      }
    }
  },
  /* 弦乐：更快起音、更亮低通、带轻微颤音 */
  strings(core, ev, bus) {
    const ctx = core.ctx;
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.4 : ev.wet;
    const dur = Math.max(0.2, ev.dur);
    const attack = Math.min(Math.max(0.04, ev.attack == null ? 0.35 : ev.attack), dur * 0.5);
    const release = Math.max(0.1, ev.release == null ? 0.85 : ev.release);
    const total = dur + release;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(ev.cutoff == null ? 2100 : ev.cutoff, ev.t);
    if (ev.cutoffEnd) filt.frequency.exponentialRampToValueAtTime(ev.cutoffEnd, ev.t + dur);
    filt.Q.value = ev.q == null ? 0.45 : ev.q;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(EPS, ev.t);
    amp.gain.linearRampToValueAtTime(1, ev.t + attack);
    amp.gain.setValueAtTime(1, ev.t + Math.max(attack + 0.02, dur - 0.04));
    amp.gain.linearRampToValueAtTime(EPS, ev.t + total);
    filt.connect(amp);
    emit(core, amp, bus, wet, ev.pan == null ? 0 : ev.pan);
    const scale = ev.freqs.length > 1 ? 0.6 : 1;
    const oscGain = ev.oscGain == null ? 0.046 : ev.oscGain;
    ev.freqs.forEach((f, i) => {
      for (const det of [-6, 6]) {
        const osc = ctx.createOscillator();
        osc.type = ev.wave || 'sawtooth';
        osc.frequency.setValueAtTime(f, ev.t);
        osc.detune.setValueAtTime(det, ev.t);
        const og = ctx.createGain();
        og.gain.value = oscGain * g * scale * 0.5;
        osc.connect(og);
        og.connect(filt);
        osc.start(ev.t);
        osc.stop(ev.t + total + 0.05);
      }
      if (i === 0) {
        // 轻微颤音（对一个声部加 LFO；进入所有 osc 的 detune 成本略高，只作用在主音）
        try {
          const lfo = ctx.createOscillator();
          lfo.frequency.value = 4.6;
          const lg = ctx.createGain();
          lg.gain.value = 4.5;
          lfo.connect(lg);
          // 无独立引用所有 osc，改为对滤波频率轻微摆动（不刺耳、极轻）
          lg.connect(filt.detune);
          lfo.start(ev.t);
          lfo.stop(ev.t + total + 0.05);
        } catch (_) {
          /* ignore */
        }
      }
    });
  },
  /* 合唱 / 唱诗 pad：锯齿过 3 个共振峰（aah 元音） */
  choir(core, ev, bus) {
    const ctx = core.ctx;
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.55 : ev.wet;
    const dur = Math.max(0.2, ev.dur);
    const attack = Math.min(Math.max(0.08, ev.attack == null ? 0.5 : ev.attack), dur * 0.5);
    const release = Math.max(0.1, ev.release == null ? 1.05 : ev.release);
    const total = dur + release;
    const input = ctx.createGain();
    input.gain.value = 1;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(EPS, ev.t);
    amp.gain.linearRampToValueAtTime(1, ev.t + attack);
    amp.gain.setValueAtTime(1, ev.t + Math.max(attack + 0.02, dur - 0.04));
    amp.gain.linearRampToValueAtTime(EPS, ev.t + total);
    const formants = [
      [ev.f1 == null ? 730 : ev.f1, 2.2, 1.0],
      [ev.f2 == null ? 1160 : ev.f2, 2.8, 0.62],
      [ev.f3 == null ? 2650 : ev.f3, 3.4, 0.2],
    ];
    for (const [freq, q, mix] of formants) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = freq;
      bp.Q.value = q;
      const bg = ctx.createGain();
      bg.gain.value = mix;
      input.connect(bp);
      bp.connect(bg);
      bg.connect(amp);
    }
    emit(core, amp, bus, wet, ev.pan == null ? 0 : ev.pan);
    const scale = ev.freqs.length > 1 ? 0.6 : 1;
    const oscGain = ev.oscGain == null ? 0.09 : ev.oscGain;
    ev.freqs.forEach((f) => {
      for (const [det, type, mix] of [[-6, 'sawtooth', 0.5], [6, 'sawtooth', 0.5], [0, 'triangle', 0.24]]) {
        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(f, ev.t);
        osc.detune.setValueAtTime(det, ev.t);
        const og = ctx.createGain();
        og.gain.value = oscGain * g * scale * mix;
        osc.connect(og);
        og.connect(input);
        osc.start(ev.t);
        osc.stop(ev.t + total + 0.05);
      }
    });
  },
  /* 贝斯：soft（正弦+八度三角）/ bounce（三角拨弦+正弦） */
  bass(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.06 : ev.wet;
    const style = ev.style || 'soft';
    const dur = Math.max(0.12, ev.dur);
    for (const f of ev.freqs) {
      if (style === 'bounce') {
        const d = clamp(dur * 0.95, 0.16, 0.42);
        pluck(core, ev.t, { type: 'triangle', f, dur: d, gain: 0.14 * g, attack: 0.005, lowpass: 520, q: 0.9, wet, pan: 0 }, bus);
        pluck(core, ev.t, { type: 'sine', f, dur: d * 1.1, gain: 0.12 * g, attack: 0.006, wet, pan: 0 }, bus);
        pluck(core, ev.t, { type: 'triangle', f: f * 2, dur: 0.1, gain: 0.03 * g, attack: 0.004, lowpass: 900, wet: wet * 0.5, pan: 0 }, bus);
      } else if (style === 'picked') {
        pluck(core, ev.t, { type: 'triangle', f, dur: clamp(dur, 0.2, 1.2), gain: 0.13 * g, attack: 0.008, lowpass: 420, q: 1.1, wet, pan: 0 }, bus);
        pluck(core, ev.t, { type: 'sine', f, dur: clamp(dur, 0.2, 1.2), gain: 0.12 * g, attack: 0.01, wet, pan: 0 }, bus);
        pluck(core, ev.t, { type: 'triangle', f: f * 2, dur: 0.14, gain: 0.028 * g, attack: 0.005, lowpass: 800, wet: wet * 0.5, pan: 0 }, bus);
      } else {
        pluck(core, ev.t, { type: 'sine', f, dur: clamp(dur * 1.04, 0.24, 2.6), gain: 0.16 * g, attack: 0.012, wet, pan: 0 }, bus);
        pluck(core, ev.t, { type: 'triangle', f: f * 2, dur: clamp(dur * 0.9, 0.2, 2.2), gain: 0.04 * g, attack: 0.012, lowpass: 700, wet: wet * 0.6, pan: 0 }, bus);
      }
    }
  },
  /* 超低音（长音） */
  sub(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    for (const f of ev.freqs) pluck(core, ev.t, { type: 'sine', f, dur: clamp(ev.dur, 0.3, 3.2), gain: 0.2 * g, attack: 0.02, wet: 0 }, bus);
  },
  /* 主奏：三角波 + 方波 + 八度泛音，玩具合成器感 */
  lead(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.3 : ev.wet;
    const pan = ev.pan == null ? 0 : ev.pan;
    const d = clamp(ev.dur * 1.05, 0.12, 1.6);
    for (const f of ev.freqs) {
      pluck(core, ev.t, { type: 'triangle', f, dur: d, gain: 0.19 * g, attack: 0.006, lowpass: 3200, wet, pan }, bus);
      pluck(core, ev.t, { type: 'square', f, dur: d * 0.85, gain: 0.055 * g, attack: 0.004, lowpass: 2300, wet: wet * 0.8, pan }, bus);
      pluck(core, ev.t, { type: 'sine', f: f * 2, dur: 0.12, gain: 0.04 * g, attack: 0.003, wet: wet * 0.6, pan }, bus);
    }
  },
  /* 琶音拨片：短促三角/正弦 */
  arp(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.28 : ev.wet;
    const pan = ev.pan == null ? 0 : ev.pan;
    const d = clamp(ev.dur * 0.95, 0.09, 0.5);
    for (const f of ev.freqs) {
      pluck(core, ev.t, { type: 'triangle', f, dur: d, gain: 0.14 * g, attack: 0.003, lowpass: 2600, wet, pan }, bus);
      pluck(core, ev.t, { type: 'sine', f: f * 2, dur: 0.09, gain: 0.035 * g, attack: 0.002, wet: wet * 0.8, pan }, bus);
    }
  },
  /* 电子拨片（小游戏）：更亮更快 */
  pulse(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.22 : ev.wet;
    const pan = ev.pan == null ? 0 : ev.pan;
    const d = clamp(ev.dur * 0.9, 0.07, 0.32);
    for (const f of ev.freqs) {
      pluck(core, ev.t, { type: 'square', f, dur: d, gain: 0.075 * g, attack: 0.003, lowpass: 2600, q: 0.9, wet, pan }, bus);
      pluck(core, ev.t, { type: 'triangle', f: f * 0.5, dur: d * 1.1, gain: 0.085 * g, attack: 0.003, lowpass: 1600, wet: wet * 0.7, pan }, bus);
    }
  },
  /* 竖琴式滚奏（终章） */
  harp(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const wet = ev.wet == null ? 0.42 : ev.wet;
    const pan = ev.pan == null ? 0 : ev.pan;
    ev.freqs.forEach((f, i) => {
      pluck(core, ev.t, { type: 'triangle', f, dur: clamp(ev.dur * 1.2, 0.35, 1.4), gain: 0.125 * g, attack: 0.004, lowpass: 3600, wet, pan: pan + (i - (ev.freqs.length - 1) / 2) * 0.1 }, bus);
      pluck(core, ev.t, { type: 'sine', f: f * 2, dur: 0.16, gain: 0.04 * g, attack: 0.003, wet: wet * 0.7, pan }, bus);
    });
  },
  /* ------------------------------ 打击 / 效果 ------------------------------ */
  kick(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    thump(core, ev.t, { f0: 126, f1: 43, dur: 0.25, gain: 0.34 * g, attack: 0.002, drive: 1.5, wet: 0.02 }, bus);
    noiseHit(core, ev.t, { dur: 0.012, gain: 0.04 * g, attack: 0.0008, type: 'highpass', f: 1800, wet: 0.02 }, bus);
    pluck(core, ev.t, { type: 'triangle', f: 150, f1: 62, dur: 0.07, gain: 0.06 * g, attack: 0.002, lowpass: 500, wet: 0 }, bus);
  },
  kickSoft(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    thump(core, ev.t, { f0: 100, f1: 42, dur: 0.22, gain: 0.26 * g, attack: 0.004, drive: 1.15, wet: 0.02 }, bus);
    noiseHit(core, ev.t, { dur: 0.016, gain: 0.02 * g, attack: 0.001, type: 'lowpass', f: 700, wet: 0.02 }, bus);
  },
  snare(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const pan = ev.pan == null ? 0 : ev.pan;
    percHit(core, ev.t, { noiseDur: 0.15, noiseGain: 0.14 * g, type: 'bandpass', f: 1900, q: 0.9, body: 188, bodyGain: 0.13 * g, bodyDur: 0.1, wet: 0.1, pan }, bus);
    noiseHit(core, ev.t, { dur: 0.08, gain: 0.06 * g, type: 'highpass', f: 4200, wet: 0.12, pan }, bus);
  },
  snareSoft(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const pan = ev.pan == null ? 0 : ev.pan;
    percHit(core, ev.t, { noiseDur: 0.16, noiseGain: 0.085 * g, type: 'bandpass', f: 1500, q: 0.8, body: 170, bodyGain: 0.08 * g, bodyDur: 0.1, wet: 0.12, pan, pink: true }, bus);
    noiseHit(core, ev.t, { dur: 0.12, gain: 0.03 * g, type: 'highpass', f: 3600, wet: 0.14, pan }, bus);
  },
  clap(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const pan = ev.pan == null ? 0 : ev.pan;
    for (const [dt, gg] of [[0, 1], [0.011, 0.8], [0.023, 0.9], [0.04, 0.55]]) {
      noiseHit(core, ev.t + dt, { dur: 0.05, gain: 0.09 * g * gg, attack: 0.001, type: 'bandpass', f: 1300, q: 1.4, wet: 0.14, pan }, bus);
    }
    noiseHit(core, ev.t, { dur: 0.18, gain: 0.035 * g, attack: 0.006, type: 'highpass', f: 2600, wet: 0.16, pan }, bus);
  },
  hat(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    noiseHit(core, ev.t, { dur: ev.open ? 0.24 : 0.038, gain: (ev.open ? 0.08 : 0.085) * g, attack: 0.001, type: 'highpass', f: ev.open ? 6400 : 7600, wet: 0.06, pan: ev.pan == null ? 0.16 : ev.pan }, bus);
  },
  hatOpen(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    noiseHit(core, ev.t, { dur: 0.28, gain: 0.08 * g, attack: 0.003, type: 'highpass', f: 6200, wet: 0.1, pan: ev.pan == null ? 0.2 : ev.pan }, bus);
  },
  shaker(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    noiseHit(core, ev.t, { dur: 0.075, gain: 0.075 * g, attack: 0.014, type: 'bandpass', f: 5200, q: 1.1, wet: 0.08, pan: ev.pan == null ? -0.22 : ev.pan }, bus);
  },
  tamb(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const pan = ev.pan == null ? 0.24 : ev.pan;
    noiseHit(core, ev.t, { dur: 0.16, gain: 0.1 * g, attack: 0.004, type: 'highpass', f: 5600, wet: 0.12, pan }, bus);
    noiseHit(core, ev.t, { dur: 0.14, gain: 0.045 * g, attack: 0.006, type: 'bandpass', f: 8200, q: 1.4, wet: 0.14, pan }, bus);
  },
  rim(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const pan = ev.pan == null ? -0.14 : ev.pan;
    pluck(core, ev.t, { type: 'triangle', f: 1450, f1: 980, dur: 0.035, gain: 0.13 * g, attack: 0.001, lowpass: 3400, wet: 0.1, pan }, bus);
    noiseHit(core, ev.t, { dur: 0.022, gain: 0.075 * g, attack: 0.001, type: 'highpass', f: 3200, wet: 0.08, pan }, bus);
  },
  tick(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const pan = ev.pan == null ? 0.18 : ev.pan;
    pluck(core, ev.t, { type: 'triangle', f: 1180, f1: 1040, dur: 0.04, gain: 0.09 * g, attack: 0.001, lowpass: 3000, wet: 0.18, pan }, bus);
    noiseHit(core, ev.t, { dur: 0.018, gain: 0.035 * g, attack: 0.001, type: 'bandpass', f: 2600, q: 1.6, wet: 0.14, pan }, bus);
  },
  tock(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const pan = ev.pan == null ? -0.18 : ev.pan;
    pluck(core, ev.t, { type: 'triangle', f: 760, f1: 640, dur: 0.06, gain: 0.1 * g, attack: 0.001, lowpass: 2200, wet: 0.2, pan }, bus);
    noiseHit(core, ev.t, { dur: 0.02, gain: 0.03 * g, attack: 0.001, type: 'bandpass', f: 1700, q: 1.4, wet: 0.14, pan }, bus);
  },
  bell(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    const pan = ev.pan == null ? 0.08 : ev.pan;
    ev.freqs.forEach((f, i) => {
      fmBell(core, ev.t, { f, ratio: 2.35, index: 1.35, dur: clamp(ev.dur == null ? 2.0 : ev.dur, 1.2, 4.0), gain: 0.1 * g * (i ? 0.6 : 1), attack: 0.004, wet: ev.wet == null ? 0.5 : ev.wet, pan }, bus);
      fmBell(core, ev.t, { f: f * 2.01, ratio: 2, index: 0.7, dur: 1.2, gain: 0.028 * g, attack: 0.003, wet: 0.45, pan }, bus);
      pluck(core, ev.t, { type: 'sine', f: f * 0.5, dur: clamp(ev.dur == null ? 2.2 : ev.dur, 1.2, 4.0), gain: 0.055 * g, attack: 0.01, wet: 0.22, pan }, bus);
    });
  },
  bellDeep(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    ev.freqs.forEach((f, i) => {
      fmBell(core, ev.t, { f, ratio: 2.42, index: 1.7, dur: clamp(ev.dur == null ? 3.0 : ev.dur, 1.8, 5.5), gain: 0.09 * g * (i ? 0.55 : 1), attack: 0.006, wet: ev.wet == null ? 0.58 : ev.wet, pan: ev.pan == null ? 0 : ev.pan }, bus);
      pluck(core, ev.t, { type: 'sine', f: f * 0.5, dur: clamp(ev.dur == null ? 3.0 : ev.dur, 1.6, 5.0), gain: 0.045 * g, attack: 0.012, wet: 0.2 }, bus);
      fmBell(core, ev.t, { f: f * 3.01, ratio: 2, index: 0.8, dur: 1.5, gain: 0.024 * g, attack: 0.004, wet: 0.5 }, bus);
    });
  },
  taiko(core, ev, bus) {
    const g = ev.gain == null ? 1 : ev.gain;
    thump(core, ev.t, { f0: 94, f1: 44, dur: 0.42, gain: 0.26 * g, attack: 0.004, drive: 1.6, wet: 0.1 }, bus);
    noiseHit(core, ev.t, { dur: 0.14, gain: 0.055 * g, attack: 0.004, type: 'lowpass', f: 520, wet: 0.14 }, bus);
    pluck(core, ev.t, { type: 'sine', f: 120, f1: 60, dur: 0.2, gain: 0.08 * g, attack: 0.004, wet: 0.05 }, bus);
  },
  swell(core, ev, bus) {
    // 反向钹/噪声渐强（用于段落切换）
    const g = ev.gain == null ? 1 : ev.gain;
    const dur = clamp(ev.dur == null ? 1.8 : ev.dur, 0.5, 3.5);
    noiseHit(core, ev.t, { dur, gain: 0.11 * g, attack: dur * 0.85, hold: 0.0, release: 0.25, type: 'bandpass', f: 2200, f1: 6800, q: 0.8, wet: 0.35 }, bus);
    noiseHit(core, ev.t, { dur, gain: 0.06 * g, attack: dur * 0.9, hold: 0.0, release: 0.2, type: 'highpass', f: 5200, wet: 0.3 }, bus);
  },
  sparkle(core, ev, bus) {
    // 高音小星点簇：按事件 freqs 顺序快速依次响起
    const g = ev.gain == null ? 1 : ev.gain;
    const list = ev.freqs || [2637.02, 3135.96, 3951.07];
    list.forEach((f, i) => {
      fmBell(core, ev.t + i * 0.045, { f, ratio: 2.5, index: 0.8, dur: 0.55, gain: 0.06 * g, attack: 0.002, wet: 0.5, pan: ev.pan == null ? (i % 2 ? 0.3 : -0.25) : ev.pan }, bus);
    });
  },
  air(core, ev, bus) {
    // 轻气流（转场 / 段落开头）
    const g = ev.gain == null ? 1 : ev.gain;
    noiseHit(core, ev.t, { dur: ev.dur == null ? 1.2 : ev.dur, gain: 0.06 * g, attack: 0.35, hold: 0.1, release: 0.4, type: 'bandpass', f: 700, f1: 3000, q: 0.9, wet: 0.35 }, bus);
  },
};

/* ============================================================================
 * 曲目定义
 *   每个 build(add) 用拍为单位写谱；add(beat, voice, ev) 会由 compileTrack 换算成秒。
 *   ev: { notes: ['D5', ...] | 频率数组, beats: 持续拍数, gain, pan, wet, ...voice 参数 }
 * ========================================================================== */

/* 音名和弦表（不同调/风格用不同前缀避免混淆） */
const CHORDS = {
  // D 大调（hub / ending）
  D: ['D3', 'A3', 'F#4', 'A4'],
  'D/F#': ['F#2', 'D3', 'A3', 'F#4'],
  Bm7: ['B2', 'F#3', 'A3', 'D4'],
  G: ['G2', 'D3', 'B3', 'F#4'],
  A: ['A2', 'E3', 'C#4', 'E4'],
  Em7: ['E2', 'B2', 'D3', 'G3'],
  'F#m7': ['F#2', 'C#3', 'E3', 'A3'],
  // G 大调 lofi（shop）
  Gmaj7: ['G2', 'D3', 'B3', 'F#4'],
  Em7g: ['E2', 'B2', 'D3', 'G3'],
  Cmaj7g: ['C3', 'G3', 'B3', 'E4'],
  D7sus: ['D3', 'A3', 'C4', 'G4'],
  Dg: ['D3', 'A3', 'D4', 'F#4'],
  Bm7g: ['B2', 'F#3', 'A3', 'D4'],
  Am7g: ['A2', 'E3', 'G3', 'C4'],
  'D/F#g': ['F#2', 'D3', 'A3', 'D4'],
  // A 大调（market / minigame）
  Aa: ['A2', 'E3', 'A3', 'C#4'],
  'E/G#': ['G#2', 'E3', 'B3', 'E4'],
  'F#m': ['F#2', 'C#3', 'F#3', 'A3'],
  Da: ['D3', 'A3', 'D4', 'F#4'],
  'A/C#': ['C#3', 'A3', 'C#4', 'E4'],
  Bm7a: ['B2', 'F#3', 'A3', 'D4'],
  Ea: ['E2', 'B2', 'E3', 'G#3'],
  // E 小调（tower）
  Em: ['E2', 'B2', 'E3', 'G3'],
  Cmaj7e: ['C3', 'G3', 'B3', 'E4'],
  Am7e: ['A2', 'E3', 'G3', 'C4'],
  Bsus4: ['B2', 'F#3', 'B3', 'E4'],
  Ge: ['G2', 'D3', 'G3', 'B3'],
  Bm7e: ['B2', 'F#3', 'A3', 'D4'],
  De: ['D3', 'A3', 'D4', 'F#4'],
};

/* 给 build(add) 用的小工具 */
function melody(add, voice, bar, list, opts = {}) {
  const base = bar * 4;
  for (const item of list) {
    const b = item[0];
    const name = item[1];
    const g = item[2] == null ? 1 : item[2];
    if (name == null) continue;
    const beats = item[3] == null ? (opts.beats == null ? 0.5 : opts.beats) : item[3];
    add(base + b, voice, { notes: Array.isArray(name) ? name : [name], beats, gain: g * (opts.gain == null ? 1 : opts.gain), pan: opts.pan == null ? 0 : opts.pan, wet: opts.wet });
  }
}
function chordAt(add, voice, bar, bars, notes, opts = {}) {
  add(bar * 4, voice, { notes, beats: bars * 4, gain: opts.gain == null ? 1 : opts.gain, pan: opts.pan == null ? 0 : opts.pan, wet: opts.wet, attack: opts.attack, release: opts.release, cutoff: opts.cutoff, cutoffEnd: opts.cutoffEnd, q: opts.q, wave: opts.wave, oscGain: opts.oscGain });
}
function hits(add, bar, list, opts = {}) {
  for (const item of list) {
    const b = item[0];
    const voice = item[1];
    const g = item[2] == null ? 1 : item[2];
    add(bar * 4 + b, voice, { gain: g * (opts.gain == null ? 1 : opts.gain), pan: opts.pan, open: item[3] === 'open' });
  }
}

/* ----------------------------------------------------------------------------
 * hub — 标题 / 大厅「借一点星光」：D 大调 84 BPM，16 小节（45.7s）
 * -------------------------------------------------------------------------- */
function buildHub(add) {
  // 和弦：A 段 8 小节 + B 段 8 小节
  const prog = ['D', 'Bm7', 'G', 'A', 'D/F#', 'Bm7', 'Em7', 'A', 'G', 'A', 'F#m7', 'Bm7', 'G', 'A', 'D', 'D'];
  const bassRoot = { D: 'D2', Bm7: 'B2', G: 'G2', A: 'A2', 'D/F#': 'F#2', Em7: 'E2', 'F#m7': 'F#2' };
  const fifth = { D: 'A2', Bm7: 'F#2', G: 'D2', A: 'E2', 'D/F#': 'A2', Em7: 'B2', 'F#m7': 'C#3' };

  // 暖 pad：全程
  prog.forEach((c, i) => {
    chordAt(add, 'pad', i, 1, CHORDS[c], { gain: i >= 8 ? 0.9 : 0.78, attack: 0.85, release: 1.5, cutoff: i >= 8 ? 1350 : 1050, cutoffEnd: i >= 8 ? 1500 : 1150, oscGain: 0.048 });
  });
  // B 段弦乐薄层
  for (let i = 8; i < 16; i += 1) {
    chordAt(add, 'strings', i, 1, up(CHORDS[prog[i]], 12).slice(1, 4), { gain: 0.55, attack: 0.5, release: 0.9, cutoff: 2200, oscGain: 0.03 });
  }
  // 电钢：第 5 小节起加入，A 段 2/4 拍轻切，B 段加密
  for (let i = 4; i < 16; i += 1) {
    const epNotes = up(CHORDS[prog[i]], 12).slice(1, 4);
    if (i < 8) {
      add(i * 4 + 1.5, 'ep', { notes: epNotes, beats: 0.9, gain: 0.58, wet: 0.32 });
      add(i * 4 + 3.25, 'ep', { notes: epNotes, beats: 0.6, gain: 0.42, wet: 0.32 });
    } else {
      add(i * 4 + 0.5, 'ep', { notes: epNotes, beats: 0.7, gain: 0.5, wet: 0.34 });
      add(i * 4 + 1.75, 'ep', { notes: epNotes, beats: 0.6, gain: 0.36, wet: 0.34 });
      add(i * 4 + 2.75, 'ep', { notes: epNotes, beats: 0.7, gain: 0.5, wet: 0.34 });
      add(i * 4 + 3.5, 'ep', { notes: epNotes.slice(1, 3), beats: 0.4, gain: 0.32, wet: 0.34 });
    }
  }
  // 低音：前 2 小节轻进入
  prog.forEach((c, i) => {
    if (i < 2) {
      add(i * 4 + 0, 'bass', { notes: [bassRoot[c]], beats: 1.7, gain: 0.82 });
      add(i * 4 + 2, 'bass', { notes: [bassRoot[c]], beats: 1.4, gain: 0.7 });
    } else {
      add(i * 4 + 0, 'bass', { notes: [bassRoot[c]], beats: 1.6, gain: 0.95 });
      add(i * 4 + 2, 'bass', { notes: [bassRoot[c]], beats: 1.2, gain: 0.82 });
      add(i * 4 + 3.5, 'bass', { notes: [fifth[c]], beats: 0.4, gain: 0.58 });
    }
  });

  // 八音盒主旋律（A 段）
  melody(add, 'musicBox', 0, [
    [0, 'F#5', 0.95], [0.5, 'A5', 0.8], [1, 'D6', 1], [1.5, 'A5', 0.72], [2, 'F#5', 0.88], [2.5, 'E5', 0.7], [3, 'D5', 0.88], [3.5, 'E5', 0.7],
  ]);
  melody(add, 'musicBox', 1, [
    [0, 'D5', 0.88], [0.5, 'F#5', 0.8], [1, 'B5', 1], [1.5, 'A5', 0.75], [2, 'F#5', 0.85], [2.75, 'D5', 0.68], [3.5, 'F#5', 0.78],
  ]);
  melody(add, 'musicBox', 2, [
    [0, 'G5', 0.95], [0.5, 'B5', 0.85], [1, 'D6', 1], [1.5, 'B5', 0.74], [2, 'G5', 0.88], [2.5, 'F#5', 0.72], [3, 'E5', 0.85], [3.5, 'D5', 0.68],
  ]);
  melody(add, 'musicBox', 3, [
    [0, 'E5', 0.9], [0.5, 'A5', 0.85], [1, 'C#6', 1], [1.5, 'A5', 0.74], [2, 'E5', 0.85], [2.75, 'C#5', 0.66], [3.25, 'E5', 0.72],
  ]);
  melody(add, 'musicBox', 4, [
    [0, 'A5', 0.9], [0.5, 'D6', 0.86], [1, 'F#6', 1], [1.5, 'D6', 0.74], [2, 'A5', 0.86], [2.5, 'F#5', 0.7], [3, 'D5', 0.85], [3.5, 'F#5', 0.72],
  ]);
  melody(add, 'musicBox', 5, [
    [0, 'F#5', 0.9], [0.5, 'B5', 0.82], [1, 'D6', 1], [1.5, 'B5', 0.74], [2, 'A5', 0.86], [2.5, 'F#5', 0.72], [3, 'D5', 0.8], [3.5, 'F#5', 0.72],
  ]);
  melody(add, 'musicBox', 6, [
    [0, 'E5', 0.9], [0.5, 'G5', 0.8], [1, 'B5', 0.95], [1.5, 'G5', 0.74], [2, 'E5', 0.85], [2.5, 'D5', 0.68], [3, 'B4', 0.78], [3.5, 'D5', 0.68],
  ]);
  melody(add, 'musicBox', 7, [
    [0, 'C#5', 0.86], [0.5, 'E5', 0.8], [1, 'A5', 0.95], [1.5, 'E5', 0.74], [2, 'C#5', 0.85], [2.5, 'E5', 0.74], [3, 'A5', 0.9], [3.5, 'B5', 0.76],
  ]);
  // B 段旋律
  melody(add, 'musicBox', 8, [
    [0, 'D6', 0.95], [0.5, 'B5', 0.8], [1, 'G5', 0.9], [1.5, 'B5', 0.8], [2, 'D6', 0.95], [2.5, 'E6', 0.86], [3, 'D6', 0.9], [3.5, 'B5', 0.75],
  ]);
  melody(add, 'musicBox', 9, [
    [0, 'C#6', 0.95], [0.5, 'A5', 0.8], [1, 'E5', 0.9], [1.5, 'A5', 0.8], [2, 'C#6', 0.95], [2.5, 'D6', 0.85], [3, 'C#6', 0.9], [3.5, 'A5', 0.75],
  ]);
  melody(add, 'musicBox', 10, [
    [0, 'A5', 0.9], [0.5, 'F#5', 0.8], [1, 'C#6', 0.95], [1.5, 'A5', 0.8], [2, 'F#5', 0.9], [2.5, 'A5', 0.8], [3, 'C#6', 0.9], [3.5, 'E6', 0.8],
  ]);
  melody(add, 'musicBox', 11, [
    [0, 'B5', 0.9], [0.5, 'F#5', 0.8], [1, 'D6', 0.95], [1.5, 'B5', 0.8], [2, 'F#5', 0.85], [2.5, 'B5', 0.8], [3, 'D6', 0.9], [3.5, 'A5', 0.75],
  ]);
  melody(add, 'musicBox', 12, [
    [0, 'G5', 0.9], [0.5, 'B5', 0.8], [1, 'D6', 0.95], [1.5, 'G6', 0.9], [2, 'D6', 0.86], [2.5, 'B5', 0.8], [3, 'G5', 0.85], [3.5, 'B5', 0.75],
  ]);
  melody(add, 'musicBox', 13, [
    [0, 'A5', 0.9], [0.5, 'C#6', 0.85], [1, 'E6', 0.95], [1.5, 'C#6', 0.8], [2, 'A5', 0.86], [2.5, 'E5', 0.8], [3, 'A5', 0.85], [3.5, 'C#6', 0.8],
  ]);
  melody(add, 'musicBox', 14, [
    [0, 'D6', 0.95], [0.5, 'A5', 0.8], [1, 'F#5', 0.9], [1.5, 'A5', 0.8], [2, 'D6', 0.95], [2.5, 'F#6', 0.86], [3, 'E6', 0.86], [3.5, 'D6', 0.8],
  ]);
  melody(add, 'musicBox', 15, [
    [0, 'A5', 0.86], [0.5, 'F#5', 0.8], [1, 'D5', 0.86], [1.5, 'F#5', 0.74], [2, 'A5', 0.86], [2.5, 'D6', 0.9], [3, 'A5', 0.8], [3.5, 'F#5', 0.7],
  ]);
  // 轻卡林巴琶音（B 段，第 9–16 小节，八分）
  const arpNotes = {
    G: ['G4', 'B4', 'D5', 'B4'], A: ['A4', 'C#5', 'E5', 'C#5'], 'F#m7': ['F#4', 'A4', 'C#5', 'A4'], Bm7: ['B4', 'D5', 'F#5', 'D5'], D: ['D5', 'F#5', 'A5', 'F#5'],
  };
  for (let i = 8; i < 16; i += 1) {
    const pat = arpNotes[prog[i]] || arpNotes.D;
    for (let k = 0; k < 8; k += 1) {
      add(i * 4 + k * 0.5, 'kalimba', { notes: [pat[k % 4]], beats: 0.5, gain: 0.33 + (k % 2 ? 0 : 0.06), pan: k % 2 ? 0.22 : -0.2, wet: 0.32 });
    }
  }
  // 星点 / 钟琴点缀
  add(8 * 4 + 0, 'glock', { notes: ['D6', 'A6'], beats: 1.2, gain: 0.55, wet: 0.5 });
  add(12 * 4 + 0, 'glock', { notes: ['B5', 'D6', 'G6'], beats: 1.2, gain: 0.5, wet: 0.5 });
  add(15 * 4 + 3.5, 'sparkle', { notes: ['D6', 'F#6', 'A6', 'D7'], gain: 0.8 });
  add(4 * 4 + 3.5, 'sparkle', { notes: ['A6', 'D7', 'F#7'], gain: 0.42 });
  add(0, 'air', { beats: 4, gain: 0.9 });

  // 打击：第 3 小节起轻 shaker，5–8 小节 lofi 轻鼓，9–12 小节加刷子，13–16 小节加 clap/tamb
  for (let bar = 2; bar < 16; bar += 1) {
    const strength = bar < 4 ? 0.5 : bar < 8 ? 0.8 : bar < 12 ? 0.9 : 1;
    for (let k = 0; k < 8; k += 1) {
      hits(add, bar, [[k * 0.5, 'shaker', (k % 2 ? 0.55 : 0.9) * strength]]);
    }
  }
  for (let bar = 4; bar < 16; bar += 1) {
    if (bar < 8) {
      hits(add, bar, [[0, 'kickSoft', 0.95], [2.5, 'kickSoft', 0.7], [2, 'rim', 0.8]]);
    } else if (bar < 12) {
      hits(add, bar, [[0, 'kickSoft', 1], [2, 'kickSoft', 0.72], [2, 'snareSoft', 0.72], [3.5, 'rim', 0.55], [1.5, 'kickSoft', 0.45]]);
    } else {
      hits(add, bar, [[0, 'kickSoft', 1], [2.5, 'kickSoft', 0.75], [2, 'snareSoft', 0.8], [2, 'clap', 0.36], [3.5, 'rim', 0.5]]);
    }
  }
  add(12 * 4 + 3.5, 'hatOpen', { gain: 0.7 });
  add(15 * 4 + 2, 'swell', { beats: 2, gain: 0.55 });
}

/* 把一条旋律按半音移调后交给另一个声部（八度叠奏 / 主奏加倍） */
function dupMelody(add, voice, bar, list, semis, gain, opts = {}) {
  const base = bar * 4;
  const mul = Math.pow(2, semis / 12);
  for (const item of list) {
    const b = item[0];
    const name = item[1];
    const g = item[2] == null ? 1 : item[2];
    if (name == null || Array.isArray(name)) continue;
    add(base + b, voice, {
      notes: [noteFreq(name) * mul],
      beats: opts.beats == null ? 0.5 : opts.beats,
      gain: g * gain,
      pan: opts.pan == null ? 0 : opts.pan,
      wet: opts.wet,
    });
  }
}

/* ----------------------------------------------------------------------------
 * shop — 借物铺「打烊后的八音盒」：G 大调 88 BPM，16 小节（43.6s）
 * 温暖 lofi：电钢切分 + 八音盒/卡林巴 + 软贝斯 + 雨声
 * -------------------------------------------------------------------------- */
function buildShop(add) {
  const prog = ['Gmaj7', 'Em7g', 'Cmaj7g', 'D7sus', 'Gmaj7', 'Bm7g', 'Cmaj7g', 'Dg', 'Em7g', 'Cmaj7g', 'Gmaj7', 'D/F#g', 'Em7g', 'Cmaj7g', 'Am7g', 'D7sus'];
  const root = { Gmaj7: 'G2', Em7g: 'E2', Cmaj7g: 'C2', D7sus: 'D2', Dg: 'D2', Bm7g: 'B2', 'D/F#g': 'F#2', Am7g: 'A2' };
  const fifth = { Gmaj7: 'D2', Em7g: 'B2', Cmaj7g: 'G2', D7sus: 'A2', Dg: 'A2', Bm7g: 'F#2', 'D/F#g': 'A2', Am7g: 'E2' };

  prog.forEach((c, i) => {
    chordAt(add, 'pad', i, 1, CHORDS[c], { gain: i >= 8 ? 0.82 : 0.7, attack: 0.8, release: 1.4, cutoff: i >= 8 ? 1250 : 980, cutoffEnd: i >= 8 ? 1400 : 1080, oscGain: 0.046 });
  });
  for (let i = 8; i < 16; i += 1) {
    chordAt(add, 'strings', i, 1, up(CHORDS[prog[i]], 12).slice(1, 4), { gain: 0.48, attack: 0.5, release: 0.9, cutoff: 2100, oscGain: 0.028 });
  }
  // 电钢切分
  for (let i = 0; i < 16; i += 1) {
    const epNotes = up(CHORDS[prog[i]], 12).slice(1, 4);
    if (i < 8) {
      add(i * 4 + 1.5, 'ep', { notes: epNotes, beats: 0.9, gain: 0.52, wet: 0.34 });
      add(i * 4 + 3.25, 'ep', { notes: epNotes, beats: 0.6, gain: 0.38, wet: 0.34 });
    } else {
      add(i * 4 + 0.5, 'ep', { notes: epNotes, beats: 0.7, gain: 0.46, wet: 0.34 });
      add(i * 4 + 1.75, 'ep', { notes: epNotes, beats: 0.6, gain: 0.34, wet: 0.34 });
      add(i * 4 + 2.75, 'ep', { notes: epNotes, beats: 0.7, gain: 0.48, wet: 0.34 });
      add(i * 4 + 3.5, 'ep', { notes: epNotes.slice(1, 3), beats: 0.4, gain: 0.3, wet: 0.34 });
    }
  }
  // 软贝斯
  prog.forEach((c, i) => {
    const r = root[c];
    const f = fifth[c];
    if (i < 8) {
      add(i * 4 + 0, 'bass', { notes: [r], beats: 1.5, gain: 0.9, style: 'picked' });
      add(i * 4 + 1.75, 'bass', { notes: [r], beats: 0.6, gain: 0.6, style: 'picked' });
      add(i * 4 + 2.5, 'bass', { notes: [r], beats: 1.0, gain: 0.82, style: 'picked' });
      add(i * 4 + 3.5, 'bass', { notes: [f], beats: 0.4, gain: 0.5, style: 'picked' });
    } else {
      add(i * 4 + 0, 'bass', { notes: [r], beats: 1.2, gain: 0.9, style: 'picked' });
      add(i * 4 + 1, 'bass', { notes: [r], beats: 0.6, gain: 0.6, style: 'picked' });
      add(i * 4 + 1.75, 'bass', { notes: [f], beats: 0.5, gain: 0.5, style: 'picked' });
      add(i * 4 + 2.5, 'bass', { notes: [r], beats: 0.9, gain: 0.82, style: 'picked' });
      add(i * 4 + 3.5, 'bass', { notes: [f], beats: 0.4, gain: 0.52, style: 'picked' });
    }
  });
  // 八音盒主旋律
  melody(add, 'musicBox', 0, [[0, 'D5', 0.9], [0.5, 'G5', 0.85], [1, 'B5', 1], [1.5, 'A5', 0.75], [2, 'G5', 0.85], [2.5, 'F#5', 0.7], [3, 'E5', 0.8], [3.5, 'D5', 0.7]]);
  melody(add, 'musicBox', 1, [[0, 'E5', 0.9], [0.5, 'G5', 0.8], [1, 'B5', 0.95], [1.5, 'G5', 0.75], [2, 'E5', 0.85], [2.5, 'D5', 0.7], [3, 'B4', 0.8], [3.5, 'D5', 0.7]]);
  melody(add, 'musicBox', 2, [[0, 'C5', 0.85], [0.5, 'E5', 0.8], [1, 'G5', 0.95], [1.5, 'E5', 0.75], [2, 'G5', 0.9], [2.5, 'A5', 0.8], [3, 'B5', 0.9], [3.5, 'A5', 0.75]]);
  melody(add, 'musicBox', 3, [[0, 'A5', 0.9], [0.5, 'G5', 0.8], [1, 'E5', 0.85], [1.5, 'D5', 0.75], [2, 'E5', 0.85], [2.5, 'F#5', 0.8], [3, 'A5', 0.9], [3.5, 'D6', 0.85]]);
  melody(add, 'musicBox', 4, [[0, 'B5', 0.95], [0.5, 'A5', 0.8], [1, 'G5', 0.9], [1.5, 'F#5', 0.75], [2, 'G5', 0.85], [2.5, 'B5', 0.85], [3, 'D6', 0.95], [3.5, 'B5', 0.8]]);
  melody(add, 'musicBox', 5, [[0, 'A5', 0.9], [0.5, 'F#5', 0.8], [1, 'D5', 0.9], [1.5, 'F#5', 0.8], [2, 'A5', 0.9], [2.5, 'B5', 0.85], [3, 'A5', 0.85], [3.5, 'F#5', 0.75]]);
  melody(add, 'musicBox', 6, [[0, 'G5', 0.9], [0.5, 'E5', 0.8], [1, 'G5', 0.85], [1.5, 'B5', 0.85], [2, 'C6', 0.95], [2.5, 'B5', 0.8], [3, 'G5', 0.85], [3.5, 'E5', 0.75]]);
  melody(add, 'musicBox', 7, [[0, 'F#5', 0.9], [0.5, 'A5', 0.85], [1, 'D6', 0.95], [1.5, 'A5', 0.8], [2, 'F#5', 0.85], [2.5, 'E5', 0.75], [3, 'D5', 0.85], [3.5, 'A4', 0.7]]);
  melody(add, 'musicBox', 8, [[0, 'B5', 0.9], [0.5, 'G5', 0.8], [1, 'E5', 0.9], [1.5, 'G5', 0.8], [2, 'B5', 0.9], [2.5, 'D6', 0.9], [3, 'B5', 0.85], [3.5, 'A5', 0.75]]);
  melody(add, 'musicBox', 9, [[0, 'G5', 0.9], [0.5, 'E5', 0.8], [1, 'C5', 0.85], [1.5, 'E5', 0.8], [2, 'G5', 0.9], [2.5, 'A5', 0.85], [3, 'G5', 0.85], [3.5, 'E5', 0.75]]);
  melody(add, 'musicBox', 10, [[0, 'D5', 0.9], [0.5, 'G5', 0.85], [1, 'B5', 0.95], [1.5, 'A5', 0.8], [2, 'G5', 0.85], [2.5, 'F#5', 0.75], [3, 'G5', 0.9], [3.5, 'B5', 0.85]]);
  melody(add, 'musicBox', 11, [[0, 'A5', 0.9], [0.5, 'F#5', 0.8], [1, 'D5', 0.85], [1.5, 'F#5', 0.8], [2, 'A5', 0.9], [2.5, 'B5', 0.85], [3, 'A5', 0.85], [3.5, 'F#5', 0.75]]);
  melody(add, 'musicBox', 12, [[0, 'E5', 0.9], [0.5, 'G5', 0.8], [1, 'B5', 0.95], [1.5, 'D6', 0.85], [2, 'E6', 0.9], [2.5, 'D6', 0.8], [3, 'B5', 0.85], [3.5, 'G5', 0.75]]);
  melody(add, 'musicBox', 13, [[0, 'E5', 0.9], [0.5, 'G5', 0.8], [1, 'C6', 0.95], [1.5, 'B5', 0.8], [2, 'G5', 0.85], [2.5, 'E5', 0.8], [3, 'G5', 0.85], [3.5, 'A5', 0.8]]);
  melody(add, 'musicBox', 14, [[0, 'C5', 0.85], [0.5, 'E5', 0.8], [1, 'A5', 0.95], [1.5, 'G5', 0.8], [2, 'E5', 0.85], [2.5, 'C5', 0.75], [3, 'E5', 0.85], [3.5, 'G5', 0.8]]);
  melody(add, 'musicBox', 15, [[0, 'A5', 0.9], [0.5, 'F#5', 0.8], [1, 'D5', 0.85], [1.5, 'E5', 0.8], [2, 'F#5', 0.85], [2.5, 'A5', 0.85], [3, 'D6', 0.95], [3.5, 'A5', 0.8]]);
  // 卡林巴琶音（第 5 小节起）
  const arpTable = {
    Gmaj7: ['G4', 'B4', 'D5', 'F#5'], Em7g: ['E4', 'G4', 'B4', 'D5'], Cmaj7g: ['C4', 'E4', 'G4', 'B4'], D7sus: ['D4', 'G4', 'A4', 'C5'],
    Dg: ['D4', 'F#4', 'A4', 'D5'], Bm7g: ['B3', 'D4', 'F#4', 'A4'], 'D/F#g': ['F#4', 'A4', 'D5', 'F#5'], Am7g: ['A3', 'C4', 'E4', 'G4'],
  };
  for (let i = 4; i < 16; i += 1) {
    const pat = arpTable[prog[i]] || arpTable.Gmaj7;
    for (let k = 0; k < 8; k += 1) {
      add(i * 4 + k * 0.5, 'kalimba', { notes: [pat[k % 4]], beats: 0.5, gain: (k % 2 ? 0.33 : 0.4) * (i >= 8 ? 1 : 0.8), pan: k % 2 ? 0.22 : -0.2, wet: 0.32 });
    }
  }
  // 点缀
  add(8 * 4, 'glock', { notes: ['G5', 'D6'], beats: 1.2, gain: 0.52, wet: 0.5 });
  add(12 * 4, 'glock', { notes: ['B5', 'D6', 'G6'], beats: 1.2, gain: 0.45, wet: 0.5 });
  add(15 * 4 + 3.5, 'sparkle', { notes: ['G6', 'B6', 'D7', 'G7'], gain: 0.66 });
  add(0, 'air', { beats: 4, gain: 0.75 });
  // 鼓：轻 lofi，逐段加层
  for (let bar = 0; bar < 16; bar += 1) {
    const sh = [];
    for (let k = 0; k < 8; k += 1) sh.push([k * 0.5, 'shaker', (k % 2 ? 0.5 : 0.85) * (bar < 2 ? 0.72 : 1)]);
    hits(add, bar, sh);
    if (bar >= 1 && bar < 8) {
      hits(add, bar, [[0, 'kickSoft', 0.95], [2.5, 'kickSoft', 0.66], [2, 'rim', 0.78], [1.5, 'rim', 0.4]]);
    } else if (bar >= 8) {
      hits(add, bar, [[0, 'kickSoft', 1], [1.5, 'kickSoft', 0.5], [2.5, 'kickSoft', 0.7], [2, 'snareSoft', 0.76], [2, 'clap', 0.28], [1, 'rim', 0.46], [2, 'rim', 0.58]]);
    }
  }
  for (let bar = 5; bar < 8; bar += 1) hits(add, bar, [[2, 'snareSoft', 0.58], [3.5, 'hatOpen', 0.46]]);
  for (let bar = 9; bar < 16; bar += 1) {
    hits(add, bar, [[3.5, 'hatOpen', 0.5]]);
    for (let k = 0; k < 4; k += 1) hits(add, bar, [[k * 0.5 + 0.25, 'shaker', 0.24]]);
  }
}

/* ----------------------------------------------------------------------------
 * market — 浮空夜市「灯笼与棉花糖」：A 大调 104 BPM，16 小节（36.9s）
 * 轻快弹跳/蒸汽波：马林巴主旋律 + 弹跳贝斯 + 电钢 + 铃鼓
 * -------------------------------------------------------------------------- */
function buildMarket(add) {
  const prog = ['Aa', 'E/G#', 'F#m', 'Da', 'A/C#', 'Da', 'Bm7a', 'Ea', 'F#m', 'Da', 'Aa', 'Ea', 'F#m', 'Da', 'Bm7a', 'Ea'];
  const root = { Aa: 'A2', 'E/G#': 'G#2', 'F#m': 'F#2', Da: 'D2', 'A/C#': 'C#2', Bm7a: 'B2', Ea: 'E2' };
  const fifth = { Aa: 'E2', 'E/G#': 'B2', 'F#m': 'C#2', Da: 'A2', 'A/C#': 'A2', Bm7a: 'F#2', Ea: 'B2' };

  prog.forEach((c, i) => {
    chordAt(add, 'pad', i, 1, CHORDS[c], { gain: i >= 8 ? 0.8 : 0.68, attack: 0.55, release: 1.1, cutoff: i >= 8 ? 1500 : 1200, cutoffEnd: i >= 8 ? 1800 : 1350, oscGain: 0.044 });
  });
  for (let i = 8; i < 16; i += 1) chordAt(add, 'strings', i, 1, up(CHORDS[prog[i]], 12).slice(1, 4), { gain: 0.46, attack: 0.4, release: 0.8, cutoff: 2400, oscGain: 0.026 });
  // 电钢 offbeat
  for (let i = 0; i < 16; i += 1) {
    const epNotes = up(CHORDS[prog[i]], 12).slice(1, 4);
    if (i < 8) {
      add(i * 4 + 1.5, 'ep', { notes: epNotes, beats: 0.7, gain: 0.48, wet: 0.34 });
      add(i * 4 + 3.5, 'ep', { notes: epNotes, beats: 0.5, gain: 0.38, wet: 0.34 });
    } else {
      add(i * 4 + 0.5, 'ep', { notes: epNotes, beats: 0.6, gain: 0.44, wet: 0.34 });
      add(i * 4 + 1.5, 'ep', { notes: epNotes, beats: 0.6, gain: 0.36, wet: 0.34 });
      add(i * 4 + 2.5, 'ep', { notes: epNotes, beats: 0.6, gain: 0.44, wet: 0.34 });
      add(i * 4 + 3.5, 'ep', { notes: epNotes, beats: 0.5, gain: 0.4, wet: 0.34 });
    }
  }
  // 弹跳贝斯（八分呼吸）
  prog.forEach((c, i) => {
    const r = noteFreq(root[c]);
    const f = noteFreq(fifth[c]);
    const oct = r * 2;
    const pat = i < 8
      ? [[0, r, 0.95, 0.34], [1, r, 0.72, 0.32], [1.5, f, 0.58, 0.3], [2, r, 0.88, 0.34], [2.75, r, 0.62, 0.28], [3.5, f, 0.58, 0.3]]
      : [[0, r, 0.95, 0.34], [0.75, r, 0.6, 0.28], [1.25, oct, 0.62, 0.26], [2, r, 0.88, 0.34], [2.75, r, 0.62, 0.28], [3.25, oct, 0.6, 0.26], [3.5, f, 0.56, 0.28]];
    for (const [b, freq, g, beats] of pat) add(i * 4 + b, 'bass', { notes: [freq], beats, gain: g, style: 'bounce' });
  });
  // 马林巴主旋律（A 段）
  melody(add, 'marimba', 0, [[0, 'E5', 0.95], [0.5, 'A5', 0.85], [1, 'C#6', 1], [1.5, 'B5', 0.8], [2, 'A5', 0.9], [2.5, 'E5', 0.75], [3, 'F#5', 0.85], [3.5, 'A5', 0.8]], { gain: 0.82, wet: 0.3 });
  melody(add, 'marimba', 1, [[0, 'B5', 0.9], [0.5, 'G#5', 0.8], [1, 'E5', 0.85], [1.5, 'F#5', 0.8], [2, 'G#5', 0.9], [2.5, 'B5', 0.85], [3, 'E6', 0.95], [3.5, 'B5', 0.8]], { gain: 0.82, wet: 0.3 });
  melody(add, 'marimba', 2, [[0, 'A5', 0.9], [0.5, 'C#6', 0.85], [1, 'F#6', 0.95], [1.5, 'E6', 0.8], [2, 'C#6', 0.9], [2.5, 'A5', 0.8], [3, 'F#5', 0.85], [3.5, 'A5', 0.8]], { gain: 0.82, wet: 0.3 });
  melody(add, 'marimba', 3, [[0, 'D6', 0.95], [0.5, 'A5', 0.8], [1, 'F#5', 0.85], [1.5, 'A5', 0.8], [2, 'D6', 0.9], [2.5, 'E6', 0.85], [3, 'F#6', 0.95], [3.5, 'E6', 0.8]], { gain: 0.82, wet: 0.3 });
  melody(add, 'marimba', 4, [[0, 'E6', 0.9], [0.5, 'C#6', 0.8], [1, 'A5', 0.85], [1.5, 'C#6', 0.8], [2, 'E6', 0.9], [2.5, 'F#6', 0.85], [3, 'E6', 0.9], [3.5, 'C#6', 0.8]], { gain: 0.82, wet: 0.3 });
  melody(add, 'marimba', 5, [[0, 'F#6', 0.9], [0.5, 'E6', 0.8], [1, 'D6', 0.9], [1.5, 'A5', 0.8], [2, 'D6', 0.9], [2.5, 'E6', 0.85], [3, 'F#6', 0.9], [3.5, 'D6', 0.8]], { gain: 0.82, wet: 0.3 });
  melody(add, 'marimba', 6, [[0, 'D6', 0.9], [0.5, 'B5', 0.8], [1, 'F#5', 0.85], [1.5, 'B5', 0.8], [2, 'D6', 0.9], [2.5, 'F#6', 0.85], [3, 'E6', 0.9], [3.5, 'D6', 0.8]], { gain: 0.82, wet: 0.3 });
  melody(add, 'marimba', 7, [[0, 'E6', 0.95], [0.5, 'B5', 0.8], [1, 'G#5', 0.85], [1.5, 'B5', 0.8], [2, 'E6', 0.9], [2.5, 'D6', 0.85], [3, 'B5', 0.9], [3.5, 'E6', 0.9]], { gain: 0.82, wet: 0.3 });
  // B 段：主旋律 + 玩具主奏加厚
  const b9 = [[0, 'C#6', 0.95], [0.5, 'A5', 0.85], [1, 'F#5', 0.9], [1.5, 'A5', 0.85], [2, 'C#6', 0.9], [2.5, 'D6', 0.9], [3, 'F#6', 0.95], [3.5, 'E6', 0.85]];
  const b10 = [[0, 'D6', 0.92], [0.5, 'E6', 0.85], [1, 'F#6', 0.95], [1.5, 'D6', 0.85], [2, 'A5', 0.88], [2.5, 'D6', 0.88], [3, 'F#6', 0.92], [3.5, 'E6', 0.85]];
  const b11 = [[0, 'E6', 0.95], [0.5, 'C#6', 0.85], [1, 'A5', 0.9], [1.5, 'C#6', 0.85], [2, 'E6', 0.95], [2.5, 'F#6', 0.9], [3, 'E6', 0.9], [3.5, 'C#6', 0.8]];
  const b12 = [[0, 'B5', 0.9], [0.5, 'G#5', 0.8], [1, 'E5', 0.85], [1.5, 'G#5', 0.8], [2, 'B5', 0.9], [2.5, 'E6', 0.95], [3, 'D6', 0.9], [3.5, 'B5', 0.8]];
  const b13 = [[0, 'A5', 0.9], [0.5, 'C#6', 0.85], [1, 'F#6', 0.95], [1.5, 'E6', 0.85], [2, 'C#6', 0.9], [2.5, 'A5', 0.8], [3, 'F#5', 0.85], [3.5, 'A5', 0.8]];
  const b14 = [[0, 'D6', 0.92], [0.5, 'F#6', 0.88], [1, 'A6', 0.82], [1.5, 'F#6', 0.85], [2, 'D6', 0.9], [2.5, 'E6', 0.88], [3, 'F#6', 0.92], [3.5, 'E6', 0.85]];
  const b15 = [[0, 'D6', 0.9], [0.5, 'B5', 0.82], [1, 'F#5', 0.85], [1.5, 'B5', 0.82], [2, 'D6', 0.9], [2.5, 'F#6', 0.88], [3, 'E6', 0.9], [3.5, 'D6', 0.82]];
  const b16 = [[0, 'E6', 0.95], [0.5, 'B5', 0.85], [1, 'G#5', 0.88], [1.5, 'B5', 0.85], [2, 'E6', 0.92], [2.5, 'D6', 0.85], [3, 'B5', 0.9], [3.5, 'E6', 0.9]];
  [b9, b10, b11, b12, b13, b14, b15, b16].forEach((list, idx) => {
    const bar = 8 + idx;
    melody(add, 'marimba', bar, list, { gain: 0.84, wet: 0.3 });
    melody(add, 'lead', bar, list, { gain: 0.42, wet: 0.26, pan: 0.08 });
  });
  // B 段反拍卡林巴小回声
  const echoTable = { 'F#m': ['F#5', 'A5', 'C#6'], Da: ['D5', 'F#5', 'A5'], Aa: ['E5', 'A5', 'C#6'], Ea: ['E5', 'G#5', 'B5'], Bm7a: ['D5', 'F#5', 'B5'] };
  for (let i = 8; i < 16; i += 1) {
    const pat = echoTable[prog[i]] || echoTable.Aa;
    add(i * 4 + 1.25, 'kalimba', { notes: [pat[2]], beats: 0.4, gain: 0.3, pan: -0.28, wet: 0.34 });
    add(i * 4 + 2.25, 'kalimba', { notes: [pat[1]], beats: 0.4, gain: 0.28, pan: 0.28, wet: 0.34 });
    add(i * 4 + 3.0, 'kalimba', { notes: [pat[2]], beats: 0.4, gain: 0.26, pan: -0.22, wet: 0.34 });
    add(i * 4 + 3.75, 'kalimba', { notes: [pat[0]], beats: 0.4, gain: 0.24, pan: 0.22, wet: 0.34 });
  }
  // 点缀
  add(0, 'glock', { notes: ['A5', 'E6'], beats: 1.2, gain: 0.45, wet: 0.5 });
  add(8 * 4, 'glock', { notes: ['C#6', 'A6'], beats: 1.2, gain: 0.5, wet: 0.5 });
  add(12 * 4, 'glock', { notes: ['E6', 'A6'], beats: 1.0, gain: 0.42, wet: 0.5 });
  add(15 * 4 + 3.5, 'sparkle', { notes: ['A6', 'C#7', 'E7', 'A7'], gain: 0.62 });
  add(0, 'air', { beats: 3, gain: 0.7 });
  // 鼓：弹跳感
  for (let bar = 0; bar < 16; bar += 1) {
    const sh = [];
    for (let k = 0; k < 8; k += 1) sh.push([k * 0.5, 'shaker', (k % 2 ? 0.52 : 0.9) * (bar < 2 ? 0.8 : 1)]);
    hits(add, bar, sh);
    if (bar < 2) {
      hits(add, bar, [[0, 'kick', 0.72], [2, 'kick', 0.72], [1, 'rim', 0.6], [3, 'rim', 0.6]]);
    } else if (bar < 8) {
      hits(add, bar, [[0, 'kick', 0.92], [2, 'kick', 0.86], [2.5, 'kick', 0.42], [1, 'clap', 0.74], [3, 'clap', 0.76], [1.5, 'tamb', 0.5], [3.5, 'tamb', 0.55]]);
    } else {
      hits(add, bar, [[0, 'kick', 0.96], [1.5, 'kick', 0.46], [2, 'kick', 0.88], [2.5, 'kick', 0.48], [1, 'clap', 0.78], [3, 'clap', 0.8], [1.5, 'tamb', 0.55], [3.5, 'tamb', 0.6], [1.5, 'snare', 0.34]]);
      for (let k = 0; k < 4; k += 1) hits(add, bar, [[k * 0.5 + 0.25, 'shaker', 0.3]]);
    }
    if (bar % 2 === 1 && bar >= 3) hits(add, bar, [[3.5, 'hatOpen', 0.46]]);
  }
  hits(add, 7, [[3, 'shaker', 0.5], [3.25, 'shaker', 0.6], [3.5, 'shaker', 0.7], [3.75, 'shaker', 0.8]]);
  hits(add, 15, [[3, 'shaker', 0.5], [3.25, 'shaker', 0.6], [3.5, 'shaker', 0.7], [3.75, 'shaker', 0.8], [3, 'snare', 0.85], [3.25, 'snare', 0.55], [3.5, 'snare', 0.7], [3.75, 'snare', 0.9]]);
  add(8 * 4 - 1.5, 'swell', { beats: 1.5, gain: 0.65 });
  add(16 * 4 - 1.5, 'swell', { beats: 1.5, gain: 0.55 });
}

/* ----------------------------------------------------------------------------
 * tower — 星光钟楼「齿轮与星图」：E 小调 76 BPM，12 小节（37.9s）
 * 神秘钟声 + 16 分合成器琶音 + 钟摆滴答 + 风
 * -------------------------------------------------------------------------- */
function buildTower(add) {
  const prog = ['Em', 'Cmaj7e', 'Am7e', 'Bsus4', 'Em', 'Ge', 'Cmaj7e', 'Bm7e', 'Cmaj7e', 'De', 'Em', 'Bsus4'];
  const root = { Em: 'E2', Cmaj7e: 'C2', Am7e: 'A2', Bsus4: 'B2', Ge: 'G2', Bm7e: 'B2', De: 'D2' };
  const fifth = { Em: 'B2', Cmaj7e: 'G2', Am7e: 'E2', Bsus4: 'F#2', Ge: 'D2', Bm7e: 'F#2', De: 'A2' };
  const bellLow = { Em: ['E3', 'B2'], Cmaj7e: ['C3', 'G3'], Am7e: ['A2', 'E3'], Bsus4: ['B2', 'F#3'], Ge: ['G2', 'D3'], Bm7e: ['B2', 'F#3'], De: ['D3', 'A3'] };
  const bellHigh = { Em: ['E5'], Cmaj7e: ['B5'], Am7e: ['A5'], Bsus4: ['E5'], Ge: ['D5'], Bm7e: ['F#5'], De: ['A5'] };
  const arpTable = {
    Em: ['E4', 'B4', 'E5', 'G5', 'B5', 'G5', 'E5', 'B4'], Cmaj7e: ['C4', 'G4', 'B4', 'E5', 'G5', 'E5', 'B4', 'G4'],
    Am7e: ['A3', 'E4', 'G4', 'C5', 'E5', 'C5', 'G4', 'E4'], Bsus4: ['B3', 'F#4', 'B4', 'E5', 'F#5', 'E5', 'B4', 'F#4'],
    Ge: ['G3', 'D4', 'G4', 'B4', 'D5', 'B4', 'G4', 'D4'], Bm7e: ['B3', 'F#4', 'A4', 'D5', 'F#5', 'D5', 'A4', 'F#4'],
    De: ['D4', 'A4', 'D5', 'F#5', 'A5', 'F#5', 'D5', 'A4'],
  };

  prog.forEach((c, i) => {
    chordAt(add, 'pad', i, 1, CHORDS[c], { gain: i >= 8 ? 0.84 : 0.76, attack: 1.0, release: 1.8, cutoff: i >= 8 ? 1150 : 880, cutoffEnd: i >= 8 ? 1350 : 960, oscGain: 0.05, wet: 0.42 });
  });
  // 合唱层（B 段及尾声）
  for (let i = 7; i < 12; i += 1) {
    chordAt(add, 'choir', i, 1, up(CHORDS[prog[i]], 12).slice(1, 4), { gain: i >= 8 ? 0.72 : 0.5, attack: 0.7, release: 1.3, wet: 0.58 });
  }
  // 贝斯
  prog.forEach((c, i) => {
    const r = root[c];
    const f = fifth[c];
    if (i < 8) {
      add(i * 4 + 0, 'bass', { notes: [r], beats: 2.0, gain: 0.85, style: 'soft' });
      add(i * 4 + 2.5, 'bass', { notes: [r], beats: 0.8, gain: 0.52, style: 'soft' });
      add(i * 4 + 3.5, 'bass', { notes: [f], beats: 0.5, gain: 0.42, style: 'picked' });
    } else {
      add(i * 4 + 0, 'bass', { notes: [r], beats: 1.5, gain: 0.88, style: 'soft' });
      add(i * 4 + 1.5, 'bass', { notes: [r], beats: 0.7, gain: 0.56, style: 'picked' });
      add(i * 4 + 2.5, 'bass', { notes: [r], beats: 1.0, gain: 0.74, style: 'soft' });
      add(i * 4 + 3.5, 'bass', { notes: [f], beats: 0.45, gain: 0.5, style: 'picked' });
    }
  });
  // 钟声：每小节低钟 + 拍点高钟；大钟在 1/5/9 小节
  for (let bar = 0; bar < 12; bar += 1) {
    const c = prog[bar];
    const big = bar === 0 || bar === 4 || bar === 8;
    add(bar * 4, 'bellDeep', { notes: bellLow[c], beats: 3.4, gain: big ? 1.12 : 0.62, wet: 0.58 });
    add(bar * 4, 'bell', { notes: bellHigh[c], beats: 1.2, gain: big ? 0.52 : 0.34, wet: 0.52, pan: 0.16 });
    if (big) add(bar * 4 + 2.5, 'bell', { notes: [bellHigh[c][0]], beats: 1.0, gain: 0.24, wet: 0.5, pan: -0.2 });
  }
  // 钟摆滴答
  for (let bar = 0; bar < 12; bar += 1) {
    for (let k = 0; k < 8; k += 1) {
      if (k % 2 === 0) add(bar * 4 + k * 0.5, 'tick', { gain: 0.58, pan: -0.22 });
      else add(bar * 4 + k * 0.5, 'tock', { gain: 0.44, pan: 0.22 });
    }
  }
  // 合成器琶音：A 段 8 分、B 段 16 分
  for (let bar = 0; bar < 8; bar += 1) {
    const pat = arpTable[prog[bar]] || arpTable.Em;
    for (let k = 0; k < 8; k += 1) {
      add(bar * 4 + k * 0.5, 'arp', { notes: [pat[k]], beats: 0.42, gain: (k % 2 ? 0.32 : 0.4) * (bar >= 4 ? 1 : 0.82), pan: k % 2 ? 0.26 : -0.24, wet: 0.4 });
    }
  }
  for (let bar = 8; bar < 12; bar += 1) {
    const pat = arpTable[prog[bar]] || arpTable.Em;
    for (let k = 0; k < 16; k += 1) {
      add(bar * 4 + k * 0.25, 'arp', { notes: [pat[k % 8]], beats: 0.24, gain: (k % 4 === 0 ? 0.42 : 0.28), pan: k % 2 ? 0.3 : -0.28, wet: 0.42 });
    }
  }
  // 玻璃钟琴旋律（A 段）
  const mel = [
    [[0, 'B4', 0.8], [1, 'E5', 0.85], [1.5, 'G5', 0.9], [2.5, 'F#5', 0.74], [3, 'E5', 0.84]],
    [[0, 'G5', 0.85], [1, 'E5', 0.8], [2, 'C5', 0.8], [2.5, 'D5', 0.74], [3, 'E5', 0.84]],
    [[0, 'A4', 0.8], [1, 'C5', 0.8], [1.5, 'E5', 0.85], [2.5, 'D5', 0.74], [3, 'C5', 0.8]],
    [[0, 'B4', 0.84], [1, 'E5', 0.85], [2, 'F#5', 0.85], [3, 'E5', 0.8], [3.5, 'D5', 0.7]],
    [[0, 'G5', 0.9], [0.5, 'F#5', 0.74], [1, 'E5', 0.84], [2, 'B4', 0.8], [3, 'E5', 0.84]],
    [[0, 'D5', 0.84], [1, 'G5', 0.9], [1.5, 'B5', 0.9], [2.5, 'A5', 0.8], [3, 'G5', 0.84]],
    [[0, 'E5', 0.84], [1, 'G5', 0.85], [2, 'B5', 0.9], [2.5, 'A5', 0.8], [3, 'G5', 0.84]],
    [[0, 'F#5', 0.84], [1, 'D5', 0.8], [1.5, 'B4', 0.8], [2.5, 'A4', 0.74], [3, 'B4', 0.8]],
  ];
  mel.forEach((list, idx) => melody(add, 'glock', idx, list, { gain: 0.86, wet: 0.52 }));
  // B 段旋律 + 合成器主奏叠奏
  const melB = [
    [[0, 'C5', 0.85], [0.5, 'E5', 0.85], [1, 'G5', 0.9], [1.5, 'B5', 0.9], [2, 'C6', 0.95], [2.5, 'B5', 0.8], [3, 'G5', 0.85], [3.5, 'E5', 0.8]],
    [[0, 'D5', 0.85], [0.5, 'F#5', 0.8], [1, 'A5', 0.9], [1.5, 'D6', 0.95], [2, 'A5', 0.85], [2.5, 'F#5', 0.8], [3, 'A5', 0.85], [3.5, 'D6', 0.85]],
    [[0, 'E6', 0.9], [0.5, 'B5', 0.82], [1, 'G5', 0.85], [1.5, 'B5', 0.82], [2, 'E6', 0.9], [2.5, 'D6', 0.82], [3, 'B5', 0.85], [3.5, 'G5', 0.78]],
    [[0, 'F#5', 0.85], [0.5, 'E5', 0.8], [1, 'B4', 0.82], [2, 'E5', 0.82], [2.5, 'F#5', 0.85], [3, 'B5', 0.9], [3.5, 'E5', 0.78]],
  ];
  melB.forEach((list, idx) => {
    melody(add, 'glock', 8 + idx, list, { gain: 0.9, wet: 0.52 });
    melody(add, 'lead', 8 + idx, list, { gain: 0.5, wet: 0.3, pan: 0.06, beats: 0.45 });
  });
  // 打击 / 风
  for (let bar = 0; bar < 12; bar += 1) {
    hits(add, bar, [[0, 'kickSoft', bar >= 8 ? 0.7 : 0.55]]);
    if (bar >= 8) hits(add, bar, [[2.5, 'kickSoft', 0.42], [1.5, 'rim', 0.38], [3.5, 'rim', 0.42]]);
  }
  hits(add, 0, [[0, 'taiko', 0.8]]);
  hits(add, 4, [[0, 'taiko', 0.62]]);
  hits(add, 8, [[0, 'taiko', 0.9]]);
  add(7 * 4 + 2.5, 'swell', { beats: 1.5, gain: 0.72 });
  add(11 * 4 + 2.5, 'swell', { beats: 1.5, gain: 0.6 });
  add(3 * 4 + 1, 'sparkle', { notes: ['E6', 'B6', 'E7'], gain: 0.42 });
  add(7 * 4 + 1, 'sparkle', { notes: ['D6', 'A6', 'F#7'], gain: 0.4 });
  add(11 * 4 + 1, 'sparkle', { notes: ['B6', 'E7', 'A7'], gain: 0.4 });
}

/* ----------------------------------------------------------------------------
 * minigame — 星光弹弹球「弹弹王进行曲」：A 大调 140 BPM，16 小节（27.4s）
 * 夜市动机变奏：四拍鼓 + 弹跳贝斯 + 玩具主奏 + 16 分拨片
 * -------------------------------------------------------------------------- */
function buildMinigame(add) {
  const prog = ['Aa', 'Ea', 'F#m', 'Da', 'Aa', 'Ea', 'Da', 'Ea', 'F#m', 'Da', 'Aa', 'Ea', 'F#m', 'Da', 'Bm7a', 'Ea'];
  const root = { Aa: 'A2', Ea: 'E2', 'F#m': 'F#2', Da: 'D2', Bm7a: 'B2' };
  const fifth = { Aa: 'E2', Ea: 'B2', 'F#m': 'C#2', Da: 'A2', Bm7a: 'F#2' };
  const arpTable = {
    Aa: ['A4', 'C#5', 'E5', 'A5', 'E5', 'C#5', 'A4', 'C#5'], Ea: ['E4', 'G#4', 'B4', 'E5', 'B4', 'G#4', 'E4', 'G#4'],
    'F#m': ['F#4', 'A4', 'C#5', 'F#5', 'C#5', 'A4', 'F#4', 'A4'], Da: ['D4', 'F#4', 'A4', 'D5', 'A5', 'D5', 'A4', 'F#4'],
    Bm7a: ['B4', 'D5', 'F#5', 'B5', 'F#5', 'D5', 'B4', 'D5'],
  };

  prog.forEach((c, i) => {
    chordAt(add, 'pad', i, 1, CHORDS[c], { gain: i >= 8 ? 0.74 : 0.62, attack: 0.4, release: 0.9, cutoff: 1400, cutoffEnd: 1700, oscGain: 0.042 });
  });
  for (let i = 8; i < 16; i += 1) chordAt(add, 'strings', i, 1, up(CHORDS[prog[i]], 12).slice(1, 4), { gain: 0.44, attack: 0.35, release: 0.7, cutoff: 2500, oscGain: 0.025 });
  // 电钢反拍
  for (let i = 0; i < 16; i += 1) {
    const epNotes = up(CHORDS[prog[i]], 12).slice(1, 4);
    for (const [b, g] of [[0.5, 0.42], [1.5, 0.34], [2.5, 0.42], [3.5, 0.36]]) add(i * 4 + b, 'ep', { notes: epNotes, beats: 0.35, gain: g, wet: 0.3 });
  }
  // 弹跳贝斯（8 分）
  prog.forEach((c, i) => {
    const r = noteFreq(root[c]);
    const f = noteFreq(fifth[c]);
    const pat = [[0, r, 0.95, 0.32], [0.5, r, 0.62, 0.28], [1, f, 0.6, 0.28], [1.5, r, 0.68, 0.28], [2, r, 0.9, 0.32], [2.5, r, 0.62, 0.28], [3, f, 0.6, 0.28], [3.5, r * 2, 0.64, 0.28]];
    for (const [b, freq, g, beats] of pat) add(i * 4 + b, 'bass', { notes: [freq], beats, gain: g, style: 'bounce' });
  });
  // 主奏 hook
  const hook = {
    0: [[0, 'A5', 0.95], [0.5, 'C#6', 0.9], [1, 'E6', 1], [1.5, 'C#6', 0.85], [2, 'A5', 0.9], [2.5, 'B5', 0.85], [3, 'C#6', 0.95], [3.5, 'E6', 0.9]],
    1: [[0, 'B5', 0.95], [0.5, 'G#5', 0.85], [1, 'E5', 0.9], [1.5, 'G#5', 0.85], [2, 'B5', 0.9], [2.5, 'C#6', 0.9], [3, 'E6', 0.95], [3.5, 'B5', 0.85]],
    2: [[0, 'C#6', 0.95], [0.5, 'A5', 0.85], [1, 'F#5', 0.9], [1.5, 'A5', 0.85], [2, 'C#6', 0.9], [2.5, 'D6', 0.9], [3, 'E6', 0.95], [3.5, 'C#6', 0.85]],
    3: [[0, 'D6', 0.95], [0.5, 'A5', 0.85], [1, 'F#5', 0.9], [1.5, 'A5', 0.85], [2, 'D6', 0.9], [2.5, 'E6', 0.9], [3, 'F#6', 0.95], [3.5, 'D6', 0.85]],
    4: [[0, 'A5', 0.95], [0.5, 'C#6', 0.9], [1, 'E6', 1], [1.5, 'C#6', 0.85], [2, 'A5', 0.9], [2.5, 'B5', 0.85], [3, 'C#6', 0.95], [3.5, 'E6', 0.9]],
    5: [[0, 'B5', 0.95], [0.5, 'G#5', 0.85], [1, 'E5', 0.9], [1.5, 'G#5', 0.85], [2, 'B5', 0.9], [2.5, 'C#6', 0.9], [3, 'E6', 0.95], [3.5, 'B5', 0.85]],
    6: [[0, 'F#6', 0.9], [0.5, 'E6', 0.85], [1, 'D6', 0.9], [1.5, 'A5', 0.85], [2, 'D6', 0.9], [2.5, 'E6', 0.9], [3, 'F#6', 0.95], [3.5, 'E6', 0.85]],
    7: [[0, 'E6', 0.95], [0.5, 'B5', 0.85], [1, 'G#5', 0.9], [1.5, 'B5', 0.85], [2, 'E6', 0.9], [2.5, 'D6', 0.85], [3, 'B5', 0.9], [3.5, 'E6', 0.9]],
    8: [[0, 'A5', 0.9], [0.5, 'C#6', 0.85], [1, 'F#6', 0.95], [1.5, 'E6', 0.85], [2, 'C#6', 0.9], [2.5, 'A5', 0.85], [3, 'F#5', 0.85], [3.5, 'A5', 0.82]],
    9: [[0, 'D6', 0.92], [0.5, 'E6', 0.85], [1, 'F#6', 0.95], [1.5, 'D6', 0.85], [2, 'A5', 0.88], [2.5, 'D6', 0.88], [3, 'F#6', 0.92], [3.5, 'E6', 0.85]],
    10: [[0, 'A5', 0.95], [0.5, 'C#6', 0.9], [1, 'E6', 1], [1.5, 'C#6', 0.85], [2, 'A5', 0.9], [2.5, 'B5', 0.85], [3, 'C#6', 0.95], [3.5, 'E6', 0.9]],
    11: [[0, 'B5', 0.95], [0.5, 'G#5', 0.85], [1, 'E5', 0.9], [1.5, 'G#5', 0.85], [2, 'B5', 0.9], [2.5, 'C#6', 0.9], [3, 'E6', 0.95], [3.5, 'B5', 0.85]],
    12: [[0, 'C#6', 0.95], [0.5, 'A5', 0.85], [1, 'F#5', 0.9], [1.5, 'A5', 0.85], [2, 'C#6', 0.9], [2.5, 'D6', 0.9], [3, 'E6', 0.95], [3.5, 'C#6', 0.85]],
    13: [[0, 'D6', 0.95], [0.5, 'A5', 0.85], [1, 'F#5', 0.9], [1.5, 'A5', 0.85], [2, 'D6', 0.9], [2.5, 'E6', 0.9], [3, 'F#6', 0.95], [3.5, 'D6', 0.85]],
    14: [[0, 'D6', 0.92], [0.5, 'B5', 0.85], [1, 'F#5', 0.88], [1.5, 'B5', 0.85], [2, 'D6', 0.9], [2.5, 'F#6', 0.9], [3, 'E6', 0.9], [3.5, 'D6', 0.82]],
    15: [[0, 'E6', 0.95], [0.5, 'B5', 0.85], [1, 'G#5', 0.88], [1.5, 'B5', 0.85], [2, 'E6', 0.92], [2.5, 'D6', 0.85], [3, 'B5', 0.9], [3.5, 'E6', 0.9]],
  };
  for (let bar = 0; bar < 16; bar += 1) {
    melody(add, 'lead', bar, hook[bar], { gain: 0.85, wet: 0.26, pan: 0.04 });
    if (bar >= 8) melody(add, 'marimba', bar, hook[bar], { gain: 0.46, wet: 0.24, pan: -0.18 });
  }
  // 高音脉冲琶音（第 5 小节起，16 分）
  for (let bar = 4; bar < 16; bar += 1) {
    const pat = arpTable[prog[bar]] || arpTable.Aa;
    for (let k = 0; k < 16; k += 1) {
      if (bar < 8 && k % 2 === 1) continue;
      add(bar * 4 + k * 0.25, 'pulse', { notes: [pat[k % 8]], beats: 0.2, gain: k % 4 === 0 ? 0.42 : 0.28, pan: k % 2 ? 0.3 : -0.28, wet: 0.22 });
    }
  }
  // 点缀
  add(0, 'glock', { notes: ['A5', 'E6'], beats: 0.9, gain: 0.5, wet: 0.44 });
  add(4 * 4, 'glock', { notes: ['E6', 'A6'], beats: 0.9, gain: 0.44, wet: 0.44 });
  add(8 * 4, 'glock', { notes: ['C#6', 'A6'], beats: 0.9, gain: 0.5, wet: 0.44 });
  add(12 * 4, 'glock', { notes: ['E6', 'A6', 'C#7'], beats: 0.9, gain: 0.46, wet: 0.44 });
  add(15 * 4 + 3.5, 'sparkle', { notes: ['A6', 'C#7', 'E7', 'A7'], gain: 0.6 });
  add(0, 'air', { beats: 2.5, gain: 0.65 });
  // 鼓：四拍 + 拍手 + 16 分沙锤
  for (let bar = 0; bar < 16; bar += 1) {
    for (let k = 0; k < 8; k += 1) {
      add(bar * 4 + k * 0.5, 'hat', { gain: (k % 2 ? 0.5 : 0.78) * (bar < 2 ? 0.82 : 1) });
    }
    if (bar >= 8) {
      for (let k = 0; k < 4; k += 1) add(bar * 4 + k * 0.5 + 0.25, 'shaker', { gain: 0.36 });
    }
    const kicks = [[0, 0.92], [1, 0.78], [2, 0.86], [3, 0.78]];
    if (bar >= 8) kicks.push([2.5, 0.42], [3.75, 0.42]);
    for (const [b, g] of kicks) add(bar * 4 + b, 'kick', { gain: g });
    hits(add, bar, [[1, 'clap', 0.78], [3, 'clap', 0.82], [1, 'snare', 0.34], [3, 'snare', 0.36], [1.5, 'tamb', 0.5], [3.5, 'tamb', 0.56]]);
    if (bar >= 8) hits(add, bar, [[2.75, 'snare', 0.32], [0.5, 'tamb', 0.4]]);
    if (bar % 2 === 1 && bar >= 3) add(bar * 4 + 3.5, 'hatOpen', { gain: 0.42 });
  }
  add(7 * 4 + 3, 'snare', { gain: 0.42 });
  add(7 * 4 + 3.25, 'snare', { gain: 0.56 });
  add(7 * 4 + 3.5, 'snare', { gain: 0.5 });
  add(7 * 4 + 3.75, 'snare', { gain: 0.7 });
  add(15 * 4 + 3, 'snare', { gain: 0.42 });
  add(15 * 4 + 3.25, 'snare', { gain: 0.56 });
  add(15 * 4 + 3.5, 'snare', { gain: 0.5 });
  add(15 * 4 + 3.75, 'snare', { gain: 0.72 });
  add(8 * 4 - 1.5, 'swell', { beats: 1.5, gain: 0.68 });
  add(12 * 4 - 1.2, 'swell', { beats: 1.2, gain: 0.42 });
  add(16 * 4 - 1.5, 'swell', { beats: 1.5, gain: 0.58 });
}

/* ----------------------------------------------------------------------------
 * ending — 终章 / 结算「星光重聚」：D 大调 84 BPM，16 小节（45.7s）
 * 弦乐 + 唱诗和声 + 八音盒主题再现 + 竖琴 + 轻鼓
 * -------------------------------------------------------------------------- */
function buildEnding(add) {
  const prog = ['D', 'G', 'Bm7', 'A', 'D', 'G', 'A', 'A', 'G', 'A', 'F#m7', 'Bm7', 'G', 'A', 'D', 'D'];
  const root = { D: 'D2', G: 'G2', Bm7: 'B2', A: 'A2', 'F#m7': 'F#2' };
  const fifth = { D: 'A2', G: 'D2', Bm7: 'F#2', A: 'E2', 'F#m7': 'C#2' };
  const harpTable = {
    G: ['G4', 'B4', 'D5', 'G5', 'D5', 'B4', 'D5', 'G5'], A: ['A4', 'C#5', 'E5', 'A5', 'E5', 'C#5', 'E5', 'A5'],
    'F#m7': ['F#4', 'A4', 'C#5', 'F#5', 'C#5', 'A4', 'C#5', 'F#5'], Bm7: ['B4', 'D5', 'F#5', 'B5', 'F#5', 'D5', 'F#5', 'B5'],
    D: ['D5', 'F#5', 'A5', 'D6', 'A5', 'F#5', 'A5', 'D6'],
  };

  // 弦乐 + 暖 pad 全程
  prog.forEach((c, i) => {
    chordAt(add, 'strings', i, 1, CHORDS[c], { gain: i >= 8 ? 0.88 : 0.78, attack: 0.45, release: 1.25, cutoff: i >= 8 ? 2100 : 1750, cutoffEnd: i >= 8 ? 2600 : 2000, oscGain: 0.044, wet: 0.42 });
    chordAt(add, 'pad', i, 1, CHORDS[c], { gain: 0.62, attack: 0.9, release: 1.6, cutoff: 1050, oscGain: 0.045, wet: 0.35 });
  });
  // 合唱层：第 5 小节起轻、B 段更亮
  for (let i = 4; i < 16; i += 1) {
    chordAt(add, 'choir', i, 1, up(CHORDS[prog[i]], 12).slice(1, 4), { gain: i >= 8 ? 0.74 : 0.5, attack: 0.6, release: 1.2, wet: 0.58 });
  }
  // 贝斯
  prog.forEach((c, i) => {
    const r = root[c];
    const f = fifth[c];
    if (i < 8) {
      add(i * 4 + 0, 'bass', { notes: [r], beats: 2.1, gain: 0.92, style: 'soft' });
      add(i * 4 + 2.25, 'bass', { notes: [r], beats: 1.3, gain: 0.72, style: 'soft' });
      add(i * 4 + 3.5, 'bass', { notes: [f], beats: 0.45, gain: 0.5, style: 'picked' });
    } else {
      add(i * 4 + 0, 'bass', { notes: [r], beats: 1.5, gain: 0.95, style: 'soft' });
      add(i * 4 + 1.5, 'bass', { notes: [r], beats: 0.65, gain: 0.56, style: 'picked' });
      add(i * 4 + 2.5, 'bass', { notes: [r], beats: 1.1, gain: 0.8, style: 'soft' });
      add(i * 4 + 3.5, 'bass', { notes: [f], beats: 0.45, gain: 0.54, style: 'picked' });
    }
  });
  // 八音盒主题
  const melA = [
    [[0, 'F#5', 0.95], [0.5, 'A5', 0.8], [1, 'D6', 1], [1.5, 'A5', 0.72], [2, 'F#5', 0.88], [2.5, 'E5', 0.7], [3, 'D5', 0.88], [3.5, 'E5', 0.7]],
    [[0, 'D5', 0.88], [0.5, 'G5', 0.82], [1, 'B5', 0.98], [1.5, 'A5', 0.76], [2, 'G5', 0.86], [2.5, 'F#5', 0.72], [3, 'E5', 0.82], [3.5, 'D5', 0.7]],
    [[0, 'F#5', 0.9], [0.5, 'A5', 0.82], [1, 'B5', 0.98], [1.5, 'A5', 0.76], [2, 'F#5', 0.86], [2.5, 'D5', 0.7], [3, 'F#5', 0.82], [3.5, 'A5', 0.78]],
    [[0, 'A5', 0.92], [0.5, 'E5', 0.82], [1, 'C#6', 0.98], [1.5, 'A5', 0.76], [2, 'E5', 0.86], [2.5, 'D5', 0.72], [3, 'C#5', 0.82], [3.5, 'E5', 0.74]],
    [[0, 'A5', 0.9], [0.5, 'D6', 0.88], [1, 'F#6', 1], [1.5, 'D6', 0.76], [2, 'A5', 0.88], [2.5, 'F#5', 0.72], [3, 'D5', 0.86], [3.5, 'F#5', 0.72]],
    [[0, 'G5', 0.9], [0.5, 'B5', 0.84], [1, 'D6', 0.98], [1.5, 'B5', 0.76], [2, 'G5', 0.86], [2.5, 'A5', 0.8], [3, 'B5', 0.9], [3.5, 'D6', 0.84]],
    [[0, 'C#6', 0.94], [0.5, 'A5', 0.82], [1, 'E5', 0.88], [1.5, 'A5', 0.82], [2, 'C#6', 0.94], [2.5, 'E6', 0.88], [3, 'D6', 0.86], [3.5, 'C#6', 0.82]],
    [[0, 'A5', 0.88], [0.5, 'C#6', 0.82], [1, 'E6', 0.94], [1.5, 'C#6', 0.8], [2, 'A5', 0.86], [2.5, 'E5', 0.8], [3, 'A5', 0.86], [3.5, 'B5', 0.82]],
  ];
  const melB = [
    [[0, 'D6', 0.95], [0.5, 'B5', 0.82], [1, 'G5', 0.9], [1.5, 'B5', 0.82], [2, 'D6', 0.95], [2.5, 'E6', 0.86], [3, 'D6', 0.9], [3.5, 'B5', 0.76]],
    [[0, 'C#6', 0.95], [0.5, 'A5', 0.82], [1, 'E5', 0.9], [1.5, 'A5', 0.82], [2, 'C#6', 0.95], [2.5, 'D6', 0.86], [3, 'C#6', 0.9], [3.5, 'A5', 0.76]],
    [[0, 'A5', 0.9], [0.5, 'F#5', 0.82], [1, 'C#6', 0.95], [1.5, 'A5', 0.82], [2, 'F#5', 0.9], [2.5, 'A5', 0.8], [3, 'C#6', 0.9], [3.5, 'E6', 0.82]],
    [[0, 'B5', 0.9], [0.5, 'F#5', 0.8], [1, 'D6', 0.95], [1.5, 'B5', 0.8], [2, 'F#5', 0.86], [2.5, 'B5', 0.82], [3, 'D6', 0.9], [3.5, 'A5', 0.76]],
    [[0, 'G5', 0.9], [0.5, 'B5', 0.82], [1, 'D6', 0.95], [1.5, 'G6', 0.9], [2, 'D6', 0.86], [2.5, 'B5', 0.82], [3, 'G5', 0.86], [3.5, 'B5', 0.76]],
    [[0, 'A5', 0.9], [0.5, 'C#6', 0.86], [1, 'E6', 0.96], [1.5, 'C#6', 0.8], [2, 'A5', 0.86], [2.5, 'E5', 0.8], [3, 'A5', 0.86], [3.5, 'C#6', 0.82]],
    [[0, 'D6', 0.96], [0.5, 'A5', 0.82], [1, 'F#5', 0.9], [1.5, 'A5', 0.82], [2, 'D6', 0.96], [2.5, 'F#6', 0.88], [3, 'E6', 0.86], [3.5, 'D6', 0.82]],
    [[0, 'A5', 0.88], [0.5, 'F#5', 0.82], [1, 'D5', 0.88], [1.5, 'F#5', 0.76], [2, 'A5', 0.86], [2.5, 'D6', 0.92], [3, 'A5', 0.82], [3.5, 'F#5', 0.72]],
  ];
  melA.forEach((list, idx) => melody(add, 'musicBox', idx, list, { gain: 0.98, wet: 0.42 }));
  melB.forEach((list, idx) => {
    melody(add, 'musicBox', 8 + idx, list, { gain: 1.02, wet: 0.44 });
    dupMelody(add, 'glock', 8 + idx, list, 12, 0.42, { wet: 0.52 });
  });
  // 竖琴式滚奏
  for (let i = 8; i < 16; i += 1) {
    const pat = harpTable[prog[i]] || harpTable.D;
    for (let k = 0; k < 8; k += 1) {
      add(i * 4 + k * 0.5, 'harp', { notes: [pat[k]], beats: 0.5, gain: (k % 2 ? 0.36 : 0.46), pan: k % 2 ? 0.26 : -0.22, wet: 0.44 });
    }
  }
  // 高音点缀 + 空气
  add(8 * 4, 'glock', { notes: ['D6', 'A6'], beats: 1.2, gain: 0.5, wet: 0.5 });
  add(12 * 4, 'glock', { notes: ['B5', 'D6', 'G6'], beats: 1.2, gain: 0.48, wet: 0.5 });
  add(14 * 4 + 2, 'sparkle', { notes: ['D6', 'F#6', 'A6', 'D7'], gain: 0.55 });
  add(15 * 4 + 3.5, 'sparkle', { notes: ['A6', 'D7', 'F#7', 'A7'], gain: 0.72 });
  add(0, 'air', { beats: 4, gain: 0.85 });
  // 鼓：A 段温柔、B 段抬起
  for (let bar = 0; bar < 16; bar += 1) {
    const sh = [];
    for (let k = 0; k < 8; k += 1) sh.push([k * 0.5, 'shaker', (k % 2 ? 0.48 : 0.82) * (bar < 2 ? 0.7 : 1)]);
    hits(add, bar, sh);
    if (bar < 8) {
      hits(add, bar, [[0, 'kickSoft', 0.86], [2.5, 'kickSoft', 0.58], [2, 'rim', 0.62]]);
      if (bar >= 4) hits(add, bar, [[2, 'snareSoft', 0.48]]);
    } else {
      hits(add, bar, [[0, 'kickSoft', 0.95], [1.5, 'kickSoft', 0.5], [2.5, 'kickSoft', 0.72], [2, 'snareSoft', 0.74], [2, 'clap', 0.3], [2, 'rim', 0.5], [1.5, 'tamb', 0.4], [3.5, 'tamb', 0.46]]);
      for (let k = 0; k < 4; k += 1) hits(add, bar, [[k * 0.5 + 0.25, 'shaker', 0.24]]);
    }
  }
  for (let bar = 9; bar < 16; bar += 2) add(bar * 4 + 3.5, 'hatOpen', { gain: 0.46 });
  hits(add, 8, [[0, 'taiko', 0.82]]);
  hits(add, 12, [[0, 'taiko', 0.62]]);
  add(8 * 4 - 1.6, 'swell', { beats: 1.6, gain: 0.72 });
  add(16 * 4 - 1.4, 'swell', { beats: 1.4, gain: 0.5 });
}

/* <<< EXTRA TRACK BUILDERS >>> */

const TRACK_DEFS = {
  hub: {
    id: 'hub', title: '借一点星光', bpm: 84, bars: 16, gain: 2.1, wet: 0.85, fadeIn: 1.2,
    bed: null, build: buildHub,
  },
  shop: {
    id: 'shop', title: '打烊后的八音盒', bpm: 88, bars: 16, gain: 1.8, wet: 0.9, fadeIn: 1.1,
    bed: { type: 'rain', pink: true, hp: 1000, lp: 5600, gain: 0.032, lfoRate: 0.11, lfoDepth: 500 },
    build: buildShop,
  },
  market: {
    id: 'market', title: '灯笼与棉花糖', bpm: 104, bars: 16, gain: 2.3, wet: 0.85, fadeIn: 0.9,
    bed: null, build: buildMarket,
  },
  tower: {
    id: 'tower', title: '齿轮与星图', bpm: 76, bars: 12, gain: 2.2, wet: 0.95, fadeIn: 1.2,
    bed: { type: 'wind', pink: true, hp: 180, lp: 1500, gain: 0.036, lfoRate: 0.07, lfoDepth: 700 },
    build: buildTower,
  },
  minigame: {
    id: 'minigame', title: '弹弹王进行曲', bpm: 140, bars: 16, gain: 1.95, wet: 0.8, fadeIn: 0.6,
    bed: null, build: buildMinigame,
  },
  ending: {
    id: 'ending', title: '星光重聚', bpm: 84, bars: 16, gain: 2.1, wet: 0.95, fadeIn: 1.3,
    bed: null, build: buildEnding,
  },
};

const TRACKS = {};
function compileTrack(def) {
  const beatSec = 60 / def.bpm;
  const raw = [];
  const add = (beat, voice, ev = {}) => {
    if (!VOICES[voice]) return;
    raw.push({ beat, voice, ...ev });
  };
  try {
    def.build(add, beatSec);
  } catch (err) {
    /* 单个曲目构建失败不应拖垮引擎：留下可用的空循环 */
  }
  const events = raw
    .map((e) => {
      const notes = e.notes || [];
      const freqs = notes.map((n) => noteFreq(n));
      const beats = e.beats == null ? 0.5 : e.beats;
      return { ...e, freqs, t: e.beat * beatSec, dur: e.durSec != null ? e.durSec : beats * beatSec };
    })
    .sort((a, b) => a.t - b.t);
  const loopBeats = def.bars * 4;
  return { ...def, beatSec, loopBeats, loopDur: loopBeats * beatSec, events };
}
for (const [id, def] of Object.entries(TRACK_DEFS)) {
  try {
    TRACKS[id] = compileTrack({ ...def, id });
  } catch (_) {
    /* ignore */
  }
}

function trackForScene(scene) {
  if (!scene || scene === 'silent') return null;
  return TRACKS[scene] || TRACKS.hub || null;
}

/* ============================================================================
 * 环境声床（雨声 / 风 / 夜气）：循环噪声 + 滤波，随场景淡入淡出
 * ========================================================================== */
function startBed(core, bus, bed) {
  if (!bed || !core.ctx) return null;
  const ctx = core.ctx;
  try {
    const src = ctx.createBufferSource();
    src.buffer = bed.pink ? core.pink : core.white;
    src.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = bed.hp == null ? 200 : bed.hp;
    hp.Q.value = 0.5;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = bed.lp == null ? 6000 : bed.lp;
    lp.Q.value = 0.4;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(hp);
    hp.connect(lp);
    lp.connect(g);
    g.connect(bus.dry);
    let lfo = null;
    let lfoGain = null;
    if (bed.lfoRate) {
      lfo = ctx.createOscillator();
      lfo.frequency.value = bed.lfoRate;
      lfoGain = ctx.createGain();
      lfoGain.gain.value = bed.lfoDepth == null ? 800 : bed.lfoDepth;
      lfo.connect(lfoGain);
      lfoGain.connect(lp.frequency);
      lfo.start();
    }
    src.start();
    return { src, g, lfo, lfoGain, gainTarget: bed.gain == null ? 0.03 : bed.gain };
  } catch (_) {
    return null;
  }
}
function fadeBed(core, handle, to, seconds) {
  if (!handle || !core.ctx) return;
  try {
    const now = core.ctx.currentTime;
    handle.g.gain.cancelScheduledValues(now);
    handle.g.gain.setValueAtTime(Math.max(EPS, handle.g.gain.value), now);
    handle.g.gain.linearRampToValueAtTime(Math.max(0, to), now + Math.max(0.02, seconds));
  } catch (_) {
    /* ignore */
  }
}
function stopBed(handle, delayMs = 0) {
  if (!handle) return;
  setTimeout(() => {
    try {
      handle.src.stop();
    } catch (_) {
      /* ignore */
    }
    try {
      handle.lfo && handle.lfo.stop();
    } catch (_) {
      /* ignore */
    }
    try {
      handle.g.disconnect();
    } catch (_) {
      /* ignore */
    }
  }, Math.max(0, delayMs));
}

/* ============================================================================
 * 离线渲染（QA / 调音 / 文档波形）：不发声、不依赖用户手势
 * ========================================================================== */
export async function renderAdventureOffline(request = {}) {
  const kind = request.kind === 'sfx' ? 'sfx' : 'scene';
  const OC = typeof window !== 'undefined' ? window.OfflineAudioContext || window.webkitOfflineAudioContext : null;
  if (!OC) throw new Error('OfflineAudioContext is not available');
  const sampleRate = clamp(numOr(request.sampleRate, 44100), 22050, 48000);

  if (kind === 'sfx') {
    const name = resolveSfxName(request.name);
    if (!name) throw new Error(`unknown sfx: ${request.name}`);
    const meta = SFX_PRESETS[name];
    const gain = clamp(numOr(request.gain, 1), 0.01, 4);
    const rate = clamp(numOr(request.rate, 1), 0.5, 2);
    const level = SFX_LEVEL[name] == null ? 1 : SFX_LEVEL[name];
    const seconds = clamp(numOr(request.seconds, meta.dur + 1.1), 0.2, 8);
    const frames = Math.ceil(seconds * sampleRate);
    const ctx = new OC(2, frames, sampleRate);
    const core = createCore(ctx, { audible: true });
    const total = gain * level;
    const dry = ctx.createGain();
    dry.gain.value = total;
    dry.connect(core.sfxBus);
    const bus = { dry, wet: core.reverbIn, wetScale: total };
    try {
      meta.fn(core, 0.02, rate, bus);
    } catch (_) {
      /* ignore */
    }
    return ctx.startRendering();
  }

  const scene = resolveSceneName(request.name || request.scene || 'hub') || 'hub';
  const track = trackForScene(scene);
  if (!track) throw new Error(`unknown scene: ${request.name || request.scene}`);
  const seconds = clamp(numOr(request.seconds, Math.min(track.loopDur * 2, 60)), 1, 180);
  const gain = clamp(numOr(request.gain, 1), 0.01, 2);
  const frames = Math.ceil(seconds * sampleRate);
  const ctx = new OC(2, frames, sampleRate);
  const core = createCore(ctx, { audible: true });
  const dry = ctx.createGain();
  dry.gain.value = (track.gain == null ? 0.9 : track.gain) * gain;
  dry.connect(core.musicBus);
  const wet = ctx.createGain();
  wet.gain.value = track.wet == null ? 0.85 : track.wet;
  wet.connect(core.reverbIn);
  const bus = { dry, wet, wetScale: 1 };
  // 按循环铺满整段；循环边界处尾音自然重叠
  const loops = Math.ceil((seconds + 0.05) / track.loopDur);
  for (let l = 0; l < loops; l += 1) {
    const base = l * track.loopDur;
    for (const ev of track.events) {
      const t = base + ev.t;
      if (t >= seconds - 0.02) continue;
      try {
        VOICES[ev.voice](core, { ...ev, t }, bus);
      } catch (_) {
        /* ignore */
      }
    }
  }
  if (track.bed) {
    const bed = startBed(core, bus, track.bed);
    if (bed) {
      try {
        const fade = 0.9;
        bed.g.gain.setValueAtTime(EPS, 0);
        bed.g.gain.linearRampToValueAtTime(bed.gainTarget, fade);
        bed.g.gain.setValueAtTime(bed.gainTarget, Math.max(fade + 0.05, seconds - fade));
        bed.g.gain.linearRampToValueAtTime(EPS, seconds);
      } catch (_) {
        /* ignore */
      }
    }
  }
  return ctx.startRendering();
}

/* ============================================================================
 * 引擎
 * ========================================================================== */
export function createAdventureAudio(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const manualContext = opts.audioContext || opts.context || null;
  const ownsContext = !manualContext;

  let muted = opts.muted == null ? readStoredMute() : Boolean(opts.muted);
  let ctx = null;
  let core = null;
  let unlocked = false;
  let destroyed = false;
  let hiddenPaused = false;
  let gestureArmed = false;
  let unlockPromise = null;
  let wantedScene = resolveSceneName(opts.scene || opts.startScene || 'silent') || 'silent';
  let channel = null;
  let schedulerTimer = 0;
  let lastBed = null;
  let fadeToken = 0;
  let sfxScheduled = 0;
  let lastSfxAt = 0;
  let sfxTokens = 18;
  let sfxTokenAt = 0;
  let retired = [];

  function debug(level, ...args) {
    if (opts.debug) {
      try {
        if (level === 'warn') console.warn('[adventure-audio]', ...args);
      } catch (_) {
        /* ignore */
      }
    }
  }

  /* ---------------------------- 手势 / 可见性 ---------------------------- */
  function armGesture() {
    if (!HAS_DOM || gestureArmed || destroyed) return;
    gestureArmed = true;
    for (const ev of ['pointerdown', 'touchstart', 'keydown', 'click']) {
      try {
        window.addEventListener(ev, onGesture, { capture: true, passive: true });
      } catch (_) {
        try {
          window.addEventListener(ev, onGesture, true);
        } catch (__) {
          /* ignore */
        }
      }
    }
  }
  function disarmGesture() {
    if (!HAS_DOM || !gestureArmed) return;
    gestureArmed = false;
    for (const ev of ['pointerdown', 'touchstart', 'keydown', 'click']) {
      try {
        window.removeEventListener(ev, onGesture, { capture: true, passive: true });
      } catch (_) {
        try {
          window.removeEventListener(ev, onGesture, true);
        } catch (__) {
          /* ignore */
        }
      }
    }
  }
  function onGesture() {
    unlock().catch(() => {});
  }
  function onVisibility() {
    if (destroyed) return;
    const hidden = isHidden();
    if (hidden === hiddenPaused) return;
    hiddenPaused = hidden;
    if (hidden) {
      stopChannel(0.14);
    } else {
      // 页面回到前台：某些浏览器会把 ctx 挂起；先尝试恢复，再续播当前场景
      if (ctx && ctx.state === 'suspended') {
        try {
          const p = ctx.resume();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (!destroyed && !hiddenPaused && !muted) {
                unlocked = true;
                disarmGesture();
                syncScene();
              }
            }, () => {});
          }
        } catch (_) {
          /* ignore */
        }
      }
      if (ctx && ctx.state === 'running' && unlocked && !muted) syncScene();
    }
  }
  function onCtxState() {
    if (destroyed || !ctx) return;
    if (ctx.state === 'running') {
      unlocked = true;
      disarmGesture();
      if (!muted && !hiddenPaused) syncScene();
    } else {
      unlocked = false;
      armGesture();
    }
  }

  /* ---------------------------- 上下文 ---------------------------- */
  function ensureContext() {
    if (destroyed) return null;
    if (ctx) return ctx;
    if (manualContext) {
      ctx = manualContext;
    } else {
      const AC = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
      if (!AC) return null;
      try {
        ctx = new AC({ latencyHint: 'interactive' });
      } catch (_) {
        try {
          ctx = new AC();
        } catch (__) {
          ctx = null;
          return null;
        }
      }
    }
    if (!ctx) return null;
    try {
      core = createCore(ctx, { audible: !muted });
    } catch (_) {
      core = null;
      return null;
    }
    try {
      ctx.addEventListener('statechange', onCtxState);
    } catch (_) {
      /* ignore */
    }
    return ctx;
  }

  function markUnlocked() {
    unlocked = true;
    disarmGesture();
    if (!muted && !hiddenPaused) syncScene();
  }

  function unlock() {
    if (destroyed) return Promise.resolve(null);
    let c = null;
    try {
      c = ensureContext();
    } catch (_) {
      c = null;
    }
    if (!c) return Promise.resolve(null);
    if (c.state === 'running') {
      markUnlocked();
      return Promise.resolve(c);
    }
    if (unlockPromise) return unlockPromise;
    try {
      const p = Promise.resolve(c.resume());
      unlockPromise = p.then(
        () => {
          unlockPromise = null;
          if (!destroyed && c.state === 'running') markUnlocked();
          else armGesture();
          return c;
        },
        () => {
          unlockPromise = null;
          armGesture();
          return c;
        }
      );
    } catch (_) {
      unlockPromise = null;
      armGesture();
      return Promise.resolve(c);
    }
    return unlockPromise;
  }

  /* ---------------------------- 静音 ---------------------------- */
  function applyMuteGain(instant) {
    if (!ctx || !core) return;
    try {
      const now = ctx.currentTime;
      const target = muted ? 0 : MASTER_LEVEL;
      const g = core.master.gain;
      g.cancelScheduledValues(now);
      if (instant) {
        g.setValueAtTime(target, now);
      } else {
        g.setValueAtTime(Math.max(0.0001, g.value), now);
        g.linearRampToValueAtTime(target, now + 0.14);
      }
    } catch (_) {
      /* ignore */
    }
  }
  function emitMuteEvent() {
    if (!HAS_DOM) return;
    try {
      window.dispatchEvent(new CustomEvent('borrowed-wonders:audio-muted', { detail: { muted } }));
      window.dispatchEvent(new CustomEvent('adventure:audio-muted', { detail: { muted } }));
    } catch (_) {
      /* ignore */
    }
  }
  function isMuted() {
    return muted;
  }
  function setMuted(value) {
    const next = Boolean(value);
    const changed = next !== muted;
    muted = next;
    persistMuted(muted);
    if (ctx && core) {
      if (muted) {
        stopChannel(0.18);
        applyMuteGain(false);
        stopScheduler();
      } else {
        applyMuteGain(false);
        if (unlocked && !hiddenPaused) syncScene();
      }
    }
    if (changed) emitMuteEvent();
    return muted;
  }
  function toggleMuted() {
    return setMuted(!muted);
  }

  /* ---------------------------- 音乐通道 ---------------------------- */
  function stopScheduler() {
    if (schedulerTimer) {
      clearInterval(schedulerTimer);
      schedulerTimer = 0;
    }
  }
  function ensureScheduler() {
    if (schedulerTimer || destroyed) return;
    schedulerTimer = setInterval(schedulerTick, SCHED_INTERVAL_MS);
  }
  function scheduleEvent(ch, ev, absT) {
    if (!core || !ctx) return;
    const voice = VOICES[ev.voice];
    if (typeof voice !== 'function') return;
    const when = Math.max(absT, ctx.currentTime + 0.008);
    try {
      voice(core, { ...ev, t: when }, ch.bus);
    } catch (err) {
      debug('warn', 'voice failed', ev.voice, err && err.message);
    }
  }
  function schedulerTick() {
    if (destroyed || hiddenPaused || muted || !ctx || !channel) return;
    const ch = channel;
    const now = ctx.currentTime;
    const horizon = now + LOOKAHEAD_SEC;
    let guard = 0;
    try {
      while (guard < 96) {
        if (ch.nextIdx >= ch.events.length) {
          ch.nextIdx = 0;
          ch.loopStart += ch.loopDur;
          ch.loopCount += 1;
        }
        const ev = ch.events[ch.nextIdx];
        if (!ev) {
          ch.nextIdx = 0;
          ch.loopStart += ch.loopDur;
          guard += 1;
          continue;
        }
        const absT = ch.loopStart + ev.t;
        if (absT > horizon) break;
        ch.nextIdx += 1;
        guard += 1;
        scheduleEvent(ch, ev, absT);
      }
    } catch (err) {
      debug('warn', 'scheduler error', err && err.message);
    }
  }

  function stopChannel(fadeMs) {
    const ch = channel;
    if (!ch) {
      stopScheduler();
      return;
    }
    channel = null;
    fadeToken += 1;
    const token = fadeToken;
    stopScheduler();
    const fade = Math.max(0.03, (fadeMs == null ? DEFAULT_FADE_OUT * 1000 : fadeMs) / 1000);
    const now = ctx ? ctx.currentTime : 0;
    try {
      for (const node of [ch.fadeDry, ch.fadeWet]) {
        if (!node) continue;
        const g = node.gain;
        g.cancelScheduledValues(now);
        g.setValueAtTime(Math.max(EPS, g.value), now);
        g.linearRampToValueAtTime(EPS, now + fade);
      }
    } catch (_) {
      /* ignore */
    }
    const bed = ch.bed;
    if (bed) {
      try {
        fadeBed(core, bed, 0, Math.min(fade, 0.35));
      } catch (_) {
        /* ignore */
      }
      stopBed(bed, Math.round((fade + 0.25) * 1000));
    }
    // 等淡出完成后再断开；期间旧通道的尾音仍会被 fade 压到 0
    const cleanupMs = Math.round((fade + 0.28) * 1000);
    setTimeout(() => {
      try {
        ch.fadeDry.disconnect();
        ch.fadeWet.disconnect();
        ch.dry.disconnect();
        ch.wet.disconnect();
      } catch (_) {
        /* ignore */
      }
    }, cleanupMs);
    retired.push({ token, at: Date.now() });
    if (retired.length > 24) retired = retired.slice(-12);
    void token;
  }

  function startChannel(scene) {
    if (destroyed || !ctx || !core || !unlocked || muted || hiddenPaused) return false;
    const track = trackForScene(scene);
    if (!track) {
      stopChannel(0.2);
      return false;
    }
    stopChannel(DEFAULT_FADE_OUT * 1000);
    const now = ctx.currentTime;
    const dry = ctx.createGain();
    dry.gain.value = 1;
    const wet = ctx.createGain();
    wet.gain.value = track.wet == null ? 0.85 : track.wet;
    const fadeDry = ctx.createGain();
    const fadeWet = ctx.createGain();
    const targetGain = track.gain == null ? 0.9 : track.gain;
    const fadeIn = Math.max(0.08, track.fadeIn == null ? DEFAULT_FADE_IN : track.fadeIn);
    try {
      fadeDry.gain.setValueAtTime(EPS, now);
      fadeDry.gain.linearRampToValueAtTime(targetGain, now + fadeIn);
      fadeWet.gain.setValueAtTime(EPS, now);
      fadeWet.gain.linearRampToValueAtTime(1, now + fadeIn);
      dry.connect(fadeDry);
      fadeDry.connect(core.musicBus);
      wet.connect(fadeWet);
      fadeWet.connect(core.reverbIn);
    } catch (_) {
      /* ignore */
    }
    const ch = {
      scene, track, dry, wet, fadeDry, fadeWet,
      bus: { dry, wet, wetScale: 1 },
      events: track.events, loopDur: track.loopDur,
      nextIdx: 0, loopStart: now + 0.08, loopCount: 0, bed: null,
    };
    if (track.bed) {
      const bed = startBed(core, ch.bus, track.bed);
      if (bed) {
        ch.bed = bed;
        try {
          bed.g.gain.setValueAtTime(EPS, now);
          bed.g.gain.linearRampToValueAtTime(bed.gainTarget, now + Math.max(0.6, fadeIn));
        } catch (_) {
          /* ignore */
        }
      }
    }
    channel = ch;
    ensureScheduler();
    schedulerTick();
    return true;
  }

  function syncScene() {
    if (destroyed) return;
    const allowed = Boolean(ctx && core && unlocked && !muted && !hiddenPaused);
    if (!allowed) {
      if (channel) stopChannel(0.25);
      return;
    }
    if (wantedScene === 'silent') {
      stopChannel(DEFAULT_FADE_OUT * 1000);
      return;
    }
    if (channel && channel.scene === wantedScene) return;
    if (ctx.state === 'suspended') {
      // 等待手势/恢复；不在这里强行 resume（避免自动播放策略告警）
      armGesture();
      return;
    }
    startChannel(wantedScene);
  }

  function setScene(scene, sceneOpts = {}) {
    if (destroyed) return wantedScene;
    const resolved = resolveSceneName(scene);
    if (!resolved) return wantedScene;
    const fadeMs = clamp(numOr(sceneOpts && sceneOpts.fadeMs, DEFAULT_FADE_OUT * 1000), 0, 4000);
    if (resolved === wantedScene) {
      if (!channel && resolved !== 'silent') syncScene();
      return wantedScene;
    }
    wantedScene = resolved;
    if (!ctx || !unlocked || muted || hiddenPaused) return wantedScene;
    if (resolved === 'silent') {
      stopChannel(fadeMs);
    } else {
      if (channel && fadeMs > 0) {
        // 旧场景快速淡出后新场景淡入（先建立新通道，旧的 0.7 倍淡出，重叠很短）
        startChannel(resolved);
      } else {
        startChannel(resolved);
      }
    }
    return wantedScene;
  }

  /* ---------------------------- SFX ---------------------------- */
  function refillSfxTokens() {
    const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const dt = Math.max(0, (now - sfxTokenAt) / 1000);
    sfxTokenAt = now;
    sfxTokens = Math.min(18, sfxTokens + dt * 42);
    return now;
  }
  function scheduleSfx(canon, sfxOpts = {}) {
    if (!ctx || !core || muted || hiddenPaused || destroyed) return false;
    const meta = SFX_PRESETS[canon];
    if (!meta) return false;
    const o = sfxOpts && typeof sfxOpts === 'object' ? sfxOpts : {};
    const gain = clamp(numOr(o.gain != null ? o.gain : o.volume, 1), 0, 4);
    if (gain <= 0) return false;
    const rate = clamp(numOr(o.rate, 1), 0.5, 2) * (1 + (Math.random() - 0.5) * 0.022);
    const pan = clamp(numOr(o.pan, 0), -1, 1);
    const delay = clamp(numOr(o.delay, 0), 0, 2.5);
    const level = SFX_LEVEL[canon] == null ? 1 : SFX_LEVEL[canon];
    const total = Math.min(10, gain * level);

    let t0;
    try {
      t0 = ctx.currentTime + 0.014 + delay;
    } catch (_) {
      return false;
    }
    let dry;
    let bus;
    try {
      dry = ctx.createGain();
      dry.gain.value = total;
      let tail = dry;
      if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        dry.connect(p);
        tail = p;
      }
      tail.connect(core.sfxBus);
      bus = { dry, wet: core.reverbIn, wetScale: total };
      meta.fn(core, t0, rate, bus);
    } catch (err) {
      debug('warn', 'sfx failed', canon, err && err.message);
      return false;
    }
    sfxScheduled += 1;
    lastSfxAt = t0;
    return true;
  }
  function sfx(name, sfxOpts) {
    if (destroyed || muted || hiddenPaused) return false;
    const canon = resolveSfxName(name);
    if (!canon) return false;
    if (!ctx || !core) {
      // 自动播放策略：首次交互由手势监听解锁；这里再兜底尝试一次。
      // 即使 resume 还在途中，也先把手势内的 SFX 排进时间线（与共享引擎一致的策略）。
      try {
        const c = ensureContext();
        if (c && c.state !== 'running') {
          const p = c.resume();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (!destroyed && c.state === 'running') markUnlocked();
            }, () => {});
          }
        }
      } catch (_) {
        /* ignore */
      }
    }
    if (!ctx || !core) return false;
    refillSfxTokens();
    if (sfxTokens < 1) return false;
    sfxTokens -= 1;
    return scheduleSfx(canon, sfxOpts);
  }

  /* ---------------------------- 状态 / 生命周期 ---------------------------- */
  function getState() {
    return {
      version: VERSION,
      muted,
      unlocked,
      ctxState: ctx ? ctx.state : 'none',
      hiddenPaused,
      gestureArmed,
      wantedScene,
      currentScene: channel ? channel.scene : null,
      channelActive: Boolean(channel),
      track: channel ? channel.track.id : null,
      loopCount: channel ? channel.loopCount : 0,
      sfxScheduled,
      tracks: Object.keys(TRACKS),
      destroyed,
    };
  }
  function getScene() {
    return wantedScene;
  }
  function listScenes() {
    return SCENE_NAMES.slice();
  }
  function listSfx() {
    return SFX_NAMES.slice();
  }
  function getTrackInfo(scene) {
    const resolved = scene == null ? wantedScene : resolveSceneName(scene);
    const t = resolved && resolved !== 'silent' ? trackForScene(resolved) : null;
    if (!t) return null;
    return {
      id: t.id, title: t.title, bpm: t.bpm, bars: t.bars, loopBeats: t.loopBeats, loopDur: Number(t.loopDur.toFixed(3)),
      events: t.events.length, gain: t.gain, wet: t.wet, bed: t.bed ? t.bed.type || 'bed' : null,
    };
  }
  /** 非契约便利：快速压掉正在响的 SFX 尾巴（暂停/退出/切场景时用），0.9s 后恢复 SFX 总线。 */
  function stopAllSfx(fadeMs = 70) {
    if (!ctx || !core || destroyed) return;
    try {
      const now = ctx.currentTime;
      const g = core.sfxBus.gain;
      const fade = clamp(numOr(fadeMs, 70), 10, 300) / 1000;
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(EPS, g.value), now);
      g.linearRampToValueAtTime(EPS, now + fade);
      g.setValueAtTime(SFX_BUS_LEVEL, now + 0.95);
    } catch (_) {
      /* ignore */
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    try {
      stopChannel(0.05);
    } catch (_) {
      /* ignore */
    }
    stopScheduler();
    disarmGesture();
    if (HAS_DOM) {
      try {
        document.removeEventListener('visibilitychange', onVisibility);
      } catch (_) {
        /* ignore */
      }
    }
    if (ctx) {
      try {
        ctx.removeEventListener('statechange', onCtxState);
      } catch (_) {
        /* ignore */
      }
      if (ownsContext) {
        try {
          const p = ctx.close();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {
          /* ignore */
        }
      }
    }
    if (lastBed) {
      stopBed(lastBed, 0);
      lastBed = null;
    }
    channel = null;
    core = null;
    ctx = null;
    unlocked = false;
    unlockPromise = null;
  }

  /* ---------------------------- 启动 ---------------------------- */
  try {
    if (HAS_DOM) {
      document.addEventListener('visibilitychange', onVisibility);
    }
  } catch (_) {
    /* ignore */
  }
  hiddenPaused = isHidden();
  armGesture();
  if (opts.autoUnlock === true) {
    // 仅 QA / 明确已知处于手势中时使用
    unlock().catch(() => {});
  }

  return {
    version: VERSION,
    unlock,
    setMuted,
    isMuted,
    toggleMuted,
    setScene,
    sfx,
    stopAllSfx,
    destroy,
    getScene,
    getState,
    listScenes,
    listSfx,
    getTrackInfo,
    get ctx() {
      return ctx;
    },
    get ready() {
      return Boolean(ctx && ctx.state === 'running');
    },
    get muted() {
      return muted;
    },
    get currentScene() {
      return channel ? channel.scene : null;
    },
  };
}

/* 默认单例（懒创建）：import audio from '/adventure/audio.js' 即可直接用 */
let defaultInstance = null;
function getDefault() {
  if (!defaultInstance) {
    try {
      defaultInstance = createAdventureAudio();
    } catch (_) {
      defaultInstance = null;
    }
  }
  return defaultInstance;
}
const adventureAudio = {
  get version() {
    return VERSION;
  },
  unlock: (...a) => (getDefault() ? getDefault().unlock(...a) : Promise.resolve(null)),
  setMuted: (...a) => (getDefault() ? getDefault().setMuted(...a) : false),
  isMuted: () => (getDefault() ? getDefault().isMuted() : false),
  toggleMuted: () => (getDefault() ? getDefault().toggleMuted() : false),
  setScene: (...a) => (getDefault() ? getDefault().setScene(...a) : 'silent'),
  sfx: (...a) => (getDefault() ? getDefault().sfx(...a) : false),
  stopAllSfx: (...a) => (getDefault() ? getDefault().stopAllSfx(...a) : undefined),
  destroy: (...a) => {
    const inst = getDefault();
    if (inst) inst.destroy(...a);
    defaultInstance = null;
  },
  getScene: () => (getDefault() ? getDefault().getScene() : 'silent'),
  getState: () => (getDefault() ? getDefault().getState() : null),
  listScenes: () => SCENE_NAMES.slice(),
  listSfx: () => SFX_NAMES.slice(),
  getTrackInfo: (...a) => (getDefault() ? getDefault().getTrackInfo(...a) : null),
  get ctx() {
    return getDefault() ? getDefault().ctx : null;
  },
  get ready() {
    return Boolean(getDefault() && getDefault().ready);
  },
  get muted() {
    return getDefault() ? getDefault().muted : false;
  },
  get currentScene() {
    return getDefault() ? getDefault().currentScene : null;
  },
};

export { adventureAudio, SFX_NAMES, SCENE_NAMES };
export default adventureAudio;
