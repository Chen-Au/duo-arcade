"""synthkit.py — 双人电玩街 BGM 离线合成工具（仅依赖 numpy）。

所有信号都以「精确循环长度 L」的立体声缓冲区处理：
  - 循环卷积混响/延迟/滤波天然首尾相接，无接缝爆音；
  - 音符/鼓点用环形加法器写入，超出尾部自动绕回开头；
  - 母带在环形域做 RMS 归一 + 软限幅，保证不削波。

模块给 gen_music.py 提供：音符/包络/振荡器、鼓组、pad/pluck/bass/lead/guitar、
滤波（FFT 精确 biquad、时变 OLA 滤波）、混响/乒乓延迟/侧链、母线处理与 WAV 写出。
"""
from __future__ import annotations

import os
import wave

import numpy as np

SR = 32000
TAU = 2.0 * np.pi

# ---------------------------------------------------------------------------
# 基础工具
# ---------------------------------------------------------------------------


def db(x):
    return 10.0 ** (x / 20.0)


def rms(x):
    x = np.asarray(x, dtype=float)
    return float(np.sqrt(np.mean(x * x) + 1e-20))


def peak(x):
    return float(np.max(np.abs(x)))


def norm_peak(x, level=1.0):
    p = peak(x)
    return x * (level / p) if p > 1e-12 else x


def fade_edges(x, fin=0.0, fout=0.012):
    """在首尾做平滑淡入淡出（对短音/噪声有效，防止 click）；支持 mono/stereo。"""
    x = np.array(x, dtype=float, copy=True)
    n0 = x.shape[-1]
    if fin > 0:
        n = min(n0, int(fin * SR))
        if n > 1:
            x[..., :n] *= np.sin(0.5 * np.pi * np.linspace(0, 1, n)) ** 2
    if fout > 0:
        n = min(n0, int(fout * SR))
        if n > 1:
            x[..., -n:] *= np.cos(0.5 * np.pi * np.linspace(0, 1, n)) ** 2
    return x


_SEMI = {
    'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5,
    'F#': 6, 'Gb': 6, 'G': 7, 'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11,
}


def hz(name):
    """音名 -> Hz（A4=440）：'F#3'、'Bb2'、'A4'；也接受数字原样返回。"""
    if isinstance(name, (int, float)):
        return float(name)
    s = name.strip()
    if len(s) >= 3 and s[1] in '#b':
        p, o = s[:2], int(s[2:])
    else:
        p, o = s[0], int(s[1:])
    midi = 12 * (o + 1) + _SEMI[p]
    return 440.0 * 2.0 ** ((midi - 69) / 12.0)


def midi(m):
    return 440.0 * 2.0 ** ((m - 69) / 12.0)


# ---------------------------------------------------------------------------
# 包络
# ---------------------------------------------------------------------------


def env_perc(n, attack=0.002, tau=0.12, power=1.0, tail=0.008):
    """打击型：平滑起音 → 指数衰减；尾部保证归零。"""
    t = np.arange(n) / SR
    a = np.clip(t / max(attack, 1e-5), 0.0, 1.0)
    a = np.sin(0.5 * np.pi * a) ** 2
    e = a * np.exp(-np.maximum(t - attack, 0.0) / max(tau, 1e-5))
    e = e ** power
    if n > 2:
        tail_n = min(n, max(2, int(tail * SR)))
        e[-tail_n:] *= np.cos(0.5 * np.pi * np.linspace(0, 1, tail_n)) ** 2
    return e


def env_adsr(n, attack=0.01, decay=0.1, sustain=0.75, release=0.15, peak=1.0):
    """ADSR（余弦型 attack / decay，指数型 release）；总长 n 内自然归零。"""
    t = np.arange(n) / SR
    T = n / SR
    a = max(0.0008, min(attack, T * 0.49))
    r = max(0.001, min(release, T * 0.49))
    d = max(0.001, min(decay, max(0.001, T - a - r)))
    y = np.full(n, float(sustain))
    m = t < a
    y[m] = np.sin(0.5 * np.pi * t[m] / a) ** 2
    m = (t >= a) & (t < a + d)
    if np.any(m):
        x = (t[m] - a) / d
        y[m] = sustain + (1.0 - sustain) * (0.5 * (1.0 + np.cos(np.pi * x)))
    m = t >= (T - r)
    if np.any(m):
        x = (t[m] - (T - r)) / r
        y[m] = sustain * (0.5 * (1.0 + np.cos(np.pi * x)))
    return y * peak


def env_pad(n, attack=0.6, release=1.0, level=1.0):
    """慢起慢落（sin² 升、cos² 降），用于 pad。"""
    t = np.arange(n) / SR
    T = n / SR
    a = max(0.001, min(attack, T * 0.48))
    r = max(0.001, min(release, T * 0.48))
    e = np.ones(n)
    m = t < a
    e[m] = np.sin(0.5 * np.pi * t[m] / a) ** 2
    m = t > T - r
    e[m] = np.cos(0.5 * np.pi * (t[m] - (T - r)) / r) ** 2
    return e * level


def env_gate(n, gate, attack=0.004, release=0.06, sustain=0.7, decay=0.18):
    """带门限的包络：gate 秒内 perc 型保持，之后指数释放；适合 bass/lead 短音。"""
    gate = min(gate, n / SR)
    t = np.arange(n) / SR
    a = np.clip(t / max(attack, 1e-5), 0, 1)
    a = np.sin(0.5 * np.pi * a) ** 2
    body = sustain + (1.0 - sustain) * np.exp(-np.maximum(t - attack, 0) / max(decay, 1e-5))
    e = a * body
    rel_mask = t >= gate
    if np.any(rel_mask):
        x = (t[rel_mask] - gate) / max(release, 1e-4)
        e[rel_mask] *= np.exp(-x * 4.5) * np.cos(0.5 * np.pi * np.clip(x, 0, 1)) ** 0.5
    # 强制尾部归零
    tail_n = min(n, max(2, int(0.006 * SR)))
    e[-tail_n:] *= np.cos(0.5 * np.pi * np.linspace(0, 1, tail_n)) ** 2
    return e


# ---------------------------------------------------------------------------
# 振荡器（polyBLEP 抗混叠）
# ---------------------------------------------------------------------------


def _phase(freq, n, phase0=0.0):
    if np.isscalar(freq):
        dt = np.full(n, float(freq) / SR)
    else:
        dt = np.asarray(freq, dtype=float) / SR
    ph = (phase0 + np.cumsum(dt)) % 1.0
    return ph, dt


def _blep(ph, dt):
    out = np.zeros_like(ph)
    m = ph < dt
    if np.any(m):
        x = ph[m] / dt[m]
        out[m] = x + x - x * x - 1.0
    m = ph > 1.0 - dt
    if np.any(m):
        x = (ph[m] - 1.0) / dt[m]
        out[m] = x * x + x + x + 1.0
    return out


def saw(freq, n, phase0=0.0):
    ph, dt = _phase(freq, n, phase0)
    y = 2.0 * ph - 1.0
    y -= _blep(ph, dt)
    return y


def pulse(freq, n, duty=0.5, phase0=0.0):
    ph, dt = _phase(freq, n, phase0)
    y = np.where(ph < duty, 1.0, -1.0)
    y += _blep(ph, dt)
    ph2 = (ph - duty) % 1.0
    y -= _blep(ph2, dt)
    return y


def square(freq, n, phase0=0.0):
    return pulse(freq, n, 0.5, phase0)


def sine(freq, n, phase0=0.0):
    if np.isscalar(freq):
        t = np.arange(n) / SR
        return np.sin(TAU * freq * t + phase0)
    ph = np.cumsum(np.asarray(freq, dtype=float)) / SR
    return np.sin(TAU * ph + phase0)


def tri(freq, n, phase0=0.0, max_harm=9):
    """加性三角波（奇次谐波 1/k²，符号交替）。"""
    if np.isscalar(freq):
        phi = TAU * freq * np.arange(n) / SR + phase0
    else:
        phi = TAU * np.cumsum(np.asarray(freq, dtype=float)) / SR + phase0
    y = np.zeros(n)
    for i, k in enumerate(range(1, 2 * max_harm, 2)):
        y += ((-1.0) ** i) * np.sin(k * phi) / (k * k)
    return y * (8.0 / np.pi ** 2)


def supersaw(freq, n, cents=(-14, -7, 0, 7, 14), pans=(-0.75, -0.4, 0.0, 0.4, 0.75), phase0=0.0, rng=None):
    """多锯齿失谐叠层，返回 (2, n) 立体声，按 1/√voices 归一。"""
    rng = rng or np.random.default_rng(1)
    L = np.zeros(n)
    R = np.zeros(n)
    for i, c in enumerate(cents):
        ph = phase0 + (rng.random() * 0.9 + i * 0.137)
        y = saw(freq * 2.0 ** (c / 1200.0), n, ph)
        p = pans[i % len(pans)]
        a = (p + 1.0) * np.pi / 4.0
        L += y * np.cos(a)
        R += y * np.sin(a)
    g = 1.0 / np.sqrt(max(1, len(cents)))
    return np.stack([L * g, R * g])


def fm_tone(freq, n, ratio=2.0, index=2.0, idx_tau=0.12, amp_tau=0.3, attack=0.003,
            mod_ratio2=None, index2=0.0, drive=0.0):
    """简易 FM 音色：调制指数指数衰减；可叠第二调制器。返回 mono。"""
    t = np.arange(n) / SR
    a = np.clip(t / max(attack, 1e-4), 0, 1)
    a = np.sin(0.5 * np.pi * a) ** 2
    idx = index * np.exp(-t / max(idx_tau, 1e-4))
    if np.isscalar(freq):
        ph = TAU * freq * t
    else:
        ph = TAU * np.cumsum(freq) / SR
    mod = np.sin(ph * ratio) * idx
    if mod_ratio2 is not None and index2 > 0:
        mod = mod + np.sin(ph * mod_ratio2) * index2 * np.exp(-t / max(idx_tau * 0.6, 1e-4))
    y = np.sin(ph + mod)
    e = a * np.exp(-t / max(amp_tau, 1e-4))
    y = y * e
    if drive:
        y = np.tanh(y * drive) / np.tanh(drive)
    tail = min(n, max(2, int(0.008 * SR)))
    y[-tail:] *= np.cos(0.5 * np.pi * np.linspace(0, 1, tail)) ** 2
    return y


# ---------------------------------------------------------------------------
# 滤波（FFT 精确 biquad / 零相位噪声整形 / 时变 OLA）
# ---------------------------------------------------------------------------


def _biquad_ba(kind, f, q=0.707, gain_db=0.0):
    f = float(np.clip(f, 12.0, SR * 0.47))
    w0 = TAU * f / SR
    cs, sn = np.cos(w0), np.sin(w0)
    alpha = sn / (2.0 * max(q, 0.05))
    A = 10.0 ** (gain_db / 40.0)
    if kind == 'lowpass':
        b = [(1 - cs) / 2, 1 - cs, (1 - cs) / 2]
        a = [1 + alpha, -2 * cs, 1 - alpha]
    elif kind == 'highpass':
        b = [(1 + cs) / 2, -(1 + cs), (1 + cs) / 2]
        a = [1 + alpha, -2 * cs, 1 - alpha]
    elif kind == 'bandpass':
        b = [alpha, 0, -alpha]
        a = [1 + alpha, -2 * cs, 1 - alpha]
    elif kind == 'notch':
        b = [1, -2 * cs, 1]
        a = [1 + alpha, -2 * cs, 1 - alpha]
    elif kind == 'peak':
        b = [1 + alpha * A, -2 * cs, 1 - alpha * A]
        a = [1 + alpha / A, -2 * cs, 1 - alpha / A]
    elif kind == 'lowshelf':
        sq = 2.0 * np.sqrt(A) * alpha
        b = [A * ((A + 1) - (A - 1) * cs + sq), 2 * A * ((A - 1) - (A + 1) * cs), A * ((A + 1) - (A - 1) * cs - sq)]
        a = [(A + 1) + (A - 1) * cs + sq, -2 * ((A - 1) + (A + 1) * cs), (A + 1) + (A - 1) * cs - sq]
    elif kind == 'highshelf':
        sq = 2.0 * np.sqrt(A) * alpha
        b = [A * ((A + 1) + (A - 1) * cs + sq), -2 * A * ((A - 1) + (A + 1) * cs), A * ((A + 1) + (A - 1) * cs - sq)]
        a = [(A + 1) - (A - 1) * cs + sq, 2 * ((A - 1) - (A + 1) * cs), (A + 1) - (A - 1) * cs - sq]
    else:
        raise ValueError('unknown biquad: ' + kind)
    b = np.asarray(b, dtype=float) / a[0]
    a = np.asarray(a, dtype=float) / a[0]
    return b, a


def _H(w, bands):
    """给定角频率数组 w，返回级联 biquad 的复频响。bands: [(kind, f, q, gain_db)]。"""
    z = np.exp(-1j * w)
    z2 = z * z
    H = np.ones_like(z)
    for band in bands:
        kind, f = band[0], band[1]
        q = band[2] if len(band) > 2 else 0.707
        g = band[3] if len(band) > 3 else 0.0
        b, a = _biquad_ba(kind, f, q, g)
        H *= (b[0] + b[1] * z + b[2] * z2) / (a[0] + a[1] * z + a[2] * z2)
    return H


def fft_eq(x, bands, circular=False, tail=0.35):
    """级联 biquad 均衡。circular=True 时按输入长度环形处理（循环素材）；否则补尾。"""
    x = np.asarray(x, dtype=float)
    single = x.ndim == 1
    if single:
        x = x[None, :]
    n = x.shape[1]
    if circular:
        m = n
        out_n = n
    else:
        out_n = n + int(tail * SR)
        m = 1 << int(np.ceil(np.log2(out_n)))
    w = TAU * np.fft.rfftfreq(m, 1.0 / SR)
    H = _H(w, bands)
    y = np.fft.irfft(np.fft.rfft(x, m, axis=1) * H[None, :], m, axis=1)[:, :out_n]
    return y[0] if single else y


def fft_lowpass(x, f, q=0.707, circular=False, tail=0.35):
    return fft_eq(x, [('lowpass', f, q, 0.0)], circular=circular, tail=tail)


def fft_highpass(x, f, q=0.707, circular=False, tail=0.35):
    return fft_eq(x, [('highpass', f, q, 0.0)], circular=circular, tail=tail)


def _mag(freqs, kind, f, q=0.707, gain_db=0.0):
    """模拟原型幅频（用于噪声整形，零相位）。"""
    f = max(f, 5.0)
    A = 10.0 ** (gain_db / 40.0)
    r = freqs / f
    if kind == 'lowpass':
        return 1.0 / np.sqrt((1 - r * r) ** 2 + (r / max(q, 0.05)) ** 2)
    if kind == 'highpass':
        return (r * r) / np.sqrt((1 - r * r) ** 2 + (r / max(q, 0.05)) ** 2)
    if kind == 'bandpass':
        return (r / max(q, 0.05)) / np.sqrt((1 - r * r) ** 2 + (r / max(q, 0.05)) ** 2)
    if kind == 'notch':
        return np.abs(1 - r * r) / np.sqrt((1 - r * r) ** 2 + (r / max(q, 0.05)) ** 2)
    if kind == 'peak':
        return 1.0 + (A - 1.0) * np.exp(-((np.log2(np.maximum(r, 1e-6))) / (0.7 / max(q, 0.1))) ** 2)
    raise ValueError('unknown shape: ' + kind)


def shaped_noise(n, shapes, rng, normalize_rms=True):
    """零相位整形噪声：shapes = [(kind, f, q)]。"""
    w = rng.standard_normal(n)
    W = np.fft.rfft(w)
    freqs = np.fft.rfftfreq(n, 1.0 / SR)
    H = np.ones_like(freqs)
    for s in shapes:
        kind, f = s[0], s[1]
        q = s[2] if len(s) > 2 else 0.707
        H *= _mag(freqs, kind, f, q)
    y = np.fft.irfft(W * H, n)
    if normalize_rms:
        y = y / (np.sqrt(np.mean(y * y)) + 1e-12)
    return y


def tv_filter(x, cutoff, kind='lowpass', q=1.2, block=1024, hop=256):
    """时变 biquad 滤波器（OLA + 逐块 FFT，环形），cutoff 为逐采样曲线或标量。"""
    x = np.asarray(x, dtype=float)
    single = x.ndim == 1
    if not single:
        return np.stack([tv_filter(ch, cutoff, kind, q, block, hop) for ch in x])
    n = len(x)
    cut = np.full(n, float(cutoff)) if np.isscalar(cutoff) else np.asarray(cutoff, dtype=float)
    win = 0.5 - 0.5 * np.cos(TAU * np.arange(block) / block)
    y = np.zeros(n)
    wsum = np.zeros(n)
    freqs = np.fft.rfftfreq(block, 1.0 / SR)
    w = TAU * freqs / SR
    z = np.exp(-1j * w)
    z2 = z * z
    cache = {}
    for start in range(0, n, hop):
        idx = (start + np.arange(block)) % n
        c = float(np.clip(np.mean(cut[idx]), 25.0, SR * 0.46))
        key = (kind, int(round(c / 6.0)), round(float(q), 2))
        H = cache.get(key)
        if H is None:
            b, a = _biquad_ba(kind, c, q, 0.0)
            H = (b[0] + b[1] * z + b[2] * z2) / (a[0] + a[1] * z + a[2] * z2)
            cache[key] = H
        seg = x[idx] * win
        blk = np.fft.irfft(np.fft.rfft(seg) * H, block)
        y[idx] += blk * win
        wsum[idx] += win * win
    return y / np.maximum(wsum, 1e-9)


# ---------------------------------------------------------------------------
# 混响 / 延迟 / 侧链
# ---------------------------------------------------------------------------


def make_ir(decay=1.6, damp=4200.0, hp=220.0, predelay=0.018, seed=7, early=0.35):
    """合成混响脉冲响应（立体声，去相关），-60dB 时间 ≈ decay 秒。"""
    rng = np.random.default_rng(seed)
    n = int((decay * 1.1 + predelay + 0.08) * SR)
    t = np.arange(n) / SR
    out = np.zeros((2, n))
    for ch in range(2):
        noise = shaped_noise(n, [('lowpass', damp, 0.7), ('highpass', hp, 0.7), ('lowpass', 14500, 0.7)], rng)
        env = np.exp(-np.maximum(t - predelay, 0) / (decay / 6.9)) * (t >= predelay)
        ir = noise * env
        # 早期反射（稀疏、衰减）
        n_early = int(0.085 * SR)
        if early > 0 and n_early > 10:
            pos = rng.integers(0, n_early, size=12)
            amp = rng.uniform(0.3, 1.0, size=12) * np.exp(-pos / (0.04 * SR)) * early
            sign = rng.choice([-1.0, 1.0], size=12)
            taps = np.zeros(n)
            np.add.at(taps, pos, amp * sign)
            taps = fft_lowpass(taps, 6000, 0.7, circular=False, tail=0.01)[:n]
            ir = ir + taps * 0.6
        # 归一化能量
        ir = ir / (np.sqrt(np.sum(ir * ir)) + 1e-12)
        out[ch] = ir
    return out


def reverb_wet(x, ir, circular=True):
    """用立体声 IR 对 x 做卷积，返回立体声湿声（不缩放）。"""
    x = np.asarray(x, dtype=float)
    n = x.shape[-1]
    if x.ndim == 1:
        x = np.stack([x, x])
    if circular:
        out = np.empty((2, n))
        for ch in range(2):
            X = np.fft.rfft(x[ch])
            H = np.fft.rfft(ir[ch], n)
            out[ch] = np.fft.irfft(X * H, n)
        # 轻微交叉，加宽但不破坏单声道兼容
        return np.stack([0.93 * out[0] + 0.14 * out[1], 0.93 * out[1] + 0.14 * out[0]])
    m = 1 << int(np.ceil(np.log2(n + ir.shape[1])))
    out = np.empty((2, m))
    for ch in range(2):
        out[ch] = np.fft.irfft(np.fft.rfft(x[ch], m) * np.fft.rfft(ir[ch], m), m)
    return out[:, : n + ir.shape[1] - 1]


def pingpong(x, delay_samples, feedback=0.42, taps=5, damp=3000.0, circular=True):
    """乒乓延迟湿声（立体声）。x → 单声道汇总 → 低通 → 交替左右。"""
    x = np.asarray(x, dtype=float)
    if x.ndim == 2:
        mono = 0.5 * (x[0] + x[1])
    else:
        mono = x
    n = len(mono)
    dark = fft_lowpass(mono, damp, 0.7, circular=circular)
    if circular:
        wet = np.zeros((2, n))
        d = int(round(delay_samples)) % n
        for k in range(1, taps + 1):
            shift = np.roll(dark, k * d)
            amp = feedback ** k
            if k % 2 == 1:
                wet[0] += shift * amp
                wet[1] += shift * amp * 0.22
            else:
                wet[1] += shift * amp
                wet[0] += shift * amp * 0.22
        return wet
    wet = np.zeros((2, n + taps * int(delay_samples)))
    dark = np.concatenate([dark, np.zeros(taps * int(delay_samples))])
    for k in range(1, taps + 1):
        amp = feedback ** k
        dst = 0 if k % 2 == 1 else 1
        wet[dst, k * int(delay_samples):] += dark[: len(wet[dst]) - k * int(delay_samples)] * amp
        wet[1 - dst, k * int(delay_samples):] += dark[: len(wet[1 - dst]) - k * int(delay_samples)] * amp * 0.22
    return wet


def sidechain_env(L, positions_sec, depth=0.5, attack=0.006, release=0.14):
    """由 kick 位置生成侧链压缩包络（1=不压，1-depth=最压），环形。"""
    n_k = int(0.55 * SR)
    tk = np.arange(n_k) / SR
    kernel = np.exp(-np.maximum(tk - attack, 0) / release) * np.sin(0.5 * np.pi * np.clip(tk / attack, 0, 1)) ** 2
    acc = np.zeros(L)
    idx0 = np.arange(n_k)
    for p in positions_sec:
        s = int(round(p * SR)) % L
        idx = (s + idx0) % L
        acc[idx] += kernel
    acc = np.clip(acc, 0.0, 1.0)
    return 1.0 - depth * acc


# ---------------------------------------------------------------------------
# 鼓组与常用音色
# ---------------------------------------------------------------------------


def kick(rng, tune=1.0, dur=0.42, f0=150.0, f1=44.0, amp_tau=0.13, pitch_tau=0.03,
         click=0.3, drive=1.6):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f0 *= tune
    f1 *= tune
    f = f1 + (f0 - f1) * np.exp(-t / pitch_tau)
    phase = TAU * np.cumsum(f) / SR
    amp = np.exp(-t / amp_tau) * (1.0 - np.exp(-t / 0.0012))
    y = np.sin(phase) * amp
    nc = min(n, int(0.014 * SR))
    if click > 0 and nc > 4:
        tc = np.arange(nc) / SR
        c = rng.standard_normal(nc) * np.exp(-tc / 0.0022)
        c = np.diff(c, prepend=0.0)
        y[:nc] += c * click * 1.1
    y = np.tanh(y * drive) / np.tanh(drive)
    return norm_peak(fade_edges(y, 0.0, 0.012), 1.0)


def tom(rng, tune=1.0, dur=0.36, f0=170.0, f1=72.0, amp_tau=0.12, pitch_tau=0.05, drive=1.2):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = (f1 + (f0 - f1) * np.exp(-t / pitch_tau)) * tune
    phase = TAU * np.cumsum(f) / SR
    amp = np.exp(-t / amp_tau) * (1 - np.exp(-t / 0.0015))
    y = np.sin(phase) * amp
    nc = min(n, int(0.01 * SR))
    if nc > 4:
        tc = np.arange(nc) / SR
        c = rng.standard_normal(nc) * np.exp(-tc / 0.003)
        c = np.diff(c, prepend=0.0)
        y[:nc] += c * 0.35
    y = np.tanh(y * drive) / np.tanh(drive)
    return norm_peak(fade_edges(y, 0.0, 0.015), 1.0)


def snare(rng, tune=1.0, dur=0.34, noise_tau=0.095, tone=190.0, tone2=335.0,
          tone_tau=0.065, tone_gain=0.55, noise_gain=1.0, click=0.35, drive=1.5, clap=0.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    # 噪声层：宽带 + 高频脆感
    nz = shaped_noise(n, [('highpass', 900, 0.7), ('bandpass', 2300, 0.55), ('lowpass', 11000, 0.7), ('highpass', 3500, 0.7)], rng)
    nenv = env_perc(n, attack=0.001, tau=noise_tau)
    nz = nz * nenv
    # 体声：两个下滑正弦
    f1 = (tone + 110.0 * np.exp(-t / 0.018)) * tune
    f2 = vector_freq(tone2 * tune, n)
    body = (np.sin(TAU * np.cumsum(f1) / SR) * 0.8 + np.sin(TAU * np.cumsum(f2) / SR) * 0.5)
    benv = env_perc(n, attack=0.001, tau=tone_tau)
    body = body * benv
    y = nz * noise_gain * 0.85 + body * tone_gain
    y = norm_peak(y, 0.82)
    # 拍手层
    if clap > 0:
        cl = np.zeros(n)
        for k, off in enumerate((0.0, 0.011, 0.023, 0.034)):
            s = int(off * SR)
            m = n - s
            if m <= 0:
                continue
            c = shaped_noise(m, [('bandpass', 1500, 1.1), ('highpass', 700, 0.7), ('lowpass', 9000, 0.7)], rng)
            e = env_perc(m, attack=0.001, tau=0.011 if k < 3 else 0.085)
            cl[s:] += c * e * (0.75 if k < 3 else 1.0)
        cl = cl / (peak(cl) + 1e-9) * 0.65
        y = y + cl * clap
    # 瞬态 click
    nc = min(n, int(0.008 * SR))
    if click > 0 and nc > 4:
        tc = np.arange(nc) / SR
        c = rng.standard_normal(nc) * np.exp(-tc / 0.0018)
        c = np.diff(c, prepend=0.0)
        y[:nc] += c * click * 0.7
    y = np.tanh(y * drive) / np.tanh(drive)
    return norm_peak(fade_edges(y, 0.0, 0.015), 1.0)


def vector_freq(f, n):
    return np.full(n, float(f))


def hat(rng, dur=0.09, tau=0.018, cutoff=7600.0, q=0.8, metallic=0.25, attack=0.001):
    n = int(dur * SR)
    nz = shaped_noise(n, [('highpass', cutoff, q), ('bandpass', 9800, 1.1), ('lowpass', 14500, 0.7)], rng)
    e = env_perc(n, attack=attack, tau=tau, tail=0.004)
    y = nz * e
    if metallic > 0:
        t = np.arange(n) / SR
        # 少量非谐金属泛音（808 式）
        m = sum(np.sin(TAU * f * t + i) for i, f in enumerate((6200.0, 7800.0, 9100.0, 11300.0)))
        y += m * e * metallic * 0.22
    return norm_peak(fade_edges(y, 0.0, 0.006), 1.0)


def shaker(rng, dur=0.085, attack=0.009, tau=0.026, cutoff=6200.0):
    n = int(dur * SR)
    nz = shaped_noise(n, [('bandpass', 6800, 1.2), ('highpass', 3800, 0.7), ('lowpass', 12500, 0.7)], rng)
    e = env_perc(n, attack=attack, tau=tau, tail=0.006)
    return norm_peak(fade_edges(nz * e, 0.0, 0.008), 1.0)


def rim(rng, tune=1.0, dur=0.09):
    n = int(dur * SR)
    t = np.arange(n) / SR
    y = np.sin(TAU * 1750 * tune * t) * np.exp(-t / 0.0065) * 0.65
    y += np.sin(TAU * 470 * tune * t) * np.exp(-t / 0.016) * 0.4
    nz = shaped_noise(n, [('bandpass', 2800, 1.6), ('highpass', 1200, 0.7)], rng)
    y += nz * np.exp(-t / 0.012) * 0.45
    y = np.tanh(y * 1.4) / np.tanh(1.4)
    return norm_peak(fade_edges(y, 0.0, 0.006), 1.0)


def tambourine(rng, dur=0.24, tau=0.075, double=True):
    n = int(dur * SR)
    t = np.arange(n) / SR
    nz = shaped_noise(n, [('highpass', 5200, 0.7), ('bandpass', 8600, 1.3), ('lowpass', 13000, 0.7)], rng)
    e = env_perc(n, attack=0.002, tau=tau, tail=0.008)
    y = nz * e
    if double:
        s = int(0.032 * SR)
        m = n - s
        if m > 0:
            nz2 = shaped_noise(m, [('highpass', 5800, 0.7), ('bandpass', 9200, 1.3), ('lowpass', 13000, 0.7)], rng)
            e2 = env_perc(m, attack=0.002, tau=tau * 0.75, tail=0.008)
            y[s:] += nz2 * e2 * 0.65
    return norm_peak(fade_edges(y, 0.0, 0.01), 1.0)


def cowbell(rng, tune=1.0, dur=0.22, tau=0.065):
    n = int(dur * SR)
    t = np.arange(n) / SR
    y = square(540.0 * tune, n, 0.3) * 0.5 + pulse(800.0 * tune, n, 0.35, 0.21) * 0.5
    y = fft_eq(y, [('bandpass', 1050 * tune, 1.1, 0.0), ('highpass', 420, 0.7, 0.0)], circular=False, tail=0.05)[:n]
    e = env_perc(n, attack=0.0015, tau=tau, tail=0.01)
    y = np.tanh(y * e * 2.0)
    return norm_peak(fade_edges(y, 0.0, 0.01), 1.0)


def crash(rng, dur=2.4, tau=0.65, cutoff=4200.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    nz = shaped_noise(n, [('highpass', cutoff, 0.7), ('bandpass', 7600, 0.8), ('lowpass', 14500, 0.7)], rng)
    e = env_perc(n, attack=0.003, tau=tau, tail=0.02)
    y = nz * e
    # 金属泛音簇
    m = sum(np.sin(TAU * f * t + i * 0.7) * np.exp(-t / (tau * (0.55 + 0.1 * i))) for i, f in enumerate((5230.0, 6710.0, 7890.0, 9270.0, 10900.0)))
    y += m * 0.12 * (1 - np.exp(-t / 0.004))
    return norm_peak(fade_edges(y, 0.0, 0.03), 1.0)


def riser(rng, dur, f0=300.0, f1=5200.0, q=1.6, curve=2.2):
    """噪声上行 riser（返回 stereo），幅度从 0 渐强到峰值后快速收掉。"""
    n = int(dur * SR)
    t = np.arange(n) / SR
    nz = shaped_noise(n, [('bandpass', (f0 + f1) * 0.5, q), ('highpass', 120, 0.7)], rng)
    cut = f0 * (f1 / f0) ** (t / dur)
    y = tv_filter(nz, cut, kind='bandpass', q=q)
    e = (t / dur) ** curve
    e_tail = int(0.03 * SR)
    e[-e_tail:] *= np.cos(0.5 * np.pi * np.linspace(0, 1, e_tail)) ** 2
    y = norm_peak(y * e, 1.0)
    return np.stack([y, y])


def reverse_swell(rng, dur, cutoff=3500.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    nz = shaped_noise(n, [('highpass', cutoff, 0.7), ('bandpass', 6500, 0.8)], rng)
    e = (t / dur) ** 2.5
    e[-int(0.02 * SR):] *= np.cos(0.5 * np.pi * np.linspace(0, 1, int(0.02 * SR))) ** 2
    y = norm_peak(nz * e, 1.0)
    return np.stack([y, y])


# ---------------------------------------------------------------------------
# 旋律音色
# ---------------------------------------------------------------------------


def pad_chord(notes, gate, rng, attack=0.7, release=1.1, detune=16.0, cutoff=1500.0,
              q=0.65, gains=None, lfo_rate=0.17, lfo_depth=0.12, sub=0.0, bright_mix=0.0):
    """多音 supersaw pad，返回立体声（长度 gate+release）。"""
    rel = release
    n = int((gate + rel) * SR)
    t = np.arange(n) / SR
    out = np.zeros((2, n))
    for i, nm in enumerate(notes):
        f = hz(nm) if isinstance(nm, str) else float(nm)
        g = 1.0 if gains is None else gains[i]
        cents = tuple(np.linspace(-detune, detune, 5))
        ps = supersaw(f, n, cents=cents, pans=(-0.82, -0.42, 0.0, 0.42, 0.82), phase0=rng.random(), rng=rng)
        out += ps * g
    out = fft_eq(out, [('lowpass', cutoff, q, 0.0), ('highpass', 130, 0.7, 0.0)], circular=False, tail=0.25)[:, :n]
    env = env_pad(n, attack, rel)
    # 缓慢 LFO，给 pad 呼吸感
    if lfo_depth > 0:
        env = env * (1.0 - lfo_depth * 0.5 + lfo_depth * 0.5 * np.sin(TAU * lfo_rate * t + rng.random() * 6.28))
    out *= env
    if sub > 0:
        low = sum(sine(hz(nm) * 0.5, n) for nm in notes) / max(1, len(notes))
        out[0] += low * env * sub * 0.7
        out[1] += low * env * sub * 0.7
    return out


def synth_pluck(f, dur, rng=None, kind='saw', cutoff=2800.0, cutoff_dark=650.0, q=1.6,
                tau=0.11, bright_tau=0.035, gain=1.0, detune=6.0, attack=0.002):
    """拨弦/琶音音色（mono）：saw=滤波拨弦，fm=FM 钟拨，glass=玻璃正弦簇。"""
    n = int(dur * SR)
    t = np.arange(n) / SR
    if kind == 'fm':
        y = fm_tone(f, n, ratio=2.0, index=2.4, idx_tau=0.055, amp_tau=tau, attack=attack)
        y = y * gain
        return norm_peak(fade_edges(y, 0.0, 0.008), 1.0)
    if kind == 'glass':
        y = (np.sin(TAU * f * t) * np.exp(-t / tau)
             + 0.42 * np.sin(TAU * f * 2.76 * t + 0.4) * np.exp(-t / (tau * 0.55))
             + 0.22 * np.sin(TAU * f * 5.4 * t + 1.1) * np.exp(-t / (tau * 0.3)))
        e = env_perc(n, attack=attack, tau=tau, tail=0.008)
        y = np.tanh(y * (0.4 + 0.6 * e) * 0.8) * e
        return norm_peak(fade_edges(y * gain, 0.0, 0.008), 1.0)
    # saw / square 混合
    y = saw(f * 2.0 ** (detune / 1200.0), n, 0.13) * 0.5 + saw(f * 2.0 ** (-detune / 1200.0), n, 0.53) * 0.5
    y += square(f, n, 0.31) * 0.25 + sine(f * 0.5, n) * 0.22
    bright = fft_lowpass(y, cutoff, q, circular=False, tail=0.08)[:n]
    dark = fft_lowpass(y, cutoff_dark, 0.7, circular=False, tail=0.08)[:n]
    mixb = np.exp(-t / max(bright_tau, 1e-4))
    y = bright * mixb + dark * (1.0 - mixb)
    e = env_perc(n, attack=attack, tau=tau, tail=0.008)
    y = np.tanh(y * e * 1.3) / np.tanh(1.3)
    return norm_peak(fade_edges(y * gain, 0.0, 0.008), 1.0)


def bass_note(f, dur, kind='saw', cutoff=650.0, q=1.2, drive=1.3, release=0.04,
              attack=0.004, decay=0.16, sustain=0.72, sub=0.5, bright_cut=1500.0, bright_tau=0.045,
              detune=3.0):
    """贝斯单音（mono）。kind: 'saw' 合成器滚动贝斯 / 'funk' 短促放克贝斯 / 'slap' 更亮的 slap。"""
    n = int((dur + release) * SR)
    t = np.arange(n) / SR
    if kind == 'saw':
        raw = saw(f * 2.0 ** (detune / 1200.0), n, 0.1) * 0.55 + saw(f * 2.0 ** (-detune / 1200.0), n, 0.6) * 0.55
        raw += square(f, n, 0.2) * 0.3
        bright = fft_lowpass(raw, bright_cut, q, circular=False, tail=0.06)[:n]
        dark = fft_lowpass(raw, cutoff, q, circular=False, tail=0.06)[:n]
        mixb = np.exp(-t / max(bright_tau, 1e-4))
        y = bright * mixb + dark * (1 - mixb)
        e = env_gate(n, dur, attack=attack, release=release, sustain=sustain, decay=decay)
    else:
        # 放克/slap：锯齿+方波，亮/暗两层交叉，更强 attack & 更短衰减
        raw = saw(f * 2.0 ** (detune / 1200.0), n, 0.15) * 0.5 + pulse(f, n, 0.38, 0.42) * 0.45
        raw += saw(f * 2.0, n, 0.33) * 0.25
        bc = bright_cut if kind == 'slap' else cutoff * 1.9
        bright = fft_lowpass(raw, bc, 1.7, circular=False, tail=0.06)[:n]
        dark = fft_lowpass(raw, cutoff * 0.62, 0.8, circular=False, tail=0.06)[:n]
        mixb = np.exp(-t / max(bright_tau, 1e-4))
        y = bright * mixb + dark * (1 - mixb)
        e = env_gate(n, dur, attack=attack, release=release, sustain=0.5, decay=max(0.10, decay))
    if sub > 0:
        y += sine(f, n) * sub + sine(f * 0.5, n) * sub * 0.32
    y = y * e
    y = np.tanh(y * drive * 1.5) / np.tanh(drive * 1.5)
    return norm_peak(fade_edges(y, 0.0, 0.012), 1.0)


def lead_synth(f, dur, rng=None, kind='saw', cutoff=3300.0, q=1.0, attack=0.012,
               decay=0.14, sustain=0.78, release=0.16, vibrato_rate=5.4, vibrato_cents=11.0,
               vib_delay=0.14, detune=7.0, bright_tau=0.06, bright_cut=5200.0, f_prev=None,
               glide=0.045, drive=1.25, sub=0.35):
    """单音主旋律合成器（mono）：锯齿叠层 + 方波 + 次八度，带延迟颤音与滑音。"""
    f_prev = f if f_prev is None else f_prev
    n = int((dur + release) * SR)
    t = np.arange(n) / SR
    # 滑音（从 f_prev 到 f）
    if glide > 0 and abs(f_prev - f) > 1e-3:
        gl = f + (f_prev - f) * np.exp(-t / glide)
    else:
        gl = np.full(n, f)
    # 颤音（延迟出现的频率调制）
    vib = np.zeros(n)
    if vibrato_cents > 0:
        depth = np.clip((t - vib_delay) / 0.12, 0, 1) * (vibrato_cents / 1200.0) * np.log(2.0)
        vib = depth * np.sin(TAU * vibrato_rate * t)
    freq = gl * np.exp(vib)
    if kind == 'square':
        raw = pulse(freq, n, 0.36, 0.11) * 0.8
    else:
        raw = saw(freq * 2.0 ** (detune / 1200.0), n, 0.13) * 0.48
        raw += saw(freq * 2.0 ** (-detune / 1200.0), n, 0.47) * 0.48
        raw += pulse(freq, n, 0.4, 0.29) * 0.26
    bright = fft_lowpass(raw, bright_cut, q, circular=False, tail=0.08)[:n]
    dark = fft_lowpass(raw, cutoff, q, circular=False, tail=0.08)[:n]
    mixb = np.exp(-t / max(bright_tau, 1e-4))
    y = bright * mixb + dark * (1 - mixb)
    if sub > 0:
        y += sine(gl, n) * sub * 0.5
    e = env_adsr(n, attack, decay, sustain, release)
    y = y * e
    y = np.tanh(y * drive * 1.4) / np.tanh(drive * 1.4)
    return norm_peak(fade_edges(y, 0.0, 0.012), 1.0)


def whistle(f, dur, rng, f_prev=None, attack=0.045, release=0.09, vibrato_rate=5.3,
            vibrato_cents=14.0, breath=0.08):
    """西部口哨：正弦 + 延迟颤音 + 气声；可从上音滑入。"""
    f_prev = f if f_prev is None else f_prev
    n = int((dur + release) * SR)
    t = np.arange(n) / SR
    gl = f + (f_prev - f) * np.exp(-t / 0.035)
    vib = np.clip((t - 0.09) / 0.18, 0, 1) * (vibrato_cents / 1200.0) * np.log(2.0) * np.sin(TAU * vibrato_rate * t)
    freq = gl * np.exp(vib)
    ph = TAU * np.cumsum(freq) / SR
    y = np.sin(ph) * 0.82 + np.sin(ph * 2.0) * 0.1 + np.sin(ph * 3.0) * 0.035
    if breath > 0:
        nz = shaped_noise(n, [('bandpass', min(f * 2.2, 5000.0), 2.2), ('highpass', 800, 0.7)], rng)
        y += nz * breath * (0.6 + 0.4 * np.sin(ph * 0.5) ** 2)
    e = env_adsr(n, attack, 0.06, 0.88, release)
    y = y * e
    return norm_peak(fade_edges(y, 0.0, 0.01), 1.0)


def ks_guitar(f, dur, rng, decay=0.9962, brightness=0.42, body_low=110.0, body_high=3200.0,
              drive=1.1, tremolo=0.0, trem_rate=5.2, pick=0.35):
    """Karplus-Strong 拨弦（西部 twang），带拾音器 EQ。"""
    n = int(dur * SR)
    N = max(2, int(round(SR / f)))
    exc = rng.uniform(-1.0, 1.0, N)
    # 亮度：把激励与低通版本混合
    exc_lp = np.convolve(exc, np.ones(3) / 3.0, mode='same')
    exc = exc * (1 - brightness) + exc_lp * brightness
    buf = list(exc)
    out = np.empty(n)
    idx = 0
    for i in range(n):
        v = buf[idx]
        out[i] = v
        nxt = buf[(idx + 1) % N]
        buf[idx] = decay * 0.5 * (v + nxt)
        idx = (idx + 1) % N
    # 避免开头噪声爆点：起音平滑
    att = int(0.0015 * SR)
    out[:att] *= np.linspace(0, 1, att)
    out = fft_eq(out, [('highpass', body_low, 0.7, 0.0), ('peak', 210.0, 1.2, 3.0), ('lowpass', body_high, 0.8, 0.0), ('peak', 1400.0, 1.0, 2.0)], circular=False, tail=0.12)[:n]
    if pick > 0:
        nc = min(n, int(0.012 * SR))
        tc = np.arange(nc) / SR
        c = shaped_noise(nc, [('highpass', 2200, 0.7)], rng) * np.exp(-tc / 0.0022)
        out[:nc] += c * pick * 0.35
    if tremolo > 0:
        t = np.arange(n) / SR
        out *= 1.0 - tremolo * 0.5 + tremolo * 0.5 * np.sin(TAU * trem_rate * t + 0.4)
    out = np.tanh(out * drive * 0.8) / np.tanh(drive * 0.8)
    # 尾部自然衰减后强制淡出
    return norm_peak(fade_edges(out, 0.0, 0.02), 1.0)


def rhodes(f, dur, rng=None, ratio=1.0, index=1.9, idx_tau=0.35, amp_tau=0.9, attack=0.004,
           detune=4.0, tine=0.32, bright=2600.0, tremolo=0.0, trem_rate=4.2):
    """FM 电钢（Rhodes 感），立体声（轻微失谐双声部）。"""
    n = int(dur * SR)
    t = np.arange(n) / SR
    parts = []
    for sgn in (-1.0, 1.0):
        ff = f * 2.0 ** (sgn * detune / 1200.0)
        y = fm_tone(ff, n, ratio=ratio, index=index, idx_tau=idx_tau, amp_tau=amp_tau, attack=attack)
        if tine > 0:
            y = y + fm_tone(ff * 2.0, n, ratio=3.01, index=index * 0.7, idx_tau=idx_tau * 0.4, amp_tau=amp_tau * 0.45, attack=attack) * tine
        parts.append(y)
    stereo = np.stack([parts[0] * 0.85 + parts[1] * 0.25, parts[1] * 0.85 + parts[0] * 0.25])
    stereo = fft_eq(stereo, [('lowpass', bright, 0.7, 0.0), ('highpass', 90, 0.7, 0.0)], circular=False, tail=0.12)[:, :n]
    e = env_adsr(n, attack, 0.35, 0.35, 0.2)
    stereo *= e
    if tremolo > 0:
        lfo = 1.0 - tremolo * 0.5 + tremolo * 0.5 * np.sin(TAU * trem_rate * t)
        stereo *= lfo
    return norm_peak(fade_edges(stereo, 0.0, 0.02), 1.0)


def clav(f, dur, rng=None, cutoff=2400.0, tau=0.09, drive=1.6):
    """短促 clavi 感拨弦（mono）。"""
    n = int(dur * SR)
    t = np.arange(n) / SR
    raw = pulse(f, n, 0.28, 0.07) * 0.6 + saw(f * 1.003, n, 0.41) * 0.4
    y = fft_lowpass(raw, cutoff, 1.5, circular=False, tail=0.06)[:n]
    e = env_perc(n, attack=0.002, tau=tau, tail=0.008)
    y = np.tanh(y * e * drive) / np.tanh(drive)
    return norm_peak(fade_edges(y, 0.0, 0.008), 1.0)


def organ_chord(notes, dur, rng, attack=0.25, release=0.35, tremolo=0.18, trem_rate=5.1, cutoff=2600.0):
    """简易风琴（加法 drawbar）+ 慢颤音，用于放克段铺底。"""
    n = int((dur + release) * SR)
    t = np.arange(n) / SR
    out = np.zeros((2, n))
    for nm in notes:
        f = hz(nm) if isinstance(nm, str) else float(nm)
        for k, g in ((1.0, 0.55), (2.0, 0.28), (3.0, 0.16), (4.0, 0.1), (6.0, 0.06)):
            if f * k > SR * 0.45:
                continue
            ph = TAU * f * k * t + rng.random() * 6.28
            v = np.sin(ph) * g
            p = 0.18 * np.sin(TAU * 0.11 * t + k)
            out[0] += v * (0.7 + 0.3 * np.cos((p + 1) * np.pi / 4))
            out[1] += v * (0.7 + 0.3 * np.sin((p + 1) * np.pi / 4))
    out = fft_eq(out, [('lowpass', cutoff, 0.7, 0.0), ('highpass', 140, 0.7, 0.0)], circular=False, tail=0.2)[:, :n]
    e = env_pad(n, attack, release)
    trem = 1.0 - tremolo * 0.5 + tremolo * 0.5 * np.sin(TAU * trem_rate * t)
    out *= e * trem
    return out


def bell(f, dur, index=2.0, ratio=3.01, tine=0.4, tau=0.35):
    """铃/钟：FM + 高泛音，用于高光与音效层。"""
    n = int(dur * SR)
    y = fm_tone(f, n, ratio=ratio, index=index, idx_tau=max(0.05, tau * 0.5), amp_tau=tau, attack=0.002)
    if tine > 0:
        y += fm_tone(f * 2.0, n, ratio=2.0, index=index * 0.8, idx_tau=tau * 0.35, amp_tau=tau * 0.45, attack=0.002) * tine
    return norm_peak(fade_edges(y, 0.0, 0.015), 1.0)


def sub_sine(f, dur, attack=0.01, release=0.08, tau=None):
    n = int(dur * SR)
    y = sine(f, n)
    if tau is None:
        e = env_gate(n, dur - release, attack=attack, release=release, sustain=0.9, decay=0.5)
    else:
        e = env_perc(n, attack=attack, tau=tau)
    return y * e


# ---------------------------------------------------------------------------
# 循环音轨与混音
# ---------------------------------------------------------------------------


class Track:
    def __init__(self, name, spb=20000, bars=8, beats_per_bar=4, seed=1):
        self.name = name
        self.spb = int(spb)
        self.bars = bars
        self.bpb = beats_per_bar
        self.beats = bars * beats_per_bar
        self.L = self.spb * self.beats
        self.dur = self.L / SR
        self.bpm = 60.0 * SR / self.spb
        self.stems = {}
        self.rng = np.random.default_rng(seed)

    def b(self, beat):
        """beat -> 秒"""
        return beat * self.spb / SR

    def stem(self, name):
        if name not in self.stems:
            self.stems[name] = np.zeros((2, self.L))
        return self.stems[name]

    def add(self, stem, sig, t, gain=1.0, pan=0.0):
        """环形加样：t 秒；sig 为 mono(1D) 或 stereo(2D)。"""
        dest = self.stem(stem) if isinstance(stem, str) else stem
        _circ_add(dest, sig, t, gain, pan)

    def addb(self, stem, sig, beat, gain=1.0, pan=0.0):
        self.add(stem, sig, self.b(beat), gain, pan)

    def events(self):
        """所有 stem 名称"""
        return list(self.stems.keys())


def _circ_add(dest, sig, t, gain=1.0, pan=0.0):
    """把 sig 加到 dest（2, L）的 t 秒处，越界部分环形绕回。"""
    L = dest.shape[1]
    sig = np.asarray(sig, dtype=float)
    if sig.ndim == 1:
        a = (float(np.clip(pan, -1, 1)) + 1.0) * np.pi / 4.0
        gL = np.cos(a) * np.sqrt(2.0) * gain
        gR = np.sin(a) * np.sqrt(2.0) * gain
        l = sig * gL
        r = sig * gR
    else:
        gl = 1.0 - max(0.0, pan)
        gr = 1.0 + min(0.0, pan)
        l = sig[0] * gain * gl
        r = sig[1] * gain * gr
    s = int(round(t * SR)) % L
    _add_wrap(dest[0], s, l)
    _add_wrap(dest[1], s, r)


def _add_wrap(ch, s, vals):
    L = len(ch)
    n = len(vals)
    if n == 0:
        return
    if n > L:
        # 折叠超长信号
        k = 0
        while k < n:
            m = min(L, n - k)
            ch[:m] += vals[k:k + m]
            k += m
        return
    first = min(L - s, n)
    ch[s:s + first] += vals[:first]
    if first < n:
        ch[:n - first] += vals[first:]


def mixdown(track, plan, target_rms_db=-16.5, ceiling=0.92, master_eq=None, clip=True, verbose=True):
    """按 plan 混合各 stem（plan: {stem: {'gain':x, ...}} 或 {stem: gain}），母带处理并返回 (2,L)。

    plan 支持每 stem：
      gain     线性增益
      reverb   (wet, ir_name) 或 (wet, decay, damp) —— 用总线混响，返回额外湿声
      delay    (wet, delay_s, feedback, damp) —— 乒乓延迟
      duck     (depth, positions_beats, attack, release) —— 侧链
      duck_from 复用同一组 kick 位置；也可直接传 positions_beats
    """
    L = track.L
    mix = np.zeros((2, L))
    ir_cache = {}

    def get_ir(spec):
        # spec: 'hall' / (decay, damp, hp, pre)
        if isinstance(spec, str):
            params = {'hall': (2.2, 3800.0, 240.0, 0.022, 7),
                      'room': (0.9, 5200.0, 260.0, 0.008, 11),
                      'plate': (1.5, 5200.0, 280.0, 0.012, 13),
                      'canyon': (2.8, 2600.0, 180.0, 0.045, 17),
                      'big': (3.2, 3200.0, 200.0, 0.03, 19)}[spec]
        else:
            params = tuple(spec)
        if params not in ir_cache:
            ir_cache[params] = make_ir(decay=params[0], damp=params[1], hp=params[2], predelay=params[3], seed=params[4])
        return ir_cache[params]

    for name, cfg in plan.items():
        if name not in track.stems:
            if verbose:
                print(f'  [warn] missing stem {name}')
            continue
        x = track.stems[name]
        if isinstance(cfg, (int, float)):
            cfg = {'gain': float(cfg)}
        if 'rms' in cfg:
            # 以“该 stem 在母带前混音中的目标 RMS(dBFS)”反推增益，便于在无法试听时精确配平
            g = db(float(cfg['rms'])) / max(1e-9, rms(x))
        else:
            g = float(cfg.get('gain', 1.0))
        if g == 0:
            continue
        dry = x
        if cfg.get('eq'):
            dry = fft_eq(dry, cfg['eq'], circular=True)
        ducked = dry
        if cfg.get('duck'):
            depth = cfg['duck'][0]
            positions = cfg['duck'][1]
            atk = cfg['duck'][2] if len(cfg['duck']) > 2 else 0.006
            rel = cfg['duck'][3] if len(cfg['duck']) > 3 else 0.14
            env = sidechain_env(L, [track.b(p) for p in positions], depth=depth, attack=atk, release=rel)
            ducked = ducked * env
        mix += ducked * g
        if cfg.get('reverb'):
            wet, spec = cfg['reverb'][0], cfg['reverb'][1]
            ir = get_ir(spec)
            mix += reverb_wet(ducked, ir) * (g * wet)
        if cfg.get('delay'):
            wet, dsec, fb, damp = cfg['delay']
            wet_sig = pingpong(ducked, dsec * SR, feedback=fb, taps=5, damp=damp, circular=True)
            # 第一条回声已经包含在 feedback^k 中
            mix += wet_sig * (g * wet)

    # ----- 母带 -----
    mix = mix - np.mean(mix, axis=1, keepdims=True)
    bands = [('highpass', 28.0, 0.7, 0.0)]
    if master_eq:
        bands += master_eq
    mix = fft_eq(mix, bands, circular=True)
    target = db(target_rms_db)
    for _ in range(6):
        mix *= target / max(1e-9, rms(mix))
        pk = peak(mix)
        if pk <= ceiling:
            break
        if clip:
            # 软限幅：只压峰值，低中电平近似不变
            mix = ceiling * np.tanh(mix / ceiling)
        else:
            mix *= ceiling / pk
            break
    # 最后归一到 RMS，同时保证峰值不超 0.985；去残余直流
    mix *= target / max(1e-9, rms(mix))
    mix -= np.mean(mix, axis=1, keepdims=True)
    pk = peak(mix)
    if pk > 0.985:
        mix *= 0.985 / pk
    if verbose:
        lr = np.corrcoef(mix[0], mix[1])[0, 1]
        print(f'  mastered: rms={20*np.log10(rms(mix)+1e-12):.2f} dBFS  peak={20*np.log10(pk+1e-12):.2f} dBFS  crest={20*np.log10(pk/(rms(mix)+1e-12)):.1f} dB  LRcorr={lr:.2f}')
    return mix


def write_wav(path, x, dither=True):
    """写 16-bit PCM 立体声 WAV。"""
    x = np.asarray(x, dtype=float)
    if x.ndim == 1:
        x = np.stack([x, x])
    x = x.T  # (n, 2)
    if dither:
        rng = np.random.default_rng(20260101)
        d = (rng.random(x.shape) - rng.random(x.shape)) / 32768.0
        x = x + d
    pcm = np.round(np.clip(x, -1.0, 1.0) * 32767.0).astype('<i2')
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with wave.open(path, 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def loop_analysis(x, label=''):
    """循环质量分析：电平、峰值、声道相关、接缝跳变、频段能量。"""
    x = np.asarray(x, dtype=float)
    L = x.shape[1]
    pk = peak(x)
    r = rms(x)
    lr = float(np.corrcoef(x[0], x[1])[0, 1])
    # 接缝处样点差 vs 相邻差的中位/99分位
    diffs = np.abs(np.diff(x, axis=1))
    seam = float(np.max(np.abs(x[:, 0] - x[:, -1])))
    q999 = float(np.quantile(diffs, 0.999))
    # 频段能量
    X = np.abs(np.fft.rfft(x, axis=1)) ** 2
    f = np.fft.rfftfreq(L, 1 / SR)
    tot = np.sum(X) + 1e-20
    bands = [(20, 80), (80, 200), (200, 500), (500, 1200), (1200, 3000), (3000, 6000), (6000, 12000), (12000, 16000)]
    be = []
    for lo, hi in bands:
        m = (f >= lo) & (f < hi)
        be.append(10 * np.log10(np.sum(X[:, m]) / tot + 1e-20))
    print(f'[{label}] L={L} dur={L/SR:.3f}s peak={20*np.log10(pk+1e-12):.2f}dBFS rms={20*np.log10(r+1e-12):.2f}dBFS '
          f'seam={seam:.5f} (adj p99.9={q999:.5f}) LRcorr={lr:.2f}')
    print('   bands(dB): ' + ' '.join(f'{lo}-{hi}:{v:.1f}' for (lo, hi), v in zip(bands, be)))
    return {'L': L, 'peak': pk, 'rms': r, 'seam': seam, 'adj999': q999, 'lr': lr, 'bands': be}
