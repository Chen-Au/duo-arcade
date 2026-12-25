#!/usr/bin/env python
"""gen_music.py — 生成无缝循环 BGM（Season 1: hub / rink / ink / duel；Season 2: kitchen / tower / gambit）。

用法（在项目根目录）：
    python scripts/audio/gen_music.py                # 生成全部 7 首到 public/audio/music
    python scripts/audio/gen_music.py --track hub    # 只生成一首
    python scripts/audio/gen_music.py --track kitchen,tower,gambit
    python scripts/audio/gen_music.py --stats        # 额外打印每个 stem 的 RMS/峰值，便于调平衡

依赖：numpy（仅此）。脚本为纯离线合成，不读取任何外部采样/版权素材。
输出：public/audio/music/{hub,rink,ink,duel,kitchen,tower,gambit}.wav
      （32kHz / 16bit / 立体声 / 精确无缝循环）。

Season 2 新增：
    kitchen — 96 BPM, F major, 20.0s, 温暖 lo-fi/funk（Rhodes + 圆贝斯 + 摇摆鼓 + 俏皮 FM 旋律 + 锅铲/蒸汽/黑胶）
    tower   — 120 BPM, D minor, 16.0s, 紧张推进太空 synthwave（四踩 + 滚动贝斯 + 16 分琶音 + 太空 shimmer）
    gambit  — 88.9 BPM, D minor, 21.6s, trip-hop / neo-noir（半速鼓 + 深贝斯 + 拨弦 riff + 风琴 + 暗色主音）

说明：
  - 每首 8 小节（4/4），循环长度 = spb(每拍采样数) × 32 拍；spb 取整数采样，使
    速度精确且循环长度便于 FFT（hub 96 BPM / rink 128 BPM / ink 111.111 BPM / duel 100 BPM）。
  - 所有混响、延迟、滤波、侧链均按循环长度做环形处理；音符/尾音超出结尾会绕回开头，
    因此循环接缝处是连续的稳态，不存在“淡出再淡入”的接缝。
  - 母带：高通 28Hz → 逐 stem 平衡 → RMS 归一 + 软限幅（峰值 < -0.15 dBFS，实际远低于 0 dBFS）。
  - 随机种子固定，结果可复现。
"""
from __future__ import annotations

import argparse
import os
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from synthkit import (  # noqa: E402
    SR, TAU, Track, bass_note, bell, clav, cowbell, crash, db, env_gate, fft_eq, hat, hz, kick, ks_guitar, lead_synth,
    loop_analysis, mixdown, organ_chord, pad_chord, peak, pingpong, pulse, rhodes, rim, riser, rms,
    reverse_swell, reverb_wet, saw, shaped_noise, shaker, sine, snare, sub_sine, synth_pluck,
    tambourine, tom, tv_filter, whistle, write_wav,
)

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT_DIR = os.path.join(ROOT, 'public', 'audio', 'music')


def stem_stats(tr, names=None, label=''):
    """调试：打印每个 stem 的 RMS/峰值（dB）。"""
    print(f'  [{label}] stem stats:')
    for name in sorted(tr.stems.keys()):
        if names and name not in names:
            continue
        x = tr.stems[name]
        r = rms(x)
        p = peak(x)
        print(f'    {name:<10} rms={20*np.log10(r+1e-12):6.1f} dB  peak={20*np.log10(p+1e-12):6.1f} dB  ' + ('#' * int(max(0, min(40, (20*np.log10(r+1e-12) + 50) * 0.8)))))


def _chord_pad(tr, rng, notes, start_beat, gate_beats, attack=0.8, release=1.4, cutoff=1500, gain=1.0, detune=16, lfo_rate=0.17, lfo_depth=0.12, stem='pad', highpass=140):
    buf = pad_chord(notes, tr.b(gate_beats), rng, attack=attack, release=release, detune=detune, cutoff=cutoff, lfo_rate=lfo_rate, lfo_depth=lfo_depth)
    buf = buf / (peak(buf) + 1e-9)
    tr.addb(stem, buf, start_beat, gain=gain)


# ===========================================================================
# 1) HUB — “ONLY OPEN FOR TWO”  96 BPM · D major · dreamy synthwave
# ===========================================================================
def render_hub(verbose=True):
    tr = Track('hub', spb=20000, bars=8, seed=101)  # 96 BPM, 20.0s
    rng = np.random.default_rng(101)
    b = tr.b

    # ---------- 和声（每 2 小节一个和弦：vi–IV–I–V in D） ----------
    chords = [
        dict(root='B2', pad=['B3', 'F#3', 'D4', 'A4', 'C#5'], arp=['B4', 'D5', 'F#5', 'A5', 'C#6'], shimmer=['F#5', 'B5'], bell='F#6'),
        dict(root='G2', pad=['G3', 'B3', 'D4', 'A4', 'B4'], arp=['G4', 'B4', 'D5', 'A5', 'B5'], shimmer=['D5', 'G5'], bell='D6'),
        dict(root='D2', pad=['D3', 'A3', 'E4', 'F#4', 'C#5'], arp=['D5', 'F#5', 'A5', 'C#6', 'E6'], shimmer=['A5', 'D6'], bell='A6'),
        dict(root='A2', pad=['A3', 'B3', 'C#4', 'E4', 'B4'], arp=['A4', 'C#5', 'E5', 'B5', 'E6'], shimmer=['E5', 'A5'], bell='E6'),
    ]
    arp_pat_a = [0, 2, 1, 3, 2, 4, 3, 2]
    arp_pat_b = [0, 2, 3, 2, 1, 3, 4, 3]

    # ---------- PAD（2 小节一换，长起音/长尾） ----------
    for ci, ch in enumerate(chords):
        start = ci * 8
        _chord_pad(tr, rng, ch['pad'], start, 8, attack=1.0, release=1.7, cutoff=1420, detune=17, gain=1.0, lfo_rate=0.14 + 0.02 * ci, lfo_depth=0.16)
        # 高八度微光层
        _chord_pad(tr, rng, ch['shimmer'], start, 8, attack=1.5, release=2.1, cutoff=3000, detune=9, gain=0.34, lfo_rate=0.23 + 0.03 * ci, lfo_depth=0.3, stem='shimmer')

    # ---------- 贝斯（柔和 8 分律动 + 长音 sub） ----------
    bass_pat = [(0.0, 0.80, 0), (1.0, 0.42, 0), (1.5, 0.38, 12), (2.0, 0.62, 0), (2.75, 0.32, 0), (3.25, 0.30, 0), (3.5, 0.36, 7)]
    for ci, ch in enumerate(chords):
        root = hz(ch['root'])
        for bar_i in range(2):
            bar0 = ci * 8 + bar_i * 4
            for beat, dur, semi in bass_pat:
                f = root * 2.0 ** (semi / 12.0)
                y = bass_note(f, tr.b(dur), kind='saw', cutoff=360.0, bright_cut=1050.0, q=1.0,
                              sub=0.62, decay=0.3, sustain=0.74, drive=1.15, release=0.035)
                tr.addb('bass', y, bar0 + beat, gain=0.92 if beat in (0.0, 2.0) else 0.8)
        # 持续低音低频托底（每 2 小节一根）
        s = sub_sine(root, tr.b(8) - 0.06, attack=0.06, release=0.25, tau=None)
        tr.addb('sub', s, ci * 8, gain=0.8)

    # ---------- ARP（八分音符玻璃拨弦 + 乒乓延迟） ----------
    for ci, ch in enumerate(chords):
        notes = ch['arp']
        for bar_i in range(2):
            pat = arp_pat_a if bar_i == 0 else arp_pat_b
            bar0 = ci * 8 + bar_i * 4
            for i, idx in enumerate(pat):
                f = hz(notes[idx])
                y = synth_pluck(f, 0.9, rng, kind='glass', tau=0.34, gain=1.0)
                vel = 1.0 if i in (0, 4) else 0.78
                pan = (-0.32 if i % 2 == 0 else 0.32) + (0.12 if idx >= 3 else 0.0)
                tr.addb('arp', y, bar0 + i * 0.5, gain=0.72 * vel + 0.1 * rng.random(), pan=pan)
        # 高音 FM 星光：每两小节一个长尾钟
        fb = hz(ch['bell'])
        tr.addb('sparkle', bell(fb, 2.6, index=1.25, ratio=2.0, tine=0.35, tau=1.0), ci * 8 + 0.05, gain=0.55, pan=0.15)
        tr.addb('sparkle', bell(fb * 1.5, 2.2, index=1.0, ratio=2.0, tine=0.3, tau=0.8), ci * 8 + 0.32, gain=0.32, pan=-0.28)
    # 末尾四个上行高音，绕回开头
    for i, nm in enumerate(['D6', 'E6', 'F#6', 'A6']):
        tr.addb('sparkle', bell(hz(nm), 1.6, index=1.1, ratio=2.0, tine=0.32, tau=0.6), 30.0 + i * 0.25, gain=0.3 + 0.04 * i, pan=(-0.3 + 0.2 * i))

    # ---------- LEAD（第 5–8 小节，温柔合成器主旋律） ----------
    lead_events = [
        ('F#5', 16, 1.5, 0.95), ('E5', 17.5, 0.5, 0.8), ('D5', 18, 1.0, 0.9), ('A4', 19, 0.75, 0.85), ('C#5', 19.75, 0.25, 0.78),
        ('D5', 20, 0.75, 0.84), ('E5', 20.75, 0.25, 0.8), ('F#5', 21, 1.5, 0.96), ('A5', 22.5, 0.5, 0.9), ('F#5', 23, 0.75, 0.86), ('E5', 23.75, 0.25, 0.8),
        ('E5', 24, 1.5, 0.95), ('C#5', 25.5, 0.5, 0.82), ('B4', 26, 0.75, 0.84), ('C#5', 26.75, 0.25, 0.78), ('E5', 27, 0.75, 0.9), ('B4', 27.75, 0.25, 0.8),
        ('A4', 28, 0.75, 0.84), ('B4', 28.75, 0.25, 0.8), ('C#5', 29, 0.75, 0.88), ('E5', 29.75, 0.25, 0.84), ('F#5', 30, 0.75, 0.92), ('E5', 30.75, 0.5, 0.84), ('D5', 31.25, 0.75, 0.86),
    ]
    prev = None
    for nm, beat, dur, vel in lead_events:
        f = hz(nm)
        y = lead_synth(f, dur * 60.0 / 96.0, rng, kind='saw', cutoff=1750.0, bright_cut=2850.0, q=0.9,
                       attack=0.028, decay=0.2, sustain=0.82, release=0.24, vibrato_rate=5.0, vibrato_cents=9.0,
                       vib_delay=0.17, detune=6.0, bright_tau=0.08, f_prev=prev, glide=0.055, drive=1.08, sub=0.28)
        tr.addb('lead', y, beat, gain=0.86 * vel, pan=0.08)
        prev = f
    # 和声层：主旋律下方 3 度（很轻）
    for nm, beat, dur, vel in [('D5', 16, 1.5, 0.6), ('F#5', 21, 1.5, 0.6), ('C#5', 24, 1.5, 0.55), ('A4', 31.25, 0.75, 0.55)]:
        y = lead_synth(hz(nm), dur * 60.0 / 96.0, rng, cutoff=1350.0, bright_cut=1900.0, attack=0.05, sustain=0.75, vibrato_cents=6.0, sub=0.15)
        tr.addb('lead', y, beat, gain=0.42 * vel, pan=-0.32)

    # ---------- DRUMS ----------
    # kick：四踩，软而暖
    for bar in range(8):
        for i in range(4):
            k = kick(rng, tune=0.94, dur=0.38, f0=116, f1=42, amp_tau=0.115, pitch_tau=0.028, click=0.1, drive=1.2)
            vel = [1.0, 0.74, 0.9, 0.72][i]
            tr.addb('kick', k, bar * 4 + i, gain=0.92 * vel)
    # snare：2、4 拍，带一点拍手与长混响
    for bar in range(8):
        for i, beat in enumerate((1, 3)):
            s = snare(rng, tune=0.93, noise_tau=0.13, tone=172, tone2=305, tone_gain=0.36, noise_gain=0.95, click=0.16, drive=1.2, clap=0.28)
            tr.addb('snare', s, bar * 4 + beat, gain=0.78 if i == 0 else 0.84)
    # hats：八分，反拍更强；末尾开镲
    for bar in range(8):
        for i in range(8):
            beat = i * 0.5
            if i == 7:
                h = hat(rng, dur=0.3, tau=0.1, cutoff=6800, metallic=0.18)
                g = 0.55
            else:
                h = hat(rng, dur=0.075, tau=0.016, cutoff=7400, metallic=0.2)
                g = [0.42, 0.9, 0.42, 0.86, 0.42, 0.9, 0.42, 0.72][i]
            tr.addb('hats', h, bar * 4 + beat, gain=0.62 * g, pan=0.18)
    # shaker：十六分，轻，带左右摆动
    for bar in range(8):
        for step in range(16):
            x = shaker(rng, dur=0.08, attack=0.008, tau=0.024)
            g = [0.55, 0.28, 0.62, 0.34][step % 4]
            tr.addb('shaker', x, bar * 4 + step * 0.25, gain=0.42 * g, pan=0.3 + 0.12 * np.sin(step * 1.1))
    # 轻 rim 点缀（小节第 2.75 / 3.25 拍）
    for bar in range(8):
        for beat in (2.75, 3.25):
            tr.addb('perc', rim(rng, tune=0.92), bar * 4 + beat, gain=0.22, pan=-0.25)
    # 过门：第 4、8 小节末 tom + 小滚奏
    fill_notes_1 = [(3.25, 0.62, 185.0), (3.5, 0.72, 160.0), (3.75, 0.82, 132.0)]
    for beat, g, f0 in fill_notes_1:
        tr.addb('perc', tom(rng, f0=f0, f1=f0 * 0.45, dur=0.3), 3 * 4 + beat, gain=g * 0.75, pan=-0.12 + (beat - 3.25) * 0.6)
    fill_notes_2 = [(3.0, 0.5, 200.0), (3.25, 0.62, 180.0), (3.5, 0.72, 158.0), (3.75, 0.8, 130.0)]
    for beat, g, f0 in fill_notes_2:
        tr.addb('perc', tom(rng, f0=f0, f1=f0 * 0.45, dur=0.32), 7 * 4 + beat, gain=g * 0.78, pan=-0.12 + (beat - 3.0) * 0.55)
    # 沙锤小滚奏（第 8 小节末）
    for i in range(8):
        tr.addb('shaker', shaker(rng, dur=0.06, attack=0.004, tau=0.018), 31.5 + i * 0.0625, gain=0.24 + 0.02 * i, pan=0.35)
    # 柔和的 crash + 反向气浪（进场 / 中段 / 绕回）
    tr.addb('perc', crash(rng, dur=2.4, tau=0.55, cutoff=5200), 0, gain=0.22, pan=-0.1)
    tr.addb('perc', crash(rng, dur=2.2, tau=0.5, cutoff=5600), 16, gain=0.28, pan=0.1)
    tr.addb('perc', reverse_swell(rng, b(2.0), cutoff=3200), 30.0, gain=0.24)
    tr.addb('perc', reverse_swell(rng, b(2.2), cutoff=3600), 13.8, gain=0.2)

    # ---------- 黑胶底噪 / 空气 ----------
    air = shaped_noise(tr.L, [('highpass', 180, 0.7), ('lowpass', 3600, 0.7), ('peak', 900, 0.8)], rng)
    t = np.arange(tr.L) / SR
    air *= 0.6 + 0.4 * np.sin(TAU * 0.05 * t + 0.4) * np.sin(TAU * 0.013 * t)
    tr.add('vinyl', np.stack([air, np.roll(air, 271)]) * 0.5, 0.0, gain=0.5)
    # 稀疏黑胶爆点
    for _ in range(46):
        pos = int(rng.integers(0, tr.L))
        ln = int(rng.integers(20, 90))
        pop = rng.standard_normal(ln) * np.exp(-np.arange(ln) / (ln * 0.25))
        pop = np.diff(pop, prepend=0.0)
        s = np.zeros(ln)
        s[:] = pop
        idx = (pos + np.arange(ln)) % tr.L
        tr.stem('vinyl')[0, idx] += s * rng.uniform(0.015, 0.06)
        tr.stem('vinyl')[1, idx] += s * rng.uniform(0.015, 0.06)

    if verbose:
        stem_stats(tr, label='hub')

    # ---------- 混音 / 母带 ----------
    plan = {
        'kick': dict(rms=-16.5, reverb=(0.06, 'room')),
        'snare': dict(rms=-22.0, reverb=(0.55, 'plate')),
        'hats': dict(rms=-30.0, reverb=(0.12, 'room'), eq=[('highpass', 3500, 0.7, 0.0)]),
        'shaker': dict(rms=-34.0, reverb=(0.1, 'room')),
        'perc': dict(rms=-27.0, reverb=(0.35, 'hall')),
        'bass': dict(rms=-16.5, duck=(0.32, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31], 0.008, 0.1)),
        'sub': dict(rms=-24.0, duck=(0.45, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31], 0.008, 0.12)),
        'pad': dict(rms=-19.5, reverb=(0.42, 'hall'), eq=[('highpass', 180, 0.7, 0.0)], duck=(0.35, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31], 0.01, 0.2)),
        'shimmer': dict(rms=-28.0, reverb=(0.55, 'hall'), eq=[('highpass', 400, 0.7, 0.0)]),
        'arp': dict(rms=-22.5, reverb=(0.42, 'hall'), delay=(0.34, 0.75 * 60.0 / 96.0, 0.4, 2700.0)),
        'sparkle': dict(rms=-26.0, reverb=(0.6, 'hall')),
        'lead': dict(rms=-20.0, reverb=(0.46, 'hall'), delay=(0.3, 0.75 * 60.0 / 96.0, 0.34, 2400.0)),
        'vinyl': dict(rms=-37.0),
    }
    mix = mixdown(tr, plan, target_rms_db=-17.6, ceiling=0.9,
                  master_eq=[('lowshelf', 110, 0.7, 1.5), ('peak', 2400, 0.7, -1.5), ('highshelf', 8000, 0.7, 1.0)])
    loop_analysis(mix, 'hub')
    write_wav(os.path.join(OUT_DIR, 'hub.wav'), mix)
    return mix


# ===========================================================================
# 2) RINK — “NEON RINK”  128 BPM · A minor · high-speed synthwave
# ===========================================================================
def render_rink(verbose=True):
    tr = Track('rink', spb=15000, bars=8, seed=202)  # 128 BPM, 15.0s
    rng = np.random.default_rng(202)
    b = tr.b
    BEAT = 60.0 / 128.0

    chords = [
        dict(root='A2', pad=['A3', 'E4', 'A4', 'C5', 'E5'], arp=['A4', 'C5', 'E5', 'A5', 'C6', 'E6'], stab=['A4', 'C5', 'E5', 'A5']),
        dict(root='F2', pad=['F3', 'C4', 'F4', 'A4', 'C5'], arp=['F4', 'A4', 'C5', 'F5', 'A5', 'C6'], stab=['F4', 'A4', 'C5', 'F5']),
        dict(root='C2', pad=['C3', 'G3', 'E4', 'G4', 'C5'], arp=['G4', 'C5', 'E5', 'G5', 'C6', 'E6'], stab=['G4', 'C5', 'E5', 'G5']),
        dict(root='G2', pad=['G3', 'D4', 'G4', 'B4', 'D5'], arp=['G4', 'B4', 'D5', 'G5', 'B5', 'D6'], stab=['G4', 'B4', 'D5', 'G5']),
    ]

    # ---------- PAD（每小节一换，侧链泵感） ----------
    for bar in range(8):
        ch = chords[bar % 4]
        _chord_pad(tr, rng, ch['pad'], bar * 4, 4, attack=0.09, release=0.22, cutoff=2250, detune=18,
                   gain=1.0, lfo_rate=0.33 + 0.04 * bar, lfo_depth=0.1)
        # 高八度明亮层（很轻），把 pad 顶起来
        _chord_pad(tr, rng, [ch['pad'][-1], ch['pad'][-1]], bar * 4, 4, attack=0.12, release=0.25,
                   cutoff=3600, detune=10, gain=0.28, lfo_rate=0.4, lfo_depth=0.18, stem='pad_hi')

    # ---------- STAB（反拍和弦切分） ----------
    for bar in range(8):
        ch = chords[bar % 4]
        for i, beat in enumerate((0.5, 1.5, 2.5, 3.5)):
            vel = [0.95, 0.82, 0.92, 0.86][i]
            for j, nm in enumerate(ch['stab']):
                f = hz(nm)
                y = synth_pluck(f, 0.30, rng, kind='saw', cutoff=4300.0, cutoff_dark=850.0, q=1.5,
                                tau=0.13, bright_tau=0.032, detune=8.0)
                pan = (-0.34 if (j + i) % 2 == 0 else 0.34)
                tr.addb('stab', y, bar * 4 + beat + j * 0.004, gain=0.72 * vel * (1.0 - 0.08 * j), pan=pan)
            # 低八度加厚
            y = synth_pluck(hz(ch['stab'][0]) * 0.5, 0.26, rng, kind='saw', cutoff=2200.0, cutoff_dark=500.0, q=1.2, tau=0.12, bright_tau=0.03)
            tr.addb('stab', y, bar * 4 + beat, gain=0.42 * vel)

    # ---------- ARP（前 4 小节八分、后 4 小节十六分） ----------
    pat8 = [0, 2, 1, 3, 4, 2, 3, 1]
    pat16 = [0, 1, 2, 3, 2, 1, 0, 2, 3, 4, 5, 4, 3, 2, 1, 0]
    for bar in range(8):
        ch = chords[bar % 4]
        notes = ch['arp']
        if bar < 4:
            for i, idx in enumerate(pat8):
                f = hz(notes[idx])
                y = synth_pluck(f, 0.34, rng, kind='saw', cutoff=3300.0, cutoff_dark=800.0, q=1.5, tau=0.085, bright_tau=0.022, detune=7.0)
                pan = -0.36 if i % 2 == 0 else 0.36
                tr.addb('arp', y, bar * 4 + i * 0.5, gain=(0.72 if i in (0, 4) else 0.56), pan=pan)
        else:
            for i, idx in enumerate(pat16):
                f = hz(notes[idx])
                y = synth_pluck(f, 0.26, rng, kind='saw', cutoff=3500.0, cutoff_dark=850.0, q=1.5, tau=0.07, bright_tau=0.02, detune=7.0)
                pan = -0.38 if i % 2 == 0 else 0.38
                tr.addb('arp', y, bar * 4 + i * 0.25, gain=(0.72 if i % 4 == 0 else 0.5), pan=pan)

    # ---------- BASS（十六分滚动 + 八度跳） ----------
    offs = [0, 0, 0, 12, 0, 0, 0, 12, 0, 0, 0, 12, 0, 0, 7, 12]
    vels = [1.0, 0.76, 0.8, 0.92, 1.0, 0.76, 0.8, 0.92, 1.0, 0.76, 0.8, 0.92, 1.0, 0.76, 0.86, 0.95]
    for bar in range(8):
        ch = chords[bar % 4]
        root = hz(ch['root'])
        for i in range(16):
            f = root * 2.0 ** (offs[i] / 12.0)
            y = bass_note(f, b(0.195), kind='saw', cutoff=520.0, bright_cut=1650.0, q=1.3, sub=0.52,
                          decay=0.12, sustain=0.68, attack=0.003, release=0.022, drive=1.55, bright_tau=0.03)
            tr.addb('bass', y, bar * 4 + i * 0.25, gain=0.9 * vels[i])
        tr.addb('sub', sub_sine(root, b(4) - 0.02, attack=0.008, release=0.05, tau=None), bar * 4, gain=0.9)

    # ---------- LEAD（第 5–8 小节，高能主旋律） ----------
    lead_events = [
        ('E5', 16, 0.75, 0.96), ('G5', 16.75, 0.25, 0.8), ('A5', 17.0, 0.75, 0.95), ('G5', 17.75, 0.25, 0.82), ('E5', 18.0, 1.0, 0.92), ('C5', 19.0, 0.5, 0.82), ('D5', 19.5, 0.5, 0.84),
        ('F5', 20, 1.0, 0.96), ('E5', 21.0, 0.5, 0.82), ('C5', 21.5, 0.5, 0.82), ('D5', 22.0, 0.75, 0.88), ('E5', 22.75, 0.25, 0.82), ('F5', 23.0, 0.75, 0.92), ('A5', 23.75, 0.25, 0.86),
        ('G5', 24, 0.75, 0.96), ('E5', 24.75, 0.25, 0.82), ('C5', 25.0, 1.0, 0.9), ('E5', 26.0, 0.5, 0.84), ('G5', 26.5, 0.5, 0.88), ('C6', 27.0, 0.75, 0.98), ('B5', 27.75, 0.25, 0.88),
        ('B5', 28, 0.75, 0.96), ('G5', 28.75, 0.25, 0.82), ('D5', 29.0, 1.0, 0.9), ('E5', 30.0, 0.5, 0.84), ('F5', 30.5, 0.5, 0.88), ('G5', 31.0, 0.75, 0.96), ('E5', 31.75, 0.25, 0.86),
    ]
    prev = None
    for nm, beat, dur, vel in lead_events:
        f = hz(nm)
        y = lead_synth(f, b(dur), rng, kind='saw', cutoff=2850.0, bright_cut=4500.0, q=1.0, attack=0.008,
                       decay=0.13, sustain=0.8, release=0.17, vibrato_rate=5.6, vibrato_cents=10.0, vib_delay=0.11,
                       detune=8.0, bright_tau=0.05, f_prev=prev, glide=0.032, drive=1.28, sub=0.32)
        tr.addb('lead', y, beat, gain=0.88 * vel)
        prev = f
    # 主旋律下方五度的和声（长音处）
    for nm, beat, dur, vel in [('A4', 16.0, 0.75, 0.9), ('C5', 18.0, 1.0, 0.9), ('C5', 20.0, 1.0, 0.9), ('G5', 24.0, 0.75, 0.9), ('E5', 27.0, 0.75, 0.9), ('D5', 31.0, 0.75, 0.9)]:
        y = lead_synth(hz(nm), b(dur), rng, cutoff=1800.0, bright_cut=2400.0, attack=0.02, sustain=0.72, vibrato_cents=6.0, sub=0.15)
        tr.addb('lead', y, beat, gain=0.36 * vel, pan=-0.28)

    # ---------- 高光FM钟（段落起点的“升空感”） ----------
    for beat, nm, g in [(16.02, 'E6', 0.5), (24.02, 'G6', 0.44), (28.02, 'B6', 0.38), (20.02, 'C6', 0.36)]:
        tr.addb('sparkle', bell(hz(nm), 1.8, index=1.4, ratio=2.0, tine=0.4, tau=0.65), beat, gain=g, pan=0.25)

    # ---------- DRUMS ----------
    for bar in range(8):
        for i in range(4):
            k = kick(rng, tune=1.0, dur=0.36, f0=155, f1=48, amp_tau=0.12, pitch_tau=0.027, click=0.35, drive=1.9)
            tr.addb('kick', k, bar * 4 + i, gain=0.94 * [1.0, 0.9, 1.0, 0.9][i])
        for i, beat in enumerate((1, 3)):
            s = snare(rng, tune=1.0, noise_tau=0.12, tone=188, tone2=330, tone_gain=0.5, noise_gain=1.0, click=0.32, drive=1.55, clap=0.58)
            tr.addb('snare', s, bar * 4 + beat, gain=0.95 if i == 0 else 0.9)
        # hats：十六分 closed + 反拍 open
        for step in range(16):
            beat = bar * 4 + step * 0.25
            if step in (2, 6, 10, 14):
                h = hat(rng, dur=0.2, tau=0.075, cutoff=7000, metallic=0.22)
                tr.addb('hats', h, beat, gain=0.95, pan=0.16)
            else:
                h = hat(rng, dur=0.07, tau=0.015, cutoff=7600, metallic=0.2)
                g = 0.55 if step % 4 == 0 else (0.28 if step % 2 == 1 else 0.42)
                tr.addb('hats', h, beat, gain=0.72 * g, pan=0.16)
            # 拍手层：只在 2、4 拍
        # shaker 十六分
        for step in range(16):
            x = shaker(rng, dur=0.075, attack=0.006, tau=0.022)
            g = [0.6, 0.3, 0.7, 0.36][step % 4]
            tr.addb('shaker', x, bar * 4 + step * 0.25, gain=(0.72 if bar >= 4 else 0.58) * g * 0.8, pan=0.32 + 0.1 * np.sin(step * 0.9))
        # 备份手拍（第 2/4 拍，增强现场感）
        for beat in (1, 3):
            tr.addb('snare', snare(rng, tune=1.06, dur=0.26, noise_tau=0.075, tone_gain=0.2, noise_gain=0.8, click=0.15, drive=1.3, clap=0.9), bar * 4 + beat, gain=0.42)

    # 过门：第 4 小节与第 8 小节
    for beat, f0, g in [(3.25, 220, 0.65), (3.5, 185, 0.74), (3.75, 150, 0.84)]:
        tr.addb('perc', tom(rng, f0=f0, f1=f0 * 0.45, dur=0.3), 12 + beat, gain=g, pan=-0.15 + (beat - 3.25) * 0.5)
    for beat, f0, g in [(3.0, 230, 0.62), (3.25, 205, 0.7), (3.5, 178, 0.78), (3.75, 148, 0.88)]:
        tr.addb('perc', tom(rng, f0=f0, f1=f0 * 0.45, dur=0.32), 28 + beat, gain=g, pan=-0.18 + (beat - 3.0) * 0.5)
    for i in range(4):
        tr.addb('snare', snare(rng, tune=1.05, dur=0.16, noise_tau=0.045, tone_gain=0.15, noise_gain=0.9, click=0.12, drive=1.3, clap=0.3), 31.5 + i * 0.125, gain=0.32 + 0.08 * i)
    # 冲击/气浪
    tr.addb('perc', crash(rng, dur=2.2, tau=0.5, cutoff=5000), 0, gain=0.32, pan=-0.12)
    tr.addb('perc', crash(rng, dur=2.4, tau=0.55, cutoff=5400), 16, gain=0.36, pan=0.12)
    tr.addb('perc', reverse_swell(rng, b(1.8), cutoff=3400), 30.2, gain=0.3)
    tr.addb('perc', reverse_swell(rng, b(1.5), cutoff=3600), 14.5, gain=0.26)
    tr.addb('perc', riser(rng, b(4.0), f0=260, f1=5400, q=1.7, curve=2.4), 28.0, gain=0.36)

    if verbose:
        stem_stats(tr, label='rink')

    kicks = [bar * 4 + i for bar in range(8) for i in range(4)]
    plan = {
        'kick': dict(rms=-13.6, reverb=(0.05, 'room')),
        'snare': dict(rms=-19.6, reverb=(0.5, 'plate')),
        'hats': dict(rms=-27.5, reverb=(0.08, 'room'), eq=[('highpass', 3800, 0.7, 0.0)]),
        'shaker': dict(rms=-33.0, reverb=(0.08, 'room')),
        'perc': dict(rms=-24.0, reverb=(0.35, 'hall')),
        'bass': dict(rms=-16.0, duck=(0.3, kicks, 0.005, 0.09)),
        'sub': dict(rms=-26.5, duck=(0.42, kicks, 0.005, 0.11)),
        'pad': dict(rms=-20.5, reverb=(0.32, 'hall'), eq=[('highpass', 170, 0.7, 0.0)], duck=(0.52, kicks, 0.008, 0.15)),
        'pad_hi': dict(rms=-27.0, reverb=(0.42, 'hall'), duck=(0.5, kicks, 0.008, 0.15)),
        'stab': dict(rms=-23.5, reverb=(0.22, 'plate'), duck=(0.32, kicks, 0.006, 0.1)),
        'arp': dict(rms=-24.5, reverb=(0.32, 'hall'), delay=(0.26, 0.75 * BEAT, 0.36, 2800.0), duck=(0.26, kicks, 0.006, 0.1)),
        'lead': dict(rms=-18.5, reverb=(0.38, 'hall'), delay=(0.24, 0.75 * BEAT, 0.34, 2500.0), duck=(0.18, kicks, 0.006, 0.1)),
        'sparkle': dict(rms=-27.5, reverb=(0.55, 'hall')),
    }
    mix = mixdown(tr, plan, target_rms_db=-15.8, ceiling=0.9,
                  master_eq=[('lowshelf', 95, 0.7, 1.2), ('peak', 2600, 0.8, -1.5), ('highshelf', 8500, 0.7, 1.2)])
    loop_analysis(mix, 'rink')
    write_wav(os.path.join(OUT_DIR, 'rink.wav'), mix)
    return mix


# ===========================================================================
# 3) INK — “INK RUSH”  111.1 BPM · E Dorian · funky breakbeat / acid bass
# ===========================================================================
def render_ink(verbose=True):
    tr = Track('ink', spb=17280, bars=8, seed=303)  # 111.11 BPM, 17.28s
    rng = np.random.default_rng(303)
    b = tr.b
    BEAT = tr.spb / SR  # 每拍秒数

    chords = [
        dict(root='E2', clav=['G4', 'B4', 'D5', 'F#5'], keys=['E3', 'G3', 'B3', 'D4', 'F#4'], brass=['E4', 'G4', 'B4', 'D5']),
        dict(root='A2', clav=['C#4', 'G4', 'B4', 'E5'], keys=['G3', 'C#4', 'E4', 'B4'], brass=['C#4', 'E4', 'G4', 'B4']),
        dict(root='E2', clav=['G4', 'B4', 'D5', 'F#5'], keys=['E3', 'G3', 'B3', 'D4', 'F#4'], brass=['E4', 'G4', 'B4', 'D5']),
        dict(root='A2', clav=['C#4', 'G4', 'B4', 'E5'], keys=['G3', 'C#4', 'E4', 'B4'], brass=['C#4', 'E4', 'G4', 'B4']),
        dict(root='C2', clav=['E4', 'G4', 'B4', 'D5'], keys=['E3', 'G3', 'B3', 'D4'], brass=['C4', 'E4', 'G4', 'B4']),
        dict(root='D2', clav=['F#4', 'A4', 'C5', 'E5'], keys=['F#3', 'A3', 'C4', 'E4'], brass=['D4', 'F#4', 'A4', 'C5']),
        dict(root='E2', clav=['G4', 'B4', 'D5', 'F#5'], keys=['E3', 'G3', 'B3', 'D4', 'F#4'], brass=['E4', 'G4', 'B4', 'D5']),
        dict(root='B2', clav=['D#4', 'F#4', 'A4', 'C5'], keys=['D#3', 'F#3', 'A3', 'C4'], brass=['D#4', 'F#4', 'A4', 'C5']),
    ]
    # 每小节 16 步的 acid 偏移（None=休止）；Em/A13 等分别取不同音阶色彩
    acid_minor = [0, None, 12, 10, 7, None, 10, 7, 0, None, 12, 10, 3, None, 5, 7]
    acid_dom = [0, None, 12, 10, 7, None, 10, 7, 0, None, 12, 10, 4, None, 7, 9]
    acid_maj = [0, None, 12, 11, 7, None, 11, 7, 0, None, 12, 11, 4, None, 7, 9]
    acid_b7 = [0, None, 12, 10, 7, None, 10, 7, 0, None, 12, 10, 4, None, 7, 10]
    acid_by_bar = [acid_minor, acid_dom, acid_minor, acid_dom, acid_maj, acid_dom, acid_minor, acid_b7]

    # ---------- ACID（连续单声道合成 → OLA 时变低通） ----------
    L = tr.L
    acid_raw = np.zeros(L)
    cut = np.full(L, 380.0)
    step_dt = 0.25 * BEAT
    accent_boost = np.zeros(L)
    for bar in range(8):
        root = hz(chords[bar]['root']) * 2.0
        prev_f = root
        for step, off in enumerate(acid_by_bar[bar]):
            if off is None:
                continue
            f = root * 2.0 ** (off / 12.0)
            slide = step in (3, 7, 11, 15)
            gate = 0.235 * BEAT if not slide else 0.245 * BEAT
            n = int((gate + 0.05) * SR)
            t = np.arange(n) / SR
            gl = f + (prev_f - f) * np.exp(-t / (0.055 if slide else 0.022))
            raw = saw(gl, n, 0.13) * 0.62 + pulse(gl, n, 0.36, 0.41) * 0.38
            e = env_gate(n, gate, attack=0.004, release=0.03, sustain=0.84, decay=0.22)
            raw = raw * e
            # 峰值大致 1：不同音高对齐
            raw = raw / 1.4
            start = int(round((bar * 4 + step * 0.25) * BEAT * SR)) % L
            idx = (start + np.arange(n)) % L
            np.add.at(acid_raw, idx, raw)
            # 滤波器包络：accent + 每音衰减的亮度
            acc = (step % 4 == 0) or (step in (3, 6, 11, 14))
            nk = int(0.16 * SR)
            k = np.arange(nk) / SR
            boost = (1250.0 if acc else 420.0) * np.exp(-k / 0.045)
            kidx = (start + np.arange(nk)) % L
            np.add.at(accent_boost, kidx, boost)
            prev_f = f
    tt = np.arange(L) / SR
    bar_len = 4 * BEAT
    cut = 330.0 + accent_boost + 130.0 * np.sin(TAU * tt / bar_len) + 80.0 * np.sin(TAU * 2 * tt / (bar_len * 2) + 0.7)
    cut = np.clip(cut, 140.0, 3400.0)
    acid = tv_filter(acid_raw, cut, kind='lowpass', q=4.0, block=1024, hop=256)
    acid = np.tanh(acid * 2.4)
    acid = acid / (peak(acid) + 1e-9) * 0.9
    tr.add('acid', np.stack([acid, acid]), 0.0, gain=1.0)

    # ---------- BASS（放克切分） ----------
    bass_events = [
        (0.0, 0.62, 0, 1.0, 'slap'), (0.75, 0.2, 0, 0.68, 'funk'), (1.5, 0.36, 14, 0.82, 'funk'),
        (2.0, 0.2, 12, 0.86, 'funk'), (2.25, 0.18, 0, 0.68, 'funk'), (2.75, 0.38, 0, 0.98, 'slap'),
        (3.0, 0.18, 7, 0.74, 'funk'), (3.25, 0.2, 12, 0.72, 'funk'), (3.5, 0.2, 7, 0.82, 'funk'), (3.75, 0.18, 10, 0.7, 'funk'),
    ]
    for bar in range(8):
        ch = chords[bar]
        root = hz(ch['root'])
        # B7#9 的 14/10 半音在属和弦上略有张力；根部保持 B2 不变
        for beat, dur, semi, vel, kind in bass_events:
            # 修正和弦色彩：Cmaj9 的 10 半音应为大七度 B(11) 而非 Bb；B7#9 的 14 半音取 #9(C, 1) 更带劲
            semi2 = semi
            if bar == 4 and semi == 10:
                semi2 = 11
            if bar == 7 and semi == 14:
                semi2 = 1
            if semi == 14 and bar in (4, 5):
                semi2 = 12  # Cmaj9/D9 用八度更稳
            f = root * 2.0 ** (semi2 / 12.0)
            y = bass_note(f, b(dur), kind=kind, cutoff=560.0 if kind == 'funk' else 500.0,
                          bright_cut=1500.0 if kind == 'funk' else 1750.0, q=1.5, sub=0.52,
                          decay=0.11, sustain=0.46, attack=0.003, release=0.025, drive=1.8, bright_tau=0.024)
            tr.addb('bass', y, bar * 4 + beat, gain=0.92 * vel)
        tr.addb('sub', sub_sine(root, b(4) - 0.02, attack=0.01, release=0.06, tau=None), bar * 4, gain=0.9)

    # ---------- CLAV 切分和弦 ----------
    clav_hits = [(0.75, 0.95), (1.5, 0.78), (2.5, 0.9), (3.25, 0.8)]
    for bar in range(8):
        ch = chords[bar]
        for i, (beat, vel) in enumerate(clav_hits):
            for j, nm in enumerate(ch['clav']):
                y = clav(hz(nm), 0.16 + 0.02 * (j == 0), rng, cutoff=2500.0, tau=0.085 + 0.012 * j, drive=1.5)
                pan = (-0.28 if (i + j) % 2 == 0 else 0.28)
                tr.addb('clav', y, bar * 4 + beat + 0.004 * j, gain=0.72 * vel * (1.0 - 0.06 * j), pan=pan)
    # 第 5–8 小节加一个弱起短切（playful）
    for bar in range(4, 8):
        ch = chords[bar]
        for j, nm in enumerate(ch['clav'][:3]):
            y = clav(hz(nm) * 2.0, 0.1, rng, cutoff=2900.0, tau=0.055, drive=1.4)
            tr.addb('clav', y, bar * 4 + 3.75 + 0.003 * j, gain=0.35, pan=-0.2 + 0.2 * j)

    # ---------- KEYS（Rhodes 长和弦，第 5–8 小节） ----------
    for bar in range(4, 8):
        ch = chords[bar]
        notes = ch['keys']
        n = int((b(4) + 0.35) * SR)
        chord_buf = np.zeros((2, n))
        for j, nm in enumerate(notes):
            r = rhodes(hz(nm), (b(4) + 0.35), rng, index=1.55, idx_tau=0.45, amp_tau=1.6, attack=0.004,
                       detune=4.0, tine=0.24, bright=2500.0, tremolo=0.2, trem_rate=4.3 + 0.2 * j)
            if r.shape[1] < n:
                r = np.pad(r, ((0, 0), (0, n - r.shape[1])))
            chord_buf += r[:, :n] * (0.82 if j == 0 else 0.7)
        chord_buf /= (peak(chord_buf) + 1e-9)
        tr.addb('keys', chord_buf, bar * 4, gain=0.9)

    # ---------- BRASS 短促切分（第 5–8 小节） ----------
    for beat, notes, vel in [
        (16.0, chords[4]['brass'], 0.85), (18.0, chords[4]['brass'], 0.6),
        (24.0, chords[6]['brass'], 0.85), (26.0, chords[6]['brass'], 0.6),
        (28.0, chords[7]['brass'], 0.9), (30.0, chords[7]['brass'], 0.64),
    ]:
        for j, nm in enumerate(notes):
            y = synth_pluck(hz(nm), 0.42, rng, kind='saw', cutoff=2500.0, cutoff_dark=650.0, q=1.2, tau=0.16, bright_tau=0.06, detune=11.0)
            tr.addb('brass', y, beat + j * 0.008, gain=0.62 * vel, pan=-0.3 + 0.2 * j)

    # ---------- LEAD（第 5–8 小节，俏皮放克主音） ----------
    lead_events = [
        ('E5', 16, 0.5, 0.9), ('G5', 16.5, 0.5, 0.84), ('A5', 17.0, 0.75, 0.96), ('G5', 17.75, 0.25, 0.82), ('E5', 18.0, 0.5, 0.86), ('D5', 18.5, 0.5, 0.82), ('E5', 19.0, 0.75, 0.92), ('G5', 19.75, 0.25, 0.84),
        ('F#5', 20, 0.75, 0.94), ('A5', 20.75, 0.25, 0.84), ('B5', 21.0, 0.75, 0.98), ('A5', 21.75, 0.25, 0.84), ('F#5', 22.0, 0.5, 0.86), ('E5', 22.5, 0.5, 0.82), ('D5', 23.0, 1.0, 0.9),
        ('E5', 24, 0.5, 0.9), ('G5', 24.5, 0.5, 0.86), ('B5', 25.0, 0.75, 0.98), ('A5', 25.75, 0.25, 0.84), ('G5', 26.0, 0.5, 0.86), ('E5', 26.5, 0.5, 0.82), ('D5', 27.0, 0.75, 0.9), ('E5', 27.75, 0.25, 0.84),
        ('D#5', 28, 0.75, 0.94), ('F#5', 28.75, 0.25, 0.84), ('A5', 29.0, 0.75, 0.96), ('B5', 29.75, 0.25, 0.86), ('A5', 30.0, 0.5, 0.86), ('F#5', 30.5, 0.5, 0.82), ('D#5', 31.0, 0.5, 0.86), ('B4', 31.5, 0.5, 0.82),
    ]
    prev = None
    for nm, beat, dur, vel in lead_events:
        f = hz(nm)
        y = lead_synth(f, b(dur), rng, kind='saw', cutoff=2600.0, bright_cut=3700.0, q=1.1, attack=0.009,
                       decay=0.11, sustain=0.74, release=0.15, vibrato_rate=5.0, vibrato_cents=8.0, vib_delay=0.1,
                       detune=7.0, bright_tau=0.045, f_prev=prev, glide=0.028, drive=1.22, sub=0.26)
        tr.addb('lead', y, beat, gain=0.9 * vel)
        prev = f
    # 主音低八度/五度点缀
    for nm, beat, dur, vel in [('E4', 16, 0.5, 0.7), ('A4', 17, 0.75, 0.7), ('E4', 20, 0.75, 0.7), ('A4', 21, 0.75, 0.7), ('B4', 25, 0.75, 0.7), ('B3', 29, 0.75, 0.7)]:
        y = lead_synth(hz(nm), b(dur), rng, cutoff=1600.0, bright_cut=2100.0, attack=0.015, sustain=0.7, vibrato_cents=5.0, sub=0.15)
        tr.addb('lead', y, beat, gain=0.36 * vel, pan=0.3)

    # ---------- DRUMS ----------
    for bar in range(8):
        # kick：0, 0.75, 1.5, 2.5 (+ 奇数小节 3.5 轻加花)
        kbeat = [(0.0, 1.0), (0.75, 0.72), (1.5, 0.84), (2.5, 0.95)]
        if bar % 2 == 1:
            kbeat.append((3.5, 0.66))
        for beat, vel in kbeat:
            k = kick(rng, tune=1.04, dur=0.3, f0=145, f1=52, amp_tau=0.09, pitch_tau=0.022, click=0.5, drive=1.7)
            tr.addb('kick', k, bar * 4 + beat, gain=0.95 * vel)
        # snare：2、4 拍 + ghost
        for beat, vel, ghost in [(1, 1.0, False), (3, 0.95, False), (1.75, 0.28, True), (2.25, 0.22, True), (3.75, 0.34, True)]:
            s = snare(rng, tune=1.02, dur=0.26, noise_tau=0.07 if ghost else 0.095, tone=195, tone2=330,
                      tone_gain=0.42, noise_gain=1.0, click=0.3 if not ghost else 0.1, drive=1.55, clap=0.0 if ghost else 0.42)
            tr.addb('snare', s, bar * 4 + beat, gain=0.82 * vel + (0.34 if not ghost else 0.0))
        # hats 16 分 + 开镲（1.5、3.5 拍）
        for step in range(16):
            beat = bar * 4 + step * 0.25
            if step in (6, 14):
                h = hat(rng, dur=0.2, tau=0.065, cutoff=6900, metallic=0.22)
                tr.addb('hats', h, beat, gain=0.7, pan=0.15)
            else:
                h = hat(rng, dur=0.065, tau=0.014, cutoff=7600, metallic=0.22)
                g = [0.55, 0.25, 0.78, 0.28, 0.5, 0.25, 0.78, 0.3, 0.55, 0.25, 0.78, 0.28, 0.5, 0.25, 0.78, 0.35][step]
                tr.addb('hats', h, beat, gain=0.66 * g, pan=0.15)
            x = shaker(rng, dur=0.07, attack=0.006, tau=0.02)
            tr.addb('shaker', x, beat, gain=0.5 * [0.6, 0.3, 0.7, 0.35][step % 4], pan=0.34)
        # tambourine：2、4 拍
        for beat in (1, 3):
            tr.addb('tamb', tambourine(rng, dur=0.22, tau=0.07), bar * 4 + beat, gain=0.55, pan=-0.28)
        # cowbell：第 5–8 小节，俏皮切分
        if bar >= 4:
            for step, g in [(2, 0.78), (5, 0.5), (10, 0.68), (13, 0.5)]:
                tr.addb('cowbell', cowbell(rng, tune=1.02, dur=0.18, tau=0.055), bar * 4 + step * 0.25, gain=g * 0.7, pan=0.28)
    # 过门：第 4 小节末小 fill，第 8 小节末滚奏
    for beat, f0, g in [(3.25, 210, 0.62), (3.5, 185, 0.72), (3.75, 155, 0.82)]:
        tr.addb('perc', tom(rng, f0=f0, f1=f0 * 0.48, dur=0.28), 12 + beat, gain=g, pan=-0.14 + (beat - 3.25) * 0.5)
    for i in range(8):
        tr.addb('snare', snare(rng, tune=1.04 + 0.02 * i, dur=0.15, noise_tau=0.04, tone_gain=0.15, noise_gain=0.9, click=0.1, drive=1.3, clap=0.3), 31.0 + i * 0.125, gain=0.28 + 0.06 * i)
    for beat, f0, g in [(3.0, 220, 0.6), (3.25, 195, 0.68), (3.5, 170, 0.76)]:
        tr.addb('perc', tom(rng, f0=f0, f1=f0 * 0.48, dur=0.3), 28 + beat, gain=g, pan=-0.16 + (beat - 3.0) * 0.5)
    tr.addb('perc', crash(rng, dur=2.0, tau=0.45, cutoff=5200), 0, gain=0.26, pan=-0.1)
    tr.addb('perc', crash(rng, dur=2.2, tau=0.5, cutoff=5600), 16, gain=0.32, pan=0.1)
    tr.addb('perc', reverse_swell(rng, b(1.6), cutoff=3200), 30.4, gain=0.26)
    tr.addb('perc', reverse_swell(rng, b(1.4), cutoff=3500), 14.6, gain=0.22)

    # ---------- 空气底噪 ----------
    air = shaped_noise(L, [('highpass', 200, 0.7), ('lowpass', 4200, 0.7)], rng)
    tr.add('air', np.stack([air, np.roll(air, 311)]), 0.0, gain=0.25)

    if verbose:
        stem_stats(tr, label='ink')

    kicks = []
    for bar in range(8):
        kicks += [bar * 4 + 0.0, bar * 4 + 0.75, bar * 4 + 1.5, bar * 4 + 2.5] + ([bar * 4 + 3.5] if bar % 2 == 1 else [])
    plan = {
        'kick': dict(rms=-14.3, reverb=(0.05, 'room')),
        'snare': dict(rms=-19.6, reverb=(0.34, 'plate')),
        'hats': dict(rms=-27.5, reverb=(0.08, 'room'), eq=[('highpass', 3800, 0.7, 0.0)]),
        'shaker': dict(rms=-34.0, reverb=(0.06, 'room')),
        'perc': dict(rms=-25.0, reverb=(0.32, 'hall')),
        'tamb': dict(rms=-31.0, reverb=(0.18, 'room')),
        'cowbell': dict(rms=-28.5, reverb=(0.22, 'plate')),
        'bass': dict(rms=-16.0, duck=(0.28, kicks, 0.005, 0.085)),
        'sub': dict(rms=-26.5, duck=(0.4, kicks, 0.005, 0.1)),
        'acid': dict(rms=-21.0, reverb=(0.12, 'room'), duck=(0.25, kicks, 0.005, 0.085)),
        'clav': dict(rms=-22.0, reverb=(0.18, 'room'), duck=(0.24, kicks, 0.005, 0.09)),
        'keys': dict(rms=-24.0, reverb=(0.34, 'hall'), eq=[('highpass', 150, 0.7, 0.0)], duck=(0.3, kicks, 0.008, 0.12)),
        'brass': dict(rms=-24.5, reverb=(0.28, 'hall'), duck=(0.22, kicks, 0.005, 0.09)),
        'lead': dict(rms=-19.0, reverb=(0.32, 'hall'), delay=(0.23, 0.75 * BEAT, 0.32, 2600.0), duck=(0.12, kicks, 0.005, 0.09)),
        'air': dict(rms=-38.0),
    }
    mix = mixdown(tr, plan, target_rms_db=-15.8, ceiling=0.9,
                  master_eq=[('lowshelf', 95, 0.7, 1.2), ('peak', 2700, 0.8, -1.2), ('highshelf', 8500, 0.7, 1.0)])
    loop_analysis(mix, 'ink')
    write_wav(os.path.join(OUT_DIR, 'ink.wav'), mix)
    return mix


# ===========================================================================
# 4) DUEL — “QUICK DRAW”  100 BPM · E minor · western electro / tense
# ===========================================================================
def render_duel(verbose=True):
    tr = Track('duel', spb=19200, bars=8, seed=404)  # 100 BPM, 19.2s
    rng = np.random.default_rng(404)
    b = tr.b
    BEAT = 0.6

    chords = [
        dict(root='E2', organ=['E3', 'G3', 'B3', 'D4', 'E4'], strings=['E3', 'B3', 'G4']),
        dict(root='C2', organ=['C3', 'E3', 'G3', 'B3', 'D4'], strings=['C3', 'G3', 'E4']),
        dict(root='G2', organ=['G3', 'B3', 'D4', 'G4', 'B4'], strings=['G3', 'D4', 'B4']),
        dict(root='D2', organ=['D3', 'F#3', 'A3', 'D4', 'E4'], strings=['D3', 'A3', 'F#4']),
        dict(root='E2', organ=['E3', 'G3', 'B3', 'D4', 'E4'], strings=['E3', 'B3', 'G4']),
        dict(root='C2', organ=['C3', 'E3', 'G3', 'B3', 'D4'], strings=['C3', 'G3', 'E4']),
        dict(root='A2', organ=['A2', 'E3', 'A3', 'C4', 'E4'], strings=['A2', 'E4', 'C5']),
        dict(root='B2', organ=['B2', 'D#3', 'F#3', 'A3', 'C4'], strings=['B2', 'F#4', 'D#4']),
    ]

    # ---------- 风 ----------
    L = tr.L
    tt = np.arange(L) / SR
    wind = np.zeros((2, L))
    for ch in range(2):
        base = shaped_noise(L, [('bandpass', 480, 0.55), ('highpass', 160, 0.7), ('lowpass', 1900, 0.7)], rng)
        gust = (0.58 + 0.24 * np.sin(TAU * 2 * tt / tr.dur + 0.5 * ch) + 0.14 * np.sin(TAU * 5 * tt / tr.dur + 1.1 + 0.6 * ch)
                + 0.09 * np.sin(TAU * 11 * tt / tr.dur + 0.3 + ch))
        howl = shaped_noise(L, [('bandpass', 430, 4.0), ('highpass', 220, 0.7)], rng)
        howl_lfo = 0.45 + 0.55 * np.sin(TAU * 3 * tt / tr.dur + 2.0 + 0.5 * ch) ** 2
        wind[ch] = base * gust * 0.85 + howl * howl_lfo * 0.42
    tr.add('wind', wind, 0.0, gain=1.0)

    # ---------- 风琴/弦乐铺底 ----------
    for bar in range(8):
        ch = chords[bar]
        org = organ_chord(ch['organ'], b(4), rng, attack=0.18, release=0.32, tremolo=0.17, trem_rate=4.8, cutoff=1850.0)
        org = org / (peak(org) + 1e-9)
        # organ_chord 的长度是 gate+release；tr.addb 自动绕回
        tr.addb('pad', org, bar * 4, gain=1.0)
        _chord_pad(tr, rng, ch['strings'], bar * 4, 4, attack=0.55, release=0.75, cutoff=1050, detune=14, gain=1.0,
                   lfo_rate=0.22 + 0.02 * bar, lfo_depth=0.22, stem='strings')
    # 风琴的轻微磁带抖动（音高）无法简单后置，这里用轻微 tremolo 已在 organ_chord 里完成

    # ---------- 贝斯 / 脉冲 ----------
    pulse_offs = [0, 0, 0, 7, 0, 0, 0, 12]
    pulse_vels = [1.0, 0.54, 0.7, 0.64, 0.92, 0.54, 0.7, 0.6]
    for bar in range(8):
        root = hz(chords[bar]['root'])
        for i in range(8):
            f = root * 2.0 ** (pulse_offs[i] / 12.0)
            y = bass_note(f, b(0.30), kind='saw', cutoff=230.0, bright_cut=720.0, q=1.35, sub=0.58,
                          decay=0.12, sustain=0.55, attack=0.006, release=0.03, drive=1.38, bright_tau=0.018)
            tr.addb('bass', y, bar * 4 + i * 0.5, gain=0.92 * pulse_vels[i])
        s = sub_sine(root, b(4) - 0.04, attack=0.03, release=0.12, tau=None)
        tr.addb('sub', s, bar * 4, gain=0.9)

    # ---------- 拨弦吉他（Karplus-Strong twang） ----------
    riff = {
        0: [('E3', 0.0, 1.4, 1.0, True), ('E3', 1.75, 0.25, 0.62, False), ('G3', 2.0, 0.5, 0.82, False), ('A3', 2.5, 0.75, 0.92, False), ('G3', 3.25, 0.25, 0.66, False), ('E3', 3.5, 0.5, 0.8, False)],
        1: [('C3', 0.0, 1.2, 0.96, True), ('E3', 1.25, 0.25, 0.62, False), ('G3', 1.5, 0.75, 0.86, False), ('A3', 2.5, 0.5, 0.8, False), ('G3', 3.0, 0.5, 0.76, False), ('E3', 3.5, 0.5, 0.72, False)],
        2: [('G3', 0.0, 1.0, 0.94, True), ('D3', 1.5, 0.5, 0.72, False), ('G3', 2.0, 0.75, 0.86, False), ('B3', 2.75, 0.25, 0.68, False), ('A3', 3.0, 0.5, 0.76, False), ('G3', 3.5, 0.5, 0.7, False)],
        3: [('D3', 0.0, 1.0, 0.94, True), ('A3', 1.5, 0.5, 0.72, False), ('D4', 2.0, 0.75, 0.9, False), ('C#4', 2.75, 0.25, 0.7, False), ('A3', 3.0, 0.5, 0.76, False), ('F#3', 3.5, 0.5, 0.7, False)],
        4: [('E3', 0.0, 1.4, 1.0, True), ('E3', 1.75, 0.25, 0.64, False), ('G3', 2.0, 0.5, 0.84, False), ('A3', 2.5, 0.75, 0.94, False), ('G3', 3.25, 0.25, 0.68, False), ('E3', 3.5, 0.5, 0.82, False)],
        5: [('C3', 0.0, 1.2, 0.97, True), ('E3', 1.25, 0.25, 0.64, False), ('G3', 1.5, 0.75, 0.88, False), ('A3', 2.5, 0.5, 0.82, False), ('G3', 3.0, 0.5, 0.78, False), ('E3', 3.5, 0.5, 0.74, False)],
        6: [('A3', 0.0, 1.0, 0.96, True), ('C4', 1.5, 0.5, 0.74, False), ('E4', 2.0, 0.75, 0.92, False), ('D4', 2.75, 0.25, 0.7, False), ('C4', 3.0, 0.5, 0.78, False), ('A3', 3.5, 0.5, 0.72, False)],
        7: [('B3', 0.0, 0.75, 0.96, True), ('A3', 0.75, 0.25, 0.64, False), ('F#3', 1.0, 0.5, 0.8, False), ('D#4', 1.5, 0.75, 0.92, False), ('B3', 2.25, 0.25, 0.66, False), ('A3', 2.5, 0.5, 0.8, False), ('F#3', 3.0, 0.5, 0.74, False), ('B3', 3.5, 0.5, 0.82, False)],
    }
    for bar, events in riff.items():
        for nm, beat, dur, vel, dbl in events:
            f = hz(nm)
            dsec = min(1.9, dur * BEAT + 0.65)
            y = ks_guitar(f, dsec, rng, decay=0.9966, brightness=0.4, body_low=105.0, body_high=3100.0, pick=0.42, drive=1.12)
            tr.addb('guitar', y, bar * 4 + beat, gain=0.95 * vel, pan=0.16)
            if dbl:
                y2 = ks_guitar(f * 0.5, min(2.2, dsec + 0.3), rng, decay=0.9972, brightness=0.34, body_low=75.0, body_high=2300.0, pick=0.3, drive=1.08)
                tr.addb('guitar', y2, bar * 4 + beat, gain=0.42 * vel, pan=-0.22)
    # 吉他颤音（Tremolo），增加 spaghetti western 味
    t = np.arange(L) / SR
    trem = 1.0 - 0.13 * 0.5 + 0.13 * 0.5 * np.sin(TAU * 4.3 * t + 0.3)
    tr.stems['guitar'] *= trem

    # ---------- 口哨主旋律（第 5–8 小节） ----------
    whistle_events = [
        ('E5', 16, 1.25, 0.95), ('G5', 17.25, 0.25, 0.8), ('A5', 17.5, 0.75, 0.9), ('B5', 18.25, 0.25, 0.82), ('A5', 18.5, 0.5, 0.86), ('G5', 19.0, 0.75, 0.86), ('E5', 19.75, 0.25, 0.8),
        ('D5', 20, 0.75, 0.86), ('E5', 20.75, 0.75, 0.9), ('G5', 21.5, 0.5, 0.86), ('A5', 22.0, 1.0, 0.95), ('B5', 23.0, 0.5, 0.88), ('A5', 23.5, 0.5, 0.84),
        ('A5', 24, 1.25, 0.97), ('G5', 25.25, 0.25, 0.82), ('E5', 25.5, 0.75, 0.88), ('D5', 26.25, 0.25, 0.78), ('E5', 26.5, 0.75, 0.86), ('C5', 27.25, 0.25, 0.78), ('A4', 27.5, 0.5, 0.82),
        ('B4', 28, 0.75, 0.86), ('D#5', 28.75, 0.25, 0.8), ('F#5', 29.0, 0.75, 0.9), ('E5', 29.75, 0.25, 0.78), ('D#5', 30.0, 0.75, 0.86), ('B4', 30.75, 0.25, 0.76), ('A4', 31.0, 0.5, 0.8), ('F#4', 31.5, 0.5, 0.76),
    ]
    prev = None
    for nm, beat, dur, vel in whistle_events:
        f = hz(nm)
        y = whistle(f, b(dur), rng, f_prev=prev, attack=0.05, release=0.085, vibrato_rate=5.2, vibrato_cents=13.0, breath=0.085)
        tr.addb('whistle', y, beat, gain=0.88 * vel, pan=0.12)
        prev = f
    # 风声/口哨的轻和声（低八度哼唱感）
    for nm, beat, dur, vel in [('E4', 16, 1.25, 0.8), ('A4', 17.5, 0.75, 0.8), ('A4', 22, 1.0, 0.8), ('E4', 25.5, 0.75, 0.75), ('F#4', 29, 0.75, 0.8)]:
        y = whistle(hz(nm), b(dur), rng, f_prev=hz(nm), attack=0.07, release=0.1, vibrato_cents=8.0, breath=0.15)
        tr.addb('whistle', y, beat, gain=0.36 * vel, pan=-0.3)

    # ---------- 远处的钟 ----------
    for beat, nm, g, pan in [(8.02, 'E4', 0.55, -0.25), (10.5, 'B4', 0.38, 0.28), (24.05, 'A4', 0.48, -0.2), (28.5, 'B4', 0.42, 0.3)]:
        tr.addb('bell', bell(hz(nm), 3.0, index=1.3, ratio=2.01, tine=0.28, tau=1.1), beat, gain=g, pan=pan)

    # ---------- DRUMS ----------
    for bar in range(8):
        # 低频鼓：1、3 拍（half-time），第 4/8 小节加一个轻 pick-up
        for beat, vel in ((0.0, 1.0), (2.0, 0.86)):
            k = kick(rng, tune=0.88, dur=0.5, f0=112, f1=38, amp_tau=0.16, pitch_tau=0.036, click=0.07, drive=1.32)
            tr.addb('kick', k, bar * 4 + beat, gain=0.95 * vel)
        if bar in (3, 7):
            k = kick(rng, tune=0.9, dur=0.42, f0=100, f1=40, amp_tau=0.13, click=0.05, drive=1.25)
            tr.addb('kick', k, bar * 4 + 3.5, gain=0.62)
        # brush snare：2、4 拍
        for i, beat in enumerate((1, 3)):
            s = snare(rng, tune=0.9, dur=0.34, noise_tau=0.10, tone=160, tone2=262, tone_gain=0.22, noise_gain=0.9, click=0.07, drive=1.02, clap=0.0)
            tr.addb('snare', s, bar * 4 + beat, gain=0.78 if i == 0 else 0.84)
        # shaker：前 4 小节八分（轻），后 4 小节十六分
        if bar < 4:
            for beat in (0.5, 1.5, 2.5, 3.5):
                tr.addb('shaker', shaker(rng, dur=0.09, attack=0.012, tau=0.03), bar * 4 + beat, gain=0.62, pan=0.34)
        else:
            for step in range(16):
                x = shaker(rng, dur=0.075, attack=0.007, tau=0.022)
                tr.addb('shaker', x, bar * 4 + step * 0.25, gain=0.5 * [0.6, 0.3, 0.7, 0.35][step % 4], pan=0.34)
        # rim 轻点缀
        for beat, pan in ((1.75, -0.28), (2.75, 0.22), (3.25, -0.18)):
            tr.addb('rim', rim(rng, tune=0.9), bar * 4 + beat, gain=0.42, pan=pan)
        # tambourine 第 5–8 小节
        if bar >= 4:
            for beat in (1, 3):
                tr.addb('tamb', tambourine(rng, dur=0.22, tau=0.075), bar * 4 + beat, gain=0.55, pan=-0.3)
    # 低音 tom 过门
    for beat, f0, g in [(3.5, 100, 0.7)]:
        tr.addb('perc', tom(rng, tune=0.9, f0=f0, f1=f0 * 0.48, dur=0.42, amp_tau=0.14), 4 + beat, gain=g, pan=-0.12)
    for beat, f0, g in [(3.25, 115, 0.66), (3.5, 100, 0.74)]:
        tr.addb('perc', tom(rng, tune=0.9, f0=f0, f1=f0 * 0.48, dur=0.42, amp_tau=0.14), 12 + beat, gain=g, pan=-0.1 + (beat - 3.25) * 0.5)
    tr.addb('perc', tom(rng, tune=0.9, f0=100, f1=48, dur=0.42, amp_tau=0.14), 20 + 3.5, gain=0.7, pan=-0.1)
    for beat, f0, g in [(3.0, 125, 0.62), (3.25, 112, 0.7), (3.5, 100, 0.78)]:
        tr.addb('perc', tom(rng, tune=0.9, f0=f0, f1=f0 * 0.48, dur=0.42, amp_tau=0.14), 28 + beat, gain=g, pan=-0.12 + (beat - 3.0) * 0.5)
    tr.addb('perc', reverse_swell(rng, b(1.6), cutoff=2600), 30.2, gain=0.28)
    tr.addb('perc', reverse_swell(rng, b(1.4), cutoff=2800), 14.7, gain=0.24)
    tr.addb('perc', crash(rng, dur=2.6, tau=0.55, cutoff=4200), 16, gain=0.24, pan=0.12)
    tr.addb('perc', crash(rng, dur=2.4, tau=0.5, cutoff=4000), 0, gain=0.2, pan=-0.12)

    if verbose:
        stem_stats(tr, label='duel')

    kicks = [bar * 4 + beat for bar in range(8) for beat in (0.0, 2.0)] + [3 * 4 + 3.5, 7 * 4 + 3.5]
    plan = {
        'wind': dict(rms=-27.0),
        'pad': dict(rms=-22.5, reverb=(0.32, 'hall'), eq=[('highpass', 150, 0.7, 0.0)], duck=(0.22, kicks, 0.02, 0.28)),
        'strings': dict(rms=-25.0, reverb=(0.42, 'hall'), eq=[('highpass', 180, 0.7, 0.0)], duck=(0.22, kicks, 0.02, 0.28)),
        'guitar': dict(rms=-19.0, reverb=(0.36, 'canyon'), delay=(0.24, 0.75 * BEAT, 0.32, 2200.0)),
        'bass': dict(rms=-17.0, duck=(0.26, kicks, 0.01, 0.18)),
        'sub': dict(rms=-25.5, duck=(0.36, kicks, 0.01, 0.22)),
        'kick': dict(rms=-15.0, reverb=(0.08, 'room')),
        'snare': dict(rms=-23.0, reverb=(0.52, 'plate')),
        'shaker': dict(rms=-33.0, reverb=(0.1, 'room')),
        'tamb': dict(rms=-32.0, reverb=(0.2, 'room')),
        'rim': dict(rms=-28.5, reverb=(0.3, 'room')),
        'perc': dict(rms=-23.5, reverb=(0.42, 'canyon')),
        'whistle': dict(rms=-20.0, reverb=(0.48, 'canyon'), delay=(0.25, 0.75 * BEAT, 0.3, 2200.0)),
        'bell': dict(rms=-26.0, reverb=(0.62, 'canyon')),
    }
    mix = mixdown(tr, plan, target_rms_db=-16.2, ceiling=0.9,
                  master_eq=[('lowshelf', 90, 0.7, 1.5), ('peak', 2900, 0.8, -1.0), ('highshelf', 8000, 0.7, -0.5)])
    loop_analysis(mix, 'duel')
    write_wav(os.path.join(OUT_DIR, 'duel.wav'), mix)
    return mix


# ===========================================================================
# Season 2 helpers
# ===========================================================================
def _swing(beat, amt=0.05):
    """轻 swing：把落在 8 分反拍(0.5)/16 分反拍(0.75)上的拍点往后推一点。"""
    frac = beat % 1.0
    if abs(frac - 0.5) < 0.06:
        return beat + amt
    if abs(frac - 0.75) < 0.06:
        return beat + amt * 0.55
    return beat


def _rhodes_hit(tr, rng, notes, beat, dur_s, gain=1.0, stem='keys', **kw):
    """弹一个 Rhodes 和弦（多音叠加后峰归一并加入 stem）。dur_s 为该次触键的总时长（秒）。"""
    n = int(dur_s * SR)
    buf = np.zeros((2, n))
    for j, nm in enumerate(notes):
        r = rhodes(hz(nm), dur_s, rng, **kw)
        if r.shape[1] < n:
            r = np.pad(r, ((0, 0), (0, n - r.shape[1])))
        buf += r[:, :n] * (0.95 if j == 0 else 0.78)
    buf /= (peak(buf) + 1e-9)
    tr.addb(stem, buf, beat, gain=gain)


# ===========================================================================
# 5) KITCHEN — “MIDNIGHT KITCHEN”  96 BPM · F major · warm lo-fi / funk
# ===========================================================================
def render_kitchen(verbose=True):
    tr = Track('kitchen', spb=20000, bars=8, seed=501)  # 96 BPM, 20.0s
    rng = np.random.default_rng(501)
    b = tr.b
    BEAT = 0.625
    sw = lambda x: _swing(x, 0.05)

    chords = [
        dict(root='F2', keys=['F3', 'A3', 'C4', 'E4', 'G4'], pad=['F3', 'C4', 'E4', 'A4'], clink='A6', last=12),
        dict(root='D2', keys=['D3', 'F3', 'A3', 'C4', 'E4'], pad=['D3', 'A3', 'C4', 'F4'], clink='D6', last=10),
        dict(root='G2', keys=['G3', 'Bb3', 'D4', 'F4', 'A4'], pad=['G3', 'D4', 'F4', 'Bb4'], clink='G6', last=10),
        dict(root='C2', keys=['C3', 'E3', 'Bb3', 'D4', 'A4'], pad=['C3', 'G3', 'Bb3', 'E4'], clink='E6', last=10),
    ]

    # ---------- 暖 pad（2 小节一换，很轻，只做底） ----------
    for ci, ch in enumerate(chords):
        _chord_pad(tr, rng, ch['pad'], ci * 8, 8, attack=0.55, release=1.0, cutoff=1150, detune=12,
                   gain=0.85, lfo_rate=0.13 + 0.02 * ci, lfo_depth=0.16)

    # ---------- 贝斯（圆润 finger/funk，带 swing） ----------
    bass_pat = [(0.0, 0.62, 0), (0.75, 0.2, 0), (1.5, 0.36, 7), (2.0, 0.44, 0),
                (2.5, 0.2, 12), (2.75, 0.22, 7), (3.25, 0.26, 0), (3.5, 0.3, None)]
    for bar in range(8):
        ch = chords[bar // 2]
        root = hz(ch['root'])
        for beat, dur, semi in bass_pat:
            off = ch['last'] if semi is None else semi
            f = root * 2.0 ** (off / 12.0)
            y = bass_note(f, b(dur), kind='funk', cutoff=330.0, bright_cut=800.0, q=1.0, sub=0.58,
                          decay=0.22, sustain=0.55, attack=0.006, release=0.04, drive=1.22, bright_tau=0.04)
            tr.addb('bass', y, bar * 4 + sw(beat), gain=0.92 if beat == 0.0 else 0.82)
        tr.addb('sub', sub_sine(root, b(4) - 0.02, attack=0.02, release=0.08, tau=None), bar * 4, gain=0.9)

    # ---------- 鼓（软 kick / 刷式 snare / 摇摆 hats / 沙锤 / tambourine） ----------
    kicks = []
    for bar in range(8):
        hits = [(0.0, 1.0), (sw(1.75), 0.6), (sw(2.5), 0.88)]
        if bar % 2 == 1:
            hits.append((sw(3.5), 0.55))
        for beat, vel in hits:
            k = kick(rng, tune=0.92, dur=0.4, f0=112, f1=44, amp_tau=0.13, pitch_tau=0.032, click=0.1, drive=1.15)
            tr.addb('kick', k, bar * 4 + beat, gain=0.92 * vel)
            kicks.append(bar * 4 + beat)
        for i, beat in enumerate((1, 3)):
            s = snare(rng, tune=0.95, dur=0.3, noise_tau=0.1, tone=168, tone2=305, tone_gain=0.3, noise_gain=0.9,
                      click=0.1, drive=1.12, clap=0.26)
            tr.addb('snare', s, bar * 4 + beat, gain=0.78 if i == 0 else 0.84)
        for i in range(8):
            beat = i * 0.5
            b0 = bar * 4 + (sw(beat) if i % 2 == 1 else beat)
            if i == 7:
                h = hat(rng, dur=0.28, tau=0.085, cutoff=6800, metallic=0.16)
                g = 0.62
            else:
                h = hat(rng, dur=0.07, tau=0.015, cutoff=7200, metallic=0.18)
                g = 0.42 if i % 2 == 0 else 0.68
            tr.addb('hats', h, b0, gain=0.6 * g, pan=0.18)
        for step in (1, 3, 5, 7, 9, 11, 13, 15):
            h = hat(rng, dur=0.05, tau=0.011, cutoff=7800, metallic=0.15)
            tr.addb('hats', h, bar * 4 + sw(step * 0.25), gain=0.18, pan=0.22)
        for step in range(16):
            x = shaker(rng, dur=0.075, attack=0.007, tau=0.022)
            g = [0.6, 0.3, 0.7, 0.36][step % 4]
            tr.addb('shaker', x, bar * 4 + sw(step * 0.25), gain=0.52 * g, pan=0.34 + 0.08 * np.sin(step * 1.1))
        for beat in (1, 3):
            tr.addb('tamb', tambourine(rng, dur=0.22, tau=0.07), bar * 4 + beat, gain=0.5, pan=-0.28)
        for beat, g, pan in ((0.75, 0.34, -0.22), (2.25, 0.28, 0.24), (3.25, 0.26, -0.16)):
            tr.addb('perc', rim(rng, tune=0.92), bar * 4 + sw(beat), gain=g * 0.6, pan=pan)

    # ---------- Rhodes 和弦（暖、慵懒切分） ----------
    rh_kw = dict(index=1.55, idx_tau=0.35, amp_tau=1.0, attack=0.006, detune=3.5, tine=0.24,
                 bright=2250.0, tremolo=0.28, trem_rate=3.8)
    key_hits = [(0.0, 0.95, 0.92), (1.75, 0.42, 0.66), (2.75, 0.55, 0.8), (3.5, 0.38, 0.58)]
    for bar in range(8):
        ch = chords[bar // 2]
        for beat, dur_s, vel in key_hits:
            _rhodes_hit(tr, rng, ch['keys'], bar * 4 + sw(beat), dur_s, gain=vel, **rh_kw)

    # ---------- 俏皮主旋律（FM 拨弦 + 玻璃泛音） ----------
    melody = [
        [('A4', 0, .5, .9), ('C5', .5, .5, .8), ('D5', 1, .5, .9), ('C5', 1.5, .5, .78), ('A4', 2, .75, .9), ('G4', 2.75, .25, .75), ('A4', 3, .5, .82), ('C5', 3.5, .5, .85)],
        [('C5', 0, .75, .9), ('A4', .75, .25, .75), ('G4', 1, .5, .78), ('F4', 1.5, .5, .8), ('A4', 2, .5, .85), ('C5', 2.5, .5, .88), ('D5', 3, .5, .9), ('C5', 3.5, .5, .8)],
        [('D5', 0, .5, .9), ('F5', .5, .5, .88), ('E5', 1, .5, .86), ('D5', 1.5, .5, .8), ('C5', 2, .75, .86), ('A4', 2.75, .25, .74), ('C5', 3, .5, .8), ('D5', 3.5, .5, .82)],
        [('E5', 0, .75, .9), ('D5', .75, .25, .76), ('C5', 1, .5, .8), ('A4', 1.5, .5, .8), ('D5', 2, .5, .85), ('C5', 2.5, .5, .82), ('A4', 3, .75, .84)],
        [('Bb4', 0, .5, .86), ('D5', .5, .5, .85), ('F5', 1, .5, .9), ('D5', 1.5, .5, .8), ('Bb4', 2, .75, .86), ('C5', 2.75, .25, .74), ('D5', 3, .5, .84), ('F5', 3.5, .5, .86)],
        [('D5', 0, .5, .88), ('F5', .5, .5, .87), ('G5', 1, .75, .92), ('F5', 1.75, .25, .78), ('D5', 2, .5, .82), ('Bb4', 2.5, .5, .78), ('C5', 3, .75, .85), ('D5', 3.75, .25, .78)],
        [('E5', 0, .5, .88), ('G5', .5, .5, .86), ('A5', 1, .75, .92), ('G5', 1.75, .25, .78), ('E5', 2, .5, .82), ('D5', 2.5, .5, .8), ('C5', 3, .75, .86), ('D5', 3.75, .25, .78)],
        [('E5', 0, .5, .86), ('D5', .5, .5, .82), ('C5', 1, .5, .84), ('A4', 1.5, .5, .8), ('G4', 2, .5, .78), ('A4', 2.5, .5, .82), ('C5', 3, .75, .88), ('A4', 3.75, .2, .7)],
    ]
    for bar, events in enumerate(melody):
        for i, (nm, beat, dur, vel) in enumerate(events):
            f = hz(nm)
            y1 = synth_pluck(f, 0.9, rng, kind='fm', tau=0.22)
            y2 = synth_pluck(f, 0.9, rng, kind='glass', tau=0.26)
            y = y1 + 0.35 * y2
            y = y / (peak(y) + 1e-9)
            tr.addb('lead', y, bar * 4 + sw(beat), gain=0.82 * vel, pan=0.16 if i % 2 == 0 else -0.16)

    # ---------- 锅铲/餐盘“叮”与蒸汽 ----------
    for bar, beat, nm, pan in ((1, 2.75, 'A6', 0.34), (3, 3.5, 'D6', -0.3), (5, 2.75, 'G6', 0.3), (7, 3.5, 'E6', -0.26)):
        tr.addb('clink', bell(hz(nm), 1.5, index=1.25, ratio=2.3, tine=0.4, tau=0.38), bar * 4 + sw(beat), gain=0.55, pan=pan)
    steam_spans = [(3 * 4 + 2.2, 1.8), (7 * 4 + 2.2, 1.8)]
    for beat_start, dur_beats in steam_spans:
        dur = b(dur_beats)
        n = int(dur * SR)
        t = np.arange(n) / SR
        nz = shaped_noise(n, [('bandpass', 3200, 0.55), ('highpass', 1600, 0.7), ('lowpass', 9000, 0.7)], rng)
        env = np.sin(np.pi * np.clip(t / dur, 0, 1)) ** 2
        y = nz * env
        y = y / (peak(y) + 1e-9)
        tr.addb('steam', np.stack([y, np.roll(y, 37)]), beat_start, gain=0.6)

    # ---------- 黑胶底噪 ----------
    air = shaped_noise(tr.L, [('highpass', 200, 0.7), ('lowpass', 3200, 0.7), ('peak', 700, 0.8)], rng)
    t = np.arange(tr.L) / SR
    air *= 0.6 + 0.4 * np.sin(TAU * 0.06 * t + 0.5) * np.sin(TAU * 0.017 * t)
    tr.add('vinyl', np.stack([air, np.roll(air, 173)]), 0.0, gain=0.5)
    for _ in range(38):
        pos = int(rng.integers(0, tr.L))
        ln = int(rng.integers(20, 80))
        pop = rng.standard_normal(ln) * np.exp(-np.arange(ln) / (ln * 0.25))
        pop = np.diff(pop, prepend=0.0)
        idx = (pos + np.arange(ln)) % tr.L
        tr.stem('vinyl')[0, idx] += pop * rng.uniform(0.015, 0.05)
        tr.stem('vinyl')[1, idx] += pop * rng.uniform(0.015, 0.05)

    if verbose:
        stem_stats(tr, label='kitchen')

    plan = {
        'kick': dict(rms=-16.5, reverb=(0.06, 'room')),
        'snare': dict(rms=-22.4, reverb=(0.32, 'plate')),
        'hats': dict(rms=-30.0, reverb=(0.08, 'room'), eq=[('highpass', 4200, 0.7, 0.0)]),
        'shaker': dict(rms=-34.0, reverb=(0.08, 'room')),
        'perc': dict(rms=-26.3, reverb=(0.25, 'room')),
        'tamb': dict(rms=-31.5, reverb=(0.2, 'room')),
        'bass': dict(rms=-18.0, duck=(0.2, kicks, 0.008, 0.11)),
        'sub': dict(rms=-26.0, duck=(0.35, kicks, 0.008, 0.12)),
        'keys': dict(rms=-19.4, reverb=(0.34, 'hall'), eq=[('highpass', 140, 0.7, 0.0)], duck=(0.22, kicks, 0.008, 0.12)),
        'pad': dict(rms=-26.5, reverb=(0.4, 'hall'), eq=[('highpass', 180, 0.7, 0.0)], duck=(0.18, kicks, 0.01, 0.16)),
        'lead': dict(rms=-20.9, reverb=(0.34, 'hall'), delay=(0.26, 0.75 * BEAT, 0.32, 2600.0)),
        'clink': dict(rms=-27.6, reverb=(0.5, 'hall')),
        'steam': dict(rms=-34.5, reverb=(0.3, 'hall')),
        'vinyl': dict(rms=-37.0),
    }
    mix = mixdown(tr, plan, target_rms_db=-17.0, ceiling=0.9,
                  master_eq=[('lowshelf', 100, 0.7, 0.8), ('peak', 3000, 0.8, -1.2), ('highshelf', 8200, 0.7, -1.6)])
    loop_analysis(mix, 'kitchen')
    write_wav(os.path.join(OUT_DIR, 'kitchen.wav'), mix)
    return mix


# ===========================================================================
# 6) TOWER — “STARPORT GUARD”  120 BPM · D minor · tense driving synthwave
# ===========================================================================
def render_tower(verbose=True):
    tr = Track('tower', spb=16000, bars=8, seed=601)  # 120 BPM, 16.0s
    rng = np.random.default_rng(601)
    b = tr.b
    BEAT = 0.5

    dm = dict(root='D2', pad=['D3', 'A3', 'D4', 'F4', 'A4'], stab=['D4', 'F4', 'A4', 'D5'],
              arp=['D4', 'F4', 'A4', 'D5', 'F5', 'A5', 'D6'], shimmer=['A5', 'D6'])
    bb = dict(root='Bb2', pad=['Bb2', 'F3', 'Bb3', 'D4', 'F4'], stab=['Bb3', 'D4', 'F4', 'Bb4'],
              arp=['Bb3', 'D4', 'F4', 'Bb4', 'D5', 'F5', 'Bb5'], shimmer=['F5', 'Bb5'])
    ff = dict(root='F2', pad=['F3', 'C4', 'F4', 'A4', 'C5'], stab=['F4', 'A4', 'C5', 'F5'],
              arp=['F4', 'A4', 'C5', 'F5', 'A5', 'C6'], shimmer=['A5', 'C6'])
    cc = dict(root='C2', pad=['C3', 'G3', 'C4', 'E4', 'G4'], stab=['C4', 'E4', 'G4', 'C5'],
              arp=['C4', 'E4', 'G4', 'C5', 'E5', 'G5', 'C6'], shimmer=['G5', 'C6'])
    gm = dict(root='G2', pad=['G3', 'D4', 'G4', 'Bb4', 'D5'], stab=['G4', 'Bb4', 'D5', 'G5'],
              arp=['G3', 'Bb3', 'D4', 'G4', 'Bb4', 'D5', 'G5'], shimmer=['D5', 'G5'])
    aa = dict(root='A2', pad=['A2', 'E3', 'A3', 'C#4', 'E4'], stab=['A3', 'C#4', 'E4', 'A4'],
              arp=['A3', 'C#4', 'E4', 'A4', 'C#5', 'E5', 'A5'], shimmer=['E5', 'A5'])
    chords = [dm, bb, ff, cc, dm, bb, gm, aa]

    # ---------- PAD + 高八度微光 + 太空 shimmer ----------
    for bar in range(8):
        ch = chords[bar]
        _chord_pad(tr, rng, ch['pad'], bar * 4, 4, attack=0.09, release=0.22, cutoff=2050, detune=18,
                   gain=1.0, lfo_rate=0.33 + 0.04 * bar, lfo_depth=0.1)
        _chord_pad(tr, rng, [ch['pad'][-2], ch['pad'][-1]], bar * 4, 4, attack=0.12, release=0.25,
                   cutoff=3600, detune=10, gain=0.28, lfo_rate=0.4, lfo_depth=0.18, stem='pad_hi')
        _chord_pad(tr, rng, ch['shimmer'], bar * 4, 4, attack=0.5, release=0.7, cutoff=3800, detune=10,
                   gain=0.3, lfo_rate=0.3, lfo_depth=0.25, stem='shimmer')

    # ---------- 反拍和弦 STAB ----------
    for bar in range(8):
        ch = chords[bar]
        base_gain = 0.72 if bar < 4 else 0.86
        for i, beat in enumerate((0.5, 1.5, 2.5, 3.5)):
            vel = [0.95, 0.82, 0.92, 0.86][i] * base_gain
            for j, nm in enumerate(ch['stab']):
                y = synth_pluck(hz(nm), 0.30, rng, kind='saw', cutoff=4300.0, cutoff_dark=850.0, q=1.5,
                                tau=0.13, bright_tau=0.032, detune=8.0)
                tr.addb('stab', y, bar * 4 + beat + j * 0.004, gain=0.72 * vel * (1.0 - 0.08 * j),
                        pan=(-0.34 if (j + i) % 2 == 0 else 0.34))
            y = synth_pluck(hz(ch['stab'][0]) * 0.5, 0.26, rng, kind='saw', cutoff=2200.0, cutoff_dark=500.0,
                            q=1.2, tau=0.12, bright_tau=0.03)
            tr.addb('stab', y, bar * 4 + beat, gain=0.42 * vel)

    # ---------- ARP（前 4 小节八分、后 4 小节十六分） ----------
    pat8 = [0, 2, 1, 3, 4, 2, 3, 1]
    pat16 = [0, 1, 2, 3, 2, 1, 0, 2, 3, 4, 5, 4, 3, 2, 1, 0]
    for bar in range(8):
        ch = chords[bar]
        notes = ch['arp']
        if bar < 4:
            for i, idx in enumerate(pat8):
                f = hz(notes[idx % len(notes)])
                y = synth_pluck(f, 0.34, rng, kind='saw', cutoff=3300.0, cutoff_dark=800.0, q=1.5,
                                tau=0.085, bright_tau=0.022, detune=7.0)
                tr.addb('arp', y, bar * 4 + i * 0.5, gain=0.7 if i in (0, 4) else 0.54,
                        pan=-0.36 if i % 2 == 0 else 0.36)
        else:
            for i, idx in enumerate(pat16):
                f = hz(notes[idx % len(notes)])
                y = synth_pluck(f, 0.26, rng, kind='saw', cutoff=3500.0, cutoff_dark=850.0, q=1.5,
                                tau=0.07, bright_tau=0.02, detune=7.0)
                tr.addb('arp', y, bar * 4 + i * 0.25, gain=0.72 if i % 4 == 0 else 0.5,
                        pan=-0.38 if i % 2 == 0 else 0.38)

    # ---------- BASS（十六分滚动 + 八度跳） ----------
    offs = [0, 0, 12, 0, 0, 12, 0, 7, 0, 0, 12, 0, 0, 12, 7, 12]
    vels = [1.0, 0.76, 0.8, 0.92, 1.0, 0.76, 0.8, 0.92, 1.0, 0.76, 0.8, 0.92, 1.0, 0.76, 0.86, 0.95]
    for bar in range(8):
        ch = chords[bar]
        root = hz(ch['root'])
        for i in range(16):
            f = root * 2.0 ** (offs[i] / 12.0)
            y = bass_note(f, b(0.195), kind='saw', cutoff=520.0, bright_cut=1650.0, q=1.3, sub=0.52,
                          decay=0.12, sustain=0.68, attack=0.003, release=0.022, drive=1.55, bright_tau=0.03)
            tr.addb('bass', y, bar * 4 + i * 0.25, gain=0.9 * vels[i])
        tr.addb('sub', sub_sine(root, b(4) - 0.02, attack=0.008, release=0.05, tau=None), bar * 4, gain=0.9)

    # ---------- 主旋律（第 5–8 小节） ----------
    lead_events = [
        ('D5', 16, .75, .96), ('F5', 16.75, .25, .82), ('A5', 17, .75, .95), ('G5', 17.75, .25, .84),
        ('F5', 18, .5, .86), ('E5', 18.5, .5, .84), ('D5', 19, .75, .92), ('A4', 19.75, .25, .82),
        ('Bb4', 20, .75, .94), ('D5', 20.75, .25, .82), ('F5', 21, .75, .94), ('E5', 21.75, .25, .82),
        ('D5', 22, .5, .86), ('C5', 22.5, .5, .84), ('D5', 23, 1.0, .9),
        ('G4', 24, .75, .94), ('Bb4', 24.75, .25, .82), ('D5', 25, .75, .94), ('F5', 25.75, .25, .84),
        ('E5', 26, .5, .86), ('D5', 26.5, .5, .84), ('C5', 27, .75, .9), ('Bb4', 27.75, .25, .82),
        ('A4', 28, .75, .95), ('C#5', 28.75, .25, .84), ('E5', 29, .75, .95), ('A5', 29.75, .25, .86),
        ('G5', 30, .5, .86), ('E5', 30.5, .5, .84), ('C#5', 31, .75, .9), ('A4', 31.75, .25, .84),
    ]
    prev = None
    for nm, beat, dur, vel in lead_events:
        f = hz(nm)
        y = lead_synth(f, b(dur), rng, kind='saw', cutoff=2850.0, bright_cut=4500.0, q=1.0, attack=0.008,
                       decay=0.13, sustain=0.8, release=0.17, vibrato_rate=5.5, vibrato_cents=10.0, vib_delay=0.11,
                       detune=8.0, bright_tau=0.05, f_prev=prev, glide=0.032, drive=1.28, sub=0.32)
        tr.addb('lead', y, beat, gain=0.88 * vel)
        prev = f
    for nm, beat, dur, vel in [('A4', 16, .75, .88), ('C5', 20, .75, .88), ('D5', 24, .75, .88), ('E4', 28, .75, .88)]:
        y = lead_synth(hz(nm), b(dur), rng, cutoff=1800.0, bright_cut=2400.0, attack=0.02, sustain=0.72,
                       vibrato_cents=6.0, sub=0.15)
        tr.addb('lead', y, beat, gain=0.36 * vel, pan=-0.28)

    # ---------- 高光 FM 钟 + 太空底噪 ----------
    for beat, nm, g, pan in ((0.02, 'D6', 0.34, 0.25), (16.02, 'D6', 0.5, 0.25), (20.02, 'C6', 0.4, -0.25),
                             (24.02, 'G6', 0.42, 0.2), (28.02, 'A6', 0.4, -0.2)):
        tr.addb('sparkle', bell(hz(nm), 1.8, index=1.4, ratio=2.0, tine=0.4, tau=0.65), beat, gain=g, pan=pan)
    air = shaped_noise(tr.L, [('bandpass', 1400, 0.5), ('highpass', 400, 0.7), ('lowpass', 6000, 0.7)], rng)
    t = np.arange(tr.L) / SR
    air *= 0.55 + 0.45 * np.sin(TAU * 2 * t / tr.dur + 0.5)
    tr.add('air', np.stack([air, np.roll(air, 211)]), 0.0, gain=0.6)

    # ---------- 鼓 ----------
    for bar in range(8):
        for i in range(4):
            k = kick(rng, tune=1.0, dur=0.36, f0=155, f1=48, amp_tau=0.12, pitch_tau=0.027, click=0.35, drive=1.9)
            tr.addb('kick', k, bar * 4 + i, gain=0.94 * [1.0, 0.9, 1.0, 0.9][i])
        for i, beat in enumerate((1, 3)):
            s = snare(rng, tune=1.02, dur=0.34, noise_tau=0.115, tone=190, tone2=335, tone_gain=0.5, noise_gain=1.0,
                      click=0.32, drive=1.55, clap=0.55)
            tr.addb('snare', s, bar * 4 + beat, gain=0.95 if i == 0 else 0.9)
        for step in range(16):
            beat = bar * 4 + step * 0.25
            if step in (2, 6, 10, 14):
                h = hat(rng, dur=0.2, tau=0.075, cutoff=7000, metallic=0.22)
                tr.addb('hats', h, beat, gain=0.95, pan=0.16)
            else:
                h = hat(rng, dur=0.07, tau=0.015, cutoff=7600, metallic=0.2)
                g = 0.55 if step % 4 == 0 else (0.28 if step % 2 == 1 else 0.42)
                tr.addb('hats', h, beat, gain=0.72 * g, pan=0.16)
            x = shaker(rng, dur=0.075, attack=0.006, tau=0.022)
            g = [0.6, 0.3, 0.7, 0.36][step % 4]
            tr.addb('shaker', x, beat, gain=(0.72 if bar >= 4 else 0.58) * g * 0.8,
                    pan=0.32 + 0.1 * np.sin(step * 0.9))
        for beat in (1, 3):
            tr.addb('tamb', tambourine(rng, dur=0.2, tau=0.06), bar * 4 + beat, gain=0.42, pan=-0.3)

    for beat, f0, g in [(3.25, 220, 0.65), (3.5, 185, 0.74), (3.75, 150, 0.84)]:
        tr.addb('perc', tom(rng, f0=f0, f1=f0 * 0.45, dur=0.3), 12 + beat, gain=g, pan=-0.15 + (beat - 3.25) * 0.5)
    for beat, f0, g in [(3.0, 230, 0.62), (3.25, 205, 0.7), (3.5, 178, 0.78), (3.75, 148, 0.88)]:
        tr.addb('perc', tom(rng, f0=f0, f1=f0 * 0.45, dur=0.32), 28 + beat, gain=g, pan=-0.18 + (beat - 3.0) * 0.5)
    for i in range(4):
        tr.addb('snare', snare(rng, tune=1.05, dur=0.16, noise_tau=0.045, tone_gain=0.15, noise_gain=0.9,
                              click=0.12, drive=1.3, clap=0.3), 31.5 + i * 0.125, gain=0.32 + 0.08 * i)
    tr.addb('perc', crash(rng, dur=2.2, tau=0.5, cutoff=5000), 0, gain=0.3, pan=-0.12)
    tr.addb('perc', crash(rng, dur=2.4, tau=0.55, cutoff=5400), 16, gain=0.34, pan=0.12)
    tr.addb('perc', reverse_swell(rng, b(1.8), cutoff=3400), 30.2, gain=0.3)
    tr.addb('perc', reverse_swell(rng, b(1.5), cutoff=3600), 14.5, gain=0.26)
    tr.addb('perc', riser(rng, b(4.0), f0=260, f1=5400, q=1.7, curve=2.4), 28.0, gain=0.36)

    if verbose:
        stem_stats(tr, label='tower')

    kicks = [bar * 4 + i for bar in range(8) for i in range(4)]
    plan = {
        'kick': dict(rms=-13.8, reverb=(0.05, 'room')),
        'snare': dict(rms=-19.6, reverb=(0.5, 'plate')),
        'hats': dict(rms=-27.3, reverb=(0.08, 'room'), eq=[('highpass', 3800, 0.7, 0.0)]),
        'shaker': dict(rms=-33.2, reverb=(0.08, 'room')),
        'perc': dict(rms=-24.0, reverb=(0.35, 'hall')),
        'tamb': dict(rms=-32.0, reverb=(0.2, 'room')),
        'bass': dict(rms=-16.0, duck=(0.3, kicks, 0.005, 0.09)),
        'sub': dict(rms=-23.5, duck=(0.42, kicks, 0.005, 0.11)),
        'pad': dict(rms=-20.6, reverb=(0.32, 'hall'), eq=[('highpass', 170, 0.7, 0.0)], duck=(0.52, kicks, 0.008, 0.15)),
        'pad_hi': dict(rms=-27.0, reverb=(0.42, 'hall'), duck=(0.5, kicks, 0.008, 0.15)),
        'shimmer': dict(rms=-28.5, reverb=(0.5, 'hall'), duck=(0.42, kicks, 0.01, 0.18)),
        'stab': dict(rms=-23.2, reverb=(0.22, 'plate'), duck=(0.32, kicks, 0.006, 0.1)),
        'arp': dict(rms=-23.0, reverb=(0.32, 'hall'), delay=(0.26, 0.75 * BEAT, 0.36, 2800.0), duck=(0.26, kicks, 0.006, 0.1)),
        'lead': dict(rms=-18.2, reverb=(0.38, 'hall'), delay=(0.24, 0.75 * BEAT, 0.34, 2500.0), duck=(0.17, kicks, 0.006, 0.1)),
        'sparkle': dict(rms=-27.0, reverb=(0.55, 'hall')),
        'air': dict(rms=-35.0),
    }
    mix = mixdown(tr, plan, target_rms_db=-15.6, ceiling=0.9,
                  master_eq=[('lowshelf', 95, 0.7, 1.2), ('peak', 2600, 0.8, -1.4), ('highshelf', 8500, 0.7, 1.0)])
    loop_analysis(mix, 'tower')
    write_wav(os.path.join(OUT_DIR, 'tower.wav'), mix)
    return mix


# ===========================================================================
# 7) GAMBIT — “NEON GAMBIT”  88.9 BPM · D minor · trip-hop / neo-noir
# ===========================================================================
def render_gambit(verbose=True):
    tr = Track('gambit', spb=21600, bars=8, seed=701)  # 88.89 BPM, 21.6s
    rng = np.random.default_rng(701)
    b = tr.b
    BEAT = 0.675
    sw = lambda x: _swing(x, 0.055)

    chords = [
        dict(root='D2', keys=['D3', 'F3', 'A3', 'C4', 'E4'], organ=['D3', 'A3', 'C4', 'E4', 'F4'], strings=['D3', 'A3', 'F4']),
        dict(root='Bb2', keys=['Bb2', 'D3', 'F3', 'A3', 'C4'], organ=['Bb2', 'F3', 'A3', 'D4'], strings=['Bb2', 'F3', 'D4']),
        dict(root='G2', keys=['G3', 'Bb3', 'D4', 'F4', 'A4'], organ=['G3', 'D4', 'F4', 'Bb4'], strings=['G3', 'D4', 'Bb4']),
        dict(root='A2', keys=['A2', 'C#4', 'E4', 'G4', 'Bb4'], organ=['A2', 'E3', 'G3', 'C#4', 'Bb4'], strings=['A2', 'E4', 'C#4']),
    ]

    # ---------- 风琴 + 暗色弦乐铺底（2 小节一换） ----------
    for ci, ch in enumerate(chords):
        org = organ_chord(ch['organ'], b(8), rng, attack=0.35, release=0.55, tremolo=0.16, trem_rate=4.6, cutoff=1500.0)
        org = org / (peak(org) + 1e-9)
        tr.addb('pad', org, ci * 8, gain=1.0)
        _chord_pad(tr, rng, ch['strings'], ci * 8, 8, attack=0.8, release=1.2, cutoff=920, detune=12,
                   gain=1.0, lfo_rate=0.2 + 0.02 * ci, lfo_depth=0.2, stem='strings')

    # ---------- 深贝斯 ----------
    bass_pat = [(0.0, 1.15, 0), (1.75, 0.35, 0), (2.5, 0.55, 7), (3.25, 0.32, 12), (3.75, 0.2, 0)]
    for bar in range(8):
        root = hz(chords[bar // 2]['root'])
        for beat, dur, semi in bass_pat:
            f = root * 2.0 ** (semi / 12.0)
            y = bass_note(f, b(dur), kind='saw', cutoff=240.0, bright_cut=640.0, q=1.2, sub=0.74,
                          decay=0.42, sustain=0.68, attack=0.01, release=0.07, drive=1.25, bright_tau=0.05)
            tr.addb('bass', y, bar * 4 + sw(beat), gain=0.92 if beat == 0.0 else 0.82)
        tr.addb('sub', sub_sine(root, b(4) - 0.04, attack=0.03, release=0.12), bar * 4, gain=0.9)

    # ---------- 黑色电影拨弦（Karplus-Strong，带 tremolo） ----------
    riff = {
        0: [('D3', 0, 1.0, .95), ('F3', 1, .5, .78), ('A3', 1.5, .5, .82), ('C4', 2, .75, .92), ('A3', 2.75, .25, .72), ('G3', 3, .5, .82), ('F3', 3.5, .5, .8)],
        1: [('D3', 4, 1.0, .95), ('A3', 4.75, .25, .72), ('C4', 5, .75, .88), ('A3', 5.75, .25, .72), ('F3', 6, .5, .8), ('E3', 6.5, .5, .78), ('D3', 7, 1.0, .88)],
        2: [('Bb2', 8, 1.0, .95), ('D3', 9, .5, .78), ('F3', 9.5, .5, .82), ('A3', 10, .75, .9), ('F3', 10.75, .25, .72), ('D3', 11, .5, .8), ('F3', 11.5, .5, .8)],
        3: [('Bb2', 12, 1.0, .94), ('F3', 12.75, .25, .72), ('A3', 13, .75, .88), ('F3', 13.75, .25, .72), ('D3', 14, .5, .8), ('C3', 14.5, .5, .78), ('Bb2', 15, 1.0, .86)],
        4: [('G3', 16, 1.0, .95), ('Bb3', 17, .5, .78), ('D4', 17.5, .5, .82), ('F4', 18, .75, .9), ('D4', 18.75, .25, .72), ('C4', 19, .5, .8), ('Bb3', 19.5, .5, .8)],
        5: [('G3', 20, 1.0, .94), ('D4', 20.75, .25, .72), ('F4', 21, .75, .88), ('D4', 21.75, .25, .72), ('Bb3', 22, .5, .8), ('A3', 22.5, .5, .78), ('G3', 23, 1.0, .86)],
        6: [('A3', 24, 1.0, .95), ('C#4', 25, .5, .8), ('E4', 25.5, .5, .84), ('G4', 26, .75, .92), ('E4', 26.75, .25, .74), ('C#4', 27, .5, .82), ('Bb3', 27.5, .5, .8)],
        7: [('A3', 28, 1.0, .95), ('E4', 28.75, .25, .74), ('G4', 29, .75, .9), ('E4', 29.75, .25, .74), ('C#4', 30, .5, .82), ('Bb3', 30.5, .5, .8), ('A3', 31, 1.0, .88)],
    }
    for bar, events in riff.items():
        for nm, beat, dur, vel in events:
            f = hz(nm)
            b0 = sw(beat)
            dsec = min(2.0, dur * BEAT + 0.65)
            y = ks_guitar(f, dsec, rng, decay=0.9972, brightness=0.36, body_low=90.0, body_high=2500.0,
                          drive=1.02, tremolo=0.22, trem_rate=4.6, pick=0.28)
            tr.addb('guitar', y, b0, gain=0.92 * vel, pan=0.18)
            if abs((beat % 4) - 0) < 0.01:  # 每小节第一拍加低八度双音
                y2 = ks_guitar(f * 0.5, min(2.2, dsec + 0.3), rng, decay=0.9976, brightness=0.32,
                               body_low=75.0, body_high=1800.0, drive=1.0, tremolo=0.2, trem_rate=4.6, pick=0.2)
                tr.addb('guitar', y2, b0, gain=0.4 * vel, pan=-0.22)

    # ---------- Rhodes 长和弦（每小节两下，慵懒） ----------
    rh_kw = dict(index=1.65, idx_tau=0.42, amp_tau=1.3, attack=0.006, detune=4.0, tine=0.27,
                 bright=2100.0, tremolo=0.34, trem_rate=3.6)
    for bar in range(8):
        ch = chords[bar // 2]
        _rhodes_hit(tr, rng, ch['keys'], bar * 4, 1.3, gain=0.9, **rh_kw)
        _rhodes_hit(tr, rng, ch['keys'], bar * 4 + sw(2.5), 0.75, gain=0.62, **rh_kw)

    # ---------- 暗色主音（第 5–8 小节） ----------
    lead_events = [
        ('D5', 16, .75, .9), ('Bb4', 16.75, .25, .75), ('A4', 17, 1.0, .85), ('G4', 18, .5, .8), ('Bb4', 18.5, .5, .82), ('D5', 19, .75, .88), ('C5', 19.75, .25, .78),
        ('Bb4', 20, .75, .86), ('A4', 20.75, .25, .75), ('G4', 21, 1.25, .84), ('F4', 22.25, .25, .74), ('G4', 22.5, .5, .8), ('A4', 23, .5, .82), ('Bb4', 23.5, .5, .86),
        ('A4', 24, .75, .88), ('C#5', 24.75, .25, .78), ('E5', 25, 1.0, .92), ('D5', 26, .5, .82), ('C#5', 26.5, .5, .84), ('Bb4', 27, .75, .86), ('A4', 27.75, .25, .76),
        ('G4', 28, .75, .84), ('E4', 28.75, .25, .74), ('C#4', 29, 1.0, .86), ('A3', 30, .5, .78), ('Bb3', 30.5, .5, .8), ('C#4', 31, .75, .84), ('E4', 31.75, .25, .76),
    ]
    prev = None
    for nm, beat, dur, vel in lead_events:
        f = hz(nm)
        y = lead_synth(f, b(dur), rng, kind='square', cutoff=1400.0, bright_cut=2000.0, q=1.0, attack=0.035,
                       decay=0.18, sustain=0.82, release=0.22, vibrato_rate=4.8, vibrato_cents=11.0, vib_delay=0.2,
                       detune=5.0, bright_tau=0.09, f_prev=prev, glide=0.07, drive=1.1, sub=0.22)
        tr.addb('lead', y, beat, gain=0.86 * vel, pan=0.1)
        prev = f

    # ---------- 稀疏 FM 钟动机 + 黑胶/空气 ----------
    for beat, nm, pan in ((0.05, 'A5', 0.3), (2.75, 'D6', -0.28), (8.05, 'F5', 0.3), (10.75, 'A5', -0.26),
                          (16.05, 'G5', 0.28), (18.75, 'Bb5', -0.3), (24.05, 'E5', 0.26), (26.75, 'C#6', -0.28)):
        tr.addb('bell', bell(hz(nm), 2.0, index=1.3, ratio=2.01, tine=0.32, tau=0.8), sw(beat), gain=0.5, pan=pan)

    air = shaped_noise(tr.L, [('highpass', 220, 0.7), ('lowpass', 2800, 0.7), ('peak', 600, 0.9)], rng)
    t = np.arange(tr.L) / SR
    air *= 0.6 + 0.4 * np.sin(TAU * 0.05 * t + 0.7) * np.sin(TAU * 0.012 * t)
    tr.add('vinyl', np.stack([air, np.roll(air, 233)]), 0.0, gain=0.5)
    for _ in range(40):
        pos = int(rng.integers(0, tr.L))
        ln = int(rng.integers(20, 80))
        pop = rng.standard_normal(ln) * np.exp(-np.arange(ln) / (ln * 0.25))
        pop = np.diff(pop, prepend=0.0)
        idx = (pos + np.arange(ln)) % tr.L
        tr.stem('vinyl')[0, idx] += pop * rng.uniform(0.015, 0.05)
        tr.stem('vinyl')[1, idx] += pop * rng.uniform(0.015, 0.05)
    air2 = shaped_noise(tr.L, [('highpass', 1800, 0.7), ('lowpass', 7000, 0.7), ('bandpass', 3500, 0.5)], rng)
    air2 *= 0.55 + 0.45 * np.sin(TAU * 2 * t / tr.dur + 0.4)
    tr.add('air', np.stack([air2, np.roll(air2, 271)]), 0.0, gain=0.6)

    # ---------- 鼓（trip-hop 半速：dusty kick / 2 拍重 snare / 摇摆 hats） ----------
    kicks = []
    for bar in range(8):
        hits = [(0.0, 1.0), (sw(1.75), 0.6), (sw(2.5), 0.88)]
        if bar % 2 == 1:
            hits.append((sw(3.5), 0.52))
        for beat, vel in hits:
            k = kick(rng, tune=0.9, dur=0.5, f0=112, f1=40, amp_tau=0.16, pitch_tau=0.036, click=0.07, drive=1.3)
            tr.addb('kick', k, bar * 4 + beat, gain=0.95 * vel)
            kicks.append(bar * 4 + beat)
        s = snare(rng, tune=0.9, dur=0.38, noise_tau=0.14, tone=172, tone2=288, tone_gain=0.42, noise_gain=1.0,
                  click=0.2, drive=1.25, clap=0.42)
        tr.addb('snare', s, bar * 4 + 2.0, gain=0.95)
        for beat in (sw(1.25), sw(3.25)):
            g = snare(rng, tune=0.96, dur=0.2, noise_tau=0.05, tone=190, tone_gain=0.15, noise_gain=0.9,
                      click=0.08, drive=1.1, clap=0.0)
            tr.addb('snare', g, bar * 4 + beat, gain=0.26)
        for i, beat in enumerate((0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5)):
            b0 = bar * 4 + (sw(beat) if i % 2 == 1 else beat)
            if i == 7:
                h = hat(rng, dur=0.3, tau=0.09, cutoff=6800, metallic=0.16)
                gg = 0.66
            else:
                h = hat(rng, dur=0.075, tau=0.016, cutoff=7600, metallic=0.18)
                gg = 0.4 if i % 2 == 0 else 0.64
            tr.addb('hats', h, b0, gain=0.6 * gg, pan=0.17)
        for step in range(16):
            x = shaker(rng, dur=0.08, attack=0.008, tau=0.025)
            g = [0.55, 0.28, 0.65, 0.32][step % 4]
            tr.addb('shaker', x, bar * 4 + sw(step * 0.25), gain=0.48 * g, pan=0.33)
        for beat, g, pan in ((1.5, 0.36, -0.25), (2.75, 0.32, 0.24), (3.75, 0.3, -0.18)):
            tr.addb('rim', rim(rng, tune=0.9), bar * 4 + sw(beat), gain=g * 0.6, pan=pan)
        if bar >= 4:
            for beat in (1, 3):
                tr.addb('tamb', tambourine(rng, dur=0.24, tau=0.08), bar * 4 + beat, gain=0.42, pan=-0.3)

    tr.addb('perc', tom(rng, tune=0.9, f0=105, f1=48, dur=0.42, amp_tau=0.14), 12 + 3.5, gain=0.66, pan=-0.12)
    for beat, f0, g in [(3.0, 122, 0.6), (3.25, 110, 0.68), (3.5, 98, 0.76)]:
        tr.addb('perc', tom(rng, tune=0.9, f0=f0, f1=f0 * 0.48, dur=0.42, amp_tau=0.14), 28 + beat, gain=g, pan=-0.12 + (beat - 3.0) * 0.5)
    tr.addb('perc', reverse_swell(rng, b(1.6), cutoff=2400), 30.2, gain=0.28)
    tr.addb('perc', reverse_swell(rng, b(1.4), cutoff=2600), 14.7, gain=0.24)
    tr.addb('perc', crash(rng, dur=2.6, tau=0.6, cutoff=3600), 16, gain=0.2, pan=0.12)
    tr.addb('perc', crash(rng, dur=2.4, tau=0.55, cutoff=3400), 0, gain=0.16, pan=-0.12)

    if verbose:
        stem_stats(tr, label='gambit')

    plan = {
        'kick': dict(rms=-15.7, reverb=(0.06, 'room')),
        'snare': dict(rms=-21.2, reverb=(0.46, 'plate'), eq=[('lowpass', 6500, 0.7, 0.0)]),
        'hats': dict(rms=-31.5, reverb=(0.08, 'room'), eq=[('highpass', 4500, 0.7, 0.0)]),
        'shaker': dict(rms=-35.0, reverb=(0.08, 'room')),
        'rim': dict(rms=-29.0, reverb=(0.22, 'room')),
        'tamb': dict(rms=-33.0, reverb=(0.2, 'room')),
        'perc': dict(rms=-24.5, reverb=(0.38, 'canyon')),
        'bass': dict(rms=-16.2, duck=(0.28, kicks, 0.01, 0.16)),
        'sub': dict(rms=-24.5, duck=(0.36, kicks, 0.01, 0.2)),
        'pad': dict(rms=-22.0, reverb=(0.36, 'hall'), eq=[('highpass', 120, 0.7, 0.0)], duck=(0.22, kicks, 0.012, 0.22)),
        'strings': dict(rms=-27.0, reverb=(0.42, 'hall'), eq=[('highpass', 170, 0.7, 0.0)], duck=(0.22, kicks, 0.012, 0.22)),
        'keys': dict(rms=-21.2, reverb=(0.4, 'hall'), eq=[('highpass', 140, 0.7, 0.0)], duck=(0.2, kicks, 0.008, 0.14)),
        'guitar': dict(rms=-19.3, reverb=(0.36, 'canyon'), delay=(0.27, 0.75 * BEAT, 0.32, 2200.0)),
        'lead': dict(rms=-22.0, reverb=(0.44, 'plate'), delay=(0.26, 0.75 * BEAT, 0.3, 2000.0)),
        'bell': dict(rms=-27.5, reverb=(0.58, 'canyon'), delay=(0.18, 0.75 * BEAT, 0.28, 2400.0)),
        'vinyl': dict(rms=-36.0),
        'air': dict(rms=-38.0),
    }
    mix = mixdown(tr, plan, target_rms_db=-16.4, ceiling=0.9,
                  master_eq=[('lowshelf', 90, 0.7, 1.8), ('peak', 2500, 0.8, -1.4), ('highshelf', 7800, 0.7, -2.2)])
    loop_analysis(mix, 'gambit')
    write_wav(os.path.join(OUT_DIR, 'gambit.wav'), mix)
    return mix


# ===========================================================================
# main
# ===========================================================================
RENDERERS = {
    'hub': render_hub,
    'rink': render_rink,
    'ink': render_ink,
    'duel': render_duel,
    'kitchen': render_kitchen,
    'tower': render_tower,
    'gambit': render_gambit,
}


def main():
    global OUT_DIR
    ap = argparse.ArgumentParser()
    ap.add_argument('--track', default='all', help='hub | rink | ink | duel | kitchen | tower | gambit | all')
    ap.add_argument('--stats', action='store_true')
    ap.add_argument('--out', default=OUT_DIR)
    args = ap.parse_args()
    OUT_DIR = os.path.abspath(args.out)
    os.makedirs(OUT_DIR, exist_ok=True)
    names = list(RENDERERS.keys()) if args.track == 'all' else [s.strip() for s in args.track.split(',') if s.strip()]
    for nm in names:
        if nm not in RENDERERS:
            print('unknown track:', nm)
            continue
        t0 = time.time()
        print(f'\n=== {nm} ===')
        RENDERERS[nm](verbose=args.stats or True)
        print(f'  done in {time.time()-t0:.1f}s -> {os.path.join(OUT_DIR, nm + ".wav")}')


if __name__ == '__main__':
    main()
