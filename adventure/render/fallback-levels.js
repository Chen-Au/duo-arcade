// 《万物皆可借》— 渲染开发用临时关卡数据（真实 shared/levels.js 未就绪时的回退）
// 仅在 levels.js 无法 import 或未传入 levels 时使用；真实关卡就绪后自动改用 levels.js。
export const FALLBACK_LEVELS = {
  ACTS: [
    {
      id: 'shop', no: 1, title: '打烊后的借物铺', en: 'AFTER HOURS', theme: 'shop',
      bounds: { xMin: -3, xMax: 62, zMin: -10, zMax: 10, killY: -7 },
      spawns: [{ x: 2, y: 0, z: -1 }, { x: 2, y: 0, z: 1 }],
      checkpoints: [
        { id: 'shop-1', x: 2, y: 0, z: 0, r: 2.4, spawn0: { x: 2, y: 0, z: -1 }, spawn1: { x: 2, y: 0, z: 1 } },
        { id: 'shop-2', x: 26, y: 0, z: 0, r: 2.4, spawn0: { x: 26, y: 0, z: -1 }, spawn1: { x: 26, y: 0, z: 1 } },
        { id: 'shop-3', x: 44, y: 0, z: 0, r: 2.4, spawn0: { x: 44, y: 0, z: -1 }, spawn1: { x: 44, y: 0, z: 1 } },
      ],
      platforms: [
        { id: 'floor', x: 29.5, y: -0.5, z: 0, w: 65, h: 1, d: 16, style: 'floor', kind: 'floor' },
        { id: 'shelf-1', x: 10, y: 0.6, z: -3, w: 4, h: 1.2, d: 3, style: 'shelf' },
        { id: 'book-1', x: 17, y: 1.6, z: 2.2, w: 3.2, h: 0.7, d: 2.6, style: 'book' },
        { id: 'plank-1', x: 24, y: 2.5, z: -2.4, w: 4, h: 0.4, d: 2.2, style: 'plank' },
        { id: 'cushion-1', x: 31, y: 1.2, z: 2.6, w: 3.2, h: 0.9, d: 3, style: 'cushion' },
        { id: 'shelf-2', x: 40, y: 2.0, z: -1, w: 5, h: 4, d: 2.4, style: 'shelf' },
        { id: 'wood-1', x: 47, y: 3.0, z: 2.8, w: 4, h: 0.5, d: 2.6, style: 'wood' },
        { id: 'door-deck', x: 57, y: 1.95, z: 0, w: 6, h: 0.5, d: 4, style: 'plank' },
      ],
      sources: [
        { id: 'balloon', prop: 'float', x: 6.5, y: 2.5, z: -3.2, r: 2.4, visual: 'balloon', label: '气球' },
        { id: 'spring', prop: 'bounce', x: 20.5, y: 2.7, z: 1.2, r: 2.4, visual: 'spring', label: '发条弹簧' },
        { id: 'popsicle', prop: 'slick', x: 34.5, y: 2.0, z: 3.6, r: 2.4, visual: 'popsicle', label: '冰棒' },
      ],
      receivers: [
        { id: 'cloud-bridge', accepts: 'float', kind: 'rise', x: 12.5, y: 0.15, z: 0, w: 5, h: 0.5, d: 4, move: { x: 0, y: 1.85, z: 0 }, durationMs: 900, solid: true, visual: 'cloudBridge', label: '云桥' },
        { id: 'spring-pad', accepts: 'bounce', kind: 'bouncePad', x: 26.5, y: 0.3, z: 0, w: 2.8, h: 0.55, d: 2.8, move: { x: 0, y: 0, z: 0 }, durationMs: 500, solid: true, visual: 'springPad', label: '弹跳板' },
      ],
      doors: [{ id: 'shop-door', x: 58.5, y: 2.2, z: 0, r: 2.8, toAct: 1, label: '去浮空夜市' }],
      collectibles: [
        { id: 'shop-star-1', x: 8, y: 1.5, z: 5.2, r: 1.0 },
        { id: 'shop-star-2', x: 18.5, y: 3.2, z: -5.4, r: 1.0 },
        { id: 'shop-star-3', x: 42.5, y: 4.9, z: -1, r: 1.0 },
      ],
      anchors: [],
      minigame: null,
      hints: [],
    },
    {
      id: 'market', no: 2, title: '浮空夜市', en: 'STARLIT MARKET', theme: 'market',
      bounds: { xMin: -3, xMax: 72, zMin: -12, zMax: 12, killY: -8 },
      spawns: [{ x: 3, y: 0, z: -1 }, { x: 3, y: 0, z: 1 }],
      checkpoints: [
        { id: 'market-1', x: 3, y: 0, z: 0, r: 2.4, spawn0: { x: 3, y: 0, z: -1 }, spawn1: { x: 3, y: 0, z: 1 } },
        { id: 'market-2', x: 22, y: 0.4, z: 0, r: 2.6, spawn0: { x: 22, y: 0.4, z: -1 }, spawn1: { x: 22, y: 0.4, z: 1 } },
        { id: 'market-3', x: 50, y: 0, z: 0, r: 2.6, spawn0: { x: 50, y: 0, z: -1 }, spawn1: { x: 50, y: 0, z: 1 } },
      ],
      platforms: [
        { id: 'start-deck', x: 6, y: -0.3, z: 0, w: 16, h: 0.6, d: 12, style: 'plank' },
        { id: 'cloud-1', x: 19.5, y: 0.0, z: 0, w: 9, h: 0.8, d: 8, style: 'cloud' },
        { id: 'mid-pad', x: 28.5, y: 0.2, z: 0, w: 5, h: 0.5, d: 4, style: 'plank' },
        { id: 'mid-deck', x: 36, y: 0.1, z: 0, w: 8, h: 0.6, d: 10, style: 'wood' },
        { id: 'cushion-bridge', x: 44.5, y: 0.4, z: 0, w: 6, h: 0.8, d: 5, style: 'cushion' },
        { id: 'arena-floor', x: 55, y: -0.5, z: 0, w: 26, h: 1, d: 13, style: 'stone' },
        { id: 'post-deck', x: 68.5, y: -0.3, z: 8.5, w: 9, h: 0.6, d: 6, style: 'plank' },
      ],
      sources: [
        { id: 'pudding', prop: 'bounce', x: 15.5, y: 2.4, z: 3.4, r: 2.4, visual: 'pudding', label: '弹弹布丁' },
        { id: 'icecream', prop: 'slick', x: 24.5, y: 2.3, z: -3.2, r: 2.4, visual: 'icecream', label: '冰淇淋' },
        { id: 'cloudy', prop: 'float', x: 32, y: 2.5, z: 3.4, r: 2.4, visual: 'cloud', label: '云朵棉花糖' },
      ],
      receivers: [
        { id: 'spring-pad', accepts: 'bounce', kind: 'bouncePad', x: 28.5, y: 0.75, z: 0, w: 3.0, h: 0.55, d: 3.0, move: { x: 0, y: 0, z: 0 }, solid: true, visual: 'springPad', label: '弹跳垫' },
        { id: 'ice-bridge', accepts: 'slick', kind: 'slide', x: 38.5, y: 0.5, z: 3, w: 3.2, h: 0.4, d: 3.4, move: { x: 5, y: 0, z: 0 }, durationMs: 1000, solid: true, visual: 'iceSlab', label: '冰块滑桥' },
        { id: 'cloud-step', accepts: 'float', kind: 'rise', x: 48.5, y: 0.2, z: -4.2, w: 4, h: 0.5, d: 3, move: { x: 0, y: 1.6, z: 0 }, durationMs: 900, solid: true, visual: 'cloudBridge', label: '云台' },
      ],
      doors: [{ id: 'market-door', x: 70.5, y: 0.2, z: 8.5, r: 2.8, toAct: 2, label: '去星光钟楼' }],
      collectibles: [
        { id: 'market-star-1', x: 22, y: 2.0, z: 5.4, r: 1.0 },
        { id: 'market-star-2', x: 33.5, y: 3.2, z: -4.2, r: 1.0 },
        { id: 'market-star-3', x: 66, y: 2.2, z: -5.4, r: 1.0 },
      ],
      anchors: [],
      minigame: null,
      hints: [],
    },
    {
      id: 'tower', no: 3, title: '星光钟楼', en: 'STARLIGHT CLOCKTOWER', theme: 'tower',
      bounds: { xMin: -4, xMax: 50, zMin: -10, zMax: 10, killY: -7 },
      spawns: [{ x: 2, y: 0, z: -1 }, { x: 2, y: 0, z: 1 }],
      checkpoints: [
        { id: 'tower-1', x: 2, y: 0, z: 0, r: 2.4, spawn0: { x: 2, y: 0, z: -1 }, spawn1: { x: 2, y: 0, z: 1 } },
        { id: 'tower-2', x: 24, y: 1.85, z: 0, r: 2.4, spawn0: { x: 24, y: 1.85, z: -1 }, spawn1: { x: 24, y: 1.85, z: 1 } },
        { id: 'tower-3', x: 38, y: 3.1, z: 0, r: 2.4, spawn0: { x: 38, y: 3.1, z: -1 }, spawn1: { x: 38, y: 3.1, z: 1 } },
      ],
      platforms: [
        { id: 'start-deck', x: 6, y: -0.3, z: 0, w: 16, h: 0.6, d: 11, style: 'stone' },
        { id: 'plank-1', x: 16, y: 0.9, z: 2.6, w: 5, h: 0.4, d: 3, style: 'plank' },
        { id: 'metal-1', x: 24, y: 1.6, z: 0, w: 6, h: 0.5, d: 5, style: 'metal' },
        { id: 'metal-2', x: 31.5, y: 2.4, z: -2.6, w: 5, h: 0.5, d: 4, style: 'metal' },
        { id: 'roof-1', x: 37, y: 2.0, z: 3, w: 4, h: 0.5, d: 3, style: 'roof' },
        { id: 'finale-floor', x: 41.5, y: 2.8, z: 0, w: 14, h: 0.6, d: 11, style: 'stone' },
      ],
      sources: [
        { id: 'magnet', prop: 'magnet', x: 19.5, y: 3.2, z: -3.6, r: 2.4, visual: 'magnet', label: '马蹄磁铁' },
        { id: 'balloon', prop: 'float', x: 34.5, y: 5.4, z: 4.4, r: 2.4, visual: 'balloon', label: '气球' },
        { id: 'pudding', prop: 'bounce', x: 35.5, y: 5.2, z: -4.6, r: 2.4, visual: 'mushroom', label: '弹簧蘑菇' },
        { id: 'popsicle', prop: 'slick', x: 46.5, y: 5.4, z: 4.2, r: 2.4, visual: 'popsicle', label: '星光冰棒' },
      ],
      receivers: [
        { id: 'cloud-step', accepts: 'float', kind: 'rise', x: 20, y: 1.1, z: 0, w: 4, h: 0.5, d: 3, move: { x: 0, y: 1.3, z: 0 }, durationMs: 900, solid: true, visual: 'cloudBridge', label: '云阶' },
        { id: 'metal-star', accepts: 'magnet', kind: 'magnet', x: 28.5, y: 2.1, z: 0, w: 3, h: 0.4, d: 3, move: { x: 0, y: 1.0, z: 0 }, durationMs: 900, solid: true, visual: 'metalSlab', label: '金属星板' },
        { id: 'lamp-float', accepts: 'float', kind: 'star', x: 37.5, y: 4.15, z: -3.4, w: 0.9, h: 0.9, d: 0.9, solid: false, finale: true, visual: 'starLamp', label: '浮之星灯' },
        { id: 'lamp-bounce', accepts: 'bounce', kind: 'star', x: 45.5, y: 4.15, z: -3.4, w: 0.9, h: 0.9, d: 0.9, solid: false, finale: true, visual: 'starLamp', label: '弹之星灯' },
        { id: 'lamp-slick', accepts: 'slick', kind: 'star', x: 45.5, y: 4.15, z: 3.4, w: 0.9, h: 0.9, d: 0.9, solid: false, finale: true, visual: 'starLamp', label: '滑之星灯' },
        { id: 'lamp-magnet', accepts: 'magnet', kind: 'star', x: 37.5, y: 4.15, z: 3.4, w: 0.9, h: 0.9, d: 0.9, solid: false, finale: true, visual: 'starLamp', label: '磁之星灯' },
      ],
      doors: [],
      collectibles: [
        { id: 'tower-star-1', x: 17, y: 2.6, z: 5.4, r: 1.0 },
        { id: 'tower-star-2', x: 30.5, y: 4.4, z: 4.2, r: 1.0 },
        { id: 'tower-star-3', x: 41.5, y: 5.4, z: 5.2, r: 1.0 },
      ],
      anchors: [
        { id: 'anchor-1', x: 30, y: 4.6, z: 2.4, r: 8 },
        { id: 'anchor-2', x: 41.5, y: 7.6, z: 0, r: 10 },
      ],
      minigame: null,
      hints: [],
    },
  ],
  MINIGAME: {
    act: 1, label: '星光弹弹球',
    trigger: { x: 45.5, y: 0, z: 0, r: 2.4 },
    arena: { xMin: 42.5, xMax: 67.5, zMin: -6.5, zMax: 6.5 },
    goals: { left: { x: 44.2, z: 0, r: 1.5 }, right: { x: 65.8, z: 0, r: 1.5 } },
    ballStart: { x: 55, z: 0 },
    ballRadius: 0.85, winScore: 2, durationMs: 50000, introMs: 3000, goalPauseMs: 1000, endHoldMs: 3000,
    spawns: [{ x: 48, y: 0, z: 0 }, { x: 62, y: 0, z: 0 }],
    postSpawns: [{ x: 67.5, y: 0, z: 8.5 }, { x: 68.5, y: 0, z: 9.6 }],
    postCheckpoint: 2,
  },
};

export default FALLBACK_LEVELS;
