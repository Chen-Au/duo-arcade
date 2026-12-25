/* ============================================================================
 * 双人电玩街 · DUO ARCADE — 共享音频引擎 (public/js/audio.js)
 * ----------------------------------------------------------------------------
 * 契约（docs/CONTRACTS.md §5）：
 *   import { audio } from '../audio.js';
 *   audio.unlock()                 首次用户手势时调用；幂等；返回 Promise<AudioContext|null>
 *   audio.sfx(name, opts?)         opts: { gain?: 1, rate?: 1, pan?: -1..1, delay?: 秒 }
 *   audio.startMusic(track, opts?) track: 'hub' | 'rink' | 'ink' | 'duel' | 'kitchen' | 'tower' | 'gambit'；交叉淡入；重复调用不重启
 *   audio.stopMusic(opts?)         { fadeMs?: 400 }
 *   audio.ctx                      AudioContext（未解锁时 null）
 *   audio.isMuted() / audio.setMuted(bool) / audio.toggleMuted()
 *
 * 额外便利（非契约、向后兼容）：
 *   audio.masterIn                 AudioNode：外部音源（如心跳节拍的主曲）接入这里，
 *                                  即可共享全局静音、主增益、压缩/软限幅。解锁后非 null。
 *   audio.say(name, opts?)         播放 public/audio/voices/<name>.mp3 中文语音（可选彩蛋）
 *   audio.currentTrack             当前期望播放的音乐名（或 null）
 *   audio.ready                    上下文是否 running
 *   audio._renderOffline(name,o)   仅 QA/测试用：离线渲染一个 SFX，返回 AudioBuffer
 *
 * 设计：
 *   - 零外部依赖、零网络音频；SFX 全部用 Web Audio 实时分层合成（osc / FM / 滤波噪声 /
 *     drive 失真 / 短混响），每个音都有专属音色、包络与随机微抖动，不是默认蜂鸣。
 *   - BGM 为本地 32kHz/16bit 立体声无缝循环 WAV（scripts/audio/gen_music.py 生成，
 *     源在 public/audio/music/），由 AudioBufferSourceNode 循环播放 → 采样级无缝、零堆积。
 *   - 主链路：各 bus → masterIn → 静音/主增益 → 压缩 → 软限幅 → destination。
 *     静态曲线保证不硬削波；SFX 与 BGM 分 bus 调平，SFX 始终压过 BGM。
 *   - 自动播放策略：首次可信手势（pointerdown/touchstart/keydown，捕获阶段）自动创建并
 *     resume；App 显式调用 unlock() 同样有效；被系统挂起后会在下一次手势自动恢复。
 *   - 静音偏好持久化到 localStorage('duo-arcade:muted')；静音时仍可创建 ctx（供音游排程），
 *     只是输出被主增益静掉；解除静音会自动恢复此前请求的 BGM。
 *   - 移动端：不依赖 AudioWorklet；使用广泛支持的节点；后台标签页暂停 BGM 并防止堆积。
 *
 * 资产：public/audio/music/{hub,rink,ink,duel,kitchen,tower,gambit}.wav，public/audio/voices/*.mp3
 * 文档：docs/AUDIO.md
 *
 * Season 2（2026-12）：新增 3 首 BGM（kitchen / tower / gambit）与 7 个预置
 * （chop / sizzle / serve / coin / build / upgrade / portal）；预置总数 43，旧 API/旧资产不变。
 * ========================================================================== */

/* ----------------------------------------------------------------------------
 * 常量与状态
 * -------------------------------------------------------------------------- */

const STORAGE_KEY = 'duo-arcade:muted';
const STORAGE_LEGACY_KEYS = ['duo-arcade-muted', 'duoArcadeMuted']; // 容错读取旧键

const MASTER_LEVEL = 0.9; // 主增益（未静音）
const MUSIC_BUS_LEVEL = 0.66; // BGM 总线：留出 SFX 频段与响度
const SFX_BUS_LEVEL = 0.95;
const EPS = 0.0001;

const AUDIO_BASE = (() => {
  try {
    return new URL('../audio/', import.meta.url).href; // -> /audio/
  } catch (_) {
    return '/audio/';
  }
})();

// 循环 WAV 清单；trim 为各曲/各场景的音量配平（生成时已做响度归一，可在浏览器里微调）
const MUSIC_TRACKS = {
  // Season 1
  hub: { file: 'music/hub.wav', trim: 0.92, fadeIn: 900 },
  rink: { file: 'music/rink.wav', trim: 1.0, fadeIn: 550 },
  ink: { file: 'music/ink.wav', trim: 1.0, fadeIn: 550 },
  duel: { file: 'music/duel.wav', trim: 0.96, fadeIn: 650 },
  // Season 2
  kitchen: { file: 'music/kitchen.wav', trim: 0.9, fadeIn: 750 }, // 深夜食堂：温暖 lo-fi/funk（96 BPM, 20.0s）
  tower: { file: 'music/tower.wav', trim: 0.97, fadeIn: 550 }, // 星港守卫：紧张推进太空 synthwave（120 BPM, 16.0s）
  gambit: { file: 'music/gambit.wav', trim: 0.96, fadeIn: 750 }, // 霓虹棋局：trip-hop / neo-noir（88.9 BPM, 21.6s）
};

// 可选中文语音彩蛋（public/audio/voices/）。文件不存在时 say() 安全 no-op。
const VOICE_FILES = {
  welcome: 'welcome.mp3',
  ready: 'ready.mp3',
  count3: 'count3.mp3',
  count2: 'count2.mp3',
  count1: 'count1.mp3',
  go: 'go.mp3',
  victory: 'victory.mp3',
  defeat: 'defeat.mp3',
  duel: 'duel.mp3',
  ink: 'ink.mp3',
};

// 语音峰值配平（依据 edge-tts 原始 mp3 解码后的实测峰值），让 say(name, {gain}) 的响度一致。
// 原始峰值：welcome .551 / ready .357 / count3 .679 / count2 .602 / count1 .366 / go .571 /
//           victory .517 / defeat .429 / duel .450 / ink .415；统一配到约 0.55 峰值。
const VOICE_TRIM = {
  welcome: 1.0,
  ready: 1.54,
  count3: 0.81,
  count2: 0.91,
  count1: 1.5,
  go: 0.96,
  victory: 1.06,
  defeat: 1.28,
  duel: 1.22,
  ink: 1.32,
};

const HAS_DOM = typeof window !== 'undefined' && typeof document !== 'undefined';
const HAS_LOCALSTORAGE = (() => {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch (_) {
    return false;
  }
})();

function readStoredMute() {
  if (!HAS_LOCALSTORAGE) return false;
  try {
    for (const key of [STORAGE_KEY, ...STORAGE_LEGACY_KEYS]) {
      const v = localStorage.getItem(key);
      if (v === '1' || v === 'true') return true;
      if (v === '0' || v === 'false') return false;
    }
  } catch (_) {
    /* 隐私模式 / 存储被禁：退回内存状态 */
  }
  return false;
}

function persistMute(value) {
  if (!HAS_LOCALSTORAGE) return;
  try {
    localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
  } catch (_) {
    /* ignore */
  }
}

let muted = readStoredMute();

// Web Audio 状态
let ctx = null;
let graph = null;
let unlocked = false; // 上下文已 running
let gestureArmed = false;
let unlockInFlight = null;

// 音乐状态
let wantedTrack = null; // 期望播放的曲目（crossfade / 恢复用）
let wantedFade = 650;
let wantedGain = 1;
let musicLoadSeq = 0;
let current = null; // 当前活跃 channel
const channels = new Set(); // 所有 channel（含淡出中）
const bufferCache = new Map(); // track -> AudioBuffer
const bufferPromises = new Map(); // track -> Promise<AudioBuffer|null>
let preloadStarted = false;

// 语音
const voiceCache = new Map();
const voicePromises = new Map();

// 一次性警告
const warned = new Set();
function warnOnce(key, ...args) {
  if (warned.has(key)) return;
  warned.add(key);
  try {
    console.warn(...args);
  } catch (_) {
    /* ignore */
  }
}

/* ----------------------------------------------------------------------------
 * 小工具
 * -------------------------------------------------------------------------- */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const numOr = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

function isHidden() {
  try {
    return HAS_DOM && document.visibilityState === 'hidden';
  } catch (_) {
    return false;
  }
}

/**
 * 把时间对齐到 Web Audio 的 128 采样渲染量子边界（向上取整，最多延迟 ~2.7ms）。
 * 原因：实测 Chromium 在 48k/32k 下，AudioBufferSourceNode（噪声/语音）若在量子中间
 * 启动、且图里同时有别的节点，偶尔会产生单采样尖峰（offline 渲染可稳定复现）；
 * 对齐启动时间后尖峰完全消失（scripts/audio/qa 有复现脚本）。对听感无可察觉影响。
 */
function quantumTime(t) {
  try {
    if (!ctx || !ctx.sampleRate) return t;
    const sr = ctx.sampleRate;
    return (Math.ceil((t * sr) / 128 - 1e-9) * 128) / sr;
  } catch (_) {
    return t;
  }
}

function dispatchMuteEvent() {
  if (!HAS_DOM) return;
  try {
    window.dispatchEvent(new CustomEvent('duo:audio-muted', { detail: { muted } }));
  } catch (_) {
    /* ignore */
  }
}

/* ----------------------------------------------------------------------------
 * 合成原语（全部立即把节点排进当前 ctx；out(node, wet) 负责接线）
 * -------------------------------------------------------------------------- */

const driveCache = new Map();
function getDriveCurve(amount) {
  const k = clamp(Math.round(amount * 2) / 2, 0.5, 14);
  let curve = driveCache.get(k);
  if (!curve) {
    const n = 1025;
    curve = new Float32Array(n);
    const norm = Math.tanh(k);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(k * x) / norm;
    }
    driveCache.set(k, curve);
  }
  return curve;
}

function driveNode(amount) {
  const ws = ctx.createWaveShaper();
  ws.curve = getDriveCurve(amount).slice();
  ws.oversample = '2x';
  return ws;
}

let softClipCurveCache = null;
function getSoftClipCurve() {
  if (softClipCurveCache) return softClipCurveCache;
  const n = 4097;
  const curve = new Float32Array(n);
  const lin = 0.72;
  const range = 1 - lin;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    const y = a <= lin ? a : lin + range * Math.tanh((a - lin) / range);
    curve[i] = x < 0 ? -y : y;
  }
  softClipCurveCache = curve;
  return curve;
}

/**
 * 单音振荡器（可滑音/低通/驱动）。指数衰减包络；传 hold+release 时改为“保持-释放”。
 * @param {number} t 绝对起音时间（ctx.currentTime 基准）
 */
function pluck(t, o, out) {
  const attack = Math.max(0.0008, o.attack == null ? 0.003 : o.attack);
  const peak = Math.max(0.0006, o.gain == null ? 0.12 : o.gain);
  const hasHold = o.hold != null;
  const dur = Math.max(0.02, o.dur == null ? 0.16 : o.dur);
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
    if (o.lpF1) {
      lp.frequency.exponentialRampToValueAtTime(
        Math.max(30, o.lpF1),
        t + Math.max(0.012, o.lpDur == null ? endT - t : o.lpDur)
      );
    }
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
    const ws = driveNode(o.drive);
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
  out(g, o.wet == null ? 0 : o.wet);
  osc.start(t);
  osc.stop(endT + 0.04);
}

/**
 * 噪声层（白/粉），可带滤波扫频、高通、驱动。指数包络或 hold+release。
 */
function noiseHit(t, o, out) {
  t = quantumTime(t); // 噪声源必须落在渲染量子边界（见 quantumTime 注释）
  const attack = Math.max(0.0006, o.attack == null ? 0.002 : o.attack);
  const peak = Math.max(0.0005, o.gain == null ? 0.12 : o.gain);
  const hasHold = o.hold != null;
  const dur = Math.max(0.015, o.dur == null ? 0.12 : o.dur);
  const rel = Math.max(0.015, o.release == null ? 0.06 : o.release);
  const endT = hasHold ? t + attack + Math.max(0, o.hold) + rel : t + Math.max(dur, attack + 0.01);

  const src = ctx.createBufferSource();
  src.buffer = o.pink ? graph.pinkNoise : graph.whiteNoise;
  src.loop = true;
  const span = Math.min(src.buffer.duration - 0.05, endT - t + 0.15);
  const off = Math.max(0, Math.random() * Math.max(0.001, src.buffer.duration - span));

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
    const ws = driveNode(o.drive);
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
  out(g, o.wet == null ? 0 : o.wet);
  src.start(t, off);
  src.stop(Math.ceil(((endT + 0.06) * ctx.sampleRate) / 128) * 128 / ctx.sampleRate);
}

/**
 * 低频冲击（正弦下滑 + 可选驱动），用 drive 的花谐波让小喇叭也能听见。
 */
function thump(t, o, out) {
  const attack = Math.max(0.001, o.attack == null ? 0.003 : o.attack);
  const peak = Math.max(0.001, o.gain == null ? 0.5 : o.gain);
  const dur = Math.max(0.05, o.dur == null ? 0.28 : o.dur);
  const endT = t + dur;
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(Math.max(16, o.f0 == null ? 170 : o.f0), t);
  osc.frequency.exponentialRampToValueAtTime(
    Math.max(14, o.f1 == null ? 45 : o.f1),
    t + Math.max(0.02, o.glide == null ? dur * 0.55 : o.glide)
  );
  let node = osc;
  if (o.drive) {
    const ws = driveNode(o.drive);
    osc.connect(ws);
    node = ws;
  }
  const g = ctx.createGain();
  g.gain.setValueAtTime(EPS, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(EPS, endT);
  node.connect(g);
  out(g, o.wet == null ? 0 : o.wet);
  osc.start(t);
  osc.stop(endT + 0.05);
}

/**
 * FM 钟/铃音：载波 + 指数衰减的调制深度；可叠一个高八度/泛音 (harm)。
 */
function fmBell(t, o, out) {
  const attack = Math.max(0.001, o.attack == null ? 0.004 : o.attack);
  const peak = Math.max(0.0006, o.gain == null ? 0.1 : o.gain);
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
  out(g, o.wet == null ? 0 : o.wet);

  carrier.start(t);
  carrier.stop(endT + 0.04);
  mod.start(t);
  mod.stop(endT + 0.04);

  if (o.harm) {
    const h = ctx.createOscillator();
    h.type = 'sine';
    h.frequency.setValueAtTime(Math.max(30, f * o.harm), t);
    const hg = ctx.createGain();
    const hp = Math.max(0.0004, peak * (o.harmGain == null ? 0.35 : o.harmGain));
    hg.gain.setValueAtTime(EPS, t);
    hg.gain.exponentialRampToValueAtTime(hp, t + attack * 1.5);
    hg.gain.exponentialRampToValueAtTime(EPS, t + dur * 0.75);
    h.connect(hg);
    out(hg, o.wet == null ? 0 : o.wet);
    h.start(t);
    h.stop(t + dur * 0.75 + 0.04);
  }
}

/* ----------------------------------------------------------------------------
 * SFX 响度校准表（增益 1 时，经主链路后的目标峰值 dBFS；由 scripts/audio/qa/live-levels.mjs
 * 在实时 AudioContext 上实测/迭代；离线渲染的 DynamicsCompressor 行为不同，仅作参考）
 * 目的：每个音效“有存在感”但彼此相对层次合理——大招/爆炸/枪声最响，UI 最轻；
 *      叠加多枚时由 master 压缩+软限幅兜底，不硬削波。
 * 未列出的预置默认 1。
 * -------------------------------------------------------------------------- */
const SFX_LEVEL = {
  // 以下按“实机实时 AudioContext 峰值”校准（scripts/audio/qa/live-levels.mjs）；gain=1 时:
  // 大事件（实时峰值约 -2.5 ~ -3.5 dBFS）
  gunshot: 0.65,
  goal: 0.98,
  'ui-victory': 1.26,
  explode: 0.85,
  // 强调/失败/心跳（约 -5 ~ -7 dBFS）
  heartbeat: 0.68,
  'ui-defeat': 1.52,
  hit: 0.94,
  alarm: 1.66,
  'ui-go': 1.7,
  'ui-countdown': 1.47,
  tick: 1.64,
  // 玩法反馈（约 -8 ~ -10 dBFS）
  fail: 1.86,
  perfect: 2.28,
  powerup: 2.42,
  'ui-join': 2.29,
  ricochet: 2.05,
  combo: 2.6,
  'ui-error': 1.44,
  bounce: 1.08,
  'ui-ready': 1.88,
  splat: 1.88,
  great: 2.31,
  dash: 2.13,
  feint: 2.18,
  miss: 2.53,
  shoot: 1.48,
  good: 2.15,
  'ui-open': 2.66,
  'ui-close': 2.06,
  'ui-copy': 2.02,
  'ui-unready': 2.05,
  whoosh: 4.4,
  spawn: 3.26,
  'ui-tick': 2.12,
  'ui-click': 0.8,
  // 极轻交互（约 -15 dBFS）
  'ui-hover': 1.44,
  // Season 2 新预设（初始 1.0；随后按 live-levels.mjs 实机测量迭代校准，见 docs/AUDIO.md §4.1）
  chop: 0.71,
  sizzle: 1.5,
  serve: 1.91,
  coin: 0.9,
  build: 0.85,
  upgrade: 1.42,
  portal: 1.99,
};

/* ----------------------------------------------------------------------------
 * 预置 SFX（Season 1 的 36 个契约全量 + Season 2 新增 7 个 = 43 个）
 * 每个 preset: (t0, r, out) => void
 *   t0 = 绝对起音时间；r = 音高/速度倍率（含微抖动）；out(node, wet) = 接到当前 SFX 总线
 * 频率用 A4=440 的十二平均律；UI / 判定音保持中频柔和，冲击音靠低频+噪声+饱和。
 * -------------------------------------------------------------------------- */

const SFX_PRESETS = {
  /* ------------------------------ UI ------------------------------ */

  // 干脆的街机按键：高频击点 + 小三角拨弦 + 低频“嗒”
  'ui-click'(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.03 * s, gain: 0.14, attack: 0.001, type: 'highpass', f: 3000 * r, wet: 0.03 }, out);
    pluck(t, { type: 'triangle', f: 1280 * r, f1: 840 * r, dur: 0.055 * s, gain: 0.24, attack: 0.002, wet: 0.08 }, out);
    pluck(t, { type: 'sine', f: 210 * r, f1: 130 * r, dur: 0.06 * s, gain: 0.2, attack: 0.002 }, out);
    pluck(t + 0.006 * s, { type: 'sine', f: 3200 * r, dur: 0.035 * s, gain: 0.05, wet: 0.15 }, out);
  },

  // 悬浮：很轻的气流 + 短高音，刷卡片也不累
  'ui-hover'(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.025 * s, gain: 0.035, attack: 0.002, type: 'highpass', f: 4200 * r, wet: 0.05 }, out);
    pluck(t, { type: 'sine', f: 1960 * r, f1: 2200 * r, dur: 0.04 * s, gain: 0.085, attack: 0.0025, wet: 0.18 }, out);
    pluck(t, { type: 'sine', f: 2940 * r, dur: 0.028 * s, gain: 0.04, attack: 0.002, wet: 0.12 }, out);
  },

  // 面板/弹层打开：上行气扫 + 五度上滑 + 尾部星光
  'ui-open'(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.22 * s, gain: 0.09, attack: 0.06 * s, type: 'bandpass', f: 450, f1: 2800, q: 1.2, wet: 0.2 }, out);
    pluck(t, { type: 'triangle', f: 392 * r, f1: 784 * r, dur: 0.2 * s, gain: 0.16, attack: 0.012 * s, lowpass: 2800, wet: 0.25 }, out);
    pluck(t + 0.03 * s, { type: 'sine', f: 587.33 * r, f1: 1174.66 * r, dur: 0.2 * s, gain: 0.09, attack: 0.015 * s, wet: 0.25 }, out);
    fmBell(t + 0.13 * s, { f: 1567.98 * r, ratio: 2, index: 1.2, dur: 0.22 * s, gain: 0.06, wet: 0.35 }, out);
  },

  // 面板关闭：下行气扫 + 下滑音，落点轻
  'ui-close'(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.2 * s, gain: 0.08, attack: 0.015, type: 'bandpass', f: 2600, f1: 380, q: 1.1, wet: 0.18 }, out);
    pluck(t, { type: 'triangle', f: 720 * r, f1: 340 * r, dur: 0.18 * s, gain: 0.14, attack: 0.008, lowpass: 2400, wet: 0.2 }, out);
    pluck(t, { type: 'sine', f: 500 * r, f1: 220 * r, dur: 0.16 * s, gain: 0.08, attack: 0.008, wet: 0.15 }, out);
  },

  // 柔和的“不行哦”：两下低通锯齿（小三度下行）+ 低八度托底，不刺耳
  'ui-error'(t, r, out) {
    const s = 1 / r;
    for (let i = 0; i < 2; i++) {
      const tt = t + i * 0.115 * s;
      const f = (i === 0 ? 196 : 164.81) * r;
      const d = (i === 0 ? 0.11 : 0.16) * s;
      pluck(tt, { type: 'sawtooth', f, dur: d, gain: 0.16, attack: 0.008, lowpass: 760, q: 1.2, wet: 0.06 }, out);
      pluck(tt, { type: 'triangle', f: f * 0.5, dur: d, gain: 0.12, attack: 0.008, lowpass: 400 }, out);
      noiseHit(tt, { dur: 0.07 * s, gain: 0.04, type: 'bandpass', f: 900, q: 1.5, wet: 0.05 }, out);
    }
  },

  // 复制成功：双高音 “叮-叮” + 一点亮粉
  'ui-copy'(t, r, out) {
    const s = 1 / r;
    pluck(t, { type: 'sine', f: 1320 * r, dur: 0.05 * s, gain: 0.14, attack: 0.002, wet: 0.12 }, out);
    pluck(t + 0.045 * s, { type: 'sine', f: 1980 * r, dur: 0.07 * s, gain: 0.11, attack: 0.002, wet: 0.18 }, out);
    fmBell(t + 0.09 * s, { f: 2640 * r, ratio: 2, index: 0.8, dur: 0.16 * s, gain: 0.055, wet: 0.3 }, out);
    noiseHit(t, { dur: 0.02 * s, gain: 0.05, type: 'highpass', f: 4000, wet: 0.03 }, out);
  },

  // 准备就绪：E5→B5 上行五度钟音，明亮但不尖
  'ui-ready'(t, r, out) {
    const s = 1 / r;
    fmBell(t, { f: 659.25 * r, ratio: 2, index: 0.9, dur: 0.28 * s, gain: 0.14, wet: 0.3 }, out);
    fmBell(t + 0.085 * s, { f: 987.77 * r, ratio: 2, index: 1.0, dur: 0.36 * s, gain: 0.14, wet: 0.34 }, out);
    pluck(t + 0.085 * s, { type: 'triangle', f: 493.88 * r, dur: 0.2 * s, gain: 0.08, wet: 0.2 }, out);
    noiseHit(t + 0.085 * s, { dur: 0.14 * s, gain: 0.04, attack: 0.02, type: 'highpass', f: 5000, wet: 0.2 }, out);
  },

  // 取消准备：A5→E5 下行，较软
  'ui-unready'(t, r, out) {
    const s = 1 / r;
    fmBell(t, { f: 880 * r, ratio: 2, index: 0.8, dur: 0.26 * s, gain: 0.11, wet: 0.28 }, out);
    fmBell(t + 0.09 * s, { f: 659.25 * r, ratio: 2, index: 0.8, dur: 0.3 * s, gain: 0.1, wet: 0.28 }, out);
    pluck(t + 0.09 * s, { type: 'triangle', f: 329.63 * r, dur: 0.2 * s, gain: 0.07, wet: 0.15 }, out);
  },

  // 玩家加入：G 大调四音上行琶音 + 气声星尘，像门口风铃
  'ui-join'(t, r, out) {
    const s = 1 / r;
    const notes = [783.99, 987.77, 1174.66, 1567.98];
    notes.forEach((f, i) => {
      fmBell(t + i * 0.075 * s, { f: f * r, ratio: 2, index: 1.0, dur: (0.42 - i * 0.03) * s, gain: 0.11, wet: 0.34 }, out);
      pluck(t + i * 0.075 * s, { type: 'triangle', f: f * r, dur: 0.16 * s, gain: 0.045, wet: 0.22 }, out);
    });
    noiseHit(t, { dur: 0.3 * s, gain: 0.035, attack: 0.08, type: 'bandpass', f: 3000, f1: 7000, q: 1.4, wet: 0.35 }, out);
  },

  // 3-2-1：温暖的街机蜂鸣（三角+正弦泛音+低八度），短促有辨识度
  'ui-countdown'(t, r, out) {
    const s = 1 / r;
    pluck(t, { type: 'triangle', f: 880 * r, dur: 0.2 * s, gain: 0.2, attack: 0.006, hold: 0.075 * s, release: 0.09 * s, lowpass: 2400, wet: 0.1 }, out);
    pluck(t, { type: 'sine', f: 1760 * r, dur: 0.12 * s, gain: 0.06, attack: 0.006, wet: 0.14 }, out);
    pluck(t, { type: 'sine', f: 440 * r, dur: 0.16 * s, gain: 0.1, attack: 0.006, wet: 0.04 }, out);
    noiseHit(t, { dur: 0.015 * s, gain: 0.05, type: 'highpass', f: 3500, wet: 0.02 }, out);
  },

  // GO：噪声上扬 + D-A-D-A 开放五度和弦（无三度，和所有关卡 BGM 都协和）+ 低鼓
  'ui-go'(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.16 * s, gain: 0.12, attack: 0.03 * s, type: 'bandpass', f: 500, f1: 3200, q: 1.2, wet: 0.2 }, out);
    [293.66, 440, 587.33, 880].forEach((f) => {
      pluck(t + 0.035 * s, { type: 'sawtooth', f: f * r, dur: 0.34 * s, gain: 0.075, attack: 0.008, lowpass: 3200, q: 0.8, wet: 0.22 }, out);
    });
    fmBell(t + 0.035 * s, { f: 1174.66 * r, ratio: 2, index: 1.2, dur: 0.3 * s, gain: 0.1, wet: 0.3 }, out);
    thump(t + 0.02 * s, { f0: 150 * r, f1: 52 * r, dur: 0.24 * s, gain: 0.32, drive: 1.6, wet: 0.05 }, out);
    noiseHit(t + 0.03 * s, { dur: 0.12 * s, gain: 0.1, type: 'bandpass', f: 1800, q: 0.8, wet: 0.15 }, out);
  },

  // 胜利：C 大调小号角（G-C-E-G → C 和弦）+ 钟琴星光 + 低鼓
  'ui-victory'(t, r, out) {
    const s = 1 / r;
    const lead = [
      [392.0, 0.0, 0.16],
      [523.25, 0.11, 0.16],
      [659.25, 0.22, 0.16],
      [783.99, 0.33, 0.22],
    ];
    lead.forEach(([f, dt, d]) => {
      pluck(t + dt * s, { type: 'sawtooth', f: f * r, dur: (d + 0.12) * s, gain: 0.1, attack: 0.012, lowpass: 2600, q: 0.9, wet: 0.28 }, out);
      pluck(t + dt * s, { type: 'triangle', f: f * 2 * r, dur: (d + 0.08) * s, gain: 0.07, attack: 0.01, wet: 0.3 }, out);
      fmBell(t + dt * s, { f: f * 2 * r, ratio: 2, index: 0.9, dur: (d + 0.12) * s, gain: 0.05, wet: 0.34 }, out);
    });
    [523.25, 659.25, 783.99, 1046.5].forEach((f) => {
      pluck(t + 0.46 * s, { type: 'sawtooth', f: f * r, gain: 0.085, attack: 0.015, hold: 0.34 * s, release: 0.55 * s, lowpass: 3000, q: 0.8, wet: 0.32 }, out);
    });
    fmBell(t + 0.46 * s, { f: 2093 * r, ratio: 2, index: 1.0, dur: 0.9 * s, gain: 0.06, wet: 0.4 }, out);
    thump(t + 0.46 * s, { f0: 130 * r, f1: 60 * r, dur: 0.4 * s, gain: 0.35, drive: 1.5, wet: 0.1 }, out);
    noiseHit(t + 0.46 * s, { dur: 0.4 * s, gain: 0.12, attack: 0.004, type: 'highpass', f: 4500, wet: 0.3 }, out);
    [1046.5, 1318.51, 1567.98, 2093, 2637.02].forEach((f, i) => {
      fmBell(t + (0.52 + i * 0.085) * s, { f: f * r, ratio: 2, index: 1.0, dur: 0.34 * s, gain: 0.055, wet: 0.4 }, out);
    });
  },

  // 失败：E 小调五声音阶下行（E5-D5-B4-G4），低通锯齿“长号”+ 尾音下滑
  'ui-defeat'(t, r, out) {
    const s = 1 / r;
    const seq = [
      [659.25, 0.0, 0.3],
      [587.33, 0.22, 0.3],
      [493.88, 0.44, 0.34],
      [392.0, 0.7, 0.55],
    ];
    seq.forEach(([f, dt, d], i) => {
      const bend = i === 3 ? f * 0.93 : null;
      pluck(t + dt * s, { type: 'sawtooth', f: f * r, f1: bend ? bend * r : null, dur: d * s, gain: 0.13, attack: 0.03, lowpass: 900, q: 0.8, wet: 0.3 }, out);
      pluck(t + dt * s, { type: 'triangle', f: f * 0.5 * r, f1: bend ? bend * 0.5 * r : null, dur: d * s, gain: 0.1, attack: 0.03, lowpass: 700, wet: 0.2 }, out);
    });
    thump(t + 0.7 * s, { f0: 110 * r, f1: 55 * r, dur: 0.55 * s, gain: 0.3, drive: 1.2, wet: 0.1 }, out);
    noiseHit(t, { dur: 0.7 * s, gain: 0.04, attack: 0.15, type: 'bandpass', f: 700, f1: 300, q: 0.8, wet: 0.3 }, out);
  },

  // 轻点时间线/列表：比 countdown 更短更轻的“嗒”
  'ui-tick'(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.018 * s, gain: 0.05, type: 'highpass', f: 3800, wet: 0.03 }, out);
    pluck(t, { type: 'sine', f: 1760 * r, dur: 0.04 * s, gain: 0.1, attack: 0.002, wet: 0.08 }, out);
    pluck(t, { type: 'sine', f: 2637 * r, dur: 0.028 * s, gain: 0.045, attack: 0.002, wet: 0.1 }, out);
  },

  /* ---------------------------- 通用/游戏 ---------------------------- */

  // 击拍/碰撞：低频 thump + 木质瞬态 + 短金属泛音；rate 变音高
  hit(t, r, out) {
    const s = 1 / r;
    thump(t, { f0: 200 * r, f1: 72 * r, dur: 0.16 * s, gain: 0.55, attack: 0.0015, drive: 2.0, wet: 0.06 }, out);
    pluck(t, { type: 'triangle', f: 560 * r, f1: 380 * r, dur: 0.06 * s, gain: 0.16, attack: 0.001, wet: 0.1 }, out);
    noiseHit(t, { dur: 0.045 * s, gain: 0.2, attack: 0.001, type: 'bandpass', f: 1900 * r, f1: 900 * r, q: 0.9, wet: 0.1 }, out);
    fmBell(t, { f: 1320 * r, ratio: 2.7, index: 0.8, dur: 0.09 * s, gain: 0.05, wet: 0.16 }, out);
  },

  // 撞墙/弹框：比 hit 更亮更脆的“叮”，带 940/1410Hz 两个泛音
  bounce(t, r, out) {
    const s = 1 / r;
    pluck(t, { type: 'sine', f: 940 * r, f1: 900 * r, dur: 0.11 * s, gain: 0.24, attack: 0.001, wet: 0.16 }, out);
    pluck(t, { type: 'sine', f: 1410 * r, dur: 0.08 * s, gain: 0.11, attack: 0.001, wet: 0.18 }, out);
    pluck(t, { type: 'triangle', f: 480 * r, dur: 0.05 * s, gain: 0.13, attack: 0.001, wet: 0.08 }, out);
    noiseHit(t, { dur: 0.02 * s, gain: 0.1, type: 'highpass', f: 2500, wet: 0.08 }, out);
  },

  // 进球：D 五声（D E A B，无三度）大 boom + 上行琶音 + 合成欢呼气浪 + 钟音
  goal(t, r, out) {
    const s = 1 / r;
    thump(t, { f0: 150 * r, f1: 38 * r, dur: 0.7 * s, gain: 0.6, attack: 0.002, drive: 2.2, wet: 0.12 }, out);
    noiseHit(t, { dur: 0.5 * s, gain: 0.32, attack: 0.004, type: 'lowpass', f: 1400, f1: 200, q: 0.9, wet: 0.25 }, out);
    noiseHit(t, { dur: 0.12 * s, gain: 0.16, attack: 0.001, type: 'highpass', f: 3000, wet: 0.2 }, out);
    noiseHit(t + 0.14 * s, { dur: 1.1 * s, gain: 0.12, attack: 0.28 * s, hold: 0.22 * s, release: 0.5 * s, type: 'bandpass', f: 1100, q: 0.7, pink: true, wet: 0.3 }, out);
    // 和弦铺底（D3 A3 D4 E4 A4），开放五声，明亮而不锁调
    [146.83, 220.0, 293.66, 329.63, 440.0].forEach((f) => {
      pluck(t + 0.04 * s, { type: 'sawtooth', f: f * r, gain: 0.09, attack: 0.012, hold: 0.24 * s, release: 0.55 * s, lowpass: 3200, q: 0.8, wet: 0.32 }, out);
    });
    // 上行琶音
    [440.0, 493.88, 587.33, 659.25, 880.0, 987.77, 1174.66].forEach((f, i) => {
      const tt = t + (0.12 + i * 0.065) * s;
      fmBell(tt, { f: f * r, ratio: 2, index: 1.1, dur: 0.34 * s, gain: 0.075, wet: 0.36 }, out);
      pluck(tt, { type: 'triangle', f: f * r, dur: 0.14 * s, gain: 0.05, wet: 0.22 }, out);
    });
    fmBell(t + 0.62 * s, { f: 1174.66 * r, ratio: 2, index: 1.0, dur: 0.9 * s, gain: 0.075, wet: 0.45, harm: 2, harmGain: 0.25 }, out);
    fmBell(t + 0.72 * s, { f: 1760 * r, ratio: 2, index: 0.8, dur: 0.7 * s, gain: 0.05, wet: 0.45 }, out);
  },

  // 道具升级：D 五声快速上行六连音 + 上扬气扫，短促“升级了！”
  powerup(t, r, out) {
    const s = 1 / r;
    const notes = [587.33, 659.25, 880.0, 987.77, 1174.66, 1318.51];
    notes.forEach((f, i) => {
      const tt = t + i * 0.052 * s;
      fmBell(tt, { f: f * r, ratio: 2, index: 1.0, dur: 0.26 * s, gain: 0.09, wet: 0.3 }, out);
      pluck(tt, { type: 'triangle', f: f * r, dur: 0.12 * s, gain: 0.055, wet: 0.2 }, out);
    });
    noiseHit(t, { dur: 0.42 * s, gain: 0.065, attack: 0.09 * s, type: 'bandpass', f: 500, f1: 3600, q: 1.3, wet: 0.28 }, out);
    fmBell(t + 0.34 * s, { f: 1760 * r, ratio: 2, index: 0.9, dur: 0.42 * s, gain: 0.07, wet: 0.4 }, out);
  },

  // 道具刷新：轻轻的玻璃质双音 + 上行微光，不抢戏
  spawn(t, r, out) {
    const s = 1 / r;
    fmBell(t, { f: 1174.66 * r, ratio: 3.01, index: 0.8, dur: 0.3 * s, gain: 0.08, wet: 0.35 }, out);
    fmBell(t + 0.07 * s, { f: 1760 * r, ratio: 2, index: 0.8, dur: 0.32 * s, gain: 0.05, wet: 0.4 }, out);
    noiseHit(t, { dur: 0.25 * s, gain: 0.045, attack: 0.05 * s, type: 'bandpass', f: 1200, f1: 5000, q: 1.4, wet: 0.3 }, out);
    pluck(t, { type: 'sine', f: 587.33 * r, f1: 880 * r, dur: 0.18 * s, gain: 0.06, attack: 0.01, wet: 0.25 }, out);
  },

  // 喷墨枪：短促下扫三角+噪声，中频为主，连发不刺耳
  shoot(t, r, out) {
    const s = 1 / r;
    pluck(t, { type: 'triangle', f: 680 * r, f1: 250 * r, dur: 0.085 * s, gain: 0.2, attack: 0.003, wet: 0.08 }, out);
    pluck(t, { type: 'sine', f: 340 * r, f1: 150 * r, dur: 0.07 * s, gain: 0.14, attack: 0.003 }, out);
    noiseHit(t, { dur: 0.07 * s, gain: 0.11, attack: 0.004, type: 'bandpass', f: 2200 * r, f1: 800 * r, q: 1.1, wet: 0.1 }, out);
    thump(t, { f0: 165 * r, f1: 90 * r, dur: 0.055 * s, gain: 0.08, attack: 0.002 }, out);
  },

  // 墨汁命中：湿漉漉的带通噪声 + 低频“噗” + 三颗小气泡
  splat(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.2 * s, gain: 0.26, attack: 0.004, type: 'bandpass', f: 1000 * r, f1: 360 * r, q: 1.3, wet: 0.18 }, out);
    noiseHit(t, { dur: 0.14 * s, gain: 0.16, attack: 0.004, type: 'lowpass', f: 620 * r, f1: 260 * r, q: 0.9, wet: 0.12 }, out);
    thump(t, { f0: 190 * r, f1: 70 * r, dur: 0.12 * s, gain: 0.2, drive: 1.2, wet: 0.04 }, out);
    const bubbles = [
      [0.025, 760, 0.07],
      [0.07, 620, 0.06],
      [0.115, 880, 0.045],
    ];
    bubbles.forEach(([dt, f, g]) => {
      pluck(t + dt * s, { type: 'sine', f: f * r, f1: f * 0.55 * r, dur: 0.05 * s, gain: g, attack: 0.003, wet: 0.15 }, out);
    });
  },

  // 冲刺：先上扬后回落的双段气流 + 低频推背
  dash(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.14 * s, gain: 0.2, attack: 0.05 * s, type: 'bandpass', f: 350, f1: 2400, q: 1.2, wet: 0.2 }, out);
    noiseHit(t + 0.09 * s, { dur: 0.2 * s, gain: 0.16, attack: 0.02 * s, type: 'bandpass', f: 2200, f1: 500, q: 1.1, wet: 0.2 }, out);
    thump(t + 0.02 * s, { f0: 130 * r, f1: 60 * r, dur: 0.18 * s, gain: 0.16, drive: 1.2, wet: 0.02 }, out);
    pluck(t + 0.02 * s, { type: 'triangle', f: 300 * r, f1: 620 * r, dur: 0.13 * s, gain: 0.05, wet: 0.15 }, out);
  },

  // 大爆炸：低频轰鸣 + 低通噪声爆 + 碎屑，尾巴由混响收掉
  explode(t, r, out) {
    const s = 1 / r;
    thump(t, { f0: 130 * r, f1: 32 * r, dur: 0.6 * s, gain: 0.6, attack: 0.002, drive: 2.8, wet: 0.1 }, out);
    noiseHit(t, { dur: 0.65 * s, gain: 0.38, attack: 0.003, type: 'lowpass', f: 2200, f1: 160, q: 0.9, drive: 1.6, wet: 0.28 }, out);
    noiseHit(t, { dur: 0.1 * s, gain: 0.22, attack: 0.001, type: 'highpass', f: 1600, wet: 0.2 }, out);
    noiseHit(t + 0.05 * s, { dur: 0.5 * s, gain: 0.14, attack: 0.02, type: 'bandpass', f: 600, f1: 180, q: 0.8, wet: 0.35 }, out);
    [0.18, 0.27, 0.4, 0.52].forEach((dt, i) => {
      noiseHit(t + dt * s, { dur: 0.04 * s, gain: 0.06 - i * 0.008, type: 'bandpass', f: 900 + i * 350, q: 2.2, wet: 0.25 }, out);
    });
  },

  // 通用气流：较柔和的 whoosh
  whoosh(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.32 * s, gain: 0.19, attack: 0.11 * s, type: 'bandpass', f: 420, f1: 2300, q: 1.3, wet: 0.28 }, out);
    noiseHit(t + 0.1 * s, { dur: 0.26 * s, gain: 0.13, attack: 0.05 * s, type: 'bandpass', f: 1800, f1: 500, q: 1.1, wet: 0.28 }, out);
  },

  // 连击：D6→A6 双钟上行 + 一点细碎高频，清亮有奖励感
  combo(t, r, out) {
    const s = 1 / r;
    fmBell(t, { f: 1174.66 * r, ratio: 2, index: 1.1, dur: 0.24 * s, gain: 0.13, wet: 0.32 }, out);
    fmBell(t + 0.055 * s, { f: 1760 * r, ratio: 2, index: 1.0, dur: 0.3 * s, gain: 0.11, wet: 0.34 }, out);
    pluck(t, { type: 'triangle', f: 587.33 * r, dur: 0.1 * s, gain: 0.09, wet: 0.2 }, out);
    noiseHit(t, { dur: 0.08 * s, gain: 0.04, attack: 0.01, type: 'highpass', f: 5200, wet: 0.25 }, out);
  },

  // 失败/失误（偏旋律）：低通锯齿下行 + 低音收尾，遗憾但不刺耳
  fail(t, r, out) {
    const s = 1 / r;
    pluck(t, { type: 'sawtooth', f: 392 * r, f1: 293.66 * r, dur: 0.36 * s, gain: 0.15, attack: 0.02, lowpass: 1000, q: 1.0, wet: 0.2 }, out);
    pluck(t + 0.14 * s, { type: 'triangle', f: 293.66 * r, f1: 220 * r, dur: 0.34 * s, gain: 0.14, attack: 0.02, lowpass: 800, wet: 0.22 }, out);
    thump(t + 0.26 * s, { f0: 120 * r, f1: 60 * r, dur: 0.25 * s, gain: 0.22, drive: 1.2, wet: 0.05 }, out);
    noiseHit(t, { dur: 0.35 * s, gain: 0.035, attack: 0.1, type: 'lowpass', f: 700, f1: 300, wet: 0.2 }, out);
  },

  // 倒计时 tick：比 ui-tick 更实、更清晰，带 1050/1575Hz 双音
  tick(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.015 * s, gain: 0.06, type: 'highpass', f: 3000 * r, wet: 0.03 }, out);
    pluck(t, { type: 'sine', f: 1050 * r, dur: 0.045 * s, gain: 0.16, attack: 0.0015, wet: 0.08 }, out);
    pluck(t, { type: 'sine', f: 1575 * r, dur: 0.03 * s, gain: 0.07, attack: 0.0015, wet: 0.1 }, out);
  },

  // 心跳：lub-dub 两下深低频（带 drive 谐波，手机也听得到）
  heartbeat(t, r, out) {
    const s = 1 / r;
    const beat = (tt, g) => {
      thump(tt, { f0: 74 * r, f1: 40 * r, dur: 0.22 * s, gain: g, attack: 0.012 * s, drive: 1.8, wet: 0.08 }, out);
      noiseHit(tt + 0.01 * s, { dur: 0.1 * s, gain: g * 0.22, attack: 0.01, type: 'lowpass', f: 160, q: 0.8, wet: 0.1 }, out);
      pluck(tt, { type: 'sine', f: 150 * r, f1: 84 * r, dur: 0.15 * s, gain: g * 0.35, attack: 0.01, wet: 0.06 }, out);
    };
    beat(t, 0.58);
    beat(t + 0.19 * s, 0.42);
  },

  // 警报：两下上扬的“呜——呜——”（类似 klaxon），紧迫但不尖锐
  alarm(t, r, out) {
    const s = 1 / r;
    for (let i = 0; i < 2; i++) {
      const tt = t + i * 0.34 * s;
      pluck(tt, { type: 'sawtooth', f: 620 * r, f1: 880 * r, gain: 0.15, attack: 0.02, hold: 0.14 * s, release: 0.1 * s, lowpass: 1900, q: 1.4, wet: 0.16 }, out);
      pluck(tt, { type: 'triangle', f: 310 * r, f1: 440 * r, gain: 0.12, attack: 0.02, hold: 0.14 * s, release: 0.1 * s, lowpass: 900, wet: 0.08 }, out);
      noiseHit(tt, { dur: 0.2 * s, gain: 0.035, attack: 0.03, type: 'bandpass', f: 1600, q: 1.5, wet: 0.2 }, out);
    }
  },

  // PERFECT：D6-A6-D7 三连晶钟 + 6.5k 以上细闪；最高判定最亮
  perfect(t, r, out) {
    const s = 1 / r;
    [1174.66, 1760, 2349.32].forEach((f, i) => {
      fmBell(t + i * 0.028 * s, { f: f * r, ratio: 2, index: 1.2, dur: (0.42 - i * 0.05) * s, gain: 0.095 - i * 0.012, wet: 0.42 }, out);
    });
    pluck(t, { type: 'triangle', f: 587.33 * r, dur: 0.18 * s, gain: 0.1, attack: 0.003, wet: 0.25 }, out);
    noiseHit(t, { dur: 0.2 * s, gain: 0.055, attack: 0.012, type: 'highpass', f: 6500, wet: 0.4 }, out);
    fmBell(t + 0.1 * s, { f: 3520 * r, ratio: 2, index: 0.5, dur: 0.3 * s, gain: 0.035, wet: 0.45 }, out);
  },

  // GREAT：A5-D6 双钟，亮但比 PERFECT 低一层、短一截
  great(t, r, out) {
    const s = 1 / r;
    fmBell(t, { f: 880 * r, ratio: 2, index: 1.1, dur: 0.32 * s, gain: 0.095, wet: 0.36 }, out);
    fmBell(t + 0.038 * s, { f: 1174.66 * r, ratio: 2, index: 1.0, dur: 0.36 * s, gain: 0.085, wet: 0.38 }, out);
    pluck(t, { type: 'triangle', f: 440 * r, dur: 0.15 * s, gain: 0.085, attack: 0.003, wet: 0.22 }, out);
    noiseHit(t, { dur: 0.12 * s, gain: 0.035, attack: 0.012, type: 'highpass', f: 6000, wet: 0.32 }, out);
  },

  // GOOD：D5 单钟 + 柔和三角拨弦，最轻
  good(t, r, out) {
    const s = 1 / r;
    fmBell(t, { f: 587.33 * r, ratio: 2, index: 0.9, dur: 0.26 * s, gain: 0.085, wet: 0.3 }, out);
    pluck(t, { type: 'triangle', f: 293.66 * r, dur: 0.14 * s, gain: 0.09, attack: 0.004, wet: 0.2 }, out);
    noiseHit(t, { dur: 0.06 * s, gain: 0.025, type: 'highpass', f: 5000, wet: 0.2 }, out);
  },

  // MISS：低闷的 “duh” 短音，不羞辱玩家也不刺耳
  miss(t, r, out) {
    const s = 1 / r;
    pluck(t, { type: 'triangle', f: 196 * r, f1: 140 * r, dur: 0.2 * s, gain: 0.16, attack: 0.006, lowpass: 600, wet: 0.12 }, out);
    noiseHit(t, { dur: 0.12 * s, gain: 0.07, attack: 0.004, type: 'lowpass', f: 420, f1: 180, q: 0.9, wet: 0.12 }, out);
    pluck(t, { type: 'sine', f: 98 * r, f1: 80 * r, dur: 0.18 * s, gain: 0.14, attack: 0.006, wet: 0.05 }, out);
  },

  // 枪声：高频裂点 + 饱和噪声枪体 + 低频冲击 + 峡谷回声；西部味但不拖泥带水
  gunshot(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.045 * s, gain: 0.58, attack: 0.0008, type: 'highpass', f: 1700, drive: 1.4, wet: 0.18 }, out);
    noiseHit(t, { dur: 0.03 * s, gain: 0.3, attack: 0.0008, type: 'bandpass', f: 3800, q: 1.1, wet: 0.12 }, out);
    noiseHit(t, { dur: 0.34 * s, gain: 0.46, attack: 0.0015, type: 'lowpass', f: 2600, f1: 240, q: 0.9, drive: 1.8, wet: 0.32 }, out);
    thump(t, { f0: 150 * r, f1: 36 * r, dur: 0.38 * s, gain: 0.72, attack: 0.0015, drive: 3.0, wet: 0.16 }, out);
    pluck(t, { type: 'triangle', f: 320 * r, f1: 80 * r, dur: 0.12 * s, gain: 0.26, attack: 0.001, wet: 0.1 }, out);
    // 远处回声（峡谷拍击）
    noiseHit(t + 0.13 * s, { dur: 0.35 * s, gain: 0.13, attack: 0.02 * s, type: 'lowpass', f: 1200, f1: 380, q: 0.8, wet: 0.4 }, out);
    pluck(t + 0.13 * s, { type: 'sine', f: 110 * r, f1: 60 * r, dur: 0.25 * s, gain: 0.1, attack: 0.01, wet: 0.2 }, out);
  },

  // 跳弹：两段快速下滑的金属哨音 + 带通噪声“嗖”，带一点失稳感
  ricochet(t, r, out) {
    const s = 1 / r;
    pluck(t, { type: 'triangle', f: 2500 * r, f1: 850 * r, dur: 0.22 * s, gain: 0.15, attack: 0.004, wet: 0.3 }, out);
    pluck(t, { type: 'sine', f: 2650 * r, f1: 920 * r, dur: 0.2 * s, gain: 0.09, attack: 0.004, wet: 0.3 }, out);
    noiseHit(t, { dur: 0.16 * s, gain: 0.1, attack: 0.01, type: 'bandpass', f: 3400, f1: 1200, q: 2.2, wet: 0.28 }, out);
    pluck(t + 0.16 * s, { type: 'triangle', f: 1900 * r, f1: 680 * r, dur: 0.24 * s, gain: 0.11, attack: 0.004, wet: 0.34 }, out);
    pluck(t + 0.16 * s, { type: 'sine', f: 2050 * r, f1: 740 * r, dur: 0.2 * s, gain: 0.07, attack: 0.004, wet: 0.34 }, out);
    noiseHit(t + 0.16 * s, { dur: 0.18 * s, gain: 0.07, attack: 0.012, type: 'bandpass', f: 2800, f1: 900, q: 2.2, wet: 0.3 }, out);
  },

  // 假动作：木鱼般的“嗒-嗒”+ 一点下滑“逗你玩”；没有低频轰鸣，绝不会被误认成枪声
  feint(t, r, out) {
    const s = 1 / r;
    pluck(t, { type: 'triangle', f: 560 * r, f1: 470 * r, dur: 0.07 * s, gain: 0.17, attack: 0.002, lowpass: 1800, wet: 0.18 }, out);
    noiseHit(t, { dur: 0.025 * s, gain: 0.07, type: 'bandpass', f: 1500, q: 2.2, wet: 0.15 }, out);
    pluck(t + 0.085 * s, { type: 'triangle', f: 680 * r, f1: 560 * r, dur: 0.075 * s, gain: 0.15, attack: 0.002, lowpass: 2000, wet: 0.18 }, out);
    noiseHit(t + 0.085 * s, { dur: 0.025 * s, gain: 0.06, type: 'bandpass', f: 1800, q: 2.2, wet: 0.15 }, out);
    pluck(t + 0.18 * s, { type: 'sine', f: 700 * r, f1: 520 * r, dur: 0.12 * s, gain: 0.05, attack: 0.01, wet: 0.22 }, out);
  },

  /* ------------------------- Season 2 新预设 ------------------------- */

  // 切配：三下“嚓-嚓-嚓”——刀锋带通噪声 + 砧板木质体 + 轻微金属/刀身余音
  chop(t, r, out) {
    const s = 1 / r;
    const cuts = [
      [0.0, 0.95, 1.0],
      [0.065, 0.78, 0.9],
      [0.135, 1.0, 1.08],
    ];
    cuts.forEach(([dt, vel, p]) => {
      const tt = t + dt * s;
      noiseHit(tt, { dur: 0.045 * s, gain: 0.2 * vel, attack: 0.001, type: 'bandpass', f: 3400 * r * p, f1: 1400 * r * p, q: 1.1, wet: 0.1 }, out);
      noiseHit(tt, { dur: 0.022 * s, gain: 0.12 * vel, attack: 0.0008, type: 'highpass', f: 5200 * r, wet: 0.08 }, out);
      thump(tt, { f0: 250 * r * p, f1: 120 * r * p, dur: 0.075 * s, gain: 0.32 * vel, attack: 0.0015, drive: 1.1, wet: 0.04 }, out);
      pluck(tt, { type: 'triangle', f: 420 * r * p, f1: 290 * r * p, dur: 0.05 * s, gain: 0.13 * vel, attack: 0.002, lowpass: 1400, wet: 0.06 }, out);
    });
    // 刀身轻颤的金属泛音（很轻，避免像电子铃）
    fmBell(t + 0.006 * s, { f: 2350 * r, ratio: 2.7, index: 0.4, dur: 0.1 * s, gain: 0.022, wet: 0.22 }, out);
  },

  // 下锅：低频“噗”+ 两条宽频带通噪声“ssss”+ 几粒油爆 + 轻蒸汽；中高频为主、不刺耳
  sizzle(t, r, out) {
    const s = 1 / r;
    thump(t, { f0: 160 * r, f1: 80 * r, dur: 0.12 * s, gain: 0.22, attack: 0.003, drive: 1.1, wet: 0.05 }, out);
    noiseHit(t, { dur: 0.7 * s, gain: 0.12, attack: 0.035 * s, type: 'bandpass', f: 4600 * r, f1: 3800 * r, q: 0.8, pink: true, wet: 0.16 }, out);
    noiseHit(t, { dur: 0.5 * s, gain: 0.055, attack: 0.02 * s, type: 'highpass', f: 6200 * r, wet: 0.12 }, out);
    noiseHit(t, { dur: 0.25 * s, gain: 0.05, attack: 0.008, type: 'bandpass', f: 1800 * r, f1: 900 * r, q: 1.0, wet: 0.1 }, out);
    [
      [0.05, 0.05, 1.0],
      [0.12, 0.035, 1.2],
      [0.21, 0.04, 0.85],
      [0.34, 0.03, 1.1],
      [0.46, 0.025, 0.95],
    ].forEach(([dt, g, p]) => {
      noiseHit(t + dt * s, { dur: 0.022 * s, gain: g, attack: 0.0008, type: 'bandpass', f: 5200 * r * p, q: 2.6, wet: 0.12 }, out);
    });
  },

  // 上菜/出餐：暖三角托底 + D6→A6 双钟 + 叠八度钟 + 盘子轻“叮”+ 一点蒸汽
  serve(t, r, out) {
    const s = 1 / r;
    pluck(t, { type: 'triangle', f: 587.33 * r, dur: 0.18 * s, gain: 0.12, attack: 0.004, wet: 0.2 }, out);
    fmBell(t, { f: 1174.66 * r, ratio: 2, index: 1.1, dur: 0.34 * s, gain: 0.13, wet: 0.34, harm: 2, harmGain: 0.25 }, out);
    fmBell(t + 0.085 * s, { f: 1760 * r, ratio: 2, index: 1.0, dur: 0.42 * s, gain: 0.125, wet: 0.38 }, out);
    pluck(t + 0.085 * s, { type: 'triangle', f: 880 * r, dur: 0.2 * s, gain: 0.065, wet: 0.24 }, out);
    noiseHit(t, { dur: 0.22 * s, gain: 0.045, attack: 0.03, type: 'bandpass', f: 2800 * r, f1: 5200 * r, q: 1.2, wet: 0.25 }, out);
    fmBell(t + 0.185 * s, { f: 2637 * r, ratio: 2, index: 0.7, dur: 0.3 * s, gain: 0.04, wet: 0.42 }, out);
    pluck(t + 0.01 * s, { type: 'sine', f: 2960 * r, dur: 0.09 * s, gain: 0.032, attack: 0.002, wet: 0.3 }, out);
  },

  // 金币/小费：D6→A6 上行双音（短促明亮）+ 三角托底 + 2.96k 小闪光
  coin(t, r, out) {
    const s = 1 / r;
    pluck(t, { type: 'triangle', f: 1174.66 * r, dur: 0.1 * s, gain: 0.2, attack: 0.0015, wet: 0.14 }, out);
    fmBell(t, { f: 1174.66 * r, ratio: 2, index: 1.0, dur: 0.16 * s, gain: 0.07, wet: 0.26 }, out);
    fmBell(t + 0.055 * s, { f: 1760 * r, ratio: 2, index: 1.1, dur: 0.3 * s, gain: 0.14, wet: 0.32 }, out);
    pluck(t + 0.055 * s, { type: 'triangle', f: 1760 * r, dur: 0.14 * s, gain: 0.18, attack: 0.002, wet: 0.18 }, out);
    pluck(t + 0.055 * s, { type: 'sine', f: 880 * r, dur: 0.12 * s, gain: 0.08, attack: 0.002, wet: 0.1 }, out);
    noiseHit(t, { dur: 0.06 * s, gain: 0.04, attack: 0.003, type: 'highpass', f: 6800 * r, wet: 0.2 }, out);
  },

  // 建造：机械落位“咚/咔”+ D4→A4 两声上行确认 + 细碎卡扣
  build(t, r, out) {
    const s = 1 / r;
    thump(t, { f0: 180 * r, f1: 72 * r, dur: 0.16 * s, gain: 0.42, attack: 0.002, drive: 1.7, wet: 0.06 }, out);
    noiseHit(t, { dur: 0.035 * s, gain: 0.16, attack: 0.0008, type: 'bandpass', f: 2200 * r, f1: 900 * r, q: 1.0, wet: 0.1 }, out);
    pluck(t, { type: 'triangle', f: 244 * r, f1: 150 * r, dur: 0.09 * s, gain: 0.16, attack: 0.002, lowpass: 900, wet: 0.06 }, out);
    pluck(t + 0.075 * s, { type: 'square', f: 293.66 * r, dur: 0.075 * s, gain: 0.09, attack: 0.004, lowpass: 1700, wet: 0.16 }, out);
    pluck(t + 0.145 * s, { type: 'square', f: 440 * r, dur: 0.11 * s, gain: 0.085, attack: 0.004, lowpass: 1900, wet: 0.2 }, out);
    fmBell(t + 0.145 * s, { f: 880 * r, ratio: 2, index: 0.7, dur: 0.18 * s, gain: 0.04, wet: 0.24 }, out);
    noiseHit(t + 0.075 * s, { dur: 0.018 * s, gain: 0.05, type: 'highpass', f: 4200, wet: 0.1 }, out);
    noiseHit(t + 0.145 * s, { dur: 0.02 * s, gain: 0.05, type: 'highpass', f: 4600, wet: 0.1 }, out);
  },

  // 升级：两下机械卡扣 + D 五声上行四连音（D5-A5-D6-A6）+ 升调气扫 + 高光钟
  upgrade(t, r, out) {
    const s = 1 / r;
    thump(t, { f0: 190 * r, f1: 80 * r, dur: 0.14 * s, gain: 0.3, attack: 0.002, drive: 1.6, wet: 0.06 }, out);
    noiseHit(t, { dur: 0.03 * s, gain: 0.12, attack: 0.0008, type: 'bandpass', f: 2400 * r, q: 1.2, wet: 0.12 }, out);
    noiseHit(t + 0.07 * s, { dur: 0.03 * s, gain: 0.1, attack: 0.0008, type: 'bandpass', f: 3000 * r, q: 1.2, wet: 0.12 }, out);
    thump(t + 0.07 * s, { f0: 220 * r, f1: 100 * r, dur: 0.12 * s, gain: 0.22, attack: 0.002, drive: 1.4, wet: 0.05 }, out);
    [587.33, 880.0, 1174.66, 1760.0].forEach((f, i) => {
      const tt = t + (0.1 + i * 0.055) * s;
      fmBell(tt, { f: f * r, ratio: 2, index: 1.05, dur: 0.34 * s, gain: 0.09, wet: 0.34 }, out);
      pluck(tt, { type: 'triangle', f: f * r, dur: 0.14 * s, gain: 0.065, attack: 0.002, wet: 0.22 }, out);
    });
    noiseHit(t + 0.06 * s, { dur: 0.42 * s, gain: 0.06, attack: 0.12 * s, type: 'bandpass', f: 700 * r, f1: 4200 * r, q: 1.3, wet: 0.26 }, out);
    fmBell(t + 0.34 * s, { f: 2349.32 * r, ratio: 2, index: 0.8, dur: 0.36 * s, gain: 0.045, wet: 0.42 }, out);
  },

  // 传送/生成：上行气扫 + 293→1174Hz 上滑（带 440→1760 泛音层）+ 2 枚晶钟 + 轻低频托
  portal(t, r, out) {
    const s = 1 / r;
    noiseHit(t, { dur: 0.34 * s, gain: 0.16, attack: 0.13 * s, type: 'bandpass', f: 450 * r, f1: 4200 * r, q: 1.6, wet: 0.3 }, out);
    noiseHit(t + 0.1 * s, { dur: 0.26 * s, gain: 0.09, attack: 0.06 * s, type: 'highpass', f: 3200 * r, wet: 0.3 }, out);
    pluck(t + 0.04 * s, { type: 'sine', f: 293.66 * r, f1: 1174.66 * r, dur: 0.3 * s, gain: 0.16, attack: 0.04 * s, wet: 0.28 }, out);
    pluck(t + 0.04 * s, { type: 'triangle', f: 440 * r, f1: 1760 * r, dur: 0.28 * s, gain: 0.07, attack: 0.05 * s, wet: 0.32 }, out);
    fmBell(t + 0.26 * s, { f: 1760 * r, ratio: 2, index: 1.2, dur: 0.32 * s, gain: 0.09, wet: 0.42 }, out);
    fmBell(t + 0.33 * s, { f: 2349.32 * r, ratio: 2, index: 0.9, dur: 0.34 * s, gain: 0.06, wet: 0.42 }, out);
    thump(t + 0.24 * s, { f0: 130 * r, f1: 60 * r, dur: 0.2 * s, gain: 0.16, attack: 0.01, drive: 1.2, wet: 0.1 }, out);
  },
};

/* ----------------------------------------------------------------------------
 * Web Audio 图
 * -------------------------------------------------------------------------- */

function makeNoiseBuffer(context, seconds, pink) {
  const sr = context.sampleRate;
  const len = Math.max(1, Math.floor(sr * seconds));
  const buf = context.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  if (!pink) {
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  } else {
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.22;
    }
  }
  return buf;
}

function makeHallIR(context, seconds, decay) {
  const sr = context.sampleRate;
  const len = Math.max(1, Math.floor(sr * seconds));
  const buf = context.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const x = i / len;
      const env = Math.pow(1 - x, decay) * (1 - Math.exp(-i / (sr * 0.004)));
      lp += (0.5 - 0.32 * x) * (Math.random() * 2 - 1 - lp);
      d[i] = lp * env;
    }
  }
  return buf;
}

function createGraph(context, opts) {
  const audible = opts && opts.audible != null ? !!opts.audible : !muted;

  const masterIn = context.createGain();
  masterIn.gain.value = 1;

  const master = context.createGain();
  master.gain.value = audible ? MASTER_LEVEL : 0;

  const comp = context.createDynamicsCompressor();
  comp.threshold.value = -7;
  comp.knee.value = 10;
  comp.ratio.value = 3.5;
  comp.attack.value = 0.004;
  comp.release.value = 0.18;

  const soft = context.createWaveShaper();
  soft.curve = getSoftClipCurve().slice();
  // 观察：oversample='2x' 在深度驱动时会产生 ~4% 的过冲（1.016 > 1）。
  // 这里用 'none'，使输出严格封顶在软限幅曲线末端（约 0.93），任何增益下都不会硬削波；
  // 曲线在 ±0.72 以内完全线性，正常电平不受影响。
  soft.oversample = 'none';

  masterIn.connect(master);
  {
    // QA 可绕过压缩/软限幅以定位问题；正常路径恒为 master → comp → soft → destination
    const chain = [master];
    if (!(opts && opts.noComp)) chain.push(comp);
    if (!(opts && opts.noSoft)) chain.push(soft);
    for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
    chain[chain.length - 1].connect(context.destination);
  }

  const musicBus = context.createGain();
  musicBus.gain.value = MUSIC_BUS_LEVEL;
  musicBus.connect(masterIn);

  const sfxBus = context.createGain();
  sfxBus.gain.value = SFX_BUS_LEVEL;
  sfxBus.connect(masterIn);

  const convolver = context.createConvolver();
  convolver.normalize = true;
  const reverbIn = context.createGain();
  reverbIn.gain.value = 0.9;
  const reverbWet = context.createGain();
  reverbWet.gain.value = 0.5;
  if (!(opts && opts.noConvolver)) {
    convolver.buffer = makeHallIR(context, 1.5, 2.8);
    reverbIn.connect(convolver);
    convolver.connect(reverbWet);
    if (!(opts && opts.noReverb)) reverbWet.connect(masterIn);
  }

  const whiteNoise = makeNoiseBuffer(context, 2.2, false);
  const pinkNoise = makeNoiseBuffer(context, 2.2, true);

  return {
    masterIn,
    master,
    comp,
    soft,
    musicBus,
    sfxBus,
    reverbIn,
    reverbWet,
    convolver,
    whiteNoise,
    pinkNoise,
  };
}

function ensureContext() {
  if (ctx) return ctx;
  if (typeof window === 'undefined') return null;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try {
    ctx = new AC({ latencyHint: 'interactive' });
    graph = createGraph(ctx, { audible: !muted });
    attachCtxEvents(ctx);
    return ctx;
  } catch (err) {
    ctx = null;
    graph = null;
    warnOnce('ctx', '[audio] AudioContext 创建失败：', err && err.message ? err.message : err);
    return null;
  }
}

function attachCtxEvents(c) {
  try {
    c.addEventListener('statechange', onCtxState);
  } catch (_) {
    /* ignore */
  }
}

function onCtxState() {
  if (!ctx) return;
  if (ctx.state === 'running') {
    unlocked = true;
    disarmGesture();
    if (!muted) resumeWanted();
    schedulePreload();
  } else {
    unlocked = false;
    armGesture();
  }
}

function armGesture() {
  if (!HAS_DOM || gestureArmed) return;
  gestureArmed = true;
  for (const ev of ['pointerdown', 'touchstart', 'keydown', 'click']) {
    try {
      window.addEventListener(ev, handleGesture, { capture: true, passive: true });
    } catch (_) {
      try {
        window.addEventListener(ev, handleGesture, true);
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
      window.removeEventListener(ev, handleGesture, { capture: true, passive: true });
    } catch (_) {
      try {
        window.removeEventListener(ev, handleGesture, true);
      } catch (__) {
        /* ignore */
      }
    }
  }
}

function handleGesture() {
  unlock().catch(() => {});
}

/**
 * 解锁音频。幂等；在用户手势内调用时同步 resume（iOS/Chrome 自动播放策略要求）。
 * @returns {Promise<AudioContext|null>}
 */
function unlock() {
  const c = ensureContext();
  if (!c) return Promise.resolve(null);
  if (c.state === 'running') {
    unlocked = true;
    disarmGesture();
    if (!muted) resumeWanted();
    schedulePreload();
    return Promise.resolve(c);
  }
  if (unlockInFlight) return unlockInFlight;
  let p;
  try {
    p = Promise.resolve(c.resume()).then(
      () => {
        unlockInFlight = null;
        if (c.state === 'running') {
          unlocked = true;
          disarmGesture();
          if (!muted) resumeWanted();
          schedulePreload();
        } else {
          armGesture();
        }
        return c;
      },
      (err) => {
        unlockInFlight = null;
        armGesture();
        warnOnce('resume', '[audio] AudioContext.resume 被拒绝（等待下一次用户手势）：', err && err.message ? err.message : err);
        return c;
      }
    );
  } catch (err) {
    unlockInFlight = null;
    armGesture();
    return Promise.resolve(c);
  }
  unlockInFlight = p;
  return p;
}

/* ----------------------------------------------------------------------------
 * SFX 调度
 * -------------------------------------------------------------------------- */

/**
 * 把一层预设排进当前 ctx/graph。
 * @param {string} name
 * @param {number} t0 绝对时间
 * @param {number} rate 音高倍率
 * @param {number} pan -1..1
 * @param {number} gain 线性增益
 */
function schedulePreset(name, t0, rate, pan, gain) {
  const preset = SFX_PRESETS[name];
  if (typeof preset !== 'function') return false;
  const level = SFX_LEVEL[name] == null ? 1 : SFX_LEVEL[name];
  const totalGain = gain * level;
  const bus = ctx.createGain();
  bus.gain.value = totalGain;
  let tail = bus;
  let panner = null;
  if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
    try {
      panner = ctx.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      tail.connect(panner);
      tail = panner;
    } catch (_) {
      panner = null;
    }
  }
  tail.connect(graph.sfxBus);

  const out = (node, wet) => {
    node.connect(bus);
    if (wet > 0 && graph.reverbIn) {
      const w = ctx.createGain();
      w.gain.value = Math.min(2.2, wet * totalGain);
      node.connect(w);
      w.connect(graph.reverbIn);
    }
  };
  try {
    preset(t0, rate, out);
    return true;
  } catch (err) {
    warnOnce('preset:' + name, `[audio] SFX "${name}" 合成失败：`, err && err.message ? err.message : err);
    return false;
  }
}

function playSfx(name, opts) {
  if (muted) return false;
  if (!ctx || !graph) return false;
  if (isHidden()) return false;
  const preset = SFX_PRESETS[name];
  if (typeof preset !== 'function') return false;
  if (ctx.state === 'suspended' && !unlockInFlight) {
    // 解锁瞬间（resume Promise 尚在途中）也允许排程，避免第一次点击丢音
    try {
      const p = ctx.resume();
      if (p && typeof p.then === 'function') p.then(() => onCtxState(), () => {});
    } catch (_) {
      /* ignore */
    }
  }
  const o = opts || {};
  const gain = clamp(numOr(o.gain, 1), 0, 4);
  if (gain <= 0) return false;
  const rateBase = clamp(numOr(o.rate, 1), 0.5, 2);
  const rate = rateBase * (1 + (Math.random() - 0.5) * 0.024); // ±1.2% 微抖动，避免机械重复
  const pan = clamp(numOr(o.pan, 0), -1, 1);
  const delay = clamp(numOr(o.delay, 0), 0, 10);
  // 20ms 调度提前量：给主线程建图与音频线程留足时间，避免节点“落在过去”而在渲染量子中间
  // 仓促启动（Chromium 在 48k 下可能产生单采样尖峰，见 quantumTime 注释）。听感延迟 ~20ms。
  const t0 = quantumTime(ctx.currentTime + 0.02 + delay);
  return schedulePreset(name, t0, rate, pan, gain);
}

/* ----------------------------------------------------------------------------
 * 背景音乐引擎（无缝循环 WAV）
 * -------------------------------------------------------------------------- */

function decodeBuffer(context, arrayBuffer) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ok = (b) => {
      if (settled) return;
      settled = true;
      resolve(b);
    };
    const bad = (e) => {
      if (settled) return;
      settled = true;
      reject(e);
    };
    try {
      const ret = context.decodeAudioData(arrayBuffer, ok, bad);
      if (ret && typeof ret.then === 'function') ret.then(ok, bad);
    } catch (err) {
      bad(err);
    }
  });
}

function loadTrackBuffer(track) {
  if (bufferCache.has(track)) return Promise.resolve(bufferCache.get(track));
  const existing = bufferPromises.get(track);
  if (existing) return existing;
  const def = MUSIC_TRACKS[track];
  if (!def || !ctx || typeof fetch !== 'function') return Promise.resolve(null);
  const url = AUDIO_BASE + def.file;
  const p = fetch(url, { cache: 'force-cache' })
    .then((res) => {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.arrayBuffer();
    })
    .then((ab) => decodeBuffer(ctx, ab))
    .then((buf) => {
      bufferCache.set(track, buf);
      bufferPromises.delete(track);
      return buf;
    })
    .catch((err) => {
      bufferPromises.delete(track);
      warnOnce('load:' + track, `[audio] 音乐加载失败 ${url}：`, err && err.message ? err.message : err);
      return null;
    });
  bufferPromises.set(track, p);
  return p;
}

function schedulePreload() {
  if (preloadStarted || !ctx) return;
  preloadStarted = true;
  const tracks = Object.keys(MUSIC_TRACKS);
  let i = 0;
  const next = () => {
    if (!ctx || muted || isHidden()) return;
    if (i >= tracks.length) return;
    const track = tracks[i++];
    loadTrackBuffer(track).finally(() => {
      if (i < tracks.length) setTimeout(next, 320);
    });
  };
  setTimeout(next, 500);
}

function safeStop(source, when) {
  try {
    source.stop(when);
  } catch (_) {
    /* ignore */
  }
}

function killChannel(ch) {
  if (!ch || ch.dead) return;
  ch.dead = true;
  if (ch.cleanupTimer) {
    clearTimeout(ch.cleanupTimer);
    ch.cleanupTimer = null;
  }
  channels.delete(ch);
  if (current === ch) current = null;
  try {
    ch.source.onended = null;
    ch.source.disconnect();
  } catch (_) {
    /* ignore */
  }
  try {
    ch.gain.disconnect();
  } catch (_) {
    /* ignore */
  }
}

function fadeOutChannel(ch, fadeMs) {
  if (!ch || ch.dead || ch.stopping) return;
  ch.stopping = true;
  const now = ctx.currentTime;
  const fade = Math.max(0, fadeMs) / 1000;
  const g = ch.gain.gain;
  try {
    if (typeof g.cancelAndHoldAtTime === 'function') {
      g.cancelAndHoldAtTime(now);
    } else {
      const cur = Math.max(EPS, g.value);
      g.cancelScheduledValues(now);
      g.setValueAtTime(cur, now);
    }
  } catch (_) {
    /* ignore */
  }
  try {
    if (fade <= 0.015) {
      g.linearRampToValueAtTime(0, now + 0.012);
    } else {
      // 先线性到 0（从当前值），避免从 0 指数渐近的拖尾
      g.linearRampToValueAtTime(0, now + fade);
    }
  } catch (_) {
    /* ignore */
  }
  safeStop(ch.source, now + Math.max(0.02, fade) + 0.04);
  ch.cleanupTimer = setTimeout(() => killChannel(ch), Math.max(60, fade * 1000) + 300);
}

function makeChannel(track, buffer, fadeMs, gainLevel) {
  const def = MUSIC_TRACKS[track];
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.loopStart = 0;
  source.loopEnd = buffer.duration;
  const g = ctx.createGain();
  const now = quantumTime(ctx.currentTime + 0.02);
  const level = Math.max(0.001, gainLevel * (def ? def.trim : 1));
  g.gain.setValueAtTime(EPS, now);
  const fade = Math.max(0, fadeMs);
  if (fade > 20) g.gain.exponentialRampToValueAtTime(level, now + fade / 1000);
  else g.gain.setValueAtTime(level, now);
  source.connect(g);
  g.connect(graph.musicBus);

  const ch = {
    track,
    source,
    gain: g,
    level,
    starting: now,
    stopping: false,
    dead: false,
    cleanupTimer: null,
  };
  source.onended = () => killChannel(ch);
  try {
    source.start(now);
  } catch (err) {
    killChannel(ch);
    return null;
  }
  channels.add(ch);
  return ch;
}

function crossfadeTo(track, buffer, fadeMs, gainLevel) {
  if (!ctx || !graph) return null;
  // 旧 channel 全部淡出（含上一轮还没淡完的）
  for (const ch of Array.from(channels)) {
    if (!ch.stopping) fadeOutChannel(ch, Math.max(40, fadeMs));
  }
  const ch = makeChannel(track, buffer, fadeMs, gainLevel);
  current = ch;
  return ch;
}

function resumeWanted() {
  if (!wantedTrack || muted || !ctx || !graph) return;
  if (!MUSIC_TRACKS[wantedTrack]) return;
  if (isHidden()) return;
  if (current && current.track === wantedTrack && !current.stopping) return;
  const track = wantedTrack;
  const seq = ++musicLoadSeq;
  const fadeMs = wantedFade;
  const gainLevel = wantedGain;
  if (ctx.state === 'suspended' && !unlockInFlight) {
    try {
      const p = ctx.resume();
      if (p && typeof p.then === 'function') p.then(() => onCtxState(), () => {});
    } catch (_) {
      /* ignore */
    }
  }
  loadTrackBuffer(track).then((buf) => {
    if (!buf || !ctx || !graph) return;
    if (seq !== musicLoadSeq || wantedTrack !== track) return;
    if (muted || isHidden()) return;
    if (current && current.track === track && !current.stopping) return;
    crossfadeTo(track, buf, Math.max(fadeMs, (MUSIC_TRACKS[track] && MUSIC_TRACKS[track].fadeIn) || 0), gainLevel);
  });
}

/** 淡出全部 BGM，但保留 wantedTrack（静音/切后台用）。 */
function silenceMusic(fadeMs) {
  for (const ch of Array.from(channels)) {
    if (!ch.stopping) fadeOutChannel(ch, fadeMs);
  }
  current = null;
}

function startMusic(track, opts) {
  if (typeof track !== 'string' || !MUSIC_TRACKS[track]) return;
  const o = opts || {};
  wantedTrack = track;
  wantedFade = clamp(numOr(o.fadeMs != null ? o.fadeMs : o.fade, 650), 0, 5000);
  wantedGain = clamp(numOr(o.gain, 1), 0, 2);
  if (muted || !ctx) return; // 解锁/解除静音后自动接上
  // 同曲正在播放时：不重启，但若显式传了 gain，可平滑调整音量（游戏可用来压低/恢复 BGM）
  if (o.gain != null && current && current.track === track && !current.stopping && graph) {
    const def = MUSIC_TRACKS[track];
    const lvl = Math.max(0.001, wantedGain * (def ? def.trim : 1));
    const now = ctx.currentTime;
    try {
      const g = current.gain.gain;
      if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(now);
      else {
        g.cancelScheduledValues(now);
        g.setValueAtTime(Math.max(EPS, g.value), now);
      }
      g.linearRampToValueAtTime(lvl, now + 0.25);
      current.level = lvl;
    } catch (_) {
      /* ignore */
    }
  }
  resumeWanted();
}

function stopMusic(opts) {
  const o = opts || {};
  const fadeMs = clamp(numOr(o.fadeMs != null ? o.fadeMs : o.fade, 400), 0, 5000);
  wantedTrack = null;
  musicLoadSeq++;
  if (!ctx) return;
  for (const ch of Array.from(channels)) {
    if (!ch.stopping) fadeOutChannel(ch, fadeMs);
  }
  current = null;
}

function onVisibility() {
  if (!ctx) return;
  if (isHidden()) {
    // 后台：暂停 BGM（不留定时器、不累积节点）；保留 wantedTrack，回来时淡入恢复
    silenceMusic(180);
  } else {
    if (ctx.state === 'suspended') {
      try {
        const p = ctx.resume();
        if (p && typeof p.then === 'function') p.then(() => onCtxState(), () => {});
      } catch (_) {
        /* ignore */
      }
    }
    if (wantedTrack && !muted) resumeWanted();
  }
}

/* ----------------------------------------------------------------------------
 * 语音彩蛋（可选；public/audio/voices/{name}.mp3）
 * -------------------------------------------------------------------------- */

function loadVoice(name) {
  const file = VOICE_FILES[name];
  if (!file || !ctx) return Promise.resolve(null);
  if (voiceCache.has(name)) return Promise.resolve(voiceCache.get(name));
  const existing = voicePromises.get(name);
  if (existing) return existing;
  const url = AUDIO_BASE + 'voices/' + file;
  const p = fetch(url, { cache: 'force-cache' })
    .then((res) => {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.arrayBuffer();
    })
    .then((ab) => decodeBuffer(ctx, ab))
    .then((buf) => {
      voiceCache.set(name, buf);
      voicePromises.delete(name);
      return buf;
    })
    .catch((err) => {
      voicePromises.delete(name);
      warnOnce('voice:' + name, `[audio] 语音加载失败 ${url}：`, err && err.message ? err.message : err);
      return null;
    });
  voicePromises.set(name, p);
  return p;
}

function say(name, opts) {
  if (!name || muted || !ctx || !graph || isHidden()) return false;
  if (!Object.prototype.hasOwnProperty.call(VOICE_FILES, name)) return false;
  const o = opts || {};
  const gain = clamp(numOr(o.gain, 1), 0, 2.5);
  const rate = clamp(numOr(o.rate, 1), 0.7, 1.6);
  const pan = clamp(numOr(o.pan, 0), -1, 1);
  const delay = clamp(numOr(o.delay, 0), 0, 10);
  if (gain <= 0) return false;
  loadVoice(name).then((buf) => {
    if (!buf || !ctx || !graph || muted || isHidden()) return;
    const t = quantumTime(ctx.currentTime + 0.02 + delay);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = 0.82 * gain * (VOICE_TRIM[name] == null ? 1 : VOICE_TRIM[name]);
    let tail = g;
    src.connect(g);
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      try {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        tail.connect(p);
        tail = p;
      } catch (_) {
        /* ignore */
      }
    }
    tail.connect(graph.sfxBus);
    // 一点点空间感，避免干瘪
    if (graph.reverbIn) {
      const w = ctx.createGain();
      w.gain.value = 0.1 * gain;
      g.connect(w);
      w.connect(graph.reverbIn);
    }
    try {
      src.start(t);
    } catch (_) {
      /* ignore */
    }
  });
  return true;
}

/* ----------------------------------------------------------------------------
 * 静音 / 解锁 API
 * -------------------------------------------------------------------------- */

function setMuted(value) {
  const next = !!value;
  if (next === muted) {
    persistMute(muted);
    return muted;
  }
  muted = next;
  persistMute(muted);
  if (ctx && graph) {
    const now = ctx.currentTime;
    const g = graph.master.gain;
    try {
      if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(now);
      else {
        const cur = g.value;
        g.cancelScheduledValues(now);
        g.setValueAtTime(cur, now);
      }
      g.linearRampToValueAtTime(muted ? 0 : MASTER_LEVEL, now + (muted ? 0.06 : 0.14));
    } catch (_) {
      try {
        g.value = muted ? 0 : MASTER_LEVEL;
      } catch (__) {
        /* ignore */
      }
    }
    if (muted) {
      silenceMusic(160);
    } else {
      if (ctx.state === 'suspended') {
        try {
          const p = ctx.resume();
          if (p && typeof p.then === 'function') p.then(() => onCtxState(), () => {});
        } catch (_) {
          /* ignore */
        }
      }
      if (wantedTrack) resumeWanted();
    }
  }
  dispatchMuteEvent();
  return muted;
}

function toggleMuted() {
  return setMuted(!muted);
}

function isMuted() {
  return muted;
}

/* ----------------------------------------------------------------------------
 * QA：离线渲染单个预设（不发声，仅测试/校准用）
 * -------------------------------------------------------------------------- */

async function _renderOffline(name, opts) {
  if (!SFX_PRESETS[name]) return null;
  const OAC = typeof window !== 'undefined' && (window.OfflineAudioContext || window.webkitOfflineAudioContext);
  if (!OAC) return null;
  const o = opts || {};
  const sr = clamp(numOr(o.sampleRate, 44100), 22050, 48000);
  const seconds = clamp(numOr(o.seconds, 3), 0.2, 12);
  const oc = new OAC(2, Math.ceil(sr * seconds), sr);
  let offlineGraph;
  try {
    offlineGraph = createGraph(oc, {
      audible: true,
      noReverb: !!o.noReverb,
      noConvolver: !!o.noConvolver,
      noComp: !!o.noComp,
      noSoft: !!o.noSoft,
    });
  } catch (err) {
    warnOnce('offline-graph', '[audio] offline graph 失败：', err);
    return null;
  }
  // 暂存/切换模块状态，把 preset 排进离线图
  const prevCtx = ctx;
  const prevGraph = graph;
  ctx = oc;
  graph = offlineGraph;
  try {
    const rate = clamp(numOr(o.rate, 1), 0.5, 2);
    const pan = clamp(numOr(o.pan, 0), -1, 1);
    const gain = clamp(numOr(o.gain, 1), 0, 4);
    const delay = clamp(numOr(o.delay, 0), 0, 5);
    schedulePreset(name, quantumTime(0.02 + delay), rate, pan, gain);
  } finally {
    ctx = prevCtx;
    graph = prevGraph;
  }
  return oc.startRendering();
}

/* ----------------------------------------------------------------------------
 * 单例导出
 * -------------------------------------------------------------------------- */

const audio = {
  unlock,
  sfx: playSfx,
  startMusic,
  stopMusic,
  get ctx() {
    return ctx;
  },
  /** 外部音源（心跳节拍主曲等）接到这里：共享静音、主增益与限幅。解锁后非 null。 */
  get masterIn() {
    return graph ? graph.masterIn : null;
  },
  isMuted,
  setMuted,
  toggleMuted,
  /** 可选中文语音彩蛋 */
  say,
  get currentTrack() {
    return wantedTrack;
  },
  get ready() {
    return !!(ctx && ctx.state === 'running');
  },
  /** 预置名列表（只读副本，供 QA/工具） */
  get presets() {
    return Object.keys(SFX_PRESETS);
  },
  /** @private QA/调试快照（非契约，结构可能变化） */
  _debug() {
    const g = graph;
    return {
      muted,
      ctxState: ctx ? ctx.state : null,
      unlocked,
      hidden: isHidden(),
      wantedTrack,
      current: current ? current.track : null,
      channels: channels.size,
      channelInfo: Array.from(channels).map((ch) => ({ track: ch.track, stopping: !!ch.stopping, level: ch.level })),
      buffers: Array.from(bufferCache.entries()).map(([k, b]) => ({ track: k, duration: b.duration, channels: b.numberOfChannels, sampleRate: b.sampleRate })),
      masterGain: g ? g.master.gain.value : null,
      masterIn: !!(g && g.masterIn),
      preloadStarted,
      voices: Array.from(voiceCache.keys()),
    };
  },
  /** @private QA only */
  _renderOffline,
  /** @private QA only：主链输出节点（软限幅之后、destination 之前），用于录音/采样验证 */
  get _outNode() {
    return graph ? graph.soft : null;
  },
  /** @private QA only：软限幅之前的压缩器输出，用于测量未限幅峰值 */
  get _preClipNode() {
    return graph ? graph.comp : null;
  },
};

/* 自动解锁：任意首次可信手势都会创建/恢复上下文（App 显式 unlock 也照常工作）。 */
if (HAS_DOM) {
  armGesture();
  document.addEventListener('visibilitychange', onVisibility);
}

export { audio };
export default audio;
