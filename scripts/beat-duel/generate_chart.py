#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
心跳节拍 BEAT DUEL — 4 轨谱面生成器
===================================
与 `generate_song.py` 共用 `beatgrid.py` 的 BPM / 小节 / 和弦 / 段落，逐小节手工编排
（16 分网格）→ public/audio/games/beat-duel/chart.json。

- 4 轨（lane 0..3），共 179 颗音符（120–180 区间内）。
- 开头 2.857s 引导（第 2 小节第 3 拍起第一颗），倒计时 3/2/1/GO 落在 1.429/1.905/2.381/2.857s。
- 全谱落在 16 分网格上，但以 8 分音符为主（126 BPM 下 8 分 = 238ms，手感舒服）；
  主歌四分/八分，build 用连续 8 分推进，副歌与最终副歌加入双押（a/b/c/d/x/y）。
- 高潮在最终副歌（bars 32–39，60.952s 起）：42 颗音符 + 5 组双押，服务端对该段应用 1.5× 倍率。

记谱 DSL（每行 16 个字符 = 一小节的 16 个 16 分音符格）：
  '.' 休止；'0'-'3' 单键；字母为双押：
    a=[0,1]  b=[2,3]  c=[0,2]  d=[1,3]  x=[1,2]  y=[0,3]
"""
from __future__ import annotations

import json
import sys
from collections import Counter, OrderedDict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from beatgrid import (  # noqa: E402
    BAR, BARS, BEAT, BPM, COUNT_IN, DURATION, FALL_TIME, FINAL_CHORUS_MULT,
    FIRST_NOTE_T, JUDGMENT_MS, LEAD_IN, SECTIONS, STEP, section_at_bar,
    section_at_time, section_times,
)

ROOT = HERE.parents[1]
OUT = ROOT / "public" / "audio" / "games" / "beat-duel" / "chart.json"

DOUBLES = {
    "a": [0, 1],
    "b": [2, 3],
    "c": [0, 2],
    "d": [1, 3],
    "x": [1, 2],
    "y": [0, 3],
}
LANE_CHARS = {"0": [0], "1": [1], "2": [2], "3": [3]}

# ---------------------------------------------------------------------------
# 逐小节谱面（键 = 小节号 0..41；未列出的小节为休止）
# ---------------------------------------------------------------------------
PATTERNS = OrderedDict([
    # ---- intro (bars 0–3)：前两小节只听前奏，1.905s 倒计时，2.857s 起第一颗 ----
    (1, "........0.1.2.3."),   # 2.857 / 3.095 / 3.333 / 3.571  → 上行引导
    (2, "0...2...1...3..."),   # 3.810 / 4.762 / 5.714 / 6.667
    (3, "........2...1..."),   # 6.667 / 7.143
    # ---- verse 1 (bars 4–11)：Am F C G ×2，跟着主音旋律与 snare 走 ----
    (4, "0...1...2...1..."),
    (5, "2...3...2...1..."),
    (6, "0.2.3...2......."),   # 0 / 2 / 4 / 8 格：八分律动
    (7, "1...3...2...3..."),
    (8, "2...1...0...1..."),
    (9, "3...2..........."),
    (10, "0...1...2...3..."),
    (11, "c...2...1......."),   # 主歌收尾双押（0+2）引入 build
    # ---- build 1 (bars 12–15)：8 分加密 → 双押推进 ----
    (12, "0...1...2...3..."),
    (13, "0.1.2...3...2..."),
    (14, "0.1.2.3.2.1.0.1."),   # 连续 8 分爬升
    (15, "0...2...x...1..."),   # 双押 x=[1,2]
    # ---- chorus 1 (bars 16–23)：8 分律动 + 双押 ----
    (16, "0...2...3.2....."),
    (17, "1...2.3.2......."),
    (18, "3...2...1...x..."),
    (19, "0...1...3.2.y..."),
    (20, "2...1...0...b..."),
    (21, "1...3...2...c..."),
    (22, "0.2.1.2.3......."),
    (23, "0...2...x...1..."),
    # ---- break (bars 24–27)：心跳间奏，稀疏 ----
    (24, "0...2...3......."),
    (25, "1...3..........."),
    (26, "0...2..........."),
    (27, "c...2..........."),
    # ---- build 2 (bars 28–31)：比 build 1 更密（收尾双押 x + y） ----
    (28, "0...1...2...3..."),
    (29, "0.1.2...3......."),
    (30, "0.1.2.3.2.1.0.1."),
    (31, "0...2...x...y..."),
    # ---- final chorus (bars 32–39，60.952s 起)：最密 + 更多双押 ----
    (32, "0...2...3.2....."),
    (33, "1...2.3.2......."),
    (34, "3...2...1...x..."),
    (35, "0...1...3.2.y..."),
    (36, "2...1...0.1.b..."),
    (37, "1...3...2.1.c..."),
    (38, "0.2.1.2.3......."),
    (39, "0.1.2.3...x....."),
    # ---- outro (bars 40–41)：落点双押，最后一小节留给 fade ----
    (40, "c...2...3......."),
])


def parse_pattern(pattern: str, bar: int):
    if len(pattern) != 16:
        raise ValueError(f"bar {bar}: pattern must be 16 chars, got {len(pattern)}: {pattern!r}")
    out = []
    for step, ch in enumerate(pattern):
        if ch == ".":
            continue
        if ch in LANE_CHARS:
            lanes = LANE_CHARS[ch]
        elif ch in DOUBLES:
            lanes = DOUBLES[ch]
        else:
            raise ValueError(f"bar {bar}: unknown char {ch!r}")
        t = round(bar * BAR + step * STEP, 4)
        for lane in lanes:
            out.append((t, lane, bar))
    return out


def build():
    notes = []
    for bar, pattern in PATTERNS.items():
        if not (0 <= bar < BARS):
            raise ValueError(f"bar out of range: {bar}")
        notes.extend(parse_pattern(pattern, bar))
    notes.sort(key=lambda n: (n[0], n[1]))

    # 校验：在曲长内、16 分网格上、无重复 (t, lane)、无同时同轨重复
    # 段落归属按所在小节判定（避免小节线处四舍五入造成边界歧义）
    seen = set()
    out_notes = []
    for i, (t, lane, bar) in enumerate(notes):
        if not (0.0 <= t < 78.6):
            raise ValueError(f"note time out of playable range: {t}")
        if not (0 <= lane < 4):
            raise ValueError(f"lane out of range: {lane}")
        key = (round(t, 4), lane)
        if key in seen:
            raise ValueError(f"duplicate note: {key}")
        seen.add(key)
        sec = section_at_bar(bar)
        out_notes.append({"id": i, "t": round(t, 4), "lane": lane, "section": sec["name"]})

    # 双押（同一时刻 2 颗音符）
    times = Counter(n["t"] for n in out_notes)
    doubles = sorted(t for t, c in times.items() if c >= 2)
    if any(c > 2 for c in times.values()):
        raise ValueError("triple notes are not allowed (max 2 lanes at once)")

    sections = []
    for sec in SECTIONS:
        a, b = section_times(sec)
        sections.append({
            "name": sec["name"],
            "label": sec["zh"],
            "en": sec["en"],
            "start": round(a, 4),
            "end": round(b, 4),
            "energy": sec["energy"],
            "mult": sec["mult"],
        })

    sec_counts = Counter(n["section"] for n in out_notes)
    sec_note_map = {}
    for sec in SECTIONS:
        name = sec["name"]
        sec_notes = [n for n in out_notes if n["section"] == name]
        sec_doubles = sum(1 for t, c in Counter(n["t"] for n in sec_notes).items() if c >= 2)
        sec_note_map[name] = {"notes": len(sec_notes), "doubles": sec_doubles}

    chart = {
        "id": "beat-duel",
        "title": "Heartbeat Overdrive",
        "titleZh": "心跳失速",
        "artist": "DUO ARCADE ORIGINAL",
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
            "doubleCount": len(doubles),
            "doubleTimes": doubles,
            "bySection": sec_note_map,
        },
    }

    # ---------------- 自检 ----------------
    assert 120 <= len(out_notes) <= 180, f"note count {len(out_notes)} outside 120–180"
    assert all(n["t"] < chart["duration"] for n in out_notes)
    assert all(chart["leadIn"] <= n["t"] for n in out_notes)
    ts = [n["t"] for n in out_notes]
    assert ts == sorted(ts), "notes must be time-ordered"
    assert len(doubles) >= 8, f"expected >= 8 doubles, got {len(doubles)}"
    # 高潮段（最终副歌）应有双押且密度最高
    final_notes = sec_note_map["finalChorus"]
    assert final_notes["doubles"] >= 3, "final chorus should contain doubles"
    return chart


def main():
    chart = build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(chart, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    st = chart["stats"]
    print(f">> wrote {OUT}  ({OUT.stat().st_size / 1024:.1f} KB)")
    print(f"   {chart['title']} / {chart['titleZh']}  {chart['bpm']} BPM  {chart['duration']}s  "
          f"notes={st['noteCount']}  doubles={st['doubleCount']}  first={chart['firstNote']}s")
    print("   by section:")
    for sec in chart["sections"]:
        info = st["bySection"][sec["name"]]
        print(f"     {sec['name']:<12} {sec['start']:6.3f}–{sec['end']:6.3f}s  notes={info['notes']:3d}  doubles={info['doubles']}")
    print(f"   double times: {st['doubleTimes']}")
    # 相邻不同时刻音符的最小间隔，确认手感（双押同时刻，不算间隔）
    onsets = sorted(set(n["t"] for n in chart["notes"]))
    joins = sorted(round(b - a, 4) for a, b in zip(onsets, onsets[1:]))
    print(f"   min gap between note onsets: {joins[0]}s (16th = {STEP:.4f}s); "
          f"p10={joins[max(0, len(joins)//10)]}s; median={joins[len(joins)//2]}s")


if __name__ == "__main__":
    main()
