# 双人电玩街 · 音频系统（AUDIO）

> Owner：audio-dev。契约见 `docs/CONTRACTS.md` §5；创作方向见 `docs/DESIGN_BRIEF.md` §6。
> 本文件说明：API、43 个预置音效、7 首无缝循环 BGM、10 条中文语音彩蛋、解锁/静音/后台行为、生成与扩展方法、验证结果与已知限制。
> **Season 2（2026-12-25）新增**：BGM `kitchen` / `tower` / `gambit`；SFX `chop` / `sizzle` / `serve` / `coin` / `build` / `upgrade` / `portal`。旧 36 个预设、旧 4 首 BGM、10 条语音与全部 API 原样保留。详细增量见 §11。

## 1. 文件清单

| 路径 | 说明 |
|---|---|
| `public/js/audio.js` | 共享音频引擎单例（唯一需要 import 的文件；约 1900 行 / 74.8 KB，零外部依赖） |
| `public/audio/music/{hub,rink,ink,duel}.wav` | Season 1 四首无缝循环 BGM（32kHz / 16bit / 立体声，共 9.15 MB） |
| `public/audio/music/{kitchen,tower,gambit}.wav` | Season 2 三首无缝循环 BGM（同规格，共 7.37 MB；见 §6） |
| `public/audio/voices/*.mp3` | 10 条中文语音彩蛋（edge-tts 生成，共 144 KB） |
| `scripts/audio/synthkit.py` | 纯 numpy 离线合成/DSP 工具（振荡器、polyBLEP、鼓组、FFT 滤波、时变 OLA 滤波、混响、侧链、母带、循环分析） |
| `scripts/audio/gen_music.py` | 七首 BGM 的作曲/编曲/混音脚本（固定随机种子，可复现；`--track kitchen` 等单曲生成） |
| `scripts/audio/gen_voices.py` | edge-tts 语音生成脚本（仅重新生成语音时需要网络 + edge-tts） |
| `scripts/audio/analyze_music.py` | BGM 客观分析（峰值/RMS/接缝/频段）+ 频谱图（需 matplotlib，仅分析） |
| `scripts/audio/qa/` | 浏览器 QA / 实机电平测量 / SFX 导出 / 频谱复核（见 §8） |

**体积**：`public/audio/music` 16,522,548 B（7 首，约 16.52 MB）+ `public/audio/voices` 144,000 B（0.14 MB）≈ **16.67 MB**（本人归属资产；Season 1 为 9.30 MB，Season 2 新增 3 首合计 7.37 MB，每首 1.95–2.64 MB，符合「每首 ~2–3 MB 内」）。`public/audio/games/beat-duel/song.wav`（14.1 MB）由 beat-dev 负责，不含在本文统计内；含它全站音频合计约 30.8 MB。Season 1 契约「尽量 < 12MB」的软目标在加入 beat-duel 曲目后已无法满足；Season 2 简报改为按首限制 2–3 MB（新增 3 首均满足），如后续需要压缩，可下调采样率/缩短小节（见 §6 末尾）。

## 2. 快速接入

```js
import { audio } from '../audio.js'; // 也支持 import audio from '../audio.js'

// 首次用户手势后解锁（App 已做；引擎自身也会在第一次 pointerdown/keydown 时自动解锁）
await audio.unlock();          // 幂等；返回 Promise<AudioContext|null>；静音时也会创建/恢复 ctx

audio.sfx('ui-click', { gain: 0.42 });          // { gain?, rate?, pan?, delay? }
audio.sfx('hit', { gain: 0.7, rate: 1.12, pan: -0.4, delay: 0.02 });
audio.startMusic('hub');                         // 'hub' | 'rink' | 'ink' | 'duel' | 'kitchen' | 'tower' | 'gambit'
audio.startMusic('kitchen');                     // Season 2 新游戏示例：深夜食堂
audio.sfx('chop', { gain: 0.55, rate: 1.0, pan: -0.2 }); // Season 2 新预设示例
audio.startMusic('rink', { fadeMs: 700, gain: 1 });
audio.stopMusic({ fadeMs: 400 });
audio.isMuted(); audio.setMuted(true); audio.toggleMuted();
audio.ctx;                                       // AudioContext | null（未解锁时 null）
```

API 契约（`docs/CONTRACTS.md` §5）全部满足：

| API | 行为 |
|---|---|
| `unlock()` | 创建/恢复共享 `AudioContext`；幂等；返回 `Promise<AudioContext|null>`。会在第一次可信手势（`pointerdown` / `touchstart` / `keydown` / `click`，捕获阶段）自动触发，App 显式调用同样有效。 |
| `sfx(name, opts?)` | 未解锁/静音/后台标签页/未知名字/`gain<=0` 时安全 `false`；成功排程返回 `true`。`gain` 默认 1（0–4），`rate` 0.5–2（音高/时长倍率，叠 ±1.2% 随机微抖动），`pan` −1..1，`delay` 0–10 秒。 |
| `startMusic(track, opts?)` | 交叉淡入；重复调用同曲不重启；同曲显式传 `gain` 时平滑调整音量（可用于游戏内压低 BGM）；未知 track 忽略。`opts.fadeMs` 默认 650，`opts.gain` 默认 1。 |
| `stopMusic(opts?)` | 淡出全部 BGM，`fadeMs` 默认 400。 |
| `ctx` | 未解锁时 `null`；一旦创建即共享给节拍游戏。 |
| `isMuted()` / `setMuted(bool)` / `toggleMuted()` | 读写静音状态并持久化到 `localStorage['duo-arcade:muted']`（`'1'`/`'0'`；也容错读旧键 `duo-arcade-muted`、`duoArcadeMuted`）。`setMuted`/`toggleMuted` 返回最新布尔值。静音时输出经主增益淡出、BGM 停播但记住 `wantedTrack`；解除静音自动恢复此前请求的 BGM。静音状态下 `unlock()` 仍会创建/恢复 ctx（节拍游戏仍可排程，只是输出被静掉）。 |
| （额外）`masterIn` | 解锁后为 `AudioNode`（主链输入，静音/主增益/限幅之前）；外部音源接这里即可共享全局静音与保护。**节拍游戏主曲请接这里。** |
| （额外）`say(name, opts?)` | 播放语音彩蛋，见 §5。 |
| （额外）`currentTrack` / `ready` / `presets` | 当前期望曲目 / 上下文是否 running / 43 个预置名。 |
| （额外，QA）`_debug()` / `_renderOffline()` / `_outNode` / `_preClipNode` | 仅供 QA/调试，不保证跨版本稳定。 |

静态资源通过 `new URL('../audio/', import.meta.url)` 解析为 `/audio/...`，因此在子路径部署、QA 服务器或真实服务器下均可用；服务器只需以 `public/` 为静态根（本项目 `server/app.js` 已如此）。运行时**不依赖外网**。

## 3. 音频图、解锁与移动端

```
SFX 各 voice ─┬─ 干声 → per-call gain/pan → sfxBus(0.95) ─┐
              └─ 混响 send → reverbIn(0.9) → Convolver(1.5s 合成 IR) → wet(0.5) ─┤
音乐 channel gain(trim) → musicBus(0.66) ──────────────────────────────────────┤
外部音源（beat-duel 主曲）→ audio.masterIn ─────────────────────────────────────┤
                                                                               ▼
masterIn → masterGain(0.9，静音时 0) → DynamicsCompressor(-7dB/10/3.5, 4ms/180ms) → WaveShaper 软限幅(≤0.93) → destination
```

- **解锁**：`AudioContext` 只在手势或显式 `unlock()` 时创建；`resume()` 在同一个手势调用栈里同步发起（iOS/Chrome 自动播放策略要求）。若被系统挂起（来电、切后台、浏览器回收），`statechange` 会重新武装手势监听并在下一次手势自动恢复。`startMusic('hub')` 在解锁前调用会被记住，解锁后自动开始。
- **无声/未解锁安全**：`sfx` 在 `ctx` 不存在时直接返回 `false`；`_renderOffline` 之外没有任何顶层音频操作；模块可在 Node 里被 import（测试/SSR 安全）。
- **主链路保护**：压缩器 + 软限幅（曲线在 ±0.72 以内完全线性，之上平滑压到 ≤0.933；`oversample='none'` 以保证严格封顶——`2x` 在极端驱动下曾测到 1.016 过冲）。最终输出峰值恒 < 0.94，不会硬削波。SFX 与 BGM 分 bus 调平：BGM 峰值约 0.47，SFX gain=1 峰值≤0.80（实测 -2 dBFS），音乐不会盖过 SFX。
- **后台标签页**：`visibilitychange` 隐藏时淡出并停止 BGM、`sfx` no-op；回到前台自动重新淡入（`wantedTrack` 保留）。BGM 只是一个 15–20s 的循环 `AudioBufferSourceNode`，不依赖定时器，不存在「切后台堆积」。
- **移动端**：仅使用广泛支持的节点（无 AudioWorklet 依赖）；缺少 `StereoPannerNode` 的旧浏览器会静默忽略 `pan`；`decodeAudioData` 同时兼容 Promise 与回调写法。iOS 静音拨杆仍会按系统规则静音 Web Audio（无可靠绕过）。
- **静音事件**：`setMuted/toggleMuted` 改变状态时在 `window` 派发 `duo:audio-muted`（`detail.muted`），UI 可用可不用；App 目前直接读 `isMuted()`。

### 3.1 给节拍游戏（beat-duel）的接法

```js
await audio.unlock();                       // 若 ctx 尚为 null 或 state!=='running'
const ctx = audio.ctx;                      // 共享 AudioContext（同一实例）
const src = ctx.createBufferSource();       // 解码 audio/... 的 WAV 后精确排程
src.buffer = songBuffer;
const gain = ctx.createGain(); gain.gain.value = 0.9;
src.connect(gain).connect(audio.masterIn);  // ← 走全局静音/主增益/限幅
src.start(ctx.currentTime + startDelaySec); // startAt 以 audio.ctx.currentTime 对齐
```

- 若 `audio.masterIn` 为 `null`，说明尚未解锁 → `await audio.unlock()` 后重取；等 `audio.ctx.state === 'running'` 再排程最稳。
- 直接连 `ctx.destination` 也能出声，但不会受全局静音（`audio.setMuted`）与总线保护；**推荐 `masterIn`**。
- 静音状态下 `unlock()` 也会把 ctx 置为 running，因此节拍游戏静音时仍可正常排程、音画同步不受影响。

## 4. 预置音效（43 个，全部本地实时合成）

> Season 1 的 36 个（下表）原样保留；Season 2 新增 7 个见 §4.1。`audio.presets` 返回全部 43 个名字。

设计原则：每个音效 = 3–6 层（瞬态/体声/谐波/噪声/混响 send）；音高按 A4=440 十二平均律选取，UI/判定音以中频为主不刺耳；冲击类靠低频 + drive 谐波 + 噪声包络，让小喇叭也有量感；同一预设带 ±1.2% 音高与噪声偏移随机，避免机械重复。

**响度**：下表「实机峰值」= gain=1 时在实时 AudioContext、软限幅之后的实测峰值（`scripts/audio/qa/live-levels.mjs`，48 kHz 输出，3 次取中位附近；数据见 `live-levels.json`）。`SFX_LEVEL` 校准表即由它迭代而来。图中同时给出离线 QA 峰值（一般低 3–8 dB，见 §8 的 Chromium 说明）。

| 名称 | 类别 | 声音设计 | 实机峰值 dBFS | 建议 gain |
|---|---|---|---|---|
| `ui-click` | UI | 3kHz 高通噪声击点 + 1280→840Hz 三角拨弦 + 210→130Hz 低“嗒” + 轻微 3.2k 星光；App 每次点按钮 0.42 | −9.8 | 0.35–0.5 |
| `ui-hover` | UI | 极轻的 4.2k 气流 + 1.96k→2.2k 正弦短音；刷卡片不累 | −13.9 | 0.4–0.7 |
| `ui-open` | UI | 上行气扫 + 392→784Hz 五度上滑 + 尾部 1.57k FM 星光 | −7.9 | 0.6–0.8 |
| `ui-close` | UI | 下行气扫 + 720→340Hz 下滑，落点轻 | −7.8 | 0.6–0.8 |
| `ui-error` | UI | 两下低通锯齿（196→164.8Hz，小三度下行）+ 低八度托底 + 噪声“rasp”，不刺耳 | −8.2 | 0.6–1.0 |
| `ui-copy` | UI | 1320→1980Hz 双高音“叮-叮” + 2640Hz FM 钟尾 + 亮粉 | −9.4 | 0.7–1.0 |
| `ui-ready` | UI | E5→B5 上行五度 FM 钟 + 三角托底 + 5k 气声 | −8.7 | 0.55–0.85 |
| `ui-unready` | UI | A5→E5 下行（更软）+ 低八度 | −10.5 | 0.6–0.85 |
| `ui-join` | UI | G 大调 G5-B5-D6-G6 四音上行风铃 + 3k→7k 气声星尘 | −9.0 | 0.6–0.8 |
| `ui-countdown` | UI | 暖蜂鸣：880Hz 三角保持音 + 1760Hz 泛音 + 440Hz 低八度 + 点击；rate 可做 3-2-1 降调 | −7.4 | 0.3–0.5（配语音时 0.36 合适） |
| `ui-go` | UI | 上扬噪声 + D-A-D-A 开放五度和弦（无三度，兼容所有 BGM 调）+ FM 高音 + 低鼓 | −5.5 | 0.8–0.95 |
| `ui-victory` | UI | C 大调号角 G4-C5-E5-G5 → C 和弦长音 + 钟琴五连 + 低鼓 + 高频闪片 (~2.1s) | −3.3 | 0.7–1.0 |
| `ui-defeat` | UI | E 小调五声下行 E5-D5-B4-G4（低通锯齿“长号”）+ 尾音下滑 + 低鼓 + 气声 (~2.0s) | −5.8 | 0.7–1.0 |
| `ui-tick` | UI | 很短的 1760Hz 双正弦“嗒”+ 高通噪声，时间线/静音提示 | −7.9 | 0.13–0.4 |
| `hit` | 通用 | 200→72Hz 饱和 thump + 560→380Hz 三角体 + 1.9k 噪声瞬态 + 1.32k 金属泛音；rate 变音高/力度 | −4.9 | 0.5–0.95 |
| `bounce` | 通用 | 940/1410Hz 双正弦“叮”+ 480Hz 木体 + 高通噪声，比 hit 亮脆 | −6.5 | 0.35–0.8 |
| `goal` | 通用 | D 五声（D E A B）大 boom + 开放和弦 + 7 音上行琶音 + 粉噪“欢呼”气浪 + 1.17k 钟音 (~2.1s) | −3.3 | 0.85–1.0 |
| `powerup` | 通用 | D5-E5-A5-B5-D6-E6 六连上行 FM 钟 + 上扬气扫 + 1.76k 收尾 | −9.3 | 0.6–0.8 |
| `spawn` | 通用 | 1174/1760Hz 玻璃质双音 + 1.2k→5k 微光扫，轻柔 | −8.0 | 0.3–0.6 |
| `shoot` | 通用 | 680→250Hz 三角下扫 + 340→150Hz 正弦 + 2.2k→800Hz 噪声“噗”+ 小 thump；中频为主，可连发不刺耳 | −7.5 | 0.25–0.5 |
| `splat` | 通用 | 1k→360Hz 带通“湿”噪声 + 低通“噗”+ 190→70Hz thump + 三颗气泡泡（760/620/880Hz） | −7.4 | 0.4–0.7 |
| `dash` | 通用 | 先 350→2400Hz、再 2200→500Hz 双段气扫 + 130→60Hz 推背 + 300→620Hz 小上滑 | −8.0 | 0.45–0.7 |
| `explode` | 通用 | 130→32Hz 大 thump + 低通噪声爆（2.2k→160Hz）+ 高通裂点 + 低通尾 + 4 枚碎屑 (~1.4s) | −2.1 | 0.6–0.8 |
| `whoosh` | 通用 | 420→2300→500Hz 柔和双段气扫 | −11.0 | 0.4–0.7 |
| `combo` | 通用 | D6→A6 双 FM 钟上行 + 三角底 + 5.2k 细闪；rate 可随连击递升 | −6.2 | 0.4–0.6 |
| `fail` | 通用 | 392→294→220Hz 低通锯齿/三角下行 + 120→60Hz thump + 气声 (~1.4s) | −7.9 | 0.35–0.55 |
| `tick` | 通用 | 1050/1575Hz 双正弦 + 3k 高频击点，清晰短促（读秒/最后 10 秒） | −7.3 | 0.25–0.6 |
| `heartbeat` | 通用 | lub-dub 两下 74→40Hz 深低频 + 低通噪声 + 150→84Hz 泛音，drive 让手机也能听到 | −6.1 | 0.35–0.65 |
| `alarm` | 通用 | 两下 620→880Hz 低通锯齿 whoop + 310→440Hz 低八度 + 带通气声，紧迫不尖 | −7.0 | 0.45–0.8 |
| `perfect` | 通用 | D6-A6-D7 三连晶钟 + 三角底 + 6.5k 细闪 + 3.5k 高光；最亮 | −7.9 | 0.35–0.55 |
| `great` | 通用 | A5-D6 双 FM 钟 + 440Hz 三角 + 6k 细闪 | −9.3 | 0.35–0.55 |
| `good` | 通用 | D5 单 FM 钟 + 294Hz 三角 + 轻微 5k 闪 | −10.4 | 0.35–0.55 |
| `miss` | 通用 | 196→140Hz 三角 + 420→180Hz 低通噪声 + 98→80Hz 正弦，低闷“duh” | −5.4 | 0.26–0.45 |
| `gunshot` | 通用 | 1.7k+ 高通裂点、3.8k 带通、2.6k→240Hz 饱和枪体、150→36Hz thump、三角中频、0.13s 后峡谷回声 (~1.4s) | −2.0 | 0.75–1.05 |
| `ricochet` | 通用 | 两段 2.5k→850 / 1.9k→680Hz 下滑金属哨音 + 3.4k→1.2k 带通“嗖” | −7.4 | 0.5–0.75 |
| `feint` | 通用 | 木鱼式“嗒-嗒”（560→470、680→560Hz）+ 1.5k/1.8k 噪声 + 700→520Hz 下滑“逗你玩”；无低频轰鸣，绝不会被误认成枪声 | −9.3 | 0.5–0.65 |

**额外调节**：`rate` 会同时改变音高与时长；撞击类（`hit`/`bounce`/`shoot`/`ricochet`）用 `rate` 做力度/音高变化很自然。`pan` 适合 P1 偏左 / P2 偏右（如 −0.35 / +0.35）。`delay` 用于叠音/回声编排。

### 4.1 Season 2 新预设（7 个，实机校准）

全部纯 Web Audio 合成、无外部采样，沿用旧预设的原语（`pluck` / `noiseHit` / `thump` / `fmBell`）与响度校准流程（`live-levels.mjs` 实测 3 次中位；本次仅新增这 7 个到 `SFX_LEVEL`，旧 36 个校准值未改）。实机峰值列为 gain=1 时、实时 AudioContext 软限幅后的峰值。

| 名称 | 场景 | 声音设计 | 实机峰值 dBFS | 建议 gain |
|---|---|---|---|---|
| `chop` | 切配（深夜食堂） | 三下“嚓-嚓-嚓”：3.4k→1.4k 带通噪声刀锋 + 2.5k→120Hz 砧板木质 thump + 三角形板体 + 5.2k 瞬态，尾随极轻 2.35k 金属刀身泛音；三下力度/音高略有变化 | −11.2 | 0.5–0.8（连切可 0.45–0.65） |
| `sizzle` | 下锅（深夜食堂） | 160→80Hz 下锅“噗”+ 4.6k 粉噪带通长衰减“ssss”+ 6.2k 高通蒸汽 + 1.8k→900Hz 过油 + 5 粒随机油爆（5.2k 带通 Q2.6）；整体限在 1.8–6.2k，不刺耳 | −10.5 | 0.4–0.7 |
| `serve` | 上菜/出餐（深夜食堂） | 587Hz 三角托底 + D6 晶钟 + A6 高钟 + 880Hz 三角 + 2.8k→5.2k 蒸汽气声 + C7 高光钟 + 2.96k 餐盘轻“叮”；温暖“上菜啦”感 | −8.7 | 0.6–0.9 |
| `coin` | 金币/小费（深夜食堂） | D6→A6 上行双音（三角 + FM 钟）短促明亮；A6 叠 880Hz 低八度与 6.8k 细闪；约 0.45s，可高频叠加、支持 `rate` 变调 | −10.7 | 0.4–0.7 |
| `build` | 建塔（星港守卫） | 180→72Hz 机械落位 thump（drive 1.7）+ 2.2k→900Hz 卡扣噪声 + 244→150Hz 木体；后半 D4→A4 两声短方波“施工确认”+ 880Hz 钟 + 两下 4.2k/4.6k 卡扣 | −9.2 | 0.5–0.8 |
| `upgrade` | 升级（星港守卫/霓虹棋局） | 两下机械卡扣（190→80、220→100Hz + 2.4k/3k 带通）→ D 五声上行四连音 D5-A5-D6-A6（FM 钟+三角）→ 700→4.2k 升调气扫 → A7 高光钟；比 `powerup` 更“先机械后升级”，更短 | −8.1 | 0.6–0.85 |
| `portal` | 传送/生成（星港守卫/霓虹棋局） | 450→4.2k 上行带通气扫 + 3.2k 高通闪光 + 293.66→1174.66Hz 上滑正弦（叠 440→1760Hz 三角）+ 2 枚晶钟 A6/D7 + 130→60Hz 轻托底；有“空间折叠”感 | −9.0 | 0.5–0.8 |

**新游戏参考用法**（与旧预设的响度关系已校准，可按场景微调）：
- 深夜食堂：切配 `chop` 0.5–0.65、下锅 `sizzle` 0.45–0.6、出餐 `serve` 0.8、小费 `coin` 0.45–0.6（连击时 `rate` 稍升或叠 `combo` 0.45）；BGM `kitchen`（trim 0.90）。
- 星港守卫：建造 `build` 0.6–0.7、升级 `upgrade` 0.65–0.75、出怪/传送 `portal` 0.5–0.65；战斗沿用 `shoot` 0.3–0.45、`explode` 0.6–0.7、`hit` 0.5–0.7、`alarm` 0.5、`tick` 0.3–0.5；BGM `tower`（trim 0.97）。
- 霓虹棋局：落子/建造 `build` 0.5–0.6、升级 `upgrade` 0.55–0.7、技能/传送 `portal` 0.5–0.6、攻击 `hit` 0.45–0.65、爆炸 `explode` 0.45–0.6、`ui-click` 0.4、`tick` 0.25–0.4；BGM `gambit`（trim 0.96）。

## 5. 中文语音彩蛋（`audio.say`）

- 生成：`scripts/audio/gen_voices.py`，音色 `zh-CN-XiaoyiNeural`（活泼女声，“电玩街老板娘”）；台词原创中文，无版权采样。运行时只读本地 mp3，不需要 edge-tts 或网络。
- 播放：`audio.say(name, { gain?, rate?, pan?, delay? })` → 返回 `true/false`。走 SFX 总线（带一点 1.5s 混响）；`gain` 默认 1（建议 0.6–0.9），`rate` 0.7–1.6。未解锁/静音/隐藏/未知名字安全 no-op；首次播放会 fetch+decode（本地 ~10–50ms）。
- 峰值配平：`VOICE_TRIM` 把各条原始峰值（0.36–0.68）统一到约 0.55，因此 `say(name, {gain: 0.8})` 的响度一致。实机峰值约：gain=1 → −8 dBFS；0.8 → −10 dBFS；0.7 → −11.5 dBFS；0.62 → −12.4 dBFS。
- 台词与素材：

| name | 台词 | 时长 | 原始峰值 | trim |
|---|---|---|---|---|
| `welcome` | 欢迎光临双人电玩街！今晚，只为你俩营业。 | 4.87s | 0.551 | 1.00 |
| `ready` | 准备好了吗？ | 1.87s | 0.357 | 1.54 |
| `count3` | 三！ | 1.87s | 0.679 | 0.81 |
| `count2` | 二！ | 1.87s | 0.602 | 0.91 |
| `count1` | 一！ | 1.87s | 0.366 | 1.50 |
| `go` | 开战！ | 1.87s | 0.571 | 0.96 |
| `victory` | 漂亮！这一局，你赢了！ | 3.07s | 0.517 | 1.06 |
| `defeat` | 差一点点。再来一局？ | 2.95s | 0.429 | 1.28 |
| `duel` | 别眨眼。 | 1.87s | 0.450 | 1.22 |
| `ink` | 开涂！ | 1.87s | 0.415 | 1.32 |

> 注：edge-tts 给短句加了较多头尾静音，所以单字也约 1.87s；真实语音约 0.5–0.8s，尾静音不影响衔接。重新生成需要 `pip install edge-tts` + 网络；不生成也不影响任何功能。

### 5.1 推荐混音（与 App 当前接入一致）

| 场景 | 语音 | 配乐/音效 | 建议 |
|---|---|---|---|
| 首次进大厅 | `say('welcome', { gain: 0.7 })` | hub 自动播放 | 可略微延后 0.3–0.5s 再说，避开界面入场音；0.7 足够清楚 |
| 3-2-1 预卷 | `say('count3' | 'count2' | 'count1', { gain: 0.7 })` | `sfx('ui-countdown', { gain: 0.36 })` | 语音比蜂鸣高约 5 dB，不打架；`count3` 原峰值已被 trim 拉平 |
| GO | `say('go', { gain: 0.75 })` | `sfx('ui-go', { gain: 0.85 })` | ui-go 约比语音高 4 dB，有“炸”的感觉而不盖住人声 |
| 胜利结算 | `say('victory', { gain: 0.9, delay: 0.15 })` | `sfx('ui-victory', { gain: 0.75 })` | 号角先落、语音后接，避免 8 dB 的号角长和弦把语音压住；如坚持语音 0.7 + 号角 1.0，请把语音 `delay: 0.25` |
| 失败结算 | `say('defeat', { gain: 0.9, delay: 0.1 })` | `sfx('ui-defeat', { gain: 0.75 })` | 同理；失败短语的语气偏轻，语音略高于号角更清楚 |
| 游戏内（拔枪/墨潮） | `say('duel')` / `say('ink')` | 各自 BGM | 0.6–0.75；`duel` 适合回合开始前，`ink` 适合开局 |

App 点击音：`ui-click` 用 0.42 正好（实机约 −17.5 dBFS）；`ui-ready` 0.55 / 0.85、`ui-join` 0.8、`ui-error` 默认 1、`ui-open` 0.8、`ui-close` 0.7 都在舒适区。

## 6. 背景音乐（7 首，本地程序化合成 + 无缝循环）

全部由 `scripts/audio/gen_music.py` 离线生成：8 小节 4/4，**精确循环长度**（每拍整数采样），所有混响/延迟/滤波/侧链在循环域做环形处理，尾音自然绕回开头——接缝是稳态，不是「淡出再淡入」。32kHz / 16bit / 立体声；解码后由单个 `AudioBufferSourceNode(loop=true)` 循环，采样级无缝。Season 1 的 4 首保留不动，Season 2 新增 `kitchen` / `tower` / `gambit`。

| track | 风格 | BPM | 调性/和声 | 时长 | 文件 | 母带 RMS / 峰值 | 说明 |
|---|---|---|---|---|---|---|---|
| `hub` | 梦幻 synthwave（大厅/首页） | 96 | D 大调：Bm9 – Gadd9 – Dmaj9 – Aadd9（各 2 小节） | 20.00s | 2.44 MB | −17.6 / −2.2 dBFS | 暖 pad + 高八度微光 + 玻璃琶音 + 主旋律（后 4 小节）+ 软四踩/门限军鼓/沙锤 + 黑胶底噪 |
| `rink` | 高速电子/合成器（霓虹冰球） | 128 | A 小调：Am – F – C – G ×2 | 15.00s | 1.83 MB | −15.8 / −2.8 dBFS | 四踩 kick + 拍手军鼓 + 反拍开镲 + 十六分滚动贝斯 + 反拍和弦 stab + 十六分琶音 + 第 5–8 小节主旋律；侧链泵感 |
| `ink` | 放克/碎拍 + acid bass（墨潮对决） | 111.1 | E Dorian：Em9 – A13 – Em9 – A13 – Cmaj9 – D9 – Em9 – B7#9 | 17.28s | 2.11 MB | −15.8 / −2.1 dBFS | 切分 kick/ghost snare/开镲/沙锤/tambourine/cowbell；放克 slap 贝斯；303 风格 acid（时变谐振滤波）；clav 切分；第 5–8 小节 Rhodes + brass + 放克主音 |
| `duel` | 西部电子/紧张脉冲（闪电拔枪） | 100 | E 小调：Em – C – G – D – Em – C – Am – B7 | 19.20s | 2.34 MB | −16.2 / −2.4 dBFS | 合成风声 + 风琴 tremolo + supersaw 弦乐 + Karplus-Strong 拨弦 riff + 半速低频鼓/刷军鼓 + 第 5–8 小节口哨主旋律 + 远钟；无突变巨响（不抢开火信号） |
| **`kitchen`** | **温暖俏皮 lo-fi/funk（深夜食堂）** | **96** | **F 大调：Fmaj9 – Dm9 – Gm9 – C13（各 2 小节）** | **20.00s** | **2.44 MB** | **−17.0 / −1.0 dBFS** | 暖 Rhodes 慵懒切分和弦 + 圆 finger 贝斯（swing）+ 软 kick/刷式 snare/摇摆 hats/沙锤/tambourine + 俏皮 FM+玻璃拨弦主旋律（8 小节）+ 餐盘“叮”/蒸汽气浪/黑胶底噪；低高频留白，不盖 `chop/sizzle/serve/coin` |
| **`tower`** | **紧张推进太空 synthwave（星港守卫）** | **120** | **D 小调：Dm – Bb – F – C – Dm – Bb – Gm – A** | **16.00s** | **1.95 MB** | **−15.6 / −1.9 dBFS** | 四踩 kick + 拍手军鼓 + 反拍开镲 + 十六分滚动贝斯 + 反拍和弦 stab + 前半 8 分/后半 16 分琶音 + 第 5–8 小节主旋律（A 大调属和弦带 C# 张力）+ 高八度 shimmer/太空底噪/riser；侧链泵感 |
| **`gambit`** | **冷静策略 trip-hop / neo-noir（霓虹棋局）** | **88.9** | **D 小调：Dm9 – B♭maj9 – Gm9 – A7♭9（各 2 小节）** | **21.60s** | **2.64 MB** | **−16.4 / −1.3 dBFS** | 半速 dusty kick + 第 2 拍重 snare/clap + ghost snare + 摇摆 hats/沙锤/rim/tambourine；深 sub 贝斯；Karplus-Strong 黑色电影拨弦 riff（tremolo）；风琴 + 暗色弦乐；Rhodes；稀疏 FM 钟动机；第 5–8 小节暗色方波主音；黑胶/空气底噪 |

- **无缝验证**（`analyze_music.py`）：接缝两侧样点差均明显小于普通相邻样点差的 p99.9（hub 0.055 vs 0.330；rink 0.084 vs 0.417；ink 0.208 vs 0.516；duel 0.108 vs 0.362；kitchen 0.020 vs 0.444；tower 0.230 vs 0.557；gambit 0.132 vs 0.295），无削波、DC≈0；频谱图见 `scripts/audio/qa/plots/*.png`（含 kitchen/tower/gambit 三张新图）。
- **浏览器内配平**：musicBus 0.66 × 各曲 trim（hub 0.92 / rink 1.0 / ink 1.0 / duel 0.96 / kitchen 0.90 / tower 0.97 / gambit 0.96）× 主增益 0.9 → 最终 RMS 约 −21 ~ −18.5 dBFS（hub/kitchen 最轻），峰值约 −6.6 dBFS；SFX gain=1 峰值 −1.5 ~ −15.5 dBFS，清晰压过 BGM，但不会盖住人声/语音。kitchen 额外压低了低频与 4–8k 的持续能量，给 `sizzle`（1.8–6.2k）和 `chop` 留出频段；tower/gambit 的主旋律与高光在中高频，与建塔/传送类 SFX 错开。
- **切换**：`startMusic` 同曲不重启；换曲时旧 channel 线性淡出、新 channel 淡入（默认 650ms；`MUSIC_TRACKS[track].fadeIn` 为下限，kitchen/gambit 750ms、tower 550ms），最多 ~1.4s 清理完毕；快速连点最终只留最后一个 channel，无节点堆积。`stopMusic` 默认 400ms 淡出。`startMusic('rink', {gain:0.5})`（同曲）0.25s 平滑改音量，可用于游戏内压低 BGM。
- **后台**：隐藏时淡出/停止并保留期望曲目；可见时淡入恢复。
- **为什么不用实时合成**：离线生成可保证音色层次、母带与无缝循环质量，且浏览器端 CPU 近乎为零（仅一个循环源），移动端更稳。若需压缩体积，可在 `gen_music.py` 降低 32k→24k（音质会下降）或缩短到 4 小节；新增三首按简报控制在每首 2–3 MB（kitchen 2.44 / tower 1.95 / gambit 2.64 MB）。

## 7. 生成与扩展

### 7.1 重新生成 BGM（仅需 numpy + 本项目脚本）

```powershell
# 项目根目录；DSH 自带 Python 含 numpy
python scripts/audio/gen_music.py                 # 全部 7 首 -> public/audio/music（旧 4 首 + Season 2 三首）
python scripts/audio/gen_music.py --track ink     # 只重生成一首
python scripts/audio/gen_music.py --track kitchen,tower,gambit   # 只重生成 Season 2 三首
python scripts/audio/gen_music.py --stats         # 打印每个 stem 的 RMS/峰值
# 可选：客观检查 + 频谱图（需要 matplotlib，仅分析用）
python scripts/audio/analyze_music.py --plot
```

- 生成用的 Python 至少需要 `numpy`；`analyze_music.py --plot` 额外需要 `matplotlib`。脚本不读取任何外部采样/版权素材，固定种子保证可复现。
- 作曲/编曲在 `gen_music.py`：每首一个 `render_<track>()`；和声/音序/鼓型/混音 plan 都是可读的显式数据；`synthkit.py` 提供音色与 DSP。
- 改速度/长度：改 `Track('rink', spb=15000, bars=8)` 的 `spb`（每拍采样数）或 `bars`；注意 `public/js/audio.js` 中 `MUSIC_TRACKS` 的 trim 和 `qa` 里的期望时长也要同步。

### 7.2 新增 BGM 曲目

1. 生成 `public/audio/music/<id>.wav`；
2. 在 `audio.js` 的 `MUSIC_TRACKS` 增加 `{ file: 'music/<id>.wav', trim: 1.0, fadeIn: 600 }`；
3. 在 `qa/qa.mjs` 的曲目列表与 `EXPECTED_DUR` 加入（可选）；
4. 游戏内 `audio.startMusic('<id>')`。

### 7.3 新增/替换 SFX 预置

在 `audio.js` 的 `SFX_PRESETS` 增加方法即可；`t` 是绝对起音时间、`r` 是含抖动的 rate、`out(node, wet)` 负责接到 SFX 总线（`wet` 为混响 send 量）：

```js
'my-sfx'(t, r, out) {
  const s = 1 / r;
  noiseHit(t, { dur: 0.08 * s, gain: 0.2, type: 'bandpass', f: 1600 * r, q: 1.2, wet: 0.15 }, out);
  pluck(t, { type: 'triangle', f: 720 * r, f1: 420 * r, dur: 0.12 * s, gain: 0.25, wet: 0.12 }, out);
  fmBell(t + 0.04 * s, { f: 1480 * r, ratio: 2, index: 1, dur: 0.25 * s, gain: 0.08, wet: 0.3 }, out);
},
```

可用原语（均在 `audio.js` 内）：`pluck`（振荡器+滤波+驱动，指数/保持-释放包络）、`noiseHit`（白/粉噪声+滤波扫频+高通+驱动）、`thump`（下滑低频+驱动）、`fmBell`（FM 钟、可加泛音）、`driveNode`/`getDriveCurve`。需要新的音色时可继续用 Web Audio 节点在预设内直接搭建（记得 `out(finalGain, wet)` 与 `start/stop`）。改完用 `node --check public/js/audio.js`，再跑 `qa.mjs` 与 `live-levels.mjs` 校音（按 §8 流程把 `SFX_LEVEL` 调到目标峰值）。

### 7.4 新增语音

1. 在 `scripts/audio/gen_voices.py` 的 `LINES` 增加 `name: (台词, rate, pitch)`，运行 `python scripts/audio/gen_voices.py --only name`；
2. 在 `audio.js` 的 `VOICE_FILES` 加 `name: 'name.mp3'`，并在 `VOICE_TRIM` 按实测峰值给 trim（或先填 1，跑 QA 后按 `voiceStats` 调整）；
3. `audio.say('name', { gain, rate, pan, delay })`。

## 8. 验证与 QA

### 8.1 命令

```powershell
node --check public/js/audio.js
# 1) 启动 QA 静态服务器（独立于产品服务器；public 映射 /js /audio /art /css）
node scripts/audio/qa/server.mjs 3901
# 2) 浏览器自动化（系统 Edge，headless；不用 Playwright 自带 Chromium）
node scripts/audio/qa/qa.mjs              # 70 项断言 + 全部 43 个 SFX 离线渲染统计 -> qa-report.json
node scripts/audio/qa/app-check.mjs       # 真实 App 首页集成（需先 npm start，实际端口以启动输出为准）-> app-check-report.json
node scripts/audio/qa/live-levels.mjs     # 实时 AudioContext 实测 43 个 SFX 峰值 -> live-levels.json
node scripts/audio/qa/export-sfx.mjs <dir> # 导出每个 SFX 的 WAV（试听/频谱复核）
python scripts/audio/qa/analyze_sfx.py <dir> [--plot]
python scripts/audio/qa/calibrate.py      # 由 live-levels.json 计算 SFX_LEVEL 调整量（调音辅助）
python scripts/audio/analyze_music.py --plot
```

QA 页面（`scripts/audio/qa/index.html`，由 `server.mjs` 在 `/` 提供）是一个可手动试听的音频控制台：解锁、全部 43 个 SFX 按钮、7 首 BGM、语音、静音、状态/调试面板。

### 8.2 结果（Season 2 最近一次全量运行，2026-12-25）

- **`qa.mjs`：70/70 断言通过**，无 page error / console error / `[audio]` warning（`qa-report.json`）。
  - 43/43 预置离线渲染成功：NaN=0、削波=0；离线峰值 −2.6 ~ −23.5 dBFS（离线链路偏低，见 8.3）；全部有可听体（head RMS > −52 dBFS）；旧 36 个与 Season 2 新增 7 个都包含在内。
  - 边界（gain=2、rate 0.5、pan −1 及 gain 0.2、rate 2、pan +1、delay 0.3）：全部 < 0 dBFS、无削波（gunshot 极端 2× 增益曾被测到 1.016 → 已通过软限幅 `oversample='none'` 修到 ≤0.933）。
  - 契约形状：8 个方法齐全、43 个预置名齐全、default 与具名导出为同一单例。
  - 解锁：初始 ctx=null；首次手势自动 running；解锁前的 `startMusic('hub')` 在解锁后自动开始；`audio.ctx` 与 `masterIn` 可用。
  - 音效：未解锁/未知/`gain=0` 安全 false；43 个 live 调用全接受；`{gain,rate,pan,delay}` 生效。
  - BGM：7 首解码时长 20.00 / 15.00 / 17.28 / 19.20 / 20.00 / 16.00 / 21.60s（stereo）；依次 `startMusic` 切到 kitchen / tower / gambit 并回到 hub 均成功；同曲不重启；同曲 `{gain}` 电平 0.46↔0.92 平滑变化；25ms 连切 3 首最终只剩 1 个 channel；`stopMusic` 清空；隐藏标签页 channel 归零且保留 wantedTrack，sfx no-op，可见后恢复。
  - 静音：`setMuted(true)` 主增益→0、BGM 停、sfx no-op、`startMusic` 只记录意图；`setMuted(false)` 自动恢复；`toggleMuted()`；`localStorage` 持久化；刷新后仍静音、静音时手势仍能解锁 ctx（给节拍游戏用）；解除后恢复。
  - 外部源 `masterIn` 可接振荡器；`say` 10 条语音全部解码/可调用/未知名字安全。
  - 无 page error / console error / `[audio]` warning。
- **`app-check.mjs`：21/21 通过**（真实 App 首页，跑在独立端口 3889）：首次点击前锁定、点击解锁并自动播 hub（20s 解码）、右上角静音按钮同步 `isMuted`/`aria-pressed`/持久化、静音停 BGM 且 master→0、解除后 hub 自动恢复、刷新后仍静音且 UI 正确、静音时解锁 ctx、解除后 hub 恢复；**无 audio 相关 console error / `[audio]` warning**。（测试时 App 首页另有 4 条非音频 404，来自其他尚在落盘的新游戏/美术资源，与 audio 无关，已记录在 `app-check-report.json` 的 `otherConsoleErrors`。）
- **`live-levels.mjs`（48 kHz 实时上下文，gain=1）**：实测峰值全表见 §4/§4.1；范围 −1.5（gunshot）~ −15.6（ui-hover）dBFS，所有预置在软限幅之前均 < 0.86，软限幅未触发（无削波/失真）；典型：explode −2.5、goal −2.9、ui-victory −3.4、hit −4.5、ui-go −5.4、ui-defeat −5.5、heartbeat −6.1、ui-countdown −7.6、ui-click −10.6、ui-hover −15.6。Season 2 新增：serve −8.7、upgrade −8.1、portal −9.0、build −9.2、sizzle −10.5、coin −10.7、chop −11.2。
- **BGM**：Season 1 峰值 −2.2 ~ −2.8 dBFS、RMS −17.6 ~ −15.8 dBFS；Season 2 峰值 −1.0（kitchen）/ −1.9（tower）/ −1.3（gambit）dBFS、RMS −17.0 / −15.6 / −16.4 dBFS（预母带）；全部无削波、DC≈0、接缝无跳变（见 §6）。
- 语音：10/10 解码（时长 1.87–4.87s，原始峰值 0.36–0.68，均 < 1.0）。
- 体积：音乐 16.52 MB + 语音 0.14 MB = 16.67 MB（Season 1 9.30 MB + Season 2 7.37 MB）。

### 8.3 两个 Chromium 行为坑（已在代码里规避，值得知道）

1. **AudioBufferSourceNode 在渲染量子中间启动的尖峰**：在 48k/32k 下，若一个 buffer 源（噪声/语音/音乐）在 128 采样量子中途启动且图里同时有其他节点，Chromium 会偶发单采样尖峰（离线渲染可稳定复现，峰值可冲到 0.9+；在 44.1k 不出现）。**修复**：`quantumTime(t)` 把所有 buffer 源启动（噪声层、BGM channel、语音、SFX 起始）向上对齐到 128 采样量子；`noiseHit` 的包络与源一起对齐。修复后 32k/48k/44.1k 离线峰值完全稳定（脚本：`qa/export-sfx.mjs` 与 QA 报告中的 `sampleRate` 测试）。
2. **DynamicsCompressor 在 OfflineAudioContext 与实时上下文行为不一致**：离线渲染中，压缩器对低电平信号也额外衰减约 5–7 dB（实时上下文则接近原电平/轻微补偿），导致离线测得的 SFX 峰值系统性偏低。**因此 SFX 响度以 `live-levels.mjs` 的实时 AudioContext 实测为准**，`qa.mjs` 的离线峰值仅作「非静音/无削波」的保守检查；`SFX_LEVEL` 表明文标注了实时目标。BGM 不经过该压缩器离线测量（WAV 已在 Python 中母带处理），不受影响。

其他加固：
- 主软限幅 `WaveShaper` 使用 `oversample='none'`（2x 过采样在深驱动下有 ~4% 过冲，极端 gain=2 时曾到 1.016）。
- SFX 调度提前量 20ms + 量子对齐（实际起音约 20–23ms 后；节奏游戏主曲不受影响，它自己用 `audio.ctx` 精确排程）。
- 所有 buffer 源 setValueAtTime/start/stop 均做防御；音频操作全部 try/catch，失败不冒泡到游戏/App（连 `AudioContext` 不可用也只是整体静音）。

## 9. 已知限制 / 注意

- **SFX 固定延迟 ~20–23ms**（为实时调度安全与避开上述量子问题）。对按钮/撞击/枪声的“手感”可接受；节拍游戏请继续用自己的 `audio.ctx` 精确排程（不要用 `audio.sfx` 当判定音）。
- **BGM 循环长度 15–21.6s**：短循环在极长停留时会有重复感，但每首内部有 A/B 段与变化；如需更长可改 `bars` 或拼接变体（注意 `MUSIC_TRACKS.trim` 与 QA 期望时长）。Season 2 的 `gambit` 为 21.6s，`tower` 16.0s 是七首里最短的（120 BPM × 8 小节），如觉得 16s 重复可把 `Track('tower', ..., bars=8)` 改成 12 小节并同步 QA 期望时长。
- **BGM 在后台会暂停**（不播放到隐藏标签页），回前台从循环开头淡入；这是有意为之（不堆积、不打扰）。若某游戏需要后台继续播，可自行 `audio.ctx` 排程。
- **移动端**：iOS 静音拨杆会静音 Web Audio；首次解锁必须在真实手势内（已自动监听 + App 显式调用）；低端机上同时触发 10+ 个 SFX 仍会占用较多节点（SVG/Canvas 粒子多时建议把 SFX 的 `gain` 稍降，或降低触发频率）。`pan` 在极旧浏览器会被忽略。
- **`localStorage`**：隐私模式下可能抛异常 → 自动退回内存态（当次有效，不持久化）。
- **`say` 首播延迟**：首次播放某条语音需 fetch+decode（本地约 10–50ms）；若要在预卷精确对齐，可在进入大厅前 `await` 一次预取（当前未做自动预取，按需播放）。
- **TTS 重新生成**需要网络 + `edge-tts`；运行时不依赖。`edge-tts` 生成的单字条目有约 1.2s 头尾静音，若嫌拖沓可加 `delay` 或在 `audio.js` 里裁剪 start/end（未裁剪，避免误切音节）。
- **离线 QA 的峰值**比实机低 3–8 dB（见 8.3），不要用离线数值判断“太轻”；请看 `live-levels.json`。
- 浏览器实测环境：Windows Edge（Chromium，headless，48 kHz 输出）自动化 + 真实 App 首页；未在 Safari/iOS 真机上跑自动化，但所用 API 均为 Safari 14.1+ 支持的标准节点，且对 `decodeAudioData` 回调/Promise、`StereoPanner`、`AudioContext` 前缀做了兼容。
- `public/audio/games/beat-duel/song.wav` 14.1 MB 不在我归属；含它全站音频总体积约 30.8 MB。Season 2 简报按首限制新 BGM 为 2–3 MB（三首 1.95–2.64 MB 均满足）；如总大小需要进一步压缩，可把 7 首统一降到 24kHz/单声道（约减半，需同步重生成并重跑 QA）或缩短到 4 小节。
- **Season 2 新游戏接入**：深夜食堂 `startMusic('kitchen')`、星港守卫 `startMusic('tower')`、霓虹棋局 `startMusic('gambit')` 已可直接调用；App 的 `game-meta.js` 已配好 `music` 字段。新增 7 个 SFX 的语义/推荐 gain 见 §4.1；若新游戏用到未列出的名字，`audio.sfx` 会安全忽略（不报错），需要新音色请按 §7.3 扩展并更新本文档。

## 10. 原创性与素材说明

- 全部 43 个 SFX、7 首 BGM 及全部音色均为本项目原创代码合成（振荡器/噪声/包络/滤波/混响/延迟/失真），**没有使用任何版权采样、商业音色库或外部音频文件**。
- BGM 生成固定随机种子（`gen_music.py` 的 `seed`：kitchen 501 / tower 601 / gambit 701），可复现；语音由 `edge-tts` 在线合成（`zh-CN-XiaoyiNeural`），台词原创；离线运行时不需要网络。
- 素材体积：音乐 16.52 MB + 语音 0.14 MB = 16.67 MB；无外网字体/音频依赖。

## 11. Season 2 更新记录（2026-12-25）

| 项 | 内容 |
|---|---|
| 新 BGM | `kitchen`（96 BPM / F 大调 / 20.0s / 2.44 MB，温暖 lo-fi/funk）、`tower`（120 BPM / D 小调 / 16.0s / 1.95 MB，紧张推进太空 synthwave）、`gambit`（88.9 BPM / D 小调 / 21.6s / 2.64 MB，trip-hop / neo-noir） |
| 新 SFX | `chop`、`sizzle`、`serve`、`coin`、`build`、`upgrade`、`portal`（实机峰值 −11.2 / −10.5 / −8.7 / −10.7 / −9.2 / −8.1 / −9.0 dBFS；详见 §4.1） |
| audio.js | `MUSIC_TRACKS` 增 3 项（trim 0.90 / 0.97 / 0.96）；`SFX_PRESETS` 增 7 项；`SFX_LEVEL` 增 7 项；旧 API、旧 36 预设、旧 4 曲、语音、静音/解锁/量子对齐逻辑均未改动；文件头注释与预置注释同步更新 |
| 生成脚本 | `scripts/audio/gen_music.py`：新增 `render_kitchen` / `render_tower` / `render_gambit`、`_swing` / `_rhodes_hit` 辅助；`--track` 支持 7 首；旧 4 首保持原种子与参数，重生成结果不变 |
| QA 脚本 | `qa.mjs`：43 预置、7 曲切歌/解码、70 断言；`live-levels.mjs`：43 个实机峰值；`export-sfx.mjs` / `calibrate.py` / QA 页面曲目按钮同步加入新曲与新预设；`analyze_music.py` 自动扫描全部 7 曲并产出 `plots/{kitchen,tower,gambit}.png` |
| 验证 | `node --check` OK；`qa.mjs` 70/70；`app-check.mjs` 21/21（独立端口 3889，真实 App 首页）；`live-levels.mjs` 43 项（详见 §8.2）；3 首新 BGM 无削波、DC≈0、接缝指标合格（§6）；旧 36 预设离线复测通过、未回归 |
| 兼容性 | `startMusic('kitchen'|'tower'|'gambit')` 可直接调用；缺文件时仍安全静默（不会 404 崩溃）；旧 4 首 BGM、10 条语音、36 个旧预设及所有旧 QA 断言全部保留 |
| 已知项 | ① `tower` 16s 为最短循环；② kitchen 母带峰值 −1.0 dBFS（比旧曲略高，但经 musicBus/trim 后仍约 −7 dBFS）；③ 新预设 `chop` / `coin` 实测比目标低 0.7–1.2 dB（按“高频操作音稍收敛”保留，可把手动 gain 提到 0.65–0.8）；④ 新游戏客户端若调用未列出的 SFX 名会被安全忽略，需补预设时按 §7.3 |

---

*最后更新：2026-12-25 · Season 2 · audio-dev*
