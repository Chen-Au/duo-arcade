# 13 星港守卫 STARPORT GUARD · 交付说明（Season 2）

> 双人合作 · 塔防策略 · 短线区 · 一局 7–10 分钟（人类正常节奏；bot 会连续提前开波，约 3–5 分钟，含等待上限约 8 分钟）
> 归属文件：`server/games/starport-guard.js`、`public/js/games/starport-guard.js`、`public/css/games/starport-guard.css`、
> `tests/starport-guard.test.js`、`public/art/games/starport-guard/maps.json`、`docs/season2/starport-guard.md`、
> 证据目录 `test-results/season2/starport-guard/`。未改动任何共享文件。

## 1. 一句话

两位指挥官共用同一张星港地图、同一份核心耐久和同一个星币钱包，在 10 个固定节点上建塔、升级、切换索敌，
用轨道轰炸 / 群体冻结 / 紧急维修救场，守满 10 波让黎明补给舰进港；每 2 波三选一团队强化，两人同选有「默契增强」，
各自还有独立的部署许可与技能冷却、8 秒接力的「双核共鸣」与 12 秒「星港超频」。开局可在地图 × 难度上共同决策。

## 2. 元数据文案建议（给 lead 更新 `public/js/game-meta.js`）

```js
{
  id: 'starport-guard',
  no: '13',
  title: '星港守卫',
  en: 'STARPORT GUARD',
  zone: 'short',
  long: false,
  save: false,
  genre: '双人塔防',
  genreEn: 'CO-OP TOWER DEFENSE',
  tagline: '把星光，架成一条防线。',
  description:
    '两位指挥官共享同一张星港地图、核心与星币：在固定节点上建塔、升级、切换索敌，用轨道轰炸、群体冻结与紧急维修救场。10 波敌袭、两种 Boss、双地图与深空难度；每 2 波三选一团队强化，同选触发默契增强。守到黎明补给舰抵达。',
  tags: ['双人合作', '塔防', '策略'],
  meta: '10 波 / 3 种塔 / 2 张地图 / 约 7–10 分钟',
  accent: '#5ce1e6',
  accent2: '#ffcf66',
  cover: '/art/covers/starport-guard.svg',
  music: 'tower',
  controlDesktop: '点节点建塔 / 升级 / 出售 · 1-3 建塔 · Q/W/E 技能 · R 提前开波 · Esc 取消',
  controlMobile: '点节点开面板建塔 / 升级 · 底部技能按钮 · 「提前开波」',
  rules: [
    '两位指挥官共享同一张星港地图、核心耐久与星币；各自有独立的「部署许可」（建新塔消耗 1 格，5 秒回 1 格）与独立技能冷却。',
    '敌人沿固定霓虹航道分叉、交汇进攻核心：棱镜激光克护盾（1.8×）、引力井克快速并让失速敌人更脆、重炮台克蜂群（对盾减半）；第 5、9 波旗舰与第 10 波深渊母舰带护盾、阶段召唤与狂暴。',
    '击杀与守波得星币，守住 10 波即胜、核心归零即败；每 2 波三选一团队强化：两人选同一张 → 默契增强版生效一次，选不同 → 两张基础版同时生效。',
    '两人在 8 秒内接力行动会更快积攒「双核共鸣」，满 100 触发 12 秒星港超频（炮塔伤害 +15%、射速 +25%、技能冷却加快）；备战阶段两人都点「提前开波」可拿额外星币。',
    '开局航线会议：两人各选地图（晨曦星港 / 深空回廊）与难度（标准巡航 / 深空试炼），都选深空才会进入深空；地图不同由系统随机定夺。',
  ],
}
```

## 3. 系统与机制

| 系统 | 说明 |
|---|---|
| 航线会议（开局投票） | 12 秒内两人各选地图 + 难度并确认。地图：`dawn-dock 晨曦星港`（天桥/货舱两航道中段分叉、核心前交汇）/ `void-ring 深空回廊`（左右两舷绕环、底部核心汇合）。地图不同按 `ctx.rng` 裁定；只有两人都选深空才进入深空；超时按已投票情况自动补齐（单票深空只算标准）。 |
| 塔 × 3 级 × 克制 | 棱镜激光（单体高射速，对护盾 1.8×）；引力井（范围减速 + 持续伤害，快速敌减速 ×1.4、伤害 ×1.5，失速敌人全伤害 ×1.2）；重炮台（范围爆炸，对群怪/护卫 1.35×，对护盾 0.5×）。目标模式：最前 / 最强 / 最弱（引力井无索敌）。出售返还 60% 已投入。 |
| 敌人 | 巡航机（普通）、护盾舰（护盾）、疾风艇（快速）、蜂群（群怪）、重甲舰、护卫机（Boss 召唤）；Boss：旗舰·先驱（第 5、9 波，66%/33% 召唤 3/4 架）+ 深渊母舰（第 10 波，召唤 4/5 架，33% 后狂暴加速 35%）。Boss 就算被爆发秒杀，也会先结算跨过的阶段再发击杀奖励。 |
| 波次 | 10 波固定表（`WAVE_DEFS`，预告含名称/提示/组成/Boss 标记）。第 1 波前 18 秒备战，波间/强化后 8 秒备战；备战中两人都按「提前开波」立即开波并按剩余秒数发 2–8 星币；清波奖励 20+4×波数，无漏怪再 +6。 |
| 双人经济：星币 + 部署许可 | 星币共享；建新塔额外消耗**自己的**部署许可 1 格（上限 2，5 秒回 1 格）。升级 / 出售不消耗许可。两人都可建塔、升级、出售、切索敌、放技能。 |
| 团队强化三选一 | 清掉第 2/4/6/8 波后进入 12 秒三选一（8 张卡池随机 3 张不重复）：聚能弹芯 / 超频线圈 / 瞄准阵列 / 星币熔炉 / 核心装甲 / 指挥链路 / 引力增幅 / 无人机库。双方各自选择：**同选 → 该卡增强版生效一次；不同选 → 两张基础版同时生效**；选完立即结算并揭示 1.6 秒；超时未选者由 rng 自动补齐。 |
| 技能（每人独立冷却） | 轨道轰炸（32 秒，点击星图落点，半径 125，240 伤害、对护盾 1.6×）、群体冻结（38 秒，全场 3 秒；Boss 1.6 秒）、紧急维修（45 秒，核心 +3，不超上限；满血使用不消耗冷却）。仅在有意义的时机接受输入：没敌人时冻结、满血时维修会被忽略且不进冷却。 |
| 双核共鸣 → 星港超频 | 建造 +6 / 升级 +8 / 出售 +2 / 技能 +4 共鸣；若搭档 8 秒内也行动过，该次 +50%。满 100 自动触发 12 秒超频：炮塔伤害 +15%、射速 +25%、技能冷却流速 ×1.25；超频结束后若再次满 100 可立刻续上。 |
| 地图与难度 | 2 张地图（不同航道拓扑/节点/美术）；2 个难度：标准巡航；深空试炼（敌血/盾 ×1.6、速度 ×1.1、击杀星币 ×1.25，需要两人都选）。 |
| 结算 | 合作结算 `{winner:null, reason:'victory'|'defeat', stats:{coop:true, failed, title:'星港守住了'|'星港失守', summary, notes(6 条), ...结构化字段}}`；含击退波数、击杀/漏过、核心、星币、MVP（伤害占比，持平比行动量，全 0 则「并肩到底」）、每名玩家伤害/击杀/建塔/升级/出售/技能次数、4 轮强化记录。 |

### 数值速查

- 初始：核心 20、星币 150、部署许可 2 格、每人技能 0 冷却；Boss/炮塔血量等见 `server/games/starport-guard.js` 顶部常量与 `WAVE_DEFS`。
- 塔（Lv1/Lv2/Lv3）：激光 60 建、升 55/85；伤害 13/21/34，射程 170/186/204，间隔 0.34s。引力井 50 建、升 45/70；减速 30/38/46%，秒伤 5/9/14，射程 140/156/172。重炮 80 建、升 65/100；伤害 48/78/122，半径 52/60/70，间隔 1.5/1.32/1.15s，射程 170/186/204。
- 波次血量倍率：1.0 / 1.05 / 1.15 / 1.28 / 1.48 / 1.8 / 2.1 / 2.6 / 2.55 / 2.65。

## 4. 操作

- **桌面**：鼠标点节点 → 右侧面板建塔（或 1/2/3）/ 升级 / 出售 / 切索敌；`Q` 轨道轰炸（进入瞄准后再点星图落点，`Esc` 取消）、`W` 群体冻结、`E` 紧急维修、`R` 提前开波；`Esc` 关闭面板/取消瞄准；右键也可取消瞄准。
- **手机竖屏 390×844**：触屏点节点 → 底部上滑面板（底栏上方）建塔/升级/出售/切索敌；底部技能坞三个大按钮（轨道轰炸点按钮再点星图落点）；「提前开波」按钮；Boss 血条、双核共鸣、技能冷却、波次/核心/星币 HUD 全部保留。
- 航线会议与团队强化是全屏覆盖层，卡片按钮 ≥44px，可纵向滚动；移动端覆盖层贴顶显示。
- `prefers-reduced-motion: reduce`：JS 关闭震屏/闪烁/星空闪烁/旋转并减少粒子数量与连线精度；CSS 关闭动画与过渡。

## 5. 服务端权威与契约

- `tickRate: 30`（`1000/30 ms` 固定步长），核心逻辑全在服务器；客户端只发送输入并渲染快照/事件。
- 输入（全部服务器校验）：
  - `{type:'vote', map, diff}`、`{type:'ready'}`、`{type:'build', node, tower}`、`{type:'upgrade', node}`、`{type:'sell', node}`、`{type:'tactic', node, mode:'first'|'strong'|'weak'}`、`{type:'skill', skill:'orbital'|'freeze'|'repair', x?, y?}`、`{type:'reward', choice}`、`{type:'ping', node}`。
  - 防刷：slot 校验；per-player 60ms 操作节流（tactic 30ms）；ping 700ms 节流；冷却中/资源不足/阶段不符/重复选择全部拒绝且不扣资源；未知 type / 坏对象 / 非有限坐标安全忽略；单次 tick 的 `dt` 钳制 2000ms（× 速度倍率）。
- 随机：只用 `ctx.rng`（洗牌用 Fisher–Yates），相同种子 + 输入 → 逐 tick 快照、事件、结果完全一致（有单测）。
- 快照（公共，无 `snapshotFor` 私密信息）：`phase, elapsedMs, wave, totalWaves, mapId, diff, core, coreMax, coins, phaseMs, ready, vote, reward, wavePreview, enemies[], towers[], beams[], shells[], skills[], deploy[], deployMax, deployMs, resonance, overdrive, buffs, upgradeLog, kills, leaks, wavesCleared` 等。最大实测 5.7–5.95KB（Boss 波 26 敌 + 10 塔），远低于 20KB。
- 地图数据单一来源：`public/art/games/starport-guard/maps.json`（服务端 `fs` 读、客户端 `fetch` 读同一份）。地图坐标 1000×800；每张 2 条航道（共享起点段与终点段、中段分叉）、10 个节点。
- 结算：`winner:null`；`reason:'victory'|'defeat'`；`stats.coop=true`；失败 `failed:true`。
- 音效回退：`audio.sfx('build'|'upgrade'|'portal'|'coin')` 在旧预设缺失时回退 `ui-click`/`powerup`/`spawn`/`ui-copy`；BGM 调 `startMusic('tower')`，若 track 未就绪回退 `hub`。当前 audio-dev 的 `tower.wav` 与 build/upgrade/portal/coin 预设均已就绪。
- 测试加速：环境变量 `DUO_STARPORT_SPEED`（1–8，默认 1）只放大每 tick 的仿真时间（所有计时/移动/冷却成比例加速），用于 E2E 缩短一局；单测不设置，生产不设置。**它不改变数值与规则**。

### 客户端测试钩子

- `window.__starportGuard.getState()`：只读克隆（最近快照 + `hasState / mySlot / phase / selectedNode / aimSkill / over / overWin / resultReason / resultTitle / narrow`）。
- `window.__starportGuard.getLayout()`：当前地图屏幕坐标（`nodes[].sx/sy` 视口坐标、`hitR`、`map{x,y,w,h,scale}`、`canvas` 矩形），只读。
- `?test=1` 时额外 `window.__starportGuard.test.input(payload)`：走正常 `ctx.net.sendInput`（`game:input`）；`test.redraw()` 仅清底图缓存。无任何改分/改状态/跳过结算接口。

## 6. 画面 / 声音

- Canvas 2D：深空星港底图（离屏缓存）→ 流动霓虹航道（分叉/交汇虚线流动）、折跃门旋转弧、核心能量球 + 耐久弧 + 低血脉冲、节点平台、3 种塔的独立造型（棱镜晶体/引力环/双联炮管）+ 归属色弧 + 等级菱形、5 类敌舰 + 召唤护卫 + 两种 Boss 的矢量造型、护盾穹顶（受击/破盾）、减速/冻结状态、激光束、追踪炮弹（带落点预警圈）、击杀爆炸/粒子/星屑、轨道轰炸光柱、冻结全屏霜闪、维修绿环、清波金币、震屏、超频金色氛围；`dawn-dock` 行星/货柜/塔吊、`void-ring` 中央环形站/残骸/双色舷道。
- DOM 叠层：顶部 HUD（地图/难度、波次、阶段与倒计时/敌舰数、星币、核心条、我的部署许可、双核共鸣条、搭档状态；Boss 血条 + 护盾条；超频角标）、横幅、提示条、Toast、节点面板、底部技能坞 + 提前开波、航线会议（含两张动态小地图预览）、团队强化（增强/基础双行卡面、已选/搭档已选/结算勾选）、启动屏。
- 音频：BGM `tower`；SFX `build / upgrade / portal / coin / shoot / explode / hit / alarm / tick / whoosh / powerup / combo / ui-click / ui-open / ui-close / hit / combo` 等，全部带节流（按真实时间）避免刷屏；App 仍负责胜负主音与语音。

## 7. 测试与证据

### 单测（50 项，全部通过）

```bash
node --test tests/starport-guard.test.js
# ℹ tests 50 / pass 50 / fail 0 / duration ~0.34s（本机 Node 24.21；不依赖真实计时器）
```

覆盖：插件接口、两张地图（航道分叉/交汇、节点不压航道、10 节点）、`lanePoint` 寻路、波次表（10 波/4 基础敌种/Boss 位置/分组合法）、初始快照、航线会议（同选/分歧/单人选深空/超时/坏投票）、建塔 + 校验、部署许可消耗与 5 秒充能、升级（Lv2/Lv3/满级/余额不足）、出售（60% 含升级/重建/空节点）、双人共建、塔数据、`hitMultiplier` 克制、`slowStrength`、`selectTarget` 三模式、tactic 输入、激光/重炮实战、引力井实战、群体冻结（3 秒/冷却/双人独立/Boss 1.6 秒）、轨道轰炸（范围/冷却/坏坐标/双人独立）、紧急维修（缺口/封顶/满血拒绝）、冷却按仿真时间、开波（单人/双人/提前奖励/自然超时）、波次生成与清空、完美防守奖励、强化（三选一/同选增强一次/不同选双基础/超时自动补齐/防重复/池数值与封顶）、双核共鸣（+50% 协同/8 秒超时/满 100 超频/12 秒结束）、Boss 数值与阶段（旗舰×2 + 深渊母舰、召唤、狂暴）、深空难度（血量 ×1.6、速度 ×1.1）、整局标准通关（两张地图，bot 合法输入）、整局深空通关、整局失败/结束冻结、结算结构、坏输入各阶段灌垃圾、防刷经济/奖励/冷却/ready、快照体积、RNG 可复现（逐 tick 快照一致，不同种子奖励不同）、事件格式。

整局 bot 校验：`tests/starport-guard.test.js` 内置完整 bot（与 `game:input` 相同的合法输入），标准难度两张地图固定种子 5 均可通关、深空难度 dawn-dock 种子 5 可通关；本机全程 < 0.5s。

> 注：`npm test` 全量当前有 2 个**与本机台无关**的既有失败（`tests/platform-season2.test.js` 的插件目录多出 `borrowed-wonders`；`tests/style-lab.test.js` 缺少主题 `retro-diner`），日志见 `test-results/season2/starport-guard/npm-test.log`；`tests/starport-guard.test.js` 单独运行 50/50 通过，`starport-guard` 插件可被注册表正常加载。

### 真实双浏览器 E2E（系统 Edge + playwright-core，独立端口 3970）

启动测试服（生产缺省速度 1；E2E 用 3 倍仿真加速）：

```powershell
$env:PORT='3970'; $env:DUO_STARPORT_SPEED='3'; $env:DUO_SAVE_FILE='test-results/season2/starport-guard/saves-e2e.json'; node server/index.js
node test-results/season2/starport-guard/e2e.mjs
node test-results/season2/starport-guard/e2e-void-ring.mjs
```

- **主 E2E（`e2e.mjs`）**：A 桌面 1440×900 建房 / B 手机竖屏 390×844（触屏）加入 → 大厅选 `starport-guard` → 预卷 → 航线会议（真实点击/触屏：选图、切难度、确认）→ 晨曦星港 · 标准巡航整局 → 合作结算 → 双方点「再来一局」→ 第 2 局不设防验证「再来一局」与紧急维修按钮。
  - 真实 UI 交互（12 条，见 `e2e-summary.json.uiLog`）：A 桌面轨道轰炸（点技能按钮 → 点星图落点）；B 手机群体冻结；4 轮强化真实点选（第 1/3/4 轮同选 → 默契增强；第 2 轮不同选 → 两张基础版）；A/B 各自建塔、升级、切换索敌（strong/weak）；A 出售；A 紧急维修（第 2 局 核心 19→20）；双方每轮备战点「提前开波」；结算层双方再来一局。
  - 结果：`victory` · 星港守住了 · 晨曦星港 · 10 波全数击退 · 核心 25/25 · 击毁 250 · 漏过 0 · 超频 3 次 · 技能 16 次；真实耗时 84.1s（3× 加速）；bot 合法输入 build 9 / upgrade 13 / skill 14；最大快照 5951B；**console.error 0 / console.warn 0 / requestfailed 0**。
  - 结算层：`className="result-layer is-coop"`，kicker「CO-OP CLEAR」，title「星港守住了」，sub「星港守卫 · 两个人，一起完成」，stats 含 6 个 notes chip（标准巡航 · 晨曦星港 / 击退 10/10 波 / 击毁 250 艘 · 漏过 0 艘 / 核心 25/25 · 星币结余 225 / MVP 阿电 · 伤害占 90% / 双核超频 3 次 · 技能 16 次）；无 P1:P2 对比行/表（`hasCompareRows:false`）；手机无横向滚动。
  - 截图（`test-results/season2/starport-guard/`）：`vote-desktop/mobile.png`、`prep-desktop/mobile.png`、`panel-desktop/mobile.png`、`wave1/4/7/10-desktop/mobile.png`、`boss-wave5/9/10-desktop/mobile.png`、`overdrive-desktop.png`、`freeze-desktop/mobile.png`、`orbital-aiming-desktop.png`、`orbital-cast-desktop.png`、`repair2-desktop/mobile.png`、`round2-leak-desktop.png`、`reward1..4-desktop/mobile.png`、`reward1/2-resolved-desktop/mobile.png`、`result-desktop/mobile.png`、`e2e.log`、`e2e-summary.json`。
- **第二张地图 E2E（`e2e-void-ring.mjs`）**：同一套真实 App 流程，真实点击/触屏选「深空回廊」→ bot 合法输入打完整局 → 合作结算。结果：`victory` · 深空回廊 · 10 波全数击退 · 核心 12/20 · 击毁 248 · 漏过 2 · 超频 3 次 · 技能 26 次；真实耗时 99.7s（3× 加速）；**console.error 0**。截图：`void-ring-prep-*`、`void-ring-wave2/7/10-*`、`void-ring-result-*`，摘要 `e2e-void-ring-summary.json`、日志 `e2e-void-ring.log`。
- **prefers-reduced-motion 检查（`reduced-motion-check.mjs`）**：两个 context 都以 `reducedMotion:'reduce'` 启动，真实 App 开局 → 投票 → 备战；`document.querySelector('.sg').dataset.motion === 'reduce'`（A/B 与备战阶段均为 reduce），无 console error；截图 `reduced-motion-vote-desktop/mobile.png`、`reduced-motion-prep-desktop/mobile.png`。

> 说明：主 E2E 的高频补塔/升级/补技能使用 `?test=1` 的合法 bot 输入（走 `window.__starportGuard.test.input` → `ctx.net.sendInput` → `game:input` → 服务器校验），所有关键交互、两局开局以及结算均走真实 DOM/触屏，符合「允许合法 bot 输入，但走真实 App + game:input」的要求。

## 8. 归属文件

| 文件 | 说明 |
|---|---|
| `server/games/starport-guard.js` | 权威插件（规则/寻路/索敌/技能/波次/强化/结算/校验）；导出常量与纯函数（`loadMaps, lanePoint, hitMultiplier, slowStrength, selectTarget, upgradeEffectLines, applyUpgradeToBuffs, upgradeCoreDelta, WAVE_DEFS, TOWERS, ENEMIES, UPGRADES, ...`）供单测 |
| `public/js/games/starport-guard.js` | 客户端渲染器（Canvas 2D 场景 + DOM HUD/面板/覆盖层/音效/测试钩子） |
| `public/css/games/starport-guard.css` | 舞台样式（桌面/手机竖屏/reduced-motion/触屏适配） |
| `public/art/games/starport-guard/maps.json` | 两张地图的航道折线、节点、配色（前后端共用） |
| `tests/starport-guard.test.js` | 50 项单测（含整局 bot、坏输入、防刷、RNG、快照体积） |
| `docs/season2/starport-guard.md` | 本文件 |
| `test-results/season2/starport-guard/**` | E2E 脚本、日志、摘要、截图 |

## 9. 已知项 / 边界

- **共享文件零改动**：没有改 `game-meta.js` / `app.js` / `roomManager.js` / `index.html` / `audio.js` 等；封面与音频由 ui-dev / audio-dev 提供，当前 `/art/covers/starport-guard.svg` 与 `tower.wav`、`build/upgrade/portal/coin` 预设已在仓库就绪；客户端仍保留回退（新预设缺失→旧预设、`tower` 缺失→`hub`）。
- **E2E 速度**：证据跑在 `DUO_STARPORT_SPEED=3`（仅 E2E 测试服用），真实对局默认速度 1；3× 下 bot 整局约 76–100s，按 1× 折算 + 固定 150s 等待/选择 ≈ 6–8 分钟真人一局。未在 1× 下录完整 E2E（耗时原因）；单测在 1× 固定步长下覆盖全部整局规则。
- **紧急维修按钮验证**：主局 bot 守得太好时核心可能一直满血（按钮按规则不可用），故脚本自动用 App「再来一局」开第 2 局不设防、等漏怪后点真实维修按钮（19→20）补上 UI 覆盖；主局若自然触发维修则不会开第 2 局。
- **手机横屏**：按 390×844 竖屏设计验证；横屏未专门优化（与契约要求的手机竖屏可玩一致）。
- **两名玩家都在线**：沿用平台断线中止规则；无暂停/单人模式；AFK 时准备倒计时/选卡倒计时会自动推进，不会卡死房间。
- **ping「提醒搭档」**：桌面节点面板有按钮（700ms 节流 + 全屏气泡/音效）；手机面板为节省空间隐藏该按钮（输入仍合法）。
- **无外网依赖**：全部素材本地（maps.json + Canvas 程序化 + 既有 WebAudio 预设）。
- **全量 `npm test`**：当前有 2 个与本机台无关的失败（`platform-season2.test.js` 多出 `borrowed-wonders`、`style-lab.test.js` 缺少 `retro-diner`），已写入 `npm-test.log`；本机台 50 项单测全过，不影响注册表加载。
- **文档与截图归属**：`docs/season2/starport-guard.md` 以外未改 docs/README；证据截图只放在 `test-results/season2/starport-guard/`，未写 `docs/screenshots/`（lead/ui-dev 可择优搬运）。
