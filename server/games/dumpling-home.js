// 团子小窝 DUMPLING HOME — 服务端权威插件（长线 / 双人合作养成）
// ---------------------------------------------------------------------------
// 玩法：两位家长共用一只团子，每天各有 3 点行动力；喂饭 / 洗澡 / 玩耍 / 训练 / 散步
// 各消耗 1 点行动力。两人都用完行动力后，一起点「打烊睡觉」进入下一天；
// 每 7 天结算一周，共 4 周，第 4 周毕业。
//
// 结算约定（与 lead 对齐）：
//   - 第 1–3 周：房间保持 playing。睡觉 → 夜晚 1.2s → 状态 weekSettle，游戏自己 emit
//     `week-clear`（payload 与 coop 结算同构：{coop:true, title, summary, notes, ...}），
//     存档已写盘；任意一位家长发送 `{type:'continue'}` 后回到 playing（下一周第 1 天）。
//   - 第 4 周：睡觉 → 夜晚结束 → 状态 finished，`result()` 返回
//     { winner:null, reason:'week-clear', stats:{coop:true, title:'团子毕业礼', summary, notes} }，
//     由 App 结算层展示；房间随之结束。
//   - 普通日：只有夜晚过渡与 `day-start` 事件，不弹结算层。
//
// 本地存档（ctx.store，3 槽）：
//   - 进入先 status:'menu'；处理 save:new / save:load / save:delete；自动存档在
//     每次动作后、过夜后、周结算后 / continue 后。
//   - 每帧 snapshot 带 save-kit 标准 save 字段；ctx.store 缺失/抛错时游戏仍可玩，
//     只是不落盘（emit notice 提醒）。
//   - 读档恢复：日历 / 四维 / 成长值 / 阶段 / 金币 / 默契 / 行动力 / 合拍状态 /
//     物品 / 回忆 / 偏好统计 / 最近动态 / 是否处于周结算待确认 / 是否已毕业。
//
// 输入（全部做类型/范围校验，坏输入忽略或 emit reject）：
//   {type:'act', action:'feed'|'bath'|'play'|'train'|'walk', choice:'...'}
//   {type:'sleep'}
//   {type:'continue'}            // 仅 weekSettle
//   {type:'back-to-menu'}        // 仅 finished（看毕业纪念册后回存档菜单）
//   {type:'save:new'|'save:load'|'save:delete', slot:1|2|3}   // 仅菜单
//
// 状态：menu | playing | sleeping | weekSettle | finished
// （snapshot.status 为内部状态；snapshot.save.status 只有 'menu' / 'playing'。）
import { SAVE_SLOTS as STORE_SLOTS } from '../saveStore.js';

export const GAME_ID = 'dumpling-home';
export const SAVE_VERSION = 1;
export const SAVE_SLOT_COUNT = 3;
export const DAYS_PER_WEEK = 7;
export const TOTAL_WEEKS = 4;
export const TOTAL_DAYS = DAYS_PER_WEEK * TOTAL_WEEKS;
export const AP_PER_DAY = 3;
export const NIGHT_MS = 1200;
export const HARMONY_WINDOW_MS = 120000;
export const HARMONY_PER_DAY = 3;
export const LOW_STAT = 25;

export const STAT_IDS = ['hunger', 'clean', 'mood', 'energy'];
export const ACTION_IDS = ['feed', 'bath', 'play', 'train', 'walk'];

/** 成长阶段：幼团 → 软团 → 圆团 → 星团。只在每周结算时更新阶段。 */
export const STAGES = [
  { id: 1, name: '幼团', min: 0 },
  { id: 2, name: '软团', min: 70 },
  { id: 3, name: '圆团', min: 150 },
  { id: 4, name: '星团', min: 235 },
];

export const INITIAL_PET = { hunger: 68, clean: 72, mood: 74, energy: 70 };

/** 过夜变化：会饿一点、脏一点，但睡一觉体力回满；不会死亡，也不会有惩罚性事件。 */
export const NIGHT_DELTAS = { hunger: -10, clean: -6, mood: -2, energy: 30 };

export const WEEK_TITLES = {
  1: '第 1 周 · 软软的一周',
  2: '第 2 周 · 暖烘烘的一周',
  3: '第 3 周 · 亮晶晶的一周',
  4: '团子毕业礼',
};

export const CARE_LABELS = { 0: '慢慢来', 1: '稳稳当当', 2: '暖烘烘', 3: '闪闪发光' };

export const ITEMS = [
  { id: 'nightlight', week: 1, label: '星星小夜灯' },
  { id: 'yarnbasket', week: 2, label: '毛线球篮' },
  { id: 'plant', week: 3, label: '窗边绿植' },
  { id: 'starmobile', week: 4, label: '星星风铃' },
];

export const MEMORIES = [
  { id: 'mem-week1', week: 1, title: '第一声「咕噜」', text: '团子第一次把饭团吃得干干净净，还打了个小小的饱嗝。' },
  { id: 'mem-week2', week: 2, title: '泡泡里的笑声', text: '洗澡时团子把自己缩进泡泡里，只露出一双亮晶晶的眼睛。' },
  { id: 'mem-week3', week: 3, title: '夜灯下的小秘密', text: '小夜灯亮起来的那晚，团子对着光晕许了一个愿：希望明天你们还来。' },
  { id: 'mem-week4', week: 4, title: '毕业照', text: '团子戴着星星，站在你们中间。快门响的时候，它笑得比谁都圆。' },
];

export const ENDINGS = {
  star: {
    title: '星光毕业礼',
    line: '团子长成了亮晶晶的星团，戴着你们用四周时光编的小星星，在满屋灯光里毕业啦。',
  },
  warm: {
    title: '暖烘烘毕业礼',
    line: '团子圆滚滚地毕业啦，怀里抱着你们给的每一份温柔，笑得像刚出炉的小面包。',
  },
  gentle: {
    title: '慢慢长大毕业礼',
    line: '团子慢慢悠悠地毕业啦。它也许不是最闪亮的那一只，但它是你们俩独一无二的小团子。',
  },
};

/* ============================================================================
 * Season 2「访客 × 小窝商店 × 性格天赋 × 接接乐」新增数据表
 * ----------------------------------------------------------------------------
 * 兼容约定：以下内容全部只在「新输入」发生时生效（event / shop / use / minigame），
 * 旧流程（只发 act / sleep / continue）不会触发它们，也不会消耗 ctx.rng 之外的新随机；
 * 因此 Season 1 的数值、周结算、结局与旧测试完全保持原样。
 * ========================================================================== */

/** 天赋 / 性格 id（与五种行动一一对应）。 */
export const TALENT_IDS = ['foodie', 'neat', 'playful', 'scholar', 'explorer'];
export const ACTION_TO_TALENT = { feed: 'foodie', bath: 'neat', play: 'playful', train: 'scholar', walk: 'explorer' };

/** 性格 / 天赋倾向：由照顾方式（五种行动占比）形成，不消耗随机数。 */
export const PERSONALITIES = [
  {
    id: 'foodie',
    action: 'feed',
    name: '小美食家',
    en: 'FOODIE',
    talentName: '美食天赋',
    color: '#ffb347',
    desc: '一闻到香味就挪不动步子，喂饭总能喂到心坎里。',
  },
  {
    id: 'neat',
    action: 'bath',
    name: '香香管家',
    en: 'NEAT',
    talentName: '香香天赋',
    color: '#7fd8ff',
    desc: '泡泡和毛巾是它的安全感，小窝总是干干净净。',
  },
  {
    id: 'playful',
    action: 'play',
    name: '玩心艺术家',
    en: 'PLAYFUL',
    talentName: '玩心天赋',
    color: '#ff8fc7',
    desc: '毛线球、纸箱和音乐都是舞台，快乐是它的第一生产力。',
  },
  {
    id: 'scholar',
    action: 'train',
    name: '小小书虫',
    en: 'SCHOLAR',
    talentName: '学识天赋',
    color: '#b79cff',
    desc: '字卡和星图能看一下午，问题比饭粒还多。',
  },
  {
    id: 'explorer',
    action: 'walk',
    name: '远行探险家',
    en: 'EXPLORER',
    talentName: '远行天赋',
    color: '#8fe3b0',
    desc: '一出门就精神，每片落叶都值得蹲下来研究半天。',
  },
];
const PERSONALITY_BY_ID = Object.assign(Object.create(null), Object.fromEntries(PERSONALITIES.map((p) => [p.id, p])));
const TALENT_NAME = Object.assign(Object.create(null), Object.fromEntries(PERSONALITIES.map((p) => [p.id, p.talentName])));

/** 纪念品：只在访客事件里获得，记入「小窝手账」与毕业纪念册。 */
export const KEEPSAKES = [
  { id: 'postcard', label: '远方明信片', icon: 'mail' },
  { id: 'album', label: '旧相册', icon: 'album' },
  { id: 'meteor-photo', label: '流星合照', icon: 'star' },
  { id: 'portrait', label: '画家肖像', icon: 'frame' },
  { id: 'star-wrap', label: '星星糖纸', icon: 'wrap' },
  { id: 'pressed-flower', label: '小野花书签', icon: 'flower' },
];
const KEEPSAKE_MAP = Object.assign(Object.create(null), Object.fromEntries(KEEPSAKES.map((k) => [k.id, k])));

/**
 * 访客 / 事件卡（14 个；每个 2–3 个可分支选项，带对话与后果）。
 * choice 字段：effects（数值）、growth、cost/gain（金币）、bond、talent（天赋 +1）、keepsake、requires（升级/装饰解锁）。
 * 选择「天赋」且与当前性格一致时：额外 +1 天赋与 +2 心情（性格契合）。
 */
export const EVENT_CARDS = [
  {
    id: 'orange-cat',
    guest: '邻居橘猫',
    title: '窗台上的客人',
    icon: 'cat',
    text: '一只橘猫蹲在窗台，尾巴一甩一甩，团子隔着玻璃和它对望。',
    choices: [
      { id: 'share', label: '分它一半点心', desc: '饱食 −4 · 心情 +8 · 成长 +1', effects: { hunger: -4, mood: 8 }, growth: 1 },
      { id: 'play', label: '让团子和它玩一会儿', desc: '心情 +7 · 体力 −4', effects: { mood: 7, energy: -4 }, growth: 1 },
      { id: 'treat', label: '开一罐小鱼干招待它', desc: '花 2 金币 · 心情 +12 · 默契 +1 · 玩心天赋 +1', cost: 2, effects: { mood: 12 }, bond: 1, talent: 'playful', growth: 1 },
    ],
  },
  {
    id: 'mail-parcel',
    guest: '星星邮差',
    title: '远方的包裹',
    icon: 'mail',
    text: '邮差放下一只系着星形绳结的包裹：「是从很远很远的地方寄来的。」',
    choices: [
      { id: 'open', label: '一起拆开', desc: '心情 +7 · 成长 +1', effects: { mood: 7 }, growth: 1, keepsake: 'postcard' },
      { id: 'reply', label: '回寄一张明信片', desc: '花 1 金币 · 默契 +2 · 心情 +4', cost: 1, effects: { mood: 4 }, bond: 2, keepsake: 'postcard' },
      { id: 'wrap', label: '把包装纸折成星星', desc: '心情 +5 · 玩心天赋 +1', effects: { mood: 5 }, talent: 'playful', keepsake: 'star-wrap' },
    ],
  },
  {
    id: 'lantern-market',
    guest: '夜市摊主',
    title: '糖画摊的灯',
    icon: 'market',
    text: '夜市拐角，糖画摊的灯亮得像一颗小太阳，摊主朝团子招了招手。',
    choices: [
      { id: 'buy', label: '买一支小团子糖画', desc: '花 1 金币 · 心情 +8 · 成长 +1', cost: 1, effects: { mood: 8 }, growth: 1, keepsake: 'star-wrap' },
      { id: 'help', label: '帮摊主吆喝几声', desc: '赚 2 金币 · 体力 −6 · 心情 +2', gain: 2, effects: { energy: -6, mood: 2 }, growth: 1 },
      { id: 'bake', label: '用小厨房烤饼干去卖', desc: '需暖炉小厨房 · 赚 4 金币 · 体力 −6 · 美食天赋 +1', requires: { upgrade: 'kitchen' }, gain: 4, effects: { energy: -6 }, growth: 1, talent: 'foodie' },
    ],
  },
  {
    id: 'leaky-roof',
    guest: '漏雨午后',
    title: '屋顶的小雨滴',
    icon: 'rain',
    text: '午后下起太阳雨，小窝的屋檐滴答滴答，团子仰着头数雨滴。',
    choices: [
      { id: 'fix', label: '自己爬上去修一修', desc: '体力 −9 · 心情 −3 · 赚 2 金币 · 成长 +1 · 远行天赋 +1', gain: 2, effects: { energy: -9, mood: -3 }, growth: 1, talent: 'explorer' },
      { id: 'call', label: '请师傅来修', desc: '花 2 金币 · 心情 −1', cost: 2, effects: { mood: -1 } },
      { id: 'listen', label: '拿盆接着，听雨唱歌', desc: '心情 +4 · 清洁 −5 · 成长 +1', effects: { mood: 4, clean: -5 }, growth: 1 },
    ],
  },
  {
    id: 'sneeze',
    guest: '团子打喷嚏',
    title: '阿嚏！',
    icon: 'sick',
    text: '团子连打了三个小喷嚏，鼻尖红红的，还逞强说「没事」。',
    choices: [
      { id: 'ginger', label: '煮一壶姜茶', desc: '饱食 +8 · 体力 +5 · 心情 +2', effects: { hunger: 8, energy: 5, mood: 2 }, growth: 1 },
      { id: 'blanket', label: '裹进小被子捂一捂', desc: '体力 +8 · 心情 +3 · 成长 +1 · 香香天赋 +1', effects: { energy: 8, mood: 3 }, growth: 1, talent: 'neat' },
      { id: 'doctor', label: '带它去看医生', desc: '花 2 金币 · 体力 +10 · 清洁 +4 · 心情 +4', cost: 2, effects: { energy: 10, clean: 4, mood: 4 }, growth: 1 },
    ],
  },
  {
    id: 'street-guitar',
    guest: '街角吉他手',
    title: '晚风里的和弦',
    icon: 'music',
    text: '街角有人抱着吉他，晚风把和弦吹得软软的，团子晃起了脑袋。',
    choices: [
      { id: 'listen', label: '一起听完这一首', desc: '心情 +7 · 默契 +1', effects: { mood: 7 }, bond: 1 },
      { id: 'sing', label: '让团子跟着唱', desc: '心情 +6 · 成长 +2 · 玩心天赋 +1 · 体力 −5', effects: { mood: 6, energy: -5 }, growth: 2, talent: 'playful' },
      { id: 'tip', label: '往琴盒里放一枚硬币', desc: '花 1 金币 · 心情 +4 · 默契 +2', cost: 1, effects: { mood: 4 }, bond: 2 },
    ],
  },
  {
    id: 'old-album',
    guest: '旧相册',
    title: '被翻出来的时光',
    icon: 'album',
    text: '整理柜子时翻出一本旧相册，里面的你们比现在年轻一点点。',
    choices: [
      { id: 'browse', label: '一起翻一翻', desc: '心情 +6 · 默契 +2 · 纪念品「旧相册」', effects: { mood: 6 }, bond: 2, keepsake: 'album' },
      { id: 'tell', label: '给团子讲照片里的故事', desc: '成长 +3 · 心情 +4 · 学识天赋 +1', effects: { mood: 4 }, growth: 3, talent: 'scholar' },
      { id: 'tidy', label: '擦干净收回柜子', desc: '清洁 +3 · 体力 +3', effects: { clean: 3, energy: 3 }, growth: 1 },
    ],
  },
  {
    id: 'lost-bee',
    guest: '迷路的小蜜蜂',
    title: '窗台上来了一朵会飞的花',
    icon: 'bee',
    text: '一只小蜜蜂在窗台打转，像是找不到回家的路。',
    choices: [
      { id: 'send', label: '把它送回花丛', desc: '心情 +5 · 体力 −3 · 成长 +1', effects: { mood: 5, energy: -3 }, growth: 1 },
      { id: 'watch', label: '留在窗台看它歇一会儿', desc: '心情 +4 · 清洁 +2', effects: { mood: 4, clean: 2 } },
      { id: 'garden', label: '用花园里的小花招待它', desc: '需窗边小花园 · 心情 +8 · 成长 +2 · 默契 +1 · 远行天赋 +1', requires: { upgrade: 'garden' }, effects: { mood: 8 }, growth: 2, bond: 1, talent: 'explorer', keepsake: 'pressed-flower' },
    ],
  },
  {
    id: 'meteor-shower',
    guest: '流星雨之夜',
    title: '今晚的愿望额度',
    icon: 'star',
    text: '天气预报说今晚有流星雨，团子早早搬好小板凳，仰着脸等第一颗。',
    choices: [
      { id: 'wish', label: '一起许个愿', desc: '心情 +7 · 默契 +2', effects: { mood: 7 }, bond: 2 },
      { id: 'teach', label: '教团子认星座', desc: '心情 +5 · 成长 +3 · 学识天赋 +1', effects: { mood: 5 }, growth: 3, talent: 'scholar' },
      { id: 'photo', label: '拍一张三人的合照', desc: '心情 +4 · 纪念品「流星合照」', effects: { mood: 4 }, keepsake: 'meteor-photo' },
    ],
  },
  {
    id: 'travel-painter',
    guest: '旅行画家',
    title: '背着画架的客人',
    icon: 'paint',
    text: '一位背着画架的旅行画家敲了敲门：「可以给这只圆滚滚的小家伙画张像吗？」',
    choices: [
      { id: 'portrait', label: '请他画一张肖像', desc: '花 2 金币 · 心情 +8 · 默契 +2 · 纪念品「画家肖像」', cost: 2, effects: { mood: 8 }, bond: 2, keepsake: 'portrait' },
      { id: 'paint', label: '让团子跟着学画画', desc: '心情 +4 · 成长 +2 · 玩心天赋 +1 · 体力 −4', effects: { mood: 4, energy: -4 }, growth: 2, talent: 'playful' },
      { id: 'sofa', label: '请画家在云朵沙发上歇脚', desc: '需云朵沙发 · 心情 +6 · 默契 +1 · 学识天赋 +1', requires: { decor: 'sofa' }, effects: { mood: 6 }, bond: 1, talent: 'scholar' },
    ],
  },
  {
    id: 'neighbor-dumpling',
    guest: '隔壁小团子',
    title: '来串门的小伙伴',
    icon: 'friend',
    text: '隔壁的小团子探头进来，手里攥着半块没吃完的饼干。',
    choices: [
      { id: 'hide', label: '一起玩捉迷藏', desc: '心情 +8 · 体力 −5 · 默契 +1 · 玩心天赋 +1', effects: { mood: 8, energy: -5 }, bond: 1, talent: 'playful' },
      { id: 'share', label: '分享小点心', desc: '花 1 金币 · 心情 +9 · 饱食 +5 · 默契 +1', cost: 1, effects: { mood: 9, hunger: 5 }, bond: 1 },
      { id: 'teach', label: '教它认字', desc: '成长 +3 · 体力 −4 · 学识天赋 +1', effects: { energy: -4 }, growth: 3, talent: 'scholar' },
    ],
  },
  {
    id: 'midnight-radio',
    guest: '深夜电台',
    title: '零点频道',
    icon: 'radio',
    text: '小收音机沙沙响了两声，女主播的声音轻轻飘出来：「今晚想听点什么？」',
    choices: [
      { id: 'request', label: '点一首晚安曲', desc: '心情 +6 · 默契 +1', effects: { mood: 6 }, bond: 1 },
      { id: 'dance', label: '跟着音乐晃一会儿', desc: '心情 +8 · 体力 −5 · 玩心天赋 +1', effects: { mood: 8, energy: -5 }, talent: 'playful' },
      { id: 'sofa', label: '窝在云朵沙发上听', desc: '需云朵沙发 · 心情 +10 · 体力 +4 · 默契 +1', requires: { decor: 'sofa' }, effects: { mood: 10, energy: 4 }, bond: 1 },
    ],
  },
  {
    id: 'rainy-day',
    guest: '雨天在家',
    title: '窗玻璃上的水痕',
    icon: 'rain',
    text: '雨下了一整天，窗玻璃上淌着歪歪扭扭的小溪，团子把脸贴了上去。',
    choices: [
      { id: 'castle', label: '用玩具箱搭一座城堡', desc: '需彩虹玩具箱 · 心情 +9 · 成长 +2 · 体力 −5 · 玩心天赋 +1', requires: { upgrade: 'toybox' }, effects: { mood: 9, energy: -5 }, growth: 2, talent: 'playful' },
      { id: 'read', label: '读一本睡前故事', desc: '心情 +5 · 成长 +2 · 学识天赋 +1', effects: { mood: 5 }, growth: 2, talent: 'scholar' },
      { id: 'stretch', label: '一起做伸展操', desc: '体力 +5 · 清洁 −2 · 心情 +2', effects: { energy: 5, clean: -2, mood: 2 }, growth: 1 },
    ],
  },
  {
    id: 'star-soup',
    guest: '神秘汤锅',
    title: '咕嘟咕嘟的香气',
    icon: 'pot',
    text: '不知道是谁在楼道里炖了一锅汤，香气顺着门缝钻进来，团子的肚子响了一声。',
    choices: [
      { id: 'cook', label: '用小厨房煮一锅同款', desc: '需暖炉小厨房 · 饱食 +10 · 心情 +6 · 成长 +2 · 美食天赋 +1', requires: { upgrade: 'kitchen' }, effects: { hunger: 10, mood: 6 }, growth: 2, talent: 'foodie' },
      { id: 'buy', label: '去买一碗热汤', desc: '花 1 金币 · 饱食 +8 · 体力 +4', cost: 1, effects: { hunger: 8, energy: 4 }, growth: 1 },
      { id: 'smell', label: '闻闻香气当作加餐', desc: '心情 +3 · 成长 +1', effects: { mood: 3 }, growth: 1 },
    ],
  },
];
const EVENT_MAP = Object.assign(Object.create(null), Object.fromEntries(EVENT_CARDS.map((e) => [e.id, e])));

/** 小窝商店：5 类升级（各 2 级）+ 3 种消耗品 + 2 件装饰。全部只由新输入 `shop` / `use` 消耗金币。 */
export const SHOP_UPGRADES = [
  {
    id: 'kitchen',
    action: 'feed',
    talent: 'foodie',
    label: '暖炉小厨房',
    icon: 'pot',
    costs: [5, 8],
    maxLevel: 2,
    desc: '喂饭更香：每级饱食 +4、心情 +1；升到 2 级再额外成长 +1。升级即美食天赋 +1。',
    bonus: [
      { effects: { hunger: 4, mood: 1 }, growth: 0 },
      { effects: { hunger: 4, mood: 1 }, growth: 1 },
    ],
  },
  {
    id: 'bathtub',
    action: 'bath',
    talent: 'neat',
    label: '泡泡浴缸',
    icon: 'bath',
    costs: [5, 8],
    maxLevel: 2,
    desc: '洗澡更舒服：每级清洁 +4、心情 +1；升到 2 级再额外体力 +1、成长 +1。升级即香香天赋 +1。',
    bonus: [
      { effects: { clean: 4, mood: 1 }, growth: 0 },
      { effects: { clean: 4, energy: 1 }, growth: 1 },
    ],
  },
  {
    id: 'toybox',
    action: 'play',
    talent: 'playful',
    label: '彩虹玩具箱',
    icon: 'toy',
    costs: [5, 8],
    maxLevel: 2,
    desc: '玩耍更尽兴：每级心情 +4、体力 +1；升到 2 级再额外体力 +1、成长 +1。升级即玩心天赋 +1。',
    bonus: [
      { effects: { mood: 4, energy: 1 }, growth: 0 },
      { effects: { mood: 4, energy: 1 }, growth: 1 },
    ],
  },
  {
    id: 'bookshelf',
    action: 'train',
    talent: 'scholar',
    label: '转角小书架',
    icon: 'book',
    costs: [5, 8],
    maxLevel: 2,
    desc: '训练更有效：每级成长 +1、心情 +1；升到 2 级再额外体力 +3。升级即学识天赋 +1。',
    bonus: [
      { effects: { mood: 1 }, growth: 1 },
      { effects: { energy: 3, mood: 1 }, growth: 1 },
    ],
  },
  {
    id: 'garden',
    action: 'walk',
    talent: 'explorer',
    label: '窗边小花园',
    icon: 'flower',
    costs: [5, 8],
    maxLevel: 2,
    desc: '散步更惬意：每级心情 +2、饥饿 +2（走得不那么饿）；升级额外提升散步捡到金币的概率。升级即远行天赋 +1。',
    bonus: [
      { effects: { mood: 2, hunger: 2 }, growth: 1 },
      { effects: { mood: 2, hunger: 2 }, growth: 1 },
    ],
    findCoinBonus: [0.1, 0.05],
  },
];
export const SHOP_SUPPLIES = [
  { id: 'sweetbun', label: '蜜糖小团', cost: 2, icon: 'bun', desc: '使用后：饱食 +12、心情 +6、成长 +1。', effects: { hunger: 12, mood: 6 }, growth: 1 },
  { id: 'bubble', label: '泡泡弹', cost: 2, icon: 'bubble', desc: '使用后：清洁 +12、心情 +4。', effects: { clean: 12, mood: 4 }, growth: 0 },
  { id: 'storybook', label: '睡前故事书', cost: 3, icon: 'book', desc: '使用后：心情 +8、体力 +6、成长 +2。', effects: { mood: 8, energy: 6 }, growth: 2 },
];
export const SHOP_DECOR = [
  { id: 'sofa', label: '云朵沙发', cost: 6, icon: 'sofa', desc: '摆进小窝：每次玩耍额外心情 +2；解锁画家/电台等访客事件里的特别选项。', effects: { mood: 2 } },
  { id: 'starlamp', label: '落地星星灯', cost: 6, icon: 'lamp', desc: '摆进小窝：每晚入睡前心情 +3，抵消一点过夜低落。', effects: {} },
];
const UPGRADE_BY_ID = Object.assign(Object.create(null), Object.fromEntries(SHOP_UPGRADES.map((u) => [u.id, u])));
const UPGRADE_BY_ACTION = Object.assign(Object.create(null), Object.fromEntries(SHOP_UPGRADES.map((u) => [u.action, u])));
const SUPPLY_BY_ID = Object.assign(Object.create(null), Object.fromEntries(SHOP_SUPPLIES.map((s) => [s.id, s])));
const DECOR_BY_ID = Object.assign(Object.create(null), Object.fromEntries(SHOP_DECOR.map((d) => [d.id, d])));

/** 小窝商店目录（发给客户端的静态文案）。 */
export const SHOP_CATALOG = {
  upgrades: SHOP_UPGRADES.map((u) => ({
    id: u.id,
    label: u.label,
    icon: u.icon,
    action: u.action,
    talent: u.talent,
    costs: u.costs.slice(),
    maxLevel: u.maxLevel,
    desc: u.desc,
    bonus: u.bonus.map((b) => ({ effects: { ...b.effects }, growth: b.growth || 0 })),
  })),
  supplies: SHOP_SUPPLIES.map((s) => ({ id: s.id, label: s.label, icon: s.icon, cost: s.cost, desc: s.desc, effects: { ...s.effects }, growth: s.growth || 0 })),
  decor: SHOP_DECOR.map((d) => ({ id: d.id, label: d.label, icon: d.icon, cost: d.cost, desc: d.desc, effects: { ...d.effects } })),
};

/* ---------------------------- 双人小游戏：团子接接乐 ---------------------------- */
export const MINIGAME_ROUNDS = 6;
export const MINIGAME_ROUND_MS = 1500;
export const MINIGAME_ZONE_MS = 200; // 完美窗口长度
export const MINIGAME_GOOD_GRACE_MS = 180; // 完美窗口两侧的「不错」缓冲
export const MINIGAME_AP_COST = 1; // 每位家长各消耗 1 行动力
export const MINIGAME_PERFECT_SCORE = 3;
export const MINIGAME_GOOD_SCORE = 1;
export const MINIGAME_TALENT_DAYS = ['playful', 'foodie', 'scholar', 'explorer', 'neat']; // 按第几天轮换
export const MINIGAME_CATALOG = {
  rounds: MINIGAME_ROUNDS,
  roundMs: MINIGAME_ROUND_MS,
  zoneMs: MINIGAME_ZONE_MS,
  goodGraceMs: MINIGAME_GOOD_GRACE_MS,
  apCost: MINIGAME_AP_COST,
  perfect: MINIGAME_PERFECT_SCORE,
  good: MINIGAME_GOOD_SCORE,
};

/** 天赋结局：任一「性格 × 天赋」达到阈值且整体照顾 ≥55 时触发（优先于旧三结局）。 */
export const TALENT_ENDING_THRESHOLD = 3;
export const TALENT_ENDING_MIN_CARE = 55;
export const TALENT_ENDINGS = {
  foodie: {
    ending: 'gourmet',
    title: '小美食家毕业礼',
    line: '团子把四周的每一顿饭都吃成了小庆典。毕业那天，它系上小围裙，给你们端出了第一份亲手拌的饭团。',
  },
  neat: {
    ending: 'spa',
    title: '香香生活家毕业礼',
    line: '团子把日子过得干干净净、香喷喷。毕业照里，它抱着一块刚晒过太阳的小毛巾，笑得像一朵棉花。',
  },
  playful: {
    ending: 'stage',
    title: '舞台艺术家毕业礼',
    line: '团子把客厅当成了舞台，谢幕时还不忘转一个圈——它把最响亮的掌声，留给了台下的你们。',
  },
  scholar: {
    ending: 'scholar',
    title: '星学小博士毕业礼',
    line: '团子把那本翻烂的星图合上，推了推并不存在的小眼镜：宇宙很大，但它最想研究的是你们。',
  },
  explorer: {
    ending: 'explorer',
    title: '远行探险家毕业礼',
    line: '团子背起小行囊，把四周走过的每条小路都画进了地图。毕业，只是它下一段旅程的起点。',
  },
};
for (const t of Object.values(TALENT_ENDINGS)) {
  ENDINGS[t.ending] = { title: t.title, line: t.line };
}
const ENDING_BY_TALENT = Object.assign(Object.create(null), Object.fromEntries(Object.entries(TALENT_ENDINGS).map(([talent, e]) => [talent, e.ending])));

/** 结局图鉴（毕业纪念册 / 手账展示用；`kind` 用于区分旧三结局与天赋结局）。 */
export const ENDING_CATALOG = [
  { id: 'star', title: ENDINGS.star.title, kind: 'classic', hint: '星团 + 平均照顾 ≥78 + 默契 ≥22 + 四项都不低于 40' },
  { id: 'warm', title: ENDINGS.warm.title, kind: 'classic', hint: '平均照顾 ≥60（未达成星光条件）' },
  { id: 'gentle', title: ENDINGS.gentle.title, kind: 'classic', hint: '慢慢来也值得一场毕业礼' },
  { id: 'gourmet', title: ENDINGS.gourmet.title, kind: 'talent', talent: 'foodie', hint: '小美食家性格 + 美食天赋 ≥3 + 平均照顾 ≥55' },
  { id: 'spa', title: ENDINGS.spa.title, kind: 'talent', talent: 'neat', hint: '香香管家性格 + 香香天赋 ≥3 + 平均照顾 ≥55' },
  { id: 'stage', title: ENDINGS.stage.title, kind: 'talent', talent: 'playful', hint: '玩心艺术家性格 + 玩心天赋 ≥3 + 平均照顾 ≥55' },
  { id: 'scholar', title: ENDINGS.scholar.title, kind: 'talent', talent: 'scholar', hint: '小小书虫性格 + 学识天赋 ≥3 + 平均照顾 ≥55' },
  { id: 'explorer', title: ENDINGS.explorer.title, kind: 'talent', talent: 'explorer', hint: '远行探险家性格 + 远行天赋 ≥3 + 平均照顾 ≥55' },
];

/**
 * 动作表（也是发给客户端的 catalog，客户端据此渲染选择面板与效果预告）。
 * 每个动作消耗 1 行动力，每个选项改变四项数值中的若干项；成本 cost 为金币，初始金币 2。
 * findCoin 为散步时捡到 1 枚金币的概率（用 ctx.rng，可复现）。
 */
export const ACTIONS = [
  {
    id: 'feed',
    label: '喂饭',
    hint: '把团子喂得饱饱的',
    choices: [
      {
        id: 'riceball',
        label: '海苔饭团',
        flavor: '热乎乎，最管饱',
        cost: 0,
        growth: 1,
        effects: { hunger: 20, energy: 4, mood: 2 },
        text: '团子抱住饭团，脸颊鼓成了小仓鼠。',
      },
      {
        id: 'soup',
        label: '南瓜浓汤',
        flavor: '暖胃，还回一点体力',
        cost: 0,
        growth: 1,
        effects: { hunger: 15, energy: 8, mood: 3, clean: -2 },
        text: '一勺南瓜汤下肚，团子暖得头顶冒出了小太阳。',
      },
      {
        id: 'pudding',
        label: '星星布丁',
        flavor: '限定甜点 · 花 2 金币',
        cost: 2,
        growth: 2,
        effects: { hunger: 10, mood: 14, energy: 2 },
        text: '布丁晃呀晃，团子的眼睛也跟着亮呀亮。',
      },
    ],
  },
  {
    id: 'bath',
    label: '洗澡',
    hint: '洗得香喷喷',
    choices: [
      {
        id: 'bubbles',
        label: '泡泡浴',
        flavor: '洗得香喷喷',
        cost: 0,
        growth: 1,
        effects: { clean: 24, mood: 6, energy: -5 },
        text: '泡泡堆成了小山，团子在里面咕噜咕噜吐泡泡。',
      },
      {
        id: 'shower',
        label: '温水冲淋',
        flavor: '快速冲一冲，还回点体力',
        cost: 0,
        growth: 1,
        effects: { clean: 16, energy: 3, mood: 1 },
        text: '温水哗啦啦，团子甩甩身子，清爽得像刚晒过太阳。',
      },
      {
        id: 'milk',
        label: '花瓣牛奶浴',
        flavor: '限定香香浴 · 花 2 金币',
        cost: 2,
        growth: 2,
        effects: { clean: 28, mood: 12, energy: -3 },
        text: '牛奶浴里飘着花瓣，团子舒服得眯起了眼睛。',
      },
    ],
  },
  {
    id: 'play',
    label: '玩耍',
    hint: '陪团子疯一会儿',
    choices: [
      {
        id: 'yarn',
        label: '毛线球',
        flavor: '滚来滚去的快乐',
        cost: 0,
        growth: 2,
        effects: { mood: 16, energy: -8, clean: -4 },
        text: '毛线球滚到哪，团子就追到哪，最后把自己绕成了一团。',
      },
      {
        id: 'peekaboo',
        label: '躲猫猫',
        flavor: '「找到你啦！」',
        cost: 0,
        growth: 2,
        effects: { mood: 15, energy: -5 },
        text: '「找到你啦！」团子从窗帘后面探出半个圆脑袋。',
      },
      {
        id: 'musicbox',
        label: '八音盒',
        flavor: '限定唱片 · 花 2 金币',
        cost: 2,
        growth: 3,
        effects: { mood: 18, energy: -4 },
        text: '八音盒叮咚叮咚，团子晃着身子，像一颗会跳舞的汤圆。',
      },
    ],
  },
  {
    id: 'train',
    label: '训练',
    hint: '学一点新本领',
    choices: [
      {
        id: 'cards',
        label: '认字卡',
        flavor: '今天学会一个字',
        cost: 0,
        growth: 3,
        effects: { energy: -8, mood: -1 },
        text: '团子盯着字卡念出了「家」，然后骄傲地拍了拍肚皮。',
      },
      {
        id: 'ball',
        label: '接球练习',
        flavor: '弹起来，接住！',
        cost: 0,
        growth: 3,
        effects: { energy: -10, mood: 2, clean: -2 },
        text: '接住！团子弹起来把小球顶回去，落地时像一颗软乎乎的汤圆。',
      },
    ],
  },
  {
    id: 'walk',
    label: '散步',
    hint: '一起去看看外面',
    choices: [
      {
        id: 'park',
        label: '公园散步',
        flavor: '风软软的，也许会捡到亮晶晶',
        cost: 0,
        growth: 2,
        findCoin: 0.35,
        effects: { mood: 12, energy: -6, clean: -4, hunger: -5 },
        text: '公园的风软软的，团子踩过落叶，发出「咔嚓咔嚓」的声音。',
      },
      {
        id: 'sunset',
        label: '河边看落日',
        flavor: '把团子染成橘子味',
        cost: 0,
        growth: 2,
        findCoin: 0.2,
        effects: { mood: 10, energy: -4, hunger: -3 },
        text: '夕阳把团子染成了橘子味，它安安静静地看了很久。',
      },
      {
        id: 'festival',
        label: '夜市灯会',
        flavor: '限定夜游 · 花 2 金币',
        cost: 2,
        growth: 3,
        findCoin: 0,
        effects: { mood: 16, hunger: 6, clean: -6, energy: -8 },
        text: '灯会上的小灯笼映在团子眼睛里，像装下了两颗小星星。',
      },
    ],
  },
];

const ACTION_MAP = Object.assign(Object.create(null), Object.fromEntries(ACTIONS.map((a) => [a.id, a])));
const CHOICE_MAP = new Map();
for (const action of ACTIONS) {
  for (const choice of action.choices) CHOICE_MAP.set(`${action.id}:${choice.id}`, choice);
}

/** 发给客户端的目录（只含展示/预告所需字段）。 */
export const CATALOG = {
  actions: ACTIONS.map((a) => ({
    id: a.id,
    label: a.label,
    hint: a.hint,
    choices: a.choices.map((c) => ({
      id: c.id,
      label: c.label,
      flavor: c.flavor,
      cost: c.cost,
      growth: c.growth,
      effects: { ...c.effects },
      text: c.text,
    })),
  })),
};

/* ============================================================================
 * 纯工具
 * ========================================================================== */
function clamp(n, min, max) {
  return n < min ? min : n > max ? max : n;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safeStr(value, max = 80) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return clamp(Math.round(n), min, max);
}

function clampNum(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return clamp(n, min, max);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function cloneJson(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

function zeroCounts() {
  return { feed: 0, bath: 0, play: 0, train: 0, walk: 0 };
}

function normalizeCounts(raw) {
  const out = zeroCounts();
  if (!isPlainObject(raw)) return out;
  for (const id of ACTION_IDS) out[id] = clampInt(raw[id], 0, 0, 1_000_000);
  return out;
}

function cloneCounts(counts) {
  const out = zeroCounts();
  for (const id of ACTION_IDS) out[id] = counts[id] | 0;
  return out;
}

/* ============================================================================
 * Season 2 纯工具：性格 / 事件 / 商店 / 小游戏（全部确定性，不消耗 ctx.rng）
 * ========================================================================== */
function hash32(...parts) {
  let h = 2166136261;
  const str = parts.join('|');
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function defaultTalents() {
  return { foodie: 0, neat: 0, playful: 0, scholar: 0, explorer: 0 };
}
function defaultUpgrades() {
  return { kitchen: 0, bathtub: 0, toybox: 0, bookshelf: 0, garden: 0 };
}
function defaultSupplies() {
  return { sweetbun: 0, bubble: 0, storybook: 0 };
}

function normalizeTalents(raw) {
  const out = defaultTalents();
  if (!isPlainObject(raw)) return out;
  for (const id of TALENT_IDS) out[id] = clampInt(raw[id], 0, 0, 99);
  return out;
}
function normalizeUpgrades(raw) {
  const out = defaultUpgrades();
  if (!isPlainObject(raw)) return out;
  for (const u of SHOP_UPGRADES) out[u.id] = clampInt(raw[u.id], 0, 0, u.maxLevel);
  return out;
}
function normalizeSupplies(raw) {
  const out = defaultSupplies();
  if (!isPlainObject(raw)) return out;
  for (const s of SHOP_SUPPLIES) out[s.id] = clampInt(raw[s.id], 0, 0, 99);
  return out;
}
function normalizeDecor(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const id of raw) {
    if (typeof id === 'string' && DECOR_BY_ID[id] && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}
function normalizeKeepsakes(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const id of raw) {
    if (typeof id === 'string' && KEEPSAKE_MAP[id] && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** 由五种行动占比得出的性格倾向；并列时按 ACTION_IDS 顺序（喂饭 → 洗澡 → 玩耍 → 训练 → 散步）。 */
function personalityFor(run) {
  const counts = run && isPlainObject(run.tastes) ? run.tastes.total : null;
  let best = null;
  let bestN = 0;
  for (const p of PERSONALITIES) {
    const n = counts ? Number(counts[p.action]) || 0 : 0;
    if (n > bestN) {
      best = p;
      bestN = n;
    }
  }
  const scores = {};
  let total = 0;
  for (const p of PERSONALITIES) {
    const n = counts ? Number(counts[p.action]) || 0 : 0;
    scores[p.action] = n;
    total += n;
  }
  if (!best) {
    return {
      id: null,
      action: null,
      name: '刚见面',
      en: 'NEW',
      talentName: '',
      desc: '还没有形成明显的性格倾向，多陪它做几件事吧。',
      color: '#ffd166',
      count: 0,
      total,
      scores,
    };
  }
  return {
    id: best.id,
    action: best.action,
    name: best.name,
    en: best.en,
    talentName: best.talentName,
    desc: best.desc,
    color: best.color,
    count: bestN,
    total,
    scores,
  };
}

/** 选择下一位访客（确定性哈希；不会重复上一张事件；不消耗 ctx.rng）。 */
function pickEventId(run) {
  const n = EVENT_CARDS.length;
  let idx = hash32(run.week, run.day, run.eventsSeen, run.seq, run.bond) % n;
  if (EVENT_CARDS[idx].id === run.lastEventId) {
    idx = (idx + 1 + (hash32(run.day, run.week, run.eventsSeen, run.seq) % (n - 1))) % n;
  }
  return EVENT_CARDS[idx].id;
}

/** 为「今天」安排一位访客（确定性；不消耗 ctx.rng）。 */
function assignEventForToday(run) {
  run.eventId = pickEventId(run);
  run.eventDay = dayKeyOf(run.week, run.day);
}

function eventRequirementMet(run, req) {
  if (!req || typeof req !== 'object') return true;
  if (req.upgrade) return (run.upgrades[req.upgrade] | 0) >= 1;
  if (req.decor) return run.decor.includes(req.decor);
  return true;
}

function requirementText(req) {
  if (!req || typeof req !== 'object') return '';
  if (req.upgrade && UPGRADE_BY_ID[req.upgrade]) return `需要「${UPGRADE_BY_ID[req.upgrade].label}」`;
  if (req.decor && DECOR_BY_ID[req.decor]) return `需要「${DECOR_BY_ID[req.decor].label}」`;
  return '';
}

/** 访客事件公开视图（带锁定/性格契合提示；不含隐藏数值）。 */
function eventViewFor(run) {
  if (!run || typeof run.eventId !== 'string' || !EVENT_MAP[run.eventId]) return null;
  const ev = EVENT_MAP[run.eventId];
  const p = personalityFor(run);
  return {
    id: ev.id,
    guest: ev.guest,
    title: ev.title,
    icon: ev.icon,
    text: ev.text,
    choices: ev.choices.map((c, idx) => ({
      idx,
      id: c.id,
      label: c.label,
      desc: c.desc || '',
      cost: Math.max(0, Number(c.cost) || 0),
      locked: !eventRequirementMet(run, c.requires),
      requiresText: requirementText(c.requires),
      affinity: !!(c.talent && p.id === c.talent),
      talent: c.talent || null,
      keepsake: c.keepsake || null,
    })),
  };
}

function talentForDay(week, day) {
  const idx = (((Math.max(1, week | 0) - 1) * DAYS_PER_WEEK + (Math.max(1, day | 0) - 1)) % MINIGAME_TALENT_DAYS.length + MINIGAME_TALENT_DAYS.length) % MINIGAME_TALENT_DAYS.length;
  return MINIGAME_TALENT_DAYS[idx];
}

function dayKeyOf(week, day) {
  return `${week}-${day}`;
}

/** 小游戏某一回合的完美窗口（确定性；420–699ms 起，宽 200ms）。 */
function minigameZoneFor(run, roundIdx) {
  const h = hash32('mg', run.week, run.day, roundIdx, run.minigameRuns || 0);
  const start = 420 + (h % 280);
  return { start, end: start + MINIGAME_ZONE_MS };
}

function currentMinigameView(mg) {
  if (!mg) return null;
  return {
    active: true,
    round: mg.round,
    rounds: MINIGAME_ROUNDS,
    roundMs: MINIGAME_ROUND_MS,
    zoneStart: mg.zoneStart,
    zoneEnd: mg.zoneEnd,
    roundStartAt: mg.roundStartAt,
    taps: [mg.taps[0] ? { ...mg.taps[0] } : null, mg.taps[1] ? { ...mg.taps[1] } : null],
    score: mg.score,
    playerScores: [mg.playerScores[0], mg.playerScores[1]],
    perfects: [mg.perfects[0], mg.perfects[1]],
    good: [mg.good[0], mg.good[1]],
    talent: mg.talent,
    rounds_played: mg.history.length,
  };
}

export function stageForGrowth(growth) {
  const g = Number.isFinite(Number(growth)) ? Number(growth) : 0;
  let stage = 1;
  for (const s of STAGES) if (g >= s.min) stage = s.id;
  return stage;
}

function stageName(stage) {
  const s = STAGES[clampInt(stage, 1, 1, 4) - 1];
  return s ? s.name : STAGES[0].name;
}

function careTier(avg) {
  const n = Number(avg) || 0;
  if (n >= 80) return 3;
  if (n >= 60) return 2;
  if (n >= 40) return 1;
  return 0;
}

/**
 * 计数最高的动作；并列时优先「最近一次做的动作」（prefer），让每位家长的偏好更有辨识度。
 * 例如两人每天都做同样三件事时，会偏向各自今天最后做的那一件，而不是永远判给「喂饭」。
 */
function topAction(counts, prefer = null) {
  let best = null;
  let bestN = 0;
  for (const id of ACTION_IDS) {
    const n = isPlainObject(counts) ? Number(counts[id]) || 0 : 0;
    if (n > bestN) {
      best = id;
      bestN = n;
    }
  }
  if (prefer && ACTION_IDS.includes(prefer) && bestN > 0 && (Number(counts?.[prefer]) || 0) === bestN) return prefer;
  return best;
}

function sumCounts(counts) {
  let n = 0;
  for (const id of ACTION_IDS) n += Number(counts?.[id]) || 0;
  return n;
}

/* ============================================================================
 * 周结算文案
 * ========================================================================== */
function weeklySummary(week, tier, favorite, harmonyWeek) {
  const openers = {
    1: '这是你们和团子的第一周。',
    2: '第二周，团子开始学着模仿你们的动作。',
    3: '第三周，团子已经会自己盖小被子了。',
  };
  const careLines = {
    3: '小窝里的每一天都亮晶晶的，团子被照顾得舒舒服服。',
    2: '小窝里一直暖烘烘的，团子每天都吃得饱、笑得甜。',
    1: '团子被稳稳当当地照顾着，正一点点长大。',
    0: '这一周，团子有点想念你们的手心，下周多陪陪它吧。',
  };
  const favLine = favorite ? `你们最常一起${ACTION_MAP[favorite].label}，团子把这件事记在了心里。` : '';
  const harmonyLine =
    harmonyWeek >= 4
      ? '你们越来越合拍，团子也学会了跟着你们的节奏晃脑袋。'
      : harmonyWeek > 0
        ? '偶尔的合拍，让团子偷偷笑了好几次。'
        : '下周试试两个人做同一件事，也许会擦出「合拍」的小火花。';
  return `${openers[week] || ''}${careLines[tier]}${favLine}${harmonyLine}`;
}

/* ============================================================================
 * 初始 / 周日志 / 存档结构
 * ========================================================================== */
function freshWeekLog(bond, coins, growth, stage) {
  return {
    careSum: 0,
    careDays: 0,
    harmony: 0,
    bondStart: bond,
    coinsStart: coins,
    growthStart: growth,
    stageStart: stage,
    actionCounts: zeroCounts(),
    playerActions: [0, 0],
    coinGain: 0,
  };
}

function initialRun() {
  return {
    week: 1,
    day: 1,
    finished: false,
    settledWeeks: 0,
    pet: { ...INITIAL_PET, growth: 0, stage: 1 },
    ap: [AP_PER_DAY, AP_PER_DAY],
    sleepReady: [false, false],
    coins: 2,
    bond: 0,
    tastes: {
      total: zeroCounts(),
      byPlayer: [zeroCounts(), zeroCounts()],
      week: zeroCounts(),
      lastByPlayer: [null, null],
    },
    care: { sum: 0, days: 0 },
    weekLog: freshWeekLog(0, 2, 0, 1),
    harmony: { today: 0, pairedSeqs: [], lastByPlayer: [null, null] },
    memories: [],
    items: [],
    feed: [],
    seq: 0,
    pendingSettle: null,
    ending: null,
    finalResult: null,
    // ---- Season 2 新增状态（旧存档缺这些字段时全部补默认值） ----
    eventId: null, // 今日访客事件 id（null = 今天访客已处理/未到/没有）
    eventDay: '', // 最近一次安排访客的日期键（week-day）：防止同一天读档重复刷访客
    lastEventId: null, // 上一张事件，避免连续重复
    eventsSeen: 0, // 已经处理过的事件数（影响选卡）
    eventLog: [], // 最近处理过的事件摘要（最多 8 条）
    talents: defaultTalents(), // 五条天赋线 0..N
    upgrades: defaultUpgrades(), // 五类升级 0..2
    supplies: defaultSupplies(), // 消耗品库存
    decor: [], // 已购买装饰（sofa / starlamp）
    keepsakes: [], // 纪念品 id
    minigameDay: '', // 最近一次玩「团子接接乐」的日期键（week-day）
    minigameRuns: 0, // 已开局的接接乐次数（让每局窗口不同）
  };
}

function normalizeTastes(raw) {
  const out = { total: zeroCounts(), byPlayer: [zeroCounts(), zeroCounts()], week: zeroCounts(), lastByPlayer: [null, null] };
  if (!isPlainObject(raw)) return out;
  out.total = normalizeCounts(raw.total);
  if (Array.isArray(raw.byPlayer)) {
    out.byPlayer = [normalizeCounts(raw.byPlayer[0]), normalizeCounts(raw.byPlayer[1])];
  }
  out.week = normalizeCounts(raw.week);
  if (Array.isArray(raw.lastByPlayer)) {
    out.lastByPlayer = [0, 1].map((i) => (ACTION_MAP[raw.lastByPlayer[i]] ? raw.lastByPlayer[i] : null));
  }
  return out;
}

function normalizeLastAction(raw) {
  if (!isPlainObject(raw)) return null;
  if (!ACTION_MAP[raw.action]) return null;
  const seq = clampInt(raw.seq, 0, 0, 1_000_000_000);
  if (seq <= 0) return null;
  const at = Number(raw.at);
  return { action: raw.action, seq, at: Number.isFinite(at) ? at : 0 };
}

function normalizeHarmony(raw) {
  const out = { today: 0, pairedSeqs: [], lastByPlayer: [null, null] };
  if (!isPlainObject(raw)) return out;
  out.today = clampInt(raw.today, 0, 0, HARMONY_PER_DAY);
  if (Array.isArray(raw.pairedSeqs)) {
    out.pairedSeqs = raw.pairedSeqs
      .map((n) => clampInt(n, 0, 0, 1_000_000_000))
      .filter((n) => n > 0)
      .slice(-24);
  }
  if (Array.isArray(raw.lastByPlayer)) {
    out.lastByPlayer = [normalizeLastAction(raw.lastByPlayer[0]), normalizeLastAction(raw.lastByPlayer[1])];
  }
  return out;
}

function normalizeWeekLog(raw, run, finished) {
  const wl = isPlainObject(raw) ? raw : {};
  const playerActions = Array.isArray(wl.playerActions) ? wl.playerActions : [];
  return {
    careSum: clampNum(wl.careSum, 0, 0, 100 * DAYS_PER_WEEK),
    careDays: clampInt(wl.careDays, 0, 0, DAYS_PER_WEEK),
    harmony: clampInt(wl.harmony, 0, 0, 999),
    bondStart: clampInt(wl.bondStart, run.bond, 0, 999_999),
    coinsStart: clampInt(wl.coinsStart, run.coins, 0, 999_999),
    growthStart: clampInt(wl.growthStart, run.pet.growth, 0, 9_999_999),
    stageStart: clampInt(wl.stageStart, run.pet.stage, 1, 4),
    actionCounts: normalizeCounts(wl.actionCounts),
    playerActions: [clampInt(playerActions[0], 0, 0, 9999), clampInt(playerActions[1], 0, 0, 9999)],
    coinGain: clampInt(wl.coinGain, 0, 0, 999_999),
  };
}

const SETTLE_TEXT_FIELDS = ['title', 'summary'];
const SETTLE_NOTE_MAX = 12;

/** 校验 / 清洗一份周结算（或毕业结算）payload，防止坏存档把脏数据带进结算层。 */
function sanitizeSettle(raw) {
  if (!isPlainObject(raw) || raw.coop !== true) return null;
  const out = { coop: true };
  for (const key of SETTLE_TEXT_FIELDS) out[key] = safeStr(raw[key], key === 'summary' ? 500 : 80);
  out.notes = Array.isArray(raw.notes)
    ? raw.notes
        .filter((n) => typeof n === 'string' && n.trim())
        .slice(0, SETTLE_NOTE_MAX)
        .map((n) => n.slice(0, 220))
    : [];
  if (!out.title && !out.summary && !out.notes.length) return null;
  out.week = clampInt(raw.week, 0, 0, TOTAL_WEEKS);
  out.stage = safeStr(raw.stage, 24);
  out.stageUp = raw.stageUp === true;
  out.tier = clampInt(raw.tier, 0, 0, 3);
  out.careAvg = clampInt(raw.careAvg, 0, 0, 100);
  out.careLabel = safeStr(raw.careLabel, 16);
  out.coins = clampInt(raw.coins, 0, 0, 999_999);
  out.bond = clampInt(raw.bond, 0, 0, 999_999);
  out.harmonyWeek = clampInt(raw.harmonyWeek, 0, 0, 999);
  out.growth = clampInt(raw.growth, 0, 0, 9_999_999);
  if (isPlainObject(raw.memory)) {
    out.memory = {
      id: safeStr(raw.memory.id, 32),
      week: clampInt(raw.memory.week, 0, 0, TOTAL_WEEKS),
      title: safeStr(raw.memory.title, 60),
      text: safeStr(raw.memory.text, 240),
    };
  } else out.memory = null;
  if (isPlainObject(raw.item)) {
    out.item = { id: safeStr(raw.item.id, 32), label: safeStr(raw.item.label, 40) };
  } else out.item = null;
  if (typeof raw.favorite === 'string' && ACTION_MAP[raw.favorite]) out.favorite = raw.favorite;
  else out.favorite = null;
  // 毕业结算的附加字段
  for (const key of ['ending', 'endingTitle', 'endingText']) {
    if (typeof raw[key] === 'string') out[key] = raw[key].slice(0, 240);
  }
  if (Array.isArray(raw.memories)) {
    out.memories = raw.memories
      .filter((m) => isPlainObject(m))
      .slice(0, 8)
      .map((m) => ({
        id: safeStr(m.id, 32),
        week: clampInt(m.week, 0, 0, TOTAL_WEEKS),
        title: safeStr(m.title, 60),
        text: safeStr(m.text, 240),
      }));
  }
  if (Array.isArray(raw.favoriteByParent)) {
    out.favoriteByParent = raw.favoriteByParent.slice(0, 2).map((f) =>
      isPlainObject(f) && ACTION_MAP[f.action] ? { action: f.action, label: safeStr(f.label, 24) || ACTION_MAP[f.action].label } : null
    );
  }
  // Season 2 周结算附加信息：本周性格 / 天赋（旧存档没有则给默认值；不改变旧字段/notes）
  const pid = isPlainObject(raw.personality) && typeof raw.personality.id === 'string' && PERSONALITY_BY_ID[raw.personality.id] ? raw.personality.id : null;
  out.personality = pid ? { id: pid, name: PERSONALITY_BY_ID[pid].name, en: PERSONALITY_BY_ID[pid].en, talentName: PERSONALITY_BY_ID[pid].talentName } : null;
  out.talents = normalizeTalents(raw.talents);
  out.keepsakes = Array.isArray(raw.keepsakes) ? normalizeKeepsakes(raw.keepsakes) : [];
  return out;
}

function normalizeEnding(raw) {
  if (!isPlainObject(raw)) return null;
  const endingId = typeof raw.ending === 'string' && ENDINGS[raw.ending] ? raw.ending : null;
  if (!endingId) return null;
  return {
    ending: endingId,
    endingTitle: ENDINGS[endingId].title,
    endingText: ENDINGS[endingId].line,
    weeklyCare: clampInt(raw.weeklyCare, 0, 0, 100),
    weeklyTier: clampInt(raw.weeklyTier, 0, 0, 3),
    overallCare: clampInt(raw.overallCare, 0, 0, 100),
    overallTier: clampInt(raw.overallTier, 0, 0, 3),
    harmonyWeek: clampInt(raw.harmonyWeek, 0, 0, 999),
    bondBonus: clampInt(raw.bondBonus, 0, 0, 99),
    weeklyBondDelta: clampInt(raw.weeklyBondDelta, 0, 0, 999),
    coinReward: clampInt(raw.coinReward, 0, 0, 999),
    stageUp: raw.stageUp === true,
    stageBefore: clampInt(raw.stageBefore, 1, 1, 4),
    stageAfter: clampInt(raw.stageAfter, 1, 1, 4),
    favorite: typeof raw.favorite === 'string' && ACTION_MAP[raw.favorite] ? raw.favorite : null,
    favoriteByPlayer: Array.isArray(raw.favoriteByPlayer)
      ? [0, 1].map((i) => (typeof raw.favoriteByPlayer[i] === 'string' && ACTION_MAP[raw.favoriteByPlayer[i]] ? raw.favoriteByPlayer[i] : null))
      : [null, null],
    memoryId: safeStr(raw.memoryId, 32) || null,
    itemId: safeStr(raw.itemId, 32) || null,
    // Season 2：天赋结局附加信息（旧结局 / 旧存档缺省为 null / 空）
    personalityId: typeof raw.personalityId === 'string' && PERSONALITY_BY_ID[raw.personalityId] ? raw.personalityId : null,
    talentId: typeof raw.talentId === 'string' && TALENT_ENDINGS[raw.talentId] ? raw.talentId : null,
    talents: normalizeTalents(raw.talents),
    keepsakes: normalizeKeepsakes(raw.keepsakes),
  };
}

function normalizeEventLog(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e) => isPlainObject(e) && typeof e.eventId === 'string' && EVENT_MAP[e.eventId])
    .slice(-8)
    .map((e) => ({
      eventId: e.eventId,
      title: safeStr(e.title, 40) || EVENT_MAP[e.eventId].title,
      choiceLabel: safeStr(e.choiceLabel, 40),
      text: safeStr(e.text, 160),
      talent: TALENT_IDS.includes(e.talent) ? e.talent : null,
      affinity: e.affinity === true,
      at: { week: clampInt(e.at?.week, 1, 1, TOTAL_WEEKS), day: clampInt(e.at?.day, 1, 1, DAYS_PER_WEEK) },
    }));
}

function normalizeFeedEntry(raw) {
  if (!isPlainObject(raw)) return null;
  if (!ACTION_MAP[raw.action]) return null;
  const choice = CHOICE_MAP.get(`${raw.action}:${raw.choice}`);
  return {
    id: clampInt(raw.id, 1, 1, 1_000_000_000),
    by: raw.by === 1 ? 1 : 0,
    action: raw.action,
    actionLabel: ACTION_MAP[raw.action].label,
    choice: choice ? choice.id : '',
    choiceLabel: choice ? choice.label : safeStr(raw.choiceLabel, 24),
    text: safeStr(raw.text, 160) || (choice ? choice.text : ''),
    harmony: raw.harmony === true,
    coinGain: clampInt(raw.coinGain, 0, 0, 9),
    at: { week: clampInt(raw.at?.week, 1, 1, TOTAL_WEEKS), day: clampInt(raw.at?.day, 1, 1, DAYS_PER_WEEK) },
  };
}

/** 把任意存档数据洗成可安全运行的状态；核心结构不对则返回 null（读档失败）。 */
function normalizeRun(raw) {
  if (!isPlainObject(raw) || raw.v !== SAVE_VERSION) return null;
  if (!isPlainObject(raw.pet) || !isPlainObject(raw.calendar)) return null;
  const run = initialRun();
  const finished = raw.calendar.finished === true;
  run.finished = finished;
  run.week = finished ? TOTAL_WEEKS : clampInt(raw.calendar.week, 1, 1, TOTAL_WEEKS);
  run.day = finished ? DAYS_PER_WEEK : clampInt(raw.calendar.day, 1, 1, DAYS_PER_WEEK);
  run.settledWeeks = finished ? TOTAL_WEEKS : clampInt(raw.calendar.settledWeeks, 0, 0, TOTAL_WEEKS);
  const growth = clampInt(raw.pet.growth, 0, 0, 9_999_999);
  run.pet = {
    hunger: clampInt(raw.pet.hunger, 0, 0, 100),
    clean: clampInt(raw.pet.clean, 0, 0, 100),
    mood: clampInt(raw.pet.mood, 0, 0, 100),
    energy: clampInt(raw.pet.energy, 0, 0, 100),
    growth,
    stage: stageForGrowth(growth),
  };
  const apRaw = Array.isArray(raw.ap) ? raw.ap : [];
  run.ap = [clampInt(apRaw[0], AP_PER_DAY, 0, AP_PER_DAY), clampInt(apRaw[1], AP_PER_DAY, 0, AP_PER_DAY)];
  run.coins = clampInt(raw.coins, 2, 0, 999_999);
  run.bond = clampInt(raw.bond, 0, 0, 999_999);
  run.tastes = normalizeTastes(raw.tastes);
  const careRaw = isPlainObject(raw.care) ? raw.care : {};
  run.care = {
    sum: clampNum(careRaw.sum, 0, 0, 100 * TOTAL_DAYS),
    days: clampInt(careRaw.days, 0, 0, TOTAL_DAYS),
  };
  run.weekLog = normalizeWeekLog(raw.weekLog, run, finished);
  run.harmony = normalizeHarmony(raw.harmony);
  const memIds = new Set(Array.isArray(raw.memories) ? raw.memories.filter((m) => typeof m === 'string') : []);
  run.memories = MEMORIES.filter((m) => memIds.has(m.id)).map((m) => ({ id: m.id, week: m.week, title: m.title, text: m.text }));
  const itemIds = new Set(Array.isArray(raw.items) ? raw.items.filter((i) => typeof i === 'string') : []);
  run.items = ITEMS.filter((i) => itemIds.has(i.id)).map((i) => i.id);
  const feedRaw = Array.isArray(raw.feed) ? raw.feed.slice(-8) : [];
  run.feed = feedRaw.map(normalizeFeedEntry).filter(Boolean);
  const maxFeedId = run.feed.reduce((m, f) => Math.max(m, f.id), 0);
  run.seq = Math.max(clampInt(raw.seq, 0, 0, 1_000_000_000), maxFeedId);
  // ---- Season 2 新字段：旧存档没有时全部走默认值 ----
  run.talents = normalizeTalents(raw.talents);
  run.upgrades = normalizeUpgrades(raw.upgrades);
  run.supplies = normalizeSupplies(raw.supplies);
  run.decor = normalizeDecor(raw.decor);
  run.keepsakes = normalizeKeepsakes(raw.keepsakes);
  run.eventsSeen = clampInt(raw.eventsSeen, 0, 0, 100_000);
  run.eventLog = normalizeEventLog(raw.eventLog);
  run.eventId = typeof raw.eventId === 'string' && EVENT_MAP[raw.eventId] ? raw.eventId : null;
  run.eventDay = /^\d+-\d{1,2}$/.test(String(raw.eventDay || '')) ? String(raw.eventDay).slice(0, 12) : '';
  run.lastEventId = typeof raw.lastEventId === 'string' && EVENT_MAP[raw.lastEventId] ? raw.lastEventId : null;
  run.minigameDay = /^\d+-\d{1,2}$/.test(String(raw.minigameDay || '')) ? String(raw.minigameDay).slice(0, 12) : '';
  run.minigameRuns = clampInt(raw.minigameRuns, 0, 0, 1_000_000);
  run.pendingSettle = finished ? null : sanitizeSettle(raw.pendingSettle);
  run.ending = finished ? normalizeEnding(raw.ending) : null;
  if (finished && !run.ending) {
    // 旧 / 损坏的毕业存档：没有 ending 元数据也能补出一份完整毕业礼。
    const overallCare = run.care.days > 0 ? Math.round(run.care.sum / run.care.days) : Math.round((run.pet.hunger + run.pet.clean + run.pet.mood + run.pet.energy) / 4);
    const lowest = Math.min(run.pet.hunger, run.pet.clean, run.pet.mood, run.pet.energy);
    const p = personalityFor(run);
    const talentEnding =
      p.id && (run.talents[p.id] | 0) >= TALENT_ENDING_THRESHOLD && overallCare >= TALENT_ENDING_MIN_CARE ? ENDING_BY_TALENT[p.id] : null;
    const endingId = talentEnding || (run.pet.stage >= 4 && overallCare >= 78 && run.bond >= 22 && lowest >= 40 ? 'star' : overallCare >= 60 ? 'warm' : 'gentle');
    run.ending = normalizeEnding({
      ending: endingId,
      overallCare,
      overallTier: careTier(overallCare),
      weeklyCare: overallCare,
      weeklyTier: careTier(overallCare),
      harmonyWeek: 0,
      bondBonus: 0,
      weeklyBondDelta: 0,
      coinReward: 0,
      stageUp: false,
      stageBefore: run.pet.stage,
      stageAfter: run.pet.stage,
      favorite: topAction(run.tastes.total, run.feed.length ? run.feed[run.feed.length - 1].action : run.tastes.lastByPlayer[1]),
      favoriteByPlayer: [
        topAction(run.tastes.byPlayer[0], run.tastes.lastByPlayer[0]),
        topAction(run.tastes.byPlayer[1], run.tastes.lastByPlayer[1]),
      ],
      memoryId: 'mem-week4',
      itemId: 'starmobile',
      personalityId: p.id,
      talentId: talentEnding ? p.id : null,
      talents: run.talents,
      keepsakes: run.keepsakes,
    });
  }
  // 已毕业存档不再保留待处理的访客；普通存档若当日没有访客（旧档）补一位
  // 已毕业存档不再保留待处理的访客；周结算校验后再决定是否补访客。
  if (finished) run.eventId = null;
  // 待确认的周结算必须和「已经进入下一周」的日历一致；不一致时保守地丢弃，避免重复发奖。
  if (run.pendingSettle) {
    const settledWeek = clampInt(run.pendingSettle.week, 0, 0, TOTAL_WEEKS - 1);
    if (settledWeek < 1 || settledWeek >= TOTAL_WEEKS || run.week !== settledWeek + 1) run.pendingSettle = null;
    else run.pendingSettle = sanitizeSettle(run.pendingSettle);
  }
  // 周结算待确认期间不展示访客；其它情况若当天还没安排过访客（旧档/刚过夜）补一位。
  // 已处理过访客的当天（eventDay = 今天、eventId = null）不会因读档重复刷出访客。
  if (run.pendingSettle) run.eventId = null;
  else if (!finished && !run.eventId && run.eventDay !== dayKeyOf(run.week, run.day)) {
    run.eventId = pickEventId(run);
    run.eventDay = dayKeyOf(run.week, run.day);
  }
  if (run.eventId) run.eventDay = dayKeyOf(run.week, run.day);
  return run;
}

/* ============================================================================
 * 插件
 * ========================================================================== */
export default {
  id: GAME_ID,
  title: '团子小窝',
  tickRate: 10,
  create(ctx = {}) {
    const nowFn = typeof ctx.now === 'function' ? ctx.now : () => Date.now();
    const rngFn = typeof ctx.rng === 'function' ? ctx.rng : Math.random;
    const rawPlayers = Array.isArray(ctx.players) ? ctx.players : [];
    const playerNames = [0, 1].map((slot) => {
      const raw = rawPlayers.find((p) => p && p.slot === slot)?.name;
      const name = safeStr(typeof raw === 'string' ? raw : '', 24).replace(/[\u0000-\u001f\u007f]/g, '').trim();
      return name || (slot === 0 ? '玩家一号' : '玩家二号');
    });

    const store = ctx.store && typeof ctx.store === 'object' ? ctx.store : null;
    const storeOk = Boolean(
      store &&
        typeof store.get === 'function' &&
        typeof store.set === 'function' &&
        typeof store.delete === 'function'
    );
    const hasStore = Boolean(store); // ctx.store 传入即视为「应当可用」，方法缺失/抛错都算降级

    let state = 'menu';
    let run = null;
    let activeSlot = null;
    let night = null; // { kind:'day'|'week'|'graduation', leftMs, overnight, from, settle }
    let mg = null; // Season 2 小游戏「团子接接乐」运行态（不落盘；结束后写入奖励并自动存档）
    let eventQueue = [];
    let slotCache = [];
    let lastSaveAt = null;
    let saveError = null;
    let lastSaveErrorNotified = null;
    let noStoreNotified = false;
    // 只有「这一局现场养到毕业」才通过 result() 把毕业礼交给 App 结算层；
    // 读档回到已毕业存档时 result() 保持 null（客户端弹毕业纪念册，房间继续留在游戏内）。
    let liveFinal = false;

    function playerName(slot) {
      return playerNames[slot === 1 ? 1 : 0];
    }

    function playersInfo() {
      return [
        { slot: 0, name: playerName(0) },
        { slot: 1, name: playerName(1) },
      ];
    }

    function pushEvent(evt) {
      if (!evt || typeof evt !== 'object') return;
      eventQueue.push(evt);
      if (eventQueue.length > 400) eventQueue.splice(0, eventQueue.length - 300);
    }

    function reject(by, code, text) {
      pushEvent({ type: 'reject', by: by === 1 ? 1 : 0, code: safeStr(code, 32) || 'rejected', text: safeStr(text, 120) || '现在不能这样做。' });
    }

    /* ---------------------------- 存档槽视图 ---------------------------- */
    function summarizeData(data) {
      const finished = data?.calendar?.finished === true;
      const week = clampInt(data?.calendar?.week, 1, 1, TOTAL_WEEKS);
      const day = clampInt(data?.calendar?.day, 1, 1, DAYS_PER_WEEK);
      const growth = clampInt(data?.pet?.growth, 0, 0, 9_999_999);
      const stage = stageName(stageForGrowth(growth));
      const hunger = clampInt(data?.pet?.hunger, 0, 0, 100);
      const mood = clampInt(data?.pet?.mood, 0, 0, 100);
      const pending = isPlainObject(data?.pendingSettle) && typeof data.pendingSettle.title === 'string';
      return {
        title: finished ? '第 4 周 · 毕业啦' : `第 ${week} 周 · 第 ${day} 天`,
        subtitle: finished ? `${stage} · 团子毕业啦` : `${stage} · 饱食 ${hunger} 心情 ${mood}`,
        detail: finished ? '已毕业 · 团子毕业礼' : pending ? '周结算 · 等你回来确认' : '自动存档',
        week,
        day,
        stage,
        finished,
      };
    }

    function readStoreEntry(slot) {
      if (!storeOk) return null;
      try {
        const entry = store.get(slot);
        if (!isPlainObject(entry) || entry.data == null) return null;
        return entry;
      } catch {
        return null;
      }
    }

    function composeSlotView(slot, entry) {
      if (!entry) return { slot, empty: true };
      let view = null;
      const data = entry.data;
      if (isPlainObject(data) && data.v === SAVE_VERSION && isPlainObject(data.pet) && isPlainObject(data.calendar)) {
        view = summarizeData(data);
      }
      if (!view) {
        const meta = isPlainObject(entry.meta) ? entry.meta : null;
        if (meta && typeof meta.title === 'string' && meta.title.trim()) {
          view = {
            title: safeStr(meta.title, 60),
            subtitle: safeStr(meta.subtitle, 80),
            detail: safeStr(meta.detail, 60) || '自动存档',
          };
        }
      }
      if (!view) view = { title: `存档 0${slot}`, subtitle: '存档内容读不出来，可以删除后重新开始', detail: '存档异常' };
      return {
        slot,
        empty: false,
        title: view.title,
        subtitle: view.subtitle,
        detail: view.detail,
        updatedAt: Number(entry.updatedAt) || 0,
      };
    }

    function refreshSlots() {
      const slots = [];
      for (let slot = 1; slot <= SAVE_SLOT_COUNT; slot += 1) {
        let entry = null;
        if (storeOk) {
          try {
            entry = store.get(slot);
          } catch {
            entry = null;
          }
        }
        slots.push(composeSlotView(slot, isPlainObject(entry) && entry.data != null ? entry : null));
      }
      slotCache = slots;
    }

    function saveView() {
      const view = {
        status: state === 'menu' ? 'menu' : 'playing',
        activeSlot: state === 'menu' ? null : activeSlot,
        savedAt: state === 'menu' ? null : lastSaveAt || null,
        slots: slotCache.map((s) => ({ ...s })),
      };
      if (saveError) view.error = saveError;
      return view;
    }

    /* ---------------------------- 存档写入 ---------------------------- */
    function serializeRun() {
      const p = run.pet;
      return {
        v: SAVE_VERSION,
        game: GAME_ID,
        calendar: { week: run.week, day: run.day, finished: !!run.finished, settledWeeks: run.settledWeeks },
        pet: { hunger: p.hunger, clean: p.clean, mood: p.mood, energy: p.energy, growth: p.growth, stage: p.stage },
        ap: [run.ap[0], run.ap[1]],
        coins: run.coins,
        bond: run.bond,
        tastes: {
          total: cloneCounts(run.tastes.total),
          byPlayer: [cloneCounts(run.tastes.byPlayer[0]), cloneCounts(run.tastes.byPlayer[1])],
          week: cloneCounts(run.tastes.week),
          lastByPlayer: [run.tastes.lastByPlayer[0] || null, run.tastes.lastByPlayer[1] || null],
        },
        care: { sum: round2(run.care.sum), days: run.care.days },
        weekLog: {
          careSum: round2(run.weekLog.careSum),
          careDays: run.weekLog.careDays,
          harmony: run.weekLog.harmony,
          bondStart: run.weekLog.bondStart,
          coinsStart: run.weekLog.coinsStart,
          growthStart: run.weekLog.growthStart,
          stageStart: run.weekLog.stageStart,
          actionCounts: cloneCounts(run.weekLog.actionCounts),
          playerActions: [run.weekLog.playerActions[0], run.weekLog.playerActions[1]],
          coinGain: run.weekLog.coinGain,
        },
        harmony: {
          today: run.harmony.today,
          pairedSeqs: run.harmony.pairedSeqs.slice(-24),
          lastByPlayer: run.harmony.lastByPlayer.map((x) => (x ? { action: x.action, seq: x.seq, at: Math.round(x.at) } : null)),
        },
        memories: run.memories.map((m) => m.id),
        items: [...run.items],
        feed: run.feed.slice(-8).map((f) => ({
          id: f.id,
          by: f.by,
          action: f.action,
          actionLabel: f.actionLabel,
          choice: f.choice,
          choiceLabel: f.choiceLabel,
          text: f.text,
          harmony: !!f.harmony,
          coinGain: f.coinGain || 0,
          at: { week: f.at.week, day: f.at.day },
        })),
        seq: run.seq,
        pendingSettle: run.pendingSettle ? cloneJson(run.pendingSettle) : null,
        ending: run.ending ? { ...run.ending, favoriteByPlayer: [...run.ending.favoriteByPlayer], talents: { ...run.ending.talents }, keepsakes: [...run.ending.keepsakes] } : null,
        // ---- Season 2 新增字段（旧存档没有这些字段，读取时补默认值） ----
        eventId: run.eventId || null,
        eventDay: run.eventDay || '',
        lastEventId: run.lastEventId || null,
        eventsSeen: run.eventsSeen,
        eventLog: run.eventLog.map((e) => ({ ...e, at: { ...e.at } })),
        talents: { ...run.talents },
        upgrades: { ...run.upgrades },
        supplies: { ...run.supplies },
        decor: [...run.decor],
        keepsakes: [...run.keepsakes],
        minigameDay: run.minigameDay || '',
        minigameRuns: run.minigameRuns,
      };
    }

    function writeSave() {
      if (state === 'menu' || !run || !activeSlot) return false;
      if (!storeOk) {
        if (hasStore && !noStoreNotified) {
          noStoreNotified = true;
          pushEvent({ type: 'notice', tone: 'warn', text: '本地存档暂时不可用，本次旅程不会保存。' });
        } else if (!hasStore && !noStoreNotified) {
          noStoreNotified = true;
          pushEvent({ type: 'notice', tone: 'warn', text: '本地存档不可用，本次旅程不会保存。' });
        }
        return false;
      }
      const data = serializeRun();
      const view = summarizeData(data);
      const meta = {
        v: SAVE_VERSION,
        game: GAME_ID,
        title: view.title,
        subtitle: view.subtitle,
        detail: view.detail,
        week: view.week,
        day: view.day,
        stage: view.stage,
        finished: view.finished,
      };
      let res;
      try {
        res = store.set(activeSlot, data, meta);
      } catch (err) {
        res = { ok: false, error: safeStr(err?.message, 80) || '存档写入失败' };
      }
      refreshSlots();
      if (res && res.ok === true) {
        lastSaveAt = Number(res.updatedAt) || Number(nowFn()) || Date.now();
        saveError = null;
        lastSaveErrorNotified = null;
        return true;
      }
      const msg = safeStr(res?.error, 80) || '存档写入失败，请检查磁盘权限';
      saveError = msg;
      if (msg !== lastSaveErrorNotified) {
        lastSaveErrorNotified = msg;
        pushEvent({ type: 'notice', tone: 'warn', text: `自动存档失败：${msg}` });
      }
      return false;
    }

    /* ---------------------------- 统计与结算 ---------------------------- */
    function petStats() {
      const p = run.pet;
      return { hunger: p.hunger, clean: p.clean, mood: p.mood, energy: p.energy };
    }

    function overallCareAvg() {
      if (run.care.days > 0) return Math.round(run.care.sum / run.care.days);
      return Math.round((run.pet.hunger + run.pet.clean + run.pet.mood + run.pet.energy) / 4);
    }

    // 结局只由「整体照顾」决定大方向，「合拍」决定能不能拿到最亮的星光篇：
    //   star   星团 + 平均照顾分 ≥ 78 + 默契 ≥ 22 + 毕业时四项都不低于 40（不能偏科）
    //   warm   平均照顾分 ≥ 60
    //   gentle 其它（慢慢长大，也值得一场毕业礼）
    // 结局判定：
    //   1) 天赋结局（Season 2 新增，只有通过访客 / 小游戏 / 商店升级积累了天赋才会触发）：
    //      性格倾向与天赋线一致、该天赋 ≥3、整体照顾分 ≥55 → 对应天赋毕业礼（5 种）。
    //   2) 旧三结局（原规则，完全保留）：star / warm / gentle。
    //   旧流程不产生任何天赋（talents 全 0），因此仍然只会拿到旧三结局，旧测试/旧档不受影响。
    function talentEndingFor(overallCare) {
      const p = personalityFor(run);
      if (!p.id) return null;
      if ((run.talents[p.id] | 0) >= TALENT_ENDING_THRESHOLD && overallCare >= TALENT_ENDING_MIN_CARE) return ENDING_BY_TALENT[p.id];
      return null;
    }

    function computeEnding(overallCare) {
      const talentEnding = talentEndingFor(overallCare);
      if (talentEnding) return talentEnding;
      const lowest = Math.min(run.pet.hunger, run.pet.clean, run.pet.mood, run.pet.energy);
      if (run.pet.stage >= 4 && overallCare >= 78 && run.bond >= 22 && lowest >= 40) return 'star';
      if (overallCare >= 60) return 'warm';
      return 'gentle';
    }

    function resetWeekState() {
      run.weekLog = freshWeekLog(run.bond, run.coins, run.pet.growth, run.pet.stage);
      run.tastes.week = zeroCounts();
    }

    /** 第 7 天结束时结算一周；isFinal=true 时同时生成本周毕业数据（不返回周报）。 */
    function finishWeek(week, isFinal) {
      const p = run.pet;
      const wl = run.weekLog;
      const careAvg =
        wl.careDays > 0 ? Math.round(wl.careSum / wl.careDays) : Math.round((p.hunger + p.clean + p.mood + p.energy) / 4);
      const tier = careTier(careAvg);
      const favorite = topAction(wl.actionCounts, run.feed.length ? run.feed[run.feed.length - 1].action : null);
      const harmonyWeek = wl.harmony;
      const stageBefore = p.stage;
      const growthBonus = 4 + tier * 3;
      p.growth += growthBonus;
      p.stage = stageForGrowth(p.growth);
      const stageUp = p.stage > stageBefore;
      const bondBonus = 1 + (tier >= 2 ? 1 : 0) + (tier >= 3 ? 1 : 0) + (harmonyWeek >= 2 ? 1 : 0);
      run.bond += bondBonus;
      const coinReward = 5 + tier;
      run.coins += coinReward;
      const memory = MEMORIES.find((m) => m.week === week) || null;
      if (memory && !run.memories.some((m) => m.id === memory.id)) {
        run.memories.push({ id: memory.id, week: memory.week, title: memory.title, text: memory.text });
      }
      const item = ITEMS.find((i) => i.week === week) || null;
      if (item && !run.items.includes(item.id)) run.items.push(item.id);
      run.settledWeeks = Math.max(run.settledWeeks, week);
      const weeklyBondDelta = Math.max(0, run.bond - wl.bondStart);

      if (isFinal) {
        const overallCare = overallCareAvg();
        const overallTier = careTier(overallCare);
        const endingId = computeEnding(overallCare);
        const pNow = personalityFor(run);
        const talentId = pNow.id && ENDING_BY_TALENT[pNow.id] === endingId ? pNow.id : null;
        run.ending = {
          ending: endingId,
          endingTitle: ENDINGS[endingId].title,
          endingText: ENDINGS[endingId].line,
          weeklyCare: careAvg,
          weeklyTier: tier,
          overallCare,
          overallTier,
          harmonyWeek,
          bondBonus,
          weeklyBondDelta,
          coinReward,
          stageUp,
          stageBefore,
          stageAfter: p.stage,
          favorite,
          favoriteByPlayer: [
            topAction(run.tastes.byPlayer[0], run.tastes.lastByPlayer[0]),
            topAction(run.tastes.byPlayer[1], run.tastes.lastByPlayer[1]),
          ],
          memoryId: memory ? memory.id : null,
          itemId: item ? item.id : null,
          personalityId: pNow.id,
          talentId,
          talents: { ...run.talents },
          keepsakes: [...run.keepsakes],
        };
        if (talentId) run.finalResult = null;
        return null;
      }

      const pWeek = personalityFor(run);
      const notes = [];
      notes.push(stageUp ? `团子成长为 ${stageName(p.stage)}` : `团子还是 ${stageName(p.stage)}，但更圆润了一点`);
      notes.push(`饱食 ${p.hunger} · 清洁 ${p.clean} · 心情 ${p.mood} · 体力 ${p.energy}`);
      notes.push(`本周平均照顾分 ${careAvg} · ${CARE_LABELS[tier]}`);
      notes.push(
        harmonyWeek > 0
          ? `本周合拍 ${harmonyWeek} 次 · 默契 +${weeklyBondDelta}（累计 ${run.bond}）`
          : `默契 +${weeklyBondDelta}（累计 ${run.bond}）`
      );
      notes.push(`零花钱 +${coinReward}${wl.coinGain > 0 ? `，路上还捡到 ${wl.coinGain} 枚` : ''}（共 ${run.coins} 枚）`);
      if (memory) notes.push(`解锁回忆「${memory.title}」`);
      if (item) notes.push(`添置新家具「${item.label}」`);
      return {
        coop: true,
        week,
        title: WEEK_TITLES[week],
        summary: weeklySummary(week, tier, favorite, harmonyWeek),
        notes,
        stage: stageName(p.stage),
        stageUp,
        careAvg,
        tier,
        careLabel: CARE_LABELS[tier],
        coins: run.coins,
        bond: run.bond,
        harmonyWeek,
        growth: p.growth,
        memory: memory ? { id: memory.id, week: memory.week, title: memory.title, text: memory.text } : null,
        item: item ? { id: item.id, label: item.label } : null,
        favorite,
        // Season 2 附加（不进入旧 notes；周结算层可展示性格与天赋进度）
        personality: {
          id: pWeek.id,
          name: pWeek.name,
          en: pWeek.en,
          talentName: pWeek.talentName,
          talent: pWeek.id ? Math.max(0, run.talents[pWeek.id] | 0) : 0,
        },
        talents: { ...run.talents },
        keepsakes: [...run.keepsakes],
      };
    }

    function buildFinalPayload() {
      const names = [playerName(0), playerName(1)];
      const meta = run.ending && ENDINGS[run.ending.ending] ? run.ending : null;
      const overallCare = meta ? meta.overallCare : overallCareAvg();
      const overallTier = careTier(overallCare);
      const endingId = meta ? meta.ending : computeEnding(overallCare);
      const ending = ENDINGS[endingId];
      const stage = STAGES[run.pet.stage - 1];
      const weeklyHarmony = meta ? meta.harmonyWeek : 0;
      const stageUp = meta ? meta.stageUp === true : false;
      const weeklyBondDelta = meta ? meta.weeklyBondDelta : 0;
      const favByParent =
        meta && Array.isArray(meta.favoriteByPlayer)
          ? meta.favoriteByPlayer
          : [
              topAction(run.tastes.byPlayer[0], run.tastes.lastByPlayer[0]),
              topAction(run.tastes.byPlayer[1], run.tastes.lastByPlayer[1]),
            ];
      const fav0 = favByParent[0] || null;
      const fav1 = favByParent[1] || null;
      const pNow = personalityFor(run);
      const talentId = pNow.id && ENDING_BY_TALENT[pNow.id] === endingId ? pNow.id : null;
      const rememberLine =
        fav0 || fav1
          ? `它记得你们的样子：${
              fav0 ? `${names[0]} 常给它${ACTION_MAP[fav0].label}` : `${names[0]} 总在旁边陪着`
            }，${fav1 ? `${names[1]} 常陪它${ACTION_MAP[fav1].label}` : `${names[1]} 总在旁边守着`}。`
          : '它记得你们的样子：两个身影，总是同时出现在小窝门口。';
      // 旧三结局的 notes 保持与 Season 1 完全一致（6 条）；只有天赋结局才追加天赋/纪念品行。
      const notes = [];
      notes.push(stageUp ? `团子成长为 ${stage.name}` : `团子以 ${stage.name} 的样子毕业啦`);
      notes.push(`四周平均照顾分 ${overallCare} · ${CARE_LABELS[overallTier]}`);
      notes.push(
        weeklyHarmony > 0
          ? `默契累计 ${run.bond}（本周合拍 ${weeklyHarmony} 次 · 默契 +${weeklyBondDelta}）`
          : `默契累计 ${run.bond}`
      );
      notes.push(`零花钱 ${run.coins} 枚 · 回忆 ${run.memories.length} 段`);
      notes.push(rememberLine);
      notes.push(`结局 · ${ending.title}`);
      if (talentId) {
        notes.push(`天赋 · ${pNow.talentName} ×${Math.max(0, run.talents[talentId] | 0)} · 性格 ${pNow.name}`);
        if (run.keepsakes.length) notes.push(`访客 ${run.eventsSeen} 次 · 纪念品 ${run.keepsakes.length} 件`);
      }
      return {
        coop: true,
        week: TOTAL_WEEKS,
        title: '团子毕业礼',
        summary: `${ending.title}：${ending.line}`,
        notes,
        ending: endingId,
        endingTitle: ending.title,
        endingText: ending.line,
        stage: stage.name,
        growth: run.pet.growth,
        careAvg: overallCare,
        careLabel: CARE_LABELS[overallTier],
        bond: run.bond,
        coins: run.coins,
        memories: run.memories.map((m) => ({ ...m })),
        favoriteByParent: favByParent.map((a) => (a && ACTION_MAP[a] ? { action: a, label: ACTION_MAP[a].label } : null)),
        players: names.map((name, slot) => ({ slot, name })),
        // ---- Season 2 附加信息（不改变旧字段；天赋结局会多 1–2 条 notes） ----
        endingKind: talentId ? 'talent' : 'classic',
        talentId,
        talentCount: talentId ? Math.max(0, run.talents[talentId] | 0) : 0,
        personality: { id: pNow.id, name: pNow.name, en: pNow.en, talentName: pNow.talentName, color: pNow.color },
        talents: { ...run.talents },
        upgrades: { ...run.upgrades },
        decor: [...run.decor],
        keepsakes: run.keepsakes.map((id) => ({ id, label: KEEPSAKE_MAP[id] ? KEEPSAKE_MAP[id].label : id })),
        eventsSeen: run.eventsSeen,
        minigameRuns: run.minigameRuns,
      };
    }

    function getFinalResult() {
      if (!run) return null;
      if (!run.finalResult) run.finalResult = buildFinalPayload();
      return run.finalResult;
    }

    /* ---------------------------- 状态迁移 ---------------------------- */
    function applyNew(slot) {
      run = initialRun();
      activeSlot = slot;
      state = 'playing';
      night = null;
      mg = null;
      saveError = null;
      lastSaveAt = null;
      noStoreNotified = false;
      lastSaveErrorNotified = null;
      liveFinal = false;
      // 新的一天/新的一局：第一位访客已经在门口（不消耗 ctx.rng）
      assignEventForToday(run);
      pushEvent({ type: 'save-created', slot, week: run.week, day: run.day });
      pushEvent({ type: 'event-new', event: eventViewFor(run), week: run.week, day: run.day });
      writeSave();
    }

    function applyLoad(slot) {
      let entry;
      try {
        entry = store.get(slot);
      } catch {
        pushEvent({ type: 'reject', by: -1, code: 'load-failed', text: '读取存档失败，请稍后再试。' });
        return;
      }
      if (!entry || entry.data == null) {
        pushEvent({ type: 'reject', by: -1, code: 'load-empty', text: '这个存档位还是空的。' });
        return;
      }
      const loaded = normalizeRun(entry.data);
      if (!loaded) {
        pushEvent({ type: 'reject', by: -1, code: 'load-corrupt', text: '这份存档读不出来，换一个位子试试。' });
        return;
      }
      run = loaded;
      activeSlot = slot;
      night = null;
      mg = null;
      saveError = null;
      lastSaveAt = Number(entry.updatedAt) || null;
      noStoreNotified = false;
      lastSaveErrorNotified = null;
      liveFinal = false;
      run.finalResult = null;
      state = run.finished ? 'finished' : run.pendingSettle ? 'weekSettle' : 'playing';
      pushEvent({
        type: 'save-loaded',
        slot,
        week: run.week,
        day: run.day,
        stage: stageName(run.pet.stage),
        finished: run.finished,
        pending: state === 'weekSettle',
        weekSettleTitle: state === 'weekSettle' && run.pendingSettle ? run.pendingSettle.title : '',
      });
    }

    function applyDelete(slot) {
      if (storeOk) {
        let res;
        try {
          res = store.delete(slot);
        } catch (err) {
          res = { ok: false, error: safeStr(err?.message, 80) || '删除失败' };
        }
        refreshSlots();
        if (!res || res.ok !== true) {
          pushEvent({ type: 'reject', by: -1, code: 'delete-failed', text: safeStr(res?.error, 80) || '删除存档失败，请稍后再试。' });
          return;
        }
        pushEvent({ type: 'save-deleted', slot, removed: res.removed === true });
        return;
      }
      refreshSlots();
      pushEvent({ type: 'save-deleted', slot, removed: false });
      pushEvent({ type: 'notice', tone: 'warn', text: '本地存档不可用，没有可删除的存档。' });
    }

    function beginNight() {
      const from = { week: run.week, day: run.day };
      // 访客事件不跨天：没处理的访客今天先告辞
      run.eventId = null;
      const p = run.pet;
      const dayAvg = (p.hunger + p.clean + p.mood + p.energy) / 4;
      run.weekLog.careSum += dayAvg;
      run.weekLog.careDays += 1;
      run.care.sum += dayAvg;
      run.care.days += 1;
      // 落地星星灯（装饰）：睡前心情 +3，抵消一点过夜低落（未购买时不生效，旧流程数值不变）
      if (run.decor.includes('starlamp')) applyEffects({ mood: 3 });
      const overnight = applyEffects(NIGHT_DELTAS);
      run.sleepReady = [false, false];
      run.harmony.today = 0;
      run.harmony.lastByPlayer = [null, null];
      run.harmony.pairedSeqs = [];

      let kind = 'day';
      let settle = null;
      if (run.day >= DAYS_PER_WEEK) {
        if (run.week >= TOTAL_WEEKS) {
          kind = 'graduation';
          finishWeek(run.week, true);
          run.finished = true;
          run.settledWeeks = TOTAL_WEEKS;
          run.pendingSettle = null;
          run.ap = [AP_PER_DAY, AP_PER_DAY];
        } else {
          kind = 'week';
          settle = finishWeek(run.week, false);
          run.pendingSettle = settle;
          run.week += 1;
          run.day = 1;
          resetWeekState();
          run.ap = [AP_PER_DAY, AP_PER_DAY];
        }
      } else {
        run.day += 1;
        run.ap = [AP_PER_DAY, AP_PER_DAY];
      }

      state = 'sleeping';
      night = { kind, leftMs: NIGHT_MS, overnight, from, settle };
      writeSave();
      pushEvent({
        type: 'sleep-start',
        kind,
        from,
        to: { week: run.week, day: run.day },
        overnight,
        careDay: Math.round(dayAvg * 10) / 10,
      });
    }

    function finishNight() {
      const finished = night;
      night = null;
      if (!finished || !run) return;
      if (finished.kind === 'week') {
        state = 'weekSettle';
        if (run.pendingSettle) pushEvent({ type: 'week-clear', ...cloneJson(run.pendingSettle) });
        else state = 'playing';
      } else if (finished.kind === 'graduation') {
        state = 'finished';
        liveFinal = true;
        run.finalResult = buildFinalPayload();
        const payload = run.finalResult;
        pushEvent({ type: 'graduation', result: payload, title: payload.title, ending: payload.ending, endingTitle: payload.endingTitle });
      } else {
        state = 'playing';
        pushEvent({ type: 'day-start', week: run.week, day: run.day, overnight: finished.overnight, from: finished.from });
        // 新的一天：门口来了一位新访客（确定性选卡；不消耗 ctx.rng）
        assignEventForToday(run);
        pushEvent({ type: 'event-new', event: eventViewFor(run), week: run.week, day: run.day });
      }
    }

    function applyEffects(effects) {
      const out = {};
      if (!effects || !run) return out;
      for (const key of STAT_IDS) {
        const raw = Number(effects[key]);
        if (!Number.isFinite(raw) || raw === 0) continue;
        const before = run.pet[key];
        run.pet[key] = clamp(before + raw, 0, 100);
        const delta = run.pet[key] - before;
        if (delta !== 0) out[key] = delta;
      }
      return out;
    }

    /* ---------------------------- 输入处理 ---------------------------- */
    function parseSlot(raw) {
      let n = NaN;
      if (typeof raw === 'number') n = raw;
      else if (typeof raw === 'string' && raw.trim()) n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > SAVE_SLOT_COUNT) return null;
      return n;
    }

    function handleAct(me, payload) {
      if (state === 'sleeping') return reject(me, 'sleeping', '团子已经睡着啦，等天亮了再陪它玩吧。');
      if (state === 'weekSettle') return reject(me, 'week-settle', '先收下这周的成长小结，再继续照顾团子吧。');
      if (state === 'finished') return reject(me, 'finished', '团子已经毕业啦，回存档菜单再养一只吧。');
      if (state !== 'playing' || !run) return;
      if (mg) return reject(me, 'minigame', '先和搭档把「团子接接乐」玩完，再照顾团子吧。');
      const actionId = typeof payload.action === 'string' ? payload.action : '';
      const choiceId = typeof payload.choice === 'string' ? payload.choice : '';
      const action = ACTION_MAP[actionId];
      const choice = action ? CHOICE_MAP.get(`${actionId}:${choiceId}`) : null;
      if (!action || !choice) return; // 未知动作/选项：静默忽略
      if (run.ap[me] <= 0) return reject(me, 'no-ap', '今天的行动力用完啦，让搭档来照顾团子吧。');
      if (run.coins < choice.cost) return reject(me, 'no-coins', '金币不够，等周末结算攒一攒再来吧。');

      run.seq += 1;
      const seq = run.seq;
      run.ap[me] -= 1;
      run.coins -= choice.cost;
      const deltas = applyEffects(choice.effects);
      run.pet.growth += choice.growth;
      let growthGain = choice.growth;
      let harmony = false;

      // Season 2：小窝升级 / 装饰加成（只有买过才生效；旧流程不会触发，数值与旧版完全一致）
      const upg = UPGRADE_BY_ACTION[actionId] || null;
      const upgLevel = upg ? Math.max(0, Math.min(upg.maxLevel, run.upgrades[upg.id] | 0)) : 0;
      let upgradeGrowth = 0;
      const upgradeDeltas = {};
      if (upg && upgLevel > 0) {
        for (let lv = 0; lv < upgLevel; lv += 1) {
          const b = upg.bonus[lv];
          if (!b) continue;
          const applied = applyEffects(b.effects);
          for (const key of Object.keys(applied)) {
            upgradeDeltas[key] = (upgradeDeltas[key] || 0) + applied[key];
            deltas[key] = (deltas[key] || 0) + applied[key];
          }
          upgradeGrowth += Number(b.growth) || 0;
        }
        if (upgradeGrowth) run.pet.growth += upgradeGrowth;
      }
      // 云朵沙发：每次玩耍额外心情 +2
      if (actionId === 'play' && run.decor.includes('sofa')) {
        const applied = applyEffects({ mood: 2 });
        if (applied.mood) {
          upgradeDeltas.mood = (upgradeDeltas.mood || 0) + applied.mood;
          deltas.mood = (deltas.mood || 0) + applied.mood;
        }
      }
      const upgradeInfo =
        upg && upgLevel > 0
          ? { id: upg.id, label: upg.label, level: upgLevel, effects: upgradeDeltas, growth: upgradeGrowth }
          : run.decor.includes('sofa') && actionId === 'play'
            ? { id: 'sofa', label: '云朵沙发', level: 1, effects: upgradeDeltas, growth: 0 }
            : null;
      growthGain += upgradeGrowth;

      const now = Number(nowFn());
      const partner = 1 - me;
      const partnerLast = run.harmony.lastByPlayer[partner];
      if (
        partnerLast &&
        partnerLast.action === actionId &&
        !run.harmony.pairedSeqs.includes(partnerLast.seq) &&
        run.harmony.today < HARMONY_PER_DAY &&
        Number.isFinite(partnerLast.at) &&
        now - partnerLast.at >= -5000 &&
        now - partnerLast.at <= HARMONY_WINDOW_MS
      ) {
        harmony = true;
        run.bond += 1;
        run.harmony.today += 1;
        run.weekLog.harmony += 1;
        run.harmony.pairedSeqs.push(partnerLast.seq, seq);
        if (run.harmony.pairedSeqs.length > 24) run.harmony.pairedSeqs = run.harmony.pairedSeqs.slice(-24);
        const bonus = applyEffects({ mood: 3 });
        if (bonus.mood) deltas.mood = (deltas.mood || 0) + bonus.mood;
        run.pet.growth += 1;
        growthGain += 1;
      }
      run.harmony.lastByPlayer[me] = { action: actionId, seq, at: Number.isFinite(now) ? now : Date.now() };

      let coinGain = 0;
      let findChance = Number(choice.findCoin) || 0;
      // 窗边小花园：散步捡到金币的概率提升（只影响带 findCoin 的散步选项；旧流程不购买 → 不变）
      if (actionId === 'walk' && upgLevel > 0 && Array.isArray(upg.findCoinBonus)) {
        for (let lv = 0; lv < upgLevel; lv += 1) findChance += Number(upg.findCoinBonus[lv]) || 0;
      }
      if (findChance > 0) {
        const roll = Number(rngFn());
        if (Number.isFinite(roll) && roll >= 0 && roll < findChance) {
          coinGain = 1;
          run.coins += 1;
        }
      }

      run.feed.push({
        id: seq,
        by: me,
        action: actionId,
        actionLabel: action.label,
        choice: choice.id,
        choiceLabel: choice.label,
        text: choice.text,
        harmony,
        coinGain,
        at: { week: run.week, day: run.day },
      });
      if (run.feed.length > 8) run.feed = run.feed.slice(-8);

      run.weekLog.actionCounts[actionId] += 1;
      run.weekLog.playerActions[me] += 1;
      if (coinGain) run.weekLog.coinGain += 1;
      run.tastes.total[actionId] += 1;
      run.tastes.byPlayer[me][actionId] += 1;
      run.tastes.week[actionId] += 1;
      run.tastes.lastByPlayer[me] = actionId;

      const low = STAT_IDS.filter((key) => run.pet[key] < LOW_STAT);
      pushEvent({
        type: 'act',
        id: seq,
        by: me,
        byName: playerName(me),
        action: actionId,
        actionLabel: action.label,
        choice: choice.id,
        choiceLabel: choice.label,
        text: choice.text,
        growth: growthGain,
        harmony,
        coinGain,
        cost: choice.cost,
        effects: deltas,
        upgrade: upgradeInfo,
        stats: petStats(),
        ap: [run.ap[0], run.ap[1]],
        coins: run.coins,
        bond: run.bond,
        growthTotal: run.pet.growth,
        low,
        at: { week: run.week, day: run.day },
        harmonyToday: run.harmony.today,
      });
      writeSave();
    }

    function handleSleep(me) {
      if (state !== 'playing' || !run) return;
      if (mg) return reject(me, 'minigame', '先和搭档把「团子接接乐」玩完，再一起打烊睡觉吧。');
      if (run.ap[me] > 0) return reject(me, 'ap-left', '今天的行动力还没用完，再陪团子玩一会儿吧。');
      if (run.sleepReady[me]) return; // 已经盖好被子，等搭档
      run.sleepReady[me] = true;
      const both = run.sleepReady[0] && run.sleepReady[1];
      pushEvent({ type: 'sleep-ready', by: me, sleepReady: [run.sleepReady[0], run.sleepReady[1]], both });
      if (both) beginNight();
    }

    /* ---------------- Season 2 输入：访客事件 / 小窝商店 / 消耗品 / 团子接接乐 ---------------- */
    /** 非 playing 状态的新输入统一拒绝（旧流程不会发送这些类型）。 */
    function rejectIfNotPlaying(me) {
      if (state === 'sleeping') {
        reject(me, 'sleeping', '团子已经睡着啦，等天亮了再来吧。');
        return true;
      }
      if (state === 'weekSettle') {
        reject(me, 'week-settle', '先收下这周的成长小结，再继续照顾团子吧。');
        return true;
      }
      if (state === 'finished') {
        reject(me, 'finished', '团子已经毕业啦，回存档菜单再养一只吧。');
        return true;
      }
      if (state !== 'playing' || !run) return true;
      return false;
    }

    function handleEventChoice(me, payload) {
      if (rejectIfNotPlaying(me)) return;
      if (mg) return reject(me, 'minigame', '先和搭档把「团子接接乐」玩完，再招呼访客吧。');
      const ev = run.eventId ? EVENT_MAP[run.eventId] : null;
      if (!ev) return; // 今天没有访客
      if (typeof payload.id === 'string' && payload.id !== ev.id) return; // 过期点击忽略
      const rawChoice = payload.choice;
      if (!Number.isInteger(rawChoice) || rawChoice < -1 || rawChoice >= ev.choices.length) return; // 坏输入忽略
      const at = { week: run.week, day: run.day };
      if (rawChoice === -1) {
        // 先不理会：不产生数值变化，只记入事件日志
        run.lastEventId = ev.id;
        run.eventId = null;
        run.eventsSeen += 1;
        run.eventLog.push({ eventId: ev.id, title: ev.title, choiceLabel: '先不理会', text: '团子朝门口挥了挥手，访客笑着说下次再来。', talent: null, affinity: false, at });
        if (run.eventLog.length > 8) run.eventLog = run.eventLog.slice(-8);
        pushEvent({
          type: 'event-result',
          eventId: ev.id,
          guest: ev.guest,
          title: ev.title,
          by: me,
          byName: playerName(me),
          choice: -1,
          choiceId: 'skip',
          choiceLabel: '先不理会',
          skipped: true,
          text: '团子朝门口挥了挥手，访客笑着说下次再来。',
          effects: {},
          growth: 0,
          cost: 0,
          gain: 0,
          coinDelta: 0,
          bond: 0,
          talent: null,
          talentName: '',
          talentGain: 0,
          affinity: false,
          keepsake: null,
          stats: petStats(),
          coins: run.coins,
          bondTotal: run.bond,
          growthTotal: run.pet.growth,
          talents: { ...run.talents },
          at,
          eventsSeen: run.eventsSeen,
        });
        writeSave();
        return;
      }
      const choice = ev.choices[rawChoice];
      const cost = Math.max(0, Number(choice.cost) || 0);
      if (cost > run.coins) return reject(me, 'no-coins', `金币不够（需要 ${cost} 枚），攒一攒再来招呼这位访客吧。`);
      if (!eventRequirementMet(run, choice.requires)) return reject(me, 'locked', `${requirementText(choice.requires)}，先去小窝商店添置一下吧。`);

      run.seq += 1;
      const seq = run.seq;
      const gain = Math.max(0, Number(choice.gain) || 0);
      run.coins -= cost;
      run.coins += gain;
      const effects = choice.effects || {};
      const deltas = applyEffects(effects);
      const growth = Math.max(0, Number(choice.growth) || 0);
      if (growth) run.pet.growth += growth;
      const bondGain = Math.max(0, Number(choice.bond) || 0);
      run.bond += bondGain;
      const pNow = personalityFor(run);
      let talentGain = 0;
      let affinity = false;
      const talentId = typeof choice.talent === 'string' && TALENT_IDS.includes(choice.talent) ? choice.talent : null;
      if (talentId) {
        talentGain = 1;
        if (pNow.id === talentId) {
          // 性格契合：同一天赋再 +1、心情 +2
          affinity = true;
          talentGain = 2;
          const extra = applyEffects({ mood: 2 });
          if (extra.mood) deltas.mood = (deltas.mood || 0) + extra.mood;
        }
        run.talents[talentId] = Math.min(99, (run.talents[talentId] | 0) + talentGain);
      }
      let keepsake = null;
      if (choice.keepsake && KEEPSAKE_MAP[choice.keepsake] && !run.keepsakes.includes(choice.keepsake)) {
        keepsake = choice.keepsake;
        run.keepsakes.push(keepsake);
      }
      run.lastEventId = ev.id;
      run.eventId = null;
      run.eventsSeen += 1;
      const resultText = affinity
        ? `${ev.text} 你们选了「${choice.label}」。性格契合，团子开心得原地转了一圈。`
        : `${ev.text} 你们选了「${choice.label}」。`;
      run.eventLog.push({ eventId: ev.id, title: ev.title, choiceLabel: choice.label, text: resultText.slice(0, 160), talent: talentId, affinity, at });
      if (run.eventLog.length > 8) run.eventLog = run.eventLog.slice(-8);
      pushEvent({
        type: 'event-result',
        eventId: ev.id,
        guest: ev.guest,
        title: ev.title,
        by: me,
        byName: playerName(me),
        choice: rawChoice,
        choiceId: choice.id,
        choiceLabel: choice.label,
        skipped: false,
        text: resultText,
        effects: deltas,
        growth,
        cost,
        gain,
        coinDelta: gain - cost,
        bond: bondGain,
        talent: talentId,
        talentName: talentId ? TALENT_NAME[talentId] : '',
        talentGain,
        affinity,
        keepsake: keepsake ? { id: keepsake, label: KEEPSAKE_MAP[keepsake].label } : null,
        stats: petStats(),
        coins: run.coins,
        bondTotal: run.bond,
        growthTotal: run.pet.growth,
        talents: { ...run.talents },
        at,
        eventsSeen: run.eventsSeen,
        seq,
      });
      writeSave();
    }

    function handleShop(me, payload) {
      if (rejectIfNotPlaying(me)) return;
      if (mg) return reject(me, 'minigame', '先和搭档把「团子接接乐」玩完，再去逛商店吧。');
      const op = payload.op === 'upgrade' ? 'upgrade' : payload.op === 'buy' ? 'buy' : '';
      const id = typeof payload.id === 'string' ? payload.id : '';
      const at = { week: run.week, day: run.day };
      if (op === 'upgrade') {
        const upg = UPGRADE_BY_ID[id];
        if (!upg) return; // 未知升级：忽略
        const level = Math.max(0, Math.min(upg.maxLevel, run.upgrades[id] | 0));
        if (level >= upg.maxLevel) return reject(me, 'max-level', `「${upg.label}」已经升到满级啦。`);
        const cost = Math.max(0, Number(upg.costs[level]) || 0);
        if (run.coins < cost) return reject(me, 'no-coins', `金币不够（需要 ${cost} 枚），攒一攒再来升级「${upg.label}」吧。`);
        run.seq += 1;
        run.coins -= cost;
        run.upgrades[id] = level + 1;
        const talentGain = 1;
        run.talents[upg.talent] = Math.min(99, (run.talents[upg.talent] | 0) + talentGain);
        pushEvent({
          type: 'shop',
          op: 'upgrade',
          id,
          kind: 'upgrade',
          label: upg.label,
          level: level + 1,
          maxLevel: upg.maxLevel,
          cost,
          coins: run.coins,
          by: me,
          byName: playerName(me),
          talent: upg.talent,
          talentName: TALENT_NAME[upg.talent],
          talentGain,
          upgrades: { ...run.upgrades },
          talents: { ...run.talents },
          stats: petStats(),
          at,
          seq: run.seq,
          text: `小窝添置了「${upg.label}」Lv.${level + 1}，${TALENT_NAME[upg.talent]} +${talentGain}。`,
        });
        writeSave();
        return;
      }
      if (op === 'buy') {
        const sup = SUPPLY_BY_ID[id];
        if (sup) {
          if (run.coins < sup.cost) return reject(me, 'no-coins', `金币不够（需要 ${sup.cost} 枚），攒一攒再来买「${sup.label}」吧。`);
          run.seq += 1;
          run.coins -= sup.cost;
          run.supplies[id] = Math.min(99, (run.supplies[id] | 0) + 1);
          pushEvent({
            type: 'shop',
            op: 'buy',
            id,
            kind: 'supply',
            label: sup.label,
            cost: sup.cost,
            coins: run.coins,
            by: me,
            byName: playerName(me),
            supplies: { ...run.supplies },
            stats: petStats(),
            at,
            seq: run.seq,
            text: `买了一份「${sup.label}」，已放进小窝储物篮。`,
          });
          writeSave();
          return;
        }
        const dec = DECOR_BY_ID[id];
        if (dec) {
          if (run.decor.includes(id)) return reject(me, 'owned', `「${dec.label}」已经摆在小窝里啦。`);
          if (run.coins < dec.cost) return reject(me, 'no-coins', `金币不够（需要 ${dec.cost} 枚），攒一攒再来买「${dec.label}」吧。`);
          run.seq += 1;
          run.coins -= dec.cost;
          run.decor.push(id);
          pushEvent({
            type: 'shop',
            op: 'buy',
            id,
            kind: 'decor',
            label: dec.label,
            cost: dec.cost,
            coins: run.coins,
            by: me,
            byName: playerName(me),
            decor: [...run.decor],
            stats: petStats(),
            at,
            seq: run.seq,
            text: `「${dec.label}」摆进了小窝，房间又暖了一点。`,
          });
          writeSave();
          return;
        }
        return; // 未知商品：忽略
      }
    }

    function handleUse(me, payload) {
      if (rejectIfNotPlaying(me)) return;
      if (mg) return reject(me, 'minigame', '先和搭档把「团子接接乐」玩完，再吃点心吧。');
      const id = typeof payload.id === 'string' ? payload.id : '';
      const sup = SUPPLY_BY_ID[id];
      if (!sup) return;
      if ((run.supplies[id] | 0) <= 0) return reject(me, 'no-item', `储物篮里没有「${sup.label}」，去小窝商店买一份吧。`);
      const at = { week: run.week, day: run.day };
      run.seq += 1;
      run.supplies[id] = Math.max(0, (run.supplies[id] | 0) - 1);
      const deltas = applyEffects(sup.effects || {});
      const growth = Math.max(0, Number(sup.growth) || 0);
      if (growth) run.pet.growth += growth;
      pushEvent({
        type: 'use',
        id,
        label: sup.label,
        by: me,
        byName: playerName(me),
        effects: deltas,
        growth,
        stats: petStats(),
        supplies: { ...run.supplies },
        growthTotal: run.pet.growth,
        coins: run.coins,
        at,
        seq: run.seq,
        text: `用掉了「${sup.label}」，团子眼睛都亮了。`,
      });
      writeSave();
    }

    function minigameDayKey() {
      return dayKeyOf(run.week, run.day);
    }
    function minigameTalentNow() {
      return talentForDay(run.week, run.day);
    }

    function startMinigame() {
      run.minigameRuns += 1;
      mg = {
        round: 1,
        roundStartAt: Number(nowFn()) || Date.now(),
        zoneStart: 420,
        zoneEnd: 420 + MINIGAME_ZONE_MS,
        taps: [null, null],
        score: 0,
        playerScores: [0, 0],
        perfects: [0, 0],
        good: [0, 0],
        talent: minigameTalentNow(),
        history: [],
      };
      const zone = minigameZoneFor(run, 1);
      mg.zoneStart = zone.start;
      mg.zoneEnd = zone.end;
      pushEvent({
        type: 'minigame-start',
        rounds: MINIGAME_ROUNDS,
        roundMs: MINIGAME_ROUND_MS,
        zoneMs: MINIGAME_ZONE_MS,
        graceMs: MINIGAME_GOOD_GRACE_MS,
        round: 1,
        zoneStart: mg.zoneStart,
        zoneEnd: mg.zoneEnd,
        roundStartAt: mg.roundStartAt,
        talent: mg.talent,
        talentName: TALENT_NAME[mg.talent],
        ap: [run.ap[0], run.ap[1]],
        dayKey: minigameDayKey(),
      });
    }

    function tapMinigame(me) {
      if (!mg || mg.taps[me]) return; // 每回合每人只能点一次（重复/坏输入忽略）
      const rawNow = Number(nowFn());
      const nowMs = Number.isFinite(rawNow) ? rawNow : Date.now();
      const elapsed = Math.max(0, Math.round(nowMs - mg.roundStartAt));
      let tier = 'miss';
      let points = 0;
      if (elapsed >= mg.zoneStart && elapsed <= mg.zoneEnd) {
        tier = 'perfect';
        points = MINIGAME_PERFECT_SCORE;
      } else if (elapsed >= mg.zoneStart - MINIGAME_GOOD_GRACE_MS && elapsed <= mg.zoneEnd + MINIGAME_GOOD_GRACE_MS) {
        tier = 'good';
        points = MINIGAME_GOOD_SCORE;
      }
      mg.taps[me] = { slot: me, tier, elapsed, points };
      mg.playerScores[me] += points;
      mg.score += points;
      if (tier === 'perfect') mg.perfects[me] += 1;
      else if (tier === 'good') mg.good[me] += 1;
      pushEvent({
        type: 'minigame-tap',
        slot: me,
        round: mg.round,
        tier,
        elapsed,
        points,
        bothTapped: !!(mg.taps[0] && mg.taps[1]),
        score: mg.score,
        playerScores: mg.playerScores.slice(),
      });
      if (mg.taps[0] && mg.taps[1]) finalizeMinigameRound(nowMs);
    }

    function finalizeMinigameRound(nowMs) {
      if (!mg) return;
      const round = mg.round;
      const taps = [mg.taps[0] ? { ...mg.taps[0] } : null, mg.taps[1] ? { ...mg.taps[1] } : null];
      mg.history.push({ round, taps, score: mg.score, playerScores: mg.playerScores.slice() });
      const nowVal = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Number(nowFn()) || Date.now();
      pushEvent({
        type: 'minigame-round',
        round,
        rounds: MINIGAME_ROUNDS,
        taps,
        missing: taps.map((t) => !t),
        score: mg.score,
        playerScores: mg.playerScores.slice(),
        perfects: mg.perfects.slice(),
        good: mg.good.slice(),
      });
      if (round >= MINIGAME_ROUNDS) {
        finishMinigame(nowVal);
        return;
      }
      mg.round = round + 1;
      mg.roundStartAt = nowVal;
      mg.taps = [null, null];
      const zone = minigameZoneFor(run, mg.round);
      mg.zoneStart = zone.start;
      mg.zoneEnd = zone.end;
      pushEvent({
        type: 'minigame-next',
        round: mg.round,
        rounds: MINIGAME_ROUNDS,
        zoneStart: mg.zoneStart,
        zoneEnd: mg.zoneEnd,
        roundStartAt: mg.roundStartAt,
        score: mg.score,
      });
    }

    function finishMinigame(nowMs) {
      if (!mg) return;
      void nowMs;
      const score = mg.score;
      const talent = mg.talent;
      const perfects = mg.perfects[0] + mg.perfects[1];
      const goods = mg.good[0] + mg.good[1];
      const hitRounds = perfects + goods;
      const coinsGain = score >= 30 ? 3 : score >= 20 ? 2 : score >= 10 ? 1 : 0;
      const moodGain = 4 + Math.floor(score / 6); // 4..10
      const hungerGain = perfects >= 5 ? 3 : 0;
      const growthGain = 2 + Math.floor(score / 10); // 2..5
      const bondGain = score >= 20 ? 1 : 0;
      const talentGain = score >= 28 ? 2 : score >= 12 ? 1 : 0;
      const at = { week: run.week, day: run.day };
      run.seq += 1;
      run.coins += coinsGain;
      const deltas = applyEffects({ mood: moodGain, hunger: hungerGain });
      run.pet.growth += growthGain;
      run.bond += bondGain;
      if (talentGain > 0) run.talents[talent] = Math.min(99, (run.talents[talent] | 0) + talentGain);
      mg = null;
      pushEvent({
        type: 'minigame-end',
        score,
        perfects,
        goods,
        hitRounds,
        rounds: MINIGAME_ROUNDS,
        coinsGain,
        moodGain,
        hungerGain,
        growthGain,
        bondGain,
        talent,
        talentName: TALENT_NAME[talent],
        talentGain,
        effects: deltas,
        coins: run.coins,
        bond: run.bond,
        growthTotal: run.pet.growth,
        stats: petStats(),
        talents: { ...run.talents },
        at,
        seq: run.seq,
        text: `「团子接接乐」拿到 ${score} 分，团子吃得饱饱、笑得圆圆的。`,
      });
      writeSave();
    }

    function handleMinigame(me, payload) {
      if (rejectIfNotPlaying(me)) return;
      const op = payload.op === 'tap' ? 'tap' : payload.op === 'start' ? 'start' : '';
      if (op === 'start') {
        if (mg) return reject(me, 'minigame-busy', '「团子接接乐」已经在玩啦，快看准时机点下去。');
        if (run.ap[0] <= 0 || run.ap[1] <= 0) return reject(me, 'no-ap', '「团子接接乐」需要两位家长各 1 点行动力，今天的不够啦。');
        if (run.minigameDay === minigameDayKey()) return reject(me, 'minigame-done', '今天已经一起玩过「团子接接乐」啦，明天再来吧。');
        run.ap[0] -= 1;
        run.ap[1] -= 1;
        run.minigameDay = minigameDayKey();
        startMinigame();
        return;
      }
      if (op === 'tap') {
        if (mg) tapMinigame(me);
        return;
      }
    }

    function handleContinue(me) {
      if (state !== 'weekSettle' || !run || !run.pendingSettle) return;
      const settledWeek = run.pendingSettle.week || 0;
      run.pendingSettle = null;
      run.ap = [AP_PER_DAY, AP_PER_DAY];
      run.sleepReady = [false, false];
      night = null;
      state = 'playing';
      pushEvent({ type: 'week-continue', week: settledWeek, by: me });
      // 新的一周第 1 天：门口来了一位新访客
      assignEventForToday(run);
      pushEvent({ type: 'event-new', event: eventViewFor(run), week: run.week, day: run.day });
      writeSave();
    }

    function handleBackToMenu(me) {
      if (state !== 'finished' || !run) return;
      state = 'menu';
      run = null;
      activeSlot = null;
      night = null;
      saveError = null;
      lastSaveAt = null;
      liveFinal = false;
      refreshSlots();
      pushEvent({ type: 'to-menu', by: me });
    }

    function input(slot, payload) {
      const me = slot === 0 || slot === 1 ? slot : -1;
      if (me < 0) return;
      if (!isPlainObject(payload)) return;
      const type = payload.type;
      if (typeof type !== 'string') return;

      if (state === 'menu') {
        if (type === 'save:new') {
          const target = parseSlot(payload.slot);
          if (target) applyNew(target);
          return;
        }
        if (type === 'save:load') {
          const target = parseSlot(payload.slot);
          if (!target) return;
          if (!storeOk) {
            pushEvent({ type: 'reject', by: me, code: 'no-store', text: '本地存档暂时不可用，读不了存档。' });
            return;
          }
          applyLoad(target);
          return;
        }
        if (type === 'save:delete') {
          const target = parseSlot(payload.slot);
          if (target) applyDelete(target);
          return;
        }
        return; // 菜单里其它输入一律忽略
      }

      // 非菜单状态：save:* 一律忽略（菜单状态隔离），只接受游戏内动作
      if (type === 'act') {
        handleAct(me, payload);
        return;
      }
      if (type === 'sleep') {
        handleSleep(me);
        return;
      }
      if (type === 'continue') {
        handleContinue(me);
        return;
      }
      if (type === 'back-to-menu') {
        handleBackToMenu(me);
        return;
      }
      // Season 2 新输入（旧客户端/旧测试不会发送）：访客事件 / 小窝商店 / 消耗品 / 团子接接乐
      if (type === 'event') {
        handleEventChoice(me, payload);
        return;
      }
      if (type === 'shop') {
        handleShop(me, payload);
        return;
      }
      if (type === 'use') {
        handleUse(me, payload);
        return;
      }
      if (type === 'minigame') {
        handleMinigame(me, payload);
        return;
      }
    }

    /* ---------------------------- tick / snapshot ---------------------------- */
    function tick(dtMs) {
      // 团子接接乐进行中：按服务器时钟结算超时回合（10Hz tick；确定性，不依赖真实计时器）
      if (state === 'playing' && mg) {
        const rawNow = Number(nowFn());
        const nowMs = Number.isFinite(rawNow) ? rawNow : Date.now();
        let guard = 0;
        while (mg && guard < MINIGAME_ROUNDS + 1) {
          if (mg.taps[0] && mg.taps[1]) {
            finalizeMinigameRound(nowMs);
            guard += 1;
            continue;
          }
          if (nowMs - mg.roundStartAt >= MINIGAME_ROUND_MS) {
            finalizeMinigameRound(mg.roundStartAt + MINIGAME_ROUND_MS);
            guard += 1;
            continue;
          }
          break;
        }
        return;
      }
      if (state !== 'sleeping' || !night) return;
      const dt = Number.isFinite(Number(dtMs)) ? clamp(Number(dtMs), 0, 5000) : 0;
      if (dt <= 0) return;
      night.leftMs -= dt;
      if (night.leftMs > 0) return;
      finishNight();
    }

    function buildSnapshot() {
      const save = saveView();
      const base = {
        game: GAME_ID,
        status: state,
        players: playersInfo(),
        catalog: CATALOG,
        save,
      };
      if (state === 'menu' || !run) {
        return {
          ...base,
          week: 0,
          day: 0,
          weekLabel: '',
          stage: 0,
          stageName: '',
          growth: 0,
          nextStage: null,
          pet: null,
          ap: [0, 0],
          sleepReady: [false, false],
          coins: 0,
          bond: 0,
          sleepLeftMs: 0,
          harmonyToday: 0,
          low: [],
          feed: [],
          last: null,
          memories: [],
          items: [],
          pendingSettle: null,
          final: null,
          canSleep: false,
          favorite: null,
          parentFavorites: [null, null],
          settledWeeks: 0,
          finished: false,
          // ---- Season 2 新增字段（菜单态：安全默认值 + 静态商店/图鉴文案） ----
          event: null,
          eventLog: [],
          personality: null,
          talents: defaultTalents(),
          upgrades: defaultUpgrades(),
          supplies: defaultSupplies(),
          decor: [],
          keepsakes: [],
          shop: SHOP_CATALOG,
          keepsakeCatalog: KEEPSAKES,
          endingCatalog: ENDING_CATALOG.map((e) => ({ ...e, unlocked: false })),
          minigame: null,
          minigameInfo: null,
          minigameRuns: 0,
          eventsSeen: 0,
        };
      }
      const low = STAT_IDS.filter((key) => run.pet[key] < LOW_STAT);
      const final = state === 'finished' ? getFinalResult() : null;
      const nextStage =
        run.pet.stage < STAGES.length
          ? { id: run.pet.stage + 1, name: STAGES[run.pet.stage].name, at: STAGES[run.pet.stage].min }
          : null;
      const mgTalent = minigameTalentNow();
      const mgDay = minigameDayKey();
      const mgPlayedToday = run.minigameDay === mgDay;
      return {
        ...base,
        week: run.week,
        day: run.day,
        weekLabel: `第 ${run.week} 周 · 第 ${run.day} 天`,
        stage: run.pet.stage,
        stageName: stageName(run.pet.stage),
        growth: run.pet.growth,
        nextStage,
        pet: {
          hunger: run.pet.hunger,
          clean: run.pet.clean,
          mood: run.pet.mood,
          energy: run.pet.energy,
          stage: run.pet.stage,
          stageName: stageName(run.pet.stage),
          growth: run.pet.growth,
        },
        ap: [run.ap[0], run.ap[1]],
        sleepReady: [run.sleepReady[0], run.sleepReady[1]],
        coins: run.coins,
        bond: run.bond,
        sleepLeftMs: state === 'sleeping' && night ? Math.max(0, Math.ceil(night.leftMs)) : 0,
        nightKind: state === 'sleeping' && night ? night.kind : null,
        harmonyToday: run.harmony.today,
        low,
        feed: run.feed.slice(-8).map((f) => ({ ...f, at: { ...f.at } })),
        last: run.feed.length ? cloneJson(run.feed[run.feed.length - 1]) : null,
        memories: run.memories.map((m) => ({ ...m })),
        items: [...run.items],
        pendingSettle: run.pendingSettle ? cloneJson(run.pendingSettle) : null,
        final: final ? cloneJson(final) : null,
        canSleep: run.ap[0] === 0 && run.ap[1] === 0,
        favorite: topAction(run.tastes.total, run.feed.length ? run.feed[run.feed.length - 1].action : run.tastes.lastByPlayer[1]),
        parentFavorites: [
          topAction(run.tastes.byPlayer[0], run.tastes.lastByPlayer[0]),
          topAction(run.tastes.byPlayer[1], run.tastes.lastByPlayer[1]),
        ],
        settledWeeks: run.settledWeeks,
        finished: !!run.finished,
        totalActions: sumCounts(run.tastes.total),
        totalHarmony: run.bond,
        // ---- Season 2 新增字段（只增不改；旧字段语义不变） ----
        event: eventViewFor(run),
        eventsSeen: run.eventsSeen,
        eventLog: run.eventLog.slice(-6).map((e) => ({ ...e, at: { ...e.at } })),
        personality: personalityFor(run),
        talents: { ...run.talents },
        upgrades: { ...run.upgrades },
        supplies: { ...run.supplies },
        decor: [...run.decor],
        keepsakes: run.keepsakes.map((id) => ({ id, label: KEEPSAKE_MAP[id] ? KEEPSAKE_MAP[id].label : id })),
        shop: SHOP_CATALOG,
        keepsakeCatalog: KEEPSAKES,
        endingCatalog: ENDING_CATALOG.map((e) => ({
          ...e,
          unlocked: state === 'finished' && !!run.ending && run.ending.ending === e.id,
        })),
        minigame: currentMinigameView(mg),
        minigameRuns: run.minigameRuns,
        minigameInfo: {
          rounds: MINIGAME_ROUNDS,
          roundMs: MINIGAME_ROUND_MS,
          zoneMs: MINIGAME_ZONE_MS,
          graceMs: MINIGAME_GOOD_GRACE_MS,
          apCost: MINIGAME_AP_COST,
          talent: mgTalent,
          talentName: TALENT_NAME[mgTalent],
          playedToday: mgPlayedToday,
          active: !!mg,
          available: state === 'playing' && !mg && !mgPlayedToday && run.ap[0] > 0 && run.ap[1] > 0,
        },
      };
    }

    function snapshot() {
      return buildSnapshot();
    }

    function events() {
      const out = eventQueue;
      eventQueue = [];
      return out;
    }

    function result() {
      if (state !== 'finished' || !run || !liveFinal) return null;
      const payload = getFinalResult();
      return { winner: null, reason: 'week-clear', stats: cloneJson(payload) || payload };
    }

    refreshSlots();

    return { input, tick, snapshot, events, result };
  },
};

/** 供测试 / 文档使用的阶段阈值。 */
export { STORE_SLOTS };
