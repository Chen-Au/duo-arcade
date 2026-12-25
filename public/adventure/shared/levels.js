// 《万物皆可借》BORROWED WONDERS — 第一章 · 借物镇的星光：关卡数据
// 归属：level-dev。坐标口径与 docs/adventure/SIM.md 完全一致：
//   - 玩家 (x,y,z) = 脚底中心；半径 0.34、高 1.15；身体中心 = 脚底 + 0.575
//   - 平台 / 接收器盒 = 中心 (x,y,z) + w/h/d；顶面 = y + h/2
//   - 检查点 / 出生点 y = 脚底；源 / 星屑 / 门 / 锚点 y = 世界点中心
//   - 距离判定：P1 借源 ≤2.6（身体中心→源中心）；P2 接收器 ≤3.2（身体中心→接收器当前 AABB 表面）；
//     P2 给队友 ≤3.4；检查点 XZ≤r 且 |脚底y-cp.y|≤2.5；星屑 3D≤r+0.3；门 XZ≤r 且 |脚底y-door.y|≤2.5
//   - 弹跳板是“与地面齐平”的接收器（顶面 = 地板顶面）：走过去就会被弹起，不需要先跳上去
//   - 桥/铁桥的初始位置都在 P2 身体中心到其 AABB 表面 ≤3.2m 的范围内
// 三幕：shop（浮力）→ market（弹力 + 滑力 + 星光弹弹球）→ tower（磁力 + 四性终章）
// 另导出：MINIGAME（第二幕小游戏，规范字段）、SOLUTION（自动通关脚本，0/1/2）、
//         TOTAL_STARS、STAR_LAMPS、SOLUTION_META。

export const TOTAL_STARS = 9;

/* ================================================================== *
 * 第一幕 · 打烊后的借物铺（浮力 + 弹力入门）
 * 路线：起点 → 星屑① → 借浮力 → 小予赋予云桥 → 过桥 → 星屑② → 借弹力 →
 *       小予赋予弹跳板 → 两人踩弹跳板弹上高架 → 星屑③ → 双人推门 → 浮空夜市
 * ================================================================== */
const SHOP = {
  id: 'shop',
  no: 1,
  title: '打烊后的借物铺',
  en: 'AFTER HOURS',
  subtitle: '借一点浮力，把打烊的铺子重新点亮。',
  theme: 'shop',
  minutes: 4.5,
  // killY 高于云桥初始顶面（-1.95）：掉进缺口会直接重生，不能踩在沉底的云桥上绕过去
  bounds: { xMin: -4, xMax: 56, zMin: -8, zMax: 8, killY: -1.8 },
  spawns: [
    { x: 2.5, y: 0, z: 0 },
    { x: 2.5, y: 0, z: 1.4 },
  ],
  checkpoints: [
    { id: 'shop-cp-1', x: 2.5, y: 0, z: 0, r: 2.4, spawn0: { x: 2.5, y: 0, z: 0 }, spawn1: { x: 2.5, y: 0, z: 1.4 } },
    { id: 'shop-cp-2', x: 20, y: 0, z: 0, r: 2.4, spawn0: { x: 20, y: 0, z: 0 }, spawn1: { x: 20, y: 0, z: 1.4 } },
    { id: 'shop-cp-3', x: 33.5, y: 2.4, z: 0, r: 2.0, spawn0: { x: 33.5, y: 2.4, z: 0 }, spawn1: { x: 33.5, y: 2.4, z: 1.1 } },
  ],
  platforms: [
    // 地板 A：x -4..12，顶面 0；地板 B：x 17..54，顶面 0；中间 x 12..17 是缺口（由云桥补上）
    { id: 'shop-floor-a', x: 4, y: -0.5, z: 0, w: 16, h: 1, d: 16, style: 'wood', kind: 'floor' },
    { id: 'shop-floor-b', x: 35.5, y: -0.5, z: 0, w: 37, h: 1, d: 16, style: 'wood', kind: 'floor' },
    // 弹跳板通向的高架（顶面 2.4，x 31.2..38.2，z -2.2..2.2）
    { id: 'shop-high-shelf', x: 34.7, y: 2.15, z: 0, w: 7, h: 0.5, d: 4.4, style: 'shelf', kind: 'platform' },
    // 装饰：柜台（可跳上去看，但不影响主路线）、书架、木箱
    { id: 'shop-counter', x: 7.6, y: 0.5, z: 3.6, w: 4.2, h: 1, d: 2.2, style: 'wood', kind: 'platform' },
    { id: 'shop-crate', x: 44, y: 0.5, z: 3.4, w: 3, h: 1, d: 2, style: 'wood', kind: 'decor' },
    { id: 'shop-bookshelf-left', x: 1, y: 2, z: -6.6, w: 6, h: 4, d: 1.4, style: 'shelf', kind: 'decor' },
    { id: 'shop-bookshelf-mid', x: 22, y: 2.5, z: 6.8, w: 8, h: 5, d: 1.2, style: 'shelf', kind: 'decor' },
    { id: 'shop-bookshelf-far', x: 46, y: 2, z: -6.6, w: 8, h: 4, d: 1.2, style: 'shelf', kind: 'decor' },
  ],
  sources: [
    { id: 'shop-balloon', prop: 'float', x: 5.6, y: 1.7, z: -1.8, r: 2.4, visual: 'balloon', label: '气球' },
    { id: 'shop-spring', prop: 'bounce', x: 24.5, y: 1.6, z: 1.8, r: 2.4, visual: 'springToy', label: '发条弹簧' },
  ],
  receivers: [
    // 云桥：初始沉在缺口深处（顶面 -1.95，低于 killY，掉下去直接重生，不能踩它绕路）；
    // 赋予浮力后升到顶面 0，跨过 x 12..17 的缺口。P2 在左岸边缘身体中心到它约 2.5m，够得到。
    {
      id: 'shop-cloud-bridge', accepts: 'float', kind: 'rise',
      x: 13.8, y: -2.2, z: 0, w: 5.6, h: 0.5, d: 4.4,
      move: { x: 0.7, y: 1.95, z: 0 }, durationMs: 900, solid: true,
      visual: 'cloudBridge', label: '云桥',
    },
    // 弹跳板：与地板齐平（顶面 0），踩上去弹到 13.6 m/s；紧贴高架左缘 x 31.2 前，
    // 这样即使从静止起步/助跑不足，弹起后也会落到高架 x 31.2..38.2（顶面 2.4）上，避免撞到架侧。
    {
      id: 'shop-bounce-pad', accepts: 'bounce', kind: 'bouncePad',
      x: 29.8, y: -0.25, z: 0, w: 2.6, h: 0.5, d: 4.4,
      move: { x: 0, y: 0, z: 0 }, durationMs: 500, solid: true,
      visual: 'springPad', label: '弹跳板',
    },
  ],
  doors: [
    { id: 'shop-door', x: 36.6, y: 3.9, z: 0, r: 2.8, toAct: 1, label: '去浮空夜市' },
  ],
  collectibles: [
    { id: 'shop-star-1', x: 8.6, y: 1.2, z: -4.6, r: 1.0 }, // 柜台旁的地板上
    { id: 'shop-star-2', x: 18.6, y: 1.3, z: 4.8, r: 1.0 }, // 过桥后右侧角落
    { id: 'shop-star-3', x: 31.8, y: 3.6, z: -1.6, r: 1.0 }, // 高架左端上方（弹上来顺手拿）
  ],
  anchors: [],
  minigame: null,
  hints: [
    { id: 'shop-hint-1', x: 5.2, y: 1.3, z: -1.2, r: 2.2, forSlot: 0, icon: 'borrow', text: '小取：靠近气球按 □ 借取「浮力」' },
    { id: 'shop-hint-2', x: 10.8, y: 1.2, z: 0.6, r: 2.4, forSlot: 1, icon: 'give', text: '小予：选中「浮力」，对着云桥按 □ 赋予' },
    { id: 'shop-hint-3', x: 23.8, y: 1.2, z: 1.2, r: 2.2, forSlot: 0, icon: 'borrow', text: '小取：借取「弹力」，小予就能让弹跳板鼓起来' },
    { id: 'shop-hint-4', x: 27.2, y: 1.2, z: 0, r: 2.2, forSlot: 1, icon: 'give', text: '小予：对弹跳板赋予「弹力」；两人走过去就会被弹上高架' },
    { id: 'shop-hint-5', x: 35.2, y: 3.6, z: 0, r: 2.6, forSlot: null, icon: 'door', text: '两人都到星门前，按 ○ 一起推门' },
  ],
  landmarks: [
    { id: 'shop-window', kind: 'shopWindow', x: 40, y: 2.8, z: -7.8 },
    { id: 'shop-lantern-a', kind: 'lantern', x: 6, y: 3.6, z: -3.2 },
    { id: 'shop-lantern-b', kind: 'lantern', x: 23, y: 3.8, z: 3.6 },
    { id: 'shop-lantern-c', kind: 'lantern', x: 42, y: 3.4, z: 1.6 },
    { id: 'shop-sign', kind: 'sign', x: 12, y: 3.4, z: -7.6, label: '借物铺' },
    { id: 'shop-rain', kind: 'rain', x: 30, y: 6, z: -7 },
  ],
  story: { key: 'shop', title: '打烊后的借物铺', en: 'AFTER HOURS' },
};

/* ================================================================== *
 * 第二幕 · 浮空夜市（弹力 + 滑力 + 星光弹弹球）
 * 路线：起点 → 借弹力（弹弹布丁）→ 小予赋予布丁弹跳板 → 两人弹上高台（星屑①）→
 *       跳到夜市平台（检查点）→ 小予赋予蘑菇弹跳板 → 小取弹上冰台借滑力（星屑②）→
 *       小予在冰桥边赋予滑力 → 冰桥滑到位 → 过桥（星屑③）→ 弹弹球场小游戏 →
 *       回到球后（检查点）→ 双人推门 → 星光钟楼
 * ================================================================== */
const MARKET = {
  id: 'market',
  no: 2,
  title: '浮空夜市',
  en: 'THE FLOATING MARKET',
  subtitle: '把弹力踩成节拍，让冰桥滑进缺口。',
  theme: 'market',
  minutes: 7.5,
  // killY 高于冰桥初始顶面（-1.35）：掉进缺口会直接重生，不能踩在沉底的冰桥上绕过谜题
  bounds: { xMin: -4, xMax: 82, zMin: -10, zMax: 10, killY: -1.0 },
  spawns: [
    { x: 1.8, y: 0, z: 0 },
    { x: 1.8, y: 0, z: 1.4 },
  ],
  checkpoints: [
    { id: 'market-cp-1', x: 1.8, y: 0, z: 0, r: 2.4, spawn0: { x: 1.8, y: 0, z: 0 }, spawn1: { x: 1.8, y: 0, z: 1.4 } },
    { id: 'market-cp-2', x: 21, y: 0, z: 0, r: 2.4, spawn0: { x: 21, y: 0, z: 0 }, spawn1: { x: 21, y: 0, z: 1.4 } },
    { id: 'market-cp-3', x: 45.2, y: 0, z: 0, r: 2.2, spawn0: { x: 45.2, y: 0, z: 0 }, spawn1: { x: 45.2, y: 0, z: 1.4 } },
    { id: 'market-cp-4', x: 56.8, y: 0, z: 0, r: 2.0, spawn0: { x: 56.8, y: 0, z: 0 }, spawn1: { x: 56.8, y: 0, z: 1.2 } },
  ],
  platforms: [
    // 入口岛 A（x -3..10）
    { id: 'market-island-a', x: 3.5, y: -0.5, z: 0, w: 13, h: 1, d: 10, style: 'wood', kind: 'floor' },
    // 布丁弹跳板后的高台（x 9.4..15.4，顶面 2.0）
    { id: 'market-upper', x: 12.4, y: 1.75, z: 0, w: 6, h: 0.5, d: 6, style: 'cushion', kind: 'platform' },
    // 夜市主岛 B（x 17.8..36）
    { id: 'market-island-b', x: 26.9, y: -0.5, z: 0, w: 18.2, h: 1, d: 10, style: 'wood', kind: 'floor' },
    // 冰台（x 27.2..32.6，z 2.2..5.4，顶面 1.8）：蘑菇弹跳板的落点，上面有冰棒源与星屑②
    { id: 'market-ice-ledge', x: 29.9, y: 1.55, z: 3.8, w: 5.4, h: 0.5, d: 3.2, style: 'glass', kind: 'platform' },
    // 冰桥后的岛 C1（x 43.5..52）
    { id: 'market-island-c1', x: 47.75, y: -0.5, z: 0, w: 8.5, h: 1, d: 10, style: 'stone', kind: 'floor' },
    // 小游戏触发走廊（x 52..58.6，z ±1.8）：trigger 覆盖整条走廊，必须进入
    { id: 'market-neck', x: 55.3, y: -0.5, z: 0, w: 6.6, h: 1, d: 3.6, style: 'wood', kind: 'floor' },
    // 星光弹弹球球场（x 61..79，z ±6，顶面 0；平时与小游戏传送配合）
    { id: 'market-arena', x: 70, y: -0.5, z: 0, w: 18, h: 1, d: 12, style: 'cushion', kind: 'minigame' },
    // 装饰浮岛（不参与主路线）
    { id: 'market-deco-1', x: 14.5, y: 0.3, z: -7.2, w: 5, h: 0.6, d: 3, style: 'cushion', kind: 'decor' },
    { id: 'market-deco-2', x: 30, y: 1, z: 7.6, w: 4.5, h: 0.6, d: 2.6, style: 'cushion', kind: 'decor' },
    { id: 'market-deco-3', x: 67, y: 0.3, z: -8.4, w: 6, h: 0.6, d: 3, style: 'stone', kind: 'decor' },
    { id: 'market-deco-4', x: 55, y: 0.3, z: 8.2, w: 5, h: 0.6, d: 2.6, style: 'cushion', kind: 'decor' },
  ],
  sources: [
    { id: 'market-pudding', prop: 'bounce', x: 4.4, y: 1.5, z: -2.4, r: 2.4, visual: 'pudding', label: '弹弹布丁' },
    { id: 'market-icepop', prop: 'slick', x: 30.2, y: 3.0, z: 3.8, r: 2.4, visual: 'icePop', label: '冰棒' },
  ],
  receivers: [
    // 布丁弹跳板（与岛 A 地板齐平，顶面 0）：落点高台 x 9.4..15.4（顶面 2.0）
    {
      id: 'market-pad-1', accepts: 'bounce', kind: 'bouncePad',
      x: 7.6, y: -0.25, z: 0, w: 2.4, h: 0.5, d: 2.4,
      move: { x: 0, y: 0, z: 0 }, durationMs: 500, solid: true,
      visual: 'springPad', label: '弹跳板·布丁',
    },
    // 蘑菇弹跳板（与岛 B 地板齐平，顶面 0）：落点冰台 x 27.2..32.6（顶面 1.8）
    {
      id: 'market-pad-2', accepts: 'bounce', kind: 'bouncePad',
      x: 24.8, y: -0.25, z: 3.4, w: 2.4, h: 0.5, d: 2.4,
      move: { x: 0, y: 0, z: 0 }, durationMs: 500, solid: true,
      visual: 'springPad', label: '弹跳板·蘑菇',
    },
    // 冰桥：初始沉在缺口下方（顶面 -1.35，低于 killY），沿轨道滑到顶面 0，补上 x 36..43.5 的缺口
    {
      id: 'market-ice-bridge', accepts: 'slick', kind: 'slide',
      x: 36.6, y: -1.6, z: 0, w: 8, h: 0.5, d: 3.8,
      move: { x: 3.15, y: 1.35, z: 0 }, durationMs: 1500, solid: true,
      visual: 'iceSlab', label: '冰桥',
    },
  ],
  doors: [
    { id: 'market-door', x: 57.8, y: 1.5, z: 0, r: 2.8, toAct: 2, label: '去星光钟楼' },
  ],
  collectibles: [
    { id: 'market-star-1', x: 12.4, y: 3.0, z: 0, r: 1.0 }, // 高台上方（布丁弹跳板落点）
    { id: 'market-star-2', x: 31.4, y: 2.9, z: 4.2, r: 1.0 }, // 冰台上方
    { id: 'market-star-3', x: 49.8, y: 1.2, z: -3.6, r: 1.0 }, // 过冰桥后的岛 C1 左侧
  ],
  anchors: [],
  minigame: {
    act: 1,
    trigger: { x: 54, y: 0.9, z: 0, r: 2.4 },
    arena: { xMin: 61, xMax: 79, zMin: -6, zMax: 6 },
    goals: {
      left: { x: 62.6, z: 0, r: 1.6 }, // P1 守的门：球进 = P2 得分
      right: { x: 77.4, z: 0, r: 1.6 }, // P2 守的门：球进 = P1 得分
    },
    spawns: [
      { x: 66, y: 0, z: 0 },
      { x: 74, y: 0, z: 0 },
    ],
    postSpawns: [
      { x: 56.8, y: 0, z: 0 },
      { x: 56.8, y: 0, z: 1.2 },
    ],
    postCheckpoint: 3, // market-cp-4
    ballStart: { x: 70, z: 0 },
    winScore: 2,
    durationMs: 50000,
    introMs: 3000,
    goalPauseMs: 1000,
    endHoldMs: 3000,
    ballRadius: 0.85,
    label: '星光弹弹球',
  },
  hints: [
    { id: 'market-hint-1', x: 4.2, y: 1.3, z: -1.6, r: 2.2, forSlot: 0, icon: 'borrow', text: '小取：从弹弹布丁借取「弹力」' },
    { id: 'market-hint-2', x: 5.6, y: 1.2, z: 0.8, r: 2.2, forSlot: 1, icon: 'give', text: '小予：选中「弹力」，对布丁弹跳板按 □；两人走过去会被弹上高台' },
    { id: 'market-hint-3', x: 22.4, y: 1.2, z: 2.2, r: 2.4, forSlot: null, icon: 'split', text: '分工：小取弹上冰台借「滑力」，小予到冰桥边等他会合' },
    { id: 'market-hint-4', x: 34.0, y: 1.2, z: 0.8, r: 2.2, forSlot: 1, icon: 'give', text: '小予：选中「滑力」，对着冰桥按 □，让它滑进缺口' },
    { id: 'market-hint-5', x: 53.0, y: 1.2, z: 0, r: 2.0, forSlot: null, icon: 'minigame', text: '两人一起走进弹弹球场，开始「星光弹弹球」！' },
    { id: 'market-hint-6', x: 56.8, y: 1.2, z: 0, r: 2.2, forSlot: null, icon: 'door', text: '球赛结束啦——两人到星门前按 ○ 一起推门' },
  ],
  landmarks: [
    { id: 'market-moon', kind: 'moon', x: 72, y: 17, z: -24 },
    { id: 'market-clouds', kind: 'cloudSea', x: 40, y: -6, z: 0 },
    { id: 'market-stall-1', kind: 'stall', x: 6.5, y: 0, z: -4.4, label: '布丁摊' },
    { id: 'market-stall-2', kind: 'stall', x: 28.5, y: 0, z: -4.2, label: '冰品车' },
    { id: 'market-stall-3', kind: 'stall', x: 48, y: 0, z: 4.2, label: '灯笼摊' },
    { id: 'market-lanterns-1', kind: 'lanternString', x: 13, y: 4.4, z: 0 },
    { id: 'market-lanterns-2', kind: 'lanternString', x: 33, y: 4.6, z: 0 },
    { id: 'market-lanterns-3', kind: 'lanternString', x: 70, y: 5.2, z: 0 },
  ],
  story: { key: 'market', title: '浮空夜市', en: 'THE FLOATING MARKET' },
};

/* ================================================================== *
 * 第三幕 · 星光钟楼（磁力 + 四性终章）
 * 路线：起点 → 借磁力 → 小予赋予悬空铁桥（磁力吸落成桥）→ 过桥 → 借弹力 →
 *       小予赋予弹跳板 → 两人弹上钟楼中层 → 借浮力（星屑②）→ 小予把浮力给两人 →
 *       一起跳过缺口到钟楼顶（星屑③）→ 小取借齐四性源 → 小予依次点亮四盏星灯 → 终章
 * ================================================================== */
const TOWER = {
  id: 'tower',
  no: 3,
  title: '星光钟楼',
  en: 'THE STAR CLOCKTOWER',
  subtitle: '把四种物性还给四盏星灯，把星光还给吸吸。',
  theme: 'tower',
  minutes: 6.5,
  bounds: { xMin: -4, xMax: 62, zMin: -8, zMax: 8, killY: -6 },
  spawns: [
    { x: 1.8, y: 0, z: 0 },
    { x: 1.8, y: 0, z: 1.4 },
  ],
  checkpoints: [
    { id: 'tower-cp-1', x: 1.8, y: 0, z: 0, r: 2.4, spawn0: { x: 1.8, y: 0, z: 0 }, spawn1: { x: 1.8, y: 0, z: 1.4 } },
    { id: 'tower-cp-2', x: 18, y: 0, z: 0, r: 2.4, spawn0: { x: 18, y: 0, z: 0 }, spawn1: { x: 18, y: 0, z: 1.4 } },
    { id: 'tower-cp-3', x: 31.2, y: 2.2, z: 0, r: 2.4, spawn0: { x: 31.2, y: 2.2, z: 0 }, spawn1: { x: 31.2, y: 2.2, z: 1.2 } },
    { id: 'tower-cp-4', x: 46.0, y: 2.6, z: 0, r: 2.6, spawn0: { x: 46.0, y: 2.6, z: 0 }, spawn1: { x: 46.0, y: 2.6, z: 1.2 } },
  ],
  platforms: [
    // 起点层（x -3..11，顶面 0）
    { id: 'tower-start', x: 4, y: -0.5, z: 0, w: 14, h: 1, d: 8, style: 'wood', kind: 'floor' },
    // 中层层（x 16..28.8，顶面 0）
    { id: 'tower-mid', x: 22.4, y: -0.5, z: 0, w: 12.8, h: 1, d: 8, style: 'wood', kind: 'floor' },
    // 弹跳板上层（x 29.6..38.6，顶面 2.2）
    { id: 'tower-upper', x: 34.1, y: 1.95, z: 0, w: 9, h: 0.5, d: 6.4, style: 'metal', kind: 'platform' },
    // 钟楼顶终章平台（x 43.2..57.2，顶面 2.6）
    { id: 'tower-top', x: 50.2, y: 2.35, z: 0, w: 14, h: 0.5, d: 8, style: 'wood', kind: 'platform' },
    // 装饰：齿轮/钟摆平台（不参与主路线）
    { id: 'tower-deco-1', x: 33, y: 4.9, z: -6.4, w: 6, h: 1.2, d: 2, style: 'metal', kind: 'decor' },
    { id: 'tower-deco-2', x: 21, y: 3.6, z: 6.4, w: 5, h: 1, d: 2, style: 'metal', kind: 'decor' },
    { id: 'tower-deco-3', x: 50, y: 5.6, z: 6.4, w: 7, h: 1.2, d: 2, style: 'metal', kind: 'decor' },
    { id: 'tower-deco-4', x: 8, y: 4.2, z: -6.2, w: 5, h: 1, d: 2, style: 'metal', kind: 'decor' },
  ],
  sources: [
    { id: 'tower-magnet', prop: 'magnet', x: 4.8, y: 1.4, z: 2.2, r: 2.4, visual: 'horseshoe', label: '马蹄磁铁' },
    { id: 'tower-spring', prop: 'bounce', x: 20.0, y: 1.4, z: -2.2, r: 2.4, visual: 'springToy', label: '发条弹簧' },
    { id: 'tower-cloud', prop: 'float', x: 31.6, y: 3.4, z: -2.2, r: 2.4, visual: 'cloudJar', label: '云朵罐' },
    // 钟楼顶四性源：即使重开本章清空物性袋，也能在这里借齐四性再点灯
    { id: 'tower-final-float', prop: 'float', x: 45.6, y: 3.8, z: -2.6, r: 2.4, visual: 'cloudJar', label: '云朵罐·浮' },
    { id: 'tower-final-bounce', prop: 'bounce', x: 47.8, y: 3.8, z: -2.6, r: 2.4, visual: 'springToy', label: '发条弹簧·弹' },
    { id: 'tower-final-slick', prop: 'slick', x: 50.0, y: 3.8, z: -2.6, r: 2.4, visual: 'icePop', label: '冰棒·滑' },
    { id: 'tower-final-magnet', prop: 'magnet', x: 52.2, y: 3.8, z: -2.6, r: 2.4, visual: 'horseshoe', label: '马蹄磁铁·磁' },
  ],
  receivers: [
    // 磁吸铁桥：初始悬在缺口上方（y 2.2，底 1.95，可从下方走过），赋予磁力后落到顶面 0，补上 x 11..16 的缺口
    {
      id: 'tower-metal-bridge', accepts: 'magnet', kind: 'magnet',
      x: 12.4, y: 2.2, z: 0, w: 5.6, h: 0.5, d: 3.6,
      move: { x: 1.1, y: -2.45, z: 0 }, durationMs: 1000, solid: true,
      visual: 'metalSlab', label: '磁吸铁桥',
    },
    // 弹跳板（与中层地板齐平，顶面 0）：移到上层左缘 x 29.6 之前、并加深 Z 向，
    // 浅助跑/空中微调也能落到上层 x 29.6..38.6（顶面 2.2），不会撞到平台侧壁（小予在 24.3 仍够得着）。
    {
      id: 'tower-pad', accepts: 'bounce', kind: 'bouncePad',
      x: 27.9, y: -0.25, z: 0, w: 2.4, h: 0.5, d: 3.6,
      move: { x: 0, y: 0, z: 0 }, durationMs: 500, solid: true,
      visual: 'springPad', label: '弹跳板',
    },
    // 终章四星灯（solid:false，不碰撞；P2 站在灯前 3.2m 内可赋予；间距 2.4m）
    {
      id: 'tower-lamp-float', accepts: 'float', kind: 'star', finale: true,
      x: 46.6, y: 4.1, z: 1.8, w: 1.2, h: 1.2, d: 1.2,
      move: { x: 0, y: 0, z: 0 }, durationMs: 400, solid: false,
      visual: 'starLamp', label: '浮力星灯',
    },
    {
      id: 'tower-lamp-bounce', accepts: 'bounce', kind: 'star', finale: true,
      x: 49.0, y: 4.1, z: 1.8, w: 1.2, h: 1.2, d: 1.2,
      move: { x: 0, y: 0, z: 0 }, durationMs: 400, solid: false,
      visual: 'starLamp', label: '弹力星灯',
    },
    {
      id: 'tower-lamp-slick', accepts: 'slick', kind: 'star', finale: true,
      x: 51.4, y: 4.1, z: 1.8, w: 1.2, h: 1.2, d: 1.2,
      move: { x: 0, y: 0, z: 0 }, durationMs: 400, solid: false,
      visual: 'starLamp', label: '滑力星灯',
    },
    {
      id: 'tower-lamp-magnet', accepts: 'magnet', kind: 'star', finale: true,
      x: 53.8, y: 4.1, z: 1.8, w: 1.2, h: 1.2, d: 1.2,
      move: { x: 0, y: 0, z: 0 }, durationMs: 400, solid: false,
      visual: 'starLamp', label: '磁力星灯',
    },
  ],
  doors: [],
  anchors: [
    // 磁力锚点：站在上层边缘（x≈38.6）时水平距离 >9m 不会被吸；跳向钟楼顶时进入 9m 内被拉过去
    { id: 'tower-anchor', x: 48.0, y: 4.2, z: 0, r: 8 },
  ],
  collectibles: [
    { id: 'tower-star-1', x: 8.4, y: 1.2, z: 3.0, r: 1.0 }, // 起点层右侧
    { id: 'tower-star-2', x: 36.6, y: 3.2, z: 2.4, r: 1.0 }, // 上层右侧
    { id: 'tower-star-3', x: 55.8, y: 3.6, z: -3.0, r: 1.0 }, // 钟楼顶左侧
  ],
  minigame: null,
  finale: {
    windmill: { x: 54.6, y: 6.0, z: 0 },
    lampIds: ['tower-lamp-float', 'tower-lamp-bounce', 'tower-lamp-slick', 'tower-lamp-magnet'],
    sourceIds: ['tower-final-float', 'tower-final-bounce', 'tower-final-slick', 'tower-final-magnet'],
    props: ['float', 'bounce', 'slick', 'magnet'],
  },
  hints: [
    { id: 'tower-hint-1', x: 4.6, y: 1.3, z: 1.8, r: 2.2, forSlot: 0, icon: 'borrow', text: '小取：借取「磁力」，小予就能把悬空的铁桥吸下来' },
    { id: 'tower-hint-2', x: 10.2, y: 1.4, z: 0.6, r: 2.2, forSlot: 1, icon: 'give', text: '小予：选中「磁力」，对悬空铁桥按 □ 让它落位' },
    { id: 'tower-hint-3', x: 24.0, y: 1.2, z: 0.4, r: 2.2, forSlot: 1, icon: 'give', text: '小予：选中「弹力」，对弹跳板按 □，两人踩上去弹上钟楼中层' },
    { id: 'tower-hint-4', x: 37.0, y: 3.2, z: 0.4, r: 2.4, forSlot: 1, icon: 'give', text: '小予：选中「浮力」，先把浮力给小取，再按住 L1 给自己；一起跳向钟楼顶！' },
    { id: 'tower-hint-5', x: 46.8, y: 3.6, z: 0.8, r: 2.6, forSlot: null, icon: 'starLamp', text: '钟楼顶：小取借齐四种物性，小予按灯的颜色依次点亮四盏星灯' },
  ],
  landmarks: [
    { id: 'tower-windmill', kind: 'windmill', x: 54.6, y: 6.0, z: 0 },
    { id: 'tower-clockface', kind: 'clockface', x: 23.5, y: 7.2, z: -5.2 },
    { id: 'tower-gear-a', kind: 'gear', x: 16, y: 4.6, z: 6.2, r: 2.4 },
    { id: 'tower-gear-b', kind: 'gear', x: 40, y: 6.4, z: -5.6, r: 3.0 },
    { id: 'tower-bell', kind: 'bell', x: 50.2, y: 8.4, z: 0 },
    { id: 'tower-stars', kind: 'starfield', x: 30, y: 9, z: 0 },
  ],
  story: { key: 'tower', title: '星光钟楼', en: 'THE STAR CLOCKTOWER' },
};

export const ACTS = [SHOP, MARKET, TOWER];

/** 第二幕小游戏（规范字段，见 docs/adventure/SIM.md §2.1） */
export const MINIGAME = MARKET.minigame;

/** 终章四盏星灯 id（与 TOWER.receivers 中 finale:true 的接收器一致） */
export const STAR_LAMPS = TOWER.receivers.filter((r) => r.kind === 'star' && r.finale === true).map((r) => r.id);

/** 每幕 3 枚星屑（共 9 枚） */
export const STAR_IDS = ACTS.flatMap((a) => a.collectibles.map((c) => c.id));

/**
 * 自动通关脚本（供 sim 的 bot / QA 使用；全部为正常输入路径，不含传送/改状态）。
 * 原语：goto{slot,x,z,tol?} / jump{slot,holdMs?} / ability{slot,self?} / select{slot,prop} /
 *       cycle{slot} / interact{slot} / wait{ms}。
 * 说明：
 *  - 星屑全部由 P1 顺路收集（都在主路线或 1 步支路上，站到 XZ 即可被吸到）。
 *  - 弹跳板与地板齐平：一直向目标走（goto）经过弹跳板就会被弹到下一层平台。
 *  - 第二幕走入 trigger 后由 bot 的小游戏策略接管；本脚本在 trigger 后接 wait + 球后星门。
 *  - 第三幕的缺口用「浮力」滑翔跨过（P2 先给小取、再按 L1 给自己，然后两人 jump+goto）；
 *    磁力锚点（tower-anchor）是给玩家整蛊/炫技的另一条路，不影响自动通关。
 */
export const SOLUTION = {
  0: [
    // —— 起点：先拿星屑① ——
    { do: 'goto', slot: 0, x: 8.6, z: -4.6 }, // 星屑①
    { do: 'goto', slot: 0, x: 5.6, z: -1.8 }, // 气球旁
    { do: 'ability', slot: 0 }, // 小取借取 浮力
    { do: 'goto', slot: 1, x: 11.2, z: 0.6 }, // 小予到云桥边
    { do: 'ability', slot: 1 }, // 小予赋予 浮力 → 云桥
    { do: 'wait', ms: 1100 }, // 等云桥升到位（900ms）
    { do: 'goto', slot: 0, x: 18.8, z: 0.8 }, // 小取过桥
    { do: 'goto', slot: 0, x: 18.6, z: 4.8 }, // 星屑②
    { do: 'goto', slot: 0, x: 20.0, z: 0.4 }, // 检查点②
    { do: 'goto', slot: 1, x: 20.0, z: 1.0 }, // 小予过桥 → 检查点②
    // —— 弹力：弹上高架 ——
    { do: 'goto', slot: 0, x: 24.5, z: 1.8 }, // 发条弹簧旁
    { do: 'ability', slot: 0 }, // 小取借取 弹力
    { do: 'goto', slot: 1, x: 26.6, z: 0.0 }, // 小予到弹跳板旁
    { do: 'ability', slot: 1 }, // 小予赋予 弹力 → 弹跳板
    { do: 'wait', ms: 300 },
    { do: 'goto', slot: 0, x: 34.0, z: 0.4 }, // 小取走过弹跳板 → 弹上高架
    { do: 'goto', slot: 1, x: 34.0, z: 0.8 }, // 小予走过弹跳板 → 弹上高架
    { do: 'wait', ms: 500 },
    { do: 'goto', slot: 0, x: 31.8, z: -1.6 }, // 星屑③
    { do: 'goto', slot: 0, x: 35.8, z: 0.2 }, // 星门
    { do: 'goto', slot: 1, x: 35.8, z: 0.8 }, // 星门
    { do: 'interact', slot: 0 }, // 一起推门
    { do: 'interact', slot: 1 },
    { do: 'wait', ms: 900 }, // 等换幕 + 0.5s 控制锁
  ],
  1: [
    // —— 弹力：布丁弹跳板 → 高台 ——
    { do: 'goto', slot: 0, x: 4.4, z: -2.4 }, // 弹弹布丁旁
    { do: 'ability', slot: 0 }, // 小取借取 弹力（若第一幕已借：already-borrowed 并把选中切回弹力）
    { do: 'goto', slot: 1, x: 5.8, z: 0.8 }, // 小予到布丁弹跳板旁（不踩板）
    { do: 'select', slot: 1, prop: 'bounce' },
    { do: 'ability', slot: 1 }, // 小予赋予 弹力 → 布丁弹跳板
    { do: 'wait', ms: 300 },
    { do: 'goto', slot: 0, x: 12.4, z: 0.0 }, // 小取走过弹跳板 → 弹上高台，顺路星屑①
    { do: 'goto', slot: 1, x: 12.4, z: 0.6 }, // 小予走过弹跳板 → 弹上高台
    { do: 'wait', ms: 400 },
    { do: 'goto', slot: 0, x: 20.5, z: 0.4 }, // 跳下夜市主岛 → 检查点②
    { do: 'goto', slot: 1, x: 20.5, z: 0.9 },
    { do: 'wait', ms: 300 },
    // —— 分工：小予激活蘑菇弹跳板；小取弹上冰台借滑力、拿星屑② ——
    { do: 'goto', slot: 1, x: 22.6, z: 1.4 }, // 小予到蘑菇弹跳板旁（不踩板）
    { do: 'select', slot: 1, prop: 'bounce' },
    { do: 'ability', slot: 1 }, // 小予赋予 弹力 → 蘑菇弹跳板
    { do: 'wait', ms: 300 },
    { do: 'goto', slot: 0, x: 31.4, z: 4.2 }, // 小取走过蘑菇弹跳板 → 弹上冰台 → 星屑②
    { do: 'goto', slot: 0, x: 30.2, z: 3.8 }, // 冰棒旁
    { do: 'ability', slot: 0 }, // 小取借取 滑力
    { do: 'goto', slot: 1, x: 34.2, z: 0.6 }, // 小予到冰桥边（不经过蘑菇板）
    { do: 'goto', slot: 0, x: 31.8, z: 1.0 }, // 小取从冰台跳回主岛
    { do: 'goto', slot: 0, x: 34.2, z: 0.6 }, // 会合
    { do: 'select', slot: 1, prop: 'slick' },
    { do: 'ability', slot: 1 }, // 小予赋予 滑力 → 冰桥
    { do: 'wait', ms: 1700 }, // 等冰桥滑到位（1500ms）
    // —— 过冰桥 → 星屑③ → 弹弹球场 ——
    { do: 'goto', slot: 0, x: 45.2, z: 0.4 }, // 过桥 → 检查点③
    { do: 'goto', slot: 1, x: 45.2, z: 0.9 },
    { do: 'goto', slot: 0, x: 49.8, z: -3.6 }, // 星屑③
    { do: 'goto', slot: 0, x: 54.0, z: 0.2 }, // 走进 trigger 走廊
    { do: 'goto', slot: 1, x: 54.0, z: 0.8 }, // 双方进入 → 星光弹弹球自动开始
    // —— 小游戏由 bot 策略接管（P1 追球射右门）；结束回到 postSpawns（检查点④）——
    { do: 'wait', ms: 700 },
    { do: 'goto', slot: 0, x: 57.2, z: 0.2 }, // 球后星门
    { do: 'goto', slot: 1, x: 57.2, z: 0.8 },
    { do: 'interact', slot: 0 },
    { do: 'interact', slot: 1 },
    { do: 'wait', ms: 900 },
  ],
  2: [
    // —— 磁力：把悬空铁桥吸下来 ——
    { do: 'goto', slot: 0, x: 4.8, z: 2.2 }, // 马蹄磁铁旁
    { do: 'ability', slot: 0 }, // 小取借取 磁力
    { do: 'goto', slot: 0, x: 8.4, z: 3.0 }, // 星屑①
    { do: 'goto', slot: 1, x: 10.2, z: 0.8 }, // 小予到悬空铁桥下
    { do: 'select', slot: 1, prop: 'magnet' },
    { do: 'ability', slot: 1 }, // 小予赋予 磁力 → 铁桥
    { do: 'wait', ms: 1300 }, // 等铁桥落位（1000ms）
    { do: 'goto', slot: 0, x: 9.4, z: 0.6 }, // 小取回到桥口
    { do: 'goto', slot: 0, x: 18.6, z: 0.3 }, // 过桥 → 检查点②
    { do: 'goto', slot: 1, x: 18.6, z: 0.9 },
    // —— 弹力：弹上钟楼中层 ——
    { do: 'goto', slot: 0, x: 20.0, z: -2.2 }, // 发条弹簧旁
    { do: 'ability', slot: 0 }, // 小取借取 弹力
    { do: 'goto', slot: 1, x: 24.4, z: 0.0 }, // 小予到弹跳板旁
    { do: 'select', slot: 1, prop: 'bounce' },
    { do: 'ability', slot: 1 }, // 小予赋予 弹力 → 弹跳板
    { do: 'wait', ms: 300 },
    { do: 'goto', slot: 0, x: 31.6, z: 0.2 }, // 小取走过弹跳板 → 弹上中层 → 检查点③
    { do: 'goto', slot: 1, x: 31.6, z: 0.8 }, // 小予同样弹上中层
    { do: 'wait', ms: 500 },
    // —— 浮力：两人滑翔跳过缺口到钟楼顶 ——
    { do: 'goto', slot: 0, x: 31.6, z: -2.2 }, // 云朵罐旁
    { do: 'ability', slot: 0 }, // 小取借取 浮力
    { do: 'goto', slot: 0, x: 36.6, z: 2.4 }, // 星屑②
    { do: 'goto', slot: 0, x: 38.6, z: 0.2 }, // 上层边缘
    { do: 'goto', slot: 1, x: 38.6, z: 0.8 },
    { do: 'select', slot: 1, prop: 'float' },
    { do: 'ability', slot: 1 }, // 小予把 浮力 给小取
    { do: 'ability', slot: 1, self: true }, // 小予按住 L1 把 浮力 给自己
    { do: 'jump', slot: 0, holdMs: 500 }, // 小取起跳 + 滑翔
    { do: 'goto', slot: 0, x: 46.8, z: 0.2 }, // 落到钟楼顶（检查点④）
    { do: 'jump', slot: 1, holdMs: 500 }, // 小予起跳 + 滑翔
    { do: 'goto', slot: 1, x: 46.8, z: 0.8 },
    { do: 'wait', ms: 500 },
    // —— 钟楼顶：小取借齐四性（重开本章清空袋时也能补齐）+ 星屑③ ——
    { do: 'goto', slot: 0, x: 45.6, z: -2.6 },
    { do: 'ability', slot: 0 }, // 浮力
    { do: 'goto', slot: 0, x: 47.8, z: -2.6 },
    { do: 'ability', slot: 0 }, // 弹力
    { do: 'goto', slot: 0, x: 50.0, z: -2.6 },
    { do: 'ability', slot: 0 }, // 滑力
    { do: 'goto', slot: 0, x: 52.2, z: -2.6 },
    { do: 'ability', slot: 0 }, // 磁力
    { do: 'goto', slot: 0, x: 55.8, z: -3.0 }, // 星屑③
    // —— 小予依次点亮四盏星灯 ——
    { do: 'goto', slot: 1, x: 46.6, z: 1.8 },
    { do: 'select', slot: 1, prop: 'float' },
    { do: 'ability', slot: 1 }, // 浮力星灯
    { do: 'goto', slot: 1, x: 49.0, z: 1.8 },
    { do: 'select', slot: 1, prop: 'bounce' },
    { do: 'ability', slot: 1 }, // 弹力星灯
    { do: 'goto', slot: 1, x: 51.4, z: 1.8 },
    { do: 'select', slot: 1, prop: 'slick' },
    { do: 'ability', slot: 1 }, // 滑力星灯
    { do: 'goto', slot: 1, x: 53.8, z: 1.8 },
    { do: 'select', slot: 1, prop: 'magnet' },
    { do: 'ability', slot: 1 }, // 磁力星灯 → 四灯全亮 → 终章
    { do: 'wait', ms: 6500 }, // ending 3.6s + 余量，等待 complete
  ],
};

/** 供文档/测试/QA 使用的说明（不参与 sim bot 解释执行） */
export const SOLUTION_META = {
  version: 1,
  note: '自动通关脚本：全部为正常输入（goto/jump/ability/select/interact/wait），不含传送或改状态；小游戏由 sim 测试的 bot 策略接管。',
  stars: {
    0: ['shop-star-1', 'shop-star-2', 'shop-star-3'],
    1: ['market-star-1', 'market-star-2', 'market-star-3'],
    2: ['tower-star-1', 'tower-star-2', 'tower-star-3'],
  },
  minigame: {
    trigger: { x: 54, z: 0 },
    note: '双方走进 x≈54 的走廊触发；小游戏结束自动回 postSpawns(56.8,0) 并把检查点推进到 market-cp-4。',
  },
  finale: {
    lamps: ['tower-lamp-float', 'tower-lamp-bounce', 'tower-lamp-slick', 'tower-lamp-magnet'],
    note: '四盏星灯全 active → ending 3.6s → complete；四性源在钟楼顶 z=-2.6 一排，星灯在 z=+1.8 一排。',
  },
  alternateRoutes: {
    magnetGap: '第三幕缺口也可用磁力锚点跨越：小予选中磁力给两人，站在上层边缘（x≈38.6，锚点水平距离 >9m 不会被吸）一起向 +X 跳，进入 9m 后被拉到锚点 (48.0,4.2,0) 并落在钟楼顶。',
    bounceEffect: '弹跳板之外，小予也可在远离接收器处把「弹力」给队友/自己：起跳 ×1.6（约 3.76m 高），可替代弹跳板上高台。',
    floatBridge: '第一幕缺口用浮力跳/滑翔也能过，但云桥是给两人一起走的正解。',
  },
};

export default { ACTS, MINIGAME, SOLUTION, TOTAL_STARS };
