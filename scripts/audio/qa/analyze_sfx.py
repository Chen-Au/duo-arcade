#!/usr/bin/env python
"""analyze_sfx.py — 复核导出的 SFX WAV（时长/电平/频谱重心/频段占比），可选绘制频段图。

用法：python scripts/audio/qa/analyze_sfx.py <wav_dir> [--plot]
（先用 export-sfx.mjs 导出；纯 numpy，绘图需 matplotlib，仅 QA 用。）
"""
from __future__ import annotations

import glob
import os
import sys
import wave

import numpy as np

BANDS = [(20, 120), (120, 500), (500, 2000), (2000, 6000), (6000, 16000)]


def read_wav(path):
    with wave.open(path, 'rb') as w:
        ch, sw, fr, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
        raw = w.readframes(n)
    x = np.frombuffer(raw, dtype='<i2').astype(np.float64) / 32768.0
    return x.reshape(-1, ch).T, fr


def stats(path):
    x, sr = read_wav(path)
    mono = x.mean(axis=0)
    n = len(mono)
    pk = float(np.max(np.abs(x)))
    rms = float(np.sqrt(np.mean(mono ** 2) + 1e-20))
    # 有效长度：-55dBFS 以上
    env = np.abs(mono)
    thr = 10 ** (-55 / 20)
    idx = np.where(env > thr)[0]
    end_ms = (idx[-1] + 1) / sr * 1000 if len(idx) else 0
    # 频段占比（对整段做 FFT 能量）
    nfft = 1 << int(np.ceil(np.log2(max(1, n))))
    X = np.abs(np.fft.rfft(mono, nfft)) ** 2
    f = np.fft.rfftfreq(nfft, 1 / sr)
    tot = X.sum() + 1e-20
    bands = [10 * np.log10(X[(f >= lo) & (f < hi)].sum() / tot + 1e-20) for lo, hi in BANDS]
    cent = float((X * f).sum() / tot)
    # 能量重心（去掉前 2ms 起音的瞬态后，估算主音高频率）
    low = (f >= 60) & (f < 2000)
    dom = float(f[low][np.argmax(X[low])])
    # 包络衰减：峰值后到 -30dB 的时间
    ipk = int(np.argmax(np.abs(mono)))
    tail = np.abs(mono)[ipk:]
    t30 = None
    thr30 = np.max(np.abs(mono)) * 10 ** (-30 / 20)
    below = np.where(tail < thr30)[0]
    if len(below):
        t30 = below[0] / sr * 1000
    return dict(name=os.path.splitext(os.path.basename(path))[0], dur=n / sr * 1000, end=end_ms, peak=pk, rms=rms,
                centroid=cent, dom=dom, bands=bands, t30=t30)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    wav_dir = args[0] if args else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sfx-wav')
    files = sorted(glob.glob(os.path.join(wav_dir, '*.wav')))
    if not files:
        print('no wav files in', wav_dir)
        return
    rows = []
    print(f'{"name":<14}{"end(ms)":>8}{"peak dB":>9}{"rms dB":>8}{"cent Hz":>9}{"dom Hz":>8}{"t-30dB":>8}  bands 20-120/120-500/500-2k/2k-6k/6k+ (dB)')
    for p in files:
        s = stats(p)
        rows.append(s)
        print(f'{s["name"]:<14}{s["end"]:>8.0f}{20*np.log10(s["peak"]+1e-12):>9.1f}{20*np.log10(s["rms"]+1e-12):>8.1f}'
              f'{s["centroid"]:>9.0f}{s["dom"]:>8.0f}{(s["t30"] or 0):>8.0f}  ' + '/'.join(f'{b:.0f}' for b in s['bands']))
    if '--plot' in sys.argv:
        import matplotlib
        matplotlib.use('Agg')
        import matplotlib.pyplot as plt

        names = [r['name'] for r in rows]
        cents = [r['centroid'] for r in rows]
        fig, ax = plt.subplots(figsize=(14, 6))
        ax.bar(names, cents, color='#ff5c8a')
        ax.set_yscale('log')
        ax.set_ylabel('spectral centroid (Hz)')
        ax.tick_params(axis='x', rotation=70, labelsize=8)
        ax.set_title('SFX spectral centroid (log)')
        ax.grid(alpha=0.25)
        plt.tight_layout()
        out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'plots', 'sfx-centroids.png')
        os.makedirs(os.path.dirname(out), exist_ok=True)
        plt.savefig(out, dpi=110)
        print('plot ->', out)


if __name__ == '__main__':
    main()
