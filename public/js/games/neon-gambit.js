// 霓虹棋局 NEON GAMBIT — 客户端渲染器（1v1 回合制策略棋）
// 只操作 ctx.stage 内部；所有判定 / 计时 / 手牌 / 合法行动以服务器快照为准。
//   · 公共信息：5×5 棋盘、棋子、核心、行动点、倒计时、金库筹码、手牌数量。
//   · 私密信息：自己的手牌、选边选择、当前回合的合法行动（snapshot.legal）只来自自己的快照。
// 操作：点自己的棋子 → 高亮可移动 / 可攻击 / 技能目标 → 点目标；点手牌 → 点高亮目标；
//       技能按钮切换瞄准；「结束回合」提交回合；28 秒超时由服务器自动结束。
// 诊断：window.__neonGambit.state 为只读快照（含自己的手牌与 legal），没有任何改状态入口。
import { audio as sharedAudio } from '../audio.js';

/* ================================================================== *
 * 0. 常量 / 展示用静态数据（与 server/games/neon-gambit.js 保持一致）
 * ================================================================== */
const BOARD = 5;
const VAULT = { r: 2, c: 2 };
const TURN_MS = 28000;
const SETUP_MS = 10000;
const AP_PER_TURN = 2;
const HAND_LIMIT = 3;
const CHIPS_TO_WIN = 3;
const MAX_ROUNDS = 16;
const SEND_GAP_MS = 150;
const SEAT_COLORS = ['#ff5c8a', '#3ee6ff'];
const COLS = 'ABCDE';
const CLOCK_C = 2 * Math.PI * 18;
const CLOCK_CIRC = CLOCK_C.toFixed(2);

const SVG_STRIKER =
  '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M9 36 L28 10 L35 10 L16 36 Z" fill="currentColor" opacity=".92"/><path d="M24 38 L41 13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" opacity=".55"/><circle cx="39" cy="35" r="2.6" fill="currentColor"/></svg>';
const SVG_SENTINEL =
  '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><circle cx="24" cy="24" r="12" fill="none" stroke="currentColor" stroke-width="3.2"/><circle cx="24" cy="24" r="3.4" fill="currentColor"/><path d="M24 4v9M24 35v9M4 24h9M35 24h9" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/></svg>';
const SVG_GUARDIAN =
  '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M24 6 L39 12 V24 C39 33 32 39 24 42 C16 39 9 33 9 24 V12 Z" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linejoin="round"/><path d="M24 15 L31 18.5 V25 C31 29.5 28 32.5 24 34.2 C20 32.5 17 29.5 17 25 V18.5 Z" fill="currentColor" opacity=".78"/></svg>';
const SVG_CORE =
  '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M24 4 L42 24 L24 44 L6 24 Z" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linejoin="round"/><path d="M24 13 L33 24 L24 35 L15 24 Z" fill="currentColor" opacity=".88"/><circle cx="24" cy="24" r="2.6" fill="#1a0b2e"/></svg>';
const SVG_SHIELD_SMALL =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2.6 L20 5.8 V12 C20 17 16.4 20.5 12 22 C7.6 20.5 4 17 4 12 V5.8 Z" fill="currentColor"/></svg>';
const SVG_CARD_SHIELD =
  '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M24 5 L39 11.5 V23 C39 32 32 38 24 42 C16 38 9 32 9 23 V11.5 Z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M24 15 V31 M16 23 H32" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>';
const SVG_CARD_BLINK =
  '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M37 24 C37 32 30 38 22 38 C15 38 10 33 10 27 C10 22 14 18 19 18 C23 18 26 21 26 24 C26 27 24 29 21 29" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/><circle cx="37" cy="24" r="2.4" fill="currentColor"/><circle cx="10" cy="11" r="2" fill="currentColor" opacity=".65"/><circle cx="41" cy="11" r="1.4" fill="currentColor" opacity=".5"/></svg>';
const SVG_CARD_OVERLOAD =
  '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M27 4 L10 27 H21 L18 44 L38 19 H26 Z" fill="currentColor"/><path d="M24 9 L13 25" fill="none" stroke="#fff" stroke-opacity=".4" stroke-width="2" stroke-linecap="round"/></svg>';
const SVG_CARD_RAILGUN =
  '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M8 40 L37 11" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><circle cx="36" cy="12" r="6.4" fill="none" stroke="currentColor" stroke-width="3"/><path d="M8 40 l11 -1.6 M8 40 l1.6 -11" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><path d="M18 22l8-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity=".55"/></svg>';
const SVG_CREST_PRISM =
  '<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><path d="M32 5 L59 55 H5 Z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M32 5 V55" fill="none" stroke="currentColor" stroke-width="2" opacity=".6"/><path d="M18 31 H46" fill="none" stroke="currentColor" stroke-width="2" opacity=".6"/><path d="M32 5 L27 13 H37 Z" fill="currentColor"/><circle cx="32" cy="39" r="4.6" fill="currentColor"/></svg>';
const SVG_CREST_CRIMSON =
  '<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><path d="M14 7 C25 20 27 36 32 57 C21 47 13 35 12 18 Z" fill="currentColor"/><path d="M50 7 C39 20 37 36 32 57 C43 47 51 35 52 18 Z" fill="currentColor" opacity=".72"/><path d="M32 23 L26 39 L32 35 L38 39 Z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/></svg>';
const SVG_CHIP =
  '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><circle cx="16" cy="16" r="12.5" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="16" cy="16" r="7" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 3"/><path d="M16 7 V11 M16 21 V25 M7 16 H11 M21 16 H25" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>';

const UNIT_META = {
  striker: {
    name: '突击',
    en: 'STRIKER',
    svg: SVG_STRIKER,
    hp: 6,
    atk: 2,
    move: 2,
    range: 1,
    skill: {
      name: '裂空斩',
      en: 'REND',
      cost: 1,
      cd: 2,
      brief: '对相邻敌人 3 伤；击毁棋子返还 1 AP',
      desc: '对相邻的一个敌人造成 3 点伤害；若击毁的是棋子，返还 1 行动点',
    },
  },
  sentinel: {
    name: '哨兵',
    en: 'SENTINEL',
    svg: SVG_SENTINEL,
    hp: 4,
    atk: 2,
    move: 1,
    range: 2,
    skill: {
      name: '禁锢弹',
      en: 'LOCKDOWN',
      cost: 1,
      cd: 2,
      brief: '2 格内敌方棋子 1 伤 + 禁锢一回合（不能占金库）',
      desc: '对 2 格内的一个敌方棋子造成 1 点伤害并禁锢：它下个回合不能移动 / 攻击 / 用技能，也不能占领金库',
    },
  },
  guardian: {
    name: '守卫',
    en: 'GUARDIAN',
    svg: SVG_GUARDIAN,
    hp: 8,
    atk: 1,
    move: 1,
    range: 1,
    skill: {
      name: '相位壁垒',
      en: 'AEGIS',
      cost: 1,
      cd: 2,
      brief: '2 格内己方棋子 / 核心 +3 护盾（可以选自己）',
      desc: '为 2 格内的一个己方棋子或核心增加 3 点护盾（可以选自己）',
    },
  },
  core: {
    name: '核心',
    en: 'CORE',
    svg: SVG_CORE,
    hp: 12,
    atk: 0,
    move: 0,
    range: 0,
    skill: null,
  },
};

const CARD_META = {
  shield: {
    name: '相位护盾',
    en: 'SHIELD',
    cost: 1,
    svg: SVG_CARD_SHIELD,
    desc: '己方棋子或核心 +3 护盾',
    long: '为一个己方棋子或核心增加 3 点护盾',
  },
  blink: {
    name: '量子闪现',
    en: 'BLINK',
    cost: 1,
    svg: SVG_CARD_BLINK,
    desc: '己方棋子瞬移到 2 格内空格（无视阻挡）',
    long: '把一枚己方棋子传送到 2 格内的任意空格，无视阻挡；不能落在被占用的格子上',
  },
  overload: {
    name: '过载',
    en: 'OVERLOAD',
    cost: 0,
    svg: SVG_CARD_OVERLOAD,
    desc: '本回合 +1 行动点',
    long: '本回合立即获得 1 行动点（可超过基础上限）',
  },
  railgun: {
    name: '轨道炮',
    en: 'RAILGUN',
    cost: 2,
    svg: SVG_CARD_RAILGUN,
    desc: '任意敌方棋子受 4 点伤害（不可选核心）',
    long: '对任意一个敌方棋子造成 4 点伤害；不能选择核心',
  },
};
const CARD_ORDER = ['shield', 'blink', 'overload', 'railgun'];

const FACTION_META = {
  prism: {
    name: '棱镜议会',
    en: 'PRISM COUNCIL',
    tagline: '双刃并进 · 正面压制',
    desc: '双突击压上，靠机动与裂空斩撕开防线；攻守均衡的经典阵容。',
    roster: ['striker', 'striker', 'sentinel', 'guardian'],
    crest: SVG_CREST_PRISM,
    accent: '#f6c453',
  },
  crimson: {
    name: '绯夜帮',
    en: 'CRIMSON SYNDICATE',
    tagline: '双哨兵布网 · 远程控场',
    desc: '双哨兵交叉火力，禁锢与消耗见长；用射程与站位慢慢勒紧对手。',
    roster: ['striker', 'sentinel', 'sentinel', 'guardian'],
    crest: SVG_CREST_CRIMSON,
    accent: '#ff5c8a',
  },
};
const FACTION_KEYS = ['prism', 'crimson'];

const REASON_TEXT = {
  'core-destroyed': '核心击毁',
  'vault-control': '金库制霸',
  'round-limit': '回合打满',
  draw: '难分高下',
};

/* ================================================================== *
 * 1. 工具
 * ================================================================== */
const esc = (v) =>
  String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const intOr = (v, d) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d);
const numOr = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const isCell = (v) => Array.isArray(v) && v.length === 2 && Number.isInteger(v[0]) && Number.isInteger(v[1]) && v[0] >= 0 && v[0] < BOARD && v[1] >= 0 && v[1] < BOARD;
const validFaction = (v) => (v === 'prism' || v === 'crimson' ? v : null);
const coordText = (r, c) => `${COLS[c] || '?'}${Number.isInteger(r) ? r + 1 : '?'}`;
const clone = (v) => JSON.parse(JSON.stringify(v == null ? null : v));
const seatColor = (slot) => SEAT_COLORS[slot === 1 ? 1 : 0];

function cleanUnit(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.type === 'core' || raw.type === 'striker' || raw.type === 'sentinel' || raw.type === 'guardian' ? raw.type : null;
  if (!type) return null;
  const owner = raw.owner === 1 ? 1 : 0;
  return {
    id: typeof raw.id === 'string' ? raw.id.slice(0, 24) : `u-${owner}`,
    owner,
    type,
    r: clamp(intOr(raw.r, 0), 0, BOARD - 1),
    c: clamp(intOr(raw.c, 0), 0, BOARD - 1),
    hp: clamp(intOr(raw.hp, 0), 0, 999),
    maxHp: clamp(intOr(raw.maxHp, 1), 1, 999),
    shield: clamp(intOr(raw.shield, 0), 0, 999),
    stun: clamp(intOr(raw.stun, 0), 0, 9),
    cooldown: clamp(intOr(raw.cooldown, 0), 0, 9),
  };
}

function cleanCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !CARD_META[raw.type]) return null;
  return { id: raw.id.slice(0, 24), type: raw.type };
}

function cleanLegal(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const units = {};
  if (raw.units && typeof raw.units === 'object') {
    for (const [id, entry] of Object.entries(raw.units)) {
      if (!entry || typeof entry !== 'object') continue;
      units[id] = {
        moves: Array.isArray(entry.moves) ? entry.moves.filter(isCell).map(([r, c]) => [r, c]) : [],
        attacks: Array.isArray(entry.attacks) ? entry.attacks.filter((x) => typeof x === 'string') : [],
        skillTargets: Array.isArray(entry.skillTargets) ? entry.skillTargets.filter((x) => typeof x === 'string') : [],
        skillReady: !!entry.skillReady,
      };
    }
  }
  const cards = {};
  if (raw.cards && typeof raw.cards === 'object') {
    for (const [id, entry] of Object.entries(raw.cards)) {
      if (!entry || typeof entry !== 'object') continue;
      const blink = {};
      if (entry.blink && typeof entry.blink === 'object') {
        for (const [uid, cells] of Object.entries(entry.blink)) {
          blink[uid] = Array.isArray(cells) ? cells.filter(isCell).map(([r, c]) => [r, c]) : [];
        }
      }
      cards[id] = {
        playable: !!entry.playable,
        targets: Array.isArray(entry.targets) ? entry.targets.filter((x) => typeof x === 'string') : [],
        units: Array.isArray(entry.units) ? entry.units.filter((x) => typeof x === 'string') : [],
        blink,
      };
    }
  }
  return { units, cards, canEndTurn: !!raw.canEndTurn };
}

/* ================================================================== *
 * 2. 静态 DOM 片段
 * ================================================================== */
function panelMarkup(prefix, isMe) {
  return `
    <div class="ng__player-head">
      <span class="ng__pdot" aria-hidden="true"></span>
      <b class="ng__pname" id="${prefix}-name"></b>
      ${isMe ? '<span class="ng__youtag">YOU</span>' : ''}
      <span class="ng__faction" id="${prefix}-faction">未选边</span>
    </div>
    <div class="ng__core">
      <div class="ng__core-head"><span class="ng__core-label">核心</span><b class="ng__core-num" id="${prefix}-core-num">12 / 12</b><span class="ng__shieldbadge" id="${prefix}-shield" hidden></span></div>
      <div class="ng__corebar"><i id="${prefix}-core-fill"></i></div>
    </div>
    <div class="ng__meta-row">
      <span class="ng__chips-label">金库</span>
      <span class="ng__chips" id="${prefix}-chips" aria-hidden="true"></span>
      <b class="ng__chips-num" id="${prefix}-chips-num">0/${CHIPS_TO_WIN}</b>
      ${isMe ? '' : `<span class="ng__handbacks" id="${prefix}-handbacks" aria-label="对手手牌数量"></span>`}
    </div>`;
}

function rosterMarkup(key) {
  const f = FACTION_META[key];
  const counts = {};
  for (const t of f.roster) counts[t] = (counts[t] || 0) + 1;
  return ['striker', 'sentinel', 'guardian']
    .filter((t) => counts[t])
    .map(
      (t) =>
        `<span class="ng-roster">${UNIT_META[t].svg}<b>${UNIT_META[t].name}${counts[t] > 1 ? ` ×${counts[t]}` : ''}</b></span>`,
    )
    .join('');
}

function factionCardMarkup(key) {
  const f = FACTION_META[key];
  return `<button class="ng-faction ng-faction--${key}" type="button" data-faction="${key}" aria-pressed="false">
    <span class="ng-faction__crest" aria-hidden="true">${f.crest}</span>
    <span class="ng-faction__body">
      <span class="ng-faction__name">${f.name}</span>
      <span class="ng-faction__en">${f.en}</span>
      <span class="ng-faction__tag">${f.tagline}</span>
      <span class="ng-faction__roster">${rosterMarkup(key)}</span>
      <span class="ng-faction__desc">${f.desc}</span>
    </span>
    <span class="ng-faction__tick" aria-hidden="true">✦ 已锁定</span>
  </button>`;
}

function rulesMarkup() {
  const unitRows = ['striker', 'sentinel', 'guardian']
    .map((t) => {
      const m = UNIT_META[t];
      return `<tr>
        <td><span class="ng-rules-unit">${m.svg}<b>${m.name}</b></span></td>
        <td>${m.hp}</td><td>${m.atk}</td><td>${m.move}</td><td>${m.range}</td>
        <td><b>${m.skill.name}</b>（${m.skill.cost} AP · 冷却 ${m.skill.cd}）<br><span class="ng-rules-muted">${m.skill.desc}。</span></td>
      </tr>`;
    })
    .join('');
  const cardRows = CARD_ORDER.map((k) => {
    const m = CARD_META[k];
    return `<li><b>${m.name}</b>（${m.cost} AP）：${m.long}。</li>`;
  }).join('');
  return `
    <div class="ng__rules-card" role="dialog" aria-modal="true" aria-label="霓虹棋局规则">
      <button class="ng__rules-close" id="ng-rules-close" type="button" aria-label="关闭规则">×</button>
      <span class="ng__kicker">HOUSE RULES · 霓虹棋馆</span>
      <h2>霓虹棋局 · 规则</h2>
      <p class="ng__rules-lead">5×5 霓虹玻璃棋盘，每方 1 枚核心 + 4 枚棋子。先击毁对手核心，或先拿到 ${CHIPS_TO_WIN} 枚金库筹码者胜。每回合 ${AP_PER_TURN} 行动点，限时 ${TURN_MS / 1000} 秒。</p>
      <div class="ng__rules-grid">
        <section>
          <h3>回合与行动</h3>
          <ul>
            <li>每回合开始：行动点重置为 ${AP_PER_TURN}；若手牌不足 ${HAND_LIMIT} 张，补 1 张（手牌上限 ${HAND_LIMIT} 张）。</li>
            <li>移动、攻击、棋子技能各消耗 1 行动点；战术牌按牌面费用消耗。同一枚棋子一回合可以行动多次。</li>
            <li>移动：沿空格逐格行走，不能穿过任何棋子或核心；距离按上下左右计算。攻击：射程内敌人，伤害先扣护盾再扣耐久，攻击不受阻挡。</li>
            <li>按「结束回合」或 ${TURN_MS / 1000} 秒超时即换手；超时不会替你自动行动。</li>
          </ul>
        </section>
        <section>
          <h3>金库与胜负</h3>
          <ul>
            <li>中央格是「霓虹金库」：回合结束时，若己方有一枚未被禁锢的棋子站在金库上，+1 筹码；先到 ${CHIPS_TO_WIN} 枚直接获胜。</li>
            <li>任意一方核心耐久归零 → 立即落败。</li>
            <li>打满 ${MAX_ROUNDS} 轮仍无人获胜：核心耐久高者胜 → 金库筹码多者胜 → 仍相同平局。</li>
          </ul>
          <h3>操作</h3>
          <ul>
            <li>点自己的棋子 → 高亮可移动 / 可攻击格；点「技能」切换技能瞄准；点手牌 → 点高亮目标。</li>
            <li>桌面鼠标点击，<kbd>Esc</kbd> 取消选择 / 关闭规则；手机竖屏直接点按。</li>
            <li>手牌、选边选择只显示在自己的设备上；对手只能看到你的手牌数量。</li>
          </ul>
        </section>
      </div>
      <section class="ng__rules-wide">
        <h3>棋子一览</h3>
        <div class="ng__rules-tablewrap">
          <table class="ng__rules-table">
            <thead><tr><th>棋子</th><th>HP</th><th>攻击</th><th>移动</th><th>射程</th><th>技能</th></tr></thead>
            <tbody>${unitRows}</tbody>
          </table>
        </div>
      </section>
      <section class="ng__rules-wide">
        <h3>战术手牌（4 种）</h3>
        <ul class="ng__rules-cards">${cardRows}</ul>
      </section>
      <p class="ng__rules-foot">金库上的棋子若被「禁锢弹」命中，下个回合无法占点；用守卫、护盾牌与站位守住核心，或者用闪现 / 轨道炮打开缺口。</p>
    </div>`;
}

const LEGEND_MARKUP = `
  <h3>读盘提示</h3>
  <div class="ng__legend-grid">
    <span><i class="ng-lg ng-lg--move"></i>可移动</span>
    <span><i class="ng-lg ng-lg--attack"></i>可攻击</span>
    <span><i class="ng-lg ng-lg--skill"></i>技能目标</span>
    <span><i class="ng-lg ng-lg--card"></i>卡牌目标</span>
    <span><i class="ng-lg ng-lg--rail"></i>轨道炮目标</span>
    <span><i class="ng-lg ng-lg--blink"></i>闪现落点</span>
  </div>
  <p class="ng__legend-note">回合结束时站在金库且未被禁锢：+1 筹码，先到 ${CHIPS_TO_WIN} 枚直接获胜。</p>`;

/* ================================================================== *
 * 3. 渲染器入口
 * ================================================================== */
export default {
  id: 'neon-gambit',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage || typeof stage.appendChild !== 'function') throw new Error('neon-gambit: ctx.stage is required');
    const au = (ctx && ctx.audio) || sharedAudio;
    const mySlot = ctx && ctx.mySlot === 1 ? 1 : 0;
    const otherSlot = 1 - mySlot;
    const net = ctx && ctx.net && typeof ctx.net.sendInput === 'function' ? ctx.net : null;
    const rawPlayers = Array.isArray(ctx && ctx.players) ? ctx.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && Number(x.slot) === slot);
      const n = p && typeof p.name === 'string' ? p.name.replace(/\s+/g, ' ').trim().slice(0, 12) : '';
      return n || (slot === 0 ? '玩家一' : '玩家二');
    });
    const myName = names[mySlot];
    const oppName = names[otherSlot];
    let reduceMotion = false;
    try {
      reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      reduceMotion = false;
    }

    function sfx(name, opts) {
      try {
        if (au && typeof au.sfx === 'function') au.sfx(name, opts || {});
      } catch {
        /* 声音永远不能影响游戏 */
      }
    }
    try {
      if (au && typeof au.startMusic === 'function') au.startMusic('gambit');
    } catch {
      /* BGM 未就绪时安全忽略 */
    }

    /* ---------------- 构建根 DOM ---------------- */
    const root = document.createElement('div');
    root.className = 'ng';
    root.tabIndex = -1;
    root.setAttribute('role', 'application');
    root.setAttribute('aria-label', '霓虹棋局：1v1 回合制策略棋');
    root.dataset.mySlot = String(mySlot);
    root.dataset.phase = 'boot';

    root.innerHTML = `
      <div class="ng__bg" aria-hidden="true">
        <span class="ng__bg-glow ng__bg-glow--gold"></span>
        <span class="ng__bg-glow ng__bg-glow--violet"></span>
        <span class="ng__bg-glow ng__bg-glow--cyan"></span>
        <span class="ng__bg-carpet"></span>
        <span class="ng__bg-dust"></span>
        <span class="ng__bg-vignette"></span>
      </div>
      <img class="ng__watermark" src="/art/games/neon-gambit/emblem.svg" alt="" aria-hidden="true" />

      <div class="ng__shell">
        <header class="ng__top">
          <div class="ng__brand">
            <span class="ng__brand-mark" aria-hidden="true"><img src="/art/games/neon-gambit/emblem.svg" alt=""></span>
            <div class="ng__brand-text"><strong>霓虹棋局</strong><em>NEON GAMBIT · NO.14</em></div>
          </div>
          <div class="ng__round" aria-label="回合进度"><span class="ng__round-label">ROUND</span><b id="ng-round-num">1 / ${MAX_ROUNDS}</b></div>
          <div class="ng__turnpill" id="ng-turn-pill" data-tone="idle"><i aria-hidden="true"></i><span id="ng-turn-text">等待发牌</span></div>
          <div class="ng__ap" id="ng-ap" aria-label="行动点">
            <span class="ng__ap-label">行动点</span>
            <span class="ng__ap-pips" id="ng-ap-pips" aria-hidden="true"></span>
            <b class="ng__ap-num" id="ng-ap-num">0</b>
          </div>
          <div class="ng__clock" id="ng-clock" aria-label="倒计时">
            <svg viewBox="0 0 44 44" aria-hidden="true" focusable="false"><circle class="ng__clock-track" cx="22" cy="22" r="18"></circle><circle class="ng__clock-fill" id="ng-clock-fill" cx="22" cy="22" r="18"></circle></svg>
            <span class="ng__clock-text"><b id="ng-clock-num">—</b><em id="ng-clock-label">发牌</em></span>
          </div>
          <button class="ng__help" id="ng-help" type="button" aria-label="规则说明"><span aria-hidden="true">?</span><em>规则</em></button>
        </header>

        <div class="ng__main">
          <aside class="ng__side ng__side--opp">
            <section class="ng__player ng__player--opp ng__player--p${otherSlot}" id="ng-opp-panel" aria-label="对手">${panelMarkup('opp', false)}</section>
            <section class="ng__legend" aria-hidden="true">${LEGEND_MARKUP}</section>
          </aside>

          <section class="ng__boardcol" id="ng-boardcol" aria-label="棋盘">
            <div class="ng__board" id="ng-board" role="group" aria-label="5×5 霓虹棋盘">
              <div class="ng__grid" id="ng-grid"></div>
            </div>
          </section>

          <aside class="ng__side ng__side--me">
            <section class="ng__player ng__player--me ng__player--p${mySlot}" id="ng-me-panel" aria-label="你">${panelMarkup('me', true)}</section>
            <section class="ng__info" id="ng-info" aria-live="polite">
              <div class="ng__info-main"><b id="ng-info-title">等待发牌</b><p id="ng-info-desc">点选棋子查看属性与技能。</p></div>
              <button class="ng__skill" id="ng-skill" type="button" aria-disabled="true" hidden><span id="ng-skill-name">技能</span><em id="ng-skill-meta"></em></button>
            </section>
            <section class="ng__log" id="ng-log-wrap" aria-label="战报">
              <div class="ng__log-head"><span>战报</span><em>ACTION LOG</em></div>
              <ul id="ng-log-list" class="ng__log-list"></ul>
            </section>
          </aside>
        </div>

        <footer class="ng__handdock">
          <div class="ng__handhead">
            <div class="ng__handtitle"><span>手牌</span><em id="ng-hand-count">0 / ${HAND_LIMIT}</em></div>
            <div class="ng__deckinfo" id="ng-deck-info">牌库 — · 弃牌 —</div>
          </div>
          <button class="ng__end" id="ng-end" type="button" disabled><span class="ng__end-main">结束回合</span><span class="ng__end-sub" id="ng-end-sub">选边中</span></button>
          <div class="ng__hand" id="ng-hand" aria-label="你的手牌"></div>
        </footer>
      </div>

      <div class="ng__boot" id="ng-boot">
        <img src="/art/games/neon-gambit/emblem.svg" alt="" aria-hidden="true">
        <strong>霓虹棋局</strong>
        <span>NEON GAMBIT</span>
        <em>正在洗牌…</em>
      </div>

      <div class="ng__setup" id="ng-setup" hidden>
        <div class="ng__setup-inner" role="dialog" aria-modal="true" aria-label="选择阵营">
          <div class="ng__setup-head">
            <span class="ng__kicker">CHOOSE YOUR CREW</span>
            <h2>选边入座</h2>
            <p>双方各选一套阵营，对手看不到你的选择；两人都锁定后自动开局。</p>
            <div class="ng__setup-clock"><span>选边倒计时</span><b id="ng-setup-timer">10</b></div>
          </div>
          <div class="ng__factions">${factionCardMarkup('prism')}${factionCardMarkup('crimson')}</div>
          <div class="ng__setup-foot">
            <div class="ng__setup-stat"><b id="ng-setup-status">选择你的阵营</b><span id="ng-setup-opp">对手：思考中…</span></div>
            <button class="ng__setup-confirm" id="ng-faction-confirm" type="button" disabled>锁定出战</button>
          </div>
          <p class="ng__setup-hint">锁定后若对手尚未选择，可点另一张卡改选。超时未选默认「棱镜议会」。</p>
        </div>
      </div>

      <div class="ng__rules" id="ng-rules" hidden>${rulesMarkup()}</div>

      <div class="ng__banner" id="ng-banner" aria-hidden="true">
        <span class="ng__banner-kicker" id="ng-banner-kicker"></span>
        <strong class="ng__banner-title" id="ng-banner-title"></strong>
      </div>

      <div class="ng__over" id="ng-over" hidden aria-hidden="true">
        <span class="ng__over-kicker" id="ng-over-kicker"></span>
        <strong class="ng__over-title" id="ng-over-title"></strong>
        <em class="ng__over-sub" id="ng-over-sub"></em>
      </div>

      <div class="ng__toast" id="ng-toast" role="status" aria-live="polite" hidden></div>
      <div class="ng__fx" id="ng-fx" aria-hidden="true"></div>
    `;

    stage.appendChild(root);

    /* ---------------- 元素引用 ---------------- */
    function byId(id) {
      return root.querySelector(`#${id}`);
    }
    const el = {
      shell: root.querySelector('.ng__shell'),
      boardcol: byId('ng-boardcol'),
      board: byId('ng-board'),
      grid: byId('ng-grid'),
      roundNum: byId('ng-round-num'),
      turnPill: byId('ng-turn-pill'),
      turnText: byId('ng-turn-text'),
      ap: byId('ng-ap'),
      apPips: byId('ng-ap-pips'),
      apNum: byId('ng-ap-num'),
      clock: byId('ng-clock'),
      clockFill: byId('ng-clock-fill'),
      clockNum: byId('ng-clock-num'),
      clockLabel: byId('ng-clock-label'),
      help: byId('ng-help'),
      infoTitle: byId('ng-info-title'),
      infoDesc: byId('ng-info-desc'),
      skill: byId('ng-skill'),
      skillName: byId('ng-skill-name'),
      skillMeta: byId('ng-skill-meta'),
      logWrap: byId('ng-log-wrap'),
      logList: byId('ng-log-list'),
      hand: byId('ng-hand'),
      handCount: byId('ng-hand-count'),
      deckInfo: byId('ng-deck-info'),
      endBtn: byId('ng-end'),
      endSub: byId('ng-end-sub'),
      handDock: root.querySelector('.ng__handdock'),
      boot: byId('ng-boot'),
      setup: byId('ng-setup'),
      setupTimer: byId('ng-setup-timer'),
      setupStatus: byId('ng-setup-status'),
      setupOpp: byId('ng-setup-opp'),
      setupConfirm: byId('ng-faction-confirm'),
      rules: byId('ng-rules'),
      rulesClose: byId('ng-rules-close'),
      banner: byId('ng-banner'),
      bannerKicker: byId('ng-banner-kicker'),
      bannerTitle: byId('ng-banner-title'),
      over: byId('ng-over'),
      overKicker: byId('ng-over-kicker'),
      overTitle: byId('ng-over-title'),
      overSub: byId('ng-over-sub'),
      toast: byId('ng-toast'),
      fx: byId('ng-fx'),
    };
    function playerRefs(prefix) {
      return {
        panel: byId(`ng-${prefix}-panel`),
        name: byId(`${prefix}-name`),
        faction: byId(`${prefix}-faction`),
        coreNum: byId(`${prefix}-core-num`),
        coreFill: byId(`${prefix}-core-fill`),
        shield: byId(`${prefix}-shield`),
        chips: byId(`${prefix}-chips`),
        chipsNum: byId(`${prefix}-chips-num`),
        handbacks: prefix === 'opp' ? byId(`${prefix}-handbacks`) : null,
      };
    }
    el.me = playerRefs('me');
    el.opp = playerRefs('opp');
    const factionBtns = Array.from(root.querySelectorAll('.ng-faction'));

    // 棋盘格只建一次
    const cells = [];
    for (let r = 0; r < BOARD; r += 1) {
      for (let c = 0; c < BOARD; c += 1) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ng-cell${(r + c) % 2 ? ' ng-cell--alt' : ''}${r === VAULT.r && c === VAULT.c ? ' is-vault' : ''}`;
        btn.dataset.r = String(r);
        btn.dataset.c = String(c);
        btn.innerHTML = `<span class="ng-cell__coord" aria-hidden="true">${coordText(r, c)}</span><span class="ng-cell__content"></span>`;
        el.grid.appendChild(btn);
        cells.push({
          btn,
          content: btn.querySelector('.ng-cell__content'),
          sig: '',
          cls: '',
          aria: '',
        });
      }
    }

    /* ---------------- 本地状态（仅表现；权威状态来自快照） ---------------- */
    const S = {
      destroyed: false,
      hasState: false,
      everSnap: false,
      phase: 'boot',
      round: 1,
      maxRounds: MAX_ROUNDS,
      turn: 0,
      turnNo: 0,
      ap: 0,
      apPerTurn: AP_PER_TURN,
      chips: [0, 0],
      factions: [null, null],
      picked: [false, false],
      units: [],
      hand: [],
      handCounts: [0, 0],
      deckCounts: [0, 0],
      discardCounts: [0, 0],
      handLimit: HAND_LIMIT,
      legal: null,
      myPick: null,
      setupChoice: null,
      pickPending: false,
      turnMs: TURN_MS,
      turnT: 0,
      setupMs: SETUP_MS,
      setupT: 0,
      anchorPerf: 0,
      winner: null,
      reason: null,
      overResult: null,
      overShown: false,
      inspectId: null,
      mode: 'idle', // idle | unit | skill | card | blink
      selectedUnitId: null,
      selectedCardId: null,
      blinkUnitId: null,
      lastSendAt: -1e9,
      unitTypes: new Map(),
      unitPos: new Map(),
      prevChips: [0, 0],
      handSig: '',
      infoSig: '',
      setupSig: '',
      logSig: '',
      bannerTimer: null,
      toastTimer: null,
      clockKey: '',
      tickSec: -1,
      timers: new Set(),
      raf: 0,
      rafLayout: 0,
      ro: null,
      lastSecShown: -1,
      lastSetupSecShown: -1,
      log: [],
    };
    S.box = [el.me, el.opp];

    function after(ms, fn) {
      const id = setTimeout(() => {
        S.timers.delete(id);
        if (!S.destroyed) {
          try {
            fn();
          } catch {
            /* ignore */
          }
        }
      }, ms);
      S.timers.add(id);
      return id;
    }

    function myTurnNow() {
      return S.phase === 'playing' && S.turn === mySlot;
    }
    function unitById(id) {
      for (const u of S.units) if (u.id === id) return u;
      return null;
    }
    function unitAtCell(r, c) {
      for (const u of S.units) if (u.r === r && u.c === c) return u;
      return null;
    }
    function unitLabel(id) {
      const t = S.unitTypes.get(id);
      return (UNIT_META[t] && UNIT_META[t].name) || '棋子';
    }
    function whoOf(slot) {
      return slot === mySlot ? '你' : '对手';
    }
    function unitPos(id) {
      const p = S.unitPos.get(id);
      return Array.isArray(p) ? p : null;
    }

    /* ---------------- 选择状态 ---------------- */
    function resetSelectionLocal() {
      S.mode = 'idle';
      S.selectedUnitId = null;
      S.selectedCardId = null;
      S.blinkUnitId = null;
      S.inspectId = null;
    }
    function clearSelection() {
      resetSelectionLocal();
      refreshSelection();
    }
    function selectUnit(id) {
      const u = unitById(id);
      if (!u || u.owner !== mySlot || u.type === 'core') return;
      S.mode = 'unit';
      S.selectedUnitId = id;
      S.selectedCardId = null;
      S.blinkUnitId = null;
      S.inspectId = null;
      refreshSelection();
      sfx('ui-click', { gain: 0.36, rate: 1.04 });
    }
    function refreshSelection() {
      renderCells();
      updateHand();
      refreshInfo();
    }

    /* ---------------- 输入发送 ---------------- */
    function sendInput(payload) {
      if (!net) return false;
      const t = performance.now();
      if (t - S.lastSendAt < SEND_GAP_MS) return false;
      S.lastSendAt = t;
      try {
        net.sendInput(payload);
      } catch {
        return false;
      }
      return true;
    }

    function softError(text) {
      sfx('ui-error', { gain: 0.22 });
      toast(text);
    }

    /* ---------------- 棋盘点击 ---------------- */
    function handleCellClick(r, c) {
      if (!S.everSnap || S.phase !== 'playing') return;
      const target = unitAtCell(r, c);
      if (!myTurnNow()) {
        // 对手回合：只允许查看属性，不发输入
        if (target) {
          S.inspectId = target.id;
          refreshSelection();
          sfx('ui-click', { gain: 0.22 });
        } else if (S.inspectId) {
          S.inspectId = null;
          refreshSelection();
        }
        return;
      }
      if (!S.legal) return;

      if (S.mode === 'unit') {
        const actorId = S.selectedUnitId;
        const entry = actorId ? S.legal.units[actorId] : null;
        if (entry && target && target.owner !== mySlot && entry.attacks.includes(target.id)) {
          if (sendInput({ type: 'attack', unitId: actorId, targetId: target.id })) sfx('ui-click', { gain: 0.32 });
          return;
        }
        if (entry && !target && entry.moves.some(([rr, cc]) => rr === r && cc === c)) {
          if (sendInput({ type: 'move', unitId: actorId, to: [r, c] })) sfx('ui-click', { gain: 0.28 });
          return;
        }
        if (target && target.owner === mySlot && target.type !== 'core') {
          if (target.id === actorId) clearSelection();
          else selectUnit(target.id);
          return;
        }
        if (target) {
          S.mode = 'idle';
          S.selectedUnitId = null;
          S.selectedCardId = null;
          S.blinkUnitId = null;
          S.inspectId = target.id;
          refreshSelection();
          sfx('ui-click', { gain: 0.22 });
          return;
        }
        clearSelection();
        return;
      }

      if (S.mode === 'skill') {
        const actorId = S.selectedUnitId;
        const entry = actorId ? S.legal.units[actorId] : null;
        if (entry && target && entry.skillTargets.includes(target.id)) {
          S.mode = 'unit';
          if (sendInput({ type: 'skill', unitId: actorId, targetId: target.id })) sfx('ui-click', { gain: 0.32 });
          refreshSelection();
          return;
        }
        if (target && target.owner === mySlot && target.type !== 'core') {
          if (target.id === actorId) {
            S.mode = 'unit';
            refreshSelection();
          } else {
            selectUnit(target.id);
          }
          return;
        }
        if (target) {
          S.mode = 'idle';
          S.selectedUnitId = null;
          S.selectedCardId = null;
          S.blinkUnitId = null;
          S.inspectId = target.id;
          refreshSelection();
          return;
        }
        clearSelection();
        return;
      }

      if (S.mode === 'card' || S.mode === 'blink') {
        const card = S.hand.find((x) => x.id === S.selectedCardId);
        const info = card && S.legal ? S.legal.cards[card.id] : null;
        if (!card || !info) {
          clearSelection();
          return;
        }
        if (card.type === 'shield' || card.type === 'railgun') {
          if (target && info.targets.includes(target.id)) {
            const cardId = card.id;
            clearSelection();
            if (sendInput({ type: 'play-card', cardId, targetId: target.id })) sfx('ui-click', { gain: 0.32 });
            return;
          }
          clearSelection();
          softError('已取消');
          return;
        }
        if (card.type === 'blink') {
          if (S.mode === 'card') {
            if (target && info.units.includes(target.id)) {
              S.mode = 'blink';
              S.blinkUnitId = target.id;
              refreshSelection();
              sfx('ui-click', { gain: 0.3 });
              return;
            }
            clearSelection();
            softError('已取消');
            return;
          }
          if (
            !target &&
            S.blinkUnitId &&
            info.blink &&
            Array.isArray(info.blink[S.blinkUnitId]) &&
            info.blink[S.blinkUnitId].some(([rr, cc]) => rr === r && cc === c)
          ) {
            const payload = { type: 'play-card', cardId: card.id, unitId: S.blinkUnitId, to: [r, c] };
            clearSelection();
            if (sendInput(payload)) sfx('ui-click', { gain: 0.32 });
            return;
          }
          if (target && info.units.includes(target.id)) {
            S.blinkUnitId = target.id;
            refreshSelection();
            return;
          }
          clearSelection();
          softError('已取消');
          return;
        }
        clearSelection();
        return;
      }

      // idle
      if (target && target.owner === mySlot && target.type !== 'core') {
        selectUnit(target.id);
      } else if (target) {
        S.inspectId = target.id;
        refreshSelection();
        sfx('ui-click', { gain: 0.22 });
      } else if (S.inspectId) {
        S.inspectId = null;
        refreshSelection();
      }
    }

    /* ---------------- 手牌点击 ---------------- */
    function handleCardClick(cardId) {
      if (!S.everSnap || S.phase !== 'playing') return;
      if (!myTurnNow()) {
        softError('对手回合，轮到你时再出牌');
        return;
      }
      const card = S.hand.find((x) => x.id === cardId);
      const info = S.legal ? S.legal.cards[cardId] : null;
      if (!card || !info) return;
      const meta = CARD_META[card.type];
      if (
        (S.mode === 'card' && S.selectedCardId === cardId) ||
        (S.mode === 'blink' && S.selectedCardId === cardId)
      ) {
        clearSelection();
        return;
      }
      if (!info.playable) {
        if (S.ap < meta.cost) softError('行动点不足');
        else softError('现在没有合法目标');
        return;
      }
      if (card.type === 'overload') {
        clearSelection();
        if (sendInput({ type: 'play-card', cardId })) sfx('ui-click', { gain: 0.3 });
        return;
      }
      S.mode = 'card';
      S.selectedCardId = cardId;
      S.selectedUnitId = null;
      S.blinkUnitId = null;
      S.inspectId = null;
      refreshSelection();
      sfx('ui-click', { gain: 0.32, rate: 1.08 });
    }

    /* ---------------- 技能按钮 ---------------- */
    function handleSkillClick() {
      if (!S.everSnap || S.phase !== 'playing') return;
      if (!myTurnNow()) return;
      if (S.mode === 'skill') {
        S.mode = 'unit';
        refreshSelection();
        sfx('ui-close', { gain: 0.25 });
        return;
      }
      if (S.mode !== 'unit' || !S.selectedUnitId) return;
      const u = unitById(S.selectedUnitId);
      if (!u || u.owner !== mySlot || u.type === 'core') return;
      const meta = UNIT_META[u.type];
      const entry = S.legal ? S.legal.units[u.id] : null;
      if (u.stun > 0) {
        softError('被禁锢中，本回合无法使用技能');
        return;
      }
      if (u.cooldown > 0) {
        softError(`技能冷却中（还需 ${u.cooldown} 回合）`);
        return;
      }
      if (S.ap < 1) {
        softError('行动点不足');
        return;
      }
      if (!entry || !entry.skillTargets.length) {
        softError(`${meta.skill.name} 现在没有可选目标`);
        return;
      }
      S.mode = 'skill';
      refreshSelection();
      sfx('ui-open', { gain: 0.32 });
    }

    /* ---------------- 结束回合 / 选边 / 规则 ---------------- */
    function handleEndTurn() {
      if (!S.everSnap || S.phase !== 'playing' || !myTurnNow()) return;
      if (sendInput({ type: 'end-turn' })) {
        clearSelection();
        sfx('ui-click', { gain: 0.3, rate: 0.95 });
      }
    }
    function handleFactionClick(key) {
      if (S.phase !== 'setup' || !S.everSnap) return;
      if (!FACTION_META[key] || S.setupChoice === key) return;
      S.setupChoice = key;
      S.pickPending = false;
      refreshSetup();
      sfx('ui-click', { gain: 0.36, rate: key === 'crimson' ? 0.94 : 1.04 });
    }
    function handleConfirmClick() {
      if (S.phase !== 'setup' || !S.everSnap || !S.setupChoice) return;
      const faction = S.setupChoice;
      if (S.picked[mySlot] && S.myPick === faction) return;
      if (sendInput({ type: 'pick-faction', faction })) {
        S.pickPending = true;
        refreshSetup();
        sfx('ui-ready', { gain: 0.4 });
      }
    }
    function openRules() {
      if (!el.rules.hidden) return;
      el.rules.hidden = false;
      sfx('ui-open', { gain: 0.32 });
    }
    function closeRules() {
      if (el.rules.hidden) return;
      el.rules.hidden = true;
      sfx('ui-close', { gain: 0.28 });
    }

    /* ================================================================== *
     * 4. 渲染
     * ================================================================== */
    const TURN_PILL = { idle: '选边入座', you: '你的回合', opp: '对手回合', over: '对局结束' };

    function renderAll() {
      const myTurn = myTurnNow();
      root.dataset.phase = S.phase;
      root.dataset.myTurn = myTurn ? '1' : '0';
      root.dataset.over = S.overShown ? S.overOutcome || '' : '';
      el.boot.hidden = S.everSnap;
      const showSetup = S.everSnap && S.phase === 'setup';
      if (el.setup.hidden === showSetup) el.setup.hidden = !showSetup;

      // HUD
      el.roundNum.textContent = `${S.round} / ${S.maxRounds}`;
      const pillTone = S.phase === 'setup' || S.phase === 'boot' ? 'idle' : S.phase === 'over' ? 'over' : myTurn ? 'you' : 'opp';
      if (el.turnPill.dataset.tone !== pillTone) el.turnPill.dataset.tone = pillTone;
      const pillText = S.phase === 'boot' || S.phase === 'setup' ? TURN_PILL.idle : S.phase === 'over' ? TURN_PILL.over : myTurn ? TURN_PILL.you : TURN_PILL.opp;
      if (el.turnText.textContent !== pillText) el.turnText.textContent = pillText;
      updateAp(myTurn);
      updateEnd(myTurn);
      updatePlayers(myTurn);
      refreshSetup();
      renderCells();
      updateHand();
      refreshInfo();
      refreshLog();
      updateOverlay();
    }

    function updateAp() {
      const pips = Math.max(AP_PER_TURN, S.ap);
      let html = '';
      for (let i = 0; i < pips; i += 1) {
        html += `<i class="ng-appip${i < S.ap ? ' is-on' : ''}${i >= AP_PER_TURN ? ' is-extra' : ''}"></i>`;
      }
      const sig = `${S.ap}|${AP_PER_TURN}|${myTurnNow() ? 1 : 0}`;
      if (sig !== S.apSig) {
        S.apSig = sig;
        el.apPips.innerHTML = html;
        el.apNum.textContent = String(S.ap);
        el.ap.setAttribute('aria-label', `行动点 ${S.ap}${myTurnNow() ? '' : '（当前回合方）'}`);
      }
    }

    function updateEnd(myTurn) {
      let sub;
      if (S.phase === 'boot' || S.phase === 'setup') sub = '选边中';
      else if (S.phase === 'over') sub = '对局结束';
      else sub = myTurn ? 'END TURN' : '等待对手';
      const canEnd = myTurn;
      if (el.endBtn.disabled === canEnd) el.endBtn.disabled = !canEnd;
      if (el.endSub.textContent !== sub) el.endSub.textContent = sub;
      const cls = canEnd ? 'ng__end is-live' : 'ng__end';
      if (el.endBtn.className !== cls) el.endBtn.className = cls;
    }

    function updatePlayers(myTurn) {
      for (let slot = 0; slot < 2; slot += 1) {
        const ref = slot === mySlot ? el.me : el.opp;
        const active = S.phase === 'playing' && S.turn === slot;
        const name = slot === mySlot ? myName : oppName;
        if (ref.name.textContent !== name) ref.name.textContent = name;
        const fac = S.factions[slot];
        const facText = fac ? FACTION_META[fac].name : '未选边';
        if (ref.faction.textContent !== facText) ref.faction.textContent = facText;
        ref.faction.dataset.faction = fac || '';
        if (ref.panel.classList.contains('is-active') !== active) ref.panel.classList.toggle('is-active', active);
        const core = S.units.find((u) => u.type === 'core' && u.owner === slot);
        const hp = core ? core.hp : (S.phase === 'setup' || S.phase === 'boot' ? 12 : 0);
        const maxHp = core ? core.maxHp : 12;
        const shield = core ? core.shield : 0;
        const coreText = `${hp} / ${maxHp}`;
        if (ref.coreNum.textContent !== coreText) ref.coreNum.textContent = coreText;
        ref.coreFill.style.width = `${clamp(Math.round((hp / Math.max(1, maxHp)) * 100), 0, 100)}%`;
        ref.coreFill.classList.toggle('is-low', hp / Math.max(1, maxHp) <= 0.34);
        const shieldText = shield > 0 ? `护盾 ${shield}` : '';
        if (ref.shield.hidden !== (shield <= 0)) ref.shield.hidden = shield <= 0;
        if (shield > 0 && ref.shield.textContent !== shieldText) ref.shield.textContent = shieldText;

        const chips = S.chips[slot] || 0;
        const chipSig = `${chips}|${S.chips[slot] === undefined ? 0 : 1}`;
        if (ref.chipsSig !== chipSig) {
          ref.chipsSig = chipSig;
          let chtml = '';
          for (let i = 0; i < CHIPS_TO_WIN; i += 1) {
            chtml += `<i class="ng-chip${i < chips ? ' is-on' : ''}${i === chips - 1 && S.prevChips[slot] < chips ? ' is-pop' : ''}"></i>`;
          }
          ref.chips.innerHTML = chtml;
          ref.chipsNum.textContent = `${chips}/${CHIPS_TO_WIN}`;
        }
        if (ref.handbacks) {
          const count = S.handCounts[slot] || 0;
          const backsSig = String(count);
          if (ref.backsSig !== backsSig) {
            ref.backsSig = backsSig;
            let b = '';
            for (let i = 0; i < Math.min(3, count); i += 1) b += '<i class="ng-back"></i>';
            ref.handbacks.innerHTML = `${b}<b>×${count}</b>`;
            ref.handbacks.setAttribute('aria-label', `对手手牌 ${count} 张`);
          }
        }
        S.prevChips[slot] = chips;
      }
    }

    function refreshSetup() {
      const show = S.phase === 'setup';
      const choice = S.setupChoice || (show ? S.myPick : null);
      const serverConfirmed = !!S.myPick && !!S.picked[mySlot];
      const confirmedNow = serverConfirmed && S.myPick === choice;
      const pending = S.pickPending;
      const sig = `${show}|${choice || ''}|${S.myPick || ''}|${S.picked[mySlot] ? 1 : 0}|${S.picked[otherSlot] ? 1 : 0}|${pending ? 1 : 0}`;
      if (sig === S.setupSig) return;
      S.setupSig = sig;
      for (const btn of factionBtns) {
        const key = btn.dataset.faction;
        const sel = key === choice;
        const conf = sel && confirmedNow;
        btn.classList.toggle('is-selected', sel);
        btn.classList.toggle('is-confirmed', conf);
        btn.setAttribute('aria-pressed', sel ? 'true' : 'false');
      }
      let status;
      if (confirmedNow) status = `你已锁定：${FACTION_META[choice].name}`;
      else if (pending && choice) status = `锁定 ${FACTION_META[choice].name}…`;
      else if (choice) status = `已选择：${FACTION_META[choice].name}`;
      else status = '选择你的阵营';
      if (el.setupStatus.textContent !== status) el.setupStatus.textContent = status;
      const oppText = `对手：${S.picked[otherSlot] ? '已锁定' : '思考中…'}`;
      if (el.setupOpp.textContent !== oppText) el.setupOpp.textContent = oppText;
      let btnText = '锁定出战';
      let disabled = true;
      if (pending) {
        btnText = '锁定中…';
        disabled = true;
      } else if (confirmedNow) {
        btnText = '已锁定 · 等待对手';
        disabled = true;
      } else if (choice) {
        btnText = `锁定 ${FACTION_META[choice].name}`;
        disabled = false;
      }
      if (el.setupConfirm.textContent !== btnText) el.setupConfirm.textContent = btnText;
      if (el.setupConfirm.disabled !== disabled) el.setupConfirm.disabled = disabled;
    }

    function flagsForCell(r, c, occupant) {
      const flags = [];
      if (!myTurnNow() || !S.legal) return flags;
      const id = occupant ? occupant.id : null;
      if (S.mode === 'unit' && S.selectedUnitId) {
        const entry = S.legal.units[S.selectedUnitId];
        if (entry) {
          if (occupant && occupant.owner !== mySlot && entry.attacks.includes(id)) flags.push('is-attack');
          if (!occupant && entry.moves.some(([rr, cc]) => rr === r && cc === c)) flags.push('is-move');
        }
      } else if (S.mode === 'skill' && S.selectedUnitId) {
        const entry = S.legal.units[S.selectedUnitId];
        if (entry && occupant && entry.skillTargets.includes(id)) flags.push('is-skill');
      } else if (S.mode === 'card' && S.selectedCardId) {
        const card = S.hand.find((x) => x.id === S.selectedCardId);
        const info = S.legal.cards[S.selectedCardId];
        if (card && info && occupant) {
          if (card.type === 'shield') {
            if (info.targets && info.targets.includes(id)) flags.push('is-card');
          } else if (card.type === 'railgun') {
            if (info.targets && info.targets.includes(id)) flags.push('is-rail');
          } else if (card.type === 'blink') {
            if (info.units && info.units.includes(id)) flags.push('is-card');
          }
        }
      } else if (S.mode === 'blink' && S.selectedCardId) {
        const card = S.hand.find((x) => x.id === S.selectedCardId);
        const info = S.legal.cards[S.selectedCardId];
        if (card && info) {
          if (!occupant && S.blinkUnitId && info.blink && Array.isArray(info.blink[S.blinkUnitId]) && info.blink[S.blinkUnitId].some(([rr, cc]) => rr === r && cc === c)) {
            flags.push('is-blink');
          }
          if (occupant && info.units && info.units.includes(id)) flags.push('is-card');
        }
      }
      return flags;
    }

    function unitHTML(u) {
      const meta = UNIT_META[u.type] || UNIT_META.core;
      const pct = clamp(Math.round((u.hp / Math.max(1, u.maxHp)) * 100), 0, 100);
      const hpTone = pct <= 25 ? 'low' : pct <= 50 ? 'mid' : 'high';
      let tag = meta.name;
      if (u.type === 'core') tag = '核心';
      else if (u.stun > 0) tag = '禁锢';
      else if (u.cooldown > 0) tag = `CD${u.cooldown}`;
      const cls = ['ng-unit', `ng-unit--${u.type}`, `ng-unit--p${u.owner}`];
      if (u.stun > 0) cls.push('is-stunned');
      if (u.cooldown > 0) cls.push('is-cooling');
      if (u.type === 'core') cls.push('is-core');
      return `<span class="${cls.join(' ')}">
        ${u.shield > 0 ? `<span class="ng-unitbadge ng-unitbadge--shield">${SVG_SHIELD_SMALL}<b>${u.shield}</b></span>` : ''}
        <span class="ng-token">${meta.svg}<span class="ng-token__tag">${esc(tag)}</span></span>
        <span class="ng-hpbar ng-hpbar--${hpTone}"><i style="width:${pct}%"></i></span>
        <span class="ng-hpnum">${u.hp}</span>
      </span>`;
    }

    const VAULT_HTML = `<span class="ng-vault"><span class="ng-vault__ico">${SVG_CHIP}</span><b>金库</b><em>回合结束 +1</em></span>`;

    function renderCells() {
      const myTurn = myTurnNow();
      // 先标记是否有棋子可被点击：用于 aria
      for (let r = 0; r < BOARD; r += 1) {
        for (let c = 0; c < BOARD; c += 1) {
          const i = r * BOARD + c;
          const cell = cells[i];
          const occupant = unitAtCell(r, c);
          const flags = flagsForCell(r, c, occupant);
          let cls = `ng-cell${(r + c) % 2 ? ' ng-cell--alt' : ''}${r === VAULT.r && c === VAULT.c ? ' is-vault' : ''}`;
          if (flags.length) cls += ` ${flags.join(' ')}`;
          if (occupant) {
            if ((S.mode === 'unit' || S.mode === 'skill') && S.selectedUnitId === occupant.id) cls += ' is-selected';
            if (S.mode === 'blink' && S.blinkUnitId === occupant.id) cls += ' is-anchor';
            if (S.mode === 'idle' && S.inspectId === occupant.id) cls += ' is-inspected';
          }
          if (cell.cls !== cls) {
            cell.cls = cls;
            cell.btn.className = cls;
          }
          const contentSig = occupant
            ? `${occupant.id}|${occupant.hp}|${occupant.maxHp}|${occupant.shield}|${occupant.stun}|${occupant.cooldown}|${occupant.owner}|${occupant.type}`
            : r === VAULT.r && c === VAULT.c
              ? 'vault'
              : 'empty';
          if (cell.sig !== contentSig) {
            cell.sig = contentSig;
            cell.content.innerHTML = occupant
              ? unitHTML(occupant)
              : r === VAULT.r && c === VAULT.c
                ? VAULT_HTML
                : '';
          }
          // aria：无 hover 依赖，读屏也能知道格子状态与提示
          let aria = `${coordText(r, c)}`;
          if (r === VAULT.r && c === VAULT.c) aria += ' 金库';
          if (occupant) {
            const ownerLabel = occupant.owner === mySlot ? '我方' : '敌方';
            aria += `，${ownerLabel}${UNIT_META[occupant.type].name}，耐久 ${occupant.hp}/${occupant.maxHp}`;
            if (occupant.shield > 0) aria += `，护盾 ${occupant.shield}`;
            if (occupant.stun > 0) aria += '，被禁锢';
            if (occupant.cooldown > 0) aria += `，技能冷却 ${occupant.cooldown}`;
          } else {
            aria += '，空格';
          }
          if (flags.includes('is-move')) aria += '，可移动';
          if (flags.includes('is-attack')) aria += '，可攻击';
          if (flags.includes('is-skill')) aria += '，技能目标';
          if (flags.includes('is-card')) aria += '，卡牌目标';
          if (flags.includes('is-rail')) aria += '，轨道炮目标';
          if (flags.includes('is-blink')) aria += '，闪现落点';
          if (cell.aria !== aria) {
            cell.aria = aria;
            cell.btn.setAttribute('aria-label', aria);
          }
        }
      }
      if (root.dataset.myTurn !== (myTurn ? '1' : '0')) root.dataset.myTurn = myTurn ? '1' : '0';
    }

    function cardHTML(card, playable, selected, myTurn) {
      const meta = CARD_META[card.type];
      const cls = [
        'ng-card',
        `ng-card--${card.type}`,
        selected ? 'is-selected' : '',
        !playable || !myTurn ? 'is-disabled' : '',
        !myTurn ? 'is-locked' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const aria = `${meta.name}，${meta.cost} 行动点，${meta.long}${!playable && myTurn ? '，当前不可用' : ''}`;
      return `<button class="${cls}" type="button" data-card-id="${esc(card.id)}" data-card-type="${card.type}" aria-label="${esc(aria)}" aria-pressed="${selected ? 'true' : 'false'}">
        <span class="ng-card__cost" aria-hidden="true">${meta.cost}</span>
        <span class="ng-card__icon" aria-hidden="true">${meta.svg}</span>
        <span class="ng-card__name">${meta.name}</span>
        <span class="ng-card__en">${meta.en}</span>
        <span class="ng-card__desc">${meta.desc}</span>
        <span class="ng-card__perf" aria-hidden="true"></span>
      </button>`;
    }

    function updateHand() {
      const myTurn = myTurnNow();
      const entries = S.hand.map((c) => {
        const info = S.legal && S.legal.cards ? S.legal.cards[c.id] : null;
        return `${c.id}:${c.type}:${info && info.playable ? 1 : 0}`;
      });
      const sig = `${myTurn ? 1 : 0}|${S.ap}|${entries.join(',')}|${S.mode}|${S.selectedCardId || ''}|${S.phase}`;
      if (sig === S.handSig) return;
      S.handSig = sig;
      if (!S.hand.length) {
        const emptyText = S.phase === 'playing' ? '手牌已空 · 下回合补牌' : S.phase === 'over' ? '本局已结束' : '等待发牌…';
        el.hand.innerHTML = `<div class="ng-hand__empty">${emptyText}</div>`;
      } else {
        el.hand.innerHTML = S.hand
          .map((c) => {
            const info = S.legal && S.legal.cards ? S.legal.cards[c.id] : null;
            const selected =
              (S.mode === 'card' && S.selectedCardId === c.id) || (S.mode === 'blink' && S.selectedCardId === c.id);
            return cardHTML(c, !!(info && info.playable), selected, myTurn);
          })
          .join('');
      }
      const handText = `${S.hand.length} / ${S.handLimit || HAND_LIMIT}`;
      if (el.handCount.textContent !== handText) el.handCount.textContent = handText;
      const deckText =
        S.phase === 'playing' || S.phase === 'over'
          ? `牌库 ${S.deckCounts[mySlot] || 0} · 弃牌 ${S.discardCounts[mySlot] || 0}`
          : '牌库 — · 弃牌 —';
      if (el.deckInfo.textContent !== deckText) el.deckInfo.textContent = deckText;
      el.hand.classList.toggle('is-waiting', !myTurn && S.phase === 'playing');
    }

    function unitInfoText(u) {
      const meta = UNIT_META[u.type] || UNIT_META.core;
      const owner = u.owner === mySlot ? '我方' : '敌方';
      if (u.type === 'core') {
        return {
          title: `核心 · ${owner}`,
          desc: `耐久 ${u.hp}/${u.maxHp}${u.shield > 0 ? ` · 护盾 ${u.shield}` : ''}。核心不会行动；被击毁即告负。守卫的「相位壁垒」或护盾牌都能保护它。`,
        };
      }
      let desc = `HP ${u.hp}/${u.maxHp}${u.shield > 0 ? ` · 护盾 ${u.shield}` : ''} · 攻击 ${meta.atk} · 移动 ${meta.move} · 射程 ${meta.range}。技能·${meta.skill.name}（${meta.skill.cost} AP / 冷却 ${meta.skill.cd}）：${meta.skill.brief || meta.skill.desc}。`;
      if (u.stun > 0) desc += ' 【禁锢】本回合无法行动，也不能占领金库。';
      else if (u.cooldown > 0) desc += ` 【技能冷却 ${u.cooldown} 回合】`;
      return { title: `${meta.name} · ${owner}`, desc };
    }

    function refreshInfo() {
      const myTurn = myTurnNow();
      let title = '';
      let desc = '';
      let showSkill = false;
      let skillLabel = '';
      let skillMeta = '';
      let skillDisabled = false;
      let skillCancel = false;

      if (!S.everSnap || S.phase === 'boot') {
        title = '等待发牌';
        desc = '正在接入霓虹棋馆…';
      } else if (S.phase === 'setup') {
        title = '选边入座';
        desc = '在下方选择一套阵营并锁定；双方锁定后自动开局。';
      } else if (S.phase === 'over') {
        title = '对局结束';
        const summary = S.overResult && S.overResult.stats && typeof S.overResult.stats.summary === 'string' ? S.overResult.stats.summary : '';
        desc = summary ? `${summary}。点「再来一局」可以在新牌序里再战。` : '这一局结束了。';
      } else if (S.mode === 'card' || S.mode === 'blink') {
        const card = S.hand.find((x) => x.id === S.selectedCardId);
        const meta = card ? CARD_META[card.type] : null;
        if (card && meta) {
          title = `${meta.name} · ${meta.cost} AP`;
          let inst = '';
          if (card.type === 'shield') inst = '选择己方棋子或核心（高亮目标）。';
          else if (card.type === 'railgun') inst = '选择敌方棋子（不能选核心）。';
          else if (card.type === 'blink') {
            inst =
              S.mode === 'blink'
                ? '选择 2 格内的空格作为落点；点另一枚己方棋子可换目标。'
                : '先选择一枚己方棋子。';
          }
          desc = `${meta.long}。${inst} 再点已选中的手牌可取消。`;
        } else {
          title = '手牌';
          desc = '选择目标；再点手牌取消。';
        }
      } else if (S.mode === 'skill') {
        const u = S.selectedUnitId ? unitById(S.selectedUnitId) : null;
        const meta = u ? UNIT_META[u.type] : null;
        if (u && meta && meta.skill) {
          title = `技能 · ${meta.skill.name}`;
          desc = `${meta.skill.desc}。点高亮目标发动；再点技能按钮取消。`;
          showSkill = true;
          skillLabel = '取消技能';
          skillMeta = `${meta.skill.cost} AP`;
          skillCancel = true;
        } else {
          title = '技能';
          desc = '选择目标发动技能，或再点技能按钮取消。';
        }
      } else if (S.selectedUnitId || S.inspectId) {
        const u = unitById(S.selectedUnitId || S.inspectId);
        if (u) {
          const info = unitInfoText(u);
          title = info.title;
          desc = info.desc;
          if (S.mode === 'unit' && S.selectedUnitId === u.id && u.owner === mySlot && myTurn && u.type !== 'core') {
            const meta = UNIT_META[u.type];
            showSkill = true;
            skillLabel = `技能 · ${meta.skill.name}`;
            const entry = S.legal ? S.legal.units[u.id] : null;
            const ready = !!(entry && entry.skillReady && u.stun <= 0 && u.cooldown <= 0 && S.ap >= meta.skill.cost);
            skillDisabled = !ready;
            let why = '';
            if (u.stun > 0) why = ' · 禁锢';
            else if (u.cooldown > 0) why = ` · 冷却 ${u.cooldown}`;
            else if (S.ap < meta.skill.cost) why = ' · AP不足';
            else if (!ready) why = ' · 无目标';
            skillMeta = `${meta.skill.cost} AP${why}`;
          }
        } else {
          title = myTurn ? '你的回合' : '对手行动中';
          desc = myTurn
            ? '点自己的棋子 → 高亮格移动 / 攻击；点手牌 → 高亮目标；「技能」切换瞄准。'
            : '可以点任意棋子查看属性。轮到你时再行动。';
        }
      } else if (myTurn) {
        title = '你的回合';
        desc = '点自己的棋子 → 高亮格移动 / 攻击；点手牌 → 高亮目标；「技能」切换瞄准。';
      } else {
        title = '对手行动中';
        desc = '可以点任意棋子查看属性。轮到你时再行动。';
      }

      const sig = `${title}|${desc}|${showSkill ? 1 : 0}|${skillLabel}|${skillMeta}|${skillDisabled ? 1 : 0}|${skillCancel ? 1 : 0}`;
      if (sig === S.infoSig) return;
      S.infoSig = sig;
      el.infoTitle.textContent = title;
      el.infoDesc.textContent = desc;
      el.skill.hidden = !showSkill;
      if (showSkill) {
        el.skillName.textContent = skillLabel;
        el.skillMeta.textContent = skillMeta;
        el.skill.classList.toggle('is-disabled', skillDisabled);
        el.skill.classList.toggle('is-cancel', skillCancel);
        el.skill.setAttribute('aria-disabled', skillDisabled ? 'true' : 'false');
        el.skill.setAttribute('aria-label', `${skillLabel}${skillMeta ? `，${skillMeta}` : ''}`);
      }
    }

    function refreshLog() {
      const entries = S.log.slice(-5);
      const sig = entries.map((e) => `${e.tone}:${e.text}`).join('\n');
      if (sig === S.logSig) return;
      S.logSig = sig;
      el.logList.textContent = '';
      if (!entries.length) {
        const li = document.createElement('li');
        li.className = 'ng-log__empty';
        li.textContent = '等待开局…';
        el.logList.appendChild(li);
        return;
      }
      for (const e of entries) {
        const li = document.createElement('li');
        li.className = `ng-log__item ng-log__item--${e.tone || 'info'}`;
        li.textContent = e.text;
        el.logList.appendChild(li);
      }
    }

    function addLog(text, tone) {
      if (!text) return;
      S.log.push({ text: String(text).slice(0, 120), tone: tone || 'info' });
      if (S.log.length > 8) S.log.shift();
      refreshLog();
    }

    function updateOverlay() {
      if (!S.overResult) {
        if (!el.over.hidden) el.over.hidden = true;
        return;
      }
      const res = S.overResult;
      const winner = res.winner === 0 || res.winner === 1 ? res.winner : null;
      const outcome = winner == null ? 'draw' : winner === mySlot ? 'win' : 'lose';
      S.overOutcome = outcome;
      S.overShown = true;
      root.dataset.over = outcome;
      el.over.hidden = false;
      el.over.dataset.outcome = outcome;
      const kicker = outcome === 'win' ? 'YOU WIN' : outcome === 'lose' ? 'YOU LOSE' : 'DRAW';
      const titleText = outcome === 'win' ? '旗开得胜' : outcome === 'lose' ? '惜败一子' : '平分秋色';
      if (el.overKicker.textContent !== kicker) el.overKicker.textContent = kicker;
      if (el.overTitle.textContent !== titleText) el.overTitle.textContent = titleText;
      const summary = res.stats && typeof res.stats.summary === 'string' ? res.stats.summary : '';
      const sub = summary || REASON_TEXT[res.reason] || '对局结束';
      if (el.overSub.textContent !== sub) el.overSub.textContent = sub;
    }

    /* ================================================================== *
     * 5. 特效 / 提示
     * ================================================================== */
    function cellPoint(r, c) {
      const cell = cells[r * BOARD + c];
      if (!cell) return null;
      const cr = cell.btn.getBoundingClientRect();
      const rr = root.getBoundingClientRect();
      return { x: cr.left - rr.left + cr.width / 2, y: cr.top - rr.top + cr.height / 2, w: cr.width, h: cr.height };
    }

    function floatAt(r, c, text, tone) {
      if (!Number.isInteger(r) || !Number.isInteger(c)) return;
      const p = cellPoint(r, c);
      if (!p) return;
      const node = document.createElement('span');
      node.className = `ng-float ng-float--${tone || 'info'}`;
      node.textContent = text;
      node.style.left = `${p.x}px`;
      node.style.top = `${p.y}px`;
      el.fx.appendChild(node);
      after(1050, () => node.remove());
    }

    function burstAt(r, c, colors, count, spread) {
      if (reduceMotion) return;
      const p = cellPoint(r, c);
      if (!p) return;
      const n = count || 10;
      const cols = Array.isArray(colors) && colors.length ? colors : ['#f6c453', '#fff4e6', '#b07cff'];
      for (let i = 0; i < n; i += 1) {
        const node = document.createElement('span');
        node.className = 'ng-spark';
        const ang = Math.random() * Math.PI * 2;
        const dist = (spread || 30) * (0.35 + Math.random() * 0.85);
        node.style.left = `${p.x}px`;
        node.style.top = `${p.y}px`;
        node.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
        node.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
        node.style.setProperty('--clr', cols[i % cols.length]);
        node.style.setProperty('--dur', `${460 + Math.random() * 360}ms`);
        node.style.setProperty('--sz', `${3 + Math.random() * 5}px`);
        el.fx.appendChild(node);
        after(900, () => node.remove());
      }
    }

    function shakeBoard() {
      if (reduceMotion) return;
      el.board.classList.remove('is-shake');
      void el.board.offsetWidth;
      el.board.classList.add('is-shake');
      after(320, () => el.board.classList.remove('is-shake'));
    }

    function celebrate() {
      if (reduceMotion) return;
      const rr = root.getBoundingClientRect();
      const colors = ['#f6c453', '#ff5c8a', '#3ee6ff', '#b07cff', '#fff4e6', '#6dffc8'];
      for (let i = 0; i < 44; i += 1) {
        const node = document.createElement('span');
        node.className = 'ng-confetti';
        node.style.left = `${rr.width * (0.2 + Math.random() * 0.6)}px`;
        node.style.top = `${rr.height * 0.32}px`;
        node.style.setProperty('--dx', `${(Math.random() - 0.5) * rr.width * 0.9}px`);
        node.style.setProperty('--dy', `${rr.height * (0.25 + Math.random() * 0.55)}px`);
        node.style.setProperty('--rot', `${(Math.random() - 0.5) * 900}deg`);
        node.style.setProperty('--clr', colors[i % colors.length]);
        node.style.setProperty('--dur', `${900 + Math.random() * 900}ms`);
        el.fx.appendChild(node);
        after(1900, () => node.remove());
      }
    }

    function showBanner(title, kicker, tone, ms) {
      if (!title) return;
      if (S.bannerTimer) clearTimeout(S.bannerTimer);
      el.banner.hidden = false;
      el.banner.dataset.tone = tone || 'info';
      el.bannerKicker.textContent = kicker || '';
      el.bannerTitle.textContent = title;
      el.banner.classList.remove('is-show');
      void el.banner.offsetWidth;
      el.banner.classList.add('is-show');
      S.bannerTimer = setTimeout(() => {
        S.bannerTimer = null;
        if (!S.destroyed) {
          el.banner.hidden = true;
          el.banner.classList.remove('is-show');
        }
      }, ms || 900);
    }

    function toast(text) {
      if (!text) return;
      el.toast.hidden = false;
      el.toast.textContent = text;
      el.toast.classList.remove('is-show');
      void el.toast.offsetWidth;
      el.toast.classList.add('is-show');
      if (S.toastTimer) clearTimeout(S.toastTimer);
      S.toastTimer = setTimeout(() => {
        S.toastTimer = null;
        if (!S.destroyed) el.toast.hidden = true;
      }, 1400);
    }

    /* ================================================================== *
     * 6. 计时（以服务器快照为锚点做本地平滑倒计时；超时判定仍在服务器）
     * ================================================================== */
    function updateClock(now) {
      if (!S.everSnap) return;
      let leftMs = 0;
      let totalMs = 1;
      let label = '发牌';
      let key = 'boot';
      if (S.phase === 'setup') {
        totalMs = S.setupMs || SETUP_MS;
        leftMs = clamp(totalMs - (S.setupT + Math.max(0, now - S.anchorPerf)), 0, totalMs);
        label = '选边';
        key = 'setup';
      } else if (S.phase === 'playing') {
        totalMs = S.turnMs || TURN_MS;
        leftMs = clamp(totalMs - (S.turnT + Math.max(0, now - S.anchorPerf)), 0, totalMs);
        label = '回合';
        key = `turn:${S.turnNo}`;
      } else {
        totalMs = 1;
        leftMs = 0;
        label = '结束';
        key = 'over';
      }
      const sec = Math.ceil(leftMs / 1000);
      const urgent = S.phase !== 'boot' && S.phase !== 'over' && leftMs <= 5000;
      if (root.dataset.urgent !== (urgent ? '1' : '0')) root.dataset.urgent = urgent ? '1' : '0';
      const secText = S.phase === 'over' ? '0' : String(sec);
      if (el.clockNum.textContent !== secText) el.clockNum.textContent = secText;
      if (el.clockLabel.textContent !== label) el.clockLabel.textContent = label;
      const frac = totalMs > 0 ? clamp(leftMs / totalMs, 0, 1) : 0;
      el.clockFill.style.strokeDasharray = CLOCK_CIRC;
      el.clockFill.style.strokeDashoffset = (CLOCK_C * (1 - frac)).toFixed(2);
      if (S.phase === 'setup') {
        const st = String(sec);
        if (el.setupTimer.textContent !== st) el.setupTimer.textContent = st;
      }
      // 最后 5 秒的滴答与选边最后 3 秒提示（不依赖真实计时器）
      if (key !== S.clockKey) {
        S.clockKey = key;
        S.tickSec = sec; // 切换回合/阶段的第一帧不响
      }
      if (S.phase !== 'over' && key !== 'setup' && sec !== S.tickSec) {
        if (S.tickSec >= 1 && sec <= 5 && sec >= 1) {
          sfx('tick', {
            gain: S.turn === mySlot ? 0.28 : 0.16,
            rate: sec <= 2 ? 1.24 : 1,
          });
        }
        S.tickSec = sec;
      }
      if (S.phase === 'setup') {
        if (S.lastSetupSecShown !== sec) {
          if (S.lastSetupSecShown !== -1 && sec <= 3 && sec >= 1) sfx('ui-countdown', { gain: 0.2 });
          S.lastSetupSecShown = sec;
        }
      }
    }

    /* ================================================================== *
     * 7. 快照 / 事件
     * ================================================================== */
    function onState(raw) {
      if (S.destroyed || !raw || typeof raw !== 'object') return;
      const prevPhase = S.phase;
      const prevTurnKey = `${S.phase}:${S.turn}:${S.turnNo}`;
      S.hasState = true;
      S.everSnap = true;
      S.phase = raw.phase === 'setup' || raw.phase === 'playing' || raw.phase === 'over' ? raw.phase : S.phase === 'boot' ? 'setup' : S.phase;
      S.round = Math.max(1, intOr(raw.round, S.round || 1));
      S.maxRounds = Math.max(1, intOr(raw.maxRounds, MAX_ROUNDS));
      S.turn = raw.turn === 1 ? 1 : 0;
      S.turnNo = Math.max(0, intOr(raw.turnNo, S.turnNo));
      S.ap = Math.max(0, intOr(raw.ap, 0));
      S.apPerTurn = Math.max(1, intOr(raw.apPerTurn, AP_PER_TURN));
      S.chips = Array.isArray(raw.chips) ? [Math.max(0, intOr(raw.chips[0], 0)), Math.max(0, intOr(raw.chips[1], 0))] : S.chips;
      S.factions = Array.isArray(raw.factions) ? [validFaction(raw.factions[0]), validFaction(raw.factions[1])] : [null, null];
      S.picked = Array.isArray(raw.picked) ? [!!raw.picked[0], !!raw.picked[1]] : [false, false];
      const nextUnits = Array.isArray(raw.units) ? raw.units.map(cleanUnit).filter(Boolean) : [];
      S.units = nextUnits;
      for (const u of nextUnits) {
        S.unitTypes.set(u.id, u.type);
        S.unitPos.set(u.id, [u.r, u.c]);
      }
      S.hand = Array.isArray(raw.hand) ? raw.hand.map(cleanCard).filter(Boolean) : [];
      S.handCounts = Array.isArray(raw.handCounts) ? [Math.max(0, intOr(raw.handCounts[0], 0)), Math.max(0, intOr(raw.handCounts[1], 0))] : [S.hand.length, 0];
      S.deckCounts = Array.isArray(raw.deckCounts) ? [Math.max(0, intOr(raw.deckCounts[0], 0)), Math.max(0, intOr(raw.deckCounts[1], 0))] : [0, 0];
      S.discardCounts = Array.isArray(raw.discardCounts) ? [Math.max(0, intOr(raw.discardCounts[0], 0)), Math.max(0, intOr(raw.discardCounts[1], 0))] : [0, 0];
      S.handLimit = Math.max(1, intOr(raw.handLimit, HAND_LIMIT));
      S.legal = cleanLegal(raw.legal);
      S.myPick = validFaction(raw.myPick);
      S.turnMs = Math.max(1, numOr(raw.turnMs, TURN_MS));
      S.turnT = Math.max(0, numOr(raw.turnT, 0));
      S.setupMs = Math.max(1, numOr(raw.setupMs, SETUP_MS));
      S.setupT = Math.max(0, numOr(raw.setupT, 0));
      S.winner = raw.winner === 0 || raw.winner === 1 ? raw.winner : null;
      S.reason = typeof raw.reason === 'string' ? raw.reason : null;
      S.anchorPerf = performance.now();
      S.pickPending = false;

      // 选边阶段的本地选择同步
      if (S.phase === 'setup') {
        if (S.myPick && !S.setupChoice) S.setupChoice = S.myPick;
      }
      if (prevPhase !== S.phase) {
        S.lastSetupSecShown = -1;
        if (S.phase === 'setup') {
          S.setupChoice = S.myPick || null;
        }
        resetSelectionLocal();
      }
      if (S.phase !== 'playing') {
        resetSelectionLocal();
      } else if (!myTurnNow()) {
        // 对手回合：清掉行动选择，但保留“查看棋子属性”的 inspect（每次快照不清空）
        if (S.mode !== 'idle' || S.selectedUnitId || S.selectedCardId || S.blinkUnitId) {
          S.mode = 'idle';
          S.selectedUnitId = null;
          S.selectedCardId = null;
          S.blinkUnitId = null;
        }
        if (S.inspectId && !unitById(S.inspectId)) S.inspectId = null;
      } else if (prevTurnKey !== `${S.phase}:${S.turn}:${S.turnNo}`) {
        resetSelectionLocal();
      } else {
        // 合法行动可能已变化：清掉失效的选择
        if (S.selectedUnitId && !unitById(S.selectedUnitId)) resetSelectionLocal();
        if (S.mode === 'card' || S.mode === 'blink') {
          const card = S.selectedCardId ? S.hand.find((x) => x.id === S.selectedCardId) : null;
          const info = card && S.legal ? S.legal.cards[card.id] : null;
          if (!card || !info) resetSelectionLocal();
          else if (S.mode === 'blink' && (!S.blinkUnitId || card.type !== 'blink')) resetSelectionLocal();
        }
        if ((S.mode === 'unit' || S.mode === 'skill') && !S.selectedUnitId) resetSelectionLocal();
        if (S.inspectId && !unitById(S.inspectId)) S.inspectId = null;
      }

      // 进行中阶段若已在本地收到结束结果，保留 over 展示
      renderAll();
      if (!S.layoutReady) {
        S.layoutReady = true;
        ensureLayout();
      }
      updateClock(performance.now());
    }

    function pushLogForEvent(evt) {
      if (!evt || typeof evt !== 'object') return;
      const who = typeof evt.slot === 'number' ? whoOf(evt.slot) : '';
      if (evt.type === 'move') {
        const to = Array.isArray(evt.to) ? evt.to : null;
        addLog(`${who} 移动 ${unitLabel(evt.unitId)}${to ? ` → ${coordText(to[0], to[1])}` : ''}`, 'move');
        return;
      }
      if (evt.type === 'attack') {
        const total = (intOr(evt.damage, 0) + intOr(evt.absorbed, 0)) | 0;
        const tgt = unitLabel(evt.targetId);
        addLog(`${who} 的${unitLabel(evt.unitId)} 攻击 ${tgt}${total > 0 ? `（-${total}）` : ''}${evt.killed ? ' · 击毁' : ''}`, evt.killed ? 'kill' : 'attack');
        return;
      }
      if (evt.type === 'skill') {
        let tail = '';
        const total = (intOr(evt.damage, 0) + intOr(evt.absorbed, 0)) | 0;
        if (evt.shieldGain) tail = ` · 护盾 +${intOr(evt.shieldGain, 0)}`;
        else if (total > 0) tail = ` · -${total}`;
        if (evt.stunned) tail += ' · 禁锢';
        if (evt.refund) tail += ' · 返还 1 AP';
        if (evt.killed) tail += ' · 击毁';
        addLog(`${who} 的${unitLabel(evt.unitId)} 发动 ${evt.skillName || '技能'}${tail}`, evt.killed ? 'kill' : 'skill');
        return;
      }
      if (evt.type === 'card') {
        const meta = CARD_META[evt.cardType];
        const name = meta ? meta.name : '战术牌';
        let tail = '';
        if (evt.cardType === 'shield' && evt.shieldGain) tail = ` · 护盾 +${intOr(evt.shieldGain, 0)}`;
        else if (evt.cardType === 'railgun') {
          const total = (intOr(evt.damage, 0) + intOr(evt.absorbed, 0)) | 0;
          tail = ` → ${unitLabel(evt.targetId)}${total > 0 ? `（-${total}）` : ''}${evt.killed ? ' · 击毁' : ''}`;
        } else if (evt.cardType === 'blink') {
          const to = Array.isArray(evt.to) ? evt.to : null;
          tail = to ? ` → ${coordText(to[0], to[1])}` : '';
        } else if (evt.cardType === 'overload') tail = ' · +1 AP';
        addLog(`${who} 打出 ${name}${tail}`, evt.killed ? 'kill' : 'card');
        return;
      }
      if (evt.type === 'vault-point') {
        addLog(`${who} 占领金库 · 筹码 ${intOr(evt.chips, 0)}/${CHIPS_TO_WIN}`, 'gold');
        return;
      }
      if (evt.type === 'turn-timeout') {
        addLog(`${who} 超时，回合自动结束`, 'warn');
        return;
      }
      if (evt.type === 'setup-done' && Array.isArray(evt.factions)) {
        const a = FACTION_META[evt.factions[0]];
        const b = FACTION_META[evt.factions[1]];
        addLog(`双方亮牌：${a ? a.name : '—'} vs ${b ? b.name : '—'}`, 'gold');
      }
    }

    function onEvent(evt) {
      if (S.destroyed || !evt || typeof evt !== 'object') return;
      try {
        pushLogForEvent(evt);
        switch (evt.type) {
          case 'setup-start':
            sfx('ui-open', { gain: 0.28 });
            break;
          case 'faction-picked': {
            if (typeof evt.slot === 'number' && evt.slot !== mySlot) {
              if (Array.isArray(evt.picked) && evt.picked[evt.slot]) sfx('ui-ready', { gain: 0.24 });
            }
            break;
          }
          case 'setup-done':
            showBanner('对局开始', `ROUND 1 · ${AP_PER_TURN} 行动点`, 'gold', 850);
            sfx('ui-go', { gain: 0.45 });
            break;
          case 'turn-start': {
            const mine = evt.slot === mySlot;
            showBanner(mine ? '你的回合' : '对手回合', `ROUND ${intOr(evt.round, S.round)} · ${AP_PER_TURN} 行动点`, mine ? 'you' : 'opp', 820);
            sfx(mine ? 'ui-go' : 'ui-tick', { gain: mine ? 0.36 : 0.22, rate: mine ? 1.02 : 1.12 });
            break;
          }
          case 'move':
            if (Array.isArray(evt.to)) floatAt(evt.to[0], evt.to[1], 'C', 'move');
            sfx('whoosh', { gain: 0.28, rate: 1.18 });
            break;
          case 'attack': {
            const p = unitPos(evt.targetId);
            const total = intOr(evt.damage, 0) + intOr(evt.absorbed, 0);
            if (p) {
              floatAt(p[0], p[1], intOr(evt.damage, 0) > 0 ? `-${total}` : `护盾 -${total}`, intOr(evt.damage, 0) > 0 ? 'damage' : 'shield');
              burstAt(p[0], p[1], evt.killed ? ['#ff5c8a', '#f6c453', '#fff4e6'] : ['#ff8fa3', '#f6c453'], evt.killed ? 14 : 8, evt.killed ? 42 : 26);
            }
            const attackerType = S.unitTypes.get(evt.unitId);
            if (attackerType === 'sentinel') sfx('shoot', { gain: 0.3, rate: 1.15 });
            sfx('hit', { gain: total >= 3 ? 0.48 : 0.36, rate: 1.04 - Math.min(0.2, total * 0.03) });
            if (evt.killed) {
              sfx('explode', { gain: 0.38, rate: 0.92 });
              shakeBoard();
            }
            break;
          }
          case 'skill': {
            const p = unitPos(evt.targetId);
            if (evt.skill === 'aegis') {
              if (p) {
                floatAt(p[0], p[1], `护盾 +${intOr(evt.shieldGain, 3)}`, 'shield');
                burstAt(p[0], p[1], ['#6be7ff', '#fff4e6', '#f6c453'], 10, 28);
              }
              sfx('build', { gain: 0.42 });
              sfx('powerup', { gain: 0.22, rate: 1.08 });
            } else {
              const total = intOr(evt.damage, 0) + intOr(evt.absorbed, 0);
              if (p) {
                floatAt(p[0], p[1], intOr(evt.damage, 0) > 0 ? `-${total}` : `护盾 -${total}`, intOr(evt.damage, 0) > 0 ? 'damage' : 'shield');
                burstAt(p[0], p[1], evt.skill === 'rend' ? ['#ff5c8a', '#f6c453', '#fff4e6'] : ['#b07cff', '#6dffc8', '#fff4e6'], evt.killed ? 14 : 9, evt.killed ? 40 : 26);
              }
              if (evt.skill === 'rend') {
                sfx('combo', { gain: 0.34 });
                sfx('hit', { gain: 0.4, rate: 0.92 });
              } else {
                sfx('shoot', { gain: 0.32, rate: 0.92 });
                if (evt.stunned) sfx('alarm', { gain: 0.18, rate: 0.85 });
              }
              if (evt.killed) sfx('explode', { gain: 0.36, rate: 0.9 });
              if (evt.killed || evt.stunned) shakeBoard();
              if (evt.refund) {
                const actorPos = unitPos(evt.unitId);
                if (actorPos) floatAt(actorPos[0], actorPos[1], '返还 1 AP', 'gold');
              }
            }
            break;
          }
          case 'card': {
            const meta = CARD_META[evt.cardType];
            if (evt.cardType === 'shield') {
              const p = unitPos(evt.targetId);
              if (p) {
                floatAt(p[0], p[1], `护盾 +${intOr(evt.shieldGain, 3)}`, 'shield');
                burstAt(p[0], p[1], ['#6be7ff', '#fff4e6'], 9, 26);
              }
              sfx('build', { gain: 0.4 });
            } else if (evt.cardType === 'blink') {
              const p = Array.isArray(evt.to) ? evt.to : unitPos(evt.unitId);
              if (p) {
                floatAt(p[0], p[1], '闪现', 'gold');
                burstAt(p[0], p[1], ['#b07cff', '#6dffc8', '#fff4e6'], 12, 30);
              }
              sfx('portal', { gain: 0.42 });
              sfx('whoosh', { gain: 0.22, rate: 1.3 });
            } else if (evt.cardType === 'overload') {
              showBanner('过载', '+1 行动点', 'gold', 520);
              sfx('upgrade', { gain: 0.4 });
              sfx('powerup', { gain: 0.2, rate: 1.15 });
            } else if (evt.cardType === 'railgun') {
              const p = unitPos(evt.targetId);
              const total = intOr(evt.damage, 0) + intOr(evt.absorbed, 0);
              if (p) {
                floatAt(p[0], p[1], intOr(evt.damage, 0) > 0 ? `-${total}` : `护盾 -${total}`, 'damage');
                burstAt(p[0], p[1], ['#ff4d6d', '#b07cff', '#f6c453', '#fff4e6'], evt.killed ? 18 : 12, evt.killed ? 46 : 32);
              }
              sfx('shoot', { gain: 0.5, rate: 0.82 });
              sfx('explode', { gain: 0.3, rate: 0.85 });
              if (evt.killed) {
                sfx('explode', { gain: 0.38, rate: 0.9 });
                shakeBoard();
              }
            }
            break;
          }
          case 'vault-point': {
            floatAt(VAULT.r, VAULT.c, '+1 筹码', 'gold');
            burstAt(VAULT.r, VAULT.c, ['#f6c453', '#fff4e6', '#ffdf8a'], 14, 34);
            sfx('coin', { gain: 0.5 });
            sfx('goal', { gain: 0.18, rate: 1.18 });
            break;
          }
          case 'turn-end':
            if (evt.vaultBlocked) floatAt(VAULT.r, VAULT.c, '被禁锢 · 无法占点', 'stun');
            break;
          case 'turn-timeout':
            showBanner('超时', `${whoOf(evt.slot)}的回合自动结束`, 'warn', 760);
            sfx('alarm', { gain: 0.28, rate: 0.88 });
            break;
          case 'reshuffle':
            // 洗回是公开信息，不打扰；只在日志里留一条
            if (typeof evt.slot === 'number') addLog(`${whoOf(evt.slot)} 的牌库洗回`, 'info');
            break;
          default:
            break;
        }
      } catch {
        /* 事件表现失败不能影响游戏 */
      }
    }

    function onOver(result) {
      if (S.destroyed) return;
      try {
        S.overResult = result && typeof result === 'object' ? result : { winner: null, reason: 'finished', stats: {} };
        if (S.phase !== 'over') {
          S.phase = 'over';
        }
        resetSelectionLocal();
        renderAll();
        updateClock(performance.now());
        const winner = S.overResult.winner === 0 || S.overResult.winner === 1 ? S.overResult.winner : null;
        const outcome = winner == null ? 'draw' : winner === mySlot ? 'win' : 'lose';
        S.overOutcome = outcome;
        S.overShown = true;
        root.dataset.over = outcome;
        if (winner === mySlot) {
          celebrate();
          sfx('combo', { gain: 0.3 });
        } else if (winner != null) {
          sfx('fail', { gain: 0.28 });
        } else {
          sfx('ui-tick', { gain: 0.28 });
        }
        addLog(
          outcome === 'win' ? '你赢下了这一局' : outcome === 'lose' ? '对手赢下了这一局' : '平局收场',
          outcome === 'win' ? 'gold' : outcome === 'lose' ? 'warn' : 'info',
        );
      } catch {
        /* ignore */
      }
    }

    /* ================================================================== *
     * 8. 布局 / 观察器 / 循环
     * ================================================================== */
    function ensureLayout() {
      if (S.destroyed) return;
      const wStage = stage.clientWidth || 0;
      const compact = wStage > 0 && wStage < 900;
      if (root.classList.contains('ng--compact') !== compact) root.classList.toggle('ng--compact', compact);
      const col = el.boardcol;
      const w = col.clientWidth;
      const h = col.clientHeight;
      if (w <= 0 || h <= 0) return;
      const size = Math.max(170, Math.floor(Math.min(w, h) - (compact ? 4 : 8)));
      root.style.setProperty('--board-size', `${size}px`);
    }

    function frame(now) {
      if (S.destroyed) return;
      S.raf = requestAnimationFrame(frame);
      try {
        updateClock(now);
      } catch {
        /* ignore */
      }
    }

    function onVisibility() {
      if (S.destroyed) return;
      if (document.hidden) {
        if (S.raf) {
          cancelAnimationFrame(S.raf);
          S.raf = 0;
        }
      } else if (!S.raf) {
        S.anchorPerf = performance.now();
        S.raf = requestAnimationFrame(frame);
      }
    }

    function onKey(evt) {
      if (S.destroyed || !evt) return;
      if (evt.key !== 'Escape') return;
      if (!el.rules.hidden) {
        closeRules();
        evt.preventDefault();
        return;
      }
      if (S.everSnap && S.phase === 'playing' && (S.mode !== 'idle' || S.selectedUnitId || S.selectedCardId || S.inspectId)) {
        clearSelection();
      }
    }

    function onBoardClick(evt) {
      const btn = evt.target && evt.target.closest ? evt.target.closest('.ng-cell') : null;
      if (!btn) return;
      const r = intOr(btn.dataset.r, -1);
      const c = intOr(btn.dataset.c, -1);
      if (r >= 0 && r < BOARD && c >= 0 && c < BOARD) handleCellClick(r, c);
    }
    function onHandClick(evt) {
      const card = evt.target && evt.target.closest ? evt.target.closest('.ng-card') : null;
      if (!card) return;
      const id = card.dataset.cardId;
      if (id) handleCardClick(id);
    }

    el.grid.addEventListener('click', onBoardClick);
    el.hand.addEventListener('click', onHandClick);
    el.skill.addEventListener('click', handleSkillClick);
    el.endBtn.addEventListener('click', handleEndTurn);
    el.help.addEventListener('click', openRules);
    el.rulesClose.addEventListener('click', closeRules);
    el.rules.addEventListener('click', (evt) => {
      if (evt.target === el.rules) closeRules();
    });
    el.setup.addEventListener('click', (evt) => {
      const fbtn = evt.target && evt.target.closest ? evt.target.closest('.ng-faction') : null;
      if (fbtn && fbtn.dataset.faction) {
        handleFactionClick(fbtn.dataset.faction);
        return;
      }
      if (evt.target && evt.target.closest && evt.target.closest('#ng-faction-confirm')) handleConfirmClick();
    });
    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVisibility);

    if (typeof ResizeObserver !== 'undefined') {
      S.ro = new ResizeObserver(() => {
        if (S.destroyed || S.rafLayout) return;
        S.rafLayout = requestAnimationFrame(() => {
          S.rafLayout = 0;
          if (!S.destroyed) ensureLayout();
        });
      });
      try {
        S.ro.observe(stage);
      } catch {
        S.ro = null;
      }
    }
    function onWindowResize() {
      if (S.destroyed || S.rafLayout) return;
      S.rafLayout = requestAnimationFrame(() => {
        S.rafLayout = 0;
        if (!S.destroyed) ensureLayout();
      });
    }
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('orientationchange', onWindowResize);

    /* ---------------- 初始渲染 ---------------- */
    renderAll();
    ensureLayout();
    requestAnimationFrame(() => {
      ensureLayout();
    });
    S.raf = requestAnimationFrame(frame);

    /* ---------------- 只读诊断钩子 ---------------- */
    function debugState() {
      try {
        return clone({
          game: 'neon-gambit',
          phase: S.phase,
          mySlot,
          myName,
          oppName,
          round: S.round,
          maxRounds: S.maxRounds,
          turn: S.turn,
          turnNo: S.turnNo,
          ap: S.ap,
          apPerTurn: S.apPerTurn,
          chips: S.chips.slice(),
          factions: S.factions.slice(),
          picked: S.picked.slice(),
          units: S.units.map((u) => ({ ...u })),
          hand: S.hand.map((c) => ({ ...c })),
          handCounts: S.handCounts.slice(),
          deckCounts: S.deckCounts.slice(),
          discardCounts: S.discardCounts.slice(),
          handLimit: S.handLimit,
          legal: S.legal ? clone(S.legal) : null,
          myPick: S.myPick,
          setupChoice: S.setupChoice,
          turnMs: S.turnMs,
          turnT: S.turnT,
          setupMs: S.setupMs,
          setupT: S.setupT,
          winner: S.winner,
          reason: S.reason,
          over: !!(S.overResult || S.phase === 'over'),
          selected: {
            mode: S.mode,
            unitId: S.selectedUnitId,
            cardId: S.selectedCardId,
            blinkUnitId: S.blinkUnitId,
            inspectId: S.inspectId,
          },
          vault: { r: VAULT.r, c: VAULT.c, chipsToWin: CHIPS_TO_WIN },
          boardSize: root.style.getPropertyValue('--board-size'),
        });
      } catch {
        return null;
      }
    }
    const hook = Object.freeze({
      __neonGambit: true,
      version: 1,
      get state() {
        return debugState();
      },
    });
    try {
      Object.defineProperty(window, '__neonGambit', {
        configurable: true,
        enumerable: false,
        get() {
          return hook;
        },
      });
    } catch {
      /* 某些环境不允许覆盖，忽略 */
    }

    return {
      onState(snapshot) {
        if (S.destroyed) return;
        try {
          onState(snapshot);
        } catch (err) {
          console.warn('[neon-gambit] onState 处理异常', err);
        }
      },
      onEvent(evt) {
        if (S.destroyed) return;
        try {
          onEvent(evt);
        } catch {
          /* ignore */
        }
      },
      onOver(result) {
        if (S.destroyed) return;
        try {
          onOver(result);
        } catch (err) {
          console.warn('[neon-gambit] onOver 处理异常', err);
        }
      },
      destroy() {
        if (S.destroyed) return;
        S.destroyed = true;
        cancelAnimationFrame(S.raf);
        if (S.rafLayout) cancelAnimationFrame(S.rafLayout);
        if (S.bannerTimer) clearTimeout(S.bannerTimer);
        if (S.toastTimer) clearTimeout(S.toastTimer);
        S.timers.forEach((id) => clearTimeout(id));
        S.timers.clear();
        if (S.ro) {
          try {
            S.ro.disconnect();
          } catch {
            /* ignore */
          }
        }
        document.removeEventListener('keydown', onKey);
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('resize', onWindowResize);
        window.removeEventListener('orientationchange', onWindowResize);
        el.grid.removeEventListener('click', onBoardClick);
        el.hand.removeEventListener('click', onHandClick);
        el.skill.removeEventListener('click', handleSkillClick);
        el.endBtn.removeEventListener('click', handleEndTurn);
        el.help.removeEventListener('click', openRules);
        try {
          if (window.__neonGambit === hook) delete window.__neonGambit;
        } catch {
          /* ignore */
        }
        root.remove();
      },
    };
  },
};
