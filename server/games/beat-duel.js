// 心跳节拍 BEAT DUEL — 权威服务端插件（Season 2：双曲库选曲 + Hold 长按 + FEVER 过载）
// ---------------------------------------------------------------------------
// 玩法：同一首原创曲、同一张 4 轨谱面。
//   开局 0–3s：双方各自选曲（{type:'pick', song}）；两人都选同一首才切换，否则默认《Heartbeat Overdrive》；
//   3–5s：READY 倒计时；5s：音乐 0 秒（谱面 t 相对音乐起点）。
//   命中：客户端按音频时钟判定并上报 {type:'hit', noteId, lane, judgment, deltaMs}；
//   长按：头判同普通音符；松开/到达尾端上报 {type:'holdEnd', noteId, deltaMs}；
//   过载：命中积攒 FEVER 槽（100 满），满槽后上报 {type:'fever'} 触发 8s FEVER（命中/尾段分数 ×1.5）。
// 服务端只信任「谱面里真实存在的 note + 每 note 每玩家一次 + deltaMs 窗口 + 合法类别」，
// 不接受裸报总分；未上报的音符由服务端自动记 MISS；曲终（音乐起点 + duration）结算。
//
// 判定窗口（与谱面 chart.judgmentMs 一致，服务端以此为准）：
//   PERFECT |delta| <= 45ms；GREAT <= 90ms；GOOD <= 135ms；超过即不可命中。
//   判定等级由服务端根据 deltaMs 重新推导（不采信客户端自称的等级）。
//
// 计分（服务端权威，客户端镜像同一公式用于即时 HUD）：
//   Tap/Hold 头：base PERFECT 1000 / GREAT 700 / GOOD 400；× comboMult(1 + min(combo,100)×0.5%)；
//                × sectionMult（finalChorusStart 之后 1.5）；× feverMult（FEVER 中 1.5）
//   Hold 尾（成功按住到尾端）：round(450 × comboMult(当前连击) × sectionMult(尾端) × feverMult)
//   准确率 = (PERFECT×1 + GREAT×0.7 + GOOD×0.4) / 总音符数（Hold 只按头判计入；断按不影响准确率）
//   胜负：分数 → 准确率（加权分）→ PERFECT 数 → 平局。
//
// 兼容：create(ctx) 传 pickMs:0, countdownMs:0 时立即以默认曲目从 startAt 开歌（Season 1 经典时间线，旧单测用）。
// 旧曲《Heartbeat Overdrive》的 chart.json 未改动，旧自动打谱（songTime>0 才打）照常工作。
// ---------------------------------------------------------------------------
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ASSET_DIR = fileURLToPath(new URL('../../public/audio/games/beat-duel/', import.meta.url));
export const CHART_FILE = fileURLToPath(new URL('../../public/audio/games/beat-duel/chart.json', import.meta.url));
export const SONGS_FILE = fileURLToPath(new URL('../../public/audio/games/beat-duel/songs.json', import.meta.url));

export const JUDGMENT_MS = Object.freeze({ PERFECT: 45, GREAT: 90, GOOD: 135 });
export const BASE_SCORE = Object.freeze({ PERFECT: 1000, GREAT: 700, GOOD: 400 });
export const ACC_WEIGHT = Object.freeze({ PERFECT: 1, GREAT: 0.7, GOOD: 0.4, MISS: 0 });
export const COMBO_CAP = 100;
export const COMBO_BONUS = 0.5;
export const MISS_GRACE_MS = 1200;
export const EARLY_ALLOW_MS = 150;
export const COMBO_MILESTONES = Object.freeze([10, 25, 50, 100, 150, 200]);

// ---- Season 2 机制常量 ----
export const PICK_MS = 5000;             // 开局选曲窗口（给两人足够时间看卡片/商量）
export const COUNTDOWN_MS = 2000;        // 选曲结束后的 READY 倒计时
export const FEVER_MS = 8000;            // FEVER 持续
export const FEVER_MULT = 1.5;           // FEVER 得分倍率
export const FEVER_MAX = 100;            // FEVER 槽上限
export const FEVER_GAIN = Object.freeze({ PERFECT: 5, GREAT: 3, GOOD: 1, MISS: -6 });
export const HOLD_BONUS_BASE = 450;      // Hold 尾段基础分
export const HOLD_GRACE_MS = 150;        // 尾端前 150ms 内松开仍算完成
export const HOLD_EARLY_NET_MS = 200;    // 服务端按到达时间判提前松开时的网络余量
export const HOLD_AUTO_MS = 500;         // 一直按住：尾端后 500ms 仍未收到 holdEnd 则自动完成
export const HOLD_BREAK_PENALTY = 8;     // 断按扣 FEVER 槽
export const HOLD_COMPLETE_GAIN = 2;     // 完成 Hold 加 FEVER 槽
const JUDGMENTS = ['PERFECT', 'GREAT', 'GOOD'];
const EPS = 1e-6;

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function round1(v) {
  return Math.round(v * 10) / 10;
}
function fmtInt(n) {
  return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '0';
}

/** 根据 |deltaMs| 推导判定等级；超出 GOOD 窗口返回 null。 */
export function judgmentForDelta(deltaMs) {
  const d = Math.abs(Number(deltaMs));
  if (!Number.isFinite(d)) return null;
  if (d <= JUDGMENT_MS.PERFECT) return 'PERFECT';
  if (d <= JUDGMENT_MS.GREAT) return 'GREAT';
  if (d <= JUDGMENT_MS.GOOD) return 'GOOD';
  return null;
}

/** 校验并规范化谱面（Tap + Hold）。任何结构问题都抛错，避免带着坏谱开赛。 */
export function validateChart(chart) {
  if (!isPlainObject(chart)) throw new Error('chart.json: 顶层必须是对象');
  if (chart.id !== 'beat-duel') throw new Error(`chart.json: id 应为 beat-duel，实际 ${chart.id}`);
  if (chart.lanes !== 4) throw new Error(`chart.json: lanes 应为 4，实际 ${chart.lanes}`);
  if (!Number.isFinite(chart.duration) || chart.duration <= 0) throw new Error('chart.json: duration 非法');
  if (!Number.isFinite(chart.bpm) || chart.bpm < 60 || chart.bpm > 220) throw new Error('chart.json: bpm 非法');
  if (!Array.isArray(chart.notes) || chart.notes.length === 0) throw new Error('chart.json: notes 为空');
  if (chart.judgmentMs) {
    for (const k of JUDGMENTS) {
      const v = chart.judgmentMs[k] ?? chart.judgmentMs[k.toLowerCase()];
      if (Number(v) !== JUDGMENT_MS[k]) {
        throw new Error(`chart.json: judgmentMs.${k} 与服务端不一致`);
      }
    }
  }
  if (!Number.isFinite(chart.finalChorusStart)) throw new Error('chart.json: finalChorusStart 非法');
  if (!Number.isFinite(chart.finalChorusMult) || chart.finalChorusMult <= 0) {
    throw new Error('chart.json: finalChorusMult 非法');
  }
  if (!Array.isArray(chart.sections)) throw new Error('chart.json: sections 非法');

  const ids = new Set();
  const slots = new Set();
  let prevT = -Infinity;
  for (const n of chart.notes) {
    if (!isPlainObject(n)) throw new Error('chart.json: note 非对象');
    if (!Number.isInteger(n.id) || n.id < 0) throw new Error(`chart.json: note.id 非法 (${n.id})`);
    if (ids.has(n.id)) throw new Error(`chart.json: note.id 重复 (${n.id})`);
    ids.add(n.id);
    if (!Number.isInteger(n.lane) || n.lane < 0 || n.lane > 3) throw new Error(`chart.json: lane 非法 (${n.lane})`);
    if (!Number.isFinite(n.t) || n.t < 0 || n.t >= chart.duration) throw new Error(`chart.json: t 超出曲长 (${n.t})`);
    if (n.t < prevT - EPS) throw new Error('chart.json: notes 未按时间排序');
    prevT = n.t;
    const key = `${Math.round(n.t * 1000)}:${n.lane}`;
    if (slots.has(key)) throw new Error(`chart.json: 同一时刻同轨重复 (${key})`);
    slots.add(key);
    if (n.hold === true) {
      if (!Number.isFinite(n.dur) || n.dur < 0.2 || n.dur > 1.2) throw new Error(`chart.json: hold.dur 非法 (${n.dur})`);
      if (n.t + n.dur > chart.duration - 0.4) throw new Error(`chart.json: hold 尾端过于接近曲终 (${n.t + n.dur})`);
    } else if (n.dur != null) {
      throw new Error('chart.json: 非 hold 音符不应带 dur');
    }
  }
  // Hold 安全间距（同轨）：头前 ≥ 1 个 16 分；尾后 ≥ 2 个 16 分（约 0.2s）
  const step = 60 / chart.bpm / 4;
  const laneNotes = [[], [], [], []];
  for (const n of chart.notes) laneNotes[n.lane].push(n);
  for (const arr of laneNotes) {
    arr.sort((a, b) => a.t - b.t);
    for (let i = 0; i < arr.length; i += 1) {
      const a = arr[i];
      if (a.hold !== true) continue;
      const end = a.t + a.dur;
      const prev = arr[i - 1];
      const next = arr[i + 1];
      if (prev && a.t - prev.t < step * 0.9 - 1e-6) throw new Error('chart.json: hold 距上一颗音符过近');
      if (next && next.t - end < step * 2 - 1e-6) throw new Error('chart.json: hold 距下一颗音符过近');
    }
  }
  return chart;
}

/** 读取并校验谱面。默认读取第一首（chart.json）。 */
export function loadChart(file = CHART_FILE) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`读取谱面失败 ${file}: ${err?.message || err}`);
  }
  let chart;
  try {
    chart = JSON.parse(raw);
  } catch (err) {
    throw new Error(`谱面 JSON 解析失败 ${file}: ${err?.message || err}`);
  }
  return validateChart(chart);
}

/** 读取曲库清单 songs.json（服务端与客户端共用）。 */
export function loadSongs(file = SONGS_FILE) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`读取曲库清单失败 ${file}: ${err?.message || err}`);
  }
  if (!isPlainObject(manifest) || !Array.isArray(manifest.songs) || manifest.songs.length < 1) {
    throw new Error('songs.json: songs 非法');
  }
  const ids = new Set();
  for (const s of manifest.songs) {
    if (!isPlainObject(s) || typeof s.id !== 'string' || !/^[a-z0-9-]+$/.test(s.id)) throw new Error('songs.json: song.id 非法');
    if (ids.has(s.id)) throw new Error(`songs.json: song.id 重复 (${s.id})`);
    ids.add(s.id);
    if (typeof s.chart !== 'string' || typeof s.audio !== 'string') throw new Error(`songs.json: ${s.id} 缺少 chart/audio`);
    if (!Number.isFinite(s.bpm) || !Number.isFinite(s.duration)) throw new Error(`songs.json: ${s.id} bpm/duration 非法`);
  }
  if (!ids.has(manifest.defaultSong)) throw new Error('songs.json: defaultSong 不在 songs 中');
  manifest.pickMs = Number.isFinite(Number(manifest.pickMs)) ? Number(manifest.pickMs) : PICK_MS;
  manifest.countdownMs = Number.isFinite(Number(manifest.countdownMs)) ? Number(manifest.countdownMs) : COUNTDOWN_MS;
  return manifest;
}

// 模块加载时读取曲库与全部谱面（一次读盘，之后内存只读）
const MANIFEST = loadSongs();
const SONG_DEFS = MANIFEST.songs.map((s) => {
  const chart = loadChart(`${ASSET_DIR}${s.chart}`);
  if (chart.bpm !== s.bpm) throw new Error(`songs.json: ${s.id} bpm 与谱面不一致`);
  if (Math.abs(chart.duration - s.duration) > 0.05) throw new Error(`songs.json: ${s.id} duration 与谱面不一致`);
  const totalNotes = chart.notes.length;
  const holdCount = chart.notes.filter((n) => n.hold === true).length;
  return {
    ...s,
    chart,
    notes: chart.notes.slice().sort((a, b) => a.t - b.t || a.lane - b.lane),
    noteById: new Map(chart.notes.map((n) => [n.id, n])),
    totalNotes,
    holdCount,
  };
});
export const SONG_IDS = Object.freeze(SONG_DEFS.map((s) => s.id));

/** 服务端计分公式（客户端镜像同一公式）。feverMult 默认 1，旧调用保持原结果。 */
export function noteScore(judgment, comboAfter, noteT, chart, feverMult = 1) {
  const base = BASE_SCORE[judgment] ?? 0;
  if (!base) return 0;
  const comboMult = 1 + (Math.min(Math.max(comboAfter, 0), COMBO_CAP) / COMBO_CAP) * COMBO_BONUS;
  const sectionMult = noteT >= chart.finalChorusStart - EPS ? chart.finalChorusMult : 1;
  return Math.round(base * comboMult * sectionMult * (Number(feverMult) || 1));
}

/** Hold 尾段得分：round(450 × comboMult(当前连击) × sectionMult(尾端) × feverMult)。 */
export function holdTailScore(note, comboAfter, chart, feverMult = 1) {
  const comboMult = 1 + (Math.min(Math.max(comboAfter, 0), COMBO_CAP) / COMBO_CAP) * COMBO_BONUS;
  const endT = note.t + (Number(note.dur) || 0);
  const sectionMult = endT >= chart.finalChorusStart - EPS ? chart.finalChorusMult : 1;
  return Math.round(HOLD_BONUS_BASE * comboMult * sectionMult * (Number(feverMult) || 1));
}

/**
 * 纯函数胜负判定：分数 → 准确率（加权分 weighted）→ PERFECT 数；仍相同 → null（平局）。
 */
export function decideWinner(a, b) {
  if (!a || !b) return null;
  if (a.score !== b.score) return a.score > b.score ? 0 : 1;
  if ((a.weighted ?? 0) !== (b.weighted ?? 0)) return (a.weighted ?? 0) > (b.weighted ?? 0) ? 0 : 1;
  if ((a.perfect ?? 0) !== (b.perfect ?? 0)) return (a.perfect ?? 0) > (b.perfect ?? 0) ? 0 : 1;
  return null;
}

export default {
  id: 'beat-duel',
  title: '心跳节拍',
  tickRate: 30,

  create(ctx) {
    const c = isPlainObject(ctx) ? ctx : {};
    const defaultSongId = MANIFEST.defaultSong;
    const defs = SONG_DEFS;
    const defById = new Map(defs.map((d) => [d.id, d]));

    // 时间参数（测试可用 pickMs:0, countdownMs:0 走 Season 1 经典直开时间线）
    const pickMs = Number.isFinite(Number(c.pickMs)) ? Math.max(0, Math.min(20000, Number(c.pickMs))) : MANIFEST.pickMs;
    const countdownMs = Number.isFinite(Number(c.countdownMs)) ? Math.max(0, Math.min(20000, Number(c.countdownMs))) : MANIFEST.countdownMs;

    const names = ['玩家一号', '玩家二号'];
    if (Array.isArray(c.players)) {
      for (const p of c.players) {
        if (p && (p.slot === 0 || p.slot === 1) && typeof p.name === 'string' && p.name.trim()) {
          names[p.slot] = p.name.slice(0, 24);
        }
      }
    }

    function newPlayer(slot) {
      return {
        slot,
        name: names[slot],
        score: 0,
        combo: 0,
        maxCombo: 0,
        counts: { PERFECT: 0, GREAT: 0, GOOD: 0, MISS: 0 },
        resolved: new Set(),
        weighted: 0,
        lastHitAt: -1,
        // Season 2
        gauge: 0,
        feverEndMs: -1,        // 歌曲时间（ms）；>0 且未到期表示 FEVER 中
        feverCount: 0,
        feverMs: 0,
        feverBonus: 0,
        holdCompletions: 0,
        holdBreaks: 0,
        holdBonus: 0,
        pendingHolds: new Map(), // noteId -> { noteId, lane, endMs, headJudgment }
      };
    }

    const players = [newPlayer(0), newPlayer(1)];
    const picks = [null, null];
    let songResolved = false;
    let active = null; // { def, chart, notes, noteById, totalNotes }
    let musicStartMs = 0; // 相对 startAt
    let elapsedMs = 0;
    let finished = false;
    let finalResult = null;
    let finalChorusAnnounced = false;
    let feverAnnounced = [false, false];
    let prevSongMs = 0;
    const queue = [];

    // ---- 时钟：累计 tick 时间 + 真实墙钟（锚定 startAt）------------------
    const clockFn = typeof c.now === 'function' ? c.now : () => Date.now();
    const startAt = Number(c.startAt);
    const hasRealStart = Number.isFinite(startAt) && startAt > 0;
    function wallElapsed() {
      if (!hasRealStart) return 0;
      try {
        const d = Number(clockFn()) - startAt;
        if (Number.isFinite(d) && d > 0 && d < 86400000) return d;
      } catch {
        /* ignore */
      }
      return 0;
    }
    function clockMs() {
      return Math.max(elapsedMs, wallElapsed());
    }
    const musicStartAtEpoch = hasRealStart ? startAt + pickMs + countdownMs : startAt + pickMs + countdownMs;

    function pickDeadlineElapsed() {
      // 选曲窗口在音乐起点前 countdownMs 结束
      return pickMs;
    }

    function resolveSong(emit = true) {
      if (songResolved) return;
      const p0 = picks[0];
      const p1 = picks[1];
      // 双方都选同一首才切换；否则默认曲目（P1/P2 各自都可见对方选择）
      const chosenId = p0 && p1 && p0 === p1 ? p0 : defaultSongId;
      const def = defById.get(chosenId) || defById.get(defaultSongId);
      active = { def, chart: def.chart, notes: def.notes, noteById: def.noteById, totalNotes: def.totalNotes };
      songResolved = true;
      musicStartMs = pickMs + countdownMs;
      prevSongMs = 0 - musicStartMs;
      if (!emit) return; // 经典模式（无选曲阶段）：不发 song 事件，保持 Season 1 事件流
      queue.push({
        type: 'song',
        song: def.id,
        title: def.title,
        titleZh: def.titleZh,
        difficulty: def.difficulty,
        difficultyEn: def.difficultyEn,
        bpm: def.bpm,
        duration: def.duration,
        holdCount: def.holdCount,
        musicStartAt: musicStartAtEpoch,
        countdownMs,
        picks: [p0, p1],
      });
    }

    function songNowMs() {
      return clockMs() - musicStartMs;
    }

    // 经典模式（pickMs=0）：立刻以默认曲目开歌，与 Season 1 时间线一致（不发 song 事件）
    if (pickMs <= 0) {
      resolveSong(false);
      // musicStartMs = countdownMs；若 countdownMs=0 则完全等于 Season 1
    }

    // ---- 统计辅助 ---------------------------------------------------------
    function weightedInt(p) {
      return p.counts.PERFECT * 10 + p.counts.GREAT * 7 + p.counts.GOOD * 4;
    }
    function accuracyOf(p, resolvedCount) {
      if (!resolvedCount) return 100;
      return round1((weightedInt(p) / (resolvedCount * 10)) * 100);
    }
    function sectionMultFor(t) {
      return t >= active.chart.finalChorusStart - EPS ? active.chart.finalChorusMult : 1;
    }
    function isFeverActive(p, songMs) {
      return p.feverEndMs > 0 && songMs < p.feverEndMs;
    }

    // ---- FEVER -------------------------------------------------------------
    function feverAddGauge(p, delta) {
      p.gauge = Math.max(0, Math.min(FEVER_MAX, p.gauge + delta));
    }

    function triggerFever(p, songMs) {
      if (finished || !active || songMs < 0) return false;
      if (isFeverActive(p, songMs)) return false;
      if (p.gauge < FEVER_MAX - EPS) return false;
      p.gauge = 0;
      p.feverEndMs = songMs + FEVER_MS;
      p.feverCount += 1;
      queue.push({ type: 'fever', by: p.slot, songMs: Math.round(songMs), durationMs: FEVER_MS, mult: FEVER_MULT });
      return true;
    }

    // ---- Hold 结算 ---------------------------------------------------------
    function completeHold(p, h, songMs) {
      if (!p.pendingHolds.has(h.noteId)) return false;
      p.pendingHolds.delete(h.noteId);
      const note = active.noteById.get(h.noteId);
      if (!note) return false;
      const feverMult = isFeverActive(p, songMs) ? FEVER_MULT : 1;
      const pts = holdTailScore(note, p.combo, active.chart, feverMult);
      const basePts = holdTailScore(note, p.combo, active.chart, 1);
      p.score += pts;
      p.holdBonus += pts;
      p.feverBonus += pts - basePts;
      p.holdCompletions += 1;
      if (!isFeverActive(p, songMs)) feverAddGauge(p, HOLD_COMPLETE_GAIN);
      queue.push({
        type: 'hold', by: p.slot, noteId: note.id, lane: note.lane, result: 'complete',
        points: pts, combo: p.combo, score: p.score, songMs: Math.round(songMs),
      });
      return true;
    }

    function breakHold(p, h, songMs) {
      if (!p.pendingHolds.has(h.noteId)) return false;
      p.pendingHolds.delete(h.noteId);
      p.holdBreaks += 1;
      p.combo = 0;
      if (!isFeverActive(p, songMs)) feverAddGauge(p, -HOLD_BREAK_PENALTY);
      queue.push({
        type: 'hold', by: p.slot, noteId: h.noteId, lane: h.lane, result: 'break',
        combo: 0, score: p.score, songMs: Math.round(songMs),
      });
      return true;
    }

    /** 一直按住未松开：尾端后 HOLD_AUTO_MS 仍未收到 holdEnd → 自动完成。 */
    function settleHolds(p, songMs) {
      if (!p.pendingHolds.size) return;
      for (const h of Array.from(p.pendingHolds.values())) {
        if (songMs >= h.endMs + HOLD_AUTO_MS - EPS) completeHold(p, h, songMs);
      }
    }

    function handleHoldEnd(p, payload) {
      if (!active || finished) return;
      const noteId = payload.noteId;
      if (!Number.isInteger(noteId)) return;
      const h = p.pendingHolds.get(noteId);
      if (!h) return; // 未知 / 未命中头 / 已结算（重复上报）
      const note = active.noteById.get(noteId);
      if (!note || note.hold !== true) return;
      const songMs = songNowMs();
      let claimed = null;
      if (typeof payload.deltaMs === 'number' && Number.isFinite(payload.deltaMs)) {
        claimed = payload.deltaMs;
      }
      // 提前松开：客户端上报的 Δ 早于 -HOLD_GRACE_MS，或服务端到达时间明显早于尾端（留网络余量）
      const earlyByClient = claimed != null && claimed < -HOLD_GRACE_MS - 0.5;
      const earlyByServer = songMs < h.endMs - HOLD_GRACE_MS - HOLD_EARLY_NET_MS;
      if (earlyByClient || earlyByServer) {
        breakHold(p, h, songMs);
      } else {
        completeHold(p, h, songMs);
      }
    }

    // ---- 结算单个音符 -----------------------------------------------------
    function markMiss(p, note, songMs) {
      if (p.resolved.has(note.id)) return false;
      p.resolved.add(note.id);
      p.counts.MISS += 1;
      p.combo = 0;
      if (!isFeverActive(p, songMs)) feverAddGauge(p, FEVER_GAIN.MISS);
      return true;
    }

    function finalizeBefore(p, beforeT, songMs) {
      for (const n of active.notes) {
        if (n.t >= beforeT - EPS) break;
        if (!p.resolved.has(n.id)) markMiss(p, n, songMs);
      }
    }

    function finalizeExpired(p, songMs) {
      for (const n of active.notes) {
        if (n.t * 1000 + JUDGMENT_MS.GOOD + MISS_GRACE_MS > songMs) break;
        if (!p.resolved.has(n.id)) markMiss(p, n, songMs);
      }
    }

    function applyHit(p, note, judgment, deltaMs, songMs) {
      if (p.resolved.has(note.id)) return null;
      // 先结算更早的未命中音符（连击在本次命中之前就已中断）
      finalizeBefore(p, note.t, songMs);
      settleHolds(p, songMs);
      const feverMult = isFeverActive(p, songMs) ? FEVER_MULT : 1;
      p.resolved.add(note.id);
      p.counts[judgment] += 1;
      p.combo += 1;
      if (p.combo > p.maxCombo) p.maxCombo = p.combo;
      p.weighted = weightedInt(p);
      const points = noteScore(judgment, p.combo, note.t, active.chart, feverMult);
      const basePts = noteScore(judgment, p.combo, note.t, active.chart, 1);
      p.score += points;
      p.feverBonus += points - basePts;
      if (!isFeverActive(p, songMs)) feverAddGauge(p, FEVER_GAIN[judgment]);
      if (note.hold === true) {
        p.pendingHolds.set(note.id, {
          noteId: note.id,
          lane: note.lane,
          endMs: Math.round((note.t + note.dur) * 1000),
          headJudgment: judgment,
        });
      }
      p.lastHitAt = songMs;
      return { points, combo: p.combo, mult: sectionMultFor(note.t), feverMult };
    }

    // ---- 输入 -------------------------------------------------------------
    function input(slot, payload) {
      if (finished) return;
      if (slot !== 0 && slot !== 1) return;
      if (!isPlainObject(payload)) return;
      const p = players[slot];

      // 选曲（开局窗口内）
      if (payload.type === 'pick') {
        if (songResolved || pickMs <= 0) return;
        if (clockMs() >= pickMs - EPS) return;
        const sid = typeof payload.song === 'string' ? payload.song : '';
        if (!defById.has(sid)) return;
        if (picks[slot] !== sid) {
          picks[slot] = sid;
          queue.push({ type: 'pick', by: slot, song: sid });
        }
        return;
      }
      if (!songResolved || !active) return;

      const songMs = songNowMs();

      // FEVER：满槽主动触发
      if (payload.type === 'fever') {
        if (songMs < 0) return;
        triggerFever(p, songMs);
        return;
      }

      // Hold 尾端上报
      if (payload.type === 'holdEnd') {
        handleHoldEnd(p, payload);
        return;
      }

      if (payload.type !== 'hit') return; // 未知输入安全忽略

      const noteId = payload.noteId;
      if (!Number.isInteger(noteId)) return;
      const note = active.noteById.get(noteId);
      if (!note) return;

      if (!Number.isInteger(payload.lane) || payload.lane !== note.lane) return;

      if (typeof payload.deltaMs !== 'number' || !Number.isFinite(payload.deltaMs)) return;
      const deltaMs = payload.deltaMs;
      if (Math.abs(deltaMs) > JUDGMENT_MS.GOOD + EPS) return;
      const claimed = typeof payload.judgment === 'string' ? payload.judgment.toUpperCase() : '';
      if (!JUDGMENTS.includes(claimed)) return;
      const judgment = judgmentForDelta(deltaMs);
      if (!judgment) return;

      // 不允许「未来音符」：命中不得明显早于服务端时钟
      if (songMs < note.t * 1000 - JUDGMENT_MS.GOOD - EARLY_ALLOW_MS) return;
      if (p.resolved.has(note.id)) return;

      const applied = applyHit(p, note, judgment, deltaMs, songMs);
      if (!applied) return;
      queue.push({
        type: 'hit',
        by: slot,
        noteId: note.id,
        lane: note.lane,
        hold: note.hold === true,
        judgment,
        deltaMs: Math.round(deltaMs * 10) / 10,
        combo: applied.combo,
        points: applied.points,
        score: p.score,
        mult: applied.mult,
        feverMult: applied.feverMult,
        songMs: Math.round(songMs),
      });
    }

    // ---- tick -------------------------------------------------------------
    function finish() {
      if (finished) return;
      const songMs = songNowMs();
      for (const p of players) {
        // 曲终仍挂起的 Hold：接近尾端视为完成，否则断开
        for (const h of Array.from(p.pendingHolds.values())) {
          if (songMs >= h.endMs - HOLD_GRACE_MS) completeHold(p, h, songMs);
          else breakHold(p, h, songMs);
        }
        for (const n of active.notes) {
          if (!p.resolved.has(n.id)) markMiss(p, n, songMs);
        }
        if (p.feverEndMs > 0) p.feverEndMs = -1;
      }
      finished = true;
      finalResult = buildResult();
      queue.push({ type: 'finish', winner: finalResult.winner, reason: 'finished' });
    }

    function tick(dtMs) {
      if (finished) return;
      if (!Number.isFinite(dtMs) || dtMs <= 0) return;
      elapsedMs += dtMs;
      const nowMs = clockMs();

      // 选曲阶段
      if (!songResolved) {
        if (nowMs >= pickMs - EPS) resolveSong();
        else return;
      }
      if (!active) return;
      const songMs = nowMs - musicStartMs;

      // FEVER 计时 / 结束事件 / 累计时长
      for (const p of players) {
        if (p.feverEndMs > 0) {
          if (songMs >= p.feverEndMs - EPS) {
            p.feverEndMs = -1;
            feverAnnounced[p.slot] = false;
            queue.push({ type: 'fever-end', by: p.slot, songMs: Math.round(songMs) });
          } else {
            const from = Math.max(prevSongMs, 0);
            const to = Math.max(Math.min(songMs, p.feverEndMs), 0);
            if (to > from) p.feverMs += to - from;
          }
        }
      }
      // 若 FEVER 在 tick 开始时恰好结束，本 tick 的 prevSongMs 仍按上一边界

      if (songMs >= 0) {
        if (!finalChorusAnnounced && songMs >= active.chart.finalChorusStart * 1000 - EPS) {
          finalChorusAnnounced = true;
          queue.push({ type: 'finalChorus', at: active.chart.finalChorusStart, mult: active.chart.finalChorusMult });
        }
        for (const p of players) {
          finalizeExpired(p, songMs);
          settleHolds(p, songMs);
        }
        if (songMs >= active.chart.duration * 1000 - EPS) finish();
      }
      prevSongMs = songMs;
    }

    // ---- 结果 -------------------------------------------------------------
    function buildResult() {
      const def = active.def;
      const detail = [0, 1].map((slot) => {
        const p = players[slot];
        const weighted = weightedInt(p);
        const accuracy = active.totalNotes ? round1((weighted / (active.totalNotes * 10)) * 100) : 100;
        return {
          slot,
          name: p.name,
          score: p.score,
          accuracy,
          accuracyRaw: active.totalNotes ? Number(((weighted / (active.totalNotes * 10)) * 100).toFixed(3)) : 100,
          weighted,
          maxCombo: p.maxCombo,
          perfect: p.counts.PERFECT,
          great: p.counts.GREAT,
          good: p.counts.GOOD,
          miss: p.counts.MISS,
          totalNotes: active.totalNotes,
          resolved: p.resolved.size,
          // Season 2
          feverCount: p.feverCount,
          feverMs: Math.round(p.feverMs),
          feverBonus: Math.round(p.feverBonus),
          holdCompletions: p.holdCompletions,
          holdBreaks: p.holdBreaks,
          holdBonus: Math.round(p.holdBonus),
        };
      });
      const [a, b] = detail;
      const winner = decideWinner(a, b);

      const fmtAcc = (v) => `${v.toFixed(1)}%`;
      const rows = [
        { label: '分数', p1: fmtInt(a.score), p2: fmtInt(b.score) },
        { label: '准确率', p1: fmtAcc(a.accuracy), p2: fmtAcc(b.accuracy) },
        { label: '最大连击', p1: String(a.maxCombo), p2: String(b.maxCombo) },
        { label: 'PERFECT', p1: String(a.perfect), p2: String(b.perfect) },
        { label: 'GREAT', p1: String(a.great), p2: String(b.great) },
        { label: 'GOOD', p1: String(a.good), p2: String(b.good) },
        { label: 'MISS', p1: String(a.miss), p2: String(b.miss) },
        // Season 2 追加行（曲名/难度/长按/FEVER；App 结算层会自动展示）
        { label: 'FEVER 触发', p1: String(a.feverCount), p2: String(b.feverCount) },
        { label: '长按成功', p1: String(a.holdCompletions), p2: String(b.holdCompletions) },
        { label: '长按中断', p1: String(a.holdBreaks), p2: String(b.holdBreaks) },
        { label: '曲目', p1: `${def.titleZh} ${def.title} · ${def.difficulty}`, p2: `${def.titleZh} ${def.title} · ${def.difficulty}` },
      ];

      return {
        winner,
        reason: 'finished',
        stats: {
          summary: `${fmtInt(a.score)} : ${fmtInt(b.score)}`,
          rows,
          p1: a,
          p2: b,
          score: [a.score, b.score],
          accuracy: [a.accuracy, b.accuracy],
          maxCombo: [a.maxCombo, b.maxCombo],
          counts: {
            p1: { perfect: a.perfect, great: a.great, good: a.good, miss: a.miss },
            p2: { perfect: b.perfect, great: b.great, good: b.good, miss: b.miss },
          },
          tiebreak: 'score > accuracy > perfect',
          noteCount: active.totalNotes,
          doubleCount: def.chart.stats?.doubleCount ?? 0,
          holdCount: def.holdCount,
          duration: active.chart.duration,
          song: def.title,
          songId: def.id,
          songTitleZh: def.titleZh,
          difficulty: def.difficulty,
          difficultyEn: def.difficultyEn,
          bpm: def.bpm,
          finalChorusStart: active.chart.finalChorusStart,
          finalChorusMult: active.chart.finalChorusMult,
          fever: { durationMs: FEVER_MS, mult: FEVER_MULT, max: FEVER_MAX },
          holds: { count: def.holdCount, bonusBase: HOLD_BONUS_BASE, graceMs: HOLD_GRACE_MS },
        },
      };
    }

    // ---- 快照 -------------------------------------------------------------
    function playerSnapshot(p, songMs) {
      const resolved = p.resolved.size;
      const fever = isFeverActive(p, songMs);
      return {
        score: p.score,
        combo: p.combo,
        maxCombo: p.maxCombo,
        accuracy: accuracyOf(p, resolved),
        perfect: p.counts.PERFECT,
        great: p.counts.GREAT,
        good: p.counts.GOOD,
        miss: p.counts.MISS,
        resolved,
        weighted: weightedInt(p),
        // Season 2
        gauge: Math.round(p.gauge * 10) / 10,
        fever,
        feverRemainingMs: fever ? Math.max(0, Math.round(p.feverEndMs - songMs)) : 0,
        feverReady: !fever && p.gauge >= FEVER_MAX - EPS,
        feverCount: p.feverCount,
        holdCompletions: p.holdCompletions,
        holdBreaks: p.holdBreaks,
      };
    }

    function snapshot() {
      const nowMs = clockMs();
      const songMs = nowMs - (songResolved ? musicStartMs : pickMs + countdownMs);
      const t = Math.round((songMs / 1000) * 1000) / 1000;
      const phase = !songResolved ? 'pick' : finished ? 'ended' : songMs < 0 ? 'ready' : 'playing';
      return {
        t,
        phase,
        song: active ? active.def.id : null,
        picked: [picks[0], picks[1]],
        pickMs,
        pickRemainingMs: songResolved ? 0 : Math.max(0, Math.round(pickMs - nowMs)),
        countdownMs,
        musicStartAt: musicStartAtEpoch,
        musicStartInMs: Math.round((songResolved ? musicStartMs : pickMs + countdownMs) - nowMs),
        duration: active ? active.chart.duration : 0,
        bpm: active ? active.def.bpm : 0,
        totalNotes: active ? active.totalNotes : 0,
        finalChorusStart: active ? active.chart.finalChorusStart : 0,
        finalChorusMult: active ? active.chart.finalChorusMult : 1,
        finalChorus: !!active && songMs >= active.chart.finalChorusStart * 1000 - EPS,
        players: [playerSnapshot(players[0], songMs), playerSnapshot(players[1], songMs)],
      };
    }

    return {
      input,
      tick,
      snapshot,
      events() {
        return queue.splice(0, queue.length);
      },
      result() {
        return finalResult;
      },
    };
  },
};
