// 团子小窝 DUMPLING HOME — 客户端渲染器（Canvas 2D 温馨小窝 + HTML HUD / 存档菜单）
// 契约：export default { id: 'dumpling-home', async create(ctx) } -> { onState, onEvent, onOver, destroy }
// 服务器权威：数值、行动力、合拍、过夜、周结算、存档与毕业结果都在 server/games/dumpling-home.js。
// 测试钩子：window.__dumplingHome（只读 getState/getSnapshot/getUi）；URL 带 ?test=1 时额外提供 .test 辅助方法，
// 所有辅助方法都只是通过 ctx.net.sendInput 发正常输入，服务端校验照常生效。
//
// E2E 常用钩子（稳定选择器）：
//   存档菜单（save-kit）：.save-slot[data-slot="1"] [data-save-action="new" | "continue" | "overwrite" | "delete"]
//                        确认删除：[data-save-action="confirm-delete"]；确认覆盖：[data-save-action="confirm-overwrite"]
//   动作栏：[data-dh="action-feed" | "action-bath" | "action-play" | "action-train" | "action-walk"]；睡觉：[data-dh="sleep"]
//   选择面板：[data-dh="sheet"]，选项 .dh-choice[data-dh-choice="riceball" | "soup" | "pudding" | "bubbles" | "shower" |
//            "milk" | "yarn" | "peekaboo" | "musicbox" | "cards" | "ball" | "park" | "sunset" | "festival"]；关闭：[data-dh="sheet-close"]
//   周结算层：[data-dh="week-overlay"]，继续：[data-dh="week-continue"]（1–3 周，房间保持 playing）
//   夜晚层：[data-dh="night"]（约 1.2s）；毕业纪念册（读档已毕业存档时）：[data-dh="epilogue"]，回菜单：[data-dh="finish-menu"]
//   第 4 周毕业走 App 结算层（#result-layer，stats.coop=true，title/summary/notes）。
//   ?test=1 时 window.__dumplingHome.test 额外提供：act/sleep/continueWeek/saveNew/saveLoad/saveDelete/backToMenu、
//   waitFor、autoPlayToday()、autoPlayDays(n)、continueAndWait()。autoPlay* 仍是被服务端校验的正常输入。
//   只读：getState() → { status, week, day, stage, stageName, pet, ap, coins, bond, growth, low, items, memories,
//                       pendingSettle, final, save:{status,activeSlot,savedAt,slots}, ui:{sheetOpen,weekOverlay,epilogue,
//                       saveMenu,savePill,canSleep,myAp,sceneMode,...}, feedCount, last }。
import { audio } from '../audio.js';
import { createSaveMenu } from '../save-kit.js';

const GAME_ID = 'dumpling-home';
const TAU = Math.PI * 2;
const P_COLORS = ['#ff5c8a', '#3ee6ff'];
const P_COLORS_SOFT = ['#ffd3e0', '#c9f8ff'];
const FONT_CN = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Heiti SC", sans-serif';
const FONT_DISPLAY = 'Bahnschrift, "Arial Narrow", "Segoe UI", "Microsoft YaHei UI", sans-serif';
const FONT_NUM = 'Bahnschrift, Consolas, "Courier New", monospace';

const ACTION_IDS = ['feed', 'bath', 'play', 'train', 'walk'];
const STAT_META = [
  { id: 'hunger', label: '饱食', icon: 'hunger', color: '#ff9f5a' },
  { id: 'clean', label: '清洁', icon: 'clean', color: '#58c8ee' },
  { id: 'mood', label: '心情', icon: 'mood', color: '#ff6f9c' },
  { id: 'energy', label: '体力', icon: 'energy', color: '#7bd88f' },
];
const ACTION_META = {
  feed: { label: '喂饭', color: '#ff9f5a' },
  bath: { label: '洗澡', color: '#58c8ee' },
  play: { label: '玩耍', color: '#ff6f9c' },
  train: { label: '训练', color: '#f2b33d' },
  walk: { label: '散步', color: '#6fcf97' },
  sleep: { label: '打烊睡觉', color: '#9b86ff' },
};
const WARN_LINES = {
  hunger: '团子肚子咕咕叫了，喂它吃点东西吧',
  clean: '团子身上沾了灰，洗个香香澡吧',
  mood: '团子有点蔫蔫的，陪它玩一会儿吧',
  energy: '团子累得直打哈欠，喂点热的或睡一觉吧',
};
const PET_LINES = [
  '咕噜……团子把下巴搁在你们手心上。',
  '团子眯起眼睛，发出一声软乎乎的「啾」。',
  '再摸一下，团子就要变成年糕啦。',
  '团子在你们手心里蹭了蹭，暖烘烘的。',
];
const IDLE_LINES = {
  normal: ['今天也要一起照顾我哦～', '团子刚刚学会了自己翻肚皮。', '小窝里飘着奶香味。', '你们来啦，团子等了好久。', '团子偷偷数了数，今天已经笑了五次。'],
  happy: ['和你们待在一起，团子软得像刚出锅的年糕。', '团子开心得想转圈圈！', '今天的团子，是草莓味的。'],
  hungry: ['肚子……有点空空的。', '团子的肚子在唱歌，咕噜咕噜。'],
  clean: ['团子觉得自己有点灰扑扑的。', '想泡一个香喷喷的泡泡澡……'],
  lowmood: ['团子今天有点没精神，可以陪我玩一会儿吗？', '团子把脸埋进了小毯子里。'],
  tired: ['团子打了个大大的哈欠。', '眼皮好重哦……不过还想再陪你们一会儿。'],
  eve: ['天快黑了，今天也辛苦啦。', '灯亮起来了，等你们一起说晚安。'],
};

/* ============================================================================
 * 内联 SVG 图标（不依赖外部资源，避免只用 emoji / 文字按钮）
 * ========================================================================== */
const svg = (body) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS = {
  feed: svg('<path d="M4 12h16c0 4.2-3.2 7-8 7s-8-2.8-8-7Z" fill="currentColor" fill-opacity=".18"/><path d="M7.4 9.2c0-1.2 1.2-1.4 1.2-2.7M12 8.4c0-1.3 1.3-1.5 1.3-2.8M16.6 9.2c0-1.2 1.2-1.4 1.2-2.7"/><path d="M9.2 12.2c.7 1.8 1.6 2.7 2.8 2.7s2.1-.9 2.8-2.7" stroke-opacity=".55"/>'),
  bath: svg('<path d="M4 13.2h16v2.1a4.1 4.1 0 0 1-4.1 4.1H8.1A4.1 4.1 0 0 1 4 15.3v-2.1Z" fill="currentColor" fill-opacity=".18"/><path d="M4 13.2h16M6.2 11.2l1.2-4.1a2 2 0 0 1 1.9-1.4h5.4a2 2 0 0 1 1.9 1.4l1.2 4.1"/><circle cx="8.3" cy="5.7" r="1.5"/><circle cx="12.3" cy="4.4" r="1.1"/><circle cx="15.8" cy="5.8" r="1.7"/>'),
  play: svg('<circle cx="11.4" cy="13.2" r="6.1" fill="currentColor" fill-opacity=".17"/><path d="M6.1 9.9c3.6 1 6.9 3.4 8.5 6.9M8.7 7.1c3.2 2 6.2 5.3 7.5 9.8M14.7 7.5c-1.6 3.2-3.8 5.9-7.5 8.6"/><path d="M17.3 17.1c1.6 1.1 2.6 2.5 2.6 4"/>'),
  train: svg('<rect x="3.8" y="4.8" width="16.4" height="16.4" rx="3.4" fill="currentColor" fill-opacity=".15"/><path d="M12 7.9l1.3 2.7 3 .4-2.2 2.1.5 3-2.6-1.4-2.6 1.4.5-3-2.2-2.1 3-.4L12 7.9Z" fill="currentColor" fill-opacity=".5"/>'),
  walk: svg('<path d="M4.3 19.7c3.5-.6 5.7-2.7 6.9-5.3 1-2.2 2.5-4.2 5.3-5.6" stroke-width="1.7" stroke-dasharray="1 3.1"/><ellipse cx="9" cy="13.3" rx="1.9" ry="2.8" transform="rotate(-18 9 13.3)" fill="currentColor" fill-opacity=".38"/><ellipse cx="15.5" cy="9" rx="1.9" ry="2.8" transform="rotate(22 15.5 9)" fill="currentColor" fill-opacity=".38"/><circle cx="7.9" cy="17" r=".95" fill="currentColor"/><circle cx="14.6" cy="12.8" r=".95" fill="currentColor"/>'),
  sleep: svg('<path d="M19.3 14.7A8.1 8.1 0 0 1 9.3 4.7a8.1 8.1 0 1 0 10 10Z" fill="currentColor" fill-opacity=".22"/><path d="M19.3 14.7A8.1 8.1 0 0 1 9.3 4.7a8.1 8.1 0 1 0 10 10Z"/><path d="M17.4 5l.6 1.3 1.4.2-1 .9.2 1.4-1.2-.7-1.3.7.3-1.4-1-.9 1.4-.2.6-1.3Z" fill="currentColor" stroke="none"/>'),
  hunger: svg('<path d="M4 12h16c0 4.2-3.2 7-8 7s-8-2.8-8-7Z" fill="currentColor" fill-opacity=".2"/><path d="M4 12h16c0 4.2-3.2 7-8 7s-8-2.8-8-7Z"/><path d="M8 9.1c0-1.2 1.2-1.4 1.2-2.7M12.4 8.3c0-1.3 1.3-1.5 1.3-2.8M16.2 9.1c0-1.2 1.2-1.4 1.2-2.7"/>'),
  clean: svg('<path d="M12 3.6c3 3.6 5.2 6.2 5.2 9.4a5.2 5.2 0 0 1-10.4 0c0-3.2 2.2-5.8 5.2-9.4Z" fill="currentColor" fill-opacity=".22"/><path d="M12 3.6c3 3.6 5.2 6.2 5.2 9.4a5.2 5.2 0 0 1-10.4 0c0-3.2 2.2-5.8 5.2-9.4Z"/><path d="M9.6 13.3c.2 1.3 1 2.1 2.2 2.3" stroke-opacity=".6"/>'),
  mood: svg('<path d="M12 20s-7.4-4.3-7.4-9.6A4.2 4.2 0 0 1 12 7.7a4.2 4.2 0 0 1 7.4 2.7C19.4 15.7 12 20 12 20Z" fill="currentColor" fill-opacity=".22"/><path d="M12 20s-7.4-4.3-7.4-9.6A4.2 4.2 0 0 1 12 7.7a4.2 4.2 0 0 1 7.4 2.7C19.4 15.7 12 20 12 20Z"/>'),
  energy: svg('<path d="M13.4 3.2 5.8 13.6h5l-1 7.2 7.8-10.6h-5l.8-7Z" fill="currentColor" fill-opacity=".24"/><path d="M13.4 3.2 5.8 13.6h5l-1 7.2 7.8-10.6h-5l.8-7Z"/>'),
  coin: svg('<circle cx="12" cy="12" r="8" fill="currentColor" fill-opacity=".22"/><circle cx="12" cy="12" r="8"/><path d="M12 8l1.1 2.3 2.5.3-1.8 1.8.4 2.5L12 13.7 9.8 14.9l.4-2.5-1.8-1.8 2.5-.3L12 8Z" fill="currentColor" stroke="none"/>'),
  bond: svg('<path d="M8.6 18.4S3 15.2 3 11.2A3.2 3.2 0 0 1 8.6 9a3.2 3.2 0 0 1 5.6 2.2c0 4-5.6 7.2-5.6 7.2Z" fill="currentColor" fill-opacity=".22"/><path d="M16.4 16.6c2.6-.8 4.6-2.8 4.6-5.2a2.8 2.8 0 0 0-5-1.8" />'),
  harmony: svg('<circle cx="8.8" cy="12" r="5.1" fill="currentColor" fill-opacity=".14"/><circle cx="15.2" cy="12" r="5.1" fill="currentColor" fill-opacity=".14"/><circle cx="8.8" cy="12" r="5.1"/><circle cx="15.2" cy="12" r="5.1"/>'),
  star: svg('<path d="M12 3.4l2.5 5.4 5.9.7-4.4 4.1 1.2 5.9L12 16.6 6.8 19.5 8 13.6 3.6 9.5l5.9-.7L12 3.4Z" fill="currentColor" fill-opacity=".35"/><path d="M12 3.4l2.5 5.4 5.9.7-4.4 4.1 1.2 5.9L12 16.6 6.8 19.5 8 13.6 3.6 9.5l5.9-.7L12 3.4Z"/>'),
  warn: svg('<path d="M12 4 3.4 19.2h17.2L12 4Z" fill="currentColor" fill-opacity=".2"/><path d="M12 4 3.4 19.2h17.2L12 4ZM12 9.6v4.4M12 16.7v.2"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  lock: svg('<rect x="5.6" y="10.4" width="12.8" height="9.4" rx="2.6" fill="currentColor" fill-opacity=".16"/><rect x="5.6" y="10.4" width="12.8" height="9.4" rx="2.6"/><path d="M8.6 10.4V8a3.4 3.4 0 0 1 6.8 0v2.4"/>'),
  heart: svg('<path d="M12 20s-7.4-4.3-7.4-9.6A4.2 4.2 0 0 1 12 7.7a4.2 4.2 0 0 1 7.4 2.7C19.4 15.7 12 20 12 20Z" fill="currentColor"/>'),
  spark: svg('<path d="M12 3.6c.8 4.6 3.2 7 7.8 7.8-4.6.8-7 3.2-7.8 7.8-.8-4.6-3.2-7-7.8-7.8 4.6-.8 7-3.2 7.8-7.8Z" fill="currentColor"/>'),
  arrow: svg('<path d="M4.5 12h14M13 6.2l5.8 5.8-5.8 5.8"/>'),
  dumpling: svg('<path d="M4.2 14.2c0-4 3.4-7.2 7.8-7.2s7.8 3.2 7.8 7.2c0 2.7-3.5 4.4-7.8 4.4s-7.8-1.7-7.8-4.4Z" fill="currentColor" fill-opacity=".2"/><path d="M4.2 14.2c0-4 3.4-7.2 7.8-7.2s7.8 3.2 7.8 7.2c0 2.7-3.5 4.4-7.8 4.4s-7.8-1.7-7.8-4.4Z"/><path d="M12 7c-.4-1.6.6-2.6 2-3-.2 1.4-.2 2.3-2 3Z" fill="currentColor" stroke="none"/><path d="M9.4 13.6v.1M14.6 13.6v.1" stroke-width="2.6"/>'),
};

/** 选项小插画（28×28，固定配色；与选项 id 对应，未知 id 自动退回动作图标）。 */
const miniSvg = (body) => `<svg viewBox="0 0 28 28" aria-hidden="true">${body}</svg>`;
const CHOICE_ICONS = {
  riceball: miniSvg('<path d="M14 4.4 23 20.2a1.5 1.5 0 0 1-1.3 2.2H6.3A1.5 1.5 0 0 1 5 20.2L14 4.4Z" fill="#fffaf1" stroke="#c98a5a" stroke-width="1.6" stroke-linejoin="round"/><path d="M10.2 22.4h7.6v-5.2a1.7 1.7 0 0 0-1.7-1.7h-4.2a1.7 1.7 0 0 0-1.7 1.7v5.2Z" fill="#41523c"/><path d="M12 8.4c.7.9 1.3.9 2 0" stroke="#e8b48d" stroke-width="1.5" stroke-linecap="round"/>'),
  soup: miniSvg('<path d="M5 12h18c0 5.8-4 9.2-9 9.2S5 17.8 5 12Z" fill="#ffb15c" stroke="#b86b3d" stroke-width="1.6" stroke-linejoin="round"/><path d="M7.6 12c.3-1.6 2-2.6 6.4-2.6s6.1 1 6.4 2.6" fill="#ffd28a" stroke="#b86b3d" stroke-width="1.6"/><path d="M11 6.6c0-1.4 1.6-1.6 1.6-3.2M16.4 6.6c0-1.4 1.6-1.6 1.6-3.2" stroke="#c98a5a" stroke-width="1.5" stroke-linecap="round"/>'),
  pudding: miniSvg('<path d="M6.6 21.4h14.8l-1.8-8.2a2.2 2.2 0 0 0-2.2-1.7h-6.8a2.2 2.2 0 0 0-2.2 1.7l-1.8 8.2Z" fill="#ffe08a" stroke="#c98a5a" stroke-width="1.6" stroke-linejoin="round"/><path d="M8.2 12.2c2.2-2.8 9.4-2.8 11.6 0" fill="#ffb38a" stroke="#c98a5a" stroke-width="1.6"/><path d="M14 5.2l.8 1.7 1.9.2-1.4 1.3.4 1.9-1.7-.9-1.7.9.4-1.9-1.4-1.3 1.9-.2L14 5.2Z" fill="#ffd166"/>'),
  bubbles: miniSvg('<circle cx="11" cy="16" r="6" fill="#c9f4ff" fill-opacity=".8" stroke="#58c8ee" stroke-width="1.5"/><circle cx="19.4" cy="10.6" r="4" fill="#e5fbff" stroke="#58c8ee" stroke-width="1.5"/><circle cx="20.2" cy="19.6" r="2.6" fill="#d6f8ff" stroke="#58c8ee" stroke-width="1.4"/><circle cx="9.2" cy="13.8" r="1.5" fill="#fff"/><circle cx="18.2" cy="9.2" r="1" fill="#fff"/>'),
  shower: miniSvg('<path d="M9 6h10a3 3 0 0 1 3 3v1.6H6V9a3 3 0 0 1 3-3Z" fill="#c9f4ff" stroke="#4fb6dc" stroke-width="1.6"/><path d="M8.4 12.6v1.6M12.4 12.6v1.6M16.4 12.6v1.6M20.4 12.6v1.6" stroke="#4fb6dc" stroke-width="1.7" stroke-linecap="round" stroke-dasharray="1 2.6"/><path d="M9 22.8c1.6-1.4 2.6-3 3.2-5M15 22.8c1.6-1.4 2.6-3 3.2-5" stroke="#7fd4f0" stroke-width="1.7" stroke-linecap="round"/>'),
  milk: miniSvg('<path d="M8.2 8.4h11.6l1.2 14a1.6 1.6 0 0 1-1.6 1.8H8.6A1.6 1.6 0 0 1 7 22.4l1.2-14Z" fill="#ffe9f1" stroke="#e18aa7" stroke-width="1.6" stroke-linejoin="round"/><path d="M9 8.4V5.2h10v3.2" fill="#ffd3e0" stroke="#e18aa7" stroke-width="1.6"/><circle cx="14" cy="15.8" r="3.2" fill="#ffb3c8"/><circle cx="14" cy="15.8" r="1.2" fill="#fff3f7"/>'),
  yarn: miniSvg('<circle cx="14" cy="15" r="8.2" fill="#ffb3c8" stroke="#e06a8f" stroke-width="1.6"/><path d="M7.4 11.2c4.2 1.4 8.2 4.2 10 8.6M10 7.2c3.6 2.4 7 6.6 8.4 12M18.2 8.4c-1.8 3.8-4.6 7-9 10.2" stroke="#e06a8f" stroke-width="1.6" fill="none" stroke-linecap="round"/><path d="M20 21c2.2 1 3 2.6 2.6 4.6" stroke="#e06a8f" stroke-width="1.6" fill="none" stroke-linecap="round"/>'),
  peekaboo: miniSvg('<path d="M4.6 5.6h18.8v16.8H4.6z" fill="#fff3e0" stroke="#c98a5a" stroke-width="1.6" stroke-linejoin="round"/><path d="M14 5.6v16.8" stroke="#c98a5a" stroke-width="1.6"/><path d="M16 12.4c1.6-2 3.4-2 5 0M16 16.6c1.6 2 3.4 2 5 0" stroke="#6b4633" stroke-width="1.7" fill="none" stroke-linecap="round"/><circle cx="10.2" cy="13.4" r="2.2" fill="#ffb38a"/><circle cx="10.8" cy="12.8" r=".8" fill="#fff"/>'),
  musicbox: miniSvg('<rect x="5" y="14" width="18" height="9.6" rx="2.4" fill="#ffd28a" stroke="#b86b3d" stroke-width="1.6"/><path d="M5 17.2h18" stroke="#b86b3d" stroke-width="1.4"/><circle cx="9.4" cy="20.4" r="1.2" fill="#b86b3d"/><path d="M13 14V6.4l6-1.4v7.6" fill="none" stroke="#b86b3d" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="11.4" cy="14.2" r="1.6" fill="#b86b3d"/><circle cx="17.4" cy="12.8" r="1.6" fill="#b86b3d"/>'),
  cards: miniSvg('<rect x="6" y="4.4" width="16" height="19.2" rx="2.6" fill="#fffaf1" stroke="#c98a5a" stroke-width="1.6"/><path d="M9.6 9h8.8M9.6 12.4h8.8" stroke="#e2b48e" stroke-width="1.6" stroke-linecap="round"/><path d="M14 15.2l1 2.1 2.3.3-1.7 1.6.4 2.3-2-1.1-2 1.1.4-2.3-1.7-1.6 2.3-.3 1-2.1Z" fill="#ffd166" stroke="#c98a5a" stroke-width="1.1"/>'),
  ball: miniSvg('<circle cx="14" cy="14" r="9" fill="#fffaf1" stroke="#c98a5a" stroke-width="1.6"/><path d="M5.4 11.6c5 1.2 9.2 4.6 11 9.4M7.4 7.2c4.2 2 7.8 5.6 9.8 10.8M20 7.6c-4.8 2.4-8.8 6.6-11.2 12.8" fill="none" stroke="#3ee6ff" stroke-width="2" stroke-linecap="round"/><path d="M14 8.2v11.6" stroke="#ff5c8a" stroke-width="1.8" stroke-linecap="round"/>'),
  park: miniSvg('<path d="M17.2 8.6c3 0 5.6 2 5.6 5.2 0 2.2-1.4 3.8-3.4 4.6H14c-2.2-.8-3.6-2.6-3.6-4.8 0-3.2 2.8-5 6.8-5Z" fill="#8fe3b0" stroke="#4c9d75" stroke-width="1.6"/><path d="M17 18.4v7.4M13.4 7.4c1-2 2.6-3 4.8-3.4" fill="none" stroke="#4c9d75" stroke-width="1.6" stroke-linecap="round"/><path d="M3 24.6h22" stroke="#c98a5a" stroke-width="1.6" stroke-linecap="round"/>'),
  sunset: miniSvg('<circle cx="14" cy="13" r="6.6" fill="#ffd166" stroke="#e4a13f" stroke-width="1.5"/><path d="M2.6 20.2h22.8M5 23.4c2.4-1.6 4.8-1.6 7.2 0s4.8 1.6 7.2 0 4.8-1.6 7.2 0" fill="none" stroke="#ff8a6b" stroke-width="1.8" stroke-linecap="round"/><path d="M8 9.2l1.4-2.6M19 9.2l-1.4-2.6M14 5.6V3.4" stroke="#e4a13f" stroke-width="1.6" stroke-linecap="round"/>'),
  festival: miniSvg('<path d="M14 3.4v2.4" stroke="#c98a5a" stroke-width="1.6"/><rect x="9.6" y="5.8" width="8.8" height="2.4" rx="1.2" fill="#ffd166"/><path d="M9 9c0 5 1.8 8.6 5 8.6S19 14 19 9H9Z" fill="#ff8a6b" stroke="#c25a42" stroke-width="1.6"/><path d="M14 17.6v5M11.4 22.6h5.2" stroke="#c98a5a" stroke-width="1.8" stroke-linecap="round"/><path d="M9.8 11.2h8.4M10.2 14.4h7.6" stroke="#ffd166" stroke-width="1.4"/>'),
};

/* ============================================================================
 * 场景调色板（按时间/状态平滑过渡）与成长比例
 * ========================================================================== */
const PALETTES = {
  day: {
    wallA: '#ffe9d2', wallB: '#ffd6b5', floorA: '#eec091', floorB: '#d99c69', skyA: '#8fd2ff', skyB: '#e6f6ff',
    curtain: '#ffd2b3', curtainShade: '#f2b28e', frame: '#c98a5a', rugA: '#ffc9a8', rugB: '#ff9f87', shelf: '#d8a06e',
    sun: 1, moon: 0, stars: 0, glow: 0.10, dark: 0, firefly: 0, pattern: 0.5, beam: 0.22, lamp: 0,
  },
  dusk: {
    wallA: '#ffd9bb', wallB: '#f0b992', floorA: '#d9a177', floorB: '#b57e57', skyA: '#ff9a7c', skyB: '#ffd28c',
    curtain: '#f6bfa0', curtainShade: '#d99f7c', frame: '#a86b45', rugA: '#f6b798', rugB: '#ee8b74', shelf: '#c0895c',
    sun: 0.7, moon: 0.12, stars: 0.3, glow: 0.5, dark: 0.14, firefly: 0.35, pattern: 0.4, beam: 0.16, lamp: 0.7,
  },
  night: {
    wallA: '#4c3c69', wallB: '#332948', floorA: '#4b3853', floorB: '#33243c', skyA: '#10183c', skyB: '#2a3168',
    curtain: '#70527f', curtainShade: '#523b63', frame: '#9a7867', rugA: '#664b7c', rugB: '#4c3968', shelf: '#5b4560',
    sun: 0, moon: 1, stars: 1, glow: 0.95, dark: 0.52, firefly: 1, pattern: 0.2, beam: 0.14, lamp: 1,
  },
  sleep: {
    wallA: '#2f2749', wallB: '#201a36', floorA: '#2e2238', floorB: '#1d1528', skyA: '#0c1232', skyB: '#1b2152',
    curtain: '#473561', curtainShade: '#33264c', frame: '#6a544c', rugA: '#453459', rugB: '#332647', shelf: '#382c48',
    sun: 0, moon: 1, stars: 1.08, glow: 0.3, dark: 0.72, firefly: 0.7, pattern: 0.12, beam: 0.1, lamp: 0.35,
  },
  grad: {
    wallA: '#403368', wallB: '#2a2148', floorA: '#3f2e51', floorB: '#2a1e3b', skyA: '#0e163e', skyB: '#2c2f70',
    curtain: '#7b5b9b', curtainShade: '#573f78', frame: '#b08966', rugA: '#805598', rugB: '#4f3a74', shelf: '#4b3a5e',
    sun: 0, moon: 1, stars: 1.15, glow: 1, dark: 0.4, firefly: 0.9, pattern: 0.25, beam: 0.14, lamp: 1,
  },
};
const STAGE_SCALE = [0, 0.86, 0.94, 1.0, 1.07];

/* ============================================================================
 * 小工具
 * ========================================================================== */
function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}
function easeOutCubic(t) {
  return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
}
function easeInOut(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}
function rand(a, b) {
  if (b === undefined) return Math.random() * a;
  return a + Math.random() * (b - a);
}
function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}
function hexToRgb(hex) {
  const s = String(hex || '').replace('#', '');
  if (s.length === 3) {
    return [parseInt(s[0] + s[0], 16), parseInt(s[1] + s[1], 16), parseInt(s[2] + s[2], 16)];
  }
  const n = parseInt(s.slice(0, 6), 16);
  if (!Number.isFinite(n)) return [120, 90, 70];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}
function mixHex(a, b, t) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const k = clamp(t, 0, 1);
  const c = ca.map((v, i) => Math.round(lerp(v, cb[i], k)));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
function mixPalette(a, b, t) {
  const out = {};
  for (const key of Object.keys(a)) {
    const va = a[key];
    const vb = b[key];
    if (typeof va === 'string' && typeof vb === 'string' && va[0] === '#' && vb[0] === '#') out[key] = mixHex(va, vb, t);
    else if (typeof va === 'number' && typeof vb === 'number') out[key] = va + (vb - va) * t;
    else out[key] = t < 0.5 ? va : vb;
  }
  return out;
}
function seeded(i) {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
function roundRect(g, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  g.beginPath();
  g.moveTo(x + rad, y);
  g.arcTo(x + w, y, x + w, y + h, rad);
  g.arcTo(x + w, y + h, x, y + h, rad);
  g.arcTo(x, y + h, x, y, rad);
  g.arcTo(x, y, x + w, y, rad);
  g.closePath();
}
function starPath(g, cx, cy, r, inner = 0.45, points = 5, rot = -Math.PI / 2) {
  g.beginPath();
  for (let i = 0; i < points * 2; i += 1) {
    const rad = i % 2 === 0 ? r : r * inner;
    const a = rot + (i * Math.PI) / points;
    const x = cx + Math.cos(a) * rad;
    const y = cy + Math.sin(a) * rad;
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.closePath();
}
function heartPath(g, cx, cy, s) {
  g.beginPath();
  g.moveTo(cx, cy + s * 0.92);
  g.bezierCurveTo(cx - s * 1.42, cy - s * 0.1, cx - s * 0.56, cy - s * 1.02, cx, cy - s * 0.34);
  g.bezierCurveTo(cx + s * 0.56, cy - s * 1.02, cx + s * 1.42, cy - s * 0.1, cx, cy + s * 0.92);
  g.closePath();
}
function leafPath(g, cx, cy, len, wid, rot) {
  g.save();
  g.translate(cx, cy);
  g.rotate(rot);
  g.beginPath();
  g.moveTo(-len, 0);
  g.bezierCurveTo(-len * 0.4, -wid, len * 0.6, -wid, len, 0);
  g.bezierCurveTo(len * 0.6, wid * 0.8, -len * 0.4, wid * 0.8, -len, 0);
  g.closePath();
  g.restore();
}
function petBodyPath(g, r) {
  g.beginPath();
  g.moveTo(0, r * 1.02);
  g.bezierCurveTo(r * 0.82, r * 1.02, r * 1.12, r * 0.55, r * 1.06, r * 0.05);
  g.bezierCurveTo(r * 1.0, -r * 0.55, r * 0.62, -r * 0.95, 0, -r * 0.95);
  g.bezierCurveTo(-r * 0.62, -r * 0.95, -r * 1.0, -r * 0.55, -r * 1.06, -r * 0.05);
  g.bezierCurveTo(-r * 1.12, r * 0.55, -r * 0.82, r * 1.02, 0, r * 1.02);
  g.closePath();
}
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
function fmtWeekDay(week, day, finished) {
  if (finished) return '第 4 周 · 毕业啦';
  return `第 ${week} 周 · 第 ${day} 天`;
}

/* ============================================================================
 * 场景状态（fx）：绘制需要的一切
 * ========================================================================== */
function createSceneState() {
  return {
    w: 0, h: 0, dpr: 1, layout: null,
    time: 0, mode: 'night',
    palette: { ...PALETTES.night }, palFrom: { ...PALETTES.night }, palTo: { ...PALETTES.night }, palT: 1,
    particles: [], anim: null, snap: null, mySlot: 0, names: ['玩家一号', '玩家二号'],
    look: { x: 0, y: 0 }, targetLook: { x: 0, y: 0 }, pointerAt: -99,
    blinkStart: -9, nextBlink: 2.2,
    petSquish: 0, pettingUntil: -9, happyUntil: -9,
    stageBurstUntil: -9, stageBurstNew: false,
    grad: false, gradBurstAt: 0,
    ambientAcc: 0, heartAcc: 0,
    lastPetDownAt: -9,
    moonSeed: 7,
    exprCache: 'normal',
  };
}

/* ============================================================================
 * 粒子
 * ========================================================================== */
function spawn(fx, p) {
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
  const base = { x: p.x, y: p.y, vx: 0, vy: 0, g: 0, life: 1, max: 1, size: 8, color: '#ffd166', rot: 0, vr: 0, sway: 0, swayFreq: 2, phase: Math.random() * TAU, text: '', alpha: 1, type: 'star' };
  const item = { ...base, ...p };
  item.max = item.life;
  fx.particles.push(item);
  if (fx.particles.length > 190) fx.particles.splice(0, fx.particles.length - 170);
}

function spawnHearts(fx, x, y, n = 5, spread = 46, color) {
  for (let i = 0; i < n; i += 1) {
    spawn(fx, {
      type: 'heart', x: x + rand(-spread * 0.5, spread * 0.5), y: y + rand(-8, 12),
      vx: rand(-18, 18), vy: rand(-60, -32), g: 6, life: rand(0.9, 1.5), size: rand(7, 12),
      color: color || pick(['#ff7d9d', '#ff9fb8', '#ff5c8a', '#ffb38a']), sway: rand(8, 18), swayFreq: rand(2, 4),
    });
  }
}

function spawnStars(fx, x, y, n = 6, spread = 70, color) {
  for (let i = 0; i < n; i += 1) {
    const a = rand(0, TAU);
    const sp = rand(30, 110);
    spawn(fx, {
      type: 'star', x: x + rand(-spread * 0.3, spread * 0.3), y: y + rand(-spread * 0.3, spread * 0.3),
      vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 20, g: 30, life: rand(0.7, 1.25), size: rand(5, 11),
      color: color || pick(['#ffd166', '#fff3c4', '#ffc2d4', '#a8f0c6']), rot: rand(0, TAU), vr: rand(-4, 4),
    });
  }
}

function spawnBubbles(fx, x, y, n = 5, spread = 60, color = '#bfefff') {
  for (let i = 0; i < n; i += 1) {
    spawn(fx, {
      type: 'bubble', x: x + rand(-spread, spread), y: y + rand(-spread * 0.35, spread * 0.4),
      vx: rand(-14, 14), vy: rand(-52, -24), life: rand(1.1, 2.2), size: rand(5, 14),
      color, sway: rand(6, 16), swayFreq: rand(1.6, 3),
    });
  }
}

function spawnCrumbs(fx, x, y, n = 6, color = '#f4d3a5') {
  for (let i = 0; i < n; i += 1) {
    spawn(fx, {
      type: 'dot', x: x + rand(-14, 14), y: y + rand(-8, 8), vx: rand(-60, 60), vy: rand(-100, -30), g: 260,
      life: rand(0.45, 0.8), size: rand(2, 4.2), color,
    });
  }
}

function spawnCoins(fx, x, y, n = 4) {
  for (let i = 0; i < n; i += 1) {
    spawn(fx, {
      type: 'coin', x: x + rand(-20, 20), y: y + rand(-10, 10), vx: rand(-40, 40), vy: rand(-120, -70), g: 150,
      life: rand(0.9, 1.4), size: rand(6, 9), color: '#ffd166', rot: rand(0, TAU), vr: rand(-6, 6), sway: 6, swayFreq: 5,
    });
  }
}

function spawnLeaves(fx, x, y, n = 5) {
  for (let i = 0; i < n; i += 1) {
    spawn(fx, {
      type: 'leaf', x: x + rand(-70, 70), y: y + rand(-20, 40), vx: rand(-46, 46), vy: rand(-30, 18), g: 14,
      life: rand(1.2, 2.1), size: rand(5, 9), color: pick(['#8fe3b0', '#b6e88f', '#ffcf8a', '#ffb38a']),
      rot: rand(0, TAU), vr: rand(-3, 3), sway: 26, swayFreq: rand(1.4, 2.6),
    });
  }
}

function spawnNotes(fx, x, y, n = 5) {
  for (let i = 0; i < n; i += 1) {
    spawn(fx, {
      type: 'note', x: x + rand(-40, 40), y: y + rand(-20, 20), vx: rand(-22, 22), vy: rand(-62, -34),
      life: rand(1.2, 2.2), size: rand(9, 13), color: pick(['#ffd166', '#ff9f5a', '#9b86ff', '#ff7d9d']),
      sway: 16, swayFreq: rand(2, 3.4),
    });
  }
}

function spawnFireflies(fx, n = 1) {
  const L = fx.layout;
  if (!L) return;
  for (let i = 0; i < n; i += 1) {
    spawn(fx, {
      type: 'firefly', x: rand(L.w * 0.14, L.w * 0.9), y: rand(L.h * 0.3, L.floorY + (L.h - L.floorY) * 0.6),
      vx: rand(-12, 12), vy: rand(-10, 6), life: rand(3.4, 6.5), size: rand(2, 4), color: '#ffe7a0',
      sway: rand(16, 36), swayFreq: rand(0.7, 1.5),
    });
  }
}

function spawnDust(fx, n = 1) {
  const L = fx.layout;
  if (!L) return;
  for (let i = 0; i < n; i += 1) {
    spawn(fx, {
      type: 'dust', x: rand(L.win.x, L.win.x + L.win.w * 1.4), y: rand(L.win.y + L.win.h * 0.3, L.floorY + 30),
      vx: rand(-8, 12), vy: rand(-12, -2), life: rand(2.6, 4.6), size: rand(1.4, 3), color: '#fff6d8',
      sway: rand(8, 20), swayFreq: rand(0.8, 1.6),
    });
  }
}

function spawnConfetti(fx, n = 14) {
  const L = fx.layout;
  if (!L) return;
  const colors = ['#ff5c8a', '#3ee6ff', '#ffd166', '#8fe3b0', '#ffb38a', '#b07cff', '#fff4e6'];
  for (let i = 0; i < n; i += 1) {
    spawn(fx, {
      type: 'confetti', x: rand(0, L.w), y: rand(-40, L.h * 0.22), vx: rand(-30, 30), vy: rand(34, 96), g: 24,
      life: rand(2.4, 4.4), size: rand(4, 8), color: pick(colors), rot: rand(0, TAU), vr: rand(-6, 6),
      sway: rand(14, 36), swayFreq: rand(1.6, 3),
    });
  }
}

function spawnFirework(fx, x, y, color) {
  const colors = color ? [color] : ['#ffd166', '#ff9f5a', '#ff7d9d', '#9b86ff', '#8fe3b0', '#3ee6ff'];
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * TAU + rand(-0.15, 0.15);
    const sp = rand(70, 170);
    spawn(fx, {
      type: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, g: 90, life: rand(0.7, 1.3),
      size: rand(4, 9), color: pick(colors), rot: rand(0, TAU), vr: rand(-5, 5), sway: 0,
    });
  }
  spawn(fx, { type: 'ring', x, y, life: 0.55, size: 12, color: colors[0] });
}

function spawnTag(fx, x, y, text, color) {
  spawn(fx, { type: 'tag', x, y, vy: -26, life: 1.9, size: 13, color, text });
}

function spawnFloatText(fx, x, y, text, color, size = 17) {
  spawn(fx, { type: 'text', x, y, vy: -38, life: 1.35, size, color, text });
}

/* ============================================================================
 * 调色板切换 & 场景尺寸
 * ========================================================================== */
function setSceneMode(fx, mode) {
  const target = PALETTES[mode] ? mode : 'night';
  // 快照每 100ms 来一次：已经在目标模式（或正在过渡到目标模式）时不要重置过渡，
  // 否则 palette 会被反复拉回起点、永远停在前一个模式。
  if (fx.mode === target) return;
  fx.mode = target;
  fx.palFrom = { ...fx.palette };
  fx.palTo = { ...PALETTES[target] };
  fx.palT = 0;
}

function resizeScene(fx, canvas, wrap) {
  const rect = wrap.getBoundingClientRect();
  const w = Math.max(120, Math.round(rect.width));
  const h = Math.max(120, Math.round(rect.height));
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  fx.w = w;
  fx.h = h;
  fx.dpr = dpr;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  fx.layout = computeLayout(w, h);
  if (fx.snap) { /* 布局变了，下一次绘制自然生效 */ }
}

function computeLayout(w, h) {
  const floorY = Math.round(h * 0.66);
  const baseR = clamp(Math.min(w * 0.17, h * 0.2), 32, 128);
  const petX = w * 0.5;
  const petBase = floorY + baseR * 0.36;
  const petY = petBase - baseR * 1.02;
  const winW = clamp(w * 0.25, 92, 290);
  const winH = winW * 0.78;
  const winX = clamp(w * 0.06, 12, 90);
  const winY = clamp(h * 0.075, 12, 64);
  const shelfW = clamp(w * 0.2, 78, 230);
  const shelfX = w - shelfW - clamp(w * 0.045, 14, 56);
  const shelfY = clamp(floorY * 0.42, 84, 154);
  return {
    w, h, floorY, baseR, petX, petY, petBase,
    win: { x: winX, y: winY, w: winW, h: winH },
    shelf: { x: shelfX, y: shelfY, w: shelfW },
  };
}

function petRadius(fx) {
  const L = fx.layout;
  if (!L) return 40;
  const stage = clamp(Number(fx.snap?.stage) || 1, 1, 4);
  return L.baseR * STAGE_SCALE[stage];
}

/* ============================================================================
 * 场景绘制：墙 / 窗 / 挂饰 / 地板 / 家具
 * ========================================================================== */
function drawWall(g, fx) {
  const L = fx.layout;
  const P = fx.palette;
  const t = fx.time;
  const s = fx.snap || {};
  const grad = g.createLinearGradient(0, 0, 0, L.floorY);
  grad.addColorStop(0, P.wallA);
  grad.addColorStop(1, P.wallB);
  g.fillStyle = grad;
  g.fillRect(0, 0, L.w, L.floorY + 1);

  // 墙纸小星星 / 小圆点
  g.save();
  g.fillStyle = '#fff8ea';
  g.globalAlpha = 0.1 + P.pattern * 0.22;
  const cols = Math.max(5, Math.round(L.w / 78));
  const rows = Math.max(2, Math.round(L.floorY / 62));
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const x = (c + (r % 2 ? 0.5 : 0)) * (L.w / cols) + 14;
      const y = 24 + r * (L.floorY / (rows + 0.4)) + 8;
      if (y > L.floorY - 20) continue;
      const k = seeded(c * 17 + r * 31);
      if (k > 0.62) {
        starPath(g, x, y, 3 + k * 3, 0.42);
        g.fill();
      } else if (k > 0.25) {
        g.beginPath();
        g.arc(x, y, 1.5 + k * 1.6, 0, TAU);
        g.fill();
      }
    }
  }
  g.restore();

  // 踢脚线
  const baseH = Math.max(8, L.h * 0.018);
  g.fillStyle = P.frame;
  g.globalAlpha = 0.72;
  g.fillRect(0, L.floorY - baseH, L.w, baseH);
  g.globalAlpha = 0.36;
  g.fillStyle = '#fff4e6';
  g.fillRect(0, L.floorY - baseH, L.w, Math.max(2, baseH * 0.28));
  g.globalAlpha = 1;
  // 摇椅/小挂画之类的装饰：用几枚柔和的光斑让墙面不空
  const blob = g.createRadialGradient(L.w * 0.5, L.floorY * 0.62, 10, L.w * 0.5, L.floorY * 0.62, L.w * 0.42);
  blob.addColorStop(0, rgba('#fff8ea', 0.1 + P.glow * 0.08));
  blob.addColorStop(1, rgba('#fff8ea', 0));
  g.fillStyle = blob;
  g.fillRect(0, 0, L.w, L.floorY);
  void t;
  void s;
}

function drawWindow(g, fx) {
  const L = fx.layout;
  const P = fx.palette;
  const t = fx.time;
  const { x, y, w, h } = L.win;
  const pad = 10;
  const s = fx.snap || {};

  // 窗框外发光
  g.save();
  if (P.glow > 0.2) {
    const halo = g.createRadialGradient(x + w / 2, y + h / 2, w * 0.2, x + w / 2, y + h / 2, w * 1.5);
    halo.addColorStop(0, rgba(P.moon > 0.5 ? '#ffe0a8' : '#fff8e6', 0.22 * P.glow + 0.06));
    halo.addColorStop(1, rgba('#ffe0a8', 0));
    g.fillStyle = halo;
    g.fillRect(x - w, y - w, w * 3, h + w * 2);
  }
  g.restore();

  // 外框
  g.save();
  roundRect(g, x - pad, y - pad, w + pad * 2, h + pad * 2, 16);
  const frameGrad = g.createLinearGradient(x, y, x + w, y + h);
  frameGrad.addColorStop(0, P.frame);
  frameGrad.addColorStop(1, mixHex(P.frame, '#000000', 0.22));
  g.fillStyle = frameGrad;
  g.shadowColor = 'rgba(40, 20, 10, 0.25)';
  g.shadowBlur = 16;
  g.shadowOffsetY = 6;
  g.fill();
  g.restore();

  // 窗内天空
  g.save();
  roundRect(g, x, y, w, h, 8);
  g.clip();
  const sky = g.createLinearGradient(0, y, 0, y + h);
  sky.addColorStop(0, P.skyA);
  sky.addColorStop(1, P.skyB);
  g.fillStyle = sky;
  g.fillRect(x, y, w, h);

  // 星星
  if (P.stars > 0.02) {
    for (let i = 0; i < 16; i += 1) {
      const sx = x + 8 + seeded(i * 5 + 1) * (w - 16);
      const sy = y + 8 + seeded(i * 7 + 3) * (h * 0.62);
      const tw = 0.55 + 0.45 * Math.sin(t * (1.4 + seeded(i) * 2) + i);
      g.globalAlpha = clamp(P.stars * tw, 0, 1);
      g.fillStyle = i % 4 === 0 ? '#ffe9b0' : '#fff8ea';
      if (i % 5 === 0) {
        starPath(g, sx, sy, 3.2, 0.4);
        g.fill();
      } else {
        g.beginPath();
        g.arc(sx, sy, 1.1 + seeded(i * 11) * 1.2, 0, TAU);
        g.fill();
      }
    }
    g.globalAlpha = 1;
  }

  // 太阳 / 月亮
  if (P.sun > 0.03) {
    const sunX = x + w * 0.72;
    const sunY = y + h * (0.42 - P.sun * 0.14);
    const sg = g.createRadialGradient(sunX, sunY, 2, sunX, sunY, w * 0.36);
    sg.addColorStop(0, 'rgba(255, 236, 170, 0.95)');
    sg.addColorStop(0.45, 'rgba(255, 214, 130, 0.5)');
    sg.addColorStop(1, 'rgba(255, 214, 130, 0)');
    g.globalAlpha = P.sun;
    g.fillStyle = sg;
    g.beginPath();
    g.arc(sunX, sunY, w * 0.36, 0, TAU);
    g.fill();
    g.fillStyle = '#fff3c4';
    g.beginPath();
    g.arc(sunX, sunY, Math.max(9, w * 0.075), 0, TAU);
    g.fill();
    g.globalAlpha = 1;
  }
  if (P.moon > 0.03) {
    const mx = x + w * 0.68;
    const my = y + h * 0.34;
    const mr = Math.max(8, w * 0.07);
    g.globalAlpha = clamp(P.moon, 0, 1);
    const mg = g.createRadialGradient(mx, my, mr * 0.4, mx, my, mr * 4);
    mg.addColorStop(0, 'rgba(255, 244, 205, 0.45)');
    mg.addColorStop(1, 'rgba(255, 244, 205, 0)');
    g.fillStyle = mg;
    g.beginPath();
    g.arc(mx, my, mr * 4, 0, TAU);
    g.fill();
    g.fillStyle = '#fff3cd';
    g.beginPath();
    g.arc(mx, my, mr, 0, TAU);
    g.fill();
    g.fillStyle = rgba(P.skyA, 0.92);
    g.beginPath();
    g.arc(mx + mr * 0.42, my - mr * 0.24, mr * 0.86, 0, TAU);
    g.fill();
    g.globalAlpha = 1;
  }

  // 云
  const cloudAlpha = clamp(0.55 - P.moon * 0.4, 0, 0.55);
  if (cloudAlpha > 0.03) {
    for (let i = 0; i < 3; i += 1) {
      const cx = x + ((t * (4 + i * 2) + seeded(i * 9) * w) % (w + 60)) - 30;
      const cy = y + h * (0.2 + i * 0.15);
      g.globalAlpha = cloudAlpha * (0.7 - i * 0.12);
      g.fillStyle = '#fff8ef';
      g.beginPath();
      g.ellipse(cx, cy, w * 0.15, h * 0.05, 0, 0, TAU);
      g.ellipse(cx + w * 0.09, cy - h * 0.02, w * 0.1, h * 0.05, 0, 0, TAU);
      g.ellipse(cx - w * 0.09, cy + h * 0.01, w * 0.09, h * 0.04, 0, 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  // 远山与屋顶剪影
  const hillY = y + h * 0.82;
  g.fillStyle = mixHex(P.skyB, '#1d2c48', 0.45);
  g.beginPath();
  g.moveTo(x, y + h);
  g.lineTo(x, hillY);
  g.quadraticCurveTo(x + w * 0.25, hillY - h * 0.16, x + w * 0.5, hillY - h * 0.02);
  g.quadraticCurveTo(x + w * 0.72, hillY + h * 0.06, x + w, hillY - h * 0.12);
  g.lineTo(x + w, y + h);
  g.closePath();
  g.fill();
  // 小房子剪影 + 暖灯
  const houses = [
    [0.08, 0.1, 0.12],
    [0.3, 0.08, 0.1],
    [0.82, 0.09, 0.13],
  ];
  for (const [hx, hw, hh] of houses) {
    const bx = x + w * hx;
    const bw = w * hw;
    const bh = h * hh;
    const by = hillY - bh + h * 0.05;
    g.fillStyle = mixHex(P.skyB, '#101c33', 0.6);
    g.fillRect(bx, by, bw, bh + 8);
    g.beginPath();
    g.moveTo(bx - bw * 0.15, by);
    g.lineTo(bx + bw * 0.5, by - bh * 0.55);
    g.lineTo(bx + bw * 1.15, by);
    g.closePath();
    g.fill();
    if (P.moon > 0.2) {
      g.fillStyle = 'rgba(255, 214, 130, 0.9)';
      g.fillRect(bx + bw * 0.25, by + bh * 0.32, Math.max(3, bw * 0.22), Math.max(3, bh * 0.22));
      g.fillRect(bx + bw * 0.6, by + bh * 0.32, Math.max(3, bw * 0.22), Math.max(3, bh * 0.22));
    }
  }
  g.restore();

  // 窗棂 + 窗台
  g.save();
  g.strokeStyle = P.frame;
  g.lineWidth = Math.max(3, w * 0.022);
  g.beginPath();
  g.moveTo(x + w / 2, y);
  g.lineTo(x + w / 2, y + h);
  g.moveTo(x, y + h * 0.5);
  g.lineTo(x + w, y + h * 0.5);
  g.stroke();
  roundRect(g, x - pad, y - pad, w + pad * 2, h + pad * 2, 16);
  g.strokeStyle = rgba('#3a2418', 0.22);
  g.lineWidth = 2;
  g.stroke();
  // 窗台
  roundRect(g, x - pad * 1.8, y + h + pad - 2, w + pad * 3.6, Math.max(8, h * 0.06), 5);
  g.fillStyle = mixHex(P.frame, '#000000', 0.12);
  g.fill();
  g.fillStyle = rgba('#fff4e6', 0.22);
  g.fillRect(x - pad * 1.5, y + h + pad - 2, w + pad * 3, 2);
  g.restore();

  // 窗帘
  g.save();
  const sway = Math.sin(t * 0.9 + 0.4) * 0.02 + 0.02;
  const left = (flip) => {
    g.save();
    if (flip) {
      g.translate(x + w + pad * 1.5, 0);
      g.scale(-1, 1);
    } else {
      g.translate(x - pad * 1.6, 0);
    }
    g.beginPath();
    g.moveTo(0, y - pad * 1.5);
    g.quadraticCurveTo(w * 0.16, y + h * 0.25, w * 0.1 + w * sway, y + h * 0.62);
    g.quadraticCurveTo(w * 0.14, y + h * 0.78, w * 0.05, y + h + pad * 2.4);
    g.lineTo(-w * 0.02, y + h + pad * 2.4);
    g.lineTo(-w * 0.02, y - pad * 1.5);
    g.closePath();
    const cg = g.createLinearGradient(0, y, w * 0.2, y + h);
    cg.addColorStop(0, P.curtain);
    cg.addColorStop(1, P.curtainShade);
    g.fillStyle = cg;
    g.fill();
    // 褶皱
    g.strokeStyle = rgba('#3a2418', 0.14);
    g.lineWidth = 1.4;
    for (let i = 1; i <= 2; i += 1) {
      g.beginPath();
      g.moveTo(w * 0.035 * i, y - pad);
      g.quadraticCurveTo(w * (0.05 + 0.022 * i), y + h * 0.42, w * (0.035 * i) + w * sway, y + h * 0.86);
      g.stroke();
    }
    // 束带
    roundRect(g, w * 0.01, y + h * 0.58, w * 0.11, Math.max(4, h * 0.035), 4);
    g.fillStyle = '#ffd166';
    g.fill();
    g.restore();
  };
  left(false);
  left(true);
  g.restore();

  // 窗边的小光斑
  if (P.beam > 0.02 && L.petX) {
    // 在 drawLightPools 里统一画地面光束
  }
  void s;
  void t;
}

function drawBunting(g, fx) {
  const s = fx.snap || {};
  const stage = clamp(Number(s.stage) || 1, 1, 4);
  if (stage < 2) return;
  const L = fx.layout;
  const P = fx.palette;
  const t = fx.time;
  const fromX = L.win.x + L.win.w + 22;
  const toX = L.shelf.x - 8;
  if (toX - fromX < 70) return;
  const y = clamp(L.win.y - 4, 8, 46);
  const sag = Math.min(26, (toX - fromX) * 0.09);
  const colors = ['#ffb38a', '#8fe3b0', '#ff6f9c', '#3ee6ff', '#ffd166'];
  const n = Math.max(5, Math.min(11, Math.round((toX - fromX) / 26)));
  g.save();
  g.strokeStyle = rgba(P.frame, 0.8);
  g.lineWidth = 1.6;
  g.beginPath();
  g.moveTo(fromX, y);
  g.quadraticCurveTo((fromX + toX) / 2, y + sag * 2, toX, y);
  g.stroke();
  for (let i = 0; i < n; i += 1) {
    const k = (i + 0.5) / n;
    const px = lerp(fromX, toX, k);
    const py = y + Math.sin(k * Math.PI) * sag + Math.sin(t * 1.6 + i) * 1.2;
    const wob = Math.sin(t * 1.5 + i * 0.8) * 0.09;
    g.save();
    g.translate(px, py);
    g.rotate(wob);
    g.beginPath();
    g.moveTo(-6, 0);
    g.lineTo(6, 0);
    g.lineTo(0, 12);
    g.closePath();
    g.fillStyle = colors[i % colors.length];
    g.globalAlpha = 0.92;
    g.fill();
    g.globalAlpha = 1;
    g.restore();
  }
  g.restore();
}

function drawMemoryWall(g, fx) {
  const s = fx.snap || {};
  const memories = Array.isArray(s.memories) ? s.memories : [];
  if (!memories.length) return;
  const L = fx.layout;
  const t = fx.time;
  const startX = L.win.x + L.win.w + 16;
  const endX = L.shelf.x - 10;
  const avail = endX - startX;
  const size = clamp(Math.min(avail / 4 - 5, L.w * 0.062, 54), 24, 54);
  if (avail < size + 6) return;
  const motifs = ['rice', 'bubble', 'lamp', 'star'];
  const bg = ['#ffe3cf', '#d9f3ff', '#ffeec2', '#f4e1ff'];
  memories.slice(0, 4).forEach((m, i) => {
    const x = startX + i * (size + 6);
    if (x + size > endX) return;
    const y = L.win.y + 10 + (i % 2) * 7;
    const rot = (i % 2 ? 1 : -1) * 0.055 + Math.sin(t * 0.8 + i) * 0.008;
    g.save();
    g.translate(x + size / 2, y + size * 0.6);
    g.rotate(rot);
    g.shadowColor = 'rgba(30, 16, 8, 0.25)';
    g.shadowBlur = 8;
    g.shadowOffsetY = 3;
    roundRect(g, -size / 2, -size * 0.6, size, size * 1.22, 4);
    g.fillStyle = '#fffaf0';
    g.fill();
    g.shadowColor = 'transparent';
    roundRect(g, -size / 2 + 3, -size * 0.6 + 3, size - 6, size - 8, 2.5);
    g.fillStyle = bg[i % bg.length];
    g.fill();
    // 小图案
    const cx = 0;
    const cy = -size * 0.08;
    const u = size * 0.26;
    if (motifs[i] === 'rice') {
      g.fillStyle = '#fffdf6';
      g.strokeStyle = '#c98a5a';
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(cx, cy - u);
      g.lineTo(cx + u * 0.95, cy + u * 0.8);
      g.lineTo(cx - u * 0.95, cy + u * 0.8);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = '#41523c';
      g.fillRect(cx - u * 0.34, cy + u * 0.3, u * 0.68, u * 0.5);
    } else if (motifs[i] === 'bubble') {
      g.strokeStyle = '#58c8ee';
      g.fillStyle = 'rgba(201, 244, 255, 0.85)';
      g.lineWidth = 1.4;
      for (const [ox, oy, r] of [[-u * 0.4, 0, u * 0.55], [u * 0.45, -u * 0.4, u * 0.42], [u * 0.3, u * 0.45, u * 0.34]]) {
        g.beginPath();
        g.arc(cx + ox, cy + oy, r, 0, TAU);
        g.fill();
        g.stroke();
      }
    } else if (motifs[i] === 'lamp') {
      g.fillStyle = '#ffd166';
      starPath(g, cx, cy, u * 0.95, 0.46);
      g.fill();
      g.fillStyle = 'rgba(255, 220, 130, 0.35)';
      g.beginPath();
      g.arc(cx, cy, u * 1.5, 0, TAU);
      g.fill();
    } else {
      g.fillStyle = '#b07cff';
      starPath(g, cx, cy, u * 1.0, 0.46);
      g.fill();
      g.fillStyle = '#ffd166';
      starPath(g, cx + u * 0.8, cy - u * 0.7, u * 0.45, 0.44);
      g.fill();
    }
    // 图钉
    g.fillStyle = ['#ff5c8a', '#3ee6ff', '#ffd166', '#8fe3b0'][i % 4];
    g.beginPath();
    g.arc(0, -size * 0.52, Math.max(2, size * 0.055), 0, TAU);
    g.fill();
    // 下方小字线
    g.strokeStyle = 'rgba(120, 84, 60, 0.42)';
    g.lineWidth = 1.4;
    g.beginPath();
    g.moveTo(-size * 0.28, size * 0.42);
    g.lineTo(size * 0.28, size * 0.42);
    g.stroke();
    g.restore();
    void m;
  });
}

function drawShelf(g, fx) {
  const L = fx.layout;
  const P = fx.palette;
  const t = fx.time;
  const s = fx.snap || {};
  const { x, y, w } = L.shelf;
  const thick = Math.max(7, w * 0.055);
  g.save();
  // 影子
  g.fillStyle = 'rgba(20, 10, 20, 0.16)';
  roundRect(g, x + 4, y + thick + 4, w, thick, 4);
  g.fill();
  // 支架
  g.fillStyle = mixHex(P.shelf, '#000000', 0.18);
  g.beginPath();
  g.moveTo(x + w * 0.14, y + thick);
  g.lineTo(x + w * 0.22, y + thick);
  g.lineTo(x + w * 0.14, y + thick + 16);
  g.closePath();
  g.fill();
  g.beginPath();
  g.moveTo(x + w * 0.78, y + thick);
  g.lineTo(x + w * 0.86, y + thick);
  g.lineTo(x + w * 0.86, y + thick + 16);
  g.closePath();
  g.fill();
  // 层板
  roundRect(g, x, y, w, thick, 4);
  const sg = g.createLinearGradient(0, y, 0, y + thick);
  sg.addColorStop(0, mixHex(P.shelf, '#ffffff', 0.14));
  sg.addColorStop(1, mixHex(P.shelf, '#000000', 0.12));
  g.fillStyle = sg;
  g.fill();

  // 架子上的小物：罐子、书、小盆栽
  const u = w * 0.17;
  const base = y + 1;
  // 玻璃罐
  g.fillStyle = 'rgba(255, 249, 232, 0.82)';
  roundRect(g, x + w * 0.08, base - u * 1.35, u * 0.8, u * 1.35, u * 0.24);
  g.fill();
  g.strokeStyle = rgba(P.frame, 0.8);
  g.lineWidth = 1.4;
  g.stroke();
  g.fillStyle = '#ffd166';
  for (let i = 0; i < 4; i += 1) {
    g.beginPath();
    g.arc(x + w * 0.08 + u * (0.2 + (i % 2) * 0.34), base - u * (0.28 + Math.floor(i / 2) * 0.34), u * 0.12, 0, TAU);
    g.fill();
  }
  roundRect(g, x + w * 0.08 + u * 0.1, base - u * 1.5, u * 0.6, u * 0.18, 3);
  g.fillStyle = mixHex(P.shelf, '#000000', 0.22);
  g.fill();
  // 书
  const bookColors = ['#ff9f9f', '#8fe3b0', '#7fd4f0'];
  for (let i = 0; i < 3; i += 1) {
    const bw = u * 0.24;
    const bh = u * (1.02 - i * 0.1);
    roundRect(g, x + w * 0.42 + i * bw, base - bh, bw * 0.86, bh, 2);
    g.fillStyle = bookColors[i];
    g.fill();
  }
  // 小盆
  g.fillStyle = '#e8a67a';
  g.beginPath();
  g.moveTo(x + w * 0.72, base - u * 0.55);
  g.lineTo(x + w * 0.72 + u * 0.6, base - u * 0.55);
  g.lineTo(x + w * 0.72 + u * 0.5, base);
  g.lineTo(x + w * 0.72 + u * 0.1, base);
  g.closePath();
  g.fill();
  g.fillStyle = '#8fe3b0';
  const sw = Math.sin(t * 1.4) * 0.06;
  for (let i = 0; i < 3; i += 1) {
    g.save();
    g.translate(x + w * 0.72 + u * 0.3, base - u * 0.55);
    g.rotate((i - 1) * 0.55 + sw);
    leafPath(g, 0, -u * 0.42, u * 0.42, u * 0.17, 0);
    g.fillStyle = i === 1 ? '#79d6a6' : '#8fe3b0';
    g.fill();
    g.restore();
  }
  // 小相框/明信片
  roundRect(g, x + w * 0.58, base - u * 1.38, u * 0.62, u * 0.75, 2.5);
  g.fillStyle = '#fff7e8';
  g.fill();
  g.strokeStyle = rgba(P.frame, 0.7);
  g.lineWidth = 1.2;
  g.stroke();
  heartPath(g, x + w * 0.58 + u * 0.31, base - u * 1.02, u * 0.15);
  g.fillStyle = '#ff7d9d';
  g.fill();
  g.restore();
  void s;
}

function drawStarmobile(g, fx) {
  const s = fx.snap || {};
  const items = Array.isArray(s.items) ? s.items : [];
  if (!items.includes('starmobile')) return;
  const L = fx.layout;
  const t = fx.time;
  const cx = L.shelf.x + L.shelf.w * 0.5;
  const topY = 0;
  const sway = Math.sin(t * 1.1) * 0.07;
  g.save();
  g.translate(cx, topY);
  g.rotate(sway * 0.35);
  g.strokeStyle = 'rgba(80, 56, 46, 0.72)';
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(0, L.shelf.y * 0.42);
  g.stroke();
  // 横杆
  const barW = Math.min(96, L.shelf.w * 0.82);
  const barY = L.shelf.y * 0.42;
  g.strokeStyle = '#ffd166';
  g.lineWidth = 3;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(-barW / 2, barY);
  g.lineTo(barW / 2, barY);
  g.stroke();
  const hangs = [
    [-0.34, 0.42, 'star', '#ffd166'],
    [0.0, 0.58, 'moon', '#fff0b8'],
    [0.34, 0.36, 'star', '#ff9fb8'],
  ];
  for (const [k, len, type, color] of hangs) {
    const hx = k * barW;
    const hy = barY + L.shelf.y * len;
    g.strokeStyle = 'rgba(255, 244, 230, 0.6)';
    g.lineWidth = 1.2;
    g.beginPath();
    g.moveTo(hx, barY);
    g.lineTo(hx + Math.sin(t * 1.6 + k * 6) * 3, hy - 8);
    g.stroke();
    g.save();
    g.translate(hx + Math.sin(t * 1.6 + k * 6) * 3, hy);
    g.rotate(Math.sin(t * 1.4 + k * 5) * 0.25);
    g.shadowColor = rgba(color, 0.7);
    g.shadowBlur = 10;
    if (type === 'star') {
      g.fillStyle = color;
      starPath(g, 0, 0, 9, 0.46);
      g.fill();
    } else {
      g.fillStyle = color;
      g.beginPath();
      g.arc(0, 0, 7.5, 0, TAU);
      g.fill();
      g.fillStyle = rgba(PALETTES.night.skyA, 0.85);
      g.beginPath();
      g.arc(3, -2, 6.2, 0, TAU);
      g.fill();
    }
    g.restore();
  }
  g.restore();
}

function drawFloor(g, fx) {
  const L = fx.layout;
  const P = fx.palette;
  const grad = g.createLinearGradient(0, L.floorY, 0, L.h);
  grad.addColorStop(0, P.floorA);
  grad.addColorStop(1, P.floorB);
  g.fillStyle = grad;
  g.fillRect(0, L.floorY, L.w, L.h - L.floorY);
  // 地板纵向木板
  g.save();
  g.globalAlpha = 0.2;
  g.strokeStyle = mixHex(P.floorB, '#000000', 0.3);
  g.lineWidth = 1.4;
  const planks = Math.max(5, Math.round(L.w / 130));
  for (let i = 0; i <= planks; i += 1) {
    const bx = (i / planks) * L.w;
    const tx = L.w / 2 + (bx - L.w / 2) * 0.82;
    g.beginPath();
    g.moveTo(tx, L.floorY);
    g.lineTo(bx, L.h);
    g.stroke();
  }
  // 横向拼缝
  for (let j = 1; j <= 3; j += 1) {
    const y = L.floorY + ((L.h - L.floorY) * j) / 4;
    g.globalAlpha = 0.12;
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(L.w, y);
    g.stroke();
  }
  g.restore();
  // 地板受光
  const sh = g.createLinearGradient(0, L.floorY, 0, L.h);
  sh.addColorStop(0, 'rgba(255, 244, 224, 0.18)');
  sh.addColorStop(0.4, 'rgba(255, 244, 224, 0.03)');
  sh.addColorStop(1, 'rgba(20, 10, 20, 0.16)');
  g.fillStyle = sh;
  g.fillRect(0, L.floorY, L.w, L.h - L.floorY);
}

function drawLightPools(g, fx) {
  const L = fx.layout;
  const P = fx.palette;
  const t = fx.time;
  // 窗光 / 月光落在地板上
  if (P.beam > 0.02) {
    g.save();
    g.globalCompositeOperation = 'screen';
    const beam = g.createLinearGradient(L.win.x, L.floorY, L.win.x + L.win.w * 1.7, L.h);
    const c = P.moon > 0.5 ? '#bcd3ff' : '#fff2c8';
    beam.addColorStop(0, rgba(c, P.beam));
    beam.addColorStop(1, rgba(c, 0));
    g.fillStyle = beam;
    g.beginPath();
    g.moveTo(L.win.x + 6, L.floorY);
    g.lineTo(L.win.x + L.win.w - 6, L.floorY);
    g.lineTo(L.win.x + L.win.w * 1.75, L.h);
    g.lineTo(L.win.x + L.win.w * 0.4, L.h);
    g.closePath();
    g.fill();
    g.restore();
  }
  // 吸顶暖光（夜里）
  if (P.glow > 0.4) {
    g.save();
    g.globalCompositeOperation = 'screen';
    const glow = g.createRadialGradient(L.petX, L.h * 0.34, 20, L.petX, L.h * 0.34, L.w * 0.72);
    glow.addColorStop(0, rgba('#ffdc9c', 0.1 * P.glow));
    glow.addColorStop(1, rgba('#ffdc9c', 0));
    g.fillStyle = glow;
    g.fillRect(0, 0, L.w, L.h);
    g.restore();
  }
  void t;
}

function drawRug(g, fx) {
  const L = fx.layout;
  const P = fx.palette;
  const s = fx.snap || {};
  const stage = clamp(Number(s.stage) || 1, 1, 4);
  const t = fx.time;
  const r = petRadius(fx);
  const cx = L.petX;
  const cy = L.petY + r * 1.04;
  const rx = r * (1.86 + stage * 0.1);
  const ry = rx * 0.3;
  g.save();
  // 地毯影子
  g.fillStyle = 'rgba(20, 10, 16, 0.18)';
  g.beginPath();
  g.ellipse(cx, cy + 6, rx * 1.03, ry * 1.05, 0, 0, TAU);
  g.fill();
  // 外圈
  g.beginPath();
  g.ellipse(cx, cy, rx, ry, 0, 0, TAU);
  const rg = g.createLinearGradient(cx - rx, cy - ry, cx + rx, cy + ry);
  rg.addColorStop(0, P.rugA);
  rg.addColorStop(1, P.rugB);
  g.fillStyle = rg;
  g.fill();
  // 内圈
  g.beginPath();
  g.ellipse(cx, cy, rx * 0.72, ry * 0.72, 0, 0, TAU);
  g.fillStyle = rgba(P.rugA, 0.55);
  g.fill();
  g.strokeStyle = rgba('#fff7ea', 0.38 + P.glow * 0.12);
  g.lineWidth = 2;
  g.setLineDash([6, 7]);
  g.beginPath();
  g.ellipse(cx, cy, rx * 0.86, ry * 0.86, 0, 0, TAU);
  g.stroke();
  g.setLineDash([]);
  // 小流苏
  if (stage >= 2) {
    g.strokeStyle = rgba(P.rugB, 0.9);
    g.lineWidth = 1.6;
    for (let i = 0; i < 22; i += 1) {
      const a = (i / 22) * TAU;
      const wob = Math.sin(t * 2 + i) * 1.2;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
      g.lineTo(cx + Math.cos(a) * (rx + 7), cy + Math.sin(a) * (ry + 4) + wob);
      g.stroke();
    }
  }
  // 成长小星星：星团时地毯上有星纹
  if (stage >= 4) {
    g.fillStyle = 'rgba(255, 228, 160, 0.55)';
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * TAU + 0.4;
      starPath(g, cx + Math.cos(a) * rx * 0.72, cy + Math.sin(a) * ry * 0.72, Math.max(2.5, r * 0.055), 0.44);
      g.fill();
    }
  }
  g.restore();
}

function drawCushion(g, fx) {
  const L = fx.layout;
  const P = fx.palette;
  const s = fx.snap || {};
  const stage = clamp(Number(s.stage) || 1, 1, 4);
  const t = fx.time;
  const r = petRadius(fx);
  const cx = L.petX;
  const cy = L.petY + r * 1.0;
  const rx = r * 1.18;
  const ry = r * 0.34;
  g.save();
  g.fillStyle = 'rgba(20, 10, 16, 0.16)';
  g.beginPath();
  g.ellipse(cx, cy + 5, rx * 1.02, ry * 1.04, 0, 0, TAU);
  g.fill();
  const cushions = ['#fff1dc', '#ffe4cf', '#ffd9c2', '#ffeccf'];
  g.beginPath();
  g.ellipse(cx, cy, rx, ry, 0, 0, TAU);
  const cg = g.createLinearGradient(cx, cy - ry, cx, cy + ry);
  cg.addColorStop(0, mixHex(cushions[stage - 1], '#ffffff', 0.18));
  cg.addColorStop(1, mixHex(cushions[stage - 1], '#c98a5a', 0.25));
  g.fillStyle = cg;
  g.fill();
  g.strokeStyle = rgba('#b07a58', 0.32);
  g.lineWidth = 1.6;
  g.stroke();
  // 滚边
  g.strokeStyle = rgba(stage >= 3 ? '#ffd166' : '#ffb38a', 0.8);
  g.lineWidth = Math.max(2, r * 0.045);
  g.beginPath();
  g.ellipse(cx, cy, rx * 0.86, ry * 0.82, 0, 0, TAU);
  g.stroke();
  // 小纽扣 + 星纹
  g.fillStyle = '#ffb38a';
  g.beginPath();
  g.arc(cx - rx * 0.62, cy, Math.max(2, r * 0.05), 0, TAU);
  g.fill();
  g.beginPath();
  g.arc(cx + rx * 0.62, cy, Math.max(2, r * 0.05), 0, TAU);
  g.fill();
  if (stage >= 3) {
    g.fillStyle = rgba('#ffd166', 0.85);
    starPath(g, cx, cy - ry * 0.1, Math.max(4, r * 0.09), 0.45);
    g.fill();
  }
  // 呼吸的小光
  g.globalAlpha = 0.2 + 0.08 * Math.sin(t * 2) + P.glow * 0.08;
  g.fillStyle = '#fff6e2';
  g.beginPath();
  g.ellipse(cx, cy, rx * 0.55, ry * 0.48, 0, 0, TAU);
  g.fill();
  g.restore();
}

function drawPlant(g, fx) {
  const s = fx.snap || {};
  const items = Array.isArray(s.items) ? s.items : [];
  if (!items.includes('plant')) return;
  const L = fx.layout;
  const t = fx.time;
  const stage = clamp(Number(s.stage) || 1, 1, 4);
  const r = L.baseR;
  const x = L.w * 0.11;
  const base = L.floorY + r * 0.62;
  g.save();
  g.translate(x, base);
  g.fillStyle = 'rgba(20, 10, 20, 0.18)';
  g.beginPath();
  g.ellipse(0, 4, r * 0.34, r * 0.09, 0, 0, TAU);
  g.fill();
  // 花盆
  g.beginPath();
  g.moveTo(-r * 0.25, -r * 0.42);
  g.lineTo(r * 0.25, -r * 0.42);
  g.lineTo(r * 0.17, 0);
  g.lineTo(-r * 0.17, 0);
  g.closePath();
  const pg = g.createLinearGradient(0, -r * 0.42, 0, 0);
  pg.addColorStop(0, '#f0b184');
  pg.addColorStop(1, '#c9835a');
  g.fillStyle = pg;
  g.fill();
  roundRect(g, -r * 0.29, -r * 0.5, r * 0.58, r * 0.13, r * 0.05);
  g.fillStyle = '#f3bd92';
  g.fill();
  // 叶子
  const sway = Math.sin(t * 1.3) * 0.08;
  const leaves = 5 + stage;
  for (let i = 0; i < leaves; i += 1) {
    const k = i / (leaves - 1);
    const a = lerp(-1.05, 1.05, k) + sway * (0.6 + k * 0.5);
    const len = r * (0.52 + 0.3 * Math.sin(k * Math.PI) + stage * 0.035);
    g.save();
    g.translate(0, -r * 0.48);
    g.rotate(a);
    leafPath(g, 0, -len * 0.55, len * 0.55, len * 0.22, 0);
    g.fillStyle = i % 2 ? '#7fd6a4' : '#8fe3b0';
    g.fill();
    g.strokeStyle = 'rgba(52, 110, 84, 0.35)';
    g.lineWidth = 1.2;
    g.stroke();
    g.restore();
  }
  g.restore();
}

function drawYarnBasket(g, fx) {
  const s = fx.snap || {};
  const items = Array.isArray(s.items) ? s.items : [];
  if (!items.includes('yarnbasket')) return;
  const L = fx.layout;
  const r = L.baseR;
  const x = L.w * 0.245;
  const base = L.floorY + r * 0.74;
  g.save();
  g.translate(x, base);
  g.fillStyle = 'rgba(20, 10, 20, 0.16)';
  g.beginPath();
  g.ellipse(0, 3, r * 0.42, r * 0.1, 0, 0, TAU);
  g.fill();
  // 毛线球
  for (const [ox, oy, rr, col] of [[-r * 0.13, -r * 0.42, r * 0.17, '#ff9fb8'], [r * 0.16, -r * 0.38, r * 0.14, '#7fd4f0']]) {
    g.beginPath();
    g.arc(ox, oy, rr, 0, TAU);
    g.fillStyle = col;
    g.fill();
    g.strokeStyle = 'rgba(120, 60, 80, 0.35)';
    g.lineWidth = 1.3;
    g.beginPath();
    g.arc(ox, oy, rr * 0.6, 0.3, 2.6);
    g.stroke();
    g.beginPath();
    g.arc(ox, oy, rr * 0.3, 2.8, 5.3);
    g.stroke();
  }
  // 篮子
  g.beginPath();
  g.moveTo(-r * 0.4, -r * 0.36);
  g.lineTo(r * 0.4, -r * 0.36);
  g.lineTo(r * 0.3, 0);
  g.lineTo(-r * 0.3, 0);
  g.closePath();
  const bg = g.createLinearGradient(0, -r * 0.36, 0, 0);
  bg.addColorStop(0, '#e3b27e');
  bg.addColorStop(1, '#b98353');
  g.fillStyle = bg;
  g.fill();
  g.strokeStyle = 'rgba(90, 56, 36, 0.32)';
  g.lineWidth = 1.4;
  for (let i = 1; i <= 2; i += 1) {
    g.beginPath();
    g.moveTo(-r * 0.38 + i * r * 0.08, -r * 0.32 + i * r * 0.1);
    g.lineTo(r * 0.38 - i * r * 0.08, -r * 0.32 + i * r * 0.1);
    g.stroke();
  }
  roundRect(g, -r * 0.44, -r * 0.43, r * 0.88, r * 0.1, r * 0.05);
  g.fillStyle = '#efc18f';
  g.fill();
  g.restore();
}

function drawNightlight(g, fx) {
  const s = fx.snap || {};
  const items = Array.isArray(s.items) ? s.items : [];
  if (!items.includes('nightlight')) return;
  const L = fx.layout;
  const P = fx.palette;
  const t = fx.time;
  const r = L.baseR;
  const x = L.w * 0.875;
  const base = L.floorY + r * 0.48;
  const lampOn = P.lamp;
  g.save();
  g.translate(x, base);
  // 影子
  g.fillStyle = 'rgba(20, 10, 20, 0.18)';
  g.beginPath();
  g.ellipse(0, 4, r * 0.26, r * 0.07, 0, 0, TAU);
  g.fill();
  // 灯座 + 灯杆
  roundRect(g, -r * 0.17, -r * 0.07, r * 0.34, r * 0.11, r * 0.05);
  g.fillStyle = '#d9a06c';
  g.fill();
  g.strokeStyle = '#c98a5a';
  g.lineWidth = Math.max(2.5, r * 0.045);
  g.beginPath();
  g.moveTo(0, -r * 0.07);
  g.lineTo(0, -r * 0.5);
  g.stroke();
  // 星星灯罩
  const glow = clamp(lampOn, 0, 1);
  g.save();
  g.shadowColor = rgba('#ffd98a', 0.6 + 0.35 * glow);
  g.shadowBlur = 16 + glow * 22;
  g.fillStyle = mixHex('#f7dcb8', '#ffe29a', glow);
  starPath(g, 0, -r * 0.68, r * 0.24, 0.52);
  g.fill();
  g.restore();
  g.fillStyle = rgba('#fff6d8', 0.55 + 0.35 * glow);
  g.beginPath();
  g.arc(0, -r * 0.68, r * 0.08, 0, TAU);
  g.fill();
  // 柔光
  if (glow > 0.05) {
    g.globalCompositeOperation = 'screen';
    const lg = g.createRadialGradient(0, -r * 0.68, r * 0.08, 0, -r * 0.68, r * 2.5);
    lg.addColorStop(0, rgba('#ffcf87', 0.38 * glow));
    lg.addColorStop(1, rgba('#ffcf87', 0));
    g.fillStyle = lg;
    g.beginPath();
    g.arc(0, -r * 0.68, r * 2.5, 0, TAU);
    g.fill();
  }
  g.restore();
  void t;
}

/* ============================================================================
 * 团子本体
 * ========================================================================== */
function petMotion(anim, t) {
  const m = { dx: 0, dy: 0, rot: 0, sx: 1, sy: 1, armUp: 0, legs: 0 };
  if (!anim) return m;
  const tt = anim.t;
  if (anim.action === 'feed') {
    m.dy = -Math.abs(Math.sin(tt * 5.2)) * 0.035;
    m.sx = 1 + Math.sin(tt * 9) * 0.018;
  } else if (anim.action === 'bath') {
    m.rot = Math.sin(tt * 9.5) * 0.035;
    m.dy = Math.sin(tt * 5.4) * 0.015;
  } else if (anim.action === 'play') {
    if (anim.choice === 'musicbox') {
      m.rot = Math.sin(tt * 3.2) * 0.06;
      m.dy = -Math.abs(Math.sin(tt * 3.2)) * 0.03;
    } else {
      const ph = (tt % 0.62) / 0.62;
      if (tt < 1.92) m.dy = -Math.sin(ph * Math.PI) * 0.56;
      m.rot = Math.sin(tt * 8) * 0.03;
    }
    m.armUp = 1;
  } else if (anim.action === 'train') {
    if (tt > 0.9) m.dy = -Math.abs(Math.sin((tt - 0.9) * 4.4)) * 0.12;
    m.armUp = 0.6;
  } else if (anim.action === 'walk') {
    const k = clamp(tt / 2.2, 0, 1);
    m.dx = Math.sin(k * Math.PI * 2) * 1.12;
    m.rot = Math.sin(tt * 14) * 0.05;
    m.dy = -Math.abs(Math.sin(tt * 14)) * 0.045;
    m.legs = 1;
    m.armUp = 0.4;
  }
  return m;
}

function currentExpression(fx, t) {
  const s = fx.snap || {};
  if (fx.grad) return 'grad';
  if (s.status === 'sleeping') return 'sleep';
  if (fx.anim) {
    const a = fx.anim;
    if (a.action === 'feed') return a.t < 0.34 ? 'normal' : a.t < 2.0 ? 'eating' : 'happy';
    if (a.action === 'bath') return 'bath';
    if (a.action === 'play') {
      if (a.choice === 'peekaboo' && a.t < 0.55) return 'peek';
      return 'play';
    }
    if (a.action === 'train') return 'train';
    if (a.action === 'walk') return 'walk';
  }
  if (t < fx.pettingUntil) return 'happy';
  const low = Array.isArray(s.low) ? s.low : [];
  if (low.includes('mood')) return 'sad';
  if (low.includes('hunger')) return 'hungry';
  if (low.includes('energy')) return 'tired';
  if (low.includes('clean')) return 'dirty';
  if (t < fx.happyUntil) return 'happy';
  return 'normal';
}

function petAnchor(fx) {
  const L = fx.layout;
  if (!L) return { x: 0, y: 0, r: 40 };
  const r = petRadius(fx);
  const m = petMotion(fx.anim, fx.time);
  return { x: L.petX + m.dx * r, y: L.petY + m.dy * r, r };
}

function drawPetShadow(g, fx) {
  const L = fx.layout;
  const r = petRadius(fx);
  const m = petMotion(fx.anim, fx.time);
  const lift = clamp(-m.dy / 0.56, 0, 1);
  const cx = L.petX + m.dx * r * 0.9;
  const cy = L.petY + r * 1.04;
  g.save();
  g.fillStyle = rgba('#1f1016', 0.2 - lift * 0.08);
  g.beginPath();
  g.ellipse(cx, cy, r * (1.0 - lift * 0.18), r * 0.26 * (1 - lift * 0.15), 0, 0, TAU);
  g.fill();
  g.restore();
}

function drawPet(g, fx) {
  const L = fx.layout;
  const P = fx.palette;
  const t = fx.time;
  const s = fx.snap || {};
  const stage = clamp(Number(s.stage) || 1, 1, 4);
  const r = L.baseR * STAGE_SCALE[stage];
  const m = petMotion(fx.anim, t);
  const expr = currentExpression(fx, t);
  const a = fx.anim;
  const peek = Boolean(a && a.action === 'play' && a.choice === 'peekaboo' && a.t < 0.55);
  const grad = fx.grad;
  const low = Array.isArray(s.low) ? s.low : [];
  const blink = t > fx.blinkStart && t < fx.blinkStart + 0.13;
  const x = L.petX + m.dx * r;
  const y = L.petY + m.dy * r;

  g.save();
  g.translate(x, y);
  g.rotate(m.rot + (expr === 'happy' ? Math.sin(t * 3) * 0.012 : 0));
  const breath = 1 + Math.sin(t * 2.05) * 0.018;
  const sq = fx.petSquish > 0 ? Math.sin(fx.petSquish * Math.PI) : 0;
  const sx = (1 + sq * 0.11 + (expr === 'eating' ? Math.sin(t * 9) * 0.018 : 0)) / breath * m.sx;
  const sy = (1 - sq * 0.09 + (expr === 'eating' ? -Math.sin(t * 9) * 0.015 : 0)) * breath * m.sy;
  g.scale(sx, sy);

  // 身体配色（阶段越往后越暖、越亮）
  const bodyTones = [
    { hi: '#fffdf7', mid: '#ffe9d2', lo: '#f6c9a3', foot: '#efb388' },
    { hi: '#fffbf1', mid: '#ffe3c4', lo: '#f4bb90', foot: '#e9a578' },
    { hi: '#fffbf2', mid: '#ffdcb4', lo: '#f0aa7c', foot: '#e29a6c' },
    { hi: '#fffef8', mid: '#ffe6c6', lo: '#f7bd92', foot: '#ebaa7e' },
  ];
  const tone = bodyTones[stage - 1];
  const ink = '#4b2e26';

  // 小脚
  const step = m.legs ? Math.sin(t * 14) * r * 0.08 : 0;
  g.fillStyle = tone.foot;
  g.beginPath();
  g.ellipse(-r * 0.42 + step, r * 0.98, r * 0.24, r * 0.13, -0.12, 0, TAU);
  g.fill();
  g.beginPath();
  g.ellipse(r * 0.42 - step, r * 0.98, r * 0.24, r * 0.13, 0.12, 0, TAU);
  g.fill();

  // 身体
  const bg = g.createRadialGradient(-r * 0.36, -r * 0.5, r * 0.12, 0, r * 0.1, r * 1.5);
  bg.addColorStop(0, tone.hi);
  bg.addColorStop(0.48, tone.mid);
  bg.addColorStop(0.86, tone.lo);
  bg.addColorStop(1, tone.foot);
  petBodyPath(g, r);
  g.fillStyle = bg;
  g.fill();
  g.lineWidth = Math.max(1.6, r * 0.032);
  g.strokeStyle = 'rgba(150, 88, 55, 0.34)';
  g.stroke();

  // 高光
  g.save();
  g.globalAlpha = 0.55;
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.ellipse(-r * 0.42, -r * 0.48, r * 0.27, r * 0.17, -0.52, 0, TAU);
  g.fill();
  g.globalAlpha = 0.25;
  g.beginPath();
  g.ellipse(r * 0.46, -r * 0.26, r * 0.12, r * 0.07, 0.6, 0, TAU);
  g.fill();
  g.restore();

  // 星团：身上的小星纹
  if (stage >= 4) {
    g.save();
    g.fillStyle = 'rgba(255, 214, 120, 0.75)';
    for (const [ox, oy, sz] of [[-r * 0.62, r * 0.46, r * 0.075], [r * 0.64, r * 0.36, r * 0.06], [r * 0.2, r * 0.7, r * 0.05]]) {
      starPath(g, ox, oy, Math.max(2.4, sz), 0.44);
      g.fill();
    }
    g.restore();
  }

  // 脏兮兮的斑点
  if (expr === 'dirty' || low.includes('clean') || (s.pet && s.pet.clean < 45)) {
    g.save();
    g.fillStyle = 'rgba(150, 105, 70, 0.3)';
    g.beginPath();
    g.ellipse(-r * 0.66, r * 0.42, r * 0.11, r * 0.07, -0.4, 0, TAU);
    g.ellipse(r * 0.5, r * 0.62, r * 0.08, r * 0.055, 0.3, 0, TAU);
    g.ellipse(-r * 0.2, -r * 0.68, r * 0.07, r * 0.05, 0.2, 0, TAU);
    g.fill();
    g.restore();
  }

  // 腮红
  const blush = expr === 'happy' || expr === 'play' || expr === 'eating' || expr === 'grad' || grad ? 0.55 : 0.34;
  g.save();
  g.fillStyle = rgba('#ff8a98', blush);
  g.beginPath();
  g.ellipse(-r * 0.6, r * 0.24, r * 0.17, r * 0.095, -0.06, 0, TAU);
  g.ellipse(r * 0.6, r * 0.24, r * 0.17, r * 0.095, 0.06, 0, TAU);
  g.fill();
  g.restore();

  // 肚子咕噜 / 汗滴 / 泪滴 / 小叶子
  if (expr === 'hungry') {
    g.save();
    g.strokeStyle = 'rgba(150, 90, 60, 0.55)';
    g.lineWidth = Math.max(1.4, r * 0.03);
    g.lineCap = 'round';
    for (let i = 0; i < 3; i += 1) {
      const off = Math.sin(t * 5 + i) * 2;
      g.beginPath();
      g.arc(-r * 0.1 + i * r * 0.11, r * 0.66 + off, r * 0.055, Math.PI * 1.1, Math.PI * 1.9);
      g.stroke();
    }
    g.restore();
  }
  if (expr === 'tired') {
    g.save();
    g.fillStyle = 'rgba(140, 205, 255, 0.8)';
    g.beginPath();
    g.moveTo(r * 0.72, -r * 0.42);
    g.quadraticCurveTo(r * 0.86, -r * 0.2, r * 0.72, -r * 0.12);
    g.quadraticCurveTo(r * 0.58, -r * 0.2, r * 0.72, -r * 0.42);
    g.fill();
    g.restore();
  }
  if (expr === 'sad' || (low.includes('mood') && expr !== 'sleep')) {
    g.save();
    g.fillStyle = 'rgba(140, 205, 255, 0.85)';
    g.beginPath();
    g.ellipse(-r * 0.36, r * 0.26, r * 0.045, r * 0.075, 0, 0, TAU);
    g.fill();
    g.restore();
  }

  // ---------------- 脸部 ----------------
  const eyeX = r * 0.36;
  const eyeY = -r * 0.02;
  const lookX = fx.look.x * r * 0.055;
  const lookY = fx.look.y * r * 0.04;
  const lw = Math.max(2, r * 0.055);
  const eyeR = r * 0.115;
  const closed = blink || ['sleep', 'bath', 'peek'].includes(expr);

  const arcEye = (side, up, scale = 1) => {
    const ex = side * eyeX;
    const ey = eyeY;
    g.beginPath();
    if (up) g.arc(ex, ey + r * 0.05, eyeR * 1.05 * scale, Math.PI * 1.14, Math.PI * 1.86);
    else g.arc(ex, ey - r * 0.03, eyeR * 1.05 * scale, Math.PI * 0.14, Math.PI * 0.86);
    g.strokeStyle = ink;
    g.lineWidth = lw;
    g.lineCap = 'round';
    g.stroke();
  };
  const roundEye = (side, big = 1, sparkle = false) => {
    const ex = side * eyeX + lookX;
    const ey = eyeY + lookY;
    g.fillStyle = ink;
    g.beginPath();
    g.ellipse(ex, ey, eyeR * big, eyeR * 1.3 * big, 0, 0, TAU);
    g.fill();
    if (sparkle) {
      g.fillStyle = '#fff';
      starPath(g, ex - eyeR * 0.26, ey - eyeR * 0.36, eyeR * 0.42, 0.4);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,.8)';
      g.beginPath();
      g.arc(ex + eyeR * 0.4, ey + eyeR * 0.42, eyeR * 0.2, 0, TAU);
      g.fill();
    } else {
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(ex - eyeR * 0.36, ey - eyeR * 0.5, eyeR * 0.34, 0, TAU);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,.72)';
      g.beginPath();
      g.arc(ex + eyeR * 0.34, ey + eyeR * 0.36, eyeR * 0.17, 0, TAU);
      g.fill();
    }
  };

  const eyesOpen = () => {
    if (['normal', 'dirty', 'play', 'train'].includes(expr) && !blink) {
      if (expr === 'play') {
        roundEye(-1, 1.08, true);
        roundEye(1, 1.08, true);
        return;
      }
      roundEye(-1, 1, false);
      roundEye(1, 1, false);
      if (expr === 'train') {
        g.strokeStyle = ink;
        g.lineWidth = lw * 0.9;
        g.lineCap = 'round';
        for (const side of [-1, 1]) {
          g.beginPath();
          g.moveTo(side * eyeX - eyeR * 1.15, eyeY - eyeR * 2.1 - side * eyeR * 0.35);
          g.lineTo(side * eyeX + eyeR * 1.15, eyeY - eyeR * 1.55 + side * eyeR * 0.35);
          g.stroke();
        }
      }
    } else if (['happy', 'eating', 'walk'].includes(expr)) {
      arcEye(-1, true);
      arcEye(1, true);
    } else if (['sleep', 'bath', 'peek'].includes(expr)) {
      arcEye(-1, false);
      arcEye(1, false);
    } else if (['sad', 'hungry', 'tired'].includes(expr)) {
      const droop = expr === 'tired' ? 1.25 : 1;
      roundEye(-1, 0.92, false);
      roundEye(1, 0.92, false);
      // 上眼皮（用身体颜色盖住眼睛上半部，形成没精神的下垂眼）
      g.fillStyle = tone.mid;
      for (const side of [-1, 1]) {
        g.beginPath();
        g.ellipse(side * eyeX + lookX * 0.6, eyeY - eyeR * (0.95 * droop) + lookY * 0.4, eyeR * 1.5, eyeR * (0.8 * droop), side * 0.22, 0, TAU);
        g.fill();
      }
      // 补一点眼睛下半部高光
      g.fillStyle = 'rgba(255,255,255,.7)';
      for (const side of [-1, 1]) {
        g.beginPath();
        g.arc(side * eyeX + lookX - eyeR * 0.3, eyeY + lookY + eyeR * 0.48, eyeR * 0.24, 0, TAU);
        g.fill();
      }
    } else if (expr === 'grad') {
      for (const side of [-1, 1]) {
        g.fillStyle = '#5a3a2a';
        starPath(g, side * eyeX, eyeY, eyeR * 1.35, 0.46);
        g.fill();
        g.fillStyle = '#ffe9a8';
        starPath(g, side * eyeX, eyeY, eyeR * 0.95, 0.46);
        g.fill();
        g.fillStyle = '#fff';
        g.beginPath();
        g.arc(side * eyeX - eyeR * 0.3, eyeY - eyeR * 0.3, eyeR * 0.2, 0, TAU);
        g.fill();
      }
    }
  };
  eyesOpen();
  if (blink && ['normal', 'dirty', 'play', 'train'].includes(expr)) {
    g.strokeStyle = ink;
    g.lineWidth = lw;
    g.lineCap = 'round';
    for (const side of [-1, 1]) {
      g.beginPath();
      g.moveTo(side * eyeX - eyeR, eyeY + eyeR * 0.25);
      g.lineTo(side * eyeX + eyeR, eyeY + eyeR * 0.25);
      g.stroke();
    }
  }

  // 嘴
  const mouthY = r * 0.26;
  const drawMouth = () => {
    g.strokeStyle = ink;
    g.lineWidth = lw * 0.9;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    if (expr === 'happy' || expr === 'play' || expr === 'walk' || expr === 'grad') {
      g.fillStyle = '#743b32';
      g.beginPath();
      g.moveTo(-r * 0.16, mouthY - r * 0.02);
      g.quadraticCurveTo(0, mouthY + r * 0.24, r * 0.16, mouthY - r * 0.02);
      g.closePath();
      g.fill();
      g.fillStyle = '#ff9aa2';
      g.beginPath();
      g.ellipse(0, mouthY + r * 0.11, r * 0.075, r * 0.045, 0, 0, TAU);
      g.fill();
    } else if (expr === 'eating') {
      const open = 0.08 + Math.abs(Math.sin(t * 9)) * 0.06;
      g.fillStyle = '#743b32';
      g.beginPath();
      g.ellipse(0, mouthY + r * 0.02, r * 0.085, r * open, 0, 0, TAU);
      g.fill();
      g.fillStyle = '#ff9aa2';
      g.beginPath();
      g.ellipse(0, mouthY + r * (0.02 + open * 0.4), r * 0.045, r * 0.025, 0, 0, TAU);
      g.fill();
      // 腮帮子鼓鼓
      g.fillStyle = rgba('#fff3e4', 0.72);
      g.beginPath();
      g.arc(-r * 0.56, r * 0.22, r * 0.13 + open * r * 0.25, 0, TAU);
      g.arc(r * 0.56, r * 0.22, r * 0.13 + open * r * 0.25, 0, TAU);
      g.fill();
      g.fillStyle = 'rgba(180, 120, 80, 0.5)';
      for (const [ox, oy] of [[-r * 0.3, r * 0.24], [r * 0.32, r * 0.3]]) {
        g.beginPath();
        g.arc(ox, oy, r * 0.028, 0, TAU);
        g.fill();
      }
    } else if (expr === 'bath' || expr === 'sleep' || expr === 'peek') {
      g.fillStyle = '#743b32';
      g.beginPath();
      g.ellipse(0, mouthY, r * 0.065, r * 0.075, 0, 0, TAU);
      g.fill();
    } else if (expr === 'tired') {
      g.fillStyle = '#743b32';
      g.beginPath();
      g.ellipse(0, mouthY + r * 0.03, r * 0.1, r * 0.13, 0, 0, TAU);
      g.fill();
    } else if (expr === 'sad' || expr === 'hungry') {
      g.beginPath();
      g.moveTo(-r * 0.13, mouthY + r * 0.1);
      g.quadraticCurveTo(0, mouthY - r * 0.08, r * 0.13, mouthY + r * 0.1);
      g.stroke();
    } else if (expr === 'train') {
      g.beginPath();
      g.moveTo(-r * 0.11, mouthY + r * 0.03);
      g.quadraticCurveTo(0, mouthY + r * 0.12, r * 0.11, mouthY + r * 0.03);
      g.stroke();
    } else {
      g.beginPath();
      g.moveTo(-r * 0.14, mouthY);
      g.quadraticCurveTo(0, mouthY + r * 0.15, r * 0.14, mouthY);
      g.stroke();
    }
  };
  drawMouth();

  // ---------------- 头顶小芽 / 叶子 ----------------
  const sway = Math.sin(t * 1.8) * 0.14 + (expr === 'happy' || expr === 'play' ? 0.12 : 0) + (expr === 'bath' ? Math.sin(t * 8) * 0.1 : 0);
  g.save();
  g.translate(0, -r * 0.93);
  g.rotate(sway);
  g.strokeStyle = '#6fbf8e';
  g.lineWidth = Math.max(2.4, r * 0.07);
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(0, r * 0.06);
  g.quadraticCurveTo(r * 0.05, -r * 0.12, r * 0.02, -r * 0.24);
  g.stroke();
  if (stage === 1) {
    g.save();
    g.translate(r * 0.02, -r * 0.24);
    g.rotate(-0.35);
    leafPath(g, r * 0.11, 0, r * 0.17, r * 0.085, 0);
    g.fillStyle = '#8fe3b0';
    g.fill();
    g.restore();
  } else {
    for (const [side, len, rot] of [[-1, 0.17, -0.55], [1, 0.2, 0.5]]) {
      g.save();
      g.translate(r * 0.02, -r * 0.24);
      g.rotate(rot);
      leafPath(g, r * 0.1 * len * 5 * 0.6, 0, r * len, r * len * 0.52, 0);
      g.fillStyle = side < 0 ? '#7fd6a4' : '#95e7b9';
      g.fill();
      g.strokeStyle = 'rgba(52, 110, 84, 0.3)';
      g.lineWidth = 1.1;
      g.stroke();
      g.restore();
    }
  }
  if (stage >= 4 || expr === 'grad') {
    g.save();
    g.shadowColor = 'rgba(255, 214, 120, 0.9)';
    g.shadowBlur = 12;
    g.fillStyle = '#ffd166';
    starPath(g, r * 0.02, -r * 0.37, Math.max(4, r * 0.095), 0.45);
    g.fill();
    g.restore();
  }
  g.restore();

  // 星团光环
  if (stage >= 4) {
    g.save();
    g.strokeStyle = rgba('#ffe29a', 0.8);
    g.lineWidth = Math.max(2, r * 0.045);
    g.shadowColor = 'rgba(255, 214, 120, 0.85)';
    g.shadowBlur = 14;
    g.beginPath();
    g.ellipse(0, -r * 1.22, r * 0.58, r * 0.16, Math.sin(t * 1.2) * 0.12, 0, TAU);
    g.stroke();
    g.shadowBlur = 0;
    for (let k = 0; k < 3; k += 1) {
      const a = t * 1.1 + (k * TAU) / 3;
      g.fillStyle = 'rgba(255, 236, 170, 0.9)';
      starPath(g, Math.cos(a) * r * 0.66, -r * 1.22 + Math.sin(a) * r * 0.18, Math.max(2.4, r * 0.055), 0.44);
      g.fill();
    }
    g.restore();
  }

  // 毕业小皇冠
  if (expr === 'grad') {
    g.save();
    g.translate(0, -r * 0.86);
    g.fillStyle = '#ffd166';
    g.strokeStyle = '#c98a2e';
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(-r * 0.3, 0);
    g.lineTo(-r * 0.36, -r * 0.26);
    g.lineTo(-r * 0.14, -r * 0.12);
    g.lineTo(0, -r * 0.34);
    g.lineTo(r * 0.14, -r * 0.12);
    g.lineTo(r * 0.36, -r * 0.26);
    g.lineTo(r * 0.3, 0);
    g.closePath();
    g.fill();
    g.stroke();
    g.fillStyle = '#ff6f9c';
    g.beginPath();
    g.arc(0, -r * 0.1, r * 0.045, 0, TAU);
    g.fill();
    g.restore();
  }

  // 二阶段起的双色小领巾（珊瑚粉 + 电青 = 两位家长）
  if (stage >= 2) {
    g.save();
    g.translate(0, r * 0.56);
    g.fillStyle = P_COLORS[0];
    g.beginPath();
    g.moveTo(-r * 0.05, 0);
    g.quadraticCurveTo(-r * 0.3, r * 0.02, -r * 0.42, r * 0.26);
    g.quadraticCurveTo(-r * 0.2, r * 0.24, -r * 0.03, r * 0.1);
    g.closePath();
    g.fill();
    g.fillStyle = P_COLORS[1];
    g.beginPath();
    g.moveTo(r * 0.05, 0);
    g.quadraticCurveTo(r * 0.3, r * 0.02, r * 0.42, r * 0.26);
    g.quadraticCurveTo(r * 0.2, r * 0.24, r * 0.03, r * 0.1);
    g.closePath();
    g.fill();
    g.fillStyle = '#fff4e0';
    g.strokeStyle = '#c98a5a';
    g.lineWidth = 1.4;
    g.beginPath();
    g.arc(0, r * 0.06, r * 0.1, 0, TAU);
    g.fill();
    g.stroke();
    g.restore();
    if (stage >= 3) {
      g.save();
      g.translate(0, r * 0.68);
      g.rotate(Math.sin(t * 1.6) * 0.12);
      g.fillStyle = '#ffd166';
      g.strokeStyle = '#c98a2e';
      g.lineWidth = 1.4;
      g.beginPath();
      g.arc(0, 0, r * 0.095, 0, TAU);
      g.fill();
      g.stroke();
      g.fillStyle = '#b27a2c';
      g.beginPath();
      g.arc(0, r * 0.025, r * 0.03, 0, TAU);
      g.fill();
      g.restore();
    }
  }

  // ---------------- 小手臂 ----------------
  const armLift = peek ? 0 : (m.armUp || (expr === 'happy' || expr === 'play' || expr === 'grad' ? 1 : 0));
  const armY = r * 0.2 - armLift * r * 0.34;
  const armX = r * 0.99;
  g.fillStyle = tone.lo;
  g.strokeStyle = 'rgba(150, 88, 55, 0.26)';
  g.lineWidth = Math.max(1.4, r * 0.028);
  for (const side of [-1, 1]) {
    g.save();
    g.translate(side * armX, armY);
    g.rotate(side * (0.35 - armLift * 0.9));
    g.beginPath();
    g.ellipse(0, 0, r * 0.2, r * 0.13, 0, 0, TAU);
    g.fill();
    g.stroke();
    g.restore();
  }
  if (peek) {
    // 捂住眼睛的小手
    g.fillStyle = tone.mid;
    g.strokeStyle = 'rgba(150, 88, 55, 0.28)';
    g.lineWidth = Math.max(1.4, r * 0.028);
    for (const side of [-1, 1]) {
      g.beginPath();
      g.ellipse(side * eyeX, eyeY, r * 0.21, r * 0.16, side * 0.2, 0, TAU);
      g.fill();
      g.stroke();
    }
  }

  // ---------------- 动作小道具 / 特效（团子坐标系内） ----------------
  drawPetProps(g, fx, r, expr, t, tone);

  g.restore();

  // Zzz（睡觉）
  if (expr === 'sleep') {
    g.save();
    g.fillStyle = 'rgba(255, 244, 214, 0.9)';
    g.font = `800 ${Math.max(11, r * 0.24)}px ${FONT_DISPLAY}`;
    for (let i = 0; i < 3; i += 1) {
      const k = (t * 0.5 + i * 0.33) % 1;
      g.globalAlpha = Math.sin(k * Math.PI) * 0.9;
      g.fillText('z', x + r * 0.55 + k * r * 0.55, y - r * 0.9 - k * r * 1.1);
    }
    g.restore();
  }
}

function drawFood(g, x, y, size, choice) {
  g.save();
  g.translate(x, y);
  if (choice === 'soup') {
    g.fillStyle = '#ffb15c';
    g.strokeStyle = '#b86b3d';
    g.lineWidth = Math.max(1.4, size * 0.12);
    g.beginPath();
    g.arc(0, 0, size, 0, Math.PI);
    g.closePath();
    g.fill();
    g.stroke();
    g.fillStyle = '#ffd28a';
    g.beginPath();
    g.ellipse(0, 0, size, size * 0.28, 0, 0, TAU);
    g.fill();
  } else if (choice === 'pudding') {
    g.fillStyle = '#ffe08a';
    g.strokeStyle = '#c98a5a';
    g.lineWidth = Math.max(1.4, size * 0.12);
    g.beginPath();
    g.moveTo(-size * 0.85, size * 0.65);
    g.lineTo(-size * 0.58, -size * 0.45);
    g.quadraticCurveTo(0, -size * 0.95, size * 0.58, -size * 0.45);
    g.lineTo(size * 0.85, size * 0.65);
    g.closePath();
    g.fill();
    g.stroke();
    g.fillStyle = '#ffb38a';
    g.beginPath();
    g.ellipse(0, -size * 0.42, size * 0.52, size * 0.2, 0, 0, TAU);
    g.fill();
  } else {
    g.fillStyle = '#fffaf1';
    g.strokeStyle = '#c98a5a';
    g.lineWidth = Math.max(1.4, size * 0.12);
    g.beginPath();
    g.moveTo(0, -size * 0.95);
    g.lineTo(size * 0.95, size * 0.7);
    g.quadraticCurveTo(size * 0.95, size, size * 0.6, size);
    g.lineTo(-size * 0.6, size);
    g.quadraticCurveTo(-size * 0.95, size, -size * 0.95, size * 0.7);
    g.closePath();
    g.fill();
    g.stroke();
    g.fillStyle = '#41523c';
    g.fillRect(-size * 0.34, size * 0.2, size * 0.68, size * 0.66);
  }
  g.restore();
}

function drawNoteShape(g, x, y, size, color, rot) {
  g.save();
  g.translate(x, y);
  g.rotate(rot);
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(-size * 0.18, size * 0.3, size * 0.34, size * 0.25, -0.35, 0, TAU);
  g.fill();
  g.fillRect(-size * 0.02, -size * 0.62, size * 0.12, size * 0.9);
  g.beginPath();
  g.moveTo(size * 0.1, -size * 0.6);
  g.quadraticCurveTo(size * 0.6, -size * 0.5, size * 0.5, -size * 0.12);
  g.quadraticCurveTo(size * 0.42, -size * 0.36, size * 0.1, -size * 0.34);
  g.closePath();
  g.fill();
  g.restore();
}

function drawPetProps(g, fx, r, expr, t, tone) {
  const a = fx.anim;
  if (!a) return;
  const tt = a.t;
  const choice = a.choice;

  if (a.action === 'feed') {
    if (tt < 0.74) {
      const k = clamp(tt / 0.64, 0, 1);
      const sx = r * 2.2;
      const sy = r * 1.3;
      const ex = 0;
      const ey = r * 0.3;
      const cx = r * 1.15;
      const cy = -r * 0.8;
      const x = (1 - k) * (1 - k) * sx + 2 * (1 - k) * k * cx + k * k * ex;
      const y = (1 - k) * (1 - k) * sy + 2 * (1 - k) * k * cy + k * k * ey;
      drawFood(g, x, y, r * 0.34 * (1 - k * 0.22), choice);
      if (choice !== 'riceball') {
        // 热气
        g.save();
        g.strokeStyle = 'rgba(255, 255, 255, 0.55)';
        g.lineWidth = Math.max(1.4, r * 0.03);
        g.lineCap = 'round';
        for (let i = 0; i < 2; i += 1) {
          g.beginPath();
          g.moveTo(x - r * 0.1 + i * r * 0.2, y - r * 0.3 + Math.sin(t * 6 + i) * 3);
          g.quadraticCurveTo(x + r * 0.02 + i * r * 0.2, y - r * 0.5, x - r * 0.08 + i * r * 0.2, y - r * 0.66);
          g.stroke();
        }
        g.restore();
      }
    }
  } else if (a.action === 'bath') {
    const foamA = clamp(Math.min(tt / 0.35, (2.1 - tt) / 0.5), 0, 1);
    if (foamA > 0.02) {
      g.save();
      g.globalAlpha = foamA;
      g.fillStyle = '#ffffff';
      const puffs = [[-r * 0.58, -r * 0.86, r * 0.34], [r * 0.05, -r * 0.98, r * 0.4], [r * 0.6, -r * 0.78, r * 0.3], [-r * 0.9, -r * 0.28, r * 0.25], [r * 0.92, -r * 0.2, r * 0.24], [-r * 0.2, -r * 0.42, r * 0.22], [r * 0.32, -r * 0.46, r * 0.2]];
      for (let i = 0; i < puffs.length; i += 1) {
        const [px, py, pr] = puffs[i];
        const wob = Math.sin(t * 3 + i) * 2;
        g.beginPath();
        g.arc(px + wob, py, pr * (0.85 + 0.15 * Math.sin(t * 2.4 + i)), 0, TAU);
        g.fill();
      }
      g.globalAlpha = foamA * 0.7;
      g.fillStyle = 'rgba(191, 239, 255, 0.85)';
      for (let i = 0; i < 4; i += 1) {
        g.beginPath();
        g.arc(-r * 0.7 + i * r * 0.45, -r * 0.7 - Math.sin(t * 2 + i) * 3, r * 0.09 + i * r * 0.01, 0, TAU);
        g.fill();
      }
      g.restore();
    }
    if (choice === 'shower') {
      g.save();
      g.strokeStyle = 'rgba(180, 236, 255, 0.75)';
      g.lineWidth = Math.max(1.6, r * 0.035);
      g.lineCap = 'round';
      g.setLineDash([r * 0.18, r * 0.16]);
      g.lineDashOffset = -t * r * 3.2;
      for (let i = 0; i < 3; i += 1) {
        g.beginPath();
        g.moveTo(r * (0.2 + i * 0.26), -r * 2.0);
        g.lineTo(r * (0.1 + i * 0.26), -r * 0.95);
        g.stroke();
      }
      g.restore();
    }
    if (choice === 'milk') {
      g.save();
      g.fillStyle = rgba('#ffb3c8', 0.85);
      for (let i = 0; i < 4; i += 1) {
        const k = (tt * 0.55 + i * 0.27) % 1;
        const px = -r * 1.1 + i * r * 0.7 + Math.sin(t * 2 + i) * r * 0.12;
        const py = -r * 1.9 + k * r * 1.5;
        g.save();
        g.translate(px, py);
        g.rotate(Math.sin(t * 3 + i) * 0.6);
        g.beginPath();
        g.ellipse(0, 0, r * 0.1, r * 0.05, 0, 0, TAU);
        g.fill();
        g.restore();
      }
      g.restore();
    }
  } else if (a.action === 'play') {
    if (choice === 'yarn') {
      const bx = Math.cos(tt * 3.1) * r * 1.35;
      const by = r * 0.68 + Math.abs(Math.sin(tt * 3.1)) * -r * 0.42;
      g.save();
      g.strokeStyle = 'rgba(224, 106, 143, 0.75)';
      g.lineWidth = Math.max(1.4, r * 0.03);
      g.beginPath();
      g.moveTo(bx, by);
      g.quadraticCurveTo(bx * 0.5 + r * 0.2, by + r * 0.5, r * 0.4, r * 0.6);
      g.stroke();
      g.beginPath();
      g.arc(bx, by, r * 0.26, 0, TAU);
      g.fillStyle = '#ffb3c8';
      g.fill();
      g.strokeStyle = 'rgba(224, 106, 143, 0.85)';
      g.lineWidth = Math.max(1.4, r * 0.028);
      g.stroke();
      g.beginPath();
      g.arc(bx, by, r * 0.15, 0.4 + tt * 2, 2.8 + tt * 2);
      g.stroke();
      g.beginPath();
      g.arc(bx, by, r * 0.07, 2.6 + tt * 2, 5.2 + tt * 2);
      g.stroke();
      g.restore();
    } else if (choice === 'musicbox') {
      g.save();
      g.translate(r * 1.35, r * 0.72);
      g.fillStyle = '#ffd28a';
      g.strokeStyle = '#b86b3d';
      g.lineWidth = Math.max(1.6, r * 0.035);
      roundRect(g, -r * 0.3, -r * 0.28, r * 0.6, r * 0.42, r * 0.08);
      g.fill();
      g.stroke();
      g.beginPath();
      g.moveTo(-r * 0.3, -r * 0.28);
      g.lineTo(-r * 0.18, -r * 0.42);
      g.lineTo(r * 0.38, -r * 0.42);
      g.lineTo(r * 0.3, -r * 0.28);
      g.closePath();
      g.fillStyle = '#ffe4b0';
      g.fill();
      g.stroke();
      g.fillStyle = '#b86b3d';
      g.beginPath();
      g.arc(0, r * 0.02, r * 0.06, 0, TAU);
      g.fill();
      g.restore();
    }
  } else if (a.action === 'train') {
    if (choice === 'cards') {
      const show = clamp(Math.min((tt - 0.25) / 0.25, (2.0 - tt) / 0.3), 0, 1);
      if (show > 0.02) {
        g.save();
        g.globalAlpha = show;
        g.translate(r * 1.0, -r * 1.35 + Math.sin(tt * 3) * r * 0.06);
        g.rotate(-0.12 + Math.sin(tt * 2.4) * 0.05);
        g.shadowColor = 'rgba(40, 20, 10, 0.28)';
        g.shadowBlur = 10;
        roundRect(g, -r * 0.32, -r * 0.42, r * 0.64, r * 0.84, r * 0.08);
        g.fillStyle = '#fffaf1';
        g.fill();
        g.shadowBlur = 0;
        g.strokeStyle = '#c98a5a';
        g.lineWidth = Math.max(1.6, r * 0.035);
        g.stroke();
        g.fillStyle = '#6b4633';
        g.font = `900 ${Math.max(13, r * 0.44)}px ${FONT_CN}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('家', 0, r * 0.02);
        g.restore();
      }
    } else if (choice === 'ball') {
      const by = -r * 1.22 - Math.abs(Math.sin(tt * 5.4)) * r * 0.4;
      g.save();
      g.translate(r * 0.15, by);
      g.beginPath();
      g.arc(0, 0, r * 0.23, 0, TAU);
      g.fillStyle = '#fffaf1';
      g.fill();
      g.strokeStyle = '#c98a5a';
      g.lineWidth = Math.max(1.5, r * 0.035);
      g.stroke();
      g.strokeStyle = P_COLORS[1];
      g.lineWidth = Math.max(1.8, r * 0.045);
      g.beginPath();
      g.arc(0, 0, r * 0.14, 0.4, 2.7);
      g.stroke();
      g.strokeStyle = P_COLORS[0];
      g.beginPath();
      g.arc(0, 0, r * 0.14, 3.5, 5.8);
      g.stroke();
      g.restore();
    }
  } else if (a.action === 'walk') {
    // 小包袱
    g.save();
    g.translate(r * 0.98, -r * 0.62 + Math.sin(tt * 14) * r * 0.05);
    g.rotate(0.35 + Math.sin(tt * 7) * 0.08);
    g.strokeStyle = '#a86f4f';
    g.lineWidth = Math.max(2, r * 0.04);
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(-r * 0.5, r * 0.28);
    g.lineTo(r * 0.36, -r * 0.26);
    g.stroke();
    g.fillStyle = '#ffd28a';
    g.strokeStyle = '#b86b3d';
    g.lineWidth = Math.max(1.4, r * 0.03);
    g.beginPath();
    g.arc(-r * 0.36, r * 0.34, r * 0.2, 0, TAU);
    g.fill();
    g.stroke();
    g.restore();
  }
  void expr;
  void tone;
}

/* ============================================================================
 * 粒子绘制
 * ========================================================================== */
function drawParticles(g, fx) {
  const t = fx.time;
  for (const p of fx.particles) {
    const k = clamp(p.life / p.max, 0, 1);
    const alpha = clamp(k * 1.6, 0, 1) * (p.alpha ?? 1);
    g.save();
    g.globalAlpha = alpha;
    switch (p.type) {
      case 'heart': {
        heartPath(g, p.x, p.y, p.size);
        g.fillStyle = p.color;
        g.fill();
        break;
      }
      case 'star': {
        g.translate(p.x, p.y);
        g.rotate(p.rot);
        g.fillStyle = p.color;
        starPath(g, 0, 0, p.size, 0.44);
        g.fill();
        break;
      }
      case 'spark': {
        g.translate(p.x, p.y);
        g.rotate(p.rot);
        g.fillStyle = p.color;
        g.shadowColor = p.color;
        g.shadowBlur = 10;
        starPath(g, 0, 0, p.size, 0.38, 4);
        g.fill();
        break;
      }
      case 'bubble': {
        g.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        g.fillStyle = 'rgba(191, 239, 255, 0.28)';
        g.lineWidth = 1.6;
        g.beginPath();
        g.arc(p.x, p.y, p.size, 0, TAU);
        g.fill();
        g.stroke();
        g.fillStyle = 'rgba(255,255,255,.9)';
        g.beginPath();
        g.arc(p.x - p.size * 0.34, p.y - p.size * 0.34, p.size * 0.22, 0, TAU);
        g.fill();
        break;
      }
      case 'dot': {
        g.fillStyle = p.color;
        g.beginPath();
        g.arc(p.x, p.y, p.size, 0, TAU);
        g.fill();
        break;
      }
      case 'coin': {
        g.translate(p.x, p.y);
        g.rotate(Math.sin(t * 4 + p.phase) * 0.3);
        g.fillStyle = '#ffd166';
        g.strokeStyle = '#e0a23a';
        g.lineWidth = 1.6;
        g.beginPath();
        g.arc(0, 0, p.size, 0, TAU);
        g.fill();
        g.stroke();
        g.fillStyle = '#fff3c4';
        starPath(g, 0, 0, p.size * 0.52, 0.44);
        g.fill();
        break;
      }
      case 'leaf': {
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.rot);
        g.fillStyle = p.color;
        g.beginPath();
        g.moveTo(-p.size, 0);
        g.quadraticCurveTo(0, -p.size * 0.7, p.size, 0);
        g.quadraticCurveTo(0, p.size * 0.7, -p.size, 0);
        g.fill();
        g.restore();
        break;
      }
      case 'note': {
        drawNoteShape(g, p.x, p.y, p.size, p.color, Math.sin(t * 3 + p.phase) * 0.25);
        break;
      }
      case 'firefly': {
        g.shadowColor = 'rgba(255, 231, 160, 0.95)';
        g.shadowBlur = 12;
        g.fillStyle = p.color;
        g.beginPath();
        g.arc(p.x, p.y, p.size, 0, TAU);
        g.fill();
        g.shadowBlur = 0;
        g.globalAlpha = alpha * 0.28;
        g.beginPath();
        g.arc(p.x, p.y, p.size * 3.4, 0, TAU);
        g.fill();
        break;
      }
      case 'dust': {
        g.fillStyle = p.color;
        g.beginPath();
        g.arc(p.x, p.y, p.size, 0, TAU);
        g.fill();
        break;
      }
      case 'ring': {
        const prog = 1 - k;
        g.strokeStyle = p.color;
        g.lineWidth = 2.5;
        g.globalAlpha = alpha * 0.7;
        g.beginPath();
        g.arc(p.x, p.y, p.size + prog * 64, 0, TAU);
        g.stroke();
        break;
      }
      case 'confetti': {
        g.translate(p.x, p.y);
        g.rotate(p.rot);
        g.fillStyle = p.color;
        g.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        break;
      }
      case 'tag': {
        const size = p.size || 13;
        g.font = `800 ${size}px ${FONT_CN}`;
        const tw = g.measureText(p.text).width;
        const padX = 10;
        const h = size + 10;
        roundRect(g, p.x - tw / 2 - padX, p.y - h / 2, tw + padX * 2, h, h / 2);
        g.fillStyle = 'rgba(255, 250, 242, 0.94)';
        g.shadowColor = 'rgba(40, 20, 10, 0.22)';
        g.shadowBlur = 8;
        g.shadowOffsetY = 3;
        g.fill();
        g.shadowColor = 'transparent';
        g.strokeStyle = p.color;
        g.lineWidth = 2;
        g.stroke();
        g.fillStyle = p.color;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(p.text, p.x, p.y + 0.5);
        break;
      }
      case 'text': {
        g.font = `900 ${p.size || 17}px ${FONT_CN}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.lineWidth = 4;
        g.strokeStyle = 'rgba(255, 250, 242, 0.92)';
        g.strokeText(p.text, p.x, p.y);
        g.fillStyle = p.color;
        g.fillText(p.text, p.x, p.y);
        break;
      }
      default:
        break;
    }
    g.restore();
  }
}

function drawVignette(g, fx) {
  const L = fx.layout;
  const P = fx.palette;
  const vg = g.createRadialGradient(L.w / 2, L.h * 0.48, Math.min(L.w, L.h) * 0.32, L.w / 2, L.h * 0.5, Math.max(L.w, L.h) * 0.78);
  vg.addColorStop(0, 'rgba(20, 10, 20, 0)');
  vg.addColorStop(1, `rgba(20, 10, 24, ${0.16 + P.dark * 0.24})`);
  g.fillStyle = vg;
  g.fillRect(0, 0, L.w, L.h);
}

/* ============================================================================
 * 每帧更新 & 绘制
 * ========================================================================== */
function stepParticles(fx, dt) {
  for (let i = fx.particles.length - 1; i >= 0; i -= 1) {
    const p = fx.particles[i];
    p.life -= dt;
    if (p.life <= 0) {
      fx.particles.splice(i, 1);
      continue;
    }
    const elapsed = p.max - p.life;
    p.x += (p.vx + (p.sway ? Math.sin(elapsed * p.swayFreq * 2 + p.phase) * p.sway : 0)) * dt;
    p.y += p.vy * dt;
    p.vy += p.g * dt;
    p.rot += p.vr * dt;
  }
}

function updateScene(fx, dt) {
  fx.time += dt;
  // 调色板过渡
  if (fx.palT < 1) {
    fx.palT = Math.min(1, fx.palT + dt / 0.85);
    fx.palette = mixPalette(fx.palFrom, fx.palTo, easeInOut(fx.palT));
  }
  // 眨眼
  if (fx.time > fx.nextBlink) {
    fx.blinkStart = fx.time;
    fx.nextBlink = fx.time + 2.2 + Math.random() * 3.2;
  }
  // 目光
  const pointerActive = fx.time - fx.pointerAt < 3.5;
  let tx;
  let ty;
  if (pointerActive) {
    tx = fx.targetLook.x;
    ty = fx.targetLook.y;
  } else if (fx.anim) {
    tx = 0.3;
    ty = 0.2;
  } else {
    tx = Math.sin(fx.time * 0.55) * 0.32;
    ty = Math.sin(fx.time * 0.4 + 1) * 0.14;
  }
  fx.look.x += (clamp(tx, -1, 1) - fx.look.x) * Math.min(1, dt * 6);
  fx.look.y += (clamp(ty, -1, 1) - fx.look.y) * Math.min(1, dt * 6);
  // 压扁回弹
  if (fx.petSquish > 0) fx.petSquish = Math.max(0, fx.petSquish - dt * 2.4);
  // 动作时间轴：页面被切到后台时 rAF 会暂停，但真实时间仍在走；
  // 回到前台时如果这个动作早就该播完了，就直接丢掉，避免「幽灵道具」卡在团子脸上。
  if (fx.anim && fx.anim.wallStart && performance.now() - fx.anim.wallStart > fx.anim.dur * 1000 + 800) {
    fx.anim = null;
  }
  const a = fx.anim;
  if (a) {
    const prev = a.t;
    a.t += dt;
    if (prev < 0.62 && a.t >= 0.62) {
      const p = petAnchor(fx);
      if (a.action === 'feed') {
        spawnCrumbs(fx, p.x, p.y + p.r * 0.28, 7, a.choice === 'pudding' ? '#ffe08a' : a.choice === 'soup' ? '#ffb15c' : '#f4d3a5');
        spawnHearts(fx, p.x, p.y - p.r * 0.4, 3, 40);
      } else if (a.action === 'bath') {
        spawnBubbles(fx, p.x, p.y - p.r * 0.4, 8, p.r * 1.0);
      } else if (a.action === 'play') {
        spawnHearts(fx, p.x, p.y - p.r * 0.5, 4, 52);
        if (a.choice === 'musicbox') spawnNotes(fx, p.x, p.y - p.r * 0.5, 4);
      } else if (a.action === 'train') {
        spawnStars(fx, p.x, p.y - p.r * 0.7, 7, 60);
      } else if (a.action === 'walk') {
        spawnLeaves(fx, p.x + p.r * 0.8, p.y - p.r * 0.2, 4);
      }
    }
    if (a.action === 'bath') {
      a._bub = (a._bub || 0) + dt;
      if (a._bub > 0.11 && a.t < 2.0) {
        a._bub = 0;
        const p = petAnchor(fx);
        spawnBubbles(fx, p.x, p.y - p.r * 0.5, 1, p.r * 1.05);
      }
    }
    if (a.action === 'play' && a.choice !== 'musicbox') {
      a._heart = (a._heart || 0) + dt;
      if (a._heart > 0.5 && a.t < 1.8) {
        a._heart = 0;
        const p = petAnchor(fx);
        spawnHearts(fx, p.x, p.y - p.r * 0.5, 2, 46);
      }
    }
    if (a.action === 'walk') {
      a._leaf = (a._leaf || 0) + dt;
      if (a._leaf > 0.34 && a.t < 2.1) {
        a._leaf = 0;
        const p = petAnchor(fx);
        spawnLeaves(fx, p.x, p.y + p.r * 0.6, 2);
      }
      if (a.coinGain && !a._coin && a.t > 1.1) {
        a._coin = true;
        const p = petAnchor(fx);
        spawnCoins(fx, p.x + p.r * 0.6, p.y - p.r * 0.2, 4);
        spawnFloatText(fx, p.x + p.r * 0.8, p.y - p.r * 0.9, '捡到 1 金币', '#e0a23a', 15);
      }
    }
    if (a.action === 'train' && a.t > 1.3 && !a._burst) {
      a._burst = true;
      const p = petAnchor(fx);
      spawnStars(fx, p.x, p.y - p.r * 0.6, 9, 70);
      spawnFloatText(fx, p.x + p.r * 0.5, p.y - p.r * 1.5, '新本领 +1', '#c9892e', 15);
    }
    if (a.t > a.dur) fx.anim = null;
  }
  // 阶段突破
  if (fx.time < fx.stageBurstUntil) {
    fx.stageBurstAcc = (fx.stageBurstAcc || 0) + dt;
    if (fx.stageBurstAcc > 0.12) {
      fx.stageBurstAcc = 0;
      const p = petAnchor(fx);
      const a2 = Math.random() * TAU;
      const rr = p.r * (1.2 + Math.random() * 0.6);
      spawn(fx, {
        type: 'star', x: p.x + Math.cos(a2) * rr * 0.6, y: p.y + Math.sin(a2) * rr * 0.7,
        vx: Math.cos(a2) * 40, vy: -60 - Math.random() * 40, g: 30, life: 1.1, size: 5 + Math.random() * 6,
        color: pick(['#ffd166', '#ffb38a', '#fff3c4', '#ff9fb8']), rot: Math.random() * TAU, vr: rand(-4, 4),
      });
    }
  }
  // 环境粒子
  const L = fx.layout;
  const s = fx.snap || {};
  if (L) {
    fx.ambientAcc += dt;
    fx.heartAcc += dt;
    const playing = s.status === 'playing';
    if (fx.ambientAcc > 0.42) {
      fx.ambientAcc = 0;
      if (fx.palette.firefly > 0.25 && s.status !== 'menu' && s.status !== 'finished') spawnFireflies(fx, 1);
      if (fx.mode === 'day') spawnDust(fx, Math.random() < 0.6 ? 1 : 0);
      if (s.status === 'weekSettle') {
        spawn(fx, {
          type: 'star', x: rand(L.w * 0.1, L.w * 0.9), y: rand(L.h * 0.15, L.floorY),
          vx: rand(-8, 8), vy: rand(-16, -4), g: 0, life: rand(1.6, 2.8), size: rand(2.4, 5),
          color: pick(['#ffd166', '#fff3c4', '#ffb3c8']), rot: rand(0, TAU), vr: rand(-1.5, 1.5), sway: 10, swayFreq: 1.2,
        });
      }
      if (fx.grad) {
        fx.gradBurstAt += 0.42;
        if (fx.gradBurstAt > 0.72) {
          fx.gradBurstAt = 0;
          if (fx.particles.filter((p) => p.type === 'spark').length < 50) {
            spawnFirework(fx, rand(L.w * 0.18, L.w * 0.82), rand(L.h * 0.16, L.h * 0.42));
          }
          spawnConfetti(fx, 3);
        }
      }
    }
    if (playing && fx.heartAcc > 4.6 && !fx.anim && (s.pet?.mood ?? 0) >= 82) {
      fx.heartAcc = 0;
      const p = petAnchor(fx);
      spawnHearts(fx, p.x + rand(-p.r * 0.6, p.r * 0.6), p.y - p.r * 0.9, 1, 10);
    }
  }
  stepParticles(fx, dt);
}

function renderScene(g, fx) {
  if (!fx.layout || fx.w < 10 || fx.h < 10) return;
  const L = fx.layout;
  g.setTransform(fx.dpr, 0, 0, fx.dpr, 0, 0);
  g.clearRect(0, 0, fx.w, fx.h);
  g.save();
  g.beginPath();
  g.rect(0, 0, L.w, L.h);
  g.clip();
  drawWall(g, fx);
  drawWindow(g, fx);
  drawBunting(g, fx);
  drawMemoryWall(g, fx);
  drawShelf(g, fx);
  drawStarmobile(g, fx);
  drawFloor(g, fx);
  drawLightPools(g, fx);
  drawRug(g, fx);
  drawPlant(g, fx);
  drawYarnBasket(g, fx);
  drawNightlight(g, fx);
  drawPetShadow(g, fx);
  drawCushion(g, fx);
  drawPet(g, fx);
  drawParticles(g, fx);
  drawVignette(g, fx);
  // 地面粒子（脚印 / 落叶）已在粒子层里；此处补一层柔光
  const glow = g.createLinearGradient(0, 0, 0, L.h);
  glow.addColorStop(0, rgba('#fff6e6', 0.06));
  glow.addColorStop(0.5, 'rgba(255,255,255,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, L.w, L.h);
  g.restore();
}

/* ============================================================================
 * 渲染器入口
 * ========================================================================== */
export default {
  id: GAME_ID,
  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage) throw new Error('dumpling-home 需要 ctx.stage');
    const net = (ctx && ctx.net) || { sendInput() {}, serverNow: () => Date.now() };
    const mySlot = ctx.mySlot === 1 ? 1 : 0;
    const playerList = Array.isArray(ctx.players) ? ctx.players : [];
    const names = [0, 1].map((slot) => {
      const found = playerList.find((p) => p && p.slot === slot);
      return (found && typeof found.name === 'string' && found.name) || (slot === 0 ? '玩家一号' : '玩家二号');
    });
    const isTest = (() => {
      try {
        return new URLSearchParams(location.search).get('test') === '1';
      } catch {
        return false;
      }
    })();

    const fx = createSceneState();
    fx.mySlot = mySlot;
    fx.names = names;

    /* ------------------------------ DOM ------------------------------ */
    const root = document.createElement('div');
    root.className = 'dh-root';
    root.dataset.state = 'menu';
    const statIconHtml = Object.fromEntries(STAT_META.map((m) => [m.id, ICONS[m.icon]]));
    root.innerHTML = `
      <header class="dh-top">
        <div class="dh-brand">
          <span class="dh-brand__mark">${ICONS.dumpling}</span>
          <span class="dh-brand__name">团子小窝</span>
          <span class="dh-brand__en">DUMPLING HOME</span>
        </div>
        <div class="dh-hud">
          <div class="dh-hud__row dh-hud__row--main">
            <div class="dh-cal">
              <span class="dh-cal__week" data-dh="week">第 1 周</span>
              <span class="dh-cal__sep">·</span>
              <span class="dh-cal__day" data-dh="day">第 1 天</span>
              <span class="dh-weekdots" data-dh="weekdots" aria-hidden="true"></span>
            </div>
            <div class="dh-parents" data-dh="parents"></div>
            <div class="dh-chips">
              <span class="dh-chip dh-chip--coin" title="金币">${ICONS.coin}<b data-dh="coins">0</b><em>金币</em></span>
              <span class="dh-chip dh-chip--bond" title="默契值">${ICONS.bond}<b data-dh="bond">0</b><em>默契</em></span>
              <span class="dh-chip dh-chip--harmony" title="今日合拍次数">${ICONS.harmony}<b data-dh="harmony">0</b><em>合拍</em></span>
            </div>
          </div>
          <div class="dh-hud__row dh-hud__row--stats">
            ${STAT_META.map(
              (m) => `<div class="dh-stat" data-dh-stat="${m.id}" style="--st:${m.color}">
                <span class="dh-stat__icon">${statIconHtml[m.id]}</span>
                <span class="dh-stat__label">${m.label}</span>
                <b class="dh-stat__value" data-dh-stat-val="${m.id}">0</b>
                <span class="dh-stat__bar" role="progressbar" aria-label="${m.label}" aria-valuemin="0" aria-valuemax="100" data-dh-stat-barwrap="${m.id}"><i data-dh-stat-bar="${m.id}"></i></span>
                <span class="dh-stat__delta" data-dh-stat-delta="${m.id}" aria-hidden="true"></span>
              </div>`
            ).join('')}
          </div>
          <div class="dh-hud__row dh-hud__row--stage">
            <span class="dh-stagebadge" data-dh="stagebadge">${ICONS.star}<b data-dh="stage">幼团</b></span>
            <span class="dh-growth" title="成长值">
              <span class="dh-growth__text">成长 <b data-dh="growth">0 / 70</b></span>
              <span class="dh-growth__bar"><i data-dh="growthfill"></i></span>
            </span>
            <span class="dh-warn" data-dh="warn" hidden>${ICONS.warn}<span data-dh="warntext"></span></span>
          </div>
          <div class="dh-hud__row dh-hud__row--s2">
            <button type="button" class="dh-tool" data-dh="open-hub" aria-label="小窝商店与小窝手账">
              <span class="dh-tool__ico">${ICONS.coin}</span><span class="dh-tool__txt">商店 · 手账</span><em class="dh-tool__badge" data-dh="hub-badge" hidden></em>
            </button>
            <button type="button" class="dh-tool dh-tool--game" data-dh="open-game" aria-label="双人小游戏 团子接接乐">
              <span class="dh-tool__ico">${ICONS.harmony}</span><span class="dh-tool__txt">团子接接乐</span><em class="dh-tool__badge" data-dh="game-badge">今日可玩</em>
            </button>
            <span class="dh-persona" data-dh="persona" title="由照顾方式形成的性格倾向">
              <span class="dh-persona__lbl">性格</span><b data-dh="persona-name">刚见面</b><i data-dh="persona-talent"></i>
            </span>
          </div>
        </div>
      </header>
      <main class="dh-scene" data-dh="scene">
        <canvas class="dh-canvas" data-dh="canvas" aria-label="团子小窝的房间"></canvas>
        <div class="dh-bubble" data-dh="bubble" hidden><span data-dh="bubbletext"></span></div>
      </main>
      <footer class="dh-bottom">
        <div class="dh-feed" data-dh="feed">
          <p class="dh-feed__title">${ICONS.spark}<span>小窝动态</span></p>
          <div class="dh-feed__list" data-dh="feedlist" aria-live="polite"></div>
        </div>
        <div class="dh-actions" data-dh="actions" role="toolbar" aria-label="照顾团子">
          ${ACTION_IDS.map(
            (id, i) => `<button type="button" class="dh-btn dh-btn--${id}" data-dh="action-${id}" data-action-id="${id}" style="--act:${ACTION_META[id].color}" aria-label="${ACTION_META[id].label}">
              <span class="dh-btn__icon">${ICONS[id]}</span>
              <span class="dh-btn__label">${ACTION_META[id].label}</span>
              <span class="dh-btn__sub" data-dh="sub-${id}">−1 行动力</span>
              <kbd class="dh-btn__key">${i + 1}</kbd>
            </button>`
          ).join('')}
          <button type="button" class="dh-btn dh-btn--sleep" data-dh="sleep" style="--act:${ACTION_META.sleep.color}" aria-label="打烊睡觉">
            <span class="dh-btn__icon">${ICONS.sleep}</span>
            <span class="dh-btn__label">打烊睡觉</span>
            <span class="dh-btn__sub" data-dh="sub-sleep">用完行动力再睡</span>
            <kbd class="dh-btn__key">6</kbd>
          </button>
        </div>
      </footer>

      <div class="dh-night" data-dh="night" hidden>
        <div class="dh-night__sky" aria-hidden="true"><i class="dh-night__moon"></i><i class="dh-night__star dh-night__star--a"></i><i class="dh-night__star dh-night__star--b"></i><i class="dh-night__star dh-night__star--c"></i></div>
        <p class="dh-night__title">晚安，团子</p>
        <p class="dh-night__sub" data-dh="nightsub">小窝的灯熄了，星星替你们守夜</p>
        <div class="dh-night__zzz" aria-hidden="true"><span>Z</span><span>z</span><span>z</span></div>
      </div>

      <div class="dh-sheet" data-dh="sheet" hidden>
        <div class="dh-sheet__scrim" data-dh="sheet-scrim"></div>
        <div class="dh-sheet__card" role="dialog" aria-modal="true" aria-labelledby="dh-sheet-title">
          <div class="dh-sheet__head">
            <span class="dh-sheet__icon" data-dh="sheet-icon"></span>
            <div class="dh-sheet__titles">
              <h3 id="dh-sheet-title" data-dh="sheet-title">喂饭</h3>
              <p data-dh="sheet-hint"></p>
            </div>
            <button type="button" class="dh-sheet__close" data-dh="sheet-close" aria-label="关闭">${ICONS.close}</button>
          </div>
          <div class="dh-sheet__choices" data-dh="sheet-choices" role="group" aria-label="选择怎么做"></div>
          <p class="dh-sheet__foot">消耗 1 点行动力 · 今天还剩 <b data-dh="sheet-ap">3</b> 点 · 数字键 1–3 也可以选</p>
        </div>
      </div>

      <div class="dh-week" data-dh="week-overlay" hidden>
        <div class="dh-week__scrim"></div>
        <section class="dh-week__card" role="dialog" aria-modal="true" aria-labelledby="dh-week-title">
          <p class="dh-week__kicker">WEEKLY LETTER <i>✦</i> 周结算</p>
          <p class="dh-week__seal" data-dh="week-seal">WEEK 01</p>
          <h2 class="dh-week__title" id="dh-week-title" data-dh="week-title"></h2>
          <p class="dh-week__stage" data-dh="week-stage"></p>
          <p class="dh-week__summary" data-dh="week-summary"></p>
          <div class="dh-week__peek" data-dh="week-peek" hidden></div>
          <ul class="dh-week__notes" data-dh="week-notes"></ul>
          <div class="dh-week__memory" data-dh="week-memory" hidden>
            <span class="dh-week__memory-ico">${ICONS.spark}</span>
            <div><b data-dh="week-memory-title"></b><p data-dh="week-memory-text"></p></div>
          </div>
          <button type="button" class="dh-week__btn" data-dh="week-continue"><span data-dh="week-continue-text">收下成长 · 继续下一周</span>${ICONS.arrow}</button>
          <p class="dh-week__hint">两位家长任意一位点一下，就一起翻到下一周。</p>
        </section>
      </div>

      <div class="dh-finish" data-dh="epilogue" hidden>
        <div class="dh-finish__scrim"></div>
        <section class="dh-finish__card" role="dialog" aria-modal="true" aria-labelledby="dh-finish-title">
          <p class="dh-finish__kicker">GRADUATION <i>✦</i> 毕业纪念册</p>
          <h2 id="dh-finish-title" data-dh="finish-title">团子毕业礼</h2>
          <p class="dh-finish__ending" data-dh="finish-ending"></p>
          <p class="dh-finish__text" data-dh="finish-text"></p>
          <ul class="dh-finish__notes" data-dh="finish-notes"></ul>
          <div class="dh-finish__talent" data-dh="finish-talent" hidden></div>
          <div class="dh-finish__keeps" data-dh="finish-keeps" hidden></div>
          <div class="dh-finish__memories" data-dh="finish-memories"></div>
          <div class="dh-finish__actions">
            <button type="button" class="dh-week__btn" data-dh="finish-menu"><span>回到存档菜单</span>${ICONS.arrow}</button>
          </div>
          <p class="dh-finish__hint">想再养一只新的团子？回到存档菜单后，对这个存档位选「重新开始」。</p>
        </section>
      </div>

      <div class="dh-event" data-dh="event-overlay" hidden>
        <div class="dh-event__scrim"></div>
        <section class="dh-event__card" role="dialog" aria-modal="true" aria-labelledby="dh-event-title">
          <p class="dh-event__kicker">VISITOR <i>✦</i> 今日访客</p>
          <div class="dh-event__head">
            <span class="dh-event__icon" data-dh="event-icon" aria-hidden="true"></span>
            <div class="dh-event__titles">
              <span class="dh-event__guest" data-dh="event-guest"></span>
              <h2 id="dh-event-title" data-dh="event-title"></h2>
            </div>
          </div>
          <p class="dh-event__text" data-dh="event-text"></p>
          <div class="dh-event__choices" data-dh="event-choices" role="group" aria-label="怎么招待这位访客"></div>
          <button type="button" class="dh-event__skip" data-dh="event-skip">先不理会，让它自己逛</button>
          <p class="dh-event__hint">数字键 1–3 也可以选 · 没招待的访客今晚会自己离开</p>
        </section>
      </div>

      <div class="dh-hub" data-dh="hub" hidden>
        <div class="dh-hub__scrim" data-dh="hub-scrim"></div>
        <section class="dh-hub__card" role="dialog" aria-modal="true" aria-labelledby="dh-hub-title">
          <header class="dh-hub__head">
            <div class="dh-hub__titles">
              <p class="dh-hub__kicker">LITTLE NEST <i>✦</i> 小窝商店 &amp; 手账</p>
              <h2 id="dh-hub-title" data-dh="hub-title">小窝商店</h2>
            </div>
            <div class="dh-hub__tabs" role="tablist" aria-label="小窝商店与手账">
              <button type="button" class="dh-hub__tab is-active" role="tab" aria-selected="true" data-dh="hub-tab-shop">商店</button>
              <button type="button" class="dh-hub__tab" role="tab" aria-selected="false" data-dh="hub-tab-book">手账</button>
            </div>
            <button type="button" class="dh-hub__close" data-dh="hub-close" aria-label="关闭">${ICONS.close}</button>
          </header>
          <div class="dh-hub__bar">
            <span class="dh-hub__coins">${ICONS.coin}<b data-dh="hub-coins">0</b> 金币</span>
            <span class="dh-hub__tip" data-dh="hub-tip">升级让照顾更有效，消耗品随时能用，装饰摆进小窝。</span>
          </div>
          <div class="dh-hub__body" data-dh="hub-body"></div>
        </section>
      </div>

      <div class="dh-mg" data-dh="mg-overlay" hidden>
        <div class="dh-mg__scrim"></div>
        <section class="dh-mg__card" role="dialog" aria-modal="true" aria-labelledby="dh-mg-title">
          <header class="dh-mg__head">
            <div>
              <p class="dh-mg__kicker">CO-OP MINI GAME <i>✦</i> 双人小游戏</p>
              <h2 id="dh-mg-title">团子接接乐</h2>
            </div>
            <span class="dh-mg__round" data-dh="mg-round">第 1 / 6 拍</span>
          </header>
          <p class="dh-mg__how">圆点滑进发光的<b>甜蜜窗口</b>时，两位家长各拍一下！越接近窗口中央越准。<span data-dh="mg-talent"></span></p>
          <div class="dh-mg__stage" data-dh="mg-stage">
            <div class="dh-mg__track" data-dh="mg-track">
              <span class="dh-mg__zone" data-dh="mg-zone"></span>
              <span class="dh-mg__grace" data-dh="mg-grace"></span>
              <span class="dh-mg__marker" data-dh="mg-marker"></span>
              <span class="dh-mg__hit" data-dh="mg-hit"></span>
            </div>
            <div class="dh-mg__score">
              <span class="dh-mg__sc sl-me"><i></i>我 <b data-dh="mg-my">0</b></span>
              <span class="dh-mg__sc sl-opp"><i></i>搭档 <b data-dh="mg-opp">0</b></span>
              <span class="dh-mg__sc sl-sum">合计 <b data-dh="mg-total">0</b></span>
            </div>
          </div>
          <div class="dh-mg__pads">
            <button type="button" class="dh-mg__pad" data-dh="mg-tap"><span>拍拍团子！</span><small data-dh="mg-tap-sub">点一下就好</small></button>
            <div class="dh-mg__sidestate" data-dh="mg-sidestate" aria-live="polite"></div>
          </div>
          <p class="dh-mg__foot">每人每回合只能拍一次；两边都拍完或 1.5 秒到就结算这一拍。6 拍合计越高，金币、心情、成长和当天天赋越多。</p>
          <div class="dh-mg__result" data-dh="mg-result" hidden></div>
          <button type="button" class="dh-mg__close" data-dh="mg-close" hidden>回到小窝</button>
        </section>
      </div>

      <div class="dh-toasts" data-dh="toasts" aria-live="polite"></div>
    `;
    stage.replaceChildren(root);

    const $ = (key) => root.querySelector(`[data-dh="${key}"]`);
    const sceneEl = $('scene');
    const canvas = $('canvas');
    const g2d = canvas.getContext('2d');
    const bubbleEl = $('bubble');
    const bubbleTextEl = $('bubbletext');
    const nightEl = $('night');
    const nightSubEl = $('nightsub');
    const sheetEl = $('sheet');
    const sheetChoicesEl = $('sheet-choices');
    const weekEl = $('week-overlay');
    const finishEl = $('epilogue');
    const toastsEl = $('toasts');
    const actionBtns = Object.fromEntries(ACTION_IDS.map((id) => [id, $(`action-${id}`)]));
    const sleepBtn = $('sleep');
    const subSleepEl = $('sub-sleep');
    const parentsEl = $('parents');
    const weekDotsEl = $('weekdots');
    const feedListEl = $('feedlist');
    const weekContinueBtn = $('week-continue');
    const weekContinueText = $('week-continue-text');
    const finishMenuBtn = $('finish-menu');
    // ---- Season 2 DOM 引用 ----
    const eventEl = $('event-overlay');
    const eventIconEl = $('event-icon');
    const eventGuestEl = $('event-guest');
    const eventTitleEl = $('event-title');
    const eventTextEl = $('event-text');
    const eventChoicesEl = $('event-choices');
    const eventSkipBtn = $('event-skip');
    const hubEl = $('hub');
    const hubBodyEl = $('hub-body');
    const hubTitleEl = $('hub-title');
    const hubCoinsEl = $('hub-coins');
    const hubTipEl = $('hub-tip');
    const hubTabBtns = { shop: $('hub-tab-shop'), book: $('hub-tab-book') };
    const mgEl = $('mg-overlay');
    const mgRoundEl = $('mg-round');
    const mgTalentEl = $('mg-talent');
    const mgStageEl = $('mg-stage');
    const mgZoneEl = $('mg-zone');
    const mgGraceEl = $('mg-grace');
    const mgMarkerEl = $('mg-marker');
    const mgHitEl = $('mg-hit');
    const mgMyEl = $('mg-my');
    const mgOppEl = $('mg-opp');
    const mgTotalEl = $('mg-total');
    const mgTapBtn = $('mg-tap');
    const mgTapSub = $('mg-tap-sub');
    const mgSideEl = $('mg-sidestate');
    const mgResultEl = $('mg-result');
    const mgCloseBtn = $('mg-close');
    const openGameBtn = $('open-game');
    const openHubBtn = $('open-hub');
    const gameBadgeEl = $('game-badge');
    const hubBadgeEl = $('hub-badge');
    const personaNameEl = $('persona-name');
    const personaTalentEl = $('persona-talent');
    const weekPeekEl = $('week-peek');
    const finishTalentEl = $('finish-talent');
    const finishKeepsEl = $('finish-keeps');

    /* ------------------------------ 存档菜单（复用 save-kit） ------------------------------ */
    const saveMenu = createSaveMenu({
      stage: root,
      net,
      title: '团子小窝',
      en: 'DUMPLING HOME',
      kicker: 'CO-OP TAMAGOTCHI · 双人养成',
      tagline: '把一只小团子，养成你们俩的样子。',
      intro: '选一个本地存档位：两位家长共养一只团子，4 周后一起参加它的毕业礼。进度会自动保存在这里。',
      accent: '#ffb38a',
      accent2: '#8fe3b0',
      saveLabel: '团子的成长记录',
      tips: [
        '每天两位家长各有 3 点行动力；用完后两人一起点「打烊睡觉」进入下一天。',
        '同一件事接力做（你喂一口、我喂一口）会触发「合拍」，默契涨得更快。',
        '每 7 天结算一次，共 4 周；第 4 周一起参加「团子毕业礼」。',
      ],
    });

    /* ------------------------------ 连接状态 / 局部状态 ------------------------------ */
    let snap = null;
    let destroyed = false;
    let raf = 0;
    let lastFrame = 0;
    let sheetOpen = null; // action id
    let sleepSent = false;
    let sleepRetryTimer = 0;
    let bubbleTimer = 0;
    let idleTimer = 0;
    let lastBubbleText = '';
    let toasts = [];
    let seenActs = new Set();
    let lastSeenActId = 0;
    let lastSeenStage = 1;
    let weekKey = '';
    let continueSent = false;
    let weekRetryTimer = 0;
    let epilogueTimer = 0;
    let epilogueVisible = false;
    let epilogueKey = '';
    let finishSent = false;
    let graduationLive = false;
    let nightInfo = null;
    let lastFeedKey = '';
    let statsShown = null;
    let statDeltaTimers = {};
    let lastWarnKey = '';
    let idleLineAt = 0;
    let selectedChoiceIndex = -1;
    let currentCatalog = null;
    let saveLoadedPending = false;
    let lastSaveSig = '';
    // ---- Season 2 本地 UI 状态 ----
    const s2 = {
      eventKey: '',
      eventBusy: false,
      hubOpen: false,
      hubTab: 'shop',
      hubSig: '',
      hubPendingUntil: 0,
      mgOffset: 0, // 服务器时钟 - 本地时钟（毫秒），用于小游戏圆点动画与测试辅助
      mgResult: null,
      mgTapRound: 0,
      mgLiveKey: '',
      mgFlashAt: 0,
      mgFlashText: '',
      lastRejectAt: 0,
    };

    /* ------------------------------ 画布：尺寸 / rAF ------------------------------ */
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => onResize()) : null;
    function onResize() {
      resizeScene(fx, canvas, sceneEl);
      positionBubble();
    }
    if (ro) ro.observe(sceneEl);
    window.addEventListener('resize', onResize);
    onResize();

    function positionBubble() {
      const L = fx.layout;
      if (!L) return;
      const r = petRadius(fx);
      const left = clamp(L.petX, 90, L.w - 90);
      const top = clamp(L.petY - r * 1.98, 8, L.h * 0.62);
      bubbleEl.style.left = `${left}px`;
      bubbleEl.style.top = `${top}px`;
    }

    function frame(ms) {
      if (destroyed) return;
      raf = requestAnimationFrame(frame);
      if (document.hidden) {
        lastFrame = 0;
        return;
      }
      const now = ms / 1000;
      const dt = lastFrame ? Math.min(0.05, Math.max(0.001, now - lastFrame)) : 0.016;
      lastFrame = now;
      updateScene(fx, dt);
      if (g2d) renderScene(g2d, fx);
      updateMinigameFrame();
      bubbleEl.style.opacity = bubbleEl.hidden ? '0' : '';
    }
    raf = requestAnimationFrame(frame);

    function onVisibility() {
      lastFrame = 0;
    }
    document.addEventListener('visibilitychange', onVisibility);

    /* ------------------------------ 音频 ------------------------------ */
    let audioUnlocked = false;
    function sfx(name, opts) {
      try {
        if (!audio || typeof audio.sfx !== 'function') return;
        if (!audioUnlocked && typeof audio.unlock === 'function') {
          audio.unlock();
          audioUnlocked = true;
        }
        audio.sfx(name, opts);
      } catch {
        /* ignore */
      }
    }
    function unlockAudio() {
      if (audioUnlocked) return;
      try {
        if (audio && typeof audio.unlock === 'function') audio.unlock();
        audioUnlocked = true;
      } catch {
        /* ignore */
      }
    }
    try {
      if (audio && typeof audio.startMusic === 'function') audio.startMusic('hub');
    } catch {
      /* ignore */
    }

    /* ------------------------------ 小提示 / 气泡 ------------------------------ */
    function toast(text, { tone = 'info', duration = 2800 } = {}) {
      const msg = String(text == null ? '' : text).slice(0, 160);
      if (!msg) return;
      while (toasts.length >= 3) {
        const old = toasts.shift();
        if (old && old.el && old.el.parentNode) old.el.parentNode.removeChild(old.el);
        if (old && old.timer) clearTimeout(old.timer);
      }
      const el = document.createElement('div');
      el.className = `dh-toast dh-toast--${tone}`;
      el.textContent = msg;
      toastsEl.appendChild(el);
      const item = { el, timer: 0 };
      item.timer = setTimeout(() => {
        el.classList.add('is-out');
        setTimeout(() => {
          if (el.parentNode) el.parentNode.removeChild(el);
        }, 260);
        toasts = toasts.filter((t) => t !== item);
      }, duration);
      toasts.push(item);
    }

    function showBubble(text, { duration = 4600, sfxName } = {}) {
      const msg = String(text == null ? '' : text).slice(0, 140);
      if (!msg) return;
      lastBubbleText = msg;
      bubbleTextEl.textContent = msg;
      bubbleEl.hidden = false;
      bubbleEl.classList.remove('is-pop');
      // 重触发动画
      void bubbleEl.offsetWidth;
      bubbleEl.classList.add('is-pop');
      positionBubble();
      if (bubbleTimer) clearTimeout(bubbleTimer);
      bubbleTimer = setTimeout(() => {
        bubbleEl.hidden = true;
      }, duration);
      if (sfxName) sfx(sfxName, { gain: 0.3 });
    }

    function hideBubble() {
      if (bubbleTimer) clearTimeout(bubbleTimer);
      bubbleTimer = 0;
      bubbleEl.hidden = true;
    }

    /* ------------------------------ 画布交互：目光 / 摸摸 ------------------------------ */
    function canvasPoint(ev) {
      const rect = canvas.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    }
    function onCanvasMove(ev) {
      const L = fx.layout;
      if (!L || !snap || snap.status === 'menu') return;
      const p = canvasPoint(ev);
      const anchor = petAnchor(fx);
      const nx = (p.x - anchor.x) / Math.max(40, anchor.r * 1.5);
      const ny = (p.y - anchor.y) / Math.max(40, anchor.r * 1.5);
      fx.targetLook.x = clamp(nx, -1, 1);
      fx.targetLook.y = clamp(ny, -1, 1);
      fx.pointerAt = fx.time;
    }
    function onCanvasDown(ev) {
      unlockAudio();
      if (!snap || snap.status !== 'playing') return;
      const L = fx.layout;
      if (!L) return;
      const p = canvasPoint(ev);
      const anchor = petAnchor(fx);
      const dist = Math.hypot(p.x - anchor.x, p.y - anchor.y);
      if (dist > anchor.r * 1.55) return;
      if (fx.time - fx.lastPetDownAt < 0.25) return;
      fx.lastPetDownAt = fx.time;
      fx.pettingUntil = fx.time + 0.85;
      fx.petSquish = 1;
      fx.happyUntil = fx.time + 2.2;
      fx.targetLook.x = 0;
      fx.targetLook.y = 0;
      fx.pointerAt = fx.time - 2;
      spawnHearts(fx, anchor.x, anchor.y - anchor.r * 0.9, 4, 50);
      showBubble(pick(PET_LINES), { duration: 2600 });
      sfx('ui-hover', { gain: 0.34, rate: 1.15 });
      ev.preventDefault();
    }
    canvas.addEventListener('pointermove', onCanvasMove);
    canvas.addEventListener('pointerdown', onCanvasDown);

    /* ------------------------------ 存档菜单 / UI 渲染 ------------------------------ */
    function renderParents(s) {
      const ap = Array.isArray(s.ap) ? s.ap : [0, 0];
      const sr = Array.isArray(s.sleepReady) ? s.sleepReady : [false, false];
      parentsEl.textContent = '';
      for (const slot of [0, 1]) {
        const chip = document.createElement('div');
        chip.className = 'dh-parent' + (slot === mySlot ? ' is-me' : '');
        if (sr[slot]) chip.classList.add('is-sleeping');
        chip.style.setProperty('--pc', P_COLORS[slot]);
        chip.style.setProperty('--pcs', P_COLORS_SOFT[slot]);
        const dot = document.createElement('span');
        dot.className = 'dh-parent__dot';
        const name = document.createElement('span');
        name.className = 'dh-parent__name';
        name.textContent = names[slot];
        chip.appendChild(dot);
        chip.appendChild(name);
        if (slot === mySlot) {
          const me = document.createElement('em');
          me.className = 'dh-parent__me';
          me.textContent = '我';
          chip.appendChild(me);
        }
        const pips = document.createElement('span');
        pips.className = 'dh-parent__ap';
        pips.setAttribute('aria-label', `${names[slot]} 剩余行动力 ${ap[slot]} / 3`);
        const maxAp = 3;
        for (let i = 0; i < maxAp; i += 1) {
          const pip = document.createElement('i');
          if (i < (ap[slot] || 0)) pip.className = 'is-on';
          pips.appendChild(pip);
        }
        chip.appendChild(pips);
        const st = document.createElement('span');
        st.className = 'dh-parent__state';
        let txt = '';
        if (['sleeping', 'weekSettle'].includes(s.status)) txt = sr[slot] ? '已盖好被子' : '';
        else if (s.status === 'finished') txt = '毕业啦';
        else if (sr[slot]) txt = '已盖好被子';
        else if (s.status === 'playing' && ap[slot] === 0) txt = '行动力用完';
        st.textContent = txt;
        chip.appendChild(st);
        parentsEl.appendChild(chip);
      }
    }

    function renderWeekDots(s) {
      weekDotsEl.textContent = '';
      const day = clamp(Number(s.day) || 1, 1, 7);
      const finished = s.status === 'finished' || s.finished;
      for (let i = 1; i <= 7; i += 1) {
        const dot = document.createElement('i');
        if (finished || i < day) dot.className = 'is-done';
        else if (i === day) dot.className = 'is-now';
        weekDotsEl.appendChild(dot);
      }
    }

    function setStatDelta(stat, delta) {
      if (!delta) return;
      const el = root.querySelector(`[data-dh-stat-delta="${stat}"]`);
      if (!el) return;
      el.textContent = delta > 0 ? `+${delta}` : `${delta}`;
      el.classList.remove('is-show', 'is-neg');
      void el.offsetWidth;
      if (delta < 0) el.classList.add('is-neg');
      el.classList.add('is-show');
      if (statDeltaTimers[stat]) clearTimeout(statDeltaTimers[stat]);
      statDeltaTimers[stat] = setTimeout(() => el.classList.remove('is-show'), 1400);
    }

    function renderStats(s) {
      const p = s.pet || {};
      const low = Array.isArray(s.low) ? s.low : [];
      for (const meta of STAT_META) {
        const v = clamp(Number(p[meta.id]) || 0, 0, 100);
        const card = root.querySelector(`[data-dh-stat="${meta.id}"]`);
        const valEl = root.querySelector(`[data-dh-stat-val="${meta.id}"]`);
        const barEl = root.querySelector(`[data-dh-stat-bar="${meta.id}"]`);
        const wrap = root.querySelector(`[data-dh-stat-barwrap="${meta.id}"]`);
        if (valEl) valEl.textContent = String(v);
        if (barEl) barEl.style.width = `${v}%`;
        if (wrap) wrap.setAttribute('aria-valuenow', String(v));
        if (card) card.classList.toggle('is-low', low.includes(meta.id));
        if (statsShown && Number.isFinite(statsShown[meta.id])) {
          const d = v - statsShown[meta.id];
          if (d !== 0) setStatDelta(meta.id, d);
        }
      }
      statsShown = { hunger: p.hunger, clean: p.clean, mood: p.mood, energy: p.energy };
      // 警告行
      const warnEl = $('warn');
      const warnText = $('warntext');
      if (warnEl && warnText) {
        const active = STAT_META.map((m) => m.id).filter((id) => low.includes(id));
        if (active.length) {
          let msg = WARN_LINES[active[0]] || '团子需要你们的照顾';
          if (active.length > 1) msg += `（还有 ${active.length - 1} 项）`;
          warnText.textContent = msg;
          warnEl.hidden = false;
          warnEl.dataset.stat = active[0];
        } else {
          warnEl.hidden = true;
          warnEl.dataset.stat = '';
        }
      }
    }

    function renderStage(s) {
      const stage = clamp(Number(s.stage) || 1, 1, 4);
      const $stage = $('stage');
      const $growth = $('growth');
      const $fill = $('growthfill');
      if ($stage) $stage.textContent = s.stageName || '';
      const next = s.nextStage;
      let frac = 1;
      let txt = '';
      if (next) {
        const currentMin = [0, 0, 70, 150, 235][stage] ?? 0;
        frac = clamp((Number(s.growth) - currentMin) / Math.max(1, next.at - currentMin), 0, 1);
        txt = `${Number(s.growth) || 0} / ${next.at}`;
      } else {
        frac = 1;
        txt = `${Number(s.growth) || 0} · 已长成 ${s.stageName || '星团'}`;
      }
      if ($growth) $growth.textContent = txt;
      if ($fill) $fill.style.width = `${Math.round(frac * 100)}%`;
      const badge = $('stagebadge');
      if (badge) {
        badge.classList.toggle('is-max', stage >= 4);
        badge.dataset.stage = String(stage);
      }
    }

    function updateActionBar(s) {
      const status = s.status;
      const myAp = s.ap ? s.ap[mySlot] : 0;
      const partnerAp = s.ap ? s.ap[1 - mySlot] : 0;
      const myReady = Boolean(s.sleepReady && s.sleepReady[mySlot]);
      const canAct = status === 'playing' && myAp > 0;
      for (const id of ACTION_IDS) {
        const btn = actionBtns[id];
        if (!btn) continue;
        const wasDisabled = btn.disabled;
        btn.disabled = !canAct;
        btn.setAttribute('aria-disabled', String(!canAct));
        btn.classList.toggle('is-disabled', !canAct);
        btn.classList.toggle('is-ready', canAct);
        if (wasDisabled !== !canAct) btn.classList.toggle('is-pop', canAct);
        const sub = $(`sub-${id}`);
        if (sub) {
          if (status === 'playing') sub.textContent = myAp > 0 ? '−1 行动力' : '行动力用完';
          else if (status === 'sleeping') sub.textContent = '晚安……';
          else if (status === 'weekSettle') sub.textContent = '先看周报';
          else if (status === 'finished') sub.textContent = '毕业啦';
          else sub.textContent = '−1 行动力';
        }
      }
      if (!sleepBtn) return;
      let disabled = true;
      let subText = '用完行动力再睡';
      if (status === 'playing') {
        if (myAp > 0) {
          disabled = true;
          subText = '用完行动力再睡';
        } else if (myReady || (sleepSent && myAp === 0)) {
          disabled = true;
          subText = partnerAp === 0 && !myReady ? '等搭档一起睡' : '已盖好被子 · 等搭档';
        } else {
          disabled = false;
          subText = partnerAp === 0 ? '两个人一起按' : '先睡啦，等搭档';
        }
      } else if (status === 'sleeping') {
        disabled = true;
        subText = '晚安……';
      } else if (status === 'weekSettle') {
        disabled = true;
        subText = '先看周报';
      } else if (status === 'finished') {
        disabled = true;
        subText = '毕业啦';
      } else {
        disabled = true;
      }
      sleepBtn.disabled = disabled;
      sleepBtn.setAttribute('aria-disabled', String(disabled));
      sleepBtn.classList.toggle('is-disabled', disabled);
      sleepBtn.classList.toggle('is-ready', !disabled);
      if (subSleepEl) subSleepEl.textContent = subText;
    }

    function renderFeed(s) {
      const feed = Array.isArray(s.feed) ? s.feed : [];
      const key = feed.map((f) => `${f.id}:${f.harmony ? 1 : 0}:${f.coinGain || 0}`).join('|') + `|${s.day}`;
      if (key === lastFeedKey) return;
      lastFeedKey = key;
      feedListEl.textContent = '';
      if (!feed.length) {
        const empty = document.createElement('p');
        empty.className = 'dh-feed__empty';
        empty.textContent = '今天的动态会出现在这里。';
        feedListEl.appendChild(empty);
        return;
      }
      const list = feed.slice().reverse();
      for (const item of list) {
        const row = document.createElement('div');
        row.className = 'dh-feed__item' + (item.harmony ? ' is-harmony' : '');
        row.style.setProperty('--pc', P_COLORS[item.by === 1 ? 1 : 0]);
        const who = document.createElement('b');
        who.className = 'dh-feed__who';
        who.textContent = names[item.by === 1 ? 1 : 0];
        const what = document.createElement('span');
        what.className = 'dh-feed__what';
        what.textContent = `${item.actionLabel || ''} · ${item.choiceLabel || ''}`;
        row.appendChild(who);
        row.appendChild(what);
        if (item.harmony) {
          const h = document.createElement('em');
          h.className = 'dh-feed__tag';
          h.textContent = '合拍 +1';
          row.appendChild(h);
        }
        if (item.coinGain) {
          const c = document.createElement('em');
          c.className = 'dh-feed__tag dh-feed__tag--coin';
          c.textContent = '金币 +1';
          row.appendChild(c);
        }
        feedListEl.appendChild(row);
      }
    }

    function renderOverlaysForState(s) {
      // 夜晚层
      const sleeping = s.status === 'sleeping';
      if (sleeping) {
        if (nightInfo && nightInfo.from) {
          nightSubEl.textContent = `第 ${nightInfo.from.week} 周 · 第 ${nightInfo.from.day} 天结束 · 明天见`;
        } else {
          nightSubEl.textContent = '小窝的灯熄了，星星替你们守夜';
        }
        nightEl.hidden = false;
      } else {
        nightEl.hidden = true;
      }
      // 周结算层
      if (s.status === 'weekSettle' && s.pendingSettle) {
        showWeekOverlay(s.pendingSettle);
      } else {
        hideWeekOverlay();
      }
      // 毕业层：现场毕业交给 App 结算层；读档回来的已毕业存档由这里展示纪念册
      if (s.status === 'finished') {
        if (graduationLive) {
          hideEpilogue();
        } else if (!epilogueVisible && !epilogueTimer) {
          epilogueTimer = setTimeout(() => {
            epilogueTimer = 0;
            if (destroyed) return;
            const cur = snap;
            if (cur && cur.status === 'finished' && !graduationLive) {
              epilogueVisible = true;
              showEpilogue(cur);
            }
          }, 650);
        }
      } else {
        if (epilogueTimer) {
          clearTimeout(epilogueTimer);
          epilogueTimer = 0;
        }
        if (s.status !== 'finished') {
          epilogueVisible = false;
          finishSent = false;
        }
        hideEpilogue();
      }
      if (s.status !== 'weekSettle') {
        continueSent = false;
        if (weekRetryTimer) {
          clearTimeout(weekRetryTimer);
          weekRetryTimer = 0;
        }
      }
      if (s.status !== 'playing') {
        // 状态离开 playing 时关掉选择面板；过夜/结算/毕业都不应再操作
        if (sheetOpen) closeSheet(true);
      }
    }

    function showWeekOverlay(payload) {
      const key = `${payload.week}|${payload.title}|${payload.summary}|${Array.isArray(payload.notes) ? payload.notes.join('|') : ''}`;
      if (weekKey !== key) {
        weekKey = key;
        continueSent = false;
        $('week-seal').textContent = `WEEK 0${Number(payload.week) || 1}`;
        $('week-title').textContent = payload.title || '周结算';
        const stageLine = payload.stageUp
          ? `团子成长为「${payload.stage || ''}」${payload.stage ? '' : ''}`
          : payload.stage
            ? `团子现在的样子：${payload.stage}`
            : '';
        $('week-stage').textContent = stageLine;
        $('week-stage').hidden = !stageLine;
        $('week-summary').textContent = payload.summary || '';
        const notesEl = $('week-notes');
        notesEl.textContent = '';
        for (const note of Array.isArray(payload.notes) ? payload.notes : []) {
          const li = document.createElement('li');
          const ico = document.createElement('i');
          ico.setAttribute('aria-hidden', 'true');
          li.appendChild(ico);
          const span = document.createElement('span');
          span.textContent = String(note);
          li.appendChild(span);
          notesEl.appendChild(li);
        }
        const memEl = $('week-memory');
        if (payload.memory && payload.memory.title) {
          $('week-memory-title').textContent = `新回忆 · ${payload.memory.title}`;
          $('week-memory-text').textContent = payload.memory.text || '';
          memEl.hidden = false;
        } else {
          memEl.hidden = true;
        }
        weekContinueBtn.disabled = false;
        weekContinueBtn.classList.remove('is-busy');
        weekContinueText.textContent = '收下成长 · 继续下一周';
        // Season 2：本周性格与天赋进度（旧周报无这些字段时自动隐藏；不改变旧 notes 文案）
        const peekEl = $('week-peek');
        if (payload.personality && payload.personality.id) {
          peekEl.hidden = false;
          peekEl.innerHTML = `<span class="dh-week__peek-p">${S2_TALENT_ICON[payload.personality.id] || '✨'} 本周性格 · <b>${escHtml(payload.personality.name || '')}</b></span><span>${S2_TALENT_ICON[payload.personality.id] || '✨'} ${escHtml(payload.personality.talentName || '天赋')} <b>${Number(payload.personality.talent) || 0}</b> / ${S2_AWAKE}</span>`;
        } else {
          peekEl.hidden = true;
          peekEl.innerHTML = '';
        }
      }
      if (weekEl.hidden) {
        weekEl.hidden = false;
        weekEl.classList.remove('is-pop');
        void weekEl.offsetWidth;
        weekEl.classList.add('is-pop');
      }
    }

    function hideWeekOverlay() {
      if (!weekEl.hidden) weekEl.hidden = true;
      weekKey = '';
      continueSent = false;
      if (weekRetryTimer) {
        clearTimeout(weekRetryTimer);
        weekRetryTimer = 0;
      }
      weekContinueBtn.disabled = false;
      weekContinueBtn.classList.remove('is-busy');
      weekContinueText.textContent = '收下成长 · 继续下一周';
    }

    function showEpilogue(s) {
      const fin = s.final || {};
      const notes = Array.isArray(fin.notes) ? fin.notes : [];
      const memories = Array.isArray(fin.memories) && fin.memories.length ? fin.memories : Array.isArray(s.memories) ? s.memories : [];
      const key = `${fin.title || ''}|${fin.ending || ''}|${notes.join('|')}|${memories.map((m) => m.id).join(',')}|${fin.endingKind || ''}|${fin.talentId || ''}|${(fin.keepsakes || []).map((k) => k.id || k).join(',')}`;
      if (epilogueKey !== key) {
        epilogueKey = key;
        finishSent = false;
        $('finish-title').textContent = fin.title || '团子毕业礼';
        $('finish-ending').textContent = fin.endingTitle ? `结局 · ${fin.endingTitle}` : '';
        $('finish-ending').hidden = !fin.endingTitle;
        $('finish-text').textContent = fin.endingText || fin.summary || '';
        const notesEl = $('finish-notes');
        notesEl.textContent = '';
        for (const note of notes) {
          const li = document.createElement('li');
          const ico = document.createElement('i');
          ico.setAttribute('aria-hidden', 'true');
          li.appendChild(ico);
          const span = document.createElement('span');
          span.textContent = String(note);
          li.appendChild(span);
          notesEl.appendChild(li);
        }
        const memEl = $('finish-memories');
        memEl.textContent = '';
        for (const m of memories.slice(0, 4)) {
          const card = document.createElement('div');
          card.className = 'dh-memorycard';
          const w = document.createElement('span');
          w.className = 'dh-memorycard__week';
          w.textContent = `第 ${Number(m.week) || 1} 周`;
          const t = document.createElement('b');
          t.textContent = m.title || '';
          const p = document.createElement('p');
          p.textContent = m.text || '';
          card.appendChild(w);
          card.appendChild(t);
          card.appendChild(p);
          memEl.appendChild(card);
        }
        // Season 2：天赋结局徽记 + 纪念品（旧结局 / 旧存档无字段时隐藏）
        const talentEl = $('finish-talent');
        const keepsEl = $('finish-keeps');
        const tid = fin.talentId || null;
        if (tid && fin.personality) {
          talentEl.hidden = false;
          talentEl.innerHTML = `<span class="dh-finish__talent-badge">${S2_TALENT_ICON[tid] || '✨'} ${escHtml(fin.personality.name || '')}</span><span>${escHtml(S2_TALENT_LABEL[tid] || '天赋')} <b>${Number(fin.talentCount) || 0}</b> / ${S2_AWAKE}</span><em>${fin.endingKind === 'talent' ? '✦ 天赋毕业礼达成' : ''}</em>`;
        } else {
          talentEl.hidden = true;
          talentEl.innerHTML = '';
        }
        const keeps = Array.isArray(fin.keepsakes) ? fin.keepsakes : [];
        if (keeps.length) {
          keepsEl.hidden = false;
          keepsEl.innerHTML = `<span class="dh-finish__keeps-lbl">纪念品</span>${keeps.map((k) => `<i>✦ ${escHtml(typeof k === 'string' ? k : k.label || k.id || '')}</i>`).join('')}`;
        } else {
          keepsEl.hidden = true;
          keepsEl.innerHTML = '';
        }
        finishMenuBtn.disabled = false;
        finishMenuBtn.classList.remove('is-busy');
        finishMenuBtn.querySelector('span').textContent = '回到存档菜单';
      }
      if (finishEl.hidden) {
        finishEl.hidden = false;
        finishEl.classList.remove('is-pop');
        void finishEl.offsetWidth;
        finishEl.classList.add('is-pop');
      }
    }

    function hideEpilogue() {
      if (!finishEl.hidden) finishEl.hidden = true;
      epilogueKey = '';
      if (!epilogueVisible) {
        finishSent = false;
        finishMenuBtn.disabled = false;
        finishMenuBtn.classList.remove('is-busy');
        const label = finishMenuBtn.querySelector('span');
        if (label) label.textContent = '回到存档菜单';
      }
    }

    function applySnapshot(raw) {
      if (!raw || typeof raw !== 'object') return;
      const prev = snap;
      snap = raw;
      fx.snap = raw;
      if (raw.catalog && Array.isArray(raw.catalog.actions)) {
        currentCatalog = raw.catalog;
        applyCatalogLabels(currentCatalog);
      }
      // 存档菜单同步：只在存档信息变化时调用 save-kit.update，避免 10Hz 快照让菜单每帧重建
      // （save-kit 在菜单状态下每次 update 都会重绘槽位按钮，重建会导致点击落空）。
      try {
        const sv = raw.save && typeof raw.save === 'object' ? raw.save : null;
        const saveSig = sv
          ? `${sv.status}|${sv.activeSlot}|${sv.savedAt}|${sv.error || ''}|${JSON.stringify(sv.slots || [])}`
          : '';
        if (saveSig !== lastSaveSig) {
          lastSaveSig = saveSig;
          saveMenu.update(sv);
        }
      } catch {
        /* ignore */
      }
      const status = raw.status || 'menu';
      root.dataset.state = status;
      fx.grad = status === 'finished';

      setSceneMode(fx, desiredSceneMode(raw));

      // 进入过夜 / 周结算 / 毕业 / 菜单时，立刻结束还没播完的动作动画：
      // 否则若页面在背景被挂起过，动画进度会停在半空，翻页回来时出现「幽灵道具」。
      if (status === 'sleeping' || status === 'weekSettle' || status === 'finished' || status === 'menu') {
        fx.anim = null;
      }

      if (status === 'menu') {
        hideBubble();
        closeSheet(true);
        hideWeekOverlay();
        hideEpilogue();
        epilogueVisible = false;
        if (epilogueTimer) {
          clearTimeout(epilogueTimer);
          epilogueTimer = 0;
        }
        continueSent = false;
        sleepSent = false;
        graduationLive = false;
        nightInfo = null;
        weekKey = '';
        lastSeenStage = 1;
        seenActs = new Set();
        lastSeenActId = 0;
        statsShown = null;
        lastFeedKey = '';
        renderS2(raw);
        return;
      }

      // 从菜单进入游戏：把历史动态 id 记为已见，避免重播上一局最后一个动作
      let cameFromMenu = false;
      if (!prev || prev.status === 'menu') {
        cameFromMenu = true;
        seenActs = new Set();
        lastSeenActId = Number(raw.last && raw.last.id) || 0;
        if (lastSeenActId) seenActs.add(lastSeenActId);
        statsShown = raw.pet ? { hunger: raw.pet.hunger, clean: raw.pet.clean, mood: raw.pet.mood, energy: raw.pet.energy } : null;
        lastSeenStage = clamp(Number(raw.stage) || 1, 1, 4);
        fx.anim = null;
        fx.grad = status === 'finished';
        if (status === 'finished') graduationLive = false;
      }

      // 日期 / 状态变化时重置一些局部标记
      const prevStatus = prev ? prev.status : null;
      if (raw.day !== (prev && prev.day) || raw.week !== (prev && prev.week) || prevStatus !== status) {
        if (prevStatus === 'sleeping' && (status === 'playing' || status === 'weekSettle')) {
          sleepSent = false;
        }
        if (prev && (prev.day !== raw.day || prev.week !== raw.week)) {
          sleepSent = false;
          if (sleepRetryTimer) {
            clearTimeout(sleepRetryTimer);
            sleepRetryTimer = 0;
          }
        }
      }
      if (status === 'playing' && raw.sleepReady) {
        if (raw.sleepReady[mySlot]) sleepSent = true;
        else if (prev && prev.status === 'sleeping') sleepSent = false;
      }
      if (status === 'menu' || status === 'weekSettle' || status === 'finished' || status === 'sleeping') {
        sleepSent = false;
      }

      // 从周结算继续：若团子长阶段了，在回到 playing 时播一个小庆祝
      if (prev && prev.status === 'weekSettle' && status === 'playing') {
        const st = clamp(Number(raw.stage) || 1, 1, 4);
        if (st > lastSeenStage) {
          fx.stageBurstUntil = fx.time + 3.0;
          fx.stageBurstNew = true;
          fx.happyUntil = fx.time + 3.0;
          spawnStars(fx, fx.layout ? fx.layout.petX : fx.w / 2, fx.layout ? fx.layout.petY : fx.h / 2, 14, 90);
          spawnHearts(fx, fx.layout ? fx.layout.petX : fx.w / 2, fx.layout ? fx.layout.petY : fx.h / 2, 7, 80);
          spawnFloatText(fx, fx.layout ? fx.layout.petX : fx.w / 2, (fx.layout ? fx.layout.petY : fx.h / 2) - (fx.layout ? fx.layout.baseR * 1.9 : 120), `团子长大了 · ${raw.stageName || ''}`, '#c9892e', 19);
          showBubble(`你们看，团子长成「${raw.stageName || ''}」啦！`, { duration: 3600 });
          sfx('perfect', { gain: 0.42, rate: 1.02 });
        }
        lastSeenStage = st;
      }
      if (status === 'playing' && cameFromMenu) lastSeenStage = clamp(Number(raw.stage) || 1, 1, 4);

      // HUD
      $('week').textContent = `第 ${Number(raw.week) || 1} 周`;
      $('day').textContent = `第 ${Number(raw.day) || 1} 天`;
      $('coins').textContent = String(Number(raw.coins) || 0);
      $('bond').textContent = String(Number(raw.bond) || 0);
      $('harmony').textContent = String(Number(raw.harmonyToday) || 0);
      renderParents(raw);
      renderWeekDots(raw);
      if (raw.pet) renderStats(raw);
      renderStage(raw);
      updateActionBar(raw);
      renderFeed(raw);
      renderOverlaysForState(raw);
      renderS2(raw);

      // 选单在行动力 / 状态变化时关闭（例如搭档行动不关，但自己行动后 ap 减少）
      if (sheetOpen) {
        const meta = currentCatalog ? currentCatalog.actions.find((a) => a.id === sheetOpen) : null;
        const myAp = raw.ap ? raw.ap[mySlot] : 0;
        if (!meta || myAp <= 0) closeSheet(true);
        else {
          const apEl = $('sheet-ap');
          if (apEl) apEl.textContent = String(myAp);
        }
      }

      // 若快照里出现了尚未见过的最后一个动作（例如事件丢失），也补播动画
      if (raw.last && raw.last.id != null && !cameFromMenu) {
        const id = Number(raw.last.id);
        if (id && !seenActs.has(id)) {
          applyAction({ ...raw.last, byName: names[raw.last.by === 1 ? 1 : 0], stats: raw.pet, ap: raw.ap, coins: raw.coins, bond: raw.bond, growthTotal: raw.growth, low: raw.low, harmonyToday: raw.harmonyToday }, 'snapshot');
        }
      }

      // 载入后的待确认周结算 / 已毕业：补个音效与气泡
      if (saveLoadedPending) {
        saveLoadedPending = false;
        if (status === 'weekSettle' && raw.pendingSettle) {
          sfx('ui-open', { gain: 0.45 });
        } else if (status === 'finished') {
          sfx('ui-ready', { gain: 0.4 });
        }
        bubbleEl.hidden = true;
      }
      void prev;
    }

    function desiredSceneMode(raw) {
      const st = raw.status || 'menu';
      if (st === 'menu') return 'night';
      if (st === 'sleeping') return 'sleep';
      if (st === 'weekSettle') return 'night';
      if (st === 'finished') return 'grad';
      if (Array.isArray(raw.ap) && raw.ap[0] === 0 && raw.ap[1] === 0) return 'dusk';
      return 'day';
    }

    /* ============================================================================
     * Season 2 界面：今日访客 / 小窝商店·手账 / 团子接接乐
     * 只发正常输入（event / shop / use / minigame），所有数值与判定以服务端为准。
     * ========================================================================== */
    const S2_EMOJI = {
      cat: '🐈', mail: '💌', market: '🏮', rain: '🌧️', sick: '🤧', music: '🎸', album: '📷', bee: '🐝', star: '🌠', paint: '🎨',
      friend: '🍪', radio: '📻', pot: '🍲', sofa: '🛋️', kitchen: '🍳', bathtub: '🛁', toybox: '🧸', bookshelf: '📚', garden: '🌷',
      sweetbun: '🍡', bubble: '🫧', storybook: '📖', starlamp: '🪔',
      // 商店目录里的短图标名（与服务端 SHOP_CATALOG.icon 对齐）
      bath: '🛁', toy: '🧸', book: '📖', flower: '🌷', bun: '🍡', lamp: '🪔',
    };
    const S2_TALENTS = [
      { id: 'foodie', label: '美食天赋', icon: '🍙', action: 'feed' },
      { id: 'neat', label: '香香天赋', icon: '🫧', action: 'bath' },
      { id: 'playful', label: '玩心天赋', icon: '🎠', action: 'play' },
      { id: 'scholar', label: '学识天赋', icon: '📖', action: 'train' },
      { id: 'explorer', label: '远行天赋', icon: '🧭', action: 'walk' },
    ];
    const S2_TALENT_LABEL = Object.fromEntries(S2_TALENTS.map((t) => [t.id, t.label]));
    const S2_TALENT_ICON = Object.fromEntries(S2_TALENTS.map((t) => [t.id, t.icon]));
    const S2_ACTION_LABEL = { feed: '喂饭', bath: '洗澡', play: '玩耍', train: '训练', walk: '散步' };
    const S2_TIER = { perfect: '完美', good: '不错', miss: '没赶上' };
    const S2_AWAKE = 3; // 天赋结局阈值（与 server TALENT_ENDING_THRESHOLD 对齐，仅用于展示）

    const escHtml = (v) =>
      String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    function s2Send(payload) {
      try {
        if (net && typeof net.sendInput === 'function') net.sendInput(payload);
        return true;
      } catch {
        return false;
      }
    }

    function s2IsPlaying() {
      return Boolean(snap && snap.status === 'playing');
    }

    function s2Event() {
      return snap && snap.status === 'playing' && !snap.minigame && snap.event ? snap.event : null;
    }

    /* ---------------- 今日访客 ---------------- */
    function eventSig(ev) {
      const p = snap && snap.personality ? snap.personality.id || 'none' : 'none';
      return `${ev.id}|${p}|${(ev.choices || []).map((c) => `${c.id}:${c.locked ? 1 : 0}:${c.affinity ? 1 : 0}`).join(',')}`;
    }

    function renderEventOverlay() {
      const ev = s2Event();
      if (!ev) {
        if (!eventEl.hidden) eventEl.hidden = true;
        s2.eventKey = '';
        s2.eventBusy = false;
        return;
      }
      const key = eventSig(ev);
      if (key !== s2.eventKey) {
        s2.eventKey = key;
        s2.eventBusy = false;
        eventIconEl.textContent = S2_EMOJI[ev.icon] || '✨';
        eventGuestEl.textContent = ev.guest || '访客';
        eventTitleEl.textContent = ev.title || '门外的客人';
        eventTextEl.textContent = ev.text || '';
        eventChoicesEl.innerHTML = (ev.choices || [])
          .map((c, i) => {
            const tags = [];
            if (c.cost > 0) tags.push(`<span class="dh-evt-tag dh-evt-tag--coin">${ICONS.coin}${c.cost} 金币</span>`);
            if (c.affinity) tags.push('<span class="dh-evt-tag dh-evt-tag--fit">✨ 性格契合 · 天赋 +2</span>');
            else if (c.talent) tags.push(`<span class="dh-evt-tag dh-evt-tag--talent">${S2_TALENT_ICON[c.talent] || '✨'} ${S2_TALENT_LABEL[c.talent] || '天赋'} +1</span>`);
            if (c.locked) tags.push(`<span class="dh-evt-tag dh-evt-tag--lock">${ICONS.lock}${escHtml(c.requiresText || '尚未解锁')}</span>`);
            return `<button type="button" class="dh-evt-choice${c.locked ? ' is-locked' : ''}${c.affinity ? ' is-fit' : ''}" data-event-choice="${i}" ${c.locked ? 'disabled' : ''}>
              <span class="dh-evt-choice__key">${i + 1}</span>
              <span class="dh-evt-choice__body"><b>${escHtml(c.label || '')}</b><small>${escHtml(c.desc || '')}</small><span class="dh-evt-choice__tags">${tags.join('')}</span></span>
              <span class="dh-evt-choice__arrow" aria-hidden="true">${ICONS.arrow}</span>
            </button>`;
          })
          .join('');
        eventSkipBtn.disabled = false;
        eventSkipBtn.textContent = '先不理会，让它自己逛';
      }
      if (eventEl.hidden) {
        eventEl.hidden = false;
        eventEl.classList.remove('is-pop');
        void eventEl.offsetWidth;
        eventEl.classList.add('is-pop');
        sfx('ui-open', { gain: 0.42 });
      }
    }

    function lockEventButtons() {
      eventSkipBtn.disabled = true;
      eventSkipBtn.textContent = '正在招呼访客…';
      eventChoicesEl.querySelectorAll('button').forEach((b) => {
        b.disabled = true;
      });
    }

    function chooseEvent(index) {
      const ev = s2Event();
      if (!ev || s2.eventBusy) return;
      const c = (ev.choices || [])[index];
      if (!c) return;
      if (c.locked) {
        toast(c.requiresText ? `${c.requiresText}，先去小窝商店添置一下吧。` : '这个选项还没解锁。', { tone: 'info', duration: 2200 });
        sfx('ui-error', { gain: 0.32 });
        return;
      }
      s2.eventBusy = true;
      lockEventButtons();
      if (!s2Send({ type: 'event', id: ev.id, choice: index })) {
        s2.eventBusy = false;
        eventSkipBtn.disabled = false;
      } else {
        sfx('ui-click', { gain: 0.62 });
      }
    }

    function skipEvent() {
      const ev = s2Event();
      if (!ev || s2.eventBusy) return;
      s2.eventBusy = true;
      lockEventButtons();
      if (!s2Send({ type: 'event', id: ev.id, choice: -1 })) {
        s2.eventBusy = false;
        eventSkipBtn.disabled = false;
      } else {
        sfx('ui-click', { gain: 0.42 });
      }
    }

    /* ---------------- 小窝商店 ---------------- */
    function hubShopMarkup(raw) {
      const coins = Number(raw.coins) || 0;
      const shop = raw.shop || {};
      const locked = raw.status !== 'playing' || !!raw.minigame;
      const upgrades = (shop.upgrades || [])
        .map((u) => {
          const lv = Math.min(Number(u.maxLevel) || 2, Number(raw.upgrades && raw.upgrades[u.id]) || 0);
          const maxed = lv >= (Number(u.maxLevel) || 2);
          const cost = maxed ? 0 : Number((u.costs || [])[lv]) || 0;
          const can = !maxed && coins >= cost && !locked;
          const pips = Array.from({ length: Number(u.maxLevel) || 2 }, (_, i) => `<i class="${i < lv ? 'is-on' : ''}"></i>`).join('');
          return `<article class="dh-shopcard${maxed ? ' is-max' : ''}" data-shop-card="${escHtml(u.id)}">
            <div class="dh-shopcard__head"><span class="dh-shopcard__ico" aria-hidden="true">${S2_EMOJI[u.icon] || '✨'}</span><div><b>${escHtml(u.label)}</b><span class="dh-shopcard__pips" aria-hidden="true">${pips}</span><em>${lv ? `Lv.${lv}` : '未拥有'} · ${escHtml(S2_TALENT_LABEL[u.talent] || '')}</em></div></div>
            <p>${escHtml(u.desc)}</p>
            <button type="button" class="dh-shopbtn" data-shop-op="upgrade" data-shop-id="${escHtml(u.id)}" ${can ? '' : 'disabled'}>${maxed ? '已满级' : `升级 Lv.${lv + 1} · ${cost} 金币`}</button>
          </article>`;
        })
        .join('');
      const supplies = (shop.supplies || [])
        .map((sp) => {
          const qty = Number(raw.supplies && raw.supplies[sp.id]) || 0;
          const canBuy = coins >= sp.cost && !locked;
          const canUse = qty > 0 && !locked;
          return `<article class="dh-shopcard dh-shopcard--supply" data-shop-card="${escHtml(sp.id)}">
            <div class="dh-shopcard__head"><span class="dh-shopcard__ico" aria-hidden="true">${S2_EMOJI[sp.icon] || '✨'}</span><div><b>${escHtml(sp.label)}</b><em>储物篮 ×${qty} · ${sp.cost} 金币 / 份</em></div></div>
            <p>${escHtml(sp.desc)}</p>
            <div class="dh-shopcard__acts">
              <button type="button" class="dh-shopbtn dh-shopbtn--ghost" data-shop-op="buy" data-shop-id="${escHtml(sp.id)}" ${canBuy ? '' : 'disabled'}>买一份 · ${sp.cost} 金币</button>
              <button type="button" class="dh-shopbtn dh-shopbtn--use" data-use-id="${escHtml(sp.id)}" ${canUse ? '' : 'disabled'}>用掉一份</button>
            </div>
          </article>`;
        })
        .join('');
      const decor = (shop.decor || [])
        .map((d) => {
          const owned = Array.isArray(raw.decor) && raw.decor.includes(d.id);
          const can = !owned && coins >= d.cost && !locked;
          return `<article class="dh-shopcard dh-shopcard--decor${owned ? ' is-max' : ''}" data-shop-card="${escHtml(d.id)}">
            <div class="dh-shopcard__head"><span class="dh-shopcard__ico" aria-hidden="true">${S2_EMOJI[d.icon] || '✨'}</span><div><b>${escHtml(d.label)}</b><em>${owned ? '已摆进小窝' : `${d.cost} 金币`}</em></div></div>
            <p>${escHtml(d.desc)}</p>
            <button type="button" class="dh-shopbtn" data-shop-op="buy" data-shop-id="${escHtml(d.id)}" ${can ? '' : 'disabled'}>${owned ? '已拥有' : `买下 · ${d.cost} 金币`}</button>
          </article>`;
        })
        .join('');
      return `
        <section class="dh-hubsec"><h3><span>${ICONS.star}升级</span><em>UPGRADES · 让五种照顾更有效，每级还送对应天赋 +1</em></h3><div class="dh-shopgrid">${upgrades}</div></section>
        <section class="dh-hubsec"><h3><span>${ICONS.heart}消耗品</span><em>SUPPLIES · 买了放储物篮，随时能用，不花行动力</em></h3><div class="dh-shopgrid dh-shopgrid--supply">${supplies}</div></section>
        <section class="dh-hubsec"><h3><span>${ICONS.spark}小窝装饰</span><em>DECOR · 摆进房间，带来被动加成并解锁访客特别选项</em></h3><div class="dh-shopgrid dh-shopgrid--decor">${decor}</div></section>`;
    }

    /* ---------------- 小窝手账 ---------------- */
    function hubBookMarkup(raw) {
      const p = raw.personality || { id: null, name: '刚见面', en: 'NEW', desc: '还没有形成明显的性格倾向，多陪它做几件事吧。', talentName: '', color: '#ffd166', scores: {}, count: 0, total: 0 };
      const scores = p.scores || {};
      const maxCount = Math.max(1, ...Object.values(scores).map((n) => Number(n) || 0));
      const actionBars = ['feed', 'bath', 'play', 'train', 'walk']
        .map((a) => {
          const n = Number(scores[a]) || 0;
          const pct = Math.round((n / maxCount) * 100);
          return `<span class="dh-book__bar${p.action === a ? ' is-top' : ''}"><i>${S2_ACTION_LABEL[a]}</i><b><span style="width:${pct}%"></span></b><em>${n}</em></span>`;
        })
        .join('');
      const talents = S2_TALENTS.map((t) => {
        const n = Number(raw.talents && raw.talents[t.id]) || 0;
        const isMain = p.id === t.id;
        const awake = isMain && n >= S2_AWAKE;
        const pct = Math.min(100, Math.round((n / S2_AWAKE) * 100));
        return `<span class="dh-book__talent${isMain ? ' is-main' : ''}${awake ? ' is-awake' : ''}"><i>${t.icon}</i><b>${t.label}</b><span class="dh-book__tbar"><span style="width:${pct}%"></span></span><em>${n} / ${S2_AWAKE}${awake ? ' ✦ 可觉醒' : ''}</em></span>`;
      }).join('');
      const keeps = (raw.keepsakeCatalog || [])
        .map((k) => {
          const owned = (raw.keepsakes || []).some((x) => x.id === k.id);
          return `<span class="dh-book__chip${owned ? ' is-on' : ''}">${owned ? '✦' : '·'} ${escHtml(k.label)}</span>`;
        })
        .join('');
      const log = (raw.eventLog || [])
        .slice(-5)
        .reverse()
        .map((e) => `<li><b>${escHtml(e.title || '访客')}</b><span>${escHtml(e.choiceLabel || '')}</span>${e.talent ? `<em>${S2_TALENT_ICON[e.talent] || '✨'}${S2_TALENT_LABEL[e.talent] || ''}${e.affinity ? ' ×2' : ''}</em>` : ''}</li>`)
        .join('');
      const ending = (raw.endingCatalog || [])
        .map((e) => `<span class="dh-book__end${e.unlocked ? ' is-on' : ''}${e.kind === 'talent' ? ' is-talent' : ''}" title="${escHtml(e.hint || '')}"><b>${e.unlocked ? '✦ ' : ''}${escHtml(e.title || '')}</b><em>${escHtml(e.hint || '')}</em></span>`)
        .join('');
      const upTotal = Object.values(raw.upgrades || {}).reduce((s, n) => s + (Number(n) || 0), 0);
      return `
        <section class="dh-book">
          <div class="dh-book__persona" style="--pc:${escHtml(p.color || '#ffd166')}">
            <div class="dh-book__persona-head"><span class="dh-book__face" aria-hidden="true">${p.id ? (S2_TALENT_ICON[p.id] || '✨') : '🐣'}</span><div><em>性格倾向 · PERSONALITY</em><h3>${escHtml(p.name || '刚见面')} <small>${escHtml(p.en || '')}</small></h3></div><span class="dh-book__talentnow">${p.id ? `${S2_TALENT_ICON[p.id]} ${escHtml(p.talentName || '')} ` : ''}<b>${p.id ? Number(raw.talents && raw.talents[p.id]) || 0 : 0}</b> / ${S2_AWAKE}</span></div>
            <p>${escHtml(p.desc || '')}</p>
            <div class="dh-book__bars" aria-label="五种行动次数">${actionBars}</div>
            <p class="dh-book__note">性格由五种行动的占比形成（并列时按 喂饭 → 洗澡 → 玩耍 → 训练 → 散步 排）；主性格对应的天赋达到 ${S2_AWAKE} 且四周平均照顾分 ≥ 55，就会迎来对应的天赋毕业礼。</p>
          </div>
          <div class="dh-book__sec"><h4>${ICONS.star}天赋线 <em>TALENTS</em></h4><div class="dh-book__talents">${talents}</div><p class="dh-book__note">天赋来自：访客事件里带天赋的分支（与性格契合时 +2）、每天一次「团子接接乐」（按日期轮换天赋）、小窝升级（每级对应天赋 +1）。</p></div>
          <div class="dh-book__sec"><h4>${ICONS.heart}纪念品 <em>KEEPSAKES</em></h4><div class="dh-book__chips">${keeps || '<span class="dh-book__chip">还没有纪念品，去招呼访客吧。</span>'}</div></div>
          <div class="dh-book__sec"><h4>${ICONS.spark}访客记录 <em>VISITORS · 已招待 ${Number(raw.eventsSeen) || 0} 位</em></h4>${log ? `<ul class="dh-book__log">${log}</ul>` : '<p class="dh-book__note">还没有访客来过。</p>'}</div>
          <div class="dh-book__sec"><h4>${ICONS.crown}结局图鉴 <em>ENDINGS · ${(raw.endingCatalog || []).filter((e) => e.unlocked).length} / ${(raw.endingCatalog || []).length}</em></h4><div class="dh-book__ends">${ending}</div></div>
          <div class="dh-book__sec"><h4>${ICONS.coin}小窝账本 <em>RECORDS</em></h4><div class="dh-book__records"><span>升级总级数 <b>${upTotal}</b></span><span>装饰 <b>${(raw.decor || []).length}</b></span><span>接接乐 <b>${Number(raw.minigameRuns) || 0}</b> 局</span><span>访客 <b>${Number(raw.eventsSeen) || 0}</b> 次</span><span>金币 <b>${Number(raw.coins) || 0}</b></span></div></div>
        </section>`;
    }

    function hubSigNow(raw) {
      const pick = {
        coins: raw.coins || 0,
        up: raw.upgrades || {},
        sup: raw.supplies || {},
        dec: raw.decor || [],
        tal: raw.talents || {},
        keep: raw.keepsakes || [],
        pers: raw.personality || null,
        log: (raw.eventLog || []).length,
        logIds: (raw.eventLog || []).map((e) => e.eventId),
        end: (raw.endingCatalog || []).map((e) => (e.unlocked ? 1 : 0)),
        runs: raw.minigameRuns || 0,
        seen: raw.eventsSeen || 0,
        tab: s2.hubTab,
        locked: raw.status !== 'playing' || !!raw.minigame,
      };
      return JSON.stringify(pick);
    }

    function renderHub(raw) {
      if (!s2.hubOpen) {
        if (!hubEl.hidden) hubEl.hidden = true;
        return;
      }
      if (!raw || raw.status !== 'playing' || raw.minigame) {
        closeHub();
        return;
      }
      const sig = hubSigNow(raw);
      if (sig !== s2.hubSig) {
        s2.hubSig = sig;
        const shop = s2.hubTab === 'shop';
        hubTitleEl.textContent = shop ? '小窝商店' : '小窝手账';
        hubCoinsEl.textContent = String(Number(raw.coins) || 0);
        hubTipEl.textContent = shop ? '升级让照顾更有效，消耗品随时能用，装饰摆进小窝。' : '性格、天赋、纪念品、访客记录与结局图鉴都在这里。';
        hubTabBtns.shop.classList.toggle('is-active', shop);
        hubTabBtns.book.classList.toggle('is-active', !shop);
        hubTabBtns.shop.setAttribute('aria-selected', String(shop));
        hubTabBtns.book.setAttribute('aria-selected', String(!shop));
        hubBodyEl.innerHTML = shop ? hubShopMarkup(raw) : hubBookMarkup(raw);
        hubBodyEl.scrollTop = 0;
        hubEl.dataset.tab = s2.hubTab;
      }
      if (hubEl.hidden) {
        hubEl.hidden = false;
        hubEl.classList.remove('is-pop');
        void hubEl.offsetWidth;
        hubEl.classList.add('is-pop');
        sfx('ui-open', { gain: 0.46 });
      }
    }

    function openHub(tab = 'shop') {
      if (!snap || snap.status !== 'playing') return;
      if (snap.minigame) return;
      s2.hubOpen = true;
      s2.hubTab = tab === 'book' ? 'book' : 'shop';
      s2.hubSig = '';
      renderHub(snap);
      sfx('ui-open', { gain: 0.45 });
    }

    function closeHub() {
      if (!s2.hubOpen && hubEl.hidden) return;
      s2.hubOpen = false;
      hubEl.hidden = true;
      s2.hubSig = '';
      sfx('ui-close', { gain: 0.35 });
    }

    function hubAction(kind, id) {
      if (!s2IsPlaying() || !s2.hubOpen || snap.minigame) return;
      const now = Date.now();
      if (now < s2.hubPendingUntil) return;
      s2.hubPendingUntil = now + 340;
      hubBodyEl.classList.add('is-pending');
      setTimeout(() => {
        if (!destroyed) hubBodyEl.classList.remove('is-pending');
      }, 340);
      const payload =
        kind === 'use'
          ? { type: 'use', id }
          : { type: 'shop', op: kind === 'upgrade' ? 'upgrade' : 'buy', id };
      if (s2Send(payload)) sfx(kind === 'use' ? 'powerup' : 'ui-click', { gain: 0.55 });
    }

    /* ---------------- 团子接接乐 ---------------- */
    function mgSfx(name, gain = 0.5, extra = {}) {
      sfx(name, { gain, ...extra });
    }

    function renderMinigame(raw) {
      const live = raw && raw.status === 'playing' && raw.minigame ? raw.minigame : null;
      const result = !live && s2.mgResult && raw && raw.status === 'playing' ? s2.mgResult : null;
      if (!live && !result) {
        if (!mgEl.hidden) mgEl.hidden = true;
        if (raw && raw.status !== 'playing') s2.mgResult = null;
        return;
      }
      if (mgEl.hidden) {
        mgEl.hidden = false;
        mgEl.classList.remove('is-pop');
        void mgEl.offsetWidth;
        mgEl.classList.add('is-pop');
      }
      if (live) {
        s2.mgResult = null;
        mgStageEl.hidden = false;
        mgResultEl.hidden = true;
        mgCloseBtn.hidden = true;
        mgTapBtn.hidden = false;
        mgRoundEl.textContent = `第 ${live.round} / ${live.rounds} 拍`;
        const talentName = live.talentName || S2_TALENT_LABEL[live.talent] || '天赋';
        mgTalentEl.textContent = ` · 今日天赋：${S2_TALENT_ICON[live.talent] || '✨'}${talentName}`;
        const key = `${live.round}|${live.roundStartAt}`;
        if (key !== s2.mgLiveKey) {
          s2.mgLiveKey = key;
          const l = (ms) => `${Math.max(0, Math.min(100, (ms / live.roundMs) * 100)).toFixed(2)}%`;
          mgZoneEl.style.left = l(live.zoneStart);
          mgZoneEl.style.width = l(live.zoneEnd - live.zoneStart);
          const gStart = Math.max(0, live.zoneStart - (raw.minigameInfo && raw.minigameInfo.graceMs ? raw.minigameInfo.graceMs : 180));
          const gEnd = Math.min(live.roundMs, live.zoneEnd + (raw.minigameInfo && raw.minigameInfo.graceMs ? raw.minigameInfo.graceMs : 180));
          mgGraceEl.style.left = l(gStart);
          mgGraceEl.style.width = l(gEnd - gStart);
        }
        mgMyEl.textContent = String((live.playerScores && live.playerScores[mySlot]) || 0);
        mgOppEl.textContent = String((live.playerScores && live.playerScores[1 - mySlot]) || 0);
        mgTotalEl.textContent = String(live.score || 0);
        const mine = live.taps ? live.taps[mySlot] : null;
        const opp = live.taps ? live.taps[1 - mySlot] : null;
        const sent = s2.mgTapRound === live.round;
        const disabled = !!mine || sent;
        mgTapBtn.disabled = disabled;
        mgTapBtn.classList.toggle('is-sent', disabled && !mine);
        mgTapBtn.classList.toggle('is-hit', !!mine);
        if (mine) {
          mgTapBtn.querySelector('span').textContent = `这一拍：${S2_TIER[mine.tier] || '已拍'} +${Number(mine.points) || 0}`;
          mgTapSub.textContent = '已拍下，等这一拍结算…';
        } else if (sent) {
          mgTapBtn.querySelector('span').textContent = '已拍！等结算…';
          mgTapSub.textContent = '圆点滑过窗口时已送出';
        } else {
          mgTapBtn.querySelector('span').textContent = '拍拍团子！';
          mgTapSub.textContent = '圆点滑进发光窗口时点一下';
        }
        let side = '看准甜蜜窗口，两位家长各拍一次';
        if (mine && opp) side = '双方都拍完啦，马上结算这一拍…';
        else if (opp && !mine) side = `搭档已拍：${S2_TIER[opp.tier] || ''} +${Number(opp.points) || 0}，快跟上！`;
        else if (mine && !opp) side = '你已经拍啦，等搭档跟上…';
        mgSideEl.textContent = side;
        mgSideEl.dataset.state = mine && opp ? 'both' : opp ? 'opp' : mine ? 'me' : 'open';
        updateMinigameFrame();
        return;
      }
      // 结算面板
      mgStageEl.hidden = true;
      mgResultEl.hidden = false;
      mgCloseBtn.hidden = false;
      mgRoundEl.textContent = `6 / ${result.rounds || 6} 拍完成`;
      const stars = '★'.repeat(Math.max(1, Math.min(3, Math.ceil((Number(result.score) || 0) / 12))));
      mgResultEl.innerHTML = `
        <div class="dh-mg__result-head"><b class="dh-mg__result-score">${Number(result.score) || 0}</b><span>分 · <em>${escHtml(stars)}</em></span><i>${escHtml(result.talentName || '')} +${Number(result.talentGain) || 0}</i></div>
        <div class="dh-mg__result-grid">
          <span>完美 <b>${Number(result.perfects) || 0}</b></span>
          <span>不错 <b>${Number(result.goods) || 0}</b></span>
          <span>金币 <b>+${Number(result.coinsGain) || 0}</b></span>
          <span>心情 <b>+${Number(result.moodGain) || 0}</b></span>
          <span>成长 <b>+${Number(result.growthGain) || 0}</b></span>
          <span>默契 <b>+${Number(result.bondGain) || 0}</b></span>
        </div>
        <p class="dh-mg__result-text">${escHtml(result.text || '团子吃饱喝足，开心地打了个滚。')}</p>`;
    }

    function updateMinigameFrame() {
      if (!snap || !snap.minigame || !mgEl || mgEl.hidden) return;
      const live = snap.minigame;
      const serverNow = Date.now() + s2.mgOffset;
      const elapsed = Math.max(0, Math.min(live.roundMs, serverNow - live.roundStartAt));
      const pct = (elapsed / live.roundMs) * 100;
      mgMarkerEl.style.left = `${pct.toFixed(2)}%`;
      const inZone = elapsed >= live.zoneStart && elapsed <= live.zoneEnd;
      const inGrace = elapsed >= live.zoneStart - 180 && elapsed <= live.zoneEnd + 180;
      mgMarkerEl.classList.toggle('is-hot', inZone);
      mgMarkerEl.classList.toggle('is-warm', !inZone && inGrace);
    }

    function openGame() {
      if (!snap || snap.status !== 'playing') return;
      if (snap.minigame) {
        renderMinigame(snap);
        return;
      }
      if (s2.mgResult) {
        renderMinigame(snap);
        return;
      }
      const info = snap.minigameInfo || {};
      if (info.playedToday) {
        toast('今天已经一起玩过「团子接接乐」啦，明天再来吧。', { tone: 'info', duration: 2400 });
        sfx('ui-click', { gain: 0.4 });
        return;
      }
      if (!info.available) {
        toast('「团子接接乐」需要两位家长各 1 点行动力，今天的不够啦。', { tone: 'warn', duration: 2600 });
        sfx('ui-error', { gain: 0.3 });
        return;
      }
      if (closeHubQuiet()) {
        /* 已收起手账 */
      }
      s2.mgResult = null;
      s2.mgTapRound = 0;
      s2.mgLiveKey = '';
      s2Send({ type: 'minigame', op: 'start' });
      sfx('ui-click', { gain: 0.7 });
    }

    function closeHubQuiet() {
      if (!s2.hubOpen) return false;
      s2.hubOpen = false;
      hubEl.hidden = true;
      s2.hubSig = '';
      return true;
    }

    function tapMinigame() {
      if (!snap || !snap.minigame) return;
      const live = snap.minigame;
      if (live.taps && live.taps[mySlot]) return;
      if (s2.mgTapRound === live.round) return;
      s2.mgTapRound = live.round;
      if (s2Send({ type: 'minigame', op: 'tap' })) {
        sfx('ui-click', { gain: 0.58, rate: 1.12 });
        mgTapBtn.disabled = true;
        mgTapBtn.querySelector('span').textContent = '已拍！等结算…';
        mgTapSub.textContent = '圆点滑过窗口时已送出';
      }
    }

    function closeMinigameResult() {
      if (snap && snap.minigame) return;
      s2.mgResult = null;
      s2.mgTapRound = 0;
      s2.mgLiveKey = '';
      if (!mgEl.hidden) mgEl.hidden = true;
      sfx('ui-close', { gain: 0.34 });
    }

    /* ---------------- HUD 上的 Season 2 区域 ---------------- */
    function updateS2Chrome(raw) {
      const p = raw.personality;
      personaNameEl.textContent = p && p.id ? p.name : '刚见面';
      personaTalentEl.textContent = p && p.id ? `${S2_TALENT_ICON[p.id] || ''} ${p.talentName || ''} ${Number(raw.talents && raw.talents[p.id]) || 0}/${S2_AWAKE}` : '多陪陪它';
      const info = raw.minigameInfo || {};
      let badge = '今日可玩';
      if (raw.minigame) badge = '进行中';
      else if (info.playedToday) badge = '明天再来';
      else if (!info.available) badge = '行动力不足';
      gameBadgeEl.textContent = badge;
      gameBadgeEl.dataset.state = raw.minigame ? 'live' : info.available ? 'ready' : 'off';
      openGameBtn.classList.toggle('is-live', !!raw.minigame);
      openGameBtn.classList.toggle('is-ready', !!info.available && !raw.minigame);
      // 商店角标：有可买得起的升级/装饰或库存可用时提示
      const coins = Number(raw.coins) || 0;
      let hubBadge = '';
      let hubState = 'off';
      if (coins >= 5) {
        hubBadge = '可添置';
        hubState = 'ready';
      } else if (Object.values(raw.supplies || {}).some((n) => (Number(n) || 0) > 0)) {
        hubBadge = '有存货';
        hubState = 'ready';
      }
      hubBadgeEl.textContent = hubBadge;
      hubBadgeEl.hidden = !hubBadge;
      openHubBtn.dataset.badge = hubState;
      openHubBtn.classList.toggle('is-ready', hubState === 'ready');
    }

    function renderS2(raw) {
      if (typeof raw.serverNow === 'number' && Number.isFinite(raw.serverNow)) {
        const off = raw.serverNow - Date.now();
        if (Math.abs(off) < 60000) s2.mgOffset = off;
      }
      const status = raw.status || 'menu';
      if (status !== 'playing') {
        if (!eventEl.hidden) eventEl.hidden = true;
        s2.eventKey = '';
        s2.eventBusy = false;
        if (s2.hubOpen) closeHubQuiet();
        if (status === 'menu') {
          s2.mgResult = null;
          if (!mgEl.hidden) mgEl.hidden = true;
        }
      }
      updateS2Chrome(raw);
      renderEventOverlay();
      renderHub(raw);
      renderMinigame(raw);
      root.dataset.event = !eventEl.hidden ? '1' : '0';
      root.dataset.hub = s2.hubOpen ? '1' : '0';
      root.dataset.mg = raw.minigame ? '1' : s2.mgResult && !mgEl.hidden ? 'done' : '0';
      root.dataset.persona = (raw.personality && raw.personality.id) || 'none';
    }

    /* ------------------------------ 选择面板 ------------------------------ */
    function applyCatalogLabels(catalog) {
      if (!catalog || !Array.isArray(catalog.actions)) return;
      for (const action of catalog.actions) {
        const btn = actionBtns[action.id];
        if (!btn) continue;
        const label = btn.querySelector('.dh-btn__label');
        if (label) label.textContent = action.label || ACTION_META[action.id]?.label || '';
        btn.setAttribute('aria-label', action.label || '');
        btn.title = action.hint || '';
      }
    }

    function sheetMeta(actionId) {
      return currentCatalog ? currentCatalog.actions.find((a) => a.id === actionId) : null;
    }

    function openSheet(actionId) {
      if (!snap || snap.status !== 'playing') return;
      const myAp = snap.ap ? snap.ap[mySlot] : 0;
      if (myAp <= 0) {
        toast('今天的行动力用完啦，让搭档来照顾团子吧。', { tone: 'warn' });
        sfx('ui-error', { gain: 0.34 });
        return;
      }
      const meta = sheetMeta(actionId);
      if (!meta) return;
      sheetOpen = actionId;
      selectedChoiceIndex = -1;
      const iconEl = $('sheet-icon');
      iconEl.innerHTML = ICONS[actionId] || ICONS.spark;
      iconEl.style.setProperty('--act', ACTION_META[actionId]?.color || '#ffb38a');
      $('sheet-title').textContent = meta.label || ACTION_META[actionId]?.label || '';
      $('sheet-hint').textContent = meta.hint || '';
      $('sheet-ap').textContent = String(myAp);
      sheetChoicesEl.textContent = '';
      const coins = Number(snap.coins) || 0;
      meta.choices.forEach((choice, index) => {
        const affordable = coins >= (Number(choice.cost) || 0);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dh-choice' + (affordable ? '' : ' is-locked');
        btn.dataset.dhChoice = choice.id;
        btn.dataset.dhAction = actionId;
        btn.disabled = !affordable;
        btn.setAttribute('aria-label', `${choice.label}${choice.cost ? `，花费 ${choice.cost} 金币` : ''}${affordable ? '' : '，金币不足'}`);
        const ico = document.createElement('span');
        ico.className = 'dh-choice__ico';
        ico.innerHTML = CHOICE_ICONS[choice.id] || ICONS[actionId] || ICONS.spark;
        const main = document.createElement('span');
        main.className = 'dh-choice__main';
        const top = document.createElement('span');
        top.className = 'dh-choice__top';
        const name = document.createElement('b');
        name.textContent = choice.label || '';
        top.appendChild(name);
        const kbd = document.createElement('kbd');
        kbd.textContent = String(index + 1);
        top.appendChild(kbd);
        main.appendChild(top);
        if (choice.flavor) {
          const fl = document.createElement('span');
          fl.className = 'dh-choice__flavor';
          fl.textContent = choice.flavor;
          main.appendChild(fl);
        }
        const eff = document.createElement('span');
        eff.className = 'dh-choice__effs';
        for (const metaStat of STAT_META) {
          const d = choice.effects ? Number(choice.effects[metaStat.id]) || 0 : 0;
          if (!d) continue;
          const chip = document.createElement('em');
          chip.className = `dh-eff dh-eff--${metaStat.id}` + (d < 0 ? ' is-neg' : '');
          chip.textContent = `${metaStat.label} ${d > 0 ? '+' : ''}${d}`;
          eff.appendChild(chip);
        }
        const gd = Number(choice.growth) || 0;
        if (gd) {
          const chip = document.createElement('em');
          chip.className = 'dh-eff dh-eff--growth';
          chip.textContent = `成长 +${gd}`;
          eff.appendChild(chip);
        }
        if (choice.cost) {
          const chip = document.createElement('em');
          chip.className = 'dh-eff dh-eff--cost' + (affordable ? '' : ' is-locked');
          chip.innerHTML = `${ICONS.coin}<span>${choice.cost} 金币</span>`;
          eff.appendChild(chip);
        }
        main.appendChild(eff);
        btn.appendChild(ico);
        btn.appendChild(main);
        if (!affordable) {
          const lock = document.createElement('span');
          lock.className = 'dh-choice__lock';
          lock.innerHTML = `${ICONS.lock}<span>金币不足</span>`;
          btn.appendChild(lock);
        }
        btn.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!affordable) return;
          chooseChoice(actionId, choice.id);
        });
        sheetChoicesEl.appendChild(btn);
      });
      sheetEl.hidden = false;
      sheetEl.classList.remove('is-pop');
      void sheetEl.offsetWidth;
      sheetEl.classList.add('is-pop');
      sfx('ui-open', { gain: 0.42 });
      // 聚焦第一个可用选项，键盘 / 读屏都方便
      setTimeout(() => {
        if (sheetOpen !== actionId || destroyed) return;
        const first = sheetChoicesEl.querySelector('button.dh-choice:not(:disabled)');
        if (first) first.focus({ preventScroll: true });
      }, 40);
    }

    function closeSheet(silent) {
      if (!sheetOpen && sheetEl.hidden) return;
      sheetOpen = null;
      selectedChoiceIndex = -1;
      sheetEl.hidden = true;
      if (!silent) sfx('ui-close', { gain: 0.36 });
    }

    function chooseChoice(actionId, choiceId) {
      if (!snap || snap.status !== 'playing') {
        closeSheet(true);
        return;
      }
      if (!sheetMeta(actionId)) return;
      // 先关面板，再发输入；失败（比如金币被别处花掉）由服务端 reject 回来 toast
      closeSheet(true);
      try {
        net.sendInput({ type: 'act', action: actionId, choice: choiceId });
      } catch {
        toast('网络好像打了个盹，再试一次吧。', { tone: 'warn' });
      }
      // 按钮点击音由 App 的统一点击委托播放；这里等 act 事件回来再播动作专属音效。
    }

    /* ------------------------------ 动作表现 ------------------------------ */
    function applyAction(data, source) {
      if (!data || data.id == null) return;
      const id = Number(data.id);
      if (!Number.isFinite(id)) return;
      if (seenActs.has(id)) return;
      seenActs.add(id);
      if (seenActs.size > 80) {
        const keep = [...seenActs].sort((a, b) => b - a).slice(0, 40);
        seenActs = new Set(keep);
      }
      if (id > lastSeenActId) lastSeenActId = id;
      const by = data.by === 1 ? 1 : 0;
      const action = data.action || '';
      const choice = data.choice || '';
      const text = data.text || '';
      const a = { action, choice, by, t: 0, dur: 2500, wallStart: performance.now() };
      fx.anim = a;
      fx.happyUntil = fx.time + 2.4;
      fx.look.x = by === 0 ? -0.5 : 0.5;
      fx.look.y = 0.15;
      fx.targetLook.x = fx.look.x;
      fx.targetLook.y = 0.15;
      fx.pointerAt = fx.time - 2;
      const L = fx.layout;
      const anchor = petAnchor(fx);
      const baseX = L ? L.petX : fx.w / 2;
      const baseY = L ? L.petY : fx.h / 2;
      const r = anchor.r || (L ? L.baseR : 50);
      // 动作名字标签（用玩家颜色 / 名字）
      const tagText = `${names[by]} · ${data.actionLabel || ACTION_META[action]?.label || ''}`;
      // 名字标签放到团子左/右肩上方，避开正上方的对白气泡
      spawnTag(fx, baseX + (by === 0 ? -1 : 1) * r * 1.18, baseY - r * 1.12, tagText, P_COLORS[by]);
      // 合拍：两位家长颜色的小光点汇聚
      if (data.harmony) {
        spawn(fx, { type: 'heart', x: baseX - r * 0.9, y: baseY - r * 0.5, vx: 90, vy: -40, life: 0.65, size: 9, color: P_COLORS[0] });
        spawn(fx, { type: 'heart', x: baseX + r * 0.9, y: baseY - r * 0.5, vx: -90, vy: -40, life: 0.65, size: 9, color: P_COLORS[1] });
        for (let i = 0; i < 5; i += 1) {
          spawn(fx, {
            type: 'heart', x: baseX + rand(-r * 0.7, r * 0.7), y: baseY - r * 0.7 + rand(-10, 10),
            vx: rand(-30, 30), vy: rand(-110, -50), g: 12, life: rand(1.0, 1.6), size: rand(8, 13),
            color: pick(['#ffd166', '#ff7d9d', '#3ee6ff', '#ffb38a']), sway: 16, swayFreq: 3,
          });
        }
        spawn(fx, { type: 'ring', x: baseX, y: baseY - r * 0.3, life: 0.65, size: r * 0.5, color: '#ffd166' });
        spawnFloatText(fx, baseX, baseY - r * 1.35, '合拍 +1', '#e08a2e', 19);
      }
      if (data.coinGain) {
        spawnCoins(fx, baseX + r * 0.9, baseY - r * 0.7, 4);
        spawnFloatText(fx, baseX + r * 1.15, baseY - r * 1.3, `金币 +${data.coinGain}`, '#d99a2b', 15);
      }
      // 对白气泡
      if (text) showBubble(text, { duration: 5200 });
      // 音效：按动作与玩家左右声道
      const pan = by === 0 ? -0.28 : 0.28;
      const gain = 1;
      if (action === 'feed') {
        sfx('good', { gain: 0.42 * gain, rate: 1.04, pan });
      } else if (action === 'bath') {
        sfx('splat', { gain: 0.3 * gain, rate: 1.15, pan });
        sfx('powerup', { gain: 0.2 * gain, rate: 1.1, delay: 0.16, pan });
      } else if (action === 'play') {
        sfx('bounce', { gain: 0.42 * gain, rate: 1.06, pan });
        sfx('combo', { gain: 0.3 * gain, rate: 1.12, delay: 0.14, pan });
      } else if (action === 'train') {
        sfx('perfect', { gain: 0.34 * gain, rate: 1.04, pan });
      } else if (action === 'walk') {
        sfx('whoosh', { gain: 0.38 * gain, rate: 0.96, pan });
        sfx('spawn', { gain: 0.26 * gain, rate: 1.06, delay: 0.18, pan });
      }
      if (data.harmony) {
        sfx('combo', { gain: 0.4, rate: 1.24, delay: 0.22 });
        sfx('heartbeat', { gain: 0.26, delay: 0.1 });
      }
      if (data.coinGain) sfx('tick', { gain: 0.36, rate: 1.16, delay: 0.3 });
      void source;
    }

    /* ------------------------------ 事件 ------------------------------ */
    function onEvent(evt) {
      if (!evt || typeof evt !== 'object') return;
      switch (evt.type) {
        case 'act': {
          applyAction({ ...evt }, 'event');
          break;
        }
        case 'reject': {
          const mine = evt.by === mySlot || evt.by === -1 || evt.by == null;
          if (!mine) break;
          if (evt.code === 'ap-left' || evt.code === 'sleeping') sleepSent = false;
          if (['no-coins', 'locked', 'owned', 'max-level', 'no-item'].includes(evt.code)) {
            s2.eventBusy = false;
            if (evt.code === 'no-coins' || evt.code === 'locked') {
              s2.eventKey = '';
              renderEventOverlay();
            }
            s2.hubSig = '';
          }
          const text = evt.text || '现在不能这样做。';
          toast(text, { tone: 'warn' });
          sfx('ui-error', { gain: 0.4 });
          break;
        }
        case 'sleep-ready': {
          if (evt.by === mySlot) sleepSent = true;
          sfx('ui-ready', { gain: evt.by === mySlot ? 0.4 : 0.3, rate: 1.06 });
          if (!snap || snap.status === 'playing') {
            if (Array.isArray(evt.sleepReady) && evt.sleepReady[mySlot] && evt.sleepReady[1 - mySlot]) {
              showBubble('两个人都盖好被子啦，晚安……', { duration: 2600 });
            } else if (evt.by === 1 - mySlot) {
              toast(`${names[evt.by]} 已经盖好被子，等你一起睡。`, { tone: 'info', duration: 2200 });
            }
          }
          break;
        }
        case 'sleep-start': {
          nightInfo = { from: evt.from || null, to: evt.to || null, kind: evt.kind || 'day' };
          sleepSent = false;
          hideBubble();
          if (sheetOpen) closeSheet(true);
          sfx('whoosh', { gain: 0.34, rate: 0.82 });
          sfx('ui-close', { gain: 0.28, delay: 0.2 });
          if (evt.kind === 'week' || evt.kind === 'graduation') {
            sfx('ui-tick', { gain: 0.32, delay: 0.35, rate: 0.9 });
          }
          break;
        }
        case 'day-start': {
          nightInfo = null;
          const from = evt.from || {};
          showBubble(`早安！第 ${Number(evt.week) || 1} 周 · 第 ${Number(evt.day) || 1} 天开始啦。`, { duration: 3000 });
          sfx('spawn', { gain: 0.32, rate: 1.02 });
          void from;
          break;
        }
        case 'week-clear': {
          showWeekOverlay(evt);
          sfx('ui-victory', { gain: 0.52, rate: 1.02 });
          sfx('combo', { gain: 0.34, delay: 0.55, rate: 1.1 });
          spawnStars(fx, fx.layout ? fx.layout.petX : fx.w / 2, fx.layout ? fx.layout.petY : fx.h / 2, 16, 110);
          spawnConfetti(fx, 16);
          hideBubble();
          break;
        }
        case 'week-continue': {
          continueSent = false;
          sfx('ui-open', { gain: 0.38 });
          break;
        }
        case 'graduation': {
          graduationLive = true;
          if (epilogueTimer) {
            clearTimeout(epilogueTimer);
            epilogueTimer = 0;
          }
          epilogueVisible = false;
          hideEpilogue();
          hideBubble();
          const L = fx.layout;
          const cx = L ? L.petX : fx.w / 2;
          const cy = L ? L.petY : fx.h / 2;
          spawnConfetti(fx, 40);
          spawnStars(fx, cx, cy, 22, 140);
          for (let i = 0; i < 3; i += 1) {
            spawnFirework(fx, (L ? L.w : fx.w) * (0.25 + i * 0.25), (L ? L.h : fx.h) * 0.24, ['#ffd166', '#ff7d9d', '#3ee6ff'][i]);
          }
          sfx('goal', { gain: 0.5, rate: 1.04 });
          sfx('combo', { gain: 0.34, delay: 0.4, rate: 1.14 });
          sfx('perfect', { gain: 0.34, delay: 0.85, rate: 1.04 });
          break;
        }
        case 'save-created': {
          resetLocalForSave();
          saveLoadedPending = false;
          showBubble('欢迎来到团子小窝！今后请多多指教。', { duration: 3600 });
          sfx('ui-join', { gain: 0.42, rate: 1.06 });
          sfx('spawn', { gain: 0.3, delay: 0.25 });
          break;
        }
        case 'save-loaded': {
          resetLocalForSave();
          saveLoadedPending = true;
          const when = `第 ${Number(evt.week) || 1} 周 · 第 ${Number(evt.day) || 1} 天`;
          toast(`欢迎回来 · ${when} · ${evt.stage || ''}`, { tone: 'good', duration: 2600 });
          sfx('ui-ready', { gain: 0.42, rate: 1.04 });
          fx.happyUntil = fx.time + 2;
          for (let i = 0; i < 6; i += 1) {
            const L = fx.layout;
            if (L) spawnHearts(fx, L.petX + rand(-40, 40), L.petY - rand(20, 80), 1, 20);
          }
          showBubble(evt.finished ? '团子一直在等你们回来翻毕业纪念册。' : evt.pending ? '还有一封周报等你们一起拆开。' : '欢迎回家，团子想你们了。', { duration: 3200 });
          break;
        }
        case 'save-deleted': {
          sfx('ui-close', { gain: 0.36 });
          break;
        }
        case 'to-menu': {
          resetLocalForSave();
          sfx('ui-close', { gain: 0.34 });
          break;
        }
        case 'notice': {
          toast(evt.text || '小窝里传来一条提醒。', { tone: 'warn', duration: 3400 });
          break;
        }
        /* ---------------- Season 2 事件 ---------------- */
        case 'event-new': {
          sfx('ui-open', { gain: 0.3, rate: 1.08 });
          break;
        }
        case 'event-result': {
          s2.eventBusy = false;
          s2.eventKey = '';
          if (evt.skipped) {
            toast('团子朝门口挥了挥手，访客笑着说明天再来。', { tone: 'info', duration: 2200 });
            break;
          }
          {
            const bits = [];
            if (evt.talentGain) bits.push(`${evt.talentName || '天赋'} +${evt.talentGain}${evt.affinity ? '（性格契合）' : ''}`);
            if (evt.keepsake) bits.push(`纪念品「${evt.keepsake.label || ''}」`);
            if (evt.bond) bits.push(`默契 +${evt.bond}`);
            if (evt.coinDelta) bits.push(`金币 ${evt.coinDelta > 0 ? '+' : ''}${evt.coinDelta}`);
            toast(`访客「${evt.guest || evt.title || ''}」：${evt.text || ''}${bits.length ? ` · ${bits.join(' · ')}` : ''}`, { tone: 'good', duration: 3600 });
            sfx('powerup', { gain: 0.42, rate: 1.06 });
            const px = fx.layout ? fx.layout.petX : fx.w / 2;
            const py = fx.layout ? fx.layout.petY : fx.h / 2;
            if (evt.affinity) {
              sfx('heartbeat', { gain: 0.36, delay: 0.16 });
              spawnHearts(fx, px, py, 7, 70);
            } else if (evt.talentGain || evt.keepsake) {
              spawnStars(fx, px, py, 9, 70);
            }
          }
          break;
        }
        case 'shop': {
          toast(evt.text || '小窝添置了新东西。', { tone: evt.op === 'upgrade' ? 'good' : 'info', duration: 2600 });
          sfx(evt.op === 'upgrade' ? 'powerup' : 'ui-ready', { gain: 0.42, rate: 1.04 });
          spawnStars(fx, fx.layout ? fx.layout.petX : fx.w / 2, fx.layout ? fx.layout.petY : fx.h / 2, 6, 60);
          s2.hubSig = '';
          break;
        }
        case 'use': {
          toast(`用掉了「${evt.label || '小道具'}」，团子开心地眯起眼睛。`, { tone: 'good', duration: 2400 });
          sfx('good', { gain: 0.4, rate: 1.06 });
          spawnHearts(fx, fx.layout ? fx.layout.petX : fx.w / 2, fx.layout ? fx.layout.petY : fx.h / 2, 5, 56);
          s2.hubSig = '';
          break;
        }
        case 'minigame-start': {
          s2.mgResult = null;
          s2.mgTapRound = 0;
          s2.mgLiveKey = '';
          sfx('ui-open', { gain: 0.5, rate: 1.06 });
          sfx('spawn', { gain: 0.34, delay: 0.12 });
          break;
        }
        case 'minigame-tap': {
          if (evt.tier === 'perfect') sfx('perfect', { gain: 0.4 });
          else if (evt.tier === 'good') sfx('good', { gain: 0.32 });
          else sfx('ui-error', { gain: 0.22, rate: 0.9 });
          break;
        }
        case 'minigame-round': {
          const mineTap = evt.taps && evt.taps[mySlot];
          const tier = mineTap ? mineTap.tier : 'miss';
          sfx(tier === 'perfect' ? 'combo' : tier === 'good' ? 'tick' : 'ui-tick', { gain: tier === 'perfect' ? 0.36 : 0.26 });
          break;
        }
        case 'minigame-next': {
          sfx('tick', { gain: 0.26, rate: 1.16 });
          break;
        }
        case 'minigame-end': {
          s2.mgResult = evt;
          s2.mgTapRound = 0;
          s2.mgLiveKey = '';
          sfx('perfect', { gain: 0.52, rate: 1.04 });
          sfx('combo', { gain: 0.36, delay: 0.22 });
          if (evt.score >= 28) sfx('ui-victory', { gain: 0.42, delay: 0.1 });
          const px2 = fx.layout ? fx.layout.petX : fx.w / 2;
          const py2 = fx.layout ? fx.layout.petY : fx.h / 2;
          spawnStars(fx, px2, py2, 14, 90);
          spawnHearts(fx, px2, py2, 8, 78);
          renderMinigame(snap);
          break;
        }
        default:
          break;
      }
    }

    function resetLocalForSave() {
      sheetOpen = null;
      sheetEl.hidden = true;
      sleepSent = false;
      if (sleepRetryTimer) {
        clearTimeout(sleepRetryTimer);
        sleepRetryTimer = 0;
      }
      continueSent = false;
      if (weekRetryTimer) {
        clearTimeout(weekRetryTimer);
        weekRetryTimer = 0;
      }
      seenActs = new Set();
      lastSeenActId = snap && snap.last ? Number(snap.last.id) || 0 : 0;
      if (lastSeenActId) seenActs.add(lastSeenActId);
      statsShown = snap && snap.pet ? { hunger: snap.pet.hunger, clean: snap.pet.clean, mood: snap.pet.mood, energy: snap.pet.energy } : null;
      lastSeenStage = clamp(Number(snap && snap.stage) || 1, 1, 4);
      fx.anim = null;
      epilogueVisible = false;
      epilogueKey = '';
      finishSent = false;
      graduationLive = false;
      if (epilogueTimer) {
        clearTimeout(epilogueTimer);
        epilogueTimer = 0;
      }
      weekKey = '';
      hideWeekOverlay();
      hideEpilogue();
      hideBubble();
      statsShown = null;
      lastFeedKey = '';
    }

    function onOver(result) {
      graduationLive = true;
      epilogueVisible = false;
      if (epilogueTimer) {
        clearTimeout(epilogueTimer);
        epilogueTimer = 0;
      }
      hideEpilogue();
      hideBubble();
      if (sheetOpen) closeSheet(true);
      const L = fx.layout;
      if (L) {
        spawnConfetti(fx, 46);
        for (let i = 0; i < 4; i += 1) {
          spawnFirework(fx, L.w * (0.2 + i * 0.2), L.h * (0.2 + (i % 2) * 0.12), ['#ffd166', '#ff7d9d', '#3ee6ff', '#8fe3b0'][i]);
        }
      }
      sfx('explode', { gain: 0.3, delay: 0.15 });
      sfx('combo', { gain: 0.32, delay: 0.3, rate: 1.15 });
      void result;
    }

    /* ------------------------------ 键盘 ------------------------------ */
    function isTypingTarget(target) {
      if (!(target instanceof Element)) return false;
      return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
    }
    function appBlocksInput() {
      const modal = document.getElementById('modal');
      if (modal && !modal.hidden) return true;
      const prelude = document.getElementById('prelude');
      if (prelude && !prelude.hidden) return true;
      return false;
    }
    function onKeydown(event) {
      if (destroyed) return;
      if (event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (appBlocksInput()) return;
      if (!snap) return;
      unlockAudio();
      // ---- Season 2 覆盖层优先接管键盘：访客 1–3 / Esc 跳过；手账 Esc 关闭；接接乐 空格/Enter 拍 ----
      if (!eventEl.hidden) {
        if (/^[1-3]$/.test(event.key)) {
          event.preventDefault();
          chooseEvent(Number(event.key) - 1);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          skipEvent();
        }
        return;
      }
      if (s2.hubOpen) {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeHub();
        }
        return;
      }
      if (snap.minigame) {
        if (event.key === ' ' || event.key === 'Enter') {
          event.preventDefault();
          if (!event.repeat) tapMinigame();
        }
        return;
      }
      if (s2.mgResult && !mgEl.hidden) {
        if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          closeMinigameResult();
        }
        return;
      }
      // 选择面板打开时：数字选选项，Esc 关闭
      if (sheetOpen) {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeSheet(false);
          return;
        }
        if (/^[1-9]$/.test(event.key)) {
          const idx = Number(event.key) - 1;
          const btns = [...sheetChoicesEl.querySelectorAll('button.dh-choice')];
          const btn = btns[idx];
          if (btn && !btn.disabled) {
            event.preventDefault();
            chooseChoice(btn.dataset.dhAction, btn.dataset.dhChoice);
          }
        }
        return;
      }
      if (snap.status !== 'playing') return;
      if (event.repeat) return;
      if (event.key >= '1' && event.key <= '5') {
        const id = ACTION_IDS[Number(event.key) - 1];
        if (id) {
          event.preventDefault();
          openSheet(id);
        }
      } else if (event.key === '6') {
        event.preventDefault();
        attemptSleep();
      }
    }
    window.addEventListener('keydown', onKeydown);

    /* ------------------------------ 按钮事件（事件委托在 root 上） ------------------------------ */
    function attemptSleep() {
      if (!snap || snap.status !== 'playing') return;
      const myAp = snap.ap ? snap.ap[mySlot] : 0;
      if (myAp > 0) {
        toast('今天的行动力还没用完，再陪团子玩一会儿吧。', { tone: 'warn' });
        sfx('ui-error', { gain: 0.34 });
        return;
      }
      if (snap.sleepReady && snap.sleepReady[mySlot]) return;
      if (sleepSent) return;
      sleepSent = true;
      updateActionBar(snap);
      try {
        net.sendInput({ type: 'sleep' });
      } catch {
        sleepSent = false;
        updateActionBar(snap);
        return;
      }
      if (sleepRetryTimer) clearTimeout(sleepRetryTimer);
      sleepRetryTimer = setTimeout(() => {
        sleepRetryTimer = 0;
        if (destroyed) return;
        if (snap && snap.status === 'playing' && snap.ap && snap.ap[mySlot] === 0 && !(snap.sleepReady && snap.sleepReady[mySlot])) {
          sleepSent = false;
          updateActionBar(snap);
        }
      }, 1800);
    }

    function requestContinue() {
      if (!snap || snap.status !== 'weekSettle' || continueSent) return;
      continueSent = true;
      weekContinueBtn.disabled = true;
      weekContinueBtn.classList.add('is-busy');
      weekContinueText.textContent = '正在翻开下一周…';
      try {
        net.sendInput({ type: 'continue' });
      } catch {
        continueSent = false;
        weekContinueBtn.disabled = false;
        weekContinueBtn.classList.remove('is-busy');
        weekContinueText.textContent = '收下成长 · 继续下一周';
        return;
      }
      if (weekRetryTimer) clearTimeout(weekRetryTimer);
      weekRetryTimer = setTimeout(() => {
        weekRetryTimer = 0;
        if (destroyed) return;
        if (snap && snap.status === 'weekSettle') {
          continueSent = false;
          weekContinueBtn.disabled = false;
          weekContinueBtn.classList.remove('is-busy');
          weekContinueText.textContent = '收下成长 · 继续下一周';
        }
      }, 1800);
    }

    function requestFinishMenu() {
      if (!snap || snap.status !== 'finished' || finishSent) return;
      finishSent = true;
      finishMenuBtn.disabled = true;
      finishMenuBtn.classList.add('is-busy');
      finishMenuBtn.querySelector('span').textContent = '正在收拾纪念册…';
      try {
        net.sendInput({ type: 'back-to-menu' });
      } catch {
        finishSent = false;
        finishMenuBtn.disabled = false;
        finishMenuBtn.classList.remove('is-busy');
        finishMenuBtn.querySelector('span').textContent = '回到存档菜单';
        return;
      }
      setTimeout(() => {
        if (destroyed) return;
        if (snap && snap.status === 'finished' && epilogueVisible) {
          finishSent = false;
          finishMenuBtn.disabled = false;
          finishMenuBtn.classList.remove('is-busy');
          finishMenuBtn.querySelector('span').textContent = '回到存档菜单';
        }
      }, 1800);
    }

    function onRootClick(event) {
      unlockAudio();
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      // ---- Season 2 覆盖层与按钮（访客事件 / 小窝商店·手账 / 团子接接乐）----
      const evChoice = target.closest('[data-event-choice]');
      if (evChoice && root.contains(evChoice)) {
        if (!evChoice.disabled) chooseEvent(Number(evChoice.dataset.eventChoice));
        return;
      }
      if (target.closest('[data-dh="event-skip"]')) {
        skipEvent();
        return;
      }
      if (target.closest('[data-dh="open-hub"]')) {
        openHub('shop');
        return;
      }
      if (target.closest('[data-dh="open-game"]')) {
        openGame();
        return;
      }
      if (target.closest('[data-dh="hub-close"]') || target.closest('[data-dh="hub-scrim"]')) {
        closeHub();
        return;
      }
      if (target.closest('[data-dh="hub-tab-shop"]')) {
        if (s2.hubTab !== 'shop') {
          s2.hubTab = 'shop';
          s2.hubSig = '';
          renderHub(snap);
          sfx('ui-click', { gain: 0.4 });
        }
        return;
      }
      if (target.closest('[data-dh="hub-tab-book"]')) {
        if (s2.hubTab !== 'book') {
          s2.hubTab = 'book';
          s2.hubSig = '';
          renderHub(snap);
          sfx('ui-click', { gain: 0.4 });
        }
        return;
      }
      const shopBtn = target.closest('[data-shop-op]');
      if (shopBtn && hubEl.contains(shopBtn)) {
        if (shopBtn.disabled) {
          toast('金币还不够，再照顾团子攒一攒吧。', { tone: 'info', duration: 1800 });
          return;
        }
        hubAction(shopBtn.dataset.shopOp === 'upgrade' ? 'upgrade' : 'buy', shopBtn.dataset.shopId);
        return;
      }
      const useBtn = target.closest('[data-use-id]');
      if (useBtn && hubEl.contains(useBtn)) {
        if (useBtn.disabled) return;
        hubAction('use', useBtn.dataset.useId);
        return;
      }
      if (target.closest('[data-dh="mg-tap"]')) {
        tapMinigame();
        return;
      }
      if (target.closest('[data-dh="mg-close"]')) {
        closeMinigameResult();
        return;
      }
      if (target.closest('[data-dh="sheet-close"]') || target.closest('[data-dh="sheet-scrim"]') || target === sheetEl) {
        closeSheet(false);
        return;
      }
      const actionBtn = target.closest('button[data-action-id]');
      if (actionBtn && root.contains(actionBtn)) {
        const id = actionBtn.dataset.actionId;
        if (actionBtn.disabled) {
          if (snap && snap.status === 'playing' && snap.ap && snap.ap[mySlot] <= 0) toast('今天的行动力用完啦，让搭档来照顾团子吧。', { tone: 'info', duration: 2200 });
          return;
        }
        if (sheetOpen === id) closeSheet(false);
        else openSheet(id);
        return;
      }
      if (target.closest('[data-dh="sleep"]')) {
        if (sleepBtn.disabled) {
          if (snap && snap.status === 'playing' && snap.ap && snap.ap[mySlot] > 0) toast('今天的行动力还没用完，再陪团子玩一会儿吧。', { tone: 'info', duration: 2200 });
          return;
        }
        attemptSleep();
        return;
      }
      if (target.closest('[data-dh="week-continue"]')) {
        requestContinue();
        return;
      }
      if (target.closest('[data-dh="finish-menu"]')) {
        requestFinishMenu();
        return;
      }
    }
    root.addEventListener('click', onRootClick);

    /* ------------------------------ 闲置对白 ------------------------------ */
    function idleTick() {
      if (destroyed) return;
      idleTimer = setTimeout(idleTick, 5200);
      if (!snap || snap.status !== 'playing') return;
      if (sheetOpen || fx.anim) return;
      if (!bubbleEl.hidden) return;
      if (fx.time - idleLineAt < 9) return;
      const low = Array.isArray(snap.low) ? snap.low : [];
      let group = 'normal';
      if (low.includes('hunger')) group = 'hungry';
      else if (low.includes('clean')) group = 'clean';
      else if (low.includes('mood')) group = 'lowmood';
      else if (low.includes('energy')) group = 'tired';
      else if (snap.ap && snap.ap[0] === 0 && snap.ap[1] === 0) group = 'eve';
      else if ((snap.pet?.mood ?? 0) >= 80) group = 'happy';
      const line = pick(IDLE_LINES[group] || IDLE_LINES.normal);
      if (line === lastBubbleText) return;
      idleLineAt = fx.time;
      showBubble(line, { duration: 4200 });
    }
    idleTimer = setTimeout(idleTick, 5200);

    /* ------------------------------ 调试 / 测试钩子 ------------------------------ */
    const debugApi = {
      gameId: GAME_ID,
      version: 1,
      mySlot,
      names: [...names],
      getState() {
        const s = snap || {};
        const status = s.status || 'menu';
        return {
          connected: root.isConnected,
          status,
          week: s.week ?? 0,
          day: s.day ?? 0,
          stage: s.stage ?? 0,
          stageName: s.stageName || '',
          pet: s.pet ? { hunger: s.pet.hunger, clean: s.pet.clean, mood: s.pet.mood, energy: s.pet.energy } : null,
          ap: Array.isArray(s.ap) ? [...s.ap] : null,
          sleepReady: Array.isArray(s.sleepReady) ? [...s.sleepReady] : null,
          coins: s.coins ?? 0,
          bond: s.bond ?? 0,
          harmonyToday: s.harmonyToday ?? 0,
          growth: s.growth ?? 0,
          low: Array.isArray(s.low) ? [...s.low] : [],
          items: Array.isArray(s.items) ? [...s.items] : [],
          memories: Array.isArray(s.memories) ? s.memories.map((m) => m.id) : [],
          feedCount: Array.isArray(s.feed) ? s.feed.length : 0,
          last: s.last ? { id: s.last.id, by: s.last.by, action: s.last.action, choice: s.last.choice, harmony: !!s.last.harmony, coinGain: s.last.coinGain || 0 } : null,
          pendingSettle: s.pendingSettle
            ? { week: s.pendingSettle.week, title: s.pendingSettle.title, summary: s.pendingSettle.summary, notes: Array.isArray(s.pendingSettle.notes) ? [...s.pendingSettle.notes] : [] }
            : null,
          final: s.final
            ? {
                title: s.final.title,
                ending: s.final.ending,
                endingTitle: s.final.endingTitle,
                endingKind: s.final.endingKind || 'classic',
                talentId: s.final.talentId || null,
                talentCount: s.final.talentCount || 0,
                summary: s.final.summary,
                notes: Array.isArray(s.final.notes) ? [...s.final.notes] : [],
                keepsakes: Array.isArray(s.final.keepsakes) ? s.final.keepsakes.map((k) => k.id || k) : [],
              }
            : null,
          // ---- Season 2 只读状态 ----
          event: s.event ? { id: s.event.id, guest: s.event.guest, title: s.event.title, choices: (s.event.choices || []).map((c) => ({ id: c.id, label: c.label, locked: !!c.locked, affinity: !!c.affinity, cost: Number(c.cost) || 0, talent: c.talent || null })) } : null,
          personality: s.personality ? { id: s.personality.id || null, name: s.personality.name || '', talentName: s.personality.talentName || '', scores: { ...(s.personality.scores || {}) } } : null,
          talents: s.talents ? { ...s.talents } : null,
          upgrades: s.upgrades ? { ...s.upgrades } : null,
          supplies: s.supplies ? { ...s.supplies } : null,
          decor: Array.isArray(s.decor) ? [...s.decor] : [],
          keepsakes: Array.isArray(s.keepsakes) ? s.keepsakes.map((k) => k.id) : [],
          eventsSeen: s.eventsSeen ?? 0,
          minigameRuns: s.minigameRuns ?? 0,
          minigame: s.minigame
            ? {
                active: true,
                round: s.minigame.round,
                rounds: s.minigame.rounds,
                roundStartAt: s.minigame.roundStartAt,
                zoneStart: s.minigame.zoneStart,
                zoneEnd: s.minigame.zoneEnd,
                score: s.minigame.score,
                taps: [s.minigame.taps[0] ? { ...s.minigame.taps[0] } : null, s.minigame.taps[1] ? { ...s.minigame.taps[1] } : null],
              }
            : null,
          minigameInfo: s.minigameInfo ? { ...s.minigameInfo } : null,
          endingCatalog: Array.isArray(s.endingCatalog) ? s.endingCatalog.map((e) => ({ id: e.id, title: e.title, kind: e.kind, unlocked: !!e.unlocked })) : [],
          eventLog: Array.isArray(s.eventLog) ? s.eventLog.map((e) => ({ eventId: e.eventId, title: e.title, choiceLabel: e.choiceLabel, talent: e.talent || null, affinity: !!e.affinity })) : [],
          save: s.save
            ? {
                status: s.save.status,
                activeSlot: s.save.activeSlot,
                savedAt: s.save.savedAt,
                error: s.save.error || null,
                slots: Array.isArray(s.save.slots) ? s.save.slots.map((x) => ({ ...x })) : [],
              }
            : null,
          ui: {
            sheetOpen: Boolean(sheetOpen),
            sheetAction: sheetOpen || null,
            weekOverlay: !weekEl.hidden,
            nightOverlay: !nightEl.hidden,
            epilogue: !finishEl.hidden,
            saveMenu: !saveMenu.el.hidden,
            savePill: !saveMenu.pill.hidden,
            canSleep: Boolean(s.canSleep),
            myAp: Array.isArray(s.ap) ? s.ap[mySlot] : 0,
            feedCount: Array.isArray(s.feed) ? s.feed.length : 0,
            sceneMode: fx.mode,
            sceneTime: Number(fx.time.toFixed(1)),
            pageHidden: Boolean(document.hidden),
            eventOverlay: !eventEl.hidden,
            eventId: s.event ? s.event.id : null,
            hubOpen: s2.hubOpen,
            hubTab: s2.hubTab,
            mgOverlay: !mgEl.hidden,
            mgResult: s2.mgResult
              ? { score: s2.mgResult.score, perfects: s2.mgResult.perfects, goods: s2.mgResult.goods, coinsGain: s2.mgResult.coinsGain, growthGain: s2.mgResult.growthGain, talentGain: s2.mgResult.talentGain }
              : null,
          },
        };
      },
      getSnapshot() {
        return snap ? JSON.parse(JSON.stringify(snap)) : null;
      },
      getUi() {
        return {
          sheetOpen,
          weekOverlay: !weekEl.hidden,
          epilogue: !finishEl.hidden,
          nightOverlay: !nightEl.hidden,
          saveMenu: !saveMenu.el.hidden,
          state: root.dataset.state,
        };
      },
    };

    if (isTest) {
      const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const waitUntil = async (check, timeoutMs = 4000) => {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          let ok = false;
          try {
            ok = Boolean(check());
          } catch {
            ok = false;
          }
          if (ok) return true;
          await sleepMs(50);
        }
        return false;
      };
      const rotation = ['feed', 'bath', 'play', 'walk', 'train'];
      const defaultChoices = { feed: 'riceball', bath: 'bubbles', play: 'yarn', walk: 'park', train: 'cards' };
      const mustWait = (status) => status === 'sleeping' || status === 'menu';
      debugApi.test = {
        send(payload) {
          try {
            net.sendInput(payload);
          } catch {
            /* ignore */
          }
        },
        act(action, choice) {
          debugApi.test.send({ type: 'act', action, choice });
        },
        sleep() {
          debugApi.test.send({ type: 'sleep' });
        },
        continueWeek() {
          debugApi.test.send({ type: 'continue' });
        },
        saveNew(slot = 1) {
          debugApi.test.send({ type: 'save:new', slot: Number(slot) });
        },
        saveLoad(slot = 1) {
          debugApi.test.send({ type: 'save:load', slot: Number(slot) });
        },
        saveDelete(slot = 1) {
          debugApi.test.send({ type: 'save:delete', slot: Number(slot) });
        },
        backToMenu() {
          debugApi.test.send({ type: 'back-to-menu' });
        },
        async waitFor(check, timeoutMs = 5000) {
          const start = Date.now();
          while (Date.now() - start < timeoutMs) {
            let ok = false;
            try {
              ok = Boolean(check(debugApi.getState(), debugApi.getSnapshot()));
            } catch {
              ok = false;
            }
            if (ok) return true;
            await sleepMs(50);
          }
          return false;
        },
        /** 用今日剩余行动力做事（优先跟搭档做同一件事以触发合拍），然后点睡觉。全程走正常输入。 */
        async autoPlayToday(opts = {}) {
          const timeoutMs = opts.timeoutMs || 12000;
          const start = Date.now();
          while (Date.now() - start < timeoutMs) {
            const st = debugApi.getState();
            if (!st || st.status === 'menu') {
              await sleepMs(80);
              continue;
            }
            if (st.status !== 'playing') break;
            if (!st.ap || st.ap[mySlot] <= 0) break;
            const coins = Number(st.coins) || 0;
            const catalog = currentCatalog ? currentCatalog.actions : [];
            const pickAction = (actionId) => {
              const meta = catalog.find((a) => a.id === actionId);
              if (!meta) return null;
              const affordable = meta.choices.filter((c) => (Number(c.cost) || 0) <= coins);
              if (!affordable.length) return null;
              const def = affordable.find((c) => c.id === defaultChoices[actionId]) || affordable[0];
              return { action: actionId, choice: def.id };
            };
            // 两位家长都用「喂饭 → 洗澡 → 玩耍」的顺序：只要两边节奏接近，就会自然接力成合拍。
            const done = 3 - st.ap[mySlot];
            const choice = pickAction(rotation[done % rotation.length]);
            if (!choice) {
              await sleepMs(100);
              continue;
            }
            const beforeAp = st.ap[mySlot];
            const beforeFeed = st.feedCount;
            debugApi.test.send({ type: 'act', action: choice.action, choice: choice.choice });
            await waitUntil(() => {
              const x = debugApi.getState();
              return !x || x.status !== 'playing' || (x.ap && x.ap[mySlot] < beforeAp) || x.feedCount > beforeFeed;
            }, 3000);
          }
          if (opts.sleepAfter !== false) {
            const st = debugApi.getState();
            if (st && st.status === 'playing' && st.ap && st.ap[mySlot] === 0 && !(st.sleepReady && st.sleepReady[mySlot])) {
              debugApi.test.send({ type: 'sleep' });
              await waitUntil(() => {
                const x = debugApi.getState();
                return !x || x.status !== 'playing' || (x.sleepReady && x.sleepReady[mySlot]);
              }, 3000);
            }
          }
          return debugApi.getState();
        },
        async autoPlayDay(opts = {}) {
          return debugApi.test.autoPlayToday(opts);
        },
        /**
         * 自动玩若干天（两位家长各自在各自页面调用）；遇到周结算 / 毕业会停下来，
         * 由调用者 continueAndWait() 翻页。只使用正常输入，服务端校验照常生效。
         */
        async autoPlayDays(days = 1, opts = {}) {
          let left = Math.max(1, Number(days) || 1);
          const deadline = Date.now() + (Number(opts.timeoutMs) || 120000);
          let guard = 0;
          while (left > 0 && Date.now() < deadline && guard < 240) {
            guard += 1;
            const st = debugApi.getState();
            if (!st || st.status === 'menu') {
              await sleepMs(80);
              continue;
            }
            if (st.status === 'weekSettle' || st.status === 'finished') break;
            if (st.status === 'sleeping') {
              await sleepMs(120);
              continue;
            }
            if (st.status !== 'playing') {
              await sleepMs(100);
              continue;
            }
            const beforeKey = `${st.week}-${st.day}`;
            if (!st.ap || st.ap[mySlot] > 0) {
              await debugApi.test.autoPlayToday({ ...opts, sleepAfter: false });
            }
            const pre = debugApi.getState();
            if (pre && pre.status === 'playing') {
              await debugApi.test.autoPlayToday({ ...opts, sleepAfter: true });
            }
            // 等这一夜过去 / 等搭档也睡下 / 等周结算出现
            const moved = await waitUntil(() => {
              const x = debugApi.getState();
              if (!x) return false;
              if (x.status === 'sleeping' || x.status === 'weekSettle' || x.status === 'finished') return true;
              return x.status === 'playing' && `${x.week}-${x.day}` !== beforeKey;
            }, Number(opts.dayWaitMs) || 45000);
            if (!moved) break;
            const settled = await waitUntil(() => {
              const x = debugApi.getState();
              return !x || x.status !== 'sleeping';
            }, 8000);
            if (!settled) break;
            const after = debugApi.getState();
            if (after && after.status === 'playing') left -= 1;
            else break;
            await sleepMs(120);
          }
          return debugApi.getState();
        },
        async continueAndWait(timeoutMs = 4000) {
          debugApi.test.send({ type: 'continue' });
          await waitUntil(() => {
            const x = debugApi.getState();
            return x.status !== 'weekSettle';
          }, timeoutMs);
          return debugApi.getState();
        },
        /* ---------------- Season 2 测试辅助（全部只发正常输入 game:input） ---------------- */
        event(choice, id) {
          const cur = debugApi.getState().event;
          if (!cur) return false;
          debugApi.test.send({ type: 'event', id: id || cur.id, choice: Number(choice) });
          return true;
        },
        skipEvent() {
          const cur = debugApi.getState().event;
          if (!cur) return false;
          debugApi.test.send({ type: 'event', id: cur.id, choice: -1 });
          return true;
        },
        shop(op, id) {
          debugApi.test.send({ type: 'shop', op, id });
        },
        use(id) {
          debugApi.test.send({ type: 'use', id });
        },
        minigameStart() {
          debugApi.test.send({ type: 'minigame', op: 'start' });
        },
        minigameTap() {
          debugApi.test.send({ type: 'minigame', op: 'tap' });
        },
        async waitForEvent(timeoutMs = 5000) {
          await waitUntil(() => {
            const st = debugApi.getState();
            return !!(st && st.event) || (st && st.status !== 'playing');
          }, timeoutMs);
          const st = debugApi.getState();
          return st ? st.event : null;
        },
        /** 在完美窗口内按服务端时间估算发送一次 tap（leadMs 毫秒后）；只发正常输入。 */
        async minigameAutoTap(leadMs = 70, timeoutMs = 3000) {
          const start = Date.now();
          while (Date.now() - start < timeoutMs) {
            const st = debugApi.getState();
            if (!st.minigame) return false;
            const live = st.minigame;
            if (live.taps && live.taps[mySlot]) return true;
            const serverNow = Date.now() + s2.mgOffset;
            const target = live.roundStartAt + live.zoneStart + leadMs;
            if (serverNow >= target && serverNow <= live.roundStartAt + live.zoneEnd) {
              debugApi.test.send({ type: 'minigame', op: 'tap' });
              return true;
            }
            await sleepMs(Math.min(14, Math.max(2, target - serverNow)));
          }
          return false;
        },
        /** 自动完成一局「团子接接乐」：每拍在完美窗口各拍一次（等待对端/超时结算）。 */
        async autoMinigame({ leadMs = 70, timeoutMs = 16000 } = {}) {
          const start = Date.now();
          const started = await waitUntil(() => {
            const x = debugApi.getState();
            return !!(x && (x.minigame || (x.ui && x.ui.mgResult)));
          }, 3000);
          if (!started) return debugApi.getState();
          while (Date.now() - start < timeoutMs) {
            const st = debugApi.getState();
            if (!st.minigame) break;
            const live = st.minigame;
            if (!(live.taps && live.taps[mySlot])) await debugApi.test.minigameAutoTap(leadMs, 2000);
            await waitUntil(() => {
              const x = debugApi.getState();
              return !x.minigame || x.minigame.round !== live.round;
            }, 2400);
          }
          // 等 minigame-end 事件写入本地结果面板
          await waitUntil(() => {
            const x = debugApi.getState();
            return !x.minigame && !!(x.ui && x.ui.mgResult);
          }, 2500);
          return debugApi.getState();
        },
      };
    }
    window.__dumplingHome = debugApi;

    /* ------------------------------ 清理 ------------------------------ */
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      if (ro) {
        try {
          ro.disconnect();
        } catch {
          /* ignore */
        }
      }
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeydown);
      document.removeEventListener('visibilitychange', onVisibility);
      for (const t of [bubbleTimer, sleepRetryTimer, weekRetryTimer, epilogueTimer, idleTimer]) if (t) clearTimeout(t);
      for (const t of Object.values(statDeltaTimers)) if (t) clearTimeout(t);
      for (const t of toasts) if (t && t.timer) clearTimeout(t.timer);
      toasts = [];
      try {
        saveMenu.destroy();
      } catch {
        /* ignore */
      }
      root.remove();
      if (window.__dumplingHome === debugApi) {
        try {
          delete window.__dumplingHome;
        } catch {
          window.__dumplingHome = undefined;
        }
      }
    }

    return {
      onState: applySnapshot,
      onEvent,
      onOver,
      destroy,
    };
  },
};
