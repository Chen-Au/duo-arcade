# 回声灯阵 ECHO GRID · Season 2「深水夜街」升级

## 设计一句话
从「5×5 双人各看一半线索」升级成 **6×6、多出第三维线索「回响」、有特殊砖/角色互换/团队技能** 的深水合作解谜：颜色、图案、回响三样合起来才唯一确定目标；两人从第 5 回合起互换线索；团队能量可以换位、定格倒计时；标准 7 回合 200 秒 / 深水长局 8 回合 240 秒。

## 保留的旧玩法
- classic（默认、旧 19 测路径）：5×5（5 色 × 5 图案 = 25 砖）、5 回合、180 秒；P1 看颜色 / P2 看图案；双方都站目标并确认才点亮；错误扣 5 秒、双方解锁；移动冷却 120ms；时间归零失败；合作结算 `winner:null`、`title:'灯阵全亮'|'灯阵熄灭'`、`summary/notes`。
- 旧事件/快照形状不变：`round-start / lock / round-clear / round-fail / cleared / timeout`；classic 快照仅新增公共字段 `mode:'classic'`、`briefing`；旧 19 项单测逐字未改、全部通过。
- 服务端权威与输入校验不变：移动/确认只认服务端累计 tick；坏 slot、坏 payload、未知类型安全忽略；快照返回副本。

## 模式握手与难度简报（briefing）
- 真实客户端（`public/js/games/echo-grid.js`）在 classic 且 `snapshot.briefing === true` 时显示全屏难度简报：
  - **标准回声** `{type:'mode', mode:'deep', length:'standard'}` → 7 回合 / 200 秒 / 6×6；
  - **深水长局** `{type:'mode', mode:'deep', length:'long'}` → 8 回合 / 240 秒 / 6×6；
  - **经典回声** `{type:'mode', mode:'classic'}` → 5×5 / 5 回合 / 180 秒（重置计时与站位，发 `mode` 事件，不切 deep）。
  - 点击按钮或键盘 `1 / 2 / 3`；8 秒无操作自动选择「标准回声」；发送后按钮禁用并显示「正在进入…」，约每 1.1s 重试、最多 5 次；简报期间经典棋盘/线索被隐藏（`.eg.is-briefing .eg__shell`），移动/确认键被拦截，避免误操作。
- 服务器 `handleMode`：只在**尚未行动（`acted=false`）、尚未选模式、回合 1、无点亮、无失误**时接受**首个** `mode` 输入；选 deep 后调用 `initDeep(length)` 重置整局（灯阵/特殊砖/能量/回合/计时/站位），事件顺序 `mode` → `round-start`；显式 classic 会重置计时/位置并回 `mode` 事件。`create(ctx)` 默认 classic（旧单测不发送 mode）。一旦玩家做过任何合法移动/确认（classic 或 deep）即锁定当前模式，`briefing` 自动结束（快照 `briefing:false`）。
- 旧单测不发 `mode` → 永远 classic；`snapshot.briefing` 在 classic 未行动时为 `true`，行动/选模式后为 `false`（旧测试不检查该字段）。

## 新系统

### 1) 6×6 灯阵 + 第三维线索「回响」
- 36 块砖 = 6 色（青绿/电紫/珊瑚/琥珀/冰蓝/玫红）× 3 图案（圆环/三角/星芒）× 2 回响（低鸣/高鸣），编码 `color*6 + pattern*2 + echo`，每块砖三元组唯一。
- 每回合公开 `echoHint = {value:0|1, label:'低鸣'|'高鸣'}`（目标砖的回响）；私密线索仍然一人一半：P1 看颜色（0..5），P2 看图案（0..2）。
  - 颜色 + 回响 → 3 个候选（3 图案）；图案 + 回响 → 6 个候选（6 色）；回响单独 → 18 个候选；颜色 + 图案 + 回响 → 唯一目标。必须合作。
- 私密线索只通过 `snapshotFor(slot)` 下发（`you` + `clue:{kind,value,label}`）；公共 `snapshot()` 与公共事件**不含** `target/clue/answer`，也不含颜色/图案名称（`echoHint` 是设计上公开的第三线索）。旧 19 项隐私测试保持通过；新测试额外校验 deep 公共快照/事件无私密线索、`echoHint` 单独 18 候选。
- 客户端：`.egx` 深水层（独立于 classic `.eg__shell`），36 格显示颜色渐变 + 图案 + 左下「低/高」回响徽章；右侧「私密线索」卡（自己的颜色/图案 + 搭档看到的种类）+「公开线索 · 回响」卡（低鸣/高鸣大字）+ 角色行 + 能量/技能 + 状态 + 方向键/确认。

### 2) 特殊砖（均不会被选为目标）
| 特殊砖 | 数量 | 效果 | 客户端 |
|---|---|---|---|
| 星辉砖 WILD | 1 | 万能位：一人站目标、另一人站星辉 → 命中（`round-clear.wild=true`，`wildUses++`）；**两人都站星辉不算** | 金色描边 + ✦ 徽章 |
| 跃迁砖 WARP | 2（成对） | 踩上立即传送到另一块（`warp {slot,from,to}`）；消耗移动冷却 | 青色虚线描边 + ⇄ 徽章 |
| 封印砖 SEAL | 2 | 不可进入（原地不动、不消耗冷却、无事件） | 去饱和 + 斜纹 + 「封」徽章 |

- 放置：先随机封印（2）→ 从「两人都可达」的格子中选跃迁（2）→ 再从最终可达格中选星辉（1）；全部避开双方起点，互不重叠。目标池只取「非特殊 + 未点亮 + 两人都可达（避开封印、按跃迁落点建模）」的砖，避免出现「角落被封印堵死」的不可完成回合（新增 `reachableFrom/reachableBoth`）。
- 移动：6×6 边界；封印不可入；踩跃迁落 partner；冷却 120ms（`clockMs`，定格期间照常走）；锁定后不能动；`acted` 置位。

### 3) 角色互换
- 第 5 回合开始（7/8 回合制都是第 5 回合；`DEEP_SWAP_ROUND=5`）：P1 改看**图案**、P2 改看**颜色**；公开 `roles:['pattern','color']`、`roleSwapped:true`，并广播一次 `role-swap {round:5, swapRound:5, roles}`。
- 线索仍只进各自私有快照；换位后 `clueFor` 按当前角色取 kind；客户端线索卡/角色行/互换横幅（「角色互换！第 5 回合起：P1 看图案 · P2 看颜色」）自动切换。
- 7 回合中第 5–7 回合、8 回合中第 5–8 回合都在互换状态下进行；单测与 E2E 均在换位后继续推导目标并通关。

### 4) 团队「回响能量」与技能
- 能量：初始 1、上限 5；每点亮一回合 +1；**同步共鸣**（两人锁定时刻差 ≤1000ms）再 +1（`round-clear {energy, sync}`）；失败/超时不改变能量。
- 技能（各花 1 能量，`{type:'skill', skill:'swap'|'freeze'}`；`skill {skill, by, round, energy[, freezeMs]}`）：
  - **换位 swap**（`Q` 键 / 手机按钮）：交换两人位置；两人都未锁定且不在同一格时可用；交换后重置移动冷却（可立刻走）；不改变锁定状态。
  - **定格 freeze**（`E` 键 / 手机按钮）：倒计时暂停 5 秒（`freezeRemainingMs` 快照公开）；`clockMs` 继续走（移动冷却/同步计时不受影响）；定格中不可再次定格（不叠加）；时间耗尽判定按有效 `elapsedMs`。
  - 能量不足 / 已锁定 / 同格 / 已在定格中 → 请求被忽略，无事件、不扣能量。
- 客户端：能量条 5 格 + `x / 5`；两个技能按钮（就绪时高亮）；HUD 倒计时旁「定格中 Ns」；换位/定格/跃迁/角色互换/失败/同步共鸣各有横幅与音效；`round-clear` 横幅显示「星辉万能位命中！」/「同步共鸣 · 能量 +2」/「能量 +1」。

### 5) 赛制与结算
- 深水模式：`standard` 7 回合 / 200000ms；`long` 8 回合 / 240000ms；`grid:6`；回合数/总时长由 `mode` 事件与快照 `totalRounds` 同步。
- 错误仍扣 5000ms、双方解锁；时间归零 `timeout`；点亮 `totalRounds` 块 `cleared`。
- 结算 `stats`（deep）：`coop:true`、`title`、`summary`（`7 / 7 回合全亮` / `点亮 x / 7 回合`）、`notes` 10 条：用时/剩余/失误/点亮 x/N/模式/回响能量 剩 E/星辉万能位命中 N 次/技能 换位×N · 定格×N · 同步共鸣×N；`mode:'deep'`、`modeKey`、`modeName`、`grid:6`、`rounds`、`cleared`、`errors`、`energyLeft`、`wildUses`、`swapUses`、`freezeUses`、`syncBonuses`、`swapRound:5`；失败时 `failed:true`。classic 结算字段与旧测试完全一致。
- 客户端结束层复用 `.eg__end`（深水时 z-index 提升到 80）：标题/摘要/notes 来自服务器；全亮时依次在深水灯砖上放光环；随后 App 结算层显示完整 notes（含「回响能量」「星辉万能位」「技能 换位×…」）。

## 操作
- 桌面（P1/P2 均可）：`WASD` / 方向键移动；`Enter` / 空格确认；`Q` 换位；`E` 定格；`1/2/3` 选难度；`Esc` 关规则。
- 手机：屏幕方向键 + 确认按钮；技能按钮可点；难度简报三按钮可点；窄屏单栏（棋盘在上、线索/回响/能量/技能/角色/状态/操作在下，可滚动）。
- 规则：classic 规则弹窗保留；深水有独立「规则」浮层（`.egx-rules`，Esc/点空白关闭）。阅读时计时不暂停。

## 测试与 E2E 证据
- 单元测试：`node --test tests/echo-grid.test.js` → **25/25 通过**（旧 19 项未改 + 新 6 项：deep 握手/6×6 三元组/隐私/回响候选数；线索与角色互换 + 7 回合通关；判定/星辉万能/双星辉失败/同步能量；跃迁/封印/边界/冷却/锁定/坏输入；技能/定格暂停/换位/同格/锁定/能量上限；标准 7 回合、长局 8 回合、超时、剩不足 5 秒失误、可复现与快照体积）。
- 真实双浏览器 E2E：`node public/art/games/quick-draw/e2e-echo2.mjs standard` 与 `... long`（脚本自起随机端口服务器；Playwright + 系统 Edge；**P1 = 桌面 1440×900 真实键盘 WASD/方向键/Enter/Q/E；P2 = 手机 390×844 真实触摸方向键/确认**；两人各自从自己私密线索 + 公开回响 + 公开灯阵推导目标，无任何服务器注入）→ **standard 与 long 均 PASS、0 console error / 0 pageerror**：
  - `standard`（7 回合 / 200s）：简报覆盖层 → P1 点击「标准回声」→ 双方进入 deep（6×6、36 砖、7 回合、能量 1、P1 颜色/P2 图案、回响公开一致、特殊砖 5 块）；R1 两人真实移动到目标并确认（同步共鸣 +2 能量）；R2 真实 `Q` 换位（位置互换、能量 −1）→ `E` 定格（倒计时暂停、能量 −1）→ 继续走位确认；R3/R4 正常；清掉 R4 后进入第 5 回合：双方 `roleSwapped:true`、P1 图案 / P2 颜色、`roles:['pattern','color']`，继续清 R5–R7；全程 7/7 回合全亮、0 失误；结束层「灯阵全亮 / 7 / 7 回合全亮 / 模式 标准回声 / 回响能量 剩 5 / 技能 换位×1 · 定格×1 · 同步共鸣×7」；App 结算层显示同一 notes；用时约 9–12s（含定格 5s 暂停）。
  - `long`（8 回合 / 240s）：同样双浏览器流程 → 8/8 回合全亮、`modeKey:'long'`、结算「模式 深水长局」「8 / 8 回合全亮」；用时约 12s。
  - 截图：`screenshots/echo-grid/season2/eg-00-briefing-desktop.png`、`eg-00-briefing-mobile.png`、`eg-01-round1-board.png`、`eg-01-round1-mobile.png`、`eg-02-round2-board.png`、`eg-02-round2-freeze-skill.png`、`eg-03-round5-roleswapped.png`、`eg-04-end-overlay.png`、`eg-04-end-mobile.png`、`eg-05-settlement.png`；long 对应 `egl-*`；报告 `last-run-echo2-standard.json`、`last-run-echo2-long.json`。
- 只读调试句柄 `window.__echoGrid.getState()`（version 2）：classic 返回旧字段 + `mode/briefing`；deep 返回 `mode:'deep', grid:6, tiles(36), clue(仅自己), echoHint(公开), special{wild,warps,seals}, energy, energyMax, freezeRemainingMs, roles, roleSwapped, swapRound, round, totalRounds, length, pos, locked, lit, remainingMs, elapsedMs, errors, over`；`root.dataset` 暴露 `mode / briefing / deepRound / deepEnergy / deepRole / deepEcho / phase / round / pos / locked / lit / clueKind / clueValue`。E2E 只读该句柄 + 真实输入，不写任何状态。

## 已知事项 / 备注
- 真实双人局：标准约 200s 上限、长局约 240s 上限；熟练配合 7 回合约 60–90s、8 回合约 70–110s；一局时间比旧 5×5 长，但错误/超时仍按 5s/归零处理。
- 客户端 classic 路径的 `applyClue` 仍按旧值域（0..4）；deep 线索在独立层校验（颜色 0..5 / 图案 0..2），互不干扰。
- 深水快照体积约 1.2–1.6KB（含 36 砖/特殊砖/公开回响/资源），< 4KB 测试断言；classic 仍 < 2KB 旧断言。
- 特殊砖位置随机（`ctx.rng` 可复现）：同一 seed 同灯阵/特殊砖/目标；星辉/跃迁不会落在不可达孤岛；封印仍可能把某个普通格围成孤岛（该格永不成为目标，玩家也进不去，属正常障碍）。
- 定格只暂停倒计时（`elapsedMs`），不暂停移动冷却与同步计时（`clockMs`）；定格中仍可移动/确认/换位；换位/定格后能量不会为负（服务器校验）。
- 难度简报 8 秒自动标准回声；若服务器未响应（旧服务器/断线），客户端最多重试 5 次后保留简报，可再点按钮重试（按钮在重试耗尽后仍可点，点击会重新发送）。
- 旧 `echo-grid` 没有独立 E2E 脚本；本季新增的双浏览器 E2E 放在 `public/art/games/quick-draw/e2e-echo2.mjs`（开发工具目录统一由 quick-draw 持有，不新增共享文件）。
- 未改动共享文件：`game-meta.js / app.js / roomManager.js / server/app.js / index.html / arcade.css / zones.css / README.md / docs/Q*.md`。

## 建议写入 `public/js/game-meta.js` 的元数据（交给 lead 落盘；不改共享文件）
- `tagline`: `6×6 第三维回响：颜色、图案、回响三样合起来才看得见目标；换位、定格、角色互换与特殊砖。`
- `description`: `双人合作解谜升级：6×6 灯阵，多出公开的第三维线索「回响」（低鸣/高鸣）。你只看到颜色或图案的一半，搭档看到另一半，第 5 回合起两人互换线索；颜色 + 图案 + 回响 才唯一确定目标。星辉万能位、成对跃迁、封印障碍；点亮攒团队「回响能量」，同步锁定再 +1，可花能量换位或定格倒计时 5 秒。标准 7 回合 200 秒 / 深水长局 8 回合 240 秒，也可选经典 5×5。`
- `tags`: `['双人合作', '解谜', '第三维线索', '角色互换', '团队技能']`
- `meta`: `6×6 / 7–8 回合 / 回响线索 / 换位·定格 / 可切经典`
- `controlDesktop`: `WASD/方向键移动 · Enter/空格确认 · Q 换位 · E 定格 · 1/2/3 选难度`
- `controlMobile`: `屏幕方向键移动 · 点「确认」· 技能按钮可点 · 难度简报三选一`
- `rules`（建议 6 条）：
  1. `6×6 灯阵：每格有颜色、图案、回响（低鸣/高鸣）。回响公开给所有人；你只看到颜色或图案其中一样，搭档看到另一样。`
  2. `颜色 + 图案 + 回响 = 唯一目标砖；两人都站到目标并确认才点亮。错了扣 5 秒并解锁。`
  3. `特殊砖：星辉（✦）万能——一人在目标、一人在星辉也算命中（两人都在星辉不算）；跃迁（⇄）踩上会传送到另一块；封印（封）不能进入。特殊砖永不作目标。`
  4. `第 5 回合起两人互换线索：P1 看图案、P2 看颜色。`
  5. `点亮一回合 +1 回响能量（初始 1、上限 5），两人在 1 秒内先后确认再 +1；可花 1 能量：换位（Q）或定格（E，倒计时暂停 5 秒）。`
  6. `标准回声 7 回合 200 秒 / 深水长局 8 回合 240 秒；时间耗尽灯阵熄灭。结算显示模式、回响能量、星辉/技能/同步统计。`
- `title/en/genre/genreEn/zone/long/save/accent/accent2/cover/music/no` 均保持旧值。

## 文件
- `server/games/echo-grid.js`（classic + deep：6×6/回响/特殊砖/角色互换/能量技能/握手/结算）
- `public/js/games/echo-grid.js`（classic 保留 + `.egx` 深水层/briefing/规则浮层/输入/debug）
- `public/css/games/echo-grid.css`（classic 保留 + `.egx*` / `.egx-brief*` / `.egx-rules*` 样式）
- `tests/echo-grid.test.js`（25 项）
- `docs/season2/echo-grid.md`（本文件）
- E2E/截图：`public/art/games/quick-draw/e2e-echo2.mjs`、`screenshots/echo-grid/season2/`、`last-run-echo2-*.json`
