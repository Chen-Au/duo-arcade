# 《万物皆可借》共享模拟 · 接口与口径（SIM.md）

> Owner: sim-dev ｜ 代码：`public/adventure/shared/properties.js`、`public/adventure/shared/sim.js`、`server/games/borrowed-wonders.js`、`tests/borrowed-wonders.test.js`
> 本文件是 sim ↔ level ↔ render ↔ shell/UI ↔ QA 的唯一口径来源；与 brief 冲突时以 brief 为准并在此记录偏差。
> 最近更新：**真实三幕关卡（level-dev 的 `shared/levels.js` + `SOLUTION`）已用正常 `input()` 自动通关**（9/9 星屑、小游戏 P1 2 球、四灯终章 → ending → complete）；fixture 全流程同样通过；LAN 房间（Socket.IO）冒烟通过（create/join/select/ready/start → 60Hz state → pause → quit → game:over）。`node --test tests/borrowed-wonders.test.js` 共 39 项全过。

---

## 1. 坐标与碰撞约定（level-dev / render-dev 必读）

| 对象 | 约定 |
|---|---|
| **玩家** | `(x, y, z)` = **脚底中心**；半径 `0.34`，高 `1.15`；碰撞盒 `[x±0.34] × [y, y+1.15] × [z±0.34]` |
| **平台** | `(x,y,z)` = 盒中心，尺寸 `w/h/d`；**顶面 = y + h/2**，底面 = y − h/2 |
| **接收器** | 同平台盒；`(x,y,z)` 是初始盒中心，`move` 是相对位移，`durationMs` 内到达；`solid:true` 参与碰撞并带动站在上面的人 |
| **检查点 / 出生点** | `y` = 脚底；重生位置优先 `spawn0/spawn1`，否则 `(cp.x, cp.y, cp.z ± 0.55)` |
| **物性源 / 星屑 / 门 / 磁力锚点** | `(x,y,z)` = 世界点中心 |
| **朝向** | +X 为前进方向；`yaw`：前向 `(cos yaw, 0, sin yaw)`，出生 `yaw = 0`；移动时朝向移动方向；渲染可用 `players[i].yaw` |
| **渲染位置** | 直接使用 snapshot 的 `players[i].x/y/z`（脚底）；角色模型从脚底往上画 |
| **小游戏球** | snapshot `mini.ball.{x,z,vx,vz}`（2D 平面）；球 y 可画在球场地面上方 `ballRadius` 处；球半径、场地范围见 `MINIGAME` |

### 判定距离（均用玩家身体中心 = 脚底 + 0.575）

| 交互 | 判定 |
|---|---|
| P1 借源 | 身体中心到源中心 **3D** 距离 ≤ **2.6**（`TUNING.BORROW_RANGE`）；`source.r` 仅渲染用 |
| P2 赋予接收器 | 身体中心到接收器**当前 AABB 表面**最短距离 ≤ **3.2**（`TUNING.RECEIVER_RANGE`）。接收器初始位置离玩家太远会够不到（见 §3.3 注意） |
| P2 赋予队友 / P1 收回队友 | 两个身体中心 **3D** 距离 ≤ **3.4** / ≤ **2.6** |
| 检查点 | XZ 距离 ≤ `cp.r` 且 `|脚底 y − cp.y| ≤ 2.5` |
| 星屑 | 身体中心到星屑中心 3D 距离 ≤ `r + 0.3`（`r` 默认 1.0） |
| 星门 | XZ 距离 ≤ `door.r` 且 `|脚底 y − door.y| ≤ 2.5`；**建议 `door.y ≈ 1.5`**（站在地面时脚底≈1.5 或 0 都行，容差 2.5） |
| 小游戏触发区 | 双方 XZ 距离 ≤ `trigger.r`（y 不参与）；双方都进入后**自动开始** |
| 磁力锚点 | 水平（XZ）距离 ≤ 9 的最近锚点；`anchor.y` 不参与；距锚点 ≤ 0.85 时停止牵引 |

物理：重力 −24、跳跃 8.4、移动 5.4、地面加速 38、摩擦 30、空中加速 26；土狼 0.1s、跳跃缓冲 0.12s、松跳截断 0.45×；固定 60Hz 建议；`tick(dt)` 内部按 ≤8ms 子步做碰撞，`dt` clamp 到 50ms。全部轴对齐盒，无斜坡；玩家之间不碰撞。

**碰撞顺序与「齐平弹跳板」**（level-dev 必读）：
- 每个子步先解 X/Z，再解 Y；碰撞盒顺序 = **实心接收器在前、平台在后**。这样**顶面与地板同高的弹跳板**（如 `y=-0.25,h=0.5`，顶面=地板顶 0）会在玩家走上去的瞬间先被接收器接住并触发弹跳（`source:'pad'`，vy=13.6），而不是被地板先落地吃掉。玩家**走过/站上**已激活的齐平弹跳板即被弹起，**不需要跳**；想离开就持续移动（或松开方向被弹起后落到别处）。
- 未激活的弹跳板是实心平台（`solid:true`）；与地板齐平时可走上去，不会弹。其顶面**高于**地板 ≥0.25m 时是普通侧面阻挡，需要跳上去。
- 其它 `solid:true` 接收器（云桥、冰桥、铁桥）同理：若最终顶面与地板齐平，玩家可无缝走上；若顶面比地板高，需要跳。接收器移动时会带动站在其顶面的人（竖直/水平位移）。
- 玩家进入小游戏/终章/暂停时不会自动触发任何接收器；`solid:false` 的星灯不参与碰撞。
- 快速下落/高速移动由子步保证不穿透；`x/z` 超出 bounds 3m 或 `y<killY` 触发重生。

---

## 2. 关卡数据 schema（level-dev 拥有 `shared/levels.js`）

导出 `ACTS`（长度 ≥1，正式 3 幕）与可选 `MINIGAME`、`SOLUTION`。sim 通过动态 `import('./levels.js')` 读取；也可 `createSimulation({ acts, minigame })` 注入（测试用）。

```js
ACTS[i] = {
  id, no, title, en, theme,                       // theme: 'shop'|'market'|'tower'（snapshot 带出）
  bounds: { xMin, xMax, zMin, zMax, killY },      // 掉落/出界：y<killY 或 x/z 超出 bounds 3m → 重生
  spawns: [{x,y,z}, {x,y,z}],                     // 脚底；幕开始/重开本章用
  checkpoints: [{ id, x,y,z, r, spawn0?, spawn1? }],
  platforms: [{ id, x,y,z, w,h,d, style?, kind? }],
  sources: [{ id, prop:'float'|'bounce'|'slick'|'magnet', x,y,z, r?, visual?, label? }],
  receivers: [{ id, accepts, kind:'rise'|'slide'|'magnet'|'bouncePad'|'star',
                x,y,z, w,h,d, move?:{x,y,z}, durationMs?, solid?, visual?, label?, finale? }],
  doors: [{ id, x,y,z, r, toAct, label? }],       // 前两幕各一个；所有 door 都参与触发，snapshot.door 取第一个
  collectibles: [{ id, x,y,z, r? }],
  anchors: [{ id, x,y,z, r? }],                   // r 仅渲染；磁力判定固定 9m
  minigame: null | {...},                         // 第二幕挂载
  hints: [...],                                   // sim 不读（UI/渲染用）
  story: {...},                                   // sim 不读
}
```
- `prop` / `accepts` 非法（不是四种物性）的 source/receiver 会被**忽略**。
- `solid` 缺省：`kind==='star'` 为 false，其余 true。
- `w/h/d` 缺省：star 0.9；其余 2/0.5/2（请显式给）。
- `durationMs` 缺省 800；`move` 为 0 的接收器激活即到位、`moving=false`。
- 接收器位移用 smoothstep（`p²(3−2p)`），`durationMs` 末到位并发 `receiver-done`。**注意**：P2 判定用的是接收器**当前**位置；`rise` 类桥若初始沉得太深（>约 2m）会够不到，建议初始顶面在玩家身体中心 2.4m 内（brief 示例 y=−1.2 可以）。**`magnet` 类接收器若 `move` 是飞向远处磁座（如 +3m 水平），P2 只能在初始位置附近 3.2m 内赋予**。

### 2.1 `MINIGAME`（规范字段；第二幕 `minigame` 或顶层 `MINIGAME` 均可）

```js
{
  act: 1,                                        // 挂在哪一幕（默认 1）
  trigger: { x, y, z, r },                       // 双方 XZ ≤ r 自动开始（y 仅参考）
  arena: { xMin, xMax, zMin, zMax },             // 球场范围（球心被限制在 ±ballRadius 内）；也兼容 {cx,cz,r}
  goals: { left: {x,z,r}, right: {x,z,r} },      // 左门 = P1 守的门（球进 = P2 得分）；右门 = P1 得分。也支持矩形 {xMin,xMax,zMin,zMax}
  spawns: [p1, p2],                              // 小游戏开始 / 进球后重置位置（脚底）
  postSpawns: [p1, p2],                          // 结束后回主线位置（脚底）
  postCheckpoint: 2,                             // 可选：球后检查点在 act.checkpoints 的下标；不写则按 postSpawns.x 推导
  ballStart: { x, z },                           // 可选，默认 arena 中心
  winScore: 2, durationMs: 50000, introMs: 3000, goalPauseMs: 1000, endHoldMs: 3000,
  ballRadius: 0.85, label: '星光弹弹球'
}
```
- 兼容别名：`gates:[{slot:0,x,z,r},{slot:1,x,z,r}]`（slot0=左门，slot1=右门）、`scoreToWin`→`winScore`、`resultMs`→`endHoldMs`、`arena:{cx,cz,r}`。新代码请用规范字段。
- **球门圆必须放在 arena 内**（如 left `x = arena.xMin + 1.2`，z=中线，r=1.5；球心最小 x = `arena.xMin + ballRadius`）。
- 球场地面/围挡请写进 `act.platforms`（sim 的玩家碰撞只认 platforms + solid receivers）。

### 2.2 终章四星灯
- 第三幕 `receivers` 里放 4 个 `{ kind:'star', accepts:'float'|'bounce'|'slick'|'magnet', finale:true, solid:false, x,y,z,... }`；**全部 `active` 即进入 ending**（不设 door）。若没有任何 `finale:true`，退化为「所有 `kind:'star'` 接收器」。
- P2 需站到每个星灯 3.2m 内（非 solid 星灯不碰撞，别放太高）；星灯间距建议 ≥2m 且 P2 站位不重叠多个同类灯（匹配优先取最近，非匹配灯只在无匹配时作为 blocker）。
- **没有 `kind:'star'` 的幕不会误触发终章**；其他幕 `kind:'star'` 请加 `finale:false` 或不使用。

### 2.3 `SOLUTION`（供自动通关测试 / QA，可与 level-dev 共用）
```js
export const SOLUTION = {
  0: [ {do:'goto', slot:0, x:8, z:4}, {do:'ability', slot:0}, {do:'wait', ms:500}, ... ],
  1: [...],
  2: [...],
};
```
支持原语（`tests/borrowed-wonders.test.js` 的 bot 解释执行，全部通过正常 `input()`）：
- `goto{slot,x,z,tol?}` 走到 XZ 目标；`jump{slot,holdMs?}` 按下-保持-松开；`ability{slot,self?}`；`cycle{slot}`；`select{slot,prop}`（循环 cycle 直到选中该物性）；`interact{slot}`；`wait{ms}`。
- 进入 trigger 时如果正在 `goto`，bot 会自动结束该步转交 `minigame` 策略步；`minigame` 步由 bot 的固定策略（P1 追球射右门、P2 让开）打，不写进 SOLUTION。
- 若真实关卡有自己的 bot/解法脚本，放到 `tests/adventure-levels.test.js`；sim 的完整通关测试优先用 `SOLUTION`。**不要用传送/直接改状态**。

---

## 3. 输入协议（`sim.input(slot, payload)`）

`slot ∈ {0,1}`；坏 slot / 非对象 / 未知 `type` / NaN / Infinity 一律忽略；`move` 长度 >1 会归一化；同一 tick 内每种边沿输入每 slot 只接受一次（防重复/洪泛）。

| type | 说明 |
|---|---|
| `move {x,z}` | 世界空间方向，长度 ≤1；持续有效；**250ms 没收到新 move 视为 0**（客户端请每帧发送/至少 <250ms）。只在 `playing` / `minigame` 接受 |
| `jump` / `jump-release` | 按下/松开；按住跳得高（松跳截断 0.45×）；支持土狼 0.1s + 缓冲 0.12s |
| `ability {self?}` | P1 借/收回；P2 赋予（`self:true` 强制给自己，仅 P2）。只在 `playing` 且可控时接受 |
| `cycle` | P2 循环切换选中物性（P1 忽略）；空袋忽略 |
| `interact` | 星门按下（在门范围内才生效）；离开范围自动清掉 |
| `pause-toggle` | `playing`/`minigame` → 暂停；`paused` → 恢复；`ending`/`complete` 忽略；同一 tick 只接受一次 |
| `resume` | 仅 `paused` |
| `restart-act` | 仅 `paused`：重开当前幕并回到 `playing` |
| `quit` | 仅 `paused`：结束对局，`result()` 返回 quit 结果，phase→`complete` |
| 其它 | 忽略 |

`tick(dtMs)`：有限正数，clamp 到 50ms；0/负数/NaN 忽略；`paused`/`complete` 时 no-op（不推进 t/计时/物理）；`ending` 只推进 ending 计时。

---

## 4. 机制口径（brief §2 的落地细节）

### 4.1 物性袋 / 选中
- `bag`：最多 4 种，按**首次借到顺序**排列，无消耗；`selected` 默认 = **最近一次借到的物性**（已拥有时也会切到它）。
- P1 借源：3D ≤2.6 内最近源。未拥有 → `bag.push` + `borrow`；已拥有 → 不重复添加 + `already-borrowed`（仍更新 `selected`、算“借过”）。
- `cycle`：`bag[(idx+1) % len]`；空袋忽略。重开本章/换幕：见 §4.6。

### 4.2 P1「借 / 收回」
1. 附近 2.6m 有源 → 借源（不收回）。
2. 否则队友在 2.6m 内且有效果 → 收回队友（优先）。
3. 否则自己有有效果 → 收回自己。
4. 都没有 → `fizzle {reason:'nothing'}`。
收回只清 `effect`，不动 `bag`。`clear {slot:0,targetSlot,prop,who}`。

### 4.3 P2「予」
- 空袋 / 无选中 → 按能力：`fizzle {reason:'empty-bag'}`；提示为 `null`。
- `self:true`：**无视接收器/队友，强制给自己**（刷新自身效果）。空袋仍 fizzle。
- 普通按能力，按以下判定（提示 `prompts[1]` 与实际执行完全一致）：
  1. 3.2m 内（到 AABB 表面）有**接受当前选中物性且未激活**的接收器 → 赋予最近者。
  2. 否则，若 3.2m 内有接收器（已激活或接受别的物性）→ **阻断 fizzle**，不落到队友/自己。
     - 阻断目标取**最近**的接收器：若它已激活 → `reason:'already-active'`（提示 `云桥 已经激活了`）；否则 → `reason:'wrong-prop'`（提示 `需要 浮力 · 云桥`，`needed` 为该接收器接受的物性）。
     - 提示 `kind:'apply', blocked:true, reason, targetId, needed, text:'需要 浮力 · 云桥'` / `'云桥 已经激活了'`；`fizzle` 事件带 `targetId/needed/selected`。
     - 这是 brief「错误物性/重复 → fizzle」与「接收器 > 队友 > 自己」的折中：**接收器在场时优先对接收器负责**；想给队友就离开接收器 3.2m。
  3. 否则队友在 3.4m 内 → 给队友（替换/刷新其效果）。
  4. 否则给自己。
- 接收器：永久激活（直到重开本章/换幕/结束）；物性不消耗；效果 `apply {target:'receiver'}`。
- 玩家：效果 12s（`EFFECT_DURATION_MS=12000`），替换旧效果、刷新时长；`apply {target:'player', targetSlot, who:'self'|'teammate', forced}`；到期 `effect-end`。
- 事件 `fizzle` 原因：`empty-bag`（P2）、`wrong-prop`、`already-active`、`nothing`（P1）。

### 4.4 玩家效果精确口径
| 物性 | 数值 |
|---|---|
| float | 重力 ×0.42；起跳 ×1.1；**按住跳跃且下落**时下落速度上限 1.4 m/s（松开即自由落体） |
| bounce | 起跳 ×1.6；**按住跳跃落地**（下一帧仍按住）自动再弹：`当前起跳速度 ×0.8`（=10.752 m/s），可连续弹；松开后正常落地 |
| slick | 地面加速 ×0.35、地面摩擦 ×0.18；空中控制/摩擦不受影响；停下约滑 2.7m |
| magnet | 9m 内最近锚点（水平）；向锚点加速 42 m/s²、最大 8 m/s；距锚点 ≤0.85m 停止牵引并主动刹车（额外 140 m/s² 阻尼，停在锚点附近不振荡）；无锚点无效果；牵引时水平速度上限 8 m/s；空中也生效 |

- 玩家效果显示：`snapshot.players[i].effect = {prop, remainingMs} | null`；`remainingMs` 每 tick 递减。
- 清空时机：重生、换幕、重开本章、小游戏开始、到期、被 P1 收回。
- 弹跳板接收器（`kind:'bouncePad'` 且 `active`）：**任何人落到/站到其顶面**（不论是否按住跳）立即以 `BOUNCE_PAD_V=13.6` 弹起（`bounce {source:'pad'}`）。与地板齐平的弹跳板**走过即弹**（见 §1「碰撞顺序」），可用来弹上高台；想离开就持续移动。持 bounce 效果落在板上取两者较大值（通常板更大）。小游戏内起跳 ×1.3 且清空效果。

### 4.5 星门 / 换幕
- 在门范围内按 `interact`：置自己的 `pressed`（`door-press {pressed:true, both}`）；再按忽略；离开范围清掉（`door-press {pressed:false}`）。
- 两人都 pressed → 立即换幕（同一输入事件内）：`act = toAct`；双方传送到新幕 `spawns`、清效果与速度、`controlLockMs=500`、`yaw=0`；`bag`/`selected`/已收集星屑保留；检查点归零；门/接收器/小游戏状态重置；发 `act-change`。新幕 0.5s 内移动/跳跃/能力/互动忽略、提示为 null（暂停仍可用）。
- 第三幕无门；终章触发见 §4.8。

### 4.6 重生 / 检查点 / 星屑 / 重开本章
- 掉落：`y < killY` 或 x/z 超出 bounds 3m → 立即传送到**当前检查点**（`spawn0/spawn1`，否则 z±0.55；无检查点则 act.spawns），清空效果、速度与按住跳；`respawning=true` 400ms（不可控，物理仍在）；`respawn` 事件。物性袋、接收器、已收集星屑不变。**只影响掉落者**。
- 检查点：任一玩家进入索引更靠后的检查点（XZ≤r 且竖差≤2.5）→ 全队检查点推进，`checkpoint {slot,index,id}`；重生用当前检查点。初始检查点索引 0。进入检查点不回拉任何人。
- 星屑：进入范围即收集（全队共享，`collected` 按收集顺序）；`star {slot,id,count,total}`；`stars = collected.length`，`starsTotal = 所有幕星屑总数`。换幕保留；重开本章恢复**当前幕**星屑为未收集。
- 重开本章（仅 paused）：玩家 → 当前幕 `spawns`；清空 `bag`/`selected`；当前幕星屑恢复；接收器/门/小游戏重置；检查点归零；若当前幕有小游戏则 `miniWinner=null`、`miniDone=false`；清效果；`phase='playing'`；`restart-act {by,act}`。时间不清零。**任何状态都可以靠重开本章恢复可玩**。
- 暂停：任意玩家 `pause-toggle` → `phase='paused'`, `pausedBy=slot`，记录来源 phase（`playing`/`minigame`）；tick 不推进任何东西；其它输入忽略；`resume`/`pause-toggle` 恢复；`pausedBy=null`。`ending`/`complete` 不能暂停。
- 退出：仅 paused 的 `quit` → `phase='complete'`，`result()` 立即返回 quit 结果（`{winner:null,reason:'quit',stats:{coop:true,title:'先回借物铺歇一会儿',summary,notes:[],quit:true}}`）；`quit` 事件。

### 4.7 小游戏「星光弹弹球」
- 触发：当前幕有小游戏、`!miniDone`、phase=`playing`、双方 XZ 都在 `trigger.r` 内 → 自动开始：
  - `phase='minigame'`；双方传送 `spawns`、清效果；`mini.phase='intro'`、`countdownMs=introMs`；`minigame-start`。intro 期间玩家不可控但物理照常（落稳）。
- intro 结束 → `mini.phase='play'`，球在 `ballStart`（默认球心）。
- 球：2D 平面，半径 `ballRadius`（0.85）；摩擦 2.2 m/s²；撞 arena 边界反弹 0.72；撞玩家（半径 0.42）给冲量：沿法线 `max(3.8, −rel·1.15 + 2.2)`，并保证分离速度 ≥ 玩家法向速度+1.2；球速上限 16。玩家不被球推动。玩家碰撞把球挤出边界时，球会被**夹回 arena 内并反弹**（球心恒在 `[xMin+r, xMax−r] × [zMin+r, zMax−r]`）。
- `durationMs` 可覆盖（clamp 500–600000；正式默认 50000）；测试用小值。
- 玩家：小游戏期间禁用借/予/切换/互动；起跳 ×1.3（弹力靴）；其他移动/跳跃/碰撞照常（用 `act.platforms`）。
- 进球：球心进入门区域（圆 `dist≤r` 或矩形）→ `minigame-goal {scorer, side, scores}`；`left` 门 → scorer=1（P2）；`right` 门 → scorer=0（P1）。`mini.phase='goal'`，冻结 `goalPauseMs`；若该球使分数 ≥ `winScore` → 记 pendingEnd；否则重置球与双方到 `spawns` 继续 `play`（**不重置比分**）。
- 时间：只在 `play` 阶段递减 `durationMs`（intro/goal/done 不计时）；到 0 → 结束（领先者胜，平局 `winner:null`）。
- 结束：`mini.phase='done'`、`winner`、`resultShown=true`、`miniWinner` 记录；`minigame-end {scores,winner,reason:'score'|'time'}`；停留 `endHoldMs` 后：双方传 `postSpawns`、清效果、`phase='playing'`、`mini=null`、`miniDone=true`、检查点推进到 `postCheckpoint`（或按 postSpawns.x 推导）、`minigame-resume {scores,winner,checkpoint}`。`miniWinner` 保留给结算。
- `winner`：0=P1（小取），1=P2（小予），null=平局。**胜负不影响通关/能力**。
- 小游戏中可暂停/重开本章/退出（暂停冻结 timers）；重开本章会重置小游戏。
- `mini` snapshot：`{active, phase:'intro'|'play'|'goal'|'done', scores:[p1,p2], timeLeftMs, countdownMs, ball:{x,z,vx,vz}, winner, resultShown, scorer, scoringSide, endReason, winScore, durationMs}`。

### 4.8 终章 / 结算
- 星灯全亮（见 §2.2）→ `phase='ending'`；`ending.stars` 记录 `[{id, prop, active}]`；玩家冻结、不可控、不能暂停；`ending-start {stars, durationMs}`。
- `endingMs` 默认 **3600ms**（可 `createSimulation({endingMs})` 覆盖，clamp 500–10000）→ `phase='complete'`；`complete {reason:'chapter-complete', timeMs, stars, miniWinner}`；`result()` 返回：
```js
{ winner:null, reason:'chapter-complete',
  stats:{ coop:true, title:'星光重聚', summary:'...', notes:[...], timeMs, stars, starsTotal, miniWinner, borrowed, quit:false } }
```
  - `notes`：`用时 m:ss`、`星屑 x/9`、`星光弹弹球：<弹弹王>`、`借过的物性 x/4`、弹弹王贴纸提示。
  - `timeMs` = 游戏进行时间（不含暂停与 ending 的 3.6s；含小游戏 intro/goal/done 与换幕锁定）。`snapshot.t` 含 ending 计时，暂停/complete 不增。
  - `result()` 幂等（同一冻结对象）；`complete` 后 `tick` 完全 no-op（snapshot 不再变化）；`events()` 仍可清空。
  - quit 与 chapter-complete 的 `result()` 都只在结束时非 null；`result()` 非 null 时 roomManager 会结束房间（ending 期间为 null，不会提前切走）。
- ending snapshot：`{elapsedMs, durationMs, stars:[{id,prop,active}]}`；complete 后保留（elapsed=durationMs）。

### 4.9 星屑 / 收集
- 见 §4.6；`collected` 是 id 数组；`stars` 是数量；`starsTotal` 全局总数；重开本章只移除当前幕的星屑。

---

## 5. Snapshot（`sim.snapshot()`，JSON 可序列化；实测约 1.8–2.2KB（fixture 通关 1766B、真实关卡通关 2135B），≤12KB）

```js
{
  v: 1, mode: 'lan'|'local', t: 12345, phase: 'playing'|'paused'|'minigame'|'ending'|'complete',
  pausedBy: null|0|1,
  act: 0, actNo: 1, actName: '打烊后的借物铺', actId: 'shop', theme: 'shop', actCount: 3,
  checkpoint: 0, checkpointId: 'fx-shop-0',
  players: [{ slot, name, x,y,z, yaw, vx,vy,vz, onGround,
              effect: {prop, remainingMs}|null, respawning, respawnMs, controlLockMs }],
  bag: ['float','bounce'], selected: 'float'|null,
  receivers: [{ id, kind, accepts, active, x,y,z, moving, progress, solid, label }], // 当前幕全部；x,y,z = 当前盒中心
  stars: 2, starsTotal: 9, collected: ['id', ...],
  prompts: { 0: {kind, text, ...}|null, 1: {...}|null },
  door: { id, label, toAct, inside:[bool,bool], pressed:[bool,bool] } | null,   // doors[0]
  mini: null | {active, phase, scores, timeLeftMs, countdownMs, ball:{x,z,vx,vz}, winner, resultShown, scorer, scoringSide, endReason, winScore, durationMs},
  ending: null | { elapsedMs, durationMs, stars:[{id,prop,active}] },
  miniWinner: null|0|1, miniDone: bool,
}
```
- `prompts` 只在 `playing` 且玩家可控时给出；暂停/换幕锁定/重生/小游戏/ending 时为 `null`。门提示优先于能力提示（在门范围内只显示门提示）。
- 提示 kind：
  - P1：`borrow {prop,targetId,label,owned,text}`（`text`: `借取 浮力 · 气球` / `已借过 浮力 · 气球`）、`clear {prop,targetSlot,who,text}`（`收回 浮力 · 小予` / `收回 浮力 · 自己`）
  - P2：`apply {prop, target:'receiver', targetId, label, text:'赋予 浮力 · 云桥'}` 或 `{target:'player', targetSlot, who, text:'赋予 弹力 · 小取'/'赋予 弹力 · 自己'}`；被接收器阻断时 `{kind:'apply', blocked:true, reason, targetId, needed, text:'需要 浮力 · 云桥'|'云桥 已经激活了'}`
  - 门：`{kind:'door', targetId, label, pressed, inside, text:'一起推门 · 去浮空夜市'|'等待队友一起推门…'}`
  - 空袋/无事可做：`null`。
- 位置四舍五入到 0.001m，速度 0.01；`prompts.text` 含物性中文名（`浮力/弹力/滑力/磁力`）。

## 6. 事件（`events()` 返回并清空；每个事件含 `type`、`t`；小、可序列化）

| type | 主要字段 |
|---|---|
| `borrow` | slot, prop, sourceId, label, selected, count |
| `already-borrowed` | slot, prop, sourceId, label, selected |
| `clear` | slot, targetSlot, prop, who:'teammate'|'self' |
| `apply` | slot:1, prop, target:'receiver'|'player', targetId/kind/label 或 targetSlot/who, forced, selected |
| `fizzle` | slot, reason:'empty-bag'|'wrong-prop'|'already-active'|'nothing', targetId?, needed?, selected?, forced? |
| `cycle` | slot:1, selected |
| `jump` | slot, vy |
| `land` | slot, vy, x, z, onPad |
| `bounce` | slot, vy, source:'effect'|'pad', x, z |
| `effect-end` | slot, prop |
| `receiver-done` | id, kind, accepts, x, y, z |
| `respawn` | slot, x, y, z, checkpoint, mini, reason, cleared |
| `checkpoint` | slot, index, id, x, y, z |
| `star` | slot, id, count, total, x, y, z |
| `door-press` | doorId, slot, pressed, both |
| `act-change` | by, from, to, doorId, actId, actName, no, theme |
| `minigame-start` | act, winScore, durationMs, introMs |
| `minigame-goal` | scorer, side, scores, timeLeftMs |
| `minigame-end` | scores, winner, reason:'score'|'time', timeLeftMs |
| `minigame-resume` | act, scores, winner, checkpoint, x:[p1x,p2x], z:[p1z,p2z] |
| `ending-start` | act, stars:[{id,prop,active}], durationMs |
| `complete` | reason:'chapter-complete', timeMs, stars, miniWinner |
| `pause` | by, from |
| `resume` | by, to |
| `restart-act` | by, act, actId, actName |
| `quit` | by |

- 事件积压上限 1024（极端洪泛下丢最旧）；同一 tick 边沿输入每 slot 去重，正常操作不会触发上限。
- 完整通关 fixture 会依次出现：`borrow`×4、`already-borrowed`、`apply`×N、`jump`、`bounce`、`land`、`checkpoint`、`star`×9、`receiver-done`、`door-press`、`act-change`×2、`minigame-start/goal/end/resume`、`ending-start`、`complete` 等。

## 7. 服务端插件

`server/games/borrowed-wonders.js`：`{ id:'borrowed-wonders', title:'万物皆可借', tickRate:60, create(ctx) }`；`create` 用 `ctx.players` 构造 `createSimulation({mode:'lan'})`，返回 `{input,tick,snapshot,events,result}`。无 `ctx.store` 依赖、不写存档。roomManager 自动发现；`/api/info` 会列出。`result()` 非 null 时 roomManager 结束对局并发 `game:over`。

## 8. 测试与自动通关

- 运行：`node --test tests/borrowed-wonders.test.js`（当前 **39 项全过**，含真实关卡通关）；`node --check` 各文件；verbose 统计：`$env:BW_VERBOSE='1'; node --test tests/borrowed-wonders.test.js`。
- 完整通关（fixture）：`tests/borrowed-wonders.test.js` 内自带三幕 fixture 与 `fixtureSolution()`，bot 只调用 `sim.input()`（move/jump/ability/cycle/interact），从第一幕走到 `ending` → `complete`，验证 9/9 星屑、小游戏 P1 2 球获胜、result/stats/notes、事件序列、complete 后幂等。
- **完整通关（真实关卡）**：同文件末尾动态 `import('../public/adventure/shared/levels.js')`，用 `ACTS + MINIGAME + SOLUTION` 跑同一 bot；当前结果：**5842 ticks（sim ≈93.8s）、95 事件、9/9 星屑、借齐四性、小游戏 P1 2:0（goal 1:0 → 2:0）、四灯终章 → ending → complete**；`levels.js` 缺失/缺 `SOLUTION` 时该测试自动 skip 并提示。**level 数据一改就重跑**。
- 自动玩家（测试内 `createBot`）支持：`goto / jump / ability / cycle / select / interact / wait / minigame`；`minigame` 是通用策略：**P2 退到 `(arena 中线的 x, arena.zMax − 1.0)`，P1 追球把球撞向右门**（按 `MINIGAME.arena` 计算，适配 fixture 与真实球场）。真实 `SOLUTION` 没有 `minigame` 步：bot 在任何步骤执行中检测到 `phase==='minigame'` 会自动接管打完，再继续原步骤（不消耗该步骤的等待时间）。
- 测试覆盖（39 项）：契约/snapshot/坏输入/确定性/dt clamp；走跑/加速/摩擦/停步；跳跃高度/短按/碰撞/墙/平台/天花板；土狼/缓冲；float/bounce/slick/magnet 数值；12s 到期/刷新/收回；借取/优先/去重/范围/提示文案；收回优先级；P2 接收器>队友>自己、self 强制、wrong-prop/already-active/empty-bag fizzle、cycle、阻断优先于队友；接收器 rise 载人/slide/bouncePad（含未激活不弹）；星门单方/离开清除/换幕（含 0.5s 锁定）；掉落重生/检查点/spawn0/spawn1/z±0.55/只影响掉落者；暂停冻结/恢复/同 tick 只切一次；重开本章（两幕、上一幕星屑保留、不结束对局）；退出/result 幂等；小游戏触发/intro/禁能力/弹力靴/2 球获胜/计时平局/P2 得分/球场边界反弹/暂停/重开；终章 3 灯不触发/4 灯 ending 冻结/不可暂停/complete/result/timeMs；洪泛；5000 步 fuzz。
- LAN 冒烟（手动，临时端口）：`server/games/borrowed-wonders.js` 被 registry 自动发现；Socket.IO `room:create/join/select/ready/start` → `game:start` → 60Hz `game:state`（含 `v/phase/act/players/...`）→ `game:input(move)` → `pause-toggle` → `quit` → 双方收到 `game:over {reason:'quit', stats:{...}}`。
- 已知限制/后续：浏览器真实渲染 + 手柄输入走 QA E2E；sim 不读 `story.js`（结算固定文案，UI 可覆盖显示）；`hints` 由渲染/UI 自行使用；`jump` 步到 `holdMs` 后必松开（当前真实关卡的浮力跨缺口不需要持续滑翔；若后续改地形需按住跳滑翔，请扩展 SOLUTION 原语或让 `holdMs` 覆盖到落地前）；`SOLUTION` 格式可能随真实关卡微调（以本文件为准）；`restart-act` 只接受于 `paused`（brief §4）；`quit` 也只在 `paused`。

## 9. 给 level-dev 的检查清单（避免“数据能跑但解不了”）

1. 出生点/检查点脚下有平台（不要嵌进碰撞体）；出生脚底 y = 平台顶面或略高（≤0.3m）。
2. 无物性单跳：水平 ≤3.5m、高度 ≤1.8m；单跳高度实测 1.47m；有 float/bounce 时更远/更高。
3. 每个 float/bounce/slick/magnet 接收器，P2 站在可到达的位置时到其**当前 AABB** ≤3.2m；`rise` 类初始别沉太深。
4. `bouncePad` 顶面可站、周围留出落点；踩上即弹，别放在必经窄道正中间（除非有意）。
5. 星门 `door.y` 与玩家脚底差 ≤2.5；门半径覆盖两人站位；门后到下一幕 spawn 不要重叠。
6. 小游戏：trigger 在 arena 外或边缘、双方都能走到；arena 在 platforms 地面上；goals 在 arena 内；spawns/postSpawns 在实地上；postCheckpoint 指向球后检查点；`postSpawns` 不要落在 trigger 内（虽然 `miniDone` 防重触发，但避免视觉错位）。
7. 终章 4 星灯在第三幕可到达处、P2 站得到 3.2m 内、按顺序站位不互相抢最近匹配；每盏灯 label 带上物性名。
8. 掉出界的 killY 低于所有可走平台；bounds 覆盖所有平台/门/小游戏 postSpawns（x/z 超出 bounds 3m 会重生）。
9. 星屑 r≈1.0；放在出生/路线顺手可达处（3D body-center 距离 ≤ r+0.3）。
10. `SOLUTION` 每步用坐标 + 动作；写完后本地跑 `node --test tests/borrowed-wonders.test.js` 验证（或通知我接真实关卡）。

---

*本文件随 sim 实现更新；字段以 sim.js 实际行为为准，若发现不一致请直接消息 sim-dev（borrow-sim-dev）。*
