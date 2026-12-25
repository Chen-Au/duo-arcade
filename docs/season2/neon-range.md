# 霓虹靶场 NEON RANGE · Season 2「深水靶场」交付文档

> 归属：`server/games/neon-range.js`、`public/js/games/neon-range.js`、`public/css/games/neon-range.css`、`tests/neon-range.test.js`、`docs/season2/neon-range.md`、`test-results/season2/neon-range/**`。
> 未改共享文件（game-meta / app.js / roomManager / README / index / audio 等）；元数据最终文案见文末，由 lead 写入 `public/js/game-meta.js`。

## 0. 一句话

把「60 秒点普通靶」升级为 **三阶段 · 多靶种 · 补给增益 · 主动超载 · Fever 连击狂热** 的深水靶场；旧 43 项测试（默认 classic 模式）零断言改动全部保留，真实 App 客户端通过开局握手自动进入 S2。

## 1. 新系统清单（对应的 brief 要求）

| brief 要求 | 实现 |
|---|---|
| ≥3 种新靶种 | **盾靶**（2 击：先破盾、再得分）、**炸弹靶**（误击 -12 分/断连/清 Fever，自然过期无惩罚）、**分裂靶**（命中分裂 2 个小靶 `mini`，可再打）、**Boss 靶**（40s 后登场，6 血，击破高分） |
| 2–3 种补给/技能，至少 1 个主动 | 补给 **连发**（5s，射速 120→66ms）、**双倍**（6s，得分 ×2）、**磁力**（6s，命中容错 +26px）；主动技能 **超载**（充能 100 后按 `空格/E` 或点右下按钮触发 5s：得分 ×1.5、射速 72ms、**空枪不断连击**） |
| 60 秒分阶段 + Fever | 三阶段：**热身 0–20s → 提速 20–40s → Boss 狂潮 40–60s**（20s/40s 仍发旧 `speed-up` 事件；阶段 2 金靶概率 14%→24%、保底 6.5s→4.8s、Boss 每 3s 可重刷至 52s）；**Fever**：每满 15 连击触发，6s 内得分 ×1.5，断连提前结束，可反复触发并统计次数 |
| 同分金靶加时 | 保留：60s 同分 → 10s 中央金靶，先命中者胜；10s 无人命中仍平局；加时清空补给/Boss 计划，Fever/超载/双倍按剩余时间继续 |
| 结算更多数据 | 12 行：得分、命中、最高连击、命中率、金靶命中、盾靶击破、Boss 击破、炸弹误击、Fever、超载、补给、空枪；结构化字段含各靶种计数（含破盾、分裂、小靶、Boss chip）、Fever/超载次数、补给分类统计、阶段等 |
| 公平/防作弊 | 服务端权威；只信 `{type:'shoot',x,y}` 到达时刻判定；S2 新增 `{type:'mode',mode:'s2'}` 握手与 `{type:'activate',skill:'overdrive'}`；射速/充能/得分/血量全部服务器计算，客户端字段一律忽略 |
| 兼容旧 43 测试 | 无 mode 输入 → 保持 `classic`（Season 1 逻辑、快照 v1、结算旧 rows 完全不变）；旧 43 项断言零改动全过 |

## 2. 机制细则（服务端权威）

### 2.1 模式握手

- 新客户端（真实 App 渲染器）在预卷后收到首帧 `game:state` 起，每 120ms 发送 `{type:'mode', mode:'s2'}`，直到快照出现 `v:2, mode:'s2'`。
- 服务器仅当 **仍为 classic、处于 playing、常规已过时间 ≤ 1.5s、双方均未开火（shots 都为 0）** 时接受并调用 `switchToS2()`；否则静默忽略（幂等）。切换时清理已生成的 classic 光靶，重置生成/补给计时并广播 `mode` 事件。
- 真实 App 中握手约 22ms 完成（E2E 实测）；若握手失败（极端网络/双方已抢开空枪），服务器继续 classic，客户端读取快照 `v:1` 后保持 Season 1 提示与 HUD，整局仍可正常完成（优雅降级）。
- S2 创建时也可由测试/内部通过 `createNeonRange({mode:'s2'})` 直接进入（仅 ctx，不暴露给客户端输入）。

### 2.2 靶种表（S2）

| kind | 半径 | 基础分 | 寿命 | 规则 / 效果 | 视觉（Canvas） |
|---|---|---|---|---|---|
| `normal` | 34 | 10 | 1.2–2.4s | 同旧 | 旧红靶 |
| `gold` | 44 | 30 | ≤2.4s，唯一，保底 | 同旧；阶段 2 概率/保底增强 | 旧金靶 |
| `shield` 盾靶 | 40 | 24（仅第 2 击） | 1.7–2.9s | 每位玩家独立 2 击：第 1 击 `broke:true`、0 分但算命中且连击 +1、充能 +6；第 2 击得分、充能 +8；完成后该玩家不可再打 | 青色盾牌 + 剩余击数「2/1」+ 裂纹 + HP 点 |
| `bomb` 炸弹靶 | 35 | -12（分数不低于 0） | 0.9–1.5s | 误击：扣分、连击清零、清 Fever、`misses+1`、`kinds.bomb+1`、立即爆炸移除；不算命中、不加连击；自然过期无任何惩罚 | 黑红炸弹 + 引信火花 + 大 X + 「-12」+ 红色警示环 + 下方「炸弹靶·别打」标签 |
| `split` 分裂靶 | 36 | 14 | 1.3–2.3s | 命中后原地分裂 2 个 `mini`（每人独立触发；同屏小靶上限 8） | 紫色双核细胞 + 中缝锯齿 +「分裂靶·打中分 2」标签 |
| `mini` 小靶 | 21 | 8 | 0.9s | 分裂产物；不再分裂；每人独立命中一次 | 粉色小光球 + 数字 8 |
| `boss` Boss 靶 | 60 | 8 × 5 次 + 70 击破 | 7.0s | 阶段 2 限定；每位玩家独立 6 格血：前 5 击每击 8×倍率，第 6 击 70×倍率并 `boss-down`；击破后立即移除，3s 后（若 <52s）重刷；过期满 7s 也 3s 后重刷；同屏最多 1 个 | 大型红金装甲核心 + 6 段 HP 弧 + 旋转警示齿 + 自己剩余血量数字 + 对手细环 +「BOSS」牌 |

- 生成：在 classic 基础上，金靶判定后按阶段从 `KIND_MIX` 选择新靶种（普通节拍，Boss/小靶不占 `maxAlive` 名额）：
  - 阶段 0：盾 16% / 分裂 13% / 炸弹 9%（其余 normal）
  - 阶段 1：盾 18% / 分裂 16% / 炸弹 12%
  - 阶段 2：盾 18% / 分裂 18% / 炸弹 13%
- 金靶唯一与保底沿用旧规则；阶段 2 额外提升（`GOLD_CHANCE_PHASE2=0.24`、`GOLD_PITY_PHASE2_MS=4800`）。
- 阶段时间：`PHASE_AT_MS = [0, 20000, 40000]`，事件 `phase {phase,name,label,at}`；首个 Boss 在 ≥40.4s 生成（进入阶段 2 的当 tick 不扣 400ms 延迟）；52s 后不再刷新新 Boss。

### 2.3 补给（拾取 / 自动生效）

- 生成：首次 4.8s，之后每 6.2–8.2s 尝试，同屏最多 2 个；半径 30，存活 3.8s；位置避开靶场边界与光靶；事件 `pickup-spawn {id,kind,x,y,r,life}`。
- 拾取：射击落在补给 `r + 容错` 内且（无更近可命中光靶，或补给更近）→ 拾取；每位玩家独立（`got:[0|1,0|1]`，双方都拾取后移除）。拾取计入 `shots++ / hits++`、连击 +1、充能 +4、不加分；事件 `pickup {slot,id,kind,durationMs,combo,charge,...}`。
- 效果（个人，可刷新不可叠层；快照 `buffs[slot] = {rapid,double,magnet}` 剩余 ms）：

| 补给 | 时长 | 效果 |
|---|---|---|
| `rapid` 连发 | 5000ms | 射速冷却 120 → **66ms**（客户端点击节流 74ms / 按住 80ms） |
| `double` 双倍 | 6000ms | 所有得分 ×2（与连击、Fever、超载乘算后 `Math.round`） |
| `magnet` 磁力 | 6000ms | 命中/拾取容错 `HIT_SLACK` 18 → **44**（+26px） |

### 2.4 主动技能「超载」Overdrive

- 命中积攒充能：普通/金/分裂/小靶/Boss 单次 +8；破盾 +6；击破 Boss +14；拾取补给 +4。上限 100，满 100 广播 `charge-full {slot}`。
- 玩家输入 `{type:'activate', skill:'overdrive'}`（`skill:'od'` 亦接受）：仅当充能 =100 且未在生效时通过（否则忽略，无惩罚）；生效后充能归 0，5s 内：**得分 ×1.5、射速冷却 72ms、空枪不中断连击且不清 Fever**；事件 `overdrive {slot,ms,combo,fever,score}`。重复激活无效。
- 结束后恢复基础冷却 120ms，空枪重新会断连击。

### 2.5 连击、Fever 与计分

- 连击：命中（含破盾、拾取、Boss chip、小靶）先 +1 再计分；空枪（非超载）清 0；过速/坏输入不计空枪、不断连击（沿用旧规则）。
- 基础连击倍率沿用旧公式 `1 + min(combo,10) × 0.1`（上限 ×2.0），`hit.mult` 仍只表示该倍率。
- 最终得分 = `Math.round(base × 连击倍率 × (Fever?1.5:1) × (双倍?2:1) × (超载?1.5:1))`。
- **Fever**：连击达到 15 的倍数（15/30/45…）即触发，`feverUntil = activeMs + 6000`、`feverCount+1`，广播 `fever {slot,combo,ms}`；空枪/炸弹使连击清零时 Fever 提前结束；时间到期广播 `fever-end {slot,reason:'time'}`；连击保留，后续按当前连击倍率计分。
- 加时：`beginOvertime` 清光靶/补给、停 Boss；中央金靶 10s；命中金靶直接 `finish(slot,{overtime:true,golden:true})`；加时内仍可触发超载/Fever 计分。
- 每个玩家独立命中/血量/增益；双方共享同一套光靶与补给位置。

### 2.6 结算（S2）

`result = { winner: 0|1|null, reason:'finished', stats }`，`stats` 在旧字段（`summary/score/hits/shots/misses/maxCombo/accuracy/goldHits/overtime/matchMs/overtimeMs/durationMs`）外增加：

- `s2:true, mode:'s2'`
- `rows`（12 行，App 直接渲染）：得分、命中、最高连击、命中率、金靶命中、盾靶击破、Boss 击破、炸弹误击、Fever、超载、补给、空枪
- `kinds[2] = {normal,gold,shield,shieldBreaks,split,mini,bomb,boss,bossDown}`
- `fever[2]`、`overdrive[2]`、`pickups[2] = {rapid,double,magnet}`
- `shieldBreaks[2]`、`splits[2]`、`bombs[2]`、`bossKills[2]`、`stageReached`、`stages:['热身','提速','Boss 狂潮']`

### 2.7 事件一览（S2 新增）

`mode`、`phase`、`pickup-spawn`、`pickup`、`bomb`、`split`、`boss-spawn`、`boss-down`、`fever`、`fever-end`、`overdrive`、`charge-full`；旧事件 `match-start / golden-target / speed-up / final-ten / hit / miss / reject / time-up / overtime-start / match-over` 保留。`hit` 事件 S2 额外字段：`fever/double/overdrive/charge/broke/down/hp`（多击靶）。`miss` 增加 `saved`（超载保连）与 `combo`。

## 3. 输入协议 / 公平 / 快照

- 客户端 → 服务器（服务器只读这些）：
  - `{type:'shoot', x, y}`：x/y 归一化 0..1（左上为 0）；非法类型/NaN/Infinity/越界/非数字全部忽略，不计数、不断连击；附带 `score/combo/charge` 等字段一律忽略。
  - `{type:'activate', skill:'overdrive'|'od'}`：服务器校验充能与是否生效中。
  - `{type:'mode', mode:'s2'}`：窗口期内切换模式；`mode:'classic'` 等不能从 s2 降级。
- 射速以服务器收到时刻判定（`ctx.now` 注入）：基础 120ms / 连发 66ms / 超载 72ms / 两者 60ms；<24ms 连点洪泛静默丢弃；过速拒绝按 150ms 节流广播 `reject`；时钟倒退视为重置（与旧规则一致）。
- 快照：classic 保持 v1 原结构零新增字段；S2 为 `v:2, mode:'s2'`，新增 `pickups`、`stage/stageName`、`buffs[2]`、`fever[2]`、`charge[2]`、`overdrive[2]`；多击靶带 `hp:[剩余P1,剩余P2]`。E2E 60 秒实测最大快照 **1439 字节**（单元测试压满 6 靶 + 2 小靶 + Boss + 2 补给 + 全增益后仍 < 4096 字节上限，见 `S2 快照体积/字段` 用例）。
- 目标数量上限：普通靶按档 `maxAlive`（4/5/6）+ 至多 1 Boss + 至多 8 小靶；补给至多 2；事件长度 < 600 字节；所有对象可 JSON 往返。
- 服务端只使用 `tick` 累计时间（`elapsed/activeMs`）与注入 rng，不依赖 wall clock 做计时（`now` 仅射速判定）；同种子两实例逐 tick 快照/事件一致（有测试）。

## 4. 客户端表现（真实 App 渲染器）

- **握手**：`onState` 首帧 v1 即发送 mode；`v2` 后停止重试并切换 S2 提示/按钮；`mode` 事件也用于即时切换提示。
- **HUD**：沿用旧比分/连击/时钟；新增
  - 阶段胶囊「热身 / 提速 / BOSS」（当前高亮，已完成描金；`data-s2="0"` 时隐藏）
  - 各玩家增益小标签（连发/双倍/磁力/超载带剩余秒数，FEVER 脉动；仅激活时显示并自动换行）
  - 右下圆形「超载」按钮：conic-gradient 充能环（`--charge-deg`）、就绪发光抖动（`is-ready`）、生效中金环（`is-active`）、未就绪点击 `ui-error` 提示；桌面按 `空格/E`（或聚焦按钮 Enter）触发；手机点按按钮触发。
- **新靶种绘制**：`drawShieldTarget / drawBombTarget / drawSplitTarget / drawMiniTarget / drawBossTarget / drawPickups`，沿用旧靶的椭圆映射、拖尾、时间弧、命中徽章与粒子/震屏体系；旧 `normal/gold` 的 `drawTarget` 完全未改。
- **反馈**：拾取、破盾、分裂、炸弹误伤、Boss 登场/击破、Fever、超载、阶段切换、充能满均有飘字/环形波/闪光/震屏/音效（复用现有 SFX 预设：`hit/goal/explode/alarm/powerup/combo/splat/spawn/ui-ready/ui-tick/ui-error/fail/whoosh/miss` 等，无新增音频文件）。屏幕边缘叠加 Fever（洋红/金）、超载（金白）、阶段 2（红色警戒 + 场内斜纹）。`prefers-reduced-motion` 下震屏减弱，CSS 动画缩短，保留静态提示。
- **输入与布局安全**：`computeLayout` 为超载按钮预留停靠区（桌面/横屏 78px，竖屏 68px，矮横屏 58px），靶场底边永远高于按钮顶边，光靶不会被按钮挡住导致点不到；竖屏提示条左移收窄避开按钮。客户端本地开火节流随增益自适应（125/74/80/68ms 等，始终 ≥ 服务器冷却）。
- **只读诊断口** `window.__neonRange`（冻结对象，无任何改分/改时间/跳过结算方法）：新增 `get s2()`（active/mode/stage/stageName/targetKinds/pickups/charge/feverRem/overdriveRem/buffs/fireGapMs/overdriveReady）、`get pickups()`、`targets` 增加 `hp`、`hud` 增加 mode/v/stage/buffs/fever/charge/overdrive。
- **优雅降级**：如果服务器快照始终 v1（握手被拒或旧服务器），渲染器不显示超载按钮、不显示阶段胶囊，继续按 Season 1 HUD 正常运行。

## 5. 测试

命令：`node --test tests/neon-range.test.js` → **63 tests / 63 pass / 0 fail**（日志：`test-results/season2/neon-range/unit-test.log`）。

- 旧 43 项：断言零改动，全部保留通过。
  - 测试夹具仅有兼容性增强：`makeHarness` 创建后丢弃建局 `match-start` 事件（旧断言不受影响；`match-start` 仍由第 1 项元数据测试直接验证）、支持 `mode` 选项；`makeTarget` 增加默认 `prog:[0,0]`、`hpMax:1` 字段；新增 `S2` 常量导入与 `s2Quiet/s2Targets/s2Pickups` 辅助。
  - classic 路径代码未变：无 mode 时 `snapshot()` 仍返回 v1 原字段、`input` 仍只认 `shoot`、`recordShot/tick/finish` 旧逻辑原样（S2 用独立 `s2Tick/recordShotS2/snapshotS2/buildStatsS2` 分支）。
- 新增 20 项 S2 测试（tests/neon-range.test.js 第 1537 行起）：
  1. S2 握手（1.5s 窗口 / 已开火拒绝 / 非法 mode / 幂等）
  2. 盾靶两击与独立血量
  3. 分裂靶 + 2 小靶（属性/边界/900ms 过期/不再分裂）
  4. 炸弹靶扣分/断连/不计命中/立即移除/自然过期无惩罚/不为负
  5. Boss 6 血计分、boss-down、移除、3s 重刷计划、每人独立血量
  6. 三阶段事件与时间、Boss 自然出现/过期重刷
  7. 补给自然生成（4.8s、rng0.5→双倍、3.8s 过期）
  8. 连发补给（70ms 可开火、35ms 拒绝、到期 80ms 拒绝、对手独立拾取）
  9. 双倍补给（×2、到期失效、对手不受影响）
  10. 磁力补给（+26 容错、对手/到期空枪）
  11. 超载充能/charge-full/激活/清空/重复无效
  12. 超载效果（72ms、×1.5、空枪保连、到期恢复、对照空枪断连）
  13. Fever 15 连击触发/16 保持/空枪断 Fever/重新 15 连击再触发
  14. Fever 6s 时限与到期后计分
  15. Fever × 双倍 × 超载 × 连击满倍乘算（90 分）
  16. 金靶狂潮概率（14% vs 24%）与阶段 2 保底 4.8s
  17. S2 加时（P2 金靶绝杀 / 0:0 加时平局）与结算 12 行/结构化字段
  18. 自然 60 秒对局（种子随机 + 自动玩家）：事件白名单、结算一致、快照 <4096B、同种子两实例逐 tick 一致
  19. S2 坏输入/防作弊（畸形/越界/非法 slot/伪造 activate/分数/连击/额外字段/不可降级/classic activate 无效）
  20. S2 快照体积/字段（6 靶 + 2 小靶 + Boss + 2 补给 + 全部增益 < 4096B，JSON 往返）

## 6. E2E（真实 App · 双浏览器 · 完整 60 秒）

- 端口：**3940**（`PORT=3940 node server/index.js`，独立于 3888 与其它 owner 的 3941/3930 等）。
- 脚本：`test-results/season2/neon-range/e2e-neon-range-s2.mjs`（Playwright-core + 系统 Edge，headless）。
- 设备：A = 1440×900 桌面鼠标；B = 390×844 触屏手机（`isMobile, hasTouch`）；真实建房（房号 NRZT）/加入/选台/双方准备/开局，**真实 60 秒计时不加速**（脚本自动打靶：A 用鼠标点击、B 用 `touchscreen.tap`；A 按空格触发超载、B 点超载按钮；自动避开炸弹靶；有加时则继续打）。
- 结果（`e2e-report.json` / `e2e-result.json` / `e2e-console.log` / `e2e-run.log`）：
  - 全部 18 项检查 PASS（含零失败请求），`errors=[]`（0 console error / 0 pageerror / 0 failed request），服务器日志 0 错误。
  - S2 握手确认 **22ms**；全程快照 `v=2, mode='s2'`（badSnapCount=0）；最大快照 **1439 字节**。
  - 观测到的靶种：normal / gold / shield / bomb / split / mini / boss 全部出现并被击中（Boss 3 次击破：阿电 3 / 小霓 0）。
  - 补给：double 17、rapid 16、magnet 6 次采样；双方均拾取并获得增益（buffs 采样 >1000）。
  - Fever 触发：阿电 12 次 / 小霓 11 次；超载：阿电 10 次 / 小霓 10 次；双方充能均达 100。
  - 最终比分 **阿电 11136 : 小霓 10330**（约 61.6s，无加时）；结算层双方均显示 12 行 S2 数据（得分/命中/最高连击/命中率/金靶/Boss/炸弹/Fever/超载/补给/空枪），手机端无横向溢出（`docW=390`）。
  - 截图（同目录）：`desktop-start.png`、`mobile-start.png`、`desktop-stage2-speed.png`、`desktop-stage3-bossrush.png`、`mobile-stage3-bossrush.png`、`desktop-shield-broken.png`、`desktop-split.png`、`desktop-bomb.png`、`mobile-bomb.png`、`desktop-pickup.png`、`mobile-pickup.png`、`desktop-buff.png`、`mobile-buff.png`、`desktop-fever.png`、`mobile-fever.png`、`desktop-overdrive-ready.png`、`mobile-overdrive-ready.png`、`desktop-overdrive.png`、`mobile-overdrive.png`、`desktop-boss.png`、`mobile-boss.png`、`desktop-result.png`、`mobile-result.png`。
- 运行方式：先启动服务器 `PORT=3940 node server/index.js`，再 `node test-results/season2/neon-range/e2e-neon-range-s2.mjs`。

## 7. 建议写入 `public/js/game-meta.js` 的最终文案

```js
{
  id: 'neon-range',
  no: '10',
  title: '霓虹靶场',
  en: 'NEON RANGE',
  zone: 'short',
  long: false,
  save: false,
  genre: '双人射击',
  genreEn: 'TARGET SHOOTER',
  tagline: '六十秒，把整条街的灯都打亮。',
  description:
    '同一套深水靶场，两台设备各打各的命中。盾靶要两枪、炸弹靶别碰、分裂靶会下崽、Boss 六格血；拾取连发/双倍/磁力补给，攒满充能主动开超载，15 连击点燃 Fever。热身、提速、Boss 狂潮三阶段，60 秒分高者胜，同分进 10 秒金靶加时一枪定胜负。',
  tags: ['1V1', '瞄准射击', '60 秒', '多靶种', 'Fever'],
  meta: '60 秒 / 三阶段 / 同分金靶加时',
  accent: '#ff6b6b',
  accent2: '#ffd84d',
  cover: '/art/covers/neon-range.svg',
  music: 'ink',
  controlDesktop: '鼠标瞄准 · 左键开火/按住连发 · 空格/E 或点右下按钮触发超载',
  controlMobile: '点按光靶/补给开火 · 点右下「超载」按钮 · 避开炸弹靶',
  rules: [
    '60 秒三轮：热身（0–20s）→ 提速（20–40s）→ Boss 狂潮（40–60s，金靶概率提升、Boss 登场）。',
    '普通靶 10 分、金靶 30 分；盾靶要打 2 次（先破盾再得分）；分裂靶打中会分出 2 个小靶；炸弹靶误击扣 12 分并断连击（别打，它会自己消失）；Boss 6 格血，击破得高分。',
    '打掉「连发 / 双倍 / 磁力」补给获得限时增益；命中积攒充能，满 100 后按空格/E 或点右下按钮开启 5 秒「超载」：得分 ×1.5、射速更快、空枪不断连击。',
    '连击每满 15 触发 6 秒 Fever（得分 ×1.5，断连提前结束）；连续命中提升连击倍率（上限 ×2.0），空枪会中断连击。',
    '时间到分高者胜；同分进入 10 秒金靶加时，先命中中央金靶者获胜，10 秒无人命中则平局。',
  ],
}
```

（`cover/music/accent/no/zone/genre/genreEn` 保持现状即可；`music:'ink'` 沿用；无新音频/图片资源。）

## 8. 已知项 / 边界说明

- `game-meta.js`、README、QA 文档未改（按分工由 lead 更新）；当前 App 规则弹窗可能仍显示 Season 1 文案，不影响实际 S2 玩法。
- 真实 App 自动进入 S2；S2 的旧模式兼容只在服务器单测/旧客户端场景使用（客户端无手动切回 classic 的入口）。
- E2E 自动玩家为避免不可控掉分，**从不点击炸弹靶**；炸弹误击扣分/断连/清 Fever 与「0 分不为负」由单测直接验证；真实玩家误击路径在客户端有 `bomb` 事件处理与视觉/音效反馈。
- E2E 为真实 60 秒计时（未加速）；双方自动玩家命中率很高（99%/96%），Fever/超载触发次数较多，属于脚本级上限展示；真人节奏会更低。
- 竖屏下光靶沿用旧版 `W=1000,H=600 → 取景宽高` 的椭圆映射（竖屏取景 1:1 会略纵向拉长），这是 Season 1 既有表现；新靶种采用同样映射以保持两端位置一致（服务器坐标/判定仍为逻辑圆形，横竖屏公平一致）。
- 补给「连发」期间客户端本地开火节流 74ms、服务器 66ms；网络抖动极大的情况下仍可能偶发 `reject`（有节流提示，不算空枪不断连击）。E2E 中未观察到异常。
- 音频仅复用现有预设与 `ink` 音乐，无新增资产；若 audio-dev 后续扩展新预设可替换 `splat` 等占位音色。
- 分包/重开：结算由 App 统一负责（再来一局/回大厅），渲染器 `onOver` 只做场内氛围与统计摘要展示；`destroy()` 清理所有监听（含 keydown 与超载按钮）、rAF、定时器、pickups 与调试口。
