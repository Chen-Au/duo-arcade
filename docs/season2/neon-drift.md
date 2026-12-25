# 霓虹漂移 NEON DRIFT · Season 2「深水夜街」升级

## 设计一句话
从「一条固定赛道跑到完」升级成 **三赛道 × 三车型 × 漂移连击氮气档 × 机关** 的夜街竞速：开局 4 秒选道选车（或让系统从两人的选择里抽），连续干净漂移把连击顶到 3 档氮气，撞墙/撞车/撞路障就断连掉档；雨夜油渍、跳台和移动路障让每条赛道都有自己的节奏。

## 保留的旧玩法与旧测试
- 60Hz 物理、3 圈 / 100 秒判定、加速带、漂移攒氮松手喷氮、撞墙/撞车、检查点防倒车涨圈、圈数/进度判定、单机自动驾驶与旧 24 项测试（`tests/neon-drift.test.js` 原样保留）。
- 默认局仍是旧「旧港环线」：`buildTrack()` 无参、无 `select` 输入、无 `startAt` 时行为与原版完全一致（新机制不消耗旧随机序列，旧测试无需改动）。
- 手机：自动油门、左右转向 + 漂移按钮、跟随镜头、小地图、`?autopilot=1` 调试自动驾驶全部保留。

## 新系统

### 1) 三条赛道 + 开局选道/选车（重玩性）
- `TRACK_DEFS`（`buildTrack(i)` / `buildTrack(id)` 可取）：
  - `0 harbor 旧港环线 HARBOR LOOP`：原赛道，宽 248（half 124），4 加速带，**无机关**（旧手感/旧测试不变）。
  - `1 rain 高架雨夜 RAIN OVERPASS`：宽 264（half 132），4 加速带，油渍 ×2 + 跳台 + 移动路障；赛道长 6058。
  - `2 tunnel 星港隧道 STARPORT TUNNEL`：窄道 half 102，4 加速带，跳台 ×2 + 油渍 + 移动路障 ×2；赛道长 5236。
- 开局 4 秒「GRID SELECT」：首次收到 `{type:'select', track?, car?, lock?}` 进入选道/选车（两车原地等待、比赛时钟暂停，4 秒倒计时）；双方都锁定或到点即开赛：
  - 赛道：两人选同一条就用它；不同则由 `ctx.rng` 二选一（`grid-close.by='random'`）；只一人选则采用；都没选随机。
  - 车型：各选各的；`疾风 VORTEX`（基准，全 1.0）/ `夜刃 NIGHTBLADE`（攒氮 ×1.25、漂移转向 ×1.08、极速 ×0.97）/ `雷暴 THUNDER`（加速 ×1.14、氮气 ×1.16、极速 ×0.99、攒氮 ×0.95）。
  - 选道窗口：`elapsed ≤ 900ms` 且未收到驾驶输入才允许进入；窗口外/旧客户端不发 `select` → 不进入选道、立刻起跑（旧测试/旧客户端兼容）。
  - 选道期间任何驾驶输入会立刻结束选道（`reason:'drive-input'`），防卡死。
  - 事件：`grid-open / grid-pick / grid-close`；快照：`grid`、`tracks`、`carTypes`。
- 每条赛道有独立名称/难度/主题色（`track.theme`），客户端按主题切换色调、雨夜雨丝、隧道金色灯光。
- `ctx.rng` 只在“分歧抽签/随机赛道/都没选”时调用；选道/锁定本身不消耗 rng。

### 2) 漂移连击与 3 档氮气
- 每次干净漂移结束（本次漂移积攒 ≥0.08 能量）计 1 连击，`maxCombo` 记录最高；连击 0–1 → Ⅰ档，2–3 → Ⅱ档，4+ → Ⅲ档。
- 氮气持续时间 = (380ms + 900ms × 能量) × 车型氮气倍率 × (1 + 16% × (档位−1))；`nitro` 事件带 `gear` / `ms`。
- 撞墙（明显撞击）、撞车、撞路障 → 连击清零、氮气回到 Ⅰ档（`combo-break` 事件，带 `reason: 'wall' | 'car' | 'barrier'`）。
- 擦墙不撞：漂移时离护栏 < 34px 视为贴边，攒氮 ×1.28（`wallRideMs` 记录）；超过 200ms 额外 +18 漂移分。
- 漂移分数：每次干净漂移 = 30 + 能量×140 + (连击−1)×8 + 贴边奖励；结算/快照均带 `driftScore`。
- 事件补充：`combo {by,combo,gear,score}`、`gear {by,gear,combo}`。

### 3) 机关（仅新赛道）
- `OIL 油渍`：压中后 0.9 秒抓地 ×0.24、攒氮 ×0.5、极速 ×0.95；不直接断连（事件 `oil`，冷却 1.5s）。
- `RAMP 跳台`：压中后腾空 0.65 秒（无视护栏掉速与撞车）并附带 0.7 秒提速（事件 `ramp`，冷却 1.6s）。
- `BARRIER 移动路障`：沿赛道横向 `lat + amp·sin(phase + t·osc)` 往返；撞上掉速弹开、清连击（事件 `barrier-hit`，冷却 0.52s）。
- 机关全部由服务器权威判定；快照 `track.hazards` 下发（静态油/跳台带 x,y,r,a；路障带 s,lat,amp,o,ph,r，客户端按同一公式重算位置）。

### 4) 更强结算与评价
- 结算 rows 固定 8 行（兼容旧测试与 App 结算布局）：
  `完成圈数 / 最快圈速 / 漂移次数 / 最大连击 / 漂移分数 / 氮气使用 / 最高速度 / 评价`。
- 评价 S/A/B/C（0–100）：`进度×60 + 完赛 10 + 漂移分/60 + 最大连击×2 + 氮气次数×0.8 − 撞墙×2.5 − 撞车×1.5 − 路障×2`；≤88 S、≤72 A、≤55 B，其余 C。
- `stats` 额外字段：`trackId/trackName`、`carIds`、`laps`、`progress`、`bestLaps`、`lapTimes`、`combos`、`driftScores`、`gears`、`nitroGears`、`grades`、`gradeValues`、`mvp`、`ramps/oils/barrierHits`、`durationMs/raceMs/timedOut/finishMs` 等（旧字段 `drifts/nitros/pads/walls/carHits/maxSpeeds` 保留）。
- `summary` 保持旧格式 `"3 : 0"`；`mvp` = 胜者（平局时取评价更高者）。
- 快照 `players` 新增：`combo / gear / driftScore / car / air / oil`；原有字段不变。

## 操作
- 桌面：`W/↑` 油门、`S/↓` 刹车、`A D/← →` 转向、`Shift/空格` 漂移。
- 选道界面（桌面）：`A/D` 或 `←/→` 切赛道，`W/S` 或 `↑/↓` 切车型，`Space/Enter` 锁定；也可直接点击赛道卡/车型卡与「锁定出发」。
- 手机：自动油门；左右按钮 + 漂移按钮；选道界面点选卡片 + 大按钮锁定；跟车镜头 + 小地图保留；HUD 在双方面板下新增「连击 ×N · 氮气 档位」小胶囊（腾空/打滑时追加状态）。
- `?autopilot=1` 保留；可加 `&track=0..2&car=0..2` 指定自动驾驶的选道/选车（E2E 用；普通玩家用界面/键盘）。

## 测试与 E2E 证据
- 单元测试：`node --test tests/neon-drift.test.js` → **35/35 通过**（旧 24 项未改动 + 新增 11 项：三赛道几何/发车/机关在路面内、选道与锁定/时钟暂停/旧路径、超时与随机裁决、驾驶输入结束选道、车型差异、连击与 3 档氮气、断连/擦墙/油渍不断连、油/跳台/路障、8 行新结算、三条赛道真实跑完、快照隔离与旧路径零 rng）。
- 真实两标签 E2E：`node screenshots/neon-s2/e2e-drift.mjs` → **46/46 通过**（脚本内起独立服务器，Playwright + Edge；证据见 `screenshots/neon-s2/drift-e2e-summary.json`）：
  - 场景 1（高架雨夜）：桌面自动驾驶（夜刃）vs 手机手动点选（高架雨夜 + 雷暴）→ 双方锁定开赛；手机自动油门（未按键也持续发 `throttle:1`）；A 3 圈夺冠（3 : 0），游戏进行 59.4s；触发 `grid-open/grid-pick/grid-close/ramp/oil/barrier-hit/combo/gear/nitro/lap/finish`；结算 8 行含最大连击/漂移分数/氮气使用/评价，A 最大连击 3、漂移分 874、S 级，机关计数 ramps=3 / oils=6 / barriers=4。
  - 场景 2（星港隧道）：双方自动驾驶（雷暴 vs 夜刃）→ `track.id=tunnel / half=102`，5 个机关；连击/氮气/跳台/油渍/路障均触发。
  - 截图：`drift-01-grid-desktop.png`、`drift-02-grid-mobile.png`、`drift-03-grid-picked-mobile.png`、`drift-04-race-rain-desktop.png`、`drift-05-race-rain-mobile.png`、`drift-06-result-desktop.png`、`drift-07-result-mobile.png`、`drift-08-race-tunnel-desktop.png`、`drift-09-race-tunnel-mobile.png`。
- 选道键盘 E2E：`node screenshots/neon-s2/e2e-drift-keys.mjs` → **7/7 通过**（A 桌面不发 select/不启用自动驾驶：`D` 切到 1 号赛道、`S`×2 切到 2 号车型、`Enter` 锁定；B 手机自动驾驶预选 1 号赛道 + 2 号车型；结果 `grid-close` track=1、cars=[2,2]、快照 `track.id=rain`；`select` 发送序列 0/0 → 1/0 → 1/1 → 1/2 → 1/2L）。证据：`drift-10-grid-keyboard-desktop.png`、`drift-e2e-keys-summary.json`。
- 选道鲁棒性修复（收尾时补）：真实 App 在首帧快照到达前会发一帧全 0 的 `input`（中性油门），之前会被服务器当作“已开始驾驶”而错过选道（概率性）；现在客户端在首帧前不发输入，且服务器只把油门/刹车/转向/漂移的非中性输入计为“开始驾驶”，选道在慢标签页/旧客户端混跑时也稳定。

## 已知事项 / 备注
- App 结算浮层只显示「游戏名 + summary + rows」，不直接显示赛道名；赛道名在开赛 GO 横幅、选道浮层与 `stats.trackName`（供后续 UI 使用）里。
- 选道期间服务端 `go` 事件仍会在首 tick 发出（保持旧协议），客户端在选道/等待中忽略它，以 `grid-close` 作为发车信号；旧客户端不发 `select` 不受影响。
- 快捷键选道在焦点位于输入框时不拦截；棋盘遮挡/触摸按钮在选道时隐藏。
- 旧 24 项测试不发送 `select`：`grid` 永远不激活、`rng` 零调用、`go` 只发一次、默认赛道/车型保持旧物理。
- 移动端手动不操作时只会直行撞墙（正常）；E2E 中 B 故意不驾驶以验证 A 的完整 3 圈。

## 建议写入 `public/js/game-meta.js` 的元数据（交给 lead 落盘；不改共享文件）
- `tagline`: `三条赛道、三种车型，漂移连击顶到Ⅲ档氮气；油渍、跳台与移动路障等你来踩。`
- `description`: `开局 4 秒选道选车：旧港环线、高架雨夜、星港隧道三选一，疾风 / 夜刃 / 雷暴三车任选。连续干净漂移把连击顶到 3 档氮气，撞墙、撞车、撞路障就断连掉档；油渍、跳台、移动路障让新赛道各有脾气。3 圈定胜负，100 秒到点比圈数与进度。`
- `tags`: `['1V1', '实时赛车', '三赛道三车型', '漂移连击']`
- `meta`: `3 圈 / 100 秒 / 3 赛道 × 3 车型`
- `controlDesktop`: `W/↑ 油门 · S/↓ 刹车 · A D/← → 转向 · Shift/空格 漂移 · 选道：A D 选赛道、W S 选车型、空格锁定`
- `controlMobile`: `自动油门 · 左右转向 · 漂移按钮 · 选道时点选卡片并「锁定出发」`
- `rules`（建议 5 条）：
  1. `两人各驾一辆车同时起跑，先跑完 3 圈者胜；100 秒无人冲线则按完成圈数与赛道进度判定。`
  2. `开局 4 秒选道选车：两人选同一条赛道就用它，不同则系统抽签；都锁定或倒计时结束发车。`
  3. `按住漂移并转向攒氮，松手释放；连续 4 次干净漂移把氮气顶到Ⅲ档，撞墙/撞车/撞路障会断连掉回Ⅰ档。`
  4. `高架雨夜与星港隧道有油渍（打滑、攒氮减半）、跳台（腾空免撞车 + 提速）和移动路障（撞上掉速断连）；旧港环线保持纯粹。`
  5. `结算 8 行：完成圈数、最快圈速、漂移次数、最大连击、漂移分数、氮气使用、最高速度、评价。`
- `title/en/genre/genreEn/zone/long/save/accent/accent2/cover/music/no` 均保持旧值。

## 文件
- `server/games/neon-drift.js`、`public/js/games/neon-drift.js`、`public/css/games/neon-drift.css`、`tests/neon-drift.test.js`
- `docs/season2/neon-drift.md`（本文件）
- E2E/截图：`screenshots/neon-s2/e2e-drift.mjs`、`screenshots/neon-s2/e2e-drift-keys.mjs`、`screenshots/neon-s2/drift-*.png`、`screenshots/neon-s2/drift-e2e-summary.json`、`screenshots/neon-s2/drift-e2e-keys-summary.json`
