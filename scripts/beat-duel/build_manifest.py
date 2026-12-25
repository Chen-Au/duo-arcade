#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成曲库清单 public/audio/games/beat-duel/songs.json（服务端与客户端共用）。

读取两首谱面与 WAV 的实际信息（时长/音符数/长按数/双押数），避免手写清单漂移。
"""
from __future__ import annotations

import json
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ASSET = ROOT / "public" / "audio" / "games" / "beat-duel"
OUT = ASSET / "songs.json"

META = [
    {
        "id": "heartbeat",
        "chart": "chart.json",
        "audio": "song.wav",
        "title": "Heartbeat Overdrive",
        "titleZh": "心跳失速",
        "difficulty": "标准",
        "difficultyEn": "STANDARD",
        "level": 4,
        "accent": "#ff5c8a",
        "accent2": "#b07cff",
        "tagline": "126 BPM · Synthwave",
        "desc": "Am–F–C–G 的复古 synthwave：霓虹 pad、16 分琶音与一段会钻进脑子里的领奏。适合第一次踩准心跳的人。",
        "mood": ["synthwave", "126 BPM", "A 小调"],
    },
    {
        "id": "neon-pulse",
        "chart": "chart-neon-pulse.json",
        "audio": "song-neon-pulse.wav",
        "title": "Neon Pulse",
        "titleZh": "霓虹脉冲",
        "difficulty": "进阶",
        "difficultyEn": "EXPERT",
        "level": 6,
        "accent": "#3ee6ff",
        "accent2": "#ff5ca8",
        "tagline": "152 BPM · Drum & Bass / Hyperpop",
        "desc": "152 BPM 碎拍 + supersaw 和弦 + 超流行 pluck 领奏。14 个长按音符与 30 组双押，按住那条发烫的琴弦，再把 FEVER 留到最终副歌。",
        "mood": ["drum & bass", "152 BPM", "D 小调", "14 HOLD"],
    },
]


def wav_duration(path: Path) -> float:
    with wave.open(str(path), "rb") as w:
        return w.getnframes() / w.getframerate()


def main():
    songs = []
    for m in META:
        chart = json.loads((ASSET / m["chart"]).read_text(encoding="utf-8"))
        stats = chart.get("stats", {})
        holds = sum(1 for n in chart["notes"] if n.get("hold"))
        durs = []
        dbl = 0
        by_t = {}
        for n in chart["notes"]:
            by_t.setdefault(round(n["t"], 4), 0)
            by_t[round(n["t"], 4)] += 1
        dbl = sum(1 for c in by_t.values() if c >= 2)
        songs.append({
            "id": m["id"],
            "title": chart.get("title") or m["title"],
            "titleZh": chart.get("titleZh") or m["titleZh"],
            "difficulty": chart.get("difficulty") or m["difficulty"],
            "difficultyEn": chart.get("difficultyEn") or m["difficultyEn"],
            "level": chart.get("level") or m["level"],
            "bpm": chart["bpm"],
            "duration": round(wav_duration(ASSET / m["audio"]), 4),
            "chart": m["chart"],
            "audio": m["audio"],
            "noteCount": len(chart["notes"]),
            "holdCount": holds,
            "doubleCount": dbl,
            "tagline": m["tagline"],
            "desc": m["desc"],
            "mood": m["mood"],
            "accent": m["accent"],
            "accent2": m["accent2"],
        })
    manifest = {
        "version": 2,
        "gameId": "beat-duel",
        "defaultSong": "heartbeat",
        "pickMs": 5000,
        "countdownMs": 2000,
        "fever": {"durationMs": 8000, "mult": 1.5, "maxGauge": 100},
        "songs": songs,
    }
    OUT.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f">> wrote {OUT} ({OUT.stat().st_size / 1024:.1f} KB)")
    for s in songs:
        print(f"   {s['id']:<11} {s['title']:<20} {s['bpm']} BPM  {s['duration']}s  notes={s['noteCount']}  holds={s['holdCount']}  doubles={s['doubleCount']}  [{s['difficulty']} Lv.{s['level']}]")


if __name__ == "__main__":
    main()
