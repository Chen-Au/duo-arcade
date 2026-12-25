# 闪电拔枪 QUICK DRAW · 开发自测工具与截图索引

这里放的是开发期自测脚本与实机截图索引，**不是运行时资源**；游戏运行只依赖：
- `server/games/quick-draw.js` — 权威状态机（回放 / 蓄势 / 假动作 / 抢跑 / 同时 / 超时 / 先到 3 胜(经典) 或 先到 5 分(深水) / 结算 stats）
- `public/js/games/quick-draw.js` — Canvas 演出渲染器（霓虹西部午夜、枪手剪影、镜头、假动作、枪火、慢镜、屏震、结算高光；Season 2 HUD/规则文案/稳手/赏金）
- `public/css/games/quick-draw.css` — 舞台内 HUD / CRT 覆盖层
- `tests/quick-draw.test.js` — 服务端规则单测（`node --test tests/quick-draw.test.js`，34 项）

> Season 2 起真实客户端开局会自动发送 `{type:'mode', mode:'s2'}` 进入「深水对决」；服务器默认（不发送 mode）仍是经典 5 回合先到 3。旧 22 项单测走 classic 路径。

## e2e-season2.mjs — Season 2「深水对决」真实 App 流程

脚本自己用 `server/app.js` 的 `startServer` 在随机端口起一台服务器，用系统 Edge（playwright-core）走真实 UI：建房 → 加入 → 选机台 → 双方准备 → 开局 → 预卷 → 整场 → 结算。P2 是 socket.io Bot（首次收到 `game:state` 时发 `{type:'mode',mode:'s2'}` 握手）。

```powershell
node public/art/games/quick-draw/e2e-season2.mjs qd        # 桌面 7 回合 5:4：标准/双枪/静音/赏金/逆风/双枪/赏金决胜
node public/art/games/quick-draw/e2e-season2.mjs qd-focus  # 桌面：稳手按钮(click)+挡枪+双枪+铁壁/闪电快手
node public/art/games/quick-draw/e2e-season2.mjs qd-mobile # 390×844 触摸：点稳手按钮+触摸挡枪+触摸双击双枪
node public/art/games/quick-draw/e2e-season2.mjs all       # 三个场景都跑（约 90s）
```

- 截图输出到 `screenshots/quick-draw/season2/`（`s2-*` / `s2f-*` / `s2m-*`）；报告写入 `last-run-qd.json` / `last-run-qd-focus.json` / `last-run-qd-mobile.json`。
- 断言覆盖：`round-result` 序列与规则/分值、双枪完成毫秒、`bountyEarned`、终局 `winner/reason/summary`、结算层文本（赏金目标/稳手挡枪/回合得分）、HUD 规则标签与 `data-mode="s2"`、关键阶段截图、页面无 console error / pageerror。
- 页面内自动驾驶通过**真实 `keydown(Space/F)` 或按钮 click** 走渲染器输入路径；手机场景用 `page.touchscreen.tap` 真实触摸事件；稳手走 `F` 键或点 `.qd__focus-btn`。
- 渲染器在 `root.dataset` 暴露 `phase / replay / feint / mode` 等只读调试字段（不参与判定）。

## e2e.mjs — Season 1 经典流程（已退役，仅作历史参考）

旧脚本假设 classic 的 5 回合先到 3（P2 是 Bot，不发 `mode`）；真实双页现在都会自动进 s2，所以旧脚本的场景计划不再匹配，**不再作为回归依据**。classic 规则回归以 `tests/quick-draw.test.js` 的 22 项旧测试为准；新流程统一用 `e2e-season2.mjs`。

## preview.html + preview-shots.mjs — 渲染器视觉验收（不连服务器）

`preview.html` 只加载渲染器与 CSS，由 `preview-shots.mjs` 注入受控状态/事件并精确定格抓拍（解决乌鸦等短时假动作在整页截图里抓不到的问题）：

```powershell
node public/art/games/quick-draw/preview-shots.mjs
```

输出 `screenshots/quick-draw/pv-*.png`：4 种假动作、决胜局蓄势、正常命中、对手先手胜、抢跑、超时、同时拔枪、终局高光。仅用于看演出，不代替真实服务器逻辑。

## 回声灯阵 ECHO GRID 的 E2E 也放在这里

Season 2 起本目录同时承载回声灯阵的双浏览器 E2E（开发工具统一归属，不新增共享文件）：

```powershell
node public/art/games/quick-draw/e2e-echo2.mjs standard  # P1 桌面键盘 + P2 手机触摸：7 回合 200s 通关（含换位/定格/角色互换）
node public/art/games/quick-draw/e2e-echo2.mjs long      # 8 回合 240s 通关
node public/art/games/quick-draw/e2e-echo2.mjs all
```

- 截图在 `screenshots/echo-grid/season2/`（`eg-*` / `egl-*`）；报告 `last-run-echo2-standard.json` / `last-run-echo2-long.json`。
- 两个**真实浏览器页**（不是 Bot）：P1 用真实键盘 WASD/方向键/Enter/Q/E；P2 用手机触摸方向键与确认按钮；各自从 `window.__echoGrid.getState()` 读自己的私密线索 + 公开回响 + 公开灯阵推导目标。详见 `docs/season2/echo-grid.md`。

## 精选截图

### Season 2 闪电拔枪（`screenshots/quick-draw/season2/`）
| 文件（按阶段名匹配；序号随本轮抓到的假动作数量浮动） | 内容 |
|---|---|
| `s2-*-r1-intro.png`、`s2-*-r1-armed.png`、`s2-*-r1-go.png` | 标准局：5 星/专注/规则标签/目标行；红字「别动…」；绿字「开火!」 |
| `s2-*-r2-go.png`、`s2-*-r2-result.png` | 双枪局 GO「连按两次！第二枪定胜负」；结果「双枪完成 · 对手未完成」+「★ 赏金达成：小霓·闪电快手」 |
| `s2-*-r3-result.png`、`s2-*-r4-result.png`、`s2-*-r5-result.png` | 静音局 / 赏金局（+2）/ 逆风局结果 |
| `s2-*-r6-go.png`、`s2-*-r7-intro.png`、`s2-*-r7-result.png` | 第 6 回合双枪、赏金决胜局开场、5:4 终局结果 |
| `s2-*-r7-over.png`、`s2-*-settlement.png` | 终局舞台（赏金目标 3/4 · 3/4）/ App 结算（7 行：含赏金目标、稳手挡枪） |
| `s2f-*-r2-ready.png`、`s2f-*-r2-armed.png`、`s2f-*-r2-result.png` | 稳手按钮出现 / 挡枪后回合继续 / 双枪+铁壁+闪电快手 |
| `s2m-focus-btn-ready.png`、`s2m-*-r2-go.png`、`s2m-*-settlement.png` | 手机：稳手按钮 / 双枪 GO / 结算 |

### Season 2 回声灯阵（`screenshots/echo-grid/season2/`）
| 文件 | 内容 |
|---|---|
| `eg-00-briefing-desktop.png`、`eg-00-briefing-mobile.png` | 难度简报：标准回声 7 回合 / 深水长局 8 回合 / 经典回声 5 回合 |
| `eg-01-round1-board.png`、`eg-01-round1-mobile.png` | 6×6 灯阵（颜色+图案+低/高回响）、私密线索、公开回响、能量/技能 |
| `eg-02-round2-board.png`、`eg-02-round2-freeze-skill.png` | 换位/定格后的棋盘与「定格中」倒计时 |
| `eg-03-round5-roleswapped.png` | 第 5 回合角色互换（P1 图案 / P2 颜色）与互换横幅 |
| `eg-04-end-overlay.png`、`eg-04-end-mobile.png`、`eg-05-settlement.png` | 灯阵全亮结束层 / App 结算（模式、回响能量、技能、同步统计） |
| `egl-*` | 深水长局 8 回合 240 秒同一流程 |

### Season 1 精选（`screenshots/quick-draw/`）
| 文件 | 内容 |
|---|---|
| `d-00-r1-intro.png`、`d-02-r1-armed.png`、`d-04-r1-go.png` | 桌面 1440×900：ROUND 1 开场 / 红色「别动…」/ 绿色「开火!」 |
| `d-05-r1-result.png`、`d-15-r3-result.png`、`d-27-r5-result.png` | 先手胜（HIT、帽子飞、反应毫秒）/ 对手先手胜（P1 视角）/ 终局 3:2 |
| `d-09-r2-result.png`、`pv-false-start-result.png` | 抢跑判负（本地 / 预览） |
| `d-13-r3-feint-tumbleweed.png`、`d-19-r4-feint-whistle.png`、`pv-feint-crow-canvas.png`、`pv-feint-sign.png` | 风滚草 / 口哨 / 乌鸦 / 灯牌「别动!!」假动作 |
| `pv-simul-result.png`、`pv-timeout-result.png` | 同时拔枪（差 32ms 重赛）/ 双方超时重赛 |
| `d-22-r5-intro.png`、`pv-decider-armed.png` | 决胜局 · 闪电局 |
| `d-28-r5-over.png`、`d-29-settlement.png` | 终局舞台高光 / App 结算层（3:2，stats rows） |
| `d2-*`、`m-*` | P2 视角（YOU 在右）；手机 390×844 触摸全流程 |

## 已删除的临时脚本

`socket-smoke.mjs` / `socket-bot-debug.mjs` 是早期排查 socket 输入的临时脚本，验证完成后已删除；规则回归以 `tests/quick-draw.test.js`、`tests/echo-grid.test.js` 与 `e2e-season2.mjs` / `e2e-echo2.mjs` 为准。
