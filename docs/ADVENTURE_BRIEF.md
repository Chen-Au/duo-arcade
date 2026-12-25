# 《万物皆可借》BORROWED WONDERS · 3D 双人冒险开发简报

> 新任务：在现有「双人电玩街」平台上，做一款类似《双人成行》《双影奇境》的 3D 卡通双人合作冒险。
> 本轮先交付 **一章完整、约 15–20 分钟** 的关卡：**第一章 · 借物镇的星光**。
> 核心目标：好玩、好操作、有想象力、两个人真正要配合，也能互相整蛊；低失败惩罚；手柄优先；局域网双人独立视角 + 单机双手柄分屏。
> 本轮采用 **独立冒险入口** `/adventure/`：复用现有 Node/Socket.IO 房间码、二维码、`server/roomManager` 的 2 人房间与 60Hz 权威 tick；不修改 Season 2 正在编辑的共享文件（`public/js/game-meta.js`、`public/js/app.js`、`public/index.html`、`public/css/arcade.css`、`public/js/audio.js`、`server/roomManager.js`、`server/app.js`、`README.md` 等）。新代码全部放在新目录；最终由 lead 在赛季稳定后加一个入口链接。

---

## 0. 方向选择（评估结论）

评估过 7 个方向：
1. **万物皆可借** — 非对称能力 + 物性组合 + 物理喜剧，合作与整蛊天然成立；3D 实现可控；选它做第一章核心。
2. **梦境串台** — 变化最丰富，但每条梦境都要独立做一套玩法，15–20 分钟内做精不现实。
3. **世界出了点小毛病** — 重力/时间/体积每样都好玩，但单章跨机制过多、相机与物理风险大；只吸收“每一幕换一种核心机制”的节奏。
4. **百变搭子** — 变形合体很妙，但角色形态/组合/动画成本高，先留作后续。
5. **我是你的影子** — 光影/影子世界在 Web 3D 里风险最高，暂不做。
6. **离谱快递**、**漂流小屋** — 更适合做经营/模拟主线，动作冒险的“当下好玩”密度不如借物。
7. 融合方案：以 **1「万物皆可借」** 为核心，借用 **3** 的“每幕一套核心机制”和 **2** 的“梦境般多变场景”，串成一章三幕；加一个双人竞技小游戏，结尾有一个“吸吸”趣味终章演出。

**游戏名**：万物皆可借 / BORROWED WONDERS
**章节**：第一章 · 借物镇的星光
**Game ID**：`borrowed-wonders` ｜ **入口**：`/adventure/`（静态目录由现有 Express 自动托管，不需要改 server）
**角色**：P1 小取（珊瑚粉，借物学徒，能力「借」），P2 小予（电青，赠物学徒，能力「予」）。角色是两只圆乎乎、带长耳朵/尾巴的毛球精灵，夜晚在“借物铺”打烊后出发。
**故事**：借物镇每晚靠“星光风车”把四种物性借给镇上的东西。今晚星光风车忽然暗了，一个圆滚滚的小吸尘器「吸吸」把四颗物性星吞进了肚子。小取和小予追着它穿过打烊的借物铺、浮空夜市、星光钟楼，把物性借回来；最后发现吸吸只是想把星光留下来陪自己，于是把“借”和“还”的规矩教给它，让它成为夜市的第五盏灯。
**美术**：3D 卡通低多边形 + 柔和平面/卡通材质，午夜靛紫 + 暖金灯火 + 珊瑚粉/电青/薄荷/淡紫；毛绒玩具感角色，光影温暖，场景有玩具、灯笼、点心、云、齿轮和星星。**不依赖任何外网资源**，全部程序化几何/Canvas 纹理/本地音频。
**时长目标**：两人初见约 15–20 分钟；三幕 + 竞技小游戏；每幕引入新物性与新场景；每幕 1–2 个检查点；随时暂停/重开本章/回到借物铺。

---

## 1. 三幕流程与必须出现的玩法

### 第一幕 · 打烊后的借物铺（约 4–5 分钟，教学 + 浮力）
- 场景：借物铺内部，木地板、书架、柜台、纸灯笼、窗外夜市、雨/星尘。低平台与高书架构成 3D 平台路线。
- 新物性：**浮力 (float)**。P1 从气球/云朵等「物性源」借取；P2 把浮力赋予「云桥/浮板」类接收器，让它浮起来成为可走的桥/台阶；也可赋予队友让其飘起来（整蛊/辅助）。
- 必含：P1 借取 → P2 赋予接收器 → 桥/台阶到位 → 两人通过 → 检查点 → 第二处小组合（可用弹力让 P1 跳上高处，或给出弹力源）→ 两人一起按「互动」打开星门 → 进入第二幕。
- 源：气球（浮）、发条/弹簧玩具（弹）。
- 教学以场景图标、短提示、HUD 按钮提示完成；不要长篇文字。

### 第二幕 · 浮空夜市（约 7–8 分钟，弹力 + 滑力 + 双人竞技小游戏）
- 场景：悬在云海上的夜市浮岛：灯笼串、条纹棚、点心摊、巨大的布丁/蘑菇、冰品车、远处的月亮。多个浮岛由桥/平台相连。
- 新物性：**弹力 (bounce)**、**滑力 (slick)**。
  - 弹力：P1 从弹弹布丁/弹簧蘑菇借取；P2 赋予弹跳板（bouncePad）可把踩上去的人弹高；赋予队友可跳得更高、按住跳跃可弹跳。用于跳上高台、够到拉杆/星门。
  - 滑力：P1 从冰棒/果冻借取；P2 赋予冰块/冰桥接收器，让它沿轨道滑到缺口形成通路；也可赋予队友让人在地面打滑（整蛊）。
- 必含：至少一个弹力接收器/弹力助跳环节；一个滑力接收器（滑到位的桥/机关）；一个需要两人分别去不同位置再会合的环节；检查点；双人星门。
- **双人竞技小游戏「星光弹弹球」**（约 1–1.5 分钟，必须能实际玩到）：进入夜市尽头的圆形弹弹球场，双方获得弹力靴（可跳），用身体把一颗大星星球撞进对手的球门；先到 2 球或 50 秒结束领先者胜；平局算平局。胜者获得“弹弹王”贴纸（只影响结尾小彩蛋，不影响通关）。游戏结束自动回到主路线/星门。无失败惩罚。
- 通过星门进入第三幕。

### 第三幕 · 星光钟楼（约 6–7 分钟，磁力 + 四性合奏终章）
- 场景：巨大的钟楼内部/顶部，木质与黄铜、巨大齿轮、钟面、星图平台、风车/星轮。高低错落。
- 新物性：**磁力 (magnet)**。P1 从磁石/马蹄磁铁借取；P2 赋予金属板/金属星接收器，让它被吸到磁座形成桥或点亮星灯；赋予队友可把队友拉向“磁力锚点”（跨越缺口/整蛊）。
- 必含：至少一个磁力接收器（吸过去的桥/金属星）；一个需要浮+弹/磁组合的高处路径；检查点；最后到达钟楼顶的 **星光风车**。
- **终章演出「把星光还给吸吸」**：风车周围有 4 个星灯座（分别需要浮/弹/滑/磁），钟楼顶有对应 4 个物性源。P1 借齐/借取、P2 依次赋予匹配星灯；四灯全亮 → 风车旋转、夜市重新亮起 → 吸吸从风车里弹出来/被星星包围 → 约 2.5–4 秒结尾镜头 → 结算。
- 结尾结算显示：用时、收集的星屑、弹弹球胜者、勋章式文案；可「回到借物铺」（LAN 回大厅/本地回首页）或本地模式「再玩一次」。
- Boss 说明：不做血条战斗；“吸吸”是趣味终章/互动 Boss 式演出（可用广播/字幕/镜头+星灯机关），重点在合作与情绪，不在打怪。

### 可选收集
- 每幕 3 枚「星屑」（共 9 枚），放在支路/需要利用物性才能到达的位置；碰到即收集；结算显示 x/9。若时间紧，可先保证 3 幕主线，收集作为第二优先。**必须预先在 levels.js 中定义**，可先放简单可达的位置。

---

## 2. 核心机制（精确口径）

### 2.1 角色与能力
- **小取（P1，slot 0）**：能力「借」。
  - 按 `ability`：优先借取附近 2.6m 内最近的物性源，将该物性加入共享物性袋 `bag`（去重；已拥有时仍算“已借过”，不重复添加）。
  - 若附近没有物性源：对附近 2.6m 内、带临时物性效果的**队友**（优先）或自己按 `ability`，可“收回”其效果（清空 effect）；不改变物性袋。
  - `bag` 最多 4 种（float/bounce/slick/magnet，无消耗）。P1 不能赋予接收器。
- **小予（P2，slot 1）**：能力「予」。
  - 按 `ability` 时，按以下优先级选目标：
    1. 附近 3.2m 内、接受**当前选中物性**且尚未激活的接收器（最近者）；
    2. 否则，若队友在 3.4m 内，赋予队友（会替换队友当前临时效果，用于辅助与整蛊）；
    3. 否则赋予自己。
  - 按住 `selfModifier`（L1 / Shift）再按 `ability`：**强制赋予自己**（即使附近有接收器/队友）。
  - `cycle`（△ / R）循环切换当前选中的物性。默认选中最 newly 借到的物性；物性袋空时不能赋予。
  - 赋予接收器需要物性匹配（`accepts === selected`）；不匹配/已激活/袋空 → fizzle 事件，无状态改变。物性不消耗。
  - 对**玩家**的临时效果：持续 12 秒；再次赋予刷新/替换；被小取收回或重生时清除；应用到接收器为永久（直到重开本章/章节重置）。
- **物性效果（对玩家）**：
  - `float`：重力×0.42；按住跳跃且下落时滑翔（下落速度上限约 -1.4m/s）；起跳速度×1.1。可跨更远缺口/缓慢飘落。
  - `bounce`：起跳速度×1.6；按住跳跃落地时自动再弹跳（弹跳速度约为起跳的 0.8 倍；可连续弹）；可跳上高台/被整蛊弹飞。
  - `slick`：地面加速度×0.35、摩擦×0.18；滑到停不下来（整蛊）；不影响空中控制。
  - `magnet`：若 9m 内有磁力锚点（level 的 `anchors`），持续向最近锚点水平加速（最大约 8m/s）；靠得足够近后自然停住/可被拉过去；可跨越缺口。没有锚点时无效果。
- **玩家物性效果显示**：玩家头顶/HUD 显示当前效果与剩余秒数；角色有对应颜色光环/粒子。`effect` 在 snapshot 中为 `{prop, remainingMs}` 或 null。
- **既视感/可读性**：P1/P2 的可用动作必须由 HUD 提示（上下文按键提示），并提供操作说明（暂停菜单里）。 

### 2.2 移动与平台
- 3D 第三人称；世界沿 +X 大致向前；角色可在 X/Z 平面移动、跳跃。 
- 基础数值（可微调，但需写进测试）：重力约 -24 m/s²；跳跃初速约 8.4 m/s；移动速度约 5.4 m/s；地面加速约 38，摩擦约 30；角色半径约 0.34m、高约 1.15m；轴对齐盒子碰撞；可变跳高（松开 jump 且 vy>0 时截断）。土狼时间 0.1s、跳跃缓冲 0.12s（建议）。 
- 只使用**轴对齐盒子**（平台/墙/可移动接收器）+ 圆形碰撞的球（小游戏）即可；不要做复杂刚体/斜坡。Z 方向宽度足够两人错身；玩家之间不碰撞（可重叠），避免拥挤和卡住。 
- 移动输入：客户端/ bot 发送**世界空间方向** `{type:'move', x, z}`（长度 ≤1）；客户端用自己相机的 yaw 把摇杆转成世界方向（相机接口见 §6）。这样 LAN 两人独立镜头互不影响，本地分屏也各用各的镜头。 
- 相机-相对方向约定：`cameraYaw` 的朝向向量为 `(cos(yaw), 0, sin(yaw))`；右方向为 `(-sin(yaw), 0, cos(yaw))`；世界移动 = 前向 * stickForward + 右向 * stickRight。`getCameraYaw` 默认 0 看向 +X。 
- 跳跃输入：`{type:'jump'}` 按下、`{type:'jump-release'}` 松开；模拟需支持按住跳得更高。 
- 掉落/出界：`y < bounds.killY` 或 x/z 超出 bounds 一定余量 → 该玩家进入 respawn（约 400ms 不可控）→ 回到当前检查点，清除临时效果，保留物性袋与接收器状态；不扣命、不失败。事件 `respawn`。 
- 检查点：`checkpoints` 数组；任一玩家进入检查点 `r` 范围且索引更靠后 → 更新全队检查点位置；事件 `checkpoint`。重生位置：优先用检查点自带 `spawn0/spawn1`，否则检查点 (x,y,z) 按 slot 在 Z 方向错开 ±0.55。 
- 检查点/重生不应把某个玩家从前面的进度硬拉回很远；重生只影响掉落者（除非重开本章）。

### 2.3 星门与幕切换
- 每幕（前两幕）有一个 `doors[0]`：`{id, x,y,z, r, toAct}`。两人都在 `r` 范围内各自按 `interact`（○ / Q）表示“一起推门”；都按下后，`toAct` 幕加载，双方传送到新幕 `spawns`，清除临时效果，保留物性袋，重置检查点到新幕起点。离开范围会清掉自己的按下状态。事件：`door-press`、`act-change`。
- 第三幕无门；终章四星灯全亮触发 ending（见下）。
- 幕切换过渡由渲染器/UI 处理（黑场/星星转场/标题卡，约 1.0–1.4s），期间输入可忽略。建议模拟在切换时用 `phase:'transition'` 或直接切换 act 并发出事件；约定：模拟在切换后 `act` 立即变，客户端据此重建场景/标题卡。玩家在新幕出生并短暂无敌/不可控 0.5s（防止误触）。 
- 每幕开始/检查点不重置物性袋；源在每个 act 单独定义，可重复借。

### 2.4 终章
- 第三幕 `receivers` 中有 4 个 `kind:'star'` 且 `accepts` 分别为四种物性（及对应 `finale:true`）；全部 active 后：
  - 进入 `phase:'ending'`，记录 `endingStartedAt`；玩家不可控；约 3.0–4.0 秒后 `phase:'complete'`，`result()` 返回合作结果；
  - 事件 `ending-start`、`complete`。
- 结果：`{winner:null, reason:'chapter-complete', stats:{coop:true, title:'星光重聚', summary:'...', notes:[...], timeMs, stars, miniWinner, quit:false}}`。`notes` 含用时、星屑、弹弹球结果、借过的物性数量等。
- 退出：暂停菜单「回到借物铺」→ input `{type:'quit'}` → `result()` 返回 `{winner:null, reason:'quit', stats:{coop:true, title:'先回借物铺歇一会儿', summary:'...', notes:[], quit:true}}`；LAN 下壳层收到 game:over 后调用 `room:toLobby` 返回大厅，本地模式直接回首页。
- 暂停：`{type:'pause-toggle'}` 可被任意玩家触发（对局中/小游戏中）；暂停时 `phase='paused'`，`pausedBy=slot`，模拟仍 `tick` 但不推进玩法；允许输入 `{type:'pause-toggle'}`（继续）、`{type:'resume'}`、`{type:'restart-act'}`、`{type:'quit'}`；重开本章重置当前幕（不退出对局）；其它输入忽略。暂停时 `snapshot.phase` 仍为 `paused`，UI 显示遮罩；恢复后继续。 
- 重开本章：玩家回当前幕起点、清空临时效果、接收器/星屑/小游戏状态重置为当前幕初始；物性袋如何？建议**清空物性袋**，让玩家重新借（因为谜题与已借物性会在起点重新出现，避免带错状态；也可保留；约定：清空并给当前幕初始物性袋为空）。当前幕检查点重置为首个检查点。结束当前幕时物性袋保留。
- 必须保证任何状态都能通过「重开本章」恢复可玩，不能软锁。

### 2.5 双人竞技小游戏「星光弹弹球」
- 触发：第二幕 `minigame` 数据中的 `trigger` 区域，双方进入后自动开始；或由 `trigger` 区域 + 双方 `interact` 确认。为手柄简单，**双方都进入触发区自动开始**，3 秒导入后发球。
- 场地：圆形/矩形浮空球场（由 `minigame.arena` 的平台定义；可在第二幕几何里预先建好）；两个球门位于左右两端（P1 守左门，P2 守右门；球进左门 = P2 得分，进右门 = P1 得分）。大星星球；双方自动获得“弹力靴”（提升跳跃，禁用物性能力）；用移动撞球，把球撞进对方球门。
- 规则：先到 2 球或 50 秒（可调）结束；时间到分高者胜，平局为平局；进球后短暂重置球与玩家位置（约 1s），不重置比分。结束后停留约 3s 显示结果，自动把双方传送回 `postSpawns`，继续主线（把该幕检查点推进到球后位置）。 
- 球：XZ 平面圆形，半径约 0.85m；球员撞球给速度（可按相对速度/接触冲量，上限；摩擦衰减）；球出界反弹。只做 2D 平面物理即可（Y 不参与）。
- 小游戏无人获胜或平局都可继续；`miniWinner` 记录 0/1/null；胜者贴纸不影响能力。事件：`minigame-start`、`minigame-goal`、`minigame-end`、`minigame-resume`。 
- 可用简化实现，但必须能完整跑完、有乐趣、能整蛊（撞人/撞球）。若时间实在紧，可将“先到 2 球”改为“60 秒内进球多者胜”，但需在关卡数据/UI 中一致。

---

## 3. 关卡数据 `public/adventure/shared/levels.js`（由 level-dev 拥有）

导出 `ACTS`（长度 3）与 `MINIGAME`（可放在第二幕的 `minigame` 字段）。全部坐标使用米，Y 向上，+X 为大致前进方向。单位/形状请与 sim、renderer 对齐。

```js
export const ACTS = [
  {
    id: 'shop', no: 1, title: '打烊后的借物铺', en: 'AFTER HOURS',
    theme: 'shop',
    bounds: { xMin: -3, xMax: 62, zMin: -10, zMax: 10, killY: -7 },
    spawns: [{ x: 3, y: 1.5, z: 0 }, { x: 3, y: 1.5, z: 1.4 }],
    checkpoints: [
      { id: 'shop-1', x: 3, y: 1.5, z: 0, r: 2.2, spawn0:{...}, spawn1:{...} },
      // ...
    ],
    platforms: [
      // x,y,z = 盒中心；w,h,d = 尺寸；style 为渲染风格标签：'wood'|'plank'|'shelf'|'book'|'cloud'|'stone'|'metal'|'roof'|'cushion'|'glass'|'floor'
      { id: 'floor', x: 25, y: -0.5, z: 0, w: 58, h: 1, d: 16, style: 'wood', kind: 'floor' },
    ],
    sources: [
      { id: 'balloon', prop: 'float', x: 6, y: 2.4, z: -2, r: 2.4, visual: 'balloon', label: '气球' },
    ],
    receivers: [
      // accepts = 需要的物性；kind: 'rise'|'slide'|'magnet'|'bouncePad'|'star'
      // 初始位置 x,y,z 与尺寸 w,h,d；激活后按 move（相对位移）在 durationMs 内移动到新位置（bouncePad/star 一般 move 为 0）
      // solid: true=参与玩家碰撞；false=纯视觉/目标（如星灯）
      // 颜色/形体 visual 给渲染器参考：'cloudBridge'|'iceSlab'|'metalSlab'|'springPad'|'starLamp' ...
      { id: 'cloud-bridge', accepts: 'float', kind: 'rise', x: 12, y: -1.2, z: 0, w: 5, h: 0.5, d: 4,
        move: { x: 0, y: 1.7, z: 0 }, durationMs: 900, solid: true, visual: 'cloudBridge', label: '云桥' },
    ],
    doors: [
      { id: 'shop-door', x: 58, y: 1.2, z: 0, r: 2.8, toAct: 1, label: '去浮空夜市' },
    ],
    collectibles: [{ id: 'shop-star-1', x: 18, y: 3.2, z: -5, r: 1.0 }],
    anchors: [], // 磁力锚点（第三幕需要）：{ id, x,y,z, r: 8 }
    minigame: null,
    hints: [
      // 可选：世界内的提示文本/触发点；不要写成长教程
    ],
  },
  // ... market, tower
];
```

- 每幕至少：起点安全平台、一条无物性也能基本移动的路径、一个带明显高亮的物性源、一个需要匹配物性的接收器、至少 2 个检查点、星门、3 枚星屑（可后补）。 
- 所有谜题必须**只用普通输入**可解，不能靠跳跃接缝运气；平台间隙/高度要留余量（建议单跳可达水平 ≤ 3.5m、高度 ≤ 1.8m；有 float/bounce 时可更大）。 
- 需要视觉上的“世界提示”：如高台/桥的位置、接收器的凹槽/颜色标记、物性源的视觉；渲染器会按 `visual`/`style` 构建，level-dev 在 `docs/adventure/WALKTHROUGH.md` 写清每幕解法、重要坐标、检查点、星屑位置。 
- 星门、小游戏触发区、终章 4 星灯都需在数据中明确。 
- 为 QA 自动通关，level-dev 与 sim-dev 共同产出 `docs/adventure/SOLUTION.md`（或 tests 中的脚本）说明每个 puzzle 的输入/动作顺序；不能靠测试后门传送。 
- 坐标、平台必须不把玩家卡住；出生点/检查点不得在碰撞体内；可站立面 y 与角色脚底关系由 sim 约定（建议角色位置为脚底？由 sim-dev 与 level-dev 约定并写清；推荐玩家 `y` 为脚底，平台 `y` 为顶面高度——sim-dev 定稿后在 brief 补充或直接通知）。**重要：先定“玩家 (x,y,z) 是脚底中心还是胶囊中心”并同步给 level-dev/renderer。**（建议：玩家 y 为脚底；level 平台 x,y,z 为盒子中心，顶面 = y + h/2；检查点/出生点 y 为脚底。）
- 角色出生朝向 +X；相机默认在 -X 后方看向 +X。

---

## 4. 模拟接口 `public/adventure/shared/sim.js`（由 sim-dev 拥有）

- 必须纯 ESM、无 DOM/Node API、无随机（或只用传入 rng）；同一输入序列确定输出（方便测试/回放）。
- 导出：
```js
export function createSimulation(options = {}) {
  // options: { mode: 'lan'|'local', players: [{slot,name}], rng?, now? }
  return {
    input(slot, payload),   // 见 §4.2
    tick(dtMs),             // 接受固定步长；内部 clamp dt (建议 0..50ms)；测试可传 1000/60
    snapshot(),             // JSON 可序列化，≤ ~12KB（60Hz 发送）
    events(),               // 返回并清空本 tick 事件数组
    result(),               // null 或 chapter-complete/quit 结果
    getPhase(),             // 可选
  };
}
```
- **tick 固定步长**：房间循环可能一次补多帧，按 dt 执行；tick 在 `complete` 后幂等不再改变。 
- **输入校验**：坏 slot、非对象 payload、NaN/Infinity、越界 move、重复/洪泛全部安全（忽略/钳制）；`move` 长度限 1；动作按键在 phase 不允许时忽略。 
- **服务端插件** `server/games/borrowed-wonders.js`：
```js
import { createSimulation } from '../../public/adventure/shared/sim.js';
export default { id:'borrowed-wonders', title:'万物皆可借', tickRate:60,
  create(ctx) { const sim=createSimulation({mode:'lan',players:ctx.players}); return {
    input(slot,p){sim.input(slot,p);}, tick(dt){sim.tick(dt);},
    snapshot(){return sim.snapshot();}, events(){return sim.events();}, result(){return sim.result();}
  }; } };
```
  - 不需要 `ctx.store`（本轮不做持久化存档；检查点/重开由在局内模拟负责）。不要改 roomManager/server 其他文件。 
  - Registry 自动发现；`/api/info` 里会出现 `borrowed-wonders`。 
- **输入 payload**：
  - `{type:'move', x, z}` — 世界方向，长度 ≤1；持续；每 tick 使用最近一次；若 120ms 未更新可减速停止（或由客户端保持发送；写清）。建议模拟保留到最后一次输入，长时间无输入则视为 0（比如 250ms）。
  - `{type:'jump'}`, `{type:'jump-release'}`
  - `{type:'ability', self?: boolean}`（self 仅 P2 强制给自己）
  - `{type:'cycle'}`（P2 切换物性；P1 忽略）
  - `{type:'interact'}`（星门；如另有交互）
  - `{type:'pause-toggle'}`（任意玩家，对局/小游戏/暂停中有效；ending/complete 中忽略）
  - `{type:'resume'}`, `{type:'restart-act'}`, `{type:'quit'}`（仅 paused 时可接受；restart-act/quit 也可允许 pause 中由任意玩家发起） 
  - 其它一律忽略。
- **Snapshot（建议形状，均可调整，但需写进 docs/adventure/CONTRACT.md 并同步给 renderer/ui）**：
```js
{
  v:1, t: 12345, phase:'playing'|'paused'|'minigame'|'ending'|'complete',
  pausedBy: null|0|1, act: 0,
  actName: '打烊后的借物铺', theme:'shop',
  players: [{slot, x,y,z, yaw, vx,vy,vz, onGround, effect:{prop,remainingMs}|null, respawning: boolean}],
  bag:['float'], selected:'float'|null,
  receivers:[{id, active, x,y,z, moving:boolean}],
  stars: 2, starsTotal: 9, collected:['shop-star-1'],
  prompts: {0:{kind, text, targetId?}|null, 1:{...}|null},
  door: {id, inside:[bool,bool], pressed:[bool,bool]}|null,
  mini: null | {active, phase:'intro'|'play'|'goal'|'done', scores:[0,0], timeLeftMs, ball:{x,z,vx,vz}, winner:null|0|1, resultShown:boolean, countdownMs},
  ending: null | {elapsedMs, stars:[...]},
  inputs? no.
}
```
  - `prompts` 要包含 P1/P2 当前可用的上下文操作（如“借取 浮力 · 气球”“赋予 浮力 · 云桥”“赋予 弹力 · 小取”“收回 弹力”“○ 一起推门”），供 HUD 显示；renderer 也可用 `targetId` 做高亮。 
  - 物性袋/选中物性/冷却等都要在快照里可读。 
- **事件**（建议列表，至少覆盖）：`borrow`, `already-borrowed`, `clear`, `apply`, `fizzle`, `jump`, `land`, `bounce`, `respawn`, `checkpoint`, `star`, `door-press`, `act-change`, `minigame-start`, `minigame-goal`, `minigame-end`, `ending-start`, `complete`, `pause`, `resume`, `restart-act`, `quit`。每个事件必须有 `type` 字段，可序列化，小；不需要包含秘密信息。 
- **测试** `tests/borrowed-wonders.test.js`（node:test）：
  - 契约/基本移动/跳跃/碰撞/掉落复活/检查点；
  - 物性借取、清空、赋予目标优先级、self 强制、错误物性、袋与选中循环；
  - 四种玩家效果（float/bounce/slick/magnet anchor）；接收器激活、门、幕切换、终章、结算；
  - 小游戏触发、得分、计时结束、回到主线；
  - 暂停/重开本章/退出/结束幂等；
  - 坏输入/NaN/洪泛/重复； 
  - **至少一个“完整通关”测试**：用正常输入 API + bot 从第一幕走到 ending 并验证 result/stats；可以按 level 的解法脚本实现。若 level-dev 的 bot/solution 可用，联合调试。 
  - 测试用 import 路径 `../public/adventure/shared/...`；不要写正式存档。 

---

## 5. 输入与手柄（`input.js` / `nav.js`，由 gamepad-dev 拥有）

- 完整支持 **PS4 / PS5**（标准 Gamepad API `mapping === 'standard'`，浏览器蓝牙/有线均可）；Xbox 等标准手柄也兼容；Chromium/Edge。 
- 原始按钮映射（standard）：
  - 0 ✕ Cross；1 ○ Circle；2 □ Square；3 △ Triangle；4 L1；5 R1；6 L2；7 R2；8 Share；9 Options；10 L3；11 R3；12 D-pad Up；13 Down；14 Left；15 Right；16 PS；17 Touchpad。 
  - 游戏：左摇杆移动；右摇杆视角；✕ 跳；□ 借/予；△ 切换物性；○ 互动（星门等）；L1 + □ = P2 强制给自己；Options = 暂停/继续；R3 = 重置相机；左摇杆下压（L3）无必须动作。 
  - 菜单：D-pad/左摇杆移动焦点；✕ 确认；○ 返回/关闭；L1/R1 切换页签（如需要）；Options 暂停/返回；菜单焦点要明显（粗描边+放大+对比色），可带轻微音效由 shell 播放。 
- 死区：左/右摇杆径向死区 0.18–0.22（左摇杆移动），右摇杆死区 0.16–0.2；去抖；边缘归一化；防止漂移；手柄热插拔；多个手柄时按连接顺序映射（`navigator.getGamepads()` 遍历非空）。 
- 按键边缘检测：菜单/动作键需去抖，避免一帧多次触发。 
- 震动：`gamepad.vibrationActuator.playEffect('duck-rumble' or 'dual-rumble')` 可用时：落地、赋予/借取、弹跳、进球、通关、星门等；轻量、可关。失败/不支持则安全 no-op。 
- 键盘/鼠标备用（LAN 每人各自设备）：WASD/方向键移动（按角色相机旋转），Space 跳，E 借/予，R 切换，Q 互动，Shift+E 强制给自己，Esc 暂停，鼠标拖动/滚轮控制相机，C 重置相机；在触屏手机上不要求完整操作，但页面应可用（至少能看提示/加入房间）。本地同屏：手柄 0 → P1，手柄 1 → P2；键盘作为 P1 备用；没有第二手柄时提示“本地同屏需要两个手柄”。 
- 键位/PS 图标：使用 SVG 几何符号（✕ ○ □ △、L1/R1、Options 等），不依赖外部图片；`nav.js` 可以把 `data-gp` 提示渲染成 PS 风格图标；`input.js` 暴露按钮状态。 
- **nav.js**：基于 DOM `data-nav` / 可聚焦元素的空间/列表导航；支持 `data-nav-back`、`data-nav-initial`、动态启用/禁用/隐藏；焦点变化时滚动到可见；避免与游戏执行时冲突（游戏运行中暂停 nav，暂停/结束/大厅重新启用）。 
- 必须测试：注入虚拟手柄（Playwright `addInitScript` 覆盖 `navigator.getGamepads`）走完“标题 → 本地同屏/局域网 → 开始 → 游戏 → 暂停 → 重开 → 结束 → 返回”纯手柄路径；真实手柄不在场时用标准映射虚拟手柄验收，并记录未做真机实测。 
- 输出文件：`public/adventure/input.js`（`createInputManager`）、`public/adventure/nav.js`（`createNav` 或 `enableNav`）、`public/adventure/gamepad.css`（焦点样式）、`docs/adventure/GAMEPAD.md`。 
- 与 shell 的接口建议：
```js
const input = createInputManager({ mode:'lan'|'local', mySlot:0|1 });
input.update(); // 或内部 rAF；消费者每帧读取
input.getGameplay(slot) -> { moveX, moveY, jumpPressed, jumpHeld, jumpReleased, abilityPressed, selfModifier, cyclePressed, interactPressed, pausePressed, cameraX, cameraY, cameraResetPressed }
input.getMenu() -> { up,down,left,right,confirm,back,tabLeft,tabRight,pause }
input.rumble(slot, {strong=0..1, weak=0..1, ms=100})
input.getConnectedCount()
```
  - 具体字段名可在 `docs/adventure/CONTRACT.md` 里定稿并通知 shell/renderer/QA；保持向后兼容。 

---

## 6. 渲染器 `public/adventure/render/renderer.js`（由 render-dev 拥有）

- 只使用 Three.js（`/adventure/vendor/three/three.module.min.js`）+ Canvas/程序化几何/纹理；**不加载外网资源**。 
- 导出：
```js
export function createRenderView({ container, mode, mySlot, input, quality = 'high' }) {
  return {
    setSnapshot(snapshot),
    onEvent(evt),
    getCameraYaw(slot),              // 相机水平朝向，约定见 §2.2
    setCameraInput(slot, {x, y, reset}), // x/y ∈ [-1,1] 右摇杆视角；reset 按下时回正
    render(dtMs),
    resize(),
    destroy(),
  };
}
```
- 职责：
  - 根据 `shared/levels.js` 构建三幕场景与可移动/接收器几何；根据 snapshot 更新玩家、接收器、星屑、星门、小游戏球、效果视觉； 
  - 卡通风格：柔和灯光、雾/星空、暖色灯笼、粒子、光晕、阴影；角色为程序化几何的可爱毛球精灵（P1 小取：珊瑚粉、长耳/尾巴、围巾、小挎包；P2 小予：电青、圆耳/尾巴、围裙、星形笔/小灯），含 idle/跑/跳/落/弹/滑/借/予/受击/欢呼等程序动画； 
  - 每个玩家自己的第三人称相机（跟拍、右摇杆环绕、R3 回正、相机碰撞可选）；**局域网 `mode:'lan'` 只渲染本机相机全屏**；`mode:'local'` 用同一 WebGLRenderer 的 scissor/viewport 做**左右（宽屏）或上下（窄屏）分屏**，两套相机各自跟随 P1/P2；两人独立视角。 
  - 相机：默认在角色后上方，看向 +X；右摇杆可环绕；不强制自动回正（R3 或超时缓慢回正可实现）；相机移动平滑；避免穿模/穿地（至少基本处理）；相机输入由 `setCameraInput` 传入；`getCameraYaw(slot)` 实时返回。 
  - 小游戏阶段：可用固定/俯视的球场相机（双方相同）；LAN 两端各自全屏显示；本地分屏各半显示（可以同角度/略不同）；球、比分/计时由 HUD 显示。 
  - 终章：四星灯亮起、风车旋转、星星粒子、吸吸出现/旋转、相机可自动拉远或切镜头；在 `ending` 阶段让场景演出（不需要做复杂过场动画，但要有明确的灯光/风车/角色欢呼）。 
  - HUD 与 2D UI 不归渲染器（由 shell 做；renderer 只做 canvas 和世界内 3D 标记、粒子、光晕）。 
  - 需提供 `?quality=low`（或自动检测）低画质档，便于无头/低端设备验收：低阴影、低像素比、少粒子；但正常画质要漂亮。 
  - 性能：目标 60fps（桌面 GPU）；使用合并/复用几何，限制光源/阴影数量；分屏时降低像素比/阴影。 
  - `destroy()` 清理 rAF/监听/几何/材质/webgl renderer。 
- 需要配合 `tools` 或临时入口自测渲染（可让 lead 提供临时 `?test=1` 页面）。 
- 别修改 `public/adventure/vendor/**`。 

---

## 7. 音频 `public/adventure/audio.js`（audio-dev）

- 自包含 WebAudio 引擎（不修改 `public/js/audio.js`），使用合成器/本地生成资源；无外网依赖。 
- 导出 `createAdventureAudio()`：`unlock()`, `setMuted()`, `isMuted()`, `toggleMuted()`, `setScene('hub'|'shop'|'market'|'tower'|'minigame'|'ending'|'silent')`, `sfx(name, opts)`, `destroy()`。首次手势后解锁；支持浏览器自动播放限制；静音偏好写 `localStorage`（可用 `borrowed-wonders:muted` 或读 `duo-arcade:muted` 初始值）。 
- BGM：至少 4 个可循环/切换的场景音乐（标题/借物铺：温暖八音盒/lofi；夜市：轻快弹跳/蒸汽波；钟楼：神秘钟声/弦乐/合成器；终章：温暖高潮/合唱感和声；可以复用/变奏）；不同场景用不同调式/配器/速度，有记忆点。小游戏可以用夜市 BGM 变奏或更快版本。 
- SFX：至少 20 个（UI 移动/确认/返回、跳跃、落地、借取、赋予、清空、错误 fizzle、弹跳、滑、磁力拉拽、星屑、检查点、星门、进球、哨声、倒计时、通关、贴纸、风车、吸吸等）；全部可安全重复调用、无爆音；可做成音量适中。 
- 资源可放 `public/audio/games/borrowed-wonders/**`（如需 WAV/MP3，总大小控制）。若纯合成，代码本身即资源。 
- 文档 `docs/adventure/AUDIO.md` 说明曲目、音效与静音/解锁。 
- 测试：在 Node 或浏览器无控制台错误；静音/解锁安全；可选离线渲染 smoke。 

---

## 8. 独立壳层 / 大厅 / 联机 / 暂停 / 结束（shell-dev + gamepad-dev + lead）

- 页面 `/adventure/index.html`（静态由现有 Express 提供），不经过现有 `App` 的 2D 大厅。独立 UI 视觉沿用电玩街气质但可更“冒险大片/童话舞台”：深蓝紫夜空、暖金、星星、票根、大标题、发光按钮；电视远看友好（大字号、高对比、居中）。 
- 页面状态机：
  1. **标题/大厅**：大标题「万物皆可借」、章节副标；三个主入口：`本地同屏（双手柄）`、`局域网双人`、`操作说明`；显示手柄连接状态与 PS 提示；可静音；可回电玩街（链接，游戏手柄可选中）。初始焦点「本地同屏」，纯手柄可操作。默认角色名小取/小予，不收文本输入。 
  2. **局域网**：`创建房间` / `加入房间`。创建后显示 4 位房间码、二维码（`/api/qr?text=...`）、邀请链接（`/adventure/?room=CODE`）和等待状态；客人可扫码/打开链接自动加入（`?room=CODE`），或用手柄在**屏幕键盘**上输入 4 位暗号后加入（新手柄完整流程）。双方入座后自动 `ready`；房主按 ✕「出发」；房主/客人可返回。若用 URL 直接带 `room` 参数，页面自动尝试加入（有 4 位暗号直接连接）；也可显示加入确认。 
  3. **本地同屏**：无需服务器房间；显示需要 2 个手柄/可用键盘 P1 的提示；检测 ≥2 手柄后按 ✕ 开始；单手柄时提示并仍可返回；开始后本地模拟双人 + 分屏。 
  4. **游戏**：3-2-1 预卷（LAN 由 `game:start.startAt` 对齐；本地自管），加载渲染器、开始输入/音频；HUD：幕名/时间/星屑/物性袋（P2 选中物性高亮）/玩家状态（效果剩余、重生提示）/底部操作提示/手柄图标/静音；暂停遮罩（继续/重开本章/回到借物铺/操作说明/静音）；小游戏 HUD（比分、倒计时、结果）；终章/结算层（用时、星屑、弹弹王、操作提示；回大厅/再玩一次）。 
  5. **回到借物铺**：LAN 对局中暂停退出时，模拟返回 quit 结果 → 壳层收到 `game:over` 后调用 `room:toLobby` 回房间等待页（双方同步）；本地直接回大厅。 
- **使用现有房间协议**（不修改 server）：
  - 连接 `io()`；事件 `room:create {name}`, `room:join {code,name}`, `room:ready {ready}`, `room:select {gameId:'borrowed-wonders'}`, `room:start`, `room:toLobby`, `room:leave`, `game:input`, `clock:sync`；监听 `room:update`, `game:start`, `game:state`, `game:event`, `game:over`, `game:aborted`, `room:notice`。 
  - 自动就绪：收到 room:update 且处于 waiting、2 人、gameId=borrowed-wonders 时，发送 ready true；房主按「出发」发送 room:start（只有房主可以）。 
  - `game:start` 后按 `startAt` 做 3-2-1 预卷；`game:state` 更新；`game:event` 转发；`game:over` 展示结算/回大厅；`game:aborted`（掉线等）回大厅并提示。 
  - LAN 需要运行在现有页面同源，`/socket.io/socket.io.js` 可用。 
  - 若已有 `room` 会话参数与自动加入冲突，需处理错误提示并可重试。 
- **暂停/返回**：
  - 任意玩家按 Options → 发送 `{type:'pause-toggle'}`；模拟暂停并广播；壳层显示遮罩；再按 Options/选择「继续」→ `pause-toggle` 或 `resume`。 
  - 重开本章：发送 `{type:'restart-act'}`（暂停时）；本地模式同 sim API。 
  - 回到借物铺：二次确认后发送 `{type:'quit'}`；LAN 等待 `game:over` 后调用 `room:toLobby`，本地回首页。 
  - 掉线/离开：LAN 收到 `game:aborted` 回等待/大厅；房间不存在/已满/已开局显示错误并允许返回。 
- **本地分屏**：`mode:'local'` 下由壳层/`game.js` 驱动本地 `createSimulation`（固定 60Hz），读取两个手柄输入、发送给 sim、消费事件、更新 renderer；无需服务器/房间；可返回大厅；完成可「再玩一次」。渲染器需要 `mode:'local'` 才分屏。 
- **输入接入**：使用 gamepad-dev 的 `input.js`、`nav.js`；游戏态用 `getGameplay`；暂停/结束/大厅换成 nav。确保 nav 与 input 不互相抢焦点/不重复触发；暂停时 `nav` 激活。 
- **移动端**：网页/大厅至少可正常显示并可加入房间；由于手柄/键盘优先，触屏手机不保证完整游玩；在触屏设备上给出提示“建议在电脑/电视上使用手柄游玩”。 
- **全屏/TV**：布局在 1920×1080、1440×900、1280×720、手机竖屏不溢出；标题和关键按钮大；可加全屏按钮（Fullscreen API + 手柄选择）。 
- **入口**：本轮先独立入口 `/adventure/`；lead 负责最终在电玩街首页加一个显眼链接/横幅，并在 docs/README 说明。壳层的大厅也提供“返回电玩街”链接。 
- **HUD/提示**：上下文提示来自 `snapshot.prompts`（sim 生成），用 PS 图标显示 `□ 借取 浮力 · 气球` 等；同时在游戏加载/暂停时提供简明操作表。不要用长教程打断游戏。 
- 具体页面/布局、cover 图可由 UI 开发者设计；目标：让人第一眼想点进去。做一张 `public/adventure/art/cover.svg`（或 PNG/WebP）用于大厅/分享；视觉需与 3D 场景一致（可以手绘 SVG 插画）。 

---

## 9. 文件归属（只写自己的；不要改 Season 2 共享文件或其他游戏）

| 角色 | 归属文件 |
|---|---|
| **lead** | 本 brief、`public/adventure/vendor/three/**`、最终入口集成（赛季结束后）、`docs/ADVENTURE_QA.md`、`docs/adventure/CONTRACT.md`（整合）、README 更新 |
| **sim-dev** | `public/adventure/shared/properties.js`, `public/adventure/shared/sim.js`, `server/games/borrowed-wonders.js`, `tests/borrowed-wonders.test.js` |
| **level-dev** | `public/adventure/shared/levels.js`, `public/adventure/shared/story.js`, `tests/adventure-levels.test.js`（可选）, `docs/adventure/STORY.md`, `docs/adventure/WALKTHROUGH.md` |
| **render-dev** | `public/adventure/render/**`, 可加 `public/adventure/render/README.md`；不改 index/shell/input |
| **ui-dev（shell）** | `public/adventure/index.html`, `public/adventure/shell.css`, `public/adventure/shell.js`, `public/adventure/game.js`, `public/adventure/session.js`, `public/adventure/art/**`（封面/logo）、`docs/adventure/SHELL.md` |
| **gamepad-dev** | `public/adventure/input.js`, `public/adventure/nav.js`, `public/adventure/gamepad.css`, `docs/adventure/GAMEPAD.md` |
| **audio-dev** | `public/adventure/audio.js`, `public/audio/games/borrowed-wonders/**`, `docs/adventure/AUDIO.md` |
| **qa-dev** | `scripts/adventure/**`, `screenshots/adventure/**`, `docs/adventure/QA.md`；不改游戏代码，只报告问题 |

**禁止**修改 Season 2 正在动的文件：`public/js/game-meta.js`、`public/js/app.js`、`public/index.html`、`public/css/arcade.css`、`public/css/zones.css`、`public/js/audio.js`、`server/roomManager.js`、`server/app.js`、`server/index.js`、`README.md`、`package.json`、`docs/SEASON2_BRIEF.md`、`docs/CONTRACTS.md` 等。也不改旧游戏文件。所有新代码放新目录；需要的共享改动告诉 lead。 
⚠️ 特别注意：另一位 lead 的 Season 2 工作正在同一工作区进行；**不要碰他们的文件/新游戏**。`.git` 不存在；请谨慎保存、不要覆盖别人文件。 

---

## 10. 测试与验收要求

- 每个 owner 对自己模块做 `node --check` / 单元/浏览器自测；测试脚本不用真实计时器（模拟用固定步长）；不写正式存档。 
- **Sim**：`node --test tests/borrowed-wonders.test.js` 全过，含完整通关测试。 
- **浏览器 E2E（QA）**（Edge/Playwright 系统 Edge；用 `startServer({port:0})` 或指定测试端口）：
  1. 纯手柄（虚拟 Gamepad API）从 `/adventure/` 标题 → 本地同屏开始/暂停/重开/返回 → 游戏内移动、跳跃、借/予、完成第一个谜题；竖屏/横屏/大屏截图。 
  2. 局域网双人：两个独立浏览器上下文（桌面 + 手机或双桌面）创建房间/扫码或暗号加入 → 自动准备 → 房主出发 → 3-2-1 → 两页各自独立视角、看到对方/机关同步 → 暂停/恢复/退出回大厅。 
  3. 物理交互、物性组合、失败重生（把角色送下平台）、小游戏、终章、完整通关（可用 `?test=1` 自动通关/正常输入 bot；必须实际走完流程，不是静态页面）。 
  4. 0 console error / pageerror / 404（允许第三方无）；HUD 不溢出；TV 分辨率截图；音频静音/无报错。 
  5. 真机 PS4/PS5 手柄/蓝牙/震动：本机若有手柄则实测；没有则用标准映射虚拟手柄按键级验收，并在 QA 中如实写明未做真机实测。 
- **失败复活**：掉落到 killY → 回检查点；重开本章；暂停中退出等。 
- **整体验收**：`npm test` 旧测试仍全过（或至少 285+§ 新测试；不破坏 Season 2 新测试），`/adventure/` 能独立访问，电玩街首页有入口。 
- 性能：桌面/电视分辨率下帧率可信；无头 E2E 可用 `?quality=low` 降画质。 

---

## 11. 协作与里程碑

- 所有沟通用中文短句；先落盘可运行版本，再打磨。每 25–35 分钟给 lead 发一条 2 行进度（已可玩/阻塞/需要接口）。 
- 首轮落盘顺序建议：
  1. 30 分钟内：lead 搭好目录/Three vendor（已完成），sim-dev 建立 `properties.js` + sim 骨架；level-dev 先发一版最简 `levels.js`（第一幕至少能跑），随后迭代；render-dev 做基础 3D 场景/角色/相机（可先用临时测试场景）；gamepad-dev 发 `input.js` 初版；ui-dev 搭 `index.html` 标题/入口与页面骨架；audio-dev 做 hub 音乐 + 核心 SFX 初版。
  2. 60–90 分钟：第一幕本地/联网可玩，渲染器能看到 3D 世界和两人；手柄能开/玩/暂停；音乐/音效初版。
  3. 120–180 分钟：三幕 + 小游戏 + 终章；两套模式；全部测试；打磨视觉/音效/手柄；E2E 完整通关。
  4. 最后：lead 整合入口、文档、最终验收。 
- 任何接口变更以 `docs/adventure/CONTRACT.md`/lead 公告为准；各 owner 在群里同步；不要等别人完美再集成。 
- 最后交付给 lead：改动文件、接口说明、测试/E2E 证据、已知问题；结尾按群规矩写【收尾】。 

---

*BORROWED WONDERS · 万物皆可借 — 今晚，借一点星光。*
