# 霓虹冰球 NEON RINK · Season 2「深水夜街」升级

## 设计一句话
从「拖球拍打弹球」升级成 **有能量、有爆发、有场地变数** 的冰球对决：攒满超载条按 Space / 手机按钮开 3.6 秒个人超载；两种新道具（分裂球 / 冻结）改变球路；每场随机一个场地事件（急流带 / 大球门 / 紧缩门 / 道具雨），让同一张冰场每局都不一样。

## 保留的旧玩法
- 60Hz 服务器权威、世界 1600×900、球拍半场限制、先到 7 球 / 90 秒、平局金球、死球重开（`dead-puck`）。
- 旧 5 种道具：WIDE / MAGNET / SHIELD / TURBO / DOUBLE（数值与旧测试行为不变）。
- 手机竖屏旋转球场（P1 守下 / P2 守上）、鼠标/触控拖动、W/S 与 ↑/↓ 键盘、旧 42 项单测全部保留通过。
- 旧事件协议不变：`kickoff / serve / paddle-hit / wall-hit / post-hit / goal / powerup-spawn / powerup / powerup-end / powerup-expire / shield-hit / turbo-hit / sudden-death / final-ten / dead-puck`；新增事件只有 `overdrive-start` / `overdrive-end`（旧测试的自动对局不会触发）。

## 新系统

### 1) 超载能量 OVERDRIVE（资源 + 爆发）
- 能量 0–100：击拍 +5、进球 +18、失球 +8、护盾拦截 +14、拾取道具 +6；超载持续期间不再积攒；超载结束后可重新积能并再次触发。
- 满 100 后按 `Space / Enter`（手机：右下角出现可点的「⚡ 超载」按钮；桌面右下角也会出现）触发 **3.6 秒个人超载**，能量清零：
  - 球拍半径 ×1.22（与 WIDE 叠乘，例如 WIDE+超载 = 58×1.62×1.22 ≈ 115）；移速 ×1.15；
  - 击球更强：反弹恢复 ×1.0（普通 0.95）；击球后球速 = max(原球速×1.25, 原球速+280)（上限仍 2200）；传递系数 ×0.34；最小弹出 330。
  - 超载中进球单独记入 `overdriveGoals`；球拍周围有金色电弧/虚线环，击球有 OVERDRIVE! 飘字与金色爆闪。
- HUD：双方比分下方各一条能量条（百分比 + 满槽金色 READY 提示；超载中显示 `OVERDRIVE x.xs`）；自己满能量时出现按钮（`.nr__od.is-ready`，超载中 `.is-active` 显示「超载中」）。
- 事件：`overdrive-start {slot,ms,x,y}`、`overdrive-end {slot,reason:'expired'}`；快照新增 `energy:[e0,e1]`、`od:[ms0,ms1]`。

### 2) 新道具（2 种，追加在旧池末尾，旧 rng 序列 / 旧测试不被扰动）
- `SPLIT 分裂球`：拾取后立刻从本方半场中线附近射出 2 颗额外光球（x≈中圈±70、y≈中线±40；5 秒存在；vx=±900、vy=±40；可被墙/球拍反弹，可被对手球拍挡下；进门算持有者得分并清空所有分裂球；可触发 DOUBLE 双倍；最多同时 4 颗；不消耗主冰球）。
- `FREEZE 冻结`：冻结对手球拍 2.2 秒（对手拖动/键盘目标保留但不移动；拍子原地冻结并覆冰壳+霜花；再次拾取刷新时长不叠加）；HUD 显示在对手一侧（雪花图标 + 倒计时）。
- 客户端：POWER_META / 矢量图标新增 split / freeze；分裂球独立绘制（团队色描边小光球）；冻结球拍冰壳；拾取音色扩展。

### 3) 每场随机场地事件 / 场地主题
- 用 `startAt` 做种子（`hash(startAt)`，**不消耗 `ctx.rng`**，不改变旧测试的随机序列；`startAt=0`/缺省时回退 `classic`；`ctx.arenaEvent` 可强制指定，供测试/调试）四选一，每场不同：
  - `rush 急流带`：两侧半场各一条竖向急流带（x∈[240,440] 与 [1160,1360]；`arena.event.zones` 下发），冰球在带内摩擦 0.02（普通 0.17）并被沿运动方向 +420 加速，几乎不减速。
  - `bigGoal 大球门`：门洞半高 120→160（goalTop/Bottom=290/610），门柱/墙/护盾/判定全部跟随。
  - `tinyGoal 紧缩门`：门洞半高 120→92（goalTop/Bottom=358/542），门柱/墙/护盾/判定全部跟随。
  - `powerRush 道具雨`：首个道具 2.2s 刷新，之后每 3.6–5.6s 一个（普通 5.0–7.0s）。
- 快照 `arena.event` 带 `{id,cn,en,desc[,zones]}`；`arena.goalTop/goalBottom` 动态反映门洞。客户端：
  - 开局 2.25s「FIELD EVENT · 本场事件」播报（中文名 + 英文 + 说明）；
  - 计时器下方常驻小标签 `EVENT · 紧缩门`；
  - 急流带发光箭头带；动态门洞（缓存重建）；HUD 能量条/超载按钮；分裂球/冻结/超载特效；结算「分裂球得分 / SPLIT SHOT」标记。

### 4) 重玩性与更强结算
- 每场随机场地事件 × 7 种道具 × 超载时机 = 每局路径不同；`startAt` 种子让同一房连续开黑不重样（实测连续两局都可能抽到同一事件，属于随机正常现象）。
- 结算 rows（旧 5 行保留）：进球 / 击球 / 最猛一击 / 道具 / 护盾拦截 / **超载**（次数）/ **MVP**（`★ MVP` 或 `—`）。
- MVP 贡献值 = 进球×10 + 击球×0.5 + 道具×3 + 超载×4 + 超载进球×3 + 拦截×5；同分给胜者，平局/无胜者时按贡献高者。
- `stats` 新增：`score`、`hits`、`powerups`、`blocks`、`maxHit`、`overdrives`、`overdriveGoals`、`energyEarned`、`mvp`、`arenaEvent`、`goals`、`durationMs`、`matchMs`；`summary` 格式（`"7 : 0 · 先到 7 球"` 等）保持不变。

## 操作
- 桌面：鼠标移动/拖动球拍；`W/S` 或 `↑/↓` 备用；`Space / Enter` 随时触发超载（满槽才发包；会 `preventDefault`，避免焦点残留在隐藏按钮上误触；输入框/可编辑区域放行）。也可点右下角「⚡ 超载」按钮。
- 手机：按住拖动本方球拍；能量满时右下角出现「⚡ 超载」大按钮可点；竖屏上下半场；提示「建议横屏更爽」；按钮在触屏设备上隐藏 Space 提示。
- 选道/场地事件纯展示，不改变操作。

## 测试与 E2E 证据
- 单元测试：`node --test tests/neon-rink.test.js` → **51/51 通过**（旧 42 项未改动 + 新增 9 项：超载/能量、分裂球、冻结、场地事件种子与不耗 rng、bigGoal/tinyGoal 判定与护盾、rush、powerRush、Season 2 结算、新事件协议兼容）。快照大小：classic 633B / rush 660B / bigGoal 633B / tinyGoal 635B / powerRush 638B（均 < 2KB）。
- 真实两标签 E2E：`node screenshots/neon-s2/e2e-rink.mjs` → **25/25 通过**（脚本内起独立服务器，Playwright + Edge；A 桌面鼠标机器人 + Space，B 手机竖屏触摸把 P2 球拍挪到边路；证据见 `screenshots/neon-s2/rink-e2e-summary.json`、`rink-result.json`）：
  - 本局场地事件 `tinyGoal 紧缩门`（门洞 358..542，快照同步）；开局播报/常驻标签截图可见。
  - 超载：P1 能量攒满（按钮 `.nr__od.is-ready` 出现）→ 按 Space → `overdrive-start`，`od=3467`、球拍半径 58→71、约 3.6s 后 `overdrive-end`；结算 `overdrives=[1,0]`、超载行 `小霓 1 / 阿电 0`。
  - 道具：本局拾取 shield×4、freeze×2、turbo×2（新道具 FREEZE 在真实对局触发并生效；SPLIT 未在本局抽到，单元测试覆盖）。
  - 旧流程：发球/击球/球门/死球/发球方向等正常；P1 以 **7 : 0** 先到 7 球获胜（用时 69.9s）；结算 7 行 = 进球/击球/最猛一击/道具/护盾拦截/超载/MVP；DOM 结算显示「超载」「MVP」。
  - 手机：竖屏旋转正常；触摸后 P2 球拍移到边路（y=750）并持续发 `move`；桌面持续发 `move` + `overdrive` 输入。
  - 截图：`rink-01-intro-desktop.png`、`rink-02-intro-mobile.png`、`rink-03-energy-ready-desktop.png`、`rink-04-overdrive-desktop.png`、`rink-05-race-desktop.png`、`rink-06-race-mobile.png`、`rink-07-result-desktop.png`、`rink-08-result-mobile.png`。

## 已知事项 / 备注
- 能量条右侧的 READY 文字在窄桌面宽度下会退化为「⚡」，同时右下角按钮与 HUD 计时下方有提示；手机端主要靠按钮。
- 手机竖屏时开场「本场事件」播报位于上半场，会短暂盖住 P2 球拍/“YOU”标记约 2 秒（纯展示，不影响判定）。
- 分裂球与主冰球同帧进门按服务器子步顺序结算；分裂球被对手球拍挡下会正常反弹，不会凭空消失。
- 本局 E2E 只抽到 freeze，未抽到 split；split 的生成/进门/过期/自有门不送分/被挡/上限由单测覆盖。
- 旧测试不发送 `{type:'overdrive'}`，因此旧事件白名单内不会出现新事件类型；`ctx.arenaEvent` 与 `startAt=0` 行为已测。

## 建议写入 `public/js/game-meta.js` 的元数据（交给 lead 落盘；不改共享文件）
- `tagline`: `攒满能量开超载，分裂球与冻结改写战局；每场还有一个随机场地事件。`
- `description`: `拖动球拍把燃烧的光球打进对方球门。击拍、进球攒能量，满 100 按 Space 或点「⚡ 超载」开 3.6 秒个人强化；分裂球、冻结等 7 种道具，加上每场随机的急流带 / 大球门 / 紧缩门 / 道具雨，让同一张冰场局局不同。先到 7 球或 90 秒领先者胜，平局进入金球加时。`
- `tags`: `['1V1', '实时物理', '超载爆发', '随机场地']`
- `meta`: `90 秒 / 先到 7 球 / 超载 + 场地事件`
- `controlDesktop`: `鼠标拖动球拍 · W/S 或 ↑/↓ 备用 · 能量满按 Space/Enter 或点「⚡ 超载」`
- `controlMobile`: `拖动本方球拍 · 能量满点右下角「⚡ 超载」· 建议横屏`
- `rules`（建议 5 条）：
  1. `P1 守左门，P2 守右门，球拍只能在本方半场移动。`
  2. `击拍 +5、进球 +18、失球 +8、护盾拦截 +14、拾取道具 +6 攒能量；满 100 按 Space/Enter 或点「⚡ 超载」开 3.6 秒超载：球拍更大、移速与击球更强，期间不再积能。`
  3. `7 种道具：大拍、磁力、护盾、涡轮、双倍、分裂球（向对方门射两颗光球）、冻结（对手球拍定住 2.2 秒）。`
  4. `每场随机场地事件：急流带（带内冰球加速）、大球门、紧缩门、道具雨（道具刷新更快），开局与计时器下方会提示。`
  5. `先到 7 分或 90 秒结束领先者胜；平局进入金球加时；结算新增「超载」与「MVP」两行。`
- `title/en/genre/genreEn/zone/long/save/accent/accent2/cover/music/no` 均保持旧值。

## 文件
- `server/games/neon-rink.js`、`public/js/games/neon-rink.js`、`public/css/games/neon-rink.css`、`tests/neon-rink.test.js`
- `docs/season2/neon-rink.md`（本文件）
- E2E/截图：`screenshots/neon-s2/e2e-rink.mjs`、`screenshots/neon-s2/rink-*.png`、`screenshots/neon-s2/rink-e2e-summary.json`、`rink-result.json`
