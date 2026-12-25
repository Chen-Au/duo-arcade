# -*- coding: utf-8 -*-
"""心跳节拍 BEAT DUEL — 《Heartbeat Overdrive》共享节拍网格。

`generate_song.py`（作曲/合成）与 `generate_chart.py`（谱面）都从这里读取
BPM、小节数、段落边界与和弦进行，保证歌曲与谱面严格同源、不会漂移。

126 BPM × 42 小节 = 80.000 秒（4/4 拍）。
"""

SR = 44100
BPM = 126
BEAT = 60.0 / BPM          # 0.476190476 s
BAR = 4.0 * BEAT           # 1.904761905 s
STEP = BEAT / 4.0          # 16 分音符 = 0.119047619 s
BARS = 42
DURATION = BARS * BAR      # 80.0 s
N = int(round(DURATION * SR))   # 3,528,000 个采样/声道

# ---------------------------------------------------------------------------
# 段落结构（bar 从 0 开始；end_bar 不含）
# energy 用于客户端心跳/频谱的呼吸强度；mult 是服务端最终副歌计分倍率。
# ---------------------------------------------------------------------------
SECTIONS = [
    {"name": "intro",       "zh": "前奏",     "en": "INTRO",       "start_bar": 0,  "end_bar": 4,  "energy": 0.34, "mult": 1.0},
    {"name": "verse",       "zh": "主歌",     "en": "VERSE",       "start_bar": 4,  "end_bar": 12, "energy": 0.62, "mult": 1.0},
    {"name": "build",       "zh": "蓄力",     "en": "BUILD",       "start_bar": 12, "end_bar": 16, "energy": 0.78, "mult": 1.0},
    {"name": "chorus",      "zh": "副歌",     "en": "CHORUS",      "start_bar": 16, "end_bar": 24, "energy": 1.00, "mult": 1.0},
    {"name": "break",       "zh": "间奏",     "en": "BREAK",       "start_bar": 24, "end_bar": 28, "energy": 0.46, "mult": 1.0},
    {"name": "build2",      "zh": "蓄力",     "en": "BUILD",       "start_bar": 28, "end_bar": 32, "energy": 0.82, "mult": 1.0},
    {"name": "finalChorus", "zh": "最终副歌", "en": "FINAL DROP",  "start_bar": 32, "end_bar": 40, "energy": 1.00, "mult": 1.5},
    {"name": "outro",       "zh": "尾声",     "en": "OUTRO",       "start_bar": 40, "end_bar": 42, "energy": 0.34, "mult": 1.0},
]

FINAL_CHORUS_MULT = 1.5
FINAL_CHORUS_START_BAR = 32

# ---------------------------------------------------------------------------
# 和弦进行：Am – F – C – G（A 小调，i – VI – III – VII，最经典的 synthwave 循环）
# root 为贝斯根音 MIDI（A1 / F1 / C2 / G1）；pad 为铺底和弦；arp 为分解和弦音。
# ---------------------------------------------------------------------------
CHORDS = {
    "Am": {"root": 33, "pad": [57, 60, 64, 69], "arp": [69, 72, 76, 79, 81]},
    "F":  {"root": 29, "pad": [53, 57, 60, 64], "arp": [65, 69, 72, 76, 77]},
    "C":  {"root": 36, "pad": [55, 60, 64, 67], "arp": [67, 72, 76, 79, 84]},
    "G":  {"root": 31, "pad": [55, 59, 62, 67], "arp": [67, 71, 74, 79, 83]},
}


def chord_at(bar: int) -> str:
    """返回第 bar 小节（0 起）的和弦名。"""
    if bar < 12:
        return ("Am", "F", "C", "G")[bar % 4]
    if bar < 16:
        return ("F", "F", "G", "G")[bar - 12]      # build 1：F → G 抬升
    if bar < 24:
        return ("Am", "F", "C", "G")[(bar - 16) % 4]
    if bar < 28:
        return ("Am", "F", "C", "G")[(bar - 24) % 4]
    if bar < 32:
        return ("F", "F", "G", "G")[bar - 28]      # build 2
    if bar < 40:
        return ("Am", "F", "C", "G")[(bar - 32) % 4]
    return ("F", "Am")[bar - 40]                   # outro：F → Am 解决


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


# 第一颗音符：第 2 小节（bar 1）第 3 拍 = 2.857142857 s，开头留 2.86s 引导。
# 倒计时提示（3 / 2 / 1 / GO）落在 1.429 / 1.905 / 2.381 / 2.857 s。
FIRST_NOTE_BAR = 1
FIRST_NOTE_STEP = 8
FIRST_NOTE_T = FIRST_NOTE_BAR * BAR + FIRST_NOTE_STEP * STEP
LEAD_IN = FIRST_NOTE_T
COUNT_IN = [
    {"t": round(3 * BEAT, 4), "label": "3"},
    {"t": round(4 * BEAT, 4), "label": "2"},
    {"t": round(5 * BEAT, 4), "label": "1"},
    {"t": round(6 * BEAT, 4), "label": "GO!"},
]

# 判定窗口（毫秒），歌曲、谱面、服务端、客户端共用同一组数字。
JUDGMENT_MS = {"perfect": 45, "great": 90, "good": 135}

# 客户端下落速度（秒）：音符从屏幕顶端落到判定线所需时间。
FALL_TIME = 1.9

if __name__ == "__main__":
    print(f"BPM={BPM}  BEAT={BEAT:.6f}s  BAR={BAR:.6f}s  BARS={BARS}  DURATION={DURATION:.6f}s")
    for sec in SECTIONS:
        a, b = section_times(sec)
        print(f"  {sec['name']:<12} {sec['en']:<12} {a:7.3f} → {b:7.3f}  ({sec['end_bar'] - sec['start_bar']} bars)")
    print(f"first note @ {FIRST_NOTE_T:.4f}s  count-in: {COUNT_IN}")
    for bar in range(BARS):
        print(f"  bar {bar:02d}  {bar * BAR:7.3f}s  {section_at_bar(bar)['name']:<11} {chord_at(bar)}")
