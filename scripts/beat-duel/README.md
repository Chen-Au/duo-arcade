# 心跳节拍 BEAT DUEL · 原创曲 / 谱面 / 自检（Season 2）

> 两首原创曲，同一张 4 轨谱，看谁先心跳失速。

本目录包含心跳节拍的**全部可复现资产脚本**（纯 Python + numpy，无版权音乐/无采样/无外部素材）与自测 E2E。

| 文件 | 说明 |
|---|---|
| `beatgrid.py` | 旧曲共享节拍网格：126 BPM、42 小节（80.0s）、段落、Am–F–C–G 和弦、判定窗口、倒计时 |
| `generate_song.py` | 原创曲《Heartbeat Overdrive》合成器 → `public/audio/games/beat-duel/song.wav`（Season 1，未改） |
| `generate_chart.py` | 与旧曲严格对齐的 4 轨谱面 → `public/audio/games/beat-duel/chart.json`（Season 1，未改） |
| `beatgrid_neon.py` | **S2** 第二首共享节拍网格：152 BPM、46 小节（72.6316s）、段落、Dm–Bb–F–C、Hold 最小间距规则 |
| `generate_neon_pulse.py` | **S2** 原创曲《Neon Pulse》独立合成器（DnB / Hyperpop）→ `song-neon-pulse.wav` |
| `generate_chart_neon.py` | **S2** 新曲谱面（247 notes / 14 Hold / 30 双押）→ `chart-neon-pulse.json`；含 Hold 冲突/间距断言 |
| `build_manifest.py` | **S2** 由两首谱面 + WAV 实长生成 `songs.json` 清单（服务端/客户端共用） |
| `verify_assets.py` | 资产自检：两首 WAV（格式/时长/大小/峰值/RMS/削波/DC/段落 RMS/频段/立体声/淡出）+ 两首谱面（约束/对齐/双押/Hold 间距/段落/生成器一致性）+ `songs.json` 自洽 |
| `smoke-s2.mjs` | **S2** 桌面双标签完整 E2E：选曲 → Neon Pulse 全曲（A 全 PERFECT + 14 Hold + FEVER；B 延迟 GREAT + 长按提前松开 BREAK + FEVER）→ 结算层断言；再开一局验证选曲不一致回落旧曲 |
| `smoke-mobile-s2.mjs` | **S2** 手机竖屏（390×844，hasTouch）双页 E2E：点卡片选曲、触控多指长按、提前松开 BREAK、点 FEVER 按钮、布局/触控尺寸 |
| `probe-s2.mjs` | **S2** 快速探针（选曲/Hold/FEVER 运行中状态），约 35s |
| `smoke-play.mjs` | 旧曲完整一局 E2E（已适配 S2 选曲 5s + READY 2s；A 全 PERFECT / B 延迟+漏拍） |
| `smoke-mobile.mjs` | 旧曲手机竖屏 E2E（已适配 S2 时间线；PointerEvent 触控打谱） |
| `smoke-fallback.mjs` | 音频失败兜底 E2E（已适配：音乐起点 +0.9s 弹浮层；song.wav 失败 → 重试晚切歌 / 静音继续） |
| `smoke-rematch.mjs` | 再来一局 E2E（已适配 +7s 时间线；验证 destroy/二次创建/音频重排程） |

> 默认服务器端口：测试时请用独立端口（如 `set PORT=3930 && npm start`），E2E 用 `BASE=http://localhost:3930` 覆盖。
> 证据：Season 2 截图/日志在 `screenshots/beat-duel-s2/`；Season 1 证据仍在 `screenshots/beat-duel/`、`screenshots/games/`。

## 1. 两首歌曲

### 1.1 《Heartbeat Overdrive》· 心跳失速（默认 / 标准 STANDARD ★4）

126 BPM · A 小调（Am–F–C–G）· 42 小节 = **80.000s**；44.1 kHz / 16-bit / stereo PCM，14.11 MB；峰值 **-1.00 dBFS**，RMS ≈ -15.6 dBFS，无削波。
**Season 2 未改动 `song.wav` / `chart.json`。**

| 小节 | 时间 | 段落 | 编配 |
|---|---|---|---|
| 1–4 | 0.00–7.62 | intro | 霓虹 pad + 滤波 arp + 心跳 kick + 钟琴动机 |
| 5–12 | 7.62–22.86 | verse | 四拍 kick / snare / 16 分 hat / 八度 bass / 16 分 arp / 稀疏 lead |
| 13–16 | 22.86–30.48 | build 1 | 连续 8 分 arp、snare roll、riser、末小节抽 kick |
| 17–24 | 30.48–45.71 | chorus 1 | 全编制 drop、领奏、16 分八度 bass、clap、open hat、impact |
| 25–28 | 45.71–53.33 | break | 心跳 kick + 暖 pad + 8 分 arp + 柔 lead |
| 29–32 | 53.33–60.95 | build 2 | 更亮更满的第二次推进 |
| 33–40 | 60.95–76.19 | final chorus | 最满编制 + 高八度 lead；服务端 ×1.5 |
| 41–42 | 76.19–80.00 | outro | F→Am 解决、渐弱心跳、尾音淡出 |

### 1.2 《Neon Pulse》· 霓虹脉冲（**S2 新曲** / 进阶 EXPERT ★6）

152 BPM · D 小调（Dm–Bb–F–C）· 46 小节 = **72.6316s**；44.1 kHz / 16-bit / stereo PCM，12.81 MB；峰值 **-1.00 dBFS**，RMS ≈ -15.9 dBFS，无削波（0 clipped）。
与旧曲明显不同：更快的碎拍（DnB）+ supersaw 和弦 + 超流行 pluck 领奏 + reese sub bass + 亮 hat + vocal-chop 式 vox；14 个 Hold、30 组双押。

| 小节 | 时间 | 段落 | 能量 | 编配 |
|---|---|---|---|---|
| 1–4 | 0.000–6.316 | intro | 0.40 | 滤波 pad + 远 arp + 稀疏 kick + 半边 hat + 主题 pluck |
| 5–12 | 6.316–18.947 | verse | 0.70 | 2-step 碎拍 kick / 重 snare / sub + reese / 16 分 arp / **4 个 Hold** |
| 13–16 | 18.947–25.263 | build 1 | 0.84 | 加速 hat、snare roll、riser、和弦 stab、抽 kick |
| 17–24 | 25.263–37.895 | chorus 1 | 1.00 | 全编制 drop、supersaw stab、pluck 领奏、reese 律动、**3 个 Hold**、9 组双押 |
| 25–28 | 37.895–44.211 | break | 0.52 | 抽掉 kick、暖 pad、主题 pluck 变奏、**2 个 Hold** |
| 29–32 | 44.211–50.526 | build 2 | 0.86 | 第二次蓄力，比 build1 更密（末段 16 分 pluck + 双押） |
| 33–44 | 50.526–69.474 | final chorus | 1.00 | 12 小节最终段：三重 lead/arp、最密双押、**5 个 Hold**；服务端 ×1.5 |
| 45–46 | 69.474–72.632 | outro | 0.40 | Bb→Dm 解决、滤波收尾、渐弱 |

**合成与混音**（`generate_neon_pulse.py`，约 15s 生成，固定随机种子）：
- 鼓组：碎拍 kick（下滑 + 谐波 + click）、layered snare、四连 clap、closed/open hat、shaker、crash；
  段首 impact 与 2 小节 riser；build 的 snare roll。
- 和声/节奏：sub + reese（去谐 saw + 低通 + 慢 LFO）bass、5 音取值 16 分 arp、4 声部宽 pad（supersaw）、
  3 声部 pluck 领奏（triangle + saw，短衰减）、和弦 stab、vox chop、前奏/尾声 bell/fx。
- 效果：sidechain、附点 8 分乒乓延迟、合成卷积混响（1.8s 噪声 IR）、逐轨滤波、tanh 软限幅、峰值 -1 dBFS 归一化、首淡入/尾淡出。
- 动态（双声道 RMS）：intro −20.3 → verse −17.0 → build −16.3 → chorus −14.8 → break −17.4 → build2 −16.1 → final −14.3 → outro −19.1 dBFS；
  最终副歌频段：低频 ~47% / 中频 ~28% / 高频 ~5.7%。
- 无任何外部采样/版权素材；全部由 `numpy` 振荡器、噪声与 FFT 滤波生成。

复现（两首）：

```powershell
$PY = 'C:\Program Files\DSH Desktop\resources\office-runtime\primary-runtime\dependencies\python\python.exe'
& $PY scripts/beat-duel/generate_song.py          # 旧曲（未改动，仅用于复现）
& $PY scripts/beat-duel/generate_chart.py         # 旧谱（未改动）
& $PY scripts/beat-duel/generate_neon_pulse.py    # 新曲 → song-neon-pulse.wav
& $PY scripts/beat-duel/generate_chart_neon.py    # 新谱 → chart-neon-pulse.json
& $PY scripts/beat-duel/build_manifest.py         # 清单 → songs.json（读两首谱面/WAV 反填）
```

## 2. 谱面

### 2.1 旧曲 `chart.json`（原样保留）

- **179** 颗音符，4 轨，**16 组双押**，0 Hold；全部落在 16 分网格（126 BPM → 119.05ms）；开头 2.8571s 引导。
- 段落：intro 10 / verse 30 / build 22 / chorus 39 / break 10 / build2 22 / finalChorus 42（5 双押）/ outro 4。
- `finalChorusStart = 60.9524`、`finalChorusMult = 1.5`、`judgmentMs = {perfect:45, great:90, good:135}`、`fallTime = 1.9`。
- 记谱 DSL（每小节 16 字符）：`.` 休止，`0-3` 单键，`a=[0,1] b=[2,3] c=[0,2] d=[1,3] x=[1,2] y=[0,3]` 双押。

### 2.2 新曲 `chart-neon-pulse.json`

- **247** 颗音符（233 Tap + **14 Hold**），4 轨，**30 组双押**（无三押）；全部落在 8 分/16 分网格（152 BPM → 16 分 98.68ms，实际最小音符间隔 **197.4ms**）。
- 开头 **2.3684s** 引导（bar 1 第 3 拍）；`countIn` 3/2/1/GO（1.184 / 1.579 / 1.974 / 2.368s）。
- 段落：intro 14 / verse 41（4 Hold）/ build 24 / chorus 48（3 Hold、9 双押）/ break 18（2 Hold）/ build2 24 / finalChorus 75（5 Hold、15 双押）/ outro 4。
- `finalChorusStart = 50.5263`、`finalChorusMult = 1.5`、`fallTime = 1.75`。
- **Hold 记法**：`HOLDS` 列表 `(bar, step, lane, dur_steps)`；`dur_steps` = 2/4/6/8 个 16 分（0.197–0.790s）。
  生成器断言：同轨不与其它音符重叠、头前 ≥0.9 step、尾后 ≥2.1 step、hold 数 ≥12（实际 14）、双押 ≥16（实际 30）、
  最终副歌 notes ≥60 / 双押 ≥8 / Hold ≥4、主歌 Hold ≥3、间奏 Hold ≥2。
- 新曲 Hold 位置（t, lane, dur）：7.895,0,0.592 · 11.447,3,0.592 · 15.000,1,0.395 · 17.763,2,0.592 · 31.579,0,0.395 · 33.158,3,0.592 ·
  37.895,0,0.790 · 41.447,2,0.790 · 44.211,3,0.592 · 53.684,3,0.395 · 56.842,0,0.395 · 58.421,3,0.592 · 63.158,1,0.395 · 67.895,1,0.395。
- 记谱：`PATTERNS` 每小节 16 字符，`0-3` 单键、`.` 休止；双押由写入时 `+` 叠加判断（同刻 ≥2 轨即双押）；Tap/Hold 头共用同一颗 note。

### 2.3 曲库清单 `songs.json`

由 `build_manifest.py` 从谱面/WAV 反填，**服务端与客户端读取同一份**：
`{version:2, gameId:'beat-duel', defaultSong:'heartbeat', pickMs:5000, countdownMs:2000, fever:{durationMs:8000, mult:1.5, maxGauge:100}, songs:[…]}`。
每首含 `id/title/titleZh/difficulty/difficultyEn/level/bpm/duration/chart/audio/noteCount/holdCount/doubleCount/tagline/desc/mood/accent/accent2`。
两首 WAV 合计 **25.68 MiB**（预算 ≤30MB）。

## 3. 开局选曲 / Hold / FEVER（实现约定）

### 3.1 选曲（不改 App 接口）

```
game:start（startAt 前 3.2s）→ 客户端预取 songs.json + 两首 chart + 两首 WAV；create 解码两首
startAt（App 预卷结束、舞台显示）
  ├ 0–5s    选曲阶段 PICK_MS=5000：两张曲目卡；按 1/2 或点卡片 → {type:'pick', song}（可改选，最后生效）
  ├ 5s      服务端结算：双方选同一首才切换，否则默认旧曲 → 快照广播 song/musicStartAt；客户端排程所选曲
  ├ 5–7s    READY 3-2-1（COUNTDOWN_MS=2000）
  └ 7s      音乐 0 秒（t=0，谱面 t 相对音乐）；曲终 = 音乐起点 + duration（旧曲 80.0s / 新曲 72.6316s）
```

- 服务端：`songMs = clockMs - (pickMs + countdownMs)`；`snapshot.t` 为歌曲时间（选曲/READY 为负）；`snapshot.phase = pick|ready|playing|ended`。
- 兼容：`create(ctx)` 传 `pickMs: 0, countdownMs: 0` → 立即以默认曲目从 startAt 开歌（Season 1 经典时间线，旧单测用）。
- 旧自动打谱：`__beatDuel.songTime()` 开歌前为负；旧循环 `chart() && t > 0` 自动等待；默认旧曲旧谱。
  **lead 已把 `scripts/e2e.mjs` 的 `songTime() > 2.4` 等待改为 18000ms**（逻辑不变；`waitResult(115000)` 足够），并实测通过。

### 3.2 Hold 长按

- 协议：头判同 Tap `{type:'hit', noteId, lane, judgment, deltaMs}`；尾判 `{type:'holdEnd', noteId, deltaMs}`。
- 服务端校验：noteId 必须存在且是 Hold、该玩家已命中头判、尚未结算（**重复/未知/未命中头/非 Hold/类型错误 → 忽略**）；
  **提前松开**：客户端 `deltaMs < -150`（`HOLD_GRACE_MS`）或服务端到达时间 `songMs < endMs - 150 - 200`（`HOLD_EARLY_NET_MS` 网络余量）→ **BREAK**：
  连击清零、无尾段分、`holdBreaks++`、FEVER 槽 −8（FEVER 中不扣）。
- 完成：尾段加分 `round(450 × comboMult(当前连击) × sectionMult(尾端) × feverMult)`（`HOLD_BONUS_BASE=450`）；`holdCompletions++`；FEVER 槽 +2（FEVER 中不积攒）；连击/准确率不变（只按头判计）。
- 一直按住：客户端到尾端自动上报（deltaMs≈0）；服务端 `endMs + 500ms`（`HOLD_AUTO_MS`）仍未收到 → 自动完成。
- 头判漏拍：按普通 MISS（之后 holdEnd 忽略）；宽限内（提前 <150ms）松开仍算完成。
- 客户端：长条音符（头 + 从尾端到头的发光长条）；按住时脉冲光柱/流动高光；提前松开显示 `BREAK` + 红闪 + `fail` 音；
  完成显示 `HOLD OK` + 金色环/粒子 + 轻 `hit` 音；HUD 不显示 Hold 专用计数（结算行显示）。
- 多指：键盘按住 D/F/J/K；触控每个 `.bd-pad` 独立 pointer（`pointerdown/up/cancel/lostpointercapture`），可按住长按同时在其它轨点按。

### 3.3 FEVER 过载

- 槽：`gauge` 0–100；PERFECT +5 / GREAT +3 / GOOD +1 / MISS −6；Hold 完成 +2 / BREAK −8；选曲/READY 不累计；FEVER 期间不累计、MISS/断按不扣。
- 触发：满槽且未激活、歌曲进行中时可**主动触发**（`{type:'fever'}`）：桌面 `Space`、手机点 HUD `FEVER` 按钮（卡片内，38px 高）。
  服务端校验后 8 秒 FEVER（`FEVER_MS=8000`），触发瞬间槽清空；结束后重新累积。期间再按无效。
- 效果：命中与 Hold 尾段分数 ×1.5（`FEVER_MULT`；与连击 1.5×、最终副歌 1.5× 叠乘）；判定窗口/准确率/连击规则不变。
- `feverBonus` = Σ(含倍率分 − 无倍率同分) → 「开 FEVER vs 不开的分数差 = feverBonus」（单测断言）。
- 视听：全屏金闪 + 金色场域/加速光带 + 轨道层 `FEVER ×1.5` 水印（窄屏缩字号）；HUD 自己/对手 FEVER 槽在过载时显示 `×1.5 剩余秒`；
  自己的设备叠加一层 Web Audio 8 分琶音 + 噪声 hat（D 小调五声，经 `audio.masterIn`；每音 0.07 / hat 0.03 / 层增益 0.9），
  结束时淡出；`over`/静音/`destroy` 立即停止。对手开启 FEVER 有轻提示音。
- 客户端本地乐观触发：按 Space/按钮后立刻进入本地 FEVER（用于手感与倍率镜像），服务端 snapshot/event 确认；
  若 800ms 内未被服务端确认则回滚。

### 3.4 结算

- `stats`：保留旧字段；新增 `songId / songTitleZh / difficulty / difficultyEn / bpm / holdCount / holds / fever`。
- `rows`：旧 7 行（分数/准确率/最大连击/PERFECT/GREAT/GOOD/MISS）**原样在前**，追加：
  `FEVER 触发`、`长按成功`、`长按中断`、`曲目`（值 = `霓虹脉冲 Neon Pulse · 进阶`，P1/P2 相同；同时含曲名与难度）。
- `stats.p1/p2` 追加：`feverCount / feverMs / feverBonus / holdCompletions / holdBreaks / holdBonus`；旧字段全保留。
- `stats.song` 仍是旧曲/新曲的**标题字符串**（旧测试断言），`stats.summary` 仍是 `"分数 : 分数"`。
- 舞台 onOver 显示歌名 + 难度 + 最终比分；App 结算层用 `rows` 自动渲染出曲名/难度/长按/FEVER 行。

## 4. 自检与测试

```powershell
$PY = 'C:\Program Files\DSH Desktop\resources\office-runtime\primary-runtime\dependencies\python\python.exe'
# 资产自检（两首 WAV + 两首谱面 + songs.json；退出码 0/1）
& $PY scripts/beat-duel/verify_assets.py

# 单测（旧 21 + 新 18 = 39：选曲/Hold/FEVER/新曲/旧曲兼容）
node --test tests/beat-duel.test.js

# 起独立测试端口（示例 3930；别动别人的 3888）
$env:PORT='3930'; npm start

# —— 另开终端，$env:BASE='http://localhost:3930' ——
node scripts/beat-duel/smoke-s2.mjs          # S2 桌面完整：Neon Pulse + Hold + FEVER + 结算 + 选曲不一致回落（约 95s）
node scripts/beat-duel/smoke-mobile-s2.mjs   # S2 手机触控：点选、多指长按、BREAK、FEVER 按钮（约 35s）
node scripts/beat-duel/probe-s2.mjs          # S2 快速探针（约 40s）
node scripts/beat-duel/smoke-play.mjs        # 旧曲完整一局（约 100s）
node scripts/beat-duel/smoke-mobile.mjs      # 旧曲手机（约 95s）
node scripts/beat-duel/smoke-fallback.mjs    # 旧曲音频失败兜底（约 50s）
node scripts/beat-duel/smoke-rematch.mjs     # 旧曲再来一局（约 190s）
```

### 实测记录

**Season 2（2026-12-25，3930 端口，Edge headless，日志/截图在 `screenshots/beat-duel-s2/`）**

- 单测：**39/39**；`verify_assets.py`：**全过**。
- `smoke-s2.mjs`：**20/20**，0 console/page error，整局 84.7s（含预卷/结算约 91.6s）：
  - A：**543,053** 分 / 准确率 100.0% / 247 PERFECT / 最大连击 247 / FEVER 5 次 / 长按成功 14、中断 0 / holdBonus 13,552。
  - B：**356,866** 分 / 准确率 70.0% / 247 GREAT / 最大连击 227 / FEVER 4 次 / 长按成功 13、中断 1 / holdBonus 12,047。
  - 结算层：标题「阿桃 获胜」；`summary` 543,053 : 356,866；rows 含「FEVER 触发 · 阿桃 5 / 汽水 4」「长按成功 · 阿桃 14 / 汽水 13」「长按中断 · 阿桃 0 / 汽水 1」「曲目 · 阿桃 霓虹脉冲 Neon Pulse · 进阶 / 汽水 …」；与 `__beatDuel.own().score` 逐分一致。
  - 第二局：A 选 1、B 选 2（不一致）→ 回落 `heartbeat`（179 notes / 0 Hold），正常开歌、自动打谱得分，0 error。
- `smoke-mobile-s2.mjs`：**9/9**，0 error，27.7s：390×844 双页；卡片 370×180 纵向堆叠；点卡片选曲；多指按住长按（同时其它轨命中、0 MISS）；B 提前松开 → holdBreaks=1；点 FEVER 按钮（38px）→ 双方 ×1.5 + 音频层开启；第二段长按持续。
- 旧曲回归（`smoke-play.mjs`，见 `smoke-play.log`）：A 278,250（179 PERFECT / 100.0% / 179 maxCombo）胜 B 128,477（159 GREAT / 20 MISS / 62.2%）；0 error（B 每 9 颗漏 1 颗）。
- lead 的 `scripts/e2e.mjs`（`E2E_GAMES=beat-duel`，见 `e2e-lead-beat.log`）：**13/13**，0 error——旧曲默认流程 A 自动打谱 278,250、整曲结算、回大厅、手机首页无横向滚动（lead 已将 `songTime() > 2.4` 等待改为 18000ms）。
- **收尾复跑（系统中断后确认）**：`smoke-s2` 20/20、`smoke-mobile-s2` 9/9、单测 39/39、`verify_assets.py` 全过、lead e2e 13/13。
- 旧曲手机/兜底/再来一局脚本已按新时间线适配（`smoke-mobile.mjs` / `smoke-fallback.mjs` / `smoke-rematch.mjs`），核心逻辑同 Season 1；S2 的新功能由 `smoke-s2` / `smoke-mobile-s2` 覆盖。

**Season 1 记录（保留）**：`screenshots/games/beat-duel-smoke.log`：A 278,250（179 PERFECT）胜 B 128,477（159 GREAT / 20 MISS）；手机竖屏 179 PERFECT；兜底重试/静音继续；再来一局 278,250 : 194,794。

## 5. 客户端实现（`public/js/games/beat-duel.js`）

- 模块顶层：`fetch(songs.json)` → 两首 chart + 两首 WAV（ArrayBuffer）预取；`create` 后解锁音频并解码两首（`decodeAudioData`），计算当前曲目能量包络（30 帧/秒）用于背景呼吸/频谱兜底。
- 音频排程：选曲结算后（`song` 事件/快照）用 `audio.ctx` 在 **`musicStartAt`** 排程所选曲目：
  `source → analyser → gain → audio.masterIn`；`when = ctx.currentTime + (musicStartAt - serverNow())/1000`；`t0 = offset - when - outputLatency`（≤80ms）；`songTime = ctx.currentTime + t0`（未开歌时用 `(serverNow - musicStartAt)/1000`，为负）。
- 事件：`onState`（每 tick）同步 `musicStartAt / pickMs / countdownMs / pickRemainingMs / picked / song / 对手快照 / 自己快照兜底`；
  `onEvent` 处理 `song / hit(opp) / hold(opp) / fever(opp) / finalChorus`；`onOver` 冻结时间、停歌、停 FEVER 层、以服务端最终分数覆盖 HUD，进入 over 高光。
- 判定：按键/触控 `pointerdown` 选本轨最近未结算音符（已 resolved 的跳过；Hold 头也走同一路径）；按 Δ 推导判定并上报；
  本地即时镜像分数/连击/准确率 + 槽 + 长按头/尾/FEVER；`Space`/长按键 `keyup` 只做输入，超时/提前松开的最终裁量在服务端。
- Hold：按下命中 Hold 头后记录 `{noteId, endT}`；`pointerup/keyup`（该轨所有指针抬起）或 `frame` 到尾端 → `holdEnd`；
  本地判定：`deltaMs < -150` → BREAK；`songTime >= endT - 12ms` → 自动完成（deltaMs≈0）。完成/断按即时更新 HUD 与粒子。
- FEVER：本地槽镜像（与服务端同增益/上限）；`own().feverReady` 时 HUD 按钮解除禁用并高亮；Space/按钮 → 乐观进入 8s FEVER + 上报 `{type:'fever'}`；
  snapshot 的 `fever/feverRemainingMs` 校正结束时间与回滚；`syncFeverLayer` 在帧循环按本地 FEVER 状态开关音频层。
- 选曲 UI：`buildPickCards()` 由 manifest 生成两张 `<button>` 卡片（键盘 1/2 或点击/触摸）；`pickSong` 上报；
  `renderPicks` 显示本机已选、双方状态与「已一致」；选曲剩余时间/进度条按 snapshot 的 `pickRemainingMs` 更新；READY 显示 3-2-1。
- 音频/加载兜底（不静默卡死，create 不抛错）：
  1. 到 **音乐起点** 音频未就绪：最多等 0.9s；就绪后从当前歌曲位置切入（`offset = 当前 serviceSongTime + 0.09 + latency`）；
  2. 音乐起点 +0.9s 仍未就绪：浮层「音乐没加载出来 / 音乐加载慢了一点」→ 重试加载音乐 / 静音继续；`audio.ctx` 未解锁 → 「点击开启声音 / 静音继续」；
  3. 静音继续：按服务器时钟（`serverNow - musicStartAt`）驱动谱面/判定，可完整打完并结算；
  4. 播放中 AudioContext 被挂起 >0.9s → 自动静音/服务器时钟；
  5. 曲库/谱面加载失败 → 浮层「重试」（重新拉 manifest / 两首 chart）；选曲卡片对加载失败的曲目禁用。
- 视觉：全屏双 Canvas（背景霓虹夜空/透视网格/呼吸大心脏/心电图/频谱/漂浮爱心/最终副歌放射光；轨道层 4 轨灯管、胶囊音符、**Hold 长条+头**、
  判定线脉冲、PERFECT 粒子+爱心、连击水印、里程碑、段落横幅、3/2/1/GO 倒计时、MISS 红闪）+ **FEVER 金色场域/光带/水印**；
  HTML HUD（本机/对手卡 + **FEVER 槽/按钮**、歌名、进度条+段落刻度、×1.5、领先/追赶、最近判定徽章）；手机竖屏两行 HUD + 四轨大触控区/键帽 + 选曲卡片纵向堆叠。
  动画尊重 `prefers-reduced-motion`（FEVER 脉动/卡片过渡关闭）。

## 6. 服务端实现（`server/games/beat-duel.js`）

- 模块加载：`loadSongs()` 读 `songs.json` + `loadChart()` 校验两首谱面（`validateChart` 校验 Tap+Hold：id、4 轨、bpm、时长、判定窗口、时间递增、无重复、
  **Hold dur 0.2–1.2s / 尾端距曲终 ≥0.4s / 同轨头前 ≥0.9 step、尾后 ≥2 step** 等）；清单与谱面 bpm/duration 交叉校验。
- `create(ctx)`：`pickMs/countdownMs` 默认取 manifest（5000/2000），可被测试覆盖；选曲窗口内接受 `{type:'pick', song}`（非法/超时/已结算忽略）；
  tick 到 `pickMs` 时结算（双方一致才切换，否则默认旧曲），广播 `song`；此后 `songMs = clockMs - musicStartMs`。
- 输入（`input(slot,payload)`）：`pick / hit / holdEnd / fever`；hit 校验同 Season 1（noteId、lane、deltaMs 有限且 |Δ|≤135、judgment 合法、服务端按 Δ 重推、
  每 note 每玩家一次、不得早于 `t-135-150ms`）；`holdEnd` 校验见 §3.2；`fever` 校验见 §3.3；未知类型安全忽略。
- 计分：`noteScore(j, combo, t, chart, feverMult=1)`（旧 5 参数调用保持旧结果）；`holdTailScore(note, combo, chart, feverMult=1)`；
  `feverBonus` 累加（含 FEVER − 不含 FEVER）；MISS 兜底 1.2s 宽限；Hold 自动完成 500ms；到 `duration` 时先结算挂起 Hold、剩余 note 全 MISS，再 `finish()`。
- 胜负：分数 → 准确率（加权分）→ PERFECT → 平局。
- 时钟：`max(累计 tick, now() - startAt)`（测试注入 `now:()=>0` 退化为纯 elapsed）；真实房间锚定墙钟。
- 快照：`t/phase/song/picked/pickMs/pickRemainingMs/countdownMs/musicStartAt/musicStartInMs/duration/bpm/totalNotes/finalChorus*/players`；
  `players[slot]` = 旧字段 + `gauge/fever/feverRemainingMs/feverReady/feverCount/holdCompletions/holdBreaks`；< 1400 字节（单测断言）。
- 事件：`pick / song / hit / hold / fever / fever-end / finalChorus / finish`。
- 导出兼容：`CHART_FILE / loadChart / validateChart / JUDGMENT_MS / BASE_SCORE / ACC_WEIGHT / COMBO_CAP / COMBO_BONUS / MISS_GRACE_MS / EARLY_ALLOW_MS /
  noteScore / judgmentForDelta / decideWinner` 保留；新增 `SONGS_FILE / SONG_IDS / loadSongs / holdTailScore / PICK_MS / COUNTDOWN_MS / FEVER_* / HOLD_*`。

## 7. 调试钩子

`window.__beatDuel`（只读，E2E/排障；`destroy()` 时移除，`version: 2`）：
`songTime()`、`serverElapsed()`、`startAt()`、`musicStartAt()`、`phase()`（pick|ready|playing|over）、`audioMode()`、`audioScheduled()`、`silent()`、`overlay()`、`mySlot()`、
`songId()`、`selectedSong()`、`picked()`、`songs()`、`own()`（score/combo/counts/maxCombo + gauge/fever/feverReady/feverRemainingMs/feverCount/holdCompletions/holdBreaks/holdBonus）、
`opp()`（对手快照，含 gauge/fever/…）、`holdInfo()`、`feverLayer()`、`layout()`、`chart()`。

## 8. 已知限制

- 手机横屏（高度 < 560px）下选曲卡片压缩（隐藏 desc）、轨道行程较短，可玩但建议竖屏。
- 判定完全以本机音频时钟为准（客户端上报 `deltaMs`，服务端按 `deltaMs` 重算等级并校验 noteId/lane/重复/时间门限）；Hold 提前松开另加服务端到达时间兜底；
  蓝牙输出延迟可依赖 `outputLatency` 补偿（上限 80ms）。
- 浏览器若彻底禁止音频自动播放（未有过任何手势），需要点一次浮层按钮开启声音或选择静音继续；选曲点击本身也算手势。
- 一局时长：旧曲约 92s / 新曲约 85s（含 3.2s 预卷 + 7s 选曲/READY + 曲长 + 1.4s 结算）。
- 选曲在 App 预卷（startAt）之前就处于 `phase='pick'`，但 App 预卷遮住舞台且 roomManager 会丢弃 startAt 之前的输入 —— 测试脚本请等 `#prelude` 隐藏后再选曲。
- 两首 WAV 共 25.68 MiB，一次预取 + 解码两首（约 27MB → 1s 内）；极慢设备可能触发音乐起点后切入/静音兜底。
- 视觉主题：两首曲共用粉/青双人霓虹主题与曲目信息；未按曲目切换整站配色（避免超出 beat-duel 归属改全局样式）。
- 证据目录：`screenshots/beat-duel-s2/`（S2）、`screenshots/beat-duel/`（S1 汇总）、`screenshots/games/`（S1 原始截图/日志，未改动）。
