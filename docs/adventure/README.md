# 《万物皆可借》BORROWED WONDERS · 冒险剧场

> 第一章 · 借物镇的星光 ｜ **3D 卡通 · 双人合作冒险 · 约 15–20 分钟**
> 入口：**`/adventure/`**（电玩街首页「冒险剧场」卡片 / 顶部「3D 冒险」）
> 三名角色：小取（P1，珊瑚粉，能力「借」）· 小予（P2，电青，能力「予」）· 吸吸（圆滚滚的小吸尘器）

![电玩街首页的冒险剧场入口](../../screenshots/adventure/arcade-home-adventure-promo.png)

![本地同屏真实 3D 分屏](../../screenshots/adventure/3d-01-local-split-1440x900.png)

---

## 1. 为什么是「万物皆可借」

评估了七个方向后，选《万物皆可借》作为第一章核心：它天然有**非对称双人分工**（一个人借、一个人予），能把物性借给机关或队友，合作与互相整蛊同时成立，且 3D 平台 + 物理互动的 Web 实现风险可控。同时吸收了「梦境串台」的**每一幕换场景/换核心物性**、以及「世界出了点小毛病」的**基于当前机制做终章 Boss 式演出**；做成三幕 + 一个双人竞技小游戏的完整章节，而不是几款平庸小游戏的堆叠。

- **第一幕 · 打烊后的借物铺**：浮力（+ 弹力入门）。借气球浮力让云桥浮起来；借弹簧弹力，让弹跳板把两个人弹上高架；一起推星门。
- **第二幕 · 浮空夜市**：弹力 / 滑力（+ 竞技小游戏）。弹跳板 + 布丁弹上高台、分工上冰台借冰棒的滑力、让冰桥滑进缺口；夜市尽头是 **星光弹弹球**（双方获得弹力靴，把大星星球撞进对方球门，先到 2 球或 50 秒领先者胜，不影响主线通关）；再一起推门去钟楼。
- **第三幕 · 星光钟楼**：磁力 + 四性合奏终章。磁力把金属桥吸到磁座；浮空跳跨过断台；到风车顶用四种物性逐个点亮四盏星灯，风车重新转动，吸吸现身成为夜市的第五盏灯，进入温暖结算。

**完整故事/文案**见 [`STORY.md`](STORY.md)，每幕标准解、坐标与 QA 走法见 [`WALKTHROUGH.md`](WALKTHROUGH.md)。

## 2. 怎么玩

### 2.1 两种开法（都不需要账号/外网）

- **本地同屏**：一台电脑或电视，左右分屏；宽屏左右分、窄屏上下分，两个人各自跟随自己的第三人称相机。支持两种接法：
  - **两只手柄**：手柄 1 → 小取（P1），手柄 2 → 小予（P2）；键盘/鼠标可同时作为 P1 备用；
  - **1 只手柄 + 键盘/鼠标**：键盘/鼠标 → 小取（P1），唯一的手柄 → 小予（P2）。键盘/鼠标在本地模式中始终操作 P1，单手柄自动归 P2；接上第二只手柄后自动变为“手柄 1 → P1、手柄 2 → P2”。0 只手柄时无法开始本地同屏（P2 没有输入设备），可用完整版局域网双人。
- **局域网双人**：两台设备连同一个 Wi-Fi。房主创建房间 → 显示 4 位暗号、二维码与邀请链接；搭档扫码 / 打开 `/adventure/?room=暗号` / 用手柄在屏幕键盘上输入暗号入座；双方自动准备，房主按「出发」；两台设备各看各的全屏镜头，进度实时同步。
- 标题页、房间/加入页、操作说明、暂停菜单、结算层全部可用手柄操作（D-pad/左摇杆、✕ 确认、○ 返回、Options 暂停/继续）。进入 `/adventure/` 后不依赖键鼠。

### 2.2 手柄与键鼠

| 操作 | PS4 / PS5（标准映射） | 键盘/鼠标备用 |
|---|---|---|
| 移动 | 左摇杆 / D-pad | WASD 或方向键 |
| 镜头 | 右摇杆；R3 回正 | 鼠标拖动 / 滚轮；C 回正 |
| 跳跃（按住更高） | ✕ | Space |
| 借 / 予（能力） | □ | E |
| 削减/切换物性（小予） | △ | R |
| 互动 / 一起推星门 | ○ | Q |
| 小予强制赋予自己 | L1 + □ | Shift + E |
| 暂停 / 继续 | Options | Esc |

> 键盘/鼠标在本地同屏中始终控制 P1（小取）；两只手柄时两个人都可用手柄，P1 也可改用键鼠；只有 1 只手柄时键盘/鼠标固定 P1、唯一手柄固定 P2。
| 菜单 | D-pad/左摇杆移动，✕ 确认，○ 返回 | 方向键/Tab、Enter、Esc |

震动在支持 `vibrationActuator` 的浏览器上触发（落地、借/予、弹跳、进球、终章等），不支持时安全忽略。手柄死区约 0.18–0.22、去抖、热插拔支持；标准映射兼容 Xbox 等手柄，图标统一按 PS 符号（✕ ○ □ △ / L1 / Options / R3）显示。

### 2.3 核心物性

| 物性 | 借来的地方 | 小取（借） | 小予（予）给谁 / 什么 | 玩家身上的效果（12 秒） |
|---|---|---|---|---|
| **浮力 float** | 气球 | 靠近按 □ 借取 | 云桥（升到位）；队友 / 自己 | 重力×0.42，按住跳可滑翔（下落限速 1.4m/s），起跳×1.1 |
| **弹力 bounce** | 发条弹簧、弹弹布丁、弹跳蘑菇 | 同上 | 弹跳板（踩上弹到 13.6m/s）；队友 / 自己 | 起跳×1.6；按住跳落地自动连弹（0.8 倍） |
| **滑力 slick** | 冰棒 | 同上 | 冰块滑轨桥（滑到位）；队友 / 自己 | 地面加速×0.35、摩擦×0.18，滑到停不下来 |
| **磁力 magnet** | 磁石 / 马蹄磁铁 | 同上 | 金属桥 / 金属星（吸到磁座）；队友 / 自己 | 9m 内被最近的磁力锚点以最多 8m/s 拉过去 |

- **小取额外能力**：附近没有物性源时，按 □ 可收回 2.6m 内队友（优先）或自己的临时物性效果（不会清掉物性袋与已激活机关）。
- **小予目标优先级**：附近 3.2m 内匹配物性的未激活接收器 > 3.4m 内的队友 > 自己；按住 L1+□ 强制只给自己。△ 在物性袋里循环当前选中的物性；错误物性、已激活接收器、空袋会「fizzle」，不会破坏已有状态。
- 物性不消耗、物性袋最多四种；接收器激活后一直生效到重开本章/换幕。对玩家的效果会过期、可被收回、重生/换幕时清除。
- **整蛊**：小予可以把物性丢给队友——弹飞、滑走、飘远、被磁力拉走；小取可以「没收」队友身上的效果（队友刚被弹起来时尤其好笑）。
- **失败惩罚**：掉出平台/越界约 0.4 秒后在最近检查点回来；不扣命、不扣物性袋，检查点之前的机关保持激活；小游戏也不影响主线。
- **检查点**：每幕 3–4 个；踩到更靠后的检查点才推进。暂停里可「重开本章」（回本幕起点、重置机关、清空物性袋），或「回到借物铺」（确认后结束本局回大厅）。暂停任意一人可按 Options 操作；核心机制/数值/判定详见 [`SIM.md`](SIM.md)。

### 2.4 关卡中的合作细节

- 第一幕高架与星门：云桥 → 两人过桥 → 借弹力 → 弹跳板把两人送上去 → 一起按 ○ 推门。
- 第二幕：分工（小取上冰台借滑力，小予在冰桥边等）→ 冰桥滑到位；夜市尽头的球赛由两人同场竞技。
- 第三幕：浮空跳 + 磁力桥 + 风车顶四星灯，小取在四盏灯对应的物性源处依次借取，小予切换并赋予正确的星灯；四灯亮后风车转动、吸吸出现，进入终章与结算。
- 9 枚星屑是可选收集，散在支路和高处；结算显示 `x/9`。小游戏只影响「弹弹王」贴纸与结算一句彩蛋，不影响能否通关。

## 3. 运行与集成

- 路由：`/adventure/` 是独立静态页面（`public/adventure/index.html` + `shell.js`/`shell.css` + `game.js`/`session.js` + `render/**` + `shared/**` + `audio.js` + `input.js`/`nav.js`/`ps-glyphs.js`）。无需修改 `server/app.js` 或 `roomManager.js`。
- 服务端插件：`server/games/borrowed-wonders.js` 会被既有 `server/games/registry.js` 自动发现（`/api/info` 会多一个 `borrowed-wonders`；2D 电玩街的 14 款目录/首页卡片不变）。局域网模式复用现有 Socket.IO 2 人房间协议：`room:create/join/ready/select/start/toLobby/leave`、`game:input`、`game:start/state/event/over/aborted`；服务器 60Hz 权威 tick。
- 本地同屏不经过服务器：浏览器直接用同一份 `shared/sim.js`（60Hz 固定步长）；局域网模式则由 Node 服务端跑同一份模拟。
- Three.js 0.180 已本地 vendored 到 `public/adventure/vendor/three/`（`three.module.min.js` + `three.core.min.js` + LICENSE），无外网请求。
- 入口：`public/index.html` 顶部导航/冒险剧场卡片 + `public/css/adventure-promo.css`；README 已同步。

## 4. 代码与文件地图

| 模块 | 文件 | 说明 |
|---|---|---|
| 模拟/机制 | `public/adventure/shared/sim.js`、`properties.js` | 纯 ESM、无 DOM/Node、确定性；移动/碰撞/检查点/物性/小游戏/终章/暂停；局域网与本地共用 |
| 关卡/故事 | `public/adventure/shared/levels.js`、`story.js` | 三幕几何、物性源、接收器、星门、星屑、小游戏、SOLUTION；故事/标题/台词 |
| 服务端 | `server/games/borrowed-wonders.js` | 60Hz 房间插件；只转发 input/tick/snapshot/events/result |
| 3D 渲染 | `public/adventure/render/renderer.js` + `world.js` + `decor.js` + `characters.js` + `materials.js` + `vfx.js` | Three.js 场景/角色程序动画/相机/分屏/粒子/终章演出；真实 3D 画面 |
| 壳层/联机 | `public/adventure/shell.js`、`index.html`、`shell.css`、`session.js`、`game.js` | 手柄优先大厅、房间/QR、局域网、本地会话、3-2-1 预卷、HUD/暂停/结算、`window.__adventureTest`（仅 `?test=1`） |
| 输入/导航 | `public/adventure/input.js`、`nav.js`、`ps-glyphs.js`、`gamepad.css` | 手柄/键鼠输入、死区/热插拔/震动、DOM 焦点导航、PS 图标 |
| 音频 | `public/adventure/audio.js` | 自包含 WebAudio：多首场景 BGM + 49 个 SFX、解锁/静音/页面隐藏暂停；不依赖共享音频 |
| 封面 | `public/adventure/art/cover.svg`、`favicon.svg` | 真实 3D 画面 + 矢量排版/图标 |
| QA | `scripts/adventure/**`、`tests/borrowed-wonders.test.js`、`tests/adventure-levels.test.js` | 单测、虚拟手柄、纯手柄/局域网/完整通关/真实 3D 画面 E2E |

## 5. 验收与测试命令

```powershell
node --test tests/borrowed-wonders.test.js tests/adventure-levels.test.js
node scripts/adventure/e2e-pure-gamepad.mjs
node scripts/adventure/e2e-local-keyboard.mjs
node scripts/adventure/e2e-lan.mjs
node scripts/adventure/e2e-flow.mjs
node scripts/adventure/e2e-3d-visual.mjs
node scripts/adventure/renderer-probe.mjs
node scripts/adventure/input-probe.mjs
node scripts/adventure/nav-probe.mjs
node scripts/adventure/protocol-probe.mjs
npm test
```

- `?test=1` 才会暴露只读调试钩子 `window.__adventureTest`（`snapshot/getSnapshot`、`sendInput(slot,payload)`、`status/local/session` 等）；正常访问不暴露。功能 E2E 使用 `?test=1&render=2d` 让本地循环在无头软渲染下跑满速；`sendInput` 仍走与正常输入相同的 `sim.input` / `game:input` 通道。
- 真实 3D 画面由 `e2e-3d-visual.mjs`、`renderer-probe.mjs` 与真实 `/adventure/` 截图验证；`e2e-3d-visual` 使用正式 3D 渲染器，仅每 5 帧提交一次 WebGL（`?test=1`）以适配 SwiftShader。
- 本机没有实体 PS4/PS5/Xbox 手柄，手柄验证使用 Playwright 注入的标准映射虚拟手柄（DualSense/DualShock 名称、18 按钮、轴、震动调用记录）；**未做真机马达体感、蓝牙重连与厂商驱动行为实测**。
- 详细结果/证据与已知边界见 [`QA.md`](QA.md)。

## 6. 已知边界

- **没有跨会话持久化存档**：检查点、章节进度、星屑/小游戏结果在局内内存中；刷新/重新进入从第一幕开始（大厅顶部/暂停里没有存档菜单）。2D 长线游戏的 `saves.json` 不受影响。若需要「下次继续」，可以后续把 `checkpoint`/`act` 写入 `ctx.store` 或 `localStorage`。
- **本地同屏需要至少 1 只手柄**：两只手柄时 手柄 1 → P1、手柄 2 → P2（键盘/鼠标可作 P1 备用）；只有 1 只手柄时走「单手柄 + 键盘」模式，键盘/鼠标固定为 P1、唯一手柄固定为 P2；**0 只手柄时本地同屏不能开始**（暂不支持纯键盘双人或键盘给 P2），请用完整版局域网双人（每台设备用键盘/鼠标）或接 1 只手柄。手机端只保证大厅/加入房间/查看说明；完整游玩建议电脑/电视 + 手柄。未做触屏虚拟按键。
- **没有独立的 Boss 血条战**：第三幕以「四星灯 + 风车 + 吸吸」的互动终章演出承担 Boss 式收束；没有战斗/攻击动作。
- **统计/时间**：单次完整通关（含看演出、尝试）约 15–20 分钟；自动 bot 完好路线约 4–5 分钟纯模拟时间，实机游玩因探索/失误会更长。
- **小游戏**：星光弹弹球是双人竞技小游戏，结果只给贴纸与结算文案；不改变关卡难度。若双方挂机，50 秒后平局仍继续主线。
- **物理简化**：轴对齐盒子 + 圆形/胶囊角色近似，没有旋转刚体/布娃娃；平台机关按设计路径/时长移动（rise/slide/magnet）；这是为了联机确定性与 Web 手感，不是通用物理沙盒。玩家之间可穿过，不互相阻挡。
- **设备/环境**：推荐 1440×900 / 1920×1080 桌面 + 手柄；无头软件渲染（SwiftShader）下 3D 约 10–20fps（仅供 QA），真实 GPU 目标 60fps；测试模式 `?test=1` 每 5 帧提交一次画面以保持逻辑/输入轮询接近 60Hz。局域网需要两人处于同一服务器可达的 Wi-Fi/局域网；不支持公网 NAT 穿透。
- **账号/身份**：不需要登录；冒险剧场不读写 `duo-arcade` 的玩家 ID/存档。

---

*BORROWED WONDERS · 万物皆可借 — 今晚，借一点星光。*
