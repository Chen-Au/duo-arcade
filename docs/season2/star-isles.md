# 星屿奇旅 STAR ISLES · Season 2「深水夜街」设计清单

> owner：coop-dev ｜ 归属：`server/games/star-isles.js`、`public/js/games/star-isles.js`、`public/css/games/star-isles.css`、`tests/star-isles.test.js`、`public/art/games/star-isles/**`、`docs/season2/star-isles.md`
> 旧六岛、旧存档、旧流程、旧 28 项单测保持原样通过；新内容全部「加法式」叠加。

## 1. 一句话

在原来的六岛并肩探险之上，加一条**可随时从存档菜单直接进入的终章试炼「星链天穹」**：两人靠「星链」保持靠近才能过链桥、才能启动并完成守护者试炼；P1 星灵冲刺、P2 星灵护盾两个带冷却的主动技能让老六岛也多了操作上限；每座岛藏有星图碎片，按探索度给出 1–3 星评价，构成重玩动力。

## 2. 新系统清单

| 系统 | 说明 | 服务端权威 |
|---|---|---|
| **星链** | 两人距离 ≤ 3.0 格自动连成星链。① 星链桥 `C` 只在星链亮着时可走（走近/走散实时生效）；② 星链同频时星灵技能冷却加速 25%；③ 守护者试炼期间必须保持星链不断。 | 距离、`C` 格可通行性、链状态事件 `chain` 全在服务端计算 |
| **星灵技能** | P1「星灵·流光冲刺」：沿最后移动方向冲刺约 2.5 格，可越过熔火/暗潮等危险格（撞墙即停），冷却 6 秒。P2「星灵·辉光护盾」：4 秒护盾，护住自己和 2.0 格内的搭档，危险格不触发，冷却 9 秒。桌面按 `Shift / F`，手机点右下技能键；`{type:'skill'}` 输入。 | 冲刺位移、冷却、护盾判定、危险豁免全部服务端 |
| **守护者试炼** | 终章岛「星链天穹」：P1/P2 分别站上 `u` / `v` 试炼印记（且在星链内）启动试炼；16 秒内两人一起（都进入 1.3 格）依次点亮三枚星辉；走散、超时即失败，需离开印记重新踩下再试。完成后试炼之门 `H` 锁存打开，才能到天穹尽头点信标。 | 试炼状态机、节点判定、失败/重试、门锁存与存档 |
| **隐藏星图碎片** | 旧六岛各 1 枚（藏在角落/需要绕路），终章岛 2 枚（1 枚在熔火口袋后，需要 P1 冲刺或 P2 护盾；1 枚在右侧尽头）。计入探索度，拾取即自动存档。 | 坐标来自 `worlds.json` 的 `shards` 字段，服务端校验与拾取 |
| **星级评价** | 每座岛（含终章）按探索度给 1–3 星：通关 1★；探索度 ≥ 70% 2★；星屑 + 记忆 + 星图碎片全收集 3★。旧六岛最佳星级累计为 `★ n/18`，终章单独记录最佳星级；结算 notes、存档槽 detail、HUD 均有展示。 | 评价在点亮信标时由服务端计算并写盘 |
| **终章试炼入口** | 存档菜单底部（我们自己的面板，注入 save-menu footer）新增「终章试炼 · 星链天穹」：可选存档位 1/2/3 直接进入；空槽会自动建一份新档。`{type:'trial:enter', slot}`。旧「继续旅程」读档行为完全不变。 | 菜单态校验；写入/读取同一份存档 |

## 3. 旧档兼容

- `SAVE_VERSION` 1 → 2；读取 v1 存档时 `shards / ratings / trial` 缺失字段补默认（空碎片、0 星、试炼未通关）。
- 旧字段 `island / cleared / finished / replay / star / memo / gates / totals / playMs` 语义与格式不变；旧测试对槽位标题、副标题（`星屑 x/y · 记忆 a/b`）、`星屿全通`、`六座信标全部点亮`、`六岛终章` 的断言全部保留。
- 旧档读完六岛（`finished:true`）仍进入「重温终章」；终章试炼通过菜单入口或结算后的提示进入，不破坏六岛记录。
- 试炼存档与主线进度互不覆盖：试炼中写盘只更新 `trial / shards / ratings`，主线字段原样保留。

## 4. 资源与文案

- `public/art/games/star-isles/worlds.json`：旧六岛追加 `shards` 坐标；新增 `finale` 对象（第 7 座「星链天穹」30×17 地图、配色、文案、`trial` 配置、`shards`）。
- 客户端读取同一份 JSON（`islands` + `finale`），无需新增服务器接口。
- 音效复用 `audio.sfx` 预设（`whoosh / powerup / perfect / combo / spawn / alarm / ui-*`）；背景乐仍为 `hub`。

## 5. 操作

| 场景 | 桌面 | 手机 |
|---|---|---|
| 移动 / 互动 | `WASD / 方向键`、`E / 空格`（同旧） | 左摇杆、右下「互动」（同旧） |
| 星灵技能 | `Shift` 或 `F`（P1 冲刺 / P2 护盾） | 右下「星灵」按钮（带冷却环） |
| 终章试炼 | 存档菜单底部选择存档位进入 | 同左，卡片底部滚动可见 |

## 6. 验收结果（最终）

### 6.1 运行命令与结果

| 项目 | 命令 | 结果 |
|---|---|---|
| 单元测试（星屿） | `node --test tests/star-isles.test.js` | **37/37 通过**（旧 28 项原样保留 + Season 2 新增 9 项） |
| 单元测试（双侠） | `node --test tests/neon-duo.test.js` | **33/33 通过**（旧 24 项原样保留，含真输入 bot 逐关通关 + Season 2 新增 9 项） |
| 双浏览器 E2E（新内容） | 服务端 `PORT=3960 DUO_SAVE_FILE=test-results/season2/saves-e2e.json node server/index.js`；`E2E_BASE=http://127.0.0.1:3960 node test-results/season2/e2e-new.mjs` | **39/39 检查通过**，0 console error / 0 pageerror，23 张截图；日志 `test-results/season2/e2e-new.log`、报告 `e2e-new-report.json` |
| 双浏览器 E2E（旧档兼容） | 先 `node test-results/season2/seed-old-saves.mjs`（生成 v1 旧档），服务端 `PORT=3961 DUO_SAVE_FILE=test-results/season2/saves-old.json`；`E2E_BASE=http://127.0.0.1:3961 node test-results/season2/e2e-old.mjs` | **13/13 检查通过**，0 错误，5 张截图；日志 `e2e-old.log` |
| 手机竖屏 smoke（390×844） | `E2E_BASE=http://127.0.0.1:3960 node test-results/season2/e2e-mobile.mjs` | **8/8 检查通过**，0 错误，5 张截图；日志 `e2e-mobile.log` |

> 所有测试/演示存档都在 `test-results/season2/*.json`，没有写入正式 `server/data_local/saves.json`。E2E 使用独立端口 3960 / 3961（3940 起被其它会话占用时自动避开），未触碰 3888 与别人服务；结束时已关闭本次启动的测试服务。

### 6.2 E2E 覆盖（真实双浏览器、真实 socket 输入）

**新内容（e2e-new，39 项）**

- 星屿：A/B 两页真实开房 → 选择星屿 → 存档菜单底部出现 **Season 2 终章试炼入口**（3 个存档位按钮）→ 点 1 号位进入第 7 座「星链天穹」（空槽自动建档）→ 开场卡/最终岛 HUD 正确。
  - 桌面键 `Shift`（P1 星灵冲刺，进入 6s 冷却）、`F`（P2 星灵护盾，4s 生效）→ 状态断言通过。
  - 真实移动走到西桥头 → 两人靠近成链 → 同步走过 **星链桥**（`C`）→ 中段。
  - 一起站上 `u` / `v` 印记 → `trial.active` → 一起依次点亮三枚星辉（`trial.node` 0→1→2）→ `trial.done` + 试炼之门 `H` 打开。（守护者试炼窗口 16 秒）
  - 穿门 → 天穹信标 → 两页各互动一次 → App 合作结算标题 **「星链天穹 · 终章试炼完成」**，notes 含 星屑/记忆/星图碎片/试炼用时/评价（★☆☆，本次未收隐藏碎片）/最佳评价。
  - 读 `saves-e2e.json`：`trial.done === true`，主线字段保持新档初始（island 0 / cleared 0 / finished false）；`ratings(6)`、`trial`、`shards` 等新字段齐全。
  - 「继续旅程」回存档菜单：入口显示「已通关 ★☆☆」。
- 双侠：A/B 两页 `?test=1`（每页 Act 2 bot 只驱动自己的 slot，仍走正常 `move/jump/boost/dash` 输入）→ 存档菜单出现 **第二幕入口** → 点 1 号位进入 **第 7 关 · 霓虹夜市**（空槽自动建档；槽位显示「第二幕 · 第 7 关 · 霓虹夜市」）。
  - 自动战斗通关（约 16s）：合体冲刺撞碎路障、击破巡逻机兵/浮游蜂/炮台；结算标题 **「第 7 关 · 霓虹夜市 完成」**，notes 含 徽章/用时/**评价 S**/隐藏徽章/最佳用时。
  - 读盘：`act2.stage=1, cleared=1, active=true`，第 1 幕字段与旧 12 位徽章未动；菜单槽位「第二幕 · 第 8 关 · 天穹之眼」。
  - 「继续旅程」→ 读档进入 **终章 · 天穹之眼**：Boss 6 血战斗 + 弹幕 + 两道路障（约 32s）；结算标题 **「终章 · 天穹之眼 完成」**，notes 含 **第二幕全通**、评价、第二幕总用时、最佳用时。
  - 读盘：`act2.allClear=true, cleared=2, active=false`、`bestMs[7]>0`，第 1 幕字段仍为初始；两幕关系：第一幕未通时槽位回到「第 1 关 · 霓虹码头」，detail 注明「第二幕已全通」。
  - 再点「继续旅程」回到第一幕第 1 关，旧 autoplay bot 仍正常工作（**旧六关流程未被破坏**）。

**旧档兼容（e2e-old，13 项）**

- 预置 **Season 1 格式（v1，无新字段）** 存档：星屿槽 1（第 3 座中途、星屑 2/10、记忆 1/3）与槽 2（六岛全通）、双侠槽 1（第 3 关、检查点 2、2 枚徽章、旧计时）。
- 星屿：菜单槽位标题/副标题/detail 与原版逐字一致（「第 3 座 · 镜湖星桥」「星屑 2/10 · 记忆 1/3」「星屿全通」）；全通档 detail 提示 **终章试炼待挑战**；旧档也能看到 Season 2 入口（待挑战/新档进入）。继续旅程 → 第 3 座镜湖星桥，旧星屑/记忆正确恢复，新字段自动补默认（星图 0/1、星链 radius 3、技能 2 个）。
- 双侠：菜单槽位逐字保持（「第 3 关 · 逆风信号塔」「霓虹徽章 2/12 · 已通过 2/6 关」「自动存档 · 检查点 2/5」）；继续旅程 → 第 3 关检查点 2，旧计时 6.0s+ / 总 90s+ / 徽章 2/12 恢复；新字段补默认（合体冲刺就绪、无敌人、隐藏 0/8、boss null）。
- 从旧档直接点第二幕入口：进入第 7 关并写盘，旧六关字段（stage=2、checkpoint=1、12 位徽章、stageMs=6000、totalMs=90000）全部保持，`act2.active=true`。

**手机竖屏（e2e-mobile，8 项）**

- 390×844 手机页面 + 桌面搭档：星屿菜单无横向滚动、终章试炼入口可见可点（滚到卡片底部）→ 进入星链天穹 → 触控「星灵」按钮显示 → 点按触发冲刺并进入冷却；截图 `mobile-01..03`。
- 手机进入双侠第二幕第 7 关：无横向滚动、第二幕入口可点、触控按钮（移动/跳跃/搭桥/冲刺）全部出现，配对桌面 autoplay 通关中；截图 `mobile-04..05`。

### 6.3 截图

- 精选截图：`docs/screenshots/season2/`（18 张：入口、开场、星链桥、试炼启动/点灯/通过、结算、夜市战斗、Boss 战、旧档菜单、手机竖屏）。
- 全部 E2E 截图（33 张）与日志/报告 JSON：`test-results/season2/`。
- 关键图：`docs/screenshots/season2/star-04-chain-bridge.png`（星链桥 + 织星兽 + 试炼面板）、`star-06-trial-node.png`、`neon-05-stage8-boss.png`（天穹巨像 Boss 战）、`mobile-05-neon-act2.png`（手机触控）。

### 6.4 新增/改动文件

- `server/games/star-isles.js`（v2 存档、终章岛解析、星链/技能/试炼/碎片/评价、trial:enter；旧六岛逻辑与导出保持）
- `public/js/games/star-isles.js`（终章岛渲染 + HUD + 技能输入 + 试炼面板 + 菜单入口；hook 增加 `skill()/trialEnter(slot)` 与只读 state 字段）
- `public/css/games/star-isles.css`（S2 样式：星链/技能按钮/试炼面板/入口/星级）
- `public/art/games/star-isles/worlds.json`（旧六岛追加 `shards`；新增 `finale` 终章岛与 `trial` 配置，试炼窗口 16 秒）
- `tests/star-isles.test.js`（保留旧 28 项，追加 9 项；不写正式存档）
- `public/js/games/neon-duo.js`、`public/css/games/neon-duo.css`（第二幕主题/敌人/Boss/连携/隐藏/评价渲染、搭桥+冲刺键与触控按钮、菜单入口、Act 2 自动通关 bot 仅 `?test=1`；hook 增加 `send(payload)/act2Enter(slot)` 与只读 state 字段）
- `server/games/neon-duo.js`（第二幕 2 关、敌人/弹幕/Boss/路障/合体冲刺/借力跳/隐藏徽章/评价/act2 存档、act2:enter；旧六关与旧存档逻辑保持）
- `tests/neon-duo.test.js`（保留旧 24 项，追加 9 项，含真输入 pilot 通关 7→8）
- 证据与脚本：`test-results/season2/`（`e2e-new.mjs`、`e2e-old.mjs`、`e2e-mobile.mjs`、`seed-old-saves.mjs`、`_act2-pilot.mjs`、日志、报告、截图、临时存档）

### 6.5 game-meta 建议（交给 lead 统一写入）

- 星屿奇旅：`title` 保持；`tagline` 建议「六座星屿之后，还有一座只属于两个人的终章试炼。」；`description` 可补一句「Season 2：终章试炼『星链天穹』——星链桥、星灵冲刺/护盾、守护者试炼、隐藏星图碎片与 1–3 星探索评价」；`tags` 增加「星链」「守护者试炼」「星级评价」「隐藏收集」；`meta` 可改为「7 座星屿 · 2 个新机关 · 星级评价」；`rules` 追加 S2 规则：星链 3 格；Shift/F 星灵技能（P1 冲刺 6s / P2 护盾 9s）；u/v 印记启动试炼，16 秒内一起点亮 3 枚星辉；星图碎片计入探索度（1★通关 / 2★≥70% / 3★全收集）；菜单底部「终章试炼」入口。`controlDesktop` 追加「Shift / F 星灵技能」；`controlMobile` 追加「右下星灵按钮」。
- 霓虹双侠：`tagline` 建议「夜市有敌人，天穹有巨像——但你们有彼此。」；`description` 补「Season 2 第二幕『霓虹余烬』：2 张新关卡（霓虹夜市追击 + 天穹之眼 Boss）、3 类敌人与应对、借力跳/合体冲刺、隐藏徽章与 S/A/B/C 计时评价」；`tags` 增加「第二幕」「Boss」「连携」「隐藏徽章」「评价」；`meta` 可改为「8 关 · 2 幕 · Boss 战 · 计时评价」；`rules` 追加：S/↓ 搭桥（搭档踩头后按跳跃 → 借力跳超级跳）；Shift/J 合体冲刺（两人靠近 120px 内；击碎敌人/光弹/路障，对 Boss 1 伤害，2.6s 冷却）；踩踏敌人；Boss 6 血，击败前出口不结算；旧六关各 1 枚隐藏徽章（借力跳可达）；菜单底部「第二幕」入口；`controlDesktop` 追加「S/↓ 搭桥 · Shift/J 合体冲刺」；`controlMobile` 追加「右下 搭桥 / 冲刺 按钮」。

### 6.6 已知边界 / 未覆盖

- 星屿 E2E 的终章通关路线未拾取隐藏星图碎片（结算显示 星图 0/2、1★）；隐藏碎片拾取/3★ 与旧岛 3★ 由单测真实输入覆盖（星图口袋需 P1 冲刺或 P2 护盾）。星灵技能越熔火、护盾 2 格范围等由单测覆盖。
- 双侠 E2E 的 Act 2 通关由自动 bot 完成（本轮隐藏徽章 0/8、徽章 0/2，评价 S）；隐藏徽章 + 借力跳到 300px 高空、踩踏 Boss 等由单测真实输入覆盖；自动 bot 不收集隐藏徽章（需主动搭桥）。
- 守护者试炼窗口由设计稿的 12 秒放宽到 **16 秒**（真实网络与手机操作更稳）；地图/文案/测试已同步。
- 旧档 E2E 覆盖了星屿（第 3 座 + 全通档）与双侠（第 3 关）读档与旧流程；旧档六岛 3→6 全流程仍由既有单测覆盖。
- Act 2 的「?test=1 自动通关」只用于测试/演示，正常对局不受影响；第一幕旧 bot 原样保留。
- 未改动任何共享文件（game-meta / app.js / roomManager / README / index / audio / 其它游戏归属文件）；新增的 `{type:'trial:enter', slot}` / `{type:'act2:enter', slot}` 都走既有 `game:input` 通道，无需平台层改造。
