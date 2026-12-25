// 霓虹衣橱 STYLE LAB — 客户端渲染器（Season 2：评审团 × 灵感卡 × 外套层 × 终场大秀）
// 3 常规回合 + 可选终场大秀：左侧主题 + 灵感卡 + 评审团 + 分层 SVG 模特，右侧衣橱（5 部位 × 8 单品 + 外套 × 6 + 6 主色）；
// 定妆后等对手 / 45 秒自动结算 → 揭晓两套造型、标签命中、主题分/外套分/默契分、评审分、灵感分与总分。
// 只操作 ctx.stage 内部；所有选择/计分/阶段以服务器快照与事件为准，本地只做乐观显示与演出。
// 联调只读钩子：window.__styleLab.state（无任何修改入口；不绕过服务端计分）。
// E2E 选择器：.sl [data-phase]，.sl-tab[data-cat]（含 outer），.sl-opt[data-cat][data-idx]（外套 -1 = 不穿），
//            .sl-color[data-idx]，.sl-reroll，.sl-seal，.sl-reveal:not([hidden])，.sl-next（第 3 回合揭晓时 = 终场大秀）。
import { audio as sharedAudio } from '../audio.js';

/* ================================================================== *
 * 0. 常量 / 数据（与服务端 server/games/style-lab.js 保持一致）
 * ================================================================== */
const ROUND_MS = 45000;
const REVEAL_MS = 7500;
const TOTAL_ROUNDS = 3;
const FINALE_ROUND = 4;
const MAX_ROUNDS = 4;
const PART_KEYS = ['hair', 'top', 'bottom', 'shoes', 'accessory'];
const PART_META = [
  { key: 'hair', label: '发型', en: 'HAIR', crop: '78 10 164 180' },
  { key: 'top', label: '上装', en: 'TOP', crop: '60 128 200 190' },
  { key: 'bottom', label: '下装', en: 'BOTTOM', crop: '86 224 148 262' },
  { key: 'shoes', label: '鞋履', en: 'SHOES', crop: '94 438 132 88' },
  { key: 'accessory', label: '配饰', en: 'EXTRA', crop: '56 8 208 330' },
];
const LAYER_KEY = 'outer';
const LAYER_META = { key: 'outer', label: '外套', en: 'OUTER', crop: '52 128 216 230' };
const TAB_META = [...PART_META, LAYER_META];
const ALL_TABS = [...PART_KEYS, LAYER_KEY];
const PART_LABEL = { ...Object.fromEntries(PART_META.map((p) => [p.key, p.label])), outer: '外套' };

const COLORS = [
  { id: 'berry', name: '莓果粉', main: '#ff5c8a', light: '#ffb3c9', dark: '#b8245c' },
  { id: 'cyan', name: '电光青', main: '#3ee6ff', light: '#b6f7ff', dark: '#0f8fb8' },
  { id: 'lemon', name: '柠檬黄', main: '#ffe14d', light: '#fff6b8', dark: '#d9a400' },
  { id: 'mint', name: '薄荷绿', main: '#5cf2b5', light: '#c7ffe8', dark: '#109a72' },
  { id: 'violet', name: '星夜紫', main: '#a78bfa', light: '#dcd0ff', dark: '#5b3fc4' },
  { id: 'orange', name: '橘子汽水', main: '#ff914d', light: '#ffd2ad', dark: '#c25a1c' },
];

// 衣橱：name / tags 与服务端完全一致；art 由下方函数按索引手绘。
const CATALOG = {
  hair: [
    { id: 'berry-bob', name: '莓果波波头', tags: ['甜酷', '波普', '派对'] },
    { id: 'moon-silver-long', name: '月银长直发', tags: ['浪漫', '未来', '优雅'] },
    { id: 'forest-buns', name: '森系双丸子', tags: ['优雅', '甜酷', '自然'] },
    { id: 'orbit-ponytail', name: '星轨高马尾', tags: ['赛博', '机能', '街头'] },
    { id: 'radio-curls', name: '电波爆炸卷', tags: ['复古', '波普', '街头'] },
    { id: 'night-wolf', name: '星夜狼尾', tags: ['浪漫', '机能', '派对'] },
    { id: 'starlight-braid', name: '星光麻花辫', tags: ['浪漫', '优雅', '派对'] },
    { id: 'pixel-crop', name: '像素短发', tags: ['复古', '赛博', '波普'] },
  ],
  top: [
    { id: 'neon-bomber', name: '霓虹短夹克', tags: ['赛博', '机能', '街头'] },
    { id: 'moon-knit', name: '月晕露肩针织', tags: ['浪漫', '未来', '优雅'] },
    { id: 'candy-puff', name: '糖纸泡泡上衣', tags: ['甜酷', '波普', '派对'] },
    { id: 'cloud-blazer', name: '云朵西装外套', tags: ['优雅', '甜酷', '自然'] },
    { id: 'retro-hoodie', name: '复古波普卫衣', tags: ['复古', '波普', '街头'] },
    { id: 'night-harness', name: '夜航束带背心', tags: ['浪漫', '机能', '派对'] },
    { id: 'aurora-cardigan', name: '极光针织开衫', tags: ['未来', '优雅', '自然'] },
    { id: 'varsity-jacket', name: '复古棒球夹克', tags: ['复古', '街头', '派对'] },
  ],
  bottom: [
    { id: 'cream-pleat', name: '奶油百褶短裙', tags: ['优雅', '甜酷', '自然'] },
    { id: 'bike-shorts', name: '骑行束带短裤', tags: ['赛博', '机能', '街头'] },
    { id: 'sugar-tutu', name: '糖纸蓬蓬裙', tags: ['甜酷', '波普', '派对'] },
    { id: 'moon-mermaid', name: '月轨鱼尾长裙', tags: ['浪漫', '未来', '优雅'] },
    { id: 'star-parachute', name: '星夜降落伞裤', tags: ['浪漫', '机能', '派对'] },
    { id: 'retro-flare', name: '复古喇叭裤', tags: ['复古', '波普', '街头'] },
    { id: 'hologram-skirt', name: '全息百褶裙', tags: ['未来', '赛博', '派对'] },
    { id: 'picnic-overalls', name: '野餐背带裤', tags: ['自然', '复古', '甜酷'] },
  ],
  shoes: [
    { id: 'stardust-platform', name: '星屑厚底靴', tags: ['浪漫', '机能', '派对'] },
    { id: 'neon-roller', name: '霓虹轮滑鞋', tags: ['赛博', '机能', '街头'] },
    { id: 'moon-pointed', name: '月白尖头靴', tags: ['浪漫', '未来', '优雅'] },
    { id: 'cloud-maryjane', name: '云朵玛丽珍', tags: ['优雅', '甜酷', '自然'] },
    { id: 'candy-hightop', name: '糖果高帮球鞋', tags: ['甜酷', '波普', '派对'] },
    { id: 'retro-loafer', name: '复古厚底乐福鞋', tags: ['复古', '波普', '街头'] },
    { id: 'comet-sneakers', name: '彗星老爹鞋', tags: ['未来', '街头', '机能'] },
    { id: 'patent-boots', name: '漆皮马丁靴', tags: ['复古', '甜酷', '街头'] },
  ],
  accessory: [
    { id: 'cloud-scarf', name: '云朵飘带围巾', tags: ['优雅', '甜酷', '自然'] },
    { id: 'retro-camera', name: '复古胶片相机包', tags: ['复古', '波普', '街头'] },
    { id: 'orbit-earrings', name: '星环耳坠', tags: ['浪漫', '未来', '优雅'] },
    { id: 'neon-goggles', name: '霓虹护目镜', tags: ['赛博', '机能', '街头'] },
    { id: 'party-balloons', name: '派对气球背包', tags: ['甜酷', '波普', '派对'] },
    { id: 'night-headphones', name: '夜航耳机', tags: ['浪漫', '机能', '派对'] },
    { id: 'starlight-beret', name: '星光贝雷帽', tags: ['浪漫', '优雅', '复古'] },
    { id: 'neon-fan', name: '霓虹折扇', tags: ['波普', '派对', '赛博'] },
  ],
};

// 外套层（Season 2 新部位；-1 = 不穿）。id / name / tags 与服务端 LAYERS 完全一致。
const LAYERS_CATALOG = [
  { id: 'cloud-cape', name: '云朵斗篷', tags: ['优雅', '自然', '浪漫'] },
  { id: 'neon-varsity', name: '霓虹棒球外套', tags: ['街头', '波普', '派对'] },
  { id: 'moon-trench', name: '月光风衣', tags: ['未来', '优雅', '机能'] },
  { id: 'candy-puffer', name: '糖果羽绒服', tags: ['甜酷', '派对', '波普'] },
  { id: 'retro-denim', name: '复古牛仔外套', tags: ['复古', '街头', '自然'] },
  { id: 'cyber-vest', name: '赛博战术马甲', tags: ['赛博', '机能', '未来'] },
];

// 评审团（展示用；实际分值/评语以服务端 snapshot.reveal.judges 为准）。
const JUDGE_META = [
  { id: 'mian', name: '绵绵主编', title: '极简派', en: 'MINIMAL', weight: 1, accent: '#dfe6ff', tags: ['优雅', '自然', '复古'], colors: ['薄荷绿', '星夜紫'], motto: '少即是多，留白也是设计。' },
  { id: 'nova', name: '诺瓦姐', title: '戏剧派', en: 'DRAMA', weight: 1.2, accent: '#ffcf5c', tags: ['赛博', '派对', '甜酷'], colors: ['莓果粉', '柠檬黄'], motto: '要抢镜，就要有一件让人记住的单品。' },
  { id: 'momo', name: '沫沫', title: '色彩派', en: 'COLOR', weight: 0.8, accent: '#7ef0c8', tags: ['波普', '街头', '浪漫'], colors: ['电光青', '橘子汽水'], motto: '颜色先开口，风格再自我介绍。' },
];

const THUMB_CROPS = {
  hair: '78 10 164 180',
  top: '60 128 200 196',
  bottom: '88 224 144 262',
  shoes: '94 438 132 88',
  accessory: '56 8 208 330',
};
// 配饰构图差异大：给每件单独的取景，缩略图更饱满
const ACC_CROPS = ['64 128 192 190', '116 224 140 140', '48 8 224 168', '104 34 112 78', '60 8 220 300', '76 6 168 178'];

const FALLBACK_THEME = {
  id: 'moon-date',
  name: '月面约会',
  en: 'MOON DATE',
  tagline: '低重力也要心动',
  desc: '把约会穿成一场登月：月白、银灰，还有一点失重的心跳。',
  tags: ['浪漫', '未来', '优雅'],
  palette: { bg1: '#070a24', bg2: '#211a52', glow: '#7b68ff', accent: '#d7ddff', accent2: '#ff9ccf', ink: '#f4f2ff' },
};
const FALLBACK_PALETTE = FALLBACK_THEME.palette;

const PLAYER_COLORS = ['#ff5c8a', '#3ee6ff'];
const PLAYER_SOFTS = ['#ffb3c9', '#a8f4ff'];
const FONT_DISPLAY = '"Bahnschrift", "Arial Narrow", "Arial Black", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';

/* ================================================================== *
 * 1. 小工具
 * ================================================================== */
const esc = (v) =>
  String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const ci = (c) => {
  const n = Number(c);
  return Number.isInteger(n) && n >= 0 && n < COLORS.length ? n : 0;
};
const colorAt = (c) => COLORS[ci(c)];
const MAIN = (c) => `url(#slg-main-${ci(c)})`;
const SOFT = (c) => `url(#slg-soft-${ci(c)})`;
const LIGHT = (c) => colorAt(c).light;
const DARK = (c) => colorAt(c).dark;
const finiteOr = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const strOr = (v, d) => (typeof v === 'string' && v.trim() ? v : d);

function starPath(cx, cy, r, points = 5, inner = 0.44, rot = -Math.PI / 2) {
  const out = [];
  for (let i = 0; i < points * 2; i += 1) {
    const rr = i % 2 === 0 ? r : r * inner;
    const a = rot + (i * Math.PI) / points;
    out.push(`${i === 0 ? 'M' : 'L'}${(cx + Math.cos(a) * rr).toFixed(2)} ${(cy + Math.sin(a) * rr).toFixed(2)}`);
  }
  return `${out.join(' ')} Z`;
}
const star = (cx, cy, r, fill, extra = '') => `<path d="${starPath(cx, cy, r)}" fill="${fill}" ${extra}/>`;
const spark = (cx, cy, r, fill = '#fff', extra = '') =>
  `<path d="M${cx} ${cy - r} Q${cx + r * 0.22} ${cy - r * 0.22} ${cx + r} ${cy} Q${cx + r * 0.22} ${cy + r * 0.22} ${cx} ${cy + r} Q${cx - r * 0.22} ${cy + r * 0.22} ${cx - r} ${cy} Q${cx - r * 0.22} ${cy - r * 0.22} ${cx} ${cy - r} Z" fill="${fill}" ${extra}/>`;
const mirror = (s) => `<g transform="translate(320 0) scale(-1 1)">${s}</g>`;

// 当前选择的主题契合（与服务端规则一致：每件命中数封顶 2，每个 10 分）
function hitsFor(theme, item) {
  if (!theme || !Array.isArray(theme.tags) || !item) return { matched: [], hits: 0, points: 0 };
  const matched = item.tags.filter((t) => theme.tags.includes(t));
  const hits = Math.min(matched.length, 2);
  return { matched, hits, points: hits * 10 };
}
function fitFor(theme, selections) {
  const parts = PART_KEYS.map((part, i) => hitsFor(theme, CATALOG[part][ci(selections[i])]));
  return { parts, total: parts.reduce((sum, p) => sum + p.points, 0) };
}
// 外套层契合（-1 = 不穿 → 0 分）；与服务端 scoreLayer 一致。
function layerHitsFor(theme, layerIdx) {
  const n = Number(layerIdx);
  if (!Number.isInteger(n) || n < 0 || n >= LAYERS_CATALOG.length) return { matched: [], hits: 0, points: 0, item: null };
  const item = LAYERS_CATALOG[n];
  return { ...hitsFor(theme, item), item };
}
function ciLayer(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= -1 && n < LAYERS_CATALOG.length ? n : -1;
}

/* ================================================================== *
 * 2. SVG 定义（全局共享渐变，所有模型/缩略图共用同一组 id）
 * ================================================================== */
function defsSvg() {
  let s = '<svg class="sl-defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>';
  s += `
    <linearGradient id="slg-skin" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffe4cf"/><stop offset=".55" stop-color="#f8c9aa"/><stop offset="1" stop-color="#e9ad8c"/>
    </linearGradient>
    <linearGradient id="slg-dark" x1="0" y1="0" x2=".4" y2="1">
      <stop offset="0" stop-color="#46357a"/><stop offset=".5" stop-color="#241a4e"/><stop offset="1" stop-color="#120b2b"/>
    </linearGradient>
    <linearGradient id="slg-cream" x1="0" y1="0" x2=".4" y2="1">
      <stop offset="0" stop-color="#fffdf8"/><stop offset=".5" stop-color="#f7ebdd"/><stop offset="1" stop-color="#d6bfcd"/>
    </linearGradient>
    <linearGradient id="slg-denim" x1="0" y1="0" x2=".4" y2="1">
      <stop offset="0" stop-color="#8ea9ff"/><stop offset=".45" stop-color="#4b6be0"/><stop offset="1" stop-color="#23388d"/>
    </linearGradient>
    <linearGradient id="slg-gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#fff6c9"/><stop offset=".5" stop-color="#ffd45f"/><stop offset="1" stop-color="#c9861f"/>
    </linearGradient>
    <linearGradient id="slg-silver" x1="0" y1="0" x2=".4" y2="1">
      <stop offset="0" stop-color="#ffffff"/><stop offset=".5" stop-color="#dfe5fb"/><stop offset="1" stop-color="#99a4d2"/>
    </linearGradient>
    <linearGradient id="slg-brown" x1="0" y1="0" x2=".4" y2="1">
      <stop offset="0" stop-color="#d59a6b"/><stop offset=".5" stop-color="#9a5f3c"/><stop offset="1" stop-color="#5a311e"/>
    </linearGradient>
    <linearGradient id="slg-glass" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#f0ffff"/><stop offset=".5" stop-color="#8fe9ff"/><stop offset="1" stop-color="#3a9cff"/>
    </linearGradient>
    <linearGradient id="slg-hair0" x1="0" y1="0" x2=".5" y2="1">
      <stop offset="0" stop-color="#ffc0dd"/><stop offset=".45" stop-color="#ff6aa4"/><stop offset="1" stop-color="#b62a6b"/>
    </linearGradient>
    <linearGradient id="slg-hair1" x1="0" y1="0" x2=".4" y2="1">
      <stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="#dbe2ff"/><stop offset="1" stop-color="#909fdf"/>
    </linearGradient>
    <linearGradient id="slg-hair2" x1="0" y1="0" x2=".5" y2="1">
      <stop offset="0" stop-color="#b6ffe8"/><stop offset=".45" stop-color="#4fe0ba"/><stop offset="1" stop-color="#157a6e"/>
    </linearGradient>
    <linearGradient id="slg-hair3" x1="0" y1="0" x2=".5" y2="1">
      <stop offset="0" stop-color="#bdf8ff"/><stop offset=".45" stop-color="#4ebcff"/><stop offset="1" stop-color="#2557d8"/>
    </linearGradient>
    <linearGradient id="slg-hair4" x1="0" y1="0" x2=".5" y2="1">
      <stop offset="0" stop-color="#ffe59a"/><stop offset=".45" stop-color="#ffa24a"/><stop offset="1" stop-color="#d85e2c"/>
    </linearGradient>
    <linearGradient id="slg-hair5" x1="0" y1="0" x2=".5" y2="1">
      <stop offset="0" stop-color="#584596"/><stop offset=".5" stop-color="#281d5a"/><stop offset="1" stop-color="#100a2c"/>
    </linearGradient>
    <linearGradient id="slg-tip" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ff8fc4"/><stop offset="1" stop-color="#ff3d8f"/>
    </linearGradient>
  `;
  COLORS.forEach((c, i) => {
    s += `
    <linearGradient id="slg-main-${i}" x1="0" y1="0" x2=".42" y2="1">
      <stop offset="0" stop-color="${c.light}"/><stop offset=".46" stop-color="${c.main}"/><stop offset="1" stop-color="${c.dark}"/>
    </linearGradient>
    <linearGradient id="slg-soft-${i}" x1="0" y1="0" x2=".42" y2="1">
      <stop offset="0" stop-color="${c.light}"/><stop offset="1" stop-color="${c.main}"/>
    </linearGradient>`;
  });
  s += '</defs></svg>';
  return s;
}

/* ================================================================== *
 * 3. 模特 / 服装 SVG 手绘
 * ================================================================== */
function eye(cx) {
  const cy = 97;
  return `<g>
    <ellipse cx="${cx}" cy="${cy}" rx="8.6" ry="6.6" fill="#fffaf5"/>
    <circle cx="${cx + 1.2}" cy="${cy}" r="4.9" fill="#7a4a8f"/>
    <circle cx="${cx + 1.6}" cy="${cy}" r="3.2" fill="#2a1538"/>
    <circle cx="${cx + 3}" cy="${cy - 1.7}" r="1.7" fill="#fff"/>
    <path d="M${cx - 9.4} ${cy - 3.4} C${cx - 6} ${cy - 8.2} ${cx + 5.6} ${cy - 8.6} ${cx + 9.6} ${cy - 3.8}" fill="none" stroke="#3a1c34" stroke-width="2.5" stroke-linecap="round"/>
    <path d="M${cx + 8.4} ${cy - 4.4} L${cx + 12} ${cy - 7}" fill="none" stroke="#3a1c34" stroke-width="1.9" stroke-linecap="round"/>
  </g>`;
}

function bodyBase() {
  const armL = `
    <path d="M112 166 C98 172 88 190 84 212 C80 236 80 262 78 288 C76 310 76 330 78 344 C79 354 86 360 93 357 C100 354 102 344 100 334 C98 322 100 310 102 298 C104 280 106 262 108 246 C110 228 116 212 122 198 Z" fill="url(#slg-skin)"/>
    <path d="M101 200 C94 214 90 234 88 252" fill="none" stroke="#fff" stroke-width="3" opacity=".35" stroke-linecap="round"/>
    <ellipse cx="88" cy="364" rx="10" ry="13" fill="url(#slg-skin)"/>
    <path d="M96 355 C102 358 102 366 97 370 C93 367 92 360 96 355 Z" fill="#efb593"/>`;
  const legL = `
    <path d="M124 280 L160 280 L160 300 C158 322 157 344 157 366 C157 388 157 410 156 432 C155 452 155 470 154 486 L138 486 C136 468 134 448 134 428 C134 404 132 388 130 366 C128 342 126 312 124 280 Z" fill="url(#slg-skin)"/>
    <path d="M140 300 C137 332 138 360 143 388" fill="none" stroke="#fff" stroke-width="3" opacity=".38" stroke-linecap="round"/>
    <ellipse cx="145" cy="369" rx="8" ry="5" fill="#e9a585" opacity=".55"/>
    <path d="M140 430 C138 448 139 464 142 480" fill="none" stroke="#fff" stroke-width="2" opacity=".3" stroke-linecap="round"/>`;
  return `
  <g data-cat="top">${armL}${mirror(armL)}</g>
  <g data-cat="bottom">${legL}${mirror(legL)}</g>
  <g data-cat="top">
    <path d="M160 148 C146 148 130 156 118 164 C106 173 102 188 108 204 C112 216 122 226 133 234 C134 248 128 262 122 274 C118 284 120 294 126 302 L194 302 C200 294 202 284 198 274 C192 262 186 248 187 234 C198 226 208 216 212 204 C218 188 214 173 202 164 C190 156 174 148 160 148 Z" fill="url(#slg-skin)"/>
    <path d="M142 160 C150 166 170 166 178 160" fill="none" stroke="#e3a082" stroke-width="2" opacity=".55" stroke-linecap="round"/>
    <path d="M110 196 C114 214 124 226 136 236" fill="none" stroke="#fff" stroke-width="4" opacity=".28" stroke-linecap="round"/>
    <path d="M133 251 C127 264 122 278 122 292" fill="none" stroke="#e3a082" stroke-width="3" opacity=".35" stroke-linecap="round"/>
    <path d="M160 229 q-2.5 4 0 6" fill="none" stroke="#d18d6e" stroke-width="2" stroke-linecap="round"/>
  </g>
  <g data-cat="hair">
    <path d="M149 126 L149 154 C153 162 167 162 171 154 L171 126 Z" fill="url(#slg-skin)"/>
    <path d="M149 128 C153 140 167 140 171 128 L171 138 C166 147 154 147 149 138 Z" fill="#dc9878" opacity=".65"/>
    <g>
      <ellipse cx="123" cy="96" rx="7" ry="10" fill="#f2bd9d"/>
      <ellipse cx="197" cy="96" rx="7" ry="10" fill="#f2bd9d"/>
      <path d="M121 92 C118 96 118 100 122 104" fill="none" stroke="#d99a7a" stroke-width="1.8"/>
      <path d="M199 92 C202 96 202 100 198 104" fill="none" stroke="#d99a7a" stroke-width="1.8"/>
      <path d="M160 48 C183 48 198 64 198 88 C198 110 184 130 168 139 C164 141 156 141 152 139 C136 130 122 110 122 88 C122 64 137 48 160 48 Z" fill="url(#slg-skin)"/>
      <path d="M160 52 C144 52 132 64 128 82 C134 68 146 58 160 56 Z" fill="#fff" opacity=".35"/>
      <ellipse cx="137" cy="110" rx="8" ry="4.2" fill="#ff8fa3" opacity=".4"/>
      <ellipse cx="183" cy="110" rx="8" ry="4.2" fill="#ff8fa3" opacity=".4"/>
      <path d="M136 84 C142 80 150 80 155 83" fill="none" stroke="#6a3b56" stroke-width="2.3" stroke-linecap="round"/>
      <path d="M184 84 C178 80 170 80 165 83" fill="none" stroke="#6a3b56" stroke-width="2.3" stroke-linecap="round"/>
      ${eye(145)}${mirror(eye(145))}
      <path d="M160 104 C158.5 107 158.6 109 161 110" fill="none" stroke="#d38f70" stroke-width="2" stroke-linecap="round"/>
      <path d="M152 118 C155 114.5 158 115 160 116.6 C162 115 165 114.5 168 118 C165 124.5 155 124.5 152 118 Z" fill="#e75373"/>
      <ellipse cx="157" cy="119" rx="2.2" ry="1.2" fill="#fff" opacity=".65"/>
      ${star(186, 113, 4, '#ffe14d', 'opacity=".95"')}
    </g>
  </g>`;
}

/* ------------------------------ 发型 ------------------------------ */
function hairBack(i, c) {
  const m = MAIN(c);
  switch (i) {
    case 1:
      return `
      <path d="M160 34 C120 34 92 62 90 104 C88 140 74 182 66 226 C60 262 60 302 70 334 C82 344 98 334 106 308 C112 338 126 350 140 342 C136 310 132 278 134 246 L134 120 L186 120 L186 246 C188 278 184 310 180 342 C194 350 208 338 214 308 C222 334 238 344 250 334 C260 302 260 262 254 226 C246 182 232 140 230 104 C228 62 200 34 160 34 Z" fill="url(#slg-hair1)"/>
      <path d="M160 38 C130 38 106 58 100 90" fill="none" stroke="#ffffff" stroke-width="4" opacity=".65" stroke-linecap="round"/>
      <path d="M96 132 C84 174 74 210 68 250 C64 280 66 304 72 324" fill="none" stroke="#a9b6ee" stroke-width="4" opacity=".6" stroke-linecap="round"/>
      <path d="M224 132 C236 174 246 210 252 250 C256 280 254 304 248 324" fill="none" stroke="#a9b6ee" stroke-width="4" opacity=".6" stroke-linecap="round"/>
      <path d="M84 270 C82 292 84 312 92 328" fill="none" stroke="#ffffff" stroke-width="3" opacity=".55" stroke-linecap="round"/>
      <path d="M236 270 C238 292 236 312 228 328" fill="none" stroke="#ffffff" stroke-width="3" opacity=".55" stroke-linecap="round"/>`;
    case 2:
      return `
      <circle cx="104" cy="54" r="28" fill="url(#slg-hair2)"/>
      <circle cx="216" cy="54" r="28" fill="url(#slg-hair2)"/>
      <path d="M160 40 C122 40 98 64 98 102 C98 124 106 142 120 152 L200 152 C214 142 222 124 222 102 C222 64 198 40 160 40 Z" fill="url(#slg-hair2)"/>
      <path d="M160 46 C130 46 108 64 102 92 C110 72 132 58 160 58 C188 58 210 72 218 92 C212 64 190 46 160 46 Z" fill="#d9fff4" opacity=".4"/>
      <path d="M88 48 C94 36 112 34 120 44" fill="none" stroke="#e6fff8" stroke-width="3.6" opacity=".7" stroke-linecap="round"/>
      <path d="M200 44 C208 34 226 36 232 48" fill="none" stroke="#e6fff8" stroke-width="3.6" opacity=".7" stroke-linecap="round"/>
      <path d="M100 58 C104 50 112 46 120 48 C114 52 108 58 104 66" fill="none" stroke="#0f6b5c" stroke-width="2.2" opacity=".55" stroke-linecap="round"/>
      <path d="M220 58 C216 50 208 46 200 48 C206 52 212 58 216 66" fill="none" stroke="#0f6b5c" stroke-width="2.2" opacity=".55" stroke-linecap="round"/>
      <path d="M118 68 C108 58 94 60 96 72 C98 84 112 78 121 73 Z" fill="${m}"/>
      <path d="M202 68 C212 58 226 60 224 72 C222 84 208 78 199 73 Z" fill="${m}"/>
      <ellipse cx="121" cy="71" rx="6.5" ry="5.5" fill="${m}"/>
      <ellipse cx="199" cy="71" rx="6.5" ry="5.5" fill="${m}"/>
      <path d="M84 40 C76 32 70 34 68 40 C76 46 82 44 84 40 Z" fill="#9bf0a8"/>
      <path d="M236 40 C244 32 250 34 252 40 C244 46 238 44 236 40 Z" fill="#9bf0a8"/>
      <circle cx="104" cy="52" r="6" fill="#ffe14d"/><circle cx="104" cy="52" r="2.6" fill="#ff9e42"/>
      <circle cx="216" cy="52" r="6" fill="#ffe14d"/><circle cx="216" cy="52" r="2.6" fill="#ff9e42"/>`;
    case 3:
      return `
      <path d="M160 38 C126 38 100 62 98 98 C98 114 104 128 112 136 L208 136 C216 128 222 114 222 98 C220 62 194 38 160 38 Z" fill="url(#slg-hair3)"/>
      <path d="M180 44 C210 16 254 24 268 62 C282 102 270 150 240 180 C246 148 244 114 230 88 C216 62 196 54 176 58 Z" fill="url(#slg-hair3)"/>
      <path d="M192 46 C224 34 252 52 256 88 C260 116 250 144 232 164 C238 136 236 104 220 80 C210 66 200 56 188 52 Z" fill="#8fe9ff" opacity=".5"/>
      <path d="M206 34 C232 34 254 50 264 76" fill="none" stroke="#e6fdff" stroke-width="3.6" opacity=".7" stroke-linecap="round"/>
      <path d="M226 96 C240 112 244 134 238 156" fill="none" stroke="#1f5bd6" stroke-width="3" opacity=".5" stroke-linecap="round"/>
      <path d="M160 42 C132 42 108 62 102 94 C112 70 134 56 160 56 C186 56 208 70 218 94 C212 62 188 42 160 42 Z" fill="#e8fdff" opacity=".35"/>
      <ellipse cx="188" cy="46" rx="11" ry="8" fill="url(#slg-gold)" transform="rotate(-24 188 46)"/>
      <circle cx="188" cy="46" r="4.2" fill="${m}"/>`;
    case 4:
      return `
      <g fill="url(#slg-hair4)">
        <circle cx="160" cy="52" r="46"/>
        <circle cx="112" cy="82" r="40"/>
        <circle cx="208" cy="82" r="40"/>
        <circle cx="104" cy="128" r="34"/>
        <circle cx="216" cy="128" r="34"/>
        <circle cx="88" cy="84" r="21"/>
        <circle cx="232" cy="84" r="21"/>
        <circle cx="130" cy="38" r="26"/>
        <circle cx="190" cy="38" r="26"/>
      </g>
      <g fill="none" stroke-linecap="round">
        <path d="M128 46 C140 32 162 28 180 36" stroke="#fff0c0" stroke-width="4" opacity=".65"/>
        <path d="M84 72 C92 60 106 58 118 64" stroke="#fff0c0" stroke-width="3.4" opacity=".6"/>
        <path d="M202 64 C214 58 228 60 236 72" stroke="#fff0c0" stroke-width="3.4" opacity=".6"/>
        <path d="M84 122 C88 112 98 108 108 110" stroke="#a63c1c" stroke-width="3" opacity=".45"/>
        <path d="M212 110 C222 108 232 112 236 122" stroke="#a63c1c" stroke-width="3" opacity=".45"/>
        <path d="M144 30 C152 24 168 24 176 30" stroke="#a63c1c" stroke-width="3" opacity=".4"/>
      </g>
      ${star(90, 100, 5, '#ffe14d')}${star(232, 128, 4.5, '#ffe14d')}${spark(234, 62, 6, '#fff')}`;
    case 5:
      return `
      <path d="M160 36 C122 36 96 62 96 100 C95 128 88 152 74 178 L102 170 L92 202 L120 184 L118 216 L140 190 L160 210 L180 190 L202 216 L200 184 L228 202 L218 170 L246 178 C232 152 225 128 224 100 C224 62 198 36 160 36 Z" fill="url(#slg-hair5)"/>
      <path d="M102 170 L92 202 L120 184 L118 216 L140 190 L132 168 Z" fill="url(#slg-tip)" opacity=".95"/>
      <path d="M218 170 L228 202 L200 184 L202 216 L180 190 L188 168 Z" fill="url(#slg-tip)" opacity=".95"/>
      <path d="M140 190 L160 210 L180 190 L170 170 L150 170 Z" fill="url(#slg-tip)" opacity=".72"/>
      <path d="M160 42 C136 42 114 58 104 86" fill="none" stroke="#a48dff" stroke-width="3.6" opacity=".45" stroke-linecap="round"/>
      <path d="M104 108 C98 130 90 150 80 166" fill="none" stroke="#8a74e8" stroke-width="3" opacity=".55" stroke-linecap="round"/>
      <path d="M216 108 C222 130 230 150 240 166" fill="none" stroke="#8a74e8" stroke-width="3" opacity=".55" stroke-linecap="round"/>`;
    case 6: // 星光麻花辫（Season 2 新）：长直发 + 双辫与星饰
      return `<g>${hairBack(1, c)}<g fill="none" stroke-linecap="round"><path d="M96 150 C84 214 78 286 90 350" stroke="url(#slg-gold)" stroke-width="9" opacity=".92"/><path d="M224 150 C236 214 242 286 230 350" stroke="url(#slg-gold)" stroke-width="9" opacity=".92"/><path d="M96 150 C84 214 78 286 90 350" stroke="${m}" stroke-width="3" opacity=".8" stroke-dasharray="7 9"/><path d="M224 150 C236 214 242 286 230 350" stroke="${m}" stroke-width="3" opacity=".8" stroke-dasharray="7 9"/></g>${star(90, 356, 9, '#ffe14d')}${star(230, 356, 9, '#ffe14d')}${spark(80, 260, 5, '#fff')}${spark(240, 260, 5, '#fff')}</g>`;
    case 7: // 像素短发（Season 2 新）：波波头 + 像素发夹
      return `<g>${hairBack(0, c)}<g><rect x="90" y="70" width="16" height="16" rx="3" fill="#3ee6ff"/><rect x="110" y="56" width="11" height="11" rx="2" fill="#ffe14d"/><rect x="74" y="94" width="10" height="10" rx="2" fill="#ff7eb6"/><rect x="214" y="66" width="15" height="15" rx="3" fill="#3ee6ff"/><rect x="200" y="52" width="10" height="10" rx="2" fill="#ffe14d"/></g></g>`;
    default:
      return `
      <path d="M160 36 C202 36 226 64 226 104 C226 136 218 160 208 174 C200 184 188 178 184 164 C180 150 176 142 160 142 C144 142 140 150 136 164 C132 178 120 184 112 174 C102 160 94 136 94 104 C94 64 118 36 160 36 Z" fill="url(#slg-hair0)"/>
      <path d="M160 42 C192 42 212 60 219 88 C208 68 186 56 160 56 C134 56 112 68 101 88 C108 60 128 42 160 42 Z" fill="#ffd4e6" opacity=".55"/>
      <path d="M100 120 C98 140 102 156 110 168" fill="none" stroke="#ffd4e6" stroke-width="3" opacity=".45" stroke-linecap="round"/>
      <path d="M220 120 C222 140 218 156 210 168" fill="none" stroke="#ffd4e6" stroke-width="3" opacity=".45" stroke-linecap="round"/>`;
  }
}

function hairFront(i, c) {
  const m = MAIN(c);
  switch (i) {
    case 1:
      return `
      <path d="M157 40 C136 42 122 58 116 86 C127 72 140 62 154 58 C152 76 146 92 136 104 C128 112 122 118 120 128 C132 126 146 116 154 100 C160 88 160 70 157 40 Z" fill="url(#slg-hair1)"/>
      ${mirror(`<path d="M157 40 C136 42 122 58 116 86 C127 72 140 62 154 58 C152 76 146 92 136 104 C128 112 122 118 120 128 C132 126 146 116 154 100 C160 88 160 70 157 40 Z" fill="url(#slg-hair1)"/>`)}
      <path d="M110 92 C102 140 102 194 112 240 C114 250 124 250 126 240 C118 196 120 146 130 108 Z" fill="url(#slg-hair1)"/>
      ${mirror('<path d="M110 92 C102 140 102 194 112 240 C114 250 124 250 126 240 C118 196 120 146 130 108 Z" fill="url(#slg-hair1)"/>')}
      <path d="M136 56 C146 48 160 44 172 46" fill="none" stroke="#ffffff" stroke-width="3.6" opacity=".8" stroke-linecap="round"/>
      <path d="M108 118 C104 152 106 188 114 218" fill="none" stroke="#ffffff" stroke-width="2.6" opacity=".55" stroke-linecap="round"/>
      <path d="M212 118 C216 152 214 188 206 218" fill="none" stroke="#ffffff" stroke-width="2.6" opacity=".55" stroke-linecap="round"/>
      ${spark(206, 140, 8, '#fff')}${spark(114, 168, 5, '#bfe0ff')}`;
    case 2:
      return `
      <path d="M122 88 C126 60 146 42 170 42 C192 44 206 64 208 86 C200 80 192 76 184 72 C178 80 170 84 162 84 C152 84 142 82 136 76 C132 82 128 86 122 88 Z" fill="url(#slg-hair2)"/>
      <path d="M122 82 C116 100 116 122 124 142 C128 148 136 146 138 138 C132 122 132 100 136 84 Z" fill="url(#slg-hair2)"/>
      ${mirror('<path d="M122 82 C116 100 116 122 124 142 C128 148 136 146 138 138 C132 122 132 100 136 84 Z" fill="url(#slg-hair2)"/>')}
      <path d="M134 58 C148 48 164 44 180 48" fill="none" stroke="#e6fff8" stroke-width="3.4" opacity=".75" stroke-linecap="round"/>`;
    case 3:
      return `
      <path d="M122 90 C126 58 148 42 170 42 C192 44 206 62 208 88 C196 76 184 68 170 64 C170 78 163 90 150 96 C140 100 128 99 122 92 Z" fill="url(#slg-hair3)"/>
      <path d="M122 84 C116 104 116 128 122 150 C126 156 134 154 136 146 C130 126 130 104 136 86 Z" fill="url(#slg-hair3)"/>
      <path d="M134 56 C146 46 162 42 180 46" fill="none" stroke="#e8fdff" stroke-width="3.4" opacity=".75" stroke-linecap="round"/>
      ${star(197, 66, 8.5, '#ffe14d')}${star(197, 66, 3.5, '#ff5c8a')}
      ${spark(114, 112, 5, '#fff')}`;
    case 4:
      return `
      <g fill="url(#slg-hair4)">
        <circle cx="136" cy="66" r="18"/><circle cx="160" cy="58" r="20"/><circle cx="184" cy="66" r="18"/>
        <circle cx="120" cy="94" r="12"/><circle cx="200" cy="94" r="12"/>
      </g>
      <g fill="none" stroke-linecap="round" stroke="#fff0c0" stroke-width="2.6" opacity=".6">
        <path d="M126 62 C132 54 144 52 152 56"/><path d="M150 50 C160 44 172 46 180 54"/><path d="M180 62 C188 58 194 62 196 68"/>
      </g>
      ${star(126, 78, 5, '#ffe14d')}${spark(198, 84, 5, '#fff')}`;
    case 5:
      return `
      <path d="M122 96 C122 62 146 40 170 40 C194 42 208 62 208 92 C202 82 196 76 190 70 L192 88 L178 70 L180 96 L164 74 L160 92 L148 72 L142 96 L132 72 L126 96 Z" fill="url(#slg-hair5)"/>
      <path d="M122 82 C114 112 112 146 122 180 C126 188 136 186 138 176 C130 148 130 112 136 84 Z" fill="url(#slg-hair5)"/>
      ${mirror('<path d="M122 82 C114 112 112 146 122 180 C126 188 136 186 138 176 C130 148 130 112 136 84 Z" fill="url(#slg-hair5)"/>')}
      <path d="M116 164 C114 174 116 182 122 186" fill="none" stroke="url(#slg-tip)" stroke-width="7" stroke-linecap="round" opacity=".95"/>
      <path d="M204 164 C206 174 204 182 198 186" fill="none" stroke="url(#slg-tip)" stroke-width="7" stroke-linecap="round" opacity=".95"/>
      <path d="M172 48 C184 54 192 64 196 78" fill="none" stroke="#ff6fb5" stroke-width="3.4" opacity=".85" stroke-linecap="round"/>
      <path d="M148 50 C140 54 134 60 130 68" fill="none" stroke="#8a74e8" stroke-width="2.6" opacity=".7" stroke-linecap="round"/>
      ${spark(204, 108, 6, '#ff9ccf')}`;
    case 6: // 星光麻花辫（前发）：斜刘海 + 星形发卡
      return `<g>${hairFront(1, c)}<path d="M120 82 C130 96 150 104 170 102" fill="none" stroke="url(#slg-gold)" stroke-width="4" stroke-linecap="round" opacity=".9"/>${star(128, 54, 10, '#ffe14d')}${star(128, 54, 4.6, m)}${spark(206, 118, 6, '#fff')}</g>`;
    case 7: // 像素短发（前发）：齐刘海 + 像素方块
      return `<g>${hairFront(0, c)}<g><rect x="126" y="66" width="14" height="14" rx="3" fill="#3ee6ff"/><rect x="144" y="58" width="10" height="10" rx="2" fill="#ffe14d"/><rect x="180" y="64" width="13" height="13" rx="3" fill="#ff7eb6"/><rect x="198" y="80" width="9" height="9" rx="2" fill="#3ee6ff"/></g></g>`;
    default:
      return `
      <path d="M122 88 C126 58 148 40 170 40 C192 42 206 62 208 88 C200 78 192 70 184 64 C178 78 166 86 152 86 C142 86 134 82 128 76 Z" fill="url(#slg-hair0)"/>
      <path d="M124 82 C116 102 116 128 124 150 C128 156 138 154 140 146 C134 126 134 102 138 82 Z" fill="url(#slg-hair0)"/>
      <path d="M196 82 C204 102 204 128 196 150 C192 156 182 154 180 146 C186 126 186 102 182 82 Z" fill="url(#slg-hair0)"/>
      <path d="M142 56 C152 48 168 44 182 48" fill="none" stroke="#ffd9ea" stroke-width="3.4" opacity=".75" stroke-linecap="round"/>
      ${star(130, 74, 7.5, '#ffe14d')}${star(130, 74, 3.2, m)}`;
  }
}

/* ------------------------------ 上装 ------------------------------ */
function topArt(i, c) {
  const m = MAIN(c);
  switch (i) {
    case 0: // 霓虹短夹克
      return `
      <g>
        <path d="M120 188 C138 198 182 198 200 188 L192 226 C176 234 144 234 128 226 Z" fill="${m}"/>
        <path d="M120 188 C138 198 182 198 200 188 L198 194 C180 203 140 203 122 194 Z" fill="#fff" opacity=".35"/>
        <path d="M128 176 L134 190 M192 176 L186 190" stroke="#241544" stroke-width="5" stroke-linecap="round"/>
        <g fill="none" stroke-linecap="round">
          <path d="M108 176 C96 196 90 226 88 258 C86 284 86 306 86 326" stroke="url(#slg-dark)" stroke-width="25"/>
          <path d="M112 180 C102 200 96 228 94 256 C92 282 92 306 92 326" stroke="#43f6ff" stroke-width="2" opacity=".85"/>
        </g>
        ${mirror(`<g fill="none" stroke-linecap="round">
          <path d="M108 176 C96 196 90 226 88 258 C86 284 86 306 86 326" stroke="url(#slg-dark)" stroke-width="25"/>
          <path d="M112 180 C102 200 96 228 94 256 C92 282 92 306 92 326" stroke="#43f6ff" stroke-width="2" opacity=".85"/>
        </g>`)}
        <rect x="74" y="318" width="24" height="15" rx="6" fill="${m}" stroke="#fff" stroke-opacity=".3"/>
        <rect x="222" y="318" width="24" height="15" rx="6" fill="${m}" stroke="#fff" stroke-opacity=".3"/>
        <path d="M126 160 L110 172 C102 185 100 205 104 228 L116 238 L140 230 L140 186 C140 175 134 166 126 160 Z" fill="url(#slg-dark)"/>
        <path d="M194 160 L210 172 C218 185 220 205 216 228 L204 238 L180 230 L180 186 C180 175 186 166 194 160 Z" fill="url(#slg-dark)"/>
        <path d="M140 184 L140 230" stroke="#43f6ff" stroke-width="2.4" fill="none" opacity=".95"/>
        <path d="M180 184 L180 230" stroke="#43f6ff" stroke-width="2.4" fill="none" opacity=".95"/>
        <path d="M104 228 L116 238 L140 230 L140 224 L118 232 L108 224 Z" fill="${m}"/>
        <path d="M216 228 L204 238 L180 230 L180 224 L202 232 L212 224 Z" fill="${m}"/>
        <path d="M126 160 L136 152 L147 164 L141 178 Z" fill="#2c1c58"/>
        <path d="M194 160 L184 152 L173 164 L179 178 Z" fill="#2c1c58"/>
        <path d="M137 172 L145 167" stroke="${m}" stroke-width="3" stroke-linecap="round"/>
        <path d="M183 172 L175 167" stroke="${m}" stroke-width="3" stroke-linecap="round"/>
        <path d="M114 214 L128 207" stroke="#43f6ff" stroke-width="2" stroke-linecap="round"/>
        <path d="M114 214 L116 222" stroke="#ffe14d" stroke-width="2.4" stroke-linecap="round"/>
        <rect x="146" y="196" width="16" height="13" rx="3" fill="#43f6ff" opacity=".92"/>
        ${star(154, 202.5, 4.6, '#1b1038')}
        <path d="M112 170 C108 184 107 198 108 212" stroke="#fff" stroke-width="2" opacity=".22" fill="none" stroke-linecap="round"/>
        <path d="M208 170 C212 184 213 198 212 212" stroke="#fff" stroke-width="2" opacity=".22" fill="none" stroke-linecap="round"/>
      </g>`;
    case 1: // 月晕露肩针织
      return `
      <g>
        <g fill="none" stroke-linecap="round">
          <path d="M106 192 C96 192 88 200 85 218 C81 242 82 272 84 296 C85 312 84 322 84 328" stroke="url(#slg-cream)" stroke-width="24"/>
          <path d="M89 204 C94 194 102 190 112 190" stroke="#fff" stroke-width="3" opacity=".7"/>
        </g>
        ${mirror(`<g fill="none" stroke-linecap="round">
          <path d="M106 192 C96 192 88 200 85 218 C81 242 82 272 84 296 C85 312 84 322 84 328" stroke="url(#slg-cream)" stroke-width="24"/>
          <path d="M89 204 C94 194 102 190 112 190" stroke="#fff" stroke-width="3" opacity=".7"/>
        </g>`)}
        <g fill="${m}" opacity=".9">
          <path d="M70 224 L102 224 L102 232 L70 232 Z"/>
          <path d="M70 238 L102 238 L102 246 L70 246 Z"/>
          <path d="M218 224 L250 224 L250 232 L218 232 Z"/>
          <path d="M218 238 L250 238 L250 246 L218 246 Z"/>
        </g>
        <g fill="url(#slg-cream)">
          <ellipse cx="102" cy="190" rx="21" ry="17" transform="rotate(-16 102 190)"/>
          <ellipse cx="218" cy="190" rx="21" ry="17" transform="rotate(16 218 190)"/>
        </g>
        <path d="M110 192 C122 180 140 184 160 196 C180 184 198 180 210 192 C218 204 218 222 212 238 C208 250 206 260 204 270 L116 270 C114 260 112 250 108 238 C102 222 102 204 110 192 Z" fill="url(#slg-cream)"/>
        <path d="M106 234 C126 242 194 242 214 234 L212 246 C194 254 126 254 108 246 Z" fill="${m}" opacity=".9"/>
        <path d="M204 270 L116 270 L114 262 L206 262 Z" fill="${m}" opacity=".92"/>
        <path d="M110 192 C122 180 140 184 160 196 C180 184 198 180 210 192" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".8"/>
        <path d="M110 192 C122 180 140 184 160 196 C180 184 198 180 210 192" fill="none" stroke="${m}" stroke-width="2" stroke-linecap="round" opacity=".65"/>
        <g fill="none" stroke="#fff" stroke-width="2.4" opacity=".6" stroke-linecap="round">
          <path d="M128 204 C126 214 125 222 124 230"/><path d="M146 198 C144 210 146 220 148 228"/>
          <path d="M184 200 C186 212 186 220 186 228"/><path d="M198 206 C198 216 198 224 196 232"/>
        </g>
        <g stroke="#a98fb8" stroke-width="1.6" opacity=".55">
          <path d="M122 265 L122 270"/><path d="M134 264 L134 270"/><path d="M146 264 L146 270"/><path d="M158 264 L158 270"/><path d="M170 264 L170 270"/><path d="M182 264 L182 270"/><path d="M194 265 L194 270"/>
        </g>
        <g fill="${m}" opacity=".95">
          <path d="M180 210 C188 206 194 210 194 216 C188 220 180 217 180 210 Z"/>
        </g>
        <path d="M186 212 A8 8 0 1 0 191 223 A6 6 0 1 1 186 212 Z" fill="#fff" opacity=".92"/>
        ${star(166, 208, 4, '#fff', 'opacity=".9"')}
        <rect x="72" y="320" width="25" height="15" rx="6" fill="${m}"/>
        <rect x="223" y="320" width="25" height="15" rx="6" fill="${m}"/>
      </g>`;
    case 2: // 糖纸泡泡上衣
      return `
      <g>
        <g fill="${m}">
          <ellipse cx="101" cy="188" rx="23" ry="21" transform="rotate(-20 101 188)"/>
          <ellipse cx="219" cy="188" rx="23" ry="21" transform="rotate(20 219 188)"/>
        </g>
        <g fill="none" stroke="#fff" stroke-width="2.6" opacity=".45" stroke-linecap="round">
          <path d="M86 188 C86 178 94 170 104 168"/><path d="M234 188 C234 178 226 170 216 168"/>
          <path d="M96 206 C100 210 108 210 112 206"/><path d="M224 206 C220 210 212 210 208 206"/>
        </g>
        <g fill="none" stroke="${DARK(c)}" stroke-width="2" opacity=".5" stroke-linecap="round">
          <path d="M84 196 C88 202 94 204 100 204"/><path d="M236 196 C232 202 226 204 220 204"/>
        </g>
        <path d="M130 180 C132 188 136 194 142 198 C150 202 170 202 178 198 C184 194 188 188 190 180 C200 190 206 208 204 224 C202 232 196 240 188 244 L132 244 C124 240 118 232 116 224 C114 208 122 190 130 180 Z" fill="${m}"/>
        <path d="M128 202 C138 210 150 212 160 212 C170 212 182 210 192 202" stroke="#fff" stroke-width="3.4" opacity=".4" fill="none" stroke-linecap="round"/>
        <path d="M130 180 C132 188 136 194 142 198 C150 202 170 202 178 198 C184 194 188 188 190 180" fill="none" stroke="${LIGHT(c)}" stroke-width="4" opacity=".9" stroke-linecap="round"/>
        <path d="M132 180 C128 170 124 166 122 164" stroke="${DARK(c)}" stroke-width="4" fill="none" stroke-linecap="round"/>
        <path d="M188 180 C192 170 196 166 198 164" stroke="${DARK(c)}" stroke-width="4" fill="none" stroke-linecap="round"/>
        <path d="M132 244 C138 252 146 252 152 246 C158 254 168 254 174 246 C180 252 188 250 190 244 Z" fill="${LIGHT(c)}"/>
        <g transform="translate(160 208)">
          <path d="M0 0 C-16 -14 -34 -12 -34 2 C-34 15 -14 14 0 2 Z" fill="${SOFT(c)}" stroke="${DARK(c)}" stroke-width="1.6"/>
          <path d="M0 0 C16 -14 34 -12 34 2 C34 15 14 14 0 2 Z" fill="${SOFT(c)}" stroke="${DARK(c)}" stroke-width="1.6"/>
          <path d="M-4 3 C-14 12 -22 20 -26 30 L-18 28 C-12 20 -6 12 0 6 Z" fill="${m}"/>
          <path d="M4 3 C14 12 22 20 26 30 L18 28 C12 20 6 12 0 6 Z" fill="${m}"/>
          <circle cx="0" cy="1" r="7.5" fill="${m}" stroke="${DARK(c)}" stroke-width="1.6"/>
          <circle cx="-2.4" cy="-2" r="2.2" fill="#fff" opacity=".75"/>
          <path d="M-24 0 C-18 -3 -12 0 -8 2" fill="none" stroke="#fff" stroke-width="2" opacity=".45" stroke-linecap="round"/>
          <path d="M24 0 C18 -3 12 0 8 2" fill="none" stroke="#fff" stroke-width="2" opacity=".45" stroke-linecap="round"/>
        </g>
        ${spark(126, 220, 5, '#fff', 'opacity=".9"')}${spark(196, 190, 6, '#fff', 'opacity=".8"')}${star(184, 230, 4.5, '#ffe14d')}
      </g>`;
    case 3: // 云朵西装外套
      return `
      <g>
        <path d="M138 182 L160 202 L182 182 L178 250 L142 250 Z" fill="${SOFT(c)}"/>
        <path d="M140 182 L160 200 L180 182" fill="none" stroke="${m}" stroke-width="3" stroke-linecap="round"/>
        <g fill="none" stroke-linecap="round">
          <path d="M106 176 C94 196 88 226 86 258 C85 284 85 306 86 326" stroke="url(#slg-cream)" stroke-width="26"/>
          <path d="M112 180 C102 200 96 228 94 256 C92 282 92 304 92 324" stroke="#fff" stroke-width="2.4" opacity=".7"/>
        </g>
        ${mirror(`<g fill="none" stroke-linecap="round">
          <path d="M106 176 C94 196 88 226 86 258 C85 284 85 306 86 326" stroke="url(#slg-cream)" stroke-width="26"/>
          <path d="M112 180 C102 200 96 228 94 256 C92 282 92 304 92 324" stroke="#fff" stroke-width="2.4" opacity=".7"/>
        </g>`)}
        <rect x="73" y="319" width="26" height="15" rx="6" fill="${m}"/>
        <rect x="221" y="319" width="26" height="15" rx="6" fill="${m}"/>
        <path d="M124 158 L106 172 C100 190 99 216 104 242 C106 258 108 270 110 282 L158 290 L158 268 L146 248 L144 214 L138 180 Z" fill="url(#slg-cream)"/>
        <path d="M196 158 L214 172 C220 190 221 216 216 242 C214 258 212 270 210 282 L162 290 L162 268 L174 248 L176 214 L182 180 Z" fill="url(#slg-cream)"/>
        <path d="M136 162 L120 176 L136 208 L152 204 L146 182 Z" fill="${m}"/>
        <path d="M184 162 L200 176 L184 208 L168 204 L174 182 Z" fill="${m}"/>
        <path d="M136 162 L146 182 L152 204" fill="none" stroke="#fff" stroke-width="2" opacity=".5"/>
        <path d="M184 162 L174 182 L168 204" fill="none" stroke="#fff" stroke-width="2" opacity=".5"/>
        <path d="M112 170 C108 184 108 200 112 214" fill="none" stroke="#fff" stroke-width="2.4" opacity=".7" stroke-linecap="round"/>
        <path d="M208 170 C212 184 212 200 208 214" fill="none" stroke="#fff" stroke-width="2.4" opacity=".7" stroke-linecap="round"/>
        <path d="M110 256 L138 260 L136 270 L108 266 Z" fill="${m}" opacity=".92"/>
        <path d="M210 256 L182 260 L184 270 L212 266 Z" fill="${m}" opacity=".92"/>
        <circle cx="160" cy="242" r="5" fill="url(#slg-gold)"/><circle cx="160" cy="272" r="4.4" fill="url(#slg-gold)"/>
        <path d="M158 292 L162 292 L161 300 L159 300 Z" fill="${m}" opacity=".7"/>
        <path d="M126 250 L126 284" stroke="#c7b1c6" stroke-width="1.6" opacity=".6" fill="none"/>
        <path d="M194 250 L194 284" stroke="#c7b1c6" stroke-width="1.6" opacity=".6" fill="none"/>
        ${spark(204, 186, 5, '#ffe14d')}
      </g>`;
    case 4: // 复古波普卫衣
      return `
      <g>
        <path d="M128 158 C134 146 186 146 192 158 C198 170 192 184 180 190 C170 184 150 184 140 190 C128 184 122 170 128 158 Z" fill="${DARK(c)}"/>
        <path d="M136 160 C144 154 176 154 184 160" fill="none" stroke="${LIGHT(c)}" stroke-width="3" opacity=".55" stroke-linecap="round"/>
        <g fill="none" stroke-linecap="round">
          <path d="M107 178 C95 198 89 228 87 260 C86 286 86 308 86 328" stroke="${m}" stroke-width="27"/>
          <path d="M90 200 C96 186 106 178 118 176" stroke="#fff" stroke-width="2.6" opacity=".4"/>
        </g>
        ${mirror(`<g fill="none" stroke-linecap="round">
          <path d="M107 178 C95 198 89 228 87 260 C86 286 86 308 86 328" stroke="${m}" stroke-width="27"/>
          <path d="M90 200 C96 186 106 178 118 176" stroke="#fff" stroke-width="2.6" opacity=".4"/>
        </g>`)}
        <g fill="#ffe14d">
          <path d="M72 286 L102 290 L100 300 L70 296 Z"/><path d="M218 286 L248 290 L250 300 L220 296 Z"/>
        </g>
        <g fill="#241544" opacity=".55">
          <path d="M72 291 L102 295 L101.5 297.4 L71.5 293.4 Z"/><path d="M218 291 L248 295 L248.5 297.4 L218.5 293.4 Z"/>
        </g>
        <rect x="73" y="319" width="26" height="15" rx="6" fill="#ffe14d"/>
        <rect x="221" y="319" width="26" height="15" rx="6" fill="#ffe14d"/>
        <path d="M112 180 C128 172 192 172 208 180 C216 196 218 222 214 246 C212 260 210 270 208 282 L112 282 C110 270 108 260 106 246 C102 222 104 196 112 180 Z" fill="${m}"/>
        <path d="M108 214 C130 222 190 222 212 214 L214 238 C190 246 130 246 106 238 Z" fill="#ffe14d"/>
        <path d="M108 220 C130 228 190 228 212 220 L213 224 C190 232 130 232 107 224 Z" fill="#241544" opacity=".7"/>
        <path d="M108 232 C130 240 190 240 212 232 L213 236 C190 244 130 244 107 236 Z" fill="#241544" opacity=".7"/>
        <path d="M112 272 L208 272 L208 282 L112 282 Z" fill="${DARK(c)}" opacity=".85"/>
        <g stroke="${LIGHT(c)}" stroke-width="1.6" opacity=".45">
          <path d="M120 274 L120 281"/><path d="M130 274 L130 281"/><path d="M140 274 L140 281"/><path d="M150 274 L150 281"/><path d="M160 274 L160 281"/><path d="M170 274 L170 281"/><path d="M180 274 L180 281"/><path d="M190 274 L190 281"/><path d="M200 274 L200 281"/>
        </g>
        <path d="M151 186 C148 198 146 208 147 216" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/>
        <path d="M169 186 C172 198 174 208 173 216" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/>
        <circle cx="147" cy="218" r="3" fill="#ffe14d"/><circle cx="173" cy="218" r="3" fill="#ffe14d"/>
        <path d="M126 250 C142 244 178 244 194 250 L190 270 C176 274 144 274 130 270 Z" fill="${DARK(c)}" opacity=".38"/>
        <path d="M126 250 C142 244 178 244 194 250 L190 270 C176 274 144 274 130 270 Z" fill="none" stroke="${LIGHT(c)}" stroke-width="2" opacity=".55"/>
        <g transform="translate(160 200) rotate(-3)">
          <rect x="-21" y="-10" width="42" height="20" rx="6" fill="#fff" opacity=".94"/>
          <text x="0" y="5.2" text-anchor="middle" font-family="'Bahnschrift','Arial Black',sans-serif" font-weight="900" font-size="13.5" fill="#ff3d8f" letter-spacing=".5">POP!</text>
        </g>
        ${star(122, 206, 5, '#fff', 'opacity=".9"')}${star(198, 200, 4, '#fff', 'opacity=".8"')}
      </g>`;
    case 6: // 极光针织开衫（Season 2 新）：月晕针织 + 极光滚边
      return `<g>${topArt(1, c)}<g fill="none" stroke-linecap="round"><path d="M126 180 C112 212 110 250 120 286" stroke="#7ef0c8" stroke-width="5" opacity=".85"/><path d="M194 180 C208 212 210 250 200 286" stroke="#b79cff" stroke-width="5" opacity=".85"/><path d="M132 198 C144 188 178 188 188 198" stroke="#fff" stroke-width="2.6" opacity=".8"/></g><g>${star(146, 216, 5.5, '#7ef0c8')}${star(176, 242, 4.5, '#b79cff')}${star(160, 270, 4, '#fff')}</g></g>`;
    case 7: // 复古棒球夹克（Season 2 新）：波普卫衣 + 学院风拼色
      return `<g>${topArt(4, c)}<g><path d="M124 190 C140 200 180 200 196 190 L194 208 C178 216 142 216 126 208 Z" fill="#f7f4e8" opacity=".92"/><rect x="149" y="216" width="22" height="22" rx="5" fill="#f7f4e8"/><text x="160" y="232" text-anchor="middle" font-family="${FONT_DISPLAY}" font-weight="900" font-size="13" fill="#c9412e">07</text><rect x="82" y="300" width="24" height="9" rx="4.5" fill="#f7f4e8"/><rect x="214" y="300" width="24" height="9" rx="4.5" fill="#f7f4e8"/></g></g>`;
    default: // 夜航束带背心
      return `
      <g>
        <path d="M146 158 C152 166 168 166 174 158" stroke="#2a1a52" stroke-width="10" stroke-linecap="round" fill="none"/>
        <path d="M146 158 C152 166 168 166 174 158" stroke="${LIGHT(c)}" stroke-width="2.4" stroke-linecap="round" fill="none" opacity=".9"/>
        <path d="M132 178 L140 172 C144 188 150 196 160 196 C170 196 176 188 180 172 L188 178 C198 192 204 214 202 234 C200 246 196 254 190 260 L130 260 C124 254 120 246 118 234 C116 214 122 192 132 178 Z" fill="url(#slg-dark)"/>
        <path d="M120 196 C116 214 116 234 122 248 C126 254 130 258 134 258 L142 258 C135 240 133 218 137 188 Z" fill="${m}"/>
        ${mirror(`<path d="M120 196 C116 214 116 234 122 248 C126 254 130 258 134 258 L142 258 C135 240 133 218 137 188 Z" fill="${m}"/>`)}
        <path d="M138 190 C134 212 134 236 140 256" fill="none" stroke="${LIGHT(c)}" stroke-width="1.8" opacity=".85"/>
        ${mirror('<path d="M138 190 C134 212 134 236 140 256" fill="none" stroke="' + LIGHT(c) + '" stroke-width="1.8" opacity=".85"/>')}
        <path d="M136 216 L184 216" stroke="${m}" stroke-width="6" opacity=".95"/>
        <rect x="146" y="208" width="12" height="16" rx="3" fill="#fff" opacity=".88"/>
        <rect x="162" y="208" width="12" height="16" rx="3" fill="#fff" opacity=".88"/>
        <rect x="150" y="212" width="4" height="8" rx="1" fill="${DARK(c)}"/>
        <rect x="166" y="212" width="4" height="8" rx="1" fill="${DARK(c)}"/>
        <path d="M132 238 L188 238" stroke="#0f0822" stroke-width="9"/>
        <path d="M132 238 L188 238" stroke="${m}" stroke-width="3" stroke-dasharray="1 7" opacity=".9"/>
        <rect x="151" y="231" width="18" height="14" rx="3.5" fill="${m}" stroke="#fff" stroke-opacity=".45"/>
        <rect x="156" y="235" width="8" height="6" rx="1.5" fill="#0f0822" opacity=".6"/>
        <path d="M140 178 C144 194 150 202 160 202 C170 202 176 194 180 178" fill="none" stroke="${m}" stroke-width="2.2" opacity=".8"/>
        <path d="M126 210 L132 204 M194 210 L188 204" stroke="${LIGHT(c)}" stroke-width="2.4" stroke-linecap="round"/>
        ${star(160, 192, 4.5, LIGHT(c))}
        <path d="M126 186 C122 196 121 206 122 216" fill="none" stroke="#fff" stroke-width="2" opacity=".22" stroke-linecap="round"/>
      </g>`;
  }
}

/* ------------------------------ 下装 ------------------------------ */
function bottomArt(i, c) {
  const m = MAIN(c);
  switch (i) {
    case 0: // 奶油百褶短裙
      return `
      <g>
        <path d="M132 246 L188 246 L216 304 C200 312 180 312 160 306 C140 312 120 312 104 304 Z" fill="url(#slg-cream)"/>
        <g fill="none" stroke="#b9a3b6" stroke-width="1.7" opacity=".7">
          <path d="M136 249 L126 302"/><path d="M148 249 L145 304"/><path d="M160 249 L160 306"/><path d="M172 249 L175 304"/><path d="M184 249 L194 302"/><path d="M127 249 L110 298"/><path d="M193 249 L210 298"/>
        </g>
        <g fill="none" stroke="#fff" stroke-width="2.6" opacity=".75" stroke-linecap="round">
          <path d="M140 254 L132 294"/><path d="M164 254 L165 300"/><path d="M186 254 L198 294"/>
        </g>
        <path d="M104 304 C120 312 140 312 160 306 C180 312 200 312 216 304 L214 295 C200 302 180 302 160 296 C140 302 120 302 106 295 Z" fill="${m}"/>
        <path d="M104 304 C120 312 140 312 160 306 C180 312 200 312 216 304" fill="none" stroke="${LIGHT(c)}" stroke-width="2" opacity=".8"/>
        <path d="M132 236 L188 236 L188 248 L132 248 Z" fill="${m}"/>
        <path d="M132 238.5 L188 238.5" stroke="#fff" stroke-width="2" opacity=".45"/>
        <circle cx="160" cy="242" r="4" fill="#fff" opacity=".9"/>
        <g transform="translate(136 240)">
          <path d="M0 0 C-9 -8 -19 -6 -17 2 C-15 9 -6 6 0 2 Z" fill="${SOFT(c)}" stroke="${DARK(c)}" stroke-width="1.2"/>
          <path d="M0 0 C9 -8 19 -6 17 2 C15 9 6 6 0 2 Z" fill="${SOFT(c)}" stroke="${DARK(c)}" stroke-width="1.2"/>
          <circle cx="0" cy="1" r="4" fill="${m}" stroke="${DARK(c)}" stroke-width="1.2"/>
        </g>
      </g>`;
    case 1: // 骑行束带短裤
      return `
      <g>
        <path d="M124 250 L196 250 C198 268 196 290 194 314 L196 338 C180 344 166 342 160 334 C154 342 140 344 124 338 L126 314 C124 290 122 268 124 250 Z" fill="url(#slg-dark)"/>
        <path d="M126 256 C122 280 122 306 126 334" stroke="${m}" stroke-width="5" fill="none" opacity=".95"/>
        <path d="M194 256 C198 280 198 306 194 334" stroke="${m}" stroke-width="5" fill="none" opacity=".95"/>
        <path d="M160 252 L160 330" stroke="#fff" stroke-width="1.6" opacity=".2"/>
        <path d="M136 254 C130 282 130 310 134 336" stroke="#fff" stroke-width="2.4" opacity=".18" fill="none" stroke-linecap="round"/>
        <path d="M184 254 C190 282 190 310 186 336" stroke="#fff" stroke-width="2.4" opacity=".18" fill="none" stroke-linecap="round"/>
        <path d="M124 316 C140 322 152 320 160 312 L160 322 C152 330 138 330 124 324 Z" fill="${m}" opacity=".92"/>
        <path d="M196 316 C180 322 168 320 160 312 L160 322 C168 330 182 330 196 324 Z" fill="${m}" opacity=".92"/>
        <rect x="128" y="315" width="11" height="9" rx="2" fill="#fff" opacity=".9"/>
        <rect x="181" y="315" width="11" height="9" rx="2" fill="#fff" opacity=".9"/>
        <path d="M126 254 C128 278 128 296 130 310" stroke="#43f6ff" stroke-width="1.8" fill="none" opacity=".8"/>
        <path d="M194 254 C192 278 192 296 190 310" stroke="#43f6ff" stroke-width="1.8" fill="none" opacity=".8"/>
        <path d="M128 234 L192 234 L196 250 L124 250 Z" fill="url(#slg-dark)"/>
        <path d="M124 247 L196 247" stroke="${m}" stroke-width="3"/>
        <rect x="151" y="236" width="18" height="12" rx="3" fill="${m}"/>
        <rect x="156" y="239.5" width="8" height="5" rx="1.5" fill="#120b2b"/>
        <path d="M132 238 C138 244 146 246 152 246" fill="none" stroke="#fff" stroke-width="2" opacity=".25" stroke-linecap="round"/>
      </g>`;
    case 2: // 糖纸蓬蓬裙
      return `
      <g>
        <path d="M134 238 C122 252 106 270 96 294 C112 316 138 326 160 322 C182 326 208 316 224 294 C214 270 198 252 186 238 Z" fill="${SOFT(c)}" opacity=".88"/>
        <path d="M108 282 C110 302 132 318 160 322 C188 318 210 302 212 282 C204 300 184 310 160 310 C136 310 116 300 108 282 Z" fill="${LIGHT(c)}" opacity=".92"/>
        <path d="M132 238 C122 254 112 272 108 288 C118 304 138 312 160 306 C182 312 202 304 212 288 C208 272 198 254 188 238 Z" fill="${m}"/>
        <g fill="none" stroke="${DARK(c)}" stroke-width="1.7" opacity=".38">
          <path d="M136 240 C128 262 122 282 120 300"/><path d="M148 240 C142 264 138 284 138 304"/><path d="M160 240 L160 306"/><path d="M172 240 C178 264 182 284 182 304"/><path d="M184 240 C192 262 198 282 200 300"/>
        </g>
        <path d="M108 288 C118 304 138 312 160 306 C182 312 202 304 212 288" fill="none" stroke="${LIGHT(c)}" stroke-width="5" opacity=".9" stroke-linecap="round" stroke-dasharray="0.5 11"/>
        <path d="M108 300 C122 316 142 322 160 318 C178 322 198 316 212 300" fill="none" stroke="#fff" stroke-width="3" opacity=".65" stroke-linecap="round" stroke-dasharray="0.5 10"/>
        <path d="M132 234 L188 234 L188 246 L132 246 Z" fill="url(#slg-cream)"/>
        <path d="M132 242 L188 242" stroke="${m}" stroke-width="4"/>
        <g transform="translate(160 240)">
          <path d="M0 0 C-13 -12 -28 -10 -28 2 C-28 13 -12 12 0 2 Z" fill="${SOFT(c)}" stroke="${DARK(c)}" stroke-width="1.6"/>
          <path d="M0 0 C13 -12 28 -10 28 2 C28 13 12 12 0 2 Z" fill="${SOFT(c)}" stroke="${DARK(c)}" stroke-width="1.6"/>
          <path d="M-3 3 C-10 10 -16 17 -20 26 L-13 24 C-9 17 -4 10 0 6 Z" fill="${m}"/>
          <path d="M3 3 C10 10 16 17 20 26 L13 24 C9 17 4 10 0 6 Z" fill="${m}"/>
          <circle cx="0" cy="1" r="6" fill="${m}" stroke="${DARK(c)}" stroke-width="1.4"/>
          <circle cx="-2" cy="-1.5" r="1.8" fill="#fff" opacity=".8"/>
        </g>
        ${star(128, 282, 4.5, '#fff', 'opacity=".9"')}${star(186, 274, 5, '#ffe14d')}${spark(160, 292, 6, '#fff', 'opacity=".9"')}${star(198, 298, 3.6, '#fff', 'opacity=".8"')}
      </g>`;
    case 3: // 月轨鱼尾长裙
      return `
      <g>
        <path d="M132 236 L188 236 C192 254 198 272 198 292 C198 322 194 350 188 372 C182 394 176 406 178 420 C186 440 204 460 218 478 C204 492 186 498 160 498 C134 498 116 492 102 478 C116 460 134 440 142 420 C144 406 138 394 132 372 C126 350 122 322 122 292 C122 272 128 254 132 236 Z" fill="url(#slg-silver)"/>
        <path d="M132 236 L188 236 C192 254 198 272 198 292 C198 322 194 350 188 372 C182 394 176 406 178 420 C186 440 204 460 218 478 C204 492 186 498 160 498 C134 498 116 492 102 478 C116 460 134 440 142 420 C144 406 138 394 132 372 C126 350 122 322 122 292 C122 272 128 254 132 236 Z" fill="${m}" opacity=".4"/>
        <path d="M152 250 C148 292 148 336 160 376 C170 406 170 430 156 448 C144 462 124 474 112 482" fill="none" stroke="#fff" stroke-width="3.4" opacity=".6" stroke-linecap="round"/>
        <path d="M174 250 C180 292 180 334 170 366" fill="none" stroke="#fff" stroke-width="2.6" opacity=".45" stroke-linecap="round"/>
        <path d="M140 300 C138 336 140 366 150 394" fill="none" stroke="${DARK(c)}" stroke-width="2.2" opacity=".35" stroke-linecap="round"/>
        <path d="M102 478 C116 492 134 498 160 498 C186 498 204 492 218 478 L214 470 C200 484 182 490 160 490 C138 490 120 484 106 470 Z" fill="${m}" opacity=".6"/>
        <path d="M118 486 C134 494 186 494 202 486" fill="none" stroke="${LIGHT(c)}" stroke-width="2.8" stroke-linecap="round" opacity=".9"/>
        ${star(126, 476, 5, '#fff')}${star(196, 472, 4.4, '#ffe14d')}${spark(160, 488, 7, '#fff')}${star(178, 458, 3.6, '#fff', 'opacity=".8"')}
        <path d="M132 236 L188 236 L188 248 L132 248 Z" fill="url(#slg-gold)"/>
        <path d="M132 238.5 L188 238.5" stroke="#fff" stroke-width="1.8" opacity=".6"/>
        ${star(160, 242, 6, '#fff6c9')}${star(160, 242, 3, m)}
      </g>`;
    case 4: // 星夜降落伞裤
      return `
      <g>
        <path d="M126 242 L160 242 L160 276 C156 300 152 322 154 348 C157 380 160 404 158 430 C157 448 155 458 154 464 L118 464 C110 454 106 438 106 420 C106 396 102 372 100 348 C98 320 102 292 112 270 C116 260 120 250 126 242 Z" fill="url(#slg-dark)"/>
        ${mirror('<path d="M126 242 L160 242 L160 276 C156 300 152 322 154 348 C157 380 160 404 158 430 C157 448 155 458 154 464 L118 464 C110 454 106 438 106 420 C106 396 102 372 100 348 C98 320 102 292 112 270 C116 260 120 250 126 242 Z" fill="url(#slg-dark)"/>')}
        <path d="M108 268 C100 296 98 326 100 350 C102 386 106 414 112 438" stroke="${m}" stroke-width="5" fill="none" opacity=".92"/>
        <path d="M212 268 C220 296 222 326 220 350 C218 386 214 414 208 438" stroke="${m}" stroke-width="5" fill="none" opacity=".92"/>
        <path d="M110 290 C104 322 104 356 110 390" stroke="#fff" stroke-width="2.4" opacity=".2" fill="none" stroke-linecap="round"/>
        <path d="M210 290 C216 322 216 356 210 390" stroke="#fff" stroke-width="2.4" opacity=".2" fill="none" stroke-linecap="round"/>
        <g>
          <rect x="100" y="322" width="31" height="34" rx="6" fill="#332462" stroke="${m}" stroke-width="1.8"/>
          <path d="M100 329 H131" stroke="${m}" stroke-width="3"/>
          <circle cx="126" cy="334" r="2.2" fill="#ffe14d"/>
          <path d="M108 344 H124" stroke="${LIGHT(c)}" stroke-width="1.8" opacity=".7"/>
        </g>
        ${mirror(`<g><rect x="100" y="322" width="31" height="34" rx="6" fill="#332462" stroke="${m}" stroke-width="1.8"/><path d="M100 329 H131" stroke="${m}" stroke-width="3"/><circle cx="126" cy="334" r="2.2" fill="#ffe14d"/><path d="M108 344 H124" stroke="${LIGHT(c)}" stroke-width="1.8" opacity=".7"/></g>`)}
        <g>
          <path d="M114 452 L158 452 L156 468 L118 468 Z" fill="#241744"/>
          <path d="M118 464 L154 464" stroke="${m}" stroke-width="4"/>
          <path d="M136 462 l-9 -5 v10 z M136 462 l9 -5 v10 z" fill="${m}"/>
        </g>
        ${mirror('<g><path d="M114 452 L158 452 L156 468 L118 468 Z" fill="#241744"/><path d="M118 464 L154 464" stroke="' + m + '" stroke-width="4"/><path d="M136 462 l-9 -5 v10 z M136 462 l9 -5 v10 z" fill="' + m + '"/></g>')}
        <path d="M126 248 C114 270 114 288 124 306" stroke="${m}" stroke-width="6" fill="none" stroke-linecap="round" opacity=".9"/>
        <path d="M134 250 C124 274 126 294 134 312" stroke="${LIGHT(c)}" stroke-width="3" fill="none" stroke-linecap="round" opacity=".8"/>
        ${star(138, 318, 4.4, '#ffe14d')}
        <path d="M124 238 L196 238 L198 254 L122 254 Z" fill="#241744"/>
        <path d="M122 250 L198 250" stroke="${m}" stroke-width="3"/>
        <rect x="151" y="240" width="18" height="12" rx="3" fill="${m}"/>
        <rect x="156" y="243.4" width="8" height="5" rx="1.5" fill="#120b2b"/>
        <path d="M160 254 L160 280" stroke="#fff" stroke-width="1.6" opacity=".2"/>
      </g>`;
    case 6: // 全息百褶裙（Season 2 新）：奶油百褶 + 全息流光
      return `<g>${bottomArt(0, c)}<g fill="none" stroke-linecap="round" opacity=".78"><path d="M134 302 C128 332 122 362 114 394" stroke="#7ef0c8" stroke-width="5"/><path d="M160 306 C160 338 160 368 160 402" stroke="#ff9ccf" stroke-width="5"/><path d="M186 302 C192 332 198 362 206 394" stroke="#7f9bff" stroke-width="5"/></g>${spark(146, 332, 5, '#fff')}${spark(174, 368, 4, '#7ef0c8')}</g>`;
    case 7: // 野餐背带裤（Season 2 新）：降落伞裤 + 格纹背带
      return `<g>${bottomArt(4, c)}<g><path d="M134 196 L144 196 L148 240 L158 240 L162 196 L172 196 L168 246 L136 246 Z" fill="#ffe2a6" opacity=".95"/><rect x="136" y="244" width="50" height="36" rx="8" fill="#ffe2a6"/><path d="M146 254 H176 M146 263 H176" stroke="#c9412e" stroke-width="2.6" opacity=".8"/><rect x="134" y="284" width="13" height="13" rx="3" fill="#c9412e" opacity=".9"/><rect x="175" y="284" width="13" height="13" rx="3" fill="#c9412e" opacity=".9"/></g></g>`;
    default: // 复古喇叭裤
      return `
      <g>
        <path d="M126 238 L160 238 L160 278 C156 300 152 322 150 346 C149 370 152 392 152 412 C152 432 150 454 146 474 L100 474 C108 448 118 422 126 396 C130 378 126 354 124 334 C122 310 120 290 118 274 C118 260 120 248 126 238 Z" fill="url(#slg-denim)"/>
        ${mirror('<path d="M126 238 L160 238 L160 278 C156 300 152 322 150 346 C149 370 152 392 152 412 C152 432 150 454 146 474 L100 474 C108 448 118 422 126 396 C130 378 126 354 124 334 C122 310 120 290 118 274 C118 260 120 248 126 238 Z" fill="url(#slg-denim)"/>')}
        <path d="M121 276 C125 312 127 350 123 386 C118 418 108 448 100 470" stroke="${m}" stroke-width="5" fill="none" opacity=".94"/>
        ${mirror('<path d="M121 276 C125 312 127 350 123 386 C118 418 108 448 100 470" stroke="' + m + '" stroke-width="5" fill="none" opacity=".94"/>')}
        <path d="M132 280 C134 310 132 344 128 372" stroke="#fff" stroke-width="2.6" opacity=".28" fill="none" stroke-linecap="round"/>
        <path d="M188 280 C186 310 188 344 192 372" stroke="#fff" stroke-width="2.6" opacity=".28" fill="none" stroke-linecap="round"/>
        <path d="M154 280 C152 312 150 344 148 370" stroke="${DARK(c)}" stroke-width="2" opacity=".35" fill="none"/>
        <path d="M166 280 C168 312 170 344 172 370" stroke="${DARK(c)}" stroke-width="2" opacity=".35" fill="none"/>
        <g fill="none" stroke="#ffe14d" stroke-width="2" opacity=".85" stroke-linecap="round">
          <path d="M124 264 C130 272 140 276 148 274"/><path d="M196 264 C190 272 180 276 172 274"/>
        </g>
        <g>
          <path d="M132 328 l4 8 9 1.2 -6.5 6.3 1.6 9 -8.1 -4.3 -8.1 4.3 1.6 -9 -6.5 -6.3 9 -1.2 z" fill="#ffe14d"/>
          <path d="M190 342 C186 334 174 336 176 346 C178 354 188 356 190 342 Z" fill="#ff7eb6"/>
          <circle cx="188" cy="306" r="7" fill="#fff" opacity=".85"/><circle cx="188" cy="306" r="3.4" fill="${m}"/>
        </g>
        <path d="M100 468 L146 468 L146 476 L100 476 Z" fill="${m}"/>
        ${mirror('<path d="M100 468 L146 468 L146 476 L100 476 Z" fill="' + m + '"/>')}
        <path d="M126 234 L194 234 L196 250 L124 250 Z" fill="url(#slg-brown)"/>
        <path d="M126 238.5 L194 238.5" stroke="${m}" stroke-width="2" opacity=".85"/>
        <path d="M126 245.5 L194 245.5" stroke="${m}" stroke-width="2" opacity=".85"/>
        <rect x="150" y="234" width="20" height="16" rx="3.5" fill="url(#slg-gold)"/>
        <rect x="155" y="238" width="10" height="8" rx="2" fill="#5a311e"/>
        <path d="M146 234 L146 250 M174 234 L174 250" stroke="${m}" stroke-width="3" opacity=".9"/>
        ${star(160, 300, 4, '#fff', 'opacity=".7"')}
      </g>`;
  }
}

/* ------------------------------ 鞋履 ------------------------------ */
function shoesArt(i, c) {
  const m = MAIN(c);
  let left = '';
  switch (i) {
    case 0: // 星屑厚底靴
      left = `
        <path d="M133 460 C140 456 152 456 158 460 L160 490 L132 490 Z" fill="url(#slg-dark)"/>
        <path d="M133 463 C140 459 152 459 158 463" stroke="${m}" stroke-width="5" fill="none" stroke-linecap="round"/>
        <path d="M136 472 L156 472 M136 480 L156 480" stroke="${m}" stroke-width="2" opacity=".65"/>
        <path d="M132 489 C120 489 108 494 104 502 C102 507 104 512 110 512 L160 512 L160 489 Z" fill="${m}"/>
        <path d="M108 498 C116 494 126 492 134 492" stroke="#fff" stroke-width="2.6" opacity=".55" fill="none" stroke-linecap="round"/>
        <path d="M103 508 C120 514 142 514 162 510 L162 518 C142 522 118 522 102 516 Z" fill="#1b1038"/>
        <path d="M102 514 L162 514" stroke="#fff" stroke-width="1.4" opacity=".25"/>
        ${star(146, 474, 5.4, '#ffe14d')}
        <circle cx="137" cy="484" r="3.2" fill="#fff" opacity=".88"/>
        <path d="M156 462 L156 488" stroke="${m}" stroke-width="3" opacity=".9"/>`;
      break;
    case 1: // 霓虹轮滑鞋
      left = `
        <path d="M134 456 C142 452 152 452 158 458 L160 484 C160 489 158 493 154 495 L112 501 C104 501 102 495 106 489 C110 483 122 481 132 479 Z" fill="${m}"/>
        <path d="M134 456 C142 452 152 452 158 458" stroke="#fff" stroke-width="3" opacity=".75" fill="none" stroke-linecap="round"/>
        <path d="M140 468 L158 470 M139 476 L157 478" stroke="#fff" stroke-width="2.5" opacity=".85" stroke-linecap="round"/>
        <path d="M132 479 C124 483 116 486 108 488" stroke="${LIGHT(c)}" stroke-width="3" fill="none" stroke-linecap="round" opacity=".8"/>
        <path d="M106 490 C112 485 124 486 130 494 L128 501 L108 501 C102 499 102 494 106 490 Z" fill="#fff" opacity=".9"/>
        <path d="M104 501 L160 501 L160 507 L106 507 Z" fill="#1b1038"/>
        <circle cx="122" cy="514" r="8" fill="#241744" stroke="${m}" stroke-width="3.2"/>
        <circle cx="122" cy="514" r="3" fill="#43f6ff"/>
        <circle cx="148" cy="514" r="8" fill="#241744" stroke="${m}" stroke-width="3.2"/>
        <circle cx="148" cy="514" r="3" fill="#ff7eb6"/>
        <circle cx="164" cy="508" r="4" fill="#ffe14d"/>
        ${spark(146, 464, 6, '#fff')}`;
      break;
    case 2: // 月白尖头靴
      left = `
        <path d="M134 462 C141 458 152 458 158 462 L158 492 L134 492 Z" fill="url(#slg-silver)"/>
        <path d="M134 491 L158 491 L154 502 L100 505 C96 502 98 498 104 496 L132 488 Z" fill="url(#slg-silver)"/>
        <path d="M104 496 C112 494 122 490 130 486" stroke="#fff" stroke-width="2.6" opacity=".8" fill="none" stroke-linecap="round"/>
        <path d="M102 503 L158 503 L158 509 L100 509 Z" fill="#1b1038"/>
        <path d="M146 463 L158 463 L158 491 L146 491 Z" fill="${m}" opacity=".88"/>
        <path d="M138 466 C140 474 140 482 138 490" stroke="${m}" stroke-width="2" opacity=".8" fill="none"/>
        ${spark(128, 482, 6, '#ffe14d')}
        <circle cx="150" cy="472" r="2.6" fill="#fff"/>`;
      break;
    case 3: // 云朵玛丽珍
      left = `
        <path d="M132 472 C138 466 152 466 158 472 L158 484 L132 484 Z" fill="url(#slg-cream)"/>
        <circle cx="131" cy="476" r="6" fill="#fff"/><circle cx="144" cy="472" r="7" fill="#fff"/><circle cx="158" cy="476" r="6" fill="#fff"/>
        <path d="M130 485 C118 484 106 490 104 498 C103 505 108 509 116 509 L160 509 C162 500 160 490 154 485 Z" fill="url(#slg-cream)"/>
        <path d="M105 500 C116 509 146 511 160 505 L160 511 C144 517 112 515 102 507 Z" fill="${m}"/>
        <path d="M126 486 C136 480 150 480 158 486" stroke="${m}" stroke-width="5" stroke-linecap="round" fill="none"/>
        <circle cx="132" cy="486" r="3" fill="#ffe14d"/>
        <g transform="translate(116 486)">
          <path d="M0 0 C-7 -6 -14 -4 -12 2 C-10 7 -4 5 0 2 Z" fill="${m}"/>
          <path d="M0 0 C7 -6 14 -4 12 2 C10 7 4 5 0 2 Z" fill="${m}"/>
          <circle r="2.6" fill="#fff"/>
        </g>
        <path d="M112 496 C120 492 132 492 140 496" stroke="#fff" stroke-width="2.2" opacity=".7" fill="none" stroke-linecap="round"/>
        ${spark(150, 480, 4, '#ffe14d')}`;
      break;
    case 4: // 糖果高帮球鞋
      left = `
        <path d="M132 456 C140 450 154 452 160 460 L162 490 L108 500 C102 498 102 490 108 486 L128 476 Z" fill="${m}"/>
        <path d="M132 456 C140 450 154 452 160 460 L158 470 C150 464 138 464 132 470 Z" fill="#fff" opacity=".92"/>
        <path d="M104 490 C110 484 124 486 130 494 L128 501 L108 501 C102 499 102 494 104 490 Z" fill="#fff"/>
        <path d="M134 472 L156 476 M132 480 L154 484 M128 488 L148 492" stroke="#fff" stroke-width="2.5" opacity=".95" stroke-linecap="round"/>
        <path d="M126 478 C136 488 146 488 158 474" stroke="#ffe14d" stroke-width="3.4" fill="none" stroke-linecap="round"/>
        <path d="M102 500 L162 500 L164 510 L104 510 Z" fill="#fff"/>
        <path d="M104 508 L164 508" stroke="${m}" stroke-width="3"/>
        <path d="M102 500 L162 500" stroke="#1b1038" stroke-width="1.4" opacity=".25"/>
        ${star(118, 480, 5, '#ffe14d')}
        <circle cx="152" cy="462" r="3.4" fill="#ffe14d"/>`;
      break;
    case 6: // 彗星老爹鞋（Season 2 新）：糖果高帮 + 彗星尾
      return `<g>${shoesArt(4, c)}<g fill="none" stroke-linecap="round"><path d="M104 502 C86 498 74 502 62 510" stroke="#7ef0c8" stroke-width="5" opacity=".85"/><path d="M106 492 C88 484 74 486 62 494" stroke="#ff9ccf" stroke-width="3.4" opacity=".7"/></g>${star(72, 490, 6, '#ffe14d')}${spark(160, 470, 5, '#fff')}</g>`;
    case 7: // 漆皮马丁靴（Season 2 新）：月白尖头靴 + 漆皮高光与鞋带
      return `<g>${shoesArt(2, c)}<g fill="none" stroke-linecap="round"><path d="M112 490 C124 484 142 482 156 488" stroke="#fff" stroke-width="4" opacity=".8"/><path d="M120 468 l10 6 M132 470 l10 6 M144 474 l10 6" stroke="#ffe14d" stroke-width="3"/></g>${spark(108, 476, 5, '#fff')}</g>`;
    default: // 复古厚底乐福鞋
      left = `
        <path d="M130 487 C120 485 108 490 104 498 C102 504 106 508 114 508 L160 508 C162 500 160 492 154 487 Z" fill="url(#slg-brown)"/>
        <path d="M126 488 C136 484 148 484 158 488 L158 496 C148 492 136 492 126 496 Z" fill="#5c3018"/>
        <circle cx="142" cy="489" r="3" fill="${m}"/>
        <path d="M148 487 C150 481 156 481 158 485" stroke="${m}" stroke-width="3" fill="none" stroke-linecap="round"/>
        <path d="M102 506 L162 506 L164 516 C142 520 118 520 102 514 Z" fill="#2a1a12"/>
        <path d="M106 510 L160 510" stroke="#6b4a32" stroke-width="2" stroke-dasharray="4 3"/>
        <path d="M110 516 L110 521 M126 518 L126 523 M146 518 L146 523 M160 516 L160 521" stroke="#1a100b" stroke-width="2" stroke-linecap="round"/>
        <path d="M112 495 C120 492 132 492 140 495" stroke="#f2c9a0" stroke-width="2.2" opacity=".6" fill="none" stroke-linecap="round"/>
        <path d="M134 474 C142 470 154 470 160 476 L160 488 L132 488 Z" fill="${m}" opacity=".22"/>
        ${spark(152, 486, 4, '#ffe14d')}`;
  }
  return `<g>${left}${mirror(left)}</g>`;
}

/* ------------------------------ 配饰 ------------------------------ */
function accArt(i, c) {
  const m = MAIN(c);
  const soft = SOFT(c);
  switch (i) {
    case 0: // 云朵飘带围巾
      return `
      <g>
        <path d="M180 158 C206 176 224 204 214 232 C206 254 222 278 244 296 L236 314 C208 296 188 272 200 242 C212 216 202 190 170 172 Z" fill="${m}"/>
        <path d="M190 170 C214 190 224 214 216 236 C210 254 220 272 234 288" stroke="#fff" stroke-width="2.2" opacity=".4" fill="none" stroke-linecap="round"/>
        <path d="M170 170 C188 186 200 208 196 230 C194 242 200 254 208 264 L202 274 C188 260 180 244 184 226 C188 208 176 190 158 178 Z" fill="${soft}" opacity=".95"/>
        <g fill="url(#slg-cream)">
          <circle cx="136" cy="158" r="14"/><circle cx="152" cy="164" r="15"/><circle cx="170" cy="164" r="15"/><circle cx="186" cy="157" r="13"/><circle cx="160" cy="151" r="14"/>
        </g>
        <path d="M128 160 C144 172 178 172 194 158" stroke="${m}" stroke-width="3" fill="none" opacity=".7" stroke-linecap="round"/>
        <path d="M140 150 C148 146 160 146 170 150" stroke="#fff" stroke-width="2.4" opacity=".85" fill="none" stroke-linecap="round"/>
        ${spark(206, 212, 6, '#fff')}${spark(236, 286, 7, '#ffe14d')}${spark(150, 146, 5, '#fff')}${star(248, 310, 4, '#ffe14d')}
      </g>`;
    case 1: // 复古胶片相机包
      return `
      <g>
        <path d="M120 180 C140 200 172 236 194 262 C204 276 206 292 200 304" stroke="#3a2418" stroke-width="9" fill="none" stroke-linecap="round"/>
        <path d="M120 180 C140 200 172 236 194 262 C204 276 206 292 200 304" stroke="${m}" stroke-width="2.4" stroke-dasharray="5 6" fill="none" opacity=".85"/>
        <path d="M120 180 L128 188" stroke="#3a2418" stroke-width="9" stroke-linecap="round"/>
        <g transform="translate(196 300) rotate(-8)">
          <rect x="-27" y="-20" width="54" height="40" rx="8" fill="#2a1a2e" stroke="#fff" stroke-opacity=".25" stroke-width="1.5"/>
          <rect x="-27" y="-20" width="54" height="16" rx="8" fill="url(#slg-cream)"/>
          <circle cx="0" cy="5" r="14" fill="#1a1020" stroke="${m}" stroke-width="4"/>
          <circle cx="0" cy="5" r="7" fill="#3a5bff"/>
          <circle cx="-2.5" cy="2.5" r="2.5" fill="#fff" opacity=".85"/>
          <rect x="-22" y="-16" width="10" height="6" rx="2" fill="${m}"/>
          <circle cx="17" cy="-13" r="3" fill="#ffe14d"/>
          <path d="M-18 16 C-22 22 -18 28 -12 29" stroke="${m}" stroke-width="4" fill="none" stroke-linecap="round"/>
          <path d="M19 -3 L19 2" stroke="#fff" stroke-width="2" opacity=".5"/>
        </g>
        ${spark(148, 236, 6, '#ffe14d')}${star(176, 276, 4, '#fff', 'opacity=".9"')}
      </g>`;
    case 2: // 星环耳坠
      return `
      <g>
        <g transform="rotate(-12 160 48)">
          <ellipse cx="160" cy="48" rx="88" ry="20" fill="none" stroke="#ffe9a8" stroke-width="7" opacity=".25"/>
          <ellipse cx="160" cy="48" rx="88" ry="20" fill="none" stroke="url(#slg-gold)" stroke-width="2.8"/>
          <circle cx="73" cy="48" r="5.5" fill="#fff6c9"/>
          <circle cx="247" cy="48" r="4.5" fill="${m}"/>
        </g>
        ${star(110, 30, 5, '#ffe14d')}${star(208, 66, 5, '#ffe14d')}${spark(244, 40, 7, '#fff')}${spark(72, 60, 5, '#fff')}
        <path d="M123 104 L119 127" stroke="url(#slg-gold)" stroke-width="2.4"/>
        <circle cx="119" cy="127" r="4" fill="${m}"/>
        ${star(119, 138, 8, 'url(#slg-gold)')}${star(119, 138, 3.4, m)}
        <path d="M197 104 L201 127" stroke="url(#slg-gold)" stroke-width="2.4"/>
        <circle cx="201" cy="127" r="4" fill="${m}"/>
        ${star(201, 138, 8, 'url(#slg-gold)')}${star(201, 138, 3.4, m)}
      </g>`;
    case 3: // 霓虹护目镜
      return `
      <g>
        <path d="M114 72 C132 62 188 62 206 72" stroke="#241544" stroke-width="9" fill="none" stroke-linecap="round"/>
        <path d="M114 72 C132 62 188 62 206 72" stroke="${m}" stroke-width="2.4" fill="none" stroke-linecap="round" opacity=".8"/>
        <ellipse cx="143" cy="64" rx="18" ry="14" fill="url(#slg-glass)" stroke="#1b1038" stroke-width="5.5"/>
        <ellipse cx="177" cy="64" rx="18" ry="14" fill="url(#slg-glass)" stroke="#1b1038" stroke-width="5.5"/>
        <ellipse cx="143" cy="64" rx="15" ry="11" fill="${m}" opacity=".45"/>
        <ellipse cx="177" cy="64" rx="15" ry="11" fill="${m}" opacity=".45"/>
        <path d="M135 58 C139 53.5 148 53.5 153 56" stroke="#fff" stroke-width="3" opacity=".9" fill="none" stroke-linecap="round"/>
        <path d="M169 58 C173 53.5 182 53.5 187 56" stroke="#fff" stroke-width="3" opacity=".9" fill="none" stroke-linecap="round"/>
        <rect x="157" y="59" width="6" height="9" rx="2" fill="#1b1038"/>
        <path d="M160 50 L160 42" stroke="${m}" stroke-width="3"/>
        <circle cx="160" cy="39" r="4" fill="#ffe14d"/>
        <circle cx="160" cy="39" r="8" fill="#ffe14d" opacity=".22"/>
        ${spark(124, 82, 5, '#fff')}${spark(198, 80, 4, '#fff')}
      </g>`;
    case 4: // 派对气球背包
      return `
      <g>
        <path d="M238 96 C224 140 208 180 190 212" stroke="#fff" stroke-width="1.8" opacity=".65" fill="none"/>
        <path d="M262 138 C246 168 226 198 200 226" stroke="#fff" stroke-width="1.8" opacity=".65" fill="none"/>
        <path d="M216 60 C204 100 196 140 186 178" stroke="#fff" stroke-width="1.8" opacity=".65" fill="none"/>
        <ellipse cx="238" cy="70" rx="25" ry="29" fill="${m}"/>
        <path d="M232 97 l6 8 6 -8 z" fill="${m}"/>
        <ellipse cx="230" cy="59" rx="7" ry="11" fill="#fff" opacity=".5" transform="rotate(-24 230 59)"/>
        <ellipse cx="266" cy="112" rx="21" ry="25" fill="#ffe14d"/>
        <path d="M261 135 l5 7 5 -7 z" fill="#ffe14d"/>
        <ellipse cx="259" cy="103" rx="6" ry="9.5" fill="#fff" opacity=".6" transform="rotate(-24 259 103)"/>
        <ellipse cx="216" cy="38" rx="16" ry="19" fill="#ff7eb6"/>
        <path d="M211 55 l5 6 5 -6 z" fill="#ff7eb6"/>
        <ellipse cx="211" cy="31" rx="4.6" ry="7" fill="#fff" opacity=".6" transform="rotate(-24 211 31)"/>
        <path d="M126 186 C120 206 120 232 126 254" stroke="${m}" stroke-width="8" fill="none" stroke-linecap="round"/>
        <path d="M194 186 C200 206 200 232 194 254" stroke="${m}" stroke-width="8" fill="none" stroke-linecap="round"/>
        <rect x="122" y="222" width="10" height="9" rx="2" fill="#ffe14d"/>
        <rect x="188" y="222" width="10" height="9" rx="2" fill="#ffe14d"/>
        <circle cx="190" cy="214" r="5" fill="#fff" stroke="${m}" stroke-width="2.4"/>
        ${spark(248, 54, 6, '#fff')}${star(222, 24, 4, '#ffe14d')}
      </g>`;
    case 6: // 星光贝雷帽（Season 2 新）
      return `
      <g>
        <g transform="rotate(-8 160 50)">
          <path d="M96 56 C96 28 126 15 160 15 C194 15 224 28 224 56 C224 70 198 76 160 76 C122 76 96 70 96 56 Z" fill="${m}"/>
          <path d="M100 52 C112 34 138 24 162 24" fill="none" stroke="#fff" stroke-width="3.6" opacity=".55" stroke-linecap="round"/>
          <path d="M94 62 C124 74 196 74 226 62" fill="none" stroke="${soft}" stroke-width="5" opacity=".8" stroke-linecap="round"/>
          <circle cx="160" cy="12" r="6" fill="${soft}"/>
        </g>
        ${star(218, 48, 10, '#ffe14d')}${star(218, 48, 4.6, m)}${star(104, 70, 7, '#ffe14d')}${spark(190, 34, 6, '#fff')}${spark(128, 84, 5, '#ffe14d')}
      </g>`;
    case 7: // 霓虹折扇（Season 2 新）
      return `
      <g transform="translate(78 262) rotate(-18)">
        <path d="M0 0 L-58 -54 A82 82 0 0 1 62 -48 Z" fill="${m}" opacity=".9"/>
        <path d="M0 0 L-58 -54 A82 82 0 0 1 62 -48 Z" fill="none" stroke="${soft}" stroke-width="3"/>
        <g stroke="#fff" stroke-width="2.4" opacity=".7">
          <path d="M0 0 L-34 -62"/><path d="M0 0 L-6 -68"/><path d="M0 0 L24 -66"/><path d="M0 0 L50 -52"/>
        </g>
        <circle cx="0" cy="0" r="7" fill="#ffe14d"/>
        <path d="M-10 4 C-22 26 -18 46 -4 60" fill="none" stroke="${m}" stroke-width="4" stroke-linecap="round"/>
        ${star(-32, -40, 6, '#ffe14d')}${star(38, -38, 5, '#fff')}${spark(-4, -50, 5, '#fff')}
      </g>`;
    default: // 夜航耳机
      return `
      <g>
        <path d="M112 94 C108 40 132 24 160 24 C188 24 212 40 208 94" fill="none" stroke="#1b1038" stroke-width="14" stroke-linecap="round"/>
        <path d="M112 94 C108 40 132 24 160 24 C188 24 212 40 208 94" fill="none" stroke="${m}" stroke-width="5" stroke-linecap="round"/>
        <path d="M124 58 C132 38 146 32 160 32" fill="none" stroke="#fff" stroke-width="2.4" opacity=".6" stroke-linecap="round"/>
        <g>
          <rect x="96" y="74" width="34" height="48" rx="15" fill="#1b1038"/>
          <rect x="103" y="82" width="20" height="32" rx="9" fill="${m}"/>
          <rect x="107" y="88" width="12" height="20" rx="5" fill="${soft}"/>
          <circle cx="113" cy="124" r="3.4" fill="#ffe14d"/>
        </g>
        <g>
          <rect x="190" y="74" width="34" height="48" rx="15" fill="#1b1038"/>
          <rect x="197" y="82" width="20" height="32" rx="9" fill="${m}"/>
          <rect x="201" y="88" width="12" height="20" rx="5" fill="${soft}"/>
          <circle cx="207" cy="124" r="3.4" fill="#ffe14d"/>
        </g>
        <path d="M160 24 L160 12" stroke="${m}" stroke-width="3"/>
        <circle cx="160" cy="10" r="5" fill="#ffe14d"/>
        <circle cx="160" cy="10" r="10" fill="#ffe14d" opacity=".22"/>
        <path d="M86 140 C74 146 74 160 88 162" fill="none" stroke="${m}" stroke-width="3" stroke-linecap="round" opacity=".8"/>
        <path d="M234 142 C246 148 246 162 232 164" fill="none" stroke="${m}" stroke-width="3" stroke-linecap="round" opacity=".8"/>
        ${spark(78, 128, 5, '#fff')}${spark(244, 132, 5, '#fff')}
      </g>`;
  }
}

/* ------------------------------ 外套层（Season 2 新部位） ------------------------------ */
function outerArt(i, c) {
  const m = MAIN(c);
  const soft = SOFT(c);
  const sleeve = `<path d="M112 168 C100 200 96 236 100 268 L120 266 C116 236 118 204 126 178 Z" fill="${m}"/>`;
  switch (i) {
    case 0: // 云朵斗篷
      return `
      <g>
        <path d="M104 170 C96 150 112 140 128 146 C134 128 160 126 168 144 C184 134 204 144 204 160 C224 168 226 196 212 210 C224 236 210 262 188 264 L176 276 L150 270 L132 276 L120 264 C98 258 90 236 102 214 C88 196 92 176 104 170 Z" fill="${m}" opacity=".95"/>
        <g fill="#fff" opacity=".5"><circle cx="132" cy="160" r="10"/><circle cx="160" cy="150" r="12"/><circle cx="188" cy="160" r="10"/><circle cx="112" cy="204" r="9"/><circle cx="208" cy="204" r="9"/></g>
        <path d="M120 188 C140 200 180 200 200 188" fill="none" stroke="#fff" stroke-width="3" opacity=".6"/>
        <circle cx="138" cy="196" r="5" fill="#fff"/><circle cx="160" cy="202" r="6" fill="#fff"/><circle cx="184" cy="196" r="5" fill="#fff"/>
        ${spark(178, 150, 5, '#ffe14d')}${spark(118, 176, 4, '#fff')}
      </g>`;
    case 1: // 霓虹棒球外套
      return `
      <g>
        ${sleeve}${mirror(sleeve)}
        <path d="M130 176 C140 166 180 166 190 176 L196 250 C182 260 138 260 124 250 Z" fill="none" stroke="${m}" stroke-width="9" opacity=".92"/>
        <path d="M160 170 L160 256" stroke="url(#slg-gold)" stroke-width="4"/>
        <path d="M102 250 L122 248" stroke="#fff" stroke-width="6"/><path d="M198 248 L218 250" stroke="#fff" stroke-width="6"/>
        <path d="M128 182 C138 172 182 172 192 182" fill="none" stroke="${soft}" stroke-width="5"/>
        <circle cx="148" cy="196" r="5" fill="#ffe14d"/>
        ${spark(190, 210, 5, '#fff')}
      </g>`;
    case 2: // 月光风衣
      return `
      <g>
        ${sleeve}${mirror(sleeve)}
        <path d="M116 164 C132 150 188 150 204 164 L214 330 C198 342 176 346 160 346 C144 346 122 342 106 330 Z" fill="${m}" opacity=".92"/>
        <path d="M160 160 L160 344" stroke="${soft}" stroke-width="3" opacity=".8"/>
        <path d="M128 166 L160 196 L192 166" fill="none" stroke="#fff" stroke-width="3.4" opacity=".8"/>
        <rect x="106" y="238" width="108" height="14" rx="7" fill="${soft}" opacity=".92"/>
        <rect x="150" y="234" width="20" height="22" rx="5" fill="#ffe14d"/>
        <circle cx="136" cy="208" r="4" fill="#fff"/><circle cx="184" cy="208" r="4" fill="#fff"/>
        <path d="M120 286 C134 304 118 322 122 338 M200 286 C188 304 198 322 194 338" fill="none" stroke="${soft}" stroke-width="3" opacity=".6"/>
        ${star(160, 160, 8, '#ffe14d')}
      </g>`;
    case 3: // 糖果羽绒服
      return `
      <g>
        <path d="M108 164 C122 150 198 150 212 164 C224 196 226 236 218 266 C202 280 118 280 102 266 C94 236 96 196 108 164 Z" fill="${m}"/>
        <g fill="none" stroke="#fff" stroke-width="3" opacity=".5"><path d="M104 190 C130 198 190 198 216 190"/><path d="M100 218 C128 228 192 228 220 218"/><path d="M102 246 C130 256 190 256 218 246"/></g>
        <path d="M160 152 L160 276" stroke="${soft}" stroke-width="5" opacity=".85"/>
        <rect x="146" y="148" width="28" height="18" rx="9" fill="${soft}"/>
        <path d="M108 168 C96 198 94 234 102 262 L122 258 C116 232 116 202 124 178 Z" fill="${m}"/>
        ${mirror(`<path d="M108 168 C96 198 94 234 102 262 L122 258 C116 232 116 202 124 178 Z" fill="${m}"/>`)}
        ${spark(184, 206, 6, '#fff')}${spark(136, 236, 5, '#ffe14d')}
      </g>`;
    case 4: // 复古牛仔外套
      return `
      <g>
        <path d="M112 168 C100 200 96 234 100 266 L120 266 C116 236 118 204 126 178 Z" fill="url(#slg-denim)"/>
        ${mirror(`<path d="M112 168 C100 200 96 234 100 266 L120 266 C116 236 118 204 126 178 Z" fill="url(#slg-denim)"/>`)}
        <path d="M114 164 C130 152 190 152 206 164 L212 252 C196 264 124 264 108 252 Z" fill="url(#slg-denim)"/>
        <path d="M160 160 L160 258" stroke="#fff" stroke-width="2.6" opacity=".55"/>
        <path d="M120 164 L160 190 L200 164" fill="none" stroke="#ffe2a6" stroke-width="4" opacity=".9"/>
        <rect x="126" y="214" width="24" height="22" rx="4" fill="none" stroke="#ffe2a6" stroke-width="2.6" opacity=".8"/>
        <rect x="170" y="214" width="24" height="22" rx="4" fill="none" stroke="#ffe2a6" stroke-width="2.6" opacity=".8"/>
        <circle cx="160" cy="196" r="3.4" fill="#ffe14d"/><circle cx="160" cy="224" r="3.4" fill="#ffe14d"/><circle cx="160" cy="248" r="3.4" fill="#ffe14d"/>
        ${spark(138, 176, 5, '#fff')}
      </g>`;
    case 5: // 赛博战术马甲
      return `
      <g>
        <path d="M124 160 C140 150 180 150 196 160 L202 248 C190 264 130 264 118 248 Z" fill="#1b1038" opacity=".92"/>
        <path d="M124 160 C140 150 180 150 196 160 L202 248 C190 264 130 264 118 248 Z" fill="none" stroke="${m}" stroke-width="3"/>
        <g fill="none" stroke="${m}" stroke-width="3"><path d="M132 176 L188 176"/><path d="M132 196 L188 196"/><path d="M132 216 C150 228 170 228 188 216"/></g>
        <rect x="140" y="181" width="16" height="9" rx="2" fill="#3ee6ff"/><rect x="164" y="181" width="16" height="9" rx="2" fill="#ffe14d"/>
        <circle cx="142" cy="232" r="5" fill="#ff7eb6"/><circle cx="178" cy="232" r="5" fill="#7ef0c8"/>
        <path d="M136 160 L128 172 M184 160 L192 172" stroke="${soft}" stroke-width="4"/>
        ${spark(160, 150, 6, '#3ee6ff')}
      </g>`;
    default:
      return '';
  }
}

/* ------------------------------ 模特合成 / 缩略图 ------------------------------ */
function modelSvg(sel, color, { changed = '', cls = '', layer = -1 } = {}) {
  const s = [0, 1, 2, 3, 4].map((i) => ci(sel && sel[i]));
  const c = ci(color);
  const layerIdx = ciLayer(layer);
  const cAttr = (part) => (changed === part ? ' is-pop' : '');
  return `<svg class="sl-figure-svg ${cls}" viewBox="0 0 320 560" role="img" aria-label="模特造型" xmlns="http://www.w3.org/2000/svg">
    <g data-cat="hair" class="sl-layer sl-layer--hairback${cAttr('hair')}">${hairBack(s[0], c)}</g>
    <g class="sl-layer sl-layer--body">${bodyBase()}</g>
    <g data-cat="bottom" class="sl-layer sl-layer--bottom${cAttr('bottom')}">${bottomArt(s[2], c)}</g>
    <g data-cat="shoes" class="sl-layer sl-layer--shoes${cAttr('shoes')}">${shoesArt(s[3], c)}</g>
    <g data-cat="top" class="sl-layer sl-layer--top${cAttr('top')}">${topArt(s[1], c)}</g>
    ${layerIdx >= 0 ? `<g data-cat="outer" class="sl-layer sl-layer--outer${cAttr('outer')}">${outerArt(layerIdx, c)}</g>` : ''}
    <g data-cat="hair" class="sl-layer sl-layer--hairfront${cAttr('hair')}">${hairFront(s[0], c)}</g>
    <g data-cat="accessory" class="sl-layer sl-layer--acc${cAttr('accessory')}">${accArt(s[4], c)}</g>
  </svg>`;
}

function ghostFigure(withHair = true) {
  return `<g class="sl-ghost">${withHair ? hairBack(0, 0) : ''}${bodyBase()}${withHair ? hairFront(0, 0) : ''}</g>`;
}

function optionThumb(cat, idx, color) {
  const c = ci(color);
  const isOuter = cat === LAYER_KEY;
  const i = isOuter ? ciLayer(idx) : ci(idx);
  let crop = THUMB_CROPS[cat] || LAYER_META.crop;
  let inner = '';
  if (cat === 'hair') {
    inner = `${ghostFigure(false)}${hairBack(i, c)}${hairFront(i, c)}`;
  } else if (cat === 'top') {
    inner = `${ghostFigure(true)}${topArt(i, c)}`;
  } else if (cat === 'bottom') {
    inner = `${ghostFigure(true)}${bottomArt(i, c)}`;
  } else if (cat === 'shoes') {
    inner = `${ghostFigure(true)}${shoesArt(i, c)}`;
  } else if (isOuter) {
    inner = i < 0 ? `${ghostFigure(true)}` : `${ghostFigure(true)}${outerArt(i, c)}`;
  } else {
    crop = ACC_CROPS[i] || crop;
    inner = `${ghostFigure(true)}${accArt(i, c)}`;
  }
  return `<svg viewBox="${crop}" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
}

/* ================================================================== *
 * 4. 主题背景（每个主题一套场景贴纸，全部内联 SVG，无外链）
 * ================================================================== */
function backdropSvg(theme) {
  const id = theme && theme.id;
  const p = (theme && theme.palette) || FALLBACK_PALETTE;
  const common = `
    <g opacity=".9">
      <path d="M0 610 L1200 520 L1200 800 L0 800 Z" fill="rgba(255,255,255,.045)"/>
      <path d="M120 800 L520 590 M1080 800 L680 590 M360 800 L600 590 M840 800 L600 590" stroke="rgba(255,255,255,.09)" stroke-width="2"/>
      <ellipse cx="600" cy="600" rx="360" ry="90" fill="${p.glow}" opacity=".16"/>
    </g>`;
  let scene = '';
  if (id === 'moon-date') {
    scene = `
      <circle cx="1010" cy="170" r="150" fill="${p.accent}" opacity=".12"/>
      <circle cx="1010" cy="170" r="108" fill="${p.accent}" opacity=".9"/>
      <circle cx="982" cy="140" r="18" fill="${p.bg2}" opacity=".28"/><circle cx="1042" cy="196" r="26" fill="${p.bg2}" opacity=".22"/><circle cx="1000" cy="216" r="11" fill="${p.bg2}" opacity=".25"/>
      <ellipse cx="1010" cy="170" rx="178" ry="40" fill="none" stroke="${p.accent2}" stroke-width="4" opacity=".7" transform="rotate(-16 1010 170)"/>
      <circle cx="1150" cy="112" r="12" fill="${p.glow}"/>
      ${[[90, 110, 5], [210, 260, 4], [330, 90, 6], [470, 200, 3], [650, 120, 5], [770, 300, 4], [880, 70, 3], [1100, 330, 5], [160, 420, 3], [720, 440, 4], [940, 420, 3]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${p.accent}" opacity=".7"/>`).join('')}
      ${[[140, 210, 12], [700, 230, 10], [1120, 250, 9], [500, 120, 8]].map(([x, y, r]) => spark(x, y, r, p.accent2, 'opacity=".8"')).join('')}
      <path d="M60 560 C160 500 260 520 330 600" fill="none" stroke="${p.accent2}" stroke-width="2" stroke-dasharray="2 12" opacity=".6"/>
      <text x="72" y="748" font-family="${FONT_DISPLAY}" font-weight="900" font-size="130" fill="none" stroke="${p.accent}" stroke-width="1.6" opacity=".14" letter-spacing="6">LUNAR DATE</text>`;
  } else if (id === 'arcade-allnight') {
    scene = `
      <g stroke="${p.glow}" stroke-width="2" opacity=".3">
        ${Array.from({ length: 13 }, (_, k) => `<path d="M600 560 L${k * 100} 800"/>`).join('')}
        <path d="M0 640 H1200 M0 700 H1200 M0 760 H1200"/>
      </g>
      <g opacity=".9">
        ${[[120, 150, 22], [250, 240, 14], [1010, 160, 20], [1110, 300, 13], [480, 100, 12], [820, 260, 12]].map(([x, y, s]) => `<rect x="${x - s}" y="${y - s}" width="${s * 2}" height="${s * 2}" fill="${p.accent}" opacity=".8" transform="rotate(12 ${x} ${y})"/>`).join('')}
      </g>
      <g transform="translate(950 252) rotate(7)" opacity=".8">
        <rect x="-120" y="-46" width="240" height="92" rx="18" fill="rgba(0,0,0,.28)" stroke="${p.accent2}" stroke-width="3"/>
        <text x="0" y="12" text-anchor="middle" font-family="${FONT_DISPLAY}" font-weight="900" font-size="40" fill="${p.accent}" letter-spacing="4">INSERT COIN</text>
        <text x="0" y="34" text-anchor="middle" font-family="${FONT_DISPLAY}" font-weight="700" font-size="15" fill="${p.accent2}" letter-spacing="6">PLAYER 2 READY</text>
      </g>
      ${[[100, 420, 16], [300, 350, 9], [760, 380, 11], [1100, 480, 15]].map(([x, y, r]) => spark(x, y, r, p.accent2, 'opacity=".85"')).join('')}
      ${star(170, 70, 12, p.accent)}${star(1130, 130, 9, p.accent2)}${star(60, 250, 8, p.accent)}
      <path d="M0 0 H1200 V800 H0 Z" fill="url(#sl-none)"/>`;
  } else if (id === 'starport-picnic') {
    scene = `
      <circle cx="170" cy="170" r="120" fill="${p.glow}" opacity=".22"/>
      <circle cx="170" cy="170" r="70" fill="${p.accent}" opacity=".9"/>
      <ellipse cx="170" cy="170" rx="128" ry="30" fill="none" stroke="${p.accent2}" stroke-width="7" opacity=".8" transform="rotate(-18 170 170)"/>
      <path d="M0 640 H1200 V800 H0 Z" fill="${p.glow}" opacity=".12"/>
      <g opacity=".35">
        ${Array.from({ length: 6 }, (_, r) => Array.from({ length: 12 }, (_, k) => `<rect x="${k * 100 + (r % 2) * 50}" y="${650 + r * 28}" width="48" height="24" fill="${(r + k) % 2 ? p.accent : p.accent2}"/>`).join('')).join('')}
      </g>
      <g transform="translate(1040 200) rotate(10)">
        <circle cx="0" cy="0" r="74" fill="${p.accent}" opacity=".85"/>
        <path d="M-74 -14 H74 M-74 18 H74 M-30 -72 C-8 -30 -8 30 -30 72 M26 -70 C50 -26 50 26 26 70" stroke="${p.bg1}" stroke-width="4" fill="none" opacity=".35"/>
      </g>
      <g opacity=".8">
        <ellipse cx="850" cy="90" rx="76" ry="22" fill="${p.accent2}" opacity=".55"/>
        <ellipse cx="930" cy="88" rx="58" ry="18" fill="${p.accent2}" opacity=".4"/>
        <ellipse cx="290" cy="90" rx="66" ry="18" fill="${p.accent2}" opacity=".4"/>
      </g>
      ${[[80, 320, 5], [380, 180, 4], [560, 100, 6], [700, 240, 3], [880, 360, 4], [1130, 430, 5], [460, 400, 3]].map(([x, y, r]) => spark(x, y, r, p.accent, 'opacity=".8"')).join('')}
      ${star(980, 110, 11, p.accent)}${star(420, 70, 8, p.accent2)}${star(1140, 320, 9, p.accent)}`;
  } else if (id === 'sugar-parade') {
    scene = `
      <g opacity=".2">
        ${Array.from({ length: 9 }, (_, k) => `<path d="M${-200 + k * 190} 800 L${280 + k * 190} 0" stroke="${k % 2 ? p.accent : p.accent2}" stroke-width="34"/>`).join('')}
      </g>
      <circle cx="1040" cy="170" r="130" fill="none" stroke="${p.accent}" stroke-width="22" opacity=".55" stroke-dasharray="26 18"/>
      <circle cx="1040" cy="170" r="130" fill="${p.glow}" opacity=".25"/>
      <g>
        <ellipse cx="200" cy="150" rx="46" ry="56" fill="${p.accent}" opacity=".85"/>
        <path d="M190 198 l10 14 10 -14 z" fill="${p.accent}" opacity=".85"/>
        <ellipse cx="300" cy="250" rx="36" ry="44" fill="${p.accent2}" opacity=".8"/>
        <path d="M292 288 l8 12 8 -12 z" fill="${p.accent2}" opacity=".8"/>
        <ellipse cx="110" cy="270" rx="30" ry="38" fill="${p.glow}" opacity=".75"/>
        <path d="M104 302 l6 10 6 -10 z" fill="${p.glow}" opacity=".75"/>
        <path d="M200 210 C240 280 240 330 160 420" fill="none" stroke="#fff" stroke-width="2" opacity=".45"/>
        <path d="M300 300 C320 360 280 420 220 470" fill="none" stroke="#fff" stroke-width="2" opacity=".45"/>
        <path d="M110 312 C120 370 130 410 150 450" fill="none" stroke="#fff" stroke-width="2" opacity=".45"/>
      </g>
      ${[[520, 110, 14], [720, 240, 10], [900, 90, 12], [1130, 380, 10], [420, 380, 8]].map(([x, y, r]) => star(x, y, r, p.accent, 'opacity=".85"')).join('')}
      ${[[620, 180, 9], [820, 340, 7], [360, 80, 8]].map(([x, y, r]) => spark(x, y, r, '#fff', 'opacity=".75"')).join('')}`;
  } else if (id === 'neon-rain') {
    scene = `
      <g stroke="${p.accent2}" stroke-width="2.4" opacity=".38" stroke-linecap="round">
        ${Array.from({ length: 30 }, (_, k) => {
          const x = (k * 97 + 40) % 1200;
          const y = (k * 131 + 30) % 560;
          const len = 26 + (k % 4) * 12;
          return `<path d="M${x} ${y} l-12 ${len}"/>`;
        }).join('')}
      </g>
      <g transform="translate(958 242) rotate(-4)">
        <rect x="-150" y="-58" width="300" height="116" rx="20" fill="rgba(4,10,24,.5)" stroke="${p.accent}" stroke-width="4"/>
        <rect x="-150" y="-58" width="300" height="116" rx="20" fill="none" stroke="${p.glow}" stroke-width="12" opacity=".25"/>
        <text x="0" y="-6" text-anchor="middle" font-family="${FONT_DISPLAY}" font-weight="900" font-size="44" fill="${p.accent}" letter-spacing="8">NEON</text>
        <text x="0" y="38" text-anchor="middle" font-family="${FONT_DISPLAY}" font-weight="900" font-size="44" fill="${p.accent2}" letter-spacing="16">RAIN</text>
      </g>
      <g stroke="${p.glow}" stroke-width="3" fill="none" opacity=".45">
        <ellipse cx="600" cy="690" rx="150" ry="26"/><ellipse cx="600" cy="690" rx="86" ry="14"/>
        <ellipse cx="300" cy="740" rx="110" ry="18"/><ellipse cx="960" cy="730" rx="130" ry="20"/>
      </g>
      <path d="M0 690 C220 660 380 730 620 690 C840 654 1000 720 1200 686" fill="none" stroke="${p.accent}" stroke-width="3" opacity=".4"/>
      ${[[120, 120, 8], [370, 190, 6], [700, 90, 7], [1140, 420, 6], [80, 360, 5]].map(([x, y, r]) => spark(x, y, r, p.accent2, 'opacity=".75"')).join('')}`;
  } else if (id === 'cloud-tea') {
    scene = `
      <g fill="${p.accent}" opacity=".22">
        <ellipse cx="200" cy="160" rx="130" ry="54"/><ellipse cx="300" cy="190" rx="100" ry="42"/><ellipse cx="130" cy="200" rx="80" ry="36"/>
        <ellipse cx="1010" cy="130" rx="140" ry="52"/><ellipse cx="910" cy="160" rx="90" ry="38"/><ellipse cx="1100" cy="170" rx="80" ry="34"/>
        <ellipse cx="640" cy="70" rx="100" ry="36"/>
      </g>
      <g transform="translate(1000 260) rotate(6)">
        <ellipse cx="0" cy="40" rx="86" ry="22" fill="rgba(0,0,0,.22)"/>
        <path d="M-64 -30 H64 C64 26 32 44 0 44 C-32 44 -64 26 -64 -30 Z" fill="${p.accent}" opacity=".9"/>
        <path d="M-64 -30 H64" stroke="${p.glow}" stroke-width="7" stroke-linecap="round"/>
        <path d="M62 0 C96 -2 98 34 62 32" fill="none" stroke="${p.accent}" stroke-width="8" opacity=".85"/>
        <path d="M-36 -40 C-30 -58 -40 -66 -34 -82 M-8 -40 C-2 -60 -12 -68 -6 -86 M22 -40 C28 -58 18 -66 24 -82" fill="none" stroke="#fff" stroke-width="4" opacity=".55" stroke-linecap="round"/>
        <circle cx="-84" cy="26" r="14" fill="${p.accent2}"/><circle cx="84" cy="44" r="11" fill="${p.glow}"/>
      </g>
      ${[[460, 200, 20], [760, 320, 16], [1120, 470, 18], [300, 420, 14]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${p.accent2}" opacity=".32"/>`).join('')}
      ${[[500, 140, 10], [800, 130, 8], [1120, 100, 9], [680, 380, 7]].map(([x, y, r]) => spark(x, y, r, p.accent, 'opacity=".8"')).join('')}
      ${[[560, 470, 11], [180, 330, 9], [900, 430, 8]].map(([x, y, r]) => star(x, y, r, p.accent2, 'opacity=".75"')).join('')}`;
  } else if (id === 'retro-diner') {
    scene = `
      <g opacity=".28">
        ${Array.from({ length: 8 }, (_, r) => Array.from({ length: 16 }, (_, k) => `<rect x="${k * 80 + (r % 2) * 40}" y="${640 + r * 22}" width="40" height="22" fill="${(r + k) % 2 ? p.accent : p.accent2}"/>`).join('')).join('')}
      </g>
      <g transform="translate(950 220) rotate(-5)">
        <rect x="-160" y="-66" width="320" height="132" rx="26" fill="rgba(20,8,6,.55)" stroke="${p.accent}" stroke-width="5"/>
        <rect x="-160" y="-66" width="320" height="132" rx="26" fill="none" stroke="${p.glow}" stroke-width="15" opacity=".28"/>
        <text x="0" y="-6" text-anchor="middle" font-family="${FONT_DISPLAY}" font-weight="900" font-size="54" fill="${p.accent}" letter-spacing="8">DINER</text>
        <text x="0" y="34" text-anchor="middle" font-family="${FONT_DISPLAY}" font-weight="800" font-size="17" fill="${p.accent2}" letter-spacing="7">OPEN ALL NIGHT</text>
      </g>
      <g transform="translate(210 260)">
        <rect x="-86" y="-130" width="172" height="230" rx="30" fill="rgba(20,8,6,.5)" stroke="${p.accent2}" stroke-width="4"/>
        <path d="M-86 0 A86 86 0 0 1 86 0 Z" fill="${p.accent}" opacity=".28"/>
        <circle cx="0" cy="36" r="46" fill="none" stroke="${p.accent}" stroke-width="5"/>
        <circle cx="0" cy="36" r="16" fill="${p.accent}"/>
        <path d="M-52 82 H52 M-40 96 H40" stroke="${p.accent2}" stroke-width="4" opacity=".65"/>
        ${spark(-52, -70, 7, '#fff')}${spark(58, -90, 5, p.accent)}
      </g>
      ${[[470, 110, 9], [660, 220, 6], [1120, 360, 8], [760, 90, 6]].map(([x, y, r]) => star(x, y, r, p.accent, 'opacity=".8"')).join('')}
      ${[[380, 300, 6], [560, 380, 5], [1140, 120, 6], [840, 330, 5]].map(([x, y, r]) => spark(x, y, r, p.accent2, 'opacity=".8"')).join('')}`;
  } else if (id === 'street-bazaar') {
    scene = `
      <path d="M0 0 H1200 V120 C980 90 760 130 560 100 C360 74 180 116 0 96 Z" fill="rgba(0,0,0,.25)"/>
      <g>
        <path d="M0 90 C240 150 520 150 760 96 C960 54 1100 66 1200 90" fill="none" stroke="${p.accent}" stroke-width="3" opacity=".55"/>
        ${Array.from({ length: 9 }, (_, k) => `<g transform="translate(${80 + k * 130} ${118 + Math.sin(k * 0.9) * 28})"><rect x="-16" y="-26" width="32" height="42" rx="12" fill="${k % 2 ? p.accent : p.accent2}" opacity=".9"/><rect x="-12" y="-22" width="24" height="34" rx="9" fill="${p.glow}" opacity=".5"/><path d="M0 16 v12" stroke="${p.accent}" stroke-width="3"/></g>`).join('')}
      </g>
      <g transform="translate(200 470)">
        <path d="M-130 0 L-100 -128 H100 L130 0 Z" fill="${p.accent}" opacity=".22"/>
        <path d="M-130 0 L-100 -128 H100 L130 0 Z" fill="none" stroke="${p.accent}" stroke-width="4"/>
        ${Array.from({ length: 6 }, (_, k) => `<path d="M${-100 + k * 33} -128 L${-115 + k * 38} 0" stroke="${k % 2 ? p.accent2 : p.accent}" stroke-width="20" opacity=".5"/>`).join('')}
        <rect x="-110" y="0" width="220" height="16" rx="6" fill="${p.accent2}" opacity=".7"/>
      </g>
      <g transform="translate(960 500)">
        <ellipse cx="0" cy="0" rx="150" ry="24" fill="rgba(0,0,0,.3)"/>
        <rect x="-110" y="-22" width="220" height="22" rx="8" fill="${p.accent}" opacity=".55"/>
        ${[[-80, -46, 26], [-30, -56, 32], [26, -50, 28], [74, -42, 24]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${p.accent2}" opacity=".75"/><circle cx="${x - 6}" cy="${y - 6}" r="${r * 0.34}" fill="#fff" opacity=".35"/>`).join('')}
      </g>
      ${[[470, 180, 9], [690, 120, 7], [1120, 200, 8], [840, 280, 6]].map(([x, y, r]) => spark(x, y, r, p.glow, 'opacity=".8"')).join('')}
      ${[[350, 80, 5], [560, 60, 4], [1040, 90, 5]].map(([x, y, r]) => star(x, y, r, p.accent, 'opacity=".85"')).join('')}`;
  } else if (id === 'orbit-camp') {
    scene = `
      <circle cx="990" cy="160" r="118" fill="${p.glow}" opacity=".26"/>
      <circle cx="990" cy="160" r="82" fill="${p.accent2}" opacity=".82"/>
      <ellipse cx="990" cy="160" rx="160" ry="34" fill="none" stroke="${p.accent}" stroke-width="7" opacity=".85" transform="rotate(-18 990 160)"/>
      <circle cx="900" cy="128" r="22" fill="${p.bg2}" opacity=".3"/><circle cx="1064" cy="200" r="30" fill="${p.bg2}" opacity=".26"/>
      ${[[90, 90, 4], [210, 200, 3], [330, 110, 5], [480, 60, 3], [640, 150, 4], [760, 70, 3], [1130, 80, 4], [1120, 320, 3], [420, 260, 3]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${p.accent}" opacity=".85"/>`).join('')}
      <g transform="translate(310 560)">
        <path d="M-150 60 L0 -160 L150 60 Z" fill="${p.accent}" opacity=".26"/>
        <path d="M-150 60 L0 -160 L150 60 Z" fill="none" stroke="${p.accent}" stroke-width="5"/>
        <path d="M0 -160 L0 60 M-60 -36 L60 -36" stroke="${p.accent}" stroke-width="4" opacity=".7"/>
        <path d="M-30 60 L0 -30 L30 60 Z" fill="${p.bg1}" opacity=".6"/>
      </g>
      <g transform="translate(840 600)">
        <path d="M-34 30 C-44 0 -22 -24 0 -24 C22 -24 44 0 34 30 Z" fill="${p.accent2}" opacity=".32"/>
        <path d="M0 -24 C-8 -52 -26 -70 -48 -82 M0 -24 C8 -52 26 -70 48 -82 M0 -24 C0 -54 4 -76 4 -96" fill="none" stroke="${p.accent}" stroke-width="5" stroke-linecap="round" opacity=".8"/>
        <path d="M-70 30 L72 30" stroke="${p.accent}" stroke-width="8" stroke-linecap="round"/>
        ${spark(0, -6, 10, p.accent)}${spark(-18, -24, 5, '#fff')}${spark(22, -18, 6, p.accent2)}
      </g>
      <text x="70" y="760" font-family="${FONT_DISPLAY}" font-weight="900" font-size="112" fill="none" stroke="${p.accent}" stroke-width="1.6" opacity=".12" letter-spacing="8">ORBIT CAMP</text>`;
  } else if (id === 'garden-party') {
    scene = `
      <circle cx="1010" cy="150" r="120" fill="${p.accent}" opacity=".28"/>
      <circle cx="1010" cy="150" r="70" fill="${p.accent}" opacity=".85"/>
      ${Array.from({ length: 8 }, (_, k) => {
        const a = (k / 8) * Math.PI * 2;
        return `<ellipse cx="${1010 + Math.cos(a) * 74}" cy="${150 + Math.sin(a) * 74}" rx="22" ry="11" fill="${p.accent}" opacity=".7" transform="rotate(${(a * 180) / Math.PI} ${1010 + Math.cos(a) * 74} ${150 + Math.sin(a) * 74})"/>`;
      }).join('')}
      <path d="M0 70 C220 130 420 40 620 92 C800 138 1000 60 1200 100" fill="none" stroke="${p.accent2}" stroke-width="3" opacity=".6"/>
      ${Array.from({ length: 11 }, (_, k) => `<path d="M${70 + k * 100} ${72 + Math.sin(k * 0.8) * 26} l18 34 l18 -34 Z" fill="${k % 2 ? p.accent2 : p.accent}" opacity=".78"/>`).join('')}
      <g opacity=".62">
        ${[[120, 640, 1], [240, 680, 0.8], [360, 640, 1.1], [480, 690, 0.7], [760, 660, 0.9], [880, 700, 1], [1080, 650, 0.8], [1140, 700, 1.05]].map(([x, y, s]) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 0 C-40 -10 -44 -44 -18 -58 C-24 -30 -8 -14 0 0 Z" fill="${p.glow}" opacity=".8"/><path d="M0 0 C40 -10 44 -44 18 -58 C24 -30 8 -14 0 0 Z" fill="${p.glow}" opacity=".62"/><path d="M0 0 C-10 -40 -4 -70 0 -92 C8 -68 10 -36 0 0 Z" fill="${p.glow}" opacity=".9"/><circle cx="0" cy="-52" r="13" fill="${p.accent2}"/><circle cx="0" cy="-52" r="5" fill="#ffe9a8"/><path d="M0 0 L0 46" stroke="${p.accent}" stroke-width="5" opacity=".7"/></g>`).join('')}
      </g>
      <g transform="translate(600 470)">
        <ellipse cx="0" cy="72" rx="170" ry="30" fill="rgba(0,0,0,.22)"/>
        <rect x="-150" y="-6" width="300" height="18" rx="8" fill="${p.accent}" opacity=".9"/>
        <rect x="-120" y="12" width="14" height="62" fill="${p.accent}" opacity=".6"/><rect x="106" y="12" width="14" height="62" fill="${p.accent}" opacity=".6"/>
        <path d="M-48 -10 C-56 -42 -30 -58 0 -58 C30 -58 56 -42 48 -10 Z" fill="${p.accent2}" opacity=".9"/>
        <path d="M48 -18 C72 -22 76 2 50 0" fill="none" stroke="${p.accent2}" stroke-width="8" opacity=".9"/>
        <path d="M-22 -68 C-14 -86 -26 -96 -18 -112 M8 -68 C16 -86 4 -96 12 -112" fill="none" stroke="#fff" stroke-width="4" opacity=".55" stroke-linecap="round"/>
        <circle cx="-86" cy="-16" r="16" fill="${p.accent}" opacity=".9"/><circle cx="88" cy="-14" r="14" fill="${p.accent2}" opacity=".85"/>
      </g>
      ${[[380, 150, 8], [680, 110, 6], [1120, 360, 8], [740, 300, 5], [470, 320, 6]].map(([x, y, r]) => spark(x, y, r, '#fff', 'opacity=".75"')).join('')}`;
  } else {
    scene = `${star(1000, 150, 26, p.accent, 'opacity=".35"')}${star(180, 200, 16, p.accent2, 'opacity=".4"')}`;
  }
  return `<svg viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">${common}${scene}</svg>`;
}

/* ================================================================== *
 * 5. 图标 / 模板
 * ================================================================== */
const ICONS = {
  hanger: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5.2a2.4 2.4 0 1 1 2.4 2.4c-.8 0-1.4.5-1.4 1.4v1.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M12 10.2 2.8 16.4a1.3 1.3 0 0 0 .7 2.4h17a1.3 1.3 0 0 0 .7-2.4Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
  heart: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 20.5C6 16.6 3 13.4 3 9.4A4.9 4.9 0 0 1 12 6.7a4.9 4.9 0 0 1 9 2.7c0 4-3 7.2-9 11.1Z" fill="currentColor"/><path d="M8.2 8.4c.9-1 2.1-1 3-.4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".7"/></svg>`,
  crown: `<svg viewBox="0 0 32 28" aria-hidden="true" focusable="false"><path d="M4 22 2 7l8 6 6-10 6 10 8-6-2 15Z" fill="currentColor"/><rect x="4" y="22" width="24" height="5" rx="2.5" fill="currentColor"/><circle cx="16" cy="12" r="1.8" fill="#fff" opacity=".7"/></svg>`,
  star: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 2.6 2.8 6 6.6.8-4.9 4.5 1.3 6.5L12 17.2l-5.8 3.2 1.3-6.5L2.6 9.4l6.6-.8Z" fill="currentColor"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="4.5" y="10.5" width="15" height="10.5" rx="3" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2.6"/></svg>`,
  arrow: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 12h15M13 5.5 19.5 12 13 18.5" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  check: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m4.5 12.5 5 5L19.5 6.5" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  spark: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 1.8c.7 6 3.4 8.7 10.2 10.2C15.4 13.5 12.7 16.2 12 22.2 11.3 16.2 8.6 13.5 1.8 12 8.6 10.5 11.3 7.8 12 1.8Z" fill="currentColor"/></svg>`,
  tab_hair: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 20c0-8 2-15 8-15 5 0 7 4 7 8 0 4-2 7-5 7-2 0-3-1.5-3-3 0-2 1.5-3 3-3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M9.5 7.5c1.4-1 3.4-1.2 5-.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity=".65"/></svg>`,
  tab_top: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8.5 4.5 5 6.5 2.5 10l3 2 1.5-1.5V20h10v-9.5L18.5 12l3-2L19 6.5l-3.5-2c-.6 1.8-2 3-3.5 3s-2.9-1.2-3.5-3Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
  tab_bottom: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 3.5h8l1 4.5-2 12H9L7 8Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M8 8h8M9.6 12.5h4.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity=".7"/></svg>`,
  tab_shoes: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 5v8.5C4 14.5 2.5 16.5 2.5 19H21c.3-2.6-1.7-4.3-4.3-5.1L14 9l-2.5 2.5H9V5Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M2.5 19.5H21" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  tab_accessory: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 2.5 2.6 5.6 6.1.8-4.5 4.2 1.2 6L12 16.1 6.6 19.1l1.2-6L3.3 8.9l6.1-.8Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
};

function template() {
  return `
  ${defsSvg()}
  <div class="sl-bg" aria-hidden="true"></div>
  <div class="sl-grain" aria-hidden="true"></div>
  <div class="sl-vignette" aria-hidden="true"></div>
  <header class="sl-hud">
    <div class="sl-brand">
      <span class="sl-brand__mark" aria-hidden="true">${ICONS.hanger}</span>
      <span class="sl-brand__txt"><strong>霓虹衣橱</strong><em>STYLE LAB</em></span>
      <span class="sl-brand__chip">2P 穿搭对决</span>
    </div>
    <div class="sl-steps" aria-hidden="true"></div>
    <div class="sl-hud__right">
      <div class="sl-scoremini" aria-label="累计总分"></div>
      <div class="sl-clock" aria-label="倒计时">
        <svg class="sl-clock__ring" viewBox="0 0 52 52" aria-hidden="true">
          <circle class="sl-clock__track" cx="26" cy="26" r="21"/>
          <circle class="sl-clock__prog" cx="26" cy="26" r="21"/>
        </svg>
        <span class="sl-clock__num">45</span>
        <span class="sl-clock__lbl">准备</span>
      </div>
    </div>
  </header>
  <main class="sl-main">
    <section class="sl-look" aria-label="主题与你的造型">
      <div class="sl-copy">
        <div class="sl-copy__kicker"><span class="sl-copy__round">ROUND 1</span><i>/ 3</i><span class="sl-copy__theme">THEME</span></div>
        <h1 class="sl-theme-name">月面约会</h1>
        <div class="sl-theme-en">MOON DATE</div>
        <p class="sl-theme-desc"></p>
        <div class="sl-theme-tags"><span class="sl-lab">主题标签</span><div class="sl-theme-tags__list"></div></div>
        <div class="sl-fit" aria-label="当前主题契合">
          <span class="sl-fit__lbl">当前契合</span>
          <span class="sl-fit__segs" aria-hidden="true"></span>
          <b class="sl-fit__val">+0</b>
        </div>
        <div class="sl-spirit" aria-label="灵感卡">
          <div class="sl-spirit__head">
            <span class="sl-spirit__kicker">灵感卡 <em>INSPIRATION</em></span>
            <span class="sl-spirit__reward" data-sl="spirit-reward">+0</span>
          </div>
          <b class="sl-spirit__name" data-sl="spirit-name">复古回潮</b>
          <p class="sl-spirit__desc" data-sl="spirit-desc"></p>
          <div class="sl-spirit__foot">
            <span class="sl-spirit__state" data-sl="spirit-state"></span>
            <button type="button" class="sl-reroll" data-sl="reroll"><span>换一张</span><i data-sl="reroll-left">1</i></button>
          </div>
        </div>
        <div class="sl-jury" aria-label="评审团">
          <span class="sl-jury__lbl">评审团 <em>JURY</em></span>
          <div class="sl-jury__list" data-sl="jury-list"></div>
        </div>
      </div>
      <div class="sl-figure">
        <div class="sl-halo" aria-hidden="true"><i></i><i></i><i></i></div>
        <div class="sl-model" role="img" aria-label="你的模特造型"></div>
        <div class="sl-oppchip"><i aria-hidden="true"></i><span>对手</span><b>未定妆</b></div>
        <div class="sl-plate">
          <span class="sl-plate__who"><i aria-hidden="true"></i><b>你</b><span class="sl-plate__name"></span></span>
          <span class="sl-plate__state">未定妆</span>
        </div>
        <div class="sl-figure__hint">点模特身上的部位可切换分类</div>
      </div>
    </section>
    <section class="sl-wardrobe" aria-label="衣橱">
      <div class="sl-wardrobe__top">
        <div class="sl-tabs" role="tablist" aria-label="部位分类"></div>
        <span class="sl-wardrobe__tag">FITTING ROOM · 试衣间</span>
      </div>
      <div class="sl-options" role="tabpanel"></div>
      <div class="sl-colors">
        <span class="sl-colors__label">主色 <em>MAIN COLOR</em></span>
        <div class="sl-colors__list" role="group" aria-label="主色"></div>
        <span class="sl-colors__hint">同色 → 双方各 +20 默契</span>
      </div>
      <div class="sl-locked" hidden>
        <div class="sl-locked__stamp"><span>${ICONS.lock}</span>已定妆<em>LOCKED IN</em></div>
        <p class="sl-locked__msg">造型已锁定，等对手定妆或时间到自动揭晓</p>
        <div class="sl-locked__fit">本回合主题契合 <b>+0</b></div>
      </div>
    </section>
  </main>
  <footer class="sl-actions">
    <div class="sl-actions__hint">每件命中 1 个主题标签 +10，单件最多 +20；外套与 5 个部位同规则，灵感卡满足 +8～12；45 秒到自动定妆并用默认款补齐</div>
    <button type="button" class="sl-seal">
      <span class="sl-seal__star" aria-hidden="true">${ICONS.spark}</span>
      <span class="sl-seal__txt">定妆</span>
      <small>LOCK IN</small>
    </button>
  </footer>
  <div class="sl-reveal" hidden>
    <div class="sl-reveal__scrim"></div>
    <div class="sl-reveal__inner">
      <header class="sl-reveal__head">
        <div class="sl-reveal__title">
          <span class="sl-reveal__kicker"></span>
          <h2 class="sl-reveal__theme"></h2>
        </div>
        <div class="sl-reveal__syn" data-on="0">
          <span class="sl-reveal__synico" aria-hidden="true">${ICONS.heart}</span>
          <span class="sl-reveal__syntxt"></span>
          <span class="sl-reveal__synsw" aria-hidden="true"></span>
        </div>
        <div class="sl-reveal__timer">
          <div class="sl-reveal__timerlbl"><span>自动进入下一回合</span> <b class="sl-reveal__sec">7</b><i>s</i></div>
          <div class="sl-reveal__bar"><i></i></div>
        </div>
      </header>
      <div class="sl-final" hidden></div>
      <div class="sl-verdict" data-sl="verdict" hidden></div>
      <div class="sl-reveal__cards"></div>
      <div class="sl-juryboard" data-sl="juryboard" hidden></div>
      <footer class="sl-reveal__foot">
        <div class="sl-reveal__cum"></div>
        <button type="button" class="sl-next"><span class="sl-next__txt">下一回合</span><span class="sl-next__arrow" aria-hidden="true">${ICONS.arrow}</span></button>
      </footer>
    </div>
    <div class="sl-fx" aria-hidden="true"></div>
    <div class="sl-confetti" aria-hidden="true"></div>
  </div>
  <div class="sl-toast" role="status" aria-live="polite" hidden></div>
  <div class="sl-announce" aria-hidden="true"></div>`;
}

/* ================================================================== *
 * 6. 渲染器
 * ================================================================== */
export default {
  id: 'style-lab',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage || typeof stage.appendChild !== 'function') throw new Error('style-lab: ctx.stage is required');
    const net = ctx.net || {};
    const audioEngine = (ctx && ctx.audio) || sharedAudio;
    const mySlot = ctx.mySlot === 1 ? 1 : 0;
    const oppSlot = 1 - mySlot;
    const rawPlayers = Array.isArray(ctx.players) ? ctx.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && Number(x.slot) === slot);
      const raw = p && typeof p.name === 'string' ? p.name.trim().slice(0, 16) : '';
      return raw || (slot === 0 ? '玩家一号' : '玩家二号');
    });
    const reducedMotion = (() => {
      try {
        return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      } catch {
        return false;
      }
    })();

    const sfx = (name, opts) => {
      try {
        audioEngine.sfx && audioEngine.sfx(name, opts);
      } catch {
        /* 音效失败不影响游戏 */
      }
    };
    const send = (payload) => {
      try {
        if (net && typeof net.sendInput === 'function') net.sendInput(payload);
      } catch {
        /* ignore */
      }
    };
    try {
      audioEngine.startMusic && audioEngine.startMusic('ink');
    } catch {
      /* App 已在 game:start 时切到 ink 音乐 */
    }

    /* ---------------- DOM ---------------- */
    const root = document.createElement('div');
    root.className = 'sl';
    root.dataset.phase = 'boot';
    root.dataset.round = '1';
    root.dataset.mine = String(mySlot);
    root.dataset.tab = 'hair';
    root.dataset.sealed = '0';
    root.dataset.oppSealed = '0';
    root.dataset.urgent = '0';
    root.dataset.reveal = '0';
    root.innerHTML = template();
    stage.appendChild(root);

    const $ = (sel) => root.querySelector(sel);
    const el = {
      bg: $('.sl-bg'),
      steps: $('.sl-steps'),
      scoremini: $('.sl-scoremini'),
      clock: $('.sl-clock'),
      clockNum: $('.sl-clock__num'),
      clockLbl: $('.sl-clock__lbl'),
      clockProg: $('.sl-clock__prog'),
      copyRound: $('.sl-copy__round'),
      copyTheme: $('.sl-copy__theme'),
      themeName: $('.sl-theme-name'),
      themeEn: $('.sl-theme-en'),
      themeDesc: $('.sl-theme-desc'),
      themeTags: $('.sl-theme-tags__list'),
      fitSegs: $('.sl-fit__segs'),
      fitVal: $('.sl-fit__val'),
      fit: $('.sl-fit'),
      model: $('.sl-model'),
      plateName: $('.sl-plate__name'),
      plateWho: $('.sl-plate__who'),
      plateState: $('.sl-plate__state'),
      oppChip: $('.sl-oppchip'),
      oppChipTxt: $('.sl-oppchip b'),
      tabs: $('.sl-tabs'),
      options: $('.sl-options'),
      colors: $('.sl-colors__list'),
      locked: $('.sl-locked'),
      lockedFit: $('.sl-locked__fit b'),
      actionsHint: $('.sl-actions__hint'),
      sealBtn: $('.sl-seal'),
      sealTxt: $('.sl-seal__txt'),
      sealSmall: $('.sl-seal small'),
      reveal: $('.sl-reveal'),
      revealKicker: $('.sl-reveal__kicker'),
      revealTheme: $('.sl-reveal__theme'),
      revealSyn: $('.sl-reveal__syn'),
      revealSynTxt: $('.sl-reveal__syntxt'),
      revealSynSw: $('.sl-reveal__synsw'),
      revealTimer: $('.sl-reveal__timer'),
      revealTimerLbl: $('.sl-reveal__timerlbl span'),
      revealSec: $('.sl-reveal__sec'),
      revealBar: $('.sl-reveal__bar i'),
      final: $('.sl-final'),
      cards: $('.sl-reveal__cards'),
      cum: $('.sl-reveal__cum'),
      nextBtn: $('.sl-next'),
      nextTxt: $('.sl-next__txt'),
      fx: $('.sl-fx'),
      confetti: $('.sl-confetti'),
      toast: $('.sl-toast'),
      announce: $('.sl-announce'),
    };
    el.juryList = $('[data-sl="jury-list"]');
    el.spiritName = $('[data-sl="spirit-name"]');
    el.spiritDesc = $('[data-sl="spirit-desc"]');
    el.spiritReward = $('[data-sl="spirit-reward"]');
    el.spiritState = $('[data-sl="spirit-state"]');
    el.rerollBtn = $('[data-sl="reroll"]');
    el.rerollLeft = $('[data-sl="reroll-left"]');
    el.verdict = $('[data-sl="verdict"]');
    el.juryboard = $('[data-sl="juryboard"]');

    /* ---------------- 状态 ---------------- */
    const S = {
      everSnap: false,
      phase: 'prep',
      round: 1,
      totalRounds: TOTAL_ROUNDS,
      theme: FALLBACK_THEME,
      phaseMs: ROUND_MS,
      phaseT: 0,
      anchorPerf: performance.now(),
      sealed: [false, false],
      ready: [false, false],
      finaleReady: [false, false],
      finaleAvailable: false,
      finaleStarted: false,
      spiritCard: null,
      judges: JUDGE_META.map((j) => ({ ...j, tags: j.tags.slice(), colors: j.colors.slice() })),
      rerolls: [1, 1],
      grandTotals: [0, 0],
      me: { name: names[mySlot], selections: [0, 0, 0, 0, 0], color: 0, layer: -1, sealed: false, ready: false, rerollsLeft: 1 },
      opp: { name: names[oppSlot], sealed: false, ready: false },
      history: [],
      totals: [0, 0],
      themeTotals: [0, 0],
      synergyTotals: [0, 0],
      reveal: null,
      winner: null,
      tab: 'hair',
      pendingSeal: false,
      pendingNext: false,
      pendingFinale: false,
      pendingReroll: false,
      localPending: { picks: {}, color: null, layer: null, sealAt: 0 },
      tabKey: '',
      themeKey: '',
      prepKey: '',
      revealKey: '',
      scoreKey: '',
      stepsKey: '',
      shownRevealRound: 0,
      lastSec: null,
      lastFitKey: '',
      overHandled: false,
    };

    /* ---------------- 计时器 / rAF 清理 ---------------- */
    const timers = new Set();
    const later = (fn, ms) => {
      const id = setTimeout(() => {
        timers.delete(id);
        if (destroyed) return;
        try {
          fn();
        } catch {
          /* ignore */
        }
      }, ms);
      timers.add(id);
      return id;
    };
    let destroyed = false;
    let rafId = 0;
    let toastTimer = 0;
    let announceTimer = 0;
    let countRaf = 0;
    let clockRaf = 0;
    const countRafs = new Set();

    /* ---------------- 主题变量 ---------------- */
    function applyThemeVars() {
      const p = (S.theme && S.theme.palette) || FALLBACK_PALETTE;
      const st = root.style;
      st.setProperty('--th-bg1', p.bg1 || FALLBACK_PALETTE.bg1);
      st.setProperty('--th-bg2', p.bg2 || FALLBACK_PALETTE.bg2);
      st.setProperty('--th-glow', p.glow || FALLBACK_PALETTE.glow);
      st.setProperty('--th-accent', p.accent || FALLBACK_PALETTE.accent);
      st.setProperty('--th-accent2', p.accent2 || FALLBACK_PALETTE.accent2);
      st.setProperty('--th-ink', p.ink || FALLBACK_PALETTE.ink);
      st.setProperty('--me-c', PLAYER_COLORS[mySlot]);
      st.setProperty('--opp-c', PLAYER_COLORS[oppSlot]);
      st.setProperty('--me-soft', PLAYER_SOFTS[mySlot]);
      st.setProperty('--opp-soft', PLAYER_SOFTS[oppSlot]);
    }

    /* ---------------- 主题文案 / 背景 / 步骤 ---------------- */
    function renderThemeChrome() {
      applyThemeVars();
      const th = S.theme;
      el.copyRound.textContent = `ROUND ${S.round}`;
      el.themeName.textContent = th.name || '';
      el.themeEn.textContent = th.en || '';
      el.themeDesc.textContent = th.desc || th.tagline || '';
      el.themeTags.innerHTML = (th.tags || []).map((t) => `<span class="sl-tag-hit"><i aria-hidden="true">${ICONS.star}</i>${esc(t)}</span>`).join('');
      el.bg.innerHTML = backdropSvg(th);
      root.dataset.theme = th.id || '';
      // 步骤条：已完成回合显示主题名，当前回合高亮，未开始显示 ???；终场开启后显示 4 步
      const done = new Map((S.history || []).map((h) => [h.round, h]));
      const curName = S.phase === 'prep' || S.phase === 'reveal' ? th.name : '';
      const stepCount = S.finaleStarted || S.totalRounds >= MAX_ROUNDS ? MAX_ROUNDS : TOTAL_ROUNDS;
      let html = '';
      for (let r = 1; r <= stepCount; r += 1) {
        const doneH = done.get(r);
        const isCur = r === S.round;
        const isFinale = r === FINALE_ROUND;
        const state = isCur ? 'current' : doneH ? 'done' : 'upcoming';
        const label = doneH ? doneH.themeName || `第 ${r} 回合` : isCur ? curName || `第 ${r} 回合` : isFinale ? '终场大秀' : '???';
        html += `<div class="sl-step is-${state}${doneH ? ' is-done' : ''}${isFinale ? ' is-finale' : ''}" data-round="${r}">
          <i class="sl-step__no">${isFinale ? '★' : `0${r}`}</i>
          <span class="sl-step__nm">${esc(label)}</span>
          ${doneH && Array.isArray(doneH.grandTotal || doneH.total) ? `<b class="sl-step__sc">+${Number((doneH.grandTotal || doneH.total)[mySlot]) || 0}</b>` : ''}
        </div>`;
      }
      el.steps.innerHTML = html;
    }

    /* ---------------- 总分小条（显示「基础 + 评审 + 灵感」的累计总分） ---------------- */
    function renderScoreMini() {
      const [a, b] = S.grandTotals && S.grandTotals.length ? S.grandTotals : S.totals;
      el.scoremini.innerHTML = `
        <span class="sl-scoremini__me"><i aria-hidden="true"></i>我<b>${Number(a) || 0}</b></span>
        <em aria-hidden="true">:</em>
        <span class="sl-scoremini__opp"><b>${Number(b) || 0}</b>对手<i aria-hidden="true"></i></span>`;
    }

    /* ---------------- 灵感卡 / 评审团（准备阶段） ---------------- */
    function sanitizeSpiritCard(raw) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null;
      return {
        id: raw.id,
        name: strOr(raw.name, '灵感卡'),
        desc: strOr(raw.desc, ''),
        reward: Math.max(0, Number(raw.reward) || 0),
        finale: raw.finale === true,
      };
    }

    function renderSpiritCard() {
      const c = S.spiritCard;
      if (!c) {
        el.spiritName.textContent = '本回合灵感卡';
        el.spiritDesc.textContent = '开局后公布';
        el.spiritReward.textContent = '+0';
        el.spiritState.textContent = '';
        el.rerollBtn.disabled = true;
        el.rerollLeft.textContent = String(S.rerolls[mySlot] || 0);
        return;
      }
      el.spiritName.textContent = `${c.finale ? '终场命题 · ' : ''}${c.name}`;
      el.spiritDesc.textContent = c.desc;
      el.spiritReward.textContent = `+${c.reward}`;
      const left = Number(S.me.rerollsLeft != null ? S.me.rerollsLeft : S.rerolls[mySlot]) || 0;
      el.rerollLeft.textContent = String(left);
      const locked = isLockedUI();
      el.rerollBtn.disabled = locked || left <= 0 || S.pendingReroll;
      el.spiritState.textContent = locked
        ? '已定妆 · 等揭晓判定'
        : S.pendingReroll
          ? '正在换一张…'
          : left > 0
            ? '满足条件即得灵感分（每人每局 1 次重抽）'
            : '重抽机会已用完';
      root.dataset.spirit = c.id || '';
    }

    function renderJury() {
      if (!el.juryList) return;
      const list = Array.isArray(S.judges) && S.judges.length ? S.judges : JUDGE_META;
      el.juryList.innerHTML = list
        .map((j) => {
          const tags = (j.tags || []).slice(0, 3).map((t) => `<i>${esc(t)}</i>`).join('');
          return `<span class="sl-judge" style="--jc:${esc(j.accent || '#ffd166')}" title="${esc(j.motto || '')} · 偏好 ${esc((j.tags || []).join(' / '))} · 权重 ×${Number(j.weight) || 1}">
            <b class="sl-judge__name">${esc(j.name || '')}</b>
            <em class="sl-judge__title">${esc(j.title || '')} · ×${Number(j.weight) || 1}</em>
            <span class="sl-judge__tags">${tags}</span>
          </span>`;
        })
        .join('');
    }

    /* ---------------- 衣橱：部位 Tab ---------------- */
    function renderTabs() {
      el.tabs.innerHTML = TAB_META.map((p) => {
        const active = p.key === S.tab;
        const isOuter = p.key === LAYER_KEY;
        const ico = isOuter ? `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8.5 4.5 5 6.5 2.5 10l3 2 1.5-1.5V20h10v-9.5L18.5 12l3-2L19 6.5l-3.5-2c-.6 1.8-2 3-3.5 3s-2.9-1.2-3.5-3Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9 10.5 12 14l3-3.5M12 14v5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>` : ICONS[`tab_${p.key}`];
        return `<button type="button" class="sl-tab${active ? ' is-active' : ''}${isOuter ? ' sl-tab--outer' : ''}" role="tab" aria-selected="${active}" data-cat="${p.key}" tabindex="${active ? '0' : '-1'}">
          <span class="sl-tab__ico" aria-hidden="true">${ico}</span>
          <span class="sl-tab__cn">${p.label}</span>
          <em class="sl-tab__en">${p.en}</em>
        </button>`;
      }).join('');
      root.dataset.tab = S.tab;
    }

    /* ---------------- 衣橱：单品卡片 ---------------- */
    function isLockedUI() {
      return S.me.sealed || S.pendingSeal;
    }

    function renderOptions() {
      const cat = S.tab;
      const isOuter = cat === LAYER_KEY;
      const items = isOuter ? LAYERS_CATALOG : CATALOG[cat] || [];
      const locked = isLockedUI();
      const partIndex = PART_KEYS.indexOf(cat);
      const selIdx = isOuter ? ciLayer(S.me.layer) : ci(S.me.selections[partIndex]);
      el.options.setAttribute('aria-label', `${PART_LABEL[cat] || cat}选项`);
      el.options.classList.toggle('sl-options--outer', isOuter);
      let html = '';
      if (isOuter) {
        const none = ciLayer(S.me.layer) === -1;
        html += `<button type="button" class="sl-opt sl-opt--none${none ? ' is-selected' : ''}" data-cat="outer" data-idx="-1" aria-pressed="${none}" title="不穿外套：0 分，但不会拖累任何标签条件"${locked ? ' disabled' : ''}>
          <span class="sl-opt__art sl-opt__art--none" aria-hidden="true"><svg viewBox="0 0 320 400" xmlns="http://www.w3.org/2000/svg"><circle cx="160" cy="200" r="96" fill="none" stroke="currentColor" stroke-width="5" stroke-dasharray="12 12" opacity=".5"/><path d="M120 200 H200" stroke="currentColor" stroke-width="8" stroke-linecap="round" opacity=".7"/></svg></span>
          <span class="sl-opt__tick" aria-hidden="true">${ICONS.check}</span>
          <span class="sl-opt__name">不穿外套</span>
          <span class="sl-opt__tags"><span class="sl-tag">可选部位</span></span>
        </button>`;
      }
      html += items
        .map((item, idx) => {
          const hit = hitsFor(S.theme, item);
          const selected = idx === selIdx;
          const tags = item.tags.map((t) => `<span class="sl-tag${hit.matched.includes(t) ? ' is-hit' : ''}">${esc(t)}</span>`).join('');
          const badge = hit.points > 0 ? `<span class="sl-opt__match" data-match="${hit.hits}">+${hit.points}</span>` : '';
          return `<button type="button" class="sl-opt${selected ? ' is-selected' : ''}" data-cat="${cat}" data-idx="${idx}" data-match="${hit.hits}" aria-pressed="${selected}" title="${esc(item.name)}：${esc(item.tags.join(' / '))}${hit.points ? `（命中 ${hit.matched.length} 个主题标签，+${hit.points}）` : '（未命中主题标签）'}"${locked ? ' disabled' : ''}>
            <span class="sl-opt__art" aria-hidden="true">${optionThumb(cat, idx, S.me.color)}</span>
            ${badge}
            <span class="sl-opt__tick" aria-hidden="true">${ICONS.check}</span>
            <span class="sl-opt__name">${esc(item.name)}</span>
            <span class="sl-opt__tags">${tags}</span>
          </button>`;
        })
        .join('');
      el.options.innerHTML = html;
    }

    /* ---------------- 衣橱：主色 ---------------- */
    function renderColors() {
      const locked = isLockedUI();
      let html = '';
      COLORS.forEach((c, idx) => {
        const active = ci(S.me.color) === idx;
        html += `<button type="button" class="sl-color${active ? ' is-selected' : ''}" data-idx="${idx}" aria-pressed="${active}" aria-label="主色 ${c.name}" title="${c.name}"${locked ? ' disabled' : ''}>
          <span class="sl-color__dot" style="--c:${c.main};--cl:${c.light};--cd:${c.dark}"></span>
        </button>`;
      });
      el.colors.innerHTML = html;
    }

    /* ---------------- 当前契合（5 部位 + 外套） ---------------- */
    function fitTotalNow() {
      const fit = fitFor(S.theme, S.fitSelections());
      const layerIdx = S.layerNow ? S.layerNow() : ciLayer(S.me.layer);
      const lh = layerHitsFor(S.theme, layerIdx);
      return { fit, layerIdx, layerHits: lh, total: fit.total + lh.points };
    }

    function renderFit({ updateSegs = true } = {}) {
      const { fit, layerIdx, layerHits, total } = fitTotalNow();
      el.fitVal.textContent = `+${total}`;
      el.fit.classList.toggle('is-max', total >= 120);
      const segCount = PART_KEYS.length + 1;
      if (updateSegs && el.fitSegs.children.length < segCount) {
        el.fitSegs.innerHTML = Array.from({ length: segCount }, () => `<span class="sl-fit__seg"><i></i><i></i></span>`).join('');
      }
      if (updateSegs) {
        Array.from(el.fitSegs.children).forEach((seg, i) => {
          const isOuter = i === PART_KEYS.length;
          const hits = isOuter ? layerHits.hits : fit.parts[i] ? fit.parts[i].hits : 0;
          seg.dataset.hits = String(hits);
          seg.dataset.part = isOuter ? 'outer' : PART_KEYS[i];
          if (isOuter) {
            seg.title = layerIdx >= 0 ? `外套 ${layerHits.item ? layerHits.item.name : ''} +${layerHits.points}` : '外套：未穿';
            seg.classList.toggle('is-off', layerIdx < 0);
          } else {
            seg.title = `${PART_LABEL[PART_KEYS[i]]} +${hits * 10}`;
          }
        });
      }
      if (!el.locked.hidden) el.lockedFit.textContent = `+${total}`;
    }

    /* ---------------- 模特 ---------------- */
    function renderModel(changed = '') {
      const sel = S.fitSelections();
      const layerIdx = S.layerNow ? S.layerNow() : ciLayer(S.me.layer);
      el.model.innerHTML = modelSvg(sel, S.me.color, { changed, layer: layerIdx });
    }

    function updatePlate() {
      el.plateName.textContent = S.me.name || '你';
      el.plateWho.style.setProperty('--pc', PLAYER_COLORS[mySlot]);
      let state = '未定妆';
      if (S.me.sealed) state = '已定妆';
      else if (S.pendingSeal) state = '锁定中…';
      el.plateState.textContent = state;
      el.plateState.dataset.state = S.me.sealed ? 'sealed' : S.pendingSeal ? 'pending' : 'open';
    }

    function updateOppChip() {
      const sealed = !!S.opp.sealed;
      el.oppChip.classList.toggle('is-sealed', sealed);
      el.oppChipTxt.textContent = sealed ? '已定妆' : '未定妆';
      root.dataset.oppSealed = sealed ? '1' : '0';
    }

    function updateLocked() {
      const show = S.me.sealed;
      el.locked.hidden = !show;
      el.locked.classList.toggle('is-show', show);
      if (show) {
        const { total } = fitTotalNow();
        el.lockedFit.textContent = `+${total}`;
        el.locked.dataset.fit = String(total);
      }
    }

    function updateSealButton() {
      const sealed = S.me.sealed;
      const pending = S.pendingSeal && !sealed;
      el.sealBtn.disabled = sealed || pending;
      el.sealBtn.classList.toggle('is-sealed', sealed);
      el.sealBtn.classList.toggle('is-pending', pending);
      el.sealBtn.classList.toggle('is-waiting-opp', !sealed && !pending && !!S.opp.sealed);
      el.sealBtn.setAttribute('aria-disabled', String(sealed || pending));
      if (sealed) {
        el.sealTxt.textContent = S.opp.sealed ? '揭晓中…' : '已定妆';
        el.sealSmall.textContent = S.opp.sealed ? 'REVEALING' : 'WAITING FOR RIVAL';
      } else if (pending) {
        el.sealTxt.textContent = '锁定中…';
        el.sealSmall.textContent = 'LOCKING';
      } else {
        el.sealTxt.textContent = '定妆';
        el.sealSmall.textContent = 'LOCK IN';
      }
      // 提示文案
      let hint = '每件命中 1 个主题标签 +10，单件最多 +20；外套单独计分（+0～20），灵感卡满足即 +8～12；45 秒到自动定妆并用默认款补齐';
      if (S.me.sealed) hint = '造型已锁定，等对手定妆或时间到，马上揭晓两套造型、评审团打分与灵感判定';
      else if (pending) hint = '正在锁定你的造型…';
      else if (S.opp.sealed) hint = '对手已经定妆，就等你啦；锁定后立刻揭晓';
      el.actionsHint.textContent = hint;
      root.dataset.sealed = sealed ? '1' : '0';
    }

    /* ---------------- 准备阶段总渲染 ---------------- */
    function fitSelections() {
      // 合并本地乐观选择（避免快照回包前的短暂回跳）
      const sel = S.me.selections.slice();
      if (S.phase === 'prep' && !S.me.sealed) {
        for (const part of PART_KEYS) {
          const p = S.localPending.picks[part];
          if (p) sel[PART_KEYS.indexOf(part)] = p.idx;
        }
      }
      return sel;
    }
    // 把 fitSelections 暴露给 renderFit 使用（避免闭包顺序问题）
    S.fitSelections = fitSelections;
    // 外套：合并本地乐观选择（-1 = 不穿）
    function layerNow() {
      let layer = ciLayer(S.me.layer);
      if (S.phase === 'prep' && !S.me.sealed && S.localPending.layer) layer = ciLayer(S.localPending.layer.idx);
      return layer;
    }
    S.layerNow = layerNow;

    function prepKeyNow() {
      return [
        S.round,
        S.theme.id,
        S.tab,
        S.me.selections.join(','),
        S.me.color,
        layerNow(),
        S.me.sealed ? 1 : 0,
        S.pendingSeal ? 1 : 0,
        S.opp.sealed ? 1 : 0,
        S.pendingSeal ? 'p' : '',
        S.spiritCard ? S.spiritCard.id : '',
        S.rerolls.join(','),
        S.pendingReroll ? 'r' : '',
        S.finaleStarted ? 'F' : '',
      ].join('|');
    }

    function renderPrep() {
      renderTabs();
      renderOptions();
      renderColors();
      renderModel();
      renderFit();
      renderSpiritCard();
      renderJury();
      updateLocked();
      updateSealButton();
      updatePlate();
      updateOppChip();
      if (el.fitSegs.children.length < PART_KEYS.length + 1) {
        el.fitSegs.innerHTML = Array.from({ length: PART_KEYS.length + 1 }, () => `<span class="sl-fit__seg"><i></i><i></i></span>`).join('');
        renderFit();
      }
      root.dataset.sealed = S.me.sealed || S.pendingSeal ? '1' : '0';
    }

    /* ---------------- 揭晓 ---------------- */
    function resolveThemeEn(themeId) {
      if (S.theme && S.theme.id === themeId) return S.theme.en || '';
      return '';
    }

    function cardMarkup(rv, slot, winnerOverride, showFinal = false) {
      const combos = rv.combos || [];
      const scores = rv.scores || [];
      const combo = combos[slot] || { name: names[slot], selections: [0, 0, 0, 0, 0], color: 0, autoFilled: false, layer: -1, layerName: '' };
      const sc = scores[slot] || { parts: [], themeScore: 0, layerScore: 0, synergy: 0, judgeScore: 0, spiritPoints: 0, total: 0, grand: 0 };
      const isMe = slot === mySlot;
      const roundAll = Array.isArray(rv.grandRound) && rv.grandRound.length === 2 ? rv.grandRound : rv.roundTotal || [0, 0];
      const roundLeader = roundAll[0] === roundAll[1] ? null : roundAll[0] > roundAll[1] ? 0 : 1;
      const winner = winnerOverride === undefined ? rv.finalWinner : winnerOverride;
      let rank = '';
      let rankIco = '';
      if (showFinal) {
        if (winner === slot) {
          rank = '总冠军';
          rankIco = ICONS.crown;
        } else if (winner === null || winner === undefined) {
          rank = '平分秋色';
          rankIco = ICONS.spark;
        } else {
          rank = '';
        }
      } else if (roundLeader === slot) {
        rank = '本回合领先';
        rankIco = ICONS.star;
      } else if (roundLeader === null) {
        rank = '本回合打平';
        rankIco = ICONS.spark;
      }
      const parts = Array.isArray(sc.parts) ? sc.parts : [];
      let rows = parts.map((p) => {
        const matched = Array.isArray(p.matched) ? p.matched : [];
        const chips = matched.length
          ? matched.map((t) => `<span>${esc(t)}</span>`).join('')
          : '<span class="is-none">未命中</span>';
        const pts = Math.max(0, Number(p.points) || 0);
        return `<li class="sl-bdrow${pts ? '' : ' is-zero'}" data-part="${esc(p.part || '')}">
          <span class="sl-bdrow__part">${esc(PART_LABEL[p.part] || p.part || '')}</span>
          <span class="sl-bdrow__item"><b>${esc(p.itemName || '')}</b><i class="sl-bdrow__chips">${chips}</i></span>
          <span class="sl-bdrow__pts">+${pts}</span>
        </li>`;
      }).join('');
      // 外套层明细（Season 2）：未穿则不显示行
      const layerIdx = ciLayer(combo.layer);
      const layerScore = Math.max(0, Number(sc.layerScore) || 0);
      if (layerIdx >= 0) {
        const lh = hitsFor({ tags: rv.themeTags || S.theme.tags || [] }, LAYERS_CATALOG[layerIdx]);
        const chips = lh.matched.length ? lh.matched.map((t) => `<span>${esc(t)}</span>`).join('') : '<span class="is-none">未命中</span>';
        rows += `<li class="sl-bdrow sl-bdrow--outer${layerScore ? '' : ' is-zero'}" data-part="outer">
          <span class="sl-bdrow__part">外套</span>
          <span class="sl-bdrow__item"><b>${esc(combo.layerName || LAYERS_CATALOG[layerIdx].name)}</b><i class="sl-bdrow__chips">${chips}</i></span>
          <span class="sl-bdrow__pts">+${layerScore}</span>
        </li>`;
      }
      const themeScore = Math.max(0, Number(sc.themeScore) || 0);
      const layerPts = Math.max(0, Number(sc.layerScore) || 0);
      const synergy = Math.max(0, Number(sc.synergy) || 0);
      const judgePts = Math.max(0, Number(sc.judgeScore) || 0);
      const spiritPts = Math.max(0, Number(sc.spiritPoints) || 0);
      const total = Math.max(0, Number(sc.grand != null ? sc.grand : sc.total) || themeScore + layerPts + synergy + judgePts + spiritPts);
      const auto = combo.autoFilled ? '<span class="sl-meta sl-meta--auto">时间到 · 默认补齐</span>' : '';
      const cardCls = [
        'sl-lookcard',
        slot === 0 ? 'sl-lookcard--p1' : 'sl-lookcard--p2',
        isMe ? 'is-me' : 'is-opp',
        rank ? 'has-rank' : '',
        showFinal && winner === slot ? 'is-champion' : '',
        !showFinal && roundLeader === slot ? 'is-round-win' : '',
      ].filter(Boolean).join(' ');
      return `<article class="${cardCls}" data-slot="${slot}">
        <header class="sl-lookcard__head">
          <div class="sl-lookcard__who">
            <span class="sl-pill">P${slot + 1}</span>
            <strong class="sl-lookcard__name">${esc(combo.name || names[slot])}</strong>
            <em class="sl-lookcard__role">${isMe ? '你' : '对手'}</em>
          </div>
          <div class="sl-lookcard__total"><span>本回合</span><b data-count="${total}">${total}</b></div>
        </header>
        <div class="sl-lookcard__stage">
          ${rank ? `<span class="sl-lookcard__rank"><i aria-hidden="true">${rankIco}</i>${rank}</span>` : ''}
          <div class="sl-lookcard__art">${modelSvg(combo.selections || [0, 0, 0, 0, 0], combo.color, { cls: 'sl-figure-svg--mini', layer: layerIdx })}</div>
          <div class="sl-lookcard__meta">
            <span class="sl-meta sl-meta--theme">主题契合 <b>+${themeScore}</b></span>
            ${layerIdx >= 0 ? `<span class="sl-meta sl-meta--layer">外套 <b>+${layerPts}</b></span>` : ''}
            <span class="sl-meta sl-meta--syn${synergy ? ' is-on' : ''}">默契 <b>+${synergy}</b></span>
            <span class="sl-meta sl-meta--jury${judgePts ? ' is-on' : ''}">评审 <b>+${judgePts}</b></span>
            ${spiritPts ? `<span class="sl-meta sl-meta--spirit is-on">灵感 <b>+${spiritPts}</b></span>` : ''}
            ${auto}
          </div>
        </div>
        <ul class="sl-breakdown">${rows}</ul>
      </article>`;
    }

    function juryBoardMarkup(rv) {
      const list = Array.isArray(rv.judges) ? rv.judges : [];
      if (!list.length) return '';
      return list
        .map((j) => {
          const rows = [0, 1]
            .map((sl) => {
              const b = (j.bySlot && j.bySlot[sl]) || {};
              return `<div class="sl-jcard__row${sl === mySlot ? ' is-me' : ''}">
                <span class="sl-jcard__who">P${sl + 1} ${esc(names[sl])}</span>
                <b class="sl-jcard__score">+${Math.max(0, Number(b.score) || 0)}</b>
                <p class="sl-jcard__cmt">${esc(b.comment || '')}</p>
              </div>`;
            })
            .join('');
          return `<div class="sl-jcard" data-judge="${esc(j.id || '')}" style="--jc:${esc(j.accent || '#ffd166')}">
            <div class="sl-jcard__head"><b>${esc(j.name || '')}</b><em>${esc(j.title || '')} · ×${Number(j.weight) || 1}</em></div>
            ${rows}
          </div>`;
        })
        .join('');
    }

    function renderReveal(rv, animate) {
      clearCountUps();
      el.reveal.hidden = false;
      root.dataset.reveal = '1';
      el.reveal.classList.add('is-open');
      el.reveal.classList.remove('is-over');
      el.fx.innerHTML = '';
      el.confetti.innerHTML = '';
      // 头部
      const finaleNext = rv.round === TOTAL_ROUNDS && !rv.isFinaleRound && !S.finaleStarted && S.phase === 'reveal';
      const showFinal = !!rv.isFinal && (rv.isFinaleRound || S.phase === 'over');
      const roundsShown = finaleNext || rv.isFinaleRound || S.totalRounds >= MAX_ROUNDS ? MAX_ROUNDS : TOTAL_ROUNDS;
      el.revealKicker.innerHTML = `${showFinal ? (rv.isFinaleRound ? 'FINALE REVEAL' : 'FINAL REVEAL') : 'REVEAL'} <i>·</i> ROUND ${rv.round} / ${roundsShown}${rv.isFinaleRound ? ' <i>·</i> 终场大秀' : finaleNext ? ' <i>·</i> 终场大秀待开启' : ''} <i>·</i> ${esc(rv.themeName || '')}`;
      const en = resolveThemeEn(rv.themeId);
      el.revealTheme.innerHTML = `<span class="sl-reveal__cn">${esc(rv.themeName || '')}</span>${en ? `<em>${esc(en)}</em>` : ''}`;
      // 默契条
      const comboA = (rv.combos && rv.combos[0]) || {};
      const comboB = (rv.combos && rv.combos[1]) || {};
      const same = !!rv.sameColor;
      const bonus = Math.max(0, Number(rv.synergyBonus) || 0);
      el.revealSyn.dataset.on = same ? '1' : '0';
      el.revealSyn.classList.toggle('is-on', same);
      el.revealSynTxt.innerHTML = same
        ? `默契同色 · ${esc(comboA.colorName || '')} · 双方各 <b>+${bonus}</b>${rv.isFinaleRound ? ' ×1.5' : ''}`
        : '主色不同 · 本次没有默契加成';
      el.revealSynSw.innerHTML = `<i style="background:${esc(comboA.colorHex || '#ff5c8a')}"></i><i style="background:${esc(comboB.colorHex || '#3ee6ff')}"></i>`;
      // 计时
      el.revealTimerLbl.textContent = showFinal ? '自动给出最终结果' : finaleNext ? '稍后自动进入终场大秀' : '自动进入下一回合';
      el.revealTimer.classList.remove('is-off');
      el.revealSec.textContent = String(Math.ceil(REVEAL_MS / 1000));
      el.revealBar.style.transform = 'scaleX(1)';
      // 最终结果条
      if (showFinal) {
        const winner = rv.finalWinner === 0 || rv.finalWinner === 1 ? rv.finalWinner : null;
        const totals = Array.isArray(rv.grandTotals) ? rv.grandTotals : rv.totals || [0, 0];
        const cls = winner === 0 ? 'is-p1' : winner === 1 ? 'is-p2' : 'is-draw';
        const title = winner === null ? '势均力敌 · 平局！' : `${esc(names[winner])} 夺冠！`;
        el.final.hidden = false;
        el.final.className = `sl-final ${cls}`;
        el.final.dataset.winner = winner === null ? 'draw' : String(winner);
        el.final.innerHTML = `
          <span class="sl-final__ico" aria-hidden="true">${winner === null ? ICONS.spark : ICONS.crown}</span>
          <span class="sl-final__copy">
            <em>${rv.isFinaleRound ? 'FINALE RESULT · 终场总分' : 'FINAL RESULT · 最终结果'}</em>
            <strong>${title}</strong>
          </span>
          <span class="sl-final__score"><span class="sl-final__p1">P1 ${esc(names[0])} <b>${Number(totals[0]) || 0}</b></span><i>:</i><span class="sl-final__p2"><b>${Number(totals[1]) || 0}</b> P2 ${esc(names[1])}</span></span>`;
      } else {
        el.final.hidden = true;
        el.final.innerHTML = '';
        el.final.className = 'sl-final';
        delete el.final.dataset.winner;
      }
      // 评审 + 灵感汇总条
      const jr = Array.isArray(rv.judgeRound) ? rv.judgeRound : [0, 0];
      const sr = Array.isArray(rv.spiritRound) ? rv.spiritRound : [0, 0];
      const scard = rv.spirit && rv.spirit.card ? rv.spirit.card : null;
      const sBySlot = rv.spirit && Array.isArray(rv.spirit.bySlot) ? rv.spirit.bySlot : [];
      if (el.verdict) {
        if (rv.judges || rv.spirit) {
          const sat = (sl) => (sBySlot[sl] && sBySlot[sl].satisfied ? `达成 <b>+${Math.max(0, Number(sBySlot[sl].points) || 0)}</b>` : '未达成');
          el.verdict.hidden = false;
          el.verdict.innerHTML = `
            <span class="sl-verdict__item"><em>评审团</em><i class="sl-vdot sl-vdot--me"></i>我 <b>+${Math.max(0, Number(jr[mySlot]) || 0)}</b> · <i class="sl-vdot sl-vdot--opp"></i>对手 <b>+${Math.max(0, Number(jr[oppSlot]) || 0)}</b></span>
            ${scard ? `<span class="sl-verdict__item sl-verdict__item--spirit"><em>灵感卡「${esc(scard.name || '')}」</em>我 ${sat(mySlot)} · 对手 ${sat(oppSlot)}</span>` : ''}
            ${rv.isFinaleRound ? '<span class="sl-verdict__item sl-verdict__item--mult">终场大秀 ×1.5 · 评审与灵感计入总分</span>' : ''}`;
        } else {
          el.verdict.hidden = true;
          el.verdict.innerHTML = '';
        }
      }
      // 两张造型卡
      const winnerForCards = showFinal ? (rv.finalWinner === 0 || rv.finalWinner === 1 ? rv.finalWinner : null) : undefined;
      el.cards.innerHTML = `${cardMarkup(rv, 0, winnerForCards, showFinal)}${cardMarkup(rv, 1, winnerForCards, showFinal)}`;
      el.cards.classList.toggle('is-instant', !animate);
      // 评审团细评
      if (el.juryboard) {
        const jHtml = juryBoardMarkup(rv);
        el.juryboard.hidden = !jHtml;
        el.juryboard.innerHTML = jHtml;
      }
      // 累计总分（基础 + 外套 + 默契 + 评审 + 灵感）
      const cumTotals = Array.isArray(rv.grandTotals) ? rv.grandTotals : rv.totals || [0, 0];
      el.cum.innerHTML = `
        <span class="sl-cum__lbl">${rv.isFinaleRound ? '四回合总分' : '累计总分'}</span>
        <span class="sl-cum__p1"><i aria-hidden="true"></i>P1 ${esc(names[0])} <b>${Number(cumTotals[0]) || 0}</b></span>
        <em aria-hidden="true">:</em>
        <span class="sl-cum__p2"><b>${Number(cumTotals[1]) || 0}</b> P2 ${esc(names[1])}<i aria-hidden="true"></i></span>`;
      // 重置悬浮状态
      S.pendingNext = false;
      if (!finaleNext) S.pendingFinale = false;
      updateNextButton();
      // 动效：数字滚动 + 星光
      el.cards.querySelectorAll('[data-count]').forEach((node, i) => {
        const to = Number(node.dataset.count) || 0;
        if (animate && !reducedMotion) countUp(node, to, 220 + i * 160, 720);
        else node.textContent = String(to);
      });
      if (animate && !reducedMotion) {
        const p = (S.theme && S.theme.palette) || FALLBACK_PALETTE;
        const cols = [p.accent, p.accent2, '#ffe14d', '#fff', '#ff9ccf'];
        for (let i = 0; i < 14; i += 1) {
          const s = document.createElement('i');
          const left = 6 + ((i * 37 + 11) % 88);
          const top = 8 + ((i * 53 + 7) % 80);
          const size = 10 + ((i * 7) % 14);
          s.style.cssText = `left:${left}%;top:${top}%;width:${size}px;height:${size}px;color:${cols[i % cols.length]};animation-delay:${(i * 0.07).toFixed(2)}s`;
          s.innerHTML = i % 2 ? ICONS.star : ICONS.spark;
          el.fx.appendChild(s);
        }
      }
      // 标记已展示回合
      S.shownRevealRound = rv.round;
      // 第 3 回合揭晓：给玩家 2.6 秒看评审与灵感结果，然后自动进入终场大秀（双方都自动发送 → 立即开始）
      if (finaleNext) {
        later(() => {
          if (destroyed) return;
          if (S.phase !== 'reveal' || !S.reveal) return;
          if (S.reveal.round !== TOTAL_ROUNDS || S.reveal.isFinaleRound || S.finaleStarted) return;
          if (S.finaleReady[mySlot] || S.pendingFinale) return;
          showToast('终场大秀即将开始…', 'seal', 1200);
          doFinale();
        }, reducedMotion ? 1800 : 2600);
      }
    }

    function updateNextButton() {
      const rv = S.reveal;
      if (!rv) return;
      const isOver = S.phase === 'over';
      const finaleNext = rv.round === TOTAL_ROUNDS && !rv.isFinaleRound && !S.finaleStarted && !isOver;
      const base = finaleNext ? '进入终场大秀' : rv.isFinaleRound || rv.isFinal ? '看最终结果' : '下一回合';
      if (isOver) {
        el.nextBtn.disabled = true;
        el.nextBtn.classList.add('is-done');
        el.nextBtn.classList.remove('is-waiting', 'is-opp-ready');
        el.nextTxt.textContent = '最终结果已揭晓';
        root.dataset.finale = '0';
        return;
      }
      let mineReady;
      let oppReady;
      if (finaleNext) {
        mineReady = !!(S.finaleReady[mySlot] || S.pendingFinale);
        oppReady = !!S.finaleReady[oppSlot];
      } else {
        mineReady = !!(S.ready[mySlot] || S.pendingNext);
        oppReady = !!S.ready[oppSlot];
      }
      root.dataset.finale = finaleNext ? '1' : '0';
      if (mineReady) {
        el.nextBtn.disabled = true;
        el.nextBtn.classList.add('is-waiting');
        el.nextBtn.classList.remove('is-opp-ready', 'is-done');
        el.nextTxt.textContent = finaleNext ? '等待对手进入终场…' : '等待对手…';
      } else {
        el.nextBtn.disabled = false;
        el.nextBtn.classList.remove('is-waiting', 'is-done');
        el.nextBtn.classList.toggle('is-opp-ready', oppReady);
        el.nextTxt.textContent = oppReady ? `${base} · 对手已就绪` : base;
      }
    }

    /* ---------------- 数字滚动 ---------------- */
    function clearCountUps() {
      countRafs.forEach((id) => cancelAnimationFrame(id));
      countRafs.clear();
      if (countRaf) {
        cancelAnimationFrame(countRaf);
        countRaf = 0;
      }
    }
    function countUp(node, to, delay = 0, duration = 650) {
      if (!node || reducedMotion) {
        if (node) node.textContent = String(to);
        return;
      }
      const start = performance.now() + delay;
      node.textContent = '0';
      const step = (now) => {
        if (destroyed) return;
        const t = clamp((now - start) / duration, 0, 1);
        const eased = 1 - Math.pow(1 - t, 3);
        node.textContent = String(Math.round(to * eased));
        if (t < 1) {
          const id = requestAnimationFrame(step);
          countRafs.add(id);
        } else {
          node.textContent = String(to);
        }
      };
      countRaf = requestAnimationFrame(step);
      countRafs.add(countRaf);
    }

    /* ---------------- 提示条 / 播报 ---------------- */
    function showToast(text, kind = '', ms = 1800) {
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = 0;
      }
      el.toast.hidden = false;
      el.toast.textContent = text;
      el.toast.dataset.kind = kind;
      el.toast.classList.remove('is-show');
      void el.toast.offsetWidth;
      el.toast.classList.add('is-show');
      toastTimer = later(() => {
        el.toast.classList.remove('is-show');
        el.toast.hidden = true;
        toastTimer = 0;
      }, ms);
    }

    function announce(text) {
      if (!text) return;
      if (announceTimer) clearTimeout(announceTimer);
      el.announce.textContent = text;
      el.announce.classList.remove('is-show');
      void el.announce.offsetWidth;
      el.announce.classList.add('is-show');
      announceTimer = later(() => {
        el.announce.classList.remove('is-show');
        announceTimer = 0;
      }, 1300);
    }

    /* ---------------- 点击 / 交互 ---------------- */
    function switchTab(cat, { silent = false } = {}) {
      if (!ALL_TABS.includes(cat) || S.tab === cat) return;
      if (S.phase !== 'prep') return;
      if (isLockedUI()) return;
      S.tab = cat;
      root.dataset.tab = cat;
      renderTabs();
      renderOptions();
      if (!silent) sfx('ui-click', { gain: 0.5 });
    }

    // 外套层选择（Season 2）：idx ∈ [-1, 5]，-1 = 不穿
    function chooseLayer(idx) {
      if (S.phase !== 'prep' || isLockedUI()) return;
      const next = ciLayer(idx);
      if (layerNow() === next && !S.localPending.layer) {
        sfx('ui-click', { gain: 0.35 });
        return;
      }
      S.me.layer = next;
      S.localPending.layer = { idx: next, at: performance.now() };
      send({ type: 'layer', idx: next });
      sfx('ui-click', { gain: 0.6 });
      renderOptions();
      renderModel('outer');
      renderFit();
      renderSpiritCard();
      updateSealButton();
      root.classList.remove('is-bump');
      void root.offsetWidth;
      root.classList.add('is-bump');
      later(() => root.classList.remove('is-bump'), 320);
    }

    function chooseOption(cat, idx) {
      if (S.phase !== 'prep' || isLockedUI()) return;
      if (cat === LAYER_KEY) {
        chooseLayer(idx);
        return;
      }
      const partIndex = PART_KEYS.indexOf(cat);
      if (partIndex < 0) return;
      if (!Number.isInteger(idx) || idx < 0 || idx >= (CATALOG[cat] || []).length) return;
      if (S.tab !== cat) {
        S.tab = cat;
        renderTabs();
      }
      const prev = S.me.selections[partIndex];
      if (prev === idx) {
        sfx('ui-click', { gain: 0.35 });
        return;
      }
      S.me.selections[partIndex] = idx;
      S.localPending.picks[cat] = { idx, at: performance.now() };
      send({ type: 'pick', cat, idx });
      sfx('ui-click', { gain: 0.6 });
      renderOptions();
      renderModel(cat);
      renderFit();
      renderSpiritCard();
      updateSealButton();
      // 微反馈：模型轻弹一下（CSS 动画）
      root.classList.remove('is-bump');
      void root.offsetWidth;
      root.classList.add('is-bump');
      later(() => root.classList.remove('is-bump'), 320);
    }

    function chooseColor(idx) {
      if (S.phase !== 'prep' || isLockedUI()) return;
      if (!Number.isInteger(idx) || idx < 0 || idx >= COLORS.length) return;
      if (ci(S.me.color) === idx && !S.localPending.color) {
        sfx('ui-click', { gain: 0.35 });
        return;
      }
      S.me.color = idx;
      S.localPending.color = { idx, at: performance.now() };
      send({ type: 'color', idx });
      sfx('ui-click', { gain: 0.62 });
      renderOptions();
      renderColors();
      renderModel();
      updateSealButton();
    }

    function doSeal() {
      if (S.phase !== 'prep' || S.me.sealed || S.pendingSeal) return;
      S.pendingSeal = true;
      S.localPending.sealAt = performance.now();
      send({ type: 'seal' });
      sfx('ui-ready', { gain: 0.82 });
      updateSealButton();
      updateLocked();
      updatePlate();
      // 锁定时立即禁用衣橱控件（不等服务器回包）
      renderOptions();
      renderColors();
      root.dataset.sealed = '1';
      showToast('造型已锁定，等对手定妆…', 'seal', 1500);
    }

    function doNext() {
      if (S.phase !== 'reveal' || !S.reveal) return;
      const rv = S.reveal;
      const finaleNext = rv.round === TOTAL_ROUNDS && !rv.isFinaleRound && !S.finaleStarted;
      if (finaleNext) {
        doFinale();
        return;
      }
      if (S.pendingNext || S.ready[mySlot]) return;
      S.pendingNext = true;
      send({ type: 'next' });
      sfx('ui-click', { gain: 0.78 });
      updateNextButton();
    }

    // 终场大秀（Season 2）：第 3 回合揭晓后进入第 4 回合；双方都发送后服务端立刻开始
    function doFinale() {
      if (S.phase !== 'reveal' || !S.reveal) return;
      const rv = S.reveal;
      if (rv.round !== TOTAL_ROUNDS || rv.isFinaleRound || S.finaleStarted) return;
      if (S.pendingFinale || S.finaleReady[mySlot]) return;
      S.pendingFinale = true;
      send({ type: 'finale' });
      sfx('ui-click', { gain: 0.82 });
      updateNextButton();
    }

    // 重抽灵感卡（每人每局 1 次；全桌共享新卡）
    function doReroll() {
      if (S.phase !== 'prep' || isLockedUI() || S.pendingReroll) return;
      const left = Number(S.me.rerollsLeft != null ? S.me.rerollsLeft : S.rerolls[mySlot]) || 0;
      if (left <= 0) {
        showToast('本局重抽机会已用完', 'seal', 1200);
        return;
      }
      S.pendingReroll = true;
      send({ type: 'reroll' });
      sfx('spawn', { gain: 0.42 });
      renderSpiritCard();
      later(() => {
        S.pendingReroll = false;
      }, 900);
    }

    function onRootClick(e) {
      const target = e.target && e.target.closest ? e.target : null;
      if (!target) return;
      const opt = target.closest('.sl-opt');
      if (opt && root.contains(opt)) {
        chooseOption(opt.dataset.cat, Number(opt.dataset.idx));
        return;
      }
      const color = target.closest('.sl-color');
      if (color && root.contains(color)) {
        chooseColor(Number(color.dataset.idx));
        return;
      }
      const reroll = target.closest('.sl-reroll');
      if (reroll && root.contains(reroll)) {
        doReroll();
        return;
      }
      const tab = target.closest('.sl-tab');
      if (tab && root.contains(tab)) {
        switchTab(tab.dataset.cat);
        return;
      }
      if (target.closest('.sl-seal')) {
        doSeal();
        return;
      }
      if (target.closest('.sl-next')) {
        doNext();
        return;
      }
      const part = target.closest('.sl-model [data-cat]');
      if (part && root.contains(part)) {
        switchTab(part.getAttribute('data-cat'), { silent: false });
      }
    }
    root.addEventListener('click', onRootClick);

    /* ---------------- 快照应用 ---------------- */
    function sanitizeTheme(raw) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null;
      const base = raw.id === FALLBACK_THEME.id ? FALLBACK_THEME : null;
      const pal = raw.palette && typeof raw.palette === 'object' ? raw.palette : {};
      return {
        id: raw.id,
        name: strOr(raw.name, base ? base.name : '主题'),
        en: strOr(raw.en, base ? base.en : ''),
        tagline: strOr(raw.tagline, base ? base.tagline : ''),
        desc: strOr(raw.desc, base ? base.desc : ''),
        tags: Array.isArray(raw.tags) ? raw.tags.filter((t) => typeof t === 'string').slice(0, 6) : base ? base.tags.slice() : [],
        palette: {
          bg1: strOr(pal.bg1, base ? base.palette.bg1 : FALLBACK_PALETTE.bg1),
          bg2: strOr(pal.bg2, base ? base.palette.bg2 : FALLBACK_PALETTE.bg2),
          glow: strOr(pal.glow, base ? base.palette.glow : FALLBACK_PALETTE.glow),
          accent: strOr(pal.accent, base ? base.palette.accent : FALLBACK_PALETTE.accent),
          accent2: strOr(pal.accent2, base ? base.palette.accent2 : FALLBACK_PALETTE.accent2),
          ink: strOr(pal.ink, base ? base.palette.ink : FALLBACK_PALETTE.ink),
        },
      };
    }

    function sanitizeSelections(raw, fallback) {
      const out = [0, 1, 2, 3, 4].map((i) => {
        const v = Array.isArray(raw) ? raw[i] : undefined;
        return Number.isInteger(v) && v >= 0 && v < (CATALOG[PART_KEYS[i]] || []).length ? v : ci(fallback ? fallback[i] : 0);
      });
      return out;
    }

    function pairOf(raw, fallback) {
      return Array.isArray(raw) ? [Math.max(0, Number(raw[0]) || 0), Math.max(0, Number(raw[1]) || 0)] : fallback;
    }

    function sanitizeJudges(raw) {
      if (!Array.isArray(raw)) return null;
      const list = raw
        .filter((j) => j && typeof j === 'object')
        .slice(0, 5)
        .map((j) => ({
          id: strOr(j.id, 'judge'),
          name: strOr(j.name, '评委'),
          title: strOr(j.title, ''),
          en: strOr(j.en, ''),
          weight: Number(j.weight) || 1,
          accent: strOr(j.accent, '#ffd166'),
          tags: Array.isArray(j.tags) ? j.tags.filter((t) => typeof t === 'string').slice(0, 4) : [],
          motto: strOr(j.motto, ''),
        }));
      return list.length ? list : null;
    }

    function sanitizeReveal(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const round = Number.isInteger(raw.round) ? clamp(raw.round, 1, MAX_ROUNDS) : S.round;
      const combos = [0, 1].map((slot) => {
        const c = raw.combos && raw.combos[slot] ? raw.combos[slot] : {};
        return {
          slot,
          name: strOr(c.name, names[slot]),
          selections: sanitizeSelections(c.selections, null),
          color: ci(c.color),
          colorName: strOr(c.colorName, colorAt(c.color).name),
          colorHex: strOr(c.colorHex, colorAt(c.color).main),
          layer: ciLayer(c.layer),
          layerName: strOr(c.layerName, ''),
          autoFilled: !!c.autoFilled,
        };
      });
      const scores = [0, 1].map((slot) => {
        const sc = raw.scores && raw.scores[slot] ? raw.scores[slot] : {};
        const parts = PART_KEYS.map((part, i) => {
          const p = Array.isArray(sc.parts) ? sc.parts[i] : null;
          const item = CATALOG[part][combos[slot].selections[i]];
          const hit = p && Array.isArray(p.matched) ? { matched: p.matched.filter((t) => typeof t === 'string'), hits: clamp(Number(p.hits) || 0, 0, 2) } : hitsFor(S.theme, item);
          return {
            part,
            itemName: strOr(p && p.itemName, item.name),
            matched: hit.matched,
            hits: hit.hits,
            points: Math.max(0, Math.min(20, Number.isFinite(Number(p && p.points)) ? Number(p.points) : hit.hits * 10)),
          };
        });
        const themeScore = Math.max(0, Number(sc.themeScore) || 0);
        const layerScore = Math.max(0, Number(sc.layerScore) || 0);
        const synergy = Math.max(0, Number(sc.synergy) || 0);
        const judgeScore = Math.max(0, Number(sc.judgeScore) || 0);
        const spiritPoints = Math.max(0, Number(sc.spiritPoints) || 0);
        const total = Math.max(0, Number(sc.total) || 0);
        return {
          slot,
          parts,
          themeScore,
          layerScore,
          synergy,
          judgeScore,
          spiritPoints,
          total,
          grand: Math.max(0, Number.isFinite(Number(sc.grand)) ? Number(sc.grand) : total + judgeScore + spiritPoints),
        };
      });
      const roundTotal = pairOf(raw.roundTotal, scores.map((s) => s.total));
      const grandRound = pairOf(raw.grandRound, scores.map((s) => s.grand));
      const totals = pairOf(raw.totals, [0, 0]);
      const themeTotals = pairOf(raw.themeTotals, [0, 0]);
      const synergyTotals = pairOf(raw.synergyTotals, [0, 0]);
      const layerTotals = pairOf(raw.layerTotals, [0, 0]);
      const judgeTotals = pairOf(raw.judgeTotals, [0, 0]);
      const spiritTotals = pairOf(raw.spiritTotals, [0, 0]);
      const grandTotals = pairOf(raw.grandTotals, [totals[0] + judgeTotals[0] + spiritTotals[0], totals[1] + judgeTotals[1] + spiritTotals[1]]);
      const judges = Array.isArray(raw.judges)
        ? raw.judges
            .filter((j) => j && typeof j === 'object')
            .map((j) => ({
              id: strOr(j.id, 'judge'),
              name: strOr(j.name, '评委'),
              title: strOr(j.title, ''),
              en: strOr(j.en, ''),
              weight: Number(j.weight) || 1,
              accent: strOr(j.accent, '#ffd166'),
              bySlot: [0, 1].map((sl) => {
                const b = j.bySlot && j.bySlot[sl] ? j.bySlot[sl] : {};
                return {
                  slot: sl,
                  score: Math.max(0, Number(b.score) || 0),
                  raw: Math.max(0, Number(b.raw) || 0),
                  comment: strOr(b.comment, ''),
                };
              }),
            }))
        : [];
      let spirit = null;
      if (raw.spirit && typeof raw.spirit === 'object') {
        const card = sanitizeSpiritCard(raw.spirit.card);
        const bySlot = [0, 1].map((sl) => {
          const b = raw.spirit.bySlot && raw.spirit.bySlot[sl] ? raw.spirit.bySlot[sl] : {};
          return {
            id: strOr(b.id, card ? card.id : ''),
            name: strOr(b.name, card ? card.name : ''),
            desc: strOr(b.desc, card ? card.desc : ''),
            reward: Math.max(0, Number(b.reward) || 0),
            satisfied: b.satisfied === true,
            points: Math.max(0, Number(b.points) || 0),
            finale: b.finale === true,
            conds: Array.isArray(b.conds)
              ? b.conds
                  .filter((c) => c && typeof c === 'object')
                  .map((c) => ({ ok: c.ok === true, label: strOr(c.label, '') }))
              : [],
          };
        });
        spirit = { card, bySlot };
      }
      return {
        round,
        themeId: strOr(raw.themeId, S.theme.id),
        themeName: strOr(raw.themeName, S.theme.name),
        themeTags: Array.isArray(raw.themeTags) ? raw.themeTags.filter((t) => typeof t === 'string') : (S.theme.tags || []).slice(),
        isFinal: !!raw.isFinal || round >= TOTAL_ROUNDS,
        isFinaleRound: raw.isFinaleRound === true,
        roundMult: Math.max(1, Number(raw.roundMult) || 1),
        finale: raw.finale === true,
        finalWinner: raw.finalWinner === 0 || raw.finalWinner === 1 ? raw.finalWinner : null,
        sameColor: !!raw.sameColor,
        synergyBonus: Math.max(0, Number(raw.synergyBonus) || 0),
        combos,
        scores,
        roundTotal,
        grandRound,
        grandTotals,
        totals,
        themeTotals,
        synergyTotals,
        layerTotals,
        judgeTotals,
        spiritTotals,
        judgeRound: pairOf(raw.judgeRound, [0, 0]),
        spiritRound: pairOf(raw.spiritRound, [0, 0]),
        layerRound: pairOf(raw.layerRound, [0, 0]),
        judges,
        spirit,
        timedOut: !!raw.timedOut,
      };
    }

    function applySnapshot(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return;
      const now = performance.now();
      const rawPhase = snapshot.phase;
      const phase = rawPhase === 'reveal' || rawPhase === 'over' ? rawPhase : 'prep';
      const round = Number.isInteger(snapshot.round) ? clamp(snapshot.round, 1, MAX_ROUNDS) : S.round;
      const totalRounds = Number.isInteger(snapshot.totalRounds) ? clamp(snapshot.totalRounds, TOTAL_ROUNDS, MAX_ROUNDS) : S.totalRounds;
      const theme = sanitizeTheme(snapshot.theme) || S.theme;

      // 每个私密快照里的 me / opp 字段（服务端 snapshotFor(slot) 固定提供；opp 永远只有 name/sealed/ready）
      const rawMe = snapshot.me && typeof snapshot.me === 'object' ? snapshot.me : null;
      const rawOpp = snapshot.opp && typeof snapshot.opp === 'object' ? snapshot.opp : null;
      const nextMe = {
        name: rawMe ? strOr(rawMe.name, names[mySlot]) : S.me.name,
        selections: rawMe ? sanitizeSelections(rawMe.selections, S.me.selections) : S.me.selections.slice(),
        color: rawMe && Number.isInteger(rawMe.color) ? ci(rawMe.color) : S.me.color,
        layer: rawMe && Number.isInteger(rawMe.layer) ? ciLayer(rawMe.layer) : ciLayer(S.me.layer),
        sealed: rawMe ? !!rawMe.sealed : S.me.sealed,
        ready: rawMe ? !!rawMe.ready : S.me.ready,
        rerollsLeft: rawMe && Number.isFinite(Number(rawMe.rerollsLeft)) ? Math.max(0, Number(rawMe.rerollsLeft)) : S.me.rerollsLeft,
      };
      const nextOpp = {
        name: rawOpp ? strOr(rawOpp.name, names[oppSlot]) : S.opp.name,
        sealed: rawOpp ? !!rawOpp.sealed : S.opp.sealed,
        ready: rawOpp ? !!rawOpp.ready : S.opp.ready,
      };
      const sealedArr = Array.isArray(snapshot.sealed)
        ? [!!snapshot.sealed[0], !!snapshot.sealed[1]]
        : [nextMe.sealed, nextOpp.sealed];
      const readyArr = Array.isArray(snapshot.ready)
        ? [!!snapshot.ready[0], !!snapshot.ready[1]]
        : [nextMe.ready, nextOpp.ready];
      const finaleReadyArr = Array.isArray(snapshot.finaleReady)
        ? [!!snapshot.finaleReady[0], !!snapshot.finaleReady[1]]
        : S.finaleReady.slice();

      const roundChanged = round !== S.round || theme.id !== S.theme.id;
      const nextSpiritCard = sanitizeSpiritCard(snapshot.spiritCard) || S.spiritCard;
      const nextJudges = sanitizeJudges(snapshot.judges) || S.judges;
      const nextRerolls = Array.isArray(snapshot.rerolls)
        ? [Math.max(0, Number(snapshot.rerolls[0]) || 0), Math.max(0, Number(snapshot.rerolls[1]) || 0)]
        : S.rerolls;

      if (S.pendingReroll && nextMe.rerollsLeft < S.me.rerollsLeft) S.pendingReroll = false;

      S.everSnap = true;
      S.phase = phase;
      S.round = round;
      S.totalRounds = totalRounds;
      S.theme = theme;
      S.spiritCard = nextSpiritCard;
      S.judges = nextJudges;
      S.rerolls = nextRerolls;
      S.finaleReady = finaleReadyArr;
      S.finaleAvailable = snapshot.finaleAvailable === true;
      S.finaleStarted = S.finaleStarted || round > TOTAL_ROUNDS || totalRounds >= MAX_ROUNDS;
      S.phaseMs = Math.max(0, finiteOr(snapshot.phaseMs, phase === 'prep' ? ROUND_MS : REVEAL_MS));
      S.phaseT = Math.max(0, finiteOr(snapshot.phaseT, 0));
      S.anchorPerf = now;
      // 本地乐观状态与服务器确认的合并
      if (phase !== 'prep') {
        S.localPending.picks = {};
        S.localPending.color = null;
        S.localPending.layer = null;
      } else {
        for (const part of Object.keys(S.localPending.picks)) {
          const p = S.localPending.picks[part];
          const idx = PART_KEYS.indexOf(part);
          if (!p || idx < 0 || nextMe.selections[idx] === p.idx || now - p.at > 700) delete S.localPending.picks[part];
          else nextMe.selections[idx] = p.idx;
        }
        if (!nextMe.sealed) {
          const c = S.localPending.color;
          if (c && (nextMe.color === c.idx || now - c.at > 700)) {
            if (nextMe.color !== c.idx && phase === 'prep') nextMe.color = c.idx;
            S.localPending.color = null;
          }
          const l = S.localPending.layer;
          if (l && (nextMe.layer === l.idx || now - l.at > 900)) {
            if (nextMe.layer !== l.idx && phase === 'prep') nextMe.layer = l.idx;
            S.localPending.layer = null;
          }
        } else {
          S.localPending.color = null;
          S.localPending.layer = null;
        }
      }
      S.me = nextMe;
      S.opp = nextOpp;
      S.sealed = sealedArr;
      S.ready = readyArr;
      if (rawMe && rawMe.sealed) S.pendingSeal = false;
      if (phase !== 'prep') S.pendingSeal = false;
      if (rawMe && rawMe.ready) S.pendingNext = false;
      if (finaleReadyArr[mySlot]) S.pendingFinale = false;
      if (phase === 'prep' && roundChanged) {
        S.pendingSeal = false;
        S.pendingNext = false;
        S.pendingFinale = false;
        S.pendingReroll = false;
        S.localPending.picks = {};
        S.localPending.color = null;
        S.localPending.layer = null;
        S.lastSec = null;
      }
      if (phase === 'prep') {
        S.pendingFinale = false;
        S.reveal = null;
        S.winner = null;
      } else {
        const rv = sanitizeReveal(snapshot.reveal) || S.reveal;
        S.reveal = rv || null;
        if (phase === 'over') {
          const w = snapshot.winner === 0 || snapshot.winner === 1 ? snapshot.winner : rv ? rv.finalWinner : S.winner;
          S.winner = w === 0 || w === 1 ? w : null;
        } else {
          S.winner = rv ? rv.finalWinner : null;
        }
      }
      // 历史 / 累计分
      if (Array.isArray(snapshot.history)) {
        S.history = snapshot.history
          .filter((h) => h && Number.isInteger(h.round))
          .map((h) => ({
            round: h.round,
            themeId: typeof h.themeId === 'string' ? h.themeId : '',
            themeName: typeof h.themeName === 'string' ? h.themeName : '',
            total: Array.isArray(h.total) ? [Number(h.total[0]) || 0, Number(h.total[1]) || 0] : [0, 0],
            grandTotal: Array.isArray(h.grandTotal) ? [Number(h.grandTotal[0]) || 0, Number(h.grandTotal[1]) || 0] : Array.isArray(h.total) ? [Number(h.total[0]) || 0, Number(h.total[1]) || 0] : [0, 0],
            sameColor: !!h.sameColor,
          }));
      }
      if (Array.isArray(snapshot.totals)) S.totals = [Number(snapshot.totals[0]) || 0, Number(snapshot.totals[1]) || 0];
      if (Array.isArray(snapshot.themeTotals)) S.themeTotals = [Number(snapshot.themeTotals[0]) || 0, Number(snapshot.themeTotals[1]) || 0];
      if (Array.isArray(snapshot.synergyTotals)) {
        S.synergyTotals = [Number(snapshot.synergyTotals[0]) || 0, Number(snapshot.synergyTotals[1]) || 0];
      }
      S.grandTotals = Array.isArray(snapshot.grandTotals)
        ? [Number(snapshot.grandTotals[0]) || 0, Number(snapshot.grandTotals[1]) || 0]
        : [S.totals[0] + (Number(snapshot.judgeTotals?.[0]) || 0) + (Number(snapshot.spiritTotals?.[0]) || 0), S.totals[1] + (Number(snapshot.judgeTotals?.[1]) || 0) + (Number(snapshot.spiritTotals?.[1]) || 0)];
      // 名字更新（若服务端修正）
      names[mySlot] = S.me.name;
      names[oppSlot] = S.opp.name;
      sync();
    }

    /* ---------------- 同步 UI ---------------- */
    function sync() {
      // 主题 / 回合 chrome
      const themeKey = `${S.round}|${S.theme.id}|${S.phase}|${S.totalRounds}|${S.history.map((h) => `${h.round}:${(h.grandTotal || h.total)[mySlot]}`).join(',')}`;
      if (themeKey !== S.themeKey) {
        S.themeKey = themeKey;
        renderThemeChrome();
      }
      // 总分（基础 + 评审 + 灵感）
      const scoreKey = `${S.grandTotals.join(',')}|${S.totals.join(',')}|${S.themeTotals.join(',')}|${S.synergyTotals.join(',')}|${S.me.name}|${S.opp.name}|${S.finaleStarted ? 1 : 0}`;
      if (scoreKey !== S.scoreKey) {
        S.scoreKey = scoreKey;
        renderScoreMini();
      }

      if (S.phase === 'prep') {
        // 新回合时收起揭晓层
        hideReveal();
        const pk = prepKeyNow();
        if (pk !== S.prepKey) {
          S.prepKey = pk;
          S.fitSelections = fitSelections;
          renderPrep();
        } else {
          updateSealButton();
          updatePlate();
          updateOppChip();
        }
        root.dataset.phase = S.everSnap ? 'prep' : 'boot';
        root.dataset.round = String(S.round);
      } else {
        const rv = S.reveal;
        if (rv) {
          const rk = `${rv.round}|${S.phase}|${S.winner === null ? 'x' : S.winner}|${rv.finalWinner === null ? 'x' : rv.finalWinner}|${rv.isFinaleRound ? 'F' : 'R'}|${(rv.grandTotals || [0, 0]).join(',')}|${rv.judges.length}|${rv.spirit ? 1 : 0}`;
          if (rk !== S.revealKey) {
            S.revealKey = rk;
            if (S.phase === 'reveal') S.overHandled = false;
            const animate = S.phase === 'reveal' && S.shownRevealRound !== rv.round && !reducedMotion;
            renderReveal(rv, animate);
          } else {
            updateNextButton();
          }
          root.dataset.phase = S.phase;
          root.dataset.round = String(S.round);
        } else {
          // 没有 reveal 数据时，至少不崩：等 onOver 或下一次快照
          root.dataset.phase = S.phase;
        }
      }
      root.dataset.sealed = S.me.sealed || S.pendingSeal ? '1' : '0';
      root.dataset.oppSealed = S.opp.sealed ? '1' : '0';
      root.dataset.tab = S.tab;
    }

    function hideReveal() {
      if (!el.reveal.hidden) {
        el.reveal.hidden = true;
        el.reveal.classList.remove('is-open', 'is-over');
        el.fx.innerHTML = '';
        el.confetti.innerHTML = '';
        el.final.hidden = true;
        el.cards.innerHTML = '';
        if (el.verdict) {
          el.verdict.hidden = true;
          el.verdict.innerHTML = '';
        }
        if (el.juryboard) {
          el.juryboard.hidden = true;
          el.juryboard.innerHTML = '';
        }
        clearCountUps();
        root.dataset.reveal = '0';
        root.dataset.finale = '0';
      }
      S.revealKey = '';
      S.shownRevealRound = 0;
      S.pendingNext = false;
      S.overHandled = false;
      root.classList.remove('is-over');
    }

    /* ---------------- 结束演出（不重复播放 App 的胜负主音） ---------------- */
    function handleOver(result) {
      if (S.overHandled) return;
      S.overHandled = true;
      S.phase = 'over';
      if (!S.everSnap) {
        S.everSnap = true;
      }
      const rv = S.reveal;
      let winner = S.winner;
      let summary = '';
      if (result && typeof result === 'object') {
        if (result.winner === 0 || result.winner === 1) winner = result.winner;
        else if (result.winner === null && result.reason) winner = null;
        if (result.stats && typeof result.stats.summary === 'string') summary = result.stats.summary;
      }
      S.winner = winner === 0 || winner === 1 ? winner : null;
      if (rv) {
        rv.finalWinner = S.winner;
        // 重新渲染最终状态（不重播数字动画）
        renderReveal(rv, false);
        el.reveal.classList.add('is-over');
      }
      root.classList.add('is-over');
      root.dataset.phase = 'over';
      if (rv) {
        el.nextBtn.disabled = true;
        el.nextBtn.classList.add('is-done');
        el.nextTxt.textContent = '最终结果已揭晓';
        el.revealTimerLbl.textContent = '最终结果已揭晓';
        el.revealTimer.classList.add('is-off');
        el.revealSec.textContent = '0';
        el.revealBar.style.transform = 'scaleX(0)';
        // 最终结果条显示官方 summary（防止客户端与服务端不一致）
        const finalEl = el.final;
        if (finalEl && !finalEl.hidden && summary) {
          const scoreEl = finalEl.querySelector('.sl-final__score');
          if (scoreEl) {
            const [a, b] = summary.split(':').map((x) => x.trim());
            scoreEl.innerHTML = `<span class="sl-final__p1">P1 ${esc(names[0])} <b>${esc(a || '0')}</b></span><i>:</i><span class="sl-final__p2"><b>${esc(b || '0')}</b> P2 ${esc(names[1])}</span>`;
          }
        }
        if (!reducedMotion) burstConfetti();
      }
      updateNextButton();
      updateClock(performance.now());
    }

    function burstConfetti() {
      if (!el.confetti) return;
      const p = (S.theme && S.theme.palette) || FALLBACK_PALETTE;
      const cols = [PLAYER_COLORS[0], PLAYER_COLORS[1], p.accent, p.accent2, '#ffe14d', '#ffffff'];
      let html = '';
      for (let i = 0; i < 40; i += 1) {
        const left = 4 + ((i * 26 + 7) % 92);
        const delay = ((i * 13) % 40) / 100;
        const dur = 1.5 + ((i * 17) % 9) / 10;
        const rot = (i % 2 ? 1 : -1) * (120 + ((i * 31) % 280));
        const drift = (((i * 19) % 60) - 30) * 2;
        const w = 5 + (i % 4) * 2;
        const h = 9 + (i % 3) * 4;
        const round = i % 3 === 0;
        html += `<i style="left:${left}%;background:${cols[i % cols.length]};width:${w}px;height:${h}px;border-radius:${round ? '50%' : '2px'};animation-delay:${delay}s;animation-duration:${dur}s;--dx:${drift}px;--rot:${rot}deg"></i>`;
      }
      el.confetti.innerHTML = html;
      later(() => {
        if (el.confetti) el.confetti.innerHTML = '';
      }, 3200);
    }

    /* ---------------- 事件 ---------------- */
    function handleEvent(evt) {
      if (!evt || typeof evt !== 'object') return;
      const type = evt.type;
      if (type === 'round-start') {
        sfx('whoosh', { gain: 0.55 });
        if (evt.round > 1 || S.everSnap) {
          sfx('spawn', { gain: 0.45, delay: 0.08 });
          announce(evt.round === FINALE_ROUND || evt.isFinaleRound ? `终场大秀 · ${evt.themeName || ''}` : `ROUND ${evt.round} · ${evt.themeName || ''}`);
        }
      } else if (type === 'seal') {
        if (evt.slot === mySlot) {
          S.pendingSeal = false;
          S.localPending.sealAt = 0;
          // 服务器确认定妆：更新按钮/锁定层
          updateSealButton();
          updatePlate();
          if (S.phase === 'prep' && S.prepKey !== prepKeyNow()) {
            S.prepKey = prepKeyNow();
            renderPrep();
          }
        } else {
          sfx('ui-tick', { gain: 0.7 });
          const both = Array.isArray(evt.sealed) && evt.sealed[0] && evt.sealed[1];
          if (!both) showToast('对手已定妆，就等你啦', 'opp', 1600);
        }
      } else if (type === 'reveal') {
        sfx('whoosh', { gain: 0.5 });
        sfx('perfect', { gain: 0.55, delay: 0.16 });
        if (evt.sameColor) sfx('heartbeat', { gain: 0.55, delay: 0.46 });
        else sfx('combo', { gain: 0.4, delay: 0.34 });
        if (evt.isFinaleRound) sfx('combo', { gain: 0.5, delay: 0.5 });
      } else if (type === 'ready') {
        if (evt.slot !== mySlot) {
          sfx('ui-click', { gain: 0.55 });
          const allReady = Array.isArray(evt.ready) && evt.ready[0] && evt.ready[1];
          const finalRound = !!(S.reveal && (S.reveal.isFinaleRound || S.reveal.isFinal)) || evt.round >= MAX_ROUNDS;
          if (!allReady && !finalRound) showToast('对手已准备好继续', 'opp', 1400);
        }
      } else if (type === 'finale-ready') {
        if (evt.slot !== mySlot) {
          sfx('ui-click', { gain: 0.6 });
          const allReady = Array.isArray(evt.ready) && evt.ready[0] && evt.ready[1];
          if (!allReady) showToast('对手已准备进入终场大秀', 'opp', 1300);
        }
      } else if (type === 'spirit-reroll') {
        sfx('spawn', { gain: 0.42 });
        if (evt.slot !== mySlot) showToast('对手换了一张灵感卡，快看一眼', 'opp', 1500);
        else showToast(`灵感卡已换成「${(evt.card && evt.card.name) || '新卡'}」`, 'seal', 1500);
      }
    }

    /* ---------------- 状态钩子（只读，供 E2E / 排查；不可写） ---------------- */
    function debugState() {
      const msLeft = Math.round(msLeftNow());
      const rv = S.reveal;
      return {
        game: 'style-lab',
        phase: S.everSnap ? S.phase : 'boot',
        round: S.round,
        totalRounds: S.totalRounds,
        mySlot,
        themeId: S.theme.id,
        themeName: S.theme.name,
        themeTags: (S.theme.tags || []).slice(),
        themeEn: S.theme.en,
        sealed: S.sealed.slice(),
        ready: S.ready.slice(),
        finaleReady: S.finaleReady.slice(),
        finaleAvailable: S.finaleAvailable,
        finaleStarted: S.finaleStarted,
        spiritCard: S.spiritCard ? { ...S.spiritCard } : null,
        rerolls: S.rerolls.slice(),
        judges: S.judges.map((j) => ({ id: j.id, name: j.name, title: j.title, weight: j.weight })),
        me: {
          name: S.me.name,
          selections: fitSelections(),
          color: ci(S.me.color),
          layer: layerNow(),
          sealed: !!S.me.sealed,
          ready: !!S.me.ready,
          pendingSeal: S.pendingSeal,
          rerollsLeft: S.me.rerollsLeft,
        },
        opp: { name: S.opp.name, sealed: !!S.opp.sealed, ready: !!S.opp.ready },
        msLeft,
        roundMs: S.phaseMs,
        totals: S.totals.slice(),
        grandTotals: S.grandTotals.slice(),
        themeTotals: S.themeTotals.slice(),
        synergyTotals: S.synergyTotals.slice(),
        history: S.history.map((h) => ({ ...h, total: h.total.slice(), grandTotal: (h.grandTotal || h.total).slice() })),
        reveal: rv
          ? {
              round: rv.round,
              isFinal: rv.isFinal,
              isFinaleRound: rv.isFinaleRound,
              roundMult: rv.roundMult,
              finalWinner: rv.finalWinner,
              sameColor: rv.sameColor,
              synergyBonus: rv.synergyBonus,
              timedOut: rv.timedOut,
              combos: rv.combos.map((c) => ({ ...c, selections: c.selections.slice() })),
              scores: rv.scores.map((sc) => ({ ...sc, parts: sc.parts.map((p) => ({ ...p, matched: p.matched.slice() })) })),
              roundTotal: rv.roundTotal.slice(),
              grandRound: rv.grandRound.slice(),
              grandTotals: rv.grandTotals.slice(),
              judgeRound: rv.judgeRound.slice(),
              judgeTotals: rv.judgeTotals.slice(),
              spiritRound: rv.spiritRound.slice(),
              spiritTotals: rv.spiritTotals.slice(),
              layerRound: rv.layerRound.slice(),
              layerTotals: rv.layerTotals.slice(),
              judges: rv.judges.map((j) => ({ id: j.id, name: j.name, title: j.title, weight: j.weight, bySlot: j.bySlot.map((b) => ({ ...b })) })),
              spirit: rv.spirit
                ? { card: rv.spirit.card ? { ...rv.spirit.card } : null, bySlot: rv.spirit.bySlot.map((b) => ({ ...b, conds: b.conds.map((c) => ({ ...c })) })) }
                : null,
              totals: rv.totals.slice(),
              themeTotals: rv.themeTotals.slice(),
              synergyTotals: rv.synergyTotals.slice(),
            }
          : null,
        winner: S.winner,
        over: S.phase === 'over',
        palette: (S.theme.palette || FALLBACK_PALETTE),
        catalog: Object.fromEntries(PART_KEYS.map((k) => [k, CATALOG[k].map((it, i) => ({ idx: i, name: it.name, tags: it.tags.slice() }))])),
        layers: LAYERS_CATALOG.map((it, i) => ({ idx: i, name: it.name, tags: it.tags.slice() })),
        colors: COLORS.map((c, i) => ({ idx: i, name: c.name, main: c.main })),
        readyHint: '只读状态；没有修改入口，计分与流程全部以服务器为准。',
      };
    }
    try {
      const old = window.__styleLab;
      if (old && typeof old === 'object' && old.__owner) {
        /* 上一局已销毁会清理 */
      }
      Object.defineProperty(window, '__styleLab', {
        configurable: true,
        enumerable: false,
        get() {
          return Object.freeze({ __styleLab: true, version: 1, get state() { return debugState(); } });
        },
      });
    } catch {
      /* 某些环境不允许覆盖，忽略 */
    }

    /* ---------------- 计时 / 循环 ---------------- */
    function msLeftNow(now = performance.now()) {
      if (S.phase !== 'prep' && S.phase !== 'reveal') return 0;
      const t = S.phaseT + Math.max(0, now - S.anchorPerf);
      return Math.max(0, S.phaseMs - t);
    }

    const CLOCK_C = 2 * Math.PI * 21;

    function updateClock(now) {
      const msLeft = msLeftNow(now);
      const secs = Math.max(0, Math.ceil(msLeft / 1000));
      if (S.phase === 'prep') {
        const txt = S.everSnap ? String(Math.min(45, secs)) : '45';
        if (el.clockNum.textContent !== txt) el.clockNum.textContent = txt;
        el.clockLbl.textContent = '准备';
        root.dataset.urgent = msLeft <= 10000 && msLeft > 0 && S.everSnap ? '1' : '0';
        if (S.everSnap && secs !== S.lastSec) {
          if (secs <= 10 && secs >= 1) {
            sfx('tick', { gain: secs <= 3 ? 0.62 : 0.42 });
            if (secs <= 3) sfx('ui-countdown', { gain: 0.3 });
          }
          S.lastSec = secs;
        }
      } else if (S.phase === 'reveal') {
        el.clockNum.textContent = String(Math.min(REVEAL_MS / 1000, secs));
        el.clockLbl.textContent = '揭晓';
        root.dataset.urgent = '0';
      } else {
        el.clockNum.textContent = '0';
        el.clockLbl.textContent = '结束';
        root.dataset.urgent = '0';
      }
      const total = S.phaseMs > 0 ? S.phaseMs : 1;
      const frac = clamp(msLeft / total, 0, 1);
      el.clockProg.style.strokeDasharray = CLOCK_C.toFixed(2);
      el.clockProg.style.strokeDashoffset = (CLOCK_C * (1 - frac)).toFixed(2);
    }

    function updateRevealTimer(now) {
      if (el.reveal.hidden || !S.reveal) return;
      if (S.phase !== 'reveal') {
        el.revealSec.textContent = '0';
        el.revealBar.style.transform = 'scaleX(0)';
        return;
      }
      const msLeft = msLeftNow(now);
      const total = S.phaseMs > 0 ? S.phaseMs : REVEAL_MS;
      const sec = Math.max(0, Math.ceil(msLeft / 1000));
      const txt = String(sec);
      if (el.revealSec.textContent !== txt) el.revealSec.textContent = txt;
      el.revealBar.style.transform = `scaleX(${clamp(msLeft / total, 0, 1).toFixed(4)})`;
    }

    function onVisibility() {
      // 回到页面时用最近一次快照的时间锚点重新起步（下一次快照 33ms 内会再次校时）
      S.anchorPerf = performance.now();
    }

    function frame(now) {
      if (destroyed) return;
      rafId = requestAnimationFrame(frame);
      updateClock(now);
      updateRevealTimer(now);
    }

    /* ---------------- 初始渲染 ---------------- */
    applyThemeVars();
    S.fitSelections = fitSelections;
    renderThemeChrome();
    renderScoreMini();
    renderPrep();
    root.dataset.phase = 'boot';
    updateClock(performance.now());
    document.addEventListener('visibilitychange', onVisibility);
    rafId = requestAnimationFrame(frame);
    later(() => {
      announce('ROUND 1 · ' + (S.theme.name || ''));
    }, 350);

    /* ---------------- 对局实例 ---------------- */
    return {
      onState(snapshot) {
        if (destroyed) return;
        try {
          applySnapshot(snapshot);
        } catch (err) {
          // 容错：坏快照不应打断游戏
          console.warn('[style-lab] onState 处理异常', err);
        }
      },
      onEvent(evt) {
        if (destroyed) return;
        try {
          handleEvent(evt);
        } catch {
          /* ignore */
        }
      },
      onOver(result) {
        if (destroyed) return;
        try {
          handleOver(result);
        } catch (err) {
          console.warn('[style-lab] onOver 处理异常', err);
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        cancelAnimationFrame(rafId);
        clearCountUps();
        if (clockRaf) cancelAnimationFrame(clockRaf);
        if (toastTimer) clearTimeout(toastTimer);
        if (announceTimer) clearTimeout(announceTimer);
        timers.forEach((id) => clearTimeout(id));
        timers.clear();
        document.removeEventListener('visibilitychange', onVisibility);
        root.removeEventListener('click', onRootClick);
        try {
          const hook = window.__styleLab;
          if (hook && hook.__styleLab) delete window.__styleLab;
        } catch {
          /* ignore */
        }
        root.remove();
      },
    };
  },
};
