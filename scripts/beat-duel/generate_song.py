#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
心跳节拍 BEAT DUEL — 原创曲《Heartbeat Overdrive》
==================================================
纯 numpy 合成（无任何版权音乐 / 采样 / 外部素材），126 BPM，A 小调，42 小节 = 80.000 秒。
44.1 kHz / 16-bit / stereo WAV → public/audio/games/beat-duel/song.wav

段落（每小节 1.9048 s）：
  bars  0– 3  intro        前奏：pad + 滤波 arp + 心跳 kick（lub-dub）
  bars  4–11  verse        主歌：四拍 kick / snare / 八度 bass / 16 分 arp / 稀疏 lead
  bars 12–15  build 1      蓄力：snare roll + riser + 渐亮 arp，最后一小节抽掉 kick
  bars 16–23  chorus 1     副歌：全编制 drop、领奏旋律、八度 16 分 bass、open hat、clap
  bars 24–27  break        间奏：心跳 kick + 温暖 pad + 8 分 arp + 柔 lead
  bars 28–31  build 2      蓄力 2：同上更亮，回升
  bars 32–39  final chorus 最终副歌：最满编制 + 高八度 lead 叠加
  bars 40–41  outro        尾声：F→Am 解决、impact、渐弱的心跳

音色：kick / snare / clap / closed & open hat / shaker / crash / riser / impact，
      saw+pulse bass、5 音 arp、4 声部 pad、带 vibrato 的 lead、FM 感 bell。
混音：sidechain ducking、ping-pong delay、合成卷积混响、tanh 软限幅、峰值 -1 dBFS 归一化。

用法：
    python scripts/beat-duel/generate_song.py            # 生成 WAV 并打印指标
    python scripts/beat-duel/generate_song.py --stems    # 额外打印各音轨 RMS 便于调音
"""
from __future__ import annotations

import argparse
import math
import sys
import time
import wave
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from beatgrid import (  # noqa: E402
    BAR, BARS, BEAT, BPM, CHORDS, DURATION, N, SECTIONS, SR, STEP,
    chord_at, section_at_bar, section_times,
)

TWO_PI = 2.0 * math.pi
ROOT = HERE.parents[1]
OUT_DIR = ROOT / "public" / "audio" / "games" / "beat-duel"
OUT_WAV = OUT_DIR / "song.wav"

# 输出峰值目标：-1.0 dBFS；总时长 80s → 14.1 MB（< 15MB 上限）。
TARGET_PEAK_DBFS = -1.0

# 各音轨最终混音增益（相对 16-bit 满刻度）。按音轨 RMS 试听法调过。
MIX = {
    "kick": 0.62,
    "snare": 1.45,
    "hats": 1.55,
    "bass": 0.72,
    "arp": 1.08,
    "pad": 0.46,
    "lead": 0.62,
    "bell": 1.00,
    "fx": 0.62,
    "reverb": 0.36,
}

# 段落 RMS 参考（用于自检动态：副歌必须明显高于前奏/间奏）。
SECTION_RMS_TARGET = {
    "intro": (-22.0, -17.5),
    "verse": (-17.5, -14.5),
    "build": (-17.0, -13.0),
    "chorus": (-15.0, -12.5),
    "break": (-19.5, -16.0),
    "build2": (-17.0, -13.0),
    "finalChorus": (-15.0, -12.5),
    "outro": (-22.0, -16.5),
}


# ===========================================================================
# 基础工具
# ===========================================================================
def hz(midi: float) -> float:
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))


def t_at(bar: int, step: float = 0.0) -> float:
    """第 bar 小节、第 step 个 16 分音符网格处的绝对时间（秒）。"""
    return bar * BAR + step * STEP


def next_fast_len(n: int) -> int:
    return 1 << int(math.ceil(math.log2(max(1, n))))


def _biquad_coeffs(kind: str, f0: float, q: float):
    f0 = max(10.0, min(f0, SR * 0.45))
    w0 = TWO_PI * f0 / SR
    cw, sw = math.cos(w0), math.sin(w0)
    alpha = sw / (2.0 * q)
    if kind == "lp":
        b = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2]
    elif kind == "hp":
        b = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2]
    elif kind == "bp":
        b = [alpha, 0.0, -alpha]
    else:
        raise ValueError(kind)
    a = [1 + alpha, -2 * cw, 1 - alpha]
    return [v / a[0] for v in b], [v / a[0] for v in a]


def fft_filter(x: np.ndarray, kind: str, f0: float, q: float = 0.707, passes: int = 1) -> np.ndarray:
    """零相位 FFT 双二阶滤波器（静态截止频率）。x: (N,) 或 (2,N)。"""
    x = np.asarray(x, dtype=np.float64)
    n = x.shape[-1]
    nfft = next_fast_len(n)
    f = np.fft.rfftfreq(nfft, 1.0 / SR)
    z = np.exp(-1j * TWO_PI * f / SR)
    b, a = _biquad_coeffs(kind, f0, q)
    H = (b[0] + b[1] * z + b[2] * z * z) / (a[0] + a[1] * z + a[2] * z * z)
    if passes > 1:
        H = H ** passes
    X = np.fft.rfft(x, n=nfft, axis=-1)
    y = np.fft.irfft(X * H, n=nfft, axis=-1)
    return y[..., :n]


def fft_convolve(x: np.ndarray, ir: np.ndarray) -> np.ndarray:
    """一维 FFT 卷积，输出长度与 x 相同（尾部截断）。"""
    n = x.shape[0] + ir.shape[0] - 1
    nfft = next_fast_len(n)
    y = np.fft.irfft(np.fft.rfft(x, nfft) * np.fft.rfft(ir, nfft), nfft)
    return y[: x.shape[0]]


def pan_gains(pan: float):
    ang = (pan + 1.0) * math.pi / 4.0
    return math.cos(ang), math.sin(ang)


def add_mono(bus: np.ndarray, start: float, sig: np.ndarray, gain: float = 1.0, pan: float = 0.0) -> None:
    i0 = int(round(start * SR))
    if i0 >= N:
        return
    if i0 < 0:
        sig = sig[-i0:]
        i0 = 0
    end = min(N, i0 + sig.shape[0])
    if end <= i0:
        return
    seg = sig[: end - i0] * gain
    if bus.ndim == 1:
        bus[i0:end] += seg
        return
    gl, gr = pan_gains(pan)
    bus[0, i0:end] += seg * gl
    bus[1, i0:end] += seg * gr


def add_stereo(bus: np.ndarray, start: float, sig: np.ndarray, gain: float = 1.0) -> None:
    i0 = int(round(start * SR))
    if i0 >= N:
        return
    if i0 < 0:
        sig = sig[:, -i0:]
        i0 = 0
    end = min(N, i0 + sig.shape[1])
    if end <= i0:
        return
    bus[0, i0:end] += sig[0, : end - i0] * gain
    bus[1, i0:end] += sig[1, : end - i0] * gain


def db(x: float) -> float:
    return 20.0 * math.log10(max(x, 1e-12))


def rms(x) -> float:
    x = np.asarray(x, dtype=np.float64)
    return float(np.sqrt(np.mean(x * x)))


# ===========================================================================
# 波形核心
# ===========================================================================
def saw_cycles(c):
    return 2.0 * (c - np.floor(c)) - 1.0


def pulse_cycles(c, pw=0.5):
    return np.where((c - np.floor(c)) < pw, 1.0, -1.0)


def sine_cycles(c):
    return np.sin(TWO_PI * c)


def tri_cycles(c):
    p = c - np.floor(c)
    return 4.0 * np.abs(p - 0.5) - 1.0


# ===========================================================================
# 鼓组 / 打击乐 one-shot（预生成后复用，带随机种子）
# ===========================================================================
def make_kick(seed: int = 0) -> np.ndarray:
    dur = 0.55
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = 48.0 + 120.0 * np.exp(-t / 0.032)          # 168 → 48 Hz 快速下滑
    ph = np.cumsum(f) / SR
    body = np.sin(TWO_PI * ph) * np.exp(-t / 0.145)
    body += 0.36 * np.sin(2 * TWO_PI * ph) * np.exp(-t / 0.050) + 0.16 * np.sin(3 * TWO_PI * ph) * np.exp(-t / 0.030)
    rng = np.random.default_rng(1000 + seed)
    nz = fft_filter(rng.standard_normal(n), "hp", 1800, 0.7, passes=2) * np.exp(-t / 0.004)
    out = np.tanh((body + 0.36 * nz) * 1.35) * 0.95
    out *= np.minimum(1.0, (dur - t) / 0.03)
    return out


def make_snare(seed: int = 0) -> np.ndarray:
    dur = 0.34
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(2000 + seed)
    nz = rng.standard_normal(n)
    nz_b = fft_filter(nz, "bp", 1900, 0.65, passes=2) * 0.95
    nz_h = fft_filter(nz, "hp", 5200, 0.7) * 0.35
    env = np.exp(-t / 0.075)
    body = 0.50 * np.sin(TWO_PI * 188 * t) * np.exp(-t / 0.055) + 0.22 * np.sin(TWO_PI * 305 * t) * np.exp(-t / 0.04)
    out = np.tanh((nz_b + nz_h) * env * 1.15 + body * 1.2) * 0.85
    out *= np.minimum(1.0, (dur - t) / 0.03)
    return out


def make_clap(seed: int = 0) -> np.ndarray:
    dur = 0.38
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(3000 + seed)
    nz = rng.standard_normal(n)
    nz = fft_filter(nz, "bp", 1350, 0.9, passes=2) + 0.45 * fft_filter(nz, "hp", 3000, 0.7)
    env = np.zeros(n)
    for k, d in enumerate([0.0, 0.010, 0.021, 0.033]):
        dt = t - d
        m = dt >= 0
        tau = 0.009 if k < 3 else 0.12
        env += m * np.exp(-np.maximum(dt, 0.0) / tau) * (0.65 if k < 3 else 1.0)
    env = np.minimum(env, 1.6)
    out = np.tanh(nz * env * 0.8) * 0.70
    out *= np.minimum(1.0, (dur - t) / 0.04)
    return out


def make_hat(seed: int = 0, open_: bool = False) -> np.ndarray:
    dur = 0.30 if open_ else 0.085
    tau = 0.095 if open_ else 0.018
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(4000 + seed)
    nz = rng.standard_normal(n)
    nz = fft_filter(nz, "hp", 7800, 0.8, passes=2) + 0.30 * fft_filter(nz, "bp", 10000, 2.0)
    env = np.minimum(1.0, t / 0.002) * np.exp(-t / tau)
    out = np.tanh(nz * env * 1.4) * 0.60
    out *= np.minimum(1.0, (dur - t) / 0.01)
    return out


def make_shaker(seed: int = 0) -> np.ndarray:
    dur = 0.06
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(4500 + seed)
    nz = fft_filter(rng.standard_normal(n), "bp", 6200, 1.1, passes=2)
    env = np.minimum(1.0, t / 0.004) * np.exp(-t / 0.028)
    out = np.tanh(nz * env * 1.2) * 0.5
    out *= np.minimum(1.0, (dur - t) / 0.01)
    return out


def make_crash(seed: int = 0, dur: float = 2.0) -> np.ndarray:
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(5000 + seed)
    nz = rng.standard_normal(n)
    nz = fft_filter(nz, "hp", 4200, 0.7, passes=2) + 0.5 * fft_filter(nz, "bp", 7000, 0.7)
    env = np.minimum(1.0, t / 0.004) * (0.65 * np.exp(-t / 0.22) + 0.35 * np.exp(-t / 0.75))
    out = np.tanh(nz * env * 1.2) * 0.50
    return out


def make_impact(seed: int = 0, dur: float = 2.6) -> np.ndarray:
    """drop 落点：次低频 boom + 噪声冲击，立体声。"""
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = 34.0 + 52.0 * np.exp(-t / 0.16)
    sub = np.sin(TWO_PI * np.cumsum(f) / SR) * np.exp(-t / 0.55)
    rng = np.random.default_rng(6000 + seed)
    nzL = rng.standard_normal(n)
    nzR = rng.standard_normal(n)
    lo = np.stack([fft_filter(nzL, "lp", 1600, 0.7), fft_filter(nzR, "lp", 1600, 0.7)]) * np.exp(-t / 0.5)
    hi = np.stack([fft_filter(nzL, "hp", 3500, 0.7), fft_filter(nzR, "hp", 3500, 0.7)]) * np.exp(-t / 0.35)
    out = np.tanh((sub[None, :] * 0.9 + lo * 0.35 + hi * 0.18) * 1.2)
    out *= np.minimum(1.0, (dur - t) / 0.3)
    return out


def make_riser(dur: float, seed: int = 0) -> np.ndarray:
    """噪声 + 上滑音 riser（立体声、去相关噪声），用于 build → drop。"""
    n = int(dur * SR)
    t = np.arange(n) / SR
    u = np.clip(t / dur, 0.0, 1.0)
    rng = np.random.default_rng(7000 + seed)
    env = u ** 2.3
    f = 240.0 * (3800.0 / 240.0) ** (u ** 1.7)
    tone = np.sin(TWO_PI * np.cumsum(f) / SR) * 0.16
    out = np.zeros((2, n))
    for ch in range(2):
        nz = rng.standard_normal(n)
        lo = fft_filter(nz, "lp", 900, 0.7)
        hi = fft_filter(nz, "hp", 1800, 0.7)
        swept = lo * (1.0 - u) + hi * u
        out[ch] = (swept * 0.72 + tone) * env
    out[:, -int(0.03 * SR):] *= np.linspace(1.0, 0.0, int(0.03 * SR))
    return out


# ===========================================================================
# 旋律乐器 one-shot
# ===========================================================================
def arp_note(freq: float, gate: float, amp: float = 1.0) -> np.ndarray:
    """16 分合成器 pluck：双 saw 去谐 + pulse，高频亮、衰减快。立体声。"""
    dur = gate + 0.16
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.0025) * np.exp(-t / 0.07) * np.clip((gate + 0.14 - t) / 0.14, 0.0, 1.0)
    cL = freq * (2.0 ** (-5.0 / 1200.0)) * t
    cR = freq * (2.0 ** (5.0 / 1200.0)) * t
    mid = 0.50 * saw_cycles(freq * t) + 0.35 * pulse_cycles(freq * t, 0.32) + 0.25 * sine_cycles(2.0 * freq * t)
    L = 0.55 * mid + 0.45 * saw_cycles(cL)
    R = 0.55 * mid + 0.45 * saw_cycles(cR)
    return np.stack([L * env * amp, R * env * amp])


def lead_note(freq: float, gate: float, amp: float = 1.0) -> np.ndarray:
    """主音 synth lead：双 saw 去谐 + pulse + sine，稍后进入 vibrato。立体声。"""
    dur = gate + 0.28
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.012) * (0.72 + 0.28 * np.exp(-t / 0.35)) * np.clip((gate + 0.22 - t) / 0.22, 0.0, 1.0)
    vib = 0.006 * np.sin(TWO_PI * 5.3 * t + 0.6) * np.clip((t - 0.12) / 0.18, 0.0, 1.0)
    base_cycles = np.cumsum(freq * (1.0 + vib) / SR)
    cL = base_cycles * (2.0 ** (-4.0 / 1200.0))
    cR = base_cycles * (2.0 ** (4.0 / 1200.0))

    def voice(c):
        return 0.48 * saw_cycles(c) + 0.30 * pulse_cycles(c, 0.36) + 0.18 * saw_cycles(c * 2.002) + 0.26 * sine_cycles(c)

    return np.stack([voice(cL) * env * amp, voice(cR) * env * amp])


def pad_note(freq: float, gate: float, amp: float = 1.0) -> np.ndarray:
    """温暖宽 pad：左右各自去谐 saw + triangle，慢起慢收。立体声。"""
    dur = gate + 0.45
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.clip(t / 0.16, 0.0, 1.0) ** 1.3 * np.clip((dur - t) / 0.42, 0.0, 1.0)
    cL1 = freq * (2.0 ** (-8.0 / 1200.0)) * t + 0.06 * np.sin(TWO_PI * 0.17 * t)
    cL2 = freq * (2.0 ** (-3.0 / 1200.0)) * t
    cR1 = freq * (2.0 ** (8.0 / 1200.0)) * t + 0.06 * np.sin(TWO_PI * 0.13 * t + 1.0)
    cR2 = freq * (2.0 ** (3.0 / 1200.0)) * t
    L = 0.50 * saw_cycles(cL1) + 0.40 * saw_cycles(cL2) + 0.20 * tri_cycles(freq * t)
    R = 0.50 * saw_cycles(cR1) + 0.40 * saw_cycles(cR2) + 0.20 * tri_cycles(freq * t)
    return np.stack([L * env, R * env]) * amp


def bass_note(freq: float, gate: float, amp: float = 1.0) -> np.ndarray:
    """单声道 bass：saw + pulse + 正弦 sub，短促有力（低通在总线上做）。"""
    dur = gate + 0.06
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.004) * (0.58 + 0.42 * np.exp(-t / 0.11)) * np.clip((gate + 0.05 - t) / 0.05, 0.0, 1.0)
    c = freq * t
    sig = 0.52 * saw_cycles(c) + 0.32 * pulse_cycles(c, 0.42) + 0.26 * sine_cycles(c) + 0.22 * saw_cycles(c * 1.006)
    return sig * env * amp


def bell_note(freq: float, gate: float, amp: float = 1.0) -> np.ndarray:
    """前奏/间奏的钟琴感音色。"""
    dur = gate + 0.35
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.005) * np.exp(-t / 0.32) * np.clip((gate + 0.30 - t) / 0.30, 0.0, 1.0)
    c = freq * t
    sig = 0.60 * sine_cycles(c) + 0.25 * sine_cycles(c * 2.0) + 0.12 * sine_cycles(c * 3.0) + 0.15 * tri_cycles(c)
    return sig * env * amp


# ===========================================================================
# 编曲数据（与 beatgrid 的和弦/段落一一对应）
# ===========================================================================
# 贝斯节奏：(16 分 step, 相对根音的半音偏移, gate 长度[step])
BASS_PATTERNS = {
    "intro_soft": [(0, 0, 2), (2, 0, 2), (4, 0, 2), (6, 12, 1), (8, 0, 2), (10, 0, 2), (12, 0, 2), (14, 12, 1)],
    "verse": [(0, 0, 2), (2, 0, 2), (4, 0, 2), (6, 12, 1), (8, 0, 2), (10, 0, 2), (12, 0, 2), (14, 12, 1)],
    "build": [(0, 0, 2), (2, 0, 2), (4, 0, 2), (6, 12, 1), (8, 0, 2), (10, 0, 2), (12, 0, 2), (14, 12, 1)],
    "gallop": [(s, 12 if (s % 4) == 2 else 0, 0.82) for s in range(16)],
    "break": [(0, 0, 3), (4, 0, 3), (8, 0, 3), (12, 12, 1), (14, 12, 1)],
    "outro": [(0, 0, 8), (8, 12, 4)],
    "outro_last": [(0, 0, 12)],
}

# arp 每小节 16 个 step 的取音顺序（0–4 索引 CHORDS[x]['arp']）；"half" 为 8 分版本 8 个音
ARP_PATTERNS = {
    "soft": [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1],
    "verse": [0, 1, 2, 3, 2, 1, 0, 1, 0, 1, 2, 3, 4, 3, 2, 1],
    "build": [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1],
    "chorus": [0, 2, 1, 3, 2, 4, 3, 1, 0, 2, 1, 3, 2, 4, 3, 2],
    "half": [0, 1, 2, 3, 4, 3, 2, 1],
}

# 主歌 lead：(小节偏移, 拍位置, MIDI, 时值[拍])
LEAD_VERSE = [
    (0, 0.0, 69, 0.9), (0, 1.5, 72, 0.45), (0, 2.5, 76, 0.9), (0, 3.5, 74, 0.45),
    (1, 0.0, 72, 0.9), (1, 1.5, 69, 0.45), (1, 2.5, 72, 0.9), (1, 3.5, 76, 0.45),
    (2, 0.0, 76, 0.9), (2, 1.5, 79, 0.45), (2, 2.5, 76, 0.9), (2, 3.5, 72, 0.45),
    (3, 0.0, 74, 1.4), (3, 2.0, 71, 0.45), (3, 2.5, 74, 0.9), (3, 3.5, 79, 0.45),
    (4, 0.0, 69, 0.9), (4, 1.5, 72, 0.45), (4, 2.5, 76, 0.9), (4, 3.5, 79, 0.45),
    (5, 0.0, 81, 0.9), (5, 1.5, 77, 0.45), (5, 2.5, 76, 0.9), (5, 3.5, 72, 0.45),
    (6, 0.0, 72, 0.9), (6, 1.5, 76, 0.45), (6, 2.5, 79, 0.9), (6, 3.5, 76, 0.45),
    (7, 0.0, 74, 1.4), (7, 2.0, 76, 0.45), (7, 2.5, 79, 0.9), (7, 3.5, 74, 0.45),
]

# 副歌 lead（8 小节，Am F C G ×2）
LEAD_CHORUS = [
    (0, 0.0, 76, 0.9), (0, 1.0, 76, 0.45), (0, 2.0, 74, 0.9), (0, 3.0, 72, 0.45), (0, 3.5, 76, 0.45),
    (1, 0.0, 77, 0.9), (1, 1.0, 76, 0.9), (1, 2.0, 72, 0.45), (1, 2.5, 74, 0.45), (1, 3.0, 76, 0.9),
    (2, 0.0, 79, 0.9), (2, 1.0, 76, 0.45), (2, 1.5, 79, 0.45), (2, 2.0, 76, 0.9), (2, 3.0, 72, 0.9),
    (3, 0.0, 74, 0.9), (3, 1.0, 71, 0.45), (3, 2.0, 74, 0.9), (3, 3.0, 79, 0.9),
    (4, 0.0, 81, 1.4), (4, 1.5, 79, 0.45), (4, 2.0, 76, 0.9), (4, 3.0, 74, 0.45), (4, 3.5, 76, 0.45),
    (5, 0.0, 77, 0.9), (5, 1.0, 76, 0.45), (5, 1.5, 74, 0.45), (5, 2.0, 72, 1.4), (5, 3.5, 74, 0.45),
    (6, 0.0, 76, 0.9), (6, 1.0, 79, 0.45), (6, 1.5, 76, 0.45), (6, 2.0, 74, 0.9), (6, 3.0, 72, 0.45), (6, 3.5, 74, 0.45),
    (7, 0.0, 74, 0.9), (7, 1.0, 79, 0.9), (7, 2.0, 74, 0.9), (7, 3.0, 71, 0.45), (7, 3.5, 74, 0.45),
]

# 间奏 lead（4 小节）
LEAD_BREAK = [
    (0, 0.0, 76, 1.4), (0, 2.0, 72, 0.9), (0, 3.0, 76, 0.9),
    (1, 0.0, 77, 1.4), (1, 2.0, 72, 0.9), (1, 3.0, 69, 0.9),
    (2, 0.0, 76, 1.4), (2, 2.0, 79, 0.9), (2, 3.0, 76, 0.9),
    (3, 0.0, 74, 1.4), (3, 2.0, 71, 0.9), (3, 3.0, 74, 1.4),
]

# 前奏/尾声 bell（小节, 拍, MIDI, 时值[拍]）
BELL_INTRO = [
    (0, 0.0, 81, 1.6), (0, 2.0, 76, 1.2), (0, 3.0, 79, 0.9),
    (1, 0.0, 84, 1.6), (1, 2.0, 79, 1.2), (1, 3.0, 76, 0.9),
    (2, 0.0, 76, 1.6), (2, 2.0, 72, 1.2), (2, 3.0, 76, 0.9),
    (3, 0.0, 74, 1.6), (3, 2.0, 79, 1.2), (3, 3.0, 83, 0.9),
]
BELL_OUTRO = [(40, 0.0, 81, 1.8), (40, 2.0, 76, 1.4), (41, 0.0, 84, 2.4)]
LEAD_OUTRO = [(40, 0.0, 76, 1.4), (40, 2.0, 79, 1.4), (41, 0.0, 81, 2.6)]


def arp_cutoffs():
    """每小节的 arp 低通截止频率，用于"滤波器慢慢打开"的自动化。"""
    table = {
        "intro": [700, 850, 1100, 1400],
        "verse": [1700] * 8,
        "build": [1750, 2100, 2800, 3900],
        "chorus": [4100] * 8,
        "break": [1200] * 4,
        "build2": [1850, 2250, 3000, 4200],
        "finalChorus": [4600] * 8,
        "outro": [1600, 850],
    }
    cut = np.empty(N)
    for bar in range(BARS):
        sec = section_at_bar(bar)
        local = bar - sec["start_bar"]
        c = table[sec["name"]][local]
        cut[int(round(bar * BAR * SR)): int(round((bar + 1) * BAR * SR))] = c
    # 50ms 平滑，避免小节边界的突变
    win = int(0.05 * SR)
    kernel = np.hanning(win)
    kernel /= kernel.sum()
    cut = np.convolve(cut, kernel, mode="same")
    return cut


def sidechain_env(kick_times, depth: float, tau: float = 0.10) -> np.ndarray:
    """kick 触发侧链：每个 kick 后按 exp 衰减回落，多个 kick 取最小值。"""
    env = np.ones(N)
    span = int(0.75 * SR)
    dt = np.arange(span) / SR
    dip = 1.0 - depth * np.exp(-dt / tau)
    for kt in kick_times:
        i0 = int(round(kt * SR))
        i1 = min(N, i0 + span)
        if i1 > i0:
            env[i0:i1] = np.minimum(env[i0:i1], dip[: i1 - i0])
    return env


def ping_pong(sig: np.ndarray, delay_s: float, feedback: float = 0.38, wet: float = 0.30, taps: int = 5) -> np.ndarray:
    """把单声道摘要做成乒乓延迟（只返回 wet）。"""
    d = int(round(delay_s * SR))
    out = np.zeros_like(sig)
    mono = sig.mean(axis=0)
    for k in range(1, taps + 1):
        g = wet * (feedback ** (k - 1))
        if d * k >= N:
            break
        sh = np.zeros(N)
        sh[d * k:] = mono[: N - d * k]
        gl, gr = pan_gains(-0.55 if k % 2 else 0.55)
        out[0] += sh * g * gl
        out[1] += sh * g * gr
    return out


def make_reverb_ir(seconds: float = 1.9, seed: int = 11, decay: float = 0.5) -> np.ndarray:
    n = int(seconds * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(seed)
    ir = rng.standard_normal((2, n)) * np.exp(-t / decay)
    ir = fft_filter(ir, "lp", 4200, 0.7)
    ir = fft_filter(ir, "hp", 260, 0.7)
    pre = int(0.022 * SR)
    ir = np.concatenate([np.zeros((2, pre)), ir], axis=1)[:, :n]
    ir /= np.sqrt((ir ** 2).sum(axis=1, keepdims=True)).mean()
    return ir


def reverb_wet(x: np.ndarray, ir: np.ndarray) -> np.ndarray:
    out = np.zeros_like(x)
    for ch in range(2):
        out[ch] = fft_convolve(x[ch], ir[ch])
    return out


# ===========================================================================
# 编曲：逐小节把音符写进各音轨
# ===========================================================================
def render(stems: bool = False):
    t_start = time.time()
    kick_bus = np.zeros((2, N))
    snare_bus = np.zeros((2, N))
    hats_bus = np.zeros((2, N))
    fx_bus = np.zeros((2, N))
    bass_mono = np.zeros(N)
    arp_raw = np.zeros((2, N))
    pad_raw = np.zeros((2, N))
    lead_raw = np.zeros((2, N))
    bell_raw = np.zeros((2, N))

    # 预生成 one-shot 库
    kicks = [make_kick(i) for i in range(3)]
    snares = [make_snare(i) for i in range(4)]
    claps = [make_clap(i) for i in range(2)]
    hats = [make_hat(i, False) for i in range(4)]
    ohats = [make_hat(i, True) for i in range(2)]
    shakers = [make_shaker(i) for i in range(3)]
    crashes = [make_crash(i) for i in range(2)]
    impacts = [make_impact(i) for i in range(2)]
    print(f"  one-shots ready ({time.time() - t_start:.1f}s)")

    kick_times = []

    def add_kick(bar, step, gain, idx=0):
        tt = t_at(bar, step)
        add_mono(kick_bus, tt, kicks[idx % len(kicks)], gain, 0.0)
        kick_times.append(tt)

    def add_snare(bar, step, gain, idx=0, pan=0.0):
        add_mono(snare_bus, t_at(bar, step), snares[idx % len(snares)], gain, pan)

    def add_clap(bar, step, gain, idx=0):
        add_mono(snare_bus, t_at(bar, step), claps[idx % len(claps)], gain, 0.0)

    def add_hat(bar, step, gain, open_=False, pan=None):
        if open_:
            add_mono(hats_bus, t_at(bar, step), ohats[(bar + step) % len(ohats)], gain, 0.22 if pan is None else pan)
        else:
            add_mono(hats_bus, t_at(bar, step), hats[(bar + step) % len(hats)], gain, (0.20 if step % 2 else -0.14) if pan is None else pan)

    def add_shaker(bar, step, gain):
        add_mono(hats_bus, t_at(bar, step), shakers[(bar + step) % len(shakers)], gain, 0.32 if step % 4 else -0.30)

    def add_crash(bar, gain, dur=2.0, seed=0):
        add_mono(fx_bus, t_at(bar, 0), make_crash(seed, dur), gain, 0.0)

    def add_impact(bar, gain, seed=0):
        add_stereo(fx_bus, t_at(bar, 0), impacts[seed % len(impacts)], gain)

    def add_riser(start_bar, end_bar, gain, seed=0):
        dur = (end_bar - start_bar) * BAR
        add_stereo(fx_bus, t_at(start_bar), make_riser(dur, seed), gain)

    for bar in range(BARS):
        sec = section_at_bar(bar)
        name = sec["name"]
        local = bar - sec["start_bar"]
        chord = CHORDS[chord_at(bar)]

        # ------------------------------------------------------------------
        # kick
        # ------------------------------------------------------------------
        if name == "intro":
            if bar < 2:
                for s in (0, 2, 8, 10):           # 心跳 lub-dub
                    add_kick(bar, s, 0.44 if s in (0, 8) else 0.34, s)
            else:
                for s in (0, 4, 8, 12):
                    add_kick(bar, s, 0.72, s)
        elif name == "verse":
            for s in (0, 4, 8, 12):
                add_kick(bar, s, 0.92, s)
        elif name in ("build", "build2"):
            steps = (0, 4, 8, 12) if local < 3 else (0, 4)
            for s in steps:
                add_kick(bar, s, 0.92, s)
        elif name in ("chorus", "finalChorus"):
            for s in (0, 4, 8, 12):
                add_kick(bar, s, 1.0, s)
        elif name == "break":
            for s in (0, 2, 8, 10):               # 心跳
                add_kick(bar, s, 0.68 if s in (0, 8) else 0.54, s)
        elif name == "outro":
            if bar == 40:
                for s in (0, 4, 8, 12):
                    add_kick(bar, s, 0.74, s)
            else:
                for s in (0, 2, 8, 10):           # 渐弱的心跳收尾
                    add_kick(bar, s, 0.42 if s in (0, 8) else 0.32, s)

        # ------------------------------------------------------------------
        # snare / clap / fills
        # ------------------------------------------------------------------
        if name == "verse":
            for s in (4, 12):
                add_snare(bar, s, 0.78, bar + s)
        elif name in ("chorus", "finalChorus"):
            for s in (4, 12):
                add_snare(bar, s, 0.90, bar + s)
                add_clap(bar, s, 0.58, bar + s)
            if name == "finalChorus":
                for s in (7, 15):
                    add_snare(bar, s, 0.30, bar + s, 0.12)
            if bar in (23, 39):                   # 段尾 fill
                for i, s in enumerate((13, 14, 15)):
                    add_snare(bar, s, 0.45 + 0.12 * i, bar + i)
        elif name in ("build", "build2"):
            if local < 3:
                for s in (4, 12):
                    add_snare(bar, s, 0.86, bar + s)
            else:
                for s in range(16):               # 16 分 snare roll 渐强
                    add_snare(bar, s, 0.30 + 0.62 * (s / 15.0), bar + s)
                    if s >= 12:                   # 最后一拍叠 32 分
                        add_snare(bar, s + 0.5, 0.50 + 0.10 * (s - 12), bar + s + 1)
        elif name == "break":
            add_snare(bar, 4, 0.26, bar)
            add_clap(bar, 12, 0.56, bar)

        # ------------------------------------------------------------------
        # hats / shaker / open hat
        # ------------------------------------------------------------------
        if name == "intro":
            if bar == 0:
                pass
            elif bar == 1:
                for s in (0, 2, 4, 6, 8, 10, 12, 14):
                    add_hat(bar, s, 0.22 if s % 4 == 0 else 0.15)
            else:
                for s in range(16):
                    add_hat(bar, s, 0.28 if s % 4 == 0 else (0.19 if s % 2 == 0 else 0.11))
        elif name == "verse":
            for s in range(16):
                g = 0.50 if s % 4 == 0 else (0.34 if s % 2 == 0 else 0.20)
                add_hat(bar, s, g)
            if bar >= 8:
                for s in (2, 6, 10, 14):
                    add_hat(bar, s, 0.22, open_=True)
        elif name in ("build", "build2"):
            k = local / 3.0
            for s in range(16):
                g = (0.52 + 0.14 * k) if s % 4 == 0 else ((0.35 + 0.11 * k) if s % 2 == 0 else (0.20 + 0.09 * k))
                add_hat(bar, s, g)
            for s in (2, 6, 10, 14):
                add_hat(bar, s, 0.26 + 0.10 * k, open_=True)
        elif name in ("chorus", "finalChorus"):
            boost = 1.0 if name == "chorus" else 1.08
            for s in range(16):
                g = (0.58 if s % 4 == 0 else (0.42 if s % 2 == 0 else 0.26)) * boost
                add_hat(bar, s, g)
            for s in (2, 6, 10, 14):
                add_hat(bar, s, 0.30 * boost, open_=True)
            for s in (2, 6, 10, 14):
                add_shaker(bar, s, 0.20 * boost)
            if name == "finalChorus":
                for s in range(1, 16, 2):
                    add_shaker(bar, s, 0.10)
        elif name == "break":
            for s in range(0, 16, 2):
                add_hat(bar, s, 0.24 if s % 4 == 0 else 0.16)
            add_hat(bar, 14, 0.20, open_=True)
            for s in (2, 6, 10, 14):
                add_shaker(bar, s, 0.10)
        elif name == "outro":
            if bar == 40:
                for s in range(16):
                    add_hat(bar, s, 0.48 if s % 4 == 0 else (0.32 if s % 2 == 0 else 0.18))
                for s in (2, 6, 10, 14):
                    add_hat(bar, s, 0.26, open_=True)
            else:
                for s in range(0, 16, 2):
                    add_hat(bar, s, 0.20 if s < 8 else 0.12)

        # ------------------------------------------------------------------
        # bass
        # ------------------------------------------------------------------
        bp = None
        bg = 0.0
        if name == "intro" and bar >= 2:
            bp, bg = BASS_PATTERNS["intro_soft"], 0.46
        elif name == "verse":
            bp, bg = BASS_PATTERNS["verse"], 0.82
        elif name == "build":
            bp, bg = (BASS_PATTERNS["build"], 0.92) if local < 2 else (BASS_PATTERNS["gallop"], 0.94)
        elif name == "chorus":
            bp, bg = BASS_PATTERNS["gallop"], 0.98
        elif name == "break":
            bp, bg = BASS_PATTERNS["break"], 0.66
        elif name == "build2":
            bp, bg = (BASS_PATTERNS["build"], 0.90) if local < 2 else (BASS_PATTERNS["gallop"], 0.96)
        elif name == "finalChorus":
            bp, bg = BASS_PATTERNS["gallop"], 1.06
        elif name == "outro":
            bp = BASS_PATTERNS["outro"] if bar == 40 else BASS_PATTERNS["outro_last"]
            bg = 0.82 if bar == 40 else 0.55
        if bp:
            for s, off, gate in bp:
                acc = 1.0 if s % 4 == 0 else (0.86 if s % 2 == 0 else 0.74)
                gate_s = max(0.03, gate * STEP - 0.006)
                add_mono(bass_mono, t_at(bar, s), bass_note(hz(chord["root"] + off), gate_s, acc), bg)

        # ------------------------------------------------------------------
        # pad（每小节一个和弦，4 声部）
        # ------------------------------------------------------------------
        pad_gain = {"intro": 0.25, "verse": 0.27, "build": 0.28, "chorus": 0.29, "break": 0.38,
                    "build2": 0.29, "finalChorus": 0.31, "outro": 0.27}[name]
        if name == "outro":
            pad_gain *= 1.0 if bar == 40 else 0.75
        for m in chord["pad"]:
            add_stereo(pad_raw, t_at(bar, 0), pad_note(hz(m), BAR - 0.02, 1.0), pad_gain)

        # ------------------------------------------------------------------
        # arp
        # ------------------------------------------------------------------
        half = name == "break" or (name == "outro" and bar == 41)
        if name == "intro":
            pat = ARP_PATTERNS["soft"] if bar < 2 else ARP_PATTERNS["verse"]
            ag = 0.30 + 0.05 * bar
            half = False
        elif name == "verse":
            pat, ag = ARP_PATTERNS["verse"], 0.74
        elif name == "build":
            pat = ARP_PATTERNS["verse"] if local < 2 else ARP_PATTERNS["build"]
            ag = 0.90 if local < 2 else 0.98
        elif name == "chorus":
            pat, ag = ARP_PATTERNS["chorus"], 0.88
        elif name == "break":
            pat, ag = ARP_PATTERNS["half"], 0.74
            half = True
        elif name == "build2":
            pat = ARP_PATTERNS["verse"] if local < 2 else ARP_PATTERNS["build"]
            ag = 0.86 if local < 2 else 1.00
        elif name == "finalChorus":
            pat, ag = ARP_PATTERNS["chorus"], 1.02
        elif name == "outro":
            pat, ag = ARP_PATTERNS["half"], 0.54 if bar == 40 else 0.32
            half = True
        else:
            pat, ag = ARP_PATTERNS["verse"], 0.7
        steps = range(0, 16, 2) if half else range(16)
        for i, s in enumerate(steps):
            idx = pat[i % len(pat)]
            note_midi = chord["arp"][idx]
            vel = 1.0 if s % 4 == 0 else (0.86 if s % 2 == 0 else 0.72)
            gate = (1.7 if half else 0.85) * STEP
            add_stereo(arp_raw, t_at(bar, s), arp_note(hz(note_midi), gate, 1.0), ag * vel)

        # ------------------------------------------------------------------
        # bell（前奏 / 尾声）
        # ------------------------------------------------------------------
        if name == "intro":
            for (b, beat, midi, dur_beats) in BELL_INTRO:
                if b == bar:
                    add_mono(bell_raw, t_at(bar, 0) + beat * BEAT, bell_note(hz(midi), dur_beats * BEAT - 0.03, 1.0),
                             0.55, -0.25 if (beat * 2) % 2 == 0 else 0.25)
        elif name == "outro":
            for (b, beat, midi, dur_beats) in BELL_OUTRO:
                if b == bar:
                    add_mono(bell_raw, t_at(bar, 0) + beat * BEAT, bell_note(hz(midi), dur_beats * BEAT - 0.03, 1.0),
                             0.72, -0.2)

        # ------------------------------------------------------------------
        # lead
        # ------------------------------------------------------------------
        if name == "verse":
            for (b, beat, midi, dur_beats) in LEAD_VERSE:
                if b == local:
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi), dur_beats * BEAT - 0.02, 1.0), 0.76)
        elif name == "chorus":
            for (b, beat, midi, dur_beats) in LEAD_CHORUS:
                if b == local:
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi), dur_beats * BEAT - 0.02, 1.0), 0.86)
        elif name == "break":
            for (b, beat, midi, dur_beats) in LEAD_BREAK:
                if b == local:
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi), dur_beats * BEAT - 0.02, 1.0), 0.72)
        elif name == "finalChorus":
            for (b, beat, midi, dur_beats) in LEAD_CHORUS:
                if b == local:
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi), dur_beats * BEAT - 0.02, 1.0), 0.98)
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi + 12), dur_beats * BEAT - 0.02, 1.0), 0.40)
        elif name == "outro":
            for (b, beat, midi, dur_beats) in LEAD_OUTRO:
                if b == bar:
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi), dur_beats * BEAT - 0.02, 1.0), 0.58)

    # ----------------------------------------------------------------------
    # 段落级 FX：crash / impact / riser
    # ----------------------------------------------------------------------
    add_crash(4, 0.30, 1.8, 0)
    add_crash(12, 0.18, 1.2, 1)
    add_crash(16, 0.50, 2.2, 0)
    add_crash(24, 0.26, 1.8, 1)
    add_crash(28, 0.20, 1.4, 0)
    add_crash(32, 0.56, 2.4, 1)
    add_crash(40, 0.38, 2.4, 0)
    add_impact(4, 0.30, 0)
    add_impact(16, 0.58, 0)
    add_impact(24, 0.36, 1)
    add_impact(32, 0.72, 0)
    add_impact(40, 0.48, 1)
    add_riser(3, 4, 0.22, 1)
    add_riser(14, 16, 0.42, 2)
    add_riser(30, 32, 0.46, 3)
    print(f"  arrangement written ({time.time() - t_start:.1f}s)")

    # ======================================================================
    # 总线处理
    # ======================================================================
    # ---- arp：三段滤波 + 逐小节滤波自动化 + 乒乓延迟 + 侧链 ----
    cut = arp_cutoffs()
    dark = fft_filter(arp_raw, "lp", 750, 0.707, passes=2)
    mid = fft_filter(arp_raw, "lp", 1700, 0.707, passes=2)
    bright = fft_filter(arp_raw, "lp", 4200, 0.707, passes=2)
    w_dark = np.clip((1700.0 - cut) / (1700.0 - 750.0), 0.0, 1.0)
    w_bright = np.clip((cut - 1700.0) / (4200.0 - 1700.0), 0.0, 1.0)
    w_mid = np.clip(1.0 - w_dark - w_bright, 0.0, 1.0)
    arp_proc = dark * w_dark[None, :] + mid * w_mid[None, :] + bright * w_bright[None, :]
    arp_proc = fft_filter(arp_proc, "hp", 160, 0.707)
    arp_proc = arp_proc + ping_pong(arp_proc, 3.0 * STEP, feedback=0.36, wet=0.26)   # 附点 8 分乒乓
    arp_proc *= sidechain_env(kick_times, 0.50, 0.10)[None, :]

    # ---- pad：低通 + 高通 + 侧链 ----
    pad_proc = fft_filter(pad_raw, "lp", 1200, 0.707, passes=2)
    pad_proc = fft_filter(pad_proc, "hp", 150, 0.707)
    pad_proc *= sidechain_env(kick_times, 0.58, 0.11)[None, :]

    # ---- bass：低通 + 高通 + 侧链 ----
    bass_proc = fft_filter(bass_mono, "lp", 860, 0.707, passes=2)
    bass_proc = fft_filter(bass_proc, "hp", 36, 0.707)
    bass_proc *= sidechain_env(kick_times, 0.34, 0.09)
    bass_st = np.stack([bass_proc, bass_proc]) * 0.7071 * 1.35

    # ---- lead：高通 + 低通 + 乒乓延迟 + 侧链 ----
    lead_proc = fft_filter(lead_raw, "hp", 220, 0.707)
    lead_proc = fft_filter(lead_proc, "lp", 3600, 0.707, passes=2)
    lead_proc = lead_proc + ping_pong(lead_proc, 3.0 * STEP, feedback=0.40, wet=0.24)
    lead_proc *= sidechain_env(kick_times, 0.18, 0.10)[None, :]

    # ---- bell：高通 + 乒乓延迟 ----
    bell_proc = fft_filter(bell_raw, "hp", 380, 0.707)
    bell_proc = fft_filter(bell_proc, "lp", 5200, 0.707)
    bell_proc = bell_proc + ping_pong(bell_proc, 3.0 * STEP, feedback=0.42, wet=0.34)

    # ---- 鼓组总线：轻微高通 + 软削波 ----
    kick_proc = fft_filter(kick_bus, "hp", 28, 0.707)
    snare_proc = fft_filter(snare_bus, "hp", 90, 0.707)
    hats_proc = fft_filter(hats_bus, "hp", 320, 0.707)

    # ---- 混响 send ----
    ir = make_reverb_ir()
    send = pad_proc * 0.36 + arp_proc * 0.24 + lead_proc * 0.20 + bell_proc * 0.42 + snare_proc * 0.10
    rev = reverb_wet(send, ir)

    # ======================================================================
    # 混音 / 母带
    # ======================================================================
    stems_dict = {
        "kick": kick_proc * MIX["kick"],
        "snare": snare_proc * MIX["snare"],
        "hats": hats_proc * MIX["hats"],
        "bass": bass_st * MIX["bass"],
        "arp": arp_proc * MIX["arp"],
        "pad": pad_proc * MIX["pad"],
        "lead": lead_proc * MIX["lead"],
        "bell": bell_proc * MIX["bell"],
        "fx": fx_bus * MIX["fx"],
        "reverb": rev * MIX["reverb"],
    }
    if stems:
        print("  stem RMS (pre-master):")
        for k, v in stems_dict.items():
            print(f"    {k:<7} rms={db(rms(v)):6.1f} dBFS  peak={db(float(np.abs(v).max())):6.1f} dBFS")

    mix = sum(stems_dict.values())
    mix -= mix.mean(axis=1, keepdims=True)

    # 开头 10ms 淡入，结尾 1.4s 余弦淡出（保证尾部干净）
    fade_in = int(0.010 * SR)
    mix[:, :fade_in] *= np.linspace(0.0, 1.0, fade_in) ** 2
    fade_out = int(1.4 * SR)
    mix[:, -fade_out:] *= (0.5 + 0.5 * np.cos(np.linspace(0.0, math.pi, fade_out))) ** 1.2

    # 软限幅：先峰值归一化，再 tanh 轻微饱和，最后归一到 -1 dBFS
    peak = float(np.abs(mix).max())
    mix_n = mix / max(peak, 1e-9)
    drive = 1.25
    mix_sat = np.tanh(mix_n * drive) / math.tanh(drive)
    mix_sat /= max(float(np.abs(mix_sat).max()), 1e-9)
    target = 10.0 ** (TARGET_PEAK_DBFS / 20.0)
    mix_out = mix_sat * target
    print(f"  master: pre-peak={db(peak):.1f} dBFS pre-rms={db(rms(mix)):.1f} dBFS -> saturation drive={drive}, "
          f"peak={db(float(np.abs(mix_out).max())):.2f} dBFS, rms={db(rms(mix_out)):.1f} dBFS ({time.time() - t_start:.1f}s)")
    return mix_out, kick_times


def section_rms(mix: np.ndarray):
    rows = []
    for sec in SECTIONS:
        a, b = section_times(sec)
        i0, i1 = int(round(a * SR)), int(round(b * SR))
        rows.append((sec["name"], db(rms(mix[:, i0:i1]))))
    return rows


def write_wav(mix: np.ndarray):
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    pcm_f = mix.T * 32767.0
    clipped = int(np.sum((pcm_f > 32767.0) | (pcm_f < -32768.0)))
    pcm = np.clip(np.round(pcm_f), -32768, 32767).astype("<i2")
    with wave.open(str(OUT_WAV), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    return clipped


def main():
    ap = argparse.ArgumentParser(description="Generate Beat Duel original song (song.wav)")
    ap.add_argument("--stems", action="store_true", help="print per-stem RMS before mastering")
    args = ap.parse_args()

    print(">> Heartbeat Overdrive - generating (126 BPM, 42 bars = 80.0 s)")
    mix, kick_times = render(stems=args.stems)
    clipped = write_wav(mix)
    size = OUT_WAV.stat().st_size
    sec_rows = section_rms(mix)

    print("  section RMS:")
    for name, val in sec_rows:
        lo, hi = SECTION_RMS_TARGET[name]
        ok = "ok" if lo <= val <= hi else "CHECK"
        print(f"    {name:<12} {val:6.1f} dBFS  (target {lo:.1f}..{hi:.1f})  {ok}")
    peak_db = db(float(np.abs(mix).max()))
    rms_db = db(rms(mix))
    print(f"  wrote {OUT_WAV}  ({size / 1_000_000:.2f} MB, {size / 1024 / 1024:.2f} MiB)")
    print(f"  duration={N / SR:.3f}s  peak={peak_db:.2f} dBFS  rms={rms_db:.1f} dBFS  int16-clipped={clipped}")
    if clipped:
        print("  WARNING: clipped samples detected!")
    if size > 15 * 1024 * 1024:
        print("  WARNING: file exceeds 15 MB!")


if __name__ == "__main__":
    main()
