#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
心跳节拍 BEAT DUEL — 资产自检
=============================
检查并打印：
  - song.wav：格式（44.1k / 16-bit / stereo）、时长、大小、峰值、RMS、削波、DC、首尾静音、
              各段落 RMS、频段能量分布、左右声道相关性；
  - chart.json：与 beatgrid 的 BPM/时长/段落一致、音符数 120-180、4 轨、16 分网格、
              时间递增、无重复、双押、开头 2-3s 引导、最终副歌密度与双押、
              与 generate_chart.build() 的结果一致（防止手改漂移）。

用法：
    python scripts/beat-duel/verify_assets.py
退出码 0 = 全部通过；1 = 有不通过项。
"""
from __future__ import annotations

import json
import sys
import wave
from collections import Counter
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from beatgrid import (  # noqa: E402
    BARS, BPM, DURATION, FINAL_CHORUS_MULT, FIRST_NOTE_T, JUDGMENT_MS, LEAD_IN,
    SECTIONS, SR, STEP, section_times,
)
import beatgrid_neon as BG2  # noqa: E402

ROOT = HERE.parents[1]
ASSET_DIR = ROOT / "public" / "audio" / "games" / "beat-duel"
WAV_PATH = ASSET_DIR / "song.wav"
CHART_PATH = ASSET_DIR / "chart.json"
# ---- Season 2 ----
WAV2_PATH = ASSET_DIR / "song-neon-pulse.wav"
CHART2_PATH = ASSET_DIR / "chart-neon-pulse.json"
MANIFEST_PATH = ASSET_DIR / "songs.json"

FAILS = []


def check(cond, msg, detail=""):
    tag = "OK  " if cond else "FAIL"
    if not cond:
        FAILS.append(msg)
    print(f"  [{tag}] {msg}" + (f"  ({detail})" if detail else ""))


def load_wav(path):
    with wave.open(str(path), "rb") as w:
        ch, sw, sr, frames = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
        raw = w.readframes(frames)
    pcm = np.frombuffer(raw, dtype="<i2").astype(np.float64) / 32768.0
    data = pcm.reshape(-1, ch)
    return data, dict(channels=ch, sampwidth=sw, rate=sr, frames=frames, raw=raw)


def db(x):
    return 20.0 * np.log10(max(float(x), 1e-12))


def rms(x):
    x = np.asarray(x, dtype=np.float64)
    return float(np.sqrt(np.mean(x * x)))


def verify_wav():
    print("== song.wav ==")
    check(WAV_PATH.exists(), "song.wav exists", str(WAV_PATH))
    if not WAV_PATH.exists():
        return
    data, info = load_wav(WAV_PATH)
    size = WAV_PATH.stat().st_size
    dur = info["frames"] / info["rate"]
    check(info["channels"] == 2, "stereo", f"channels={info['channels']}")
    check(info["sampwidth"] == 2, "16-bit PCM", f"sampwidth={info['sampwidth']}")
    check(info["rate"] == 44100, "44.1 kHz", f"rate={info['rate']}")
    check(70.0 <= dur <= 95.0, "duration 70-95s", f"{dur:.3f}s")
    check(size <= 15 * 1024 * 1024, "file size <= 15MB", f"{size / 1000000:.2f} MB / {size / 1048576:.2f} MiB")
    check(abs(dur - DURATION) < 0.002, f"duration matches beatgrid ({DURATION:.1f}s)", f"{dur:.4f}s")
    peak = float(np.abs(data).max())
    check(db(peak) <= -0.5, "peak <= -0.5 dBFS (no clipping)", f"{db(peak):.2f} dBFS")
    check(db(peak) >= -3.0, "peak >= -3.0 dBFS (loud enough)", f"{db(peak):.2f} dBFS")
    clipped = int(np.sum(np.abs(data) >= 32767 / 32768))
    check(clipped == 0, "no int16-clipped samples", f"clipped={clipped}")
    r = rms(data)
    check(-19.0 <= db(r) <= -12.0, "overall RMS in -19..-12 dBFS", f"{db(r):.2f} dBFS")
    dc = data.mean(axis=0)
    check(float(np.abs(dc).max()) < 1e-3, "DC offset negligible", f"max={float(np.abs(dc).max()):.2e}")
    # 首尾：开头有声音（不能是半秒静音），结尾淡出到静音
    head = rms(data[: int(0.05 * SR)])
    tail = rms(data[-int(0.15 * SR):])
    check(db(head) > -40, "song starts with audio (no long leading silence)", f"first 50ms RMS={db(head):.1f} dBFS")
    check(db(tail) < -40, "tail fades out", f"last 150ms RMS={db(tail):.1f} dBFS")
    corr = float(np.corrcoef(data[:, 0], data[:, 1])[0, 1])
    check(0.15 < corr < 0.98, "stereo width healthy", f"L/R corr={corr:.2f}")

    # 各段落 RMS / 频段
    mono = data.mean(axis=1)
    bands = [(20, 60), (60, 150), (150, 500), (500, 2000), (2000, 6000), (6000, 16000)]
    print("  section             RMS dBFS |  <60  60-150 150-500 500-2k  2-6k   >6k  (energy %)")
    sec_rms = {}
    for sec in SECTIONS:
        a, b = section_times(sec)
        seg = mono[int(a * SR): int(b * SR)]
        val = db(rms(seg))
        sec_rms[sec["name"]] = val
        S = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
        f = np.fft.rfftfreq(len(seg), 1 / SR)
        tot = S[(f >= 20) & (f < 16000)].sum()
        parts = [100 * S[(f >= lo) & (f < hi)].sum() / tot for lo, hi in bands]
        print(f"  {sec['name']:<18} {val:8.1f}      | " + " ".join(f"{p:5.1f}" for p in parts))
    # 动态：副歌明显大于前奏/间奏/尾声；最终副歌 ≥ 第一次副歌
    check(sec_rms["chorus"] - sec_rms["intro"] >= 3.0, "chorus at least 3 dB louder than intro", f"{sec_rms['chorus'] - sec_rms['intro']:.1f} dB")
    check(sec_rms["finalChorus"] - sec_rms["intro"] >= 3.5, "final chorus at least 3.5 dB louder than intro", f"{sec_rms['finalChorus'] - sec_rms['intro']:.1f} dB")
    check(sec_rms["finalChorus"] >= sec_rms["chorus"] - 0.5, "final chorus >= first chorus (within 0.5 dB)", f"{sec_rms['finalChorus'] - sec_rms['chorus']:+.1f} dB")
    check(sec_rms["chorus"] - sec_rms["break"] >= 1.5, "chorus clearly louder than break", f"{sec_rms['chorus'] - sec_rms['break']:.1f} dB")
    # 高潮段低频/中频都不空
    a, b = section_times(SECTIONS[6])
    seg = mono[int(a * SR): int(b * SR)]
    S = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    f = np.fft.rfftfreq(len(seg), 1 / SR)
    tot = S[(f >= 20) & (f < 16000)].sum()
    low = 100 * S[(f >= 20) & (f < 150)].sum() / tot
    mid = 100 * S[(f >= 500) & (f < 2000)].sum() / tot
    high = 100 * S[(f >= 6000) & (f < 16000)].sum() / tot
    check(25 <= low <= 55, "final chorus low-end 25-55%", f"{low:.1f}%")
    check(15 <= mid <= 40, "final chorus mids 15-40%", f"{mid:.1f}%")
    check(2 <= high <= 18, "final chorus highs 2-18%", f"{high:.1f}%")
    # 尾部 1.4s 内确实在淡出
    last_bar = rms(mono[-int(1.4 * SR): -int(1.0 * SR)])
    last_02 = rms(mono[-int(0.2 * SR):])
    check(db(last_02) < db(last_bar) - 6, "final 1.4s is a fade-out", f"{db(last_bar):.1f} -> {db(last_02):.1f} dBFS")


def verify_chart():
    print("== chart.json ==")
    check(CHART_PATH.exists(), "chart.json exists", str(CHART_PATH))
    if not CHART_PATH.exists():
        return
    chart = json.loads(CHART_PATH.read_text(encoding="utf-8"))
    notes = chart.get("notes", [])
    check(chart.get("id") == "beat-duel", "id == beat-duel")
    check(chart.get("lanes") == 4, "4 lanes", str(chart.get("lanes")))
    check(chart.get("bpm") == BPM, f"bpm == {BPM}", str(chart.get("bpm")))
    check(abs(chart.get("duration", 0) - DURATION) < 1e-6, f"duration == {DURATION:.1f}s", str(chart.get("duration")))
    check(chart.get("judgmentMs") == JUDGMENT_MS, "judgmentMs matches beatgrid", str(chart.get("judgmentMs")))
    check(abs(chart.get("firstNote", 0) - FIRST_NOTE_T) < 0.002, f"first note at {FIRST_NOTE_T:.3f}s", str(chart.get("firstNote")))
    check(abs(chart.get("leadIn", 0) - LEAD_IN) < 0.002, "leadIn matches first note", str(chart.get("leadIn")))
    check(2.0 <= chart.get("leadIn", 0) <= 3.0, "lead-in within 2-3s", str(chart.get("leadIn")))
    check(120 <= len(notes) <= 180, "note count 120-180", str(len(notes)))

    ids = set()
    keys = set()
    prev = -1.0
    bad_lane = bad_time = bad_grid = bad_id = dup = 0
    times = []
    for n in notes:
        nid, t, lane = n.get("id"), n.get("t"), n.get("lane")
        if not isinstance(nid, int) or nid in ids:
            bad_id += 1
        ids.add(nid)
        if lane not in (0, 1, 2, 3):
            bad_lane += 1
        if not isinstance(t, (int, float)) or not (0 <= t < DURATION):
            bad_time += 1
            continue
        if t < prev - 1e-9:
            bad_time += 1
        prev = t
        if abs(t / STEP - round(t / STEP)) > 2e-3:
            bad_grid += 1
        if (round(t, 4), lane) in keys:
            dup += 1
        keys.add((round(t, 4), lane))
        times.append(t)
    check(bad_id == 0, "note ids unique integers", f"bad={bad_id}")
    check(bad_lane == 0, "lanes 0-3", f"bad={bad_lane}")
    check(bad_time == 0, "times sorted & within duration", f"bad={bad_time}")
    check(bad_grid == 0, "all notes on 16th grid", f"bad={bad_grid}")
    check(dup == 0, "no duplicate (t, lane)", f"dup={dup}")
    check(times and abs(times[0] - FIRST_NOTE_T) < 0.002, "first note time matches beatgrid", f"{times[0] if times else None}")
    check(times and times[-1] <= DURATION - 1.5, "last note leaves >=1.5s tail", f"{times[-1] if times else None}")

    cnt = Counter(round(t, 4) for t in times)
    doubles = sorted(t for t, c in cnt.items() if c >= 2)
    check(all(c <= 2 for c in cnt.values()), "no triple notes", f"max={max(cnt.values()) if cnt else 0}")
    check(len(doubles) >= 8, "at least 8 double notes", str(len(doubles)))

    # 段落
    sec_names = [s["name"] for s in chart.get("sections", [])]
    check(sec_names == [s["name"] for s in SECTIONS], "sections match beatgrid", str(sec_names))
    by_sec = {s["name"]: {"notes": 0, "doubles": 0} for s in SECTIONS}
    for s in chart.get("sections", []):
        a, b = s["start"], s["end"]
        ns = [n for n in notes if a <= n["t"] < b]
        ds = sum(1 for t, c in Counter(round(n["t"], 4) for n in ns).items() if c >= 2)
        by_sec[s["name"]] = {"notes": len(ns), "doubles": ds}
    for s in SECTIONS:
        info = by_sec[s["name"]]
        print(f"  {s['name']:<12} notes={info['notes']:3d} doubles={info['doubles']}")
    check(by_sec["finalChorus"]["notes"] >= 30, "final chorus has >= 30 notes", str(by_sec["finalChorus"]["notes"]))
    check(by_sec["finalChorus"]["doubles"] >= 3, "final chorus has >= 3 doubles", str(by_sec["finalChorus"]["doubles"]))
    check(by_sec["chorus"]["notes"] > 2 * by_sec["break"]["notes"], "chorus denser than break (2x)")
    check(by_sec["finalChorus"]["notes"] > 2 * by_sec["break"]["notes"], "final chorus denser than break (2x)")
    check(chart.get("finalChorusStart") == round(SECTIONS[6]["start_bar"] * (4 * 60 / BPM), 4) or abs(chart.get("finalChorusStart", 0) - 32 * (4 * 60 / BPM)) < 0.001, "finalChorusStart matches bar 32", str(chart.get("finalChorusStart")))
    check(chart.get("finalChorusMult") == FINAL_CHORUS_MULT, "finalChorusMult == 1.5", str(chart.get("finalChorusMult")))
    check(len(chart.get("countIn", [])) == 4 and all(c["t"] <= LEAD_IN + 1e-6 for c in chart["countIn"]), "countIn cues before first note")

    # 与生成器一致
    try:
        from generate_chart import build as build_chart
        fresh = build_chart()
        check(fresh == chart, "chart.json == generate_chart.build() (no manual drift)")
    except Exception as exc:  # noqa: BLE001
        check(False, "generator comparison", f"{type(exc).__name__}: {exc}")

    # 相邻不同时刻最小间距（玩法可读性）
    onsets = sorted(set(round(t, 4) for t in times))
    gaps = [round(b - a, 4) for a, b in zip(onsets, onsets[1:])]
    check(min(gaps) >= STEP - 1e-3, "min onset gap >= 16th", f"{min(gaps)}s")


def verify_wav2():
    """Season 2 第二首《Neon Pulse》WAV 自检。"""
    print("== song-neon-pulse.wav (Season 2) ==")
    check(WAV2_PATH.exists(), "song-neon-pulse.wav exists", str(WAV2_PATH))
    if not WAV2_PATH.exists():
        return
    data, info = load_wav(WAV2_PATH)
    size = WAV2_PATH.stat().st_size
    dur = info["frames"] / info["rate"]
    check(info["channels"] == 2, "stereo", f"channels={info['channels']}")
    check(info["sampwidth"] == 2, "16-bit PCM", f"sampwidth={info['sampwidth']}")
    check(info["rate"] == 44100, "44.1 kHz", f"rate={info['rate']}")
    check(65.0 <= dur <= 85.0, "duration 65-85s (brief)", f"{dur:.3f}s")
    check(size <= 15 * 1024 * 1024, "file size <= 15MB", f"{size / 1000000:.2f} MB / {size / 1048576:.2f} MiB")
    check(abs(dur - BG2.DURATION) < 0.002, f"duration matches beatgrid_neon ({BG2.DURATION:.4f}s)", f"{dur:.4f}s")
    peak = float(np.abs(data).max())
    check(db(peak) <= -0.5, "peak <= -0.5 dBFS (no clipping)", f"{db(peak):.2f} dBFS")
    check(db(peak) >= -3.0, "peak >= -3.0 dBFS (loud enough)", f"{db(peak):.2f} dBFS")
    clipped = int(np.sum(np.abs(data) >= 32767 / 32768))
    check(clipped == 0, "no int16-clipped samples", f"clipped={clipped}")
    r = rms(data)
    check(-19.0 <= db(r) <= -12.0, "overall RMS in -19..-12 dBFS", f"{db(r):.2f} dBFS")
    dc = data.mean(axis=0)
    check(float(np.abs(dc).max()) < 1e-3, "DC offset negligible", f"max={float(np.abs(dc).max()):.2e}")
    head = rms(data[: int(0.05 * SR)])
    tail = rms(data[-int(0.15 * SR):])
    check(db(head) > -40, "song starts with audio (no long leading silence)", f"first 50ms RMS={db(head):.1f} dBFS")
    check(db(tail) < -40, "tail fades out", f"last 150ms RMS={db(tail):.1f} dBFS")
    corr = float(np.corrcoef(data[:, 0], data[:, 1])[0, 1])
    check(0.05 < corr < 0.98, "stereo width healthy", f"L/R corr={corr:.2f}")

    mono = data.mean(axis=1)
    bands = [(20, 60), (60, 150), (150, 500), (500, 2000), (2000, 6000), (6000, 16000)]
    print("  section             RMS dBFS |  <60  60-150 150-500 500-2k  2-6k   >6k  (energy %)")
    sec_rms = {}
    for sec in BG2.SECTIONS:
        a, b = BG2.section_times(sec)
        seg = mono[int(a * SR): int(b * SR)]
        val = db(rms(seg))
        sec_rms[sec["name"]] = val
        S = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
        f = np.fft.rfftfreq(len(seg), 1 / SR)
        tot = S[(f >= 20) & (f < 16000)].sum()
        parts = [100 * S[(f >= lo) & (f < hi)].sum() / tot for lo, hi in bands]
        print(f"  {sec['name']:<18} {val:8.1f}      | " + " ".join(f"{p:5.1f}" for p in parts))
    check(sec_rms["chorus"] - sec_rms["intro"] >= 3.0, "chorus at least 3 dB louder than intro", f"{sec_rms['chorus'] - sec_rms['intro']:.1f} dB")
    check(sec_rms["finalChorus"] - sec_rms["intro"] >= 3.5, "final chorus at least 3.5 dB louder than intro", f"{sec_rms['finalChorus'] - sec_rms['intro']:.1f} dB")
    check(sec_rms["finalChorus"] >= sec_rms["chorus"] - 0.5, "final chorus >= first chorus (within 0.5 dB)", f"{sec_rms['finalChorus'] - sec_rms['chorus']:+.1f} dB")
    check(sec_rms["chorus"] - sec_rms["break"] >= 1.0, "chorus clearly louder than break", f"{sec_rms['chorus'] - sec_rms['break']:.1f} dB")
    # 最终副歌频段分布（DnB/hyperpop：低频厚、中频满、高频有但不过刺）
    a, b = BG2.section_times(BG2.SECTIONS[6])
    seg = mono[int(a * SR): int(b * SR)]
    S = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    f = np.fft.rfftfreq(len(seg), 1 / SR)
    tot = S[(f >= 20) & (f < 16000)].sum()
    low = 100 * S[(f >= 20) & (f < 150)].sum() / tot
    mid = 100 * S[(f >= 500) & (f < 2000)].sum() / tot
    high = 100 * S[(f >= 6000) & (f < 16000)].sum() / tot
    check(25 <= low <= 60, "final chorus low-end 25-60%", f"{low:.1f}%")
    check(15 <= mid <= 42, "final chorus mids 15-42%", f"{mid:.1f}%")
    check(2 <= high <= 18, "final chorus highs 2-18%", f"{high:.1f}%")
    # 尾部淡出（末 2.2s 内能量持续下降，收尾干净）
    last_bar = rms(mono[-int(2.2 * SR): -int(1.8 * SR)])
    last_02 = rms(mono[-int(0.2 * SR):])
    check(db(last_02) < db(last_bar) - 3, "final seconds fade out", f"{db(last_bar):.1f} -> {db(last_02):.1f} dBFS")


def verify_chart2():
    """Season 2 第二首《Neon Pulse》谱面自检（含 Hold）。"""
    print("== chart-neon-pulse.json (Season 2) ==")
    check(CHART2_PATH.exists(), "chart-neon-pulse.json exists", str(CHART2_PATH))
    if not CHART2_PATH.exists():
        return
    chart = json.loads(CHART2_PATH.read_text(encoding="utf-8"))
    notes = chart.get("notes", [])
    holds = [n for n in notes if n.get("hold") is True]
    check(chart.get("id") == "beat-duel", "id == beat-duel")
    check(chart.get("songId") == "neon-pulse", "songId == neon-pulse")
    check(chart.get("lanes") == 4, "4 lanes", str(chart.get("lanes")))
    check(chart.get("bpm") == BG2.BPM, f"bpm == {BG2.BPM}", str(chart.get("bpm")))
    check(abs(chart.get("duration", 0) - BG2.DURATION) < 0.002, f"duration matches beatgrid_neon ({BG2.DURATION:.4f}s, chart 4 位小数)", str(chart.get("duration")))
    check(65.0 <= chart.get("duration", 0) <= 85.0, "duration within 65-85s")
    check(chart.get("judgmentMs") == BG2.JUDGMENT_MS, "judgmentMs matches beatgrid_neon", str(chart.get("judgmentMs")))
    check(abs(chart.get("firstNote", 0) - BG2.FIRST_NOTE_T) < 0.002, f"first note at {BG2.FIRST_NOTE_T:.4f}s", str(chart.get("firstNote")))
    check(abs(chart.get("leadIn", 0) - BG2.LEAD_IN) < 0.002, "leadIn matches first note", str(chart.get("leadIn")))
    check(2.0 <= chart.get("leadIn", 0) <= 3.0, "lead-in within 2-3s", str(chart.get("leadIn")))
    check(180 <= len(notes) <= 280, "note count 180-280 (进阶)", str(len(notes)))
    check(len(holds) >= 12, "at least 12 Hold notes", str(len(holds)))
    check(len(holds) == chart.get("stats", {}).get("holdCount"), "stats.holdCount matches", str(chart.get("stats", {}).get("holdCount")))

    ids = set()
    keys = set()
    prev = -1.0
    bad_lane = bad_time = bad_grid = bad_id = dup = bad_hold = 0
    times = []
    for n in notes:
        nid, t, lane = n.get("id"), n.get("t"), n.get("lane")
        if not isinstance(nid, int) or nid in ids:
            bad_id += 1
        ids.add(nid)
        if lane not in (0, 1, 2, 3):
            bad_lane += 1
        if not isinstance(t, (int, float)) or not (0 <= t < BG2.DURATION):
            bad_time += 1
            continue
        if t < prev - 1e-9:
            bad_time += 1
        prev = t
        if abs(t / BG2.STEP - round(t / BG2.STEP)) > 2e-3:
            bad_grid += 1
        if (round(t, 4), lane) in keys:
            dup += 1
        keys.add((round(t, 4), lane))
        times.append(t)
        if n.get("hold") is True:
            dur = n.get("dur")
            if not isinstance(dur, (int, float)) or not (0.25 <= dur <= 0.9) or t + dur > BG2.DURATION - 0.5:
                bad_hold += 1
        elif "dur" in n:
            bad_hold += 1
    check(bad_id == 0, "note ids unique integers", f"bad={bad_id}")
    check(bad_lane == 0, "lanes 0-3", f"bad={bad_lane}")
    check(bad_time == 0, "times sorted & within duration", f"bad={bad_time}")
    check(bad_grid == 0, "all notes on 16th grid", f"bad={bad_grid}")
    check(dup == 0, "no duplicate (t, lane)", f"dup={dup}")
    check(bad_hold == 0, "Hold dur 0.25-0.9s, end before tail, non-Hold has no dur", f"bad={bad_hold}")
    check(times and abs(times[0] - BG2.FIRST_NOTE_T) < 0.002, "first note time matches beatgrid", f"{times[0] if times else None}")
    check(times and times[-1] <= BG2.DURATION - 1.5, "last note leaves >=1.5s tail", f"{times[-1] if times else None}")

    cnt = Counter(round(t, 4) for t in times)
    doubles = sorted(t for t, c in cnt.items() if c >= 2)
    check(all(c <= 2 for c in cnt.values()), "no triple notes", f"max={max(cnt.values()) if cnt else 0}")
    check(len(doubles) >= 16, "at least 16 double notes", str(len(doubles)))
    check(len(doubles) == chart.get("stats", {}).get("doubleCount"), "stats.doubleCount matches", str(chart.get("stats", {}).get("doubleCount")))

    # Hold 同轨：不与其它音符重叠；头前 >=0.9 step、尾后 >=2 step；同轨无重叠
    lane_notes = {0: [], 1: [], 2: [], 3: []}
    for n in notes:
        lane_notes[n["lane"]].append(n)
    bad_gap = bad_overlap = 0
    for lane, arr in lane_notes.items():
        arr.sort(key=lambda n: n["t"])
        for i, n in enumerate(arr):
            end = n["t"] + n.get("dur", 0.0) if n.get("hold") else n["t"]
            for m in arr[i + 1:]:
                if m["t"] < end - 1e-6:
                    bad_overlap += 1
                if m["t"] >= end - 1e-6:
                    break
            if n.get("hold"):
                if i > 0 and n["t"] - arr[i - 1]["t"] < BG2.STEP * 0.9 - 1e-6:
                    bad_gap += 1
                if i + 1 < len(arr) and arr[i + 1]["t"] - end < BG2.STEP * 2 - 1e-6:
                    bad_gap += 1
    check(bad_overlap == 0, "no note overlaps a Hold in the same lane", f"bad={bad_overlap}")
    check(bad_gap == 0, "Hold head >=0.9 step / tail >=2 step safe gap", f"bad={bad_gap}")

    # 段落
    sec_names = [s["name"] for s in chart.get("sections", [])]
    check(sec_names == [s["name"] for s in BG2.SECTIONS], "sections match beatgrid_neon", str(sec_names))
    by_sec = {}
    for s in chart.get("sections", []):
        a, b = s["start"], s["end"]
        ns = [n for n in notes if a <= n["t"] < b]
        hs = [n for n in ns if n.get("hold")]
        ds = sum(1 for t, c in Counter(round(n["t"], 4) for n in ns).items() if c >= 2)
        by_sec[s["name"]] = {"notes": len(ns), "doubles": ds, "holds": len(hs)}
    for s in BG2.SECTIONS:
        info = by_sec[s["name"]]
        print(f"  {s['name']:<12} notes={info['notes']:3d} doubles={info['doubles']:2d} holds={info['holds']:2d}")
    check(by_sec["finalChorus"]["notes"] >= 60, "final chorus has >= 60 notes", str(by_sec["finalChorus"]["notes"]))
    check(by_sec["finalChorus"]["doubles"] >= 8, "final chorus has >= 8 doubles", str(by_sec["finalChorus"]["doubles"]))
    check(by_sec["finalChorus"]["holds"] >= 4, "final chorus has >= 4 Holds", str(by_sec["finalChorus"]["holds"]))
    check(by_sec["verse"]["holds"] >= 3, "verse has >= 3 Holds", str(by_sec["verse"]["holds"]))
    check(by_sec["break"]["holds"] >= 2, "break has >= 2 Holds", str(by_sec["break"]["holds"]))
    check(by_sec["chorus"]["notes"] > 2 * by_sec["break"]["notes"], "chorus denser than break (2x)")
    check(by_sec["finalChorus"]["notes"] > 2 * by_sec["break"]["notes"], "final chorus denser than break (2x)")
    fcs = round(BG2.FINAL_CHORUS_START_BAR * (4 * 60 / BG2.BPM), 4)
    check(abs(chart.get("finalChorusStart", 0) - fcs) < 0.001, f"finalChorusStart matches bar {BG2.FINAL_CHORUS_START_BAR}", str(chart.get("finalChorusStart")))
    check(chart.get("finalChorusMult") == BG2.FINAL_CHORUS_MULT, "finalChorusMult == 1.5", str(chart.get("finalChorusMult")))
    check(len(chart.get("countIn", [])) == 4 and all(c["t"] <= BG2.LEAD_IN + 1e-6 for c in chart["countIn"]), "countIn cues before first note")
    onsets = sorted(set(round(t, 4) for t in times))
    gaps = [round(b - a, 4) for a, b in zip(onsets, onsets[1:])]
    check(min(gaps) >= BG2.STEP - 1e-3, "min onset gap >= 16th", f"{min(gaps)}s")

    # 与生成器一致（防止手改漂移）
    try:
        from generate_chart_neon import build as build_neon
        fresh = build_neon()
        check(fresh == chart, "chart-neon-pulse.json == generate_chart_neon.build() (no manual drift)")
    except Exception as exc:  # noqa: BLE001
        check(False, "generator comparison (neon)", f"{type(exc).__name__}: {exc}")


def _wav_duration(path):
    with wave.open(str(path), "rb") as w:
        return w.getnframes() / w.getframerate()


def verify_manifest():
    """songs.json 清单：与两首谱面/WAV 自洽、默认旧曲、选曲/READY/FEVER 参数。"""
    print("== songs.json (Season 2 manifest) ==")
    check(MANIFEST_PATH.exists(), "songs.json exists", str(MANIFEST_PATH))
    if not MANIFEST_PATH.exists():
        return
    m = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    songs = m.get("songs", [])
    check(m.get("version") == 2, "version == 2", str(m.get("version")))
    check(m.get("gameId") == "beat-duel", "gameId == beat-duel")
    check(m.get("defaultSong") == "heartbeat", "defaultSong == heartbeat（旧曲默认保留）", str(m.get("defaultSong")))
    check(5000 <= m.get("pickMs", 0) <= 8000, "pickMs in 5000-8000ms (brief 5-8s 选曲)", str(m.get("pickMs")))
    check(m.get("countdownMs") == 2000, "countdownMs == 2000", str(m.get("countdownMs")))
    fever = m.get("fever", {})
    check(fever.get("durationMs") == 8000, "fever.durationMs == 8000", str(fever.get("durationMs")))
    check(fever.get("mult") == 1.5, "fever.mult == 1.5", str(fever.get("mult")))
    check(fever.get("maxGauge") == 100, "fever.maxGauge == 100", str(fever.get("maxGauge")))
    check([s.get("id") for s in songs] == ["heartbeat", "neon-pulse"], "songs = [heartbeat, neon-pulse]", str([s.get("id") for s in songs]))
    check(len(songs) == 2, "2 songs")
    by = {s["id"]: s for s in songs}
    charts = {"heartbeat": json.loads(CHART_PATH.read_text(encoding="utf-8")),
              "neon-pulse": json.loads(CHART2_PATH.read_text(encoding="utf-8"))}
    wavs = {"heartbeat": WAV_PATH, "neon-pulse": WAV2_PATH}
    total = 0
    for sid, s in by.items():
        cp = ASSET_DIR / s["chart"]
        ap = ASSET_DIR / s["audio"]
        check(cp.exists(), f"{sid}: chart file exists", s["chart"])
        check(ap.exists(), f"{sid}: audio file exists", s["audio"])
        if not (cp.exists() and ap.exists()):
            continue
        chart = charts[sid]
        dur = _wav_duration(ap)
        total += ap.stat().st_size
        holds = sum(1 for n in chart["notes"] if n.get("hold"))
        cnt = Counter(round(n["t"], 4) for n in chart["notes"])
        doubles = sum(1 for c in cnt.values() if c >= 2)
        check(s["bpm"] == chart["bpm"], f"{sid}: bpm matches chart", str(s["bpm"]))
        check(abs(s["duration"] - dur) < 0.01, f"{sid}: duration matches WAV", f"{s['duration']} vs {dur:.4f}")
        check(s["noteCount"] == len(chart["notes"]), f"{sid}: noteCount matches chart", f"{s['noteCount']} vs {len(chart['notes'])}")
        check(s["holdCount"] == holds, f"{sid}: holdCount matches chart", f"{s['holdCount']} vs {holds}")
        check(s["doubleCount"] == doubles, f"{sid}: doubleCount matches chart", f"{s['doubleCount']} vs {doubles}")
        check(bool(s.get("title")) and bool(s.get("titleZh")) and bool(s.get("difficulty")) and bool(s.get("difficultyEn")), f"{sid}: title/zh/difficulty present")
        check(bool(s.get("tagline")) and bool(s.get("desc")) and bool(s.get("accent")), f"{sid}: tagline/desc/accent present")
    check(by["heartbeat"]["holdCount"] == 0, "heartbeat: still 0 Holds (旧谱未改动)")
    check(by["heartbeat"]["noteCount"] == 179, "heartbeat: still 179 notes (旧谱未改动)")
    check(by["neon-pulse"]["holdCount"] >= 12, "neon-pulse: >= 12 Holds", str(by["neon-pulse"]["holdCount"]))
    check(by["neon-pulse"]["noteCount"] >= 180, "neon-pulse: >= 180 notes", str(by["neon-pulse"]["noteCount"]))
    check(abs(by["neon-pulse"]["bpm"] - by["heartbeat"]["bpm"]) >= 20, "two songs differ clearly in BPM", f"{by['heartbeat']['bpm']} vs {by['neon-pulse']['bpm']}")
    check(by["neon-pulse"]["difficulty"] != by["heartbeat"]["difficulty"], "two songs have different difficulty labels", f"{by['heartbeat']['difficulty']} / {by['neon-pulse']['difficulty']}")
    check(65 <= by["neon-pulse"]["duration"] <= 85, "neon-pulse duration 65-85s", str(by["neon-pulse"]["duration"]))
    check(total <= 30 * 1024 * 1024, "two WAV files total <= 30MB", f"{total / 1048576:.2f} MiB")


def main():
    print(f"Beat Duel asset check — {WAV_PATH}")
    verify_wav()
    verify_chart()
    print()
    verify_wav2()
    verify_chart2()
    verify_manifest()
    print()
    if FAILS:
        print(f"RESULT: {len(FAILS)} check(s) FAILED:")
        for f in FAILS:
            print("  -", f)
        sys.exit(1)
    print("RESULT: all checks passed.")


if __name__ == "__main__":
    main()
