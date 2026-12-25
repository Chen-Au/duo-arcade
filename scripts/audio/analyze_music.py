#!/usr/bin/env python
"""analyze_music.py — 对 public/audio/music/*.wav 做客观检查并输出频谱图。

用法：python scripts/audio/analyze_music.py [--plot] [--only hub]
依赖：numpy；生成频谱图需要 matplotlib（仅分析用，生成音乐不需要）。
输出图：scripts/audio/qa/plots/<track>.png
"""
from __future__ import annotations

import argparse
import glob
import os
import sys
import wave

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from synthkit import SR, loop_analysis, rms, peak  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
MUSIC_DIR = os.path.join(ROOT, 'public', 'audio', 'music')
PLOT_DIR = os.path.join(ROOT, 'scripts', 'audio', 'qa', 'plots')


def read_wav(path):
    with wave.open(path, 'rb') as w:
        ch = w.getnchannels()
        sw = w.getsampwidth()
        fr = w.getframerate()
        n = w.getnframes()
        raw = w.readframes(n)
    if sw != 2:
        raise ValueError('expect 16-bit wav, got %d bytes' % sw)
    x = np.frombuffer(raw, dtype='<i2').astype(np.float64) / 32768.0
    x = x.reshape(-1, ch).T
    return x, fr


def spectrogram_summary(x, sr=SR, label=''):
    mono = x.mean(axis=0)
    n = len(mono)
    nfft = 4096
    hop = 1024
    win = np.hanning(nfft)
    frames = 1 + (n - nfft) // hop
    S = np.empty((nfft // 2 + 1, frames))
    for i in range(frames):
        seg = mono[i * hop: i * hop + nfft] * win
        S[:, i] = np.abs(np.fft.rfft(seg)) ** 2
    f = np.fft.rfftfreq(nfft, 1 / sr)
    # RMS over time (per ~0.5s)
    step = int(0.5 * sr)
    r = [20 * np.log10(rms(mono[i:i + step]) + 1e-12) for i in range(0, n - step + 1, step)]
    print('  RMS/0.5s:', ' '.join(f'{v:.0f}' for v in r))
    # 频谱重心 / 侧链泵感? 只打印频段峰值位置
    for lo, hi in ((20, 80), (80, 200), (200, 500), (500, 1200), (1200, 3000), (3000, 6000), (6000, 12000)):
        m = (f >= lo) & (f < hi)
        if np.any(m):
            band = S[m].sum(axis=0)
            print(f'  {lo:>5}-{hi:<5}Hz avg={10*np.log10(band.mean()+1e-20):6.1f} dB')
    # 峰值频率（整段平均频谱前 10）
    avg = S.mean(axis=1)
    idx = np.argsort(avg)[-12:][::-1]
    print('  top bins:', ', '.join(f'{f[i]:.0f}Hz' for i in idx))
    return S, f, hop


def make_plot(name, x, sr, out_path, S=None, f=None, hop=1024):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt

    mono = x.mean(axis=0)
    dur = len(mono) / sr
    fig, axes = plt.subplots(3, 1, figsize=(16, 9), gridspec_kw={'height_ratios': [1.2, 2.6, 1.2]})
    # waveform (envelope)
    step = max(1, len(mono) // 4000)
    env = np.max(np.abs(x), axis=0)
    env = env[: len(env) // step * step].reshape(-1, step).max(axis=1)
    tt = np.arange(len(env)) * step / sr
    axes[0].fill_between(tt, -env, env, color='#ff5c8a', linewidth=0)
    axes[0].set_xlim(0, dur)
    axes[0].set_ylim(-1, 1)
    axes[0].set_title(f'{name}  waveform (peak={20*np.log10(peak(x)+1e-12):.1f} dBFS, rms={20*np.log10(rms(x)+1e-12):.1f} dBFS)')
    axes[0].grid(alpha=0.25)
    # spectrogram
    nfft = 4096
    hop2 = 1024
    frames = 1 + (len(mono) - nfft) // hop2
    S2 = np.empty((nfft // 2 + 1, frames))
    win = np.hanning(nfft)
    for i in range(frames):
        S2[:, i] = np.abs(np.fft.rfft(mono[i * hop2: i * hop2 + nfft] * win)) ** 2
    f2 = np.fft.rfftfreq(nfft, 1 / sr)
    dbS = 10 * np.log10(S2 + 1e-12)
    vmax = np.percentile(dbS, 99.5)
    im = axes[1].pcolormesh(np.arange(frames) * hop2 / sr, f2, dbS, vmin=vmax - 70, vmax=vmax, shading='auto', cmap='magma')
    axes[1].set_yscale('symlog', linthresh=200)
    axes[1].set_ylim(30, 15000)
    axes[1].set_title('spectrogram (mono sum, symlog freq)')
    axes[1].set_ylabel('Hz')
    fig.colorbar(im, ax=axes[1], pad=0.01, label='dB')
    # band energy over time
    # compute band envelopes with 50ms step
    bands = [(20, 120, '#3ee6ff', 'sub'), (120, 500, '#b07cff', 'low-mid'), (500, 2500, '#ff5c8a', 'mid'), (2500, 8000, '#d7ff4f', 'high'), (8000, 16000, '#ffb547', 'air')]
    step2 = int(0.05 * sr)
    lim = (len(mono) // step2) * step2
    seg = mono[:lim].reshape(-1, step2) * np.hanning(step2)
    F = np.fft.rfftfreq(step2, 1 / sr)
    P = np.abs(np.fft.rfft(seg, axis=1)) ** 2
    tgrid = np.arange(seg.shape[0]) * 0.05
    for lo, hi, col, lab in bands:
        m = (F >= lo) & (F < hi)
        e = 10 * np.log10(P[:, m].sum(axis=1) + 1e-12)
        axes[2].plot(tgrid, e, color=col, label=lab, linewidth=1.0, alpha=0.9)
    axes[2].set_xlim(0, dur)
    axes[2].set_title('band energy over time (dB, 50ms frames)')
    axes[2].set_xlabel('seconds')
    axes[2].grid(alpha=0.25)
    axes[2].legend(ncol=5, fontsize=8, loc='lower center')
    axes[2].set_ylim(-20, 100)
    plt.tight_layout()
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    plt.savefig(out_path, dpi=110)
    plt.close(fig)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--plot', action='store_true')
    ap.add_argument('--only', default='')
    args = ap.parse_args()
    paths = sorted(glob.glob(os.path.join(MUSIC_DIR, '*.wav')))
    if args.only:
        paths = [p for p in paths if os.path.splitext(os.path.basename(p))[0] in args.only.split(',')]
    for p in paths:
        name = os.path.splitext(os.path.basename(p))[0]
        x, fr = read_wav(p)
        print(f'\n### {name}  ({os.path.getsize(p)/1024/1024:.2f} MB, {fr} Hz, {x.shape[1]/fr:.3f}s, {x.shape[0]}ch)')
        print(f'  clipped samples: {int(np.sum(np.abs(x) >= 0.999))}   DC: {x.mean(axis=1)}')
        loop_analysis(x, name)
        S, f, hop = spectrogram_summary(x, fr, name)
        if args.plot:
            out = os.path.join(PLOT_DIR, name + '.png')
            make_plot(name, x, fr, out, S, f, hop)
            print('  plot ->', out)


if __name__ == '__main__':
    main()
