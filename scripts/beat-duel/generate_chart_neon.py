#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
心跳节拍 BEAT DUEL · Season 2 第二首《Neon Pulse》4 轨谱面（含 Hold 长按）
==========================================================================
与 `generate_neon_pulse.py` 共用 `beatgrid_neon.py`（152 BPM / 46 小节 / 72.632s）。
输出 → public/audio/games/beat-duel/chart-neon-pulse.json

记谱 DSL（每行 16 字符 = 一行的 16 个 16 分格）：
  '.' 休止；'0'-'3' 单键；a=[0,1] b=[2,3] c=[0,2] d=[1,3] x=[1,2] y=[0,3] 双押。
长按（Hold）单独写在 HOLDS：bar -> [(step, lane, dur_steps)]，生成时：
  - 与同轨其它音符不重叠（头附近/尾后留出按住与松开的余量）；
  - 自动写成 {"hold": true, "dur": 秒}；头判与普通音符一致，尾判见服务端 holdEnd 校验。
"""
from __future__ import annotations

import json
import sys
from collections import Counter, OrderedDict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from beatgrid_neon import (  # noqa: E402
    BAR, BARS, BEAT, BPM, COUNT_IN, DURATION, FALL_TIME, FINAL_CHORUS_MULT,
    FIRST_NOTE_T, JUDGMENT_MS, LEAD_IN, SECTIONS, STEP, section_at_bar,
    section_times,
)

ROOT = HERE.parents[1]
OUT = ROOT / "public" / "audio" / "games" / "beat-duel" / "chart-neon-pulse.json"

DOUBLES = {"a": [0, 1], "b": [2, 3], "c": [0, 2], "d": [1, 3], "x": [1, 2], "y": [0, 3]}
LANE_CHARS = {"0": [0], "1": [1], "2": [2], "3": [3]}

# ---------------------------------------------------------------------------
# 逐小节 Tap/双押（键 = 小节号；未列出为休止；Hold 另见 HOLDS）
# ---------------------------------------------------------------------------
PATTERNS = OrderedDict([
    # ---- intro (0–3)：2.368s 起第一颗；倒计时 3/2/1/GO 在 1.184/1.579/1.974/2.368 ----
    (1, "........0.1.2.3."),
    (2, "0.2.1.3.2.1....."),
    (3, "0...2...3...1..."),
    # ---- verse (4–11)：8 分律动 + 4 个 Hold ----
    (4, "0...2...1.2.3..."),
    (5, "..2...1.3...2..."),      # + Hold lane0 step0 dur6
    (6, "0.1.2...3.2....."),
    (7, "0.2...1...2....."),      # + Hold lane3 step4 dur6
    (8, "1.3.2...0.1....."),
    (9, "0...3.......0.2."),      # + Hold lane1 step8 dur4
    (10, "2.0.1...3.2....."),
    (11, "0.1...3...1...0."),     # + Hold lane2 step4 dur6
    # ---- build 1 (12–15) ----
    (12, "0...1...2...3..."),
    (13, "0.2.1.3.2.1....."),
    (14, "0.1.2.3.2.1.0.1."),
    (15, "0...2...x...y..."),
    # ---- chorus / drop 1 (16–23)：8 分 + 双押 + 2 个 Hold ----
    (16, "0...2...3.2.x..."),
    (17, "1...2.3.2...c..."),
    (18, "3...2...1...x..."),
    (19, "0.1.2...3.2....."),
    (20, "....2...3.2.b..."),     # + Hold lane0 step0 dur4
    (21, "1...2...1...c..."),     # + Hold lane3 step0 dur6
    (22, "0.2.1.2.3...x..."),
    (23, "0...2...x...y..."),
    # ---- break (24–27)：心跳间奏，2 个长 Hold ----
    (24, "....2...3...1..."),     # + Hold lane0 step0 dur8
    (25, "1...3...2...1..."),
    (26, "0.......1...0.3."),     # + Hold lane2 step4 dur8
    (27, "2...3...1.2....."),
    # ---- build 2 (28–31)：第二个蓄力（比 build1 更密）----
    (28, "0...2...1......."),     # + Hold lane3 step0 dur6
    (29, "0.2.1.3.2.1....."),
    (30, "0.1.2.3.2.1.0.1."),
    (31, "0.1.2...x...y..."),
    # ---- final chorus (32–43)：3 轮 4 小节，最密 + 5 个 Hold ----
    (32, "0...2...3.2.x..."),
    (33, "1...2.3.2...c..."),
    (34, "....2...1...x..."),     # + Hold lane3 step0 dur4
    (35, "0.1.2...3.2.y..."),
    (36, "....2...3.2.b..."),     # + Hold lane0 step0 dur4
    (37, "1...2...1...c..."),     # + Hold lane3 step0 dur6
    (38, "0.2.1.2.3...x..."),
    (39, "0...2...x...y..."),
    (40, "....2.3.2...b..."),     # + Hold lane1 step0 dur4
    (41, "0.2.1.3.2...x..."),
    (42, "0.2.1.3.2.1....."),
    (43, "0...2...x...y..."),     # + Hold lane1 step0 dur4
    # ---- outro (44–45)：落点双押，最后一小节留给 fade ----
    (44, "c...2...3......."),
])

# 长按：bar -> [(step, lane, dur_steps)]
HOLDS = OrderedDict([
    (5, [(0, 0, 6)]),
    (7, [(4, 3, 6)]),
    (9, [(8, 1, 4)]),
    (11, [(4, 2, 6)]),
    (20, [(0, 0, 4)]),
    (21, [(0, 3, 6)]),
    (24, [(0, 0, 8)]),
    (26, [(4, 2, 8)]),
    (28, [(0, 3, 6)]),
    (34, [(0, 3, 4)]),
    (36, [(0, 0, 4)]),
    (37, [(0, 3, 6)]),
    (40, [(0, 1, 4)]),
    (43, [(0, 1, 4)]),
])

# 长按安全余量：头之前（同轨上一颗）至少 1 个 16 分；尾之后（同轨下一颗）至少 2.1 个 16 分（约 0.21s）
HOLD_PRE_STEPS = 0.9
HOLD_POST_STEPS = 2.1


def build():
    notes = []  # (t, lane, bar, hold, dur_s)
    for bar, pattern in PATTERNS.items():
        if len(pattern) != 16:
            raise ValueError(f"bar {bar}: pattern must be 16 chars, got {len(pattern)}")
        for step, ch in enumerate(pattern):
            if ch == ".":
                continue
            lanes = LANE_CHARS.get(ch) or DOUBLES.get(ch)
            if not lanes:
                raise ValueError(f"bar {bar}: unknown char {ch!r}")
            t = bar * BAR + step * STEP
            for lane in lanes:
                notes.append((t, lane, bar, False, 0.0))
    for bar, holds in HOLDS.items():
        for step, lane, dur_steps in holds:
            if not (0 <= lane < 4):
                raise ValueError(f"hold lane out of range: {bar} {lane}")
            if not (3 <= dur_steps <= 10):
                raise ValueError(f"hold dur_steps out of range: {bar} {lane} {dur_steps}")
            t = bar * BAR + step * STEP
            notes.append((t, lane, bar, True, dur_steps * STEP))

    notes.sort(key=lambda n: (n[0], n[1]))

    # ---- 校验 ----
    raw_times = [n[0] for n in notes]
    seen = set()
    for i, (t, lane, bar, hold, dur) in enumerate(notes):
        key = (round(t, 4), lane)
        if key in seen:
            raise ValueError(f"duplicate note (t,lane): {key}")
        seen.add(key)
        if not (0.0 <= t < DURATION - 0.8):
            raise ValueError(f"note out of playable range: {t}")
        if hold and not (0.25 <= dur <= 0.9):
            raise ValueError(f"hold dur out of range: {dur}")

    # 同轨 Hold 冲突校验：Hold 头/尾期间不得有其它音符；头前与尾后留余量
    by_lane = {lane: sorted([n for n in notes if n[1] == lane], key=lambda x: x[0]) for lane in range(4)}
    for lane, arr in by_lane.items():
        for i, n in enumerate(arr):
            if not n[3]:
                continue
            t0, t1 = n[0], n[0] + n[4]
            prev = arr[i - 1] if i > 0 else None
            nxt = arr[i + 1] if i + 1 < len(arr) else None
            if prev is not None and t0 - prev[0] < HOLD_PRE_STEPS * STEP - 1e-9:
                raise ValueError(f"hold lane {lane} bar {n[2]} too close to previous note ({(t0 - prev[0]) / STEP:.2f} steps)")
            if nxt is not None and nxt[0] - t1 < HOLD_POST_STEPS * STEP - 1e-9:
                raise ValueError(f"hold lane {lane} bar {n[2]} too close to next note ({(nxt[0] - t1) / STEP:.2f} steps after tail)")

    out_notes = []
    for i, (t, lane, bar, hold, dur) in enumerate(notes):
        sec = section_at_bar(bar)
        rec = {"id": i, "t": round(t, 4), "lane": lane, "section": sec["name"]}
        if hold:
            rec["hold"] = True
            rec["dur"] = round(dur, 4)
        out_notes.append(rec)

    times = Counter(n["t"] for n in out_notes)
    doubles = sorted(t for t, c in times.items() if c >= 2)
    if any(c > 2 for c in times.values()):
        raise ValueError("triple notes are not allowed")

    sections = []
    for sec in SECTIONS:
        a, b = section_times(sec)
        sections.append({
            "name": sec["name"], "label": sec["zh"], "en": sec["en"],
            "start": round(a, 4), "end": round(b, 4),
            "energy": sec["energy"], "mult": sec["mult"],
        })

    sec_info = {}
    for sec in SECTIONS:
        a, b = section_times(sec)
        sn = [n for n in out_notes if a <= n["t"] < b]
        sd = sum(1 for t, c in Counter(n["t"] for n in sn).items() if c >= 2)
        sec_info[sec["name"]] = {"notes": len(sn), "doubles": sd, "holds": sum(1 for n in sn if n.get("hold"))}

    chart = {
        "id": "beat-duel",
        "songId": "neon-pulse",
        "title": "Neon Pulse",
        "titleZh": "霓虹脉冲",
        "artist": "DUO ARCADE ORIGINAL",
        "difficulty": "进阶",
        "difficultyEn": "EXPERT",
        "level": 6,
        "bpm": BPM,
        "duration": round(DURATION, 4),
        "lanes": 4,
        "leadIn": round(LEAD_IN, 4),
        "firstNote": round(FIRST_NOTE_T, 4),
        "countIn": COUNT_IN,
        "judgmentMs": JUDGMENT_MS,
        "fallTime": FALL_TIME,
        "finalChorusStart": round(32 * BAR, 4),
        "finalChorusMult": FINAL_CHORUS_MULT,
        "sections": sections,
        "notes": out_notes,
        "stats": {
            "noteCount": len(out_notes),
            "tapCount": sum(1 for n in out_notes if not n.get("hold")),
            "holdCount": sum(1 for n in out_notes if n.get("hold")),
            "doubleCount": len(doubles),
            "doubleTimes": doubles,
            "bySection": sec_info,
        },
    }

    # ---- 自检 ----
    assert 180 <= len(out_notes) <= 280, f"note count {len(out_notes)} outside 180-280 (expert chart)"
    assert chart["stats"]["holdCount"] >= 12, "need >= 12 holds"
    assert len(doubles) >= 16, f"expected >= 16 doubles, got {len(doubles)}"
    assert all(n["t"] < chart["duration"] for n in out_notes)
    assert all(chart["leadIn"] <= n["t"] for n in out_notes)
    assert [n["t"] for n in out_notes] == sorted(n["t"] for n in out_notes)
    assert sec_info["finalChorus"]["holds"] >= 4 and sec_info["finalChorus"]["doubles"] >= 4
    assert sec_info["verse"]["holds"] >= 3 and sec_info["break"]["holds"] >= 2
    return chart


def main():
    chart = build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(chart, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    st = chart["stats"]
    print(f">> wrote {OUT}  ({OUT.stat().st_size / 1024:.1f} KB)")
    print(f"   {chart['title']} / {chart['titleZh']}  {chart['bpm']} BPM  {chart['duration']}s  "
          f"notes={st['noteCount']} (taps={st['tapCount']} holds={st['holdCount']}) doubles={st['doubleCount']} first={chart['firstNote']}s")
    for sec in chart["sections"]:
        info = st["bySection"][sec["name"]]
        print(f"     {sec['name']:<12} {sec['start']:6.3f}-{sec['end']:6.3f}s  notes={info['notes']:3d}  doubles={info['doubles']:2d}  holds={info['holds']:2d}")
    print(f"   double times: {st['doubleTimes']}")
    holds = [(n["t"], n["lane"], n["dur"]) for n in chart["notes"] if n.get("hold")]
    print(f"   holds (t,lane,dur): {holds}")
    onsets = sorted(set(n["t"] for n in chart["notes"]))
    gaps = sorted(round(b - a, 4) for a, b in zip(onsets, onsets[1:]))
    print(f"   min onset gap: {gaps[0]}s (16th={STEP:.4f}s)  p10={gaps[max(0, len(gaps)//10)]}s  median={gaps[len(gaps)//2]}s")


if __name__ == "__main__":
    main()
