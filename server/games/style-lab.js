// 霓虹衣橱 STYLE LAB — 权威服务端插件（Season 2「评审团 × 灵感卡 × 终场大秀」）
// ---------------------------------------------------------------------------
// 基础规则（Season 1，完整保留）：3 回合主题穿搭对决，每回合 45 秒准备、7.5 秒揭晓。
//   prep（准备）→ 双方定妆或 45 秒到 → reveal（揭晓）→ 双方点「下一回合」或 7.5 秒到
//   → 下一回合 / 三回合后 over。
// Season 2 新增（全部为「加字段 / 加输入」，旧 next 路径的数值与结果结构保持不变）：
//   1) 评审团：极简派绵绵主编(权重 1.0) / 戏剧派诺瓦姐(权重 1.2) / 色彩派沫沫(权重 0.8)。
//      三位评委各有偏好标签、偏好主色与分档评语；每回合按「标签命中 + 主题契合 + 主色 + 整体感 + 外套」
//      给双方打分并写一句评语，揭晓时公开。
//   2) 灵感卡（命题）：每回合一张，满足条件即得灵感分（8–12）；第 4 回合为终场联合命题（20–22）。
//      每位玩家每局各有 1 次重抽机会（`{type:'reroll'}`），重抽后全桌换卡。
//   3) 外套层：新增可选部位 `outer`（6 件，`-1` = 不穿）。外套按主题标签计入基础分（每件最多 +20），
//      也参与评审团与灵感卡判定。原 5 个部位的计分函数与字段完全不变。
//   4) 扩品 / 扩主题：5 个部位各 6 → 8 件；主题池 6 → 10 个，每局抽 4 个不重复（前 3 个用于常规回合，
//      第 4 个用于终场大秀）。
//   5) 终场大秀（第 4 回合）：第 3 回合揭晓时，双方都发 `{type:'finale'}` → 进入第 4 回合；
//      基础分（主题 + 外套 + 默契）与评审分、灵感分全部 ×1.5（按分项四舍五入后相加）。
//      第 4 回合揭晓后，最终总分 = 基础总分 + 评审分 + 灵感分。
//   6) 兼容旧流程：第 3 回合揭晓时双方仍发 `{type:'next'}` → 直接结束（旧结果结构，仅基础分）。
//      旧客户端 / 旧测试永远不会进入终场大秀；终场路径的 result 才是完整总分。
//
// 私密性：准备阶段的选择（5 部位 + 外套 + 主色）只通过 snapshotFor(slot) 发给本人；
//         公共 snapshot() 只有公开信息（阶段、回合、主题、倒计时、双方是否定妆、当前灵感卡），
//         绝不包含任何人的选择、外套、分数、评审或灵感结果。opp 字段永远只有
//         name / slot / sealed / ready 四个键。评审、灵感、两套造型只在 reveal 后公开。
//
// 计分（基础分沿用 Season 1）：
//   主题分 = Σ 五个部位命中主题标签数（每件封顶 2）× 10；外套分同算法（0–20）；
//   默契加成 = 主色相同 → 各 +20；回合基础分 = 主题分 + 外套分 + 默契（终场 ×1.5）。
//   评审分 = 三位评委 round(原始分 × 权重) 之和；灵感分 = 满足灵感卡则 +奖励分（终场卡本身即加倍奖励）。
//   最终总分（终场）= 主题分 + 外套分 + 默契分 + 评审分 + 灵感分。
//   胜负：终场按「最终总分 → 基础总分 → 主题分 → 外套分 → 默契分 → 评审分 → 灵感分」比较；
//         旧路径仍按「总得分 → 主题分 → 默契分」比较（与 Season 1 完全一致）。
//
// 计时：只累计 tick(dt) 的固定步长，不读真实时钟；不依赖 setTimeout。
// 随机：主题 / 灵感卡用 ctx.rng 洗牌（测试可注入可复现 rng）；评语选择用确定性字符串哈希。

export const ROUND_MS = 45000;
export const REVEAL_MS = 7500;
export const TOTAL_ROUNDS = 3; // 常规回合数（旧契约常量，不变）
export const FINALE_ROUND = 4; // 终场大秀回合
export const MAX_ROUNDS = 4;
export const FINALE_MULTIPLIER = 1.5;
export const REROLLS_PER_PLAYER = 1;
export const PART_KEYS = ['hair', 'top', 'bottom', 'shoes', 'accessory'];
export const PART_LABELS = {
  hair: '发型',
  top: '上装',
  bottom: '下装',
  shoes: '鞋履',
  accessory: '配饰',
};
export const LAYER_KEYS = ['outer'];
export const LAYER_LABELS = { outer: '外套' };
export const DEFAULT_LAYER = -1; // -1 = 不穿外套
export const HIT_POINTS = 10;
export const MAX_ITEM_HITS = 2; // 每件最多计 2 个标签 → 每件上限 20 分
export const MAX_PART_SCORE = HIT_POINTS * MAX_ITEM_HITS;
export const SYNERGY_BONUS = 20;
export const DEFAULT_SELECTION = [0, 0, 0, 0, 0];
export const DEFAULT_COLOR = 0;
const EPS = 1e-3;
const DEFAULT_NAMES = ['玩家一号', '玩家二号'];

/* ------------------------------------------------------------------ *
 * 主题池（10 个；每局随机抽 4 个不重复：前 3 个常规回合 + 第 4 个终场）
 * preferred tags 必须来自下方 WARDROBE / LAYERS 使用的标签词表。
 * 每个主题在每个部位都至少有一件能命中 2 个主题标签的单品（上限 20 分可达）。
 * ------------------------------------------------------------------ */
export const THEMES = [
  {
    id: 'moon-date',
    name: '月面约会',
    en: 'MOON DATE',
    tagline: '低重力也要心动',
    desc: '把约会穿成一场登月：月白、银灰，还有一点失重的心跳。',
    tags: ['浪漫', '未来', '优雅'],
    palette: {
      bg1: '#070a24',
      bg2: '#211a52',
      glow: '#7b68ff',
      accent: '#d7ddff',
      accent2: '#ff9ccf',
      ink: '#f4f2ff',
    },
  },
  {
    id: 'arcade-allnight',
    name: '街机通宵',
    en: 'ARCADE ALL-NIGHT',
    tagline: '硬币投完，天也亮了',
    desc: '像素、硬币和通宵不灭的灯：今晚要在街机厅里赢过所有人。',
    tags: ['波普', '街头', '赛博'],
    palette: {
      bg1: '#0e0626',
      bg2: '#2a0b47',
      glow: '#ff3bd4',
      accent: '#ffe14d',
      accent2: '#43f6ff',
      ink: '#fff4e6',
    },
  },
  {
    id: 'starport-picnic',
    name: '星港野餐',
    en: 'STARPORT PICNIC',
    tagline: '把餐布铺在星港甲板',
    desc: '格子餐布、奶油色和一颗人造太阳：星际旅行也要好好吃午饭。',
    tags: ['自然', '优雅', '未来'],
    palette: {
      bg1: '#06201f',
      bg2: '#123a3c',
      glow: '#6dffc8',
      accent: '#ffe2a6',
      accent2: '#9ee8ff',
      ink: '#f2fff9',
    },
  },
  {
    id: 'sugar-parade',
    name: '甜酷巡游',
    en: 'SUGAR PARADE',
    tagline: '糖要甜，酷要酷',
    desc: '糖纸、气球和花车巡游：甜得张扬，酷得漂亮，才是今晚的主角。',
    tags: ['甜酷', '波普', '派对'],
    palette: {
      bg1: '#270a22',
      bg2: '#4a1038',
      glow: '#ff5c9e',
      accent: '#ffe14d',
      accent2: '#ffb3e0',
      ink: '#fff1f7',
    },
  },
  {
    id: 'neon-rain',
    name: '霓虹雨夜',
    en: 'NEON RAIN',
    tagline: '雨里也藏着一束光',
    desc: '雨滴落在霓虹招牌上，机能外套里藏着一束只送给你的光。',
    tags: ['赛博', '机能', '浪漫'],
    palette: {
      bg1: '#04101f',
      bg2: '#0a2440',
      glow: '#2ed7ff',
      accent: '#ff6fb5',
      accent2: '#a8f0ff',
      ink: '#eefaff',
    },
  },
  {
    id: 'cloud-tea',
    name: '云端茶会',
    en: 'CLOUD TEA',
    tagline: '在云上慢慢喝一杯',
    desc: '蕾丝、马卡龙和刚睡醒的太阳：把下午茶摆到云朵上去。',
    tags: ['优雅', '甜酷', '自然'],
    palette: {
      bg1: '#1b1430',
      bg2: '#3a2a5e',
      glow: '#ffc2d9',
      accent: '#fff0dc',
      accent2: '#b8dcff',
      ink: '#fff7f0',
    },
  },
  {
    id: 'retro-diner',
    name: '复古餐车',
    en: 'RETRO DINER',
    tagline: '奶昔、点唱机与霓虹菜单',
    desc: '方格地砖、番茄酱红和一台不停转的点唱机：把六十年代的甜，端到今晚的餐车上。',
    tags: ['复古', '波普', '派对'],
    palette: {
      bg1: '#1a0c0a',
      bg2: '#3d1a14',
      glow: '#ff8a4c',
      accent: '#ffe6b0',
      accent2: '#ff5d6c',
      ink: '#fff6e9',
    },
  },
  {
    id: 'street-bazaar',
    name: '夜市淘货',
    en: 'STREET BAZAAR',
    tagline: '在摊灯之间捡一点野生灵感',
    desc: '旧招牌、竹编筐和刚出锅的小吃：最会穿的人，往往在夜市最里面那摊。',
    tags: ['街头', '复古', '自然'],
    palette: {
      bg1: '#0d1a12',
      bg2: '#1f3320',
      glow: '#ffd166',
      accent: '#f4f1de',
      accent2: '#e07a5f',
      ink: '#f7f4e8',
    },
  },
  {
    id: 'orbit-camp',
    name: '星轨露营',
    en: 'ORBIT CAMP',
    tagline: '把帐篷搭在星环边上',
    desc: '折叠椅、保温壶和一整条银河：离开重力，也要好好过一夜。',
    tags: ['未来', '机能', '浪漫'],
    palette: {
      bg1: '#070b1e',
      bg2: '#14224a',
      glow: '#7f9bff',
      accent: '#ffe9c4',
      accent2: '#9df5e0',
      ink: '#f0f4ff',
    },
  },
  {
    id: 'garden-party',
    name: '花园茶会',
    en: 'GARDEN PARTY',
    tagline: '把下午三点种进花圃',
    desc: '藤椅、雏菊和刚烤好的司康：风一吹，裙摆和花瓣一起晃。',
    tags: ['自然', '优雅', '派对'],
    palette: {
      bg1: '#101f18',
      bg2: '#22402f',
      glow: '#ffd68a',
      accent: '#fff4dd',
      accent2: '#ff9fb2',
      ink: '#f7fff2',
    },
  },
];

/* ------------------------------------------------------------------ *
 * 主色板（6 个；只影响「默契加成」与造型主色；评委各有偏好主色）
 * ------------------------------------------------------------------ */
export const COLORS = [
  { id: 'berry', name: '莓果粉', main: '#ff5c8a', light: '#ffb3c9', dark: '#b8245c' },
  { id: 'cyan', name: '电光青', main: '#3ee6ff', light: '#b6f7ff', dark: '#0f8fb8' },
  { id: 'lemon', name: '柠檬黄', main: '#ffe14d', light: '#fff6b8', dark: '#d9a400' },
  { id: 'mint', name: '薄荷绿', main: '#5cf2b5', light: '#c7ffe8', dark: '#109a72' },
  { id: 'violet', name: '星夜紫', main: '#a78bfa', light: '#dcd0ff', dark: '#5b3fc4' },
  { id: 'orange', name: '橘子汽水', main: '#ff914d', light: '#ffd2ad', dark: '#c25a1c' },
];

/* ------------------------------------------------------------------ *
 * 衣橱：5 个部位 × 8 件单品（前 6 件为 Season 1 原款，后 2 件为 Season 2 新款）。
 * 每个单品 3 个风格标签。原 6 种「风格画像」错位分布保持不变：
 *   P1 浪漫/未来/优雅, P2 赛博/机能/街头, P3 甜酷/波普/派对,
 *   P4 优雅/甜酷/自然, P5 复古/波普/街头, P6 浪漫/机能/派对。
 * ------------------------------------------------------------------ */
export const WARDROBE = {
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

/* ------------------------------------------------------------------ *
 * 外套层（Season 2 新增可选部位；-1 = 不穿）。6 件，每件 3 个标签。
 * 计入基础分的「外套分」（每件封顶 +20），并参与评审团与灵感卡。
 * ------------------------------------------------------------------ */
export const LAYERS = {
  outer: [
    { id: 'cloud-cape', name: '云朵斗篷', tags: ['优雅', '自然', '浪漫'] },
    { id: 'neon-varsity', name: '霓虹棒球外套', tags: ['街头', '波普', '派对'] },
    { id: 'moon-trench', name: '月光风衣', tags: ['未来', '优雅', '机能'] },
    { id: 'candy-puffer', name: '糖果羽绒服', tags: ['甜酷', '派对', '波普'] },
    { id: 'retro-denim', name: '复古牛仔外套', tags: ['复古', '街头', '自然'] },
    { id: 'cyber-vest', name: '赛博战术马甲', tags: ['赛博', '机能', '未来'] },
  ],
};

/* ------------------------------------------------------------------ *
 * 评审团：3 位评委，权重 / 标签偏好 / 主色偏好 / 评语各不相同。
 * 每位评委每回合得分 = round(原始分 × weight)：
 *   原始分 = 五个部位命中偏好标签数（每件封顶 2）× 2
 *          + 外套命中偏好标签数（封顶 2）× 2
 *          + 主题标签与评委偏好的交集数（0–3）
 *          + 主色命中评委色卡 × 2
 *          + 至少 3 件单品命中偏好标签的「整体感」× 2
 * 单评委单回合上限约 31 × 1.2 ≈ 37；三位合计约 0–85。
 * ------------------------------------------------------------------ */
export const JUDGES = [
  {
    id: 'mian',
    name: '绵绵主编',
    title: '极简派',
    en: 'MINIMAL',
    weight: 1.0,
    accent: '#dfe6ff',
    tags: ['优雅', '自然', '复古'],
    colors: ['mint', 'violet'],
    motto: '少即是多，留白也是设计。',
    comments: {
      high: [
        '留白和层次都刚刚好，这一套像一封写得恰到好处的短笺。',
        '没有一件多余的单品，舒服得让人想多看两眼。',
        '干净、克制，却处处有讲究——这才是高级感。',
      ],
      mid: [
        '有几处很动人，再多一点取舍，会更像你。',
        '方向对了，只是元素之间还在互相抢话。',
        '再拿掉一件，主角也许会更清楚。',
      ],
      low: [
        '太热闹了，试着让一件单品先开口。',
        '我还在找重点——下一轮给我一个安静的主角吧。',
        '元素有点拥挤，留一点白，气质就出来了。',
      ],
    },
  },
  {
    id: 'nova',
    name: '诺瓦姐',
    title: '戏剧派',
    en: 'DRAMA',
    weight: 1.2,
    accent: '#ffcf5c',
    tags: ['赛博', '派对', '甜酷'],
    colors: ['berry', 'lemon'],
    motto: '要抢镜，就要有一件让人记住的单品。',
    comments: {
      high: [
        '够抢镜！我记住这套了，今晚的头条给你。',
        '有态度、有记忆点，这才叫走秀。',
        '戏剧张力拉满，我喜欢这种不客气的穿法。',
      ],
      mid: [
        '有闪光点，但还差一件让人惊呼的单品。',
        '再大胆一点，别让安全牌抢了风头。',
        '我看到了火花，只是还没烧起来。',
      ],
      low: [
        '太乖了，舞台可不是用来站桩的。',
        '缺一个主角——哪怕只是一件夸张的配饰。',
        '这套没让我回头，下一轮放开来穿。',
      ],
    },
  },
  {
    id: 'momo',
    name: '沫沫',
    title: '色彩派',
    en: 'COLOR',
    weight: 0.8,
    accent: '#7ef0c8',
    tags: ['波普', '街头', '浪漫'],
    colors: ['cyan', 'orange'],
    motto: '颜色先开口，风格再自我介绍。',
    comments: {
      high: [
        '配色会讲故事，这一套我读得很开心。',
        '颜色之间的对话太漂亮了，像一张会动的海报。',
        '街头的松弛感加上恰到好处的亮色，漂亮。',
      ],
      mid: [
        '主色选得不错，但还可以再放开一点。',
        '配色有想法，单品之间再呼应一下就更完整。',
        '有一点撞色的勇气，再多一点就更好了。',
      ],
      low: [
        '颜色有点闷，试试让主色更抢眼。',
        '我期待看到更大胆的配色，别怕撞色。',
        '这套的颜色还没开始说话呢。',
      ],
    },
  },
];

/* ------------------------------------------------------------------ *
 * 灵感卡（命题）：每回合揭示一张；满足条件即得灵感分，不满足 0 分。
 *   常规卡 15 张（reward 8–12），终场联合命题 4 张（reward 20–22）。
 *   条件类型：tag / avoid / pair / layer / sameTag / combo。
 * ------------------------------------------------------------------ */
export const SPIRIT_CARDS = [
  { id: 'retro-vibe', name: '复古回潮', desc: '至少 1 件单品带「复古」标签', kind: 'tag', tag: '复古', need: 1, reward: 10 },
  { id: 'pop-party', name: '波普派对', desc: '至少 2 件单品带「波普」标签', kind: 'tag', tag: '波普', need: 2, reward: 10 },
  { id: 'no-cyber', name: '远离赛博', desc: '全身不出现「赛博」标签', kind: 'avoid', tag: '赛博', reward: 10 },
  { id: 'outer-layer', name: '外套主角', desc: '穿上一件外套（任意款式）', kind: 'layer', reward: 8 },
  { id: 'outer-retro', name: '复古外套', desc: '穿一件带「复古」标签的外套', kind: 'layer', tag: '复古', reward: 12 },
  { id: 'twin-style', name: '甜酷派对', desc: '「甜酷」与「派对」各至少 1 件', kind: 'pair', tags: ['甜酷', '派对'], need: 1, reward: 10 },
  { id: 'nature-call', name: '自然来信', desc: '至少 2 件单品带「自然」标签', kind: 'tag', tag: '自然', need: 2, reward: 10 },
  { id: 'romantic-night', name: '浪漫夜行', desc: '至少 2 件单品带「浪漫」标签', kind: 'tag', tag: '浪漫', need: 2, reward: 10 },
  { id: 'street-code', name: '街头暗号', desc: '至少 2 件单品带「街头」标签', kind: 'tag', tag: '街头', need: 2, reward: 10 },
  { id: 'same-three', name: '三件同好', desc: '至少 3 件单品共享同一个风格标签', kind: 'sameTag', need: 3, reward: 12 },
  { id: 'no-retro', name: '拒绝复古', desc: '全身不出现「复古」标签', kind: 'avoid', tag: '复古', reward: 10 },
  { id: 'outer-grace', name: '优雅披肩', desc: '穿一件带「优雅」标签的外套', kind: 'layer', tag: '优雅', reward: 12 },
  { id: 'outer-future', name: '未来外壳', desc: '穿一件带「未来」标签的外套', kind: 'layer', tag: '未来', reward: 12 },
  { id: 'no-natural', name: '都市无自然', desc: '全身不出现「自然」标签', kind: 'avoid', tag: '自然', reward: 10 },
  { id: 'elegant-duo', name: '优雅二重奏', desc: '至少 2 件单品带「优雅」标签', kind: 'tag', tag: '优雅', need: 2, reward: 10 },
  {
    id: 'finale-retro-pop',
    name: '复古波普联名',
    desc: '终场命题：至少 1 件「复古」+ 至少 1 件「波普」',
    kind: 'combo',
    finale: true,
    reward: 20,
    conds: [
      { kind: 'tag', tag: '复古', need: 1 },
      { kind: 'tag', tag: '波普', need: 1 },
    ],
  },
  {
    id: 'finale-layer-three',
    name: '外套叠穿命题',
    desc: '终场命题：穿一件外套 + 至少 3 件单品共享同一标签',
    kind: 'combo',
    finale: true,
    reward: 22,
    conds: [
      { kind: 'layer' },
      { kind: 'sameTag', need: 3 },
    ],
  },
  {
    id: 'finale-soft-luxe',
    name: '柔光高定命题',
    desc: '终场命题：不出现「赛博」+ 至少 1 件「优雅」',
    kind: 'combo',
    finale: true,
    reward: 20,
    conds: [
      { kind: 'avoid', tag: '赛博' },
      { kind: 'tag', tag: '优雅', need: 1 },
    ],
  },
  {
    id: 'finale-party-night',
    name: '派对之夜命题',
    desc: '终场命题：「甜酷」「波普」「派对」各至少 1 件',
    kind: 'combo',
    finale: true,
    reward: 20,
    conds: [
      { kind: 'tag', tag: '甜酷', need: 1 },
      { kind: 'tag', tag: '波普', need: 1 },
      { kind: 'tag', tag: '派对', need: 1 },
    ],
  },
];

const THEME_BY_ID = new Map(THEMES.map((t) => [t.id, t]));
const SPIRIT_CARD_BY_ID = new Map(SPIRIT_CARDS.map((c) => [c.id, c]));
const PART_OPTION_COUNTS = Object.fromEntries(PART_KEYS.map((k) => [k, WARDROBE[k].length]));

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function clampNum(n, min, max) {
  return n < min ? min : n > max ? max : n;
}

function safeRngValue(rng) {
  let v;
  try {
    v = Number(rng());
  } catch {
    v = 0.5;
  }
  if (!Number.isFinite(v)) return 0.5;
  if (v <= 0) return 0;
  if (v >= 1) return 0.999999;
  return v;
}

function shuffleWith(list, rng) {
  const rand = typeof rng === 'function' ? rng : Math.random;
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(safeRngValue(rand) * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/** 用 ctx.rng 洗牌，从主题池抽 count 个不重复主题 id。 */
export function pickThemes(rng, count = TOTAL_ROUNDS) {
  const ids = shuffleWith(
    THEMES.map((t) => t.id),
    rng,
  );
  return ids.slice(0, Math.max(0, Math.min(ids.length, count)));
}

function normalizeLayerIndex(layerIndex) {
  return Number.isInteger(layerIndex) && layerIndex >= -1 && layerIndex < LAYERS.outer.length ? layerIndex : DEFAULT_LAYER;
}

function normalizePickIndex(part, index) {
  const n = WARDROBE[part].length;
  return Number.isInteger(index) && index >= 0 && index < n ? index : null;
}

/** 某个主题 + 一套选择（部位索引数组、主色索引）的评分明细（不含默契与外套）。 */
export function scoreOutfit(themeOrId, selections, colorIndex) {
  const theme = typeof themeOrId === 'string' ? THEME_BY_ID.get(themeOrId) : themeOrId;
  const themeTags = theme && Array.isArray(theme.tags) ? theme.tags : [];
  const parts = PART_KEYS.map((part, i) => {
    const options = WARDROBE[part];
    let pick = selections && selections[i];
    if (!Number.isInteger(pick) || pick < 0 || pick >= options.length) pick = DEFAULT_SELECTION[i];
    const item = options[pick];
    const matched = item.tags.filter((tag) => themeTags.includes(tag));
    const hits = Math.min(matched.length, MAX_ITEM_HITS);
    return {
      part,
      partLabel: PART_LABELS[part],
      itemId: item.id,
      itemName: item.name,
      index: pick,
      tags: item.tags.slice(),
      matched: matched.slice(),
      hits,
      points: hits * HIT_POINTS,
    };
  });
  const themeScore = parts.reduce((sum, p) => sum + p.points, 0);
  let color = colorIndex;
  if (!Number.isInteger(color) || color < 0 || color >= COLORS.length) color = DEFAULT_COLOR;
  return {
    selections: parts.map((p) => p.index),
    color,
    parts,
    themeScore,
  };
}

/** 外套层主题分（-1 = 不穿 → 0 分）。 */
export function scoreLayer(themeOrId, layerIndex) {
  const theme = typeof themeOrId === 'string' ? THEME_BY_ID.get(themeOrId) : themeOrId;
  const themeTags = theme && Array.isArray(theme.tags) ? theme.tags : [];
  const layer = normalizeLayerIndex(layerIndex);
  if (layer < 0) {
    return { layer: -1, itemId: '', layerName: '', tags: [], matched: [], hits: 0, points: 0 };
  }
  const item = LAYERS.outer[layer];
  const matched = item.tags.filter((tag) => themeTags.includes(tag));
  const hits = Math.min(matched.length, MAX_ITEM_HITS);
  return {
    layer,
    itemId: item.id,
    layerName: item.name,
    tags: item.tags.slice(),
    matched,
    hits,
    points: hits * HIT_POINTS,
  };
}

/** 收集整套造型（5 部位 + 可选外套）的标签计数与上下文，供灵感卡 / 评委使用。 */
function outfitContext(selections, layerIndex) {
  const picks = PART_KEYS.map((part, i) => {
    let pick = selections && selections[i];
    if (!Number.isInteger(pick) || pick < 0 || pick >= WARDROBE[part].length) pick = DEFAULT_SELECTION[i];
    return { part, index: pick, item: WARDROBE[part][pick] };
  });
  const layer = normalizeLayerIndex(layerIndex);
  const layerItem = layer >= 0 ? LAYERS.outer[layer] : null;
  const counts = {};
  for (const p of picks) for (const tag of p.item.tags) counts[tag] = (counts[tag] || 0) + 1;
  if (layerItem) for (const tag of layerItem.tags) counts[tag] = (counts[tag] || 0) + 1;
  return { picks, layer, layerItem, counts };
}

/* ---------------------------- 评审团 ---------------------------- */
function hashStr(s) {
  let h = 2166136261;
  const str = String(s);
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 单个评委对一套造型的原始分与得分（纯函数，便于单测）。 */
export function judgeScoreFor(judge, themeOrId, selections, layerIndex, colorIndex) {
  const j = isPlainObject(judge) ? judge : JUDGES[0];
  const theme = typeof themeOrId === 'string' ? THEME_BY_ID.get(themeOrId) : themeOrId;
  const ctx = outfitContext(selections, layerIndex);
  let prefHits = 0;
  let hotParts = 0;
  for (const p of ctx.picks) {
    const hits = p.item.tags.filter((t) => j.tags.includes(t)).length;
    prefHits += Math.min(2, hits);
    if (hits > 0) hotParts += 1;
  }
  const layerHits = ctx.layerItem ? Math.min(2, ctx.layerItem.tags.filter((t) => j.tags.includes(t)).length) : 0;
  const themeAffinity = (theme && Array.isArray(theme.tags) ? theme.tags : []).filter((t) => j.tags.includes(t)).length;
  let color = colorIndex;
  if (!Number.isInteger(color) || color < 0 || color >= COLORS.length) color = DEFAULT_COLOR;
  const colorMatch = Array.isArray(j.colors) && j.colors.includes(COLORS[color].id);
  const styleBonus = hotParts >= 3;
  const raw = prefHits * 2 + layerHits * 2 + themeAffinity + (colorMatch ? 2 : 0) + (styleBonus ? 2 : 0);
  const weight = Number.isFinite(Number(j.weight)) && Number(j.weight) > 0 ? Number(j.weight) : 1;
  return {
    raw,
    score: Math.max(0, Math.round(raw * weight)),
    prefHits,
    hotParts,
    layerHits,
    themeAffinity,
    colorMatch,
    styleBonus,
    weight,
  };
}

/** 评委评语：分档文案 + 1–2 个针对本套造型的细节，按选择确定性挑选。 */
export function judgeCommentFor(judge, info, { round = 1, slot = 0, key = '' } = {}) {
  const j = isPlainObject(judge) ? judge : JUDGES[0];
  const pools = j.comments || { high: ['不错。'], mid: ['还行。'], low: ['再试试。'] };
  const band = info.score >= 22 ? 'high' : info.score >= 11 ? 'mid' : 'low';
  const pool = Array.isArray(pools[band]) && pools[band].length ? pools[band] : ['……'];
  const idx = hashStr(`${j.id}|${round}|${slot}|${key}`) % pool.length;
  const notes = [];
  if (info.colorMatch) notes.push('主色正好落在我的色卡上');
  if (info.styleBonus) notes.push('三件以上踩在我的偏好上，整体感很稳');
  if (info.layerHits > 0) notes.push('外套这一层加得聪明');
  if (info.themeAffinity >= 2) notes.push('这个主题本来就很合我的胃口');
  if (info.prefHits === 0 && !info.colorMatch) notes.push('这次几乎没碰到我的偏好，下一轮换点口味试试');
  if (info.raw === 0) notes.push('我还没在这套里找到想记住的东西');
  const tail = notes.length ? `（${notes.slice(0, 2).join('；')}）` : '';
  return `${pool[idx]}${tail}`;
}

function publicJudge(j) {
  return {
    id: j.id,
    name: j.name,
    title: j.title,
    en: j.en,
    weight: j.weight,
    accent: j.accent,
    tags: j.tags.slice(),
    colors: j.colors.map((id) => {
      const c = COLORS.find((x) => x.id === id);
      return c ? { id: c.id, name: c.name, main: c.main } : { id, name: id, main: '#fff' };
    }),
    motto: j.motto,
  };
}

function publicJudges() {
  return JUDGES.map(publicJudge);
}

/* ---------------------------- 灵感卡 ---------------------------- */
function evalSpiritCond(cond, ctx) {
  const kind = cond && cond.kind;
  const count = (tag) => ctx.counts[tag] || 0;
  if (kind === 'tag') {
    const need = Math.max(1, Number(cond.need) || 1);
    return { ok: count(cond.tag) >= need, label: `「${cond.tag}」×${need}` };
  }
  if (kind === 'avoid') {
    return { ok: count(cond.tag) === 0, label: `不出现「${cond.tag}」` };
  }
  if (kind === 'pair') {
    const tags = Array.isArray(cond.tags) ? cond.tags : [];
    const need = Math.max(1, Number(cond.need) || 1);
    return { ok: tags.length > 0 && tags.every((t) => count(t) >= need), label: `${tags.map((t) => `「${t}」`).join(' + ')} 各×${need}` };
  }
  if (kind === 'layer') {
    const ok = ctx.layer >= 0 && (!cond.tag || (ctx.layerItem && ctx.layerItem.tags.includes(cond.tag)));
    return { ok, label: cond.tag ? `外套带「${cond.tag}」标签` : '穿一件外套' };
  }
  if (kind === 'sameTag') {
    const need = Math.max(1, Number(cond.need) || 3);
    const best = Object.values(ctx.counts).reduce((m, n) => Math.max(m, n), 0);
    return { ok: best >= need, label: `至少 ${need} 件共享同一标签` };
  }
  return { ok: false, label: '' };
}

/** 灵感卡判定（纯函数）：返回是否满足、得分与逐条条件结果。 */
export function evaluateSpirit(cardOrId, selections, layerIndex, colorIndex, themeOrId) {
  const card = typeof cardOrId === 'string' ? SPIRIT_CARD_BY_ID.get(cardOrId) : cardOrId;
  if (!isPlainObject(card)) {
    return { id: '', name: '', desc: '', reward: 0, satisfied: false, points: 0, conds: [], finale: false };
  }
  const ctx = outfitContext(selections, layerIndex);
  const conds = (card.kind === 'combo' ? card.conds || [] : [card]).map((c) => evalSpiritCond(c, ctx));
  const satisfied = conds.length > 0 && conds.every((c) => c.ok);
  const reward = Math.max(0, Number(card.reward) || 0);
  return {
    id: card.id,
    name: card.name,
    desc: card.desc,
    reward,
    satisfied,
    points: satisfied ? reward : 0,
    conds,
    finale: card.finale === true,
  };
}

function publicSpiritCard(card) {
  if (!card) return null;
  return {
    id: card.id,
    name: card.name,
    desc: card.desc,
    reward: card.reward,
    finale: card.finale === true,
    kind: card.kind,
  };
}

/** 每局灵感卡牌堆：常规卡洗牌后按回合各发 2 张（主卡 + 重抽备选），终场卡洗牌后取 2 张。 */
export function pickSpiritCards(rng) {
  const regular = shuffleWith(
    SPIRIT_CARDS.filter((c) => !c.finale),
    rng,
  );
  const finale = shuffleWith(
    SPIRIT_CARDS.filter((c) => c.finale),
    rng,
  );
  const options = {};
  for (let r = 1; r <= TOTAL_ROUNDS; r += 1) {
    options[r] = [regular[(r - 1) * 2], regular[(r - 1) * 2 + 1]].filter(Boolean);
  }
  options[FINALE_ROUND] = [finale[0], finale[1]].filter(Boolean);
  return options;
}

/* ---------------------------- 胜负判定 ---------------------------- */
/**
 * 旧路径胜负判定（Season 1 契约，不变）：
 * 1) 三回合总分高者胜；2) 平 → 比较三回合主题分总和；3) 仍平 → 比较三回合默契分总和；4) 仍平 → 平局 null。
 */
export function decideWinner(totals, themeTotals, synergyTotals) {
  const boards = [totals, themeTotals, synergyTotals].map((board) => {
    const a = Array.isArray(board) ? Number(board[0]) || 0 : 0;
    const b = Array.isArray(board) ? Number(board[1]) || 0 : 0;
    return [a, b];
  });
  for (const [a, b] of boards) {
    if (a > b) return 0;
    if (b > a) return 1;
  }
  return null;
}

/** 终场大秀胜负：最终总分 → 基础总分 → 主题分 → 外套分 → 默契分 → 评审分 → 灵感分 → 平局。 */
export function decideFinalWinner(grandTotals, baseTotals, themeTotals, layerTotals, synergyTotals, judgeTotals, spiritTotals) {
  const boards = [grandTotals, baseTotals, themeTotals, layerTotals, synergyTotals, judgeTotals, spiritTotals];
  for (const board of boards) {
    const a = Array.isArray(board) ? Number(board[0]) || 0 : 0;
    const b = Array.isArray(board) ? Number(board[1]) || 0 : 0;
    if (a > b) return 0;
    if (b > a) return 1;
  }
  return null;
}

function safeName(raw, slot) {
  const s = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, 16) : '';
  return s || DEFAULT_NAMES[slot] || `玩家${slot + 1}`;
}

function publicTheme(theme) {
  if (!theme) return null;
  return {
    id: theme.id,
    name: theme.name,
    en: theme.en,
    tagline: theme.tagline,
    desc: theme.desc,
    tags: theme.tags.slice(),
    palette: { ...theme.palette },
  };
}

function cloneJudgeDetail(d) {
  return {
    judgeId: d.judgeId,
    name: d.name,
    title: d.title,
    en: d.en,
    weight: d.weight,
    raw: d.raw,
    score: d.score,
    prefHits: d.prefHits,
    hotParts: d.hotParts,
    layerHits: d.layerHits,
    themeAffinity: d.themeAffinity,
    colorMatch: d.colorMatch === true,
    styleBonus: d.styleBonus === true,
    comment: d.comment,
  };
}

function cloneReveal(reveal) {
  if (!reveal) return null;
  return {
    round: reveal.round,
    themeId: reveal.themeId,
    themeName: reveal.themeName,
    themeTags: reveal.themeTags.slice(),
    timedOut: reveal.timedOut,
    isFinal: reveal.isFinal,
    isFinaleRound: reveal.isFinaleRound === true,
    roundMult: reveal.roundMult || 1,
    finale: reveal.finale === true,
    finalWinner: reveal.finalWinner,
    sameColor: reveal.sameColor,
    synergyBonus: reveal.synergyBonus,
    layerRound: Array.isArray(reveal.layerRound) ? reveal.layerRound.slice() : [0, 0],
    layerTotals: Array.isArray(reveal.layerTotals) ? reveal.layerTotals.slice() : [0, 0],
    judgeRound: Array.isArray(reveal.judgeRound) ? reveal.judgeRound.slice() : [0, 0],
    judgeTotals: Array.isArray(reveal.judgeTotals) ? reveal.judgeTotals.slice() : [0, 0],
    spiritRound: Array.isArray(reveal.spiritRound) ? reveal.spiritRound.slice() : [0, 0],
    spiritTotals: Array.isArray(reveal.spiritTotals) ? reveal.spiritTotals.slice() : [0, 0],
    spirit: reveal.spirit
      ? {
          card: reveal.spirit.card ? { ...reveal.spirit.card } : null,
          bySlot: reveal.spirit.bySlot.map((s) => ({
            id: s.id,
            name: s.name,
            desc: s.desc,
            reward: s.reward,
            satisfied: s.satisfied === true,
            points: s.points,
            finale: s.finale === true,
            conds: s.conds.map((c) => ({ ok: c.ok === true, label: c.label })),
          })),
        }
      : null,
    judges: Array.isArray(reveal.judges)
      ? reveal.judges.map((j) => ({
          id: j.id,
          name: j.name,
          title: j.title,
          en: j.en,
          weight: j.weight,
          accent: j.accent,
          bySlot: j.bySlot.map((b) => ({ ...b })),
        }))
      : [],
    combos: reveal.combos.map((c) => ({
      slot: c.slot,
      name: c.name,
      selections: c.selections.slice(),
      color: c.color,
      colorName: c.colorName,
      colorHex: c.colorHex,
      layer: c.layer,
      layerName: c.layerName,
      autoFilled: c.autoFilled,
      sealed: c.sealed,
    })),
    scores: reveal.scores.map((sc) => ({
      slot: sc.slot,
      parts: sc.parts.map((p) => ({
        part: p.part,
        partLabel: p.partLabel,
        itemId: p.itemId,
        itemName: p.itemName,
        index: p.index,
        tags: p.tags.slice(),
        matched: p.matched.slice(),
        hits: p.hits,
        points: p.points,
      })),
      themeScore: sc.themeScore,
      layerScore: sc.layerScore || 0,
      themeRound: Number.isFinite(sc.themeRound) ? sc.themeRound : sc.themeScore,
      layerRound: sc.layerRound || 0,
      synergyRound: Number.isFinite(sc.synergyRound) ? sc.synergyRound : sc.synergy,
      synergy: sc.synergy,
      judgeScore: sc.judgeScore || 0,
      spiritPoints: sc.spiritPoints || 0,
      total: sc.total,
      grand: Number.isFinite(sc.grand) ? sc.grand : sc.total,
    })),
    roundTotal: reveal.roundTotal.slice(),
    grandRound: Array.isArray(reveal.grandRound) ? reveal.grandRound.slice() : reveal.roundTotal.slice(),
    grandTotals: Array.isArray(reveal.grandTotals)
      ? reveal.grandTotals.slice()
      : [reveal.totals[0], reveal.totals[1]],
    totals: reveal.totals.slice(),
    themeTotals: reveal.themeTotals.slice(),
    synergyTotals: reveal.synergyTotals.slice(),
  };
}

export default {
  id: 'style-lab',
  title: '霓虹衣橱',
  tickRate: 30,

  create(ctx) {
    const c = isPlainObject(ctx) ? ctx : {};
    const rawPlayers = Array.isArray(c.players) ? c.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && Number(x.slot) === slot);
      return safeName(p && p.name, slot);
    });
    const rng = typeof c.rng === 'function' ? c.rng : Math.random;

    // 主题：一次抽 4 个不重复（前 3 个常规回合 + 第 4 个终场）；旧 rng 下前 3 个与 Season 1 完全一致。
    const pickedIds = pickThemes(rng, MAX_ROUNDS);
    const themes = pickedIds.map((id) => THEME_BY_ID.get(id)).filter(Boolean);
    // 保险：主题池若被改动到不足 4 个，用循环补齐（正常数据不会走到）。
    while (themes.length < MAX_ROUNDS) themes.push(THEMES[themes.length % THEMES.length]);

    // 灵感卡：常规回合每回合 2 张（主卡 + 重抽备选），终场 2 张。
    const cardOptions = pickSpiritCards(rng);

    // ---- 状态 ----
    let round = 1; // 1..TOTAL_ROUNDS 常规；FINALE_ROUND 终场
    let phase = 'prep'; // prep | reveal | over
    let phaseT = 0;
    let phaseMs = ROUND_MS;
    let theme = themes[0];
    // picks[slot][partIndex] = 0..7 | null（null = 还没点，展示/结算用默认 0）
    let picks = [new Array(PART_KEYS.length).fill(null), new Array(PART_KEYS.length).fill(null)];
    let colors = [null, null];
    let layers = [DEFAULT_LAYER, DEFAULT_LAYER];
    let rerollsLeft = [REROLLS_PER_PLAYER, REROLLS_PER_PLAYER];
    const cardChoice = { 1: 0, 2: 0, 3: 0, [FINALE_ROUND]: 0 };
    let sealed = [false, false];
    let ready = [false, false];
    let finaleReady = [false, false];
    let finaleStarted = false;
    let resolved = false; // 本回合是否已结算（防止重复结算）
    let history = []; // 已完成回合的公开摘要（不含选择）
    let totals = [0, 0]; // 基础总分（主题 + 外套 + 默契；终场轮已 ×1.5）
    let themeTotals = [0, 0];
    let layerTotals = [0, 0];
    let synergyTotals = [0, 0];
    let judgeTotals = [0, 0];
    let spiritTotals = [0, 0];
    let lastReveal = null;
    let finalWinner = null;
    let overResult = null;
    const queue = [];

    function pushEvent(evt) {
      if (evt && typeof evt.type === 'string') queue.push(evt);
    }

    function currentSpiritCard() {
      const opts = cardOptions[round] || cardOptions[1] || [];
      const idx = Math.min(Math.max(0, Number(cardChoice[round]) | 0), Math.max(0, opts.length - 1));
      return opts[idx] || null;
    }

    function effectivePicks(slot) {
      return picks[slot].map((v, i) => {
        const n = WARDROBE[PART_KEYS[i]].length;
        return Number.isInteger(v) && v >= 0 && v < n ? v : DEFAULT_SELECTION[i];
      });
    }
    function effectiveColor(slot) {
      const v = colors[slot];
      return Number.isInteger(v) && v >= 0 && v < COLORS.length ? v : DEFAULT_COLOR;
    }
    function effectiveLayer(slot) {
      return normalizeLayerIndex(layers[slot]);
    }

    // 主题开场事件在 create 时入队，第一次 tick 时随快照发给客户端。
    pushEvent({
      type: 'round-start',
      round,
      totalRounds: TOTAL_ROUNDS,
      themeId: theme.id,
      themeName: theme.name,
      themeTags: theme.tags.slice(),
      ms: ROUND_MS,
      spiritCard: publicSpiritCard(currentSpiritCard()),
    });

    function startPrep(nextRound) {
      round = nextRound;
      phase = 'prep';
      phaseT = 0;
      phaseMs = ROUND_MS;
      theme = themes[round - 1];
      picks = [new Array(PART_KEYS.length).fill(null), new Array(PART_KEYS.length).fill(null)];
      colors = [null, null];
      layers = [DEFAULT_LAYER, DEFAULT_LAYER];
      sealed = [false, false];
      ready = [false, false];
      finaleReady = [false, false];
      resolved = false;
      lastReveal = null;
      if (round > TOTAL_ROUNDS) finaleStarted = true;
      pushEvent({
        type: 'round-start',
        round,
        totalRounds: finaleStarted ? MAX_ROUNDS : TOTAL_ROUNDS,
        themeId: theme.id,
        themeName: theme.name,
        themeTags: theme.tags.slice(),
        ms: ROUND_MS,
        isFinaleRound: round > TOTAL_ROUNDS,
        spiritCard: publicSpiritCard(currentSpiritCard()),
      });
    }

    function sealSlot(slot) {
      sealed[slot] = true;
      // 定妆即补齐未选部位 / 未选主色 / 外套（服务端权威，之后不允许再改）
      for (let i = 0; i < PART_KEYS.length; i += 1) {
        if (!Number.isInteger(picks[slot][i])) picks[slot][i] = DEFAULT_SELECTION[i];
      }
      if (!Number.isInteger(colors[slot])) colors[slot] = DEFAULT_COLOR;
      layers[slot] = effectiveLayer(slot);
      pushEvent({
        type: 'seal',
        slot,
        round,
        sealed: sealed.slice(),
        allSealed: sealed[0] && sealed[1],
      });
      if (sealed[0] && sealed[1]) resolveRound({ timedOut: false });
    }

    function resolveRound({ timedOut = false } = {}) {
      if (resolved || phase !== 'prep' || overResult) return;
      resolved = true;
      const isFinaleRound = round > TOTAL_ROUNDS;
      const roundMult = isFinaleRound ? FINALE_MULTIPLIER : 1;
      const card = currentSpiritCard();
      // 时间到：未定妆一方未选部位用默认选项 / 默认主色 / 不穿外套补齐；已定妆一方早已补齐。
      const combos = [0, 1].map((slot) => {
        const autoFilled =
          !sealed[slot] &&
          (picks[slot].some((v) => !Number.isInteger(v)) || !Number.isInteger(colors[slot]));
        for (let i = 0; i < PART_KEYS.length; i += 1) {
          if (!Number.isInteger(picks[slot][i])) picks[slot][i] = DEFAULT_SELECTION[i];
        }
        if (!Number.isInteger(colors[slot])) colors[slot] = DEFAULT_COLOR;
        layers[slot] = effectiveLayer(slot);
        const layerInfo = scoreLayer(theme, layers[slot]);
        return {
          slot,
          name: names[slot],
          selections: picks[slot].slice(),
          color: colors[slot],
          colorName: COLORS[colors[slot]].name,
          colorHex: COLORS[colors[slot]].main,
          layer: layers[slot],
          layerName: layerInfo.layerName,
          autoFilled,
          sealed: sealed[slot],
        };
      });
      const scored = combos.map((combo) => scoreOutfit(theme, combo.selections, combo.color));
      const layerScored = combos.map((combo) => scoreLayer(theme, combo.layer));
      const sameColor = combos[0].color === combos[1].color;
      const synergyBonus = sameColor ? SYNERGY_BONUS : 0;
      const judgeRound = [0, 0];
      const judgeDetailBySlot = [0, 1].map((slot) =>
        JUDGES.map((judge) => {
          const info = judgeScoreFor(judge, theme, combos[slot].selections, combos[slot].layer, combos[slot].color);
          const comment = judgeCommentFor(judge, info, {
            round,
            slot,
            key: `${combos[slot].selections.join('-')}|${combos[slot].layer}|${combos[slot].color}`,
          });
          return {
            judgeId: judge.id,
            name: judge.name,
            title: judge.title,
            en: judge.en,
            weight: judge.weight,
            ...info,
            comment,
          };
        }),
      );
      for (let slot = 0; slot < 2; slot += 1) {
        judgeRound[slot] = judgeDetailBySlot[slot].reduce((sum, d) => sum + d.score, 0);
      }
      const spiritBySlot = combos.map((combo) => evaluateSpirit(card, combo.selections, combo.layer, combo.color, theme));
      const spiritRound = spiritBySlot.map((s) => s.points);
      const perSlot = [0, 1].map((slot) => {
        const themeRound = Math.round(scored[slot].themeScore * roundMult);
        const layerRound = Math.round(layerScored[slot].points * roundMult);
        const synergyRound = Math.round(synergyBonus * roundMult);
        return {
          themeScore: scored[slot].themeScore,
          layerScore: layerScored[slot].points,
          themeRound,
          layerRound,
          synergyRound,
          synergy: synergyBonus,
          total: themeRound + layerRound + synergyRound,
          grand: themeRound + layerRound + synergyRound + judgeRound[slot] + spiritRound[slot],
          parts: scored[slot].parts,
        };
      });
      const roundTotal = [perSlot[0].total, perSlot[1].total];
      const grandRound = [perSlot[0].grand, perSlot[1].grand];
      for (let slot = 0; slot < 2; slot += 1) {
        totals[slot] += roundTotal[slot];
        themeTotals[slot] += perSlot[slot].themeRound;
        layerTotals[slot] += perSlot[slot].layerRound;
        synergyTotals[slot] += perSlot[slot].synergyRound;
        judgeTotals[slot] += judgeRound[slot];
        spiritTotals[slot] += spiritRound[slot];
      }
      const grandTotals = [totals[0] + judgeTotals[0] + spiritTotals[0], totals[1] + judgeTotals[1] + spiritTotals[1]];
      const isFinal = round >= TOTAL_ROUNDS;
      const scores = perSlot.map((p, slot) => ({
        slot,
        parts: p.parts,
        themeScore: p.themeScore,
        layerScore: p.layerScore,
        themeRound: p.themeRound,
        layerRound: p.layerRound,
        synergyRound: p.synergyRound,
        synergy: p.synergy,
        judgeScore: judgeRound[slot],
        spiritPoints: spiritRound[slot],
        total: p.total,
        grand: p.grand,
      }));
      const reveal = {
        round,
        themeId: theme.id,
        themeName: theme.name,
        themeTags: theme.tags.slice(),
        timedOut,
        isFinal,
        isFinaleRound,
        roundMult,
        finale: isFinaleRound,
        finalWinner: null,
        sameColor,
        synergyBonus,
        layerRound: [perSlot[0].layerRound, perSlot[1].layerRound],
        layerTotals: layerTotals.slice(),
        judgeRound: judgeRound.slice(),
        judgeTotals: judgeTotals.slice(),
        spiritRound: spiritRound.slice(),
        spiritTotals: spiritTotals.slice(),
        judges: JUDGES.map((j, ji) => ({
          id: j.id,
          name: j.name,
          title: j.title,
          en: j.en,
          weight: j.weight,
          accent: j.accent,
          bySlot: [0, 1].map((slot) => {
            const d = judgeDetailBySlot[slot][ji];
            return {
              slot,
              score: d.score,
              raw: d.raw,
              prefHits: d.prefHits,
              hotParts: d.hotParts,
              layerHits: d.layerHits,
              themeAffinity: d.themeAffinity,
              colorMatch: d.colorMatch,
              styleBonus: d.styleBonus,
              comment: d.comment,
            };
          }),
        })),
        spirit: {
          card: publicSpiritCard(card),
          bySlot: spiritBySlot,
        },
        combos,
        scores,
        roundTotal: roundTotal.slice(),
        grandRound: grandRound.slice(),
        grandTotals: grandTotals.slice(),
        totals: totals.slice(),
        themeTotals: themeTotals.slice(),
        synergyTotals: synergyTotals.slice(),
      };
      if (isFinal) {
        reveal.finalWinner = isFinaleRound
          ? decideFinalWinner(grandTotals, totals, themeTotals, layerTotals, synergyTotals, judgeTotals, spiritTotals)
          : decideWinner(totals, themeTotals, synergyTotals);
      }
      lastReveal = reveal;
      history.push({
        round,
        themeId: theme.id,
        themeName: theme.name,
        themeTotal: [perSlot[0].themeRound, perSlot[1].themeRound],
        layerTotal: [perSlot[0].layerRound, perSlot[1].layerRound],
        synergy: [perSlot[0].synergyRound, perSlot[1].synergyRound],
        judge: judgeRound.slice(),
        spirit: spiritRound.slice(),
        total: roundTotal.slice(),
        grandTotal: grandRound.slice(),
        sameColor,
        spiritCardId: card ? card.id : '',
        totals: totals.slice(),
        themeTotals: themeTotals.slice(),
        synergyTotals: synergyTotals.slice(),
        layerTotals: layerTotals.slice(),
        judgeTotals: judgeTotals.slice(),
        spiritTotals: spiritTotals.slice(),
      });
      phase = 'reveal';
      phaseT = 0;
      phaseMs = REVEAL_MS;
      ready = [false, false];
      finaleReady = [false, false];
      pushEvent({
        type: 'reveal',
        round,
        timedOut,
        sameColor,
        synergyBonus,
        roundTotal: roundTotal.slice(),
        totals: totals.slice(),
        grandTotals: grandTotals.slice(),
        grandRound: grandRound.slice(),
        judgeRound: judgeRound.slice(),
        judgeTotals: judgeTotals.slice(),
        spiritRound: spiritRound.slice(),
        spiritTotals: spiritTotals.slice(),
        layerRound: reveal.layerRound.slice(),
        isFinal,
        isFinaleRound,
        roundMult,
        finalWinner: reveal.finalWinner,
        autoFilled: combos.map((combo) => combo.autoFilled),
        sealed: sealed.slice(),
        spiritCardId: card ? card.id : '',
        spiritSatisfied: spiritBySlot.map((s) => s.satisfied),
      });
    }

    function finishMatch() {
      if (phase === 'over' || overResult) return;
      const usedFinale = finaleStarted || history.some((h) => h.round > TOTAL_ROUNDS);
      const grandTotals = [totals[0] + judgeTotals[0] + spiritTotals[0], totals[1] + judgeTotals[1] + spiritTotals[1]];
      const winner = usedFinale
        ? decideFinalWinner(grandTotals, totals, themeTotals, layerTotals, synergyTotals, judgeTotals, spiritTotals)
        : decideWinner(totals, themeTotals, synergyTotals);
      finalWinner = winner;
      if (lastReveal) lastReveal.finalWinner = winner;
      phase = 'over';
      phaseT = 0;
      phaseMs = 0;
      ready = [false, false];
      finaleReady = [false, false];
      overResult = buildResult(winner, usedFinale);
      pushEvent({
        type: 'match-over',
        round: usedFinale ? FINALE_ROUND : TOTAL_ROUNDS,
        winner,
        totals: (usedFinale ? grandTotals : totals).slice(),
        finale: usedFinale,
      });
    }

    function advanceFromReveal() {
      if (phase !== 'reveal') return;
      if (round >= TOTAL_ROUNDS) {
        finishMatch();
        return;
      }
      startPrep(round + 1);
    }

    function buildResult(winner, usedFinale) {
      const grandTotals = [totals[0] + judgeTotals[0] + spiritTotals[0], totals[1] + judgeTotals[1] + spiritTotals[1]];
      const headline = usedFinale ? grandTotals : totals;
      const headRows = usedFinale
        ? [
            { label: '总得分', p1: String(grandTotals[0]), p2: String(grandTotals[1]) },
            { label: '主题分', p1: String(themeTotals[0]), p2: String(themeTotals[1]) },
            { label: '外套分', p1: String(layerTotals[0]), p2: String(layerTotals[1]) },
            { label: '默契分', p1: String(synergyTotals[0]), p2: String(synergyTotals[1]) },
            { label: '评审分', p1: String(judgeTotals[0]), p2: String(judgeTotals[1]) },
            { label: '灵感分', p1: String(spiritTotals[0]), p2: String(spiritTotals[1]) },
          ]
        : [
            { label: '总得分', p1: String(totals[0]), p2: String(totals[1]) },
            { label: '主题分', p1: String(themeTotals[0]), p2: String(themeTotals[1]) },
            { label: '默契分', p1: String(synergyTotals[0]), p2: String(synergyTotals[1]) },
          ];
      const roundRows = history.map((h) => ({
        label: `第 ${h.round} 回合`,
        p1: String(usedFinale ? h.grandTotal[0] : h.total[0]),
        p2: String(usedFinale ? h.grandTotal[1] : h.total[1]),
      }));
      return {
        winner: winner === 0 || winner === 1 ? winner : null,
        reason: 'finished',
        stats: {
          summary: `${headline[0]} : ${headline[1]}`,
          rows: [...headRows, ...roundRows],
          // 结构化附加字段（App 结算层只用 summary / rows；这里留给调试与后续扩展）
          totals: headline.slice(),
          baseTotals: totals.slice(),
          grandTotals: grandTotals.slice(),
          themeTotals: themeTotals.slice(),
          layerTotals: layerTotals.slice(),
          synergyTotals: synergyTotals.slice(),
          judgeTotals: judgeTotals.slice(),
          spiritTotals: spiritTotals.slice(),
          finale: usedFinale,
          rounds: history.map((h) => ({
            round: h.round,
            themeId: h.themeId,
            themeName: h.themeName,
            themeTotal: h.themeTotal.slice(),
            layerTotal: h.layerTotal.slice(),
            synergy: h.synergy.slice(),
            judge: h.judge.slice(),
            spirit: h.spirit.slice(),
            total: h.total.slice(),
            grandTotal: h.grandTotal.slice(),
            sameColor: h.sameColor,
            spiritCardId: h.spiritCardId,
          })),
          themes: themes.map((t) => ({ id: t.id, name: t.name, en: t.en })),
          judges: JUDGES.map((j) => ({
            id: j.id,
            name: j.name,
            title: j.title,
            en: j.en,
            weight: j.weight,
            total: [
              history.reduce((sum, h) => sum + (h.judge[0] || 0), 0),
              history.reduce((sum, h) => sum + (h.judge[1] || 0), 0),
            ],
          })),
        },
      };
    }

    // ---- 输入（全部校验；非法/重复/过期输入一律忽略） ----
    function input(slot, payload) {
      if (slot !== 0 && slot !== 1) return;
      if (!isPlainObject(payload)) return;
      if (overResult || phase === 'over') return;
      const type = payload.type;
      if (typeof type !== 'string') return;

      if (phase === 'prep') {
        if (type === 'pick') {
          if (sealed[slot]) return; // 定妆后不能再改
          const cat = payload.cat;
          if (typeof cat !== 'string') return;
          const partIndex = PART_KEYS.indexOf(cat);
          if (partIndex < 0) return;
          const idx = normalizePickIndex(cat, payload.idx);
          if (idx === null) return;
          picks[slot][partIndex] = idx;
          return;
        }
        if (type === 'color') {
          if (sealed[slot]) return;
          const idx = payload.idx;
          if (!Number.isInteger(idx) || idx < 0 || idx >= COLORS.length) return;
          colors[slot] = idx;
          return;
        }
        if (type === 'layer') {
          // 新增可选部位「外套」：idx ∈ [-1, LAYERS.outer.length - 1]；-1 = 不穿
          if (sealed[slot]) return;
          const idx = payload.idx;
          if (!Number.isInteger(idx) || idx < -1 || idx >= LAYERS.outer.length) return;
          layers[slot] = idx;
          return;
        }
        if (type === 'reroll') {
          // 重抽灵感卡：每位玩家每局 1 次；重抽后当前回合换成备选卡（全桌共享）
          if (sealed[slot]) return;
          if (rerollsLeft[slot] <= 0) return;
          const opts = cardOptions[round] || [];
          const cur = cardChoice[round] | 0;
          if (cur + 1 >= opts.length) return;
          rerollsLeft[slot] -= 1;
          cardChoice[round] = cur + 1;
          pushEvent({
            type: 'spirit-reroll',
            slot,
            round,
            rerollsLeft: rerollsLeft.slice(),
            card: publicSpiritCard(currentSpiritCard()),
          });
          return;
        }
        if (type === 'seal') {
          if (sealed[slot]) return; // 防重复定妆
          sealSlot(slot);
          return;
        }
        // prep 阶段的 next / finale / 未知类型：忽略
        return;
      }

      if (phase === 'reveal') {
        if (type === 'next') {
          if (ready[slot]) return; // 防重复点击
          if (overResult) return;
          ready[slot] = true;
          pushEvent({
            type: 'ready',
            slot,
            round,
            ready: ready.slice(),
            allReady: ready[0] && ready[1],
          });
          if (ready[0] && ready[1]) advanceFromReveal();
          return;
        }
        if (type === 'finale') {
          // 终场大秀：第 3 回合揭晓时双方都点 → 进入第 4 回合（旧 next 路径不受影响）
          if (round !== TOTAL_ROUNDS || finaleStarted) return;
          if (finaleReady[slot]) return;
          finaleReady[slot] = true;
          pushEvent({
            type: 'finale-ready',
            slot,
            round,
            ready: finaleReady.slice(),
            allReady: finaleReady[0] && finaleReady[1],
          });
          if (finaleReady[0] && finaleReady[1]) startPrep(FINALE_ROUND);
          return;
        }
        return; // 揭晓阶段只接受「下一回合 / 终场大秀」
      }
    }

    // ---- 固定步长推进 ----
    function tick(dtMs) {
      if (overResult) return;
      const dt = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
      if (!dt) return;
      phaseT += dt;
      if (phase === 'prep') {
        if (phaseT + EPS >= phaseMs) resolveRound({ timedOut: true });
      } else if (phase === 'reveal') {
        if (phaseT + EPS >= phaseMs) {
          // 第 3 回合揭晓超时：只要有人点了「终场大秀」就自动进入终场；无人点则走旧路径直接结束（旧测试/旧客户端兼容）。
          if (round === TOTAL_ROUNDS && !finaleStarted && (finaleReady[0] || finaleReady[1])) startPrep(FINALE_ROUND);
          else advanceFromReveal();
        }
      }
    }

    // ---- 公共快照：只有公开信息，任何阶段都不含选择 / 外套 / 分数 ----
    function snapshot() {
      return {
        game: 'style-lab',
        phase,
        round,
        totalRounds: finaleStarted ? MAX_ROUNDS : TOTAL_ROUNDS,
        theme: publicTheme(theme),
        phaseMs,
        phaseT: Math.round(phaseT),
        sealed: sealed.slice(),
        ready: ready.slice(),
        finaleReady: finaleReady.slice(),
        finaleAvailable: phase === 'reveal' && round === TOTAL_ROUNDS && !finaleStarted,
        spiritCard: publicSpiritCard(currentSpiritCard()),
      };
    }

    // ---- 私密快照：准备阶段只给本人自己的选择（含外套），对手只有「是否定妆」 ----
    function snapshotFor(slot) {
      const mine = slot === 0 || slot === 1 ? slot : 0;
      const other = 1 - mine;
      const revealed = phase === 'reveal' || phase === 'over';
      const snap = {
        game: 'style-lab',
        mySlot: mine,
        phase,
        round,
        totalRounds: finaleStarted ? MAX_ROUNDS : TOTAL_ROUNDS,
        theme: publicTheme(theme),
        phaseMs,
        phaseT: Math.round(phaseT),
        sealed: sealed.slice(),
        ready: ready.slice(),
        me: {
          slot: mine,
          name: names[mine],
          selections: effectivePicks(mine),
          color: effectiveColor(mine),
          sealed: sealed[mine],
          ready: ready[mine],
          layer: effectiveLayer(mine),
          rerollsLeft: rerollsLeft[mine],
        },
        // 准备阶段对手信息仅限进度（是否定妆 / 是否点了下一回合 / 是否点了终场）；不含任何选择、外套、主色、分数
        opp: {
          slot: other,
          name: names[other],
          sealed: sealed[other],
          ready: ready[other],
        },
        // 历史回合摘要（均已公开；不含选择详情）
        history: history.map((h) => ({
          round: h.round,
          themeId: h.themeId,
          themeName: h.themeName,
          themeTotal: h.themeTotal.slice(),
          layerTotal: h.layerTotal.slice(),
          synergy: h.synergy.slice(),
          judge: h.judge.slice(),
          spirit: h.spirit.slice(),
          total: h.total.slice(),
          grandTotal: h.grandTotal.slice(),
          sameColor: h.sameColor,
          spiritCardId: h.spiritCardId,
        })),
        totals: totals.slice(),
        themeTotals: themeTotals.slice(),
        synergyTotals: synergyTotals.slice(),
        layerTotals: layerTotals.slice(),
        judgeTotals: judgeTotals.slice(),
        spiritTotals: spiritTotals.slice(),
        grandTotals: [totals[0] + judgeTotals[0] + spiritTotals[0], totals[1] + judgeTotals[1] + spiritTotals[1]],
        judges: publicJudges(),
        spiritCard: publicSpiritCard(currentSpiritCard()),
        rerolls: rerollsLeft.slice(),
        finaleReady: finaleReady.slice(),
        finaleAvailable: phase === 'reveal' && round === TOTAL_ROUNDS && !finaleStarted,
        reveal: revealed ? cloneReveal(lastReveal) : null,
        winner: phase === 'over' ? finalWinner : null,
      };
      return snap;
    }

    return {
      input,
      tick,
      snapshot,
      snapshotFor,
      events() {
        if (!queue.length) return [];
        return queue.splice(0, queue.length);
      },
      result() {
        return overResult;
      },
    };
  },
};
