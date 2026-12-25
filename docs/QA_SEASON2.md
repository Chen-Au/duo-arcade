# 双人电玩街 · Season 2「深水夜街」验收记录

> 日期：2026-12-25（Asia/Shanghai）  
> 范围：11 款旧机台深度升级 + 3 款新机台 + 14 卡 UI + 3 首新 BGM / 7 个新 SFX。  
> 对应设计：[`docs/SEASON2_BRIEF.md`](SEASON2_BRIEF.md)；每款完整机制与已知项：[`docs/season2/`](season2/)。  
> 独立 QA 审计快照（07:48–08:05）：[`test-results/season2/audit/REPORT.md`](../test-results/season2/audit/REPORT.md)。该报告记录了收尾过程中的 P0/P1；其中 `dumpling-home` 的 `hubOpen`、`neon-range` 客户端接线等已在本记录对应的最终状态前修复。

## 1. 最终结论

| 项目 | 结果 |
|---|---|
| 全量单测 / 集成 | **583 / 583 通过**（自有 14 款 516 + 平台/集成 16 + 并行线外部测试 51） |
| 14 卡首页 + 14 局开局冒烟 | **16 / 16 通过**，0 console / page / HTTP 错误 |
| 旧四款 + 14 卡回归 E2E（`npm run test:e2e`） | **23 / 23 通过**，0 console error / 失败请求 |
| 14 款 Season 2 机制 E2E | 见 §3；14 款都有独立真实双浏览器/双设备证据（长线 3 款为存档菜单 + 新篇章；dumpling/style 合并脚本 31/31） |
| 3 款新游戏 | 单测 33 / 50 / 36，全部真实双浏览器完整对局并结算 |
| 音频 | QA **70/70**、App 检查 **21/21**；3 新 BGM + 7 新 SFX；旧 4 曲 / 旧 36 预设未回归 |
| UI | 14 卡（3 长 11 短）、14 封面 0 破图、1920/1440/390 无横向滚动、NEW 角标、新游戏规则弹窗齐全 |
| 旧档 / 旧流程 | 长线 3 款旧档兼容；旧 11 款旧测试断言保留（个别新增机制需要 mode/握手，旧路径保持 classic） |

## 2. 自动测试

命令：`node --test tests/*.test.js`（QA 在 07:53 复跑 583/583；最终 lead 复跑记录见 §7）

| 游戏 | 测试数 | 说明 |
|---|---:|---|
| neon-rink | 51 | 旧 42 + 新 9：超载 / 分裂 / 冻结 / 场地事件 / 结算 |
| neon-drift | 35 | 旧 24 + 新 11：3 赛道 / 3 车型 / 选道 / 连击氮气 / 机关 / 结算 |
| ink-rush | 22 | 旧 11 + 新 11：3 武器 / 3 地图 / 墨核 / 连涂 / 结算 |
| beat-duel | 39 | 旧 21 + 新 18：双曲 / 选曲 / Hold / FEVER / 旧曲兼容 |
| quick-draw | 34 | 旧 22 + 新 12：7 回合规则轮换 / 双枪 / 静音 / 专注稳手 / 赏金 |
| echo-grid | 25 | 旧 19 + 新 6：6×6 回响 / 特殊砖 / 角色互换 / 团队技能 / 隐私 |
| neon-range | 63 | 旧 43 + 新 20：握手 / 盾炸弹分裂 Boss / 补给 / 超载 / Fever / 阶段 |
| star-isles | 37 | 旧 28 + 新 9：星链 / 星灵技能 / 守护者试炼 / 碎片星级 / 旧档 |
| neon-duo | 33 | 旧 24 + 新 9：第二幕 2 关 / 敌人 Boss / 借力跳 / 合体冲刺 / 评价 / 旧档 |
| dumpling-home | 28 | 旧 18 + 新 10：访客 / 商店 / 性格天赋 / 结局 / 小游戏 / 旧档 |
| style-lab | 30 | 旧 21 + 新 9：评委 / 灵感卡 / 外套 / 终场大秀 / 隐私 |
| night-kitchen | 33 | 3 晚 / 7 菜谱 / 火候 / 合勺 / 事件 / 升级 / 三星 / 强制双人 |
| starport-guard | 50 | 寻路 / 索敌 / 克制 / 波次 / Boss / 强化 / 共鸣 / 技能 / 整局 |
| neon-gambit | 36 | 选边隐私 / 回合 / 棋子技能 / 手牌 / 金库 / 超时 / 防作弊 |
| 平台 / 集成 | 16 | server / save-store / platform-saves / platform-season2（14 款目录、文件、插件、客户端 import） |
| 并行线外部 | 51 | adventure-levels 12 + borrowed-wonders 39（不属本交付） |
| **合计** | **583** | 全部通过 |

> 长线测试使用临时存档 / 内存 store，不写正式 `server/data_local/saves.json`；所有新测试均使用固定步长 / 可注入 rng，不依赖真实计时器。

## 3. Season 2 真实浏览器 E2E 证据

统一环境：系统 Edge（headless）+ playwright-core；A 桌面 1440×900，B 手机 390×844（触屏）；真实 App 建房 / 加入 / 选台 / 准备 / 开战 / 预卷 / 结束层；除非注明，0 console error / pageerror / 失败请求。

| 游戏 | 结果 | 证据位置 |
|---|---|---|
| neon-rink | E2E 25/25；超载 / 能量条 / 冻结 / 场地事件 / 新结算 | `screenshots/neon-s2/`、`rink-e2e-summary.json` |
| neon-drift | E2E 46/46；另键盘选道 7/7；3 赛道 / 选道 / 连击 / 机关 / 结算 | `screenshots/neon-s2/`、`drift-e2e-summary.json` |
| ink-rush | E2E 33/33（真实 60s，A 键鼠 + B 真实触控）；3 武器 / 地图 / 墨核 / 连涂 / 9 行结算；三地图渲染冒烟 | `test-results/season2/ink-rush/` |
| beat-duel | 新曲完整局 20/20；手机 9/9；旧曲默认流程 13/13；选曲 / Hold / 提前松开 BREAK / FEVER | `screenshots/beat-duel-s2/`、`docs/season2/beat-duel.md` |
| quick-draw | qd / qd-focus / qd-mobile 三场景 PASS；7 回合 5:4、双枪 / 静音 / 赏金 / 逆风 / 赏金决胜、稳手挡枪、手机触摸 | `screenshots/quick-draw/season2/` |
| echo-grid | 标准回声（7 回合）与长局（8 回合）均 PASS；6×6 / 回响 / 特殊砖 / 角色互换 / 换位 / 定格 / 隐私 | `screenshots/echo-grid/season2/` |
| neon-range | 18 项全 PASS（真实 60s 不加速）；7 种靶全部出现并命中、3 类补给、Fever 12/11、超载 10/10、Boss 击破；0 错误 | `test-results/season2/neon-range/`（23 图） |
| star-isles | 新内容 E2E 39/39（星链桥→守护者试炼→信标→结算）；旧档 E2E 13/13；手机 8/8 | `test-results/season2/`、`docs/screenshots/season2/` |
| neon-duo | 同套 E2E（第 7→8 关→第二幕全通→回第一幕）；旧档续玩；手机 8/8 | 同上 |
| dumpling-home | 合并 E2E 31/31（与 style-lab 同一脚本）：旧档读取 / 访客选择 / 商店升级 / 消耗品 / 手账与 8 结局图鉴 / 接接乐 / 手机无横滚；0 console/page/HTTP error | `test-results/season2/cosy/`、`docs/season2/dumpling-home.md` |
| style-lab | 合并 E2E 31/31：新单品 / 外套 / 重抽灵感卡 / 私密检查 / 3 评委 / 第 4 回合终场大秀 ×1.5 / 结算行；0 error | `test-results/season2/cosy/`、`docs/season2/style-lab.md` |
| night-kitchen | 完整三晚 23/23（真实键鼠 + 触屏）；两次收工升级、合作结算、再来一局；0 console/HTTP error | `test-results/season2/night-kitchen/` |
| starport-guard | 晨曦星港标准整局 victory（84.1s @3×）；深空回廊整局 victory（99.7s）；0 error；含手机/触屏与 reduced-motion | `test-results/season2/starport-guard/`（56 图） |
| neon-gambit | 真实双端完整一局（桌面 + 手机）；选边 / 手牌 / 技能 / 金库 / 结算；0 error；36 单测 | `test-results/season2/neon-gambit/` |

**通用回归**

- `npm run test:e2e`：23/23（首页 14 卡 + 长线 3 / 短线 11、建房/邀请/二维码、闪电拔枪 7 回合整局 + 再来一局、墨潮 60s、冰球、心跳整曲、手机首页无横向滚动）；0 console error。日志 `test-results/season2/e2e-old-0806.log`，摘要 `screenshots/e2e/summary.json`。
- `node scripts/e2e-all-games.mjs`：16/16，0 error（2 项首页检查 + 14 款开局）；日志 `test-results/season2/all-games-smoke.log`、`screenshots/season2-smoke/`。注意：长线 3 款此脚本只到存档菜单，不能替代其玩法 E2E。
- 独立 UI 审计（`test-results/season2/audit/audit-ui.mjs`）：14 卡 / 封面 0 破图 / 1440 与 390 无横向滚动 / 三款新游戏规则弹窗可打开且文案齐全；截图 `audit/ui-*.png`。
- 首页/14 卡视觉 QA：`docs/screenshots/season2/`（1920 / 1440 / 390 首页、大厅、长线/短线分区、三款新游戏弹窗、三张新封面、`qa-results.json`）。

## 4. 音频与 UI

- **音频**（`scripts/audio/qa/qa.mjs` 70/70、`app-check.mjs` 21/21）：43 个 SFX 离线渲染无 NaN / 削波；7 首 BGM 全部解码（kitchen 20.0s / tower 16.0s / gambit 21.6s）；切歌 / 交叉淡入 / 同曲不重启 / 连切只留 1 channel / stop 淡出 / 后台暂停恢复 / 静音持久化 / masterIn / 10 条语音全部通过；0 `[audio]` warning。文档 `docs/AUDIO.md`。
- **新 BGM**：kitchen（96 BPM 温暖 lo-fi/funk，2.44MB）、tower（120 BPM 太空 synthwave，1.95MB）、gambit（88.9 BPM neo-noir trip-hop，2.64MB）；接缝指标均远低于相邻样点差 p99.9，无削波。
- **新 SFX**：chop / sizzle / serve / coin / build / upgrade / portal，均实机校准（gain=1 峰值 −8.1 ~ −11.2 dBFS），旧 36 个未改。
- **UI**：3 张原创封面 + 首页/大厅 14 卡与 NEW 角标 + Season 2 跑马灯/文案/SEO/页脚/zone-jump；桌面 4+4+3 收尾布局与手机 390 布局验证；截图 `docs/screenshots/season2/`。
- **文档**：14 篇 `docs/season2/<id>.md` 全部落盘；README 已更新 14 款、Season 2 速览、各游戏新玩法、操作速查、测试/验收与已知边界。

## 5. 与旧版本的兼容

- **旧 11 款**：旧测试断言保留（各游戏文档列出新增/扩展项）；旧玩法可通过旧测试或 classic 路径回归；新增机制在真实 App 中默认启用（quick-draw / echo-grid / neon-range 通过客户端 `mode` 握手；其余直接启用）。
- **长线旧档**：星屿 SAVE_VERSION 1→2、双侠第二幕字段、团子 S2 字段均「缺字段补默认」；旧档 E2E（星屿第 3 岛 / 全通档、双侠第 3 关）通过；旧六岛/旧六关流程与旧档槽位文本保持。
- **旧 BGM / SFX / 语音 / 存档 API / 房间流程 / 端口自动顺延**：未破坏；`npm run test:e2e` 已复验。
- **旧四款 E2E 适配**：`scripts/e2e.mjs` 已适配 14 卡、闪电拔枪 S2（7 回合、双枪自动连按）、心跳节拍新时间线（5s 选曲 + 2s READY，等待 18s）；结果为 23/23。

## 6. 收尾阶段修复记录

- **neon-range 客户端 S2 接线**：QA 07:53 发现客户端未发 mode / 未渲染新靶种；range 子智能体 07:54–08:00 完成握手、靶种 / 补给 / 超载 / HUD / 结算并真实 60s E2E（18 项 PASS）。
- **ink-rush 客户端 S2 接线**：接棒者发现原客户端未绑定武器按钮 / 未读地图 / 墨核 / 连涂字段；做最小修复后真实 60s E2E 33/33。
- **dumpling-home 商店 `hubOpen` ReferenceError**：QA 08:03 发现；owner 改为 `s2.hubOpen`（并清理同批简写语法问题），商店 / 手账 / 消耗品 / 装饰恢复；随后补齐 E2E。
- **dumpling-home / style-lab 最终 E2E**：`node test-results/season2/e2e-cosy.mjs` → **31 passed / 0 failed / 0 console error / 0 pageerror / 0 HTTP≥400，连续 3 次通过**（独立端口 3950 + 临时存档 `test-results/season2/e2e-saves.json`；`e2e-summary.json` + `e2e-summary-pass1/2/3.json` 归档）。团子：读 Season 1 旧档 → 补性格/访客 → 访客选项 → 商店升级（金币 19→14、美食天赋 +1）→ 买/用蜜糖小团 → 手账（性格/天赋/纪念品/8 结局图鉴）→ 双人接接乐（最新一次 30 分、玩心天赋 +2）→ 自动存档新字段；手机 390×844 无横向滚动。衣橱：新单品 + 外套 + 重抽 → 私密检查 → 3 评委权重/评语 → 灵感判定 → 第 4 回合终场 ×1.5 → 结算行含总得分/主题/外套/默契/评审/灵感/第 4 回合（最近一次 415:405）；截图 `test-results/season2/cosy/`（28 张）。8:16 一次失败为脚本断言过严（bot 估时偶尔 good），已改等待条件；产品逻辑未改。
- **game-meta 文案**：11 款旧游戏全部更新为 Season 2 玩法（不再写「五回合 / 三回合 / 5 回合 / 六座星屿」等旧文案）；3 款新游戏按 owner 最终建议写入。
- **缺失文档**：`ink-rush` / `quick-draw` / `echo-grid` / `neon-range` / `dumpling-home` / `style-lab` 已补齐。

## 7. 最终复跑记录（lead）

| 命令 | 结果 | 日志 |
|---|---|---|
| `npm test`（全量） | **583/583**，0 fail | `test-results/season2/full-npm-test-final.log` |
| `npm run test:e2e` | **23/23**，0 error | `test-results/season2/e2e-old-0806.log` |
| `node scripts/e2e-all-games.mjs` | 16/16，0 error | `test-results/season2/all-games-smoke-final.log` |
| 新三款 / 各 S2 专项 | 见 §3 与各 `docs/season2/*.md` | `test-results/season2/`、`screenshots/` |

## 8. 已知项（不阻塞交付）

- 星屿 E2E 未拾取隐藏星图碎片（1★）；隐藏碎片 / 3★ / 星灵技能越熔火 / 护盾范围由单测真实输入覆盖。双侠第二幕 E2E 通关由测试 bot 完成（未收隐藏徽章）；隐藏徽章 / 借力跳 / 踩 Boss 由单测覆盖。守护者试炼窗口为 16 秒（比设计稿 12 秒宽松，已在文档/地图/测试同步）。
- 星港 E2E 使用 3× 仿真速度（生产 1×）；主局 bot 若全程满血，维修按钮验证落在「再来一局」第 2 局。手机面板为省空间隐藏「提醒搭档」按钮；横屏手机未专门优化。
- 深夜食堂 E2E 的机器人偶尔在同一冷却窗重复点击同一订单（服务器幂等忽略）；未做真实扬声器听感验收；reduced-motion 只做冒烟未跑完整三晚。
- 墨潮真实 E2E 只抽到墨泉回廊；另两张地图由单测 + 客户端渲染冒烟覆盖；滚刷 / 狙击打空等边界由单测覆盖。
- 霓虹靶场真实 E2E 的自动玩家不主动点炸弹靶；炸弹扣分 / 断连由单测覆盖。S2 自动进入，classic 仅兼容/降级。
- 闪电拔枪真实双人局约 45–60 秒（7 回合先到 5）；没有显式切回 classic 的客户端入口。回声灯阵 briefing 8 秒未选自动进入标准回声；经典 5×5 仍可选。
- 心跳节拍音乐 0 秒 = startAt + 7 秒（5s 选曲 + 2s READY）；两首 WAV 合计约 25.68MiB。
- 长线 3 款在 14 卡开局冒烟中只到存档菜单；其新内容 E2E 单独覆盖。旧六岛 / 旧六关的逐章推进仍以服务端单测为主。
- 并行线 `/adventure/`（《万物皆可借》）与 `borrowed-wonders` 插件不属本交付；全量测试中其 51 项通过，但不在 14 款验收范围。
- 视觉/音频为离线与自动化验收；未做真实扬声器听感、Safari 真机、Firefox 全量回归（沿用项目既有边界）。

---

*完整逐游戏记录与截图索引见 [`docs/season2/`](season2/) 与 [`test-results/season2/audit/REPORT.md`](../test-results/season2/audit/REPORT.md)。*
