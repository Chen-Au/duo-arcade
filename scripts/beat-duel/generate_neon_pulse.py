#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
心跳节拍 BEAT DUEL — Season 2 第二首原创曲《Neon Pulse · 霓虹脉冲》
====================================================================
纯 numpy 合成（无版权音乐 / 无采样 / 无外部素材）。
152 BPM · D 小调（Dm–Bb–F–C）· 46 小节 = 72.632 秒 → 44.1 kHz / 16-bit / stereo WAV
  public/audio/games/beat-duel/song-neon-pulse.wav

风格与《Heartbeat Overdrive》（126 BPM synthwave）明显不同：Drum & Bass / Hyperpop。
  - 碎拍：2-step kick + 2/4 重拍 snare + 16 分 ghost snare + 16 分 hats / ride / open hat
  - 低音：rolling sub + 去谐 Reese 锯齿层（drop / break）
  - 高能：supersaw 和弦 pad、off-beat chord stab、16 分高亮 arp、超流行 pluck lead、formant 人声感合成
  - 段落（bars）：intro 0–3 / verse 4–11 / build 12–15 / chorus(drop) 16–23 / break 24–27 /
                  build2 28–31 / finalChorus 32–43（3 轮 4 小节，12 bars）/ outro 44–45

用法：
    python scripts/beat-duel/generate_neon_pulse.py            # 生成 WAV 并打印指标
    python scripts/beat-duel/generate_neon_pulse.py --stems    # 额外打印各音轨 RMS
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
from beatgrid_neon import (  # noqa: E402
    BAR, BARS, BEAT, BPM, CHORDS, DURATION, N, SECTIONS, SR, STEP,
    chord_at, section_at_bar, section_times,
)

TWO_PI = 2.0 * math.pi
ROOT = HERE.parents[1]
OUT_DIR = ROOT / "public" / "audio" / "games" / "beat-duel"
OUT_WAV = OUT_DIR / "song-neon-pulse.wav"
TARGET_PEAK_DBFS = -1.0

MIX = {
    "kick": 0.62,
    "snare": 0.95,
    "hats": 1.48,
    "sub": 0.64,
    "reese": 0.74,
    "arp": 0.95,
    "pad": 0.44,
    "lead": 0.86,
    "stab": 0.95,
    "vox": 1.12,
    "fx": 0.64,
    "reverb": 0.36,
}

SECTION_RMS_TARGET = {
    "intro": (-22.5, -17.5),
    "verse": (-18.0, -14.0),
    "build": (-17.0, -12.5),
    "chorus": (-15.5, -12.0),
    "break": (-20.0, -16.0),
    "build2": (-17.0, -12.5),
    "finalChorus": (-15.0, -11.5),
    "outro": (-22.0, -16.5),
}


# ===========================================================================
# 基础工具（与 generate_song.py 同一套 numpy 合成思路）
# ===========================================================================
def hz(midi: float) -> float:
    return 440.0 * (2.0 ** ((midi - 69) / 12.0))


def t_at(bar: int, step: float = 0.0) -> float:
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
# 鼓组 / 打击乐 one-shot
# ===========================================================================
def make_kick(seed: int = 0) -> np.ndarray:
    """更紧、更硬的 DnB kick：185 → 54 Hz，短 pitch/amp 衰减 + click。"""
    dur = 0.44
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = 54.0 + 132.0 * np.exp(-t / 0.026)
    ph = np.cumsum(f) / SR
    body = np.sin(TWO_PI * ph) * np.exp(-t / 0.125)
    body += 0.40 * np.sin(2 * TWO_PI * ph) * np.exp(-t / 0.045) + 0.18 * np.sin(3 * TWO_PI * ph) * np.exp(-t / 0.026)
    rng = np.random.default_rng(1100 + seed)
    nz = fft_filter(rng.standard_normal(n), "hp", 2400, 0.7, passes=2) * np.exp(-t / 0.0035)
    out = np.tanh((body + 0.42 * nz) * 1.45) * 0.95
    out *= np.minimum(1.0, (dur - t) / 0.03)
    return out


def make_snare(seed: int = 0, ghost: bool = False) -> np.ndarray:
    """明亮 DnB snare；ghost=True 时更短更轻（16 分 ghost note）。"""
    dur = 0.30 if not ghost else 0.14
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(2100 + seed + (50 if ghost else 0))
    nz = rng.standard_normal(n)
    nz_b = fft_filter(nz, "bp", 2100, 0.55, passes=2) * 1.0
    nz_h = fft_filter(nz, "hp", 5800, 0.7) * 0.5
    env = np.exp(-t / (0.075 if not ghost else 0.032))
    body = 0.46 * np.sin(TWO_PI * 205 * t) * np.exp(-t / (0.05 if not ghost else 0.025))
    body += 0.22 * np.sin(TWO_PI * 330 * t) * np.exp(-t / 0.035)
    out = np.tanh((nz_b + nz_h) * env * 1.2 + body * 1.15) * (0.88 if not ghost else 0.55)
    out *= np.minimum(1.0, (dur - t) / 0.025)
    return out


def make_clap(seed: int = 0) -> np.ndarray:
    dur = 0.36
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(3100 + seed)
    nz = rng.standard_normal(n)
    nz = fft_filter(nz, "bp", 1500, 0.85, passes=2) + 0.5 * fft_filter(nz, "hp", 3600, 0.7)
    env = np.zeros(n)
    for k, d in enumerate([0.0, 0.009, 0.019, 0.030]):
        dt = t - d
        mask = dt >= 0
        tau = 0.008 if k < 3 else 0.10
        env += mask * np.exp(-np.maximum(dt, 0.0) / tau) * (0.62 if k < 3 else 1.0)
    env = np.minimum(env, 1.55)
    out = np.tanh(nz * env * 0.85) * 0.68
    out *= np.minimum(1.0, (dur - t) / 0.04)
    return out


def make_hat(seed: int = 0, open_: bool = False) -> np.ndarray:
    dur = 0.22 if open_ else 0.065
    tau = 0.070 if open_ else 0.013
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(4100 + seed)
    nz = rng.standard_normal(n)
    nz = fft_filter(nz, "hp", 8500, 0.8, passes=2) + 0.35 * fft_filter(nz, "bp", 11000, 2.2)
    env = np.minimum(1.0, t / 0.0015) * np.exp(-t / tau)
    out = np.tanh(nz * env * 1.45) * 0.60
    out *= np.minimum(1.0, (dur - t) / 0.008)
    return out


def make_ride(seed: int = 0) -> np.ndarray:
    dur = 0.20
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(4600 + seed)
    nz = rng.standard_normal(n)
    nz = fft_filter(nz, "bp", 9200, 2.6, passes=2) + 0.4 * fft_filter(nz, "hp", 7000, 0.8)
    env = np.minimum(1.0, t / 0.002) * np.exp(-t / 0.045)
    out = np.tanh(nz * env * 1.3) * 0.38
    out *= np.minimum(1.0, (dur - t) / 0.02)
    return out


def make_shaker(seed: int = 0) -> np.ndarray:
    dur = 0.055
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(4700 + seed)
    nz = fft_filter(rng.standard_normal(n), "bp", 6800, 1.2, passes=2)
    env = np.minimum(1.0, t / 0.003) * np.exp(-t / 0.024)
    out = np.tanh(nz * env * 1.25) * 0.5
    out *= np.minimum(1.0, (dur - t) / 0.008)
    return out


def make_crash(seed: int = 0, dur: float = 2.0) -> np.ndarray:
    n = int(dur * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(5100 + seed)
    nz = rng.standard_normal(n)
    nz = fft_filter(nz, "hp", 4600, 0.7, passes=2) + 0.5 * fft_filter(nz, "bp", 7600, 0.7)
    env = np.minimum(1.0, t / 0.003) * (0.65 * np.exp(-t / 0.19) + 0.35 * np.exp(-t / 0.7))
    return np.tanh(nz * env * 1.25) * 0.48


def make_impact(seed: int = 0, dur: float = 2.2) -> np.ndarray:
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = 38.0 + 60.0 * np.exp(-t / 0.12)
    sub = np.sin(TWO_PI * np.cumsum(f) / SR) * np.exp(-t / 0.42)
    rng = np.random.default_rng(6100 + seed)
    nzL, nzR = rng.standard_normal(n), rng.standard_normal(n)
    lo = np.stack([fft_filter(nzL, "lp", 1700, 0.7), fft_filter(nzR, "lp", 1700, 0.7)]) * np.exp(-t / 0.4)
    hi = np.stack([fft_filter(nzL, "hp", 3200, 0.7), fft_filter(nzR, "hp", 3200, 0.7)]) * np.exp(-t / 0.28)
    out = np.tanh((sub[None, :] * 0.85 + lo * 0.38 + hi * 0.2) * 1.2)
    out *= np.minimum(1.0, (dur - t) / 0.28)
    return out


def make_riser(dur: float, seed: int = 0) -> np.ndarray:
    n = int(dur * SR)
    t = np.arange(n) / SR
    u = np.clip(t / dur, 0.0, 1.0)
    rng = np.random.default_rng(7100 + seed)
    env = u ** 2.2
    f = 280.0 * (5200.0 / 280.0) ** (u ** 1.6)
    tone = np.sin(TWO_PI * np.cumsum(f) / SR) * 0.18
    out = np.zeros((2, n))
    for ch in range(2):
        nz = rng.standard_normal(n)
        lo = fft_filter(nz, "lp", 1100, 0.7)
        hi = fft_filter(nz, "hp", 2300, 0.7)
        swept = lo * (1.0 - u) + hi * u
        out[ch] = (swept * 0.72 + tone) * env
    out[:, -int(0.025 * SR):] *= np.linspace(1.0, 0.0, int(0.025 * SR))
    return out


# ===========================================================================
# 乐器（Neon Pulse 专属音色）
# ===========================================================================
def sub_note(freq: float, gate: float, amp: float = 1.0) -> np.ndarray:
    """DnB sub：正弦 + 三角 + 少量锯齿，短促滚动。"""
    dur = gate + 0.05
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.004) * (0.62 + 0.38 * np.exp(-t / 0.10)) * np.clip((gate + 0.045 - t) / 0.045, 0.0, 1.0)
    c = freq * t
    sig = 0.62 * sine_cycles(c) + 0.28 * tri_cycles(c) + 0.26 * saw_cycles(c) + 0.12 * saw_cycles(c * 1.006)
    return sig * env * amp


def reese_note(freq: float, gate: float, amp: float = 1.0) -> np.ndarray:
    """Reese 低音：两把 ±14 cent 去谐锯齿 + 下方八度锯齿（总线再做低通）。"""
    dur = gate + 0.06
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.clip(t / 0.02, 0.0, 1.0) * (0.72 + 0.28 * np.exp(-t / 0.35)) * np.clip((gate + 0.05 - t) / 0.05, 0.0, 1.0)
    c0 = freq * t
    sig = 0.46 * saw_cycles(c0 * (2.0 ** (-14 / 1200))) + 0.46 * saw_cycles(c0 * (2.0 ** (14 / 1200)))
    sig += 0.34 * saw_cycles(c0 * (2.0 ** (5 / 1200))) + 0.28 * saw_cycles(c0 * 0.5) + 0.25 * sine_cycles(c0 * 0.5)
    return sig * env * amp


def arp_note(freq: float, gate: float, amp: float = 1.0) -> np.ndarray:
    """16 分 hyperpop arp：双 saw 去谐 + 窄脉冲 + 八度正弦，快速衰减。立体声。"""
    dur = gate + 0.13
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.002) * np.exp(-t / 0.052) * np.clip((gate + 0.115 - t) / 0.115, 0.0, 1.0)
    cL = freq * (2.0 ** (-6 / 1200)) * t
    cR = freq * (2.0 ** (6 / 1200)) * t
    mid = 0.46 * saw_cycles(freq * t) + 0.40 * pulse_cycles(freq * t, 0.28) + 0.30 * sine_cycles(2.0 * freq * t)
    L = 0.52 * mid + 0.48 * saw_cycles(cL)
    R = 0.52 * mid + 0.48 * saw_cycles(cR)
    return np.stack([L * env * amp, R * env * amp])


def lead_note(freq: float, gate: float, amp: float = 1.0) -> np.ndarray:
    """超流行 pluck lead：短促明亮、轻微 vibrato，双 saw 去谐。立体声。"""
    dur = gate + 0.20
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.005) * (0.42 + 0.58 * np.exp(-t / 0.095)) * np.clip((gate + 0.15 - t) / 0.15, 0.0, 1.0)
    vib = 0.0045 * np.sin(TWO_PI * 5.8 * t + 0.4) * np.clip((t - 0.07) / 0.12, 0.0, 1.0)
    base = np.cumsum(freq * (1.0 + vib) / SR)
    cL = base * (2.0 ** (-5 / 1200))
    cR = base * (2.0 ** (5 / 1200))

    def voice(c):
        return 0.46 * saw_cycles(c) + 0.34 * pulse_cycles(c, 0.34) + 0.22 * saw_cycles(c * 2.004) + 0.22 * sine_cycles(c)

    return np.stack([voice(cL) * env * amp, voice(cR) * env * amp])


def supersaw_pad(freq: float, gate: float, amp: float = 1.0, detunes=(-15, -8, -3, 3, 8, 15)) -> np.ndarray:
    """6 把去谐锯齿的 supersaw pad（左右各一半 + 轻微 LFO 合唱）。立体声。"""
    dur = gate + 0.42
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.clip(t / 0.10, 0.0, 1.0) ** 1.2 * np.clip((dur - t) / 0.38, 0.0, 1.0)
    L = np.zeros(n)
    R = np.zeros(n)
    for i, d in enumerate(detunes):
        det = 2.0 ** (d / 1200.0)
        wob = 0.035 * np.sin(TWO_PI * (0.11 + 0.03 * i) * t + i * 0.7)
        s = saw_cycles(freq * det * t + wob)
        if i % 2 == 0:
            L += s * (1.0 if i in (0, 2, 4) else 0.75)
            R += s * 0.55
        else:
            R += s * (1.0 if i in (1, 3, 5) else 0.75)
            L += s * 0.55
    return np.stack([L * env * amp * 0.36, R * env * amp * 0.36])


def stab_note(freqs, gate: float = 0.13, amp: float = 1.0) -> np.ndarray:
    """off-beat 超流行 chord stab：每音 3 把锯齿 + 快速衰减。立体声。"""
    dur = gate + 0.16
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.003) * np.exp(-t / 0.085) * np.clip((gate + 0.13 - t) / 0.13, 0.0, 1.0)
    L = np.zeros(n)
    R = np.zeros(n)
    for i, f in enumerate(freqs):
        cL = f * (2.0 ** (-7 / 1200)) * t
        cR = f * (2.0 ** (7 / 1200)) * t
        mid = 0.45 * saw_cycles(f * t) + 0.30 * pulse_cycles(f * t, 0.4)
        L += 0.55 * (saw_cycles(cL) + 0.5 * mid)
        R += 0.55 * (saw_cycles(cR) + 0.5 * mid)
    return np.stack([L * env * amp / max(1, len(freqs)) ** 0.6, R * env * amp / max(1, len(freqs)) ** 0.6])


def vox_note(freq: float, gate: float, amp: float = 1.0) -> np.ndarray:
    """formant 人声感合成（总线用带通共振峰塑形）：锯齿 + 脉冲 + 轻微 vibrato。单声道。"""
    dur = gate + 0.16
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.018) * (0.55 + 0.45 * np.exp(-t / 0.22)) * np.clip((gate + 0.12 - t) / 0.12, 0.0, 1.0)
    vib = 0.012 * np.sin(TWO_PI * 5.2 * t) * np.clip((t - 0.06) / 0.12, 0.0, 1.0)
    c = np.cumsum(freq * (1.0 + vib) / SR)
    sig = 0.5 * saw_cycles(c) + 0.34 * pulse_cycles(c, 0.30) + 0.16 * saw_cycles(c * 2.0)
    return sig * env * amp


def ping_pong(sig: np.ndarray, delay_s: float, feedback: float = 0.36, wet: float = 0.26, taps: int = 5) -> np.ndarray:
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


def make_reverb_ir(seconds: float = 1.7, seed: int = 21, decay: float = 0.42) -> np.ndarray:
    n = int(seconds * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(seed)
    ir = rng.standard_normal((2, n)) * np.exp(-t / decay)
    ir = fft_filter(ir, "lp", 4600, 0.7)
    ir = fft_filter(ir, "hp", 280, 0.7)
    pre = int(0.018 * SR)
    ir = np.concatenate([np.zeros((2, pre)), ir], axis=1)[:, :n]
    ir /= np.sqrt((ir ** 2).sum(axis=1, keepdims=True)).mean()
    return ir


def reverb_wet(x: np.ndarray, ir: np.ndarray) -> np.ndarray:
    out = np.zeros_like(x)
    for ch in range(2):
        out[ch] = fft_convolve(x[ch], ir[ch])
    return out


def sidechain_env(kick_times, depth: float, tau: float = 0.085) -> np.ndarray:
    env = np.ones(N)
    span = int(0.55 * SR)
    dt = np.arange(span) / SR
    dip = 1.0 - depth * np.exp(-dt / tau)
    for kt in kick_times:
        i0 = int(round(kt * SR))
        i1 = min(N, i0 + span)
        if i1 > i0:
            env[i0:i1] = np.minimum(env[i0:i1], dip[: i1 - i0])
    return env


# ===========================================================================
# 编曲数据
# ===========================================================================
BASS = {
    "intro_soft": [(0, 0, 2), (2, 0, 2), (4, 0, 2), (6, 12, 1), (8, 0, 2), (10, 0, 2), (12, 0, 2), (14, 12, 1)],
    "verseA": [(0, 0, 2), (2, 0, 1), (3, 12, 1), (6, 0, 2), (8, 0, 2), (10, 0, 1), (11, 12, 1), (14, 0, 1)],
    "verseB": [(0, 0, 2), (2, 0, 1), (3, 12, 1), (4, 0, 1), (6, 0, 2), (8, 0, 2), (10, 12, 1), (11, 0, 1), (14, 0, 2)],
    "build8": [(0, 0, 2), (2, 0, 2), (4, 0, 2), (6, 12, 1), (8, 0, 2), (10, 0, 2), (12, 0, 2), (14, 12, 1)],
    "build16": [(s, 12 if s % 4 == 2 else 0, 0.85) for s in range(16)],
    "drop": [(0, 0, 2), (2, 0, 1), (3, 12, 1), (4, 0, 1), (6, 0, 2), (8, 0, 2), (10, 12, 1), (11, 0, 1), (12, 0, 1), (14, 0, 2)],
    "break": [(0, 0, 6), (8, 12, 6)],
    "outro": [(0, 0, 8), (8, 12, 4)],
    "outro_last": [(0, 0, 12)],
}

ARP = {
    "soft": [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1],
    "verse": [0, 2, 1, 3, 2, 4, 3, 1, 0, 2, 1, 3, 2, 4, 3, 2],
    "build": [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1],
    "drop": [0, 2, 1, 3, 2, 4, 3, 1, 0, 2, 1, 3, 2, 4, 3, 2],
    "half": [0, 1, 2, 3, 4, 3, 2, 1],
}

# lead：(小节偏移, 拍位置, MIDI, 时值[拍])
LEAD_VERSE = [
    (0, 0.0, 74, 0.34), (0, 0.75, 77, 0.30), (0, 1.5, 81, 0.50), (0, 2.5, 77, 0.34), (0, 3.0, 74, 0.50),
    (1, 0.0, 70, 0.34), (1, 0.75, 74, 0.30), (1, 1.5, 77, 0.50), (1, 2.5, 74, 0.34), (1, 3.0, 70, 0.50),
    (2, 0.0, 72, 0.34), (2, 0.75, 77, 0.30), (2, 1.5, 81, 0.50), (2, 2.5, 77, 0.34), (2, 3.0, 72, 0.50),
    (3, 0.0, 67, 0.34), (3, 0.75, 72, 0.30), (3, 1.5, 76, 0.50), (3, 2.5, 72, 0.34), (3, 3.0, 67, 0.50),
    (4, 0.0, 74, 0.34), (4, 0.75, 77, 0.30), (4, 1.5, 81, 0.50), (4, 2.25, 84, 0.45), (4, 3.0, 81, 0.50),
    (5, 0.0, 82, 0.44), (5, 0.75, 77, 0.34), (5, 1.5, 74, 0.44), (5, 2.5, 77, 0.34), (5, 3.0, 82, 0.50),
    (6, 0.0, 81, 0.34), (6, 0.75, 77, 0.30), (6, 1.5, 72, 0.44), (6, 2.5, 72, 0.34), (6, 3.0, 77, 0.50),
    (7, 0.0, 76, 0.34), (7, 0.75, 79, 0.30), (7, 1.5, 84, 0.50), (7, 2.25, 79, 0.34), (7, 3.0, 76, 0.50),
]

LEAD_CHORUS = [
    (0, 0.0, 81, 0.28), (0, 0.5, 84, 0.22), (0, 1.0, 81, 0.28), (0, 1.5, 77, 0.26), (0, 2.0, 74, 0.28), (0, 2.5, 77, 0.26), (0, 3.0, 81, 0.28), (0, 3.5, 84, 0.28),
    (1, 0.0, 82, 0.28), (1, 0.5, 86, 0.22), (1, 1.0, 82, 0.28), (1, 1.5, 77, 0.26), (1, 2.0, 74, 0.28), (1, 2.5, 77, 0.26), (1, 3.0, 82, 0.28), (1, 3.5, 81, 0.28),
    (2, 0.0, 81, 0.28), (2, 0.5, 84, 0.22), (2, 1.0, 81, 0.28), (2, 1.5, 77, 0.26), (2, 2.0, 72, 0.28), (2, 2.5, 77, 0.26), (2, 3.0, 81, 0.28), (2, 3.5, 84, 0.28),
    (3, 0.0, 79, 0.28), (3, 0.5, 84, 0.22), (3, 1.0, 79, 0.28), (3, 1.5, 76, 0.26), (3, 2.0, 72, 0.28), (3, 2.5, 76, 0.26), (3, 3.0, 79, 0.28), (3, 3.5, 76, 0.28),
    (4, 0.0, 81, 0.28), (4, 0.5, 84, 0.22), (4, 1.0, 86, 0.34), (4, 1.75, 84, 0.26), (4, 2.25, 81, 0.28), (4, 3.0, 77, 0.28), (4, 3.5, 81, 0.28),
    (5, 0.0, 82, 0.28), (5, 0.5, 86, 0.22), (5, 1.0, 89, 0.34), (5, 1.75, 86, 0.26), (5, 2.25, 82, 0.28), (5, 3.0, 77, 0.28), (5, 3.5, 82, 0.28),
    (6, 0.0, 81, 0.28), (6, 0.5, 84, 0.22), (6, 1.0, 81, 0.28), (6, 1.5, 77, 0.26), (6, 2.0, 84, 0.32), (6, 2.5, 81, 0.28), (6, 3.0, 77, 0.28), (6, 3.5, 72, 0.28),
    (7, 0.0, 76, 0.28), (7, 0.5, 79, 0.22), (7, 1.0, 84, 0.32), (7, 1.75, 79, 0.26), (7, 2.25, 76, 0.28), (7, 3.0, 79, 0.28), (7, 3.5, 84, 0.34),
]

LEAD_BREAK = [
    (0, 0.0, 74, 0.95), (0, 1.5, 77, 0.65), (0, 2.5, 81, 0.95),
    (1, 0.0, 70, 0.95), (1, 1.5, 74, 0.65), (1, 2.5, 77, 0.95),
    (2, 0.0, 72, 0.95), (2, 1.5, 77, 0.65), (2, 2.5, 81, 0.95),
    (3, 0.0, 67, 0.95), (3, 1.5, 72, 0.65), (3, 2.5, 76, 0.95),
]

LEAD_OUTRO = [(0, 0.0, 82, 1.2), (0, 1.5, 77, 0.7), (1, 0.0, 81, 1.4), (1, 2.0, 74, 1.8)]

# formant 人声感 motif（bar, beat, midi, dur_beats）
VOX_INTRO = [
    (2, 0.0, 69, 0.50), (2, 0.5, 72, 0.50), (2, 1.0, 74, 0.80),
    (3, 0.0, 72, 0.50), (3, 0.5, 74, 0.50), (3, 1.0, 77, 0.90), (3, 2.0, 74, 0.60),
]
VOX_BREAK = [
    (24, 0.0, 69, 0.90), (24, 1.5, 72, 0.55), (24, 2.5, 74, 0.90),
    (25, 0.0, 70, 0.90), (25, 1.5, 74, 0.55), (25, 2.5, 77, 0.90),
    (26, 0.0, 72, 0.90), (26, 1.5, 77, 0.55), (26, 2.5, 81, 0.90),
    (27, 0.0, 67, 0.90), (27, 1.5, 72, 0.55), (27, 2.5, 76, 0.90),
]


def arp_cutoffs():
    table = {
        "intro": [950, 1350, 1950, 2500],
        "verse": [2700] * 8,
        "build": [2900, 3600, 4500, 5500],
        "chorus": [5700] * 8,
        "break": [1500] * 4,
        "build2": [3000, 3900, 4800, 5700],
        "finalChorus": [6300] * 12,
        "outro": [2200, 1000],
    }
    cut = np.empty(N)
    for bar in range(BARS):
        sec = section_at_bar(bar)
        local = bar - sec["start_bar"]
        c = table[sec["name"]][local]
        cut[int(round(bar * BAR * SR)): int(round((bar + 1) * BAR * SR))] = c
    win = int(0.045 * SR)
    kernel = np.hanning(win)
    kernel /= kernel.sum()
    cut = np.convolve(cut, kernel, mode="same")
    return cut


# ===========================================================================
# 编曲
# ===========================================================================
def render(stems: bool = False):
    t_start = time.time()
    kick_bus = np.zeros((2, N))
    snare_bus = np.zeros((2, N))
    hats_bus = np.zeros((2, N))
    fx_bus = np.zeros((2, N))
    sub_mono = np.zeros(N)
    reese_mono = np.zeros(N)
    arp_raw = np.zeros((2, N))
    pad_raw = np.zeros((2, N))
    lead_raw = np.zeros((2, N))
    stab_raw = np.zeros((2, N))
    vox_raw = np.zeros((2, N))

    kicks = [make_kick(i) for i in range(3)]
    snares = [make_snare(i, False) for i in range(4)]
    ghosts = [make_snare(i, True) for i in range(4)]
    claps = [make_clap(i) for i in range(2)]
    hats = [make_hat(i, False) for i in range(4)]
    ohats = [make_hat(i, True) for i in range(2)]
    rides = [make_ride(i) for i in range(3)]
    shakers = [make_shaker(i) for i in range(3)]
    crashes = [make_crash(i) for i in range(2)]
    impacts = [make_impact(i) for i in range(2)]
    print(f"  one-shots ready ({time.time() - t_start:.1f}s)")

    kick_times = []

    def add_kick(bar, step, gain, idx=0):
        tt = t_at(bar, step)
        add_mono(kick_bus, tt, kicks[idx % len(kicks)], gain, 0.0)
        kick_times.append(tt)

    def add_snare(bar, step, gain, idx=0, ghost=False):
        add_mono(snare_bus, t_at(bar, step), (ghosts if ghost else snares)[idx % 4], gain, 0.0 if not ghost else 0.14)

    def add_clap(bar, step, gain, idx=0):
        add_mono(snare_bus, t_at(bar, step), claps[idx % len(claps)], gain, 0.0)

    def add_hat(bar, step, gain, open_=False, pan=None):
        if open_:
            add_mono(hats_bus, t_at(bar, step), ohats[(bar + step) % len(ohats)], gain, 0.24 if pan is None else pan)
        else:
            add_mono(hats_bus, t_at(bar, step), hats[(bar + step) % len(hats)], gain, (0.18 if step % 2 else -0.13) if pan is None else pan)

    def add_ride(bar, step, gain):
        add_mono(hats_bus, t_at(bar, step), rides[(bar + step) % len(rides)], gain, 0.30)

    def add_shaker(bar, step, gain):
        add_mono(hats_bus, t_at(bar, step), shakers[(bar + step) % len(shakers)], gain, 0.34 if step % 4 else -0.3)

    def add_crash(bar, gain, dur=2.0, seed=0):
        add_mono(fx_bus, t_at(bar, 0), make_crash(seed, dur), gain, 0.0)

    def add_impact(bar, gain, seed=0):
        add_stereo(fx_bus, t_at(bar, 0), impacts[seed % len(impacts)], gain)

    def add_riser(start_bar, end_bar, gain, seed=0):
        add_stereo(fx_bus, t_at(start_bar), make_riser((end_bar - start_bar) * BAR, seed), gain)

    for bar in range(BARS):
        sec = section_at_bar(bar)
        name = sec["name"]
        local = bar - sec["start_bar"]
        chord = CHORDS[chord_at(bar)]

        # ---- kick ----
        if name == "intro":
            if bar < 2:
                add_kick(bar, 0, 0.52, 0)
            else:
                for s in (0, 10):
                    add_kick(bar, s, 0.80, s)
        elif name == "verse":
            for s in ((0, 10) if bar % 2 == 0 else (0, 3, 10)):
                add_kick(bar, s, 0.96, s)
        elif name == "build":
            steps = (0, 4, 8, 12) if local < 3 else (0, 4)
            for s in steps:
                add_kick(bar, s, 0.92, s)
        elif name == "chorus":
            for s in ((0, 3, 10) if bar % 2 == 0 else (0, 6, 10)):
                add_kick(bar, s, 1.0, s)
        elif name == "break":
            for s in (0, 8):
                add_kick(bar, s, 0.74, s)
        elif name == "build2":
            steps = ((0, 10) if bar % 2 == 0 else (0, 3, 10)) if local < 2 else ((0, 4, 8, 12) if local == 2 else (0, 4))
            for s in steps:
                add_kick(bar, s, 0.92, s)
        elif name == "finalChorus":
            for s in ((0, 3, 6, 10) if bar % 2 == 0 else (0, 6, 10)):
                add_kick(bar, s, 1.0, s)
        elif name == "outro":
            if bar == 44:
                add_kick(bar, 0, 0.88, 0)
            else:
                add_kick(bar, 0, 0.46, 0)

        # ---- snare / clap / ghost ----
        if name == "intro":
            if bar >= 2:
                for s in (4, 12):
                    add_snare(bar, s, 0.58, bar + s)
                for s in (7, 15):
                    add_snare(bar, s, 0.22, bar + s, ghost=True)
        elif name == "verse":
            for s in (4, 12):
                add_snare(bar, s, 0.78, bar + s)
                add_clap(bar, s, 0.40, bar + s)
            ghost_steps = (7, 15) if bar % 2 == 0 else (7, 9, 15)
            for s in ghost_steps:
                add_snare(bar, s, 0.26, bar + s, ghost=True)
        elif name == "build":
            if local < 2:
                for s in (4, 12):
                    add_snare(bar, s, 0.76, bar + s)
                    add_clap(bar, s, 0.38, bar + s)
            elif local == 2:
                for s in (4, 12):
                    add_snare(bar, s, 0.82, bar + s)
                for s in range(16):
                    add_snare(bar, s, 0.22 + 0.36 * (s / 15.0), bar + s, ghost=True)
            else:
                for s in range(16):
                    add_snare(bar, s, 0.36 + 0.58 * (s / 15.0), bar + s)
                    if s >= 12:
                        add_snare(bar, s + 0.5, 0.52 + 0.10 * (s - 12), bar + s + 1, ghost=True)
        elif name == "chorus":
            for s in (4, 12):
                add_snare(bar, s, 0.82, bar + s)
                add_clap(bar, s, 0.46, bar + s)
            ghost_steps = (7, 9, 15) if bar % 2 == 0 else (7, 15)
            for s in ghost_steps:
                add_snare(bar, s, 0.28, bar + s, ghost=True)
            if bar == 23:
                for i, s in enumerate((13, 14, 15)):
                    add_snare(bar, s, 0.44 + 0.12 * i, bar + i)
        elif name == "break":
            add_clap(bar, 8, 0.54, bar)
            add_snare(bar, 8, 0.46, bar + 8)
            for s in (7, 15):
                add_snare(bar, s, 0.20, bar + s, ghost=True)
        elif name == "build2":
            if local < 2:
                for s in (4, 12):
                    add_snare(bar, s, 0.78, bar + s)
                    add_clap(bar, s, 0.40, bar + s)
                for s in (7, 15):
                    add_snare(bar, s, 0.26, bar + s, ghost=True)
            elif local == 2:
                for s in (4, 12):
                    add_snare(bar, s, 0.82, bar + s)
                for s in range(16):
                    add_snare(bar, s, 0.24 + 0.38 * (s / 15.0), bar + s, ghost=True)
            else:
                for s in range(16):
                    add_snare(bar, s, 0.36 + 0.58 * (s / 15.0), bar + s)
                    if s >= 12:
                        add_snare(bar, s + 0.5, 0.52 + 0.10 * (s - 12), bar + s + 1, ghost=True)
        elif name == "finalChorus":
            for s in (4, 12):
                add_snare(bar, s, 0.84, bar + s)
                add_clap(bar, s, 0.48, bar + s)
            ghost_steps = (3, 7, 9, 15) if bar % 2 == 0 else (7, 11, 15)
            for s in ghost_steps:
                add_snare(bar, s, 0.28, bar + s, ghost=True)
            if bar == 43:
                for i, s in enumerate((12, 13, 14, 15)):
                    add_snare(bar, s, 0.42 + 0.14 * i, bar + i)
        elif name == "outro":
            if bar == 44:
                add_snare(bar, 8, 0.66, bar + 8)
                add_clap(bar, 8, 0.42, bar)
                add_snare(bar, 15, 0.22, bar + 15, ghost=True)

        # ---- hats / ride / shaker ----
        if name == "intro":
            if bar < 2:
                for s in range(0, 16, 2):
                    add_hat(bar, s, 0.18 if s % 4 == 0 else 0.12)
                for s in (2, 6, 10, 14):
                    add_shaker(bar, s, 0.10)
            else:
                for s in range(16):
                    add_hat(bar, s, 0.34 if s % 4 == 0 else (0.24 if s % 2 == 0 else 0.13))
                for s in (2, 6, 10, 14):
                    add_hat(bar, s, 0.20, open_=True)
        elif name == "verse":
            for s in range(16):
                add_hat(bar, s, 0.52 if s % 4 == 0 else (0.35 if s % 2 == 0 else 0.21))
            for s in (2, 6, 10, 14):
                add_hat(bar, s, 0.25, open_=True)
                add_shaker(bar, s, 0.13)
            for s in (1, 5, 9, 13):
                add_ride(bar, s, 0.11)
        elif name in ("build", "build2"):
            k = local / 3.0
            for s in range(16):
                g = (0.50 + 0.16 * k) if s % 4 == 0 else ((0.34 + 0.12 * k) if s % 2 == 0 else (0.20 + 0.10 * k))
                add_hat(bar, s, g)
            for s in (2, 6, 10, 14):
                add_hat(bar, s, 0.26 + 0.10 * k, open_=True)
            if local >= 2:
                for s in range(16):
                    add_ride(bar, s, 0.10 + 0.08 * k)
        elif name == "chorus":
            for s in range(16):
                add_hat(bar, s, 0.56 if s % 4 == 0 else (0.40 if s % 2 == 0 else 0.26))
            for s in (2, 6, 10, 14):
                add_hat(bar, s, 0.30, open_=True)
                add_shaker(bar, s, 0.17)
            for s in range(1, 16, 2):
                add_ride(bar, s, 0.13)
        elif name == "break":
            for s in range(0, 16, 2):
                add_hat(bar, s, 0.22 if s % 4 == 0 else 0.15)
            for s in (2, 10):
                add_shaker(bar, s, 0.10)
            add_hat(bar, 14, 0.18, open_=True)
        elif name == "finalChorus":
            for s in range(16):
                add_hat(bar, s, 0.60 if s % 4 == 0 else (0.43 if s % 2 == 0 else 0.29))
            for s in (2, 6, 10, 14):
                add_hat(bar, s, 0.33, open_=True)
                add_shaker(bar, s, 0.19)
            for s in range(16):
                add_ride(bar, s, 0.12 if s % 2 else 0.08)
        elif name == "outro":
            if bar == 45:
                for s in range(0, 16, 2):
                    add_hat(bar, s, 0.16 if s < 8 else 0.10)

        # ---- sub bass ----
        bp = None
        bg = 0.0
        if name == "intro" and bar >= 2:
            bp, bg = BASS["intro_soft"], 0.52
        elif name == "verse":
            bp, bg = (BASS["verseA"] if bar % 2 == 0 else BASS["verseB"]), 0.88
        elif name == "build":
            bp, bg = (BASS["build8"], 0.88) if local < 2 else (BASS["build16"], 0.94)
        elif name == "chorus":
            bp, bg = BASS["drop"], 1.0
        elif name == "break":
            bp, bg = BASS["break"], 0.66
        elif name == "build2":
            bp, bg = (BASS["build8"], 0.90) if local < 2 else (BASS["build16"], 0.96)
        elif name == "finalChorus":
            bp, bg = BASS["drop"], 1.04
        elif name == "outro":
            bp = BASS["outro"] if bar == 44 else BASS["outro_last"]
            bg = 0.82 if bar == 44 else 0.5
        if bp:
            for s, off, gate in bp:
                acc = 1.0 if s % 4 == 0 else (0.86 if s % 2 == 0 else 0.74)
                gate_s = max(0.025, gate * STEP - 0.006)
                add_mono(sub_mono, t_at(bar, s), sub_note(hz(chord["root"] + off), gate_s, acc), bg)

        # ---- Reese 层 ----
        rg = 0.0
        if name == "chorus":
            rg = 0.40
        elif name == "finalChorus":
            rg = 0.50
        elif name == "break":
            rg = 0.42
        elif name == "build2" and local >= 2:
            rg = 0.38
        elif name == "outro" and bar == 44:
            rg = 0.40
        if rg > 0:
            add_mono(reese_mono, t_at(bar, 0), reese_note(hz(chord["root"]), BAR - 0.03, 1.0), rg)

        # ---- supersaw pad ----
        pad_gain = {"intro": 0.27, "verse": 0.22, "build": 0.24, "chorus": 0.20, "break": 0.31,
                    "build2": 0.24, "finalChorus": 0.22, "outro": 0.30}[name]
        if name == "outro":
            pad_gain *= 1.0 if bar == 44 else 0.72
        for m in chord["pad"]:
            add_stereo(pad_raw, t_at(bar, 0), supersaw_pad(hz(m), BAR - 0.02, 1.0), pad_gain)

        # ---- arp ----
        half = name == "break" or (name == "outro" and bar == 45)
        if name == "intro":
            pat = ARP["soft"] if bar < 2 else ARP["verse"]
            ag = 0.40 + 0.06 * bar
            half = False
        elif name == "verse":
            pat, ag = ARP["verse"], 0.76
        elif name == "build":
            pat = ARP["verse"] if local < 2 else ARP["build"]
            ag = 0.82 if local < 2 else 0.96
        elif name == "chorus":
            pat, ag = ARP["drop"], 0.93
        elif name == "break":
            pat, ag = ARP["half"], 0.68
            half = True
        elif name == "build2":
            pat = ARP["verse"] if local < 2 else ARP["build"]
            ag = 0.86 if local < 2 else 1.0
        elif name == "finalChorus":
            pat, ag = ARP["drop"], 1.06
        elif name == "outro":
            pat, ag = ARP["half"], 0.58 if bar == 44 else 0.34
            half = True
        else:
            pat, ag = ARP["verse"], 0.7
        steps = range(0, 16, 2) if half else range(16)
        for i, s in enumerate(steps):
            idx = pat[i % len(pat)]
            midi = chord["arp"][idx]
            vel = 1.0 if s % 4 == 0 else (0.84 if s % 2 == 0 else 0.70)
            gate = (1.6 if half else 0.88) * STEP
            add_stereo(arp_raw, t_at(bar, s), arp_note(hz(midi), gate, 1.0), ag * vel)
            if name == "finalChorus" and s % 2 == 0:
                add_stereo(arp_raw, t_at(bar, s), arp_note(hz(midi + 12), gate, 1.0), ag * vel * 0.30)

        # ---- supersaw stabs ----
        stab_gain = 0.0
        stab_steps = ()
        if name == "intro" and bar >= 2:
            stab_gain, stab_steps = 0.42, (6, 14)
        elif name == "verse":
            stab_gain, stab_steps = 0.44, ((6, 14) if bar % 2 == 0 else (10,))
        elif name == "build":
            if local < 2:
                stab_gain, stab_steps = 0.56, (2, 6, 10, 14)
            else:
                stab_gain, stab_steps = 0.50 + 0.12 * (local - 2), (2, 6, 10, 14)
        elif name == "chorus":
            stab_gain, stab_steps = 0.9, (2, 6, 10, 14)
        elif name == "break":
            stab_gain, stab_steps = 0.42, (0, 8)
        elif name == "build2":
            stab_gain, stab_steps = (0.62 if local < 2 else 0.82), ((6, 14) if local < 2 else (2, 6, 10, 14))
        elif name == "finalChorus":
            stab_gain, stab_steps = 1.04, (2, 6, 10, 14)
        elif name == "outro" and bar == 44:
            stab_gain, stab_steps = 0.8, (0, 8, 14)
        if stab_gain > 0:
            freqs = [hz(m) for m in chord["stab"]]
            for s in stab_steps:
                add_stereo(stab_raw, t_at(bar, s), stab_note(freqs, 0.11, 1.0), stab_gain)

        # ---- vox（formant 人声感）----
        if name == "intro":
            for (b, beat, midi, dur) in VOX_INTRO:
                if b == bar:
                    add_mono(vox_raw, t_at(bar, 0) + beat * BEAT, vox_note(hz(midi), dur * BEAT - 0.02, 1.0), 0.72, -0.18 if (beat * 2) % 2 == 0 else 0.18)
        elif name == "break":
            for (b, beat, midi, dur) in VOX_BREAK:
                if b == bar:
                    add_mono(vox_raw, t_at(bar, 0) + beat * BEAT, vox_note(hz(midi), dur * BEAT - 0.02, 1.0), 0.74, -0.18 if (beat * 2) % 2 == 0 else 0.18)
        elif name == "chorus":
            for beat, midi in ((0.0, 74), (0.5, 74), (2.5, 77)):
                add_mono(vox_raw, t_at(bar, 0) + beat * BEAT, vox_note(hz(midi), 0.22, 1.0), 0.42, 0.15)
        elif name == "finalChorus" and local >= 4:
            for beat, midi in ((0.0, 74), (0.5, 74), (1.5, 77), (3.0, 81)):
                add_mono(vox_raw, t_at(bar, 0) + beat * BEAT, vox_note(hz(midi), 0.22, 1.0), 0.46, 0.15)

        # ---- lead ----
        if name == "verse":
            for (b, beat, midi, dur) in LEAD_VERSE:
                if b == local:
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi), dur * BEAT - 0.012, 1.0), 0.78)
        elif name == "chorus":
            for (b, beat, midi, dur) in LEAD_CHORUS:
                if b == local:
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi), dur * BEAT - 0.012, 1.0), 0.88)
        elif name == "break":
            for (b, beat, midi, dur) in LEAD_BREAK:
                if b == local:
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi), dur * BEAT - 0.012, 1.0), 0.64)
        elif name == "finalChorus":
            for (b, beat, midi, dur) in LEAD_CHORUS:
                if b == local:
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi), dur * BEAT - 0.012, 1.0), 1.0)
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi + 12), dur * BEAT - 0.012, 1.0), 0.38)
        elif name == "outro":
            for (b, beat, midi, dur) in LEAD_OUTRO:
                if b == bar - 44:
                    add_stereo(lead_raw, t_at(bar, 0) + beat * BEAT, lead_note(hz(midi), dur * BEAT - 0.012, 1.0), 0.66)

    # ---- 段落级 FX ----
    add_crash(4, 0.30, 1.8, 0)
    add_crash(12, 0.18, 1.2, 1)
    add_crash(16, 0.52, 2.0, 0)
    add_crash(24, 0.28, 1.7, 1)
    add_crash(28, 0.20, 1.3, 0)
    add_crash(32, 0.56, 2.2, 1)
    add_crash(36, 0.22, 1.6, 0)
    add_crash(40, 0.30, 1.8, 1)
    add_crash(44, 0.42, 2.2, 0)
    add_impact(4, 0.28, 0)
    add_impact(16, 0.56, 0)
    add_impact(24, 0.38, 1)
    add_impact(32, 0.68, 0)
    add_impact(44, 0.50, 1)
    add_riser(3, 4, 0.20, 1)
    add_riser(14, 16, 0.38, 2)
    add_riser(30, 32, 0.42, 3)
    add_riser(43, 44, 0.20, 4)
    print(f"  arrangement written ({time.time() - t_start:.1f}s)")

    # ======================================================================
    # 总线处理
    # ======================================================================
    # arp：三段低通 + 逐小节自动化 + 乒乓延迟 + 侧链
    cut = arp_cutoffs()
    dark = fft_filter(arp_raw, "lp", 900, 0.707, passes=2)
    mid = fft_filter(arp_raw, "lp", 2600, 0.707, passes=2)
    bright = fft_filter(arp_raw, "lp", 5600, 0.707, passes=2)
    w_dark = np.clip((2600.0 - cut) / (2600.0 - 900.0), 0.0, 1.0)
    w_bright = np.clip((cut - 2600.0) / (5600.0 - 2600.0), 0.0, 1.0)
    w_mid = np.clip(1.0 - w_dark - w_bright, 0.0, 1.0)
    arp_proc = dark * w_dark[None, :] + mid * w_mid[None, :] + bright * w_bright[None, :]
    arp_proc = fft_filter(arp_proc, "hp", 220, 0.707)
    arp_proc = arp_proc + ping_pong(arp_proc, 3.0 * STEP, feedback=0.34, wet=0.22)
    arp_proc *= sidechain_env(kick_times, 0.48, 0.085)[None, :]

    # pad：低通 + 高通 + 侧链
    pad_proc = fft_filter(pad_raw, "lp", 2400, 0.707, passes=2)
    pad_proc = fft_filter(pad_proc, "hp", 160, 0.707)
    pad_proc *= sidechain_env(kick_times, 0.58, 0.095)[None, :]

    # sub：低通 + 高通 + 侧链
    sub_proc = fft_filter(sub_mono, "lp", 260, 0.707, passes=2)
    sub_proc = fft_filter(sub_proc, "hp", 34, 0.707)
    sub_proc *= sidechain_env(kick_times, 0.34, 0.08)
    sub_st = np.stack([sub_proc, sub_proc]) * 0.7071 * 1.42

    # reese：低通 + 高通 + 侧链
    reese_proc = fft_filter(reese_mono, "lp", 1150, 0.707, passes=2)
    reese_proc = fft_filter(reese_proc, "hp", 48, 0.707)
    reese_proc *= sidechain_env(kick_times, 0.44, 0.085)
    # 轻微立体声展宽
    reese_delay = int(0.011 * SR)
    reese_st = np.stack([reese_proc, np.concatenate([np.zeros(reese_delay), reese_proc[:-reese_delay]])]) * 0.7071 * 1.25

    # lead：高通 + 低通 + 乒乓延迟 + 侧链
    lead_proc = fft_filter(lead_raw, "hp", 260, 0.707)
    lead_proc = fft_filter(lead_proc, "lp", 4600, 0.707, passes=2)
    lead_proc = lead_proc + ping_pong(lead_proc, 3.0 * STEP, feedback=0.38, wet=0.22)
    lead_proc *= sidechain_env(kick_times, 0.17, 0.085)[None, :]

    # stab：高通 + 低通 + 延迟 + 侧链
    stab_proc = fft_filter(stab_raw, "hp", 240, 0.707)
    stab_proc = fft_filter(stab_proc, "lp", 4800, 0.707, passes=2)
    stab_proc = stab_proc + ping_pong(stab_proc, 3.0 * STEP, feedback=0.30, wet=0.16)
    stab_proc *= sidechain_env(kick_times, 0.42, 0.085)[None, :]

    # vox：三段 formant 带通 + 延迟 + 侧链
    v_lo = fft_filter(vox_raw, "bp", 760, 1.15, passes=2)
    v_hi = fft_filter(vox_raw, "bp", 2350, 2.0, passes=2) * 0.55
    v_air = fft_filter(vox_raw, "lp", 5200, 0.707)
    vox_proc = fft_filter(v_lo * 1.0 + v_hi * 0.7 + v_air * 0.16, "hp", 180, 0.707) * 1.75
    vox_proc = vox_proc + ping_pong(vox_proc, 3.0 * STEP, feedback=0.42, wet=0.34)
    vox_proc *= sidechain_env(kick_times, 0.28, 0.09)[None, :]

    # 鼓组总线
    kick_proc = fft_filter(kick_bus, "hp", 34, 0.707)
    snare_proc = fft_filter(snare_bus, "hp", 110, 0.707)
    hats_proc = fft_filter(hats_bus, "hp", 360, 0.707)

    # 混响
    ir = make_reverb_ir()
    send = pad_proc * 0.34 + arp_proc * 0.20 + lead_proc * 0.18 + stab_proc * 0.22 + vox_proc * 0.46 + snare_proc * 0.10
    rev = reverb_wet(send, ir)

    # ======================================================================
    # 混音 / 母带
    # ======================================================================
    stems_dict = {
        "kick": kick_proc * MIX["kick"],
        "snare": snare_proc * MIX["snare"],
        "hats": hats_proc * MIX["hats"],
        "sub": sub_st * MIX["sub"],
        "reese": reese_st * MIX["reese"],
        "arp": arp_proc * MIX["arp"],
        "pad": pad_proc * MIX["pad"],
        "lead": lead_proc * MIX["lead"],
        "stab": stab_proc * MIX["stab"],
        "vox": vox_proc * MIX["vox"],
        "fx": fx_bus * MIX["fx"],
        "reverb": rev * MIX["reverb"],
    }
    if stems:
        print("  stem RMS (pre-master):")
        for k, v in stems_dict.items():
            print(f"    {k:<7} rms={db(rms(v)):6.1f} dBFS  peak={db(float(np.abs(v).max())):6.1f} dBFS")

    mix = sum(stems_dict.values())
    mix -= mix.mean(axis=1, keepdims=True)

    fade_in = int(0.008 * SR)
    mix[:, :fade_in] *= np.linspace(0.0, 1.0, fade_in) ** 2
    fade_out = int(1.2 * SR)
    mix[:, -fade_out:] *= (0.5 + 0.5 * np.cos(np.linspace(0.0, math.pi, fade_out))) ** 1.2

    peak = float(np.abs(mix).max())
    mix_n = mix / max(peak, 1e-9)
    # 本曲瞬态更密（supersaw stab + 碎拍），用稍高的软限幅驱动把整体响度抬到接近第一首
    drive = 1.55
    mix_sat = np.tanh(mix_n * drive) / math.tanh(drive)
    mix_sat /= max(float(np.abs(mix_sat).max()), 1e-9)
    target = 10.0 ** (TARGET_PEAK_DBFS / 20.0)
    mix_out = mix_sat * target
    print(f"  master: pre-peak={db(peak):.1f} dBFS pre-rms={db(rms(mix)):.1f} dBFS -> drive={drive}, "
          f"peak={db(float(np.abs(mix_out).max())):.2f} dBFS, rms={db(rms(mix_out)):.1f} dBFS ({time.time() - t_start:.1f}s)")
    return mix_out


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
    ap = argparse.ArgumentParser(description="Generate Beat Duel second song NEON PULSE (song-neon-pulse.wav)")
    ap.add_argument("--stems", action="store_true", help="print per-stem RMS before mastering")
    args = ap.parse_args()

    print(">> NEON PULSE - generating (152 BPM, 46 bars = 72.63 s)")
    mix = render(stems=args.stems)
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


if __name__ == "__main__":
    main()
