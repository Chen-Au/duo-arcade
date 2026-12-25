// 心跳节拍 BEAT DUEL — 服务端插件 + 谱面/歌曲资产单测
// 运行：node --test tests/beat-duel.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import plugin, {
  CHART_FILE,
  JUDGMENT_MS,
  BASE_SCORE,
  COMBO_CAP,
  MISS_GRACE_MS,
  EARLY_ALLOW_MS,
  // Season 2
  PICK_MS,
  COUNTDOWN_MS,
  FEVER_MS,
  FEVER_MULT,
  FEVER_MAX,
  FEVER_GAIN,
  HOLD_BONUS_BASE,
  HOLD_GRACE_MS,
  HOLD_AUTO_MS,
  HOLD_BREAK_PENALTY,
  HOLD_COMPLETE_GAIN,
  SONG_IDS,
  SONGS_FILE,
  loadSongs,
  holdTailScore,
  loadChart,
  validateChart,
  noteScore,
  judgmentForDelta,
  decideWinner,
} from '../server/games/beat-duel.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CHART_PUBLIC = path.join(ROOT, 'public', 'audio', 'games', 'beat-duel', 'chart.json');
const SONG_PUBLIC = path.join(ROOT, 'public', 'audio', 'games', 'beat-duel', 'song.wav');
const TICK_MS = 1000 / plugin.tickRate;

const chart = JSON.parse(fs.readFileSync(CHART_PUBLIC, 'utf8'));
const NOTES = chart.notes.slice().sort((a, b) => a.t - b.t || a.lane - b.lane);

// ---- Season 2 资产 ----
const ASSET_DIR = path.join(ROOT, 'public', 'audio', 'games', 'beat-duel');
const CHART2_PUBLIC = path.join(ASSET_DIR, 'chart-neon-pulse.json');
const SONG2_PUBLIC = path.join(ASSET_DIR, 'song-neon-pulse.wav');
const SONGS_PUBLIC = path.join(ASSET_DIR, 'songs.json');
const chart2 = JSON.parse(fs.readFileSync(CHART2_PUBLIC, 'utf8'));
const NOTES2 = chart2.notes.slice().sort((a, b) => a.t - b.t || a.lane - b.lane);
const HOLDS2 = NOTES2.filter((n) => n.hold === true);
const manifest = JSON.parse(fs.readFileSync(SONGS_PUBLIC, 'utf8'));

function makeGame(players = [{ slot: 0, name: '阿桃' }, { slot: 1, name: '汽水' }]) {
  // Season 2：旧 21 用例走「经典直开」确定性时间线（pickMs:0, countdownMs:0 = Season 1 行为，默认曲目）。
  // 真实房间不传这两个参数，走 3s 选曲 + 2s READY 流程（见文末 Season 2 用例）。
  return plugin.create({ players, startAt: 0, now: () => 0, rng: () => 0.5, pickMs: 0, countdownMs: 0 });
}

/** 把服务端时钟推进到 atLeastMs（按固定 30Hz tick 累加），返回实际 elapsedMs。 */
function advanceTo(game, atLeastMs) {
  let guard = 0;
  while (game.snapshot().t * 1000 < atLeastMs - 1e-6 && guard < 5000) {
    game.tick(TICK_MS);
    guard += 1;
  }
  return game.snapshot().t * 1000;
}

function sendHit(game, slot, note, deltaMs = 0, overrides = {}) {
  game.input(slot, {
    type: 'hit',
    noteId: note.id,
    lane: note.lane,
    judgment: judgmentForDelta(deltaMs) || 'PERFECT',
    deltaMs,
    ...overrides,
  });
}

function snapPlayer(game, slot) {
  return game.snapshot().players[slot];
}

// ---- Season 2 helpers ----
/** 真实房间模式（选曲 3s + READY 2s），startAt=0、now=0 → 用 tick 推进。 */
function makeGameS2(overrides = {}, players = [{ slot: 0, name: '阿桃' }, { slot: 1, name: '汽水' }]) {
  return plugin.create({ players, startAt: 0, now: () => 0, rng: () => 0.5, ...overrides });
}

function sendPick(game, slot, song) {
  game.input(slot, { type: 'pick', song });
}

/** 推进 tick 直到「歌曲时间」达到 ms（选曲/READY 时为负）。 */
function advanceSongTo(game, ms, guardMax = 8000) {
  let guard = 0;
  while (game.snapshot().t * 1000 < ms - 1e-6 && guard < guardMax) {
    game.tick(TICK_MS);
    guard += 1;
  }
  return game.snapshot().t * 1000;
}

/**
 * 自动演奏任意曲目（含 Hold / FEVER / 选曲阶段）。
 * p1/p2 为 PERFECT/GREAT/GOOD/MISS；p1Fever/p2Fever=true 时槽满即主动触发 FEVER。
 * 返回结束时的歌曲时间（ms）；未结束返回 null。
 */
function autoRunChart(game, chartX, { p1 = 'PERFECT', p2 = 'MISS', p1Fever = false, p2Fever = false } = {}) {
  const deltas = { PERFECT: 0, GREAT: 60, GOOD: 110, MISS: null };
  const notes = chartX.notes.slice().sort((a, b) => a.t - b.t || a.lane - b.lane);
  const sent = [new Set(), new Set()];
  const holds = [[], []];
  const holdsDone = [new Set(), new Set()];
  const maxTicks = Math.ceil((chartX.duration * 1000 + PICK_MS + COUNTDOWN_MS + 2500) / TICK_MS) + 30;
  for (let i = 0; i < maxTicks; i += 1) {
    game.tick(TICK_MS);
    const snap = game.snapshot();
    const songMs = snap.t * 1000;
    if (!snap.song) continue;
    for (const slot of [0, 1]) {
      const mode = slot === 0 ? p1 : p2;
      const delta = deltas[mode];
      if (delta != null) {
        for (const n of notes) {
          if (sent[slot].has(n.id)) continue;
          if (n.t * 1000 > songMs + 0.5) break;
          sent[slot].add(n.id);
          sendHit(game, slot, n, delta);
          if (n.hold) holds[slot].push({ noteId: n.id, endMs: (n.t + n.dur) * 1000 });
        }
      }
      for (let k = holds[slot].length - 1; k >= 0; k -= 1) {
        const h = holds[slot][k];
        if (songMs >= h.endMs + 35) {
          holds[slot].splice(k, 1);
          holdsDone[slot].add(h.noteId);
          game.input(slot, { type: 'holdEnd', noteId: h.noteId, deltaMs: 35 });
        }
      }
      const me = snap.players[slot];
      const wantFever = slot === 0 ? p1Fever : p2Fever;
      if (wantFever && me.feverReady && !me.fever) game.input(slot, { type: 'fever' });
    }
    if (game.result()) return songMs;
  }
  return null;
}

/** 自动演奏：mode = PERFECT / GREAT / GOOD / MISS（MISS = 不按键）。返回结束时的 elapsedMs。 */
function autoRun(game, { p1 = 'PERFECT', p2 = 'MISS', maxNotes = Infinity } = {}) {
  const deltas = { PERFECT: 0, GREAT: 60, GOOD: 110, MISS: null };
  const sent = [new Set(), new Set()];
  const maxTicks = Math.ceil((chart.duration * 1000) / TICK_MS) + 20;
  for (let i = 0; i < maxTicks; i += 1) {
    game.tick(TICK_MS);
    // 用服务端实际 elapsed（autoRun 可能在半局中调用），而不是从 0 起算的局部计数
    const tMs = game.snapshot().t * 1000;
    for (const slot of [0, 1]) {
      const mode = slot === 0 ? p1 : p2;
      const delta = deltas[mode];
      if (delta == null) continue;
      for (const n of NOTES) {
        if (n.id > maxNotes) break;
        if (sent[slot].has(n.id)) continue;
        if (tMs >= n.t * 1000) {
          sent[slot].add(n.id);
          sendHit(game, slot, n, delta);
        }
      }
    }
    if (game.result()) return tMs;
  }
  return null;
}

function expectedAllScore(notes, judgment) {
  let combo = 0;
  let score = 0;
  for (const n of notes) {
    combo += 1;
    score += noteScore(judgment, combo, n.t, chart);
  }
  return score;
}

// ===========================================================================
// 1. 资产：歌曲 WAV + 谱面与歌曲/服务端严格对齐
// ===========================================================================
test('歌曲 WAV：存在、44.1k/16-bit/stereo、时长 70–95s、≤15MB、无削波', () => {
  assert.ok(fs.existsSync(SONG_PUBLIC), 'song.wav 必须存在');
  const size = fs.statSync(SONG_PUBLIC).size;
  assert.ok(size <= 15 * 1024 * 1024, `song.wav 过大: ${size} bytes`);
  assert.ok(size > 5 * 1024 * 1024, 'song.wav 似乎被截断了');

  const buf = fs.readFileSync(SONG_PUBLIC);
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
  assert.equal(buf.readUInt16LE(20), 1, 'PCM');
  assert.equal(buf.readUInt16LE(22), 2, 'stereo');
  assert.equal(buf.readUInt32LE(24), 44100, '44.1kHz');
  assert.equal(buf.readUInt16LE(34), 16, '16-bit');

  // 找 data chunk（标准 44 字节头，但稳妥起见做一次扫描）
  let off = 12;
  let dataBytes = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    if (id === 'data') {
      dataBytes = len;
      break;
    }
    off += 8 + len + (len % 2);
  }
  assert.ok(dataBytes > 0, '未找到 data chunk');
  const duration = dataBytes / (44100 * 2 * 2);
  assert.ok(duration >= 70 && duration <= 95, `时长 ${duration}s 不在 70–95s`);

  // 峰值/削波
  const dataStart = buf.indexOf(Buffer.from('data')) + 8;
  const pcm = new Int16Array(buf.buffer, buf.byteOffset + dataStart, dataBytes / 2);
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const v = Math.abs(pcm[i]);
    if (v > peak) peak = v;
    if (v >= 32767) clipped += 1;
  }
  const peakDb = 20 * Math.log10(peak / 32768);
  assert.ok(peakDb <= -0.5, `峰值过高 ${peakDb.toFixed(2)} dBFS`);
  assert.ok(peakDb >= -3.0, `峰值过低 ${peakDb.toFixed(2)} dBFS`);
  assert.equal(clipped, 0, '不应有 int16 削波样本');
});

test('谱面基本约束：4 轨、120–180 notes、时间递增/在曲长内、无重复、开头 2–3s 引导', () => {
  assert.equal(chart.id, 'beat-duel');
  assert.equal(chart.lanes, 4);
  assert.equal(chart.bpm, 126);
  assert.ok(chart.bpm >= 124 && chart.bpm <= 128);
  assert.ok(chart.duration >= 70 && chart.duration <= 95);
  assert.ok(chart.notes.length >= 120 && chart.notes.length <= 180, `notes=${chart.notes.length}`);

  // 与服务端读取的同一份文件
  assert.equal(path.resolve(CHART_FILE), path.resolve(CHART_PUBLIC));

  const ids = new Set();
  const slots = new Set();
  let prev = -Infinity;
  for (const n of chart.notes) {
    assert.ok(Number.isInteger(n.id) && !ids.has(n.id), `note.id 非法/重复 ${n.id}`);
    ids.add(n.id);
    assert.ok(Number.isInteger(n.lane) && n.lane >= 0 && n.lane <= 3, `lane 非法 ${n.lane}`);
    assert.ok(n.t >= 0 && n.t < chart.duration, `t 越界 ${n.t}`);
    assert.ok(n.t >= prev - 1e-9, 'note 应按时间递增');
    prev = n.t;
    const key = `${n.t}:${n.lane}`;
    assert.ok(!slots.has(key), `同一时刻同轨重复 ${key}`);
    slots.add(key);
  }

  // 开头 2–3 秒引导
  const first = NOTES[0].t;
  assert.ok(first >= 2.0 && first <= 3.0, `第一颗音符 ${first}s 不在 2–3s 引导范围`);
  assert.ok(chart.leadIn >= 2.0 && chart.leadIn <= 3.0, 'leadIn 应在 2–3s');
  assert.ok(Math.abs(first - chart.leadIn) < 0.05, 'leadIn 应等于第一颗音符时间');

  // 全部落在 16 分网格上（与 126 BPM 对齐）
  const step = 60 / chart.bpm / 4;
  for (const n of NOTES) {
    const q = n.t / step;
    assert.ok(Math.abs(q - Math.round(q)) < 2e-3, `note t=${n.t} 不在 16 分网格上 (q=${q})`);
  }

  // 结尾留出收尾时间（服务端 80s 结算，最后一颗需早于结束至少 1.5s）
  const last = NOTES[NOTES.length - 1].t;
  assert.ok(last <= chart.duration - 1.5, `最后一颗 ${last}s 离曲终太近`);
});

test('谱面段结构与高潮/双押：有前奏/主歌/build/副歌/间奏/最终副歌/尾声，副歌含双押', () => {
  const names = chart.sections.map((s) => s.name);
  for (const want of ['intro', 'verse', 'build', 'chorus', 'break', 'build2', 'finalChorus', 'outro']) {
    assert.ok(names.includes(want), `缺少段落 ${want}`);
  }
  // 段落首尾相接、覆盖全曲
  assert.equal(chart.sections[0].start, 0);
  for (let i = 1; i < chart.sections.length; i += 1) {
    assert.ok(Math.abs(chart.sections[i].start - chart.sections[i - 1].end) < 1e-6, '段落不连续');
  }
  assert.ok(Math.abs(chart.sections[chart.sections.length - 1].end - chart.duration) < 1e-6);

  const byT = new Map();
  for (const n of NOTES) byT.set(n.t, (byT.get(n.t) || 0) + 1);
  const doubles = [...byT.entries()].filter(([, c]) => c === 2).map(([t]) => t);
  assert.ok(doubles.length >= 8, `双押太少: ${doubles.length}`);
  assert.ok([...byT.values()].every((c) => c <= 2), '不允许三押以上');

  // 每个时刻的轨道互不重复（双押必须是不同轨）
  const perTime = new Map();
  for (const n of NOTES) {
    if (!perTime.has(n.t)) perTime.set(n.t, new Set());
    const set = perTime.get(n.t);
    assert.ok(!set.has(n.lane), `同一时刻同轨: t=${n.t} lane=${n.lane}`);
    set.add(n.lane);
  }

  // 最终副歌（高潮）有双押，且密度不低
  const final = chart.sections.find((s) => s.name === 'finalChorus');
  assert.ok(final, '缺少 finalChorus');
  assert.equal(chart.finalChorusStart, final.start);
  assert.equal(chart.finalChorusMult, 1.5);
  const finalNotes = NOTES.filter((n) => n.t >= final.start && n.t < final.end);
  const finalDoubles = doubles.filter((t) => t >= final.start && t < final.end);
  assert.ok(finalNotes.length >= 30, `最终副歌 notes 太少: ${finalNotes.length}`);
  assert.ok(finalDoubles.length >= 3, `最终副歌双押太少: ${finalDoubles.length}`);

  // 副歌 / 最终副歌密度明显高于间奏
  const countIn = (s) => NOTES.filter((n) => n.t >= s.start && n.t < s.end).length;
  const chorus = chart.sections.find((s) => s.name === 'chorus');
  const brk = chart.sections.find((s) => s.name === 'break');
  assert.ok(countIn(chorus) > countIn(brk) * 2, '副歌应明显比间奏密');
  assert.ok(countIn(final) > countIn(brk) * 2, '最终副歌应明显比间奏密');

  // 判定窗口与谱面一致
  assert.deepEqual(chart.judgmentMs, { perfect: 45, great: 90, good: 135 });
  assert.deepEqual(JUDGMENT_MS, { PERFECT: 45, GREAT: 90, GOOD: 135 });
  // 倒计时提示在开头引导内
  assert.ok(Array.isArray(chart.countIn) && chart.countIn.length === 4);
  assert.ok(chart.countIn.every((c) => c.t >= 0 && c.t <= chart.leadIn + 1e-6));
});

test('validateChart / loadChart：服务端读取同一份谱面，坏谱面会被拒绝', () => {
  const loaded = loadChart();
  assert.equal(loaded.notes.length, chart.notes.length);
  assert.equal(loaded.duration, chart.duration);
  assert.equal(loaded.bpm, 126);

  const clone = () => JSON.parse(JSON.stringify(chart));
  assert.throws(() => validateChart(null), /顶层/);
  const badLane = clone();
  badLane.notes[0].lane = 4;
  assert.throws(() => validateChart(badLane), /lane/);
  const badDup = clone();
  badDup.notes.splice(1, 0, { ...badDup.notes[0], id: 9999 });
  assert.throws(() => validateChart(badDup), /重复/);
  const badDupId = clone();
  badDupId.notes[1].id = badDupId.notes[0].id;
  assert.throws(() => validateChart(badDupId), /重复/);
  const badTime = clone();
  badTime.notes[3].t = 0;
  assert.throws(() => validateChart(badTime), /排序/);
  const badDur = clone();
  badDur.notes[0].t = badDur.duration + 1;
  assert.throws(() => validateChart(badDur), /曲长/);
  const badWin = clone();
  badWin.judgmentMs.good = 200;
  assert.throws(() => validateChart(badWin), /judgmentMs/);
  const badLanes = clone();
  badLanes.lanes = 6;
  assert.throws(() => validateChart(badLanes), /lanes/);
});

// ===========================================================================
// 2. 服务端：判定推导、输入校验、防重复、防作弊
// ===========================================================================
test('插件元信息与初始快照', () => {
  assert.equal(plugin.id, 'beat-duel');
  assert.equal(plugin.title, '心跳节拍');
  assert.equal(plugin.tickRate, 30);
  const game = makeGame();
  const snap = game.snapshot();
  assert.equal(snap.t, 0);
  assert.equal(snap.totalNotes, chart.notes.length);
  assert.equal(snap.duration, chart.duration);
  assert.equal(snap.players.length, 2);
  assert.equal(snap.players[0].score, 0);
  assert.equal(snap.players[0].accuracy, 100);
  assert.equal(snap.players[0].combo, 0);
  assert.equal(game.result(), null);
  assert.deepEqual(game.events(), []);
  // 每 tick 广播的快照保持轻量
  assert.ok(JSON.stringify(snap).length < 1200, `snapshot 过大: ${JSON.stringify(snap).length}`);
  // 快照可 JSON 序列化（无 Set/函数/undefined 泄漏）
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
});

test('判定窗口：deltaMs → PERFECT/GREAT/GOOD，超窗拒绝；等级由服务端推导', () => {
  assert.equal(judgmentForDelta(0), 'PERFECT');
  assert.equal(judgmentForDelta(-45), 'PERFECT');
  assert.equal(judgmentForDelta(45.1), 'GREAT');
  assert.equal(judgmentForDelta(-90), 'GREAT');
  assert.equal(judgmentForDelta(90.1), 'GOOD');
  assert.equal(judgmentForDelta(135), 'GOOD');
  assert.equal(judgmentForDelta(135.1), null);
  assert.equal(judgmentForDelta(NaN), null);
  assert.equal(judgmentForDelta('x'), null);

  // 声称 PERFECT 但 deltaMs=60 → 服务端按 GREAT 计分
  const game = makeGame();
  const n0 = NOTES[0];
  advanceTo(game, n0.t * 1000 + 10);
  sendHit(game, 0, n0, 60, { judgment: 'PERFECT' });
  const p = snapPlayer(game, 0);
  assert.equal(p.great, 1);
  assert.equal(p.perfect, 0);
  assert.equal(p.combo, 1);
  const expected = noteScore('GREAT', 1, n0.t, chart);
  assert.equal(p.score, expected);
  assert.equal(expected, Math.round(700 * (1 + (1 / COMBO_CAP) * 0.5) * 1));
});

test('合法命中：noteId/lane 校验、重复上报无效、分数按公式计算', () => {
  const game = makeGame();
  const n0 = NOTES[0];
  advanceTo(game, n0.t * 1000 + 5);

  // 先发一堆非法输入，均不能得分/抛错
  const bad = [
    null,
    undefined,
    'hit',
    123,
    [],
    { type: 'score', score: 999999 },
    { type: 'total', total: 888888 },
    { type: 'hit' },
    { type: 'hit', noteId: 999999, lane: 0, judgment: 'PERFECT', deltaMs: 0 },
    { type: 'hit', noteId: -1, lane: 0, judgment: 'PERFECT', deltaMs: 0 },
    { type: 'hit', noteId: '0', lane: 0, judgment: 'PERFECT', deltaMs: 0 },
    { type: 'hit', noteId: 0.5, lane: 0, judgment: 'PERFECT', deltaMs: 0 },
    { type: 'hit', noteId: n0.id, lane: 1, judgment: 'PERFECT', deltaMs: 0 }, // 错轨
    { type: 'hit', noteId: n0.id, lane: 0, judgment: 'MISS', deltaMs: 0 },
    { type: 'hit', noteId: n0.id, lane: 0, judgment: 'SUPER', deltaMs: 0 },
    { type: 'hit', noteId: n0.id, lane: 0, judgment: 'PERFECT', deltaMs: 200 },
    { type: 'hit', noteId: n0.id, lane: 0, judgment: 'PERFECT', deltaMs: NaN },
    { type: 'hit', noteId: n0.id, lane: 0, judgment: 'PERFECT', deltaMs: '0' },
    { type: 'hit', noteId: n0.id, lane: 0, judgment: 'PERFECT', deltaMs: Infinity },
    { type: 'hit', noteId: n0.id, lane: '0', judgment: 'PERFECT', deltaMs: 0 },
  ];
  for (const payload of bad) game.input(0, payload);
  assert.equal(snapPlayer(game, 0).score, 0);
  assert.equal(snapPlayer(game, 0).resolved, 0);
  assert.deepEqual(game.events(), []);

  // 非法 slot 被忽略
  game.input(2, { type: 'hit', noteId: n0.id, lane: n0.lane, judgment: 'PERFECT', deltaMs: 0 });
  game.input(-1, { type: 'hit', noteId: n0.id, lane: n0.lane, judgment: 'PERFECT', deltaMs: 0 });

  // 合法命中
  sendHit(game, 0, n0, 0);
  const p = snapPlayer(game, 0);
  assert.equal(p.perfect, 1);
  assert.equal(p.combo, 1);
  assert.equal(p.maxCombo, 1);
  assert.equal(p.score, noteScore('PERFECT', 1, n0.t, chart));
  assert.equal(p.resolved, 1);
  const evts = game.events();
  assert.equal(evts.length, 1);
  assert.equal(evts[0].type, 'hit');
  assert.equal(evts[0].by, 0);
  assert.equal(evts[0].judgment, 'PERFECT');
  assert.equal(evts[0].score, p.score);

  // 重复上报同一 note 无效
  sendHit(game, 0, n0, 0);
  sendHit(game, 0, n0, -20);
  assert.equal(snapPlayer(game, 0).score, p.score);
  assert.equal(snapPlayer(game, 0).combo, 1);
  assert.equal(snapPlayer(game, 0).perfect, 1);
  assert.deepEqual(game.events(), []);

  // 对手独立：P2 还能命中同一颗（各自独立计分）
  sendHit(game, 1, n0, -30);
  assert.equal(snapPlayer(game, 1).perfect, 1);
  assert.equal(snapPlayer(game, 0).perfect, 1);
});

test('提前上报（早于服务端时钟）与未来音符被拒绝，不能一口气报完整张谱', () => {
  const game = makeGame();
  // 开局（elapsed=0）把整张谱全报一遍
  for (const n of NOTES) sendHit(game, 0, n, 0);
  assert.equal(snapPlayer(game, 0).score, 0);
  assert.equal(snapPlayer(game, 0).resolved, 0);

  // 第 1 秒：前几颗仍属未来音符
  advanceTo(game, 300);
  const n0 = NOTES[0];
  sendHit(game, 0, n0, 0);
  assert.equal(snapPlayer(game, 0).score, 0);

  // 进入合法提前窗口（t - GOOD - EARLY_ALLOW 之后）才接受
  const gate = n0.t * 1000 - JUDGMENT_MS.GOOD - EARLY_ALLOW_MS;
  advanceTo(game, gate + 20);
  assert.ok(game.snapshot().t * 1000 >= gate);
  sendHit(game, 0, n0, 0);
  const p = snapPlayer(game, 0);
  assert.equal(p.perfect, 1);
  assert.equal(p.score, noteScore('PERFECT', 1, n0.t, chart));
});

test('漏拍处理：更晚音符命中前先结算更早的缺失音符（连击中断、顺序与客户端一致）', () => {
  const game = makeGame();
  const [n0, n1, n2] = NOTES;
  advanceTo(game, n0.t * 1000 + 5);
  sendHit(game, 0, n0, 0);
  assert.equal(snapPlayer(game, 0).combo, 1);

  // 跳过 n1，直接命中 n2（此时 n1 还远未到 MISS 宽限期）
  advanceTo(game, n2.t * 1000 + 5);
  assert.ok(game.snapshot().t * 1000 < n1.t * 1000 + JUDGMENT_MS.GOOD + MISS_GRACE_MS, '此时 n1 尚未过宽限期');
  sendHit(game, 0, n2, 0);
  const p = snapPlayer(game, 0);
  assert.equal(p.perfect, 2);
  assert.equal(p.miss, 1);
  assert.equal(p.combo, 1, 'n1 记 MISS 后 n2 的连击应为 1');
  assert.equal(p.maxCombo, 1);
  assert.equal(p.score, noteScore('PERFECT', 1, n0.t, chart) + noteScore('PERFECT', 1, n2.t, chart));
});

test('MISS 自动兜底：过窗未报的音符由服务端记 MISS、连击清零、之后不能再补报', () => {
  const game = makeGame();
  const [n0, n1] = NOTES;
  advanceTo(game, n0.t * 1000 + 5);
  sendHit(game, 0, n0, 0);

  // 推进到 n1 过窗 + 宽限期之后
  const expireAt = n1.t * 1000 + JUDGMENT_MS.GOOD + MISS_GRACE_MS + 10;
  advanceTo(game, expireAt);
  let p = snapPlayer(game, 0);
  assert.equal(p.miss, 1);
  assert.equal(p.combo, 0);
  assert.equal(p.resolved, 2);
  assert.equal(p.score, noteScore('PERFECT', 1, n0.t, chart));

  // 过窗后补报无效
  sendHit(game, 0, n1, 0);
  p = snapPlayer(game, 0);
  assert.equal(p.miss, 1);
  assert.equal(p.resolved, 2);

  // 下一颗命中从 combo=1 重新开始
  const n2 = NOTES[2];
  advanceTo(game, n2.t * 1000 + 5);
  sendHit(game, 0, n2, 0);
  p = snapPlayer(game, 0);
  assert.equal(p.combo, 1);
  assert.equal(p.perfect, 2);
  assert.equal(p.miss, 1);
});

test('延迟开歌容错：在 MISS 宽限期内（音频晚到 ≤0.9s）补报仍可命中；超过宽限期则拒绝', () => {
  // 正常宽限期：晚 0.7s 上报仍接受
  const game = makeGame();
  const n0 = NOTES[0];
  advanceTo(game, n0.t * 1000 + 700);
  sendHit(game, 0, n0, 20);
  let p = snapPlayer(game, 0);
  assert.equal(p.perfect, 1, '宽限期内迟到的合法命中应被接受');
  assert.equal(p.resolved, 1);

  // 超过宽限期：笔记已自动 MISS，补报被拒
  const game2 = makeGame();
  advanceTo(game2, n0.t * 1000 + JUDGMENT_MS.GOOD + MISS_GRACE_MS + 50);
  assert.equal(snapPlayer(game2, 0).miss, 1);
  sendHit(game2, 0, n0, 0);
  assert.equal(snapPlayer(game2, 0).perfect, 0);
  assert.equal(snapPlayer(game2, 0).miss, 1);
  assert.equal(snapPlayer(game2, 0).resolved, 1);
});

test('tick 健壮性：非法 dt 不推进时间；snapshot 与 events 清晰', () => {
  const game = makeGame();
  for (const dt of [0, -1, -33, NaN, Infinity, '33', null, undefined]) game.tick(dt);
  assert.equal(game.snapshot().t, 0);
  game.tick(TICK_MS);
  assert.ok(Math.abs(game.snapshot().t - TICK_MS / 1000) < 1e-3);
  // events() 取走即清空
  const n0 = NOTES[0];
  advanceTo(game, n0.t * 1000 + 5);
  sendHit(game, 0, n0, 0);
  assert.equal(game.events().length, 1);
  assert.equal(game.events().length, 0);
});

// ===========================================================================
// 3. 整局流程：曲终结算、统计、胜负
// ===========================================================================
test('整局自动演奏：P1 全 PERFECT、P2 不按键 → 80s 曲终、P1 胜、统计与结算格式正确', () => {
  const game = makeGame();
  const finishedAt = autoRun(game, { p1: 'PERFECT', p2: 'MISS' });
  assert.ok(finishedAt != null, '应在曲终结束');
  assert.ok(Math.abs(finishedAt - chart.duration * 1000) <= TICK_MS + 1, `应在 ${chart.duration}s 结束，实际 ${finishedAt}ms`);

  const result = game.result();
  assert.ok(result, 'result() 应返回结果');
  assert.equal(result.winner, 0);
  assert.equal(result.reason, 'finished');
  const { stats } = result;
  assert.equal(stats.p1.perfect, NOTES.length);
  assert.equal(stats.p1.great, 0);
  assert.equal(stats.p1.good, 0);
  assert.equal(stats.p1.miss, 0);
  assert.equal(stats.p1.maxCombo, NOTES.length);
  assert.equal(stats.p1.accuracy, 100);
  assert.equal(stats.p1.totalNotes, NOTES.length);
  assert.equal(stats.p1.score, expectedAllScore(NOTES, 'PERFECT'));
  assert.equal(stats.p2.score, 0);
  assert.equal(stats.p2.perfect, 0);
  assert.equal(stats.p2.miss, NOTES.length);
  assert.equal(stats.p2.accuracy, 0);
  assert.equal(stats.p2.maxCombo, 0);

  // 结算层统一口径：summary + rows
  assert.equal(typeof stats.summary, 'string');
  assert.match(stats.summary, /^\d[\d,]* : \d[\d,]*$/);
  assert.ok(Array.isArray(stats.rows) && stats.rows.length >= 6);
  const labels = stats.rows.map((r) => r.label);
  for (const want of ['分数', '准确率', '最大连击', 'PERFECT', 'GREAT', 'GOOD', 'MISS']) {
    assert.ok(labels.includes(want), `rows 缺少 ${want}`);
  }
  for (const row of stats.rows) {
    assert.equal(typeof row.label, 'string');
    assert.equal(typeof row.p1, 'string');
    assert.equal(typeof row.p2, 'string');
  }
  const scoreRow = stats.rows.find((r) => r.label === '分数');
  assert.equal(scoreRow.p1, stats.p1.score.toLocaleString('en-US'));
  assert.equal(scoreRow.p2, '0');
  assert.equal(stats.rows.find((r) => r.label === '准确率').p1, '100.0%');
  assert.equal(stats.rows.find((r) => r.label === '准确率').p2, '0.0%');

  // 额外结构化字段
  assert.equal(stats.noteCount, NOTES.length);
  assert.equal(stats.song, chart.title);
  assert.equal(stats.finalChorusMult, 1.5);
  assert.ok(stats.counts.p1.perfect === NOTES.length);
  // 结果可 JSON 序列化
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);

  // 结束后的输入/tick 均无效
  const before = JSON.stringify(game.snapshot());
  game.tick(TICK_MS);
  game.input(0, { type: 'hit', noteId: 0, lane: NOTES[0].lane, judgment: 'PERFECT', deltaMs: 0 });
  assert.equal(JSON.stringify(game.snapshot()), before);

  // 事件流：包含 finalChorus 与 finish
  // 注意：autoRun 中事件从未被取走，这里一次性取出
  const events = game.events();
  assert.ok(events.some((e) => e.type === 'finalChorus'));
  const finishEvt = events.find((e) => e.type === 'finish');
  assert.ok(finishEvt);
  assert.equal(finishEvt.winner, 0);
});

test('tick 漂移容错：墙钟（startAt 锚定）比累计 dt 快时，仍按真实 80s 结算且晚段命中不被误拒', () => {
  // 模拟 roomManager 的 setTimeout 循环漂移：tick 只累计 33.3ms，但真实墙钟每 tick 走 46ms。
  // 歌曲在客户端是按 startAt 的真实时间播放的，服务端必须按真实时间判定/结算。
  const START = 1700000000000;
  let fakeNow = START;
  const game = plugin.create({
    players: [{ slot: 0, name: '阿桃' }, { slot: 1, name: '汽水' }],
    startAt: START,
    now: () => fakeNow,
    rng: () => 0.5,
    pickMs: 0,
    countdownMs: 0,
  });
  const sent = new Set();
  let finishedAt = null;
  for (let i = 0; i < 4000; i += 1) {
    game.tick(TICK_MS); // 累计时间只走 33.3ms
    fakeNow += 46; // 真实时间走 46ms
    const realMs = fakeNow - START;
    for (const n of NOTES) {
      if (!sent.has(n.id) && realMs >= n.t * 1000) {
        sent.add(n.id);
        sendHit(game, 0, n, 0);
      }
    }
    if (game.result()) {
      finishedAt = realMs;
      break;
    }
  }
  assert.ok(finishedAt != null, '应能在墙钟 80s 附近结束');
  // 服务端只能在 tick 边界结束：允许最多约一个慢 tick（46ms）+ 计时间隔
  assert.ok(finishedAt >= 80000 && finishedAt <= 80000 + 100, `应按真实 80s 结束（允许一个 tick 的粒度），实际 ${finishedAt}ms`);
  const { stats, winner } = game.result();
  assert.equal(winner, 0);
  assert.equal(stats.p1.perfect, NOTES.length, '晚段命中不应被 early gate 误拒');
  assert.equal(stats.p1.score, expectedAllScore(NOTES, 'PERFECT'));
  assert.equal(stats.p2.miss, NOTES.length);
});

test('全 PERFECT 总分与逐 note 公式一致；最终副歌 1.5× 倍率生效', () => {
  const game = makeGame();
  autoRun(game, { p1: 'PERFECT', p2: 'MISS' });
  const result = game.result();
  // 前缀和验证：每颗音符得分 = round(base * comboMult * sectionMult)
  let combo = 0;
  let total = 0;
  let finalSum = 0;
  for (const n of NOTES) {
    combo += 1;
    const pts = noteScore('PERFECT', combo, n.t, chart);
    total += pts;
    if (n.t >= chart.finalChorusStart) finalSum += pts;
  }
  assert.equal(result.stats.p1.score, total);
  assert.ok(finalSum > 0);

  // 直接验证倍率：最终副歌第一颗音符在满连击时的得分 = 1000 * 1.5 * 1.5 = 2250
  const firstFinal = NOTES.find((n) => n.t >= chart.finalChorusStart);
  assert.ok(firstFinal);
  assert.equal(noteScore('PERFECT', 100, firstFinal.t, chart), 2250);
  assert.equal(noteScore('PERFECT', 100, firstFinal.t - 1, chart), 1500);
  assert.equal(noteScore('GREAT', 100, firstFinal.t, chart), Math.round(700 * 1.5 * 1.5));
  assert.equal(noteScore('GOOD', 1, firstFinal.t, chart), Math.round(400 * 1.005 * 1.5));
  assert.equal(noteScore('MISS', 100, firstFinal.t, chart), 0);
  // 连击封顶 100（1.5×）
  assert.equal(noteScore('PERFECT', 100, 10, chart), noteScore('PERFECT', 400, 10, chart));
});

test('P2 全 GREAT、P1 全 PERFECT：P1 胜，P2 准确率 70.0%，GREAT/PEFECT 统计正确', () => {
  const game = makeGame();
  autoRun(game, { p1: 'PERFECT', p2: 'GREAT' });
  const { stats, winner } = game.result();
  assert.equal(winner, 0);
  assert.equal(stats.p2.great, NOTES.length);
  assert.equal(stats.p2.perfect, 0);
  assert.equal(stats.p2.accuracy, 70);
  assert.equal(stats.p2.score, expectedAllScore(NOTES, 'GREAT'));
  assert.equal(stats.p1.score, expectedAllScore(NOTES, 'PERFECT'));
  assert.ok(stats.p1.score > stats.p2.score);
});

test('双方完全相同的表现 → 平局（winner=null），统计一致', () => {
  const game = makeGame();
  autoRun(game, { p1: 'GREAT', p2: 'GREAT' });
  const { winner, stats } = game.result();
  assert.equal(winner, null);
  assert.equal(stats.p1.score, stats.p2.score);
  assert.equal(stats.p1.accuracy, stats.p2.accuracy);
  assert.equal(stats.p1.maxCombo, stats.p2.maxCombo);
  assert.equal(stats.p1.miss, 0);
});

test('双方都不按键：全场 MISS、0 分、0% 准确率、平局，但能正常曲终结算', () => {
  const game = makeGame();
  const finishedAt = autoRun(game, { p1: 'MISS', p2: 'MISS' });
  assert.ok(finishedAt != null);
  const { winner, stats } = game.result();
  assert.equal(winner, null);
  assert.equal(stats.p1.score, 0);
  assert.equal(stats.p2.score, 0);
  assert.equal(stats.p1.miss, NOTES.length);
  assert.equal(stats.p2.miss, NOTES.length);
  assert.equal(stats.p1.accuracy, 0);
  assert.equal(stats.p1.maxCombo, 0);
  assert.equal(stats.summary, '0 : 0');
  assert.ok(stats.rows.every((r) => typeof r.p1 === 'string' && typeof r.p2 === 'string'));
});

test('平局判定规则（纯函数）：分数 → 准确率（加权分）→ PERFECT 数 → 平局', () => {
  assert.equal(decideWinner({ score: 10, weighted: 10, perfect: 1 }, { score: 9, weighted: 20, perfect: 3 }), 0);
  assert.equal(decideWinner({ score: 9, weighted: 20, perfect: 3 }, { score: 10, weighted: 10, perfect: 1 }), 1);
  // 同分比准确率：加权分高者胜
  assert.equal(decideWinner({ score: 100, weighted: 9, perfect: 2 }, { score: 100, weighted: 10, perfect: 0 }), 1);
  assert.equal(decideWinner({ score: 100, weighted: 10, perfect: 0 }, { score: 100, weighted: 9, perfect: 2 }), 0);
  // 同分同准确率比 PERFECT 数
  assert.equal(decideWinner({ score: 100, weighted: 10, perfect: 3 }, { score: 100, weighted: 10, perfect: 2 }), 0);
  assert.equal(decideWinner({ score: 100, weighted: 10, perfect: 2 }, { score: 100, weighted: 10, perfect: 3 }), 1);
  // 全同 → 平局
  assert.equal(decideWinner({ score: 100, weighted: 10, perfect: 2 }, { score: 100, weighted: 10, perfect: 2 }), null);
  assert.equal(decideWinner(null, { score: 1 }), null);
});

test('单侧中途停手：P2 先拿两颗 GREAT 后停止 → 剩余自动 MISS，P1 全 PERFECT 仍胜', () => {
  const game = makeGame();
  const [n0, n1] = NOTES;
  // 前两颗：P1 PERFECT、P2 GREAT；P2 之后不再按键
  advanceTo(game, n0.t * 1000 + 10);
  sendHit(game, 0, n0, 0);
  sendHit(game, 1, n0, 50);
  advanceTo(game, n1.t * 1000 + 10);
  sendHit(game, 0, n1, 0);
  sendHit(game, 1, n1, 50);
  const prelim = snapPlayer(game, 1);
  assert.equal(prelim.great, 2);
  assert.equal(prelim.score, noteScore('GREAT', 1, n0.t, chart) + noteScore('GREAT', 2, n1.t, chart));
  // 之后 P1 全 PERFECT（autoRun 从当前时钟继续），P2 不再按键
  const finishedAt = autoRun(game, { p1: 'PERFECT', p2: 'MISS' });
  assert.ok(finishedAt != null);
  const { winner, stats } = game.result();
  assert.equal(winner, 0);
  assert.equal(stats.p1.perfect, NOTES.length);
  assert.equal(stats.p1.score, expectedAllScore(NOTES, 'PERFECT'));
  assert.equal(stats.p2.great, 2);
  assert.equal(stats.p2.miss, NOTES.length - 2);
  assert.equal(stats.p2.score, prelim.score);
  assert.equal(stats.p2.resolved, NOTES.length);
});

test('谱面/服务端路径一致，且注册表能发现本机台', async () => {
  const { loadGames } = await import('../server/games/registry.js');
  const games = await loadGames({ logger: { warn() {}, error() {} } });
  const def = games.get('beat-duel');
  assert.ok(def, 'registry 应发现 beat-duel');
  assert.equal(def.id, 'beat-duel');
  assert.equal(def.tickRate, 30);
  assert.equal(typeof def.create, 'function');
  // 注册表加载的插件创建实例也能工作
  const game = def.create({ players: [{ slot: 0, name: 'A' }, { slot: 1, name: 'B' }], startAt: 0, now: () => 0, pickMs: 0, countdownMs: 0 });
  game.tick(TICK_MS);
  assert.ok(game.snapshot().totalNotes === NOTES.length);
});

// ===========================================================================
// 4. Season 2：曲库 / 选曲阶段
// ===========================================================================
test('S2 曲库清单 songs.json：两首原创曲、默认第一首、BPM/时长/文件自洽', () => {
  assert.equal(path.resolve(SONGS_FILE), path.resolve(SONGS_PUBLIC));
  assert.deepEqual(SONG_IDS, ['heartbeat', 'neon-pulse']);
  assert.equal(manifest.defaultSong, 'heartbeat');
  assert.equal(manifest.pickMs, PICK_MS);
  assert.equal(manifest.countdownMs, COUNTDOWN_MS);
  assert.ok(PICK_MS >= 5000, '选曲窗口应 >= 5s（给两人看卡片/商量）');
  assert.equal(manifest.fever.durationMs, 8000);
  assert.equal(manifest.fever.mult, 1.5);
  const s1 = manifest.songs.find((s) => s.id === 'heartbeat');
  const s2 = manifest.songs.find((s) => s.id === 'neon-pulse');
  assert.ok(s1 && s2, '两首曲目都在清单里');
  assert.equal(s1.bpm, 126);
  assert.equal(s2.bpm, 152);
  assert.ok(Math.abs(s2.bpm - s1.bpm) >= 20, '两首 BPM 明显不同');
  assert.ok(s2.duration >= 65 && s2.duration <= 85, `第二首时长 ${s2.duration}s 应在 65–85s`);
  assert.ok(s2.duration < s1.duration, '第二首应更紧凑');
  assert.notEqual(s2.difficulty, s1.difficulty, '两首难度标签不同');
  for (const s of manifest.songs) {
    assert.ok(fs.existsSync(path.join(ASSET_DIR, s.chart)), `${s.chart} 应存在`);
    assert.ok(fs.existsSync(path.join(ASSET_DIR, s.audio)), `${s.audio} 应存在`);
    assert.ok(s.noteCount >= 120, `${s.id} noteCount 应 >= 120`);
    assert.ok(s.doubleCount >= 16, `${s.id} doubleCount 应 >= 16`);
    assert.ok(s.title && s.titleZh && s.difficulty && s.difficultyEn);
  }
  assert.equal(s1.holdCount, 0, '第一首（旧谱）不应被改动：仍无 Hold');
  assert.ok(s2.holdCount >= 12, '第二首至少 12 个 Hold');
  assert.ok(s2.noteCount > s1.noteCount, '第二首更密（进阶）');
  const total = fs.statSync(SONG_PUBLIC).size + fs.statSync(SONG2_PUBLIC).size;
  assert.ok(total <= 30 * 1024 * 1024, `两首 WAV 合计 ${(total / 1048576).toFixed(1)} MiB 应 ≤ 30MiB`);
  // 服务端 loadSongs 与文件一致
  const loaded = loadSongs();
  assert.deepEqual(loaded.songs.map((s) => s.id), ['heartbeat', 'neon-pulse']);
  assert.equal(loaded.defaultSong, 'heartbeat');
});

test('S2 第二首 WAV：44.1k/16-bit/stereo、65–85s、≤15MB、无削波、峰值达标', () => {
  assert.ok(fs.existsSync(SONG2_PUBLIC), 'song-neon-pulse.wav 应存在');
  const size = fs.statSync(SONG2_PUBLIC).size;
  assert.ok(size <= 15 * 1024 * 1024, `song2 过大: ${size}`);
  const buf = fs.readFileSync(SONG2_PUBLIC);
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
  assert.equal(buf.readUInt16LE(20), 1, 'PCM');
  assert.equal(buf.readUInt16LE(22), 2, 'stereo');
  assert.equal(buf.readUInt32LE(24), 44100, '44.1kHz');
  assert.equal(buf.readUInt16LE(34), 16, '16-bit');
  let off = 12;
  let dataBytes = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    if (id === 'data') {
      dataBytes = len;
      break;
    }
    off += 8 + len + (len % 2);
  }
  assert.ok(dataBytes > 0);
  const duration = dataBytes / (44100 * 2 * 2);
  assert.ok(duration >= 65 && duration <= 85, `第二首时长 ${duration}s 不在 65–85s`);
  assert.ok(Math.abs(duration - chart2.duration) < 0.01, 'WAV 时长与谱面 duration 对齐');
  assert.ok(Math.abs(duration - manifest.songs[1].duration) < 0.01, 'WAV 时长与清单 duration 对齐');
  const dataStart = buf.indexOf(Buffer.from('data')) + 8;
  const pcm = new Int16Array(buf.buffer, buf.byteOffset + dataStart, dataBytes / 2);
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const v = Math.abs(pcm[i]);
    if (v > peak) peak = v;
    if (v >= 32767) clipped += 1;
  }
  const peakDb = 20 * Math.log10(peak / 32768);
  assert.ok(peakDb <= -0.5, `峰值过高 ${peakDb.toFixed(2)} dBFS`);
  assert.ok(peakDb >= -3.0, `峰值过低 ${peakDb.toFixed(2)} dBFS`);
  assert.equal(clipped, 0, '不应有 int16 削波样本');
});

test('S2 第二首谱面：152 BPM、180–280 notes、≥12 Hold、≥16 双押、最终副歌最密', () => {
  assert.equal(chart2.id, 'beat-duel');
  assert.equal(chart2.songId, 'neon-pulse');
  assert.equal(chart2.bpm, 152);
  assert.equal(chart2.lanes, 4);
  assert.ok(chart2.duration >= 65 && chart2.duration <= 85);
  assert.equal(chart2.finalChorusMult, 1.5);
  assert.ok(chart2.notes.length >= 180 && chart2.notes.length <= 280, `notes=${chart2.notes.length}`);
  assert.equal(chart2.stats.noteCount, chart2.notes.length);
  assert.equal(chart2.stats.holdCount, HOLDS2.length);
  assert.ok(HOLDS2.length >= 12, `holds=${HOLDS2.length}`);

  // 结构与旧谱一致：无坏数据、Hold 安全间距（validateChart 会校验）
  assert.equal(chart2.leadIn, chart2.firstNote);
  assert.ok(NOTES2[0].t >= 2.0 && NOTES2[0].t <= 3.0, `第一颗 ${NOTES2[0].t}s 应在 2–3s`);
  const step = 60 / chart2.bpm / 4;
  const ids = new Set();
  const slotKeys = new Set();
  let prev = -Infinity;
  for (const n of chart2.notes) {
    assert.ok(Number.isInteger(n.id) && !ids.has(n.id));
    ids.add(n.id);
    assert.ok(n.lane >= 0 && n.lane <= 3);
    assert.ok(n.t >= prev - 1e-9, '时间递增');
    prev = n.t;
    const q = n.t / step;
    assert.ok(Math.abs(q - Math.round(q)) < 2e-3, `t=${n.t} 应在 16 分网格上`);
    const key = `${Math.round(n.t * 1000)}:${n.lane}`;
    assert.ok(!slotKeys.has(key), `同刻同轨重复 ${key}`);
    slotKeys.add(key);
    assert.ok(n.t < chart2.duration);
    if (n.hold) {
      assert.ok(n.dur >= 0.25 && n.dur <= 0.9, `hold dur ${n.dur} 应在 0.25–0.9s`);
      assert.ok(n.t + n.dur < chart2.duration - 0.5, 'hold 尾端不应贴近曲终');
    } else {
      assert.equal(n.dur, undefined, '非 Hold 不应带 dur');
    }
  }
  // Hold 同轨不重叠 + 头前/尾后安全间距
  for (const lane of [0, 1, 2, 3]) {
    const arr = NOTES2.filter((n) => n.lane === lane).sort((a, b) => a.t - b.t);
    for (let i = 0; i < arr.length; i += 1) {
      const n = arr[i];
      if (!n.hold) continue;
      const end = n.t + n.dur;
      if (i > 0) assert.ok(n.t - arr[i - 1].t >= step * 0.9 - 1e-6, `lane ${lane} hold 前间距`);
      if (i + 1 < arr.length) assert.ok(arr[i + 1].t - end >= step * 2 - 1e-6, `lane ${lane} hold 后间距`);
    }
  }

  // 双押（同一时刻 2 颗、不同轨）≥ 16，且无三押
  const cnt = new Map();
  for (const n of NOTES2) cnt.set(n.t, (cnt.get(n.t) || 0) + 1);
  const doubles = [...cnt.entries()].filter(([, c]) => c >= 2);
  assert.ok([...cnt.values()].every((c) => c <= 2), '不允许三押以上');
  assert.ok(doubles.length >= 16, `双押 ${doubles.length} 应 >= 16`);
  assert.equal(chart2.stats.doubleCount, doubles.length);

  // 段落：最终副歌最密、Hold 分布合理
  const countIn = (sec) => NOTES2.filter((n) => n.t >= sec.start && n.t < sec.end).length;
  const byName = Object.fromEntries(chart2.sections.map((s) => [s.name, s]));
  for (const want of ['intro', 'verse', 'build', 'chorus', 'break', 'build2', 'finalChorus', 'outro']) {
    assert.ok(byName[want], `缺少段落 ${want}`);
  }
  const finalSec = byName.finalChorus;
  const holdsIn = (sec) => HOLDS2.filter((n) => n.t >= sec.start && n.t < sec.end).length;
  assert.ok(countIn(finalSec) >= 60, `最终副歌 notes ${countIn(finalSec)} 应 >= 60`);
  assert.ok(holdsIn(finalSec) >= 4, `最终副歌 Hold ${holdsIn(finalSec)} 应 >= 4`);
  assert.ok(holdsIn(byName.verse) >= 3, '主歌应有 Hold');
  assert.ok(holdsIn(byName.break) >= 2, '间奏应有 Hold');
  assert.ok(countIn(finalSec) > countIn(byName.break) * 2, '最终副歌明显比间奏密');
  assert.ok(countIn(byName.chorus) > countIn(byName.break) * 2, '副歌明显比间奏密');

  // validateChart 接受新谱；坏 Hold 会被拒绝
  assert.doesNotThrow(() => validateChart(JSON.parse(JSON.stringify(chart2))));
  const badHold = JSON.parse(JSON.stringify(chart2));
  const h = badHold.notes.find((n) => n.hold);
  h.dur = 0.05;
  assert.throws(() => validateChart(badHold), /hold\.dur/);
  const badOverlap = JSON.parse(JSON.stringify(chart2));
  const hold = badOverlap.notes.find((n) => n.hold);
  // 在同轨 hold 头之后 0.05s 插一个音符 → 违反间距/重复检查
  badOverlap.notes.push({ id: 99999, t: hold.t + 0.05, lane: hold.lane, section: 'verse' });
  badOverlap.notes.sort((a, b) => a.t - b.t || a.lane - b.lane);
  assert.throws(() => validateChart(badOverlap));
});

test('S2 选曲阶段：初始 pick 快照、选曲校验、双方一致才切换、超时/默认规则', () => {
  const game = makeGameS2();
  const s0 = game.snapshot();
  assert.equal(s0.phase, 'pick');
  assert.equal(s0.song, null);
  assert.deepEqual(s0.picked, [null, null]);
  assert.equal(s0.totalNotes, 0);
  assert.equal(s0.musicStartAt, PICK_MS + COUNTDOWN_MS);
  assert.ok(s0.pickRemainingMs > 2900, `pickRemainingMs=${s0.pickRemainingMs}`);
  assert.equal(s0.musicStartInMs, PICK_MS + COUNTDOWN_MS);

  // 非法选曲忽略
  sendPick(game, 0, 'not-a-song');
  sendPick(game, 1, 42);
  game.input(0, { type: 'pick' });
  assert.deepEqual(game.snapshot().picked, [null, null]);
  assert.deepEqual(game.events(), []);

  // 合法选曲 + 改选（窗口内可反复改）
  sendPick(game, 0, 'neon-pulse');
  assert.equal(game.snapshot().picked[0], 'neon-pulse');
  sendPick(game, 0, 'heartbeat');
  assert.equal(game.snapshot().picked[0], 'heartbeat');
  sendPick(game, 1, 'neon-pulse');
  assert.equal(game.snapshot().picked[1], 'neon-pulse');
  let ev = game.events();
  assert.ok(ev.some((e) => e.type === 'pick' && e.by === 0 && e.song === 'heartbeat'));
  assert.ok(ev.some((e) => e.type === 'pick' && e.by === 1 && e.song === 'neon-pulse'));

  // 窗口结束前仍是 pick；到 3s 结算：两人选的不一致 → 默认曲目
  let guard = 0;
  while (game.snapshot().phase === 'pick' && guard < 200) {
    game.tick(TICK_MS);
    guard += 1;
  }
  const sR = game.snapshot();
  assert.equal(sR.phase, 'ready');
  assert.equal(sR.song, 'heartbeat');
  assert.equal(sR.totalNotes, NOTES.length);
  assert.equal(sR.picked[0], 'heartbeat');
  assert.equal(sR.picked[1], 'neon-pulse');
  assert.equal(sR.pickRemainingMs, 0);
  assert.ok(sR.t < 0 && sR.t > -2.1, `READY 阶段 t=${sR.t}`);
  ev = game.events();
  const songEvt = ev.find((e) => e.type === 'song');
  assert.ok(songEvt, '应广播 song 事件');
  assert.equal(songEvt.song, 'heartbeat');
  assert.equal(songEvt.musicStartAt, PICK_MS + COUNTDOWN_MS);
  // 结算后再改选无效
  sendPick(game, 0, 'neon-pulse');
  assert.equal(game.snapshot().picked[0], 'heartbeat');
  assert.equal(game.snapshot().song, 'heartbeat');
  // READY 阶段不能命中
  advanceSongTo(game, -1000);
  sendHit(game, 0, NOTES[0], 0);
  assert.equal(snapPlayer(game, 0).score, 0);
  // 到音乐起点进入 playing
  advanceSongTo(game, 5);
  const sP = game.snapshot();
  assert.equal(sP.phase, 'playing');
  assert.ok(sP.t >= 0);
  // 音乐开始后第一颗可命中（默认曲目 = 第一首的谱）
  advanceSongTo(game, NOTES[0].t * 1000 + 5);
  sendHit(game, 0, NOTES[0], 0);
  assert.equal(snapPlayer(game, 0).perfect, 1);
});

test('S2 选曲规则：双方都选 Neon Pulse 才切换；只一人选/各选不同/都不选 → 默认第一首', () => {
  const resolveWith = (p0, p1) => {
    const g = makeGameS2();
    if (p0) sendPick(g, 0, p0);
    if (p1) sendPick(g, 1, p1);
    let guard = 0;
    while (g.snapshot().phase === 'pick' && guard < 200) {
      g.tick(TICK_MS);
      guard += 1;
    }
    return g.snapshot();
  };
  // 都选 Neon Pulse → 切换
  let s = resolveWith('neon-pulse', 'neon-pulse');
  assert.equal(s.song, 'neon-pulse');
  assert.equal(s.totalNotes, NOTES2.length);
  assert.equal(s.duration, chart2.duration);
  assert.equal(s.bpm, 152);
  // 只有 P1 选 Neon → 默认
  assert.equal(resolveWith('neon-pulse', null).song, 'heartbeat');
  // 只有 P2 选 Neon → 默认（P1 未确认）
  assert.equal(resolveWith(null, 'neon-pulse').song, 'heartbeat');
  // 各选不同 → 默认
  assert.equal(resolveWith('heartbeat', 'neon-pulse').song, 'heartbeat');
  assert.equal(resolveWith('neon-pulse', 'heartbeat').song, 'heartbeat');
  // 都选第一首 → 第一首
  assert.equal(resolveWith('heartbeat', 'heartbeat').song, 'heartbeat');
  // 都不选 → 默认
  assert.equal(resolveWith(null, null).song, 'heartbeat');
  // 窗口关闭后的选曲无效
  const g = makeGameS2();
  let guard = 0;
  while (g.snapshot().phase === 'pick' && guard < 200) {
    g.tick(TICK_MS);
    guard += 1;
  }
  assert.equal(g.snapshot().song, 'heartbeat');
  sendPick(g, 0, 'neon-pulse');
  sendPick(g, 1, 'neon-pulse');
  assert.equal(g.snapshot().song, 'heartbeat');
  assert.deepEqual(g.snapshot().picked, [null, null]);
});

test('S2 选曲后完整一局（Neon Pulse / 含 Hold）：P1 全 PERFECT、P2 全 MISS → 结算统计正确', () => {
  const game = makeGameS2();
  sendPick(game, 0, 'neon-pulse');
  sendPick(game, 1, 'neon-pulse');
  const finishedAt = autoRunChart(game, chart2, { p1: 'PERFECT', p2: 'MISS' });
  assert.ok(finishedAt != null, '应在曲终结束');
  assert.ok(Math.abs(finishedAt - chart2.duration * 1000) <= 40, `应按歌曲时长结算，实际 ${finishedAt}ms`);
  const result = game.result();
  assert.equal(result.winner, 0);
  assert.equal(result.reason, 'finished');
  const { stats } = result;
  assert.equal(stats.songId, 'neon-pulse');
  assert.equal(stats.song, 'Neon Pulse');
  assert.equal(stats.songTitleZh, '霓虹脉冲');
  assert.equal(stats.difficulty, '进阶');
  assert.equal(stats.difficultyEn, 'EXPERT');
  assert.equal(stats.bpm, 152);
  assert.equal(stats.noteCount, NOTES2.length);
  assert.equal(stats.holdCount, HOLDS2.length);
  assert.equal(stats.p1.perfect, NOTES2.length);
  assert.equal(stats.p1.miss, 0);
  assert.equal(stats.p1.accuracy, 100);
  assert.equal(stats.p1.maxCombo, NOTES2.length);
  assert.equal(stats.p1.holdCompletions, HOLDS2.length);
  assert.equal(stats.p1.holdBreaks, 0);
  assert.ok(stats.p1.holdBonus > 0, '应有长按尾段加分');
  assert.equal(stats.p1.feverCount, 0, '未触发 FEVER');
  assert.equal(stats.p1.feverBonus, 0);
  assert.equal(stats.p2.miss, NOTES2.length);
  assert.equal(stats.p2.score, 0);
  assert.equal(stats.p2.holdCompletions, 0);
  assert.equal(stats.p2.accuracy, 0);
  assert.equal(stats.p1.resolved, NOTES2.length);

  // 结算行：旧 7 行仍在 + 新增 Season 2 行
  const labels = stats.rows.map((r) => r.label);
  for (const want of ['分数', '准确率', '最大连击', 'PERFECT', 'GREAT', 'GOOD', 'MISS', 'FEVER 触发', '长按成功', '长按中断', '曲目']) {
    assert.ok(labels.includes(want), `rows 缺少 ${want}`);
  }
  for (const row of stats.rows) {
    assert.equal(typeof row.p1, 'string');
    assert.equal(typeof row.p2, 'string');
  }
  const songRow = stats.rows.find((r) => r.label === '曲目');
  assert.ok(songRow.p1.includes('Neon Pulse') && songRow.p1.includes('进阶'), '曲目行应含曲名与难度');
  assert.equal(stats.rows.find((r) => r.label === '长按成功').p1, String(HOLDS2.length));
  assert.equal(stats.rows.find((r) => r.label === '长按中断').p1, '0');
  assert.equal(stats.rows.find((r) => r.label === 'FEVER 触发').p1, '0');
  assert.equal(stats.rows.find((r) => r.label === '准确率').p1, '100.0%');
  assert.equal(stats.rows.find((r) => r.label === '准确率').p2, '0.0%');
  assert.equal(stats.p1.perfect, NOTES2.length);

  // 事件流：hit 事件分数之和 + hold complete 分数之和 == 最终分数
  const events = game.events();
  assert.ok(events.some((e) => e.type === 'song' && e.song === 'neon-pulse'));
  const hitSum = events.filter((e) => e.type === 'hit').reduce((s, e) => s + e.points, 0);
  const holdEvts = events.filter((e) => e.type === 'hold' && e.by === 0);
  assert.equal(holdEvts.length, HOLDS2.length);
  assert.ok(holdEvts.every((e) => e.result === 'complete'));
  const holdSum = holdEvts.reduce((s, e) => s + e.points, 0);
  assert.equal(hitSum + holdSum, stats.p1.score);
  assert.equal(holdSum, stats.p1.holdBonus);
  assert.ok(events.some((e) => e.type === 'hold' && e.result === 'complete' && e.points > 0));
  assert.ok(events.some((e) => e.type === 'finish' && e.winner === 0));
  // 结果可 JSON 序列化
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

// ===========================================================================
// 5. Season 2：Hold 长按（头判 / 尾判 / 提前松开 / 重复 / 自动完成）
// ===========================================================================
function holdGame() {
  const g = makeGameS2();
  sendPick(g, 0, 'neon-pulse');
  sendPick(g, 1, 'neon-pulse');
  return g;
}
/** 推进到某音符时刻并精准命中（用于 Hold 专项测试；更早的未按音符会由服务端记 MISS）。 */
function hitAt(game, slot, note, deltaMs = 0) {
  advanceSongTo(game, note.t * 1000 + 5);
  sendHit(game, slot, note, deltaMs);
}
const H1 = HOLDS2[0];

test('S2 Hold 头判：命中后进入待结算、不得分尾段；尾端 holdEnd → 完成并加尾段分（不改连击/准确率计数）', () => {
  const game = holdGame();
  hitAt(game, 0, H1, 0);
  let p = snapPlayer(game, 0);
  assert.equal(p.perfect, 1);
  assert.equal(p.combo, 1);
  assert.equal(p.score, noteScore('PERFECT', 1, H1.t, chart2));
  assert.equal(p.holdCompletions, 0);
  assert.equal(p.holdBreaks, 0);
  assert.equal(p.miss, NOTES2.filter((n) => n.t < H1.t && n.hold !== true).length, '更早的未按音符应已记 MISS');

  // 未到尾端：先不结算
  advanceSongTo(game, (H1.t + H1.dur) * 1000 - 60);
  p = snapPlayer(game, 0);
  assert.equal(p.holdCompletions, 0, '尾端前不应提前完成');
  // 到尾端后上报 holdEnd（deltaMs≈+10ms，正常松开）
  advanceSongTo(game, (H1.t + H1.dur) * 1000 + 10);
  const beforeScore = p.score;
  game.input(0, { type: 'holdEnd', noteId: H1.id, deltaMs: 10 });
  p = snapPlayer(game, 0);
  const tail = holdTailScore(H1, 1, chart2, 1);
  assert.ok(tail > 0);
  assert.equal(p.holdCompletions, 1);
  assert.equal(p.holdBreaks, 0);
  assert.equal(p.combo, 1, '尾段结算不改变连击');
  assert.equal(p.score, beforeScore + tail, '应加上 Hold 尾段分');
  assert.equal(p.perfect, 1, '尾段不重复计 PERFECT 计数');
  assert.equal(p.miss, NOTES2.filter((n) => n.t < H1.t && n.hold !== true).length, '尾段不改变 MISS 计数');
  const ev = game.events().filter((e) => e.type === 'hold');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].result, 'complete');
  assert.equal(ev[0].noteId, H1.id);
  assert.equal(ev[0].points, tail);
  // 重复 holdEnd 无效
  game.input(0, { type: 'holdEnd', noteId: H1.id, deltaMs: 10 });
  assert.equal(snapPlayer(game, 0).score, p.score);
  assert.equal(game.events().filter((e) => e.type === 'hold').length, 0, '重复 holdEnd 不应再发事件');
});

test('S2 Hold 提前松开：客户端 deltaMs 早于 -150ms → 断连、无尾段分、扣 FEVER 槽、记录 holdBreaks', () => {
  const game = holdGame();
  // 先按顺序命中 Hold 之前的所有音符，让连击/槽有积累
  const before = NOTES2.filter((n) => n.t < H1.t - 1e-6);
  for (const n of before) hitAt(game, 0, n, 0);
  hitAt(game, 0, H1, 0);
  let p = snapPlayer(game, 0);
  assert.equal(p.combo, before.length + 1);
  assert.ok(p.gauge >= 90, `槽应接近满：${p.gauge}`);
  const gaugeBefore = p.gauge;
  const scoreBefore = p.score;
  advanceSongTo(game, (H1.t + H1.dur) * 1000 - 400);
  assert.ok((H1.t + H1.dur) * 1000 - 400 < (H1.t + H1.dur) * 1000 - HOLD_GRACE_MS);
  game.input(0, { type: 'holdEnd', noteId: H1.id, deltaMs: -400 });
  p = snapPlayer(game, 0);
  assert.equal(p.combo, 0, '提前松开应断连');
  assert.equal(p.holdBreaks, 1);
  assert.equal(p.holdCompletions, 0);
  assert.equal(p.score, scoreBefore, '提前松开没有尾段分');
  assert.equal(p.gauge, Math.max(0, Math.round((gaugeBefore - HOLD_BREAK_PENALTY) * 10) / 10), '应扣 FEVER 槽');
  assert.equal(p.perfect, before.length + 1, '头判计数保留');
  const ev = game.events().filter((e) => e.type === 'hold');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].result, 'break');
  assert.equal(ev[0].noteId, H1.id);
  // 之后的命中从 combo=1 重新开始
  const nextAfter = NOTES2.find((n) => n.t > H1.t + H1.dur + 0.1 && n.lane === H1.lane);
  hitAt(game, 0, nextAfter, 0);
  p = snapPlayer(game, 0);
  assert.equal(p.combo, 1, '断连后下一次命中从 1 开始');
});

test('S2 Hold 提前松开（服务端时间兜底）：客户端谎报 deltaMs=0，但到达时间明显早于尾端 → 仍判 BREAK', () => {
  const game = holdGame();
  hitAt(game, 0, H1, 0);
  const endMs = (H1.t + H1.dur) * 1000;
  // 比 "尾端 - (HOLD_GRACE + 网络余量)" 更早：到达时已明显提前
  advanceSongTo(game, endMs - HOLD_GRACE_MS - 400);
  game.input(0, { type: 'holdEnd', noteId: H1.id, deltaMs: 0 });
  const p = snapPlayer(game, 0);
  assert.equal(p.holdBreaks, 1, '服务端按到达时间仍应识别提前松开');
  assert.equal(p.holdCompletions, 0);
  assert.equal(p.combo, 0);
});

test('S2 Hold 宽限内松开：提前 < 150ms 仍算完成；重复/未知/未命中头的 holdEnd 被忽略', () => {
  // 宽限 100ms 内松开 → 完成
  const g1 = holdGame();
  hitAt(g1, 0, H1, 0);
  advanceSongTo(g1, (H1.t + H1.dur) * 1000 - 100);
  g1.input(0, { type: 'holdEnd', noteId: H1.id, deltaMs: -100 });
  assert.equal(snapPlayer(g1, 0).holdCompletions, 1, '宽限内松开应算完成');
  assert.equal(snapPlayer(g1, 0).holdBreaks, 0);
  const ev = g1.events().filter((e) => e.type === 'hold');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].result, 'complete');

  // 未命中头就上报 holdEnd / 未知 noteId / 非 Hold noteId / 类型错误 → 全部忽略
  const g2 = holdGame();
  advanceSongTo(g2, H1.t * 1000 + 10);
  g2.input(0, { type: 'holdEnd', noteId: H1.id, deltaMs: 0 }); // 头未命中
  g2.input(0, { type: 'holdEnd', noteId: 999999, deltaMs: 0 });
  g2.input(0, { type: 'holdEnd', noteId: H1.id, deltaMs: 'x' });
  g2.input(0, { type: 'holdEnd' });
  g2.input(0, { type: 'holdEnd', noteId: H1.id, deltaMs: NaN });
  // 非 Hold 音符
  const tap = NOTES2.find((n) => n.hold !== true);
  g2.input(0, { type: 'holdEnd', noteId: tap.id, deltaMs: 0 });
  const p2 = snapPlayer(g2, 0);
  assert.equal(p2.holdCompletions, 0);
  assert.equal(p2.holdBreaks, 0);
  assert.equal(p2.score, 0);
  assert.equal(g2.events().filter((e) => e.type === 'hold').length, 0);
});

test('S2 Hold 一直按住：尾端后 500ms 未收到 holdEnd → 自动完成；之后补报无效', () => {
  const game = holdGame();
  hitAt(game, 0, H1, 0);
  const endMs = (H1.t + H1.dur) * 1000;
  advanceSongTo(game, endMs + HOLD_AUTO_MS - 80);
  assert.equal(snapPlayer(game, 0).holdCompletions, 0, '未到自动完成阈值');
  advanceSongTo(game, endMs + HOLD_AUTO_MS + 80);
  let p = snapPlayer(game, 0);
  assert.equal(p.holdCompletions, 1, '超时未松开应自动完成');
  assert.equal(p.holdBreaks, 0);
  const ev = game.events().filter((e) => e.type === 'hold');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].result, 'complete');
  const scoreAfterAuto = p.score;
  // 之后再补报 holdEnd 无效
  game.input(0, { type: 'holdEnd', noteId: H1.id, deltaMs: 0 });
  p = snapPlayer(game, 0);
  assert.equal(p.score, scoreAfterAuto);
  assert.equal(p.holdCompletions, 1);
});

test('S2 Hold 漏拍头判：未按下的 Hold 自动 MISS，之后 holdEnd 无效、无尾段分/无断按记录', () => {
  const game = holdGame();
  const endMs = (H1.t + H1.dur) * 1000;
  advanceSongTo(game, H1.t * 1000 + JUDGMENT_MS.GOOD + MISS_GRACE_MS + 80);
  let p = snapPlayer(game, 0);
  assert.ok(p.miss >= 1);
  assert.equal(p.holdCompletions, 0);
  assert.equal(p.holdBreaks, 0);
  game.input(0, { type: 'holdEnd', noteId: H1.id, deltaMs: 0 });
  p = snapPlayer(game, 0);
  assert.equal(p.score, 0);
  assert.equal(p.holdCompletions, 0);
  assert.equal(p.holdBreaks, 0);
  assert.equal(game.events().filter((e) => e.type === 'hold').length, 0);
  // 跨过尾端也不会再产生 hold 事件
  advanceSongTo(game, endMs + 200);
  assert.equal(game.snapshot().players[0].holdCompletions, 0);
});

test('S2 Hold 计分：尾段 = 450 × 连击 × 段落(最终副歌1.5) × FEVER；最终副歌 Hold 头/尾均 1.5×', () => {
  // 纯函数
  assert.equal(holdTailScore({ t: 10, dur: 0.5 }, 1, chart2, 1), Math.round(450 * 1.005));
  assert.equal(holdTailScore({ t: 10, dur: 0.5 }, 100, chart2, 1), Math.round(450 * 1.5));
  assert.equal(holdTailScore({ t: 10, dur: 0.5 }, 400, chart2, 1), Math.round(450 * 1.5), '连击封顶 100');
  assert.equal(holdTailScore({ t: 10, dur: 0.5 }, 100, chart2, 1.5), Math.round(450 * 1.5 * 1.5));
  // 最终副歌中的 Hold（尾端在 finalChorus）
  const fh = HOLDS2.find((n) => n.t + n.dur >= chart2.finalChorusStart && n.t >= chart2.finalChorusStart);
  assert.ok(fh, '应有一个完全位于最终副歌的 Hold');
  assert.ok(fh.t + fh.dur >= chart2.finalChorusStart);
  const game = holdGame();
  hitAt(game, 0, fh, 0);
  // 更早未按音符记 MISS 后 combo 归 0；本次命中 combo=1
  let p = snapPlayer(game, 0);
  assert.equal(p.combo, 1);
  assert.equal(p.score, noteScore('PERFECT', 1, fh.t, chart2), '最终副歌 Hold 头 1.5×');
  assert.equal(p.score, Math.round(1000 * 1.005 * 1.5));
  advanceSongTo(game, (fh.t + fh.dur) * 1000 + 20);
  game.input(0, { type: 'holdEnd', noteId: fh.id, deltaMs: 20 });
  p = snapPlayer(game, 0);
  const tail = holdTailScore(fh, 1, chart2, 1);
  assert.equal(tail, Math.round(450 * 1.005 * 1.5), '最终副歌 Hold 尾 1.5×');
  assert.equal(p.score, noteScore('PERFECT', 1, fh.t, chart2) + tail);
  assert.equal(p.holdCompletions, 1);
});

// ===========================================================================
// 6. Season 2：FEVER 过载
// ===========================================================================
test('S2 FEVER 槽：命中积攒（P+5/G+3/Good+1）、MISS −6、槽未满不能触发', () => {
  // 用旧曲（无 Hold）做确定性槽测试
  const game = makeGame();
  // 19 颗 PERFECT → 95
  for (let i = 0; i < 19; i += 1) {
    advanceSongTo(game, NOTES[i].t * 1000 + 5);
    sendHit(game, 0, NOTES[i], 0);
  }
  let p = snapPlayer(game, 0);
  assert.equal(p.perfect, 19);
  assert.equal(p.gauge, 95);
  assert.equal(p.feverReady, false);
  assert.equal(p.fever, false);
  game.input(0, { type: 'fever' });
  p = snapPlayer(game, 0);
  assert.equal(p.fever, false, '槽未满不能触发');
  assert.equal(p.feverCount, 0);
  assert.equal(snapPlayer(game, 0).gauge, 95);
  // 第 20 颗 PERFECT → 满槽
  advanceSongTo(game, NOTES[19].t * 1000 + 5);
  sendHit(game, 0, NOTES[19], 0);
  p = snapPlayer(game, 0);
  assert.equal(p.gauge, FEVER_MAX);
  assert.equal(p.feverReady, true, '满槽应显示 feverReady');
  assert.equal(p.fever, false, '需要主动触发');

  // GREAT +3 / GOOD +1：新开一局验证
  const g2 = makeGame();
  advanceSongTo(g2, NOTES[0].t * 1000 + 5);
  sendHit(g2, 0, NOTES[0], 60); // GREAT
  assert.equal(snapPlayer(g2, 0).gauge, FEVER_GAIN.GREAT);
  advanceSongTo(g2, NOTES[1].t * 1000 + 5);
  sendHit(g2, 0, NOTES[1], 110); // GOOD
  assert.equal(snapPlayer(g2, 0).gauge, FEVER_GAIN.GREAT + FEVER_GAIN.GOOD);

  // MISS −6（先拿 2 颗 PERFECT=10，再漏一颗 → 4）
  const g3 = makeGame();
  advanceSongTo(g3, NOTES[0].t * 1000 + 5);
  sendHit(g3, 0, NOTES[0], 0);
  advanceSongTo(g3, NOTES[1].t * 1000 + 5);
  sendHit(g3, 0, NOTES[1], 0);
  assert.equal(snapPlayer(g3, 0).gauge, 10);
  advanceSongTo(g3, NOTES[2].t * 1000 + JUDGMENT_MS.GOOD + MISS_GRACE_MS + 30);
  p = snapPlayer(g3, 0);
  assert.ok(p.miss >= 1);
  assert.equal(p.gauge, Math.max(0, 10 + FEVER_GAIN.MISS * p.miss), 'MISS 应按 −6 扣槽（下限 0）');
});

test('S2 FEVER 触发：满槽后 {type:"fever"} → 8s FEVER、槽清空、事件广播；期间再按无效；8s 后结束并重新积攒', () => {
  const game = makeGame();
  for (let i = 0; i < 20; i += 1) {
    advanceSongTo(game, NOTES[i].t * 1000 + 5);
    sendHit(game, 0, NOTES[i], 0);
  }
  let p = snapPlayer(game, 0);
  assert.equal(p.feverReady, true);
  assert.equal(p.fever, false);
  const triggerAt = game.snapshot().t * 1000;
  game.input(0, { type: 'fever' });
  p = snapPlayer(game, 0);
  assert.equal(p.fever, true, '应进入 FEVER');
  assert.equal(p.feverCount, 1);
  assert.equal(p.gauge, 0, '触发后槽清空');
  assert.equal(p.feverReady, false);
  assert.ok(p.feverRemainingMs > 7900 && p.feverRemainingMs <= FEVER_MS, `feverRemainingMs=${p.feverRemainingMs}`);
  let ev = game.events();
  const fev = ev.find((e) => e.type === 'fever');
  assert.ok(fev, '应广播 fever 事件');
  assert.equal(fev.by, 0);
  assert.equal(fev.durationMs, FEVER_MS);
  assert.equal(fev.mult, FEVER_MULT);
  // 期间再按无效
  game.input(0, { type: 'fever' });
  assert.equal(snapPlayer(game, 0).feverCount, 1);
  // FEVER 中命中：分数 ×1.5、feverMult=1.5；且槽不增长
  const n20 = NOTES[20];
  advanceSongTo(game, n20.t * 1000 + 5);
  const beforeScore = snapPlayer(game, 0).score;
  sendHit(game, 0, n20, 0);
  p = snapPlayer(game, 0);
  const comboNow = p.combo;
  assert.equal(p.score - beforeScore, noteScore('PERFECT', comboNow, n20.t, chart, FEVER_MULT), 'FEVER 中命中应 ×1.5');
  assert.equal(p.gauge, 0, 'FEVER 期间不积攒');
  const hitEv = game.events().find((e) => e.type === 'hit' && e.noteId === n20.id);
  assert.ok(hitEv);
  assert.equal(hitEv.feverMult, FEVER_MULT);
  // 8 秒后结束
  advanceSongTo(game, triggerAt + FEVER_MS + 60);
  p = snapPlayer(game, 0);
  assert.equal(p.fever, false, '8s 后 FEVER 应结束');
  assert.equal(p.feverRemainingMs, 0);
  ev = game.events();
  assert.ok(ev.some((e) => e.type === 'fever-end' && e.by === 0), '应广播 fever-end');
  assert.equal(p.feverCount, 1);
  // 结束后重新积攒：在之后命中 20 颗 → 再次满槽并可触发
  const afterFever = NOTES.filter((n) => n.t * 1000 > triggerAt + FEVER_MS + 100 && n.t * 1000 < triggerAt + FEVER_MS + 12000).slice(0, 20);
  assert.ok(afterFever.length >= 20, 'FEVER 结束后应有足够音符');
  for (const n of afterFever) {
    if (snapPlayer(game, 0).feverReady) break;
    advanceSongTo(game, n.t * 1000 + 5);
    sendHit(game, 0, n, 0);
  }
  p = snapPlayer(game, 0);
  assert.equal(p.feverReady, true, '结束后应能重新攒满');
  assert.equal(p.gauge, FEVER_MAX);
  game.input(0, { type: 'fever' });
  p = snapPlayer(game, 0);
  assert.equal(p.fever, true);
  assert.equal(p.feverCount, 2, '可再次触发');
});

test('S2 FEVER 倍率与结算：自动演奏 Neon Pulse 全 PERFECT，开 FEVER 与不开相比 = 准确率/连击相同、分数更高且差额 = feverBonus', () => {
  const run = (fever) => {
    const g = makeGameS2();
    sendPick(g, 0, 'neon-pulse');
    sendPick(g, 1, 'neon-pulse');
    const finished = autoRunChart(g, chart2, { p1: 'PERFECT', p2: 'MISS', p1Fever: fever });
    assert.ok(finished != null);
    return g.result();
  };
  const plain = run(false);
  const fever = run(true);
  assert.equal(plain.stats.p1.feverCount, 0);
  assert.equal(plain.stats.p1.feverBonus, 0);
  assert.ok(fever.stats.p1.feverCount >= 1, `开 FEVER 后应至少触发 1 次，实际 ${fever.stats.p1.feverCount}`);
  assert.ok(fever.stats.p1.feverBonus > 0, '应有 FEVER 加成');
  assert.equal(fever.stats.p1.score - plain.stats.p1.score, fever.stats.p1.feverBonus, '分数差应恰为 FEVER 加成');
  // 判定公平性不受影响
  assert.equal(fever.stats.p1.accuracy, 100);
  assert.equal(fever.stats.p1.perfect, NOTES2.length);
  assert.equal(fever.stats.p1.maxCombo, NOTES2.length);
  assert.equal(fever.stats.p1.holdCompletions, HOLDS2.length);
  assert.equal(fever.stats.p1.miss, 0);
  assert.ok(fever.stats.p1.feverMs > 0 && fever.stats.p1.feverMs <= fever.stats.p1.feverCount * FEVER_MS + 100);
  assert.ok(fever.stats.rows.find((r) => r.label === 'FEVER 触发').p1 !== '0');
  assert.equal(fever.winner, 0);
});

// ===========================================================================
// 7. Season 2：自动打谱 + 旧自动打谱兼容
// ===========================================================================
test('S2 旧曲自动打谱兼容：真实选曲流程（不选曲 → 默认第一首）下 A 全 PERFECT 仍拿满旧公式总分', () => {
  const game = makeGameS2(); // 真实 3s 选曲 + 2s READY；双方都不选
  const finishedAt = autoRunChart(game, chart, { p1: 'PERFECT', p2: 'MISS' });
  assert.ok(finishedAt != null);
  const { winner, stats } = game.result();
  assert.equal(winner, 0);
  assert.equal(stats.songId, 'heartbeat');
  assert.equal(stats.song, chart.title);
  assert.equal(stats.difficulty, '标准');
  assert.equal(stats.p1.score, expectedAllScore(NOTES, 'PERFECT'), '旧曲全 PERFECT 总分应保持旧公式（无 FEVER/无 Hold）');
  assert.equal(stats.p1.accuracy, 100);
  assert.equal(stats.p1.maxCombo, NOTES.length);
  assert.equal(stats.p1.feverCount, 0);
  assert.equal(stats.p1.holdCompletions, 0);
  assert.equal(stats.holdCount, 0);
  const t = game.snapshot().t;
  assert.ok(Math.abs(t * 1000 - chart.duration * 1000) < 100);
});

test('S2 快照体积：选曲/READY/游戏阶段快照均 < 1400 字节且可 JSON 序列化', () => {
  const game = makeGameS2();
  assert.deepEqual(JSON.parse(JSON.stringify(game.snapshot())), game.snapshot());
  assert.ok(JSON.stringify(game.snapshot()).length < 1400, `pick 快照过大: ${JSON.stringify(game.snapshot()).length}`);
  sendPick(game, 0, 'neon-pulse');
  sendPick(game, 1, 'neon-pulse');
  let guard = 0;
  while (game.snapshot().phase === 'pick' && guard < 200) {
    game.tick(TICK_MS);
    guard += 1;
  }
  assert.ok(JSON.stringify(game.snapshot()).length < 1400, `ready 快照过大: ${JSON.stringify(game.snapshot()).length}`);
  advanceSongTo(game, 3000);
  const snap = game.snapshot();
  assert.equal(snap.phase, 'playing');
  assert.ok(JSON.stringify(snap).length < 1400, `playing 快照过大: ${JSON.stringify(snap).length}`);
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
});
