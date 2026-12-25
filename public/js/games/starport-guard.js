// 星港守卫 STARPORT GUARD — 客户端渲染器（双人合作 · 塔防策略）
// 只操作 ctx.stage 内部；全部规则 / 计分 / 波次 / 经济以服务器快照与事件为准：
//   · 输入只发 {type:'vote'|'ready'|'build'|'upgrade'|'sell'|'tactic'|'skill'|'reward'|'ping', ...}，不携带分数/坐标作弊。
//   · 地图几何读取 /art/games/starport-guard/maps.json（与服务端同一份），快照只带动态状态。
//   · 画面：Canvas 2D 深空星港（静态底图缓存在离屏画布 + 动态霓虹航线/核心/炮塔/敌舰/爆炸/激光/炮弹/护盾/粒子）
//           + DOM HUD（波次、核心、星币、部署许可、双核共鸣、Boss 血条、技能坞、节点面板、航线会议、三选一强化）。
//   · 桌面鼠标 + 键盘 Q/W/E/R/1-3/Esc；手机竖屏点按节点、面板与底部技能。prefers-reduced-motion 下关闭抖动/闪烁并减少粒子。
//   · 只读测试钩子：window.__starportGuard.getState() / getLayout()；?test=1 时额外提供 .test.input() 走正常 net.sendInput。
import { audio } from '../audio.js';

const TAU = Math.PI * 2;
const WAVE_TOTAL = 10;
const ORBITAL_RADIUS = 125;
const DEPLOY_RECHARGE_HINT = 5000;
const PLAYER_COLORS = ['#ff5c8a', '#3ee6ff'];
const PLAYER_RGB = ['255,92,138', '62,230,255'];

const TOWER_KEYS = ['laser', 'slow', 'cannon'];
const SKILL_KEYS = ['orbital', 'freeze', 'repair'];
const PHASE_LABEL = { vote: '航线会议', prep: '备战', wave: '敌袭中', reward: '团队强化', over: '战斗结束', boot: '接入中' };

// 与服务端 TOWERS 保持一致的展示数值（服务端才是权威；这里只用于面板展示 / 范围圈 / 禁用判断）。
const TOWER_META = {
  laser: {
    name: '棱镜激光',
    role: '单体 · 破盾',
    short: '高射速单体光束，对护盾 1.8×。',
    desc: '高射速单体光束，对护盾 1.8 倍伤害；适合点杀护盾舰与 Boss 的护盾。',
    cost: 60,
    upgradeCosts: [55, 85],
    color: '#ff7ad1',
    rgb: '255,122,209',
    glyph: '≋',
    levels: [
      { range: 170, damage: 13, interval: 0.34 },
      { range: 186, damage: 21, interval: 0.34 },
      { range: 204, damage: 34, interval: 0.34 },
    ],
  },
  slow: {
    name: '引力井',
    role: '减速 · 克快速',
    short: '范围减速并持续掉血，快速敌更怕它。',
    desc: '持续拖慢并伤害范围内所有敌舰；快速敌减速更强、伤害 1.5 倍；被减速的敌人承受所有伤害 +20%。',
    cost: 50,
    upgradeCosts: [45, 70],
    color: '#b388ff',
    rgb: '179,136,255',
    glyph: '◎',
    levels: [
      { range: 140, slow: 0.3, dps: 5 },
      { range: 156, slow: 0.38, dps: 9 },
      { range: 172, slow: 0.46, dps: 14 },
    ],
  },
  cannon: {
    name: '重炮台',
    role: '范围 · 克群怪',
    short: '范围炮弹清蜂群，对护盾伤害减半。',
    desc: '发射范围炮弹清理整簇蜂群（对群怪 1.35 倍）；对护盾伤害减半，别用它硬啃护盾舰。',
    cost: 80,
    upgradeCosts: [65, 100],
    color: '#ffbe55',
    rgb: '255,190,85',
    glyph: '✹',
    levels: [
      { range: 170, damage: 48, interval: 1.5, splash: 52 },
      { range: 186, damage: 78, interval: 1.32, splash: 60 },
      { range: 204, damage: 122, interval: 1.15, splash: 70 },
    ],
  },
};

const SKILL_META = {
  orbital: { name: '轨道轰炸', key: 'Q', glyph: '☄', color: '#ffcf66', rgb: '255,207,102', hint: '点击星图选择轰炸落点' },
  freeze: { name: '群体冻结', key: 'W', glyph: '❄', color: '#8df7ff', rgb: '141,247,255', hint: '冻结全场 3 秒' },
  repair: { name: '紧急维修', key: 'E', glyph: '✚', color: '#7dffb2', rgb: '125,255,178', hint: '修复核心 3 点' },
};

const ENEMY_META = {
  drone: { name: '巡航机', tier: '普通', color: '#ff9b73', rgb: '255,155,115', drawR: 8.2, minR: 6.4 },
  aegis: { name: '护盾舰', tier: '护盾', color: '#5ce1e6', rgb: '92,225,230', drawR: 9.4, minR: 7.2 },
  dart: { name: '疾风艇', tier: '快速', color: '#ffe066', rgb: '255,224,102', drawR: 7.2, minR: 5.6 },
  swarm: { name: '蜂群', tier: '群怪', color: '#ff6b8f', rgb: '255,107,143', drawR: 5.6, minR: 4.4 },
  juggernaut: { name: '重甲舰', tier: '重甲', color: '#c9a3ff', rgb: '201,163,255', drawR: 12.5, minR: 9 },
  add: { name: '护卫机', tier: '护卫', color: '#ffab66', rgb: '255,171,102', drawR: 5.6, minR: 4.4 },
  boss: { name: '旗舰·先驱', tier: 'Boss', color: '#ffcf66', rgb: '255,207,102', drawR: 18, minR: 14 },
  leviathan: { name: '深渊母舰', tier: 'Boss', color: '#ff6a7c', rgb: '255,106,124', drawR: 24, minR: 18 },
};

const TACTIC_META = { first: '最前', strong: '最强', weak: '最弱' };

/* ============================== 小工具 ============================== */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const perfNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
function seededRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rgbaCache = new Map();
function rgba(hex, a) {
  const alpha = clamp(num(a, 1), 0, 1);
  const key = `${hex}|${alpha.toFixed(3)}`;
  const hit = rgbaCache.get(key);
  if (hit) return hit;
  let h = String(hex || '#ffffff').replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16) || 0xffffff;
  const out = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha.toFixed(3)})`;
  if (rgbaCache.size > 1200) rgbaCache.clear();
  rgbaCache.set(key, out);
  return out;
}
function rr(g, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  g.beginPath();
  g.moveTo(x + rad, y);
  g.arcTo(x + w, y, x + w, y + h, rad);
  g.arcTo(x + w, y + h, x, y + h, rad);
  g.arcTo(x, y + h, x, y, rad);
  g.arcTo(x, y, x + w, y, rad);
  g.closePath();
}
function fmtSec(sec) {
  const s = Math.max(0, Math.ceil(num(sec, 0)));
  return `${s}s`;
}
function fmtOne(v) {
  return (Math.round(num(v, 0) * 10) / 10).toFixed(1);
}
function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}
function escapeable(s) {
  return String(s == null ? '' : s);
}
function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}
function polygonPath(g, pts) {
  g.beginPath();
  for (let i = 0; i < pts.length; i += 1) {
    if (i === 0) g.moveTo(pts[i][0], pts[i][1]);
    else g.lineTo(pts[i][0], pts[i][1]);
  }
  g.closePath();
}

/* ============================== DOM 模板 ============================== */
const TEMPLATE = `
<div class="sg" data-phase="boot" data-ref="root">
  <canvas class="sg__canvas" aria-label="星港守卫星图" tabindex="-1"></canvas>
  <div class="sg__scan" aria-hidden="true"></div>
  <div class="sg__vignette" aria-hidden="true"></div>
  <div class="sg__edge" aria-hidden="true"></div>
  <div class="sg__flash" data-ref="flash" aria-hidden="true"></div>

  <div class="sg__boot" data-ref="boot">
    <div class="sg__boot-kicker">STARPORT GUARD</div>
    <div class="sg__boot-title">星港守卫</div>
    <div class="sg__boot-sub">正在接入星港指挥链路…</div>
  </div>

  <header class="sg__hud" aria-label="战况">
    <div class="sg__hud-row sg__hud-row--top">
      <div class="sg__mapinfo">
        <span class="sg__mapname" data-ref="mapName">星港</span>
        <span class="sg__diff" data-ref="diffName">航线待定</span>
      </div>
      <div class="sg__wavebox" title="当前波次">
        <span class="sg__wave-label">第</span><b class="sg__wave-num" data-ref="waveNum">1</b><span class="sg__wave-label" data-ref="waveTotal">/ 10 波</span>
      </div>
      <div class="sg__phasebox">
        <span class="sg__phase-name" data-ref="phaseName">航线会议</span>
        <b class="sg__phase-time" data-ref="phaseTime">12s</b>
      </div>
      <div class="sg__coinsbox" title="团队星币：击杀敌舰、清波与提前开波获得">
        <i class="sg__coin-ico" aria-hidden="true">◆</i><b data-ref="coins">150</b>
      </div>
    </div>
    <div class="sg__hud-row sg__hud-row--bottom">
      <div class="sg__core" title="星港核心耐久：归零即失败">
        <span class="sg__core-label">核心</span>
        <div class="sg__core-bar"><i data-ref="coreFill"></i></div>
        <b class="sg__core-num" data-ref="coreNum">20/20</b>
      </div>
      <div class="sg__deploy" title="我的部署许可：建新塔消耗 1 格，自动充能；两位指挥官各自独立">
        <span class="sg__deploy-label">我的许可</span>
        <span class="sg__deploy-pips" data-ref="deployPips"></span>
        <span class="sg__deploy-ms" data-ref="deployMs"></span>
      </div>
      <div class="sg__res" title="双核共鸣：两位指挥官在 8 秒内先后行动积攒更快；满 100 触发 12 秒星港超频">
        <span class="sg__res-label">双核共鸣</span>
        <div class="sg__res-bar"><i data-ref="resFill"></i></div>
        <b class="sg__res-num" data-ref="resNum">0%</b>
      </div>
      <div class="sg__partner" data-ref="partnerBox"><i class="sg__partner-dot" data-ref="partnerDot"></i><span data-ref="partnerText">搭档待命</span></div>
    </div>
    <div class="sg__bossbar" data-ref="bossBar" hidden>
      <div class="sg__boss-top"><span class="sg__boss-name" data-ref="bossName">旗舰</span><span class="sg__boss-pct" data-ref="bossPct">100%</span></div>
      <div class="sg__boss-track"><i class="sg__boss-hp" data-ref="bossHp"></i></div>
      <div class="sg__boss-track sg__boss-track--shield"><i class="sg__boss-shp" data-ref="bossShp"></i></div>
    </div>
  </header>

  <div class="sg__overdrive" data-ref="overdrive" hidden><b>双核超频</b><span data-ref="overdriveLeft">12.0s</span></div>

  <div class="sg__banner" data-ref="banner" hidden aria-live="polite">
    <div class="sg__banner-kicker" data-ref="bannerKicker"></div>
    <div class="sg__banner-title" data-ref="bannerTitle"></div>
    <div class="sg__banner-sub" data-ref="bannerSub"></div>
  </div>

  <div class="sg__hint" data-ref="hint" hidden></div>

  <section class="sg__panel" data-ref="panel" hidden aria-label="建造与升级面板">
    <div class="sg__panel-head">
      <div>
        <div class="sg__panel-kicker" data-ref="panelKicker">节点</div>
        <div class="sg__panel-title" data-ref="panelTitle">—</div>
      </div>
      <div class="sg__panel-tools">
        <button class="sg__panel-ping" type="button" data-sg="ping" aria-label="提醒搭档注意这个节点">提醒搭档</button>
        <button class="sg__panel-close" type="button" data-sg="panel-close" aria-label="关闭面板">✕</button>
      </div>
    </div>
    <div class="sg__panel-empty" data-ref="panelEmpty">
      <div class="sg__panel-sub">选择要部署的防线</div>
      <div class="sg__tower-list">
        <button class="sg__tower sg__tower--laser" type="button" data-sg="build" data-tower="laser">
          <span class="sg__tower-ico" aria-hidden="true">≋</span>
          <span class="sg__tower-info"><b>棱镜激光</b><em>单体 · 破盾</em><small>高射速，对护盾 1.8×</small></span>
          <span class="sg__tower-cost">60</span>
        </button>
        <button class="sg__tower sg__tower--slow" type="button" data-sg="build" data-tower="slow">
          <span class="sg__tower-ico" aria-hidden="true">◎</span>
          <span class="sg__tower-info"><b>引力井</b><em>减速 · 克快速</em><small>拖慢并掉血，失速易伤</small></span>
          <span class="sg__tower-cost">50</span>
        </button>
        <button class="sg__tower sg__tower--cannon" type="button" data-sg="build" data-tower="cannon">
          <span class="sg__tower-ico" aria-hidden="true">✹</span>
          <span class="sg__tower-info"><b>重炮台</b><em>范围 · 克群怪</em><small>范围爆炸，对护盾减半</small></span>
          <span class="sg__tower-cost">80</span>
        </button>
      </div>
      <div class="sg__panel-note" data-ref="panelBuildNote"></div>
    </div>
    <div class="sg__panel-tower" data-ref="panelTower" hidden>
      <div class="sg__pt-top"><span class="sg__pt-role" data-ref="ptRole"></span><span class="sg__pt-level" data-ref="ptLevel">Lv.1</span></div>
      <div class="sg__pt-desc" data-ref="ptDesc"></div>
      <div class="sg__pt-stats" data-ref="ptStats"></div>
      <div class="sg__pt-owner" data-ref="ptOwner"></div>
      <div class="sg__pt-tactic" data-ref="ptTactic">
        <span class="sg__pt-tactic-label">优先目标</span>
        <button type="button" data-sg="tactic" data-mode="first" aria-pressed="true">最前</button>
        <button type="button" data-sg="tactic" data-mode="strong" aria-pressed="false">最强</button>
        <button type="button" data-sg="tactic" data-mode="weak" aria-pressed="false">最弱</button>
      </div>
      <div class="sg__pt-actions">
        <button class="sg__btn sg__btn--upgrade" type="button" data-sg="upgrade"><span data-ref="upgradeLabel">升级</span><b data-ref="upgradeCost">55</b></button>
        <button class="sg__btn sg__btn--sell" type="button" data-sg="sell"><span>出售</span><b data-ref="sellValue">+36</b></button>
      </div>
    </div>
  </section>

  <div class="sg__dock" data-ref="dock">
    <div class="sg__skills" role="group" aria-label="指挥官技能（每位指挥官冷却独立）">
      <button class="sg__skill sg__skill--orbital" type="button" data-sg="skill" data-skill="orbital" aria-label="轨道轰炸">
        <span class="sg__skill-ico" aria-hidden="true">☄</span>
        <span class="sg__skill-body"><b>轨道轰炸</b><em>点星图落点</em></span>
        <span class="sg__skill-key" aria-hidden="true">Q</span>
        <span class="sg__skill-cd" data-ref="cd-orbital"></span>
      </button>
      <button class="sg__skill sg__skill--freeze" type="button" data-sg="skill" data-skill="freeze" aria-label="群体冻结">
        <span class="sg__skill-ico" aria-hidden="true">❄</span>
        <span class="sg__skill-body"><b>群体冻结</b><em>全场 3 秒</em></span>
        <span class="sg__skill-key" aria-hidden="true">W</span>
        <span class="sg__skill-cd" data-ref="cd-freeze"></span>
      </button>
      <button class="sg__skill sg__skill--repair" type="button" data-sg="skill" data-skill="repair" aria-label="紧急维修">
        <span class="sg__skill-ico" aria-hidden="true">✚</span>
        <span class="sg__skill-body"><b>紧急维修</b><em>核心 +3</em></span>
        <span class="sg__skill-key" aria-hidden="true">E</span>
        <span class="sg__skill-cd" data-ref="cd-repair"></span>
      </button>
    </div>
    <button class="sg__ready" type="button" data-sg="ready" data-ref="ready" hidden><span data-ref="readyLabel">提前开波</span><b data-ref="readyBonus"></b></button>
    <div class="sg__dock-tip" data-ref="dockTip">点节点建塔 / 升级 · 每位指挥官独立部署许可 · 两人 8 秒内接力行动攒共鸣</div>
  </div>

  <section class="sg__overlay sg__vote" data-ref="vote" hidden aria-label="航线会议">
    <div class="sg__overlay-card">
      <div class="sg__overlay-kicker">ROUTE MEETING · 航线会议</div>
      <h2 class="sg__overlay-title">今晚守哪座星港？</h2>
      <p class="sg__overlay-sub">两位指挥官各选地图与难度后确认：地图不同由系统随机定夺；只有<strong>两人都选深空试炼</strong>才会进入深空。会议结束后不可更改。</p>
      <div class="sg__overlay-timer">会议倒计时 <b data-ref="voteTimer">12s</b></div>
      <div class="sg__maps" data-ref="voteMaps">
        <button class="sg__mapcard" type="button" data-sg="vote-map" data-map="dawn-dock">
          <span class="sg__mapcard-art"><canvas class="sg__mapcard-canvas" aria-hidden="true"></canvas><span class="sg__mapcard-picks"></span></span>
          <span class="sg__mapcard-body">
            <span class="sg__mapcard-en"></span>
            <b class="sg__mapcard-name"></b>
            <span class="sg__mapcard-tag"></span>
            <span class="sg__mapcard-desc"></span>
          </span>
        </button>
        <button class="sg__mapcard" type="button" data-sg="vote-map" data-map="void-ring">
          <span class="sg__mapcard-art"><canvas class="sg__mapcard-canvas" aria-hidden="true"></canvas><span class="sg__mapcard-picks"></span></span>
          <span class="sg__mapcard-body">
            <span class="sg__mapcard-en"></span>
            <b class="sg__mapcard-name"></b>
            <span class="sg__mapcard-tag"></span>
            <span class="sg__mapcard-desc"></span>
          </span>
        </button>
      </div>
      <div class="sg__diffs" data-ref="voteDiffs">
        <button class="sg__diffbtn" type="button" data-sg="vote-diff" data-diff="normal"><b class="sg__diff-name">标准巡航</b><span class="sg__diff-desc">标准敌军强度，推荐首次游玩。</span></button>
        <button class="sg__diffbtn" type="button" data-sg="vote-diff" data-diff="hard"><b class="sg__diff-name">深空试炼</b><span class="sg__diff-desc">敌舰更硬更快、星币更多；需两人同选。</span></button>
      </div>
      <div class="sg__overlay-foot">
        <span class="sg__vote-status" data-ref="voteStatus">选择地图与难度后点「确认航线」</span>
        <button class="sg__btn sg__btn--primary" type="button" data-sg="vote-confirm"><span data-ref="voteConfirmLabel">确认航线</span></button>
      </div>
    </div>
  </section>

  <section class="sg__overlay sg__reward" data-ref="reward" hidden aria-label="团队强化三选一">
    <div class="sg__overlay-card">
      <div class="sg__overlay-kicker">TEAM UPGRADE · 团队强化</div>
      <h2 class="sg__overlay-title" data-ref="rewardTitle">击退第 2 波 · 三选一</h2>
      <p class="sg__overlay-sub">两人选同一张 → 该强化以<strong>默契增强版</strong>生效一次；选不同 → 两张都以基础版同时生效。选完立即揭晓。</p>
      <div class="sg__overlay-timer">选择倒计时 <b data-ref="rewardTimer">12s</b></div>
      <div class="sg__rewardcards" data-ref="rewardCards">
        <button class="sg__rewardcard" type="button" data-sg="reward" data-index="0">
          <span class="sg__rewardcard-top"><span class="sg__rewardtag"></span><span class="sg__rewardpick"></span></span>
          <b class="sg__rewardname"></b>
          <span class="sg__rewarddesc"></span>
          <span class="sg__rewardline sg__rewardline--base"><em>基础</em><span class="sg__rewardbase"></span></span>
          <span class="sg__rewardline sg__rewardline--enh"><em>默契增强</em><span class="sg__rewardenh"></span></span>
          <span class="sg__rewardstate" aria-hidden="true"></span>
        </button>
        <button class="sg__rewardcard" type="button" data-sg="reward" data-index="1">
          <span class="sg__rewardcard-top"><span class="sg__rewardtag"></span><span class="sg__rewardpick"></span></span>
          <b class="sg__rewardname"></b>
          <span class="sg__rewarddesc"></span>
          <span class="sg__rewardline sg__rewardline--base"><em>基础</em><span class="sg__rewardbase"></span></span>
          <span class="sg__rewardline sg__rewardline--enh"><em>默契增强</em><span class="sg__rewardenh"></span></span>
          <span class="sg__rewardstate" aria-hidden="true"></span>
        </button>
        <button class="sg__rewardcard" type="button" data-sg="reward" data-index="2">
          <span class="sg__rewardcard-top"><span class="sg__rewardtag"></span><span class="sg__rewardpick"></span></span>
          <b class="sg__rewardname"></b>
          <span class="sg__rewarddesc"></span>
          <span class="sg__rewardline sg__rewardline--base"><em>基础</em><span class="sg__rewardbase"></span></span>
          <span class="sg__rewardline sg__rewardline--enh"><em>默契增强</em><span class="sg__rewardenh"></span></span>
          <span class="sg__rewardstate" aria-hidden="true"></span>
        </button>
      </div>
      <div class="sg__rewardresult" data-ref="rewardResult" hidden></div>
      <div class="sg__overlay-foot">
        <span class="sg__reward-status" data-ref="rewardStatus">尚未选择</span>
      </div>
    </div>
  </section>
</div>`;

/* ============================== 插件 ============================== */
export default {
  id: 'starport-guard',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage || typeof stage.appendChild !== 'function') throw new Error('starport-guard: ctx.stage is required');
    const au = (ctx && ctx.audio) || audio;
    const net = ctx && ctx.net && typeof ctx.net.sendInput === 'function' ? ctx.net : null;
    const mySlot = ctx && ctx.mySlot === 1 ? 1 : 0;
    const partnerSlot = 1 - mySlot;
    const rawPlayers = Array.isArray(ctx && ctx.players) ? ctx.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && Number(x.slot) === slot);
      const n = p && typeof p.name === 'string' ? p.name.trim().slice(0, 12) : '';
      return n || (slot === 0 ? '玩家一' : '玩家二');
    });
    const myColor = PLAYER_COLORS[mySlot];
    const isTestMode = (() => {
      try {
        return new URLSearchParams(window.location.search).has('test');
      } catch {
        return false;
      }
    })();

    /* ---------------- DOM ---------------- */
    const wrap = document.createElement('div');
    wrap.innerHTML = TEMPLATE;
    const root = wrap.firstElementChild;
    stage.appendChild(root);
    const canvas = root.querySelector('.sg__canvas');
    const g = canvas.getContext('2d', { alpha: false });
    if (!g) throw new Error('starport-guard: Canvas 2D unavailable');
    const els = {};
    root.querySelectorAll('[data-ref]').forEach((el) => {
      if (el.dataset.ref) els[el.dataset.ref] = el;
    });

    /* ---------------- 状态 ---------------- */
    const S = {
      destroyed: false,
      raf: 0,
      lastFrame: 0,
      time: 0,
      snap: null,
      hasState: false,
      phase: 'boot',
      prevPhase: 'boot',
      prevWave: 0,
      result: null,
      overWin: false,
      gameOver: false,
      // canvas / layout
      cssW: 1,
      cssH: 1,
      dpr: 1,
      layout: null,
      bgCache: null,
      stars: [],
      dust: [],
      // selection / aiming
      selectedNode: -1,
      aimSkill: null,
      pointer: { x: -1, y: -1, inside: false },
      // vote / reward local UI state
      voteSel: { map: null, diff: 'normal' },
      voteInit: false,
      voteShown: false,
      rewardSig: '',
      rewardSelChoice: null,
      // visuals
      smooth: new Map(),
      seenBeams: new Set(),
      seenShells: new Set(),
      particles: [],
      rings: [],
      floaters: [],
      orbitals: [],
      pings: new Map(),
      bursts: [],
      shake: 0,
      coreFlash: 0,
      freezeFlash: 0,
      dmgFlash: 0,
      resultFxDone: 0,
      // dom caches
      deploySig: '',
      lastPartner: '',
      bannerTimer: 0,
      toastTimer: 0,
      fxNow: 0,
    };

    /* ---------------- 地图数据（与服务器同一份 JSON） ---------------- */
    let maps = null; // { maps:[...], byId:{} }
    function prepClientLane(lane) {
      const points = lane.points.map((p) => ({ x: Number(p[0]), y: Number(p[1]) }));
      const segLens = [];
      let total = 0;
      for (let i = 1; i < points.length; i += 1) {
        const len = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
        segLens.push(len);
        total += len;
      }
      return { id: String(lane.id), name: String(lane.name || ''), color: String(lane.color || '#ffffff'), points, segLens, total };
    }
    function prepClientMap(m) {
      return {
        id: String(m.id),
        name: String(m.name || '星港'),
        en: String(m.en || ''),
        tagline: String(m.tagline || ''),
        desc: String(m.desc || ''),
        accent: String(m.accent || '#5ce1e6'),
        accent2: String(m.accent2 || '#ffcf66'),
        palette: isPlainObject(m.palette) ? m.palette : {},
        width: num(m.width, 1000),
        height: num(m.height, 800),
        core: { x: num(m.core && m.core.x, 500), y: num(m.core && m.core.y, 400), r: num(m.core && m.core.r, 40), name: String((m.core && m.core.name) || '核心') },
        spawn: { x: num(m.spawn && m.spawn.x, 100), y: num(m.spawn && m.spawn.y, 400), name: String((m.spawn && m.spawn.name) || '折跃门') },
        lanes: (Array.isArray(m.lanes) ? m.lanes : []).map(prepClientLane),
        nodes: (Array.isArray(m.nodes) ? m.nodes : []).map((n, i) => ({ id: i, x: num(n.x, 0), y: num(n.y, 0), name: String(n.name || `节点 ${i + 1}`) })),
      };
    }
    async function fetchMaps() {
      if (maps) return maps;
      const res = await fetch('/art/games/starport-guard/maps.json', { cache: 'no-store' });
      if (!res.ok) throw new Error(`starport-guard maps ${res.status}`);
      const raw = await res.json();
      const list = (Array.isArray(raw && raw.maps) ? raw.maps : []).map(prepClientMap);
      if (!list.length) throw new Error('starport-guard maps empty');
      const byId = {};
      for (const m of list) byId[m.id] = m;
      maps = { maps: list, byId };
      return maps;
    }

    /* ---------------- 声音（新预设未就绪时自动回退到现有预设） ---------------- */
    const sfxLast = new Map();
    function sfx(name, opts, fallback = '', throttleMs = 0) {
      try {
        const now = perfNow();
        const key = `${name}|${fallback || ''}`;
        if (throttleMs > 0 && now - (sfxLast.get(key) ?? -1e9) < throttleMs) return;
        sfxLast.set(key, now);
        const presets = Array.isArray(au.presets) ? au.presets : null;
        let use = name;
        if (fallback && (!presets || !presets.includes(name))) use = fallback;
        if (presets && !presets.includes(use)) return;
        if (typeof au.sfx === 'function') au.sfx(use, opts || {});
      } catch {
        /* 声音永远不影响游戏 */
      }
    }
    try {
      if (au && typeof au.startMusic === 'function') {
        au.startMusic('tower');
        if (au.currentTrack !== 'tower' && typeof au.startMusic === 'function') au.startMusic('hub');
      }
    } catch {
      /* ignore */
    }

    /* ---------------- 环境 / 减少动态效果 ---------------- */
    let mqReduce = null;
    function updateReduceMotion() {
      try {
        S.reduceMotion = Boolean(mqReduce && mqReduce.matches);
      } catch {
        S.reduceMotion = false;
      }
      root.dataset.motion = S.reduceMotion ? 'reduce' : 'full';
      S.bgCache = null;
    }
    try {
      mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');
      updateReduceMotion();
      const onChange = () => updateReduceMotion();
      if (typeof mqReduce.addEventListener === 'function') mqReduce.addEventListener('change', onChange);
      else if (typeof mqReduce.addListener === 'function') mqReduce.addListener(onChange);
      S.detachReduce = () => {
        try {
          if (typeof mqReduce.removeEventListener === 'function') mqReduce.removeEventListener('change', onChange);
          else if (typeof mqReduce.removeListener === 'function') mqReduce.removeListener(onChange);
        } catch {
          /* ignore */
        }
      };
    } catch {
      S.reduceMotion = false;
    }

    /* ---------------- 画面工具 ---------------- */
    const bgRng = seededRng(0x5a17c0de);
    S.stars = Array.from({ length: 170 }, () => ({
      x: bgRng(),
      y: bgRng(),
      r: 0.35 + bgRng() * 1.25,
      a: 0.32 + bgRng() * 0.6,
      p: bgRng() * TAU,
      sp: 0.4 + bgRng() * 0.9,
      warm: bgRng() < 0.22,
      cyan: bgRng() > 0.75,
    }));
    S.dust = Array.from({ length: 16 }, () => ({ x: bgRng(), y: bgRng(), r: 8 + bgRng() * 22, a: 0.03 + bgRng() * 0.05, p: bgRng() * TAU }));

    function activeMap() {
      return maps && S.snap && S.snap.mapId ? maps.byId[S.snap.mapId] || null : null;
    }
    function computeLayout() {
      const w = Math.max(1, S.cssW), h = Math.max(1, S.cssH);
      const narrow = w < 760;
      const top = narrow ? 120 : 84;
      const bottom = narrow ? 140 : 104;
      const side = narrow ? 4 : 16;
      const map = activeMap() || (maps ? maps.maps[0] : null);
      if (!map) {
        S.layout = { w, h, narrow, top, bottom, scale: 1, ox: 0, oy: 0, mw: w, mh: h, map: null };
        return;
      }
      const availW = Math.max(120, w - side * 2);
      const availH = Math.max(140, h - top - bottom);
      const scale = Math.min(availW / map.width, availH / map.height);
      const mw = map.width * scale;
      const mh = map.height * scale;
      const ox = (w - mw) / 2;
      const oy = top + (availH - mh) / 2;
      S.layout = { w, h, narrow, top, bottom, side, scale, ox, oy, mw, mh, map: activeMap() || null, fallbackMap: map };
    }
    function syncCanvas() {
      const rect = stage.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      const dpr = clamp(window.devicePixelRatio || 1, 1, 2.5);
      const changed = w !== S.cssW || h !== S.cssH || dpr !== S.dpr;
      S.cssW = w;
      S.cssH = h;
      S.dpr = dpr;
      if (changed) {
        canvas.width = Math.max(1, Math.round(w * dpr));
        canvas.height = Math.max(1, Math.round(h * dpr));
        S.bgCache = null;
        computeLayout();
        if (S.voteShown) renderVotePreviews();
      }
    }
    function toScreen(x, y) {
      const L = S.layout || { ox: 0, oy: 0, scale: 1 };
      return { x: L.ox + x * L.scale, y: L.oy + y * L.scale };
    }
    function nodeScreen(n) {
      return toScreen(n.x, n.y);
    }

    /* ---------------- 输入 ---------------- */
    function send(payload) {
      if (S.destroyed || !net) return false;
      try {
        net.sendInput(payload);
        return true;
      } catch {
        return false;
      }
    }
    function toast(text, kind = '') {
      const el = els.toast;
      if (!el) return;
      el.textContent = text;
      el.dataset.kind = kind;
      el.hidden = false;
      el.classList.remove('is-on');
      void el.offsetWidth;
      el.classList.add('is-on');
      if (S.toastTimer) clearTimeout(S.toastTimer);
      S.toastTimer = setTimeout(() => {
        S.toastTimer = 0;
        el.classList.remove('is-on');
        el.hidden = true;
      }, 1900);
    }
    function canCommand() {
      const p = S.snap && S.snap.phase;
      return !S.result && (p === 'prep' || p === 'wave');
    }
    function towerAt(node) {
      const list = S.snap && Array.isArray(S.snap.towers) ? S.snap.towers : [];
      return list.find((t) => t.node === node) || null;
    }
    function nodeMeta(node) {
      const map = activeMap();
      if (!map || !Number.isInteger(node) || node < 0 || node >= map.nodes.length) return null;
      return map.nodes[node];
    }
    function mySkillState(key) {
      const sk = S.snap && S.snap.skills && S.snap.skills[mySlot] && S.snap.skills[mySlot][key];
      return sk || { cd: 0, max: 1 };
    }

    function handleSkill(skill) {
      const snap = S.snap;
      if (!snap) return;
      if (!canCommand()) {
        toast('等航线会议 / 强化结束再放技能');
        return;
      }
      const st = mySkillState(skill);
      if (st.cd > 0) {
        toast('技能冷却中');
        return;
      }
      if (skill === 'orbital') {
        if (S.aimSkill === 'orbital') {
          S.aimSkill = null;
          syncAim();
          return;
        }
        S.aimSkill = 'orbital';
        syncAim();
        sfx('ui-open', { gain: 0.4 }, 'ui-click');
        toast(SKILL_META.orbital.hint);
        return;
      }
      if (skill === 'freeze') {
        if (!Array.isArray(snap.enemies) || snap.enemies.length === 0) {
          toast('场上没有敌舰，冻结省着用');
          return;
        }
        send({ type: 'skill', skill: 'freeze' });
        return;
      }
      if (skill === 'repair') {
        if (snap.core >= snap.coreMax) {
          toast('核心完好，不需要维修');
          return;
        }
        send({ type: 'skill', skill: 'repair' });
      }
    }

    function handleBuild(tower) {
      const snap = S.snap;
      if (!canCommand()) return;
      const node = S.selectedNode;
      if (!nodeMeta(node)) return;
      if (towerAt(node)) {
        toast('这个节点已经有塔了');
        return;
      }
      const meta = TOWER_META[tower];
      if (!meta) return;
      const dep = snap.deploy && snap.deploy[mySlot] ? snap.deploy[mySlot] : { c: 0, ms: 0 };
      if (dep.c < 1) {
        toast('部署许可不足，等它充能');
        return;
      }
      if (snap.coins < meta.cost) {
        toast('星币不足');
        return;
      }
      send({ type: 'build', node, tower });
    }
    function handleUpgrade() {
      const snap = S.snap;
      if (!canCommand()) return;
      const t = towerAt(S.selectedNode);
      if (!t) return;
      const meta = TOWER_META[t.type];
      if (!meta) return;
      if (t.level >= 3) {
        toast('已经满级');
        return;
      }
      const cost = meta.upgradeCosts[t.level - 1];
      if (snap.coins < cost) {
        toast('星币不足');
        return;
      }
      send({ type: 'upgrade', node: t.node });
    }
    function handleSell() {
      if (!canCommand()) return;
      const t = towerAt(S.selectedNode);
      if (!t) return;
      send({ type: 'sell', node: t.node });
    }
    function handleTactic(mode) {
      if (!canCommand()) return;
      const t = towerAt(S.selectedNode);
      if (!t || t.type === 'slow' || !TACTIC_META[mode] || t.mode === mode) return;
      send({ type: 'tactic', node: t.node, mode });
    }
    function handleReady() {
      const snap = S.snap;
      if (!snap || snap.phase !== 'prep' || S.result) return;
      if (snap.ready && snap.ready[mySlot]) {
        toast('已就绪，等搭档');
        return;
      }
      send({ type: 'ready' });
    }
    function handleVoteConfirm() {
      const snap = S.snap;
      if (!snap || snap.phase !== 'vote' || !snap.vote) return;
      if (!S.voteSel.map) {
        toast('先选一张星港地图');
        return;
      }
      send({ type: 'vote', map: S.voteSel.map, diff: S.voteSel.diff === 'hard' ? 'hard' : 'normal' });
      sfx('ui-click', { gain: 0.45 }, '');
    }
    function handleReward(index) {
      const snap = S.snap;
      if (!snap || snap.phase !== 'reward' || !snap.reward || snap.reward.resolved) return;
      if (!Number.isInteger(index) || index < 0 || index >= snap.reward.options.length) return;
      if (snap.reward.picks && snap.reward.picks[mySlot]) {
        toast('已经选过了，等搭档');
        return;
      }
      S.rewardSelChoice = index;
      send({ type: 'reward', choice: index });
      sfx('ui-click', { gain: 0.5 }, '');
      updateRewardUI();
    }
    function handlePing() {
      if (!canCommand()) return;
      if (!nodeMeta(S.selectedNode)) return;
      send({ type: 'ping', node: S.selectedNode });
    }

    /* ---------------- 交互事件 ---------------- */
    function onRootClick(e) {
      if (S.destroyed) return;
      const target = e.target && e.target.closest ? e.target.closest('[data-sg]') : null;
      if (!target || !root.contains(target)) return;
      if (target.disabled) return;
      const action = target.dataset.sg;
      if (action === 'panel-close') {
        S.selectedNode = -1;
        sfx('ui-click', { gain: 0.3 }, '');
        updatePanelUI();
        return;
      }
      if (action === 'ping') {
        handlePing();
        return;
      }
      if (action === 'build') {
        handleBuild(target.dataset.tower);
        return;
      }
      if (action === 'upgrade') {
        handleUpgrade();
        return;
      }
      if (action === 'sell') {
        handleSell();
        return;
      }
      if (action === 'tactic') {
        handleTactic(target.dataset.mode);
        return;
      }
      if (action === 'skill') {
        handleSkill(target.dataset.skill);
        return;
      }
      if (action === 'ready') {
        handleReady();
        return;
      }
      if (action === 'vote-map') {
        if (S.snap && S.snap.phase === 'vote') {
          S.voteSel.map = target.dataset.map || null;
          sfx('ui-click', { gain: 0.35 }, '');
          updateVoteUI();
        }
        return;
      }
      if (action === 'vote-diff') {
        if (S.snap && S.snap.phase === 'vote') {
          S.voteSel.diff = target.dataset.diff === 'hard' ? 'hard' : 'normal';
          sfx('ui-click', { gain: 0.3 }, '');
          updateVoteUI();
        }
        return;
      }
      if (action === 'vote-confirm') {
        handleVoteConfirm();
        return;
      }
      if (action === 'reward') {
        handleReward(Number(target.dataset.index));
      }
    }
    function onKeyDown(e) {
      if (S.destroyed || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target && e.target.tagName ? String(e.target.tagName).toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const key = String(e.key || '').toLowerCase();
      const snap = S.snap;
      if (!snap) return;
      if (snap.phase === 'vote') {
        if (key === 'enter') {
          e.preventDefault();
          handleVoteConfirm();
        }
        return;
      }
      if (snap.phase === 'reward') {
        if (key === '1' || key === '2' || key === '3') {
          e.preventDefault();
          handleReward(Number(key) - 1);
        }
        return;
      }
      if (key === 'q') {
        e.preventDefault();
        handleSkill('orbital');
      } else if (key === 'w') {
        e.preventDefault();
        handleSkill('freeze');
      } else if (key === 'e') {
        e.preventDefault();
        handleSkill('repair');
      } else if (key === 'r') {
        e.preventDefault();
        if (snap.phase === 'prep') handleReady();
      } else if (key === 'escape') {
        if (S.aimSkill) {
          S.aimSkill = null;
          syncAim();
        } else if (S.selectedNode >= 0) {
          S.selectedNode = -1;
          updatePanelUI();
        }
      } else if ((key === '1' || key === '2' || key === '3') && canCommand() && S.selectedNode >= 0 && !towerAt(S.selectedNode)) {
        e.preventDefault();
        handleBuild(TOWER_KEYS[Number(key) - 1]);
      }
    }
    function nodeHitRadius() {
      const scale = S.layout ? S.layout.scale : 0.5;
      return Math.max(23, 24 * scale + 9);
    }
    function onCanvasPointerDown(e) {
      if (S.destroyed) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const snap = S.snap;
      const map = activeMap();
      const L = S.layout;
      if (!snap || !map || !L) return;
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const wx = (sx - L.ox) / L.scale;
      const wy = (sy - L.oy) / L.scale;
      const inMap = wx >= 0 && wy >= 0 && wx <= map.width && wy <= map.height;
      if (S.aimSkill === 'orbital') {
        e.preventDefault();
        if (!canCommand()) {
          S.aimSkill = null;
          syncAim();
          return;
        }
        if (!inMap) {
          toast('请点击星图范围内的落点');
          return;
        }
        if (mySkillState('orbital').cd > 0) {
          toast('技能冷却中');
          S.aimSkill = null;
          syncAim();
          return;
        }
        send({ type: 'skill', skill: 'orbital', x: Math.round(wx * 10) / 10, y: Math.round(wy * 10) / 10 });
        S.aimSkill = null;
        syncAim();
        sfx('ui-click', { gain: 0.4 }, '');
        return;
      }
      if (!canCommand()) return;
      e.preventDefault();
      let hit = -1;
      let best = Infinity;
      const hr = nodeHitRadius();
      for (const n of map.nodes) {
        const p = nodeScreen(n);
        const d = Math.hypot(sx - p.x, sy - p.y);
        if (d <= hr && d < best) {
          best = d;
          hit = n.id;
        }
      }
      if (hit >= 0) {
        S.selectedNode = S.selectedNode === hit ? -1 : hit;
        sfx('ui-click', { gain: 0.32 }, '');
        updatePanelUI();
        return;
      }
      if (S.selectedNode >= 0) {
        S.selectedNode = -1;
        updatePanelUI();
      }
    }
    function onCanvasPointerMove(e) {
      if (e.pointerType !== 'mouse' || S.destroyed) return;
      const rect = canvas.getBoundingClientRect();
      S.pointer.x = e.clientX - rect.left;
      S.pointer.y = e.clientY - rect.top;
      const L = S.layout;
      const map = activeMap();
      S.pointer.inside = Boolean(L && map && S.pointer.x >= L.ox && S.pointer.x <= L.ox + L.mw && S.pointer.y >= L.oy && S.pointer.y <= L.oy + L.mh);
    }
    function onCanvasPointerLeave() {
      S.pointer.inside = false;
    }
    function onContextMenu(e) {
      if (S.aimSkill) {
        e.preventDefault();
        S.aimSkill = null;
        syncAim();
      } else if (S.selectedNode >= 0) {
        e.preventDefault();
        S.selectedNode = -1;
        updatePanelUI();
      }
    }
    function hideToast() {
      if (!els.toast) return;
      if (S.toastTimer) {
        clearTimeout(S.toastTimer);
        S.toastTimer = 0;
      }
      els.toast.classList.remove('is-on');
      els.toast.hidden = true;
    }
    function syncAim() {
      root.dataset.aim = S.aimSkill || '';
      if (els.hint) {
        const show = S.aimSkill === 'orbital';
        els.hint.hidden = !show;
        if (show) setText(els.hint, '轨道轰炸 · 点击星图选择落点（Esc / 再点技能取消）');
      }
      if (S.aimSkill !== 'orbital') hideToast();
      canvas.style.cursor = S.aimSkill === 'orbital' ? 'crosshair' : 'default';
      updateDockUI();
    }

    canvas.addEventListener('pointerdown', onCanvasPointerDown);
    canvas.addEventListener('pointermove', onCanvasPointerMove);
    canvas.addEventListener('pointerleave', onCanvasPointerLeave);
    canvas.addEventListener('contextmenu', onContextMenu);
    root.addEventListener('click', onRootClick);
    window.addEventListener('keydown', onKeyDown);

    /* ---------------- Toast ---------------- */
    const toastEl = document.createElement('div');
    toastEl.className = 'sg__toast';
    toastEl.hidden = true;
    toastEl.setAttribute('role', 'status');
    root.appendChild(toastEl);
    els.toast = toastEl;

    /* ---------------- 静态底图缓存 ---------------- */
    function drawStaticSpace(cg, w, h) {
      const grad = cg.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#04030d');
      grad.addColorStop(0.55, '#070818');
      grad.addColorStop(1, '#0a0618');
      cg.fillStyle = grad;
      cg.fillRect(0, 0, w, h);
      // 星云
      const blobs = [
        [0.16, 0.22, 0.5, 'rgba(124,92,255,0.20)'],
        [0.84, 0.2, 0.42, 'rgba(62,230,255,0.12)'],
        [0.72, 0.82, 0.55, 'rgba(255,92,138,0.12)'],
        [0.3, 0.86, 0.45, 'rgba(124,247,212,0.08)'],
      ];
      for (const [fx, fy, fr, col] of blobs) {
        const cx = w * fx;
        const cy = h * fy;
        const r = Math.max(w, h) * fr;
        const rg = cg.createRadialGradient(cx, cy, 0, cx, cy, r);
        rg.addColorStop(0, col);
        rg.addColorStop(1, 'rgba(0,0,0,0)');
        cg.fillStyle = rg;
        cg.fillRect(cx - r, cy - r, r * 2, r * 2);
      }
      // 星点
      for (const st of S.stars) {
        cg.globalAlpha = st.a;
        cg.fillStyle = st.warm ? '#ffe0a8' : st.cyan ? '#b6f4ff' : '#ffffff';
        cg.beginPath();
        cg.arc(st.x * w, st.y * h, st.r, 0, TAU);
        cg.fill();
      }
      cg.globalAlpha = 1;
      // 4 芒亮星
      for (let i = 0; i < 6; i += 1) {
        const st = S.stars[(i * 37 + 11) % S.stars.length];
        const x = st.x * w;
        const y = st.y * h;
        const l = 5 + (i % 3) * 2;
        cg.strokeStyle = 'rgba(255,255,255,0.45)';
        cg.lineWidth = 1;
        cg.beginPath();
        cg.moveTo(x - l, y);
        cg.lineTo(x + l, y);
        cg.moveTo(x, y - l);
        cg.lineTo(x, y + l);
        cg.stroke();
      }
    }

    function laneScreenPath(cg, lane) {
      cg.beginPath();
      for (let i = 0; i < lane.points.length; i += 1) {
        const p = toScreen(lane.points[i].x, lane.points[i].y);
        if (i === 0) cg.moveTo(p.x, p.y);
        else cg.lineTo(p.x, p.y);
      }
    }

    function drawMapDecor(cg, map, L) {
      const { ox, oy, mw, mh, scale } = L;
      const P = (x, y) => ({ x: ox + x * scale, y: oy + y * scale });
      const pal = map.palette || {};
      if (map.id === 'dawn-dock') {
        // 行星
        const pl = P(842, 128);
        const pr = 92 * scale;
        const pg = cg.createRadialGradient(pl.x - pr * 0.3, pl.y - pr * 0.35, pr * 0.1, pl.x, pl.y, pr);
        pg.addColorStop(0, 'rgba(160,245,255,0.5)');
        pg.addColorStop(0.45, 'rgba(46,150,190,0.32)');
        pg.addColorStop(1, 'rgba(4,18,36,0.05)');
        cg.fillStyle = pg;
        cg.beginPath();
        cg.arc(pl.x, pl.y, pr, 0, TAU);
        cg.fill();
        cg.save();
        cg.translate(pl.x, pl.y);
        cg.rotate(-0.32);
        cg.strokeStyle = 'rgba(255,207,102,0.35)';
        cg.lineWidth = Math.max(1.2, 2.4 * scale);
        cg.beginPath();
        cg.ellipse(0, 0, pr * 1.55, pr * 0.34, 0, 0, TAU);
        cg.stroke();
        cg.strokeStyle = 'rgba(255,207,102,0.16)';
        cg.beginPath();
        cg.ellipse(0, 0, pr * 1.85, pr * 0.46, 0, 0, TAU);
        cg.stroke();
        cg.restore();
        // 货柜堆
        const boxes = [
          [88, 668, 54, 24, '#ffcf66', 0.34], [92, 644, 42, 20, '#ff6b6b', 0.28], [146, 676, 48, 28, '#5ce1e6', 0.26],
          [840, 660, 60, 26, '#5ce1e6', 0.3], [890, 678, 42, 22, '#ffcf66', 0.3], [838, 634, 40, 20, '#ff8a7a', 0.25],
          [874, 642, 34, 18, '#b388ff', 0.22],
        ];
        for (const [bx, by, bw, bh, col, alpha] of boxes) {
          const p = P(bx, by);
          cg.fillStyle = rgba(col, alpha);
          rr(cg, p.x, p.y, bw * scale, bh * scale, 3 * scale);
          cg.fill();
          cg.strokeStyle = rgba('#ffffff', alpha * 0.4);
          cg.lineWidth = 1;
          cg.stroke();
          for (let k = 1; k < 4; k += 1) {
            cg.beginPath();
            cg.moveTo(p.x + (bw * scale * k) / 4, p.y + 2);
            cg.lineTo(p.x + (bw * scale * k) / 4, p.y + bh * scale - 2);
            cg.stroke();
          }
        }
        // 塔吊 / 栈桥
        cg.strokeStyle = rgba(pal.glow || '#5ce1e6', 0.22);
        cg.lineWidth = Math.max(1, 2 * scale);
        const cranes = [
          [905, 235, 80, 235, 60],
          [96, 228, 80, 228, 50],
        ];
        for (const [x0, y0, x1, y1, arm] of cranes) {
          const a = P(x0, y0);
          const b = P(x1, y1);
          cg.beginPath();
          cg.moveTo(a.x, a.y);
          cg.lineTo(b.x, b.y);
          cg.lineTo(P(x1 - arm, y1).x, P(x1 - arm, y1).y);
          cg.stroke();
          cg.fillStyle = rgba(pal.accent || '#ffcf66', 0.5);
          cg.beginPath();
          cg.arc(a.x, a.y, Math.max(1.6, 3 * scale), 0, TAU);
          cg.fill();
        }
        // 码头刻度线
        cg.strokeStyle = rgba(pal.glow || '#5ce1e6', 0.12);
        cg.lineWidth = 1;
        for (let i = 0; i < 9; i += 1) {
          const y = oy + (mh * (i + 0.5)) / 9;
          cg.beginPath();
          cg.moveTo(ox + 4, y);
          cg.lineTo(ox + 4 + 12 * scale + 6, y);
          cg.moveTo(ox + mw - 4, y);
          cg.lineTo(ox + mw - 4 - 12 * scale - 6, y);
          cg.stroke();
        }
      } else {
        // 深空回廊：中央环形星站
        const c = P(500, 420);
        cg.save();
        cg.translate(c.x, c.y);
        const rg = cg.createRadialGradient(0, 0, 10, 0, 0, 205 * scale);
        rg.addColorStop(0, 'rgba(179,136,255,0.22)');
        rg.addColorStop(0.55, 'rgba(92,225,230,0.07)');
        rg.addColorStop(1, 'rgba(0,0,0,0)');
        cg.fillStyle = rg;
        cg.beginPath();
        cg.arc(0, 0, 205 * scale, 0, TAU);
        cg.fill();
        for (const [rad, lw, alpha, col] of [[168, 2.2, 0.3, '#b388ff'], [140, 1.4, 0.24, '#8df7ff'], [86, 2.8, 0.34, '#ff8a7a'], [54, 1.2, 0.3, '#8df7ff']]) {
          cg.strokeStyle = rgba(col, alpha);
          cg.lineWidth = Math.max(1, lw * scale);
          cg.beginPath();
          cg.arc(0, 0, rad * scale, 0, TAU);
          cg.stroke();
        }
        cg.strokeStyle = rgba('#b388ff', 0.2);
        cg.lineWidth = 1;
        for (let i = 0; i < 12; i += 1) {
          const a = (i * TAU) / 12 + 0.26;
          cg.beginPath();
          cg.moveTo(Math.cos(a) * 54 * scale, Math.sin(a) * 54 * scale);
          cg.lineTo(Math.cos(a) * 168 * scale, Math.sin(a) * 168 * scale);
          cg.stroke();
        }
        // 环形站舱段
        for (let i = 0; i < 8; i += 1) {
          const a = (i * TAU) / 8 + 0.4;
          const px = Math.cos(a) * 140 * scale;
          const py = Math.sin(a) * 140 * scale;
          cg.save();
          cg.translate(px, py);
          cg.rotate(a + Math.PI / 2);
          cg.fillStyle = 'rgba(24,16,54,0.9)';
          rr(cg, -11 * scale, -5 * scale, 22 * scale, 10 * scale, 3 * scale);
          cg.fill();
          cg.strokeStyle = rgba(i % 2 ? '#b388ff' : '#ff8a7a', 0.55);
          cg.lineWidth = 1.2;
          cg.stroke();
          cg.fillStyle = rgba(i % 2 ? '#8df7ff' : '#ffcf66', 0.85);
          cg.beginPath();
          cg.arc(0, 0, Math.max(1.4, 2.2 * scale), 0, TAU);
          cg.fill();
          cg.restore();
        }
        // 中央反应堆
        const hub = cg.createRadialGradient(0, 0, 0, 0, 0, 48 * scale);
        hub.addColorStop(0, 'rgba(255,255,255,0.5)');
        hub.addColorStop(0.35, 'rgba(141,247,255,0.35)');
        hub.addColorStop(1, 'rgba(92,225,230,0)');
        cg.fillStyle = hub;
        cg.beginPath();
        cg.arc(0, 0, 48 * scale, 0, TAU);
        cg.fill();
        cg.restore();
        // 漂浮残骸
        const debris = [[90, 120, 9], [120, 660, 7], [900, 130, 8], [880, 660, 10], [60, 700, 5], [940, 80, 6], [80, 250, 4]];
        for (const [dx, dy, dr] of debris) {
          const p = P(dx, dy);
          cg.fillStyle = 'rgba(201,163,255,0.22)';
          polygonPath(cg, [[p.x - dr * scale, p.y], [p.x, p.y - dr * 0.7 * scale], [p.x + dr * scale, p.y + dr * 0.2 * scale], [p.x - dr * 0.2 * scale, p.y + dr * 0.8 * scale]]);
          cg.fill();
        }
      }
    }

    function drawStaticMap(cg, map, L) {
      const { ox, oy, mw, mh, scale, narrow } = L;
      const pal = map.palette || {};
      cg.save();
      rr(cg, ox, oy, mw, mh, Math.max(10, 22 * scale));
      cg.clip();
      const grad = cg.createLinearGradient(ox, oy, ox + mw, oy + mh);
      grad.addColorStop(0, pal.bg || '#071426');
      grad.addColorStop(0.55, pal.bg2 || '#0d2740');
      grad.addColorStop(1, '#040a17');
      cg.fillStyle = grad;
      cg.fillRect(ox, oy, mw, mh);
      // 星图网格
      cg.strokeStyle = rgba(pal.glow || '#5ce1e6', 0.07);
      cg.lineWidth = 1;
      const step = Math.max(34, 74 * scale);
      for (let x = ox + step; x < ox + mw - 4; x += step) {
        cg.beginPath();
        cg.moveTo(x, oy);
        cg.lineTo(x, oy + mh);
        cg.stroke();
      }
      for (let y = oy + step; y < oy + mh - 4; y += step) {
        cg.beginPath();
        cg.moveTo(ox, y);
        cg.lineTo(ox + mw, y);
        cg.stroke();
      }
      // 角落坐标刻度
      cg.fillStyle = rgba(pal.glow || '#5ce1e6', 0.28);
      cg.font = '600 10px "Bahnschrift", "Consolas", monospace';
      cg.textAlign = 'left';
      cg.textBaseline = 'top';
      if (scale > 0.5) {
        for (let i = 0; i < 4; i += 1) {
          const bx = ox + 10 + ((mw - 20) * i) / 4;
          cg.fillRect(bx, oy + 8, 1, 6);
          cg.fillRect(bx, oy + mh - 14, 1, 6);
          cg.fillStyle = rgba(pal.glow || '#5ce1e6', 0.22);
          cg.fillText(`S${i * 2}`, bx + 4, oy + 6);
        }
      }
      drawMapDecor(cg, map, L);
      // 航道底图
      for (const lane of map.lanes) {
        cg.lineJoin = 'round';
        cg.lineCap = 'round';
        laneScreenPath(cg, lane);
        cg.strokeStyle = 'rgba(2,6,15,0.9)';
        cg.lineWidth = Math.max(11, 24 * scale);
        cg.stroke();
        laneScreenPath(cg, lane);
        cg.strokeStyle = rgba(lane.color, 0.26);
        cg.lineWidth = Math.max(8, 16 * scale);
        cg.stroke();
        laneScreenPath(cg, lane);
        cg.strokeStyle = rgba(lane.color, 0.42);
        cg.lineWidth = Math.max(1.2, 2.2 * scale);
        cg.stroke();
      }
      // 折跃门底环
      const sp = toScreen(map.spawn.x, map.spawn.y);
      const sr = Math.max(11, 24 * scale);
      const sg = cg.createRadialGradient(sp.x, sp.y, 0, sp.x, sp.y, sr * 2.2);
      sg.addColorStop(0, rgba(pal.glow || '#8df7ff', 0.4));
      sg.addColorStop(1, rgba(pal.glow || '#8df7ff', 0));
      cg.fillStyle = sg;
      cg.beginPath();
      cg.arc(sp.x, sp.y, sr * 2.2, 0, TAU);
      cg.fill();
      cg.strokeStyle = rgba(pal.glow || '#8df7ff', 0.6);
      cg.lineWidth = Math.max(1.2, 2 * scale);
      cg.beginPath();
      cg.arc(sp.x, sp.y, sr, 0, TAU);
      cg.stroke();
      cg.strokeStyle = rgba(pal.accent || '#ffcf66', 0.5);
      cg.beginPath();
      cg.arc(sp.x, sp.y, sr * 0.62, 0.4, 2.6);
      cg.stroke();
      // 核心底座
      const core = toScreen(map.core.x, map.core.y);
      const cr = Math.max(18, map.core.r * scale * 1.05);
      const cgl = cg.createRadialGradient(core.x, core.y, 0, core.x, core.y, cr * 2.3);
      cgl.addColorStop(0, rgba(pal.core || '#ffcf66', 0.3));
      cgl.addColorStop(1, rgba(pal.core || '#ffcf66', 0));
      cg.fillStyle = cgl;
      cg.beginPath();
      cg.arc(core.x, core.y, cr * 2.3, 0, TAU);
      cg.fill();
      cg.fillStyle = 'rgba(5,10,24,0.9)';
      cg.strokeStyle = rgba(pal.core || '#ffcf66', 0.85);
      cg.lineWidth = Math.max(1.6, 2.6 * scale);
      cg.beginPath();
      cg.arc(core.x, core.y, cr, 0, TAU);
      cg.fill();
      cg.stroke();
      cg.strokeStyle = rgba(pal.glow || '#8df7ff', 0.35);
      cg.lineWidth = 1;
      cg.beginPath();
      cg.arc(core.x, core.y, cr * 0.7, 0, TAU);
      cg.stroke();
      // 节点底座
      for (const node of map.nodes) {
        const p = nodeScreen(node);
        const nr = Math.max(14, 22 * scale);
        cg.save();
        cg.translate(p.x, p.y);
        cg.fillStyle = 'rgba(4,9,22,0.8)';
        cg.strokeStyle = rgba(pal.glow || '#8df7ff', 0.5);
        cg.lineWidth = Math.max(1.3, 1.9 * scale);
        cg.beginPath();
        for (let i = 0; i < 6; i += 1) {
          const a = (i * TAU) / 6 + Math.PI / 6;
          const x = Math.cos(a) * nr;
          const y = Math.sin(a) * nr;
          if (i === 0) cg.moveTo(x, y);
          else cg.lineTo(x, y);
        }
        cg.closePath();
        cg.fill();
        cg.stroke();
        cg.strokeStyle = 'rgba(255,255,255,0.16)';
        cg.lineWidth = 1;
        cg.beginPath();
        cg.arc(0, 0, nr * 0.58, 0, TAU);
        cg.stroke();
        // 节点编号刻度
        cg.fillStyle = rgba(pal.glow || '#8df7ff', 0.55);
        cg.font = '700 9px "Bahnschrift", "Consolas", monospace';
        cg.textAlign = 'center';
        cg.textBaseline = 'middle';
        if (scale > 0.45) cg.fillText(String(node.id + 1), 0, -nr * 1.45);
        cg.restore();
      }
      if (scale > 0.55) {
        // 航道名（桌面端）
        cg.font = '600 10px "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
        cg.textAlign = 'center';
        cg.textBaseline = 'middle';
        for (const lane of map.lanes) {
          const p = toScreen(lane.points[Math.max(1, Math.floor(lane.points.length / 2))].x, lane.points[Math.max(1, Math.floor(lane.points.length / 2))].y);
          cg.fillStyle = rgba('#030712', 0.6);
          rr(cg, p.x - 28, p.y - 8, 56, 16, 8);
          cg.fill();
          cg.fillStyle = rgba(lane.color, 0.8);
          cg.fillText(lane.name, p.x, p.y + 1);
        }
      }
      cg.restore();
      // 平台描边
      rr(cg, ox + 0.5, oy + 0.5, mw - 1, mh - 1, Math.max(10, 22 * scale));
      cg.strokeStyle = rgba(pal.glow || '#5ce1e6', 0.5);
      cg.lineWidth = 1.6;
      cg.stroke();
      void narrow;
    }

    function ensureBgCache() {
      const map = activeMap();
      const key = `${map ? map.id : 'space'}|${S.cssW}x${S.cssH}|${S.dpr}|${S.reduceMotion ? 1 : 0}`;
      if (S.bgCache && S.bgCache.key === key) return;
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(S.cssW * S.dpr));
      c.height = Math.max(1, Math.round(S.cssH * S.dpr));
      const cg = c.getContext('2d');
      if (!cg) return;
      cg.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
      drawStaticSpace(cg, S.cssW, S.cssH);
      const L = S.layout;
      if (map && L) drawStaticMap(cg, map, L);
      S.bgCache = { key, canvas: c };
    }

    /* ============================== FX 系统 ============================== */
    function particleCap() {
      return S.reduceMotion ? 90 : 460;
    }
    function addParticle(p) {
      const cap = particleCap();
      if (S.particles.length >= cap) S.particles.splice(0, S.particles.length - cap + 1);
      S.particles.push(p);
    }
    function addRing(x, y, r0, r1, color, life = 520, width = 2.2) {
      if (S.rings.length > (S.reduceMotion ? 16 : 48)) S.rings.shift();
      S.rings.push({ x, y, r0, r1, color, life, max: life, width });
    }
    function addFloater(x, y, text, color, life = 900, size = 12) {
      if (S.floaters.length > (S.reduceMotion ? 12 : 36)) S.floaters.shift();
      S.floaters.push({ x, y, text, color, life, max: life, size });
    }
    function addShake(n) {
      if (S.reduceMotion) return;
      S.shake = Math.min(16, Math.max(S.shake, n));
    }
    function spawnExplosion(x, y, color, size = 1, rgb = '255,255,255') {
      const n = S.reduceMotion ? 4 : Math.round(6 + 7 * size);
      for (let i = 0; i < n; i += 1) {
        const a = (i / n) * TAU + bgRng() * 0.8;
        const sp = (60 + bgRng() * 170) * size;
        addParticle({
          x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 320 + bgRng() * 320, max: 640,
          size: 1.2 + bgRng() * 2.1 * Math.min(2, size), color: bgRng() < 0.35 ? '#ffffff' : color, drag: 2.2,
        });
      }
      // 少量金色星屑
      for (let i = 0; i < (S.reduceMotion ? 1 : 2 + Math.floor(size * 2)); i += 1) {
        addParticle({ x, y, vx: (bgRng() - 0.5) * 70, vy: -50 - bgRng() * 80, life: 520, max: 520, size: 1.6, color: '#ffe08a', drag: 0.8, g: 150 });
      }
      addRing(x, y, 4, 20 + 26 * size, color, 300 + 160 * size, 2 + size);
      void rgb;
    }
    function upgradeFx(dt) {
      S.time += dt;
      const cap = particleCap();
      for (let i = S.particles.length - 1; i >= 0; i -= 1) {
        const p = S.particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          S.particles.splice(i, 1);
          continue;
        }
        const s = dt / 1000;
        p.x += p.vx * s;
        p.y += p.vy * s;
        const drag = Math.max(0, 1 - (p.drag == null ? 1.6 : p.drag) * s);
        p.vx *= drag;
        p.vy *= drag;
        if (p.g) p.vy += p.g * s;
      }
      if (S.particles.length > cap) S.particles.splice(0, S.particles.length - cap);
      for (let i = S.rings.length - 1; i >= 0; i -= 1) {
        S.rings[i].life -= dt;
        if (S.rings[i].life <= 0) S.rings.splice(i, 1);
      }
      for (let i = S.floaters.length - 1; i >= 0; i -= 1) {
        const f = S.floaters[i];
        f.life -= dt;
        if (f.life <= 0) S.floaters.splice(i, 1);
        else f.y -= dt * 0.018;
      }
      for (let i = S.orbitals.length - 1; i >= 0; i -= 1) {
        S.orbitals[i].life -= dt;
        if (S.orbitals[i].life <= 0) S.orbitals.splice(i, 1);
      }
      for (const [node, ping] of S.pings) {
        if (perfNow() > ping.until) S.pings.delete(node);
      }
      if (S.bursts.length) {
        const now = perfNow();
        for (let i = S.bursts.length - 1; i >= 0; i -= 1) {
          const b = S.bursts[i];
          if (now >= b.at) {
            S.bursts.splice(i, 1);
            spawnExplosion(b.x, b.y, b.color, b.size);
            addRing(b.x, b.y, 6, 70 + 30 * b.size, b.color, 800, 3);
            addShake(2.5);
            sfx('explode', { gain: 0.3, rate: 1.25 }, '', 110);
          }
        }
      }
      S.shake = Math.max(0, S.shake - dt * 0.018 - S.shake * dt * 0.004);
      S.coreFlash = Math.max(0, S.coreFlash - dt * 0.0022);
      S.freezeFlash = Math.max(0, S.freezeFlash - dt * 0.002);
      S.dmgFlash = Math.max(0, S.dmgFlash - dt * 0.006);
    }

    /* ============================== 绘制：动态层 ============================== */
    function drawFlow(cg, map, L) {
      const dash = Math.max(6, 15 * L.scale);
      const gap = Math.max(12, 28 * L.scale);
      for (const lane of map.lanes) {
        cg.save();
        cg.lineJoin = 'round';
        cg.lineCap = 'round';
        cg.strokeStyle = lane.color;
        cg.globalAlpha = 0.62;
        cg.lineWidth = Math.max(1.5, 3 * L.scale);
        cg.setLineDash([dash, gap]);
        cg.lineDashOffset = S.reduceMotion ? 0 : -((S.time * 0.05) % (dash + gap));
        cg.shadowColor = lane.color;
        cg.shadowBlur = 7;
        laneScreenPath(cg, lane);
        cg.stroke();
        cg.restore();
      }
    }

    function drawSpawnPortal(cg, map) {
      const p = toScreen(map.spawn.x, map.spawn.y);
      const pal = map.palette || {};
      const col = pal.glow || '#8df7ff';
      const r = Math.max(12, 24 * S.layout.scale);
      const rot = S.reduceMotion ? 0.4 : S.time * 0.0016;
      cg.save();
      cg.translate(p.x, p.y);
      cg.strokeStyle = rgba(col, 0.85);
      cg.lineWidth = Math.max(1.6, 2.4);
      cg.shadowColor = col;
      cg.shadowBlur = 10;
      for (let i = 0; i < 3; i += 1) {
        cg.beginPath();
        cg.arc(0, 0, r * (1 - i * 0.22), rot + i * 1.1, rot + i * 1.1 + 1.7);
        cg.stroke();
      }
      cg.shadowBlur = 0;
      cg.fillStyle = rgba('#ffffff', 0.9);
      cg.beginPath();
      cg.arc(0, 0, Math.max(1.8, r * 0.2), 0, TAU);
      cg.fill();
      cg.restore();
    }

    function drawCore(cg, map, snap) {
      const p = toScreen(map.core.x, map.core.y);
      const pal = map.palette || {};
      const r = Math.max(18, map.core.r * S.layout.scale * 1.05);
      const frac = clamp(num(snap.core, 0) / Math.max(1, num(snap.coreMax, 1)), 0, 1);
      const col = frac > 0.5 ? (pal.core || '#ffcf66') : frac > 0.25 ? '#ffb347' : '#ff5c6e';
      const pulse = S.reduceMotion ? 1 : 1 + 0.045 * Math.sin(S.time * 0.0045);
      const over = Boolean(snap.overdrive);
      cg.save();
      cg.translate(p.x, p.y);
      // 外圈光晕
      const halo = cg.createRadialGradient(0, 0, r * 0.4, 0, 0, r * (over ? 2.7 : 2.1));
      halo.addColorStop(0, rgba(over ? '#ffe08a' : col, over ? 0.45 : 0.28));
      halo.addColorStop(1, rgba(col, 0));
      cg.fillStyle = halo;
      cg.beginPath();
      cg.arc(0, 0, r * (over ? 2.7 : 2.1), 0, TAU);
      cg.fill();
      // 旋转能量弧
      const rot = S.reduceMotion ? 0 : S.time * (over ? 0.0035 : 0.0014);
      cg.lineCap = 'round';
      for (let i = 0; i < 3; i += 1) {
        cg.strokeStyle = rgba(over ? '#ffe08a' : col, 0.6);
        cg.lineWidth = Math.max(1.4, 2.2);
        cg.beginPath();
        cg.arc(0, 0, r * 1.34 * pulse, rot + (i * TAU) / 3, rot + (i * TAU) / 3 + 1.1);
        cg.stroke();
      }
      // 球体
      const body = cg.createRadialGradient(-r * 0.28, -r * 0.3, r * 0.1, 0, 0, r);
      body.addColorStop(0, '#fff7df');
      body.addColorStop(0.35, rgba(col, 0.95));
      body.addColorStop(1, rgba('#1a1433', 0.95));
      cg.fillStyle = body;
      cg.beginPath();
      cg.arc(0, 0, r * 0.82 * pulse, 0, TAU);
      cg.fill();
      cg.strokeStyle = rgba('#ffffff', 0.5);
      cg.lineWidth = 1.2;
      cg.beginPath();
      cg.arc(0, 0, r * 0.82 * pulse, 0, TAU);
      cg.stroke();
      // 耐久弧
      cg.strokeStyle = 'rgba(3,8,20,0.7)';
      cg.lineWidth = Math.max(3, r * 0.16);
      cg.beginPath();
      cg.arc(0, 0, r * 1.08, -Math.PI / 2, -Math.PI / 2 + TAU);
      cg.stroke();
      cg.strokeStyle = col;
      cg.lineWidth = Math.max(3, r * 0.16);
      cg.beginPath();
      cg.arc(0, 0, r * 1.08, -Math.PI / 2, -Math.PI / 2 + TAU * frac);
      cg.stroke();
      // 护盾/勒令闪红
      if (S.coreFlash > 0.01) {
        cg.fillStyle = rgba('#ff3b5c', 0.35 * S.coreFlash);
        cg.beginPath();
        cg.arc(0, 0, r * 1.7, 0, TAU);
        cg.fill();
      }
      cg.restore();
      void snap;
    }

    function drawTowerBody(cg, tower, p, r, now, map) {
      const meta = TOWER_META[tower.type];
      if (!meta) return;
      const lvl = clamp(num(tower.level, 1), 1, 3);
      cg.save();
      cg.translate(p.x, p.y);
      // 底光
      const halo = cg.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 1.75);
      halo.addColorStop(0, rgba(meta.color, 0.3));
      halo.addColorStop(1, rgba(meta.color, 0));
      cg.fillStyle = halo;
      cg.beginPath();
      cg.arc(0, 0, r * 1.75, 0, TAU);
      cg.fill();
      // 底座
      cg.fillStyle = '#0a1028';
      cg.strokeStyle = rgba(meta.color, 0.9);
      cg.lineWidth = Math.max(1.5, r * 0.11);
      cg.beginPath();
      cg.arc(0, 0, r * 0.92, 0, TAU);
      cg.fill();
      cg.stroke();
      cg.strokeStyle = rgba('#ffffff', 0.18);
      cg.lineWidth = 1;
      cg.beginPath();
      cg.arc(0, 0, r * 0.7, 0, TAU);
      cg.stroke();
      if (tower.type === 'laser') {
        const rot = S.reduceMotion ? 0.3 : now * 0.0015;
        cg.save();
        cg.rotate(rot);
        cg.strokeStyle = rgba(meta.color, 0.65);
        cg.lineWidth = Math.max(1.2, r * 0.09);
        cg.beginPath();
        cg.arc(0, 0, r * 0.62, 0.3, 1.5);
        cg.arc(0, 0, r * 0.62, 0.3 + Math.PI, 1.5 + Math.PI);
        cg.stroke();
        cg.restore();
        // 棱镜晶体
        cg.save();
        cg.rotate(Math.PI / 4);
        const s = r * (0.44 + lvl * 0.055);
        cg.fillStyle = rgba(meta.color, 0.28);
        cg.strokeStyle = meta.color;
        cg.lineWidth = Math.max(1.3, r * 0.1);
        cg.shadowColor = meta.color;
        cg.shadowBlur = S.reduceMotion ? 0 : 9;
        cg.beginPath();
        cg.rect(-s, -s, s * 2, s * 2);
        cg.fill();
        cg.stroke();
        cg.shadowBlur = 0;
        cg.fillStyle = '#fff6ff';
        cg.beginPath();
        cg.rect(-s * 0.34, -s * 0.34, s * 0.68, s * 0.68);
        cg.fill();
        cg.restore();
        // 三根聚能针
        for (let i = 0; i < 3; i += 1) {
          const a = rot + (i * TAU) / 3;
          cg.strokeStyle = rgba(meta.color, 0.85);
          cg.lineWidth = Math.max(1.2, r * 0.09);
          cg.beginPath();
          cg.moveTo(Math.cos(a) * r * 0.58, Math.sin(a) * r * 0.58);
          cg.lineTo(Math.cos(a) * r * 0.82, Math.sin(a) * r * 0.82);
          cg.stroke();
        }
      } else if (tower.type === 'slow') {
        const rot = S.reduceMotion ? 0 : now * 0.0011;
        // 引力环
        for (let i = 0; i < 2; i += 1) {
          cg.save();
          cg.rotate(rot * (i === 0 ? 1 : -1.4) + i * 0.9);
          cg.strokeStyle = rgba(meta.color, i === 0 ? 0.9 : 0.55);
          cg.lineWidth = Math.max(1.3, r * 0.09);
          cg.beginPath();
          cg.ellipse(0, 0, r * 0.7, r * 0.3, 0, 0, TAU);
          cg.stroke();
          const ox = Math.cos(rot * 1.5 + i * 2.1) * r * 0.7;
          const oy = Math.sin(rot * 1.5 + i * 2.1) * r * 0.3;
          cg.fillStyle = meta.color;
          cg.beginPath();
          cg.arc(ox, oy, Math.max(1.4, r * 0.11), 0, TAU);
          cg.fill();
          cg.restore();
        }
        const well = cg.createRadialGradient(0, 0, 0, 0, 0, r * 0.5);
        well.addColorStop(0, '#06030f');
        well.addColorStop(0.65, rgba(meta.color, 0.65));
        well.addColorStop(1, rgba(meta.color, 0.08));
        cg.fillStyle = well;
        cg.beginPath();
        cg.arc(0, 0, r * 0.5 + lvl * 0.7, 0, TAU);
        cg.fill();
        cg.fillStyle = '#ffffff';
        cg.beginPath();
        cg.arc(0, 0, Math.max(1.1, r * 0.09), 0, TAU);
        cg.fill();
      } else {
        // 重炮台：双联炮管朝核心方向缓慢摆动
        const core = map && map.core ? map.core : { x: 0, y: 0 };
        const node = map && map.nodes && map.nodes[tower.node];
        const ang = node ? Math.atan2(core.y - node.y, core.x - node.x) : 0;
        cg.save();
        cg.rotate(S.reduceMotion ? ang : ang + Math.sin(now * 0.0009 + tower.node) * 0.16 - 0.5);
        cg.fillStyle = rgba(meta.color, 0.35);
        cg.strokeStyle = meta.color;
        cg.lineWidth = Math.max(1.3, r * 0.1);
        for (const off of [-0.26, 0.26]) {
          rr(cg, -r * 0.16, off * r - r * 0.13, r * 1.15, r * 0.26, r * 0.09);
          cg.fill();
          cg.stroke();
        }
        cg.fillStyle = '#1a1330';
        cg.beginPath();
        cg.arc(0, 0, r * 0.46, 0, TAU);
        cg.fill();
        cg.stroke();
        cg.fillStyle = meta.color;
        cg.beginPath();
        cg.arc(0, 0, Math.max(1.5, r * 0.15), 0, TAU);
        cg.fill();
        cg.restore();
      }
      // 归属色弧（建造者）
      const owner = tower.by === 0 || tower.by === 1 ? tower.by : 0;
      cg.strokeStyle = PLAYER_COLORS[owner];
      cg.lineWidth = Math.max(1.8, r * 0.12);
      cg.lineCap = 'round';
      cg.beginPath();
      cg.arc(0, 0, r * 0.92, Math.PI * 0.1, Math.PI * 0.1 + Math.PI * 0.62);
      cg.stroke();
      // 等级标记（底座下方小菱形）
      for (let i = 0; i < lvl; i += 1) {
        const x = (i - (lvl - 1) / 2) * Math.max(6, r * 0.34);
        const y = r * 1.02 + Math.max(4, r * 0.25);
        cg.fillStyle = meta.color;
        cg.beginPath();
        cg.moveTo(x, y - 2.6);
        cg.lineTo(x + 2.6, y);
        cg.lineTo(x, y + 2.6);
        cg.lineTo(x - 2.6, y);
        cg.closePath();
        cg.fill();
        cg.strokeStyle = 'rgba(0,0,0,0.5)';
        cg.lineWidth = 0.8;
        cg.stroke();
      }
      cg.restore();
    }

    function drawNodesAndTowers(cg, map, snap, now) {
      const L = S.layout;
      const prep = snap.phase === 'prep';
      const towers = Array.isArray(snap.towers) ? snap.towers : [];
      const byNode = new Map(towers.map((t) => [t.node, t]));
      const sel = S.selectedNode;
      // 选中塔的射程圈（先画，压在塔与敌舰下面）
      const selTower = byNode.get(sel);
      if (selTower && TOWER_META[selTower.type]) {
        const meta = TOWER_META[selTower.type];
        const st = meta.levels[clamp(num(selTower.level, 1), 1, 3) - 1];
        const buffs = snap.buffs || {};
        const range = st.range * (1 + num(buffs.range, 0)) * L.scale;
        const p = nodeScreen(map.nodes[selTower.node]);
        cg.save();
        cg.beginPath();
        cg.arc(p.x, p.y, range, 0, TAU);
        cg.fillStyle = rgba(meta.color, 0.055);
        cg.fill();
        cg.setLineDash([7, 7]);
        cg.lineDashOffset = S.reduceMotion ? 0 : -(S.time * 0.01) % 14;
        cg.strokeStyle = rgba(meta.color, 0.75);
        cg.lineWidth = 1.6;
        cg.stroke();
        cg.restore();
      }
      // 节点
      for (const node of map.nodes) {
        const p = nodeScreen(node);
        const r = Math.max(14, 22 * L.scale);
        const tower = byNode.get(node.id);
        if (!tower) {
          const isSel = sel === node.id;
          const ph = S.reduceMotion ? 0.6 : 0.5 + 0.35 * Math.sin(S.time * 0.003 + node.id * 1.3);
          cg.save();
          cg.translate(p.x, p.y);
          if (prep) {
            cg.strokeStyle = rgba('#8df7ff', 0.18 + 0.22 * ph);
            cg.lineWidth = 1.4;
            cg.beginPath();
            cg.arc(0, 0, r * (1.32 + 0.1 * ph), 0, TAU);
            cg.stroke();
          }
          if (isSel) {
            cg.strokeStyle = myColor;
            cg.lineWidth = 2.2;
            cg.shadowColor = myColor;
            cg.shadowBlur = 10;
            cg.beginPath();
            cg.arc(0, 0, r * 1.36, 0, TAU);
            cg.stroke();
            cg.shadowBlur = 0;
          }
          // 加号（可建）
          cg.strokeStyle = rgba(isSel ? myColor : '#8df7ff', 0.85);
          cg.lineWidth = Math.max(1.6, r * 0.14);
          cg.lineCap = 'round';
          cg.beginPath();
          cg.moveTo(-r * 0.34, 0);
          cg.lineTo(r * 0.34, 0);
          cg.moveTo(0, -r * 0.34);
          cg.lineTo(0, r * 0.34);
          cg.stroke();
          cg.restore();
        } else {
          // 选中高亮
          if (sel === node.id) {
            cg.save();
            cg.translate(p.x, p.y);
            cg.strokeStyle = myColor;
            cg.lineWidth = 2;
            cg.setLineDash([5, 5]);
            cg.beginPath();
            cg.arc(0, 0, r * 1.42, S.reduceMotion ? 0 : S.time * 0.001, S.reduceMotion ? TAU : S.time * 0.001 + TAU);
            cg.stroke();
            cg.restore();
          }
          drawTowerBody(cg, tower, p, Math.max(12, 21 * L.scale), now, map);
        }
      }
      // ping 标记
      for (const [node, ping] of S.pings) {
        const nm = map.nodes[node];
        if (!nm) continue;
        const p = nodeScreen(nm);
        const r = Math.max(14, 22 * L.scale);
        const left = Math.max(0, ping.until - perfNow());
        const col = PLAYER_COLORS[ping.by === 0 || ping.by === 1 ? ping.by : 0];
        const pulse = S.reduceMotion ? 1 : 1 + 0.14 * Math.sin(S.time * 0.012);
        cg.save();
        cg.strokeStyle = col;
        cg.globalAlpha = clamp(left / 600, 0, 1) * 0.9;
        cg.lineWidth = 2.2;
        cg.beginPath();
        cg.arc(p.x, p.y, r * 1.55 * pulse, 0, TAU);
        cg.stroke();
        cg.beginPath();
        cg.arc(p.x, p.y, r * 2.05 * (S.reduceMotion ? 1 : 1 + 0.08 * Math.sin(S.time * 0.008 + 1)), 0, TAU);
        cg.globalAlpha *= 0.5;
        cg.stroke();
        cg.globalAlpha = 1;
        // 小气泡
        const label = `${names[ping.by === 0 || ping.by === 1 ? ping.by : 0]}：看这里`;
        cg.font = '700 11px "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
        const tw = cg.measureText(label).width;
        const bx = p.x - tw / 2 - 8;
        const by = p.y - r * 2.5 - 22;
        cg.fillStyle = 'rgba(5,10,24,0.92)';
        rr(cg, bx, by, tw + 16, 20, 10);
        cg.fill();
        cg.strokeStyle = col;
        cg.lineWidth = 1.4;
        cg.stroke();
        cg.fillStyle = col;
        cg.textAlign = 'center';
        cg.textBaseline = 'middle';
        cg.fillText(label, p.x, by + 10.5);
        cg.restore();
      }
    }

    function drawShip(cg, e, r, def, sm) {
      const type = e.t;
      const col = def.color;
      const lw = Math.max(1.3, r * 0.2);
      cg.lineJoin = 'round';
      cg.lineCap = 'round';
      if (type === 'drone') {
        cg.fillStyle = '#1a1438';
        cg.strokeStyle = col;
        cg.lineWidth = lw;
        polygonPath(cg, [[r * 1.15, 0], [-r * 0.72, r * 0.66], [-r * 0.34, 0], [-r * 0.72, -r * 0.66]]);
        cg.fill();
        cg.stroke();
        cg.fillStyle = '#ffd9b8';
        cg.beginPath();
        cg.arc(r * 0.22, 0, Math.max(1.1, r * 0.22), 0, TAU);
        cg.fill();
        cg.fillStyle = rgba(col, 0.85);
        cg.beginPath();
        cg.arc(-r * 0.52, 0, Math.max(1.1, r * 0.2), 0, TAU);
        cg.fill();
      } else if (type === 'aegis') {
        cg.fillStyle = '#0c2233';
        cg.strokeStyle = col;
        cg.lineWidth = lw;
        polygonPath(cg, [[r * 1.05, 0], [r * 0.42, r * 0.8], [-r * 0.66, r * 0.8], [-r, 0], [-r * 0.66, -r * 0.8], [r * 0.42, -r * 0.8]]);
        cg.fill();
        cg.stroke();
        cg.strokeStyle = rgba('#d8fbff', 0.75);
        cg.lineWidth = Math.max(1, r * 0.1);
        cg.beginPath();
        cg.moveTo(r * 0.45, 0);
        cg.lineTo(-r * 0.3, r * 0.38);
        cg.moveTo(r * 0.45, 0);
        cg.lineTo(-r * 0.3, -r * 0.38);
        cg.stroke();
        cg.fillStyle = '#eaffff';
        cg.beginPath();
        cg.arc(r * 0.42, 0, Math.max(1.2, r * 0.18), 0, TAU);
        cg.fill();
      } else if (type === 'dart') {
        if (e.sl < 0.05) {
          cg.strokeStyle = rgba(col, 0.4);
          cg.lineWidth = Math.max(1, r * 0.14);
          for (const off of [-0.34, 0.34]) {
            cg.beginPath();
            cg.moveTo(-r * 0.6, off * r);
            cg.lineTo(-r * 1.7, off * r * 0.6);
            cg.stroke();
          }
        }
        cg.fillStyle = '#2b2410';
        cg.strokeStyle = col;
        cg.lineWidth = lw;
        polygonPath(cg, [[r * 1.55, 0], [-r * 0.72, r * 0.5], [-r * 0.36, 0], [-r * 0.72, -r * 0.5]]);
        cg.fill();
        cg.stroke();
        cg.fillStyle = '#fff7c4';
        cg.beginPath();
        cg.arc(r * 0.5, 0, Math.max(1, r * 0.16), 0, TAU);
        cg.fill();
      } else if (type === 'swarm') {
        cg.fillStyle = '#3a1024';
        cg.strokeStyle = col;
        cg.lineWidth = Math.max(1.1, r * 0.24);
        polygonPath(cg, [[r * 1.15, 0], [0, r * 0.78], [-r * 1.05, 0], [0, -r * 0.78]]);
        cg.fill();
        cg.stroke();
        cg.fillStyle = '#ffd7e2';
        cg.beginPath();
        cg.arc(r * 0.16, 0, Math.max(0.9, r * 0.2), 0, TAU);
        cg.fill();
      } else if (type === 'juggernaut') {
        cg.fillStyle = '#1c1338';
        cg.strokeStyle = col;
        cg.lineWidth = lw;
        rr(cg, -r * 0.95, -r * 0.66, r * 1.85, r * 1.32, r * 0.24);
        cg.fill();
        cg.stroke();
        cg.strokeStyle = rgba('#e3d3ff', 0.55);
        cg.lineWidth = Math.max(1, r * 0.1);
        cg.beginPath();
        cg.moveTo(-r * 0.45, -r * 0.5);
        cg.lineTo(-r * 0.45, r * 0.5);
        cg.moveTo(r * 0.1, -r * 0.5);
        cg.lineTo(r * 0.1, r * 0.5);
        cg.stroke();
        cg.fillStyle = col;
        for (const off of [-0.36, 0.36]) {
          cg.beginPath();
          cg.arc(r * 0.62, off * r, Math.max(1.3, r * 0.14), 0, TAU);
          cg.fill();
        }
        cg.fillStyle = rgba('#ffd9a6', 0.9);
        cg.beginPath();
        cg.arc(-r * 1.02, 0, Math.max(1.3, r * 0.16), 0, TAU);
        cg.fill();
      } else if (type === 'add') {
        cg.fillStyle = '#321c10';
        cg.strokeStyle = col;
        cg.lineWidth = Math.max(1.1, r * 0.22);
        polygonPath(cg, [[r * 1.05, 0], [0, r * 0.72], [-r * 0.9, 0], [0, -r * 0.72]]);
        cg.fill();
        cg.stroke();
      } else if (type === 'boss') {
        cg.fillStyle = '#241a12';
        cg.strokeStyle = col;
        cg.lineWidth = Math.max(1.8, r * 0.14);
        cg.shadowColor = col;
        cg.shadowBlur = S.reduceMotion ? 0 : 8;
        polygonPath(cg, [[r * 1.42, 0], [r * 0.58, r * 0.46], [r * 0.2, r * 0.98], [-r * 0.82, r * 0.94], [-r * 1.12, r * 0.4], [-r * 1.04, -r * 0.4], [-r * 0.82, -r * 0.94], [r * 0.2, -r * 0.98], [r * 0.58, -r * 0.46]]);
        cg.fill();
        cg.stroke();
        cg.shadowBlur = 0;
        cg.fillStyle = '#3a2c18';
        cg.strokeStyle = rgba('#fff2c2', 0.7);
        cg.lineWidth = Math.max(1, r * 0.07);
        polygonPath(cg, [[r * 0.72, 0], [r * 0.12, r * 0.3], [-r * 0.46, 0], [r * 0.12, -r * 0.3]]);
        cg.fill();
        cg.stroke();
        cg.fillStyle = '#ffe9a8';
        for (const off of [-0.56, 0, 0.56]) {
          cg.beginPath();
          cg.arc(-r * 0.6, off * r, Math.max(1.4, r * 0.1), 0, TAU);
          cg.fill();
        }
        cg.fillStyle = '#ffb347';
        cg.beginPath();
        cg.arc(r * 0.34, 0, Math.max(1.6, r * 0.14), 0, TAU);
        cg.fill();
      } else if (type === 'leviathan') {
        const en = Boolean(e.en);
        if (en) {
          cg.strokeStyle = rgba('#ff3b5c', S.reduceMotion ? 0.5 : 0.45 + 0.3 * Math.sin(S.time * 0.01));
          cg.lineWidth = Math.max(1.6, r * 0.09);
          cg.beginPath();
          cg.arc(0, 0, r * 1.24, 0, TAU);
          cg.stroke();
        }
        cg.fillStyle = '#240b18';
        cg.strokeStyle = en ? '#ff5c6e' : col;
        cg.lineWidth = Math.max(2, r * 0.12);
        cg.shadowColor = '#ff3b5c';
        cg.shadowBlur = S.reduceMotion ? 0 : 10;
        polygonPath(cg, [[r * 1.5, 0], [r * 0.72, r * 0.44], [r * 0.3, r * 1.05], [-r * 0.72, r * 0.96], [-r * 1.14, r * 0.46], [-r * 1.02, r * 0.2], [-r * 1.2, 0], [-r * 1.02, -r * 0.2], [-r * 1.14, -r * 0.46], [-r * 0.72, -r * 0.96], [r * 0.3, -r * 1.05], [r * 0.72, -r * 0.44]]);
        cg.fill();
        cg.stroke();
        cg.shadowBlur = 0;
        // 侧舷翼
        cg.fillStyle = '#38101f';
        cg.strokeStyle = rgba('#ff9aa8', 0.65);
        cg.lineWidth = Math.max(1, r * 0.07);
        for (const side of [-1, 1]) {
          polygonPath(cg, [[r * 0.1, side * r * 0.86], [-r * 0.4, side * r * 1.35], [-r * 0.86, side * r * 1.08], [-r * 0.5, side * r * 0.82]]);
          cg.fill();
          cg.stroke();
        }
        // 核心
        const coreG = cg.createRadialGradient(0, 0, 0, 0, 0, r * 0.42);
        coreG.addColorStop(0, '#fff1f4');
        coreG.addColorStop(0.4, '#ff6a7c');
        coreG.addColorStop(1, 'rgba(255,60,90,0.05)');
        cg.fillStyle = coreG;
        cg.beginPath();
        cg.arc(0, 0, r * 0.42, 0, TAU);
        cg.fill();
        cg.fillStyle = '#ffd7dc';
        for (const [bx, by] of [[-r * 0.7, r * 0.42], [-r * 0.7, -r * 0.42], [r * 0.42, r * 0.34], [r * 0.42, -r * 0.34]]) {
          cg.beginPath();
          cg.arc(bx, by, Math.max(1.3, r * 0.09), 0, TAU);
          cg.fill();
        }
      } else {
        cg.fillStyle = '#1a1438';
        cg.strokeStyle = col;
        cg.lineWidth = lw;
        cg.beginPath();
        cg.arc(0, 0, r * 0.8, 0, TAU);
        cg.fill();
        cg.stroke();
      }
      void sm;
    }

    function drawEnemy(cg, e, sm, now) {
      const def = ENEMY_META[e.t] || ENEMY_META.drone;
      const L = S.layout;
      const r = Math.max(def.minR, def.drawR * L.scale);
      const p = toScreen(sm.x, sm.y);
      cg.save();
      cg.translate(p.x, p.y);
      cg.save();
      cg.rotate(sm.ang);
      drawShip(cg, e, r, def, sm);
      cg.restore();
      // 护盾
      const boss = e.t === 'boss' || e.t === 'leviathan';
      if (e.t === 'aegis' || boss) {
        if (e.shp > 0.01) {
          const sr = r * (boss ? 1.38 : 1.34);
          const rg = cg.createRadialGradient(0, 0, sr * 0.5, 0, 0, sr);
          rg.addColorStop(0, 'rgba(120,240,255,0.03)');
          rg.addColorStop(0.82, 'rgba(120,240,255,0.12)');
          rg.addColorStop(1, 'rgba(150,248,255,0.4)');
          cg.fillStyle = rg;
          cg.beginPath();
          cg.arc(0, 0, sr, 0, TAU);
          cg.fill();
          cg.strokeStyle = rgba('#9ff5ff', 0.75);
          cg.lineWidth = Math.max(1.1, r * 0.08);
          const sweep = S.reduceMotion ? 0.6 : (now * 0.002 + e.id * 0.7) % TAU;
          cg.beginPath();
          cg.arc(0, 0, sr, sweep, sweep + 1.8);
          cg.stroke();
          cg.beginPath();
          cg.arc(0, 0, sr, sweep + Math.PI, sweep + Math.PI + 1.1);
          cg.stroke();
        } else if (e.mshp > 0) {
          cg.strokeStyle = 'rgba(120,240,255,0.22)';
          cg.lineWidth = 1.2;
          cg.setLineDash([4, 5]);
          cg.beginPath();
          cg.arc(0, 0, r * 1.3, 0, TAU);
          cg.stroke();
          cg.setLineDash([]);
        }
      }
      // 减速
      if (e.sl > 0.01) {
        cg.strokeStyle = `rgba(140,170,255,${clamp(0.35 + e.sl * 0.8, 0, 0.9)})`;
        cg.lineWidth = Math.max(1.2, r * 0.1);
        cg.setLineDash([3, 4]);
        cg.beginPath();
        cg.arc(0, 0, r * 1.2, S.reduceMotion ? 0 : now * 0.001, (S.reduceMotion ? 0 : now * 0.001) + TAU * 0.8);
        cg.stroke();
        cg.setLineDash([]);
        // 拖尾寒气
        cg.fillStyle = 'rgba(150,180,255,0.10)';
        cg.beginPath();
        cg.arc(0, 0, r * 1.08, 0, TAU);
        cg.fill();
      }
      // 冻结
      if (e.fz) {
        cg.fillStyle = 'rgba(150,232,255,0.36)';
        cg.beginPath();
        cg.arc(0, 0, r * 1.14, 0, TAU);
        cg.fill();
        cg.strokeStyle = 'rgba(225,250,255,0.9)';
        cg.lineWidth = Math.max(1.1, r * 0.1);
        for (let i = 0; i < 6; i += 1) {
          const a = (i * TAU) / 6 + 0.3;
          cg.beginPath();
          cg.moveTo(Math.cos(a) * r * 0.35, Math.sin(a) * r * 0.35);
          cg.lineTo(Math.cos(a) * r * 1.2, Math.sin(a) * r * 1.2);
          cg.stroke();
        }
      }
      // 受击闪白
      if (sm.hitAt && now - sm.hitAt < 90) {
        cg.fillStyle = `rgba(255,255,255,${(1 - (now - sm.hitAt) / 90) * 0.4})`;
        cg.beginPath();
        cg.arc(0, 0, r * 0.95, 0, TAU);
        cg.fill();
      }
      // 血条 / 护盾条
      const showHp = boss || e.hp < e.mhp - 0.01;
      const showShp = boss || e.shp > 0.01;
      if (showHp || showShp) {
        const bw = Math.max(20, r * 2.15);
        let y = -r - 7;
        if (showShp) {
          cg.fillStyle = 'rgba(3,8,20,0.72)';
          rr(cg, -bw / 2 - 1, y - 1, bw + 2, 4.4, 2);
          cg.fill();
          cg.fillStyle = '#7defff';
          const w = clamp(e.shp / Math.max(1, e.mshp), 0, 1) * bw;
          if (w > 0.4) {
            rr(cg, -bw / 2, y, w, 2.4, 1.2);
            cg.fill();
          }
          y -= 5.2;
        }
        if (showHp) {
          cg.fillStyle = 'rgba(3,8,20,0.72)';
          rr(cg, -bw / 2 - 1, y - 1.2, bw + 2, 5.4, 2.4);
          cg.fill();
          const frac = clamp(e.hp / Math.max(1, e.mhp), 0, 1);
          cg.fillStyle = frac > 0.5 ? '#7dffa8' : frac > 0.25 ? '#ffd166' : '#ff6b7d';
          const w = Math.max(0, frac * bw);
          if (w > 0.5) {
            rr(cg, -bw / 2, y, w, 3, 1.5);
            cg.fill();
          }
        }
      }
      cg.restore();
    }

    function drawBeams(cg, snap) {
      const beams = Array.isArray(snap.beams) ? snap.beams : [];
      for (const b of beams) {
        const L = S.layout;
        const nm = S.layout.map && S.layout.map.nodes[b.n];
        if (!nm) continue;
        const from = nodeScreen(nm);
        const to = toScreen(b.tx, b.ty);
        const k = clamp(num(b.life, 0) / 140, 0, 1);
        cg.save();
        cg.globalCompositeOperation = 'lighter';
        cg.lineCap = 'round';
        cg.strokeStyle = rgba('#ff7ad1', 0.45 * k);
        cg.lineWidth = Math.max(5, 10 * L.scale);
        cg.beginPath();
        cg.moveTo(from.x, from.y);
        cg.lineTo(to.x, to.y);
        cg.stroke();
        cg.strokeStyle = rgba('#ffd6f4', 0.95 * k);
        cg.lineWidth = Math.max(1.6, 2.6 * L.scale);
        cg.beginPath();
        cg.moveTo(from.x, from.y);
        cg.lineTo(to.x, to.y);
        cg.stroke();
        const gr = Math.max(4, 9 * L.scale) * (0.7 + 0.5 * k);
        const rg = cg.createRadialGradient(to.x, to.y, 0, to.x, to.y, gr);
        rg.addColorStop(0, `rgba(255,240,255,${0.9 * k})`);
        rg.addColorStop(0.4, `rgba(255,122,209,${0.6 * k})`);
        rg.addColorStop(1, 'rgba(255,122,209,0)');
        cg.fillStyle = rg;
        cg.beginPath();
        cg.arc(to.x, to.y, gr, 0, TAU);
        cg.fill();
        cg.restore();
      }
    }

    function drawShells(cg, snap, now) {
      const shells = Array.isArray(snap.shells) ? snap.shells : [];
      const L = S.layout;
      for (const sh of shells) {
        const from = toScreen(sh.x, sh.y);
        const to = toScreen(sh.tx, sh.ty);
        cg.save();
        // 落点预警圈
        const er = Math.max(8, sh.rad * L.scale);
        cg.strokeStyle = 'rgba(255,190,85,0.26)';
        cg.lineWidth = 1.2;
        cg.setLineDash([3, 4]);
        cg.beginPath();
        cg.arc(to.x, to.y, er, 0, TAU);
        cg.stroke();
        cg.setLineDash([]);
        // 尾迹
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const dl = Math.max(1, Math.hypot(dx, dy));
        const tx = from.x - (dx / dl) * Math.max(10, 26 * L.scale);
        const ty = from.y - (dy / dl) * Math.max(10, 26 * L.scale);
        const tg = cg.createLinearGradient(tx, ty, from.x, from.y);
        tg.addColorStop(0, 'rgba(255,170,60,0)');
        tg.addColorStop(1, 'rgba(255,214,130,0.8)');
        cg.strokeStyle = tg;
        cg.lineWidth = Math.max(2.2, 4.4 * L.scale);
        cg.lineCap = 'round';
        cg.beginPath();
        cg.moveTo(tx, ty);
        cg.lineTo(from.x, from.y);
        cg.stroke();
        const r = Math.max(3.2, 6 * L.scale) * (S.reduceMotion ? 1 : 1 + 0.12 * Math.sin(now * 0.02 + sh.id));
        const rg = cg.createRadialGradient(from.x, from.y, 0, from.x, from.y, r * 2);
        rg.addColorStop(0, '#fff7de');
        rg.addColorStop(0.35, 'rgba(255,190,85,0.9)');
        rg.addColorStop(1, 'rgba(255,150,50,0)');
        cg.fillStyle = rg;
        cg.beginPath();
        cg.arc(from.x, from.y, r * 2, 0, TAU);
        cg.fill();
        cg.restore();
      }
    }

    function drawFx(cg) {
      const L = S.layout;
      // 轨道轰炸光柱
      for (const o of S.orbitals) {
        const p = toScreen(o.x, o.y);
        const R = o.radius * L.scale;
        const k = clamp(o.life / o.max, 0, 1);
        cg.save();
        cg.globalCompositeOperation = 'lighter';
        // 地面圈
        cg.fillStyle = `rgba(255,207,102,${0.16 * k})`;
        cg.beginPath();
        cg.arc(p.x, p.y, R, 0, TAU);
        cg.fill();
        cg.strokeStyle = `rgba(255,225,150,${0.8 * k})`;
        cg.lineWidth = 2.4;
        cg.beginPath();
        cg.arc(p.x, p.y, R * (0.8 + 0.2 * (1 - k)), 0, TAU);
        cg.stroke();
        // 光柱
        const top = S.layout.oy;
        const wTop = Math.max(5, R * 0.34);
        const wBot = Math.max(8, R * 0.5 * (0.7 + 0.3 * k));
        const lg = cg.createLinearGradient(p.x, top, p.x, p.y);
        lg.addColorStop(0, 'rgba(255,240,190,0)');
        lg.addColorStop(0.35, `rgba(255,225,150,${0.5 * k})`);
        lg.addColorStop(1, `rgba(255,255,255,${0.85 * k})`);
        cg.fillStyle = lg;
        cg.beginPath();
        cg.moveTo(p.x - wTop, top);
        cg.lineTo(p.x + wTop, top);
        cg.lineTo(p.x + wBot, p.y);
        cg.lineTo(p.x - wBot, p.y);
        cg.closePath();
        cg.fill();
        cg.fillStyle = `rgba(255,255,255,${0.55 * k})`;
        cg.beginPath();
        cg.moveTo(p.x - wTop * 0.35, top);
        cg.lineTo(p.x + wTop * 0.35, top);
        cg.lineTo(p.x + wBot * 0.36, p.y);
        cg.lineTo(p.x - wBot * 0.36, p.y);
        cg.closePath();
        cg.fill();
        cg.restore();
      }
      // 粒子
      cg.save();
      cg.globalCompositeOperation = 'lighter';
      for (const p of S.particles) {
        const pos = toScreen(p.x, p.y);
        const a = clamp(p.life / p.max, 0, 1);
        cg.globalAlpha = Math.min(1, a * 1.4);
        cg.fillStyle = p.color;
        const r = Math.max(0.6, p.size * Math.max(0.75, L.scale));
        cg.beginPath();
        cg.arc(pos.x, pos.y, r, 0, TAU);
        cg.fill();
      }
      cg.restore();
      // 环
      for (const r of S.rings) {
        const pos = toScreen(r.x, r.y);
        const k = 1 - r.life / r.max;
        const rad = lerp(r.r0, r.r1, 1 - Math.pow(1 - k, 2)) * Math.max(0.8, L.scale + 0.2);
        cg.save();
        cg.strokeStyle = r.color;
        cg.globalAlpha = clamp(1 - k, 0, 1) * 0.85;
        cg.lineWidth = r.width;
        cg.beginPath();
        cg.arc(pos.x, pos.y, Math.max(1, rad), 0, TAU);
        cg.stroke();
        cg.restore();
      }
      // 浮动文字
      for (const f of S.floaters) {
        const pos = toScreen(f.x, f.y);
        const a = clamp(f.life / f.max, 0, 1);
        cg.save();
        cg.globalAlpha = Math.min(1, a * 1.6);
        cg.font = `800 ${Math.max(10, Math.round(f.size * Math.max(0.85, Math.min(1.25, L.scale + 0.35))))}px "Bahnschrift", "Microsoft YaHei UI", sans-serif`;
        cg.textAlign = 'center';
        cg.textBaseline = 'middle';
        cg.lineWidth = 3;
        cg.strokeStyle = 'rgba(3,6,16,0.8)';
        cg.strokeText(f.text, pos.x, pos.y);
        cg.fillStyle = f.color;
        cg.fillText(f.text, pos.x, pos.y);
        cg.restore();
      }
    }

    function drawAim(cg) {
      if (S.aimSkill !== 'orbital' || !S.pointer.inside || !S.layout) return;
      const L = S.layout;
      const map = activeMap();
      if (!map) return;
      const wx = (S.pointer.x - L.ox) / L.scale;
      const wy = (S.pointer.y - L.oy) / L.scale;
      const p = { x: S.pointer.x, y: S.pointer.y };
      const R = ORBITAL_RADIUS * L.scale;
      cg.save();
      cg.beginPath();
      cg.arc(p.x, p.y, R, 0, TAU);
      cg.fillStyle = 'rgba(255,207,102,0.10)';
      cg.fill();
      cg.setLineDash([8, 6]);
      cg.lineDashOffset = S.reduceMotion ? 0 : -(S.time * 0.02) % 14;
      cg.strokeStyle = 'rgba(255,225,150,0.95)';
      cg.lineWidth = 2;
      cg.stroke();
      cg.setLineDash([]);
      cg.strokeStyle = 'rgba(255,225,150,0.85)';
      cg.lineWidth = 1.5;
      cg.beginPath();
      cg.moveTo(p.x - 14, p.y);
      cg.lineTo(p.x + 14, p.y);
      cg.moveTo(p.x, p.y - 14);
      cg.lineTo(p.x, p.y + 14);
      cg.stroke();
      cg.font = '700 11px "Microsoft YaHei UI", sans-serif';
      cg.textAlign = 'center';
      cg.fillStyle = '#ffe7b0';
      cg.fillText(`轨道轰炸 · 半径 ${ORBITAL_RADIUS}`, p.x, p.y + R + 16);
      cg.restore();
      void wx;
      void wy;
    }

    function draw(now) {
      const cg = g;
      const w = S.cssW;
      const h = S.cssH;
      cg.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
      cg.globalAlpha = 1;
      cg.globalCompositeOperation = 'source-over';
      cg.fillStyle = '#04030d';
      cg.fillRect(0, 0, w, h);
      ensureBgCache();
      if (!S.layout || !S.bgCache) return;
      const L = S.layout;
      const snap = S.snap;
      const map = activeMap();
      // 震屏
      let shx = 0;
      let shy = 0;
      if (S.shake > 0.15 && !S.reduceMotion) {
        shx = Math.sin(S.time * 0.083) * S.shake + Math.sin(S.time * 0.17 + 1.3) * S.shake * 0.4;
        shy = Math.cos(S.time * 0.071 + 0.6) * S.shake + Math.cos(S.time * 0.15) * S.shake * 0.35;
      }
      cg.save();
      cg.translate(shx, shy);
      cg.drawImage(S.bgCache.canvas, 0, 0, w, h);
      // 动态星空（闪烁）
      if (!S.reduceMotion) {
        for (let i = 0; i < 18; i += 1) {
          const st = S.stars[(i * 13 + 5) % S.stars.length];
          const a = 0.25 + 0.75 * Math.pow(Math.abs(Math.sin(S.time * 0.001 * st.sp + st.p)), 3);
          cg.globalAlpha = a * st.a;
          cg.fillStyle = '#ffffff';
          cg.beginPath();
          cg.arc(st.x * w, st.y * h, st.r * 0.9, 0, TAU);
          cg.fill();
        }
        cg.globalAlpha = 1;
      }
      if (map && snap && snap.phase !== 'vote') {
        // 主场景（含结算后的最后一帧：继续在 App 结算层下方播放特效与防守画面）
        // 航道流动
        drawFlow(cg, map, L);
        drawSpawnPortal(cg, map);
        drawCore(cg, map, snap);
        drawNodesAndTowers(cg, map, snap, now);
        // 敌舰（小的先画，大的压上）
        const enemies = Array.isArray(snap.enemies) ? snap.enemies.slice() : [];
        enemies.sort((a, b) => (ENEMY_META[a.t] ? ENEMY_META[a.t].minR : 5) - (ENEMY_META[b.t] ? ENEMY_META[b.t].minR : 5));
        for (const e of enemies) {
          let sm = S.smooth.get(e.id);
          if (!sm) {
            sm = { x: e.x, y: e.y, tx: e.x, ty: e.y, ang: 0, hitAt: 0 };
            S.smooth.set(e.id, sm);
          }
          drawEnemy(cg, e, sm, now);
        }
        drawShells(cg, snap, now);
        drawBeams(cg, snap);
        drawFx(cg);
        drawAim(cg);
      } else {
        drawFx(cg);
      }
      cg.restore();
      // 全屏叠色
      if (S.freezeFlash > 0.01) {
        cg.fillStyle = `rgba(130,225,255,${0.22 * S.freezeFlash})`;
        cg.fillRect(0, 0, w, h);
      }
      if (S.dmgFlash > 0.01) {
        const rg = cg.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.25, w / 2, h / 2, Math.max(w, h) * 0.72);
        rg.addColorStop(0, 'rgba(255,40,70,0)');
        rg.addColorStop(1, `rgba(255,40,70,${0.4 * S.dmgFlash})`);
        cg.fillStyle = rg;
        cg.fillRect(0, 0, w, h);
      }
      // core 闪红
      if (snap && map && S.coreFlash > 0.01) {
        const core = toScreen(map.core.x, map.core.y);
        const rg = cg.createRadialGradient(core.x, core.y, 0, core.x, core.y, Math.max(w, h) * 0.5);
        rg.addColorStop(0, `rgba(255,50,80,${0.25 * S.coreFlash})`);
        rg.addColorStop(1, 'rgba(255,50,80,0)');
        cg.fillStyle = rg;
        cg.fillRect(0, 0, w, h);
      }
    }
    function drawCoreSafe(cg, map, snap) {
      if (!map || !snap) return;
      // 结算/投票阶段核心仍可绘制（不依赖节点/塔状态）
      if (map.core) drawCore(cg, map, snap);
    }

    /* ============================== UI 更新 ============================== */
    function fmtMapName(id) {
      const m = maps && maps.byId ? maps.byId[id] : null;
      return m ? m.name : '';
    }
    function fmtDiffName(id) {
      return id === 'hard' ? '深空试炼' : id === 'normal' ? '标准巡航' : '';
    }
    function updateHud() {
      const snap = S.snap;
      const phase = S.result ? 'over' : snap ? snap.phase : 'boot';
      const map = activeMap();
      setText(els.mapName, map ? map.name : '星港');
      setText(els.diffName, snap && snap.mapId ? fmtDiffName(snap.diff) : '航线待定');
      els.diffName.classList.toggle('is-hard', Boolean(snap && snap.diff === 'hard' && snap.mapId));
      els.diffName.classList.toggle('is-idle', !(snap && snap.mapId));
      setText(els.waveNum, String(snap ? num(snap.wave, 1) : 1));
      setText(els.waveTotal, `/ ${snap ? num(snap.totalWaves, WAVE_TOTAL) : WAVE_TOTAL} 波`);
      let pname = PHASE_LABEL[phase] || '接入中';
      let ptime = '';
      if (S.result) {
        pname = S.overWin ? '星港守住了' : '星港失守';
        ptime = '';
      } else if (snap) {
        if (phase === 'vote' && snap.vote) ptime = fmtSec(num(snap.vote.remainingMs, 0) / 1000);
        else if (phase === 'prep') ptime = fmtSec(num(snap.phaseMs, 0) / 1000);
        else if (phase === 'reward' && snap.reward) ptime = snap.reward.resolved ? '揭晓' : fmtSec(num(snap.reward.remainingMs, 0) / 1000);
        else if (phase === 'wave') ptime = `敌舰 ${Array.isArray(snap.enemies) ? snap.enemies.length : 0}`;
      }
      setText(els.phaseName, pname);
      setText(els.phaseTime, ptime);
      els.phaseName.dataset.phase = phase;
      setText(els.coins, String(snap ? Math.round(num(snap.coins, 0)) : 150));
      const core = snap ? num(snap.core, 0) : 0;
      const coreMax = snap ? Math.max(1, num(snap.coreMax, 20)) : 20;
      const frac = clamp(core / coreMax, 0, 1);
      if (els.coreFill) els.coreFill.style.width = `${(frac * 100).toFixed(1)}%`;
      setText(els.coreNum, `${Math.max(0, Math.round(core))}/${coreMax}`);
      els.coreBarState = frac > 0.5 ? 'ok' : frac > 0.25 ? 'warn' : 'danger';
      root.dataset.core = els.coreBarState;
      // 部署许可
      const dep = snap && snap.deploy && snap.deploy[mySlot] ? snap.deploy[mySlot] : { c: 0, ms: 0 };
      const maxDep = Math.max(1, snap ? num(snap.deployMax, 2) : 2);
      const sig = `${dep.c}/${maxDep}/${mySlot}`;
      if (S.deploySig !== sig) {
        S.deploySig = sig;
        els.deployPips.textContent = '';
        for (let i = 0; i < maxDep; i += 1) {
          const pip = document.createElement('i');
          pip.className = `sg__pip${i < dep.c ? ' is-on' : ''}`;
          pip.style.setProperty('--pip', myColor);
          els.deployPips.appendChild(pip);
        }
      }
      setText(els.deployMs, dep.c >= maxDep ? '已满' : `${(Math.max(0, num(dep.ms, 0)) / 1000).toFixed(1)}s`);
      // 共鸣
      const res = clamp(num(snap && snap.resonance, 0), 0, 100);
      if (els.resFill) els.resFill.style.width = `${res.toFixed(1)}%`;
      setText(els.resNum, `${Math.round(res)}%`);
      const over = snap && snap.overdrive ? snap.overdrive : null;
      root.dataset.overdrive = over ? '1' : '0';
      els.overdrive.hidden = !over;
      if (over) setText(els.overdriveLeft, `${(Math.max(0, num(over.left, 0)) / 1000).toFixed(1)}s`);
      // 搭档
      let partner = '搭档在线';
      if (snap) {
        if (S.result) partner = S.overWin ? '并肩守住' : '并肩到底';
        else if (snap.phase === 'vote' && snap.vote) partner = snap.vote.votes && snap.vote.votes[partnerSlot] ? '搭档已投票' : '搭档考虑中…';
        else if (snap.phase === 'prep') partner = snap.ready && snap.ready[partnerSlot] ? '搭档已就绪' : '搭档备战中…';
        else if (snap.phase === 'wave') {
          const edep = snap.deploy && snap.deploy[partnerSlot];
          const sk = snap.skills && snap.skills[partnerSlot];
          const readySkills = sk ? ['orbital', 'freeze', 'repair'].filter((k) => sk[k] && sk[k].cd <= 0).length : 0;
          partner = `${names[partnerSlot]} · 技能 ${readySkills}/3${edep && edep.c > 0 ? ` · 许可 ${edep.c}` : ''}`;
        } else if (snap.phase === 'reward' && snap.reward) partner = snap.reward.picks && snap.reward.picks[partnerSlot] ? '搭档已选强化' : '搭档选择中…';
        else if (snap.phase === 'vote') partner = '搭档考虑中…';
      }
      setText(els.partnerText, `${names[partnerSlot]} · ${partner}`);
      els.partnerBox.title = `搭档：${names[partnerSlot]} · ${partner}`;
      els.partnerBox.dataset.state = partner;
      if (els.partnerDot) els.partnerDot.style.background = PLAYER_COLORS[partnerSlot];
      // Boss 血条
      const enemies = snap && Array.isArray(snap.enemies) ? snap.enemies : [];
      const bosses = enemies.filter((e) => e.t === 'boss' || e.t === 'leviathan');
      if (bosses.length && !S.result) {
        const b = bosses.reduce((a, c) => ((c.hp + c.shp > a.hp + a.shp) ? c : a));
        const meta = ENEMY_META[b.t] || ENEMY_META.boss;
        els.bossBar.hidden = false;
        setText(els.bossName, `BOSS · ${meta.name}${b.en ? ' · 狂暴' : ''}`);
        setText(els.bossPct, `${Math.max(0, Math.ceil((b.hp / Math.max(1, b.mhp)) * 100))}%`);
        if (els.bossHp) els.bossHp.style.width = `${(clamp(b.hp / Math.max(1, b.mhp), 0, 1) * 100).toFixed(1)}%`;
        if (els.bossShp) els.bossShp.style.width = `${(clamp(b.shp / Math.max(1, b.mshp), 0, 1) * 100).toFixed(1)}%`;
        els.bossBar.classList.toggle('is-enraged', Boolean(b.en));
        els.bossBar.classList.toggle('is-leviathan', b.t === 'leviathan');
      } else {
        els.bossBar.hidden = true;
      }
      // 引导屏
      els.boot.hidden = S.hasState;
    }

    function updateDockUI() {
      const snap = S.snap;
      const can = canCommand();
      els.dock.classList.toggle('is-locked', !can);
      for (const key of SKILL_KEYS) {
        const btn = els.dock.querySelector(`[data-skill="${key}"]`);
        if (!btn) continue;
        const st = mySkillState(key);
        const cooling = st.cd > 0;
        const pct = cooling ? clamp(st.cd / Math.max(1, st.max), 0, 1) : 0;
        btn.style.setProperty('--cd', `${(pct * 100).toFixed(1)}%`);
        btn.classList.toggle('is-cooling', cooling);
        btn.classList.toggle('is-ready', !cooling && can);
        btn.classList.toggle('is-aiming', key === 'orbital' && S.aimSkill === 'orbital');
        btn.disabled = !can || cooling;
        btn.setAttribute('aria-disabled', btn.disabled ? 'true' : 'false');
        const cdEl = els[`cd-${key}`];
        setText(cdEl, cooling ? `${(st.cd / 1000).toFixed(1)}s` : '');
      }
      const showReady = Boolean(snap && snap.phase === 'prep' && !S.result);
      els.ready.hidden = !showReady;
      if (showReady) {
        const mine = Boolean(snap.ready && snap.ready[mySlot]);
        const theirs = Boolean(snap.ready && snap.ready[partnerSlot]);
        const bonus = Math.min(8, Math.floor(Math.max(0, num(snap.phaseMs, 0)) / 2000));
        setText(els.readyLabel, mine ? '已就绪 · 等搭档' : theirs ? '搭档已就绪 · 开波' : '提前开波');
        setText(els.readyBonus, mine ? '' : `+${bonus} 星币`);
        els.ready.disabled = mine;
        els.ready.classList.toggle('is-done', mine);
        els.ready.classList.toggle('is-hot', !mine && theirs);
      }
      // 技能提示 / 快捷键
      setText(els.dockTip, S.aimSkill === 'orbital'
        ? '轨道轰炸：点击星图落点（Esc 取消）'
        : '点节点建塔 / 升级 · 两人 8 秒内接力行动攒共鸣触发超频');
    }

    function updatePanelUI() {
      const snap = S.snap;
      const map = activeMap();
      const usable = Boolean(snap && map && !S.result && (snap.phase === 'prep' || snap.phase === 'wave') && nodeMeta(S.selectedNode));
      if (!usable) {
        if (S.selectedNode >= 0 && (!snap || S.result || snap.phase === 'vote' || snap.phase === 'reward' || snap.phase === 'over' || !nodeMeta(S.selectedNode))) {
          S.selectedNode = -1;
        }
        els.panel.hidden = true;
        root.dataset.selected = '0';
        return;
      }
      const node = S.selectedNode;
      const nm = nodeMeta(node);
      const tower = towerAt(node);
      els.panel.hidden = false;
      root.dataset.selected = '1';
      setText(els.panelKicker, `节点 ${node + 1} · ${map.name}`);
      setText(els.panelTitle, nm.name);
      els.panelEmpty.hidden = Boolean(tower);
      els.panelTower.hidden = !tower;
      const dep = snap.deploy && snap.deploy[mySlot] ? snap.deploy[mySlot] : { c: 0, ms: 0 };
      const maxDep = Math.max(1, num(snap.deployMax, 2));
      if (!tower) {
        for (const type of TOWER_KEYS) {
          const btn = els.panelEmpty.querySelector(`[data-tower="${type}"]`);
          if (!btn) continue;
          const meta = TOWER_META[type];
          const poor = snap.coins < meta.cost;
          const noCharge = dep.c < 1;
          btn.disabled = poor || noCharge;
          btn.classList.toggle('is-poor', poor);
          btn.classList.toggle('is-nocharge', noCharge);
          const costEl = btn.querySelector('.sg__tower-cost');
          setText(costEl, String(meta.cost));
        }
        let note;
        if (dep.c < 1) note = `部署许可充能中 · 下一格 ${(Math.max(0, num(dep.ms, 0)) / 1000).toFixed(1)}s`;
        else if (snap.coins < 50) note = '星币不足，先守住这一波';
        else note = `部署许可 ${dep.c}/${maxDep}${dep.c < maxDep ? ` · 下一格 ${(Math.max(0, num(dep.ms, 0)) / 1000).toFixed(1)}s` : ''} · 建新塔消耗 1 格`;
        setText(els.panelBuildNote, note);
      } else {
        const meta = TOWER_META[tower.type];
        if (!meta) return;
        const lvl = clamp(num(tower.level, 1), 1, 3);
        const st = meta.levels[lvl - 1];
        const buffs = snap.buffs || {};
        const dmgMul = 1 + num(buffs.dmg, 0);
        const rateMul = 1 + num(buffs.rate, 0);
        const rangeMul = 1 + num(buffs.range, 0);
        setText(els.ptRole, meta.role);
        setText(els.ptLevel, `Lv.${lvl}`);
        setText(els.ptDesc, meta.desc);
        let stats;
        if (tower.type === 'slow') {
          stats = `减速 ${Math.round(st.slow * 100)}% · 秒伤 ${Math.round(st.dps)} · 射程 ${Math.round(st.range * rangeMul)}`;
        } else {
          stats = `伤害 ${Math.round(st.damage * dmgMul)} · 射速 ${(1 / (st.interval / rateMul)).toFixed(1)}/s · 射程 ${Math.round(st.range * rangeMul)}${tower.type === 'cannon' ? ` · 爆炸半径 ${st.splash}` : ''}`;
        }
        setText(els.ptStats, stats);
        setText(els.ptOwner, `由 ${names[tower.by === 0 || tower.by === 1 ? tower.by : 0]} 建造 · 已投入 ${Math.round(num(tower.invested, 0))} 星币`);
        els.ptTactic.hidden = tower.type === 'slow';
        if (tower.type !== 'slow') {
          els.ptTactic.querySelectorAll('[data-mode]').forEach((b) => {
            const on = b.dataset.mode === tower.mode;
            b.classList.toggle('is-on', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
            b.disabled = !canCommand() || on;
          });
        }
        const maxed = lvl >= 3;
        const cost = maxed ? 0 : meta.upgradeCosts[lvl - 1];
        setText(els.upgradeLabel, maxed ? '已满级' : `升级 Lv.${lvl + 1}`);
        setText(els.upgradeCost, maxed ? '—' : `${cost} 星币`);
        const upBtn = els.panelTower.querySelector('[data-sg="upgrade"]');
        if (upBtn) {
          upBtn.disabled = maxed || snap.coins < cost || !canCommand();
          upBtn.classList.toggle('is-maxed', maxed);
        }
        setText(els.sellValue, `+${Math.floor(num(tower.invested, 0) * 0.6)}`);
      }
      const pingBtn = els.panel.querySelector('[data-sg="ping"]');
      if (pingBtn) pingBtn.disabled = !canCommand();
    }

    function updateOverlayVisibility() {
      const snap = S.snap;
      const showVote = Boolean(snap && snap.phase === 'vote' && snap.vote);
      if (els.vote.hidden === showVote) els.vote.hidden = !showVote;
      if (showVote && !S.voteShown) {
        S.voteShown = true;
        updateVoteUI();
        renderVotePreviews();
      } else if (!showVote && S.voteShown) {
        S.voteShown = false;
        S.voteInit = false;
        S.voteSel = { map: null, diff: 'normal' };
      }
      const showReward = Boolean(snap && snap.phase === 'reward' && snap.reward);
      if (els.reward.hidden === showReward) els.reward.hidden = !showReward;
    }

    function updateVoteUI() {
      const snap = S.snap;
      const v = snap && snap.phase === 'vote' ? snap.vote : null;
      if (!v) return;
      if (!S.voteInit) {
        S.voteInit = true;
        const mine = v.votes && v.votes[mySlot];
        if (mine) {
          S.voteSel.map = mine.map;
          S.voteSel.diff = mine.diff === 'hard' ? 'hard' : 'normal';
        } else {
          if (!S.voteSel.diff) S.voteSel.diff = 'normal';
        }
      }
      const mine = (v.votes && v.votes[mySlot]) || null;
      const theirs = (v.votes && v.votes[partnerSlot]) || null;
      const selDiff = S.voteSel.diff === 'hard' ? 'hard' : 'normal';
      const submitted = Boolean(mine && S.voteSel.map === mine.map && selDiff === mine.diff);
      const cards = els.voteMaps.querySelectorAll('[data-map]');
      for (const card of cards) {
        const id = card.dataset.map;
        const info = (v.maps || []).find((m) => m.id === id) || (maps && maps.byId[id]) || null;
        if (info) {
          setText(card.querySelector('.sg__mapcard-en'), info.en || '');
          setText(card.querySelector('.sg__mapcard-name'), info.name || '');
          setText(card.querySelector('.sg__mapcard-tag'), info.tagline || '');
          setText(card.querySelector('.sg__mapcard-desc'), info.desc || '');
        }
        card.classList.toggle('is-selected', S.voteSel.map === id);
        card.classList.toggle('is-mine', Boolean(mine && mine.map === id));
        card.classList.toggle('is-partner', Boolean(theirs && theirs.map === id));
        card.setAttribute('aria-pressed', S.voteSel.map === id ? 'true' : 'false');
        const picks = [];
        if (mine && mine.map === id) picks.push('你已确认');
        if (theirs && theirs.map === id) picks.push('搭档已确认');
        setText(card.querySelector('.sg__mapcard-picks'), picks.join(' · '));
      }
      for (const btn of els.voteDiffs.querySelectorAll('[data-diff]')) {
        const id = btn.dataset.diff === 'hard' ? 'hard' : 'normal';
        const info = (v.diffs || []).find((d) => d.id === id);
        if (info) {
          setText(btn.querySelector('.sg__diff-name'), info.name || '');
          setText(btn.querySelector('.sg__diff-desc'), info.desc || '');
        }
        btn.classList.toggle('is-selected', selDiff === id);
        btn.classList.toggle('is-mine', Boolean(mine && mine.diff === id));
        btn.classList.toggle('is-partner', Boolean(theirs && theirs.diff === id));
        btn.setAttribute('aria-pressed', selDiff === id ? 'true' : 'false');
        const picked = [];
        if (mine && mine.diff === id) picked.push('你');
        if (theirs && theirs.diff === id) picked.push('搭档');
        btn.dataset.picked = picked.join('+');
      }
      setText(els.voteTimer, fmtSec(num(v.remainingMs, 0) / 1000));
      let status;
      if (submitted && theirs) status = `已确认：${fmtMapName(S.voteSel.map)} · ${fmtDiffName(selDiff)}（搭档也已确认）`;
      else if (submitted) status = `已确认：${fmtMapName(S.voteSel.map)} · ${fmtDiffName(selDiff)} · 等搭档确认`;
      else if (theirs) status = `搭档已确认：${fmtMapName(theirs.map)} · ${fmtDiffName(theirs.diff)} · 等你确认`;
      else status = '选择地图与难度后点「确认航线」';
      setText(els.voteStatus, status);
      const confirmBtn = els.vote.querySelector('[data-sg="vote-confirm"]');
      if (confirmBtn) confirmBtn.disabled = !S.voteSel.map;
      setText(els.voteConfirmLabel, submitted ? '已确认 · 可修改' : '确认航线');
    }

    function renderVotePreviews() {
      if (!maps) return;
      if (els.vote.hidden) return;
      const cards = els.voteMaps.querySelectorAll('[data-map]');
      for (const card of cards) {
        const map = maps.byId[card.dataset.map];
        const cvs = card.querySelector('.sg__mapcard-canvas');
        if (!map || !cvs) continue;
        const rect = cvs.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) continue;
        const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
        cvs.width = Math.round(rect.width * dpr);
        cvs.height = Math.round(rect.height * dpr);
        const cg = cvs.getContext('2d');
        if (!cg) continue;
        cg.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawMiniMap(cg, rect.width, rect.height, map);
      }
    }
    function drawMiniMap(cg, w, h, map) {
      const pal = map.palette || {};
      const bg = cg.createLinearGradient(0, 0, w, h);
      bg.addColorStop(0, pal.bg || '#071426');
      bg.addColorStop(0.6, pal.bg2 || '#0d2740');
      bg.addColorStop(1, '#03060f');
      cg.fillStyle = bg;
      cg.fillRect(0, 0, w, h);
      // 星点
      const rng = seededRng(map.id === 'void-ring' ? 77 : 31);
      for (let i = 0; i < 26; i += 1) {
        cg.globalAlpha = 0.25 + rng() * 0.5;
        cg.fillStyle = '#ffffff';
        cg.beginPath();
        cg.arc(rng() * w, rng() * h, 0.5 + rng() * 0.9, 0, TAU);
        cg.fill();
      }
      cg.globalAlpha = 1;
      const scale = Math.min(w / map.width, h / map.height) * 0.98;
      const ox = (w - map.width * scale) / 2;
      const oy = (h - map.height * scale) / 2;
      // 中央装饰
      if (map.id === 'void-ring') {
        const c = { x: ox + 500 * scale, y: oy + 420 * scale };
        cg.strokeStyle = rgba('#b388ff', 0.4);
        cg.lineWidth = 1.2;
        for (const rad of [150, 112, 70]) {
          cg.beginPath();
          cg.arc(c.x, c.y, rad * scale, 0, TAU);
          cg.stroke();
        }
      } else {
        const c = { x: ox + 840 * scale, y: oy + 128 * scale };
        const rg = cg.createRadialGradient(c.x, c.y, 0, c.x, c.y, 88 * scale);
        rg.addColorStop(0, rgba('#8df7ff', 0.45));
        rg.addColorStop(1, rgba('#8df7ff', 0));
        cg.fillStyle = rg;
        cg.beginPath();
        cg.arc(c.x, c.y, 88 * scale, 0, TAU);
        cg.fill();
      }
      // 航道
      for (const lane of map.lanes) {
        cg.lineJoin = 'round';
        cg.lineCap = 'round';
        cg.beginPath();
        for (let i = 0; i < lane.points.length; i += 1) {
          const x = ox + lane.points[i].x * scale;
          const y = oy + lane.points[i].y * scale;
          if (i === 0) cg.moveTo(x, y);
          else cg.lineTo(x, y);
        }
        cg.strokeStyle = 'rgba(2,6,15,0.9)';
        cg.lineWidth = Math.max(4, 16 * scale);
        cg.stroke();
        cg.strokeStyle = rgba(lane.color, 0.55);
        cg.lineWidth = Math.max(2, 8 * scale);
        cg.stroke();
        cg.strokeStyle = rgba(lane.color, 0.95);
        cg.lineWidth = Math.max(0.8, 1.6);
        cg.stroke();
      }
      // 起点/核心/节点
      cg.fillStyle = rgba(pal.glow || '#8df7ff', 0.95);
      cg.beginPath();
      cg.arc(ox + map.spawn.x * scale, oy + map.spawn.y * scale, Math.max(2.4, 9 * scale), 0, TAU);
      cg.fill();
      cg.fillStyle = rgba(pal.core || '#ffcf66', 0.95);
      cg.beginPath();
      cg.arc(ox + map.core.x * scale, oy + map.core.y * scale, Math.max(3, 13 * scale), 0, TAU);
      cg.fill();
      for (const n of map.nodes) {
        cg.fillStyle = 'rgba(5,10,24,0.9)';
        cg.strokeStyle = rgba(pal.glow || '#8df7ff', 0.85);
        cg.lineWidth = 1;
        cg.beginPath();
        cg.arc(ox + n.x * scale, oy + n.y * scale, Math.max(2.2, 7 * scale), 0, TAU);
        cg.fill();
        cg.stroke();
      }
      // 暗角
      const vg = cg.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.72);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(1, 'rgba(0,0,0,0.5)');
      cg.fillStyle = vg;
      cg.fillRect(0, 0, w, h);
    }

    function updateRewardUI() {
      const snap = S.snap;
      const rw = snap && snap.phase === 'reward' ? snap.reward : null;
      if (!rw) return;
      const sig = `${rw.round}|${(rw.options || []).map((o) => o.id).join(',')}`;
      if (S.rewardSig !== sig) {
        S.rewardSig = sig;
        S.rewardSelChoice = null;
        setText(els.rewardTitle, `击退第 ${2 * num(rw.round, 1)} 波 · 团队强化三选一`);
        const cards = els.rewardCards.querySelectorAll('[data-index]');
        for (let i = 0; i < 3; i += 1) {
          const card = cards[i];
          if (!card) continue;
          const o = rw.options && rw.options[i];
          if (!o) {
            card.hidden = true;
            continue;
          }
          card.hidden = false;
          setText(card.querySelector('.sg__rewardtag'), o.tag || '强化');
          setText(card.querySelector('.sg__rewardname'), o.name || '');
          setText(card.querySelector('.sg__rewarddesc'), o.desc || '');
          setText(card.querySelector('.sg__rewardbase'), o.base || '');
          setText(card.querySelector('.sg__rewardenh'), o.enh || '');
        }
      }
      const resolved = rw.resolved || null;
      const mineId = (rw.picks && rw.picks[mySlot]) || null;
      const theirId = (rw.picks && rw.picks[partnerSlot]) || null;
      const cards = els.rewardCards.querySelectorAll('[data-index]');
      for (let i = 0; i < 3; i += 1) {
        const card = cards[i];
        const o = rw.options && rw.options[i];
        if (!card || !o) continue;
        const isMine = mineId === o.id || (!resolved && S.rewardSelChoice === i && !mineId);
        const isTheirs = theirId === o.id;
        const resCard = resolved ? resolved.cards.find((c) => c.id === o.id) : null;
        card.classList.toggle('is-mine', isMine && !resolved);
        card.classList.toggle('is-partner', Boolean(isTheirs && !isMine && !resolved));
        card.classList.toggle('is-resolved', Boolean(resCard));
        card.classList.toggle('is-enhanced', Boolean(resCard && resCard.enhanced));
        card.classList.toggle('is-dim', Boolean(resolved && !resCard));
        card.disabled = Boolean(resolved || mineId);
        card.setAttribute('aria-disabled', card.disabled ? 'true' : 'false');
        let pick = '';
        if (resolved) pick = resCard ? (resCard.enhanced ? '默契增强生效' : '基础版生效') : '未采用';
        else if (isMine) pick = isTheirs ? '两人同选 · 增强生效' : '你已选 · 等搭档';
        else if (isTheirs) pick = '搭档选了这张';
        setText(card.querySelector('.sg__rewardpick'), pick);
      }
      const mineObj = mineId ? (rw.options || []).find((o) => o.id === mineId) : null;
      const theirObj = theirId ? (rw.options || []).find((o) => o.id === theirId) : null;
      if (resolved) {
        els.rewardResult.hidden = false;
        const cardsText = resolved.cards.map((c) => `《${escapeable(c.name)}》${c.enhanced ? '（默契增强）' : '（基础）'}`).join(' + ');
        setText(els.rewardResult, resolved.matched ? `默契同选！${cardsText} 生效一次。` : `各有主张：${cardsText} 同时生效。`);
        setText(els.rewardStatus, '已结算 · 马上进入下一波备战');
        setText(els.rewardTimer, '揭晓');
      } else {
        els.rewardResult.hidden = true;
        setText(els.rewardTimer, fmtSec(num(rw.remainingMs, 0) / 1000));
        let status;
        if (mineId && theirId) status = '双方已选，结算中…';
        else if (mineId) status = `你已选《${mineObj ? mineObj.name : ''}》· 等搭档（超时会自动补齐）`;
        else if (theirId) status = `搭档已选《${theirObj ? theirObj.name : ''}》· 等你`;
        else status = '尚未选择 · 不用等倒计时，选完立即揭晓';
        setText(els.rewardStatus, status);
      }
      els.reward.classList.toggle('is-resolved', Boolean(resolved));
    }

    function updateBossBarOnly() {
      // 目前并入 updateHud；保留空实现以便后续拆分
    }

    function refreshAllUI() {
      updateHud();
      updateDockUI();
      updatePanelUI();
      updateOverlayVisibility();
      if (S.snap && S.snap.phase === 'vote') updateVoteUI();
      if (S.snap && S.snap.phase === 'reward') updateRewardUI();
    }

    /* ============================== 事件 ============================== */
    function banner({ kicker, title, sub, variant = 'wave', duration = 1900 }) {
      if (!els.banner) return;
      setText(els.bannerKicker, kicker || '');
      setText(els.bannerTitle, title || '');
      setText(els.bannerSub, sub || '');
      els.banner.dataset.variant = variant;
      els.banner.hidden = false;
      els.banner.classList.remove('is-on');
      void els.banner.offsetWidth;
      els.banner.classList.add('is-on');
      if (S.bannerTimer) clearTimeout(S.bannerTimer);
      S.bannerTimer = setTimeout(() => {
        S.bannerTimer = 0;
        els.banner.classList.remove('is-on');
        els.banner.hidden = true;
      }, S.reduceMotion ? Math.min(duration, 1200) : duration);
    }
    function nodePos(node) {
      const map = activeMap();
      return map && map.nodes[node] ? { x: map.nodes[node].x, y: map.nodes[node].y } : { x: 500, y: 400 };
    }
    function flashScreen(kind) {
      if (!els.flash) return;
      els.flash.dataset.kind = kind;
      els.flash.classList.remove('is-on');
      void els.flash.offsetWidth;
      els.flash.classList.add('is-on');
    }

    function onGameEvent(evt) {
      if (S.destroyed || !evt || typeof evt.type !== 'string') return;
      const snap = S.snap;
      switch (evt.type) {
        case 'vote': {
          sfx('ui-click', { gain: 0.22, rate: 1.15 }, '');
          break;
        }
        case 'mission-start': {
          const map = maps && maps.byId[evt.mapId];
          banner({
            kicker: 'ROUTE LOCKED · 航线已定',
            title: map ? map.name : '星港',
            sub: `${fmtDiffName(evt.diff)} · 守满 ${WAVE_TOTAL} 波，黎明补给舰就会抵达`,
            variant: 'mission',
            duration: 2200,
          });
          sfx('portal', { gain: 0.72 }, 'spawn');
          S.voteShown = false;
          S.voteInit = false;
          break;
        }
        case 'wave-start': {
          const boss = Boolean(evt.boss);
          const preview = snap && snap.wavePreview ? snap.wavePreview : null;
          const tip = preview && preview.wave === evt.wave ? preview.tip : '';
          const early = num(evt.earlyBonus, 0);
          banner({
            kicker: boss ? 'WARNING · BOSS 接近' : `WAVE ${evt.wave} / ${snap ? num(snap.totalWaves, WAVE_TOTAL) : WAVE_TOTAL}`,
            title: `第 ${evt.wave} 波 · ${evt.name || (preview && preview.name) || '敌袭'}`,
            sub: `${tip}${early > 0 ? ` · 提前开波 +${early} 星币` : ''}`,
            variant: boss ? 'boss' : 'wave',
            duration: boss ? 2600 : 2000,
          });
          sfx(boss ? 'alarm' : 'tick', { gain: boss ? 0.65 : 0.5 }, '');
          break;
        }
        case 'prep-start': {
          const preview = snap && snap.wavePreview ? snap.wavePreview : null;
          banner({
            kicker: 'PREP · 备战',
            title: `下一波 · 第 ${evt.wave} 波 ${preview && preview.wave === evt.wave ? preview.name : ''}`.trim(),
            sub: `${preview && preview.wave === evt.wave ? preview.tip : ''} · 买塔升级，或两人都点「提前开波」拿星币`,
            variant: 'prep',
            duration: 2000,
          });
          sfx('tick', { gain: 0.4 }, '');
          break;
        }
        case 'ready': {
          sfx('ui-click', { gain: 0.28 }, '');
          break;
        }
        case 'build': {
          const p = nodePos(evt.node);
          const meta = TOWER_META[evt.tower];
          addRing(p.x, p.y, 8, 52, (meta && meta.color) || '#8df7ff', 420, 2.4);
          spawnExplosion(p.x, p.y, (meta && meta.color) || '#8df7ff', 0.55);
          addFloater(p.x, p.y - 26, `${meta ? meta.name : '炮塔'} 已部署`, (meta && meta.color) || '#8df7ff', 900, 11);
          addShake(1.2);
          sfx('build', { gain: 0.7, rate: 1 + (evt.node % 5) * 0.03 }, 'ui-click');
          break;
        }
        case 'upgrade': {
          const p = nodePos(evt.node);
          const meta = TOWER_META[evt.tower];
          addRing(p.x, p.y, 10, 64, (meta && meta.color) || '#ffcf66', 520, 2.8);
          spawnExplosion(p.x, p.y, '#ffe08a', 0.7);
          addFloater(p.x, p.y - 28, `Lv.${evt.level} 升级完成`, '#ffe08a', 1000, 11);
          addShake(1.6);
          sfx('upgrade', { gain: 0.72, rate: 1 + (evt.level - 2) * 0.06 }, 'powerup');
          break;
        }
        case 'sell': {
          const p = nodePos(evt.node);
          addFloater(p.x, p.y - 24, `+${num(evt.refund, 0)} 星币`, '#ffe08a', 1000, 13);
          addRing(p.x, p.y, 8, 40, '#ffcf66', 380, 2);
          sfx('coin', { gain: 0.55 }, 'ui-copy');
          break;
        }
        case 'tactic': {
          sfx('ui-click', { gain: 0.22 }, '', 60);
          break;
        }
        case 'ping': {
          S.pings.set(evt.node, { by: evt.by === 0 || evt.by === 1 ? evt.by : 0, until: perfNow() + 2400 });
          sfx('tick', { gain: 0.4, rate: 1.3 }, '');
          break;
        }
        case 'shield-break': {
          addRing(num(evt.x, 0), num(evt.y, 0), 4, 34, '#8df7ff', 360, 2);
          sfx('hit', { gain: 0.26 }, '', 90);
          break;
        }
        case 'kill': {
          const p = { x: num(evt.x, 0), y: num(evt.y, 0) };
          const meta = ENEMY_META[evt.enemy] || ENEMY_META.drone;
          const boss = Boolean(evt.boss);
          spawnExplosion(p.x, p.y, meta.color, boss ? 2.1 : evt.enemy === 'swarm' || evt.enemy === 'add' ? 0.55 : 0.85);
          addFloater(p.x, p.y - 12, `+${num(evt.coin, 0)}`, '#ffe08a', 760, evt.enemy === 'swarm' || evt.enemy === 'add' ? 10 : 12);
          if (boss) {
            addRing(p.x, p.y, 10, 180, meta.color, 900, 3.4);
            addRing(p.x, p.y, 10, 120, '#ffffff', 620, 2);
            addShake(7);
            addFloater(p.x, p.y - 34, 'BOSS 击毁', '#ffe08a', 1500, 18);
            sfx('explode', { gain: 0.8, rate: 0.9 }, '', 80);
            sfx('combo', { gain: 0.5 }, 'powerup');
          } else {
            sfx('explode', { gain: evt.enemy === 'swarm' || evt.enemy === 'add' ? 0.18 : 0.34, rate: 0.9 + (evt.id % 7) * 0.05 }, 'hit', 70);
          }
          sfx('coin', { gain: 0.2, rate: 1.1 + (evt.id % 5) * 0.04 }, 'ui-copy', 110);
          break;
        }
        case 'explode': {
          const x = num(evt.x, 0);
          const y = num(evt.y, 0);
          addRing(x, y, 6, num(evt.radius, 52), '#ffbe55', 420, 2.6);
          spawnExplosion(x, y, '#ffbe55', 0.6);
          addShake(1.4);
          sfx('explode', { gain: 0.4, rate: 1.05 + ((evt.node || 0) % 4) * 0.04 }, 'hit', 65);
          break;
        }
        case 'freeze': {
          S.freezeFlash = 1;
          flashScreen('freeze');
          if (snap && Array.isArray(snap.enemies)) {
            for (const e of snap.enemies.slice(0, 26)) {
              for (let i = 0; i < (S.reduceMotion ? 1 : 3); i += 1) {
                addParticle({ x: e.x + (bgRng() - 0.5) * 22, y: e.y + (bgRng() - 0.5) * 22, vx: (bgRng() - 0.5) * 40, vy: -20 - bgRng() * 40, life: 680, max: 680, size: 1.6, color: '#b9f4ff', drag: 0.8 });
              }
            }
          }
          sfx('whoosh', { gain: 0.6, rate: 1.35 }, '');
          sfx('portal', { gain: 0.3, rate: 1.5 }, '', 120);
          break;
        }
        case 'orbital': {
          const x = num(evt.x, 500);
          const y = num(evt.y, 400);
          S.orbitals.push({ x, y, radius: num(evt.radius, ORBITAL_RADIUS), life: 760, max: 760 });
          addRing(x, y, 10, num(evt.radius, ORBITAL_RADIUS) * 1.25, '#ffe08a', 700, 3.4);
          addRing(x, y, 10, num(evt.radius, ORBITAL_RADIUS) * 0.7, '#ffffff', 520, 2);
          spawnExplosion(x, y, '#ffcf66', 1.9);
          addShake(6);
          S.dmgFlash = Math.max(S.dmgFlash, 0.3);
          sfx('explode', { gain: 0.85, rate: 0.85 }, '', 100);
          sfx('whoosh', { gain: 0.45, rate: 0.7 }, '', 150);
          break;
        }
        case 'repair': {
          const map = activeMap();
          if (map) {
            const c = map.core;
            addRing(c.x, c.y, 10, 78, '#7dffb2', 720, 3);
            for (let i = 0; i < (S.reduceMotion ? 3 : 10); i += 1) {
              const a = bgRng() * TAU;
              addParticle({ x: c.x + Math.cos(a) * 42, y: c.y + Math.sin(a) * 42, vx: -Math.cos(a) * 20, vy: -30 - bgRng() * 40, life: 760, max: 760, size: 2.2, color: i % 2 ? '#7dffb2' : '#d8ffe8', drag: 0.7 });
            }
            addFloater(c.x, c.y - 46, `核心修复 +${num(evt.heal, 0)}`, '#7dffb2', 1300, 15);
          }
          sfx('powerup', { gain: 0.55, rate: 1.05 }, '');
          break;
        }
        case 'wave-clear': {
          const map = activeMap();
          if (map) {
            addFloater(map.core.x, map.core.y - 54, `清波奖励 +${num(evt.bonus, 0)}${evt.perfect ? ' · 完美防守' : ''}`, '#ffe08a', 1500, 13);
            addRing(map.core.x, map.core.y, 12, 88, '#ffe08a', 800, 2.6);
          }
          sfx('coin', { gain: 0.5 }, 'ui-copy');
          sfx('combo', { gain: 0.26 }, '');
          break;
        }
        case 'reward-open': {
          sfx('ui-open', { gain: 0.5 }, '');
          break;
        }
        case 'reward-pick': {
          sfx('ui-click', { gain: 0.3, rate: 1.1 }, '');
          break;
        }
        case 'reward-resolved': {
          sfx(evt.matched ? 'combo' : 'powerup', { gain: 0.6 }, 'powerup');
          if (evt.matched) S.dmgFlash = Math.max(S.dmgFlash, 0.16);
          break;
        }
        case 'boss-phase': {
          const bossType = evt.boss === 'leviathan' ? 'leviathan' : 'boss';
          banner({
            kicker: bossType === 'leviathan' ? '母舰阶段' : '旗舰阶段',
            title: `召唤 ${num(evt.count, 0)} 架护卫机`,
            sub: 'Boss 阶段转换 · 别让护卫机越过防线',
            variant: 'boss',
            duration: 1700,
          });
          addShake(3);
          sfx('alarm', { gain: 0.45 }, '', 300);
          break;
        }
        case 'boss-enrage': {
          banner({
            kicker: 'ENRAGE · 狂暴',
            title: '深渊母舰进入狂暴',
            sub: '移动速度提升 · 集中火力，留好冻结与轰炸',
            variant: 'boss',
            duration: 2000,
          });
          addShake(5);
          sfx('alarm', { gain: 0.6 }, '', 200);
          break;
        }
        case 'overdrive': {
          banner({
            kicker: 'OVERDRIVE · 双核共鸣',
            title: '星港超频！',
            sub: '12 秒内：炮塔伤害 +15% · 射速 +25% · 技能冷却加快',
            variant: 'gold',
            duration: 1900,
          });
          const map = activeMap();
          if (map) addRing(map.core.x, map.core.y, 16, 150, '#ffe08a', 900, 3.4);
          addShake(3.5);
          sfx('combo', { gain: 0.7 }, 'powerup');
          break;
        }
        case 'overdrive-end': {
          sfx('ui-close', { gain: 0.25 }, '', 100);
          break;
        }
        default:
          break;
      }
    }

    function onGameOver(result) {
      if (S.destroyed) return;
      S.result = result || { winner: null, reason: 'finished', stats: {} };
      S.gameOver = true;
      const st = S.result.stats || {};
      const win = S.result.reason === 'victory' || st.victory === true || (st.failed === false && S.result.reason !== 'defeat');
      S.overWin = Boolean(win);
      S.aimSkill = null;
      S.selectedNode = -1;
      S.pings.clear();
      root.dataset.phase = 'over';
      root.dataset.result = S.overWin ? 'win' : 'lose';
      syncAim();
      refreshAllUI();
      const map = activeMap();
      const core = map ? map.core : { x: 500, y: 400 };
      if (S.overWin) {
        const colors = ['#ffe08a', '#ff7ad1', '#8df7ff', '#ffbe55', '#7dffb2', '#b388ff'];
        const now = perfNow();
        for (let i = 0; i < 7; i += 1) {
          const a = (i / 7) * TAU + 0.4;
          S.bursts.push({
            at: now + 120 + i * 170,
            x: core.x + Math.cos(a) * (90 + (i % 3) * 45),
            y: core.y + Math.sin(a) * (70 + (i % 2) * 40),
            color: colors[i % colors.length],
            size: 1.1,
          });
        }
        addRing(core.x, core.y, 20, 210, '#ffe08a', 1200, 4);
        spawnExplosion(core.x, core.y, '#ffe08a', 2.2);
        addShake(3);
        banner({ kicker: 'VICTORY · 黎明补给舰已抵达', title: '星港守住了', sub: '所有波次全数击退 —— 并肩守到天亮', variant: 'gold', duration: 2600 });
      } else {
        S.coreFlash = 1;
        S.dmgFlash = 1;
        flashScreen('hurt');
        spawnExplosion(core.x, core.y, '#ff5c6e', 2.6);
        addRing(core.x, core.y, 16, 200, '#ff5c6e', 1000, 4);
        addShake(11);
        banner({ kicker: 'DEFEAT · 星港失守', title: '核心归零', sub: '下一局把部署许可和双核共鸣用起来', variant: 'defeat', duration: 2600 });
      }
      sfx('explode', { gain: S.overWin ? 0.4 : 0.85, rate: S.overWin ? 1.2 : 0.75 }, '', 60);
      if (S.overWin) sfx('combo', { gain: 0.55 }, 'powerup');
      flashScreen(S.overWin ? 'win' : 'hurt');
    }

    /* ============================== 快照入站 ============================== */
    function updateSmoothTargets(snap) {
      const seen = new Set();
      const list = Array.isArray(snap.enemies) ? snap.enemies : [];
      for (const e of list) {
        seen.add(e.id);
        let sm = S.smooth.get(e.id);
        if (!sm) {
          sm = { x: e.x, y: e.y, tx: e.x, ty: e.y, ang: 0, hitAt: 0 };
          S.smooth.set(e.id, sm);
        } else {
          sm.tx = e.x;
          sm.ty = e.y;
        }
      }
      for (const id of Array.from(S.smooth.keys())) {
        if (!seen.has(id)) S.smooth.delete(id);
      }
      const now = perfNow();
      for (const b of Array.isArray(snap.beams) ? snap.beams : []) {
        if (!S.seenBeams.has(b.id)) {
          S.seenBeams.add(b.id);
          const sm = S.smooth.get(b.tg);
          if (sm) sm.hitAt = now;
          sfx('shoot', { gain: 0.16, rate: 1.25 + ((b.id % 5) - 2) * 0.03 }, 'hit', 70);
        }
      }
      for (const sh of Array.isArray(snap.shells) ? snap.shells : []) {
        if (!S.seenShells.has(sh.id)) {
          S.seenShells.add(sh.id);
          sfx('shoot', { gain: 0.26, rate: 0.7 }, 'hit', 80);
        }
      }
      if (S.seenBeams.size > 520) S.seenBeams.clear();
      if (S.seenShells.size > 260) S.seenShells.clear();
    }
    function updateSmoothPositions(dt) {
      const k = S.reduceMotion ? 1 : clamp(dt / 1000 * 16, 0, 1);
      for (const sm of S.smooth.values()) {
        const dx = sm.tx - sm.x;
        const dy = sm.ty - sm.y;
        if (Math.abs(dx) + Math.abs(dy) < 0.02) {
          sm.x = sm.tx;
          sm.y = sm.ty;
          continue;
        }
        sm.x += dx * k;
        sm.y += dy * k;
        if (Math.abs(dx) + Math.abs(dy) > 0.6) {
          const ta = Math.atan2(dy, dx);
          let da = ta - sm.ang;
          while (da > Math.PI) da -= TAU;
          while (da < -Math.PI) da += TAU;
          sm.ang += da * Math.min(1, k * 1.3);
        }
      }
    }
    function applySnapshot(snap) {
      if (!isPlainObject(snap)) return;
      const prevPhase = S.phase;
      const prevMap = S.snap ? S.snap.mapId : null;
      S.snap = snap;
      S.hasState = true;
      S.phase = typeof snap.phase === 'string' ? snap.phase : 'boot';
      S.prevPhase = prevPhase;
      if (snap.mapId !== prevMap) {
        computeLayout();
        S.bgCache = null;
        if (!(snap.phase === 'prep' || snap.phase === 'wave')) {
          S.aimSkill = null;
        }
      }
      if (S.phase !== prevPhase) {
        if (S.phase === 'vote') {
          S.voteInit = false;
          S.voteShown = false;
          S.voteSel = { map: null, diff: 'normal' };
        }
        if (S.phase === 'reward') {
          S.rewardSig = '';
          S.rewardSelChoice = null;
        }
        if (S.phase !== 'prep' && S.phase !== 'wave') {
          if (S.aimSkill) {
            S.aimSkill = null;
            syncAim();
          }
        }
        if (S.phase === 'over') {
          S.selectedNode = -1;
        }
      }
      updateSmoothTargets(snap);
      refreshAllUI();
      // 若事件丢失（晚挂载等），用状态兜底同步屏显
      if (S.phase === 'vote') updateVoteUI();
      if (S.phase === 'reward') updateRewardUI();
    }

    /* ============================== 帧循环 & 生命周期 ============================== */
    function onResize() {
      syncCanvas();
    }
    let ro = null;
    try {
      if (typeof ResizeObserver === 'function') {
        ro = new ResizeObserver(() => syncCanvas());
        ro.observe(stage);
      }
    } catch {
      ro = null;
    }
    window.addEventListener('resize', onResize);

    S.lastFrame = perfNow();
    S.fxNow = perfNow();
    function frame(now) {
      if (S.destroyed) return;
      const ts = typeof now === 'number' && Number.isFinite(now) ? now : perfNow();
      const dt = clamp(ts - S.lastFrame, 0, 90);
      S.lastFrame = ts;
      updateSmoothPositions(dt);
      upgradeFx(dt);
      try {
        draw(ts);
      } catch (err) {
        // 绘制异常不应让游戏卡死：只记录一次
        if (!S.drawError) {
          S.drawError = true;
          console.warn('[starport-guard] draw error', err);
        }
      }
      S.raf = requestAnimationFrame(frame);
    }

    // 钩子（只读 + test 模式合法输入）
    const hook = {
      getState() {
        const base = {
          hasState: S.hasState,
          mySlot,
          phase: S.result ? 'over' : (S.snap ? S.snap.phase : 'boot'),
          selectedNode: S.selectedNode,
          aimSkill: S.aimSkill,
          over: Boolean(S.result),
          overWin: Boolean(S.overWin),
          resultReason: S.result ? S.result.reason : null,
          resultTitle: S.result && S.result.stats ? S.result.stats.title || '' : '',
          narrow: Boolean(S.layout && S.layout.narrow),
        };
        if (!S.snap) return base;
        try {
          return { ...JSON.parse(JSON.stringify(S.snap)), ...base, phase: base.phase };
        } catch {
          return { ...S.snap, ...base };
        }
      },
      getLayout() {
        const map = activeMap();
        const L = S.layout;
        const rect = canvas.getBoundingClientRect();
        const out = {
          mapId: map ? map.id : null,
          selectedNode: S.selectedNode,
          aiming: S.aimSkill,
          panelOpen: S.selectedNode >= 0 && Boolean(map),
          canvas: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          nodes: [],
        };
        if (!map || !L) return out;
        out.map = { x: rect.left + L.ox, y: rect.top + L.oy, w: L.mw, h: L.mh, scale: L.scale };
        out.nodes = map.nodes.map((n) => ({
          id: n.id,
          name: n.name,
          x: n.x,
          y: n.y,
          sx: rect.left + L.ox + n.x * L.scale,
          sy: rect.top + L.oy + n.y * L.scale,
          hitR: nodeHitRadius(),
        }));
        return out;
      },
    };
    if (isTestMode) {
      hook.test = {
        input(payload) {
          return send(payload);
        },
        redraw() {
          S.bgCache = null;
        },
      };
    }
    window.__starportGuard = hook;

    // 初始布局与首帧
    syncCanvas();
    syncAim();
    refreshAllUI();
    S.lastFrame = perfNow();
    S.raf = requestAnimationFrame(frame);

    // 异步读地图（与服务器同一份 JSON）；失败则抛错让 App 安全提示
    try {
      await fetchMaps();
    } catch (err) {
      if (!S.destroyed) {
        cleanup();
        throw err;
      }
      return makeInstance();
    }
    computeLayout();
    S.bgCache = null;
    renderVotePreviews();
    refreshAllUI();

    function cleanup() {
      if (S.destroyed) return;
      S.destroyed = true;
      if (S.raf) cancelAnimationFrame(S.raf);
      S.raf = 0;
      if (S.bannerTimer) clearTimeout(S.bannerTimer);
      if (S.toastTimer) clearTimeout(S.toastTimer);
      S.bannerTimer = 0;
      S.toastTimer = 0;
      try {
        if (ro) ro.disconnect();
      } catch {
        /* ignore */
      }
      try {
        window.removeEventListener('resize', onResize);
        window.removeEventListener('keydown', onKeyDown);
      } catch {
        /* ignore */
      }
      try {
        canvas.removeEventListener('pointerdown', onCanvasPointerDown);
        canvas.removeEventListener('pointermove', onCanvasPointerMove);
        canvas.removeEventListener('pointerleave', onCanvasPointerLeave);
        canvas.removeEventListener('contextmenu', onContextMenu);
        root.removeEventListener('click', onRootClick);
      } catch {
        /* ignore */
      }
      if (typeof S.detachReduce === 'function') {
        try {
          S.detachReduce();
        } catch {
          /* ignore */
        }
      }
      S.smooth.clear();
      S.particles.length = 0;
      S.rings.length = 0;
      S.floaters.length = 0;
      S.orbitals.length = 0;
      S.pings.clear();
      S.bursts.length = 0;
      S.bgCache = null;
      try {
        if (root.parentNode) root.parentNode.removeChild(root);
      } catch {
        /* ignore */
      }
      try {
        if (window.__starportGuard === hook) delete window.__starportGuard;
      } catch {
        window.__starportGuard = undefined;
      }
    }

    function makeInstance() {
      return {
        onState(snapshot) {
          if (S.destroyed) return;
          try {
            applySnapshot(snapshot);
          } catch (err) {
            if (!S.stateError) {
              S.stateError = true;
              console.warn('[starport-guard] onState error', err);
            }
          }
        },
        onEvent(evt) {
          if (S.destroyed) return;
          try {
            onGameEvent(evt);
          } catch (err) {
            if (!S.evtError) {
              S.evtError = true;
              console.warn('[starport-guard] onEvent error', err);
            }
          }
        },
        onOver(result) {
          if (S.destroyed) return;
          try {
            onGameOver(result);
          } catch (err) {
            if (!S.overError) {
              S.overError = true;
              console.warn('[starport-guard] onOver error', err);
            }
          }
        },
        destroy() {
          cleanup();
        },
      };
    }
    return makeInstance();
  },
};
