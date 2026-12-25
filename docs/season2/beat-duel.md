# 心跳节拍 BEAT DUEL · Season 2「深水夜街」

> 一句话：两首原创曲、可长按的霓虹琴弦、随时可能把心跳拉满的 FEVER 过载。
> 从「单曲 4 轨」升级为「双曲库 + Hold 长按 + Fever 爆发」的节奏对决。

## 0. 新系统一览（对照 SEASON2_BRIEF 1.4）

| 要求 | 本季实现 |
|---|---|
| 第二首原创曲（65–85s，风格/BPM 明显不同） | **《Neon Pulse · 霓虹脉冲》**：152 BPM、D 小调、Drum & Bass / Hyperpop，46 小节 = **72.632s**；全程序化合成（numpy，无采样）；`public/audio/games/beat-duel/song-neon-pulse.wav` + `chart-neon-pulse.json` |
| 至少 2 首可选曲目 | 开局后 **5 秒选曲阶段** + 2 秒 READY 倒计时；旧曲《Heartbeat Overdrive》（126 BPM / 80.0s / 标准）完整保留，**默认曲目**；两首都选《Neon Pulse》才切换；都不选或选择不一致 → 默认《Heartbeat Overdrive》；无需 App 改任何接口 |
| 长按音符 Hold（开始/结束/重复/提前松开服务端校验） | 新曲含 **14 个 Hold**（0.3947–0.7895s，即 4–8 个 16 分音符长）；客户端长条音符 + 持续光效；服务端校验 noteId/轨道/重复开始/重复结束/提前松开（客户端 Δ + 服务端时钟双重判定）；提前松开 = 断连 + 失去尾段加分 + FEVER 槽惩罚 |
| Fever / 过载 | 每次命中积攒 FEVER 槽（PERFECT +5 / GREAT +3 / GOOD +1 / MISS −6；Hold 完成 +2 / 断按 −8）；满 100 后可 **主动触发 8 秒 FEVER**（键盘 `Space` / 手机 `FEVER` 按钮）；期间命中分数 ×1.5（服务端权威），并叠加 **Web Audio 加速层**、金色场域/光带视觉；判定窗口不变 |
| 手机多指 + Hold | 每个轨道触控区支持多指；按住即 Hold、松开即 `holdEnd`；卡片内新增 `FEVER` 按钮（触控高度 38px）；选曲卡片可点选 |
| 结算显示曲名/难度/最大连击/准确率 | 结果 `stats` 新增 `songId/song/songTitleZh/difficulty/difficultyEn/bpm/holdCount/holds/fever` 与 `rows` 的「FEVER 触发」「长按成功」「长按中断」「曲目（含难度）」；舞台内 onOver 也显示歌名/难度 |
| 旧 21 测试继续通过 | 旧 21 用例**断言未改**（测试 harness 传 `pickMs:0,countdownMs:0` 走「经典直开」确定性路径）；新增 18 个 Season 2 用例（合计 39 个）覆盖选曲/Hold/FEVER/新曲/兼容 |
| 旧曲与旧自动打谱 | 旧 `chart.json` **一字未改**（179 notes/16 双押/无 Hold）；旧曲无 Hold；旧自动打谱逻辑（按 `__beatDuel.songTime()` + `__beatDuel.chart()`，`t > 0` 才打）无需修改即可工作（`songTime()` 在开歌前为负）；只需把等待 `songTime()` 的超时放宽约 7s |

## 1. 两首曲目

| | 《Heartbeat Overdrive · 心跳失速》 | 《Neon Pulse · 霓虹脉冲》 |
|---|---|---|
| 曲风 | Synthwave / Electro-pop（126 BPM，A 小调，Am–F–C–G） | Drum & Bass / Hyperpop（152 BPM，D 小调，Dm–Bb–F–C） |
| 时长 | 80.000s / 42 小节 | 72.632s / 46 小节 |
| 段落 | intro 4 / verse 8 / build 4 / chorus 8 / break 4 / build2 4 / finalChorus 8 / outro 2 | intro 4 / verse 8 / build 4 / chorus 8 / break 4 / build2 4 / finalChorus 12 / outro 2 |
| 谱面 | 179 notes / 16 双押 / 0 Hold（**原样保留**） | 247 notes / 30 双押 / 14 Hold；全 8 分网格（最小音符间隔 0.197s），最长连打段在最终副歌 |
| 难度 | 标准 STANDARD（★4） | 进阶 EXPERT（★6） |
| 文件 | `song.wav` / `chart.json` | `song-neon-pulse.wav` / `chart-neon-pulse.json` |

`public/audio/games/beat-duel/songs.json` 为曲库清单（服务端与客户端读取同一份）：id、标题、难度、BPM、时长、chart/audio 路径、音符/长按/双押数、主题色、曲目介绍；`pickMs=5000`、`countdownMs=2000`、`fever={durationMs:8000,mult:1.5,maxGauge:100}`。
两首 WAV 合计 25.68 MiB（预算 ≤30MB；`song.wav` 14,112,044B + `song-neon-pulse.wav` 12,812,256B）。
第二首音频自检：72.6316s，44.1k/16-bit/stereo，峰值 −1.00 dBFS，RMS −15.9 dBFS，0 削波；段落 RMS（intro −20.3 / verse −17.0 / build −16.3 / chorus −14.8 / break −17.4 / build2 −16.1 / final −14.3 / outro −19.1 dBFS）；最终副歌低频约 47% / 中频约 28% / 高频约 5.7%。

## 2. 开局流程（不改 App 接口）

```
game:start（startAt 前 3.2s）
  └ 客户端预加载 songs.json / 两首 chart / 两首 WAV，create 时解码
startAt（App 预卷结束、舞台显示）
  ├ 0.0–5.0s  选曲阶段（PICK_MS=5000）：两张曲目卡；按 1 / 2、点卡片选择并上报 {type:'pick', song}
  ├ 5.0s      服务端结算选曲 → 快照广播 song + musicStartAt + 倒计时；客户端排程对应曲目
  ├ 5.0–7.0s  READY 3-2-1 倒计时（COUNTDOWN_MS=2000）
  └ 7.0s      音乐 0 秒（t=0）；曲目自带前奏/引导；曲终（duration）后服务端结算
```

- **选曲规则（双方确认）**：两人都选同一首才切换；否则（都不选 / 只一人选 / 各选不同）一律默认《Heartbeat Overdrive》。
  选曲期间可反复改选（最后一次生效），窗口关闭后忽略。P1/P2 的实时选择在快照与界面底部都可见（"P1 阿桃：… / P2 汽水：…"）。
- 服务端时间基准：`musicStartMs = pickMs + countdownMs`（相对 startAt）；谱面 `t` 为相对音乐 0 秒。
  `songMs = clockMs - musicStartMs`。`snapshot.t` 为歌曲时间（选曲/READY 阶段为负）。
- 兼容：`create(ctx)` 若传 `pickMs: 0, countdownMs: 0`（旧单测/经典模式）则立即以默认曲目从 startAt 开歌，行为与 Season 1 完全一致。
  真实房间不传，走完整选曲流程。
- 旧自动打谱兼容：`__beatDuel.songTime()` 在开歌前为负，旧循环的 `t > 0` 条件会自动等到音乐开始；默认曲目仍是旧曲旧谱。
  **注意**：`scripts/e2e.mjs` 的心跳节拍段逻辑无需改，但「等待 songTime > 2.4」的 timeout 需放宽（音乐 0 秒比旧版晚 7s）；lead 已将其改为 18000ms 并实测通过（`E2E_GAMES=beat-duel node scripts/e2e.mjs`，见 `screenshots/beat-duel-s2/e2e-lead-beat.log`）；`waitResult(115000)` 仍足够。

## 3. Hold 长按

**谱面格式**：Hold 为普通 note 增加 `"hold": true, "dur": <秒>`（尾端 `t + dur`；`id` 连续唯一）。
旧谱面没有这两个字段，视为 Tap。生成器保证同轨 Hold 区间不与其他音符重叠、头前 ≥0.9 个 16 分、尾端后 ≥2.1 个 16 分（≈0.207s）；`validateChart` 强制校验（头前 ≥0.9 step、尾后 ≥2 step、dur 0.2–1.2s）。

**判定与协议**
- 头判：与 Tap 相同，`{type:'hit', noteId, lane, judgment, deltaMs}`，窗口 ±45/90/135ms（服务端按 deltaMs 重推）。
  得分 = 普通 `noteScore`（含连击、段落、FEVER 倍率），`PERFECT/GREAT/GOOD` 计数 +1，连击 +1。
- 尾判：客户端在**松开**或**到达尾端**时上报 `{type:'holdEnd', noteId, deltaMs}`；服务端校验：
  - `noteId` 必须存在、是 Hold、且该玩家已命中头判、尚未结算尾判（重复/未知忽略）；
  - 提前松开：客户端上报 `deltaMs < -150`（`HOLD_GRACE_MS`），或服务端按到达时间 `songMs < endMs - 150 - 200`（`HOLD_EARLY_NET_MS`，网络余量）→ **BREAK**：
    连击清零、无尾段加分、`holdBreaks++`、FEVER 槽 −8（FEVER 中不扣槽）；
  - 否则 **完成**：尾段加分 `round(450 × comboMult(当前连击) × sectionMult(尾端所在段落) × feverMult)`，`holdCompletions++`，FEVER 槽 +2（FEVER 中不积攒）；
  - 若玩家一直按住不松开：客户端在尾端自动上报（deltaMs≈0）；服务端在 `endMs + 500ms`（`HOLD_AUTO_MS`）仍未收到时自动完成（按完整按住处理）；
  - 宽限内松开（提前 <150ms）仍算完成；重复/未知/未命中头/类型错误的 `holdEnd` 全部忽略；
  - 头判漏拍：与普通 MISS 相同（无 Hold 状态，之后 holdEnd 忽略）。
- 客户端：按住轨道触控区/键；长条音符从头部延伸到尾端，按住时发光/脉冲/粒子；提前松开显示 BREAK + 轨道红闪；
  完成时显示 HOLD OK + 金色环；判定线处有持续光柱。
- 键盘与多指：按住 D/F/J/K 或方向键；手机每个触控区独立处理 pointer，可同时按住 1–2 个 Hold 并在其他轨点按。

## 4. FEVER 过载

- **槽**：`gauge` 0–100；命中增加（PERFECT +5 / GREAT +3 / GOOD +1），MISS −6，Hold 完成 +2、BREAK −8；选曲/READY 阶段不累计；FEVER 期间不累计。
- **触发**：`gauge >= 100` 且未处于 FEVER 时，玩家可**主动触发**：键盘 `Space`；手机 HUD 的 `FEVER` 按钮；也可点击自己的 FEVER 槽。
  上报 `{type:'fever'}`；服务端校验（阶段 / 槽满 / 未激活 / 歌曲进行中），成功后 8 秒 FEVER。
- **效果**：FEVER 期间所有命中与 Hold 尾段的得分 ×1.5（服务端权威；与连击、最终副歌 1.5× 叠乘）；
  触发瞬间槽清空；结束后重新累积。
- **公平性**：判定窗口/准确率/连击/未命中规则完全不变；FEVER 只加分数倍率，且是主动选择（高点触发收益更高，落后方可留到副歌翻盘）。
- **视听**：触发时全屏闪光 + 金色场域 + 加速光带 + 曲目水印 `FEVER ×1.5`；HUD 两张卡的 FEVER 槽变为 `×1.5 剩余秒数`（自己/对手都能看到对手过载）；
  自己的设备叠加一层 **Web Audio 程序化 8 分琶音 + 噪声 hat 层**（D 小调五声、经 `audio.masterIn`，受静音与限幅控制；每音 0.07、hat 0.03、层增益 0.9，触发时 `powerup` 音效）。
  对手的 FEVER 状态在对手卡显示，开启时有更轻的提示音。
- **结算**：`stats.p1/p2` 记录 `feverCount`、`feverBonus`（因 FEVER 多得的分数）、`feverMs`；`rows` 展示「FEVER 触发」。
  `feverBonus` 定义 = Σ(含 FEVER 倍率的得分 − 无 FEVER 倍率的同分)，因此「开 FEVER 与不开的分数差 = feverBonus」（单测有断言）。
- **旧测试**：Fever 为主动触发；旧 21 用例从不发送 `{type:'fever'}`，故全 PERFECT 总分仍严格等于旧公式之和 → 旧断言全部成立。

## 5. 服务端/客户端接口变化（不改共享文件）

**C→S 新增**：`{type:'pick', song}`（`heartbeat` | `neon-pulse`）、`{type:'holdEnd', noteId, deltaMs}`、`{type:'fever'}`。
**S→C 快照新增**（每 tick）：`phase`（'pick'|'ready'|'playing'|'ended'）、`song`（已解析 id 或 null）、`pickMs`、`countdownMs`、`pickRemainingMs`、
`picked:[song|null, song|null]`、`musicStartAt`（epoch ms）、`musicStartInMs`、`finalChorus`；
`players[slot]` 新增 `gauge`、`fever`、`feverRemainingMs`、`feverReady`、`feverCount`、`holdCompletions`、`holdBreaks`（选曲阶段 `totalNotes=0/duration=0/bpm=0`）。
**事件新增**：`pick`（选曲）、`song`（选曲结果）、`hold`（complete/break，带 points/combo/score）、`fever`（开始）、`fever-end`（结束）、`finalChorus`、`finish`；
旧 `hit` 事件新增 `hold/feverMult/mult/score` 字段，`deltaMs` 归一为 0.1ms。
**结果新增**：`stats.songId / songTitleZh / difficulty / difficultyEn / bpm / holdCount / holds / fever`，rows 追加「FEVER 触发」「长按成功」「长按中断」「曲目（含难度）」；
`stats.p1/p2` 追加 `feverCount`、`feverMs`、`feverBonus`、`holdCompletions`、`holdBreaks`、`holdBonus`。
**debug API**（`window.__beatDuel`，version 2）：保留 `songTime/serverElapsed/startAt/phase/audioMode/audioScheduled/silent/overlay/own/opp/layout/chart/mySlot`，
新增 `songs()`、`songId()`、`selectedSong()`、`picked()`、`musicStartAt()`、`holdInfo()`、`feverLayer()`；
`own()` 追加 `gauge / fever / feverReady / feverRemainingMs / feverCount / holdCompletions / holdBreaks / holdBonus`；`opp()` 含对手 `gauge/fever/...`。
**新增文件**：`public/audio/games/beat-duel/songs.json`、`song-neon-pulse.wav`、`chart-neon-pulse.json`；`scripts/beat-duel/beatgrid_neon.py`、`generate_neon_pulse.py`、`generate_chart_neon.py`、`build_manifest.py`、`smoke-s2.mjs`、`smoke-mobile-s2.mjs`、`probe-s2.mjs`。
**测试**：`tests/beat-duel.test.js`（21 旧 + 18 新 = 39）；`verify_assets.py` 扩展为两首 WAV + 两首谱面 + 清单自检。

## 6. 操作

- 选曲：`1` / `2` 或点击曲目卡（P1/P2 各自设备）；默认高亮《Heartbeat Overdrive》。
- 游戏：`D F J K` / `← ↓ ↑ →` / 四轨道触控（可多指、可按住 Hold）。
- FEVER：`Space`（桌面）或 HUD 的 `FEVER` 按钮 / 点击 FEVER 槽（手机）。
- 旧键位与判定窗口不变。

## 7. 元数据文案建议（lead 写入 `game-meta.js`，本文件为准）

```js
{
  title: '心跳节拍',
  en: 'BEAT DUEL',
  tagline: '两首原创曲，按住那条会发烫的霓虹琴弦。',
  description:
    '四轨下落节奏对决升级：双曲库开局选曲（Synthwave《Heartbeat Overdrive》与 152 BPM Drum & Bass《Neon Pulse》），长按霓虹音符撑住连击，攒满 FEVER 槽主动过载 8 秒，让每次命中 ×1.5。同一首歌、同一张谱，曲终分高者胜。',
  tags: ['1V1', '音乐节奏', '双曲库', '长按 + FEVER'],
  meta: '约 73–80 秒 / 4 轨 / 2 首原创曲',
  controlDesktop: '选曲：1 / 2 · 击打：D F J K 或方向键 · 长按：按住 · FEVER：Space',
  controlMobile: '选曲：点卡片 · 四指触控（长按即 Hold） · FEVER 按钮',
  rules: [
    '开局 5 秒选曲：两人都选同一首才切换；都不选或选择不同默认《Heartbeat Overdrive》。',
    '音符落到判定线按下：PERFECT / GREAT / GOOD / MISS；长按音符要按住到尾端，提前松开会断连并丢尾段分。',
    '命中攒 FEVER 槽，满槽后按 Space / FEVER 按钮过载 8 秒，命中分数 ×1.5；副歌与最终副歌另有连击/段落加成。',
    '曲终分数高者胜，同分比较准确率与 PERFECT 数；结算显示曲名、难度、最大连击与准确率。',
  ],
}
```

## 8. 测试与验收

### 8.1 单测 / 资产自检

- `node --test tests/beat-duel.test.js` → **39 pass / 0 fail**（旧 21 断言原样保留 + 18 个 Season 2 新用例）。
  新用例覆盖：songs.json 自洽、第二首 WAV/谱面约束（247 notes / 14 Hold / 30 双押 / Hold 安全间距 / 生成器无漂移）、选曲阶段（pick/改选/非法/超时/双方一致才切换/默认回落/READY 不可命中）、完整 Neon Pulse 局（P1 全 PERFECT、Hold 全完成、事件分数和 = 最终分、结算行/字段）、Hold 头/尾/提前松开（客户端 Δ 与服务端时间双判定）/宽限内松开/重复/未知/未命中头/自动完成/漏拍头、FEVER 槽增减/未满不可触发/触发/8s 结束/再次触发/倍率/结算差额 = feverBonus、旧曲真实选曲流程兼容、快照体积 < 1400B。
- `python scripts/beat-duel/verify_assets.py` → **全部通过**（旧曲 + 第二首 WAV/谱面 + songs.json 清单；含段落 RMS/频段/削波/峰值/Hold 间距/双押密度/生成器一致性）。
- 生成器：`generate_neon_pulse.py`（numpy 独立合成，不依赖旧曲脚本）、`generate_chart_neon.py`（PATTERNS + HOLDS + 冲突断言）、`build_manifest.py`（由谱面/WAV 反填清单）。

### 8.2 E2E（独立 3930 服务器 + 本机 Edge，证据见 `screenshots/beat-duel-s2/`）

| 脚本 | 结果 | 覆盖 |
|---|---|---|
| `scripts/beat-duel/smoke-s2.mjs` | **20/20 PASS**，0 console/page error，整局 84.7s | 桌面双标签：选曲 UI → 双方按 2 选 Neon Pulse → READY → 全曲 247 notes：A 247 PERFECT / 14 Hold 完成 / 0 断按 / FEVER 5 次；B 247 GREAT / 13 Hold / 1 次 BREAK / FEVER 4 次；结算层 曲目/难度/FEVER 触发 5:4/长按成功 14:13/长按中断 0:1/准确率 100.0%:70.0%/分数与 `__beatDuel.own().score` 一致；回大厅再开一局：A 选 1、B 选 2 → 不一致 → 默认旧曲（179 notes/0 Hold）正常开歌打谱 |
| `scripts/beat-duel/smoke-mobile-s2.mjs` | **9/9 PASS**，0 error，27.1s | 390×844 触控双页：点卡片选曲（纵向卡片 370×180）、READY、触控多指长按（按住长按同时其它轨命中）、提前松开 BREAK、点 FEVER 按钮 ×1.5、按钮 38px、第二段长按持续；手机 FEVER 水印/布局 |
| `scripts/e2e.mjs`（lead 维护，`E2E_GAMES=beat-duel`） | **13/13 PASS**，0 error，日志 `e2e-lead-beat.log` | 首页 14 台/长短线分区、建房/邀请/二维码、**旧曲默认流程**（双方不选曲 → 默认《Heartbeat Overdrive》）：A 自动打谱 278,250（100.0%）、整曲结束并结算、按键得分、结算后回大厅、手机首页无横向滚动（lead 已把 `songTime() > 2.4` 等待调至 18000ms） |
| `scripts/beat-duel/probe-s2.mjs` | 通过，0 error | 选曲/FEVER/Hold 运行中探针（过程中发现并修复：手机选曲卡片 flex 塌陷、手机 FEVER 水印溢出、`bootChart` 重构残留） |
| `scripts/beat-duel/smoke-play.mjs`（旧曲） | 已适配新时间线（等待选曲+READY 后再开歌） | 默认旧曲完整一局（A 自动打谱、B 延迟+漏拍） |
| `scripts/beat-duel/smoke-mobile.mjs`（旧曲） | 已适配（等待开歌超时放宽） | 旧曲手机触控回归 |
| `scripts/beat-duel/smoke-rematch.mjs`（旧曲） | 已适配（+7s 时间线） | 旧曲再来一局 |
| `scripts/beat-duel/smoke-fallback.mjs`（旧曲） | 已适配（音乐起点后 0.9s 浮层） | 旧曲音频加载失败 → 重试晚切歌 / 静音继续 |

`smoke-s2` 关键数字（`smoke-s2-summary.json`）：
- A：543,053 分；准确率 100.0%；247 PERFECT；最大连击 247；FEVER 5 次；长按成功 14 / 中断 0；`holdBonus` 13,552。
- B：356,866 分；准确率 70.0%；247 GREAT；最大连击 227；FEVER 4 次；长按成功 13 / 中断 1；`holdBonus` 12,047。
- 结果层标题「阿桃 获胜」；`summary`「543,053 : 356,866」；rows 追加 4 行且格式为 `label · 阿桃 值 / 汽水 值`。
- 一局总耗时（含预卷/结算）约 91.6s；lead 的 `waitResult(115000)` 余量充足。

**旧曲回归**：`smoke-play.mjs`（新时间线，`smoke-play.log`）A 278,250（179 PERFECT / 100.0% / 最大连击 179）胜 B 128,477（159 GREAT / 20 MISS / 62.2%），0 error，92.2s 出结算；
lead 的 `E2E_GAMES=beat-duel node scripts/e2e.mjs` 13/13（旧曲默认流程 278,250、结算、回大厅），日志见 `e2e-lead-beat.log`。
`smoke-mobile.mjs` / `smoke-fallback.mjs` / `smoke-rematch.mjs` 已按新时间线适配，但收尾前未再复跑完整轮（S2 收尾复跑覆盖：单测 39/39、资产自检全过、`smoke-s2` 20/20、`smoke-mobile-s2` 9/9、lead e2e 13/13，均 0 error）。

### 8.3 截图清单（`screenshots/beat-duel-s2/`）
- 桌面：`00-pick-nosel.png`（未选）、`01-pick.png`（双方已选 Neon Pulse）、`03-ready.png`（READY 3）、`04-playing-hold.png` / `05-chorus-fever.png`（Hold + FEVER 实况）、`10-pick.png`、`11-pick-neon.png`、`12-ready.png`、`13-hold.png`、`14-fever.png`、`15-final-chorus.png`、`16-over-highlight.png`、`17-result.png`、`20-mismatch-ready.png`、`21-mismatch-playing.png`。
- 手机：`m01-pick.png`、`m02-pick-neon.png`、`m03-ready.png`、`m04-hold.png`、`m05-break.png`、`m06-fever.png`、`m07-fever-b.png`、`m08-second-hold.png`。
- 日志/汇总：`smoke-s2.log`、`smoke-s2-summary.json`、`smoke-mobile-s2.log`、`smoke-mobile-s2-summary.json`、`smoke-play.log`、`e2e-lead-beat.log`、`server-3930.log`。

## 9. 已知事项

- **音乐 0 秒 = startAt + 7s**（5s 选曲 + 2s READY）：一局比 Season 1 多 7s。lead 的 `scripts/e2e.mjs` 心跳节拍段自动打谱逻辑不用改，`songTime() > 2.4` 的等待已由 lead 改为 18000ms 并实测通过；`waitResult(115000)` 足够（实测 84.7s 桌面整局 + 预卷 ≈ 91.6s）。通用冒烟 `e2e-all-games.mjs`（等 prelude hidden + 900ms）会拍到选曲界面，可正常通过。
- 选曲窗口 5s 是照 brief「5–8 秒选曲」取的下限；如需调整，改 `server/games/beat-duel.js` / `public/js/games/beat-duel.js` 的 `PICK_MS` + `scripts/beat-duel/build_manifest.py` 的 `pickMs` 并重跑 build_manifest（客户端以 manifest 为准）。
- 旧单测通过 `pickMs:0, countdownMs:0` 保持 Season 1 完全相同的确定性时间线；真实房间走完整选曲流程。
- Hold「提前松开」= 客户端上报 `deltaMs` + 服务端到达时间双重判定（客户端提供节奏时刻，服务端校验合法性：`deltaMs < -150` 或 到达早于 `endMs-350` → BREAK）。Hold 尾段分使用**结算时当前连击**；若某次 MISS 发生在 Hold 尾段之前且服务端尚未过 MISS 宽限期（1.2s），服务端尾段分可能比本地 HUD 镜像略高/略低几个点 → 以服务端最终结果为准（`onOver` 用服务端分数覆盖 HUD）。正常无漏拍/漏拍已结算时本地与服务端一致（E2E 已验证分数逐分一致）。
- FEVER 必须主动触发；不按键/旧自动打谱不会进入 FEVER，旧曲旧公式总分不变。FEVER 期间不积攒槽、MISS/断按不扣槽；触发瞬间槽清空。
- FEVER 音频层是 8 秒内一次排程的 8 分琶音 + hat（不循环），结束后淡出；`onOver` / 切静音 / destroy 时立即停止。
- 选曲阶段若客户端音频尚未解码完成：与 Season 1 相同，在音乐起点后最多等 0.9s 从当前位置切入；仍失败则显示重试/静音继续浮层（旧曲已实测；新曲同一代码路径，解码失败同样会提示，且若只失败另一首不影响已选曲目）。**若双方选了正在加载失败的那一首**：该客户端会在音乐起点 +0.9s 显示「音乐没加载出来」，可重试/静音继续；静音继续按服务器时钟仍可完整游玩与计分。
- 两首 WAV 共 25.68 MiB，模块加载即预取、create 后一次性解码两首（约 27MB → 约 1s 内）；慢设备上若解码跨越了选曲+READY，会走「从当前位置切入」兜底。
- 选曲阶段（pick）客户端不绘制轨道，只显示选曲浮层；READY 阶段显示 HUD + 空轨道 + 3-2-1；rAF 全程运行。
- 视觉主题：两首曲共用粉/青双人霓虹主题（HUD 标题/副标题、谱面、结算显示曲目与难度）；未按曲目切换整站配色（避免超出 beat-duel 归属改全局样式）。
- `screenshots/games/` 旧 Season 1 证据未改动；Season 2 证据集中在 `screenshots/beat-duel-s2/`。
- 归属：仅改 `server/games/beat-duel.js`、`public/js/games/beat-duel.js`、`public/css/games/beat-duel.css`、`tests/beat-duel.test.js`、`public/audio/games/beat-duel/**`、`scripts/beat-duel/**`、`docs/season2/beat-duel.md` + 证据目录；未动 `game-meta/app.js/roomManager/README/index/audio.js`。元数据文案建议见 §7（需 lead 写入 `game-meta.js`）。
