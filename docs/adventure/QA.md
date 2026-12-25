# 《万物皆可借》验收记录（QA）

> 时间：2026-12-25（Asia/Shanghai）｜环境：Windows 11，Node v24.21，系统 Edge（Playwright-core，无头），SwiftShader WebGL2
> 真实手柄：本机未连接 PS4/PS5/Xbox 实体手柄（仅有 Oray 虚拟 HID）；手柄相关验收使用 Playwright 注入的标准映射虚拟手柄（2 只，DualSense/DualShock 名称），**没有做真机马达、蓝牙重连与厂商驱动测试**。
> 入口：`/adventure/`；电玩街首页新「冒险剧场」入口卡片/顶部「3D 冒险」。

## 1. 一键复跑

```powershell
# 模拟 + 关卡（51 项）
node --test tests/borrowed-wonders.test.js tests/adventure-levels.test.js
# 纯手柄本地同屏（30 项）
node scripts/adventure/e2e-pure-gamepad.mjs
# 本地同屏键盘模式：0 手柄禁用 / 1 手柄+键盘可开 / 键盘→P1、单手柄→P2（10 项）
node scripts/adventure/e2e-local-keyboard.mjs
# 局域网双人（27 项）
node scripts/adventure/e2e-lan.mjs
# 本地完整通关 + 失败复活（10 项，约 5–6 分钟）
node scripts/adventure/e2e-flow.mjs
# 真实 3D 画面（本地分屏 + LAN 各自镜头）
node scripts/adventure/e2e-3d-visual.mjs
# 独立探针
node scripts/adventure/renderer-probe.mjs
node scripts/adventure/input-probe.mjs
node scripts/adventure/nav-probe.mjs
node scripts/adventure/protocol-probe.mjs
node scripts/adventure/sim-playthrough.mjs
# 全量（含 14 款 2D 电玩街 + Season 2 + 冒险剧场）
npm test
```

产物：`test-results/adventure/*.json`、`test-results/lead-*.log`、`screenshots/adventure/`。

## 2. 最终结果

| 项目 | 结果 | 证据 |
|---|---|---|
| `npm test` 全量 | **583 / 583 通过** | `test-results/all-tests-with-adventure.log` |
| 冒险剧场：模拟 39 + 关卡 12 | **51 / 51 通过**（含真实关卡 `SOLUTION` 全流程） | `test-results/lead-sim-after-pad.log` |
| 纯手柄本地同屏（虚拟双手柄，含 1920×1080） | **30 / 30**，0 console/pageerror/404（最终代码复跑通过） | `test-results/adventure/lead-final-probes.log`（纯手柄段）、`…/e2e-pure-gamepad.json` |
| 本地同屏键盘模式（0 手柄禁用、1 手柄 + 键盘、输入归属） | **10 / 10**，0 error（正常模式真实 3D 启动 + 输入归属） | `test-results/adventure/lead-local-keyboard2.log`、`…/e2e-local-keyboard.json` |
| 局域网双人（桌面 + 手机；邀请链接入座） | **27 / 27**，两页 0 error（最终代码复跑通过） | `test-results/adventure/lead-run-lan-final2.log`、`…/e2e-lan.json` |
| 本地完整通关（三幕 + 小游戏 + 终章 + 结算 + 失败复活） | **10 / 10**，0 error；星屑 9/9，弹弹王 P1，用时 4:29 | `test-results/adventure/lead-run-flow-final5.log`、`…/e2e-flow.json`、`…/flow-result.json`、`screenshots/adventure/flow-*` |
| 真实 3D 画面：本地分屏 + LAN 各自镜头 | **8 / 8**，真实 3D 渲染器，`fallback=false`，两页 0 error | `test-results/adventure/lead-run-3d-visual3.log`、`…/e2e-3d-visual.json`、`screenshots/adventure/3d-*` |
| 首页接入 | 14 张 `.game-card` / 2 `.zone-block` 不变，新增 `.adv-promo` 冒险剧场卡片；1440 与 390 无横向溢出；0 error | `screenshots/adventure/arcade-home-adventure-promo.png` |
| 首页手柄直达 | 电玩街首页接虚拟手柄按 OPTIONS → 自动打开 `/adventure/`，0 error | 手工验收记录（lead） |
| 独立探针（input/nav/protocol/renderer/sim-playthrough） | input **37/37**、nav **13/13**、protocol **28/28**、renderer **8/8**、sim-playthrough **19/19** | `test-results/adventure/lead-final-probes.log` 与各自 JSON |
| 旧 2D 回归 | `npm run test:e2e` **23/23**、`scripts/e2e-all-games.mjs` **16/16**，0 errors | `test-results/legacy-e2e-after-adventure.log`、`test-results/all-games-smoke-after-adventure.log` |

> 功能 E2E（纯手柄 / LAN / flow）在 URL 中带 `?test=1&render=2d`：`test=1` 暴露只读调试钩子并让测试渲染器每 5 帧提交一次；`render=2d` 使用 2D 兜底画布，让无头软件渲染下的本地循环保持约 60Hz，便于稳定驱动/计时。`sendInput` 走正常的 `sim.input` / `game:input` 通道，不直接改状态、不传送。3D 画面由 `e2e-3d-visual`（真实渲染器，`?test=1` 每 5 帧提交一次 WebGL）与 `renderer-probe` 单独验证。

### 2.1 完整通关与失败复活（`e2e-flow.mjs`）

- 本地同屏：虚拟双手柄就绪 → 开始 → 3-2-1 预卷 → 进入第一幕。
- **失败复活**：P1 以正常 `move` 输入跑下借物铺未搭桥的缺口（x≈14 处），自动回到检查点、`respawning` 结束、可继续；不扣命、物性袋为空（未借物）。
- `SOLUTION` autopilot（114 步，实际走 `goto/ability/select/jump/interact/wait`；页面内 rAF 循环按模拟时间计时）：
  - 第一幕：借浮力 → 予云桥 → 过桥 → 借弹力 → 予弹跳板 → 两人上高架 → 双人推门；
  - 第二幕：弹跳板/布丁 → 冰台分工（借滑力 → 予冰桥）→ 星光弹弹球（P1 追球、P2 退角落，P1 先到 2 球 → 弹弹王）→ 双人推门；
  - 第三幕：磁力桥 → 弹跳板 → 浮空跳（小予给两人浮力后 P1/P2 各自跳/滑翔）→ 四处借齐四性 → 小予逐个赋予四星灯 → 四灯全亮 → 吸吸现身/风车转动（ending）→ complete。
- 结算层：显示星屑 **9/9**、用时、弹弹王、借过的物性 4/4、再玩一次/回到借物铺；点击「回到借物铺」回标题页。
- 全程 0 console error / 0 pageerror / HTTP≥400。

**最终运行**：`node scripts/adventure/e2e-flow.mjs` → **10 / 10**（`test-results/adventure/lead-run-flow-final5.log`；约 4:50 运行）。结算里显示 **星屑 9/9、用时 4:29、弹弹王 · 小取、借过的物性 4/4**，点「回到借物铺」后回到标题页。此前曾因测试脚本自身断言 bug 出现过 9/10（实际终章/结算/返回均通过），已修正；另外两处关卡弹跳板位置经实测后调整（见 §3），避免 P2/P1 弹起后撞平台侧壁。

### 2.2 真实 3D 画面验收

- `e2e-3d-visual.mjs` 使用正式 `render/renderer.js`（无 `render=2d`）：
  - 本地同屏：真实 3D 画布 1440×900，`rendererFallback=false`，左右两套相机各自跟随小取/小予；截图 `3d-01-local-split-1440x900.png`、去 HUD 版 `3d-02-local-split-clean-1440x900.png`。
  - 局域网：房主 1440×900、客人 1024×680 各自独立全屏镜头（单视图）；`rendererFallback=false`；两份快照 act/玩家/时间同步（<500ms 差）；截图 `3d-03-lan-host-1440x900.png`、`3d-04-lan-guest-1024x680.png`。
- `renderer-probe.mjs`：驱动真实三幕 3D 世界、角色、分屏/LAN 单视图；曾发现并修复 `materials.shade` 缺失、`characters.js` 局部 `textures` 未定义、`world.js` `iOdd` 传参、装饰 `propAt` 传函数等阻断；最新运行结果见 §2.3。
- **真实 3D 画面验收**：`e2e-3d-visual.mjs` → **8 / 8**（`lead-run-3d-visual3.log`、`e2e-3d-visual.json`）。本地 3D 1440×900 为左右分屏、LAN 房主 1440×900 / 客人 1024×680 为各自单视图；`rendererFallback=false`；两页 0 console/pageerror/HTTP≥400。LAN 采样时间容差放宽到 2s（两页顺序采样+后台页节流）；精确同步由 `e2e-lan` 验证（双方 `t` 相同）。
- 视觉截图（真实 3D）另见 `screenshots/adventure/render/act1-shop-1440.png`、`act2-market-1440.png`、`act2-mini-1440.png`、`act3-tower-1440.png`、`act3-ending-1440.png`、`local-split-1440.png`。

### 2.3 其他探针（最新运行均通过）

- `input-probe.mjs`：虚拟手柄/键盘/鼠标/死区/多手柄/热插拔/震动与 Menu API → **37/37**。本轮为「任意一只手柄 Options 暂停/继续」扩大了菜单 Options 边沿读取，复跑仍过。
- `nav-probe.mjs`：初始焦点/方向/✕/○/长按重复/动态禁用/启用 → **13/13**。
- `protocol-probe.mjs`：真实 Socket.IO 建房/加入/选台/准备/出发/状态/输入/暂停/退出/回大厅 → **28/28**。
- `sim-playthrough.mjs`：sim 层独立完整通关（真实关卡 + SOLUTION）、失败复活、小游戏 50s 挂机平局、一人操作一人挂机 → **19/19**。
- `renderer-probe.mjs`：真实三幕 3D 场景/双角色/相机/本地分屏/LAN 单视图与渲染耗时 → **8/8**；此前记录的 favicon 404 在补 `art/favicon.svg` 后消失。
- `audio-probe.mjs`：音频模块加载/解锁/静音/页面隐藏/49 SFX；此前通过（`test-results/adventure/audio-probe.json`）。

## 3. 本轮修复/加固记录（Lead 验收阶段）

- **预卷遮挡**：本地同屏 3-2-1 结束后 `#adv-preroll` 未收起（`localStarted` 置位后不再进入隐藏分支）→ 修正为完成时立即 `onPrelude(null)` 并立即开始 tick；纯手柄/flow E2E 通过。
- **菜单/暂停输入**：`input.js` 的菜单 Options 边沿原本只读手柄 0 → 改为所有已连接手柄的 Options 边沿均可暂停/继续（本地同屏 P2 亦可）；`?test=1` 钩子补 `getSnapshot` 别名；E2E 菜单点击前需等待页面稳定（测试 taps 加长、多页 E2E 自动 `bringToFront`）。
- **第一幕弹跳板**：原弹跳板距高架较远且 P2 从静止短助跑弹起后会撞到高架侧壁（实测 P2 在 y≈2.0 撞侧壁回落）→ 将弹跳板左移贴近高架并加宽 Z 向（x=29.8、d=4.4），现在从静止/短助跑也会落到高架；同步更新关卡注释/测试仍过。
- **第三幕弹跳板**：浏览器真实输入下 P1 从弹簧源跑向弹跳板时偶发弹起后差一点撞到上层平台侧壁（QA 两次运行时在第 76 步 P1 掉落、检查点 3 重生）→ 同样把 `tower-pad` 从 x=26.4、d=2.4 调到 x=27.9、d=3.6（紧贴上层左缘前；小予在 24.3 仍在 3.2m 接收器范围内），使浅助跑/空中微调也能落到上层；关卡测试与完整通关复跑通过。
- **本地同屏键盘模式**：此前 `input.js` 只把键盘/鼠标固定给 P1，`shell.js` 又要求检测到 2 只手柄才允许开始，导致「键盘备用」实际要两只手柄都在；且 `padForSlot` 在只有 1 只手柄时仍把手柄给 P1，P2 无输入。现在：`padForSlot` 在本地模式 1 手柄时把唯一手柄给 P2；开始条件改为 ≥1 手柄（0 手柄仍禁用）；本地页/预卷/HUD/静态页同步区分「双手柄」与「单手柄 + 键盘」两种提示。`e2e-local-keyboard` 覆盖 0 手柄禁用、正常模式真实 3D 启动、键盘只驱动 P1、唯一手柄只驱动 P2、键盘 Space 起跳；回归：纯手柄 2 人 E2E 30/30、input-probe、npm test 全过。
- **测试 bot（QA 脚本）**：`e2e-flow` 的页面内 autopilot 改为按**模拟时间**计时（一个 rAF 可能跨 3–4 个模拟 tick，原固定 16.7ms/rAF 会把 500ms 跳跃拉长到 1.6s 并错过落地）；跳跃时同时向前移动（浮空跳）；走下平台边缘时补一个土狼跳（只在下落时补，避免 jump-cut 削掉弹跳板速度）；小游戏结束后重置当前步骤计时；这些只是 QA 驱动方式，不改游戏规则/关卡（关卡只改了弹跳板位置）。
- **测试基建**：功能 E2E 用 2D 兜底渲染提速；真实 3D 由 `e2e-3d-visual`/`renderer-probe` 验证；playwright 多页 E2E 自动切前台防止后台 rAF 节流。
- **美术/入口**：补 `public/adventure/art/cover.svg`（真实借物铺 3D 画面 + 标题排版）与 `favicon.svg`，消除 404；首页新增 `.adv-promo` 冒险剧场入口（`public/css/adventure-promo.css`），顶部导航加「3D 冒险 ↗」；README 新增冒险剧场章节。

## 4. 覆盖范围与未覆盖/已知边界

**已实际验证**
- 共享模拟（`tests/borrowed-wonders.test.js` 39 项）：移动/土狼/跳跃缓冲/墙/平台/天花板/掉落重生/检查点；四种物性玩家效果（float 重力/滑翔、bounce 连弹、slick 打滑、magnet 锚点）与 12s/刷新/收回/清空；P1 借取/收回；P2 接收器 > 队友 > 自己、L1 强制自己、错误/已激活/空袋 fizzle、cycle；rise/slide/magnet/bouncePad/star 接收器；星门双人按与换幕；暂停/重开本章/退出/complete 幂等；小游戏进球/计时/平局/挂机；四灯终章；洪泛/坏输入/NaN/确定性；**真实关卡 + SOLUTION 完整通关 9/9 星屑**。
- 关卡数据（`tests/adventure-levels.test.js` 12 项）：三幕几何/可达性、星门、星屑、小游戏、终章、SOLUTION、关卡不卡死。
- 浏览器：纯手柄菜单/本地同屏/第一谜题/暂停/继续/重开/回大厅/1920×1080；**单手柄 + 键盘**本地模式（0 手柄禁用、1 手柄时开始按钮可用、正常模式真实 3D 启动、键盘 WASD/Space 只驱动 P1、唯一手柄只驱动 P2、双人座位 UI 提示）；LAN 建房/QR/邀请链接自动入座/准备/出发/预卷/独立移动同步/暂停/恢复/退出回大厅；本地完整 114 步通关/失败复活/结算/回大厅；真实 3D 本地分屏与 LAN 双页；首页入口与移动端布局。
- 音频：模块可加载/解锁/静音/隐藏页暂停；49 个 SFX 与多首场景 BGM 存在并在 `audio-probe` 中冒烟（非真实扬声器听感验收）。

**未覆盖/边界**
- **真实 PS4/PS5 手柄未接**：使用标准映射虚拟手柄；未测真机蓝牙/USB 重连、触摸板/PS 键、马达体感、不同浏览器对 `vibrationActuator` 的实现差异。PS 符号为程序化 SVG 几何图形。
- **LAN 完整通关未双页全程自动跑**：LAN 的双端状态同步、移动、暂停、退出、回大厅经过两页 E2E；完整三幕 + 小游戏 + 终章由本地同屏浏览器 + 共享服务端同款模拟完成；服务端 LAN 模式完整流程由 `tests/borrowed-wonders.test.js` / QA `sim-playthrough`/协议探针覆盖，但“两台浏览器从头打到结算”的 LAN 全程 E2E 未做脚本化。
- **浏览器无头软渲染帧率低**：SwiftShader 下真实 3D 约 10–20fps，不代表真实 GPU；未在实体电视/多款显卡/多浏览器上测 60fps/手柄延迟/震动。`?test=1` 每 5 帧提交一次 WebGL 会降低测试模式画面刷新，不影响正常访问。
- **没有跨会话存档**：刷新/关页后冒险进度不保留；只有局内检查点/重开。与 2D 长线 `saves.json` 无关。
- **本地同屏的手柄/键盘边界**：两只手柄时两人可用手柄（键盘/鼠标可作 P1 备用）；只有 1 只手柄时走「单手柄 + 键盘」——**键盘/鼠标固定 P1、唯一手柄固定 P2**；**0 只手柄不能开始本地同屏**。暂不支持把键盘给 P2，也不支持纯键盘双人；只有 1 只手柄但想让手柄玩家当 P1 时，需要再接一只标准手柄或改用完整版局域网双人（另一台设备用键盘/鼠标）。
- **没有触屏虚拟按键**：手机只保证大厅/加入房间/阅读；完整游玩需要电脑/电视 + 手柄/键盘。
- **没有传统 Boss 战斗**：终章为互动合奏/演出收束；无攻击/血量系统。
- **小游戏**是双人竞技，不影响主线数值；平局/输赢只影响贴纸与结算文案。
- **网络**：基于现有 Socket.IO 房间与同 Wi-Fi/局域网可达；无公网穿透、无账号、无观战/匹配。
- **旧存档兼容**：冒险剧场不读写 `duo-arcade` 的存档/身份；2D 14 款存档不受影响。
- **已修复但需留意**：第一幕/第三幕的弹跳板需要玩家有前进输入；原地站着被弹起后不推摇杆会落回原地或撞侧壁（正常玩法应边跳边前进）。真实玩家若在第三幕弹跳板卡住，可按 Options 重开本章。`e2e-flow` 的 bot 有边缘补跳与前进跳逻辑以保证稳定性；真实玩家需要正常的跳跃/前进操作。
- 首页提供手柄直达：接上手柄后在电玩街首页按 OPTIONS/MENU（button 9）会打开 `/adventure/`（`public/js/adventure-entry-gamepad.js`，已用虚拟手柄从首页实测跳转成功，0 console error）。2D 街机大厅/房间/游戏内部仍以原有键鼠/触屏操作为主；冒险剧场内部从标题页、房间/加入、出发、游戏、暂停、重开到结算/返回则全程可用手柄。

## 5. 证据索引

- 截图：`screenshots/adventure/3d-01-local-split-1440x900.png`、`3d-02-local-split-clean-1440x900.png`、`3d-03-lan-host-1440x900.png`、`3d-04-lan-guest-1024x680.png`、`arcade-home-adventure-promo.png`、`flow-01-after-respawn.png`、`flow-act1-playing.png`、`flow-act2-playing.png`、`flow-minigame.png`、`flow-act3-playing.png`、`flow-ending.png`、`flow-02-result.png`；纯手柄/LAN 过程截图 `01-home-1440x900.png`…`14-*`、`lan-0*`。
- JSON：`test-results/adventure/e2e-pure-gamepad.json`、`e2e-lan.json`、`e2e-flow.json`、`e2e-3d-visual.json`、`renderer-probe.json`、`flow-result.json`、`input-probe.json`、`nav-probe.json`、`protocol-probe.json`、`sim-playthrough.json`、`audio-probe.json`。
- 模拟/关卡：`tests/borrowed-wonders.test.js`、`tests/adventure-levels.test.js`、`test-results/lead-sim-after-pad.log`、`test-results/all-tests-with-adventure.log`。
- 文档：`docs/adventure/README.md`（上手/机制/架构/边界）、`SIM.md`（接口/数值/判定/事件/snapshot）、`STORY.md`、`WALKTHROUGH.md`（标准解/坐标/星屑）、`docs/adventure/QA.md`（本文件）。

## 6. 最终状态

- **2026-12-25 10:xx（Asia/Shanghai）最终代码实跑**（详细日志见上）：
  - `npm test` → **583 / 583**；`node --test tests/borrowed-wonders.test.js tests/adventure-levels.test.js` → **51 / 51**。
  - `e2e-pure-gamepad.mjs` → **30 / 30**；`e2e-lan.mjs` → **27 / 27**；`e2e-flow.mjs` → **10 / 10**（完整通关、失败复活、三幕+小游戏+终章+结算+回大厅）；`e2e-3d-visual.mjs` → **8 / 8**（真实 3D 本地分屏 + LAN 各自镜头）。
  - 探针：input **37/37**、nav **13/13**、protocol **28/28**、renderer **8/8**、sim-playthrough **19/19**。
  - 首页接入：14 张 2D 机台卡、2 个分区不变；新增 `.adv-promo` 冒险剧场卡片/导航，1440 与 390 无溢出；首页接手柄按 OPTIONS 可直达 `/adventure/`。
  - **旧 2D 回归**：`npm run test:e2e` → **23 / 23，0 errors**（`test-results/legacy-e2e-after-adventure.log`）；`node scripts/e2e-all-games.mjs` → **16 / 16，0 errors**（`test-results/all-games-smoke-after-adventure.log`）；`npm test` → **583 / 583**（`test-results/all-tests-final-adventure.log`）。
- **2026-12-25 14:0x 追加：本地同屏键盘模式（单手柄 + 键盘）**
  - 新 E2E `e2e-local-keyboard.mjs` → **10 / 10**（`test-results/adventure/lead-local-keyboard2.log`）：0 手柄禁用、正常模式（无 test 标记）真实 3D 启动、测试模式读快照验证「键盘 WASD/Space 只驱动 P1、唯一手柄只驱动 P2」、全程 0 error。
  - 回归：纯手柄 2 人 E2E **30/30**（`pure-after-keyboard.log`）；`input-probe` **37/37**（`input-after-keyboard2.log`；已按新规则更新热插拔断言：剩 1 只时唯一手柄改归 P2）；`npm test` **583/583**（`all-tests-after-keyboard.log`）。
  - GitHub Pages 已重新构建并线上验证（`gh-pages` 更新）：在线冒险显示「键盘 / 鼠标 → P1、手柄（唯一）→ P2」，单手柄 + 键盘开始进入 `playing`；实测键盘 W 只移动 P1（3.79m）、单手柄摇杆只移动 P2（3.52m），两页 0 error；展示页同步显示单手柄 + 键盘文案。`main` 代码提交 `ae1c93d`。
  - 边界不变：0 手柄不能本地同屏；键盘/鼠标固定 P1；暂不支持键盘给 P2 或纯键盘双人（可用完整版局域网双人，各自键盘）。 
- **运行中服务**：`server/index.js` 在 **`http://localhost:3888`**（3888 为空时按默认端口绑定；如果该端口被其它程序占用，会自动顺延，以启动输出/首页为准）。`/api/info` 显示 15 个游戏插件（14 款电玩街 + `borrowed-wonders`），`/adventure/` 可直接访问；首页「冒险剧场」卡片已上线。冒险剧场不写正式 `saves.json`，2D 长线存档与身份 ID 逻辑不受影响。
- **未做真机手柄**：本机无 PS4/PS5/Xbox 实体手柄；全部手柄结论来自标准映射虚拟手柄。首次在有实体手柄的电脑上使用时，如遇某键位与预期不同，优先检查浏览器 Gamepad 映射并反馈。
