// 万物皆可借 / BORROWED WONDERS · PS 风格几何图标（gamepad-dev 所有）
//
// 纯内联 SVG，不依赖外链图片/字体。图标：✕ ○ □ △、L1/R1/L2/R2、Options、Share、L3/R3、PS、
// 触摸板、方向键、左/右摇杆；并提供 data-gp 自动渲染与 action → 图标映射。
//
// 用法：
//   import { upgradeGlyphs, glyphSvg, glyphForAction } from './ps-glyphs.js';
//   upgradeGlyphs(document);                       // 把 [data-gp="cross"] / [data-gp="l1+square" data-gp-label="强制给自己"] 渲染成图标
//   el.innerHTML = glyphForAction('ability') + ' 借取'; // 直接拿 SVG 字符串（用于 HUD 上下文提示）
//
// data-gp 写法：
//   <span data-gp="cross"></span>                    → ✕ 图标
//   <span data-gp="l1+square" data-gp-label="强制给自己"></span> → L1 + □  强制给自己
//   <span data-gp="options" data-gp-label="暂停"></span>
//   <span data-gp="dpad"></span> / left-stick / right-stick / touchpad / share / ps / l3 / r3 / l2 / r2 ...

export const PS_COLORS = Object.freeze({
  cross: '#58adff',
  circle: '#ff6b81',
  square: '#ff8fd6',
  triangle: '#4ce2a6',
  cream: '#fff4e6',
  ink: '#0d0820',
  muted: '#c9bde6',
});

const FONT = "Bahnschrift, 'Arial Narrow', 'Arial Black', 'Microsoft YaHei UI', sans-serif";

/** 标准手柄按钮序 → 图标名（与 input.js STANDARD_BUTTONS 同序） */
export const BUTTON_GLYPHS = Object.freeze([
  'cross',
  'circle',
  'square',
  'triangle',
  'l1',
  'r1',
  'l2',
  'r2',
  'share',
  'options',
  'l3',
  'r3',
  'dpad-up',
  'dpad-down',
  'dpad-left',
  'dpad-right',
  'ps',
  'touchpad',
]);

export const PS_LABELS = Object.freeze({
  cross: '✕ 确认 / 跳跃',
  circle: '○ 返回 / 互动',
  square: '□ 借 / 予',
  triangle: '△ 切换物性',
  l1: 'L1 按住 = 强制给自己',
  r1: 'R1 页签',
  l2: 'L2',
  r2: 'R2',
  options: 'OPTIONS 暂停 / 继续',
  share: 'SHARE',
  l3: 'L3',
  r3: 'R3 重置相机',
  ps: 'PS',
  touchpad: '触摸板',
  dpad: '方向键',
  'dpad-up': '方向键 ↑',
  'dpad-down': '方向键 ↓',
  'dpad-left': '方向键 ←',
  'dpad-right': '方向键 →',
  'left-stick': '左摇杆',
  'right-stick': '右摇杆',
});

/** 动作名 → data-gp 写法（HUD 提示用；self 是组合键 L1+□） */
export const ACTION_GLYPHS = Object.freeze({
  confirm: 'cross',
  jump: 'cross',
  back: 'circle',
  interact: 'circle',
  ability: 'square',
  borrow: 'square',
  apply: 'square',
  give: 'square',
  self: 'l1+square',
  cycle: 'triangle',
  switch: 'triangle',
  pause: 'options',
  resume: 'options',
  resetCamera: 'r3',
  camera: 'right-stick',
  move: 'left-stick',
  tabLeft: 'l1',
  tabRight: 'r1',
  menu: 'dpad',
});

function shapeFor(name) {
  const c = PS_COLORS;
  switch (name) {
    case 'cross':
      return `<path d="M7.9 7.9 L16.1 16.1 M16.1 7.9 L7.9 16.1" fill="none" stroke="${c.cross}" stroke-width="2.9" stroke-linecap="round"/>`;
    case 'circle':
      return `<circle cx="12" cy="12" r="5.5" fill="none" stroke="${c.circle}" stroke-width="2.9"/>`;
    case 'square':
      return `<rect x="6.9" y="6.9" width="10.2" height="10.2" rx="1.7" fill="none" stroke="${c.square}" stroke-width="2.9"/>`;
    case 'triangle':
      return `<path d="M12 6.1 L18.2 17 H5.8 Z" fill="none" stroke="${c.triangle}" stroke-width="2.9" stroke-linejoin="round"/>`;
    case 'l1':
    case 'r1':
    case 'l2':
    case 'r2':
    case 'l3':
    case 'r3': {
      const label = name.toUpperCase();
      const isTrigger = name === 'l2' || name === 'r2';
      const x = isTrigger ? 2.2 : 2.6;
      const w = isTrigger ? 19.6 : 18.8;
      const y = isTrigger ? 6.2 : 5.4;
      const h = isTrigger ? 11.6 : 13.2;
      const fs = name === 'l3' || name === 'r3' ? 7.4 : 8.6;
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${isTrigger ? 4.4 : 4.8}" fill="rgba(13,8,32,.45)" stroke="${c.cream}" stroke-width="2"/>
        <text x="12" y="${12 + fs * 0.36}" text-anchor="middle" font-family="${FONT}" font-weight="800" font-size="${fs}" fill="${c.cream}" letter-spacing=".2">${label}</text>`;
    }
    case 'options':
      return `<rect x="1.4" y="6.2" width="21.2" height="11.6" rx="5.4" fill="rgba(13,8,32,.45)" stroke="${c.cream}" stroke-width="2"/>
        <text x="12" y="12.1" text-anchor="middle" font-family="${FONT}" font-weight="800" font-size="5.4" fill="${c.cream}" letter-spacing=".35">OPTIONS</text>`;
    case 'share':
      return `<rect x="1.4" y="6.2" width="21.2" height="11.6" rx="5.4" fill="rgba(13,8,32,.45)" stroke="${c.cream}" stroke-width="2"/>
        <text x="12" y="12.2" text-anchor="middle" font-family="${FONT}" font-weight="800" font-size="6.4" fill="${c.cream}" letter-spacing=".5">SHARE</text>`;
    case 'ps':
      return `<circle cx="12" cy="12" r="8.4" fill="rgba(13,8,32,.45)" stroke="${c.cream}" stroke-width="2"/>
        <text x="12" y="14.3" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="7.6" fill="${c.cream}" letter-spacing=".3">PS</text>`;
    case 'touchpad':
      return `<rect x="4.2" y="5.6" width="15.6" height="12.8" rx="2.6" fill="none" stroke="${c.muted}" stroke-width="2"/>
        <circle cx="8.2" cy="9.2" r=".9" fill="${c.muted}"/><circle cx="15.8" cy="9.2" r=".9" fill="${c.muted}"/>
        <circle cx="8.2" cy="14.8" r=".9" fill="${c.muted}"/><circle cx="15.8" cy="14.8" r=".9" fill="${c.muted}"/>`;
    case 'dpad':
      return `<g fill="${c.cream}">
          <path d="M10.1 4.4 L13.9 4.4 L13.9 10.1 L19.6 10.1 L19.6 13.9 L13.9 13.9 L13.9 19.6 L10.1 19.6 L10.1 13.9 L4.4 13.9 L4.4 10.1 L10.1 10.1 Z"/>
        </g>`;
    case 'dpad-up':
      return `<path d="M12 5.4 L17.8 12.6 H14.4 V18.6 H9.6 V12.6 H6.2 Z" fill="${c.cream}"/>`;
    case 'dpad-down':
      return `<path d="M12 18.6 L6.2 11.4 H9.6 V5.4 H14.4 V11.4 H17.8 Z" fill="${c.cream}"/>`;
    case 'dpad-left':
      return `<path d="M5.4 12 L12.6 6.2 V9.6 H18.6 V14.4 H12.6 V17.8 Z" fill="${c.cream}"/>`;
    case 'dpad-right':
      return `<path d="M18.6 12 L11.4 6.2 V9.6 H5.4 V14.4 H11.4 V17.8 Z" fill="${c.cream}"/>`;
    case 'left-stick':
    case 'right-stick': {
      const label = name === 'left-stick' ? 'L' : 'R';
      return `<circle cx="12" cy="12" r="8.2" fill="rgba(13,8,32,.4)" stroke="${c.cream}" stroke-width="1.8"/>
        <path d="M12 2.6 v2.4 M12 19 v2.4 M2.6 12 h2.4 M19 12 h2.4" stroke="${c.cream}" stroke-width="1.8" stroke-linecap="round"/>
        <text x="12" y="14.9" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="8.2" fill="${c.cream}">${label}</text>`;
    }
    default:
      return '';
  }
}

/**
 * 生成一个内联 SVG 图标字符串。
 * @param {string} name 图标名（cross/circle/square/triangle/l1/r1/options/dpad/left-stick...）
 * @param {{size?: number, className?: string, title?: string}} [opts]
 */
export function glyphSvg(name, opts = {}) {
  const key = String(name || '').trim().toLowerCase();
  const shape = shapeFor(key);
  if (!shape) return '';
  const size = Number.isFinite(Number(opts.size)) ? Math.max(12, Math.min(96, Number(opts.size))) : 24;
  const cls = ['gp-svg', opts.className || ''].filter(Boolean).join(' ');
  const title = typeof opts.title === 'string' && opts.title.trim() ? opts.title.trim() : '';
  const a11y = title ? `role="img" aria-label="${escapeAttr(title)}"` : 'aria-hidden="true" focusable="false"';
  return `<svg class="${cls}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" ${a11y}>${title ? `<title>${escapeText(title)}</title>` : ''}${shape}</svg>`;
}

/** 动作名 → 图标 SVG（未知动作返回空字符串）。 */
export function glyphForAction(action, opts = {}) {
  const key = String(action || '').trim();
  const gp = ACTION_GLYPHS[key] || ACTION_GLYPHS[key.toLowerCase()];
  if (!gp) return '';
  return glyphHintSvg(gp, opts);
}

/** 标准手柄按钮序号 → 图标 SVG。 */
export function glyphForButton(index, opts = {}) {
  const name = BUTTON_GLYPHS[Number(index)];
  return name ? glyphSvg(name, opts) : '';
}

/**
 * 把 "l1+square" 这类组合写法渲染成图标序列（中间带 + 号）。
 * @param {string} spec
 * @param {{size?: number, className?: string, plusClass?: string}} [opts]
 */
export function glyphComboSvg(spec, opts = {}) {
  const tokens = parseTokens(spec);
  if (!tokens.length) return '';
  const size = Number.isFinite(Number(opts.size)) ? Number(opts.size) : 24;
  const plusCls = opts.plusClass || 'gp-plus';
  const parts = tokens.map((token) => {
    const svg = glyphSvg(token, { size, className: opts.className || 'gp-glyph-svg' });
    return svg || `<span class="gp-key">${escapeText(token)}</span>`;
  });
  return parts.join(`<span class="${plusCls}" aria-hidden="true">+</span>`);
}

/** 同 glyphComboSvg 的别名（语义更直白）。 */
export function glyphHintSvg(spec, opts = {}) {
  return glyphComboSvg(spec, opts);
}

function parseTokens(value) {
  return String(value == null ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/[_]/g, '-')
    .split(/[\s,+/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function escapeText(s) {
  return String(s == null ? '' : s).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
}
function escapeAttr(s) {
  return escapeText(s).replace(/"/g, '&quot;');
}

/**
 * 把 root 内所有 [data-gp] 元素升级为 PS 图标 + 文案。
 * 可重复调用（幂等；data-gp / data-gp-label 变化后会重新渲染）。
 *   <span data-gp="cross"></span>
 *   <span data-gp="l1+square" data-gp-label="强制给自己"></span>
 * 文案取值：data-gp-label > 元素原有非空白文本（若它不像图标名）。
 * @param {Document|Element} [root=document]
 * @returns {number} 本次渲染的元素数
 */
export function upgradeGlyphs(root = typeof document !== 'undefined' ? document : null) {
  if (!root || typeof root.querySelectorAll !== 'function') return 0;
  let count = 0;
  const nodes = Array.from(root.querySelectorAll('[data-gp]'));
  for (const el of nodes) {
    const spec = el.getAttribute('data-gp') || '';
    const tokens = parseTokens(spec);
    if (!tokens.length) continue;
    const rawLabel = el.getAttribute('data-gp-label');
    let label = rawLabel != null ? rawLabel.trim() : '';
    if (!label) {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (text && !tokens.includes(text.toLowerCase())) label = text;
    }
    const key = `${spec}|${label}|${el.getAttribute('data-gp-size') || ''}`;
    if (el.getAttribute('data-gp-rendered') === key) continue;
    const size = Number(el.getAttribute('data-gp-size')) || 22;
    const html = glyphComboSvg(spec, { size, className: 'gp-glyph-svg' });
    if (!html) continue;
    const doc = el.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) continue;
    el.classList.add('gp-hint');
    el.innerHTML = `<span class="gp-glyphs">${html}</span>${label ? '<span class="gp-label"></span>' : ''}`;
    if (label) {
      const labelEl = el.querySelector('.gp-label');
      if (labelEl) labelEl.textContent = label;
    }
    el.setAttribute('data-gp-rendered', key);
    count += 1;
  }
  return count;
}

export default {
  PS_COLORS,
  BUTTON_GLYPHS,
  PS_LABELS,
  ACTION_GLYPHS,
  glyphSvg,
  glyphComboSvg,
  glyphHintSvg,
  glyphForAction,
  glyphForButton,
  upgradeGlyphs,
};
