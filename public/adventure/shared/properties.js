// 《万物皆可借》BORROWED WONDERS — 物性定义与数值口径
// 纯 ESM，无 DOM / Node API，可同时被浏览器与 Node 服务端 import。
// 任何渲染/UI/音频/测试都可以读取这里的名字与颜色；模拟（sim.js）读取数值口径。

/** 四种物性，顺序即 bag 默认排序与 UI 展示顺序 */
export const PROP_KEYS = Object.freeze(['float', 'bounce', 'slick', 'magnet']);

/** 物性元数据（名字 / 英文 / 代表色 / 一句话说明） */
export const PROPS = Object.freeze({
  float: Object.freeze({
    key: 'float',
    name: '浮力',
    en: 'FLOAT',
    color: '#7fe3ff',
    glow: '#b8f2ff',
    desc: '身体变轻，按住跳跃可滑翔；让云桥浮起来。',
  }),
  bounce: Object.freeze({
    key: 'bounce',
    name: '弹力',
    en: 'BOUNCE',
    color: '#ffb84d',
    glow: '#ffe0a3',
    desc: '跳得更高，按住跳跃落地会自动弹起；让弹跳板把你弹高。',
  }),
  slick: Object.freeze({
    key: 'slick',
    name: '滑力',
    en: 'SLICK',
    color: '#9fe8c8',
    glow: '#d6fff0',
    desc: '脚下打滑，停不下来；让冰块沿着轨道滑到位。',
  }),
  magnet: Object.freeze({
    key: 'magnet',
    name: '磁力',
    en: 'MAGNET',
    color: '#c9a2ff',
    glow: '#ead9ff',
    desc: '被磁力锚点拉过去；让金属星飞向磁座。',
  }),
});

/** 物性中文名（未知返回 '?'） */
export function propName(prop) {
  return PROPS[prop]?.name ?? '?';
}

/** 是否为合法物性 key */
export function isProp(prop) {
  return typeof prop === 'string' && Object.prototype.hasOwnProperty.call(PROPS, prop);
}

/** 把任意输入规范成合法物性 key 或 null */
export function normalizeProp(prop) {
  return isProp(prop) ? prop : null;
}

/* ---------------------------------------------------------------------------
 * 物性对玩家的临时效果口径（brief §2.1）
 * 持续时间统一 12s；对接收器的赋予是永久的（直到重开本章/换幕/结束）。
 * 这些数值同时被 sim.js 用作模拟参数，修改请同步 docs/adventure/SIM.md 与测试。
 * ------------------------------------------------------------------------- */
export const EFFECT_DURATION_MS = 12000;

export const EFFECTS = Object.freeze({
  float: Object.freeze({
    durationMs: EFFECT_DURATION_MS,
    gravityMult: 0.42, // 重力 ×0.42
    jumpMult: 1.1, // 起跳速度 ×1.1
    glideFallSpeed: 1.4, // 按住跳跃且下落时，下落速度上限 1.4 m/s
  }),
  bounce: Object.freeze({
    durationMs: EFFECT_DURATION_MS,
    jumpMult: 1.6, // 起跳速度 ×1.6
    reboundMult: 0.8, // 按住跳跃落地自动弹起：弹跳速度 = 当前起跳速度 ×0.8
  }),
  slick: Object.freeze({
    durationMs: EFFECT_DURATION_MS,
    groundAccelMult: 0.35, // 地面加速度 ×0.35
    frictionMult: 0.18, // 地面摩擦 ×0.18
  }),
  magnet: Object.freeze({
    durationMs: EFFECT_DURATION_MS,
    range: 9, // 9m 内最近锚点
    maxSpeed: 8, // 最大水平拉速 8 m/s
    accel: 42, // 向锚点水平加速度（m/s²）
    stopDist: 0.85, // 距锚点水平距离小于此值后不再拉
  }),
});

/** 接收器 kind 的默认碰撞属性（star 灯座不参与碰撞；其余默认实体） */
export const RECEIVER_KINDS = Object.freeze(['rise', 'slide', 'magnet', 'bouncePad', 'star']);

/** 接收器物性 -> 视觉标签建议（level-dev / render-dev 参考） */
export const RECEIVER_VISUALS = Object.freeze({
  float: 'cloudBridge',
  bounce: 'springPad',
  slick: 'iceSlab',
  magnet: 'metalSlab',
});

export default { PROP_KEYS, PROPS, EFFECTS, EFFECT_DURATION_MS, propName, isProp, normalizeProp, RECEIVER_KINDS, RECEIVER_VISUALS };
