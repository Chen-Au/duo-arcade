#!/usr/bin/env python
"""gen_voices.py — 用 edge-tts 生成中文语音彩蛋（可选步骤，需要网络 + edge-tts）。

生成文件写入 public/audio/voices/<name>.mp3，audio.js 通过 audio.say(name) 播放。
运行时不需要网络、不需要 edge-tts；这些 mp3 已经随项目提交。

用法：
    pip install edge-tts
    python scripts/audio/gen_voices.py                 # 重新生成全部
    python scripts/audio/gen_voices.py --voice zh-CN-XiaoyiNeural
    python scripts/audio/gen_voices.py --only welcome,go

台词是原创的（非版权采样）；只使用 edge-tts 的在线合成音色。
"""
from __future__ import annotations

import argparse
import asyncio
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT_DIR = os.path.join(ROOT, 'public', 'audio', 'voices')

# name -> (text, rate, pitch)
LINES = {
    'welcome': ('欢迎光临双人电玩街！今晚，只为你俩营业。', '+8%', '+2Hz'),
    'ready': ('准备好了吗？', '+6%', '+2Hz'),
    'count3': ('三！', '+0%', '+3Hz'),
    'count2': ('二！', '+0%', '+3Hz'),
    'count1': ('一！', '+0%', '+3Hz'),
    'go': ('开战！', '+10%', '+4Hz'),
    'victory': ('漂亮！这一局，你赢了！', '+8%', '+3Hz'),
    'defeat': ('差一点点。再来一局？', '+4%', '+0Hz'),
    'duel': ('别眨眼。', '+0%', '-2Hz'),
    'ink': ('开涂！', '+10%', '+4Hz'),
}


async def synth(name, text, rate, pitch, voice, out_dir):
    import edge_tts  # 延迟导入：运行时不需要该依赖

    out = os.path.join(out_dir, name + '.mp3')
    comm = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
    await comm.save(out)
    size = os.path.getsize(out)
    print(f'  {name:<8} {size:>7} bytes  {text}')
    return out


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--voice', default='zh-CN-XiaoyiNeural', help='edge-tts voice (default: lively female host)')
    ap.add_argument('--only', default='', help='comma separated names')
    args = ap.parse_args()
    os.makedirs(OUT_DIR, exist_ok=True)
    names = [n.strip() for n in args.only.split(',') if n.strip()] if args.only else list(LINES.keys())
    print(f'[voices] voice={args.voice} -> {OUT_DIR}')
    for n in names:
        if n not in LINES:
            print('  unknown:', n)
            continue
        text, rate, pitch = LINES[n]
        try:
            await synth(n, text, rate, pitch, args.voice, OUT_DIR)
        except Exception as e:  # noqa: BLE001
            print(f'  [warn] {n} failed: {e}')


if __name__ == '__main__':
    asyncio.run(main())
