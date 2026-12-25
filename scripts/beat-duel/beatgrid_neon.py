# -*- coding: utf-8 -*-
"""心跳节拍 BEAT DUEL · Season 2 第二首《Neon Pulse · 霓虹脉冲》共享节拍网格。

152 BPM · D 小调（Dm–Bb–F–C）· 46 小节 = 72.6316 秒（4/4）。
`generate_neon_pulse.py`（作曲/合成）与 `generate_chart_neon.py`（谱面）共用本文件。
"""

SR = 44100
BPM = 152
BEAT = 60.0 / BPM            # 0.394736842 s
BAR = 4.0 * BEAT             # 1.578947368 s
STEP = BEAT / 4.0            # 16 分 = 0.098684211 s
BARS = 46
DURATION = BARS * BAR        # 72.631578947 s
N = int(round(DURATION * SR))

# 段落（bar 从 0 起；end_bar 不含）
SECTIONS = [
    {"name": "intro",       "zh": "前奏",     "en": "INTRO",      "start_bar": 0,  "end_bar": 4,  "energy": 0.40, "mult": 1.0},
    {"name": "verse",       "zh": "主歌",     "en": "VERSE",      "start_bar": 4,  "end_bar": 12, "energy": 0.70, "mult": 1.0},
    {"name": "build",       "zh": "蓄力",     "en": "BUILD",      "start_bar": 12, "end_bar": 16, "energy": 0.84, "mult": 1.0},
    {"name": "chorus",      "zh": "副歌",     "en": "DROP",       "start_bar": 16, "end_bar": 24, "energy": 1.00, "mult": 1.0},
    {"name": "break",       "zh": "间奏",     "en": "BREAK",      "start_bar": 24, "end_bar": 28, "energy": 0.52, "mult": 1.0},
    {"name": "build2",      "zh": "蓄力",     "en": "BUILD",      "start_bar": 28, "end_bar": 32, "energy": 0.86, "mult": 1.0},
    {"name": "finalChorus", "zh": "最终副歌", "en": "FINAL DROP", "start_bar": 32, "end_bar": 44, "energy": 1.00, "mult": 1.5},
    {"name": "outro",       "zh": "尾声",     "en": "OUTRO",      "start_bar": 44, "end_bar": 46, "energy": 0.40, "mult": 1.0},
]

FINAL_CHORUS_MULT = 1.5
FINAL_CHORUS_START_BAR = 32

# 和弦：Dm – Bb – F – C（D 小调 i – VI – III – VII）
CHORDS = {
    "Dm": {"root": 38, "pad": [62, 65, 69, 74], "arp": [69, 74, 77, 81, 84], "stab": [62, 65, 69, 74]},
    "Bb": {"root": 34, "pad": [58, 62, 65, 70], "arp": [65, 70, 74, 77, 82], "stab": [58, 62, 65, 70]},
    "F":  {"root": 41, "pad": [57, 60, 65, 69], "arp": [65, 69, 72, 77, 81], "stab": [57, 60, 65, 69]},
    "C":  {"root": 36, "pad": [55, 60, 64, 67], "arp": [60, 64, 67, 72, 76], "stab": [55, 60, 64, 67]},
}


def chord_at(bar: int) -> str:
    if bar < 12:
        return ("Dm", "Bb", "F", "C")[bar % 4]
    if bar < 16:
        return ("Bb", "Bb", "C", "C")[bar - 12]        # build 1：Bb → C 抬升
    if bar < 24:
        return ("Dm", "Bb", "F", "C")[(bar - 16) % 4]  # drop 1
    if bar < 28:
        return ("Dm", "Bb", "F", "C")[bar - 24]        # break
    if bar < 32:
        return ("Bb", "Bb", "C", "C")[bar - 28]        # build 2
    if bar < 44:
        return ("Dm", "Bb", "F", "C")[(bar - 32) % 4]  # final drop ×3
    return ("Bb", "Dm")[bar - 44]                       # outro：Bb → Dm 解决


def section_at_bar(bar: int) -> dict:
    for sec in SECTIONS:
        if sec["start_bar"] <= bar < sec["end_bar"]:
            return sec
    raise ValueError(f"bar out of range: {bar}")


def section_at_time(t: float) -> dict:
    for sec in SECTIONS:
        if sec["start_bar"] * BAR <= t < sec["end_bar"] * BAR:
            return sec
    return SECTIONS[-1]


def section_times(sec: dict) -> tuple:
    return sec["start_bar"] * BAR, sec["end_bar"] * BAR


# 第一颗音符：bar 1 第 9 个 16 分格（即第 3 拍）= 2.368421s；开头留 2.37s 引导。
FIRST_NOTE_BAR = 1
FIRST_NOTE_STEP = 8
FIRST_NOTE_T = FIRST_NOTE_BAR * BAR + FIRST_NOTE_STEP * STEP
LEAD_IN = FIRST_NOTE_T
COUNT_IN = [
    {"t": round(3 * BEAT, 4), "label": "3"},   # 1.1842
    {"t": round(4 * BEAT, 4), "label": "2"},   # 1.5789
    {"t": round(5 * BEAT, 4), "label": "1"},   # 1.9737
    {"t": round(6 * BEAT, 4), "label": "GO!"},  # 2.3684（= 第一颗）
]

JUDGMENT_MS = {"perfect": 45, "great": 90, "good": 135}
FALL_TIME = 1.75

if __name__ == "__main__":
    print(f"BPM={BPM} BEAT={BEAT:.6f} BAR={BAR:.6f} BARS={BARS} DURATION={DURATION:.4f} N={N}")
    for sec in SECTIONS:
        a, b = section_times(sec)
        print(f"  {sec['name']:<12} {sec['en']:<12} {a:7.3f} -> {b:7.3f}  ({sec['end_bar'] - sec['start_bar']} bars)")
    print(f"first note @ {FIRST_NOTE_T:.4f}s  countIn={COUNT_IN}")
